// @ts-nocheck
// The handful of things the start screen can do. Kept out of the component so the screen stays
// presentational and each action has one obvious home.
import { base } from '$app/paths';
import { appState, core } from '$lib/core/core.svelte.js';
import { importJson } from '$lib/components/iconActions/Setting.svelte';
import {
	confirmReplaceSession,
	NotASessionError,
	sessionShapeProblem
} from '$lib/core/sessionLoad.svelte.js';
import { SESSION_PICKER_TYPES } from '$lib/core/sessionFiles.js';
import { addNotification } from '$lib/core/notifications.svelte.js';
import { recordRecentFile, sessionCounts } from '$lib/start/recentSessions.svelte.js';
import { setSaveTarget, setSessionLabel } from '$lib/core/saveTarget.svelte.js';
import { fetchAppAsset } from '$lib/start/offline.js';

/**
 * Manifest names carry a "Workflow: " prefix and are lower case. One normalisation, shared by the
 * example cards and the recent rows, so a session is called the same thing in both places.
 */
export function displayName(name) {
	const t = (name ?? '').replace(/^Workflow\s*[:—]\s*/, '');
	return t.charAt(0).toUpperCase() + t.slice(1);
}

/** Resolve a manifest-relative example url against the deployed base path. */
export function resolveExampleUrl(url) {
	if (!url) return url;
	return /^https?:\/\//i.test(url) ? url : `${base}/${url.replace(/^\//, '')}`;
}

/**
 * Open a bundled example with its demo data — read-only exploration, no commitment.
 * Mirrors the load-session modal's example path (fetch the session JSON, then importJson).
 * The start screen can be summoned over open work, so this asks before replacing it (ROB-1).
 * Returns false when the user cancels (nothing fetched, loaded or recorded), true once loaded.
 */
export async function openExample(session, onProgress) {
	if (!(await confirmReplaceSession(`"${displayName(session.name)}"`))) return false;
	const url = resolveExampleUrl(session.url);
	const res = await fetchAppAsset(url);
	const data = await res.json();
	await importJson(data, onProgress, { label: displayName(session.name) });
	setSessionLabel(displayName(session.name));
	// Not a recent file: examples are on the start screen already (recentSessions.svelte.js).
	return true;
}

/** A one-line "what's in here" for a recent row, read off the session we just loaded. */
export function sessionMeta() {
	return sessionCounts(core);
}

/**
 * Open a session FILE (the user's own saved .json or .ancir) and record it as a recent.
 *
 * This is the single chokepoint for "open a session from disk" on the start screen, so recording
 * can never drift out of sync with loading. `handle` is a FileSystemFileHandle when the browser
 * gave us one; storing it is what lets the next visit reopen in one click with no picker.
 */
export async function openSessionFile(file, handle = null, onProgress) {
	let data;
	try {
		data = JSON.parse(await file.text());
	} catch {
		// Same refusal importJson gives any other non-session, rather than a raw parser message.
		throw new NotASessionError('it is not JSON');
	}
	// Checked before asking, so a file that is not a session fails without a pointless question.
	const problem = sessionShapeProblem(data);
	if (problem) throw new NotASessionError(problem);
	if (!(await confirmReplaceSession(`"${file.name}"`))) return false;
	await importJson(data, onProgress, { label: file.name });
	// Save writes back to the file it was opened from (UI-15), asking for write permission the
	// first time. A file opened without a handle (Firefox, Safari) has nothing to write back to.
	if (handle) setSaveTarget(handle);
	else setSessionLabel(file.name);
	// A file opened through a handle joins the recent files, so it reopens in one click. Without
	// one (Firefox, Safari, the Load session modal) there is nothing to reopen it by.
	if (handle) await recordRecentFile(handle, { action: 'opened', meta: sessionMeta() });
	return true;
}

/**
 * Ask for a session file, preferring the File System Access API so we come away with a re-openable
 * handle. Returns {status:'ok', file, handle} | {status:'cancelled'} | {status:'unsupported'}
 * ('unsupported' means the caller should fall back to the existing <input type="file"> modal).
 */
export async function pickSessionFile() {
	if (typeof window === 'undefined' || typeof window.showOpenFilePicker !== 'function') {
		return { status: 'unsupported' };
	}
	try {
		const [handle] = await window.showOpenFilePicker({
			multiple: false,
			types: SESSION_PICKER_TYPES
		});
		return { status: 'ok', file: await handle.getFile(), handle };
	} catch (e) {
		if (e?.name === 'AbortError') return { status: 'cancelled' };
		return { status: 'unsupported' }; // e.g. blocked by policy: degrade to the modal
	}
}

/** Spawn a Simulate Data node on the canvas (same route the empty-state prompt uses). */
export function simulateData() {
	appState.view = 'canvas';
	appState.spawnNodeRequest = {
		tpType: 'SimulatedData',
		n: (appState.spawnNodeRequest?.n ?? 0) + 1
	};
	appState.showControlPanel = true;
}

/** Fetch the example manifest, split into the groups the start screen shows. */
export async function loadExampleManifest() {
	const res = await fetchAppAsset(`${base}/sessions/demos/index.json`);
	const idx = await res.json();
	// The start screen is a curated shelf: the workflow examples, plus the few single-node reference
	// demos the generator marks `startScreen` (e.g. Crossing, which no workflow uses). The other ~90
	// node demos stay in the full library ("Browse the full library").
	const workflows = (idx.sessions ?? []).filter(
		(s) => s.kind === 'workflow' || s.startScreen === true
	);
	const groups = new Map();
	for (const s of workflows) {
		const g = s.group ?? 'Examples';
		if (!groups.has(g)) groups.set(g, []);
		groups.get(g).push(s);
	}
	// A featured example leads its group (the generator's `featured`): the one a newcomer should
	// meet first. The sort is stable, so everything else keeps its manifest order.
	for (const list of groups.values()) {
		list.sort((a, b) => Number(b.featured === true) - Number(a.featured === true));
	}
	// Rhythm, then general statistics, then the cards about interpreting either.
	const order = ['Rhythm & circadian', 'General statistics', 'Reading the output'];
	return [...groups.entries()].sort((a, b) => {
		const ai = order.indexOf(a[0]);
		const bi = order.indexOf(b[0]);
		return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
	});
}

export function notifyFailure(what, err) {
	addNotification(`${what}\n\n${err?.message ?? err}`);
}
