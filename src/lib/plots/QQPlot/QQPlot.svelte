<script module>
	import { autoSeriesColour, pickedColour } from '$lib/plots/autoSeriesColour.js';
	// @ts-nocheck
	// Q-Q plot — a SELF-COMPUTING normal quantile-quantile plot.
	//
	// Takes raw data columns directly (one `column` ref per wired series, exactly like the
	// Histogram / CorrelationHeatmap plots) and computes the quantile pairs ITSELF via
	// utils/qq.js — Blom plotting positions (the same convention as the Shapiro-Wilk
	// m-values in utils/normality.js), a quartile reference line (R's qqline), and a
	// pointwise confidence envelope (the car::qqPlot construction). So it stands alone —
	// wire a column in, see how the data departs from normal — with no dependency on the
	// NormalityTest node (whose Quick-Plot spawns this plot). Storage field is `column`,
	// which the workflow graph's edge detection recognises (ProcessNode checks
	// x/y/z/column), so input wires draw and upstream edits propagate.
	//
	// v1 draws the NORMAL theoretical distribution only; `distribution` is persisted (as
	// 'normal') so sessions never need migrating when other distributions are added. A
	// fit node's `resid_<y>` outputs are ordinary columns, so residual Q-Q needs nothing
	// special — just wire the residual column.
	import { Column as ColumnClass } from '$lib/core/Column.svelte';
	import { seriesDisplayLabel } from '$lib/components/plotbits/helpers/seriesLabel.js';
	import {
		viewFontScale,
		viewStyleFor,
		scalePadding,
		viewPadFloorFor,
		applyAutoPadding,
		autoPadWhenDrawn
	} from '$lib/plots/viewBox.js';
	import Column from '$lib/core/Column.svelte';
	import Axis, { AxisClass } from '$lib/components/plotbits/Axis.svelte';
	import { scaleLinear } from 'd3-scale';
	import { LegendAutoLayout, rightOfPlot } from '$lib/components/plotbits/legendAuto.svelte.js';
	import ColourPicker from '$lib/components/inputs/ColourPicker.svelte';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import { dataSettingsScrollTo } from '$lib/components/views/dataSettingsScroll.js';
	import { qqPoints } from '$lib/utils/qq.js';
	import { OverlayClass } from '$lib/components/plotbits/Overlay.svelte';
	import {
		overlayExtentOf,
		overlayLegendItems,
		overlaysFromJSON,
		overlaysToJSON
	} from '$lib/components/plotbits/overlayHost.js';
	import {
		EncodedSeries,
		EncodingKeyLayout,
		COLOUR_BY_SWATCH,
		ensureUniqueEncodingIds,
		withEncodingKeysOutside
	} from '$lib/components/plotbits/colourBySeries.svelte.js';
	import { encodedCsvCell } from '$lib/components/plotbits/encodingHost.js';
	import { markerPaths } from '$lib/components/plotbits/markerPaths.js';

	export const QQPlot_defaultDataInputs = ['column'];
	export const QQPlot_controlHeaders = ['Properties', 'Data', 'Overlays'];
	export const QQPlot_displayName = 'Q-Q plot';

	class QQPlotDataclass extends EncodedSeries {
		static descriptors = {
			// Colour by (plotbits/colourBySeries.svelte.js): how the colour column is read and
			// drawn. The column itself is wiring (`colourBy`, a Column), like `column`.
			colourEncoding: { descend: true, label: 'Colour by' },
			// Size by: how the size column is read and drawn (plan 3.7).
			sizeEncoding: { descend: true, label: 'Size by' }
		};

		parentPlot = $state();
		column = $state();
		label = $state('Series 1');
		// The user's pick, or null while automatic (autoSeriesColour.js): read at draw time, so
		// the column's appearance-map colour applies, and saved as null.
		#explicitColour = $state(null);
		get colour() {
			return autoSeriesColour(this, this.#explicitColour);
		}
		set colour(v) {
			this.#explicitColour = pickedColour(v);
		}
		pointRadius = $state(3);
		opacity = $state(0.85);

		constructor(parent, dataIN) {
			super();
			this.parentPlot = parent;
			if (dataIN?.column) {
				this.column = ColumnClass.fromJSON(dataIN.column);
			} else {
				this.column = new ColumnClass({ refId: -1 });
			}
			// Blank by default; `displayLabel` falls back to the wired column's name.
			this.label = dataIN?.label ?? '';
			this.colour = dataIN?.colour ?? null;
			this.pointRadius = dataIN?.pointRadius ?? 3;
			this.opacity = dataIN?.opacity ?? 0.85;
			// Colour by / Size by: each restored only when it was on (both halves present).
			this.restoreEncodings(dataIN);
		}

		// ---- Encoding hooks (EncodedSeries: Colour by and Size by) ----
		// A mark is a SORTED sample: it keeps the colour of the row it came from (plan 3.12).
		get markRows() {
			return this.qq.order;
		}
		get markRowCount() {
			return (this.column?.getData?.() ?? []).length;
		}
		get drawsPoints() {
			return true;
		}
		get colourPointColour() {
			return this.colour;
		}
		// Size by: a point with no size value keeps the series' point radius.
		get defaultRadius() {
			return this.pointRadius ?? 3;
		}
		get pointShape() {
			return 'circle';
		}

		// Derived: the full Q-Q computation for this series' live column data.
		// { theoretical, sample, line:{slope,intercept}, band:{lo,hi}, n, dropped }
		qq = $derived.by(() => {
			const values = this.column?.getData?.() ?? [];
			if (this.column?.type === 'time' || values.length === 0) {
				return qqPoints([], {});
			}
			return qqPoints(values, {
				distribution: this.parentPlot.distribution,
				confidence: this.parentPlot.confidence
			});
		});

		get displayLabel() {
			return seriesDisplayLabel(this);
		}

		getLegendItem() {
			return {
				label: this.displayLabel,
				// Coloured by a column, a neutral grey: the colour bar is the key (plan 3.8).
				elements: [
					{
						type: 'points',
						color: this.colourActive && !this.colourRefusal ? COLOUR_BY_SWATCH : this.colour,
						shape: 'circle',
						size: 4
					}
				]
			};
		}

		toJSON() {
			return {
				column: this.column,
				label: this.label,
				colour: this.#explicitColour,
				pointRadius: this.pointRadius,
				opacity: this.opacity,
				// Only while Colour by / Size by is on, so a plain series saves exactly as before.
				...this.encodingsJSON()
			};
		}

		static fromJSON(json, parent) {
			return new QQPlotDataclass(parent, json);
		}
	}

	export class QQPlotclass {
		// The overlay host contract (components/plotbits/overlayHost.js): reference lines (a
		// vertical line at a theoretical quantile such as +/-1.96, a horizontal line at a sample
		// value such as a clinical cut-off) and shaded bands over either. Both axes widen to fit
		// them. The plot's own reference line and confidence envelope are unchanged.
		static overlayCapabilities = Object.freeze({
			line: Object.freeze(['vertical', 'horizontal']),
			band: Object.freeze(['vertical', 'horizontal']),
			legend: true,
			xTime: false,
			domain: Object.freeze(['x', 'y'])
		});
		// The colour-by host contract (components/plotbits/encodingHost.js): the sample points
		// (no data line; the reference line and envelope keep the series colour).
		static encodingCapabilities = { colour: true, size: true, lines: false };

		static descriptors = {
			padding: { group: 'Padding' },
			xlimsIN: { group: 'X-axis', _children: { 0: { label: 'X min' }, 1: { label: 'X max' } } },
			ylimsIN: { group: 'Y-axis', _children: { 0: { label: 'Y min' }, 1: { label: 'Y max' } } }
		};

		parentBox = $state();
		// Draw at the VIEW's size when one is given (a workflow node), else the figure's own.
		// See plots/viewBox.js for the whole story and why type scales with it.
		renderBox = $state(null);
		viewWidth = $derived(this.renderBox?.w ?? this.parentBox.width);
		viewHeight = $derived(this.renderBox?.h ?? this.parentBox.height);
		fontScale = $derived(viewFontScale(this.renderBox, this.parentBox));
		viewStyle = $derived(viewStyleFor(this.parentBox?.style, this.fontScale));
		data = $state(/** @type {QQPlotDataclass[]} */ ([]));
		legend = $state();

		// Stored padding belongs to the FIGURE. A view that draws the type smaller needs
		// proportionally less room for it, so `padding` reads back SCALED while a renderBox is
		// set; the raw value is what gets saved. See plots/viewBox.js.
		#padding = $state({ top: 20, right: 20, bottom: 45, left: 60 });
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
		// Width before an outside legend takes its share; see legendAuto.svelte.js.
		basePlotWidth = $derived(this.viewWidth - this.padding.left - this.padding.right);
		basePlotHeight = $derived(this.plotheight);
		// The room on the right is the wider of an outside legend and a colour bar beside the
		// plot: they stack (colourBySeries.svelte.js).
		plotwidth = $derived(
			this.basePlotWidth - Math.max(this.legendLayout.reserveW, this.encodingKeys.reserveW)
		);

		legendLayout = new LegendAutoLayout(this, {
			obstacles: (w, h) => this.legendObstacles(w, h),
			outside: withEncodingKeysOutside(
				rightOfPlot(() => ({ baseWidth: this.basePlotWidth })),
				() => this.encodingKeys
			),
			area: () => this.encodingKeys.legendArea()
		});

		// ---- Colour by / Size by: the keys (plan 3.7, 3.8; colourBySeries.svelte.js) ----
		encodingKeys = new EncodingKeyLayout(this);
		get colourScale() {
			return this.encodingKeys.scale;
		}
		set colourScale(v) {
			this.encodingKeys.scale = v;
		}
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

		// What a legend must not cover, in px over a w x h plot area: the sample points, the
		// confidence band and the reference line, as far as each is shown.
		legendObstacles(w, h) {
			const xs = scaleLinear().domain([this.xlims[0], this.xlims[1]]).range([0, w]);
			const ys = scaleLinear().domain([this.ylims[0], this.ylims[1]]).range([h, 0]);
			const out = [];
			for (const d of this.data) {
				const q = d.qq;
				if (!(q.n >= 3)) continue;
				out.push({
					px: q.theoretical.map(xs),
					py: q.sample.map(ys),
					radius: (d.sizeActive ? d.sizeMaxRadius : d.pointRadius) ?? 3
				});
				const fitted = Number.isFinite(q.line.slope);
				if (fitted && this.showBand) {
					const rects = [];
					for (let i = 0; i + 1 < q.theoretical.length; i++) {
						rects.push([
							xs(q.theoretical[i]),
							ys(Math.max(q.band.hi[i], q.band.hi[i + 1])),
							xs(q.theoretical[i + 1]),
							ys(Math.min(q.band.lo[i], q.band.lo[i + 1]))
						]);
					}
					out.push({ rects });
				}
				if (fitted && this.showLine) {
					const [x0, x1] = this.xlims;
					out.push({
						px: [xs(x0), xs(x1)],
						py: [
							ys(q.line.intercept + q.line.slope * x0),
							ys(q.line.intercept + q.line.slope * x1)
						],
						line: true
					});
				}
			}
			// An inside colour bar is an obstacle too, so an 'auto' legend never lands on it.
			const bar = this.encodingKeys.obstacle(w, h);
			if (bar) out.push(bar);
			return out;
		}

		// v1: 'normal' only; persisted for forward compatibility (no UI until a second
		// distribution exists).
		distribution = $state('normal');
		showLine = $state(true); // quartile reference line (R qqline)
		showBand = $state(true); // pointwise confidence envelope
		confidence = $state(0.95);
		// Per-series n / dropped / r line on the Data tab. Descriptive stats only —
		// deliberately no p-value here: the NormalityTest node owns W/p.
		showStats = $state(true);

		xlimsIN = $state(/** @type {(number|null)[]} */ ([null, null]));
		ylimsIN = $state(/** @type {(number|null)[]} */ ([null, null]));

		xAxis = $state();
		yAxis = $state();

		// Auto limits: theoretical quantiles on x; sample values (plus the band when shown)
		// on y, padded 5% so end points don't sit on the frame.
		xlims = $derived.by(() => {
			let min = Infinity;
			let max = -Infinity;
			this.data.forEach((d) => {
				const t = d.qq.theoretical;
				if (t.length > 0) {
					if (t[0] < min) min = t[0];
					if (t[t.length - 1] > max) max = t[t.length - 1];
				}
			});
			// Overlays (reference lines / bands) widen the automatic range so a mark is never
			// silently off-screen; the user's limits below still win.
			const ext = overlayExtentOf(this.overlays, 'x');
			if (ext) {
				min = Math.min(min, ext[0]);
				max = Math.max(max, ext[1]);
			}
			if (min === Infinity || max === -Infinity) return [-1, 1];
			const pad = (max - min || 1) * 0.05;
			return [
				this.xlimsIN[0] != null ? this.xlimsIN[0] : min - pad,
				this.xlimsIN[1] != null ? this.xlimsIN[1] : max + pad
			];
		});

		ylims = $derived.by(() => {
			let min = Infinity;
			let max = -Infinity;
			this.data.forEach((d) => {
				const q = d.qq;
				for (const v of q.sample) {
					if (v < min) min = v;
					if (v > max) max = v;
				}
				if (this.showBand) {
					for (const v of q.band.lo) if (Number.isFinite(v) && v < min) min = v;
					for (const v of q.band.hi) if (Number.isFinite(v) && v > max) max = v;
				}
			});
			const ext = overlayExtentOf(this.overlays, 'y');
			if (ext) {
				min = Math.min(min, ext[0]);
				max = Math.max(max, ext[1]);
			}
			if (min === Infinity || max === -Infinity) return [0, 1];
			const pad = (max - min || 1) * 0.05;
			return [
				this.ylimsIN[0] != null ? this.ylimsIN[0] : min - pad,
				this.ylimsIN[1] != null ? this.ylimsIN[1] : max + pad
			];
		});

		getLegendItems = $derived.by(() => {
			const items = [];
			this.data.forEach((d) => {
				const item = d.getLegendItem();
				if (item) items.push(item);
			});
			// Then every enabled overlay that carries a label.
			items.push(...overlayLegendItems(this.overlays));
			return items;
		});

		// ---- overlay host (components/plotbits/overlayHost.js) ----------------------------
		// Reference lines and shaded bands, in draw order.
		overlays = $state([]);
		// The plot's own axes: theoretical quantiles on x, sample quantiles on y.
		overlayXScale = $derived(
			scaleLinear().domain([this.xlims[0], this.xlims[1]]).range([0, this.plotwidth])
		);
		overlayYScale = $derived(
			scaleLinear().domain([this.ylims[0], this.ylims[1]]).range([this.plotheight, 0])
		);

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

		/** The draw context every overlay's geometry() takes (the visible quantile range). */
		overlayContext() {
			return {
				xDomainMin: this.xlims[0],
				xDomainMax: this.xlims[1],
				xAnchorMin: this.xlims[0],
				xIsTime: false
			};
		}

		/** A band's default fill never reads it (no ribbon here); kept for the contract. */
		overlaySeriesColour() {
			return this.data[0]?.colour ?? null;
		}

		/** The remedy an Overlays-tab block offers when its mark is outside the visible range. */
		overlayRangeHint(axis) {
			const lims = axis === 'x' ? this.xlimsIN : this.ylimsIN;
			return lims[0] != null || lims[1] != null
				? `The ${axis} axis has fixed limits; reset them in Properties to fit it.`
				: null;
		}

		// CSV export: one row per (series × order statistic) with the quantile pair,
		// the reference-line value at that theoretical quantile, and the envelope.
		// Colour by adds a `colour` column: the value each point is coloured by (plan 3.9), e.g.
		// its row's hour of day, blank where it has none or the series is not coloured. Size by
		// adds a `size` column the same way.
		getDownloadData() {
			const coloured = this.data.some((d) => d.colourActive);
			const sized = this.data.some((d) => d.sizeActive);
			const headers = ['series', 'theoretical', 'sample', 'line', 'band_lo', 'band_hi'];
			if (coloured) headers.push('colour');
			if (sized) headers.push('size');
			const rows = [];
			this.data.forEach((d) => {
				const q = d.qq;
				const cv = d.colourActive ? d.colourMarkValues : null;
				const sv = d.sizeActive ? d.sizeMarkValues : null;
				for (let i = 0; i < q.theoretical.length; i++) {
					const row = [
						d.displayLabel,
						q.theoretical[i],
						q.sample[i],
						q.line.intercept + q.line.slope * q.theoretical[i],
						q.band.lo[i],
						q.band.hi[i]
					];
					if (coloured) row.push(cv ? encodedCsvCell(cv[i]) : '');
					if (sized) row.push(sv && Number.isFinite(sv[i]) ? sv[i] : '');
					rows.push(row);
				}
			});
			return { headers, rows };
		}

		constructor(parent, dataIN) {
			this.parentBox = parent;
			this.legend = new LegendClass(dataIN?.legend);
			this.xAxis = AxisClass.withDefaults(dataIN?.xAxis, {
				gridlines: false,
				label: 'Theoretical quantiles'
			});
			this.yAxis = AxisClass.withDefaults(dataIN?.yAxis, { label: 'Sample quantiles' });
			if (dataIN?.data) {
				dataIN.data.forEach((/** @type {any} */ d) => this.addData(d));
			}
		}

		addData(dataIN) {
			this.data.push(new QQPlotDataclass(this, dataIN));
			ensureUniqueEncodingIds(this);
		}

		removeData(idx) {
			this.data.splice(idx, 1);
		}

		getAutoScaleValues() {
			/** @type {Record<string, number|null>} */
			const axisWidths = { left: null, right: null, top: null, bottom: null };
			const root = document.getElementById('plot' + this.parentBox.id);
			if (!root) return axisWidths;

			// getBoundingClientRect() is in SCREEN pixels, magnified by the canvas
			// zoom (the plot renders inside a CSS scale() transform). Padding is in
			// SVG user units, so divide the measured deltas back out by the effective
			// scale — otherwise padding grows with zoom and jumps when re-measured at
			// a different zoom (e.g. when the control panel opens). See Scatterplot.
			const userWidth = Number(root.getAttribute('width')) || this.viewWidth;
			// An SVG that is not laid out (display: none, a zero-size host) has no rects to
			// measure: every delta below would be 0 / 0, and NaN padding blanks the whole plot.
			const renderedWidth = root.getBoundingClientRect().width;
			if (!(renderedWidth > 0)) return axisWidths;
			const scale = userWidth > 0 ? renderedWidth / userWidth : 1;

			const allLeftAxes = root.getElementsByClassName('axis-left');
			if (allLeftAxes && allLeftAxes.length > 0) {
				const whole = allLeftAxes[0].getBoundingClientRect().left;
				const domain = allLeftAxes[0].getElementsByClassName('domain')[0];
				if (domain) {
					const line = domain.getBoundingClientRect().left;
					axisWidths.left = Math.round((line - whole) / scale + 6);
				}
			}

			const allBottomAxes = root.getElementsByClassName('axis-bottom');
			if (allBottomAxes && allBottomAxes.length > 0) {
				const whole = allBottomAxes[0].getBoundingClientRect().bottom;
				const domain = allBottomAxes[0].getElementsByClassName('domain')[0];
				if (domain) {
					const line = domain.getBoundingClientRect().bottom;
					axisWidths.bottom = Math.round((whole - line) / scale + 12);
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
			applyAutoPadding(this, side, this.getAutoScaleValues());
		}

		toJSON() {
			return {
				distribution: this.distribution,
				showLine: this.showLine,
				showBand: this.showBand,
				confidence: this.confidence,
				showStats: this.showStats,
				xlimsIN: this.xlimsIN,
				ylimsIN: this.ylimsIN,
				padding: this.#padding,
				...(this.paddingAuto ? { paddingAuto: { ...this.paddingAuto } } : {}),
				xAxis: this.xAxis.toJSON(),
				yAxis: this.yAxis.toJSON(),
				data: this.data.map((d) => d.toJSON()),
				legend: this.legend.toJSON(),
				overlays: overlaysToJSON(this.overlays),
				// The colour bar's settings, while any series is coloured by a column.
				...this.encodingKeys.toJSON()
			};
		}

		static fromJSON(parent, json) {
			const chart = new QQPlotclass(parent, null);
			if (!json) return chart;
			// `?? default`: a tool-written inner (Quick-Plot) carries only `data`, and a bare
			// `=` would put `undefined` over the class default, throwing at render (see
			// plotFromJSONRobustness.test.js which drives every registered plot).
			chart.distribution = json.distribution ?? chart.distribution;
			chart.showLine = json.showLine ?? chart.showLine;
			chart.showBand = json.showBand ?? chart.showBand;
			chart.confidence = json.confidence ?? chart.confidence;
			chart.showStats = json.showStats ?? chart.showStats;
			chart.padding = json.padding ?? chart.padding;
			chart.paddingAuto = json.paddingAuto ?? null;
			chart.xlimsIN = json.xlimsIN ?? chart.xlimsIN;
			chart.ylimsIN = json.ylimsIN ?? chart.ylimsIN;
			if (json.xAxis) chart.xAxis = AxisClass.fromJSON(json.xAxis);
			if (json.yAxis) chart.yAxis = AxisClass.fromJSON(json.yAxis);
			chart.legend = LegendClass.fromJSON(json.legend);
			// `show` defaults on: a bar absent from the file (not coloured when saved) comes back.
			chart.colourScale = json.colourScale ?? null;
			chart.sizeScale = json.sizeScale ?? null;
			if (json.data) {
				chart.data = json.data.map((/** @type {any} */ d) => QQPlotDataclass.fromJSON(d, chart));
				ensureUniqueEncodingIds(chart);
			} else if (json.dataIn) {
				// Creation-time hint: wire raw column refs via the live addData path so
				// undo/redo of a brand-new plot replays its data wiring (see addPlot op).
				chart.addData(json.dataIn);
			}
			// After the series, as on every host. A session saved before the Q-Q plot had
			// overlays carries none.
			overlaysFromJSON(chart, json);
			return chart;
		}
	}

	export const definition = {
		displayName: QQPlot_displayName,
		defaultDataInputs: QQPlot_defaultDataInputs,
		controlHeaders: QQPlot_controlHeaders,
		plotClass: QQPlotclass
	};

	// Envelope polygon path: hi curve left→right, lo curve right→left, closed.
	function bandPath(qq, xScale, yScale, xoff, yoff) {
		const { theoretical, band } = qq;
		if (theoretical.length < 2) return '';
		let d = '';
		for (let i = 0; i < theoretical.length; i++) {
			d +=
				(i === 0 ? 'M' : 'L') + (xScale(theoretical[i]) + xoff) + ',' + (yScale(band.hi[i]) + yoff);
		}
		for (let i = theoretical.length - 1; i >= 0; i--) {
			d += 'L' + (xScale(theoretical[i]) + xoff) + ',' + (yScale(band.lo[i]) + yoff);
		}
		return d + 'Z';
	}
</script>

<script>
	// @ts-nocheck
	import NumberWithUnits, { numberOrNull } from '$lib/components/inputs/NumberWithUnits.svelte';
	import SeriesBlockHeader from '$lib/components/plotbits/SeriesBlockHeader.svelte';
	import DataAddHeader from '$lib/components/plotbits/DataAddHeader.svelte';
	import Icon from '$lib/icons/Icon.svelte';
	import { appState } from '$lib/core/core.svelte';
	import { untrack, tick } from 'svelte';
	import { flip } from 'svelte/animate';
	import { slide } from 'svelte/transition';
	import Legend, { LegendClass } from '$lib/components/plotbits/Legend.svelte';
	import { usePlotMetricOutputs, ownsPlotMetrics } from '$lib/plots/plotMetricOutputs.svelte.js';
	import OverlayLayers from '$lib/components/plotbits/OverlayLayers.svelte';
	import OverlaysTab from '$lib/components/plotbits/OverlaysTab.svelte';
	import Encoding from '$lib/components/plotbits/Encoding.svelte';
	import ColourScale from '$lib/components/plotbits/ColourScale.svelte';
	import SizeKey from '$lib/components/plotbits/SizeKey.svelte';

	let { theData, which } = $props();
	// Prefix for the ids that tie each series row's label to its column picker.
	const labelUid = $props.id();

	// The sample points of one series as marker paths (plotbits/markerPaths.js): one path in
	// the series colour, or one per colour bucket (and size layer) when the series is coloured
	// (or sized) by a column. Mark k is the k-th sorted sample; its colour and size are its own
	// row's (colourBySeries markRows).
	function samplePaths(datum, xScale, yScale, xoff, yoff) {
		const q = datum.qq;
		const n = q.theoretical.length;
		const px = new Float64Array(n);
		const py = new Float64Array(n);
		for (let i = 0; i < n; i++) {
			px[i] = xScale(q.theoretical[i]) + xoff;
			py[i] = yScale(q.sample[i]) + yoff;
		}
		return markerPaths(px, py, {
			shape: 'circle',
			radius: datum.pointRadius,
			colour: datum.colour,
			colourBy: datum.colourRender,
			sizeBy: datum.sizeRender
		});
	}

	// Keep the plot's metric output columns (qq_r / qq_n ports) reconciled +
	// written from the per-series qq deriveds this component already renders.
	// For which === 'plot', theData is the wrapper Plot (as in Periodogram).
	usePlotMetricOutputs(
		() => theData,
		() => ownsPlotMetrics(which)
	);

	// After the first draw has landed, not from the SVG as it was at mount (see
	// autoPadWhenDrawn, plots/viewBox.js), and again whenever what the axes print changes:
	// a spectrum that arrives after the first draw, an upstream edit, a new title. Measured
	// only at mount, a wide tick label that came later ("2,000") pushed the y title out of
	// the figure whenever the control panel was not open (and in every headless render).
	$effect(() => {
		if (which != 'plot') return;
		theData.plot.yAxis.label;
		theData.plot.xAxis.label;
		theData.plot.ylims;
		theData.plot.xlims;
		return untrack(() => autoPadWhenDrawn(theData.plot));
	});

	$effect(() => {
		if (which === 'controls') {
			theData.yAxis.label;
			theData.xAxis.label;
			theData.ylims;
			theData.xlims;
			theData.autoScalePadding('all');
		}
	});
</script>

{#snippet controls(theData)}
	{#if appState.currentControlTab === 'properties'}
		<div class="control-component">
			<div class="control-component-title">Q-Q plot</div>
			<ControlInput label="Width"
				><NumberWithUnits bind:value={theData.parentBox.width} /></ControlInput
			>
			<ControlInput label="Height"
				><NumberWithUnits bind:value={theData.parentBox.height} /></ControlInput
			>
			<label class="control-input-checkbox" style="margin-top: var(--space-2);">
				<input type="checkbox" bind:checked={theData.showLine} />
				<span
					class="ci-label"
					title="Reference line through the first and third quartiles (robust to tail departures)"
				>
					Show reference line
				</span>
			</label>
			<label class="control-input-checkbox" style="margin-top: var(--space-2);">
				<input type="checkbox" bind:checked={theData.showBand} />
				<span
					class="ci-label"
					title="Pointwise envelope: each quantile's plausible range under normality. About {Math.round(
						(1 - theData.confidence) * 100
					)}% of points stray outside it even for perfectly normal data."
				>
					Show confidence envelope
				</span>
			</label>
			{#if theData.showBand}
				<ControlInput label="Confidence level">
					<NumberWithUnits bind:value={theData.confidence} min="0.5" max="0.999" step="0.01" />
				</ControlInput>
			{/if}
			<label class="control-input-checkbox" style="margin-top: var(--space-2);">
				<input type="checkbox" bind:checked={theData.showStats} />
				<span
					class="ci-label"
					title="Per-series values used (n), dropped-value count, and the probability-plot correlation r: how tightly the points follow a straight line (1 = the sample's shape matches the normal exactly). Descriptive only; for a formal normality test use the Normality Test node."
				>
					Show series statistics
				</span>
			</label>
		</div>

		<div class="div-line"></div>

		<Legend
			legendData={theData.legend}
			figureStyle={theData.parentBox?.style}
			canPlaceOutside={theData.legendLayout.canPlaceOutside}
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
					<NumberWithUnits bind:value={theData.figurePadding.top} />
				</ControlInput>
				<ControlInput label="Bottom">
					<NumberWithUnits bind:value={theData.figurePadding.bottom} />
				</ControlInput>
				<ControlInput label="Left">
					<NumberWithUnits bind:value={theData.figurePadding.left} />
				</ControlInput>
				<ControlInput label="Right">
					<NumberWithUnits bind:value={theData.figurePadding.right} />
				</ControlInput>
			</div>
		</div>

		<div class="div-line"></div>

		<Axis axisData={theData.yAxis} which="controls" title="Y-axis">
			<div class="control-input-horizontal">
				<ControlInput label="Y min">
					<NumberWithUnits
						nullable
						value={theData.ylimsIN[0] ?? theData.ylims[0]}
						onInput={(/** @type {string} */ v) => (theData.ylimsIN[0] = numberOrNull(v))}
					/>
				</ControlInput>
				<ControlInput label="Y max">
					<NumberWithUnits
						nullable
						value={theData.ylimsIN[1] ?? theData.ylims[1]}
						onInput={(/** @type {string} */ v) => (theData.ylimsIN[1] = numberOrNull(v))}
					/>
				</ControlInput>
				{#if theData.ylimsIN[0] != null || theData.ylimsIN[1] != null}
					<div class="control-component-input-icons">
						<button
							class="icon"
							onclick={() => (theData.ylimsIN = [null, null])}
							title="Revert to automatic range"
						>
							<Icon name="reset" width={14} height={14} className="control-component-input-icon" />
						</button>
					</div>
				{/if}
			</div>
		</Axis>

		<div class="div-line"></div>

		<Axis axisData={theData.xAxis} which="controls" title="X-axis">
			<div class="control-input-horizontal">
				<ControlInput label="X min">
					<NumberWithUnits
						nullable
						value={theData.xlimsIN[0] ?? theData.xlims[0]}
						onInput={(/** @type {string} */ v) => (theData.xlimsIN[0] = numberOrNull(v))}
					/>
				</ControlInput>
				<ControlInput label="X max">
					<NumberWithUnits
						nullable
						value={theData.xlimsIN[1] ?? theData.xlims[1]}
						onInput={(/** @type {string} */ v) => (theData.xlimsIN[1] = numberOrNull(v))}
					/>
				</ControlInput>
				{#if theData.xlimsIN[0] != null || theData.xlimsIN[1] != null}
					<div class="control-component-input-icons">
						<button
							class="icon"
							onclick={() => (theData.xlimsIN = [null, null])}
							title="Revert to automatic range"
						>
							<Icon name="reset" width={14} height={14} className="control-component-input-icon" />
						</button>
					</div>
				{/if}
			</div>
		</Axis>
	{:else if appState.currentControlTab === 'overlays'}
		<OverlaysTab inner={theData} />
	{:else if appState.currentControlTab === 'data'}
		<div id="dataSettings">
			<DataAddHeader
				count={theData.data.length}
				onadd={async () => {
					theData.addData({});
					await tick();
					dataSettingsScrollTo('bottom');
				}}
			/>

			<p class="qq-hint">
				Wire any numeric column, e.g. a fit node's resid_ output to check whether its residuals are
				normal.
			</p>

			{#each theData.data as datum, i (datum.column.id)}
				<div
					class="dataBlock"
					animate:flip={{ duration: 500 }}
					in:slide={{ duration: 500, axis: 'y' }}
					out:slide={{ duration: 500, axis: 'y' }}
				>
					<SeriesBlockHeader inner={theData} {datum} index={i} />

					<div class="data-wrapper">
						<div class="y-select">
							<ControlInput label="Column" associate={false} id="{labelUid}-col-{datum.column.id}"
							></ControlInput>
							<Column
								labelledby="{labelUid}-col-{datum.column.id}"
								col={datum.column}
								canChange={true}
							/>
						</div>

						{#if datum.column?.type === 'time'}
							<div class="data-warning">
								<p>⚠ A Q-Q plot of a time column is meaningless. Pick a numeric column.</p>
							</div>
						{:else if datum.column?.refId >= 0 && datum.qq.n > 0 && datum.qq.n < 3}
							<div class="data-warning">
								<p>⚠ At least 3 valid values are needed ({datum.qq.n} present).</p>
							</div>
						{/if}

						{#if theData.showStats && datum.qq.n >= 3}
							<!-- Consolidated stats line (subsumes the dropped-count warning below).
							     r is descriptive — no p-value here; the NormalityTest node owns W/p. -->
							<p
								class="qq-stats"
								title="n: values used. dropped: missing / non-numeric values excluded. r: probability-plot correlation: how tightly the points follow a straight line (1 = shape matches the normal exactly). Descriptive only; use the Normality Test node for a formal test."
							>
								n = {datum.qq.n}{datum.qq.dropped > 0 ? `, dropped ${datum.qq.dropped}` : ''}, r = {datum
									.qq.r == null
									? 'n/a'
									: datum.qq.r.toFixed(3)}
							</p>
						{:else if datum.qq.dropped > 0}
							<div class="data-warning">
								<p>
									⚠ {datum.qq.dropped} missing / non-numeric value{datum.qq.dropped === 1
										? ''
										: 's'} dropped
								</p>
							</div>
						{/if}

						<div class="control-input-horizontal">
							<ControlInput label="Colour" associate={false}>
								<ColourPicker bind:value={datum.colour} />
							</ControlInput>
							<ControlInput label="Point size">
								<NumberWithUnits bind:value={datum.pointRadius} min="0.5" step="0.5" />
							</ControlInput>
							<ControlInput label="Opacity">
								<NumberWithUnits bind:value={datum.opacity} min="0" max="1" step="0.05" />
							</ControlInput>
						</div>
						<Encoding {datum} />
					</div>
					<div class="div-line"></div>
				</div>
			{/each}
		</div>
	{/if}
{/snippet}

{#snippet plot(theData)}
	{@const xScale = theData.plot.overlayXScale}
	{@const yScale = theData.plot.overlayYScale}
	{@const hasData = theData.plot.data.some((d) => d.qq.n >= 3)}
	<svg
		id={'plot' + theData.plot.parentBox.id}
		width={theData.plot.viewWidth}
		height={theData.plot.viewHeight}
		viewBox="0 0 {theData.plot.viewWidth} {theData.plot.viewHeight}"
		style="background: var(--surface-card); position: absolute;"
	>
		{#if !hasData}
			<text
				x={theData.plot.viewWidth / 2}
				y={theData.plot.viewHeight / 2}
				text-anchor="middle"
				fill="var(--color-text-muted)"
				font-size="12"
			>
				Wire a numeric column (3+ values) to see its normal Q-Q plot.
			</text>
		{:else}
			<clipPath id={'qqclip' + theData.plot.parentBox.id}>
				<rect
					x={theData.plot.padding.left}
					y={theData.plot.padding.top}
					width={theData.plot.plotwidth}
					height={theData.plot.plotheight}
				/>
			</clipPath>
			<Axis
				figureStyle={theData.plot.viewStyle}
				height={theData.plot.plotheight}
				width={theData.plot.plotwidth}
				scale={yScale}
				position="left"
				plotPadding={theData.plot.padding}
				axisData={theData.plot.yAxis}
				which="plot"
			/>
			<Axis
				figureStyle={theData.plot.viewStyle}
				height={theData.plot.plotheight}
				width={theData.plot.plotwidth}
				scale={xScale}
				position="bottom"
				plotPadding={theData.plot.padding}
				axisData={theData.plot.xAxis}
				which="plot"
			/>

			<!-- Shaded bands beneath the envelopes, reference lines and points. -->
			<OverlayLayers inner={theData.plot} layer="bands" />

			<g clip-path="url(#{'qqclip' + theData.plot.parentBox.id})">
				{#each theData.plot.data as datum, di (di)}
					{@const q = datum.qq}
					{#if q.n >= 3}
						{#if theData.plot.showBand && Number.isFinite(q.line.slope)}
							<path
								d={bandPath(q, xScale, yScale, theData.plot.padding.left, theData.plot.padding.top)}
								fill={datum.colour}
								fill-opacity="0.12"
								stroke="none"
							/>
						{/if}
						{#if theData.plot.showLine && Number.isFinite(q.line.slope)}
							<line
								x1={xScale(theData.plot.xlims[0]) + theData.plot.padding.left}
								y1={yScale(q.line.intercept + q.line.slope * theData.plot.xlims[0]) +
									theData.plot.padding.top}
								x2={xScale(theData.plot.xlims[1]) + theData.plot.padding.left}
								y2={yScale(q.line.intercept + q.line.slope * theData.plot.xlims[1]) +
									theData.plot.padding.top}
								stroke={datum.colour}
								stroke-width="1.5"
								stroke-dasharray="5 3"
							/>
						{/if}
						{#each samplePaths(datum, xScale, yScale, theData.plot.padding.left, theData.plot.padding.top) as p (p.key)}
							<path
								class="qq-points"
								d={p.d}
								fill={p.fill}
								fill-opacity={datum.opacity}
								stroke="none"
								data-colour-bucket={datum.colourRender ? p.key : undefined}
								data-size-layer={datum.sizeRender ? p.layer : undefined}
							/>
						{/each}
					{/if}
				{/each}
			</g>

			<!-- Overlay reference lines above the series, beneath the legend. -->
			<OverlayLayers inner={theData.plot} layer="lines" />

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
			<!-- Colour by / Size by: the keys, stacked clear of the legend (encodingHost.placeKey). -->
			{#if theData.plot.encodingKeys.drawProps}
				<ColourScale {...theData.plot.encodingKeys.drawProps} which="plot" />
			{/if}
			{#if theData.plot.encodingKeys.sizeDrawProps}
				<SizeKey {...theData.plot.encodingKeys.sizeDrawProps} which="plot" />
			{/if}
		{/if}
	</svg>
{/snippet}

{#if which === 'plot'}
	{@render plot(theData)}
{:else if which === 'controls'}
	{@render controls(theData)}
{/if}

<style>
	.control-component-title {
		font-weight: 600;
		font-size: var(--font-sm);
		margin-bottom: var(--space-2);
	}
	.qq-hint {
		font-size: 0.85em;
		color: var(--color-text-muted);
		margin: 0.2rem 0 0.4rem;
	}
	.qq-stats {
		font-size: 0.85em;
		color: var(--color-text-muted);
		font-variant-numeric: tabular-nums;
		margin: 0.4rem 0 0;
	}
	.data-warning {
		margin-top: 0.4rem;
		padding: 0.45rem 0.6rem;
		border-radius: 0.375rem;
		background: color-mix(in srgb, #f5c76a 18%, white);
		border: 1px solid color-mix(in srgb, #d89c1b 35%, white);
	}
	.data-warning p {
		margin: 0.15rem 0;
		font-size: 0.92em;
	}
</style>
