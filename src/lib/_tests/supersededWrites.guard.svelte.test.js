// @ts-nocheck
// Guard: an analysis run that a newer run has superseded writes no output column, and an
// analysis is computed once when it is created. For EVERY registered table process (from the
// registry, not a hand list), so a new async node without the protection fails here.
//
// THE FAULTS (2026-12-25, both seen in the app; e2e path: tests/e2e/superseded-compute.spec.js)
//
// 1. Several nodes write their output columns inside their async compute function, before the
//    compute runner (core/asyncCompute.js) can check the run is still wanted. `isStale` stopped
//    a superseded run at its next worker task, but nothing asked again after the last one, so an
//    older run that finished last left its numbers in the columns under the newer panel. The
//    check is stopIfSuperseded (workers/pooledTasks.js), called right before the writes.
// 2. The TableProcess constructor computes a node created already wired, and so did the
//    component mounted for it: every fit ran twice. In the app the constructor now leaves it to
//    the mounted instance (core/computeOwners.svelte.js, registerComputeHost).
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { flushSync, tick, mount, unmount } from 'svelte';
import { core, appConsts, appState, freshCoreState } from '$lib/core/core.svelte.js';
import { getColumnById } from '$lib/core/Column.svelte';
import { memoClear } from '$lib/core/computeMemo.js';
import { _resetComputeOwners, registerComputeHost } from '$lib/core/computeOwners.svelte.js';
import { isSuperseded } from '$lib/workers/pooledTasks.js';
import { _setGateOverride } from '$lib/workers/workerGate.js';
import { _setWorkerPoolSize, pendingComputeTasks } from '$lib/workers/workerPool.js';
import { loadProcesses } from '$test/processRegistry.js';
import { loadPlots } from '$test/plotRegistry.js';
import { loadTableProcesses } from '$test/tableProcessRegistry.js';
import {
	installLoopbackWorkers,
	loopbackStats,
	uninstallLoopbackWorkers
} from '$test/loopbackWorker.js';
import { firstDifference, outputsOf } from '$test/parallelIdentity.js';
import { TP_SPECS, buildTPSpec } from '$lib/_demos/nodeCatalog.js';

appConsts.tableProcessMap = await loadTableProcesses();
const NAMES = [...appConsts.tableProcessMap.keys()].sort();

// The nodes known to write after an await. The first suite finds them by running every node, so
// the list is only the floor that keeps the guard from passing by testing nothing.
const LATE_WRITERS = [
	'Cosinor',
	'DoubleLogistic',
	'FitFunction',
	'MovingAnalysis',
	'RhythmicityAnalysis',
	'SmoothedData',
	'TrendFit'
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Until no worker task is in flight and none has been for several ticks. */
async function settle() {
	for (let quiet = 0, i = 0; i < 3000 && quiet < 8; i++) {
		flushSync();
		await tick();
		await sleep(4);
		quiet = pendingComputeTasks() === 0 ? quiet + 1 : 0;
	}
	flushSync();
}

beforeAll(async () => {
	appConsts.processMap = await loadProcesses();
	appConsts.plotMap = await loadPlots();
});
afterEach(() => {
	document.body.innerHTML = '';
	_resetComputeOwners();
	_setGateOverride(null);
	vi.restoreAllMocks();
});
afterAll(() => {
	uninstallLoopbackWorkers();
	_setWorkerPoolSize(null);
});

/** The node's catalogue instance in a fresh session, its first compute over. */
async function build(name, perm = false) {
	Object.assign(core, freshCoreState());
	core.storedValues.demoSV1 = { staticValue: 12, source: 'manual' };
	core.storedValues.demoSV2 = { staticValue: 34, source: 'manual' };
	appState.view = 'canvas';
	memoClear();
	_setGateOverride('off');
	const { tpId } = buildTPSpec(TP_SPECS.find((s) => s.name === name));
	const tp = core.tableProcesses.find((t) => t.id === tpId);
	if (perm) {
		Object.assign(tp.args, { permuteTest: true, autoPermutations: false, nPermutations: 19 });
	}
	await settle();
	return tp;
}

/** Workers for the run under test: enough that every task a node has ready is posted at once. */
async function startWorkers(replyDelay = null) {
	_setWorkerPoolSize(64);
	await installLoopbackWorkers({ replyDelay });
	_setGateOverride('on');
}

function mountNode(tp) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const inst = mount(appConsts.tableProcessMap.get(tp.name).component, {
		target,
		props: { p: tp }
	});
	return () => {
		unmount(inst);
		target.remove();
	};
}

/** Change the node's last numeric input column (as an upstream edit does). */
function changeInput(tp, by) {
	const cif = appConsts.tableProcessMap.get(tp.name).columnIdFields ?? {};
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
			data.map((v, i) => (typeof v === 'number' ? v * by + (i % 3) : v))
		);
		col.rawDataVersion++;
		return true;
	}
	return false;
}

/** The catalogue instance, and again with its permutation test on when it has one. */
const VARIANTS = NAMES.flatMap((name) => {
	const has = 'permuteTest' in Object.fromEntries(appConsts.tableProcessMap.get(name).defaults);
	return (has ? [false, true] : [false]).map((perm) => [name, perm]);
});
const label = (name, perm) => `${name}${perm ? ' (permutation test)' : ''}`;

/** The outputs by key, sorted, with the input ids in the keys replaced by their position. */
function comparable(tp) {
	const cif = appConsts.tableProcessMap.get(tp.name).columnIdFields ?? {};
	const ids = [...(cif.scalar ?? []), ...(cif.array ?? [])].flatMap((f) => tp.args[f] ?? []);
	const key = (k) =>
		k.replace(/\d+/g, (n) => (ids.includes(Number(n)) ? `#${ids.indexOf(+n)}` : n));
	const entries = Object.entries(outputsOf(tp)).map(([k, v]) => [key(k), v]);
	return Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : 1)));
}

describe('a superseded run writes nothing', () => {
	const late = new Set();

	it('covers every registered table process', () => {
		expect(NAMES.length).toBeGreaterThan(30);
		expect(NAMES.filter((n) => !TP_SPECS.some((s) => s.name === n))).toEqual([]);
	});

	for (const [name, perm] of VARIANTS) {
		for (const gate of ['on', 'off']) {
			it(`${label(name, perm)}, ${gate === 'on' ? 'in the workers' : 'on the main thread'}`, async () => {
				const entry = appConsts.tableProcessMap.get(name);
				/** One run on changed inputs; `isStale` is given how many answers have arrived. */
				const run = async (isStale) => {
					const tp = await build(name, perm);
					changeInput(tp, 1.5);
					await startWorkers();
					_setGateOverride(gate);
					const work = entry.func?.(tp.args, { isStale });
					const atReturn = outputsOf(tp); // what a synchronous compute wrote
					let error = null;
					await Promise.resolve(work).catch((e) => (error = e));
					await settle();
					const written = firstDifference(atReturn, outputsOf(tp));
					return { error, written, answered: loopbackStats.answered.length };
				};

				const wanted = await run(() => false);
				expect(wanted.error).toBeNull();
				if (wanted.written === null) return; // it wrote before anything could supersede it
				late.add(name);

				// Superseded at the last possible moment: when its last answer is in (or, with no
				// worker, as soon as it has let go of the main thread).
				let returned = false;
				queueMicrotask(() => (returned = true));
				const stale = await run(() =>
					wanted.answered > 0 ? loopbackStats.answered.length >= wanted.answered : returned
				);
				expect(stale.written, `${name} wrote its outputs after it was superseded`).toBeNull();
				expect(isSuperseded(stale.error), String(stale.error)).toBe(true);
				expect(stale.answered).toBe(wanted.answered);
			}, 60_000);
		}
	}

	it('was not vacuous: the nodes that write after an await were found', () => {
		expect([...late].sort()).toEqual(expect.arrayContaining(LATE_WRITERS));
	});
});

describe('two changes in quick succession, the older run finishing last', () => {
	let overlapped = 0;

	for (const [name, perm] of VARIANTS) {
		it(`${label(name, perm)}: the output columns hold the newer result`, async () => {
			const tp = await build(name, perm);
			let slow = false;
			await startWorkers(() => (slow ? 120 : 0));
			const destroy = mountNode(tp);
			await settle();

			slow = true;
			changeInput(tp, 1.5);
			flushSync();
			await sleep(15); // the deferred run starts and posts its tasks
			const older = loopbackStats.posted.length;
			slow = false;
			changeInput(tp, 0.4);
			await settle();
			if (older > 0 && loopbackStats.posted.length > older) overlapped++;
			const got = outputsOf(tp);
			destroy();

			// The same final inputs, computed with nothing else in flight.
			memoClear();
			const again = mountNode(tp);
			await settle();
			again();
			expect(firstDifference(outputsOf(tp), got), `${name}: output columns`).toBeNull();
		}, 60_000);
	}

	it('was not vacuous: runs really did overlap', () => {
		expect(overlapped).toBeGreaterThanOrEqual(LATE_WRITERS.length);
	});

	// "Run the test again" and a changed y selection go through computeTrend, a second path of
	// Trend Fit's component that writes the columns itself.
	it('Trend Fit, its permutation test started by a new y: also the newer result', async () => {
		const tp = await build('TrendFit', true);
		const other = core.data.find(
			(c) =>
				c.type === 'number' &&
				!Object.values(tp.args.out).includes(c.id) &&
				!tp.args.yIN.includes(c.id)
		);
		let slow = false;
		await startWorkers(() => (slow ? 120 : 0));
		const destroy = mountNode(tp);
		await settle();
		slow = true;
		tp.args.yIN = [other ? other.id : tp.args.xIN];
		flushSync();
		await sleep(15);
		slow = false;
		tp.args.polyDegree = 2;
		tp.args.model = 'polynomial';
		await settle();
		const got = outputsOf(tp);
		destroy();
		memoClear();
		const again = mountNode(tp);
		await settle();
		again();
		for (const [k, v] of Object.entries(got)) {
			if (k.startsWith('permstats_')) continue;
			expect(firstDifference(outputsOf(tp)[k], v), k).toBeNull();
		}
	}, 60_000);
});

describe('what still publishes, and what a session load drops', () => {
	/** A mounted Cosinor whose worker answers wait `slow.ms`. */
	async function cosinor() {
		const tp = await build('Cosinor');
		Object.assign(tp.args, { useFixedPeriod: true, fixedPeriod: 24 });
		const slow = { ms: 0 };
		await startWorkers(() => slow.ms);
		const destroy = mountNode(tp);
		await settle();
		return { tp, slow, destroy };
	}
	const set = async (tp, period) => {
		tp.args.fixedPeriod = period;
		flushSync();
		await sleep(15);
	};

	it('a setting changed and changed back: the columns hold the result for it', async () => {
		const { tp, slow, destroy } = await cosinor();
		const at24 = outputsOf(tp);
		await set(tp, 20);
		await settle();
		expect(firstDifference(at24, outputsOf(tp))).not.toBeNull();
		slow.ms = 120;
		await set(tp, 24); // answers last
		slow.ms = 60;
		await set(tp, 22);
		slow.ms = 0;
		await set(tp, 24);
		await settle();
		expect(firstDifference(at24, outputsOf(tp))).toBeNull();
		destroy();
	});

	it('the only run for its inputs publishes although its panel is gone', async () => {
		const { tp, slow, destroy } = await cosinor();
		const at24 = outputsOf(tp);
		await set(tp, 20);
		await settle();
		slow.ms = 60;
		await set(tp, 24);
		destroy();
		await settle();
		expect(firstDifference(at24, outputsOf(tp))).toBeNull();
	});

	it('a session loaded mid-compute (the memo is cleared): the old run writes nothing', async () => {
		const { tp, slow, destroy } = await cosinor();
		slow.ms = 60;
		await set(tp, 20);
		destroy();
		memoClear();
		const before = outputsOf(tp);
		await settle();
		expect(firstDifference(before, outputsOf(tp))).toBeNull();
	});
});

describe('a node created in the app is computed once, by its mounted instance', () => {
	let counted = 0;

	for (const name of NAMES) {
		it(`node ${name}`, async () => {
			// Reference: the constructor and the component both compute, as before.
			const ref = await build(name);
			const refDestroy = mountNode(ref);
			await settle();
			const expected = comparable(ref);
			refDestroy();

			// One compute of these inputs, in worker tasks.
			await startWorkers();
			await appConsts.tableProcessMap.get(name).func?.(ref.args, {});
			await settle();
			const once = loopbackStats.posted.length;

			const release = registerComputeHost();
			try {
				Object.assign(core, freshCoreState());
				core.storedValues.demoSV1 = { staticValue: 12, source: 'manual' };
				core.storedValues.demoSV2 = { staticValue: 34, source: 'manual' };
				memoClear();
				await startWorkers();
				const { tpId } = buildTPSpec(TP_SPECS.find((s) => s.name === name));
				const tp = core.tableProcesses.find((t) => t.id === tpId);
				expect(loopbackStats.posted, 'the constructor computed').toEqual([]);
				const destroy = mountNode(tp);
				await settle();
				expect(loopbackStats.posted.length, 'worker tasks for one creation').toBe(once);
				if (once > 0) counted++;
				expect(firstDifference(expected, comparable(tp)), `${name}: output columns`).toBeNull();
				destroy();
			} finally {
				release();
			}
		}, 60_000);
	}

	it('was not vacuous: the nodes that use the workers were counted', () => {
		expect(counted).toBeGreaterThanOrEqual(LATE_WRITERS.length);
	});
});
