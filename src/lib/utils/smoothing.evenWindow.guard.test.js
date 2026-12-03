// A moving window of w samples averages exactly w samples, for every w, every type and every
// caller (Smooth Data's moving average and Remove Trend's sliding standardisation share
// movingWindowSides). Study 45 (2026-12-03): window 60 averaged 61 samples, because an even
// window took floor(w / 2) each side; the summer minimum fell on day 213 instead of 208.
// Convention: R's stats::filter(sides = 2) and zoo::rollapply(align = "center"), whose even
// windows have one more sample after the centre than before.
import { describe, it, expect } from 'vitest';
import { movingAverage, movingWindowSides } from './smoothing.js';

const ramp = (n) => Array.from({ length: n }, (_, i) => i * i);

/** R's stats::filter(y, rep(1 / w, w), sides = 2) in the interior (NA where it runs off). */
function rFilter(y, w) {
	const o = Math.floor(w / 2); // R: offset o = w %/% 2, y[i + o - j] for j = 0..w-1
	return y.map((_, i) => {
		const lo = i + o - (w - 1);
		const hi = i + o;
		if (lo < 0 || hi >= y.length) return NaN;
		let s = 0;
		for (let k = lo; k <= hi; k++) s += y[k];
		return s / w;
	});
}

describe('moving window holds exactly w samples', () => {
	for (let w = 1; w <= 61; w++) {
		it(`w = ${w}`, () => {
			const { before, after } = movingWindowSides(w);
			expect(before + after + 1).toBe(w);
			const y = ramp(150);
			const ma = movingAverage(y, w, 'simple');
			const r = rFilter(y, w);
			for (let i = 0; i < y.length; i++)
				if (Number.isFinite(r[i])) expect(ma[i]).toBeCloseTo(r[i], 9);
		});
	}

	it('every type averages the same samples (a spike enters at the same place)', () => {
		for (const type of ['simple', 'weighted', 'exponential']) {
			for (const w of [4, 5, 60]) {
				const y = new Array(200).fill(0);
				y[100] = 1;
				const ma = movingAverage(y, w, type);
				const touched = ma.map((v, i) => (v !== 0 ? i : -1)).filter((i) => i >= 0);
				const { before, after } = movingWindowSides(w);
				// Output i sees y[100] when i - before <= 100 <= i + after.
				expect(touched[0], `${type} ${w}`).toBe(100 - after);
				expect(touched[touched.length - 1], `${type} ${w}`).toBe(100 + before);
				expect(touched.length).toBe(w);
			}
		}
	});

	it('ends average the samples there', () => {
		const y = [1, 2, 3, 4, 5, 6];
		// w = 4: before 1, after 2. i = 0 -> y[0..2]; i = 5 -> y[4..5].
		const ma = movingAverage(y, 4);
		expect(ma[0]).toBe(2);
		expect(ma[5]).toBe(5.5);
		expect(ma[2]).toBe(3.5);
	});
});
