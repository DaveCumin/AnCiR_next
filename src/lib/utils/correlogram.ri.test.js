import { describe, it, expect } from 'vitest';
import { computeAutocorrelation, rhythmicityIndex } from './correlogram.js';

// Dowse's rhythmicity index (Dowse 2007, MiMB 362:29-45, p. 40): the height of the THIRD peak
// counting lag 0 as the first, a peak being the maximum of a positive lobe (a run of r > 0).
// `thirdPeak` is an independent transcription of the MiMB 362 replication's
// dowse_methods.py third_peak (lobes collected first, then argmax of the third).
function thirdPeak(r) {
	const lobes = [];
	let i = 0;
	while (i < r.length) {
		if (r[i] > 0) {
			let j = i;
			while (j < r.length && r[j] > 0) j++;
			lobes.push([i, j]);
			i = j;
		} else i++;
	}
	if (lobes.length < 3) return null;
	const [a, b] = lobes[2];
	let k = a;
	for (let m = a; m < b; m++) if (r[m] > r[k]) k = m;
	return { ri: r[k], index: k };
}

// Seeded LCG + Box-Muller, so the noisy records are reproducible.
function rng(seed) {
	let s = seed >>> 0;
	const u = () => ((s = (1664525 * s + 1013904223) >>> 0) + 0.5) / 4294967296;
	return () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
}

describe('rhythmicityIndex (Dowse RI)', () => {
	it('takes the third positive lobe counting lag 0, not the first peak after lag 0', () => {
		const lags = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
		const r = [1, 0.4, -0.2, 0.5, 0.6, -0.1, 0.3, 0.35, 0.2, -0.3, 0.25];
		const ri = rhythmicityIndex(lags, r);
		expect(ri).toEqual({ ri: 0.35, lag: 7, index: 7 });
		expect(thirdPeak(r)).toEqual({ ri: 0.35, index: 7 });
	});

	it('never counts a wiggle inside a lobe as a peak', () => {
		// Lobe 2 has two local maxima (0.5 and 0.6): one peak, its larger value.
		const lags = [0, 1, 2, 3, 4, 5, 6, 7, 8];
		const r = [1, -0.1, 0.5, 0.3, 0.6, -0.2, 0.2, 0.1, -0.1];
		expect(rhythmicityIndex(lags, r)).toEqual({ ri: 0.2, lag: 6, index: 6 });
	});

	it('is null with fewer than three lobes, or when the correlogram does not start at lag 0', () => {
		expect(rhythmicityIndex([0, 1, 2, 3], [1, -0.5, 0.4, -0.1])).toBeNull();
		expect(rhythmicityIndex([1, 2, 3, 4, 5, 6], [0.5, -0.5, 0.4, -0.1, 0.3, -0.2])).toBeNull();
		expect(rhythmicityIndex([], [])).toBeNull();
	});

	it('ends a lobe at r = 0 and at a missing (NaN) r, as r > 0 does in numpy', () => {
		const lags = [0, 1, 2, 3, 4, 5, 6];
		expect(rhythmicityIndex(lags, [1, 0, 0.3, NaN, 0.2, -0.1, 0.5])).toEqual({
			ri: 0.2,
			lag: 4,
			index: 4
		});
	});

	it('matches third_peak on noisy rhythms and white noise (40 seeded records)', () => {
		const t = Array.from({ length: 240 }, (_, i) => i);
		for (let seed = 1; seed <= 40; seed++) {
			const g = rng(seed);
			const amp = seed % 4; // 0 = white noise
			const y = t.map((x) => amp * Math.cos((2 * Math.PI * x) / 24) + g());
			const acf = computeAutocorrelation(t, y, 1, 120, 0);
			const want = thirdPeak(acf.correlations);
			const got = rhythmicityIndex(acf.lags, acf.correlations);
			if (!want) {
				expect(got).toBeNull();
				expect(acf.rhythmicityIndex).toBeNaN();
			} else {
				expect(got.index).toBe(want.index);
				expect(acf.rhythmicityIndex).toBe(want.ri);
				expect(acf.rhythmicityIndexLag).toBe(acf.lags[want.index]);
			}
		}
	});

	it('reads near lag 2 tau for a clean rhythm, below the first peak after lag 0', () => {
		const t = Array.from({ length: 240 }, (_, i) => i);
		const y = t.map((x) => Math.cos((2 * Math.PI * x) / 24));
		const acf = computeAutocorrelation(t, y, 1, 120, 0);
		expect(acf.rhythmicityIndexLag).toBe(48);
		expect(acf.peakLag).toBe(24);
		expect(acf.rhythmicityIndex).toBeLessThan(acf.peakCorrelation);
		expect(acf.rhythmicityIndex).toBeGreaterThan(0.5);
	});

	it('is blank (NaN) when a min lag cuts off lag 0', () => {
		const t = Array.from({ length: 240 }, (_, i) => i);
		const y = t.map((x) => Math.cos((2 * Math.PI * x) / 24));
		expect(computeAutocorrelation(t, y, 1, 120, 10).rhythmicityIndex).toBeNaN();
	});
});

describe('rhythmicityIndex: only lobes above zero count', () => {
	it('skips a peak that stays below zero and takes the next positive lobe (third_peak)', () => {
		// The "peak" near one period (-0.05 at lag 4) never rises above zero, so it is not a
		// lobe: lobes are lag 0, lag 6..7, lag 10, and the RI is the third, 0.2 at lag 10.
		const lags = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
		const r = [1, 0.3, -0.4, -0.2, -0.05, -0.3, 0.25, 0.1, -0.2, -0.1, 0.2, -0.1];
		expect(rhythmicityIndex(lags, r)).toEqual({ ri: 0.2, lag: 10, index: 10 });
		expect(thirdPeak(r)).toEqual({ ri: 0.2, index: 10 });
	});
});
