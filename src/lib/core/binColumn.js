// @ts-nocheck
/**
 * THE RULE for a binned column (owner decision, 2026-12-13): a bin's value is its CENTRE,
 * start + width / 2. Not its start, and not the mean of the sample times in it, so it holds
 * for uneven sampling and for a bin with missing points. Everything that reads the column
 * (getData, a process input, an analysis, a plot axis) gets centres; `binWidth` is the bin's
 * full width, and a bar is drawn over [centre - width / 2, centre + width / 2).
 *
 * Two kinds of column carry bins, and they store them differently:
 *
 *  - type 'bin' (Bin Data on a number x, import-time binning): the stored values are the bin
 *    STARTS, as every saved session and import has them, and reading adds half the width
 *    (binCentresFromStarts). A uniform column has one `binWidth`; a custom-edges column has
 *    `binWidth` null and its edges in `cutsList`, and its centre is the midpoint of the two
 *    edges of each bin.
 *  - type 'time' written by Bin Data on a time x: the stored values are the centres
 *    themselves, as epoch ms, and the column says so with `binAnchor` = BIN_ANCHOR_CENTRE
 *    (beside `binWidth`, in hours). The column stays a real time column, so its zone, clock
 *    time and phase reference work as for any other.
 *
 * `binAnchor` is also the migration marker. Bin Data used to write bin STARTS into that time
 * column, with no marker, and a session saved then holds those starts. They load as they
 * were (no shift is applied to stored values), a bar drawn from them still starts at the
 * stored time, and the node writes centres and the marker the next time it computes, which
 * the app does for every node of a loaded session.
 *
 * WHERE A BINNED SERIES STARTS (2026-12-13): at the START of its first bin, not at its first
 * centre (binSeriesLead). So "hours since start" of a centre-anchored time column counts from
 * the first bin's start (Column.hoursSinceStart and utils/phaseReference.js timeOriginMs: the
 * first value is half a width, not 0), and a binned series and the raw series it came from
 * share hour 0 whenever the bins begin at the first sample. The nodes that lay their own
 * grid from "the first sample" do the same for either x type: the Average Profile fold
 * origin, the first day and epoch of Nonparametric RA and the Circadian Function Index, and
 * the first window of Moving Analysis all begin at the first bin's start (with custom edges,
 * the first bin's lower edge).
 *
 * Moving Analysis also sets `binWidth` on its x output (the window length) but labels each
 * window as its Label setting says (start, centre or end) and sets no `binAnchor`.
 */

/** `binAnchor` of a time column whose values are bin centres. */
export const BIN_ANCHOR_CENTRE = 'centre';

const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * Half the width of the bin that starts at `start`, for a type 'bin' column: half of
 * `binWidth`, or with custom edges half the distance to the next edge. 0 when the column
 * carries neither (nothing to centre on).
 * @param {number} start
 * @param {{binWidth?: number|null, cutsList?: number[]|null}} col
 */
export function binHalfWidth(start, col) {
	if (finite(col?.binWidth)) return col.binWidth / 2;
	const cuts = col?.cutsList;
	if (Array.isArray(cuts)) {
		for (let i = 0; i < cuts.length; i++) {
			if (cuts[i] > start) return (cuts[i] - start) / 2;
		}
	}
	return 0;
}

/**
 * The centres of a type 'bin' column from its stored starts. A missing or non-finite start
 * stays as it is.
 * @param {ArrayLike<any>} starts
 * @param {{binWidth?: number|null, cutsList?: number[]|null}} col
 * @returns {any[]}
 */
export function binCentresFromStarts(starts, col) {
	const out = new Array(starts.length);
	for (let i = 0; i < starts.length; i++) {
		const x = starts[i];
		out[i] = finite(x) ? x + binHalfWidth(x, col) : x;
	}
	return out;
}

/**
 * How far before its first value a binned series starts: half the first bin's width when the
 * column's values are bin centres (a type 'bin' column as read; a time column with
 * `binAnchor`), else 0. In the units the column's values are analysed in: hours for a time
 * column, x units for a 'bin' column. `first` is the series' first (smallest) value as read,
 * needed only for custom edges, where the first bin's lower edge is the largest edge below it.
 * @param {{type?: string, binWidth?: number|null, binAnchor?: string|null,
 *   cutsList?: number[]|null}|null|undefined} col
 * @param {number} [first]
 * @returns {number}
 */
export function binSeriesLead(col, first = NaN) {
	if (!col) return 0;
	if (col.type === 'time') return timeBinLeadHours(col);
	if (col.type !== 'bin') return 0;
	if (finite(col.binWidth)) return col.binWidth / 2;
	const cuts = col.cutsList;
	if (Array.isArray(cuts) && finite(first)) {
		let lower = -Infinity;
		for (const c of cuts) if (finite(c) && c < first && c > lower) lower = c;
		if (finite(lower)) return first - lower;
	}
	return 0;
}

/**
 * binSeriesLead for a series given as its analysis values (`t`: hours since start for a time
 * column, the values as read otherwise): the first value is the smallest finite one.
 * @param {object|null|undefined} col
 * @param {ArrayLike<any>|null|undefined} t
 * @returns {number}
 */
export function binSeriesLeadOf(col, t) {
	if (!col || (col.type !== 'time' && col.type !== 'bin')) return 0;
	let first = Infinity;
	for (let i = 0; i < (t?.length ?? 0); i++) {
		const v = t[i];
		if (finite(v) && v < first) first = v;
	}
	return binSeriesLead(col, first);
}

/**
 * Hours from a bin's start to the value a TIME column holds for it: half the width when the
 * column stores centres (`binAnchor`), 0 for one that stores starts (a session saved before
 * the marker, or no bins at all). What a bar-drawing plot subtracts to find the bar's left
 * edge.
 * @param {{type?: string, binWidth?: number|null, binAnchor?: string|null}} col
 */
export function timeBinLeadHours(col) {
	return col?.type === 'time' && col.binAnchor === BIN_ANCHOR_CENTRE && finite(col.binWidth)
		? col.binWidth / 2
		: 0;
}
