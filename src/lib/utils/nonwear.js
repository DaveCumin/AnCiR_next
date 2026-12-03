// @ts-nocheck
// Mark non-wear: find runs where an activity record stays at or below a threshold for long
// enough that the device was most likely not being worn, and set them to missing.
//
// There is no agreed standard for this (Tonon et al. 2026, Chronobiol Int,
// doi:10.1080/07420528.2026.2753649, p.9: "no documented consensus"), so every part of the
// rule is a visible parameter and none of the defaults is presented as a standard. A widely
// cited count-based rule (Choi et al. 2011, Med Sci Sports Exerc 43:357-364) uses a 90 min
// window of zero counts, allowing 2 min of nonzero counts when 30 min of zeros lie up- or
// downstream; this module can express that rule (threshold 0, run 90, spikes 2, window 30).
//
// THE RULE (all durations in minutes, converted with the epoch, the median sampling interval):
//   1. Each sample is "low" (a number at or below the threshold), "high" (a number above it)
//      or missing (no number, or no valid time). Missing samples are never low and never worn.
//   2. A run is broken by a missing sample, and by a time step that is not forward or is longer
//      than 1.5 epochs (rows absent from the file): non-wear is never inferred across a gap.
//   3. A candidate run is a stretch of consecutive low samples. Two candidates are joined
//      across a stretch of high samples (a spike) when spikes are allowed, the spike lasts at
//      most `spikeEpochs`, and the low stretches immediately before and after it each last at
//      least `windowEpochs` (0 = no requirement). The spike is then part of the run.
//   4. A run of at least `minEpochs` samples (spikes included) is non-wear.
//   5. Output: the cleaned series (non-wear set to missing, everything else unchanged, nothing
//      filled) and a wear mask (1 worn, 0 non-wear, missing where there is no value).
//
// Epoch conversions: minEpochs = ceil(minRun / epoch), at least 1; spikeEpochs =
// floor(spike / epoch); windowEpochs = ceil(window / epoch). (A 1e-9 guard keeps 60 / 10 at 6.)
//
// DAYS (the per-day table): days of 24 h of elapsed time from the node's "Day starts at"
// (midnight by default), exactly as Nonparametric RA counts them (dayIndexKeys).
//
// Mirrored line for line in tools/ancir_runtime.py (mark_nonwear, nonwear_day_keys,
// nonwear_per_day) and tools/ancir_runtime.R (the same names). Keep the three in step.
import { isInvalidValue } from './stats.js';
import { samplingStep } from './samplingInterval.js';

/** A time step longer than this many epochs is a gap in the record. */
export const NONWEAR_GAP_FACTOR = 1.5;
/** A time step further than this fraction from the epoch counts as irregular sampling. */
export const NONWEAR_IRREGULAR_TOLERANCE = 0.1;
const EPS = 1e-9;

const STATE_MISSING = 0;
const STATE_LOW = 1;
const STATE_HIGH = 2;

/**
 * Convert the rule's minutes to whole epochs.
 * @param {{minRunMinutes:number, spikeMinutes:number, spikeWindowMinutes:number}} opts
 * @param {number} epoch minutes
 */
export function nonWearEpochCounts(opts, epoch) {
	const minRun = Number(opts.minRunMinutes);
	const spike = Number(opts.spikeMinutes);
	const window = Number(opts.spikeWindowMinutes);
	return {
		minEpochs: Math.max(1, Math.ceil((Number.isFinite(minRun) ? minRun : 0) / epoch - EPS)),
		spikeEpochs: Math.max(0, Math.floor((Number.isFinite(spike) ? spike : 0) / epoch + EPS)),
		windowEpochs: Math.max(0, Math.ceil((Number.isFinite(window) ? window : 0) / epoch - EPS))
	};
}

/**
 * Time steps of a record that are irregular: consecutive valid times whose step differs
 * from the epoch by more than 10%, or does not move forward.
 * @param {Array<number|null>} tMinutes
 * @param {number} epoch
 * @returns {{irregular:number, steps:number}}
 */
export function irregularSteps(tMinutes, epoch) {
	let irregular = 0;
	let steps = 0;
	for (let i = 1; i < tMinutes.length; i++) {
		const a = tMinutes[i - 1];
		const b = tMinutes[i];
		if (a == null || b == null || !Number.isFinite(a) || !Number.isFinite(b)) continue;
		steps++;
		if (Math.abs(b - a - epoch) > NONWEAR_IRREGULAR_TOLERANCE * epoch) irregular++;
	}
	return { irregular, steps };
}

/**
 * Apply the non-wear rule to one series.
 *
 * @param {Array<number|null>} tMinutes the time of each row in minutes (null when invalid)
 * @param {ArrayLike<any>} y the activity values, same length
 * @param {{threshold:number, minRunMinutes:number, spikeMinutes:number,
 *          spikeWindowMinutes:number}} opts
 * @param {number} epoch minutes (the median sampling interval of the time column)
 * @returns {{clean:Array<number|null>, wear:Array<number|null>,
 *            runs:Array<{start:number,end:number}>, dataEpochs:number, nonwearEpochs:number}}
 */
export function markNonWear(tMinutes, y, opts, epoch) {
	const n = y.length;
	const threshold = Number(opts.threshold);
	const { minEpochs, spikeEpochs, windowEpochs } = nonWearEpochCounts(opts, epoch);

	// 1. State of each sample, and whether a gap in time comes before it.
	const state = new Array(n);
	const breakBefore = new Array(n);
	for (let i = 0; i < n; i++) {
		const t = tMinutes[i];
		const tOk = t != null && Number.isFinite(t);
		const v = y[i];
		if (!tOk || isInvalidValue(v)) state[i] = STATE_MISSING;
		else state[i] = Number(v) <= threshold ? STATE_LOW : STATE_HIGH;
		let brk = false;
		if (i > 0) {
			const a = tMinutes[i - 1];
			if (!tOk || a == null || !Number.isFinite(a)) brk = true;
			else {
				const step = t - a;
				if (!(step > 0) || step > NONWEAR_GAP_FACTOR * epoch) brk = true;
			}
		}
		breakBefore[i] = brk;
	}

	// 2. Blocks of one state, split at gaps.
	const blocks = [];
	for (let i = 0; i < n; i++) {
		const last = blocks.length ? blocks[blocks.length - 1] : null;
		if (last == null || last.state !== state[i] || breakBefore[i]) {
			blocks.push({ state: state[i], start: i, end: i, brokenBefore: breakBefore[i] });
		} else {
			last.end = i;
		}
	}
	const len = (b) => b.end - b.start + 1;

	// 3. Low blocks joined across allowed spikes; 4. long enough = non-wear.
	const runs = [];
	let k = 0;
	while (k < blocks.length) {
		if (blocks[k].state !== STATE_LOW) {
			k++;
			continue;
		}
		const start = blocks[k].start;
		let end = blocks[k].end;
		let j = k;
		while (spikeEpochs > 0 && j + 2 < blocks.length) {
			const spike = blocks[j + 1];
			const after = blocks[j + 2];
			if (
				spike.state === STATE_HIGH &&
				after.state === STATE_LOW &&
				!spike.brokenBefore &&
				!after.brokenBefore &&
				len(spike) <= spikeEpochs &&
				len(blocks[j]) >= windowEpochs &&
				len(after) >= windowEpochs
			) {
				end = after.end;
				j += 2;
			} else {
				break;
			}
		}
		if (end - start + 1 >= minEpochs) runs.push({ start, end });
		k = j + 1;
	}

	// 5. Outputs.
	const inRun = new Array(n).fill(false);
	for (const r of runs) for (let i = r.start; i <= r.end; i++) inRun[i] = true;
	const clean = new Array(n);
	const wear = new Array(n);
	let dataEpochs = 0;
	let nonwearEpochs = 0;
	for (let i = 0; i < n; i++) {
		const v = y[i];
		const valid = !isInvalidValue(v);
		if (state[i] === STATE_MISSING) {
			// No time: the value is left as it is (nothing is judged or counted); no value: missing.
			clean[i] = valid ? Number(v) : null;
			wear[i] = null;
		} else if (inRun[i]) {
			clean[i] = null;
			wear[i] = 0;
			dataEpochs++;
			nonwearEpochs++;
		} else {
			clean[i] = Number(v);
			wear[i] = 1;
			dataEpochs++;
		}
	}
	return { clean, wear, runs, dataEpochs, nonwearEpochs };
}

/**
 * Each row's day, counted as Nonparametric RA counts days (utils/npcra.js DAYS, utils/npcraDays.js
 * DAY START and DAYLIGHT SAVING), so the two nodes agree on what a day is: day k runs from
 * origin + k x period to origin + (k + 1) x period, in ELAPSED hours, so a daylight-saving change
 * gives no 23 or 25 h day (later days start an hour off the local clock, as actogram rows do).
 *
 * @param {Array<number|null>} tHours each row's time in the hours of x (hours since the x
 *   column's first time for a time x, the raw values for a number x); null when it has none
 * @param {number|null} origin a day boundary in those hours (utils/npcraDays.js
 *   resolveDayOrigin), or null for days that start at the first sample
 * @param {number} [period=24]
 * @returns {{keys: Array<number|null>, origin: number|null}} `keys` the day index of each row
 *   (null without a time); `origin` the boundary used (null when there is no valid time)
 */
export function dayIndexKeys(tHours, origin, period = 24) {
	let o = Number.isFinite(origin) ? origin : null;
	if (o === null) {
		for (const t of tHours) if (t != null && Number.isFinite(t) && (o === null || t < o)) o = t;
	}
	if (o === null) return { keys: tHours.map(() => null), origin: null };
	const keys = tHours.map((t) =>
		t == null || !Number.isFinite(t) ? null : Math.floor((t - o) / period + EPS)
	);
	return { keys, origin: o };
}

/**
 * The days a record covers, first to last, with every day in between (a day with no rows at
 * all is listed, with 0 h of data, so it is not hidden).
 *
 * @param {Array<number|null>} dayKeys each row's day (dayIndexKeys); null when the row has no
 *   valid time
 * @param {(key:number)=>number} nextDay the key of the following day
 * @returns {number[]}
 */
export function dayRange(dayKeys, nextDay) {
	let first = Infinity;
	let last = -Infinity;
	for (const k of dayKeys) {
		if (k == null || !Number.isFinite(k)) continue;
		if (k < first) first = k;
		if (k > last) last = k;
	}
	if (!Number.isFinite(first)) return [];
	const days = [];
	let d = first;
	// A record is days long, never millions: the cap only guards a corrupt time column.
	while (d <= last && days.length < 100000) {
		days.push(d);
		const nxt = nextDay(d);
		if (!(nxt > d)) break;
		d = nxt;
	}
	return days;
}

/**
 * Hours of data, worn and non-wear per day, and the percent worn (worn / data x 100, blank
 * with no data). Each sample counts as one epoch.
 *
 * @param {number[]} days from dayRange
 * @param {Array<number|null>} dayKeys
 * @param {Array<number|null>} wear from markNonWear
 * @param {number} epoch minutes
 */
export function nonWearPerDay(days, dayKeys, wear, epoch) {
	const index = new Map(days.map((d, i) => [d, i]));
	const dataN = new Array(days.length).fill(0);
	const wornN = new Array(days.length).fill(0);
	for (let i = 0; i < wear.length; i++) {
		const w = wear[i];
		if (w == null) continue;
		const di = index.get(dayKeys[i]);
		if (di == null) continue;
		dataN[di]++;
		if (w === 1) wornN[di]++;
	}
	const h = epoch / 60;
	const dataH = dataN.map((c) => c * h);
	const wornH = wornN.map((c) => c * h);
	const offH = dataN.map((c, i) => (c - wornN[i]) * h);
	const pctWorn = dataN.map((c, i) => (c > 0 ? (wornN[i] / c) * 100 : null));
	return { dataH, wornH, offH, pctWorn };
}

/**
 * The record's epoch in minutes: the sampling step (samplingStep, the mean of the gaps near the
 * median gap). The median gap itself was 1.02 min for 1-min data whose times were stored in
 * hours to 3 decimals (gaps of 0.016 and 0.017 h), so every day held 24.48 h of data and a
 * 60-min run needed 59 samples (guard.rounded-times, 2026-12-03).
 * @param {Array<number|null>} tMinutes
 */
export function nonWearEpoch(tMinutes) {
	return samplingStep(tMinutes);
}

/** The six per-y output families of a Mark Non-wear node (the first is its yOutKeyPrefix). */
export const NONWEAR_PER_Y_PREFIXES = [
	'nwclean_',
	'nwwear_',
	'nwdata_',
	'nwworn_',
	'nwoff_',
	'nwpct_'
];

/**
 * The output keys of a Mark Non-wear node for the given y inputs: the shared day column plus
 * the six per-y columns of each y.
 * @param {number[]} yIds
 */
export function nonWearOutKeys(yIds) {
	const keys = ['nwday'];
	for (const p of NONWEAR_PER_Y_PREFIXES) for (const y of yIds) keys.push(p + y);
	return keys;
}
