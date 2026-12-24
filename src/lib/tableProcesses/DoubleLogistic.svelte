<script module>
	import { columnNamer, displayNameById, displayNameOf } from '$lib/core/columnLabels.js';
	import { migrateLegacyYIN, migrateRenamedOutKey } from '$lib/tableProcesses/tpArgHelpers.js';
	import { writeOutputColumn, writeXOutput } from '$lib/tableProcesses/outputColumns.js';
	import { core, appConsts } from '$lib/core/core.svelte';
	import { nodeMemo } from '$lib/core/computeMemo.js';
	import NumberWithUnits from '$lib/components/inputs/NumberWithUnits.svelte';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import {
		fitDoubleLogistic,
		evaluateDoubleLogisticAtPoints,
		doubleLogisticFitWarnings
	} from '$lib/utils/doublelogistic.js';
	import { fitPermutationPValue, PERMUTATION_DEFAULTS } from '$lib/utils/fitFunction.js';
	import { FREE_PERIOD_DEFAULTS } from '$lib/utils/cosinor.js';
	import { periodRangeWarnings } from '$lib/utils/periodRangeWarnings.js';
	import { periodUnitForColumn, periodInputProps } from '$lib/utils/periodUnits.js';
	import { newPeriodRangeArgs } from '$lib/tableProcesses/periodRangeAuto.svelte.js';
	import {
		attachPermutation,
		permutationValidityWarnings
	} from '$lib/tableProcesses/permutationSupport.js';
	import { writeResidual, spawnResidualPlot } from '$lib/tableProcesses/residualSupport.js';
	import { createTaskLimiter, seriesTasks, stopIfSuperseded } from '$lib/workers/pooledTasks.js';
	import { shouldUseWorkers } from '$lib/workers/workerGate.js';
	import {
		fitPermutationPValuePooled,
		shouldPoolFitPermutation
	} from '$lib/workers/pooledPermutation.js';
	import '$lib/utils/doublelogistic.worker-task.js';
	import { isInvalidValue } from '$lib/utils/stats.js';
	import { applyPhaseReference, PHASE_REFERENCE_START } from '$lib/utils/phaseReference.js';
	import {
		resolveOutputX,
		outputXColumnId,
		OUTPUT_X_MODE_COLUMN
	} from '$lib/utils/outputXSequence.js';
	import { resolveNodePhaseReference } from '$lib/tableProcesses/phaseReferenceSupport.js';
	import { withNewPhaseReference } from '$lib/tableProcesses/phaseReferenceAuto.svelte.js';
	import { clockCacheKey } from '$lib/core/columnTimeZone.js';
	import { checkFitResultsFinite } from '$lib/utils/fitDomain.js';
	import { doubleLogisticReliabilityWarnings } from '$lib/utils/doublelogisticReliability.js';
	import { plateauWarnings, doubleLogisticReported } from '$lib/utils/plateauFit.js';
	import { strayTimeFitWarnings } from '$lib/utils/strayTime.js';

	const displayName = 'Double Logistic';
	const defaults = new Map([
		['xIN', { val: -1 }],
		['yIN', { val: [] }],
		['outputX', { val: -1 }],
		// How the output x values are made when `outputX` is set: 'column' (the values of the
		// column outputX names; every session saved before this arg) or 'sequence' (every
		// `outputXStep` x units over the x input; null = automatic). utils/outputXSequence.js.
		['outputXMode', { val: OUTPUT_X_MODE_COLUMN }],
		['outputXStep', { val: null }],
		['fixK1', { val: false }],
		['fixedK1', { val: 0.5 }],
		['fixK2', { val: false }],
		['fixedK2', { val: 0.5 }],
		['fixPeriod', { val: false }],
		['fixedPeriod', { val: 24 }],
		// Free period only: the range the fit may use, in x units (hours for a time x).
		// Unbounded, a trend with no rhythm fitted a 111 h "period" (review FIT-1); same
		// defaults as Cosinor, and a NEW node's range follows its x (newNodeArgs below).
		['minPeriod', { val: FREE_PERIOD_DEFAULTS.minPeriod }],
		['maxPeriod', { val: FREE_PERIOD_DEFAULTS.maxPeriod }],
		// What hour 0 means for the onset and offset phases (panel, stored values, stats
		// table): 'start' = hours after the first sample (x = 0 for a numeric x; the
		// default), 'clock' = hours after local midnight in the x column's clock zone, wrapped
		// to the fitted period. Review FIT-9; utils/phaseReference.js.
		['phaseReference', { val: PHASE_REFERENCE_START }],
		// Permutation test: a model-vs-chance significance test for each y fit.
		['permuteTest', { val: PERMUTATION_DEFAULTS.permuteTest }],
		['nPermutations', { val: PERMUTATION_DEFAULTS.nPermutations }],
		['permutationSeed', { val: PERMUTATION_DEFAULTS.permutationSeed }],
		['permutationStatistic', { val: PERMUTATION_DEFAULTS.permutationStatistic }],
		['permutationScheme', { val: PERMUTATION_DEFAULTS.permutationScheme }],
		[
			'out',
			{
				dlogx: { val: -1 },
				// The permutation test's empirical p — the ONLY p this node emits
				// (no canonical analytic test exists for this nonlinear model), so
				// the key says which test it is. Renamed from the bare `pvalue` in
				// v72.25 when Cosinor's `pvalue` became the analytic F-test p:
				// the same column name must not mean different tests on different
				// nodes. Old sessions are migrated in place (same column id).
				perm_pvalue: { val: -1 },
				// Fit quality, matching TrendFit / RectangularWave.
				r2: { val: -1 },
				rmse: { val: -1 }
			}
		],
		['valid', { val: false }],
		['forcollected', { val: true }],
		['collectedType', { val: 'dlog' }],
		['preProcesses', { val: [] }],
		['tableProcesses', { val: [] }]
	]);

	export const definition = {
		displayName,
		defaults,
		// Only a new node's period range follows its x (periodRangeAuto.svelte.js).
		// ... and its phase reference: clock time on a time column (phaseReferenceAuto.svelte.js).
		newNodeArgs: withNewPhaseReference(newPeriodRangeArgs),
		func: doublelogistic,
		columnIdFields: { scalar: ['xIN'], array: ['yIN'] },
		xOutKey: 'dlogx',
		yOutKeyPrefix: 'dlogy_',
		nodeSpec: {
			id: 'tableprocess.doublelogistic',
			inputs: [
				{ name: 'xIN', kind: 'column', cardinality: 'one' },
				{ name: 'yIN', kind: 'column', cardinality: 'many' }
			],
			outputs: [
				{ name: 'dlogx', kind: 'column', cardinality: 'one' },
				{ name: 'dlogy_*', kind: 'column', cardinality: 'many', dynamicPrefix: 'dlogy_' },
				{ name: 'resid_*', kind: 'column', cardinality: 'many', dynamicPrefix: 'resid_' },
				{ name: 'perm_pvalue', kind: 'column', cardinality: 'one', metric: true },
				{ name: 'r2', kind: 'column', cardinality: 'one', metric: true },
				{ name: 'rmse', kind: 'column', cardinality: 'one', metric: true }
			]
		}
	};

	// Self-contained sample-size check for this node. A fit needs meaningfully
	// more usable points than it has free parameters before its R² and p-value
	// mean anything; at n = nParams the model interpolates exactly and R² = 1.
	function fitSampleWarnings(argsIN) {
		const warnings = [];
		const xId = argsIN.xIN;
		const xCol = xId != null && xId !== -1 ? getColumnById(xId) : null;
		const yIds = Array.isArray(argsIN.yIN) ? argsIN.yIN : [argsIN.yIN];
		const yCol = yIds?.[0] != null && yIds[0] !== -1 ? getColumnById(yIds[0]) : null;
		if (!xCol || !yCol) return warnings;
		const xs = (xCol.type === 'time' ? xCol.hoursSinceStart : xCol.getData()) ?? [];
		const ys = yCol.getData() ?? [];
		let nUsable = 0;
		for (let i = 0; i < Math.min(xs.length, ys.length); i++) {
			const a = Number(xs[i]);
			const b = Number(ys[i]);
			if (xs[i] != null && ys[i] != null && Number.isFinite(a) && Number.isFinite(b)) nUsable++;
		}
		const nParams = 6; // mesor, amplitude, onset, offset, k1, k2
		if (!Number.isFinite(nUsable) || nUsable <= 0) return warnings;
		if (nUsable <= nParams) {
			warnings.push(
				`Only ${nUsable} usable points for a double-logistic model with ${nParams} free parameters, so the fit is interpolating, not estimating. R² here is meaningless.`
			);
		} else if (nUsable < nParams * 3) {
			warnings.push(
				`Small sample: ${nUsable} usable points for ${nParams} free parameters. A double-logistic fit has ~6 free parameters; with this few points onset/offset and the slopes are essentially unconstrained.`
			);
		}
		return warnings;
	}

	/**
	 * @param {object} argsIN  the node args
	 * @param {{isStale?: () => boolean}} [ctx]  from the compute runner: true once this run's
	 *   result is no longer wanted, so its remaining worker tasks are not sent
	 */
	export async function doublelogistic(argsIN, ctx = {}) {
		// Old sessions keyed this port `pvalue`; carry the same column across to
		// the new key here too, so headless callers (MCP engine, doProcess) that
		// never instantiate the component still write into the wired column.
		migrateRenamedOutKey(argsIN, 'pvalue', 'perm_pvalue');
		const xIN = argsIN.xIN;
		const yINraw = argsIN.yIN;
		const yINs = Array.isArray(yINraw) ? yINraw : yINraw != null && yINraw !== -1 ? [yINraw] : [];
		const fixK1 = argsIN.fixK1 ?? false;
		const fixedK1 = argsIN.fixedK1 ?? 0.5;
		const fixK2 = argsIN.fixK2 ?? false;
		const fixedK2 = argsIN.fixedK2 ?? 0.5;
		const fixPeriod = argsIN.fixPeriod ?? false;
		const fixedPeriod = argsIN.fixedPeriod ?? 24;
		const minPeriod = argsIN.minPeriod ?? FREE_PERIOD_DEFAULTS.minPeriod;
		const maxPeriod = argsIN.maxPeriod ?? FREE_PERIOD_DEFAULTS.maxPeriod;

		if (xIN == -1 || !getColumnById(xIN) || yINs.length === 0) return [null, false];

		const tCol = getColumnById(xIN);
		const t = tCol.type === 'time' ? tCol.hoursSinceStart : tCol.getData();

		// Output grid in the fit's hour frame + the origin (minimum valid input time)
		// that turns hours back into timestamps (review STAT-19; utils/phaseReference.js), or
		// the sequence over x in the same frame (utils/outputXSequence.js).
		const {
			outputXData,
			originTime_ms,
			warning: outputXWarning
		} = resolveOutputX(tCol, argsIN, getColumnById);
		const phaseRef = resolveNodePhaseReference(argsIN, tCol);
		// The x every curve is written on: the output x when set, else ONE grid shared by every
		// series (the rows where x is valid), so each curve has the length of the single x
		// output. A curve at its own series' valid rows made a y with missing values shorter
		// than the x output (as Cosinor's was, 2026-11-09). The fit still uses its own rows.
		const curveX = outputXData ?? t.filter((v) => !isInvalidValue(v)).map(Number);

		const y_results = {};
		let sharedT = null;
		// Per-column fit outcomes, so a fit that came back null or all-NaN can say so
		// instead of leaving the panel showing dashes with no explanation.
		const fitEntries = [];
		// Residual-autocorrelation warnings for the shuffle permutation test (FIT-5).
		const permWarnings = [];
		// One namer for every series label, built on first use: a namer indexes every column
		// owner in the session, so one per label made n y columns cost O(n^2).
		let namer = null;
		const nameOf = (col) => displayNameOf(col, (namer ??= columnNamer()));
		const dlOpts = {
			periodic: true,
			fixK1,
			fixK2,
			fixPeriod,
			fixedK1,
			fixedK2,
			fixedPeriod,
			minPeriod,
			maxPeriod
		};

		// Pass 1: every series' rows (reads only), so the fits long enough for a worker can
		// all be sent to the pool before any result is awaited (at most one per worker in
		// flight, workers/pooledTasks.js).
		const limiter = createTaskLimiter({ isStale: ctx.isStale });
		const series = [];
		for (const yId of yINs) {
			const yCol = getColumnById(yId);
			if (!yCol) continue;

			const y = yCol.getData();
			const validIndices = t
				.map((v, i) => (isInvalidValue(v) || isInvalidValue(y[i]) ? -1 : i))
				.filter((i) => i !== -1);
			const tt = validIndices.map((i) => t[i]);
			const yy = validIndices.map((i) => y[i]);

			if (tt.length < 4) continue;
			series.push({ yId, yCol, tt, yy, pooled: shouldUseWorkers({ inputLen: tt.length }) });
		}
		const fits = seriesTasks(
			series.map((s) =>
				s.pooled
					? () => limiter.run('doublelogistic.fit', { tt: s.tt, yy: s.yy, opts: dlOpts })
					: null
			)
		);

		// The permutation tests the gate sends to the pool (workers/pooledPermutation.js). A
		// test runs only for a series whose fit succeeded: where the fit is in the pool too,
		// the test follows it there without waiting for its turn in the loop below.
		const permInPool = (s) =>
			fitPermutationPValuePooled(s.tt, s.yy, 'doublelogistic', dlOpts, argsIN, limiter);
		for (const s of series) s.permPooled = shouldPoolFitPermutation(s.tt, argsIN);
		const perms = seriesTasks(
			series.map((s, i) =>
				s.pooled && s.permPooled ? async () => ((await fits.take(i)) ? permInPool(s) : null) : null
			)
		);

		// Pass 2: the series in order, each taking its own fit by index.
		for (let si = 0; si < series.length; si++) {
			const s = series[si];
			const { yId, yCol, tt, yy, pooled } = s;
			if (!sharedT) sharedT = tt;

			const fitResult = pooled ? await fits.take(si) : fitDoubleLogistic(tt, yy, dlOpts);

			fitEntries.push({ label: `"${nameOf(yCol)}"`, result: fitResult ?? null, t: tt });

			if (fitResult) {
				const xOutData = curveX;
				const yOutData = evaluateDoubleLogisticAtPoints(fitResult.parameters, true, curveX);
				const fitted = outputXData ? yOutData : fitResult.fitted;

				const perm = !argsIN.permuteTest
					? null
					: !s.permPooled
						? fitPermutationPValue(tt, yy, 'doublelogistic', dlOpts, argsIN)
						: pooled
							? await perms.take(si)
							: await permInPool(s);
				y_results[yId] = attachPermutation({ fitResult, fitted, t: tt, xOutData, yOutData }, perm);
				permWarnings.push(
					...permutationValidityWarnings(
						perm,
						yy.map((v, i) => v - fitResult.fitted[i]),
						`"${nameOf(yCol)}"`
					)
				);
			}
		}

		stopIfSuperseded(ctx); // no await from here to the writes
		if (Object.keys(y_results).length === 0) return [null, false];

		// Apply pre-processes to y results before writing
		for (const pp of argsIN.preProcesses ?? []) {
			if (!pp.processName) continue;
			const proc = appConsts.processMap.get(pp.processName);
			if (proc?.func) {
				for (const yId of Object.keys(y_results)) {
					if (y_results[yId]?.yOutData) {
						y_results[yId].yOutData = proc.func(y_results[yId].yOutData, pp.processArgs ?? {});
					}
				}
			}
		}

		// Write shared X output (and, when it lands, the per-Y curves under the
		// same hash).
		const finalXData = curveX;
		const processHash = crypto.randomUUID();
		if (writeXOutput(argsIN.out.dlogx, finalXData, { originTime_ms, processHash })) {
			// The input ids themselves, not Object.keys(y_results): those are strings, and
			// getColumnById('11') finds nothing, which left every residual column empty.
			for (const yId of yINs.filter((id) => y_results[id])) {
				writeOutputColumn(argsIN.out['dlogy_' + yId], y_results[yId].yOutData, { processHash });

				// Residual = observed − model evaluated at every input x (full length).
				const residId = argsIN.out['resid_' + yId];
				if (residId != null && residId !== -1) {
					const predicted = evaluateDoubleLogisticAtPoints(
						y_results[yId].fitResult.parameters,
						true,
						t
					);
					writeResidual(residId, predicted, getColumnById(yId)?.getData() ?? [], t, processHash);
				}
			}
		}

		// Scalar permutation-p output: one value per y input, in yIN order.
		// NaN when the test did not run — "not computed", not "not significant".
		const fitHash = crypto.randomUUID();
		writeOutputColumn(
			argsIN.out.perm_pvalue,
			yINs.map((yId) => y_results[yId]?.pValue ?? NaN),
			{ processHash: fitHash }
		);
		writeOutputColumn(
			argsIN.out.r2,
			yINs.map((yId) => y_results[yId]?.fitResult?.rSquared ?? NaN),
			{ processHash: fitHash }
		);
		writeOutputColumn(
			argsIN.out.rmse,
			yINs.map((yId) => y_results[yId]?.fitResult?.rmse ?? NaN),
			{ processHash: fitHash }
		);

		return [
			{
				t: sharedT,
				outputXData,
				y_results,
				originTime_ms,
				phaseRef,
				warnings: [
					...strayTimeFitWarnings(fitEntries.map((e) => e.t)),
					...checkFitResultsFinite(fitEntries, 'The double-logistic fit'),
					...(fixPeriod
						? []
						: [
								...periodRangeWarnings(t, minPeriod, maxPeriod, {
									unit: periodUnitForColumn(tCol)
								}),
								...doubleLogisticFitWarnings(fitEntries, 'The free-period double-logistic fit', {
									unit: periodUnitForColumn(tCol)
								})
							]),
					// The fitted curve does not reach its plateaus (smooth data): A and M are not
					// identifiable (decision 2026-12-13, utils/plateauFit.js).
					...plateauWarnings(
						yINs
							.filter((yId) => y_results[yId])
							.map((yId) => ({
								label: `"${nameOf(getColumnById(yId))}"`,
								result: y_results[yId].fitResult
							})),
						{ model: 'doublelogistic' }
					),
					// Shallow edges or a weak rhythm: the duty cycle, onset and offset are not
					// pinned down (decision 2026-11-01). Words only; the fit is unchanged.
					...doubleLogisticReliabilityWarnings(
						yINs
							.filter((yId) => y_results[yId])
							.map((yId) => ({
								label: `"${nameOf(getColumnById(yId))}"`,
								result: y_results[yId].fitResult,
								pValue: y_results[yId].pValue
							})),
						{ unit: periodUnitForColumn(tCol) }
					),
					...permWarnings,
					...(phaseRef.warning ? [phaseRef.warning] : []),
					...fitSampleWarnings(argsIN),
					...(outputXWarning ? [outputXWarning] : [])
				]
			},
			true
		];
	}
</script>

<script>
	// @ts-nocheck
	import { formatP } from '$lib/utils/formatNumber.js';
	import ColumnSelector from '$lib/components/inputs/ColumnSelector.svelte';
	import OutputXControl from '$lib/components/inputs/OutputXControl.svelte';
	import ColumnComponent from '$lib/core/Column.svelte';
	import Table from '$lib/components/plotbits/Table.svelte';
	import StoreValueButton from '$lib/components/inputs/StoreValueButton.svelte';
	import { storedValueNames } from '$lib/core/storedValueNames.js';
	import { provideStoredValueOwner } from '$lib/core/storedValueClaims.js';
	import LoadingSpinner from '$lib/components/LoadingSpinner.svelte';
	import ErrorBox from '$lib/components/reusables/ErrorBox.svelte';
	import { createComputeRunner } from '$lib/core/asyncCompute.js';
	import { clearOutputColumns } from '$lib/tableProcesses/outputColumns.js';
	import PermutationSummary from '$lib/components/PermutationSummary.svelte';
	import PhaseReferenceSelect from '$lib/components/inputs/PhaseReferenceSelect.svelte';
	import { usePhaseReferenceAuto } from '$lib/tableProcesses/phaseReferenceAuto.svelte.js';

	import { migrateRenamedMetricOut } from '$lib/tableProcesses/metricOutputs.js';
	import { Column, getColumnById } from '$lib/core/Column.svelte';
	import { pushObj } from '$lib/core/core.svelte.js';
	import { useMultiYTP } from '$lib/tableProcesses/useMultiYTP.svelte.js';
	import {
		usePeriodRangeAuto,
		stopFollowingX
	} from '$lib/tableProcesses/periodRangeAuto.svelte.js';
	import { formatTimeFromUNIX } from '$lib/utils/time/TimeUtils.js';
	import { onMount, untrack } from 'svelte';
	import {
		showNodeResultTable,
		saveStaticDataAsCSV
	} from '$lib/components/plotbits/helpers/save.svelte.js';
	import { useNodeResultTables } from '$lib/core/nodeResultTables.svelte.js';
	import { permutationResultTableSpec } from '$lib/tableProcesses/permutationSupport.js';

	let { p = $bindable(), hideInputs = false } = $props();
	// Every stored-value button here is one entry per node, however many copies of this
	// node are mounted (canvas + control panel): see storedValueClaims.js.
	provideStoredValueOwner('tp', () => p?.id);

	// Backwards compatibility: convert single yIN to array
	migrateLegacyYIN(p.args);
	// v72.25: the permutation p's out-key renamed `pvalue` → `perm_pvalue`.
	// Same column id under the new key (wires anchor on col_<id>, so downstream
	// consumers survive); only the seeded default column name follows the key.
	migrateRenamedMetricOut(p, 'pvalue', 'perm_pvalue');
	// Migrate old single dlogy key to per-Y key
	if (p.args.out.dlogy != null) {
		const oldY = p.args.out.dlogy;
		delete p.args.out.dlogy;
		if (oldY >= 0 && p.args.yIN.length === 1) {
			p.args.out['dlogy_' + p.args.yIN[0]] = oldY;
		}
	}

	if (p.args.fixK1 === undefined) p.args.fixK1 = false;
	if (p.args.fixedK1 === undefined) p.args.fixedK1 = 0.5;
	if (p.args.fixK2 === undefined) p.args.fixK2 = false;
	if (p.args.fixedK2 === undefined) p.args.fixedK2 = 0.5;
	if (p.args.fixPeriod === undefined) p.args.fixPeriod = false;
	if (p.args.fixedPeriod === undefined) p.args.fixedPeriod = 24;
	if (p.args.minPeriod === undefined) p.args.minPeriod = FREE_PERIOD_DEFAULTS.minPeriod;
	if (p.args.maxPeriod === undefined) p.args.maxPeriod = FREE_PERIOD_DEFAULTS.maxPeriod;
	if (p.args.permutationScheme === undefined)
		p.args.permutationScheme = PERMUTATION_DEFAULTS.permutationScheme;
	if (p.args.permuteTest === undefined) p.args.permuteTest = PERMUTATION_DEFAULTS.permuteTest;
	if (p.args.nPermutations === undefined) p.args.nPermutations = PERMUTATION_DEFAULTS.nPermutations;
	if (p.args.permutationSeed === undefined)
		p.args.permutationSeed = PERMUTATION_DEFAULTS.permutationSeed;
	if (p.args.permutationStatistic === undefined)
		p.args.permutationStatistic = PERMUTATION_DEFAULTS.permutationStatistic;

	// Undefined until computed or restored: the memo mirror below skips undefined, so a fresh
	// instance does not overwrite the cached result before onMount restores it.
	let dlData = $state();

	// One entry per fitted y series, for the permutation readout under the test's controls.
	// One namer per render for the per-series rows below (a namer per row is O(n^2)).
	const labelNamer = $derived(columnNamer());

	let permEntries = $derived.by(() => {
		const namer = columnNamer();
		return Object.entries(dlData?.y_results ?? {}).map(([yId, result]) => ({
			name: displayNameById(Number(yId), String(yId), namer),
			result
		}));
	});
	let mounted = $state(false);
	let previewStart = $state(1);
	let calculating = $state(false);
	// The message of the last failed compute, shown with a Retry (ROB-11).
	let calcError = $state(null);

	const { syncYColumns, initYColumns } = useMultiYTP(p, 'dlogy_', 'dlog_');
	const { syncYColumns: syncResidColumns, initYColumns: initResidColumns } = useMultiYTP(
		p,
		'resid_',
		'resid_'
	);

	// Residual diagnostic: spawn a scatterplot of the input x against this Y's residual column.
	function plotResiduals(yId, yName) {
		spawnResidualPlot(p, { xId: p.args.xIN, residId: p.args.out?.['resid_' + yId], label: yName });
	}

	// Called when Y selection changes in the multi-select.
	function onYSelectionChange() {
		if (syncYColumns() | syncResidColumns()) getFit();
	}

	let yExcludeIds = $derived.by(() => {
		const ids = [p.args.xIN, p.args.out.dlogx];
		for (const yId of p.args.yIN ?? []) {
			if (p.args.out['dlogy_' + yId] >= 0) ids.push(p.args.out['dlogy_' + yId]);
			if (p.args.out['resid_' + yId] >= 0) ids.push(p.args.out['resid_' + yId]);
		}
		return ids.filter((id) => id >= 0);
	});

	let xIN_col = $derived.by(() => (p.args.xIN >= 0 ? getColumnById(p.args.xIN) : null));
	// A new node reports clock time on a time x until the user picks a reference.
	usePhaseReferenceAuto(p, () => xIN_col);
	let outputX_col = $derived.by(() => {
		const id = outputXColumnId(p.args);
		return id >= 0 ? getColumnById(id) : null;
	});
	let xIsTime = $derived(xIN_col?.type === 'time' || outputX_col?.type === 'time');
	// The unit of every period, phase and rate on this panel: h for a time x, else "x units".
	let periodUnit = $derived(periodUnitForColumn(xIN_col));
	let rateUnit = $derived(periodUnit === 'h' ? 'h' : 'x unit');
	// A new node's period range follows its x until the user edits it.
	usePeriodRangeAuto(p, () => xIN_col);

	let getHash = $derived.by(() => {
		let out = '';
		out += xIN_col?.getDataHash;
		for (const yId of p.args.yIN ?? []) {
			const yCol = getColumnById(yId);
			out += yCol?.getDataHash;
		}
		out += outputX_col?.getDataHash;
		out += '|' + p.args.outputX + '|' + p.args.outputXMode + '|' + p.args.outputXStep;
		out += p.args.fixK1;
		out += p.args.fixK2;
		out += p.args.fixPeriod;
		out += p.args.permuteTest;
		out += p.args.nPermutations;
		out += p.args.permutationSeed;
		out += p.args.permutationStatistic;
		// These change the result but were missing from this hash. While the memo
		// was component-local a view switch recomputed anyway and hid it; now that
		// the memo survives a remount, an omission here means an edit is ignored.
		out += '|' + p.args.fixedK1 + '|' + p.args.fixedK2 + '|' + p.args.fixedPeriod;
		out += '|' + p.args.minPeriod + '|' + p.args.maxPeriod + '|' + p.args.permutationScheme;
		// Clock-time phases move with the x column's clock zone, so it is an input then.
		out +=
			'|' +
			p.args.phaseReference +
			(p.args.phaseReference === 'clock' ? '@' + clockCacheKey(xIN_col) : '');
		return out;
	});
	// Backed by the session-lifetime compute memo, so a view switch (which destroys
	// and rebuilds this component) does not recompute unchanged inputs.
	const memo = nodeMemo(p, 'tableprocess');

	// Mirror the panel state into the memo so the next mount can restore it.
	// Guarded on undefined: a fresh instance that has not computed yet must not
	// wipe a cached result another instance is still showing.
	$effect(() => {
		if (dlData !== undefined) memo.payload = dlData;
	});
	function restore(cached) {
		dlData = cached;
	}
	// Every mounted instance follows the shared result: with the node expanded on
	// the canvas AND selected in the control panel there are two, and only the
	// first to run the compute effect claims the hash and computes (see
	// computeMemo.js).
	$effect(() => memo.follow(getHash, restore));

	$effect(() => {
		const dataHash = getHash;
		if (!mounted) return;
		if (memo.hash !== dataHash) {
			memo.hash = getHash;
			untrack(() => getFit());
		}
	});

	// try/finally, error state, success-only memo commit: see core/asyncCompute.js.
	const runner = createComputeRunner({
		memo,
		// Published to the memo by the run itself, so a result still lands when this
		// instance is destroyed mid-compute (computeMemo.js).
		payload: () => dlData,
		node: p,
		label: 'Double logistic fit',
		setBusy: (v) => (calculating = v),
		setError: (m) => (calcError = m)
	});
	function getFit() {
		previewStart = 1;
		runner.run(
			untrack(() => getHash),
			(ctx) => untrack(() => doublelogistic(p.args, ctx)),
			([data, valid]) => {
				dlData = data;
				p.args.valid = valid;
				p.warnings = data?.warnings ?? [];
			},
			() => {
				dlData = undefined;
				p.warnings = [];
				p.args.valid = false;
				clearOutputColumns(p.args.out);
			}
		);
	}

	$effect(() => {
		void p.args.yIN; // dependency read: re-reconcile when the Y selection changes
		if (!mounted) return;
		queueMicrotask(() => untrack(() => onYSelectionChange()));
	});

	onMount(() => {
		// Put the previous result back before anything else: the compute effect
		// skips when nothing changed, and this state died with the last instance.
		// Whether the cached result came back. The placeholder branch below must not
		// overwrite it: that placeholder carries no stats (rmse NaN, no parameters), and
		// since the memo already holds this hash the compute effect will not fire to
		// replace it — so the panel would stay stat-less until an input changed.
		const restoredFromMemo = memo.has(getHash);
		if (restoredFromMemo) restore(memo.payload);
		// Create X output column if not present (needed in collected mode)
		let needsCompute = false;
		if (p.args.out.dlogx == null || p.args.out.dlogx < 0) {
			if (p.parent) {
				const xCol = new Column({});
				xCol.name = 'dlogx_' + p.id;
				pushObj(xCol);
				p.parent.columnRefs = [xCol.id, ...p.parent.columnRefs];
				p.args.out.dlogx = xCol.id;
				needsCompute = true;
			}
		}
		// Create output columns for any Y inputs that don't have them yet
		if (initYColumns()) needsCompute = true;
		if (initResidColumns()) needsCompute = true;

		if (needsCompute) {
			getFit();
		} else if (!restoredFromMemo) {
			const xKey = p.args.out.dlogx;
			if (xKey >= 0 && core.rawData.has(xKey) && core.rawData.get(xKey).length > 0) {
				const y_results = {};
				for (const yId of p.args.yIN ?? []) {
					const outKey = 'dlogy_' + yId;
					const yOutId = p.args.out[outKey];
					if (yOutId >= 0 && core.rawData.has(yOutId)) {
						y_results[yId] = {
							fitResult: null,
							fitted: core.rawData.get(yOutId),
							t: core.rawData.get(xKey),
							xOutData: core.rawData.get(xKey),
							yOutData: core.rawData.get(yOutId)
						};
					}
				}
				if (Object.keys(y_results).length > 0) {
					dlData = { t: core.rawData.get(xKey), outputXData: null, y_results, originTime_ms: null };
					p.args.valid = true;
				}
			}
		}
		// NOTE: memo.hash deliberately NOT set here — rehydrated dlData holds only the
		// fitted curve (fitResult: null), not the derived stats, so let the $effect
		// recompute them once after mount.
		mounted = true;
	});

	/** Safe toFixed — returns '—' for null/undefined/NaN/Infinity */
	function fmt(val, decimals = 3) {
		if (val == null || !isFinite(val)) return '—';
		return val.toFixed(decimals);
	}

	// Onset/offset in the node's phase reference (FIT-9): untouched since first sample;
	// clock time wraps to the fitted period.
	const dlPhase = (v, fr) =>
		v == null ? v : applyPhaseReference(v, dlData?.phaseRef, fr?.parameters?.T ?? 24);
	let phaseNote = $derived(dlData?.phaseRef?.clock ? 'clock time' : `${periodUnit} after start`);

	function getDlogStatsData() {
		if (!dlData?.y_results) return { headers: [], rows: [] };
		const validEntries = Object.entries(dlData.y_results).filter(([, r]) => r.fitResult);
		if (!validEntries.length) return { headers: [], rows: [] };
		// The permutation p only appears when the test was actually run.
		const withPerm = validEntries.some(([, r]) => Number.isFinite(r.pValue));
		const headers = [
			'column',
			'rmse',
			'r2',
			...(withPerm ? ['perm_p_value'] : []),
			'period',
			// The fitted curve's peak-to-trough height and lowest level, and its height as a
			// fraction of A; then the model's plateau parameters M and A, which equal them only
			// when that fraction is 1.
			'height',
			'baseline',
			'plateau_fraction',
			'M',
			'A',
			'k1',
			dlData.phaseRef?.clock ? 'onset_clock_h' : 'onset',
			'k2',
			dlData.phaseRef?.clock ? 'offset_clock_h' : 'offset'
		];
		// One namer for every row (a namer per row is O(n^2) in the number of series).
		const namer = columnNamer();
		const rows = validEntries.map(([yId, r]) => {
			const name = displayNameById(Number(yId), String(yId), namer);
			const fr = r.fitResult;
			return [
				name,
				fr.rmse,
				fr.rSquared,
				...(withPerm ? [r.pValue ?? null] : []),
				fr.parameters?.T,
				doubleLogisticReported(fr).height,
				doubleLogisticReported(fr).baseline,
				fr.curve?.plateauFraction ?? null,
				fr.parameters?.M,
				fr.parameters?.A,
				fr.parameters?.k1,
				dlPhase(fr.parameters?.t1, fr),
				fr.parameters?.k2,
				dlPhase(fr.parameters?.t2, fr)
			];
		});
		return { headers, rows };
	}

	// Publish this node's result tables live, for the Tables that "View stats" (and "View
	// permutations") open; see core/nodeResultTables.
	useNodeResultTables(() => `tableprocess_${p.id}`, {
		stats: { title: 'Double logistic stats', get: getDlogStatsData },
		permutations: permutationResultTableSpec('Double logistic', () => permEntries)
	});
</script>

{#if !hideInputs}
	<!-- Input -->
	<div class="section-row">
		<div class="tableProcess-label">
			<span>Input</span>
		</div>
		<div class="control-input-vertical">
			<ControlInput label="Time (x)" associate={false}>
				<ColumnSelector bind:value={p.args.xIN} />
			</ControlInput>
			<ControlInput label="Values (y)" associate={false}>
				<ColumnSelector
					bind:value={p.args.yIN}
					excludeColIds={yExcludeIds}
					multiple={true}
					onChange={onYSelectionChange}
				/>
			</ControlInput>
		</div>
	</div>
{/if}

<!-- Options -->
<div class="section-row">
	<div class="tableProcess-label">
		<span>Model parameters</span>
	</div>

	<!-- Period -->
	<div class="control-input-horizontal">
		<label class="control-input-checkbox">
			<input type="checkbox" bind:checked={p.args.fixPeriod} onchange={getFit} />
			<span class="ci-label">Fix period</span>
		</label>
	</div>
	{#if p.args.fixPeriod}
		<div class="control-input-horizontal">
			<!-- Time units convert to hours only for a time x; a number x's unit is its own. -->
			<ControlInput label={periodUnit === 'h' ? 'Period' : `Period (${periodUnit})`}>
				<NumberWithUnits
					bind:value={p.args.fixedPeriod}
					min="0.1"
					step="0.5"
					units={periodUnit === 'h'
						? { default: 'h', days: 24, h: 1, min: 1 / 60, s: 1 / (60 * 60) }
						: undefined}
					onInput={getFit}
				/>
			</ControlInput>
		</div>
	{:else}
		<!-- The free period is searched for, and kept, inside this range (as Cosinor). -->
		<div class="control-input-horizontal">
			<ControlInput label={`Min period (${periodUnit})`}>
				<NumberWithUnits
					bind:value={p.args.minPeriod}
					onInput={() => {
						stopFollowingX(p.args);
						getFit();
					}}
					{...periodInputProps(p.args.minPeriod)}
				/>
			</ControlInput>
			<ControlInput label={`Max period (${periodUnit})`}>
				<NumberWithUnits
					bind:value={p.args.maxPeriod}
					onInput={() => {
						stopFollowingX(p.args);
						getFit();
					}}
					{...periodInputProps(p.args.maxPeriod)}
				/>
			</ControlInput>
		</div>
	{/if}

	<!-- Rise rate (k1) -->
	<div class="control-input-horizontal">
		<label class="control-input-checkbox">
			<input type="checkbox" bind:checked={p.args.fixK1} onchange={getFit} />
			<span class="ci-label">Fix rise rate (k1)</span>
		</label>
	</div>
	{#if p.args.fixK1}
		<div class="control-input-horizontal">
			<ControlInput label={`k1 (1/${rateUnit})`}>
				<NumberWithUnits bind:value={p.args.fixedK1} min="0.001" step="0.05" onInput={getFit} />
			</ControlInput>
		</div>
	{/if}

	<!-- Fall rate (k2) -->
	<div class="control-input-horizontal">
		<label class="control-input-checkbox">
			<input type="checkbox" bind:checked={p.args.fixK2} onchange={getFit} />
			<span class="ci-label">Fix fall rate (k2)</span>
		</label>
	</div>
	{#if p.args.fixK2}
		<div class="control-input-horizontal">
			<ControlInput label={`k2 (1/${rateUnit})`}>
				<NumberWithUnits bind:value={p.args.fixedK2} min="0.001" step="0.05" onInput={getFit} />
			</ControlInput>
		</div>
	{/if}

	<!-- Permutation test -->
	<div class="control-input-horizontal">
		<label class="control-input-checkbox">
			<input type="checkbox" bind:checked={p.args.permuteTest} onchange={getFit} />
			<span class="ci-label">Test significance (model vs chance)</span>
		</label>
	</div>
	{#if p.args.permuteTest}
		<div class="control-input-horizontal">
			<ControlInput label="Permutations">
				<NumberWithUnits bind:value={p.args.nPermutations} min="99" step="100" onInput={getFit} />
			</ControlInput>
			<ControlInput label="Seed">
				<NumberWithUnits bind:value={p.args.permutationSeed} min="0" step="1" onInput={getFit} />
			</ControlInput>
		</div>
		<!-- Its own row: three controls side by side overlap their labels in a canvas node. -->
		<div class="control-input-horizontal">
			<ControlInput label="Permute">
				<select bind:value={p.args.permutationScheme} onchange={getFit}>
					<option value="shuffle">single values</option>
					<option value="block">one-period blocks</option>
				</select>
			</ControlInput>
		</div>
		<p class="hint">
			Permuting single values assumes the observations are exchangeable (independent). Time series
			are usually autocorrelated, which makes that p-value too small; one-period blocks keep the
			autocorrelation, and the Surrogate Test node offers block and AR(1) surrogates.
		</p>
		<PermutationSummary entries={permEntries} nodeId={p.id} label="Double logistic" />
	{/if}

	<div class="control-input-horizontal">
		<PhaseReferenceSelect
			bind:value={p.args.phaseReference}
			owner={p}
			xIsTime={xIN_col?.type === 'time'}
			xCol={xIN_col}
			onchange={getFit}
		/>
	</div>

	{#if !hideInputs}
		<!-- Output X -->
		<OutputXControl
			bind:args={p.args}
			xCol={xIN_col}
			excludeColIds={yExcludeIds}
			onchange={getFit}
		/>
	{/if}
</div>

{#snippet dlogStats(yResult, yName, yId)}
	{#if yResult?.fitResult}
		{@const fr = yResult.fitResult}
		{@const p_ = fr.parameters}
		<div class="control-input-horizontal">
			<div class="control-input">
				<p>
					Period: {fmt(p_.T)}
					{periodUnit}
					<StoreValueButton
						label="Period"
						getter={() => yResult?.fitResult?.parameters?.T}
						{...storedValueNames('dlog_period', yId)}
						source="Double Logistic"
					/>
				</p>
				<p>
					Onset phase ({phaseNote}): {fmt(dlPhase(fr.onsetPhase, fr))}
					{periodUnit}
					<StoreValueButton
						label={`Onset phase (${phaseNote})`}
						getter={() => dlPhase(yResult?.fitResult?.onsetPhase, yResult?.fitResult)}
						{...storedValueNames('dlog_onset', yId)}
						source="Double Logistic"
					/>
				</p>
				<p>
					Offset phase ({phaseNote}): {fmt(dlPhase(fr.offsetPhase, fr))}
					{periodUnit}
					<StoreValueButton
						label={`Offset phase (${phaseNote})`}
						getter={() => dlPhase(yResult?.fitResult?.offsetPhase, yResult?.fitResult)}
						{...storedValueNames('dlog_offset', yId)}
						source="Double Logistic"
					/>
				</p>
				<p>
					Duty cycle: {fmt(fr.dutyCycle != null ? fr.dutyCycle * 100 : null, 1)}%
					<StoreValueButton
						label="Duty cycle"
						getter={() => yResult?.fitResult?.dutyCycle}
						{...storedValueNames('dlog_dutycycle', yId)}
						source="Double Logistic"
					/>
				</p>
				<p>
					Rise rate (k1): {fmt(p_.k1, 4)} /{rateUnit}
					<StoreValueButton
						label="Rise rate"
						getter={() => yResult?.fitResult?.parameters?.k1}
						{...storedValueNames('dlog_k1', yId)}
						source="Double Logistic"
					/>
				</p>
				<p>
					Fall rate (k2): {fmt(p_.k2, 4)} /{rateUnit}
					<StoreValueButton
						label="Fall rate"
						getter={() => yResult?.fitResult?.parameters?.k2}
						{...storedValueNames('dlog_k2', yId)}
						source="Double Logistic"
					/>
				</p>
				<!-- The amplitude and baseline are the FITTED CURVE's (its peak-to-trough height and
				     its lowest level). They equal the model's A and M only when the curve reaches
				     its plateaus; with gradual edges A and M are unbounded (utils/plateauFit.js).
				     The stored-value names are the ones A and M had. -->
				<p>
					Amplitude (peak-to-trough height of the fitted curve): {fmt(
						doubleLogisticReported(fr).height
					)}
					<StoreValueButton
						label="Amplitude"
						getter={() => doubleLogisticReported(yResult?.fitResult).height}
						{...storedValueNames('dlog_amplitude', yId)}
						source="Double Logistic"
					/>
				</p>
				<p>
					Model plateau step (A): {fmt(p_.A)}
					<StoreValueButton
						label="Plateau step (model A)"
						getter={() => yResult?.fitResult?.parameters?.A}
						{...storedValueNames('dlog_plateau_A', yId)}
						source="Double Logistic"
					/>
				</p>
				<p>
					Model rest plateau (M): {fmt(p_.M)}
					<StoreValueButton
						label="Rest plateau (model M)"
						getter={() => yResult?.fitResult?.parameters?.M}
						{...storedValueNames('dlog_plateau_M', yId)}
						source="Double Logistic"
					/>
				</p>
				<!-- The baseline is a rest level, not a MESOR (the time-averaged mean; review FIT-2);
				     the store label is kept for saved values. -->
				<p>
					Baseline (lowest level of the fitted curve): {fmt(doubleLogisticReported(fr).baseline)}
					<StoreValueButton
						label="Mesor"
						getter={() => doubleLogisticReported(yResult?.fitResult).baseline}
						{...storedValueNames('dlog_mesor', yId)}
						source="Double Logistic"
					/>
				</p>
				<p>
					RMSE: {fmt(fr.rmse)}
					<StoreValueButton
						label="RMSE"
						getter={() => yResult?.fitResult?.rmse}
						{...storedValueNames('dlog_rmse', yId)}
						source="Double Logistic"
					/>
				</p>
				<p>
					R²: {fmt(fr.rSquared)}
					<StoreValueButton
						label="R²"
						getter={() => yResult?.fitResult?.rSquared}
						{...storedValueNames('dlog_r2', yId)}
						source="Double Logistic"
					/>
				</p>
				{#if Number.isFinite(yResult?.pValue)}
					<p
						style="color: {yResult.significant
							? 'var(--color-success)'
							: 'var(--color-warning-text)'}; font-weight: 600;"
					>
						Permutation p: {formatP(yResult.pValue)}
						{#if yResult.significant}
							✓ Significant (p &lt; 0.05)
						{:else}
							⚠ Not significant (p ≥ 0.05)
						{/if}
						<StoreValueButton
							label="Permutation p"
							getter={() => yResult?.pValue}
							{...storedValueNames('dlog_perm_p', yId)}
							source="Double Logistic (permutation)"
						/>
					</p>
				{/if}
				{#if yId != null && p.args.out?.['resid_' + yId] >= 0}
					<button
						class="tp-stat-btn"
						onclick={() => plotResiduals(yId, yName)}
						title="Scatter the residuals (observed − fitted) against the input x to check the fit"
						>Plot residuals</button
					>
				{/if}
			</div>
		</div>
	{/if}
{/snippet}

<!-- Output -->
<details open>
	<summary class="section-details-summary">Output</summary>
	<div class="section-row">
		<div class="section-content">
			{#if calculating}
				<LoadingSpinner message="Fitting double logistic…" />
			{:else if calcError}
				<ErrorBox title="The fit failed." message={calcError} onretry={getFit} />
			{:else if p.args.valid && p.args.out.dlogx != -1}
				{@const xout = getColumnById(p.args.out.dlogx)}
				<div class="tp-outputs">
					<div class="tp-output-row">
						<span class="tp-output-label">{displayNameById(p.args.xIN, 'x')} (shared)</span>
						<ColumnComponent col={xout} />
					</div>
					{#each p.args.yIN ?? [] as yId (yId)}
						{@const outKey = 'dlogy_' + yId}
						{@const yOutId = p.args.out[outKey]}
						{#if yOutId >= 0}
							{@const yout = getColumnById(yOutId)}
							{#if yout}
								{@const yResult = dlData?.y_results?.[yId]}
								{@const srcName = displayNameById(Number(yId), yId, labelNamer)}
								<div class="tp-output-row">
									<span class="tp-output-label">{srcName}</span>
									<ColumnComponent col={yout} />
									{#if yResult}
										{@render dlogStats(yResult, srcName, yId)}
									{/if}
								</div>
							{/if}
						{/if}
					{/each}
				</div>
			{:else if p.args.valid}
				<p>Preview:</p>
				{#each Object.entries(dlData?.y_results ?? {}) as [yId, yResult] (yId)}
					{@const srcName = displayNameById(Number(yId), yId, labelNamer)}
					<div class="div-line"></div>
					<p><strong>{srcName}</strong></p>
					{@render dlogStats(yResult, srcName, yId)}
				{/each}
				{@const xData = dlData.outputXData ?? dlData.t}
				{@const yIds = Object.keys(dlData?.y_results ?? {})}
				{@const totalRows = xData.length}
				<Table
					headers={[
						'x',
						...yIds.map(
							(id) =>
								(dlData.outputXData ? 'predicted ' : 'fitted ') +
								displayNameById(Number(id), id, labelNamer)
						)
					]}
					data={[
						xData.slice(previewStart - 1, previewStart + 5).map((x) =>
							xIsTime && dlData.originTime_ms != null
								? {
										isTime: true,
										raw: formatTimeFromUNIX(dlData.originTime_ms + x * 3600000, xIN_col),
										computed: fmt(x, 2)
									}
								: fmt(x, 2)
						),
						...yIds.map((id) => {
							const yr = dlData.y_results[id];
							return yr.fitted.slice(previewStart - 1, previewStart + 5).map((y) => fmt(y, 2));
						})
					]}
				/>
				<p>
					Row <NumberWithUnits
						min={1}
						max={Math.max(1, totalRows - 5)}
						step={1}
						bind:value={previewStart}
					/> to {Math.min(previewStart + 5, totalRows)} of {totalRows}
				</p>
			{:else}
				<p>Need valid inputs to fit a double logistic.</p>
			{/if}
		</div>
	</div>
</details>
{#if !calculating && p.args.valid && p.args.out.dlogx != -1}
	<div class="tp-stat-actions">
		<button
			class="tp-stat-btn"
			onclick={() =>
				showNodeResultTable({
					sourceNodeId: `tableprocess_${p.id}`,
					resultKey: 'stats',
					title: 'Double logistic stats',
					get: getDlogStatsData
				})}>View stats</button
		>
		<button
			class="tp-stat-btn"
			onclick={() => {
				const { headers, rows } = getDlogStatsData();
				saveStaticDataAsCSV('double_logistic_stats', headers, rows);
			}}>Download stats</button
		>
	</div>
{/if}

<!-- Fit-failure and sample-size cautions. Shown inline as well as on the node's
     warning badge, because the badge is a tooltip and the reason a fit shows
     dashes must be readable without hovering. Same markup as Cosinor. -->
{#each dlData?.warnings ?? [] as w, wi (wi)}
	<p class="warn">{w}</p>
{/each}

<style>
	.hint {
		font-size: var(--font-sm);
		color: var(--color-text-muted);
		margin: var(--space-1) 0 0;
	}
	/* Matches ChiSquared / Rayleigh / Cosinor / NPCRA. */
	.warn {
		font-size: var(--font-xs);
		color: var(--color-warning-text);
		background: var(--color-warning-bg);
		border-radius: var(--radius-sm);
		padding: var(--space-1) var(--space-2);
		margin: var(--space-1) 0 0;
	}
	.tp-stat-actions {
		display: flex;
		gap: 0.4rem;
		margin-top: 0.3rem;
	}

	.tp-stat-btn {
		font-size: var(--font-xs);
		padding: var(--space-2) var(--space-4);
		border: 1px solid var(--color-lightness-75);
		border-radius: var(--radius-xs);
		background: none;
		cursor: pointer;
		color: var(--color-lightness-35);
	}

	.tp-stat-btn:hover {
		background: var(--color-lightness-95);
		border-color: var(--color-lightness-55);
	}
</style>
