<script module>
	import { autoSeriesColour, pickedColour } from '$lib/plots/autoSeriesColour.js';
	// @ts-nocheck

	import Column from '$lib/core/Column.svelte';
	import { viewFontScale, viewStyleFor } from '$lib/plots/viewBox.js';
	import { resolveStyle } from '$lib/plots/figureStyle.js';
	import Hist from '$lib/components/plotbits/Hist.svelte';
	import { keepSameBins, cachedRowBins } from './stableBins.js';
	import { timeBinLeadHours } from '$lib/core/binColumn.js';
	import { timeOriginMs } from '$lib/utils/phaseReference.js';
	import Axis, { AxisClass } from '$lib/components/plotbits/Axis.svelte';

	import { Column as ColumnClass } from '$lib/core/Column.svelte';
	import ColourPicker from '$lib/components/inputs/ColourPicker.svelte';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import SeriesBlockHeader from '$lib/components/plotbits/SeriesBlockHeader.svelte';
	import DataAddHeader from '$lib/components/plotbits/DataAddHeader.svelte';
	import BlockAdd from '$lib/components/plotbits/BlockAdd.svelte';
	import { seriesDisplayLabel } from '$lib/components/plotbits/helpers/seriesLabel.js';
	import PhaseMarker, { PhaseMarkerClass } from './PhaseMarker.svelte';
	import LightBand, { LightBandClass } from './LightBand.svelte';
	import Annotation, { AnnotationClass } from './Annotation.svelte';
	import MarkerRuleBlock from './MarkerRuleBlock.svelte';
	import { rulesFromJSON, ruleIdNumber, reconcileRuleInstances } from './markerRules.svelte.js';
	import { addNotification } from '$lib/core/notifications.svelte.js';
	import {
		detachRecorded,
		reattachRecorded,
		promoteRecorded,
		matchingBlocks,
		canReattach
	} from './markerRuleActions.js';

	import { scaleLinear } from 'd3-scale';
	import { LegendAutoLayout, rightOfPlot } from '$lib/components/plotbits/legendAuto.svelte.js';
	import { makeSeqArray, max, min } from '$lib/components/plotbits/helpers/wrangleData';
	import NumberWithUnits from '$lib/components/inputs/NumberWithUnits.svelte';
	import { dataSettingsScrollTo } from '$lib/components/views/dataSettingsScroll.js';

	import Icon from '$lib/icons/Icon.svelte';
	import { tooltip as attachTooltip } from '$lib/utils/tooltip.js';
	import {
		colormapRGB,
		normaliseTo01,
		COLORMAP_LABELS,
		DEFAULT_COLORMAP
	} from '$lib/components/plotbits/colormaps.js';
	import { rowGeometry, MAX_ACTOGRAM_ROWS } from './rowHeight.js';
	import { rasterizeRows, rasterImageURI, parseColour } from './actogramRaster.js';
	import { core } from '$lib/core/core.svelte.js';
	import { columnClock, clockDstChanges } from '$lib/core/columnTimeZone.js';
	import { wallClockDayjs, zoneLabel, zoneStartOfDay } from '$lib/utils/time/zones.js';
	import { actogramMixedZonesNote } from '$lib/utils/time/zoneNotes.js';
	import { actogramDstNote } from '$lib/utils/time/dstNotes.js';
	import {
		rowLabelText,
		rowLabelGutter as computeRowLabelGutter,
		rowLabelFontPx,
		labelledRows,
		migrateRowLabels,
		DEFAULT_DATE_FORMAT
	} from '$lib/plots/Actogram/rowLabels.js';
	import { actogramAxisTitles } from '$lib/plots/newPlotDefaults.js';

	export const Actogram_defaultDataInputs = ['time', 'values'];
	// Overlays: what is drawn over the rows for the whole plot (light bands, annotations, marker
	// rules), in one tab named as on the other plots (UI-12). Data holds the series, each block
	// with its own markers and lines (the rules' instances and the series' own blocks).
	export const Actogram_controlHeaders = ['Properties', 'Data', 'Overlays'];

	function getNdataByPeriods(dataIN, from, to, period) {
		const byPeriod = [];

		for (let p = from; p < to; p++) {
			if (dataIN[p]) {
				const offset = from * period;
				// Loop rather than push(...): one spread argument per sample overflows the
				// call stack for densely sampled periods.
				for (const d of dataIN[p]) byPeriod.push(d - offset);
			}
		}
		return byPeriod;
	}

	class ActogramDataclass {
		static descriptors = {
			draw: { label: 'Visible' }
		};

		parentPlot = $state();
		x = $state();
		y = $state();
		draw = $state();
		label = $state();

		binSize = $derived.by(() => {
			// Step size between x values. Scan for the first and last non-null
			// entries so a filter that nulls either endpoint doesn't collapse
			// binSize to 0 (or flip it negative) — which would make bars invisible.
			const hss = this.x.hoursSinceStart;
			if (!hss || hss.length <= 1) return 0;
			let first = -1;
			let last = -1;
			for (let i = 0; i < hss.length; i++) {
				if (hss[i] != null && !isNaN(hss[i])) {
					if (first === -1) first = i;
					last = i;
				}
			}
			if (first === -1 || last === first) return 0;
			return (hss[last] - hss[first]) / (last - first);
		});

		// The user's pick, or null while automatic (autoSeriesColour.js): read at draw time, so
		// the column's appearance-map colour applies, and saved as null.
		#explicitColour = $state(null);
		get colour() {
			return autoSeriesColour(this, this.#explicitColour);
		}
		set colour(v) {
			this.#explicitColour = pickedColour(v);
		}

		offset = $derived.by(() => {
			if (this.x?.getData()) {
				if (this.x.type == 'time') {
					// From hour 0 of hoursSinceStart (the minimum time; the first bin's start for
					// a column of bin centres), so the two cancel in `allBins`.
					return (this.parentPlot?.startTime - timeOriginMs(this.x)) / 3600000;
				} else if (this.x.type === 'bin') {
					// Read raw bin-start directly from rawData, bypassing getData()'s +binWidth/2 centering.
					const rawDataKey = this.x.data ?? this.x.refColumn?.data;
					const rawBinStart0 = rawDataKey != null ? (core.rawData.get(rawDataKey)?.[0] ?? 0) : 0;
					const originMs = this.x?.originTime_ms ?? this.parentPlot?.startTime;
					const timeOfDayShift = (this.parentPlot?.startTime - originMs) / 3600000;
					return -rawBinStart0 + timeOfDayShift;
				} else {
					return -min(this.x?.getData());
				}
			} else {
				return 0;
			}
		});

		// Keep dataByDays for compatibility (used by phase markers and y-limits)
		dataByDays = $derived.by(() => {
			const tempx = this.x.hoursSinceStart ?? [];
			const tempy = this.y.getData() ?? [];
			const xByPeriod = {};
			const yByPeriod = {};
			const offset = this.offset ?? 0;
			const period = this.parentPlot?.periodHrs ?? 24;

			for (let i = 0; i < tempx.length; i++) {
				const p = Math.floor((tempx[i] - offset) / period);
				if (
					p >= 0 &&
					!isNaN(tempx[i]) &&
					!isNaN(tempy[i]) &&
					tempy[i] != null &&
					tempx[i] != null
				) {
					xByPeriod[p] ||= [];
					yByPeriod[p] ||= [];
					xByPeriod[p].push(tempx[i] - offset);
					yByPeriod[p].push(tempy[i]);
				}
			}

			return { xByPeriod, yByPeriod };
		});

		// New: Calculate bins with their actual boundaries
		// The previous allBins, so a re-derive with the same values returns the SAME array
		// (see stableBins.js; review ROB-9). Plain field: written only inside the derive.
		#prevBins = null;
		allBins = $derived.by(() => {
			const tempx = this.x.hoursSinceStart ?? [];
			const tempy = this.y.getData() ?? [];
			const bins = [];
			const offset = this.offset ?? 0;
			const lead = timeBinLeadHours(this.x);

			for (let i = 0; i < tempx.length; i++) {
				if (isNaN(tempx[i]) || isNaN(tempy[i]) || tempy[i] == null || tempx[i] == null) {
					continue;
				}

				// Calculate bin boundaries using left-edge alignment:
				// each bar starts at the data point / bin-start position and spans forward by one step.
				// This ensures raw-time and binned-column bars are perfectly aligned.
				let binStart, binEnd;

				if (this.x.binWidth) {
					// Bin-aware path: works for type='bin' and for time-typed outputs
					// (e.g. BinnedData/MovingAnalysis) that carry binWidth metadata. A 'bin'
					// column's hoursSinceStart counts from its first bin, so it is start-based;
					// a time column of bin CENTRES (Bin Data on a time x, core/binColumn.js)
					// is half a width past its bin's start, which `lead` takes off, so the bar
					// still covers [start, start + width).
					binStart = tempx[i] - lead;
					binEnd = binStart + this.x.binWidth;
				} else {
					binStart = tempx[i];
					binEnd = tempx[i] + this.binSize;
				}

				bins.push({
					start: binStart - offset,
					end: binEnd - offset,
					y: tempy[i]
				});
			}

			// Same values as last time: hand back the same array so nothing downstream
			// (binsByPeriod, every row's bars) re-runs.
			this.#prevBins = keepSameBins(this.#prevBins, bins);
			return this.#prevBins;
		});

		// New: Split bins by period, creating segments where bins cross period boundaries
		binsByPeriod = $derived.by(() => {
			const period = this.parentPlot?.periodHrs ?? 24;
			const periodBins = {};

			for (const bin of this.allBins) {
				const startPeriod = Math.floor(bin.start / period);
				const endPeriod = Math.floor(bin.end / period);

				// Skip bins that end before period 0
				if (endPeriod < 0) continue;

				if (startPeriod === endPeriod && startPeriod >= 0) {
					// Bin is entirely within one period
					periodBins[startPeriod] ||= [];
					periodBins[startPeriod].push({
						xStart: bin.start,
						xEnd: bin.end,
						y: bin.y
					});
				} else {
					// Bin spans multiple periods - create a segment for each
					for (let p = Math.max(0, startPeriod); p <= endPeriod; p++) {
						const periodStart = p * period;
						const periodEnd = (p + 1) * period;

						// Calculate segment boundaries (clipped to period)
						const segmentStart = Math.max(bin.start, periodStart);
						const segmentEnd = Math.min(bin.end, periodEnd);

						if (segmentEnd > segmentStart) {
							periodBins[p] ||= [];
							periodBins[p].push({
								xStart: segmentStart,
								xEnd: segmentEnd,
								y: bin.y // Full y value, not proportional
							});
						}
					}
				}
			}

			return periodBins;
		});

		phaseMarkers = $state([]);
		// Marker rules (markerRules.svelte.js). `ruleData[ruleId]` holds this series' own
		// facts for a rule (its ticked days, its hand-placed points), created on first write;
		// `detachedRules` lists the rules this series opted out of (it carries its own block
		// with `fromRule` instead); `ruleInstances` are the computed blocks the rules project
		// here, rebuilt only by reconcileRuleInstances and never persisted.
		ruleData = $state({});
		detachedRules = $state([]);
		ruleInstances = $state([]);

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
			// Blank by default; `displayLabel` falls back to the wired y column's
			// name (see seriesLabel.js) so a fresh series reads as e.g. "activity".
			this.label = dataIN?.label ?? '';
			const yJSON = dataIN?.y ?? dataIN?.values;
			if (yJSON) {
				this.y = ColumnClass.fromJSON(yJSON);
			} else {
				this.y = new ColumnClass({ refId: -1 });
			}
			// Only an absent flag defaults to visible: a series the user hid stays hidden
			// through save and load (the round trip in plotRoundTrip.registry.test.js).
			this.draw = typeof dataIN?.draw === 'boolean' ? dataIN.draw : true;
			this.colour = dataIN?.colour ?? null;
		}

		// Label shown in the legend/Data tab: the user's explicit label, or the
		// wired y column's name, or a positional "Data N". Reactive to renames.
		get displayLabel() {
			return seriesDisplayLabel(this);
		}

		/**
		 * This series' own legend entry, or null when the series draws no bars/cells.
		 *
		 * The swatch has to match what is DRAWN, and that depends on the plot's
		 * `renderMode`:
		 *
		 *  - 'bars': every bar is filled with `this.colour`, so a solid swatch in
		 *                that colour is exactly right.
		 *  - 'heatmap': the series is NOT drawn in `this.colour` at all. Each cell is
		 *                coloured by the shared colormap from its intensity. A swatch in
		 *                `this.colour` would name a colour that appears nowhere on the
		 *                figure, so we use the colormap's MID stop instead, which IS a
		 *                colour the series is drawn in. It is deliberately the same for
		 *                every series, because in heatmap mode series genuinely cannot be
		 *                told apart by colour; the entry's job there is to NAME the
		 *                series (the colour-scale legend gives the ramp its numbers but
		 *                no names), not to claim a distinguishing colour it does not have.
		 */
		getLegendItem() {
			if (!this.draw) return null;
			const heatmap = this.parentPlot?.renderMode === 'heatmap';
			const swatch = heatmap
				? colormapRGB(this.parentPlot?.colormap ?? DEFAULT_COLORMAP, 0.5)
				: this.colour;
			return {
				label: this.displayLabel,
				elements: [{ type: 'boxplot', color: swatch, fillColor: swatch, fillOpacity: 1 }]
			};
		}

		/**
		 * One legend entry per phase-marker block that actually draws something.
		 *
		 * NOT gated on `this.draw`: the marker <g> in the plot snippet below sits
		 * OUTSIDE the `{#if datum.draw}` branch, so hiding a series hides its bars and
		 * leaves its markers and lines on the figure. The legend must say the same
		 * thing the figure does.
		 *
		 * Light bands are deliberately absent from the legend entirely. A band carries
		 * only a percentage and a colour (see LightBandClass); it has no name, so
		 * there is nothing honest to label it with.
		 */
		getMarkerLegendItems() {
			const items = [];
			// Rule instances first, as they are drawn. A rule with a FIXED colour looks the
			// same on every series, so the plot emits ONE entry for it (getLegendItems); a rule
			// that follows each series' colour gets one entry per series, "<series>: <rule>".
			for (const inst of this.ruleInstances) {
				if (inst.rule.colour != null) continue;
				const elements = markerLegendElements(inst);
				if (elements.length === 0) continue;
				items.push({ label: `${this.displayLabel}: ${inst.cfg.name}`, elements });
			}
			this.phaseMarkers.forEach((marker, i) => {
				// `markersDrawn` / `lineDrawn`, NOT `showMarkers` / `showLine`.
				//
				// `showMarkers` is never read by PhaseMarker's renderer at all (and its
				// constructor's `|| true` pins it true regardless), so keying the swatch
				// off it put a dot in the legend for every block — including a one-click
				// line block, which has no markers and draws none. `showLine` is likewise
				// only half the renderer's gate: the line also needs a fitted slope and a
				// non-empty day range. Both getters live on PhaseMarkerClass beside the
				// values they read, and the plot snippet uses `lineDrawn` itself, so the
				// legend and the figure cannot disagree (markerLegendElements).
				const elements = markerLegendElements(marker);
				if (elements.length === 0) return;
				const name = typeof marker.cfg.name === 'string' ? marker.cfg.name.trim() : '';
				items.push({
					label: name || `${this.displayLabel} marker ${i + 1}`,
					elements
				});
			});
			return items;
		}

		// A marker block with no markers and both parameters Fixed draws a bare
		// line the user positions by hand (there is no separate "line" preset).
		addMarker() {
			this.phaseMarkers.push(new PhaseMarkerClass(this, { type: 'manual' }));
		}

		toJSON() {
			return {
				x: this.x,
				y: this.y,
				// `label` used to be omitted here, so a user-typed series label was lost
				// on save and the legend/tooltip silently reverted to the column name.
				label: this.label,
				colour: this.#explicitColour,
				draw: this.draw,
				phaseMarkers: this.phaseMarkers,
				...this.ruleJSON()
			};
		}

		// The rule fields of this series, written only when non-empty so a session with no
		// rules saves byte-identically. Entries for rules that no longer exist are dropped:
		// undoing a rule deletion restores the whole inner snapshot, which still has them.
		ruleJSON() {
			const live = new Set((this.parentPlot?.markerRules ?? []).map((r) => r.id));
			const out = {};
			const ruleData = {};
			for (const [id, entry] of Object.entries(this.ruleData ?? {})) {
				if (!live.has(id)) continue;
				ruleData[id] = {
					selectedPeriods: [...(entry.selectedPeriods ?? [])],
					manualMarkers: [...(entry.manualMarkers ?? [])]
				};
			}
			if (Object.keys(ruleData).length > 0) out.ruleData = ruleData;
			const detached = this.detachedRules.filter((id) => live.has(id));
			if (detached.length > 0) out.detachedRules = detached;
			return out;
		}

		static fromJSON(json, parent) {
			const actClass = new ActogramDataclass(parent, {
				// `?? json.time` / `?? json.values`: this re-map runs BEFORE the constructor, so
				// without it the constructor's port-name fallback would never see them.
				x: json.x ?? json.time,
				y: json.y ?? json.values,
				// `?? ''`: sessions saved before toJSON carried `label` have no key, and
				// the constructor's own `?? ''` then applies anyway, but being explicit
				// here keeps the read beside the write.
				label: json.label ?? '',
				draw: json.draw,
				colour: json.colour
			});
			if (json.phaseMarkers) {
				actClass.phaseMarkers = json.phaseMarkers.map((d) =>
					PhaseMarkerClass.fromJSON(d, actClass)
				);
			}
			actClass.ruleData = ruleDataFromJSON(json.ruleData);
			actClass.detachedRules = Array.isArray(json.detachedRules)
				? [...new Set(json.detachedRules.filter((id) => ruleIdNumber(id) > 0))]
				: [];
			return actClass;
		}
	}

	// The legend swatches of one marker block or rule instance: a dot when it draws markers,
	// a stroke when it draws its line. `markersDrawn` / `lineDrawn` ask exactly what the
	// renderer asks (see getMarkerLegendItems).
	function markerLegendElements(marker) {
		const elements = [];
		if (marker.markersDrawn) {
			// Drawn as filled circles of radius `markerSize`; capped so a big on-plot marker
			// cannot overflow the legend's icon column.
			elements.push({
				type: 'points',
				color: marker.cfg.colour,
				shape: 'circle',
				size: Math.min(6, marker.cfg.markerSize ?? 5)
			});
		}
		if (marker.lineDrawn) {
			elements.push({
				type: 'line',
				color: marker.cfg.colour,
				strokeWidth: marker.cfg.lineWidth ?? 1
			});
		}
		return elements;
	}

	// A series' saved `ruleData`, shape-guarded: a plain object of
	// { selectedPeriods: boolean[], manualMarkers: finite number[] } keyed by rule id.
	function ruleDataFromJSON(raw) {
		const out = {};
		if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return out;
		for (const [id, entry] of Object.entries(raw)) {
			if (ruleIdNumber(id) <= 0) continue;
			if (entry == null || typeof entry !== 'object' || Array.isArray(entry)) continue;
			out[id] = {
				selectedPeriods: Array.isArray(entry.selectedPeriods)
					? entry.selectedPeriods.map((v) => v !== false)
					: [],
				manualMarkers: Array.isArray(entry.manualMarkers)
					? entry.manualMarkers.filter((v) => Number.isFinite(v))
					: []
			};
		}
		return out;
	}

	// Helper function to get histogram bins for specific periods
	function getBinsForPeriods(binsByPeriod, from, to, periodHrs) {
		const allXStart = [];
		const allXEnd = [];
		const allY = [];

		for (let p = from; p < to; p++) {
			if (binsByPeriod[p]) {
				const offset = from * periodHrs;

				for (const bin of binsByPeriod[p]) {
					// Adjust x positions relative to the display offset
					allXStart.push(bin.xStart - offset);
					allXEnd.push(bin.xEnd - offset);
					allY.push(bin.y);
				}
			}
		}

		return { xStart: allXStart, xEnd: allXEnd, y: allY };
	}

	/** The raster image's height in px: the rows and their gaps, as the SVG rows lay out. */
	function rasterHeight(plot) {
		return plot.Ndays * (plot.eachplotheight + plot.rowGap);
	}

	/**
	 * One series of an actogram whose rows are under 1 px (or a large heatmap), as a PNG data URI covering the
	 * whole plot area (actogramRaster.js): every row drawn by the area its bars (or heatmap
	 * cells) cover in each pixel, as the SVG rows would be anti-aliased at that size.
	 */
	function rasterURI(plot, datum, d) {
		const N = plot.Ndays;
		const dpr =
			typeof window !== 'undefined' ? Math.min(2, Math.max(1, window.devicePixelRatio || 1)) : 1;
		const W = Math.round(plot.plotwidth * dpr);
		const H = Math.round(rasterHeight(plot) * dpr);
		const sy = H / rasterHeight(plot);
		const span = plot.periodHrs * plot.doublePlot;
		const heat = plot.renderMode === 'heatmap';
		const dom = plot.intensityDomain[d] ?? [0, 1];
		const lims = plot.ylims[d] ?? [];
		return rasterImageURI(
			(w, h) =>
				rasterizeRows({
					nRows: N,
					widthPx: w,
					heightPx: h,
					span,
					rowH: plot.eachplotheight * sy,
					gap: plot.rowGap * sy,
					mode: heat ? 'heatmap' : 'bars',
					rowBins: (day) =>
						getBinsForPeriods(datum.binsByPeriod, day, day + plot.doublePlot, plot.periodHrs),
					yFrac: (day, y) => {
						const [lo, hi] = lims[day] ?? [0, 1];
						return hi > lo ? (y - lo) / (hi - lo) : 0;
					},
					colour: (y) =>
						parseColour(colormapRGB(plot.colormap, normaliseTo01(y, dom[0], dom[1]))) ?? [0, 0, 0]
				}),
			W,
			H,
			datum.colour
		);
	}

	// The most heatmap cells drawn as SVG rects; past it the heatmap is one image per series.
	const MAX_SVG_HEATMAP_CELLS = 20_000;

	export class Actogramclass {
		// Time (or a number) on x, numbers on y: the Data tab names a time column wired to y or
		// a text column on either input (seriesHealth.js seriesInputKindProblems).
		static rhythmInputs = true;

		static descriptors = {
			paddingIN: { group: 'Padding' },
			spaceBetween: { group: 'Padding', label: 'Space between' },
			periodHrs: { group: 'Time', label: 'Period (h)', step: 0.1 },
			doublePlot: { group: 'Time', label: 'Repeat' },
			ylimsOption: {
				group: 'Y-axis',
				label: 'Scale Y-axis',
				input: 'select',
				options: ['overall', 'byperiod', 'manual']
			},
			ylimsIN: { group: 'Y-axis', _children: { 0: { label: 'Y min' }, 1: { label: 'Y max' } } },
			// The row labels sit with the Y-lims controls rather than with Padding: they are a
			// statement about the y axis (what each row IS), not about the space around the plot.
			rowLabels: {
				group: 'Y-axis',
				label: 'Row labels',
				input: 'select',
				options: ['none', 'period', 'date']
			},
			dateFormat: { group: 'Y-axis', label: 'Date format' },
			axisTitles: { group: 'Y-axis', label: 'Axis titles', input: 'boolean' }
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
		annotations = $state([]);
		// Plot-level marker rules, projected onto every series (markerRules.svelte.js), and
		// the id counter that keeps a deleted rule's id from ever being reused.
		markerRules = $state([]);
		nextRuleId = $state(1);
		isAddingMarkerTo = $state(-1);
		paddingIN = $state({ top: 30, right: 20, bottom: 10, left: 20 });
		// Room for the row labels, ADDED to the user's left padding the same way the light
		// bands add to the top; see rowLabels.js for why it is estimated rather than measured.
		// The figure's type, resolved once: row labels and the heatmap legend read it.
		resolvedStyle = $derived(resolveStyle(this.viewStyle));
		// The two axes' titles (plots/newPlotDefaults.js), and the room each takes: a line of
		// the figure's axis-title type above the time axis, and one to the left of the row
		// labels. Empty, and no room, while `axisTitles` is off.
		axisTitleText = $derived(
			this.axisTitles
				? actogramAxisTitles({ periodHrs: this.periodHrs, rowLabels: this.rowLabels })
				: { x: '', rows: '' }
		);
		axisTitleRoom = $derived(Math.ceil(this.resolvedStyle.sizes.axisLabel + 6));
		topPadding = $derived(
			(this.lightBands.length > 0
				? this.paddingIN.top + this.lightBands.height * 2
				: this.paddingIN.top) + (this.axisTitles ? this.axisTitleRoom : 0)
		);
		// Row-label size. Computed from the VERTICAL layout only (top/bottom padding), never
		// from `padding`, because `padding.left` depends on this through the gutter.
		rowLabelFontSize = $derived(
			rowLabelFontPx({
				tickPx: this.resolvedStyle.sizes.tick,
				plotHeight: this.viewHeight - this.topPadding - this.paddingIN.bottom,
				nRows: this.Ndays,
				spaceBetween: this.spaceBetween
			})
		);
		rowLabelGutter = $derived(
			computeRowLabelGutter({
				mode: this.rowLabels,
				dateFormat: this.dateFormat,
				nRows: this.Ndays,
				fontPx: this.rowLabelFontSize
			})
		);
		padding = $derived.by(() => {
			return {
				top: this.topPadding,
				right: this.paddingIN.right,
				bottom: this.paddingIN.bottom,
				left:
					this.paddingIN.left +
					this.rowLabelGutter +
					(this.axisTitleText.rows ? this.axisTitleRoom : 0)
			};
		});
		plotheight = $derived(this.viewHeight - this.padding.top - this.padding.bottom);
		// Width before an outside legend takes its share; see legendAuto.svelte.js.
		basePlotWidth = $derived(this.viewWidth - this.padding.left - this.padding.right);
		basePlotHeight = $derived(this.plotheight);
		plotwidth = $derived(this.basePlotWidth - this.legendLayout.reserveW);

		legendLayout = new LegendAutoLayout(this, {
			obstacles: (w, h) => this.legendObstacles(w, h),
			outside: rightOfPlot(() => ({ baseWidth: this.basePlotWidth }))
		});

		// What a legend must not cover, in px over a w x h plot area: every drawn bar (a
		// whole row cell in heatmap mode), row by row exactly as the plot snippet lays them
		// out, and the heatmap's colour-scale bar, which cannot be moved.
		legendObstacles(w, h) {
			const N = this.Ndays;
			if (!(N > 0)) return [];
			const { gap: sb, height: rowH } = rowGeometry(h, N, this.spaceBetween);
			const span = this.periodHrs * this.doublePlot;
			const xs = scaleLinear().domain([0, span]).range([0, w]);
			const rects = [];
			this.data.forEach((datum, d) => {
				if (!datum.draw) return;
				for (let day = 0; day < N; day++) {
					const bins = getBinsForPeriods(
						datum.binsByPeriod,
						day,
						day + this.doublePlot,
						this.periodHrs
					);
					const top = day * (sb + rowH) + sb;
					const lims = this.ylims?.[d]?.[day] ?? [0, 1];
					const ys = scaleLinear().domain([lims[0], lims[1]]).range([rowH, 0]);
					for (let i = 0; i < bins.xStart.length; i++) {
						const y = bins.y[i];
						if (y == null || Number.isNaN(y)) continue;
						const barTop = this.renderMode === 'heatmap' ? 0 : ys(y);
						if (!(barTop < rowH)) continue;
						rects.push([xs(bins.xStart[i]), top + barTop, xs(bins.xEnd[i]), top + rowH]);
					}
				}
			});
			// The heatmap scale bar at its normal top-right place (see the plot snippet).
			if (this.renderMode === 'heatmap' && this.data.some((d) => d.draw)) {
				rects.push([w - 96 - 15, 2, w - 5, 28]);
			}
			return [{ rects }];
		}
		// Row height and gap as drawn: the user's gap unless it would squeeze the rows under
		// 1 px (rowGeometry). Every row position uses these, never spaceBetween directly.
		rowGeom = $derived(rowGeometry(this.plotheight, this.Ndays, this.spaceBetween));
		eachplotheight = $derived(this.rowGeom.height);
		rowGap = $derived(this.rowGeom.gap);
		// Heatmap cells the SVG would draw (one per bin per double-plot copy).
		heatmapCells = $derived(
			this.renderMode === 'heatmap'
				? this.data.reduce((n, d) => n + (d.draw ? d.allBins.length : 0), 0) * this.doublePlot
				: 0
		);
		// One image per series instead of SVG rows (actogramRaster.js) when the rows are under
		// 1 px, or when a heatmap would be more cells than SVG handles well: 140,000 cells (two
		// years of 15 min data) took 2.8 s to draw and 14 s to tear down when the plot resized.
		// The image is the same picture (each pixel holds what the cells cover in it).
		rasterRows = $derived(
			this.Ndays > 0 && (this.eachplotheight < 1 || this.heatmapCells > MAX_SVG_HEATMAP_CELLS)
		);
		// The first row's start (unix ms): the user's choice (`startTimeIN`, saved, edited in
		// Properties > Time as one undo step) or, while that is null, the start of the day of the
		// earliest sample (`autoStartTime`). The Start time box used to bind straight onto a
		// $derived: a view override that was never saved and that no undo could reach.
		startTimeIN = $state(null);
		startTime = $derived(this.startTimeIN ?? this.autoStartTime);
		// Whether any series reads the start time: a time or bin x (a numeric x starts its rows
		// at its own first sample, see `offset`).
		startTimeApplies = $derived(this.data.some((d) => d.x?.type === 'time' || d.x?.type === 'bin'));
		// Only numeric x columns are wired, so the start time box would have nothing to set.
		startTimeIdle = $derived(
			!this.startTimeApplies && this.data.some((d) => (d.x?.getData?.()?.length ?? 0) > 0)
		);
		// The record's first and last valid time (x and y both valid), over every time series.
		// A filter process replaces filtered rows with null, so no single index (not even the
		// first valid-y one) can be trusted to have a valid x.
		timeRange = $derived.by(() => {
			let minTime = Infinity;
			let maxTime = -Infinity;
			this.data.forEach((datum) => {
				if (datum.x.type == 'time') {
					const xData = datum.x.getData();
					const yData = datum.y.getData();
					if (!xData?.length || !yData?.length) return;
					const len = Math.min(xData.length, yData.length);
					for (let i = 0; i < len; i++) {
						if (
							xData[i] != null &&
							yData[i] != null &&
							!isNaN(Number(xData[i])) &&
							!isNaN(Number(yData[i]))
						) {
							const t = Number(xData[i]);
							if (t < minTime) minTime = t;
							if (t > maxTime) maxTime = t;
						}
					}
				}
			});
			return minTime === Infinity ? null : { min: minTime, max: maxTime };
		});

		// The actogram's CLOCK (per-column time zone, phase 2): the first time series' column
		// (core/columnTimeZone.js columnClock), never "Show times in" (decision 2). The day
		// start, the row labels, the x labels and the start time field all read it, and the
		// light bands sit on the rows, so they agree. Series in other zones use the first
		// series' zone (decision 7) and the panel says so.
		timeSeries = $derived(this.data.filter((d) => d.x?.type === 'time'));
		clock = $derived(columnClock(this.timeSeries[0]?.x ?? null));
		clockZone = $derived(this.clock.zone);
		clockZonesDiffer = $derived(
			!this.clock.legacy && this.timeSeries.some((d) => columnClock(d.x).named !== this.clock.named)
		);
		// Daylight saving inside the record (decision 5: rows stay elapsed periods in v1).
		dstNote = $derived.by(() => {
			const r = this.timeRange;
			if (!r) return null;
			const changes = clockDstChanges(this.clock, r.min, r.max);
			return actogramDstNote(this.clock, changes, {
				startTime: this.startTime,
				periodHrs: Number(this.periodHrs)
			});
		});

		autoStartTime = $derived.by(() => {
			// No time data: start at 0.
			const minTime = this.timeRange?.min ?? 0;
			// Snap to the start of the day in the actogram's clock zone: the first series'
			// column zone ('utc' for times as written), or a legacy session's one zone.
			// zoneStartOfDay, not dayjs startOf('day'): the same midnight on every computer.
			return zoneStartOfDay(minTime, this.clockZone);
		});

		spaceBetween = $state(2);
		doublePlot = $state(2);
		periodHrs = $state(24);
		// What sits beside each row: nothing, the period's ordinal (1, 2, 3 …), or the date
		// that period begins on. ONE field rather than an on/off plus a mode; see
		// ROW_LABEL_MODES in rowLabels.js for why, and migrateRowLabels for how the two
		// older shapes load.
		// A NEW actogram numbers its rows; one saved before that default (2026-12) loads as it
		// was saved, which for a file with no row-label field at all is 'none'.
		rowLabels = $state('period');
		// Titles on the two axes ("Hour of day", "Day"): on for a new actogram, and for a saved
		// one only if it was saved with them, so a finished figure gains nothing at load.
		axisTitles = $state(true);
		// A dayjs format string. 'DD MMM' ⇒ "05 Aug". Free text rather than a fixed list:
		// what a figure needs varies by journal, and dayjs already validates by simply
		// echoing anything it does not recognise.
		dateFormat = $state(DEFAULT_DATE_FORMAT);
		// Render style: 'bars' (traditional line/bar actogram) or 'heatmap'
		// (each bin drawn as an intensity-coloured cell). Heatmap uses a global
		// (across-days) intensity domain per series so days are comparable.
		renderMode = $state('bars');
		colormap = $state(DEFAULT_COLORMAP);
		lightBands = $state(new LightBandClass(this, { lightBands: [] }));
		legend = $state();
		xAxis = $state();
		rowsNeeded = $derived.by(() => {
			if (this.data.length === 0) {
				return 0;
			}
			let maxPeriod = -1;
			for (const d of this.data) {
				const keys = Object.keys(d.dataByDays.xByPeriod);
				for (const k of keys) {
					const v = +k;
					if (Number.isFinite(v) && v > maxPeriod) maxPeriod = v;
				}
			}
			return maxPeriod < 0 ? 0 : maxPeriod + 1;
		});
		// The rows the data need, and the rows drawn. Past MAX_ACTOGRAM_ROWS (55 years of
		// days) the plot draws nothing and SAYS why (rowsRefusedMessage): it is almost always
		// a plain number column read as hours (seconds or minutes), or a very short period,
		// and the per-row allocations (ylims, marker day lists) would grow without bound.
		Ndays = $derived(this.rowsNeeded > MAX_ACTOGRAM_ROWS ? 0 : this.rowsNeeded);
		rowsRefusedMessage = $derived(
			this.rowsNeeded > MAX_ACTOGRAM_ROWS
				? `Not drawn: the data span ${this.rowsNeeded.toLocaleString('en-US')} periods of ` +
						`${+Number(this.periodHrs).toPrecision(6)} h, and an actogram draws at most ` +
						`${MAX_ACTOGRAM_ROWS.toLocaleString('en-US')} rows. A plain number column is ` +
						`read as hours: convert seconds or minutes to hours (or import it as time), ` +
						`or set a longer period.`
				: ''
		);

		ylimsOption = $state('overall');
		ylimsIN = $state([0, 100]);
		// make ylims and array of arrays (each period of each data)
		ylims = $derived.by(() => {
			if (this.data.length === 0) {
				return [0, 0];
			}

			let ylims_out = Array.from({ length: this.data.length }, () =>
				Array.from({ length: this.Ndays }, () => Array.from({ length: 2 }, () => 0))
			);
			// Calculate the lims for each period
			if (this.ylimsOption == 'byperiod') {
				this.data.forEach((d, i) => {
					for (let k = 0; k < this.Ndays; k++) {
						ylims_out[i][k] = [
							min(getNdataByPeriods(d.dataByDays.yByPeriod, k, k + this.doublePlot, 0)),
							max(getNdataByPeriods(d.dataByDays.yByPeriod, k, k + this.doublePlot, 0))
						];
					}
				});
			}
			//caluclate the lims for the data, each to their own
			else if (this.ylimsOption == 'overall') {
				this.data.forEach((d, i) => {
					if (d.y.getData()?.length > 0 && d.x.getData()?.length > 0) {
						const minmax = [min(d.y?.getData()), max(d.y?.getData())];
						for (let k = 0; k < this.Ndays; k++) {
							ylims_out[i][k] = minmax;
						}
					}
				});
			}
			//else, just use the ylimsIN
			else if (this.ylimsOption == 'manual') {
				this.data.forEach((d, i) => {
					for (let k = 0; k < this.Ndays; k++) {
						ylims_out[i][k] = [Number(this.ylimsIN[0]), this.ylimsIN[1]];
					}
				});
			}
			// console.log('ylims_out: ', ylims_out);
			return ylims_out;
		});

		// Per-series [min, max] activity range, taken globally across all days, for
		// scaling heatmap cell colours. Global (not per-day) so a dense day reads
		// darker than a quiet one — the point of a heatmap actogram.
		intensityDomain = $derived.by(() =>
			this.data.map((d) => {
				const y = d.y?.getData();
				if (!y || y.length === 0) return [0, 1];
				return [min(y), max(y)];
			})
		);

		// Series entries first, then that series' phase-marker blocks, so a block reads
		// directly under the series it belongs to.
		getLegendItems = $derived.by(() => {
			const items = [];
			this.data.forEach((d) => {
				const item = d.getLegendItem();
				if (item) items.push(item);
				items.push(...d.getMarkerLegendItems());
			});
			// One entry per FIXED-colour rule (every instance looks the same), after the
			// series, with the swatches of whatever any of its instances draws.
			for (const rule of this.markerRules) {
				if (rule.colour == null) continue;
				// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local swatch dedupe, built and read inside this derived
				const kinds = new Map();
				for (const d of this.data) {
					const inst = d.ruleInstances.find((i) => i.ruleId === rule.id);
					if (!inst) continue;
					for (const el of markerLegendElements(inst)) kinds.set(el.type, el);
				}
				if (kinds.size === 0) continue;
				const elements = ['points', 'line'].filter((k) => kinds.has(k)).map((k) => kinds.get(k));
				items.push({ label: rule.name, elements });
			}
			return items;
		});

		constructor(parent, dataIN) {
			this.parentBox = parent;
			// NOTE: this constructor treats `dataIN` as a SERIES (see addData below), so
			// it never actually carries a legend; fromJSON sets the real one. The optional
			// read is here so a future caller that does pass a plot-shaped object is
			// honoured rather than silently ignored.
			//
			// DEFAULT OFF: every saved session already contains actograms, and a legend
			// that switched itself on at load would silently change a finished figure.
			this.legend = LegendClass.withDefaults(dataIN?.legend, { show: false });
			this.xAxis = new AxisClass({
				label: dataIN?.xAxis?.label ?? '',
				gridlines: dataIN?.xAxis?.gridlines ?? false,
				nticks: dataIN?.xAxis?.nticks ?? 6
			});
			if (dataIN) {
				this.addData(dataIN);
			}
		}

		addData(dataIN) {
			if (Object.keys(dataIN).includes('time')) {
				const temp = { x: { refId: dataIN.time.refId }, y: { refId: dataIN.values.refId } };
				dataIN = structuredClone(temp);
			}

			const datum = new ActogramDataclass(this, dataIN);
			this.data.push(datum);
			reconcileRuleInstances(this);
		}
		removeData(idx) {
			this.data.splice(idx, 1);
		}

		addPhaseMarkerTo(markerId, clickedDay, clickedTime) {
			//find the marker with the id
			for (let i = 0; i < this.data.length; i++) {
				for (const m of [...this.data[i].ruleInstances, ...this.data[i].phaseMarkers]) {
					if (m.id == markerId) m.addTime(clickedDay, clickedTime);
				}
			}
		}

		addAnnotation() {
			this.annotations.push(new AnnotationClass(this));
		}

		// Marker-rule actions for PhaseMarker.svelte, which cannot import the rule modules
		// itself (they extend its class at module load, so the import would be a cycle).
		// Each is ONE undo step; see markerRuleActions.js.
		ruleById(id) {
			return this.markerRules.find((r) => r.id === id) ?? null;
		}
		detachInstance(inst, edit = null) {
			detachRecorded(inst, edit);
		}
		reattachBlock(block) {
			return reattachRecorded(block);
		}
		promoteBlock(block, opts) {
			promoteRecorded(block, opts);
		}
		matchingBlocks(block) {
			return matchingBlocks(block);
		}
		canReattach(block) {
			return canReattach(block);
		}

		getDownloadData() {
			const headers = ['DataSeries', 'Period', 'BinStart (hrs)', 'BinEnd (hrs)', 'Value'];
			const rows = [];
			this.data.forEach((datum, d) => {
				const periods = Object.keys(datum.binsByPeriod).sort((a, b) => a - b);
				for (const p of periods) {
					for (const bin of datum.binsByPeriod[p]) {
						rows.push([d, Number(p) + 1, bin.xStart, bin.xEnd, bin.y]);
					}
				}
			});
			return { headers, rows };
		}

		toJSON() {
			return {
				ylimsOption: this.ylimsOption,
				ylimsIN: this.ylimsIN,
				paddingIN: this.paddingIN,
				// Saved since 2026-10-17: the Padding control edited it, but it was never written,
				// so a session came back with the default gap.
				spaceBetween: this.spaceBetween,
				doublePlot: this.doublePlot,
				periodHrs: this.periodHrs,
				rowLabels: this.rowLabels,
				axisTitles: this.axisTitles,
				dateFormat: this.dateFormat,
				renderMode: this.renderMode,
				colormap: this.colormap,
				lightBands: this.lightBands,
				legend: this.legend.toJSON(),
				annotations: this.annotations,
				xAxis: this.xAxis.toJSON(),
				data: this.data,
				// Written only once a rule has ever existed, so the shipped sessions (and any
				// session without rules) save byte-identically. `nextRuleId` outlives its rules
				// so a deleted rule's id is never handed to a new one.
				...(this.markerRules.length > 0 ? { markerRules: this.markerRules } : {}),
				...(this.nextRuleId > 1 ? { nextRuleId: this.nextRuleId } : {}),
				// Only when chosen, so a session that never set it saves byte-identically.
				...(this.startTimeIN != null ? { startTimeIN: this.startTimeIN } : {})
			};
		}
		static fromJSON(parent, json) {
			if (!json) {
				return new Actogramclass(parent, null);
			}
			const actogram = new Actogramclass(parent, null);
			// `?? default` on every field: an inner written by a tool (Quick-Plot, the NL session
			// emitter) carries only `data`, and a bare `=` put `undefined` over the class default.
			// paddingIN is the one that bites — `padding` derives `paddingIN.top`, so the plot threw
			// "Cannot read properties of undefined (reading 'top'/'left')" from LightBand at render
			// and took the whole canvas down. periodHrs/doublePlot are just as load-bearing: they
			// feed the fold maths, so undefined would silently turn every position into NaN.
			actogram.paddingIN = json.paddingIN ?? actogram.paddingIN;
			actogram.ylimsOption = json.ylimsOption ?? actogram.ylimsOption;
			actogram.ylimsIN = json.ylimsIN ?? actogram.ylimsIN;
			actogram.spaceBetween = json.spaceBetween ?? actogram.spaceBetween;
			actogram.doublePlot = json.doublePlot ?? actogram.doublePlot;
			actogram.periodHrs = json.periodHrs ?? actogram.periodHrs;
			// Reads `rowLabels`, or the two older shapes it replaced. A session that had the
			// labels switched OFF must not come back with them on, which is what makes the old
			// boolean authoritative rather than merely a hint.
			// A plot being CREATED with its wiring (`dataIn`, no saved `data`) is new, and keeps
			// the new actogram's row labels and axis titles.
			const created = !json.data && !!json.dataIn;
			if (!created) {
				actogram.rowLabels = migrateRowLabels(json);
				actogram.axisTitles = json.axisTitles === true;
			}
			actogram.dateFormat = json.dateFormat ?? actogram.dateFormat;
			// ?? default: older sessions predate these fields, so keep the class default
			// rather than clobbering it with undefined.
			actogram.renderMode = json.renderMode ?? actogram.renderMode;
			actogram.colormap = json.colormap ?? actogram.colormap;
			actogram.startTimeIN = Number.isFinite(json.startTimeIN) ? json.startTimeIN : null;

			// withDefaults, not fromJSON: an actogram saved before the legend existed has
			// no `legend` key, and it must come back OFF rather than on the shared default.
			actogram.legend = LegendClass.withDefaults(json.legend, { show: false });

			actogram.lightBands = LightBandClass.fromJSON(
				json.lightBands ?? { lightBands: [] },
				actogram
			);

			if (Array.isArray(json.annotations)) {
				actogram.annotations = json.annotations.map((a) => AnnotationClass.fromJSON(a, actogram));
			}

			// Support both new AxisClass format and old format (no x axis previously)
			if (json.xAxis) {
				actogram.xAxis = AxisClass.fromJSON(json.xAxis);
			}

			// Rules before the series, so a series' fromJSON can see which rule ids are live.
			const { rules, dropped } = rulesFromJSON(json.markerRules);
			actogram.markerRules = rules;
			if (dropped > 0) {
				addNotification(
					`${dropped} marker rule${dropped === 1 ? '' : 's'} could not be read and ${dropped === 1 ? 'was' : 'were'} skipped.`,
					'warning'
				);
			}

			if (json.data) {
				actogram.data = json.data.map((d) => ActogramDataclass.fromJSON(d, actogram));
			} else if (json.dataIn) {
				// Creation-time hint: wire raw column refs via the live addData path so
				// undo/redo of a brand-new plot replays its data wiring (see addPlot op).
				actogram.addData(json.dataIn);
			}
			// Never below an id already in use (by a rule, or by a block detached from a rule
			// since deleted), so a new rule cannot inherit a dead rule's detachments.
			let maxUsed = 0;
			for (const r of actogram.markerRules) maxUsed = Math.max(maxUsed, ruleIdNumber(r.id));
			for (const d of actogram.data) {
				for (const m of d.phaseMarkers) maxUsed = Math.max(maxUsed, ruleIdNumber(m.fromRule));
				for (const id of Object.keys(d.ruleData)) maxUsed = Math.max(maxUsed, ruleIdNumber(id));
			}
			const savedNext = Number.isInteger(json.nextRuleId) ? json.nextRuleId : 1;
			actogram.nextRuleId = Math.max(savedNext, maxUsed + 1, 1);
			reconcileRuleInstances(actogram);
			return actogram;
		}
	}

	export const definition = {
		defaultDataInputs: Actogram_defaultDataInputs,
		controlHeaders: Actogram_controlHeaders,
		plotClass: Actogramclass
	};
</script>

<script>
	import { isFacetPanel } from '$lib/core/facetPanels.svelte.js';
	import { addRuleRecorded } from './markerRuleActions.js';
	import { usePlotMetricOutputs, ownsPlotMetrics } from '$lib/plots/plotMetricOutputs.svelte.js';
	// @ts-nocheck
	import { flip } from 'svelte/animate';
	import { slide } from 'svelte/transition';
	import { tick } from 'svelte';
	import { appState } from '$lib/core/core.svelte';
	import DateTimeHrs from '$lib/components/inputs/DateTimeHrs.svelte';
	import { bindAltTooltipToggle } from '$lib/components/plotbits/helpers/tooltipHelpers.js';
	import PlotTooltip from '$lib/components/plotbits/PlotTooltip.svelte';
	import Legend, { LegendClass } from '$lib/components/plotbits/Legend.svelte';

	let { theData, which } = $props();
	// Prefix for the ids that tie each series row's label to its column picker.
	const labelUid = $props.id();

	// Marker-rule OUTPUT PORTS (five per rule: r<id>_tau, _phi, _r2, _rmse, _n; see
	// plotMetricDefs.js). One writer per plot: the on-screen instance, or the headless one a
	// facet host mounts for its generator ('compute', which renders nothing), never the
	// controls instance and never a panel. theData is the wrapper Plot for both.
	usePlotMetricOutputs(
		() => theData,
		() => ownsPlotMetrics(which)
	);

	/** The label beside one actogram row. The decisions live in rowLabels.js. */
	function rowLabel(day) {
		return rowLabelText(day, {
			mode: theData.plot.rowLabels,
			startTime: theData.plot.startTime,
			periodHrs: theData.plot.periodHrs,
			dateFormat: theData.plot.dateFormat,
			zone: theData.plot.clockZone
		});
	}

	// Format an absolute-hours-since-plot-start value as a date/time string in the
	// actogram's clock zone (e.g. "24 Apr, 11:48"), as the rows and their labels are.
	function actogramXFormatter(absHrs) {
		if (absHrs == null || isNaN(absHrs)) return '';
		const unixTime = theData.plot.startTime + absHrs * 3600000;
		return wallClockDayjs(unixTime, theData.plot.clockZone).format('D MMM, HH:mm');
	}

	// allBins stores {start, end, y} in offset-corrected absolute hours.
	// absHrs passed in is also offset-corrected, so a direct containment check works.
	function findBinY(bins, absHrs) {
		if (!bins?.length) return null;
		for (const bin of bins) {
			if (absHrs >= bin.start && absHrs < bin.end) return bin.y;
		}
		return null;
	}

	let actogramSiblings = $derived.by(() => {
		if (which !== 'plot' || !theData?.plot?.data) return [];
		return theData.plot.data
			.filter((d) => d.draw && d.allBins?.length > 0)
			.map((d) => ({
				label: d.displayLabel,
				colour: d.colour,
				findYAt: (absHrs) => findBinY(d.allBins, absHrs)
			}));
	});

	function handleClick(e) {
		// add markers if selected. The armed marker lives on the plot whose controls armed it:
		// for a facet PANEL that is its generator (a panel's inner is a projection and its own
		// `isAddingMarkerTo` is never set), and the marker is written onto the generator's
		// series, never the panel's copy (plan Phase 1 risk: the next projection would
		// overwrite the copy). A click on a panel counts only when the armed marker belongs
		// to one of the series that panel shows, exactly as a click on an unarmed child did
		// nothing.
		const owner = isFacetPanel(theData) ? theData.generator.plot : theData.plot;
		const armed = owner.isAddingMarkerTo;
		if (armed < 0) return;
		if (isFacetPanel(theData)) {
			const shown = theData.unit?.seriesIdx ?? [];
			const onThisPanel = shown.some((gi) =>
				[...(owner.data[gi]?.ruleInstances ?? []), ...(owner.data[gi]?.phaseMarkers ?? [])].some(
					(m) => m.id == armed
				)
			);
			if (!onThisPanel) return;
		}
		// The click landed in a margin, on an axis or past the last row:
		// getClickedTime has no day/time to give, so this is a no-op, exactly as
		// a click with nothing armed is.
		const at = getClickedTime(e);
		if (!at) return;
		const [clickedDay, clickedHrs] = at;
		owner.addPhaseMarkerTo(armed, clickedDay, clickedHrs);
	}

	function getClickedTime(e) {
		if (
			e.offsetX < theData.plot.padding.left ||
			e.offsetX > theData.plot.padding.left + theData.plot.plotwidth ||
			e.offsetY < theData.plot.padding.top ||
			e.offsetY > theData.plot.padding.top + theData.plot.plotheight
		) {
			return null;
		}

		const clickedDay = Math.floor(
			(e.offsetY - theData.plot.padding.top) / (theData.plot.eachplotheight + theData.plot.rowGap)
		);
		const clickedHrs =
			((e.offsetX - theData.plot.padding.left) / theData.plot.plotwidth) *
			theData.plot.periodHrs *
			theData.plot.doublePlot;

		return [clickedDay, clickedHrs];
	}

	async function addData() {
		theData.addData({
			x: null,
			y: null
		});

		await tick();

		//Scroll to the bottom of dataSettings
		dataSettingsScrollTo('bottom');
	}

	//Tooltip
	let tooltip = $state({ visible: false, x: 0, y: 0, content: '' });
	const handleTooltip = bindAltTooltipToggle(
		() => tooltip,
		(v) => {
			tooltip = v;
		}
	);
</script>

{#snippet controls(theData)}
	{#if appState.currentControlTab === 'properties'}
		<div class="div-line"></div>

		<div class="control-component">
			<div class="control-component-title">
				<p>Padding</p>
			</div>

			<div class="control-input-square">
				<ControlInput label="Top">
					<NumberWithUnits bind:value={theData.paddingIN.top} />
				</ControlInput>

				<ControlInput label="Bottom">
					<NumberWithUnits bind:value={theData.paddingIN.bottom} />
				</ControlInput>

				<ControlInput label="Left">
					<NumberWithUnits bind:value={theData.paddingIN.left} />
				</ControlInput>

				<ControlInput label="Right">
					<NumberWithUnits bind:value={theData.paddingIN.right} />
				</ControlInput>
			</div>

			<div class="control-input-vertical">
				<ControlInput label="Space between">
					<NumberWithUnits bind:value={theData.spaceBetween} />
				</ControlInput>
			</div>
		</div>

		<div class="div-line"></div>

		<div class="control-component">
			<div class="control-component-title">
				<p>Display</p>
			</div>
			<div class="control-input-vertical">
				<ControlInput label="Render as">
					<select bind:value={theData.renderMode}>
						<option value="bars">Bars</option>
						<option value="heatmap">Heatmap</option>
					</select>
				</ControlInput>
				{#if theData.renderMode === 'heatmap'}
					<ControlInput label="Colormap">
						<select bind:value={theData.colormap}>
							{#each Object.entries(COLORMAP_LABELS) as [key, label] (key)}
								<option value={key}>{label}</option>
							{/each}
						</select>
					</ControlInput>
				{/if}
			</div>
		</div>

		<div class="div-line"></div>

		<Legend
			legendData={theData.legend}
			figureStyle={theData.parentBox?.style}
			canPlaceOutside={theData.legendLayout.canPlaceOutside}
			which="controls"
		/>

		<div class="div-line"></div>

		<div class="control-component">
			<div class="control-component-title">
				<p>Time</p>
			</div>

			<!-- The start time places a time (or binned time) column's rows. A numeric x is hours
			     with no date, so the box (a date) has nothing to set: it read 1 Jan 1970. -->
			{#if theData.startTimeIdle}
				<p class="time-zone-note" data-testid="actogram-start-numeric">
					Rows start at the first sample. A start time needs a time column on x.
				</p>
			{:else}
				<div class="control-input-vertical">
					<ControlInput label="Start time" associate={false}>
						<div class="start-time-row">
							<!-- A plain write, recorded as one step by the panel (plots/plotEditScope.js). -->
							<DateTimeHrs
								value={theData.startTime}
								zone={theData.clockZone}
								onChange={(v) => (theData.startTimeIN = v)}
								label="Start time"
							/>
							{#if theData.startTimeIN != null}
								<button
									class="icon"
									type="button"
									aria-label="Reset the start time to the first day of data"
									{@attach attachTooltip('Reset the start time to the first day of data')}
									onclick={() => (theData.startTimeIN = null)}
								>
									<Icon name="reset" width={14} height={14} />
								</button>
							{/if}
						</div>
					</ControlInput>
				</div>
			{/if}

			<!-- Per-column time zone (phase 2): which clock the rows follow, and what a
			     daylight-saving change or a series in another zone does to them. -->
			{#if theData.clock.named !== 'utc'}
				<p class="time-zone-note" data-testid="actogram-clock-zone">
					Days start at midnight {zoneLabel(theData.clock.named)}.
				</p>
			{/if}
			{#if theData.clockZonesDiffer}
				<p class="time-zone-note" data-testid="actogram-zone-note">
					{actogramMixedZonesNote(theData.clock.named)}
				</p>
			{/if}
			{#if theData.dstNote}
				<p class="time-zone-note" data-testid="actogram-dst-note">{theData.dstNote}</p>
			{/if}

			<div class="control-input-horizontal">
				<ControlInput label="Period">
					<NumberWithUnits step="0.1" bind:value={theData.periodHrs} />
				</ControlInput>

				<ControlInput label="Repeat">
					<NumberWithUnits bind:value={theData.doublePlot} />
				</ControlInput>
			</div>
			<!-- A plain write, recorded as one step by the panel (plots/plotEditScope.js) on
			     commit, so a typed count previews and Escape puts it back. -->
			<ControlInput label="N ticks">
				<NumberWithUnits value={theData.xAxis.nticks} onInput={(v) => (theData.xAxis.nticks = v)} />
			</ControlInput>
		</div>

		<div class="div-line"></div>

		<div class="control-component">
			<div class="control-component-title">
				<p>Y-axis</p>
			</div>
			<div class="control-input-vertical">
				<ControlInput label="Scale Y-axis">
					<select bind:value={theData.ylimsOption}>
						<option value="overall">Overall</option>
						<option value="byperiod">By periods</option>
						<option value="manual">Manual</option>
					</select>
				</ControlInput>
			</div>

			<div class="control-input-vertical">
				<ControlInput label="Row labels">
					<select bind:value={theData.rowLabels}>
						<option value="none">None</option>
						<option value="period">Period number</option>
						<option value="date">Date</option>
					</select>
				</ControlInput>

				{#if theData.rowLabels === 'date'}
					<ControlInput label="Date format">
						<input type="text" bind:value={theData.dateFormat} placeholder={DEFAULT_DATE_FORMAT} />
					</ControlInput>
				{/if}
				<label class="control-input-checkbox">
					<input type="checkbox" bind:checked={theData.axisTitles} />
					<span class="ci-label">Axis titles</span>
				</label>
			</div>
		</div>

		{#if theData.ylimsOption == 'manual'}
			<div class="control-input-horizontal">
				<ControlInput label="Min">
					<NumberWithUnits
						step="0.1"
						value={theData.ylimsIN[0] == null ? theData.ylims[0] : theData.ylimsIN[0]}
						onInput={(val) => {
							theData.ylimsIN[0] = parseFloat(val);
						}}
					/>
				</ControlInput>

				<ControlInput label="Max">
					<NumberWithUnits
						step="0.1"
						value={theData.ylimsIN[1] == null ? theData.ylims[1] : theData.ylimsIN[1]}
						onInput={(val) => {
							theData.ylimsIN[1] = parseFloat(val);
						}}
					/>
				</ControlInput>
			</div>
		{/if}
	{:else if appState.currentControlTab === 'data'}
		<DataAddHeader
			count={theData.data.length}
			label={theData.parentBox?.facet ? 'Panels' : 'Series'}
			ariaLabel={theData.parentBox?.facet ? 'Add a panel' : 'Add a series'}
			tooltip={theData.parentBox?.facet ? 'Add a panel' : 'Add a series'}
			onadd={async () => await addData()}
		/>

		<div class="control-component">
			{#each theData.data as datum, i (datum.x.id + '-' + datum.y.id)}
				<div
					class="dataBlock"
					animate:flip={{ duration: 500 }}
					in:slide={{ duration: 500, axis: 'y' }}
					out:slide={{ duration: 500, axis: 'y' }}
				>
					<SeriesBlockHeader inner={theData} {datum} index={i}>
						{#snippet swatch()}
							<ColourPicker bind:value={datum.colour} />
						{/snippet}
						{#snippet icons()}
							<button
								class="icon"
								aria-label={datum.draw ? 'Hide this data series' : 'Show this data series'}
								onclick={(e) => {
									e.stopPropagation();
									datum.draw = !datum.draw;
								}}
								{@attach attachTooltip(
									datum.draw ? 'Hide this data series' : 'Show this data series'
								)}
							>
								{#if !datum.draw}
									<Icon name="eye-slash" width={16} height={16} />
								{:else}
									<Icon name="eye" width={16} height={16} className="visible" />
								{/if}
							</button>
						{/snippet}
					</SeriesBlockHeader>

					<div class="control-data-container">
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
					</div>

					<!-- MARKERS AND LINES of this series, inside its block (as before v82.25): rule
					     instances first (settings from the rule, per-day ticks editable), then the
					     series' own blocks. The rules themselves are on the Overlays tab. -->
					<div class="markers-section">
						<div class="control-data-title markers-head">
							<p>Markers and lines</p>
						</div>
						<BlockAdd
							actions={[
								{
									label: 'Add markers and line',
									ariaLabel: 'Add markers and a line',
									tooltip:
										'Add a block of onset, offset or hand-placed markers with their fitted line',
									onadd: () => datum.addMarker()
								}
							]}
							count={datum.ruleInstances.length + datum.phaseMarkers.length}
							empty="No markers on this series yet"
						/>
						{#each datum.ruleInstances as inst (inst.ruleId)}
							<div class="markerBlock">
								<PhaseMarker {which} marker={inst} />
							</div>
						{/each}
						{#each datum.phaseMarkers as marker (marker.id)}
							<div
								class="markerBlock"
								animate:flip={{ duration: 500 }}
								in:slide={{ duration: 500, axis: 'y' }}
								out:slide={{ duration: 500, axis: 'y' }}
							>
								<PhaseMarker {which} {marker} />
							</div>
						{/each}
					</div>

					<div class="div-line"></div>
				</div>
			{/each}
		</div>
	{:else if appState.currentControlTab === 'overlays'}
		<!-- LIGHT BANDS: the light/dark bar above the rows. -->
		<div class="control-component">
			<LightBand bind:bands={theData.lightBands} which="controls" />
		</div>

		<div class="div-line"></div>

		<!-- ANNOTATIONS: shaded time spans on the rows. -->
		<div class="control-component">
			<div class="control-component-title">
				<p>Annotations</p>
			</div>
			<BlockAdd
				actions={[
					{
						label: 'Add annotation',
						ariaLabel: 'Add an annotation',
						tooltip: 'Add an annotation: a shaded time span on the rows',
						onadd: () => theData.addAnnotation()
					}
				]}
				count={theData.annotations.length}
				empty="No annotations yet"
			/>
			{#each theData.annotations as annotation, i (annotation.id)}
				<div
					class="annotation-container"
					animate:flip={{ duration: 500 }}
					in:slide={{ duration: 500, axis: 'y' }}
					out:slide={{ duration: 500, axis: 'y' }}
				>
					<Annotation {which} {annotation} />
					{#if i < theData.annotations.length - 1}
						<div class="div-line"></div>
					{/if}
				</div>
			{/each}
		</div>

		<div class="div-line"></div>

		<!-- MARKER RULES: one definition, projected onto every series (markerRules.svelte.js).
		     Each series shows its instance of a rule under its own block on the Data tab. -->
		<div class="control-component marker-rules">
			<div class="control-component-title">
				<p>Marker rules</p>
			</div>
			<BlockAdd
				actions={[
					{
						label: 'Add rule',
						ariaLabel: 'Add a marker rule',
						tooltip: 'Add a rule: the same markers and line on every series',
						onadd: () => addRuleRecorded(theData)
					}
				]}
				count={theData.markerRules.length}
				empty={`A rule puts the same markers and line on ${
					theData.data.length === 1
						? `the ${theData.parentBox?.facet ? 'panel' : 'series'}`
						: `all ${theData.data.length} ${theData.parentBox?.facet ? 'panels' : 'series'}`
				}; "Make rule" on a series' markers (Data tab) makes one too`}
			/>
			{#each theData.markerRules as rule (rule.id)}
				<MarkerRuleBlock
					inner={theData}
					{rule}
					unitLabel={theData.parentBox?.facet ? 'panels' : 'series'}
				/>
			{/each}
		</div>
	{/if}
{/snippet}

{#snippet plot(theData)}
	<svg
		id={'plot' + theData.plot.parentBox.id}
		width={theData.plot.viewWidth}
		height={theData.plot.viewHeight}
		style="background: var(--surface-card); position: absolute;"
		role="presentation"
		onclick={(e) => handleClick(e)}
		ontooltip={handleTooltip}
	>
		<defs>
			<clipPath id={'actogram-clip-' + theData.plot.parentBox.id}>
				<rect
					x={theData.plot.padding.left}
					y={theData.plot.padding.top}
					width={theData.plot.plotwidth}
					height={theData.plot.plotheight}
				/>
			</clipPath>
		</defs>
		<LightBand bind:bands={theData.plot.lightBands} which="plot" />
		<!-- The X-axis -->
		<Axis
			figureStyle={theData.plot.viewStyle}
			height={theData.plot.plotheight}
			width={theData.plot.plotwidth}
			scale={scaleLinear()
				.domain([0, theData.plot.periodHrs * theData.plot.doublePlot])
				.range([0, theData.plot.plotwidth])}
			position="top"
			plotPadding={theData.plot.padding}
			axisData={theData.plot.xAxis}
			defaultLabel={theData.plot.axisTitleText.x}
			which="plot"
		/>

		{#each theData.plot.data as datum, d (d)}
			{#if datum.draw && theData.plot.rasterRows}
				<!-- More rows than pixels: every row drawn into one image (actogramRaster.js). -->
				{@const uri = rasterURI(theData.plot, datum, d)}
				{#if uri}
					<image
						href={uri}
						x={theData.plot.padding.left}
						y={theData.plot.padding.top}
						width={theData.plot.plotwidth}
						height={rasterHeight(theData.plot)}
						preserveAspectRatio="none"
						class="actogram-raster"
					/>
				{/if}
			{:else if datum.draw}
				<!-- Make the histogram for each period using new xStart/xEnd format -->
				{#each makeSeqArray(0, theData.plot.Ndays - 1, 1) as day (day)}
					<!-- The y limits are pulled out as NUMBERS first. ylims is rebuilt (new arrays)
					     whenever ANY series changes, so a scale built straight from it was a new
					     object for every row of every series, and every Hist redrew: loading N
					     series redrew N x rows bar sets N times over (review ROB-9). A primitive
					     @const only propagates when its value really changes. -->
					{@const yLo = theData.plot.ylims[d][day][0]}
					{@const yHi = theData.plot.ylims[d][day][1]}
					{@const rowHeight = theData.plot.eachplotheight}
					{@const thisScale = scaleLinear().domain([yLo, yHi]).range([rowHeight, 0])}

					{@const bins = cachedRowBins(
						datum.binsByPeriod,
						day,
						day + theData.plot.doublePlot,
						theData.plot.periodHrs,
						getBinsForPeriods
					)}
					{@const rowSpan = theData.plot.periodHrs * theData.plot.doublePlot}
					{@const rowWidth = theData.plot.plotwidth}
					{@const rowXscale = scaleLinear().domain([0, rowSpan]).range([0, rowWidth])}
					{@const rowYoffset =
						theData.plot.padding.top +
						day * (theData.plot.rowGap + theData.plot.eachplotheight) +
						theData.plot.rowGap}

					{#if bins.xStart.length > 0}
						{#if theData.plot.renderMode === 'heatmap'}
							{@const dom = theData.plot.intensityDomain[d] ?? [0, 1]}
							{#each bins.xStart as xs, bi (bi)}
								{@const x0 = rowXscale(xs) + theData.plot.padding.left}
								{@const x1 = rowXscale(bins.xEnd[bi]) + theData.plot.padding.left}
								<rect
									x={x0}
									y={rowYoffset}
									width={Math.max(0.5, x1 - x0)}
									height={theData.plot.eachplotheight}
									fill={colormapRGB(
										theData.plot.colormap,
										normaliseTo01(bins.y[bi], dom[0], dom[1])
									)}
									shape-rendering="crispEdges"
								/>
							{/each}
						{:else}
							<Hist
								xStart={bins.xStart}
								xEnd={bins.xEnd}
								y={bins.y}
								xscale={rowXscale}
								yscale={thisScale}
								colour={datum.colour}
								xoffset={theData.plot.padding.left}
								yoffset={rowYoffset}
								tooltip={true}
								hitboxHeight={theData.plot.eachplotheight}
								xDataOffset={day * theData.plot.periodHrs}
								xLabel="Time"
								xtype="string"
								xFormatter={actogramXFormatter}
								siblings={actogramSiblings}
								compact={true}
							/>
						{/if}
					{/if}
				{/each}
			{/if}
			<!-- THE MARKERS (clipped to plot area) -->
			<g clip-path={'url(#actogram-clip-' + theData.plot.parentBox.id + ')'}>
				{#each datum.ruleInstances as inst (inst.ruleId)}
					<PhaseMarker {which} marker={inst} />
				{/each}
				{#each datum.phaseMarkers as marker (marker.id)}
					<PhaseMarker {which} {marker} />
				{/each}
			</g>
		{/each}
		<!-- Too many rows to draw: say why on the plot, not a silent blank. -->
		{#if theData.plot.rowsRefusedMessage}
			<foreignObject
				x={theData.plot.padding.left}
				y={theData.plot.padding.top}
				width={Math.max(0, theData.plot.plotwidth)}
				height={Math.max(0, theData.plot.plotheight)}
			>
				<div class="actogram-refused" role="status">{theData.plot.rowsRefusedMessage}</div>
			</foreignObject>
		{/if}
		<!-- THE ANNOTATIONS -->
		{#each theData.plot.annotations as annotation (annotation.id)}
			<Annotation {which} {annotation} />
		{/each}
		<!-- The row axis's title ("Day"), reading upwards to the left of the row numbers. -->
		{#if theData.plot.axisTitleText.rows && theData.plot.Ndays > 0}
			{@const tx = (theData.plot.padding.left - 6 - theData.plot.rowLabelGutter) / 2}
			{@const ty = theData.plot.padding.top + theData.plot.plotheight / 2}
			<text
				class="row-axis-title"
				x={tx}
				y={ty}
				transform="rotate(-90, {tx}, {ty})"
				text-anchor="middle"
				dominant-baseline="central"
				font-size={theData.plot.resolvedStyle.sizes.axisLabel}
				font-family={theData.plot.resolvedStyle.fontFamily}
				fill="currentColor">{theData.plot.axisTitleText.rows}</text
			>
		{/if}
		<!-- DAY/PERIOD NUMBERS -->
		{#if theData.plot.rowLabels !== 'none' && theData.plot.Ndays > 0}
			<!-- Figure font and tick size, tick colour: these ARE the row axis's tick labels.
			     An explicit family matters most on export, where there is no stylesheet to
			     inherit from and an unstyled <text> falls back to Times. -->
			{#each labelledRows(theData.plot.Ndays) as day (day)}
				<text
					x={theData.plot.padding.left - 10}
					y={theData.plot.padding.top +
						day * (theData.plot.eachplotheight + theData.plot.rowGap) +
						theData.plot.eachplotheight / 2}
					text-anchor="end"
					dominant-baseline="central"
					font-size={theData.plot.rowLabelFontSize}
					font-family={theData.plot.resolvedStyle.fontFamily}
					fill="currentColor">{rowLabel(day)}</text
				>
			{/each}
		{/if}

		<!-- Series legend. Drawn after the data so it sits ABOVE it, and before the
		     heatmap colour-scale legend below: that one cannot be moved by the user,
		     so it must be the one left on top if the two ever overlap. The series legend
		     ships OFF and defaults to 'auto', which treats the scale bar as an obstacle
		     (see legendObstacles); an explicit top-right is handled below. -->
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

		<!-- Heatmap colour-scale legend (top corner, over the plot with a backdrop so
		     the actogram stays self-describing when exported). Uses the first drawn
		     series' global intensity domain.

		     It normally sits top-RIGHT, and a series legend placed top-right would land
		     on top of it. The scale bar is the one
		     the user cannot move, so it is the one that steps aside: while a series
		     legend is actually drawn in the top-right corner, the scale bar moves to
		     the top-LEFT instead. Only that one preset is mirrored — `custom` can be
		     anywhere, and the user placing it by hand can see the bar and go round it.
		     Gated on the series legend being SHOWN, so no figure saved before it
		     existed moves. -->
		{#if theData.plot.renderMode === 'heatmap'}
			{@const fdi = theData.plot.data.findIndex((d) => d.draw)}
			{#if fdi >= 0}
				{@const dom = theData.plot.intensityDomain[fdi] ?? [0, 1]}
				{@const legW = 96}
				{@const stepAside =
					theData.plot.legend.drawnFor(theData.plot.getLegendItems.length) &&
					theData.plot.legend.position === 'topright'}
				{@const legX =
					theData.plot.padding.left + (stepAside ? 10 : theData.plot.plotwidth - legW - 10)}
				{@const legY = theData.plot.padding.top + 6}
				{@const gradId = 'actogram-heat-legend-' + theData.plot.parentBox.id}
				<defs>
					<linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="0%">
						{#each [0, 0.2, 0.4, 0.6, 0.8, 1] as t (t)}
							<stop offset={t * 100 + '%'} stop-color={colormapRGB(theData.plot.colormap, t)} />
						{/each}
					</linearGradient>
				</defs>
				<g>
					<rect
						x={legX - 5}
						y={legY - 4}
						width={legW + 10}
						height={26}
						rx="3"
						fill="rgba(255, 255, 255, 0.82)"
						stroke="var(--color-lightness-80)"
						stroke-width="0.5"
					/>
					<rect x={legX} y={legY} width={legW} height={8} fill={'url(#' + gradId + ')'} />
					<text
						x={legX}
						y={legY + 20}
						font-size="9"
						font-family={theData.plot.resolvedStyle.fontFamily}
						fill="#555"
						text-anchor="start">{Number(dom[0]).toPrecision(3)}</text
					>
					<text
						x={legX + legW}
						y={legY + 20}
						font-size="9"
						font-family={theData.plot.resolvedStyle.fontFamily}
						fill="#555"
						text-anchor="end">{Number(dom[1]).toPrecision(3)}</text
					>
				</g>
			{/if}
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
	.time-zone-note {
		margin: var(--space-1) 0 var(--space-2);
		font-size: var(--font-xs);
		line-height: 1.4;
		color: var(--color-text-muted);
	}
	.time-zone-note + .time-zone-note {
		margin-top: 0;
	}

	/* The parent `.control-component` uses `align-items: flex-start`, so an
	   unstretched child shrinks-to-fit its widest content. When a data series has
	   wide content (long column names, previews), `.dataBlock` grew wider than the
	   control panel and its right-aligned row actions were pushed past the panel's
	   `overflow-x: hidden` clip edge. Bounding the block to the panel width keeps
	   them in view at any panel width. */
	.dataBlock,
	.markerBlock {
		width: 100%;
		min-width: 0;
		max-width: 100%;
		box-sizing: border-box;
	}

	.marker-rules,
	.markers-section,
	.annotation-container {
		width: 100%;
	}

	/* A series' markers and lines: a sub-section of its block, set off from the x and y
	   columns above it. */
	.markers-head {
		margin-top: var(--space-5);
		margin-bottom: var(--space-2);
	}

	/* The start time's date and time boxes, with the reset beside them once one is chosen. */
	.start-time-row {
		display: flex;
		align-items: center;
		gap: var(--space-1);
	}

	.actogram-refused {
		box-sizing: border-box;
		height: 100%;
		display: flex;
		align-items: center;
		justify-content: center;
		padding: var(--space-3);
		text-align: center;
		font-size: var(--font-sm);
		line-height: 1.4;
		color: var(--color-text-muted);
	}
</style>
