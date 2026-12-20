<script module>
	// The panel's border (1.5px left, right and bottom; none on top, where it meets the
	// node header). The panel is `size` border-box, so the plot gets what is inside the
	// border. Drawing it at the full `size` hid its right 3px and bottom 1.5px under the
	// border: the descenders of the x-axis title and the edge of the last x tick label.
	export const PANEL_BORDER = 1.5;

	/** The plot's drawing box inside a preview panel of outer size `size`. */
	export function panelInnerBox(size) {
		return { w: size.w - 2 * PANEL_BORDER, h: size.h - PANEL_BORDER };
	}
</script>

<script>
	// @ts-nocheck
	import { appConsts } from '$lib/core/core.svelte.js';
	import { reportError } from '$lib/core/errorReporter.js';
	import { facetGridCells } from '$lib/core/facetGrid.js';
	import { panelsFor } from '$lib/core/facetPanels.svelte.js';
	import FacetPanelHost from '$lib/components/views/FacetPanelHost.svelte';
	import FacetGeneratorCompute from '$lib/components/views/FacetGeneratorCompute.svelte';
	import ComputeClaim from '$lib/components/views/ComputeClaim.svelte';
	import { computeKey } from '$lib/core/computeOwners.svelte.js';
	import ErrorBoundary from '$lib/components/reusables/ErrorBoundary.svelte';
	import { fitViewPadding } from '$lib/plots/viewBox.js';

	let { plot, size, onResizeMouseDown } = $props();

	const PlotComp = $derived(appConsts.plotMap.get(plot?.type)?.plot);

	// A plot whose class exposes `renderBox` can LAY OUT at the node's size instead of being
	// drawn at its own size and scaled down. Feature-detected rather than listed by type, so
	// migrating another plot is a change in that plot and nowhere else.
	// `plot` is the Plot WRAPPER; the geometry lives on its inner class (`plot.plot`), which
	// is where `renderBox` is declared. Detecting on the wrapper silently found nothing and
	// left every plot on the old scaled path.
	const laysOutToBox = $derived(plot?.plot != null && 'renderBox' in plot.plot);
	// The box as two NUMBERS, and the plot's inner class by identity. The canvas rebuilds its
	// node objects on every graph edit and hands each plot a fresh `size` object and a fresh
	// `node` to read `plot` from. A derived only tells its readers when its VALUE changes, so
	// reading these (never `size` or `plot` directly) keeps the effect and the attachment
	// below still through an edit that changed neither the box nor the plot. Before, every
	// plot on the canvas was torn down and laid out again on every edit (efficiency review
	// 2026-12-20, finding 3).
	const innerW = $derived(panelInnerBox(size).w);
	const innerH = $derived(panelInnerBox(size).h);
	const boxTarget = $derived(laysOutToBox ? plot.plot : null);
	// The same for what is handed DOWN: the plot component gets the plot through this, so an
	// effect of its own that reads `theData` does not re-run for a new node object either.
	const shownPlot = $derived(plot);

	// Hand the plot this view's size while the canvas owns the render, and TAKE IT BACK on
	// teardown. The two views never render at once (+page.svelte mounts WorkflowEditor or
	// PlotDisplay, never both), so a single field is enough — but only if it is cleared, or
	// the workspace would inherit the node's shape the moment the user switches back.
	$effect(() => {
		const target = boxTarget;
		if (!target) return;
		target.renderBox = { w: innerW, h: innerH };
		return () => {
			target.renderBox = null;
			if ('viewPadFloor' in target) target.viewPadFloor = null;
		};
	});

	// The node's padding floor: whenever the drawing changes (data, labels, the node's size),
	// measure what its axes need and raise any side the scaled figure padding leaves short
	// (viewBox.js fitViewPadding). Measured after the change has landed (a timer, not rAF,
	// which is frozen in a hidden tab), and given up after a few changes in a row so two
	// layouts that each ask for the other cannot loop.
	const MAX_FIT_CHANGES = 5;
	function fitPaddingToView(node) {
		const target = boxTarget;
		if (!target || !('viewPadFloor' in target)) return;
		let timer = null;
		let changes = 0;
		const run = () => {
			timer = null;
			if (changes >= MAX_FIT_CHANGES) return;
			if (fitViewPadding(target)) changes++;
			else changes = 0;
		};
		const schedule = () => {
			if (timer === null) timer = setTimeout(run, 0);
		};
		const observer = new MutationObserver(schedule);
		observer.observe(node, {
			subtree: true,
			childList: true,
			characterData: true,
			attributes: true,
			attributeFilter: ['width', 'height', 'transform', 'x', 'y']
		});
		schedule();
		return () => {
			observer.disconnect();
			if (timer !== null) clearTimeout(timer);
		};
	}
	// Fit the real plot into the (independently-sized) preview box, preserving the
	// plot's aspect ratio. The workflow box size is owned by the canvas
	// (plotPreviewSizes); the plot's real width/height belong to the workspace and
	// aren't touched by a workflow resize.
	const previewScale = $derived(
		plot?.width && plot?.height ? Math.min(innerW / plot.width, innerH / plot.height) : 1
	);

	// Facet generator: preview its derived PANELS (core/facetPanels.svelte.js) as a
	// small-multiples grid (matching the workspace), rather than the single all-series plot.
	const facetPanels = $derived(plot?.facet ? panelsFor(plot) : []);
	const isFacet = $derived(plot?.facet && facetPanels.length > 0);
	// Same grid the worksheet lays the panels out on (automatic near-square, or the
	// generator's chosen facetRows), so the node thumbnail is a faithful miniature of it.
	//
	// The cells are placed EXPLICITLY rather than left to CSS auto-flow: a chosen row count
	// spreads the facets evenly and the rows can differ in length (4 on 3 rows is [2, 1, 1]),
	// which auto-flow would repack into a full 2-column grid and show a shape the worksheet
	// never draws. The track count still comes from the widest row, so rows stay left-aligned
	// and short rows simply leave their trailing cells empty.
	const facetGrid = $derived(facetGridCells(facetPanels.length, { rows: plot?.facetRows ?? 0 }));
	const gridCols = $derived(facetGrid.cols);
	const gridRows = $derived(facetGrid.rows);
	// Cell size inside the preview panel, and the scale to fit each child into it.
	// Nothing to draw yet: an empty plot drew a bare axis with one "0.000000" tick, and gave no
	// hint of what to do (UX review 2026-12-18, D12). The plot stays mounted (hidden) so
	// anything it registers on mount still runs; the box says what it needs instead.
	// A series counts once its measured column (y, or a one-column plot's `column`) is wired;
	// one with only an x drew an empty y axis the same way.
	const measureWired = (d) => {
		const m = d?.y ?? d?.column;
		if (!m || typeof m !== 'object' || !('refId' in m)) return true;
		const ref = m.refId;
		return ref != null && ref !== '' && Number(ref) >= 0;
	};
	const nothingWired = $derived(
		Array.isArray(plot?.plot?.data) &&
			!plot.plot.data.some(measureWired) &&
			!(plot.plot.overlays?.length > 0)
	);
	const cellW = $derived(innerW / gridCols);
	const cellH = $derived(innerH / gridRows);
	function childScale(child) {
		if (!child?.width || !child?.height) return 1;
		return Math.min(cellW / child.width, cellH / child.height);
	}
</script>

{#if PlotComp && plot}
	<div class="plot-preview-panel" style="width:{size.w}px; height:{size.h}px;">
		{#if isFacet}
			<!-- The generator is not drawn here, only its panels; this keeps its calculation
			     and metric outputs live (one instance per generator, not per panel). -->
			<FacetGeneratorCompute generator={shownPlot} />
			<div
				class="facet-grid"
				style="grid-template-columns:repeat({gridCols}, 1fr); grid-template-rows:repeat({gridRows}, 1fr);"
			>
				{#each facetPanels as panel, i (panel.id)}
					{@const CComp = appConsts.plotMap.get(panel.type)?.plot}
					{@const cell = facetGrid.cells[i]}
					<FacetPanelHost {panel}>
						{#snippet children(child)}
							<div
								class="facet-cell"
								style="grid-column:{(cell?.col ?? 0) + 1}; grid-row:{(cell?.row ?? 0) + 1};"
							>
								{#if CComp && child.plot}
									<!-- Per panel, like the single-plot branch below: one panel that
									     throws must not blank the canvas (ROB-12). -->
									<ErrorBoundary
										context={`drawing the facet panel "${child.name}"`}
										title="This panel couldn't be drawn."
									>
										<div
											class="plot-preview-inner"
											style="transform:scale({childScale(
												child
											)}); transform-origin:top left; width:{child.width}px; height:{child.height}px;"
										>
											<CComp theData={child} which="plot" />
										</div>
									</ErrorBoundary>
								{/if}
							</div>
						{/snippet}
					</FacetPanelHost>
				{/each}
			</div>
		{:else}
			<!-- A plot renders whatever columns it was wired to, and a wrong pairing is a normal
			     mistake to make (the AI, a shared session, a hand-rewire). Without a boundary one
			     such plot throws during render and takes the ENTIRE canvas with it — every other
			     node vanishes and the app looks like it lost the session. Contain it here: the
			     broken plot shows why, everything else keeps working, and undo still exists. -->
			<svelte:boundary
				onerror={(e) =>
					reportError(e, { source: 'render', context: `rendering the ${plot.type} plot` })}
			>
				<!-- Two ways to fill the box. A plot that lays out to `renderBox` is drawn at
				     the node's real size, so its axes and legend arrange for that shape and its
				     text stays at full size. Everything else is still drawn at the figure's own
				     size and scaled to fit, which shrinks the text along with the plot. -->
				<div
					class="plot-preview-inner"
					class:hidden-empty={nothingWired}
					aria-hidden={nothingWired ? 'true' : undefined}
					{@attach laysOutToBox ? fitPaddingToView : null}
					style={laysOutToBox
						? `width:${innerW}px; height:${innerH}px;`
						: `transform:scale(${previewScale}); transform-origin:top left; width:${plot.width}px; height:${plot.height}px;`}
				>
					<PlotComp theData={shownPlot} which="plot" />
					<!-- This instance computes the plot's metric outputs: claim it, so the
					     hidden compute host does not run a second one. -->
					<ComputeClaim computeKey={computeKey('plot', plot.id)} />
				</div>

				{#if nothingWired}
					<p class="plot-empty-hint">Wire a column into the input marked * to draw this plot.</p>
				{/if}

				{#snippet failed(error, reset)}
					<div class="plot-failed" role="alert">
						<strong>This plot couldn't be drawn.</strong>
						<p>{error?.message ?? 'Unknown error'}</p>
						<p class="plot-failed-hint">
							Check the columns it's wired to. Undo reverses the change that added it.
						</p>
						<button onclick={reset}>Try again</button>
					</div>
				{/snippet}
			</svelte:boundary>
		{/if}
		{#if onResizeMouseDown}
			<div
				class="plot-resize-handle"
				onpointerdown={(e) => onResizeMouseDown(e)}
				title="Drag to resize"
				role="button"
				tabindex="-1"
			>
				⤡
			</div>
		{/if}
	</div>
{/if}

<style>
	.plot-preview-panel {
		overflow: hidden;
		border: 1.5px solid rgba(0, 0, 0, 0.15);
		border-top: none;
		border-bottom-left-radius: 6px;
		border-bottom-right-radius: 6px;
		background: var(--surface-card);
		box-shadow: var(--shadow-1);
		box-sizing: border-box;
		position: relative;
	}

	/* Text laid out at its own size, whatever the canvas zoom. Under the canvas's CSS scale
	   Chromium lays SVG text out with a font hinted for the ZOOMED size, so a tick label's box
	   (getBoundingClientRect, and getBBox too) is quantised differently at each zoom: 6 screen
	   px at zoom 0.72 is 8.33 user units, not the 8 it is at zoom 1. The axis title's offset
	   (Axis.svelte) and the node's padding floor (viewBox.js fitViewPadding) are measured from
	   those boxes, so they depended on the zoom the plot was LAST drawn at: demo-process-add,
	   measured at zoom 1 on load, re-measured 1 px shorter at 0.72 after any edit, and its
	   automatic Y min moved from -2.26228 to -2.23883 and stayed there when the edit was
	   cancelled (tests/e2e/plot-limit-entry.spec.js). geometricPrecision makes the text use
	   its unscaled metrics, so every measure is the same at any zoom. Node views only: the
	   workspace and exports draw at zoom 1, where nothing changes. */
	.plot-preview-panel :global(svg) {
		text-rendering: geometricPrecision;
	}

	.plot-preview-inner {
		pointer-events: none;
	}

	.plot-preview-inner.hidden-empty {
		visibility: hidden;
	}

	.plot-empty-hint {
		position: absolute;
		inset: 0;
		margin: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		padding: var(--space-3);
		text-align: center;
		font-size: var(--font-sm);
		color: var(--color-text-muted);
		pointer-events: none;
	}

	.plot-failed {
		height: 100%;
		box-sizing: border-box;
		overflow: auto;
		padding: var(--space-2);
		font-size: var(--font-xs);
		color: var(--color-error);
		background: var(--color-error-bg);
	}
	.plot-failed p {
		margin: var(--space-1) 0 0;
		overflow-wrap: anywhere;
	}
	.plot-failed-hint {
		color: var(--color-text-muted);
	}
	.plot-failed button {
		margin-top: var(--space-2);
		font: inherit;
		font-size: var(--font-xs);
		padding: var(--space-1) var(--space-2);
		border: 1px solid var(--color-lightness-85);
		border-radius: var(--radius-sm);
		background: var(--color-lightness-99);
		cursor: pointer;
	}

	.facet-grid {
		display: grid;
		width: 100%;
		height: 100%;
		gap: 1px;
		background: var(--divider-soft);
	}

	.facet-cell {
		overflow: hidden;
		background: var(--surface-card);
		position: relative;
	}

	.plot-resize-handle {
		position: absolute;
		bottom: 2px;
		right: 2px;
		width: 16px;
		height: 16px;
		font-size: var(--font-xs);
		line-height: 16px;
		text-align: center;
		cursor: nwse-resize;
		color: var(--color-lightness-45);
		background: rgba(255, 255, 255, 0.8);
		border-radius: 2px;
		user-select: none;
		/* Revealed on hover only: at rest it sat on the plot's corner and hid the
		   last x tick label. The nwse-resize cursor still marks the corner. */
		opacity: 0;
		transition: opacity 0.12s ease;
	}
	.plot-preview-panel:hover .plot-resize-handle,
	.plot-resize-handle:focus-visible {
		opacity: 1;
	}

	.plot-resize-handle:hover {
		color: var(--color-lightness-25);
		background: rgba(255, 255, 255, 1);
	}
</style>
