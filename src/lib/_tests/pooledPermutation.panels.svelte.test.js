// @ts-nocheck
// The two panels that run their permutation tests themselves, with a progress readout:
// Fit waveform model (computeFit) and Fit trend ("Run permutation test", computeTrend).
// Mounted for real on a real core; with the worker gate shut the tests run on the main
// thread in yielding batches (the path before the pool), with it open they run through the
// pool (workers/pooledPermutation.js). Every output column, the node's warnings and the
// stats the panel shows must be identical at 1, 2, 4 and 7 workers with answers out of
// order; the progress readout still moves and ends cleared.
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import { flushSync, tick } from 'svelte';
import { core, appConsts, pushObj } from '$lib/core/core.svelte.js';
import { Column, getColumnById } from '$lib/core/Column.svelte';
import { loadProcesses } from '$test/processRegistry.js';
import { loadTableProcesses } from '$test/tableProcessRegistry.js';
import { mutationService } from '$lib/core/mutationService.js';
import { memoClear } from '$lib/core/computeMemo.js';
import { _setGateOverride } from '$lib/workers/workerGate.js';
import { _setWorkerPoolSize, pendingComputeTasks } from '$lib/workers/workerPool.js';
import { _setWholeTestLimit } from '$lib/workers/pooledPermutation.js';
import { uninstallLoopbackWorkers } from '$test/loopbackWorker.js';
import {
	ARRIVALS,
	answeredOutOfOrder,
	firstDifference,
	poolStats,
	startPool
} from '$test/parallelIdentity.js';
import TrendFit from '$lib/tableProcesses/TrendFit.svelte';
import FitFunction from '$lib/tableProcesses/FitFunction.svelte';

function wobble(i, k) {
	const v = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453;
	return v - Math.floor(v) - 0.5;
}
const N = 96;
const hours = Array.from({ length: N }, (_, i) => i * 0.5);
const SERIES = {
	rhythm: hours.map((h, i) => 3 + Math.cos((2 * Math.PI * h) / 24) + 0.5 * wobble(i, 1)),
	gappy: hours.map((h, i) => (i % 9 === 0 ? null : 2 + 0.05 * h + 0.6 * wobble(i, 2))),
	blank: hours.map(() => null),
	noise: hours.map((_, i) => wobble(i, 3)),
	late: hours.map((h, i) =>
		i < 40 ? null : 1 + Math.sin((2 * Math.PI * h) / 24) + 0.3 * wobble(i, 4)
	)
};

function numberColumn(name, values) {
	const c = new Column({ type: 'number' });
	c.name = name;
	core.rawData.set(c.id, values);
	c.data = c.id;
	pushObj(c);
	return c.id;
}

let xId;
let yIds;
let inputColumns;
beforeAll(async () => {
	appConsts.processMap = await loadProcesses();
	appConsts.tableProcessMap = await loadTableProcesses();
	core.data = [];
	core.rawData = new Map();
	core.tableProcesses = [];
	core.plots = [];
	xId = numberColumn('hours', hours);
	yIds = Object.entries(SERIES).map(([name, values]) => numberColumn(name, values));
	inputColumns = [...core.data];
});
afterAll(() => {
	uninstallLoopbackWorkers();
	_setWorkerPoolSize(null);
	_setGateOverride(null);
});
afterEach(() => {
	cleanup();
	_setGateOverride(null);
	_setWholeTestLimit(null);
});

/**
 * Until the panel shows no spinner and the pool has been idle for a while. Returns every
 * "N% complete" the readout showed on the way.
 */
async function settle(container) {
	const seen = [];
	let quiet = 0;
	for (let i = 0; i < 5000 && (quiet < 15 || i < 30); i++) {
		flushSync();
		await tick();
		const m = container.textContent.match(/(\d+)% complete/);
		if (m) seen.push(Number(m[1]));
		await new Promise((r) => setTimeout(r, 1));
		const busy = pendingComputeTasks() > 0 || !!container.querySelector('.spinner');
		quiet = busy ? 0 : quiet + 1;
	}
	return seen;
}

/** Every output column of the node by out-key, as plain arrays. */
function outputsOf(p) {
	// Sorted by key: a mounted node adds its residual and metric columns from microtasks, so
	// the order of the keys follows the timing of its first fit (main thread or worker, as it
	// did before the pool), not the values.
	const res = {};
	for (const key of Object.keys(p.args.out ?? {}).sort()) {
		const id = p.args.out[key];
		if (typeof id !== 'number' || id < 0) continue;
		res[key] = Array.from(getColumnById(id)?.getData() ?? []);
	}
	return res;
}

/**
 * Mount `Component` on a fresh node, run its permutation tests under `mode`, and return
 * what it produced. The inputs (and so their ids, which the out-keys carry) are the same
 * columns every time.
 */
async function runPanel(Component, name, args, mode, { clickRun = false } = {}) {
	memoClear();
	core.tableProcesses = [];
	core.data = [...inputColumns];
	await startPool(mode);
	const p = mutationService.addFreeTableProcess(name, {
		xIN: xId,
		yIN: [...yIds],
		out: {},
		...args
	});
	const { container } = render(Component, { props: { p } });
	let progressSeen = await settle(container);
	if (clickRun) {
		const btn = [...container.querySelectorAll('button')].find((b) =>
			/run permutation test/i.test(b.textContent)
		);
		expect(btn, 'no "Run permutation test" button').toBeTruthy();
		btn.click();
		progressSeen = await settle(container);
	}
	const out = {
		outputs: outputsOf(p),
		warnings: [...(p.warnings ?? [])],
		valid: p.args.valid,
		// The out-keys as the node holds them, and in the order their columns were created.
		outKeys: Object.keys(p.args.out ?? {}),
		creationOrder: Object.entries(p.args.out ?? {})
			.filter(([, id]) => typeof id === 'number' && id >= 0)
			.sort((a, b) => a[1] - b[1])
			.map(([key]) => key),
		// The numbers the panel shows (p-values, R squared, the spinner gone).
		text: container.textContent.replace(/\s+/g, ' ').trim(),
		stats: poolStats(),
		progressSeen
	};
	cleanup();
	_setGateOverride('off');
	return out;
}

const POOLED = [
	{ pool: 1, arrival: 'inOrder' },
	{ pool: 2, arrival: 'reversed' },
	{ pool: 4, arrival: 'scattered' },
	{ pool: 7, arrival: 'reversed' }
];

async function expectPanelIdentical(Component, name, args, opts) {
	// 96 points x 120 permutations = 11,520 point-refits; with the limit at 8,000 the full
	// series are cut into chunks and the shorter `late` (56 points) runs whole in one task.
	_setWholeTestLimit(8000);
	const serial = await runPanel(Component, name, args, { gate: 'off' }, opts);
	expect(serial.stats.posted, 'the reference must not use a worker').toEqual([]);
	// The reference really ran tests: a null distribution per series that can be fitted.
	const nulls = Object.entries(serial.outputs).filter(([k]) => k.startsWith('permstats_'));
	expect(nulls.filter(([, v]) => v.length > 0).length).toBeGreaterThanOrEqual(3);
	let sawOutOfOrder = false;
	for (const { pool, arrival } of POOLED) {
		const label = `${name} / ${pool} worker(s) / ${arrival}`;
		const got = await runPanel(
			Component,
			name,
			args,
			{ gate: 'on', pool, replyDelay: ARRIVALS[arrival] },
			opts
		);
		expect(
			got.stats.posted.filter((n) => n === 'permutation.chunk').length,
			`${label}: the tests did not go to the pool`
		).toBeGreaterThan(0);
		expect(firstDifference(serial.outputs, got.outputs), `${label}: output columns`).toBeNull();
		expect(got.warnings, `${label}: warnings`).toEqual(serial.warnings);
		expect(got.valid).toBe(serial.valid);
		expect(got.text, `${label}: panel text`).toBe(serial.text);
		// A mounted node can have a superseded run finishing its task beside the current one.
		expect(got.stats.maxInFlight).toBeLessThanOrEqual(2 * pool);
		sawOutOfOrder ||= answeredOutOfOrder(got.stats);
		// The readout was shown, never went backwards, and is gone at the end.
		expect(got.progressSeen.length, `${label}: no progress shown`).toBeGreaterThan(0);
		expect([...got.progressSeen].sort((a, b) => a - b)).toEqual(got.progressSeen);
		expect(got.text).not.toMatch(/% complete/);
	}
	expect(sawOutOfOrder).toBe(true);
	return serial;
}

const PERM = {
	permuteTest: true,
	autoPermutations: false,
	nPermutations: 120,
	permutationSeed: 7,
	permutationStatistic: 'rSquared'
};

describe('panels that run their own permutation tests: pooled equals main-thread', () => {
	it('Fit trend, linear: "Run permutation test"', { timeout: 30_000 }, async () => {
		await expectPanelIdentical(
			TrendFit,
			'TrendFit',
			{ model: 'linear', ...PERM },
			{ clickRun: true }
		);
	});

	it('Fit trend, polynomial, rmse', { timeout: 30_000 }, async () => {
		await expectPanelIdentical(
			TrendFit,
			'TrendFit',
			{ model: 'polynomial', polyDegree: 3, ...PERM, permutationStatistic: 'rmse' },
			{ clickRun: true }
		);
	});

	it('Fit waveform model, cosinor', { timeout: 30_000 }, async () => {
		await expectPanelIdentical(FitFunction, 'FitFunction', {
			model: 'cosinor',
			useFixedPeriod: true,
			fixedPeriod: 24,
			...PERM
		});
	});

	it('Fit waveform model, cosinor, block scheme', { timeout: 30_000 }, async () => {
		await expectPanelIdentical(FitFunction, 'FitFunction', {
			model: 'cosinor',
			useFixedPeriod: true,
			fixedPeriod: 12,
			...PERM,
			permutationScheme: 'block'
		});
	});
});

// The same panels from an OLDER checkout's sources (see oldSources.parallelIdentity for how
// to make the folder; skipped without ANCIR_OLD_NODES): with the worker gate open in both,
// the pooled panel creates its output columns in the same order (so they get the same
// ids), and writes the same values, as the panel that ran its tests on the main thread.
const OLD_DIR = (process.env.ANCIR_OLD_NODES ?? '').replace(/^\.?\//, '').replace(/\/$/, '');
describe.skipIf(!OLD_DIR)('old panel sources against the pooled panels', () => {
	const PANELS = [
		['TrendFit', TrendFit, { model: 'linear', ...PERM }, { clickRun: true }],
		[
			'FitFunction',
			FitFunction,
			{ model: 'cosinor', useFixedPeriod: true, fixedPeriod: 24, ...PERM },
			{}
		]
	];
	for (const [name, Current, args, opts] of PANELS) {
		it(name, { timeout: 60_000 }, async () => {
			const Old = (await import(/* @vite-ignore */ `/${OLD_DIR}/${name}.svelte`)).default;
			for (const mode of [{ gate: 'off' }, { gate: 'on', pool: 4 }, { gate: 'on', pool: 1 }]) {
				const old = await runPanel(Old, name, args, mode, opts);
				const now = await runPanel(Current, name, args, mode, opts);
				const label = `${name}, gate ${mode.gate}, ${mode.pool ?? 0} worker(s)`;
				expect(now.outKeys, `${label}: out-key order`).toEqual(old.outKeys);
				expect(now.creationOrder, `${label}: column creation order`).toEqual(old.creationOrder);
				expect(firstDifference(old.outputs, now.outputs), `${label}: outputs`).toBeNull();
				expect(now.warnings, label).toEqual(old.warnings);
				expect(now.text, label).toBe(old.text);
			}
		});
	}
});
