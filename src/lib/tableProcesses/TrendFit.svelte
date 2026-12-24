<script module>
	// @ts-nocheck
	import { columnNamer, displayNameById, displayNameOf } from '$lib/core/columnLabels.js';
	import { core, appConsts } from '$lib/core/core.svelte';
	import { nodeMemo } from '$lib/core/computeMemo.js';
	import NumberWithUnits from '$lib/components/inputs/NumberWithUnits.svelte';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import AttributeSelect from '$lib/components/inputs/AttributeSelect.svelte';
	import { fitTrendSync, evaluateTrendAtPoints } from '$lib/utils/trendfit.js';
	import {
		checkTrendFitDomain,
		checkTrendFitResult,
		shouldRefuse,
		issueMessages
	} from '$lib/utils/fitDomain.js';
	import { PERMUTATION_DEFAULTS } from '$lib/utils/fitFunction.js';
	import { createTaskLimiter, seriesTasks, stopIfSuperseded } from '$lib/workers/pooledTasks.js';
	import { shouldUseWorkers } from '$lib/workers/workerGate.js';
	import { shouldPoolPermutation, trendPermutationPooled } from '$lib/workers/pooledPermutation.js';
	import { normalizeYInputs, migrateLegacyYIN } from '$lib/tableProcesses/tpArgHelpers.js';
	import { writeOutputColumn, writeXOutput } from '$lib/tableProcesses/outputColumns.js';
	import { writeResidual, spawnResidualPlot } from '$lib/tableProcesses/residualSupport.js';
	import '$lib/utils/trendfit.worker-task.js';
	import { isInvalidValue } from '$lib/utils/stats.js';
	import {
		resolveOutputX,
		outputXColumnId,
		OUTPUT_X_MODE_COLUMN
	} from '$lib/utils/outputXSequence.js';
	import { permutationValidityWarnings } from '$lib/tableProcesses/permutationSupport.js';

	const displayName = 'Fit trend';
	const defaults = new Map([
		['xIN', { val: -1 }],
		['yIN', { val: [] }],
		['model', { val: 'linear' }],
		['polyDegree', { val: 2 }],
		['outputX', { val: -1 }],
		// How the output x values are made when `outputX` is set: 'column' (the values of the
		// column outputX names; every session saved before this arg) or 'sequence' (every
		// `outputXStep` x units over the x input; null = automatic). utils/outputXSequence.js.
		['outputXMode', { val: OUTPUT_X_MODE_COLUMN }],
		['outputXStep', { val: null }],
		// Permutation test: a model-vs-chance significance test for each y fit.
		// These live in `args` (not component-local state) so a saved session
		// reloads with the SAME seed and therefore the SAME p-value; a random
		// per-mount seed made the reported p unreproducible.
		['permuteTest', { val: PERMUTATION_DEFAULTS.permuteTest }],
		['autoPermutations', { val: false }],
		['nPermutations', { val: PERMUTATION_DEFAULTS.nPermutations }],
		['permutationSeed', { val: PERMUTATION_DEFAULTS.permutationSeed }],
		['permutationStatistic', { val: PERMUTATION_DEFAULTS.permutationStatistic }],
		// `trendx` + per-y `trendy_<id>` are the fitted-curve outputs. `r2`/`rmse`
		// plus per-model `coef_*` keys are scalar metrics exposed as PORTS (one
		// value per y input, in yIN order) — see metricOutputs.js. The coef keys
		// here match the default model ('linear'); the component reconciles them
		// when the model changes.
		[
			'out',
			{
				trendx: { val: -1 },
				r2: { val: -1 },
				rmse: { val: -1 },
				coef_slope: { val: -1 },
				coef_intercept: { val: -1 }
			}
		],
		['valid', { val: false }],
		['forcollected', { val: true }],
		['collectedType', { val: 'trend' }],
		['preProcesses', { val: [] }],
		['tableProcesses', { val: [] }]
	]);

	export const definition = {
		displayName,
		// The args that change which coef_* ports exist (the model's coefficients, and a
		// polynomial's degree): an edit of one is recorded with the port reconcile it sets off
		// as ONE undo step (mutationService.setFreeTableProcessArg).
		outputShapingArgs: ['model', 'polyDegree'],
		// Param-dependent metric ports (seeded by the MCP engine): the ones the component's
		// port reconcile keeps (syncTrendMetricColumns), so a polynomial gets its coef_c<k> ports.
		paramOutKeys: (args) => ['r2', 'rmse', ...getCoefKeys(args)],
		defaults,
		func: trendfit,
		columnIdFields: { scalar: ['xIN'], array: ['yIN'] },
		xOutKey: 'trendx',
		yOutKeyPrefix: 'trendy_',
		nodeSpec: {
			id: 'tableprocess.trendfit',
			inputs: [
				{ name: 'xIN', kind: 'column', cardinality: 'one' },
				{ name: 'yIN', kind: 'column', cardinality: 'many' }
			],
			outputs: [
				{ name: 'trendx', kind: 'column', cardinality: 'one' },
				{ name: 'trendy_*', kind: 'column', cardinality: 'many', dynamicPrefix: 'trendy_' },
				{ name: 'resid_*', kind: 'column', cardinality: 'many', dynamicPrefix: 'resid_' },
				// The permutation test's per-y results (written when the test is on).
				{ name: 'permstats_*', kind: 'column', cardinality: 'many', dynamicPrefix: 'permstats_' },
				// Scalar-metric ports (one value per y input).
				{ name: 'r2', kind: 'column', cardinality: 'one', metric: true },
				{ name: 'rmse', kind: 'column', cardinality: 'one', metric: true },
				{
					name: 'coef_*',
					kind: 'column',
					cardinality: 'many',
					dynamicPrefix: 'coef_',
					metric: true
				}
			]
		}
	};

	/**
	 * The metric out-keys for the current model: the per-model fit coefficients.
	 * `coeffs[i]` multiplies x^i for polynomial fits, so keys are c0..cN.
	 */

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
		const model = argsIN.model ?? 'linear';
		const nParams =
			model === 'polynomial'
				? Math.max(0, Math.floor(argsIN.polyDegree ?? 2)) + 1
				: model === 'exponentialOffset'
					? 3
					: 2;
		if (!Number.isFinite(nUsable) || nUsable <= 0) return warnings;
		if (nUsable <= nParams) {
			warnings.push(
				`Only ${nUsable} usable points for a trend model with ${nParams} free parameters, so the fit is interpolating, not estimating. R² here is meaningless.`
			);
		} else if (nUsable < nParams * 3) {
			warnings.push(
				`Small sample: ${nUsable} usable points for ${nParams} free parameters. A trend fitted to barely more points than it has parameters will follow the noise; R² is inflated and the slope CI is wide.`
			);
		}
		return warnings;
	}

	/**
	 * Backfill the permutation args on a session saved before they were persisted.
	 * Strictly `=== undefined`, never a truthiness test: seed 0 and `permuteTest:false`
	 * are meaningful values that `||` would silently overwrite.
	 * @param {object} args a TrendFit `p.args`
	 */
	export function applyPermutationDefaults(args) {
		if (!args) return args;
		if (args.permuteTest === undefined) args.permuteTest = PERMUTATION_DEFAULTS.permuteTest;
		if (args.autoPermutations === undefined) args.autoPermutations = false;
		if (args.nPermutations === undefined) args.nPermutations = PERMUTATION_DEFAULTS.nPermutations;
		if (args.permutationSeed === undefined)
			args.permutationSeed = PERMUTATION_DEFAULTS.permutationSeed;
		if (args.permutationStatistic === undefined)
			args.permutationStatistic = PERMUTATION_DEFAULTS.permutationStatistic;
		return args;
	}

	/**
	 * Residual-autocorrelation warnings for the permutation test (review finding FIT-5).
	 * The test shuffles single values, which assumes exchangeable observations; a trend has
	 * no period to set a block length, so there is no block scheme here to recommend.
	 * @param {Record<string, object>} yResults  y id -> { yy, fittedData } (the fitted pairs)
	 * @param {(yId: string) => string} labelFor  the series label, e.g. '"activity"'
	 * @returns {string[]}
	 */
	export function trendPermutationWarnings(yResults, labelFor) {
		const out = [];
		for (const [yId, yr] of Object.entries(yResults ?? {})) {
			const fd = yr?.fittedData;
			const yy = yr?.yy;
			if (!(fd?.permutedStats?.length > 0)) continue;
			if (!Array.isArray(yy) || !Array.isArray(fd.fitted) || fd.fitted.length !== yy.length)
				continue;
			out.push(
				...permutationValidityWarnings(
					{ scheme: 'shuffle' },
					yy.map((v, i) => v - fd.fitted[i]),
					labelFor(yId),
					{
						remedy:
							'Treat this p-value as too small. Fit trend has no block scheme, because a trend has no period to set the block length.'
					}
				)
			);
		}
		return out;
	}

	export function getCoefKeys(args) {
		const model = args?.model ?? 'linear';
		if (model === 'linear') return ['coef_slope', 'coef_intercept'];
		if (model === 'exponential' || model === 'logarithmic') return ['coef_a', 'coef_b'];
		// y = c + a·e^(b·x): a is the distance from the asymptote c at x = 0.
		if (model === 'exponentialOffset') return ['coef_a', 'coef_b', 'coef_c'];
		if (model === 'polynomial') {
			const degree = Number.isFinite(args?.polyDegree) ? args.polyDegree : 2;
			return Array.from({ length: degree + 1 }, (_, i) => `coef_c${i}`);
		}
		return [];
	}

	function coefValueForKey(key, model, parameters) {
		if (!parameters) return NaN;
		if (model === 'linear') {
			return key === 'coef_slope' ? (parameters.slope ?? NaN) : (parameters.intercept ?? NaN);
		}
		if (model === 'exponential' || model === 'logarithmic') {
			return key === 'coef_a' ? (parameters.a ?? NaN) : (parameters.b ?? NaN);
		}
		if (model === 'exponentialOffset') {
			// NaN when the fit reduced to a straight line (a and c not identifiable).
			return parameters[key.slice('coef_'.length)] ?? NaN;
		}
		if (model === 'polynomial') {
			const i = Number(key.slice('coef_c'.length));
			return parameters.coeffs?.[i] ?? NaN;
		}
		return NaN;
	}

	/**
	 * Scalar-metric ports: one value per y input, in yIN order. Reuses the exact
	 * expressions behind the per-y StoreValueButtons so the wired values match
	 * what users previously stored by name. Shared by the module func and the
	 * component's permutation-test path.
	 */
	export function writeTrendMetricOutputs(argsIN, result, processHash) {
		const yINs = normalizeYInputs(argsIN.yIN);
		const model = argsIN.model ?? 'linear';
		const coefKeys = getCoefKeys(argsIN);
		const r2Arr = [];
		const rmseArr = [];
		const coefArrs = new Map(coefKeys.map((k) => [k, []]));
		for (const yId of yINs) {
			const fd = result.y_results?.[yId]?.fittedData;
			r2Arr.push(fd?.rSquared ?? NaN);
			rmseArr.push(fd?.rmse ?? NaN);
			for (const k of coefKeys) coefArrs.get(k).push(coefValueForKey(k, model, fd?.parameters));
		}
		writeOutputColumn(argsIN.out?.r2, r2Arr, { processHash });
		writeOutputColumn(argsIN.out?.rmse, rmseArr, { processHash });
		for (const k of coefKeys) writeOutputColumn(argsIN.out?.[k], coefArrs.get(k), { processHash });
	}

	/**
	 * Run the node's pre-processes over each series' fitted curve (`yOutData`), in place,
	 * before it is written. The ONE place both paths do it: the plain fit (trendfit) and the
	 * component's permutation run (computeTrend), which used to skip them, so running the
	 * permutation test rewrote the curve without them. A series with no curve is left alone.
	 */
	export function applyTrendPreProcesses(yResults, yIds, preProcesses) {
		for (const pp of preProcesses ?? []) {
			if (!pp.processName) continue;
			const proc = appConsts.processMap.get(pp.processName);
			if (!proc?.func) continue;
			for (const yId of yIds) {
				const r = yResults[yId];
				if (Array.isArray(r?.yOutData)) r.yOutData = proc.func(r.yOutData, pp.processArgs ?? {});
			}
		}
	}

	/**
	 * @param {object} argsIN  the node args
	 * @param {{isStale?: () => boolean}} [ctx]  from the compute runner: true once this run's
	 *   result is no longer wanted, so its remaining worker tasks are not sent
	 */
	export async function trendfit(argsIN, ctx = {}) {
		const xIN = argsIN.xIN;
		const yINs = normalizeYInputs(argsIN.yIN);
		const model = argsIN.model;
		const polyDegree = argsIN.polyDegree;
		const xOUT = argsIN.out.trendx;

		let result = {
			t: [],
			outputXData: null,
			y_results: {}
		};
		let anyValid = false;
		// Domain refusals collected per y column, surfaced as node warnings.
		const domainWarnings = [];
		// Warnings about fits that ran (fitDomain.checkTrendFitResult), per y column.
		const fitWarnings = [];
		// One namer for every series label, built on first use: a namer indexes every column
		// owner in the session, so one per label made n y columns cost O(n^2).
		let namer = null;
		const nameOf = (col) => displayNameOf(col, (namer ??= columnNamer()));

		if (xIN == -1 || !getColumnById(xIN) || yINs.length === 0) return [result, false];

		const tCol = getColumnById(xIN);
		const t = tCol.type === 'time' ? tCol.hoursSinceStart : tCol.getData();

		// Output x type follows input x type: when either column is time-typed the
		// hour-offset results are anchored to an origin so the output column can be
		// stored as ms and typed 'time'. The origin is the input's MINIMUM valid time
		// (the baseline hoursSinceStart measures from) and a time output grid is read
		// in the input's frame (review STAT-19; utils/phaseReference.js). A sequence over x is
		// made in the same frame with the same origin (utils/outputXSequence.js).
		const {
			outputXData,
			originTime_ms,
			warning: outputXWarning
		} = resolveOutputX(tCol, argsIN, getColumnById);
		result.outputXData = outputXData;
		result.originTime_ms = originTime_ms;
		result.outputXWarning = outputXWarning;
		// The x every curve is written on: the output x when set, else ONE grid shared by every
		// series (the rows where x is valid), so each curve has the length of the single x
		// output. A curve at its own series' valid rows made a y with missing values shorter
		// than the x output (as Cosinor's was, 2026-11-09). The fit still uses its own rows.
		const curveX = outputXData ?? t.filter((v) => !isInvalidValue(v)).map(Number);

		// Pass 1: every series' rows and its domain check (reads only), so the fits long
		// enough for a worker can all be sent to the pool before any result is awaited (at
		// most one per worker in flight, workers/pooledTasks.js).
		const limiter = createTaskLimiter({ isStale: ctx.isStale });
		const series = [];
		for (const yId of yINs) {
			if (yId == null || yId === -1) continue;
			const yCol = getColumnById(yId);
			if (!yCol) continue;

			const y = yCol.getData();
			const validIndices = t
				.map((v, i) => (isInvalidValue(v) || isInvalidValue(y[i]) ? -1 : i))
				.filter((i) => i !== -1);
			const tt = validIndices.map((i) => t[i]);
			const yy = validIndices.map((i) => y[i]);

			if (tt.length === 0) continue;

			// Domain check BEFORE fitting. The logarithmic model log-transforms x and
			// the exponential model log-transforms y, so ONE non-positive value makes
			// R², RMSE and every coefficient NaN — which the node used to render as
			// four dashes with nothing to say why. Refuse the fit and say what is
			// wrong instead; see utils/fitDomain.js for why refusing beats quietly
			// dropping the offending points.
			const domainIssues = checkTrendFitDomain(tt, yy, model, polyDegree, {
				xLabel: nameOf(tCol) ? `"${nameOf(tCol)}"` : 'x',
				yLabel: nameOf(yCol) ? `"${nameOf(yCol)}"` : 'y'
			});
			const refused = shouldRefuse(domainIssues);
			series.push({
				yId,
				yCol,
				tt,
				yy,
				domainIssues,
				refused,
				pooled: !refused && shouldUseWorkers({ inputLen: tt.length })
			});
		}
		const fits = seriesTasks(
			series.map((s) =>
				s.pooled
					? () => limiter.run('trendfit.fit', { tt: s.tt, yy: s.yy, model, polyDegree })
					: null
			)
		);

		// Pass 2: the series in order, each taking its own fit by index.
		for (let si = 0; si < series.length; si++) {
			const { yId, yCol, tt, yy, domainIssues, refused, pooled } = series[si];
			if (refused) {
				domainWarnings.push(...issueMessages(domainIssues));
				continue;
			}

			const fittedData = pooled ? await fits.take(si) : fitTrendSync(tt, yy, model, polyDegree);
			const fitIssue = checkTrendFitResult(
				fittedData,
				model,
				{ yLabel: nameOf(yCol) ? `"${nameOf(yCol)}"` : 'y' },
				tt
			);
			if (fitIssue) fitWarnings.push(fitIssue.message);
			const predicted = outputXData
				? evaluateTrendAtPoints(fittedData.parameters, model, outputXData)
				: null;

			result.y_results[yId] = {
				fittedData,
				predicted,
				t: tt,
				xOutData: curveX,
				yOutData: predicted ?? evaluateTrendAtPoints(fittedData.parameters, model, curveX)
			};
			if (result.t.length === 0) result.t = tt;
			if (fittedData.fitted.length > 0) anyValid = true;
		}
		stopIfSuperseded(ctx); // no await from here to the writes

		applyTrendPreProcesses(result.y_results, yINs, argsIN.preProcesses);

		// Write output columns
		if (anyValid && xOUT !== -1) {
			const processHash = crypto.randomUUID();

			const firstYId = Object.keys(result.y_results)[0];
			const firstYResult = result.y_results[firstYId];
			const xOutData = firstYResult.xOutData ?? outputXData ?? firstYResult.t;
			writeXOutput(xOUT, xOutData, { originTime_ms, processHash });

			for (const yId of yINs) {
				const yOUT = argsIN.out['trendy_' + yId];
				const yResult = result.y_results[yId];
				if (yOUT != null && yOUT !== -1 && yResult) {
					writeOutputColumn(yOUT, yResult.yOutData, { processHash });
				}

				// Residual = observed − model evaluated at every input x (full length).
				const residId = argsIN.out['resid_' + yId];
				if (residId != null && residId !== -1 && yResult) {
					const predicted = evaluateTrendAtPoints(yResult.fittedData.parameters, model, t);
					writeResidual(residId, predicted, getColumnById(yId)?.getData() ?? [], t, processHash);
				}
			}

			writeTrendMetricOutputs(argsIN, result, processHash);
		}

		// A refused fit must not leave the PREVIOUS model's numbers sitting in the
		// metric ports: switching from linear to logarithmic on an x that contains a
		// zero would otherwise keep showing the linear R² beside the refusal. Blank
		// them (NaN renders as a dash) — the warning says why they are blank.
		if (!anyValid && domainWarnings.length > 0) {
			const clearHash = crypto.randomUUID();
			writeTrendMetricOutputs(argsIN, result, clearHash);
			writeOutputColumn(xOUT, [], { processHash: clearHash });
			for (const yId of yINs) {
				writeOutputColumn(argsIN.out['trendy_' + yId], [], { processHash: clearHash });
				writeOutputColumn(argsIN.out['resid_' + yId], [], { processHash: clearHash });
			}
		}

		// Not gated on anyValid: when a fit fails, the point count is the explanation.
		result.warnings = [
			...domainWarnings,
			...fitWarnings,
			...fitSampleWarnings(argsIN),
			...(outputXWarning ? [outputXWarning] : [])
		];
		return [result, anyValid];
	}
</script>

<script>
	// @ts-nocheck
	import { formatP, formatNumber } from '$lib/utils/formatNumber.js';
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

	import { Column, getColumnById } from '$lib/core/Column.svelte';

	import { pushObj } from '$lib/core/core.svelte.js';
	import { useMultiYTP } from '$lib/tableProcesses/useMultiYTP.svelte.js';
	import { syncMetricOutColumns } from '$lib/tableProcesses/metricOutputs.js';
	import { onMount, untrack } from 'svelte';
	import {
		showNodeResultTable,
		saveStaticDataAsCSV
	} from '$lib/components/plotbits/helpers/save.svelte.js';
	import { useNodeResultTables } from '$lib/core/nodeResultTables.svelte.js';
	import { fitTrend } from '$lib/utils/trendfit.js';
	import { recommendPermutations } from '$lib/utils/permutationTest.js';

	let { p = $bindable(), hideInputs = false } = $props();
	// Every stored-value button here is one entry per node, however many copies of this
	// node are mounted (canvas + control panel): see storedValueClaims.js.
	provideStoredValueOwner('tp', () => p?.id);

	// Backward compat: convert legacy single yIN to array
	migrateLegacyYIN(p.args);
	// Backwards compatibility — initialise any fields absent in older saved sessions
	applyPermutationDefaults(p.args);

	let trendData = $state();
	// One namer per render for the per-series rows below (a namer per row is O(n^2)).
	const labelNamer = $derived(columnNamer());
	// The message of the last failed fit, shown with a Retry (ROB-11).
	let calcError = $state(null);
	let mounted = $state(false);
	let previewStart = $state(1);

	// Permutation test settings live in p.args (persisted); only the transient
	// run state is component-local.
	let permutationInProgress = $state(false);
	let permutationProgress = $state(0);

	const { syncYColumns, initYColumns } = useMultiYTP(p, 'trendy_', 'trend_');
	const { syncYColumns: syncPermColumns, initYColumns: initPermColumns } = useMultiYTP(
		p,
		'permstats_',
		'permstats_'
	);
	const { syncYColumns: syncResidColumns, initYColumns: initResidColumns } = useMultiYTP(
		p,
		'resid_',
		'resid_'
	);

	// Residual diagnostic: spawn a scatterplot of the input x against this Y's residual column.
	function plotResiduals(yId, yName) {
		spawnResidualPlot(p, { xId: p.args.xIN, residId: p.args.out?.['resid_' + yId], label: yName });
	}

	// for reactivity -----------
	let xIN_col = $derived.by(() => (p.args.xIN >= 0 ? getColumnById(p.args.xIN) : null));
	let outputX_col = $derived.by(() => {
		const id = outputXColumnId(p.args);
		return id >= 0 ? getColumnById(id) : null;
	});
	let getHash = $derived.by(() => {
		let out = '';
		out += xIN_col?.getDataHash;
		for (const yId of p.args.yIN ?? []) {
			const col = yId >= 0 ? getColumnById(yId) : null;
			out += col?.getDataHash ?? '';
		}
		out += outputX_col?.getDataHash;
		out += '|' + p.args.outputX + '|' + p.args.outputXMode + '|' + p.args.outputXStep;
		// These change the result but were missing from this hash. While the memo
		// was component-local a view switch recomputed anyway and hid it; now that
		// the memo survives a remount, an omission here means an edit is ignored.
		out += '|' + p.args.model + '|' + p.args.polyDegree;
		// The permutation settings change the reported p-value, so an edit to any of
		// them must invalidate the memo (they are persisted args now, not local state).
		out += '|' + p.args.permuteTest + '|' + p.args.autoPermutations;
		out += '|' + p.args.nPermutations + '|' + p.args.permutationSeed;
		out += '|' + p.args.permutationStatistic;
		return out;
	});
	// The fit stats live only in transient state and aren't persisted with the
	// session, which used to force a recompute on every mount — skipping the fit
	// left the stats panel blank. The memo carries the stats alongside the hash, so
	// the mount above restores them and the fit can be skipped. Mirrors
	// RectangularWave / NonparametricRA.
	// Backed by the session-lifetime compute memo, so a view switch (which destroys
	// and rebuilds this component) does not recompute unchanged inputs.
	const memo = nodeMemo(p, 'tableprocess');
	// Mirror the panel state into the memo so the next mount can restore it.
	// Guarded on undefined: a fresh instance that has not computed yet must not
	// wipe a cached result another instance is still showing.
	$effect(() => {
		if (trendData !== undefined) memo.payload = trendData;
	});
	function restore(cached) {
		trendData = cached;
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
			p.args._fitHash = memo.hash;
			previewStart = 1;
			// trendfit is async; the runner applies only the latest run, clears the
			// permutation spinner whatever happens, and reports a throw on the node.
			untrack(() =>
				runner.run(
					dataHash,
					(ctx) => trendfit(p.args, ctx),
					([data, valid]) => {
						trendData = data;
						p.args.valid = valid;
						// Published here too: a recompute from this effect (an input or arg change)
						// used to leave the node showing the previous run's warnings.
						p.warnings = data?.warnings ?? [];
					},
					onFitError
				)
			);
		}
	});

	function onYSelectionChange() {
		const fitColsChanged = syncYColumns();
		const permColsChanged = syncPermColumns();
		const residColsChanged = syncResidColumns();
		if (fitColsChanged || permColsChanged || residColsChanged) getTrend();
	}

	// try/finally, error state, success-only memo commit: see core/asyncCompute.js. Busy
	// only ever CLEARS the permutation spinner here (a plain fit has none; computeTrend
	// raises it for a permutation run), so a throw can no longer leave it spinning.
	const runner = createComputeRunner({
		memo,
		// Published to the memo by the run itself, so a result still lands when this
		// instance is destroyed mid-compute (computeMemo.js).
		payload: () => trendData,
		node: p,
		label: 'Trend fit',
		setBusy: (v) => {
			if (!v) permutationInProgress = false;
		},
		setError: (m) => (calcError = m)
	});
	function onFitError() {
		trendData = undefined;
		p.warnings = [];
		p.args.valid = false;
		clearOutputColumns(p.args.out);
	}
	function getTrend() {
		previewStart = 1;
		const hash = untrack(() => getHash);
		return runner.run(
			hash,
			(ctx) => untrack(() => computeTrend(hash, ctx)),
			() => {},
			onFitError
		);
	}

	//------------
	// `hash` is the input hash the run was started for. The runner records it in the memo
	// on success (only while the memo still wants it), so this does not: a run whose
	// instance was destroyed meanwhile must not read the dead instance's deriveds.
	async function computeTrend(hash, ctx = {}) {
		if (p.args.permuteTest && p.args.yIN && p.args.yIN.length > 0) {
			permutationInProgress = true;
			permutationProgress = 0;

			const xIN = p.args.xIN;
			const yINs = p.args.yIN;
			const model = p.args.model;
			const polyDegree = p.args.polyDegree;

			const xCol = getColumnById(xIN);
			const t = xCol.type === 'time' ? xCol.hoursSinceStart : xCol.getData();
			// The output x values, exactly as the path without the permutation test makes them.
			// This path used to ignore "Specify output x values" altogether (and wrote a time
			// x out as plain hours).
			const {
				outputXData,
				originTime_ms,
				warning: outputXWarning
			} = resolveOutputX(xCol, p.args, getColumnById);

			// Build result with permutation tests
			let result = {
				t: [],
				outputXData,
				originTime_ms,
				y_results: {}
			};
			// Same domain refusals as the non-permutation path; a permutation test
			// over an all-NaN statistic is meaningless too.
			const domainWarnings = [];
			const fitWarnings = [];
			// One namer for every series label, built on first use (see trendfit).
			let namer = null;
			const nameOf = (col) => displayNameOf(col, (namer ??= columnNamer()));

			// Pass 1: every series' rows and domain check (reads only). A permutation test the
			// gate sends to the worker pool starts now (workers/pooledPermutation.js), so the
			// series' tests run side by side; the rest run here, in turn, in pass 2.
			const limiter = createTaskLimiter({ isStale: ctx.isStale });
			const series = [];
			for (const yId of yINs) {
				if (yId == null || yId === -1) continue;
				const yCol = getColumnById(yId);
				if (!yCol) continue;

				const y = yCol.getData();
				const validIndices = t
					.map((v, i) => (isInvalidValue(v) || isInvalidValue(y[i]) ? -1 : i))
					.filter((i) => i !== -1);
				const tt = validIndices.map((i) => t[i]);
				const yy = validIndices.map((i) => y[i]);

				if (tt.length === 0) continue;

				const domainIssues = checkTrendFitDomain(tt, yy, model, polyDegree, {
					xLabel: nameOf(xCol) ? `"${nameOf(xCol)}"` : 'x',
					yLabel: nameOf(yCol) ? `"${nameOf(yCol)}"` : 'y'
				});
				const refused = shouldRefuse(domainIssues);
				// Determine recommended permutations if auto mode
				const nPerms = p.args.autoPermutations
					? recommendPermutations(tt.length)
					: p.args.nPermutations;
				series.push({
					yId,
					yCol,
					tt,
					yy,
					domainIssues,
					refused,
					nPerms,
					pooled: !refused && shouldPoolPermutation(tt.length, nPerms ?? 999)
				});
			}
			// Progress over every series being tested: each reports its own share.
			const share = series.map((s) => (s.refused ? 1 : 0));
			const onProgressOf = (i) => (current, total) => {
				share[i] = total > 0 ? current / total : 1;
				permutationProgress = Math.round((share.reduce((a, b) => a + b, 0) / share.length) * 100);
			};
			// fitTrend with its permutation test in the pool: the fit here, then the test's
			// result put on it under the same names.
			const fitWithPooledTest = async (s, i) => {
				const fitted = fitTrendSync(s.tt, s.yy, model, polyDegree);
				const test = await trendPermutationPooled(
					s.tt,
					s.yy,
					model,
					polyDegree,
					{
						statistic: p.args.permutationStatistic,
						nPermutations: s.nPerms,
						seed: p.args.permutationSeed
					},
					limiter,
					{ onProgress: onProgressOf(i) }
				);
				fitted.pValue = test.pValue;
				fitted.significant = test.significant;
				fitted.permutedStats = test.permutedStats;
				fitted.permutationSeed = test.seed;
				fitted.permutationNPermutations = test.nPermutations;
				return fitted;
			};
			const tests = seriesTasks(
				series.map((s, i) => (s.pooled ? () => fitWithPooledTest(s, i) : null))
			);

			// Pass 2: the series in order, each taking its own result by index.
			for (let si = 0; si < series.length; si++) {
				const { yId, yCol, tt, yy, domainIssues, refused, nPerms, pooled } = series[si];
				if (refused) {
					domainWarnings.push(...issueMessages(domainIssues));
					continue;
				}

				// Run async fit with permutation test
				const fittedData = pooled
					? await tests.take(si)
					: await fitTrend(tt, yy, model, polyDegree, {
							permuteTest: true,
							nPermutations: nPerms,
							testStatistic: p.args.permutationStatistic,
							seed: p.args.permutationSeed,
							onProgress: onProgressOf(si)
						});
				share[si] = 1;
				const fitIssue = checkTrendFitResult(
					fittedData,
					model,
					{ yLabel: nameOf(yCol) ? `"${nameOf(yCol)}"` : 'y' },
					tt
				);
				if (fitIssue) fitWarnings.push(fitIssue.message);

				const predicted = outputXData
					? evaluateTrendAtPoints(fittedData.parameters, model, outputXData)
					: null;
				result.y_results[yId] = {
					fittedData,
					predicted,
					t: tt,
					yy,
					// The shared curve grid, as the plain fit above (one x output for every series).
					xOutData: outputXData ?? t.filter((v) => !isInvalidValue(v)).map(Number),
					yOutData:
						predicted ??
						evaluateTrendAtPoints(
							fittedData.parameters,
							model,
							t.filter((v) => !isInvalidValue(v)).map(Number)
						)
				};

				if (result.t.length === 0) result.t = tt;
			}
			stopIfSuperseded(ctx); // no await from here to the writes

			// The same pre-processes as the plain fit, so the curve does not change when the
			// permutation test is run.
			applyTrendPreProcesses(result.y_results, yINs, p.args.preProcesses);

			const anyValid = Object.values(result.y_results).some(
				(r) => (r?.fittedData?.fitted?.length ?? 0) > 0
			);
			if (anyValid && p.args.out.trendx !== -1) {
				const processHash = crypto.randomUUID();
				const firstYId = Object.keys(result.y_results)[0];
				const firstYResult = result.y_results[firstYId];
				const xOutData = firstYResult?.xOutData ?? result.outputXData ?? firstYResult?.t ?? [];
				writeXOutput(p.args.out.trendx, xOutData, { originTime_ms, processHash });

				for (const yId of yINs) {
					const yResult = result.y_results[yId];
					const yOutId = p.args.out['trendy_' + yId];
					if (yOutId != null && yOutId !== -1 && yResult) {
						writeOutputColumn(yOutId, yResult.yOutData ?? [], { processHash });
					}

					writeOutputColumn(
						p.args.out['permstats_' + yId],
						Array.isArray(yResult?.fittedData?.permutedStats)
							? yResult.fittedData.permutedStats
							: [],
						{ processHash }
					);

					const residId = p.args.out['resid_' + yId];
					if (residId != null && residId !== -1 && yResult) {
						const predicted = evaluateTrendAtPoints(yResult.fittedData.parameters, model, t);
						writeResidual(residId, predicted, getColumnById(yId)?.getData() ?? [], t, processHash);
					}
				}

				writeTrendMetricOutputs(p.args, result, processHash);
			}

			result.warnings = [
				...domainWarnings,
				...fitWarnings,
				...trendPermutationWarnings(
					result.y_results,
					(yId) => `"${displayNameById(Number(yId), yId, (namer ??= columnNamer()))}"`
				),
				...fitSampleWarnings(p.args),
				...(outputXWarning ? [outputXWarning] : [])
			];
			trendData = result;
			p.warnings = result.warnings;
			p.args.valid = Object.keys(result.y_results).length > 0;
			permutationInProgress = false;
			p.args._fitHash = hash;
		} else {
			const [data, valid] = await trendfit(p.args, ctx);
			stopIfSuperseded(ctx); // no await from here to the writes
			trendData = data;
			p.args.valid = valid;
			p.warnings = trendData?.warnings ?? [];
			for (const yId of p.args.yIN ?? []) {
				// Clear stale permutation stats (no processHash — GUId untouched).
				writeOutputColumn(p.args.out['permstats_' + yId], []);
			}
			p.args._fitHash = hash;
		}
	}

	// Exclude own output column IDs from the Y selector
	let yExcludeIds = $derived.by(() => {
		if (hideInputs) return [];
		const ids = [p.args.xIN];
		if (p.args.out.trendx >= 0) ids.push(p.args.out.trendx);
		for (const key of Object.keys(p.args.out)) {
			if (
				(key.startsWith('trendy_') || key.startsWith('resid_') || key.startsWith('permstats_')) &&
				p.args.out[key] >= 0
			) {
				ids.push(p.args.out[key]);
			}
		}
		return ids;
	});

	// Reconcile output columns when yIN changes externally (e.g. from parent in collected mode)
	$effect(() => {
		void p.args.yIN; // dependency read: re-reconcile when the Y selection changes
		if (!mounted) return;
		queueMicrotask(() => untrack(() => onYSelectionChange()));
	});

	// The metric keys this node owns: r2/rmse always, plus per-model coef_*.
	const METRIC_KEY_RE = /^(r2|rmse|coef_)/;
	function syncTrendMetricColumns() {
		return syncMetricOutColumns(p, ['r2', 'rmse', ...getCoefKeys(p.args)], (k) =>
			METRIC_KEY_RE.test(k)
		);
	}

	// Reconcile coef_* metric columns when the model (or poly degree) changes.
	// Deferred out of the effect: syncMetricOutColumns constructs Columns, which
	// must not happen under an active reaction (derived_inert).
	$effect(() => {
		void p.args.model;
		void p.args.polyDegree;
		if (!mounted) return;
		queueMicrotask(() =>
			untrack(() => {
				if (syncTrendMetricColumns()) getTrend();
			})
		);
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
		if (!p.args.out) p.args.out = {};
		// Ensure X output column exists
		if ((p.args.out.trendx == null || p.args.out.trendx < 0) && p.parent) {
			const xCol = new Column({});
			xCol.name = 'trendx_' + p.id;
			pushObj(xCol);
			p.parent.columnRefs = [xCol.id, ...p.parent.columnRefs];
			p.args.out.trendx = xCol.id;
		}
		// Backfill metric out-columns for sessions saved before they existed.
		const needsCompute = [
			syncTrendMetricColumns(),
			initYColumns(),
			initPermColumns(),
			initResidColumns()
		].some(Boolean);

		if (needsCompute) {
			getTrend();
		} else if (!restoredFromMemo) {
			const xKey = p.args.out.trendx;
			if (xKey >= 0 && core.rawData.has(xKey) && core.rawData.get(xKey).length > 0) {
				const y_results = {};
				for (const yId of p.args.yIN ?? []) {
					const outKey = 'trendy_' + yId;
					const yOutId = p.args.out[outKey];
					if (yOutId >= 0 && core.rawData.has(yOutId)) {
						y_results[yId] = {
							fittedData: {
								fitted: core.rawData.get(yOutId),
								parameters: {},
								rmse: NaN,
								rSquared: NaN
							},
							predicted: null,
							t: core.rawData.get(xKey)
						};
					}
				}
				trendData = {
					t: core.rawData.get(xKey),
					outputXData: null,
					y_results
				};
				p.args.valid = true;
				// NOTE: memo.hash deliberately NOT set here — the rehydrated trendData
				// holds only the fitted curve, not the derived stats, so let the
				// $effect recompute them once after mount (curve above is a placeholder).
			}
		}
		mounted = true;
	});

	function getTrendStatsData() {
		if (!trendData?.y_results) return { headers: [], rows: [] };
		const model = p.args.model ?? 'linear';
		const validEntries = Object.entries(trendData.y_results).filter(
			([, r]) => (r.fittedData?.fitted?.length ?? 0) > 0
		);
		if (!validEntries.length) return { headers: [], rows: [] };
		const includePermutation = validEntries.some(
			([, r]) =>
				Number.isFinite(r.fittedData?.pValue) || typeof r.fittedData?.significant === 'boolean'
		);
		let paramHeaders;
		if (model === 'linear') {
			paramHeaders = ['slope', 'intercept'];
		} else if (model === 'exponential' || model === 'logarithmic') {
			paramHeaders = ['a', 'b'];
		} else if (model === 'exponentialOffset') {
			paramHeaders = ['a', 'b', 'c'];
		} else {
			const maxC = Math.max(
				...validEntries.map(([, r]) => r.fittedData?.parameters?.coeffs?.length ?? 0)
			);
			paramHeaders = Array.from({ length: maxC }, (_, i) => `c${i}`);
		}
		const headers = [
			'column',
			'rmse',
			'r2',
			...paramHeaders,
			...(includePermutation ? ['pValue', 'significant'] : [])
		];
		// One namer for every row (a namer per row is O(n^2) in the number of series).
		const namer = columnNamer();
		const rows = validEntries.map(([yId, r]) => {
			const name = displayNameById(Number(yId), String(yId), namer);
			const row = [name, r.fittedData.rmse, r.fittedData.rSquared];
			if (model === 'linear') {
				row.push(
					r.fittedData.parameters?.slope ?? null,
					r.fittedData.parameters?.intercept ?? null
				);
			} else if (model === 'exponential' || model === 'logarithmic') {
				row.push(r.fittedData.parameters?.a ?? null, r.fittedData.parameters?.b ?? null);
			} else if (model === 'exponentialOffset') {
				const pr = r.fittedData.parameters;
				for (const k of ['a', 'b', 'c']) row.push(Number.isFinite(pr?.[k]) ? pr[k] : null);
			} else {
				for (const c of r.fittedData.parameters?.coeffs ?? []) row.push(c);
				while (row.length < 3 + paramHeaders.length) row.push(null);
			}
			if (includePermutation) {
				row.push(
					r.fittedData?.pValue ?? null,
					typeof r.fittedData?.significant === 'boolean' ? r.fittedData.significant : null
				);
			}
			return row;
		});
		return { headers, rows };
	}

	// Publish this node's result tables live, for the Tables that "View stats" (and "View
	// permutations") open; see core/nodeResultTables.
	useNodeResultTables(() => `tableprocess_${p.id}`, {
		stats: { title: 'Trend fit stats', get: getTrendStatsData }
	});
</script>

{#if !hideInputs}
	<!-- Input Section -->
	<div class="section-row">
		<div class="tableProcess-label">
			<span>Input</span>
		</div>

		<div class="control-input-vertical">
			<ControlInput label="Time (x)" associate={false}>
				<ColumnSelector bind:value={p.args.xIN} />
			</ControlInput>

			<div class="control-input-vertical">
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
	</div>
{/if}

<!-- Process Section -->
<div class="section-row">
	<div class="tableProcess-label">
		<span>Trend parameters</span>
	</div>

	<div class="control-input-horizontal">
		<ControlInput label="Model">
			<AttributeSelect
				bind:value={p.args.model}
				options={['linear', 'exponential', 'exponentialOffset', 'logarithmic', 'polynomial']}
				optionsDisplay={[
					'Linear',
					'Exponential',
					'Exponential + offset',
					'Logarithmic',
					'Polynomial'
				]}
				onChange={() => getTrend()}
			/>
		</ControlInput>
	</div>

	{#if p.args.model === 'polynomial'}
		<div class="control-input-horizontal">
			<ControlInput label="Degree">
				<NumberWithUnits
					bind:value={p.args.polyDegree}
					onInput={() => getTrend()}
					min="1"
					step="1"
				/>
			</ControlInput>
		</div>
	{/if}

	<!-- Permutation Test Controls -->
	<div class="control-input-horizontal">
		<div class="control-input">
			<label>
				<input type="checkbox" bind:checked={p.args.permuteTest} disabled={permutationInProgress} />
				Permutation test (for significance)
			</label>
		</div>
	</div>

	{#if p.args.permuteTest}
		<div
			class="control-input-vertical"
			style="background-color: var(--color-lightness-95); padding: 10px; border-radius: var(--radius-sm); margin: 10px 0;"
		>
			<div class="control-input">
				<label>
					<input
						type="checkbox"
						bind:checked={p.args.autoPermutations}
						disabled={permutationInProgress}
					/>
					Auto (based on data size)
				</label>
			</div>

			{#if !p.args.autoPermutations}
				<ControlInput label="Permutations">
					<NumberWithUnits
						bind:value={p.args.nPermutations}
						min="99"
						step="100"
						disabled={permutationInProgress}
					/>
				</ControlInput>
			{/if}

			<ControlInput label="Statistic">
				<AttributeSelect
					bind:value={p.args.permutationStatistic}
					options={['rSquared', 'rmse']}
					optionsDisplay={['R²', 'RMSE']}
					disabled={permutationInProgress}
				/>
			</ControlInput>

			<ControlInput label="Seed (for reproducibility)">
				<NumberWithUnits
					bind:value={p.args.permutationSeed}
					min="0"
					max="2147483646"
					step="1"
					disabled={permutationInProgress}
				/>
			</ControlInput>

			<p class="hint">
				The test shuffles single values, which assumes the observations are exchangeable
				(independent). Time series are usually autocorrelated, which makes that p-value too small;
				the node warns when the residuals are.
			</p>

			<button onclick={() => getTrend()} disabled={permutationInProgress} style="margin-top: 10px;">
				{#if permutationInProgress}
					Testing... {permutationProgress}%
				{:else}
					Run permutation test
				{/if}
			</button>
		</div>
	{/if}

	{#if !hideInputs}
		<OutputXControl
			bind:args={p.args}
			xCol={xIN_col}
			excludeColIds={yExcludeIds}
			plainCheckbox
			onchange={() => getTrend()}
		/>
	{/if}
</div>

{#snippet trendStats(yResult, yName, yId)}
	<div class="control-input-horizontal">
		<div class="control-input">
			<p>
				R²: {yResult?.fittedData?.rSquared?.toFixed(3)}
				<StoreValueButton
					label="R²"
					getter={() => yResult?.fittedData?.rSquared}
					{...storedValueNames('trend_r2', yId)}
					source={'Fit trend (' + p.args.model + ')'}
				/>
				&ensp;RMSE: {yResult?.fittedData?.rmse?.toFixed(3)}
				<StoreValueButton
					label="RMSE"
					getter={() => yResult?.fittedData?.rmse}
					{...storedValueNames('trend_rmse', yId)}
					source={'Fit trend (' + p.args.model + ')'}
				/>
			</p>
			{#if yId != null && p.args.out?.['resid_' + yId] >= 0}
				<button
					class="tp-stat-btn"
					onclick={() => plotResiduals(yId, yName)}
					title="Scatter the residuals (observed − fitted) against the input x to check the fit"
					>Plot residuals</button
				>
			{/if}
			{#if Array.isArray(yResult?.fittedData?.permutedStats) && yResult.fittedData.permutedStats.length > 0 && Number.isFinite(yResult?.fittedData?.pValue)}
				<p
					style="color: {yResult.fittedData.significant
						? 'var(--color-success)'
						: 'var(--color-warning-text)'}; font-weight: 600;"
				>
					Perm p-value: {formatP(yResult?.fittedData?.pValue)}
					{#if yResult.fittedData.significant}
						✓ Significant (p &lt; 0.05)
					{:else}
						⚠ Not significant (p ≥ 0.05)
					{/if}
				</p>
			{/if}
		</div>
	</div>
	<div class="control-input-horizontal">
		<div class="control-input">
			{#if p.args.model === 'linear'}
				<p>
					Slope: {yResult?.fittedData?.parameters?.slope?.toFixed(2)}
					<StoreValueButton
						label="Slope"
						getter={() => yResult?.fittedData?.parameters?.slope}
						{...storedValueNames('trend_slope', yId)}
						source="Fit trend (linear)"
					/>
				</p>
				<p>
					Intercept: {yResult?.fittedData?.parameters?.intercept?.toFixed(2)}
					<StoreValueButton
						label="Intercept"
						getter={() => yResult?.fittedData?.parameters?.intercept}
						{...storedValueNames('trend_intercept', yId)}
						source="Fit trend (linear)"
					/>
				</p>
			{:else if p.args.model === 'exponential'}
				<p>
					a: {yResult?.fittedData?.parameters?.a?.toFixed(2)}
					<StoreValueButton
						label="a"
						getter={() => yResult?.fittedData?.parameters?.a}
						{...storedValueNames('trend_a', yId)}
						source="Fit trend (exponential)"
					/>
				</p>
				<p>
					b: {yResult?.fittedData?.parameters?.b?.toFixed(2)}
					<StoreValueButton
						label="b"
						getter={() => yResult?.fittedData?.parameters?.b}
						{...storedValueNames('trend_b', yId)}
						source="Fit trend (exponential)"
					/>
				</p>
			{:else if p.args.model === 'exponentialOffset'}
				<!-- y = c + a·e^(b·x): a at x = 0, b per unit of x, c the asymptote. Blank (NaN)
				     when the fit reduced to a straight line; the node warning says why. -->
				{#each ['a', 'b', 'c'] as k (k)}
					<p>
						{k}: {formatNumber(yResult?.fittedData?.parameters?.[k])}
						<StoreValueButton
							label={k}
							getter={() => yResult?.fittedData?.parameters?.[k]}
							{...storedValueNames(`trend_${k}`, yId)}
							source="Fit trend (exponential + offset)"
						/>
					</p>
				{/each}
			{:else if p.args.model === 'logarithmic'}
				<p>
					a: {yResult?.fittedData?.parameters?.a?.toFixed(2)}
					<StoreValueButton
						label="a"
						getter={() => yResult?.fittedData?.parameters?.a}
						{...storedValueNames('trend_a', yId)}
						source="Fit trend (logarithmic)"
					/>
				</p>
				<p>
					b: {yResult?.fittedData?.parameters?.b?.toFixed(2)}
					<StoreValueButton
						label="b"
						getter={() => yResult?.fittedData?.parameters?.b}
						{...storedValueNames('trend_b', yId)}
						source="Fit trend (logarithmic)"
					/>
				</p>
			{:else if p.args.model === 'polynomial'}
				{#each yResult?.fittedData?.parameters?.coeffs ?? [] as c, i (i)}
					<p>
						c{i}: {c.toFixed(2)}
						<StoreValueButton
							label={'c' + i}
							getter={() => yResult?.fittedData?.parameters?.coeffs?.[i]}
							{...storedValueNames(`trend_c${i}`, yId)}
							source="Fit trend (polynomial)"
						/>
					</p>
				{/each}
			{/if}
			<p>
				Equation:
				{#if p.args.model === 'linear'}
					{yResult?.fittedData?.parameters?.slope?.toFixed(2)}*x + {yResult?.fittedData?.parameters?.intercept?.toFixed(
						2
					)}
				{:else if p.args.model === 'exponential'}
					{yResult?.fittedData?.parameters?.a?.toFixed(
						2
					)}*exp({yResult?.fittedData?.parameters?.b?.toFixed(2)}*x)
				{:else if p.args.model === 'exponentialOffset'}
					{#if yResult?.fittedData?.parameters?.reducedToLine}
						{yResult?.fittedData?.parameters?.slope?.toFixed(2)}*x + {yResult?.fittedData?.parameters?.intercept?.toFixed(
							2
						)} (no curvature)
					{:else}
						{formatNumber(yResult?.fittedData?.parameters?.c)} + {formatNumber(
							yResult?.fittedData?.parameters?.a
						)}*exp({formatNumber(yResult?.fittedData?.parameters?.b)}*x)
					{/if}
				{:else if p.args.model === 'logarithmic'}
					{yResult?.fittedData?.parameters?.a?.toFixed(2)} + {yResult?.fittedData?.parameters?.b?.toFixed(
						2
					)}*ln(x)
				{:else if p.args.model === 'polynomial'}
					{yResult?.fittedData?.parameters?.coeffs
						?.map((c, i) => `${c.toFixed(2)}*x^${i}`)
						.join(' + ')}
				{/if}
			</p>
		</div>
	</div>
{/snippet}

<!-- Output Section -->
<details open>
	<summary class="section-details-summary">Output</summary>
	{#if permutationInProgress}
		<LoadingSpinner message="Running permutation test" detail="{permutationProgress}% complete" />
	{:else if calcError}
		<ErrorBox title="The fit failed." message={calcError} onretry={getTrend} />
	{:else}
		<div class="section-row">
			<div class="section-content">
				{#if p.args.valid && p.args.out.trendx != -1}
					{@const xout = getColumnById(p.args.out.trendx)}
					<div class="tp-outputs">
						<div class="tp-output-row">
							<span class="tp-output-label">{displayNameById(p.args.xIN, 'x')} (shared)</span>
							<ColumnComponent col={xout} />
						</div>
						{#each p.args.yIN ?? [] as yId (yId)}
							{@const outKey = 'trendy_' + yId}
							{@const yOutId = p.args.out[outKey]}
							{#if yOutId >= 0}
								{@const yout = getColumnById(yOutId)}
								{#if yout}
									{@const yResult = trendData?.y_results?.[yId]}
									{@const srcName = displayNameById(Number(yId), yId, labelNamer)}
									{@const permOutKey = 'permstats_' + yId}
									{@const permOutId = p.args.out[permOutKey]}
									{@const permOut = permOutId >= 0 ? getColumnById(permOutId) : null}
									<div class="tp-output-row">
										<span class="tp-output-label">{srcName}</span>
										<ColumnComponent col={yout} />
										{#if permOut}
											<ColumnComponent col={permOut} />
										{/if}
										{#if yResult}
											{@render trendStats(yResult, srcName, yId)}
										{/if}
									</div>
								{/if}
							{/if}
						{/each}
					</div>
				{:else if p.args.valid}
					<p>Preview:</p>
					{#each Object.entries(trendData?.y_results ?? {}) as [yId, yResult] (yId)}
						{@const srcName = displayNameById(Number(yId), yId, labelNamer)}
						<div class="div-line"></div>
						<p><strong>{srcName}</strong></p>
						{@render trendStats(yResult, srcName, yId)}
					{/each}
					{@const xData = trendData.outputXData ?? trendData.t}
					{@const yIds = Object.keys(trendData?.y_results ?? {})}
					{@const totalRows = xData.length}
					<Table
						headers={[
							'x',
							...yIds.map(
								(id) =>
									(trendData.outputXData ? 'predicted ' : 'fitted ') +
									displayNameById(Number(id), id, labelNamer)
							)
						]}
						data={[
							xData.slice(previewStart - 1, previewStart + 5).map((x) => x.toFixed(2)),
							...yIds.map((id) => {
								const yr = trendData.y_results[id];
								const yData = yr.predicted ?? yr.fittedData.fitted;
								return yData.slice(previewStart - 1, previewStart + 5).map((x) => x.toFixed(2));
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
					<p>Need to have valid inputs to create columns.</p>
				{/if}
			</div>
		</div>
	{/if}
</details>
{#if p.args.valid && p.args.out.trendx != -1}
	<div class="tp-stat-actions">
		<button
			class="tp-stat-btn"
			onclick={() =>
				showNodeResultTable({
					sourceNodeId: `tableprocess_${p.id}`,
					resultKey: 'stats',
					title: 'Trend fit stats',
					get: getTrendStatsData
				})}>View stats</button
		>
		<button
			class="tp-stat-btn"
			onclick={() => {
				const { headers, rows } = getTrendStatsData();
				saveStaticDataAsCSV('trend_fit_stats', headers, rows);
			}}>Download stats</button
		>
	</div>
{/if}

<!-- Domain refusals and sample-size cautions. Shown here as well as on the node
     badge, because the badge is a tooltip and the reason a fit produced dashes
     has to be readable without hovering. Same markup as Cosinor / ChiSquared. -->
{#each trendData?.warnings ?? [] as w, wi (wi)}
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
