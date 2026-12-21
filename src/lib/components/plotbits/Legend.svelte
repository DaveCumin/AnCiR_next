<script module>
	import Icon from '$lib/icons/Icon.svelte';
	import AttributeSelect from '$lib/components/inputs/AttributeSelect.svelte';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import NumberWithUnits from '$lib/components/inputs/NumberWithUnits.svelte';

	// Legend border defaults.
	//
	// The old default was too pale to read as a box, so legends looked unboxed even
	// though the rect was always drawn. Bumping the default alone would have fixed
	// only NEW legends: borderColor is persisted, so every saved session (including
	// all the shipped examples) would keep the faint value forever.
	//
	// So this exact string is treated as "never deliberately chosen" and upgraded on
	// load, on the same principle as an auto-assigned series colour: it was a
	// default, not a decision. Any other value is left untouched, including a
	// deliberately pale grey: the ColourPicker writes a hex literal, never this
	// token reference, so a user's choice is always distinguishable from the default
	// even when the two resolve to the same colour.
	// LEGEND_MARGIN lives in legendLayout.js (plots reserving room for an outside legend
	// need it without importing a component) and is re-exported here for existing callers.
	import {
		LEGEND_MARGIN as SHARED_LEGEND_MARGIN,
		LEGACY_LEGEND_POSITION,
		avoidsData as positionAvoidsData
	} from './legendLayout.js';
	export const LEGEND_MARGIN = SHARED_LEGEND_MARGIN;

	/**
	 * The custom fraction equivalent to each corner preset.
	 *
	 * Used when the user switches position to Custom: seeding from the corner the
	 * legend is currently in means Custom starts as "where it is now" and becomes an
	 * adjustment, rather than throwing the placement away and starting at a default.
	 */
	export const CORNER_FRACTIONS = {
		topleft: { x: 0, y: 0 },
		topright: { x: 1, y: 0 },
		bottomleft: { x: 0, y: 1 },
		bottomright: { x: 1, y: 1 }
	};

	/** @param {string} position */
	export function cornerFraction(position) {
		return CORNER_FRACTIONS[position] ?? { x: 0, y: 0 };
	}

	const LEGACY_PALE_BORDER = 'var(--color-lightness-80)';
	const DEFAULT_BORDER = 'var(--color-lightness-25)';

	// Legend type size.
	//
	// It used to be a hardcoded 12, persisted on every legend. Same problem as the
	// border colour: leaving a saved 12 in place would pin every existing legend
	// outside the type system forever, so a saved value EQUAL to that old default is
	// treated as "never deliberately chosen" and released to follow the figure. Any
	// other number is a real override and kept.
	//
	// Appearance does not change: the transitional style's legend ratio resolves to
	// exactly 12px (see TRANSITIONAL_ROLE_SCALE).
	const LEGACY_FONT_SIZE = 12;

	/** @param {number | undefined | null} saved */
	function resolveFontSize(saved) {
		if (typeof saved !== 'number' || !Number.isFinite(saved)) return null;
		return saved === LEGACY_FONT_SIZE ? null : saved;
	}

	/** @param {string | undefined | null} saved */
	function resolveBorderColour(saved) {
		if (!saved || saved === LEGACY_PALE_BORDER) return DEFAULT_BORDER;
		return saved;
	}

	/**
	 * Every position a legend can have. A NEW legend starts 'best' (NEW_LEGEND_POSITION); a
	 * saved legend keeps whatever it was saved with, so an existing figure does not rearrange
	 * itself on load. 'best' and 'auto' avoid the data (see legendLayout.js): 'best' stays
	 * inside the plot area on the least-covered spot (matplotlib's loc='best'), 'auto' may move
	 * the legend outside the plot, shrinking it, which is why it is a choice rather than the
	 * default. 'outsideright' needs the plot to reserve room, so only plots that do
	 * (canPlaceOutside) offer it.
	 */
	export const LEGEND_POSITIONS = [
		'best',
		'auto',
		'topright',
		'topleft',
		'bottomright',
		'bottomleft',
		'outsideright',
		'custom'
	];

	/**
	 * Where a saved legend with no (or an unknown) position loads: such a legend predates the
	 * field, and was top right. Also the legacy facet child's position (v76.x children never
	 * had 'auto' or 'best'; facetMigrationDefaults.js pins it).
	 */
	export const DEFAULT_POSITION = LEGACY_LEGEND_POSITION;

	/**
	 * Where a NEW legend sits: 'best', inside the plot on the spot covering the least data
	 * (v84.4, U24). History: 'topright' before 'auto' existed, 'auto' from v77.0 to v81.11 (it pushed a
	 * crowded plot's legend outside and halved the plot), 'topright' again from v81.12, which
	 * printed the legend over the data of a full scatterplot (exemplar study 18). Legends saved
	 * in each window carry their position explicitly and keep it.
	 */
	export const NEW_LEGEND_POSITION = 'best';

	export class LegendClass {
		show = $state(true);
		// One of LEGEND_POSITIONS. A new legend's; a saved one's is set in the constructor.
		position = $state(NEW_LEGEND_POSITION);
		// Free placement, used only when position === 'custom'. Stored as a FRACTION of
		// the plot area (0..1) rather than pixels, so a legend keeps its place when the
		// figure is resized — which now happens whenever a width preset is chosen.
		customX = $state(0.02);
		customY = $state(0.02);
		orientation = $state('vertical'); // vertical, horizontal
		backgroundColor = $state('rgba(255, 255, 255, 0.9)');
		// Matches the ink of the type it encloses, which is the convention for a
		// figure legend. See LEGACY_PALE_BORDER above for why saved sessions are
		// migrated rather than left on the old value.
		borderColor = $state(DEFAULT_BORDER);
		borderWidth = $state(1);
		padding = $state(8);
		itemSpacing = $state(4);
		// null = follow the figure's base type size. A number is a deliberate override.
		// The old default was a hardcoded 12; see LEGACY_FONT_SIZE.
		fontSize = $state(null);
		// A NEW legend is not drawn while it has a single entry: one series needs no key, and
		// the box only covers data (UX review 2026-12-18, U39). It appears with the second
		// entry. A saved legend keeps what it was saved with: one saved before this field
		// existed was drawn for a single entry, and still is.
		hideWhenSingle = $state(true);

		constructor(dataIN) {
			if (dataIN) {
				this.hideWhenSingle = dataIN.hideWhenSingle === true;
				this.show = dataIN.show ?? true;
				// A saved legend with no position predates the field and was top right.
				this.position = LEGEND_POSITIONS.includes(dataIN.position)
					? dataIN.position
					: DEFAULT_POSITION;
				this.customX = typeof dataIN.customX === 'number' ? dataIN.customX : 0.02;
				this.customY = typeof dataIN.customY === 'number' ? dataIN.customY : 0.02;
				this.orientation = dataIN.orientation ?? 'vertical';
				this.backgroundColor = dataIN.backgroundColor ?? 'rgba(255, 255, 255, 0.9)';
				this.borderColor = resolveBorderColour(dataIN.borderColor);
				this.borderWidth = dataIN.borderWidth ?? 1;
				this.padding = dataIN.padding ?? 8;
				this.itemSpacing = dataIN.itemSpacing ?? 4;
				this.fontSize = resolveFontSize(dataIN.fontSize);
			}
		}

		/**
		 * Build a legend from saved JSON while choosing a different DEFAULT for
		 * `show`, mirroring AxisClass.withDefaults.
		 *
		 * The six plots that have always had a legend default it ON. The ones that
		 * are gaining one now must default it OFF: every saved session already
		 * contains those plots, and a legend that switched itself on at load would
		 * silently change a figure the user had finished with. A plain
		 * `new LegendClass(json)` cannot express that, because the constructor's
		 * `?? true` is hardcoded.
		 *
		 * Spreading `{ show: false, ...json }` is NOT equivalent: a JSON object
		 * carrying an explicit `show: undefined` (hand-written or round-tripped
		 * through a tool that drops falsy values) would put that key back and fall
		 * through to `?? true`. Resolving `show` in one place avoids that.
		 *
		 * @param {any} saved persisted legend JSON, or null/undefined for a new plot
		 * @param {{ show?: boolean }} [defaults]
		 */
		static withDefaults(saved, { show = true } = {}) {
			// `new this`, not `new LegendClass`: called on a subclass (ColourScaleClass,
			// the colour-mapped plots' gradient key) this must build THAT class, or the
			// subclass's own fields are dropped on every load and the helper quietly
			// downgrades the object it was asked to restore. Identical when called on
			// LegendClass itself, which is how the eleven series legends call it.
			//
			// A NEW plot (nothing saved) gets the class's own new-legend defaults. Passing
			// `{ show }` to the constructor instead would go through the saved-legend path,
			// which would land on DEFAULT_POSITION (a saved legend's fallback), not on
			// NEW_LEGEND_POSITION.
			if (saved == null) {
				const legend = new this();
				legend.show = show;
				return legend;
			}
			return new this({ ...saved, show: saved.show ?? show });
		}

		/** Whether a legend of `count` entries is drawn: shown, and more than its single-entry rule hides. */
		drawnFor(count) {
			return !!this.show && count > (this.hideWhenSingle ? 1 : 0);
		}

		toJSON() {
			return {
				show: this.show,
				hideWhenSingle: this.hideWhenSingle,
				position: this.position,
				customX: this.customX,
				customY: this.customY,
				orientation: this.orientation,
				backgroundColor: this.backgroundColor,
				borderColor: this.borderColor,
				borderWidth: this.borderWidth,
				padding: this.padding,
				itemSpacing: this.itemSpacing,
				fontSize: this.fontSize
			};
		}

		static fromJSON(json) {
			// `new this` for the same reason as withDefaults above.
			return new this(json);
		}
	}
</script>

<script>
	import { resolveStyle } from '$lib/plots/figureStyle.js';
	import { getPointPath } from './pointShapes.js';
	import { measureLabelWidths, legendBoxSize, legendChrome } from './legendLayout.js';

	let {
		legendData,
		items = [],
		plotWidth,
		plotHeight,
		padding,
		which = 'plot',
		// 'best' or 'auto' placement as the plot resolved it: { outside, x, y } with x, y
		// relative to the plot area (legendLayout.chooseLegendPlacement). A plot that passes
		// nothing gets top right for either, which is what every legend did before 'auto'
		// existed.
		autoPlacement = null,
		// { x, y } of an OUTSIDE legend, relative to the plot area's top-left corner. Set only by
		// a plot that reserves the room (legendAuto.svelte.js); null means it cannot.
		outsidePosition = null,
		// Controls only: whether to offer 'Outside right'.
		canPlaceOutside = false,
		// This figure's style, passed by the plot that renders this legend. See the
		// note in Axis.svelte for why this is a prop and not context.
		figureStyle = null
	} = $props();

	// Tolerates null and returns the defaults.
	const resolved = $derived(resolveStyle(figureStyle));

	/**
	 * A line swatch's dash pattern, using the SAME rule Line.svelte draws with.
	 *
	 * `LineClass.stroke` is a STROKE STYLE, not a dash array: 'solid' plus three
	 * real patterns (see strokeStyles.js). Passing it straight through wrote
	 * `stroke-dasharray="solid"` into the swatch, which is not a valid value.
	 * Browsers ignore an invalid dasharray and draw a solid line, so it looked
	 * right on screen and survived unnoticed — but a SAVED SVG carried the
	 * invalid attribute out to whatever opens it next, and that is the artefact
	 * a user keeps. Mirrors the `dash` derived in Line.svelte exactly.
	 *
	 * @param {string | number | undefined | null} stroke
	 */
	function dashFor(stroke) {
		return typeof stroke === 'string' && stroke !== 'solid' ? stroke : null;
	}
	// The size actually drawn: a deliberate per-legend override, else the figure's
	// legend size. Every use goes through this — the box is sized from measured text
	// widths and line heights, so a null leaking into that maths would become NaN and
	// collapse the legend rather than merely mis-size it.
	//
	// In a workflow node the view's style carries a fontScale, and the WHOLE legend shrinks
	// by it (legendLayout.legendChrome): the figure size already includes it, and an override
	// is in figure px so it is scaled here. Must match LegendAutoLayout.fontPx, which sizes
	// the box a plot reserves.
	const legendFontSize = $derived(
		typeof legendData.fontSize === 'number' && Number.isFinite(legendData.fontSize)
			? legendData.fontSize * resolved.fontScale
			: resolved.sizes.legend
	);
	// The legend's fixed-pixel geometry (inset, swatch column, gap, spacing) at this view's
	// scale. Identity at figure size.
	const chrome = $derived(legendChrome(resolved.fontScale));

	// The control edits a LOCAL mirror, not legendData.fontSize directly.
	//
	// Binding the nullable field straight to NumberWithUnits meant its mount-time
	// clamp wrote `min` back into it, so opening the control panel turned "follow the
	// figure" into a hard 8px override. NumberWithUnits no longer clamps non-numbers,
	// but going through a mirror is the right shape regardless: the box always shows
	// the size actually being drawn (inherited or overridden), and only a real edit
	// writes an override.
	// The last corner preset the legend sat in, so switching to Custom can seed the
	// fractions from where it already is. Tracked rather than read at change time
	// because bind:value has already written 'custom' by the time onChange fires.
	let lastCorner = $state('topright');
	// Where a 'best' or 'auto' legend sat inside the plot, as custom fractions, so Custom can
	// start from there too. null when it was outside (Custom is always inside).
	let lastAutoFraction = $state(null);
	$effect(() => {
		const pos = legendData.position;
		if (pos === 'custom') return;
		lastCorner = pos;
		lastAutoFraction = null;
		if (positionAvoidsData(pos) && autoPlacement && !autoPlacement.outside) {
			const { width, height } = legendDimensions;
			const m = chrome.margin;
			const spanX = plotWidth - width - m * 2;
			const spanY = plotHeight - height - m * 2;
			lastAutoFraction = {
				x: spanX > 0 ? Math.min(1, Math.max(0, (autoPlacement.x - m) / spanX)) : 0,
				y: spanY > 0 ? Math.min(1, Math.max(0, (autoPlacement.y - m) / spanY)) : 0
			};
		}
	});

	function onPositionChange(next) {
		if (next !== 'custom') return;
		const f =
			lastAutoFraction ?? cornerFraction(positionAvoidsData(lastCorner) ? 'topright' : lastCorner);
		legendData.customX = f.x;
		legendData.customY = f.y;
	}

	const POSITION_LABELS = {
		best: 'Best (inside, least overlap)',
		auto: 'Auto (may move outside)',
		topright: 'Top right',
		topleft: 'Top left',
		bottomright: 'Bottom right',
		bottomleft: 'Bottom left',
		outsideright: 'Outside right',
		custom: 'Custom'
	};
	// 'Outside right' only where the plot reserves room for it, but always listed when it is
	// the current value, so a select never shows a value it has no option for.
	const positionOptions = $derived(
		LEGEND_POSITIONS.filter(
			(p) => p !== 'outsideright' || canPlaceOutside || legendData.position === p
		).map((value) => ({ value, label: POSITION_LABELS[value] }))
	);

	// A writable derived: shows the size being drawn, and a typed value holds until the
	// next change of legendFontSize (which the onInput below makes immediately). In FIGURE
	// px: an override is stored unscaled, so the box must not show a node's scaled size.
	let legendSizeInput = $derived(Math.round((legendFontSize / resolved.fontScale) * 10) / 10);
	// Whether to draw the box at all. The border colour and width stay on
	// legendData: this flag is house style, those are per-legend refinements.
	const showBox = $derived(resolved.legendBox !== false);

	// Label widths and the box come from legendLayout.js, the same functions a plot uses to
	// reserve room for an outside legend, so the reserved gap always matches the drawn box.
	// Family from the figure style, NOT a hardcoded 'sans-serif': measuring in the wrong
	// family makes the border not fit the text it encloses.
	let labelWidths = $derived(
		legendData.drawnFor(items.length)
			? measureLabelWidths(
					items.map((it) => it.label),
					legendFontSize,
					resolved.fontFamily
				)
			: []
	);

	let legendDimensions = $derived.by(() => {
		if (!legendData.drawnFor(items.length)) {
			return { width: 0, height: 0, contentHeight: 0, lineH: 0, padding: 0 };
		}
		const { width, height, lineH, padding } = legendBoxSize({
			labelWidths,
			fontPx: legendFontSize,
			padding: legendData.padding,
			itemSpacing: legendData.itemSpacing,
			orientation: legendData.orientation,
			scale: chrome.scale
		});
		// `lineH` and `padding` are the view-scaled values the box was built with; the items
		// are laid out with the same ones so they fill the box exactly.
		return { width, height, contentHeight: legendFontSize, lineH, padding };
	});

	// Calculate legend position
	let legendPosition = $derived.by(() => {
		if (!legendData.show) return { x: 0, y: 0 };

		const { width, height } = legendDimensions;
		const margin = chrome.margin;

		switch (legendData.position) {
			case 'best':
			case 'auto':
				if (autoPlacement?.outside && outsidePosition) return outsidePosition;
				if (autoPlacement && !autoPlacement.outside) {
					return { x: autoPlacement.x, y: autoPlacement.y };
				}
				return { x: plotWidth - width - margin, y: margin };
			case 'outsideright':
				// Top-aligned with the plot area, in the room the plot reserved. A plot that
				// reserves none falls back to the conventional corner.
				if (outsidePosition) return outsidePosition;
				return { x: plotWidth - width - margin, y: margin };
			case 'custom': {
				// Runs over the same inset area the presets use, so fraction 0 and 1 coincide
				// exactly with the left/right and top/bottom presets. Clamped, so a legend
				// can never be typed entirely off the figure and appear to have vanished.
				const fx = Math.min(1, Math.max(0, legendData.customX ?? 0));
				const fy = Math.min(1, Math.max(0, legendData.customY ?? 0));
				const spanX = Math.max(0, plotWidth - width - margin * 2);
				const spanY = Math.max(0, plotHeight - height - margin * 2);
				return { x: margin + spanX * fx, y: margin + spanY * fy };
			}
			case 'topright':
				return {
					x: plotWidth - width - margin,
					y: margin
				};
			case 'topleft':
				return {
					x: margin,
					y: margin
				};
			case 'bottomright':
				return {
					x: plotWidth - width - margin,
					y: plotHeight - height - margin
				};
			case 'bottomleft':
				return {
					x: margin,
					y: plotHeight - height - margin
				};
			default:
				return { x: margin, y: margin };
		}
	});

	let xPositions = $derived.by(() => {
		if (!legendData.drawnFor(items.length) || legendData.orientation !== 'horizontal') {
			return [];
		}

		const iconW = chrome.iconW;
		const gap = chrome.iconGap;
		const spacing = chrome.hSpacing;
		const positions = [];
		let cumulative = legendDimensions.padding;

		for (let i = 0; i < items.length; i++) {
			const labelW = labelWidths[i] ?? 0;
			positions.push(cumulative);
			cumulative += iconW + gap + labelW + spacing;
		}

		return positions;
	});
</script>

{#snippet legendControls()}
	<div class="control-component">
		<div class="control-component-title">
			<p>Legend</p>
			<button
				class="icon"
				type="button"
				aria-label="Show legend"
				aria-pressed={!!legendData.show}
				onclick={() => (legendData.show = !legendData.show)}
			>
				{#if !legendData.show}
					<Icon name="eye-slash" width={16} height={16} />
				{:else}
					<Icon name="eye" width={16} height={16} className="visible" />
				{/if}
			</button>
		</div>

		{#if legendData.show}
			<div class="control-input-horizontal">
				<ControlInput label="Position">
					<AttributeSelect
						bind:value={legendData.position}
						options={positionOptions.map((o) => o.value)}
						optionsDisplay={positionOptions.map((o) => o.label)}
						onChange={(v) => onPositionChange(v)}
					/>
				</ControlInput>
				<ControlInput label="Layout">
					<AttributeSelect
						bind:value={legendData.orientation}
						options={['vertical', 'horizontal']}
						optionsDisplay={['Vertical', 'Horizontal']}
					/>
				</ControlInput>
			</div>

			<div class="control-input-horizontal">
				{#if legendData.position === 'custom'}
					<ControlInput label="X (0-1)">
						<NumberWithUnits bind:value={legendData.customX} min={0} max={1} step={0.01} />
					</ControlInput>
					<ControlInput label="Y (0-1)">
						<NumberWithUnits bind:value={legendData.customY} min={0} max={1} step={0.01} />
					</ControlInput>
				{/if}
				<ControlInput label="Font size">
					<NumberWithUnits
						bind:value={legendSizeInput}
						min={4}
						max={48}
						step={0.5}
						onInput={() => (legendData.fontSize = legendSizeInput)}
					/>
				</ControlInput>
				<ControlInput label="Padding">
					<NumberWithUnits bind:value={legendData.padding} min={0} max={20} />
				</ControlInput>
			</div>
			<!-- A new legend is not drawn for one entry (LegendClass.hideWhenSingle). -->
			<div class="control-input-horizontal">
				<label class="control-input-checkbox">
					<input type="checkbox" bind:checked={legendData.hideWhenSingle} />
					<span class="ci-label">Hide when there is one series</span>
				</label>
			</div>
			<!--
			<div class="control-input-horizontal">
				<div class="control-input">
					<p style="color: white;">BG</p>
					<ColourPicker bind:value={legendData.backgroundColor} />
				</div>
				<div class="control-input">
					<p style="color: white;">Border</p>
					<ColourPicker bind:value={legendData.borderColor} />
				</div>
			</div>
			-->
		{/if}
	</div>
{/snippet}

{#snippet legendPlot()}
	{#if legendData.drawnFor(items.length)}
		<g
			class="plot-legend"
			transform="translate({legendPosition.x + padding.left}, {legendPosition.y + padding.top})"
		>
			<!-- background + box. `legendBox: false` drops the stroke but keeps the fill,
			     so an unboxed legend over data is still readable. -->
			<rect
				x={0}
				y={0}
				width={legendDimensions.width}
				height={legendDimensions.height}
				fill={legendData.backgroundColor}
				stroke={showBox ? legendData.borderColor : 'none'}
				stroke-width={showBox ? legendData.borderWidth : 0}
				rx={3}
			/>

			<!-- items -->
			{#each items as item, i (i)}
				{@const lineH = legendDimensions.lineH}
				{@const iconW = chrome.iconW}
				{@const gap = chrome.iconGap}
				<!-- Swatches are drawn in figure px and scaled as a group, so a node's swatch is
				     the figure's in miniature and stays inside its (scaled) column. -->
				{@const swatchScale = chrome.scale === 1 ? null : `scale(${chrome.scale})`}

				{#if legendData.orientation === 'vertical'}
					{@const itemX = legendDimensions.padding}
					{@const itemY = legendDimensions.padding + i * lineH + lineH / 2}
					<g transform="translate({itemX}, {itemY})">
						<g transform={swatchScale}>
							{#each item.elements as el, j (j)}
								{#if el.type === 'line'}
									<line
										x1={2}
										y1={0}
										x2={18}
										y2={0}
										stroke={el.color}
										stroke-width={el.strokeWidth}
										stroke-dasharray={dashFor(el.stroke)}
									/>
								{:else if el.type === 'points'}
									<path d={getPointPath(el.shape || 'circle', 10, 0, el.size)} fill={el.color} />
								{:else if el.type === 'boxplot'}
									<rect
										x={3}
										y={-6}
										width={14}
										height={12}
										fill={el.fillColor ?? 'none'}
										fill-opacity={el.fillOpacity ?? 0.3}
										stroke={el.color}
										stroke-width={2}
									/>
								{/if}
							{/each}
						</g>
						<text
							x={iconW + gap}
							y={0}
							dy="0.35em"
							font-size={legendFontSize}
							font-family={resolved.fontFamily}
							fill="black"
						>
							{item.label}
						</text>
					</g>
				{:else}
					<!-- HORIZONTAL -->
					{@const startX = xPositions[i] ?? legendDimensions.padding}
					{@const itemY = legendDimensions.height / 2}

					<g transform="translate({startX}, {itemY})">
						<g transform={swatchScale}>
							{#each item.elements as el, j (j)}
								{#if el.type === 'line'}
									<line
										x1={2}
										y1={0}
										x2={18}
										y2={0}
										stroke={el.color}
										stroke-width={el.strokeWidth}
										stroke-dasharray={dashFor(el.stroke)}
									/>
								{:else if el.type === 'points'}
									<path d={getPointPath(el.shape || 'circle', 10, 0, el.size)} fill={el.color} />
								{:else if el.type === 'boxplot'}
									<rect
										x={3}
										y={-6}
										width={14}
										height={12}
										fill={el.fillColor ?? 'none'}
										fill-opacity={el.fillOpacity ?? 0.3}
										stroke={el.color}
										stroke-width={2}
									/>
								{/if}
							{/each}
						</g>
						<text
							x={iconW + gap}
							y={0}
							dy="0.35em"
							font-size={legendFontSize}
							font-family={resolved.fontFamily}
							fill="black"
						>
							{item.label}
						</text>
					</g>
				{/if}
			{/each}
		</g>
	{/if}
{/snippet}

{#if which === 'plot'}
	{@render legendPlot()}
{:else if which === 'controls'}
	{@render legendControls()}
{/if}
