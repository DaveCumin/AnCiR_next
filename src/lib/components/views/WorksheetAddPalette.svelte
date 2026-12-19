<script>
	// @ts-nocheck
	// Floating palette anchored to the Worksheet "+" button. Lists every plot
	// type from appConsts.plotMap plus a Note tile. Picking a plot adds it to the
	// worksheet straight away (workflow-style) and opens its control panel — no
	// modal. Picking Note spawns a standalone note into core.notes (visible in both
	// the worksheet and the workflow canvas).
	import Icon from '$lib/icons/Icon.svelte';
	import { appConsts, appState, createNote, snapToGrid } from '$lib/core/core.svelte.js';
	import { mutationService } from '$lib/core/mutationService.js';
	import { deselectAllPlots, nextPlotSpawnPosition } from '$lib/core/Plot.svelte';
	import { tooltip } from '$lib/utils/tooltip.js';
	import { addPlotNode } from '$lib/components/workflow/autoWireSpawn.js';
	import { tick } from 'svelte';

	const KNOWN_ICONS = new Set([
		'add-file',
		'add',
		'align-bottom',
		'align-centre',
		'align-left',
		'align-middle',
		'align-right',
		'align-top',
		'caret-down',
		'caret-right',
		'caret-up',
		'center',
		'circle-chevron-left',
		'clock',
		'close',
		'collect-columns',
		'column-add',
		'column-avg',
		'column-max',
		'column-min',
		'column-sd',
		'dataview',
		'deleteBox',
		'disk',
		'distribute-horizontal',
		'distribute-vertical',
		'edit-value',
		'edit',
		'eye-slash',
		'eye',
		'gear',
		'layer',
		'layerDown',
		'layerUp',
		'list',
		'math',
		'maximise',
		'menu-horizontal-dots',
		'menu-vertical-dots',
		'minimise',
		'minus',
		'node-add',
		'node-bin-data',
		'node-cosinor',
		'node-double-logistic',
		'node-filter',
		'node-formula-column',
		'node-long-to-wide',
		'node-multiply',
		'node-normalize',
		'node-periodogram',
		'node-rectangular-wave',
		'node-remove-outliers',
		'node-remove-trend',
		'node-smooth-data',
		'node-substitute',
		'pin',
		'plus',
		'process',
		'query',
		'redo',
		'remove-trend-exponential',
		'remove-trend-linear',
		'remove-trend-logarithmic',
		'remove-trend-polynomial',
		'reset',
		'resizeHandle',
		'search',
		'sessionload',
		'sessionsave',
		'showallpaths',
		'showconnectedpaths',
		'smooth-loess',
		'smooth-movingavg',
		'smooth-savitzkygolay',
		'smooth-whittakereilers',
		'spinner',
		'swap',
		'table',
		// flowtest node/plot glyphs (stroke + currentColor, recolour-ready)
		'blank-column',
		'correlogram',
		'fft',
		'fit-function',
		'group-comp',
		'linear-fit',
		'moving-analysis',
		'random',
		'scatterplot',
		'sequence-col',
		'simulated-data',
		'split',
		'wide-to-long',
		'join-data',
		'actogram',
		'boxplot',
		'histogram',
		'mean-sem'
	]);

	function resolveIcon(name) {
		if (name && KNOWN_ICONS.has(name)) return name;
		return 'gear';
	}

	let { open = $bindable(false), top = 0, left = 0 } = $props();

	let query = $state('');

	const allItems = $derived.by(() => {
		const items = [];
		for (const [key, entry] of appConsts.plotMap?.entries() ?? []) {
			// A plot that only means something when another action spawns it (nodeMeta
			// `hideFromPalette`) is never added blank.
			if (entry.hideFromPalette) continue;
			items.push({
				type: key,
				kind: 'plot',
				displayName: entry.displayName || key,
				nodeIcon: resolveIcon(entry.nodeIcon),
				description: entry.description || '',
				keywords: entry.keywords || []
			});
		}
		items.sort((a, b) => a.displayName.localeCompare(b.displayName));
		items.push({
			type: 'note',
			kind: 'note',
			displayName: 'Note',
			nodeIcon: resolveIcon('edit-value'),
			description: 'Free-form text annotation on the worksheet.'
		});
		return items;
	});

	const filteredItems = $derived.by(() => {
		const q = query.trim().toLowerCase();
		if (!q) return allItems;
		return allItems.filter((it) => {
			// Search-only synonyms (nodeMeta `keywords`) too, as the canvas palette does, so
			// "data view" finds Table.
			const h =
				`${it.displayName} ${it.type} ${it.description} ${(it.keywords ?? []).join(' ')}`.toLowerCase();
			return h.includes(q);
		});
	});

	$effect(() => {
		if (open) {
			tick().then(() => {
				const el = document.querySelector('.ws-palette .palette-search');
				el?.focus?.();
				el?.select?.();
			});
		} else {
			query = '';
		}
	});

	function closeMenu() {
		open = false;
	}

	function handlePick(item) {
		if (item.kind === 'note') {
			// The canvas pans by transform (it never scrolls), so the visible top-left in canvas
			// coordinates comes from the pan offset and zoom. createNote then moves the note off
			// any plot it would cover (UI-7).
			const scale = appState.canvasScale || 1;
			const x = snapToGrid((60 - (appState.canvasOffset?.x ?? 0)) / scale);
			const y = snapToGrid((60 - (appState.canvasOffset?.y ?? 0)) / scale);
			// Recorded, so one undo removes the note and redo restores it.
			mutationService.record(() => createNote({ x, y }));
			closeMenu();
			return;
		}
		// Add the plot straight away (no modal), offset from the last one, then
		// select it and open the control panel so the user picks data/columns there.
		const displayName = appConsts.plotMap.get(item.type)?.displayName ?? item.type;
		const pos = nextPlotSpawnPosition();
		// Wired to the session's data when its inputs leave no choice (workflow/autoWire.js).
		const { plot } = addPlotNode(
			{ name: displayName, type: item.type, x: pos.x, y: pos.y },
			{ selectedNodeId: appState.canvasSelectedNodeId }
		);
		closeMenu();
		if (!plot) return;
		deselectAllPlots();
		plot.selected = true;
		appState.showControlPanel = true;
	}

	function closeOnClickAway(node) {
		function handler(e) {
			if (!node.contains(e.target)) open = false;
		}
		document.addEventListener('pointerdown', handler, true);
		return {
			destroy() {
				document.removeEventListener('pointerdown', handler, true);
			}
		};
	}
</script>

{#if open}
	<div class="ws-palette" style="top: {top}px; left: {left}px;" role="menu" use:closeOnClickAway>
		<div class="palette-search-wrap">
			<input
				class="palette-search"
				type="search"
				bind:value={query}
				placeholder="Search plots…"
				aria-label="Search plots"
			/>
		</div>

		{#if filteredItems.length === 0}
			<div class="palette-empty">No matches for "{query}".</div>
		{:else}
			<div class="palette-grid">
				{#each filteredItems as node (`${node.kind}:${node.type}`)}
					<button
						type="button"
						class="palette-tile"
						aria-label={node.description || node.displayName}
						onclick={() => handlePick(node)}
						{@attach tooltip(node.description || node.displayName)}
					>
						<span class="palette-tile-icon">
							<Icon name={node.nodeIcon} width={24} height={24} />
						</span>
						<span class="palette-tile-name">{node.displayName}</span>
					</button>
				{/each}
			</div>
		{/if}
	</div>
{/if}

<style>
	.ws-palette {
		position: fixed;
		z-index: 1000;
		min-width: 320px;
		max-width: 400px;
		max-height: min(70vh, 32rem);
		overflow-y: auto;
		background: var(--surface-card);
		border: 1px solid var(--color-lightness-80);
		border-radius: var(--radius-lg);
		box-shadow: var(--shadow-3);
		padding: var(--space-5);
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.palette-search-wrap {
		position: sticky;
		/* Stick at the menu's padding edge, not its content edge, and fill that padding:
		   with top: 0 the scrolled tiles showed through the strip above the search box. */
		top: calc(-1 * var(--space-5));
		margin-top: calc(-1 * var(--space-5));
		padding-top: var(--space-5);
		z-index: 1;
		padding-bottom: var(--space-4);
		background: var(--surface-card);
		border-bottom: 1px solid var(--color-lightness-90);
		margin-bottom: var(--space-4);
	}

	.palette-search {
		width: 100%;
		padding: var(--space-4) var(--space-4);
		border: 1px solid var(--color-lightness-80);
		border-radius: 5px;
		font-size: 0.85rem;
		color: var(--color-lightness-25);
		background: var(--surface-card);
		transition:
			border-color 0.15s ease,
			box-shadow 0.15s ease;
	}

	.palette-search:focus {
		outline: none;
		border-color: var(--color-accent);
		box-shadow: 0 0 0 2px rgba(77, 159, 227, 0.18);
	}

	.palette-empty {
		padding: var(--space-5) var(--space-2);
		font-size: 0.82rem;
		color: var(--color-text-muted);
	}

	.palette-grid {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: var(--space-3);
		padding-bottom: var(--space-2);
	}

	.palette-tile {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: flex-start;
		gap: var(--space-2);
		padding: var(--space-4) var(--space-3);
		min-height: 64px;
		border: 1px solid transparent;
		border-radius: var(--radius-md);
		background: var(--surface-card);
		color: var(--color-lightness-25);
		text-align: center;
		cursor: pointer;
		transition:
			background 0.15s ease,
			border-color 0.15s ease,
			transform 0.15s ease;
	}

	.palette-tile:hover {
		background: var(--color-lightness-95);
		border-color: var(--color-lightness-85);
		transform: translateY(-1px);
	}

	.palette-tile:focus-visible {
		outline: var(--focus-ring);
		outline-offset: 1px;
	}

	.palette-tile-icon {
		width: 32px;
		height: 32px;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		color: var(--color-lightness-35);
	}

	.palette-tile:hover .palette-tile-icon {
		color: var(--color-accent);
	}

	.palette-tile-name {
		font-size: 0.7rem;
		line-height: 1.2;
		font-weight: 500;
		max-height: 2.4em;
		overflow: hidden;
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
	}
</style>
