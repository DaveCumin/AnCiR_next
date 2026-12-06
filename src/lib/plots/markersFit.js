/**
 * Whether a series' markers can be drawn without running together.
 *
 * A spectrum puts a marker on every point of a dense grid (the Periodogram's trial periods,
 * the FFT's frequencies at a fine step), and markers at the default radius ran together into
 * a beaded line that hid the spectrum's shape (Periodogram 2026-12-03, FFT 2026-12-07). They
 * are drawn only when the points on screen are, on median, at least a marker's width apart
 * (2 radius + 1 px); otherwise the line carries the spectrum.
 *
 * Judge it on the plot's width before a legend takes its share, as the legend's own width
 * depends on whether the markers are drawn. Mirrored by tools/ancir_runtime.py markers_fit.
 *
 * @param {ArrayLike<number>} xs the x values as drawn, in axis units
 * @param {ArrayLike<number>} lims the x axis domain [lo, hi] (a linear axis)
 * @param {number} width the axis length in px
 * @param {unknown} radius the marker radius in px (not a number reads as 0)
 * @returns {boolean} true when they fit, or when there is nothing to judge
 */
export function markersFit(xs, lims, width, radius) {
	const [lo, hi] = lims ?? [];
	if (!(hi > lo) || !(width > 0)) return true;
	const px = [];
	for (const v of xs ?? []) {
		if (Number.isFinite(v) && v >= lo && v <= hi) px.push(((v - lo) / (hi - lo)) * width);
	}
	if (px.length < 2) return true;
	px.sort((a, b) => a - b);
	const gaps = [];
	for (let i = 1; i < px.length; i++) gaps.push(px[i] - px[i - 1]);
	gaps.sort((a, b) => a - b);
	const mid = gaps.length >> 1;
	const median = gaps.length % 2 ? gaps[mid] : (gaps[mid - 1] + gaps[mid]) / 2;
	return median >= 2 * (Number(radius) || 0) + 1;
}
