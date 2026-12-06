import { describe, it, expect } from 'vitest';
import { computeFFT } from './fft.js';
import {
	fisherGPValue,
	fisherGThreshold,
	fftSignificance,
	fourierAmplitudes
} from './fftSignificance.js';

/**
 * Reference values.
 *
 * MPMATH: the exact sum at 60 significant digits (mpmath 1.4.1), g given as the same double:
 *   def p_exact(g, m):
 *       g = mp.mpf(g); s = mp.mpf(0); j = 1
 *       while j <= m and 1 - j*g > 0:
 *           s += (-1)**(j-1) * mp.binomial(m, j) * (1 - j*g)**(m-1); j += 1
 *       return s
 *   thresholds: 200 bisection steps of p_exact(g, m) - alpha on (1/m, 1).
 * GENECYCLE: R 4.x, GeneCycle 1.1.6 (installed into a scratch library), fisher.g.test(x) on the
 *   series below, with g = max(s) / sum(s), s = periodogram.spec(x) minus its last ordinate for
 *   even N:
 *   pm <- function(n, seed = 12345) { x <- seed; u <- numeric(n); for (i in 1:n) {
 *     x <- (16807 * x) %% 2147483647; u[i] <- x / 2147483647 - 0.5 }; u }
 *   A <- 0.3 * sin(2 * pi * (0:239) / 24) + pm(240); B <- pm(101, 777)
 *   C <- 0.12 * sin(2 * pi * (0:239) / 24) + pm(240, 99)
 */
const MPMATH_P = [
	[0.3, 10, 0.3917397100000001],
	[0.5, 10, 0.01953125],
	[0.15, 20, 0.7085751308904666],
	[0.1, 50, 0.26496658607869883],
	[0.06, 100, 0.20328178379145964],
	[0.05, 119, 0.25311994334105975],
	[0.03, 119, 0.9851190711367062],
	[0.01, 1000, 0.04275956997020098],
	[0.012, 1000, 0.005769061378607729],
	[0.002, 5000, 0.20204208293506734],
	[0.0025, 5000, 0.01822698474114787],
	[0.0015, 5000, 0.9391052491524168],
	// lambda = m (1 - g)^(m-1) = 12.4: alternating terms of ~1e4 cancel. GeneCycle's plain sum
	// gives 0.99999770069877347 here (5.8e-9 off); ours is within 1e-10 (the header's bound).
	[0.0012, 5000, 0.9999976948625342, 1e-10]
];

const MPMATH_THRESHOLD = [
	[0.05, 2, 0.975],
	[0.05, 10, 0.44495256031856834],
	[0.05, 50, 0.13134727213909125],
	[0.05, 119, 0.06364904550886474],
	[0.01, 119, 0.07643046421892902],
	[0.05, 1000, 0.009841528381084414],
	[0.05, 5000, 0.002295433737440893]
];

/** Park-Miller minimal standard generator, as the R reference code (exact in doubles). */
function pm(n, seed = 12345) {
	let x = seed;
	const u = [];
	for (let i = 0; i < n; i++) {
		x = (16807 * x) % 2147483647;
		u.push(x / 2147483647 - 0.5);
	}
	return u;
}
const hours = (n) => Array.from({ length: n }, (_, i) => i);
const sin24 = (n, a) => hours(n).map((t) => a * Math.sin((2 * Math.PI * t) / 24));
const add = (a, b) => a.map((v, i) => v + b[i]);

describe('fisherGPValue', () => {
	it.each(MPMATH_P)('g = %s, m = %s matches the 60-digit exact sum', (g, m, p, tol = 1e-12) => {
		const got = fisherGPValue(g, m);
		expect(Math.abs(got - p)).toBeLessThan(tol);
	});

	it('m = 2 has the closed form 2 (1 - g)', () => {
		for (const g of [0.55, 0.7, 0.9, 0.99])
			expect(fisherGPValue(g, 2)).toBeCloseTo(2 * (1 - g), 14);
	});

	it('is 1 at g = 1/m, 0 at g = 1 and NaN for invalid input', () => {
		expect(fisherGPValue(0.1, 10)).toBe(1);
		expect(fisherGPValue(1, 10)).toBe(0);
		expect(fisherGPValue(NaN, 10)).toBeNaN();
		expect(fisherGPValue(0.5, 1)).toBeNaN();
		expect(fisherGPValue(0.5, 2.5)).toBeNaN();
	});

	it('stays in [0, 1], decreases in g and is finite at large m (no cancellation blow-up)', () => {
		for (const m of [200, 5000, 20000, 100000]) {
			let prev = 1;
			for (let i = 1; i <= 400; i++) {
				const g = 1 / m + (i / 400) * (Math.min(1, 40 / m) - 1 / m);
				const p = fisherGPValue(g, m);
				expect(p).toBeGreaterThanOrEqual(0);
				expect(p).toBeLessThanOrEqual(1);
				// 1e-8: the switch from the exact sum to the approximation at lambda = 18 (header).
				expect(p).toBeLessThanOrEqual(prev + 1e-8);
				prev = p;
			}
		}
	});
});

describe('fisherGThreshold', () => {
	it.each(MPMATH_THRESHOLD)('alpha = %s, m = %s matches the exact root', (alpha, m, g) => {
		expect(Math.abs(fisherGThreshold(alpha, m) - g)).toBeLessThan(1e-12);
	});

	it('inverts the p-value', () => {
		for (const m of [3, 17, 119, 2000]) {
			for (const alpha of [0.001, 0.01, 0.05, 0.1]) {
				expect(fisherGPValue(fisherGThreshold(alpha, m), m)).toBeCloseTo(alpha, 12);
			}
		}
	});
});

describe('fftSignificance: white noise (Fisher g)', () => {
	it.each([
		['A', add(sin24(240, 0.3), pm(240)), 0.40268039025938657, 119, 10, 4.655283536558455e-25],
		['B', pm(101, 777), 0.0610178426821203, 50, 17, 0.9603733428214781],
		['C', add(sin24(240, 0.12), pm(240, 99)), 0.06864099060189811, 119, 10, 0.02681055145233137]
	])('series %s matches GeneCycle fisher.g.test', (_n, y, g, m, k, p) => {
		const spec = computeFFT(hours(y.length), y, null);
		const s = fftSignificance(spec);
		expect(s.ok).toBe(true);
		expect(s.m).toBe(m);
		expect(s.fisher.k).toBe(k);
		expect(s.fisher.g).toBeCloseTo(g, 13);
		expect(Math.abs(s.fisher.p - p)).toBeLessThan(1e-12 * Math.max(p, 1e-12) + 1e-14);
		expect(s.fisher.period).toBeCloseTo(y.length / k, 12);
	});

	it('uses the unpadded Fourier ordinates when the plotted spectrum is zero-padded', () => {
		const y = add(sin24(240, 0.12), pm(240, 99));
		const plain = fftSignificance(computeFFT(hours(240), y, null));
		const padded = computeFFT(hours(240), y, 0.0001);
		expect(padded.nTransform).toBeGreaterThan(240);
		const s = fftSignificance(padded);
		expect(s.fisher.g).toBeCloseTo(plain.fisher.g, 13);
		expect(s.fisher.p).toBeCloseTo(plain.fisher.p, 14);
		expect(s.fisher.threshold).toBeCloseTo(plain.fisher.threshold, 13);
		// The drawn line covers the padded grid.
		expect(s.line.length).toBe(padded.frequencies.length);
	});

	it('draws the threshold where an ordinate gives g = g_alpha', () => {
		const y = add(sin24(240, 0.12), pm(240, 99));
		const spec = computeFFT(hours(240), y, null);
		const s = fftSignificance(spec, { alpha: 0.05 });
		const amps = fourierAmplitudes(spec.grid.y);
		const sumSq = amps.reduce((a, v) => a + v * v, 0);
		expect(s.fisher.threshold ** 2 / sumSq).toBeCloseTo(fisherGThreshold(0.05, 119), 14);
		// p < 0.05 exactly when the largest ordinate is above the line.
		expect(s.fisher.p < 0.05).toBe(s.fisher.magnitude > s.fisher.threshold);
		expect(new Set(s.line).size).toBe(1);
	});

	it('reports whether the tested ordinate lies in the shown period range', () => {
		const y = add(sin24(240, 0.3), pm(240));
		const spec = computeFFT(hours(240), y, null);
		expect(fftSignificance(spec, { periodMin: 20, periodMax: 28 }).fisher.inRange).toBe(true);
		expect(fftSignificance(spec, { periodMin: 2, periodMax: 12 }).fisher.inRange).toBe(false);
	});

	it('notes interpolated samples', () => {
		const t = hours(240).filter((i) => i !== 50 && i !== 51);
		const y = t.map((i) => Math.sin((2 * Math.PI * i) / 24) + pm(240)[i]);
		const s = fftSignificance(computeFFT(t, y, null));
		expect(s.ok).toBe(true);
		expect(s.notes.join(' ')).toMatch(/2 missing samples were filled by linear interpolation/);
	});

	it('refuses too short, flat and refused series with a reason', () => {
		expect(fftSignificance(computeFFT([0, 1, 2, 3], [1, 2, 1, 3], null)).reason).toMatch(/too few/);
		expect(
			fftSignificance(
				computeFFT(
					hours(50),
					hours(50).map(() => 2),
					null
				)
			).reason
		).toMatch(/does not vary/);
		const gap = fftSignificance(computeFFT([0, 1, 2, 30, 31, 32], [1, 2, 1, 2, 1, 2], null));
		expect(gap.ok).toBe(false);
		expect(gap.reason).toMatch(/gap/);
	});
});

describe('fftSignificance: red noise (AR(1))', () => {
	/**
	 * R reference (same pm() as above):
	 *   D <- numeric(240); e <- pm(240, 4242); D[1] <- e[1]
	 *   for (i in 2:240) D[i] <- 0.6 * D[i-1] + e[i]; D <- D + 0.25 * sin(2 * pi * (0:239) / 24)
	 *   r1 <- acf(x, lag.max = 1, plot = FALSE, demean = TRUE)$acf[2]; y <- x - mean(x)
	 *   s2 <- sum(y^2) / N; A <- (2 * Mod(fft(y)) / N)[2:(m + 1)]; k <- which.max(A)
	 *   a <- max(r1, 0); P <- (1 - a^2) / (1 + a^2 - 2 * a * cos(2 * pi * k / N))
	 *   p <- exp(-(A[k]^2 * N / (4 * s2)) / P); conf95 <- sqrt(4 * s2 / N * P * -log(0.05))
	 */
	function seriesD() {
		const e = pm(240, 4242);
		const d = [e[0]];
		for (let i = 1; i < 240; i++) d.push(0.6 * d[i - 1] + e[i]);
		return add(d, sin24(240, 0.25));
	}

	it('matches the R reference on an AR(1) series with a 24 h rhythm', () => {
		const spec = computeFFT(hours(240), seriesD(), null);
		const s = fftSignificance(spec, { background: 'red' });
		expect(s.red.lag1).toBeCloseTo(0.7002651367512671, 13);
		expect(s.red.variance).toBeCloseTo(0.1604617457074565, 14);
		expect(s.red.k).toBe(10);
		expect(s.red.magnitude).toBeCloseTo(0.2044595368931662, 13);
		expect(s.red.p).toBeCloseTo(0.014708724173801882, 13);
		expect(s.red.confidence).toBeCloseTo(0.17228121416795397, 13);
		expect(s.red.exceeds).toBe(true);
		expect(s.red.fallback).toBe(false);
		// The drawn curve falls with frequency (red) and passes through the reported value.
		const i24 = spec.frequencies.findIndex((f) => Math.abs(f - 1 / 24) < 1e-12);
		expect(s.line[i24]).toBeCloseTo(s.red.confidence, 13);
		expect(s.line[0]).toBeGreaterThan(s.line[s.line.length - 1]);
	});

	it('falls back to white noise with a note when the lag-1 autocorrelation is not positive', () => {
		const y = add(sin24(240, 0.12), pm(240, 99));
		const s = fftSignificance(computeFFT(hours(240), y, null), { background: 'red' });
		expect(s.red.lag1).toBeCloseTo(-0.05316927946271735, 13);
		expect(s.red.fallback).toBe(true);
		expect(s.red.lag1Used).toBe(0);
		expect(s.red.p).toBeCloseTo(0.00026487927731828995, 14);
		expect(s.red.confidence).toBeCloseTo(0.06741198849889438, 14);
		expect(new Set(s.line.map((v) => v.toPrecision(12))).size).toBe(1);
		expect(s.notes.join(' ')).toMatch(/not positive.*white noise/);
	});

	it('picks the red-noise peak inside the shown range and notes a short series', () => {
		const spec = computeFFT(hours(240), seriesD(), null);
		const s = fftSignificance(spec, { background: 'red', periodMin: 5, periodMax: 12 });
		expect(s.red.period).toBeGreaterThanOrEqual(5);
		expect(s.red.period).toBeLessThanOrEqual(12);
		const short = fftSignificance(computeFFT(hours(20), seriesD().slice(0, 20), null), {
			background: 'red'
		});
		expect(short.notes.join(' ')).toMatch(/Only 20 samples/);
	});

	it('leaves red null on the white background', () => {
		const s = fftSignificance(computeFFT(hours(240), seriesD(), null));
		expect(s.red).toBeNull();
	});
});
