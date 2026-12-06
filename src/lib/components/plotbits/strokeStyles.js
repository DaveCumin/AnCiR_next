/**
 * The dash vocabulary, and the only one. `stroke` is written straight into
 * `stroke-dasharray`, so these are real dasharray values ('solid' is not one, which is
 * why the browser renders it as an unbroken line).
 *
 * A plain module (no component) so BOTH its readers can import it without a cycle:
 * Line.svelte (where the user picks from it; it re-exports this) and
 * plots/appearanceIdentity.js (the identity map's dash order). While it lived in
 * Line.svelte the two imported each other, which only held together while
 * appearanceIdentity happened to be evaluated first; the moment something in core's
 * import graph reached Line.svelte first (the scatterplot Overlay component), the
 * identity map saw `STROKE_STYLES` as undefined.
 *
 * The appearance system used to carry its OWN list ('', '6 3', '2 2', …) that shared not
 * one entry with this select, so turning on "vary marker shape" wrote a dash no option
 * matched and the Style dropdown went blank — a control that shows nothing and appears
 * to reject what you choose.
 */
export const STROKE_STYLES = ['solid', '5, 5', '2, 2', '5, 2'];

/**
 * The default style of a significance line on a spectrum (the Periodogram's chi-squared
 * threshold, Lomb-Scargle white-noise line and red-noise level; the FFT's Fisher's g line
 * and red-noise level): dashed and thin, as the correlogram's confidence bounds, so it is
 * not read as a second spectrum. Only a NEW series (or one stored without a style) takes
 * it; a saved style is kept as saved. tools/ancir_runtime.py mirrors these values.
 */
export const THRESHOLD_LINE_STROKE = '5, 5';
export const THRESHOLD_LINE_WIDTH = 1.5;
/** The red-noise BACKGROUND (an expected spectrum, not a bound): dotted, at the same width. */
export const BACKGROUND_LINE_STROKE = '2, 2';

/**
 * A stroke style in words, for text that points at a line on the plot ("the dashed curve").
 * Anything outside the vocabulary (a typed dasharray) is called dashed.
 * @param {unknown} stroke
 */
export function strokeStyleName(stroke) {
	if (stroke == null || stroke === 'solid' || stroke === '') return 'solid';
	if (stroke === '2, 2') return 'dotted';
	if (stroke === '5, 2') return 'long-dashed';
	return 'dashed';
}
