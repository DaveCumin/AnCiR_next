// @ts-nocheck
// A new Cosinor fits a fixed 24 h period on a clock-time x (UX review 2026-12-18, U36).
//
// The free-period fit has no analytic test: its p-value and confidence intervals show "–" until
// the user finds and ticks "Use fixed period". A non-technical user reads that as a broken node.
// On a time x the period of a daily rhythm is the 24 h the app is about, so a NEW node whose x is
// a time column fits a fixed period (`fixedPeriod`, 24 h by default) and reports the F-test p and
// the CIs. On a number x the unit of x is unknown (24 of what?), so it keeps the free fit.
//
// Same design as the phase reference (phaseReferenceAuto.svelte.js). Only a node carrying
// `fixedPeriodAuto: true` follows its x; the flag comes from the definition's `newNodeArgs`
// (the palette, the in-app AI edit, the MCP engine's fillOmittedArgs), never from `defaults`, so
// a saved session's node keeps its stored `useFixedPeriod` (or the `false` a session saved before
// this reported). A creator that names `useFixedPeriod` keeps it. The compute functions and the
// Python / R ports never read the flag: the node writes the resolved choice into
// `useFixedPeriod`, so a saved session always carries the fit its results came from. The first
// time the user ticks or unticks "Use fixed period" the flag is cleared, for good.
import { untrack } from 'svelte';
import { paramDiffWatcher } from '$lib/core/paramDiffWatcher.svelte.js';

/**
 * The args a new node starts with, on top of its defaults.
 * @param {object} [explicit]  args the creator set explicitly (an AI edit's params)
 */
export function newFixedPeriodArgs(explicit = {}) {
	return { fixedPeriodAuto: explicit?.useFixedPeriod == null };
}

/** What a following node fits on this x: a fixed period on a time column, else the free fit. */
export function autoUseFixedPeriod(xCol) {
	return xCol?.type === 'time';
}

/**
 * Write the choice into `args.useFixedPeriod` when the node follows its x. Returns true when it
 * changed anything; a remount over the same x writes nothing.
 * @param {object} args  the node's p.args
 * @param {object|null} xCol  the x column
 */
export function applyAutoFixedPeriod(args, xCol) {
	if (!args?.fixedPeriodAuto || !xCol) return false;
	const want = autoUseFixedPeriod(xCol);
	if (args.useFixedPeriod === want) return false;
	args.useFixedPeriod = want;
	return true;
}

/**
 * Component hook: keep a following node's choice on its x. Re-runs when the flag, the x column
 * or its type change; NOT when `useFixedPeriod` itself changes, so undoing the automatic write
 * does not re-trigger it.
 * @param {{id: number, args: object}} p  the table process
 * @param {() => object|null} getXCol  returns the x column (reactive read)
 */
export function useFixedPeriodAuto(p, getXCol) {
	$effect(() => {
		if (!p.args.fixedPeriodAuto) return;
		const col = getXCol();
		if (!col) return;
		void col.type;
		untrack(() => {
			// The node's own write, not an edit: no undo step of its own (undoing the wiring
			// that caused it is the step).
			if (applyAutoFixedPeriod(p.args, col)) {
				paramDiffWatcher.followOwnWrite(p.id, 'useFixedPeriod');
			}
		});
	});
}

/** Call when the user ticks or unticks "Use fixed period": from then on it is theirs. */
export function stopFollowingFixedPeriod(args) {
	if (args?.fixedPeriodAuto) args.fixedPeriodAuto = false;
}
