// @ts-nocheck
// Decision 2026-12-21 ("Drop pre-test and default to Spearman"): a NEW Correlation node is
// Spearman and offers only Spearman and Pearson. The old default, Auto (Pearson unless a column
// failed a Jarque-Bera check, then Spearman), is retired: choosing the method from a pre-test on
// the same data is poor practice. A SAVED session must not change its numbers, so a node saved
// with `auto`, or saved before the method was stored, still computes the legacy way, shows the
// retired value as selected, and says what Auto picked until the user chooses a method.
/* global $state */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import { flushSync } from 'svelte';
import { core, pushObj } from '$lib/core/core.svelte.js';
import { Column } from '$lib/core/Column.svelte';
import { buildTableProcessDefaults } from '$lib/core/tpDefaults.js';
import { fillDefaults } from '$lib/tableProcesses/tpArgHelpers.js';
import Correlation, { correlation, definition } from './Correlation.svelte';

const entry = { defaults: definition.defaults, definition };
const OUT = { var_i: -1, var_j: -1, r: -1, pvalue: -1, n: -1 };

function column(name, values) {
	const c = new Column({ type: 'number' });
	c.name = name;
	core.rawData.set(c.id, values);
	c.data = c.id;
	pushObj(c);
	return c.id;
}

// Roughly normal columns: legacy Auto picks Pearson here, so a silent move to the new default
// (Spearman) would change r. b is a monotonic but curved function of a plus a wobble.
const A = [-1.2, -0.6, -0.3, -0.1, 0, 0.1, 0.2, 0.35, 0.5, 0.7, 1.0, 1.4];
const B = [-1.0, -0.9, 0.1, -0.4, 0.3, -0.1, 0.5, 0.2, 0.9, 0.4, 0.8, 1.9];
const ids = () => [column('a', A), column('b', B)];

async function settle() {
	for (let i = 0; i < 5; i++) {
		await Promise.resolve();
		flushSync();
	}
}
async function mount(args) {
	const p = $state({ id: 1, args, warnings: [] });
	const view = render(Correlation, { props: { p } });
	await settle();
	return { p, view };
}
const notice = (container) =>
	[...container.querySelectorAll('.warn')].map((el) => el.textContent).join(' ');

beforeEach(() => {
	core.data = [];
	core.rawData = new Map();
	core.tableProcesses = [];
});
afterEach(() => cleanup());

describe('Correlation method: Spearman for a new node, legacy Auto kept for a saved one', () => {
	it('a new node is Spearman; a saved node without the field is read as Auto', () => {
		expect(buildTableProcessDefaults(entry).method).toBe('spearman');
		expect(buildTableProcessDefaults(entry, { method: 'pearson' }).method).toBe('spearman');
		const saved = { yIN: [] };
		fillDefaults(saved, definition.defaults);
		expect(saved.method).toBe('auto');
	});

	it('a new node offers Spearman then Pearson, runs Spearman and shows no Auto notice', async () => {
		const { p, view } = await mount({ ...buildTableProcessDefaults(entry), yIN: ids() });
		const select = view.container.querySelector('select');
		expect([...select.options].map((o) => o.value)).toEqual(['spearman', 'pearson']);
		expect(select.value).toBe('spearman');
		const [want] = correlation({ yIN: p.args.yIN, method: 'spearman', alpha: 0.05, out: OUT });
		expect(view.container.textContent).toContain('method: spearman');
		expect(want.methodUsed).toBe('spearman');
		expect(notice(view.container)).not.toMatch(/Auto|normal/i);
		expect(view.container.textContent).toContain(
			'Use Pearson when the relationship is a straight line and there are no outliers.'
		);
	});

	it('a saved Auto node keeps its numbers, shows Auto as retired, and says what it picked', async () => {
		const yIN = ids();
		const [pearson] = correlation({ yIN, method: 'pearson', alpha: 0.05, out: { ...OUT } });
		const [spearman] = correlation({ yIN, method: 'spearman', alpha: 0.05, out: { ...OUT } });
		expect(pearson.rows[0].r).not.toBeCloseTo(spearman.rows[0].r, 3);

		for (const saved of [
			{ yIN, method: 'auto', alpha: 0.05, out: { ...OUT } },
			{ yIN, alpha: 0.05, out: { ...OUT } } // saved before the method was stored
		]) {
			const [res] = correlation(structuredClone(saved));
			expect(res.methodUsed).toBe('pearson');
			expect(res.rows[0].r).toBe(pearson.rows[0].r);
			expect(res.rows[0].pvalue).toBe(pearson.rows[0].pvalue);

			const { p, view } = await mount(structuredClone(saved));
			const select = view.container.querySelector('select');
			const retired = [...select.options].find((o) => o.value === 'auto');
			expect(retired.disabled).toBe(true);
			expect(retired.textContent).toBe('Auto (retired)');
			expect(select.value).toBe('auto');
			expect(p.args.method).toBe('auto');
			expect(notice(view.container)).toContain(
				'This session used Auto, which picked Pearson from a normality check. Auto is no longer offered: choose Spearman or Pearson to make the choice explicit.'
			);
			expect(p.warnings.join(' ')).toMatch(/This session used Auto/);

			// Choosing a method clears the notice and retires the option for good.
			select.value = 'spearman';
			select.dispatchEvent(new Event('change', { bubbles: true }));
			await settle();
			expect(p.args.method).toBe('spearman');
			expect(notice(view.container)).not.toMatch(/Auto/);
			expect([...select.options].map((o) => o.value)).toEqual(['spearman', 'pearson']);
			expect(view.container.textContent).toContain('method: spearman');
			cleanup();
		}
	});
});
