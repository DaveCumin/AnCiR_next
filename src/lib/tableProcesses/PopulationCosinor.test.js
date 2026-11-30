import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockColumns = {};
const mockCore = { rawData: { set: vi.fn() }, tableProcesses: [] };
vi.mock('$lib/core/core.svelte', () => ({ core: mockCore }));
vi.mock('$lib/core/core.svelte.js', () => ({ core: mockCore }));
vi.mock('$lib/core/Column.svelte', () => ({ getColumnById: (id) => mockColumns[id] }));

const { populationcosinor, populationCosinorSentence, acrophaseIsClockTime, SMALL_K } =
	await import('./PopulationCosinor.svelte');

function mkCol(id, data) {
	mockColumns[id] = { id, name: `c${id}`, type: 'number', getData: () => data };
	return id;
}

// The ten individuals of the R cross-check in utils/populationCosinor.test.js.
const MESOR = [10.2, 11.5, 9.8, 10.9, 12.1, 10.4, 9.5, 11.0, 10.7, 11.8];
const AMP = [3.1, 2.4, 3.8, 2.9, 3.3, 1.9, 2.7, 3.5, 2.2, 3.0];
const ACRO = [14.2, 15.1, 13.0, 16.4, 14.8, 12.5, 15.9, 13.6, 17.2, 14.0];

const args = (over) => ({
	mesorIN: 1,
	amplitudeIN: 2,
	acrophaseIN: 3,
	periodIN: -1,
	unit: 'hours',
	period: 24,
	alpha: 0.05,
	out: {},
	...over
});

beforeEach(() => {
	Object.keys(mockColumns).forEach((k) => delete mockColumns[k]);
	mockCore.tableProcesses = [];
	mkCol(1, MESOR);
	mkCol(2, AMP);
	mkCol(3, ACRO);
});

describe('PopulationCosinor node', () => {
	it('computes the population rhythm from per-individual columns', () => {
		const [res, valid] = populationcosinor(args());
		expect(valid).toBe(true);
		expect(res.k).toBe(10);
		expect(res.F).toBeCloseTo(92.5504115100866, 9);
		expect(res.amplitude).toBeCloseTo(2.70324414281044, 12);
		expect(res.warnings).toEqual([]);
	});

	it('is not valid until an amplitude and an acrophase are wired', () => {
		expect(populationcosinor(args({ amplitudeIN: -1 }))).toEqual([null, false]);
		expect(populationcosinor(args({ acrophaseIN: -1 }))).toEqual([null, false]);
	});

	it('works without a MESOR column and says nothing about a MESOR', () => {
		const [res, valid] = populationcosinor(args({ mesorIN: -1 }));
		expect(valid).toBe(true);
		expect(res.mesor).toBeNaN();
		expect(populationCosinorSentence(res)).not.toMatch(/MESOR/);
	});

	it('refuses fewer than 3 complete individuals, with the count', () => {
		mkCol(2, [3, 2, null, 4]);
		mkCol(3, [14, '', 13, 15]);
		mkCol(1, [10, 11, 12, 13]);
		const [res, valid] = populationcosinor(args());
		expect(valid).toBe(false);
		expect(res.warnings).toHaveLength(1);
		expect(res.warnings[0]).toMatch(/at least 3 individuals/);
		expect(res.warnings[0]).toMatch(/2 of 4 rows are complete/);
	});

	it('counts individuals dropped for a missing value', () => {
		mkCol(1, [...MESOR, null, 10]);
		mkCol(2, [...AMP, 3, 3]);
		mkCol(3, [...ACRO, 14, NaN]);
		const [res] = populationcosinor(args());
		expect(res.k).toBe(10);
		expect(res.warnings.some((w) => /2 individuals of 12 left out/.test(w))).toBe(true);
	});

	it('warns when the wired periods differ, and not when they agree', () => {
		mkCol(
			4,
			AMP.map(() => 24)
		);
		expect(populationcosinor(args({ periodIN: 4 }))[0].warnings).toEqual([]);
		mkCol(
			4,
			AMP.map((_, i) => (i < 5 ? 24 : 24.8))
		);
		const [res] = populationcosinor(args({ periodIN: 4 }));
		expect(res.warnings.some((w) => /different periods \(24 to 24.8\)/.test(w))).toBe(true);
	});

	it('reads the upstream Cosinor: free period, or a fixed period that disagrees', () => {
		const cosinor = (a) => ({ name: 'Cosinor', args: { out: { acrophase: 3 }, ...a } });
		mockCore.tableProcesses = [cosinor({ useFixedPeriod: false })];
		expect(populationcosinor(args())[0].warnings.join(' ')).toMatch(/free period/);
		mockCore.tableProcesses = [cosinor({ useFixedPeriod: true, fixedPeriod: 25 })];
		expect(populationcosinor(args())[0].warnings.join(' ')).toMatch(
			/fixed period of 25, but the period here is 24/
		);
		mockCore.tableProcesses = [cosinor({ useFixedPeriod: true, fixedPeriod: 24 })];
		expect(populationcosinor(args())[0].warnings).toEqual([]);
	});

	it('says so when the confidence region includes zero amplitude', () => {
		mkCol(2, [3, 3.1, 2.9, 3, 3.2, 2.8]);
		mkCol(3, [0, 4, 8, 12, 16, 20.5]);
		const [res, valid] = populationcosinor(args({ mesorIN: -1 }));
		expect(valid).toBe(true);
		expect(res.coversPole).toBe(true);
		expect(res.warnings.some((w) => /includes zero amplitude/.test(w))).toBe(true);
		const text = populationCosinorSentence(res);
		expect(text).toMatch(/no lower limit, upper limit/);
		expect(text).toMatch(/\(no 95% CI\)/);
	});

	it('notes a small sample below SMALL_K individuals', () => {
		mkCol(2, [3, 2.5, 3.5, 3.1]);
		mkCol(3, [14, 15, 13, 14.5]);
		const [res] = populationcosinor(args({ mesorIN: -1 }));
		expect(SMALL_K).toBe(6);
		expect(res.warnings.some((w) => /Only 4 individuals/.test(w))).toBe(true);
		expect(res.warnings.some((w) => /2 denominator degrees of freedom/.test(w))).toBe(true);
	});

	it('explains identical acrophases (no spread across the mean vector)', () => {
		mkCol(
			3,
			ACRO.map(() => 14)
		);
		const [res, valid] = populationcosinor(args());
		expect(valid).toBe(true);
		expect(res.acrophase).toBeCloseTo(14, 10);
		expect(res.warnings.some((w) => /all lie on one line/.test(w))).toBe(true);
		expect(populationCosinorSentence(res)).toMatch(/zero-amplitude test not computed\.$/);
	});

	it('flags acrophases that cannot be in the chosen unit', () => {
		const [res] = populationcosinor(args({ unit: 'radians' }));
		expect(res.warnings.some((w) => /look like clock hours read as radians/.test(w))).toBe(true);
	});
});

describe('populationCosinorSentence', () => {
	it('reads as one plain sentence, in decimal hours', () => {
		const [res] = populationcosinor(args());
		expect(populationCosinorSentence(res)).toBe(
			'Population cosinor, k = 10: MESOR 10.79 (95% CI 10.18 to 11.4), amplitude 2.703 (95% CI 2.07 to 3.41), acrophase 14.58 h (95% CI 13.32 to 16.13 h); zero-amplitude test F(2, 8) = 92.55, p = 2.95e-6.'
		);
	});

	it('shows a clock-time acrophase as HH:MM', () => {
		const [res] = populationcosinor(args());
		expect(populationCosinorSentence(res, { clock: true })).toMatch(
			/acrophase 14:35 \(95% CI 13:19 to 16:08\);/
		);
	});

	it('uses the unit and the confidence level of the node', () => {
		mkCol(
			3,
			ACRO.map((h) => (h / 24) * 360)
		);
		const [res] = populationcosinor(args({ unit: 'degrees', alpha: 0.01 }));
		expect(populationCosinorSentence(res)).toMatch(
			/acrophase 218\.7° \(99% CI [\d.]+ to [\d.]+°\)/
		);
	});
});

describe('acrophaseIsClockTime', () => {
	it('is true only for hours from a node reporting clock time of day', () => {
		const from = (phaseReference) => [
			{ name: 'Cosinor', args: { phaseReference, out: { acrophase: 3 } } }
		];
		mockCore.tableProcesses = from('clock');
		expect(acrophaseIsClockTime(args())).toBe(true);
		expect(acrophaseIsClockTime(args({ unit: 'degrees' }))).toBe(false);
		mockCore.tableProcesses = from('start');
		expect(acrophaseIsClockTime(args())).toBe(false);
		mockCore.tableProcesses = [];
		expect(acrophaseIsClockTime(args())).toBe(false);
	});
});
