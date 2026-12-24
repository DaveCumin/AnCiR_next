// The periodic double logistic visits only the tiles near each sample (C27, 2026-12-25).
//
// Its sums run over every period of the record's SPAN, so a day of 1-min data with one year
// mistyped as 2206 had 66,000 tiles at each of 1,440 samples and the fit never came back. Two
// claims: a fit no longer depends on how far away a stray time is, and every number it returns
// for an ordinary record is the SAME DOUBLE as when every tile was summed
// (src/test/fixtures/doublelogisticReference.js, the code before the change).
import { describe, expect, it } from 'vitest';
import { evaluateDoubleLogisticAtPoints, fitDoubleLogistic } from './doublelogistic.js';
import {
	evaluateDoubleLogisticAtPoints as referenceEvaluate,
	fitDoubleLogistic as referenceFit
} from '../../test/fixtures/doublelogisticReference.js';

function seeded(seed) {
	let s = seed;
	return () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
}
/** Every double as text, -0 and NaN told apart from 0 and null. */
const bits = (v) =>
	JSON.stringify(v, (_, x) => (typeof x === 'number' ? (Object.is(x, -0) ? '-0' : `${x}`) : x));

describe('an ordinary record: the same doubles as summing every tile', () => {
	it('seeded fits: even, uneven, gapped, noisy, fixed and free parameters', () => {
		const rnd = seeded(77);
		const pick = (a) => a[Math.floor(rnd() * a.length)];
		let fitted = 0;
		for (let c = 0; c < 90; c++) {
			const n = pick([12, 60, 200]);
			const dt = pick([0.1, 0.25, 1, 3]);
			const P = pick([3, 12, 24, 30]);
			const t = [];
			const x = [];
			for (let i = 0; i < n; i++) {
				if (c % 4 === 0 && i > n * 0.3 && i < n * 0.6) continue; // a gap
				const jitter = c % 3 ? 0 : rnd() * dt * 0.3;
				const late = c % 6 === 1 && i > n / 2 ? 500 : 0; // two stretches 500 h apart
				t.push(-20 + i * dt + jitter + late);
				const wave = Math.tanh(3 * Math.cos((2 * Math.PI * t.at(-1)) / P));
				x.push(10 + 5 * wave + (rnd() - 0.5) * (c % 5 ? 1 : 20));
			}
			const opts = {
				periodic: c % 9 !== 0,
				fixPeriod: c % 5 === 0,
				fixedPeriod: P,
				fixK1: c % 7 === 0,
				// 0 and a negative rate are no rising edge, and take every tile.
				fixedK1: pick([0.01, 0.5, 30, 0, -0.2]),
				fixK2: c % 8 === 0,
				fixedK2: pick([1e-4, 0.5, 8]),
				maxIterations: 200
			};
			const was = referenceFit(t, x, opts);
			const now = fitDoubleLogistic(t, x, opts);
			expect(bits(now), `case ${c} ${JSON.stringify(opts)}`).toBe(bits(was));
			if (!was) continue;
			fitted++;
			const at = Array.from({ length: 30 }, () => rnd() * 3000 - 1000);
			expect(bits(evaluateDoubleLogisticAtPoints(now.parameters, opts.periodic, at))).toBe(
				bits(referenceEvaluate(was.parameters, opts.periodic, at))
			);
		}
		expect(fitted).toBeGreaterThan(80);
	});

	it('curves over thousands of periods, with steep and gradual edges', () => {
		const at = Array.from({ length: 200 }, (_, i) => i * 0.37).concat([99990, 119990]);
		for (const k1 of [0.05, 0.3, 2, 400])
			for (const k2 of [0.03, 0.7, 60]) {
				const p = { M: -3, A: 7, k1, t1: 6, k2, t2: 17, T: 24 };
				expect(bits(evaluateDoubleLogisticAtPoints(p, true, at))).toBe(
					bits(referenceEvaluate(p, true, at))
				);
			}
	});

	it('the runs of tiles (over 5000 reaching one x) are within 0.2% of summing each', () => {
		// 30,000 periods and edges that take hundreds of them to rise.
		const at = [0, 12, 1000, 360000, 719000, 720000];
		for (const k of [1e-4, 3e-4, 6e-4]) {
			const p = { M: 2, A: 10, k1: k, t1: 6, k2: k * 1.5, t2: 17, T: 24 };
			const was = referenceEvaluate(p, true, at);
			const now = evaluateDoubleLogisticAtPoints(p, true, at);
			const range = Math.max(...was) - Math.min(...was);
			now.forEach((v, i) => expect(Math.abs(v - was[i])).toBeLessThan(0.002 * range));
		}
	});
});

describe('one stray time', () => {
	const N = 1440;
	/** A day of 1-min data with a 24 h rhythm; the last row's time at `stray` hours. */
	function day(stray, value = (h) => 50 + 40 * Math.cos((2 * Math.PI * (h - 8)) / 24)) {
		const t = Array.from({ length: N }, (_, i) => i / 60);
		const x = t.map((h, i) => value(h, i) + ((i * 7919) % 13));
		if (stray != null) t[N - 1] = stray;
		return [t, x];
	}
	/** 2025, 2206, a time nothing can be read into, and one as far in the past. */
	const FAR = [366 * 24, 1595424, 1e12, 1e300, -1595424];

	// The time limits are for a loop that grew with the span: at 2206 it did not end in 400 s.
	it.each(FAR)('at %d h: the fit comes back, and is the fit of the day', (far) => {
		const clean = fitDoubleLogistic(...day(null), { periodic: true });
		const t0 = performance.now();
		const r = fitDoubleLogistic(...day(far), { periodic: true });
		expect(performance.now() - t0).toBeLessThan(15000);
		if (Math.abs(far) > 1e15) return; // no fit is owed at a time like that, only an answer
		expect(r.rSquared).toBeGreaterThan(0.98);
		expect(Math.abs(r.parameters.T - clean.parameters.T)).toBeLessThan(0.2);
		expect(r.fitted.every(Number.isFinite)).toBe(true);
	});

	it.each([
		['noise', () => 0],
		['one short burst', (h) => (Math.abs(h - 9) < 0.02 ? 100 : 0)],
		['a trend (an edge at its flattest)', (h) => 20 * h],
		['a flat record', (_, i) => -((i * 7919) % 13)]
	])('%s at 2206: the fit comes back', (_, value) => {
		const t0 = performance.now();
		fitDoubleLogistic(...day(1595424, value), { periodic: true });
		expect(performance.now() - t0).toBeLessThan(25000);
	});
});
