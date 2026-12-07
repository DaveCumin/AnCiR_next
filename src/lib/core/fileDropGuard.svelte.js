// fileDropGuard.svelte.js: one page-wide drop target for OS files.
//
// Files used to be accepted only where a component had the canvasFileDrop action (the workflow
// canvas, the workspace, the start screen). Everywhere else (the data panel, the control panel,
// the side rail, a dialog) a dropped file was ignored by the app, and a real browser then did
// its own default: open the file in the tab, leaving the app and its unsaved work behind.
//
// This guard listens on the window, so a file dropped ANYWHERE is either taken by a local target
// (an element with the canvasFileDrop action, marked `data-file-drop-target`, which handles the
// drop and calls preventDefault) or, failing that, routed here through handleCanvasFileDrop. It
// also drives the one drop overlay (FileDropOverlay.svelte), with the label for what is being
// dragged (fileDragHint), and stands aside while the pointer is over a local target, which shows
// its own feedback.

import { dragHasFiles, fileDragHint } from './canvasFileDrop.js';
import { handleCanvasFileDrop } from './dataSourceActions.js';

/** What the page-wide overlay shows: whether a file drag is over the page, and what it holds. */
export const fileDrag = $state({ active: false, hint: null });

const overLocalTarget = (e) => !!e.target?.closest?.('[data-file-drop-target]');

/**
 * Install the page-wide guard. Returns the cleanup.
 * @param {Window} win
 * @param {{ canDrop?: () => boolean, onDrop?: (files: FileList) => void }} [opts]
 *   canDrop: false while a drop must not start anything (a load in progress, a confirm dialog
 *   waiting for an answer); the drop is then swallowed so the browser cannot open the file.
 *   onDrop: where an unclaimed drop goes (handleCanvasFileDrop; injectable for tests).
 */
export function installFileDropGuard(
	win,
	{ canDrop = () => true, onDrop: routeFiles = handleCanvasFileDrop } = {}
) {
	let depth = 0;
	const set = (active, hint) => {
		if (fileDrag.active !== active) fileDrag.active = active;
		if (fileDrag.hint !== hint) fileDrag.hint = hint;
	};
	const reset = () => {
		depth = 0;
		set(false, null);
	};

	function onDragEnter(e) {
		if (!dragHasFiles(e)) return;
		depth += 1;
		set(!overLocalTarget(e) && canDrop(), fileDragHint(e.dataTransfer));
	}
	function onDragOver(e) {
		if (!dragHasFiles(e)) return;
		// Always cancelled, so the browser never takes the drop itself (and opens the file).
		e.preventDefault();
		const local = overLocalTarget(e);
		const allowed = canDrop();
		if (e.dataTransfer && !local) e.dataTransfer.dropEffect = allowed ? 'copy' : 'none';
		set(!local && allowed, fileDrag.hint ?? fileDragHint(e.dataTransfer));
	}
	function onDragLeave(e) {
		if (!dragHasFiles(e)) return;
		depth -= 1;
		// Leaving the window reports no element to go to.
		if (depth <= 0 || e.relatedTarget == null) reset();
	}
	function onDropEvent(e) {
		if (!dragHasFiles(e)) return;
		reset();
		if (e.defaultPrevented) return; // a local target took it
		e.preventDefault();
		if (!canDrop()) return;
		routeFiles(e.dataTransfer?.files);
	}

	win.addEventListener('dragenter', onDragEnter);
	win.addEventListener('dragover', onDragOver);
	win.addEventListener('dragleave', onDragLeave);
	win.addEventListener('drop', onDropEvent);
	win.addEventListener('dragend', reset);
	return () => {
		win.removeEventListener('dragenter', onDragEnter);
		win.removeEventListener('dragover', onDragOver);
		win.removeEventListener('dragleave', onDragLeave);
		win.removeEventListener('drop', onDropEvent);
		win.removeEventListener('dragend', reset);
		reset();
	};
}
