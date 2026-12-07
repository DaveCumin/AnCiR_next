// @ts-nocheck
// The reactive half of legend placement, shared by every plot that draws a legend.
//
// legendLayout.js holds the pure geometry (box size, occupancy grid, candidate choice). This
// class wires it to a plot: it measures the legend box from the plot's own items and figure
// style, rasterises the plot's marks through a callback the plot supplies, resolves 'best' and
// 'auto' (legendLayout.js header), and says how much room an OUTSIDE legend takes from the
// plot area and where it goes.
//
// THE ONE RULE THAT KEEPS THIS ACYCLIC. The plot's drawing area depends on the reservation,
// and the reservation depends on the decision, so the decision must be made on the area
// BEFORE any reservation: the host exposes `basePlotWidth` / `basePlotHeight` (padding only),
// and the obstacles callback must map data with scales built from domains and those base
// sizes, never with the plot's own scales (whose ranges depend on the reservation).
//
// Host contract (all reactive getters on the plot class):
//   legend           LegendClass
//   getLegendItems   the legend's items
//   viewStyle        the figure style the legend is drawn with
//   basePlotWidth    plot-area width before an outside legend is reserved
//   basePlotHeight   plot-area height before an outside legend is reserved
import { resolveStyle } from '$lib/plots/figureStyle.js';
import {
	LEGEND_MARGIN,
	measureLabelWidths,
	legendBoxSize,
	legendChrome,
	buildOccupancy,
	chooseLegendPlacement,
	avoidsData,
	mayMoveOutside
} from './legendLayout.js';

/**
 * Outside placement for a Cartesian plot: to the right of the plot area (past the right
 * axis when there is one), top-aligned, taking its width from the plot area.
 *
 * The gap is `box.margin`, the inset scaled to the view (LegendAutoLayout.box carries it), so
 * a node's outside legend sits as close to its plot as the figure's does.
 *
 * @param {() => {baseWidth: number, hasRightAxis?: boolean, paddingRight?: number}} get
 */
export function rightOfPlot(get) {
	return (box) => {
		const { baseWidth, hasRightAxis = false, paddingRight = 0 } = get();
		const m = box.margin ?? LEGEND_MARGIN;
		const reserveW = box.width + m + (hasRightAxis ? m : 0);
		const plotW = baseWidth - reserveW;
		return {
			reserveW,
			reserveH: 0,
			x: plotW + (hasRightAxis ? paddingRight : 0) + m,
			y: 0,
			side: 'right'
		};
	};
}

export class LegendAutoLayout {
	#host;
	#obstacles;
	#outside;
	#area;

	/**
	 * @param {object} host the plot class instance (see the contract above)
	 * @param {object} opts
	 * @param {(w: number, h: number) => Array<object>} opts.obstacles the plot's marks, in px
	 *   over a w x h plot area, as buildOccupancy series
	 * @param {((box: {width:number,height:number,margin:number}, o: {explicit: boolean}) =>
	 *   {reserveW:number, reserveH:number, x:number, y:number, side:string}) | null} [opts.outside]
	 *   where an outside legend goes and what it costs; null when the plot cannot make room
	 * @param {(() => {w: number, h: number}) | null} [opts.area] the plot area an INSIDE legend
	 *   is placed over, when something else already takes room from it (a colour bar beside the
	 *   plot, encodingHost.js). Must not depend on this layout's decision. Default: the host's
	 *   `basePlotWidth` x `basePlotHeight`.
	 */
	constructor(host, { obstacles, outside = null, area = null }) {
		this.#host = host;
		this.#obstacles = obstacles;
		this.#outside = outside;
		this.#area = area;
	}

	/** The area the inside placement is decided over (see `area` above). */
	areaW = $derived(this.#area ? this.#area().w : this.#host.basePlotWidth);
	areaH = $derived(this.#area ? this.#area().h : this.#host.basePlotHeight);

	get canPlaceOutside() {
		return !!this.#outside;
	}

	/** The view's style, resolved: carries the node view's fontScale (1 for the figure). */
	resolved = $derived(resolveStyle(this.#host.viewStyle));

	/**
	 * Font size the legend is drawn at: a per-legend override, else the figure's, either way
	 * scaled to the view (the figure's own size already is; the override is in figure px).
	 * Must match Legend.svelte's `legendFontSize`.
	 */
	fontPx = $derived.by(() => {
		const legend = this.#host.legend;
		const override = legend?.fontSize;
		return typeof override === 'number' && Number.isFinite(override)
			? override * this.resolved.fontScale
			: this.resolved.sizes.legend;
	});

	/** The view's legend inset from the plot area's edges (LEGEND_MARGIN, scaled). */
	margin = $derived(legendChrome(this.resolved.fontScale).margin);

	/**
	 * The legend box in px, or null when there is nothing to draw. Scaled to the view as a
	 * whole (see legendLayout.legendChrome), and carrying the view's `margin` so an outside
	 * placement callback can inset by the same amount.
	 */
	box = $derived.by(() => {
		const legend = this.#host.legend;
		const items = this.#host.getLegendItems ?? [];
		if (!legend?.show || items.length === 0) return null;
		const labelWidths = measureLabelWidths(
			items.map((it) => it.label),
			this.fontPx,
			this.resolved.fontFamily
		);
		const size = legendBoxSize({
			labelWidths,
			fontPx: this.fontPx,
			padding: legend.padding,
			itemSpacing: legend.itemSpacing,
			orientation: legend.orientation,
			scale: this.resolved.fontScale
		});
		return { ...size, margin: this.margin };
	});

	/** Where the marks are, over the plot area before any reservation. */
	occupancy = $derived.by(() => {
		if (!avoidsData(this.#host.legend?.position) || !this.box) return null;
		const w = this.areaW;
		const h = this.areaH;
		if (!(w > 0) || !(h > 0)) return null;
		return buildOccupancy({ width: w, height: h, series: this.#obstacles(w, h) ?? [] });
	});

	/**
	 * The resolved 'best' or 'auto' placement ({ outside, name, x, y, covered }), or null.
	 * Only 'auto' may resolve outside; 'best' always stays inside (least covered).
	 */
	auto = $derived.by(() => {
		if (!this.occupancy) return null;
		return chooseLegendPlacement({
			occupancy: this.occupancy,
			plotW: this.areaW,
			plotH: this.areaH,
			boxW: this.box.width,
			boxH: this.box.height,
			margin: this.margin,
			allowOutside: !!this.#outside && mayMoveOutside(this.#host.legend?.position)
		});
	});

	/** The outside placement in force, or null when the legend is inside (or hidden). */
	outsidePlacement = $derived.by(() => {
		if (!this.box || !this.#outside) return null;
		const position = this.#host.legend?.position;
		if (position === 'outsideright') return this.#outside(this.box, { explicit: true });
		if (mayMoveOutside(position) && this.auto?.outside) {
			return this.#outside(this.box, { explicit: false });
		}
		return null;
	});

	/** Room taken from the plot area, in px. */
	reserveW = $derived(this.outsidePlacement?.reserveW ?? 0);
	reserveH = $derived(this.outsidePlacement?.reserveH ?? 0);

	/** Legend position relative to the plot area when outside, for <Legend outsidePosition>. */
	outsidePosition = $derived(
		this.outsidePlacement ? { x: this.outsidePlacement.x, y: this.outsidePlacement.y } : null
	);
}

/**
 * One series drawn as a Line and/or Points (the LineClass / PointsClass pair most plots
 * use), as a buildOccupancy series over a plot area mapped by `xs` and `ys`. Null when
 * neither is drawn, so the caller can skip it.
 *
 * @param {ArrayLike<number>} x data x values
 * @param {ArrayLike<number>} y data y values
 * @param {(v: number) => number} xs data to px, over the plot area before any reservation
 * @param {(v: number) => number} ys data to px, likewise
 * @param {{draw?: boolean} | null | undefined} lineData
 * @param {{draw?: boolean, radius?: number} | null | undefined} [pointsData]
 */
export function lineSeriesObstacle(x, y, xs, ys, lineData, pointsData = null) {
	const line = !!lineData?.draw;
	const pts = !!pointsData?.draw;
	if (!line && !pts) return null;
	const n = Math.min(x?.length ?? 0, y?.length ?? 0);
	const px = new Float64Array(n);
	const py = new Float64Array(n);
	for (let i = 0; i < n; i++) {
		const xv = x[i];
		const yv = y[i];
		const bad = xv == null || yv == null || Number.isNaN(xv) || Number.isNaN(yv);
		px[i] = bad ? NaN : xs(xv);
		py[i] = bad ? NaN : ys(yv);
	}
	return { px, py, line, radius: pts ? (pointsData.radius ?? 0) : 0 };
}
