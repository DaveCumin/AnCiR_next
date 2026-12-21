// @ts-nocheck
// OLD node sources against the current ones. Skipped unless ANCIR_OLD_NODES names a folder
// holding the node components of an older checkout, which is how the pooled dispatch
// (workers/pooledTasks.js, pooledPermutation.js) was checked against the code it replaced:
//
//   mkdir -p .output/old-nodes && for n in Cosinor TrendFit FitFunction DoubleLogistic \
//       SmoothedData RhythmicityAnalysis MovingAnalysis; do \
//       git show <old-commit>:src/lib/tableProcesses/$n.svelte \
//       | sed -E "s#from '\./#from '\$lib/tableProcesses/#g" > .output/old-nodes/$n.svelte; done
//   ANCIR_OLD_NODES=.output/old-nodes pnpm exec vitest run \
//       src/lib/_tests/oldSources.parallelIdentity.svelte.test.js
//
// The folder must be inside this checkout (the test runner serves nothing outside it;
// .output/ is gitignored), given relative to the checkout's root.
// (The sed points the old files' relative imports at this checkout's helpers.) The old
// compute function is run with the worker gate shut and open (one task at a time, as it
// sent them); the current one through the pool at several sizes with answers out of
// order. Results, warnings, key order and every output column must be identical.
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { appConsts } from '$lib/core/core.svelte.js';
import { _setGateOverride } from '$lib/workers/workerGate.js';
import { _setWorkerPoolSize } from '$lib/workers/workerPool.js';
import { getStatKeys } from '$lib/utils/movinganalysis.js';
import { loadProcesses } from '$test/processRegistry.js';
import { loadTableProcesses } from '$test/tableProcessRegistry.js';
import { uninstallLoopbackWorkers } from '$test/loopbackWorker.js';
import {
	ARRIVALS,
	buildInputs,
	countNumbers,
	firstDifference,
	runNodeOnce
} from '$test/parallelIdentity.js';

const OLD_DIR = (process.env.ANCIR_OLD_NODES ?? '').replace(/^\.?\//, '').replace(/\/$/, '');

let inputs;
const oldFuncs = {};
beforeAll(async () => {
	if (!OLD_DIR) return;
	appConsts.processMap = await loadProcesses();
	appConsts.tableProcessMap = await loadTableProcesses();
	inputs = buildInputs();
	for (const name of NODES) {
		const mod = await import(/* @vite-ignore */ `/${OLD_DIR}/${name}.svelte`);
		oldFuncs[name] = mod.definition.func;
	}
});
afterAll(() => {
	uninstallLoopbackWorkers();
	_setWorkerPoolSize(null);
	_setGateOverride(null);
});
afterEach(() => _setGateOverride(null));

const NODES = [
	'Cosinor',
	'TrendFit',
	'FitFunction',
	'DoubleLogistic',
	'SmoothedData',
	'RhythmicityAnalysis',
	'MovingAnalysis'
];
const MIXED = ['full0', 'blank', 'full1', 'short', 'two', 'full2', 'flat', 'noise', 'negative'];
const PERM = {
	permuteTest: true,
	autoPermutations: false,
	nPermutations: 40,
	permutationSeed: 4321
};
const CASES = [
	['Cosinor', { useFixedPeriod: true, fixedPeriod: 24 }],
	['Cosinor', { useFixedPeriod: true, fixedPeriod: 24, nHarmonics: 2, ar1Errors: true }],
	['Cosinor', { useFixedPeriod: false, minPeriod: 18, maxPeriod: 30, Ncurves: 1 }],
	['Cosinor', { useFixedPeriod: true, fixedPeriod: 24, ...PERM }],
	['Cosinor', { useFixedPeriod: true, fixedPeriod: 24, ...PERM, permutationScheme: 'block' }],
	['TrendFit', { model: 'linear' }],
	['TrendFit', { model: 'exponential' }],
	['FitFunction', { model: 'cosinor', useFixedPeriod: true, fixedPeriod: 24 }],
	['FitFunction', { model: 'cosinor', useFixedPeriod: true, fixedPeriod: 24, ...PERM }],
	['DoubleLogistic', { fixPeriod: true, fixedPeriod: 24 }, ['full0', 'short', 'flat']],
	['DoubleLogistic', { fixPeriod: true, fixedPeriod: 24, ...PERM, nPermutations: 3 }, ['noise']],
	['SmoothedData', {}],
	['SmoothedData', { smootherType: 'moving', movingAvgWindowSize: 5 }],
	['RhythmicityAnalysis', { analysis: 'periodogram' }],
	['MovingAnalysis', { windowSize: 24, stepSize: 3, analysis: 'periodogram' }],
	['MovingAnalysis', { windowSize: 24, stepSize: 3, analysis: 'cosinor', useFixedPeriod: true }],
	['MovingAnalysis', { windowSize: 24, stepSize: 3, analysis: 'trend', trendModel: 'exponential' }]
];

const seedOut = (name) => (args) =>
	name === 'MovingAnalysis'
		? args.yIN.flatMap((yId) => getStatKeys(args).map((k) => `${yId}_${k}`))
		: name === 'FitFunction'
			? args.yIN.map((yId) => `permstats_${yId}`)
			: [];

describe.skipIf(!OLD_DIR)('old node sources give what the pooled nodes give', () => {
	for (const [name, params, set = MIXED] of CASES) {
		it(`${name} ${JSON.stringify(params)}`, { timeout: 60_000 }, async () => {
			const run = { x: inputs.x, yIN: set.map((n) => inputs.ys[n].id) };
			const base = { seedOut: seedOut(name), func: oldFuncs[name] };
			const oldMain = await runNodeOnce(name, params, run, { ...base, gate: 'off' });
			const oldWorker = await runNodeOnce(name, params, run, { ...base, gate: 'on', pool: 4 });
			expect(oldMain.error).toBeNull();
			expect(oldWorker.error).toBeNull();
			expect(oldWorker.stats.posted.length).toBeGreaterThan(0);
			expect(countNumbers(oldMain.value) + countNumbers(oldMain.outputs)).toBeGreaterThan(100);
			for (const [pool, arrival] of [
				[1, 'inOrder'],
				[2, 'reversed'],
				[4, 'scattered'],
				[7, 'reversed']
			]) {
				const now = await runNodeOnce(name, params, run, {
					seedOut: seedOut(name),
					gate: 'on',
					pool,
					replyDelay: ARRIVALS[arrival]
				});
				const label = `${pool} worker(s), ${arrival}`;
				expect(now.error, label).toBeNull();
				for (const [which, old] of [
					['old, main thread', oldMain],
					['old, worker', oldWorker]
				]) {
					expect(firstDifference(old.value, now.value), `${label} vs ${which}: result`).toBeNull();
					expect(
						firstDifference(old.outputs, now.outputs),
						`${label} vs ${which}: outputs`
					).toBeNull();
				}
			}
		});
	}
});
