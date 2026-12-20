import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockColumns = {};
vi.mock('$lib/core/core.svelte', () => ({ core: { rawData: { set: vi.fn() } } }));
vi.mock('$lib/core/Column.svelte', () => ({ getColumnById: (id) => mockColumns[id] }));

import { crosscorrelation, leadSentence, fmt } from './CrossCorrelation.svelte';

const X = [0, 1, 2, 1, 0, -1, -2, -1, 0, 1, 2, 1, 0, -1, -2, -1, 0, 1, 2, 1];
const Y = [2, 1, 0, 1, 2, 1, 0, -1, -2, -1, 0, 1, 2, 1, 0, -1, -2, -1, 0, 1];

const args = (over) => ({
	xIN: 1,
	yIN: 2,
	maxLag: 4,
	method: 'pearson',
	out: { lag: -1, correlation: -1, pvalue: -1 },
	...over
});

beforeEach(() => {
	Object.keys(mockColumns).forEach((k) => delete mockColumns[k]);
	mockColumns[1] = { name: 'A', getData: () => X };
	mockColumns[2] = { name: 'B', getData: () => Y };
});

describe('crosscorrelation', () => {
	it('is invalid without both inputs wired', () => {
		expect(crosscorrelation(args({ yIN: -1 }))[1]).toBe(false);
		expect(crosscorrelation(args({ xIN: -1 }))[1]).toBe(false);
	});

	it('emits the correlogram and finds the peak lag', () => {
		const [r, valid] = crosscorrelation(args());
		expect(valid).toBe(true);
		expect(r.lag).toEqual([-4, -3, -2, -1, 0, 1, 2, 3, 4]);
		expect(r.peakLag).toBe(2);
		expect(r.peakR).toBeCloseTo(1, 6);
		expect(r.correlation).toHaveLength(9);
	});

	it('names which series leads', () => {
		const [r] = crosscorrelation(args());
		expect(r.aName).toBe('A');
		expect(r.bName).toBe('B');
		// Y[t] = X[t - 2]: A leads B by 2 (SPEC-1; this used to print "B leads by 2").
		expect(leadSentence(r)).toBe('A leads B by 2 samples.');
	});

	it('names B as the leader when B is ahead', () => {
		mockColumns[1] = { name: 'A', getData: () => Y };
		mockColumns[2] = { name: 'B', getData: () => X };
		const [r] = crosscorrelation(args());
		expect(r.peakLag).toBe(-2);
		expect(leadSentence(r)).toBe('B leads A by 2 samples.');
		expect(leadSentence({ ...r, peakLag: 0, minR: -0.1 })).toBe('');
	});

	it('writes the peak to the peakLag and peakR metric ports', async () => {
		const { core } = await import('$lib/core/core.svelte');
		core.rawData.set.mockClear();
		mockColumns[11] = {};
		mockColumns[12] = {};
		const [r] = crosscorrelation(
			args({ out: { lag: -1, correlation: -1, pvalue: -1, peakLag: 11, peakR: 12 } })
		);
		expect(r.peakLag).toBe(2);
		const writes = Object.fromEntries(core.rawData.set.mock.calls.map(([id, v]) => [id, v]));
		expect(writes[11]).toEqual([2]);
		expect(writes[12][0]).toBeCloseTo(1, 6);
	});

	// MiMB 362 Ch 8: two anti-phase reporters. The sign-blind peak was the NEGATIVE r near
	// lag 0 and the sentence read it as a lead ("A leads B by 1 sample", r = -0.92).
	describe('anti-phase pair', () => {
		const n = 96;
		const a = Array.from(
			{ length: n },
			(_, i) => Math.cos((2 * Math.PI * i) / 12) + 0.05 * Math.sin(i * 1.7)
		);
		// B is A inverted and delayed by 1 sample.
		const b = Array.from({ length: n }, (_, i) => -Math.cos((2 * Math.PI * (i - 1)) / 12));
		beforeEach(() => {
			mockColumns[1] = { name: 'PkaiBC', getData: () => a };
			mockColumns[2] = { name: 'PpurF', getData: () => b };
		});

		it('never calls the inversion a lead', () => {
			const [r] = crosscorrelation(args({ maxLag: 3 }));
			expect(r.peakR).toBeGreaterThan(0);
			expect(r.minRLag).toBe(1);
			const s = leadSentence(r);
			expect(s).not.toMatch(/by 1 sample\b/);
			expect(s).toMatch(/strongest correlation is negative/);
			expect(s).toMatch(/anti-phase/);
		});

		it('describes a negative absolute peak as an inversion, not a lead', () => {
			const [r] = crosscorrelation(args({ maxLag: 3, peakRule: 'absolute' }));
			expect(r.peakLag).toBe(1);
			expect(r.peakR).toBeLessThan(-0.9);
			const s = leadSentence(r);
			expect(s).not.toMatch(/leads/);
			expect(s).toMatch(/inverted \(anti-phase\) copy of PkaiBC, shifted by 1 sample/);
		});

		it('reports the real shift once the window reaches it', () => {
			// (Lag +7 repeats it a period later; keep the window short of it.)
			const [r] = crosscorrelation(args({ maxLag: 6 }));
			expect(r.peakLag).toBe(-5);
			expect(leadSentence(r)).toMatch(/^PpurF leads PkaiBC by 5 samples\./);
		});

		it("'nearest' gives Dowse's peak nearest lag 0", () => {
			const [r] = crosscorrelation(args({ maxLag: 10, peakRule: 'nearest' }));
			expect(r.peakLag).toBe(-5);
		});
	});

	it('honours maxLag=0 as auto', () => {
		const [r] = crosscorrelation(args({ maxLag: 0 }));
		expect(Math.max(...r.lag)).toBe(5); // n=20 → quarter = 5
	});

	// The automatic window is capped at 500 lags each side (crossCorrelation.js
	// AUTO_MAX_LAG_CAP); the node says so, and an explicit Max lag goes past it.
	describe('a long series', () => {
		const NOTICE = 'Lags limited to ±500 samples for speed. Set Max lag to look further.';
		const long = (n, shift) =>
			Array.from({ length: n }, (_, i) => (((i - shift) * 7919) % 1013) / 1013);
		const wire = (n) => {
			mockColumns[1] = { name: 'A', getData: () => long(n, 0) };
			mockColumns[2] = { name: 'B', getData: () => long(n, 3) };
		};

		it('auto stops at ±500 and warns, for 0 and for a blank Max lag', () => {
			wire(2004);
			for (const maxLag of [0, '', null, undefined]) {
				const [r, valid] = crosscorrelation(args({ maxLag }));
				expect(valid).toBe(true);
				expect([r.lag[0], r.lag.at(-1), r.lag.length]).toEqual([-500, 500, 1001]);
				expect(r.warnings).toEqual([NOTICE]);
				expect(r).toMatchObject({ maxLagUsed: 500, lagCapped: true, peakLag: 3 });
			}
		});

		it('does not warn when a quarter of the series is within the cap', () => {
			wire(2003);
			const [r] = crosscorrelation(args({ maxLag: 0 }));
			expect(r.lag.length).toBe(1001);
			expect(r.warnings).toEqual([]);
			expect(r.lagCapped).toBe(false);
		});

		it('an explicit Max lag above the cap is used as given, with no notice', () => {
			wire(2004);
			const [r] = crosscorrelation(args({ maxLag: 520 }));
			expect([r.lag[0], r.lag.at(-1)]).toEqual([-520, 520]);
			expect(r.warnings).toEqual([]);
			expect(r).toMatchObject({ maxLagUsed: 520, lagCapped: false });
		});
	});

	it('a short series in auto carries no lag notice', () => {
		const [r] = crosscorrelation(args({ maxLag: 0 }));
		expect(r.warnings.join(' ')).not.toMatch(/Lags limited/);
	});
});

describe('fmt (panel number format)', () => {
	it('drops trailing zeros after the decimal point only', () => {
		expect(fmt(0.5)).toBe('0.5');
		expect(fmt(-1)).toBe('-1');
		expect(fmt(0)).toBe('0');
		expect(fmt(1000)).toBe('1000');
		expect(fmt(2.577e-293)).toBe('2.577e-293');
		expect(fmt(NaN)).toBe('—');
	});
});
