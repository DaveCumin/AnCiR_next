// The phase reference a NEW node starts with, from its x (review 2026-11-30, item 7).
//
// Pure and import-free, so the MCP Worker's draft normalizer (mcp/src/emit/normalizer.js, run
// by plain node and bundled into the Worker) can share the app's own rule, like
// periodRangeDefaults.js. The app applies it through
// tableProcesses/phaseReferenceAuto.svelte.js; utils/phaseReference.js re-exports it.

/**
 * Clock time of day on a time column; hours after the first sample on anything else (clock
 * time needs a real time axis). A saved node never asks: it keeps the reference it stored.
 *
 * @param {{type?: string}|null|undefined} xCol
 * @returns {'start'|'clock'}
 */
export function autoPhaseReference(xCol) {
	return xCol?.type === 'time' ? 'clock' : 'start';
}
