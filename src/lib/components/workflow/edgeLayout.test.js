// @ts-nocheck
import { describe, it, expect } from 'vitest';
import { positionEdges } from './edgeLayout.js';

// The end points of the canvas wires. Taking the two position maps as values is the point:
// the caller reads its `defaultPositions` derived once (efficiency review 2026-12-20,
// finding 2; the read itself is guarded by derivedLoopReads.guard.test.js).
describe('positionEdges', () => {
	const nodes = [
		{ id: 'a', w: 100 },
		{ id: 'b', w: 120 },
		{ id: 'p', w: 200 }
	];
	const ctx = (over = {}) => ({
		nodeById: new Map(nodes.map((n) => [n.id, n])),
		stablePositions: { b: { x: 500, y: 60 } },
		defaultPositions: { a: { x: 10, y: 20 }, b: { x: 300, y: 40 }, p: { x: 700, y: 80 } },
		nodeWidth: (n) => n.w,
		portAnchorY: (n, port, dir) => (dir === 'out' ? 7 : 11) + port.length,
		...over
	});
	const edge = (fromId, toId, extra = {}) => ({
		fromId,
		toId,
		fromPort: 'out',
		toPort: 'x',
		type: 'data',
		...extra
	});

	it('runs a wire from the right edge of its source port to the left edge of its target port', () => {
		const [e] = positionEdges([edge('a', 'p', { type: 'value' })], ctx());
		expect(e).toEqual({
			fromId: 'a',
			toId: 'p',
			fromPort: 'out',
			toPort: 'x',
			type: 'value',
			from: { x: 10 + 100, y: 20 + 7 + 3 },
			to: { x: 700, y: 80 + 11 + 1 }
		});
		expect('loopTop' in e).toBe(false);
	});

	it('prefers a stable position over the default one, at either end', () => {
		const [out, into] = positionEdges([edge('b', 'p'), edge('a', 'b')], ctx());
		expect(out.from).toEqual({ x: 500 + 120, y: 60 + 10 });
		expect(into.to).toEqual({ x: 500, y: 60 + 12 });
	});

	it('leaves out a wire with an end that has no position yet, and keeps the order', () => {
		const edges = [edge('a', 'gone'), edge('a', 'b'), edge('gone', 'p'), edge('b', 'p')];
		const placed = positionEdges(edges, ctx());
		expect(placed.map((e) => `${e.fromId}>${e.toId}`)).toEqual(['a>b', 'b>p']);
	});

	it('marks a node wired to itself with the y of its top edge', () => {
		const [e] = positionEdges([edge('p', 'p')], ctx());
		expect(e.loopTop).toBe(80);
	});
});
