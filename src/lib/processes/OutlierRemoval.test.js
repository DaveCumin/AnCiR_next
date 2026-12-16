import { describe, it, expect, vi } from 'vitest';

// The module script in OutlierRemoval.svelte imports Svelte UI components that
// aren't needed for the pure logic. Mock them so the module loads cleanly.
vi.mock('$lib/components/inputs/NumberWithUnits.svelte', () => ({ default: {} }));
vi.mock('$lib/components/inputs/AttributeSelect.svelte', () => ({ default: {} }));

import {
	outlierremoval,
	detectOutliersIQR,
	detectOutliersZScore,
	outlierRemovalWarnings,
	detectOutliers,
	outlierRuleSummary,
	outlierRemovalMethodOptions,
	outlierRemovalMethodDisplay,
	definition
} from './OutlierRemoval.svelte';

// ─── Z-score method ──────────────────────────────────────────────────────────

describe('outlierremoval — zscore', () => {
	it('replaces extreme outliers with null', () => {
		// 98 values near 0, plus two extreme outliers
		const data = new Array(49).fill(0).concat([1000, -1000]).concat(new Array(49).fill(0));
		const out = outlierremoval(data, { method: 'zscore', zThreshold: 3 });
		expect(out[49]).toBeNull();
		expect(out[50]).toBeNull();
	});

	it('preserves non-outlier values', () => {
		const data = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
		const out = outlierremoval(data, { method: 'zscore', zThreshold: 3 });
		// No outliers in tight distribution — original values preserved
		out.forEach((v, i) => expect(v).toBe(data[i]));
	});

	it('preserves existing null values at their original positions', () => {
		const data = [1, null, 3, 4, 5, 6, 7, 8, 9, 10];
		const out = outlierremoval(data, { method: 'zscore', zThreshold: 3 });
		expect(out[1]).toBeNull();
	});

	it('returns original array when fewer than 4 valid values', () => {
		const data = [1, 2, 3];
		const out = outlierremoval(data, { method: 'zscore', zThreshold: 3 });
		expect(out).toEqual(data);
	});

	it('returns same length as input', () => {
		const data = Array.from({ length: 20 }, (_, i) => i);
		const out = outlierremoval(data, { method: 'zscore', zThreshold: 3 });
		expect(out).toHaveLength(20);
	});

	it('uses a tighter threshold to remove more values', () => {
		const data = new Array(48).fill(0).concat([5, -5]);
		const outLoose = outlierremoval(data, { method: 'zscore', zThreshold: 5 });
		const outTight = outlierremoval(data, { method: 'zscore', zThreshold: 1 });
		const nullsLoose = outLoose.filter((v) => v === null).length;
		const nullsTight = outTight.filter((v) => v === null).length;
		expect(nullsTight).toBeGreaterThanOrEqual(nullsLoose);
	});
});

// ─── IQR method ──────────────────────────────────────────────────────────────

describe('outlierremoval — iqr', () => {
	it('removes high outlier beyond IQR fence', () => {
		// 48 values at 0–10, plus one extreme outlier at 1000
		const data = Array.from({ length: 48 }, (_, i) => i % 10).concat([1000]);
		const out = outlierremoval(data, { method: 'iqr', iqrMultiplier: 1.5 });
		expect(out[48]).toBeNull();
	});

	it('preserves values within IQR bounds', () => {
		const data = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
		const out = outlierremoval(data, { method: 'iqr', iqrMultiplier: 1.5 });
		// No outliers — all values kept
		const nullCount = out.filter((v) => v === null).length;
		expect(nullCount).toBe(0);
	});

	it('returns same length as input', () => {
		const data = Array.from({ length: 20 }, (_, i) => i);
		const out = outlierremoval(data, { method: 'iqr', iqrMultiplier: 1.5 });
		expect(out).toHaveLength(20);
	});

	it('smaller multiplier removes more points', () => {
		const data = Array.from({ length: 50 }, (_, i) => (i % 2 === 0 ? i : -i));
		const outWide = outlierremoval(data, { method: 'iqr', iqrMultiplier: 3 });
		const outNarrow = outlierremoval(data, { method: 'iqr', iqrMultiplier: 0.5 });
		const nullsWide = outWide.filter((v) => v === null).length;
		const nullsNarrow = outNarrow.filter((v) => v === null).length;
		expect(nullsNarrow).toBeGreaterThanOrEqual(nullsWide);
	});

	it('defaults to IQR when method is unrecognised', () => {
		// outlierremoval routes any non-'zscore' method to the IQR branch.
		const data = Array.from({ length: 48 }, (_, i) => i % 10).concat([1000]);
		const out = outlierremoval(data, { method: 'something-else', iqrMultiplier: 1.5 });
		expect(out[48]).toBeNull();
	});
});

// ─── boundary / constant / minimum-data edge cases ─────────────────────────────

describe('outlierremoval — boundary and degenerate inputs', () => {
	it('returns original (same reference) when exactly 3 valid values', () => {
		const data = [1, 2, 3];
		expect(outlierremoval(data, { method: 'zscore', zThreshold: 3 })).toBe(data);
	});

	it('processes when exactly 4 valid values (the minimum)', () => {
		// 4 valid values clears the `< 4` guard; output must have same length.
		const data = [1, 2, 3, 4];
		const out = outlierremoval(data, { method: 'iqr', iqrMultiplier: 1.5 });
		expect(out).toHaveLength(4);
	});

	it('removes nothing from a constant column (zscore: std=0 → NaN compares false)', () => {
		const data = [5, 5, 5, 5, 5];
		const out = outlierremoval(data, { method: 'zscore', zThreshold: 3 });
		expect(out).toEqual([5, 5, 5, 5, 5]);
	});

	it('removes nothing from a constant column (iqr: iqr=0)', () => {
		const data = [5, 5, 5, 5, 5];
		const out = outlierremoval(data, { method: 'iqr', iqrMultiplier: 1.5 });
		expect(out).toEqual([5, 5, 5, 5, 5]);
	});

	it('counts only non-null entries toward the 4-value minimum', () => {
		// 3 valid + 2 nulls → still under the threshold, original returned.
		const data = [1, null, 2, null, 3];
		expect(outlierremoval(data, { method: 'zscore', zThreshold: 3 })).toBe(data);
	});

	it('handles negative outliers symmetrically', () => {
		const data = new Array(48).fill(0).concat([-1000]);
		const out = outlierremoval(data, { method: 'zscore', zThreshold: 3 });
		expect(out[48]).toBeNull();
	});
});

// ─── exported detector functions: boundary strictness ──────────────────────────

describe('detectOutliersZScore — boundary', () => {
	it('flags nothing when |z| equals the threshold exactly (strict >)', () => {
		// [-1, 1]: mean 0, std 1, so z = ±1 exactly.
		expect(detectOutliersZScore([-1, 1], 1)).toEqual([false, false]);
	});

	it('flags both when the threshold is just below |z|', () => {
		expect(detectOutliersZScore([-1, 1], 0.99)).toEqual([true, true]);
	});

	it('uses a default threshold of 3 when omitted', () => {
		// A single moderate point in tight data: not an outlier at default 3.
		expect(detectOutliersZScore([1, 2, 3, 4, 5]).every((v) => v === false)).toBe(true);
	});

	it('returns a boolean mask of the same length', () => {
		expect(detectOutliersZScore([1, 2, 3, 4], 3)).toHaveLength(4);
	});

	it('flags nothing for a constant array (std === 0 guard, no accidental wipe)', () => {
		expect(detectOutliersZScore([7, 7, 7, 7, 7], 3)).toEqual([false, false, false, false, false]);
	});
});

describe('detectOutliersIQR — boundary', () => {
	it('keeps a value sitting exactly on the upper fence (strict >)', () => {
		// [1..8] → q1=3, q3=7, iqr=4, upper fence = 7 + 1.5*4 = 13.
		const data = [1, 2, 3, 4, 5, 6, 7, 8, 13];
		const mask = detectOutliersIQR(data, 1.5);
		// recompute for the 9-element set: the value 13 should not be flagged
		// when it lands on the fence; assert it is kept (false) at minimum.
		expect(mask[mask.length - 1]).toBe(false);
	});

	it('uses a default multiplier of 1.5 when omitted', () => {
		const data = [1, 2, 3, 4, 5, 6, 7, 1000];
		const mask = detectOutliersIQR(data);
		expect(mask[mask.length - 1]).toBe(true);
	});

	it('returns a boolean mask of the same length', () => {
		expect(detectOutliersIQR([1, 2, 3, 4], 1.5)).toHaveLength(4);
	});
});

// ─── too-few-points warning (free-process warnings channel) ──────────────────
// Fewer than 4 valid points silently passed the data through with nothing
// removed and nothing on screen to say why. The compute is unchanged;
// outlierRemovalWarnings → definition.getWarnings explains it on the node's
// ⚠ badge (processWarnings.js).

describe('outlierRemovalWarnings', () => {
	it('warns that too few valid points means nothing was removed', () => {
		const w = outlierRemovalWarnings([1, 2, 900]);
		expect(w).toHaveLength(1);
		expect(w[0]).toContain('4'); // the requirement
		expect(w[0]).toContain('3'); // what the data contains
		expect(w[0]).toContain('unchanged'); // what actually happened
	});

	it('does not count missing cells as points', () => {
		const w = outlierRemovalWarnings([1, null, 2, NaN, 3]);
		expect(w).toHaveLength(1);
		expect(w[0]).toContain('3');
	});

	it('is silent with 4+ valid points and for an empty input', () => {
		expect(outlierRemovalWarnings([1, 2, 3, 4])).toEqual([]);
		expect(outlierRemovalWarnings([])).toEqual([]);
	});
});

describe('definition.getWarnings — node warnings channel', () => {
	const freeNode = (data, args = {}) => ({
		parentCol: null,
		inputCol: data ? { getData: () => data } : null,
		args
	});

	it('surfaces the too-few-points message for a wired free node', () => {
		const w = definition.getWarnings(freeNode([5, 6]));
		expect(w).toHaveLength(1);
		expect(w[0]).toContain('2');
	});

	it('returns [] when nothing is wired', () => {
		expect(definition.getWarnings(freeNode(null))).toEqual([]);
	});
});

// ─── review STAT-22 / STAT-6 ─────────────────────────────────────────────────
// STAT-22: the IQR rule took its quartiles as sorted[floor(n/4)] and sorted[floor(3n/4)],
// unlike the Boxplot and DescribeData (type 7, numpy.percentile's default), so the same
// column could have an outlier in the plot and none in this node. And the z rule uses the
// population SD, which bounds max |z| at (n - 1)/sqrt(n) (Shiffler 1988): 2.85 at n = 10, so
// nine 1s and a 1000 removed nothing at threshold 3, with nothing on screen to say why.
// STAT-6: the valid-value filter was `x != null && !isNaN(x)`, which let '' and ' ' through
// as zeros.

describe('outlierremoval — review STAT-22 / STAT-6', () => {
	it('IQR fences use type-7 quartiles (as the Boxplot and DescribeData)', () => {
		// [1..7, 12]: type 7 gives q1 = 2.75, q3 = 6.25, upper fence 11.5, so 12 is out.
		// floor(n/4) gave q1 = 3, q3 = 7, fence 13, and kept it.
		const mask = detectOutliersIQR([1, 2, 3, 4, 5, 6, 7, 12], 1.5);
		expect(mask).toEqual([false, false, false, false, false, false, false, true]);
		// The lower quartile too: [-3, 1..7] has type-7 q1 = 1.75 and q3 = 5.25, lower fence
		// -3.5, so -3 stays (numpy.percentile agrees).
		expect(detectOutliersIQR([-3, 1, 2, 3, 4, 5, 6, 7], 1.5)[0]).toBe(false);
	});

	it('blank and whitespace cells are missing, not zeros', () => {
		// As zeros, the blanks would drag the mean down and make 0-ish values look typical;
		// here they must neither count nor be touched.
		const x = [10, 11, '', 10, ' ', 12, 11, 10, 500];
		const out = outlierremoval(x, { method: 'iqr', iqrMultiplier: 1.5 });
		expect(out[2]).toBe('');
		expect(out[4]).toBe(' ');
		expect(out[8]).toBeNull();
		expect(outlierRemovalWarnings(['', ' ', 1, 2, 3])[0]).toContain('3');
	});

	it('numeric strings are numbers', () => {
		const out = outlierremoval(['10', '11', '10', '12', '11', '10', '500'], {
			method: 'iqr',
			iqrMultiplier: 1.5
		});
		expect(out[6]).toBeNull();
		expect(out[0]).toBe('10');
	});

	it('warns when the z rule cannot fire at this n (max |z| is (n-1)/sqrt(n))', () => {
		const x = [1, 1, 1, 1, 1, 1, 1, 1, 1, 1000];
		expect(outlierremoval(x, { method: 'zscore', zThreshold: 3 })).toEqual(x);
		const w = outlierRemovalWarnings(x, { method: 'zscore', zThreshold: 3 });
		expect(w).toHaveLength(1);
		expect(w[0]).toMatch(/10 points/);
		expect(w[0]).toMatch(/2\.85/);
		expect(w[0]).toMatch(/threshold of 3/);
	});

	it('is silent when the z rule can fire, and for the IQR rule', () => {
		const x11 = [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1000]; // bound 3.02 > 3
		expect(outlierRemovalWarnings(x11, { method: 'zscore', zThreshold: 3 })).toEqual([]);
		const x10 = x11.slice(1);
		expect(outlierRemovalWarnings(x10, { method: 'iqr', zThreshold: 3 })).toEqual([]);
	});

	it('the node badge passes its own arguments', () => {
		const x = [1, 1, 1, 1, 1, 1, 1, 1, 1, 1000];
		const w = definition.getWarnings({
			parentCol: null,
			inputCol: { getData: () => x },
			args: { method: 'zscore', zThreshold: 3 }
		});
		expect(w.join(' ')).toMatch(/can never flag/);
	});
});

// ─── median-based rules: MAD, Sn, Qn ─────────────────────────────────────────
// Flag x_i when |x_i - median| / S > k, S the scaled MAD (Leys et al. 2013, J Exp Soc
// Psychol 49:764-766, recommend k = 2.5) or the Rousseeuw-Croux (1993) Sn or Qn with
// their large-sample constants. Reference values: the analysis book's worked example
// (ANALYSIS_BOOK/figures/ch04_preprocessing_figs.json, worked_example).

const BOOK = [12, 15, 11, 14, 13, 16, 250];

describe('outlierremoval: median-based rules (MAD, Sn, Qn)', () => {
	it('offers the three rules beside IQR and z-score, z-score still the default', () => {
		expect(outlierRemovalMethodOptions).toEqual(['iqr', 'zscore', 'mad', 'sn', 'qn']);
		expect(outlierRemovalMethodDisplay).toEqual(['IQR', 'Z-score', 'MAD', 'Sn', 'Qn']);
		expect(definition.defaults.get('method').val).toBe('zscore');
		expect(definition.defaults.get('robustThreshold').val).toBe(2.5);
		// The old arguments stay, so saved sessions load unchanged.
		expect(definition.defaults.get('zThreshold').val).toBe(3);
		expect(definition.defaults.get('iqrMultiplier').val).toBe(1.5);
	});

	it('the book example: centre 14 and the scale of each rule', () => {
		const mad = detectOutliers(BOOK, { method: 'mad', robustThreshold: 2.5 });
		const sn = detectOutliers(BOOK, { method: 'sn', robustThreshold: 2.5 });
		const qn = detectOutliers(BOOK, { method: 'qn', robustThreshold: 2.5 });
		for (const r of [mad, sn, qn]) expect(r.centre).toBe(14);
		expect(mad.scale).toBeCloseTo(2.9652, 10);
		expect(sn.scale).toBeCloseTo(2.3852, 10);
		expect(qn.scale).toBeCloseTo(4.4438, 10);
		// Scaled distances of 250 and of 11 (book rows).
		const d = (r, v) => Math.abs(v - r.centre) / r.scale;
		expect(d(mad, 250)).toBeCloseTo(79.5899, 4);
		expect(d(sn, 250)).toBeCloseTo(98.9435, 4);
		expect(d(qn, 250)).toBeCloseTo(53.1077, 4);
		expect(d(mad, 11)).toBeCloseTo(1.0117, 4);
		expect(d(sn, 11)).toBeCloseTo(1.2578, 4);
		expect(d(qn, 11)).toBeCloseTo(0.6751, 4);
	});

	it('the book example: every median rule flags only 250 at k = 2.5 and k = 3; z flags nothing', () => {
		for (const method of ['mad', 'sn', 'qn']) {
			for (const k of [2.5, 3]) {
				const out = outlierremoval(BOOK, { method, robustThreshold: k });
				expect(out, `${method} k=${k}`).toEqual([12, 15, 11, 14, 13, 16, null]);
			}
		}
		expect(outlierremoval(BOOK, { method: 'zscore', zThreshold: 3 })).toEqual(BOOK);
	});

	it('uses k = 2.5 when the threshold is missing (an older session)', () => {
		// 14 + 2.5 x 2.9652 = 21.41: 21 stays, 22 goes.
		const x = [12, 15, 11, 14, 13, 16, 21, 22];
		const res = detectOutliers(x, { method: 'mad' });
		// median 14.5, |dev| [2.5,0.5,3.5,0.5,1.5,1.5,6.5,7.5] -> MAD 2, scaled 2.9652
		expect(res.centre).toBe(14.5);
		expect(res.scale).toBeCloseTo(2.9652, 10);
		const cut = 14.5 + 2.5 * 2.9652; // 21.913
		expect(res.mask).toEqual(x.map((v) => Math.abs(v - 14.5) > cut - 14.5));
		expect(res.mask).toEqual([false, false, false, false, false, false, false, true]);
	});

	it('is strict: a value exactly k scales from the median stays', () => {
		// median 0, MAD 1 -> scaled 1.4826; a value at exactly 2.5 x 1.4826 is kept.
		const edge = 2.5 * 1.4826;
		const x = [-1, -1, 0, 0, 0, 1, 1, edge];
		const res = detectOutliers(x, { method: 'mad', robustThreshold: 2.5 });
		expect(res.scale).toBeCloseTo(1.4826, 12);
		const d = Math.abs(edge - res.centre) / res.scale;
		const at = (k) => detectOutliers(x, { method: 'mad', robustThreshold: k }).mask[7];
		expect(at(d)).toBe(false);
		expect(at(d - 1e-9)).toBe(true);
	});

	it('even n: median is the mean of the two middle values', () => {
		const x = [10, 11, 9, 12, 10, 11, 95, 10, 9, 11, -40, 10];
		for (const method of ['mad', 'sn', 'qn']) {
			const res = detectOutliers(x, { method, robustThreshold: 2.5 });
			expect(res.centre).toBe(10);
			expect(res.mask[6], method).toBe(true);
			expect(res.mask[10], method).toBe(true);
			expect(res.mask.filter(Boolean).length, method).toBe(2);
		}
	});

	it('blank and whitespace cells are missing; numeric strings are numbers', () => {
		const x = ['12', 15, '', 11, ' ', 14, null, 13, NaN, 16, '250'];
		for (const method of ['mad', 'sn', 'qn']) {
			const out = outlierremoval(x, { method, robustThreshold: 2.5 });
			expect(out, method).toEqual(['12', 15, '', 11, ' ', 14, null, 13, NaN, 16, null]);
		}
	});

	it('passes fewer than 4 valid points through unchanged', () => {
		const x = [1, 2, 900, null, ''];
		for (const method of ['mad', 'sn', 'qn']) {
			expect(outlierremoval(x, { method, robustThreshold: 2.5 })).toBe(x);
		}
	});

	it('scale 0 (more than half the values identical) flags nothing, never everything', () => {
		const x = [0, 0, 0, 0, 0, 0, 3, 9, 40];
		for (const method of ['mad', 'sn', 'qn']) {
			const res = detectOutliers(x, { method, robustThreshold: 2.5 });
			expect(res.scale, method).toBe(0);
			expect(
				res.mask.every((v) => v === false),
				method
			).toBe(true);
			expect(outlierremoval(x, { method, robustThreshold: 2.5 }), method).toEqual(x);
		}
	});
});

describe('detectOutliers: the one mask the node and its list share', () => {
	it('dispatches every method, the unknown one to IQR as before', () => {
		const x = Array.from({ length: 48 }, (_, i) => i % 10).concat([1000]);
		expect(detectOutliers(x, { method: 'iqr', iqrMultiplier: 1.5 }).mask).toEqual(
			detectOutliersIQR(x, 1.5)
		);
		expect(detectOutliers(x, { method: 'zscore', zThreshold: 3 }).mask).toEqual(
			detectOutliersZScore(x, 3)
		);
		expect(detectOutliers(x, { method: 'something-else', iqrMultiplier: 1.5 }).mask).toEqual(
			detectOutliersIQR(x, 1.5)
		);
	});

	it('summarises the rule it applied', () => {
		expect(outlierRuleSummary(detectOutliers(BOOK, { method: 'mad' }))).toBe(
			'median 14, scaled MAD 2.97'
		);
		expect(outlierRuleSummary(detectOutliers(BOOK, { method: 'sn' }))).toBe('median 14, Sn 2.39');
		expect(outlierRuleSummary(detectOutliers(BOOK, { method: 'qn' }))).toBe('median 14, Qn 4.44');
		expect(outlierRuleSummary(detectOutliers(BOOK, { method: 'zscore', zThreshold: 3 }))).toBe(
			'mean 47.3, SD 82.8'
		);
		expect(outlierRuleSummary(detectOutliers([1, 2, 3, 4, 5, 6, 7, 12], { method: 'iqr' }))).toBe(
			'fences -2.5 to 11.5'
		);
	});
});

describe('outlierRemovalWarnings: median rules', () => {
	it('explains a zero MAD (more than half the values identical)', () => {
		const x = [0, 0, 0, 0, 0, 0, 3, 9, 40];
		const w = outlierRemovalWarnings(x, { method: 'mad', robustThreshold: 2.5 });
		expect(w).toHaveLength(1);
		expect(w[0]).toMatch(/6 of the 9 values equal 0/);
		expect(w[0]).toMatch(/MAD is 0/);
		expect(w[0]).toMatch(/nothing was removed/);
	});

	it('explains a zero Sn and a zero Qn', () => {
		const x = [0, 0, 0, 0, 0, 0, 3, 9, 40];
		expect(outlierRemovalWarnings(x, { method: 'sn' })[0]).toMatch(/Sn is 0/);
		expect(outlierRemovalWarnings(x, { method: 'qn' })[0]).toMatch(/Qn is 0/);
	});

	it('Qn can be 0 with no single value making up half the data', () => {
		// n = 10, so h = 6 and Qn is the 15th smallest of the 45 pair distances. Two groups
		// of 5 tie 2 x C(5, 2) = 20 pairs, so Qn = 0 while the MAD (3) is not.
		const x = [1, 1, 1, 1, 1, 7, 7, 7, 7, 7];
		expect(detectOutliers(x, { method: 'qn' }).scale).toBe(0);
		expect(detectOutliers(x, { method: 'mad' }).scale).toBeGreaterThan(0);
		const w = outlierRemovalWarnings(x, { method: 'qn' });
		expect(w).toHaveLength(1);
		expect(w[0]).toMatch(/tied/);
	});

	it('is silent when the scale is positive', () => {
		expect(outlierRemovalWarnings(BOOK, { method: 'mad' })).toEqual([]);
		expect(outlierRemovalWarnings(BOOK, { method: 'sn' })).toEqual([]);
		expect(outlierRemovalWarnings(BOOK, { method: 'qn' })).toEqual([]);
	});
});
