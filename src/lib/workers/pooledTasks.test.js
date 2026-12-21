// @ts-nocheck
import { describe, it, expect } from 'vitest';
import {
	ComputeSuperseded,
	createTaskLimiter,
	isSuperseded,
	seriesTasks
} from '$lib/workers/pooledTasks.js';

/** A stand-in for runComputeTask whose tasks the test settles by hand. */
function manualPool() {
	const started = [];
	const run = (name, args) =>
		new Promise((resolve, reject) => started.push({ name, args, resolve, reject }));
	return { started, run };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('createTaskLimiter', () => {
	it('posts at most `limit` tasks at once, the rest first-in first-out', async () => {
		const pool = manualPool();
		const limiter = createTaskLimiter({ limit: 2, run: pool.run });
		const results = [0, 1, 2, 3, 4].map((i) => limiter.run('t', { i }));
		expect(pool.started.map((t) => t.args.i)).toEqual([0, 1]);
		pool.started[1].resolve('b');
		await tick();
		expect(pool.started.map((t) => t.args.i)).toEqual([0, 1, 2]);
		pool.started[0].resolve('a');
		pool.started[2].resolve('c');
		await tick();
		expect(pool.started.map((t) => t.args.i)).toEqual([0, 1, 2, 3, 4]);
		pool.started[4].resolve('e');
		pool.started[3].resolve('d');
		expect(await Promise.all(results)).toEqual(['a', 'b', 'c', 'd', 'e']);
	});

	it('a failed task rejects its own promise and frees its place', async () => {
		const pool = manualPool();
		const limiter = createTaskLimiter({ limit: 1, run: pool.run });
		const a = limiter.run('t', { i: 0 });
		const b = limiter.run('t', { i: 1 });
		pool.started[0].reject(new Error('boom'));
		await expect(a).rejects.toThrow('boom');
		await tick();
		expect(pool.started).toHaveLength(2);
		pool.started[1].resolve(7);
		expect(await b).toBe(7);
	});

	it('a run function that throws rejects that task only', async () => {
		let n = 0;
		const limiter = createTaskLimiter({
			limit: 1,
			run: () => {
				if (n++ === 0) throw new Error('sync');
				return Promise.resolve('ok');
			}
		});
		const a = limiter.run('t', {});
		const b = limiter.run('t', {});
		await expect(a).rejects.toThrow('sync');
		expect(await b).toBe('ok');
	});

	it('once the run is stale, queued tasks are rejected unsent; those in flight finish', async () => {
		const pool = manualPool();
		let stale = false;
		const limiter = createTaskLimiter({ limit: 2, run: pool.run, isStale: () => stale });
		const results = [0, 1, 2, 3].map((i) => limiter.run('t', { i }));
		for (const r of results) r.catch(() => {});
		stale = true;
		pool.started[0].resolve('a');
		pool.started[1].resolve('b');
		expect(await results[0]).toBe('a');
		expect(await results[1]).toBe('b');
		await expect(results[2]).rejects.toBeInstanceOf(ComputeSuperseded);
		await expect(results[3]).rejects.toSatisfy(isSuperseded);
		expect(pool.started).toHaveLength(2);
	});

	it('the limit defaults to at least one and ignores nonsense', () => {
		expect(createTaskLimiter({ limit: 0, run: () => {} }).limit).toBe(1);
		expect(createTaskLimiter({ limit: NaN, run: () => {} }).limit).toBe(1);
		expect(createTaskLimiter({ limit: 3.7, run: () => {} }).limit).toBe(3);
		expect(createTaskLimiter({ run: () => {} }).limit).toBeGreaterThanOrEqual(1);
	});
});

describe('seriesTasks', () => {
	it('hands results back by index whatever order they arrive in', async () => {
		const settle = [];
		const jobs = [0, 1, 2, 3].map((i) =>
			i === 2 ? null : () => new Promise((resolve) => (settle[i] = resolve))
		);
		const tasks = seriesTasks(jobs);
		settle[3]('three');
		settle[1]('one');
		settle[0]('zero');
		expect(await tasks.take(0)).toBe('zero');
		expect(await tasks.take(1)).toBe('one');
		expect(await tasks.take(2)).toBeUndefined();
		expect(await tasks.take(3)).toBe('three');
	});

	it('starts every job at once and each only once', async () => {
		let calls = 0;
		const tasks = seriesTasks([() => ++calls, () => ++calls]);
		expect(calls).toBe(2);
		expect(await tasks.take(0)).toBe(1);
		expect(await tasks.take(0)).toBe(1);
		expect(await tasks.take(1)).toBe(2);
	});

	it('a failure belongs to its own index, and an untaken one is not an unhandled rejection', async () => {
		const unhandled = [];
		const onUnhandled = (e) => unhandled.push(e);
		process.on('unhandledRejection', onUnhandled);
		try {
			const tasks = seriesTasks([
				() => Promise.resolve('fine'),
				() => Promise.reject(new Error('late')),
				() => {
					throw new Error('thrown at start');
				}
			]);
			expect(await tasks.take(0)).toBe('fine');
			await expect(tasks.take(2)).rejects.toThrow('thrown at start');
			await tick();
			await tick();
			expect(unhandled).toEqual([]);
			await expect(tasks.take(1)).rejects.toThrow('late');
		} finally {
			process.off('unhandledRejection', onUnhandled);
		}
	});
});
