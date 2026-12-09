<script module>
	import { tooltip } from '$lib/utils/tooltip.js';
	import { defaultAxisLabel } from '$lib/plots/axisLabels.js';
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
	import AxisLabelInput from '$lib/components/plotbits/AxisLabelInput.svelte';
	import { commitAxisEdit } from '$lib/plots/axisEdits.js';
	import { scaleLinear } from 'd3-scale';
	import { LegendAutoLayout, rightOfPlot } from '$lib/components/plotbits/legendAuto.svelte.js';
	import { clearEnds, niceDomain } from '$lib/plots/axisDomain.js';
	import { orderCategories, orderGroupStats } from '$lib/plots/categoryOrder.js';
	import Points, { PointsClass } from '$lib/components/plotbits/Points.svelte';
	import Line, { LineClass } from '$lib/components/plotbits/Line.svelte';
	import { meanSemByGroup } from '$lib/utils/meanSem.js';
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
	import { isCyclicMode, isCategoryMode } from '$lib/components/plotbits/encodings.js';

	export const MeanSEM_defaultDataInputs = ['x', 'y'];
	export const MeanSEM_controlHeaders = ['Properties', 'Data', 'Overlays'];

	class MeanSEMDataClass extends EncodedSeries {
		static descriptors = {
			// Colour by (plotbits/colourBySeries.svelte.js): how the colour column is read and
			// drawn. The column itself is wiring (`colourBy`, a Column), like x and y.
			colourEncoding: { descend: true, label: 'Colour by' },
			// Size by: how the size column is read and drawn (plan 3.7).
			sizeEncoding: { descend: true, label: 'Size by' }
		};

		parentPlot = $state();
		x = $state();
		y = $state();
		label = $state('Mean ± SEM');
		points = $state();
		line = $state();
		// The error bars' colour: a user's pick, else (null) the series' own point colour, read at
		// draw time. It used to be copied from the points in the constructor, before the series
		// was wired or placed in its plot, so every series' bars took palette slot 0.
		#explicitErrorColour = $state(null);
		get errorColour() {
			return this.#explicitErrorColour ?? this.points?.colour ?? '#000000';
		}
		set errorColour(v) {
			this.#explicitErrorColour = typeof v === 'string' && v !== '' ? v : null;
		}
		errorWidth = $state(1.5);
		errorCapWidth = $state(6);
		showError = $state(true);

		constructor(parent, dataIN) {
			super();
			this.parentPlot = parent;

			if (dataIN?.x) {
				this.x = ColumnClass.fromJSON(dataIN.x);
			} else {
				this.x = new ColumnClass({ refId: -1 });
			}

			if (dataIN?.y) {
				this.y = ColumnClass.fromJSON(dataIN.y);
			} else {
				this.y = new ColumnClass({ refId: -1 });
			}

			// Blank by default; `displayLabel` falls back to the wired y column's name.
			this.label = dataIN?.label ?? '';

			this.points = new PointsClass(dataIN?.points, this);
			this.line = new LineClass(dataIN?.line, this);
			// Connecting line is off by default; the points + error bars carry the plot.
			if (dataIN?.line === undefined) this.line.draw = false;

			this.errorColour = dataIN?.errorColour ?? null;
			this.errorWidth = dataIN?.errorWidth ?? 1.5;
			this.errorCapWidth = dataIN?.errorCapWidth ?? 6;
			this.showError = dataIN?.showError ?? true;
			// Colour by / Size by: each restored only when it was on (both halves present).
			this.restoreEncodings(dataIN);
		}

		get displayLabel() {
			return seriesDisplayLabel(this);
		}

		// Per-group mean ± SEM for this series (ignores null/NaN pairs).
		stats = $derived.by(() => {
			const yData = this.y.getData() ?? [];
			const xRaw = this.x.getData() ?? [];
			// No category column → treat the whole series as one group named by label.
			const xData = xRaw.length > 0 ? xRaw : yData.map(() => this.displayLabel);
			// `rows`: the rows each mean used, so Colour by summarises exactly those (plan 3.12).
			// In the plot's group order (first appearance; plots/categoryOrder.js), so the
			// connecting line and Colour by follow the groups as drawn, not alphabetically.
			return orderGroupStats(meanSemByGroup(xData, yData, { rows: true }));
		});

		// ---- Encoding hooks (EncodedSeries: Colour by and Size by) ----
		// A mark is a GROUP mean, coloured by the group's summary of the colour column over the
		// rows its mean used: the mean, or the circular mean for Hour of day (decided 2026-10-20),
		// so a group spanning midnight is coloured by midnight, not noon.
		get markGroups() {
			return this.stats.map((st) => st.rows);
		}
		get markRowCount() {
			return (this.y.getData() ?? []).length;
		}
		// The connecting line runs through the means in group order.
		get colourLineXY() {
			return { x: this.stats.map((_, k) => k), y: this.stats.map((st) => st.mean) };
		}
		get markWords() {
			return ['group mean', 'group means'];
		}
		get colourSummaryNote() {
			if (!this.colourActive) return null;
			// Category (v1.1): a group mean takes its rows' category only when they share one.
			// A mean over rows of several categories belongs to none of them, so it keeps the
			// series colour rather than borrowing the most common one (which would label a
			// mixed mean as a single category without saying so).
			if (isCategoryMode(this.colourMode)) {
				const mixed = this.colourMixedCount;
				return mixed > 0
					? `Each group mean takes its rows’ category. ${mixed} ${mixed === 1 ? 'group mixes' : 'groups mix'} categories and ${mixed === 1 ? 'keeps' : 'keep'} the series colour.`
					: 'Each group mean takes its rows’ category; a group mixing categories keeps the series colour.';
			}
			return isCyclicMode(this.colourMode)
				? 'Each group mean is coloured by the circular mean of its rows’ hours of day.'
				: 'Each group mean is coloured by the mean of its rows’ colour values.';
		}
		// Size by: the arithmetic mean of the rows' size values (Hour of day is not offered).
		get sizeSummaryNote() {
			if (!this.sizeActive) return null;
			return 'Each group mean is sized by the mean of its rows’ size values.';
		}

		getLegendItem() {
			const elements = [];
			if (this.line.draw) {
				// A coloured line, like coloured points, has a neutral grey swatch, solid as drawn.
				elements.push({
					type: 'line',
					color: this.colourLineActive ? COLOUR_BY_SWATCH : this.line.colour,
					strokeWidth: this.line.strokeWidth,
					stroke: this.colourLineActive || this.line.stroke === 'solid' ? '' : this.line.stroke
				});
			}
			if (this.points.draw) {
				elements.push({
					type: 'points',
					color: this.colourActive && !this.colourRefusal ? COLOUR_BY_SWATCH : this.points.colour,
					shape: this.points.shape,
					size: this.points.radius
				});
			}
			if (elements.length === 0) return null;
			return { label: this.displayLabel, elements };
		}

		toJSON() {
			return {
				x: this.x,
				y: this.y,
				label: this.label,
				points: this.points.toJSON(),
				line: this.line.toJSON(),
				// null while the bars follow the points (a string is a pick).
				errorColour: this.#explicitErrorColour,
				errorWidth: this.errorWidth,
				errorCapWidth: this.errorCapWidth,
				showError: this.showError,
				// Only while Colour by / Size by is on, so a plain series saves exactly as before.
				...this.encodingsJSON()
			};
		}

		static fromJSON(json, parent) {
			return new MeanSEMDataClass(parent, {
				x: json.x,
				y: json.y,
				label: json.label,
				points: PointsClass.fromJSON(json.points),
				line: LineClass.fromJSON(json.line),
				errorColour: json.errorColour,
				errorWidth: json.errorWidth,
				errorCapWidth: json.errorCapWidth,
				showError: json.showError,
				colourBy: json.colourBy,
				colourEncoding: json.colourEncoding,
				sizeBy: json.sizeBy,
				sizeEncoding: json.sizeEncoding
			});
		}
	}

	export class MeanSEMclass {
		// The overlay host contract (components/plotbits/overlayHost.js): HORIZONTAL reference
		// lines (a baseline, a threshold) and horizontal bands (a normal range) only. The x axis
		// is categorical (group i sits at index i), so a vertical mark has no meaning here, and
		// only the value axis widens to fit an overlay.
		static overlayCapabilities = Object.freeze({
			line: Object.freeze(['horizontal']),
			band: Object.freeze(['horizontal']),
			legend: true,
			xTime: false,
			domain: Object.freeze(['y'])
		});
		// The colour-by host contract (components/plotbits/encodingHost.js): the mean markers,
		// and the connecting line when a series asks for it. Error bars keep their colour.
		static encodingCapabilities = { colour: true, size: true, lines: true };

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
		data = $state([]);
		legend = $state();

		// Stored padding belongs to the FIGURE. A view that draws the type smaller needs
		// proportionally less room for it, so `padding` reads back SCALED while a renderBox is
		// set; the raw value is what gets saved. See plots/viewBox.js.
		#padding = $state({ top: 15, right: 30, bottom: 30, left: 50 });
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

		// What a legend must not cover, in px over a w x h plot area: each mean marker, its
		// error bar and caps, and the connecting line.
		legendObstacles(w, h) {
			const xs = scaleLinear().domain([this.xlims[0], this.xlims[1]]).range([0, w]);
			const ys = scaleLinear().domain([this.ylims[0], this.ylims[1]]).range([h, 0]);
			const cats = this.uniqueXValues.map(String);
			const out = [];
			this.data.forEach((d, i) => {
				const dodge = this.dodgeFor(i);
				const pts = d.stats.map((st) => ({ cx: cats.indexOf(String(st.x)) + dodge, ...st }));
				const cap = Math.max(d.errorCapWidth ?? 0, 4) / 2;
				const rects = d.showError
					? pts
							.filter((p) => p.sem > 0)
							.map((p) => [xs(p.cx) - cap, ys(p.mean + p.sem), xs(p.cx) + cap, ys(p.mean - p.sem)])
					: [];
				out.push({
					px: pts.map((p) => xs(p.cx)),
					py: pts.map((p) => ys(p.mean)),
					line: !!d.line?.draw,
					radius: d.points?.draw ? ((d.sizeActive ? d.sizeMaxRadius : d.points.radius) ?? 4) : 0,
					rects
				});
			});
			// An inside colour bar is an obstacle too, so an 'auto' legend never lands on it.
			const bar = this.encodingKeys.obstacle(w, h);
			if (bar) out.push(bar);
			return out;
		}

		xlimsIN = $state([null, null]);
		ylimsIN = $state([null, null]);

		xAxis = $state();
		// The titles drawn while an axis label is empty: the wired column's name (plots/axisLabels.js).
		defaultXLabel = $derived(defaultAxisLabel(this.data.map((d) => d.x)));
		defaultYLabel = $derived(defaultAxisLabel(this.data.map((d) => d.y)));
		yAxis = $state();

		// Union of group keys across all series, in Boxplot's order (plots/categoryOrder.js).
		uniqueXValues = $derived.by(() => {
			// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local lookup built and consumed inside this $derived.by body; the returned value is a plain array, so nothing reads this collection reactively
			const all = new Set();
			this.data.forEach((d) => {
				d.stats.forEach((s) => all.add(s.x));
			});
			// First appearance for text groups, numeric order when every group is a number.
			return orderCategories(all);
		});

		ylims = $derived.by(() => {
			let ymin = Infinity;
			let ymax = -Infinity;
			this.data.forEach((d) => {
				d.stats.forEach((s) => {
					// A single-observation group has a NaN SEM (no error bar); its mean still counts.
					const err = d.showError && Number.isFinite(s.sem) ? s.sem : 0;
					const lo = s.mean - err;
					const hi = s.mean + err;
					if (lo < ymin) ymin = lo;
					if (hi > ymax) ymax = hi;
				});
			});
			// Overlays (reference lines / bands) widen the automatic range before the nice
			// rounding, so the axis still ends on a round number; the user's limits still win.
			const ext = overlayExtentOf(this.overlays, 'y');
			if (ext) {
				ymin = Math.min(ymin, ext[0]);
				ymax = Math.max(ymax, ext[1]);
			}
			if (ymin === Infinity || ymax === -Infinity) return [0, 10];

			// Round from the span (niceDomain), not each end to its own decade (20 .. 30 for 22.5 .. 23.3).
			const nice = niceDomain(ymin, ymax, this.yAxis?.nticks ?? 5);
			const yBot = this.ylimsIN[0] != null ? this.ylimsIN[0] : nice[0];
			const yTop = this.ylimsIN[1] != null ? this.ylimsIN[1] : nice[1];
			// An error-bar cap at the extreme must not be drawn on the axis line.
			return clearEnds([yBot, yTop], ymin, ymax, 4, this.plotheight, {
				autoLo: this.ylimsIN[0] == null,
				autoHi: this.ylimsIN[1] == null
			});
		});

		xlims = $derived.by(() => {
			const n = this.uniqueXValues.length;
			if (n === 0) return [0, 1];
			return [
				this.xlimsIN[0] != null ? this.xlimsIN[0] : -0.5,
				this.xlimsIN[1] != null ? this.xlimsIN[1] : n - 0.5
			];
		});

		constructor(parent, dataIN) {
			this.parentBox = parent;
			this.legend = new LegendClass(dataIN?.legend);
			this.xAxis = AxisClass.withDefaults(dataIN?.xAxis, { gridlines: false });
			this.yAxis = AxisClass.withDefaults(dataIN?.yAxis);
			if (dataIN) {
				this.addData(dataIN);
			}
		}

		// Horizontal dodge (category units) so overlapping series separate slightly.
		dodgeFor(seriesIndex) {
			const total = this.data.length;
			if (total <= 1) return 0;
			const spread = 0.5;
			return (seriesIndex - (total - 1) / 2) * (spread / total);
		}

		getAutoScaleValues() {
			let axisWidths = { left: null, right: null, top: null, bottom: null };
			const plotRoot = document.getElementById('plot' + this.parentBox.id);
			if (!plotRoot) return axisWidths;
			// An SVG that is not laid out (display: none, a zero-size host) has no rects to
			// measure: every delta below would be 0 / 0, and NaN padding blanks the whole plot.
			const renderedWidth = plotRoot.getBoundingClientRect().width;
			if (!(renderedWidth > 0)) return axisWidths;
			const scale =
				Number(plotRoot.getAttribute('width')) > 0
					? renderedWidth / Number(plotRoot.getAttribute('width'))
					: 1;

			const allLeftAxes = plotRoot.getElementsByClassName('axis-left');
			if (allLeftAxes && allLeftAxes.length > 0) {
				let leftMost = 0;
				let leftAxisWhole = allLeftAxes[0].getBoundingClientRect().left;
				for (let i = 1; i < allLeftAxes.length; i++) {
					if (allLeftAxes[i].getBoundingClientRect().left < leftAxisWhole) {
						leftMost = i;
						leftAxisWhole = allLeftAxes[i].getBoundingClientRect().left;
					}
				}
				const domain = allLeftAxes[leftMost].getElementsByClassName('domain')[0];
				if (domain) {
					const leftAxisLine = domain.getBoundingClientRect().left;
					axisWidths.left = Math.round((leftAxisLine - leftAxisWhole) / scale + 6);
				}
			}

			const allBottomAxes = plotRoot.getElementsByClassName('axis-bottom');
			if (allBottomAxes && allBottomAxes.length > 0) {
				let bottomMost = 0;
				let bottomAxisWhole = allBottomAxes[0].getBoundingClientRect().bottom;
				for (let i = 1; i < allBottomAxes.length; i++) {
					if (allBottomAxes[i].getBoundingClientRect().bottom > bottomAxisWhole) {
						bottomMost = i;
						bottomAxisWhole = allBottomAxes[i].getBoundingClientRect().bottom;
					}
				}
				const domain = allBottomAxes[bottomMost].getElementsByClassName('domain')[0];
				if (domain) {
					const bottomAxisLine = domain.getBoundingClientRect().bottom;
					axisWidths.bottom = Math.round((bottomAxisWhole - bottomAxisLine) / scale + 12);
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
			this.data.push(new MeanSEMDataClass(this, dataIN));
			ensureUniqueEncodingIds(this);
		}

		removeData(idx) {
			this.data.splice(idx, 1);
		}

		getLegendItems = $derived.by(() => {
			const items = [];
			this.data.forEach((datum) => {
				const item = datum.getLegendItem();
				if (item) items.push(item);
			});
			// Then every enabled overlay that carries a label.
			items.push(...overlayLegendItems(this.overlays));
			return items;
		});

		// ---- overlay host (components/plotbits/overlayHost.js) ----------------------------
		// Horizontal reference lines and shaded bands, in draw order.
		overlays = $state([]);
		// The plot's own axes: group index on x (group i at i), values on y.
		overlayXScale = $derived(
			scaleLinear().domain([this.xlims[0], this.xlims[1]]).range([0, this.plotwidth])
		);
		overlayYScale = $derived(
			scaleLinear().domain([this.ylims[0], this.ylims[1]]).range([this.plotheight, 0])
		);

		/** Add an overlay of `kind` ('line' | 'band'); it is always horizontal here. */
		addOverlay(kind, form) {
			const overlay = new OverlayClass(this, { kind, form });
			this.overlays.push(overlay);
			return overlay;
		}

		removeOverlay(id) {
			const idx = this.overlays.findIndex((o) => o.id === id);
			if (idx >= 0) this.overlays.splice(idx, 1);
		}

		/** The draw context every overlay's geometry() takes (the group index range). */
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
			return this.data[0]?.points?.colour ?? null;
		}

		/** The remedy an Overlays-tab block offers when its mark is outside the visible range. */
		overlayRangeHint(axis) {
			if (axis !== 'y') return null;
			return this.ylimsIN[0] != null || this.ylimsIN[1] != null
				? 'The y axis has fixed limits; reset them in Properties to fit it.'
				: null;
		}

		getDownloadData() {
			const categories = [...this.uniqueXValues];
			const statKeys = ['n', 'mean', 'sem', 'sd'];
			const multiSeries = this.data.length > 1;
			const headers = multiSeries
				? ['DataSeries', 'Stat', ...categories.map(String)]
				: ['Stat', ...categories.map(String)];

			const rows = [];
			this.data.forEach((datum) => {
				const label = datum.displayLabel;
				const byX = new Map(datum.stats.map((s) => [String(s.x), s]));
				statKeys.forEach((key) => {
					const row = multiSeries ? [label, key] : [key];
					categories.forEach((cat) => {
						const s = byX.get(String(cat));
						row.push(s ? s[key] : '');
					});
					rows.push(row);
				});
				// Colour by: the value each group mean is coloured by (plan 3.9).
				if (datum.colourActive) {
					const cv = datum.colourMarkValues;
					const byGroup = new Map(datum.stats.map((s, k) => [String(s.x), cv[k]]));
					const row = multiSeries ? [label, 'colour'] : ['colour'];
					categories.forEach((cat) => {
						const v = byGroup.get(String(cat));
						row.push(encodedCsvCell(v));
					});
					rows.push(row);
				}
				// Size by: the value each group mean is sized by.
				if (datum.sizeActive) {
					const sv = datum.sizeMarkValues;
					const byGroup = new Map(datum.stats.map((s, k) => [String(s.x), sv[k]]));
					const row = multiSeries ? [label, 'size'] : ['size'];
					categories.forEach((cat) => {
						const v = byGroup.get(String(cat));
						row.push(Number.isFinite(v) ? v : '');
					});
					rows.push(row);
				}
			});
			return { headers, rows };
		}

		toJSON() {
			return {
				xlimsIN: this.xlimsIN,
				ylimsIN: this.ylimsIN,
				padding: this.#padding,
				...(this.paddingAuto ? { paddingAuto: { ...this.paddingAuto } } : {}),
				xAxis: this.xAxis.toJSON(),
				yAxis: this.yAxis.toJSON(),
				data: this.data,
				legend: this.legend.toJSON(),
				overlays: overlaysToJSON(this.overlays),
				// The colour bar's settings, while any series is coloured by a column.
				...this.encodingKeys.toJSON()
			};
		}

		static fromJSON(parent, json) {
			if (!json) return new MeanSEMclass(parent, null);

			const chart = new MeanSEMclass(parent, null);
			// `?? default`: a tool-written inner carries only `data`, and a bare `=` put
			// `undefined` over the class default, throwing at render (see Boxplot, and
			// plotFromJSONRobustness.test.js which now drives every registered plot).
			chart.padding = json.padding ?? chart.padding;
			chart.paddingAuto = json.paddingAuto ?? null;
			chart.xlimsIN = json.xlimsIN ?? chart.xlimsIN;
			chart.ylimsIN = json.ylimsIN ?? chart.ylimsIN;

			if (json.xAxis) {
				chart.xAxis = AxisClass.fromJSON(json.xAxis);
			} else {
				chart.xAxis = new AxisClass({ label: json.xlabel ?? '', gridlines: false });
			}
			if (json.yAxis) {
				chart.yAxis = AxisClass.fromJSON(json.yAxis);
			} else {
				chart.yAxis = new AxisClass({ label: json.ylabel ?? '', gridlines: true });
			}

			// `show` defaults on: a bar absent from the file (not coloured when saved) comes back.
			chart.colourScale = json.colourScale ?? null;
			chart.sizeScale = json.sizeScale ?? null;
			if (json.data) {
				chart.data = json.data.map((d) => MeanSEMDataClass.fromJSON(d, chart));
				ensureUniqueEncodingIds(chart);
			} else if (json.dataIn) {
				chart.addData(json.dataIn);
			}

			chart.legend = LegendClass.fromJSON(json.legend);
			// After the series, as on every host. A session saved before Mean ± SEM had
			// overlays carries none; a saved vertical mark is coerced to horizontal.
			overlaysFromJSON(chart, json);
			return chart;
		}
	}

	export const definition = {
		defaultDataInputs: MeanSEM_defaultDataInputs,
		controlHeaders: MeanSEM_controlHeaders,
		optionalDataInputs: ['x'],
		displayName: 'Mean ± SEM',
		plotClass: MeanSEMclass
	};
</script>

<script>
	import NumberWithUnits, { numberOrNull } from '$lib/components/inputs/NumberWithUnits.svelte';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import ColourPicker from '$lib/components/inputs/ColourPicker.svelte';
	import Icon from '$lib/icons/Icon.svelte';
	import { appState } from '$lib/core/core.svelte';
	import { untrack, tick } from 'svelte';
	import { flip } from 'svelte/animate';
	import { slide } from 'svelte/transition';
	import Legend, { LegendClass } from '$lib/components/plotbits/Legend.svelte';
	import SeriesBlockHeader from '$lib/components/plotbits/SeriesBlockHeader.svelte';
	import DataAddHeader from '$lib/components/plotbits/DataAddHeader.svelte';
	import { dataSettingsScrollTo } from '$lib/components/views/dataSettingsScroll.js';
	import OverlayLayers from '$lib/components/plotbits/OverlayLayers.svelte';
	import OverlaysTab from '$lib/components/plotbits/OverlaysTab.svelte';
	import Encoding from '$lib/components/plotbits/Encoding.svelte';
	import ColourScale from '$lib/components/plotbits/ColourScale.svelte';
	import SizeKey from '$lib/components/plotbits/SizeKey.svelte';

	let { theData, which } = $props();
	// Prefix for the ids that tie each series row's label to its column picker.
	const labelUid = $props.id();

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
		if (which == 'controls') {
			theData.yAxis.label;
			theData.xAxis.label;
			theData.ylims;
			theData.xlims;
			theData.autoScalePadding('all');
		}
	});

	function formatCategoryTick(value, categories) {
		const idx = Math.round(Number(value));
		if (!Number.isFinite(idx) || idx < 0 || idx >= categories.length) return '';
		return String(categories[idx]);
	}

	function getManualCategoryTicks(categories) {
		return categories.map((_, i) => i);
	}

	// The bottom axis's stand-in: one tick per category, at its index (the category's centre).
	// Gridlines follow the plot's own x axis setting, so an enabled one draws a vertical line
	// at each category's centre.
	function getXAxisForManualCategories(axisData, categories) {
		return {
			label: axisData.label,
			gridlines: axisData.gridlines === true,
			nticks: categories.length,
			manualTicks: getManualCategoryTicks(categories)
		};
	}

	// Map a series' per-group stats onto category-index x positions (+ dodge).
	function seriesPoints(plot, datum, seriesIndex) {
		const cats = plot.uniqueXValues.map(String);
		const dodge = plot.dodgeFor(seriesIndex);
		return datum.stats.map((s) => ({
			cx: cats.indexOf(String(s.x)) + dodge,
			mean: s.mean,
			sem: s.sem,
			n: s.n
		}));
	}
</script>

{#snippet controls(theData)}
	{#if appState.currentControlTab === 'properties'}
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

		<Axis
			axisData={theData.yAxis}
			which="controls"
			title="Y-axis"
			defaultLabel={theData.defaultYLabel}
		>
			<div class="control-input-horizontal">
				<ControlInput label="Min">
					<NumberWithUnits
						nullable
						step="0.1"
						value={theData.ylimsIN[0] ?? theData.ylims[0]}
						onInput={(val) => {
							theData.ylimsIN[0] = numberOrNull(val);
						}}
					/>
				</ControlInput>
				<ControlInput label="Max">
					<NumberWithUnits
						nullable
						step="0.1"
						value={theData.ylimsIN[1] ?? theData.ylims[1]}
						onInput={(val) => {
							theData.ylimsIN[1] = numberOrNull(val);
						}}
					/>
				</ControlInput>
				{#if theData.ylimsIN[0] != null || theData.ylimsIN[1] != null}
					<div class="control-component-input-icons">
						<button
							type="button"
							{@attach tooltip('Reset the y limits to automatic')}
							class="icon"
							onclick={() => (theData.ylimsIN = [null, null])}
						>
							<Icon name="reset" width={14} height={14} className="control-component-input-icon" />
						</button>
					</div>
				{/if}
			</div>
		</Axis>

		<div class="div-line"></div>

		<div class="control-component">
			<div class="control-component-title">
				<p>X-axis</p>
			</div>
			<div class="control-input-vertical">
				<ControlInput label="Label">
					<AxisLabelInput axisData={theData.xAxis} placeholder={theData.defaultXLabel} />
				</ControlInput>
				<!-- The same Grid switch as every other axis (Axis.svelte): one vertical line at
				     each category's centre. -->
				<label class="control-input-checkbox">
					<input
						type="checkbox"
						data-testid="x-axis-gridlines"
						checked={theData.xAxis.gridlines}
						onchange={(e) => commitAxisEdit(theData.xAxis, 'gridlines', e.currentTarget.checked)}
					/>
					<span class="ci-label">Grid</span>
				</label>
			</div>
		</div>
	{:else if appState.currentControlTab === 'overlays'}
		<OverlaysTab inner={theData} />
	{:else if appState.currentControlTab === 'data'}
		<div id="dataSettings">
			<DataAddHeader
				count={theData.data.length}
				onadd={async () => {
					theData.addData({ x: null, y: null });
					await tick();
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
						<div class="y-select">
							<ControlInput
								label="Categories (x, optional)"
								associate={false}
								id="{labelUid}-x-{datum.x.id}"
							></ControlInput>
							<Column labelledby="{labelUid}-x-{datum.x.id}" col={datum.x} canChange={true} />
							{#if datum.x.refId >= 0}
								<button
									{@attach tooltip('Clear the category column')}
									type="button"
									class="icon"
									onclick={() => {
										datum.x.refId = -1;
									}}
								>
									<Icon name="reset" width={14} height={14} />
								</button>
							{/if}
						</div>
						<div class="y-select">
							<ControlInput label="Values (y)" associate={false} id="{labelUid}-y-{datum.y.id}"
							></ControlInput>
							<Column labelledby="{labelUid}-y-{datum.y.id}" col={datum.y} canChange={true} />
						</div>

						<Points pointsData={datum.points} which="controls" />
						<Line lineData={datum.line} which="controls" title="Connecting line" />
						{#if datum.points.draw || datum.line.draw}
							<Encoding {datum} />
						{/if}

						<div class="control-component">
							<div class="control-component-title">
								<p>Error bars (± SEM)</p>
								<button
									type="button"
									{@attach tooltip('Show error bars')}
									aria-pressed={!!datum.showError}
									class="icon"
									onclick={(e) => {
										e.stopPropagation();
										datum.showError = !datum.showError;
									}}
								>
									{#if !datum.showError}
										<Icon name="eye-slash" width={16} height={16} />
									{:else}
										<Icon name="eye" width={16} height={16} className="visible" />
									{/if}
								</button>
							</div>
							{#if datum.showError}
								<div class="control-input-horizontal">
									<ControlInput label="Col" class="control-input-swatch" associate={false}>
										<ColourPicker bind:value={datum.errorColour} />
									</ControlInput>
									<ControlInput label="Width">
										<NumberWithUnits step="0.1" min={0.1} bind:value={datum.errorWidth} />
									</ControlInput>
									<ControlInput label="Cap">
										<NumberWithUnits step="1" min={0} bind:value={datum.errorCapWidth} />
									</ControlInput>
								</div>
							{/if}
						</div>
					</div>
					<div class="div-line"></div>
				</div>
			{/each}
		</div>
	{/if}
{/snippet}

{#snippet plot(theData)}
	{@const plot = theData.plot}
	{@const xScale = plot.overlayXScale}
	{@const yScale = plot.overlayYScale}
	<svg
		id={'plot' + plot.parentBox.id}
		width={plot.viewWidth}
		height={plot.viewHeight}
		viewBox="0 0 {plot.viewWidth} {plot.viewHeight}"
		style="background: var(--surface-card); position: absolute;"
	>
		<Axis
			figureStyle={plot.viewStyle}
			height={plot.plotheight}
			width={plot.plotwidth}
			scale={yScale}
			position="left"
			plotPadding={plot.padding}
			axisData={plot.yAxis}
			defaultLabel={plot.defaultYLabel}
			which="plot"
		/>

		<Axis
			figureStyle={plot.viewStyle}
			height={plot.plotheight}
			width={plot.plotwidth}
			scale={xScale}
			position="bottom"
			plotPadding={plot.padding}
			axisData={getXAxisForManualCategories(plot.xAxis, plot.uniqueXValues)}
			tickFormat={(d) => formatCategoryTick(d, plot.uniqueXValues)}
			defaultLabel={plot.defaultXLabel}
			which="plot"
		/>

		<!-- Shaded bands beneath the error bars, lines and markers. -->
		<OverlayLayers inner={plot} layer="bands" />

		{#each plot.data as datum, i (i)}
			{@const pts = seriesPoints(plot, datum, i)}
			<!-- Error bars: vertical whisker + caps at mean ± SEM -->
			{#if datum.showError}
				<g style={`transform: translate(${plot.padding.left}px, ${plot.padding.top}px);`}>
					{#each pts as p, pi (pi)}
						{#if p.sem > 0}
							{@const cx = xScale(p.cx)}
							{@const yTop = yScale(p.mean + p.sem)}
							{@const yBot = yScale(p.mean - p.sem)}
							<line
								x1={cx}
								y1={yTop}
								x2={cx}
								y2={yBot}
								stroke={datum.errorColour}
								stroke-width={datum.errorWidth}
							/>
							{#if datum.errorCapWidth > 0}
								<line
									x1={cx - datum.errorCapWidth / 2}
									y1={yTop}
									x2={cx + datum.errorCapWidth / 2}
									y2={yTop}
									stroke={datum.errorColour}
									stroke-width={datum.errorWidth}
								/>
								<line
									x1={cx - datum.errorCapWidth / 2}
									y1={yBot}
									x2={cx + datum.errorCapWidth / 2}
									y2={yBot}
									stroke={datum.errorColour}
									stroke-width={datum.errorWidth}
								/>
							{/if}
						{/if}
					{/each}
				</g>
			{/if}

			<!-- Connecting line through the means -->
			{#if datum.line.draw && pts.length > 1}
				<Line
					lineData={datum.line}
					x={pts.map((p) => p.cx)}
					y={pts.map((p) => p.mean)}
					xscale={xScale}
					yscale={yScale}
					xoffset={plot.padding.left}
					yoffset={plot.padding.top}
					colourBy={datum.colourLineRender}
					which="plot"
				/>
			{/if}

			<!-- Mean markers -->
			<Points
				pointsData={datum.points}
				x={pts.map((p) => p.cx)}
				y={pts.map((p) => p.mean)}
				xscale={xScale}
				yscale={yScale}
				xoffset={plot.padding.left}
				yoffset={plot.padding.top}
				colourBy={datum.colourRender}
				sizeBy={datum.sizeRender}
				which="plot"
			/>
		{/each}

		<!-- Reference lines above the series, beneath the legend. -->
		<OverlayLayers inner={plot} layer="lines" />

		<Legend
			figureStyle={plot.viewStyle}
			legendData={plot.legend}
			items={plot.getLegendItems}
			plotWidth={plot.plotwidth}
			plotHeight={plot.plotheight}
			padding={plot.padding}
			autoPlacement={plot.legendLayout.auto}
			outsidePosition={plot.legendLayout.outsidePosition}
			which="plot"
		/>
		<!-- Colour by / Size by: the keys, stacked clear of the legend (encodingHost.placeKey). -->
		{#if plot.encodingKeys.drawProps}
			<ColourScale {...plot.encodingKeys.drawProps} which="plot" />
		{/if}
		{#if plot.encodingKeys.sizeDrawProps}
			<SizeKey {...plot.encodingKeys.sizeDrawProps} which="plot" />
		{/if}
	</svg>
{/snippet}

{#if which === 'plot'}
	{@render plot(theData)}
{:else if which === 'controls'}
	{@render controls(theData)}
{/if}
