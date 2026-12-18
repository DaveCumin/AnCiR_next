<script>
	// @ts-nocheck
	import { appState, core, controlPanelInset, CONTROL_PANEL_STRIP } from '$lib/core/core.svelte';
	import Icon from '$lib/icons/Icon.svelte';
	import ControlDisplay from './views/ControlDisplay.svelte';
	import { fly } from 'svelte/transition';
	import WorksheetAddPalette from '$lib/components/views/WorksheetAddPalette.svelte';
	import { tooltip } from '$lib/utils/tooltip.js';
	import { separatorKeyValue } from '$lib/utils/separatorKeys.js';

	let container = $state();
	const minWidth = 200;
	const maxWidth = 500;

	// The width a fresh session opens with (appState in core.svelte.js); Enter on the
	// splitter puts it back.
	const defaultWidth = 250;

	let resizeSide = 'left';
	let resizing = false;

	function onMouseMove(e) {
		if (!resizing) return;

		const rect = container.getBoundingClientRect();
		let newWidth;

		if (resizeSide === 'right') {
			newWidth = e.clientX - rect.left;
		} else {
			// The pointer is on the strip's outer edge, so the strip comes off the width.
			newWidth = rect.right - e.clientX - CONTROL_PANEL_STRIP;
		}
		if (newWidth < 30) {
			appState.showControlPanel = false;
			return;
		}
		if (newWidth > maxWidth - 1 || newWidth < minWidth + 1) {
			return;
		}

		appState.widthControlPanel = newWidth;
	}

	function stopResize() {
		resizing = false;
		document.body.style.userSelect = '';
		window.removeEventListener('mousemove', onMouseMove);
		window.removeEventListener('mouseup', stopResize);
	}

	// Drop any dangling drag listeners if this unmounts mid-gesture.
	$effect(() => stopResize);

	// The splitter from the keyboard (WAI-ARIA window splitter): arrows step, Home/End go to
	// the ends, Enter restores the default width. The control panel sits right of its edge,
	// so it grows to the left.
	function onResizeKeydown(e) {
		const next = separatorKeyValue(e, {
			value: appState.widthControlPanel,
			min: minWidth,
			max: maxWidth,
			grow: 'left',
			defaultValue: defaultWidth
		});
		if (next == null) return;
		e.preventDefault();
		appState.widthControlPanel = next;
	}

	function startResize() {
		resizing = true;
		document.body.style.userSelect = 'none';
		window.addEventListener('mousemove', onMouseMove);
		window.addEventListener('mouseup', stopResize);
	}

	let showNewPlotModalconst = $state(false);
</script>

<!-- The panel's edge strip: always there, beside the open panel or alone on the right edge
     when it is closed. The canvas and workspace stop short of it (controlPanelInset in
     core.svelte.js), so its button never covers their content, menus or dialogs. -->
<div
	class={[
		'panel-strip',
		appState.showControlPanel
			? 'close-control-panel-icon-container'
			: 'open-control-panel-icon-container'
	]}
	style:width="{CONTROL_PANEL_STRIP}px"
	style:right="{appState.showControlPanel ? appState.widthControlPanel : 0}px"
>
	{#if appState.showControlPanel}
		<button
			class="icon panel-edge-button"
			aria-label="Close control panel"
			data-tour="close-control-panel"
			aria-controls="control-panel"
			aria-expanded="true"
			{@attach tooltip('Close control panel')}
			onclick={() => (appState.showControlPanel = false)}
		>
			<Icon name="chevron-right" width={18} height={18} />
		</button>
	{:else}
		<button
			class="icon panel-edge-button"
			aria-label="Open control panel"
			data-tour="open-control-panel"
			aria-expanded="false"
			{@attach tooltip('Open control panel')}
			onclick={() => (appState.showControlPanel = true)}
		>
			<Icon name="chevron-left" width={18} height={18} />
		</button>
	{/if}
</div>

{#if appState.showControlPanel}
	<aside
		bind:this={container}
		aria-label="Control panel"
		id="control-panel"
		class="view-container {resizeSide}"
		style="width: {appState.widthControlPanel}px; min-width: {minWidth}px;	max-width: {maxWidth}px;"
		in:fly={{ x: appState.widthControlPanel, duration: 600 }}
		out:fly={{ x: appState.widthControlPanel, duration: 600 }}
	>
		<ControlDisplay />
	</aside>
	<!-- A focusable separator is a widget in WAI-ARIA (the window splitter); Svelte counts
	     every separator as static, hence the ignore (see svelteWarnings.guard.test.js). It
	     sits on the strip's outer edge, so it never covers the strip's button. -->
	<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
	<div
		class="resizer-overlay {resizeSide}"
		style="right: {appState.widthControlPanel +
			CONTROL_PANEL_STRIP +
			(resizeSide === 'left' ? 0 : 6)}px;"
		role="separator"
		tabindex="0"
		aria-orientation="vertical"
		aria-label="Resize the control panel"
		aria-controls="control-panel"
		aria-valuenow={Math.round(appState.widthControlPanel)}
		aria-valuemin={minWidth}
		aria-valuemax={maxWidth}
		onmousedown={startResize}
		onkeydown={onResizeKeydown}
	></div>
{/if}

{#if core.plots.length > 0 && appState.view !== 'canvas'}
	<button
		class="icon newplotconstant"
		aria-label="Add a plot"
		{@attach tooltip('Add a plot')}
		style="z-index: 999; position: fixed; right: calc({controlPanelInset()}px + 5px); top: 10px;"
		onclick={(e) => {
			e.stopPropagation();
			showNewPlotModalconst = true;
		}}
		out:fly={{
			x: -100,
			y: 100,
			duration: 600
		}}
	>
		<Icon name="add" width={24} height={24} />
	</button>

	<WorksheetAddPalette
		bind:open={showNewPlotModalconst}
		top={50}
		left={Math.max(0, window.innerWidth - controlPanelInset() - 360)}
	/>
{/if}

<style>
	.newplotconstant {
		transition: right 0.6s ease;
	}
	/* Match the workflow NodePalette trigger (.np-btn) exactly so the add button
	   sits in the same spot/size when switching views. */
	.newplotconstant {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 34px;
		height: 26px;
		padding: 0;
	}
	.openControlPanel {
		position: fixed;
		top: 0;
		right: 0;
		z-index: 999;
	}

	.panel-strip {
		position: fixed;
		top: 0;
		height: 100vh;
		display: flex;
		align-items: center;
		justify-content: center;
		border-left: 1px solid var(--color-lightness-85);
		background: var(--surface-card);
		box-sizing: border-box;
		/* Keeps pace with the panel's fly-in (svelte fly: 600 ms, cubicOut). */
		transition: right 0.6s cubic-bezier(0.215, 0.61, 0.355, 1);
		/* Below the canvas menus, the start screen and every dialog. */
		z-index: 700;
	}
	.panel-edge-button {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 24px;
		height: 24px;
		padding: 0;
		border-radius: var(--radius-sm);
		color: var(--color-lightness-25);
	}

	.view-container {
		overflow-y: auto;
		overflow-x: hidden;
		overflow-wrap: anywhere;
		height: 100%;
		display: flex;
		flex-direction: column;
		justify-content: start;
		align-items: start;

		position: fixed;
		top: 0;
		/* right: 56px; */
		right: 0;

		/* No border of its own: the edge strip beside it draws the panel's outer edge. */
		background: var(--surface-card);
		box-sizing: border-box;

		z-index: 999;
		/*box-shadow: -5px 0 10px rgba(0, 0, 0, 0.3);*/
	}

	.view-container::-webkit-scrollbar {
		display: none;
	}

	.resizer-overlay {
		/* invisible drag strip over the panel boundary; 12px (was 6) for an easier grab.
		   Not the full 24px since it would intercept clicks on panel-edge content. */
		width: 12px;
		height: 100vh;
		position: fixed;
		top: 0;
		margin-left: -3px;
		cursor: ew-resize;
		background-color: transparent;
		z-index: 1001;
	}
	/* Keyboard focus only (mouse users see no change): the ring is drawn inside the strip so
	   none of it falls off the top or bottom of the window. */
	.resizer-overlay:focus-visible {
		outline: var(--focus-ring);
		outline-offset: -2px;
	}
</style>
