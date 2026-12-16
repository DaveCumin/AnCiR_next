<script module>
	import { formatP } from '$lib/utils/formatNumber.js';
	import {
		SIGNIFICANCE_BACKGROUNDS,
		NEW_SIGNIFICANCE_BACKGROUND,
		newSeriesBackground,
		savedSeriesBackground
	} from '$lib/utils/significanceBackgrounds.js';
	import { chiSquaredShortRecordWarning, recordLength } from '$lib/utils/chiSquaredShortRecord.js';
	import {
		emptyInputProblem,
		shortRecordLevel,
		cyclesInRecord,
		shortRecordWarning,
		peakAtRangeEdgeWarning,
		periodRangeTested
	} from '$lib/utils/inputSanityWarnings.js';
	import { seriesInputKindProblems } from '$lib/plots/seriesHealth.js';
	import { markersFit as markersFitOnAxis } from '$lib/plots/markersFit.js';
	import { firstSentence, balancedWrap, textWidthOf } from '$lib/plots/plotRefusal.js';
	import { resolveStyle } from '$lib/plots/figureStyle.js';
	// @ts-nocheck
	import {
		LegendAutoLayout,
		rightOfPlot,
		lineSeriesObstacle
	} from '$lib/components/plotbits/legendAuto.svelte.js';
	import { Column as ColumnClass } from '$lib/core/Column.svelte';
	import { core } from '$lib/core/core.svelte';
	import { plotPeriodRange, analysisPeriodRange, nyquistPeriod } from '$lib/utils/periodRange.js';
	import {
		viewFontScale,
		viewStyleFor,
		scalePadding,
		viewPadFloorFor,
		applyAutoPadding,
		autoPadWhenDrawn
	} from '$lib/plots/viewBox.js';
	import Column from '$lib/core/Column.svelte';
	import Axis, { AxisClass } from '$lib/components/plotbits/Axis.svelte';
	import { seriesDisplayLabel } from '$lib/components/plotbits/helpers/seriesLabel.js';
	import { displayNameOf } from '$lib/core/columnLabels.js';
	import { scaleLinear, scaleLog } from 'd3-scale';
	import {
		LOG_AXIS_FLOOR,
		logAxisDomain,
		minPositiveOf,
		drawableOnLog,
		logTickFormat
	} from '$lib/plots/logAxis.js';
	import NumberWithUnits, { numberOrNull } from '$lib/components/inputs/NumberWithUnits.svelte';
	import PaddingControls from '$lib/components/inputs/PaddingControls.svelte';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';

	import Line, { LineClass } from '$lib/components/plotbits/Line.svelte';
	import {
		THRESHOLD_LINE_STROKE,
		THRESHOLD_LINE_WIDTH,
		BACKGROUND_LINE_STROKE,
		strokeStyleName
	} from '$lib/components/plotbits/strokeStyles.js';
	import Points, { PointsClass } from '$lib/components/plotbits/Points.svelte';
	import {
		findNearestY,
		bindAltTooltipToggle
	} from '$lib/components/plotbits/helpers/tooltipHelpers.js';
	import PlotTooltip from '$lib/components/plotbits/PlotTooltip.svelte';
	import ErrorBox from '$lib/components/reusables/ErrorBox.svelte';
	import { dataSettingsScrollTo } from '$lib/components/views/dataSettingsScroll.js';

	import {
		runPeriodogramCalculation,
		medianSamplingInterval,
		periodogramDataNotices
	} from '$lib/utils/periodogram.js';
	import {
		periodogramPeakIndex,
		peakFamilywiseP as peakFamilywisePImpl
	} from '$lib/utils/periodogramPeak.js';
	import {
		baluevFalseAlarmLevel,
		lsRedNoiseLevel,
		lsRedNoiseNyquistNote,
		lsRedNoisePValue,
		LS_ALPHA_MAX
	} from '$lib/utils/lombScargleSignificance.js';
	// Side-effect import: registers 'periodogram.compute' on the main thread so the
	// sync fallback works when there is no Worker (tests, older browsers).
	import '$lib/utils/periodogram.worker-task.js';
	import { runComputeTask } from '$lib/workers/workerPool.js';
	import { shouldUseWorkers } from '$lib/workers/workerGate.js';
	import { paddedDomain, finiteExtent } from '$lib/plots/axisDomain.js';
	import { OverlayClass } from '$lib/components/plotbits/Overlay.svelte';
	import {
		overlayExtentOf,
		overlayLegendItems,
		overlaysFromJSON,
		overlaysToJSON
	} from '$lib/components/plotbits/overlayHost.js';

	import { chisqSf as chisqSfImpl } from '$lib/utils/chisqSf.js';

	/**
	 * Upper tail of the chi-square distribution (SPEC-14). Defined in utils/chisqSf.js so the
	 * periodogram compute (which also runs in the worker) shares it; re-exported here for the
	 * callers and tests that import it from the plot.
	 */
	export const chisqSf = chisqSfImpl;

	/**
	 * The chi-squared peak's FAMILY-WISE p (SPEC-6). Defined in utils/periodogramPeak.js so the
	 * RhythmicityAnalysis and MovingAnalysis nodes report the same number; re-exported here
	 * for the callers and tests that import it from the plot.
	 */
	export const peakFamilywiseP = peakFamilywisePImpl;

	/**
	 * The y-axis title each method's statistic earns (the default while the stored label is
	 * empty). The three are different quantities: Lomb-Scargle's variance-normalised power
	 * (Scargle 1982 / Horne & Baliunas 1986), the Sokolove-Bushell Qp (approximately
	 * chi-square on bins-per-period - 1 df) and Enright's amplitude A_p in the units of the
	 * data. One plot can mix methods, and then the numbers are not comparable, so the title
	 * says so rather than naming one of them.
	 */
	export const PERIODOGRAM_Y_LABELS = Object.freeze({
		'Lomb-Scargle': 'Normalised power',
		'Chi-squared': 'Chi-squared Qp',
		Enright: 'Enright amplitude (A_p)'
	});
	export const PERIODOGRAM_MIXED_Y_LABEL = 'Statistic (mixed methods)';

	/**
	 * Default y title for the methods of a plot's series (in data order).
	 * @param {string[]} methods
	 */
	export function periodogramYLabel(methods) {
		const set = new Set((methods ?? []).filter(Boolean));
		if (set.size > 1) return PERIODOGRAM_MIXED_Y_LABEL;
		if (set.size === 1) return PERIODOGRAM_Y_LABELS[[...set][0]] ?? 'Power';
		return 'Power';
	}

	// The log power axis is shared with the FFT's magnitude axis (plots/logAxis.js). These two
	// names stay for the tests and callers that use them.
	export const PERIODOGRAM_LOG_FLOOR = LOG_AXIS_FLOOR;
	export const periodogramLogDomain = logAxisDomain;

	/**
	 * The level a peak's family-wise p is judged at: the chi-squared threshold line's alpha, or
	 * the Lomb-Scargle alpha (lsAlpha, 0.05 unless set), the level of its white-noise line.
	 */
	function peakAlpha(datum) {
		return datum.method === 'Chi-squared' ? datum.chiSquaredAlpha : datum.lsAlpha;
	}
	function peakPTitle(method) {
		return method === 'Chi-squared'
			? 'Corrected for every period tested, as the threshold line is: below alpha exactly when the peak crosses the line'
			: "The chance that uncorrelated (white) noise alone puts a peak this high anywhere in the period range: Baluev's (2008) false-alarm probability, a slightly conservative bound. Below alpha exactly when the peak is above the white-noise line";
	}
	function peakNotSignificant(datum) {
		if (datum.method === 'Chi-squared') return '(not significant: below the threshold line)';
		return datum.background === 'red'
			? `(not significant against white noise at ${datum.lsAlpha})`
			: `(not significant at ${datum.lsAlpha}: below the white-noise line)`;
	}

	/** A persistence time as the notes print it: 3 significant digits. */
	function formatTau(tau) {
		return String(Number(Number(tau).toPrecision(3)));
	}

	/**
	 * The Lomb-Scargle backgrounds a series can be tested against (`background`). A NEW series
	 * starts with red noise, a saved one that stored none is read as white noise
	 * (utils/significanceBackgrounds.js; the Python export reads an absent value the same way).
	 */
	export const PERIODOGRAM_BACKGROUNDS = SIGNIFICANCE_BACKGROUNDS;
	export const PERIODOGRAM_BACKGROUND_LABELS = Object.freeze({
		white: 'White noise',
		red: 'Red noise (AR(1))'
	});

	/**
	 * The significance line(s) a series draws, or null for none (Enright, an empty spectrum):
	 *   - Chi-squared: the Sidak-corrected threshold per fold (unchanged);
	 *   - Lomb-Scargle, white noise: the power whose Baluev (2008) false-alarm probability over
	 *     `band` (the periods the reported peak is searched over) is lsAlpha, flat across the
	 *     periods; a peak is above it exactly when its family-wise p is below lsAlpha;
	 *   - Lomb-Scargle, red noise: the AR(1) background expected at each period (REDFIT,
	 *     periodogram.js `redNoise`) and its 1 - lsAlpha curve, a PER-PERIOD test.
	 * `curve` is drawn with the series' threshold line style, `background` with its
	 * background line style (dotted by default). Mirrored in tools/ancir_runtime.py
	 * (periodogram_significance).
	 *
	 * @param {{method:string, background?:string, lsAlpha?:number, periodData:any}} datum
	 * @param {number[]} [band] indices into periodData.x (default every period)
	 */
	export function periodogramSignificance(datum, band) {
		const pd = datum?.periodData ?? {};
		const x = pd.x ?? [];
		if (!x.length) return null;
		if (datum.method === 'Chi-squared') {
			return { kind: 'chisq', curve: pd.threshold ?? [], background: null, level: NaN };
		}
		if (datum.method !== 'Lomb-Scargle') return null;
		if (datum.background === 'red') {
			const bg = pd.redNoise;
			if (!bg?.length) return { kind: 'red', curve: null, background: null, level: NaN };
			return {
				kind: 'red',
				curve: lsRedNoiseLevel(bg, datum.lsAlpha),
				background: bg,
				level: NaN
			};
		}
		let pMin = Infinity;
		for (const i of band ?? x.keys()) if (x[i] > 0 && x[i] < pMin) pMin = x[i];
		const level = Number.isFinite(pMin)
			? baluevFalseAlarmLevel(datum.lsAlpha, pd.nObs, pd.timeVar, 1 / pMin)
			: NaN;
		return {
			kind: 'white',
			curve: Number.isFinite(level) ? x.map(() => level) : null,
			background: null,
			level
		};
	}

	/**
	 * What a series' significance line is called in the legend: what it tests.
	 * @param {'chisq'|'white'|'red'} kind
	 * @param {number} lsAlpha
	 */
	export function periodogramSignificanceLabel(kind, lsAlpha) {
		if (kind === 'white') return 'white-noise threshold';
		if (kind === 'red')
			return `red noise ${Number((100 * (1 - lsAlpha)).toPrecision(4))}% (per period)`;
		return 'threshold';
	}

	/**
	 * How the Data tab names the red-noise curves: by their drawn style ("the dashed curve",
	 * "the dotted curve"; dashed and dotted by default), or by what they are when the two
	 * styles read the same, so the note never points at a curve the plot does not show.
	 * @param {{stroke?: unknown}} level  the 1 - alpha curve's line (thresholdline)
	 * @param {{stroke?: unknown}} background  the AR(1) background's line (backgroundline)
	 */
	export function redNoiseCurveNames(level, background) {
		const a = strokeStyleName(level?.stroke);
		const b = strokeStyleName(background?.stroke);
		return a === b
			? { level: 'level curve', background: 'background curve' }
			: { level: `${a} curve`, background: `${b} curve` };
	}

	export const Periodogram_defaultDataInputs = ['time', 'values'];
	export const Periodogram_controlHeaders = ['Properties', 'Data', 'Overlays'];

	// Buffer factor: calculate this much extra beyond the display range
	// e.g. 0.25 means 25% extra on each side
	const CALC_RANGE_BUFFER = 0.25;

	/**
	 * Build a fingerprint string from the data-related params (everything
	 * EXCEPT period range). When this changes, we must always recalculate.
	 */
	function buildDataFingerprint(
		xData,
		yData,
		binSize,
		method,
		chiSquaredAlpha,
		periodSteps,
		xDataHash,
		yDataHash,
		background
	) {
		return JSON.stringify({
			xLen: xData?.length ?? 0,
			xFirst: xData?.[0] ?? null,
			xLast: xData?.[xData?.length - 1] ?? null,
			yLen: yData?.length ?? 0,
			yFirst: yData?.[0] ?? null,
			yLast: yData?.[yData?.length - 1] ?? null,
			binSize,
			method,
			chiSquaredAlpha,
			periodSteps,
			xDataHash,
			yDataHash,
			// Lomb-Scargle with the red-noise background also computes the AR(1) background.
			background: method === 'Lomb-Scargle' && background === 'red' ? 'red' : 'white'
		});
	}

	class PeriodogramDataclass {
		static descriptors = {
			binSize: { label: 'Bin size (h)', step: 0.1 },
			// Internal: whether a new series still follows its x (see binSizeAuto below).
			binSizeAuto: { skip: true },
			method: {
				label: 'Method',
				input: 'select',
				options: ['Lomb-Scargle', 'Chi-squared', 'Enright']
			},
			chiSquaredAlpha: { label: 'Alpha', step: 0.01 },
			// Lomb-Scargle's significance level (white-noise line, red-noise curve).
			lsAlpha: { label: 'Alpha (Lomb-Scargle)', step: 0.01, min: 0.0001, max: LS_ALPHA_MAX },
			background: {
				label: 'Background',
				input: 'select',
				options: PERIODOGRAM_BACKGROUNDS,
				optionLabels: PERIODOGRAM_BACKGROUNDS.map((b) => PERIODOGRAM_BACKGROUND_LABELS[b])
			}
		};

		parentPlot = $state();
		x = $state();
		y = $state();
		method = $state('Lomb-Scargle');

		// Bin size (h) of the binned methods (Chi-squared and Enright).
		//
		// A NEW series follows its x: `binSizeAuto` is true and the component writes the
		// series' median sampling interval into the bin size (followSamplingInterval), so one
		// bin holds one sample. The flat 0.25 h default left three of every four bins empty on
		// hourly data, and the control was hidden for Enright (SPEC-8). The resolved number is
		// always what is stored and computed with, so a saved session (and the Python / R
		// ports, which never read the flag) carries the bin size its spectrum came from.
		//
		// A series loaded from a session follows its x only if it was saved following it. A
		// session saved before the flag existed keeps its stored bin size, or 0.25 h when it
		// stored none (fromJSON), so its results do not move. The exception is a pre-v81
		// Enright series at that hidden 0.25 h, which the load migrates to follow its x
		// (core/enrightBinMigration.js) because the control was hidden and nobody chose it.
		//
		// Any write through the `binSize` setter (the panel's input, a multi-select edit) is
		// the user's choice and stops the following; the automatic write goes through
		// followSamplingInterval, which does not.
		#binSize = $state(0.25);
		binSizeAuto = $state(false);
		get binSize() {
			return this.#binSize;
		}
		set binSize(v) {
			this.#binSize = v;
			this.binSizeAuto = false;
		}
		/**
		 * Set the bin size to the median sampling interval of `xData` while the series follows
		 * its x. Returns true when it changed the stored value.
		 * @param {ArrayLike<number>} xData  the series' x in hours
		 */
		followSamplingInterval(xData) {
			if (!this.binSizeAuto) return false;
			const dt = medianSamplingInterval(xData);
			if (!(dt > 0) || !Number.isFinite(dt) || dt === this.#binSize) return false;
			this.#binSize = dt;
			return true;
		}

		line = $state();
		points = $state();
		thresholdline = $state();
		chiSquaredAlpha = $state(0.05);
		// Lomb-Scargle significance (lombScargleSignificance.js). `lsAlpha`: the level of the
		// white-noise line (Baluev 2008) and of the red-noise curve; it used to be a fixed 0.05,
		// which is still the default. `background`: 'red' (REDFIT's AR(1) background, computed
		// with the spectrum; the default for a NEW series) or 'white' (Baluev's white-noise line;
		// what a saved series that stored no background is read with, as it was computed then).
		// `backgroundline`: the style of the expected AR(1) spectrum (dotted by default); the
		// significance line itself is drawn with `thresholdline` (dashed by default), shared with
		// chi-squared's threshold.
		lsAlpha = $state(0.05);
		background = $state(NEW_SIGNIFICANCE_BACKGROUND);
		backgroundline = $state();

		// Calculation state
		calculating = $state(false);
		progress = $state({ current: 0, total: 0 });
		dataWarnings = $state([]);
		// The message of the last failed calculation (ROB-11): shown in the controls with a
		// retry, and the spectrum is emptied rather than left showing the previous inputs.
		calcError = $state(null);
		_lastCalc = null;

		// What is wrong with the KIND of column wired in (utils/inputSanityWarnings.js): a text
		// column is a refusal (no spectrum, no peak, and the plot says why); a time column on y
		// is a warning beside the numbers.
		inputProblems = $derived(seriesInputKindProblems(this.parentPlot, this));
		// Why usable columns still give nothing: no (or too few) rows with a number in both, or
		// a y that never changes. Set with each calculation request (triggerCalculation).
		emptyProblem = $state({ kind: '', text: '' });
		// The record length the short-record warning counts cycles in (recordLength), in the
		// units of x. Set with each calculation request.
		recordLen = $state(NaN);
		// A short record makes ANY periodogram's peak period unreliable (review 2026-11-30):
		// counted in cycles of the reported peak, or of the longest period shown when there is
		// no peak. Chi-squared has its own warning from 3 to 7 cycles (dataWarnings), so only
		// the under-3-cycles step is added to it. Nothing computed changes.
		shortRecordNote = $derived.by(() => {
			if (this.calculating || this.calcError) return '';
			if (this.inputProblems.refusal || this.inputProblems.warnings.length > 0) return '';
			if (this.emptyProblem.kind) return '';
			const pk = this.visiblePeak ?? this.peak;
			const hours = this.x?.type === 'time';
			const length = this.recordLen;
			if (!pk) {
				if (!this.periodData?.x?.length) return '';
				return shortRecordWarning({
					length,
					period: this.parentPlot?.periodlims?.[1],
					hours,
					noPeak: true
				});
			}
			if (
				this.method === 'Chi-squared' &&
				shortRecordLevel(cyclesInRecord(length, pk.period)) !== 'indicative'
			)
				return '';
			return shortRecordWarning({
				length,
				period: pk.period,
				hours,
				hasP: Number.isFinite(pk.pvalue)
			});
		});

		// The reported peak sits at the first or last period of the range it was searched in
		// (the displayed range for the visible peak, every calculated period otherwise): the
		// true peak may lie outside. Nothing computed changes.
		rangeEdgeNote = $derived.by(() => {
			if (this.calculating || this.calcError) return '';
			if (this.inputProblems.refusal || this.inputProblems.warnings.length > 0) return '';
			if (this.emptyProblem.kind) return '';
			const x = this.periodData?.x;
			if (!x?.length) return '';
			const hours = this.x?.type === 'time';
			if (this.visiblePeak) {
				const [lo, hi] = this.parentPlot?.periodlims ?? [0, Infinity];
				const shown = [];
				for (let i = 0; i < x.length; i++) if (x[i] >= lo && x[i] <= hi) shown.push(i);
				return peakAtRangeEdgeWarning({
					period: this.visiblePeak.period,
					...periodRangeTested(x, shown),
					hours
				});
			}
			if (!this.peak) return '';
			return peakAtRangeEdgeWarning({
				period: this.peak.period,
				...periodRangeTested(x),
				hours
			});
		});

		// Period data - now $state instead of $derived
		periodData = $state({ x: [], y: [], threshold: [], pvalue: [] });

		// Markers sit on every trial period, and a periodogram's grid is dense (hundreds of
		// periods, closer still at short periods on Lomb-Scargle's even frequency grid), so
		// markers at the default radius ran together into a beaded line that hid the spectrum's
		// shape (2026-12-03). They are drawn only when the trial periods on screen are, on
		// median, at least a marker's width apart (plots/markersFit.js, shared with the FFT).
		markersFit = $derived(
			markersFitOnAxis(
				this.periodData?.x ?? [],
				this.parentPlot?.periodlims,
				this.parentPlot?.basePlotWidth,
				this.points?.radius
			)
		);

		/** Whether the markers are on screen: asked for, and not crowded (markersFit). */
		get pointsShown() {
			return Boolean(this.points?.draw) && this.markersFit;
		}

		// Peak detection across ALL calculated data (periodogramPeakIndex): the highest power for
		// Lomb-Scargle/Enright, the largest Qp - threshold for Chi-squared (SPEC-9). A spectrum with no positive power (flat or all-zero data) has no peak: null, not
		// the first trial period (ROB-13).
		// pvalue is that peak's FAMILY-WISE p (peakFamilywiseP): for chi-squared over the folds
		// the threshold line is drawn with, for Lomb-Scargle Baluev's (2008) false-alarm
		// probability over the band; NaN for Enright, which has no analytic p here.
		peak = $derived.by(() => {
			const { x, y } = this.periodData;
			if (!x || !y || x.length === 0 || y.length === 0) return null;
			const idx = periodogramPeakIndex(this.periodData);
			return idx < 0
				? null
				: {
						period: x[idx],
						power: y[idx],
						pvalue: peakFamilywiseP(this.periodData, idx),
						redPvalue: this.redPvalueAt(idx)
					};
		});

		// Peak within the visible x-axis range
		visiblePeak = $derived.by(() => {
			const { x, y } = this.periodData;
			if (!x || !y || x.length === 0 || y.length === 0) return null;
			const [xMin, xMax] = this.parentPlot?.periodlims ?? [0, Infinity];
			const visibleIndices = [];
			for (let i = 0; i < x.length; i++) {
				if (x[i] >= xMin && x[i] <= xMax) visibleIndices.push(i);
			}
			const idx = periodogramPeakIndex(this.periodData, visibleIndices);
			// Lomb-Scargle's family-wise p is over the band searched, the visible range here
			// (peakFamilywiseP); chi-squared's is over every fold, as its threshold line is.
			return idx < 0
				? null
				: {
						period: x[idx],
						power: y[idx],
						pvalue: peakFamilywiseP(this.periodData, idx, visibleIndices),
						redPvalue: this.redPvalueAt(idx)
					};
		});

		/**
		 * The per-period red-noise p of the power at index `idx` (Lomb-Scargle with the red-noise
		 * background), NaN otherwise. Below lsAlpha exactly when the power is above the curve.
		 */
		redPvalueAt(idx) {
			if (this.method !== 'Lomb-Scargle' || this.background !== 'red') return NaN;
			return lsRedNoisePValue(this.periodData.y?.[idx], this.periodData.redNoise?.[idx]);
		}

		// The periods the reported peak is searched over: the displayed range when it holds a
		// peak (visiblePeak), else every calculated period (peak). The white-noise line is drawn
		// for the same band as the p it is compared with.
		significanceBand = $derived.by(() => {
			if (!this.visiblePeak) return undefined;
			const x = this.periodData?.x ?? [];
			const [lo, hi] = this.parentPlot?.periodlims ?? [0, Infinity];
			const shown = [];
			for (let i = 0; i < x.length; i++) if (x[i] >= lo && x[i] <= hi) shown.push(i);
			return shown;
		});

		// The significance line(s) and background (periodogramSignificance), null for none.
		significance = $derived(periodogramSignificance(this, this.significanceBand));

		/** The significance line on screen: a curve to draw, with its style's Show on. */
		get significanceCurve() {
			return this.thresholdline?.draw && this.significance?.curve?.length
				? this.significance.curve
				: null;
		}
		/** The red-noise background on screen. */
		get backgroundCurve() {
			return this.backgroundline?.draw && this.significance?.background?.length
				? this.significance.background
				: null;
		}

		// Why the red-noise background is missing or white (lombScargleSignificance.js
		// lsAr1Persistence's note), '' when there is nothing to say.
		redNoiseNote = $derived(
			this.method === 'Lomb-Scargle' && this.background === 'red'
				? (this.periodData?.ar1?.note ?? '')
				: ''
		);

		// The red-noise curves stop at the Nyquist period (aliases below it); said when the
		// displayed range reaches below it and the curves are drawn.
		redNoiseNyquistNote = $derived(
			this.method === 'Lomb-Scargle' && this.background === 'red' && this.significance?.curve
				? lsRedNoiseNyquistNote(
						this.periodData?.redNoiseFromPeriod,
						this.parentPlot?.periodlims?.[0],
						{ hours: this.x?.type === 'time' }
					)
				: ''
		);

		// Cache for smart recalculation
		_cache = {
			calcMin: null,
			calcMax: null,
			dataFingerprint: null
		};

		// Debounce timer for calculations
		_debounceTimer = null;
		_debounceDelay = 250; // ms
		// Bumped per calculation so a result that arrives after its inputs changed
		// is discarded rather than overwriting newer data. Needed on both paths, but
		// especially off-thread: a worker cannot be cancelled, so the superseded
		// result still comes back.
		_calcToken = 0;

		constructor(parent, dataIN) {
			this.parentPlot = parent;

			// Accept the PUBLIC PORT name (`time`/`values`) as well as the stored `x`/`y`.
			// The two vocabularies are easy to conflate — a tool that wrote the port names got a
			// silently unwired plot (every refId -1) that then crashed at render. CircularPhase
			// already tolerated both; this makes the whole family consistent.
			const xJSON = dataIN?.x ?? dataIN?.time;
			if (xJSON) {
				this.x = ColumnClass.fromJSON(xJSON);
			} else {
				if (parent.data.length > 0) {
					this.x = new ColumnClass({ refId: parent.data[parent.data.length - 1].x.refId });
				} else {
					this.x = new ColumnClass({ refId: -1 });
				}
			}
			const yJSON = dataIN?.y ?? dataIN?.values;
			if (yJSON) {
				this.y = ColumnClass.fromJSON(yJSON);
			} else {
				this.y = new ColumnClass({ refId: -1 });
			}
			this.line = new LineClass(dataIN?.line, this);
			// The significance line (chi-squared threshold, white-noise line, red-noise level) is
			// dashed and thin unless a saved style says otherwise, as the correlogram's confidence
			// bounds: in AnCiR a dashed line is a significance bound, and a solid one at the
			// spectrum's width read as a second spectrum. The red-noise background is the
			// EXPECTED spectrum, not a bound, so it is dotted: the two stay apart in the plot and
			// the legend whatever the colour. Saved styles (every toJSON writes both fields) are
			// kept exactly, so a saved figure is unchanged.
			this.thresholdline = new LineClass(dataIN?.thresholdline, this);
			this.thresholdline.stroke = dataIN?.thresholdline?.stroke ?? THRESHOLD_LINE_STROKE;
			this.thresholdline.strokeWidth = dataIN?.thresholdline?.strokeWidth ?? THRESHOLD_LINE_WIDTH;
			this.backgroundline = new LineClass(dataIN?.backgroundline, this);
			this.backgroundline.stroke = dataIN?.backgroundline?.stroke ?? BACKGROUND_LINE_STROKE;
			this.backgroundline.strokeWidth = dataIN?.backgroundline?.strokeWidth ?? THRESHOLD_LINE_WIDTH;
			this.points = new PointsClass(dataIN?.points, this);
			this.method = dataIN?.method ?? 'Lomb-Scargle';
			// A series built here from column refs only (the add-series button, a new plot's
			// wiring) is new and follows its x; fromJSON passes the stored state explicitly.
			this.#binSize = dataIN?.binSize ?? 0.25;
			this.binSizeAuto = dataIN?.binSizeAuto ?? dataIN?.binSize == null;
			this.chiSquaredAlpha = dataIN?.chiSquaredAlpha ?? 0.05;
			this.lsAlpha = dataIN?.lsAlpha ?? 0.05;
			// A series built here from column refs only (the add-series button, a new plot's
			// wiring, the engine's add_plot) is new and tests against red noise; fromJSON passes
			// a saved series' background explicitly ('white' when it stored none).
			this.background = newSeriesBackground(dataIN?.background);
		}

		cleanup() {
			if (this._debounceTimer) {
				clearTimeout(this._debounceTimer);
				this._debounceTimer = null;
			}
		}

		/**
		 * The inputs cannot make a periodogram (a text column): no spectrum, no peak, nothing
		 * cached, and any calculation in flight is discarded. The reason is `inputProblems`.
		 */
		refuseCalculation() {
			this.cleanup();
			this._calcToken++;
			this.calculating = false;
			this.calcError = null;
			this.dataWarnings = [];
			this.emptyProblem = { kind: '', text: '' };
			this.recordLen = NaN;
			if (this.periodData.x.length > 0 || this._cache.dataFingerprint != null) {
				this.periodData = { x: [], y: [], threshold: [], pvalue: [] };
			}
			this._cache.dataFingerprint = null;
		}

		// Called by the component's $effect to trigger calculation.
		// Reactive values must be read by the caller ($effect) and passed in.
		triggerCalculation(
			xData,
			yData,
			binSize,
			method,
			chiSquaredAlpha,
			periodSteps,
			displayMin,
			displayMax,
			xDataHash,
			yDataHash,
			background = 'white'
		) {
			// Why there may be nothing to draw, and how long the record is (for the notes the
			// panel and the plot show). Only when both inputs are wired: an unwired series is
			// not broken, and its empty pickers already say so.
			const wired = this.x?.type != null && this.y?.type != null;
			let emptyProblem = wired ? emptyInputProblem({ x: xData, y: yData }) : { kind: '', text: '' };
			// Only a flat y is named in its sentence.
			if (emptyProblem.kind === 'flat')
				emptyProblem = emptyInputProblem({ x: xData, y: yData, yName: displayNameOf(this.y) });
			this.emptyProblem = emptyProblem;
			this.recordLen = recordLength(xData ?? []);

			// Skip if data is invalid — also clear any stale cached result
			if (!xData || !yData || xData.length === 0 || yData.length === 0) {
				this.periodData = { x: [], y: [], threshold: [], pvalue: [] };
				this._cache.dataFingerprint = null;
				return;
			}

			// Check data quality for binning-based methods (warnings only — calculation still runs)
			if (method === 'Chi-squared' || method === 'Enright') {
				const warnings = [];

				const nanXCount = xData.filter((v) => v === null || v === undefined || isNaN(v)).length;
				if (nanXCount > 0) {
					warnings.push(
						`${nanXCount} missing time value${nanXCount > 1 ? 's' : ''} excluded from binning. This may indicate irregular data collection.`
					);
				}

				const nanYCount = yData.filter((v) => v === null || v === undefined || isNaN(v)).length;
				if (nanYCount > 0) {
					const yMsg =
						method === 'Chi-squared'
							? 'the bins they empty are excluded from the chi-squared statistic, reducing its degrees of freedom'
							: 'the bins they empty are left out of the Enright column means, so those columns average fewer cycles';
					warnings.push(`${nanYCount} missing y value${nanYCount > 1 ? 's' : ''}: ${yMsg}.`);
				}

				// Check for time gaps larger than the bin size.
				const validX = xData
					.filter((v) => v !== null && v !== undefined && !isNaN(v))
					.sort((a, b) => a - b);
				if (validX.length > 1) {
					let maxGap = 0;
					for (let i = 1; i < validX.length; i++) {
						const gap = validX[i] - validX[i - 1];
						if (gap > maxGap) maxGap = gap;
					}
					const medianGap = medianSamplingInterval(validX);
					// A gap is a break in the SAMPLING, longer than both a bin and the usual
					// interval. Comparing with the bin size alone called every interval of regular
					// hourly data a "gap" whenever the bin was finer.
					if (maxGap > Math.max(binSize, medianGap > 0 ? medianGap : 0) * 1.5) {
						const gapMsg =
							method === 'Chi-squared'
								? 'are excluded from the chi-squared statistic, so long gaps thin out the folded bins'
								: 'are left out of the Enright column means, so long gaps thin out the folded columns';
						warnings.push(
							`Data has gaps up to ${maxGap.toFixed(1)} h (bin size: ${binSize} h). Empty bins ${gapMsg}.`
						);
					}
				}

				// A bin finer than the data support, and (Chi-squared) a strong linear trend: the
				// same sentences as the Rhythmicity Analysis node (periodogramDataNotices). Judged at
				// the longest period shown, as the peak is not known until the calculation ends.
				warnings.push(
					...periodogramDataNotices({
						method,
						times: xData,
						values: yData,
						binSize,
						periodStep: periodSteps,
						length: recordLength(xData),
						period: displayMax,
						hours: this.x?.type === 'time'
					})
				);

				// A short record makes the chi-squared test very conservative (decision 2026-11-01:
				// the test is kept, the user is told; utils/chiSquaredShortRecord.js).
				if (method === 'Chi-squared') {
					const short = chiSquaredShortRecordWarning({
						length: recordLength(xData),
						periodMax: displayMax,
						hours: this.x?.type === 'time'
					});
					if (short) warnings.push(short);
				}

				this.dataWarnings = warnings;
			} else {
				this.dataWarnings = [];
			}

			// Build fingerprint for data-related params
			const fp = buildDataFingerprint(
				xData,
				yData,
				binSize,
				method,
				chiSquaredAlpha,
				periodSteps,
				xDataHash,
				yDataHash,
				background
			);

			// Check cache
			const dataChanged = fp !== this._cache.dataFingerprint;
			const rangeCovered =
				this._cache.calcMin !== null &&
				this._cache.calcMax !== null &&
				this._cache.calcMin <= displayMin &&
				this._cache.calcMax >= displayMax;

			// Skip calculation if cache is valid
			if (!dataChanged && rangeCovered) {
				return;
			}

			// Calculate with buffered range
			const span = displayMax - displayMin;
			const buffer = span * CALC_RANGE_BUFFER;
			const calcMin = Math.max(0.01, displayMin - buffer);
			const calcMax = displayMax + buffer;

			// Clear any pending debounced calculation
			if (this._debounceTimer) {
				clearTimeout(this._debounceTimer);
			}

			// Debounce the actual worker call. The cache (fingerprint + covered range)
			// is committed only AFTER the calc completes (in startCalculation), never
			// here. If we marked the cache "done" at schedule time and the debounced
			// calc were then cancelled — e.g. the component unmounts mid-load and
			// cleanup() clears this timer — periodData would stay empty while the cache
			// claimed it was computed, so every later effect run would hit the
			// early-return above and the plot would render blank forever (empty
			// spectrum → [0,0] y-axis). Committing post-calc means a cancelled calc
			// leaves the cache stale, so the next run recomputes.
			this._debounceTimer = setTimeout(() => {
				this.startCalculation(
					{
						xData,
						yData,
						binSize,
						method,
						chiSquaredAlpha,
						periodMin: calcMin,
						periodMax: calcMax,
						periodSteps,
						// Only Lomb-Scargle reads it: 'red' adds the AR(1) background.
						background
					},
					{ dataFingerprint: fp, calcMin, calcMax }
				);
			}, this._debounceDelay);
		}

		/**
		 * Compute the spectrum, off the main thread when it is big enough to be
		 * worth the dispatch.
		 *
		 * This is the plot that made panning freeze: the periodogram is the most
		 * expensive spectrum here, and it used to run entirely on the main thread.
		 * The `setTimeout(…, 0)` below yields ONCE before the work starts, which
		 * lets the spinner paint but does nothing for the seconds that follow —
		 * pointermove (and therefore pan and zoom) cannot run while it grinds.
		 *
		 * The worker task already existed ('periodogram.compute', used by
		 * RhythmicityAnalysis); the plot simply never called it.
		 *
		 * Two deliberate trade-offs:
		 *  - PROGRESS. postMessage cannot carry a callback, so the off-thread path
		 *    reports indeterminate progress (total 0) rather than a percentage. The
		 *    main-thread path keeps its per-step callback. The spinner already
		 *    handles total === 0, so this degrades rather than breaks.
		 *  - CANCELLATION. A worker cannot be interrupted, so a superseded result
		 *    still arrives; `token` makes it a no-op instead of overwriting newer
		 *    data. The sync path is guarded the same way.
		 */
		startCalculation(params, cacheOnSuccess = null) {
			this.calculating = true;
			this.calcError = null;
			this._lastCalc = { params, cacheOnSuccess };
			this.progress = { current: 0, total: 0 };
			const token = ++this._calcToken;

			const commit = (result) => {
				// Discard a stale result: the inputs changed while this was in flight.
				if (token !== this._calcToken) return;
				this.periodData = result;
				// Commit the cache only now that the result actually landed.
				if (cacheOnSuccess) {
					this._cache.dataFingerprint = cacheOnSuccess.dataFingerprint;
					this._cache.calcMin = cacheOnSuccess.calcMin;
					this._cache.calcMax = cacheOnSuccess.calcMax;
				}
			};
			const done = () => {
				if (token !== this._calcToken) return;
				this.calculating = false;
				this.progress = { current: 0, total: 0 };
			};
			const fail = (e) => {
				console.error('Periodogram calculation error:', e);
				if (token !== this._calcToken) return;
				// No stale spectrum (or peak, or metric outputs) for inputs it was not computed
				// from, and no cache entry, so the same inputs are tried again.
				this.periodData = { x: [], y: [], threshold: [], pvalue: [] };
				this.calcError = e?.message ?? String(e);
			};

			// The number of trial periods is the other half of the job size; the input
			// series length alone would understate a fine sweep over a short record.
			// (`periodSteps` is the step between trial periods, in hours, not a count.)
			const span = Number(params.periodMax) - Number(params.periodMin);
			const step = Number(params.periodSteps);
			const trialPeriods = span >= 0 && step > 0 ? Math.floor(span / step) + 1 : 0;
			if (shouldUseWorkers({ inputLen: params.xData?.length ?? 0, work: trialPeriods })) {
				runComputeTask('periodogram.compute', params).then(commit).catch(fail).finally(done);
				return;
			}

			setTimeout(() => {
				try {
					commit(
						runPeriodogramCalculation(params, (current, total) => {
							if (token === this._calcToken) this.progress = { current, total };
						})
					);
				} catch (e) {
					fail(e);
				} finally {
					done();
				}
			}, 0);
		}

		/** Run the last calculation again (the Try again button after a failure). */
		retryCalculation() {
			if (this._lastCalc)
				this.startCalculation(this._lastCalc.params, this._lastCalc.cacheOnSuccess);
		}

		get displayLabel() {
			return seriesDisplayLabel(this);
		}

		// One legend entry for the series itself: the line and/or the points, whichever
		// is actually drawn. Null when neither is, so an invisible series contributes
		// nothing (same rule as the scatterplot).
		getLegendItem() {
			const item = { label: this.displayLabel, elements: [] };
			if (this.line.draw) {
				item.elements.push({
					type: 'line',
					color: this.line.colour,
					strokeWidth: this.line.strokeWidth,
					stroke: this.line.stroke
				});
			}
			if (this.pointsShown) {
				item.elements.push({
					type: 'points',
					color: this.points.colour,
					size: this.points.radius,
					shape: this.points.shape
				});
			}
			if (item.elements.length === 0) return null;
			return item;
		}

		// A SEPARATE entry for the significance line, exactly when the renderer draws it
		// (significanceCurve): an entry for a line that is not on screen is worse than no
		// legend at all. The series label is carried through so a multi-series figure stays
		// unambiguous about whose line it is, and the label says what the line tests.
		getThresholdLegendItem() {
			if (!this.significanceCurve) return null;
			return {
				label: `${this.displayLabel} ${periodogramSignificanceLabel(this.significance.kind, this.lsAlpha)}`,
				elements: [
					{
						type: 'line',
						color: this.thresholdline.colour,
						strokeWidth: this.thresholdline.strokeWidth,
						stroke: this.thresholdline.stroke
					}
				]
			};
		}

		// The red-noise background's entry, when it is drawn (backgroundCurve).
		getBackgroundLegendItem() {
			if (!this.backgroundCurve) return null;
			return {
				label: `${this.displayLabel} AR(1) background`,
				elements: [
					{
						type: 'line',
						color: this.backgroundline.colour,
						strokeWidth: this.backgroundline.strokeWidth,
						stroke: this.backgroundline.stroke
					}
				]
			};
		}

		toJSON() {
			return {
				x: this.x,
				y: this.y,
				line: this.line.toJSON(),
				thresholdline: this.thresholdline.toJSON(),
				backgroundline: this.backgroundline.toJSON(),
				points: this.points.toJSON(),
				binSize: this.binSize,
				binSizeAuto: this.binSizeAuto,
				method: this.method,
				chiSquaredAlpha: this.chiSquaredAlpha,
				lsAlpha: this.lsAlpha,
				background: this.background
			};
		}

		static fromJSON(json, parent) {
			const datum = new PeriodogramDataclass(parent, {
				// `?? json.time` / `?? json.values`: this re-map runs BEFORE the constructor, so
				// without it the constructor's port-name fallback would never see them.
				x: json.x ?? json.time,
				y: json.y ?? json.values,
				line: LineClass.fromJSON(json.line),
				// The stored style as saved (or none, for an inner built without one: a
				// Quick-Plot or AI-built plot), so the constructor's dashed default only fills
				// what was never stored. A LineClass built here would read as a saved solid line.
				...(json.thresholdline ? { thresholdline: json.thresholdline } : {}),
				points: PointsClass.fromJSON(json.points),
				// Saved state, never "new": a session saved before binSizeAuto existed keeps its
				// stored bin size (or the old 0.25 h default when it stored none) and does not
				// follow its x, so its spectrum is unchanged. (importJson has already set a
				// legacy Enright series at the hidden 0.25 h to follow: enrightBinMigration.js.)
				binSize: json.binSize ?? 0.25,
				binSizeAuto: json.binSizeAuto === true,
				method: json.method,
				chiSquaredAlpha: json.chiSquaredAlpha,
				lsAlpha: json.lsAlpha,
				// Saved state, never "new": a series saved before the background existed (v84.1
				// and earlier) was computed against white noise and keeps it; a new series is red.
				background: savedSeriesBackground(json.background),
				...(json.backgroundline ? { backgroundline: json.backgroundline } : {})
			});
			// A Lomb-Scargle series saved before it had a significance line (a stored threshold
			// style, no lsAlpha) keeps the figure it was saved with: its line starts hidden, one
			// Show away in the Data tab. A NEW series draws it, and so does an inner built without
			// a stored style (a Quick-Plot or AI-built plot). The threshold style is shared with
			// Chi-squared, so a saved series switched to Chi-squared also starts with it hidden.
			if (
				json.thresholdline &&
				json.lsAlpha === undefined &&
				(json.method ?? 'Lomb-Scargle') === 'Lomb-Scargle'
			) {
				datum.thresholdline.draw = false;
			}
			return datum;
		}
	}

	export class Periodogramclass {
		// The overlay host contract (components/plotbits/overlayHost.js): reference lines (a
		// vertical line at 24 h, or at the peak_period this plot outputs) and shaded bands (a
		// 20 to 28 h circadian window, a power threshold, an envelope ribbon). Only the power
		// axis widens to fit them: the period range is the range the spectrum is COMPUTED over,
		// so a reference mark must never change it (decision 2026-10-15).
		static overlayCapabilities = Object.freeze({
			line: Object.freeze(['vertical', 'horizontal']),
			band: Object.freeze(['vertical', 'horizontal', 'ribbon']),
			legend: true,
			xTime: false,
			domain: Object.freeze(['y'])
		});

		// Time (or a number) on x, numbers on y: the Data tab names a time column wired to y or
		// a text column on either input (seriesHealth.js seriesInputKindProblems).
		static rhythmInputs = true;

		static descriptors = {
			padding: { group: 'Padding' },
			periodlimsIN: {
				group: 'Period',
				_children: { 0: { label: 'Period min' }, 1: { label: 'Period max' } }
			},
			periodSteps: { group: 'Period', label: 'Step', step: 0.05, min: 0.01 },
			ylimsIN: {
				group: 'Y-axis',
				_children: { 0: { label: 'Power min' }, 1: { label: 'Power max' } }
			},
			logScale: { group: 'Y-axis', label: 'Log scale' }
		};

		parentBox = $state();
		// Draw at the VIEW's size when one is given (a workflow node), else the figure's own.
		// See plots/viewBox.js for the whole story and why type scales with it.
		renderBox = $state(null);
		viewWidth = $derived(this.renderBox?.w ?? this.parentBox.width);
		viewHeight = $derived(this.renderBox?.h ?? this.parentBox.height);
		fontScale = $derived(viewFontScale(this.renderBox, this.parentBox));
		viewStyle = $derived(viewStyleFor(this.parentBox?.style, this.fontScale));
		data = $state([]);
		// What the plot says about itself, drawn over the plot area so a node on the canvas
		// explains an empty or doubtful spectrum (the Data tab has the full text and the fix):
		// "No periodogram: ..." for a series with nothing to draw (a text column, no rows with
		// numbers), "No peak: ..." for a flat series, and the wiring question for a time column
		// on y. Each note is balanced across the plot area less the backing box's em each side, its
		// widths measured in the family it is drawn in (as FFT's refusal, plots/plotRefusal.js).
		noteFontSize = $derived(12 * this.fontScale);
		noteFontFamily = $derived(resolveStyle(this.viewStyle).fontFamily);
		noteWidthOf = $derived(textWidthOf(this.noteFontSize, this.noteFontFamily));
		plotNotes = $derived.by(() => {
			const many = this.data.length > 1;
			const out = [];
			for (const d of this.data) {
				let head = '';
				let text = '';
				if (d.inputProblems.refusal) {
					head = 'No periodogram';
					text = d.inputProblems.short;
				} else if (d.emptyProblem.kind) {
					head = d.emptyProblem.kind === 'flat' ? 'No peak' : 'No periodogram';
					text = firstSentence(d.emptyProblem.text);
				} else if (d.inputProblems.short) {
					text = d.inputProblems.short;
				}
				if (!text) continue;
				const label = many ? displayNameOf(d.y) || 'Series' : '';
				const lead = label && head ? `${label}: ${head.toLowerCase()}` : label || head;
				out.push({ text: lead ? `${lead}: ${text}` : text, blocked: head === 'No periodogram' });
			}
			return out;
		});
		// Every series has nothing to draw: the note sits in the middle of the empty plot area.
		allBlocked = $derived(
			this.data.length > 0 && this.plotNotes.filter((n) => n.blocked).length === this.data.length
		);
		plotNoteLines = $derived(
			this.plotNotes.flatMap((n) =>
				balancedWrap(n.text, this.plotwidth - 2 * this.noteFontSize, this.noteWidthOf)
			)
		);
		// Stored padding belongs to the FIGURE. A view that draws the type smaller needs
		// proportionally less room for it, so `padding` reads back SCALED while a renderBox is
		// set; the raw value is what gets saved. See plots/viewBox.js.
		#padding = $state({ top: 15, right: 20, bottom: 30, left: 30 });
		// The value the measure last wrote to each side (applyAutoPadding, plots/viewBox.js).
		paddingAuto = $state(null);
		// A node view's own measured floor (fitViewPadding, plots/viewBox.js); never saved.
		viewPadFloor = $state(null);
		paddingScaled = $derived(
			scalePadding(
				this.#padding,
				this.fontScale,
				viewPadFloorFor(this.viewPadFloor, this.renderBox)
			)
		);
		get padding() {
			return this.renderBox ? this.paddingScaled : this.#padding;
		}
		set padding(v) {
			this.#padding = v;
		}
		// The stored figure padding, for the Padding controls. While a node view is mounted
		// `padding` reads back a derived, scaled copy, so an edit bound there was lost.
		get figurePadding() {
			return this.#padding;
		}
		plotheight = $derived(this.viewHeight - this.padding.top - this.padding.bottom);
		// Width before an outside legend takes its share; see legendAuto.svelte.js.
		basePlotWidth = $derived(this.viewWidth - this.padding.left - this.padding.right);
		basePlotHeight = $derived(this.plotheight);
		plotwidth = $derived(this.basePlotWidth - this.legendLayout.reserveW);

		legendLayout = new LegendAutoLayout(this, {
			obstacles: (w, h) => this.legendObstacles(w, h),
			outside: rightOfPlot(() => ({ baseWidth: this.basePlotWidth }))
		});

		// What a legend must not cover, in px over a w x h plot area: each series' line
		// and points, and the chi-squared threshold line where it is drawn.
		legendObstacles(w, h) {
			const xs = scaleLinear().domain([this.periodlims[0], this.periodlims[1]]).range([0, w]);
			const ys = this.yScaleFor(h);
			const out = [];
			for (const d of this.data) {
				const { x, y } = d.periodData ?? {};
				const series = lineSeriesObstacle(x, y, xs, ys, d.line, d.pointsShown ? d.points : null);
				if (series) out.push(series);
				if (d.significanceCurve) {
					const t = lineSeriesObstacle(x, d.significanceCurve, xs, ys, d.thresholdline);
					if (t) out.push(t);
				}
				if (d.backgroundCurve) {
					const b = lineSeriesObstacle(x, d.backgroundCurve, xs, ys, d.backgroundline);
					if (b) out.push(b);
				}
			}
			return out;
		}

		// The period range the user set, per end; null is automatic (utils/periodRange.js: the
		// range of a Rhythmicity Analysis periodogram on the same columns, else 1 to 30 h,
		// never below the Nyquist period). A NEW plot starts automatic; a saved one keeps the
		// numbers it was saved with unless it was saved automatic (periodlimsAuto).
		periodlimsIN = $state([null, null]);
		autoPeriodlims = $derived.by(() =>
			plotPeriodRange(
				this.data.map((d) => {
					const xId = d.x?.refId;
					const yId = d.y?.refId;
					return {
						nyquist: nyquistPeriod(d.x?.hoursSinceStart ?? []),
						range: analysisPeriodRange(core.tableProcesses, xId, yId)
					};
				})
			)
		);
		// The range drawn and computed: the user's ends, else the automatic ones.
		periodlims = $derived.by(() => {
			const [a, b] = this.periodlimsIN ?? [null, null];
			const [autoLo, autoHi] = this.autoPeriodlims;
			const lo = a != null && Number.isFinite(Number(a)) ? Number(a) : autoLo;
			let hi = b != null && Number.isFinite(Number(b)) ? Number(b) : autoHi;
			// An automatic top below a typed bottom: keep the axis the right way up.
			if (b == null && !(hi > lo)) hi = lo * 3;
			return [lo, hi];
		});
		periodSteps = $state(0.25);
		ylimsIN = $state([null, null]);
		ylims = $derived.by(() => {
			// Nothing to draw (no series, or none with a spectrum): a plain 0 to 1 axis. A
			// zero-width [0, 0] range drew one lonely tick labelled "0.000000".
			if (this.data.length === 0) {
				return [0, 1];
			}

			// The significance line (and the red-noise background) counts as data here: it is
			// drawn, so it must fit. A line hidden by the user (draw off) does not stretch the axis.
			const extent = finiteExtent(
				this.data.flatMap((d) => [d.periodData.y, d.significanceCurve, d.backgroundCurve])
			);
			// Overlays (reference lines / bands) widen the automatic power range so a mark is never
			// silently off-screen; the user's limits below still win. Never the period range
			// (overlayCapabilities.domain).
			const ext = overlayExtentOf(this.overlays, 'y');
			const mnRaw = ext ? Math.min(extent.min ?? Infinity, ext[0]) : extent.min;
			const mxRaw = ext ? Math.max(extent.max ?? -Infinity, ext[1]) : extent.max;
			if (mnRaw == null || mxRaw == null) return [0, 1];
			// Headroom plus a nice top tick, so the highest peak is never flattened by the clip
			// edge; see plots/axisDomain.js. Power is never negative, hence the lower bound.
			const [ymin, ymax] = paddedDomain(mnRaw, mxRaw, {
				lowerBound: 0,
				nice: this.yAxis?.nticks ?? 5
			});
			return [
				this.ylimsIN[0] != null ? this.ylimsIN[0] : ymin,
				this.ylimsIN[1] != null ? this.ylimsIN[1] : ymax
			];
		});
		// Display only (as FFT's): the spectrum, threshold and overlays are drawn on a log power
		// axis. Nothing computed changes, so no parity, port or export number moves.
		logScale = $state(false);
		// The smallest positive value drawn on the power axis (series, drawn thresholds,
		// overlays), for the log scale's lower end.
		minPositiveY = $derived.by(() => {
			const arrs = [];
			for (const d of this.data) {
				arrs.push(d.periodData?.y);
				if (d.significanceCurve) arrs.push(d.significanceCurve);
				if (d.backgroundCurve) arrs.push(d.backgroundCurve);
			}
			return minPositiveOf(arrs, overlayExtentOf(this.overlays, 'y') ?? []);
		});
		yLogDomain = $derived(logAxisDomain(this.ylimsIN[0], this.minPositiveY, this.ylims[1]));
		/** The power-axis scale over a plot area `h` px tall: linear, or log when logScale is on. */
		yScaleFor(h) {
			return this.logScale
				? scaleLog().domain(this.yLogDomain).range([h, 0])
				: scaleLinear().domain([this.ylims[0], this.ylims[1]]).range([h, 0]);
		}
		yScale = $derived(this.yScaleFor(this.plotheight));
		/** Values as drawn: under the log axis a non-positive value has no place, so it is a gap. */
		drawableY(arr) {
			return this.logScale ? drawableOnLog(arr) : arr;
		}
		xAxis = $state();
		yAxis = $state();
		// The y title while the stored label is empty: named after the series' method(s).
		defaultYLabel = $derived(periodogramYLabel(this.data.map((d) => d.method)));
		yLabelText = $derived(this.yAxis?.label || this.defaultYLabel);
		legend = $state();

		// Series entry then that series' threshold entry, so the two read together; then every
		// enabled overlay that carries a label.
		getLegendItems = $derived.by(() => {
			const items = [];
			this.data.forEach((datum) => {
				const item = datum.getLegendItem();
				if (item) items.push(item);
				const threshold = datum.getThresholdLegendItem();
				if (threshold) items.push(threshold);
				const background = datum.getBackgroundLegendItem();
				if (background) items.push(background);
			});
			items.push(...overlayLegendItems(this.overlays));
			return items;
		});

		// ---- overlay host (components/plotbits/overlayHost.js) ----------------------------
		// Reference lines and shaded bands, in draw order.
		overlays = $state([]);
		// The plot's own axes: period on x, power on y (the scales the series are drawn with, so
		// a horizontal line sits on its value under the log axis too).
		overlayXScale = $derived(
			scaleLinear().domain([this.periodlims[0], this.periodlims[1]]).range([0, this.plotwidth])
		);
		overlayYScale = $derived(this.yScale);

		/** Add an overlay of `kind` ('line' | 'band'), optionally with a `form`; returns it. */
		addOverlay(kind, form) {
			const overlay = new OverlayClass(this, { kind, form });
			this.overlays.push(overlay);
			return overlay;
		}

		removeOverlay(id) {
			const idx = this.overlays.findIndex((o) => o.id === id);
			if (idx >= 0) this.overlays.splice(idx, 1);
		}

		/** The draw context every overlay's geometry() takes (the visible period range). */
		overlayContext() {
			return {
				xDomainMin: this.periodlims[0],
				xDomainMax: this.periodlims[1],
				xAnchorMin: this.periodlims[0],
				xIsTime: false
			};
		}

		/** A ribbon's default fill borrows the first series' line colour. */
		overlaySeriesColour() {
			return this.data[0]?.line?.colour ?? null;
		}

		/** The remedy an Overlays-tab block offers when its mark is outside the visible range. */
		overlayRangeHint(axis) {
			if (axis === 'x') {
				return 'Overlays never widen the period range, because it is the range the periodogram is computed over; change it in Properties.';
			}
			return this.ylimsIN[0] != null || this.ylimsIN[1] != null
				? 'The power axis has fixed limits; reset them in Properties to fit it.'
				: null;
		}

		constructor(parent, dataIN) {
			this.parentBox = parent;
			// DEFAULT OFF. Every saved session already contains periodograms, so a legend
			// that switched itself on at load would silently change figures the user had
			// finished with. `dataIN?.legend` is defensive: this constructor treats dataIN
			// as a SERIES (see addData below), so there is normally no legend on it.
			this.legend = LegendClass.withDefaults(dataIN?.legend, { show: false });
			this.xAxis = AxisClass.withDefaults(dataIN?.xAxis, { label: 'Period (h)' });
			// An empty label is the per-method default (defaultYLabel). Sessions saved before
			// the per-method default stored "Power" explicitly and keep it: that string cannot be told apart from
			// a typed one, and a load must not retitle a finished figure.
			this.yAxis = AxisClass.withDefaults(dataIN?.yAxis, { label: '' });
			if (dataIN) {
				this.addData(dataIN);
			}
		}

		getAutoScaleValues() {
			let axisWidths = { left: null, right: null, top: null, bottom: null };

			const plotEl = document.getElementById('plot' + this.parentBox.id);
			if (!plotEl) return axisWidths;

			// getBoundingClientRect() is in SCREEN pixels, magnified by the canvas
			// zoom (the plot renders inside a CSS scale() transform). Padding is in
			// SVG user units, so divide the measured deltas back out by the effective
			// scale — otherwise padding grows with zoom and jumps when re-measured at
			// a different zoom (e.g. when the control panel opens). See Scatterplot.
			const userWidth = Number(plotEl.getAttribute('width')) || this.viewWidth;
			const scale = userWidth > 0 ? plotEl.getBoundingClientRect().width / userWidth : 1;

			//LEFT
			const allLeftAxes = plotEl.getElementsByClassName('axis-left');
			if (allLeftAxes.length > 0) {
				let leftMost = 0;
				let leftAxisWhole = allLeftAxes[0].getBoundingClientRect().left;
				for (let i = 1; i < allLeftAxes.length; i++) {
					if (allLeftAxes[i].getBoundingClientRect().left < leftAxisWhole) {
						leftMost = i;
						leftAxisWhole = allLeftAxes[i].getBoundingClientRect().left;
					}
				}
				// Domain line may be absent during axis re-mount (see #key in Axis.svelte)
				const domain = allLeftAxes[leftMost].getElementsByClassName('domain')[0];
				if (domain) {
					const leftAxisLine = domain.getBoundingClientRect().left;
					axisWidths.left = Math.round((leftAxisLine - leftAxisWhole) / scale + 6);
				}
			}

			//RIGHT
			const allRightAxes = plotEl.getElementsByClassName('axis-right');
			if (allRightAxes.length > 0) {
				let rightMost = 0;
				let rightAxisWhole = allRightAxes[0].getBoundingClientRect().right;
				for (let i = 1; i < allRightAxes.length; i++) {
					if (allRightAxes[i].getBoundingClientRect().right > rightAxisWhole) {
						rightMost = i;
						rightAxisWhole = allRightAxes[i].getBoundingClientRect().right;
					}
				}
				const domain = allRightAxes[rightMost].getElementsByClassName('domain')[0];
				if (domain) {
					const rightAxisLine = domain.getBoundingClientRect().right;
					axisWidths.right = Math.round((rightAxisWhole - rightAxisLine) / scale + 6);
				}
			}

			//TOP
			const allTopAxes = plotEl.getElementsByClassName('axis-top');
			if (allTopAxes.length > 0) {
				let topMost = 0;
				let topAxisWhole = allTopAxes[0].getBoundingClientRect().top;
				for (let i = 1; i < allTopAxes.length; i++) {
					if (allTopAxes[i].getBoundingClientRect().top < topAxisWhole) {
						topMost = i;
						topAxisWhole = allTopAxes[i].getBoundingClientRect().top;
					}
				}
				const domain = allTopAxes[topMost].getElementsByClassName('domain')[0];
				if (domain) {
					const topAxisLine = domain.getBoundingClientRect().top;
					axisWidths.top = Math.round((topAxisLine - topAxisWhole) / scale + 6);
				}
			}

			//BOTTOM
			const allBottomAxes = plotEl.getElementsByClassName('axis-bottom');
			if (allBottomAxes.length > 0) {
				let bottomMost = 0;
				let bottomAxisWhole = allBottomAxes[0].getBoundingClientRect().bottom;
				for (let i = 1; i < allBottomAxes.length; i++) {
					if (allBottomAxes[i].getBoundingClientRect().bottom > bottomAxisWhole) {
						bottomMost = i;
						bottomAxisWhole = allBottomAxes[i].getBoundingClientRect().bottom;
					}
				}
				const domain = allBottomAxes[bottomMost].getElementsByClassName('domain')[0];
				if (domain) {
					const bottomAxisLine = domain.getBoundingClientRect().bottom;
					axisWidths.bottom = Math.round((bottomAxisWhole - bottomAxisLine) / scale + 12);
				}
			}

			return axisWidths;
		}
		autoScalePadding(side) {
			// Never from a NODE. `padding` is a property of the FIGURE, and a node draws the
			// plot smaller with type scaled to match, so margins measured there describe the
			// node, not the figure. Letting it write would redefine the figure's margins from
			// whichever view happened to mount last.
			if (this.renderBox) return;
			// A side the user set is kept (applyAutoPadding, plots/viewBox.js).
			applyAutoPadding(this, side, this.getAutoScaleValues(), (v) => !!v);
		}

		addData(dataIN) {
			if (Object.keys(dataIN).includes('time')) {
				const temp = { x: { refId: dataIN.time.refId }, y: { refId: dataIN.values.refId } };
				dataIN = structuredClone(temp);
			}
			const datum = new PeriodogramDataclass(this, dataIN);
			this.data.push(datum);
		}
		removeData(idx) {
			// Clean up the worker before removing
			if (this.data[idx]) {
				this.data[idx].cleanup();
			}
			this.data.splice(idx, 1);
		}

		// The values column is named for the statistic, as the y axis is by default
		// (periodogramYLabel): "Normalised power", "Chi-squared Qp" or "Enright amplitude (A_p)".
		// A download mixing methods is headed "Statistic (mixed methods)" and gains a last
		// "Method" column naming each row's statistic, since the numbers are not comparable.
		// Column positions are the same either way; the Python export mirrors this.
		//
		// The significance line goes in "Threshold" as the FFT's does: Chi-squared's per-fold
		// threshold always (with its per-fold "P-value"), a Lomb-Scargle series' white-noise
		// line or red-noise level when it draws it (significanceCurve). "AR(1) background" holds
		// the red-noise background of a series that draws it. A cell a series has no value for
		// is blank.
		getDownloadData() {
			const methods = this.data.map((d) => d.method);
			const mixed = new Set(methods.filter(Boolean)).size > 1;
			const hasChi = methods.includes('Chi-squared');
			const lineOf = (datum) =>
				datum.method === 'Chi-squared'
					? (datum.periodData?.threshold ?? null)
					: datum.method === 'Lomb-Scargle'
						? datum.significanceCurve
						: null;
			const hasThreshold = hasChi || this.data.some((d) => lineOf(d));
			const hasBackground = this.data.some((d) => d.backgroundCurve);
			const headers = ['DataSeries', 'Period (hours)', periodogramYLabel(methods)];
			if (hasThreshold) headers.push('Threshold');
			if (hasChi) headers.push('P-value');
			if (hasBackground) headers.push('AR(1) background');
			if (mixed) headers.push('Method');
			const rows = [];
			this.data.forEach((datum, d) => {
				const pd = datum.periodData;
				const line = lineOf(datum);
				const pvalue = datum.method === 'Chi-squared' ? pd.pvalue : null;
				const background = datum.backgroundCurve;
				for (let i = 0; i < pd.x.length; i++) {
					const row = [d, pd.x[i], pd.y[i]];
					if (hasThreshold) row.push(line?.[i] ?? '');
					if (hasChi) row.push(pvalue?.[i] ?? '');
					if (hasBackground) row.push(background?.[i] ?? '');
					if (mixed) row.push(datum.method);
					rows.push(row);
				}
			});
			return { headers, rows };
		}

		toJSON() {
			return {
				// The numbers drawn, so a reader of the file (the Python and R exports, an older
				// AnCiR) sees the range; periodlimsAuto marks the ends that were automatic, which
				// load as automatic again.
				periodlimsIN: [...this.periodlims],
				periodlimsAuto: (this.periodlimsIN ?? [null, null]).map((v) => v == null),
				periodSteps: this.periodSteps,
				ylimsIN: this.ylimsIN,
				logScale: this.logScale,
				padding: this.#padding,
				...(this.paddingAuto ? { paddingAuto: { ...this.paddingAuto } } : {}),
				xAxis: this.xAxis.toJSON(),
				yAxis: this.yAxis.toJSON(),
				legend: this.legend.toJSON(),
				data: this.data,
				overlays: overlaysToJSON(this.overlays)
			};
		}
		static fromJSON(parent, json) {
			if (!json) {
				return new Periodogramclass(parent, null);
			}

			const periodogram = new Periodogramclass(parent, null);
			// `?? periodogram.padding` last: the first two are both JSON fields (paddingIN is the
			// legacy name), so an inner carrying neither left the default undefined and threw.
			periodogram.padding = json.padding ?? json.paddingIN ?? periodogram.padding;
			periodogram.paddingAuto = json.paddingAuto ?? null;
			// Same rule as padding above, for the same reason: an inner that omits these (a
			// Quick-Plot or AI-built plot carries only `{data}`) must keep the class defaults.
			// Without the guard, `periodlimsIN` became undefined and the renderer read
			// `theData.plot.periodlims[0]` → "Cannot read properties of undefined (reading
			// '0')", killing the whole plot node.
			// A saved range is the user's (sessions before December 2026 always saved one, so
			// they keep the 1 to 30 h they showed). The ends saved as automatic are settled
			// below, once the series are wired.
			if (Array.isArray(json.periodlimsIN)) {
				periodogram.periodlimsIN = [json.periodlimsIN[0] ?? null, json.periodlimsIN[1] ?? null];
			}
			periodogram.periodSteps = json.periodSteps ?? periodogram.periodSteps;
			// The Min/Max boxes used to store `[value]` (a one-element array) instead of the
			// value, and sessions saved then still carry it; unwrap on load.
			const unwrap = (v) => (Array.isArray(v) ? (v[0] ?? null) : v);
			periodogram.ylimsIN = Array.isArray(json.ylimsIN)
				? [unwrap(json.ylimsIN[0]), unwrap(json.ylimsIN[1])]
				: periodogram.ylimsIN;
			// Same "default OFF" rule as the constructor: a session saved before the
			// periodogram had a legend carries no `legend` key and must stay unlegended.
			periodogram.legend = LegendClass.withDefaults(json.legend, { show: false });
			periodogram.logScale = json.logScale ?? false;

			// Support both new AxisClass format and old individual properties
			if (json.xAxis) {
				periodogram.xAxis = AxisClass.fromJSON(json.xAxis);
			} else {
				periodogram.xAxis = new AxisClass({
					label: 'Period (h)',
					gridlines: json.xgridlines ?? true
				});
			}
			if (json.yAxis) {
				periodogram.yAxis = AxisClass.fromJSON(json.yAxis);
			} else if ('ygridlines' in json) {
				// A session from before AxisClass, whose title was a fixed "Power": kept, so a load
				// does not retitle the figure.
				periodogram.yAxis = new AxisClass({ label: 'Power', gridlines: json.ygridlines ?? true });
			} else {
				// A new plot (or a Quick-Plot / AI-built inner carrying only its data): an empty
				// label, so the title names the series' statistic (defaultYLabel).
				periodogram.yAxis = new AxisClass({ label: '' });
			}

			if (json.data) {
				periodogram.data = json.data.map((d) => PeriodogramDataclass.fromJSON(d, periodogram));
			} else if (json.dataIn) {
				// Creation-time hint: wire raw column refs via the live addData path so
				// undo/redo of a brand-new plot replays its data wiring (see addPlot op).
				periodogram.addData(json.dataIn);
			}
			// After the series: a ribbon's default fill reads the first series' colour. A session
			// saved before the periodogram had overlays carries none.
			overlaysFromJSON(periodogram, json);
			// An end saved as automatic (periodlimsAuto, the explicit flag) loads automatic again,
			// whatever number was saved beside it. That number is only for readers of the file. It
			// is not compared with the automatic range here: at load the range may not be known
			// yet (an x column that a table process has not filled, Nyquist NaN) or the data may
			// have changed, and an automatic end must not turn into a fixed one because of that.
			if (Array.isArray(json.periodlimsIN) && Array.isArray(json.periodlimsAuto)) {
				periodogram.periodlimsIN = [0, 1].map((i) =>
					json.periodlimsAuto[i] === true ? null : (json.periodlimsIN[i] ?? null)
				);
			}
			return periodogram;
		}
	}

	export const definition = {
		defaultDataInputs: Periodogram_defaultDataInputs,
		controlHeaders: Periodogram_controlHeaders,
		plotClass: Periodogramclass
	};
</script>

<script>
	import { appState } from '$lib/core/core.svelte';
	import { onDestroy, untrack } from 'svelte';
	import { flip } from 'svelte/animate';
	import { slide } from 'svelte/transition';
	import { tick } from 'svelte';

	import Icon from '$lib/icons/Icon.svelte';
	import SeriesBlockHeader from '$lib/components/plotbits/SeriesBlockHeader.svelte';
	import DataAddHeader from '$lib/components/plotbits/DataAddHeader.svelte';
	import { tooltip as attachTooltip } from '$lib/utils/tooltip.js';
	import LoadingSpinner from '$lib/components/LoadingSpinner.svelte';
	import StoreValueButton from '$lib/components/inputs/StoreValueButton.svelte';
	import { storedValueNames } from '$lib/core/storedValueNames.js';
	import { provideStoredValueOwner } from '$lib/core/storedValueClaims.js';
	import PlotBrush from '$lib/components/plotbits/PlotBrush.svelte';
	import Legend, { LegendClass } from '$lib/components/plotbits/Legend.svelte';
	import { createPlotZoom } from '$lib/plots/plotZoomController.js';
	import { getZoomAdapter } from '$lib/plots/zoomAdapters.js';
	import { usePlotMetricOutputs, ownsPlotMetrics } from '$lib/plots/plotMetricOutputs.svelte.js';
	import OverlayLayers from '$lib/components/plotbits/OverlayLayers.svelte';
	import OverlaysTab from '$lib/components/plotbits/OverlaysTab.svelte';

	let { theData, which, brushable = false, zoomMode = false } = $props();
	// Prefix for the ids that tie each series row's label to its column picker.
	const labelUid = $props.id();
	// Every stored-value button here is one entry per plot, however many copies are
	// mounted: see storedValueClaims.js.
	provideStoredValueOwner('plot', () => theData?.parentBox?.id);

	// Keep the plot's metric output columns (peak_period / peak_power ports)
	// reconciled + written from the stats this component already computes.
	usePlotMetricOutputs(
		() => theData,
		() => ownsPlotMetrics(which)
	);

	// Brush + wheel zoom (shared controller + per-plot adapter). Mirrors Scatterplot.
	let svgEl = $state(null);
	const zoomCtl = createPlotZoom(() => ({
		plot: theData,
		brushable,
		zoomMode,
		svgEl,
		adapter: getZoomAdapter(theData)
	}));

	//Tooltip
	let tooltip = $state({ visible: false, x: 0, y: 0, content: '' });
	const handleTooltip = bindAltTooltipToggle(
		() => tooltip,
		(v) => {
			tooltip = v;
		}
	);

	// Siblings for aggregated tooltips — show every series' y at the hovered period.
	let periodogramSiblings = $derived.by(() => {
		if (which !== 'plot' || !theData?.plot?.data) return [];
		return theData.plot.data
			.filter((d) => d.periodData?.x?.length > 0 && d.periodData?.y?.length > 0)
			.map((d) => ({
				label: displayNameOf(d.y) || '',
				colour: d.points?.colour || d.line?.colour || 'black',
				findYAt: (x) => findNearestY(d.periodData.x, d.periodData.y, x)
			}));
	});

	// After the first draw has landed, not from the SVG as it was at mount (see
	// autoPadWhenDrawn, plots/viewBox.js), and again whenever what the axes print changes:
	// a spectrum that arrives after the first draw, an upstream edit, a new title. Measured
	// only at mount, a wide tick label that came later ("2,000") pushed the y title out of
	// the figure whenever the control panel was not open (and in every headless render).
	$effect(() => {
		if (which != 'plot') return;
		theData.plot.yLabelText;
		theData.plot.xAxis.label;
		theData.plot.ylims;
		theData.plot.logScale;
		theData.plot.periodlims;
		return untrack(() => autoPadWhenDrawn(theData.plot));
	});

	onDestroy(() => {
		// Clean up debounce timers
		if (ownsPlotMetrics(which) && theData.plot?.data) {
			theData.plot.data.forEach((datum) => {
				datum.cleanup();
			});
		}
	});

	// A new series' bin size follows its x (PeriodogramDataclass.binSizeAuto): the median
	// sampling interval, rewritten when the x column or its data change. Keyed on the flag
	// and the x data only, never on the bin size, so undoing the automatic write does not
	// re-trigger it. The calculation effect below reads the stored bin size.
	$effect(() => {
		if (!ownsPlotMetrics(which) || !theData.plot?.data) return;
		for (const datum of theData.plot.data) {
			if (!datum.binSizeAuto) continue;
			const xData = datum.x.hoursSinceStart;
			void datum.x.getDataHash;
			untrack(() => datum.followSamplingInterval(xData));
		}
	});

	// Set up calculation triggers for all periodogram data.
	// We read all reactive dependencies HERE so Svelte tracks them,
	// then pass the values into the debounced triggerCalculation.
	// Also runs in a facet generator's headless 'compute' instance: the spectrum is $state
	// this effect fills, so without it a faceted generator's peak (and its metric output
	// ports) would never recompute.
	$effect(() => {
		if (ownsPlotMetrics(which) && theData.plot?.data) {
			theData.plot.data.forEach((datum) => {
				// A text column cannot make a periodogram: nothing is computed, and the series
				// says why (PeriodogramDataclass.inputProblems).
				if (datum.inputProblems.refusal) {
					untrack(() => datum.refuseCalculation());
					return;
				}
				const xData = datum.x.hoursSinceStart;
				const yData = datum.y.getData();
				const xDataHash = datum.x.getDataHash ?? '';
				const yDataHash = datum.y.getDataHash ?? '';
				const binSize = datum.binSize;
				const method = datum.method;
				const chiSquaredAlpha = datum.chiSquaredAlpha;
				const background = datum.background;
				const periodSteps = datum.parentPlot.periodSteps;
				const displayMin = datum.parentPlot.periodlims[0];
				const displayMax = datum.parentPlot.periodlims[1];

				datum.triggerCalculation(
					xData,
					yData,
					binSize,
					method,
					chiSquaredAlpha,
					periodSteps,
					displayMin,
					displayMax,
					xDataHash,
					yDataHash,
					background
				);
			});
		}
	});

	//check for axes if the labels change
	$effect(() => {
		if (which == 'controls') {
			// The drawn title (a typed label, or the per-method default) and the scale it ticks.
			theData.yLabelText;
			theData.xAxis.label;
			theData.ylims;
			theData.logScale;

			theData.autoScalePadding('all');
		}
	});
</script>

<!-- The peak against the red-noise curve: its per-period p and which side of the curve it is. -->
{#snippet redPeak(datum, pk)}
	{#if datum.method === 'Lomb-Scargle' && datum.background === 'red' && Number.isFinite(pk.redPvalue)}
		<p
			data-testid="periodogram-red-p"
			title="The chance that AR(1) noise with this record's persistence gives power this high at this one period (chi-square, 2 degrees of freedom). Not corrected for the number of periods tested."
		>
			<strong
				>Red-noise p (this period only): <span class="p-value">{formatP(pk.redPvalue)}</span
				></strong
			>
			<span class="peak-ns">
				{pk.redPvalue < datum.lsAlpha
					? '(above the red-noise curve)'
					: '(not significant: below the red-noise curve)'}
			</span>
		</p>
	{/if}
{/snippet}

{#snippet controls(theData)}
	{#if appState.currentControlTab === 'properties'}
		<div class="div-line"></div>

		<Legend
			legendData={theData.legend}
			figureStyle={theData.parentBox?.style}
			canPlaceOutside={theData.legendLayout.canPlaceOutside}
			which="controls"
		/>

		<div class="div-line"></div>

		<PaddingControls
			bind:padding={theData.figurePadding}
			auto={theData.renderBox ? null : theData.getAutoScaleValues()}
			onReset={(side) => theData.autoScalePadding(side)}
		/>

		<div class="div-line"></div>

		<!-- One section per axis (UI-22): the Axis component's label, ticks and grid, with this
		     plot's own limits, log scale and step inside the same section. -->
		<Axis
			axisData={theData.yAxis}
			defaultLabel={theData.defaultYLabel}
			which="controls"
			title="Y-axis"
		>
			{#snippet tools()}
				<button
					class="icon"
					type="button"
					aria-label="Reset the power axis to auto range"
					onclick={() => (theData.ylimsIN = [null, null])}
					{@attach attachTooltip('Reset the power axis to auto range')}
				>
					<Icon name="reset" width={14} height={14} className="control-component-title-icon" />
				</button>
			{/snippet}
			<div class="control-input-vertical">
				<label class="control-input-checkbox">
					<input type="checkbox" bind:checked={theData.logScale} />
					<span class="ci-label">Log scale</span>
				</label>
			</div>

			<div class="control-input-horizontal">
				<ControlInput label="Min">
					<NumberWithUnits
						nullable
						step="0.1"
						value={theData.ylimsIN[0] != null
							? theData.ylimsIN[0]
							: theData.logScale
								? Number(theData.yLogDomain[0].toPrecision(3))
								: theData.ylims[0]}
						onInput={(val) => {
							theData.ylimsIN[0] = numberOrNull(val);
						}}
					/>
				</ControlInput>

				<ControlInput label="Max">
					<NumberWithUnits
						nullable
						step="0.1"
						value={theData.ylimsIN[1] != null ? theData.ylimsIN[1] : theData.ylims[1]}
						onInput={(val) => {
							theData.ylimsIN[1] = numberOrNull(val);
						}}
					/>
				</ControlInput>
			</div>
		</Axis>

		<Axis axisData={theData.xAxis} which="controls" title="X-axis">
			{#snippet tools()}
				<button
					class="icon"
					type="button"
					aria-label="Reset the period axis to auto range"
					onclick={() => (theData.periodlimsIN = [null, null])}
					{@attach attachTooltip(
						'Reset the period axis to auto range: the analysis range, never below the Nyquist period'
					)}
				>
					<Icon name="reset" width={14} height={14} className="control-component-title-icon" />
				</button>
			{/snippet}
			<div class="control-input-horizontal">
				<ControlInput label="Min">
					<NumberWithUnits
						min="0.1"
						step="0.1"
						nullable
						value={theData.periodlimsIN[0] ?? theData.periodlims[0]}
						onInput={(val) => {
							theData.periodlimsIN[0] = numberOrNull(val);
						}}
					/>
				</ControlInput>

				<ControlInput label="Max">
					<NumberWithUnits
						step="0.1"
						nullable
						value={theData.periodlimsIN[1] ?? theData.periodlims[1]}
						onInput={(val) => {
							theData.periodlimsIN[1] = numberOrNull(val);
						}}
					/>
				</ControlInput>
			</div>

			<div class="control-input-vertical">
				<ControlInput label="Period step">
					<NumberWithUnits min="0.01" step="0.01" bind:value={theData.periodSteps} />
				</ControlInput>
			</div>
		</Axis>
	{:else if appState.currentControlTab === 'overlays'}
		<OverlaysTab inner={theData} />
	{:else if appState.currentControlTab === 'data'}
		<div id="dataSettings">
			<DataAddHeader
				count={theData.data.length}
				onadd={async () => {
					theData.addData({
						x: null,
						y: { refId: -1 }
					});
					await tick();

					//Scroll to the bottom of dataSettings
					dataSettingsScrollTo('bottom');
				}}
			/>

			<div class="control-data-container">
				{#each theData.data as datum, i (datum.x.id + '-' + datum.y.id)}
					<div
						class="dataBlock"
						animate:flip={{ duration: 500 }}
						in:slide={{ duration: 500, axis: 'y' }}
						out:slide={{ duration: 500, axis: 'y' }}
					>
						<SeriesBlockHeader inner={theData} {datum} index={i} editable={false} />

						<div class="control-data">
							<ControlInput label="Time (x)" associate={false} id="{labelUid}-x-{datum.x.id}"
							></ControlInput>

							<Column labelledby="{labelUid}-x-{datum.x.id}" col={datum.x} canChange={true} />
						</div>

						<div class="control-data">
							<ControlInput label="Values (y)" associate={false} id="{labelUid}-y-{datum.y.id}"
							></ControlInput>

							<Column labelledby="{labelUid}-y-{datum.y.id}" col={datum.y} canChange={true} />
						</div>

						<ControlInput label="Method">
							<select bind:value={datum.method}>
								<option value="Lomb-Scargle">Lomb-Scargle</option>
								<option value="Chi-squared">Chi-squared</option>
								<option value="Enright">Enright</option>
							</select>
						</ControlInput>

						<!-- The binned methods (Chi-squared and Enright) share the bin size; only
						     Chi-squared has a significance level. -->
						{#if datum.method === 'Chi-squared' || datum.method === 'Enright'}
							<div class="control-input-horizontal">
								<ControlInput label="Bin size (h)">
									<input
										type="number"
										step="any"
										min="0"
										title={datum.binSizeAuto
											? 'Following the median sampling interval of x. Type a value to set your own.'
											: 'Width of the bins the data are averaged into before folding'}
										bind:value={datum.binSize}
									/>
								</ControlInput>

								{#if datum.method === 'Chi-squared'}
									<ControlInput label="Alpha">
										<input
											type="number"
											min="0.0001"
											max="0.9999"
											step="0.01"
											bind:value={datum.chiSquaredAlpha}
										/>
									</ControlInput>
								{/if}
							</div>
							{#if datum.method === 'Chi-squared' && !(datum.chiSquaredAlpha > 0 && datum.chiSquaredAlpha < 1)}
								<!-- Outside (0, 1) the Sidak line is Infinity, 0 or NaN, and the peak falls back
								     to the largest power (periodogramPeakIndex): said, as for Lomb-Scargle. -->
								<div class="data-warning" data-testid="periodogram-alpha-range">
									<p>
										⚠ Alpha must be above 0 and below 1; the threshold line is not a significance
										level, and the peak is the period of largest power.
									</p>
								</div>
							{/if}
							{#if datum.binSizeAuto}
								<p class="control-note">Bin size follows the median sampling interval.</p>
							{/if}
							{#if datum.method === 'Enright'}
								<p class="control-note">
									Power is Enright's amplitude A<sub>p</sub>, the standard deviation of the
									period-folded column means, in the units of y. It has no significance line: judge
									a peak by its height above the neighbouring periods.
								</p>
							{/if}
						{/if}

						<!-- Lomb-Scargle's significance: the alpha of the white-noise line (Baluev 2008)
						     and of the red-noise curve, and which noise the spectrum is tested against. -->
						{#if datum.method === 'Lomb-Scargle'}
							<!-- One row each: side by side, the select cut "Red noise (AR(1))" short in
							     the narrowest (200 px) panel. -->
							<ControlInput label="Background">
								<select
									value={datum.background}
									onchange={(e) => (datum.background = e.currentTarget.value)}
									data-testid="periodogram-background"
								>
									{#each PERIODOGRAM_BACKGROUNDS as b (b)}
										<option value={b}>{PERIODOGRAM_BACKGROUND_LABELS[b]}</option>
									{/each}
								</select>
							</ControlInput>
							<ControlInput label="Alpha">
								<input
									type="number"
									min="0.0001"
									max={LS_ALPHA_MAX}
									step="0.01"
									title="Significance level of the white-noise line and the red-noise curve (at most {LS_ALPHA_MAX})"
									bind:value={datum.lsAlpha}
								/>
							</ControlInput>
							{#if !(datum.lsAlpha > 0 && datum.lsAlpha <= LS_ALPHA_MAX)}
								<div class="data-warning" data-testid="periodogram-alpha-range">
									<p>
										⚠ Alpha must be above 0 and at most {LS_ALPHA_MAX}; no significance line is
										drawn.
									</p>
								</div>
							{/if}
							<p class="control-note" data-testid="periodogram-significance-note">
								{#if datum.background === 'red'}
									{@const curves = redNoiseCurveNames(datum.thresholdline, datum.backgroundline)}
									The {curves.level} is the {Number((100 * (1 - datum.lsAlpha)).toPrecision(4))}%
									level of red (AR(1)) noise with this record's own persistence{Number.isFinite(
										datum.periodData?.ar1?.tau
									)
										? ` (tau ${formatTau(datum.periodData.ar1.tau)} h)`
										: ''}; the {curves.background} is the power that noise gives on average at these sample
									times (REDFIT, Schulz and Mudelsee 2002). A peak above the {curves.level} stands out
									from autocorrelated noise at that one period. It is a per-period test, not corrected
									for the many periods tested: pure red noise crosses it at about {Number(
										(100 * datum.lsAlpha).toPrecision(3)
									)}% of periods. The peak p is still family-wise against white noise (Baluev 2008);
									choose White noise to draw that line. The persistence is estimated with the rhythm
									in the record, so a strong rhythm raises the curve. The Surrogate Test node gives
									a resampling test.
								{:else}
									The line is the power that uncorrelated (white) noise exceeds anywhere in the
									period range with probability alpha (Baluev 2008): a peak above it stands out from
									white noise. Activity records are autocorrelated, so this line is optimistic: the
									Red noise background (the default for a new series) allows for that, and the
									Surrogate Test node gives a resampling test.
								{/if}
							</p>
							{#if datum.redNoiseNote}
								<div class="data-warning" data-testid="periodogram-red-noise-note">
									<p>⚠ {datum.redNoiseNote}</p>
								</div>
							{/if}
							{#if datum.redNoiseNyquistNote}
								<p class="control-note" data-testid="periodogram-red-noise-nyquist-note">
									{datum.redNoiseNyquistNote}
								</p>
							{/if}
						{/if}

						{#if (datum.method === 'Chi-squared' || datum.method === 'Enright') && datum.dataWarnings && datum.dataWarnings.length > 0}
							<div class="data-warning">
								{#each datum.dataWarnings as warning, wi (wi)}
									<p>⚠ {warning}</p>
								{/each}
							</div>
						{/if}

						{#if datum.emptyProblem.kind && !datum.inputProblems.refusal}
							<div class="data-warning" data-testid="periodogram-empty-reason">
								<p>⚠ {datum.emptyProblem.text}</p>
							</div>
						{/if}

						{#if datum.calcError}
							<ErrorBox
								title="The periodogram could not be calculated."
								message={datum.calcError}
								onretry={() => datum.retryCalculation()}
							/>
						{/if}

						{#if datum.visiblePeak}
							<p>
								<strong>Peak period: {datum.visiblePeak.period.toFixed(2)} h</strong>
								<StoreValueButton
									label="Peak period"
									getter={() => datum.visiblePeak?.period}
									{...storedValueNames('periodogram_peak_period', datum.y, {
										fallback: 'data' + i
									})}
									source="Periodogram"
								/>
							</p>
							<p>
								<strong>Peak power: {datum.visiblePeak.power.toFixed(2)}</strong>
								<StoreValueButton
									label="Peak power"
									getter={() => datum.visiblePeak?.power}
									{...storedValueNames('periodogram_peak_power', datum.y, { fallback: 'data' + i })}
									source="Periodogram"
								/>
							</p>
							{#if Number.isFinite(datum.visiblePeak.pvalue)}
								<p title={peakPTitle(datum.method)}>
									<strong
										>Peak p (family-wise): <span class="p-value"
											>{formatP(datum.visiblePeak.pvalue)}</span
										></strong
									>
									{#if !(datum.visiblePeak.pvalue < peakAlpha(datum))}
										<span class="peak-ns">{peakNotSignificant(datum)}</span>
									{/if}
								</p>
							{/if}
							{@render redPeak(datum, datum.visiblePeak)}
							{#if datum.peak && Math.abs(datum.visiblePeak.period - datum.peak.period) > 0.001}
								<div class="data-warning">
									<p>
										⚠ Overall peak at {datum.peak.period.toFixed(2)} h is outside the displayed range
									</p>
								</div>
							{/if}
						{:else if datum.peak}
							<p>
								<strong>Peak period: {datum.peak.period.toFixed(2)} h</strong>
								<StoreValueButton
									label="Peak period"
									getter={() => datum.peak?.period}
									{...storedValueNames('periodogram_peak_period', datum.y, {
										fallback: 'data' + i
									})}
									source="Periodogram"
								/>
							</p>
							<p>
								<strong>Peak power: {datum.peak.power.toFixed(2)}</strong>
								<StoreValueButton
									label="Peak power"
									getter={() => datum.peak?.power}
									{...storedValueNames('periodogram_peak_power', datum.y, { fallback: 'data' + i })}
									source="Periodogram"
								/>
							</p>
							{#if Number.isFinite(datum.peak.pvalue)}
								<p title={peakPTitle(datum.method)}>
									<strong
										>Peak p (family-wise): <span class="p-value">{formatP(datum.peak.pvalue)}</span
										></strong
									>
									{#if !(datum.peak.pvalue < peakAlpha(datum))}
										<span class="peak-ns">{peakNotSignificant(datum)}</span>
									{/if}
								</p>
							{/if}
							{@render redPeak(datum, datum.peak)}
						{/if}

						{#if datum.shortRecordNote}
							<div class="data-warning" data-testid="periodogram-short-record">
								<p>⚠ {datum.shortRecordNote}</p>
							</div>
						{/if}
						{#if datum.rangeEdgeNote}
							<div class="data-warning" data-testid="periodogram-range-edge">
								<p>⚠ {datum.rangeEdgeNote}</p>
							</div>
						{/if}

						<Line lineData={datum.line} which="controls" />
						<Points pointsData={datum.points} which="controls" />
						{#if datum.points.draw && !datum.markersFit}
							<p class="control-note" data-testid="periodogram-markers-hidden">
								Markers are hidden: the trial periods are closer together than a marker is wide.
								Zoom into a narrower period range, or make the markers smaller, to see them.
							</p>
						{/if}
						{#if datum.method === 'Chi-squared'}
							<Line lineData={datum.thresholdline} which="controls" title="Threshold" />
						{:else if datum.method === 'Lomb-Scargle'}
							<Line
								lineData={datum.thresholdline}
								which="controls"
								title={datum.background === 'red' ? 'Red-noise curve' : 'White-noise line'}
							/>
							{#if datum.background === 'red'}
								<Line lineData={datum.backgroundline} which="controls" title="AR(1) background" />
							{/if}
						{/if}

						<div class="div-line"></div>
					</div>
				{/each}
			</div>
		</div>
	{/if}
{/snippet}

{#snippet plot(theData)}
	<!-- Check if any data is calculating -->
	{@const isCalculating = theData.plot.data.some((d) => d.calculating)}
	{@const calculatingData = theData.plot.data.find((d) => d.calculating)}

	<!-- Calculating overlay -->
	{#if isCalculating && calculatingData}
		<div
			style="
				position: absolute;
				inset: 0;
				background: rgba(255, 255, 255, 0.9);
				backdrop-filter: blur(3px);
				display: flex;
				align-items: center;
				justify-content: center;
				flex-direction: column;
				gap: 16px;
				z-index: 10;
			"
		>
			<LoadingSpinner
				message="Calculating periodogram..."
				detail={calculatingData.progress.total > 0
					? `${Math.round((calculatingData.progress.current / calculatingData.progress.total) * 100)}%`
					: ''}
			/>
		</div>
	{/if}

	<svg
		bind:this={svgEl}
		id={'plot' + theData.plot.parentBox.id}
		width={theData.plot.viewWidth}
		height={theData.plot.viewHeight}
		viewBox="0 0 {theData.plot.viewWidth} {theData.plot.viewHeight}"
		style={`background: var(--surface-card); position: absolute;${
			brushable && zoomMode ? ' cursor: crosshair;' : ''
		}`}
		ontooltip={handleTooltip}
		onwheel={brushable ? zoomCtl.handleWheelZoom : null}
	>
		<Axis
			figureStyle={theData.plot.viewStyle}
			height={theData.plot.plotheight}
			width={theData.plot.plotwidth}
			scale={theData.plot.yScale}
			tickFormat={theData.plot.logScale
				? logTickFormat(theData.plot.yScale, theData.plot.yAxis.nticks)
				: null}
			defaultLabel={theData.plot.defaultYLabel}
			position="left"
			plotPadding={theData.plot.padding}
			axisData={theData.plot.yAxis}
			which="plot"
		/>
		<Axis
			figureStyle={theData.plot.viewStyle}
			height={theData.plot.plotheight}
			width={theData.plot.plotwidth}
			scale={scaleLinear()
				.domain([theData.plot.periodlims[0], theData.plot.periodlims[1]])
				.range([0, theData.plot.plotwidth])}
			position="bottom"
			plotPadding={theData.plot.padding}
			axisData={theData.plot.xAxis}
			which="plot"
		/>

		<!-- Shaded bands beneath the spectrum and its threshold line. -->
		<OverlayLayers inner={theData.plot} layer="bands" />

		{#each theData.plot.data as datum, di (di)}
			<Line
				lineData={datum.line}
				x={datum.periodData.x}
				y={theData.plot.drawableY(datum.periodData.y)}
				xscale={scaleLinear()
					.domain([theData.plot.periodlims[0], theData.plot.periodlims[1]])
					.range([0, theData.plot.plotwidth])}
				yscale={theData.plot.yScale}
				yoffset={theData.plot.padding.top}
				xoffset={theData.plot.padding.left}
				tooltip={true}
				dataLabel={displayNameOf(datum.y) || ''}
				dataColour={datum.line.colour}
				xLabel={theData.plot.xAxis.label || 'Period (h)'}
				yLabel={theData.plot.yLabelText}
				siblings={periodogramSiblings}
				which="plot"
			/>
			{#if datum.pointsShown}
				<Points
					pointsData={datum.points}
					x={datum.periodData.x}
					y={theData.plot.drawableY(datum.periodData.y)}
					xscale={scaleLinear()
						.domain([theData.plot.periodlims[0], theData.plot.periodlims[1]])
						.range([0, theData.plot.plotwidth])}
					yscale={theData.plot.yScale}
					yoffset={theData.plot.padding.top}
					xoffset={theData.plot.padding.left}
					tooltip={true}
					dataLabel={displayNameOf(datum.y) || ''}
					dataColour={datum.points.colour}
					xLabel={theData.plot.xAxis.label || 'Period (h)'}
					yLabel={theData.plot.yLabelText}
					siblings={periodogramSiblings}
					which="plot"
				/>
			{/if}
			{#if datum.backgroundCurve}
				<Line
					lineData={datum.backgroundline}
					x={datum.periodData.x}
					y={theData.plot.drawableY(datum.backgroundCurve)}
					xscale={scaleLinear()
						.domain([theData.plot.periodlims[0], theData.plot.periodlims[1]])
						.range([0, theData.plot.plotwidth])}
					yscale={theData.plot.yScale}
					yoffset={theData.plot.padding.top}
					xoffset={theData.plot.padding.left}
					which="plot"
				/>
			{/if}
			{#if datum.significanceCurve}
				<Line
					lineData={datum.thresholdline}
					x={datum.periodData.x}
					y={theData.plot.drawableY(datum.significanceCurve)}
					xscale={scaleLinear()
						.domain([theData.plot.periodlims[0], theData.plot.periodlims[1]])
						.range([0, theData.plot.plotwidth])}
					yscale={theData.plot.yScale}
					yoffset={theData.plot.padding.top}
					xoffset={theData.plot.padding.left}
					which="plot"
				/>
			{/if}
		{/each}

		<!-- Reference lines above the spectrum, beneath the legend. -->
		<OverlayLayers inner={theData.plot} layer="lines" />

		<!-- Why a series has no spectrum (or a doubtful one), on the plot itself: centred when
		     nothing is drawn, at the top of the plot area otherwise. The Data tab has the fix. -->
		{#if theData.plot.plotNoteLines.length > 0}
			{@const fsz = theData.plot.noteFontSize}
			{@const lh = fsz * 1.3}
			{@const n = theData.plot.plotNoteLines.length}
			{@const y0 = theData.plot.allBlocked
				? theData.plot.padding.top + theData.plot.plotheight / 2 - ((n - 1) * lh) / 2
				: theData.plot.padding.top + lh}
			{@const boxW = Math.min(
				theData.plot.plotwidth,
				Math.max(...theData.plot.plotNoteLines.map(theData.plot.noteWidthOf)) + 2 * fsz
			)}
			<!-- A card-coloured backing so gridlines and the spectrum do not run through the words. -->
			<rect
				x={theData.plot.padding.left + (theData.plot.plotwidth - boxW) / 2}
				y={y0 - lh / 2 - fsz * 0.3}
				width={boxW}
				height={n * lh + fsz * 0.6}
				rx={3 * theData.plot.fontScale}
				fill="var(--surface-card)"
				opacity="0.92"
			/>
			<text
				class="plot-refusal"
				x={theData.plot.padding.left + theData.plot.plotwidth / 2}
				y={y0}
				text-anchor="middle"
				dominant-baseline="middle"
				font-size={fsz}
				font-family={theData.plot.noteFontFamily}
				fill="var(--color-text-muted)"
			>
				{#each theData.plot.plotNoteLines as line, li (li)}
					<tspan x={theData.plot.padding.left + theData.plot.plotwidth / 2} dy={li === 0 ? 0 : lh}
						>{line}</tspan
					>
				{/each}
			</text>
		{/if}

		<Legend
			figureStyle={theData.plot.viewStyle}
			legendData={theData.plot.legend}
			items={theData.plot.getLegendItems}
			plotWidth={theData.plot.plotwidth}
			plotHeight={theData.plot.plotheight}
			padding={theData.plot.padding}
			autoPlacement={theData.plot.legendLayout.auto}
			outsidePosition={theData.plot.legendLayout.outsidePosition}
			which="plot"
		/>

		<!-- Brush-zoom overlay (Zoom mode or Shift+drag); box renders above the data. -->
		{#if brushable}
			<g style="transform: translate({theData.plot.padding.left}px, {theData.plot.padding.top}px);">
				<PlotBrush
					{svgEl}
					{zoomMode}
					padding={theData.plot.padding}
					plotwidth={theData.plot.plotwidth}
					plotheight={theData.plot.plotheight}
					onZoom={zoomCtl.applyBrushZoom}
					onReset={zoomCtl.resetZoom}
				/>
			</g>
		{/if}
	</svg>
	<PlotTooltip visible={tooltip.visible} x={tooltip.x} y={tooltip.y} content={tooltip.content} />
{/snippet}

{#if which === 'plot'}
	{@render plot(theData)}
{:else if which === 'controls'}
	{@render controls(theData)}
{/if}

<style>
	.control-note {
		font-size: var(--font-xs);
		color: var(--color-text-muted);
		line-height: 1.4;
		margin: 0 0 var(--space-3) 0;
	}
	/* A p in scientific notation must not break at its exponent's hyphen (9.28e- / 119). */
	.p-value {
		white-space: nowrap;
	}
	.peak-ns {
		display: block;
		font-size: var(--font-xs);
		color: var(--color-text-muted);
	}
</style>
