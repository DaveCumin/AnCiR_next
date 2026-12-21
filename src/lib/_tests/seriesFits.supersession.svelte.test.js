// @ts-nocheck
// What a multi-series node does around its pooled fits (workers/pooledTasks.js) when the
// run does not simply succeed: a task that fails, a run superseded or cancelled midway, a
// pool that cannot start, a worker that dies. The error must be the one the serial loop
// reported, a stale run must write nothing and stop sending work, and with no workers the
// answer must still be the serial one.
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { appConsts } from '$lib/core/core.svelte.js';
import { createComputeRunner } from '$lib/core/asyncCompute.js';
import { nodeMemo } from '$lib/core/computeMemo.js';
import { _setGateOverride } from '$lib/workers/workerGate.js';
import { _setWorkerPoolSize, _workersUnavailableReason } from '$lib/workers/workerPool.js';
import { loadProcesses } from '$test/processRegistry.js';
import { loadTableProcesses } from '$test/tableProcessRegistry.js';
import { uninstallLoopbackWorkers } from '$test/loopbackWorker.js';
import {
	buildInputs,
	firstDifference,
	makeNode,
	outputsOf,
	poolStats,
	runNodeOnce,
	settle,
	startPool
} from '$test/parallelIdentity.js';

let inputs;
beforeAll(async () => {
	appConsts.processMap = await loadProcesses();
	appConsts.tableProcessMap = await loadTableProcesses();
	inputs = buildInputs();
});
afterAll(() => {
	uninstallLoopbackWorkers();
	_setWorkerPoolSize(null);
	_setGateOverride(null);
});
afterEach(() => _setGateOverride(null));

const FIXED = { useFixedPeriod: true, fixedPeriod: 24, Ncurves: 1 };
// Eight series that are all fitted, so task number n (in posting order) is series n.
const EIGHT = ['full0', 'full1', 'full2', 'full3', 'full4', 'full5', 'noise', 'negative'];
const eight = () => ({ x: inputs.x, yIN: EIGHT.map((n) => inputs.ys[n].id) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

describe('a task that fails', () => {
	const NODES = [
		['Cosinor', FIXED],
		['TrendFit', { model: 'linear' }],
		['DoubleLogistic', { fixPeriod: true, fixedPeriod: 24 }],
		['FitFunction', { model: 'cosinor', useFixedPeriod: true, fixedPeriod: 24 }],
		['RhythmicityAnalysis', { analysis: 'periodogram' }]
	];
	for (const [name, params] of NODES) {
		it(
			`${name}: the error is the lowest-numbered failing series', as in the serial loop`,
			{ timeout: 30_000 },
			async () => {
				// Series 2 and series 5 both fail; series 5's failure arrives long before series 2's.
				const failTask = (seq) =>
					seq === 2 ? 'series two failed' : seq === 5 ? 'series five' : null;
				const replyDelay = (seq) => (seq === 2 ? 40 : 1);
				// One worker: the tasks go one at a time in series order, as the serial loop sent them.
				const serial = await runNodeOnce(name, params, eight(), { gate: 'on', pool: 1, failTask });
				expect(serial.error?.message).toBe('series two failed');
				for (const pool of [2, 4, 7]) {
					const { entry, tp } = await makeNode(name, params, eight());
					const before = outputsOf(tp);
					await startPool({ gate: 'on', pool, failTask, replyDelay });
					let error = null;
					try {
						await entry.func(tp.args, {});
					} catch (e) {
						error = e;
					}
					await settle();
					expect(error, `${pool} workers`).toBeInstanceOf(Error);
					expect(error.message, `${pool} workers`).toBe(serial.error.message);
					expect(error.name).toBe(serial.error.name);
					// Series 5 really did fail first on the clock.
					const { answered } = poolStats();
					// (Not checked for Double Logistic: the loopback worker computes each slow fit
					// inside postMessage, which outlasts the delay.)
					if (pool > 2 && name !== 'DoubleLogistic') {
						expect(answered.indexOf(5)).toBeLessThan(answered.indexOf(2));
					}
					// Nothing was written by the failed run.
					expect(firstDifference(before, outputsOf(tp)), `${pool} workers: outputs`).toBeNull();
				}
			}
		);
	}

	it('Smooth Data: a failed series is skipped with the others unchanged, as before', async () => {
		const failTask = (seq) => (seq === 2 ? 'series two failed' : null);
		const serial = await runNodeOnce('SmoothedData', {}, eight(), {
			gate: 'on',
			pool: 1,
			failTask
		});
		expect(serial.error).toBeNull();
		const got = await runNodeOnce('SmoothedData', {}, eight(), {
			gate: 'on',
			pool: 4,
			failTask,
			replyDelay: (seq) => 12 - (seq % 6) * 2
		});
		expect(got.error).toBeNull();
		expect(firstDifference(serial.value, got.value)).toBeNull();
		expect(firstDifference(serial.outputs, got.outputs)).toBeNull();
		// The failed series has no result; its neighbours do.
		const failedId = inputs.ys.full2.id;
		expect(got.value[0].y_results[failedId]).toBeUndefined();
		expect(Object.keys(got.value[0].y_results)).toHaveLength(7);
	});
});

describe('a run superseded midway', () => {
	it(
		'is dropped: no commit, nothing written, its unsent tasks never sent; the newer run is the serial answer',
		{ timeout: 30_000 },
		async () => {
			// The answer for the newer inputs alone, on the main thread.
			const reference = await runNodeOnce('Cosinor', { ...FIXED, fixedPeriod: 12 }, eight(), {
				gate: 'off'
			});

			const { entry, tp } = await makeNode('Cosinor', FIXED, eight());
			const before = outputsOf(tp);
			await startPool({ gate: 'on', pool: 2, replyDelay: () => 8 });
			const memo = nodeMemo(tp, 'tableprocess');
			const runner = createComputeRunner({ memo, label: 'test' });
			const commits = [];
			let atStale = null;
			const work = (ctx) => entry.func(tp.args, ctx);

			const first = runner.run('period-24', work, (v) => commits.push(['first', v]));
			first.then(() => (atStale = { outputs: outputsOf(tp), posted: poolStats().posted.length }));
			// Let the first run send its first tasks, then change the inputs.
			await sleep(12);
			expect(poolStats().posted.length).toBeGreaterThan(0);
			expect(poolStats().posted.length).toBeLessThan(8);
			tp.args.fixedPeriod = 12;
			const second = runner.run('period-12', work, (v) => commits.push(['second', v]));

			expect(await first).toBe('stale');
			// When the first run ended it had written nothing, and had not sent all 8 fits.
			expect(firstDifference(before, atStale.outputs)).toBeNull();
			expect(atStale.posted).toBeLessThan(8 + 8);
			expect(await second).toBe('ok');
			await settle();

			expect(commits.map((c) => c[0])).toEqual(['second']);
			expect(firstDifference(reference.value, commits[0][1])).toBeNull();
			expect(
				firstDifference(Object.values(reference.outputs), Object.values(outputsOf(tp)))
			).toBeNull();
			// 8 fits for the second run, and fewer than 8 for the first.
			const { posted, maxInFlight } = poolStats();
			expect(posted.length).toBeGreaterThanOrEqual(8);
			expect(posted.length).toBeLessThan(16);
			expect(maxInFlight).toBeLessThanOrEqual(4);
		}
	);

	it('cancelled with no newer run: no commit, no error, nothing written, no more tasks sent', async () => {
		const { entry, tp } = await makeNode('Cosinor', FIXED, eight());
		const before = outputsOf(tp);
		await startPool({ gate: 'on', pool: 2, replyDelay: () => 8 });
		const errors = [];
		let busy = null;
		const runner = createComputeRunner({
			label: 'test',
			setBusy: (v) => (busy = v),
			setError: (m) => m && errors.push(m)
		});
		let committed = false;
		const run = runner.run(
			null,
			(ctx) => entry.func(tp.args, ctx),
			() => (committed = true)
		);
		await sleep(12);
		runner.cancel();
		expect(busy).toBe(false);
		expect(await run).toBe('stale');
		await settle();
		expect(committed).toBe(false);
		expect(errors).toEqual([]);
		expect(poolStats().posted.length).toBeLessThan(8);
		expect(firstDifference(before, outputsOf(tp))).toBeNull();
	});

	it('a run that joined the superseded one is told it is stale, not that it failed', async () => {
		const { entry, tp } = await makeNode('Cosinor', FIXED, eight());
		await startPool({ gate: 'on', pool: 2, replyDelay: () => 8 });
		const memo = nodeMemo(tp, 'tableprocess');
		const errorsB = [];
		const a = createComputeRunner({ memo, label: 'a' });
		const b = createComputeRunner({ memo, label: 'b', setError: (m) => m && errorsB.push(m) });
		const work = (ctx) => entry.func(tp.args, ctx);
		const runA = a.run('h1', work, () => {});
		const runB = b.run('h1', work, () => {}); // joins A's run
		await sleep(12);
		tp.args.fixedPeriod = 12;
		const runA2 = a.run('h2', work, () => {});
		expect(await runA).toBe('stale');
		expect(await runB).toBe('stale');
		expect(await runA2).toBe('ok');
		expect(errorsB).toEqual([]);
		await settle();
	});
});

// Proven (it sent `ready`), then it crashes on every task it is given.
let made = 0;
class DyingWorker {
	constructor() {
		this.n = made++;
		this.onmessage = null;
		this.onerror = null;
		setTimeout(() => this.onmessage?.({ data: { ready: true } }), 0);
	}
	postMessage() {
		setTimeout(() => this.onerror?.({ message: 'worker died' }), 3 - (this.n % 3));
	}
	terminate() {}
}

describe('no usable workers', () => {
	const params = FIXED;
	const mixed = () => ({
		x: inputs.x,
		yIN: ['full0', 'blank', 'full1', 'short', 'two', 'flat', 'full2'].map((n) => inputs.ys[n].id)
	});

	it('workers cannot be created: every fit runs on the main thread, same answer', async () => {
		const serial = await runNodeOnce('Cosinor', params, mixed(), { gate: 'off' });
		const got = await runNodeOnce('Cosinor', params, mixed(), {
			gate: 'on',
			factory: () => {
				throw new Error('no workers here');
			}
		});
		expect(_workersUnavailableReason()).toMatch(/no workers here/);
		expect(got.error).toBeNull();
		expect(firstDifference(serial.value, got.value)).toBeNull();
		expect(firstDifference(serial.outputs, got.outputs)).toBeNull();
	});

	it('a worker that dies mid-run: its tasks run on the main thread, same answer', async () => {
		const serial = await runNodeOnce('Cosinor', params, mixed(), { gate: 'off' });
		made = 0;
		const got = await runNodeOnce('Cosinor', params, mixed(), {
			gate: 'on',
			pool: 3,
			factory: () => new DyingWorker()
		});
		expect(made).toBeGreaterThan(3);
		expect(got.error).toBeNull();
		expect(firstDifference(serial.value, got.value)).toBeNull();
		expect(firstDifference(serial.outputs, got.outputs)).toBeNull();
	});
});
