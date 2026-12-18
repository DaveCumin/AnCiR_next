/**
 * Wall-clock checks that a busy machine does not fail.
 *
 * A single timing is at the mercy of whatever else the machine is doing: a full suite runs
 * several test files at once, and the release gate runs beside builds and parity. Those
 * delays only ever ADD time, so the fastest of a few runs is close to the code's own cost
 * while one slow run (a garbage collection, a busy core) is ignored. The budgets stay as
 * they were; a real regression is slow on every run and still fails.
 *
 * @template T
 * @param {() => T} fn the work to time (run `tries` times; keep it side-effect free)
 * @param {{ tries?: number }} [opts]
 * @returns {{ ms: number, value: T }} the fastest run's time in ms, and the last run's result
 */
export function fastestRun(fn, { tries = 3 } = {}) {
	let ms = Infinity;
	let value;
	for (let i = 0; i < tries; i++) {
		const t0 = performance.now();
		value = fn();
		ms = Math.min(ms, performance.now() - t0);
	}
	return { ms, value };
}
