// @ts-nocheck
// The automatic period range of a spectral plot (Periodogram), used while the user has not set
// one (MiMB 362 Ch 2, 8, 38: the plot showed 1 to 30 h whatever the sampling and whatever the
// analysis node used).
//
//   1. A Rhythmicity Analysis node that runs a periodogram on the same time and value columns
//      as a series lends the plot its period range (periodMin to periodMax).
//   2. Otherwise the old default, 1 to 30 h.
//   3. The lower end is never below the Nyquist period, twice the median sampling interval:
//      below it a periodogram shows aliases of longer periods (Ch 8: an alias at 2.3 h next
//      to the 23.3 h peak of 2.06-h readings), not rhythms.
//
// Over several series the range covers every series' range, and its lower end is the largest
// Nyquist period, so no series is shown below its own.
import { medianSamplingInterval } from './samplingInterval.js';

/** The range a new Periodogram plot used before the automatic range (and still the fallback). */
export const DEFAULT_PERIOD_RANGE = Object.freeze([1, 30]);

/** Twice the median sampling interval of `times` (in their units); NaN when it is unknown. */
export function nyquistPeriod(times) {
	const dt = medianSamplingInterval(times);
	return dt > 0 && Number.isFinite(dt) ? 2 * dt : NaN;
}

const isId = (v) => typeof v === 'number' && v >= 0;

/**
 * The period range of a Rhythmicity Analysis periodogram on time column `xId` and value column
 * `yId`, or null when no node analyses that pair. The first such node in `tableProcesses`
 * order wins.
 * @param {Array<{name:string,args:object}>} tableProcesses
 * @param {number} xId
 * @param {number} yId
 * @returns {[number, number] | null}
 */
export function analysisPeriodRange(tableProcesses, xId, yId) {
	if (!isId(xId) || !isId(yId)) return null;
	for (const tp of tableProcesses ?? []) {
		if (tp?.name !== 'RhythmicityAnalysis') continue;
		const a = tp.args ?? {};
		if ((a.analysis ?? 'periodogram') !== 'periodogram') continue;
		if (a.xIN !== xId) continue;
		const ys = Array.isArray(a.yIN) ? a.yIN : [a.yIN];
		if (!ys.includes(yId)) continue;
		const lo = Number(a.periodMin);
		const hi = Number(a.periodMax);
		if (Number.isFinite(lo) && Number.isFinite(hi) && hi > lo && lo >= 0) return [lo, hi];
	}
	return null;
}

/**
 * The automatic range over several series.
 * @param {Array<{nyquist?:number, range?:[number,number]|null}>} series  per series: its
 *   Nyquist period (NaN when unknown) and its analysis range (null for none)
 * @param {[number, number]} [fallback]  the range of a series with no analysis node
 * @returns {[number, number]}
 */
export function plotPeriodRange(series, fallback = DEFAULT_PERIOD_RANGE) {
	let lo = Infinity;
	let hi = -Infinity;
	let nyq = -Infinity;
	for (const s of series ?? []) {
		const [a, b] = s?.range ?? fallback;
		if (a < lo) lo = a;
		if (b > hi) hi = b;
		if (Number.isFinite(s?.nyquist) && s.nyquist > nyq) nyq = s.nyquist;
	}
	if (!Number.isFinite(lo) || !Number.isFinite(hi)) [lo, hi] = fallback;
	if (nyq > lo) lo = nyq;
	// Data sampled so coarsely that the Nyquist period passes the top of the range (daily
	// readings: 48 h): show a span above it rather than an empty axis.
	if (!(hi > lo)) hi = lo * 3;
	return [lo, hi];
}
