// The timing of the dot that travels each canvas wire once (EdgeFlowDot.svelte). Pure, so it
// can be tested without mounting the canvas.

/** How long one dot takes to travel its wire, in seconds (the `flowDot` animation). */
export const FLOW_DOT_DURATION_S = 1.5;
/** The latest any dot may start, in seconds after its wire is drawn. */
export const FLOW_DOT_MAX_STAGGER_S = 2;
/** The stagger each wire adds, in seconds, before the cap. */
const FLOW_DOT_STEP_S = 0.1;

/**
 * Start delay, in seconds, of the travelling dot on the wire at `index`.
 *
 * Wires start one after another, each at a random point within its own window, so a graph
 * lights up from its first wire to its last. The window grows by 0.1 s per wire up to
 * FLOW_DOT_MAX_STAGGER_S and no further: uncapped, the last of 842 wires started 80 s after
 * the canvas was drawn, and while any dot is running the browser repaints the whole canvas
 * on every frame (efficiency review 2026-12-20, finding 1). Up to 20 wires the delay is what
 * it always was.
 *
 * @param {number} index the wire's place in the edge list.
 * @param {number} [random] a number in [0, 1); injectable for tests.
 * @returns {number}
 */
export function flowDotDelay(index, random = Math.random()) {
	return Math.min(index * FLOW_DOT_STEP_S, FLOW_DOT_MAX_STAGGER_S) * random;
}
