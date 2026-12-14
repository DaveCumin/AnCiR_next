// src/lib/core/dataflowMigration.js
// @ts-nocheck
//
// Phase 4 of the "columns are just node outputs" migration: convert a column's
// legacy inline `processes[]` pipeline into a chain of free operation nodes
// (core.orphanProcesses) + producer columns, on session load.
//
// Topology ("keep the source, derive the result"): the column KEEPS its identity
// (raw / ref / TP-output) and simply loses its inline processes — it becomes the
// pre-process SOURCE. Each process becomes a free node producing a derived column;
// the chain reads the source. Existing consumers of the column (which expected the
// PROCESSED value) are repointed to the final derived column via replaceColumnRefs.
//
// This works uniformly for every column type because the chain reads the column's
// getData() rather than its internals, and because replaceColumnRefs repoints
// column refs / table-process args / plot refs but NOT node inIN — so the chain's
// own reference to the source is never rewritten (no cycle).
//
// Tap columns (refUpToProcessId) are re-anchored to the producer column that now
// represents that step of the source's pipeline.

import { core, appConsts, createOrphanProcess, replaceColumnRefs } from './core.svelte.js';
import { Column } from './Column.svelte';
import { PER_INPUT_PREFIXES } from './reconcileOutputs.js';

function cloneArgs(args) {
	return JSON.parse(JSON.stringify(args ?? {}));
}

/**
 * Migrate one column's inline processes into a chain of free nodes + producer
 * columns, repointing consumers to the final derived column. Records each
 * process id → its producer column id in `stepMap` (for tap re-anchoring).
 * Returns true if migrated.
 */
export function migrateColumnProcesses(col, stepMap) {
	if (!col) return false;
	const procs = [...(col.processes ?? [])];
	if (procs.length === 0) return false;
	if (col.producerNodeId != null) return false; // already in the dataflow model

	const producerType = col.type;
	let inputColId = col.id; // the chain reads the column itself (the source)
	let lastDerivedId = col.id;

	for (const p of procs) {
		const node = createOrphanProcess(p.name, { ...cloneArgs(p.args), inIN: [inputColId] });
		if (!node) return false;
		const derived = new Column({
			type: producerType,
			producerNodeId: `process_${node.id}`,
			producerPort: `out_${inputColId}`,
			producerArtifactKind: 'column'
		});
		core.data.push(derived);
		if (stepMap) stepMap.set(p.id, derived.id);
		inputColId = derived.id;
		lastDerivedId = derived.id;
	}

	// The column is now just the source; drop its inline pipeline.
	col.processes = [];
	// Existing consumers wanted the PROCESSED value → repoint them to the final
	// derived column. The chain's own inIN references are untouched (no cycle).
	replaceColumnRefs(lastDerivedId, col.id);
	// …and the per-input output keys of those consumers follow their input, keeping their
	// columns, as the node's own reconcile would otherwise re-key them to NEW columns.
	rekeyPerInputOutputs(col.id, lastDerivedId);
	return true;
}

/**
 * The output keys of a node that name one of its inputs by id: `<prefix><yId>` for the per-input
 * families (reconcileOutputs.js PER_INPUT_PREFIXES, the node's `yOutKeyPrefix` and every nodeSpec
 * output with a `dynamicPrefix`: `cosinory_`, `resid_`, `col_`), and `<yId>_<name>` (Rhythmicity
 * and Moving Analysis, Split).
 * Returns the key for `newId`, or null when `key` does not name `oldId`.
 */
function rekeyed(key, oldId, newId, prefixes) {
	for (const pre of prefixes) if (key === `${pre}${oldId}`) return `${pre}${newId}`;
	if (key.startsWith(`${oldId}_`)) return `${newId}_${key.slice(String(oldId).length + 1)}`;
	return null;
}

/**
 * After a node's input `oldId` was repointed to `newId`, move each of its per-input output keys
 * to the new id, KEEPING the column. Without this the node's reconcile saw keys for an input it
 * no longer had and one missing for the new input: a node with reuse-on-replace moved one
 * family's column across and made new columns for the rest, the others made new columns for
 * all, so every plot and node wired to the saved outputs lost them ("has a broken reference",
 * exemplar study 67: Remove Trend saved inline on the Cosinor inputs).
 */
export function rekeyPerInputOutputs(oldId, newId) {
	for (const tp of core.tableProcesses ?? []) {
		const out = tp.args?.out;
		if (!out || typeof out !== 'object') continue;
		const entry = appConsts.tableProcessMap?.get?.(tp.name);
		const cif = entry?.columnIdFields ?? {};
		const wired = [...(cif.scalar ?? []), ...(cif.array ?? [])].some((f) => {
			const v = tp.args[f];
			return Array.isArray(v) ? v.includes(newId) : v === newId;
		});
		if (!wired) continue;
		// The app's one list of per-input families (reconcileOutputs.js), plus the node's own.
		// A metric family is not one: its ports hold one value per input, keyed by a count
		// (`period_c2`, a Cosinor curve or a Prewhitening component; `coef_1`), so a key whose
		// count equals the input id is not that input's (`period_c1` on input 1 lost its column).
		const prefixes = [
			...PER_INPUT_PREFIXES,
			entry?.yOutKeyPrefix,
			...(entry?.nodeSpec?.outputs ?? []).filter((o) => !o?.metric).map((o) => o?.dynamicPrefix)
		].filter((pre) => typeof pre === 'string' && pre !== '');
		for (const key of Object.keys(out)) {
			const next = rekeyed(key, oldId, newId, prefixes);
			if (next == null || next in out) continue;
			out[next] = out[key];
			delete out[key];
		}
	}
}

/**
 * Migrate every column's inline processes. Idempotent — a no-op for sessions
 * already in the dataflow model. Tap columns are re-anchored after the main pass.
 * Returns counts.
 */
export function migrateAllInlineProcesses() {
	const stepMap = new Map(); // original process id → producer column id
	let migrated = 0;

	// Pass 1: non-tap columns (build the stepMap the taps will re-anchor against).
	for (const col of [...(core.data ?? [])]) {
		if (col.isTap || (col.refUpToProcessId != null && col.refUpToProcessId !== -1)) continue;
		if (migrateColumnProcesses(col, stepMap)) migrated++;
	}

	// Pass 2: re-anchor taps. "X up to process P" becomes a plain ref to the
	// producer column that now represents X's value after P.
	for (const col of [...(core.data ?? [])]) {
		if (col.refUpToProcessId != null && col.refUpToProcessId !== -1) {
			const producerId = stepMap.get(col.refUpToProcessId);
			if (producerId != null) {
				col.refId = producerId;
				col.refUpToProcessId = null;
				col.isTap = false;
			}
		}
	}

	// Pass 3: migrate any remaining inline processes (e.g. a re-anchored tap that
	// also carried its own processes).
	for (const col of [...(core.data ?? [])]) {
		if (migrateColumnProcesses(col, stepMap)) migrated++;
	}

	return { migrated };
}
