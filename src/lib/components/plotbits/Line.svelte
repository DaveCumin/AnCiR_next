<script module>
	import { line } from 'd3-shape';
	import ColourPicker from '$lib/components/inputs/ColourPicker.svelte';
	import { seriesColour } from '$lib/plots/appearanceIdentity.js';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import NumberWithUnits from '$lib/components/inputs/NumberWithUnits.svelte';
	import Icon from '$lib/icons/Icon.svelte';
	import AttributeSelect from '$lib/components/inputs/AttributeSelect.svelte';
	import { isValidStroke } from '$lib/components/plotbits/helpers/misc.js';
	import { AUTO_LINE_WIDTH } from '$lib/plots/newPlotDefaults.js';
	import { STROKE_STYLES as SHARED_STROKE_STYLES } from '$lib/components/plotbits/strokeStyles.js';

	// The dash vocabulary lives in strokeStyles.js (shared with appearanceIdentity.js
	// without an import cycle); re-exported here for the plots that pick it up from Line.
	export const STROKE_STYLES = SHARED_STROKE_STYLES;

	export class LineClass {
		// A style object reused by every line/points plot, so it opts ITSELF into the shared-
		// options panel and the AI editor (sharedControls.js) — no per-plot `descend` needed.
		static sharedStyle = true;
		// UI metadata for the multi-select shared-options panel (sharedControls.js).
		static descriptors = {
			colour: { input: 'color', label: 'Colour', group: 'Line' },
			strokeWidth: { label: 'Width', step: 0.5, group: 'Line' },
			stroke: { input: 'select', options: STROKE_STYLES, label: 'Style', group: 'Line' },
			draw: { label: 'Show', group: 'Line' },
			joinGaps: { input: 'boolean', label: 'Join gaps', group: 'Line' }
		};
		// Resolved at READ time, not stored. A series is constructed with y.refId === -1
		// and wired afterwards, so resolving in the constructor pinned nothing and the
		// identity map never engaged on the interactive path. `#explicitColour` is null
		// while the colour is automatic, which is also what toJSON writes.
		#explicitColour = $state(null);

		get colour() {
			// The pick, else the column's colour made unique within the plot (seriesColour).
			return seriesColour(this.parentData, this.#explicitColour);
		}
		set colour(v) {
			this.#explicitColour = v;
		}
		// The line's width. An automatic series (see `draw`) draws its line at the width meant
		// for a long record; a write here is a choice, and ends the automatic look.
		#strokeWidth = $state(3);
		get strokeWidth() {
			return this.parentData?.autoMarks && this.parentData.autoLine
				? AUTO_LINE_WIDTH
				: this.#strokeWidth;
		}
		set strokeWidth(v) {
			this.parentData?.pinMarks?.();
			this.#strokeWidth = v;
		}
		stroke = $state('solid');
		// Whether the line is drawn. A series whose marks are still automatic (the scatterplot's
		// `autoMarks`: a new series nobody has styled) answers for itself, from its data; a
		// write here is a choice, and makes the series keep what it shows (pinMarks).
		#draw = $state(true);
		get draw() {
			return this.parentData?.autoMarks ? !!this.parentData.autoLine : this.#draw;
		}
		set draw(v) {
			this.parentData?.pinMarks?.();
			this.#draw = v;
		}
		// When false (default) the line breaks at missing (NaN) values, leaving a
		// gap; when true it connects straight across the gap.
		joinGaps = $state(false);

		constructor(dataIN, parent) {
			this.parentData = parent;
			// The palette fallback must not assume a parent: fromJSON constructs styles before
			// the series exists, so `parent` can legitimately be undefined. Guard it, or a
			// series with no explicit colour throws "Cannot read properties of undefined
			// (reading 'parentPlot')" — and importJson then silently drops the whole plot.
			// Colour follows the COLUMN (see plots/seriesColour.js), so a series keeps
			// its identity across plots. An explicit colour always wins.
			// A saved string is a CHOICE and kept: since v72.4 an automatic colour is saved as
			// null. Sessions saved before that wrote every colour out, and the ones that were only
			// the automatic colour for the series' own place are released when the session loads,
			// where its version is known (plots/legacyAutoColours.js). Releasing here, without the
			// version, compared every series against palette entry 0 (the series list is still
			// empty while a plot's fromJSON builds it) and swallowed real picks of that colour.
			// A LineClass passed in (the plots' fromJSON builds one first) gives its OWN explicit
			// colour: reading its getter would turn an automatic colour into a pick.
			const saved = dataIN instanceof LineClass ? dataIN.#explicitColour : dataIN?.colour;
			this.#explicitColour = typeof saved === 'string' ? saved : null;
			this.strokeWidth = dataIN?.strokeWidth ?? 3;
			this.stroke = dataIN?.stroke ?? 'solid';
			this.draw = dataIN?.draw ?? true;
			this.joinGaps = dataIN?.joinGaps ?? false;
		}

		toJSON() {
			return {
				colour: this.#explicitColour,
				strokeWidth: this.strokeWidth,
				stroke: this.stroke,
				draw: this.draw,
				joinGaps: this.joinGaps
			};
		}

		// `json` may be absent entirely: a partial series (e.g. a Quick-Plot spawn, or a
		// session written by hand/by a tool) carries no `line`. Default rather than throw —
		// each plot's fromJSON calls this unguarded, and importJson drops a plot that throws.
		static fromJSON(json, parent) {
			return new LineClass(
				{
					colour: json?.colour,
					strokeWidth: json?.strokeWidth,
					stroke: json?.stroke,
					draw: json?.draw,
					joinGaps: json?.joinGaps
				},
				parent
			);
		}
	}
</script>

<script>
	import { quadtree } from 'd3-quadtree';
	import { colouredLineSegments, colouredLinePaths } from './colouredLine.js';
	import {
		buildAggregatedContent,
		computeTooltipPosition,
		dispatchTooltip,
		hideTooltip
	} from '$lib/components/plotbits/helpers/tooltipHelpers.js';

	let {
		lineData = $bindable(),
		x,
		y,
		xscale,
		yscale,
		yoffset = 0,
		xoffset = 0,
		which,
		title = 'Line',
		tooltip = false,
		xtype = 'number',
		// The x column (or its time frame) a time x belongs to, so the tooltip shows its zone.
		xZone = null,
		dataLabel = '',
		dataColour = '',
		xLabel = 'x',
		yLabel = 'y',
		// When provided, the tooltip aggregates and displays the y value at the
		// hovered x for every sibling series. Shape: [{label, colour, findYAt(x)}]
		siblings = null,
		hideOnAlt = false,
		// `which="rules"` only: reference-line positions in DATA units, drawn as full-span
		// vertical or horizontal <line>s with this line's colour/width/dash.
		positions = [],
		orientation = 'vertical',
		// `which="rules"` only: prepended to the clip-path id so it is unique in the document
		// (an overlay passes its plot and overlay ids; see plotbits/overlayDisplay.js).
		clipPrefix = '',
		// Colour the line by the series' colour-by column (colour-by plan 2026-10-20, section
		// 3.6; rules in colouredLine.js). null draws ONE path in the line colour, as before.
		// Otherwise the same shape Points takes: { idx, colours, noValueColour, values, label,
		// format }. Each segment takes its STARTING row's bucket; one path per non-empty bucket,
		// "no value" (in `noValueColour`) first; solid, with round caps and joins.
		colourBy = null
	} = $props();
	let width = $derived(xscale.range()[1]);
	let height = $derived(yscale.range()[0]);
	let clipKey = $derived(`line-${xoffset}-${yoffset}-${width}-${height}`);

	let qt;

	let theline = $derived.by(() => {
		// Props read ONCE into locals: every prop read is a getter (a signal read when the parent
		// passed an expression), and the per-point callbacks below run once per sample (ROB-9).
		const ld = lineData;
		if (!ld?.draw) return null;
		const xv = x;
		const yv = y;
		if (!xv || !yv) return null;
		const sx = xscale;
		const sy = yscale;
		const ox = xoffset;
		const oy = yoffset;
		const joinGaps = ld.joinGaps;

		const points = xv.map((xVal, i) => ({ x: xVal, y: yv[i], i }));
		const isValid = (d) => d.x != null && d.y != null && !isNaN(d.x) && !isNaN(d.y);

		// Valid points drive the "< 2 points → no line" guard and the hover quadtree
		// (clipping to the visible area is handled by the clipPath in the markup).
		const validData = points.filter(isValid);
		if (validData.length < 2) return null;

		let lineGenerator = line()
			.x((d) => sx(d.x))
			.y((d) => sy(d.y));

		//Can add more line options (curves) here later
		// eg (also import the curve from 'd3-shape'):
		// lineGenerator = lineGenerator.curve(curveBundle.beta(0.5));

		//Set up the quadtree for hovering
		if (tooltip) {
			qt = quadtree()
				.x((d) => sx(d.x) + ox)
				.y((d) => sy(d.y) + oy)
				.addAll(validData);
		}

		// Coloured by a column: segments grouped by their starting row's colour bucket, with
		// the same gap rule as the plain line below (colouredLine.js).
		const cb = colourBy;
		if (cb?.idx && cb?.colours) {
			const K = cb.colours.length;
			const { groups } = colouredLineSegments(xv, yv, cb.idx, { K, joinGaps });
			return colouredLinePaths(groups, xv, yv, sx, sy).map(({ group, d }) => ({
				key: group === 0 ? 'none' : `b${group - 1}`,
				stroke: group === 0 ? (cb.noValueColour ?? ld.colour) : cb.colours[group - 1],
				d
			}));
		}

		// Default: break the path at missing (NaN) values so gaps are left rather
		// than bridged. "Join gaps" drops the missing points so the line connects
		// straight across.
		if (joinGaps) {
			return lineGenerator(validData);
		}
		lineGenerator.defined(isValid);
		return lineGenerator(points);
	});

	function handleHover(e) {
		if (!tooltip || !qt) return;

		if (hideOnAlt && e.altKey) {
			hideTooltip(e.target);
			return;
		}

		const mouseX = e.offsetX;
		const mouseY = e.offsetY;
		const closest = qt.find(mouseX, mouseY);

		if (!closest) {
			hideTooltip(e.target);
			return;
		}

		const series = siblings
			? siblings.map((s) => ({
					label: s.label,
					colour: s.colour,
					yValue: s.findYAt ? s.findYAt(closest.x) : null
				}))
			: [
					{
						label: dataLabel,
						colour: dataColour || lineData.colour,
						yValue: closest.y,
						yLabel
					}
				];

		// A coloured line names the colour value of the nearest row, as coloured points do.
		const cb = colourBy;
		const extra =
			cb?.values && cb.label
				? [
						{
							label: cb.label,
							value: cb.format
								? cb.format(cb.values[closest.i])
								: String(cb.values[closest.i] ?? 'no value')
						}
					]
				: [];
		const content = buildAggregatedContent({
			xLabel: xLabel || 'x',
			xValue: closest.x,
			xtype,
			xZone,
			series,
			extra
		});

		const { x: xPos, y: yPos } = computeTooltipPosition(e.clientX, e.clientY);
		dispatchTooltip(e.target, { visible: true, x: xPos, y: yPos, content });
	}

	function handleMouseLeave(e) {
		if (!tooltip) return;
		hideTooltip(e.target);
	}
</script>

{#snippet controls(lineData)}
	<div class="control-component">
		<div class="control-component-title">
			<p>{title}</p>
			<button
				class="icon"
				type="button"
				aria-label={`Show ${String(title).toLowerCase()}`}
				aria-pressed={!!lineData.draw}
				onclick={(e) => {
					e.stopPropagation();
					lineData.draw = !lineData.draw;
				}}
			>
				{#if !lineData.draw}
					<Icon name="eye-slash" width={16} height={16} />
				{:else}
					<Icon name="eye" width={16} height={16} className="visible" />
				{/if}
			</button>
		</div>
		{#if lineData.draw}
			{@render styleRow(lineData)}
			<!-- Full-width row of its own: the long label would otherwise squish the
			     colour/width/stroke inputs in the horizontal row above. -->
			<label class="control-input-checkbox join-gaps-row" style="margin-top: var(--space-3);">
				<input type="checkbox" bind:checked={lineData.joinGaps} />
				<span class="ci-label">Join across gaps (missing values)</span>
			</label>
		{/if}
	</div>
{/snippet}

<!-- The Colour / Width / Stroke row on its own, so anything with a line style
     (`colour`, `strokeWidth`, `stroke`: a series line or a scatterplot reference-line
     overlay) edits it with the ONE set of controls. -->
{#snippet styleRow(lineData)}
	<div class="control-input-horizontal">
		<div class="control-input control-input-swatch">
			<!-- An invisible spacer that sizes the swatch column, not a label: the swatch is
			     named "Choose colour". -->
			<span class="ci-label" aria-hidden="true" style="color:white;">Col</span>
			<ColourPicker bind:value={lineData.colour} />
		</div>
		<ControlInput label="Width">
			<NumberWithUnits step="0.2" min={0.1} bind:value={lineData.strokeWidth} />
		</ControlInput>
		<ControlInput label="Stroke">
			<div class="stroke-field" class:invalid={lineData.stroke === -1}>
				<AttributeSelect
					value={lineData.stroke}
					onChange={(value) => {
						if (isValidStroke(value)) {
							lineData.stroke = value;
						} else {
							lineData.stroke = -1;
						}
					}}
					options={STROKE_STYLES}
					optionsDisplay={['Solid', 'Dashed', 'Dotted', 'Dashed & dotted']}
					other={true}
					placeholder="eg 5, 5"
				/>
			</div>
			{#if lineData.stroke === -1}
				<span class="field-error" role="alert">
					<Icon name="alert-triangle" width={12} height={12} />
					Invalid pattern
				</span>
			{/if}
		</ControlInput>
	</div>
{/snippet}

<!-- Reference lines: one full-span <line> per position, sharing the series line's
     colour/width/dasharray and clip. Coordinates are absolute (offsets folded in)
     rather than a transform so tests and tooling can read them off the attributes. -->
{#snippet rules(lineData)}
	{#if positions?.length > 0}
		{@const rulesKey = `${clipPrefix}rules-${xoffset}-${yoffset}-${width}-${height}`}
		{@const dash =
			typeof lineData.stroke === 'string' && lineData.stroke !== 'solid' ? lineData.stroke : null}
		<clipPath id={rulesKey}>
			<rect x={xoffset} y={yoffset} {width} {height} />
		</clipPath>
		<g clip-path="url(#{rulesKey})">
			{#each positions as p, i (i)}
				<!-- A position the scale cannot place (0 or below on a log axis) draws nothing. -->
				{@const placed = Number.isFinite(orientation === 'horizontal' ? yscale(p) : xscale(p))}
				{#if placed && orientation === 'horizontal'}
					<line
						class="overlay-rule"
						x1={xoffset}
						x2={xoffset + width}
						y1={yscale(p) + yoffset}
						y2={yscale(p) + yoffset}
						stroke={lineData.colour}
						stroke-width={lineData.strokeWidth}
						stroke-dasharray={dash}
						style="pointer-events: none;"
					/>
				{:else if placed}
					<line
						class="overlay-rule"
						x1={xscale(p) + xoffset}
						x2={xscale(p) + xoffset}
						y1={yoffset}
						y2={yoffset + height}
						stroke={lineData.colour}
						stroke-width={lineData.strokeWidth}
						stroke-dasharray={dash}
						style="pointer-events: none;"
					/>
				{/if}
			{/each}
		</g>
	{/if}
{/snippet}

{#snippet plot(lineData)}
	{#if theline && lineData?.draw}
		<clipPath id={clipKey}>
			<rect x={xoffset} y={yoffset} {width} {height} />
		</clipPath>
		<g clip-path="url(#{clipKey})">
			{#if Array.isArray(theline)}
				<!-- Coloured: solid whatever the series' dash (a dash would restart at every
				     segment), round caps and joins so a thick line has no notch where the colour
				     changes. -->
				{#each theline as p (p.key)}
					<path
						d={p.d}
						fill="none"
						stroke={p.stroke}
						stroke-width={lineData.strokeWidth}
						stroke-linecap="round"
						stroke-linejoin="round"
						data-line-colour-bucket={p.key}
						style="transform: translate({xoffset}px, {yoffset}px); pointer-events: visibleStroke;"
						role={tooltip ? 'presentation' : undefined}
						onmousemove={tooltip ? handleHover : undefined}
						onmouseleave={tooltip ? handleMouseLeave : undefined}
					/>
				{/each}
			{:else}
				<path
					d={theline}
					fill="none"
					stroke={lineData.colour}
					stroke-width={lineData.strokeWidth}
					style="transform: translate({xoffset}px, {yoffset}px); stroke-dasharray: {lineData.stroke}; pointer-events: visibleStroke;"
					role={tooltip ? 'presentation' : undefined}
					onmousemove={tooltip ? handleHover : undefined}
					onmouseleave={tooltip ? handleMouseLeave : undefined}
				/>
			{/if}
		</g>
	{/if}
{/snippet}

{#if which === 'plot'}
	{@render plot(lineData)}
{:else if which === 'rules'}
	{@render rules(lineData)}
{:else if which === 'controls'}
	{@render controls(lineData)}
{:else if which === 'styleRow'}
	{@render styleRow(lineData)}
{/if}

<style>
	/* Invalid stroke pattern: pair the colour cue with a real outline + an icon and
	   text message, so the error isn't conveyed by colour alone (WCAG 1.4.1). */
	.stroke-field.invalid {
		outline: 1px solid var(--color-error);
		border-radius: 2px;
	}
	.field-error {
		display: flex;
		align-items: center;
		gap: 3px;
		margin-top: var(--space-1);
		color: var(--color-error);
		font-size: var(--font-xs);
	}
</style>
