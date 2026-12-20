// @ts-nocheck
// Periodogram calculations — extracted from web worker, using native JS with Kahan summation.

import { KahanSum, kahanMean, makeSeqArray } from '$lib/utils/numerics.js';
import { chisqSf } from './chisqSf.js';
import quantile_chisq from '@stdlib/stats-base-dists-chisquare-quantile';
import { binData } from '$lib/components/plotbits/helpers/wrangleData.js';
import { validPairs } from './validPairs.js';
import { isInvalidValue } from './stats.js';
import { medianSamplingInterval, samplingStep } from './samplingInterval.js';
import { lsAr1Persistence, lsRedNoiseExpected } from './lombScargleSignificance.js';

// Re-exported: callers have long imported medianSamplingInterval from here.
export { medianSamplingInterval, samplingStep };

// ========== Degenerate input (ROB-13) ==========

/**
 * True when the series carries no variation at all: every usable value (missing values,
 * null, blanks and NaN skipped) is EXACTLY the same, or there are fewer than two of them.
 *
 * Exact equality on purpose. A constant like 0.1 is not representable, so after the mean is
 * removed every sample is left with the same tiny rounding residue (~1e-17), and a
 * variance-based test then divides that residue by an equally tiny variance: Chi-squared
 * reported Qp = N at every period (hugely "significant"), Enright a power of 1, and the
 * FFT/Lomb-Scargle argmax landed on whichever period the rounding favoured. No real
 * recording is exactly constant unless it truly has no signal (an off-wrist stretch, a dead
 * channel, a zero-filled segment), and those must report "no rhythm".
 *
 * @param {ArrayLike<any>} values
 * @returns {boolean}
 */
export function isFlatSeries(values) {
	let first;
	let seen = 0;
	for (let i = 0; i < (values?.length ?? 0); i++) {
		const raw = values[i];
		if (isInvalidValue(raw)) continue;
		const v = Number(raw); // Number-ok: checked with isInvalidValue on the line above
		if (seen === 0) first = v;
		else if (v !== first) return false;
		seen++;
	}
	return true;
}

/**
 * An approximate greatest common divisor of two positive numbers: Euclid's algorithm with a
 * remainder within 1% of the current divisor counted as zero (stored times are rounded, so
 * an exact gcd of 0.1667 and 1/6 would be a meaningless 3e-5). NaN when the remainders
 * shrink below 1% of the smaller input without dividing evenly (no common grid).
 *
 * @param {number} a
 * @param {number} b
 * @returns {number}
 */
function approxGcd(a, b) {
	let hi = Math.max(a, b);
	let lo = Math.min(a, b);
	const floor = 0.01 * lo;
	for (let i = 0; i < 64 && lo >= floor; i++) {
		const r = hi % lo;
		if (r < 0.01 * lo || lo - r < 0.01 * lo) return lo;
		hi = lo;
		lo = r;
	}
	return NaN;
}

/** Fraction of samples that must sit on the sample grid for the grid origin to apply. */
const ON_GRID_SHARE = 0.9;
/** How far (as a fraction of the grid step) a sample may sit from the grid and count as on it. */
const ON_GRID_TOL = 0.05;

/**
 * Where the binned methods start their first bin.
 *
 * REGULAR data (at least 90% of the samples within 5% of a step of the grid min(x) + k * dt):
 * min(x) - g / 2, where g = gcd(dt, binSize) is the finest spacing between bin edges and
 * samples (g = dt when binSize is a whole number of samples, g = binSize when it is a
 * fraction of one). Every bin edge then lies as far as possible from every sample (midway
 * between two, when binSize is a whole number of samples), never on one. dt is samplingStep
 * (the mean of the gaps near the median), so rounded stored times do not drift off the grid
 * over a long record.
 *
 * Edges used to sit on the binSize grid, floor(min(x) / binSize) * binSize, which for the
 * common case (bin size = sampling interval, times on the grid) put EVERY sample exactly on a
 * bin edge. Times are usually stored rounded (10-min data as 24.1667, 24.3333, ... h with
 * binSize 1/6 h), so which side of the edge a sample fell on was decided by floating-point
 * noise: some bins got two samples and others none (672 non-empty bins for 1008 samples).
 * The Chi-squared fold then had fewer effective columns at some periods than others, so its
 * df and threshold saw-toothed from fold to fold (every third fold ~30% lower) and the peak
 * could move by hours. With the edges g / 2 from any sample, rounding smaller than that
 * cannot change which bin a sample falls in. Each bin keeps the samples it had under the old
 * origin whenever those samples were not on an edge, so such results do not move.
 *
 * IRREGULAR data (jittered times) has no edge placement that avoids every sample, so it keeps
 * the binSize grid, floor(min(x) / binSize) * binSize (one binSize lower if that rounds above
 * min(x)), and its results do not move either.
 *
 * Both anchor on min(x) rather than t = 0: a record starting at -120 h keeps every sample,
 * and Unix-second times (~1.7e8) do not make binData walk hundreds of millions of leading
 * empty bins. Mirrored in tools/ancir_runtime.py and tools/ancir_runtime.R (bin_origin).
 *
 * @param {number[]} xs  times, already filtered to finite values
 * @param {number} binSize
 * @returns {number}
 */
export function binOrigin(xs, binSize) {
	const vals = [];
	let min = Infinity;
	for (let i = 0; i < xs.length; i++) {
		if (isInvalidValue(xs[i])) continue;
		const v = Number(xs[i]); // Number-ok: checked with isInvalidValue on the line above
		if (!Number.isFinite(v)) continue;
		vals.push(v);
		if (v < min) min = v;
	}
	if (!Number.isFinite(min) || !(binSize > 0) || !Number.isFinite(binSize)) return 0;

	const gridOrigin = () => {
		let origin = Math.floor(min / binSize) * binSize;
		// floor(min / binSize) * binSize can round to just above min for a large min and a
		// binSize that is not a power of two; binData would then drop the first sample.
		if (origin > min) origin -= binSize;
		return origin;
	};

	const dt = samplingStep(vals);
	if (!(dt > 0)) return gridOrigin();
	const g = approxGcd(dt, binSize);
	if (!(g > 0)) return gridOrigin();
	// The sample grid is min + k * dt; g divides dt, so on-grid samples are also on min + k * g.
	let onGrid = 0;
	for (const v of vals) {
		const k = (v - min) / dt;
		if (Math.abs(k - Math.round(k)) <= ON_GRID_TOL) onGrid++;
	}
	if (onGrid < ON_GRID_SHARE * vals.length) return gridOrigin();
	return min - g / 2;
}

// ========== Periodogram Calculation Functions ==========

/**
 * A Lomb-Scargle basis (cos or sin of w(t - tau) over the samples) whose spread about its own
 * mean is at most this fraction of the sample count is constant up to rounding, and its term
 * is left out.
 */
export const LS_DEGENERATE_BASIS = 1e-12;

export function calculateLombScarglePower(times, values, frequencies, onProgress) {
	if (
		!times ||
		!values ||
		times.length < 2 ||
		values.length < 2 ||
		times.length !== values.length
	) {
		return new Array(frequencies.length).fill(NaN);
	}

	// validPairs, not a bare isNaN: isNaN(null) is false, so nulls used to reach the fit as
	// zeros. A Split segment (full length, null outside the window) made this periodogram
	// report a spurious long period. See utils/validPairs.js.
	const { tt: t, yy: y } = validPairs(times, values);

	if (t.length === 0) return new Array(frequencies.length).fill(0);
	// No variation, no spectral power (ROB-13): see isFlatSeries.
	if (isFlatSeries(y)) return new Array(frequencies.length).fill(0);

	const yMean = kahanMean(y);

	// Calculate variance using Kahan summation
	const varSum = new KahanSum();
	for (let i = 0; i < y.length; i++) {
		const diff = y[i] - yMean;
		varSum.add(diff * diff);
	}
	const yVariance = varSum.value / (y.length - 1);

	// A flat/degenerate series has zero variance and no spectral power. Bail out
	// before the `power / (2 * yVariance)` divide below, which would otherwise
	// leak Infinity/NaN past the isNaN-only strip in runPeriodogramCalculation
	// and into downstream peak-picking.
	if (!(yVariance > 0)) {
		return new Array(frequencies.length).fill(0);
	}

	const powers = frequencies.map((f, freqIndex) => {
		const omega = 2 * Math.PI * f;

		// tau, the time offset that makes the cosine and sine bases ORTHOGONAL on
		// unevenly sampled data — the whole reason Lomb-Scargle is preferred over a
		// plain periodogram here. Lomb (1976, Ap&SS 39:447) and Scargle (1982, ApJ
		// 263:835) define it as
		//
		//     tan(2 w tau) = sum sin(2 w t) / sum cos(2 w t)
		//
		// Note the sums run over 2w. They were previously taken over w while still
		// being divided by 2w, which yields some other offset that does not
		// orthogonalise the bases. The error was mild on evenly sampled data (~1%)
		// and grew with irregularity (~4% of peak power, and occasionally a shifted
		// peak period, with 30% of samples dropped) — i.e. it was worst on exactly
		// the gappy recordings the method is chosen for.
		const twoOmega = 2 * omega;
		const cosAcc = new KahanSum();
		const sinAcc = new KahanSum();
		for (let i = 0; i < t.length; i++) {
			cosAcc.add(Math.cos(twoOmega * t[i]));
			sinAcc.add(Math.sin(twoOmega * t[i]));
		}
		const tau = Math.atan2(sinAcc.value, cosAcc.value) / twoOmega;

		// The projections of the data on the two bases, and the bases' own sums, in ONE pass:
		// cos and sin of w(t - tau) are computed once per sample and feed all six sums. (They
		// used to be computed in one loop for the projections and again in a second loop for
		// the sums: the same argument, so the same value.) Each Kahan accumulator still gets
		// the same values in the same order, so every sum is the same to the last bit.
		const cosTermAcc = new KahanSum();
		const sinTermAcc = new KahanSum();
		const cosDenomAcc = new KahanSum();
		const sinDenomAcc = new KahanSum();
		const cosSumAcc = new KahanSum();
		const sinSumAcc = new KahanSum();
		for (let i = 0; i < t.length; i++) {
			const yDiff = y[i] - yMean;
			const cosVal = Math.cos(omega * (t[i] - tau));
			const sinVal = Math.sin(omega * (t[i] - tau));
			cosTermAcc.add(yDiff * cosVal);
			sinTermAcc.add(yDiff * sinVal);
			cosDenomAcc.add(cosVal * cosVal);
			sinDenomAcc.add(sinVal * sinVal);
			cosSumAcc.add(cosVal);
			sinSumAcc.add(sinVal);
		}

		const cosTerm = cosTermAcc.value;
		const sinTerm = sinTermAcc.value;
		// Guard each term on its basis. At a period equal to the sampling interval (or a
		// divisor of it) every sample sits at the same phase, so one basis is zero up to
		// rounding, and its term was (rounding)^2 / (rounding)^2: noise that drew a lone spike
		// in the aliasing demo; the other basis is a constant, whose projection on the
		// mean-removed data is zero up to rounding. A basis that is constant over the samples
		// (its spread about its own mean, sum c^2 - (sum c)^2 / n, at most LS_DEGENERATE_BASIS
		// of n) carries no signal and its term is left out; a zero basis is constant too. The
		// Nyquist case (cos alternating +-1) is not constant and still counts. Mirrored in
		// tools/ancir_runtime.py and tools/ancir_runtime.R.
		const n = t.length;
		const cosDenom = cosDenomAcc.value;
		const sinDenom = sinDenomAcc.value;
		const minSpread = LS_DEGENERATE_BASIS * n;
		const cosVaries = cosDenom - (cosSumAcc.value * cosSumAcc.value) / n > minSpread;
		const sinVaries = sinDenom - (sinSumAcc.value * sinSumAcc.value) / n > minSpread;
		const power =
			(cosVaries && cosDenom > 0 ? (cosTerm * cosTerm) / cosDenom : 0) +
			(sinVaries && sinDenom > 0 ? (sinTerm * sinTerm) / sinDenom : 0);

		if (onProgress && freqIndex % 10 === 0) {
			onProgress(freqIndex, frequencies.length);
		}
		const normalised = power / (2 * yVariance);
		return Number.isFinite(normalised) ? normalised : 0;
	});

	return powers;
}

// Enright (1965, J Theor Biol 8:426) periodogram amplitude A_p for every trial period.
//
// Fold the binned series into a Buys-Ballot table with nb = round(P / binSize) columns
// (rows = successive cycles), take each column's mean M_h, and report the standard deviation
// of the column means about their grand mean, with the number of columns as the divisor:
//
//     A_p = sqrt( (1 / P') * sum_h (M_h - Mbar)^2 ),   Mbar = (1 / P') * sum_h M_h
//
// This is eq. 12.12 of Legendre & Legendre (Numerical Ecology, 2nd English ed., Elsevier
// 1998, section 12.4.1), which they attribute to Enright (1965); the adespatial R package
// (WRperiodogram, by P. Legendre and G. Guenard) uses the same divisor. Enright's paper
// itself was not available to check; the textbook's worked example is pinned in
// periodogram.enright.test.js. A_p is in the units of the data and is never negative.
//
// MISSING VALUES. An empty bin (no sample, NaN in binData output) is missing, never 0: each
// column mean averages only its occupied bins (Legendre & Legendre eq. 12.13: "r is the
// number with data, in column j"), a column with no occupied bin is left out, and P' counts
// the occupied columns. A partial last cycle simply leaves its later columns one row
// shorter. Fewer than two occupied columns, or a fold longer than the binned record, has no
// statistic (NaN, dropped from the spectrum), as in Chi-squared.
//
// It used to return the mean lag-product autocorrelation at every multiple of the fold,
// over the variance, with empty bins as 0. That is not Enright's statistic, it could be
// negative, and over 500 noisy records its peak differed from A_p's in 292 (SPEC-7).
//
// Mirrored in tools/ancir_runtime.py (_enright_pgram) and tools/ancir_runtime.R
// (enright_pgram); the pure-enright-periodogram-* parity fixtures pin all three.
//
// `cols` (optional) assigns each bin its fold column (phaseFoldColumns); without it bin i goes
// to column i % nBins, the classical integer fold.
export function enrightAmplitude(data, nBins, cols = null) {
	if (!Number.isFinite(nBins) || nBins < 1 || nBins > data.length) return NaN;
	const sums = Array.from({ length: nBins }, () => new KahanSum());
	const counts = new Array(nBins).fill(0);
	for (let i = 0; i < data.length; i++) {
		// isNaN-ok: binData output (number, or NaN for an empty bin), never null.
		if (isNaN(data[i])) continue;
		const c = cols ? cols[i] : i % nBins;
		sums[c].add(data[i]);
		counts[c]++;
	}
	const means = [];
	for (let h = 0; h < nBins; h++) if (counts[h] > 0) means.push(sums[h].value / counts[h]);
	if (means.length < 2) return NaN;
	const grand = kahanMean(means);
	const ss = new KahanSum();
	for (const m of means) ss.add((m - grand) * (m - grand));
	return Math.sqrt(ss.value / means.length);
}

/**
 * The fold of one trial period: how many columns, and (for a phase fold) which column each
 * bin goes to. `phaseStep` null is the classical integer fold, round(period / binSize)
 * columns with bin i in column i % nCols (cols null). A number is the PHASE FOLD of a series
 * binned at that step (the sampling step, when the requested bin is finer than the data; see
 * binnedSeries): nCols = round(period / phaseStep) columns, each period / nCols wide, and bin
 * i (centred at (i + 0.5) * phaseStep from the origin) goes to the column its phase modulo
 * the period falls in. When the period is a whole number of steps the column width IS the
 * step and bin i lands in column i % nCols, so such a fold is the integer fold exactly;
 * between whole steps every column still averages about one bin per cycle, where the integer
 * fold at a finer bin left most columns with no data or a single sample. Null when the fold
 * has no columns or more columns than bins. Mirrored in tools/ancir_runtime.py
 * (_fold_columns) and tools/ancir_runtime.R (fold_columns).
 *
 * @param {number} nData  number of bins
 * @param {number} period
 * @param {number} binSize
 * @param {number|null} phaseStep
 * @returns {{nCols:number, cols:Int32Array|null}|null}
 */
export function foldColumns(nData, period, binSize, phaseStep = null) {
	const step = phaseStep ?? binSize;
	const nCols = Math.round(period / step);
	// A zero/non-finite bin makes nCols Infinity/NaN and a tiny one makes it huge-but-finite;
	// either would blow up the column allocation (RangeError: Invalid array length). Columns
	// per period cannot meaningfully exceed the bin count, so cap at nData.
	if (!Number.isFinite(nCols) || nCols < 1 || nCols > nData) return null;
	if (phaseStep == null) return { nCols, cols: null };
	const width = period / nCols;
	const cols = new Int32Array(nData);
	for (let i = 0; i < nData; i++) {
		// x - floor(x / P) * P rather than %: plain IEEE operations, so the Python and R ports
		// compute the same bits (R has no exact fmod). Rounding can put it a hair outside
		// [0, P), hence the clamp.
		const x = (i + 0.5) * phaseStep;
		const phase = x - Math.floor(x / period) * period;
		cols[i] = Math.max(0, Math.min(nCols - 1, Math.floor(phase / width)));
	}
	return { nCols, cols };
}

/**
 * A requested bin size counts as finer than the data's sampling step when it is more than
 * this fraction below it (rounded stored times put the step a little off a typed bin size).
 */
export const FINE_BIN_TOL = 0.01;

/**
 * The bin size Chi-squared folds at: `binSize`, or the sampling step of `times` when the bin
 * is finer than it (by more than FINE_BIN_TOL).
 *
 * Folding a whole number n of bins finer than the data does not test the period n * binSize.
 * With samples every s bins, two samples share a column when their indices differ by a
 * multiple of n / gcd(n, s), so the fold groups the samples by a period of n / gcd(n, s)
 * samples: the 24.25 h fold of hourly data in 0.25 h bins (97 bins) tests 97 h, and the 4.8 h
 * fold in 0.05 h bins (96 bins) groups the samples exactly as the 24 h fold does, so the two
 * tie and a clean 24 h cosine read 4.8 h (review 2026-12-03). Only the folds that are a whole
 * number of samples test their own period, which is the fold at the sampling step. Mirrored in
 * tools/ancir_runtime.py (_chi_squared_bin) and tools/ancir_runtime.R (chi_squared_bin).
 *
 * @param {ArrayLike<any>} times  valid sample times
 * @param {number} binSize
 * @returns {number}
 */
export function chiSquaredBinSize(times, binSize) {
	const dt = samplingStep(times);
	return binSize > 0 && dt > 0 && Number.isFinite(dt) && binSize < dt * (1 - FINE_BIN_TOL)
		? dt
		: binSize;
}

/**
 * The binned series a binned method (Chi-squared, Enright) folds. Valid pairs only (a null y
 * would otherwise be averaged into its bin as a zero; see utils/validPairs.js).
 *
 * A bin size at or above the sampling step, or `phaseFold` false (Chi-squared): the series
 * binned at binSize from binOrigin, and every trial period is folded at a whole number of
 * bins (phaseStep null).
 *
 * Enright (`phaseFold` true) with a bin size FINER than the sampling step (by more than
 * FINE_BIN_TOL): the series is binned at the sampling step instead, so no bin is empty, and
 * each trial period is phase-folded (phaseStep = the sampling step; foldColumns). Binning at the finer size and folding a
 * whole number of those bins left most fold columns empty or holding one sample at periods
 * between whole sampling intervals, and the method's statistic then rose with the sparseness
 * rather than with the rhythm: a noise-free 24 h cosine (72 hourly samples, Enright, 15 to
 * 35 h) peaked at 24.5 h with 0.5 h or 0.1 h bins, and noisy series peaked at 15.1 or 16.4 h
 * (exemplar study 59). The trial periods (foldGrid at the requested bin) are unchanged; a
 * period that is a whole number of sampling steps gives exactly the result it had.
 *
 * Chi-squared is not phase-folded: the caller passes it chiSquaredBinSize, the sampling step
 * when the requested bin is finer, so its folds are whole numbers of samples. Phase-folding it
 * instead makes df step by one at every half sampling interval while Qp barely changes near
 * the peak of a short record, and the Qp-minus-threshold peak rule then slid to the low end
 * of a df step (a clean 24 h cosine on 3 days of hourly data read 23.25 h).
 *
 * @returns {{data:number[], flat:boolean, phaseStep:number|null, tt:number[]}}
 */
export function binnedSeries(xData, yData, binSize, { phaseFold = false } = {}) {
	const { tt, yy } = validPairs(xData ?? [], yData ?? []);
	const flat = isFlatSeries(yy);
	const dt = phaseFold ? samplingStep(tt) : NaN;
	const fine = binSize > 0 && dt > 0 && Number.isFinite(dt) && binSize < dt * (1 - FINE_BIN_TOL);
	const step = fine ? dt : binSize;
	const binned = binData(tt, yy, step, binOrigin(tt, step));
	return { data: binned.bins.length ? binned.y_out : [], flat, phaseStep: fine ? dt : null, tt };
}

function calculateEnrightPower(series, periods, binSize, onProgress) {
	const { data, flat, phaseStep } = series;
	if (data.length === 0) return new Array(periods.length).fill(NaN);
	return periods.map((period, periodIndex) => {
		if (onProgress && periodIndex % 10 === 0) onProgress(periodIndex, periods.length);
		const fold = foldColumns(data.length, period, binSize, phaseStep);
		if (!fold) return NaN;
		const ap = enrightAmplitude(data, fold.nCols, fold.cols);
		if (!Number.isFinite(ap)) return NaN;
		// Flat data has no rhythm (ROB-13): A_p is 0 at every fold that has a statistic, not
		// the spread of rounding residues.
		return flat ? 0 : ap;
	});
}

// The chi-squared periodogram statistic Qp for one trial period, on already-binned data.
//
// WHAT IT COMPUTES. Every binned value is folded (bin i into column i % P, or by phase, see
// foldColumns), including the incomplete last cycle, and each column is weighted by the
// number of values it holds:
//
//     Qp = N · Σ_h n_h·(M_h − M̄)² / Σ_i(x_i − M̄)²,   df = P − 1
//
// where the sums run over OCCUPIED columns and bins only, n_h is the number of values in
// column h, M_h its mean, N = Σ n_h and P the number of occupied columns. Each M_h has null
// variance σ²/n_h, so Σ n_h(M_h − M̄)² ≈ σ²·χ²(P − 1) while the denominator ≈ N·σ²: E[Qp] ≈
// P − 1 at any bin size, and an empty bin (NaN in binData output, after a gap) carries no
// weight anywhere.
//
// HOW IT DIFFERS FROM SOKOLOVE-BUSHELL. The classical periodogram (Sokolove & Bushell 1978,
// J Theor Biol 72:131) keeps only the K = floor(N / P) COMPLETE cycles, Qp = K·N·Σ_h(M_h −
// M̄)² / Σ_i(x_i − M̄)² over a P x K table, and drops the values of the incomplete last row.
// The two are the same statistic only at trial periods that divide the record (no incomplete
// row) when there are no gaps; elsewhere this one uses more data. (An earlier comment said
// the form "reduces exactly" to Sokolove-Bushell with uniform occupancy; that holds only at
// those periods.) It is closest to the "greedy" CSP of Tackenberg & Hughey (2021, PLoS
// Comput Biol 17:e1008567), which also keeps every value (K = N / P, not a whole number) but
// weights the column means equally, where this weights each column by its count. Keeping
// every value removes the discontinuities of the classical form at the periods that divide
// the record, and with them its pull towards those periods (with 3 x 24 h records, towards
// 24 h). Exemplar study 55 re-ran that paper's data: this statistic matches the all-points,
// count-weighted formula to 5e-16, and its estimates agree with the greedy CSP far more often
// than with the classical one. On a record with a strong trend, columns of unequal length still
// pull the peak towards a period that divides the record (the incomplete row shifts some
// column means; trendNotice warns, and detrending first removes it).
//
// The old form multiplied the unweighted column sum of squares by data.length·rowNum, which
// counted empty bins: with 0.25 h bins on hourly data that inflated noise Qp ~2.5-10x above
// the chi-square null.
//
// Returns { power, df } with df = P − 1, the SAME df the caller must use for the threshold
// quantile and the p-value: statistic, df, threshold and p only calibrate together. The peak
// the node reports is the period with the largest Qp minus its own Sidak threshold
// (periodogramPeak.js periodogramPeakIndex), not the smallest p. Mirrored in
// tools/ancir_runtime.py and tools/ancir_runtime.R; the pure-chisq-periodogram fixtures pin
// power, df and threshold across all three.
function calculateChiSquaredPower(data, fold, avgAll, denominator, flat = false) {
	if (!fold) return { power: NaN, df: NaN };
	const { nCols: colNum, cols } = fold;

	// Use Kahan summation for column sums
	const colSums = Array.from({ length: colNum }, () => new KahanSum());
	const colCounts = new Array(colNum).fill(0);

	for (let i = 0; i < data.length; i++) {
		const col = cols ? cols[i] : i % colNum;
		// isNaN-ok: binData output (number, or NaN for an empty bin) — never null.
		if (!isNaN(data[i])) {
			colSums[col].add(data[i]);
			colCounts[col]++;
		}
	}

	// Occupancy-weighted between-column sum of squares over non-empty columns only.
	const numAcc = new KahanSum();
	let nonEmptyCols = 0;
	let nonEmptyBins = 0;
	for (let i = 0; i < colNum; i++) {
		if (colCounts[i] === 0) continue;
		nonEmptyCols++;
		nonEmptyBins += colCounts[i];
		const diff = colSums[i].value / colCounts[i] - avgAll;
		numAcc.add(colCounts[i] * diff * diff);
	}

	const df = nonEmptyCols - 1;
	// Fewer than two occupied columns leaves nothing to compare: no statistic.
	if (df < 1) return { power: NaN, df: NaN };

	// Flat data (isFlatSeries): no between-column variation at all. Qp is 0, with the fold's
	// real df, so the p-value is 1 and the threshold is still drawn (ROB-13). Computing it
	// would divide one rounding residue by another and report Qp = N.
	if (flat) return { power: 0, df };

	const result = (numAcc.value * nonEmptyBins) / denominator;
	return { power: isFinite(result) ? result : NaN, df };
}

// ========== Trial-period grids ==========

/**
 * The decimal places a grid's inputs are written with: the largest, over `values`, of the
 * fewest decimals (0 to 12) that reproduce each value EXACTLY (0.1 has 1, 0.25 has 2); null
 * when some value has no such short form (1 / 6, 169 / 7), so its grid is left as computed.
 *
 * @param {...number} values
 * @returns {number|null}
 */
export function gridDecimals(...values) {
	let most = 0;
	for (const v of values) {
		if (!Number.isFinite(v)) return null;
		let d = 0;
		while (d <= 12 && Number(v.toFixed(d)) !== v) d++;
		if (d > 12) return null;
		if (d > most) most = d;
	}
	return most;
}

/**
 * A grid value as reported: from + i * step and n * binSize rounded to the decimals their
 * inputs are written with (gridDecimals), which removes the floating-point noise (237 * 0.1
 * is 23.700000000000003; a peak printed as such, exemplar study 36) and moves no value by
 * more than that noise. Left as computed when `decimals` is null. Mirrored in
 * tools/ancir_runtime.py (_round_grid) and tools/ancir_runtime.R (round_grid).
 *
 * @param {number} v
 * @param {number|null} decimals
 * @returns {number}
 */
export function roundGridValue(v, decimals) {
	return decimals == null || !Number.isFinite(v) ? v : Number(v.toFixed(decimals));
}

/**
 * Lomb-Scargle points per peak width: the frequency grid is at most 1 / (LS_OVERSAMPLING * T)
 * apart, T the span of the sample times. A peak of a record T long is about 1 / T wide in
 * frequency; VanderPlas (2018, ApJS 236:16, section 7.1) recommends 5 to 10 grid points
 * across it.
 */
export const LS_OVERSAMPLING = 5;
/** The most trial periods a refined Lomb-Scargle grid may hold (see lombScargleGrid). */
export const LS_MAX_GRID = 20000;
/**
 * The most trial periods times samples a refined Lomb-Scargle grid may cost (about a second in
 * a browser): a long record sampled every minute gets fewer added periods than a short one.
 * See lombScargleGrid.
 */
export const LS_MAX_WORK = 2e7;

/**
 * The trial periods Lomb-Scargle evaluates: the requested grid (from periodMin in steps of
 * the period step), plus, between any two neighbours further apart in FREQUENCY than
 * 1 / (LS_OVERSAMPLING * span), extra periods evenly spaced in frequency so that no gap
 * exceeds that. Periods are still what is reported.
 *
 * A grid evenly spaced in period is coarsest in frequency at the SHORT end, where the peaks
 * are narrowest (about P^2 / T wide in period): a 1.604 h rhythm in an 18-day record has a
 * peak about 0.006 h wide, so 0.1 h and 0.01 h steps stepped over it and reported a weaker
 * 6 h rhythm instead (exemplar study 47). Where the requested step is already fine enough
 * (the usual circadian ranges: 20 to 28 h on 14 days of data needs 0.24 h or finer) nothing
 * is added and the grid, and every result on it, is unchanged.
 *
 * Nothing is added below the (pseudo-)Nyquist period, twice the sampling interval: there a
 * peak is an alias of a longer period (on evenly sampled data an exact copy of it, e.g. 24 h
 * sampled hourly reappears at 1 / (1/24 + k) h), so refining it only finds aliases, and the
 * Periodogram plot, which computes from 0.01 h to pan into, spent its whole grid there.
 *
 * The refined grid is capped at max(the requested length, min(LS_MAX_GRID,
 * LS_MAX_WORK / nObs)) points; past that the spacing widens evenly and `oversampling` (points
 * per peak width) falls below LS_OVERSAMPLING. Non-positive periods are left as they are.
 * Mirrored in tools/ancir_runtime.py (_ls_grid) and tools/ancir_runtime.R (ls_grid).
 *
 * @param {number[]} periods  ascending requested trial periods
 * @param {number} span       max(t) - min(t) of the valid samples
 * @param {{nyquistPeriod?: number, nObs?: number}} [opts]  twice the sampling interval (no
 *   refinement below it; unknown = none) and the number of samples (for LS_MAX_WORK)
 * @returns {{periods:number[], oversampling:number}}
 */
export function lombScargleGrid(periods, span, { nyquistPeriod = 0, nObs = 0 } = {}) {
	if (!(span > 0) || !Number.isFinite(span) || periods.length < 2) {
		return { periods, oversampling: NaN };
	}
	const floor = nyquistPeriod > 0 && Number.isFinite(nyquistPeriod) ? nyquistPeriod : 0;
	const gapOf = (i) =>
		periods[i] > 0 && periods[i] >= floor && periods[i + 1] > 0
			? 1 / periods[i] - 1 / periods[i + 1]
			: 0;
	const count = (df) => {
		let n = 1;
		for (let i = 0; i + 1 < periods.length; i++) {
			const g = gapOf(i);
			n += g > df ? Math.ceil(g / df) : 1;
		}
		return n;
	};
	const budget = nObs > 0 ? Math.floor(LS_MAX_WORK / nObs) : LS_MAX_GRID;
	const cap = Math.max(periods.length, Math.min(LS_MAX_GRID, budget));
	let df = 1 / (LS_OVERSAMPLING * span);
	let n = count(df);
	for (let k = 0; n > cap && k < 50; n = count(df), k++) df *= (n / cap) * 1.01;
	// Still over (a budget of no more than the requested periods): add nothing.
	if (n > cap) for (let i = 0; i + 1 < periods.length; i++) df = Math.max(df, gapOf(i));
	const out = [periods[0]];
	for (let i = 0; i + 1 < periods.length; i++) {
		const g = gapOf(i);
		if (g > df) {
			const parts = Math.ceil(g / df);
			const f0 = 1 / periods[i];
			for (let j = 1; j < parts; j++) out.push(1 / (f0 - (j * g) / parts));
		}
		out.push(periods[i + 1]);
	}
	return { periods: out, oversampling: 1 / (df * span) };
}

// ========== Fold Grid (binned methods) ==========

// The binned methods (Chi-squared and Enright) fold the binned series at a whole
// number of bins, nBins = round(P / binSize), so they depend on the trial period
// ONLY through nBins: every trial period inside one bin width is the same test.
// Returning each trial period as its own point gave runs of identical power, and
// argmax picked the FIRST of the tie. A noise-free 24.0 h cosine at 1 h bins was
// reported as 23.5 h (a -binSize/2 bias), and the Sidak correction counted every
// duplicate as an extra comparison, so the threshold was too conservative.
//
// This maps the requested grid to its DISTINCT folds and labels each with the
// period it actually tests, nBins * binSize. A finer step just repeats folds, and
// a fold whose period rounds outside [periodMin, periodMax] is dropped, so every
// returned point lies inside the requested range.
//
// SKIPPED FOLDS. A step coarser than binSize skips folds, and a skipped fold can
// be the rhythm's own: a clean 3.9 h rhythm sampled every 0.1625 h folds at 24
// bins, but the 0.25 h step of the Periodogram plot tested 23 and 25 only, and
// both drift by a third of a cycle over 8 cycles, so the harmonic at 7.8 h (48
// bins, tested) won (guard.search-grids, 2026-12-03). With the record's `span`,
// the gap between two tested folds is filled with every fold between them when
// it is wider in frequency than a peak can be resolved (1 / (LS_OVERSAMPLING *
// span), the rule lombScargleGrid applies), so where the step is fine enough,
// as for hourly data or the usual circadian ranges, nothing is added and the
// grid is unchanged. The filled grid is capped at max(the folds requested,
// min(LS_MAX_GRID, LS_MAX_WORK / nObs)) folds; past that nothing is added.
//
// Mirrored in tools/ancir_runtime.py (_fold_grid) and tools/ancir_runtime.R
// (fold_grid).
export function foldGrid(periods, binSize, periodMin, periodMax, { span = 0, nObs = 0 } = {}) {
	const nBins = [];
	const foldPeriods = [];
	if (!(binSize > 0) || !Number.isFinite(binSize)) return { nBins, periods: foldPeriods };
	// Relative slack so a fold landing exactly on a range end is not lost to rounding.
	const eps = 1e-9 * Math.max(1, Math.abs(periodMin), Math.abs(periodMax));
	const decimals = gridDecimals(binSize);
	for (const period of periods) {
		const n = Math.round(period / binSize);
		if (!Number.isFinite(n) || n < 1) continue;
		// The grid ascends, so trial periods sharing a fold are adjacent.
		if (nBins.length && nBins[nBins.length - 1] === n) continue;
		// Rounded (roundGridValue): 237 * 0.1 is 23.700000000000003 in floating point.
		const foldPeriod = roundGridValue(n * binSize, decimals);
		if (foldPeriod < periodMin - eps || foldPeriod > periodMax + eps) continue;
		nBins.push(n);
		foldPeriods.push(foldPeriod);
	}
	if (!(span > 0) || !Number.isFinite(span) || nBins.length < 2) {
		return { nBins, periods: foldPeriods };
	}
	const df = 1 / (LS_OVERSAMPLING * span);
	const wide = (i) =>
		nBins[i + 1] - nBins[i] > 1 && 1 / (nBins[i] * binSize) - 1 / (nBins[i + 1] * binSize) > df;
	let extra = 0;
	for (let i = 0; i + 1 < nBins.length; i++) if (wide(i)) extra += nBins[i + 1] - nBins[i] - 1;
	const budget = nObs > 0 ? Math.floor(LS_MAX_WORK / nObs) : LS_MAX_GRID;
	if (extra === 0 || nBins.length + extra > Math.max(nBins.length, Math.min(LS_MAX_GRID, budget))) {
		return { nBins, periods: foldPeriods };
	}
	const filled = [nBins[0]];
	for (let i = 0; i + 1 < nBins.length; i++) {
		if (wide(i)) for (let m = nBins[i] + 1; m < nBins[i + 1]; m++) filled.push(m);
		filled.push(nBins[i + 1]);
	}
	return { nBins: filled, periods: filled.map((m) => roundGridValue(m * binSize, decimals)) };
}

// ========== Notices (non-blocking) ==========

/** A number as a notice prints it: at most 3 significant decimals, no trailing zeros. */
function fmtNum(v) {
	return String(Number(Number(v).toPrecision(3)));
}

/**
 * The notice for a binned method (Chi-squared, Enright) whose bin size asks for a finer
 * period spacing than the data support, or '' when it does not.
 *
 * Enright: a bin finer than the sampling step is computed correctly (binnedSeries phase-folds
 * at the sampling step), but two trial periods closer than about dt * P / L (dt the sampling
 * step, L the record length) put every sample in the same column, so they are the same test
 * and the spectrum is no finer than that. The notice shows only when the bin size is below
 * that spacing at `period` (the peak, or the longest period tested before there is one).
 *
 * Chi-squared: shown whenever the bin is finer than the sampling step, which it then folds
 * at instead (chiSquaredBinSize), so the spectrum is no finer than one sampling interval.
 *
 * @param {object} o
 * @param {number} o.binSize   requested bin size
 * @param {number} o.dt        the data's sampling step (samplingStep)
 * @param {number} o.length    record (or window) length, same units
 * @param {number} o.period    the period the spacing is judged at
 * @param {string} o.method    'Chi-squared' | 'Enright'
 * @param {boolean} [o.hours]  x is a time column (units are hours)
 * @returns {string}
 */
export function fineBinNotice({ binSize, dt, length, period, method, hours = true }) {
	const b = Number(binSize);
	const step = Number(dt);
	const L = Number(length);
	const P = Number(period);
	if (![b, step, L, P].every((v) => v > 0 && Number.isFinite(v))) return '';
	if (!(b < step * (1 - FINE_BIN_TOL))) return '';
	const u = hours ? ' h' : '';
	if (method === 'Chi-squared') {
		return `Bin size ${fmtNum(b)}${u} is finer than the sampling interval (${fmtNum(step)}${u}). Chi-squared can only test periods that are a whole number of samples (a fold between them tests a different, longer period), so it folds at the sampling interval and the spectrum is no finer than ${fmtNum(step)}${u}. Set the bin size to the sampling interval to say so, or use Lomb-Scargle for a finer estimate.`;
	}
	const spacing = (step * P) / L;
	if (!(b < spacing)) return '';
	return `Bin size ${fmtNum(b)}${u} is finer than the sampling interval (${fmtNum(step)}${u}). ${method} folds each trial period into columns one sampling interval wide, so no column is empty, but periods closer together than about ${fmtNum(spacing)}${u} (sampling interval x period / record length, at ${fmtNum(P)}${u}) fold the data identically, so the spectrum is no finer than that. A larger bin size gives the same result with fewer points; for a finer estimate use Lomb-Scargle or a longer record.`;
}

/**
 * The notice for a binned method (Chi-squared, Enright) whose period STEP is finer than the
 * bin it folds at, or '' when it is not.
 *
 * Both methods fold at a whole number of bins per cycle, so every trial period that rounds to
 * the same number of bins is the same fold (foldGrid keeps one point per fold, labelled with
 * the period it tests). However fine the step, the periodogram's points are one fold bin
 * apart, and a peak read to the step's precision claims more than the method has (Analysis
 * book Ch 7, review 2026-12-16). The fold bin is the bin size, except Chi-squared with a bin
 * finer than the data, which folds at the sampling interval (chiSquaredBinSize).
 *
 * The advice names a smaller bin only when the bin is coarser than the sampling interval (a
 * bin finer than the data adds no resolution: fineBinNotice). Mirrored in
 * tools/ancir_runtime.py and tools/ancir_runtime.R (period_step_notice).
 *
 * @param {object} o
 * @param {number} o.periodStep the step between trial periods
 * @param {number} o.binSize    requested bin size
 * @param {number} o.dt         the data's sampling step (samplingStep); NaN when unknown
 * @param {string} o.method     'Chi-squared' | 'Enright' (anything else: '')
 * @param {boolean} [o.hours]   x is a time column (units are hours)
 * @returns {string}
 */
export function periodStepNotice({ periodStep, binSize, dt, method, hours = true }) {
	if (method !== 'Chi-squared' && method !== 'Enright') return '';
	const step = Number(periodStep);
	const b = Number(binSize);
	if (!(step > 0 && Number.isFinite(step) && b > 0 && Number.isFinite(b))) return '';
	const s = Number(dt);
	const known = s > 0 && Number.isFinite(s);
	const chiFine = method === 'Chi-squared' && known && b < s * (1 - FINE_BIN_TOL);
	const fold = chiFine ? s : b;
	if (!(step < fold * (1 - FINE_BIN_TOL))) return '';
	const u = hours ? ' h' : '';
	const lead = chiFine
		? `Period step ${fmtNum(step)}${u} is finer than the bin Chi-squared folds at (${fmtNum(fold)}${u}, the sampling interval, as the bin size ${fmtNum(b)}${u} is finer).`
		: `Period step ${fmtNum(step)}${u} is finer than the bin size (${fmtNum(fold)}${u}).`;
	const advice =
		known && fold > s * (1 + FINE_BIN_TOL)
			? `use a smaller bin size (down to the sampling interval, ${fmtNum(s)}${u}) or Lomb-Scargle`
			: 'use Lomb-Scargle';
	return `${lead} ${method} folds the data into a whole number of bins per cycle, so trial periods that round to the same number of bins are the same fold: the periodogram has a point only every ${fmtNum(fold)}${u} (one bin), whatever the step. For a finer estimate ${advice}.`;
}

/** The share of the variance a straight line explains at which trendNotice speaks. */
export const TREND_NOTICE_R2 = 0.1;

/**
 * The share of y's variance that a least-squares straight line on t explains (R^2), over
 * the valid pairs; NaN with fewer than 3 pairs or no variation.
 *
 * @param {ArrayLike<any>} times
 * @param {ArrayLike<any>} values
 * @returns {number}
 */
export function linearTrendShare(times, values) {
	const { tt, yy } = validPairs(times ?? [], values ?? []);
	const n = tt.length;
	if (n < 3) return NaN;
	const t = tt.map(Number); // Number-ok: validPairs keeps only usable values
	const y = yy.map(Number); // Number-ok: as above
	const mt = kahanMean(t);
	const my = kahanMean(y);
	const sxy = new KahanSum();
	const sxx = new KahanSum();
	const syy = new KahanSum();
	for (let i = 0; i < n; i++) {
		sxy.add((t[i] - mt) * (y[i] - my));
		sxx.add((t[i] - mt) * (t[i] - mt));
		syy.add((y[i] - my) * (y[i] - my));
	}
	if (!(sxx.value > 0) || !(syy.value > 0)) return NaN;
	return (sxy.value * sxy.value) / (sxx.value * syy.value);
}

/**
 * The Chi-squared notice for a record with a strong linear trend, or ''.
 *
 * Chi-squared folds every value, the incomplete last cycle included (calculateChiSquaredPower),
 * so the fold columns hold unequal numbers of values except at periods that divide the
 * record. With a trend, the extra early or late values shift those columns' means at every
 * period except the ones that divide the record, so the trend enters Qp differently there
 * than at their neighbours, and the peak can be pulled to one of them (24 h in a 7 x 24 h record, 23 h in a 3 x 23 h one). Exemplar study 55
 * (Tackenberg & Hughey 2021 data): on 43 undetrended SCN PER2::LUC records, 23 of 43 (7 x 24
 * h) and 33 of 43 (3 x 23 h) peaked at exactly the day length; a straight line explained at
 * least TREND_NOTICE_R2 (10%) of the variance in 20 of those 23 and 30 of those 33, and in
 * at most 2 of the 87 wheel-running records (3 to 7 days). A cubic detrend cut the 24 h count
 * from 23 to 7 (study 55 README, a scratch test).
 *
 * @param {ArrayLike<any>} times
 * @param {ArrayLike<any>} values
 * @returns {string}
 */
export function trendNotice(times, values) {
	const r2 = linearTrendShare(times, values);
	if (!(r2 >= TREND_NOTICE_R2)) return '';
	return `A straight line explains ${Math.round(r2 * 100)}% of this record's variance. Chi-squared folds every value, so with a trend the fold columns of unequal length shift its statistic and can pull the peak to a period that divides the record (often 24 h). Consider removing the trend first (Remove Trend node), or compare with Lomb-Scargle.`;
}

/**
 * The Lomb-Scargle notice when the refined grid had to be capped below one point per peak
 * width (lombScargleGrid), or ''.
 *
 * @param {number} oversampling  res.lsOversampling
 * @returns {string}
 */
export function lsGridNotice(oversampling) {
	if (!(oversampling < 1)) return '';
	return `The period range is too wide for this record length to evaluate every peak: the trial periods are about ${fmtNum(1 / oversampling)} peak widths apart where ${LS_OVERSAMPLING} points per peak width are recommended, so a narrow peak may be missed. Narrow the period range.`;
}

/**
 * The data notices of one periodogram result, in the order a node shows them: a bin finer
 * than the data support (binned methods, fineBinNotice), else a period step finer than the
 * fold bin (binned methods, periodStepNotice), a strong linear trend (Chi-squared,
 * trendNotice), a capped Lomb-Scargle grid (lsGridNotice). The RhythmicityAnalysis node, the
 * Periodogram plot and the Moving Analysis node show the same sentences.
 *
 * @param {object} o
 * @param {string} o.method
 * @param {ArrayLike<any>} o.times
 * @param {ArrayLike<any>} o.values
 * @param {number} o.binSize
 * @param {number} o.length    record (or window) length
 * @param {number} o.period    the peak period, or the longest period tested
 * @param {boolean} [o.hours]
 * @param {number} [o.lsOversampling]
 * @param {boolean} [o.trend]  include the trend notice (default true)
 * @param {number} [o.periodStep]  the step between trial periods (no step notice without it)
 * @returns {string[]}
 */
export function periodogramDataNotices({
	method,
	times,
	values,
	binSize,
	length,
	period,
	periodStep = NaN,
	hours = true,
	lsOversampling = NaN,
	trend = true
}) {
	const out = [];
	if (method === 'Chi-squared' || method === 'Enright') {
		const { tt } = validPairs(times ?? [], values ?? []);
		const dt = samplingStep(tt);
		const fine = fineBinNotice({ binSize, dt, length, period, method, hours });
		// The fine-bin notice already gives the spacing the spectrum really has.
		out.push(fine || periodStepNotice({ periodStep, binSize, dt, method, hours }));
	}
	if (method === 'Chi-squared' && trend) out.push(trendNotice(times, values));
	if (method === 'Lomb-Scargle') out.push(lsGridNotice(lsOversampling));
	return out.filter(Boolean);
}

// ========== Main Calculation Function ==========

/** Population (n-divisor) variance, Kahan-summed; NaN for an empty array. */
function populationVariance(values) {
	if (!values.length) return NaN;
	const m = kahanMean(values);
	const acc = new KahanSum();
	for (const v of values) acc.add((v - m) * (v - m));
	return acc.value / values.length;
}

export function runPeriodogramCalculation(params, onProgress) {
	let out = { x: [], y: [], threshold: [], pvalue: [], df: [] };
	let lsStats = null;
	// The red-noise background per period (Lomb-Scargle with background 'red' only).
	let redNoise = null;
	const binned = params.method === 'Chi-squared' || params.method === 'Enright';
	// The binned series (binnedSeries): valid pairs only (a NaN last x makes binData's
	// while(true) loop never break, and a null y would be averaged into its bin as a zero),
	// binned at binSize, or (Enright only) at the sampling step and phase-folded when binSize
	// is finer than the data.
	let series = null;
	// The bin the method folds at: the requested one, except Chi-squared with a bin finer than
	// the data, which folds at the sampling step (chiSquaredBinSize).
	const binSize =
		params.method === 'Chi-squared'
			? chiSquaredBinSize(validPairs(params.xData ?? [], params.yData ?? []).tt, params.binSize)
			: params.binSize;

	if (params.method === 'Chi-squared') {
		if (!params.yData) {
			return { x: [], y: [], threshold: [], pvalue: [], df: [] };
		}
		series = binnedSeries(params.xData, params.yData, binSize);
		if (series.data.length === 0) {
			return { x: [], y: [], threshold: [], pvalue: [], df: [] };
		}
	} else if (params.method === 'Enright') {
		const ok = params.xData && params.yData && params.xData.length >= 2 && params.yData.length >= 2;
		series = ok
			? binnedSeries(params.xData, params.yData, params.binSize, { phaseFold: true })
			: { data: [], flat: false, phaseStep: null, tt: [] };
	}

	const gridDec = gridDecimals(params.periodMin, params.periodSteps);
	const requested = makeSeqArray(params.periodMin, params.periodMax, params.periodSteps).map((v) =>
		roundGridValue(v, gridDec)
	);
	// The binned methods evaluate each distinct fold once, at the period it actually tests
	// (see foldGrid); Lomb-Scargle evaluates the requested periods plus whatever its peaks need
	// (lombScargleGrid).
	let periods;
	let lsOversampling = NaN;
	// Lomb-Scargle: twice the sampling interval, the (pseudo-)Nyquist period (NaN when the
	// sampling step is unknown).
	let lsNyquistPeriod = NaN;
	const { tt } = validPairs(params.xData ?? [], params.yData ?? []);
	let lo = Infinity;
	let hi = -Infinity;
	for (const v of tt) {
		const n = Number(v); // Number-ok: validPairs keeps only usable values
		if (n < lo) lo = n;
		if (n > hi) hi = n;
	}
	if (binned) {
		periods = foldGrid(requested, binSize, params.periodMin, params.periodMax, {
			span: hi - lo,
			nObs: tt.length
		}).periods;
	} else {
		lsNyquistPeriod = 2 * samplingStep(tt);
		const grid = lombScargleGrid(requested, hi - lo, {
			nyquistPeriod: lsNyquistPeriod,
			nObs: tt.length
		});
		periods = grid.periods;
		lsOversampling = grid.oversampling;
	}
	const frequencies = periods.map((p) => 1 / p);

	const power = new Array(periods.length);
	const threshold = new Array(periods.length);
	const pvalue = new Array(periods.length);
	// Effective chi-square df per period (Chi-squared method only; NaN otherwise).
	// Exposed so callers and the parity fixtures can verify that the statistic,
	// threshold and p-value all used the SAME df.
	const dfOut = new Array(periods.length).fill(NaN);

	if (params.method === 'Chi-squared') {
		const { data, flat: chiFlat, phaseStep } = series;
		const avgAll = kahanMean(data);

		// Calculate denominator using Kahan summation
		const denomAcc = new KahanSum();
		for (let i = 0; i < data.length; i++) {
			// isNaN-ok: binData output (number, or NaN for an empty bin) — never null.
			if (!isNaN(data[i])) {
				const diff = data[i] - avgAll;
				denomAcc.add(diff * diff);
			}
		}

		for (let p = 0; p < periods.length; p++) {
			// power and df come out of ONE fold: df is the EFFECTIVE bins-per-period
			// (non-empty columns) minus 1, not round(period/binSize) - 1, so that the
			// statistic, the threshold and the p-value all key off the same chi-square
			// null even when binSize is smaller than the sampling interval and most
			// bins are empty. With no empty bins the two df conventions coincide.
			const { power: qp, df } = calculateChiSquaredPower(
				data,
				foldColumns(data.length, periods[p], binSize, phaseStep),
				avgAll,
				denomAcc.value,
				chiFlat
			);
			if (!(df >= 1) || !Number.isFinite(qp)) {
				power[p] = NaN;
				threshold[p] = NaN;
				pvalue[p] = NaN;
				dfOut[p] = NaN;
			} else {
				power[p] = qp;
				dfOut[p] = df;
				// Upper tail computed directly (SPEC-14): 1 - CDF underflows to exactly 0 for a
				// strong rhythm (Qp 470.9 on 23 df gave 0; the tail is 3.9e-85), and that 0 went
				// to the CSV export and to any FDR step downstream.
				pvalue[p] = chisqSf(qp, df);
			}

			if (onProgress && p % 10 === 0) {
				onProgress(p, periods.length);
			}
		}

		// Sidak family size M = the number of DISTINCT folds that produced a
		// statistic. `periods` is already one entry per fold (see foldGrid), so
		// repeated trial periods that share a fold are one test, not several;
		// counting them made the line too high (0-0.2% false positives on white
		// noise at a nominal 5%). Folds with no statistic (df < 1) were not tested.
		const nTests = dfOut.filter((df) => df >= 1).length;
		const correctedAlpha = Math.pow(1 - params.chiSquaredAlpha, 1 / nTests);
		for (let p = 0; p < periods.length; p++) {
			if (!(dfOut[p] >= 1)) continue;
			// Sidak-corrected UPPER-tail quantile: correctedAlpha is the per-fold
			// CONFIDENCE level (1 - alpha)^(1/M), so the quantile is evaluated at
			// correctedAlpha directly. Passing 1 - correctedAlpha (as this once did)
			// lands on the LOWER tail, drawing the line below the noise floor so
			// nearly every period looked significant. Mirrored in
			// tools/ancir_runtime.py and tools/ancir_runtime.R; the
			// pure-chisq-periodogram-threshold parity fixture pins all three.
			threshold[p] = quantile_chisq(correctedAlpha, dfOut[p]);
		}
	} else if (params.method === 'Lomb-Scargle') {
		const powers = calculateLombScarglePower(params.xData, params.yData, frequencies, onProgress);
		// The sample count and the population variance of the sample times, which the peak's
		// family-wise p (Baluev 2008: periodogramPeak.js lombScargleFamilywiseP) needs.
		const { tt } = validPairs(params.xData ?? [], params.yData ?? []);
		lsStats = {
			nObs: tt.length,
			timeVar: populationVariance(tt.map(Number)),
			// Grid points per peak width (lombScargleGrid); below 1 the grid can miss a peak.
			lsOversampling
		};
		// Background 'red' (the default for a new series or node): the record's AR(1)
		// persistence and the power AR(1) noise with it is expected to give at each period, at
		// these sample times
		// (lombScargleSignificance.js: REDFIT, Schulz and Mudelsee 2002). Flat data has no
		// spectrum to compare, so no background.
		const red = params.background === 'red' && !isFlatSeries(params.yData ?? []);
		if (red) {
			const { yy } = validPairs(params.xData ?? [], params.yData ?? []);
			const times = tt.map(Number);
			const ar1 = lsAr1Persistence(times, yy.map(Number));
			// Not below the Nyquist period: there a period is an alias of a longer one and the
			// expected power is that longer period's (lombScargleSignificance.js header).
			redNoise = lsRedNoiseExpected(times, frequencies, ar1, {
				degenerateBasis: LS_DEGENERATE_BASIS,
				nyquistPeriod: lsNyquistPeriod
			});
			lsStats.ar1 = ar1;
			lsStats.redNoiseFromPeriod = lsNyquistPeriod;
		}
		for (let p = 0; p < periods.length; p++) {
			power[p] = powers[p];
			// Lomb-Scargle/Enright have no analytic significance line here. Emit NaN
			// (not undefined) so `threshold`/`pvalue` stay numeric and index-aligned
			// with `x`/`y` after the NaN strip below; callers reading pvalue[peak]
			// then get NaN instead of undefined.
			threshold[p] = NaN;
			pvalue[p] = NaN;
		}
	} else if (params.method === 'Enright') {
		const powers = calculateEnrightPower(series, periods, params.binSize, onProgress);
		for (let p = 0; p < periods.length; p++) {
			power[p] = powers[p];
			threshold[p] = NaN;
			pvalue[p] = NaN;
		}
	}

	// Remove NaN values
	const idxsToRemove = [];
	for (let i = 0; i < power.length; i++) {
		// isNaN-ok: power/periods are computed numbers, never null.
		if (isNaN(power[i]) || isNaN(periods[i])) {
			idxsToRemove.push(i);
		}
	}

	out = {
		x: periods.filter((v, i) => !idxsToRemove.includes(i)),
		y: power.filter((v, i) => !idxsToRemove.includes(i)),
		threshold: threshold.filter((v, i) => !idxsToRemove.includes(i)),
		pvalue: pvalue.filter((v, i) => !idxsToRemove.includes(i)),
		df: dfOut.filter((v, i) => !idxsToRemove.includes(i)),
		...(redNoise ? { redNoise: redNoise.filter((v, i) => !idxsToRemove.includes(i)) } : {}),
		...(lsStats ?? {}),
		// The sampling step a binned method phase-folded at, when binSize was finer than the
		// data (binnedSeries); absent otherwise. fineBinNotice reads it.
		...(series?.phaseStep ? { foldStep: series.phaseStep } : {})
	};

	return out;
}
