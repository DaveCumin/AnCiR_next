// @ts-nocheck
import { mean } from '$lib/components/plotbits/helpers/wrangleData.js';
import { validPairs } from './validPairs.js';
import { samplingStep } from './samplingInterval.js';
import { normalQuantile } from './qq.js';

/**
 * How each lag's sum of products is normalised (the `normalization` option of
 * computeAutocorrelation).
 *  - 'pairs' (the default, and every correlogram before the choice existed): over the pairs
 *    behind that lag, r_k = [sum / count_k] / c_0 with c_0 the variance (n divisor). On evenly
 *    spaced data count_k = N - k, the "unbiased" autocovariance normalisation. Long lags are
 *    not shrunk, so a rhythm's later peaks stay near its first.
 *  - 'biased': the standard sample ACF, r_k = [sum / N] / c_0 (Box and Jenkins; Chatfield,
 *    The Analysis of Time Series, Sect. 4.1; what R's acf() and MATLAB's autocorr() report).
 *    Equal to 'pairs' times count_k / N, so its peaks are lower by (N - k) / N: lag 24 h of 5
 *    days of hourly data reads 0.8 of the 'pairs' value. Use it to compare with those tools.
 *    On unevenly sampled data (the slotted estimator) it is the slot's sum over N * c_0.
 * Mirrored in tools/ancir_runtime.py and tools/ancir_runtime.R (compute_autocorrelation).
 */
export const ACF_NORMALIZATIONS = ['pairs', 'biased'];

/**
 * The most lags a correlogram is given, per valid sample: at most ACF_MAX_LAGS_PER_SAMPLE * n
 * lags for n samples, the shortest ones.
 *
 * The lag count is (max lag or time span) / dt, with dt the typical (median) step, and
 * nothing else bounds it on unevenly spaced data. One time far from the rest (a mistyped
 * year in one row of 1-min data, an epoch-0 row) stretched the span by a factor of millions
 * and asked for tens of millions of lags; a span that overflows, or a median step that is
 * tiny against the span (times 0, 1e-300, 2e-300, 1), asked for an infinite or astronomical
 * number, and the function did not return.
 *
 * Why n times a constant: n samples at their typical step cover about n steps, so span / dt
 * over n says how much of the record is empty. Evenly spaced data never has more than n - 1
 * lags (the index-shift path, which this cap therefore never reaches, at any length). Data in
 * bursts has span / dt = n / (the share of the record that holds data): a logger on for one
 * minute in every hour is at 60, one hour a week at 168. At 1000 the data fill under a
 * thousandth of the span, a ratio no recording made on a schedule comes near, so no existing
 * result changes: the largest ratio in the parity fixtures, the demos and the 1,500 seeded
 * cases of correlogram.identity.test.js is 120 (a synthetic burst series of 5 samples). One
 * stray time puts it far higher: in 2,000 rows of 1-min data, a row a year away is at 260
 * (still computed in full), a year mistyped as 2206 at 48,000 and an epoch-0 row at 14,000.
 *
 * When the cap is reached the lags do not run to the cap: they stop at the furthest pair of
 * samples that lies inside it, which for one stray time is the span of the rest of the record
 * (its 1,999 lags), and a warning says so (ACF_WARNINGS.lagsLimited).
 *
 * It bounds the size of the result, not the work: the time-pair scan visits each pair of
 * samples once, whatever the number of lags.
 * Mirrored in tools/ancir_runtime.py and tools/ancir_runtime.R (ACF_MAX_LAGS_PER_SAMPLE).
 */
export const ACF_MAX_LAGS_PER_SAMPLE = 1000;

/**
 * What computeAutocorrelation says (its `warnings`, present only when there is one) when it
 * could not use the times as given. The same sentences in the Python and R ports.
 */
export const ACF_WARNINGS = Object.freeze({
	// The lag count reached ACF_MAX_LAGS_PER_SAMPLE * n.
	lagsLimited:
		'One or more times are far from the rest, so the lags were limited. Check the time column for a mistyped value.',
	// Rows out of time order: sorted by time first (stable: rows at the same time keep their order).
	sorted: 'The times were not in order, so the rows were sorted by time first.',
	// A time of +/- Infinity is not missing by the house rule (isInvalidValue), but it has no
	// place on a lag axis: the row is left out.
	nonFinite: 'Rows whose time is not a finite number were left out.'
});

/**
 * Compute the autocorrelation function of a 1-D signal sampled at `times`.
 *
 * Uses a fast index-based path when sampling is approximately uniform (within
 * 10% of the median dt) and a slower time-pair path otherwise.
 *
 * The time-pair path is the slotted estimator for unevenly sampled series: every product of
 * two mean-removed samples is dropped into the lag slot its time separation falls in, and a
 * slot's correlation is the mean of its products over the variance. This is the discrete
 * correlation function of Edelson and Krolik (1988, ApJ 333:646), which Rehfeld et al. (2011,
 * "Comparison of correlation analysis techniques for irregularly sampled time series",
 * Nonlinear Processes in Geophysics 18:389-404, doi:10.5194/npg-18-389-2011, Sect. "Correlation
 * slotting", Eqs. 10-11 and Table 1) write as a rectangular kernel b_k that keeps a pair when
 * its separation lies within half a slot of k * dt. These rules make it well defined:
 *
 *   1. Lag 0 is exactly 1, on both paths. A normalised autocorrelation is 1 at zero lag by
 *      definition. The slot around 0 holds each sample's pairing with itself (the product
 *      (y_i - mean)^2, whose mean over all i IS the variance, so 1) and any distinct pairs
 *      closer than half a step. Those near-zero pairs estimate the correlation at a small
 *      NON-zero lag, not at 0, and pull the slot away from 1. The old code left the
 *      self-pairs out and averaged only those near pairs: the fixture
 *      plot-correlogram-upper-median (step 2 h) read -0.142 at lag 0 from three pairs exactly
 *      1 h apart. So lag 0 is reported as 1 and the near-zero, non-self pairs
 *      (separation below half a step) are not used at any lag. On the index-shift path the
 *      sum-over-variance is 1 up to rounding (2 ulp off on some windows); it is set exactly.
 *   2. Slots are HALF-OPEN: lag k (k >= 1) takes the separations d with
 *      (k - 1/2) * dt <= d < (k + 1/2) * dt, so a pair exactly on a boundary is counted in
 *      one lag, the upper one, never in two. Rehfeld et al. state the window both ways (a
 *      strict "< 1/2" in Eq. 11, "d <= h/2" in Table 1); only a half-open window gives every
 *      pair exactly one slot.
 *   3. On evenly spaced data every separation is a whole number of steps, so rules 1 and 2
 *      change nothing there except lag 0 (see correlogram.evenSpacing.svelte.test.js).
 *   4. A slot that holds no pair has no estimate: its correlation is NaN (missing), not 0.
 *      The slotted estimator is a ratio over the pairs in the slot (Rehfeld et al., Eq. 10),
 *      so with no pairs its denominator is zero and it is undefined. An r = 0 there is a
 *      number the data never gave, and it misled the peak search: on 0.25 / 0.75 h spacing
 *      (median step 0.25 h, so every k + 0.5 h slot is empty) the first empty slot in the
 *      trough read as the return to non-negative, and a 24 h rhythm reported its period as
 *      6.5 h with r = 0. The plot leaves a gap there, the peak search skips it, and the CSV
 *      export writes a blank cell.
 *   5. The lag window is set in hours, not samples: by default it ends at half the recording
 *      span, on both paths (see the comment at the cap below).
 *
 * Edelson and Krolik's original paper was not available to check here; the rules above rest on
 * Rehfeld et al.'s description of it and on the definition of the normalised autocorrelation.
 * The Python and R ports (tools/ancir_runtime.py, tools/ancir_runtime.R) follow the same
 * rules, pinned by the parity fixtures plot-correlogram-{upper-median,boundary-pair,
 * near-zero-pairs,empty-slots}.
 *
 * @param {number[]} times      - Sample times (hours).
 * @param {number[]} values     - Signal values aligned to `times`.
 * @param {number|null} binSize - Lag bin width (hours); null = derive from data spacing.
 * @param {number|null} maxLag  - Maximum lag (hours); null = half the recording span,
 *                               (last valid time - first) / 2. Capped at the span.
 * @param {number}      minLag  - Minimum lag (hours); defaults to 0. Lags below this are dropped.
 * @param {{normalization?: 'pairs'|'biased'}} [options] - see ACF_NORMALIZATIONS ('pairs'
 *                               by default; anything else unknown is 'pairs').
 *
 * With binSize null the lag step is the median spacing, refined to samplingStep (the mean of
 * the spacings within 10% of the median, so it is always within 10% of it): stored times are
 * rounded (10-min data as 0.1667 h steps), and the rounded median made every lag k * 0.1667 h,
 * 0.03 h past the true lag by 168 h, where samplingStep gives k / 6 h to ~1e-7. It was only
 * taken within 1% of the median, so 1-min data written to 3 dp (median gap 0.017 h, 2% off)
 * kept the rounded step and every lag was 2% long (a 24 h peak read 24.5 h).
 *
 * `peakLag` / `peakCorrelation` are the dominant period, via findAutocorrelationPeak
 * below (one implementation, reachable either from here or directly).
 * `counts` holds the pairs behind each lag (n at lag 0) and `n` the valid samples; the plot's
 * significance band (correlogramBand) and the band a peak must clear (`peakBound`,
 * autocorrelationPeakBound) are built from them.
 * `warnings` (ACF_WARNINGS) is present only when the times could not be used as given: rows
 * with a non-finite time left out, rows sorted by time, the lag count capped
 * (ACF_MAX_LAGS_PER_SAMPLE). Callers show them where they show their other warnings.
 * @returns {{ lags: number[], correlations: number[], counts: number[], n: number, dt: number, peakBound: number[], peakLag: number, peakCorrelation: number, warnings?: string[] }}
 */
export function computeAutocorrelation(
	times,
	values,
	binSize = null,
	maxLag = null,
	minLag = 0,
	{ normalization = 'pairs' } = {}
) {
	const biased = normalization === 'biased';
	if (
		!times ||
		!values ||
		times.length < 2 ||
		values.length < 2 ||
		times.length !== values.length
	) {
		return { lags: [], correlations: [], dt: 1 };
	}

	// validPairs, not a bare isNaN: nulls would be correlated as zeros. See utils/validPairs.js.
	const { indices: validIndices } = validPairs(times, values);

	if (validIndices.length < 2) {
		return { lags: [], correlations: [], dt: 1 };
	}

	let t = validIndices.map((i) => times[i]).filter((val) => val != null);
	let y = validIndices.map((i) => values[i]).filter((val) => val != null);

	// The rest of the function needs finite times in non-decreasing order: the step is the
	// median of the successive differences, the span is last minus first, and the time-pair
	// scan stops at the first pair past a slot. Rows out of order used to give an answer that
	// depended on the row order (often none at all: a non-positive median step), and an
	// infinite time an infinite lag count. So non-finite times are left out and the rows are
	// sorted by time, each value kept with its time, and both are said (ACF_WARNINGS). Finite
	// times already in order are not touched, so their result is the same to the last bit.
	const warnings = [];
	const withWarnings = (result) => (warnings.length ? { ...result, warnings } : result);
	// The times as numbers (a valid time may be a numeric string), for the order here and the
	// time-pair scan below.
	let tn = t.map((v) => Number(v)); // Number-ok: t holds only the rows validPairs kept
	let finiteTimes = true;
	let inOrder = true;
	for (let i = 0; i < tn.length && (finiteTimes || inOrder); i++) {
		if (!Number.isFinite(tn[i])) finiteTimes = false;
		else if (i > 0 && tn[i] < tn[i - 1]) inOrder = false;
	}
	if (!finiteTimes || !inOrder) {
		const keep = [];
		for (let i = 0; i < tn.length; i++) if (Number.isFinite(tn[i])) keep.push(i);
		if (keep.length < tn.length) warnings.push(ACF_WARNINGS.nonFinite);
		let sorted = true;
		for (let k = 1; sorted && k < keep.length; k++) {
			if (tn[keep[k]] < tn[keep[k - 1]]) sorted = false;
		}
		if (!sorted) {
			// Array.prototype.sort is stable: rows at the same time keep their order.
			const num = tn;
			keep.sort((a, b) => num[a] - num[b]);
			warnings.push(ACF_WARNINGS.sorted);
		}
		const tIn = t;
		const yIn = y;
		const tnIn = tn;
		t = keep.map((i) => tIn[i]);
		y = keep.map((i) => yIn[i]);
		tn = keep.map((i) => tnIn[i]);
		if (t.length < 2) return withWarnings({ lags: [], correlations: [], dt: 1 });
	}

	const n = y.length;

	let dt;
	if (binSize != null) {
		dt = binSize;
	} else {
		const diffs = [];
		for (let i = 1; i < t.length; i++) diffs.push(t[i] - t[i - 1]);
		diffs.sort((a, b) => a - b);
		dt = diffs[Math.floor(diffs.length / 2)];
		const step = samplingStep(t);
		if (step > 0 && Math.abs(step - dt) <= 0.1 * dt) dt = step;
	}

	// A non-time / non-monotonic X axis gives a non-positive or non-finite sample
	// spacing (median diff <= 0, or binSize=0), which makes the lag counts below
	// Infinite/negative/NaN. Autocorrelation is undefined there; bail cleanly.
	if (!Number.isFinite(dt) || dt <= 0) {
		return withWarnings({ lags: [], correlations: [], dt: 1 });
	}

	// Rule 5: the lag window is set by TIME, not by the sample count. The default reaches half
	// the recording span, (last - first) / 2, on both paths. Chatfield (The Analysis of Time
	// Series) advises reading an autocorrelogram only out to about N/4 to N/2, as the long lags
	// rest on few pairs; that N counts samples because his series are evenly spaced. Here the
	// spacing may be uneven, so the cap is half the span in hours: an n / 2 cap in STEPS
	// stopped 0.25 / 0.75 h data (median step 0.25 h) at a quarter of the span, 18 h of a
	// 3-day record, before its 24 h peak. On evenly spaced data the span is (n - 1) steps, so
	// the default is floor((n - 1) / 2) steps, which is what the old min(span / 2, n / 2)
	// already gave there. A user max lag wins over the default, up to the span itself (no
	// pair is further apart than that); on the index-shift path also below n shifts.
	const span = t[t.length - 1] - t[0];
	const maxLagTime = maxLag ? maxLag : span / 2;
	const minLagTime = Number.isFinite(minLag) && minLag > 0 ? minLag : 0;

	if (minLagTime >= maxLagTime) {
		return withWarnings({ lags: [], correlations: [], dt });
	}

	// The lag window in steps, snapped by 5% of a step: dt is measured from the times, which
	// are stored rounded, so it is off by up to (rounding / span) relative and 72 steps can be
	// 72.0025 (10-min data written to 2 dp). A plain floor dropped the max lag (30 h on hourly
	// data stored as 1000.13, 1001.13, ... h) and a ceil dropped the min lag. 5% of a step is
	// the most rounding the analyses absorb (binOrigin's ON_GRID_TOL).
	const SNAP = 0.05;
	let nLags = Math.min(Math.floor(maxLagTime / dt + SNAP), Math.floor(span / dt + SNAP));
	const startLagIdx = Math.ceil(minLagTime / dt - SNAP);

	const yMean = mean(y);
	const yVariance = y.reduce((sum, val) => sum + (val - yMean) ** 2, 0) / n;

	if (yVariance === 0) {
		return withWarnings({ lags: [], correlations: [], dt });
	}

	const lags = [];
	const correlations = [];
	// The pairs behind each lag's estimate (n at lag 0): the (N - k) band and the Bartlett
	// band's N-normalised correlations (correlogramBand below) are built from them.
	const counts = [];
	// The correlations at the positive lags BELOW a min lag: not part of the correlogram, read
	// only by the peak rule (findAutocorrelationPeak `prior`), which needs to know what the
	// correlogram did before the window opened.
	const priorCorrelations = [];
	const firstLagIdx = startLagIdx > 1 ? 1 : startLagIdx;

	const isUniform = (diffs) => {
		if (!diffs || diffs.length === 0) return false;
		const median = diffs[Math.floor(diffs.length / 2)];
		const maxDev = diffs.reduce((m, d) => Math.max(m, Math.abs(d - median)), 0);
		return maxDev < median * 0.1;
	};

	const timeDiffs = [];
	for (let i = 1; i < t.length; i++) timeDiffs.push(t[i] - t[i - 1]);
	timeDiffs.sort((a, b) => a - b);

	if (isUniform(timeDiffs)) {
		// Rule 5: a shift of n samples or more has no pairs (reachable when a near-uniform
		// spacing makes span / dt exceed n - 1).
		nLags = Math.min(nLags, n - 1);
		for (let lag = firstLagIdx; lag <= nLags; lag++) {
			// Rule 1: lag 0 is 1 by definition, not sum / (n * var) with its rounding.
			if (lag === 0) {
				lags.push(0);
				correlations.push(1);
				counts.push(n);
				continue;
			}
			let sum = 0;
			let count = 0;
			for (let i = 0; i < n - lag; i++) {
				// isNaN-ok: y is built from validPairs + an explicit != null filter above.
				if (!isNaN(y[i]) && !isNaN(y[i + lag])) {
					sum += (y[i] - yMean) * (y[i + lag] - yMean);
					count++;
				}
			}
			// Rule 4 (unreachable here, as lag <= n - 1 always leaves a pair; kept for symmetry).
			const correlation = count > 0 ? sum / ((biased ? n : count) * yVariance) : NaN;
			if (lag < startLagIdx) {
				priorCorrelations.push(correlation);
				continue;
			}
			lags.push(lag * dt);
			correlations.push(correlation);
			counts.push(count);
		}
	} else {
		// The time-pair (slotted) scan. Each pair of samples is visited once and its product
		// added to the slot its separation falls in, so the work is the number of pairs within
		// the lag window plus the number of lags. The scans before it went through the
		// samples once per lag (first from j = i + 1, O(n^3) in all; then with a two-pointer
		// start, O(n) per lag), which is what made a long, mostly empty lag list (one stray
		// time) take hours.
		//
		// The result is the same to the last bit as those scans gave (pinned against the
		// first of them by correlogram.identity.test.js), because for every slot the same
		// pairs are summed in the same order, i rising then j rising:
		//  - which slot: lag k took d with lo_k <= d < hi_k, lo_k = (k - 0.5) * dt and
		//    hi_k = (k + 0.5) * dt as computed. hi_k and lo_(k+1) are the same double (k + 0.5
		//    is exact), and lo_k never falls as k rises, so the slots tile the separations from
		//    lo_1 up and a pair has exactly one k. slotOf finds it from the rounded quotient
		//    d / dt and then settles it with those same two comparisons.
		//  - which pairs: the times are in non-decreasing order here (sorted above), so
		//    t[j] - t[i] never falls as j rises, and the scan over j stops at the first pair
		//    at or past the last slot's upper edge, as the per-lag scans did.
		const slotOf = (d) => {
			let k = Math.floor(d / dt + 0.5);
			while (d >= (k + 0.5) * dt) k++;
			while (d < (k - 0.5) * dt) k--;
			return k;
		};
		// The hard cap on the lag count (ACF_MAX_LAGS_PER_SAMPLE; written so an infinite or
		// NaN count is caught too). The index-shift path needs none: it never has more than
		// n - 1 lags. When the cap is reached the lags stop at the furthest pair of samples
		// inside it, so the correlogram does not end in an empty stretch up to the cap: with one
		// stray time that is the span of the rest of the record. One pass, the times being in
		// order: for each j, the earliest i still within the cap.
		const maxLags = ACF_MAX_LAGS_PER_SAMPLE * n;
		if (!(nLags <= maxLags)) {
			warnings.push(ACF_WARNINGS.lagsLimited);
			const capHi = (maxLags + 0.5) * dt;
			let furthest = 0;
			for (let j = 1, i = 0; j < n; j++) {
				while (i < j && !(tn[j] - tn[i] < capHi)) i++;
				if (i < j && tn[j] - tn[i] > furthest) furthest = tn[j] - tn[i];
			}
			nLags = slotOf(furthest);
		}
		const sums = new Float64Array(nLags + 1);
		const pairCounts = new Float64Array(nLags + 1);
		const lastHi = (nLags + 0.5) * dt;
		for (let i = 0; i < n; i++) {
			for (let j = i + 1; j < n; j++) {
				const timeDiff = tn[j] - tn[i];
				if (!(timeDiff < lastHi)) break;
				const k = slotOf(timeDiff);
				// Rule 1: the near-zero, non-self pairs (below lo_1) are not used at any lag.
				if (k < 1) continue;
				// isNaN-ok: y is built from validPairs + an explicit != null filter above.
				if (!isNaN(y[i]) && !isNaN(y[j])) {
					sums[k] += (y[i] - yMean) * (y[j] - yMean);
					pairCounts[k]++;
				}
			}
		}
		for (let lagIdx = firstLagIdx; lagIdx <= nLags; lagIdx++) {
			// Rule 1: lag 0 is 1 by definition.
			if (lagIdx === 0) {
				lags.push(0);
				correlations.push(1);
				counts.push(n);
				continue;
			}
			// Rule 2: the half-open slot [(k - 1/2) dt, (k + 1/2) dt), filled above.
			const sum = sums[lagIdx];
			const count = pairCounts[lagIdx];
			// Rule 4: an empty slot is missing, not r = 0.
			const correlation = count > 0 ? sum / ((biased ? n : count) * yVariance) : NaN;
			if (lagIdx < startLagIdx) {
				priorCorrelations.push(correlation);
				continue;
			}
			lags.push(lagIdx * dt);
			correlations.push(correlation);
			counts.push(count);
		}
	}

	const acf = { lags, correlations, counts, n, dt, normalization: biased ? 'biased' : 'pairs' };
	// The peak must clear the family-wise white-noise band at its lag (ACF_PEAK_BAND).
	const peakBound = autocorrelationPeakBound(acf);
	const peak = findAutocorrelationPeak(lags, correlations, peakBound, priorCorrelations);
	const ri = rhythmicityIndex(lags, correlations);
	return withWarnings({
		...acf,
		priorCorrelations,
		peakBound,
		peakLag: peak?.lag ?? NaN,
		peakCorrelation: peak?.correlation ?? NaN,
		rhythmicityIndex: ri?.ri ?? NaN,
		rhythmicityIndexLag: ri?.lag ?? NaN
	});
}

/**
 * Dowse's rhythmicity index (RI): the height of the THIRD peak of the correlogram, counting
 * the peak at lag 0 as the first (Levine et al. 2002; Dowse 2007, Methods Mol
 * Biol 362:29-45, p. 40, doi:10.1007/978-1-59745-257-1_2). A peak is the maximum of a positive
 * lobe, a run of r > 0 between zero crossings, so wiggles inside a lobe never count; a
 * non-finite r ends a lobe. Only runs above zero count: a cycle whose peak stays below zero (a
 * weak or irregular rhythm near one period) is skipped and a later lobe is taken, which can read
 * a higher RI than the cycle-by-cycle decay would suggest. Ties go to the smaller lag. As Dowse's methods take it (the MiMB
 * 362 replication's dowse_methods.py `third_peak`).
 *
 * For a rhythm of period tau the third peak sits near lag 2 tau, so the RI is the correlation
 * two cycles on: it falls with noise and with an unstable period, and Dowse calls a record
 * with RI below 2 / sqrt(N) arrhythmic (Note 8; the Correlogram plot's 'white' band, at
 * 1.96 / sqrt(N), is that line).
 * It is NOT `peakCorrelation` (findAutocorrelationPeak), the first peak after lag 0.
 *
 * Needs the correlogram from lag 0 (a min lag above 0 cuts off the first lobe, so its peaks
 * cannot be counted): null then, and when there is no third lobe.
 *
 * @param {number[]} lags
 * @param {number[]} correlations
 * @returns {{ri:number, lag:number, index:number}|null}
 */
export function rhythmicityIndex(lags, correlations) {
	const n = Math.min(lags?.length ?? 0, correlations?.length ?? 0);
	if (!n || lags[0] !== 0) return null;
	let lobes = 0;
	for (let i = 0; i < n; ) {
		if (!(correlations[i] > 0)) {
			i++;
			continue;
		}
		let best = i;
		let j = i;
		while (j < n && correlations[j] > 0) {
			if (correlations[j] > correlations[best]) best = j;
			j++;
		}
		lobes++;
		if (lobes === 3) return { ri: correlations[best], lag: lags[best], index: best };
		i = j;
	}
	return null;
}

/**
 * The band an autocorrelation peak must clear to count as a rhythm (autocorrelationPeakBound
 * builds it): a FAMILY-WISE, one-sided white-noise band at each lag,
 *
 *     'pairs'  normalisation:  z_fw / sqrt(c_k)
 *     'biased' normalisation:  z_fw * sqrt(c_k) / N
 *     z_fw = the upper normal quantile of 1 - level^(1/m)        (acfPeakZ)
 *
 * with c_k the pairs behind lag k (N - k on evenly spaced data; the pairs in the slot on uneven
 * data), N the valid samples and m the number of lags searched (the correlogram's positive lags
 * that have an estimate).
 *
 * Why each part:
 *  - Its null is white noise, "no correlation at all", which is the question "is there a
 *    rhythm". Bartlett's band (a new plot's default) is the wrong test here: its null at lag k
 *    is "correlated up to lag k - 1 only", so a strong rhythm's own correlation over its first
 *    period widens the band at its period (a clean 24 h cosine over 4 days, standard ACF:
 *    r = 0.72 at 23 h, Bartlett 0.79; in 200 simulated 4-day records of a 24 h cosine of
 *    amplitude 2 in unit white noise, Bartlett kept 3 peaks).
 *  - Per lag, because under that null the variance of r_k is about 1 / c_k for the 'pairs'
 *    estimate (the mean of c_k products over the variance) and c_k / N^2 for the 'biased' one
 *    (the same sum over N). The flat 1 / sqrt(N) used until 2026-12-13 is too narrow at long
 *    lags of the default 'pairs' estimate (half the pairs at the last default lag, so a band
 *    1.41 times too narrow there). The two forms are one test: 'biased' r is 'pairs' r times
 *    c_k / N, and so is its band, so a series has the same peak under either normalisation.
 *  - Family-wise, because the search looks at every lag: with a per-lag 95% band, white noise
 *    crossed it somewhere in the window in most series, and the old rule reported a peak in 8
 *    to 12% of white-noise series (7 days hourly 0.120, 15 min 0.105, 3 days 0.090, 14 days
 *    0.077; 400 series each). The correction is Sidak's over the m lags, which are close to
 *    independent under the null; one-sided, because only a positive peak is a period.
 *    Measured on the same series with this band: 0.028, 0.050, 0.018, 0.052.
 *
 * Its limits, which are those of any white-noise null: red noise (an AR(1) process, a random
 * walk) is correlated with itself and still gives peaks (AR(1) with a 3 h time constant, 7 days:
 * a peak in 0.26 of hourly and 0.84 of 15 min series, 0.36 and 0.60 under the old rule), and short records lose power (a sine at
 * SNR 1 over 3 days of hourly data: found in 0.50, against 0.61 under the old band; over 7
 * days 1.00 against 0.87).
 *
 * Fixed, not the plot's chosen band, so a series has one peak wherever it is read (the plot,
 * Rhythmicity Analysis, Moving Analysis, the Python and R ports).
 */
export const ACF_PEAK_BAND = Object.freeze({ level: 0.95, familywise: true, sided: 'upper' });

/**
 * z_fw of ACF_PEAK_BAND: the one-sided normal quantile at which m independent lags all stay
 * below the band with probability `level` (Sidak), i.e. the upper quantile of the per-lag tail
 * 1 - level^(1/m). 1.645 for one lag, 3.02 for 40, 3.33 for 119, 3.61 for 336. The tail is
 * taken with expm1 so it keeps its digits when m is large. NaN without a lag to search.
 * @param {number} m  the lags searched
 * @param {number} [level]
 */
export function acfPeakZ(m, level = ACF_PEAK_BAND.level) {
	if (!(m >= 1)) return NaN;
	return -normalQuantile(-Math.expm1(Math.log(level) / m));
}

/**
 * The band of ACF_PEAK_BAND at each lag of `acf` (a computeAutocorrelation result, or its
 * { lags, correlations, counts, n, normalization }), aligned with `acf.lags`. A lag with no
 * pairs has no band (NaN), like its correlation. The family is the correlogram AS COMPUTED: a
 * reader that then looks at only some of its lags (the plot's visible range) keeps these
 * values, which is the conservative choice.
 * @param {{lags:number[], correlations:number[], counts?:number[], n?:number, normalization?:string}} acf
 * @returns {number[]}
 */
export function autocorrelationPeakBound(acf) {
	const lags = acf?.lags ?? [];
	const correlations = acf?.correlations ?? [];
	const counts = acf?.counts ?? [];
	const n = acf?.n ?? 0;
	let m = 0;
	for (let i = 0; i < lags.length; i++) {
		if (lags[i] > 0 && Number.isFinite(correlations[i])) m++;
	}
	const z = acfPeakZ(m);
	const biased = acf?.normalization === 'biased';
	return lags.map((_, i) => {
		const c = counts[i];
		if (!(c > 0) || !(n > 0)) return NaN;
		return biased ? (z * Math.sqrt(c)) / n : z / Math.sqrt(c);
	});
}

const fmtLag = (h) => (Math.abs(h) >= 10 ? h.toFixed(0) : Number(h.toPrecision(3)).toString());

/**
 * What the Correlogram plot and Rhythmicity Analysis say when findAutocorrelationPeak finds no
 * genuine peak: "No autocorrelation peak found: no rhythm detected in the searched lag range
 * (1 to 120 h)." The range is the correlogram's own non-zero lags.
 * @param {number[]} lags
 */
export function noAutocorrelationPeakNotice(lags) {
	let lo = Infinity;
	let hi = -Infinity;
	for (const l of lags ?? []) {
		if (!(l > 0) || !Number.isFinite(l)) continue;
		if (l < lo) lo = l;
		if (l > hi) hi = l;
	}
	const range = Number.isFinite(lo) ? ` (${fmtLag(lo)} to ${fmtLag(hi)} h)` : '';
	return `No autocorrelation peak found: no rhythm detected in the searched lag range${range}.`;
}

// Two lags whose correlation differs by less than this are a TIE, not a ranking:
// a perfectly periodic series lands on its repeat value to within a few ulps, so
// a raw `>` lets floating-point noise decide which repeat is reported.
const TIE = 1e-12;

/**
 * The peak of an autocorrelogram: the DOMINANT PERIOD of the series.
 *
 * This convention deliberately differs from the cross-correlogram's (see
 * utils/crossCorrelation.js, which takes the largest |r| and so is sign-blind).
 * Autocorrelation is not the same question:
 *
 *   - Lag 0 is exactly 1 by definition, so "largest |r|" would always answer 0
 *     and the reported number would carry no information at all.
 *   - A rhythm is ANTI-correlated with itself at half a period, so the largest
 *     |r| at a non-zero lag is typically r = -1 at P/2. That is the same single
 *     rhythm seen in antiphase, not a second finding, and reporting lag 12 for a
 *     24 h rhythm would be actively misleading. Sign-blindness is wrong here.
 *   - A rhythm also repeats at every MULTIPLE of its period, and this estimator
 *     normalises each lag by its own overlap count, so the long-lag correlations
 *     are computed from fewer and fewer pairs and drift ABOVE the ones at the
 *     fundamental (values over 1 are routine at lag 3P). A plain maximum over
 *     non-zero lags therefore reports 2P, 3P or the last lag in the window
 *     rather than the period: a 12 h rhythm sampled hourly for five days
 *     reported 36 h.
 *
 * So the peak is the first SUBSTANTIAL POSITIVE peak away from zero (one lobe,
 * not every local maximum), the usual reading of a circadian autocorrelogram's
 * period. It is the SECOND peak counting lag 0, so its r is NOT the rhythmicity
 * index of Levine et al. (2002, "Signal analysis of behavioral and molecular
 * cycles", BMC Neuroscience 3:1): RI is the height of the THIRD peak counting
 * lag 0 (about 2P), and their rhythmicity statistic RS is RI divided by the
 * 2/sqrt(N) confidence line. RS is not computed here: Levine filters the series
 * first and does not define a "peak" further, and exemplar study 41 showed RS
 * moving with both choices (every local maximum versus one peak per lobe).
 * Steps:
 *
 *   1. drop lag 0 and any non-finite correlation (an empty lag slot is skipped,
 *      it neither ends a lobe nor starts one);
 *   2. find where the correlogram first goes NEGATIVE (the trough at half a
 *      period). After it, every contiguous run of non-negative correlations is
 *      a candidate lobe, and the peak of a run is its largest correlation, ties
 *      within 1e-12 going to the smaller lag (the fundamental, never its echo).
 *      If the correlogram never comes back up (a trend: it falls through zero
 *      and stays down) there is no lobe and NO PEAK;
 *   3. with `bound` (computeAutocorrelation passes autocorrelationPeakBound, the
 *      family-wise white-noise band of ACF_PEAK_BAND), THE lobe is the first run
 *      whose peak lies above the band at its lag. A run that stays inside the
 *      band is passed over: noise recrosses zero near a zero crossing, and a
 *      second harmonic brings the correlogram back to zero at half the period,
 *      so a small non-negative run often comes before the lobe proper. No run
 *      above the band: NO PEAK (white noise dips and recovers at random, with
 *      runs that top out at r ~ 0.1). Without `bound` the first run is the lobe;
 *   4. if it never dips negative (a window narrowed by a min lag that starts on
 *      the rising flank, or a rhythm riding a trend), the lobe is everything
 *      after the first minimum the window shows (where the correlogram stops
 *      falling). A correlogram that only decays (a trend, red noise) has no
 *      minimum before the end and so NO PEAK. With `bound` the peak must lie
 *      above the band AND stand above the LOWEST correlation at any earlier lag
 *      by more than the band at the peak's lag (the rise condition): such a
 *      correlogram is far above a white-noise band at every lag, so height alone
 *      says nothing, and a noise wiggle on a slow decay (a trend plus white
 *      noise, read out to 48 h) would otherwise always be a "peak". "Any earlier
 *      lag" includes the lags BEFORE the window (`prior`): a min lag hides the
 *      trough at half a period, and judged on the window alone a 24 h rhythm
 *      read from 20 to 28 h rises by only half its correlation. For the same
 *      reason, when the correlogram already went negative before the window,
 *      step 2 has happened and the window is read as runs (steps 2 and 3), except
 *      that a run falling from the window's first lag, with a higher correlation
 *      at the lag before the window, is the far side of a lobe that peaked
 *      before the window and is passed over;
 *   5. it must be a genuine local maximum: some later lag in the window falls
 *      below it. A lobe still rising at the window's end has not peaked (the
 *      period, if any, lies beyond the searched range): NO PEAK. The run need
 *      not return below zero inside the window (a 24 h peak read out to 30 h
 *      counts).
 *
 * History. Until 2026-12-07 steps 2, 4 and 5 fell back to the largest correlation
 * over the non-zero lags and there was no band, so a series with no rhythm still
 * reported a period (lag 1 for a trend, a few hours for white noise). From then
 * until 2026-12-13 the lobe was the FIRST non-negative run whatever its size,
 * tested against a flat 1.96 / sqrt(N): a blip before the true lobe was taken as
 * the lobe, failed the band, and the real peak was never examined. A noise-free
 * cos(x) + cos(2x) reported a peak at 5 of 16 phase shifts, and a sine in white
 * noise at SNR 1 over 7 days in 0.87 of hourly series but 0.53 of 15 min series
 * (more lags near the crossing); now 16 of 16, 1.00 and 1.00.
 *
 * @param {number[]} lags
 * @param {number[]} correlations
 * THE RISE CONDITION, in numbers (400 series per cell, 7 days, a sine of amplitude 1 in white
 * noise of SD 1 / SNR; ComparativeStudy harness, STUDY_RUN=risecrit). Without it a trend of
 * 0.05 per hour plus white noise reported a peak in 1.00 of series read out to 48 h and 0.89
 * read from 20 to 28 h; with it, 0.00 of both. Measured from the first minimum INSIDE the
 * window (2026-12-13, first version) it cost half the detections in a narrow window: a sine
 * at SNR 1 read from 20 to 28 h was found in 0.55 of hourly series (0.99 without the
 * condition) and from 18 to 30 h in 0.72. Measured from the lowest earlier lag, the window's
 * or not, those are 1.00 and 1.00, and the trend rate stays 0.00. What it costs: a trend
 * strong enough to keep the whole correlogram positive hides a rhythm riding on it (a sine
 * at SNR 2 on 0.05 per hour: no peak, in any window; remove the trend first), and red noise
 * read in a narrow window reports a peak more often than under the first version (AR(1),
 * time constant 3 h, 20 to 28 h: 0.07 of hourly and 0.20 of 15 min series, against 0.02 and
 * 0.10; the rule before 2026-12-13 gave 0.09 and 0.22). The band is a white-noise band.
 *
 * @param {number[]|number|null} [bound] the upper band at each lag (aligned with `lags`), or
 *   one value for every lag; null = no significance test (the first run is the lobe)
 * @param {number[]|null} [prior] the correlations at the positive lags before the first of
 *   `lags` (computeAutocorrelation's `priorCorrelations` under a min lag; the hidden part of
 *   a correlogram cut by axis limits); null or empty = the window starts the correlogram
 * @returns {{lag:number, correlation:number, index:number}|null} null when there is no genuine
 *   peak (no rhythm detected in the lag range)
 */
export function findAutocorrelationPeak(lags, correlations, bound = null, prior = null) {
	if (!lags?.length || !correlations?.length) return null;
	const candidates = [];
	const n = Math.min(lags.length, correlations.length);
	for (let i = 0; i < n; i++) {
		if (lags[i] > 0 && Number.isFinite(correlations[i])) candidates.push(i);
	}
	const m = candidates.length;
	if (!m) return null;
	const r = (k) => correlations[candidates[k]];
	const boundAt = (k) => (typeof bound === 'number' ? bound : bound[candidates[k]]);
	// Step 5: the correlogram comes down again after candidate k.
	const fallsAfter = (k) => {
		for (let j = k + 1; j < m; j++) if (r(j) < r(k) - TIE) return true;
		return false;
	};
	const found = (k) => {
		const i = candidates[k];
		return { lag: lags[i], correlation: correlations[i], index: i };
	};

	// The lowest correlation at the lags before the window (Infinity when there are none).
	// and the last one (the lag just before the window; NaN when there are none).
	let priorMin = Infinity;
	let priorLast = NaN;
	for (const v of prior ?? []) {
		if (!Number.isFinite(v)) continue;
		if (v < priorMin) priorMin = v;
		priorLast = v;
	}

	let k = 0;
	// Step 2: the first dip may lie before the window; the runs are then read from its start.
	if (!(priorMin < 0)) while (k < m && !(r(k) < 0)) k++;
	if (k >= m) {
		// Step 4, never dips: the first minimum, where the correlogram stops falling.
		let low = 0;
		while (low + 1 < m && r(low + 1) <= r(low) + TIE) low++;
		if (low + 1 >= m) return null; // only decays: no minimum before the end, no lobe
		let best = low + 1;
		for (let j = low + 2; j < m; j++) if (r(j) > r(best) + TIE) best = j;
		if (!fallsAfter(best)) return null;
		if (bound != null) {
			const b = boundAt(best);
			// The lowest correlation at any lag before the peak, in the window or before it.
			let lowest = priorMin;
			for (let j = 0; j < best; j++) if (r(j) < lowest) lowest = r(j);
			if (!(r(best) > b) || !(r(best) - lowest > b)) return null;
		}
		return found(best);
	}
	// Steps 2 and 3: the runs of non-negative r after the first dip, in order.
	while (k < m) {
		if (r(k) < 0) {
			k++;
			continue;
		}
		let best = k;
		let end = k;
		while (end < m && r(end) >= 0) {
			if (r(end) > r(best) + TIE) best = end;
			end++;
		}
		// A run that tops out at the window's first lag while the lag before the window is
		// higher is the falling flank of a lobe that peaked before the window: not a peak.
		if (best === 0 && priorLast > r(0) + TIE) {
			k = end;
			continue;
		}
		if (bound == null || r(best) > boundAt(best)) return fallsAfter(best) ? found(best) : null;
		k = end;
	}
	return null;
}

/**
 * The significance bands the Correlogram plot offers, in its select's order.
 *  - 'bartlett': Bartlett's large-lag standard error (Bartlett 1946, "On the theoretical
 *    specification and sampling properties of autocorrelated time-series", J. R. Statist.
 *    Soc. Suppl. 8:27-41), SE_k = sqrt((1 + 2 sum_{j=1}^{k-1} r_j^2) / N): the band under
 *    the null that the series is a moving average of order k - 1, so it widens past the lags
 *    that are already correlated. It is the band statsmodels plot_acf draws
 *    (bartlett_confint=True, its default); r_j there is the N-normalised ACF, which is what
 *    is used here (the plotted (N - k)-normalised r_j times its pairs over N). The default
 *    for a new plot (decision 2026-11-01).
 *  - 'white': +/- z / sqrt(N) at every lag, the white-noise band at short lags. Every
 *    Correlogram saved before the band became a choice draws this one.
 *  - 'nk': +/- z / sqrt(N - k), the white-noise standard error of THIS estimator, which
 *    averages the N - k products at lag k (on uneven sampling, the pairs in the lag slot).
 */
export const CORRELOGRAM_BAND_METHODS = ['bartlett', 'white', 'nk'];
export const CORRELOGRAM_BAND_LABELS = {
	bartlett: 'Bartlett (default)',
	white: '±z/√N',
	nk: '±z/√(N−k)'
};
/** The band of a new series, and of a saved series that predates the choice. */
export const NEW_CORRELOGRAM_BAND = 'bartlett';
export const LEGACY_CORRELOGRAM_BAND = 'white';

/**
 * The band a saved correlogram series draws: its own `bandMethod`, else, for a series a
 * session saved before the choice existed (it carries `showConfidenceBounds`, which every
 * saved series has written since the plot was added), the old +/- z / sqrt(N), else (a new
 * series from a quick plot, the MCP or an AI edit, which name only their columns) Bartlett.
 * tools/ancir_runtime.py correlogram_band_method applies the same rule.
 * @param {object|null|undefined} json  a series' saved JSON
 */
export function correlogramBandMethodOf(json) {
	const m = json?.bandMethod;
	if (CORRELOGRAM_BAND_METHODS.includes(m)) return m;
	if (json?.showConfidenceBounds !== undefined && json?.showConfidenceBounds !== null)
		return LEGACY_CORRELOGRAM_BAND;
	return NEW_CORRELOGRAM_BAND;
}

/** The z the plot has always used: 1.96 at 95%, else (99%) 2.576. */
export function correlogramBandZ(level) {
	return level === 0.95 ? 1.96 : 2.576;
}

/**
 * The upper and lower significance band at each lag of `acf` (a computeAutocorrelation
 * result), for `method` (CORRELOGRAM_BAND_METHODS) at `level` (0.95 or 0.99).
 *
 * The Bartlett band at lag k needs r_1 .. r_{k-1}; when the plotted window starts above lag 1
 * (a min lag), pass `full`, the same correlogram computed from lag 0, to supply them. A lag
 * whose correlation is missing (an empty slot) adds nothing to the sum. At lag 0 the Bartlett
 * band is missing (statsmodels gives it zero width: r_0 = 1 is not estimated). With fewer
 * than two samples every band is missing, except the legacy 'white' band, which is 0 there.
 *
 * `nWhite` is the N of the 'white' band. The plot has always counted the y values present
 * (whatever their times), so it passes that count and a saved session draws exactly the band
 * it drew before; without it the band uses the valid pairs, `acf.n`.
 * @param {{lags:number[], correlations:number[], counts?:number[], n?:number, dt:number}} acf
 * @param {{method?: string, level?: number, full?: object|null, nWhite?: number}} [opts]
 * @returns {{upper:number[], lower:number[]}}
 */
export function correlogramBand(
	acf,
	{ method = NEW_CORRELOGRAM_BAND, level = 0.95, full = null, nWhite = null } = {}
) {
	const lags = acf?.lags ?? [];
	const n = acf?.n ?? 0;
	const z = correlogramBandZ(level);
	const half = new Array(lags.length).fill(NaN);
	if (method === 'white') {
		const nw = nWhite ?? n;
		half.fill(nw >= 2 ? z / Math.sqrt(nw) : 0);
	} else if (n >= 2) {
		if (method === 'nk') {
			const counts = acf.counts ?? [];
			for (let i = 0; i < lags.length; i++) {
				const c = counts[i];
				half[i] = c > 0 ? z / Math.sqrt(c) : NaN;
			}
		} else {
			// Bartlett: the cumulative sum of the N-normalised r_j^2 over j = 1 .. k - 1,
			// indexed by whole lag steps (lags are multiples of dt).
			const src = full ?? acf;
			const dt = src.dt;
			const r2 = new Map();
			for (let i = 0; i < (src.lags?.length ?? 0); i++) {
				const k = Math.round(src.lags[i] / dt);
				const r = src.correlations[i];
				const c = src.counts?.[i] ?? 0;
				// A 'biased' correlogram is N-normalised already.
				const rN = src.normalization === 'biased' ? r : (r * c) / n;
				if (k >= 1 && Number.isFinite(r) && c > 0) r2.set(k, rN ** 2);
			}
			const kOf = lags.map((l) => Math.round(l / acf.dt));
			let kMax = 0;
			for (const k of kOf) if (k > kMax) kMax = k;
			const cum = new Array(kMax + 1).fill(0); // cum[k] = sum_{j=1}^{k-1} r_j^2
			for (let k = 2; k <= kMax; k++) cum[k] = cum[k - 1] + (r2.get(k - 1) ?? 0);
			for (let i = 0; i < lags.length; i++) {
				const k = kOf[i];
				half[i] = k >= 1 ? z * Math.sqrt((1 + 2 * cum[k]) / n) : NaN;
			}
		}
	}
	return { upper: half, lower: half.map((h) => -h) };
}
