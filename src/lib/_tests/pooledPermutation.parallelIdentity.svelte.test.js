// @ts-nocheck
// The fit nodes' permutation tests through the worker pool (workers/pooledPermutation.js)
// give the serial test's result: the p-value, the observed statistic and EVERY permuted
// statistic by Object.is, the warnings, every output column. Each node is run on the main
// thread (the reference: fitPermutationPValue, one series after another) and through the
// pool at 1, 2, 4 and 7 workers with the workers answering in order, reversed and
// scattered. Plus a failing chunk, a superseded run and no workers.
// (utils/permutationTest.chunks.test.js proves the chunking itself, shuffle by shuffle.)
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import { appConsts } from '$lib/core/core.svelte.js';
import { createComputeRunner } from '$lib/core/asyncCompute.js';
import { nodeMemo } from '$lib/core/computeMemo.js';
import { _setGateOverride } from '$lib/workers/workerGate.js';
import { _setWorkerPoolSize } from '$lib/workers/workerPool.js';
import { _setWholeTestLimit } from '$lib/workers/pooledPermutation.js';
import { loadProcesses } from '$test/processRegistry.js';
import { loadTableProcesses } from '$test/tableProcessRegistry.js';
import { uninstallLoopbackWorkers } from '$test/loopbackWorker.js';
import {
	ARRIVALS,
	answeredOutOfOrder,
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
let hadWorker;
beforeAll(async () => {
	appConsts.processMap = await loadProcesses();
	appConsts.tableProcessMap = await loadTableProcesses();
	inputs = buildInputs();
	hadWorker = 'Worker' in globalThis;
	if (!hadWorker) globalThis.Worker = class {};
});
afterAll(() => {
	uninstallLoopbackWorkers();
	_setWorkerPoolSize(null);
	_setGateOverride(null);
	if (!hadWorker) delete globalThis.Worker;
});
afterEach(() => {
	_setGateOverride(null);
	_setWholeTestLimit(null);
});

const SETS = {
	mixed: ['full0', 'blank', 'full1', 'short', 'two', 'flat', 'noise'],
	one: ['noise'],
	noneValid: ['blank', 'two'],
	none: []
};
const run = (setName) => ({ x: inputs.x, yIN: SETS[setName].map((n) => inputs.ys[n].id) });
// The per-series null-distribution columns a mounted Fit waveform model adds for itself.
const seedOut = (args) => args.yIN.map((yId) => `permstats_${yId}`);

const POOLED = [
	{ pool: 1, arrival: 'inOrder' },
	{ pool: 2, arrival: 'reversed' },
	{ pool: 4, arrival: 'reversed' },
	{ pool: 4, arrival: 'scattered' },
	{ pool: 7, arrival: 'reversed' }
];

/** Every permuted statistic in a node's returned result, in order (for counting). */
function permutedStatsIn(value) {
	const found = [];
	const walk = (v) => {
		if (!v || typeof v !== 'object') return;
		if (Array.isArray(v)) return v.forEach(walk);
		for (const [k, child] of Object.entries(v)) {
			if ((k === 'permStats' || k === 'permutedStats') && Array.isArray(child))
				found.push(...child);
			else walk(child);
		}
	};
	walk(value);
	return found;
}

async function expectIdentical(name, params, setName, { gate = 'on', pooled = POOLED } = {}) {
	const serial = await runNodeOnce(name, params, run(setName), { gate: 'off', seedOut });
	expect(serial.error, `serial run failed: ${serial.error?.message}`).toBeNull();
	expect(serial.stats.posted).toEqual([]);
	let sawOutOfOrder = false;
	let chunkTasks = 0;
	for (const { pool, arrival } of pooled) {
		const label = `${name} / ${setName} / ${pool} worker(s) / ${arrival}`;
		const got = await runNodeOnce(name, params, run(setName), {
			gate,
			pool,
			seedOut,
			replyDelay: ARRIVALS[arrival]
		});
		expect(got.error, `${label}: ${got.error?.message}`).toBeNull();
		expect(firstDifference(serial.value, got.value), `${label}: returned result`).toBeNull();
		expect(firstDifference(serial.outputs, got.outputs), `${label}: output columns`).toBeNull();
		expect(got.stats.maxInFlight, label).toBeLessThanOrEqual(pool);
		sawOutOfOrder ||= answeredOutOfOrder(got.stats);
		chunkTasks = Math.max(
			chunkTasks,
			got.stats.posted.filter((n) => n === 'permutation.chunk').length
		);
	}
	return { serial, sawOutOfOrder, chunkTasks };
}

const PERM = {
	permuteTest: true,
	autoPermutations: false,
	nPermutations: 60,
	permutationSeed: 4321
};
const CASES = [
	['Cosinor', 'fixed period, shuffle', { useFixedPeriod: true, fixedPeriod: 24, ...PERM }, 60],
	[
		'Cosinor',
		'fixed period, block scheme, rmse',
		{
			useFixedPeriod: true,
			fixedPeriod: 24,
			...PERM,
			permutationScheme: 'block',
			permutationStatistic: 'rmse'
		},
		60
	],
	[
		'Cosinor',
		'free period',
		{ useFixedPeriod: false, minPeriod: 18, maxPeriod: 30, Ncurves: 1, ...PERM, nPermutations: 40 },
		40
	],
	[
		'FitFunction',
		'cosinor model',
		{ model: 'cosinor', useFixedPeriod: true, fixedPeriod: 24, ...PERM },
		60
	],
	[
		'DoubleLogistic',
		'fixed period',
		{ fixPeriod: true, fixedPeriod: 24, ...PERM, nPermutations: 4 },
		4
	]
];

describe('permutation tests: the pooled result is the serial result', () => {
	for (const [name, label, params, nPerm] of CASES) {
		const slow = name === 'DoubleLogistic';
		describe(`${name} (${label})`, () => {
			it('mixed series, every fit and test sent to the pool', { timeout: 30_000 }, async () => {
				// Every test cut into chunks (a small closed-form test would otherwise run whole).
				_setWholeTestLimit(0);
				const { serial, sawOutOfOrder, chunkTasks } = await expectIdentical(
					name,
					params,
					slow ? 'one' : 'mixed',
					slow
						? {
								pooled: [
									{ pool: 2, arrival: 'reversed' },
									{ pool: 4, arrival: 'scattered' }
								]
							}
						: {}
				);
				// Real tests were compared: a whole null distribution per fitted series.
				const stats = permutedStatsIn(serial.value);
				expect(stats.length).toBeGreaterThanOrEqual(nPerm);
				expect(stats.length % nPerm).toBe(0);
				expect(stats.every(Number.isFinite)).toBe(true);
				// The test was cut into several chunks, answered out of order.
				expect(chunkTasks).toBeGreaterThanOrEqual(Math.min(nPerm, 4));
				// (Not for Double Logistic: the loopback worker computes each slow fit inside
				// postMessage, which outlasts the reply delays.)
				if (!slow) expect(sawOutOfOrder).toBe(true);
			});

			if (!slow) {
				it(
					'the real gate: a short series is fitted here and tested in the pool',
					{ timeout: 30_000 },
					async () => {
						await expectIdentical(name, params, 'mixed', {
							gate: null,
							pooled: [
								{ pool: 2, arrival: 'reversed' },
								{ pool: 4, arrival: 'scattered' }
							]
						});
					}
				);

				it('one series, none that can be fitted, none at all', { timeout: 30_000 }, async () => {
					const few = [
						{ pool: 1, arrival: 'inOrder' },
						{ pool: 7, arrival: 'reversed' }
					];
					await expectIdentical(name, params, 'one', { pooled: few });
					await expectIdentical(name, params, 'noneValid', { pooled: few });
					await expectIdentical(name, params, 'none', { pooled: few });
				});
			}
		});
	}

	it('the automatic permutation count and the default seed', { timeout: 30_000 }, async () => {
		// 100 valid points in `short`: 9999 permutations would be slow, so the two-point and
		// blank series stand in for the small counts and `short` is left out.
		const params = {
			useFixedPeriod: true,
			fixedPeriod: 24,
			permuteTest: true,
			autoPermutations: true
		};
		const serial = await runNodeOnce('Cosinor', params, run('noneValid'), { gate: 'off' });
		const got = await runNodeOnce('Cosinor', params, run('noneValid'), { gate: 'on', pool: 4 });
		expect(firstDifference(serial.value, got.value)).toBeNull();
	});
});

describe('permutation tests in the pool: failure, supersession, no workers', () => {
	// Every test cut into chunks: these are about the chunks.
	beforeEach(() => _setWholeTestLimit(0));
	const params = { useFixedPeriod: true, fixedPeriod: 24, ...PERM };
	const two = () => ({ x: inputs.x, yIN: [inputs.ys.full0.id, inputs.ys.full1.id] });

	it('a chunk that fails: the node fails with that error and writes nothing', async () => {
		// Tasks 0-1 are the fits, 2-3 the plans; the chunks follow. Two chunks fail; the later
		// one answers first.
		const failTask = (seq, msg) =>
			msg.name !== 'permutation.chunk'
				? null
				: seq === 5
					? 'chunk failed'
					: seq === 9
						? 'later chunk'
						: null;
		const replyDelay = (seq) => (seq === 5 ? 40 : 1);
		const messages = [];
		for (const pool of [1, 4]) {
			const { entry, tp } = await makeNode('Cosinor', params, two());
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
			messages.push(error.message);
			expect(firstDifference(before, outputsOf(tp))).toBeNull();
		}
		// The same error whatever the pool size: the first failing chunk of the first series.
		expect(new Set(messages).size).toBe(1);
	});

	it(
		'a run superseded midway is dropped, writes nothing and stops sending chunks',
		{ timeout: 30_000 },
		async () => {
			const newer = { ...params, permutationSeed: 99 };
			const reference = await runNodeOnce('Cosinor', newer, two(), { gate: 'off' });
			const whole = await runNodeOnce('Cosinor', params, two(), { gate: 'on', pool: 2 });
			const tasksOfAWholeRun = whole.stats.posted.length;

			const { entry, tp } = await makeNode('Cosinor', params, two());
			const before = outputsOf(tp);
			await startPool({ gate: 'on', pool: 2, replyDelay: () => 6 });
			const runner = createComputeRunner({ memo: nodeMemo(tp, 'tableprocess'), label: 'test' });
			const commits = [];
			let atStale = null;
			const work = (ctx) => entry.func(tp.args, ctx);
			const first = runner.run('seed-4321', work, (v) => commits.push(['first', v]));
			first.then(() => (atStale = { outputs: outputsOf(tp), posted: poolStats().posted.length }));
			await new Promise((r) => setTimeout(r, 16));
			expect(poolStats().posted.length).toBeGreaterThan(0);
			expect(poolStats().posted.length).toBeLessThan(tasksOfAWholeRun);
			tp.args.permutationSeed = 99;
			const second = runner.run('seed-99', work, (v) => commits.push(['second', v]));
			expect(await first).toBe('stale');
			expect(firstDifference(before, atStale.outputs)).toBeNull();
			expect(await second).toBe('ok');
			await settle();
			expect(commits.map((c) => c[0])).toEqual(['second']);
			expect(firstDifference(reference.value, commits[0][1])).toBeNull();
			expect(
				firstDifference(Object.values(reference.outputs), Object.values(outputsOf(tp)))
			).toBeNull();
			expect(poolStats().posted.length).toBeLessThan(2 * tasksOfAWholeRun);
		}
	);

	it('workers cannot be created: the chunks run on the main thread, same answer', async () => {
		const serial = await runNodeOnce('Cosinor', params, run('mixed'), { gate: 'off' });
		const got = await runNodeOnce('Cosinor', params, run('mixed'), {
			gate: 'on',
			factory: () => {
				throw new Error('no workers here');
			}
		});
		expect(got.error).toBeNull();
		expect(firstDifference(serial.value, got.value)).toBeNull();
		expect(firstDifference(serial.outputs, got.outputs)).toBeNull();
	});
});
