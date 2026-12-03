// Shared helpers for the class-level SERIES guards (guard.duplicate-names, guard.blank-ends,
// guard.multi-input-independence, guard.rounded-times, guard.finer-than-data,
// guard.search-grids, guard.window-width, guard.event-boundaries, guard.docs-behaviour).
//
// Each of those guards runs every node of a kind (found from the registry, not a hand list) on
// small synthetic series through the real headless engine, and compares the outputs of two
// runs that must agree. This module runs a node and reads its outputs back in a form two runs
// can be compared in: every output key that names one of the run's y columns (the per-y
// families, `cosinory_<yId>`, `resid_<yId>`) is rewritten with the y's POSITION instead
// (`cosinory_#0`), so runs whose columns got different ids line up key by key.
//
// Generalises the 2026-12-03 exemplar findings (studies 36 to 70); see the vault note
// ClaudeNotes/AnCiR/2026-11-10-v82.68-exemplar-bug-fixes-and-guards.md for why the guards
// iterate over the registry.
import { AncirSession, ensureRegistry } from '../src/engine/session.js';
import { appConsts } from '$lib/core/core.svelte.js';
import { getColumnById } from '$lib/core/Column.svelte';
import { displayNameOf } from '$lib/core/columnLabels.js';
import { specOf, engineArgs, importSpecInputs } from './guardSupport.js';

export { ensureRegistry, specOf };

let sessionCount = 0;

/** The registry entry of a table process (throws when it is not registered). */
export function entryOf(name) {
	const e = appConsts.tableProcessMap.get(name);
	if (!e) throw new Error(`no registered table process "${name}"`);
	return e;
}

/** Every registered table process, as [name, entry], sorted by name. */
export const tableProcesses = () =>
	[...appConsts.tableProcessMap.entries()].sort(([a], [b]) => a.localeCompare(b));

/** Every registered column process (transform), as [name, entry], sorted by name. */
export const columnProcesses = () =>
	[...appConsts.processMap.entries()].sort(([a], [b]) => a.localeCompare(b));

/** The registry default of a param (unwrapped from `{val}`), or undefined. */
export function defaultOf(entry, param) {
	const d = entry.defaults?.get?.(param);
	return d && typeof d === 'object' && 'val' in d ? d.val : d;
}

/** The param names a node's registry defaults declare (inputs and bookkeeping excluded). */
export function paramNames(entry) {
	const cif = entry.columnIdFields ?? {};
	const inputs = new Set([...(cif.scalar ?? []), ...(cif.array ?? [])]);
	return [...(entry.defaults?.keys?.() ?? [])].filter((k) => !inputs.has(k) && k !== 'out');
}

/** True for a node with one x input (`xIN`) and a list of y inputs (`yIN`): a series node. */
export function isSeriesNode(entry) {
	const cif = entry.columnIdFields ?? {};
	return (cif.scalar ?? []).includes('xIN') && (cif.array ?? []).includes('yIN');
}

/**
 * The catalogue's params for a node (src/lib/_demos/nodeCatalog.js TP_SPECS, a valid instance
 * of every node), with every input field and `out` removed, so a guard can wire its own columns.
 */
export function catalogueParams(name) {
	const spec = specOf(name);
	const s = new AncirSession(`params-${name}-${sessionCount++}`);
	const ids = importSpecInputs(s, spec, 'p');
	const a = engineArgs(spec, ids);
	const cif = entryOf(name).columnIdFields ?? {};
	for (const f of [...(cif.scalar ?? []), ...(cif.array ?? [])]) delete a[f];
	return a;
}

/** Read every element of a column (null for a missing column). */
export function columnData(id) {
	const c = getColumnById(id);
	return c ? (c.getData() ?? []) : null;
}

/**
 * Run a series node through the engine on the given columns.
 *
 * @param {string} name a registered table process
 * @param {object} o
 * @param {number[]|string[]} o.x the x column (hours, or ISO strings / epoch ms with xType 'time')
 * @param {'number'|'time'} [o.xType]
 * @param {{name:string, values:any[], type?:string}[]} o.ys the y columns, in order
 * @param {object} [o.params] params (merged over the node's defaults by the engine)
 * @param {(ids:{x:number, ys:number[]}) => object} [o.wire] extra args that need the column ids
 * @returns {Promise<{valid:boolean, error?:string, warnings:string[], yIds:number[],
 *   outputs: Map<string, {data:any[], name:string, label:string, type:string}>, args:object}>}
 *   `outputs` is keyed by the normalised key (y ids replaced by `#<position>`).
 */
export async function runSeries(name, { x, xType = 'number', ys, params = {}, wire } = {}) {
	const s = new AncirSession(`series-${name}-${sessionCount++}`);
	// Unused columns first, so the y columns get ids of three digits that no other number in an
	// output key (a segment `_3`, a curve `_c2`) can be mistaken for.
	s.importColumns(Array.from({ length: ID_FLOOR }, (_, i) => ({ name: `pad${i}`, values: [0] })));
	const hasX = (entryOf(name).columnIdFields?.scalar ?? []).includes('xIN');
	const cols = [
		...(hasX && x != null ? [{ name: '__x', type: xType, values: x }] : []),
		...ys.map((y) => ({ name: y.name, type: y.type ?? 'number', values: y.values }))
	];
	const added = s.importColumns(cols);
	const xId = hasX && x != null ? added.shift().id : -1;
	const yIds = added.map((a) => a.id);
	const args = {
		...structuredClone(params),
		...(hasX ? { xIN: xId } : {}),
		yIN: yIds,
		...(wire?.({ x: xId, ys: yIds }) ?? {})
	};
	// A wire that sets a field to undefined removes it (a node with no `yIN`).
	for (const k of Object.keys(args)) if (args[k] === undefined) delete args[k];
	const res = await s.runTableProcess(name, args);
	return readResult(res, yIds, { session: s });
}

const ID_FLOOR = 100;

/** Normalise one output key: each y id it names becomes `#<position>`. */
export function normaliseKey(key, yIds) {
	let k = key;
	yIds.forEach((id, i) => {
		k = k.replace(new RegExp(`(^|_)${id}(?=$|_)`, 'g'), `$1#${i}`);
	});
	return k;
}

/** The engine result as a comparable map of outputs (see runSeries). */
export function readResult(res, yIds, { session } = {}) {
	const outputs = new Map();
	for (const o of res.outputs ?? []) {
		const col = getColumnById(o.columnId);
		outputs.set(normaliseKey(o.key, yIds), {
			key: o.key,
			columnId: o.columnId,
			data: col?.getData() ?? [],
			name: col?.name ?? o.name,
			label: col ? displayNameOf(col) : o.name,
			type: o.type
		});
	}
	return {
		valid: res.valid !== false,
		error: res.error,
		warnings: res.warnings ?? [],
		stats: res.stats ?? null,
		yIds,
		outputs,
		session
	};
}

/** A number, or NaN for every blank spelling (null, undefined, '', NaN, a non-number). */
export const num = (v) => (typeof v === 'number' ? v : v == null || v === '' ? NaN : Number(v));

/**
 * True when two values agree: both blank, or both numbers within `tol` (relative to the larger
 * magnitude, with an absolute floor of `tol`), or equal otherwise (strings, booleans).
 */
export function closeValue(a, b, tol = 1e-9) {
	const na = num(a);
	const nb = num(b);
	const blankA = typeof a !== 'string' || a === '' ? !Number.isFinite(na) : false;
	const blankB = typeof b !== 'string' || b === '' ? !Number.isFinite(nb) : false;
	if (typeof a === 'string' && a !== '' && Number.isNaN(na)) return a === b;
	if (blankA || blankB) return blankA && blankB;
	return Math.abs(na - nb) <= tol * Math.max(1, Math.abs(na), Math.abs(nb));
}

/** The first index where two arrays differ (by closeValue), or -1. Lengths must match. */
export function firstDifference(a, b, tol) {
	if (a.length !== b.length) return Math.min(a.length, b.length);
	for (let i = 0; i < a.length; i++) if (!closeValue(a[i], b[i], tol)) return i;
	return -1;
}

/** A short "where they differ" text for an assertion message. */
export function describeDifference(key, a, b, tol) {
	const i = firstDifference(a, b, tol);
	if (i < 0) return `${key}: equal`;
	return (
		`${key}: lengths ${a.length} vs ${b.length}; first difference at [${i}]: ` +
		`${JSON.stringify(a[i])} vs ${JSON.stringify(b[i])}`
	);
}

/** Deterministic noise (mulberry32). */
export function rng(seed) {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** `n` regular times every `dt` h from `start`. */
export const times = (n, dt = 1, start = 0) => Array.from({ length: n }, (_, i) => start + i * dt);

/** A cosine of `period` h on the times `t`, mean `mesor`, amplitude `amp`, peak at `phase` h, plus noise. */
export function cosine(
	t,
	{ period = 24, mesor = 10, amp = 4, phase = 3, noise = 0.3, seed = 1 } = {}
) {
	const r = rng(seed);
	return t.map(
		(h) => mesor + amp * Math.cos((2 * Math.PI * (h - phase)) / period) + noise * (r() - 0.5)
	);
}

/**
 * Assert-friendly comparison of two runs: every output key of `a` must be in `b` with the same
 * data (within tol), except keys `skip(key)` returns true for. Returns a list of problems.
 */
export function compareRuns(a, b, { tol = 1e-9, skip = () => false, label = 'run' } = {}) {
	const problems = [];
	if (a.valid !== b.valid)
		problems.push(`${label}: valid ${a.valid} vs ${b.valid} (${a.error ?? b.error})`);
	const keysA = [...a.outputs.keys()].filter((k) => !skip(k)).sort();
	const keysB = [...b.outputs.keys()].filter((k) => !skip(k)).sort();
	if (JSON.stringify(keysA) !== JSON.stringify(keysB))
		problems.push(`${label}: output keys ${JSON.stringify(keysA)} vs ${JSON.stringify(keysB)}`);
	for (const k of keysA) {
		const ob = b.outputs.get(k);
		if (!ob) continue;
		const da = a.outputs.get(k).data;
		if (firstDifference(da, ob.data, tol) >= 0)
			problems.push(`${label}: ${describeDifference(k, da, ob.data, tol)}`);
	}
	return problems;
}
