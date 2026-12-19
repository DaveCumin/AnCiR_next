// @ts-nocheck
/* global $effect */
// A claimed compute hash outlives the component instance that claimed it.
//
// REPORTED 2026-12-19 (found while fixing e2e failures): an analysis node whose panel is
// destroyed while its compute is in flight (it has claimed the input hash in the node memo but
// not yet published the result) left the hash claimed with no result. The next instance of the
// same node found the claim, so it neither computed nor restored: it showed placeholder stats
// ("Residual SE: NaN") and registered no stored values until an input changed. A user gets
// there by collapsing a node, switching views, or deleting and undoing while it computes.
//
// The runner (asyncCompute.js) now carries the claim through to the memo whatever happens to
// the instance that started it: the result is published to the memo by the run itself (not by
// an $effect of the component, which dies with it), a failure releases the claim and wakes the
// instances that were waiting on it, a result whose claim has moved on is dropped, and a run
// another instance already has in flight for the same inputs is joined, not repeated.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync } from 'svelte';
import { createComputeRunner } from './asyncCompute.js';
import { nodeMemo, memoClear, memoForget } from './computeMemo.js';

const node = () => ({ id: 7 });
let p;

/** A promise settled from outside, so a compute can be held in flight. */
function gate() {
	let resolve, reject;
	const promise = new Promise((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

/** One mounted instance of the node: its memo handle, runner and local result. */
function instance() {
	const memo = nodeMemo(p, 'tableprocess');
	const inst = { memo, result: undefined, error: null, commits: 0 };
	inst.runner = createComputeRunner({
		memo,
		label: 'test',
		payload: () => inst.result,
		setError: (m) => (inst.error = m)
	});
	inst.run = (hash, work) =>
		inst.runner.run(hash, work, (v) => {
			inst.commits++;
			inst.result = v;
		});
	return inst;
}

const macrotask = () => new Promise((r) => setTimeout(r, 0));
async function drain() {
	for (let i = 0; i < 4; i++) {
		flushSync();
		await macrotask();
	}
	flushSync();
}

beforeEach(() => {
	memoClear();
	p = node();
	vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('a claim outlives the instance that made it', () => {
	it('a destroyed owner still publishes its result, and a new instance picks it up', async () => {
		const a = instance();
		const g = gate();
		a.memo.hash = 'H'; // the effect claims, then starts the deferred run
		const done = a.run('H', () => g.promise);
		// a's panel is destroyed here (nothing of it runs any more but the run in flight).
		const b = instance();
		const got = [];
		const unfollow = b.memo.follow('H', (v) => got.push(v));
		expect(b.memo.has('H')).toBe(false);
		expect(b.memo.hash).toBe('H'); // b does not compute: H is in hand elsewhere
		g.resolve({ rmse: 0.5 });
		await done;
		await drain();
		expect(got).toEqual([{ rmse: 0.5 }]);
		expect(b.memo.has('H')).toBe(true);
		// And an instance mounted after it landed restores it.
		const c = instance();
		expect(c.memo.has('H')).toBe(true);
		expect(c.memo.payload).toEqual({ rmse: 0.5 });
		unfollow();
	});

	it('a late result whose inputs have moved on never overwrites the newer one', async () => {
		const a = instance();
		const g = gate();
		const late = a.run('H1', () => g.promise);
		await macrotask(); // a's work is under way
		// a is destroyed; the inputs change and b computes them.
		const b = instance();
		await b.run('H2', async () => ({ v: 2 }));
		expect(b.memo.payload).toEqual({ v: 2 });
		g.resolve({ v: 1 });
		expect(await late).toBe('stale');
		expect(a.commits).toBe(0);
		const c = instance();
		expect(c.memo.hash).toBe('H2');
		expect(c.memo.payload).toEqual({ v: 2 });
	});

	it('a late result for a deleted node is dropped, not cached again', async () => {
		const a = instance();
		const g = gate();
		const late = a.run('H', () => g.promise);
		await macrotask();
		memoForget(p, 'tableprocess');
		g.resolve({ v: 1 });
		expect(await late).toBe('stale');
		expect(instance().memo.has('H')).toBe(false);
	});

	it("a destroyed owner's failure wakes a waiting instance, which computes and shows it", async () => {
		const a = instance();
		const g = gate();
		a.memo.hash = 'H';
		a.run('H', () => g.promise);
		await macrotask();
		// b mounts: its compute effect sees H claimed and waits.
		const b = instance();
		let failNow = true;
		let effectRuns = 0;
		const stop = $effect.root(() => {
			$effect(() => {
				effectRuns++;
				if (b.memo.hash !== 'H') {
					b.memo.hash = 'H';
					b.run('H', async () => {
						if (failNow) throw new Error('singular');
						return { v: 1 };
					});
				}
			});
		});
		flushSync();
		expect(effectRuns).toBe(1);
		g.reject(new Error('singular'));
		await drain();
		// Woken once, it computed, failed itself and shows the failure; it does not retry
		// its own failure forever.
		expect(b.error).toBe('singular');
		const runsAfterFailure = effectRuns;
		await drain();
		expect(effectRuns).toBe(runsAfterFailure);
		expect(effectRuns).toBeLessThanOrEqual(3);
		failNow = false;
		stop();
	});

	it('the instance that failed is not woken by its own release', async () => {
		const a = instance();
		let effectRuns = 0;
		const stop = $effect.root(() => {
			$effect(() => {
				effectRuns++;
				if (a.memo.hash !== 'H') {
					a.memo.hash = 'H';
					a.run('H', async () => {
						throw new Error('boom');
					});
				}
			});
		});
		await drain();
		expect(a.error).toBe('boom');
		expect(effectRuns).toBe(1);
		stop();
	});

	it('two instances asking for the same inputs at once share one compute', async () => {
		const a = instance();
		const b = instance();
		let calls = 0;
		const g = gate();
		const work = () => {
			calls++;
			return g.promise;
		};
		const ra = a.run('H', work);
		const rb = b.run('H', work);
		await macrotask();
		g.resolve({ v: 1 });
		expect(await ra).toBe('ok');
		expect(await rb).toBe('ok');
		expect(calls).toBe(1);
		expect(a.result).toEqual({ v: 1 });
		expect(b.result).toEqual({ v: 1 });
	});

	it('a run asked for before another instance landed the same inputs does not redo them', async () => {
		const a = instance();
		const b = instance();
		let calls = 0;
		const work = async () => {
			calls++;
			return { v: 1 };
		};
		// Both deferred; a's work is synchronous and lands before b's turn comes.
		const ra = a.run('H', work);
		const rb = b.run('H', work);
		expect(await ra).toBe('ok');
		expect(await rb).toBe('ok');
		expect(calls).toBe(1);
	});

	it('the same instance asking again (Retry, Recalculate) does compute again', async () => {
		const a = instance();
		let calls = 0;
		const work = async () => ({ v: ++calls });
		await a.run('H', work);
		await a.run('H', work);
		expect(calls).toBe(2);
		expect(a.memo.payload).toEqual({ v: 2 });
	});

	it('while a compute is in flight only that compute publishes for its hash', async () => {
		const a = instance();
		const g = gate();
		a.memo.hash = 'H';
		a.run('H', () => g.promise);
		// A newly mounted instance mirrors its own placeholder into the memo.
		const b = instance();
		b.memo.payload = { rmse: NaN };
		expect(b.memo.has('H')).toBe(false);
		g.resolve({ rmse: 0.5 });
		await drain();
		expect(b.memo.payload).toEqual({ rmse: 0.5 });
	});
});
