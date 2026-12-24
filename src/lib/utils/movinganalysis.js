// @ts-nocheck
// movinganalysis.js — pure compute for the MovingAnalysis table process, extracted
// from MovingAnalysis.svelte so the (heavy) windowed loop can run in the compute
// worker. Contains getStatKeys + computeStatsForWindow (verbatim) plus
// computeMovingWindows, which runs the per-y, per-window loop. No DOM/Svelte deps.
import { runPeriodogramCalculation } from './periodogram.js';
import { periodogramPeakIndex, peakFamilywiseP } from './periodogramPeak.js';
import { fitCosineCurves, fitCosinorFixed } from './cosinor.js';
import { computeFFT, fftPeak, regridUniform, FFT_GAP_RULE } from './fft.js';
import { computeAutocorrelation, ACF_WARNINGS } from './correlogram.js';
import { fitRectangularWave } from './rectwave.js';
import { fitDoubleLogistic } from './doublelogistic.js';
import { rectWaveReported, doubleLogisticReported } from './plateauFit.js';
// fitTrendSync, NOT fitTrend: fitTrend is `async` (it awaits an optional
// permutation test) so it always returns a Promise. This loop is synchronous,
// and reading `.parameters` off a Promise gave undefined — every 'trend'
// window silently returned empty stats.
import { fitTrendSync } from './trendfit.js';
import { computeNPCRA } from './npcra.js';
import { wrapToPeriod } from './cosinorAddons.js';
import { applyPhaseReference, nearestPhaseInstant } from './phaseReference.js';
// Descriptive per-window stats (analysis === 'summary'). mean/sampleStd are the
// SAMPLE-denominator family DescribeData uses; quantileType7 is the shared
// house quantile (R/numpy default) so percentile(50) === median everywhere.
import { mean as sampleMean, sampleStd, quantileType7 } from './sampleStats.js';
// House missing-value rule (v72.28): blank strings are missing data, not zeros.
import { isInvalidValue } from './stats.js';
import { samplingStep } from './samplingInterval.js';
import { hasStrayTime, STRAY_TIME_WINDOWS_WARNING } from './strayTime.js';

/**
 * The start of every complete window: xMin + i * stepSize while the window
 * [start, start + windowSize) fits inside the SAMPLED SPAN, which runs from the first
 * sample to one sampling step past the last (each sample stands for the interval it
 * opens). Judging the window on the last sample time instead dropped the last full window:
 * 5 days of 1-min data (last x = 119.983 h) with 24 h windows every 24 h gave 4 windows,
 * not 5, because 96 + 24 > 119.983. A window that would reach past the sampled span is
 * never created, so there are no partial windows. The step is samplingStep (the mean of the
 * gaps near the median, exact for rounded stored times) and a window may end up to 1% of a
 * step past the span (floating point and rounding of the stored times). Starts are
 * xMin + i * stepSize, not a running sum, so they do not accumulate rounding.
 * Mirrored in tools/ancir_runtime.py and tools/ancir_runtime.R (moving_window_starts).
 *
 * With `startAt` (the rolling NPCRA's first day start at or after the first sample, when days
 * start on the clock) the windows are startAt + i * stepSize instead, so each window begins on
 * a day boundary; the same end rule applies.
 *
 * @param {number[]} validX  the valid x values (numbers, any order)
 * @param {number} windowSize
 * @param {number} stepSize
 * @param {number|null} [startAt]
 * @returns {number[]}
 */
export function movingWindowStarts(validX, windowSize, stepSize, startAt = null) {
	return movingWindowPlan(validX, windowSize, stepSize, startAt).starts;
}

/**
 * A GAP TOO LONG TO LIST WINDOW BY WINDOW (C28, 2026-12-25). A window with no data is a blank
 * row, and a gap keeps its blank rows, so the output is evenly spaced across it. But the number
 * of windows is span / step: one year mistyped as 2206 in a day of data made 132,946 windows,
 * all but a few blank, and a time further off had no end. When a single gap between two
 * consecutive times would hold more than this many windows with no data in them, AND more than
 * the record has samples, those windows (and only those) are left out, and the node says so
 * (windowsLeftOutWarning). Every window with a sample in it keeps its row and its start.
 *
 * 50,000 blank rows in one gap is 5.7 years of hourly windows, or 35 days of windows a minute
 * apart; the second condition keeps every row of a gap that is short next to a long record.
 */
export const MOVING_MAX_BLANK_WINDOWS = 50000;

/**
 * movingWindowStarts, with how many windows were left out (MOVING_MAX_BLANK_WINDOWS).
 * Mirrored in tools/ancir_runtime.py and tools/ancir_runtime.R (moving_window_plan).
 * @returns {{starts: number[], leftOut: number}}
 */
export function movingWindowPlan(validX, windowSize, stepSize, startAt = null) {
	if (!(windowSize > 0) || !(stepSize > 0)) return { starts: [], leftOut: 0 };
	let xMin = Infinity;
	let xMax = -Infinity;
	for (const v of validX) {
		const x = Number(v); // Number-ok: callers pass valid (house-rule) values
		if (!Number.isFinite(x)) continue;
		if (x < xMin) xMin = x;
		if (x > xMax) xMax = x;
	}
	if (!Number.isFinite(xMin)) return { starts: [], leftOut: 0 };
	const dt = samplingStep(validX);
	const step = dt > 0 ? dt : 0;
	const spanEnd = xMax + step;
	// Half a step of slack: stored times are usually rounded (1-min data written to 3 dp is off
	// by up to 3% of a step), and a window that ends within half a step of the span holds every
	// sample a full window does. 1% of a step dropped the last full window of rounded data.
	const tol = 0.5 * step + 1e-9 * Math.max(1, Math.abs(spanEnd));
	const starts = [];
	let leftOut = 0;
	const first = Number.isFinite(startAt) ? startAt : xMin;
	// A first start so far out that adding a step does not move it has no windows to tell apart.
	if (!(Math.abs(first) / stepSize < Number.MAX_SAFE_INTEGER)) return { starts, leftOut };
	const gaps = longGaps(validX, windowSize, stepSize, xMax - xMin);
	let g = 0;
	for (let i = 0; ; i++) {
		const s = first + i * stepSize;
		if (s + windowSize > spanEnd + tol) break;
		while (g < gaps.length && s + windowSize > gaps[g][1]) g++;
		if (g < gaps.length && s > gaps[g][0]) {
			// No sample in this window [s, s + windowSize), nor in the next ones until a window
			// reaches past the gap's end: go to the first that does.
			const end = gaps[g][1];
			const holdsNone = (k) => first + k * stepSize + windowSize <= end;
			let next = Math.floor((end - windowSize - first) / stepSize);
			// Past 2^53 whole numbers run out, and so do the windows that can be told apart.
			if (!(next < Number.MAX_SAFE_INTEGER)) {
				leftOut = Number.MAX_SAFE_INTEGER;
				break;
			}
			while (next > i && !holdsNone(next - 1)) next--;
			while (holdsNone(next)) next++;
			leftOut += next - i;
			i = next - 1;
			continue;
		}
		starts.push(s);
	}
	return { starts, leftOut };
}

/** The gaps [last time before, first time after] too long to list (MOVING_MAX_BLANK_WINDOWS). */
function longGaps(validX, windowSize, stepSize, span) {
	const limit = Math.max(MOVING_MAX_BLANK_WINDOWS, validX.length);
	if (!((span - windowSize) / stepSize > limit)) return [];
	const xs = Float64Array.from(validX, Number).filter(Number.isFinite).sort();
	const gaps = [];
	for (let i = 1; i < xs.length; i++) {
		if ((xs[i] - xs[i - 1] - windowSize) / stepSize > limit) gaps.push([xs[i - 1], xs[i]]);
	}
	return gaps;
}

/**
 * What the node says about times far from the rest: the windows left out, else (every blank
 * window kept its row) that most windows hold no data. [] for an ordinary record.
 * @param {number[]} validX
 * @param {number} leftOut  from movingWindowPlan
 * @returns {string[]}
 */
export function strayWindowWarnings(validX, leftOut) {
	if (leftOut > 0) return [windowsLeftOutWarning(leftOut)];
	return hasStrayTime(validX) ? [STRAY_TIME_WINDOWS_WARNING] : [];
}

const windowsLeftOutWarning = (leftOut) =>
	`One or more times are far from the rest, so ${leftOut} windows that hold no data, in the empty stretch between them, were left out of the output. Check the time column for a mistyped value.`;

/**
 * Where the windows start (the node's `windowStart`). 'first' (what every session saved before
 * the option computed): at the first sample, so two nodes whose x columns start at different
 * times have windows at different times. 'aligned': on the grid origin + k * stepSize, at the
 * first grid point at or after the first sample (half a sampling step of slack for rounded
 * times), where the origin is x = 0 for a number x and local midnight on the x column's clock
 * for a time x. Every node with the same step and origin then has its windows at the same
 * times, whichever sample its record starts with (study 36, 2026-12-03: a heart-rate record
 * starting later than the others had its 15-day windows at different dates with nothing
 * said). Within one node every y shares the x, so its windows are always common.
 */
export const WINDOW_START_FIRST = 'first';
export const WINDOW_START_ALIGNED = 'aligned';

/**
 * The first window start on the aligned grid (see WINDOW_START_ALIGNED). Mirrored in
 * tools/ancir_runtime.py and .R (aligned_first_start).
 * @param {number} xMin the first valid x
 * @param {number} origin the grid origin, in the units of x
 * @param {number} stepSize
 * @param {number} [dt] the sampling step (NaN when unknown)
 * @returns {number}
 */
export function alignedFirstStart(xMin, origin, stepSize, dt = NaN) {
	const slack = dt > 0 ? 0.5 * dt : 0;
	return origin + Math.ceil((xMin - origin - slack) / stepSize - 1e-9) * stepSize;
}

export function getStatKeys(args) {
	if (args.analysis === 'periodogram') {
		// peak_pvalue: the peak's family-wise p (peakFamilywiseP), so a window whose best period
		// does not cross the chi-squared threshold reads as not significant (SPEC-9); for
		// Lomb-Scargle (the default) Baluev's (2008) false-alarm probability over the period
		// range. Enright has no analytic p, so no port.
		return (args.pgMethod ?? 'Lomb-Scargle') !== 'Enright'
			? ['peak_period', 'peak_power', 'peak_pvalue']
			: ['peak_period', 'peak_power'];
	}
	// Windowed descriptive statistics: rolling mean, SD and percentile. Fixed
	// key names on purpose — a key derived from the percentile value (p30, p50…)
	// would rename the output column on every parameter tweak and orphan
	// downstream wiring (the reuse-on-replace rule matches by stat suffix).
	if (args.analysis === 'summary') {
		return ['mean', 'sd', 'percentile'];
	}
	// Nonparametric circadian rhythm analysis per window: interdaily stability,
	// intradaily variability, relative amplitude and the L5/M10 windows. Rolling
	// IS/IV is the standard way to watch rhythm fragmentation develop over time.
	if (args.analysis === 'npcra') {
		return ['IS', 'IV', 'RA', 'L5', 'M10', 'M10onset'];
	}
	if (args.analysis === 'cosinor') {
		if (args.useFixedPeriod) {
			// rel_amplitude = amplitude / MESOR. Reported separately because the raw
			// amplitude confounds "the rhythm got weaker" with "the whole signal got
			// smaller"; the ratio is what stays comparable across animals and windows.
			const keys = ['mesor'];
			const H = Math.max(1, args.nHarmonics ?? 1);
			for (let h = 1; h <= H; h++) {
				keys.push(`H${h}_amplitude`, `H${h}_acrophase`);
			}
			// `rmse` is sqrt(SS/(n - p)), the residual SE (FIT-15); `rmse_n` is sqrt(SS/n), the
			// RMSE every other analysis here reports.
			keys.push('rel_amplitude', 'r2', 'rmse', 'rmse_n', 'pvalue');
			return keys;
		}
		const keys = [];
		const N = Math.max(1, args.Ncurves ?? 1);
		for (let c = 1; c <= N; c++) {
			// `C<c>_phase` is the model's φ (radians, at t = 0); `C<c>_acrophase` is the
			// time of the window's peak, folded onto a 24 h day (see ROLLING PHASES below).
			keys.push(`C${c}_period`, `C${c}_amplitude`, `C${c}_phase`, `C${c}_acrophase`);
		}
		keys.push('r2', 'rmse');
		return keys;
	}
	if (args.analysis === 'fft') {
		return ['peak_period', 'peak_frequency', 'peak_magnitude'];
	}
	if (args.analysis === 'correlogram') {
		// rhythmicity_index: Dowse's RI (correlogram.js rhythmicityIndex).
		return ['peak_lag', 'peak_correlation', 'rhythmicity_index'];
	}
	if (args.analysis === 'rectfit') {
		return ['mesor', 'amplitude', 'period', 'acrophase', 'duty_cycle', 'kappa', 'r2', 'rmse'];
	}
	if (args.analysis === 'doublelogistic') {
		const keys = ['mesor', 'amplitude', 'onset', 'offset', 'k1', 'k2'];
		if (args.dlPeriodic) keys.push('period');
		keys.push('r2', 'rmse');
		return keys;
	}
	if (args.analysis === 'trend') {
		const model = args.trendModel ?? 'linear';
		if (model === 'linear') return ['slope', 'intercept', 'r2', 'rmse'];
		// y = a*exp(b*x)  or  y = a + b*log(x)
		if (model === 'exponential' || model === 'logarithmic') return ['a', 'b', 'r2', 'rmse'];
		if (model === 'polynomial') {
			const deg = Math.max(0, Math.floor(args.trendPolyDegree ?? 2));
			const keys = [];
			for (let i = 0; i <= deg; i++) keys.push(`c${i}`);
			keys.push('r2', 'rmse');
			return keys;
		}
	}
	return [];
}

// ROLLING PHASES (review FIT-9). Every phase a window reports is put on ONE frame shared by
// all windows, so a stable rhythm reads the same number in every window and agrees with the
// whole-record node:
//
//   - the instant is read where the window's data are: an onset or peak inside (or nearest
//     the centre of) the window, never extrapolated across the record with that window's
//     slightly-wrong fitted period (a free cosinor's φ at t = 0 drifted 3 h over 480 h);
//   - it is expressed in hours after the record's hour 0 (the first sample of a time x; x = 0
//     of a numeric x, as the fit nodes use; NPCRA counts from the first sample, as the
//     NonparametricRA node does) and folded onto a FIXED period: the fixed period when the
//     fit uses one (per harmonic: period / k), the NPCRA period for NPCRA, else 24 h;
//   - the node's phase reference then applies (clock time of day adds the origin's clock hour).
//
// `phase` = { recordStart, ref, windowOffsetHours? } where recordStart is the smallest valid x
// (for a series of bin centres, the start of its first bin: `binLead` before it),
// ref the resolved phase reference ({clock, offsetHours}) and windowOffsetHours, when given,
// each window's own clock offset (a record crossing a daylight-saving change in a column
// with a real zone; tableProcesses/phaseReferenceSupport.js windowClockOffsets). Absent
// `phase` = since first sample.
const FREE_PHASE_FOLD_HOURS = 24;

function computeStatsForWindow(tt, yy, args, phase = null, centre = NaN) {
	const ref = phase?.ref ?? null;
	const recordStart = phase?.recordStart ?? 0;
	const stats = {};
	const keys = getStatKeys(args);
	for (const k of keys) stats[k] = NaN;
	if (tt.length < 3) return stats;

	if (args.analysis === 'summary') {
		// yy is already validity-filtered by computeMovingWindows (isInvalidValue),
		// so these run on clean numbers. SD is the SAMPLE deviation (n-1), matching
		// DescribeData; percentile is the shared type-7 quantile, so 50 === median.
		const pct = Number(args.summaryPercentile ?? 50);
		stats.mean = sampleMean(yy);
		stats.sd = sampleStd(yy);
		stats.percentile = quantileType7(yy, (Number.isFinite(pct) ? pct : 50) / 100);
		return stats;
	}

	if (args.analysis === 'periodogram') {
		const res = runPeriodogramCalculation({
			method: args.pgMethod ?? 'Lomb-Scargle',
			xData: tt,
			yData: yy,
			periodMin: args.periodMin,
			periodMax: args.periodMax,
			periodSteps: args.periodStep,
			binSize: args.pgBinSize ?? 0.25,
			chiSquaredAlpha: args.pgAlpha ?? 0.05
		});
		if (!res.y || res.y.length === 0) return stats;
		// The largest Qp - threshold for Chi-squared, the largest power otherwise (SPEC-9). No
		// positive power anywhere (flat or all-zero data) is no rhythm: NaN, not the first
		// trial period (ROB-13; MovingAnalysis used to report 18 h on off-wrist windows).
		const bestIdx = periodogramPeakIndex(res);
		if (bestIdx < 0) return stats;
		stats.peak_period = res.x[bestIdx];
		stats.peak_power = res.y[bestIdx];
		if ('peak_pvalue' in stats) stats.peak_pvalue = peakFamilywiseP(res, bestIdx);
		return stats;
	}

	if (args.analysis === 'npcra') {
		// computeNPCRA resamples onto its own epoch grid internally, so it only
		// needs the window's raw (t, y). A 7-day window at 5-minute resolution is
		// ~2000 samples, which it bins down before doing any work.
		// Days in the window start on the record's day boundaries (phase.dayOrigin, null = the
		// window's first sample), and the valid-day rule applies inside each window: a window
		// with too few valid days is blank (`__refused`, tallied by computeMovingWindows).
		const r = computeNPCRA(tt, yy, {
			epochHours: args.npcraEpochHours ?? 1,
			period: args.npcraPeriod ?? 24,
			mWindow: args.npcraMWindow ?? 10,
			lWindow: args.npcraLWindow ?? 5,
			fullDays: args.npcraFullDays === true,
			dayOrigin: phase?.dayOrigin ?? null,
			binLead: phase?.binLead ?? 0,
			minValidHours: Number(args.npcraMinValidHours) || 0,
			minValidDays: Number(args.npcraMinValidDays) || 0
		});
		if (!r) return stats;
		if (r.refused) {
			stats.__refused = true;
			return stats;
		}
		stats.IS = r.IS;
		stats.IV = r.IV;
		stats.RA = r.RA;
		stats.L5 = r.L5;
		stats.M10 = r.M10;
		// computeNPCRA measures the onset from the WINDOW's first sample (r.phaseOrigin: r.t0, or
		// a day start), which moved with every window start (a stable 08:00 onset read
		// [8, 20, 8, 2, 8]). Re-origin on the record start and fold onto the NPCRA period.
		const P = args.npcraPeriod ?? 24;
		stats.M10onset = applyPhaseReference(
			wrapToPeriod(r.M10onset + r.phaseOrigin - recordStart, P),
			ref,
			P
		);
		return stats;
	}

	if (args.analysis === 'cosinor') {
		if (args.useFixedPeriod) {
			const r = fitCosinorFixed(
				tt,
				yy,
				args.fixedPeriod ?? 24,
				Math.max(1, args.nHarmonics ?? 1),
				args.alpha ?? 0.05
			);
			if (!r) return stats;
			stats.mesor = r.M;
			const periodUsed = args.fixedPeriod ?? 24;
			for (let h = 0; h < r.harmonics.length; h++) {
				const k = h + 1;
				stats[`H${k}_amplitude`] = r.harmonics[h].amplitude;
				// fitCosinorFixed reports acrophase_hrs as the time of peak, the
				// convention the Cosinor node uses. (It once returned the classical
				// wrap(−t_peak) and this path forgot to negate it, reporting a rhythm
				// peaking at 08:00 as 16:00; caught by the
				// util-movingwindows-cosinor-relamp parity fixture.)
				// Already on the record frame (the fit runs in the record's hours) and folded
				// onto the fixed period / k; the phase reference applies on top.
				stats[`H${k}_acrophase`] = applyPhaseReference(
					wrapToPeriod(r.harmonics[h].acrophase_hrs, periodUsed / k),
					ref,
					periodUsed / k
				);
			}
			// Guard the ratio: a MESOR at or near zero (a mean-centred or
			// zero-baseline signal) makes amplitude/MESOR meaningless or infinite.
			const mesor = r.M;
			const amp1 = r.harmonics[0]?.amplitude;
			stats.rel_amplitude =
				Number.isFinite(mesor) && Math.abs(mesor) > 1e-12 && Number.isFinite(amp1)
					? amp1 / mesor
					: NaN;
			stats.r2 = r.R2;
			stats.rmse = r.RMSE;
			stats.rmse_n = r.RMSE_n;
			stats.pvalue = r.pF;
			return stats;
		}
		const N = Math.max(1, args.Ncurves ?? 1);
		// No explicit period range: each window's free fit is bounded by what the
		// window can resolve (Nyquist period to the window span; see
		// resolvePeriodRange in cosinor.js).
		const r = fitCosineCurves(tt, yy, N);
		if (!r || !r.parameters?.cosines?.length) return stats;
		for (let c = 0; c < r.parameters.cosines.length; c++) {
			const cos = r.parameters.cosines[c];
			const period = cos.frequency ? (2 * Math.PI) / cos.frequency : NaN;
			stats[`C${c + 1}_period`] = period;
			stats[`C${c + 1}_amplitude`] = cos.amplitude;
			stats[`C${c + 1}_phase`] = cos.phase;
			// The peak nearest the window centre (A·cos(ωt + φ) peaks at t = −φ/ω), folded
			// onto 24 h: a free period has no fixed fold of its own.
			const peak = period > 0 ? wrapToPeriod(-cos.phase / cos.frequency, period) : NaN;
			stats[`C${c + 1}_acrophase`] = applyPhaseReference(
				wrapToPeriod(nearestPhaseInstant(peak, period, centre), FREE_PHASE_FOLD_HOURS),
				ref,
				FREE_PHASE_FOLD_HOURS
			);
		}
		stats.r2 = r.rSquared;
		stats.rmse = r.rmse;
		return stats;
	}

	if (args.analysis === 'fft') {
		const freqStep = args.fftFreqStep > 0 ? args.fftFreqStep : null;
		// computeFFT puts the window on its own grid and refuses one with a long gap (a NaN
		// row for that window, never a spectrum joined across the gap); fftPeak refines the
		// peak between bins.
		const r = computeFFT(tt, yy, freqStep);
		if (!r.frequencies.length) return stats;
		const pk = fftPeak(r);
		// null for flat data (no rhythm, ROB-13): leave the stats NaN.
		if (!pk) return stats;
		stats.peak_frequency = pk.frequency;
		stats.peak_period = pk.frequency !== 0 ? pk.period : NaN;
		stats.peak_magnitude = pk.magnitude;
		return stats;
	}

	if (args.analysis === 'correlogram') {
		const minLag = args.corrMinLag > 0 ? args.corrMinLag : 0;
		const maxLag = args.corrMaxLag > 0 ? args.corrMaxLag : null;
		const r = computeAutocorrelation(tt, yy, null, maxLag, minLag, {
			normalization: args.corrBiased ? 'biased' : 'pairs'
		});
		// What computeAutocorrelation says about this window's times (ACF_WARNINGS), tallied by
		// computeMovingWindows for the node's warnings.
		if (r.warnings?.includes(ACF_WARNINGS.lagsLimited)) stats.__lagsLimited = true;
		if (r.warnings?.includes(ACF_WARNINGS.sorted)) stats.__rowsSorted = true;
		if (!r.lags?.length) return stats;
		// Dowse's RI, whether or not the first peak clears the band (NaN without a third lobe).
		stats.rhythmicity_index = r.rhythmicityIndex;
		// Dominant period, not lag 0 and not the largest |r|, and only a genuine peak above the
		// family-wise white-noise band (findAutocorrelationPeak, run by computeAutocorrelation): a window
		// with no rhythm leaves the stats blank.
		if (!Number.isFinite(r.peakLag)) return stats;
		stats.peak_lag = r.peakLag;
		stats.peak_correlation = r.peakCorrelation;
		return stats;
	}

	if (args.analysis === 'rectfit') {
		const opts = {
			fixOmega: !!args.useFixedPeriod,
			fixedOmega: args.useFixedPeriod ? (2 * Math.PI) / (args.fixedPeriod ?? 24) : null,
			fixKappa: !!args.rwFixKappa,
			fixedKappa: args.rwFixedKappa ?? 5,
			fixDutyCycle: !!args.rwFixDutyCycle,
			fixedDutyCycle: args.rwFixedDutyCycle ?? 0.5
		};
		const r = fitRectangularWave(tt, yy, opts);
		if (!r) return stats;
		// The fitted curve's midline and half peak-to-trough range, not the plateau parameters
		// M and A, which are unbounded when a window's data are smooth (plateauFit.js). The
		// same numbers for a window whose curve reaches its plateaus.
		const rw = rectWaveReported(r);
		stats.mesor = rw.midline;
		stats.amplitude = rw.amplitude;
		stats.period = r.period;
		// Fixed period: rectwave's acrophase is already folded onto it on the record frame.
		// Free period: read the peak nearest the window centre and fold onto 24 h.
		const rwFold = args.useFixedPeriod ? (args.fixedPeriod ?? 24) : FREE_PHASE_FOLD_HOURS;
		const rwPeak = args.useFixedPeriod
			? r.acrophase
			: wrapToPeriod(nearestPhaseInstant(r.acrophase, r.period, centre), rwFold);
		stats.acrophase = applyPhaseReference(rwPeak, ref, rwFold);
		stats.duty_cycle = r.parameters.dutyCycle;
		stats.kappa = r.parameters.kappa;
		stats.r2 = r.rSquared;
		stats.rmse = r.rmse;
		return stats;
	}

	if (args.analysis === 'doublelogistic') {
		const periodic = !!args.dlPeriodic;
		const opts = {
			periodic,
			fixK1: !!args.dlFixK1,
			fixedK1: args.dlFixedK1 ?? 0.5,
			fixK2: !!args.dlFixK2,
			fixedK2: args.dlFixedK2 ?? 0.5,
			fixPeriod: periodic && !!args.useFixedPeriod,
			fixedPeriod: args.fixedPeriod ?? 24
		};
		const r = fitDoubleLogistic(tt, yy, opts);
		if (!r) return stats;
		// The fitted curve's lowest level and peak-to-trough height, not the plateau parameters
		// M and A (plateauFit.js); the same numbers for a window that reaches its plateaus.
		const dl = doubleLogisticReported(r);
		stats.mesor = dl.baseline;
		stats.amplitude = dl.height;
		// t1 / t2 are absolute record hours (an onset at 07:50 on day 3 read 55.8). Fold
		// onto the fixed period when the periodic fit has one, else onto 24 h; a free
		// periodic fit first moves each to the instance nearest the window centre.
		const T = r.parameters.T;
		const dlFold =
			periodic && args.useFixedPeriod ? (args.fixedPeriod ?? 24) : FREE_PHASE_FOLD_HOURS;
		const dlPhase = (tx) =>
			applyPhaseReference(
				wrapToPeriod(periodic && T > 0 ? nearestPhaseInstant(tx, T, centre) : tx, dlFold),
				ref,
				dlFold
			);
		stats.onset = dlPhase(r.parameters.t1);
		stats.offset = dlPhase(r.parameters.t2);
		stats.k1 = r.parameters.k1;
		stats.k2 = r.parameters.k2;
		if (periodic) stats.period = r.parameters.T;
		stats.r2 = r.rSquared;
		stats.rmse = r.rmse;
		return stats;
	}

	if (args.analysis === 'trend') {
		const model = args.trendModel ?? 'linear';
		const polyDegree = Math.max(0, Math.floor(args.trendPolyDegree ?? 2));

		// fitTrendSync's logarithmic branch takes log(x) and exponential branch
		// takes log(y); guard the windows where those would be NaN/-Infinity
		// so a single bad sample doesn't corrupt the whole fit.
		if (model === 'logarithmic' && tt.some((v) => !(v > 0))) return stats;
		if (model === 'exponential' && yy.some((v) => !(v > 0))) return stats;
		if (model === 'polynomial' && tt.length <= polyDegree) return stats;

		let r;
		try {
			r = fitTrendSync(tt, yy, model, polyDegree);
		} catch {
			return stats;
		}
		if (!r || !r.parameters) return stats;

		if (model === 'linear') {
			stats.slope = r.parameters.slope;
			stats.intercept = r.parameters.intercept;
		} else if (model === 'exponential' || model === 'logarithmic') {
			stats.a = r.parameters.a;
			stats.b = r.parameters.b;
		} else if (model === 'polynomial') {
			const coeffs = r.parameters.coeffs ?? [];
			for (let i = 0; i < coeffs.length; i++) stats[`c${i}`] = coeffs[i];
		}
		stats.r2 = r.rSquared;
		stats.rmse = r.rmse;
		return stats;
	}
	return stats;
}

/** The index of the first of the ascending `sorted` at or after `x` (its length when none is). */
function firstAtOrAfter(sorted, x) {
	let lo = 0;
	let hi = sorted.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (sorted[mid] < x) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

// Run the windowed analysis for every y-series. `ys` is an array of yData arrays
// (parallel to the table process's yIN order); returns an array of per-stat
// objects (each { statKey: number[] over windows }), parallel to `ys`. Mirrors
// the original in-component loop exactly so behaviour is unchanged.
//
// SKIP ACCOUNTING (`__skips`): a skipped window leaves NaN in every stat array,
// which renders as a blank cell — indistinguishable, to the user, from "the fit
// failed" or "the app is broken". So each per-y result also carries a `__skips`
// tally under a reserved key ({ total, fewPoints, logDomain, expDomain,
// polyDegree, fftGap }) that the MovingAnalysis node turns into a warning sentence.
// Every consumer of this result iterates `statKeys` explicitly (output-column
// writes, pre-processes, previews, the parity adapter), so the extra key is
// invisible to them and the NUMERIC outputs are bit-identical to before —
// the same windows are skipped, for the same reasons, in the same places
// (the guards below mirror computeStatsForWindow's own trend guards, which
// stay in place as the last line of defence for direct callers).
export function computeMovingWindows({ tAll, ys, starts, windowSize, statKeys, args, phase }) {
	// House rule (isInvalidValue, fixed in v72.28): a blank/whitespace string is
	// MISSING data, not zero. The old local `v == null || isNaN(v)` let '' through
	// (isNaN('') is false → Number('') fabricated a 0 into every window's fit).
	const isInvalid = isInvalidValue;
	const trendModel = args.analysis === 'trend' ? (args.trendModel ?? 'linear') : null;
	const trendPolyDegree = Math.max(0, Math.floor(args.trendPolyDegree ?? 2));
	// A window is judged complete on the SERIES' own record, not only on its x: the windows come
	// from the x (movingWindowStarts), so a series with blank cells before its first value or
	// after its last (a shorter record in a longer table) had windows half on data and half on
	// nothing, computed from the part it had, which it did not have when the table stopped with
	// it (guard.blank-ends, 2026-12-03: a 48 h window holding 34 h of data). The same slack as
	// movingWindowStarts: the record ends one sampling step after its last value, with half a
	// step of tolerance for rounded times. Gaps INSIDE a series' record are kept, as before.
	const validT = [];
	for (const v of tAll) if (!isInvalid(v)) validT.push(Number(v)); // Number-ok: valid
	const dt = samplingStep(validT);
	const step = dt > 0 ? dt : 0;
	const out = [];
	for (const yData of ys) {
		let yFirst = Infinity;
		let yLast = -Infinity;
		const usable = [];
		for (let i = 0; i < tAll.length; i++) {
			if (isInvalid(tAll[i]) || isInvalid(yData[i])) continue;
			const tn = Number(tAll[i]); // Number-ok: valid
			usable.push(tn);
			if (tn < yFirst) yFirst = tn;
			if (tn > yLast) yLast = tn;
		}
		// This series' usable times in order, to count a window's samples without reading every
		// row: most windows of a long gap hold none.
		const sorted = Float64Array.from(usable).sort();
		const recordEnd = yLast + step;
		const tol = 0.5 * step + 1e-9 * Math.max(1, Math.abs(recordEnd));
		const perStat = {};
		for (const k of statKeys) perStat[k] = new Array(starts.length).fill(NaN);
		const skips = {
			total: starts.length,
			fewPoints: 0,
			logDomain: 0,
			expDomain: 0,
			polyDegree: 0,
			fftGap: 0,
			fewValidDays: 0
		};
		for (let w = 0; w < starts.length; w++) {
			const wStart = starts[w];
			const wEnd = wStart + windowSize;
			// Outside this series' record: not one of its windows (blank, not a skip).
			if (wStart < yFirst - tol || wEnd > recordEnd + tol) {
				skips.total--;
				continue;
			}
			if (firstAtOrAfter(sorted, wEnd) - firstAtOrAfter(sorted, wStart) < 3) {
				skips.fewPoints++;
				continue;
			}
			const tt = [];
			const yy = [];
			for (let i = 0; i < tAll.length; i++) {
				const ti = tAll[i];
				const yi = yData[i];
				if (isInvalid(ti) || isInvalid(yi)) continue;
				// Coerce once here: valid values may still be numeric STRINGS ('1.5'
				// from a paste), and the window maths must see numbers, not strings.
				const tn = Number(ti);
				if (tn >= wStart && tn < wEnd) {
					tt.push(tn);
					yy.push(Number(yi));
				}
			}
			// Classify the trend-domain skips BEFORE the compute call so they can
			// be reported; the identical guards inside computeStatsForWindow then
			// never fire on this path, so the numeric outputs are unchanged.
			if (trendModel === 'logarithmic' && tt.some((v) => !(v > 0))) {
				skips.logDomain++;
				continue;
			}
			if (trendModel === 'exponential' && yy.some((v) => !(v > 0))) {
				skips.expDomain++;
				continue;
			}
			if (trendModel === 'polynomial' && tt.length <= trendPolyDegree) {
				skips.polyDegree++;
				continue;
			}
			// The FFT needs the window on a regular grid; a window with a long gap is
			// refused (SPEC-2) and reported, not transformed with its gap closed up.
			if (args.analysis === 'fft' && !regridUniform(tt, yy).ok) {
				skips.fftGap++;
				continue;
			}
			// Clock time across a daylight-saving change: this window's own offset (decision 6).
			const own = phase?.windowOffsetHours?.[w];
			const wPhase = Number.isFinite(own)
				? { ...phase, ref: { ...phase.ref, offsetHours: own } }
				: phase;
			const s = computeStatsForWindow(tt, yy, args, wPhase, wStart + windowSize / 2);
			if (s.__refused) skips.fewValidDays++;
			// Not skips: the window has a result, and the node says what was done to its times.
			// Present only when it happened, so a tally without them is unchanged.
			if (s.__lagsLimited) skips.lagsLimited = (skips.lagsLimited ?? 0) + 1;
			if (s.__rowsSorted) skips.rowsSorted = (skips.rowsSorted ?? 0) + 1;
			for (const k of statKeys) {
				if (Number.isFinite(s[k])) perStat[k][w] = s[k];
			}
		}
		perStat.__skips = skips;
		out.push(perStat);
	}
	return out;
}

// SPLITTING THE WINDOWS ACROSS WORKERS
//
// computeMovingWindows treats every series and every window on its own: a window's
// statistics depend on the whole x, that series' whole y, the window's start and (in clock
// time) its own offset, and on nothing computed for another window. So the work can be cut
// into pieces of (one series, a run of consecutive windows), each computed by
// computeMovingWindows itself with `ys: [thatSeries]` and that slice of `starts`, and put
// back together by position: the stat arrays end to end, the skip tallies added (they are
// counts). movingWindowPieces says how to cut, movingPieceParams builds one piece's
// arguments, and mergeMovingPieces rebuilds one series' result. The MovingAnalysis node
// sends the pieces to the worker pool; movinganalysis.split.test.js holds the equality with
// the single call for every way of cutting.

/**
 * The pieces to cut `nSeries` x `nWindows` into for about `targetPieces` pieces: every
 * series gets the same runs of windows, of equal length but for the last. In series order,
 * then window order.
 * @param {number} nSeries
 * @param {number} nWindows
 * @param {number} targetPieces
 * @returns {Array<{series: number, from: number, to: number}>}
 */
export function movingWindowPieces(nSeries, nWindows, targetPieces) {
	const pieces = [];
	if (!(nSeries > 0) || !(nWindows > 0)) return pieces;
	const target = Math.max(1, Math.floor(Number(targetPieces)) || 1);
	const run = Math.min(nWindows, Math.max(1, Math.ceil((nSeries * nWindows) / target)));
	for (let s = 0; s < nSeries; s++) {
		for (let from = 0; from < nWindows; from += run) {
			pieces.push({ series: s, from, to: Math.min(nWindows, from + run) });
		}
	}
	return pieces;
}

/**
 * computeMovingWindows' arguments for one piece: that series alone, and that run of windows
 * with their own clock offsets.
 * @param {object} params  the whole run's computeMovingWindows arguments
 * @param {{series: number, from: number, to: number}} piece
 */
export function movingPieceParams(params, { series, from, to }) {
	const offsets = params.phase?.windowOffsetHours;
	return {
		...params,
		ys: [params.ys[series]],
		starts: params.starts.slice(from, to),
		phase: Array.isArray(offsets)
			? { ...params.phase, windowOffsetHours: offsets.slice(from, to) }
			: params.phase
	};
}

/**
 * One series' result from its pieces' results, in window order: what computeMovingWindows
 * returns for that series over all the windows.
 * @param {string[]} statKeys
 * @param {object[]} parts  each piece's per-series result (computeMovingWindows(...)[0])
 */
export function mergeMovingPieces(statKeys, parts) {
	const perStat = {};
	for (const k of statKeys) {
		const all = [];
		for (const part of parts) for (const v of part[k]) all.push(v);
		perStat[k] = all;
	}
	const skips = {};
	for (const part of parts) {
		for (const [name, count] of Object.entries(part.__skips)) {
			skips[name] = (skips[name] ?? 0) + count;
		}
	}
	perStat.__skips = skips;
	return perStat;
}

/**
 * Turn one per-y `__skips` tally into user-facing warning sentences. Follows
 * the fitDomain message rule: each states the requirement, what the data
 * actually contains, and a remedy. Returns [] when nothing was skipped.
 *
 * @param {?{total:number, fewPoints:number, logDomain:number, expDomain:number, polyDegree:number}} skips
 * @param {string} seriesLabel the y column's name, for multi-series nodes
 * @param {{polyDegree?:number, npcraMinValidHours?:number, npcraMinValidDays?:number}} [opts]
 */
export function windowSkipMessages(skips, seriesLabel = '', opts = {}) {
	if (!skips) return [];
	const total = skips.total ?? 0;
	const forSeries = seriesLabel ? ` for ${seriesLabel}` : '';
	const ofTotal = (n) => `${n} of ${total} window${total === 1 ? '' : 's'}${forSeries}`;
	const wasWere = (n) => (n === 1 ? 'was' : 'were');
	const out = [];
	if (skips.logDomain > 0) {
		out.push(
			`${ofTotal(skips.logDomain)} ${wasWere(skips.logDomain)} skipped: the logarithmic model fits ` +
				`y = a + b·ln(x), so every x value in a window must be greater than 0, and these windows ` +
				`contain an x that is 0 or negative. Skipped windows are blank in the output columns. ` +
				`Shift x so every value is positive, or choose the linear or polynomial model, which have no such restriction.`
		);
	}
	if (skips.expDomain > 0) {
		out.push(
			`${ofTotal(skips.expDomain)} ${wasWere(skips.expDomain)} skipped: the exponential model fits ` +
				`y = a·e^(bx) by log-transforming y, so every y value in a window must be greater than 0, ` +
				`and these windows contain a y that is 0 or negative. Skipped windows are blank in the output columns. ` +
				`Add a constant offset to y so every value is positive, filter out the non-positive rows, or choose the linear or polynomial model.`
		);
	}
	if (skips.polyDegree > 0) {
		const deg = Math.max(0, Math.floor(opts.polyDegree ?? 2));
		out.push(
			`${ofTotal(skips.polyDegree)} ${wasWere(skips.polyDegree)} skipped: a degree-${deg} polynomial ` +
				`needs more than ${deg} points per window to be determined, and these windows have too few. ` +
				`Skipped windows are blank in the output columns. Lower the degree, widen the window, or supply denser data.`
		);
	}
	if (skips.fftGap > 0) {
		out.push(
			`${ofTotal(skips.fftGap)} ${wasWere(skips.fftGap)} skipped: the FFT needs evenly spaced samples, ` +
				`and these windows have a run of more than ${FFT_GAP_RULE.maxGapSamples} missing samples or more ` +
				`than ${FFT_GAP_RULE.maxMissingFraction * 100}% missing, which the FFT will not interpolate. ` +
				`Skipped windows are blank in the output columns. Use the periodogram (Lomb-Scargle handles gaps), or bin the data to a coarser interval.`
		);
	}
	if (skips.fewValidDays > 0) {
		const h = Number(opts.npcraMinValidHours) || 0;
		const d = Math.floor(Number(opts.npcraMinValidDays) || 0);
		const rule =
			d > 0
				? `fewer than ${d} ${d === 1 ? 'day' : 'days'}${h > 0 ? ` with at least ${+h.toFixed(2)} h of data` : ''}`
				: `no day with at least ${+h.toFixed(2)} h of data`;
		out.push(
			`${ofTotal(skips.fewValidDays)} ${wasWere(skips.fewValidDays)} left blank: ${rule} (the valid-day rule). ` +
				`Lower "Blank windows below this many valid days" or "Min valid hours per day", or widen the window.`
		);
	}
	// The correlogram's own warnings (utils/correlogram.js ACF_WARNINGS), per window.
	if (skips.lagsLimited > 0) {
		out.push(`${ofTotal(skips.lagsLimited)}: ${ACF_WARNINGS.lagsLimited}`);
	}
	if (skips.rowsSorted > 0) {
		out.push(`${ofTotal(skips.rowsSorted)}: ${ACF_WARNINGS.sorted}`);
	}
	if (skips.fewPoints > 0) {
		out.push(
			`${ofTotal(skips.fewPoints)} ${wasWere(skips.fewPoints)} skipped: a window needs at least 3 usable ` +
				`points, and these windows have fewer (missing or blank cells do not count). Skipped windows are ` +
				`blank in the output columns. Widen the window, or check the data for gaps in that range.`
		);
	}
	return out;
}
