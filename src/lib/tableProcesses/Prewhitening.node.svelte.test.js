// @ts-nocheck
// The Prewhitening node end to end through the real app: real Columns, the node added as the
// palette adds it (defaults + newNodeArgs), the real component mounted on the canvas, then the
// session saved (outputCoreAsJson) and loaded again through the real importJson.
//
// The series is the gallery demo's: Refinetti, Cornelissen and Halberg (2007) Table II, a 24.0 h
// rhythm plus a 24.8 h one at a fifth of its amplitude, 14 days hourly, seeded noise.
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import { flushSync, tick } from 'svelte';
import { core, appConsts, appState, outputCoreAsJson, pushObj } from '$lib/core/core.svelte.js';
import { Column, getColumnById } from '$lib/core/Column.svelte';
import { _resetComputeOwners } from '$lib/core/computeOwners.svelte.js';
import { importJson } from '$lib/components/iconActions/Setting.svelte';
import { history } from '$lib/core/opHistory.svelte.js';
import { paramDiffWatcher } from '$lib/core/paramDiffWatcher.svelte.js';
import { mutationService } from '$lib/core/mutationService.js';
import { buildTableProcessDefaults } from '$lib/core/tpDefaults.js';
import { loadProcesses } from '$test/processRegistry.js';
import { loadPlots } from '$test/plotRegistry.js';
import { loadTableProcesses } from '$test/tableProcessRegistry.js';
import { setWorkerFactory } from '$lib/workers/workerPool.js';
import { TP_SPECS } from '$lib/_demos/nodeCatalog.js';
import AppViews from '$lib/components/views/__fixtures__/AppViews.svelte';

class ThrowOnPost {
	postMessage() {
		throw new Error('synchronous compute in tests');
	}
	terminate() {}
}

beforeAll(async () => {
	appConsts.processMap = await loadProcesses();
	appConsts.plotMap = await loadPlots();
	appConsts.tableProcessMap = await loadTableProcesses();
	setWorkerFactory(() => new ThrowOnPost());
	history.init();
});
afterEach(() => {
	cleanup();
	paramDiffWatcher._disposeForTests();
	_resetComputeOwners();
	appState.canvasSelectedNodeId = null;
	history.clear();
});

async function settle(rounds = 8) {
	for (let i = 0; i < rounds; i++) {
		flushSync();
		await tick();
		await new Promise((r) => setTimeout(r, 20));
	}
	flushSync();
}
async function until(ok, ms = 15000) {
	const t0 = Date.now();
	while (!ok() && Date.now() - t0 < ms) await settle(1);
	await settle(2);
}

function column(name, values) {
	const c = new Column({ type: 'number' });
	c.name = name;
	core.rawData.set(c.id, values);
	c.data = c.id;
	pushObj(c);
	return c.id;
}

const spec = TP_SPECS.find((s) => s.name === 'Prewhitening');
const out = (tp, key) => getColumnById(tp.args.out?.[key])?.getData();

describe('Prewhitening node', () => {
	it('finds 24.0 and 24.8 h on the demo series, writes every port, and survives save and load', async () => {
		appState.view = 'canvas';
		render(AppViews);
		await settle(2);
		const x = column('hour', spec.inputs[0].data());
		const y = column('two rhythms', spec.inputs[1].data());
		const entry = appConsts.tableProcessMap.get('Prewhitening');
		const tp = mutationService.addFreeTableProcess('Prewhitening', {
			...buildTableProcessDefaults(entry)
		});
		Object.assign(tp.args, { xIN: x, yIN: [y], periodStep: 0.1 });
		await until(() => Number.isFinite(out(tp, 'period_c2')?.[0]));

		// Ports: the fixed metrics, maxComponents (3) sets of component metrics, and the
		// per-y model and residuals.
		for (const key of ['n_components', 'mesor', 'prewhitenfit_' + y, 'resid_' + y]) {
			expect(tp.args.out[key], key).toBeGreaterThanOrEqual(0);
		}
		for (const k of [1, 2, 3])
			for (const m of ['period', 'amplitude', 'acrophase', 'power', 'fap'])
				expect(tp.args.out[`${m}_c${k}`], `${m}_c${k}`).toBeGreaterThanOrEqual(0);

		expect(out(tp, 'n_components')).toEqual([2]);
		expect(out(tp, 'period_c1')[0]).toBeCloseTo(24, 1);
		expect(Math.abs(out(tp, 'period_c2')[0] - 24.8)).toBeLessThan(0.3);
		expect(out(tp, 'amplitude_c2')[0]).toBeGreaterThan(1.4);
		expect(out(tp, 'fap_c2')[0]).toBeLessThan(0.05);
		expect(Number.isNaN(out(tp, 'period_c3')[0])).toBe(true);
		const fit = out(tp, 'prewhitenfit_' + y);
		const resid = out(tp, 'resid_' + y);
		const yy = getColumnById(y).getData();
		expect(fit).toHaveLength(336);
		expect(resid[100]).toBeCloseTo(yy[100] - fit[100], 10);

		// The node card shows the components and the stop reason.
		const text = document.body.textContent;
		expect(text).toContain('2 components');
		expect(text).toContain('is not below alpha');

		// Fewer components: the third set of ports goes, the first two stay wired.
		// One undo step puts the ports (and their ids) back; redo removes them again.
		const keep = tp.args.out.period_c1;
		const outMap = () => JSON.stringify(Object.entries(tp.args.out).sort());
		const before3 = outMap();
		paramDiffWatcher.init();
		history.clear();
		tp.args.maxComponents = 2;
		await until(() => tp.args.out.period_c3 == null);
		expect(tp.args.out.period_c3).toBeUndefined();
		expect(tp.args.out.period_c1).toBe(keep);
		const after2 = outMap();
		expect(history.undoCount).toBe(1);
		history.undo();
		await settle();
		expect(tp.args.maxComponents).toBe(3);
		expect(outMap()).toBe(before3);
		history.redo();
		await settle();
		expect(outMap()).toBe(after2);

		// Save, clear, load: the node, its ports and its numbers come back.
		const saved = JSON.parse(outputCoreAsJson());
		const before = out(tp, 'period_c2')[0];
		cleanup();
		render(AppViews);
		await settle(2);
		await importJson(saved);
		await settle();
		const loaded = core.tableProcesses.find((t) => t.name === 'Prewhitening');
		expect(loaded).toBeTruthy();
		await until(() => Number.isFinite(out(loaded, 'period_c2')?.[0]));
		expect(out(loaded, 'period_c2')[0]).toBeCloseTo(before, 10);
		expect(loaded.args.out.period_c3).toBeUndefined();
	}, 90000);
});
