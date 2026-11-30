// @ts-nocheck
// A new Categorical tests node reads its input format from the data.
//
// `dataFormat` says how the two wired columns are laid out: 'paired' (two variables, one row
// per subject) or 'groups' (two columns, one per group). The flat default, groups, is wrong
// for tidy one-row-per-subject data (a treatment column and an outcome column), where it
// cross-tabulates each column against the union of both columns' labels: chi-squared = 400
// for 200 subjects, whatever the data. So a NEW node starts with the layout its columns most
// likely have (utils/chisquare.js inferCategoricalFormat: the same number of rows and no
// value in common means one row per subject), written into `dataFormat` once both columns
// hold data.
//
// WHICH NODES FOLLOW THEIR DATA. Only one carrying `dataFormatAuto: true`, which comes from
// the definition's `newNodeArgs` (buildTableProcessDefaults: the palette and the in-app AI
// edit), never from `defaults` (fillDefaults would stamp it onto every saved session's node
// on load and silently change its results). A loaded node without the flag keeps its stored
// format, or the 'groups' that fillDefaults gives one saved without it, exactly as before. A
// node created with an explicit format (an AI edit or an MCP call that names one) does not
// follow either.
//
// The compute function, the MCP engine and the Python / R ports never read the flag: the node
// writes the resolved format into `dataFormat`, so a saved session always carries the format
// its results came from. The first time the user picks a format the flag is cleared, and it
// is never set again. Same design as the Rayleigh test's unit (unitAuto.svelte.js).
//
// Goodness of fit takes one column and does not use `dataFormat`: nothing is inferred then.
import { untrack } from 'svelte';
import { inferCategoricalFormat } from '$lib/utils/chisquare.js';
import { mutationService } from '$lib/core/mutationService.js';
import { paramDiffWatcher } from '$lib/core/paramDiffWatcher.svelte.js';

/**
 * The args a new node starts with, on top of its defaults. A creator that names a format
 * keeps it: only a node created without one follows its data.
 * @param {object} [explicit]  args the creator set explicitly (an AI edit's params)
 */
export function newDataFormatArgs(explicit = {}) {
	return { dataFormatAuto: explicit?.dataFormat == null };
}

/**
 * Write the inferred format into `args.dataFormat` when the node follows its data. Returns
 * true when it changed anything; a remount over the same data writes nothing.
 * @param {object} args  the node's p.args
 * @param {object|null} xCol  the first wired column
 * @param {object|null} yCol  the second wired column
 */
export function applyAutoDataFormat(args, xCol, yCol) {
	if (!args?.dataFormatAuto || args.testType === 'goodness' || !xCol || !yCol) return false;
	const format = inferCategoricalFormat(xCol.getData?.() ?? [], yCol.getData?.() ?? []);
	if (!format || args.dataFormat === format) return false;
	args.dataFormat = format;
	return true;
}

/**
 * Component hook: keep a following node's format on its data. Re-runs when the flag, the
 * wired columns, their data or the test change; NOT when the format itself changes, so
 * undoing the automatic write does not re-trigger it.
 * @param {{id: number, args: object}} p  the table process
 * @param {() => Array<object|null>} getCols  returns [xCol, yCol] (reactive read)
 */
export function useDataFormatAuto(p, getCols) {
	$effect(() => {
		if (!p.args.dataFormatAuto) return;
		if (p.args.testType === 'goodness') return;
		const [xCol, yCol] = getCols();
		void xCol?.getDataHash;
		void yCol?.getDataHash;
		untrack(() => {
			// The node's own write, not an edit: no undo step of its own (undoing the wiring
			// that caused it is the step, and the format is read again on the next wiring).
			if (applyAutoDataFormat(p.args, xCol, yCol))
				paramDiffWatcher.followOwnWrite(p.id, 'dataFormat');
		});
	});
}

/**
 * The user picks a format on a node that was following its data: from then on the format is
 * theirs. The choice and the end of the following are one undo step.
 * @param {{id: number, args: object}} p  the table process
 * @param {string} dataFormat
 */
export function takeOverDataFormat(p, dataFormat) {
	mutationService.atomicBatch([
		{ kind: 'setFreeTableProcessArg', tpId: p.id, key: 'dataFormatAuto', value: false },
		{ kind: 'setFreeTableProcessArg', tpId: p.id, key: 'dataFormat', value: dataFormat }
	]);
}
