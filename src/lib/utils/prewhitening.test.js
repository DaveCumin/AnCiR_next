// @ts-nocheck
import { describe, it, expect } from 'vitest';
import {
	prewhiten,
	fitSinusoids,
	linearSinusoidFit,
	solveLinear,
	sinusoidModelAt,
	PREWHITEN_DEFAULTS
} from './prewhitening.js';

function mulberry32(seed) {
	return function () {
		seed |= 0;
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/**
 * Refinetti, Cornelissen and Halberg (2007) Figure 19 / Table II: "Yi = 100 + 10 cos(2 pi ti/24
 * - pi) + 2 cos(2 pi ti/24.8 - pi) + 5 R, where i = 1, ..., 336 (dt = 1 h) and R is uniformly
 * distributed with zero mean and range = 1".
 */
export function tableTwoSeries(seed) {
	const rng = mulberry32(seed);
	const t = [];
	const y = [];
	for (let i = 1; i <= 336; i++) {
		t.push(i);
		y.push(
			100 +
				10 * Math.cos((2 * Math.PI * i) / 24 - Math.PI) +
				2 * Math.cos((2 * Math.PI * i) / 24.8 - Math.PI) +
				5 * (rng() - 0.5)
		);
	}
	return { t, y };
}

function whiteNoise(seed, n = 336) {
	const rng = mulberry32(seed);
	const t = [];
	const y = [];
	for (let i = 0; i < n; i++) {
		t.push(i);
		const u = Math.max(rng(), 1e-12);
		y.push(Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng()));
	}
	return { t, y };
}

describe('linear algebra and the sinusoid fit', () => {
	it('solveLinear solves a small system and refuses a singular one', () => {
		expect(
			solveLinear(
				[
					[2, 1],
					[1, 3]
				],
				[3, 5]
			)
		).toEqual([expect.closeTo(0.8, 12), expect.closeTo(1.4, 12)]);
		expect(
			solveLinear(
				[
					[1, 2],
					[2, 4]
				],
				[1, 2]
			)
		).toBeNull();
	});

	it('linearSinusoidFit recovers c, a, b at a known frequency', () => {
		const t = Array.from({ length: 100 }, (_, i) => i * 0.5);
		const y = t.map(
			(v) => 3 + 2 * Math.cos((2 * Math.PI * v) / 12) - Math.sin((2 * Math.PI * v) / 12)
		);
		const [c, a, b] = linearSinusoidFit(t, y, 1 / 12);
		expect(c).toBeCloseTo(3, 10);
		expect(a).toBeCloseTo(2, 10);
		expect(b).toBeCloseTo(-1, 10);
	});

	it('fitSinusoids refines a frequency started off the true one', () => {
		const t = Array.from({ length: 240 }, (_, i) => i);
		const y = t.map((v) => 5 + 4 * Math.cos((2 * Math.PI * (v - 6)) / 23.3));
		const lin = linearSinusoidFit(t, y, 1 / 23.6);
		const { theta } = fitSinusoids(t, y, [...lin, 1 / 23.6]);
		expect(1 / theta[3]).toBeCloseTo(23.3, 6);
		expect(Math.hypot(theta[1], theta[2])).toBeCloseTo(4, 6);
		expect(sinusoidModelAt(theta, 6)).toBeCloseTo(9, 6);
	});
});

describe('prewhiten', () => {
	it('recovers 24.0 h and 24.8 h in nearly all of 50 Table II-like series', () => {
		let both = 0;
		let exactlyTwo = 0;
		const p2 = [];
		for (let s = 1; s <= 50; s++) {
			const { t, y } = tableTwoSeries(s);
			const r = prewhiten(t, y, { periodMin: 20, periodMax: 28, periodStep: 0.01 });
			const periods = r.components.map((c) => c.period);
			const has24 = periods.some((p) => Math.abs(p - 24) < 0.1);
			const p248 = periods.find((p) => Math.abs(p - 24.8) < 0.4);
			if (has24 && p248 != null) {
				both++;
				p2.push(p248);
			}
			if (r.components.length === 2) exactlyTwo++;
		}
		// Measured 2026-12-14 (refit-all, the default): both in 50 of 50 and exactly two
		// components in 50 of 50 (the third peak's p was above 0.05 every time).
		expect(both).toBeGreaterThanOrEqual(48);
		expect(exactlyTwo).toBeGreaterThanOrEqual(45);
		const median = [...p2].sort((a, b) => a - b)[Math.floor(p2.length / 2)];
		expect(Math.abs(median - 24.8)).toBeLessThan(0.05);
	}, 60_000); // 50 fits: past the 5 s default on a loaded machine (gate 2026-12-19)

	it('reports amplitudes and peak times of the two components', () => {
		const { t, y } = tableTwoSeries(7);
		const r = prewhiten(t, y, { periodMin: 20, periodMax: 28, periodStep: 0.01 });
		const [c1, c2] = r.components;
		expect(c1.period).toBeCloseTo(24, 1);
		expect(c1.amplitude).toBeGreaterThan(9);
		expect(c1.amplitude).toBeLessThan(11);
		// 10 cos(2 pi t / 24 - pi) peaks at t = 12 (read at t = 0, so a period error of a few
		// hundredths of an hour moves it by a fraction of an hour).
		expect(Math.abs(c1.acrophase - 12)).toBeLessThan(1);
		expect(c2.amplitude).toBeGreaterThan(1.4);
		expect(c2.amplitude).toBeLessThan(2.6);
		expect(r.mesor).toBeCloseTo(100, 0);
		expect(c1.fap).toBeLessThan(1e-10);
		expect(c2.fap).toBeLessThan(0.05);
	});

	it('stops on white noise in most series', () => {
		let none = 0;
		for (let s = 1; s <= 50; s++) {
			const { t, y } = whiteNoise(1000 + s);
			const r = prewhiten(t, y, PREWHITEN_DEFAULTS);
			if (r.components.length === 0) {
				none++;
				expect(r.stopReason).toBe('alpha');
				expect(r.steps[0].fap).toBeGreaterThanOrEqual(0.05);
			}
		}
		expect(none).toBeGreaterThanOrEqual(45);
	});

	it('is deterministic', () => {
		const { t, y } = tableTwoSeries(3);
		const a = prewhiten(t, y, { refitAll: true });
		const b = prewhiten(t, y, { refitAll: true });
		expect(a.theta).toEqual(b.theta);
		expect(a.steps).toEqual(b.steps);
	});

	it('without refit-all keeps each component as first fitted', () => {
		const { t, y } = tableTwoSeries(5);
		const joint = prewhiten(t, y, { refitAll: true, periodStep: 0.01 });
		const seq = prewhiten(t, y, { refitAll: false, periodStep: 0.01 });
		expect(seq.components.length).toBeGreaterThanOrEqual(1);
		// Measured 2026-12-14: sequential prewhitening (no refit) found 24.0 and 24.8 h in 0 of
		// these 50 series: it reports about 25.4 h and then a spurious 23.3 h, the classic failure
		// for two components closer than 1 / record length. Refit-all is the default for this.
		expect(seq.components[1].period).toBeGreaterThan(25.1);
		// The first sequential component is the single-sinusoid fit to the data, pulled toward
		// the unresolved 24.8 h; the joint refit sits closer to 24.0 h.
		expect(Math.abs(joint.components[0].period - 24)).toBeLessThanOrEqual(
			Math.abs(seq.components[0].period - 24) + 1e-9
		);
	});

	it('respects maxComponents, skips missing values and handles flat data', () => {
		const { t, y } = tableTwoSeries(9);
		expect(prewhiten(t, y, { maxComponents: 1 }).components).toHaveLength(1);
		expect(prewhiten(t, y, { maxComponents: 1 }).stopReason).toBe('max');
		const yn = [...y];
		yn[10] = null;
		yn[20] = '';
		expect(prewhiten(t, yn).nObs).toBe(334);
		const flat = prewhiten(
			t,
			t.map(() => 3)
		);
		expect(flat.components).toHaveLength(0);
		expect(flat.stopReason).toBe('noPeak');
		expect(prewhiten([1, 2, 3], [1, 2, 1]).stopReason).toBe('tooFewPoints');
	});
});
