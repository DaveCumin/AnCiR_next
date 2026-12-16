// The Compare groups node's permutation test of the subject labels (Analysis book Ch 6
// review, 2026-12-16: "a permutation option for subject labels"). Each subject keeps its
// value; the labels are reassigned (utils/labelPermutation.js, whose tests pin the maths).
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockColumns = {};
vi.mock('$lib/core/core.svelte', () => ({
	core: { rawData: { set: vi.fn(), get: vi.fn(), has: vi.fn() } }
}));
vi.mock('$lib/core/Column.svelte', () => ({
	Column: class {},
	getColumnById: (id) => mockColumns[id],
	removeColumn: vi.fn()
}));
vi.mock('$lib/components/inputs/ColumnSelector.svelte', () => ({ default: {} }));
vi.mock('$lib/components/inputs/NumberWithUnits.svelte', () => ({ default: {} }));
vi.mock('$lib/components/inputs/StoreValueButton.svelte', () => ({ default: {} }));
vi.mock('$lib/components/plotbits/Table.svelte', () => ({ default: {} }));
vi.mock('$lib/components/plotbits/helpers/save.svelte.js', () => ({
	showNodeResultTable: vi.fn(),
	saveStaticDataAsCSV: vi.fn()
}));

import {
	groupcomparison,
	effectSizeNameOf,
	statisticNameOf,
	methodLineOf,
	PERMUTATION_TEST
} from './GroupComparison.svelte';
import { core } from '$lib/core/core.svelte';

const col = (id, name, data) => (mockColumns[id] = { id, name, getData: () => data });
const written = (id) => core.rawData.set.mock.calls.filter((c) => c[0] === id).at(-1)?.[1];

beforeEach(() => {
	Object.keys(mockColumns).forEach((k) => delete mockColumns[k]);
	core.rawData.set.mockClear();
	for (const id of [11, 12, 13]) mockColumns[id] = { type: 'number', data: -1 };
});
const args = (over = {}) => ({
	xIN: 1,
	yIN: [2],
	method: 'permutation',
	alpha: 0.05,
	postHocEnabled: true,
	nPermutations: 9999,
	permSeed: 12345,
	out: { statistic: 11, pvalue: 12, effectSize: 13 },
	...over
});

describe('two groups', () => {
	it("gives the book's worked example: difference 0.53 h, exact p = 2/20, and says p cannot go lower", () => {
		col(1, 'group', ['treated', 'treated', 'treated', 'control', 'control', 'control']);
		col(2, 'period', [23.9, 24.1, 24.3, 23.4, 23.6, 23.7]);
		const [res, valid] = groupcomparison(args());
		expect(valid).toBe(true);
		const c = res.comparisons[2];
		expect(c.test).toBe(PERMUTATION_TEST);
		expect(c.permStatistic).toBeCloseTo(0.533333, 5);
		expect(c.difference).toBeCloseTo(0.533333, 5);
		expect(c.pValue).toBeCloseTo(0.1, 12);
		expect(c.pExact).toBe(true);
		expect(statisticNameOf(c)).toBe('difference in means');
		expect(effectSizeNameOf(c)).toBe("Cohen's d (pooled SD)");
		expect(methodLineOf(c)).toBe(
			'Permutation test of the group labels, difference in means (first group minus second), two-sided, exact over all 20 labellings'
		);
		// The ports carry the statistic, the p and Cohen's d.
		expect(written(11)).toEqual([c.permStatistic]);
		expect(written(12)).toEqual([0.1]);
		expect(written(13)[0]).toBeCloseTo(c.cohenD, 12);
		expect(res.warnings).toEqual([
			'period: With groups of 3, 3 there are only 20 ways to assign the labels, so the smallest p this test can give is 0.1, above alpha (0.05): no difference, however large, can be significant. Add subjects.'
		]);
	});

	it('samples the labellings at random when there are too many, reproducibly from the seed', () => {
		const g = [];
		const y = [];
		for (let i = 0; i < 14; i++) {
			g.push('a', 'b');
			y.push(10 + Math.sin(i), 10.8 + Math.cos(i));
		}
		col(1, 'group', g);
		col(2, 'v', y);
		const [res] = groupcomparison(args({ nPermutations: 999, permSeed: 4 }));
		const c = res.comparisons[2];
		expect(c.pExact).toBe(false);
		expect(c.nPermutations).toBe(999);
		expect(methodLineOf(c)).toMatch(
			/^Permutation test of the group labels, difference in means .*, 999 random labellings of 40,116,600 \(seed 4\), p = \(b \+ 1\) \/ \(m \+ 1\)$/
		);
		const [again] = groupcomparison(args({ nPermutations: 999, permSeed: 4 }));
		expect(again.comparisons[2].pValue).toBe(c.pValue);
		expect(res.warnings).toEqual([]);
	});
});

describe('three or more groups', () => {
	it('uses F, reports eta squared, and runs Holm-adjusted pairwise permutation tests', () => {
		col(1, 'group', ['a', 'a', 'a', 'b', 'b', 'b', 'c', 'c', 'c']);
		col(2, 'v', [1, 2, 3, 4, 5, 6, 10, 11, 12]);
		const [res, valid] = groupcomparison(args());
		expect(valid).toBe(true);
		const c = res.comparisons[2];
		expect(statisticNameOf(c)).toBe('F');
		expect(effectSizeNameOf(c)).toBe('eta squared (η²)');
		// F as the one-way ANOVA computes it: means 2, 5, 11; SSB = 3 (9 + 0 + 36) = 126 (grand
		// mean 6), SSW = 6, F = 63 / 1 = 63.
		expect(c.permStatistic).toBeCloseTo(63, 10);
		expect(c.etaSquared).toBeCloseTo(126 / 132, 12);
		// 9! / (3! 3! 3!) = 1680 labellings, every one tried; the observed split and its 3!
		// relabellings are the most extreme.
		expect(c.pExact).toBe(true);
		expect(c.nLabellings).toBe(1680);
		expect(c.pValue).toBeCloseTo(6 / 1680, 12);
		expect(c.postHoc).toHaveLength(3);
		for (const pr of c.postHoc) {
			// 3 vs 3: exact, the smallest possible p 0.1 before adjustment.
			expect(pr.pValue).toBeCloseTo(0.1, 12);
			expect(pr.pMethod).toBe('permutation-exact');
			expect(pr.pAdjusted).toBeGreaterThanOrEqual(pr.pValue);
		}
		expect(c.postHocLabel).toBe(
			'Pairwise permutation tests, difference in means (Holm adjusted p-values)'
		);
	});

	it('the no-group mode compares the y columns the same way', () => {
		col(2, 'x', [1, 2, 3]);
		col(3, 'y', [4, 5, 6]);
		const [res, valid] = groupcomparison(args({ xIN: -1, yIN: [2, 3] }));
		expect(valid).toBe(true);
		expect(res.comparisons.multiY.test).toBe(PERMUTATION_TEST);
		expect(res.comparisons.multiY.pValue).toBeCloseTo(0.1, 12);
	});
});
