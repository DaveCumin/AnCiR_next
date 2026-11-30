// @ts-nocheck
// The bracket-label setting (David, 2026-11-30): p-value (the default, and what every session
// saved before the setting existed shows) or stars with a key. This pins that it is saved,
// that an old session reads as the p-value, that both surfaces offer the same list, and that
// the mounted plot draws the stars and their key and gives the key its own room.
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import { flushSync, tick } from 'svelte';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { core, appConsts, appState, pushObj } from '$lib/core/core.svelte.js';
import { Plot } from '$lib/core/Plot.svelte';
import { Column } from '$lib/core/Column.svelte';
import { loadPlots } from '$test/plotRegistry.js';
import { getSharedSchema } from '$lib/plots/sharedControls.js';
import { plotProps } from '$lib/utils/aiEdit.js';
import { Boxplotclass } from './Boxplot.svelte';
import { SIG_LABEL_MODES, SIG_LABEL_MODE_VALUES, SIG_LABEL_MODE_LABELS } from './sigLabels.js';

beforeAll(async () => {
	appConsts.plotMap = await loadPlots();
});
beforeEach(() => {
	core.data = [];
	core.plots = [];
	core.rawData = new Map();
	core.tableProcesses = [];
});
afterEach(() => cleanup());

describe('saved and loaded', () => {
	it('a new plot shows the p-value, and saves the setting', () => {
		const b = new Boxplotclass(null, null);
		expect(b.sigLabelMode).toBe('pvalue');
		expect(b.toJSON().sigLabelMode).toBe('pvalue');
	});

	it('a session saved before the setting existed shows the p-value', () => {
		const old = new Boxplotclass(null, null).toJSON();
		delete old.sigLabelMode;
		expect(Boxplotclass.fromJSON(null, old).sigLabelMode).toBe('pvalue');
		expect(Boxplotclass.fromJSON(null, { ...old, sigLabelMode: 'nonsense' }).sigLabelMode).toBe(
			'pvalue'
		);
	});

	it('stars round-trip', () => {
		const b = new Boxplotclass(null, null);
		b.sigLabelMode = 'stars';
		expect(Boxplotclass.fromJSON(null, b.toJSON()).sigLabelMode).toBe('stars');
	});

	it('no shipped session sets it yet, so every shipped figure keeps its p-values', () => {
		const root = join(process.cwd(), 'static', 'sessions');
		for (const dir of ['demos', 'classroom']) {
			for (const f of readdirSync(join(root, dir)).filter((n) => n.endsWith('.json'))) {
				const text = readFileSync(join(root, dir, f), 'utf8');
				for (const m of text.matchAll(/"sigLabelMode":\s*"([^"]*)"/g)) {
					expect(m[1], f).toBe('pvalue');
				}
			}
		}
	});
});

describe('every surface offers the same list', () => {
	const boxplot = () => new Plot({ type: 'boxplot', name: 'b', plot: { data: [] } });

	it('the multi-select panel (descriptor) and the AI editor', () => {
		const field = getSharedSchema(boxplot()).find((f) => f.path === 'plot.sigLabelMode');
		expect(field).toMatchObject({
			label: 'Bracket labels',
			input: 'select',
			options: [...SIG_LABEL_MODE_VALUES],
			optionLabels: [...SIG_LABEL_MODE_LABELS]
		});
		const prop = plotProps(boxplot()).find((p) => p.path === 'plot.sigLabelMode');
		expect(prop).toMatchObject({ options: [...SIG_LABEL_MODE_VALUES], value: 'pvalue' });
	});

	it("the Boxplot's own dropdown, once the bars are on", async () => {
		appState.currentControlTab = 'properties';
		const plot = boxplot();
		const Comp = appConsts.plotMap.get('boxplot').plot;
		const first = render(Comp, { props: { theData: plot.plot, which: 'controls' } });
		flushSync();
		await tick();
		expect(first.container.querySelector('[data-testid="sig-label-mode"]')).toBeNull();
		cleanup();
		plot.plot.showSigBars = true;
		const { container } = render(Comp, { props: { theData: plot.plot, which: 'controls' } });
		flushSync();
		await tick();
		const select = container.querySelector('[data-testid="sig-label-mode"]');
		expect([...select.options].map((o) => [o.value, o.textContent.trim()])).toEqual(
			SIG_LABEL_MODES.map((m) => [m.value, m.label])
		);
		expect(select.value).toBe('pvalue');
	});
});

describe('the mounted plot', () => {
	// Three groups: a and c far apart, b beside a.
	const G = [...Array(8).fill('a'), ...Array(8).fill('b'), ...Array(8).fill('c')];
	const V = [
		...[1.1, 1.9, 2.3, 2.8, 3.2, 3.7, 4.1, 4.6],
		...[1.4, 2.1, 2.6, 3.0, 3.5, 3.9, 4.4, 5.2],
		...[21.2, 22.4, 23.1, 23.9, 24.3, 25.5, 26.0, 27.7]
	];
	async function mount(edit) {
		const g = new Column({ type: 'category', name: 'grp', data: -1 });
		const v = new Column({ type: 'number', name: 'val', data: -1 });
		core.rawData.set(g.id, G);
		core.rawData.set(v.id, V);
		g.data = g.id;
		v.data = v.id;
		pushObj(g);
		pushObj(v);
		const plot = new Plot({ type: 'boxplot', name: 'b', width: 500, height: 300 });
		plot.plot.addData({ x: { refId: g.id }, y: { refId: v.id } });
		plot.plot.showSigBars = true;
		plot.plot.showNs = true;
		edit?.(plot.plot);
		core.plots.push(plot);
		const live = core.plots.at(-1);
		const Comp = appConsts.plotMap.get('boxplot').plot;
		const { container } = render(Comp, { props: { theData: live, which: 'plot' } });
		for (let i = 0; i < 4; i++) {
			flushSync();
			await tick();
		}
		const svg = container.querySelector('svg');
		return {
			inner: live.plot,
			labels: [...svg.querySelectorAll(':scope > text')].map((t) => t.textContent.trim()),
			key: [...svg.querySelectorAll('g.sig-key > text')]
		};
	}

	it('p-value (default): the adjusted p on each bracket, and no key', async () => {
		const { inner, labels, key } = await mount();
		expect(labels.length).toBe(3);
		for (const l of labels) expect(l).toMatch(/^p (= |< )/);
		expect(key).toEqual([]);
		expect(inner.sigKey.height).toBe(0);
		expect(inner.plotheight).toBe(300 - inner.padding.top - inner.padding.bottom);
	});

	it('stars: stars and "ns" on the brackets, the key under the plot in its own room', async () => {
		const { inner, labels, key } = await mount((p) => (p.sigLabelMode = 'stars'));
		expect([...labels].sort()).toEqual(['***', '***', 'ns']);
		expect(key.map((t) => t.textContent.trim())).toEqual([
			'* p < 0.05,  ** p < 0.01,  *** p < 0.001,  ns p ≥ 0.05'
		]);
		// The key's room comes off the plot area; the key sits below the x axis's own margin.
		expect(inner.sigKey.height).toBeGreaterThan(0);
		expect(inner.plotheight).toBe(
			300 - inner.padding.top - inner.padding.bottom - inner.sigKey.height
		);
		const y = Number(key[0].getAttribute('y'));
		expect(y).toBeLessThan(300);
		expect(y - inner.sigKey.fontPx).toBeGreaterThanOrEqual(
			inner.padding.top + inner.plotheight + inner.padding.bottom
		);
	});

	it('stars without "Show ns": no "ns" bracket, so no "ns" in the key', async () => {
		const { labels, key } = await mount((p) => {
			p.sigLabelMode = 'stars';
			p.showNs = false;
		});
		expect(labels).toEqual(['***', '***']);
		expect(key.map((t) => t.textContent.trim())).toEqual([
			'* p < 0.05,  ** p < 0.01,  *** p < 0.001'
		]);
	});

	it('stars with the bars switched off: nothing is drawn and no room is taken', async () => {
		const { inner, labels, key } = await mount((p) => {
			p.sigLabelMode = 'stars';
			p.showSigBars = false;
		});
		expect(labels).toEqual([]);
		expect(key).toEqual([]);
		expect(inner.sigKey.height).toBe(0);
	});
});

// Found while checking the stars with "Show ns" on the ANOVA example (2026-11-30): the axis was
// widened for the brackets from the range it had BEFORE widening, but the brackets are drawn a
// tenth of the FINAL axis apart, so from five levels up the top bracket sat above the axis and
// its label was cut off at the figure's edge.
describe('the axis holds every bracket', () => {
	const rows = readFileSync(
		join(process.cwd(), 'static/sessions/demos/compare-several-groups-anova.csv'),
		'utf8'
	)
		.trim()
		.split('\n')
		.slice(1)
		.map((l) => l.split(','));
	function boxplot(edit) {
		const g = new Column({ type: 'category', name: 'condition', data: -1 });
		const v = new Column({ type: 'number', name: 'measure', data: -1 });
		core.rawData.set(
			g.id,
			rows.map((r) => r[0])
		);
		core.rawData.set(
			v.id,
			rows.map((r) => Number(r[1]))
		);
		g.data = g.id;
		v.data = v.id;
		pushObj(g);
		pushObj(v);
		const plot = new Plot({ type: 'boxplot', name: 'b', width: 520, height: 300 });
		plot.plot.addData({ x: { refId: g.id }, y: { refId: v.id } });
		plot.plot.showSigBars = true;
		edit?.(plot.plot);
		return plot.plot;
	}
	const topBar = (p) => {
		const levels = Math.max(...p.sigBarLevels.map((e) => e.level)) + 1;
		return {
			levels,
			at: p.sigBarResult.dataMax + (p.ylims[1] - p.ylims[0]) * 0.1 * p.sigBarSpacing * levels
		};
	};

	it('four levels (the shipped ANOVA example): the axis is as it was, 30 to 120', () => {
		const p = boxplot();
		expect(topBar(p).levels).toBe(4);
		expect([...p.ylims]).toEqual([30, 120]);
		expect(topBar(p).at).toBeLessThanOrEqual(120);
	});

	it('five levels (Show ns): the axis widens until the top bracket is inside it', () => {
		const p = boxplot((q) => (q.showNs = true));
		expect(topBar(p).levels).toBe(5);
		expect(p.ylims[1]).toBeGreaterThan(120);
		expect(topBar(p).at).toBeLessThanOrEqual(p.ylims[1]);
	});

	it('a wider spread and a limit the user set', () => {
		const wide = boxplot((q) => {
			q.showNs = true;
			q.sigBarSpacing = 1.5;
		});
		expect(topBar(wide).at).toBeLessThanOrEqual(wide.ylims[1]);
		// A typed Y max is kept, whatever the brackets need.
		const fixed = boxplot((q) => {
			q.showNs = true;
			q.ylimsIN = [null, 100];
		});
		expect(fixed.ylims[1]).toBe(100);
	});
});
