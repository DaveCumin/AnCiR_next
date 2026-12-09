<script module>
	import { tooltip as attachTooltip } from '$lib/utils/tooltip.js';
	import { defaultAxisLabel } from '$lib/plots/axisLabels.js';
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
	import AxisLabelInput from '$lib/components/plotbits/AxisLabelInput.svelte';
	import { commitAxisEdit } from '$lib/plots/axisEdits.js';
	import { scaleLinear } from 'd3-scale';
	import Box, {
		BoxClass,
		boxFillOpacity,
		calculateBoxPlotStats,
		presentValues
	} from '$lib/components/plotbits/Box.svelte';
	import Violin from '$lib/components/plotbits/Violin.svelte';
	import { VIOLIN_MIN_N } from '$lib/components/plotbits/helpers/violin.js';
	import { mean, sampleStd } from '$lib/utils/sampleStats.js';
	import { isInvalidValue } from '$lib/utils/stats.js';
	import { isMissingCategory } from '$lib/utils/chisquare.js';
	import { min, max } from '$lib/components/plotbits/helpers/wrangleData.js';
	import { dataSettingsScrollTo } from '$lib/components/views/dataSettingsScroll.js';
	import {
		getComparisonWarnings,
		welchTTest,
		oneWayAnova,
		tukeyKramerPostHoc,
		mannWhitneyTwoGroups,
		pairwiseMannWhitney
	} from '$lib/tableProcesses/GroupComparison.svelte';
	import { resolveCssVar } from '$lib/plots/exportStyle.js';
	import { LegendAutoLayout, rightOfPlot } from '$lib/components/plotbits/legendAuto.svelte.js';
	import { clearEnds, niceDomain } from '$lib/plots/axisDomain.js';
	import { resolveStyle } from '$lib/plots/figureStyle.js';
	import { orderCategories, numericGroupsWarning } from '$lib/plots/categoryOrder.js';
	import {
		SIG_METHODS,
		SIG_METHOD_VALUES,
		SIG_METHOD_LABELS,
		SIG_METHOD_DEFAULT,
		normaliseSigMethod,
		isNonParametricSigMethod
	} from './sigMethods.js';
	import {
		SIG_LABEL_MODES,
		SIG_LABEL_MODE_VALUES,
		SIG_LABEL_MODE_LABELS,
		SIG_LABEL_MODE_DEFAULT,
		SIG_KEY_BOTTOM_PX,
		SIG_KEY_LINE_EM,
		normaliseSigLabelMode,
		sigBracketLabel,
		sigLabelDy,
		sigStarKey,
		sigKeyLines,
		sigKeyHeight
	} from './sigLabels.js';
	import { seriesDisplayLabel } from '$lib/components/plotbits/helpers/seriesLabel.js';
	import { OverlayClass } from '$lib/components/plotbits/Overlay.svelte';
	import {
		overlayExtentOf,
		overlayLegendItems,
		overlaysFromJSON,
		overlaysToJSON
	} from '$lib/components/plotbits/overlayHost.js';

	/**
	 * The neutral swatch the point-colour picker shows while `pointColour` is null
	 * (auto). Read from the design token rather than written as a literal, so the
	 * grey can't drift from the ramp.
	 *
	 * It has to resolve to a real hex, not a `var()` string: ColourPicker parses the
	 * value with a hex regex, and — worse — its `drawPicker` assigns the current
	 * value straight back through the binding, so a `var()` here would be persisted
	 * into `pointColour` (and into saved sessions) the moment a user opens the
	 * picker's advanced panel. Memoised because the token cannot change at runtime.
	 */
	let autoPointSwatch = '';
	function neutralPointSwatch() {
		if (!autoPointSwatch)
			autoPointSwatch =
				resolveCssVar('--color-lightness-55', globalThis.document?.documentElement) || 'gray';
		return autoPointSwatch;
	}

	/**
	 * Round a value outward to a "nice" axis limit.
	 * The step is chosen based on the order of magnitude of the value so that
	 * the resulting limit always encompasses the data value.
	 *
	 * @param {number} value - The raw min or max from the data.
	 * @param {'floor'|'ceil'} direction - 'floor' for the lower limit, 'ceil' for upper.
	 * @returns {number}
	 */
	export function niceAxisLimit(value, direction) {
		if (!isFinite(value)) return value;
		if (value === 0) return 0;

		const abs = Math.abs(value);
		// Pick a "nice" step: the largest of {1, 2, 5} × 10^n that fits below abs
		const mag = Math.pow(10, Math.floor(Math.log10(abs)));
		// Always round to the full leading decade — gives generous outer padding
		const step = mag;

		if (direction === 'floor') {
			return value < 0
				? -Math.ceil(Math.abs(value) / step) * step
				: Math.floor(value / step) * step;
		} else {
			return value < 0
				? -Math.floor(Math.abs(value) / step) * step
				: Math.ceil(value / step) * step;
		}
	}

	/**
	 * The values of a series channel, [] when it is not wired. An unwired channel is a Column
	 * with refId -1, and its getData() logs "has a broken reference" on every read: a boxplot
	 * with y wired and no x (one box per series) read x in eight places and filled the console
	 * on every redraw. x is optional here, so an unwired x is not broken, only absent.
	 * @param {{ refId?: number, getData?: () => any[] } | null | undefined} col
	 * @returns {any[]}
	 */
	export function channelValues(col) {
		if (col == null || col.refId === -1 || typeof col.getData !== 'function') return [];
		return col.getData() ?? [];
	}

	export const Boxplot_defaultDataInputs = ['x', 'y'];
	export const Boxplot_controlHeaders = ['Properties', 'Data', 'Overlays'];

	// ------ Significance bar helpers ------

	// The test a method runs for this many groups (the methods: ./sigMethods.js).
	function resolveSigMethod(method, groupCount) {
		if (isNonParametricSigMethod(method)) {
			return groupCount === 2 ? 'mannwhitney' : 'kruskal';
		}
		return groupCount === 2 ? 'ttest' : 'anova';
	}

	/**
	 * Build stat-test group objects from the boxplot's data series.
	 * - If any series has a categorical x column, groups = unique x categories (pooled).
	 * - Otherwise each series becomes one group.
	 * Values follow the house rule (presentValues / isInvalidValue: a blank or text cell is
	 * missing, a numeric string is a number) and a blank category is no group: the old
	 * `v != null && !isNaN(v)` let '' through as a value and summed numeric strings as text.
	 */
	function buildSigBarGroups(data, uniqueXValues) {
		const hasCatX = data.some((d) => channelValues(d.x).length > 0);
		if (!hasCatX) {
			return data.map((d, i) => {
				const values = presentValues(channelValues(d.y));
				const n = values.length;
				const m = n > 0 ? values.reduce((a, b) => a + b, 0) / n : 0;
				const sd = n > 1 ? Math.sqrt(values.reduce((a, v) => a + (v - m) ** 2, 0) / (n - 1)) : 0;
				return { name: d.label || `Box plot ${i + 1}`, values, n, mean: m, sd };
			});
		}

		const groupMap = new Map(uniqueXValues.map((v) => [v, []]));
		data.forEach((d) => {
			const xData = channelValues(d.x);
			const yData = channelValues(d.y);
			xData.forEach((cat, i) => {
				const val = yData[i];
				if (isMissingCategory(cat) || isInvalidValue(val)) return;
				if (groupMap.has(cat)) groupMap.get(cat).push(Number(val));
			});
		});

		return uniqueXValues
			.map((cat) => {
				const values = groupMap.get(cat) ?? [];
				const n = values.length;
				const m = n > 0 ? values.reduce((a, b) => a + b, 0) / n : 0;
				const sd = n > 1 ? Math.sqrt(values.reduce((a, v) => a + (v - m) ** 2, 0) / (n - 1)) : 0;
				return { name: String(cat), values, n, mean: m, sd };
			})
			.filter((g) => g.n > 0);
	}

	/**
	 * Run pairwise significance tests and return { pairs, dataMax }.
	 * dataMax is the highest data value across all groups.
	 */
	function runSigBarStats(groups, method, alpha, showNs) {
		if (groups.length < 2) return { pairs: [], dataMax: -Infinity };

		let dataMax = -Infinity;
		groups.forEach((g) => {
			// Loop rather than Math.max(...g.values): a spread of a large group overflows the stack.
			for (const v of g.values) if (v > dataMax) dataMax = v;
		});

		const n = groups.length;
		const chosen = resolveSigMethod(method, n);
		let rawPairs = [];
		if (n === 2) {
			const useNonParam = chosen === 'mannwhitney';
			if (useNonParam) {
				const res = mannWhitneyTwoGroups(groups[0], groups[1]);
				if (res.valid)
					rawPairs = [
						{
							groupA: groups[0].name,
							groupB: groups[1].name,
							pValue: res.pValue,
							pAdjusted: res.pValue,
							significant: res.pValue < alpha
						}
					];
			} else {
				const res = welchTTest(groups[0], groups[1], alpha);
				if (res.valid)
					rawPairs = [
						{
							groupA: groups[0].name,
							groupB: groups[1].name,
							pValue: res.pValue,
							pAdjusted: res.pValue,
							significant: res.pValue < alpha
						}
					];
			}
		} else {
			const useNonParam = chosen === 'kruskal';
			if (useNonParam) {
				rawPairs = pairwiseMannWhitney(groups, alpha);
			} else {
				const aRes = oneWayAnova(groups);
				if (aRes.valid) rawPairs = tukeyKramerPostHoc(groups, aRes.msWithin, aRes.dfWithin, alpha);
			}
		}

		const filteredPairs = showNs ? rawPairs : rawPairs.filter((p) => p.significant);
		return { pairs: filteredPairs, dataMax };
	}

	/**
	 * Assign each pair to the lowest bracket level with no x-range overlap.
	 * Returns entries with { pair, i, j, level }.
	 */
	function assignBracketLevels(pairs, uniqueXValues) {
		const entries = pairs
			.map((p) => {
				const i = uniqueXValues.findIndex((v) => String(v) === p.groupA);
				const j = uniqueXValues.findIndex((v) => String(v) === p.groupB);
				return { pair: p, i: Math.min(i, j), j: Math.max(i, j), level: -1 };
			})
			.filter((e) => e.i >= 0 && e.j >= 0)
			.sort((a, b) => a.j - a.i - (b.j - b.i) || a.i - b.i);

		const levelRanges = [];
		for (const entry of entries) {
			let level = 0;
			while (true) {
				if (!levelRanges[level]) levelRanges[level] = [];
				const blocked = levelRanges[level].some((r) => !(entry.j < r.i || entry.i > r.j));
				if (!blocked) {
					levelRanges[level].push({ i: entry.i, j: entry.j });
					entry.level = level;
					break;
				}
				level++;
			}
		}
		return entries;
	}

	class BoxPlotDataClass {
		// The box style (BoxClass, sharedStyle) reads as "Box Fill opacity", "Box Stroke", ...
		static descriptors = { boxPlot: { label: 'Box' } };

		parentPlot = $state();
		x = $state();
		y = $state();
		label = $state('Box plot');
		boxPlot = $state();

		constructor(parent, dataIN) {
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

			// Blank by default; `displayLabel` falls back to the wired y column's
			// name, so titles/legends follow a rename until the user types a label.
			this.label = dataIN?.label ?? '';

			this.boxPlot = new BoxClass(dataIN?.boxPlot, this);
		}

		get displayLabel() {
			return seriesDisplayLabel(this);
		}

		getLegendItem() {
			if (!this.boxPlot.draw) return null;

			return {
				label: this.displayLabel,
				elements: [
					{
						type: 'boxplot',
						color: this.boxPlot.colour,
						fillColor: this.boxPlot.fillColour,
						// The swatch is the box: same fill, at the same opacity.
						fillOpacity: boxFillOpacity(this.boxPlot.fillOpacity)
					}
				]
			};
		}

		toJSON() {
			return {
				x: this.x,
				y: this.y,
				label: this.label,
				boxPlot: this.boxPlot.toJSON()
			};
		}

		static fromJSON(json, parent) {
			return new BoxPlotDataClass(parent, {
				x: json.x,
				y: json.y,
				label: json.label,
				// Pass the RAW boxPlot data and let the constructor build the BoxClass. It already
				// handles a missing slot (defaulting the colour from the palette, with a parent to
				// index it) — whereas BoxClass.fromJSON reads json.colour unguarded and has no
				// parent, so a series without a boxPlot (every AI/tool-emitted boxplot) threw and
				// importJson silently dropped the whole plot. For a normally-saved boxplot this is
				// identical: the constructor reads the same fields off the object either way.
				boxPlot: json.boxPlot
			});
		}
	}

	// Significance-bar type size used to be a hardcoded 11, persisted on every plot.
	// Same treatment as the legend size: a saved value EQUAL to that old default was
	// never deliberately chosen, so it is released to follow the figure. Any other
	// number is a real override and kept.
	const LEGACY_SIG_BAR_FONT_SIZE = 11;

	/** @param {number | undefined | null} saved */
	function releaseLegacySigBarFontSize(saved) {
		if (typeof saved !== 'number' || !Number.isFinite(saved)) return null;
		return saved === LEGACY_SIG_BAR_FONT_SIZE ? null : saved;
	}

	export class Boxplotclass {
		// The overlay host contract (components/plotbits/overlayHost.js): HORIZONTAL reference
		// lines (a threshold, a control-group mean) and horizontal bands (a normal range) only.
		// The x axis is categorical (box i sits at index i), so a vertical mark has no meaning
		// here, and only the value axis widens to fit an overlay.
		static overlayCapabilities = Object.freeze({
			line: Object.freeze(['horizontal']),
			band: Object.freeze(['horizontal']),
			legend: true,
			xTime: false,
			domain: Object.freeze(['y'])
		});

		static descriptors = {
			padding: { group: 'Padding' },
			xlimsIN: { group: 'X-axis', _children: { 0: { label: 'X min' }, 1: { label: 'X max' } } },
			ylimsIN: { group: 'Y-axis', _children: { 0: { label: 'Y min' }, 1: { label: 'Y max' } } },
			showPoints: { group: 'Data points', label: 'Show points' },
			pointJitter: { group: 'Data points', label: 'Jitter', step: 0.05 },
			pointSize: { group: 'Data points', label: 'Point size', step: 0.5 },
			pointOpacity: { group: 'Data points', label: 'Point opacity', step: 0.05 },
			pointColour: { group: 'Data points', label: 'Point colour' },
			showViolin: { group: 'Violin', label: 'Show violin' },
			showBox: { group: 'Violin', label: 'Show box' },
			violinBandwidth: { group: 'Violin', label: 'Bandwidth', step: 0.1 },
			violinWidth: { group: 'Violin', label: 'Width', step: 0.05 },
			violinOpacity: { group: 'Violin', label: 'Opacity', step: 0.05 },
			// Sig-test fields are writable on every Boxplot. Surfacing them in the
			// multi-select panel is an intentional improvement over the old schema,
			// which omitted them.
			showSigBars: { group: 'Sig bars', label: 'Show sig bars' },
			sigMethod: {
				group: 'Sig bars',
				label: 'Sig method',
				input: 'select',
				// The one list (./sigMethods.js), also behind this plot's own dropdown.
				options: SIG_METHOD_VALUES,
				optionLabels: SIG_METHOD_LABELS
			},
			sigAlpha: { group: 'Sig bars', label: 'Alpha', step: 0.01 },
			showNs: { group: 'Sig bars', label: 'Show n.s.' },
			sigLabelMode: {
				group: 'Sig bars',
				label: 'Bracket labels',
				input: 'select',
				// The one list (./sigLabels.js), also behind this plot's own dropdown.
				options: SIG_LABEL_MODE_VALUES,
				optionLabels: SIG_LABEL_MODE_LABELS
			},
			sigBarThickness: { group: 'Sig bars', label: 'Thickness' },
			sigBarColor: { group: 'Sig bars', label: 'Colour' },
			sigBarFontSize: { group: 'Sig bars', label: 'Font size' },
			sigBarYOffset: { group: 'Sig bars', label: 'Y offset' },
			sigBarSpacing: { group: 'Sig bars', label: 'Spacing' }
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
		// The star key (when the brackets are labelled with stars) takes its lines off the
		// bottom of the plot area, under the x axis and its title, so it never covers the plot.
		plotheight = $derived(
			this.viewHeight - this.padding.top - this.padding.bottom - this.sigKey.height
		);
		// Width before an outside legend takes its share; see legendAuto.svelte.js.
		basePlotWidth = $derived(this.viewWidth - this.padding.left - this.padding.right);
		basePlotHeight = $derived(this.plotheight);
		plotwidth = $derived(this.basePlotWidth - this.legendLayout.reserveW);

		legendLayout = new LegendAutoLayout(this, {
			obstacles: (w, h) => this.legendObstacles(w, h),
			outside: rightOfPlot(() => ({ baseWidth: this.basePlotWidth }))
		});

		// What a legend must not cover, in px over a w x h plot area: each category's full
		// vertical extent (box, whiskers, outliers, jittered points and violin all sit inside
		// it) across most of the category's width, and the significance brackets.
		legendObstacles(w, h) {
			const xs = scaleLinear().domain([this.xlims[0], this.xlims[1]]).range([0, w]);
			const ys = scaleLinear().domain([this.ylims[0], this.ylims[1]]).range([h, 0]);
			const cats = this.uniqueXValues.map(String);
			const rects = [];
			this.data.forEach((d, idx) => {
				const yData = channelValues(d.y);
				const xRaw = channelValues(d.x);
				const label = String(d.label || `Box plot ${idx + 1}`);
				const lo = new Array(cats.length).fill(Infinity);
				const hi = new Array(cats.length).fill(-Infinity);
				for (let i = 0; i < yData.length; i++) {
					if (isInvalidValue(yData[i])) continue;
					const v = Number(yData[i]);
					const c = cats.indexOf(xRaw.length > 0 ? String(xRaw[i]) : label);
					if (c < 0) continue;
					if (v < lo[c]) lo[c] = v;
					if (v > hi[c]) hi[c] = v;
				}
				lo.forEach((vlo, c) => {
					if (vlo <= hi[c]) rects.push([xs(c - 0.45), ys(hi[c]), xs(c + 0.45), ys(vlo)]);
				});
			});
			if (this.showSigBars && this.sigBarLevels.length > 0) {
				const { dataMax } = this.sigBarResult;
				const levelStep = (this.ylims[1] - this.ylims[0]) * 0.1 * this.sigBarSpacing;
				const base = Number.isFinite(dataMax) ? dataMax : this.ylims[1];
				for (const e of this.sigBarLevels) {
					const y = ys(base + levelStep * (e.level + 1)) + this.sigBarYOffset;
					rects.push([xs(e.i), y - 16, xs(e.j), y + 6]);
				}
			}
			return [{ rects }];
		}

		xlimsIN = $state([null, null]);
		ylimsIN = $state([null, null]);

		// Overlay the raw data points on each box, with deterministic horizontal
		// jitter (see plotbits/helpers/jitter.js). `pointJitter` is the spread as a
		// fraction of the box half-width (0 = a centred column of points).
		showPoints = $state(false);
		pointJitter = $state(0.35);
		pointSize = $state(2.5); // radius in px
		pointOpacity = $state(0.6);
		// null = auto: points take each box's own colour (per-category or per-series).
		pointColour = $state(null);

		// Violin overlay (see plotbits/Violin.svelte + helpers/violin.js). All
		// defaults chosen so existing sessions render unchanged: violin off, box on.
		// `showBox` false gives a violin-only display (whiskers/median/outliers hide
		// with the box; jittered points and sig bars are independent and stay).
		showViolin = $state(false);
		showBox = $state(true);
		violinBandwidth = $state(null); // null or 0 = Silverman auto
		violinWidth = $state(0.8); // max width as a fraction of the category slot
		violinOpacity = $state(0.3);

		showSigBars = $state(false);
		sigMethod = $state(SIG_METHOD_DEFAULT); // one of SIG_METHOD_VALUES (./sigMethods.js)
		sigAlpha = $state(0.05);
		showNs = $state(false);
		// What a bracket says: 'pvalue' (the default, and what every session saved before the
		// setting existed shows) or 'stars', which draws a key under the plot (./sigLabels.js).
		sigLabelMode = $state(SIG_LABEL_MODE_DEFAULT);
		sigBarThickness = $state(1);
		sigBarColor = $state('#000000');
		// null = follow the figure's sig-bar type size. A number is a deliberate
		// override. The old default was a hardcoded 11; a saved 11 is released to follow
		// the figure (see LEGACY_SIG_BAR_FONT_SIZE), and the transitional style's
		// sigBar ratio resolves to exactly 11px, so nothing changes appearance.
		sigBarFontSize = $state(null);
		sigBarYOffset = $state(0);
		sigBarSpacing = $state(1);

		// Get all unique x values across all data series
		uniqueXValues = $derived.by(() => {
			// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local lookup built and consumed inside this $derived.by body; the returned value is a plain array, so nothing reads this collection reactively
			const allXValues = new Set();
			this.data.forEach((d, i) => {
				const xData = channelValues(d.x);
				const yData = channelValues(d.y);

				let addedAny = false;
				if (xData.length > 0) {
					xData.forEach((val, idx) => {
						const yVal = yData[idx];
						if (!isMissingCategory(val) && !isInvalidValue(yVal)) {
							allXValues.add(val);
							addedAny = true;
						}
					});
				}

				// If no category x data is provided, treat the whole series as one category
				// named by its data label so single-value columns can render one box each.
				if (!addedAny) {
					const hasAnyY = yData.some((v) => !isInvalidValue(v));
					if (hasAnyY) {
						allXValues.add(d.label || `Box plot ${i + 1}`);
					}
				}
			});
			// First appearance for text groups, numeric order when every group is a number.
			return orderCategories(allXValues);
		});

		// A numeric x with many distinct values: each number became its own box, which is
		// almost never meant (a time or measurement column wired as the groups).
		categoryWarnings = $derived.by(() => {
			const xCol = this.data.find((d) => channelValues(d.x).length > 0)?.x;
			const w = numericGroupsWarning(this.uniqueXValues, xCol?.displayName ?? '');
			return w ? [w] : [];
		});

		sigTableResult = $derived.by(() => {
			const groups = buildSigBarGroups(this.data, this.uniqueXValues);
			// Always include non-significant rows in the table, independent of bar plotting.
			return runSigBarStats(groups, this.sigMethod, this.sigAlpha, true);
		});

		// The bracket labels' type size, px: the plot's own override, else the figure style's,
		// drawn smaller in a view that draws the figure smaller (a canvas node), like the axes'
		// and the legend's type. It used to stay at full size there, so a node's labels ran
		// into each other.
		sigLabelPx = $derived(
			(this.sigBarFontSize ?? resolveStyle(this.parentBox?.style).sizes.sigBar) * this.fontScale
		);

		// The key for star labels: its lines (packed to the figure's width), their size, and the
		// height they take under the plot area. Empty unless stars are drawn on a bracket.
		sigKey = $derived.by(() => {
			const none = { lines: [], fontPx: 0, height: 0 };
			if (!this.showSigBars || normaliseSigLabelMode(this.sigLabelMode) !== 'stars') return none;
			const levels = this.sigBarLevels;
			if (levels.length === 0) return none;
			const fontPx = this.sigLabelPx;
			const entries = sigStarKey(this.sigAlpha, {
				showNs: levels.some((e) => !e.pair.significant)
			});
			const lines = sigKeyLines(entries, fontPx, this.viewWidth);
			return { lines, fontPx, height: sigKeyHeight(lines.length, fontPx) };
		});

		// The bars are the table's rows, less the non-significant ones unless "Show ns"
		// is on. Deriving them from the table runs the post-hoc once, not twice: a
		// Tukey-Kramer p is a numerical double integral per pair.
		sigBarResult = $derived.by(() => {
			if (!this.showSigBars) return { pairs: [], dataMax: -Infinity };
			const { pairs, dataMax } = this.sigTableResult;
			return { pairs: this.showNs ? pairs : pairs.filter((p) => p.significant), dataMax };
		});

		sigBarLevels = $derived.by(() => {
			const { pairs } = this.sigBarResult;
			if (pairs.length === 0) return [];
			return assignBracketLevels(pairs, this.uniqueXValues);
		});

		// Groups whose violin is gated (n < VIOLIN_MIN_N, or all values equal so no
		// density exists). Mirrors the per-series grouping the Box/Violin renderers
		// use — a series without category x data is one group named by its label —
		// and feeds the same `.data-warning` pattern the sig bars use.
		violinWarnings = $derived.by(() => {
			if (!this.showViolin) return [];
			const warnings = [];
			this.data.forEach((d, i) => {
				if (!d.boxPlot?.draw) return;
				const xData = channelValues(d.x);
				const yData = channelValues(d.y);
				// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local lookup built and consumed inside this $derived.by body; the returned value is a plain array, so nothing reads this collection reactively
				const groups = new Map();
				if (xData.length > 0) {
					xData.forEach((cat, j) => {
						const val = yData[j];
						if (isMissingCategory(cat) || isInvalidValue(val)) return;
						if (!groups.has(cat)) groups.set(cat, []);
						groups.get(cat).push(Number(val));
					});
				} else {
					const label = d.label || `Box plot ${i + 1}`;
					const vals = presentValues(yData);
					if (vals.length > 0) groups.set(label, vals);
				}
				groups.forEach((vals, cat) => {
					if (vals.length < VIOLIN_MIN_N) {
						warnings.push(
							`No violin for "${cat}": only ${vals.length} point${vals.length === 1 ? '' : 's'} (needs at least ${VIOLIN_MIN_N}).`
						);
					} else if (vals.every((v) => v === vals[0])) {
						warnings.push(`No violin for "${cat}": all values are identical.`);
					}
				});
			});
			return warnings;
		});

		sigBarWarnings = $derived.by(() => {
			if (!this.showSigBars) return [];
			const groups = buildSigBarGroups(this.data, this.uniqueXValues);
			if (groups.length < 2) return [];
			return getComparisonWarnings(
				groups,
				resolveSigMethod(this.sigMethod, groups.length),
				this.sigAlpha
			);
		});

		ylims = $derived.by(() => {
			let ymin = Infinity;
			let ymax = -Infinity;

			this.data.forEach((d) => {
				const validData = presentValues(channelValues(d.y));
				if (validData.length > 0) {
					ymin = min([ymin, ...validData]);
					ymax = max([ymax, ...validData]);
				}
			});

			// Overlays (reference lines / bands) widen the automatic range BEFORE the nice
			// rounding and the significance-bracket headroom below, so the axis still ends on a
			// round number and the brackets still fit above the data in the widened range. The
			// user's limits still win.
			const ext = overlayExtentOf(this.overlays, 'y');
			if (ext) {
				ymin = Math.min(ymin, ext[0]);
				ymax = Math.max(ymax, ext[1]);
			}

			if (ymin === Infinity || ymax === -Infinity) {
				return [0, 10];
			}

			// Round from the data's span (niceDomain), not each end to its own decade: 22.5 .. 23.3
			// used to become 20 .. 30.
			const nice = niceDomain(ymin, ymax, this.yAxis?.nticks ?? 5);
			const yBot = this.ylimsIN[0] != null ? this.ylimsIN[0] : nice[0];
			let yTop = this.ylimsIN[1] != null ? this.ylimsIN[1] : nice[1];

			// Extend top to accommodate sig bar brackets when auto-scaling
			if (this.showSigBars && this.ylimsIN[1] == null) {
				const levels = this.sigBarLevels;
				if (levels.length > 0) {
					const { dataMax } = this.sigBarResult;
					const dataRange = yTop - yBot;
					const numLevels = Math.max(...levels.map((e) => e.level)) + 1;
					const base = Number.isFinite(dataMax) ? dataMax : ymax;
					const levelStep = dataRange * 0.1 * this.sigBarSpacing;
					const topNeeded = base + levelStep * (numLevels + 1);
					if (topNeeded > yTop) yTop = niceDomain(yBot, topNeeded, this.yAxis?.nticks ?? 5)[1];
					// The brackets are DRAWN a tenth of the FINAL axis apart per level, not of the
					// range it had before it was widened above, so with five or more levels the top
					// bracket landed above the axis and its label was cut off at the figure's edge.
					// Widen until the axis holds its top bar: with k = that share of the axis, the bar
					// is at base + k (yTop - yBot), which is within the axis from the yTop below on.
					const k = 0.1 * this.sigBarSpacing * numLevels;
					if (k > 0 && k < 1) {
						const fits = (base - k * yBot) / (1 - k);
						if (fits > yTop + 1e-9 * Math.abs(yTop - yBot)) {
							yTop = niceDomain(yBot, fits, this.yAxis?.nticks ?? 5)[1];
						}
					}
				}
			}

			// A whisker cap at the data minimum must not be drawn on the x axis line.
			return clearEnds([yBot, yTop], ymin, ymax, 4, this.plotheight, {
				autoLo: this.ylimsIN[0] == null,
				autoHi: this.ylimsIN[1] == null
			});
		});

		// X-axis is categorical (0 to n-1 for n unique values)
		xlims = $derived.by(() => {
			const numCategories = this.uniqueXValues.length;
			if (numCategories === 0) {
				return [0, 1];
			}

			return [
				this.xlimsIN[0] != null ? this.xlimsIN[0] : -0.5,
				this.xlimsIN[1] != null ? this.xlimsIN[1] : numCategories - 0.5
			];
		});

		xAxis = $state();
		// The titles drawn while an axis label is empty: the wired column's name (plots/axisLabels.js).
		defaultXLabel = $derived(defaultAxisLabel(this.data.map((d) => d.x)));
		defaultYLabel = $derived(defaultAxisLabel(this.data.map((d) => d.y)));
		yAxis = $state();
		sigBarPreviewStart = $state(1);

		getSigBarPreviewPairs(count = 6) {
			const start = Math.max(0, this.sigBarPreviewStart - 1);
			return this.sigTableResult.pairs.slice(start, start + count);
		}

		constructor(parent, dataIN) {
			this.parentBox = parent;
			this.legend = new LegendClass(dataIN?.legend);
			this.xAxis = AxisClass.withDefaults(dataIN?.xAxis, { gridlines: false });
			this.yAxis = AxisClass.withDefaults(dataIN?.yAxis);
			if (dataIN) {
				this.addData(dataIN);
			}
		}

		getAutoScaleValues() {
			let axisWidths = { left: null, right: null, top: null, bottom: null };
			const plotRoot = document.getElementById('plot' + this.parentBox.id);
			if (!plotRoot) {
				return axisWidths;
			}
			// getBoundingClientRect() is in SCREEN pixels, magnified by the canvas
			// zoom (the plot renders inside a CSS scale() transform). Padding is in
			// SVG user units, so divide the measured deltas back out by the effective
			// scale — otherwise padding grows with zoom and jumps when re-measured at
			// a different zoom (e.g. when the control panel opens). See Scatterplot.
			// An SVG that is not laid out (display: none, a zero-size host) has no rects to
			// measure: every delta below would be 0 / 0, and NaN padding blanks the whole plot.
			const renderedWidth = plotRoot.getBoundingClientRect().width;
			if (!(renderedWidth > 0)) return axisWidths;
			const scale =
				Number(plotRoot.getAttribute('width')) > 0
					? renderedWidth / Number(plotRoot.getAttribute('width'))
					: 1;

			const allLeftAxes = document
				.getElementById('plot' + this.parentBox.id)
				?.getElementsByClassName('axis-left');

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

			const allBottomAxes = document
				.getElementById('plot' + this.parentBox.id)
				.getElementsByClassName('axis-bottom');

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
			this.data.push(new BoxPlotDataClass(this, dataIN));
		}

		removeData(idx) {
			this.data.splice(idx, 1);
		}

		// One series whose boxes are coloured per CATEGORY (Box/Violin `useCategoryColour`).
		// Category colours outrank the series colour there, so each box has its own colour and
		// the x axis already names every group.
		categoryColoured = $derived(
			this.data.length === 1 &&
				this.uniqueXValues.length > 1 &&
				channelValues(this.data[0].x).length > 0
		);

		getLegendItems = $derived.by(() => {
			// A legend would show ONE swatch, in the first category's colour, for boxes that are
			// all different colours: it identifies nothing and misattributes a colour. With no
			// items the legend draws nothing (box, violin and points variants alike); a second
			// series brings it back, since colour then identifies the series again.
			// A labelled overlay is still its own entry: it names a reference mark, not a colour.
			if (this.categoryColoured) return overlayLegendItems(this.overlays);
			const items = [];
			this.data.forEach((datum) => {
				const legendItem = datum.getLegendItem();
				if (legendItem) {
					items.push(legendItem);
				}
			});
			// Then every enabled overlay that carries a label.
			items.push(...overlayLegendItems(this.overlays));
			return items;
		});

		// ---- overlay host (components/plotbits/overlayHost.js) ----------------------------
		// Horizontal reference lines and shaded bands, in draw order.
		overlays = $state([]);
		// The plot's own axes: category index on x (box i at i), values on y.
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

		/** The draw context every overlay's geometry() takes (the category index range). */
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
			return this.data[0]?.boxPlot?.colour ?? null;
		}

		/** The remedy an Overlays-tab block offers when its mark is outside the visible range. */
		overlayRangeHint(axis) {
			if (axis !== 'y') return null;
			return this.ylimsIN[0] != null || this.ylimsIN[1] != null
				? 'The y axis has fixed limits; reset them in Properties to fit it.'
				: null;
		}

		getDownloadData() {
			const allCategories = [...this.uniqueXValues];
			const multiSeries = this.data.length > 1;

			// Compute stats for every series × category up front
			const seriesStats = this.data.map((datum, d) => {
				const label = datum.label || `Data ${d}`;
				const xData = channelValues(datum.x);
				const yData = channelValues(datum.y);
				// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local lookup built and consumed inside this $derived.by body; the returned value is a plain array, so nothing reads this collection reactively
				const groups = new Map();
				// The house rule (isInvalidValue) decides what is missing, and the rest is converted
				// with Number(): `!isNaN(val)` let '' and ' ' through, which the mean skipped but
				// the SD read as 0 (STAT-23).
				xData.forEach((cat, i) => {
					const val = yData[i];
					if (isMissingCategory(cat) || isInvalidValue(val)) return;
					if (!groups.has(cat)) groups.set(cat, []);
					groups.get(cat).push(Number(val));
				});

				if (groups.size === 0) {
					const fallback = presentValues(yData);
					if (fallback.length) groups.set(label, fallback);
				}
				// Pre-compute stats per category
				// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local per-series stats lookup; it is read back into plain arrays inside this same $derived.by and never in markup
				const statsMap = new Map();
				allCategories.forEach((cat) => {
					const vals = groups.get(cat) ?? [];
					const box = calculateBoxPlotStats(vals, {
						method: datum.boxPlot.outlierMethod,
						iqrMultiplier: datum.boxPlot.iqrMultiplier,
						zThreshold: datum.boxPlot.zThreshold
					});
					if (!box || vals.length === 0) {
						statsMap.set(cat, null);
						return;
					}
					// Sample SD (n - 1), as DescribeData and pandas' describe report it; the population
					// SD made [1,2,3,4] 1.118 here and 1.291 in DescribeData (STAT-23).
					statsMap.set(cat, {
						count: vals.length,
						mean: mean(vals),
						std: sampleStd(vals),
						min: box.min,
						q1: box.q1,
						median: box.q2,
						q3: box.q3,
						max: box.max,
						outliers: box.outliers
					});
				});
				return { label, statsMap };
			});

			// Find the maximum number of outliers across all series × categories
			let maxOutliers = 0;
			seriesStats.forEach(({ statsMap }) => {
				statsMap.forEach((s) => {
					if (s) maxOutliers = Math.max(maxOutliers, s.outliers.length);
				});
			});

			const statKeys = [
				'count',
				'mean',
				'std',
				'min',
				'25%',
				'50%',
				'75%',
				'max',
				'n_outliers',
				...Array.from({ length: maxOutliers }, (_, i) => `outlier_${i + 1}`)
			];

			const headers = multiSeries
				? ['DataSeries', 'Stat', ...allCategories.map(String)]
				: ['Stat', ...allCategories.map(String)];

			const rows = [];
			seriesStats.forEach(({ label, statsMap }) => {
				statKeys.forEach((key) => {
					const row = multiSeries ? [label, key] : [key];
					allCategories.forEach((cat) => {
						const s = statsMap.get(cat);
						if (!s) {
							row.push('');
							return;
						}
						switch (key) {
							case 'count':
								row.push(s.count);
								break;
							case 'mean':
								row.push(s.mean);
								break;
							case 'std':
								row.push(s.std);
								break;
							case 'min':
								row.push(s.min);
								break;
							case '25%':
								row.push(s.q1);
								break;
							case '50%':
								row.push(s.median);
								break;
							case '75%':
								row.push(s.q3);
								break;
							case 'max':
								row.push(s.max);
								break;
							case 'n_outliers':
								row.push(s.outliers.length);
								break;
							default: {
								const idx = parseInt(key.split('_')[1]) - 1;
								row.push(s.outliers[idx] ?? '');
							}
						}
					});
					rows.push(row);
				});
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
				showPoints: this.showPoints,
				pointJitter: this.pointJitter,
				pointSize: this.pointSize,
				pointOpacity: this.pointOpacity,
				pointColour: this.pointColour,
				showViolin: this.showViolin,
				showBox: this.showBox,
				violinBandwidth: this.violinBandwidth,
				violinWidth: this.violinWidth,
				violinOpacity: this.violinOpacity,
				showSigBars: this.showSigBars,
				sigMethod: this.sigMethod,
				sigAlpha: this.sigAlpha,
				showNs: this.showNs,
				sigLabelMode: this.sigLabelMode,
				sigBarThickness: this.sigBarThickness,
				sigBarColor: this.sigBarColor,
				sigBarFontSize: this.sigBarFontSize,
				sigBarYOffset: this.sigBarYOffset,
				sigBarSpacing: this.sigBarSpacing,
				overlays: overlaysToJSON(this.overlays)
			};
		}

		static fromJSON(parent, json) {
			if (!json) {
				return new Boxplotclass(parent, null);
			}

			const chart = new Boxplotclass(parent, null);
			// Keep the constructor defaults when a field is absent — a partial inner
			// (e.g. a Quick-Plot spawn passing just `{ data }`) must still yield valid
			// layout, or plotheight reads `undefined.top`. Mirrors CircularPhase.
			chart.padding = json.padding ?? chart.padding;
			chart.paddingAuto = json.paddingAuto ?? null;
			chart.xlimsIN = json.xlimsIN ?? chart.xlimsIN;
			chart.ylimsIN = json.ylimsIN ?? chart.ylimsIN;

			// Support both new AxisClass format and old individual properties
			if (json.xAxis) {
				chart.xAxis = AxisClass.fromJSON(json.xAxis);
			} else {
				chart.xAxis = new AxisClass({
					label: json.xlabel ?? '',
					gridlines: json.xgridlines ?? false
				});
			}
			if (json.yAxis) {
				chart.yAxis = AxisClass.fromJSON(json.yAxis);
			} else {
				chart.yAxis = new AxisClass({
					label: json.ylabel ?? '',
					gridlines: json.ygridlines ?? true
				});
			}

			if (json.data) {
				chart.data = json.data.map((d) => BoxPlotDataClass.fromJSON(d, chart));
			} else if (json.dataIn) {
				// Creation-time hint: wire raw column refs via the live addData path so
				// undo/redo of a brand-new plot replays its data wiring (see addPlot op).
				chart.addData(json.dataIn);
			}

			chart.legend = LegendClass.fromJSON(json.legend);
			chart.showPoints = json.showPoints ?? false;
			chart.pointJitter = json.pointJitter ?? 0.35;
			chart.pointSize = json.pointSize ?? 2.5;
			chart.pointOpacity = json.pointOpacity ?? 0.6;
			chart.pointColour = json.pointColour ?? null;
			chart.showViolin = json.showViolin ?? false;
			chart.showBox = json.showBox ?? true;
			// `??` keeps a saved 0 (explicit "auto"), while a missing field stays null;
			// both mean Silverman auto at compute time but the user's entry round-trips.
			chart.violinBandwidth = json.violinBandwidth ?? null;
			chart.violinWidth = json.violinWidth ?? 0.8;
			chart.violinOpacity = json.violinOpacity ?? 0.3;
			chart.showSigBars = json.showSigBars ?? false;
			// An old value (the multi-select panel's 'tukey' / 'ttest' / 'mannwhitney') loads as the
			// method it always ran; see ./sigMethods.js.
			chart.sigMethod = normaliseSigMethod(json.sigMethod);
			chart.sigAlpha = json.sigAlpha ?? 0.05;
			chart.showNs = json.showNs ?? false;
			// Absent before v82.74: those sessions showed the p-value, and still do.
			chart.sigLabelMode = normaliseSigLabelMode(json.sigLabelMode);
			chart.sigBarThickness = json.sigBarThickness ?? 1;
			chart.sigBarColor = json.sigBarColor ?? '#000000';
			chart.sigBarFontSize = releaseLegacySigBarFontSize(json.sigBarFontSize);
			chart.sigBarYOffset = json.sigBarYOffset ?? 0;
			chart.sigBarSpacing = json.sigBarSpacing ?? 1;
			// After the series, as on every host. A session saved before the boxplot had
			// overlays carries none; a saved vertical mark is coerced to horizontal.
			overlaysFromJSON(chart, json);
			return chart;
		}
	}

	export const definition = {
		defaultDataInputs: Boxplot_defaultDataInputs,
		controlHeaders: Boxplot_controlHeaders,
		optionalDataInputs: ['x'],
		plotClass: Boxplotclass
	};
</script>

<script>
	import { formatP } from '$lib/utils/formatNumber.js';
	import NumberWithUnits, { numberOrNull } from '$lib/components/inputs/NumberWithUnits.svelte';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import ColourPicker from '$lib/components/inputs/ColourPicker.svelte';
	import Icon from '$lib/icons/Icon.svelte';
	import { appState } from '$lib/core/core.svelte';

	// Mirror for the sig-bar size control: shows the size actually drawn (inherited
	// from the figure, or overridden) and only writes an override on a real edit. See
	// the matching note in Legend.svelte for why binding the nullable field directly
	// was unsafe.
	let sigBarSizeInput = $state(0);
	$effect(() => {
		const eff =
			theData?.sigBarFontSize ??
			resolveStyle(theData?.parentBox?.style ?? theData?.plot?.parentBox?.style).sizes.sigBar;
		sigBarSizeInput = Math.round(eff * 10) / 10;
	});
	import { untrack } from 'svelte';
	import { flip } from 'svelte/animate';
	import { slide } from 'svelte/transition';
	import { tick } from 'svelte';
	import Legend, { LegendClass } from '$lib/components/plotbits/Legend.svelte';
	import SeriesBlockHeader from '$lib/components/plotbits/SeriesBlockHeader.svelte';
	import DataAddHeader from '$lib/components/plotbits/DataAddHeader.svelte';
	import { categoryColourLabels } from '$lib/plots/seriesColour.js';
	import { bindAltTooltipToggle } from '$lib/components/plotbits/helpers/tooltipHelpers.js';
	import PlotTooltip from '$lib/components/plotbits/PlotTooltip.svelte';
	import OverlayLayers from '$lib/components/plotbits/OverlayLayers.svelte';
	import OverlaysTab from '$lib/components/plotbits/OverlaysTab.svelte';

	let { theData, which } = $props();
	// Prefix for the ids that tie each series row's label to its column picker.
	const labelUid = $props.id();

	let tooltip = $state({ visible: false, x: 0, y: 0, content: '' });
	const handleTooltip = bindAltTooltipToggle(
		() => tooltip,
		(v) => {
			tooltip = v;
		}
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
		if (which == 'controls') {
			theData.yAxis.label;
			theData.xAxis.label;
			theData.ylims;
			theData.xlims;

			theData.autoScalePadding('all');
		}
		//console.log($state.snapshot(theData.data));
	});

	function formatCategoryTick(value, categories) {
		const idx = Math.round(Number(value));
		if (!Number.isFinite(idx) || idx < 0 || idx >= categories.length) return '';
		return String(categories[idx]);
	}

	function hasCategoryXData(datum) {
		return channelValues(datum.x).length > 0;
	}

	function xDataForDatum(datum, idx) {
		if (hasCategoryXData(datum)) return channelValues(datum.x);
		return new Array(channelValues(datum.y).length).fill(datum.label || `Box plot ${idx + 1}`);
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
							{@attach attachTooltip('Reset the y limits to automatic')}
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

		<div class="div-line"></div>

		<div class="control-component">
			<div class="control-component-title">
				<p>Data points</p>
			</div>
			<div class="control-input-vertical">
				<ControlInput label="Show">
					<input type="checkbox" bind:checked={theData.showPoints} />
				</ControlInput>
				{#if theData.showPoints}
					<!-- Tuning knobs live behind a collapsed-by-default disclosure. The app's
					     collapse system (views/collapsibleSections.svelte.js) folds whole
					     sections by title and has no per-field advanced tier, so this reuses
					     the panel's existing <details> pattern (see "Pairwise comparisons"
					     below) as the advanced area. -->
					<details class="tp-output-panel">
						<summary class="tp-output-summary">Advanced</summary>
						<ControlInput label="Jitter">
							<NumberWithUnits bind:value={theData.pointJitter} step={0.05} min={0} max={1} />
						</ControlInput>
						<div class="control-input-horizontal">
							<ControlInput label="Size">
								<NumberWithUnits bind:value={theData.pointSize} step={0.5} min={1} max={6} />
							</ControlInput>
							<ControlInput label="Opacity">
								<NumberWithUnits bind:value={theData.pointOpacity} step={0.05} min={0.1} max={1} />
							</ControlInput>
						</div>
						<!-- null = auto: points take each box's own colour (per-category or
						     per-series). An explicit pick applies to ALL points; the reset
						     icon (same pattern as the axis-limit overrides above) restores
						     auto. Function binding so the picker can show a neutral colour
						     while the field is null without writing to it. -->
						<ControlInput label="Colour" associate={false}>
							<ColourPicker
								bind:value={
									() => theData.pointColour ?? neutralPointSwatch(),
									(v) => (theData.pointColour = v)
								}
							/>
							{#if theData.pointColour != null}
								<div class="control-component-input-icons">
									<button
										type="button"
										{@attach attachTooltip('Reset the point colour to automatic')}
										class="icon"
										onclick={() => (theData.pointColour = null)}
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
						</ControlInput>
					</details>
				{/if}
			</div>
		</div>

		<div class="div-line"></div>

		<div class="control-component">
			<div class="control-component-title">
				<p>Violin</p>
			</div>
			<div class="control-input-vertical">
				<ControlInput label="Show violin">
					<input type="checkbox" bind:checked={theData.showViolin} />
				</ControlInput>
				{#if theData.showViolin}
					<!-- Warnings stay OUTSIDE the collapsed fine-tuning area: a gated group
					     must be visible without expanding anything. -->
					{#if theData.violinWarnings.length > 0}
						<div class="data-warning">
							{#each theData.violinWarnings as warning, wi (wi)}
								<p>⚠ {warning}</p>
							{/each}
						</div>
					{/if}
					<details class="tp-output-panel">
						<summary class="tp-output-summary">Advanced</summary>
						<ControlInput label="Bandwidth">
							<!-- Empty / 0 means automatic (Silverman) — the Histogram's convention. -->
							<input
								type="number"
								step="0.1"
								min="0"
								placeholder="auto"
								value={theData.violinBandwidth ?? ''}
								oninput={(e) => {
									const n = parseFloat(e.currentTarget.value);
									theData.violinBandwidth = isNaN(n) || n <= 0 ? null : n;
								}}
							/>
						</ControlInput>
						<div class="control-input-horizontal">
							<ControlInput label="Width">
								<NumberWithUnits bind:value={theData.violinWidth} step={0.05} min={0.1} max={1} />
							</ControlInput>
							<ControlInput label="Opacity">
								<NumberWithUnits
									bind:value={theData.violinOpacity}
									step={0.05}
									min={0.05}
									max={1}
								/>
							</ControlInput>
						</div>
					</details>
				{/if}
				<!-- Plot-level box toggle: off + violin on = a violin-only display.
				     Whiskers, median and outlier rings hide with the box; the jittered
				     points and the sig bars (which key off group stats, not box
				     geometry) keep working. -->
				<ControlInput label="Show box">
					<input type="checkbox" bind:checked={theData.showBox} />
				</ControlInput>
			</div>
		</div>

		<div class="div-line"></div>

		<div class="control-component">
			<div class="control-component-title">
				<p>Significance bars</p>
			</div>
			<div class="control-input-vertical">
				<ControlInput label="Show">
					<input type="checkbox" bind:checked={theData.showSigBars} />
				</ControlInput>
				<ControlInput label="Method">
					<select bind:value={theData.sigMethod}>
						{#each SIG_METHODS as m (m.value)}
							<option value={m.value}>{m.label}</option>
						{/each}
					</select>
				</ControlInput>
				<ControlInput label="α">
					<NumberWithUnits bind:value={theData.sigAlpha} step={0.01} />
				</ControlInput>
				{#if theData.showSigBars}
					<ControlInput label="Show ns">
						<input type="checkbox" bind:checked={theData.showNs} />
					</ControlInput>
					<ControlInput label="Bracket labels">
						<select bind:value={theData.sigLabelMode} data-testid="sig-label-mode">
							{#each SIG_LABEL_MODES as m (m.value)}
								<option value={m.value}>{m.label}</option>
							{/each}
						</select>
					</ControlInput>
					<div class="control-input-horizontal">
						<ControlInput label="Bar colour" class="control-input-swatch" associate={false}>
							<ColourPicker bind:value={theData.sigBarColor} />
						</ControlInput>
						<ControlInput label="Thickness">
							<NumberWithUnits bind:value={theData.sigBarThickness} step={0.1} min={0.1} />
						</ControlInput>
					</div>
					<div class="control-input-horizontal">
						<ControlInput label="Font size">
							<NumberWithUnits
								bind:value={sigBarSizeInput}
								step={0.5}
								min={4}
								max={48}
								onInput={() => (theData.sigBarFontSize = sigBarSizeInput)}
							/>
						</ControlInput>
						<ControlInput label="Spread">
							<NumberWithUnits bind:value={theData.sigBarSpacing} step={0.1} min={0.1} />
						</ControlInput>
					</div>
					<div class="control-input-horizontal">
						<ControlInput label="Y offset">
							<NumberWithUnits bind:value={theData.sigBarYOffset} step={1} />
						</ControlInput>
					</div>
					{#if theData.sigBarWarnings.length > 0}
						<div class="data-warning">
							{#each theData.sigBarWarnings as warning, wi (wi)}
								<p>⚠ {warning}</p>
							{/each}
						</div>
					{/if}
				{/if}

				{#if theData.sigTableResult.pairs.length > 0}
					<details class="tp-output-panel">
						<summary class="tp-output-summary">Pairwise comparisons</summary>
						{#each theData.getSigBarPreviewPairs() as pair, pi (pi)}
							<div class="control-input-horizontal">
								<div class="control-input">
									<p><strong>{pair.groupA}</strong> vs <strong>{pair.groupB}</strong></p>
									<p>
										<strong>p-value:</strong>
										{formatP(pair.pValue, { missing: 'NaN' })}
									</p>
									<p>
										<strong>p-adjusted:</strong>
										{Number.isFinite(pair.pAdjusted) ? pair.pAdjusted.toPrecision(4) : 'NaN'}
									</p>
									<p>
										<strong>Significant:</strong>
										{pair.significant ? 'Yes' : 'No'}
									</p>
								</div>
							</div>
						{/each}
					</details>
				{/if}
			</div>
		</div>
	{:else if appState.currentControlTab === 'overlays'}
		<OverlaysTab inner={theData} />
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
									{@attach attachTooltip('Clear the category column')}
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
						{#if i === 0 && theData.categoryWarnings.length > 0}
							<div class="data-warning">
								{#each theData.categoryWarnings as warning, wi (wi)}
									<p>⚠ {warning}</p>
								{/each}
							</div>
						{/if}
						<div class="y-select">
							<ControlInput label="Values (y)" associate={false} id="{labelUid}-y-{datum.y.id}"
							></ControlInput>
							<Column labelledby="{labelUid}-y-{datum.y.id}" col={datum.y} canChange={true} />
						</div>

						<Box
							boxPlotData={datum.boxPlot}
							x={xDataForDatum(datum, i)}
							y={channelValues(datum.y)}
							uniqueXValues={theData.uniqueXValues}
							seriesIndex={i}
							totalSeries={theData.data.length}
							dodgeEnabled={hasCategoryXData(datum)}
							xscale={theData.overlayXScale}
							yscale={theData.overlayYScale}
							xoffset={0}
							yoffset={0}
							which="controls"
							categoryColoursActive={categoryColourLabels(theData.parentBox).length > 0}
						/>
					</div>
					<div class="div-line"></div>
				</div>
			{/each}
		</div>
	{/if}
{/snippet}

{#snippet plot(theData)}
	<svg
		id={'plot' + theData.plot.parentBox.id}
		width={theData.plot.viewWidth}
		height={theData.plot.viewHeight}
		viewBox="0 0 {theData.plot.viewWidth} {theData.plot.viewHeight}"
		style="background: var(--surface-card); position: absolute;"
		ontooltip={handleTooltip}
	>
		<!-- Y-axis -->
		<Axis
			figureStyle={theData.plot.viewStyle}
			height={theData.plot.plotheight}
			width={theData.plot.plotwidth}
			scale={theData.plot.overlayYScale}
			position="left"
			plotPadding={theData.plot.padding}
			axisData={theData.plot.yAxis}
			defaultLabel={theData.plot.defaultYLabel}
			which="plot"
		/>

		<!-- X-axis with custom categorical labels -->
		<Axis
			figureStyle={theData.plot.viewStyle}
			height={theData.plot.plotheight}
			width={theData.plot.plotwidth}
			scale={theData.plot.overlayXScale}
			position="bottom"
			plotPadding={theData.plot.padding}
			axisData={getXAxisForManualCategories(theData.plot.xAxis, theData.plot.uniqueXValues)}
			tickFormat={(d) => formatCategoryTick(d, theData.plot.uniqueXValues)}
			defaultLabel={theData.plot.defaultXLabel}
			which="plot"
		/>

		<!-- Shaded bands beneath the violins, boxes and points. -->
		<OverlayLayers inner={theData.plot} layer="bands" />

		<!-- Violin overlays: rendered BEFORE the boxes so every violin sits behind
		     every box, median line, and jittered point. -->
		{#if theData.plot.showViolin}
			{#each theData.plot.data as datum, i (i)}
				{#if channelValues(datum.y).length > 0}
					<Violin
						boxPlotData={datum.boxPlot}
						x={xDataForDatum(datum, i)}
						y={channelValues(datum.y)}
						uniqueXValues={theData.plot.uniqueXValues}
						useCategoryColour={theData.plot.categoryColoured}
						monochrome={theData.plot.parentBox?.style?.monochrome === true}
						seriesIndex={i}
						totalSeries={theData.plot.data.length}
						dodgeEnabled={hasCategoryXData(datum)}
						bandwidth={theData.plot.violinBandwidth}
						violinWidth={theData.plot.violinWidth}
						violinOpacity={theData.plot.violinOpacity}
						xscale={theData.plot.overlayXScale}
						yscale={theData.plot.overlayYScale}
						xoffset={theData.plot.padding.left}
						yoffset={theData.plot.padding.top}
					/>
				{/if}
			{/each}
		{/if}

		<!-- Box plots -->
		{#each theData.plot.data as datum, i (i)}
			{#if channelValues(datum.y).length > 0}
				{@const xScale = theData.plot.overlayXScale}
				{@const yScale = theData.plot.overlayYScale}

				<Box
					boxPlotData={datum.boxPlot}
					x={xDataForDatum(datum, i)}
					y={channelValues(datum.y)}
					uniqueXValues={theData.plot.uniqueXValues}
					useCategoryColour={theData.plot.categoryColoured}
					monochrome={theData.plot.parentBox?.style?.monochrome === true}
					seriesIndex={i}
					totalSeries={theData.plot.data.length}
					dodgeEnabled={hasCategoryXData(datum)}
					showPoints={theData.plot.showPoints}
					pointJitter={theData.plot.pointJitter}
					pointSize={theData.plot.pointSize}
					pointOpacity={theData.plot.pointOpacity}
					pointColour={theData.plot.pointColour}
					showBox={theData.plot.showBox}
					xscale={xScale}
					yscale={yScale}
					xoffset={theData.plot.padding.left}
					yoffset={theData.plot.padding.top}
					which="plot"
				/>
			{/if}
		{/each}

		<!-- Reference lines above the boxes and points, beneath the legend and the brackets. -->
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

		<!-- Significance brackets -->
		{#if theData.plot.showSigBars && theData.plot.sigBarLevels.length > 0}
			{@const sigXScale = theData.plot.overlayXScale}
			{@const sigYScale = theData.plot.overlayYScale}
			{@const { dataMax } = theData.plot.sigBarResult}
			{@const dataRange = theData.plot.ylims[1] - theData.plot.ylims[0]}
			{@const levelStep = dataRange * 0.1 * theData.plot.sigBarSpacing}
			{#each theData.plot.sigBarLevels as entry, ei (ei)}
				{@const xi = sigXScale(entry.i) + theData.plot.padding.left}
				{@const xj = sigXScale(entry.j) + theData.plot.padding.left}
				{@const barYData =
					(Number.isFinite(dataMax) ? dataMax : theData.plot.ylims[1]) +
					levelStep * (entry.level + 1)}
				{@const barY = sigYScale(barYData) + theData.plot.padding.top + theData.plot.sigBarYOffset}
				<line
					x1={xi}
					y1={barY + 4}
					x2={xi}
					y2={barY}
					stroke={theData.plot.sigBarColor}
					stroke-width={theData.plot.sigBarThickness}
				/>
				<line
					x1={xi}
					y1={barY}
					x2={xj}
					y2={barY}
					stroke={theData.plot.sigBarColor}
					stroke-width={theData.plot.sigBarThickness}
				/>
				<line
					x1={xj}
					y1={barY}
					x2={xj}
					y2={barY + 4}
					stroke={theData.plot.sigBarColor}
					stroke-width={theData.plot.sigBarThickness}
				/>
				<!-- The label (the p-value, or stars: ./sigLabels.js) sits ON its bracket (so the
				     bracket levels keep their spacing), with a halo in the plot's own background
				     colour (paint-order: stroke first) that parts the bar behind the text. The halo
				     colour is a CSS variable, which the export resolves like every other paint
				     (exportStyle.js). -->
				{@const sigFont = theData.plot.sigLabelPx}
				{@const sigText = sigBracketLabel(
					entry.pair.pAdjusted,
					theData.plot.sigLabelMode,
					theData.plot.sigAlpha
				)}
				<text
					x={(xi + xj) / 2}
					y={barY + sigFont / 3 - 2 + sigLabelDy(sigText, sigFont)}
					text-anchor="middle"
					font-size={sigFont}
					fill={theData.plot.sigBarColor}
					stroke="var(--surface-card)"
					stroke-width="4"
					stroke-linejoin="round"
					paint-order="stroke"
				>
					{sigText}</text
				>
			{/each}
			<!-- The key to the stars, under the x axis and its title (the plot area gave up
			     sigKey.height for it), so it is in every export and covers nothing. -->
			{#if theData.plot.sigKey.lines.length > 0}
				{@const key = theData.plot.sigKey}
				<g class="sig-key" data-testid="sig-key">
					{#each key.lines as line, li (li)}
						<text
							x={theData.plot.viewWidth / 2}
							y={theData.plot.viewHeight -
								SIG_KEY_BOTTOM_PX -
								key.fontPx * 0.25 -
								(key.lines.length - 1 - li) * key.fontPx * SIG_KEY_LINE_EM}
							text-anchor="middle"
							font-size={key.fontPx}
							fill={theData.plot.sigBarColor}>{line}</text
						>
					{/each}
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

	.tp-output-panel {
		margin-top: 0.6rem;
		padding: 0.45rem 0.55rem;
		border: 1px solid var(--stroke2, var(--color-lightness-85));
		border-radius: 0.375rem;
		background: var(--color-lightness-99);
		font-size: var(--font-xs);
		line-height: 1.25;
	}

	.tp-output-panel[open] {
		max-height: 12rem;
		overflow-y: auto;
		scrollbar-gutter: stable;
	}

	.tp-output-summary {
		cursor: pointer;
		font-weight: 600;
		position: sticky;
		top: 0;
		z-index: 1;
		background: var(--color-lightness-99);
		padding: 0.1rem 0;
	}
</style>
