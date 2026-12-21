import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockColumns = {};
vi.mock('$lib/core/core.svelte', () => ({ core: { rawData: { set: vi.fn() } } }));
vi.mock('$lib/core/Column.svelte', () => ({ getColumnById: (id) => mockColumns[id] }));
vi.mock('$lib/components/inputs/NumberWithUnits.svelte', () => ({ default: {} }));
vi.mock('$lib/components/inputs/AttributeSelect.svelte', () => ({ default: {} }));

import { correlation } from './Correlation.svelte';

const OUT = { var_i: -1, var_j: -1, r: -1, pvalue: -1, n: -1 };
const args = (over) => ({
	yIN: [1, 2, 3],
	method: 'pearson',
	alpha: 0.05,
	out: { ...OUT },
	...over
});

beforeEach(() => {
	Object.keys(mockColumns).forEach((k) => delete mockColumns[k]);
	// a, b=2a (r=+1), c=-a (r=-1)
	mockColumns[1] = { name: 'a', getData: () => [1, 2, 3, 4, 5] };
	mockColumns[2] = { name: 'b', getData: () => [2, 4, 6, 8, 10] };
	mockColumns[3] = { name: 'c', getData: () => [5, 4, 3, 2, 1] };
});

describe('correlation', () => {
	it('is invalid with fewer than 2 wired columns', () => {
		const [, valid] = correlation(args({ yIN: [1] }));
		expect(valid).toBe(false);
	});

	it('emits one row per unique pair, with the columns names', () => {
		const [res, valid] = correlation(args());
		expect(valid).toBe(true);
		expect(res.rows).toHaveLength(3); // (a,b) (a,c) (b,c)
		expect(res.rows.map((row) => `${row.var_i}-${row.var_j}`)).toEqual(['a-b', 'a-c', 'b-c']);
	});

	it('computes the coefficients', () => {
		const [res] = correlation(args());
		const get = (i, j) => res.rows.find((row) => row.var_i === i && row.var_j === j);
		expect(get('a', 'b').r).toBeCloseTo(1, 9);
		expect(get('a', 'c').r).toBeCloseTo(-1, 9);
	});

	it('auto method picks Pearson when all columns are ~normal', () => {
		// 12 roughly-normal values per column so Jarque-Bera is evaluable (n≥8).
		const norm = [-1.2, -0.6, -0.3, -0.1, 0, 0.1, 0.2, 0.35, 0.5, 0.7, 1.0, 1.4];
		mockColumns[1] = { name: 'a', getData: () => norm };
		mockColumns[2] = { name: 'b', getData: () => norm.map((v) => v + 0.01) };
		const [res] = correlation(args({ yIN: [1, 2], method: 'auto' }));
		expect(res.methodUsed).toBe('pearson');
		// Legacy Auto says what it picked and asks for an explicit choice.
		expect(res.warnings[0]).toBe(
			'This session used Auto, which picked Pearson from a normality check. Auto is no longer offered: choose Spearman or Pearson to make the choice explicit.'
		);
	});

	it('a saved node with no method stored still means the legacy Auto', () => {
		const norm = [-1.2, -0.6, -0.3, -0.1, 0, 0.1, 0.2, 0.35, 0.5, 0.7, 1.0, 1.4];
		mockColumns[1] = { name: 'a', getData: () => norm };
		mockColumns[2] = { name: 'b', getData: () => norm.map((v, i) => v + (i % 3)) };
		const saved = { yIN: [1, 2], alpha: 0.05, out: { ...OUT } };
		const [res] = correlation(saved);
		expect(saved.method).toBe('auto');
		const [asAuto] = correlation(args({ yIN: [1, 2], method: 'auto' }));
		expect(res.methodUsed).toBe(asAuto.methodUsed);
		expect(res.rows).toEqual(asAuto.rows);
		expect(res.warnings.join(' ')).toMatch(/This session used Auto/);
	});

	it('an explicit Spearman or Pearson runs no normality check and gives no Auto notice', () => {
		const skew = [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1000];
		mockColumns[1] = { name: 'a', getData: () => skew };
		mockColumns[2] = { name: 'b', getData: () => skew.map((v, i) => v + i) };
		for (const method of ['spearman', 'pearson']) {
			const [res] = correlation(args({ yIN: [1, 2], method }));
			expect(res.methodUsed).toBe(method);
			expect(res.warnings.join(' ')).not.toMatch(/Auto|normal|Jarque/i);
		}
	});

	it('auto method switches to Spearman when a column is clearly non-normal', () => {
		// A heavily skewed column (one huge outlier) fails Jarque-Bera.
		const skew = [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1000];
		mockColumns[1] = { name: 'a', getData: () => skew };
		mockColumns[2] = { name: 'b', getData: () => skew.map((v, i) => v + i) };
		const [res] = correlation(args({ yIN: [1, 2], method: 'auto' }));
		expect(res.methodUsed).toBe('spearman');
		expect(res.warnings[0]).toBe(
			'This session used Auto, which picked Spearman from a normality check (a, b are not normal by Jarque-Bera). Auto is no longer offered: choose Spearman or Pearson to make the choice explicit.'
		);
	});

	it('warns on a small sample', () => {
		mockColumns[1] = { name: 'a', getData: () => [1, 2, 3] };
		mockColumns[2] = { name: 'b', getData: () => [2, 4, 5] };
		const [res, valid] = correlation(args({ yIN: [1, 2] }));
		expect(valid).toBe(true);
		expect(res.warnings.join(' ')).toMatch(/small|n *=|few/i);
	});

	it('a column of all-nulls yields NaN r for its pairs, not a thrown error', () => {
		mockColumns[3] = { name: 'c', getData: () => [null, null, null, null, null] };
		const [res, valid] = correlation(args());
		expect(valid).toBe(true);
		const ac = res.rows.find((row) => row.var_i === 'a' && row.var_j === 'c');
		expect(ac.r).toBeNaN();
	});

	// STAT-12: with k pairs, flagging on raw p inflates the family-wise error. `padj` is the
	// Holm (1979) step-down adjustment across the pairs (statsmodels multipletests 'holm' on
	// scipy pearsonr p: 0.028324957907738663, 0.5807700868602763, 0.47053119235821794 gives
	// 0.08497487, 0.94106238, 0.94106238), and `significant` reads the adjusted value.
	it('flags significance on Holm-adjusted p, not raw p', () => {
		mockColumns[1] = { name: 'a', getData: () => [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] };
		mockColumns[2] = { name: 'b', getData: () => [5, -2, 5, 7, 1, 1, 13, 10, 15, 8, 5, 16] };
		mockColumns[3] = { name: 'c', getData: () => [5, 3, 8, 1, 9, 2, 7, 4, 6, 10, 3, 6] };
		const [res] = correlation(args());
		const get = (i, j) => res.rows.find((row) => row.var_i === i && row.var_j === j);
		expect(get('a', 'b').pvalue).toBeCloseTo(0.028324957907738663, 9);
		expect(get('a', 'b').padj).toBeCloseTo(0.08497487373, 8);
		expect(get('a', 'c').padj).toBeCloseTo(0.94106238471, 8);
		expect(get('b', 'c').padj).toBeCloseTo(0.94106238471, 8);
		expect(get('a', 'b').significant).toBe(0);
		// The adjusted p is written to its own output port alongside the raw one.
		mockColumns[9] = { name: 'padj_out' };
		correlation(args({ out: { ...OUT, padj: 9 } }));
		expect(mockColumns[9].data).toBe(9);
	});
});
