// @ts-check
// The noise a spectrum's significance is tested against (`background` on a Periodogram or FFT
// plot series, `pgBackground` / `fftBackground` on a Rhythmicity Analysis node):
//   'white'  independent samples: Baluev's (2008) family-wise line for Lomb-Scargle, Fisher's g
//            (1929) for the FFT;
//   'red'    AR(1) noise with the record's own persistence: REDFIT (Schulz and Mudelsee 2002)
//            for Lomb-Scargle, Torrence and Compo (1998) for the FFT, a PER-FREQUENCY test.
//
// A NEW series or node starts with 'red' (activity records are autocorrelated, so the white-noise
// test is optimistic) and stores it, so the Python and R exports reproduce it. A SAVED one that
// stored no background is read as 'white': sessions saved before v84.2 had only the white-noise
// test, and that is what they were computed with. The ports read an absent value the same way.
//
// Its own dependency-free module, as utils/periodRangeDefaults.js, so the MCP draft normalizer
// (mcp/src/emit/normalizer.js, bundled into the Worker) gives a drafted node or series the same
// default as the palette, the add-series button and the headless engine.

/** The backgrounds a series or node can be tested against. */
export const SIGNIFICANCE_BACKGROUNDS = Object.freeze(['white', 'red']);

/** What a NEW series or node starts with. */
export const NEW_SIGNIFICANCE_BACKGROUND = 'red';

/** What a saved series or node that stored no (or an unknown) background is read with. */
export const SAVED_SIGNIFICANCE_BACKGROUND = 'white';

/** A Rhythmicity Analysis node's backgrounds when it is NEW (its definition's newNodeArgs). */
export const NEW_RHYTHMICITY_BACKGROUNDS = Object.freeze({
	pgBackground: NEW_SIGNIFICANCE_BACKGROUND,
	fftBackground: NEW_SIGNIFICANCE_BACKGROUND
});

/**
 * The background a NEW series is built with: a valid one it was given, else red.
 * @param {unknown} value
 */
export function newSeriesBackground(value) {
	return SIGNIFICANCE_BACKGROUNDS.includes(/** @type {string} */ (value))
		? /** @type {'white'|'red'} */ (value)
		: NEW_SIGNIFICANCE_BACKGROUND;
}

/**
 * The background a SAVED series is loaded with: the stored one, else white.
 * @param {unknown} value
 */
export function savedSeriesBackground(value) {
	return SIGNIFICANCE_BACKGROUNDS.includes(/** @type {string} */ (value))
		? /** @type {'white'|'red'} */ (value)
		: SAVED_SIGNIFICANCE_BACKGROUND;
}

// A new Periodogram series' Lomb-Scargle alpha (PeriodogramDataclass lsAlpha's default).
const NEW_LS_ALPHA = 0.05;

/**
 * The significance fields a NEW spectrum series built as JSON carries (the MCP draft
 * normalizer and the in-app AI edit build plots that way, then load them with fromJSON, which
 * reads a series as SAVED): the red-noise background, and for a periodogram its alpha. Without
 * `lsAlpha`, a periodogram series with a stored threshold style (both builders store one) loads
 * as one saved before its significance line existed, with the line hidden.
 * @param {string} plotType  'periodogram', 'fft', or any other plot type (nothing to add)
 * @returns {{lsAlpha?: number, background?: 'red'|'white'}}
 */
export function newSpectrumSeriesFields(plotType) {
	if (plotType === 'periodogram')
		return { lsAlpha: NEW_LS_ALPHA, background: NEW_SIGNIFICANCE_BACKGROUND };
	if (plotType === 'fft') return { background: NEW_SIGNIFICANCE_BACKGROUND };
	return {};
}
