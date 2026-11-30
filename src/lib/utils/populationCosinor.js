// @ts-nocheck
// Population-mean cosinor: one rhythm for a population, from one cosinor per individual.
//
// NO REFIT. The inputs are the per-individual results of single cosinor fits made at one
// common period: MESOR M_i, amplitude A_i and acrophase phi_i for individuals i = 1..k.
//
// REFERENCES
//   Bingham C, Arbogast B, Cornelissen Guillaume G, Lee JK, Halberg F. Inferential statistical
//     methods for estimating and comparing cosinor parameters. Chronobiologia 1982;9:397-439.
//   Nelson W, Tong YL, Lee JK, Halberg F. Methods for cosinor-rhythmometry. Chronobiologia
//     1979;6:305-323.
//   Cornelissen G. Cosinor-based rhythmometry. Theor Biol Med Model 2014;11:16
//     (doi:10.1186/1742-4682-11-16; open access). Equation numbers below are this paper's.
//   The 1979 and 1982 papers were not available to read; every formula here was checked
//   against Cornelissen 2014, which restates them.
//
// METHOD
//   1. Each individual's amplitude and acrophase become a vector:
//        beta_i = A_i cos(phi_i),  gamma_i = A_i sin(phi_i)
//      with phi_i the acrophase as an angle (hours: 2 pi * acrophase / period).
//      SIGN: AnCiR's acrophase is the TIME OF PEAK, y = M + A cos(2 pi (t - acrophase)/period)
//      = M + beta cos(wt) + gamma sin(wt) (utils/cosinor.js), so gamma = +A sin(phi).
//      Cornelissen writes y = M + A cos(wt + phi) with a negative phi, so gamma = -A sin(phi)
//      there. The two differ only by mirroring gamma, which changes neither the amplitude nor
//      F, and the acrophase comes back in whichever convention it went in.
//   2. Population estimates are the plain means over the k individuals (Eq. 20):
//        M* = mean(M_i), beta* = mean(beta_i), gamma* = mean(gamma_i)
//        A* = sqrt(beta*^2 + gamma*^2),  phi* = atan2(gamma*, beta*)
//   3. Variances and the covariance use the divisor k - 1 (Eq. 21):
//        s_b^2 = sum (beta_i - beta*)^2 / (k - 1), s_g^2 likewise,
//        s_bg = sum (beta_i - beta*)(gamma_i - gamma*) / (k - 1),  r = s_bg / (s_b s_g)
//   4. Zero-amplitude test (Eq. 24), F on (2, k - 2) degrees of freedom:
//        F = [k (k - 2) / (2 (k - 1))] * [1 / (1 - r^2)]
//            * [beta*^2 / s_b^2 - 2 r beta* gamma* / (s_b s_g) + gamma*^2 / s_g^2]
//      This is Hotelling's one-sample T^2 for two variables: T^2 = k m' S^-1 m,
//      F = (k - 2) / (2 (k - 1)) T^2.
//   5. MESOR confidence interval (Eq. 22): M* +/- t_{1-alpha/2}(k - 1) s_M / sqrt(k).
//   6. JOINT LIMITS (the default, opts.limits = 'joint'; step 7 gives the other kind).
//      Amplitude and acrophase limits come from the joint 1 - alpha confidence ellipse of
//      (beta*, gamma*) (Eq. 23): the points x with
//        (x - m)' S^-1 (x - m) <= c2,   c2 = 2 (k - 1) F_{1-alpha}(2, k - 2) / (k (k - 2)).
//      Cornelissen 2014 gives the limits in words, not formulas: the amplitude limits are
//      "the minimal and maximal distances from the pole (zero) to the error ellipse", and the
//      acrophase limits come from "drawing tangents from the pole to the error ellipse".
//      They are conservative (the region they bound is larger than the ellipse).
//
//      DERIVATION USED HERE (flagged for checking; it follows from the ellipse alone).
//      Write W = c2 S, so the ellipse is (x - m)' W^-1 (x - m) = 1.
//      Acrophase: rotate so axis 1 points along the mean vector, m = (A*, 0). With
//      u = m / A*, v = u turned a quarter turn anticlockwise:
//        W11 = u' W u (along the mean), W22 = v' W v (across it), W12 = u' W v.
//      A line through the pole with unit normal n touches the ellipse when
//      (n' m)^2 = n' W n (the support function of an ellipse). For a ray at angle d from the
//      mean direction, n = (-sin d, cos d), which gives
//        (A*^2 - W11) sin^2 d + 2 W12 sin d cos d - W22 cos^2 d = 0,
//      a quadratic in cot d with roots cot d = (W12 +/- q) / W22,
//        q = sqrt(W12^2 + (A*^2 - W11) W22).
//      Taking each ray on the side where it meets the ellipse:
//        d_high = atan2(W22, W12 + q),  d_low = atan2(-W22, q - W12),
//      and the limits are phi* + d_low and phi* + d_high. (When A*^2 > W11 this is the
//      familiar tan d = (-W12 +/- q) / (A*^2 - W11).)
//      Amplitude: the nearest and farthest points of the ellipse from the pole solve a
//      quartic, so they are found numerically: the boundary is x(theta) = m + L (cos theta,
//      sin theta) with L the Cholesky factor of W, |x|^2 is evaluated on a 1 degree grid and
//      the smallest and largest values are refined by a golden-section search.
//      The ellipse covers the pole exactly when F <= F_{1-alpha}(2, k - 2) (the test is not
//      significant at alpha). Then there is no lower amplitude limit and no acrophase limit
//      (every direction is inside the region), and those are returned as NaN. The upper
//      amplitude limit (the farthest point of the ellipse) is still defined and is returned.
//   7. SEPARATE LIMITS (opts.limits = 'separate'; the default 'joint' is step 6). One-at-a-time
//      limits for the amplitude and for the acrophase, as R cosinor2 0.2.1
//      population.cosinor.lm computes them; its help page attributes them to Bingham et al.
//      1982, and Cornelissen 2014 (Figure 4 caption) describes them as limits drawn to a
//      smaller ellipse. With t = t_{1-alpha/2}(k - 1) and u = m / A* the unit vector along the
//      mean:
//        amplitude:  A* +/- t sqrt(c22),  c22 = u' S u / k   (cosinor2's c22)
//        acrophase:  the two tangents from the pole (the formulas of step 6) to the smaller
//                    ellipse (x - m)' S^-1 (x - m) <= t^2 / k, that is W = (t^2 / k) S.
//      cosinor2 writes the acrophase limits as phi* + atan[(c23 t^2 +/- t sqrt(c33)
//      sqrt(A*^2 - (c22 c33 - c23^2) t^2 / c33)) / (A*^2 - c22 t^2)], which is the same pair of
//      tangents (checked numerically in populationCosinor.test.js). They are Fieller-type limits
//      for a direction. The amplitude limits are approximate: the direction they project onto
//      is itself estimated. The MESOR limits and the F test are the same in both modes.
//      DELIBERATE DEPARTURES from cosinor2, so the limits never contradict the test:
//      (a) when the F test is not significant at alpha (F <= F crit), no acrophase limits are
//          given (NaN), as in joint mode; cosinor2 still reports them. The lower amplitude
//          limit is then 0 (amplitudeLowerZeroByTest is set when the t-based value, which
//          cosinor2 reports, was positive): a positive lower limit would exclude zero amplitude,
//          which the test has just failed to reject (decided by David Cumin, 2026-12-01);
//      (b) a lower amplitude limit below zero is reported as 0 (amplitudeLowerTruncated is
//          set): an amplitude cannot be negative, so cutting the interval at 0 drops no
//          possible value and keeps its coverage; cosinor2 reports the negative number;
//      (c) whenever the test IS significant the acrophase limits are given. The pole is then
//          outside the joint ellipse, which contains the smaller one, so the tangents exist.
//          cosinor2 instead blanks them whenever its lower amplitude limit is below zero.
//
// The test uses only the variation BETWEEN individuals. How well each individual's own
// cosinor fitted does not enter it.
//
// Pure: no Svelte, no app state. Mirrored line for line by population_cosinor in
// tools/ancir_runtime.py and tools/ancir_runtime.R.
import tQuantile from '@stdlib/stats-base-dists-t-quantile';
import { pUpperFromF } from '$lib/utils/fdist.js';

const TWO_PI = 2 * Math.PI;

/** Fewest individuals the test can be computed for (the F test has k - 2 denominator df). */
export const POPULATION_COSINOR_MIN_K = 3;

/**
 * The kinds of amplitude and acrophase limits: 'joint' (the joint confidence ellipse, Cornelissen
 * 2014 Eq. 23; the default) or 'separate' (one at a time, Bingham et al. 1982, as cosinor2).
 */
export const POPULATION_COSINOR_LIMITS = ['joint', 'separate'];

/** Periods "differ" when their range exceeds this fraction of their mean (0.1 %). */
export const PERIOD_TOLERANCE = 1e-3;

/** S is treated as singular when det(S) <= this fraction of s_b^2 s_g^2 (that is, 1 - r^2). */
const SINGULAR_TOLERANCE = 1e-12;

const GRID_STEPS = 360;
const GOLDEN_ITERATIONS = 80;
const INV_PHI = (Math.sqrt(5) - 1) / 2;

/** A cell as a number; null, blank and non-numeric cells are NaN (a missing value). */
function cellValue(v) {
	if (v == null || typeof v === 'boolean') return NaN;
	if (typeof v === 'string' && v.trim() === '') return NaN;
	const n = Number(v);
	return Number.isFinite(n) ? n : NaN;
}

/** The length of one full turn in `unit`. */
function fullTurn(unit, period) {
	if (unit === 'degrees') return 360;
	if (unit === 'hours') return period;
	return TWO_PI;
}

/**
 * Upper quantile of F on (2, df2) degrees of freedom. With 2 numerator degrees of freedom the
 * upper tail is P(F > f) = (1 + 2 f / df2)^(-df2 / 2), which inverts in closed form.
 * (Python uses scipy.stats.f.ppf and R uses qf: the parity fixtures check this against both.)
 * @param {number} alpha  upper-tail probability
 * @param {number} df2
 */
export function fUpperQuantile2(alpha, df2) {
	return (df2 / 2) * (Math.pow(alpha, -2 / df2) - 1);
}

/** Golden-section minimum of `fn` on [lo, hi]; returns the smallest value found. */
function goldenMin(fn, lo, hi) {
	let a = lo;
	let b = hi;
	let c = b - INV_PHI * (b - a);
	let d = a + INV_PHI * (b - a);
	let fc = fn(c);
	let fd = fn(d);
	for (let i = 0; i < GOLDEN_ITERATIONS; i++) {
		if (fc < fd) {
			b = d;
			d = c;
			fd = fc;
			c = b - INV_PHI * (b - a);
			fc = fn(c);
		} else {
			a = c;
			c = d;
			fc = fd;
			d = a + INV_PHI * (b - a);
			fd = fn(d);
		}
	}
	return Math.min(fc, fd);
}

/**
 * Nearest and farthest distance from the pole to the ellipse (x - m)' W^-1 (x - m) = 1.
 * @returns {{min: number, max: number}}
 */
export function ellipsePoleDistances(m1, m2, w11, w12, w22) {
	const l11 = Math.sqrt(w11);
	const l21 = w12 / l11;
	const l22 = Math.sqrt(Math.max(0, w22 - l21 * l21));
	const dist2 = (theta) => {
		const ct = Math.cos(theta);
		const st = Math.sin(theta);
		const x1 = m1 + l11 * ct;
		const x2 = m2 + l21 * ct + l22 * st;
		return x1 * x1 + x2 * x2;
	};
	const negDist2 = (theta) => -dist2(theta);
	const step = TWO_PI / GRID_STEPS;
	let iMin = 0;
	let iMax = 0;
	let fMin = Infinity;
	let fMax = -Infinity;
	for (let i = 0; i < GRID_STEPS; i++) {
		const f = dist2(i * step);
		if (f < fMin) {
			fMin = f;
			iMin = i;
		}
		if (f > fMax) {
			fMax = f;
			iMax = i;
		}
	}
	const min2 = Math.min(fMin, goldenMin(dist2, (iMin - 1) * step, (iMin + 1) * step));
	const max2 = Math.max(fMax, -goldenMin(negDist2, (iMax - 1) * step, (iMax + 1) * step));
	return { min: Math.sqrt(Math.max(0, min2)), max: Math.sqrt(max2) };
}

/**
 * The two rays from the pole that touch the ellipse (x - m)' W^-1 (x - m) = 1, as angles
 * (radians) measured from the direction of m; `low` is negative and `high` positive. Only
 * meaningful when the pole lies outside the ellipse (NaN otherwise). See the derivation at
 * the top of this file.
 * @returns {{low: number, high: number}}
 */
export function ellipsePoleTangents(m1, m2, w11, w12, w22) {
	const amp = Math.sqrt(m1 * m1 + m2 * m2);
	// Rotate W so axis 1 lies along the mean vector.
	const u1 = m1 / amp;
	const u2 = m2 / amp;
	const wAlong = u1 * u1 * w11 + 2 * u1 * u2 * w12 + u2 * u2 * w22;
	const wAcross = u2 * u2 * w11 - 2 * u1 * u2 * w12 + u1 * u1 * w22;
	const wCross = u1 * u2 * (w22 - w11) + (u1 * u1 - u2 * u2) * w12;
	const q = Math.sqrt(wCross * wCross + (amp * amp - wAlong) * wAcross);
	return { low: Math.atan2(-wAcross, q - wCross), high: Math.atan2(wAcross, wCross + q) };
}

/** Wrap an angle (in units of `full` per turn) to [0, full), or to (-full/2, full/2]. */
function wrapTurn(value, full, signed) {
	if (!Number.isFinite(value) || !(full > 0)) return NaN;
	let w = value - Math.floor(value / full) * full;
	// A mean a rounding error below zero would otherwise read as a full turn (24 h, not 0).
	if (w >= full || full - w < 1e-9 * full) w = 0;
	if (signed && w > full / 2) w -= full;
	return w;
}

/**
 * Population-mean cosinor from per-individual MESOR, amplitude and acrophase.
 *
 * A row (individual) is used only when every supplied column has a number in it; other rows
 * are dropped and counted in `nDropped`.
 *
 * @param {object} input
 * @param {any[]|null} [input.mesor]   one MESOR per individual (optional: null gives NaN MESOR outputs)
 * @param {any[]} input.amplitude      one amplitude per individual
 * @param {any[]} input.acrophase      one acrophase per individual, in `unit`
 * @param {any[]|null} [input.period]  one fitted period per individual (optional; checked for
 *   agreement, and its mean is the period used for an hours acrophase)
 * @param {object} [opts]
 * @param {'hours'|'radians'|'degrees'} [opts.unit='hours']  the unit of the acrophases
 * @param {number} [opts.period=24]  the cycle length for an hours acrophase when no period
 *   column is given
 * @param {number} [opts.alpha=0.05]  1 - alpha is the confidence level
 * @param {'joint'|'separate'} [opts.limits='joint']  which amplitude and acrophase limits
 *   (steps 6 and 7 above); anything else is 'joint'
 * @returns {object} see the fields set below; `ok` is false when nothing could be computed
 */
export function populationCosinor(input, opts = {}) {
	const unit = opts.unit === 'radians' || opts.unit === 'degrees' ? opts.unit : 'hours';
	const limits = opts.limits === 'separate' ? 'separate' : 'joint';
	const alphaIn = Number(opts.alpha);
	const alpha = alphaIn > 0 && alphaIn < 1 ? alphaIn : 0.05;
	const periodArg = Number(opts.period) > 0 ? Number(opts.period) : 24;

	const ampIn = input?.amplitude ?? [];
	const acrIn = input?.acrophase ?? [];
	const mesIn = input?.mesor ?? null;
	const perIn = input?.period ?? null;
	const nRows = Math.max(ampIn.length, acrIn.length, mesIn ? mesIn.length : 0);

	// Keep the rows where every supplied column has a value.
	const M = [];
	const A = [];
	const PHI = [];
	const P = [];
	for (let i = 0; i < nRows; i++) {
		const a = cellValue(ampIn[i]);
		const ph = cellValue(acrIn[i]);
		const mm = mesIn ? cellValue(mesIn[i]) : 0;
		const pp = perIn ? cellValue(perIn[i]) : 0;
		if (Number.isNaN(a) || Number.isNaN(ph) || Number.isNaN(mm) || Number.isNaN(pp)) continue;
		A.push(a);
		PHI.push(ph);
		M.push(mm);
		P.push(pp);
	}
	const k = A.length;

	const out = {
		ok: false,
		reason: null, // 'tooFew' when k < 3
		k,
		nRows,
		nDropped: nRows - k,
		unit,
		alpha,
		limits, // 'joint' | 'separate': which amplitude and acrophase limits
		hasMesor: !!mesIn,
		periodUsed: NaN, // the cycle length used for an hours acrophase
		periodMin: NaN,
		periodMax: NaN,
		periodsDiffer: false, // a period column was given and its values disagree
		mesor: NaN,
		mesorCI: [NaN, NaN],
		amplitude: NaN,
		amplitudeCI: [NaN, NaN],
		acrophase: NaN,
		acrophaseCI: [NaN, NaN],
		beta: NaN,
		gamma: NaN,
		sBeta: NaN,
		sGamma: NaN,
		r: NaN,
		F: NaN,
		df1: 2,
		df2: k - 2,
		pValue: NaN,
		fCrit: NaN,
		singular: false, // the individual vectors lie on one line: no test, no ellipse
		coversPole: false, // the confidence ellipse contains zero amplitude
		amplitudeLowerTruncated: false, // separate limits: a lower limit below 0 is reported as 0
		amplitudeLowerZeroByTest: false, // separate limits: F not significant, so a positive lower limit is reported as 0
		signedPhase: false // acrophase reported in (-half, half] because an input was negative
	};
	if (k < POPULATION_COSINOR_MIN_K) {
		out.reason = 'tooFew';
		return out;
	}

	// The period: the period column's mean when one is given, else the setting.
	let period = periodArg;
	if (perIn) {
		let pSum = 0;
		let pMin = Infinity;
		let pMax = -Infinity;
		for (let i = 0; i < k; i++) {
			pSum += P[i];
			if (P[i] < pMin) pMin = P[i];
			if (P[i] > pMax) pMax = P[i];
		}
		const pMean = pSum / k;
		out.periodMin = pMin;
		out.periodMax = pMax;
		out.periodsDiffer = pMax - pMin > PERIOD_TOLERANCE * Math.abs(pMean);
		if (pMean > 0) period = pMean;
	}
	out.periodUsed = period;
	const full = fullTurn(unit, period);
	const toRad = TWO_PI / full;

	// 1-2. Vectors and their means.
	let sumM = 0;
	let sumB = 0;
	let sumG = 0;
	let anyNegative = false;
	const B = new Array(k);
	const G = new Array(k);
	for (let i = 0; i < k; i++) {
		const ang = PHI[i] * toRad;
		B[i] = A[i] * Math.cos(ang);
		G[i] = A[i] * Math.sin(ang);
		sumM += M[i];
		sumB += B[i];
		sumG += G[i];
		if (PHI[i] < 0) anyNegative = true;
	}
	const mBar = sumM / k;
	const bBar = sumB / k;
	const gBar = sumG / k;
	const amp = Math.sqrt(bBar * bBar + gBar * gBar);
	const phi = Math.atan2(gBar, bBar);

	// 3. Variances and covariance, divisor k - 1.
	let ssM = 0;
	let ssB = 0;
	let ssG = 0;
	let ssBG = 0;
	for (let i = 0; i < k; i++) {
		const dm = M[i] - mBar;
		const db = B[i] - bBar;
		const dg = G[i] - gBar;
		ssM += dm * dm;
		ssB += db * db;
		ssG += dg * dg;
		ssBG += db * dg;
	}
	const varM = ssM / (k - 1);
	const varB = ssB / (k - 1);
	const varG = ssG / (k - 1);
	const covBG = ssBG / (k - 1);

	out.ok = true;
	out.signedPhase = anyNegative;
	out.beta = bBar;
	out.gamma = gBar;
	out.amplitude = amp;
	out.acrophase = amp > 0 ? wrapTurn(phi / toRad, full, anyNegative) : NaN;
	out.sBeta = Math.sqrt(varB);
	out.sGamma = Math.sqrt(varG);

	// 5. MESOR and its t interval.
	if (mesIn) {
		const half = tQuantile(1 - alpha / 2, k - 1) * Math.sqrt(varM / k);
		out.mesor = mBar;
		out.mesorCI = [mBar - half, mBar + half];
	}

	// 4. Zero-amplitude F test.
	const det = varB * varG - covBG * covBG;
	if (!(det > SINGULAR_TOLERANCE * varB * varG)) {
		out.singular = true;
		return out;
	}
	const sB = Math.sqrt(varB);
	const sG = Math.sqrt(varG);
	const r = covBG / (sB * sG);
	const quad = (bBar * bBar) / varB - (2 * r * bBar * gBar) / (sB * sG) + (gBar * gBar) / varG;
	const F = ((k * (k - 2)) / (2 * (k - 1))) * (1 / (1 - r * r)) * quad;
	const fCrit = fUpperQuantile2(alpha, k - 2);
	out.r = r;
	out.F = F;
	out.pValue = pUpperFromF(F, 2, k - 2);
	out.fCrit = fCrit;
	out.coversPole = !(F > fCrit);

	// 7. Separate limits: the smaller ellipse W = (t^2 / k) S (cosinor2's limits, except (a) to
	// (c) in the header).
	if (limits === 'separate') {
		const tq = tQuantile(1 - alpha / 2, k - 1);
		const s = (tq * tq) / k;
		const w11 = s * varB;
		const w12 = s * covBG;
		const w22 = s * varG;
		const u1 = bBar / amp;
		const u2 = gBar / amp;
		// t sqrt(u' S u / k): the ellipse's half-extent along the mean direction.
		const half = Math.sqrt(u1 * u1 * w11 + 2 * u1 * u2 * w12 + u2 * u2 * w22);
		let low = amp - half;
		if (low < 0) {
			low = 0;
			out.amplitudeLowerTruncated = true;
		} else if (out.coversPole && low > 0) {
			// Departure (a): the test did not reject zero amplitude, so neither does the interval.
			low = 0;
			out.amplitudeLowerZeroByTest = true;
		}
		out.amplitudeCI = [low, amp + half];
		if (out.coversPole) return out;
		const tan = ellipsePoleTangents(bBar, gBar, w11, w12, w22);
		out.acrophaseCI = [out.acrophase + tan.low / toRad, out.acrophase + tan.high / toRad];
		return out;
	}

	// 6. Limits from the confidence ellipse (x - m)' W^-1 (x - m) = 1, W = c2 S.
	const c2 = (2 * (k - 1) * fCrit) / (k * (k - 2));
	const w11 = c2 * varB;
	const w12 = c2 * covBG;
	const w22 = c2 * varG;
	const dist = ellipsePoleDistances(bBar, gBar, w11, w12, w22);
	if (out.coversPole) {
		out.amplitudeCI = [NaN, dist.max];
		return out;
	}
	out.amplitudeCI = [dist.min, dist.max];
	const tan = ellipsePoleTangents(bBar, gBar, w11, w12, w22);
	// Not wrapped, so low <= acrophase <= high even across the cycle's seam (as Cosinor's CI).
	out.acrophaseCI = [out.acrophase + tan.low / toRad, out.acrophase + tan.high / toRad];
	return out;
}
