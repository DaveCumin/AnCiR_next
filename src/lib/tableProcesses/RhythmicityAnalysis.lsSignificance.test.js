// The Rhythmicity Analysis node's Lomb-Scargle significance (utils/lombScargleSignificance.js),
// on the REAL periodogram compute: the white-noise threshold power at pgAlpha (Baluev 2008)
// agrees with the peak's family-wise p, and the red-noise background (REDFIT; a new node's
// default) adds its arrays and the peak's per-period p.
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

import {
	rhythmicityanalysis,
	getOutputKeys,
	getStatKeys,
	definition,
	rhythmicityAlphaWarning
} from './RhythmicityAnalysis.svelte';
import { lombScargleFamilywiseP } from '$lib/utils/periodogramPeak.js';

function mulberry32(seed) {
	return () => {
		seed |= 0;
		seed = (seed + 0x6d2b79f5) | 0;
		let v = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		v = (v + Math.imul(v ^ (v >>> 7), 61 | v)) ^ v;
		return ((v ^ (v >>> 14)) >>> 0) / 4294967296;
	};
}
function normal(rng) {
	const u = Math.max(rng(), 1e-12);
	const v = rng();
	return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

// 10 days at 0.25 h: a 24 h rhythm of amplitude `amp` in AR(1) noise (tau 1 h).
function wire(amp, seed) {
	const rng = mulberry32(seed);
	const t = Array.from({ length: 960 }, (_, i) => i * 0.25);
	const a = Math.exp(-0.25);
	let e = normal(rng);
	const y = t.map((ti) => {
		e = a * e + Math.sqrt(1 - a * a) * normal(rng);
		return amp * Math.sin((2 * Math.PI * ti) / 24) + e;
	});
	mockColumns[1] = { type: 'number', getData: () => t };
	mockColumns[2] = { type: 'number', getData: () => y };
}

const ARGS = {
	xIN: 1,
	yIN: [2],
	analysis: 'periodogram',
	pgMethod: 'Lomb-Scargle',
	periodMin: 16,
	periodMax: 32,
	periodStep: 0.1,
	pgBinSize: 0.25,
	pgAlpha: 0.05,
	pgBackground: 'white',
	out: {}
};

describe('Rhythmicity Analysis: Lomb-Scargle significance', () => {
	it('background is an output-shaping arg: red adds the background arrays and the red stats', () => {
		expect(definition.outputShapingArgs).toContain('pgBackground');
		expect(getOutputKeys(ARGS)).toEqual(['period', 'power']);
		expect(getOutputKeys({ ...ARGS, pgBackground: 'red' })).toEqual([
			'period',
			'power',
			'red_background',
			'red_level'
		]);
		expect(getStatKeys({ ...ARGS, pgBackground: 'red' })).toEqual([
			'peak_period',
			'peak_power',
			'peak_pvalue',
			'threshold_power',
			'red_tau',
			'red_lag1',
			'red_p'
		]);
		// Only Lomb-Scargle has a background.
		expect(getOutputKeys({ ...ARGS, pgMethod: 'Chi-squared', pgBackground: 'red' })).toEqual([
			'period',
			'power',
			'threshold'
		]);
		expect(getStatKeys({ ...ARGS, pgMethod: 'Enright', pgBackground: 'red' })).toEqual([
			'peak_period',
			'peak_power'
		]);
	});

	it('threshold_power is where the family-wise p crosses alpha', async () => {
		for (const [amp, seed] of [
			[0.15, 1],
			[0.3, 2],
			[1, 3]
		]) {
			wire(amp, seed);
			for (const alpha of [0.01, 0.05, 0.2]) {
				const [res] = await rhythmicityanalysis({ ...ARGS, pgAlpha: alpha });
				const s = res.y_results[2].stats;
				expect(s.threshold_power).toBeGreaterThan(0);
				expect(s.peak_power > s.threshold_power).toBe(s.peak_pvalue < alpha);
				// The threshold's own p is alpha (n 960, the record's time spread, band from 16 h).
				const t = mockColumns[1].getData();
				const mean = t.reduce((a, b) => a + b, 0) / t.length;
				const v = t.reduce((a, b) => a + (b - mean) ** 2, 0) / t.length;
				expect(lombScargleFamilywiseP(s.threshold_power, 960, v, 1 / 16)).toBeCloseTo(alpha, 9);
			}
		}
	});

	it('alpha above 0.5 leaves threshold_power blank', async () => {
		wire(1, 4);
		const [res] = await rhythmicityanalysis({ ...ARGS, pgAlpha: 0.6 });
		expect(res.y_results[2].stats.threshold_power).toBeNaN();
	});

	it('red noise: arrays on the period grid, tau near the truth, p agrees with the curve', async () => {
		wire(0.8, 5);
		const [res, valid] = await rhythmicityanalysis({ ...ARGS, pgBackground: 'red' });
		expect(valid).toBe(true);
		const r = res.y_results[2];
		const n = r.outputs.period.length;
		expect(r.outputs.red_background).toHaveLength(n);
		expect(r.outputs.red_level).toHaveLength(n);
		r.outputs.red_level.forEach((v, i) =>
			expect(v).toBeCloseTo(r.outputs.red_background[i] * -Math.log(0.05), 12)
		);
		// The record's persistence: 1 h of AR(1) noise plus a rhythm, so a little longer.
		expect(r.stats.red_tau).toBeGreaterThan(0.7);
		expect(r.stats.red_tau).toBeLessThan(2);
		expect(r.stats.red_lag1).toBeCloseTo(Math.exp(-0.25 / r.stats.red_tau), 12);
		const i = r.outputs.period.indexOf(r.stats.peak_period);
		expect(r.stats.red_p).toBeCloseTo(
			Math.exp(-r.stats.peak_power / r.outputs.red_background[i]),
			12
		);
		expect(r.stats.peak_power > r.outputs.red_level[i]).toBe(r.stats.red_p < 0.05);
		// The white-noise p is still reported, unchanged by the background.
		const [white] = await rhythmicityanalysis({ ...ARGS });
		expect(r.stats.peak_pvalue).toBe(white.y_results[2].stats.peak_pvalue);
		expect(r.stats.threshold_power).toBe(white.y_results[2].stats.threshold_power);
	});

	it('negative persistence falls back to white noise with a note', async () => {
		const rng = mulberry32(6);
		const t = Array.from({ length: 400 }, (_, i) => i);
		let e = 0;
		const y = t.map(() => (e = -0.6 * e + normal(rng)));
		mockColumns[1] = { type: 'number', getData: () => t };
		mockColumns[2] = { type: 'number', getData: () => y };
		const [res] = await rhythmicityanalysis({
			...ARGS,
			periodMin: 3,
			periodMax: 30,
			pgBackground: 'red'
		});
		const r = res.y_results[2];
		expect(r.stats.red_lag1).toBe(0);
		expect(r.stats.red_tau).toBeNaN();
		expect(r.notice).toMatch(/no positive persistence/);
		for (const b of r.outputs.red_background) expect(Math.abs(b - 1)).toBeLessThan(0.05);
	});

	it('too few points: no background, and the note says why', async () => {
		mockColumns[1] = { type: 'number', getData: () => [0, 1, 2, 3, 4, 5, 6, 7] };
		mockColumns[2] = { type: 'number', getData: () => [1, 3, 2, 5, 1, 4, 2, 6] };
		const [res] = await rhythmicityanalysis({
			...ARGS,
			periodMin: 2,
			periodMax: 6,
			periodStep: 0.5,
			pgBackground: 'red'
		});
		const r = res.y_results[2];
		expect(r.outputs.red_background.every(Number.isNaN)).toBe(true);
		expect(r.stats.red_p).toBeNaN();
		expect(r.notice).toMatch(/at least 10 points/);
	});

	it('an alpha outside the accepted range keeps its fallback and is named in a node warning', async () => {
		expect(rhythmicityAlphaWarning(ARGS)).toBe('');
		expect(rhythmicityAlphaWarning({ ...ARGS, pgAlpha: 0.5 })).toBe('');
		expect(rhythmicityAlphaWarning({ ...ARGS, pgAlpha: undefined })).toBe('');
		expect(rhythmicityAlphaWarning({ ...ARGS, pgAlpha: 0.7 })).toBe(
			'Alpha 0.7 is outside (0, 0.5] for Lomb-Scargle, so threshold_power is blank.'
		);
		expect(rhythmicityAlphaWarning({ ...ARGS, pgAlpha: 0, pgBackground: 'red' })).toBe(
			'Alpha 0 is outside (0, 0.5] for Lomb-Scargle, so threshold_power and red_level are blank.'
		);
		// Chi-squared and Enright do not use the Lomb-Scargle range.
		expect(rhythmicityAlphaWarning({ ...ARGS, pgMethod: 'Chi-squared', pgAlpha: 0.7 })).toBe('');
		const fft = { ...ARGS, analysis: 'fft', fftAlpha: 0.05 };
		expect(rhythmicityAlphaWarning(fft)).toBe('');
		expect(rhythmicityAlphaWarning({ ...fft, fftAlpha: 0.9 })).toBe('');
		expect(rhythmicityAlphaWarning({ ...fft, fftAlpha: 1.5 })).toBe(
			'Alpha 1.5 is outside (0, 1), so the FFT significance tests (fisher_p, red_p) use 0.05.'
		);
		expect(rhythmicityAlphaWarning({ ...fft, fftAlpha: -0.1 })).toMatch(/^Alpha -0.1 is outside/);

		// On the node: the warning is listed once, and the fallback itself is unchanged.
		wire(0.5, 11);
		const [ls] = await rhythmicityanalysis({ ...ARGS, pgAlpha: 0.7 });
		expect(ls.warnings).toContain(
			'Alpha 0.7 is outside (0, 0.5] for Lomb-Scargle, so threshold_power is blank.'
		);
		expect(ls.y_results[2].stats.threshold_power).toBeNaN();
		const [lsOk] = await rhythmicityanalysis(ARGS);
		expect(lsOk.warnings.some((w) => /^Alpha /.test(w))).toBe(false);

		const fftArgs = { ...ARGS, analysis: 'fft', fftFreqStep: 0, fftBackground: 'white' };
		const [bad] = await rhythmicityanalysis({ ...fftArgs, fftAlpha: 1.5 });
		const [at05] = await rhythmicityanalysis({ ...fftArgs, fftAlpha: 0.05 });
		expect(bad.warnings.filter((w) => /^Alpha /.test(w))).toEqual([
			'Alpha 1.5 is outside (0, 1), so the FFT significance tests (fisher_p, red_p) use 0.05.'
		]);
		expect(bad.y_results[2].stats.fisher_p).toBe(at05.y_results[2].stats.fisher_p);
		expect(at05.warnings.some((w) => /^Alpha /.test(w))).toBe(false);
	});
});
