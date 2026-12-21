// Identity proof for the two-pointer autocorrelation on unevenly spaced data.
//
// computeAutocorrelation used to scan, for every lag and every sample i, all j from i + 1 up to
// the lag: O(n x lags x lag), about n^3 (one missing sample is enough to leave the index-shift
// path). It now keeps the first j of the slot between samples (a two-pointer scan) when the
// times are finite and in order. The claim is not "close": every number it returns is the SAME
// DOUBLE as before, for every input, because the same pairs are summed in the same order.
//
// referenceAutocorrelation below is the implementation BEFORE that change, copied verbatim
// from commit 001d4eca (src/lib/utils/correlogram.js, computeAutocorrelation; only the name is
// changed). Do not edit it: it is the reference the optimised code is held to. The helpers it
// calls (validPairs, samplingStep, the peak and rhythmicity-index rules) were not changed and
// are imported.
//
// Since 2026-12-21 (C25) the scan is by pair, not by lag: each pair of samples is visited once
// and added to its slot, so the work no longer grows with the number of lags. It is held to the
// same reference, to the same bit. Two things changed on purpose and are handled in `compare`
// and in correlogram.lagCap.test.js: rows out of time order are sorted first, and the lag
// count is capped (inputs past the cap never returned from the reference).
import { describe, it, expect } from 'vitest';
import { mean } from '$lib/components/plotbits/helpers/wrangleData.js';
import { validPairs } from './validPairs.js';
import { samplingStep } from './samplingInterval.js';
import {
	ACF_WARNINGS,
	computeAutocorrelation,
	autocorrelationPeakBound,
	findAutocorrelationPeak,
	rhythmicityIndex
} from './correlogram.js';

// ---- Pre-optimisation reference: verbatim from 001d4eca. Do not edit. ----
function referenceAutocorrelation(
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

	const t = validIndices.map((i) => times[i]).filter((val) => val != null);
	const y = validIndices.map((i) => values[i]).filter((val) => val != null);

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
		return { lags: [], correlations: [], dt: 1 };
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
		return { lags: [], correlations: [], dt };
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
		return { lags: [], correlations: [], dt };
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
		for (let lagIdx = firstLagIdx; lagIdx <= nLags; lagIdx++) {
			const targetLag = lagIdx * dt;
			// Rule 1: lag 0 is 1 by definition; the near-zero, non-self pairs are not used.
			if (lagIdx === 0) {
				lags.push(0);
				correlations.push(1);
				counts.push(n);
				continue;
			}
			// Rule 2: the half-open slot [(k - 1/2) dt, (k + 1/2) dt).
			const lo = (lagIdx - 0.5) * dt;
			const hi = (lagIdx + 0.5) * dt;
			let sum = 0;
			let count = 0;

			for (let i = 0; i < n; i++) {
				for (let j = i + 1; j < n; j++) {
					const timeDiff = t[j] - t[i];
					if (timeDiff >= lo && timeDiff < hi) {
						// isNaN-ok: y is built from validPairs + an explicit != null filter above.
						if (!isNaN(y[i]) && !isNaN(y[j])) {
							sum += (y[i] - yMean) * (y[j] - yMean);
							count++;
						}
					}
					if (timeDiff >= hi) break;
				}
			}
			// Rule 4: an empty slot is missing, not r = 0.
			const correlation = count > 0 ? sum / ((biased ? n : count) * yVariance) : NaN;
			if (lagIdx < startLagIdx) {
				priorCorrelations.push(correlation);
				continue;
			}
			lags.push(targetLag);
			correlations.push(correlation);
			counts.push(count);
		}
	}

	const acf = { lags, correlations, counts, n, dt, normalization: biased ? 'biased' : 'pairs' };
	// The peak must clear the family-wise white-noise band at its lag (ACF_PEAK_BAND).
	const peakBound = autocorrelationPeakBound(acf);
	const peak = findAutocorrelationPeak(lags, correlations, peakBound, priorCorrelations);
	const ri = rhythmicityIndex(lags, correlations);
	return {
		...acf,
		priorCorrelations,
		peakBound,
		peakLag: peak?.lag ?? NaN,
		peakCorrelation: peak?.correlation ?? NaN,
		rhythmicityIndex: ri?.ri ?? NaN,
		rhythmicityIndexLag: ri?.lag ?? NaN
	};
}

// A seeded generator (mulberry32, as in src/lib/start/thumbnails.js), so a failure reproduces.
function mulberry32(seed) {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

// The first place two results differ, or null. Numbers are compared with Object.is (so the
// last bit, the sign of zero and NaN all count); arrays and objects are walked.
function firstDifference(a, b, path = 'result') {
	if (typeof a === 'number' || typeof b === 'number') {
		return Object.is(a, b) ? null : `${path}: ${a} vs ${b}`;
	}
	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b)) return `${path}: array vs not`;
		if (a.length !== b.length) return `${path}.length: ${a.length} vs ${b.length}`;
		for (let i = 0; i < a.length; i++) {
			if (i in a !== i in b) return `${path}[${i}]: hole vs value`;
			const d = firstDifference(a[i], b[i], `${path}[${i}]`);
			if (d) return d;
		}
		return null;
	}
	if (a && b && typeof a === 'object' && typeof b === 'object') {
		const ka = Object.keys(a);
		const kb = Object.keys(b);
		if (ka.join() !== kb.join()) return `${path}: keys ${ka} vs ${kb}`;
		for (const k of ka) {
			const d = firstDifference(a[k], b[k], `${path}.${k}`);
			if (d) return d;
		}
		return null;
	}
	return Object.is(a, b) ? null : `${path}: ${String(a)} vs ${String(b)}`;
}

// A call's outcome: its value, or the error it threw (an input both versions reject must be
// rejected the same way).
function outcome(fn) {
	try {
		return { value: fn() };
	} catch (e) {
		return { threw: `${e?.name}: ${e?.message}` };
	}
}

// ---- End of the reference. ----

/** Sample times of each kind the scan can meet. */
const TIME_MODES = [
	'even',
	'oneGap',
	'gappy',
	'jitter',
	'veryUneven',
	'duplicates',
	'rounded',
	'unsorted',
	'bursts',
	'negativeStart'
];

function makeTimes(mode, n, r) {
	const t = [];
	const dt = [0.1, 0.25, 1 / 6, 1, 0.5][Math.floor(r() * 5)];
	let burst = 0;
	for (let i = 0; i < n; i++) {
		if (mode === 'even') t.push(i * dt);
		else if (mode === 'oneGap') t.push((i >= Math.floor(n / 3) ? i + 1 : i) * dt);
		else if (mode === 'gappy')
			t.push((t.length ? t[t.length - 1] : 0) + dt * (r() < 0.2 ? 2 + Math.floor(r() * 6) : 1));
		else if (mode === 'jitter') t.push(i * dt + r() * dt * 0.6);
		else if (mode === 'veryUneven')
			t.push((t.length ? t[t.length - 1] : 0) - dt * Math.log(1 - r()) * (r() < 0.1 ? 20 : 1));
		else if (mode === 'duplicates') t.push(Math.floor(i / (1 + Math.floor(r() * 3))) * dt);
		else if (mode === 'rounded')
			t.push(Number((1000.13 + (i + (r() < 0.1 ? 1 : 0)) / 6).toFixed(2)));
		else if (mode === 'unsorted') t.push(Math.floor(r() * n) * dt);
		else if (mode === 'bursts') {
			if (r() < 0.15) burst += 5 + r() * 30;
			t.push(burst + i * dt * 0.1);
		} else if (mode === 'negativeStart') t.push(-120 + i * dt + (r() < 0.15 ? dt * 0.3 : 0));
	}
	if (mode === 'duplicates' || mode === 'gappy' || mode === 'veryUneven') t.sort((a, b) => a - b);
	return t;
}

function makeValues(t, r, kind) {
	return t.map((ti, i) => {
		if (kind === 'flat') return 7;
		if (kind === 'steps') return Math.floor(r() * 3);
		if (kind === 'ramp') return i;
		return 50 + 40 * Math.sin((2 * Math.PI * ti) / 24) + 20 * (r() - 0.5);
	});
}

/** Missing cells of every kind validPairs drops, in either column. */
function addMissing(t, y, r, share) {
	const blanks = [NaN, null, undefined, '', '  '];
	const tt = t.slice();
	const yy = y.slice();
	for (let i = 0; i < tt.length; i++) {
		if (r() < share) yy[i] = blanks[Math.floor(r() * blanks.length)];
		if (r() < share / 3) tt[i] = blanks[Math.floor(r() * blanks.length)];
	}
	return [tt, yy];
}

function randomOptions(t, r) {
	const finite = t.filter((v) => Number.isFinite(v));
	const span = finite.length ? Math.max(...finite) - Math.min(...finite) : 0;
	const pick = (arr) => arr[Math.floor(r() * arr.length)];
	const binSize = pick([null, null, null, 0.1, 0.25, 0.37, 1, 2.5, 0, -1, NaN, span / 7]);
	const maxLag = pick([
		null,
		null,
		undefined,
		0,
		span / 4,
		span / 2,
		span * 0.9,
		span,
		span * 3,
		12,
		72,
		NaN
	]);
	const minLag = pick([0, 0, 0, undefined, 0.3, 1, span / 8, span / 3, span, -2, NaN, Infinity]);
	const options = pick([
		undefined,
		{},
		{ normalization: 'pairs' },
		{ normalization: 'biased' },
		{ normalization: 'biased' },
		{ normalization: 'nonsense' }
	]);
	return [binSize, maxLag, minLag, options];
}

// The reference is cubic, and a lag step far below the span gives it (and the new code) a
// very long lag list: such a case is skipped, and the skips are counted.
const MAX_LAG_STEPS = 4000;
function lagSteps(times, values, binSize) {
	const tt = validPairs(times, values).tt.map(Number);
	if (tt.length < 2) return 0;
	const diffs = [];
	for (let i = 1; i < tt.length; i++) diffs.push(tt[i] - tt[i - 1]);
	diffs.sort((a, b) => a - b);
	const dt = binSize != null ? binSize : diffs[Math.floor(diffs.length / 2)];
	if (!(dt > 0)) return 0;
	return (tt[tt.length - 1] - tt[0]) / (0.9 * dt);
}

// Rows out of time order (C25, 2026-12-21). The reference took the times in row order, so its
// answer depended on that order (often no lags at all: a non-positive median step).
// computeAutocorrelation now sorts the valid rows by time first, each value kept with its
// time, and says so. For such an input the reference is given the same valid rows in time
// order, and the only difference allowed is that one warning. Times in order take the plain
// comparison, untouched.
function rowsInTimeOrder(times, values) {
	if (!Array.isArray(times) || !Array.isArray(values) || times.length !== values.length)
		return null;
	const { tt, yy } = validPairs(times, values);
	let inOrder = true;
	for (let i = 1; inOrder && i < tt.length; i++)
		if (Number(tt[i]) < Number(tt[i - 1])) inOrder = false;
	if (inOrder || tt.length < 2) return null;
	const order = tt.map((_, i) => i).sort((a, b) => Number(tt[a]) - Number(tt[b]));
	return [order.map((i) => tt[i]), order.map((i) => yy[i])];
}

function compare(times, values, binSize, maxLag, minLag, options) {
	const args = [times, values, binSize, maxLag, minLag];
	if (options !== undefined) args.push(options);
	const got = outcome(() => computeAutocorrelation(...args));
	const sortedRows = rowsInTimeOrder(times, values);
	if (sortedRows) {
		const want = outcome(() => referenceAutocorrelation(...sortedRows, ...args.slice(2)));
		const { warnings, ...rest } = got.value ?? {};
		if (!got.value || warnings?.join() !== ACF_WARNINGS.sorted)
			return { diff: `warnings: ${warnings} vs the 'sorted' warning`, got };
		return { diff: firstDifference({ value: rest }, want), got };
	}
	const want = outcome(() => referenceAutocorrelation(...args));
	return { diff: firstDifference(got, want), got };
}

/** Does this call reach the uneven branch with times the two-pointer scan accepts? */
function takesTwoPointerScan(result, times, values) {
	if (!result.value || !(result.value.lags.length > 1)) return false;
	const { tt } = validPairs(times, values);
	for (let i = 0; i < tt.length; i++) {
		if (!Number.isFinite(tt[i]) || (i > 0 && !(tt[i] >= tt[i - 1]))) return false;
	}
	const diffs = [];
	for (let i = 1; i < tt.length; i++) diffs.push(tt[i] - tt[i - 1]);
	diffs.sort((a, b) => a - b);
	const median = diffs[Math.floor(diffs.length / 2)];
	return !(diffs.reduce((m, d) => Math.max(m, Math.abs(d - median)), 0) < median * 0.1);
}

describe('computeAutocorrelation is bit-identical to the pre-optimisation scan (001d4eca)', () => {
	it('seeded random series: every time pattern, value kind, missing cell and option', () => {
		let cases = 0;
		let skipped = 0;
		let twoPointer = 0;
		let unsortedWithLags = 0;
		for (let seed = 1; seed <= 1500; seed++) {
			const r = mulberry32(seed);
			const mode = TIME_MODES[seed % TIME_MODES.length];
			const n = Math.floor(r() * 90);
			let t = makeTimes(mode, n, r);
			let y = makeValues(
				t,
				r,
				['signal', 'signal', 'signal', 'steps', 'ramp', 'flat'][Math.floor(r() * 6)]
			);
			if (r() < 0.4) [t, y] = addMissing(t, y, r, 0.15);
			const [binSize, maxLag, minLag, options] = randomOptions(t, r);
			if (!(lagSteps(t, y, binSize) <= MAX_LAG_STEPS)) {
				skipped++;
				continue;
			}
			const { diff, got } = compare(t, y, binSize, maxLag, minLag, options);
			expect(diff, `seed ${seed}, ${mode}, n ${n}`).toBeNull();
			cases++;
			if (takesTwoPointerScan(got, t, y)) twoPointer++;
			if (mode === 'unsorted' && got.value?.lags.length > 1) unsortedWithLags++;
		}
		expect(cases + skipped).toBe(1500);
		expect(cases).toBeGreaterThan(1300);
		// The comparison must not pass by never reaching the changed code: a large share of
		// the cases is uneven with ordered times, and the out-of-order fallback is reached too.
		expect(twoPointer).toBeGreaterThan(400);
		expect(unsortedWithLags).toBeGreaterThan(20);
	});

	it('each option value, on one gappy series with every lag window and bin size', () => {
		const r = mulberry32(77);
		const t = [];
		for (let i = 0; i < 300 && t.length < 160; i++) if (r() >= 0.3) t.push(i * 0.1);
		const y = makeValues(t, r, 'signal');
		const span = t[t.length - 1] - t[0];
		let twoPointer = 0;
		for (const normalization of [undefined, 'pairs', 'biased']) {
			for (const binSize of [null, 0.05, 0.1, 0.33, 1, 3, span, span * 2]) {
				for (const maxLag of [null, 1, 24, span / 2, span, span * 2]) {
					for (const minLag of [0, 0.5, 5, span / 4, span]) {
						const options = normalization ? { normalization } : undefined;
						const { diff, got } = compare(t, y, binSize, maxLag, minLag, options);
						expect(diff, `${normalization} bin ${binSize} max ${maxLag} min ${minLag}`).toBeNull();
						if (takesTwoPointerScan(got, t, y)) twoPointer++;
					}
				}
			}
		}
		expect(twoPointer).toBeGreaterThan(300);
	});

	it('tiny and degenerate inputs: n = 0 to 4, flat, all missing, ragged, not arrays', () => {
		const pair = (t, y) => [t, y];
		const inputs = [
			[[], []],
			[[0], [1]],
			pair([0, 1], [1, 2]),
			pair([0, 3], [1, 2]),
			pair([0, 1, 3], [1, 2, 4]),
			pair([0, 1, 3], [5, 5, 5]),
			pair([0, 1, 3, 4], [1, 2, 4, 3]),
			pair([0, 0, 0, 0], [1, 2, 4, 3]),
			pair([0, 0, 1, 1, 5, 5], [1, 2, 4, 3, 9, 1]),
			pair([3, 2, 1, 0], [1, 2, 4, 3]),
			pair([0, 1, 3, 4], [NaN, null, undefined, '']),
			pair([0, 1, 3, 4], [1, null, 4, 3]),
			pair([null, 1, 3, 4, 9], [1, 2, 4, 3, 7]),
			pair([0, 1, 3], [1, 2]),
			[null, [1, 2]],
			[[0, 1], undefined],
			pair([0, 1, 3, 4, 9], ['1', '2', '4', '3', '7']),
			pair(['0', '1', '3', '4', '9'], [1, 2, 4, 3, 7]),
			pair([1e15, 1e15 + 1, 1e15 + 3, 1e15 + 4, 1e15 + 9], [1, 2, 4, 3, 7]),
			pair([0, 1, 3, 4, 9, 10, 11], [1, 2, 4, 3, 7, 1, 1e300])
		];
		// Not here: an infinite time, or a span that overflows (-1e308 to 1e308), made the
		// lag count infinite and the reference never returns. computeAutocorrelation now does
		// (ACF_MAX_LAGS_PER_SAMPLE): those inputs are in correlogram.lagCap.test.js.
		for (const [t, y] of inputs) {
			for (const binSize of [null, 1, 0.5, 2]) {
				for (const maxLag of [null, 2, 100]) {
					for (const normalization of ['pairs', 'biased']) {
						const { diff } = compare(t, y, binSize, maxLag, 0, { normalization });
						expect(diff, JSON.stringify([t, y, binSize, maxLag, normalization])).toBeNull();
					}
				}
			}
		}
	});

	it('ties on a slot edge and duplicate times, where which pairs count is decided by >=', () => {
		// Times on a 0.25 h grid with a 0.5 h bin: many differences land exactly on an edge
		// (k - 1/2) * 0.5 of a slot, and repeated times give several pairs per sample.
		for (let seed = 1; seed <= 60; seed++) {
			const r = mulberry32(9000 + seed);
			const t = [];
			for (let i = 0; i < 120; i++) {
				if (r() < 0.25) continue;
				t.push(i * 0.25);
				if (r() < 0.2) t.push(i * 0.25);
			}
			const y = t.map(() => r() * 10);
			for (const binSize of [0.5, 0.25, 0.75]) {
				const { diff, got } = compare(t, y, binSize, null, 0, { normalization: 'biased' });
				expect(diff, `seed ${seed} bin ${binSize}`).toBeNull();
				expect(takesTwoPointerScan(got, t, y)).toBe(true);
			}
		}
	});

	it('a long gappy record (the case the change is for)', () => {
		const r = mulberry32(3);
		const t = [];
		const y = [];
		for (let i = 0; i < 1500; i++) {
			if (r() < 0.1) continue;
			t.push(i * 0.1);
			y.push(50 + 40 * Math.sin((2 * Math.PI * i * 0.1) / 24) + 20 * (r() - 0.5));
		}
		const { diff, got } = compare(t, y, null, null, 0, undefined);
		expect(diff).toBeNull();
		expect(takesTwoPointerScan(got, t, y)).toBe(true);
		expect(got.value.lags.length).toBeGreaterThan(600);
	});
});
