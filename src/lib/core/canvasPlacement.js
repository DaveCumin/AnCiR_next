// @ts-nocheck
// Where a NEW node goes on the workflow canvas: the one rule for every node the user adds
// (an imported table, a palette group, plot, analysis, transform or note, a quick plot, an
// AI-edit node, a paste).
//
// The rule (placeNode):
//   1. A new node never overlaps a node already there: STACK_GAP px is kept clear all round.
//   2. Dataflow reads left to right. With an ANCHOR (the node the new one follows: its wired
//      source, the node a quick plot was asked from, else the selected node) the new node goes
//      FLOW_GAP px to the anchor's right, top aligned, so its inputs face the anchor's output
//      dots and the wire runs left to right. A slot that is taken steps DOWN to the next free
//      one. An anchor that is a sink (a plot or a note) has nothing to feed, so the new node
//      goes BELOW it instead, in the same column, as its sibling.
//   3. With no anchor (nothing selected, or the anchor is off screen) the node is centred on
//      the middle of the view, as before (v82.60). When that spot is taken, the node sitting
//      there becomes the anchor, so the new node lands beside it and never on it.
//   4. The node stays on screen when a free slot exists there: when the anchor's column has
//      no visible free slot the next columns to the right are tried. When none has one, the
//      slot nearest the view is taken and the caller pans just far enough to show it
//      (`reveal`). Panning, not hunting for any free spot on screen, keeps the node beside
//      the node it follows.
//
// The v82.60 rule was "the view centre, stepping 24 px down and right off an exact
// collision". A node added after an import then covered the data node and its output dots,
// so the first wire could not be drawn (review 2026-11-30); rule 3 keeps its intent.
//
// The geometry is pure (placeNode, placeNewNodes, revealPan, layoutObstacles). The live
// helpers (newNodePosition, newGroupPosition) read the session: the canvas's drawn node boxes
// and its size while the workflow editor is mounted (it registers them), otherwise the saved
// layout, the saved viewport and the size the canvas last had. A canvas never mounted in
// this page load has no size, so the node goes to the old default spot (createGroup's 80, 80),
// stepping down past anything there.
import { core, appState } from '$lib/core/core.svelte.js';
import { nodePortAreaHeight } from '$lib/components/workflow/nodeRows.js';

/** Clear space between a node and the one placed to its right: room for a visible wire. */
export const FLOW_GAP = 80;
/** Clear space kept between a new node and every other node (canvas px). */
export const STACK_GAP = 24;
/** Space kept between a new node and the edge of the view (screen px). */
export const VIEW_MARGIN = 16;
/**
 * The same, at the right edge: the add button, the control panel tab and the layout and
 * zoom buttons float over that edge, and a node under them hides its output dots.
 */
export const VIEW_MARGIN_RIGHT = 56;
/** The least of a big node that must be on screen (screen px): its header and first rows. */
export const HEAD_ROOM = 160;
/** Where a node goes when the canvas size is unknown: createGroup's default spot. */
export const FALLBACK_SPOT = { x: 80, y: 80 };
/** A new group's frame (createGroup's width and minimum height). */
export const GROUP_W = 240;
export const GROUP_MIN_H = 180;
/** A saved node with no saved size: wider and taller than most collapsed or data nodes. */
export const DEFAULT_NODE_BOX = { w: 240, h: 160 };

/**
 * The visible part of the canvas, in canvas coordinates, for a viewport `{ x, y, z }` (pan in
 * px and zoom, appState.workflowViewport) and the canvas element's size `{ w, h }` (screen px).
 */
export function visibleRect(viewport, viewSize) {
	const z = viewport?.z || 1;
	return {
		// `+ 0` turns an unpanned -0 into 0.
		x: -(viewport?.x ?? 0) / z + 0,
		y: -(viewport?.y ?? 0) / z + 0,
		w: viewSize.w / z,
		h: viewSize.h / z,
		z
	};
}

/**
 * Top left that centres a `w` x `h` node on the middle of the view. A node bigger than the
 * view along an axis is pinned VIEW_MARGIN in from that edge instead, so its header (and
 * left edge) stays on screen. Without a view size, FALLBACK_SPOT.
 */
export function centredSpot({ w, h }, viewport, viewSize) {
	if (!(viewSize?.w > 0 && viewSize?.h > 0)) return { ...FALLBACK_SPOT };
	const v = visibleRect(viewport, viewSize);
	const m = VIEW_MARGIN / v.z;
	const along = (start, span, size) =>
		size > span - 2 * m ? start + m : start + span / 2 - size / 2;
	return { x: along(v.x, v.w, w), y: along(v.y, v.h, h) };
}

/** Whether boxes `a` and `b` come within `gap` px of each other (0: they overlap). */
export function boxesTouch(a, b, gap = 0) {
	return (
		a.x < b.x + b.w + gap && a.x + a.w + gap > b.x && a.y < b.y + b.h + gap && a.y + a.h + gap > b.y
	);
}

function overlapArea(a, b) {
	const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
	const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
	return w > 0 && h > 0 ? w * h : 0;
}

/**
 * The first `y` at or below `box.y` where `box` is `gap` px clear of every box in `others`
 * (same x). Each step drops below everything in the way.
 *
 * One sweep down the boxes in the new box's column, by top: the boxes whose top is above
 * the bottom of the box at `y` are a prefix of that order, and one of them is in the way
 * exactly when the lowest bottom among them reaches `y` (a box wholly above that bottom
 * line is passed). So the drop is O(n log n), not the O(n^2) of re-filtering every box per
 * step: placing the many unsaved nodes of a big published session at load took minutes
 * (2026-12-06).
 */
export function dropToFree(box, others, gap = STACK_GAP) {
	const col = others
		.filter((o) => box.x < o.x + o.w + gap && box.x + box.w + gap > o.x)
		.sort((a, b) => a.y - b.y);
	let y = box.y;
	let lowest = -Infinity;
	let i = 0;
	for (;;) {
		while (i < col.length && col[i].y < y + box.h + gap) {
			lowest = Math.max(lowest, col[i].y + col[i].h);
			i++;
		}
		if (!(lowest + gap > y)) return y;
		y = lowest + gap;
	}
}

/**
 * The part of a `size` box that has to be inside `room` canvas px of view: all of it, or
 * for a big node its first half view (at least HEAD_ROOM screen px: its header and first
 * rows). Asking for all of a node nearly as tall as the view would pan the node it was
 * placed beside off screen.
 */
function needed(size, room, z) {
	return Math.min(size, room, Math.max(HEAD_ROOM / z, room / 2));
}

/** The view `v` less its margins: where a new node may sit (canvas px). */
function roomIn(v) {
	const m = VIEW_MARGIN / v.z;
	return { x: v.x + m, y: v.y + m, w: v.w - m - VIEW_MARGIN_RIGHT / v.z, h: v.h - 2 * m };
}

/** Whether `box` shows in the view `v` (visibleRect): all of it, or enough of a big one. */
export function showsInView(box, v) {
	const r = roomIn(v);
	// Half a canvas px: placeNode rounds a spot to whole px, and a spot pinned to the view's
	// margin (the top of the view at zoom 0.35 is not a whole px) may round just outside it.
	const eps = 0.5;
	return (
		box.x >= r.x - eps &&
		box.y >= r.y - eps &&
		box.x + needed(box.w, r.w, v.z) <= r.x + r.w + eps &&
		box.y + needed(box.h, r.h, v.z) <= r.y + r.h + eps
	);
}

/**
 * The pan (`{ x, y }`, the viewport's) that brings `box` into view by the smallest move:
 * unchanged when it already shows (showsInView). The zoom is kept.
 */
export function revealPan(box, viewport, viewSize) {
	const pan = { x: viewport?.x ?? 0, y: viewport?.y ?? 0 };
	if (!(viewSize?.w > 0 && viewSize?.h > 0)) return pan;
	const v = visibleRect(viewport, viewSize);
	const r = roomIn(v);
	// The shift of the view (canvas px) along one axis: 0 when the needed part is inside.
	const shift = (lo, room, at, size) => {
		const hi = lo + room - needed(size, room, v.z);
		return at < lo ? at - lo : at > hi ? at - hi : 0;
	};
	return {
		// Not rounded: half a screen px is a whole canvas px at zoom 0.5, enough to leave the
		// node just outside the margin it was panned to.
		x: pan.x - shift(r.x, r.w, box.x, box.w) * v.z + 0,
		y: pan.y - shift(r.y, r.h, box.y, box.h) * v.z + 0
	};
}

/**
 * Where one new node of `size` (`{ w, h }`) goes: see the rule in the file comment.
 * @param {{w:number,h:number}} box its size (any position it carries is ignored)
 * @param {object} opts
 * @param {{x:number,y:number,z:number}} [opts.viewport] pan and zoom
 * @param {{w:number,h:number}|null} [opts.viewSize] the canvas element's size (screen px)
 * @param {Array<{id?:string,x:number,y:number,w:number,h:number,sink?:boolean}>} [opts.others]
 *   every node already there; `sink` marks a plot or a note (nothing is placed to its right)
 * @param {{x:number,y:number,w:number,h:number,sink?:boolean}|null} [opts.anchor] the node the
 *   new one follows; ignored when none of it is on screen
 * @param {'flow'|'source'} [opts.kind] 'flow' (default): a node with inputs, placed to the
 *   right of what it follows. 'source': a data node or a note, placed below what is in its way
 * @returns {{x:number,y:number,reveal:boolean}} rounded top left; `reveal` when the spot is
 *   off screen and the view should pan to it (revealPan)
 */
export function placeNode(box, { viewport, viewSize, others = [], anchor = null, kind = 'flow' }) {
	// Only the size counts: a caller may pass a whole box (a pasted block's bounds).
	const size = { w: box.w, h: box.h };
	const view = viewSize?.w > 0 && viewSize?.h > 0 ? visibleRect(viewport, viewSize) : null;
	const round = (p, reveal) => ({ x: Math.round(p.x), y: Math.round(p.y), reveal });
	let from = anchor && (!view || boxesTouch(anchor, view)) ? anchor : null;
	if (!from) {
		const want = { ...centredSpot(size, viewport, viewSize), ...size };
		const inWay = others.filter((o) => boxesTouch(want, o, STACK_GAP));
		if (inWay.length === 0) return round(want, false);
		// The node covering most of the wanted spot (the first, on a tie, so the result
		// does not depend on anything but the boxes and their order).
		from = inWay.reduce((best, o) => (overlapArea(want, o) > overlapArea(want, best) ? o : best));
	}
	const beside = kind === 'flow' && !from.sink;
	const x0 = beside ? from.x + from.w + FLOW_GAP : from.x;
	// Column by column to the right, while a column starts inside the view.
	// Top aligned with the node it follows, or with the top of the view when that node
	// starts above it.
	const y0 = view ? Math.max(from.y, view.y + VIEW_MARGIN / view.z) : from.y;
	const tried = [];
	for (let x = x0, i = 0; i < 64; i++, x += size.w + FLOW_GAP) {
		const spot = { x, y: dropToFree({ x, y: y0, ...size }, others) };
		tried.push(spot);
		if (!view) return round(spot, false);
		if (showsInView({ ...spot, ...size }, view)) return round(spot, false);
		if (x > view.x + view.w) break;
	}
	// Nothing free on screen: the slot the view has to move least to show (the first, on a
	// tie), so a full column sends the node to the next one, not far below.
	const panFor = (spot) => {
		const to = revealPan({ ...spot, ...size }, viewport, viewSize);
		return Math.max(Math.abs(to.x - (viewport?.x ?? 0)), Math.abs(to.y - (viewport?.y ?? 0)));
	};
	return round(
		tried.reduce((best, spot) => (panFor(spot) < panFor(best) ? spot : best)),
		true
	);
}

/**
 * Positions for nodes created together, in order: each by placeNode, clear of `others` and
 * of the ones placed before it. An item's `anchor` may be a box, or the index of an earlier
 * item (a node wired to one made in the same step).
 * @param {Array<{w:number,h:number,kind?:'flow'|'source',sink?:boolean,
 *   anchor?:object|number|null}>} items
 * @param {{ viewport?: {x:number,y:number,z:number}, viewSize?: {w:number,h:number}|null,
 *           others?: Array<{x:number,y:number,w:number,h:number,sink?:boolean}> }} opts
 * @returns {Array<{x:number,y:number,reveal:boolean}>} one per item
 */
export function placeNewNodes(items, { viewport, viewSize, others = [] }) {
	const taken = [...others];
	const placed = [];
	return items.map((item) => {
		const anchor = typeof item.anchor === 'number' ? placed[item.anchor] : item.anchor;
		const at = placeNode(item, {
			viewport,
			viewSize,
			others: taken,
			anchor: anchor ?? null,
			kind: item.kind
		});
		const box = { x: at.x, y: at.y, w: item.w, h: item.h, sink: !!item.sink };
		taken.push(box);
		placed.push(box);
		return at;
	});
}

/** The lowest zoom a fit to the window uses: below it the node text cannot be read. */
export const FIT_MIN_ZOOM = 0.35;
/**
 * Space kept between the fitted nodes and the edges of the canvas (screen px). The right
 * side is wider: the add button and the layout and zoom buttons float over that edge.
 */
export const FIT_PAD = { left: 24, top: 24, right: 64, bottom: 24 };

/**
 * The viewport (`{ x, y, z }`) that shows every box in a canvas of `viewSize`: zoomed out
 * only as far as needed (never in past 1, never out past `minZoom`) and centred. Content too
 * big even at `minZoom` is shown from its top left corner. Null when there is nothing to fit
 * or no size to fit it to.
 * @param {Array<{x:number,y:number,w:number,h:number}>} boxes
 * @param {{w:number,h:number}|null} viewSize
 */
export function fitViewport(boxes, viewSize, { pad = FIT_PAD, minZoom = FIT_MIN_ZOOM } = {}) {
	if (!boxes?.length || !(viewSize?.w > 0 && viewSize?.h > 0)) return null;
	const x0 = Math.min(...boxes.map((b) => b.x));
	const y0 = Math.min(...boxes.map((b) => b.y));
	const w = Math.max(...boxes.map((b) => b.x + b.w)) - x0;
	const h = Math.max(...boxes.map((b) => b.y + b.h)) - y0;
	const roomW = viewSize.w - pad.left - pad.right;
	const roomH = viewSize.h - pad.top - pad.bottom;
	if (!(roomW > 0 && roomH > 0)) return null;
	const z = Math.max(minZoom, Math.min(1, roomW / Math.max(w, 1), roomH / Math.max(h, 1)));
	// Two decimals, like a zoom the user steps to, so node text renders on whole steps.
	const zoom = Math.max(minZoom, Math.floor(z * 100) / 100);
	const along = (start, size, room, lead) =>
		Math.round(lead + Math.max(0, (room - size * zoom) / 2) - start * zoom);
	return { x: along(x0, w, roomW, pad.left), y: along(y0, h, roomH, pad.top), z: zoom };
}

/**
 * The lowest zoom a session OPENS at: node text (11 px) stays comfortably readable. A session
 * that does not fit at this zoom opens showing its start, and the rest is reached by panning
 * or with the "Fit all" control (which still goes down to FIT_MIN_ZOOM).
 */
export const OPEN_MIN_ZOOM = 0.8;

/**
 * The viewport (`{ x, y, z }`) a loaded session opens at, when its saved view is untouched.
 * Everything in view and centred when that takes no less than `minZoom`. Otherwise the zoom
 * that fits the WIDTH (never below `minZoom`, never above 1), opened at the START of the
 * workflow: its top edge at the top of the canvas, centred across when the width fits and
 * from its left edge when it does not. The data source sits top left in every layout the app
 * makes, so it is what the user sees first; the rest is a pan away. Null when there is
 * nothing to show or no size to show it in.
 * @param {Array<{x:number,y:number,w:number,h:number}>} boxes
 * @param {{w:number,h:number}|null} viewSize
 */
export function openingViewport(boxes, viewSize, { pad = FIT_PAD, minZoom = OPEN_MIN_ZOOM } = {}) {
	if (!boxes?.length || !(viewSize?.w > 0 && viewSize?.h > 0)) return null;
	const whole = fitViewport(boxes, viewSize, { pad, minZoom: 0.01 });
	if (!whole) return null;
	if (whole.z >= minZoom) return whole;
	const x0 = Math.min(...boxes.map((b) => b.x));
	const y0 = Math.min(...boxes.map((b) => b.y));
	const w = Math.max(...boxes.map((b) => b.x + b.w)) - x0;
	const roomW = viewSize.w - pad.left - pad.right;
	const z = Math.max(minZoom, Math.min(1, Math.floor((roomW / Math.max(w, 1)) * 100) / 100));
	return {
		x: Math.round(pad.left + Math.max(0, (roomW - w * z) / 2) - x0 * z),
		y: Math.round(pad.top - y0 * z),
		z
	};
}

/**
 * Whether every box shows whole in the canvas at `viewport`, FIT_PAD in from its edges.
 */
export function allInView(boxes, viewport, viewSize, pad = FIT_PAD) {
	if (!(viewSize?.w > 0 && viewSize?.h > 0)) return true;
	const z = viewport?.z || 1;
	const px = viewport?.x ?? 0;
	const py = viewport?.y ?? 0;
	return boxes.every(
		(b) =>
			b.x * z + px >= pad.left - 0.5 &&
			b.y * z + py >= pad.top - 0.5 &&
			(b.x + b.w) * z + px <= viewSize.w - pad.right + 0.5 &&
			(b.y + b.h) * z + py <= viewSize.h - pad.bottom + 0.5
	);
}

/** Whether a canvas node id names a sink (a plot or a note): nothing is placed to its right. */
export const isSinkId = (id) => /^(plot|note)_/.test(String(id ?? ''));

/** A group's frame on the canvas: its stored size, taller when its rows need more room. */
export function groupBox(g, x = g.x, y = g.y) {
	const rows = Array.isArray(g.allColumnIds)
		? g.allColumnIds.length
		: (g.sourceColumnIds?.length ?? 0);
	return {
		id: g.id,
		x: Number(x) || 0,
		y: Number(y) || 0,
		w: Number(g.width) || GROUP_W,
		h: Math.max(Number(g.height) || GROUP_MIN_H, nodePortAreaHeight(rows))
	};
}

/**
 * Everything already on the canvas, from the session alone: each group's frame and each
 * other node the saved layout places (at its saved size, else DEFAULT_NODE_BOX).
 * @param {{ groups?: object[], nodeLayout?: Record<string, {x:number,y:number,w?:number,h?:number}> }} s
 */
export function layoutObstacles({ groups = [], nodeLayout = {} } = {}) {
	const out = groups.map((g) => {
		const saved = nodeLayout?.[g.id];
		// The canvas moves a group by its layout entry first; the group's own x/y follows.
		return Number.isFinite(saved?.x) && Number.isFinite(saved?.y)
			? groupBox(g, saved.x, saved.y)
			: groupBox(g);
	});
	const groupIds = new Set(groups.map((g) => g.id));
	for (const [id, p] of Object.entries(nodeLayout ?? {})) {
		if (groupIds.has(id) || !Number.isFinite(p?.x) || !Number.isFinite(p?.y)) continue;
		out.push({
			id,
			x: p.x,
			y: p.y,
			w: Number(p.w) > 0 ? Number(p.w) : DEFAULT_NODE_BOX.w,
			h: Number(p.h) > 0 ? Number(p.h) : DEFAULT_NODE_BOX.h,
			sink: isSinkId(id)
		});
	}
	return out;
}

// The workflow editor, while mounted, supplies its drawn node boxes and its own size.
let canvas = null;
// The canvas element's size the last time it was read, kept after the editor unmounts so a
// node added from the workspace view is centred on the view the canvas will reopen at.
let lastViewSize = null;

/**
 * Called by WorkflowEditor on mount: `boxes` returns every node's drawn box (canvas
 * coordinates), `viewSize` the canvas element's size in screen px. Returns the unregister
 * function (for unmount).
 * `reveal(box)` pans the view to show a box that was placed off screen.
 * @param {{ boxes: () => Array<{id?:string,x:number,y:number,w:number,h:number,sink?:boolean}>,
 *           viewSize: () => ({w:number,h:number}|null),
 *           reveal?: (box: {x:number,y:number,w:number,h:number}) => void }} c
 */
export function registerCanvas(c) {
	canvas = c;
	readViewSize();
	return () => {
		if (canvas === c) {
			readViewSize();
			canvas = null;
		}
	};
}

/** The canvas size: live while mounted, else the last one seen, else null. */
export function readViewSize() {
	const s = canvas?.viewSize?.();
	if (s?.w > 0 && s?.h > 0) lastViewSize = { w: s.w, h: s.h };
	return lastViewSize;
}

/** Forget the remembered canvas size (tests). */
export function resetPlacementState() {
	canvas = null;
	lastViewSize = null;
}

/** Everything on the canvas now: drawn boxes, plus saved layout for anything not drawn. */
function liveObstacles() {
	const drawn = canvas?.boxes?.() ?? [];
	const drawnIds = new Set(drawn.map((d) => d.id));
	// Saved layout covers what is not drawn: the editor is not mounted, or a group created in
	// this same tick has not rendered yet.
	const saved = layoutObstacles({ groups: core.groups, nodeLayout: core.nodeLayout }).filter(
		(b) => !drawnIds.has(b.id)
	);
	return [...drawn, ...saved];
}

/**
 * Position for one new node of size `{ w, h }`, from the live session (see the file comment).
 * @param {{ w: number, h: number }} size
 * @param {{ exclude?: Iterable<string>, kind?: 'flow'|'source', anchorId?: string|null }} [opts]
 *   `exclude`: node ids not to count as already there; `anchorId`: the node it follows
 * @returns {{x:number,y:number,reveal:boolean}}
 */
export function newNodePosition(size, { exclude = [], kind = 'flow', anchorId = null } = {}) {
	const skip = new Set(exclude);
	const others = liveObstacles().filter((b) => !skip.has(b.id));
	return placeNode(size, {
		viewport: appState.workflowViewport,
		viewSize: readViewSize(),
		others,
		anchor: anchorId == null ? null : (others.find((b) => b.id === anchorId) ?? null),
		kind
	});
}

/**
 * Position for a new group with `rows` column rows (an import, a palette group): a data
 * source, so the middle of the view, or below the node already there. Pass the result to
 * createGroup. When the spot is off screen the canvas pans to it (the editor's reveal).
 * @param {{ rows?: number }} [opts]
 * @returns {{x:number,y:number}}
 */
export function newGroupPosition({ rows = 0 } = {}) {
	const size = { w: GROUP_W, h: Math.max(GROUP_MIN_H, nodePortAreaHeight(rows)) };
	const at = newNodePosition(size, { kind: 'source' });
	if (at.reveal) canvas?.reveal?.({ x: at.x, y: at.y, ...size });
	return { x: at.x, y: at.y };
}
