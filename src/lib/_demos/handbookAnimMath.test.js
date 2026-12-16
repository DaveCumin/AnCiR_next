// The numerical methods behind the handbook animations (handbook/src/lib/animMath.js),
// checked against the numbers the book quotes beside the figures the animations
// illustrate (Chronobiological Data Analysis, ch03 fig:two-components and
// fig:nyquist-phase, ch04 fig:ch04-gain, ch06 sec:ch06-smoothing). Run from the root
// suite because the handbook package has no test runner of its own.
import { describe, it, expect } from 'vitest';
import {
	aliasCurve,
	binMeans,
	centredMovingAverage,
	cosinor,
	exponentialTrend,
	findPeaks,
	lombScargleR2,
	maGain,
	poisson,
	polynomialTrend,
	sd,
	trailingMovingAverage
} from '../../../handbook/src/lib/animMath.js';
import { seededRNG } from '../../../handbook/src/lib/animUtils.js';

const range = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const cos24 = (t, phase = 0) => Math.cos((2 * Math.PI * (t - phase)) / 24);

describe('moving-average gain (book eq:ma-gain)', () => {
	it('gives the fractions the book quotes for a 24 h rhythm', () => {
		expect(maGain(1, 24)).toBeCloseTo(0.997, 3);
		expect(maGain(3, 24)).toBeCloseTo(0.974, 3);
		expect(maGain(6, 24)).toBeCloseTo(0.9, 2);
		expect(maGain(12, 24)).toBeCloseTo(0.6366, 4);
		expect(maGain(24, 24)).toBeCloseTo(0, 10);
		expect(maGain(0, 24)).toBe(1);
	});

	it('matches what a centred moving average does to a sampled cosine', () => {
		const t = range(72 * 6, (i) => i / 6); // 3 days every 10 min, as in fig:ch04-gain
		const y = t.map((x) => 50 + 10 * cos24(x, 14));
		for (const w of [3, 6, 12]) {
			const sm = centredMovingAverage(y, w * 6);
			expect(cosinor(t, sm, 24).amplitude / 10).toBeCloseTo(maGain(w, 24), 3);
		}
		// A window one period wide removes the rhythm completely.
		const flat = centredMovingAverage(y, 24 * 6).filter(Number.isFinite);
		expect(Math.max(...flat) - Math.min(...flat)).toBeLessThan(1e-9);
	});

	it('leaves the phase alone when centred and delays it by half the window when trailing', () => {
		const t = range(72 * 6, (i) => i / 6);
		const y = t.map((x) => cos24(x, 8));
		const n = 3 * 6;
		expect(cosinor(t, centredMovingAverage(y, n), 24).acrophase).toBeCloseTo(8, 6);
		// (n − 1)/2 samples of 10 min: 1.42 h, half of the 3 h window to within one sample.
		expect(cosinor(t, trailingMovingAverage(y, n), 24).acrophase).toBeCloseTo(
			8 + (n - 1) / 2 / 6,
			6
		);
	});

	it('puts NaN where the window runs off the record', () => {
		const sm = centredMovingAverage([1, 2, 3, 4, 5], 3);
		expect(sm.slice(1, 4)).toEqual([2, 3, 4]);
		expect(Number.isNaN(sm[0]) && Number.isNaN(sm[4])).toBe(true);
		const tr = trailingMovingAverage([1, 2, 3, 4, 5], 2);
		expect(tr.slice(1)).toEqual([1.5, 2.5, 3.5, 4.5]);
		expect(Number.isNaN(tr[0])).toBe(true);
	});
});

describe('cosinor', () => {
	it('recovers MESOR, amplitude and acrophase in hours', () => {
		const t = range(96, (i) => i);
		const fit = cosinor(
			t,
			t.map((x) => 5 + 3 * cos24(x, 8)),
			24
		);
		expect(fit.mesor).toBeCloseTo(5, 10);
		expect(fit.amplitude).toBeCloseTo(3, 10);
		expect(fit.acrophase).toBeCloseTo(8, 10);
		expect(fit.r2).toBeCloseTo(1, 10);
	});
});

describe('Lomb-Scargle resolution (book fig:two-components)', () => {
	// Two equal cosines, 24.0 and 24.8 h, sampled hourly (noise-free here).
	const periods = range(701, (i) => 21 + i * 0.01);
	const peaksAt = (days) => {
		const t = range(days * 24, (i) => i);
		const y = t.map((x) => Math.cos((2 * Math.PI * x) / 24) + Math.cos((2 * Math.PI * x) / 24.8));
		const p = lombScargleR2(t, y, periods);
		return findPeaks(p, 0.5).map((i) => periods[i]);
	};

	it('shows one broad peak between the two after 10 days', () => {
		const pk = peaksAt(10);
		expect(pk).toHaveLength(1);
		expect(pk[0]).toBeGreaterThan(24.0);
		expect(pk[0]).toBeLessThan(24.8);
	});

	it('separates them after 60 days (well past τ²/Δτ = 720 h)', () => {
		const pk = peaksAt(60);
		expect(pk).toHaveLength(2);
		expect(pk[0]).toBeCloseTo(24.0, 0);
		expect(pk[1]).toBeCloseTo(24.8, 0);
	});

	it('reports the share of variance, at most 1', () => {
		const t = range(240, (i) => i);
		const p = lombScargleR2(
			t,
			t.map((x) => cos24(x)),
			[24, 12]
		);
		expect(p[0]).toBeCloseTo(1, 6);
		expect(p[1]).toBeCloseTo(0, 6);
	});
});

describe('aliasing with a start phase (book fig:nyquist-phase)', () => {
	const samples = (Ts, t0) => range(Math.floor((96 - t0) / Ts) + 1, (n) => t0 + n * Ts);

	it('is faithful below the Nyquist interval', () => {
		expect(aliasCurve(8, 0, 24)).toBeNull();
	});

	it('passes through every sample past the limit, whatever the start', () => {
		for (const Ts of [12, 14, 18, 20, 24, 27]) {
			for (const t0 of [0, 3, 6, 9.5]) {
				const a = aliasCurve(Ts, t0, 24);
				for (const t of samples(Ts, t0)) expect(a.at(t)).toBeCloseTo(cos24(t), 9);
			}
		}
	});

	it('at 12 h keeps the full amplitude from a peak and none from a zero crossing', () => {
		expect(aliasCurve(12, 0, 24).amplitude).toBeCloseTo(1, 12);
		expect(aliasCurve(12, 6, 24).amplitude).toBeCloseTo(0, 12);
		expect(aliasCurve(12, 3, 24).amplitude).toBeCloseTo(Math.SQRT1_2, 12);
	});

	it('gives a flat line when Ts is a whole period', () => {
		const a = aliasCurve(24, 5, 24);
		expect(a.amplitude).toBe(0);
		expect(a.frequency).toBeCloseTo(0, 12);
	});

	it('gives the book’s alias period for Ts = 18 h', () => {
		// f = 1/24 − 1/18 → |f| = 1/72: a 72 h apparent rhythm.
		expect(1 / aliasCurve(18, 0, 24).frequency).toBeCloseTo(72, 9);
	});
});

describe('trend fits (detrending)', () => {
	const t = range(168, (i) => i);

	it('fits a polynomial exactly when the data are one', () => {
		const y = t.map((x) => 0.2 + 0.004 * x - 0.00002 * x * x);
		const fit = polynomialTrend(t, y, 2);
		fit.forEach((v, i) => expect(v).toBeCloseTo(y[i], 9));
	});

	it('recovers an exponential decay with an offset', () => {
		const y = t.map((x) => 0.15 + 0.9 * Math.exp(-x / 40));
		const fit = exponentialTrend(t, y);
		fit.forEach((v, i) => expect(v).toBeCloseTo(y[i], 4));
	});
});

describe('binning and counts', () => {
	it('averages consecutive blocks', () => {
		expect(binMeans([1, 2, 3, 4, 5, 6], 2)).toEqual([1.5, 3.5, 5.5]);
		expect(binMeans([1, 2, 3, 4, 5], 2)).toEqual([1.5, 3.5, 5]);
	});

	it('draws Poisson counts with the right mean and variance', () => {
		const rng = seededRNG(3);
		const x = range(20000, () => poisson(rng, 12));
		const m = x.reduce((a, b) => a + b, 0) / x.length;
		expect(m).toBeCloseTo(12, 0);
		expect(sd(x) ** 2).toBeCloseTo(12, 0);
	});
});
