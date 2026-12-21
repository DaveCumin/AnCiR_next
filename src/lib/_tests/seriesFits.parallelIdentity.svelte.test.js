// @ts-nocheck
// Multi-series nodes send their series to the worker pool together (workers/pooledTasks.js).
// Every result must be the one the serial path gives: this file runs each node on the main
// thread (the reference: one series after another, no worker) and then through the pool at
// 1, 2, 4 and 7 workers, with the workers answering in order, in REVERSE order and in a
// scattered order, and asserts that the returned result (every number by Object.is, the
// warnings and their order, the key order of the per-series results) and every output
// column are identical. The series cover the odd cases: more workers than series, one
// series, no series that can be fitted, series too short for a worker beside ones that go
// to it, a blank series, a flat one, one a model refuses.
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { appConsts } from '$lib/core/core.svelte.js';
import { _setGateOverride } from '$lib/workers/workerGate.js';
import { _setWorkerPoolSize } from '$lib/workers/workerPool.js';
import { loadProcesses } from '$test/processRegistry.js';
import { loadTableProcesses } from '$test/tableProcessRegistry.js';
import { uninstallLoopbackWorkers } from '$test/loopbackWorker.js';
import {
	ARRIVALS,
	answeredOutOfOrder,
	buildInputs,
	countNumbers,
	firstDifference,
	runNodeOnce
} from '$test/parallelIdentity.js';

let inputs;
let hadWorker;
beforeAll(async () => {
	appConsts.processMap = await loadProcesses();
	appConsts.tableProcessMap = await loadTableProcesses();
	inputs = buildInputs();
	// The real gate (mode.gate null) sends work to the pool only where Worker exists.
	hadWorker = 'Worker' in globalThis;
	if (!hadWorker) globalThis.Worker = class {};
});
afterAll(() => {
	uninstallLoopbackWorkers();
	_setWorkerPoolSize(null);
	_setGateOverride(null);
	if (!hadWorker) delete globalThis.Worker;
});
afterEach(() => _setGateOverride(null));

const ids = (...names) => names.map((n) => inputs.ys[n].id);

// The series sets, by name (makeInputs in src/test/parallelIdentity.js).
const SETS = {
	mixed: ['full0', 'blank', 'full1', 'short', 'two', 'full2', 'flat', 'noise', 'full3', 'negative'],
	one: ['full0'],
	two: ['full4', 'full5'],
	noneValid: ['blank', 'two'],
	none: []
};

// The pool sizes and answer orders every case is run at, beside the serial reference.
const POOLED = [
	{ pool: 1, arrival: 'inOrder' },
	{ pool: 2, arrival: 'reversed' },
	{ pool: 4, arrival: 'reversed' },
	{ pool: 4, arrival: 'scattered' },
	{ pool: 7, arrival: 'reversed' }
];

/**
 * Run `name` serially and at every pooled mode; every pooled run must equal the serial one.
 * `gate`: 'on' sends every series to the pool; null uses the real gate (the short series
 * stay on the calling thread, between pooled ones).
 */
async function expectIdentical(name, params, setName, { gate = 'on', pooled = POOLED } = {}) {
	const run = { x: inputs.x, yIN: ids(...SETS[setName]) };
	const serial = await runNodeOnce(name, params, run, { gate: 'off' });
	expect(serial.error, `serial run failed: ${serial.error?.message}`).toBeNull();
	expect(serial.stats.posted, 'the serial reference must not use a worker').toEqual([]);
	let sawOutOfOrder = false;
	let sawConcurrent = false;
	for (const { pool, arrival } of pooled) {
		const label = `${name} / ${setName} / ${pool} worker(s) / ${arrival}`;
		const got = await runNodeOnce(name, params, run, {
			gate,
			pool,
			replyDelay: ARRIVALS[arrival]
		});
		expect(got.error, `${label}: ${got.error?.message}`).toBeNull();
		expect(firstDifference(serial.value, got.value), `${label}: returned result`).toBeNull();
		// Out-keys end in the input column's id, which is the same in both runs.
		expect(firstDifference(serial.outputs, got.outputs), `${label}: output columns`).toBeNull();
		expect(
			got.stats.maxInFlight,
			`${label}: more tasks in flight than workers`
		).toBeLessThanOrEqual(pool);
		sawOutOfOrder ||= answeredOutOfOrder(got.stats);
		sawConcurrent ||= got.stats.maxInFlight > 1;
	}
	return { serial, sawOutOfOrder, sawConcurrent };
}

const CASES = [
	['Cosinor', 'fixed period', { useFixedPeriod: true, fixedPeriod: 24, Ncurves: 1 }],
	[
		'Cosinor',
		'fixed period, 2 harmonics, AR(1) errors',
		{ useFixedPeriod: true, fixedPeriod: 24, nHarmonics: 2, ar1Errors: true }
	],
	['Cosinor', 'free period', { useFixedPeriod: false, minPeriod: 18, maxPeriod: 30, Ncurves: 1 }],
	['TrendFit', 'linear', { model: 'linear' }],
	['TrendFit', 'polynomial', { model: 'polynomial', polyDegree: 3 }],
	// Refused for the series with values <= 0; fitted for the rest.
	['TrendFit', 'exponential', { model: 'exponential' }],
	['DoubleLogistic', 'fixed period', { fixPeriod: true, fixedPeriod: 24 }],
	['SmoothedData', 'Whittaker', {}],
	['SmoothedData', 'moving average', { smootherType: 'moving', movingAvgWindowSize: 5 }],
	['FitFunction', 'cosinor model', { model: 'cosinor', useFixedPeriod: true, fixedPeriod: 24 }],
	['RhythmicityAnalysis', 'Lomb-Scargle', { analysis: 'periodogram' }],
	[
		'RhythmicityAnalysis',
		'chi-squared',
		{ analysis: 'periodogram', pgMethod: 'Chi-squared', periodMin: 18, periodMax: 30 }
	]
];

describe('multi-series nodes: the pooled result is the serial result', () => {
	for (const [name, label, params] of CASES) {
		describe(`${name} (${label})`, () => {
			it('ten mixed series, every one sent to the pool', { timeout: 30_000 }, async () => {
				const { serial, sawOutOfOrder, sawConcurrent } = await expectIdentical(
					name,
					params,
					'mixed'
				);
				// The comparison is not of empty results, and the pool really ran the series
				// together and answered out of order.
				expect(countNumbers(serial.outputs) + countNumbers(serial.value)).toBeGreaterThan(1000);
				expect(sawConcurrent, 'no two tasks were ever in flight together').toBe(true);
				expect(sawOutOfOrder, 'the workers never answered out of order').toBe(true);
			});

			it(
				'the real gate: short series on the calling thread between pooled ones',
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

			it(
				'one series, two series, none that can be fitted, none at all',
				{ timeout: 30_000 },
				async () => {
					const few = [
						{ pool: 1, arrival: 'inOrder' },
						{ pool: 4, arrival: 'reversed' }
					];
					await expectIdentical(name, params, 'one', { pooled: few });
					await expectIdentical(name, params, 'two', { pooled: few });
					await expectIdentical(name, params, 'noneValid', { pooled: few });
					await expectIdentical(name, params, 'none', { pooled: few });
				}
			);
		});
	}
});
