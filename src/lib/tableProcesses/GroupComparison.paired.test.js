// The Compare groups node's paired design, and what every result says about itself
// (review 2026-11-30, items 4 and 9). Reference values are from R; the call is beside each.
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
	PAIRED_HINT
} from './GroupComparison.svelte';
import { core } from '$lib/core/core.svelte';

const col = (id, name, data) => (mockColumns[id] = { id, name, getData: () => data });
const written = (id) => core.rawData.set.mock.calls.filter((c) => c[0] === id).at(-1)?.[1];

// 12 subjects measured twice; two subjects have a missing value (one in each column).
const BEFORE = [60.9, 45.4, null, 55.1, 48.2, 51.7, 39.9, 62.3, 44.0, 57.5, 50.1, null];
const AFTER = [64.8, 47.0, 58.9, 55.2, null, 58.3, 45.1, 66.0, 49.9, 60.2, 57.7, 52.0];

beforeEach(() => {
	Object.keys(mockColumns).forEach((k) => delete mockColumns[k]);
	core.rawData.set.mockClear();
	col(1, 'before', BEFORE);
	col(2, 'after', AFTER);
	for (const id of [11, 12, 13]) mockColumns[id] = { type: 'number', data: -1 };
});
const args = (over = {}) => ({
	xIN: -1,
	yIN: [1, 2],
	method: 'auto',
	alpha: 0.05,
	postHocEnabled: true,
	out: { statistic: 11, pvalue: 12, effectSize: 13 },
	...over
});

describe('paired design: paired t-test', () => {
	it('matches R t.test(before, after, paired = TRUE) on the complete pairs', () => {
		// b <- c(60.9,45.4,NA,55.1,48.2,51.7,39.9,62.3,44.0,57.5,50.1,NA)
		// a <- c(64.8,47.0,58.9,55.2,NA,58.3,45.1,66.0,49.9,60.2,57.7,52.0)
		// t.test(b, a, paired = TRUE): t = -5.11102788912, df = 8, p-value = 0.000917279948170,
		//   mean difference -4.14444444444, 95% CI -6.01434346170 to -2.27454542719
		const [res, valid] = groupcomparison(args({ design: 'paired' }));
		expect(valid).toBe(true);
		const r = res.comparisons.multiY;
		expect(r.test).toBe('Paired t-test');
		expect(r.columnName).toBe('before - after');
		expect(r.nPairs).toBe(9);
		expect(r.nDropped).toBe(3);
		expect(r.df).toBe(8);
		expect(r.t).toBeCloseTo(-5.11102788912, 10);
		expect(r.pValue).toBeCloseTo(0.00091727994817, 13);
		expect(r.difference).toBeCloseTo(-4.14444444444, 10);
		expect(r.ciLow).toBeCloseTo(-6.0143434617, 9);
		expect(r.ciHigh).toBeCloseTo(-2.27454542719, 9);
		// The group lines show the two columns as they entered the test: 9 values each.
		expect(r.groups.map((g) => [g.name, g.n])).toEqual([
			['before', 9],
			['after', 9]
		]);
		// Ports: t, p, d_z (one value for the node).
		expect(written(11)).toEqual([r.t]);
		expect(written(12)).toEqual([r.pValue]);
		expect(written(13)).toEqual([r.dz]);
		expect(effectSizeNameOf(r)).toMatch(/^Cohen's d_z/);
		expect(statisticNameOf(r)).toBe('t');
		expect(methodLineOf(r)).toBe('Paired t-test, two-sided, on the row differences');
	});

	it('the independent test on the same columns is a different (wrong) answer, and the node hints at it', () => {
		const [res] = groupcomparison(args());
		const r = res.comparisons.multiY;
		expect(r.test).toBe('Welch t-test');
		// t.test(b, a): t = -1.41333274131, p-value = 0.174268476089: the pairing is ignored.
		expect(r.pValue).toBeGreaterThan(0.1);
		expect(res.hint).toBe(PAIRED_HINT);
		expect(res.hint).toBe(
			'These two columns have the same number of rows. If each row is the same subject measured twice, choose Paired.'
		);
		// A hint, not a warning: it never reaches the node's warning badge.
		expect(res.warnings.join(' ')).not.toMatch(/Paired/);
	});

	it('no hint for columns of different lengths, three columns, or a group column', () => {
		col(3, 'short', [1, 2, 3, 4, 5]);
		expect(groupcomparison(args({ yIN: [1, 3] }))[0].hint).toBeUndefined();
		col(
			4,
			'third',
			AFTER.map((v) => (v == null ? v : v + 1))
		);
		expect(groupcomparison(args({ yIN: [1, 2, 4] }))[0].hint).toBeUndefined();
		col(
			5,
			'grp',
			BEFORE.map((_, i) => (i % 2 ? 'x' : 'y'))
		);
		expect(groupcomparison(args({ xIN: 5 }))[0].hint).toBeUndefined();
		expect(groupcomparison(args({ design: 'paired' }))[0].hint).toBeUndefined();
	});

	it("the method is the user's: non-normal differences do not switch the paired t-test", () => {
		col(1, 'before', [1, 2, 3, 4, 5, 6, 7, 8, 9, 100]);
		col(2, 'after', [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
		const r = groupcomparison(args({ design: 'paired', pairedMethod: 'pairedt' }))[0].comparisons
			.multiY;
		expect(r.test).toBe('Paired t-test');
	});

	it('needs exactly two value columns, and says so', () => {
		col(3, 'third', AFTER);
		for (const yIN of [[1], [1, 2, 3], []]) {
			const [res, valid] = groupcomparison(args({ design: 'paired', yIN }));
			expect(valid).toBe(false);
			expect(res.comparisons.multiY.reason).toBe(
				`The paired design needs exactly 2 value columns, one row per subject (found ${yIN.length}).`
			);
			expect(written(11)).toEqual([NaN]);
		}
	});

	it('warns when the columns have different numbers of rows, and that a group column is unused', () => {
		col(3, 'longer', [...AFTER, 50, 51]);
		const [a] = groupcomparison(args({ design: 'paired', yIN: [1, 3] }));
		expect(a.warnings.join(' ')).toMatch(/different numbers of rows \(12 and 14\)/);
		col(
			5,
			'grp',
			BEFORE.map((_, i) => (i % 2 ? 'x' : 'y'))
		);
		const [b] = groupcomparison(args({ design: 'paired', xIN: 5 }));
		expect(b.warnings).toContain('The paired design does not use the group column.');
		expect(b.comparisons.multiY.test).toBe('Paired t-test');
	});
});

describe('paired design: Wilcoxon signed-rank', () => {
	it('matches R wilcox.test(before, after, paired = TRUE): exact p, V, rank-biserial r', () => {
		// wilcox.test(b, a, paired = TRUE): V = 0, p-value = 0.00390625 (exact; 2 / 2^9)
		const [res, valid] = groupcomparison(args({ design: 'paired', pairedMethod: 'wilcoxon' }));
		expect(valid).toBe(true);
		const r = res.comparisons.multiY;
		expect(r.test).toBe('Wilcoxon signed-rank');
		expect(r.v).toBe(0);
		expect(r.pValue).toBe(0.00390625);
		expect(r.pMethod).toBe('exact');
		expect(r.rankBiserial).toBe(-1);
		expect(written(11)).toEqual([0]);
		expect(written(12)).toEqual([0.00390625]);
		expect(written(13)).toEqual([-1]);
		expect(effectSizeNameOf(r)).toBe('matched-pairs rank-biserial r');
		expect(statisticNameOf(r)).toBe('V');
		expect(methodLineOf(r)).toBe(
			'Wilcoxon signed-rank, two-sided, exact p; no zero differences, no ties'
		);
	});

	it('says when zeros were dropped, ties averaged and the normal approximation used', () => {
		col(1, 'before', [10, 12, 9, 14, 11, 13, 10, 15, 12, 11, 9, 16]);
		col(2, 'after', [8, 12, 10, 11, 9, 13, 7, 12, 13, 9, 9, 12]);
		// wilcox.test(x, y, paired = TRUE): V = 42, p-value = 0.0232738329836
		const r = groupcomparison(args({ design: 'paired', pairedMethod: 'wilcoxon' }))[0].comparisons
			.multiY;
		expect(r.v).toBe(42);
		expect(r.pValue).toBeCloseTo(0.0232738329836, 11);
		expect(methodLineOf(r)).toBe(
			'Wilcoxon signed-rank, two-sided, normal approximation with continuity correction; 3 zero differences dropped, tied |differences| given their average rank'
		);
	});
});

describe('every result names its statistic, effect size and method (review item 9)', () => {
	const two = () => {
		col(6, 'grp', [
			'a',
			'a',
			'a',
			'a',
			'a',
			'a',
			'a',
			'a',
			'a',
			'b',
			'b',
			'b',
			'b',
			'b',
			'b',
			'b',
			'b',
			'b',
			'b'
		]);
		col(
			7,
			'val',
			[
				5.1, 6.2, 4.3, 7.4, 5.5, 6.6, 4.7, 5.8, 6.9, 7.1, 8.2, 6.3, 9.4, 7.5, 8.6, 6.7, 7.8, 8.9,
				9.9
			]
		);
	};
	const run = (method) => groupcomparison(args({ xIN: 6, yIN: [7], method }))[0].comparisons[7];

	it("Welch t-test: Cohen's d on the pooled SD", () => {
		two();
		const r = run('ttest');
		expect(effectSizeNameOf(r)).toBe("Cohen's d (pooled SD)");
		expect(statisticNameOf(r)).toBe('t');
		expect(methodLineOf(r)).toBe('Welch t-test (unequal variances), two-sided');
	});

	it('Mann-Whitney: says exact or normal approximation, and that U is the smaller U', () => {
		two();
		// 9 v 10 without ties: exact, as R wilcox.test(a, b) (W = 6, p-value = 0.0006495).
		const untied = run('mannwhitney');
		expect(untied.pMethod).toBe('exact');
		expect(untied.pValue).toBeCloseTo(0.0006495052934681417, 14);
		expect(methodLineOf(untied)).toBe(
			'Mann-Whitney U, two-sided, exact p (both groups have fewer than 50 values and there are no ties); U is the smaller of U1 and U2'
		);
		expect(effectSizeNameOf(untied)).toBe('r = |z| / √N');
		// One tied value (6.2 in both groups) sends it to the normal approximation.
		mockColumns[7].getData = () => [
			5.1, 6.2, 4.3, 7.4, 5.5, 6.6, 4.7, 5.8, 6.9, 7.1, 8.2, 6.2, 9.4, 7.5, 8.6, 6.7, 7.8, 8.9, 9.9
		];
		const tied = run('mannwhitney');
		expect(tied.pMethod).toBe('asymptotic');
		expect(methodLineOf(tied)).toBe(
			'Mann-Whitney U, two-sided, normal approximation with continuity correction, corrected for ties (the exact p needs both groups under 50 values and no ties); U is the smaller of U1 and U2'
		);
		col(6, 'grp', ['a', 'a', 'a', 'a', 'a', 'b', 'b', 'b', 'b', 'b', 'b']);
		col(7, 'val', [1.1, 2.3, 3.2, 4.8, 5.0, 6.1, 7.2, 8.3, 9.4, 10.5, 11.6]);
		const small = run('mannwhitney'); // 5 v 6, no ties: exact
		expect(small.pMethod).toBe('exact');
		expect(methodLineOf(small)).toBe(
			'Mann-Whitney U, two-sided, exact p (both groups have fewer than 50 values and there are no ties); U is the smaller of U1 and U2'
		);
	});

	it('ANOVA and Kruskal-Wallis', () => {
		col(6, 'grp', ['a', 'a', 'a', 'a', 'b', 'b', 'b', 'b', 'c', 'c', 'c', 'c']);
		col(7, 'val', [1, 2, 3, 4, 3, 4, 5, 6, 6, 7, 8, 9.5]);
		expect(effectSizeNameOf(run('anova'))).toBe('eta squared (η²)');
		expect(statisticNameOf(run('anova'))).toBe('F');
		expect(effectSizeNameOf(run('kruskal'))).toBe('epsilon squared (ε²)');
		expect(statisticNameOf(run('kruskal'))).toBe('H');
	});
});
