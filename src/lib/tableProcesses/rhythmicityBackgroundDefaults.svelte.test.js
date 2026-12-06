// @ts-nocheck
// Rhythmicity Analysis significance backgrounds (utils/significanceBackgrounds.js), end to end
// through the real app: a NEW node (the palette's, the in-app AI edit's and the headless
// engine's recipe, buildTableProcessDefaults) tests both Lomb-Scargle and the FFT against red
// noise (AR(1)) and stores it; a SAVED node that never stored a background loads as white noise
// (stored explicitly, no red-noise ports), the test it was computed with. Real importJson, real
// mounted components.
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import { flushSync, tick } from 'svelte';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { core, appConsts, appState, outputCoreAsJson } from '$lib/core/core.svelte.js';
import { _resetComputeOwners } from '$lib/core/computeOwners.svelte.js';
import { importJson } from '$lib/components/iconActions/Setting.svelte';
import { buildTableProcessDefaults } from '$lib/core/tpDefaults.js';
import { loadProcesses } from '$test/processRegistry.js';
import { loadPlots } from '$test/plotRegistry.js';
import { loadTableProcesses } from '$test/tableProcessRegistry.js';
import { setWorkerFactory } from '$lib/workers/workerPool.js';
import AppViews from '$lib/components/views/__fixtures__/AppViews.svelte';

const demo = (name) =>
	JSON.parse(readFileSync(join(process.cwd(), 'static/sessions/demos', name), 'utf8'));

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
});
beforeEach(() => {
	appState.view = 'canvas';
	appState.canvasSelectedNodeId = null;
});
afterEach(() => {
	cleanup();
	_resetComputeOwners();
	appState.canvasSelectedNodeId = null;
});
async function settle(rounds = 8) {
	for (let i = 0; i < rounds; i++) {
		flushSync();
		await tick();
		await new Promise((r) => setTimeout(r, 20));
	}
	flushSync();
}

describe('Rhythmicity Analysis significance backgrounds', () => {
	it('a new node tests against red noise, for Lomb-Scargle and the FFT', () => {
		const entry = appConsts.tableProcessMap.get('RhythmicityAnalysis');
		const args = buildTableProcessDefaults(entry);
		expect(args.pgBackground).toBe('red');
		expect(args.fftBackground).toBe('red');
		// The bin size still follows its x (the other new-node arg).
		expect(args.pgBinSizeAuto).toBe(true);
		// The registry default stays white: it is what a saved node is read with.
		expect(entry.defaults.get('pgBackground').val).toBe('white');
		expect(entry.defaults.get('fftBackground').val).toBe('white');
		// A creator that names a background keeps it (aiEdit: defaults, then its params).
		const named = { pgBackground: 'white' };
		expect({ ...buildTableProcessDefaults(entry, named), ...named }.pgBackground).toBe('white');
	});

	it('a saved node that never stored a background loads as white noise', async () => {
		const json = demo('demo-tp-rhythmicityanalysis.json');
		const saved = json.tableProcesses.find((t) => t.name === 'RhythmicityAnalysis');
		delete saved.args.pgBackground;
		delete saved.args.fftBackground;
		expect(saved.args.pgMethod ?? 'Lomb-Scargle').toBe('Lomb-Scargle');
		render(AppViews);
		await settle(2);
		await importJson(json);
		await settle();
		const tp = core.tableProcesses.find((t) => t.name === 'RhythmicityAnalysis');
		appState.canvasSelectedNodeId = `tableprocess_${tp.id}`;
		await settle();
		expect(tp.args.pgBackground).toBe('white');
		expect(tp.args.fftBackground).toBe('white');
		// No red-noise outputs: the node computes what it was saved with.
		expect(Object.keys(tp.args.out).some((k) => /red_/.test(k))).toBe(false);
		const out = JSON.parse(outputCoreAsJson());
		const stored = out.tableProcesses.find((s) => s.id === tp.id).args;
		expect(stored.pgBackground).toBe('white');
		expect(stored.fftBackground).toBe('white');
	});
});
