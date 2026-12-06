// @ts-nocheck
// Guard: loading a session never drops or replaces the output columns it saved. For EVERY
// registered table process, sessions built by the headless engine from the catalogue instance
// (src/lib/_demos/nodeCatalog.js) are loaded through the real importJson into the real views,
// and every output column the session saved must still exist and still be an output of its node:
// a plot or node wired to it would otherwise lose it ("has a broken reference").
//
// Three ways a session is built, each a way the exemplar sessions lost outputs (2026-12-04):
//   · as the engine seeds the outputs itself;
//   · with the caller's own `out` seed, as the exemplar build scripts pass it: the engine kept
//     the collected-mode `rhythmicityy_<y>` key the TableProcess constructor adds, which the
//     app's reconcile dropped (studies 06, 10, 11, 19, 28);
//   · with an inline column process saved on every input and two instances of the node on the
//     same inputs: the load migration (core/dataflowMigration.js) repointed the inputs to the
//     derived columns but left the per-input output keys (`cosinory_<y>`, `resid_<y>`) on the
//     old ids, so the node re-keyed them to new columns (study 67).
// Every list input holds two columns or more (mcp/test/duplicateNamesCases.js buildCase): a node
// moved one re-keyed column back across, so one input hid the loss.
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
import { tableProcesses, specOf, entryOf } from '../../../mcp/test/seriesGuardSupport.js';
import { importSpecInputs, engineArgs } from '../../../mcp/test/guardSupport.js';
import { listNodes, buildCase } from '../../../mcp/test/duplicateNamesCases.js';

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

/**
 * Nodes whose saved outputs a load may legitimately rebuild, with why. Every other node keeps
 * every saved output column.
 */
const REBUILT = {};

/** The ids of the output columns of the session's table processes. */
const outputIds = (tps) =>
	tps.flatMap((tp) =>
		Object.values(tp.args?.out ?? {}).filter((v) => typeof v === 'number' && v >= 0)
	);

/** The catalogue instance, with every list input holding two columns or more (buildCase). */
function wire(s, name) {
	const spec = specOf(name);
	const listNode = listNodes().some(([n]) => n === name);
	if (!listNode) return engineArgs(spec, importSpecInputs(s, spec, 'in'));
	const kase = buildCase(name);
	const ids = s
		.importColumns(kase.columns.map((c, i) => ({ name: `in${i}`, type: c.type, values: c.values })))
		.map((a) => a.id);
	const args = kase.spec.args(ids.slice(0, kase.spec.inputs.length));
	for (const [f, pos] of Object.entries(kase.lists)) args[f] = pos.map((p) => ids[p]);
	delete args.out;
	delete args.preProcesses;
	return args;
}

async function build(name, variant) {
	const s = new AncirSession(`kept-${name}-${variant}`);
	const args = wire(s, name);
	if (variant === 'inline') {
		// An inline process on every numeric input column (Multiply by 1: the values stay).
		const cif = entryOf(name).columnIdFields ?? {};
		const inputs = new Set(
			[...(cif.scalar ?? []), ...(cif.array ?? [])].flatMap((f) =>
				Array.isArray(args[f]) ? args[f] : args[f] != null ? [args[f]] : []
			)
		);
		for (const id of inputs) {
			if (s.listColumns().find((c) => c.id === id)?.type !== 'number') continue;
			try {
				s.addColumnProcess(id, 'Multiply', { value: 1 });
			} catch {
				// a column the transform refuses keeps no process
			}
		}
	}
	const first = await s.runTableProcess(name, structuredClone(args));
	if (variant === 'seeded') {
		// The caller's own seed: the keys the engine gave, as a script copies them.
		const keys = first.outputs.map((o) => o.key);
		await s.runTableProcess(name, {
			...structuredClone(args),
			out: Object.fromEntries(keys.map((k) => [k, -1]))
		});
	}
	if (variant === 'inline') await s.runTableProcess(name, structuredClone(args));
	return { s, first };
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

describe('loading a session keeps every saved output column', () => {
	for (const [name] of tableProcesses()) {
		if (REBUILT[name]) continue;
		for (const variant of ['engine', 'seeded', 'inline']) {
			it(`node ${name} (${variant})`, async () => {
				const { s, first } = await build(name, variant);
				expect(first.valid, first.error).toBe(true);
				const json = s.exportSessionObject();
				const saved = outputIds(json.tableProcesses);
				render(AppViews);
				await settle(1);
				await importJson(json);
				await settle(4);
				appState.view = 'plots';
				await settle(2);
				const live = new Set(outputIds(core.tableProcesses));
				const lost = saved.filter((id) => !live.has(id) || !core.data.some((c) => c.id === id));
				const keyOf = (id) =>
					json.tableProcesses
						.flatMap((tp) =>
							Object.entries(tp.args.out ?? {}).map(([k, v]) => [`${tp.id}.${k}`, v])
						)
						.find(([, v]) => v === id)?.[0];
				expect(lost.map(keyOf)).toEqual([]);
				// …and each node's outputs are the ones it saved: no output with data added beside
				// them for an input it was moved onto (the saved ones left orphaned under the old
				// input id). An EMPTY port the app adds is not one: the engine prunes empty outputs
				// (finalizeTableProcessOutputs) where the app keeps the port (a fit's permstats_<y>
				// with no permutation test).
				const hasData = (id) =>
					(core.rawData.get(core.data.find((c) => c.id === id)?.data ?? id) ?? []).length > 0;
				const added = core.tableProcesses.flatMap((tp) => {
					const was = json.tableProcesses.find((t) => t.id === tp.id)?.args?.out ?? {};
					const ids = new Set(Object.values(was));
					return Object.entries(tp.args.out ?? {})
						.filter(([, v]) => typeof v === 'number' && v >= 0 && !ids.has(v) && hasData(v))
						.map(([k]) => `${tp.id}.${k}`);
				});
				expect(added).toEqual([]);
			}, 60000);
		}
	}
});
