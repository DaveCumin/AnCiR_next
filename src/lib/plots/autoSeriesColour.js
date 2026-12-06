// A plot series' own colour (Actogram, CircularPhase, QQPlot `colour`; Histogram `fillColour`)
// resolved the way LineClass / PointsClass resolve theirs: the user's pick, else the colour its
// column has in the session's appearance map (one colour per column, across plots), else the
// palette slot of the series' place in its plot; then made unique within the plot.
//
// These series used to COPY getPaletteColor(parent.data.length) into a plain field when they
// were made, so the copy saved as if it were a pick and the appearance map never applied to
// them. Now the field stores only a pick (null: automatic), read through this at draw time.
import { seriesColour } from './appearanceIdentity.js';

/**
 * @param {any} series the series (its `parentPlot.data` gives its place)
 * @param {string|null} explicit the user's pick, or null
 * @returns {string}
 */
export function autoSeriesColour(series, explicit) {
	// The wired column is the series' own `y` (Actogram, CircularPhase) or `column`
	// (Histogram, QQPlot), which seriesColour reads off the series itself. Unique within the
	// plot, like LineClass / PointsClass (appearanceIdentity.js seriesColour).
	return seriesColour(series, explicit);
}

/** A saved colour as a pick: a non-empty string, else null (automatic). */
export function pickedColour(v) {
	return typeof v === 'string' && v !== '' ? v : null;
}
