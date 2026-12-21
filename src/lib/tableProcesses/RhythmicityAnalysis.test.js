import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockColumns, rawDataStore } = vi.hoisted(() => ({
	mockColumns: {},
	rawDataStore: new Map()
}));
vi.mock('$lib/core/core.svelte', () => ({
	core: {
		rawData: {
			set: (k, v) => rawDataStore.set(k, v),
			get: (k) => rawDataStore.get(k),
			has: (k) => rawDataStore.has(k),
			delete: (k) => rawDataStore.delete(k)
		}
	},
	appConsts: { processMap: new Map() },
	pushObj: vi.fn()
}));
vi.mock('$lib/core/core.svelte.js', () => ({
	core: {
		rawData: {
			set: (k, v) => rawDataStore.set(k, v),
			get: (k) => rawDataStore.get(k),
			has: (k) => rawDataStore.has(k),
			delete: (k) => rawDataStore.delete(k)
		}
	},
	appConsts: { processMap: new Map() },
	pushObj: vi.fn()
}));
vi.mock('$lib/core/Column.svelte', () => ({
	Column: class {},
	getColumnById: (id) => mockColumns[id],
	removeColumn: vi.fn()
}));
vi.mock('$lib/components/inputs/NumberWithUnits.svelte', () => ({ default: {} }));
vi.mock('$lib/components/inputs/ColumnSelector.svelte', () => ({ default: {} }));
vi.mock('$lib/components/inputs/AttributeSelect.svelte', () => ({ default: {} }));
vi.mock('$lib/components/inputs/StoreValueButton.svelte', () => ({ default: {} }));
vi.mock('$lib/components/LoadingSpinner.svelte', () => ({ default: {} }));
vi.mock('$lib/components/plotbits/helpers/save.svelte.js', () => ({
	showNodeResultTable: vi.fn(),
	saveStaticDataAsCSV: vi.fn()
}));

// Partial: the short-record warning (utils/chiSquaredShortRecord.js) reads the real
// medianSamplingInterval.
vi.mock('$lib/utils/periodogram.js', async (importOriginal) => ({
	...(await importOriginal()),
	runPeriodogramCalculation: vi.fn((params) => {
		const xs = [];
		const ys = [];
		for (let p = params.periodMin; p <= params.periodMax + 1e-9; p += params.periodSteps) {
			xs.push(p);
			ys.push(10 - Math.abs(p - 24));
		}
		return { x: xs, y: ys, threshold: [], pvalue: [] };
	})
}));

// computeFFT is stubbed; fftPeak stays REAL (with no `grid` on the stub it returns the
// largest bin), so the node's peak selection is exercised rather than echoed back.
vi.mock('$lib/utils/fft.js', async (importOriginal) => ({
	...(await importOriginal()),
	computeFFT: vi.fn(() => ({
		frequencies: [0, 1 / 24, 1 / 12, 1 / 8],
		magnitudes: [0, 5, 1, 0.5],
		phases: [0, 0.1, 0.2, 0.3],
		samplingRate: 1,
		nyquistFreq: 0.5,
		minPeriod: 2
	}))
}));

// Partial mock: the ACF itself is stubbed, but findAutocorrelationPeak stays REAL
// so the peak convention is exercised here rather than echoed back by the stub.
vi.mock('$lib/utils/correlogram.js', async (importOriginal) => ({
	...(await importOriginal()),
	computeAutocorrelation: vi.fn(() => ({
		lags: [0, 12, 24, 36],
		correlations: [1, -0.2, 0.8, -0.1],
		dt: 1
	}))
}));

import {
	rhythmicityanalysis,
	getOutputKeys,
	getStatKeys,
	getPrimaryKeys
} from './RhythmicityAnalysis.svelte';
import { runPeriodogramCalculation } from '$lib/utils/periodogram.js';

beforeEach(() => {
	Object.keys(mockColumns).forEach((k) => delete mockColumns[k]);
	rawDataStore.clear();
});

describe('getOutputKeys', () => {
	it('returns period/power for Lomb-Scargle periodogram', () => {
		expect(getOutputKeys({ analysis: 'periodogram', pgMethod: 'Lomb-Scargle' })).toEqual([
			'period',
			'power'
		]);
	});

	it('adds threshold for Chi-squared periodogram', () => {
		expect(getOutputKeys({ analysis: 'periodogram', pgMethod: 'Chi-squared' })).toEqual([
			'period',
			'power',
			'threshold'
		]);
	});

	it('returns fft outputs', () => {
		expect(getOutputKeys({ analysis: 'fft' })).toEqual([
			'frequency',
			'period',
			'magnitude',
			'phase'
		]);
	});

	it('returns correlogram outputs', () => {
		expect(getOutputKeys({ analysis: 'correlogram' })).toEqual(['lag', 'correlation']);
	});
});

describe('getStatKeys', () => {
	it('returns peak stats for periodogram', () => {
		// Lomb-Scargle (the default) has Baluev's family-wise peak p and its threshold power;
		// Enright has none.
		expect(getStatKeys({ analysis: 'periodogram' })).toEqual([
			'peak_period',
			'peak_power',
			'peak_pvalue',
			'threshold_power'
		]);
		expect(getStatKeys({ analysis: 'periodogram', pgMethod: 'Enright' })).toEqual([
			'peak_period',
			'peak_power'
		]);
	});

	it('adds the family-wise peak_pvalue for a Chi-squared periodogram (SPEC-9)', () => {
		expect(getStatKeys({ analysis: 'periodogram', pgMethod: 'Chi-squared' })).toEqual([
			'peak_period',
			'peak_power',
			'peak_pvalue'
		]);
	});

	it('returns fft peak stats', () => {
		expect(getStatKeys({ analysis: 'fft' })).toEqual([
			'peak_period',
			'peak_frequency',
			'peak_magnitude',
			'fisher_period',
			'fisher_g',
			'fisher_m',
			'fisher_p',
			'red_lag1',
			'red_p'
		]);
	});

	it('returns correlogram peak stats', () => {
		expect(getStatKeys({ analysis: 'correlogram' })).toEqual([
			'peak_lag',
			'peak_correlation',
			'rhythmicity_index'
		]);
	});
});

describe('rhythmicityanalysis', () => {
	const baseArgs = {
		xIN: -1,
		yIN: [],
		analysis: 'periodogram',
		pgMethod: 'Lomb-Scargle',
		periodMin: 20,
		periodMax: 28,
		periodStep: 0.5,
		pgBinSize: 0.25,
		pgAlpha: 0.05,
		fftFreqStep: 0,
		corrMaxLag: 0,
		useFixedPeriod: true,
		fixedPeriod: 24,
		nHarmonics: 1,
		Ncurves: 1,
		alpha: 0.05,
		out: {},
		preProcesses: []
	};

	it('returns invalid when inputs are missing', async () => {
		const [, valid] = await rhythmicityanalysis({ ...baseArgs });
		expect(valid).toBe(false);
	});

	it('returns invalid when data has fewer than 3 points', async () => {
		mockColumns[1] = { type: 'number', getData: () => [0, 1] };
		mockColumns[2] = { getData: () => [0.1, 0.2] };
		const [, valid] = await rhythmicityanalysis({ ...baseArgs, xIN: 1, yIN: [2] });
		expect(valid).toBe(false);
	});

	it('runs periodogram and picks peak near 24h', async () => {
		const n = 100;
		const t = Array.from({ length: n }, (_, i) => i);
		const y = t.map((ti) => Math.cos((2 * Math.PI * ti) / 24));
		mockColumns[1] = { type: 'number', getData: () => t };
		mockColumns[2] = { getData: () => y };

		const [result, valid] = await rhythmicityanalysis({
			...baseArgs,
			xIN: 1,
			yIN: [2],
			analysis: 'periodogram'
		});
		expect(valid).toBe(true);
		const r = result.y_results[2];
		expect(r.outputs.period.length).toBeGreaterThan(0);
		expect(r.outputs.power.length).toBe(r.outputs.period.length);
		expect(r.stats.peak_period).toBeCloseTo(24, 1);
		expect(r.stats.peak_power).toBeCloseTo(10, 1);
	});

	it('runs fft and populates frequency/period/magnitude/phase arrays', async () => {
		const t = Array.from({ length: 48 }, (_, i) => i);
		const y = t.map((ti) => Math.cos((2 * Math.PI * ti) / 24));
		mockColumns[1] = { type: 'number', getData: () => t };
		mockColumns[2] = { getData: () => y };

		const [result, valid] = await rhythmicityanalysis({
			...baseArgs,
			xIN: 1,
			yIN: [2],
			analysis: 'fft'
		});
		expect(valid).toBe(true);
		const r = result.y_results[2];
		expect(r.outputs.frequency).toEqual([0, 1 / 24, 1 / 12, 1 / 8]);
		expect(r.outputs.magnitude).toEqual([0, 5, 1, 0.5]);
		expect(r.outputs.phase).toEqual([0, 0.1, 0.2, 0.3]);
		// period = 1/freq (NaN for freq=0)
		expect(r.outputs.period[0]).toBeNaN();
		expect(r.outputs.period[1]).toBeCloseTo(24, 6);
		expect(r.stats.peak_frequency).toBeCloseTo(1 / 24, 6);
		expect(r.stats.peak_period).toBeCloseTo(24, 6);
		expect(r.stats.peak_magnitude).toBe(5);
	});

	it('passes the correlogram normalisation through (default per-lag pairs, opt-in biased ACF)', async () => {
		const { computeAutocorrelation } = await import('$lib/utils/correlogram.js');
		const t = Array.from({ length: 48 }, (_, i) => i);
		mockColumns[1] = { type: 'number', getData: () => t };
		mockColumns[2] = { getData: () => t.map((ti) => Math.cos((2 * Math.PI * ti) / 24)) };
		const run = (over) =>
			rhythmicityanalysis({ ...baseArgs, xIN: 1, yIN: [2], analysis: 'correlogram', ...over });
		computeAutocorrelation.mockClear();
		await run({});
		expect(computeAutocorrelation.mock.calls[0][5]).toEqual({ normalization: 'pairs' });
		computeAutocorrelation.mockClear();
		await run({ corrBiased: true });
		expect(computeAutocorrelation.mock.calls[0][5]).toEqual({ normalization: 'biased' });
	});

	it('runs correlogram and picks peak correlation away from lag 0', async () => {
		const t = Array.from({ length: 48 }, (_, i) => i);
		const y = t.map((ti) => Math.cos((2 * Math.PI * ti) / 24));
		mockColumns[1] = { type: 'number', getData: () => t };
		mockColumns[2] = { getData: () => y };

		const [result, valid] = await rhythmicityanalysis({
			...baseArgs,
			xIN: 1,
			yIN: [2],
			analysis: 'correlogram'
		});
		expect(valid).toBe(true);
		const r = result.y_results[2];
		expect(r.outputs.lag).toEqual([0, 12, 24, 36]);
		expect(r.outputs.correlation).toEqual([1, -0.2, 0.8, -0.1]);
		// The correlogram dips to -0.2 at lag 12 and comes back up: the first positive
		// lobe is lag 24, so that is the reported period (not lag 0, whose r is 1).
		expect(r.stats.peak_lag).toBe(24);
		expect(r.stats.peak_correlation).toBe(0.8);
	});

	it('passes on what the autocorrelation says about the times (a stray time, rows sorted)', async () => {
		// utils/correlogram.js ACF_WARNINGS, returned in `warnings` only when there is one: the
		// node shows them as the series' notice, before the no-peak notice when both apply.
		const { computeAutocorrelation } = await import('$lib/utils/correlogram.js');
		const limited =
			'One or more times are far from the rest, so the lags were limited. Check the time column for a mistyped value.';
		const t = Array.from({ length: 48 }, (_, i) => i);
		mockColumns[1] = { type: 'number', getData: () => t };
		mockColumns[2] = { getData: () => t.map((ti) => Math.sin(ti)) };
		const args = { ...baseArgs, xIN: 1, yIN: [2], analysis: 'correlogram' };

		computeAutocorrelation.mockReturnValueOnce({
			lags: [0, 12, 24, 36],
			correlations: [1, -0.2, 0.8, -0.1],
			dt: 12,
			warnings: [limited]
		});
		const [withPeak] = await rhythmicityanalysis(args);
		expect(withPeak.y_results[2].stats.peak_lag).toBe(24);
		expect(withPeak.y_results[2].notice).toBe(limited);
		expect(withPeak.warnings).toEqual([limited]);

		computeAutocorrelation.mockReturnValueOnce({
			lags: [0, 1, 2, 3],
			correlations: [1, 0.5, -0.2, -0.6],
			dt: 1,
			warnings: [limited]
		});
		const [noPeak] = await rhythmicityanalysis(args);
		expect(noPeak.y_results[2].notice).toBe(
			`${limited} No autocorrelation peak found: no rhythm detected in the searched lag range (1 to 3 h).`
		);

		computeAutocorrelation.mockReturnValueOnce({
			lags: [],
			correlations: [],
			dt: 1,
			warnings: [limited]
		});
		const [none] = await rhythmicityanalysis(args);
		expect(none.y_results[2].notice).toBe(limited);
	});

	it('reports no correlogram peak, and says so, when there is no genuine one', async () => {
		// A trend: the correlogram falls through zero and stays down, so there is no lobe.
		// It used to fall back to lag 1 (its largest non-zero-lag correlation).
		const { computeAutocorrelation } = await import('$lib/utils/correlogram.js');
		computeAutocorrelation.mockReturnValueOnce({
			lags: [0, 1, 2, 3],
			correlations: [1, 0.5, -0.2, -0.6],
			dt: 1
		});
		const t = Array.from({ length: 48 }, (_, i) => i);
		mockColumns[1] = { type: 'number', getData: () => t };
		mockColumns[2] = { getData: () => t.map((ti) => 0.1 * ti) };
		const [result] = await rhythmicityanalysis({
			...baseArgs,
			xIN: 1,
			yIN: [2],
			analysis: 'correlogram'
		});
		const r = result.y_results[2];
		expect(r.stats.peak_lag ?? NaN).toBeNaN();
		expect(r.stats.peak_correlation ?? NaN).toBeNaN();
		expect(r.notice).toBe(
			'No autocorrelation peak found: no rhythm detected in the searched lag range (1 to 3 h).'
		);
	});

	it('handles multiple Y inputs independently', async () => {
		const t = Array.from({ length: 48 }, (_, i) => i);
		const y1 = t.map((ti) => Math.cos((2 * Math.PI * ti) / 24));
		const y2 = t.map((ti) => Math.sin((2 * Math.PI * ti) / 24));
		mockColumns[1] = { type: 'number', getData: () => t };
		mockColumns[2] = { getData: () => y1 };
		mockColumns[3] = { getData: () => y2 };

		const [result, valid] = await rhythmicityanalysis({
			...baseArgs,
			xIN: 1,
			yIN: [2, 3],
			analysis: 'periodogram'
		});
		expect(valid).toBe(true);
		expect(result.y_results[2]).toBeDefined();
		expect(result.y_results[3]).toBeDefined();
		expect(result.outputKeys).toEqual(['period', 'power']);
		expect(result.statKeys).toEqual([
			'peak_period',
			'peak_power',
			'peak_pvalue',
			'threshold_power'
		]);
	});

	it('skips rows where x or y is NaN', async () => {
		const t = [0, 1, NaN, 3, 4, 5, 6, 7, 8, 9];
		const y = [0.1, 0.2, 0.3, NaN, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0];
		mockColumns[1] = { type: 'number', getData: () => t };
		mockColumns[2] = { getData: () => y };

		const [, valid] = await rhythmicityanalysis({
			...baseArgs,
			xIN: 1,
			yIN: [2],
			analysis: 'periodogram'
		});
		// 8 valid pairs is enough for periodogram
		expect(valid).toBe(true);
	});

	// --- Added edge cases ---

	it('returns invalid for empty input data', async () => {
		mockColumns[1] = { type: 'number', getData: () => [] };
		mockColumns[2] = { getData: () => [] };
		const [, valid] = await rhythmicityanalysis({ ...baseArgs, xIN: 1, yIN: [2] });
		expect(valid).toBe(false);
	});

	it('fails safe (no throw) when a Y column ref is missing', async () => {
		const t = Array.from({ length: 48 }, (_, i) => i);
		mockColumns[1] = { type: 'number', getData: () => t };
		// yId 999 absent → skipped, no valid Y → invalid (and must not throw)
		const [, valid] = await rhythmicityanalysis({ ...baseArgs, xIN: 1, yIN: [999] });
		expect(valid).toBe(false);
	});

	it('accepts a scalar (non-array) yIN', async () => {
		const t = Array.from({ length: 48 }, (_, i) => i);
		const y = t.map((ti) => Math.cos((2 * Math.PI * ti) / 24));
		mockColumns[1] = { type: 'number', getData: () => t };
		mockColumns[2] = { getData: () => y };
		const [result, valid] = await rhythmicityanalysis({
			...baseArgs,
			xIN: 1,
			yIN: 2,
			analysis: 'periodogram'
		});
		expect(valid).toBe(true);
		expect(result.y_results[2]).toBeDefined();
	});

	it('Chi-squared periodogram includes a threshold output array', async () => {
		const t = Array.from({ length: 48 }, (_, i) => i);
		const y = t.map((ti) => Math.cos((2 * Math.PI * ti) / 24));
		mockColumns[1] = { type: 'number', getData: () => t };
		mockColumns[2] = { getData: () => y };
		const [result, valid] = await rhythmicityanalysis({
			...baseArgs,
			xIN: 1,
			yIN: [2],
			analysis: 'periodogram',
			pgMethod: 'Chi-squared'
		});
		expect(valid).toBe(true);
		expect(result.outputKeys).toContain('threshold');
		expect(Array.isArray(result.y_results[2].outputs.threshold)).toBe(true);
	});

	it('Chi-squared peak is the largest Qp - threshold, with its family-wise p (SPEC-9)', async () => {
		// Qp rises with the period (as its threshold does): the raw maximum is the last period,
		// but only 24 h crosses its own threshold.
		runPeriodogramCalculation.mockReturnValueOnce({
			x: [20, 24, 28, 32],
			y: [40, 70, 75, 90],
			threshold: [50, 60, 80, 100],
			pvalue: [0.5, 1e-4, 0.03, 0.02],
			df: [19, 23, 27, 31]
		});
		const t = Array.from({ length: 48 }, (_, i) => i);
		mockColumns[1] = { type: 'number', getData: () => t };
		mockColumns[2] = { getData: () => t.map((ti) => Math.cos((2 * Math.PI * ti) / 24)) };
		const [result] = await rhythmicityanalysis({
			...baseArgs,
			xIN: 1,
			yIN: [2],
			analysis: 'periodogram',
			pgMethod: 'Chi-squared'
		});
		const st = result.y_results[2].stats;
		expect(st.peak_period).toBe(24);
		expect(st.peak_power).toBe(70);
		expect(st.peak_pvalue).toBeGreaterThan(0);
		expect(st.peak_pvalue).toBeLessThan(0.05);
	});

	it('Chi-squared peak below its threshold reports a family-wise p at or above alpha', async () => {
		runPeriodogramCalculation.mockReturnValueOnce({
			x: [20, 24, 28],
			y: [20, 22, 25],
			threshold: [50, 60, 70],
			pvalue: [0.6, 0.6, 0.6],
			df: [19, 23, 27]
		});
		const t = Array.from({ length: 48 }, (_, i) => i);
		mockColumns[1] = { type: 'number', getData: () => t };
		mockColumns[2] = { getData: () => t.map((ti) => Math.cos((2 * Math.PI * ti) / 24)) };
		const [result] = await rhythmicityanalysis({
			...baseArgs,
			xIN: 1,
			yIN: [2],
			analysis: 'periodogram',
			pgMethod: 'Chi-squared'
		});
		expect(result.y_results[2].stats.peak_pvalue).toBeGreaterThanOrEqual(0.05);
	});

	it('writes standalone per-key outputs without collected keys', async () => {
		const t = Array.from({ length: 48 }, (_, i) => i);
		const y = t.map((ti) => Math.cos((2 * Math.PI * ti) / 24));
		mockColumns[1] = { type: 'number', getData: () => t };
		mockColumns[2] = { getData: () => y };
		mockColumns[60] = { data: 60, type: 'number' };
		mockColumns[61] = { data: 61, type: 'number' };

		const [, valid] = await rhythmicityanalysis({
			...baseArgs,
			xIN: 1,
			yIN: [2],
			out: { '2_period': 60, '2_power': 61 },
			analysis: 'periodogram'
		});
		expect(valid).toBe(true);
		expect(rawDataStore.has(60)).toBe(true);
		expect(rawDataStore.has(61)).toBe(true);
		expect(rawDataStore.get(60).length).toBe(rawDataStore.get(61).length);
	});
});

describe('getPrimaryKeys', () => {
	it('returns period/power for periodogram', () => {
		expect(getPrimaryKeys({ analysis: 'periodogram' })).toEqual({ x: 'period', y: 'power' });
	});
	it('returns period/magnitude for fft', () => {
		expect(getPrimaryKeys({ analysis: 'fft' })).toEqual({ x: 'period', y: 'magnitude' });
	});
	it('returns lag/correlation for correlogram', () => {
		expect(getPrimaryKeys({ analysis: 'correlogram' })).toEqual({ x: 'lag', y: 'correlation' });
	});
});

describe('rhythmicityanalysis — collected mode (shared X + per-Y primary Y)', () => {
	const baseArgs = {
		xIN: -1,
		yIN: [],
		analysis: 'periodogram',
		pgMethod: 'Lomb-Scargle',
		periodMin: 20,
		periodMax: 28,
		periodStep: 0.5,
		pgBinSize: 0.25,
		pgAlpha: 0.05,
		fftFreqStep: 0,
		corrMaxLag: 0,
		useFixedPeriod: true,
		fixedPeriod: 24,
		nHarmonics: 1,
		Ncurves: 1,
		alpha: 0.05,
		out: {},
		preProcesses: []
	};

	it('writes one shared X and one Y per input (periodogram)', async () => {
		const t = Array.from({ length: 48 }, (_, i) => i);
		const y1 = t.map((ti) => Math.cos((2 * Math.PI * ti) / 24));
		const y2 = t.map((ti) => Math.sin((2 * Math.PI * ti) / 24));
		mockColumns[1] = { type: 'number', getData: () => t };
		mockColumns[2] = { getData: () => y1 };
		mockColumns[3] = { getData: () => y2 };
		// Pre-create collected-mode output columns
		mockColumns[100] = { data: 100, type: 'number' };
		mockColumns[101] = { data: 101, type: 'number' };
		mockColumns[102] = { data: 102, type: 'number' };

		const [, valid] = await rhythmicityanalysis({
			...baseArgs,
			xIN: 1,
			yIN: [2, 3],
			out: { rhythmicityx: 100, rhythmicityy_2: 101, rhythmicityy_3: 102 },
			analysis: 'periodogram'
		});
		expect(valid).toBe(true);
		// shared X is the periodogram period array
		const xData = rawDataStore.get(100);
		expect(Array.isArray(xData)).toBe(true);
		expect(xData[0]).toBeCloseTo(20, 6);
		// per-Y Y is the power array
		expect(rawDataStore.has(101)).toBe(true);
		expect(rawDataStore.has(102)).toBe(true);
		expect(rawDataStore.get(101).length).toBe(xData.length);
		// collected-mode writes DO NOT write any per-Y per-key columns
		expect(rawDataStore.size).toBe(3);
	});

	it('writes period (not frequency) as shared X for fft', async () => {
		const t = Array.from({ length: 48 }, (_, i) => i);
		const y = t.map((ti) => Math.cos((2 * Math.PI * ti) / 24));
		mockColumns[1] = { type: 'number', getData: () => t };
		mockColumns[2] = { getData: () => y };
		mockColumns[100] = { data: 100, type: 'number' };
		mockColumns[101] = { data: 101, type: 'number' };

		const [, valid] = await rhythmicityanalysis({
			...baseArgs,
			xIN: 1,
			yIN: [2],
			out: { rhythmicityx: 100, rhythmicityy_2: 101 },
			analysis: 'fft'
		});
		expect(valid).toBe(true);
		const xData = rawDataStore.get(100);
		// frequencies [0, 1/24, 1/12, 1/8] → periods [NaN, 24, 12, 8]
		expect(xData[0]).toBeNaN();
		expect(xData[1]).toBeCloseTo(24, 6);
		// Y is the magnitude array [0, 5, 1, 0.5]
		expect(rawDataStore.get(101)).toEqual([0, 5, 1, 0.5]);
	});

	it('writes lag/correlation as shared X + per-Y for correlogram', async () => {
		const t = Array.from({ length: 48 }, (_, i) => i);
		const y = t.map((ti) => Math.cos((2 * Math.PI * ti) / 24));
		mockColumns[1] = { type: 'number', getData: () => t };
		mockColumns[2] = { getData: () => y };
		mockColumns[100] = { data: 100, type: 'number' };
		mockColumns[101] = { data: 101, type: 'number' };

		const [, valid] = await rhythmicityanalysis({
			...baseArgs,
			xIN: 1,
			yIN: [2],
			out: { rhythmicityx: 100, rhythmicityy_2: 101 },
			analysis: 'correlogram'
		});
		expect(valid).toBe(true);
		expect(rawDataStore.get(100)).toEqual([0, 12, 24, 36]);
		expect(rawDataStore.get(101)).toEqual([1, -0.2, 0.8, -0.1]);
	});

	it('writes both standalone and collected keys when both are present', async () => {
		const t = Array.from({ length: 48 }, (_, i) => i);
		const y = t.map((ti) => Math.cos((2 * Math.PI * ti) / 24));
		mockColumns[1] = { type: 'number', getData: () => t };
		mockColumns[2] = { getData: () => y };
		mockColumns[50] = { data: 50, type: 'number' };
		mockColumns[51] = { data: 51, type: 'number' };
		mockColumns[100] = { data: 100, type: 'number' };
		mockColumns[101] = { data: 101, type: 'number' };

		const [, valid] = await rhythmicityanalysis({
			...baseArgs,
			xIN: 1,
			yIN: [2],
			out: {
				'2_period': 50,
				'2_power': 51,
				rhythmicityx: 100,
				rhythmicityy_2: 101
			},
			analysis: 'periodogram'
		});
		expect(valid).toBe(true);
		// All four columns got written
		expect(rawDataStore.has(50)).toBe(true);
		expect(rawDataStore.has(51)).toBe(true);
		expect(rawDataStore.has(100)).toBe(true);
		expect(rawDataStore.has(101)).toBe(true);
	});

	it('writes stat_* metric ports with one value per y, in yIN order', async () => {
		const n = 100;
		const t = Array.from({ length: n }, (_, i) => i);
		mockColumns[1] = { type: 'number', getData: () => t };
		mockColumns[2] = { getData: () => t.map((ti) => Math.cos((2 * Math.PI * ti) / 24)) };
		mockColumns[3] = { getData: () => t.map((ti) => Math.cos((2 * Math.PI * ti) / 20)) };
		mockColumns[60] = { data: 60, type: 'number' };
		mockColumns[61] = { data: 61, type: 'number' };

		const [result, valid] = await rhythmicityanalysis({
			...baseArgs,
			xIN: 1,
			yIN: [2, 3],
			analysis: 'periodogram',
			out: { stat_peak_period: 60, stat_peak_power: 61 }
		});

		expect(valid).toBe(true);
		const periods = rawDataStore.get(60);
		const powers = rawDataStore.get(61);
		expect(periods).toHaveLength(2);
		expect(powers).toHaveLength(2);
		// The mocked periodogram always peaks at 24 with power 10.
		expect(periods[0]).toBeCloseTo(24, 6);
		expect(powers[0]).toBeCloseTo(10, 6);
		// Values match the per-y stats shown in the editor panel, in yIN order.
		expect(periods[0]).toBe(result.y_results[2].stats.peak_period);
		expect(periods[1]).toBe(result.y_results[3].stats.peak_period);
		expect(powers[1]).toBe(result.y_results[3].stats.peak_power);
	});
});
