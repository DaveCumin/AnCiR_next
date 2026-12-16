// @ts-nocheck
/**
 * The Surrogate Test node's block bootstrap: how long should a block be?
 *
 * History. Until 2026-11 a new node used one-cycle (24 h) blocks; SPEC-U1 (2026-10-03 review)
 * found them very conservative with lost power, and new nodes moved to 6 h (decision
 * 2026-11-01). The Analysis book's Ch 6 simulation (figures/ch06_surrogates.py, 2026-12-16)
 * then found 6 h blocks call 7.7% of rhythm-free AR(1) records (lag-one 0.8) significant at 5%.
 *
 * Why both failures happen. A 24 h block always holds one whole cycle, so every bootstrap series
 * is a chain of complete cycles at random phases and keeps part of the rhythm in its band power:
 * the null is pushed up. A short block cuts the record's autocorrelation at every join, so the
 * bootstrap series is whiter than the record and slow wandering in the record looks unusual: the
 * null is pushed down and the test is anti-conservative.
 *
 * Decision (2026-12-16): new Surrogate Test nodes use 12 h blocks (SurrogateTest.svelte
 * NEW_NODE_BLOCK_HOURS); a saved node keeps the block it stored
 * (SurrogateTest.blockDefault.svelte.test.js). The block-PERMUTATION scheme of the fit nodes is a
 * different construction and keeps one-period blocks (permutationScheme.calibration.test.js).
 *
 * Full run (1000 records x 199 surrogates per cell, p <= 0.05; 10-day hourly stationary AR(1)
 * with unit variance, as the book; power with a 24 h cosine of amplitude 0.5). "band" is the
 * node's statistic (largest FFT magnitude, 20 to 28 h); "F" the 24 h cosinor F (the book's).
 * Size / power:
 *
 *   stat  phi   6 h            12 h           18 h           24 h           AR(1)          PW auto
 *   F     0     0.058 / 0.998  0.050 / 0.998  0.042 / 0.996  0.038 / 0.994  0.056 / 0.998  0.051 / 0.998
 *   F     0.3   0.079 / 0.966  0.060 / 0.956  0.048 / 0.947  0.040 / 0.926  0.061 / 0.952  0.081 / 0.970
 *   F     0.5   0.096 / 0.889  0.069 / 0.856  0.057 / 0.811  0.047 / 0.784  0.061 / 0.834  0.092 / 0.864
 *   F     0.8   0.088 / 0.717  0.051 / 0.610  0.041 / 0.597  0.039 / 0.543  0.056 / 0.677  0.055 / 0.615
 *   F     0.9   0.023 / 0.666  0.013 / 0.524  0.014 / 0.606  0.015 / 0.576  0.045 / 0.793  0.014 / 0.625
 *   band  0     0.036 / 0.991  0.030 / 0.988  0.017 / 0.975  0.017 / 0.955  0.045 / 0.992  0.042 / 0.994
 *   band  0.3   0.064 / 0.891  0.040 / 0.859  0.024 / 0.790  0.019 / 0.707  0.040 / 0.852  0.074 / 0.904
 *   band  0.5   0.094 / 0.759  0.053 / 0.677  0.029 / 0.594  0.022 / 0.504  0.038 / 0.658  0.079 / 0.720
 *   band  0.8   0.079 / 0.535  0.042 / 0.406  0.024 / 0.355  0.019 / 0.292  0.056 / 0.500  0.042 / 0.389
 *   band  0.9   0.021 / 0.440  0.008 / 0.309  0.006 / 0.332  0.008 / 0.313  0.047 / 0.682  0.008 / 0.362
 *
 * Other shapes, band, size at 6 h / 12 h: 20 days hourly 0.108 / 0.065 (lag-one 0.5) and
 * 0.079 / 0.037 (0.8); 10 days at 15 min 0.088 / 0.049 and 0.079 / 0.035; 7 days hourly
 * 0.086 / 0.049 and 0.090 / 0.037. Simulation SE at 5% is about 0.007.
 *
 * 12 h removes most of the 6 h excess (worst 6.9% with F, 6.5% with band on 20-day records,
 * against 9.6% and 10.8%) for a few points of power; 18 h holds the level everywhere but loses
 * 6 to 9 more points of power. "PW auto" is the automatic block length of Politis and White
 * (2004, Econometric Reviews 23:53-70) with the correction of Patton, Politis and White (2009,
 * Econometric Reviews 28:372-375), as arch 7.2's optimal_block_length computes it (b_CB): it
 * targets the variance of a mean, not band power, and was anti-conservative at lag-one 0.3 to
 * 0.5. The AR(1) null is close to the level everywhere (its estimated lag-one is biased low,
 * hence 6% with F) and has the most power when the noise really is AR(1), as here; the block
 * bootstrap stays the default because it assumes no model for the noise. (An earlier run of
 * this study drew its noise from a 31-bit LCG computed in doubles, which loses low bits; the
 * numbers above use the app's seeded generator.)
 *
 * Fast run (always): a few cells, 60 records x 49 surrogates. Full run:
 *   SURROGATE_POWER_FULL=1 pnpm vitest run src/lib/utils/surrogates.blockPower.test.js
 * (results are printed to stderr; about an hour).
 */
import { describe, it, expect } from 'vitest';
import { surrogateTest } from './surrogates.js';
import { computeFFT } from './fft.js';
import { createSeededRNG } from './permutationTest.js';

const FULL = !!process.env.SURROGATE_POWER_FULL;
const NREC = FULL ? 1000 : 60;
const NSUR = FULL ? 199 : 49;

// Gaussian noise from the app's seeded generator (minstd-shuffle, permutationTest.js) by
// Box-Muller. (An earlier draft used a 31-bit LCG computed in doubles: 1103515245 * s passes
// 2^53, the low bits were lost, and the 15 min records came out far from white.)
function gaussian(seed) {
	const rng = createSeededRNG(seed);
	return () => {
		const u = rng() || 1e-12;
		const v = rng();
		return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
	};
}

/** The node's statistic: the largest FFT magnitude with period in [20, 28] h. */
function bandPower(times) {
	return (y) => {
		const { frequencies, magnitudes, nyquistIndex } = computeFFT(times, y);
		let best = 0;
		const n = nyquistIndex >= 0 ? nyquistIndex : frequencies.length;
		for (let i = 0; i < n; i++) {
			const p = 1 / frequencies[i];
			if (p >= 20 && p <= 28 && magnitudes[i] > best) best = magnitudes[i];
		}
		return best;
	};
}

/** The 24 h cosinor zero-amplitude F (whole days, so the regressors are orthogonal). */
function cosinorF(times) {
	const N = times.length;
	const C = times.map((h) => Math.cos((2 * Math.PI * h) / 24));
	const S = times.map((h) => Math.sin((2 * Math.PI * h) / 24));
	const cc = C.reduce((a, c) => a + c * c, 0);
	const ss = S.reduce((a, c) => a + c * c, 0);
	return (y) => {
		const m = y.reduce((a, b) => a + b, 0) / N;
		let yc = 0;
		let ys = 0;
		let sst = 0;
		for (let i = 0; i < N; i++) {
			const d = y[i] - m;
			yc += d * C[i];
			ys += d * S[i];
			sst += d * d;
		}
		const r2 = ((yc * yc) / cc + (ys * ys) / ss) / sst;
		return r2 / 2 / ((1 - r2) / (N - 3));
	};
}

/**
 * Politis-White block length for the circular/moving block bootstrap (b_CB), as arch 7.2
 * optimal_block_length: the flat-top lag window up to the first run of K_n insignificant
 * autocorrelations, b = (2 G^2 / D)^(1/3) n^(1/3), D = (4/3) g(0)^2, capped at
 * ceil(min(3 sqrt(n), n / 3)). Study only: the node does not use it.
 */
function politisWhite(x) {
	const n = x.length;
	const m0 = x.reduce((a, b) => a + b, 0) / n;
	const e = x.map((v) => v - m0);
	const bmax = Math.ceil(Math.min(3 * Math.sqrt(n), n / 3));
	const kn = Math.max(5, Math.trunc(Math.log10(n)));
	const mmax = Math.ceil(Math.sqrt(n)) + kn;
	const cv = 2 * Math.sqrt(Math.log10(n) / n);
	const acv = new Array(mmax + 1).fill(0);
	const ac = new Array(mmax + 1).fill(0);
	let opt = null;
	for (let i = 0; i <= mmax; i++) {
		let v1 = 0;
		let v2 = 0;
		let cp = 0;
		for (let j = i + 1; j < n; j++) v1 += e[j] * e[j];
		for (let j = 0; j < n - i - 1; j++) v2 += e[j] * e[j];
		for (let j = i; j < n; j++) cp += e[j] * e[j - i];
		acv[i] = cp / n;
		ac[i] = Math.abs(cp) / Math.sqrt(v1 * v2);
		if (i >= kn && opt === null) {
			let all = true;
			for (let j = i - kn; j < i; j++) if (!(ac[j] < cv)) all = false;
			if (all) opt = i - kn;
		}
	}
	const m = Math.min(opt !== null ? 2 * Math.max(opt, 1) : mmax, mmax);
	let g = 0;
	let lr = acv[0];
	for (let k = 1; k <= m; k++) {
		const lam = k / m <= 0.5 ? 1 : 2 * (1 - k / m);
		g += 2 * lam * k * acv[k];
		lr += 2 * lam * acv[k];
	}
	return Math.min(Math.cbrt((2 * g * g) / ((4 / 3) * lr * lr)) * Math.cbrt(n), bmax);
}

/**
 * Rejection rate at p <= 0.05 over NREC records of `days` days sampled every `dt` h: stationary
 * AR(1) with unit variance and lag-one `phiHour` per HOUR (so 15 min data are as persistent per
 * hour as hourly data), plus a 24 h cosine of amplitude `amp`. `blockHours` a number, or 'pw'.
 */
function rejectionRate({
	method = 'block',
	amp = 0,
	blockHours = 12,
	phiHour = 0.5,
	days = 10,
	dt = 1,
	stat = 'band',
	seed = 777
}) {
	const g = gaussian(seed);
	const n = Math.round((days * 24) / dt);
	const t = Array.from({ length: n }, (_, i) => i * dt);
	const statFn = stat === 'band' ? bandPower(t) : cosinorF(t);
	const phi = Math.pow(phiHour, dt);
	const sd = Math.sqrt(1 - phi * phi);
	let rej = 0;
	for (let k = 0; k < NREC; k++) {
		let e = g();
		const y = t.map((h, i) => {
			if (i > 0) e = phi * e + sd * g();
			return e + amp * Math.cos((2 * Math.PI * (h - 14)) / 24);
		});
		const blockLength =
			blockHours === 'pw'
				? Math.max(1, Math.round(politisWhite(y)))
				: Math.max(1, Math.round(blockHours / dt));
		const r = surrogateTest(y, statFn, { method, nSurrogates: NSUR, seed: 1000 + k, blockLength });
		if (r.pValue <= 0.05) rej++;
	}
	return rej / NREC;
}

function report(label, v) {
	process.stderr.write(`BLOCK-STUDY ${label}: ${v.toFixed(3)}\n`);
}

describe('block length of the Surrogate Test bootstrap', () => {
	it('a one-cycle (24 h) block loses power against the AR(1) null', () => {
		// Full run: band, phi 0.5, amplitude 0.5: 0.504 against 0.658.
		const block = rejectionRate({ amp: 0.5, blockHours: 24 });
		const ar1 = rejectionRate({ method: 'ar1', amp: 0.5 });
		report('fast power block24', block);
		report('fast power ar1', ar1);
		expect(ar1 - block).toBeGreaterThan(0.1);
	}, 120000);

	it('a half-cycle (12 h) block has more power than a one-cycle block', () => {
		// Full run: 0.677 against 0.504.
		const half = rejectionRate({ amp: 0.5, blockHours: 12 });
		const cycle = rejectionRate({ amp: 0.5, blockHours: 24 });
		report('fast power block12', half);
		expect(half - cycle).toBeGreaterThan(0.1);
	}, 120000);

	it('both nulls hold their level on rhythm-free AR(1) noise (fast cell)', () => {
		// Full run: 0.053 (12 h) and 0.038 (AR(1)).
		expect(rejectionRate({ blockHours: 12 })).toBeLessThan(0.15);
		expect(rejectionRate({ method: 'ar1' })).toBeLessThan(0.15);
	}, 120000);

	it.runIf(FULL)(
		'full run: size and power by block length, lag-one correlation and statistic',
		() => {
			for (const stat of ['F', 'band']) {
				for (const phiHour of [0, 0.3, 0.5, 0.8, 0.9]) {
					for (const blockHours of [6, 12, 18, 24, 'pw']) {
						const size = rejectionRate({ stat, phiHour, blockHours });
						const power = rejectionRate({ stat, phiHour, blockHours, amp: 0.5 });
						report(`${stat} phi${phiHour} block${blockHours} size`, size);
						report(`${stat} phi${phiHour} block${blockHours} power`, power);
					}
					report(`${stat} phi${phiHour} ar1 size`, rejectionRate({ stat, phiHour, method: 'ar1' }));
					report(
						`${stat} phi${phiHour} ar1 power`,
						rejectionRate({ stat, phiHour, method: 'ar1', amp: 0.5 })
					);
				}
			}
			// Other record shapes, the node's statistic.
			for (const [days, dt] of [
				[20, 1],
				[10, 0.25],
				[7, 1]
			]) {
				for (const phiHour of [0.5, 0.8]) {
					for (const blockHours of [6, 12]) {
						report(
							`band ${days}d dt${dt} phi${phiHour} block${blockHours} size`,
							rejectionRate({ days, dt, phiHour, blockHours, seed: 31337 })
						);
					}
				}
			}
		},
		7200000
	);
});
