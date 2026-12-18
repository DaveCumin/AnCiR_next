import { untrack } from 'svelte';

// Where the guided-tour card renders.
//
// A modal <dialog> (showModal) makes everything outside it inert: no clicks, whatever the
// z-index, and a popover in the top layer is inert too. So while a Modal is open, the tour
// card is rendered INSIDE the topmost one (Modal.svelte renders `tourCard.snippet`), and
// TourOverlay renders it in place only when no Modal is open. The card stays
// position: fixed, so it sits where TourOverlay places it either way.

/** Ids of the open Modal dialogs, topmost last. */
export const modalStack = $state([]);

/** The tour card, as a snippet TourOverlay hands over (null when no tour is running). */
export const tourCard = $state({ snippet: null });

/** Register an open Modal; returns the function that unregisters it. Untracked, so the
 *  effect that calls it does not also depend on the stack it writes. */
export function pushModal(id) {
	untrack(() => modalStack.push(id));
	return () =>
		untrack(() => {
			const i = modalStack.indexOf(id);
			if (i !== -1) modalStack.splice(i, 1);
		});
}
