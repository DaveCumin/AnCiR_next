// @ts-nocheck
// The travelling dots on the canvas wires (efficiency review 2026-12-20, finding 1).
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import { flushSync } from 'svelte';
import WorkflowEdges from './WorkflowEdges.svelte';
import { FLOW_DOT_MAX_STAGGER_S } from './flowDot.js';

const edge = (i, extra = {}) => ({
	fromId: `n${i}`,
	fromPort: 'out',
	toId: `n${i + 1}`,
	toPort: 'x',
	type: 'data',
	from: { x: 0, y: i * 10 },
	to: { x: 200, y: i * 10 + 30 },
	...extra
});
const edges = (n) => Array.from({ length: n }, (_, i) => edge(i));
const dots = () => [...document.querySelectorAll('.edge-flow-dot')];
const delayOf = (dot) => parseFloat(dot.style.animationDelay);

describe('edge flow dots', () => {
	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
	});

	it('2,000 wires: every dot has started within the cap', () => {
		// The worst draw for every dot.
		vi.spyOn(Math, 'random').mockReturnValue(0.999999);
		render(WorkflowEdges, { props: { edges: edges(2000) } });
		const delays = dots().map(delayOf);
		expect(delays).toHaveLength(2000);
		expect(delays.every(Number.isFinite)).toBe(true);
		// Before the cap the last of these started 199.9 s after the canvas was drawn.
		expect(Math.max(...delays)).toBeLessThanOrEqual(FLOW_DOT_MAX_STAGGER_S);
	});

	it('a small graph staggers its dots exactly as before: wire i waits i x random x 0.1 s', () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		render(WorkflowEdges, { props: { edges: edges(8) } });
		const delays = dots().map(delayOf);
		expect(delays).toHaveLength(8);
		delays.forEach((delay, i) => expect(delay).toBeCloseTo(i * 0.5 * 0.1, 9));
	});

	// The delay is chosen once per wire. Chosen in the each block's template it was tied to
	// the wire's INDEX, so a wire added or removed ahead of it re-rolled the delay of every
	// later dot, re-timing animations that had already played.
	it('a dot keeps its start delay when its wire moves or its place in the list shifts', async () => {
		const random = vi.spyOn(Math, 'random').mockReturnValue(0.5);
		const { rerender } = render(WorkflowEdges, { props: { edges: edges(6) } });
		const mine = dots();
		const before = mine.map(delayOf);
		const pathBefore = mine[5].style.getPropertyValue('offset-path');

		// A new draw would differ.
		random.mockReturnValue(0.9);
		// The last wire's target moves (a node is dragged)...
		const moved = edges(6);
		moved[5] = edge(5, { to: { x: 420, y: 333 } });
		await rerender({ edges: moved });
		flushSync();
		expect(mine[5].style.getPropertyValue('offset-path')).not.toBe(pathBefore);
		expect(mine.map(delayOf)).toEqual(before);

		// ...then a wire is added ahead of all of them.
		await rerender({ edges: [edge(100), ...moved] });
		flushSync();
		expect(dots()).toHaveLength(7);
		expect(mine.every((dot) => dot.isConnected)).toBe(true);
		expect(mine.map(delayOf)).toEqual(before);
	});

	it('a dot leaves the page when its animation ends, and only that dot', () => {
		render(WorkflowEdges, { props: { edges: edges(3) } });
		const [first, second] = dots();
		first.dispatchEvent(new Event('animationend'));
		flushSync();
		expect(first.isConnected).toBe(false);
		expect(second.isConnected).toBe(true);
		expect(dots()).toHaveLength(2);
		// The wires themselves are untouched.
		expect(document.querySelectorAll('.edge-line')).toHaveLength(3);
	});

	it('a wire added later gets a dot of its own; finished ones do not come back', async () => {
		const { rerender } = render(WorkflowEdges, { props: { edges: edges(2) } });
		for (const dot of dots()) dot.dispatchEvent(new Event('animationend'));
		flushSync();
		expect(dots()).toHaveLength(0);
		await rerender({ edges: edges(3) });
		flushSync();
		expect(dots()).toHaveLength(1);
	});

	it('a reference link carries no dot', () => {
		render(WorkflowEdges, { props: { edges: [edge(0), edge(1, { type: 'reference' })] } });
		expect(document.querySelectorAll('.edge-line')).toHaveLength(2);
		expect(dots()).toHaveLength(1);
	});
});
