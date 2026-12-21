<script module>
	import { tooltip as attachTooltip } from '$lib/utils/tooltip.js';
	import { defaultAxisLabel } from '$lib/plots/axisLabels.js';
	import { autoMarksDrawLine, AUTO_LINE_WIDTH } from '$lib/plots/newPlotDefaults.js';
	import { Column as ColumnClass } from '$lib/core/Column.svelte';
	import { getColumnById } from '$lib/core/Column.svelte';
	import Column from '$lib/core/Column.svelte';
	import Axis, { AxisClass } from '$lib/components/plotbits/Axis.svelte';
	import { scaleLinear, scaleUtc, scaleLog } from 'd3-scale';
	import { zoneAlignedTicks } from '$lib/utils/time/displayTime.js';
	import { columnClock } from '$lib/core/columnTimeZone.js';
	import Line, { LineClass } from '$lib/components/plotbits/Line.svelte';
	import Points, { PointsClass } from '$lib/components/plotbits/Points.svelte';
	import { min, max } from '$lib/components/plotbits/helpers/wrangleData.js';
	import {
		findNearestY,
		bindAltTooltipToggle
	} from '$lib/components/plotbits/helpers/tooltipHelpers.js';
	import { seriesDisplayLabel } from '$lib/components/plotbits/helpers/seriesLabel.js';
	import PlotTooltip from '$lib/components/plotbits/PlotTooltip.svelte';
	import { dataSettingsScrollTo } from '$lib/components/views/dataSettingsScroll.js';
	import { OverlayClass } from '$lib/components/plotbits/Overlay.svelte';
	import { ALL_OVERLAY_FORMS } from '$lib/components/plotbits/overlaySpec.js';
	import {
		overlayExtentOf,
		overlayLegendItems,
		overlaysFromJSON,
		overlaysToJSON,
		overlayDownloadColumns
	} from '$lib/components/plotbits/overlayHost.js';
	import {
		viewFontScale,
		viewStyleFor,
		scalePadding,
		viewPadFloorFor,
		applyAutoPadding,
		autoPadWhenDrawn
	} from '$lib/plots/viewBox.js';
	import { LegendAutoLayout, rightOfPlot } from '$lib/components/plotbits/legendAuto.svelte.js';
	import { LEGEND_MARGIN } from '$lib/components/plotbits/legendLayout.js';
	import { markerPaddedDomain } from '$lib/plots/axisDomain.js';
	import {
		EncodedSeries,
		EncodingKeyLayout,
		COLOUR_BY_SWATCH,
		slimWrapper,
		ensureUniqueEncodingIds,
		withEncodingKeysOutside
	} from '$lib/components/plotbits/colourBySeries.svelte.js';
	import { encodedCsvCell } from '$lib/components/plotbits/encodingHost.js';

	export const Scatterplot_defaultDataInputs = ['x', 'y'];
	// Tab keys derive from these headers lower-cased (controlTabsCoverage.test.js):
	// 'properties' | 'data' | 'overlays'.
	export const Scatterplot_controlHeaders = ['Properties', 'Data', 'Overlays'];
	export const Scatterplot_displayName = 'Scatterplot';

	// Defence in depth: if a data point's column wrapper has lost its
	// ColumnClass prototype (e.g. it was replaced by an object spread
	// somewhere upstream), treat it as empty rather than crashing the
	// reactive plot. Warn once so dev still sees the shape regression.
	function safeColumnData(col) {
		if (typeof col?.getData === 'function') return col.getData() ?? [];
		console.warn('Scatterplot: column lacks getData(); treating as empty', col);
		return [];
	}

	export class ScatterDataclass extends EncodedSeries {
		static descriptors = {
			yAxis: { label: 'Y-axis', input: 'select', options: ['left', 'right'] },
			// Surface per-series line/points style (colour, marker, width …) in the
			// multi-select shared-data UI. Leaf metadata comes from Line/PointsClass.
			line: { descend: true, label: 'Line' },
			points: { descend: true, label: 'Points' },
			// Colour by (encodingHost.js): how the colour column is read and drawn. The column
			// itself is wiring (`colourBy`, a Column), like x and y.
			colourEncoding: { descend: true, label: 'Colour by' },
			// Size by: how the size column is read and drawn (plan 3.7).
			sizeEncoding: { descend: true, label: 'Size by' }
		};

		parentPlot = $state();
		x = $state();
		y = $state();
		label = $state('test');
		line = $state();
		points = $state();
		yAxis = $state('left'); // 'left' or 'right'

		// The x and y columns' data, read once per data change and shared by every reader
		// (the plot's limits and render geometry, the markup, the hover siblings), so a
		// render does not re-run getData() for each prop that passes it on.
		xData = $derived(safeColumnData(this.x));
		yData = $derived(safeColumnData(this.y));

		// ---- Automatic marks (UX review 2026-12-18, U39) ----
		// A NEW series nobody has styled draws what suits its data: a line when x is time and
		// there are more than AUTO_LINE_MIN_POINTS points (two thousand radius-4 dots are a
		// blob), points otherwise. It is decided when read, not when made, because a series is
		// made empty and wired afterwards. The first write to line.draw or points.draw is a
		// choice and ends it (pinMarks). Saved with the series, so only a series saved while
		// automatic comes back automatic: every series saved before this, and every series a
		// caller styled, shows exactly what it was saved with.
		autoMarks = $state(false);
		autoLine = $derived(autoMarksDrawLine(this.x?.type, this.markRowCount));
		pinMarks() {
			if (!this.autoMarks) return;
			const line = this.autoLine;
			this.autoMarks = false;
			this.line.draw = line;
			this.points.draw = !line;
			// The line keeps the width it was showing.
			if (line) this.line.strokeWidth = AUTO_LINE_WIDTH;
		}

		// ---- Colour by (encoding host contract, components/plotbits/encodingHost.js) ----
		// The shared machinery is EncodedSeries (plotbits/colourBySeries.svelte.js). Here a mark
		// is a row, drawn when both its x and y are valid.
		get markRowCount() {
			return Math.min(this.xData.length, this.yData.length);
		}
		get markCount() {
			return Math.min(this.xData.length, this.yData.length);
		}
		get markDrawnTest() {
			const xs = this.xData;
			const ys = this.yData;
			return (i) => {
				const xv = xs[i];
				const yv = ys[i];
				return !(xv == null || yv == null || Number.isNaN(xv) || Number.isNaN(yv));
			};
		}

		constructor(parent, dataIN) {
			super();
			this.parentPlot = parent;
			if (dataIN?.x) {
				//if there's data, use it!
				this.x = ColumnClass.fromJSON(dataIN.x);
			} else {
				if (parent.data.length > 0) {
					this.x = new ColumnClass({ refId: parent.data[parent.data.length - 1].x.refId });
				} else {
					//blank one
					this.x = new ColumnClass({ refId: -1 });
				}
			}
			if (dataIN?.y) {
				this.y = ColumnClass.fromJSON(dataIN.y);
			} else {
				this.y = new ColumnClass({ refId: -1 });
			}
			// Leave the label BLANK by default — an unset label means "auto", and the
			// displayLabel getter fills it from the wired y column's name. Only a label
			// the user (or a saved session) supplied is stored verbatim.
			this.label = dataIN?.label ?? '';
			this.yAxis = dataIN?.yAxis || 'left';
			this.line = new LineClass(dataIN?.line, this);
			if (!dataIN?.line) {
				this.line.draw = false;
			}
			this.points = new PointsClass(dataIN?.points, this);
			// Colour by / Size by: each restored only when it was on (both halves present).
			this.restoreEncodings(dataIN);
			// Last, so the writes above are not taken for choices. A series given a line or
			// points style is styled; fromJSON says whether a saved one was still automatic.
			this.autoMarks = dataIN?.autoMarks ?? (!dataIN?.line && !dataIN?.points);
		}

		// Effective label for display: the user's label if set, else the y column
		// name, else a positional "Data N". See seriesLabel.js.
		get displayLabel() {
			return seriesDisplayLabel(this);
		}

		getLegendItem() {
			// Return a single legend item that represents this data series
			const item = {
				label: this.displayLabel,
				elements: []
			};

			// Add line representation if line is visible
			// A coloured line, like coloured points, has a neutral grey swatch, solid as drawn.
			if (this.line.draw) {
				item.elements.push({
					type: 'line',
					color: this.colourLineActive ? COLOUR_BY_SWATCH : this.line.colour,
					strokeWidth: this.line.strokeWidth,
					stroke: this.colourLineActive ? 'solid' : this.line.stroke,
					smoother: this.line.showSmoother
						? {
								color: this.line.smootherColour,
								strokeWidth: this.line.smootherStrokeWidth,
								stroke: this.line.smootherStroke
							}
						: null
				});
			}

			// Add points representation if points are visible. Coloured by a column, the
			// swatch is a neutral grey in the series' shape: the colour bar is the key to the
			// colours (plan 3.8).
			if (this.points.draw) {
				item.elements.push({
					type: 'points',
					color: this.colourActive && !this.colourRefusal ? COLOUR_BY_SWATCH : this.points.colour,
					size: this.points.radius,
					shape: this.points.shape
				});
			}

			// If neither line nor points are visible, don't show in legend
			if (item.elements.length === 0) return null;
			return item;
		}

		toJSON() {
			return {
				x: this.x,
				y: this.y,
				label: this.label,
				yAxis: this.yAxis,
				line: this.line.toJSON(),
				points: this.points.toJSON(),
				// Only while the marks are automatic, so a styled series saves exactly as before.
				// `line.draw` and `points.draw` above are what it shows now, for every reader of
				// the file that does not know the flag (the Python and R exports, older versions).
				...(this.autoMarks ? { autoMarks: true } : {}),
				// Only while Colour by / Size by is on, so a plain series saves exactly as before.
				...this.encodingsJSON()
			};
		}

		static fromJSON(json, parent) {
			// Only feed refId-safe fields of wrapper columns through Column.fromJSON.
			// The wrapper is meant to be a thin reference to an underlying column;
			// passing the saved `type`/`name`/`originTime_ms`/etc. would cause
			// Object.assign in Column's constructor to silently overwrite the
			// $derived getters with literal values (Svelte 5 allows this), which
			// freezes the wrapper's view of the underlying column. Reading still
			// works (the saved literal usually matches), but the live delegation
			// to refColumn is severed — including the `customName` side-effect in
			// the `name` derived that other code (and the data hash) relies on.
			// Behavioural symptom: scatterplots loaded from JSON sometimes render
			// blank until the data series is removed and re-added (which goes
			// through `new ColumnClass({ refId })` and keeps the derivations
			// intact).
			//
			// `id` is consumed by Column.fromJSON before Object.assign (passed as
			// the 2nd ctor arg), and `processes` is rebuilt after the constructor
			// runs, so both bypass the derived-override hazard and must be
			// preserved — otherwise plot-column processes (filter, normalize,
			// detrend, etc.) silently vanish on reload, and wrapper ids reshuffle.
			const slimX =
				json.x?.refId != null
					? { id: json.x.id, refId: json.x.refId, processes: json.x.processes }
					: json.x;
			const slimY =
				json.y?.refId != null
					? { id: json.y.id, refId: json.y.refId, processes: json.y.processes }
					: json.y;
			// The colour column is a wrapper like x and y: the same slimming applies.
			const slimColour = slimWrapper(json.colourBy);
			return new ScatterDataclass(parent, {
				x: slimX,
				y: slimY,
				label: json.label,
				yAxis: json.yAxis,
				line: LineClass.fromJSON(json.line),
				points: PointsClass.fromJSON(json.points),
				autoMarks: json.autoMarks === true,
				colourBy: slimColour,
				colourEncoding: json.colourEncoding,
				sizeBy: json.sizeBy,
				sizeEncoding: json.sizeEncoding
			});
		}
	}

	export class Scatterplotclass {
		// The overlay host contract (components/plotbits/overlayHost.js). The scatterplot is
		// the reference host: every line and band form, a legend, and a time-capable x axis.
		static overlayCapabilities = ALL_OVERLAY_FORMS;
		// The colour-by host contract (components/plotbits/encodingHost.js): points, and the
		// line when a series asks for it (phase 1c).
		static encodingCapabilities = { colour: true, size: true, lines: true };

		static descriptors = {
			padding: { group: 'Padding' },
			xlimsIN: { group: 'X-axis', _children: { 0: { label: 'X min' }, 1: { label: 'X max' } } },
			xLogScale: { group: 'X-axis', label: 'X log scale' },
			xTickFormat: { group: 'X-axis', label: 'Date tick format' },
			ylimsLeftIN: {
				group: 'Y-axis (left)',
				_children: { 0: { label: 'Y min (left)' }, 1: { label: 'Y max (left)' } }
			},
			yLogScaleLeft: { group: 'Y-axis (left)', label: 'Log scale (left)' },
			ylimsRightIN: {
				group: 'Y-axis (right)',
				_children: { 0: { label: 'Y min (right)' }, 1: { label: 'Y max (right)' } }
			},
			yLogScaleRight: { group: 'Y-axis (right)', label: 'Log scale (right)' },
			// Surface axis label/gridlines/ticks in the multi-select shared-options
			// UI. Leaf metadata comes from AxisClass.descriptors.
			xAxis: { descend: true, label: 'X-axis', group: 'X-axis' },
			yAxisLeft: { descend: true, label: 'Y-axis (left)', group: 'Y-axis (left)' },
			yAxisRight: { descend: true, label: 'Y-axis (right)', group: 'Y-axis (right)' }
		};

		parentBox = $state();
		data = $state([]);
		legend = $state();

		// A VIEW-LOCAL size, or null to use the plot's own (`parentBox`).
		//
		// The workflow canvas draws a plot inside a node box whose shape the user sets there,
		// and that box has nothing to do with the figure's published dimensions. Until now the
		// canvas rendered the real plot at `parentBox` size and CSS-scaled it down, which is
		// why a node could only be resized on the plot's aspect ratio: anything else
		// letterboxed. Setting `renderBox` instead makes the plot LAY OUT at the node's size,
		// so axes, ticks and the legend arrange themselves for that shape.
		//
		// Safe as shared state ONLY because the two views are mutually exclusive: +page.svelte
		// mounts either WorkflowEditor or PlotDisplay, never both. EmbeddedPlot therefore sets
		// this while it owns the render and CLEARS it on teardown, so switching back to the
		// workspace finds the plot at its own size again. If a preview is ever shown beside the
		// workspace, this has to become a render-time prop instead.
		//
		// Deliberately NOT serialised: it describes a view, not the figure. The node box size
		// is already persisted separately, in core.nodeLayout.
		renderBox = $state(null);
		viewWidth = $derived(this.renderBox?.w ?? this.parentBox.width);
		viewHeight = $derived(this.renderBox?.h ?? this.parentBox.height);

		// Type scales with the box; the policy lives in plots/viewBox.js so eleven plots
		// cannot drift into eleven slightly different answers.
		fontScale = $derived(viewFontScale(this.renderBox, this.parentBox));
		viewStyle = $derived(viewStyleFor(this.parentBox?.style, this.fontScale));

		// Stored padding belongs to the FIGURE. A view that draws the type smaller needs
		// proportionally less room for it, so `padding` reads back SCALED while a renderBox is
		// set; the raw value is what gets saved. See plots/viewBox.js.
		#padding = $state({ top: 15, right: 30, bottom: 30, left: 30 });
		// The value the measure last wrote to each side (applyAutoPadding, plots/viewBox.js).
		paddingAuto = $state(null);
		// A node view's own measured floor (fitViewPadding, plots/viewBox.js); never saved.
		viewPadFloor = $state(null);
		paddingScaled = $derived(
			scalePadding(
				this.#padding,
				this.fontScale,
				viewPadFloorFor(this.viewPadFloor, this.renderBox)
			)
		);
		get padding() {
			return this.renderBox ? this.paddingScaled : this.#padding;
		}
		set padding(v) {
			this.#padding = v;
		}
		// The stored figure padding, for the Padding controls. While a node view is mounted
		// `padding` reads back a derived, scaled copy, so an edit bound there was lost.
		get figurePadding() {
			return this.#padding;
		}
		plotheight = $derived(this.viewHeight - this.padding.top - this.padding.bottom);

		// The plot-area width before any room is taken for an outside legend. Auto legend
		// placement is decided at THIS width: deciding at `plotwidth` would be circular, since
		// the decision is what sets `plotwidth`.
		basePlotWidth = $derived(this.viewWidth - this.padding.left - this.padding.right);
		// The room on the right is the wider of the series legend (when outside) and a colour
		// bar beside the plot: they stack, legend on top (encodingHost.placeColourKey).
		plotwidth = $derived(
			this.basePlotWidth - Math.max(this.legendLayout.reserveW, this.encodingKeys.reserveW)
		);
		basePlotHeight = $derived(this.plotheight);

		// Legend placement: 'auto' avoids the marks (and an inside colour bar), and moves outside
		// on the right when no inside spot is clear. See components/plotbits/legendAuto.svelte.js.
		// An inside legend is placed over the plot area left beside a colour bar.
		legendLayout = new LegendAutoLayout(this, {
			obstacles: (w, h) => this.legendObstacles(w, h),
			outside: withEncodingKeysOutside(
				rightOfPlot(() => ({
					baseWidth: this.basePlotWidth,
					hasRightAxis: this.hasRightAxisData,
					paddingRight: this.padding.right
				})),
				() => this.encodingKeys
			),
			area: () => this.encodingKeys.legendArea()
		});

		// ---- Colour by / Size by: the keys (plan 3.7, 3.8; colourBySeries.svelte.js) ----
		// One bar per plot, for the first coloured series; settings saved with the plot.
		encodingKeys = new EncodingKeyLayout(this);
		get colourScale() {
			return this.encodingKeys.scale;
		}
		set colourScale(v) {
			this.encodingKeys.scale = v;
		}
		/** The colour bar's content (the first coloured series), or null. */
		get colourKey() {
			return this.encodingKeys.key;
		}
		// Size by: the size key's settings and content (plan 3.7).
		get sizeScale() {
			return this.encodingKeys.sizeScale;
		}
		set sizeScale(v) {
			this.encodingKeys.sizeScale = v;
		}
		get sizeKey() {
			return this.encodingKeys.sizeKey;
		}

		// The drawn marks in px over a w x h plot area, using scales built here from the
		// domains rather than XScale/YScale*, whose ranges depend on `plotwidth` (see the
		// acyclic rule in legendAuto.svelte.js).
		legendObstacles(w, h) {
			const [x0, x1] = this.xlims;
			const xs = this.anyXdataTime
				? scaleUtc().domain([x0, x1])
				: this.xLogScale && x0 > 0 && x1 > 0
					? scaleLog().domain([x0, x1])
					: scaleLinear().domain([x0, x1]);
			xs.range([0, w]);
			const yScaleFor = (lims, log) =>
				(log && lims[0] > 0 && lims[1] > 0 ? scaleLog() : scaleLinear())
					.domain([lims[0], lims[1]])
					.range([h, 0]);
			const ysLeft = yScaleFor(this.ylimsLeft, this.yLogScaleLeft);
			const ysRight = yScaleFor(this.ylimsRight, this.yLogScaleRight);
			const series = [];
			for (const d of this.data) {
				const line = !!d.line?.draw;
				const pts = !!d.points?.draw;
				if (!line && !pts) continue;
				const xRaw = d.xData;
				const yRaw = d.yData;
				const origin = this.xOriginFor(d.x);
				const ys = d.yAxis === 'right' ? ysRight : ysLeft;
				const n = Math.min(xRaw.length, yRaw.length);
				const px = new Float64Array(n);
				const py = new Float64Array(n);
				for (let i = 0; i < n; i++) {
					const xv = xRaw[i];
					const yv = yRaw[i];
					if (xv == null || yv == null || Number.isNaN(xv) || Number.isNaN(yv)) {
						px[i] = NaN;
						py[i] = NaN;
						continue;
					}
					px[i] = xs(origin != null ? origin + xv * 3600000 : xv);
					py[i] = ys(yv);
				}
				const radius = pts ? ((d.sizeActive ? d.sizeMaxRadius : d.points.radius) ?? 0) : 0;
				series.push({ px, py, line, radius });
			}
			// A colour bar inside the plot area is an obstacle too, so an 'auto' legend never
			// lands on it (plan 3.8).
			const bar = this.encodingKeys.obstacle(w, h);
			if (bar) series.push(bar);
			return series;
		}

		xlimsIN = $state([null, null]);
		xLogScale = $state(false);
		// An override for the x tick labels when x is a TIME column. Empty means automatic,
		// which is `formatTimeAxisTick`'s multi-resolution cascade: it picks HH:mm, D MMM,
		// MMM or YYYY per tick according to what the tick actually is.
		//
		// Empty is the DEFAULT rather than 'DD MMM', and that is a deliberate choice worth
		// stating. A fixed date format is right for a record spanning weeks and wrong for one
		// spanning hours, where every tick would read the same date. So the box is prefilled
		// with DD MMM as a suggestion and applies only once the user puts something in it;
		// existing figures keep the behaviour they were built with.
		xTickFormat = $state('');
		XScale = $derived.by(() => {
			if (this.anyXdataTime) {
				const scale = scaleUtc().domain([this.xlims[0], this.xlims[1]]).range([0, this.plotwidth]);
				// Ticks on round times of the zone the axis is shown in (per-column time zone):
				// d3 alone puts them on UTC hours, which read "13:00, 01:00" in +13:00. Where
				// d3's UTC ticks already are round (as written, UTC, legacy), they are kept.
				const utcTicks = scale.ticks.bind(scale);
				const frame = this.xTimeFrame;
				scale.ticks = (count) =>
					zoneAlignedTicks(scale.domain(), count, frame, (d, c) => scaleUtc().domain(d).ticks(c)) ??
					utcTicks(count);
				return scale;
			}
			if (this.xLogScale && this.xlims[0] > 0 && this.xlims[1] > 0) {
				return scaleLog().domain([this.xlims[0], this.xlims[1]]).range([0, this.plotwidth]);
			}
			return scaleLinear().domain([this.xlims[0], this.xlims[1]]).range([0, this.plotwidth]);
		});

		ylimsLeftIN = $state([null, null]);
		ylimsRightIN = $state([null, null]);

		yLogScaleLeft = $state(false);
		yLogScaleRight = $state(false);

		// Overlays (reference lines / bands) widen the AUTO domain so a mark is never
		// silently off-screen: `[lo, hi]` over every enabled overlay's
		// `domainExtension()[axis]`, or null when none contributes. Manual limits
		// (`*IN`) still win; the callers apply those after merging this in.
		overlayExtent(axis) {
			return overlayExtentOf(this.overlays, axis);
		}

		// Overlay y channels have no axis of their own: they read on the left axis
		// while it carries data, and on the right axis only when the left is empty.
		overlayYAxis = $derived(this.hasLeftAxisData || !this.hasRightAxisData ? 'left' : 'right');
		overlayYScale = $derived(this.overlayYAxis === 'left' ? this.YScaleLeft : this.YScaleRight);
		// Overlay x channels read on the one x axis.
		get overlayXScale() {
			return this.XScale;
		}

		#yLimitsFor(side, manual) {
			const sideData = this.data.filter((d) => d.yAxis === side);
			if (sideData.length === 0) {
				return [0, 0];
			}

			let ymin = Infinity;
			let ymax = -Infinity;
			sideData.forEach((d) => {
				let tempy = d.yData;
				ymin = min([ymin, ...tempy]);
				ymax = max([ymax, ...tempy]);
			});
			const ext = this.overlayYAxis === side ? this.overlayExtent('y') : null;
			if (ext) {
				ymin = Math.min(ymin, ext[0]);
				ymax = Math.max(ymax, ext[1]);
			}
			// Room for the markers at the AUTOMATIC ends only; a limit the user typed (or a
			// zoom set) is kept exactly. See markerPaddedDomain.
			const [plo, phi] = markerPaddedDomain(
				ymin,
				ymax,
				this.markerPadPx(sideData),
				this.plotheight,
				{
					log: side === 'left' ? this.yLogScaleLeft : this.yLogScaleRight
				}
			);
			return [manual[0] != null ? manual[0] : plo, manual[1] != null ? manual[1] : phi];
		}

		// Half the widest mark any of these series draws, in px: marker radius, or half the
		// line width, plus a pixel so the antialiased edge is inside too.
		markerPadPx(series) {
			let pad = 0;
			for (const d of series) {
				// Sized points (Size by) reach their largest radius.
				if (d.points?.draw)
					pad = Math.max(pad, (d.sizeActive ? d.sizeMaxRadius : Number(d.points.radius)) || 0);
				if (d.line?.draw) pad = Math.max(pad, (Number(d.line.strokeWidth) || 0) / 2);
			}
			return pad > 0 ? pad + 1 : 0;
		}

		ylimsLeft = $derived.by(() => this.#yLimitsFor('left', this.ylimsLeftIN));

		// Right Y-axis limits
		ylimsRight = $derived.by(() => this.#yLimitsFor('right', this.ylimsRightIN));

		// The x range the DATA (and overlays) ask for, before any room is left for markers:
		// [xmin, xmax], or null when there is none. Also the anchor for repeating bands that
		// start at the data minimum, which must not move when the domain is padded.
		xExtent = $derived.by(() => {
			if (this.data.length === 0) return null;

			let xmin = Infinity;
			let xmax = -Infinity;

			this.data.forEach((d, i) => {
				const xCol = this.data[i].x;
				let tempx = this.data[i].xData;
				let tempy = this.data[i].yData;

				// Prefer x values that have a matching y, so the limits frame the
				// actually-plotted points (do NOT exclude zeros).
				let validx = tempx.filter(
					(x, j) => x != null && !isNaN(x) && tempy[j] != null && !isNaN(tempy[j])
				);
				// Fallback: if no point has both x AND y (e.g. a time column wired to x
				// before any y is connected), still derive the x-limits from the valid
				// x values alone. Without this the domain collapses to [∞,-∞] and a time
				// axis renders at the epoch (1970) — the "x-axis doesn't work" symptom.
				if (validx.length === 0) {
					validx = tempx.filter((x) => x != null && !isNaN(x));
				}
				if (validx.length === 0) return;
				const origin = this.xOriginFor(xCol);
				if (origin != null) {
					validx = validx.map((h) => origin + h * 3600000);
				}
				xmin = Math.floor(min([xmin, ...validx]));
				xmax = Math.ceil(max([xmax, ...validx]));
			});

			if (!Number.isFinite(xmin) || !Number.isFinite(xmax)) return null;

			const ext = this.overlayExtent('x');
			if (ext) {
				xmin = Math.min(xmin, ext[0]);
				xmax = Math.max(xmax, ext[1]);
			}
			return [xmin, xmax];
		});

		// The x limits without marker room: manual where set, else the data extent.
		xlimsUnpadded = $derived.by(() => {
			const e = this.xExtent;
			if (!e) return this.data.length === 0 ? [0, 0] : [this.xlimsIN[0] ?? 0, this.xlimsIN[1] ?? 1];
			return [this.xlimsIN[0] ?? e[0], this.xlimsIN[1] ?? e[1]];
		});

		xlims = $derived.by(() => {
			if (this.data.length === 0) return [0, 0];
			// No valid x anywhere — return a benign finite domain rather than
			// [∞,-∞] (which d3 renders as epoch ticks for a time scale).
			const e = this.xExtent;
			if (!e) return [this.xlimsIN[0] ?? 0, this.xlimsIN[1] ?? 1];
			const [xmin, xmax] = e;

			// As for y: marker room at the automatic ends only. The width used is the one the
			// plot will have if an outside legend is reserved (the narrowest it can be), NOT
			// `plotwidth`: that depends on the legend decision, which depends on these limits.
			const box = this.legendLayout.box;
			const mayGoOutside =
				box && (this.legend?.position === 'auto' || this.legend?.position === 'outsideright');
			const lengthPx =
				this.basePlotWidth -
				Math.max(
					mayGoOutside ? box.width + 2 * (box.margin ?? LEGEND_MARGIN) : 0,
					this.encodingKeys.reserveW
				);
			const [plo, phi] = markerPaddedDomain(xmin, xmax, this.markerPadPx(this.data), lengthPx, {
				log: this.xLogScale && !this.anyXdataTime
			});
			return [
				this.xlimsIN[0] != null ? this.xlimsIN[0] : plo,
				this.xlimsIN[1] != null ? this.xlimsIN[1] : phi
			];
		});
		xAxis = $state();
		yAxisLeft = $state();
		yAxisRight = $state();
		// The titles drawn while an axis label is empty: its wired column's name (plots/axisLabels.js).
		defaultXLabel = $derived(defaultAxisLabel(this.data.map((d) => d.x)));
		defaultYLeftLabel = $derived(
			defaultAxisLabel(this.data.filter((d) => d.yAxis !== 'right').map((d) => d.y))
		);
		defaultYRightLabel = $derived(
			defaultAxisLabel(this.data.filter((d) => d.yAxis === 'right').map((d) => d.y))
		);

		YScaleLeft = $derived.by(() => {
			if (this.yLogScaleLeft && this.ylimsLeft[0] > 0 && this.ylimsLeft[1] > 0) {
				return scaleLog()
					.domain([this.ylimsLeft[0], this.ylimsLeft[1]])
					.range([this.plotheight, 0]);
			}
			return scaleLinear()
				.domain([this.ylimsLeft[0], this.ylimsLeft[1]])
				.range([this.plotheight, 0]);
		});

		YScaleRight = $derived.by(() => {
			if (this.yLogScaleRight && this.ylimsRight[0] > 0 && this.ylimsRight[1] > 0) {
				return scaleLog()
					.domain([this.ylimsRight[0], this.ylimsRight[1]])
					.range([this.plotheight, 0]);
			}
			return scaleLinear()
				.domain([this.ylimsRight[0], this.ylimsRight[1]])
				.range([this.plotheight, 0]);
		});

		// Reference lines and shaded bands (plotbits/Overlay.svelte); replaced `nightBands`,
		// which fromJSON still migrates.
		overlays = $state([]);

		// Overlay host contract: an x channel wired to an hours-from-origin column lands on
		// the time axis exactly as series x does (xOriginFor); null keeps the values as they are.
		overlayXValueFor(xCol) {
			const origin = this.xOriginFor(xCol);
			return origin != null ? (h) => origin + h * 3600000 : null;
		}

		// Overlay host contract: a ribbon's default fill borrows the first series' line colour.
		overlaySeriesColour() {
			return this.data[0]?.line?.colour ?? null;
		}

		// Origin (ms) to use when converting an hour-offset series onto the plot's
		// X scale, or null if no conversion should happen. Time-typed columns are
		// already in ms; pure-number plots stay on a linear numeric scale. Mixed
		// plots (a number/origin-less bin alongside a time series) borrow the
		// plot's reference origin so the numeric values are interpreted as
		// hours-from-origin instead of being silently dropped at near-epoch.
		xOriginFor(xCol) {
			if (xCol?.type === 'time') return null;
			if (!this.anyXdataTime) return null;
			return this.resolveXOriginMs(xCol) ?? this.xReferenceOrigin_ms;
		}

		resolveXOriginMs(xCol) {
			// Number(null) === 0 — guard so a literal-null override doesn't lie.
			const directRaw = xCol?.originTime_ms;
			if (directRaw != null) {
				const direct = Number(directRaw);
				if (Number.isFinite(direct)) return direct;
			}

			let refId = xCol?.refId;
			// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local cycle guard, not state
			const seen = new Set();
			while (refId != null && !seen.has(refId)) {
				seen.add(refId);
				const refCol = /** @type {any} */ (getColumnById(refId));
				if (!refCol) break;
				const refOriginRaw = refCol.originTime_ms;
				if (refOriginRaw != null) {
					const refOrigin = Number(refOriginRaw);
					if (Number.isFinite(refOrigin)) return refOrigin;
				}
				refId = refCol.refId;
			}

			return null;
		}

		hasRightAxisData = $derived.by(() => {
			return this.data.some((d) => d.yAxis === 'right');
		});
		hasLeftAxisData = $derived.by(() => {
			return this.data.some((d) => d.yAxis === 'left');
		});

		anyXdataTime = $derived.by(() => {
			if (this.data.length === 0) {
				return false;
			}
			return this.data.some((d) => d.x.type === 'time' || this.resolveXOriginMs(d.x) != null);
		});

		// The time frame of the x axis (per-column time zone, STAT-18): the first series with a
		// time x, else the first that borrows a time origin. Mixed zones use the first series'
		// (plan decision 7); `xTimeZonesDiffer` lets the panel say so.
		xTimeSeries = $derived.by(() =>
			this.anyXdataTime
				? this.data.filter((d) => d.x?.type === 'time' || this.resolveXOriginMs(d.x) != null)
				: []
		);
		xTimeFrame = $derived(this.xTimeSeries[0]?.x?.timeFrame ?? null);
		xTimeZonesDiffer = $derived(
			this.xTimeSeries.some(
				(d) => (d.x?.timeFrame?.zone ?? 'utc') !== (this.xTimeFrame?.zone ?? 'utc')
			)
		);

		// The reference origin (ms) for pure-numeric series plotted alongside time series.
		// Uses the first available originTime_ms or the first raw timestamp from a time column.
		xReferenceOrigin_ms = $derived.by(() => {
			for (const d of this.data) {
				const resolvedOrigin = this.resolveXOriginMs(d.x);
				if (resolvedOrigin != null) return resolvedOrigin;
				if (d.x.type === 'time') {
					const raw = d.xData;
					if (raw.length > 0) return raw[0];
				}
			}
			return null;
		});

		anyXCategoryData = $derived.by(() => {
			if (this.data.length === 0) return false;
			return this.data.some((d) => d.x.type === 'category');
		});
		// What the x axis shows, for its tick controls AND its drawing: manual ticks are offered
		// and drawn only on a numeric x (Axis.svelte, manualTicksToDraw).
		xTickMode = $derived(
			this.anyXCategoryData ? 'categorical' : this.anyXdataTime ? 'time' : 'numeric'
		);

		constructor(parent, dataIN) {
			this.parentBox = parent;
			this.legend = new LegendClass(dataIN?.legend);
			this.xAxis = AxisClass.withDefaults(dataIN?.xAxis);
			this.yAxisLeft = AxisClass.withDefaults(dataIN?.yAxisLeft);
			this.yAxisRight = AxisClass.withDefaults(dataIN?.yAxisRight, { gridlines: false });
			if (dataIN) {
				this.addData(dataIN);
			}
		}

		getAutoScaleValues() {
			/** @type {Record<string, number|null>} */
			const axisWidths = { left: null, right: null, top: null, bottom: null };
			const root = document.getElementById('plot' + this.parentBox.id);
			if (!root) return axisWidths;

			// getBoundingClientRect() reports SCREEN pixels, but the plot is drawn
			// inside a CSS scale() transform (the workspace / workflow canvas zoom),
			// so the measured edge deltas are magnified by that zoom. Padding is
			// stored in SVG *user* units, so divide the deltas back out by the
			// effective scale (rendered width ÷ the SVG's user-unit width). Without
			// this the padding grows with zoom and visibly "jumps" whenever it's
			// re-measured at a different zoom — e.g. when opening the control panel
			// mounts a second copy of the plot and recomputes padding.
			// BOTH halves of this ratio come from the DOM, deliberately. Taking the user-unit
			// width from the MODEL (`viewWidth`) instead skews the moment the two disagree:
			// switching a canvas node back to the workspace clears `renderBox` (so viewWidth
			// jumps 240 → 500) before the SVG has re-rendered, giving scale ≈ 0.48 and padding
			// inflated by ~2x. The figure then opened with visibly too much margin until
			// something re-measured it. The `width` attribute is what this SVG was actually
			// drawn at, so it cannot disagree with its own rect.
			const userWidth = Number(root.getAttribute('width')) || this.viewWidth;
			const scale = userWidth > 0 ? root.getBoundingClientRect().width / userWidth : 1;

			// side → which rect edge to pick the "outer-most" axis by, and the
			// direction (outer-most = smallest for left/top, largest for right/bottom).
			// Bottom gets a larger padding allowance (12 vs 6) for tick labels.
			/**
			 * @type {Array<{side:'left'|'right'|'top'|'bottom', edge:'left'|'right'|'top'|'bottom',
			 *   pickMax:boolean, pad:number, width:(whole:number, line:number)=>number}>}
			 */
			const sides = [
				{
					side: 'left',
					edge: 'left',
					pickMax: false,
					pad: 6,
					width: (whole, line) => line - whole
				},
				{
					side: 'right',
					edge: 'right',
					pickMax: true,
					pad: 6,
					width: (whole, line) => whole - line
				},
				{ side: 'top', edge: 'top', pickMax: false, pad: 6, width: (whole, line) => line - whole },
				{
					side: 'bottom',
					edge: 'bottom',
					pickMax: true,
					pad: 12,
					width: (whole, line) => whole - line
				}
			];

			for (const cfg of sides) {
				const axes = root.getElementsByClassName('axis-' + cfg.side);
				if (!axes || axes.length === 0) continue;

				let outerIdx = 0;
				let outerEdge = axes[0].getBoundingClientRect()[cfg.edge];
				for (let i = 1; i < axes.length; i++) {
					const e = axes[i].getBoundingClientRect()[cfg.edge];
					if (cfg.pickMax ? e > outerEdge : e < outerEdge) {
						outerIdx = i;
						outerEdge = e;
					}
				}

				// Domain line may be absent during axis re-mount (see #key in Axis.svelte)
				const domain = axes[outerIdx].getElementsByClassName('domain')[0];
				if (domain) {
					const lineEdge = domain.getBoundingClientRect()[cfg.edge];
					axisWidths[cfg.side] = Math.round(cfg.width(outerEdge, lineEdge) / scale + cfg.pad);
				}
			}

			return axisWidths;
		}

		autoScalePadding(side) {
			// Never from a NODE. `padding` is a property of the FIGURE, and a node draws the
			// plot smaller with type scaled to match, so margins measured there describe the
			// node, not the figure. Letting it write would redefine the figure's margins from
			// whichever view happened to mount last.
			if (this.renderBox) return;
			// A side the user set is kept (applyAutoPadding, plots/viewBox.js).
			applyAutoPadding(this, side, this.getAutoScaleValues(), (v) => !!v);
		}

		addData(dataIN) {
			this.data.push(new ScatterDataclass(this, dataIN));
			ensureUniqueEncodingIds(this);
		}
		removeData(idx) {
			this.data.splice(idx, 1);
		}

		/** Add an overlay of `kind` ('line' | 'band'), optionally with a `form`; returns it. */
		addOverlay(kind, form) {
			const overlay = new OverlayClass(this, { kind, form });
			this.overlays.push(overlay);
			return overlay;
		}

		removeOverlay(id) {
			const idx = this.overlays.findIndex((o) => o.id === id);
			if (idx >= 0) this.overlays.splice(idx, 1);
		}

		// Legacy entry point, kept because aiEdit.js and the MCP schema generator
		// feature-detect it (`supportsBands`). A night band is now a repeating band
		// overlay; `bandIN` takes the old NightBand json shape.
		addNightBand(bandIN) {
			const overlay = OverlayClass.fromLegacyNightBand(this, bandIN);
			this.overlays.push(overlay);
			return overlay;
		}

		// Collect all legend items: the series first, then every enabled overlay
		// that carries a label.
		getLegendItems = $derived.by(() => {
			const items = [];
			this.data.forEach((datum) => {
				const legendItem = datum.getLegendItem();
				if (legendItem) {
					// Only add if the data series has visible elements
					items.push(legendItem);
				}
			});
			items.push(...overlayLegendItems(this.overlays));
			return items;
		});

		/** The draw context every overlay's geometry() takes (repeating bands read it). */
		overlayContext() {
			return {
				xDomainMin: this.xlims[0],
				xDomainMax: this.xlims[1],
				// Where a band that follows the data starts: the data minimum (or the user's
				// minimum), not the padded edge of the domain.
				xAnchorMin: this.xlimsUnpadded[0],
				xIsTime: this.anyXdataTime,
				// The clock a typed time or a repeating band's start is read in (per-column time
				// zone, phase 2): the first time series' column, as the axis.
				xClockZone: this.anyXdataTime ? columnClock(this.xTimeSeries[0]?.x ?? null).zone : null
			};
		}

		getDownloadData() {
			const headers = [];
			const columns = [];
			this.data.forEach((datum) => {
				const label = datum.displayLabel;
				let xData = datum.xData;
				// Convert datetime x values to ISO strings for readability
				if (this.anyXdataTime) {
					if (datum.x.type === 'time') {
						xData = xData.map((/** @type {number} */ ms) => new Date(ms).toISOString());
					} else {
						const origin = this.xOriginFor(datum.x);
						if (origin != null) {
							xData = xData.map((/** @type {number} */ h) =>
								new Date(origin + h * 3600000).toISOString()
							);
						}
					}
				}
				const yData = datum.yData;
				headers.push(`x_${label}`, `y_${label}`);
				columns.push(xData, yData);
				// Colour by: the value each point is coloured by (plan 3.9), e.g. its hour of day.
				if (datum.colourActive) {
					headers.push(`c_${label}`);
					columns.push(datum.colourEncoded.values.map(encodedCsvCell));
				}
				// Size by: the value each point is sized by (plan 3.9).
				if (datum.sizeActive) {
					headers.push(`s_${label}`);
					columns.push(datum.sizeEncoded.values.map((v) => (Number.isFinite(v) ? v : '')));
				}
			});
			// Overlays: each enabled one's resolved positions/edges, under its name.
			const isoX = (v) => (this.anyXdataTime ? new Date(v).toISOString() : v);
			const ov = overlayDownloadColumns(this.overlays, this.overlayContext(), isoX);
			headers.push(...ov.headers);
			columns.push(...ov.columns);
			const maxLen = Math.max(...columns.map((c) => c.length), 0);
			const rows = [];
			for (let i = 0; i < maxLen; i++) {
				rows.push(columns.map((col) => (i < col.length ? col[i] : '')));
			}
			return { headers, rows };
		}

		toJSON() {
			return {
				xlimsIN: this.xlimsIN,
				xLogScale: this.xLogScale,
				xTickFormat: this.xTickFormat,
				ylimsLeftIN: this.ylimsLeftIN,
				ylimsRightIN: this.ylimsRightIN,
				yLogScaleLeft: this.yLogScaleLeft,
				yLogScaleRight: this.yLogScaleRight,
				padding: this.#padding,
				...(this.paddingAuto ? { paddingAuto: { ...this.paddingAuto } } : {}),
				xAxis: this.xAxis.toJSON(),
				yAxisLeft: this.yAxisLeft.toJSON(),
				yAxisRight: this.yAxisRight.toJSON(),
				data: this.data,
				legend: this.legend.toJSON(),
				overlays: overlaysToJSON(this.overlays),
				// The colour bar's settings, while any series is coloured by a column.
				...this.encodingKeys.toJSON()
			};
		}
		static fromJSON(parent, json) {
			if (!json) {
				return new Scatterplotclass(parent, null);
			}

			const scatter = new Scatterplotclass(parent, null);
			// Keep the constructor defaults when a field is absent — a partial inner
			// (e.g. a Quick-Plot spawn passing just `{ data }`) must still yield valid
			// layout, or plotheight reads `undefined.top`. Mirrors CircularPhase.
			scatter.padding = json.padding ?? scatter.padding;
			scatter.paddingAuto = json.paddingAuto ?? null;
			scatter.xlimsIN = json.xlimsIN ?? scatter.xlimsIN;
			scatter.xLogScale = json.xLogScale ?? false;
			// '' is meaningful (automatic), so `??` rather than `||`: a saved empty string
			// must not fall through to a default and start forcing a format.
			scatter.xTickFormat = json.xTickFormat ?? scatter.xTickFormat;
			scatter.ylimsLeftIN = json.ylimsLeftIN || [null, null];
			scatter.ylimsRightIN = json.ylimsRightIN || [null, null];
			scatter.yLogScaleLeft = json.yLogScaleLeft ?? false;
			scatter.yLogScaleRight = json.yLogScaleRight ?? false;

			// Support both new AxisClass format and old individual properties
			if (json.xAxis) {
				scatter.xAxis = AxisClass.fromJSON(json.xAxis);
			} else {
				scatter.xAxis = new AxisClass({
					label: json.xlabel ?? '',
					gridlines: json.xgridlines ?? true
				});
			}
			if (json.yAxisLeft) {
				scatter.yAxisLeft = AxisClass.fromJSON(json.yAxisLeft);
			} else {
				scatter.yAxisLeft = new AxisClass({
					label: json.ylabelLeft ?? '',
					gridlines: json.ygridlinesLeft ?? true
				});
			}
			if (json.yAxisRight) {
				scatter.yAxisRight = AxisClass.fromJSON(json.yAxisRight);
			} else {
				scatter.yAxisRight = new AxisClass({
					label: json.ylabelRight ?? '',
					gridlines: json.ygridlinesRight ?? false
				});
			}

			// `show` defaults on: a bar that is absent from the file (the plot was not coloured
			// when saved) must come back visible.
			scatter.colourScale = json.colourScale ?? null;
			scatter.sizeScale = json.sizeScale ?? null;
			if (json.data) {
				scatter.data = json.data.map((d) => ScatterDataclass.fromJSON(d, scatter));
				ensureUniqueEncodingIds(scatter);
			} else if (json.dataIn) {
				// Creation-time hint: wire raw column refs via the live addData path so
				// undo/redo of a brand-new plot replays its data wiring (see addPlot op).
				scatter.addData(json.dataIn);
			}
			// Overlays, then any LEGACY night bands migrated behind them. Both after
			// `data` is populated: a legacy night band reads the time axis to scale
			// custom-band durations, and ribbon fills borrow the first series colour.
			// A Line saved with several `at` columns (before 2026-09-18) becomes one
			// Line per column (see overlaysFromJSON).
			overlaysFromJSON(scatter, json, { legacyNightBands: true });
			scatter.legend = LegendClass.fromJSON(json.legend);
			return scatter;
		}
	}

	export const definition = {
		displayName: Scatterplot_displayName,
		defaultDataInputs: Scatterplot_defaultDataInputs,
		controlHeaders: Scatterplot_controlHeaders,
		plotClass: Scatterplotclass
	};
</script>

<script>
	import NumberWithUnits, { numberOrNull } from '$lib/components/inputs/NumberWithUnits.svelte';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import Toggle from '$lib/components/inputs/Toggle.svelte';
	import Icon from '$lib/icons/Icon.svelte';
	import { appState } from '$lib/core/core.svelte';
	import {
		formatTimeAxisTick,
		formatDateTime,
		dominantTickPattern,
		shownZoneLabel,
		DEFAULT_DATE_FORMAT
	} from '$lib/utils/time/displayTime.js';
	import { axisMixedZonesNote } from '$lib/utils/time/zoneNotes.js';
	import { untrack } from 'svelte';
	import { flip } from 'svelte/animate';
	import { slide } from 'svelte/transition';
	import { tick } from 'svelte';
	import Legend, { LegendClass } from '$lib/components/plotbits/Legend.svelte';
	import SeriesBlockHeader from '$lib/components/plotbits/SeriesBlockHeader.svelte';
	import DataAddHeader from '$lib/components/plotbits/DataAddHeader.svelte';
	import DateTimeHrs from '$lib/components/inputs/DateTimeHrs.svelte';
	import PlotBrush from '$lib/components/plotbits/PlotBrush.svelte';
	import OverlayLayers from '$lib/components/plotbits/OverlayLayers.svelte';
	import OverlaysTab from '$lib/components/plotbits/OverlaysTab.svelte';
	import Encoding from '$lib/components/plotbits/Encoding.svelte';
	import ColourScale from '$lib/components/plotbits/ColourScale.svelte';
	import SizeKey from '$lib/components/plotbits/SizeKey.svelte';
	import {
		limitsFromBrush,
		toLimitNumber,
		zoomLimitsAroundPoint
	} from '$lib/components/plotbits/helpers/brushHelpers.js';
	import { applyLinkedZoom } from '$lib/plots/plotZoom.js';

	// `brushable` = this is a full-size interactive workspace plot (vs a tiny
	// embedded preview). `zoomMode` = the user has turned Zoom on for THIS plot via
	// the selection toolbar; only then do brush + plain-wheel zoom engage, so plain
	// scroll keeps panning the canvas otherwise. Shift+wheel always zooms.
	let { theData, which, brushable = false, zoomMode = false } = $props();
	// Prefix for the ids that tie each series row's label to its column picker.
	const labelUid = $props.id();

	/**
	 * An x tick label for a TIME x axis.
	 *
	 * Empty `xTickFormat` keeps `formatTimeAxisTick`'s multi-resolution cascade, which picks
	 * a format per tick from what that tick actually is. A non-empty one overrides every tick
	 * with the user's dayjs pattern, which is what a figure spanning days usually wants and
	 * what a figure spanning hours usually does not; hence override rather than default.
	 *
	 * Both paths format in the zone the x column is shown in (its own zone, or "Show times in").
	 */
	function xTick(d) {
		const fmt = theData.plot.xTickFormat;
		const zoneOf = theData.plot.xTimeFrame;
		return fmt && fmt.trim() ? formatDateTime(d, fmt, zoneOf) : formatTimeAxisTick(d, zoneOf);
	}

	// --- Brush-to-zoom (view only; writes the same *IN limit overrides the axis
	// control inputs use, so it's fully reversible and serialises with the plot). Each brush,
	// reset and wheel gesture is one undo step (plotZoom.js). ---
	function applyBrushZoom(box) {
		const p = theData.plot;
		const limits = limitsFromBrush(box, {
			xScale: p.XScale,
			yScaleLeft: p.hasLeftAxisData ? p.YScaleLeft : null,
			yScaleRight: p.hasRightAxisData ? p.YScaleRight : null
		});
		// `theData` is the plot, or the facet PANEL this instance renders: on a panel the
		// x-range goes to the generator (every panel shares it) and the y-limits to this
		// panel's override (plotZoom.js).
		applyLinkedZoom(theData, limits);
	}
	function resetBrushZoom() {
		applyLinkedZoom(theData, {
			xlims: [null, null],
			ylimsLeft: [null, null],
			ylimsRight: [null, null]
		});
	}

	// Wheel-zoom over the plot area, anchored on the cursor. Handled at the SVG
	// level (not the brush hit-rect, which sits below the data) so the wheel is
	// caught even over points/lines. Only intercepts inside the plot area; wheel
	// on the margins/axes falls through to the workspace so the canvas still pans.
	let svgEl = $state(null);
	function handleWheelZoom(e) {
		if (!brushable) return;
		// Plain wheel only zooms when Zoom mode is on for this plot; otherwise let
		// it bubble to the workspace so scroll pans the canvas. Shift+wheel always
		// zooms (the power-user shortcut, works even with Zoom mode off).
		if (!zoomMode && !e.shiftKey) return;
		const p = theData.plot;
		const rect = svgEl?.getBoundingClientRect();
		if (!rect) return;
		// Rendered px per user-unit (the SVG is CSS-scaled inside the workspace). Measured
		// against the size THIS view drew at, so a pointer lands on the same data point in a
		// canvas node as in the workspace.
		const sx = rect.width > 0 ? rect.width / p.viewWidth : 1;
		const sy = rect.height > 0 ? rect.height / p.viewHeight : 1;
		const localX = (e.clientX - rect.left) / sx - p.padding.left;
		const localY = (e.clientY - rect.top) / sy - p.padding.top;
		// Outside the plotting region → let the workspace handle the wheel.
		if (localX < 0 || localX > p.plotwidth || localY < 0 || localY > p.plotheight) return;

		e.preventDefault();
		e.stopPropagation();
		const factor = e.deltaY > 0 ? 1.1 : 0.9; // out : in
		const xlims = zoomLimitsAroundPoint(
			p.XScale.domain(),
			toLimitNumber(p.XScale.invert(localX)),
			factor
		);
		const ylimsLeft = p.hasLeftAxisData
			? zoomLimitsAroundPoint(
					p.YScaleLeft.domain(),
					toLimitNumber(p.YScaleLeft.invert(localY)),
					factor
				)
			: null;
		const ylimsRight = p.hasRightAxisData
			? zoomLimitsAroundPoint(
					p.YScaleRight.domain(),
					toLimitNumber(p.YScaleRight.invert(localY)),
					factor
				)
			: null;
		// A wheel gesture is many ticks: each coalesces into the same undo step (plotZoom.js).
		applyLinkedZoom(theData, { xlims, ylimsLeft, ylimsRight }, { coalesce: true });
	}

	//Tooltip
	let tooltip = $state({ visible: false, x: 0, y: 0, content: '' });
	const handleTooltip = bindAltTooltipToggle(
		() => tooltip,
		(v) => {
			tooltip = v;
		}
	);

	// Build the siblings list so every series hover shows all series' values at the hovered x.
	let scatterSiblings = $derived.by(() => {
		if (which !== 'plot' || !theData?.plot?.data) return [];
		const out = [];
		for (const d of theData.plot.data) {
			const xArr = d.xData;
			const yArr = d.yData;
			if (!xArr.length || !yArr.length) continue;
			const origin = theData.plot.xOriginFor(d.x);
			const xD =
				origin != null ? xArr.map(/** @param {number} v */ (v) => origin + v * 3600000) : xArr;
			out.push({
				label: d.displayLabel,
				colour: d.points?.colour || d.line?.colour || 'black',
				findYAt: /** @param {number} x */ (x) => findNearestY(xD, yArr, x)
			});
		}
		return out;
	});

	// After the first draw has landed, not from the SVG as it was at mount (see
	// autoPadWhenDrawn, plots/viewBox.js), and again whenever what the axes print changes:
	// a spectrum that arrives after the first draw, an upstream edit, a new title. Measured
	// only at mount, a wide tick label that came later ("2,000") pushed the y title out of
	// the figure whenever the control panel was not open (and in every headless render).
	$effect(() => {
		if (which != 'plot') return;
		theData.plot.yAxisLeft.label;
		theData.plot.yAxisRight.label;
		theData.plot.xAxis.label;
		theData.plot.xlims;
		theData.plot.ylimsLeft;
		theData.plot.ylimsRight;
		return untrack(() => autoPadWhenDrawn(theData.plot));
	});
	//check for axes if the labels change
	$effect(() => {
		if (which == 'controls') {
			theData.yAxisLeft.label;
			theData.yAxisRight.label;
			theData.xAxis.label;
			theData.xlims;
			theData.ylimsLeft;
			theData.ylimsRight;

			theData.autoScalePadding('all');
		}
	});
</script>

{#snippet controls(theData)}
	{#if appState.currentControlTab === 'properties'}
		<div class="div-line"></div>

		<Legend
			legendData={theData.legend}
			figureStyle={theData.parentBox?.style}
			canPlaceOutside={true}
			which="controls"
		/>

		{#if theData.colourKey}
			<div class="div-line"></div>
			<!-- The colour bar of Colour by (a series' Data settings). -->
			<ColourScale
				scaleData={theData.colourScale}
				categories={theData.colourKey?.categorical ? theData.colourKey.categories : null}
				figureStyle={theData.parentBox?.style}
				which="controls"
			/>
		{/if}
		{#if theData.sizeKey}
			<div class="div-line"></div>
			<!-- The size key of Size by. -->
			<SizeKey
				scaleData={theData.sizeScale}
				figureStyle={theData.parentBox?.style}
				which="controls"
			/>
		{/if}

		<div class="control-component">
			<div class="control-component-title">
				<p>Padding</p>
			</div>
			<div class="control-input-square">
				<ControlInput label="Top">
					<div style="display: flex;  justify-content: flex-start; align-items: center; gap: 8px;">
						<NumberWithUnits bind:value={theData.figurePadding.top} />
					</div>
				</ControlInput>

				<ControlInput label="Bottom">
					<div
						style="    display: flex;  justify-content: flex-start; align-items: center; gap: 8px;"
					>
						<NumberWithUnits bind:value={theData.figurePadding.bottom} />
					</div>
				</ControlInput>

				<ControlInput label="Left">
					<div
						style="    display: flex;  justify-content: flex-start; align-items: center; gap: 8px;"
					>
						<NumberWithUnits bind:value={theData.figurePadding.left} />
					</div>
				</ControlInput>

				<ControlInput label="Right">
					<div
						style="    display: flex;  justify-content: flex-start; align-items: center; gap: 8px;"
					>
						<NumberWithUnits bind:value={theData.figurePadding.right} />
					</div>
				</ControlInput>
			</div>
		</div>

		{#if theData.hasLeftAxisData}
			<div class="div-line"></div>

			<Axis
				axisData={theData.yAxisLeft}
				which="controls"
				title="Left Y-axis"
				defaultLabel={theData.defaultYLeftLabel}
			>
				<div class="control-input-horizontal">
					<ControlInput label="Min">
						<NumberWithUnits
							nullable
							step="0.1"
							value={theData.ylimsLeftIN[0] ?? theData.ylimsLeft[0]}
							onInput={(val) => {
								theData.ylimsLeftIN[0] = numberOrNull(val);
							}}
						/>
					</ControlInput>

					<ControlInput label="Max">
						<NumberWithUnits
							nullable
							step="0.1"
							value={theData.ylimsLeftIN[1] ?? theData.ylimsLeft[1]}
							onInput={(val) => {
								theData.ylimsLeftIN[1] = numberOrNull(val);
							}}
						/>
					</ControlInput>

					{#if theData.ylimsLeftIN[0] != null || theData.ylimsLeftIN[1] != null}
						<div class="control-component-input-icons">
							<button
								type="button"
								{@attach attachTooltip('Reset the left y limits to automatic')}
								class="icon"
								onclick={() => (theData.ylimsLeftIN = [null, null])}
							>
								<Icon
									name="reset"
									width={14}
									height={14}
									className="control-component-input-icon"
								/>
							</button>
						</div>
					{/if}
				</div>

				<div class="control-input-vertical">
					<label class="control-input-checkbox">
						<input type="checkbox" bind:checked={theData.yLogScaleLeft} />
						<span class="ci-label">Log scale</span>
					</label>
				</div>
			</Axis>
		{/if}

		{#if theData.hasRightAxisData}
			<div class="div-line"></div>

			<Axis
				axisData={theData.yAxisRight}
				which="controls"
				title="Right Y-axis"
				defaultLabel={theData.defaultYRightLabel}
			>
				<div class="control-input-horizontal">
					<ControlInput label="Min">
						<NumberWithUnits
							nullable
							step="0.1"
							value={theData.ylimsRightIN[0] ?? theData.ylimsRight[0]}
							onInput={(val) => {
								theData.ylimsRightIN[0] = numberOrNull(val);
							}}
						/>
					</ControlInput>

					<ControlInput label="Max">
						<NumberWithUnits
							nullable
							step="0.1"
							value={theData.ylimsRightIN[1] ?? theData.ylimsRight[1]}
							onInput={(val) => {
								theData.ylimsRightIN[1] = numberOrNull(val);
							}}
						/>
					</ControlInput>

					{#if theData.ylimsRightIN[0] != null || theData.ylimsRightIN[1] != null}
						<div class="control-component-input-icons">
							<button
								type="button"
								{@attach attachTooltip('Reset the right y limits to automatic')}
								class="icon"
								onclick={() => (theData.ylimsRightIN = [null, null])}
							>
								<Icon
									name="reset"
									width={14}
									height={14}
									className="control-component-input-icon"
								/>
							</button>
						</div>
					{/if}
				</div>

				<div class="control-input-vertical">
					<label class="control-input-checkbox">
						<input type="checkbox" bind:checked={theData.yLogScaleRight} />
						<span class="ci-label">Log scale</span>
					</label>
				</div>
			</Axis>
		{/if}

		<div class="div-line"></div>

		<Axis
			axisData={theData.xAxis}
			which="controls"
			title="X-axis"
			tickMode={theData.xTickMode}
			defaultLabel={theData.defaultXLabel}
		>
			<div class="control-input-horizontal">
				{#if theData.anyXdataTime}
					<ControlInput label="Min" associate={false}>
						<DateTimeHrs
							label="X-axis minimum"
							frame={theData.xTimeFrame}
							value={(() => {
								const v = theData.xlimsIN[0] ?? theData.xlims[0];
								return v;
							})()}
							onChange={(val) => {
								theData.xlimsIN[0] = val ? Number(new Date(new Date(val).toUTCString())) : null;
							}}
						/>
					</ControlInput>

					<ControlInput label="Max" associate={false}>
						<DateTimeHrs
							label="X-axis maximum"
							frame={theData.xTimeFrame}
							value={(() => {
								const v = theData.xlimsIN[1] ?? theData.xlims[1];
								return v;
							})()}
							onChange={(val) => {
								theData.xlimsIN[1] = val ? Number(new Date(new Date(val).toUTCString())) : null;
							}}
						/>
					</ControlInput>
				{:else}
					<ControlInput label="Min">
						<NumberWithUnits
							nullable
							step="0.1"
							value={theData.xlimsIN[0] ?? theData.xlims[0]}
							onInput={(val) => {
								theData.xlimsIN[0] = numberOrNull(val);
							}}
						/>
					</ControlInput>

					<ControlInput label="Max">
						<NumberWithUnits
							nullable
							step="0.1"
							value={theData.xlimsIN[1] ?? theData.xlims[1]}
							onInput={(val) => {
								theData.xlimsIN[1] = numberOrNull(val);
							}}
						/>
					</ControlInput>
				{/if}
				{#if theData.xlimsIN[0] != null || theData.xlimsIN[1] != null}
					<div class="control-component-input-icons">
						<button
							type="button"
							{@attach attachTooltip('Reset the x limits to automatic')}
							class="icon"
							onclick={() => (theData.xlimsIN = [null, null])}
						>
							<Icon name="reset" width={14} height={14} className="control-component-input-icon" />
						</button>
					</div>
				{/if}
			</div>
			<div class="control-input-vertical">
				{#if !theData.anyXdataTime}
					<label class="control-input-checkbox">
						<input type="checkbox" bind:checked={theData.xLogScale} />
						<span class="ci-label">Log scale</span>
					</label>
				{:else}
					<!-- Only meaningful for a time x axis; a number axis has no date to format.
					     The placeholder is the format the ticks are ACTUALLY using right now, so
					     the box shows something to edit rather than the word "Automatic". -->
					{@const autoPattern =
						dominantTickPattern(
							theData.XScale?.ticks?.(theData.xAxis?.nticks ?? 5) ?? [],
							theData.xTimeFrame
						) ?? DEFAULT_DATE_FORMAT}
					<ControlInput label="Date tick format">
						<input
							type="text"
							bind:value={theData.xTickFormat}
							placeholder={autoPattern}
							title="Empty lets each tick pick its own resolution (currently {autoPattern}). Type a date format to use one for every tick."
						/>
					</ControlInput>
					{#if theData.xTimeZonesDiffer}
						<p class="x-zone-note" data-testid="x-zone-note">
							{axisMixedZonesNote(shownZoneLabel(theData.xTimeFrame))}
						</p>
					{/if}
				{/if}
			</div>
		</Axis>
	{:else if appState.currentControlTab === 'data'}
		<div id="dataSettings">
			<DataAddHeader
				count={theData.data.length}
				onadd={async () => {
					theData.addData({
						x: null,
						y: null
					});

					await tick();

					//Scroll to the bottom of dataSettings
					dataSettingsScrollTo('bottom');
				}}
			/>

			{#each theData.data as datum, i (datum.x.id + '-' + datum.y.id)}
				<div
					class="dataBlock"
					animate:flip={{ duration: 500 }}
					in:slide={{ duration: 500, axis: 'y' }}
					out:slide={{ duration: 500, axis: 'y' }}
				>
					<SeriesBlockHeader inner={theData} {datum} index={i} />

					<div class="data-wrapper">
						<div class="x-select">
							<ControlInput label="X values (x)" associate={false} id="{labelUid}-x-{datum.x.id}"
							></ControlInput>

							<Column labelledby="{labelUid}-x-{datum.x.id}" col={datum.x} canChange={true} />
						</div>
						<div class="y-select">
							<ControlInput label="Y values (y)" associate={false} id="{labelUid}-y-{datum.y.id}"
							></ControlInput>
							<Column labelledby="{labelUid}-y-{datum.y.id}" col={datum.y} canChange={true} />
						</div>

						<div class="control-input-vertical">
							<ControlInput label="Y-axis" associate={false}>
								<Toggle
									Labels={['Left', 'Right']}
									onChange={(v) => (datum.yAxis = v ? 'right' : 'left')}
								/>
							</ControlInput>
						</div>

						<Points pointsData={datum.points} which="controls" />
						{#if datum.points.draw || datum.line.draw}
							<Encoding {datum} />
						{/if}
						<Line
							lineData={datum.line}
							x={datum.xData}
							y={datum.yData}
							xscale={theData.XScale}
							yscale={datum.yAxis === 'left' ? theData.YScaleLeft : theData.YScaleRight}
							which="controls"
						/>
					</div>
					<div class="div-line"></div>
				</div>
			{/each}
		</div>
	{:else if appState.currentControlTab === 'overlays'}
		<OverlaysTab inner={theData} />
	{/if}
{/snippet}

{#snippet plot(theData)}
	<svg
		bind:this={svgEl}
		id={'plot' + theData.plot.parentBox.id}
		width={theData.plot.viewWidth}
		height={theData.plot.viewHeight}
		viewBox="0 0 {theData.plot.viewWidth} {theData.plot.viewHeight}"
		style={`background: var(--surface-card); position: absolute;${
			brushable && zoomMode ? ' cursor: crosshair;' : ''
		}`}
		ontooltip={handleTooltip}
		onwheel={brushable ? handleWheelZoom : null}
	>
		<!-- The Left Y-axis -->
		{#if theData.plot.hasLeftAxisData}
			<Axis
				figureStyle={theData.plot.viewStyle}
				height={theData.plot.plotheight}
				width={theData.plot.plotwidth}
				scale={theData.plot.YScaleLeft}
				position="left"
				plotPadding={theData.plot.padding}
				axisData={theData.plot.yAxisLeft}
				defaultLabel={theData.plot.defaultYLeftLabel}
				which="plot"
			/>
		{/if}

		<!-- The Right Y-axis (only if there's data on right axis) -->
		{#if theData.plot.hasRightAxisData}
			<Axis
				figureStyle={theData.plot.viewStyle}
				height={theData.plot.plotheight}
				width={theData.plot.plotwidth}
				scale={theData.plot.YScaleRight}
				position="right"
				plotPadding={theData.plot.padding}
				axisData={theData.plot.yAxisRight}
				defaultLabel={theData.plot.defaultYRightLabel}
				which="plot"
			/>
		{/if}

		<!-- The X-axis -->
		<Axis
			figureStyle={theData.plot.viewStyle}
			height={theData.plot.plotheight}
			width={theData.plot.plotwidth}
			scale={theData.plot.XScale}
			position="bottom"
			plotPadding={theData.plot.padding}
			axisData={theData.plot.xAxis}
			defaultLabel={theData.plot.defaultXLabel}
			tickMode={theData.plot.xTickMode}
			tickFormat={theData.plot.anyXCategoryData
				? (/** @type {any} */ d) => String(d)
				: theData.plot.anyXdataTime
					? (/** @type {any} */ d) => xTick(d)
					: null}
			which="plot"
		/>

		<!-- Bands BENEATH the series (fixed draw order; lines go above, after the data). -->
		<OverlayLayers inner={theData.plot} layer="bands" />

		{#each theData.plot.data as datum (datum.x.id + '-' + datum.y.id)}
			{#if datum.xData.length > 0 && datum.yData.length > 0}
				{@const _xOrigin = theData.plot.xOriginFor(datum.x)}
				{@const xDATA =
					_xOrigin != null ? datum.xData.map((d) => _xOrigin + d * 3600000) : datum.xData}
				{@const yScale =
					datum.yAxis === 'left' ? theData.plot.YScaleLeft : theData.plot.YScaleRight}
				<Line
					lineData={datum.line}
					x={xDATA}
					y={datum.yData}
					xscale={theData.plot.XScale}
					yscale={yScale}
					xoffset={theData.plot.padding.left}
					yoffset={theData.plot.padding.top}
					tooltip={true}
					xtype={theData.plot.anyXdataTime ? 'time' : datum.x.type}
					xZone={theData.plot.xTimeFrame}
					dataLabel={datum.displayLabel}
					dataColour={datum.line.colour}
					xLabel={theData.plot.xAxis.label || 'x'}
					yLabel={datum.yAxis === 'left'
						? theData.plot.yAxisLeft.label || 'y'
						: theData.plot.yAxisRight.label || 'y'}
					siblings={scatterSiblings}
					hideOnAlt={true}
					colourBy={datum.colourLineRender}
					which="plot"
				/>
				<Points
					pointsData={datum.points}
					x={xDATA}
					xtype={theData.plot.anyXdataTime ? 'time' : datum.x.type}
					xZone={theData.plot.xTimeFrame}
					y={datum.yData}
					xscale={theData.plot.XScale}
					yscale={yScale}
					radius={datum.pointradius}
					fillCol={datum.pointcolour}
					yoffset={theData.plot.padding.top}
					xoffset={theData.plot.padding.left}
					tooltip={true}
					dataLabel={datum.displayLabel}
					dataColour={datum.points.colour}
					xLabel={theData.plot.xAxis.label || 'x'}
					yLabel={datum.yAxis === 'left'
						? theData.plot.yAxisLeft.label || 'y'
						: theData.plot.yAxisRight.label || 'y'}
					siblings={scatterSiblings}
					hideOnAlt={true}
					colourBy={datum.colourRender}
					sizeBy={datum.sizeRender}
					which="plot"
				/>
			{/if}
		{/each}
		<!-- Reference lines ABOVE the series. -->
		<OverlayLayers inner={theData.plot} layer="lines" />
		<!-- Brush-zoom: listens for pointerdown on the whole <svg> (via svgEl) so a
		     drag can START anywhere over the plot, including on top of a point, and
		     hover-tooltips still work (no covering overlay). Mounted for every
		     interactive plot; it only ARMS when Zoom mode is on OR Shift is held (so
		     Shift+drag zooms any plot, like Shift+wheel). Selection box renders here,
		     above the data, translated to the plot area. -->
		{#if brushable}
			<g style="transform: translate({theData.plot.padding.left}px, {theData.plot.padding.top}px);">
				<PlotBrush
					{svgEl}
					{zoomMode}
					padding={theData.plot.padding}
					plotwidth={theData.plot.plotwidth}
					plotheight={theData.plot.plotheight}
					onZoom={applyBrushZoom}
					onReset={resetBrushZoom}
				/>
			</g>
		{/if}
		<Legend
			figureStyle={theData.plot.viewStyle}
			legendData={theData.plot.legend}
			items={theData.plot.getLegendItems}
			plotWidth={theData.plot.plotwidth}
			plotHeight={theData.plot.plotheight}
			padding={theData.plot.padding}
			autoPlacement={theData.plot.legendLayout.auto}
			outsidePosition={theData.plot.legendLayout.outsidePosition}
			which="plot"
		/>
		<!-- Colour by / Size by: the colour bar and the size key, stacked clear of the legend
		     (encodingHost.placeKey). -->
		{#if theData.plot.encodingKeys.drawProps}
			<ColourScale {...theData.plot.encodingKeys.drawProps} which="plot" />
		{/if}
		{#if theData.plot.encodingKeys.sizeDrawProps}
			<SizeKey {...theData.plot.encodingKeys.sizeDrawProps} which="plot" />
		{/if}
	</svg>
	<PlotTooltip visible={tooltip.visible} x={tooltip.x} y={tooltip.y} content={tooltip.content} />
{/snippet}

{#if which === 'plot'}
	{@render plot(theData)}
{:else if which === 'controls'}
	{@render controls(theData)}
{/if}

<style>
	.x-zone-note {
		margin: var(--space-1) 0 0;
		font-size: var(--font-xs);
		color: var(--color-text-muted);
	}
</style>
