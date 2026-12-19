// @ts-nocheck
// Operation counters for the bookkeeping that runs around the analyses: how often the compute
// host re-walks its targets, the process-node graph is rebuilt, an axis redraws, and the page's
// layout is read. Plain numbers (never reactive), so counting costs an increment and changes
// nothing. Read by the operation-count bounds (bookkeepingCounts.svelte.test.js), which fail
// when a change brings back work that grows with the session (P9, P11, P12, P13 in the vault
// TODO note), and by the load-perf harness through the dev hooks.

/** @type {Record<string, number>} */
export const opCounts = {
	/** NodeComputeHost: evaluations of the claim test over compute targets. */
	unclaimed: 0,
	/** NodeComputeHost: walks of the whole session for its compute targets. */
	targetWalks: 0,
	/** ProcessNode: process-node graph builds. */
	graphBuilds: 0,
	/** Axis: redraws (the d3 axis drawn into its group). */
	axisRuns: 0,
	/** Reads that can force a synchronous layout (getBoundingClientRect, getScreenCTM, scroll sizes). */
	layoutReads: 0
};

export function countOp(name, n = 1) {
	opCounts[name] = (opCounts[name] ?? 0) + n;
}

export function resetOpCounts() {
	for (const k of Object.keys(opCounts)) opCounts[k] = 0;
}
