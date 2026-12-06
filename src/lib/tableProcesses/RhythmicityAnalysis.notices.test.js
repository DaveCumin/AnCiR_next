// What the Rhythmicity Analysis node says about its FFT input and its chi-squared alpha, on
// the REAL compute (the same texts are pinned for the Python and R ports in
// tools/test_rhythmicity_alpha_warning.py and tools/test_fft_gap_notice.py):
//  - C3: the FFT fills a run of up to 3 missing samples by linear interpolation (fft.js
//    FFT_GAP_RULE) and refuses a longer gap; both are on the node, never silent.
//  - U27: a chi-squared alpha outside (0, 1) is named, as the Lomb-Scargle and FFT ones are.
import { describe, it, expect, vi } from 'vitest';

const { mockColumns, core } = vi.hoisted(() => ({ mockColumns: {}, core: { rawData: new Map() } }));
vi.mock('$lib/core/core.svelte', () => ({ core, appConsts: { processMap: new Map() } }));
vi.mock('$lib/core/core.svelte.js', () => ({ core, appConsts: { processMap: new Map() } }));
vi.mock('$lib/core/Column.svelte', () => ({
	Column: class {},
	getColumnById: (id) => mockColumns[id],
	removeColumn: vi.fn()
}));
vi.mock('$lib/components/inputs/NumberWithUnits.svelte', () => ({ default: {} }));
vi.mock('$lib/components/inputs/AttributeSelect.svelte', () => ({ default: {} }));
vi.mock('$lib/components/inputs/StoreValueButton.svelte', () => ({ default: {} }));
vi.mock('$lib/components/LoadingSpinner.svelte', () => ({ default: {} }));

import { rhythmicityanalysis, rhythmicityAlphaWarning } from './RhythmicityAnalysis.svelte';
import { periodogramPeakIndex } from '$lib/utils/periodogramPeak.js';

// 10 days at 0.25 h: a 24 h and a weaker 7 h rhythm, deterministic, with the rows in `drop`
// blank (their value missing, as an empty cell imports).
function wire(drop = []) {
	const t = Array.from({ length: 960 }, (_, i) => i * 0.25);
	const y = t.map(
		(ti, i) =>
			Math.sin((2 * Math.PI * ti) / 24) +
			0.4 * Math.sin((2 * Math.PI * ti) / 7) +
			0.3 * (((i * 7919) % 13) / 13 - 0.5)
	);
	for (const i of drop) y[i] = NaN;
	mockColumns[1] = { type: 'number', getData: () => t };
	mockColumns[2] = { type: 'number', getData: () => y };
}

const FFT = {
	xIN: 1,
	yIN: [2],
	analysis: 'fft',
	fftFreqStep: 0,
	fftAlpha: 0.05,
	fftBackground: 'white',
	out: {}
};
const CHI = {
	xIN: 1,
	yIN: [2],
	analysis: 'periodogram',
	pgMethod: 'Chi-squared',
	periodMin: 4,
	periodMax: 30,
	periodStep: 0.25,
	pgBinSize: 0.25,
	pgAlpha: 0.05,
	out: {}
};

describe('Rhythmicity Analysis FFT: gaps are said, not filled silently (C3)', () => {
	it('a complete record has no notice', async () => {
		wire();
		const [res] = await rhythmicityanalysis(FFT);
		expect(res.y_results[2].notice).toBe('');
		expect(res.warnings).toEqual([]);
	});

	it('interpolated samples are named on the node, with the grid and the longest run', async () => {
		wire([100, 101, 500]);
		const [res] = await rhythmicityanalysis(FFT);
		const text =
			'3 missing samples were filled by linear interpolation on the 0.25 h grid (longest run 2).';
		expect(res.y_results[2].notice).toBe(text);
		expect(res.warnings).toEqual([text]);
		// The spectrum is still computed.
		expect(res.y_results[2].outputs.magnitude.length).toBeGreaterThan(0);
		expect(res.y_results[2].stats.peak_period).toBeCloseTo(24, 0);

		wire([300]);
		const [one] = await rhythmicityanalysis(FFT);
		expect(one.warnings).toEqual([
			'1 missing sample was filled by linear interpolation on the 0.25 h grid (longest run 1).'
		]);
	});

	it('the red-noise notes follow the gap notice', async () => {
		// 24 hourly samples, one blank: interpolated, and too few for a precise lag-1.
		const t = Array.from({ length: 24 }, (_, i) => i);
		const y = t.map((ti) => Math.sin((2 * Math.PI * ti) / 8) + 0.1 * ((ti * 7) % 5));
		y[10] = NaN;
		mockColumns[1] = { type: 'number', getData: () => t };
		mockColumns[2] = { type: 'number', getData: () => y };
		const [res] = await rhythmicityanalysis({ ...FFT, fftBackground: 'red' });
		expect(res.warnings).toEqual([
			'1 missing sample was filled by linear interpolation on the 1 h grid (longest run 1). ' +
				'Only 24 samples: the lag-1 autocorrelation is imprecise (standard error about 0.20).'
		]);
	});

	it('a gap longer than 3 samples is refused, and the node says why', async () => {
		wire([200, 201, 202, 203]);
		const [res] = await rhythmicityanalysis(FFT);
		expect(res.y_results[2].outputs.magnitude).toEqual([]);
		expect(res.warnings).toHaveLength(1);
		expect(res.warnings[0]).toMatch(
			/^No FFT: the record has a gap of 1 h \(4 missing samples at the 0\.25 h interval\)/
		);
	});
});

describe('Rhythmicity Analysis chi-squared alpha (U27)', () => {
	const MSG = (a) =>
		`Alpha ${a} is outside (0, 1) for Chi-squared, so threshold is not a significance level ` +
		'and peak_period is the period of largest power, not of largest power above threshold.';

	it('names an alpha outside (0, 1), and only for chi-squared', () => {
		expect(rhythmicityAlphaWarning(CHI)).toBe('');
		expect(rhythmicityAlphaWarning({ ...CHI, pgAlpha: 0.7 })).toBe('');
		expect(rhythmicityAlphaWarning({ ...CHI, pgAlpha: 0.9999 })).toBe('');
		expect(rhythmicityAlphaWarning({ ...CHI, pgAlpha: undefined })).toBe('');
		for (const a of [0, 1, 1.5, -0.1]) {
			expect(rhythmicityAlphaWarning({ ...CHI, pgAlpha: a })).toBe(MSG(a));
		}
		// Enright has no significance level, so no range.
		expect(rhythmicityAlphaWarning({ ...CHI, pgMethod: 'Enright', pgAlpha: 1.5 })).toBe('');
	});

	it('on the node: listed once, and what it says is what the outputs show', async () => {
		wire();
		const [ok] = await rhythmicityanalysis(CHI);
		expect(ok.warnings.some((w) => /^Alpha /.test(w))).toBe(false);
		const okThr = ok.y_results[2].outputs.threshold.filter(Number.isFinite);
		expect(okThr.length).toBeGreaterThan(0);
		expect(okThr.every((v) => v > 0)).toBe(true);

		const [bad] = await rhythmicityanalysis({ ...CHI, pgAlpha: 1.5 });
		expect(bad.warnings.filter((w) => /^Alpha /.test(w))).toEqual([MSG(1.5)]);
		const r = bad.y_results[2];
		expect(r.outputs.threshold.some(Number.isFinite)).toBe(false);
		// peak_period is the largest power.
		const i = periodogramPeakIndex({ x: r.outputs.period, y: r.outputs.power });
		expect(r.stats.peak_period).toBe(r.outputs.period[i]);
	});
});
