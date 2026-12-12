/**
 * The correlogram peak rule since 2026-12-13 (findAutocorrelationPeak, autocorrelationPeakBound):
 * the peak is the top of the FIRST lobe after the first trough that clears a family-wise
 * white-noise band at its lag, not the top of the first non-negative run whatever its size.
 *
 * Two reproductions of the old rule's misses (ComparativeStudy harness, FINDINGS item 1), the
 * band's definition for both normalisations, and its calibration on white noise.
 */
import { describe, it, expect } from 'vitest';
import {
	computeAutocorrelation,
	findAutocorrelationPeak,
	autocorrelationPeakBound,
	acfPeakZ,
	ACF_PEAK_BAND
} from './correlogram.js';
import { createSeededRNG } from './permutationTest.js';

const W = (2 * Math.PI) / 24;

// Standard normal draws (Box-Muller) from the repo's seeded uniform generator.
function gaussian(seed) {
	const u = createSeededRNG(seed);
	return () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u());
}
// Well-separated seeds: a large odd stride, so two series never share a stretch of the stream.
const seedOf = (k) => 1009 + 104729 * k;
const grid = (n, dt) => Array.from({ length: n }, (_, i) => i * dt);

describe('peak rule: a blip before the true lobe is not the lobe', () => {
	it('noise-free cos + cos(2x), hourly, 7 days: a 24 h peak at every one of 16 phase shifts', () => {
		// The second harmonic brings r back to zero at lag 12 h, between two troughs. Where the
		// record starts decides whether that touch is a hair above or below zero; the old rule
		// took a touch at or above zero as the first lobe, found it inside the band and
		// reported no peak for 11 of these 16 shifts, with r(24 h) = 1.00.
		const t = grid(168, 1);
		for (let shift = 0; shift < 24; shift += 1.5) {
			const y = t.map((x) => Math.cos(W * (x - shift)) + Math.cos(2 * W * (x - shift)));
			const r = computeAutocorrelation(t, y);
			expect(r.peakLag, `shift ${shift} h`).toBe(24);
			expect(r.peakCorrelation, `shift ${shift} h`).toBeGreaterThan(0.99);
		}
	});

	it('sine + white noise at SNR 1, 15 min samples, 7 days: found in all 40 seeded series', () => {
		// More lags near the zero crossing means more chances for noise to recross it before
		// the lobe proper. The old rule found a peak in 23 of these 40 series (and in 100 of
		// the harness's 200), although r(24 h) averages 0.33 against a band near 0.1.
		const t = grid(672, 0.25);
		let found = 0;
		for (let k = 0; k < 40; k++) {
			const g = gaussian(seedOf(k));
			const y = t.map((x) => 6 + 5 * Math.cos(W * x) + 5 * g());
			const r = computeAutocorrelation(t, y);
			if (Math.abs(r.peakLag - 24) <= 2) found++;
		}
		expect(found).toBe(40);
	});

	it('skips a sub-band run and takes the first run that clears the band', () => {
		const lags = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
		const r = [1, 0.3, -0.4, 0.02, -0.3, 0.2, 0.7, 0.4, -0.1, 0.9];
		// Without a band every non-negative run is a lobe: the blip at lag 3.
		expect(findAutocorrelationPeak(lags, r)).toMatchObject({ lag: 3 });
		// With one, the blip (0.02) is passed over; the next run peaks at lag 6, and the later,
		// higher repeat at lag 9 is not reached.
		expect(findAutocorrelationPeak(lags, r, 0.15)).toMatchObject({ lag: 6, correlation: 0.7 });
		// The band is read at each run's own maximum.
		const perLag = [NaN, 0.15, 0.15, 0.15, 0.15, 0.15, 0.8, 0.15, 0.15, 0.15];
		expect(findAutocorrelationPeak(lags, r, perLag)).toBe(null); // lag 9 does not come down
	});

	it('a run that clears the band but is still rising at the window end is no peak', () => {
		expect(findAutocorrelationPeak([0, 1, 2, 3, 4, 5], [1, -0.2, 0.01, -0.3, 0.2, 0.5], 0.1)).toBe(
			null
		);
	});

	it('never dips below zero: the peak must stand above the lowest earlier lag by more than the band', () => {
		const lags = [20, 21, 22, 23, 24, 25, 26];
		// A real lobe in a window narrowed past the trough: rise 0.6 against a band of 0.2.
		expect(findAutocorrelationPeak(lags, [0.4, 0.3, 0.5, 0.7, 0.9, 0.7, 0.5], 0.2)).toMatchObject({
			lag: 24,
			correlation: 0.9
		});
		// A wiggle on a slow decay (a trend plus noise): r is far above the band everywhere, but
		// the "peak" stands only 0.03 above the minimum before it.
		expect(findAutocorrelationPeak(lags, [0.8, 0.76, 0.79, 0.74, 0.7, 0.66, 0.6], 0.2)).toBe(null);
	});
});

// Follow-up, 2026-12-13: the rise is measured from the lowest correlation at ANY earlier lag,
// the lags before the window included (`prior`). Measured inside the window only, a 24 h
// rhythm read from 20 to 28 h rises by half its correlation and was missed in half the series
// at SNR 1 (ComparativeStudy harness, STUDY_RUN=risecrit: 0.55, now 1.00).
describe('peak rule: what the correlogram did before the window counts', () => {
	// r = 0.4 cos(2 pi lag / 24): 0.2 at 20 h, 0.4 at 24 h, so the window shows a rise of 0.2.
	const all = Array.from({ length: 28 }, (_, i) => i + 1);
	const rAll = all.map((l) => 0.4 * Math.cos(W * l));
	const inWin = (l) => l >= 20;
	const lags = all.filter(inWin);
	const r = rAll.filter((_, i) => inWin(all[i]));
	const prior = rAll.filter((_, i) => !inWin(all[i]));

	it('the reproduction: judged on the window alone the lobe fails the rise condition', () => {
		expect(findAutocorrelationPeak(lags, r, 0.25)).toBe(null);
	});

	it('with the lags before the window (they dip below zero) it is the lobe', () => {
		expect(findAutocorrelationPeak(lags, r, 0.25, prior)).toMatchObject({ lag: 24 });
		// A run in the window that stays inside the band is still no peak.
		expect(findAutocorrelationPeak(lags, r, 0.45, prior)).toBe(null);
	});

	it('no dip before the window: the rise is from the lowest earlier lag, wherever it is', () => {
		// A rhythm on a weak trend: the trough at 12 h stays above zero (0.05).
		const lifted = rAll.map((v) => v + 0.45);
		const lw = lifted.filter((_, i) => inWin(all[i]));
		const lp = lifted.filter((_, i) => !inWin(all[i]));
		expect(findAutocorrelationPeak(lags, lw, 0.25)).toBe(null);
		expect(findAutocorrelationPeak(lags, lw, 0.25, lp)).toMatchObject({ lag: 24 });
	});

	it('a wiggle on a slow decay is still no peak, with or without the earlier lags', () => {
		const decay = all.map((l) => 0.95 - 0.01 * l + (l === 24 ? 0.03 : 0));
		const dw = decay.filter((_, i) => inWin(all[i]));
		const dp = decay.filter((_, i) => !inWin(all[i]));
		expect(findAutocorrelationPeak(lags, dw, 0.2)).toBe(null);
		expect(findAutocorrelationPeak(lags, dw, 0.2, dp)).toBe(null);
	});

	it('computeAutocorrelation keeps the lags below a min lag for the rule, not in the correlogram', () => {
		const t = grid(168, 1);
		let found = 0;
		for (let k = 0; k < 40; k++) {
			const g = gaussian(seedOf(k));
			const y = t.map((h) => Math.cos(W * h) + g());
			const acf = computeAutocorrelation(t, y, null, 28, 20);
			expect(acf.lags[0]).toBe(20);
			expect(acf.priorCorrelations.length).toBe(19);
			expect(acf.peakBound.length).toBe(acf.lags.length);
			if (Math.abs(acf.peakLag - 24) <= 2) found++;
		}
		// A sine at SNR 1 read from 20 to 28 h: found in about half the series when the rise
		// was judged inside the window.
		expect(found).toBeGreaterThanOrEqual(36);
		expect(computeAutocorrelation(t, t.map(Math.sin), null, 28).priorCorrelations).toEqual([]);
	});
});

describe('autocorrelationPeakBound: the family-wise white band', () => {
	const t = grid(240, 1);
	const g = gaussian(7);
	const y = t.map(() => g());

	it('z is the one-sided normal quantile of level^(1/m) (Sidak over the m searched lags)', () => {
		expect(ACF_PEAK_BAND.level).toBe(0.95);
		expect(acfPeakZ(1)).toBeCloseTo(1.6448536, 6); // one lag: the plain one-sided 5% point
		expect(acfPeakZ(119)).toBeCloseTo(3.332115, 6); // scipy norm.isf(1 - 0.95 ** (1 / 119))
		expect(acfPeakZ(336)).toBeCloseTo(3.6107661, 6);
		expect(acfPeakZ(0)).toBeNaN();
	});

	it("'pairs': z / sqrt(pairs at the lag), so it widens with the lag", () => {
		const r = computeAutocorrelation(t, y);
		const m = r.lags.filter((l, i) => l > 0 && Number.isFinite(r.correlations[i])).length;
		expect(m).toBe(119);
		const z = acfPeakZ(m);
		expect(r.peakBound).toEqual(autocorrelationPeakBound(r));
		expect(r.peakBound[1]).toBeCloseTo(z / Math.sqrt(239), 14);
		expect(r.peakBound[119]).toBeCloseTo(z / Math.sqrt(121), 14);
	});

	it("'biased': z * sqrt(pairs) / N, the same test on the N-normalised estimate", () => {
		const p = computeAutocorrelation(t, y);
		const b = computeAutocorrelation(t, y, null, null, 0, { normalization: 'biased' });
		const z = acfPeakZ(119);
		expect(b.peakBound[24]).toBeCloseTo((z * Math.sqrt(216)) / 240, 14);
		// r_biased / bound_biased = r_pairs / bound_pairs at every lag.
		for (let i = 1; i < p.lags.length; i++) {
			expect(b.correlations[i] / b.peakBound[i]).toBeCloseTo(
				p.correlations[i] / p.peakBound[i],
				10
			);
		}
	});

	it('m counts only the lags searched: a min lag narrows the family, an empty slot leaves it', () => {
		const r = computeAutocorrelation(t, y, null, 30, 18);
		expect(r.lags.length).toBe(13);
		expect(r.peakBound[0]).toBeCloseTo(acfPeakZ(13) / Math.sqrt(240 - 18), 14);
		// 0.25 / 0.75 h spacing: every k + 0.5 h slot is empty (NaN r), so not in the family.
		const tu = [];
		for (let h = 0; h < 72; h++) tu.push(h, h + 0.25);
		const u = computeAutocorrelation(
			tu,
			tu.map((x) => Math.cos(W * x))
		);
		const finite = u.lags.filter((l, i) => l > 0 && Number.isFinite(u.correlations[i])).length;
		const missing = u.correlations.filter((c) => Number.isNaN(c)).length;
		expect(missing).toBeGreaterThan(0);
		const i = u.lags.findIndex((l) => Math.abs(l - 24) < 1e-9);
		expect(u.peakBound[i]).toBeCloseTo(acfPeakZ(finite) / Math.sqrt(u.counts[i]), 14);
		// The lobe is found across the empty slots (its top is 23.25 h here: the slots hold
		// different pairs, so the noise-free r wobbles by 0.001 around 1).
		expect(Math.abs(u.peakLag - 24)).toBeLessThanOrEqual(1);
	});
});

describe('peak rule: calibration and power (fixed seeds)', () => {
	const rate = (n, dt, make, normalization = 'pairs') => {
		const t = grid(n, dt);
		let found = 0;
		let near24 = 0;
		const R = 300;
		for (let k = 0; k < R; k++) {
			const r = computeAutocorrelation(t, make(t, gaussian(seedOf(k))), null, null, 0, {
				normalization
			});
			if (Number.isFinite(r.peakLag)) found++;
			if (Math.abs(r.peakLag - 24) <= 2) near24++;
		}
		return { found: found / R, near24: near24 / R };
	};
	const white = (t, g) => t.map(() => g());
	const sine = (t, g) => t.map((x) => Math.cos(W * x) + g());

	// The band is a family-wise 5% test, and the rule asks more of a peak than exceeding it (a
	// trough before, a fall after), so the rate on white noise sits at or below 0.05. Under the
	// old flat 1.96 / sqrt(N) band these four gave 0.12, 0.10, 0.09 and 0.08 (400 series each).
	it.each([
		['7 days, hourly', 168, 1],
		['7 days, 15 min', 672, 0.25],
		['3 days, hourly', 72, 1],
		['14 days, hourly', 336, 1]
	])('white noise, %s: a peak in at most 7% of 300 series', (_label, n, dt) => {
		expect(rate(n, dt, white).found).toBeLessThanOrEqual(0.07);
	});

	it("white noise, 'biased' normalisation: the same series give the same decisions", () => {
		expect(rate(168, 1, white, 'biased')).toEqual(rate(168, 1, white));
		expect(rate(672, 0.25, white, 'biased').found).toBeLessThanOrEqual(0.07);
	});

	it('sine + white noise at SNR 1, 7 days: found near 24 h in over 90% (hourly) and 98% (15 min)', () => {
		expect(rate(168, 1, sine).near24).toBeGreaterThan(0.9);
		expect(rate(672, 0.25, sine).near24).toBeGreaterThan(0.98);
	});
});
