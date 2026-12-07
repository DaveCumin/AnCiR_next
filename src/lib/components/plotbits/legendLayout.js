// @ts-nocheck
// Legend geometry and automatic placement.
//
// Two jobs, both pure so they can be tested without a browser:
//
// 1. SIZE. The legend box is sized from measured label widths. The plot needs that size too
//    (to reserve room when the legend sits outside the plot area), so the arithmetic lives
//    here and Legend.svelte and the plot class both call it. Two copies of the formula would
//    drift, and the reserved gap would stop matching the drawn box.
//
// 2. PLACEMENT ('best' and 'auto'). A fixed corner is the classic way a legend ends up printed
//    over the data: the paper's cosinor scatterplot had points in every corner and the
//    top-right legend covered a week of them. Both rasterise the drawn marks onto a coarse
//    grid and pick the first candidate position (corners, then edge midpoints) that covers no
//    data. When every inside position covers data they differ:
//      'best' (a NEW legend's default) stays inside and takes the least-covered position, as
//        matplotlib's loc='best' does (legend.py _find_best_position: the first candidate with
//        zero badness, else the lowest badness, ties to the earlier candidate). Where
//        matplotlib counts data vertices and segment crossings inside the box, this counts
//        the grid cells the drawn marks cover, so a marker's size counts too (matplotlib's own
//        TODO there);
//      'auto' moves the legend OUTSIDE the plot area, on the right, when the plot can make
//        room (and takes the least-covered position when it cannot). That shrinks the plot
//        area, which is why it is a choice and not the default (exemplar study 18: a full
//        scatterplot lost half its width).

/**
 * The positions that search the drawn marks for a clear spot ('best' and 'auto'; see the
 * header). Only 'auto' may move the legend outside the plot area.
 */
export const DATA_AVOIDING_POSITIONS = Object.freeze(['best', 'auto']);

/**
 * The position of a legend saved before positions existed (and of a legacy v76.x facet
 * child): top right. Legend.svelte's DEFAULT_POSITION; here so modules that only read JSON
 * (facetMigrationDefaults.js) need not import a component.
 */
export const LEGACY_LEGEND_POSITION = 'topright';

/** Whether a legend position searches the drawn marks for a clear spot. */
export function avoidsData(position) {
	return DATA_AVOIDING_POSITIONS.includes(position);
}

/** Whether a data-avoiding position may move the legend outside the plot area. */
export function mayMoveOutside(position) {
	return position === 'auto';
}

/**
 * Inset the corner presets sit at, and the span the custom fractions map onto.
 *
 * Shared deliberately: because custom placement runs over the SAME inset area,
 * fraction 0 lands exactly where a left preset does and fraction 1 exactly where a
 * right preset does. That is what lets switching to Custom keep the legend
 * precisely where it already was instead of nudging it by the margin. Also the gap
 * between the plot area and an outside legend.
 */
export const LEGEND_MARGIN = 10;

/** Width of the icon (line / marker swatch) column. */
export const LEGEND_ICON_W = 25;
/** Gap between the icon and its label. */
export const LEGEND_ICON_GAP = 4;
/** Extra space after each entry in a horizontal legend. */
export const LEGEND_H_SPACING = 10;

/** Average glyph advance as a fraction of the font size, for when there is no canvas. */
const EST_CHAR_EM = 0.55;

let measureCtx = null;
/** A 2-D context that can measure text, or null where there is none (tests, SSR). */
function textMeasurer() {
	if (measureCtx) return measureCtx;
	if (typeof document === 'undefined') return null;
	try {
		const ctx = document.createElement('canvas').getContext('2d');
		// Only a context that really measures is kept: jsdom has none, and a test that stubs
		// the canvas for painting returns one without measureText.
		if (ctx && typeof ctx.measureText === 'function') measureCtx = ctx;
	} catch {
		// no canvas
	}
	return measureCtx;
}

/**
 * Text widths in px, measured in the figure's family on a canvas, or null when there is no
 * canvas to measure with (tests, SSR), for a caller to estimate instead.
 *
 * @param {string[]} labels
 * @param {number} fontPx
 * @param {string} fontFamily
 * @returns {number[] | null}
 */
export function measureTextWidths(labels, fontPx, fontFamily) {
	const ctx = fontFamily ? textMeasurer() : null;
	if (!ctx) return null;
	ctx.font = `${fontPx}px ${fontFamily}`;
	const widths = labels.map((l) => ctx.measureText(String(l ?? '')).width);
	return widths.every(Number.isFinite) ? widths : null;
}

/**
 * Label widths in px, measured in the figure's family when a canvas is available, else
 * estimated from the character count (tests, SSR).
 *
 * @param {string[]} labels
 * @param {number} fontPx
 * @param {string} fontFamily
 * @returns {number[]}
 */
export function measureLabelWidths(labels, fontPx, fontFamily) {
	return (
		measureTextWidths(labels, fontPx, fontFamily) ??
		labels.map((l) => String(l ?? '').length * fontPx * EST_CHAR_EM)
	);
}

/**
 * The legend's fixed-pixel geometry at a view scale.
 *
 * A workflow-canvas node draws the plot at the node's size and shrinks the TYPE by its
 * `fontScale` (plots/viewBox.js, carried on the view's style). Everything else in the legend
 * must shrink by the same factor, or the node shows a full-size legend on a miniature plot:
 * the inner padding, item spacing, swatch column, gap and inset from the plot edge are what
 * made the box about twice as big, relative to the plot, as in the figure, so 'auto' found no
 * inside spot and pushed the legend off the plot area. One function, so the box a plot
 * reserves and the box Legend.svelte draws are scaled identically.
 *
 * @param {number} [scale] the view's fontScale; 1 (or anything invalid) is the figure itself
 */
export function legendChrome(scale = 1) {
	const s = typeof scale === 'number' && Number.isFinite(scale) && scale > 0 ? scale : 1;
	return {
		scale: s,
		margin: LEGEND_MARGIN * s,
		iconW: LEGEND_ICON_W * s,
		iconGap: LEGEND_ICON_GAP * s,
		hSpacing: LEGEND_H_SPACING * s
	};
}

/**
 * The legend box, in px. At scale 1, unchanged from the formula Legend.svelte always used.
 *
 * @param {object} o
 * @param {number[]} o.labelWidths measured at `fontPx`
 * @param {number} o.fontPx the size the labels are DRAWN at (already view-scaled)
 * @param {number} o.padding inner padding of the box, in figure px
 * @param {number} o.itemSpacing in figure px
 * @param {'vertical'|'horizontal'} o.orientation
 * @param {number} [o.scale] the view's fontScale (see legendChrome)
 * @returns {{width: number, height: number, lineH: number, padding: number}}
 *   `padding` is the scaled inner padding the box was built with
 */
export function legendBoxSize({ labelWidths, fontPx, padding, itemSpacing, orientation, scale }) {
	const n = labelWidths.length;
	if (n === 0) return { width: 0, height: 0, lineH: 0, padding: 0 };
	const c = legendChrome(scale);
	const pad = padding * c.scale;
	const lineH = fontPx + (itemSpacing + 4) * c.scale; // +4 for possible overlap
	if (orientation === 'horizontal') {
		const total = labelWidths.reduce((sum, w) => sum + c.iconW + c.iconGap + w + c.hSpacing, 0);
		return { width: total + pad * 2, height: lineH + pad * 2, lineH, padding: pad };
	}
	const maxLabelW = Math.max(...labelWidths, 0) + 2 * c.scale + pad / 2;
	return {
		width: c.iconW + c.iconGap + maxLabelW + pad * 2,
		height: n * lineH + pad * 2,
		lineH,
		padding: pad
	};
}

/**
 * Where the drawn marks are, as a coarse occupancy grid over the plot area.
 *
 * @param {object} o
 * @param {number} o.width plot-area width, px
 * @param {number} o.height plot-area height, px
 * @param {Array<{px?: ArrayLike<number>, py?: ArrayLike<number>, line?: boolean, radius?: number,
 *   rects?: Array<[number, number, number, number]>}>} o.series
 *   pixel coordinates within the plot area (NaN or null for a gap). `rects` are filled
 *   areas (bars, boxes, text) as [x0, y0, x1, y1], in any corner order.
 * @param {number} [o.cell] grid cell size in px
 * @returns {{cols: number, rows: number, cell: number, grid: Uint8Array}}
 */
export function buildOccupancy({ width, height, series, cell = 4 }) {
	const cols = Math.max(1, Math.ceil(width / cell));
	const rows = Math.max(1, Math.ceil(height / cell));
	const grid = new Uint8Array(cols * rows);
	const ok = (v) => typeof v === 'number' && Number.isFinite(v);
	const mark = (x, y, r) => {
		const c0 = Math.floor((x - r) / cell);
		const c1 = Math.floor((x + r) / cell);
		const r0 = Math.floor((y - r) / cell);
		const r1 = Math.floor((y + r) / cell);
		for (let rr = Math.max(0, r0); rr <= Math.min(rows - 1, r1); rr++) {
			for (let cc = Math.max(0, c0); cc <= Math.min(cols - 1, c1); cc++) grid[rr * cols + cc] = 1;
		}
	};
	const fill = ([ax, ay, bx, by]) => {
		if (![ax, ay, bx, by].every(ok)) return;
		const x0 = Math.min(ax, bx);
		const y0 = Math.min(ay, by);
		const c0 = Math.max(0, Math.floor(x0 / cell));
		const c1 = Math.min(cols - 1, Math.floor(Math.max(ax, bx) / cell));
		const r0 = Math.max(0, Math.floor(y0 / cell));
		const r1 = Math.min(rows - 1, Math.floor(Math.max(ay, by) / cell));
		for (let rr = r0; rr <= r1; rr++) for (let cc = c0; cc <= c1; cc++) grid[rr * cols + cc] = 1;
	};
	for (const s of series ?? []) {
		for (const r of s.rects ?? []) fill(r);
		const { px, py } = s;
		const n = Math.min(px?.length ?? 0, py?.length ?? 0);
		const r = Math.max(0, s.radius ?? 0);
		let prevX = null;
		let prevY = null;
		for (let i = 0; i < n; i++) {
			const x = px[i];
			const y = py[i];
			if (!ok(x) || !ok(y)) {
				prevX = prevY = null;
				continue;
			}
			mark(x, y, r);
			if (s.line && prevX !== null) {
				// Walk the segment in half-cell steps so a long, sparse line still marks
				// every cell it crosses.
				const dx = x - prevX;
				const dy = y - prevY;
				const steps = Math.ceil(Math.hypot(dx, dy) / (cell / 2));
				for (let k = 1; k < steps; k++) {
					mark(prevX + (dx * k) / steps, prevY + (dy * k) / steps, 0);
				}
			}
			prevX = x;
			prevY = y;
		}
	}
	return { cols, rows, cell, grid };
}

/** Fraction of the grid cells under a box that hold data. */
export function coveredFraction(occ, x, y, w, h) {
	const { cols, rows, cell, grid } = occ;
	const c0 = Math.max(0, Math.floor(x / cell));
	const c1 = Math.min(cols - 1, Math.floor((x + w) / cell));
	const r0 = Math.max(0, Math.floor(y / cell));
	const r1 = Math.min(rows - 1, Math.floor((y + h) / cell));
	if (c1 < c0 || r1 < r0) return 0;
	let hit = 0;
	for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) hit += grid[r * cols + c];
	return hit / ((c1 - c0 + 1) * (r1 - r0 + 1));
}

/**
 * Candidate positions inside the plot area, in preference order: corners first (top right
 * is the convention), then edge midpoints. Same inset as the fixed presets.
 */
export function insideCandidates(plotW, plotH, boxW, boxH, margin) {
	const L = margin;
	const R = plotW - boxW - margin;
	const T = margin;
	const B = plotH - boxH - margin;
	const CX = (plotW - boxW) / 2;
	const CY = (plotH - boxH) / 2;
	return [
		{ name: 'topright', x: R, y: T },
		{ name: 'topleft', x: L, y: T },
		{ name: 'bottomright', x: R, y: B },
		{ name: 'bottomleft', x: L, y: B },
		{ name: 'top', x: CX, y: T },
		{ name: 'bottom', x: CX, y: B },
		{ name: 'right', x: R, y: CY },
		{ name: 'left', x: L, y: CY }
	];
}

/**
 * Covering less than this fraction of a box's cells counts as clear. Not zero: one stray
 * point grazing a corner of the box should not push the legend off the plot.
 */
export const CLEAR_FRACTION = 0.01;

/**
 * Choose the legend's position.
 *
 * @param {object} o
 * @param {{cols:number, rows:number, cell:number, grid:Uint8Array}} o.occupancy over the plot area
 *   as it would be drawn WITHOUT an outside reservation
 * @param {number} o.plotW
 * @param {number} o.plotH
 * @param {number} o.boxW
 * @param {number} o.boxH
 * @param {number} o.margin
 * @param {boolean} [o.allowOutside] whether the plot can reserve room on its right
 * @returns {{outside: boolean, name: string, x: number, y: number, covered: number}}
 *   x, y relative to the plot area (ignored when outside)
 */
export function chooseLegendPlacement({
	occupancy,
	plotW,
	plotH,
	boxW,
	boxH,
	margin,
	allowOutside = false
}) {
	// A legend bigger than the plot area cannot sit inside it without covering data.
	const fits = boxW + 2 * margin <= plotW && boxH + 2 * margin <= plotH;
	const candidates = fits ? insideCandidates(plotW, plotH, boxW, boxH, margin) : [];
	let best = null;
	for (const c of candidates) {
		const covered = coveredFraction(occupancy, c.x, c.y, boxW, boxH);
		if (covered <= CLEAR_FRACTION) return { outside: false, ...c, covered };
		if (!best || covered < best.covered) best = { outside: false, ...c, covered };
	}
	if (allowOutside) return { outside: true, name: 'outsideright', x: 0, y: 0, covered: 0 };
	return (
		best ?? { outside: false, name: 'topright', x: plotW - boxW - margin, y: margin, covered: 1 }
	);
}
