// @ts-nocheck
import { describe, it, expect } from 'vitest';
import { settleBoxes, nudgeForGrowth } from './settleOverlaps.js';

const box = (id, x, y, w = 160, h = 100) => ({ id, x, y, w, h });

describe('settleBoxes', () => {
	it('moves nothing when nothing overlaps', () => {
		const moves = settleBoxes([box('a', 0, 0), box('b', 0, 200), box('c', 300, 0)]);
		expect(moves.size).toBe(0);
	});

	it('pushes an overlapped node just below the one above it', () => {
		// The CWT demo: two 208 px data nodes auto-placed 72 px apart.
		const moves = settleBoxes([box('hour', 50, 50, 160, 208), box('activity', 50, 122, 160, 208)]);
		expect([...moves]).toEqual([['activity', 50 + 208 + 24]]);
	});

	it('cascades down a column in order, and leaves other columns alone', () => {
		const moves = settleBoxes([
			box('a', 0, 0, 160, 300),
			box('b', 0, 200),
			box('c', 0, 350),
			box('side', 400, 10)
		]);
		expect(moves.get('b')).toBe(324);
		expect(moves.get('c')).toBe(324 + 100 + 24);
		expect(moves.has('side')).toBe(false);
		expect(moves.has('a')).toBe(false);
	});

	it('leaves group members where they are', () => {
		const frames = [{ x: 0, y: 0, w: 400, h: 400 }];
		const moves = settleBoxes([box('m1', 20, 20), box('m2', 20, 60)], frames);
		expect(moves.size).toBe(0);
	});

	it('only moves down, so a node above is never displaced', () => {
		const moves = settleBoxes([box('low', 0, 50), box('high', 0, 0)]);
		expect([...moves.keys()]).toEqual(['low']);
	});
});

describe('nudgeForGrowth', () => {
	it('moves nothing when the grown node still covers nothing', () => {
		const boxes = [box('a', 0, 0, 160, 150), box('b', 0, 200)];
		expect(nudgeForGrowth(boxes, 'a', { w: 160, h: 100 }).size).toBe(0);
	});

	it('a node that grew down pushes the node below it down, by only what it must', () => {
		// a was 100 tall with b 24 below it; a is now 300 tall.
		const boxes = [box('a', 0, 0, 160, 300), box('b', 0, 124)];
		const moves = nudgeForGrowth(boxes, 'a', { w: 160, h: 100 });
		expect([...moves]).toEqual([['b', { x: 0, y: 324 }]]);
	});

	it('the push carries on down the column', () => {
		const boxes = [box('a', 0, 0, 160, 300), box('b', 0, 124), box('c', 0, 248)];
		const moves = nudgeForGrowth(boxes, 'a', { w: 160, h: 100 });
		expect(moves.get('b')).toEqual({ x: 0, y: 324 });
		expect(moves.get('c')).toEqual({ x: 0, y: 448 });
	});

	it('a node that grew wider pushes the node to its right', () => {
		const boxes = [box('a', 0, 0, 400, 100), box('b', 240, 0)];
		const moves = nudgeForGrowth(boxes, 'a', { w: 160, h: 100 });
		expect([...moves]).toEqual([['b', { x: 424, y: 0 }]]);
	});

	it('leaves a node the grown one already overlapped, and nodes in other columns', () => {
		const boxes = [box('a', 0, 0, 160, 300), box('on', 40, 40), box('far', 500, 124)];
		expect(nudgeForGrowth(boxes, 'a', { w: 160, h: 100 }).size).toBe(0);
	});

	it('an unknown node moves nothing', () => {
		expect(nudgeForGrowth([box('a', 0, 0)], 'zz', { w: 1, h: 1 }).size).toBe(0);
	});

	it('afterwards nothing the grown node pushed overlaps anything', () => {
		const boxes = [
			box('a', 0, 0, 240, 520),
			box('b', 0, 270, 240, 180),
			box('c', 100, 474, 240, 245),
			box('d', 400, 0, 240, 400)
		];
		const moves = nudgeForGrowth(boxes, 'a', { w: 240, h: 245 });
		const after = boxes.map((b) => ({ ...b, ...(moves.get(b.id) ?? {}) }));
		for (let i = 0; i < after.length; i++) {
			for (let j = i + 1; j < after.length; j++) {
				const [p, q] = [after[i], after[j]];
				const overlap = p.x < q.x + q.w && p.x + p.w > q.x && p.y < q.y + q.h && p.y + p.h > q.y;
				expect(overlap, `${p.id} and ${q.id}`).toBe(false);
			}
		}
		expect(moves.has('d')).toBe(false);
	});
});
