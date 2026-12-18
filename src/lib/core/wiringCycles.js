// src/lib/core/wiringCycles.js
// @ts-nocheck
//
// No node may take its own results as input.
//
// Wiring a Cosinor's Mesor output back into the same Cosinor's Values input made a loop: the
// fit reads the column the fit writes. The same goes for any output further downstream (the
// Mesor smoothed by another node, then wired back). This module answers the one question every
// wiring path asks: "does this column depend on that node?" The pickers leave such columns out
// (ColumnSelector, through the owner context in nodeOwner.js) and the canvas refuses such a
// wire (WorkflowEditor.connectColumnToInput).
//
// Unlike columnAncestry.js, which follows ONE parent and stops at a fork (it names where a
// column came from), this walk follows EVERY input of every producer: one path back to the
// node is enough to make a loop.
//
// The three ways a column is computed from others are the same three columnAncestry.js
// describes: a referential column reads `refId`; a dataflow column is an output port of a free
// process (`producerNodeId` = "process_<id>"), computed from all of that process's inputs; a
// TableProcess output is listed in the node's `args.out`, computed from all of its inputs.
import { core } from './core.svelte.js';
import { getProducerProcess } from './producerRuntime.js';
import { liveInputIds } from './reconcileOutputs.js';

// A malformed graph must not hang a picker. The walk visits each column once, so this only
// bounds a pathological session.
const MAX_VISITS = 100000;

const isColumnId = (v) => Number.isInteger(v) && v >= 0;

/** An `args.out` value read back as a column id, or null (`Number(null)` is 0, a real id). */
function outValueToColumnId(v) {
	if (typeof v === 'number') return isColumnId(v) ? v : null;
	if (typeof v === 'string' && /^\d+$/.test(v)) return Number(v);
	return null;
}

/** Every column id a TableProcess writes (its `args.out` values, arrays included). */
export function tableProcessOutputIds(tp) {
	const ids = new Set();
	const out = tp?.args?.out;
	if (!out || typeof out !== 'object') return ids;
	for (const value of Object.values(out)) {
		for (const v of Array.isArray(value) ? value : [value]) {
			const id = outValueToColumnId(v);
			if (id != null) ids.add(id);
		}
	}
	return ids;
}

/** Every column id a free process node produces (its producer columns). */
function freeProcessOutputIds(proc) {
	const tag = `process_${proc?.id}`;
	return new Set((core.data ?? []).filter((c) => c.producerNodeId === tag).map((c) => c.id));
}

/**
 * The output column ids of a node, given as a TableProcess or a free process. A TableProcess
 * has `args.out`; a free process does not (its outputs are producer columns).
 */
export function nodeOutputIds(owner) {
	if (!owner) return new Set();
	if (owner.args && 'out' in owner.args) return tableProcessOutputIds(owner);
	return freeProcessOutputIds(owner);
}

/** Column id → the TableProcess whose `args.out` lists it. Built once per walk. */
function tpByOutput() {
	const map = new Map();
	for (const tp of core.tableProcesses ?? []) {
		for (const id of tableProcessOutputIds(tp)) if (!map.has(id)) map.set(id, tp);
	}
	return map;
}

/**
 * Every column id a node reads: its wired ports (reconcileOutputs.liveInputIds: the `*IN`
 * args, CollectColumns' `colIds`, LongToWide's `valueColIds`) plus the columns a Formula names
 * inline in its tokens (`{ type: 'col', id }`).
 */
export function nodeInputIds(node) {
	const ids = liveInputIds(node);
	for (const t of Array.isArray(node?.args?.tokens) ? node.args.tokens : []) {
		if (t?.type === 'col' && isColumnId(t.id)) ids.add(t.id);
	}
	return ids;
}

/** Every column the given column is computed from, one hop up (all of them). */
function directSources(col, byOutput) {
	const out = [];
	if (isColumnId(col.refId)) out.push(col.refId);
	if (col.producerNodeId != null) {
		const proc = getProducerProcess(col.producerNodeId);
		if (proc) out.push(...nodeInputIds(proc));
	}
	const tp = byOutput.get(col.id);
	if (tp) out.push(...nodeInputIds(tp));
	return out;
}

/**
 * A checker for one node: `(columnId) => true` when that column is one of the node's own
 * outputs or is computed (at any depth) from one of them, so wiring it into the node would
 * close a loop. Build it once per picker render; each call walks only the column's upstream.
 *
 * @param {object|null} owner a TableProcess or a free process; null checks nothing
 * @returns {(columnId: number) => boolean}
 */
export function makeCycleCheck(owner) {
	const own = nodeOutputIds(owner);
	if (!own.size) return () => false;
	const byId = new Map((core.data ?? []).map((c) => [c.id, c]));
	const byOutput = tpByOutput();
	const memo = new Map();
	return (columnId) => {
		const start = Number(columnId);
		if (!isColumnId(start)) return false;
		if (memo.has(start)) return memo.get(start);
		const seen = new Set();
		const stack = [start];
		let found = false;
		while (stack.length && seen.size < MAX_VISITS) {
			const id = stack.pop();
			if (seen.has(id)) continue;
			seen.add(id);
			if (own.has(id)) {
				found = true;
				break;
			}
			const col = byId.get(id);
			if (col) stack.push(...directSources(col, byOutput));
		}
		memo.set(start, found);
		return found;
	};
}

/** One-off form of makeCycleCheck. */
export function wouldCreateCycle(owner, columnId) {
	return makeCycleCheck(owner)(columnId);
}

/** The plain-words refusal shown when a wire would loop. */
export const CYCLE_REFUSAL =
	"A node can't use its own results as input. Wire in a column that comes from somewhere else.";
