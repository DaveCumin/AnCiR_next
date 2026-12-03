// Guard: every Compare groups test treats each GROUP as its own group, whatever it is called.
// Groups made from y columns take the columns' names, and those often repeat (every Cosinor
// acrophase output is "Acrophase"). Kruskal-Wallis keyed its rank sums by name, so two groups
// called "phase" pooled their ranks: [0,1,2] vs [3,4,5] gave H = 63, p = 2.1e-15, where scipy
// gives H = 3.857, p = 0.0495 (exemplar study 56, 2026-12-03). This runs every test mode, with
// and without post-hoc, with duplicate names and with unique names, and demands the same numbers.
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

import { groupcomparison, uniqueGroupNames } from './GroupComparison.svelte';

const col = (id, name, data) => (mockColumns[id] = { id, name, getData: () => data });

const DATA = [
	[0, 1, 2, 2.5, 1.2],
	[3, 4, 5, 3.6, 4.1],
	[1.5, 2.2, 6, 0.4, 2.9]
];

beforeEach(() => {
	Object.keys(mockColumns).forEach((k) => delete mockColumns[k]);
});

/** Run with the y columns named `names` (one per DATA row used). */
function run(names, over) {
	names.forEach((n, i) => col(i + 1, n, DATA[i]));
	const [res] = groupcomparison({
		xIN: -1,
		yIN: names.map((_, i) => i + 1),
		method: 'auto',
		alpha: 0.05,
		postHocEnabled: true,
		out: {},
		...over
	});
	return res.comparisons.multiY;
}

// Everything numeric a result reports (the statistic, p, effect sizes, post-hoc pairs).
const numbers = (comp) =>
	JSON.parse(
		JSON.stringify(comp, (k, v) =>
			k === 'groupA' || k === 'groupB' || k === 'name' || k === 'columnName' || k === 'warnings'
				? undefined
				: v
		)
	);

const MODES = [
	...['auto', 'ttest', 'anova', 'mannwhitney', 'kruskal'].flatMap((method) =>
		[2, 3].map((k) => ({ label: `${method}, ${k} groups`, k, over: { method } }))
	),
	...['anova', 'kruskal'].map((method) => ({
		label: `${method}, 3 groups, no post-hoc`,
		k: 3,
		over: { method, postHocEnabled: false }
	})),
	...['pairedt', 'wilcoxon'].map((pairedMethod) => ({
		label: `paired ${pairedMethod}`,
		k: 2,
		over: { design: 'paired', pairedMethod }
	}))
];

describe('every Compare groups test mode ignores duplicate group names', () => {
	for (const { label, k, over } of MODES) {
		it(label, () => {
			const unique = run(['a', 'b', 'c'].slice(0, k), over);
			const dup = run(Array(k).fill('phase'), over);
			expect(unique.valid).toBe(dup.valid);
			expect(numbers(dup)).toEqual(numbers(unique));
			// The groups and the post-hoc pairs can be told apart.
			const names = dup.groups.map((g) => g.name);
			expect(new Set(names).size).toBe(names.length);
			for (const p of dup.postHoc ?? []) expect(p.groupA).not.toBe(p.groupB);
		});
	}
});

describe('Kruskal-Wallis with two groups of the same name', () => {
	it('matches scipy.stats.kruskal([0,1,2],[3,4,5]): H = 3.857, p = 0.0495', () => {
		col(1, 'phase', [0, 1, 2]);
		col(2, 'phase', [3, 4, 5]);
		const [res] = groupcomparison({ xIN: -1, yIN: [1, 2], method: 'kruskal', out: {} });
		const kw = res.comparisons.multiY;
		expect(kw.h).toBeCloseTo(3.857142857142857, 10);
		expect(kw.pValue).toBeCloseTo(0.04953461343562649, 10);
		expect(kw.groups.map((g) => g.name)).toEqual(['phase', 'phase (2)']);
	});
});

describe('uniqueGroupNames', () => {
	it('suffixes the second and later copies with the app\'s "(n)"', () => {
		expect(uniqueGroupNames(['a', 'b', 'a', 'a', 'b'])).toEqual([
			'a',
			'b',
			'a (2)',
			'a (3)',
			'b (2)'
		]);
	});
});
