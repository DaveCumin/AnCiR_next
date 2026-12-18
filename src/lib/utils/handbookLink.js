// @ts-nocheck
// Whether the handbook can be opened, and links into it.
//
// The handbook ships next to index.html (/handbook.html). The offline download (file://) has no
// handbook, and a fetch from file:// fails noisily (WebKit reports it as an uncaught error), so
// it is not asked there. Shared by the Help menu and the node palette's "Choosing a method" link.
import { isOfflineFile } from '$lib/start/offline.js';

export const HANDBOOK_URL = '/handbook.html';

/** The handbook's "Choosing a Method" guide (its section id is `choosing`). */
export const CHOOSING_METHOD_URL = `${HANDBOOK_URL}#choosing`;

let reachable = null;

/**
 * Whether the handbook is there to open: one HEAD request per session (it cannot appear or go
 * away while the app is open), never on file://. A failed request is not remembered, so a
 * later call asks again.
 */
export function handbookReachable() {
	if (isOfflineFile()) return Promise.resolve(false);
	reachable ??= fetch(HANDBOOK_URL, { method: 'HEAD' })
		.then((res) => !!res?.ok)
		.catch(() => {
			reachable = null;
			return false;
		});
	return reachable;
}
