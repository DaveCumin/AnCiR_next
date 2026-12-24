// @ts-nocheck
// Which nodes currently have a VISIBLE instance that computes them.
//
// Every analysis node (table process, free column process) computes inside its own
// component, and so does every plot that publishes metric output ports (Periodogram,
// FFT, Correlogram, Q-Q, Actogram). A node whose component is not mounted does not
// compute: its outputs keep whatever was last written (or whatever the session file
// held) while its inputs move on. That happens whenever the visible component is not
// on screen: a node collapsed on the canvas, a member of a collapsed composite, a plot
// hidden from the workspace, and, in the plots view, every node that is not selected.
//
// NodeComputeHost closes that gap by mounting a hidden, compute-only instance of the
// SAME component for every such node. To keep exactly one instance computing a node,
// the host must know which nodes are already mounted somewhere visible. That is this
// registry: each mount site that renders a node's computing instance (the canvas editor
// panel, the control panel, a plot preview, a workspace plot card, a facet generator's
// headless instance) claims the node's key for as long as it is mounted, and the host
// mounts its own instance only for keys nobody claims.
//
// Claims are COUNTED, not flagged: a table process expanded on the canvas AND selected
// in the control panel has two visible instances, and collapsing one of them must not
// make the host think the node went unmounted. Those two share one computation per
// input hash through the node memo (computeMemo.js); the host adds no third.
//
// Keys are the canvas node ids (`tableprocess_<id>`, `process_<id>`, `plot_<id>`), so
// the three id spaces cannot collide.
import { untrack } from 'svelte';

// One reactive count per key (P11). A SvelteMap tracks a key it does not hold through its
// shared version, so every reader of an unclaimed key re-ran on every first claim of ANY
// key: a load claims every node once, and every hidden-instance test re-ran per claim
// (quadratic). Here a reader depends on its own key's count only.
//
// Svelte does not track a source in the reaction that created it, so a slot must exist
// before a reaction reads it: the compute host creates the slots of its targets as it lists
// them (ensureComputeSlot), in its own derived, before any per-target reader runs; a claim
// creates its key's slot too. A slot is never deleted (a reader may still hold it); it is a
// few bytes per node id ever claimed or listed.
class Slot {
	count = $state(0);
}
/** key -> Slot. Plain Map: read only to find a slot, never as a dependency. */
// eslint-disable-next-line svelte/prefer-svelte-reactivity -- the reactive part is each Slot's own count
const slots = new Map();

function slotFor(key) {
	let s = slots.get(key);
	if (!s) {
		s = new Slot();
		slots.set(key, s);
	}
	return s;
}

/** The registry key for a node of `kind` ('tableprocess' | 'process' | 'plot') with `id`. */
export function computeKey(kind, id) {
	return id == null ? null : `${kind}_${id}`;
}

/** True while at least one visible instance of `key` is mounted. Reactive, per key. */
export function hasComputeOwner(key) {
	return key != null && slotFor(key).count > 0;
}

/** Number of visible instances claiming `key`. Reactive. For tests and diagnostics. */
export function computeOwnerCount(key) {
	return key == null ? 0 : slotFor(key).count;
}

/**
 * Make sure `key` has its count slot. The compute host calls this for every target as it
 * lists them, so the per-target readers it then mounts track their own key (see Slot).
 */
export function ensureComputeSlot(key) {
	if (key != null) slotFor(key);
}

/**
 * Claim `key` for one visible instance. Returns the release function, which is safe
 * to call more than once (a teardown can run twice when an attachment re-runs).
 */
export function claimComputeOwner(key) {
	if (key == null) return () => {};
	// Untracked: claims are made from effects and attachments, and reading the count
	// there would make the claiming effect depend on the very entry it writes (an
	// effect_update_depth_exceeded loop).
	const slot = untrack(() => slotFor(key));
	untrack(() => slot.count++);
	let released = false;
	return () => {
		if (released) return;
		released = true;
		untrack(() => {
			if (slot.count > 0) slot.count--;
		});
	};
}

/**
 * Attachment for a mount site: `<div {@attach computeOwner(key)}>` claims `key` while
 * the element is mounted and releases it on unmount (or when `key` changes).
 *
 * One function per key: Svelte re-attaches only when the attachment function itself changes,
 * and the canvas re-evaluates the expression whenever it hands a node card a new node object.
 * A fresh function each time released and re-claimed every mounted node on every graph change,
 * and each release and claim re-ran the compute host's test for that node (P11).
 */
// eslint-disable-next-line svelte/prefer-svelte-reactivity -- a plain cache of functions, never read reactively
const attachments = new Map();
export function computeOwner(key) {
	let a = attachments.get(key);
	if (!a) {
		a = () => claimComputeOwner(key);
		attachments.set(key, a);
	}
	return a;
}

// Whether the app is here to compute new nodes. While NodeComputeHost is mounted, every node
// gets a mounted instance (visible or hidden) that computes it, so the TableProcess
// constructor must not compute it as well: a node created already wired (a question chain, a
// palette add that wires itself, a paste, an AI edit) used to run every fit twice, and the
// constructor's run belonged to no compute runner, so nothing could supersede it. Without a
// host (the headless engine, the demo generator, a unit test) the constructor computes.
// A plain count: read once, when a node is constructed, never as a dependency.
let hosts = 0;

/** A compute host is mounted. Returns the release function (safe to call more than once). */
export function registerComputeHost() {
	hosts++;
	let released = false;
	return () => {
		if (released) return;
		released = true;
		hosts--;
	};
}

/** True while a compute host is mounted, so every node is computed by a mounted instance. */
export function computeHostMounted() {
	return hosts > 0;
}

/** Test seam: forget every claim. */
export function _resetComputeOwners() {
	for (const slot of slots.values()) slot.count = 0;
}
