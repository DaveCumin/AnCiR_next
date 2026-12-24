<script module>
	import { displayNameById } from '$lib/core/columnLabels.js';
	import { normalizeYInputs, migrateLegacyYIN } from '$lib/tableProcesses/tpArgHelpers.js';
	import { writeOutputColumn, writeXOutput } from '$lib/tableProcesses/outputColumns.js';
	// @ts-nocheck
	import { core, appConsts } from '$lib/core/core.svelte';
	import { nodeMemo } from '$lib/core/computeMemo.js';
	import NumberWithUnits from '$lib/components/inputs/NumberWithUnits.svelte';
	import { newBinSizeArgs } from '$lib/tableProcesses/binSizeAuto.svelte.js';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import ControlGroup from '$lib/components/inputs/ControlGroup.svelte';
	import AttributeSelect from '$lib/components/inputs/AttributeSelect.svelte';
	import { minMax as arrayMinMax, isInvalidValue } from '$lib/utils/stats.js';
	// Pure compute (getStatKeys + the windowed loop) lives in utils/ so it can run
	// in the compute worker; getStatKeys is re-exported for the component + tests.
	import {
		getStatKeys,
		computeMovingWindows,
		movingWindowPieces,
		movingPieceParams,
		mergeMovingPieces,
		movingWindowPlan,
		strayWindowWarnings,
		windowSkipMessages,
		alignedFirstStart,
		WINDOW_START_FIRST,
		WINDOW_START_ALIGNED
	} from '$lib/utils/movinganalysis.js';
	import { createTaskLimiter, seriesTasks, stopIfSuperseded } from '$lib/workers/pooledTasks.js';
	import { shouldUseWorkers } from '$lib/workers/workerGate.js';
	import '$lib/utils/movinganalysis.worker-task.js';
	import { binSeriesLead } from '$lib/core/binColumn.js';
	import { rollingDoubleLogisticWarning } from '$lib/utils/doublelogisticReliability.js';
	import { rollingRectWavePlateauWarning } from '$lib/utils/plateauFit.js';
	import { chiSquaredShortRecordWarning } from '$lib/utils/chiSquaredShortRecord.js';
	import { epochFinerWarning } from '$lib/utils/npcra.js';
	import { samplingStep } from '$lib/utils/samplingInterval.js';
	import { periodogramDataNotices } from '$lib/utils/periodogram.js';
	import { PHASE_REFERENCE_START, timeOriginMs } from '$lib/utils/phaseReference.js';
	import {
		resolveNodePhaseReference,
		windowClockOffsets
	} from '$lib/tableProcesses/phaseReferenceSupport.js';
	import { withNewPhaseReference } from '$lib/tableProcesses/phaseReferenceAuto.svelte.js';
	import { clockCacheKey } from '$lib/core/columnTimeZone.js';
	import { NEW_ROLLING_DAY_ARGS } from '$lib/utils/npcraDays.js';
	import { resolveNodeDayStart } from '$lib/tableProcesses/npcraDaySupport.js';
	// MovingAnalysis.test.js imports getStatKeys from this component, and it is also used
	// locally below. `export { <imported binding> }` is a re-export and assigns nothing; the
	// rule misreads it inside a Svelte module script (the same code lints clean in a .js file).
	// eslint-disable-next-line no-import-assign -- re-export of an imported binding, not an assignment
	export { getStatKeys };

	const displayName = 'Moving Analysis';
	const defaults = new Map([
		['xIN', { val: -1 }],
		['yIN', { val: [] }],
		['windowSize', { val: 48 }], // hours
		['stepSize', { val: 12 }], // hours
		// 'start' | 'center' | 'end'
		['binLabel', { val: 'center' }],
		// Where the windows start (utils/movinganalysis.js WINDOW_START_ALIGNED): 'first' sample
		// (what saved sessions computed) or 'aligned' to multiples of the step from x = 0 / local
		// midnight, so nodes on different x columns share window times. A NEW node starts
		// aligned (newNodeArgs). 2026-12-03.
		['windowStart', { val: WINDOW_START_FIRST }],
		// 'periodogram' | 'cosinor' | 'fft' | 'correlogram' | 'rectfit' | 'doublelogistic' | 'trend' | 'summary'
		['analysis', { val: 'periodogram' }],
		// summary-statistics params (analysis === 'summary'): the percentile to
		// report per window, 0-100 (50 = median). Mean/SD have no params.
		['summaryPercentile', { val: 50 }],
		// nonparametric circadian rhythm analysis params (analysis === 'npcra')
		['npcraEpochHours', { val: 1 }],
		['npcraPeriod', { val: 24 }],
		['npcraMWindow', { val: 10 }],
		['npcraLWindow', { val: 5 }],
		// Full days only: each window's record is cut to whole NPCRA periods from its first
		// sample, as nparACT's fulldays = TRUE (utils/npcra.js, FULL DAYS). OFF for a saved
		// session; a NEW node starts with it ON (newNodeArgs below). Decision 2026-11-01.
		['npcraFullDays', { val: false }],
		// Day start and valid-day rule per window (utils/npcraDays.js): first sample and no rule
		// for a saved session (results as before); a NEW node starts its days and windows at
		// midnight, 16 h per day, at least 1 valid day per window (newNodeArgs). Review 2026-12-02.
		['npcraDayStart', { val: 'first' }],
		['npcraDayStartTime', { val: '00:00' }],
		['npcraMinValidHours', { val: 0 }],
		['npcraMinValidDays', { val: 0 }],
		// trend-fit params (used when analysis === 'trend')
		// 'linear' | 'polynomial' | 'logarithmic' | 'exponential'
		['trendModel', { val: 'linear' }],
		['trendPolyDegree', { val: 2 }],
		// periodogram params
		['pgMethod', { val: 'Lomb-Scargle' }], // 'Lomb-Scargle' | 'Chi-squared' | 'Enright'
		['periodMin', { val: 20 }],
		['periodMax', { val: 28 }],
		['periodStep', { val: 0.1 }],
		['pgBinSize', { val: 0.25 }],
		['pgAlpha', { val: 0.05 }],
		// cosinor / shared period params (also used by rectfit + doublelogistic)
		['useFixedPeriod', { val: true }],
		['fixedPeriod', { val: 24 }],
		['nHarmonics', { val: 1 }],
		['Ncurves', { val: 1 }],
		['alpha', { val: 0.05 }],
		// fft params
		['fftFreqStep', { val: 0 }], // 0 = auto (next power of two)
		// correlogram params
		['corrMinLag', { val: 0 }], // 0 = no lower bound (includes lag=0 except for peak-pick)
		['corrMaxLag', { val: 0 }], // 0 = auto (half window)
		// Correlogram normalisation: false = per-lag pair count (N - k), true = standard biased
		// ACF (/N, R acf / MATLAB autocorr). utils/correlogram.js ACF_NORMALIZATIONS.
		['corrBiased', { val: false }],
		// rectangular-wave fit params
		['rwFixKappa', { val: false }],
		['rwFixedKappa', { val: 5 }],
		['rwFixDutyCycle', { val: false }],
		['rwFixedDutyCycle', { val: 0.5 }],
		// double-logistic fit params
		['dlPeriodic', { val: true }],
		['dlFixK1', { val: false }],
		['dlFixedK1', { val: 0.5 }],
		['dlFixK2', { val: false }],
		['dlFixedK2', { val: 0.5 }],
		// What hour 0 means for the rolling phase outputs (M10onset, H<k>_acrophase,
		// C<c>_acrophase, acrophase, onset, offset): 'start' = hours after the first
		// sample (the default), 'clock' = hours after local midnight in the display
		// timezone. Every window is on the same frame either way (review FIT-9).
		['phaseReference', { val: PHASE_REFERENCE_START }],
		// outputs & misc
		['out', { movex: { val: -1 } }],
		['valid', { val: false }],
		['forcollected', { val: false }],
		['collectedType', { val: 'moving' }],
		['preProcesses', { val: [] }],
		['tableProcesses', { val: [] }]
	]);

	export const definition = {
		displayName,
		// The args that add or remove output ports: an edit of one is recorded with the port
		// reconcile it sets off as ONE undo step (mutationService.setFreeTableProcessArg).
		// The args getStatKeys reads (the analysis, and each analysis's own options that change
		// which per-window stats it reports).
		outputShapingArgs: [
			'analysis',
			'pgMethod',
			'useFixedPeriod',
			'nHarmonics',
			'Ncurves',
			'dlPeriodic',
			'trendModel',
			'trendPolyDegree'
		],
		defaults,
		func: movinganalysis,
		// A NEW node's periodogram bin size follows its x (binSizeAuto.svelte.js). Not in
		// `defaults`, so a loaded node keeps its stored pgBinSize (or 0.25 h).
		// A new node's rolling NPCRA also uses whole days only, as nparACT does by default.
		// ... and its phase reference: clock time on a time column (phaseReferenceAuto.svelte.js).
		newNodeArgs: withNewPhaseReference((explicit) => ({
			...newBinSizeArgs(explicit),
			npcraFullDays: true,
			...NEW_ROLLING_DAY_ARGS,
			windowStart: WINDOW_START_ALIGNED
		})),
		columnIdFields: { scalar: ['xIN'], array: ['yIN'] },
		nodeSpec: {
			id: 'tableprocess.movinganalysis',
			inputs: [
				{ name: 'xIN', kind: 'column', cardinality: 'one' },
				{ name: 'yIN', kind: 'column', cardinality: 'many' }
			],
			// The real keys: `movex`, then one `<yId>_<stat>` per wired y and statistic of the
			// chosen analysis (getStatKeys). The second is a placeholder name: its keys start with
			// the y column's id, so there is no fixed prefix to declare.
			outputs: [
				{ name: 'movex', kind: 'column', cardinality: 'one' },
				{ name: '<colId>_<stat>', kind: 'column', cardinality: 'many' }
			]
		}
	};

	// Pieces of work per worker, on average: several, so that workers stay busy when some
	// pieces (windows with more data, a slower fit) take longer than others.
	const PIECES_PER_WORKER = 4;

	/**
	 * The windowed analysis through the worker pool: the series and windows cut into pieces
	 * (utils/movinganalysis.js, "Splitting the windows across workers"), every piece queued
	 * up front (at most one per worker in flight), and each series rebuilt from its pieces
	 * by position, so the result is the single call's whatever order the workers answer in.
	 */
	async function computeMovingWindowsPooled(maParams, ctx) {
		const limiter = createTaskLimiter({ isStale: ctx?.isStale });
		const pieces = movingWindowPieces(
			maParams.ys.length,
			maParams.starts.length,
			limiter.limit * PIECES_PER_WORKER
		);
		const tasks = seriesTasks(
			pieces.map(
				(piece) => () => limiter.run('movingAnalysis.compute', movingPieceParams(maParams, piece))
			)
		);
		const perY = [];
		for (let i = 0; i < pieces.length; ) {
			const parts = [];
			const series = pieces[i].series;
			for (; i < pieces.length && pieces[i].series === series; i++) {
				parts.push((await tasks.take(i))[0]);
			}
			perY.push(mergeMovingPieces(maParams.statKeys, parts));
		}
		return perY;
	}

	/**
	 * @param {object} argsIN  the node args
	 * @param {{isStale?: () => boolean}} [ctx]  from the compute runner: true once this run's
	 *   result is no longer wanted, so its remaining worker tasks are not sent
	 */
	export async function movinganalysis(argsIN, ctx = {}) {
		const xIN = argsIN.xIN;
		const yINs = normalizeYInputs(argsIN.yIN);
		const windowSize = Number(argsIN.windowSize);
		const stepSize = Number(argsIN.stepSize);
		const xOUT = argsIN.out?.movex;

		const empty = { bins: [], y_results: {}, statKeys: [], originTime_ms: null, warnings: [] };

		if (
			xIN == null ||
			xIN === -1 ||
			!getColumnById(xIN) ||
			yINs.length === 0 ||
			!(windowSize > 0) ||
			!(stepSize > 0)
		) {
			return [empty, false];
		}

		const tCol = getColumnById(xIN);
		const isTimeX = tCol.type === 'time';
		const tAll = isTimeX ? tCol.hoursSinceStart : tCol.getData();
		// hoursSinceStart is relative to min(getData()), so anchor origin to the
		// same baseline; using getData()[0] breaks when the first row is null or
		// when the data isn't sorted.
		const originTime_ms = isTimeX ? timeOriginMs(tCol) : null;

		// House missing-value rule (isInvalidValue): null, NaN AND blank strings are
		// missing — hoursSinceStart preserves null for filtered rows, and a blank
		// cell must not coerce to 0 (v72.28).
		const validX = tAll.filter((v) => !isInvalidValue(v));
		if (validX.length < 3) return [empty, false];
		const { min: firstX } = arrayMinMax(validX);
		if (firstX == null) return [empty, false];
		// The record starts at its first sample; a series of bin centres starts at the start
		// of its first bin (core/binColumn.js), so its windows sit where the raw series' do.
		const binLead = binSeriesLead(tCol, firstX);
		const xMin = firstX - binLead;
		// Rolling NPCRA days that start on the clock (or a value of x): the windows start on the
		// first day boundary at or after the first sample (utils/npcraDays.js).
		const npcraPeriod = Number(argsIN.npcraPeriod) > 0 ? Number(argsIN.npcraPeriod) : 24;
		const dayStart =
			argsIN.analysis === 'npcra'
				? resolveNodeDayStart(argsIN.npcraDayStart, argsIN.npcraDayStartTime, tCol, npcraPeriod)
				: null;
		const dayOrigin = dayStart?.origin ?? null;
		// Otherwise, aligned windows start on multiples of the step from x = 0 (a number x) or local
		// midnight on the x column's clock (a time x): utils/movinganalysis.js WINDOW_START_ALIGNED.
		const alignOrigin =
			dayOrigin == null && argsIN.windowStart === WINDOW_START_ALIGNED
				? resolveNodeDayStart('midnight', '00:00', tCol, 24).origin
				: null;
		const firstStart =
			dayOrigin != null
				? dayOrigin + Math.ceil((xMin - dayOrigin) / npcraPeriod - 1e-9) * npcraPeriod
				: alignOrigin != null
					? alignedFirstStart(xMin, alignOrigin, stepSize, samplingStep(validX))
					: binLead > 0
						? xMin
						: null;
		// Every complete window over the sampled span (last sample + one sampling step), see
		// movingWindowStarts: judging on the last sample time dropped the last full window.
		const { starts, leftOut } = movingWindowPlan(validX, windowSize, stepSize, firstStart);
		if (starts.length === 0) return [empty, false];

		const binLabel = argsIN.binLabel ?? 'center';
		const binOffset = binLabel === 'start' ? 0 : binLabel === 'end' ? windowSize : windowSize / 2;
		const bins = starts.map((s) => s + binOffset);

		const statKeys = getStatKeys(argsIN);
		const y_results = {};
		let anyValid = false;

		// Resolve y data on the main thread (needs core), then run the heavy
		// windowed loop — off-thread when the aggregate work (windows × series) is
		// large enough, else inline. The sync fallback keeps results identical.
		const yEntries = [];
		for (const yId of yINs) {
			if (yId == null || yId === -1) continue;
			const yCol = getColumnById(yId);
			if (!yCol) continue;
			yEntries.push({ yId, yData: yCol.getData() });
		}
		// One phase frame for every window: the record start, plus the node's reference. In
		// clock time each window takes the offset in force at its centre when the record
		// crosses a daylight-saving change (decision 6; null keeps the one offset).
		const phaseRef = resolveNodePhaseReference(argsIN, tCol, { perWindow: true });
		const windowOffsetHours = isTimeX
			? windowClockOffsets(
					phaseRef,
					starts.map((s) => s + windowSize / 2)
				)
			: null;
		const maParams = {
			tAll,
			ys: yEntries.map((e) => e.yData),
			starts,
			windowSize,
			statKeys,
			args: argsIN,
			phase: { recordStart: xMin, ref: phaseRef, windowOffsetHours, dayOrigin, binLead }
		};
		const perY = shouldUseWorkers({ work: starts.length * yEntries.length })
			? await computeMovingWindowsPooled(maParams, ctx)
			: computeMovingWindows(maParams);
		stopIfSuperseded(ctx); // no await from here to the writes
		for (let i = 0; i < yEntries.length; i++) {
			y_results[yEntries[i].yId] = perY[i];
			anyValid = true;
		}

		// Skipped windows leave blank cells in the output columns with nothing on
		// screen to say why (the silent case that prompted this: a logarithmic
		// trend window containing x <= 0 was dropped without a word). Turn each
		// per-y `__skips` tally into sentences for the node's warnings badge.
		const warnings = strayWindowWarnings(validX, leftOut);
		if (phaseRef.warning) warnings.push(phaseRef.warning);
		for (let i = 0; i < yEntries.length; i++) {
			// Name the series only when there are several — a single-input node's
			// warning reads cleaner without "for <column>" in every sentence.
			const label = yEntries.length > 1 ? displayNameById(yEntries[i].yId, `y${i + 1}`) : '';
			warnings.push(
				...windowSkipMessages(perY[i]?.__skips, label, {
					polyDegree: argsIN.trendPolyDegree,
					npcraMinValidHours: argsIN.npcraMinValidHours,
					npcraMinValidDays: argsIN.npcraMinValidDays
				})
			);
			// Double-logistic windows with shallow edges or a weak rhythm (decision
			// 2026-11-01). Words only; the window fits are unchanged.
			if (argsIN.analysis === 'doublelogistic') {
				const w = rollingDoubleLogisticWarning(perY[i], {
					periodic: !!argsIN.dlPeriodic,
					fixedPeriod: argsIN.fixedPeriod ?? 24,
					label
				});
				if (w) warnings.push(w);
			}
			// Rectangular-wave windows whose fitted curve does not reach its plateaus (smooth
			// data; decision 2026-12-13, utils/plateauFit.js). Words only.
			if (argsIN.analysis === 'rectfit') {
				const w = rollingRectWavePlateauWarning(perY[i], { label });
				if (w) warnings.push(w);
			}
		}

		// Every window is as long as windowSize, so a window too short for the chi-squared test
		// (decision 2026-11-01: the test is kept, the user is told) is one warning for the node.
		if (argsIN.analysis === 'periodogram' && argsIN.pgMethod === 'Chi-squared') {
			const short = chiSquaredShortRecordWarning({
				length: windowSize,
				periodMax: argsIN.periodMax,
				hours: isTimeX,
				perWindow: true
			});
			if (short) warnings.push(short);
		}

		// A bin finer than the data support (Chi-squared, Enright) is a property of the sampling
		// and the window length, the same for every window: one warning for the node
		// (utils/periodogram.js periodogramDataNotices, judged at the longest period tested). The
		// trend notice is left out: a trend is a property of each window, not of the node. Only
		// the times matter here, so x stands in for the values.
		if (argsIN.analysis === 'periodogram' && argsIN.pgMethod !== 'Lomb-Scargle') {
			warnings.push(
				...periodogramDataNotices({
					method: argsIN.pgMethod,
					times: validX,
					values: validX,
					binSize: argsIN.pgBinSize ?? 0.25,
					periodStep: argsIN.periodStep ?? 0.1,
					length: windowSize,
					period: argsIN.periodMax,
					hours: isTimeX,
					trend: false
				})
			);
		}

		// An NPCRA epoch shorter than the sampling interval (same text as NonparametricRA).
		if (argsIN.analysis === 'npcra') {
			const finer = epochFinerWarning(argsIN.npcraEpochHours ?? 1, samplingStep(validX));
			if (finer) warnings.push(finer);
			if (dayStart?.warning) warnings.push(dayStart.warning);
			if (dayStart?.dstNote) warnings.push(dayStart.dstNote);
		}

		// Apply pre-processes to each stat array before writing
		for (const pp of argsIN.preProcesses ?? []) {
			if (!pp.processName) continue;
			const proc = appConsts.processMap.get(pp.processName);
			if (!proc?.func) continue;
			for (const yId of yINs) {
				const ys = y_results[yId];
				if (!ys) continue;
				for (const k of statKeys) {
					ys[k] = proc.func(ys[k], pp.processArgs ?? {});
				}
			}
		}

		if (anyValid && xOUT != null && xOUT !== -1) {
			const processHash = crypto.randomUUID();
			// For time inputs writeXOutput stores actual ms timestamps so the column
			// reads as real time data. windowSize/stepSize stay on the column as
			// metadata so plots can show window extent.
			if (writeXOutput(xOUT, bins, { originTime_ms, processHash })) {
				const xColOut = getColumnById(xOUT);
				xColOut.binWidth = windowSize;
				xColOut.binStep = stepSize;
				xColOut.originTime_ms = originTime_ms;
			}

			for (const yId of yINs) {
				const ys = y_results[yId];
				if (!ys) continue;
				for (const k of statKeys) {
					writeOutputColumn(argsIN.out?.[`${yId}_${k}`], ys[k], { processHash });
				}
			}
		}

		return [
			{ bins, y_results, statKeys, originTime_ms, warnings, dayStartLabel: dayStart?.label },
			anyValid
		];
	}
</script>

<script>
	// @ts-nocheck
	import ColumnSelector from '$lib/components/inputs/ColumnSelector.svelte';
	import ColumnComponent from '$lib/core/Column.svelte';
	import Table from '$lib/components/plotbits/Table.svelte';
	import { Column, getColumnById, removeColumn } from '$lib/core/Column.svelte';
	import { pushObj } from '$lib/core/core.svelte.js';
	import { onMount, untrack } from 'svelte';
	import { useBinSizeAuto, stopFollowingSampling } from '$lib/tableProcesses/binSizeAuto.svelte.js';
	import { periodInputProps, periodUnitForColumn } from '$lib/utils/periodUnits.js';
	import { formatTimeFromUNIX } from '$lib/utils/time/TimeUtils.js';
	import LoadingSpinner from '$lib/components/LoadingSpinner.svelte';
	import ErrorBox from '$lib/components/reusables/ErrorBox.svelte';
	import { createComputeRunner } from '$lib/core/asyncCompute.js';
	import { clearOutputColumns } from '$lib/tableProcesses/outputColumns.js';
	import PhaseReferenceSelect from '$lib/components/inputs/PhaseReferenceSelect.svelte';
	import { usePhaseReferenceAuto } from '$lib/tableProcesses/phaseReferenceAuto.svelte.js';
	import NpcraDaySettings from '$lib/components/inputs/NpcraDaySettings.svelte';
	import NpcraDaysReport from '$lib/components/reusables/NpcraDaysReport.svelte';
	import { npcraMethodLine } from '$lib/utils/npcraDays.js';

	let { p = $bindable(), hideInputs = false } = $props();

	// Backward compat: convert legacy single yIN to array
	migrateLegacyYIN(p.args);
	if (typeof p.args.out !== 'object' || p.args.out === null) {
		p.args.out = { movex: -1 };
	}
	// Initialise trend-fit args for sessions saved before the trend analysis
	// option existed.
	if (p.args.trendModel === undefined) p.args.trendModel = 'linear';
	if (p.args.trendPolyDegree === undefined) p.args.trendPolyDegree = 2;
	// Initialise summary-statistics args for sessions saved before the summary
	// analysis option existed. `=== undefined` (not falsy) so a saved 0 survives.
	if (p.args.summaryPercentile === undefined) p.args.summaryPercentile = 50;
	// Stored explicitly: a session saved before the rolling NPCRA day start and valid-day rule
	// keeps days from each window's first sample and every day (utils/npcraDays.js).
	// The NPCRA settings themselves: a node saved before it ever showed NPCRA has none, and the
	// panel's fields showed empty although the compute used these same defaults.
	if (p.args.npcraEpochHours === undefined) p.args.npcraEpochHours = 1;
	if (p.args.npcraPeriod === undefined) p.args.npcraPeriod = 24;
	if (p.args.npcraMWindow === undefined) p.args.npcraMWindow = 10;
	if (p.args.npcraLWindow === undefined) p.args.npcraLWindow = 5;
	if (p.args.npcraDayStart === undefined) p.args.npcraDayStart = 'first';
	if (p.args.windowStart === undefined) p.args.windowStart = WINDOW_START_FIRST;
	if (p.args.npcraDayStartTime === undefined) p.args.npcraDayStartTime = '00:00';
	if (p.args.npcraMinValidHours === undefined) p.args.npcraMinValidHours = 0;
	if (p.args.npcraMinValidDays === undefined) p.args.npcraMinValidDays = 0;

	let result = $state();
	let mounted = $state(false);
	let calculating = $state(false);
	// The message of the last failed compute, shown with a Retry (ROB-11).
	let calcError = $state(null);
	let previewStart = $state(1);

	// for reactivity -----------
	let xIN_col = $derived.by(() => (p.args.xIN >= 0 ? getColumnById(p.args.xIN) : null));
	// A new node reports clock time on a time x until the user picks a reference.
	usePhaseReferenceAuto(p, () => xIN_col);
	useBinSizeAuto(p, () => xIN_col);
	// The controls are in the units of x: hours for a time column, its own numbers otherwise.
	let xUnit = $derived(periodUnitForColumn(xIN_col));
	let perXUnit = $derived(xUnit === 'h' ? 'cycles/h' : 'cycles per x unit');
	let xIsTime = $derived(xIN_col?.type === 'time');

	let currentStatKeys = $derived.by(() => getStatKeys(p.args));

	let getHash = $derived.by(() => {
		let out = '';
		out += xIN_col?.getDataHash ?? '';
		for (const yId of p.args.yIN ?? []) {
			const col = yId >= 0 ? getColumnById(yId) : null;
			out += col?.getDataHash ?? '';
		}
		out +=
			p.args.windowSize +
			'|' +
			p.args.stepSize +
			'|' +
			p.args.binLabel +
			'|' +
			(p.args.windowStart ?? WINDOW_START_FIRST) +
			(p.args.windowStart === WINDOW_START_ALIGNED ? '@' + clockCacheKey(xIN_col) : '') +
			'|' +
			p.args.analysis +
			'|' +
			p.args.pgMethod +
			'|' +
			p.args.periodMin +
			'|' +
			p.args.periodMax +
			'|' +
			p.args.periodStep +
			'|' +
			p.args.pgBinSize +
			'|' +
			p.args.useFixedPeriod +
			'|' +
			p.args.fixedPeriod +
			'|' +
			p.args.nHarmonics +
			'|' +
			p.args.Ncurves +
			'|' +
			p.args.fftFreqStep +
			'|' +
			p.args.corrMinLag +
			'|' +
			p.args.corrMaxLag +
			'|' +
			p.args.corrBiased +
			'|' +
			p.args.rwFixKappa +
			'|' +
			p.args.rwFixedKappa +
			'|' +
			p.args.rwFixDutyCycle +
			'|' +
			p.args.rwFixedDutyCycle +
			'|' +
			p.args.dlPeriodic +
			'|' +
			p.args.dlFixK1 +
			'|' +
			p.args.dlFixedK1 +
			'|' +
			p.args.dlFixK2 +
			'|' +
			p.args.dlFixedK2 +
			'|' +
			(p.args.trendModel ?? '') +
			'|' +
			(p.args.trendPolyDegree ?? '') +
			'|' +
			currentStatKeys.join(',');
		// These change the result but were missing from this hash. While the memo
		// was component-local a view switch recomputed anyway and hid it; now that
		// the memo survives a remount, an omission here means an edit is ignored.
		out +=
			'|' +
			p.args.alpha +
			'|' +
			p.args.npcraEpochHours +
			'|' +
			p.args.npcraLWindow +
			'|' +
			p.args.npcraMWindow +
			'|' +
			p.args.npcraPeriod +
			'|' +
			(p.args.npcraFullDays === true) +
			'|' +
			p.args.npcraDayStart +
			'@' +
			p.args.npcraDayStartTime +
			(p.args.npcraDayStart && p.args.npcraDayStart !== 'first'
				? '@' + clockCacheKey(xIN_col)
				: '') +
			'|' +
			p.args.npcraMinValidHours +
			'|' +
			p.args.npcraMinValidDays +
			'|' +
			p.args.pgAlpha +
			'|' +
			(p.args.summaryPercentile ?? '');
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
		if (result !== undefined) memo.payload = result;
	});
	function restore(cached) {
		result = cached;
		// The memo carries the warnings the compute produced; the badge must
		// come back with the panel (the compute effect won't fire to re-set it).
		p.warnings = cached?.warnings ?? [];
	}
	// Every mounted instance follows the shared result: with the node expanded on
	// the canvas AND selected in the control panel there are two, and only the
	// first to run the compute effect claims the hash and computes (see
	// computeMemo.js).
	$effect(() => memo.follow(getHash, restore));

	$effect(() => {
		const h = getHash;
		if (!mounted) return;
		if (memo.hash !== h) {
			untrack(() => recompute());
		}
	});

	// Reconcile output columns whenever yIN or stat-key set changes
	$effect(() => {
		void p.args.yIN; // dependency reads: re-reconcile when the Y selection
		void currentStatKeys; // or the stat-key set changes
		if (!mounted) return;
		// Defer reconcile out of the effect: syncStatColumns() calls `new Column()`,
		// whose $derived fields go inert if created while this effect is the active
		// reaction (Svelte derived_inert). A microtask has no active effect → root-owned.
		queueMicrotask(() =>
			untrack(() => {
				if (syncStatColumns()) recompute();
			})
		);
	});

	// try/finally, error state, success-only memo commit: see core/asyncCompute.js.
	const runner = createComputeRunner({
		memo,
		// Published to the memo by the run itself, so a result still lands when this
		// instance is destroyed mid-compute (computeMemo.js).
		payload: () => result,
		node: p,
		label: 'Moving analysis',
		setBusy: (v) => (calculating = v),
		setError: (m) => (calcError = m)
	});
	function recompute() {
		previewStart = 1;
		runner.run(
			untrack(() => getHash),
			(ctx) => untrack(() => movinganalysis(p.args, ctx)),
			([data, valid]) => {
				result = data;
				// Surfaces on the canvas node (CompactNode / TableProcessNode read
				// tp.warnings) — derived from THIS compute, never persisted, so it
				// cannot go stale.
				p.warnings = data?.warnings ?? [];
				p.args.valid = valid;
			},
			() => {
				result = undefined;
				p.warnings = [];
				p.args.valid = false;
				clearOutputColumns(p.args.out);
			}
		);
	}

	/**
	 * Add/remove output columns so that the committed set of `out` keys
	 * matches exactly {movex} ∪ {`${yId}_${statKey}` for every selected Y}.
	 * Returns true when anything changed so the caller can recompute.
	 */
	function syncStatColumns() {
		// Free table-process nodes (the dataflow model) have no `parent`; reconcile
		// the output columns in core.data directly so changing the analysis (which
		// changes the stat-key set) updates the node's output ports. Only touch
		// `parent.columnRefs` when a legacy parent container actually exists.
		const activeIds = new Set((p.args.yIN ?? []).map(Number).filter((id) => id >= 0));
		const wantedKeys = currentStatKeys;
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local desired-key set inside syncStatColumns(); never read reactively
		const desired = new Set(['movex']);
		for (const yId of activeIds) {
			for (const k of wantedKeys) desired.add(`${yId}_${k}`);
		}

		let changed = false;

		// Stale output keys (present, no longer wanted, excluding the shared movex).
		// Reuse a stale column for a missing key with the SAME stat suffix so the
		// output column id stays stable across an in-place Y swap (e.g. a node
		// spliced upstream) — downstream consumers stay connected instead of orphaned.
		const staleKeys = Object.keys(p.args.out ?? {}).filter(
			(k) => k !== 'movex' && !desired.has(k) && Number(p.args.out[k]) >= 0
		);
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local stale-key pool inside syncStatColumns(); never read reactively
		const staleBySuffix = new Map();
		for (const k of staleKeys) {
			const suffix = k.slice(k.indexOf('_') + 1);
			if (!staleBySuffix.has(suffix)) staleBySuffix.set(suffix, []);
			staleBySuffix.get(suffix).push(k);
		}
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local bookkeeping of reused keys inside syncStatColumns(); never read reactively
		const reusedStale = new Set();
		for (const yId of activeIds) {
			const srcName = getColumnById(yId)?.name ?? String(yId); // stored name, not display: seeds the output column name
			for (const k of wantedKeys) {
				const key = `${yId}_${k}`;
				if (Number(p.args.out[key]) >= 0) continue;
				const pool = staleBySuffix.get(k);
				if (pool && pool.length) {
					const oldKey = pool.shift();
					const colId = p.args.out[oldKey];
					delete p.args.out[oldKey];
					reusedStale.add(oldKey);
					p.args.out[key] = colId;
					const col = getColumnById(colId);
					if (col) col.name = `${srcName}_${k}`;
					changed = true;
				}
			}
		}

		// Delete any stale keys that weren't reused.
		for (const key of staleKeys) {
			if (reusedStale.has(key)) continue;
			const colId = p.args.out[key];
			if (colId != null && colId >= 0) {
				core.rawData.delete(colId);
				removeColumn(colId);
				if (p.parent) {
					p.parent.columnRefs = p.parent.columnRefs.filter((id) => id !== colId);
				}
			}
			delete p.args.out[key];
			changed = true;
		}

		// Ensure movex exists
		if (p.args.out.movex == null || p.args.out.movex < 0) {
			const xCol = new Column({});
			xCol.name = `movex_${p.id}`;
			pushObj(xCol);
			if (p.parent) p.parent.columnRefs = [xCol.id, ...p.parent.columnRefs];
			p.args.out.movex = xCol.id;
			changed = true;
		}

		// Add missing stat columns for each active Y
		for (const yId of activeIds) {
			const srcName = getColumnById(yId)?.name ?? String(yId); // stored name, not display: seeds the output column name
			for (const k of wantedKeys) {
				const key = `${yId}_${k}`;
				if (p.args.out[key] == null || p.args.out[key] === -1) {
					const col = new Column({});
					col.name = `${srcName}_${k}`;
					pushObj(col);
					if (p.parent) p.parent.columnRefs = [col.id, ...p.parent.columnRefs];
					p.args.out[key] = col.id;
					changed = true;
				}
			}
		}

		return changed;
	}

	// Exclude own output column IDs from selectors
	let ownOutIds = $derived.by(() =>
		Object.values(p.args.out ?? {}).filter((v) => typeof v === 'number' && v >= 0)
	);

	let yExcludeIds = $derived.by(() => {
		if (hideInputs) return [];
		const ids = [p.args.xIN, ...ownOutIds];
		return ids.filter((id) => id >= 0);
	});

	onMount(() => {
		// Put the previous result back before anything else: the compute effect
		// skips when nothing changed, and this state died with the last instance.
		// Whether the cached result came back. The placeholder branch below must not
		// overwrite it: that placeholder is rebuilt from the baked output columns alone
		// and carries none of the derived stats, and since the memo already holds this
		// hash the compute effect will not fire to replace it — so the panel would stay
		// stat-less until an input changed.
		const restoredFromMemo = memo.has(getHash);
		if (restoredFromMemo) restore(memo.payload);
		if (!p.args.out) p.args.out = { movex: -1 };
		// Initial sync creates movex + per-(Y,stat) columns if they don't exist
		const needsCompute = syncStatColumns();

		if (needsCompute) {
			recompute();
		} else if (!restoredFromMemo) {
			// Try to load existing data from rawData
			const xKey = p.args.out.movex;
			if (xKey >= 0 && core.rawData.has(xKey) && core.rawData.get(xKey).length > 0) {
				const storedX = core.rawData.get(xKey);
				const xOutCol = getColumnById(xKey);
				const originTime_ms = xOutCol?.originTime_ms ?? null;
				// Convert stored ms timestamps back to hour offsets for the in-memory
				// preview (which expects bins to be hours so labelForBin can render).
				const bins =
					originTime_ms != null ? storedX.map((ms) => (ms - originTime_ms) / 3600000) : storedX;
				const y_results = {};
				for (const yId of p.args.yIN ?? []) {
					const per = {};
					for (const k of currentStatKeys) {
						const outKey = `${yId}_${k}`;
						const outId = p.args.out[outKey];
						if (outId >= 0 && core.rawData.has(outId)) {
							per[k] = core.rawData.get(outId);
						}
					}
					y_results[yId] = per;
				}
				result = { bins, y_results, statKeys: currentStatKeys, originTime_ms };
				p.args.valid = true;
				// The saved outputs only fill the panel until the compute effect runs; they are
				// never trusted as current (the file may predate a fix, or the inputs), so the memo
				// hash is not pinned here and the node recomputes from its inputs once mounted.
			}
		}
		mounted = true;
	});

	function labelForBin(binHrs) {
		if (xIsTime && result?.originTime_ms != null) {
			return {
				isTime: true,
				raw: formatTimeFromUNIX(result.originTime_ms + binHrs * 3600000, xIN_col),
				computed: binHrs.toFixed(2)
			};
		}
		return binHrs.toFixed(2);
	}
</script>

<!-- Input Section -->
{#if !hideInputs}
	<div class="section-row">
		<div class="tableProcess-label"><span>Input</span></div>
		<div class="control-input-vertical">
			<ControlInput label="Time (x)" associate={false}>
				<ColumnSelector bind:value={p.args.xIN} />
			</ControlInput>
			<ControlInput label="Values (y)" associate={false}>
				<ColumnSelector bind:value={p.args.yIN} excludeColIds={yExcludeIds} multiple={true} />
			</ControlInput>
		</div>
	</div>
{/if}

<!-- Window Parameters -->
<div class="section-row">
	<div class="tableProcess-label"><span>Window</span></div>
	<div class="control-input-horizontal">
		<ControlInput label={`Window size (${xUnit})`}>
			<NumberWithUnits bind:value={p.args.windowSize} min="0.1" step="0.5" />
		</ControlInput>
		<ControlInput label={`Step size (${xUnit})`}>
			<NumberWithUnits bind:value={p.args.stepSize} min="0.1" step="0.5" />
		</ControlInput>
		<ControlInput label="Bin label">
			<AttributeSelect
				bind:value={p.args.binLabel}
				options={['start', 'center', 'end']}
				optionsDisplay={['Window start', 'Window center', 'Window end']}
			/>
		</ControlInput>
		<ControlInput label="Windows start at">
			<AttributeSelect
				bind:value={p.args.windowStart}
				options={['first', 'aligned']}
				optionsDisplay={[
					'First sample',
					xIN_col?.type === 'time' ? 'Step grid from midnight' : 'Step grid from x = 0'
				]}
			/>
		</ControlInput>
	</div>
</div>

<!-- Analysis Parameters -->
<div class="section-row">
	<div class="tableProcess-label"><span>Analysis</span></div>
	<div class="control-input-horizontal">
		<ControlInput label="Analysis">
			<AttributeSelect
				bind:value={p.args.analysis}
				options={[
					'summary',
					'periodogram',
					'cosinor',
					'npcra',
					'fft',
					'correlogram',
					'rectfit',
					'doublelogistic',
					'trend'
				]}
				optionsDisplay={[
					'Summary (mean/SD/percentile)',
					'Periodogram',
					'Cosinor',
					'Nonparametric (IS/IV/RA)',
					'FFT',
					'Correlogram',
					'Rectangular wave fit',
					'Double logistic fit',
					'Trend fit'
				]}
			/>
		</ControlInput>
	</div>
	{#if ['npcra', 'cosinor', 'rectfit', 'doublelogistic'].includes(p.args.analysis)}
		<!-- Only the analyses with phase outputs (onsets, acrophases) use it. -->
		<div class="control-input-horizontal">
			<PhaseReferenceSelect
				bind:value={p.args.phaseReference}
				owner={p}
				{xIsTime}
				xCol={xIN_col}
				numericOrigin={p.args.analysis === 'npcra' ? 'the first sample' : 'x = 0'}
			/>
		</div>
	{/if}

	{#if p.args.analysis === 'summary'}
		<div class="control-input-horizontal">
			<ControlInput label="Percentile (0–100; 50 = median)">
				<NumberWithUnits bind:value={p.args.summaryPercentile} min="0" max="100" step="5" />
			</ControlInput>
		</div>
	{:else if p.args.analysis === 'periodogram'}
		<div class="control-input-horizontal">
			<ControlInput label="Method">
				<AttributeSelect
					bind:value={p.args.pgMethod}
					options={['Lomb-Scargle', 'Chi-squared', 'Enright']}
					optionsDisplay={['Lomb-Scargle', 'Chi-squared', 'Enright']}
				/>
			</ControlInput>
		</div>
		<div class="control-input-horizontal">
			<ControlGroup label={`Period range (${xUnit})`}>
				<ControlInput label="Min">
					<NumberWithUnits bind:value={p.args.periodMin} min="0.01" step="0.5" />
				</ControlInput>
				<ControlInput label="Max">
					<NumberWithUnits bind:value={p.args.periodMax} min="0.01" step="0.5" />
				</ControlInput>
				<ControlInput label="Step">
					<NumberWithUnits bind:value={p.args.periodStep} min="0.001" step="0.01" />
				</ControlInput>
			</ControlGroup>
		</div>
		{#if p.args.pgMethod === 'Chi-squared' || p.args.pgMethod === 'Enright'}
			<div class="control-input-horizontal">
				<ControlInput label={`Bin size (${xUnit})`}>
					<NumberWithUnits
						bind:value={p.args.pgBinSize}
						onInput={() => stopFollowingSampling(p.args)}
						{...periodInputProps(p.args.pgBinSize)}
					/>
				</ControlInput>
			</div>
			{#if p.args.pgBinSizeAuto}
				<p class="pg-note">Bin size follows the median sampling interval.</p>
			{/if}
			{#if p.args.pgMethod === 'Enright'}
				<p class="pg-note">
					Power is Enright's amplitude A<sub>p</sub>, the standard deviation of the period-folded
					column means, in the units of y. There is no significance threshold.
				</p>
			{/if}
		{/if}
	{:else if p.args.analysis === 'cosinor'}
		<div class="control-input-horizontal">
			<div class="control-input">
				<label>
					<input type="checkbox" bind:checked={p.args.useFixedPeriod} />
					Use fixed period
				</label>
			</div>
		</div>
		{#if p.args.useFixedPeriod}
			<div class="control-input-horizontal">
				<ControlInput label={`Period (${xUnit})`}>
					<NumberWithUnits bind:value={p.args.fixedPeriod} min="0.1" step="0.5" />
				</ControlInput>
				<ControlInput label="N harmonics">
					<NumberWithUnits bind:value={p.args.nHarmonics} min="1" step="1" />
				</ControlInput>
			</div>
		{:else}
			<div class="control-input-horizontal">
				<ControlInput label="N cosine curves">
					<NumberWithUnits bind:value={p.args.Ncurves} min="1" step="1" />
				</ControlInput>
			</div>
		{/if}
	{:else if p.args.analysis === 'npcra'}
		<div class="control-input-horizontal">
			<ControlInput label={`Epoch (${xUnit})`}>
				<NumberWithUnits bind:value={p.args.npcraEpochHours} min="0.01" step="0.25" />
			</ControlInput>
			<ControlInput label={`Period (${xUnit})`}>
				<NumberWithUnits bind:value={p.args.npcraPeriod} min="1" step="1" />
			</ControlInput>
		</div>
		<div class="control-input-horizontal">
			<ControlInput label={`M window (${xUnit})`}>
				<NumberWithUnits bind:value={p.args.npcraMWindow} min="1" step="1" />
			</ControlInput>
			<ControlInput label={`L window (${xUnit})`}>
				<NumberWithUnits bind:value={p.args.npcraLWindow} min="1" step="1" />
			</ControlInput>
		</div>
		<div class="control-input-horizontal">
			<label
				class="control-input-checkbox"
				title="Cut each window to whole periods (from the day start), as nparACT does"
			>
				<input type="checkbox" bind:checked={p.args.npcraFullDays} />
				<span class="ci-label">Full days only</span>
			</label>
		</div>
		<NpcraDaySettings
			bind:dayStart={p.args.npcraDayStart}
			bind:dayStartTime={p.args.npcraDayStartTime}
			bind:minValidHours={p.args.npcraMinValidHours}
			bind:minValidDays={p.args.npcraMinValidDays}
			{xIsTime}
			rolling
		/>
	{:else if p.args.analysis === 'fft'}
		<div class="control-input-horizontal">
			<ControlInput label={`Frequency step (${perXUnit}; 0 = auto)`}>
				<NumberWithUnits bind:value={p.args.fftFreqStep} min="0" step="0.001" />
			</ControlInput>
		</div>
	{:else if p.args.analysis === 'correlogram'}
		<div class="control-input-horizontal">
			<ControlInput label={`Min lag (${xUnit})`}>
				<NumberWithUnits bind:value={p.args.corrMinLag} min="0" step="1" />
			</ControlInput>
			<ControlInput label={`Max lag (${xUnit}; 0 = half window)`}>
				<NumberWithUnits bind:value={p.args.corrMaxLag} min="0" step="1" />
			</ControlInput>
		</div>
		<div class="control-input-horizontal">
			<ControlInput label="Standard ACF (÷N, as R acf / MATLAB autocorr)">
				<input type="checkbox" bind:checked={p.args.corrBiased} />
			</ControlInput>
		</div>
	{:else if p.args.analysis === 'rectfit'}
		<div class="control-input-horizontal">
			<div class="control-input">
				<label>
					<input type="checkbox" bind:checked={p.args.useFixedPeriod} />
					Fixed period
				</label>
			</div>
			{#if p.args.useFixedPeriod}
				<ControlInput label={`Period (${xUnit})`}>
					<NumberWithUnits bind:value={p.args.fixedPeriod} min="0.1" step="0.5" />
				</ControlInput>
			{/if}
		</div>
		<div class="control-input-horizontal">
			<div class="control-input">
				<label>
					<input type="checkbox" bind:checked={p.args.rwFixKappa} />
					Fixed sharpness (κ)
				</label>
			</div>
			{#if p.args.rwFixKappa}
				<ControlInput label="κ">
					<NumberWithUnits bind:value={p.args.rwFixedKappa} min="0.01" step="0.5" />
				</ControlInput>
			{/if}
		</div>
		<div class="control-input-horizontal">
			<div class="control-input">
				<label>
					<input type="checkbox" bind:checked={p.args.rwFixDutyCycle} />
					Fixed duty cycle
				</label>
			</div>
			{#if p.args.rwFixDutyCycle}
				<ControlInput label="Duty cycle (0–1)">
					<NumberWithUnits bind:value={p.args.rwFixedDutyCycle} min="0.01" max="0.99" step="0.05" />
				</ControlInput>
			{/if}
		</div>
	{:else if p.args.analysis === 'doublelogistic'}
		<div class="control-input-horizontal">
			<div class="control-input">
				<label>
					<input type="checkbox" bind:checked={p.args.dlPeriodic} />
					Periodic (tiled)
				</label>
			</div>
			{#if p.args.dlPeriodic}
				<div class="control-input">
					<label>
						<input type="checkbox" bind:checked={p.args.useFixedPeriod} />
						Fixed period
					</label>
				</div>
				{#if p.args.useFixedPeriod}
					<ControlInput label={`Period (${xUnit})`}>
						<NumberWithUnits bind:value={p.args.fixedPeriod} min="0.1" step="0.5" />
					</ControlInput>
				{/if}
			{/if}
		</div>
		<div class="control-input-horizontal">
			<div class="control-input">
				<label>
					<input type="checkbox" bind:checked={p.args.dlFixK1} />
					Fixed rise rate (k1)
				</label>
			</div>
			{#if p.args.dlFixK1}
				<ControlInput label="k1">
					<NumberWithUnits bind:value={p.args.dlFixedK1} min="0.001" step="0.1" />
				</ControlInput>
			{/if}
		</div>
		<div class="control-input-horizontal">
			<div class="control-input">
				<label>
					<input type="checkbox" bind:checked={p.args.dlFixK2} />
					Fixed fall rate (k2)
				</label>
			</div>
			{#if p.args.dlFixK2}
				<ControlInput label="k2">
					<NumberWithUnits bind:value={p.args.dlFixedK2} min="0.001" step="0.1" />
				</ControlInput>
			{/if}
		</div>
	{:else if p.args.analysis === 'trend'}
		<div class="control-input-horizontal">
			<ControlInput label="Model">
				<AttributeSelect
					bind:value={p.args.trendModel}
					options={['linear', 'exponential', 'logarithmic', 'polynomial']}
					optionsDisplay={['Linear', 'Exponential', 'Logarithmic', 'Polynomial']}
				/>
			</ControlInput>
			{#if p.args.trendModel === 'polynomial'}
				<ControlInput label="Degree">
					<NumberWithUnits bind:value={p.args.trendPolyDegree} min="1" step="1" />
				</ControlInput>
			{/if}
		</div>
	{/if}
</div>

{#if p.args.analysis === 'npcra' && p.args.valid && result?.bins?.length && !calculating}
	<NpcraDaysReport
		methodLine={npcraMethodLine({
			kind: 'rolling',
			epochHours: p.args.npcraEpochHours ?? 1,
			period: p.args.npcraPeriod ?? 24,
			mWindow: p.args.npcraMWindow ?? 10,
			lWindow: p.args.npcraLWindow ?? 5,
			fullDays: p.args.npcraFullDays === true,
			dayStartLabel: result.dayStartLabel,
			minValidHours: Number(p.args.npcraMinValidHours) || 0,
			minValidDays: Number(p.args.npcraMinValidDays) || 0,
			windowSize: p.args.windowSize,
			stepSize: p.args.stepSize,
			version: appConsts.version
		})}
	/>
{/if}

<!-- Output / Preview -->
<details open>
	<summary class="section-details-summary">Output</summary>
	<div class="section-row">
		<div class="section-content">
			{#if calculating}
				<LoadingSpinner message="Running moving analysis…" />
			{:else if calcError}
				<ErrorBox title="The analysis failed." message={calcError} onretry={recompute} />
			{:else if p.args.valid && result?.bins?.length && ownOutIds.length > 1}
				{@const xout = getColumnById(p.args.out.movex)}
				<div class="tp-outputs">
					<div class="tp-output-row">
						<span class="tp-output-label">{xIsTime ? 'window time' : 'window x'}</span>
						<ColumnComponent col={xout} />
					</div>
					{#each p.args.yIN ?? [] as yId (yId)}
						{@const srcName = displayNameById(Number(yId), yId)}
						{#each currentStatKeys as k (k)}
							{@const outId = p.args.out[`${yId}_${k}`]}
							{#if outId >= 0}
								{@const col = getColumnById(outId)}
								{#if col}
									<div class="tp-output-row">
										<span class="tp-output-label">{srcName}: {k}</span>
										<ColumnComponent {col} />
									</div>
								{/if}
							{/if}
						{/each}
					{/each}
				</div>
			{:else if p.args.valid && result?.bins?.length}
				{@const totalRows = result.bins.length}
				{@const yIds = Object.keys(result.y_results)}
				<p>Preview:</p>
				<Table
					headers={[
						xIsTime ? 'window time' : 'window x',
						...yIds.flatMap((id) =>
							currentStatKeys.map((k) => `${displayNameById(Number(id), id)}: ${k}`)
						)
					]}
					data={[
						result.bins.slice(previewStart - 1, previewStart + 5).map(labelForBin),
						...yIds.flatMap((id) => {
							const per = result.y_results[id] ?? {};
							return currentStatKeys.map((k) =>
								(per[k] ?? [])
									.slice(previewStart - 1, previewStart + 5)
									.map((v) => (Number.isFinite(v) ? v.toFixed(3) : '—'))
							);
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
				<p>Select X/Y columns and ensure the window fits within the data range.</p>
			{/if}
		</div>
	</div>
</details>

<style>
	.pg-note {
		font-size: var(--font-xs);
		color: var(--color-text-muted);
		line-height: 1.4;
		margin: 0 0 var(--space-3) 0;
	}
</style>
