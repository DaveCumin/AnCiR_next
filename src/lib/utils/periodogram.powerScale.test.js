// The Lomb-Scargle power's scale (normalisation by 2 x the sample variance, Scargle 1982 /
// Horne and Baliunas 1986). A pure cosine sampled evenly over whole cycles has, at its own
// period, sum(y cos)^2 / sum(cos^2) = A^2 N / 2 and sample variance A^2 N / (2 (N - 1)), so its
// power is exactly (N - 1) / 2 whatever the amplitude. periodogram.test.js only checked
// where the peak is, so dividing by the variance instead of twice it (a doubled power axis,
// and every significance threshold off by a factor of two) passed there (mutation spot-check,
// test review 2026-12-18).
import { describe, it, expect } from 'vitest';
import { runPeriodogramCalculation } from './periodogram.js';

function powerAt(period, { amplitude, n, step = 1, mesor = 5 }) {
	const t = Array.from({ length: n }, (_, i) => i * step);
	const y = t.map((h) => mesor + amplitude * Math.cos((2 * Math.PI * h) / 24));
	const r = runPeriodogramCalculation({
		method: 'Lomb-Scargle',
		xData: t,
		yData: y,
		periodMin: 20,
		periodMax: 28,
		periodSteps: 1
	});
	const i = r.x.findIndex((p) => Math.abs(p - period) < 1e-9);
	expect(i, `period ${period} on the grid`).toBeGreaterThanOrEqual(0);
	return r.y[i];
}

describe('Lomb-Scargle power scale', () => {
	it('a pure cosine over whole cycles has power (N - 1) / 2 at its period', () => {
		expect(powerAt(24, { amplitude: 3, n: 96 })).toBeCloseTo(95 / 2, 6);
		expect(powerAt(24, { amplitude: 3, n: 240, step: 0.5 })).toBeCloseTo(239 / 2, 6);
	});

	it('the power does not depend on the amplitude or the mesor', () => {
		const a = powerAt(24, { amplitude: 0.01, n: 96, mesor: 0 });
		const b = powerAt(24, { amplitude: 400, n: 96, mesor: 1000 });
		expect(a).toBeCloseTo(b, 6);
	});
});
