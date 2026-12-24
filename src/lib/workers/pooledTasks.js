// @ts-check
// Several worker tasks at once for ONE node run, with results taken back by index.
//
// THE PROBLEM
//
// A node with many y series sent one worker task per series and awaited each before
// sending the next, so one worker was busy while the rest of the pool sat idle. Sending
// them all at once is the fix, and it has three ways to go wrong, which this module is
// here to rule out once for every node:
//
//   1. ORDER. Results must be assembled by the position of the series, never by the
//      order the workers happened to answer in. `seriesTasks` hands each result back by
//      index, and the node's loop awaits them in the same order it always ran in, so
//      outputs, warnings and the first error reported are the ones the serial loop gave.
//   2. LOAD. Posting every task at once would copy every series into transit at the same
//      moment and start every task's timeout while it still waits behind the others.
//      `createTaskLimiter` posts at most one task per worker and keeps the rest in a
//      first-in first-out queue on the main thread, so a task's payload is encoded, and
//      its timeout started, only when a worker is about to run it.
//   3. STALE RUNS. A run whose inputs have moved on must not keep the pool busy: before
//      each queued task is posted the limiter asks `isStale`, and a stale run's remaining
//      tasks are rejected with ComputeSuperseded instead of being computed. The compute
//      runner (core/asyncCompute.js) supplies `isStale` and drops such a run silently.
//
// Nothing here changes what a task computes: every task is the same registered function
// with the same arguments as the serial loop sent, so every number is the same whatever
// the pool size, and with no workers at all (see pooledTasks.test.js and the
// *.parallelIdentity tests).

import { runComputeTask, workerPoolSize } from './workerPool.js';

/** Thrown into a run whose remaining tasks were dropped because its inputs moved on. */
export class ComputeSuperseded extends Error {
	constructor() {
		super('The calculation was superseded by a newer one.');
		this.name = 'ComputeSuperseded';
	}
}

/** @param {unknown} e */
export function isSuperseded(e) {
	return e instanceof ComputeSuperseded;
}

/**
 * Stop a run nobody wants any more, before it writes anything. The limiter below asks
 * `isStale` before each task it posts, but nothing asks again once the last task is out, so a
 * run whose last answer came back after a newer run had finished wrote its own output columns
 * over the newer ones: the panel showed one setting's result and everything downstream read
 * another's (2026-12-25). An async compute function calls this after its last `await`,
 * immediately before its first output write; from there to its return it must not await, so
 * nothing can supersede it half way through.
 *
 * With no context (the headless engine, a script) there is nothing to supersede the run and
 * it always writes. Guard, for every registered analysis:
 * src/lib/_tests/supersededWrites.guard.svelte.test.js.
 *
 * @param {{isStale?: (() => boolean)|null}|null} [ctx]  the compute runner's context
 */
export function stopIfSuperseded(ctx) {
	if (ctx?.isStale?.()) throw new ComputeSuperseded();
}

/**
 * @typedef {object} TaskLimiter
 * @property {(name: string, args: object, opts?: object) => Promise<any>} run
 *   Queue a registered compute task. Resolves or rejects exactly as runComputeTask does;
 *   rejects with ComputeSuperseded if the run went stale before the task was posted.
 * @property {number} limit  the most tasks in flight at once
 */

/**
 * A first-in first-out gate in front of the worker pool for one node run.
 *
 * @param {object} [o]
 * @param {number} [o.limit]  most tasks in flight at once (default: one per worker)
 * @param {(() => boolean)|null} [o.isStale]  true once the run's result is no longer wanted
 * @param {(name: string, args: object, opts?: object) => Promise<any>} [o.run]  test seam
 * @returns {TaskLimiter}
 */
export function createTaskLimiter({ limit, isStale = null, run = runComputeTask } = {}) {
	const max = Math.max(1, Math.floor(Number(limit ?? workerPoolSize())) || 1);
	let active = 0;
	/** @type {Array<{name: string, args: object, opts: object|undefined, resolve: Function, reject: Function}>} */
	const queue = [];
	function pump() {
		while (active < max && queue.length > 0) {
			const job = /** @type {any} */ (queue.shift());
			if (isStale?.()) {
				job.reject(new ComputeSuperseded());
				continue;
			}
			active++;
			let p;
			try {
				p = Promise.resolve(run(job.name, job.args, job.opts));
			} catch (e) {
				p = Promise.reject(e);
			}
			p.then(job.resolve, job.reject).finally(() => {
				active--;
				pump();
			});
		}
	}
	return {
		limit: max,
		run(name, args, opts) {
			return new Promise((resolve, reject) => {
				queue.push({ name, args, opts, resolve, reject });
				pump();
			});
		}
	};
}

/**
 * Start the pooled jobs of a node run (they queue behind the limiter they were built
 * with) and hand each result back BY INDEX.
 *
 * `jobs[i]` is a function that sends series i's work to the pool, or null for a series
 * with nothing to send (skipped, or small enough to compute on the calling thread, which
 * the node's loop then does itself, synchronously, at the point it always did).
 * `take(i)` returns the promise for job i, already under way. The loop that awaits
 * `take(0)`, `take(1)`, ... therefore sees the results in series order whatever order
 * the workers answered in, and meets the lowest-index failure first, as the serial loop
 * did, whichever task failed first on the clock.
 *
 * @param {Array<(() => any)|null|undefined>} jobs
 * @returns {{take: (i: number) => Promise<any>}}
 */
export function seriesTasks(jobs) {
	const started = jobs.map((job) => {
		if (typeof job !== 'function') return null;
		let p;
		try {
			p = Promise.resolve(job());
		} catch (e) {
			p = Promise.reject(e);
		}
		// Taken later (or never, when an earlier series fails first): not an unhandled rejection.
		p.catch(() => {});
		return p;
	});
	return {
		take(i) {
			return started[i] ?? Promise.resolve(undefined);
		}
	};
}
