// @ts-nocheck
// Guard: an analysis node whose panel is destroyed while its compute is in flight comes back
// with the result. For EVERY registered table process (from the registry, not a hand list):
// the node's catalogue instance (nodeCatalog.js TP_SPECS) is mounted and computes; an input
// changes; the panel is destroyed straight after the change claimed the new inputs (before the
// deferred compute has published anything), and the node is mounted again at once, as a
// collapse, a view switch or a delete-and-undo does. Once everything settles the remounted
// panel must show what a from-scratch compute of the same state shows: the same panel text,
// the same output columns, the same memo payload and the same stored values.
//
// REPORTED 2026-12-19: the remounted Cosinor and Fit Function found the hash claimed by the
// destroyed panel, with no result, so they neither computed nor restored. They showed
// placeholder stats ("Residual SE: NaN") and registered no stored values until an input
// changed. The claim protocol is in core/computeMemo.js ("A claim outlives the instance that
// made it") and core/asyncCompute.js; the e2e path in tests/e2e/remount-mid-compute.spec.js.
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { flushSync, tick, mount, unmount } from 'svelte';
import {
	core,
	appConsts,
	appState,
	freshCoreState,
	getStoredValue
} from '$lib/core/core.svelte.js';
import { getColumnById } from '$lib/core/Column.svelte';
import { memoClear, _memoEntry } from '$lib/core/computeMemo.js';
import { _resetComputeOwners } from '$lib/core/computeOwners.svelte.js';
import { loadProcesses } from '$test/processRegistry.js';
import { loadPlots } from '$test/plotRegistry.js';
import { loadTableProcesses } from '$test/tableProcessRegistry.js';
import { setWorkerFactory } from '$lib/workers/workerPool.js';
import { TP_SPECS, buildTPSpec } from '$lib/_demos/nodeCatalog.js';

appConsts.tableProcessMap = await loadTableProcesses();
const NAMES = [...appConsts.tableProcessMap.keys()].sort();

class ThrowOnPost {
	postMessage() {
		throw new Error('synchronous compute in tests');
	}
	terminate() {}
}

async function settle(rounds = 6) {
	for (let i = 0; i < rounds; i++) {
		flushSync();
		await tick();
		await new Promise((r) => setTimeout(r, 10));
	}
	flushSync();
}

beforeAll(async () => {
	appConsts.processMap = await loadProcesses();
	appConsts.plotMap = await loadPlots();
	setWorkerFactory(() => new ThrowOnPost());
});
afterEach(() => {
	document.body.innerHTML = '';
	_resetComputeOwners();
	vi.restoreAllMocks();
});

/** One instance of the node's component, as the canvas or the compute host mounts it. */
function mountNode(tp) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const Comp = appConsts.tableProcessMap.get(tp.name).component;
	const inst = mount(Comp, { target, props: { p: tp } });
	return {
		target,
		destroy() {
			unmount(inst);
			target.remove();
		}
	};
}

/** NaN-safe, order-stable JSON of a value, for comparing two results. */
const json = (v) =>
	JSON.stringify(v, (_k, x) => {
		if (typeof x === 'number' && !Number.isFinite(x)) return String(x);
		if (x instanceof Map) return [...x.entries()];
		if (x instanceof Set) return [...x];
		if (ArrayBuffer.isView(x)) return Array.from(x);
		return x;
	});

/** What the user and everything downstream can see of the node. */
function observe(tp, el) {
	const outputs = {};
	for (const [k, id] of Object.entries(tp.args.out ?? {})) {
		if (typeof id === 'number' && id >= 0) outputs[k] = json(getColumnById(id)?.getData?.());
	}
	const stored = {};
	for (const n of Object.keys(core.storedValues).sort()) stored[n] = json(getStoredValue(n));
	const entry = _memoEntry(tp, 'tableprocess');
	return {
		text: el.textContent.replace(/\s+/g, ' ').trim(),
		outputs,
		stored,
		payload: entry && entry.payloadHash === entry.hash ? json(entry.payload) : null,
		valid: tp.args.valid
	};
}

/** Change what the node reads: its last numeric input column (null when it has none). */
function changeInput(tp) {
	const cif = appConsts.tableProcessMap.get(tp.name).columnIdFields ?? {};
	// Not its own outputs (CollectColumns lists them among its column fields).
	const own = new Set([...Object.values(tp.args.out ?? {}), ...(tp.args.outColIds ?? [])]);
	const ids = [
		...(cif.scalar ?? []).map((f) => tp.args[f]),
		...(cif.array ?? []).flatMap((f) => tp.args[f] ?? [])
	].filter((id) => typeof id === 'number' && id >= 0 && !own.has(id));
	for (const id of [...ids].reverse()) {
		const col = getColumnById(id);
		const data = core.rawData.get(col?.data);
		if (!col || col.type !== 'number' || !Array.isArray(data)) continue;
		core.rawData.set(
			col.data,
			data.map((v, i) => (typeof v === 'number' ? v * 1.5 + (i % 3) : v))
		);
		col.rawDataVersion++;
		return 'input';
	}
	return null;
}

/** Counted across the suite: the guard is vacuous unless many nodes really were mid-compute. */
let midCompute = 0;

describe('a node destroyed mid-compute comes back with the result', () => {
	it('covers every registered table process', () => {
		expect(NAMES.length).toBeGreaterThan(30);
		expect(NAMES.filter((n) => !TP_SPECS.some((s) => s.name === n))).toEqual([]);
	});

	for (const name of NAMES) {
		it(`node ${name}`, async () => {
			Object.assign(core, freshCoreState());
			core.storedValues.demoSV1 = { staticValue: 12, source: 'manual' };
			core.storedValues.demoSV2 = { staticValue: 34, source: 'manual' };
			appState.view = 'canvas';
			memoClear();
			const spec = TP_SPECS.find((s) => s.name === name);
			const { tpId } = buildTPSpec(spec);
			const tp = core.tableProcesses.find((t) => t.id === tpId);

			const a = mountNode(tp);
			await settle();
			const changed = changeInput(tp);
			flushSync(); // the compute effect claims the new inputs and starts its run
			const before = _memoEntry(tp, 'tableprocess');
			if (before && before.hash && before.payloadHash !== before.hash) midCompute++;
			a.destroy(); // mid-compute
			const b = mountNode(tp);
			await settle();
			const remounted = observe(tp, b.target);
			b.destroy();
			await settle(2);

			// From scratch: nothing cached, the same state computed by a fresh instance.
			memoClear();
			const c = mountNode(tp);
			await settle();
			const fresh = observe(tp, c.target);
			c.destroy();

			expect(remounted.text, `${name} (${changed ?? 'no input'} changed): panel`).toBe(fresh.text);
			expect(remounted.outputs, `${name}: output columns`).toEqual(fresh.outputs);
			expect(remounted.payload, `${name}: memo payload`).toBe(fresh.payload);
			expect(remounted.stored, `${name}: stored values`).toEqual(fresh.stored);
			expect(remounted.valid, `${name}: valid`).toBe(fresh.valid);
		}, 60_000);
	}

	it('was not vacuous: many nodes were destroyed with a compute in flight', () => {
		expect(midCompute).toBeGreaterThanOrEqual(10);
	});
});
