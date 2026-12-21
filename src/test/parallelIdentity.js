// @ts-nocheck
// Shared by the *.parallelIdentity tests: the same node, on the same inputs, computed on
// the main thread (the serial reference) and through the worker pool at several pool sizes
// with the workers answering OUT OF ORDER, must give the same value in every position:
// Object.is on every number (so -0 is not 0 and NaN is NaN), the same strings, the same
// keys in the same order.
import { core, appConsts } from '$lib/core/core.svelte.js';
import { Column } from '$lib/core/Column.svelte';
import { TableProcess } from '$lib/core/TableProcess.svelte';
import { buildTableProcessDefaults } from '$lib/core/tpDefaults.js';
import { _setGateOverride } from '$lib/workers/workerGate.js';
import {
	_setWorkerPoolSize,
	pendingComputeTasks,
	setWorkerFactory
} from '$lib/workers/workerPool.js';
import { installLoopbackWorkers, loopbackStats } from '$test/loopbackWorker.js';

/**
 * The first difference between two values, as a path and both sides, or null when they
 * are identical. Numbers by Object.is; arrays by length and position; objects by their
 * keys IN ORDER (so output order is compared too).
 */
export function firstDifference(a, b, path = '$') {
	if (typeof a === 'number' || typeof b === 'number') {
		return Object.is(a, b) ? null : `${path}: ${String(a)} vs ${String(b)}`;
	}
	if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
		return a === b ? null : `${path}: ${String(a)} vs ${String(b)}`;
	}
	const arrA = Array.isArray(a) || ArrayBuffer.isView(a);
	const arrB = Array.isArray(b) || ArrayBuffer.isView(b);
	if (arrA !== arrB) return `${path}: array vs object`;
	if (arrA) {
		if (a.length !== b.length) return `${path}: length ${a.length} vs ${b.length}`;
		for (let i = 0; i < a.length; i++) {
			const d = firstDifference(a[i], b[i], `${path}[${i}]`);
			if (d) return d;
		}
		return null;
	}
	const ka = Object.keys(a);
	const kb = Object.keys(b);
	if (ka.length !== kb.length || ka.some((k, i) => k !== kb[i])) {
		return `${path}: keys [${ka.join(',')}] vs [${kb.join(',')}]`;
	}
	for (const k of ka) {
		const d = firstDifference(a[k], b[k], `${path}.${k}`);
		if (d) return d;
	}
	return null;
}

/** How many numbers a value holds (so a test can say how much it compared). */
export function countNumbers(v) {
	if (typeof v === 'number') return 1;
	if (v === null || typeof v !== 'object') return 0;
	if (Array.isArray(v) || ArrayBuffer.isView(v)) {
		let n = 0;
		for (let i = 0; i < v.length; i++) n += countNumbers(v[i]);
		return n;
	}
	let n = 0;
	for (const k of Object.keys(v)) n += countNumbers(v[k]);
	return n;
}

export function mkCol(values, type = 'number', name = 'c') {
	const c = new Column({ type, data: -1 });
	core.rawData.set(c.id, values);
	c.data = c.id;
	c.name = name;
	if (type === 'time') c.timeFormat = [];
	core.data.push(c);
	return c;
}

export function resetCore() {
	core.data = [];
	core.tableProcesses = [];
	core.rawData = new Map();
}

// 580 rows at 10 min 40 s with jitter and one dropped sample (the user files that first
// crossed the worker gate): 541+ valid pairs for a full series.
export const N = 580;
const T0 = 1774310656000;
const STEP_MS = 640_000;

/** A deterministic stand-in for noise: no generator to seed, the same on every run. */
function wobble(i, k) {
	const v = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453;
	return v - Math.floor(v) - 0.5;
}

/**
 * The inputs: a time x and named y series of every awkward kind.
 *   full0..full5  a daily rhythm with its own phase, amplitude and noise; blanks here and there
 *   short         only 100 values (below the 500-point gate: fitted on the calling thread)
 *   blank         no values at all (nothing to fit)
 *   two           two values (too few to fit)
 *   flat          one constant (a degenerate fit)
 *   noise         no rhythm
 *   negative      values below zero (an exponential trend is refused)
 */
export function makeInputs() {
	const times = [];
	let t = T0;
	for (let i = 0; i < N; i++) {
		times.push(t);
		t += STEP_MS + ((i * 7919) % 5) * 1000;
		if (i === 300) t += STEP_MS;
	}
	const hours = times.map((ms) => (ms - T0) / 3_600_000);
	const full = (k) =>
		hours.map((h, i) => {
			if (i < 3 + k || i % (31 + k) === 5) return null;
			return (
				0.4 +
				0.1 * k +
				(0.25 + 0.05 * k) * Math.cos((2 * Math.PI * (h - 3 * k)) / 24) +
				0.08 * wobble(i, k)
			);
		});
	const series = {};
	for (let k = 0; k < 6; k++) series[`full${k}`] = full(k);
	series.short = hours.map((h, i) =>
		i >= 100 && i < 200 ? 1 + Math.cos((2 * Math.PI * h) / 24) + 0.1 * wobble(i, 9) : null
	);
	series.blank = hours.map(() => null);
	series.two = hours.map((_, i) => (i === 10 ? 1 : i === 400 ? 2 : null));
	series.flat = hours.map(() => 3);
	series.noise = hours.map((_, i) => wobble(i, 21));
	series.negative = hours.map((h, i) => Math.cos((2 * Math.PI * h) / 24) + 0.2 * wobble(i, 5));
	return { times, series };
}

/** Put the inputs into core once; returns the x column and the y columns by name. */
export function buildInputs() {
	resetCore();
	const { times, series } = makeInputs();
	const x = mkCol(times, 'time', 'datetime_utc');
	const ys = {};
	for (const [name, values] of Object.entries(series)) ys[name] = mkCol(values, 'number', name);
	return { x, ys };
}

/** Wait until no worker task is in flight and none has been for a few timer ticks. */
export async function settle() {
	let quiet = 0;
	for (let i = 0; i < 4000 && quiet < 3; i++) {
		await new Promise((r) => setTimeout(r, 1));
		quiet = pendingComputeTasks() === 0 ? quiet + 1 : 0;
	}
}

/** Every wired output column of the node as plain arrays, by out-key (in key order). */
export function outputsOf(tp) {
	const res = {};
	for (const [key, id] of Object.entries(tp.args.out ?? {})) {
		if (typeof id !== 'number' || id < 0) continue;
		const d = core.rawData.get(id);
		res[key] = d == null ? null : Array.from(d);
	}
	return res;
}

/**
 * How the workers answer.
 *   'reversed': the later a task was posted, the sooner it answers, so within every batch
 *     in flight the answers arrive in the opposite order to the series.
 *   'scattered': a fixed, irregular delay per task.
 */
export const ARRIVALS = {
	inOrder: null,
	reversed: (seq) => 12 - (seq % 6) * 2,
	scattered: (seq) => [7, 1, 11, 3, 0, 9, 5][seq % 7]
};

/**
 * Build a fresh node on the given inputs and run its compute function once.
 *
 * @param {string} name  table process name
 * @param {object} params  args over the defaults
 * @param {{x: object, yIN: number[]}} inputs
 * @param {object} mode
 * @param {'off'|'on'|null} mode.gate  'off': main thread; 'on': every series to the pool;
 *   null: the real gate (500+ points to the pool, shorter series on the calling thread)
 * @param {number} [mode.pool]  workers in the pool
 * @param {Function|null} [mode.replyDelay]  see ARRIVALS
 * @param {Function|null} [mode.failTask]  see loopbackWorker.js
 * @param {object} [mode.ctx]  the compute runner's context ({ isStale })
 * @param {(args: object) => string[]} [mode.seedOut]  extra out-keys to give the node
 * @param {Function} [mode.func]  the compute function to run in place of the registered one
 * @returns {Promise<{value: any, error: any, outputs: object, stats: object, tp: object}>}
 */
export async function runNodeOnce(name, params, inputs, mode) {
	const { entry, tp } = await makeNode(name, params, inputs, mode);
	await startPool(mode);
	let value;
	let error = null;
	try {
		value = await (mode.func ?? entry.func)(tp.args, mode.ctx ?? {});
	} catch (e) {
		error = e;
	}
	await settle();
	const stats = poolStats();
	_setGateOverride('off');
	return { value, error, outputs: outputsOf(tp), stats, tp };
}

/**
 * A fresh node on the given inputs, its own first compute (started by the constructor, on
 * the main thread) already over.
 * @returns {Promise<{entry: object, tp: object}>}
 */
export async function makeNode(name, params, inputs, { seedOut = null } = {}) {
	const entry = appConsts.tableProcessMap.get(name);
	const args = {
		...buildTableProcessDefaults(entry, {}),
		...params,
		xIN: inputs.x.id,
		yIN: [...inputs.yIN]
	};
	const outs = entry.definition?.nodeSpec?.outputs ?? [];
	if (outs.some((o) => o.dynamicPrefix === 'resid_')) {
		for (const yId of args.yIN) if (!(`resid_${yId}` in args.out)) args.out[`resid_${yId}`] = -1;
	}
	// Outputs a mounted node adds for itself (per input and statistic), so they are written.
	for (const key of seedOut?.(args) ?? []) if (!(key in args.out)) args.out[key] = -1;
	_setGateOverride('off');
	const tp = new TableProcess({ name, args }, null);
	core.tableProcesses.push(tp);
	await settle();
	return { entry, tp };
}

/**
 * Start a pool for the run under test: `mode.pool` workers answering as `mode.replyDelay`
 * and `mode.failTask` say (loopbackWorker.js), or made by `mode.factory`; then set the gate.
 */
export async function startPool(mode) {
	_setWorkerPoolSize(mode.pool ?? 4);
	if (mode.factory) {
		await installLoopbackWorkers();
		setWorkerFactory(mode.factory);
	} else {
		await installLoopbackWorkers({ replyDelay: mode.replyDelay, failTask: mode.failTask });
	}
	_setGateOverride(mode.gate);
}

/** A copy of what the loopback workers have seen so far. */
export function poolStats() {
	return {
		posted: [...loopbackStats.posted],
		answered: [...loopbackStats.answered],
		maxInFlight: loopbackStats.maxInFlight
	};
}

/** True when the answers did not come back in the order the tasks were posted. */
export function answeredOutOfOrder(stats) {
	return stats.answered.some((s, i) => i > 0 && s < stats.answered[i - 1]);
}
