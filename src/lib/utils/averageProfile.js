// Average daily profile — fold a time series onto a single period and compute
// the mean value (± SEM) in each phase bin.
//
// This is the standard "average day" / "mean waveform" view of a circadian
// record: every sample's time is mapped to its time-of-day within the folding
// period, samples are grouped into `nBins` equal bins over [0, period), and the
// per-bin mean is reported with its standard error. It is the shared fold that
// NonparametricRA (npcra.js ~:78-91) performs internally, extracted here as a
// standalone primitive so it can be exposed as its own node and reused by
// phase/mean±SEM/heatmap features.
//
// The SEM is across DAYS (cycles), not samples (FIT-12): the samples one day contributes to a
// bin are repeated measures of that day's level, so pooling them as independent replicates
// (pseudo-replication; Hurlbert 1984, Ecological Monographs 54:187-211) shrank the SEM by about
// the square root of the samples per bin per day. Each day's samples in a bin are averaged
// first; the profile is the mean of those day means and the SEM is their SD / sqrt(days).
//
// Pure and dependency-light (only numerics.kahanMean) — O(n), safe to run
// synchronously.

import { kahanMean } from '$lib/utils/numerics.js';
import { samplingStep } from '$lib/utils/samplingInterval.js';

// A sample within this share of the sampling step (or of a bin, if narrower) below a bin edge
// is put in the bin that starts at that edge: Nonparametric RA's epoch rule
// (npcra.js NPCRA_SNAP_TOLERANCE and ROUNDED TIMES), so the two folds agree.
const SNAP_TOLERANCE = 0.25;
/**
 * @param {number[]} t  sample times (any origin/units; only differences matter)
 * @param {number[]} y  values aligned to t
 * @param {object} [opts]
 * @param {number} [opts.period=24] folding period (same units as t)
 * @param {number} [opts.nBins=24]  number of phase bins over [0, period)
 * @param {number} [opts.origin]  the fold origin (same units as t); absent = the earliest
 *   sample with a valid value. Several series reported against ONE x column must share it
 *   (the node passes the earliest of their first samples): folding each from its own first
 *   sample rotated a series that starts later against the shared bin times (study 47,
 *   2026-12-03: one 06:00 peak read 6.5 h and 21.5 h).
 * @returns {{binCentres:number[], profile:number[], sem:number[], n:number[],
 *   nSamples:number[], t0:number}}
 *   binCentres: bin-centre phase for each bin (length nBins): hours after `t0`, the
 *                earliest sample with a valid value, folded into [0, period). This is
 *                NOT clock time unless the record starts at midnight; callers relabel
 *                with utils/phaseReference.js (relabelFoldedProfile) for clock time.
 *   profile:    mean over days of each day's mean of finite y in the bin (NaN when empty)
 *   sem:        SD of those day means / sqrt(days) (NaN with fewer than 2 days)
 *   n:          number of days (cycles after t0) contributing to each bin: the SEM's n
 *   nSamples:   count of finite (t,y) pairs contributing to each bin
 *   t0:         the fold origin: `opts.origin`, else the earliest valid sample (NaN when
 *                there is no usable pair)
 *   For invalid parameters (period ≤ 0, nBins < 1) every array is empty.
 */
export function averageDailyProfile(t, y, opts = {}) {
	const period = opts.period ?? 24;
	const nBins = Math.trunc(opts.nBins ?? 24);
	if (!(period > 0) || !(nBins >= 1)) {
		return { binCentres: [], profile: [], sem: [], n: [], nSamples: [], t0: NaN };
	}

	const binWidth = period / nBins;
	const binCentres = new Array(nBins);
	for (let b = 0; b < nBins; b++) binCentres[b] = b * binWidth + binWidth / 2;

	// 1. Pair, keep samples with finite time AND finite value; find the time
	//    origin t0 (earliest finite time) so the fold is relative to record start.
	const len = Math.min(t?.length ?? 0, y?.length ?? 0);
	let t0 = Infinity;
	const pairs = [];
	for (let i = 0; i < len; i++) {
		// Reject null/undefined/'' explicitly — Number(null) is 0 (a finite value),
		// which would otherwise fold a missing timestamp onto time-of-day 0.
		if (t[i] == null || t[i] === '' || y[i] == null || y[i] === '') continue;
		const ti = Number(t[i]);
		const yi = Number(y[i]);
		if (!Number.isFinite(ti) || !Number.isFinite(yi)) continue;
		pairs.push([ti, yi]);
		if (ti < t0) t0 = ti;
	}

	const profile = new Array(nBins).fill(NaN);
	const sem = new Array(nBins).fill(NaN);
	const n = new Array(nBins).fill(0);
	const nSamples = new Array(nBins).fill(0);
	if (!pairs.length) return { binCentres, profile, sem, n, nSamples, t0: NaN };
	if (Number.isFinite(opts.origin)) t0 = opts.origin;

	// 2. Bin each sample on the grid of bins from t0, keeping the day (cycle) it fell on: bin
	//    k from t0 is phase bin k mod nBins of day floor(k / nBins), so a sample's day and bin
	//    always agree. A sample just below a bin edge is snapped into the bin that starts there
	//    (SNAP_TOLERANCE): times stored as a running sum of the step drift below a whole hour
	//    (hour 30 of 1-min data read 29.999999999999996 and fell in hour 29), and rounded times
	//    sit just below the edge they stand for (guard.rounded-times, 2026-12-03).
	const step = samplingStep(pairs.map((pr) => pr[0]));
	const snap = 1e-9 + (step > 0 ? (SNAP_TOLERANCE * Math.min(step, binWidth)) / binWidth : 0);
	const buckets = Array.from({ length: nBins }, () => new Map());
	for (const [ti, yi] of pairs) {
		const k = Math.floor((ti - t0) / binWidth + snap);
		const day = Math.floor(k / nBins);
		const b = ((k % nBins) + nBins) % nBins;
		const byDay = buckets[b];
		if (!byDay.has(day)) byDay.set(day, []);
		byDay.get(day).push(yi);
		nSamples[b]++;
	}

	// 3. Per bin: each day's mean (Kahan), then the mean and sample SEM across days.
	for (let b = 0; b < nBins; b++) {
		const dayMeans = [...buckets[b].values()].map((vals) => kahanMean(vals));
		const cnt = dayMeans.length;
		n[b] = cnt;
		if (cnt === 0) continue;
		const m = kahanMean(dayMeans);
		profile[b] = m;
		if (cnt >= 2) {
			let ss = 0;
			for (const v of dayMeans) ss += (v - m) ** 2;
			const variance = ss / (cnt - 1); // unbiased sample variance of the day means
			sem[b] = Math.sqrt(variance) / Math.sqrt(cnt);
		}
	}

	return { binCentres, profile, sem, n, nSamples, t0 };
}

/**
 * The earliest time with a valid value in (t, y), as averageDailyProfile's default origin, or
 * NaN. The node takes the earliest over its series as their common origin.
 * @param {number[]} t @param {number[]} y
 * @returns {number}
 */
export function firstValidTime(t, y) {
	const len = Math.min(t?.length ?? 0, y?.length ?? 0);
	let t0 = Infinity;
	for (let i = 0; i < len; i++) {
		if (t[i] == null || t[i] === '' || y[i] == null || y[i] === '') continue;
		const ti = Number(t[i]);
		if (!Number.isFinite(ti) || !Number.isFinite(Number(y[i]))) continue;
		if (ti < t0) t0 = ti;
	}
	return Number.isFinite(t0) ? t0 : NaN;
}
