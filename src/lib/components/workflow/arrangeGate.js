// @ts-nocheck
// When a loaded session may be arranged and shown (WorkflowEditor's pass after a load).
//
// A loaded session is mounted out of sight, then arranged (overlapping nodes moved apart, the
// view fitted to the window), then shown: the first frame the user sees is the final one. It
// used to be shown as it mounted, at 100% in the top left corner, and re-fitted 350 ms after
// the last node: every example opened and then jumped.
//
// The arrangement reads the nodes' drawn sizes, so it waits until they have stopped changing:
// an analysis lists its results a moment after it mounts (its card grows), a plot draws its
// preview. "Stopped" is: no compute task in flight, and no node size, output column or plot
// axis changed for STILL_MS. A session whose computes run long (tens of seconds in the
// workers) is not held back for them: after MAX_WAIT_MS it is arranged and shown as it is, and
// a card that grows later moves its neighbours out of the way as it always did
// (settleOverlaps.js, nudgeForGrowth).

/** Nothing changed size, wrote an output or drew an axis for this long: sizes are final. */
export const STILL_MS = 80;
/** Arrange and show whatever is still running, this long after the last node was mounted. */
export const MAX_WAIT_MS = 1000;

/**
 * @param {object} s
 * @param {number} s.now
 * @param {number} s.since when the wait began (the last node was mounted)
 * @param {number} s.lastChange when a node size, an output column or a plot axis last changed
 * @param {number} s.pending compute tasks in flight
 * @returns {boolean} the session may be arranged and shown now
 */
export function readyToArrange({ now, since, lastChange, pending }) {
	if (now - since >= MAX_WAIT_MS) return true;
	if (pending > 0) return false;
	return now - Math.max(since, lastChange) >= STILL_MS;
}

/**
 * Follows a signature of the drawn node sizes from one check to the next.
 * @returns {(signature: string, now: number) => number} call with the signature now; returns
 *   when it last changed (the first call counts as a change)
 */
export function sizeWatch() {
	let last = null;
	let changedAt = 0;
	return (signature, now) => {
		if (signature !== last) {
			last = signature;
			changedAt = now;
		}
		return changedAt;
	};
}
