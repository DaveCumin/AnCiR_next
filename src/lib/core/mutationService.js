// src/lib/core/mutationService.js
// @ts-nocheck
import { applyOp, applyOps, recordGraphMutation } from './operations.js';
import { core, appConsts } from './core.svelte.js';

/**
 * Whether `key` is an arg of this free table process that decides WHICH output ports it has:
 * one of its definition's `outputShapingArgs` (Cosinor's `useFixedPeriod` / `Ncurves`, a fit's
 * `model`, Moving Analysis's `analysis`, Split's `splitTimes`), or one of its column inputs
 * (`columnIdFields`: a per-input port such as `trendy_<yId>` comes and goes with its input).
 * The node reconciles those ports a microtask after the edit (it must not build Columns
 * inside an effect), removing a port's column and every wire into it.
 */
function reshapesOutputs(tpId, key) {
	const tp = (core.tableProcesses ?? []).find((t) => t.id === tpId);
	const def = tp ? appConsts.tableProcessMap?.get?.(tp.name)?.definition : null;
	if (!def) return false;
	const inputs = [...(def.columnIdFields?.scalar ?? []), ...(def.columnIdFields?.array ?? [])];
	return (
		(Array.isArray(def.outputShapingArgs) && def.outputShapingArgs.includes(key)) ||
		inputs.includes(key)
	);
}

/**
 * Typed public API for graph mutations. All mutation-emitting code in the
 * UI should go through this service (or through Phase 2's paramDiffWatcher
 * bridge for legacy `core.data[i].args.x = ...` style writes).
 *
 * Each method translates a friendly call into the canonical `applyOp(op)`
 * invocation. Methods that create entities return the new instance (or null
 * if the op no-opped).
 */
export const mutationService = {
	// --- Plot ops ---
	addPlot(plotData) {
		const inv = applyOp({ kind: 'addPlot', plotData });
		if (!inv) return null;
		return core.plots.find((p) => p.id === inv.id) ?? null;
	},
	removePlot(id) {
		applyOp({ kind: 'removePlot', id });
	},
	setPlotProperty(id, key, value) {
		applyOp({ kind: 'setPlotProperty', id, key, value });
	},
	setPlotPosition(id, position) {
		applyOp({ kind: 'setPlotPosition', id, ...position });
	},
	// Replace a plot's inner data object (plot.plot) from a serialized snapshot.
	// Records a single undo entry; used to make plot input wiring undoable.
	setPlotInner(id, inner) {
		applyOp({ kind: 'setPlotInner', id, inner });
	},
	// One path of one facet panel's override (plan 1.6). `value` undefined removes it.
	setFacetOverride(id, unitKey, path, value) {
		const op = { kind: 'setFacetOverride', id, unitKey, path };
		if (value !== undefined) op.value = value;
		applyOp(op);
	},

	// Replace a plot's metric-output map ({ key: colId }), deep-copied (see operations.js).
	setPlotMetricOut(id, metricOut) {
		return applyOp({ kind: 'setPlotMetricOut', id, metricOut });
	},

	// Patch one actogram marker rule's settings IN PLACE as one undo step (no inner rebuild).
	setMarkerRule(id, ruleId, patch) {
		return applyOp({ kind: 'setMarkerRule', id, ruleId, patch });
	},

	// --- Column ops ---
	addColumn(columnData) {
		const inv = applyOp({ kind: 'addColumn', columnData });
		if (!inv) return null;
		return core.data.find((c) => c.id === inv.id) ?? null;
	},
	removeColumn(id) {
		applyOp({ kind: 'removeColumn', id });
	},
	// Rename in place (same id, same data, same wires).
	renameColumn(id, name) {
		return applyOp({ kind: 'renameColumn', id, name });
	},
	// One raw-series cell (a time cell edited in a Table plot), as one undo step.
	setRawCell(columnId, row, value) {
		return applyOp({ kind: 'setRawCell', columnId, row, value });
	},
	addProcess(columnId, processType, args = {}) {
		const inv = applyOp({ kind: 'addProcess', columnId, processType, args });
		if (!inv) return null;
		const col = core.data.find((c) => c.id === columnId);
		return col?.processes.find((p) => p.id === inv.processId) ?? null;
	},
	removeProcess(columnId, processId) {
		applyOp({ kind: 'removeProcess', columnId, processId });
	},
	setProcessArg(columnId, processId, key, value) {
		applyOp({ kind: 'setProcessArg', columnId, processId, key, value });
	},

	// --- Free TableProcess ops (no parent Table) ---
	addFreeTableProcess(tpType, args = {}) {
		const inv = applyOp({ kind: 'addFreeTableProcess', tpType, args });
		if (!inv) return null;
		return core.tableProcesses.find((tp) => tp.id === inv.tpId) ?? null;
	},
	removeFreeTableProcess(tpId) {
		applyOp({ kind: 'removeFreeTableProcess', tpId });
	},
	setFreeTableProcessArg(tpId, key, value) {
		const op = { kind: 'setFreeTableProcessArg', tpId, key, value };
		// An edit that changes the node's ports is recorded as a graph gesture, so the port
		// reconcile it sets off (columns removed or added, wires into them scrubbed) is folded
		// into the same undo step: one undo brings the ports back with their column ids, data
		// and wires, and redo removes them again (see recordGraphMutation's settling window).
		// As a plain op, undo restored only the arg and left the ports gone, or an output map
		// naming columns that no longer existed.
		if (reshapesOutputs(tpId, key)) {
			recordGraphMutation(() => applyOp(op));
			return;
		}
		applyOp(op);
	},

	// --- Free (orphan) process ops: a process node not yet owned by a column.
	// Used by dataflow wiring to record a free process's input column (inIN).
	setOrphanProcessArg(processId, key, value) {
		applyOp({ kind: 'setOrphanProcessArg', processId, key, value });
	},

	// --- Stored values ---
	setStoredValue(name, entry) {
		applyOp({ kind: 'setStoredValue', name, entry });
	},
	removeStoredValue(name) {
		applyOp({ kind: 'removeStoredValue', name });
	},
	renameStoredValue(oldName, newName) {
		applyOp({ kind: 'renameStoredValue', oldName, newName });
	},

	// --- Appearance maps ---
	// Replace both maps in one undoable step. Used by "Apply style", which rewrites an
	// unknown number of records at once and must reverse as a single gesture.
	setAppearanceMaps(series, categories) {
		applyOp({ kind: 'setAppearanceMaps', series, categories });
	},

	// --- Column refs ---
	replaceColumnRefs(newColId, oldColId) {
		applyOp({ kind: 'replaceColumnRefs', newColId, oldColId });
	},
	swapColumnRefs(idA, idB) {
		applyOp({ kind: 'swapColumnRefs', idA, idB });
	},

	// --- Batch ---
	// Applies each op as its OWN history entry (N ops → N undo steps).
	batch(ops) {
		applyOps(ops);
	},
	// Applies a group of ops as a SINGLE atomic history entry (one undo reverses
	// the whole group). Use when several ops together form one user gesture,
	// e.g. removing a wired input (clear inIN + drop its producer column).
	atomicBatch(ops) {
		return applyOp({ kind: 'batch', ops });
	},
	// Runs `fn` (any mix of direct core writes, cascades and ops) and records everything it
	// changed as ONE undo step whose inverse restores the touched entities with their ids,
	// data and references. Use for gestures with a cascade no single op describes: deleting
	// nodes, deleting a wire into an analysis (its per-input output columns go too), paste.
	// Nested calls fold into the outermost. Returns `fn`'s result.
	record(fn) {
		return recordGraphMutation(fn);
	},

	/**
	 * Delete a data node: its columns, then the group itself, as one undo step. (Ungrouping,
	 * which keeps the columns as their own nodes, is core's removeGroup.)
	 */
	deleteGroupWithData(groupId) {
		return recordGraphMutation(() => {
			const group = core.groups.find((g) => g.id === groupId);
			if (!group) return;
			for (const id of [...(group.sourceColumnIds ?? [])]) {
				if (core.data.some((c) => c.id === id)) applyOp({ kind: 'removeColumn', id });
			}
			core.groups = core.groups.filter((g) => g.id !== groupId);
			delete core.nodeNotes[groupId];
		});
	}
};
