// @ts-nocheck
/* global $state, $derived, $effect */
// Guard: a node's stored values, read after its value buttons have gone, never reach into the
// destroyed panel. For EVERY registered table process whose component renders a
// StoreValueButton, a session built by the engine (outputs saved, as a saved session carries
// them) is loaded through the real importJson into the real views, with a formula reading every
// stored value. The node is then shown in the control panel (its buttons mount and claim their
// values) and closed again at once, as a person clicking on does, so work the panel started
// may land after it has gone; the values are RETAINED for the node (storedValueClaims.js) and
// read again. No read of a stored value may log Svelte's `derived_inert` ("Reading a derived
// belonging to a now-destroyed effect may result in stale values").
//
// REPORTED 2026-12-06: loading the saved sessions of exemplar studies 02 and 70 logged 44 and
// 3 of those warnings: a retained value kept calling its last button's getter, which read the
// panel's own results (`{@const yResult = ...}`, snippet parameters), deriveds of a block
// already destroyed. The exact load sequence (saved results shown, a spinner while the node
// recomputes, the recompute landing) is pinned deterministically in
// src/lib/components/inputs/StoreValueButton.retained.svelte.test.js; this guard runs every
// node through the views. Other warnings (a panel's own deferred work after it closed) are
// not counted here: only those logged by a stored-value read.
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import { flushSync, tick } from 'svelte';
import { core, appState, getStoredValue } from '$lib/core/core.svelte.js';
import { _resetComputeOwners } from '$lib/core/computeOwners.svelte.js';
import { resetSession } from '$lib/core/sessionLoad.svelte.js';
import { importJson } from '$lib/components/iconActions/Setting.svelte';
import { history } from '$lib/core/opHistory.svelte.js';
import { paramDiffWatcher } from '$lib/core/paramDiffWatcher.svelte.js';
import { setWorkerFactory } from '$lib/workers/workerPool.js';
import AppViews from '$lib/components/views/__fixtures__/AppViews.svelte';
import { AncirSession, ensureRegistry } from '../../../mcp/src/engine/session.js';
import { specOf, importSpecInputs, engineArgs } from '../../../mcp/test/guardSupport.js';
import { tableProcesses, paramNames, entryOf } from '../../../mcp/test/seriesGuardSupport.js';

// The registry is loaded before the tests are defined: they are one per registered node.
await ensureRegistry();

// Each node component's source, to find the ones that render a value button.
const SOURCES = import.meta.glob(['/src/lib/tableProcesses/*.svelte', '!**/*conflicted*'], {
	query: '?raw',
	import: 'default',
	eager: true
});
const sourceOf = (name) => SOURCES[`/src/lib/tableProcesses/${name}.svelte`] ?? '';
const rendersButtons = (name) => /<StoreValueButton\b/.test(sourceOf(name));
const nodesWithButtons = () => tableProcesses().filter(([name]) => rendersButtons(name));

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
 * Instances other than the catalogue's, where the catalogue's shows no value button: Group
 * Comparison's catalogue instance compares three groups (an ANOVA, whose panel stores no
 * value); two groups give a t-test, whose statistic and p-value can be stored.
 */
const INSTANCES = {
	GroupComparison: (s) => {
		const n = 40;
		const [g, y] = s
			.importColumns([
				{
					name: 'group',
					type: 'category',
					values: Array.from({ length: n }, (_, i) => (i % 2 ? 'B' : 'A'))
				},
				{
					name: 'value',
					type: 'number',
					values: Array.from({ length: n }, (_, i) => (i % 2) * 3 + (i % 7))
				}
			])
			.map((c) => c.id);
		return { xIN: g, yIN: [y], method: 'auto', alpha: 0.05 };
	}
};

/** The node's catalogue instance, run by the engine, as a saved session (outputs kept). */
async function savedSession(name) {
	const s = new AncirSession(`retained-values-${name}`);
	let args;
	if (INSTANCES[name]) args = INSTANCES[name](s);
	else {
		const spec = specOf(name);
		args = engineArgs(spec, importSpecInputs(s, spec, 'in'));
	}
	// Per-series reports a node can switch on are switched on, so their buttons are checked
	// too: a permutation test (with few permutations, to stay quick).
	if (paramNames(entryOf(name)).includes('permuteTest'))
		Object.assign(args, { permuteTest: true, nPermutations: 9 });
	const res = await s.runTableProcess(name, args);
	return { res, json: s.exportSessionObject() };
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

describe('stored values retained for their node read no destroyed panel', () => {
	it('covers every node that renders a value button', () => {
		const files = Object.entries(SOURCES)
			.filter(([, src]) => /<StoreValueButton\b/.test(src))
			.map(([f]) => f.replace(/^.*\/(\w+)\.svelte$/, '$1'));
		const checked = nodesWithButtons().map(([name]) => name);
		expect(checked.length).toBeGreaterThanOrEqual(10);
		// Every node component with a value button is a registered node, so it is checked.
		expect(files.filter((f) => !checked.includes(f))).toEqual([]);
	});

	for (const [name] of nodesWithButtons()) {
		it(`node ${name}`, async () => {
			const { res, json } = await savedSession(name);
			expect(res.valid, res.error).toBe(true);
			// Each warning with the stack that logged it: only a read of a stored value counts here.
			const warns = [];
			const limit = Error.stackTraceLimit;
			Error.stackTraceLimit = 100;
			const spy = vi
				.spyOn(console, 'warn')
				.mockImplementation((...a) =>
					warns.push(`${a.map(String).join(' ')}\n${new Error().stack}`)
				);
			// A formula reading every stored value, reactively, as Formula Column does; it is
			// there before the session loads, as a formula in the session is.
			let names = [];
			const stopFormula = $effect.root(() => {
				const values = $derived.by(() => {
					// What a formula on the node's outputs also follows: the node's settings and
					// warnings (a compute rewrites them) and its output columns.
					const tp = core.tableProcesses[0];
					$state.snapshot(tp?.args);
					void tp?.warnings;
					for (const id of Object.values(tp?.args?.out ?? {})) core.rawData.get(id);
					return Object.keys(core.storedValues).map((n) => getStoredValue(n));
				});
				$effect(() => {
					void values;
				});
			});
			try {
				appState.view = 'canvas';
				render(AppViews);
				await settle(1);
				await importJson(json);
				await settle(5);
				// The plots view mounts a node only while it is selected: closing the control
				// panel there unmounts every one of its buttons.
				appState.view = 'plots';
				await settle(2);
				appState.canvasSelectedNodeId = `tableprocess_${core.tableProcesses[0].id}`;
				for (let i = 0; i < 50; i++) {
					flushSync();
					if (Object.keys(core.storedValues).length > 0) break;
					await new Promise((r) => setTimeout(r, 0));
				}
				names = Object.keys(core.storedValues);
				appState.canvasSelectedNodeId = null;
				await settle(3);
				// And read once more, outside any reaction.
				for (const n of names) getStoredValue(n);
			} finally {
				stopFormula();
				spy.mockRestore();
				Error.stackTraceLimit = limit;
			}
			// Not vacuous: the panel showed results, so values were claimed.
			expect(names.length).toBeGreaterThan(0);
			const inertReads = warns.filter(
				(w) => w.includes('derived_inert') && /\bgetStoredValue\b/.test(w)
			);
			expect(inertReads.map((w) => w.split('\n').slice(0, 14).join('\n'))).toEqual([]);
		}, 60000);
	}
});
