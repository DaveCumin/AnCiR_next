// The Surrogate Test node's coupling question (Analysis book Ch 6 review, 2026-12-16):
// phase-randomised and AAFT surrogates keep a series' power spectrum, rhythm included, so they
// cannot test whether a rhythm is there (the node refuses them for that question), but they are
// the right null for whether two rhythmic series are coupled (Ebisuzaki 1997, J. Climate
// 10:2147-2153): randomise the phases of one series, keep the other, and compare their
// correlation. Both keep their rhythms; only the relative timing is scrambled.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const columns = new Map();
const rawData = new Map();

vi.mock('$lib/core/Column.svelte', () => ({
	getColumnById: (id) => columns.get(Number(id)) ?? null
}));
vi.mock('$lib/core/core.svelte', () => ({ core: { rawData } }));

const { surrogatetest, COUPLING_METHODS } = await import('./SurrogateTest.svelte');

function mkColumn(id, data) {
	columns.set(id, { id, getData: () => data, name: `col${id}`, getDataHash: String(data.length) });
}

function lcg(seed) {
	let s = seed;
	const rnd = () => {
		s = (1103515245 * s + 12345) % 2147483648;
		return s / 2147483648;
	};
	return () => {
		const u = rnd() || 1e-12;
		return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd());
	};
}

/** Hourly AR(1) (unit variance) plus a 24 h cosine of amplitude `amp` peaking at `peak` h. */
function series(n, { phi = 0.6, amp = 1, peak = 14, seed = 1 } = {}) {
	const g = lcg(seed);
	const sd = Math.sqrt(1 - phi * phi);
	let e = g();
	return Array.from({ length: n }, (_, i) => {
		if (i > 0) e = phi * e + sd * g();
		return e + amp * Math.cos((2 * Math.PI * (i - peak)) / 24);
	});
}

const OUT = { pvalue: 900, observed: 901 };
beforeEach(() => {
	columns.clear();
	rawData.clear();
	columns.set(900, { id: 900 });
	columns.set(901, { id: 901 });
});
const N = 240;
const args = (over = {}) => ({
	xIN: 1,
	yIN: 2,
	y2IN: 3,
	question: 'coupling',
	method: 'phase',
	nSurrogates: 199,
	seed: 3,
	out: OUT,
	...over
});

describe('coupling between two series', () => {
	it('offers phase-randomised and AAFT surrogates for it, and nothing else', () => {
		expect(COUPLING_METHODS).toEqual(['phase', 'aaft']);
	});

	it('finds two series coupled when they share their departures from the rhythm', () => {
		// The second series follows the first's day-to-day fluctuations (a shared drive), on top
		// of the same rhythm.
		mkColumn(
			1,
			Array.from({ length: N }, (_, i) => i)
		);
		const a = series(N, { seed: 1, peak: 14 });
		const noise = series(N, { seed: 2, amp: 0 });
		mkColumn(2, a);
		mkColumn(
			3,
			a.map((v, i) => 0.6 * v + 0.8 * noise[i])
		);
		for (const method of COUPLING_METHODS) {
			const [res, valid] = surrogatetest(args({ method }));
			expect(valid).toBe(true);
			expect(res.pValue).toBeLessThan(0.01);
			expect(res.correlation).toBeGreaterThan(0.5);
			expect(res.advice).toBe('');
		}
	});

	it('a shared rhythm alone is weak evidence: the phases line up by chance', () => {
		// Same 24 h rhythm, peaks an hour apart, independent noise. The surrogates keep the first
		// rhythm at a random phase, which falls within about an hour of the second's 1 time in 12,
		// so p cannot be small however strong the rhythms (the correlation here is about 0.2).
		mkColumn(
			1,
			Array.from({ length: N }, (_, i) => i)
		);
		mkColumn(2, series(N, { seed: 1, peak: 14 }));
		mkColumn(3, series(N, { seed: 2, peak: 15 }));
		const [res] = surrogatetest(args());
		expect(res.correlation).toBeGreaterThan(0.2);
		expect(res.pValue).toBeGreaterThan(0.05);
	});

	it('does not call two independent rhythms out of step coupled, where a naive test would', () => {
		// Both rhythmic, peaks 9 h apart, independent noise: |r| is far from 0 by chance of the
		// phases, but surrogates with the same spectra reach it often.
		mkColumn(
			1,
			Array.from({ length: N }, (_, i) => i)
		);
		mkColumn(2, series(N, { seed: 5, peak: 14 }));
		mkColumn(3, series(N, { seed: 6, peak: 5 }));
		const [res] = surrogatetest(args());
		expect(res.pValue).toBeGreaterThan(0.05);
	});

	it('holds its level for independent autocorrelated series (seeded simulation)', () => {
		mkColumn(
			1,
			Array.from({ length: N }, (_, i) => i)
		);
		let rej = 0;
		const R = 80;
		for (let k = 0; k < R; k++) {
			// Each record: two independent rhythmic series with random peak times.
			const g = lcg(900 + k);
			mkColumn(2, series(N, { seed: 2 * k + 11, peak: 24 * Math.abs(g()) }));
			mkColumn(3, series(N, { seed: 2 * k + 12, peak: 24 * Math.abs(g()) }));
			if (surrogatetest(args({ nSurrogates: 99, seed: k + 1 }))[0].pValue <= 0.05) rej++;
		}
		// Nominal 0.05; the plain t-test of r on these is far above (lag-one 0.6 and a shared
		// period). 3 SE over 80 records is about 0.07.
		expect(rej / R).toBeLessThan(0.13);
	});

	it('refuses the rhythm nulls for coupling, and the coupling nulls for a rhythm', () => {
		mkColumn(
			1,
			Array.from({ length: N }, (_, i) => i)
		);
		mkColumn(2, series(N, { seed: 1 }));
		mkColumn(3, series(N, { seed: 2 }));
		const [r1, v1] = surrogatetest(args({ method: 'block' }));
		expect(v1).toBe(false);
		expect(r1.reason).toMatch(/^Coupling is tested with phase-randomised or AAFT surrogates/);
		const [r2, v2] = surrogatetest(args({ question: 'rhythm', method: 'phase' }));
		expect(v2).toBe(false);
		expect(r2.reason).toMatch(/cannot do/);
	});

	it('needs the second series, on the same time axis', () => {
		mkColumn(
			1,
			Array.from({ length: N }, (_, i) => i)
		);
		mkColumn(2, series(N, { seed: 1 }));
		const [r, v] = surrogatetest(args({ y2IN: -1 }));
		expect(v).toBe(false);
		expect(r.reason).toBe('Wire the second series (y2) to test coupling.');
		mkColumn(3, series(N - 10, { seed: 2 }));
		const [r2, v2] = surrogatetest(args());
		expect(v2).toBe(false);
		expect(r2.reason).toMatch(/same number of rows/);
	});

	it('writes |r| and its p to the output ports, reproducibly from the seed', () => {
		mkColumn(
			1,
			Array.from({ length: N }, (_, i) => i)
		);
		const y = series(N, { seed: 1, peak: 14 });
		mkColumn(2, y);
		mkColumn(
			3,
			y.map((v, i) => v + Math.sin(i))
		);
		const [a] = surrogatetest(args());
		expect(rawData.get(900)).toEqual([a.pValue]);
		expect(rawData.get(901)).toEqual([a.observed]);
		expect(a.observed).toBeCloseTo(Math.abs(a.correlation), 12);
		const [b] = surrogatetest(args());
		expect(b.pValue).toBe(a.pValue);
	});
});
