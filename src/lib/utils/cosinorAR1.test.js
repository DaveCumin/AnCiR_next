// @ts-nocheck
// Cosinor with AR(1) errors by exact maximum likelihood (utils/cosinorAR1.js, TODO A19).
//
// The reference values below are statsmodels 0.14 SARIMAX(order=(1, 0, 0), exog = [1, cos,
// sin], cov_type='approx') on the same series, polished to its optimiser's limit (the
// procedure in tools/test_cosinor_ar1_reference.py); R arima agrees with it. Its maximised
// log-likelihood is the same function as ours, so it agrees to ~1e-15; phi, which SARIMAX
// stops about 1e-8 short of, to ~1e-8; SEs to its numerical Hessian's accuracy.
import { describe, it, expect } from 'vitest';
import { fitCosinorAR1, ar1Sampling, chiSquareEvenSf } from './cosinorAR1.js';
import { fitCosinorFixed } from './cosinor.js';

function mulberry32(a) {
	return function () {
		a |= 0;
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** Hourly 24 h rhythm (MESOR 50, amplitude 10, peak at 6 h) plus stationary AR(1) noise. */
function ar1Series({ n = 240, phi = 0.6, sd = 5, seed = 1 } = {}) {
	const rng = mulberry32(seed);
	const nrm = () => {
		const u = Math.max(rng(), 1e-12);
		const v = rng();
		return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
	};
	let e = (nrm() * sd) / Math.sqrt(1 - phi * phi);
	const t = [];
	const y = [];
	for (let i = 0; i < n; i++) {
		if (i > 0) e = phi * e + sd * nrm();
		t.push(i);
		y.push(50 + 10 * Math.cos((2 * Math.PI * (i - 6)) / 24) + e);
	}
	return { t, y };
}

describe('fitCosinorAR1 against statsmodels SARIMAX', () => {
	it('phi 0.6: the same maximum, phi, coefficients and standard errors', () => {
		const { t, y } = ar1Series();
		const r = fitCosinorAR1(t, y);
		expect(r.refusal).toBeUndefined();
		expect(r.ar1.logLik).toBeCloseTo(-724.2702178842213, 9);
		expect(r.ar1.aic).toBeCloseTo(1458.5404357684426, 8);
		expect(r.ar1.phi).toBeCloseTo(0.49961485264815697, 7);
		expect(r.ar1.sigma2).toBeCloseTo(24.44709879058471, 5);
		expect(r.M).toBeCloseTo(51.31723505823024, 6);
		expect(r.harmonics[0].beta).toBeCloseTo(-0.6077031373027013, 6);
		expect(r.ar1.SE_phi).toBeCloseTo(0.055832151170839096, 6);
		expect(r.SE_M).toBeCloseTo(0.6352311673722156, 5);
		expect(r.ar1.sampling).toBe('regular');
	});

	it('phi -0.5: negative autocorrelation is searched and found', () => {
		const { t, y } = ar1Series({ phi: -0.5, seed: 3 });
		const r = fitCosinorAR1(t, y);
		expect(r.ar1.logLik).toBeCloseTo(-716.6047041441317, 9);
		expect(r.ar1.phi).toBeCloseTo(-0.576703897162675, 7);
		expect(r.ar1.SE_phi).toBeCloseTo(0.052579413325747344, 6);
		expect(r.SE_M).toBeCloseTo(0.19631240623806567, 5);
	});
});

describe('fitCosinorAR1 inference', () => {
	it('widens the limits the ordinary cosinor gives on autocorrelated data', () => {
		const { t, y } = ar1Series({ phi: 0.8, seed: 5 });
		const ar = fitCosinorAR1(t, y);
		const ols = fitCosinorFixed(t, y);
		expect(ar.harmonics[0].SE_A).toBeGreaterThan(1.5 * ols.harmonics[0].SE_A);
		expect(ar.SE_M).toBeGreaterThan(2 * ols.SE_M);
		expect(ar.pF).toBeGreaterThan(ols.pF);
		// The amplitude CI holds the estimate, with z (not t) limits.
		const h = ar.harmonics[0];
		expect(h.CI_A[1] - h.amplitude).toBeCloseTo(1.959963984540054 * h.SE_A, 12);
	});

	it('reports the likelihood-ratio test of zero amplitude as the rhythm p', () => {
		const { t, y } = ar1Series();
		const r = fitCosinorAR1(t, y);
		expect(r.ar1.LR).toBeCloseTo(2 * (r.ar1.logLik - r.ar1.logLik0), 12);
		expect(r.pF).toBeCloseTo(Math.exp(-r.ar1.LR / 2), 15);
		expect(r.ar1.LRdf).toBe(2);
		expect(Number.isNaN(r.F_stat)).toBe(true);
	});

	it('chiSquareEvenSf is the exact chi-square upper tail for even df', () => {
		expect(chiSquareEvenSf(0, 4)).toBe(1);
		expect(chiSquareEvenSf(5.991464547107979, 2)).toBeCloseTo(0.05, 14);
		// scipy.stats.chi2.sf(9.487729036781154, 4) = 0.05
		expect(chiSquareEvenSf(9.487729036781154, 4)).toBeCloseTo(0.05, 14);
	});
});

describe('ar1Sampling', () => {
	it('tells a regular grid, a grid with gaps and uneven spacing apart', () => {
		expect(ar1Sampling([0, 1, 2, 3]).sampling).toBe('regular');
		const gaps = ar1Sampling([0, 1, 2, 5, 6]);
		expect(gaps.sampling).toBe('gaps');
		expect(gaps.k.slice(1)).toEqual([1, 1, 3, 1]);
		// Hours from a time column carry rounding: still whole steps.
		expect(ar1Sampling([0, 1 / 60, 2 / 60, 4 / 60 + 1e-15]).sampling).toBe('gaps');
		const uneven = ar1Sampling([0, 0.5, 1.7, 2.1]);
		expect(uneven.sampling).toBe('uneven');
		expect(uneven.step).toBeCloseTo(0.4, 12);
	});

	it('sorts by x, stably', () => {
		expect(ar1Sampling([3, 1, 2, 0]).order).toEqual([3, 1, 2, 0]);
	});
});

describe('fitCosinorAR1 data handling', () => {
	it('drops missing values, which the AR(1) then bridges as a gap', () => {
		const { t, y } = ar1Series({ seed: 7 });
		const holed = y.map((v, i) => (i % 9 === 4 || (i >= 50 && i < 70) ? null : v));
		const r = fitCosinorAR1(t, holed);
		expect(r.n).toBe(holed.filter((v) => v != null).length);
		expect(r.ar1.sampling).toBe('gaps');
		expect(r.fitted).toHaveLength(r.n);
	});

	it('gives the same fit whatever the row order', () => {
		const { t, y } = ar1Series({ seed: 8, n: 120 });
		const idx = t.map((_, i) => i).reverse();
		const a = fitCosinorAR1(t, y);
		const b = fitCosinorAR1(
			idx.map((i) => t[i]),
			idx.map((i) => y[i])
		);
		expect(b.ar1.phi).toBeCloseTo(a.ar1.phi, 12);
		expect(b.M).toBeCloseTo(a.M, 10);
	});

	it('fits an uneven x as a continuous-time AR(1), phi per smallest step in [0, 1)', () => {
		const { t, y } = ar1Series({ seed: 9, n: 150 });
		const rng = mulberry32(99);
		const tj = t.map((v) => v + 0.6 * rng());
		const r = fitCosinorAR1(tj, y);
		expect(r.ar1.sampling).toBe('uneven');
		expect(r.ar1.phi).toBeGreaterThanOrEqual(0);
		expect(r.ar1.phi).toBeLessThan(1);
	});

	it('refuses repeated x values, too few points and a trend, in plain words', () => {
		const { t, y } = ar1Series({ n: 60 });
		const dup = [...t];
		dup[5] = dup[4];
		expect(fitCosinorAR1(dup, y).refusal).toMatch(/share the same x value/);
		expect(fitCosinorAR1(t.slice(0, 5), y.slice(0, 5)).refusal).toMatch(/needs at least 6/);
		const trend = y.map((v, i) => v + 5 * i);
		expect(fitCosinorAR1(t, trend).refusal).toMatch(/random walk/);
	});

	it('handles several harmonics', () => {
		const { t, y } = ar1Series({ seed: 10 });
		const y2 = y.map((v, i) => v + 4 * Math.cos((2 * Math.PI * (i - 2)) / 12));
		const r = fitCosinorAR1(t, y2, 24, 2);
		expect(r.harmonics).toHaveLength(2);
		expect(r.harmonics[1].amplitude).toBeCloseTo(4, 0);
		expect(r.ar1.LRdf).toBe(4);
		expect(r.ar1.aic).toBeCloseTo(-2 * r.ar1.logLik + 2 * 7, 10);
	});
});
