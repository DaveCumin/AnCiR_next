import { describe, it, expect } from 'vitest';
import {
	pairedDifferences,
	pairedTTest,
	wilcoxonSignedRank,
	wilcoxonSignedRankExactP
} from './pairedTests.js';

// Reference values from R 4.x, the call in a comment beside each. scipy 1.18 agrees
// (ttest_rel; wilcoxon(method='exact') and wilcoxon(method='approx', correction=True)).

// No ties, no zero differences: the exact signed-rank p applies.
const X = [125, 115, 130, 140, 140.5, 115.5, 141, 125.5, 140.25, 135];
const Y = [110, 122, 125, 120, 141, 124, 123, 137, 135.5, 145];
// Ties among |d| and three zero differences: the normal approximation applies.
const X2 = [10, 12, 9, 14, 11, 13, 10, 15, 12, 11, 9, 16];
const Y2 = [8, 12, 10, 11, 9, 13, 7, 12, 13, 9, 9, 12];

describe('pairedDifferences', () => {
	it('drops a pair with a missing value in either column and counts it', () => {
		const r = pairedDifferences([1, null, 3, 'x', 5, 6], [2, 2, '', 4, 4]);
		// rows 0 and 4 are complete; row 5 has no partner in the shorter column
		expect(r.diffs).toEqual([-1, 1]);
		expect(r.nPairs).toBe(2);
		expect(r.nDropped).toBe(4);
	});
});

describe('pairedTTest matches R t.test(x, y, paired = TRUE)', () => {
	it('t, df, p, mean difference, 95% CI and d_z', () => {
		// t.test(X, Y, paired = TRUE): t = 0.667833572714, df = 9, p = 0.520995569108,
		//   mean difference 2.525, 95% CI -6.02794952132 to 11.0779495213
		// mean(X - Y) / sd(X - Y) = 0.21118751877
		const r = pairedTTest(X, Y, 0.05);
		expect(r.valid).toBe(true);
		expect(r.nPairs).toBe(10);
		expect(r.df).toBe(9);
		expect(r.t).toBeCloseTo(0.667833572714, 10);
		expect(r.pValue).toBeCloseTo(0.520995569108, 10);
		expect(r.difference).toBeCloseTo(2.525, 12);
		expect(r.ciLow).toBeCloseTo(-6.02794952132, 9);
		expect(r.ciHigh).toBeCloseTo(11.0779495213, 9);
		expect(r.dz).toBeCloseTo(0.21118751877, 10);
	});

	it('the interval follows alpha', () => {
		// t.test(X, Y, paired = TRUE, conf.level = 0.99)$conf.int: -9.762245023 14.812245023
		const r = pairedTTest(X, Y, 0.01);
		expect(r.ciLow).toBeCloseTo(-9.762245023, 8);
		expect(r.ciHigh).toBeCloseTo(14.812245023, 8);
	});

	it('a second data set (ties do not matter to the t-test)', () => {
		// t.test(X2, Y2, paired = TRUE): t = 2.83691756416, df = 11, p = 0.0161707966318,
		//   mean difference 1.41666666667, 95% CI 0.31756447578 to 2.51576885755
		const r = pairedTTest(X2, Y2);
		expect(r.t).toBeCloseTo(2.83691756416, 10);
		expect(r.df).toBe(11);
		expect(r.pValue).toBeCloseTo(0.0161707966318, 11);
		expect(r.difference).toBeCloseTo(1.41666666667, 10);
		expect(r.ciLow).toBeCloseTo(0.31756447578, 9);
		expect(r.ciHigh).toBeCloseTo(2.51576885755, 9);
	});

	it('uses only complete pairs', () => {
		const a = [...X, 999, null];
		const b = [...Y, null, 5];
		const r = pairedTTest(a, b);
		expect(r.nPairs).toBe(10);
		expect(r.nDropped).toBe(2);
		expect(r.t).toBeCloseTo(0.667833572714, 10);
	});

	it('needs two complete pairs', () => {
		const r = pairedTTest([1, null], [2, 3]);
		expect(r.valid).toBe(false);
		expect(r.reason).toMatch(/at least 2 complete pairs \(found 1\)/);
	});

	it('identical differences: infinite t and p = 0, or t = 0 and p = 1 when they are all zero', () => {
		const shifted = pairedTTest([2, 3, 4], [1, 2, 3]);
		expect(shifted.t).toBe(Infinity);
		expect(shifted.pValue).toBe(0);
		expect(Number.isNaN(shifted.dz)).toBe(true);
		const same = pairedTTest([1, 2, 3], [1, 2, 3]);
		expect(same.t).toBe(0);
		expect(same.pValue).toBe(1);
	});
});

describe('wilcoxonSignedRank matches R wilcox.test(x, y, paired = TRUE)', () => {
	it('exact p without ties or zeros', () => {
		// wilcox.test(X, Y, paired = TRUE): V = 32, p-value = 0.6953125 (exact)
		const r = wilcoxonSignedRank(X, Y);
		expect(r.valid).toBe(true);
		expect(r.pMethod).toBe('exact');
		expect(r.v).toBe(32);
		expect(r.vMinus).toBe(23);
		expect(r.pValue).toBe(0.6953125);
		expect(r.nUsed).toBe(10);
		expect(r.nZeros).toBe(0);
		expect(r.hasTies).toBe(false);
		// (32 - 23) / 55
		expect(r.rankBiserial).toBeCloseTo(9 / 55, 12);
	});

	it('the normal approximation agrees with exact = FALSE on the same data', () => {
		// wilcox.test(X, Y, paired = TRUE, exact = FALSE): V = 32, p-value = 0.683480902201
		// The z the node reports is this approximation's, whichever p is used.
		const r = wilcoxonSignedRank(X, Y);
		const sigma = Math.sqrt((10 * 11 * 21) / 24);
		expect(r.z).toBeCloseTo((32 - 27.5 - 0.5) / sigma, 12);
	});

	it('ties and zeros: zeros dropped, average ranks, normal approximation with continuity correction', () => {
		// wilcox.test(X2, Y2, paired = TRUE): V = 42, p-value = 0.0232738329836
		//   (with the warnings "cannot compute exact p-value with ties" and "... with zeroes")
		const r = wilcoxonSignedRank(X2, Y2);
		expect(r.pMethod).toBe('asymptotic');
		expect(r.nPairs).toBe(12);
		expect(r.nZeros).toBe(3);
		expect(r.nUsed).toBe(9);
		expect(r.hasTies).toBe(true);
		expect(r.v).toBe(42);
		expect(r.pValue).toBeCloseTo(0.0232738329836, 11);
		// R+ = 42, R- = 45 - 42 = 3
		expect(r.rankBiserial).toBeCloseTo((42 - 3) / 45, 12);
	});

	it('exact p for the smallest tail', () => {
		// x <- 1:12 + 0.5 * (1:12); wilcox.test(x, 1:12, paired = TRUE): V = 78, p = 0.00048828125
		const b = Array.from({ length: 12 }, (_, i) => i + 1);
		const a = b.map((v) => v * 1.5);
		const r = wilcoxonSignedRank(a, b);
		expect(r.pMethod).toBe('exact');
		expect(r.v).toBe(78);
		expect(r.pValue).toBe(2 / 2 ** 12);
		expect(r.rankBiserial).toBe(1);
	});

	it('50 or more non-zero differences use the normal approximation, as R does', () => {
		const a = Array.from({ length: 50 }, (_, i) => (i % 2 ? 1 : -1) * (i + 1) * 1.01);
		const b = new Array(50).fill(0);
		expect(wilcoxonSignedRank(a, b).pMethod).toBe('asymptotic');
		expect(wilcoxonSignedRank(a.slice(0, 49), b.slice(0, 49)).pMethod).toBe('exact');
	});

	it('every difference zero is refused with the reason', () => {
		const r = wilcoxonSignedRank([1, 2, 3], [1, 2, 3]);
		expect(r.valid).toBe(false);
		expect(r.reason).toMatch(/Every difference is zero/);
	});
});

describe('wilcoxonSignedRankExactP', () => {
	it('is the subset-sum distribution: n = 3 has 8 sign patterns', () => {
		// V takes 0,1,2,3,3,4,5,6: P(V <= 0) = 1/8, P(V <= 1) = 2/8, P(V <= 2) = 3/8
		expect(wilcoxonSignedRankExactP(0, 3)).toBe(0.25);
		expect(wilcoxonSignedRankExactP(6, 3)).toBe(0.25);
		expect(wilcoxonSignedRankExactP(1, 3)).toBe(0.5);
		expect(wilcoxonSignedRankExactP(3, 3)).toBe(1);
	});

	it('n = 49 stays exact: 2 * psignrank(300, 49)', () => {
		// 2 * psignrank(300, 49) = 0.00150352847026
		expect(wilcoxonSignedRankExactP(300, 49)).toBeCloseTo(0.00150352847026, 13);
	});

	it('NaN for a half-integer V (ties never reach the exact branch)', () => {
		expect(Number.isNaN(wilcoxonSignedRankExactP(2.5, 5))).toBe(true);
	});
});
