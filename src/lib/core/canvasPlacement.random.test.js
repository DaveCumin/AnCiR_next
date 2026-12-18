// @ts-nocheck
// placeNode (canvasPlacement.js) against many seeded random canvases: crowded or sparse, any
// pan and zoom, anchors in the middle, at the edges and off screen, nodes from a transform to
// a plot bigger than the view. Whatever the canvas, the rule's promises hold:
//   - the new node is STACK_GAP clear of every node already there;
//   - it shows in the view, or it is flagged `reveal` and the smallest pan shows it;
//   - with an on-screen anchor that is not a plot or a note, it lands to the anchor's right
//     (its left edge FLOW_GAP or more past the anchor's right edge), so the wire runs left
//     to right, and never above the anchor's top (or the top of the view);
//   - the same canvas always gives the same spot.
// The worked cases are in canvasPlacement.svelte.test.js.
import { describe, it, expect } from 'vitest';
import {
	placeNode,
	placeNewNodes,
	dropToFree,
	revealPan,
	showsInView,
	visibleRect,
	boxesTouch,
	FLOW_GAP,
	STACK_GAP,
	VIEW_MARGIN
} from './canvasPlacement.js';

/** A small seeded generator (mulberry32), so a failure can be replayed. */
function rng(seed) {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

// Node sizes met on the canvas: a transform, a data node, an empty plot, a note, an analysis
// with its results listed, an expanded Cosinor, a big resized plot, a plot bigger than the view.
const SIZES = [
	{ w: 160, h: 90 },
	{ w: 240, h: 180 },
	{ w: 240, h: 245, sink: true },
	{ w: 200, h: 160, sink: true, kind: 'source' },
	{ w: 230, h: 400 },
	{ w: 220, h: 833 },
	{ w: 520, h: 610, sink: true },
	{ w: 900, h: 1300, sink: true }
];
const VIEWS = [
	{ w: 1384, h: 900 }, // 1440x900 less the rail
	{ w: 1224, h: 720 }, // 1280x720 less the rail
	{ w: 900, h: 620 }, // side panels open
	{ w: 520, h: 420 } // a narrow window
];
const ZOOMS = [0.35, 0.5, 0.75, 1, 1.5, 2];

/** A random canvas: a view, a viewport, and nodes that do not overlap one another. */
function randomCanvas(r) {
	const viewSize = VIEWS[Math.floor(r() * VIEWS.length)];
	const z = ZOOMS[Math.floor(r() * ZOOMS.length)];
	const viewport = { x: Math.round((r() - 0.5) * 3000), y: Math.round((r() - 0.5) * 3000), z };
	const v = visibleRect(viewport, viewSize);
	const others = [];
	const count = Math.floor(r() * 30);
	for (let tries = 0; others.length < count && tries < count * 20; tries++) {
		const s = SIZES[Math.floor(r() * SIZES.length)];
		// Mostly in and around the view, some well outside it.
		const spread = r() < 0.8 ? 1.4 : 4;
		const b = {
			id: `n${others.length}`,
			x: Math.round(v.x + (r() - 0.2) * v.w * spread),
			y: Math.round(v.y + (r() - 0.2) * v.h * spread),
			w: s.w,
			h: s.h,
			sink: !!s.sink
		};
		if (others.every((o) => !boxesTouch(o, b, 0))) others.push(b);
	}
	return { viewport, viewSize, v, others };
}

/** An anchor for the new node: none, one of the nodes there, or one hugging an edge. */
function randomAnchor(r, { v, others }) {
	const pick = r();
	if (pick < 0.25 || others.length === 0) return null;
	if (pick < 0.75) return others[Math.floor(r() * others.length)];
	// An anchor at an edge of the view (added to the canvas, clear of the rest when it can be).
	const edges = [
		{ x: v.x + v.w - 250, y: v.y + v.h / 2 }, // right edge
		{ x: v.x + 2, y: v.y + 2 }, // top left corner
		{ x: v.x + v.w / 2, y: v.y + v.h - 30 }, // bottom edge, mostly below the view
		{ x: v.x - 200, y: v.y + 40 } // mostly off the left edge
	];
	const e = edges[Math.floor(r() * edges.length)];
	const b = { id: 'edge', x: Math.round(e.x), y: Math.round(e.y), w: 240, h: 180, sink: false };
	if (others.some((o) => boxesTouch(o, b, 0))) return null;
	others.push(b);
	return b;
}

function check(seed) {
	const r = rng(seed);
	const canvas = randomCanvas(r);
	const { viewport, viewSize, v, others } = canvas;
	const anchor = randomAnchor(r, canvas);
	const size = SIZES[Math.floor(r() * SIZES.length)];
	const opts = { viewport, viewSize, others, anchor, kind: size.kind };
	const at = placeNode(size, opts);
	const placed = { x: at.x, y: at.y, w: size.w, h: size.h };
	const why = `seed ${seed}`;

	// Clear of everything there (a pixel of slack for the rounding to whole pixels).
	for (const o of others) {
		expect(boxesTouch(placed, o, STACK_GAP - 1), `${why}: on ${o.id}`).toBe(false);
	}
	// On screen, or flagged, and then the smallest pan shows it.
	if (!at.reveal) expect(showsInView(placed, v), `${why}: off screen, unflagged`).toBe(true);
	const pan = revealPan(placed, viewport, viewSize);
	const after = visibleRect({ ...pan, z: viewport.z }, viewSize);
	expect(showsInView(placed, after), `${why}: not shown after the pan`).toBe(true);
	// Beside an on-screen anchor that has inputs to feed: to its right, not above it.
	const beside = Boolean(anchor && boxesTouch(anchor, v) && !anchor.sink && size.kind !== 'source');
	if (beside) {
		expect(placed.x, `${why}: left of its anchor`).toBeGreaterThanOrEqual(
			anchor.x + anchor.w + FLOW_GAP
		);
		const top = Math.max(anchor.y, v.y + VIEW_MARGIN / v.z);
		expect(placed.y, `${why}: above its anchor`).toBeGreaterThanOrEqual(Math.round(top) - 1);
	}
	// Deterministic: a copy of the same canvas gives the same answer.
	const again = placeNode(
		{ ...size },
		{ ...opts, others: others.map((o) => ({ ...o })), anchor: anchor && { ...anchor } }
	);
	expect(again, `${why}: not deterministic`).toEqual(at);
	return { reveal: Boolean(at.reveal), beside };
}

describe('placeNode on random canvases', () => {
	it('keeps every promise on 3000 seeded canvases', () => {
		const seen = { onScreen: 0, flagged: 0, beside: 0 };
		for (let seed = 1; seed <= 3000; seed++) {
			const { reveal, beside } = check(seed);
			seen[reveal ? 'flagged' : 'onScreen']++;
			if (beside) seen.beside++;
		}
		// Each conditional promise above was really checked, not skipped on every canvas.
		expect(seen.onScreen, JSON.stringify(seen)).toBeGreaterThan(100);
		expect(seen.flagged, JSON.stringify(seen)).toBeGreaterThan(0);
		expect(seen.beside, JSON.stringify(seen)).toBeGreaterThan(100);
	});
});

describe('a long session of adds on random canvases', () => {
	// Each add follows the previous one (the user's selection) or nothing, the view pans when a
	// node is placed off screen, as the editor does: after 40 adds nothing overlaps.
	for (const seed of [11, 23, 37, 41, 53, 67, 79, 97]) {
		it(`seed ${seed}`, () => {
			const r = rng(seed);
			const canvas = randomCanvas(r);
			const { viewSize } = canvas;
			let viewport = canvas.viewport;
			const placed = [...canvas.others];
			for (let i = 0; i < 40; i++) {
				const size = SIZES[Math.floor(r() * SIZES.length)];
				const follow = r() < 0.7 && placed.length > canvas.others.length;
				const anchor = follow ? placed[placed.length - 1] : null;
				const at = placeNode(size, { viewport, viewSize, others: placed, anchor, kind: size.kind });
				const b = { id: `add${i}`, x: at.x, y: at.y, w: size.w, h: size.h, sink: !!size.sink };
				for (const o of placed) {
					expect(boxesTouch(b, o, STACK_GAP - 1), `add ${i} on ${o.id}`).toBe(false);
				}
				if (at.reveal) viewport = { ...revealPan(b, viewport, viewSize), z: viewport.z };
				expect(showsInView(b, visibleRect(viewport, viewSize)), `add ${i} on screen`).toBe(true);
				placed.push(b);
			}
		});
	}
});

describe('placeNewNodes on random canvases (a quick plot with its source, an AI edit)', () => {
	it('every node made in one step is clear of the canvas and of the others', () => {
		for (let seed = 1; seed <= 300; seed++) {
			const r = rng(seed * 7919);
			const { viewport, viewSize, others } = randomCanvas(r);
			const n = 1 + Math.floor(r() * 5);
			const items = Array.from({ length: n }, (_, i) => ({
				...SIZES[Math.floor(r() * SIZES.length)],
				// Some wired to a node made earlier in the step, some to a node already there.
				anchor: i > 0 && r() < 0.5 ? Math.floor(r() * i) : (others[0] ?? null)
			}));
			const spots = placeNewNodes(items, { viewport, viewSize, others });
			const boxes = spots.map((s, i) => ({ x: s.x, y: s.y, w: items[i].w, h: items[i].h }));
			for (const [i, b] of boxes.entries()) {
				for (const o of [...others, ...boxes.slice(0, i)]) {
					expect(boxesTouch(b, o, STACK_GAP - 1), `seed ${seed}, node ${i}`).toBe(false);
				}
			}
		}
	});
});

// dropToFree used to re-filter every box per step down: O(n^2) per drop, and the canvas drops
// a new node once per column tried, for each node placed. Sessions loaded with hundreds of
// unsaved node spots spent minutes in it (2026-12-06). The sweep must give the same `y`.
describe('dropToFree: the same drop as stepping, in O(n log n)', () => {
	// The rule as first written: drop below every box in the way until none is.
	function stepped(box, others, gap = STACK_GAP) {
		let y = box.y;
		for (let i = 0; i <= others.length; i++) {
			const hit = others.filter((o) => boxesTouch({ ...box, y }, o, gap));
			if (hit.length === 0) break;
			y = Math.max(...hit.map((o) => o.y + o.h)) + gap;
		}
		return y;
	}

	it('matches stepping on random piles, overlapping or not', () => {
		for (let seed = 1; seed <= 400; seed++) {
			const r = rng(seed * 104729);
			const others = Array.from({ length: Math.floor(r() * 60) }, () => ({
				x: Math.round(r() * 1200),
				y: Math.round(r() * 3000 - 500),
				w: 20 + Math.round(r() * 400),
				h: Math.round(r() * 600)
			}));
			const box = { x: Math.round(r() * 1200), y: Math.round(r() * 2000), w: 240, h: 180 };
			expect(dropToFree(box, others), `seed ${seed}`).toBe(stepped(box, others));
		}
	});

	it('reads each box a bounded number of times, however tall the pile', () => {
		const counted = (n) => {
			let reads = 0;
			const others = Array.from({ length: n }, (_, i) => {
				const y = i * 110;
				return {
					x: 0,
					w: 200,
					h: 100,
					get y() {
						reads++;
						return y;
					}
				};
			});
			// Shuffled, so the drop cannot lean on the order the boxes come in.
			const r = rng(n);
			for (let i = n - 1; i > 0; i--) {
				const j = Math.floor(r() * (i + 1));
				[others[i], others[j]] = [others[j], others[i]];
			}
			const y = dropToFree({ x: 50, y: 0, w: 100, h: 100 }, others);
			expect(y).toBe(n * 110 - 10 + STACK_GAP);
			return reads;
		};
		// Stepping read every box once per step: n^2 (4,000,000 at n = 2000).
		for (const n of [500, 2000]) expect(counted(n)).toBeLessThan(40 * n);
	});
});
