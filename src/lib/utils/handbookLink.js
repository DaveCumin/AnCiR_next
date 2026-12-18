// @ts-nocheck
// Whether the handbook can be opened, and links into it.
//
// The handbook ships next to index.html (/handbook.html) in every real build: `build` copies it
// into static/ before vite runs, and vite.config.js records that as VITE_HANDBOOK_SHIPPED. A dev
// server or a plain `vite build` without a handbook build has none, and the offline download
// (file://) has none either. Known at build time, so nothing asks the server (a HEAD request
// logged a 404 in the console wherever the handbook was missing). Shared by the Help menu and
// the node palette's "Choosing a method" link.
import { isOfflineFile } from '$lib/start/offline.js';

export const HANDBOOK_URL = '/handbook.html';

/** The handbook's "Choosing a Method" guide (its section id is `choosing`). */
export const CHOOSING_METHOD_URL = `${HANDBOOK_URL}#choosing`;

/** Whether the handbook is there to open. */
export function handbookAvailable() {
	return import.meta.env.VITE_HANDBOOK_SHIPPED === 'true' && !isOfflineFile();
}
