// dataSourceActions.js
//
// A tiny, decoupled registry so any component can trigger the single
// `ImportData` modal instance (mounted once in +page.svelte) without
// prop-drilling a component reference through the tree.
//
// +page.svelte calls `registerDataSourceActions({...})` after it mounts
// <ImportData bind:this>. Empty-state prompts, the node palette, and canvas
// file-drop handlers call the exported helpers below.

import { isSessionFileName } from './sessionFiles.js';
import { addNotification } from './notifications.svelte.js';

const actions = {
	/** @type {null | (() => void)} */
	openImport: null,
	/** @type {null | ((files: FileList | File[]) => void)} */
	openImportFiles: null,
	/** @type {null | ((url: string) => void)} */
	openImportUrl: null,
	/** @type {null | ((url: string) => void)} */
	importDataUrlDirect: null,
	/** @type {null | ((file: File) => void)} */
	loadSessionFile: null
};

/**
 * Register imperative data-source actions. Pass only the keys you provide;
 * existing handlers are preserved for keys you omit.
 * @param {Partial<typeof actions>} handlers
 */
export function registerDataSourceActions(handlers) {
	Object.assign(actions, handlers);
}

/** Open the file-import modal (CSV / Excel / AWD). No-op if not yet registered. */
export function openImportData() {
	actions.openImport?.();
}

/** Open the import modal pre-seeded with dropped/selected data files. */
export function openImportDataFiles(files) {
	actions.openImportFiles?.(files);
}

/** Open the import modal pre-seeded with a URL to a CSV/text file (previews it). */
export function openImportDataUrl(url) {
	actions.openImportUrl?.(url);
}

/**
 * Import a CSV/text dataset URL directly — detect columns/time-format and commit
 * without the preview/confirm step. Falls back to opening the modal if the data
 * needs attention. Used for one-click dataset examples.
 */
export function importDataUrlDirect(url) {
	actions.importDataUrlDirect?.(url);
}

/**
 * Load a dropped session file (`.json` or `.ancir`) as a session. The registered handler (+page.svelte) checks the
 * parsed content first: JSON that is not session-shaped goes to the Import modal instead, a real
 * session asks before replacing open work, and a failed load leaves the open session unchanged.
 */
export function loadSessionFile(file) {
	actions.loadSessionFile?.(file);
}

const DATA_FILE_RE = /\.(csv|tsv|txt|xlsx|xls|awd)$/i;

/** True if a filename looks like a tabular data file AnCiR can import. */
export function isImportableDataFile(name) {
	return DATA_FILE_RE.test(name ?? '');
}

/** "a.json", or "a.json" and "b.ancir", or "a.json", "b.ancir" and "c.json". */
function quotedNames(files) {
	const names = files.map((f) => `"${f.name}"`);
	if (names.length <= 1) return names.join('');
	return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/**
 * What one drop (or one hand-over of files) does, given which files are sessions and which are
 * data. Pure, so every entry point (canvas and page drop, start screen, the Import modal's
 * content check) applies the same rules:
 *
 *   - Data files and sessions together: the data files go to Import and the sessions are NOT
 *     opened. Import only opens a dialog the user can cancel; loading a session replaces the open
 *     work. Doing the harmless half and saying so beats a dialog asking which half to do (the
 *     app's confirm dialog is a yes/no question, not a choice between two files).
 *   - More than one session: the first one is opened (with the usual confirm before it replaces
 *     work) and the toast names the rest.
 *
 * `notice` is the toast text, or null when the drop needs no explanation.
 * @param {{ sessions: File[], data: File[] }} files
 * @returns {{ importFiles: File[], session: File | null, notice: string | null }}
 */
export function planFileDrop({ sessions = [], data = [] }) {
	if (data.length > 0) {
		if (sessions.length === 0) return { importFiles: data, session: null, notice: null };
		const one = sessions.length === 1;
		return {
			importFiles: data,
			session: null,
			notice:
				`A session and data files can't be opened in one drop, so only the data ` +
				`${data.length === 1 ? 'file was' : 'files were'} opened for import. ` +
				`${quotedNames(sessions)} ${one ? 'was' : 'were'} not opened; drop ` +
				`${one ? 'it' : 'a session'} on its own to load it.`
		};
	}
	if (sessions.length === 0) return { importFiles: [], session: null, notice: null };
	const [first, ...rest] = sessions;
	return {
		importFiles: [],
		session: first,
		notice:
			rest.length === 0
				? null
				: `Only one session can be open at a time, so only "${first.name}" is being loaded. ` +
					`${quotedNames(rest)} ${rest.length === 1 ? 'was' : 'were'} not opened.`
	};
}

/**
 * Route files dropped on the app (the canvas, the workspace, a side panel, the start screen):
 * a session file (`.json` or `.ancir`) goes to the session loader, which re-routes it to the
 * import modal when its content is not a session; anything else goes to the import modal, which
 * content-sniffs files whose extension does not say what they are (utils/fileTypeSniff.js) and
 * sends a session found that way to the session loader. Mixed drops and several sessions follow
 * planFileDrop and say what was left out in a toast. Returns true if anything was handled.
 * @param {FileList | File[]} fileList
 * @param {{ notify?: (message: string) => void }} [opts]  how to show the notice (a toast in the app)
 */
export function handleCanvasFileDrop(fileList, { notify = notifyFileDrop } = {}) {
	const files = [...(fileList ?? [])].filter(Boolean);
	if (files.length === 0) return false;
	const sessions = files.filter((f) => isSessionFileName(f.name));
	// Unknown extensions count as data: the import modal sniffs them (JSON session / AWD /
	// delimited text) and routes or falls back to a CSV attempt with a warning.
	const data = files.filter((f) => !isSessionFileName(f.name));
	const plan = planFileDrop({ sessions, data });
	if (plan.notice) notify(plan.notice);
	if (plan.importFiles.length > 0) openImportDataFiles(plan.importFiles);
	else if (plan.session) loadSessionFile(plan.session);
	return true;
}

/** The toast for a drop's notice: information, not an error, and up long enough to read. */
export function notifyFileDrop(message) {
	addNotification(message, 'info', 9000);
}
