// What a NEW plot looks like before anyone has styled it (UX review 2026-12-18, U39).
//
// These are defaults for plots made from now on. A plot in a saved session is never restyled
// by them: each rule is carried by a field the plot saves (the scatterplot series'
// `autoMarks`, the legend's `hideWhenSingle`, the actogram's `axisTitles` and `rowLabels`),
// and a file without the field loads as it was drawn before the field existed.

/** A time series with more points than this is drawn as a line, not as points. */
export const AUTO_LINE_MIN_POINTS = 200;

/**
 * Whether a series whose marks are automatic draws a line (and no points) or points (and no
 * line): a line when x is time and there are more than AUTO_LINE_MIN_POINTS points. Two
 * thousand radius-4 dots on a time axis merge into a band that hides the shape of the record.
 * @param {string|undefined} xType the x column's type ('time', 'number', 'category', ...)
 * @param {number} count the number of points
 */
export function autoMarksDrawLine(xType, count) {
	return xType === 'time' && Number(count) > AUTO_LINE_MIN_POINTS;
}

/**
 * The width of the line an automatic series draws. A long record crosses the plot hundreds of
 * times; at the line's usual width (3) neighbouring cycles merge. A width the user sets, or a
 * series saved with its own, is kept (Line.svelte).
 */
export const AUTO_LINE_WIDTH = 1.5;

/**
 * The titles of a new actogram's two axes. The time axis counts hours within the period,
 * which is the hour of the day when the period is 24 h; the rows are days then, and periods
 * (cycles of the chosen length) otherwise. With date labels the rows already say what they
 * are, and with none there is nothing to title.
 * @param {{ periodHrs?: number, rowLabels?: 'none'|'period'|'date' }} [plot]
 * @returns {{ x: string, rows: string }}
 */
export function actogramAxisTitles({ periodHrs = 24, rowLabels = 'period' } = {}) {
	const daily = Number(periodHrs) === 24;
	return {
		x: daily ? 'Hour of day' : 'Hour of period',
		rows: rowLabels !== 'period' ? '' : daily ? 'Day' : 'Period'
	};
}
