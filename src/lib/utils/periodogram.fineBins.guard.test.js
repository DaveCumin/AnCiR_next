import { describe, it, expect } from 'vitest';
import {
	runPeriodogramCalculation,
	foldColumns,
	foldGrid,
	lombScargleGrid,
	roundGridValue,
	LS_OVERSAMPLING,
	LS_MAX_WORK,
	fineBinNotice,
	trendNotice
} from './periodogram.js';
import { periodogramPeakIndex } from './periodogramPeak.js';

// Class-level guards for the trial-period grids of every periodogram method in periodogram.js
// (Lomb-Scargle, Chi-squared, Enright), over sampling intervals, bin sizes and true periods.
//
// Bug (exemplar study 59): Enright with a bin finer than the sampling interval left most fold
// columns empty or holding one sample between whole sampling intervals, so A_p rose with the
// sparseness: a noisy hourly 3-day series peaked at 15.1 h or 16.4 h. Fix: Enright bins at the
// sampling step and phase-folds (binnedSeries / foldColumns).
// Bug (exemplar study 47): Lomb-Scargle trial periods evenly spaced in period stepped over
// narrow short-period peaks (a 1.604 h rhythm reported as 6 h). Fix: lombScargleGrid.

function mulberry32(seed) {
	return () => {
		seed |= 0;
		seed = (seed + 0x6d2b79f5) | 0;
		let v = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		v = (v + Math.imul(v ^ (v >>> 7), 61 | v)) ^ v;
		return ((v ^ (v >>> 14)) >>> 0) / 4294967296;
	};
}

function cosine(days, dt, tau, { noise = 0, seed = 1 } = {}) {
	const rng = mulberry32(seed);
	const n = Math.round((days * 24) / dt);
	const t = Array.from({ length: n }, (_, i) => i * dt);
	const y = t.map((h) => Math.cos((2 * Math.PI * h) / tau) + noise * (rng() - 0.5));
	return { t, y };
}

function peak(method, t, y, binSize, periodMin, periodMax, periodSteps) {
	const res = runPeriodogramCalculation({
		method,
		xData: t,
		yData: y,
		periodMin,
		periodMax,
		periodSteps,
		binSize,
		chiSquaredAlpha: 0.05
	});
	const i = periodogramPeakIndex(res);
	return { res, period: i < 0 ? NaN : res.x[i] };
}

describe('a clean cosine is found at every bin size and sampling interval (binned methods)', () => {
	// 10-day records (at least 7 cycles of every period tested, where the app stops warning
	// that the period is approximate). The binned methods test whole numbers of bins, so with
	// bins at or above the sampling interval the peak is within one bin of the truth; with
	// finer bins neither method is worse than the nearest whole-sampling-interval fold (half a
	// sampling interval). Tolerance: the larger of the two. Before the fix, Enright on hourly
	// data with 0.1 h bins put a clean 24 h cosine at 21.7 h.
	const DAYS = 10;
	const cases = [];
	for (const dt of [1, 0.5, 0.25, 1 / 6])
		for (const factor of [2, 1, 0.5, 0.25])
			for (const tau of [23.7, 24.3, 25.2]) cases.push([dt, dt * factor, tau]);
	for (const tau of [23.7, 24.3, 25.2]) cases.push([1, 0.1, tau]);

	for (const method of ['Enright', 'Chi-squared']) {
		it.each(cases)(`${method}: dt %s h, bin %s h, tau %s h`, (dt, bin, tau) => {
			const { t, y } = cosine(DAYS, dt, tau);
			const { period } = peak(method, t, y, bin, 15, 35, bin);
			const tol = Math.max(bin, dt / 2) + 1e-9;
			expect(Math.abs(period - tau)).toBeLessThanOrEqual(tol);
		});
	}
});

describe('Chi-squared with bins finer than the data and a coarser period step (review 2026-12-03)', () => {
	// The integer fold of n fine bins over samples every s bins groups the samples by their
	// index modulo n / gcd(n, s), so a fold whose period is not a whole number of sampling
	// intervals tests a different, longer period than its label: on hourly data with 0.05 h bins
	// the 4.8 h fold (96 bins) groups the samples exactly as the 24 h fold does, so the two tie
	// and the shorter label won. Filling the gaps of a coarse step with every fold between
	// (foldGrid) added such folds to every wide range: a clean 24 h cosine read 4.8 h.
	const cases = [];
	for (const dt of [1, 0.5, 1 / 6])
		for (const bin of [0.1, 0.05]) for (const noise of [0, 1]) cases.push([dt, bin, noise]);
	it.each(cases)(
		'dt %s h, bin %s h, noise %s: 1 to 36 h at 0.25 h finds 24 h',
		(dt, bin, noise) => {
			const { t, y } = cosine(10, dt, 24, { noise, seed: 3 });
			const { period } = peak('Chi-squared', t, y, bin, 1, 36, 0.25);
			expect(Math.abs(period - 24)).toBeLessThanOrEqual(dt / 2 + 1e-9);
		}
	);
});

describe('Enright with bins finer than the data (exemplar study 59)', () => {
	// 72 hourly samples, 15 to 35 h. Before the fix: 0.1 h bins gave 15.1 or 16.4 h on noisy
	// series (most columns held one sample, so A_p was the data SD wherever no two samples
	// shared a column).
	it('no noisy 3-day series peaks far from 24 h at any finer bin', () => {
		for (let seed = 1; seed <= 20; seed++) {
			const { t, y } = cosine(3, 1, 24, { noise: 2, seed });
			for (const bin of [0.5, 0.25, 0.1]) {
				const { period } = peak('Enright', t, y, bin, 15, 35, bin);
				// 3 noisy cycles fix the period only loosely: the 1 h bin itself reads 23 to 26 h
				// over these seeds. The artefact put peaks at 15 to 16 h or 31.5 h.
				expect(Math.abs(period - 24)).toBeLessThanOrEqual(3);
			}
		}
	});

	it('a period that is a whole number of samples gives exactly the bin-dt result', () => {
		const { t, y } = cosine(10, 1, 24.5, { noise: 1, seed: 3 });
		const fine = runPeriodogramCalculation({
			method: 'Enright',
			xData: t,
			yData: y,
			periodMin: 20,
			periodMax: 28,
			periodSteps: 0.1,
			binSize: 0.1
		});
		const coarse = runPeriodogramCalculation({
			method: 'Enright',
			xData: t,
			yData: y,
			periodMin: 20,
			periodMax: 28,
			periodSteps: 1,
			binSize: 1
		});
		expect(fine.foldStep).toBe(1);
		for (let P = 20; P <= 28; P++) {
			const a = fine.y[fine.x.indexOf(P)];
			const b = coarse.y[coarse.x.indexOf(P)];
			expect(a).toBeCloseTo(b, 12);
		}
	});

	it('foldColumns: a whole-step period phase-folds exactly as the integer fold', () => {
		const fold = foldColumns(100, 24, 1, 1);
		expect(fold.nCols).toBe(24);
		for (let i = 0; i < 100; i++) expect(fold.cols[i]).toBe(i % 24);
		// Between whole steps no column is empty: 98 hourly bins at 24.5 h fill all 25 columns
		// (the integer fold at 0.5 h bins left 49 of 98 half-hour bins empty).
		const half = foldColumns(98, 24.5, 0.5, 1);
		const counts = new Array(half.nCols).fill(0);
		for (const c of half.cols) counts[c]++;
		expect(half.nCols).toBe(25);
		expect(Math.min(...counts)).toBeGreaterThanOrEqual(2);
	});
});

describe('Lomb-Scargle finds a clean sinusoid anywhere in the range (exemplar study 47)', () => {
	// 18 days at 15 min, 1 to 18 h in 0.1 h steps (the node's default step). A peak is about
	// 1 / T wide in frequency; the refined grid is at most 1 / (LS_OVERSAMPLING * T) apart, so
	// the highest grid point lies within one grid spacing of the true frequency.
	const T = 18 * 24;
	const taus = [1.05, 1.6037, 2.31, 3.77, 5.5, 8.2, 12.42, 17.3];
	it.each(taus)('tau %s h', (tau) => {
		const n = 18 * 24 * 4;
		const t = Array.from({ length: n }, (_, i) => i / 4);
		const y = t.map((h) => Math.cos((2 * Math.PI * h) / tau));
		const { period } = peak('Lomb-Scargle', t, y, 0.25, 1, 18, 0.1);
		const span = t[n - 1] - t[0];
		expect(Math.abs(1 / period - 1 / tau)).toBeLessThanOrEqual(1 / (LS_OVERSAMPLING * span));
		expect(span).toBeLessThanOrEqual(T);
	});

	it('the study-47 case: 1.6037 h beats a weaker 6 h rhythm at 0.1 h and 0.01 h steps', () => {
		const rng = mulberry32(7);
		const n = 18 * 24 * 4;
		const t = Array.from({ length: n }, (_, i) => i / 4);
		const y = t.map(
			(h) =>
				0.3 * Math.cos((2 * Math.PI * h) / 1.6037) +
				0.2 * Math.cos((2 * Math.PI * h) / 6) +
				(rng() - 0.5)
		);
		for (const step of [0.1, 0.01]) {
			const { period } = peak('Lomb-Scargle', t, y, 0.25, 1, 18, step);
			expect(Math.abs(period - 1.6037)).toBeLessThan(0.002);
		}
	});

	it('leaves a grid that is already fine enough unchanged (typical circadian ranges)', () => {
		const requested = Array.from({ length: 81 }, (_, i) => roundGridValue(20 + i * 0.1, 1));
		// 14 days of data: 20 h needs 20^2 / (5 * 336) = 0.24 h or finer.
		expect(lombScargleGrid(requested, 14 * 24).periods).toEqual(requested);
	});

	it('inserts periods evenly spaced in frequency where the step is too coarse', () => {
		const { periods, oversampling } = lombScargleGrid([1, 1.1, 1.2], 432);
		expect(oversampling).toBeCloseTo(LS_OVERSAMPLING, 12);
		for (let i = 1; i < periods.length; i++) {
			expect(periods[i]).toBeGreaterThan(periods[i - 1]);
			expect(1 / periods[i - 1] - 1 / periods[i]).toBeLessThanOrEqual(
				1 / (LS_OVERSAMPLING * 432) + 1e-12
			);
		}
		expect(periods).toContain(1.1);
	});

	it('caps the refined grid and reports the oversampling it reached', () => {
		const { periods, oversampling } = lombScargleGrid([0.1, 100], 1e5);
		expect(periods.length).toBeLessThanOrEqual(20000);
		expect(oversampling).toBeLessThan(LS_OVERSAMPLING);
	});

	// The Periodogram plot computes from 0.01 h (its 1 to 30 h view widened to pan into). The
	// refinement filled its whole 20,000-point grid below the Nyquist period, where every peak
	// is an alias: hourly data reported its peak at 1 / (1/24 + 17) = 0.0587 h, and 14 days of
	// minute data took 23 s instead of under one (integrator check, 2026-12-03).
	it('adds nothing below the Nyquist period, so a plot-range spectrum peaks at the rhythm', () => {
		for (const dt of [1, 1 / 6]) {
			const n = Math.round((7 * 24) / dt);
			const t = Array.from({ length: n }, (_, i) => i * dt);
			const y = t.map((h) => Math.cos((2 * Math.PI * h) / 24));
			const res = runPeriodogramCalculation({
				method: 'Lomb-Scargle',
				xData: t,
				yData: y,
				periodMin: 0.01,
				periodMax: 37.25,
				periodSteps: 0.25
			});
			const added = res.x.filter((p) => p < 2 * dt && Math.abs(((p - 0.01) / 0.25) % 1) > 1e-9);
			expect(added, `dt ${dt}`).toEqual([]);
			expect(res.x[periodogramPeakIndex(res)], `dt ${dt}`).toBeCloseTo(24, 0);
		}
	});

	it('the Nyquist floor and the work budget bound the grid', () => {
		const requested = [0.01, 0.26, 0.51, 0.76, 1.01, 1.26];
		expect(lombScargleGrid(requested, 336, { nyquistPeriod: 2 }).periods).toEqual(requested);
		// Below the floor nothing is added; above it the gaps are filled.
		const mixed = lombScargleGrid([0.5, 1, 2, 3], 336, { nyquistPeriod: 1.5 }).periods;
		expect(mixed.slice(0, 3)).toEqual([0.5, 1, 2]);
		expect(mixed.length).toBeGreaterThan(4);
		// 20,160 samples (14 days at 1 min) may cost at most LS_MAX_WORK / n periods.
		const wide = Array.from({ length: 149 }, (_, i) => roundGridValue(1 + i * 0.25, 2));
		const capped = lombScargleGrid(wide, 336, { nObs: 20160 });
		expect(capped.periods.length).toBeLessThanOrEqual(Math.floor(LS_MAX_WORK / 20160) + 1);
		expect(capped.periods.length).toBeGreaterThan(wide.length);
		// Never fewer than the requested periods.
		expect(lombScargleGrid(wide, 336, { nObs: 1e9 }).periods).toEqual(wide);
	});
});

describe('reported grid periods carry no floating-point noise (exemplar study 36)', () => {
	it('fold periods are rounded at the source', () => {
		expect(foldGrid([23.7], 0.1, 15, 35).periods).toEqual([23.7]);
		expect(foldGrid([15.1], 0.1, 15, 35).periods).toEqual([15.1]);
	});
	it.each(['Chi-squared', 'Enright', 'Lomb-Scargle'])('%s spectrum periods', (method) => {
		const { t, y } = cosine(7, 0.1, 23.7, { noise: 0.5, seed: 2 });
		const { res } = peak(method, t, y, 0.1, 15, 35, 0.1);
		for (const p of res.x) expect(String(p).length).toBeLessThanOrEqual(14);
		expect(res.x).toContain(23.7);
	});
});

describe('notices', () => {
	it('fineBinNotice speaks only when the bin is finer than the data support', () => {
		const base = { dt: 1, length: 72, period: 24, method: 'Enright' };
		// 1 * 24 / 72 = 0.33 h: a 0.5 h bin is supported, 0.1 h is not.
		expect(fineBinNotice({ ...base, binSize: 0.5 })).toBe('');
		expect(fineBinNotice({ ...base, binSize: 1 })).toBe('');
		const text = fineBinNotice({ ...base, binSize: 0.1 });
		expect(text).toContain('finer than the sampling interval (1 h)');
		expect(text).toContain('0.333 h');
	});

	it('trendNotice speaks for a strong linear trend and not for a level rhythm', () => {
		const { t, y } = cosine(7, 0.5, 24);
		expect(trendNotice(t, y)).toBe('');
		const trended = y.map((v, i) => v + t[i] / 40);
		expect(trendNotice(t, trended)).toMatch(/^A straight line explains \d+% /);
	});
});
