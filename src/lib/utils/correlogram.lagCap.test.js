// The lag count of computeAutocorrelation is bounded, and its times are put in order (C25,
// 2026-12-21).
//
// The count was (max lag or span) / dt with dt the median step, and nothing bounded it on
// uneven data: one time far from the rest asked for tens of millions of lags (the app stopped
// answering), an infinite time or an overflowing span for infinitely many (the loop never
// ended), a median step tiny against the span for about 1e300. Those inputs were left out of
// correlogram.identity.test.js because the reference never returns on them; they are here,
// each with a time limit. Times out of order gave a result that depended on the row order.
import { describe, it, expect } from 'vitest';
import { computeAutocorrelation, ACF_MAX_LAGS_PER_SAMPLE, ACF_WARNINGS } from './correlogram.js';

/** Run `fn` and fail when it took longer than `limitMs`. */
function within(limitMs, fn) {
	const t0 = performance.now();
	const out = fn();
	expect(performance.now() - t0).toBeLessThan(limitMs);
	return out;
}

/** 1-min data (hours), a 2 h rhythm plus a deterministic wobble. */
function minuteSeries(n) {
	const t = [];
	const y = [];
	for (let i = 0; i < n; i++) {
		t.push(i / 60);
		y.push(50 + 40 * Math.sin((2 * Math.PI * i) / 120) + ((i * 7919) % 13));
	}
	return { t, y };
}

const sameDoubles = (a, b) => a.length === b.length && a.every((v, i) => Object.is(v, b[i]));

describe('computeAutocorrelation: one stray time does not set the lag count', () => {
	// 2206-01-01 16:40 typed for 2024-01-01 16:40, in hours since the first sample.
	const STRAY = (Date.UTC(2206, 0, 1, 16, 40) - Date.UTC(2024, 0, 1)) / 3600000;

	it('2,000 rows of 1-min data with one year mistyped: returns at once, limited, and says so', () => {
		const { t, y } = minuteSeries(2000);
		t[1000] = STRAY;
		// As imported with the default "sort by time": the stray row is last.
		const order = t.map((_, i) => i).sort((a, b) => t[a] - t[b]);
		const ts = order.map((i) => t[i]);
		const ys = order.map((i) => y[i]);
		const r = within(2000, () => computeAutocorrelation(ts, ys));
		expect(r.warnings).toEqual([ACF_WARNINGS.lagsLimited]);
		// The lags stop at the furthest pair inside the cap: the span of the other 1,999 rows.
		expect(r.lags.length).toBe(2000);
		expect(r.lags.at(-1)).toBeCloseTo(1999 / 60, 9);
		expect(r.dt).toBeCloseTo(1 / 60, 12);
		// The rhythm is still found (2 h), the stray row being one sample in 2,000.
		expect(r.peakLag).toBeCloseTo(2, 1);
		expect(r.peakCorrelation).toBeGreaterThan(0.9);
	});

	it('the same file in file order (the stray row in the middle) gives the same answer', () => {
		const { t, y } = minuteSeries(2000);
		t[1000] = STRAY;
		const order = t.map((_, i) => i).sort((a, b) => t[a] - t[b]);
		const sorted = computeAutocorrelation(
			order.map((i) => t[i]),
			order.map((i) => y[i])
		);
		const r = within(2000, () => computeAutocorrelation(t, y));
		expect(r.warnings).toEqual([ACF_WARNINGS.sorted, ACF_WARNINGS.lagsLimited]);
		expect(sameDoubles(r.lags, sorted.lags)).toBe(true);
		expect(sameDoubles(r.correlations, sorted.correlations)).toBe(true);
	});

	it('an epoch-0 row before the record, and an explicit max lag past the cap', () => {
		const { t, y } = minuteSeries(1500);
		const epoch = t.map((v) => v + 473352); // hours from 1970 to 2024
		epoch[0] = 0;
		const a = within(2000, () => computeAutocorrelation(epoch, y));
		expect(a.warnings).toEqual([ACF_WARNINGS.lagsLimited]);
		expect(a.lags.length).toBe(1499);
		const b = within(2000, () => computeAutocorrelation(epoch, y, null, 1e9));
		expect(b.warnings).toEqual([ACF_WARNINGS.lagsLimited]);
		expect(b.lags.length).toBe(1499);
	});

	it('a stray time within the cap is computed in full, as before, with no warning', () => {
		const { t, y } = minuteSeries(200);
		t[199] = 500; // span / dt = 30,000 = 150 per sample
		const r = computeAutocorrelation(t, y);
		expect(r.warnings).toBeUndefined();
		expect(r.lags.length).toBe(15001);
	});

	it('the cap is ACF_MAX_LAGS_PER_SAMPLE lags per sample, exactly', () => {
		expect(ACF_MAX_LAGS_PER_SAMPLE).toBe(1000);
		// 5 samples: at most 5,000 lags. A max lag of the span with span / dt = 5,000 is
		// inside the cap; one step more is over it.
		const y = [1, 5, 2, 7, 3];
		const inside = computeAutocorrelation([0, 1, 2, 4, 5000], y, 1, 5000);
		expect(inside.warnings).toBeUndefined();
		expect(inside.lags.length).toBe(5001);
		const over = computeAutocorrelation([0, 1, 2, 4, 5001], y, 1, 5001);
		expect(over.warnings).toEqual([ACF_WARNINGS.lagsLimited]);
		// The pair 1 h and 5001 h is 5,000 h apart, inside the cap: the lags run to it.
		expect(over.lags.length).toBe(5001);
		// With no pair of the stray time inside the cap, the lags stop at the furthest pair
		// that is: 4 h, lags 0 to 4.
		const far = computeAutocorrelation([0, 1, 2, 4, 6000], y, 1, 6000);
		expect(far.warnings).toEqual([ACF_WARNINGS.lagsLimited]);
		expect(far.lags).toEqual([0, 1, 2, 3, 4]);
		expect(far.counts).toEqual([5, 2, 2, 1, 1]);
	});

	it('evenly spaced data never reaches it, at any max lag or bin size', () => {
		const { t, y } = minuteSeries(300);
		for (const [bin, maxLag] of [
			[null, null],
			[null, 1e12],
			[1e-9, null],
			[1e-9, 1e12]
		]) {
			const r = computeAutocorrelation(t, y, bin, maxLag);
			expect(r.warnings).toBeUndefined();
			expect(r.lags.length).toBeLessThanOrEqual(300);
		}
	});
});

describe('computeAutocorrelation: always returns', () => {
	const y5 = [1, 2, 4, 3, 7];

	it('a span that overflows (-1e308 to 1e308)', () => {
		const r = within(1000, () => computeAutocorrelation([-1e308, 0, 1, 3, 1e308], y5));
		expect(Array.isArray(r.lags)).toBe(true);
		expect(r.lags.length).toBeLessThanOrEqual(ACF_MAX_LAGS_PER_SAMPLE * 5 + 1);
		const s = within(1000, () => computeAutocorrelation([-1e308, 0, 1, 3, 1e308], y5, 1));
		expect(s.warnings).toEqual([ACF_WARNINGS.lagsLimited]);
		// The pairs inside the cap are those of 0, 1 and 3: lags 0 to 3.
		expect(s.lags).toEqual([0, 1, 2, 3]);
	});

	it('a median step tiny against the span (0, 1e-300, 2e-300, 1)', () => {
		const r = within(1000, () => computeAutocorrelation([0, 1e-300, 2e-300, 1], [1, 2, 4, 3]));
		expect(r.warnings).toEqual([ACF_WARNINGS.lagsLimited]);
		expect(r.lags).toEqual([0, 1e-300, 2e-300]);
	});

	it('infinite times: the rows are left out, with a warning', () => {
		for (const bad of [Infinity, -Infinity]) {
			const r = within(1000, () =>
				computeAutocorrelation([0, 1, bad, 3, 4, 9], [1, 2, 9, 4, 3, 7])
			);
			const clean = computeAutocorrelation([0, 1, 3, 4, 9], y5);
			expect(r.warnings).toEqual([ACF_WARNINGS.nonFinite]);
			expect(sameDoubles(r.correlations, clean.correlations)).toBe(true);
			expect(sameDoubles(r.lags, clean.lags)).toBe(true);
			expect(r.n).toBe(5);
		}
		// Nothing left to correlate: no lags, and the warning still says why.
		const none = within(1000, () => computeAutocorrelation([Infinity, 1, -Infinity], [1, 2, 3]));
		expect(none.lags).toEqual([]);
		expect(none.warnings).toEqual([ACF_WARNINGS.nonFinite]);
	});

	it('every bin size, max lag and normalization on those inputs', () => {
		const inputs = [
			[[-1e308, 0, 1, 3, 1e308], y5],
			[
				[0, 1e-300, 2e-300, 1],
				[1, 2, 4, 3]
			],
			[[0, 1, 3, 4, Infinity], y5],
			[[0, 1, 3, 4, 1e15], y5],
			[
				[5e-324, 1e-323, 1, 2],
				[1, 2, 4, 3]
			]
		];
		for (const [t, y] of inputs) {
			for (const bin of [null, 1, 0.5, 1e-200, 1e200]) {
				for (const maxLag of [null, 2, 100, 1e300, Infinity]) {
					for (const minLag of [0, 1, 1e290]) {
						for (const normalization of ['pairs', 'biased']) {
							const r = within(1000, () =>
								computeAutocorrelation(t, y, bin, maxLag, minLag, { normalization })
							);
							expect(r.lags.length).toBe(r.correlations.length);
							expect(r.lags.length).toBeLessThanOrEqual(ACF_MAX_LAGS_PER_SAMPLE * y.length + 1);
						}
					}
				}
			}
		}
	});
});

describe('computeAutocorrelation: the row order does not matter', () => {
	// Uneven times (the time-pair path) with repeated times.
	const t = [0, 1, 1.5, 3, 4, 4, 6, 6.5, 8, 9.5, 10, 12, 12, 13.5, 15];
	const y = [3, 1, 4, 1, 5, 9, 2, 6, 5, 3, 5, 8, 9, 7, 9];

	it('shuffled rows give the result of the rows in time order, to the last bit', () => {
		const sorted = computeAutocorrelation(t, y, 1, null, 0);
		expect(sorted.warnings).toBeUndefined();
		let s = 7;
		const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
		for (let rep = 0; rep < 25; rep++) {
			// A shuffle of the rows in which rows at the same time keep their order, which is
			// what "the same data in another order" can mean for them: the places a group of
			// equal times lands in are given to its rows in their original order.
			const keys = t.map(() => rnd());
			const order = t.map((_, i) => i).sort((a, b) => keys[a] - keys[b]);
			for (const time of new Set(t)) {
				const places = order.map((v, k) => (t[v] === time ? k : -1)).filter((k) => k >= 0);
				const rows = places.map((k) => order[k]).sort((a, b) => a - b);
				places.forEach((k, m) => (order[k] = rows[m]));
			}
			const r = computeAutocorrelation(
				order.map((i) => t[i]),
				order.map((i) => y[i]),
				1,
				null,
				0
			);
			const moved = order.some((v, i) => i > 0 && t[v] < t[order[i - 1]]);
			expect(r.warnings).toEqual(moved ? [ACF_WARNINGS.sorted] : undefined);
			expect(sameDoubles(r.lags, sorted.lags)).toBe(true);
			expect(sameDoubles(r.correlations, sorted.correlations)).toBe(true);
			expect(r.counts).toEqual(sorted.counts);
			expect(Object.is(r.peakLag, sorted.peakLag)).toBe(true);
		}
	});

	it('evenly spaced data in reverse order is the same correlogram (it used to give none)', () => {
		const tt = Array.from({ length: 96 }, (_, i) => i * 0.5);
		const yy = tt.map((v) => Math.sin((2 * Math.PI * v) / 24));
		const fwd = computeAutocorrelation(tt, yy);
		const rev = computeAutocorrelation(tt.slice().reverse(), yy.slice().reverse());
		expect(rev.warnings).toEqual([ACF_WARNINGS.sorted]);
		expect(sameDoubles(rev.correlations, fwd.correlations)).toBe(true);
		expect(rev.peakLag).toBe(fwd.peakLag);
	});

	it('times in order carry no warnings key at all', () => {
		expect('warnings' in computeAutocorrelation(t, y)).toBe(false);
		expect('warnings' in computeAutocorrelation([0], [1])).toBe(false);
	});
});
