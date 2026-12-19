// @ts-nocheck
// The Cosinor node's "Allow for autocorrelated errors (AR(1))" option (TODO A19): with a fixed
// period it fits utils/cosinorAR1.js instead of the ordinary cosinor, its MESOR, amplitude,
// acrophase, CIs and p-value ports then carry the AR(1) fit's numbers, and four ports of its
// own appear (ar1_phi, ar1_phi_se, loglik, aic). Off, which every saved session is, nothing
// changes. Like Cosinor.pvalue.test.js this does not mock the maths.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockColumns, rawData } = vi.hoisted(() => ({
	mockColumns: {},
	rawData: new Map()
}));
vi.mock('$lib/core/core.svelte', () => ({
	core: { rawData },
	appConsts: { processMap: new Map() }
}));
vi.mock('$lib/core/Column.svelte', () => ({ getColumnById: (id) => mockColumns[id] }));
vi.mock('$lib/components/inputs/NumberWithUnits.svelte', () => ({ default: {} }));
vi.mock('$lib/components/inputs/AttributeSelect.svelte', () => ({ default: {} }));

import { cosinor, cosinorAR1OutKeys, cosinorParamOutKeys, definition } from './Cosinor.svelte';
import { fitCosinorFixed } from '$lib/utils/cosinor.js';
import { fitCosinorAR1 } from '$lib/utils/cosinorAR1.js';

const N = 240;
const t = Array.from({ length: N }, (_, i) => i);
// A 24 h rhythm plus a deterministic, strongly autocorrelated wander (a slow random-looking
// sum of incommensurate sines) so the residuals are far from independent.
const wander = t.map(
	(h) => 3 * Math.sin(h * 0.11) + 2 * Math.sin(h * 0.037 + 1) + Math.sin(h * 0.7)
);
const y = t.map((h, i) => 50 + 10 * Math.cos((2 * Math.PI * (h - 6)) / 24) + wander[i]);

const OUT_IDS = {
	cosinorx: 50,
	cosinory_2: 51,
	period: 60,
	mesor: 61,
	amplitude: 62,
	acrophase: 63,
	amplitude_ciLow: 64,
	amplitude_ciHigh: 65,
	acrophase_ciLow: 66,
	acrophase_ciHigh: 67,
	rsquared: 68,
	pvalue: 69,
	perm_pvalue: 70,
	bathyphase: 71,
	phase_angle: 72,
	ar1_phi: 80,
	ar1_phi_se: 81,
	loglik: 82,
	aic: 83
};

const args = (over) => ({
	xIN: 1,
	yIN: [2],
	Ncurves: 1,
	outputX: -1,
	out: { ...OUT_IDS },
	useFixedPeriod: true,
	fixedPeriod: 24,
	nHarmonics: 1,
	alpha: 0.05,
	referenceHrs: 0,
	permuteTest: false,
	preProcesses: [],
	...over
});
const port = (key) => rawData.get(OUT_IDS[key]);

beforeEach(() => {
	rawData.clear();
	Object.keys(mockColumns).forEach((k) => delete mockColumns[k]);
	mockColumns[1] = { type: 'number', getData: () => t, hoursSinceStart: t };
	mockColumns[2] = { getData: () => y };
	for (const id of Object.values(OUT_IDS)) {
		mockColumns[id] = { getData: () => rawData.get(id) ?? [] };
	}
});

describe('cosinorAR1OutKeys', () => {
	it('has the four AR(1) ports only with a fixed period and the option on', () => {
		const keys = ['ar1_phi', 'ar1_phi_se', 'loglik', 'aic'];
		expect(cosinorAR1OutKeys({ useFixedPeriod: true, ar1Errors: true })).toEqual(keys);
		expect(cosinorAR1OutKeys({ useFixedPeriod: true, ar1Errors: false })).toEqual([]);
		expect(cosinorAR1OutKeys({ useFixedPeriod: false, ar1Errors: true })).toEqual([]);
		expect(cosinorParamOutKeys({ useFixedPeriod: true, ar1Errors: true })).toEqual(keys);
		expect(definition.outputShapingArgs).toContain('ar1Errors');
	});

	it('defaults off, so saved sessions and new nodes fit the ordinary cosinor', () => {
		expect(definition.defaults.get('ar1Errors').val).toBe(false);
	});
});

describe('Cosinor with AR(1) errors', () => {
	it('off: the ordinary cosinor, and no AR(1) ports are written', async () => {
		const [, valid] = await cosinor(args());
		expect(valid).toBe(true);
		const ols = fitCosinorFixed(t, y, 24, 1, 0.05);
		expect(port('pvalue')[0]).toBe(ols.pF);
		expect(port('amplitude_ciHigh')[0]).toBe(ols.harmonics[0].CI_A[1]);
		for (const k of ['ar1_phi', 'ar1_phi_se', 'loglik', 'aic']) expect(port(k)).toBeUndefined();
	});

	it('on: the AR(1) fit feeds the main ports and its own', async () => {
		const [result, valid] = await cosinor(args({ ar1Errors: true }));
		expect(valid).toBe(true);
		const ar = fitCosinorAR1(t, y, 24, 1, 0.05);
		expect(port('ar1_phi')[0]).toBe(ar.ar1.phi);
		expect(port('ar1_phi_se')[0]).toBe(ar.ar1.SE_phi);
		expect(port('loglik')[0]).toBe(ar.ar1.logLik);
		expect(port('aic')[0]).toBe(ar.ar1.aic);
		expect(port('pvalue')[0]).toBe(ar.pF);
		expect(port('mesor')[0]).toBe(ar.M);
		expect(port('amplitude')[0]).toBe(ar.harmonics[0].amplitude);
		expect(port('amplitude_ciLow')[0]).toBe(ar.harmonics[0].CI_A[0]);
		// The residuals here are a smooth wander: strongly autocorrelated. (Whether the limits
		// widen depends on the noise; on AR(1) noise they do: utils/cosinorAR1.test.js.)
		expect(ar.ar1.phi).toBeGreaterThan(0.5);
		// The F-test independence warning is not given: the p already allows for it.
		expect(result.warnings.some((w) => /F-test p-value/.test(w))).toBe(false);
	});

	it('off, with autocorrelated residuals: the warning names the AR(1) option', async () => {
		const [result] = await cosinor(args());
		const w = result.warnings.find((s) => /F-test p-value/.test(s));
		expect(w).toMatch(/Allow for autocorrelated errors \(AR\(1\)\)/);
	});

	it('a refused fit says why and leaves the metrics blank', async () => {
		const dup = [...t];
		dup[10] = dup[9];
		mockColumns[1] = { type: 'number', getData: () => dup, hoursSinceStart: dup };
		const [result, valid] = await cosinor(args({ ar1Errors: true }));
		expect(valid).toBe(false);
		expect(result.warnings.some((s) => /AR\(1\) cosinor for .* was not fitted/.test(s))).toBe(true);
	});

	it('free period: the option is ignored, with a note', async () => {
		const [result] = await cosinor(args({ useFixedPeriod: false, ar1Errors: true }));
		expect(result.warnings.some((s) => /needs a fixed period/.test(s))).toBe(true);
		expect(port('ar1_phi')).toBeUndefined();
	});
});
