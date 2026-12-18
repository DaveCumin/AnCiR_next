// Mount test for what the Compare groups panel SAYS (review 2026-11-30, items 4 and 9): the
// statistic and effect size are named, a rank test's group sizes are n1 / n2 (never df1 / df2),
// the p method is stated, post-hoc rows name q and both p-values, the paired design is offered
// and hinted at, and Download CSV carries the post-hoc pairs.
/* global $state */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/svelte';
import { flushSync, tick } from 'svelte';

const mockColumns = {};
// The real core (the stored-value buttons read it); only column lookup is mocked.
vi.mock('$lib/core/Column.svelte', async () => {
	const actual = await vi.importActual('$lib/core/Column.svelte').catch(() => ({}));
	return { ...actual, getColumnById: (id) => mockColumns[id], default: actual.default };
});
const saved = vi.hoisted(() => ({ calls: [] }));
vi.mock('$lib/components/plotbits/helpers/save.svelte.js', () => ({
	showNodeResultTable: vi.fn(),
	saveStaticDataAsCSV: (...a) => saved.calls.push(a)
}));

const GroupComparison = (await import('./GroupComparison.svelte')).default;

function mkCol(id, name, data, type = 'number') {
	mockColumns[id] = { id, name, type, getData: () => data, getDataHash: JSON.stringify(data) };
	return id;
}
// A fresh id per process, as the app gives each node: the compute memo is keyed on the node
// id, so with id 1 everywhere a test that ran after another on the same data (possible under
// --sequence.shuffle) was told nothing had changed and never computed (test review 2026-12-18).
let nextProcessId = 1;
function mkProcess(over = {}) {
	// Reactive, as the app's table process is: the panel shows its results once p.args.valid.
	const p = $state({
		id: nextProcessId++,
		name: 'GroupComparison',
		warnings: [],
		args: {
			xIN: -1,
			yIN: [],
			method: 'auto',
			design: 'independent',
			pairedMethod: 'pairedt',
			alpha: 0.05,
			postHocEnabled: true,
			out: {},
			valid: false,
			...over
		}
	});
	return p;
}
async function settle() {
	for (let i = 0; i < 4; i++) {
		flushSync();
		await tick();
		await new Promise((r) => setTimeout(r, 5));
	}
}
const text = (c) => c.textContent.replace(/\s+/g, ' ');

beforeEach(() => {
	Object.keys(mockColumns).forEach((k) => delete mockColumns[k]);
	saved.calls.length = 0;
});
afterEach(() => cleanup());

const BEFORE = [60.9, 45.4, null, 55.1, 48.2, 51.7, 39.9, 62.3, 44.0, 57.5, 50.1, null];
const AFTER = [64.8, 47.0, 58.9, 55.2, null, 58.3, 45.1, 66.0, 49.9, 60.2, 57.7, 52.0];

describe('two matched columns', () => {
	it('independent design: the hint to choose Paired, and a named effect size', async () => {
		mkCol(1, 'before', BEFORE);
		mkCol(2, 'after', AFTER);
		const { container, getByTestId } = render(GroupComparison, {
			props: { p: mkProcess({ yIN: [1, 2] }), hideInputs: true }
		});
		await settle();
		expect(getByTestId('paired-hint').textContent).toBe(
			'These two columns have the same number of rows. If each row is the same subject measured twice, choose Paired.'
		);
		const t = text(container);
		expect(t).toMatch(/Cohen's d \(pooled SD\) = -?\d/);
		expect(t).toMatch(/Welch t-test \(unequal variances\), two-sided/);
		expect(t).not.toMatch(/Effect size: /); // never an unnamed effect size
		const designs = [...container.querySelectorAll('option')].map((o) => o.textContent.trim());
		expect(designs).toContain('Paired (matched rows)');
	});

	it('paired t-test: t(df), p, the mean difference with its CI at the node level, d_z and n pairs', async () => {
		mkCol(1, 'before', BEFORE);
		mkCol(2, 'after', AFTER);
		const { container, queryByTestId } = render(GroupComparison, {
			props: { p: mkProcess({ yIN: [1, 2], design: 'paired', alpha: 0.01 }), hideInputs: true }
		});
		await settle();
		const t = text(container);
		// R: t.test(b, a, paired = TRUE, conf.level = 0.99): t = -5.1110, df = 8,
		//    p-value = 0.0009173, 99 percent CI -6.86527021296 to -1.42361867593; d_z = -1.70367596304
		expect(t).toMatch(/Paired t-test: t\( ?8 ?\) = -5\.1110/);
		expect(t).toMatch(/p = 0\.0009173/);
		expect(t).toMatch(
			/Mean difference \(before - after\) = -4\.1444 \(99% CI -6\.8653 to -1\.4236\)/
		);
		expect(t).toMatch(/Cohen's d_z \(mean difference \/ SD of the differences\) = -1\.7037/);
		expect(t).toMatch(/n = 9 complete pairs \(3 rows left out for a missing value\)/);
		expect(t).toMatch(/Complete pairs: 9/);
		expect(queryByTestId('paired-hint')).toBeNull();
	});

	it('Wilcoxon signed-rank: V, exact or approximate stated, zeros and ties stated, r named', async () => {
		mkCol(1, 'before', [10, 12, 9, 14, 11, 13, 10, 15, 12, 11, 9, 16]);
		mkCol(2, 'after', [8, 12, 10, 11, 9, 13, 7, 12, 13, 9, 9, 12]);
		const { container } = render(GroupComparison, {
			props: {
				p: mkProcess({ yIN: [1, 2], design: 'paired', pairedMethod: 'wilcoxon' }),
				hideInputs: true
			}
		});
		await settle();
		const t = text(container);
		// R: wilcox.test(x, y, paired = TRUE): V = 42, p-value = 0.02327
		expect(t).toMatch(/Wilcoxon signed-rank: V = 42/);
		expect(t).toMatch(/p = 0\.02327/);
		expect(t).toMatch(
			/normal approximation with continuity correction; 3 zero differences dropped, tied \|differences\| given their average rank/
		);
		expect(t).toMatch(/matched-pairs rank-biserial r = 0\.8667/);
	});

	it('switching the design to Paired recomputes as the paired test (the select itself: e2e)', async () => {
		mkCol(1, 'before', BEFORE);
		mkCol(2, 'after', AFTER);
		const p = mkProcess({ yIN: [1, 2] });
		const { container, queryByTestId } = render(GroupComparison, {
			props: { p, hideInputs: true }
		});
		// Wait for each result rather than a fixed number of ticks: run first in the file (as
		// --sequence.shuffle can), the first compute took longer than settle() allows (test
		// review 2026-12-18).
		await vi.waitFor(() => expect(text(container)).toMatch(/Welch t-test: t\(/), {
			timeout: 10_000,
			interval: 20
		});
		p.args.design = 'paired';
		await vi.waitFor(() => expect(text(container)).toMatch(/Paired t-test: t\(/), {
			timeout: 10_000,
			interval: 20
		});
		expect(queryByTestId('paired-hint')).toBeNull();
		// The paired design offers its own two methods, and no post-hoc switch.
		const options = [...container.querySelectorAll('option')].map((o) => o.textContent.trim());
		expect(options).toEqual(expect.arrayContaining(['Paired t-test', 'Wilcoxon signed-rank']));
		expect(options).not.toContain('Mann-Whitney U (exactly 2 groups)');
		expect(text(container)).not.toMatch(/Post-hoc/);
	});
});

describe('independent groups', () => {
	const G = [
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
	];
	const V = [
		5.1, 6.2, 4.3, 7.4, 5.5, 6.6, 4.7, 5.8, 6.9, 7.1, 8.2, 6.3, 9.4, 7.5, 8.6, 6.7, 7.8, 8.9, 9.9
	];

	it('Mann-Whitney: n1 and n2, no df, and the p method in words', async () => {
		mkCol(1, 'grp', G, 'category');
		mkCol(2, 'val', V);
		const { container } = render(GroupComparison, {
			props: { p: mkProcess({ xIN: 1, yIN: [2], method: 'mannwhitney' }), hideInputs: true }
		});
		await settle();
		const t = text(container);
		expect(t).toMatch(/n1: 9/);
		expect(t).toMatch(/n2: 10/);
		expect(t).not.toMatch(/df1|df2|df:/);
		expect(t).toMatch(/Statistic \(U\):/);
		// 9 v 10 without ties: the exact p, and the method line states the rule.
		expect(t).toContain(
			'exact p (both groups have fewer than 50 values and there are no ties); U is the smaller of U1 and U2'
		);
		expect(t).toMatch(/Effect size, r = \|z\| \/ √N/);
	});

	it('Tukey-Kramer rows: the difference with its simultaneous CI, q, unadjusted and adjusted p', async () => {
		mkCol(1, 'grp', ['a', 'a', 'a', 'a', 'b', 'b', 'b', 'b', 'c', 'c', 'c', 'c'], 'category');
		mkCol(2, 'val', [1, 2, 3, 4, 3, 4, 5, 6, 6, 7, 8, 9.5]);
		const { container } = render(GroupComparison, {
			props: { p: mkProcess({ xIN: 1, yIN: [2], method: 'anova' }), hideInputs: true }
		});
		await settle();
		const t = text(container);
		expect(t).toMatch(
			/a vs b: difference \(a - b\) = -2\.0000 \(95% simultaneous CI -?\d+\.\d+ to -?\d+\.\d+\), q = \d+\.\d+, unadjusted p = [\d.e-]+, Tukey-adjusted p = [\d.e-]+, significant = (Yes|No)/
		);
		expect(t).not.toMatch(/stat = /);
		expect(t).toMatch(/Effect size, eta squared \(η²\) =/);
		expect(t).toMatch(/df1 \(between groups\): 2/);
		expect(t).toMatch(/df2 \(within groups\): 9/);

		// Download CSV: the omnibus row, then the post-hoc pairs and the group summary.
		const download = [...container.querySelectorAll('button')].find(
			(b) => b.textContent.trim() === 'Download CSV'
		);
		await fireEvent.click(download);
		const [name, headers, rows] = saved.calls.at(-1);
		expect(name).toBe('group_comparison_stats');
		expect(headers).toContain('effect_size_name');
		expect(headers).not.toContain('difference_or_stat');
		const flat = rows.map((r) => r.join('|'));
		const at = (title) => flat.indexOf(title);
		expect(at('Post-hoc comparisons')).toBeGreaterThan(0);
		expect(at('Group summary')).toBeGreaterThan(at('Post-hoc comparisons'));
		const postHeader = rows[at('Post-hoc comparisons') + 1];
		expect(postHeader).toEqual(
			expect.arrayContaining([
				'statistic_name',
				'p_unadjusted',
				'p_adjusted',
				'adjustment',
				'ci_low',
				'ci_high'
			])
		);
		const pairs = rows.slice(at('Post-hoc comparisons') + 2, at('Group summary') - 1);
		expect(pairs).toHaveLength(3);
		expect(pairs[0][postHeader.indexOf('statistic_name')]).toBe('q');
		expect(pairs[0][postHeader.indexOf('difference')]).toBe(-2);
		expect(pairs[0][postHeader.indexOf('adjustment')]).toMatch(/Tukey-Kramer/);
	});
});

// Exemplar study 56 (2026-12-03): y columns used as groups often share a name (every Cosinor
// acrophase output). The panel must show the right H and tell the groups apart; the post-hoc
// rows were keyed by the pair of names, which repeat.
describe('groups that share a name', () => {
	it('Kruskal-Wallis on three columns all called "phase": correct H, distinct labels', async () => {
		mkCol(1, 'phase', [0, 1, 2]);
		mkCol(2, 'phase', [3, 4, 5]);
		mkCol(3, 'phase', [6, 7, 8]);
		const p = mkProcess({ yIN: [1, 2, 3], method: 'kruskal' });
		const { container } = render(GroupComparison, { props: { p, hideInputs: true } });
		await settle();
		const t = text(container);
		// scipy.stats.kruskal([0,1,2],[3,4,5],[6,7,8]): H = 7.2, p = 0.0273237224
		expect(t).toContain('Statistic (H): 7.200');
		expect(t).toContain('phase (2) vs phase (3)');
		expect(t).toContain('phase vs phase (2)');
	});
});
