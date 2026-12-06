// @ts-nocheck
// One column namer for the whole live session, shared by every reader (core/columnLabels.js
// columnNamer / columnDisplayName / displayNameOf).
//
// Why shared: every column picker, node row, legend and table labels columns, and each used to
// build its own namer per label or per list. A namer indexes every node output and, for a
// per-input output ("Residuals: activity (2)"), resolves every other input of the node too, so
// with a few thousand columns a session took minutes to load (exemplar studies 01, 39, 54,
// 56: 2026-12-04). Here the names of all columns are worked out once, in ONE $derived, and
// every reader looks its answers up.
//
// Why it stays right: the namer fills its memos inside this derived's evaluation and is then
// frozen, so everything a memoized answer read (column names and types, node args and outputs,
// plot outputs) is a dependency of this derived. Any change to any of it marks the derived
// dirty; every reader read the derived, so every reader re-runs and gets a namer rebuilt from
// the new state. A question the memos do not hold (a stand-in column, a label for a key no
// column carries) is worked out afresh in the reader, which then tracks its own inputs.
//
// Module-level on purpose: a derived created inside an effect goes inert when that effect
// re-runs (see the derived_inert note in the ancir-new-node skill); this one has no owner.
import { core } from './core.svelte.js';
import { getColumnById } from './Column.svelte';
import { createColumnNamer } from './outputLabels.js';

const live = $derived.by(() => {
	const namer = createColumnNamer(core, { byId: getColumnById });
	for (const col of core.data ?? []) {
		try {
			namer(col);
		} catch {
			// Not memoized: a reader asking for this column works it out (and meets the error)
			// itself, as it did before names were shared.
		}
	}
	return namer.freeze();
});

/** The shared, frozen namer over the live session: `(col) => displayName`, plus its helpers. */
export function liveColumnNamer() {
	return live;
}

/**
 * The shared namer when `state` is the live session, else null (a caller building for a
 * session of its own, as tests and the headless engine do, makes its own namer).
 */
export function liveColumnNamerFor(state) {
	return state === core ? live : null;
}
