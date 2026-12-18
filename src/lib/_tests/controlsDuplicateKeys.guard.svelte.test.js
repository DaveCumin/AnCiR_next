// @ts-nocheck
// Guard: no CONTROL PANEL keys an `{#each}` on something that can repeat. For EVERY plot type
// and EVERY table process with a list input, a session whose columns share one name is loaded
// through the real importJson, every plot's control panel is shown on each of its tabs (with a
// Table on each of its three sources), the node's own panel is shown, and no keyed `{#each}`
// may see a duplicate key (Svelte's `each_key_duplicate` stops the panel rendering) and
// nothing may throw.
//
// Every session also carries what a real saved session can hold and a view keyed on would
// break on: a Group whose source list names a column twice and names a column that is gone,
// twice (the canvas Group node only draws the columns that exist, so nothing looked wrong),
// and two Groups saved with one id. Seen by a user on 2026-12-17: a 347-column session, 1
// analysis, 2 plots, "showing the tableplot plot controls", each_key_duplicate (the Table's
// column picker keyed every listed id). core/groupSources.js makes the keys unique by
// construction; the e2e-style reproduction is the `wide session` test below.
//
// duplicateNames.gui.guard.svelte.test.js renders the canvas, the node panel and the plots
// view, but no plot's control panel, and no Table (it has no default inputs): this is that half.
// The nodes come from the registry and the node catalogue (mcp/test/duplicateNamesCases.js),
// the plots from the plot registry.
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import { flushSync, tick } from 'svelte';
import { core, appConsts, appState } from '$lib/core/core.svelte.js';
import { _resetComputeOwners } from '$lib/core/computeOwners.svelte.js';
import { resetSession } from '$lib/core/sessionLoad.svelte.js';
import { importJson } from '$lib/components/iconActions/Setting.svelte';
import { history } from '$lib/core/opHistory.svelte.js';
import { paramDiffWatcher } from '$lib/core/paramDiffWatcher.svelte.js';
import { setWorkerFactory } from '$lib/workers/workerPool.js';
import { TABLE_SOURCES } from '$lib/plots/Tableplot/tableSource.js';
import AppViews from '$lib/components/views/__fixtures__/AppViews.svelte';
import PlotControlsHost from './__fixtures__/PlotControlsHost.svelte';
import { AncirSession, ensureRegistry } from '../../../mcp/src/engine/session.js';
import { EXCLUDED, listNodes, buildCase, runCase } from '../../../mcp/test/duplicateNamesCases.js';

// The registry is loaded before the tests are defined: they are one per registered node.
await ensureRegistry();

class ThrowOnPost {
	postMessage() {
		throw new Error('synchronous compute in tests');
	}
	terminate() {}
}

async function settle(rounds) {
	for (let i = 0; i < rounds; i++) {
		flushSync();
		await tick();
		await new Promise((r) => setTimeout(r, 20));
	}
	flushSync();
}

/** Every error a render reports: console.error calls, and errors thrown to the window. */
function collectErrors() {
	const errors = [];
	const text = (a) => a.map((x) => (x instanceof Error ? x.message : String(x))).join(' ');
	const spy = vi.spyOn(console, 'error').mockImplementation((...a) => errors.push(text(a)));
	const onError = (e) => errors.push(e?.error?.message ?? e?.message ?? String(e));
	const onRejection = (e) => errors.push(e?.reason?.message ?? String(e?.reason));
	window.addEventListener('error', onError);
	window.addEventListener('unhandledrejection', onRejection);
	return {
		errors,
		stop() {
			spy.mockRestore();
			window.removeEventListener('error', onError);
			window.removeEventListener('unhandledrejection', onRejection);
		}
	};
}

const GONE = 987654; // a column id no column has

/**
 * Add to a saved session what a real one can hold: a Table listing every column (the picker
 * this guard is about), a Group whose source list repeats a column and names a gone column
 * twice, and a second Group saved with the same id.
 */
function withSavedQuirks(json) {
	const ids = (json.data ?? []).map((c) => c.id);
	const nextPlotId = Math.max(-1, ...(json.plots ?? []).map((p) => Number(p.id) || 0)) + 1;
	// A Table as the app saves one (Columns source).
	json.plots = [
		...(json.plots ?? []),
		{
			id: nextPlotId,
			name: 'Table',
			x: 350,
			y: 150,
			width: 500,
			height: 250,
			type: 'tableplot',
			selected: false,
			facet: false,
			facetRows: 0,
			setRefs: {},
			metricOut: {},
			sourceNodeId: null,
			plot: {
				columnRefs: [...ids],
				showCol: ids.map(() => true),
				colWidths: {},
				showColNumber: false,
				numberFormat: 'significant',
				significantFigures: 4,
				decimalPlaces: 2
			}
		}
	];
	const group = (id, src) => ({
		id,
		name: id,
		x: 0,
		y: 0,
		width: 240,
		height: 180,
		sourceColumnIds: src,
		allColumnIds: null,
		collapsed: false,
		rowState: {}
	});
	const half = Math.ceil(ids.length / 2);
	json.groups = [
		...(json.groups ?? []),
		group('group_1', [...ids.slice(0, half), ids[0], GONE, GONE]),
		group('group_1', ids.slice(half))
	];
	return json;
}

/** Show every plot's control panel on each of its tabs; a Table on each of its sources. */
async function showEveryPlotPanel() {
	for (const plot of [...core.plots]) {
		appState.canvasSelectedNodeId = `plot_${plot.id}`;
		const tabs = appConsts.plotMap.get(plot.type)?.controlHeaders ?? [];
		for (const tab of tabs.length ? tabs : ['properties']) {
			appState.currentControlTab = tab;
			await settle(1);
		}
		if (plot.type !== 'tableplot') continue;
		const other = core.plots.find((p) => p !== plot && p.type !== 'tableplot');
		const tp = core.tableProcesses[0];
		for (const source of TABLE_SOURCES) {
			plot.plot.source = source;
			if (source === 'plot' && other) plot.plot.sourcePlotId = other.id;
			if (source === 'node' && tp) plot.sourceNodeId = `tableprocess_${tp.id}`;
			await settle(1);
		}
		plot.plot.source = 'columns';
		await settle(1);
	}
}

/** Load `json` into the views and every plot panel; show `selected` (a node) as well. */
async function show(json, selected = null) {
	const seen = collectErrors();
	try {
		appState.view = 'canvas';
		render(AppViews);
		render(PlotControlsHost);
		await settle(1);
		await importJson(json);
		await settle(3);
		if (selected) {
			appState.canvasSelectedNodeId = selected;
			await settle(2);
		}
		await showEveryPlotPanel();
		appState.view = 'plots';
		await settle(2);
		await showEveryPlotPanel();
	} catch (e) {
		seen.errors.push(e?.message ?? String(e));
	} finally {
		seen.stop();
	}
	return seen.errors;
}

beforeAll(() => {
	setWorkerFactory(() => new ThrowOnPost());
	history.init();
});
afterEach(() => {
	cleanup();
	paramDiffWatcher._disposeForTests();
	_resetComputeOwners();
	resetSession();
	appState.canvasSelectedNodeId = null;
	appState.currentControlTab = 'properties';
	appState.view = 'canvas';
	history.clear();
});

describe('control panels never key on something that can repeat', () => {
	it('covers the nodes with a list input and every plot', () => {
		expect(listNodes().length).toBeGreaterThanOrEqual(25);
		expect(appConsts.plotMap.size).toBeGreaterThanOrEqual(12);
		expect(appConsts.plotMap.has('tableplot')).toBe(true);
	});

	it('wide session: 347 columns sharing names, 1 analysis, a plot and a Table', async () => {
		const s = new AncirSession('dupkeys-wide');
		const t = Array.from({ length: 48 }, (_, i) => i);
		const cols = [];
		// Three files of one recorder layout: "Time" and "Ch1".."Ch115" in each.
		for (let f = 0; f < 3; f++) {
			cols.push({ name: 'Time', values: t });
			for (let k = 0; k < 115; k++) {
				cols.push({
					name: `Ch${k + 1}`,
					values: t.map((h) => 10 + k + 3 * Math.cos((2 * Math.PI * (h - f)) / 24))
				});
			}
		}
		s.importColumns(cols.slice(0, 347));
		const ids = s.listColumns().map((c) => c.id);
		const run = await s.runTableProcess('DescribeData', { yIN: [ids[1], ids[117], ids[233]] });
		expect(run.valid, run.error).toBe(true);
		s.addPlot('scatterplot', { x: ids[0], y: [ids[1], ids[117]] });
		const json = withSavedQuirks(s.exportSessionObject());
		const errors = await show(json, `tableprocess_${run.tableProcessId}`);
		expect(errors).toEqual([]);
		// Loaded consistent: group ids unique, no source listed twice.
		const gids = core.groups.map((g) => g.id);
		expect(new Set(gids).size).toBe(gids.length);
		for (const g of core.groups) {
			expect(new Set(g.sourceColumnIds).size).toBe(g.sourceColumnIds.length);
		}
	}, 120000);

	for (const [name] of listNodes()) {
		if (EXCLUDED[name]) continue;
		it(`node ${name}`, async () => {
			const kase = buildCase(name);
			const run = await runCase(name, kase, (f) => `same_${f}`);
			expect(run.res.valid, run.res.error).toBe(true);
			const json = withSavedQuirks(run.session.exportSessionObject());
			const errors = await show(json, `tableprocess_${run.res.tableProcessId}`);
			expect(errors).toEqual([]);
		}, 60000);
	}

	for (const type of [...appConsts.plotMap.keys()].sort()) {
		it(`plot ${type}`, async () => {
			const fields = appConsts.plotMap.get(type).defaultInputs ?? [];
			const s = new AncirSession(`dupkeys-plot-${type}`);
			const t = Array.from({ length: 48 }, (_, i) => i);
			s.importColumns([
				{ name: 'same', values: t },
				{ name: 'same', values: t.map((h) => 10 + 3 * Math.cos((2 * Math.PI * (h - 3)) / 24)) },
				{ name: 'same', values: t.map((h) => 8 + 2 * Math.cos((2 * Math.PI * (h - 9)) / 24)) }
			]);
			const ids = s.listColumns().map((c) => c.id);
			if (fields.length) {
				// Two series of same-named columns (on one x / time when the plot has one).
				const inputs =
					fields.length === 1
						? { [fields[0]]: [ids[1], ids[2]] }
						: { [fields[0]]: ids[0], [fields[1]]: [ids[1], ids[2]] };
				try {
					s.addPlot(type, inputs);
				} catch (e) {
					// A plot that draws one series (cwt) takes one y.
					if (!/draws one series/.test(e.message)) throw e;
					s.addPlot(type, { ...inputs, [fields.at(-1)]: ids[1] });
				}
			}
			// Every session gets a Table (withSavedQuirks); a plot type without default inputs
			// (the Table itself) is that one.
			const json = withSavedQuirks(s.exportSessionObject());
			expect(json.plots.some((p) => p.type === type)).toBe(true);
			const errors = await show(json);
			expect(errors).toEqual([]);
		}, 60000);
	}
});
