// @ts-nocheck
// The Moving Analysis node cuts its windows into pieces and sends them to the worker pool
// together (MovingAnalysis.svelte, computeMovingWindowsPooled). The node's result, warnings
// and output columns must be those of the single main-thread call: at 1, 2, 4 and 7
// workers, with the workers answering in order, reversed and scattered. Plus: a piece that
// fails, a run superseded midway, and no workers.
// (utils/movinganalysis.split.test.js proves the split itself for every analysis.)
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { appConsts } from '$lib/core/core.svelte.js';
import { createComputeRunner } from '$lib/core/asyncCompute.js';
import { nodeMemo } from '$lib/core/computeMemo.js';
import { _setGateOverride } from '$lib/workers/workerGate.js';
import { _setWorkerPoolSize } from '$lib/workers/workerPool.js';
import { getStatKeys } from '$lib/utils/movinganalysis.js';
import { loadProcesses } from '$test/processRegistry.js';
import { loadTableProcesses } from '$test/tableProcessRegistry.js';
import { uninstallLoopbackWorkers } from '$test/loopbackWorker.js';
import {
	ARRIVALS,
	answeredOutOfOrder,
	buildInputs,
	countNumbers,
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

const SETS = {
	mixed: ['full0', 'blank', 'full1', 'short', 'two', 'flat', 'noise', 'negative'],
	one: ['full0'],
	two: ['full4', 'full5'],
	noneValid: ['blank', 'two'],
	none: []
};
// The per-series statistic columns a mounted node adds for itself.
const seedOut = (args) => args.yIN.flatMap((yId) => getStatKeys(args).map((k) => `${yId}_${k}`));
const run = (setName) => ({ x: inputs.x, yIN: SETS[setName].map((n) => inputs.ys[n].id) });

const POOLED = [
	{ pool: 1, arrival: 'inOrder' },
	{ pool: 2, arrival: 'reversed' },
	{ pool: 4, arrival: 'reversed' },
	{ pool: 4, arrival: 'scattered' },
	{ pool: 7, arrival: 'reversed' }
];

async function expectIdentical(params, setName, pooled = POOLED) {
	const serial = await runNodeOnce('MovingAnalysis', params, run(setName), {
		gate: 'off',
		seedOut
	});
	expect(serial.error, `serial run failed: ${serial.error?.message}`).toBeNull();
	expect(serial.stats.posted).toEqual([]);
	let sawOutOfOrder = false;
	let mostPieces = 0;
	for (const { pool, arrival } of pooled) {
		const label = `${setName} / ${pool} worker(s) / ${arrival}`;
		const got = await runNodeOnce('MovingAnalysis', params, run(setName), {
			gate: 'on',
			seedOut,
			pool,
			replyDelay: ARRIVALS[arrival]
		});
		expect(got.error, `${label}: ${got.error?.message}`).toBeNull();
		expect(firstDifference(serial.value, got.value), `${label}: returned result`).toBeNull();
		expect(firstDifference(serial.outputs, got.outputs), `${label}: output columns`).toBeNull();
		expect(got.stats.maxInFlight, label).toBeLessThanOrEqual(pool);
		sawOutOfOrder ||= answeredOutOfOrder(got.stats);
		mostPieces = Math.max(mostPieces, got.stats.posted.length);
	}
	return { serial, sawOutOfOrder, mostPieces };
}

// The record is about 103 h long: 24 h windows every 3 h give 27 windows.
const WINDOWS = { windowSize: 24, stepSize: 3 };
const CASES = [
	['summary statistics', { ...WINDOWS, analysis: 'summary' }],
	['periodogram', { ...WINDOWS, analysis: 'periodogram' }],
	['cosinor, fixed period', { ...WINDOWS, analysis: 'cosinor', useFixedPeriod: true }],
	[
		'trend, exponential (domain skips)',
		{ ...WINDOWS, analysis: 'trend', trendModel: 'exponential' }
	],
	[
		'windows first-sample aligned, end-labelled',
		{ ...WINDOWS, analysis: 'summary', windowStart: 'first', binLabel: 'end' }
	]
];

describe('Moving Analysis: the pooled result is the single-call result', () => {
	for (const [label, params] of CASES) {
		it(`${label}: eight mixed series`, { timeout: 30_000 }, async () => {
			const { serial, sawOutOfOrder, mostPieces } = await expectIdentical(params, 'mixed');
			expect(countNumbers(serial.outputs)).toBeGreaterThan(100);
			expect(serial.value[1], 'the node found nothing to compute').toBe(true);
			expect(sawOutOfOrder, 'the workers never answered out of order').toBe(true);
			// More pieces than series: the windows were split, not only the series.
			expect(mostPieces).toBeGreaterThan(8);
		});
	}

	it(
		'one series (its windows split across the workers), two, none valid, none',
		{ timeout: 30_000 },
		async () => {
			const params = { ...WINDOWS, analysis: 'periodogram' };
			const few = [
				{ pool: 1, arrival: 'inOrder' },
				{ pool: 4, arrival: 'reversed' },
				{ pool: 7, arrival: 'scattered' }
			];
			const one = await expectIdentical(params, 'one', few);
			expect(one.mostPieces).toBeGreaterThan(4);
			expect(one.sawOutOfOrder).toBe(true);
			await expectIdentical(params, 'two', few);
			await expectIdentical(params, 'noneValid', few);
			await expectIdentical(params, 'none', few);
		}
	);

	it(
		'more windows than a piece can hold one of: one window per piece',
		{ timeout: 30_000 },
		async () => {
			// 3 windows, 1 series, 7 workers: 3 pieces of one window each.
			const params = { windowSize: 48, stepSize: 24, analysis: 'cosinor', useFixedPeriod: true };
			const got = await expectIdentical(params, 'one', [{ pool: 7, arrival: 'reversed' }]);
			expect(got.mostPieces).toBeGreaterThanOrEqual(2);
			expect(got.mostPieces).toBeLessThanOrEqual(4);
		}
	);
});

describe('Moving Analysis: failure, supersession, no workers', () => {
	const params = { ...WINDOWS, analysis: 'cosinor', useFixedPeriod: true };

	it('a piece that fails: the error of the lowest-numbered failing piece, nothing written', async () => {
		const failTask = (seq) => (seq === 1 ? 'piece one failed' : seq === 3 ? 'piece three' : null);
		const replyDelay = (seq) => (seq === 1 ? 40 : 1);
		for (const pool of [1, 4]) {
			const { entry, tp } = await makeNode('MovingAnalysis', params, run('two'), { seedOut });
			const before = outputsOf(tp);
			await startPool({ gate: 'on', seedOut, pool, failTask, replyDelay });
			let error = null;
			try {
				await entry.func(tp.args, {});
			} catch (e) {
				error = e;
			}
			await settle();
			expect(error?.message, `${pool} workers`).toBe('piece one failed');
			expect(firstDifference(before, outputsOf(tp))).toBeNull();
		}
	});

	it(
		'a run superseded midway is dropped, writes nothing and stops sending pieces',
		{ timeout: 30_000 },
		async () => {
			const newer = { ...params, stepSize: 6 };
			const reference = await runNodeOnce('MovingAnalysis', newer, run('two'), {
				gate: 'off',
				seedOut
			});

			const { entry, tp } = await makeNode('MovingAnalysis', params, run('two'), { seedOut });
			const before = outputsOf(tp);
			await startPool({ gate: 'on', seedOut, pool: 2, replyDelay: () => 8 });
			const piecesOfFirst = 8; // 2 workers x 4 pieces per worker
			const runner = createComputeRunner({ memo: nodeMemo(tp, 'tableprocess'), label: 'test' });
			const commits = [];
			let atStale = null;
			const work = (ctx) => entry.func(tp.args, ctx);
			const first = runner.run('step-3', work, (v) => commits.push(['first', v]));
			first.then(() => (atStale = { outputs: outputsOf(tp), posted: poolStats().posted.length }));
			await new Promise((r) => setTimeout(r, 12));
			expect(poolStats().posted.length).toBeGreaterThan(0);
			expect(poolStats().posted.length).toBeLessThan(piecesOfFirst);
			tp.args.stepSize = 6;
			const second = runner.run('step-6', work, (v) => commits.push(['second', v]));
			expect(await first).toBe('stale');
			expect(firstDifference(before, atStale.outputs)).toBeNull();
			expect(await second).toBe('ok');
			await settle();
			expect(commits.map((c) => c[0])).toEqual(['second']);
			expect(firstDifference(reference.value, commits[0][1])).toBeNull();
			expect(
				firstDifference(Object.values(reference.outputs), Object.values(outputsOf(tp)))
			).toBeNull();
			// Every piece of the second run, and not every piece of the first.
			expect(poolStats().posted.length).toBeLessThan(2 * piecesOfFirst);
		}
	);

	it('workers cannot be created: one main-thread computation per piece, same answer', async () => {
		const serial = await runNodeOnce('MovingAnalysis', params, run('mixed'), {
			gate: 'off',
			seedOut
		});
		const got = await runNodeOnce('MovingAnalysis', params, run('mixed'), {
			gate: 'on',
			seedOut,
			factory: () => {
				throw new Error('no workers here');
			}
		});
		expect(got.error).toBeNull();
		expect(firstDifference(serial.value, got.value)).toBeNull();
		expect(firstDifference(serial.outputs, got.outputs)).toBeNull();
	});
});
