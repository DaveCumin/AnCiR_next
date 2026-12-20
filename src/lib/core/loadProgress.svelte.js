// @ts-nocheck
// Session-load progress, from the first byte read until the session has SETTLED (U32).
//
// importJson used to close the load indicator as soon as `core` held the session. Most of a
// large load comes after that: the canvas mounts every node card, the analyses compute and
// the plots draw (exemplar 37: 13 s to settle, with the page frozen and no indicator). This
// module carries the load from start to settle, with real counts the indicator shows:
//   1. 'reading'   the file is being turned into columns, analyses and plots (step text);
//   2. 'analyses'  the canvas mounts the analysis cards, a batch at a time ("Drawing
//                  analyses 34 of 120"); each mounted card computes;
//   3. 'plots'     the canvas mounts the plot cards ("Rendering plots 6 of 9");
//   4. 'settling'  nothing left to mount; waiting for computes and renders to stop.
// The canvas (WorkflowEditor) drives 2 and 3 (its revealSession), yielding to the browser
// between batches (yieldToBrowser) so the indicator paints and the long task of mounting a
// whole session at once is broken up. The workspace view mounts its plots itself; there the
// load goes straight from 1 to 4.
//
// The canvas mounts the session out of sight and shows it once it is arranged (its `arranging`,
// arrangeGate.js), so what the reader first sees is where everything stays.
//
// Settled means: the canvas has mounted everything and arranged it (overlaps moved apart, view
// fitted), no compute task is in flight in the worker pool, and no output column was written
// and no axis drawn for QUIET_MS. The same test as the load-perf harness's "output signature
// stable" (vault 2026-12-06), made from signals the app has rather than polling a digest.
//
// Plain module state on purpose (no owner): the load outlives the dialog that started it.
import { tick } from 'svelte';
import { pendingComputeTasks } from '$lib/workers/workerPool.js';

/** What the indicator shows. Reactive. */
export const loadProgress = $state({
	/** A load is running (from beginSessionLoad to its settle or failure). */
	active: false,
	/** 'reading' | 'analyses' | 'plots' | 'settling' */
	phase: 'reading',
	/** Step text while reading ("Loading 660 columns…"). */
	detail: '',
	/** Counts for the analyses and plots phases. `done` never goes down within a phase. */
	done: 0,
	total: 0,
	/** Where the file came from, for the heading ("Loading Antoulas2018…"). */
	label: '',
	/** The loaded nodes are held back, then mounted a batch at a time (canvas view). */
	revealing: false,
	/** While settling: how many analyses are still computing in the workers. */
	running: 0,
	/** The session was empty when this load began (the start screen may have been up). */
	fromEmpty: false,
	/** The indicator had not faded in yet when the settling phase began (see setLoadPhase). */
	settlingUnseen: false
});

/**
 * The indicator fades in this long after a load begins (LoadProgress.svelte's animation
 * delay), so a load that is over in under a second never flashes it.
 */
export const INDICATOR_DELAY_MS = 700;
// When the running load began (performance.now).
let loadBeganAt = 0;

/** Nothing was written or drawn for this long: the session has settled. */
export const QUIET_MS = 400;

let lastActivity = 0;
// When an output was last written or an axis drawn (noteLoadActivity alone: `lastActivity` is
// also pushed forward by the settle wait itself).
let lastWork = 0;
let loadToken = 0;
// Anything written or drawn since the reveal ended (a load with no canvas and nothing to
// compute, as in a headless test, need not wait the whole quiet period).
let activitySinceBuild = false;

/** An output column was written or a plot axis drawn: the session is still moving. */
export function noteLoadActivity() {
	if (!loadProgress.active) return;
	lastActivity = lastWork = performance.now();
	activitySinceBuild = true;
}

/** When an output column was last written or an axis drawn during a load (performance.now). */
export function lastLoadActivityAt() {
	return lastWork;
}

/** Give the browser a turn (paint, input) between batches of work. */
export function yieldToBrowser() {
	const s = globalThis.scheduler;
	if (typeof s?.yield === 'function') return s.yield();
	return new Promise((r) => setTimeout(r, 0));
}

// The canvas's reveal (WorkflowEditor registers it while mounted): mounts the loaded nodes a
// batch at a time and reports the counts. Null in the workspace view.
let revealer = null;
// And whether its own load passes (moving overlapping nodes apart, fitting the view) are done.
let layoutSettled = null;

/**
 * The canvas registers how it reveals a loaded session (`fn`), and how to tell that it has
 * finished arranging it (`settled`). Returns the unregister function.
 */
export function registerSessionRevealer(fn, settled = null) {
	revealer = fn;
	layoutSettled = settled;
	return () => {
		if (revealer === fn) {
			revealer = null;
			layoutSettled = null;
		}
	};
}

/** A load begins. Returns its token (a later load supersedes it). */
export function beginSessionLoad(label = '', { fromEmpty = false } = {}) {
	loadToken++;
	Object.assign(loadProgress, {
		fromEmpty,
		settlingUnseen: false,
		active: true,
		phase: 'reading',
		detail: '',
		done: 0,
		total: 0,
		label,
		running: 0,
		// Loaded nodes are held back (the canvas draws none, the compute host mounts none)
		// until revealLoadedSession mounts them in batches. The canvas may mount only once the
		// session has nodes, so whether there is a canvas is asked then, not now.
		revealing: true
	});
	lastActivity = loadBeganAt = performance.now();
	activitySinceBuild = false;
	return loadToken;
}

/** The session is in `core`: the canvas mounts its nodes, a batch at a time. */
export async function revealLoadedSession() {
	if (!loadProgress.active) return;
	try {
		if (revealer) await revealer();
	} finally {
		loadProgress.revealing = false;
		activitySinceBuild = false;
		lastActivity = performance.now();
	}
}

/**
 * A session load has drawn every node and only computes are left: the indicator has stepped
 * aside and the page is the user's (U32), although the caller's `loadingState.isLoading` stays
 * set until the load settles. Whatever holds input back while loading lets it through now.
 */
export function sessionLoadSettling() {
	return loadProgress.active && loadProgress.phase === 'settling';
}

/**
 * A load is running and its session is not on show yet: still being read and mounted, or
 * mounted on the canvas but not arranged (the canvas keeps it out of sight until then). The
 * start screen a load was started from stays up meanwhile (startVisibility.js), so the reader
 * goes from it straight to the arranged session, not by way of a blank canvas. Reactive.
 */
export function sessionLoadHidden() {
	if (!loadProgress.active) return false;
	if (loadProgress.revealing) return true;
	return !!layoutSettled && !layoutSettled();
}

/** Step text while the file is read. */
export function setLoadDetail(detail) {
	if (loadProgress.active) loadProgress.detail = detail;
}

/** Move to `phase` with `total` items (counts restart at 0). */
export function setLoadPhase(phase, total = 0) {
	if (!loadProgress.active) return;
	// A load whose nodes were all drawn before the indicator faded in: the session is on show
	// and usable, so the indicator waits its delay again, from now, and shows only if the
	// computes are still running then. Left on its first timer it faded in over a session
	// that had just appeared and was gone again 200 ms later (every example did this).
	if (phase === 'settling' && loadProgress.phase !== 'settling')
		loadProgress.settlingUnseen = performance.now() - loadBeganAt < INDICATOR_DELAY_MS + 240;
	loadProgress.phase = phase;
	loadProgress.total = total;
	loadProgress.done = 0;
}

/** `done` items of the current phase are finished (never moves backwards). */
export function setLoadDone(done) {
	if (!loadProgress.active) return;
	const n = Math.min(done, loadProgress.total);
	if (n > loadProgress.done) loadProgress.done = n;
}

/**
 * Resolve once the session has settled (see the module note), or after `maxMs` whatever
 * happens. The canvas's reveal must have finished first.
 */
export async function waitForLoadSettle({ maxMs = 600_000, token = loadToken } = {}) {
	const t0 = performance.now();
	for (;;) {
		await tick();
		await new Promise((r) => setTimeout(r, 50));
		if (token !== loadToken || !loadProgress.active) return;
		const now = performance.now();
		if (now - t0 > maxMs) return;
		if (loadProgress.revealing) continue;
		if (loadProgress.phase !== 'settling') setLoadPhase('settling');
		// The canvas moves and fits the nodes once they are all mounted: not settled before.
		if (layoutSettled && !layoutSettled()) {
			lastActivity = now;
			continue;
		}
		const running = pendingComputeTasks();
		if (loadProgress.running !== running) loadProgress.running = running;
		if (running > 0) {
			lastActivity = now;
			continue;
		}
		if (now - lastActivity >= (activitySinceBuild ? QUIET_MS : QUIET_MS / 4)) return;
	}
}

/** The load is over (settled, failed or superseded). */
export function endSessionLoad(token = loadToken) {
	if (token !== loadToken) return;
	loadProgress.active = false;
	loadProgress.revealing = false;
}
