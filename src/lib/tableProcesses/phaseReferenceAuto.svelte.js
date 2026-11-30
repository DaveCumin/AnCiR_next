// @ts-nocheck
// A new node's phase reference follows its x (review 2026-11-30, item 7).
//
// Every node with phase outputs (acrophase, bathyphase, onsets, M10 / L5 onsets, profile bin
// times) has a `phaseReference`: 'start' (hours after the first sample) or 'clock' (clock time
// of day in the x column's zone). The flat default, 'start', reads like clock time and is not:
// "acrophase 5.3 h" on a record that begins at 08:00 is 13:19 on the clock. So a NEW node whose
// x is a time column reports clock time of day, and one whose x is a plain number column keeps
// 'start' (clock time needs a real time axis).
//
// WHICH NODES FOLLOW THEIR X. Only one carrying `phaseReferenceAuto: true`, which comes from
// the definition's `newNodeArgs` (buildTableProcessDefaults: the palette and the in-app AI
// edit; the MCP engine's fillOmittedArgs), never from `defaults` (fillDefaults would stamp it
// onto every saved session's node on load and silently move its phases). A loaded node without
// the flag keeps its stored reference, or the 'start' that a session saved before the option
// reported, exactly as before. A node created with an explicit reference does not follow.
//
// The compute functions, the MCP engine and the Python / R ports never read the flag: the node
// writes the resolved reference into `phaseReference`, so a saved session always carries the
// reference its results came from. The first time the user picks a reference the flag is
// cleared, and it is never set again. Same design as the Rayleigh test's unit
// (unitAuto.svelte.js).
import { untrack } from 'svelte';
import { autoPhaseReference } from '$lib/utils/phaseReference.js';
import { mutationService } from '$lib/core/mutationService.js';
import { paramDiffWatcher } from '$lib/core/paramDiffWatcher.svelte.js';

/**
 * The args a new node starts with, on top of its defaults. A creator that names a reference
 * keeps it: only a node created without one follows its x.
 * @param {object} [explicit]  args the creator set explicitly (an AI edit's params)
 */
export function newPhaseReferenceArgs(explicit = {}) {
	return { phaseReferenceAuto: explicit?.phaseReference == null };
}

/**
 * Write the reference into `args.phaseReference` when the node follows its x. Returns true
 * when it changed anything; a remount over the same x writes nothing.
 * @param {object} args  the node's p.args
 * @param {object|null} xCol  the x column
 */
export function applyAutoPhaseReference(args, xCol) {
	if (!args?.phaseReferenceAuto || !xCol) return false;
	const ref = autoPhaseReference(xCol);
	if (args.phaseReference === ref) return false;
	args.phaseReference = ref;
	return true;
}

/**
 * Component hook: keep a following node's reference on its x. Re-runs when the flag, the x
 * column or its type change; NOT when the reference itself changes, so undoing the automatic
 * write does not re-trigger it.
 * @param {{id: number, args: object}} p  the table process
 * @param {() => object|null} getXCol  returns the x column (reactive read)
 */
export function usePhaseReferenceAuto(p, getXCol) {
	$effect(() => {
		if (!p.args.phaseReferenceAuto) return;
		const col = getXCol();
		if (!col) return;
		void col.type;
		untrack(() => {
			// The node's own write, not an edit: no undo step of its own (undoing the wiring
			// that caused it is the step, and the reference is read again on the next wiring).
			if (applyAutoPhaseReference(p.args, col)) {
				paramDiffWatcher.followOwnWrite(p.id, 'phaseReference');
			}
		});
	});
}

/**
 * The user picks a reference on a node that was following its x: from then on it is theirs.
 * The choice and the end of the following are one undo step.
 * @param {{id: number, args: object}} p  the table process
 * @param {string} reference
 */
export function takeOverPhaseReference(p, reference) {
	mutationService.atomicBatch([
		{ kind: 'setFreeTableProcessArg', tpId: p.id, key: 'phaseReferenceAuto', value: false },
		{ kind: 'setFreeTableProcessArg', tpId: p.id, key: 'phaseReference', value: reference }
	]);
}

/**
 * A definition's `newNodeArgs` with the phase-reference following added to what the node
 * already gives a new node (an object, or a function of the creator's explicit args).
 * @param {object|((explicit: object) => object)} [base]
 * @returns {(explicit?: object) => object}
 */
export function withNewPhaseReference(base) {
	return (explicit = {}) => ({
		...(typeof base === 'function' ? base(explicit) : (base ?? {})),
		...newPhaseReferenceArgs(explicit)
	});
}
