// @ts-nocheck
import { describe, it, expect } from 'vitest';
import { pexp, plog } from './portableMath.js';

const ULP = 2 ** -52;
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

describe('portable exp and log (fdlibm)', () => {
	it('are within 1 ulp of the engine Math.exp / Math.log', () => {
		const r = rng(7);
		for (let i = 0; i < 20000; i++) {
			const x = (r() - 0.5) * 1400;
			const e = Math.exp(x);
			if (e > 0 && Number.isFinite(e) && e > 1e-300)
				expect(Math.abs(pexp(x) - e)).toBeLessThanOrEqual(Math.abs(e) * ULP);
			const y = r() * 10 ** ((r() - 0.5) * 600);
			const l = Math.log(y);
			expect(Math.abs(plog(y) - l)).toBeLessThanOrEqual(Math.max(Math.abs(l) * ULP, 1e-300));
		}
	});

	// Arguments where Node 24's Math.exp / Math.log differ from fdlibm in the last bit; the
	// expected values are fdlibm's (and Chrome 147's Math.exp / Math.log). An engine-provided
	// Math function can give either; pexp / plog must give these bits everywhere.
	it('give the fdlibm bits where engines differ', () => {
		expect(pexp(-22.493438720703125)).toBe(1.7030354356378607e-10);
		expect(plog(Math.abs(-2.2870349884033203) + 0.01)).toBe(0.8316191558083313);
	});

	it('handle the special values as Math does', () => {
		expect(pexp(0)).toBe(1);
		expect(pexp(-0)).toBe(1);
		expect(pexp(Infinity)).toBe(Infinity);
		expect(pexp(-Infinity)).toBe(0);
		expect(pexp(NaN)).toBeNaN();
		expect(pexp(710)).toBe(Infinity);
		expect(pexp(-746)).toBe(0);
		expect(Math.abs(pexp(1) - Math.E)).toBeLessThanOrEqual(Math.E * ULP); // fdlibm is 1 ulp high here
		expect(pexp(-745.13)).toBeGreaterThan(0); // subnormal result
		expect(plog(1)).toBe(0);
		expect(plog(0)).toBe(-Infinity);
		expect(plog(-0)).toBe(-Infinity);
		expect(plog(-1)).toBeNaN();
		expect(plog(Infinity)).toBe(Infinity);
		expect(plog(NaN)).toBeNaN();
		expect(plog(Math.E)).toBe(1);
		expect(plog(2)).toBe(Math.LN2);
		expect(plog(5e-324)).toBe(-744.4400719213812); // subnormal argument
	});
});
