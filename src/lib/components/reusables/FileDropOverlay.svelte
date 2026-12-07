<script>
	// The overlay shown while an OS file is dragged over a drop target. One wording for every
	// target (fileDropLabel): "Drop to load session" when the drag holds a session, "Drop a data
	// file to import" for data, a neutral "Drop a data file or session" when the browser cannot
	// tell before the drop. `fixed` covers the whole page (the page-wide guard); otherwise it
	// fills its positioned parent (a dialog).
	import { fileDropLabel } from '$lib/core/canvasFileDrop.js';

	let { hint = null, fixed = false } = $props();
</script>

<div class="canvas-file-drop-overlay" class:fixed data-testid="file-drop-overlay" data-hint={hint}>
	<span>{fileDropLabel(hint)}</span>
</div>

<style>
	.fixed {
		position: fixed;
		/* Above the side panels (up to 1001) and the canvas chrome, below the start screen
		   (1100), which shows its own drop feedback, and below every dialog (the top layer). */
		z-index: 1050;
	}
</style>
