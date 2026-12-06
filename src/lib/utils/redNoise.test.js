import { describe, it, expect } from 'vitest';
import {
	lag1Autocorrelation,
	ar1Spectrum,
	ar1SpectrumArray,
	redNoiseDof,
	redNoiseConfidenceFactor,
	redNoiseConfidence,
	redNoisePValue,
	redNoiseBackground
} from './redNoise.js';
import { fftAnyLength } from './fft.js';
import { createSeededRNG } from './permutationTest.js';

function gaussian(rng) {
	let u = 0;
	while (u === 0) u = rng();
	return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}
function ar1(n, alpha, rng) {
	const out = [];
	let x = gaussian(rng) / Math.sqrt(1 - alpha * alpha);
	for (let i = 0; i < n; i++) {
		x = alpha * x + gaussian(rng);
		out.push(x);
	}
	return out;
}

describe('lag1Autocorrelation', () => {
	it('matches R acf(x)$acf[2] on a fixed series', () => {
		// R: acf(c(1, 3, 2, 5, 4, 6, 8, 7), lag.max = 1, plot = FALSE)$acf[2]
		//    = 0.49404761904761907
		expect(lag1Autocorrelation([1, 3, 2, 5, 4, 6, 8, 7])).toBeCloseTo(0.49404761904761907, 14);
	});

	it('recovers alpha from long simulated AR(1) series', () => {
		const rng = createSeededRNG(20261206);
		for (const a of [0.2, 0.5, 0.8]) {
			const est = lag1Autocorrelation(ar1(20000, a, rng));
			// SE about sqrt((1 - a^2) / n) < 0.007; 4 SE.
			expect(Math.abs(est - a)).toBeLessThan(0.03);
		}
	});

	it('removes a linear trend when asked', () => {
		const t = Array.from({ length: 200 }, (_, i) => i);
		const rng = createSeededRNG(7);
		const y = t.map((i) => 0.05 * i + gaussian(rng));
		expect(lag1Autocorrelation(y)).toBeGreaterThan(0.5);
		expect(Math.abs(lag1Autocorrelation(y, { detrend: 'linear' }))).toBeLessThan(0.2);
	});

	it('skips non-finite values and is NaN with fewer than 3 or no variance', () => {
		expect(lag1Autocorrelation([1, 2])).toBeNaN();
		expect(lag1Autocorrelation([3, 3, 3, 3])).toBeNaN();
		expect(Number.isFinite(lag1Autocorrelation([1, null, 3, 2, NaN, 5, 4]))).toBe(true);
	});
});

describe('ar1Spectrum (Torrence and Compo 1998 Eq. 16)', () => {
	it('is 1 everywhere for alpha = 0 and (1 + a) / (1 - a) at f = 0', () => {
		for (const fdt of [0, 0.1, 0.25, 0.5]) expect(ar1Spectrum(0, fdt)).toBe(1);
		expect(ar1Spectrum(0.7, 0)).toBeCloseTo(1.7 / 0.3, 13);
		expect(ar1Spectrum(0.7, 0.5)).toBeCloseTo(0.3 / 1.7, 13);
	});

	it('averages to 1 over the frequency circle (it is the spectrum over the variance)', () => {
		const N = 4096;
		for (const a of [0.3, 0.8]) {
			let s = 0;
			for (let k = 0; k < N; k++) s += ar1Spectrum(a, k / N);
			expect(s / N).toBeCloseTo(1, 10);
		}
	});

	it('matches the averaged periodogram of simulated AR(1) noise', () => {
		const rng = createSeededRNG(42);
		const N = 256;
		const a = 0.6;
		const reps = 400;
		const mean = new Float64Array(N / 2);
		for (let r = 0; r < reps; r++) {
			const x = ar1(N, a, rng);
			const mu = x.reduce((s, v) => s + v, 0) / N;
			const re = Float64Array.from(x, (v) => v - mu);
			const im = new Float64Array(N);
			const v = re.reduce((s, q) => s + q * q, 0) / N;
			fftAnyLength(re, im);
			for (let k = 1; k < N / 2; k++) mean[k] += (re[k] ** 2 + im[k] ** 2) / (N * v) / reps;
		}
		// The sample variance carries some of the low-frequency power, so compare away from 0.
		const P = ar1SpectrumArray(
			a,
			Array.from({ length: N / 2 }, (_, k) => k / N),
			1
		);
		for (const k of [16, 32, 64, 100, 127]) {
			expect(Math.abs(mean[k] / P[k] - 1)).toBeLessThan(0.2);
		}
	});
});

describe('confidence and p-values (Eq. 17)', () => {
	it('uses 1 dof at 0 and Nyquist, 2 elsewhere', () => {
		expect(redNoiseDof(0)).toBe(1);
		expect(redNoiseDof(0.5)).toBe(1);
		expect(redNoiseDof(0.2)).toBe(2);
	});

	it('2-dof factor is -ln(1 - level); 1 dof is the chi-square quantile', () => {
		expect(redNoiseConfidenceFactor(0.95)).toBeCloseTo(-Math.log(0.05), 14);
		// R: qchisq(0.95, 1) = 3.8414588206941263
		expect(redNoiseConfidenceFactor(0.95, 1)).toBeCloseTo(3.8414588206941263, 12);
	});

	it('the p-value at the 95% curve is 0.05, at 2 and 1 dof', () => {
		const a = 0.5;
		const freqs = [0, 0.1, 0.5];
		const curve = redNoiseConfidence(a, freqs, 1, { level: 0.95 });
		freqs.forEach((f, i) => expect(redNoisePValue(curve[i], a, f)).toBeCloseTo(0.05, 12));
	});

	it('redNoiseBackground estimates alpha, scales nothing and falls back for alpha <= 0', () => {
		const rng = createSeededRNG(3);
		const bg = redNoiseBackground(ar1(1000, 0.5, rng), [0.01, 0.2], 1);
		expect(bg.alpha).toBeGreaterThan(0.4);
		expect(bg.fallback).toBe(false);
		expect(bg.spectrum[0]).toBeCloseTo(ar1Spectrum(bg.alpha, 0.01), 14);
		const alt = Array.from({ length: 100 }, (_, i) => (i % 2 ? 1 : -1));
		const fb = redNoiseBackground(alt, [0.1], 1);
		expect(fb.fallback).toBe(true);
		expect(fb.alpha).toBe(0);
		expect(fb.spectrum[0]).toBe(1);
		expect(fb.notes[0]).toMatch(/falls back to white noise/);
		expect(redNoiseBackground([1, 2, 3, 1, 2], [0.1], 1).notes.join(' ')).toMatch(/Only 5/);
	});
});
