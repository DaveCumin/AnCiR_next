/* global $state */
// @ts-nocheck
// Guard: opening a node's panel never changes its saved parameters. For EVERY registered table
// process, the catalogue instance (src/lib/_demos/nodeCatalog.js) is built by the headless
// engine, saved, loaded through the real importJson into the real views, and the node's control
// panel opened; every parameter must still hold the value the session saved.
//
// Generalises exemplar study 45 (2026-12-04): Smooth Data's window box (max 51) rewrote a saved
// window of 60 to 51 when the panel was drawn, and the app recomputed different values from the
// engine's. The SmoothedData case below loads exactly that.
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import { flushSync, tick } from 'svelte';
import { core, appState } from '$lib/core/core.svelte.js';
import { _resetComputeOwners } from '$lib/core/computeOwners.svelte.js';
import { resetSession } from '$lib/core/sessionLoad.svelte.js';
import { importJson } from '$lib/components/iconActions/Setting.svelte';
import { history } from '$lib/core/opHistory.svelte.js';
import { paramDiffWatcher } from '$lib/core/paramDiffWatcher.svelte.js';
import { setWorkerFactory } from '$lib/workers/workerPool.js';
import AppViews from '$lib/components/views/__fixtures__/AppViews.svelte';
import { AncirSession, ensureRegistry } from '../../../mcp/src/engine/session.js';
import { tableProcesses, specOf } from '../../../mcp/test/seriesGuardSupport.js';
import { importSpecInputs, engineArgs } from '../../../mcp/test/guardSupport.js';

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

/** Every saved parameter (inputs and outputs aside: the app may re-key those on load). */
const params = (args) =>
	Object.fromEntries(Object.entries(args).filter(([k]) => !['out', 'valid'].includes(k)));

/**
 * Args that are records the node keeps of what it made or found, not parameters a person set,
 * with why they may differ after a load. Every other saved arg must keep its value.
 */
const BOOKKEEPING = {
	'CollectColumns.outColIds': 'the ids of the columns the node made, rebuilt by the node',
	'LongToWide.categories': 'the categories found in the category column, re-read on load',
	'FormulaColumn.tokens': 'the editor appends an empty text token as the caret slot'
};

/** `now` holds everything `saved` does (keys the node adds to a saved object are not changes). */
function holds(now, saved) {
	if (Array.isArray(saved))
		return (
			Array.isArray(now) && now.length === saved.length && saved.every((v, i) => holds(now[i], v))
		);
	if (saved && typeof saved === 'object')
		return (
			!!now && typeof now === 'object' && Object.keys(saved).every((k) => holds(now[k], saved[k]))
		);
	return Object.is(now, saved) || JSON.stringify(now) === JSON.stringify(saved);
}

/** Extra params a case sets on top of the catalogue's (a value past an old box bound). */
const OVERRIDES = {
	SmoothedData: { smootherType: 'moving', movingAvgWindowSize: 60 }
};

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
	appState.view = 'canvas';
	history.clear();
});

describe('opening a node panel keeps every saved parameter', () => {
	for (const [name] of tableProcesses()) {
		it(`node ${name}`, async () => {
			const spec = specOf(name);
			const s = new AncirSession(`loaded-args-${name}`);
			const args = { ...engineArgs(spec, importSpecInputs(s, spec, 'in')), ...OVERRIDES[name] };
			const res = await s.runTableProcess(name, args);
			const json = s.exportSessionObject();
			const savedTp = json.tableProcesses.find((t) => t.id === res.tableProcessId);
			expect(savedTp, res.error).toBeTruthy();
			const saved = structuredClone(params(savedTp.args));
			appState.view = 'canvas';
			render(AppViews);
			await settle(1);
			await importJson(json);
			await settle(3);
			appState.canvasSelectedNodeId = `tableprocess_${res.tableProcessId}`;
			await settle(4);
			const tp = core.tableProcesses.find((t) => t.id === res.tableProcessId);
			const now = params($state.snapshot(tp.args));
			// A key the node adds on mount (a flag a session from the engine did not carry) is
			// not a change; a saved value that is different is.
			const changed = Object.keys(saved)
				.filter((k) => !BOOKKEEPING[`${name}.${k}`] && !holds(now[k], saved[k]))
				.map((k) => `${k}: saved ${JSON.stringify(saved[k])}, now ${JSON.stringify(now[k])}`);
			expect(changed).toEqual([]);
		}, 60000);
	}
});
