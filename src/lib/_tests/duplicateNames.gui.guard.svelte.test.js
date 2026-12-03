// @ts-nocheck
// Guard: two inputs that share a name never break what the app SHOWS. For EVERY table process
// with a list input and EVERY plot, a session whose list columns all share one name is loaded
// through the real importJson into the real views (the canvas, the node's control panel, the
// plots view), and no keyed {#each} may see a duplicate key (Svelte's `each_key_duplicate`
// stops the component rendering) and nothing may throw.
//
// The engine half (mcp/test/guard.duplicate-names.test.js) checks the numbers and the labels;
// this half catches a view keyed by a name: two series both called "activity" in a node with a
// permutation test made its summary (PermutationSummary.svelte, keyed by series name) throw.
// The nodes come from the registry and the node catalogue (mcp/test/duplicateNamesCases.js);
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
import AppViews from '$lib/components/views/__fixtures__/AppViews.svelte';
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

/** Load `json` into the views, then show `selected` in the control panel and the plots view. */
async function show(json, selected) {
	const seen = collectErrors();
	try {
		appState.view = 'canvas';
		render(AppViews);
		await settle(1);
		await importJson(json);
		await settle(3);
		appState.canvasSelectedNodeId = selected;
		await settle(2);
		appState.view = 'plots';
		await settle(2);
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
	appState.view = 'canvas';
	history.clear();
});

describe('inputs that share a name: every view renders', () => {
	it('covers the nodes with a list input and the plots', () => {
		expect(listNodes().length).toBeGreaterThanOrEqual(25);
		expect(appConsts.plotMap.size).toBeGreaterThanOrEqual(12);
	});

	for (const [name] of listNodes()) {
		if (EXCLUDED[name]) continue;
		it(`node ${name}`, async () => {
			const kase = buildCase(name);
			const run = await runCase(name, kase, (f) => `same_${f}`);
			expect(run.res.valid, run.res.error).toBe(true);
			const json = run.session.exportSessionObject();
			const errors = await show(json, `tableprocess_${run.res.tableProcessId}`);
			expect(errors).toEqual([]);
			expect(core.tableProcesses.length).toBe(1);
		}, 60000);
	}

	for (const type of [...appConsts.plotMap.keys()].sort()) {
		const fields = appConsts.plotMap.get(type).defaultInputs ?? [];
		if (!fields.length) continue;
		it(`plot ${type}`, async () => {
			const s = new AncirSession(`dupnames-plot-${type}`);
			const t = Array.from({ length: 48 }, (_, i) => i);
			s.importColumns([
				{ name: 'same', values: t },
				{ name: 'same', values: t.map((h) => 10 + 3 * Math.cos((2 * Math.PI * (h - 3)) / 24)) },
				{ name: 'same', values: t.map((h) => 8 + 2 * Math.cos((2 * Math.PI * (h - 9)) / 24)) }
			]);
			// Two series of same-named columns (on one x / time when the plot has one).
			const ids = s.listColumns().map((c) => c.id);
			const inputs =
				fields.length === 1
					? { [fields[0]]: [ids[1], ids[2]] }
					: { [fields[0]]: ids[0], [fields[1]]: [ids[1], ids[2]] };
			let res;
			try {
				res = s.addPlot(type, inputs);
			} catch (e) {
				// A plot that draws one series (cwt) takes one y; it is still mounted.
				if (!/draws one series/.test(e.message)) throw e;
				res = s.addPlot(type, { ...inputs, [fields.at(-1)]: ids[1] });
			}
			const errors = await show(s.exportSessionObject(), `plot_${res.plotId}`);
			expect(errors).toEqual([]);
		}, 60000);
	}
});
