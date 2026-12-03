// Leading and trailing blanks must not change the filtered values of the real data, for every
// filter type, padding length and blank spelling (study 41, 2026-12-03: a column padded with
// trailing blanks to a longer colony's length was filtered differently, and 65 of 78 bees'
// RS changed with nothing said). Internal gaps keep the documented mean fill.
import { describe, it, expect } from 'vitest';
import { fftFilter } from './filters.js';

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
const signal = (n, seed) => {
	const r = rng(seed);
	return Array.from(
		{ length: n },
		(_, i) => 10 + 5 * Math.cos((2 * Math.PI * i) / 48) + 2 * Math.cos((2 * Math.PI * i) / 6) + r()
	);
};
const TYPES = [
	{ type: 'low', high: 0.25 },
	{ type: 'high', low: 0.1 },
	{ type: 'band', low: 0.05, high: 0.3 }
];

describe('fftFilter: blanks before and after the data take no part', () => {
	for (const opts of TYPES) {
		for (const n of [100, 128, 300]) {
			for (const [lead, trail] of [
				[0, 1],
				[0, 37],
				[5, 0],
				[13, 200],
				[0, 1000 - n]
			]) {
				for (const blank of [null, undefined, NaN, '']) {
					it(`${opts.type}, n ${n}, ${lead} before, ${trail} after, blank ${String(blank)}`, () => {
						const y = signal(n, n);
						const ref = fftFilter(y, opts);
						const padded = [...Array(lead).fill(blank), ...y, ...Array(trail).fill(blank)];
						const out = fftFilter(padded, opts);
						expect(out.length).toBe(padded.length);
						for (let i = 0; i < lead; i++) expect(out[i]).toBeNull();
						for (let i = 0; i < trail; i++) expect(out[lead + n + i]).toBeNull();
						for (let i = 0; i < n; i++) expect(out[lead + i]).toBeCloseTo(ref[i], 9);
					});
				}
			}
		}
	}

	it('an internal gap stays blank and is filled with the mean for the transform', () => {
		const y = signal(64, 2);
		const gapped = y.map((v, i) => (i >= 20 && i < 24 ? null : v));
		const valid = gapped.filter((v) => v != null);
		const mean = valid.reduce((a, b) => a + b, 0) / valid.length;
		const filled = gapped.map((v) => (v == null ? mean : v));
		const a = fftFilter(gapped, { type: 'low', high: 0.3 });
		const b = fftFilter(filled, { type: 'low', high: 0.3 });
		for (let i = 0; i < 64; i++) {
			if (i >= 20 && i < 24) expect(a[i]).toBeNull();
			else expect(a[i]).toBeCloseTo(b[i], 9);
		}
	});
});
