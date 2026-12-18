// The same data fitted again in the same process must give the same answer, and the reported
// RSS must be the sum of squares of the reported residuals (with rmse and R² derived from it).
// Under V8 Maglev on Node 24.12 the 2nd and 3rd of 40 identical fits of this record reported
// rss 200,258 against residuals summing to 21,219 (R² 0.910 against 0.990): the optimiser's
// running RSS leaked out of a miscompiled fitWithInitialGuess. The fix recomputes the
// statistics from the final residuals (residualStats). Realistic data: the cosinor.scanGate
// record (one-minute samples with jitter, blank rows dropped, a 24 h rhythm plus a 12 h
// harmonic and noise), which exercises the scan gate, the periodogram starts and the global
// search; the repeats let the JIT tier the hot loops up mid-run, as a long session does.
import { describe, it, expect } from 'vitest';
import { fitCosineCurves, residualStats } from './cosinor.js';

function record(n) {
	let s = 7;
	const rnd = () => {
		s = (s * 1103515245 + 12345) % 2147483648;
		return s / 2147483648 - 0.5;
	};
	const t = [];
	const y = [];
	for (let i = 0; i < n; i++) {
		if (i % 211 === 17 || (i >= 4000 && i < 4090)) continue; // blank rows, dropped
		const h = (i + 0.2 * rnd()) / 60;
		t.push(h);
		y.push(
			50 +
				20 * Math.cos((2 * Math.PI * (h - 14)) / 24) +
				6 * Math.cos((2 * Math.PI * h) / 12) +
				5 * rnd()
		);
	}
	return { t, y };
}

// Plain (uncompensated) sum, computed here so the check does not share code with the fit.
function sumSquares(v) {
	let s = 0;
	for (const r of v) s += r * r;
	return s;
}

describe('free-period cosinor fitted repeatedly in one process', () => {
	it(
		'40 fits of the same record: identical results, rss = sum of squared residuals',
		{
			timeout: 300_000
		},
		() => {
			const { t, y } = record(10_200);
			let ss = 0;
			const ym = y.reduce((a, v) => a + v, 0) / y.length;
			for (const v of y) ss += (v - ym) ** 2;
			let first = null;
			const problems = [];
			for (let k = 0; k < 40; k++) {
				const r = fitCosineCurves(t, y, 2, { minPeriod: 4, maxPeriod: 36 });
				const resid = sumSquares(r.residuals);
				if (Math.abs(r.rss - resid) > 1e-9 * resid) {
					problems.push(`fit ${k}: rss ${r.rss} but residual SS ${resid}`);
				}
				if (Math.abs(r.rmse - Math.sqrt(resid / t.length)) > 1e-9 * r.rmse) {
					problems.push(`fit ${k}: rmse ${r.rmse} disagrees with the residuals`);
				}
				if (Math.abs(r.rSquared - (1 - resid / ss)) > 1e-9) {
					problems.push(`fit ${k}: R² ${r.rSquared} disagrees with the residuals`);
				}
				const sig = {
					parameters: r.parameters,
					rss: r.rss,
					rmse: r.rmse,
					rSquared: r.rSquared,
					diagnostics: r.diagnostics
				};
				if (first === null) first = sig;
				else if (JSON.stringify(sig) !== JSON.stringify(first)) {
					problems.push(`fit ${k} differs from fit 0`);
				}
			}
			expect(problems).toEqual([]);
			// The answer itself: the 24 h and 12 h components, and a high R².
			const periods = first.parameters.cosines
				.map((c) => (2 * Math.PI) / c.frequency)
				.sort((a, b) => b - a);
			expect(Math.abs(periods[0] - 24)).toBeLessThan(0.05);
			expect(Math.abs(periods[1] - 12)).toBeLessThan(0.05);
			expect(first.rSquared).toBeGreaterThan(0.98);
		}
	);
});

describe('residualStats', () => {
	it('derives rss, rmse and R² from the residuals', () => {
		const x = [1, 2, 3, 4];
		const residuals = [0.5, -0.5, 0.5, -0.5];
		const { rss, rmse, rSquared } = residualStats(x, residuals);
		expect(rss).toBe(1);
		expect(rmse).toBe(0.5);
		// SStot = 5 for 1..4
		expect(rSquared).toBeCloseTo(1 - 1 / 5, 15);
	});

	it('R² is 0 when the data are constant', () => {
		expect(residualStats([3, 3, 3], [0, 0, 0]).rSquared).toBe(0);
	});
});
