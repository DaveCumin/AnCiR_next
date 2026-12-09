<script module>
	import { autoSeriesColour, pickedColour } from '$lib/plots/autoSeriesColour.js';
	import { Column as ColumnClass } from '$lib/core/Column.svelte';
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
	import Hist from '$lib/components/plotbits/Hist.svelte';
	import { seriesDisplayLabel } from '$lib/components/plotbits/helpers/seriesLabel.js';
	import Line from '$lib/components/plotbits/Line.svelte';
	import ColourPicker from '$lib/components/inputs/ColourPicker.svelte';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import { binData, max } from '$lib/components/plotbits/helpers/wrangleData.js';
	import { gaussianKDE } from '$lib/utils/kde.js';
	import { isInvalidValue } from '$lib/utils/stats.js';
	import { densityCurveWarning } from '$lib/plots/seriesHealth.js';

	/**
	 * The present values of a column, as numbers: the house rule (isInvalidValue), so '' and
	 * ' ' are missing (the old `v != null && !isNaN(v)` let them through, since isNaN('') is
	 * false, and Number('') is 0) and a numeric string is a number.
	 */
	function presentNumbers(values) {
		const out = [];
		for (const v of values ?? []) if (!isInvalidValue(v)) out.push(Number(v));
		return out;
	}
	import { dataSettingsScrollTo } from '$lib/components/views/dataSettingsScroll.js';
	import { niceAxisLimit } from '$lib/plots/Boxplot/Boxplot.svelte';
	import { paddedDomain } from '$lib/plots/axisDomain.js';
	import { OverlayClass } from '$lib/components/plotbits/Overlay.svelte';
	import {
		overlayExtentOf,
		overlayLegendItems,
		overlaysFromJSON,
		overlaysToJSON
	} from '$lib/components/plotbits/overlayHost.js';

	/** Fraction of the bin range left empty at each automatic end of the x axis. */
	export const HIST_X_PAD = 0.02;
	import { LegendAutoLayout, rightOfPlot } from '$lib/components/plotbits/legendAuto.svelte.js';

	export const Histogram_defaultDataInputs = ['column'];
	export const Histogram_controlHeaders = ['Properties', 'Data', 'Overlays'];
	export const Histogram_displayName = 'Histogram';

	class HistogramDataclass {
		static descriptors = {};

		parentPlot = $state();
		column = $state();
		label = $state('Histogram 1');
		binMode = $state('uniform'); // 'uniform' | 'cuts'
		binSize = $state(1);
		binStart = $state(/** @type {number|null} */ (null));
		stepSize = $state(/** @type {number|null} */ (null));
		diffStep = $state(false);
		cuts = $state(/** @type {number[]} */ ([]));
		// The user's pick, or null while automatic (autoSeriesColour.js): read at draw time, so
		// the column's appearance-map colour applies, and saved as null.
		#explicitFillColour = $state(null);
		get fillColour() {
			return autoSeriesColour(this, this.#explicitFillColour);
		}
		set fillColour(v) {
			this.#explicitFillColour = pickedColour(v);
		}
		fillOpacity = $state(0.5);
		strokeWidth = $state(1);
		stroke = $state('#000000');
		showDensity = $state(false);
		bandwidth = $state(/** @type {number|null} */ (null)); // null = Silverman auto
		showCounts = $state(false);

		constructor(parent, dataIN) {
			this.parentPlot = parent;
			if (dataIN?.column) {
				this.column = ColumnClass.fromJSON(dataIN.column);
			} else {
				this.column = new ColumnClass({ refId: -1 });
			}
			// Blank by default; `displayLabel` falls back to the wired column's name.
			this.label = dataIN?.label ?? '';
			this.binMode = dataIN?.binMode === 'cuts' ? 'cuts' : 'uniform';
			this.binSize = dataIN?.binSize ?? 1;
			this.binStart = dataIN?.binStart ?? null;
			this.stepSize = dataIN?.stepSize ?? null;
			this.diffStep = dataIN?.diffStep ?? false;
			this.cuts = Array.isArray(dataIN?.cuts) ? dataIN.cuts.slice() : [];
			this.fillColour = dataIN?.fillColour ?? null;
			this.fillOpacity = dataIN?.fillOpacity ?? 0.5;
			this.strokeWidth = dataIN?.strokeWidth ?? 1;
			this.stroke = dataIN?.stroke ?? '#000000';
			// New fields; tolerate old sessions (undefined → defaults).
			this.showDensity = dataIN?.showDensity ?? false;
			this.bandwidth = dataIN?.bandwidth ?? null;
			this.showCounts = dataIN?.showCounts ?? false;
		}

		autoBinStart = $derived.by(() => {
			const values = this.column?.getData?.() ?? [];
			const valid = presentNumbers(values);
			if (this.column?.type === 'time' || valid.length === 0) return 0;
			// Loop rather than Math.min(...valid): a spread of a long column overflows the stack.
			let lo = Infinity;
			for (const v of valid) if (v < lo) lo = v;
			return Math.floor(lo);
		});

		effectiveBinStart = $derived(this.binStart ?? this.autoBinStart);

		// Derived: compute bins/counts from the current column + bin config.
		// Returns { bins, binEnds, y_out, droppedCount } from the helper.
		binned = $derived.by(() => {
			const values = this.column?.getData?.() ?? [];
			if (this.column?.type === 'time' || values.length === 0) {
				return { bins: [], binEnds: [], y_out: [], droppedCount: 0 };
			}
			const cutsArg =
				this.binMode === 'cuts' ? [...new Set(this.cuts)].sort((a, b) => a - b) : null;
			if (this.binMode === 'cuts' && (!cutsArg || cutsArg.length < 2)) {
				return { bins: [], binEnds: [], y_out: [], droppedCount: 0 };
			}
			const step = this.diffStep ? this.stepSize : this.binSize;
			return binData(
				values,
				values,
				this.binSize,
				this.effectiveBinStart,
				/** @type {any} */ (step),
				'count',
				/** @type {any} */ (cutsArg)
			);
		});

		// Bins of DIFFERENT widths (custom cut edges, unequally spaced)? Then the plot shows
		// density, not counts (STAT-31; see Histogramclass.densityScale). Equal spacing is judged
		// to a relative 1e-9, so edges such as 0, 0.1, 0.2 (whose float differences are not
		// identical) still count as equal.
		unequalWidths = $derived.by(() => {
			if (this.binMode !== 'cuts') return false;
			const b = this.binned;
			if (b.bins.length < 2) return false;
			const w0 = b.binEnds[0] - b.bins[0];
			return b.bins.some((s, i) => Math.abs(b.binEnds[i] - s - w0) > 1e-9 * Math.abs(w0));
		});

		// N for the density: every present numeric value, including any outside the bins, so
		// the bars estimate the same density the curve does and their areas sum to the fraction
		// of values in range.
		presentCount = $derived.by(() =>
			this.column?.type === 'time' ? 0 : presentNumbers(this.column?.getData?.()).length
		);

		// What the bars draw: the counts, or on a density plot count / (N * width), the
		// histogram density (Freedman, Pisani and Purves, Statistics, ch. 3; R's hist() switches
		// to it whenever the breaks are not equidistant).
		barHeights = $derived.by(() => {
			const b = this.binned;
			if (!this.parentPlot?.densityScale) return b.y_out;
			const n = this.presentCount;
			return b.y_out.map((c, i) => {
				const w = b.binEnds[i] - b.bins[i];
				return n > 0 && w > 0 ? c / (n * w) : NaN;
			});
		});

		// Derived: Gaussian KDE curve on the bars' axis. On a COUNT axis (equal widths) a
		// density f(x) predicts ≈ N·binWidth·f(x) counts in a bin of that width, so the overlay
		// height is density × N × binWidth; on a DENSITY axis (unequal widths, STAT-31) it is the
		// density itself, which every bar estimates whatever its width. Returns
		// { x:number[], y:number[] } in data coords (empty when off / not enough data).
		// Computed regardless of showDensity so the curve's data is always available
		// for export (getDownloadData); the `density` derived below gates DISPLAY.
		kdeCurve() {
			const values = this.column?.getData?.() ?? [];
			if (this.column?.type === 'time' || values.length === 0) return { x: [], y: [] };
			const valid = presentNumbers(values);
			// Fewer than 2 distinct values: no spread to estimate. Skipped even with a manual
			// bandwidth (it would draw one bump the width of the bandwidth); densityWarning
			// below says why.
			if (densityCurveWarning(valid) != null || valid.length < 2) return { x: [], y: [] };
			const kde = gaussianKDE(valid, {
				bandwidth: this.bandwidth != null && this.bandwidth > 0 ? this.bandwidth : null,
				gridSize: 128
			});
			if (kde.x.length === 0) return { x: [], y: [] };
			if (this.parentPlot?.densityScale) return { x: kde.x, y: kde.density.slice() };
			const b = this.binned;
			let binWidth;
			if (this.binMode === 'cuts') {
				// Custom edges, all one width here (unequal widths draw density, above): the mean
				// is that width.
				let sum = 0;
				let count = 0;
				for (let i = 0; i < b.bins.length; i++) {
					sum += b.binEnds[i] - b.bins[i];
					count++;
				}
				binWidth = count > 0 ? sum / count : 1;
			} else {
				binWidth = this.binSize;
			}
			const scale = valid.length * binWidth;
			return { x: kde.x, y: kde.density.map((d) => d * scale) };
		}

		density = $derived.by(() => (this.showDensity ? this.kdeCurve() : { x: [], y: [] }));

		// Why the density curve is missing for this series (shown under the density
		// controls), or null. Only while the curve is on and the column is numeric.
		densityWarning = $derived.by(() => {
			if (!this.showDensity || this.column?.type === 'time') return null;
			return densityCurveWarning(presentNumbers(this.column?.getData?.()), this.displayLabel, {
				manualBandwidth: this.bandwidth != null && this.bandwidth > 0
			});
		});

		get displayLabel() {
			return seriesDisplayLabel(this);
		}

		getLegendItem() {
			return {
				label: this.displayLabel,
				elements: [
					{
						type: 'boxplot',
						color: this.stroke,
						fillColor: this.fillColour,
						fillOpacity: this.fillOpacity
					}
				]
			};
		}

		toJSON() {
			return {
				column: this.column,
				label: this.label,
				binMode: this.binMode,
				binSize: this.binSize,
				binStart: this.binStart,
				stepSize: this.stepSize,
				diffStep: this.diffStep,
				cuts: this.cuts,
				fillColour: this.#explicitFillColour,
				fillOpacity: this.fillOpacity,
				strokeWidth: this.strokeWidth,
				stroke: this.stroke,
				showDensity: this.showDensity,
				bandwidth: this.bandwidth,
				showCounts: this.showCounts
			};
		}

		static fromJSON(json, parent) {
			return new HistogramDataclass(parent, json);
		}
	}

	/** The legacy stored default y title "Count" becomes the automatic (empty) one (STAT-31). */
	function histogramYAxis(axis) {
		if (axis?.label === 'Count') axis.label = '';
		return axis;
	}

	export class Histogramclass {
		// The overlay host contract (components/plotbits/overlayHost.js): reference lines (a
		// vertical line at a cut-off value, a horizontal line at an expected count) and shaded
		// bands (a value range, a count range). Both axes widen to fit them, as on a scatterplot:
		// neither the value axis nor the count axis is an analysis setting here (the bins are set
		// on the Data tab, not by the axis range).
		static overlayCapabilities = Object.freeze({
			line: Object.freeze(['vertical', 'horizontal']),
			band: Object.freeze(['vertical', 'horizontal']),
			legend: true,
			xTime: false,
			domain: Object.freeze(['x', 'y'])
		});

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
		data = $state(/** @type {HistogramDataclass[]} */ ([]));
		legend = $state();

		// STAT-31: one series with unequal bin widths puts the whole plot on a DENSITY axis
		// (one shared y axis cannot mix counts and densities); with equal widths everywhere the
		// bars stay counts, exactly as before.
		densityScale = $derived(this.data.some((d) => d.unequalWidths));
		// The y title while the stored label is empty (Axis defaultLabel).
		defaultYLabel = $derived(this.densityScale ? 'Density' : 'Count');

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
		plotwidth = $derived(this.basePlotWidth - this.legendLayout.reserveW);

		legendLayout = new LegendAutoLayout(this, {
			obstacles: (w, h) => this.legendObstacles(w, h),
			outside: rightOfPlot(() => ({ baseWidth: this.basePlotWidth }))
		});

		// What a legend must not cover, in px over a w x h plot area: the bars (with room
		// above for count labels when shown) and any density curve.
		legendObstacles(w, h) {
			const xs = scaleLinear().domain([this.xlims[0], this.xlims[1]]).range([0, w]);
			const ys = scaleLinear().domain([this.ylims[0], this.ylims[1]]).range([h, 0]);
			const out = [];
			for (const d of this.data) {
				const b = d.binned;
				const rects = [];
				const hts = d.barHeights;
				for (let i = 0; i < b.bins.length; i++) {
					if (!(hts[i] > 0)) continue;
					const top = ys(hts[i]) - (d.showCounts ? 14 : 0);
					rects.push([xs(b.bins[i]), top, xs(b.binEnds[i]), ys(0)]);
				}
				out.push({ rects });
				if (d.showDensity && d.density?.x?.length > 1) {
					out.push({ px: d.density.x.map(xs), py: d.density.y.map(ys), line: true });
				}
			}
			return out;
		}

		xlimsIN = $state(/** @type {(number|null)[]} */ ([null, null]));
		ylimsIN = $state(/** @type {(number|null)[]} */ ([null, null]));

		xAxis = $state();
		yAxis = $state();

		xlims = $derived.by(() => {
			let xmin = Infinity;
			let xmax = -Infinity;
			this.data.forEach((d) => {
				const b = d.binned;
				if (b.bins.length > 0) {
					if (b.bins[0] < xmin) xmin = b.bins[0];
					const lastEnd = b.binEnds[b.binEnds.length - 1];
					if (lastEnd > xmax) xmax = lastEnd;
				}
			});
			// Overlays (reference lines / bands) widen the automatic value range so a mark is
			// never silently off-screen; the user's limits below still win.
			const ext = overlayExtentOf(this.overlays, 'x');
			if (ext) {
				xmin = Math.min(xmin, ext[0]);
				xmax = Math.max(xmax, ext[1]);
			}
			if (xmin === Infinity || xmax === -Infinity) return [0, 1];
			// A little room at the AUTOMATIC ends, so the outermost bars do not sit on the y axis
			// line or the right edge (see plots/axisDomain.js). A limit the user set is exact.
			const [plo, phi] = paddedDomain(xmin, xmax, { pad: HIST_X_PAD });
			return [
				this.xlimsIN[0] != null ? this.xlimsIN[0] : plo,
				this.xlimsIN[1] != null ? this.xlimsIN[1] : phi
			];
		});

		ylims = $derived.by(() => {
			let ymax = 0;
			this.data.forEach((d) => {
				const hts = d.barHeights;
				if (hts.length > 0) {
					const m = max(hts);
					if (m != null && m > ymax) ymax = m;
				}
			});
			if (ymax === 0) ymax = 1;
			// Overlays widen the automatic count range too, before the nice rounding, so the axis
			// still ends on a round number. Counts start at 0 unless a mark sits below it.
			const ext = overlayExtentOf(this.overlays, 'y');
			let ymin = 0;
			if (ext) {
				ymax = Math.max(ymax, ext[1]);
				if (ext[0] < 0) ymin = niceAxisLimit(ext[0], 'floor');
			}
			return [
				this.ylimsIN[0] != null ? this.ylimsIN[0] : ymin,
				this.ylimsIN[1] != null ? this.ylimsIN[1] : niceAxisLimit(ymax, 'ceil')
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
		// The plot's own axes: value on x, count on y (the scales the bars are drawn with).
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

		/** The draw context every overlay's geometry() takes (the visible value range). */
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
			return this.data[0]?.fillColour ?? null;
		}

		/** The remedy an Overlays-tab block offers when its mark is outside the visible range. */
		overlayRangeHint(axis) {
			const lims = axis === 'x' ? this.xlimsIN : this.ylimsIN;
			return lims[0] != null || lims[1] != null
				? `The ${axis} axis has fixed limits; reset them in Properties to fit it.`
				: null;
		}

		// CSV export: one row per (series × bin) with start/end/count
		// Tidy long export so the three computed datasets travel in one table
		// (View data / CSV): the binned counts, the KDE density curve (count-scaled,
		// as drawn), and the raw values that went into the histogram. `kind`
		// distinguishes them; `series` labels which histogram series each row is from.
		//   kind='bin'     → x_start=bin start, x_end=bin end, value=count
		//   kind='density' → x_start=grid x,    x_end='',      value=density height
		//   kind='raw'     → x_start=value,     x_end='',      value=value
		//   On a density plot (unequal bin widths, STAT-31) `value` is what is drawn: the bin's
		//   density count / (N * width) and the plain curve density; a last `count` column then
		//   carries each bin's count (blank on the other rows).
		getDownloadData() {
			const dens = this.densityScale;
			const headers = ['series', 'kind', 'x_start', 'x_end', 'value', ...(dens ? ['count'] : [])];
			const rows = [];
			const tail = dens ? [''] : [];
			this.data.forEach((d) => {
				const label = d.label;
				const b = d.binned;
				const hts = d.barHeights;
				for (let i = 0; i < b.bins.length; i++) {
					rows.push([label, 'bin', b.bins[i], b.binEnds[i], hts[i], ...(dens ? [b.y_out[i]] : [])]);
				}
				const curve = d.kdeCurve();
				for (let i = 0; i < curve.x.length; i++) {
					rows.push([label, 'density', curve.x[i], '', curve.y[i], ...tail]);
				}
				const raw = presentNumbers(d.column?.getData?.());
				for (const v of raw) {
					rows.push([label, 'raw', v, '', v, ...tail]);
				}
			});
			return { headers, rows };
		}

		constructor(parent, dataIN) {
			this.parentBox = parent;
			this.legend = new LegendClass(dataIN?.legend);
			this.xAxis = AxisClass.withDefaults(dataIN?.xAxis, { gridlines: false });
			// An empty label is the automatic title (defaultYLabel: Count, or Density on unequal
			// bins). Sessions saved before STAT-31 stored "Count" as the default: read as empty,
			// so a plot of unequal bins is not titled Count over density bars. With equal widths
			// the title is the same "Count" either way.
			this.yAxis = histogramYAxis(AxisClass.withDefaults(dataIN?.yAxis, { label: '' }));
			if (dataIN?.data) {
				dataIN.data.forEach((/** @type {any} */ d) => this.addData(d));
			}
		}

		addData(dataIN) {
			this.data.push(new HistogramDataclass(this, dataIN));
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
				xlimsIN: this.xlimsIN,
				ylimsIN: this.ylimsIN,
				padding: this.#padding,
				...(this.paddingAuto ? { paddingAuto: { ...this.paddingAuto } } : {}),
				xAxis: this.xAxis.toJSON(),
				yAxis: this.yAxis.toJSON(),
				data: this.data.map((d) => d.toJSON()),
				legend: this.legend.toJSON(),
				overlays: overlaysToJSON(this.overlays)
			};
		}

		static fromJSON(parent, json) {
			if (!json) return new Histogramclass(parent, null);
			const chart = new Histogramclass(parent, null);
			// `?? default`: a tool-written inner carries only `data`, and a bare `=` put
			// `undefined` over the class default, throwing at render (see Boxplot, and
			// plotFromJSONRobustness.test.js which now drives every registered plot).
			chart.padding = json.padding ?? chart.padding;
			chart.paddingAuto = json.paddingAuto ?? null;
			chart.xlimsIN = json.xlimsIN ?? chart.xlimsIN;
			chart.ylimsIN = json.ylimsIN ?? chart.ylimsIN;
			if (json.xAxis) chart.xAxis = AxisClass.fromJSON(json.xAxis);
			if (json.yAxis) chart.yAxis = histogramYAxis(AxisClass.fromJSON(json.yAxis));
			chart.legend = LegendClass.fromJSON(json.legend);
			if (json.data) {
				chart.data = json.data.map((/** @type {any} */ d) => HistogramDataclass.fromJSON(d, chart));
			} else if (json.dataIn) {
				// Creation-time hint: wire raw column refs via the live addData path so
				// undo/redo of a brand-new plot replays its data wiring (see addPlot op).
				chart.addData(json.dataIn);
			}
			// After the series, as on every host. A session saved before the histogram had
			// overlays carries none.
			overlaysFromJSON(chart, json);
			return chart;
		}
	}

	export const definition = {
		displayName: Histogram_displayName,
		defaultDataInputs: Histogram_defaultDataInputs,
		controlHeaders: Histogram_controlHeaders,
		plotClass: Histogramclass
	};
</script>

<script>
	import NumberWithUnits, { numberOrNull } from '$lib/components/inputs/NumberWithUnits.svelte';
	import SeriesBlockHeader from '$lib/components/plotbits/SeriesBlockHeader.svelte';
	import DataAddHeader from '$lib/components/plotbits/DataAddHeader.svelte';
	import Icon from '$lib/icons/Icon.svelte';
	import { appState } from '$lib/core/core.svelte';
	import { untrack, tick } from 'svelte';
	import { flip } from 'svelte/animate';
	import { slide } from 'svelte/transition';
	import Legend, { LegendClass } from '$lib/components/plotbits/Legend.svelte';
	import OverlayLayers from '$lib/components/plotbits/OverlayLayers.svelte';
	import OverlaysTab from '$lib/components/plotbits/OverlaysTab.svelte';

	let { theData, which } = $props();
	// Prefix for the ids that tie each series row's label to its column picker.
	const labelUid = $props.id();

	function parseCutsText(/** @type {string} */ text) {
		const parts = text.split(/[,\s]+/).filter(Boolean);
		const nums = parts.map(parseFloat).filter((n) => !isNaN(n));
		return [...new Set(nums)].sort((a, b) => a - b);
	}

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
		<div class="div-line"></div>

		<Legend
			legendData={theData.legend}
			figureStyle={theData.parentBox?.style}
			canPlaceOutside={theData.legendLayout.canPlaceOutside}
			which="controls"
		/>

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
								<p>
									⚠ Histograms of time-typed columns are not supported in this version. Pick a
									numeric column.
								</p>
							</div>
						{/if}

						<ControlInput label="Bin mode">
							<select bind:value={datum.binMode} disabled={datum.column?.type === 'time'}>
								<option value="uniform">Uniform</option>
								<option value="cuts">Custom edges</option>
							</select>
						</ControlInput>

						{#if datum.binMode === 'cuts'}
							<ControlInput label="Cut edges (comma- or space-separated)">
								<input
									type="text"
									value={datum.cuts.join(', ')}
									oninput={(e) => {
										const target = /** @type {HTMLInputElement} */ (e.currentTarget);
										datum.cuts = parseCutsText(target.value);
									}}
									placeholder="e.g. 0, 1, 2.5, 5, 10"
								/>
								<p class="cuts-summary">
									{#if datum.cuts.length >= 2}
										{datum.cuts.length} edges → {datum.cuts.length - 1} bins{datum.unequalWidths
											? '. The widths differ, so the bars show density: count / (n × width), whose area is the share of values in the bin.'
											: ''}
									{:else}
										Enter at least 2 distinct numeric edges
									{/if}
								</p>
							</ControlInput>
						{:else}
							<div class="control-input-horizontal">
								<ControlInput label="Bin size">
									<NumberWithUnits bind:value={datum.binSize} min="0.0001" step="0.01" />
								</ControlInput>
								<ControlInput label="Bin start">
									<NumberWithUnits
										value={datum.binStart ?? datum.autoBinStart}
										onInput={(/** @type {string} */ v) => (datum.binStart = parseFloat(v))}
									/>
								</ControlInput>
								{#if datum.binStart != null}
									<div class="control-component-input-icons">
										<button
											class="icon"
											onclick={() => (datum.binStart = null)}
											title="Revert to automatic bin start"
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
						{/if}

						{#if datum.binned.droppedCount > 0}
							<div class="data-warning">
								<p>
									⚠ {datum.binned.droppedCount} value{datum.binned.droppedCount === 1 ? '' : 's'} dropped
									(outside bin range)
								</p>
							</div>
						{/if}

						<div class="control-input-horizontal">
							<ControlInput label="Fill" associate={false}>
								<ColourPicker bind:value={datum.fillColour} />
							</ControlInput>
							<ControlInput label="Stroke" associate={false}>
								<ColourPicker bind:value={datum.stroke} />
							</ControlInput>
							<ControlInput label="Opacity">
								<NumberWithUnits bind:value={datum.fillOpacity} min="0" max="1" step="0.05" />
							</ControlInput>
							<ControlInput label="Stroke width">
								<NumberWithUnits bind:value={datum.strokeWidth} min="0" step="0.5" />
							</ControlInput>
						</div>

						<label class="control-input-checkbox" style="margin-top: var(--space-3);">
							<input
								type="checkbox"
								bind:checked={datum.showCounts}
								disabled={datum.column?.type === 'time'}
							/>
							<span class="ci-label">Show count labels</span>
						</label>

						<label class="control-input-checkbox" style="margin-top: var(--space-2);">
							<input
								type="checkbox"
								bind:checked={datum.showDensity}
								disabled={datum.column?.type === 'time'}
							/>
							<span class="ci-label">Show density curve (KDE)</span>
						</label>

						{#if datum.showDensity}
							<div class="control-input-horizontal">
								<ControlInput label="Bandwidth (blank = auto)">
									<input
										type="number"
										min="0"
										step="0.1"
										value={datum.bandwidth ?? ''}
										placeholder="auto"
										oninput={(e) => {
											const target = /** @type {HTMLInputElement} */ (e.currentTarget);
											const n = parseFloat(target.value);
											datum.bandwidth = isNaN(n) || n <= 0 ? null : n;
										}}
									/>
								</ControlInput>
								{#if datum.bandwidth != null}
									<div class="control-component-input-icons">
										<button
											class="icon"
											onclick={() => (datum.bandwidth = null)}
											title="Revert to automatic bandwidth (Silverman)"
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
							{#if datum.densityWarning}
								<div class="data-warning">
									<p>⚠ {datum.densityWarning}</p>
								</div>
							{/if}
						{/if}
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
	<svg
		id={'plot' + theData.plot.parentBox.id}
		width={theData.plot.viewWidth}
		height={theData.plot.viewHeight}
		viewBox="0 0 {theData.plot.viewWidth} {theData.plot.viewHeight}"
		style="background: var(--surface-card); position: absolute;"
	>
		<Axis
			figureStyle={theData.plot.viewStyle}
			height={theData.plot.plotheight}
			width={theData.plot.plotwidth}
			scale={yScale}
			position="left"
			plotPadding={theData.plot.padding}
			axisData={theData.plot.yAxis}
			defaultLabel={theData.plot.defaultYLabel}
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

		<!-- Shaded bands beneath the bars and density curves. -->
		<OverlayLayers inner={theData.plot} layer="bands" />

		{#each theData.plot.data as datum, di (di)}
			{@const b = datum.binned}
			{#if b.bins.length > 0}
				<g
					style:fill-opacity={datum.fillOpacity}
					style:stroke={datum.stroke}
					style:stroke-width={datum.strokeWidth}
				>
					<Hist
						xStart={b.bins}
						xEnd={b.binEnds}
						y={datum.barHeights}
						xscale={xScale}
						yscale={yScale}
						colour={datum.fillColour}
						xoffset={theData.plot.padding.left}
						yoffset={theData.plot.padding.top}
					/>
				</g>

				{#if datum.showDensity && datum.density.x.length > 1}
					<Line
						lineData={{
							draw: true,
							colour: datum.stroke,
							strokeWidth: Math.max(1.5, datum.strokeWidth),
							stroke: 'solid',
							joinGaps: true
						}}
						x={datum.density.x}
						y={datum.density.y}
						xscale={xScale}
						yscale={yScale}
						xoffset={theData.plot.padding.left}
						yoffset={theData.plot.padding.top}
						which="plot"
					/>
				{/if}

				{#if datum.showCounts}
					{#each b.y_out as count, i (i)}
						{#if count > 0}
							<text
								x={xScale((b.bins[i] + b.binEnds[i]) / 2) + theData.plot.padding.left}
								y={yScale(datum.barHeights[i]) + theData.plot.padding.top - 3}
								text-anchor="middle"
								font-size="10"
								fill="var(--color-text)"
								style="pointer-events: none;">{count}</text
							>
						{/if}
					{/each}
				{/if}
			{/if}
		{/each}

		<!-- Reference lines above the bars, curves and count labels, beneath the legend. -->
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
	</svg>
{/snippet}

{#if which === 'plot'}
	{@render plot(theData)}
{:else if which === 'controls'}
	{@render controls(theData)}
{/if}

<style>
	.cuts-summary {
		font-size: 0.85em;
		color: var(--color-text-muted);
		margin: 0.2rem 0 0;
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
