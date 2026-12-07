import { describe, it, expect } from 'vitest';
import {
	cwt,
	cwtFromSeries,
	buildScales,
	globalWaveletSpectrum,
	waveletRidge,
	WAVELETS
} from './cwt.js';

const DT = 0.25; // 15-minute sampling, the usual actigraphy resolution

/** Uniformly sampled cosine of the given period. */
function sine(n, dt, periodHrs, amp = 1, phase = 0) {
	return Array.from(
		{ length: n },
		(_, i) => amp * Math.cos((2 * Math.PI * i * dt) / periodHrs + phase)
	);
}

/** Index of the maximum-power scale at one time point. */
function peakIndexAt(r, i) {
	let best = 0;
	for (let j = 1; j < r.power.length; j++) if (r.power[j][i] > r.power[best][i]) best = j;
	return best;
}

describe('buildScales', () => {
	it('is log2-spaced with the requested resolution', () => {
		const s = buildScales(DT, 1024, { dj: 0.25 });
		expect(s.length).toBeGreaterThan(4);
		for (let i = 1; i < s.length; i++) expect(s[i] / s[i - 1]).toBeCloseTo(2 ** 0.25, 10);
	});

	it('starts at 2*dt by default (the Nyquist-limited smallest scale)', () => {
		expect(buildScales(DT, 512)[0]).toBeCloseTo(2 * DT, 12);
	});

	it('honours an explicit s0 and step count', () => {
		const s = buildScales(DT, 512, { s0: 4, dj: 0.5, j1: 3 });
		expect(s).toHaveLength(4);
		expect(s[0]).toBeCloseTo(4, 12);
		expect(s[3]).toBeCloseTo(4 * 2 ** 1.5, 10);
	});
});

describe('cwt — recovers a known period', () => {
	// The defining property: for a pure sinusoid the maximum-power period, read
	// away from the cone of influence, is the sinusoid's period.
	it.each([12, 24, 36])(
		'finds a %i h rhythm at the midpoint (unrectified = the unbiased estimator)',
		(periodHrs) => {
			const n = 4096;
			const r = cwt(sine(n, DT, periodHrs), DT, { dj: 0.01, rectify: false });
			expect(r.valid).toBe(true);
			const found = r.periods[peakIndexAt(r, Math.floor(n / 2))];
			// Within half a percent — comfortably inside one 0.7% grid step.
			expect(Math.abs(found / periodHrs - 1)).toBeLessThan(0.005);
		}
	);

	it.each([12, 24, 36])(
		'finds a %i h rhythm under rectification too, with a small documented low bias',
		(periodHrs) => {
			// Dividing by scale tilts the response toward shorter scales, so the
			// argmax sits ~1-2% low. That is the price of cross-scale comparability;
			// callers estimating tau precisely should pass rectify: false.
			const n = 4096;
			const r = cwt(sine(n, DT, periodHrs), DT, { dj: 0.01 });
			const found = r.periods[peakIndexAt(r, Math.floor(n / 2))];
			expect(found).toBeLessThan(periodHrs); // biased low, not high
			expect(Math.abs(found / periodHrs - 1)).toBeLessThan(0.025);
		}
	);

	it('tracks a period that CHANGES over time (the whole point of a CWT)', () => {
		// Two concatenated halves: 24 h then 12 h. A Fourier spectrum would show
		// both and say nothing about when; the CWT must localise them.
		const half = 2048;
		const a = sine(half, DT, 24);
		const b = Array.from({ length: half }, (_, i) => Math.cos((2 * Math.PI * i * DT) / 12));
		const r = cwt([...a, ...b], DT, { dj: 0.02 });

		const early = r.periods[peakIndexAt(r, Math.floor(half * 0.5))];
		const late = r.periods[peakIndexAt(r, Math.floor(half * 1.5))];
		expect(Math.abs(early / 24 - 1)).toBeLessThan(0.05);
		expect(Math.abs(late / 12 - 1)).toBeLessThan(0.05);
	});

	it('separates two simultaneous rhythms into two peaks', () => {
		const n = 4096;
		const y = sine(n, DT, 24).map((v, i) => v + sine(n, DT, 8)[i]);
		const g = globalWaveletSpectrum(cwt(y, DT, { dj: 0.05 }).power);
		const r = cwt(y, DT, { dj: 0.05 });
		// Both target periods should be local maxima of the global spectrum.
		const near = (p) =>
			r.periods.reduce((b, v, i) => (Math.abs(v - p) < Math.abs(r.periods[b] - p) ? i : b), 0);
		const i24 = near(24);
		const i8 = near(8);
		expect(g[i24]).toBeGreaterThan(g[i24 - 3]);
		expect(g[i24]).toBeGreaterThan(g[i24 + 3]);
		expect(g[i8]).toBeGreaterThan(g[i8 - 3]);
		expect(g[i8]).toBeGreaterThan(g[i8 + 3]);
	});
});

describe('cwt — bias rectification', () => {
	// Liu et al. (2007): raw |W|^2 scales with s, so without rectification a long
	// period always outshines an equally strong short one.
	it('makes equal-amplitude rhythms at 12 h and 24 h comparable in power', () => {
		const n = 4096;
		const p12 = Math.max(...globalWaveletSpectrum(cwt(sine(n, DT, 12), DT).power));
		const p24 = Math.max(...globalWaveletSpectrum(cwt(sine(n, DT, 24), DT).power));
		expect(p24 / p12).toBeGreaterThan(0.5);
		expect(p24 / p12).toBeLessThan(2);
	});

	it('without rectification the longer period is roughly twice as strong', () => {
		const n = 4096;
		const opts = { rectify: false };
		const p12 = Math.max(...globalWaveletSpectrum(cwt(sine(n, DT, 12), DT, opts).power));
		const p24 = Math.max(...globalWaveletSpectrum(cwt(sine(n, DT, 24), DT, opts).power));
		expect(p24 / p12).toBeGreaterThan(1.5);
	});

	it('power scales with the square of amplitude', () => {
		const n = 2048;
		const p1 = Math.max(...globalWaveletSpectrum(cwt(sine(n, DT, 24, 1), DT).power));
		const p3 = Math.max(...globalWaveletSpectrum(cwt(sine(n, DT, 24, 3), DT).power));
		expect(p3 / p1).toBeCloseTo(9, 0);
	});

	it('a constant series carries essentially no power (the mean is removed)', () => {
		const r = cwt(new Array(512).fill(7), DT);
		expect(r.valid).toBe(true);
		expect(Math.max(...globalWaveletSpectrum(r.power))).toBeLessThan(1e-12);
	});
});

describe('cwt — cone of influence', () => {
	it('is zero at the edges and largest in the middle', () => {
		const n = 512;
		const { coi } = cwt(sine(n, DT, 24), DT);
		expect(coi[0]).toBeLessThan(1e-6);
		expect(coi[n - 1]).toBeLessThan(1e-6);
		expect(coi[Math.floor(n / 2)]).toBeGreaterThan(coi[10]);
	});

	it('grows linearly away from each edge', () => {
		const { coi } = cwt(sine(512, DT, 24), DT);
		expect(coi[20] / coi[10]).toBeCloseTo(2, 1);
	});

	it('is symmetric', () => {
		const n = 512;
		const { coi } = cwt(sine(n, DT, 24), DT);
		expect(coi[7]).toBeCloseTo(coi[n - 8], 10);
	});

	// Torrence & Compo (1998) Table 1 and wave_bases.m: the cone in period units is
	// fourier_factor / sqrt(2) x (time from the edge) for Morlet and DOG, and
	// fourier_factor x sqrt(2) for Paul. For Morlet w0 = 6 that slope is 0.7305 per
	// sample, so a 32 h period is edge-affected about 44 h in from each end. The
	// code once multiplied instead of dividing and drew the cone half that wide.
	it('has the Torrence and Compo slope for each wavelet', () => {
		const n = 512;
		const slope = (opts) => {
			const { coi } = cwt(sine(n, DT, 24), DT, opts);
			return coi[100] / (100 * DT);
		};
		const morletFF = (4 * Math.PI) / (6 + Math.sqrt(2 + 36)); // 1.0330
		expect(slope({ wavelet: 'morlet', param: 6 })).toBeCloseTo(morletFF / Math.SQRT2, 6);
		expect(slope({ wavelet: 'dog', param: 2 })).toBeCloseTo(
			(2 * Math.PI) / Math.sqrt(2.5) / Math.SQRT2,
			6
		);
		expect(slope({ wavelet: 'paul', param: 4 })).toBeCloseTo(((4 * Math.PI) / 9) * Math.SQRT2, 6);
		// The number the handbook quotes: at 32 h the Morlet cone reaches ~44 h in.
		const { coi } = cwt(sine(n, DT, 24), DT, { wavelet: 'morlet', param: 6 });
		const reach = coi.findIndex((c) => c >= 32) * DT;
		expect(reach).toBeGreaterThan(42);
		expect(reach).toBeLessThan(46);
	});
});

describe('waveletRidge', () => {
	it('reports the dominant period per time point and skips the COI', () => {
		const n = 2048;
		const r = cwt(sine(n, DT, 24), DT, { dj: 0.02 });
		const { ridgePeriod, ridgePower } = waveletRidge(r);
		expect(ridgePeriod).toHaveLength(n);
		const mid = Math.floor(n / 2);
		expect(Math.abs(ridgePeriod[mid] / 24 - 1)).toBeLessThan(0.05);
		expect(ridgePower[mid]).toBeGreaterThan(0);
		// At the very edge the COI swallows every scale, so there is no honest answer.
		expect(Number.isNaN(ridgePeriod[0])).toBe(true);
	});

	it('follows a period change', () => {
		const half = 2048;
		const y = [
			...sine(half, DT, 24),
			...Array.from({ length: half }, (_, i) => Math.cos((2 * Math.PI * i * DT) / 12))
		];
		const r = cwt(y, DT, { dj: 0.02 });
		const { ridgePeriod } = waveletRidge(r);
		expect(ridgePeriod[Math.floor(half * 0.5)]).toBeGreaterThan(18);
		expect(ridgePeriod[Math.floor(half * 1.5)]).toBeLessThan(18);
	});

	it('is safe on an empty transform', () => {
		expect(waveletRidge({ periods: [], power: [], coi: [] })).toEqual({
			ridgePeriod: [],
			ridgePower: []
		});
	});
});

describe('globalWaveletSpectrum', () => {
	it('averages each scale over time', () => {
		expect(
			globalWaveletSpectrum([
				[1, 3],
				[10, 20]
			])
		).toEqual([2, 15]);
	});
	it('ignores non-finite cells', () => {
		expect(globalWaveletSpectrum([[2, NaN, 4]])).toEqual([3]);
	});
	it('is safe on empty input', () => {
		expect(globalWaveletSpectrum([])).toEqual([]);
		expect(globalWaveletSpectrum(null)).toEqual([]);
	});
});

describe('cwt — wavelet families', () => {
	it.each(WAVELETS)('%s recovers a 24 h rhythm', (wavelet) => {
		const n = 4096;
		const r = cwt(sine(n, DT, 24), DT, { wavelet, dj: 0.02 });
		expect(r.valid).toBe(true);
		const found = r.periods[peakIndexAt(r, Math.floor(n / 2))];
		// Paul and DOG are broader in frequency than Morlet, so allow more slack.
		expect(Math.abs(found / 24 - 1)).toBeLessThan(0.15);
	});

	// SPEC-13: Torrence and Compo (1998) eq. 6 normalises every wavelet to unit energy at each
	// scale, sum_k |psiHat(s w_k)|^2 = N. Through Parseval, the unrectified power of a unit
	// impulse then sums to 1 over time at every scale away from the grid ends. Paul carried an
	// extra sqrt(2m) in its normalisation, so its energy was 2m = 8 (m = 4) and its exported
	// power and ridge power were 8x too large.
	it.each(WAVELETS)('%s is normalised to unit energy at each scale (T&C eq. 6)', (wavelet) => {
		const n = 512;
		const impulse = new Array(n).fill(0);
		impulse[n / 2] = 1;
		const r = cwt(impulse, 1, { wavelet, rectify: false });
		for (let j = 8; j <= 40; j++) {
			const energy = r.power[j].reduce((a, b) => a + b, 0);
			expect(energy, `${wavelet} scale ${j}`).toBeCloseTo(1, 2);
		}
	});

	it('rejects an unknown wavelet rather than silently defaulting', () => {
		const r = cwt(sine(512, DT, 24), DT, { wavelet: 'daubechies' });
		expect(r.valid).toBe(false);
		expect(r.reason).toMatch(/unknown wavelet/);
	});
});

describe('cwt — guards', () => {
	it('needs at least four samples', () => {
		const r = cwt([1, 2, 3], DT);
		expect(r.valid).toBe(false);
		expect(r.reason).toMatch(/at least 4/);
	});

	it('rejects a non-positive or non-finite dt', () => {
		expect(cwt(sine(64, DT, 24), 0).valid).toBe(false);
		expect(cwt(sine(64, DT, 24), -1).valid).toBe(false);
		expect(cwt(sine(64, DT, 24), NaN).valid).toBe(false);
	});

	it('rejects non-array input without throwing', () => {
		expect(cwt(null, DT).valid).toBe(false);
		expect(cwt(undefined, DT).valid).toBe(false);
	});

	it('needs four FINITE samples, not just four entries', () => {
		const r = cwt([1, NaN, NaN, NaN, NaN, 2], DT);
		expect(r.valid).toBe(false);
		expect(r.reason).toMatch(/finite/);
	});

	it('reports when no scale survives the period range', () => {
		const r = cwt(sine(512, DT, 24), DT, { periodRange: [1e6, 2e6] });
		expect(r.valid).toBe(false);
		expect(r.reason).toMatch(/period range/);
	});

	it('restricts the output to a requested period range', () => {
		const r = cwt(sine(2048, DT, 24), DT, { periodRange: [20, 28] });
		expect(r.valid).toBe(true);
		expect(Math.min(...r.periods)).toBeGreaterThanOrEqual(20);
		expect(Math.max(...r.periods)).toBeLessThanOrEqual(28);
	});

	it('tolerates gaps (NaNs) without throwing', () => {
		const y = sine(1024, DT, 24);
		for (let i = 300; i < 340; i++) y[i] = NaN;
		const r = cwt(y, DT, { dj: 0.05 });
		expect(r.valid).toBe(true);
		expect(r.power.every((row) => row.every(Number.isFinite))).toBe(true);
	});
});

describe('cwtFromSeries', () => {
	it('derives dt from the timestamps', () => {
		const n = 1024;
		const times = Array.from({ length: n }, (_, i) => i * DT);
		const r = cwtFromSeries(times, sine(n, DT, 24), { dj: 0.02 });
		expect(r.valid).toBe(true);
		expect(r.dt).toBeCloseTo(DT, 10);
		expect(r.times).toHaveLength(n);
		const found = r.periods[peakIndexAt(r, Math.floor(n / 2))];
		expect(Math.abs(found / 24 - 1)).toBeLessThan(0.05);
	});

	it('REFUSES unevenly sampled data instead of computing nonsense', () => {
		// The trap this guard exists for: the CWT assumes uniform dt, and
		// irregular timestamps violate it silently rather than erroring.
		// Off any regular grid (not just missing samples): intervals of 0.25, 0.4 and 0.6 h.
		const times = [0, 0.25, 0.5, 0.9, 1.15, 1.75, 2.0, 2.25, 2.85, 3.1];
		const r = cwtFromSeries(times, sine(10, DT, 24));
		expect(r.valid).toBe(false);
		expect(r.reason).toMatch(/not uniform/);
		expect(r.warnings).toEqual([]);
	});

	it('refuses a 5% jitter with the jitter, not the gap, as the percentage', () => {
		const n = 200;
		const times = Array.from({ length: n }, (_, i) => i + (i % 2 ? 0.05 : 0));
		const r = cwtFromSeries(times, sine(n, 1, 24));
		expect(r.valid).toBe(false);
		expect(r.reason).toMatch(
			/^sampling is not uniform \(intervals vary by 5\.0% of the 1 h step\)/
		);
	});

	it('accepts small jitter within the tolerance', () => {
		const n = 512;
		const times = Array.from({ length: n }, (_, i) => i * DT + (i % 2 ? 1e-4 : 0));
		expect(cwtFromSeries(times, sine(n, DT, 24)).valid).toBe(true);
	});

	it('rejects a non-increasing time axis', () => {
		const times = Array.from({ length: 64 }, (_, i) => -i * DT);
		const r = cwtFromSeries(times, sine(64, DT, 24));
		expect(r.valid).toBe(false);
		expect(r.reason).toMatch(/not increasing/);
	});

	it('rejects mismatched or too-short input', () => {
		expect(cwtFromSeries([1, 2, 3], [1, 2]).valid).toBe(false);
		expect(cwtFromSeries(null, null).valid).toBe(false);
	});

	// Regression: the uniformity check spread one argument per sample into Math.max,
	// which threw "RangeError: Maximum call stack size exceeded" from N ~ 125k up
	// (reported at N = 250,000). A narrow period band keeps the transform itself cheap.
	it('handles a long record (N = 300,000) without overflowing the call stack', () => {
		const n = 300_000;
		const dt = 1 / 60; // 1-minute sampling, ~208 days
		const times = Array.from({ length: n }, (_, i) => i * dt);
		const r = cwtFromSeries(times, sine(n, dt, 24), { dj: 0.25, periodRange: [20, 28] });
		expect(r.valid).toBe(true);
		expect(r.times).toHaveLength(n);
		const found = r.periods[peakIndexAt(r, Math.floor(n / 2))];
		expect(Math.abs(found / 24 - 1)).toBeLessThan(0.1);
	});

	it('still refuses a long record with one irregular interval', () => {
		const n = 300_000;
		const dt = 1 / 60;
		// Half a step off from the middle on: off the grid, not a gap.
		const times = Array.from({ length: n }, (_, i) => i * dt + (i >= n / 2 ? 0.5 * dt : 0));
		const r = cwtFromSeries(times, sine(n, dt, 24), { periodRange: [20, 28] });
		expect(r.valid).toBe(false);
		expect(r.reason).toMatch(/not uniform/);
	});

	it('names a long gap in a long record instead of calling it uneven', () => {
		const n = 300_000;
		const dt = 1 / 60;
		// Half an hour missing from the middle on: a run of 30 missing samples.
		const times = Array.from({ length: n }, (_, i) => i * dt + (i >= n / 2 ? 0.5 : 0));
		const r = cwtFromSeries(times, sine(n, dt, 24), { periodRange: [20, 28] });
		expect(r.valid).toBe(false);
		expect(r.reason).toMatch(/^the record has a gap of 0\.5 h \(30 missing samples in a row/);
	});
});

// The FFT's gap rule (fft.js FFT_GAP_RULE), shared: up to 3 missing samples in a row are
// filled by linear interpolation with the FFT's notice; a longer run is refused, named.
describe('cwtFromSeries gaps', () => {
	const n = 240; // ten days, hourly
	const times = Array.from({ length: n }, (_, i) => i);
	const withBlanks = (idx) => {
		const v = sine(n, 1, 24);
		for (const i of idx) v[i] = NaN;
		return v;
	};

	it('was refused as "not uniform" before; two blank values are now filled, with a notice', () => {
		const r = cwtFromSeries(times, withBlanks([100, 101]));
		expect(r.valid).toBe(true);
		expect(r.warnings).toEqual([
			'2 missing samples were filled by linear interpolation on the 1 h grid (longest run 2).'
		]);
		expect(r.nFilled).toBe(2);
		expect(r.dt).toBe(1);
		// One column per grid slot, filled slots included, at the grid's own times.
		expect(r.times).toEqual(times);
		expect(r.power[0]).toHaveLength(n);
	});

	it('fills rows that are absent altogether the same way as blank values', () => {
		const keep = times.filter((t) => t !== 100 && t !== 101);
		const v = sine(n, 1, 24).filter((_, i) => i !== 100 && i !== 101);
		const a = cwtFromSeries(keep, v);
		const b = cwtFromSeries(times, withBlanks([100, 101]));
		expect(a.warnings).toEqual(b.warnings);
		expect(a.power).toEqual(b.power);
	});

	it('fills exactly as the FFT does: the filled values lie on the line between neighbours', () => {
		// A straight line is reproduced exactly by linear filling, so the scalogram of the
		// gappy line equals the scalogram of the complete line.
		const line = times.map((t) => 0.01 * t);
		const gappy = line.map((v, i) => (i === 50 || i === 51 || i === 52 ? NaN : v));
		const a = cwtFromSeries(times, gappy);
		const b = cwtFromSeries(times, line);
		expect(a.warnings).toEqual([
			'3 missing samples were filled by linear interpolation on the 1 h grid (longest run 3).'
		]);
		for (let j = 0; j < a.power.length; j++)
			for (let i = 0; i < n; i++) expect(a.power[j][i]).toBeCloseTo(b.power[j][i], 9);
	});

	it('says one sample in the singular', () => {
		expect(cwtFromSeries(times, withBlanks([7])).warnings).toEqual([
			'1 missing sample was filled by linear interpolation on the 1 h grid (longest run 1).'
		]);
	});

	it('refuses a run of 4, naming the gap and the limit', () => {
		const r = cwtFromSeries(times, withBlanks([10, 120, 121, 122, 123]));
		expect(r.valid).toBe(false);
		expect(r.warnings).toEqual([]);
		expect(r.reason).toBe(
			'the record has a gap of 4 h (4 missing samples in a row at the 1 h interval; 5 missing ' +
				'in all). The CWT needs evenly spaced samples and fills at most 3 in a row. Analyse ' +
				'the segments either side separately, or bin the data to a coarser interval.'
		);
	});

	it('refuses more than 10% missing even in short runs', () => {
		const blanks = [];
		for (let i = 5; i < n - 5; i += 8) blanks.push(i, i + 1); // 2 in every 8: 25%
		const r = cwtFromSeries(times, withBlanks(blanks));
		expect(r.valid).toBe(false);
		expect(r.reason).toMatch(
			/^\d+ of 240 samples \(\d+%\) are missing at the 1 h interval, more than the 10% the CWT will interpolate\./
		);
	});

	it('a complete record has no notice', () => {
		expect(cwtFromSeries(times, sine(n, 1, 24)).warnings).toEqual([]);
	});
});
