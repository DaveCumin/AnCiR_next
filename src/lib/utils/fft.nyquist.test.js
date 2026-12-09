import { describe, it, expect } from 'vitest';
import { computeFFT, fftPeak } from './fft.js';
import { fftSignificance } from './fftSignificance.js';

// THE NYQUIST TERM (fft.js computeFFT). The spectrum of an even-length record ends with the
// Nyquist bin (period two samples), at |X_{N/2}| / N. It used to be dropped, so a ratio over
// the whole spectrum, such as the Fourier s/n of Yamada & Ueda (Methods Mol Biol 362, Ch 17,
// p. 258: |F_3| / mean |F_k| over the other non-DC terms of a 12-sample profile), could not be
// formed from AnCiR's output. The peak and Fisher's g still use the terms below Nyquist.

const hours = (n, dt = 4) => Array.from({ length: n }, (_, i) => i * dt);

/** |X_k| of the mean-removed series, k = 0 .. N - 1, by the plain DFT sum. */
function dftAbs(y) {
	const n = y.length;
	const m = y.reduce((a, b) => a + b, 0) / n;
	return Array.from({ length: n }, (_, k) => {
		let re = 0;
		let im = 0;
		for (let j = 0; j < n; j++) {
			re += (y[j] - m) * Math.cos((2 * Math.PI * k * j) / n);
			im -= (y[j] - m) * Math.sin((2 * Math.PI * k * j) / n);
		}
		return Math.hypot(re, im);
	});
}

describe('computeFFT: the Nyquist term', () => {
	it('an even record ends with the Nyquist bin; a component A cos(pi n) reads A', () => {
		const y = hours(12).map((_, j) => 5 + 2 * Math.cos(Math.PI * j));
		const r = computeFFT(hours(12), y);
		expect(r.frequencies).toHaveLength(6); // 5 below Nyquist + Nyquist
		expect(r.nyquistIndex).toBe(5);
		expect(r.frequencies[5]).toBeCloseTo(r.nyquistFreq, 12);
		expect(1 / r.frequencies[5]).toBeCloseTo(8, 12); // two 4 h samples
		expect(r.magnitudes[5]).toBeCloseTo(2, 12);
		r.magnitudes.slice(0, 5).forEach((v) => expect(v).toBeCloseTo(0, 12));
	});

	it('an odd record has no Nyquist bin', () => {
		const r = computeFFT(
			hours(13),
			hours(13).map((t) => Math.cos((2 * Math.PI * t) / 24))
		);
		expect(r.nyquistIndex).toBe(-1);
		expect(r.frequencies).toHaveLength(6);
	});

	it('a flat record reads 0 there too', () => {
		const r = computeFFT(hours(12), new Array(12).fill(3));
		expect(r.magnitudes[r.nyquistIndex]).toBe(0);
	});

	it('gives the full spectrum a Fourier s/n needs (Ch 17, 12 samples every 4 h)', () => {
		let seed = 5;
		const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5;
		const t = hours(12);
		const y = t.map((h) => 10 + 3 * Math.cos((2 * Math.PI * (h - 6)) / 24) + rnd());
		const r = computeFFT(t, y);
		// Raw |X_k| back from the amplitudes: N/2 times below Nyquist, N times at it.
		const n = 12;
		const raw = r.magnitudes.map((a, i) => (i === r.nyquistIndex ? a * n : (a * n) / 2));
		const want = dftAbs(y).slice(1, 7);
		raw.forEach((v, i) => expect(v).toBeCloseTo(want[i], 9));
		// s/n: the 24 h term (k = 2) over the mean of the other five non-DC terms.
		const others = raw.filter((_, i) => i !== 1);
		expect(others).toHaveLength(5);
		const sn = raw[1] / (others.reduce((a, b) => a + b, 0) / others.length);
		const wantSn = want[1] / ((want[0] + want[2] + want[3] + want[4] + want[5]) / 5);
		expect(sn).toBeCloseTo(wantSn, 9);
	});

	it("is never the peak, and Fisher's g is over the terms below it, as before", () => {
		// A large Nyquist component beside a 24 h rhythm.
		const t = hours(48, 1);
		const y = t.map((h, j) => Math.cos((2 * Math.PI * h) / 24) + 3 * Math.cos(Math.PI * j));
		const r = computeFFT(t, y);
		expect(r.magnitudes[r.nyquistIndex]).toBeCloseTo(3, 9);
		// The peak is what it was before the term was added: the same spectrum without it.
		const k = r.nyquistIndex;
		const before = {
			...r,
			frequencies: r.frequencies.slice(0, k),
			magnitudes: r.magnitudes.slice(0, k),
			phases: r.phases.slice(0, k),
			nyquistIndex: -1
		};
		expect(fftPeak(r)).toEqual(fftPeak(before));
		expect(fftPeak(r).period).toBeGreaterThan(23);
		expect(fftPeak(r).period).toBeLessThan(25);
		expect(fftPeak(r, { indices: [r.nyquistIndex] })).toBeNull();
		const sig = fftSignificance(r);
		expect(sig.m).toBe(23);
		expect(sig.fisher.period).toBeCloseTo(24, 9);
		// The drawn line has one value per spectrum entry.
		expect(sig.line).toHaveLength(r.frequencies.length);
	});

	it('a padded transform (finer frequency step) has no Nyquist row, even or odd M', () => {
		const t = hours(10, 1);
		const y = t.map((_, j) => Math.cos(Math.PI * j));
		const r = computeFFT(t, y, 1 / 16); // M = 16 > N = 10
		expect(r.nTransform).toBe(16);
		expect(r.nyquistIndex).toBe(-1);
		expect(r.frequencies.length).toBe(7);
		expect(Math.max(...r.frequencies)).toBeLessThan(r.nyquistFreq);
	});
});

describe('the Nyquist term on a padded grid', () => {
	it('a padded spectrum has no Nyquist row, so its curve does not halve at the end', () => {
		// Review finding: N = 24 of 3 cos(pi n) on the plot's default 0.0001 cycles/h grid. The
		// padded bins near Nyquist read 2|X|/N -> 2A = 6, and an appended |X|/N = 3 made every
		// padded FFT line end with a halving step.
		const t = Array.from({ length: 24 }, (_, i) => i);
		const y = t.map((i) => 3 * Math.cos(Math.PI * i));
		const s = computeFFT(t, y, 0.0001);
		expect(s.nTransform).toBeGreaterThan(24);
		expect(s.nyquistIndex).toBe(-1);
		const m = s.magnitudes;
		expect(m[m.length - 1]).toBeGreaterThan(0.99 * m[m.length - 2]);
		// On the record's own grid the Nyquist term is there, at A.
		const own = computeFFT(t, y);
		expect(own.nyquistIndex).toBe(own.frequencies.length - 1);
		expect(own.magnitudes[own.nyquistIndex]).toBeCloseTo(3, 10);
	});
});
