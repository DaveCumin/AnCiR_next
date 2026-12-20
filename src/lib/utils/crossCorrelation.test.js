import { describe, it, expect } from 'vitest';
import {
	crossCorrelation,
	fitAR,
	findCorrelogramPeak,
	resolveMaxLag,
	lagCapNotice,
	AUTO_MAX_LAG_CAP
} from './crossCorrelation.js';

// A triangle wave and the same wave shifted right by 2 samples: Y[t] = X[t - 2], so X LEADS
// and Y follows 2 samples later (the peak is at lag +2).
const X = [0, 1, 2, 1, 0, -1, -2, -1, 0, 1, 2, 1, 0, -1, -2, -1, 0, 1, 2, 1];
const Y = [2, 1, 0, 1, 2, 1, 0, -1, -2, -1, 0, 1, 2, 1, 0, -1, -2, -1, 0, 1];

describe('crossCorrelation', () => {
	it('reports symmetric lags from -maxLag to +maxLag', () => {
		const c = crossCorrelation(X, Y, { maxLag: 4 });
		expect(c.lags).toEqual([-4, -3, -2, -1, 0, 1, 2, 3, 4]);
		expect(c.r).toHaveLength(9);
	});

	it('matches numpy per-lag Pearson (r values)', () => {
		const c = crossCorrelation(X, Y, { maxLag: 4 });
		const expected = [-0.08754, -0.54797, -0.68421, -0.43798, 0.0411, 0.65199, 1.0, 0.65397, 0.0];
		c.r.forEach((v, i) => expect(v).toBeCloseTo(expected[i], 4));
	});

	it('locates the lag of peak correlation', () => {
		const c = crossCorrelation(X, Y, { maxLag: 4 });
		expect(c.peakLag).toBe(2);
		expect(c.peakR).toBeCloseTo(1, 6);
	});

	it('is exactly 1 at lag 0 for a series against itself', () => {
		const c = crossCorrelation(X, X, { maxLag: 3 });
		const zero = c.lags.indexOf(0);
		expect(c.r[zero]).toBeCloseTo(1, 9);
		expect(c.peakLag).toBe(0);
	});

	// X is a triangle wave of period 8, so against itself r is exactly -1 at lag -4
	// AND +1 at lag 0. An argmax over |r| that keeps the FIRST winner reported the
	// anti-phase lag; the peak must be lag 0, r = +1.
	it('reports lag 0 and r = +1 for a periodic series against itself', () => {
		const c = crossCorrelation(X, X, { maxLag: 4 });
		expect(c.r[c.lags.indexOf(-4)]).toBeCloseTo(-1, 9);
		expect(c.peakLag).toBe(0);
		expect(c.peakR).toBeCloseTo(1, 9);
	});

	// A 24-sample-period sine against itself: r at lag -24 is 1 + 2e-16, i.e. it
	// BEATS lag 0 on a raw `>` comparison through floating-point noise alone.
	it('does not let floating-point noise at a repeat lag beat lag 0', () => {
		const sine = Array.from({ length: 120 }, (_, i) => Math.sin((2 * Math.PI * i) / 24));
		const c = crossCorrelation(sine, sine);
		expect(c.peakLag).toBe(0);
		expect(c.peakR).toBeCloseTo(1, 9);
	});

	// The strongest association is negative. Under the 'absolute' rule it is the peak,
	// sign and all; under the default 'positive' rule the peak is the largest POSITIVE r
	// (an inversion is not a lead) and the negative one is reported as the trough.
	it('keeps a negative strongest correlation out of the default peak', () => {
		const inverted = X.map((v) => -v);
		// Y2 = -X shifted right by 2, so lag 2 gives exactly -1 and no lag gives +1 (the
		// best positive r is 0.684 at lag -2, cut short by the wrapped start of Y2).
		const y2 = [...inverted.slice(-2), ...inverted.slice(0, -2)];
		const abs = crossCorrelation(X, y2, { maxLag: 3, peakRule: 'absolute' });
		expect(abs.peakLag).toBe(2);
		expect(abs.peakR).toBeCloseTo(-1, 9);
		const c = crossCorrelation(X, y2, { maxLag: 3 });
		expect(c.peakRule).toBe('positive');
		expect(c.peakLag).toBe(-2);
		expect(c.peakR).toBeCloseTo(0.6842, 4);
		expect(c.minRLag).toBe(2);
		expect(c.minR).toBeCloseTo(-1, 9);
	});

	// Two anti-phase rhythms with the lag window shorter than half a period, so no lag
	// reaches the repeat of the positive peak: the 'absolute' rule picks the negative r near
	// lag 0 (MiMB 362 Ch 8 read "A leads B by 1 sample" with r = -0.92 that way), while the
	// 'positive' rule picks the best positive r and keeps the trough apart.
	it('does not read an anti-phase (inverted) pair as a lead', () => {
		const n = 96;
		const a = Array.from({ length: n }, (_, i) => Math.cos((2 * Math.PI * i) / 12));
		// B is A inverted and delayed by 1 sample: b[t] = a[t + 5].
		const b = Array.from({ length: n }, (_, i) => -Math.cos((2 * Math.PI * (i - 1)) / 12));
		const abs = crossCorrelation(a, b, { maxLag: 3, peakRule: 'absolute' });
		expect(abs.peakLag).toBe(1);
		expect(abs.peakR).toBeLessThan(-0.99);
		const pos = crossCorrelation(a, b, { maxLag: 3 });
		expect(pos.peakLag).toBe(-3);
		expect(pos.peakR).toBeCloseTo(0.508, 3);
		expect(pos.minRLag).toBe(1);
		expect(pos.minR).toBeLessThan(-0.99);
		// With the window wide enough, the positive peak is the real shift: B leads A by 5.
		const wide = crossCorrelation(a, b, { maxLag: 8 });
		expect(wide.peakLag).toBe(-5);
		expect(wide.peakR).toBeGreaterThan(0.99);
	});

	it("'nearest' takes the peak of the positive lobe nearest lag 0 (Dowse)", () => {
		// The lobe around lag -5 is nearer lag 0 than the one around +7.
		const n = 96;
		const a = Array.from({ length: n }, (_, i) => Math.cos((2 * Math.PI * i) / 12));
		const b = Array.from({ length: n }, (_, i) => -Math.cos((2 * Math.PI * (i - 1)) / 12));
		const c = crossCorrelation(a, b, { maxLag: 10, peakRule: 'nearest' });
		expect(c.peakLag).toBe(-5);
		// With a noise wiggle inside the lobe the lobe still has one peak, and a farther
		// higher peak does not win.
		const lags = [-4, -3, -2, -1, 0, 1, 2, 3, 4];
		const r = [0.9, 0.2, -0.1, 0.3, 0.35, 0.33, 0.36, 0.1, -0.2];
		const out = findCorrelogramPeak(lags, r, 'nearest');
		expect(out).toEqual({ lag: 2, r: 0.36 });
		expect(findCorrelogramPeak(lags, r, 'positive')).toEqual({ lag: -4, r: 0.9 });
		expect(findCorrelogramPeak([-1, 0, 1], [-0.5, -0.2, -0.4], 'positive').lag).toBeNaN();
		expect(findCorrelogramPeak([-1, 0, 1], [-0.5, -0.2, -0.4], 'nearest').lag).toBeNaN();
		expect(findCorrelogramPeak([-1, 0, 1], [-0.5, -0.2, -0.4], 'absolute')).toEqual({
			lag: -1,
			r: -0.5
		});
	});

	// Two lags tie on |r| and on sign; the nearer-to-zero lag is the honest answer.
	it('breaks a tie on the smallest absolute lag', () => {
		const c = crossCorrelation(X, X, { maxLag: 8 });
		// +-8 is a full period of the triangle wave, so r = +1 there too.
		expect(c.r[c.lags.indexOf(8)]).toBeCloseTo(1, 9);
		expect(c.peakLag).toBe(0);
	});

	it('defaults maxLag to a quarter of the shorter series (short series: below the cap)', () => {
		const c = crossCorrelation(X, Y); // n=20 → cap 5
		expect(Math.max(...c.lags)).toBe(5);
		expect(Math.min(...c.lags)).toBe(-5);
	});

	it('supports the spearman method', () => {
		const c = crossCorrelation(X, Y, { maxLag: 2, method: 'spearman' });
		expect(c.r).toHaveLength(5);
		expect(Number.isFinite(c.peakR)).toBe(true);
	});
});

// Seeded uniform RNG (mulberry32) and Box-Muller normals for the simulations below.
function rng(seed) {
	let a = seed >>> 0;
	return () => {
		a |= 0;
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}
function gauss(r) {
	let u = 0;
	while (u === 0) u = r();
	return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r());
}
function ar1(r, n, phi) {
	let p = gauss(r) / Math.sqrt(1 - phi * phi);
	return Array.from({ length: n }, () => (p = phi * p + gauss(r)));
}

describe('SPEC-1: lag sign with a known delay, both directions', () => {
	const r = rng(1);
	const A = Array.from({ length: 200 }, () => gauss(r));
	const shift = (x, d) => x.map((_, t) => (t - d >= 0 && t - d < x.length ? x[t - d] : 0));

	it('B[t] = A[t - 3] (A leads by 3) peaks at lag +3', () => {
		const c = crossCorrelation(A, shift(A, 3), { maxLag: 10 });
		expect(c.peakLag).toBe(3);
		expect(c.peakR).toBeCloseTo(1, 1);
	});

	it('B[t] = A[t + 3] (B leads by 3) peaks at lag -3', () => {
		const c = crossCorrelation(A, shift(A, -3), { maxLag: 10 });
		expect(c.peakLag).toBe(-3);
	});
});

describe('STAT-7 / SPEC-12: per-lag p-values on independent autocorrelated series', () => {
	it('fitAR matches R ar(method = "yule-walker") (order by AIC, coefficients, variance)', () => {
		// The series below was written out and fitted in R 4 with
		// ar(x, method = "yule-walker"): order 11 and these coefficients; the innovation
		// variance is R's var.pred rescaled to divide by n (R uses n - order - 1).
		const r = rng(5);
		const x = [];
		let p = 0;
		let q = 0;
		for (let i = 0; i < 240; i++) {
			const e = gauss(r);
			x.push(0.6 * p - 0.3 * q + e + 2 * Math.cos((2 * Math.PI * i) / 24));
			q = p;
			p = e + 0.6 * p - 0.3 * q;
		}
		const f = fitAR(x);
		expect(f.order).toBe(11);
		const R = [
			0.75133229, -0.48039196, 0.4899788, -0.25724347, 0.23914067, -0.10885448, -0.04439998,
			0.03251768, -0.11582447, -0.0044537, -0.24116487
		];
		f.coef.forEach((c, i) => expect(c).toBeCloseTo(R[i], 7));
		expect(f.variance).toBeCloseTo(1.07306, 4);
	});

	it('holds the lag-0 and family-wise false-positive rates near 5% at AR(1) phi = 0.9', () => {
		// Reviewer setup (STAT-7): independent AR(1) pairs, n = 168, 85 lags. Before the
		// prewhitening the lag-0 rate was 0.509 and some lag was "significant" in 100%.
		const REPS = 400;
		let lag0 = 0;
		let fw = 0;
		for (let s = 0; s < REPS; s++) {
			const r = rng(1000 + s);
			const c = crossCorrelation(ar1(r, 168, 0.9), ar1(r, 168, 0.9), { maxLag: 42 });
			expect(c.nLags).toBe(85);
			if (c.pvalue[c.lags.indexOf(0)] < 0.05) lag0++;
			if (c.familywiseP < 0.05) fw++;
		}
		// Binomial(400, 0.05) has sd 0.011, so 0.08 is about 3 sd above nominal.
		expect(lag0 / REPS).toBeLessThan(0.08);
		expect(fw / REPS).toBeLessThan(0.08);
		expect(fw / REPS).toBeGreaterThan(0.02);
	});

	it('still detects a real delay through the prewhitening', () => {
		const r = rng(3);
		const A = ar1(r, 240, 0.9);
		const B = A.map((_, t) => (t >= 4 ? A[t - 4] : 0) + 2 * gauss(r));
		const c = crossCorrelation(A, B, { maxLag: 24 });
		expect(c.minPLag).toBe(4);
		expect(c.familywiseP).toBeLessThan(1e-6);
		expect(c.pwPeakLag).toBe(4);
	});

	it('leaves white noise unfiltered (AR order 0) so p equals the raw test', () => {
		const r = rng(11);
		const a = Array.from({ length: 300 }, () => gauss(r));
		const b = Array.from({ length: 300 }, () => gauss(r));
		const c = crossCorrelation(a, b, { maxLag: 5 });
		// The claim is about order 0, so the seed must really give order 0 (a conditional here
		// passed without checking anything whenever the AIC picked another order).
		expect(c.arOrder).toBe(0);
		expect(c.pwR).toEqual(c.r);
		expect(Number.isFinite(c.familywiseP)).toBe(true);
	});
});

// The automatic window is capped (AUTO_MAX_LAG_CAP): a quarter of the series grew with the
// series, and two 20,000-row columns were 5,000 lags each side and a minute of frozen page
// (efficiency review 2.8, 2026-12-20). An explicit maxLag is the way past the cap.
describe('the automatic lag window', () => {
	it('caps at 500 lags each side', () => {
		expect(AUTO_MAX_LAG_CAP).toBe(500);
	});

	it('is a quarter of the shorter series up to the cap, and says when the cap applied', () => {
		// quarter = 499, 500, 501 (lengths 1996..1999, 2000..2003, 2004..2007)
		expect(resolveMaxLag(1999, 5000)).toEqual({ maxLag: 499, auto: true, capped: false });
		expect(resolveMaxLag(2000, 5000)).toEqual({ maxLag: 500, auto: true, capped: false });
		expect(resolveMaxLag(2003, 5000)).toEqual({ maxLag: 500, auto: true, capped: false });
		expect(resolveMaxLag(5000, 2004)).toEqual({ maxLag: 500, auto: true, capped: true });
		expect(resolveMaxLag(20000, 20000)).toEqual({ maxLag: 500, auto: true, capped: true });
	});

	it('reads 0, a blank, a negative and a non-number as automatic', () => {
		for (const blank of [0, undefined, null, NaN, -3, '', Infinity])
			expect(resolveMaxLag(4000, 4000, blank), String(blank)).toEqual({
				maxLag: 500,
				auto: true,
				capped: true
			});
	});

	it('leaves a short series as it was: a quarter, and at least 1', () => {
		expect(resolveMaxLag(20, 20)).toEqual({ maxLag: 5, auto: true, capped: false });
		expect(resolveMaxLag(20, 9)).toEqual({ maxLag: 2, auto: true, capped: false });
		expect(resolveMaxLag(3, 3)).toEqual({ maxLag: 1, auto: true, capped: false });
		expect(resolveMaxLag(0, 0)).toEqual({ maxLag: 1, auto: true, capped: false });
	});

	it('honours an explicit maxLag above the cap, up to the shorter length - 1', () => {
		expect(resolveMaxLag(4000, 4000, 501)).toEqual({ maxLag: 501, auto: false, capped: false });
		expect(resolveMaxLag(4000, 4000, 1000.9)).toEqual({ maxLag: 1000, auto: false, capped: false });
		expect(resolveMaxLag(4000, 3000, 99999)).toEqual({ maxLag: 2999, auto: false, capped: false });
		expect(resolveMaxLag(20, 20, 4)).toEqual({ maxLag: 4, auto: false, capped: false });
	});

	// A long pair where y repeats x 600 samples later: beyond the automatic window.
	const N = 2400;
	const noise = (i) => ((i * 7919) % 1013) / 1013 + (((i * i) % 331) / 331) * 0.5;
	const LX = Array.from({ length: N }, (_, i) => noise(i));
	const LY = Array.from({ length: N }, (_, i) => noise(i - 600));

	it('crossCorrelation reports the window it used and that the cap applied', () => {
		const c = crossCorrelation(LX, LY);
		expect(c.lags.length).toBe(1001);
		expect(c.lags[0]).toBe(-500);
		expect(c.lags.at(-1)).toBe(500);
		expect(c).toMatchObject({ maxLag: 500, autoLag: true, lagCapped: true });
	});

	it('crossCorrelation looks past the cap when asked, and finds the delay there', () => {
		const c = crossCorrelation(LX, LY, { maxLag: 650 });
		expect(c.lags.length).toBe(1301);
		expect(c).toMatchObject({ maxLag: 650, autoLag: false, lagCapped: false });
		expect(c.peakLag).toBe(600);
	});

	it('a short series is not capped and is unchanged', () => {
		const c = crossCorrelation(X, Y);
		expect(c).toMatchObject({ maxLag: 5, autoLag: true, lagCapped: false });
		expect(crossCorrelation(X, Y, { maxLag: 4 })).toMatchObject({
			maxLag: 4,
			autoLag: false,
			lagCapped: false
		});
	});

	it('the notice names the cap and the way past it', () => {
		expect(lagCapNotice()).toBe(
			'Lags limited to ±500 samples for speed. Set Max lag to look further.'
		);
	});
});
