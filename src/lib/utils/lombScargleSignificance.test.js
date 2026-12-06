import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import {
	baluevFalseAlarmLevel,
	brentFmin,
	lsAr1Persistence,
	lsAr1TheoreticalSpectrum,
	lsRedNoiseExpected,
	lsRedNoiseLevel,
	lsRedNoiseMaxFrequency,
	lsRedNoiseNyquistNote,
	lsRedNoisePValue,
	LS_ALPHA_MAX,
	LS_AR1_MIN_POINTS
} from './lombScargleSignificance.js';
import { lombScargleFamilywiseP } from './periodogramPeak.js';
import { runPeriodogramCalculation, LS_DEGENERATE_BASIS } from './periodogram.js';

// mulberry32 + Box-Muller, the seeded generator periodogramPeak.test.js uses.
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

/**
 * A continuous-time AR(1) (Ornstein-Uhlenbeck) series of unit variance sampled at `t`:
 * x_i = exp(-(t_i - t_{i-1}) / tau) x_{i-1} + sqrt(1 - exp(-2 (t_i - t_{i-1}) / tau)) e_i,
 * the model REDFIT and TAUEST assume.
 */
function ar1At(t, tau, rng) {
	const x = [normal(rng)];
	for (let i = 1; i < t.length; i++) {
		const a = Math.exp(-(t[i] - t[i - 1]) / tau);
		x.push(a * x[i - 1] + Math.sqrt(1 - a * a) * normal(rng));
	}
	return x;
}

describe('baluevFalseAlarmLevel: the white-noise line', () => {
	// astropy 8.0.1, LombScargle(t, y, normalization='standard').false_alarm_level(alpha,
	// method='baluev', maximum_frequency=f), converted to the app's power P = z (N - 1) / 2.
	// astropy evaluates the level at the top of ITS frequency grid, so that fmax (from
	// autofrequency(..., return_freq_limits=True)) is the one given here. Generated 2026-12-06
	// with tools/.venv/bin/python:
	//
	//   import numpy as np
	//   from astropy.timeseries import LombScargle
	//   for t, f, a in [(np.arange(2400) * 0.1, 1/16, 0.05), (np.arange(2400) * 0.1, 1/16, 0.01),
	//                   (np.arange(240) * 1.0, 1/20, 0.10),
	//                   (np.sort(np.random.default_rng(7).uniform(0, 240, 200)), 1/10, 0.05),
	//                   (np.arange(14400) / 60, 1, 0.05), (np.arange(12) * 2.0, 1/4, 0.05),
	//                   (np.arange(2400) * 0.1, 1/16, 0.5)]:
	//       ls = LombScargle(t, np.sin(t), normalization='standard')
	//       z = ls.false_alarm_level(a, method='baluev', maximum_frequency=f)
	//       _, fmax = ls.autofrequency(maximum_frequency=f, return_freq_limits=True)
	//       print([len(t), np.var(t), fmax, a, z * (len(t) - 1) / 2])
	//
	// (y does not enter the level; the uneven times are given by their N and variance.)
	const ASTROPY = [
		// [N, var(t), fmax, alpha, P]
		[2400, 4799.9991666666665, 0.062109212171738225, 0.05, 6.65743608583011],
		[2400, 4799.9991666666665, 0.062109212171738225, 0.01, 8.391640716814171],
		[240, 4799.916666666667, 0.0497907949790795, 0.1, 5.581295429621117],
		[200, 4903.734620473081, 0.10041010599085926, 0.05, 7.021061325667334],
		[14400, 4799.999976851852, 0.999652753663449, 0.05, 9.601352224492269],
		[12, 47.666666666666664, 0.25, 0.05, 4.094256492085088],
		[2400, 4799.9991666666665, 0.062109212171738225, 0.5, 3.789333726676689]
	];

	it('matches astropy false_alarm_level(method="baluev")', () => {
		for (const [n, v, fmax, alpha, want] of ASTROPY) {
			const got = baluevFalseAlarmLevel(alpha, n, v, fmax);
			// astropy's own root (scipy 'lm' from the naive level) leaves |fap - alpha| up to 2e-14.
			expect(Math.abs(got - want) / want).toBeLessThan(1e-9);
		}
	});

	it('is the inverse of the peak p: p(level) = alpha, and above the line exactly when p < alpha', () => {
		const rng = mulberry32(11);
		for (const [n, v, fmax, alpha] of ASTROPY) {
			const level = baluevFalseAlarmLevel(alpha, n, v, fmax);
			expect(lombScargleFamilywiseP(level, n, v, fmax)).toBeLessThan(alpha);
			expect(Math.abs(lombScargleFamilywiseP(level, n, v, fmax) - alpha)).toBeLessThan(1e-12);
			for (let k = 0; k < 2000; k++) {
				const power = level * (0.5 + rng());
				const p = lombScargleFamilywiseP(power, n, v, fmax);
				expect(power > level === p < alpha, `P ${power} vs line ${level}, p ${p}`).toBe(true);
			}
			// The doubles either side of the line.
			const below = level * (1 - 1e-15);
			expect(lombScargleFamilywiseP(below, n, v, fmax) >= alpha).toBe(true);
		}
	});

	it('rises as alpha falls, and refuses alpha outside (0, 0.5] or a degenerate record', () => {
		const a = baluevFalseAlarmLevel(0.1, 2400, 4800, 1 / 16);
		const b = baluevFalseAlarmLevel(0.01, 2400, 4800, 1 / 16);
		expect(b).toBeGreaterThan(a);
		expect(baluevFalseAlarmLevel(LS_ALPHA_MAX, 2400, 4800, 1 / 16)).toBeGreaterThan(0);
		for (const alpha of [0, -0.1, 0.51, 1, NaN]) {
			expect(baluevFalseAlarmLevel(alpha, 2400, 4800, 1 / 16)).toBeNaN();
		}
		expect(baluevFalseAlarmLevel(0.05, 4, 4800, 1 / 16)).toBeNaN();
		expect(baluevFalseAlarmLevel(0.05, 2400, 0, 1 / 16)).toBeNaN();
		expect(baluevFalseAlarmLevel(0.05, 2400, 4800, 0)).toBeNaN();
	});
});

describe('brentFmin: R optimize()', () => {
	it('finds the minima R optimize() reports', () => {
		// R 4.x: options(digits = 17)
		//   optimize(function(x) sin(3 * x) + x^2, c(-2, 2), tol = 3e-8)$minimum
		//   g <- function(x) (x - 1/3)^2 * (x + 1)^2 + 0.1 * x
		//   optimize(g, c(-2, exp(-1)), tol = 3e-8)$minimum; optimize(g, c(exp(-1), 2), tol = 3e-8)$minimum
		const f = (x) => Math.sin(3 * x) + x * x;
		expect(brentFmin(f, -2, 2, 3e-8)).toBeCloseTo(-0.4273078465450067, 12);
		const g = (x) => (x - 1 / 3) ** 2 * (x + 1) ** 2 + 0.1 * x;
		expect(brentFmin(g, -2, Math.exp(-1), 3e-8)).toBeCloseTo(-1.0265213984521302, 12);
		// A minimum at the interval's lower end: R stops within tol of exp(-1).
		expect(brentFmin(g, Math.exp(-1), 2, 3e-8)).toBeCloseTo(0.36787946955422379, 12);
	});
});

describe('lsAr1Persistence: Mudelsee (2002) TAUEST with REDFIT bias correction', () => {
	it('recovers tau from evenly spaced AR(1) noise', () => {
		const t = Array.from({ length: 4000 }, (_, i) => i * 0.1);
		const est = [];
		for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
			const r = lsAr1Persistence(t, ar1At(t, 0.5, mulberry32(seed)));
			expect(r.status).toBe('ok');
			expect(r.avgdt).toBeCloseTo(0.1, 12);
			// rho is the lag-one autocorrelation at the mean spacing.
			expect(r.rho).toBeCloseTo(Math.exp(-r.avgdt / r.tau), 12);
			est.push(r.tau);
		}
		const mean = est.reduce((s, v) => s + v, 0) / est.length;
		expect(Math.abs(mean - 0.5) / 0.5).toBeLessThan(0.05);
		for (const v of est) expect(Math.abs(v - 0.5) / 0.5).toBeLessThan(0.15);
	});

	it('recovers tau from UNEVENLY spaced AR(1) noise, gaps included', () => {
		const est = [];
		for (const seed of [21, 22, 23, 24, 25, 26, 27, 28]) {
			const rng = mulberry32(seed);
			// Exponential spacing, mean 0.2 h, and a 12 h gap in the middle.
			const t = [0];
			for (let i = 1; i < 3000; i++) {
				t.push(t[i - 1] - 0.2 * Math.log(Math.max(rng(), 1e-12)) + (i === 1500 ? 12 : 0));
			}
			const r = lsAr1Persistence(t, ar1At(t, 1.5, rng));
			expect(r.status).toBe('ok');
			est.push(r.tau);
		}
		const mean = est.reduce((s, v) => s + v, 0) / est.length;
		expect(Math.abs(mean - 1.5) / 1.5).toBeLessThan(0.08);
		for (const v of est) expect(Math.abs(v - 1.5) / 1.5).toBeLessThan(0.25);
	});

	it('does not depend on the order the samples come in', () => {
		const t = Array.from({ length: 500 }, (_, i) => i * 0.25);
		const x = ar1At(t, 2, mulberry32(3));
		const a = lsAr1Persistence(t, x);
		const idx = t.map((_, i) => i).reverse();
		const b = lsAr1Persistence(
			idx.map((i) => t[i]),
			idx.map((i) => x[i])
		);
		expect(b.tau).toBe(a.tau);
	});

	it('removes a linear trend before estimating (REDFIT)', () => {
		const t = Array.from({ length: 2000 }, (_, i) => i * 0.1);
		const x = ar1At(t, 0.5, mulberry32(9));
		const a = lsAr1Persistence(t, x);
		const b = lsAr1Persistence(
			t,
			x.map((v, i) => 3 + v + 0.05 * t[i])
		);
		// Brent stops within its tolerance (3e-8 in a), so not to the last digit.
		expect(Math.abs(b.tau - a.tau) / a.tau).toBeLessThan(1e-7);
	});

	it('applies the bias correction rho = (rho_raw (N - 1) + 1) / (N - 4)', () => {
		const t = Array.from({ length: 60 }, (_, i) => i);
		const r = lsAr1Persistence(t, ar1At(t, 3, mulberry32(4)));
		expect(r.status).toBe('ok');
		expect(r.rho).toBeCloseTo((r.rhoRaw * 59 + 1) / 56, 14);
		expect(r.rho).toBeGreaterThan(r.rhoRaw);
	});

	it('falls back to white noise for negative persistence', () => {
		// Alternating series (lag-one correlation near -0.6).
		const t = Array.from({ length: 800 }, (_, i) => i);
		const rng = mulberry32(5);
		const x = [0];
		for (let i = 1; i < t.length; i++) x.push(-0.6 * x[i - 1] + normal(rng));
		const r = lsAr1Persistence(t, x);
		expect(r.status).toBe('white');
		expect(r.rho).toBe(0);
		expect(r.note).toMatch(/no positive persistence/);
	});

	it('white noise gives little persistence', () => {
		const t = Array.from({ length: 3000 }, (_, i) => i * 0.5);
		const rng = mulberry32(6);
		const r = lsAr1Persistence(
			t,
			t.map(() => normal(rng))
		);
		// Either no positive persistence, or a tau well below the spacing.
		if (r.status === 'ok') expect(r.rho).toBeLessThan(0.1);
		else expect(r.status).toBe('white');
	});

	it('refuses too few points, a flat record and a record with no time span', () => {
		const t = Array.from({ length: LS_AR1_MIN_POINTS - 1 }, (_, i) => i);
		expect(
			lsAr1Persistence(
				t,
				t.map((v) => Math.sin(v))
			).status
		).toBe('tooFew');
		const t2 = Array.from({ length: 50 }, (_, i) => i);
		expect(
			lsAr1Persistence(
				t2,
				t2.map(() => 4)
			).status
		).toBe('failed');
		// A straight line is flat once detrended.
		expect(
			lsAr1Persistence(
				t2,
				t2.map((v) => 2 * v + 1)
			).status
		).toBe('failed');
		expect(
			lsAr1Persistence(
				t2.map(() => 1),
				t2.map((v) => Math.sin(v))
			).status
		).toBe('failed');
		// Missing values are dropped, not read as zeros.
		const r = lsAr1Persistence([0, 1, 2, null, 4, NaN], [1, 2, 3, 4, null, 6]);
		expect(r.n).toBe(3);
		expect(r.status).toBe('tooFew');
	});

	it('gives no estimate when the fit runs to a = 1 (a random walk)', () => {
		const t = Array.from({ length: 400 }, (_, i) => i);
		const rng = mulberry32(8);
		const x = [0];
		for (let i = 1; i < t.length; i++) x.push(x[i - 1] + normal(rng));
		const r = lsAr1Persistence(t, x);
		// A random walk is not stationary: either no estimate, or persistence near 1.
		if (r.status === 'ok') expect(r.rho).toBeGreaterThan(0.9);
		else expect(r.status).toBe('failed');
		expect(['ok', 'failed']).toContain(r.status);
	});
});

const LS_PARAMS = {
	method: 'Lomb-Scargle',
	periodMin: 2.5,
	periodMax: 48,
	periodSteps: 0.5,
	binSize: 1,
	chiSquaredAlpha: 0.05
};

/**
 * 60 records of AR(1) noise (tau 2 h) at times `timesFor(rng)`: the mean of P / B and the share
 * of periods above the 95% curve, B the expected spectrum of the TRUE process (shape) and of
 * the ESTIMATED one (the curve the app draws).
 */
function calibration(timesFor, seed0) {
	let ratio = 0;
	let count = 0;
	let aboveTrue = 0;
	let aboveEst = 0;
	for (let s = 0; s < 60; s++) {
		const rng = mulberry32(seed0 + s);
		const t = timesFor(rng);
		const x = ar1At(t, 2, rng);
		const res = runPeriodogramCalculation({ ...LS_PARAMS, xData: t, yData: x });
		const freqs = res.x.map((p) => 1 / p);
		const est = lsAr1Persistence(t, x);
		expect(est.status).toBe('ok');
		const truth = { ...est, status: 'ok', tau: 2 };
		const bTrue = lsRedNoiseExpected(t, freqs, truth, { degenerateBasis: LS_DEGENERATE_BASIS });
		const bEst = lsRedNoiseExpected(t, freqs, est, { degenerateBasis: LS_DEGENERATE_BASIS });
		const lTrue = lsRedNoiseLevel(bTrue, 0.05);
		const lEst = lsRedNoiseLevel(bEst, 0.05);
		res.y.forEach((p, i) => {
			ratio += p / bTrue[i];
			count++;
			if (p > lTrue[i]) aboveTrue++;
			if (p > lEst[i]) aboveEst++;
		});
	}
	return { ratio: ratio / count, aboveTrue: aboveTrue / count, aboveEst: aboveEst / count };
}

describe('the red-noise background and curve', () => {
	it("on evenly spaced data, the expected spectrum is REDFIT's theoretical G (to leakage)", () => {
		const t = Array.from({ length: 2000 }, (_, i) => i * 0.25);
		const ar1 = { status: 'ok', tau: 1.5, rho: Math.exp(-0.25 / 1.5), avgdt: 0.25 };
		const periods = [1, 2, 3, 5, 8, 12, 24];
		const b = lsRedNoiseExpected(
			t,
			periods.map((p) => 1 / p),
			ar1,
			{ degenerateBasis: LS_DEGENERATE_BASIS }
		);
		const g = lsAr1TheoreticalSpectrum(periods, ar1);
		periods.forEach((p, i) => {
			const w = 2 * Math.PI * (0.25 / p);
			const rho = ar1.rho;
			expect(g[i]).toBeCloseTo((1 - rho * rho) / (1 + rho * rho - 2 * rho * Math.cos(w)), 14);
			expect(Math.abs(b[i] / g[i] - 1)).toBeLessThan(0.02);
		});
	});

	it('white noise (status "white") is flat at 1, less the removed mean', () => {
		const t = Array.from({ length: 500 }, (_, i) => i);
		const b = lsRedNoiseExpected(
			t,
			[0.05, 0.1, 0.3],
			{ status: 'white', tau: NaN },
			{
				degenerateBasis: LS_DEGENERATE_BASIS
			}
		);
		for (const v of b) expect(Math.abs(v - 1)).toBeLessThan(0.01);
		expect(
			lsRedNoiseExpected(t, [0.1], { status: 'failed' }, { degenerateBasis: 1e-12 })[0]
		).toBeNaN();
	});

	it('the 1 - alpha curve is B (-ln alpha); p is below alpha exactly when the power is above it', () => {
		expect(lsRedNoiseLevel([2, 0.5], 0.05)).toEqual([2 * -Math.log(0.05), 0.5 * -Math.log(0.05)]);
		expect(lsRedNoiseLevel([2], 0.6)[0]).toBeNaN();
		const rng = mulberry32(12);
		for (let k = 0; k < 2000; k++) {
			const b = 0.1 + 5 * rng();
			const power = 20 * rng();
			const alpha = 0.001 + 0.2 * rng();
			const level = lsRedNoiseLevel([b], alpha)[0];
			const p = lsRedNoisePValue(power, b);
			if (Math.abs(power - level) > 1e-12 * level) expect(power > level).toBe(p < alpha);
		}
		expect(lsRedNoisePValue(NaN, 1)).toBeNaN();
		expect(lsRedNoisePValue(3, NaN)).toBeNaN();
	});

	it(
		'matches the mean and the 95% tail of real AR(1) noise (evenly spaced)',
		{ timeout: 60000 },
		() => {
			const c = calibration(() => Array.from({ length: 512 }, (_, i) => i), 100);
			expect(Math.abs(c.ratio - 1)).toBeLessThan(0.05);
			expect(c.aboveTrue).toBeGreaterThan(0.035);
			expect(c.aboveTrue).toBeLessThan(0.065);
			expect(c.aboveEst).toBeGreaterThan(0.03);
			expect(c.aboveEst).toBeLessThan(0.07);
		}
	);

	it(
		"matches them on UNEVENLY spaced data, where REDFIT's uncorrected G does not",
		{ timeout: 60000 },
		() => {
			const exponential = (rng) => {
				const t = [0];
				for (let i = 1; i < 512; i++) t.push(t[i - 1] - Math.log(Math.max(rng(), 1e-12)));
				return t;
			};
			const c = calibration(exponential, 300);
			expect(Math.abs(c.ratio - 1)).toBeLessThan(0.05);
			expect(c.aboveTrue).toBeGreaterThan(0.035);
			expect(c.aboveTrue).toBeLessThan(0.065);
			expect(c.aboveEst).toBeGreaterThan(0.03);
			expect(c.aboveEst).toBeLessThan(0.07);
			// The uncorrected theoretical spectrum at the mean spacing is far below the real power.
			const rng = mulberry32(300);
			const t = exponential(rng);
			const x = ar1At(t, 2, rng);
			const res = runPeriodogramCalculation({ ...LS_PARAMS, xData: t, yData: x });
			const est = lsAr1Persistence(t, x);
			const g = lsAr1TheoreticalSpectrum(res.x, est);
			const mean = res.y.reduce((s, p, i) => s + p / g[i], 0) / res.y.length;
			expect(mean).toBeGreaterThan(1.8);
		}
	);

	it('matches them on evenly spaced data with gaps (missing stretches)', { timeout: 60000 }, () => {
		// Hourly, with 30% of the record missing in 12-h stretches.
		const gappy = (rng) => {
			const t = [];
			for (let i = 0; i < 720; i++) if (!(Math.floor(i / 12) % 10 < 3 && rng() < 0.9)) t.push(i);
			return t;
		};
		const c = calibration(gappy, 500);
		expect(Math.abs(c.ratio - 1)).toBeLessThan(0.05);
		expect(c.aboveTrue).toBeGreaterThan(0.035);
		expect(c.aboveTrue).toBeLessThan(0.065);
	});
});

// The shipped Lomb-Scargle example (hourly activity, 168 samples). The Periodogram plot computes
// from max(0.01, displayMin - buffer), so with the display at 1 to 30 h it evaluated 0.01,
// 0.26, 0.51, 0.76, 1.01 h ...: below the 2 h Nyquist period. There the expected AR(1) power is
// the power of the alias (1.01 h sampled hourly is 101 h; 0.51 h is 25.5 h), large because red
// noise concentrates power at long periods: a red curve of 57.9 at 1.01 h (2026-12-07).
describe('red-noise background below the Nyquist period', () => {
	const demo = JSON.parse(
		fs.readFileSync('static/sessions/demos/demo-periodogram-rhythm.json', 'utf8')
	);
	const t = demo.rawData['554'];
	const y = demo.rawData['555'];
	const ar1 = lsAr1Persistence(t, y);

	it('the expected power at a sub-Nyquist period IS the alias period (so it spikes)', () => {
		const b = lsRedNoiseExpected(t, [1 / 1.01, 1 / 101, 1 / 0.51, 1 / 25.5], ar1, {
			degenerateBasis: LS_DEGENERATE_BASIS
		});
		expect(b[0]).toBeCloseTo(b[1], 9);
		expect(b[2]).toBeCloseTo(b[3], 9);
		expect(b[0]).toBeGreaterThan(15);
	});

	it('is a gap below the Nyquist period, and kept from it upward', () => {
		const r = runPeriodogramCalculation({
			method: 'Lomb-Scargle',
			xData: t,
			yData: y,
			periodMin: 0.01,
			periodMax: 44.5,
			periodSteps: 0.25,
			binSize: 0.25,
			background: 'red'
		});
		expect(r.redNoiseFromPeriod).toBe(2);
		const level = lsRedNoiseLevel(r.redNoise, 0.05);
		const at30 = level[r.x.indexOf(30.01)];
		expect(at30).toBeGreaterThan(0);
		r.x.forEach((p, i) => {
			if (p < 2) {
				expect(r.redNoise[i]).toBeNaN();
				expect(level[i]).toBeNaN();
			} else {
				expect(r.redNoise[i]).toBeGreaterThan(0);
				// No spike: below 30 h the curve stays below its value at 30 h (AR(1) noise has
				// more power at longer periods).
				if (p < 30) expect(level[i]).toBeLessThan(at30);
			}
		});
		expect(r.redNoise[r.x.indexOf(2.01)]).toBeGreaterThan(0);
		// The data spectrum is untouched below Nyquist (the 25.5 h alias of the rhythm is there).
		expect(r.y[r.x.indexOf(0.51)]).toBeGreaterThan(40);
	});

	it('no limit without a Nyquist period; the period itself is kept up to rounding', () => {
		expect(lsRedNoiseMaxFrequency(NaN)).toBe(Infinity);
		expect(lsRedNoiseMaxFrequency(0)).toBe(Infinity);
		expect(lsRedNoiseMaxFrequency(2) * 2).toBeGreaterThan(1);
		const [atNyq, below] = lsRedNoiseExpected(t, [1 / 2, 1 / 1.999], ar1, {
			degenerateBasis: LS_DEGENERATE_BASIS,
			nyquistPeriod: 2
		});
		expect(atNyq).toBeGreaterThan(0);
		expect(below).toBeNaN();
	});

	it('notes the cut only when the periods reach below it', () => {
		expect(lsRedNoiseNyquistNote(2, 1, { hours: true })).toMatch(
			/start at 2 h, twice the sampling interval/
		);
		expect(lsRedNoiseNyquistNote(2, 2)).toBe('');
		expect(lsRedNoiseNyquistNote(2, 18)).toBe('');
		expect(lsRedNoiseNyquistNote(NaN, 1)).toBe('');
		expect(lsRedNoiseNyquistNote(0.5, 0.1, { hours: false })).toMatch(/start at 0\.5,/);
	});
});
