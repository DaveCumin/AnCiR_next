// @ts-nocheck
import { describe, it, expect } from 'vitest';
import { flowDotDelay, FLOW_DOT_MAX_STAGGER_S, FLOW_DOT_DURATION_S } from './flowDot.js';

// Efficiency review 2026-12-20, finding 1: the dot's delay was `i * random * 0.1 s` with no
// limit, so on a session of 842 wires some dot was still running 80 s after the canvas was
// drawn, and the browser repainted the whole canvas on every frame until the last one ended.
describe('flowDotDelay', () => {
	/** The delay as WorkflowEdges computed it before the cap. */
	const before = (i, random) => i * Math.abs(random * 10) * 0.01;

	it('is what it always was on a small graph (up to 20 wires)', () => {
		for (const random of [0, 0.25, 0.5, 0.999999]) {
			for (let i = 0; i <= 20; i++) {
				expect(flowDotDelay(i, random)).toBeCloseTo(before(i, random), 12);
			}
		}
	});

	it('never starts a dot later than the cap, however many wires there are', () => {
		let latest = 0;
		for (let i = 0; i < 2000; i++) latest = Math.max(latest, flowDotDelay(i, 0.999999));
		expect(latest).toBeLessThanOrEqual(FLOW_DOT_MAX_STAGGER_S);
		// The uncapped delay of the last of 2000 wires: over three minutes.
		expect(before(1999, 0.999999)).toBeGreaterThan(190);
		// So the whole flourish is over within a few seconds of the canvas being drawn.
		expect(latest + FLOW_DOT_DURATION_S).toBeLessThanOrEqual(3.5);
	});

	it('still staggers: a later wire can start later, and the random share spreads them', () => {
		expect(flowDotDelay(0, 0.9)).toBe(0);
		expect(flowDotDelay(10, 0.5)).toBeGreaterThan(flowDotDelay(5, 0.5));
		expect(flowDotDelay(500, 0.2)).toBeLessThan(flowDotDelay(500, 0.8));
	});

	it('draws its own random number in [0, 1) by default', () => {
		for (let n = 0; n < 50; n++) {
			const delay = flowDotDelay(1000);
			expect(delay).toBeGreaterThanOrEqual(0);
			expect(delay).toBeLessThan(FLOW_DOT_MAX_STAGGER_S);
		}
	});
});
