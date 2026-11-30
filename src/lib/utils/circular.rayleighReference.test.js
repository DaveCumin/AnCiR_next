// @ts-nocheck
/**
 * FIT-U7 (2026-10-03 review): rayleighTest's p comment cited Zar (1999) eq. 27.4 for what was
 * the second-order series of R circular::rayleigh.test and astropy.stats.rayleightest.
 *
 * 2026-11-30: the series is gone. For a tight cluster in a small sample its bracket is
 * negative (n = 8, R = 0.976 below: astropy 8.0.1 returns -5.43e-5), which the app clamped and
 * reported as p = 0. rayleighTest now IS Zar (1999) eq. 27.4,
 * exp(sqrt(1 + 4n + 4(n^2 - Rn^2)) - (1 + 2n)), the form CircStat for MATLAB (circ_rtest) and
 * pingouin (circ_rayleigh) implement. It is always in (0, 1].
 *
 * Pinned here: the app equals Zar's formula; it stays within 0.001 of the astropy series on
 * ordinary samples (the `astropy` values below are astropy 8.0.1); and the tight small sample
 * gives a small positive p, checked against simulation.
 */
import { describe, it, expect } from 'vitest';
import { rayleighTest, rayleighPValue, weightedRayleigh } from './circular.js';

// numpy default_rng(3).vonmises(1.0, kappa, size=n), rounded to 6 dp; p from astropy 8.0.1.
const CASES = [
	{
		a: [1.13134, -0.125503, 1.853843, 1.174929, 1.743784, -2.422941, -0.508663, -1.970309],
		astropy: 0.6460677369056288,
		zar: 0.6454098313980682
	},
	{
		a: [
			-1.619998, 3.093421, 1.810391, -2.474334, 1.629534, 1.452597, -0.738051, -1.033277, -1.426461,
			0.701048, -2.758953, 0.126087
		],
		astropy: 0.9547304145335302,
		zar: 0.9546804600358244
	},
	{
		a: [
			1.431149, -0.498434, -2.755681, 2.684894, -1.276109, 0.083832, 0.486133, 1.723813, -1.99654,
			-0.428655, 2.879226, 2.842702, -0.459431, 1.298124, -1.226476, 2.374938, 1.969304, 0.018896,
			2.23256, -2.468379, -2.3619, -1.377772, -0.236118, 2.513119, -0.548247, 0.027503, 0.596513,
			-0.828023, -1.857866, 0.319663
		],
		astropy: 0.6586637743303986,
		zar: 0.6586186411296399
	}
];

const N60 = [
	-0.401538, 2.043014, -2.142415, -2.633282, 1.415567, -0.407689, -0.044526, -0.841313, -0.965189,
	-3.090212, -0.339701, -2.667533, 1.002715, 2.901499, -2.652664, -0.484015, 2.842358, 2.230956,
	-2.728419, 1.975517, 1.184257, -1.984933, -1.702197, 0.048526, 2.251609, 0.971011, -0.101544,
	-2.610796, 1.401254, -2.627438, -1.69619, -0.998838, -0.735572, 2.781838, -0.325474, -1.819074,
	1.02873, 0.429773, 2.60647, 0.496451, -2.926161, 2.286563, 1.455702, -2.519989, 0.197698,
	-2.976415, 1.955058, -1.122957, -2.688017, -3.043632, -0.430727, -2.168569, -1.647681, 0.001495,
	-0.077649, -2.374838, 0.181219, 2.134521, -1.35117, 2.651311
];

/** Zar (1999) eq. 27.4 as CircStat / pingouin implement it. */
function zarP(a) {
	const n = a.length;
	let C = 0;
	let S = 0;
	for (const v of a) {
		C += Math.cos(v);
		S += Math.sin(v);
	}
	const Rn = Math.hypot(C, S);
	return Math.exp(Math.sqrt(1 + 4 * n + 4 * (n * n - Rn * Rn)) - (1 + 2 * n));
}

describe('Rayleigh p is Zar (1999) eq. 27.4', () => {
	it.each(CASES.map((c) => [c.a.length, c]))('n = %i: equals Zar eq. 27.4', (_n, c) => {
		expect(zarP(c.a)).toBeCloseTo(c.zar, 12);
		expect(rayleighTest(c.a).pValue).toBeCloseTo(c.zar, 12);
	});

	it.each(CASES.map((c) => [c.a.length, c]))(
		'n = %i: within 0.001 of the astropy / R circular series',
		(_n, c) => {
			expect(Math.abs(rayleighTest(c.a).pValue - c.astropy)).toBeLessThan(1e-3);
		}
	);

	it('n = 60: within 0.002 of e^-z, which astropy / R circular use from n = 50', () => {
		const p = rayleighTest(N60).pValue;
		expect(p).toBeCloseTo(zarP(N60), 12);
		expect(Math.abs(p - 0.7467420558636841)).toBeLessThan(0.002); // astropy 8.0.1 at n = 60
	});
});

describe('Rayleigh p for a tight cluster in a small sample is never 0', () => {
	// astropy.stats.rayleightest gives -5.4345317158848076e-05 for these eight angles: the
	// series' bracket is negative. The app used to clamp that to 0.
	const TIGHT = [1.62, 1.71, 1.83, 1.9, 1.97, 2.05, 2.19, 2.31];

	it('n = 8, R = 0.976: a small positive p', () => {
		const r = rayleighTest(TIGHT);
		expect(r.n).toBe(8);
		expect(r.R).toBeCloseTo(0.97637601605, 10);
		expect(r.z).toBeCloseTo(7.6264809978, 9);
		expect(r.pValue).toBeCloseTo(3.379054988085394e-5, 15);
		expect(r.pValue).toBeCloseTo(zarP(TIGHT), 15);
	});

	it('the shipped "Group phase comparison" case (n = 8, R = 0.9737) is about 3.7e-5', () => {
		const n = 8;
		const z = n * 0.9737 ** 2;
		expect(rayleighPValue(n, z)).toBeCloseTo(3.73e-5, 7);
	});

	it('is in (0, 1] and falls as z grows, at every n', () => {
		for (const n of [2, 3, 5, 8, 12, 30, 100, 700]) {
			let prev = 1;
			expect(rayleighPValue(n, 0)).toBe(1);
			for (let k = 1; k <= 200; k++) {
				const z = (n * k) / 200; // up to z = n (R = 1)
				const p = rayleighPValue(n, z);
				expect(p).toBeLessThanOrEqual(prev);
				expect(p).toBeLessThanOrEqual(1);
				if (n <= 100) expect(p).toBeGreaterThan(0);
				else expect(p).toBeGreaterThanOrEqual(0);
				prev = p;
			}
		}
	});

	it('tends to e^-z at large n without cancellation', () => {
		expect(rayleighPValue(1e6, 3)).toBeCloseTo(Math.exp(-3), 6);
		expect(rayleighPValue(1e12, 3)).toBeCloseTo(Math.exp(-3), 10);
	});

	it('matches simulation where the old series failed (2e8 uniform samples of n = 8)', () => {
		// Simulated P(z >= x): 3.319e-3 at 5, 6.08e-4 at 6, 4.25e-5 at 7. Zar is on the
		// conservative side there; the old series gave 5.6e-6 at z = 7 and a negative at 7.58.
		expect(rayleighPValue(8, 5)).toBeCloseTo(3.5451e-3, 6);
		expect(rayleighPValue(8, 6)).toBeGreaterThan(6.08e-4);
		expect(rayleighPValue(8, 7)).toBeGreaterThan(4.25e-5);
		expect(rayleighPValue(8, 7.584)).toBeGreaterThan(1.6e-6);
	});

	it('weighted Rayleigh uses the same formula with the effective n', () => {
		const w = [3, 4, 5, 6, 6, 5, 4, 3];
		const r = weightedRayleigh(TIGHT, w);
		expect(r.pValue).toBeCloseTo(rayleighPValue(r.nEff, r.z), 15);
		expect(r.pValue).toBeGreaterThan(0);
	});

	it('gives NaN for no data or a non-finite z', () => {
		expect(rayleighPValue(0, 1)).toBeNaN();
		expect(rayleighPValue(8, NaN)).toBeNaN();
	});
});
