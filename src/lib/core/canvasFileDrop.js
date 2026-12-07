// canvasFileDrop.js
//
// Svelte action that lets an element accept dropped OS files (CSV / Excel / AWD / JSON, or a
// .json / .ancir session) and route them itself. Internal HTML5 drags inside the app (e.g. the
// data panel's column reorder, which uses the `application/x-ancir-drag` MIME type) carry no
// `Files`, so they're ignored: only real file drags activate.
//
// Most of the app needs no action of its own: the page-wide guard (fileDropGuard.svelte.js)
// takes a file dropped anywhere and shows one overlay while it is dragged. An element with this
// action is a LOCAL target (the start screen, the Import and Load session dialogs): it handles
// the drop and shows its own feedback, and marks itself with `data-file-drop-target` so the
// page-wide guard stands aside while the pointer is over it.
//
// Usage:
//   use:canvasFileDrop={{ onActive: (active, hint) => ..., onDrop: handleCanvasFileDrop }}
//
// `hint` says what is being dragged, as far as the browser lets anyone know before the drop
// (see fileDragHint): 'session' | 'data' | 'unknown'.

/** True when a drag carries OS files (not an internal app drag). */
export function dragHasFiles(e) {
	const types = e?.dataTransfer?.types;
	if (!types) return false;
	return Array.from(types).includes('Files');
}

// MIME types a browser reports for the data files AnCiR imports. During a drag only `kind` and
// `type` are readable (no names, no content), and `type` comes from the OS: Chrome and Firefox
// give "text/csv" for .csv, "application/json" for .json and "" for an extension the OS does not
// know (a saved .ancir session, an .awd recording).
const DATA_MIME_TYPES = new Set([
	'text/csv',
	'text/plain',
	'text/tab-separated-values',
	'application/csv',
	'application/vnd.ms-excel',
	'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
]);
const SESSION_MIME_TYPES = new Set(['application/json']);

/**
 * What a file drag holds, judged from the MIME types the browser exposes before the drop:
 *   'data'     at least one data file (data wins a mixed drop, see planFileDrop)
 *   'session'  every file is JSON, the format of a saved session
 *   'unknown'  anything else, including "" (no MIME type, e.g. a .ancir)
 * Returns null when the drag carries no files.
 * @param {DataTransfer | null | undefined} dataTransfer
 */
export function fileDragHint(dataTransfer) {
	const items = Array.from(dataTransfer?.items ?? []).filter((it) => it?.kind === 'file');
	if (items.length === 0) {
		// Safari can expose `types: ['Files']` with no readable items.
		return Array.from(dataTransfer?.types ?? []).includes('Files') ? 'unknown' : null;
	}
	const types = items.map((it) => String(it.type ?? '').toLowerCase());
	if (types.some((t) => DATA_MIME_TYPES.has(t))) return 'data';
	if (types.every((t) => SESSION_MIME_TYPES.has(t))) return 'session';
	return 'unknown';
}

/**
 * The drop overlay's words for a hint. "Load session" is the app's name for opening a saved
 * session (the start screen card, the Load session dialog), so a session drag says the same.
 */
export function fileDropLabel(hint) {
	if (hint === 'session') return 'Drop to load session';
	if (hint === 'data') return 'Drop a data file to import';
	return 'Drop a data file or session';
}

export function canvasFileDrop(node, opts = {}) {
	let depth = 0; // dragenter/leave can fire for child elements; count to debounce
	let shown = false;
	node.setAttribute('data-file-drop-target', '');

	// A target inside this one (the Load session dialog the start screen opens) owns the drag
	// while the pointer is over it: this one stands down instead of showing its own feedback too.
	const nestedOwner = (e) => {
		const owner = e.target?.closest?.('[data-file-drop-target]');
		return !!owner && owner !== node;
	};
	function show(active, hint) {
		if (active === shown && !active) return;
		shown = active;
		opts.onActive?.(active, active ? hint : null);
	}

	function onDragOver(e) {
		if (!dragHasFiles(e)) return;
		e.preventDefault();
		if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
		const active = !nestedOwner(e);
		if (active !== shown) show(active, fileDragHint(e.dataTransfer));
	}
	function onDragEnter(e) {
		if (!dragHasFiles(e)) return;
		e.preventDefault();
		depth += 1;
		show(!nestedOwner(e), fileDragHint(e.dataTransfer));
	}
	function onDragLeave(e) {
		if (!dragHasFiles(e)) return;
		depth -= 1;
		if (depth <= 0) {
			depth = 0;
			show(false, null);
		}
	}
	function onDrop(e) {
		if (!dragHasFiles(e)) return;
		depth = 0;
		show(false, null);
		if (e.defaultPrevented) return; // a target inside this one took it
		e.preventDefault();
		opts.onDrop?.(e.dataTransfer?.files);
	}

	node.addEventListener('dragover', onDragOver);
	node.addEventListener('dragenter', onDragEnter);
	node.addEventListener('dragleave', onDragLeave);
	node.addEventListener('drop', onDrop);

	return {
		update(next) {
			opts = next ?? {};
		},
		destroy() {
			node.removeAttribute('data-file-drop-target');
			node.removeEventListener('dragover', onDragOver);
			node.removeEventListener('dragenter', onDragEnter);
			node.removeEventListener('dragleave', onDragLeave);
			node.removeEventListener('drop', onDrop);
		}
	};
}
