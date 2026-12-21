<script module>
	import {
		LegendAutoLayout,
		rightOfPlot,
		lineSeriesObstacle
	} from '$lib/components/plotbits/legendAuto.svelte.js';
	import { Column as ColumnClass } from '$lib/core/Column.svelte';
	import { seriesDisplayLabel } from '$lib/components/plotbits/helpers/seriesLabel.js';
	import { displayNameOf } from '$lib/core/columnLabels.js';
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
	import { paddedDomain } from '$lib/plots/axisDomain.js';
	import NumberWithUnits, { numberOrNull } from '$lib/components/inputs/NumberWithUnits.svelte';
	import PaddingControls from '$lib/components/inputs/PaddingControls.svelte';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';

	import Line, { LineClass } from '$lib/components/plotbits/Line.svelte';
	import Points, { PointsClass } from '$lib/components/plotbits/Points.svelte';
	import {
		findNearestY,
		bindAltTooltipToggle
	} from '$lib/components/plotbits/helpers/tooltipHelpers.js';
	import PlotTooltip from '$lib/components/plotbits/PlotTooltip.svelte';
	import { dataSettingsScrollTo } from '$lib/components/views/dataSettingsScroll.js';
	import {
		computeAutocorrelation,
		findAutocorrelationPeak,
		noAutocorrelationPeakNotice,
		correlogramBand,
		correlogramBandMethodOf,
		CORRELOGRAM_BAND_METHODS,
		CORRELOGRAM_BAND_LABELS
	} from '$lib/utils/correlogram.js';
	import { minMaxAcross, max as arrMax } from '$lib/utils/stats.js';
	import { OverlayClass } from '$lib/components/plotbits/Overlay.svelte';
	import {
		overlayExtentOf,
		overlayLegendItems,
		overlaysFromJSON,
		overlaysToJSON
	} from '$lib/components/plotbits/overlayHost.js';

	export const Correlogram_defaultDataInputs = ['time', 'values'];
	export const Correlogram_controlHeaders = ['Properties', 'Data', 'Overlays'];

	class CorrelogramDataclass {
		static descriptors = {
			maxLag: { label: 'Max lag (h)' },
			minLag: { label: 'Min lag (h)' },
			biased: { label: 'Standard ACF (÷N, as R acf / MATLAB autocorr)' },
			showConfidenceBounds: { label: 'Show confidence bounds' },
			confidenceLevel: { label: 'Confidence level', input: 'select', options: [0.95, 0.99] },
			bandMethod: {
				label: 'Band',
				input: 'select',
				options: CORRELOGRAM_BAND_METHODS,
				optionLabels: CORRELOGRAM_BAND_METHODS.map((m) => CORRELOGRAM_BAND_LABELS[m])
			}
		};

		parentPlot = $state();
		x = $state();
		y = $state();
		maxLag = $state(null); // null = auto (half the recording span), otherwise max lag in hours
		minLag = $state(0); // 0 = include lag from 0 (with lag=0 point); otherwise drop lags below this
		// The standard (biased) ACF, every lag divided by N as R acf and MATLAB autocorr do,
		// instead of each lag's own pair count (utils/correlogram.js `normalization`). Off by
		// default, so a saved correlogram draws exactly what it did.
		biased = $state(false);

		line = $state();
		points = $state();
		confidenceLine = $state(); // For confidence bounds

		showConfidenceBounds = $state(true);
		confidenceLevel = $state(0.95); // 95% confidence interval
		// Which significance band (utils/correlogram.js CORRELOGRAM_BAND_METHODS): Bartlett for a
		// new series, the old +/- z / sqrt(N) for one saved before the choice existed.
		bandMethod = $state('bartlett');

		acfData = $derived.by(() => {
			const times = this.x?.hoursSinceStart ?? [];
			const values = this.y?.getData() ?? [];

			// The lag step is the x column's binWidth when it has one (a BinnedData output, an
			// imported bin column). Otherwise null, so computeAutocorrelation takes the MEDIAN
			// sampling interval over the valid times, as the Rhythmicity node's correlogram does
			// (SPEC-10). The mean spacing, (last - first) / (n - 1), is stretched by any recording
			// gap and put every lag slot off the true step (24.456 h against 24.000 h).
			const binSize = this.x?.binWidth ? this.x.binWidth : null;

			return computeAutocorrelation(times, values, binSize, this.maxLag, this.minLag, {
				normalization: this.biased ? 'biased' : 'pairs'
			});
		});

		// The significance band at each lag of acfData (utils/correlogram.js correlogramBand):
		// { upper: number[], lower: number[] }, aligned with acfData.lags.
		confidenceBounds = $derived.by(() => {
			// The +/- z / sqrt(N) band has always counted the y values present (whatever their
			// times); kept, so a saved session draws exactly the band it drew before.
			const nWhite = this.y?.getData()?.filter((v) => !isNaN(v) && v != null).length ?? 0;
			// Bartlett's sum runs over every lag from 1, so a window narrowed by a min lag needs
			// the correlogram from lag 0 as well.
			let full = null;
			if (this.bandMethod === 'bartlett' && this.minLag > 0) {
				const times = this.x?.hoursSinceStart ?? [];
				const values = this.y?.getData() ?? [];
				const binSize = this.x?.binWidth ? this.x.binWidth : null;
				full = computeAutocorrelation(times, values, binSize, this.maxLag, 0, {
					normalization: this.biased ? 'biased' : 'pairs'
				});
			}
			return correlogramBand(this.acfData, {
				method: this.bandMethod,
				level: this.confidenceLevel,
				full,
				nWhite
			});
		});

		// The dominant period of the series: the first substantial positive peak
		// away from lag 0. NOT a plain argmax; see findAutocorrelationPeak in
		// utils/correlogram.js for why lag 0, the antiphase trough and the long-lag
		// repeats all have to be ruled out first.
		// Only a genuine peak counts: the top of the first lobe after the first trough that clears
		// the family-wise white-noise band (computeAutocorrelation's peakLag; ACF_PEAK_BAND),
		// whatever band the plot draws, so the plot, Rhythmicity Analysis and Moving Analysis
		// agree. None: no rhythm.
		peak = $derived.by(() => {
			const { lags, correlations, peakLag, peakCorrelation } = this.acfData;
			if (!lags || !correlations || lags.length < 2) return null;
			return Number.isFinite(peakLag) ? { lag: peakLag, correlation: peakCorrelation } : null;
		});

		// Said in the Data tab when the correlogram has no genuine peak.
		noPeakNotice = $derived.by(() => {
			const { lags } = this.acfData;
			if (!lags || lags.length < 2 || this.peak) return '';
			return noAutocorrelationPeakNotice(lags);
		});

		// The same reading, restricted to the visible x-axis range. The band stays the one of the
		// whole correlogram (its family is every lag computed), the conservative choice.
		visiblePeak = $derived.by(() => {
			const { lags, correlations, peakBound, priorCorrelations } = this.acfData;
			if (!lags || !correlations || lags.length < 2) return null;
			const [xMin, xMax] = this.parentPlot?.laglims ?? [0, Infinity];
			const visLags = [];
			const visCorrs = [];
			const visBound = [];
			// What the correlogram did before the visible range (the peak rule's `prior`).
			const before = [...(priorCorrelations ?? [])];
			for (let i = 0; i < lags.length; i++) {
				if (lags[i] > 0 && lags[i] < xMin) before.push(correlations[i]);
				if (lags[i] >= xMin && lags[i] <= xMax) {
					visLags.push(lags[i]);
					visCorrs.push(correlations[i]);
					visBound.push(peakBound?.[i] ?? NaN);
				}
			}
			const p = findAutocorrelationPeak(visLags, visCorrs, visBound, before);
			return p ? { lag: p.lag, correlation: p.correlation } : null;
		});

		dataWarnings = $derived.by(() => {
			const times = this.x?.hoursSinceStart ?? [];

			if (!times || times.length < 2) return [];

			// What the autocorrelation says about the times it was given (utils/correlogram.js
			// ACF_WARNINGS): a stray time that limited the lags, rows sorted, rows left out.
			const warnings = [...(this.acfData?.warnings ?? [])];

			const validT = times
				.filter((v) => v !== null && v !== undefined && !isNaN(v))
				.sort((a, b) => a - b);

			const nanXCount = times.length - validT.length;
			if (nanXCount > 0) {
				warnings.push(
					`${nanXCount} missing time value${nanXCount > 1 ? 's' : ''} excluded from the autocorrelation.`
				);
			}

			// Check for large gaps — lags coinciding with gaps have few pairs,
			// but the confidence bounds use total n and do not reflect this.
			if (validT.length > 1) {
				const diffs = [];
				for (let i = 1; i < validT.length; i++) diffs.push(validT[i] - validT[i - 1]);
				diffs.sort((a, b) => a - b);
				const medianDt = diffs[Math.floor(diffs.length / 2)];
				const maxGap = diffs[diffs.length - 1];
				if (maxGap > medianDt * 2) {
					warnings.push(
						`Data has gaps up to ${maxGap.toFixed(1)} h (typical interval: ${medianDt.toFixed(2)} h). Lags coinciding with gaps are estimated from few pairs, and the confidence bounds shown assume complete, evenly-spaced data.`
					);
				}
			}

			return warnings;
		});

		constructor(parent, dataIN) {
			this.parentPlot = parent;

			// Accept the PUBLIC PORT name (`time`/`values`) as well as the stored `x`/`y`.
			// The two vocabularies are easy to conflate — a tool that wrote the port names got a
			// silently unwired plot (every refId -1) that then crashed at render. CircularPhase
			// already tolerated both; this makes the whole family consistent.
			const xJSON = dataIN?.x ?? dataIN?.time;
			if (xJSON) {
				this.x = ColumnClass.fromJSON(xJSON);
			} else {
				if (parent.data.length > 0) {
					this.x = new ColumnClass({ refId: parent.data[parent.data.length - 1].x.refId });
				} else {
					this.x = new ColumnClass({ refId: -1 });
				}
			}
			const yJSON = dataIN?.y ?? dataIN?.values;
			if (yJSON) {
				this.y = ColumnClass.fromJSON(yJSON);
			} else {
				this.y = new ColumnClass({ refId: -1 });
			}
			this.line = new LineClass(dataIN?.line, this);
			this.confidenceLine = new LineClass(dataIN?.confidenceLine, this);
			// The DEFAULT must be spelled exactly as the shared dash vocabulary spells it
			// (strokeStyles.js), or the Stroke select has no option to match and falls back
			// to "Other". '5,5' and '5, 5' draw the same dashes but are different strings.
			// A value that came from a saved session is left exactly as saved.
			this.confidenceLine.stroke = dataIN?.confidenceLine?.stroke ?? '5, 5';
			this.confidenceLine.strokeWidth = dataIN?.confidenceLine?.strokeWidth ?? 1;
			this.points = new PointsClass(dataIN?.points, this);
			this.maxLag = dataIN?.maxLag ?? null;
			this.minLag = dataIN?.minLag ?? 0;
			this.biased = dataIN?.biased === true;
			this.showConfidenceBounds = dataIN?.showConfidenceBounds ?? true;
			this.confidenceLevel = dataIN?.confidenceLevel ?? 0.95;
			this.bandMethod = correlogramBandMethodOf(dataIN);
		}

		get displayLabel() {
			return seriesDisplayLabel(this);
		}

		getLegendItem() {
			const item = { label: this.displayLabel, elements: [] };
			if (this.line.draw) {
				item.elements.push({
					type: 'line',
					color: this.line.colour,
					strokeWidth: this.line.strokeWidth,
					stroke: this.line.stroke
				});
			}
			if (this.points.draw) {
				item.elements.push({
					type: 'points',
					color: this.points.colour,
					size: this.points.radius,
					shape: this.points.shape
				});
			}
			// Nothing drawn, nothing to explain.
			if (item.elements.length === 0) return null;
			return item;
		}

		/**
		 * Whether the two confidence-bound lines are actually on the figure.
		 *
		 * BOTH gates matter and they live in different places: the template only
		 * reaches the bound <Line>s when `showConfidenceBounds` is on, and each
		 * <Line> then draws only when its own `draw` flag is set (the "Confidence
		 * Bounds" eye toggle in the Data tab). A legend entry for a line that is
		 * switched off either way would be a swatch for nothing.
		 */
		get confidenceBoundsDrawn() {
			return !!(this.showConfidenceBounds && this.confidenceBounds && this.confidenceLine?.draw);
		}

		/**
		 * The SEPARATE legend entry for the confidence bounds, or null when they
		 * are not drawn. It carries the confidence line's real colour, width and
		 * dash so the swatch matches the bounds on the figure (they are styled
		 * independently of the series line).
		 *
		 * @param {boolean} [nameSeries] prefix the series label, for a plot with
		 *   more than one series where "which bounds?" is a real question.
		 */
		getConfidenceLegendItem(nameSeries = false) {
			if (!this.confidenceBoundsDrawn) return null;
			const pct = Math.round((this.confidenceLevel ?? 0.95) * 100);
			return {
				label: nameSeries ? `${this.displayLabel} ${pct}% bounds` : `${pct}% confidence bounds`,
				elements: [
					{
						type: 'line',
						color: this.confidenceLine.colour,
						strokeWidth: this.confidenceLine.strokeWidth,
						stroke: this.confidenceLine.stroke
					}
				]
			};
		}

		toJSON() {
			return {
				x: this.x,
				y: this.y,
				line: this.line.toJSON(),
				confidenceLine: this.confidenceLine.toJSON(),
				points: this.points.toJSON(),
				maxLag: this.maxLag,
				minLag: this.minLag,
				biased: this.biased,
				showConfidenceBounds: this.showConfidenceBounds,
				confidenceLevel: this.confidenceLevel,
				bandMethod: this.bandMethod
			};
		}

		static fromJSON(json, parent) {
			return new CorrelogramDataclass(parent, {
				// `?? json.time` / `?? json.values`: this re-map runs BEFORE the constructor, so
				// without it the constructor's port-name fallback would never see them.
				x: json.x ?? json.time,
				y: json.y ?? json.values,
				line: LineClass.fromJSON(json.line),
				confidenceLine: LineClass.fromJSON(json.confidenceLine),
				points: PointsClass.fromJSON(json.points),
				maxLag: json.maxLag,
				minLag: json.minLag,
				biased: json.biased,
				showConfidenceBounds: json.showConfidenceBounds,
				confidenceLevel: json.confidenceLevel,
				// Absent on a series saved before the band was a choice: the constructor's
				// correlogramBandMethodOf then keeps +/- z / sqrt(N) for it (it carries
				// showConfidenceBounds), while a new series that names only its columns gets Bartlett.
				bandMethod: json.bandMethod
			});
		}
	}

	export class Correlogramclass {
		// Time (or a number) on x, numbers on y: the Data tab names a time column wired to y or
		// a text column on either input (seriesHealth.js seriesInputKindProblems).
		static rhythmInputs = true;

		// The overlay host contract (components/plotbits/overlayHost.js): reference lines (a
		// vertical line at a 24 h lag, a horizontal correlation threshold) and shaded bands
		// (a lag window, a correlation range). Only the correlation axis widens to fit them; the
		// lag axis follows the computed lags (or the user's range), never a reference mark. The
		// plot's own confidence bounds are unchanged.
		static overlayCapabilities = Object.freeze({
			line: Object.freeze(['vertical', 'horizontal']),
			band: Object.freeze(['vertical', 'horizontal']),
			legend: true,
			xTime: false,
			domain: Object.freeze(['y'])
		});

		static descriptors = {
			padding: { group: 'Padding' },
			laglimsIN: {
				group: 'X-axis (lag)',
				_children: { 0: { label: 'Lag min' }, 1: { label: 'Lag max' } }
			},
			ylimsIN: {
				group: 'Y-axis',
				_children: { 0: { label: 'Correlation min' }, 1: { label: 'Correlation max' } }
			}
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
		// Stored padding belongs to the FIGURE. A view that draws the type smaller needs
		// proportionally less room for it, so `padding` reads back SCALED while a renderBox is
		// set; the raw value is what gets saved. See plots/viewBox.js.
		#padding = $state({ top: 15, right: 20, bottom: 30, left: 50 });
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

		// What a legend must not cover, in px over a w x h plot area: each series' line
		// and points, and its two confidence-bound lines when they are shown.
		legendObstacles(w, h) {
			const xs = scaleLinear().domain([this.laglims[0], this.laglims[1]]).range([0, w]);
			const ys = scaleLinear().domain([this.ylims[0], this.ylims[1]]).range([h, 0]);
			const out = [];
			for (const d of this.data) {
				const lags = d.acfData?.lags ?? [];
				const series = lineSeriesObstacle(lags, d.acfData?.correlations, xs, ys, d.line, d.points);
				if (series) out.push(series);
				if (d.showConfidenceBounds && d.confidenceBounds) {
					for (const level of [d.confidenceBounds.upper, d.confidenceBounds.lower]) {
						const bound = lineSeriesObstacle(lags, level, xs, ys, d.confidenceLine);
						if (bound) out.push(bound);
					}
				}
			}
			return out;
		}

		laglimsIN = $state([null, null]);
		laglims = $derived.by(() => {
			if (this.data.length === 0) return [0, 10];

			let maxLag = 0;
			for (const d of this.data) {
				const m = arrMax(d.acfData.lags);
				if (m != null && m > maxLag) maxLag = m;
			}

			return [
				this.laglimsIN[0] != null ? this.laglimsIN[0] : 0,
				this.laglimsIN[1] != null ? this.laglimsIN[1] : maxLag
			];
		});

		ylimsIN = $state([null, null]);
		ylims = $derived.by(() => {
			if (this.data.length === 0) {
				return [-1, 1];
			}

			const extent = minMaxAcross(this.data.map((d) => d.acfData.correlations));
			// Overlays (reference lines / bands) widen the automatic correlation range so a mark
			// is never silently off-screen; the user's limits below still win. Never the lag axis
			// (overlayCapabilities.domain).
			const ext = overlayExtentOf(this.overlays, 'y');
			const mnRaw = ext ? Math.min(extent.min ?? Infinity, ext[0]) : extent.min;
			const mxRaw = ext ? Math.max(extent.max ?? -Infinity, ext[1]) : extent.max;
			if (mnRaw == null || mxRaw == null) return [-1, 1];

			// Padded but NOT capped at +/-1. The lag-0 autocorrelation is exactly 1, and a cap
			// there put it on the clip edge, cutting off half the stroke; see plots/axisDomain.js.
			const [ymin, ymax] = paddedDomain(mnRaw, mxRaw, { pad: 0.05 });

			return [
				this.ylimsIN[0] != null ? this.ylimsIN[0] : ymin,
				this.ylimsIN[1] != null ? this.ylimsIN[1] : ymax
			];
		});

		xAxis = $state();
		yAxis = $state();
		legend = $state();

		// One entry per drawn series, each followed by its own confidence-bounds
		// entry when those lines are drawn; then every enabled overlay that carries a label.
		getLegendItems = $derived.by(() => {
			const items = [];
			const nameSeries = this.data.length > 1;
			this.data.forEach((d) => {
				const item = d.getLegendItem();
				if (item) items.push(item);
				const bounds = d.getConfidenceLegendItem(nameSeries);
				if (bounds) items.push(bounds);
			});
			items.push(...overlayLegendItems(this.overlays));
			return items;
		});

		// ---- overlay host (components/plotbits/overlayHost.js) ----------------------------
		// Reference lines and shaded bands, in draw order.
		overlays = $state([]);
		// The plot's own axes: lag on x, correlation on y (the scales the series are drawn with).
		overlayXScale = $derived(
			scaleLinear().domain([this.laglims[0], this.laglims[1]]).range([0, this.plotwidth])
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

		/** The draw context every overlay's geometry() takes (the visible lag range). */
		overlayContext() {
			return {
				xDomainMin: this.laglims[0],
				xDomainMax: this.laglims[1],
				xAnchorMin: this.laglims[0],
				xIsTime: false
			};
		}

		/** A band's default fill never reads it (no ribbon here); kept for the contract. */
		overlaySeriesColour() {
			return this.data[0]?.line?.colour ?? null;
		}

		/** The remedy an Overlays-tab block offers when its mark is outside the visible range. */
		overlayRangeHint(axis) {
			if (axis === 'x') {
				return 'Overlays do not widen the lag axis; set its range in Properties.';
			}
			return this.ylimsIN[0] != null || this.ylimsIN[1] != null
				? 'The correlation axis has fixed limits; reset them in Properties to fit it.'
				: null;
		}

		constructor(parent, dataIN) {
			this.parentBox = parent;
			// Default OFF: every saved session already contains correlograms, so a
			// legend that switched itself on at load would silently change a figure
			// the user had finished with. See LegendClass.withDefaults.
			this.legend = LegendClass.withDefaults(dataIN?.legend, { show: false });
			this.xAxis = AxisClass.withDefaults(dataIN?.xAxis, { label: 'Lag (h)' });
			this.yAxis = AxisClass.withDefaults(dataIN?.yAxis, { label: 'Autocorrelation' });
			if (dataIN) {
				this.addData(dataIN);
			}
		}

		getAutoScaleValues() {
			let axisWidths = { left: null, right: null, top: null, bottom: null };

			const plotElem = document.getElementById('plot' + this.parentBox.id);
			if (!plotElem) return axisWidths;

			// getBoundingClientRect() is in SCREEN pixels, magnified by the canvas
			// zoom (the plot renders inside a CSS scale() transform). Padding is in
			// SVG user units, so divide the measured deltas back out by the effective
			// scale — otherwise padding grows with zoom and jumps when re-measured at
			// a different zoom (e.g. when the control panel opens). See Scatterplot.
			const scale =
				Number(plotElem.getAttribute('width')) > 0
					? plotElem.getBoundingClientRect().width / Number(plotElem.getAttribute('width'))
					: 1;

			const allLeftAxes = plotElem.getElementsByClassName('axis-left');
			if (allLeftAxes && allLeftAxes.length > 0) {
				let leftMost = 0;
				let leftAxisWhole = allLeftAxes[0].getBoundingClientRect().left;
				for (let i = 1; i < allLeftAxes.length; i++) {
					if (allLeftAxes[i].getBoundingClientRect().left < leftAxisWhole) {
						leftMost = i;
						leftAxisWhole = allLeftAxes[i].getBoundingClientRect().left;
					}
				}
				// Domain line may be absent during axis re-mount (see #key in Axis.svelte)
				const domain = allLeftAxes[leftMost].getElementsByClassName('domain')[0];
				if (domain) {
					const leftAxisLine = domain.getBoundingClientRect().left;
					axisWidths.left = Math.round((leftAxisLine - leftAxisWhole) / scale + 6);
				}
			}

			const allRightAxes = plotElem.getElementsByClassName('axis-right');
			if (allRightAxes && allRightAxes.length > 0) {
				let rightMost = 0;
				let rightAxisWhole = allRightAxes[0].getBoundingClientRect().right;
				for (let i = 1; i < allRightAxes.length; i++) {
					if (allRightAxes[i].getBoundingClientRect().right > rightAxisWhole) {
						rightMost = i;
						rightAxisWhole = allRightAxes[i].getBoundingClientRect().right;
					}
				}
				const domain = allRightAxes[rightMost].getElementsByClassName('domain')[0];
				if (domain) {
					const rightAxisLine = domain.getBoundingClientRect().right;
					axisWidths.right = Math.round((rightAxisWhole - rightAxisLine) / scale + 6);
				}
			}

			const allTopAxes = plotElem.getElementsByClassName('axis-top');
			if (allTopAxes && allTopAxes.length > 0) {
				let topMost = 0;
				let topAxisWhole = allTopAxes[0].getBoundingClientRect().top;
				for (let i = 1; i < allTopAxes.length; i++) {
					if (allTopAxes[i].getBoundingClientRect().top < topAxisWhole) {
						topMost = i;
						topAxisWhole = allTopAxes[i].getBoundingClientRect().top;
					}
				}
				const domain = allTopAxes[topMost].getElementsByClassName('domain')[0];
				if (domain) {
					const topAxisLine = domain.getBoundingClientRect().top;
					axisWidths.top = Math.round((topAxisLine - topAxisWhole) / scale + 6);
				}
			}

			const allBottomAxes = plotElem.getElementsByClassName('axis-bottom');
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
			if (Object.keys(dataIN).includes('time')) {
				const temp = { x: { refId: dataIN.time.refId }, y: { refId: dataIN.values.refId } };
				dataIN = structuredClone(temp);
			}
			const datum = new CorrelogramDataclass(this, dataIN);
			this.data.push(datum);
		}

		removeData(idx) {
			this.data.splice(idx, 1);
		}

		getDownloadData() {
			const headers = ['DataSeries', 'Lag (hours)', 'Autocorrelation'];
			const rows = [];
			this.data.forEach((datum, d) => {
				const acf = datum.acfData;
				for (let i = 0; i < acf.lags.length; i++) {
					// An empty lag slot is NaN (missing, see utils/correlogram.js rule 4): a blank
					// cell, not the text "NaN".
					const r = acf.correlations[i];
					rows.push([d, acf.lags[i], Number.isFinite(r) ? r : null]);
				}
			});
			return { headers, rows };
		}

		toJSON() {
			return {
				laglimsIN: this.laglimsIN,
				ylimsIN: this.ylimsIN,
				padding: this.#padding,
				...(this.paddingAuto ? { paddingAuto: { ...this.paddingAuto } } : {}),
				xAxis: this.xAxis.toJSON(),
				yAxis: this.yAxis.toJSON(),
				legend: this.legend.toJSON(),
				data: this.data,
				overlays: overlaysToJSON(this.overlays)
			};
		}

		static fromJSON(parent, json) {
			if (!json) {
				return new Correlogramclass(parent, null);
			}

			const correlogram = new Correlogramclass(parent, null);
			// The final `?? correlogram.padding` matters: the first two are both JSON fields
			// (paddingIN is the legacy name), so an inner carrying NEITHER — which is what
			// Quick-Plot and the NL emitter write — still landed `undefined` on the default and
			// threw at render.
			correlogram.padding = json.padding ?? json.paddingIN ?? correlogram.padding;
			correlogram.paddingAuto = json.paddingAuto ?? null;
			correlogram.laglimsIN = json.laglimsIN || [null, null];
			correlogram.ylimsIN = json.ylimsIN ?? correlogram.ylimsIN;
			// withDefaults, not fromJSON: a session saved before the correlogram had a
			// legend carries no `legend` key at all, and must stay legend-less.
			correlogram.legend = LegendClass.withDefaults(json.legend, { show: false });

			// Support both new AxisClass format and old individual properties
			if (json.xAxis) {
				correlogram.xAxis = AxisClass.fromJSON(json.xAxis);
			} else {
				correlogram.xAxis = new AxisClass({
					label: 'Lag (h)',
					gridlines: json.xgridlines ?? true
				});
			}
			if (json.yAxis) {
				correlogram.yAxis = AxisClass.fromJSON(json.yAxis);
			} else {
				correlogram.yAxis = new AxisClass({
					label: 'Autocorrelation',
					gridlines: json.ygridlines ?? true
				});
			}

			if (json.data) {
				correlogram.data = json.data.map((d) => CorrelogramDataclass.fromJSON(d, correlogram));
			} else if (json.dataIn) {
				// Creation-time hint: wire raw column refs via the live addData path so
				// undo/redo of a brand-new plot replays its data wiring (see addPlot op).
				correlogram.addData(json.dataIn);
			}
			// After the series, as on every host. A session saved before the correlogram had
			// overlays carries none.
			overlaysFromJSON(correlogram, json);
			return correlogram;
		}
	}

	export const definition = {
		defaultDataInputs: Correlogram_defaultDataInputs,
		controlHeaders: Correlogram_controlHeaders,
		plotClass: Correlogramclass
	};
</script>

<script>
	import { appState } from '$lib/core/core.svelte';
	import { untrack } from 'svelte';
	import { flip } from 'svelte/animate';
	import { slide } from 'svelte/transition';
	import { tick } from 'svelte';

	import Icon from '$lib/icons/Icon.svelte';
	import SeriesBlockHeader from '$lib/components/plotbits/SeriesBlockHeader.svelte';
	import DataAddHeader from '$lib/components/plotbits/DataAddHeader.svelte';
	import { tooltip as attachTooltip } from '$lib/utils/tooltip.js';
	import StoreValueButton from '$lib/components/inputs/StoreValueButton.svelte';
	import { storedValueNames } from '$lib/core/storedValueNames.js';
	import { provideStoredValueOwner } from '$lib/core/storedValueClaims.js';
	import PlotBrush from '$lib/components/plotbits/PlotBrush.svelte';
	import Legend, { LegendClass } from '$lib/components/plotbits/Legend.svelte';
	import { createPlotZoom } from '$lib/plots/plotZoomController.js';
	import { getZoomAdapter } from '$lib/plots/zoomAdapters.js';
	import { usePlotMetricOutputs, ownsPlotMetrics } from '$lib/plots/plotMetricOutputs.svelte.js';
	import OverlayLayers from '$lib/components/plotbits/OverlayLayers.svelte';
	import OverlaysTab from '$lib/components/plotbits/OverlaysTab.svelte';

	let { theData, which, brushable = false, zoomMode = false } = $props();
	// Prefix for the ids that tie each series row's label to its column picker.
	const labelUid = $props.id();
	// Every stored-value button here is one entry per plot, however many copies are
	// mounted: see storedValueClaims.js.
	provideStoredValueOwner('plot', () => theData?.parentBox?.id);

	// Keep the plot's metric output columns (peak_lag / peak_correlation ports)
	// reconciled + written from the stats this component already computes. The
	// heavy acfData derived is memoised — the template computes it anyway.
	usePlotMetricOutputs(
		() => theData,
		() => ownsPlotMetrics(which)
	);

	// Brush + wheel zoom (shared controller + per-plot adapter). Mirrors Scatterplot.
	let svgEl = $state(null);
	const zoomCtl = createPlotZoom(() => ({
		plot: theData,
		brushable,
		zoomMode,
		svgEl,
		adapter: getZoomAdapter(theData)
	}));

	let tooltip = $state({ visible: false, x: 0, y: 0, content: '' });
	const handleTooltip = bindAltTooltipToggle(
		() => tooltip,
		(v) => {
			tooltip = v;
		}
	);

	let correlogramSiblings = $derived.by(() => {
		if (which !== 'plot' || !theData?.plot?.data) return [];
		return theData.plot.data
			.filter((d) => d.acfData?.lags?.length > 0 && d.acfData?.correlations?.length > 0)
			.map((d) => ({
				label: displayNameOf(d.y) || '',
				colour: d.line?.colour || d.points?.colour || 'black',
				findYAt: (x) => findNearestY(d.acfData.lags, d.acfData.correlations, x)
			}));
	});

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
		theData.plot.laglims;
		return untrack(() => autoPadWhenDrawn(theData.plot));
	});

	$effect(() => {
		if (which == 'controls') {
			theData.yAxis.label;
			theData.xAxis.label;
			theData.ylims;
			theData.laglims;
			theData.autoScalePadding('all');
		}
	});
</script>

{#snippet controls(theData)}
	{#if appState.currentControlTab === 'properties'}
		<div class="div-line"></div>

		<!-- First in Properties, as on every other plot that has a legend. It was at the
		     very bottom here, below the axis controls, so the one control a user goes
		     looking for by name was the one in a different place. -->
		<Legend
			legendData={theData.legend}
			figureStyle={theData.parentBox?.style}
			canPlaceOutside={theData.legendLayout.canPlaceOutside}
			which="controls"
		/>

		<PaddingControls
			bind:padding={theData.figurePadding}
			auto={theData.renderBox ? null : theData.getAutoScaleValues()}
			onReset={(side) => theData.autoScalePadding(side)}
		/>

		<div class="div-line"></div>

		<Axis axisData={theData.yAxis} which="controls" title="Y-axis (correlation)">
			{#snippet tools()}
				<button
					class="icon"
					type="button"
					aria-label="Reset the correlation axis to auto range"
					onclick={() => (theData.ylimsIN = [null, null])}
					{@attach attachTooltip('Reset the correlation axis to auto range')}
				>
					<Icon name="reset" width={14} height={14} className="control-component-title-icon" />
				</button>
			{/snippet}

			<div class="control-input-horizontal">
				<ControlInput label="Min">
					<NumberWithUnits
						nullable
						min="-1"
						max="1"
						step="0.1"
						value={theData.ylimsIN[0] != null ? theData.ylimsIN[0] : theData.ylims[0]}
						onInput={(val) => {
							theData.ylimsIN[0] = numberOrNull(val);
						}}
					/>
				</ControlInput>

				<ControlInput label="Max">
					<NumberWithUnits
						nullable
						min="-1"
						max="1"
						step="0.1"
						value={theData.ylimsIN[1] != null ? theData.ylimsIN[1] : theData.ylims[1]}
						onInput={(val) => {
							theData.ylimsIN[1] = numberOrNull(val);
						}}
					/>
				</ControlInput>
			</div>
		</Axis>

		<Axis axisData={theData.xAxis} which="controls" title="X-axis (lag)">
			{#snippet tools()}
				<button
					class="icon"
					type="button"
					aria-label="Reset the lag axis to auto range"
					onclick={() => (theData.laglimsIN = [null, null])}
					{@attach attachTooltip('Reset the lag axis to auto range')}
				>
					<Icon name="reset" width={14} height={14} className="control-component-title-icon" />
				</button>
			{/snippet}

			<div class="control-input-horizontal">
				<ControlInput label="Min">
					<NumberWithUnits
						nullable
						min="0"
						step="1"
						value={theData.laglimsIN[0] != null ? theData.laglimsIN[0] : theData.laglims[0]}
						onInput={(val) => {
							theData.laglimsIN[0] = numberOrNull(val);
						}}
					/>
				</ControlInput>

				<ControlInput label="Max">
					<NumberWithUnits
						nullable
						step="1"
						value={theData.laglimsIN[1] != null ? theData.laglimsIN[1] : theData.laglims[1]}
						onInput={(val) => {
							theData.laglimsIN[1] = numberOrNull(val);
						}}
					/>
				</ControlInput>
			</div>
		</Axis>
	{:else if appState.currentControlTab === 'overlays'}
		<OverlaysTab inner={theData} />
	{:else if appState.currentControlTab === 'data'}
		<div id="dataSettings">
			<DataAddHeader
				count={theData.data.length}
				onadd={async () => {
					theData.addData({
						x: null,
						y: { refId: -1 }
					});
					await tick();
					dataSettingsScrollTo('bottom');
				}}
			/>

			<div class="control-data-container">
				{#each theData.data as datum, i (datum.x.id + '-' + datum.y.id)}
					<div
						class="dataBlock"
						animate:flip={{ duration: 500 }}
						in:slide={{ duration: 500, axis: 'y' }}
						out:slide={{ duration: 500, axis: 'y' }}
					>
						<SeriesBlockHeader inner={theData} {datum} index={i} editable={false} />

						<div class="control-data">
							<ControlInput label="Time (x)" associate={false} id="{labelUid}-x-{datum.x.id}"
							></ControlInput>
							<Column labelledby="{labelUid}-x-{datum.x.id}" col={datum.x} canChange={true} />
						</div>

						<div class="control-data">
							<ControlInput label="Values (y)" associate={false} id="{labelUid}-y-{datum.y.id}"
							></ControlInput>
							<Column labelledby="{labelUid}-y-{datum.y.id}" col={datum.y} canChange={true} />
						</div>

						<!--
						<div class="control-input">
							<p>Max Lag (h)</p>
							<div style="display: flex; align-items: center; gap: 8px;">
								<NumberWithUnits
									min="1"
									step="1"
									placeholder="Auto (half the span)"
									value={datum.maxLag}
									onInput={(val) => {
										datum.maxLag = val ? parseFloat(val) : null;
									}}
									style="flex: 1;"
								/>
								{#if datum.maxLag != null}
									<button class="icon" onclick={() => (datum.maxLag = null)} title="Reset to auto">
										<Icon name="reset" width={14} height={14} />
									</button>
								{/if}
							</div>
							<p style="font-size: 0.8em; opacity: 0.7; margin-top: 4px;">
								{datum.acfData.lags.length} lag points
							</p>
						</div>
						-->

						{#if datum.dataWarnings && datum.dataWarnings.length > 0}
							<div class="data-warning">
								{#each datum.dataWarnings as warning, w (w)}
									<p>⚠ {warning}</p>
								{/each}
							</div>
						{/if}

						{#if datum.visiblePeak}
							<p>
								<strong>Peak lag: {datum.visiblePeak.lag.toFixed(2)} h</strong>
								<StoreValueButton
									label="Peak lag"
									getter={() => datum.visiblePeak?.lag}
									{...storedValueNames('correlogram_peak_lag', datum.y, { fallback: 'data' + i })}
									source="Correlogram"
								/>
							</p>
							<p>
								<strong>Peak correlation: {datum.visiblePeak.correlation.toFixed(3)}</strong>
								<StoreValueButton
									label="Peak correlation"
									getter={() => datum.visiblePeak?.correlation}
									{...storedValueNames('correlogram_peak_correlation', datum.y, {
										fallback: 'data' + i
									})}
									source="Correlogram"
								/>
							</p>
							{#if datum.peak && Math.abs(datum.visiblePeak.lag - datum.peak.lag) > 0.001}
								<div class="data-warning">
									<p>
										⚠ Overall peak at {datum.peak.lag.toFixed(2)} h is outside the displayed range
									</p>
								</div>
							{/if}
						{:else if datum.peak}
							<p>
								<strong>Peak lag: {datum.peak.lag.toFixed(2)} h</strong>
								<StoreValueButton
									label="Peak lag"
									getter={() => datum.peak?.lag}
									{...storedValueNames('correlogram_peak_lag', datum.y, { fallback: 'data' + i })}
									source="Correlogram"
								/>
							</p>
							<p>
								<strong>Peak correlation: {datum.peak.correlation.toFixed(3)}</strong>
								<StoreValueButton
									label="Peak correlation"
									getter={() => datum.peak?.correlation}
									{...storedValueNames('correlogram_peak_correlation', datum.y, {
										fallback: 'data' + i
									})}
									source="Correlogram"
								/>
							</p>
						{:else if datum.noPeakNotice}
							<div class="data-warning" data-testid="correlogram-no-peak">
								<p>⚠ {datum.noPeakNotice}</p>
							</div>
						{/if}

						<ControlInput label="Standard ACF (÷N, as R acf / MATLAB autocorr)">
							<input type="checkbox" bind:checked={datum.biased} />
						</ControlInput>

						<Line lineData={datum.line} which="controls" title="Line" />
						<Points pointsData={datum.points} which="controls" />

						<Line lineData={datum.confidenceLine} which="controls" title="Confidence bounds" />
						{#if datum.confidenceLine.draw}
							<ControlInput label="Confidence level">
								<select bind:value={datum.confidenceLevel}>
									<option value={0.95}>95%</option>
									<option value={0.99}>99%</option>
								</select>
							</ControlInput>
							<ControlInput label="Band">
								<select bind:value={datum.bandMethod}>
									{#each CORRELOGRAM_BAND_METHODS as m (m)}
										<option value={m}>{CORRELOGRAM_BAND_LABELS[m]}</option>
									{/each}
								</select>
							</ControlInput>
						{/if}

						<div class="div-line"></div>
					</div>
				{/each}
			</div>
		</div>
	{/if}
{/snippet}

{#snippet plot(theData)}
	<svg
		bind:this={svgEl}
		id={'plot' + theData.plot.parentBox.id}
		width={theData.plot.viewWidth}
		height={theData.plot.viewHeight}
		viewBox="0 0 {theData.plot.viewWidth} {theData.plot.viewHeight}"
		style="background: var(--surface-card); position: absolute;{brushable && zoomMode
			? ' cursor: crosshair;'
			: ''}"
		ontooltip={handleTooltip}
		onwheel={brushable ? zoomCtl.handleWheelZoom : null}
	>
		<!-- Y Axis -->
		<Axis
			figureStyle={theData.plot.viewStyle}
			height={theData.plot.plotheight}
			width={theData.plot.plotwidth}
			scale={scaleLinear()
				.domain([theData.plot.ylims[0], theData.plot.ylims[1]])
				.range([theData.plot.plotheight, 0])}
			position="left"
			plotPadding={theData.plot.padding}
			axisData={theData.plot.yAxis}
			which="plot"
		/>

		<!-- X Axis -->
		<Axis
			figureStyle={theData.plot.viewStyle}
			height={theData.plot.plotheight}
			width={theData.plot.plotwidth}
			scale={scaleLinear()
				.domain([theData.plot.laglims[0], theData.plot.laglims[1]])
				.range([0, theData.plot.plotwidth])}
			position="bottom"
			plotPadding={theData.plot.padding}
			axisData={theData.plot.xAxis}
			which="plot"
		/>

		<!-- Shaded bands beneath the zero line, the series and the confidence bounds. -->
		<OverlayLayers inner={theData.plot} layer="bands" />

		<!-- Zero line -->
		{#if theData.plot.data.length > 0 && theData.plot.ylims[0] <= 0 && theData.plot.ylims[1] >= 0}
			<line
				x1={theData.plot.padding.left}
				y1={scaleLinear()
					.domain([theData.plot.ylims[0], theData.plot.ylims[1]])
					.range([theData.plot.plotheight, 0])(0) + theData.plot.padding.top}
				x2={theData.plot.padding.left + theData.plot.plotwidth}
				y2={scaleLinear()
					.domain([theData.plot.ylims[0], theData.plot.ylims[1]])
					.range([theData.plot.plotheight, 0])(0) + theData.plot.padding.top}
				stroke="var(--color-text-muted)"
				stroke-width="1"
				stroke-dasharray="4 2"
				opacity="0.5"
			/>
		{/if}

		<!-- Plot data -->
		{#each theData.plot.data as datum, di (di)}
			<!-- Autocorrelation line and points -->
			<Line
				lineData={datum.line}
				x={datum.acfData.lags}
				y={datum.acfData.correlations}
				xscale={scaleLinear()
					.domain([theData.plot.laglims[0], theData.plot.laglims[1]])
					.range([0, theData.plot.plotwidth])}
				yscale={scaleLinear()
					.domain([theData.plot.ylims[0], theData.plot.ylims[1]])
					.range([theData.plot.plotheight, 0])}
				yoffset={theData.plot.padding.top}
				xoffset={theData.plot.padding.left}
				tooltip={true}
				dataLabel={displayNameOf(datum.y) || ''}
				dataColour={datum.line.colour}
				xLabel={theData.plot.xAxis.label || 'Lag (h)'}
				yLabel={theData.plot.yAxis.label || 'Autocorrelation'}
				siblings={correlogramSiblings}
				which="plot"
			/>
			<Points
				pointsData={datum.points}
				x={datum.acfData.lags}
				y={datum.acfData.correlations}
				xscale={scaleLinear()
					.domain([theData.plot.laglims[0], theData.plot.laglims[1]])
					.range([0, theData.plot.plotwidth])}
				yscale={scaleLinear()
					.domain([theData.plot.ylims[0], theData.plot.ylims[1]])
					.range([theData.plot.plotheight, 0])}
				yoffset={theData.plot.padding.top}
				xoffset={theData.plot.padding.left}
				tooltip={true}
				dataLabel={displayNameOf(datum.y) || ''}
				dataColour={datum.points.colour}
				xLabel={theData.plot.xAxis.label || 'Lag (h)'}
				yLabel={theData.plot.yAxis.label || 'Autocorrelation'}
				siblings={correlogramSiblings}
				which="plot"
			/>

			<!-- Confidence bounds -->
			{#if datum.showConfidenceBounds && datum.confidenceBounds}
				{@const upperBound = datum.confidenceBounds.upper}
				{@const lowerBound = datum.confidenceBounds.lower}

				<!-- Upper confidence bound -->
				<Line
					lineData={datum.confidenceLine}
					x={datum.acfData.lags}
					y={upperBound}
					xscale={scaleLinear()
						.domain([theData.plot.laglims[0], theData.plot.laglims[1]])
						.range([0, theData.plot.plotwidth])}
					yscale={scaleLinear()
						.domain([theData.plot.ylims[0], theData.plot.ylims[1]])
						.range([theData.plot.plotheight, 0])}
					yoffset={theData.plot.padding.top}
					xoffset={theData.plot.padding.left}
					which="plot"
				/>

				<!-- Lower confidence bound -->
				<Line
					lineData={datum.confidenceLine}
					x={datum.acfData.lags}
					y={lowerBound}
					xscale={scaleLinear()
						.domain([theData.plot.laglims[0], theData.plot.laglims[1]])
						.range([0, theData.plot.plotwidth])}
					yscale={scaleLinear()
						.domain([theData.plot.ylims[0], theData.plot.ylims[1]])
						.range([theData.plot.plotheight, 0])}
					yoffset={theData.plot.padding.top}
					xoffset={theData.plot.padding.left}
					which="plot"
				/>
			{/if}
		{/each}

		<!-- Reference lines above the series and confidence bounds, beneath the legend. -->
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

		<!-- Brush-zoom overlay (Zoom mode or Shift+drag); box renders above the data. -->
		{#if brushable}
			<g style="transform: translate({theData.plot.padding.left}px, {theData.plot.padding.top}px);">
				<PlotBrush
					{svgEl}
					{zoomMode}
					padding={theData.plot.padding}
					plotwidth={theData.plot.plotwidth}
					plotheight={theData.plot.plotheight}
					onZoom={zoomCtl.applyBrushZoom}
					onReset={zoomCtl.resetZoom}
				/>
			</g>
		{/if}
	</svg>

	<PlotTooltip visible={tooltip.visible} x={tooltip.x} y={tooltip.y} content={tooltip.content} />
{/snippet}

{#if which === 'plot'}
	{@render plot(theData)}
{:else if which === 'controls'}
	{@render controls(theData)}
{/if}
