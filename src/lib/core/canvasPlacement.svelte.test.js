// @ts-nocheck
// Every new canvas node (an import, a palette group, plot, analysis, transform or note, a quick
// plot, an AI-edit node, a paste) is placed by one rule (canvasPlacement.js): never on another
// node; to the right of the node it follows (below it when that is a plot or a note); with
// nothing to follow, the middle of the view; on screen when a free slot is there, else the
// view pans to it. E2E: tests/e2e/import-placement.spec.js, node-placement.spec.js.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { core, appState, createGroup } from '$lib/core/core.svelte.js';
import {
	visibleRect,
	centredSpot,
	boxesTouch,
	dropToFree,
	showsInView,
	revealPan,
	placeNode,
	placeNewNodes,
	fitViewport,
	openingViewport,
	allInView,
	isSinkId,
	groupBox,
	layoutObstacles,
	newNodePosition,
	newGroupPosition,
	registerCanvas,
	readViewSize,
	resetPlacementState,
	FLOW_GAP,
	STACK_GAP,
	VIEW_MARGIN,
	VIEW_MARGIN_RIGHT,
	HEAD_ROOM,
	FALLBACK_SPOT,
	FIT_PAD,
	FIT_MIN_ZOOM,
	OPEN_MIN_ZOOM,
	GROUP_W,
	GROUP_MIN_H,
	DEFAULT_NODE_BOX
} from './canvasPlacement.js';
import { nodePortAreaHeight } from '$lib/components/workflow/nodeRows.js';

const VIEW = { w: 1200, h: 800 };
const AT_REST = { x: 0, y: 0, z: 1 };
const centreOf = (at, size) => ({ x: at.x + size.w / 2, y: at.y + size.h / 2 });
const box = (x, y, w = 240, h = 180, extra = {}) => ({ x, y, w, h, ...extra });
/** No two boxes overlap, and each pair keeps `gap` px clear. */
function expectAllClear(boxes, gap = STACK_GAP) {
	for (let i = 0; i < boxes.length; i++) {
		for (let j = i + 1; j < boxes.length; j++) {
			expect(boxesTouch(boxes[i], boxes[j], gap - 0.5), `boxes ${i} and ${j}`).toBe(false);
		}
	}
}

beforeEach(() => {
	resetPlacementState();
	core.groups = [];
	core.nodeLayout = {};
	appState.workflowViewport = { x: 0, y: 0, z: 1 };
});
let unregister = null;
afterEach(() => {
	unregister?.();
	unregister = null;
	resetPlacementState();
});

describe('visibleRect and centredSpot', () => {
	it('centres a node on the middle of an unpanned view', () => {
		expect(visibleRect({ x: 0, y: 0, z: 1 }, VIEW)).toEqual({ x: 0, y: 0, w: 1200, h: 800, z: 1 });
		const size = { w: 240, h: 180 };
		const at = centredSpot(size, { x: 0, y: 0, z: 1 }, VIEW);
		expect(at).toEqual({ x: 480, y: 310 });
		expect(centreOf(at, size)).toEqual({ x: 600, y: 400 });
	});

	it('follows a pan', () => {
		// Panned 600 left and 400 up: the view's middle is canvas (1200, 800).
		const size = { w: 200, h: 100 };
		const at = centredSpot(size, { x: -600, y: -400, z: 1 }, VIEW);
		expect(centreOf(at, size)).toEqual({ x: 1200, y: 800 });
	});

	it('follows a zoom out and a zoom in (with a pan)', () => {
		const size = { w: 200, h: 100 };
		// Zoomed out to 0.5, the view spans 2400 x 1600 canvas px; its middle is (1200, 800).
		expect(centreOf(centredSpot(size, { x: 0, y: 0, z: 0.5 }, VIEW), size)).toEqual({
			x: 1200,
			y: 800
		});
		// Zoomed in to 2 and panned 100, 50: the view spans canvas x -50..550, y -25..375.
		expect(centreOf(centredSpot(size, { x: 100, y: 50, z: 2 }, VIEW), size)).toEqual({
			x: 250,
			y: 175
		});
	});

	it('keeps the header of a node taller (or wider) than the view on screen', () => {
		const tall = { w: 300, h: 2000 };
		const at = centredSpot(tall, { x: 0, y: 0, z: 1 }, VIEW);
		expect(at.y).toBe(VIEW_MARGIN);
		expect(centreOf(at, tall).x).toBe(600);
		// The margin is in screen px, so it scales with the zoom.
		expect(centredSpot(tall, { x: 0, y: 0, z: 2 }, VIEW).y).toBe(VIEW_MARGIN / 2);
		const wide = { w: 1500, h: 100 };
		expect(centredSpot(wide, { x: 0, y: 0, z: 1 }, VIEW).x).toBe(VIEW_MARGIN);
	});

	it('falls back to the old default spot when the canvas size is unknown', () => {
		expect(centredSpot({ w: 240, h: 180 }, { x: -500, y: 0, z: 1 }, null)).toEqual(FALLBACK_SPOT);
		expect(FALLBACK_SPOT).toEqual({ x: 80, y: 80 });
	});
});

describe('boxesTouch and dropToFree', () => {
	it('touch means overlapping, or within the gap', () => {
		expect(boxesTouch(box(0, 0, 100, 100), box(50, 50, 100, 100))).toBe(true);
		expect(boxesTouch(box(0, 0, 100, 100), box(100, 0, 100, 100))).toBe(false);
		expect(boxesTouch(box(0, 0, 100, 100), box(110, 0, 100, 100), 24)).toBe(true);
		expect(boxesTouch(box(0, 0, 100, 100), box(124, 0, 100, 100), 24)).toBe(false);
	});
	it('drops below everything in the way, keeping the gap', () => {
		const others = [box(0, 0, 100, 100), box(50, 110, 100, 100)];
		// Clear of the first at 124, but that lands on the second: below it instead.
		expect(dropToFree(box(0, 0, 100, 50), others)).toBe(210 + STACK_GAP);
		expect(dropToFree(box(400, 0, 100, 50), others)).toBe(0);
	});
});

describe('showsInView and revealPan', () => {
	const v = visibleRect(AT_REST, VIEW);
	it('a node that fits must be whole inside the margin', () => {
		expect(showsInView(box(16, 16, 200, 100), v)).toBe(true);
		expect(showsInView(box(10, 16, 200, 100), v)).toBe(false);
		expect(showsInView(box(944, 16, 200, 100), v)).toBe(true);
		expect(showsInView(box(950, 16, 200, 100), v)).toBe(false);
		expect(showsInView(box(16, 690, 200, 100), v)).toBe(false);
	});
	it('a node taller than half the view needs only its first half view on screen', () => {
		// Room is 768 high: 384 of an 833 px node must show.
		expect(showsInView(box(100, 400, 220, 833), v)).toBe(true);
		expect(showsInView(box(100, 401, 220, 833), v)).toBe(false);
	});
	it('zoomed in, at least the head of a node shows', () => {
		const zoomed = visibleRect({ x: 0, y: 0, z: 4 }, VIEW); // 300 x 200 canvas px
		// Room is 192 canvas px: half is 96, the head is HEAD_ROOM / 4 = 40: 96 is needed.
		expect(HEAD_ROOM / 4).toBeLessThan(96);
		expect(showsInView(box(4, 4, 100, 600), zoomed)).toBe(true);
		expect(showsInView(box(4, 104, 100, 600), zoomed)).toBe(false);
	});
	it('pans by the smallest move that shows the node, and not at all when it shows', () => {
		expect(revealPan(box(100, 100, 200, 100), AT_REST, VIEW)).toEqual({ x: 0, y: 0 });
		// Its right edge may reach 1200 - VIEW_MARGIN_RIGHT: the view moves right by 356.
		expect(revealPan(box(1300, 100, 200, 100), AT_REST, VIEW)).toEqual({
			x: -(1300 + 200 - (1200 - VIEW_MARGIN_RIGHT)),
			y: 0
		});
		expect(revealPan(box(100, -50, 200, 100), AT_REST, VIEW)).toEqual({ x: 0, y: 66 });
		// At zoom 0.5 a canvas px is half a screen px.
		const half = { x: 0, y: 0, z: 0.5 };
		const to = revealPan(box(3000, 100, 200, 100), half, VIEW);
		expect(showsInView(box(3000, 100, 200, 100), visibleRect({ ...to, z: 0.5 }, VIEW))).toBe(true);
		expect(revealPan(box(3000, 100, 200, 100), { ...to, z: 0.5 }, VIEW)).toEqual(to);
	});
	it('without a canvas size the pan is left alone', () => {
		expect(revealPan(box(5000, 5000), { x: 3, y: 4, z: 1 }, null)).toEqual({ x: 3, y: 4 });
	});
});

describe('placeNode', () => {
	const size = { w: 240, h: 245 };
	const opts = (extra = {}) => ({ viewport: AT_REST, viewSize: VIEW, ...extra });

	it('an empty canvas: the middle of the view', () => {
		const at = placeNode(size, opts());
		expect(centreOf(at, size)).toEqual({ x: 600, y: 400.5 - 0.5 + 0.5 });
		expect(at.reveal).toBe(false);
	});

	it('nothing selected and the middle free: the middle, whatever else is on the canvas', () => {
		const at = placeNode(size, opts({ others: [box(0, 0), box(900, 600, 100, 100)] }));
		expect({ x: at.x, y: at.y }).toEqual({ x: 480, y: 278 });
	});

	it('nothing selected and a data node in the middle: to its right, top aligned', () => {
		const data = box(480, 310, 240, 180, { id: 'group_1' });
		const at = placeNode(size, opts({ others: [data] }));
		expect(at).toEqual({ x: 480 + 240 + FLOW_GAP, y: 310, reveal: false });
	});

	it('with an anchor: to its right, top aligned, wherever the view centre is', () => {
		const anchor = box(100, 500, 240, 180, { id: 'group_1' });
		const at = placeNode(size, opts({ others: [anchor], anchor }));
		expect(at).toEqual({ x: 100 + 240 + FLOW_GAP, y: 500, reveal: false });
	});

	it('the slot to the right taken: steps down to the next free one', () => {
		const anchor = box(100, 100, 240, 180, { id: 'group_1' });
		const first = box(420, 100, 240, 245, { id: 'plot_0', sink: true });
		const at = placeNode(size, opts({ others: [anchor, first], anchor }));
		expect(at).toEqual({ x: 420, y: 100 + 245 + STACK_GAP, reveal: false });
	});

	it('an anchor that is a plot: below it, in its column, as a sibling', () => {
		const plot = box(420, 100, 240, 245, { id: 'plot_0', sink: true });
		const at = placeNode({ w: 220, h: 300 }, opts({ others: [box(100, 100), plot], anchor: plot }));
		expect(at).toEqual({ x: 420, y: 100 + 245 + STACK_GAP, reveal: false });
	});

	it('a data source ignores no anchor of its own: the middle, else below what is there', () => {
		const data = box(480, 310, 240, 180, { id: 'group_1' });
		const at = placeNode({ w: 240, h: 180 }, opts({ others: [data], kind: 'source' }));
		expect(at).toEqual({ x: 480, y: 310 + 180 + STACK_GAP, reveal: false });
	});

	it('an anchor whose top is above the view: the node starts at the top of the view', () => {
		const anchor = box(100, -300, 240, 900, { id: 'tableprocess_1' });
		const at = placeNode(size, opts({ others: [anchor], anchor }));
		expect(at).toEqual({ x: 420, y: VIEW_MARGIN, reveal: false });
	});

	it('nothing free on screen: of the slots tried, the one the view moves least to show', () => {
		// The column beside the anchor is full far past the bottom of the view; the next
		// column starts just past its right edge.
		const anchor = box(700, 100, 240, 180, { id: 'group_1' });
		const column = box(1020, 100, 240, 2000, { id: 'tableprocess_1' });
		const at = placeNode(size, opts({ others: [anchor, column], anchor }));
		expect(at).toEqual({ x: 1020 + 240 + FLOW_GAP, y: 100, reveal: true });
	});

	it('an anchor off screen is ignored: the node goes where the user is looking', () => {
		const anchor = box(5000, 5000, 240, 180, { id: 'group_1' });
		const at = placeNode(size, opts({ others: [anchor], anchor }));
		expect({ x: at.x, y: at.y }).toEqual({ x: 480, y: 278 });
	});

	it('the anchor column full to the bottom of the view: the next column to the right', () => {
		const anchor = box(100, 100, 240, 180, { id: 'group_1' });
		const column = [box(420, 100, 240, 300), box(420, 424, 240, 300)];
		const at = placeNode(size, opts({ others: [anchor, ...column], anchor }));
		// Below the column is y 748: off the 800 px view. Next column: 420 + 240 + 80.
		expect(at).toEqual({ x: 740, y: 100, reveal: false });
	});

	it('no free slot on screen: the first slot, flagged so the view pans to it', () => {
		const anchor = box(900, 100, 240, 180, { id: 'group_1' });
		const at = placeNode(size, opts({ others: [anchor], anchor }));
		// 900 + 240 + 80 = 1220, past the 1200 px view.
		expect(at).toEqual({ x: 1220, y: 100, reveal: true });
		const to = revealPan({ ...at, ...size }, AT_REST, VIEW);
		expect(showsInView({ ...at, ...size }, visibleRect({ ...to, z: 1 }, VIEW))).toBe(true);
		// The anchor is still on screen after the pan.
		expect(boxesTouch(anchor, visibleRect({ ...to, z: 1 }, VIEW))).toBe(true);
	});

	it('panned and zoomed: the same rule in canvas coordinates', () => {
		const viewport = { x: -1000, y: -500, z: 0.5 }; // canvas x 2000..4400, y 1000..2600
		const free = placeNode(size, { viewport, viewSize: VIEW });
		expect(centreOf(free, size)).toEqual({ x: 3200, y: 1800.5 - 0.5 + 0.5 });
		const data = box(3080, 1700, 240, 180, { id: 'group_1' });
		const at = placeNode(size, { viewport, viewSize: VIEW, others: [data] });
		expect(at).toEqual({ x: 3080 + 240 + FLOW_GAP, y: 1700, reveal: false });
	});

	it('near the right edge the node keeps clear of the buttons that float there, or the view pans', () => {
		// 520 + 240 + 80 + 240 = 1080 <= 1200 - 56: fits.
		const anchor = box(520, 300, 240, 180, { id: 'group_1' });
		expect(placeNode(size, opts({ others: [anchor], anchor })).reveal).toBe(false);
		// 1160 > 1144: under the buttons, so the view pans.
		const nearer = box(600, 300, 240, 180, { id: 'group_1' });
		expect(placeNode(size, opts({ others: [nearer], anchor: nearer })).reveal).toBe(true);
		expect(1200 - VIEW_MARGIN_RIGHT).toBe(1144);
	});

	it('a large plot (bigger than the view) beside its source keeps its head on screen', () => {
		const anchor = box(100, 100, 240, 180, { id: 'group_1' });
		const big = { w: 700, h: 1400 };
		const at = placeNode(big, opts({ others: [anchor], anchor }));
		expect(at).toEqual({ x: 420, y: 100, reveal: false });
	});

	it('without a canvas size: the default spot, stepping clear of what is there', () => {
		expect(placeNode(size, { viewport: AT_REST, viewSize: null })).toEqual({
			...FALLBACK_SPOT,
			reveal: false
		});
		const there = box(FALLBACK_SPOT.x, FALLBACK_SPOT.y, 240, 180, { id: 'group_1' });
		const at = placeNode(size, { viewport: AT_REST, viewSize: null, others: [there] });
		expect(at).toEqual({ x: FALLBACK_SPOT.x + 240 + FLOW_GAP, y: FALLBACK_SPOT.y, reveal: false });
	});

	it('ignores a position carried by the size (a pasted block passes its bounds)', () => {
		const at = placeNode({ x: 5000, y: -700, ...size }, opts());
		expect({ x: at.x, y: at.y }).toEqual({ x: 480, y: 278 });
	});

	it('returns whole pixels', () => {
		const at = placeNode({ w: 201, h: 101 }, { viewport: { x: 0, y: 0, z: 0.75 }, viewSize: VIEW });
		expect(Number.isInteger(at.x) && Number.isInteger(at.y)).toBe(true);
	});

	it('is deterministic: the same canvas gives the same spot', () => {
		const others = [box(480, 310, 240, 180, { id: 'a' }), box(800, 310, 240, 245, { id: 'b' })];
		const one = placeNode(size, opts({ others }));
		expect(placeNode(size, opts({ others: others.map((o) => ({ ...o })) }))).toEqual(one);
	});
});

describe('many adds in a row never overlap', () => {
	const SIZES = [
		{ w: 240, h: 245, sink: true }, // an empty plot
		{ w: 220, h: 833 }, // Cosinor, expanded
		{ w: 160, h: 90 }, // a transform
		{ w: 230, h: 400 },
		{ w: 520, h: 610, sink: true }, // a big plot
		{ w: 200, h: 160, kind: 'source', sink: true } // a note
	];
	const run = ({ viewport, viewSize, follow }) => {
		const placed = [box(0, 0, 240, 180, { id: 'n0' })];
		// The data node sits in the middle of the starting view.
		const v = visibleRect(viewport, viewSize);
		placed[0].x = Math.round(v.x + v.w / 2 - 120);
		placed[0].y = Math.round(v.y + v.h / 2 - 90);
		let view = { ...viewport };
		for (let i = 0; i < 24; i++) {
			const size = SIZES[i % SIZES.length];
			// `follow`: each add follows the one before it (the selection); else nothing selected.
			const anchor = follow ? placed[placed.length - 1] : null;
			const at = placeNode(size, {
				viewport: view,
				viewSize,
				others: placed,
				anchor,
				kind: size.kind
			});
			const b = { id: `n${i + 1}`, x: at.x, y: at.y, w: size.w, h: size.h, sink: !!size.sink };
			if (at.reveal) view = { ...revealPan(b, view, viewSize), z: view.z };
			// On screen after the add, either at once or after the pan.
			expect(showsInView(b, visibleRect(view, viewSize)), `add ${i + 1} on screen`).toBe(true);
			placed.push(b);
		}
		expectAllClear(placed);
		return placed;
	};
	for (const viewSize of [
		{ w: 1384, h: 900 },
		{ w: 1224, h: 720 },
		{ w: 700, h: 500 }
	]) {
		for (const viewport of [
			AT_REST,
			{ x: -830, y: 410, z: 1 },
			{ x: 300, y: -200, z: 0.5 },
			{ x: -50, y: -90, z: 2 }
		]) {
			const name = `${viewSize.w}x${viewSize.h} at pan ${viewport.x},${viewport.y} zoom ${viewport.z}`;
			it(`following the selection, ${name}`, () => run({ viewport, viewSize, follow: true }));
			it(`with nothing selected, ${name}`, () => run({ viewport, viewSize, follow: false }));
		}
	}
});

describe('placeNewNodes (nodes made in one step)', () => {
	it('places each clear of the others and of those before it', () => {
		const size = { w: 240, h: 180 };
		const spots = placeNewNodes([size, size, size], { viewport: AT_REST, viewSize: VIEW });
		expect(centreOf(spots[0], size)).toEqual({ x: 600, y: 400 });
		expectAllClear(spots.map((s) => ({ ...s, ...size })));
	});
	it('a node anchored on an earlier one in the same step lands to its right: a chain', () => {
		const size = { w: 200, h: 120 };
		const spots = placeNewNodes([size, { ...size, anchor: 0 }, { ...size, anchor: 1 }], {
			viewport: AT_REST,
			viewSize: VIEW,
			others: []
		});
		expect(spots[1]).toMatchObject({ x: spots[0].x + 200 + FLOW_GAP, y: spots[0].y });
		expect(spots[2]).toMatchObject({ x: spots[1].x + 200 + FLOW_GAP, y: spots[1].y });
	});
	it('two nodes fed by the same source stack in the column to its right', () => {
		const source = box(100, 100, 240, 180, { id: 'group_1' });
		const size = { w: 200, h: 120 };
		const spots = placeNewNodes(
			[
				{ ...size, anchor: source },
				{ ...size, anchor: source }
			],
			{ viewport: AT_REST, viewSize: VIEW, others: [source] }
		);
		expect(spots[0]).toMatchObject({ x: 420, y: 100 });
		expect(spots[1]).toMatchObject({ x: 420, y: 100 + 120 + STACK_GAP });
	});
});

describe('fitViewport and allInView', () => {
	const view = { w: 1224, h: 720 };
	it('content that fits is left at zoom 1 and centred', () => {
		const boxes = [box(60, 60, 240, 180), box(400, 60, 240, 245)];
		expect(allInView(boxes, AT_REST, view)).toBe(true);
		const fit = fitViewport(boxes, view);
		expect(fit.z).toBe(1);
	});
	it('content bigger than the window is zoomed out until all of it shows, inside the padding', () => {
		const boxes = [box(40, 24, 420, 200), box(60, 314, 240, 180), box(820, 1314, 420, 400)];
		expect(allInView(boxes, AT_REST, view)).toBe(false);
		const fit = fitViewport(boxes, view);
		expect(fit.z).toBeLessThan(1);
		expect(fit.z).toBeGreaterThanOrEqual(FIT_MIN_ZOOM);
		expect(allInView(boxes, fit, view)).toBe(true);
	});
	it('never zooms out past the floor: huge content shows from its top left corner', () => {
		const boxes = [box(100, 200, 240, 180), box(9000, 9000, 240, 180)];
		const fit = fitViewport(boxes, view);
		expect(fit.z).toBe(FIT_MIN_ZOOM);
		expect(fit.x).toBe(Math.round(FIT_PAD.left - 100 * FIT_MIN_ZOOM));
		expect(fit.y).toBe(Math.round(FIT_PAD.top - 200 * FIT_MIN_ZOOM));
	});
	it('a wider bottom padding (the help callout) keeps that strip clear', () => {
		const boxes = [box(60, 60, 240, 180), box(60, 500, 240, 180)];
		const pad = { ...FIT_PAD, bottom: FIT_PAD.bottom + 150 };
		expect(allInView(boxes, AT_REST, view)).toBe(true);
		expect(allInView(boxes, AT_REST, view, pad)).toBe(false);
		const fit = fitViewport(boxes, view, { pad });
		expect(allInView(boxes, fit, view, pad)).toBe(true);
	});
	it('nothing to fit, or no size: null', () => {
		expect(fitViewport([], view)).toBeNull();
		expect(fitViewport([box(0, 0)], null)).toBeNull();
	});
});

describe('openingViewport: a loaded session opens readable', () => {
	const view = { w: 1224, h: 720 };
	const roomW = view.w - FIT_PAD.left - FIT_PAD.right;
	it('a session that fits at a readable zoom opens whole, exactly as the fit shows it', () => {
		const boxes = [box(60, 60, 240, 180), box(700, 500, 400, 300)];
		const open = openingViewport(boxes, view);
		expect(open).toEqual(fitViewport(boxes, view));
		expect(open.z).toBeGreaterThanOrEqual(OPEN_MIN_ZOOM);
		expect(allInView(boxes, open, view)).toBe(true);
	});
	it('a tall session keeps the zoom that fits its width and opens on its top edge', () => {
		// 1000 wide (fits at 100%), 3000 tall (the whole of it would need about 22%).
		const boxes = [box(40, 24, 360, 190), box(60, 300, 240, 180), box(800, 2800, 240, 224)];
		expect(fitViewport(boxes, view).z).toBe(FIT_MIN_ZOOM);
		const open = openingViewport(boxes, view);
		expect(open.z).toBe(1);
		// The top of the session at the top padding, centred across.
		expect(24 * open.z + open.y).toBe(FIT_PAD.top);
		expect(40 * open.z + open.x).toBe(Math.round(FIT_PAD.left + (roomW - 1000) / 2));
		// The data source (top left) is in view.
		expect(allInView([boxes[1]], open, view)).toBe(true);
	});
	it('a session a little too wide is zoomed out to its width, never past the floor', () => {
		const boxes = [box(0, 0, 240, 180), box(1060, 2000, 240, 180)];
		const open = openingViewport(boxes, view);
		expect(open.z).toBe(Math.floor((roomW / 1300) * 100) / 100);
		expect(open.z).toBeGreaterThanOrEqual(OPEN_MIN_ZOOM);
		expect(open.z).toBeLessThan(1);
	});
	it('a session too wide and too tall opens at the floor on its top left corner', () => {
		const boxes = [box(100, 200, 240, 180), box(9000, 9000, 240, 180)];
		const open = openingViewport(boxes, view);
		expect(open.z).toBe(OPEN_MIN_ZOOM);
		expect(100 * open.z + open.x).toBe(FIT_PAD.left);
		expect(200 * open.z + open.y).toBe(FIT_PAD.top);
		expect(allInView([boxes[0]], open, view)).toBe(true);
	});
	it('the floor is a readable zoom, well above the floor of "Fit all"', () => {
		expect(OPEN_MIN_ZOOM).toBeGreaterThanOrEqual(0.8);
		expect(OPEN_MIN_ZOOM).toBeGreaterThan(FIT_MIN_ZOOM);
	});
	it('nothing to show, or no size: null', () => {
		expect(openingViewport([], view)).toBeNull();
		expect(openingViewport([box(0, 0)], null)).toBeNull();
	});
});

describe('isSinkId', () => {
	it('plots and notes are sinks; data and analyses are not', () => {
		expect(['plot_3', 'note_1'].map(isSinkId)).toEqual([true, true]);
		expect(['group_1', 'data_4', 'tableprocess_0', 'process_2', null].map(isSinkId)).toEqual([
			false,
			false,
			false,
			false,
			false
		]);
	});
});

describe('groupBox and layoutObstacles', () => {
	it('a group is at least its stored size, taller when its rows need it', () => {
		const g = { id: 'g', x: 10, y: 20, width: 240, height: 180, sourceColumnIds: [1, 2] };
		expect(groupBox(g)).toEqual({ id: 'g', x: 10, y: 20, w: 240, h: 180 });
		const many = { ...g, sourceColumnIds: Array.from({ length: 12 }, (_, i) => i) };
		expect(groupBox(many).h).toBe(nodePortAreaHeight(12));
		expect(groupBox(many).h).toBeGreaterThan(180);
	});
	it('reads a group at its layout position, and other nodes at their saved or default size', () => {
		const groups = [{ id: 'group_1', x: 80, y: 80, width: 240, height: 180, sourceColumnIds: [] }];
		const nodeLayout = {
			group_1: { x: 500, y: 90 },
			plot_0: { x: 900, y: 100, w: 320, h: 200 },
			tableprocess_3: { x: 100, y: 600 },
			bad: { x: 'x' }
		};
		expect(layoutObstacles({ groups, nodeLayout })).toEqual([
			{ id: 'group_1', x: 500, y: 90, w: 240, h: 180 },
			{ id: 'plot_0', x: 900, y: 100, w: 320, h: 200, sink: true },
			{ id: 'tableprocess_3', x: 100, y: 600, ...DEFAULT_NODE_BOX, sink: false }
		]);
	});
});

describe('live placement (newNodePosition, newGroupPosition)', () => {
	const mountCanvas = (boxes = () => [], size = VIEW, reveal = undefined) =>
		(unregister = registerCanvas({ boxes, viewSize: () => size, reveal }));

	it('centres a group on the mounted canvas view, at the current pan and zoom', () => {
		mountCanvas();
		appState.workflowViewport = { x: -1000, y: -500, z: 0.5 };
		// The view spans canvas x 2000..4400, y 1000..2600: its middle is (3200, 1800).
		const at = newGroupPosition();
		expect(centreOf(at, { w: GROUP_W, h: GROUP_MIN_H })).toEqual({ x: 3200, y: 1800 });
	});

	it('successive imports (several files at once) stack downwards, none on another', () => {
		mountCanvas();
		const spots = [];
		for (let i = 0; i < 3; i++) {
			const at = newGroupPosition({ rows: 2 });
			createGroup({ name: `t${i}`, ...at });
			spots.push(at);
		}
		expect(spots[1]).toEqual({ x: spots[0].x, y: spots[0].y + GROUP_MIN_H + STACK_GAP });
		expectAllClear(spots.map((s) => ({ ...s, w: GROUP_W, h: GROUP_MIN_H })));
	});

	it('a node goes to the right of a drawn node in the middle of the view, whatever its size', () => {
		const tall = { id: 'tableprocess_1', x: 370, y: 50, w: 460, h: 700 }; // centred on (600, 400)
		mountCanvas(() => [tall]);
		const size = { w: 200, h: 100 };
		expect(newNodePosition(size)).toEqual({ x: 370 + 460 + FLOW_GAP, y: 50, reveal: false });
		// ...unless that node is the one being placed.
		expect(newNodePosition(size, { exclude: ['tableprocess_1'] })).toEqual({
			x: 500,
			y: 350,
			reveal: false
		});
	});

	it('follows the node named as its anchor', () => {
		const data = { id: 'group_1', x: 100, y: 500, w: 240, h: 180 };
		mountCanvas(() => [data]);
		expect(newNodePosition({ w: 200, h: 100 }, { anchorId: 'group_1' })).toEqual({
			x: 100 + 240 + FLOW_GAP,
			y: 500,
			reveal: false
		});
	});

	it('a group taller than its stored size (many rows) is centred by its full height', () => {
		mountCanvas();
		const h = nodePortAreaHeight(12);
		expect(h).toBeGreaterThan(GROUP_MIN_H);
		const at = newGroupPosition({ rows: 12 });
		// Rounded to whole pixels, so within half a pixel of the middle.
		expect(Math.abs(centreOf(at, { w: GROUP_W, h }).y - 400)).toBeLessThanOrEqual(0.5);
	});

	it('a group with no free slot on screen asks the canvas to pan to it', () => {
		const revealed = [];
		// One huge node covers the middle of the view and everything to its right.
		const wall = { id: 'tableprocess_1', x: 480, y: -2000, w: 3000, h: 6000 };
		mountCanvas(
			() => [wall],
			VIEW,
			(b) => revealed.push(b)
		);
		const at = newGroupPosition();
		expect(at).toEqual({ x: 480, y: 4000 + STACK_GAP });
		expect(revealed).toEqual([{ ...at, w: GROUP_W, h: GROUP_MIN_H }]);
	});

	it('with the canvas unmounted, uses the saved view and the size the canvas last had', () => {
		mountCanvas();
		unregister();
		unregister = null;
		expect(readViewSize()).toEqual(VIEW);
		appState.workflowViewport = { x: -600, y: -400, z: 1 };
		const at = newGroupPosition();
		expect(centreOf(at, { w: GROUP_W, h: GROUP_MIN_H })).toEqual({ x: 1200, y: 800 });
		// The saved layout still counts as what is there.
		core.nodeLayout = { plot_0: { x: at.x, y: at.y, w: GROUP_W, h: GROUP_MIN_H } };
		expect(newGroupPosition()).toEqual({ x: at.x, y: at.y + GROUP_MIN_H + STACK_GAP });
	});

	it('with a canvas never mounted, keeps the old default spot (and still steps clear)', () => {
		appState.workflowViewport = { x: -600, y: -400, z: 1 };
		expect(newGroupPosition()).toEqual(FALLBACK_SPOT);
		createGroup({ name: 'first', ...FALLBACK_SPOT });
		expect(newGroupPosition()).toEqual({
			x: FALLBACK_SPOT.x,
			y: FALLBACK_SPOT.y + GROUP_MIN_H + STACK_GAP
		});
	});
});
