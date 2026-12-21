// @ts-nocheck
// The permutation test through the worker pool (main-thread side).
//
// A permutation test refits the model to hundreds or thousands of shuffled copies of one
// series. On the main thread that froze the page (Cosinor, Double logistic) or ran in
// yielding batches there (Fit waveform model, Fit trend). Here the test is cut at the seams
// described in utils/permutationTest.js ("The same test in chunks"): one `permutation.plan`
// task makes the observed fit and walks the generator, then the chunks of the loop go to the
// pool together and their statistics are put end to end in chunk order. (A small test is
// not cut: the plan task runs the serial test itself.) Every permuted
// statistic and the p-value are the serial test's, whatever the pool size and whatever
// order the workers answer in (pooledPermutation.parallelIdentity tests).
//
// `run` is the node run's task limiter (workers/pooledTasks.js), so a test's chunks share
// the pool fairly with the node's fits and are dropped if the run goes stale.
//
// Not imported by the worker script: it reaches the pool, and the pool embeds the worker.
import { seriesTasks } from './pooledTasks.js';
import { shouldUseWorkers } from './workerGate.js';
import {
	fitPermutationFinish,
	permutationArgs,
	resolvePermutationCount
} from '$lib/utils/fitFunction.js';
import { combinePermutationChunks } from '$lib/utils/permutationTest.js';
// Side effect: registers 'permutation.plan' and 'permutation.chunk' on the main thread, which
// the pool needs to accept them and to run them here when workers are unavailable.
import '$lib/utils/permutation.worker-task.js';

/** Fewest chunks a test is cut into (so progress moves even with one worker). */
const MIN_CHUNKS = 4;
/** Chunks per worker: more than one, so workers stay busy when chunks differ in cost. */
const CHUNKS_PER_WORKER = 2;

/**
 * A test smaller than this many point-refits (points x permutations) is not cut up: one
 * task runs the serial test whole in a worker. Cutting a test of a dozen points into chunks
 * costs more in messages than the refits take (a session of 414 short series sent 6,210
 * tasks of under a millisecond each).
 */
const WHOLE_TEST_POINT_FITS = 20_000;

function runsWhole(n, total) {
	return n * total < WHOLE_TEST_POINT_FITS;
}

function chunkSizeFor(total, limit) {
	const chunks = Math.max(MIN_CHUNKS, (Number(limit) || 1) * CHUNKS_PER_WORKER);
	return total > 0 ? Math.max(1, Math.ceil(total / chunks)) : 1;
}

/**
 * Whether a permutation test of `total` permutations on `n` points goes to the pool: the
 * worker gate, counting the permutations as the work (each one is a refit).
 */
export function shouldPoolPermutation(n, total) {
	return shouldUseWorkers({ inputLen: n, work: Number.isFinite(total) ? total : 0 });
}

/** Whether a node's fitPermutationPValue call for (tt, args) goes to the pool. */
export function shouldPoolFitPermutation(tt, args) {
	const n = Array.isArray(tt) ? tt.length : 0;
	if (!args?.permuteTest || n < 4) return false;
	return shouldPoolPermutation(n, resolvePermutationCount(args, n));
}

/** Send every chunk now; take the results back in chunk order. */
async function runChunks(run, chunks, payload, total, onProgress) {
	let done = 0;
	const tasks = seriesTasks(
		chunks.map((chunk) => async () => {
			const part = await run('permutation.chunk', payload(chunk));
			done += chunk.count;
			onProgress?.(done, total);
			return part;
		})
	);
	const parts = [];
	for (let i = 0; i < chunks.length; i++) parts.push(await tasks.take(i));
	return parts;
}

/**
 * fitPermutationPValue (utils/fitFunction.js) through the pool: the same arguments, the
 * same result.
 * @param {{run: Function, limit?: number}} limiter  the node run's task limiter
 * @param {{onProgress?: (current: number, total: number) => void}} [hooks]  permutations
 *   finished so far, out of the total
 */
export async function fitPermutationPValuePooled(
	tt,
	yy,
	model,
	options,
	args,
	limiter,
	hooks = {}
) {
	const pArgs = permutationArgs(args);
	const n = Array.isArray(tt) ? tt.length : 0;
	const total = resolvePermutationCount(pArgs, n);
	const fit = { kind: 'curve', model, options };
	const plan = await limiter.run('permutation.plan', {
		tt,
		yy,
		fit,
		args: pArgs,
		whole: runsWhole(n, total),
		chunkSize: chunkSizeFor(total, limiter.limit)
	});
	// Finished already: no test to run (too few points, test off), or it ran whole.
	if (plan.done) return plan.done;
	if (plan.early) return fitPermutationFinish(plan, []);
	const { statistic, scheme, blockLength } = plan.test;
	const parts = await runChunks(
		limiter.run,
		plan.chunks,
		(c) => ({
			tt,
			yy,
			fit,
			chunk: { statistic, scheme, blockLength, state: c.state, count: c.count }
		}),
		plan.test.nPermutations,
		hooks.onProgress
	);
	return fitPermutationFinish(plan, parts);
}

/**
 * The permutation test fitTrend (utils/trendfit.js) runs, through the pool: permutationTest's
 * result for the trend fit of `model` with these options.
 * @param {{statistic?: string, nPermutations?: number, seed?: number|string}} test
 * @param {{run: Function, limit?: number}} limiter
 * @param {{onProgress?: (current: number, total: number) => void}} [hooks]
 */
export async function trendPermutationPooled(tt, yy, model, polyDegree, test, limiter, hooks = {}) {
	const fit = { kind: 'trend', model, polyDegree };
	const total = test.nPermutations ?? 999;
	const plan = await limiter.run('permutation.plan', {
		tt,
		yy,
		fit,
		test,
		whole: runsWhole(Array.isArray(tt) ? tt.length : 0, total),
		chunkSize: chunkSizeFor(total, limiter.limit)
	});
	// Finished already: the observed fit failed, or the test ran whole.
	if (plan.early) return plan.early;
	const parts = await runChunks(
		limiter.run,
		plan.chunks,
		(c) => ({
			tt,
			yy,
			fit,
			chunk: { statistic: test.statistic, state: c.state, count: c.count }
		}),
		total,
		hooks.onProgress
	);
	return combinePermutationChunks(parts, { ...test, observedStat: plan.observedStat });
}
