// Saved outputs that duplicate an output the node keeps ("twins"), folded into it on load.
//
// A node's `definition.normaliseArgs(args, { chained })` may take such an output out of its
// saved `out` and hand it back as `{ dropId, keepKey }` (Rhythmicity Analysis: the collected-mode
// `rhythmicityy_<y>` beside the standalone `<y>_power`, saved by engines before v84.1). The
// TableProcess constructor parks it here, and once the whole session is loaded (plots and the
// other nodes exist: a node reconciles its outputs before the plots are rebuilt), the load calls
// foldParkedOutputTwins(): every wire to the dropped column moves to the kept one and the
// dropped column goes. Without this the node's reconcile deleted the column under its wires.
import { core, replaceColumnRefs } from './core.svelte.js';
import { removeColumn } from './Column.svelte';

/** @type {{tp: any, dropId: number, keepKey: string}[]} */
let parked = [];

/** Park a node's twins (from its normaliseArgs) until the load has finished. */
export function parkOutputTwins(tp, twins) {
	for (const t of twins ?? []) {
		if (typeof t?.dropId === 'number' && t.dropId >= 0 && typeof t.keepKey === 'string')
			parked.push({ tp, dropId: t.dropId, keepKey: t.keepKey });
	}
}

/**
 * Move every wire to each parked dropped column onto its kept twin, then remove the dropped
 * column. A twin whose kept output no longer exists keeps its column (nothing to move it to).
 * @returns {number} how many were folded
 */
export function foldParkedOutputTwins() {
	const todo = parked;
	parked = [];
	let folded = 0;
	for (const { tp, dropId, keepKey } of todo) {
		if (!core.tableProcesses.includes(tp)) continue;
		const keepId = tp.args?.out?.[keepKey];
		if (typeof keepId !== 'number' || keepId < 0 || keepId === dropId) continue;
		replaceColumnRefs(keepId, dropId);
		core.rawData.delete(dropId);
		removeColumn(dropId);
		folded++;
	}
	return folded;
}
