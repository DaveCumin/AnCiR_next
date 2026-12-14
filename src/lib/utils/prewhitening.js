// @ts-nocheck
/**
 * Prewhitening: iterative Lomb-Scargle with sinusoid subtraction, the multi-frequency search
 * of asteroseismology. Mirrored in tools/ancir_runtime.py (prewhiten) and tools/ancir_runtime.R
 * (prewhiten); the pure-prewhiten-* and tp-prewhitening-* parity fixtures pin all three.
 *
 * WHY. One periodogram reports one peak. A weak rhythm beside a strong one (24.8 h at one fifth
 * the amplitude of a 24.0 h rhythm, 14 days hourly: Refinetti, Cornelissen and Halberg 2007,
 * Biological Rhythm Research 38:275, Table II and Figure 19) is unresolved: the two lie closer
 * in frequency than 1 / record length, so every single-peak method reports one period near
 * 24.0 h. Refinetti et al. found the second with a "recursive Lomb-Scargle periodogram" whose
 * description is too short to reproduce. Prewhitening is the defined, standard procedure for
 * the same job. Period04 (Lenz and Breger 2005, IAU Symposium 224, pp. 786-790,
 * doi:10.1017/S1743921305009750) combines "scanning single-frequency techniques (Fourier as
 * well as reduction of residuals)" with "multiple-frequency analyses (least-squares fitting to
 * the data)": find the highest peak, fit it, subtract, search the residuals again, and refit
 * every frequency found so far together.
 *
 * THE STEPS (deterministic):
 *   1. Lomb-Scargle of the current residuals (the data at step 1) over the period range, on
 *      the app's grid with its Nyquist floor (periodogram.js runPeriodogramCalculation,
 *      lombScargleGrid). The highest peak (periodogramPeakIndex) and its family-wise p, Baluev's
 *      (2008) false-alarm probability over the band (peakFamilywiseP).
 *   2. Stop when that p is not below alpha (or there is no peak, or K components are found,
 *      or too few points remain for another component). The rejected peak is reported.
 *   3. Otherwise fit a sinusoid at the peak by least squares, the period refined from the grid
 *      value: model c + a cos(2 pi f t) + b sin(2 pi f t), f free (fitSinusoids below).
 *      With `refitAll` (the default, as Period04's simultaneous fit), every component found so
 *      far is refitted jointly with the new one, all periods, amplitudes and phases free, and
 *      the residuals are the ORIGINAL data minus the joint model. Without it each component is
 *      fitted to the residuals once and kept; the residuals are the data minus the sum.
 *   4. Repeat from 1.
 *
 * THE FIT. Nonlinear least squares on theta = [c, a1, b1, f1, a2, b2, f2, ...] by damped
 * Gauss-Newton steps (the Levenberg-Marquardt scheme: (J'J + lambda diag(J'J)) delta = J'r,
 * lambda divided by 10 after a step that lowers the residual sum of squares and multiplied by
 * 10 after one that does not), from the grid frequency and the linear least-squares amplitudes
 * there. Fixed constants (FIT_*), so the three runtimes take the same steps. Amplitude
 * A = sqrt(a^2 + b^2); the peak time (acrophase) is atan2(b, a) / (2 pi f), wrapped to
 * [0, period), hours after x = 0 (hours after the first sample for a time x), as Cosinor.
 *
 * THE p IS OPTIMISTIC. The false-alarm probability of a later component is computed on
 * residuals as if they were the data: it ignores that the earlier components were chosen as
 * the highest peaks and fitted (their degrees of freedom are not removed), and nothing
 * corrects across steps. It is a stopping rule, not a test. Confirm a weak component another
 * way (the Surrogate Test node, a longer record, a replicate).
 *
 * @module
 */
import { runPeriodogramCalculation } from './periodogram.js';
import { periodogramPeakIndex, peakFamilywiseP } from './periodogramPeak.js';
import { validPairs } from './validPairs.js';
import { wrapToPeriod } from './cosinorAddons.js';

export const PREWHITEN_DEFAULTS = Object.freeze({
	periodMin: 20,
	periodMax: 28,
	periodStep: 0.1,
	maxComponents: 3,
	alpha: 0.05,
	refitAll: true
});

/** The most components a node may ask for. */
export const PREWHITEN_MAX_COMPONENTS = 10;

/** Levenberg-Marquardt constants: the same in the Python and R ports. */
export const FIT_MAX_ITER = 200;
const FIT_LAMBDA0 = 1e-3;
const FIT_LAMBDA_MIN = 1e-12;
const FIT_LAMBDA_MAX = 1e12;
/** Stop when an accepted step lowers the residual sum of squares by less than this share. */
const FIT_REL_TOL = 1e-12;
/** A pivot below this share of the largest diagonal entry is singular. */
const PIVOT_TOL = 1e-14;

const TWO_PI = 2 * Math.PI;

/**
 * Solve A x = b (A square, copied) by Gaussian elimination with partial pivoting. Null when
 * A is singular to working precision.
 * @param {number[][]} A
 * @param {number[]} b
 * @returns {number[]|null}
 */
export function solveLinear(A, b) {
	const n = b.length;
	const M = A.map((row, i) => [...row, b[i]]);
	let scale = 0;
	for (let i = 0; i < n; i++) scale = Math.max(scale, Math.abs(M[i][i]));
	if (!(scale > 0) || !Number.isFinite(scale)) return null;
	for (let k = 0; k < n; k++) {
		let piv = k;
		for (let i = k + 1; i < n; i++) if (Math.abs(M[i][k]) > Math.abs(M[piv][k])) piv = i;
		if (!(Math.abs(M[piv][k]) > PIVOT_TOL * scale)) return null;
		if (piv !== k) [M[k], M[piv]] = [M[piv], M[k]];
		for (let i = k + 1; i < n; i++) {
			const m = M[i][k] / M[k][k];
			if (m === 0) continue;
			for (let j = k; j <= n; j++) M[i][j] -= m * M[k][j];
		}
	}
	const x = new Array(n).fill(0);
	for (let i = n - 1; i >= 0; i--) {
		let s = M[i][n];
		for (let j = i + 1; j < n; j++) s -= M[i][j] * x[j];
		x[i] = s / M[i][i];
	}
	return x.every(Number.isFinite) ? x : null;
}

/** The model c + sum_j a_j cos(2 pi f_j t) + b_j sin(2 pi f_j t) at one time. */
export function sinusoidModelAt(theta, t) {
	let v = theta[0];
	for (let j = 1; j + 2 < theta.length; j += 3) {
		const w = TWO_PI * theta[j + 2] * t;
		v += theta[j] * Math.cos(w) + theta[j + 1] * Math.sin(w);
	}
	return v;
}

function rssOf(theta, t, y) {
	let s = 0;
	for (let i = 0; i < t.length; i++) {
		const r = y[i] - sinusoidModelAt(theta, t[i]);
		s += r * r;
	}
	return s;
}

/**
 * Linear least squares of c + a cos(2 pi f t) + b sin(2 pi f t) at a fixed f.
 * @returns {number[]|null} [c, a, b]
 */
export function linearSinusoidFit(t, y, f) {
	const A = [
		[0, 0, 0],
		[0, 0, 0],
		[0, 0, 0]
	];
	const g = [0, 0, 0];
	for (let i = 0; i < t.length; i++) {
		const w = TWO_PI * f * t[i];
		const row = [1, Math.cos(w), Math.sin(w)];
		for (let p = 0; p < 3; p++) {
			g[p] += row[p] * y[i];
			for (let q = 0; q < 3; q++) A[p][q] += row[p] * row[q];
		}
	}
	return solveLinear(A, g);
}

/**
 * Nonlinear least squares of the multi-sinusoid model, every frequency free (see the module
 * header, THE FIT). Returns the start unchanged when no step lowers the residual sum of squares.
 *
 * @param {number[]} t
 * @param {number[]} y
 * @param {number[]} start  [c, a1, b1, f1, ...]
 * @returns {{theta:number[], rss:number, iterations:number}}
 */
export function fitSinusoids(t, y, start) {
	const p = start.length;
	let theta = [...start];
	let rss = rssOf(theta, t, y);
	let lambda = FIT_LAMBDA0;
	let iter = 0;
	for (; iter < FIT_MAX_ITER; iter++) {
		const JtJ = Array.from({ length: p }, () => new Array(p).fill(0));
		const Jtr = new Array(p).fill(0);
		const row = new Array(p);
		for (let i = 0; i < t.length; i++) {
			row[0] = 1;
			let m = theta[0];
			for (let j = 1; j + 2 < p; j += 3) {
				const w = TWO_PI * theta[j + 2] * t[i];
				const c = Math.cos(w);
				const s = Math.sin(w);
				row[j] = c;
				row[j + 1] = s;
				row[j + 2] = TWO_PI * t[i] * (theta[j + 1] * c - theta[j] * s);
				m += theta[j] * c + theta[j + 1] * s;
			}
			const r = y[i] - m;
			for (let a = 0; a < p; a++) {
				Jtr[a] += row[a] * r;
				for (let b = a; b < p; b++) JtJ[a][b] += row[a] * row[b];
			}
		}
		for (let a = 0; a < p; a++) for (let b = 0; b < a; b++) JtJ[a][b] = JtJ[b][a];
		let accepted = false;
		let gain = 0;
		while (lambda <= FIT_LAMBDA_MAX) {
			const A = JtJ.map((r, a) => r.map((v, b) => (a === b ? v * (1 + lambda) : v)));
			const delta = solveLinear(A, Jtr);
			if (delta) {
				const cand = theta.map((v, k) => v + delta[k]);
				let ok = cand.every(Number.isFinite);
				for (let j = 3; ok && j < p; j += 3) if (!(cand[j] > 0)) ok = false;
				if (ok) {
					const rc = rssOf(cand, t, y);
					if (rc < rss) {
						gain = (rss - rc) / rss;
						theta = cand;
						rss = rc;
						lambda = Math.max(lambda / 10, FIT_LAMBDA_MIN);
						accepted = true;
						break;
					}
				}
			}
			lambda *= 10;
		}
		if (!accepted || !(gain >= FIT_REL_TOL)) break;
	}
	return { theta, rss, iterations: iter };
}

/** Period, amplitude and peak time of component j (0-based) of theta. */
function componentOf(theta, j) {
	const a = theta[1 + 3 * j];
	const b = theta[2 + 3 * j];
	const f = theta[3 + 3 * j];
	const period = 1 / f;
	return {
		period,
		frequency: f,
		amplitude: Math.hypot(a, b),
		acrophase: wrapToPeriod((Math.atan2(b, a) / TWO_PI) * period, period)
	};
}

/**
 * Prewhiten one series (see the module header).
 *
 * @param {ArrayLike<any>} times  x (hours since the first sample for a time column)
 * @param {ArrayLike<any>} values y
 * @param {object} [opts]  periodMin, periodMax, periodStep, maxComponents, alpha, refitAll
 * @returns {{
 *   components: {period:number, frequency:number, amplitude:number, acrophase:number,
 *     power:number, fap:number, gridPeriod:number}[],
 *   steps: {gridPeriod:number, power:number, fap:number, accepted:boolean}[],
 *   stopReason: 'alpha'|'max'|'noPeak'|'tooFewPoints',
 *   mesor:number, theta:number[], nObs:number,
 *   model:(t:number)=>number
 * }}
 */
export function prewhiten(times, values, opts = {}) {
	const o = { ...PREWHITEN_DEFAULTS, ...opts };
	const K = Math.max(0, Math.min(PREWHITEN_MAX_COMPONENTS, Math.trunc(Number(o.maxComponents))));
	const alpha = Number(o.alpha);
	const refitAll = o.refitAll !== false;
	const { tt, yy } = validPairs(times ?? [], values ?? []);
	const t = tt.map(Number); // Number-ok: validPairs keeps only usable values
	const y = yy.map(Number); // Number-ok: as above
	const n = t.length;
	let mean = 0;
	for (const v of y) mean += v;
	mean = n ? mean / n : NaN;

	// theta of the model so far; with refitAll one joint vector, else the sum of fits.
	let theta = [mean];
	let resid = y.map((v) => v - mean);
	const meta = []; // discovery power, fap and grid period per accepted component
	const steps = [];
	let stopReason = 'max';
	for (let k = 0; k < K; k++) {
		// Another component adds 3 parameters; keep at least 2 residual degrees of freedom and
		// Baluev's n >= 5.
		if (n < Math.max(5, 3 * (k + 1) + 3)) {
			stopReason = 'tooFewPoints';
			break;
		}
		const res = runPeriodogramCalculation({
			method: 'Lomb-Scargle',
			xData: t,
			yData: resid,
			periodMin: Number(o.periodMin),
			periodMax: Number(o.periodMax),
			periodSteps: Number(o.periodStep),
			background: 'white'
		});
		const idx = periodogramPeakIndex(res);
		if (idx < 0) {
			stopReason = 'noPeak';
			break;
		}
		const fap = peakFamilywiseP(res, idx);
		const step = { gridPeriod: res.x[idx], power: res.y[idx], fap, accepted: false };
		steps.push(step);
		if (!(fap < alpha)) {
			stopReason = 'alpha';
			break;
		}
		const f0 = 1 / res.x[idx];
		const lin = linearSinusoidFit(t, resid, f0);
		if (!lin) {
			stopReason = 'noPeak';
			break;
		}
		if (refitAll) {
			const start = [theta[0] + lin[0], ...theta.slice(1), lin[1], lin[2], f0];
			theta = fitSinusoids(t, y, start).theta;
		} else {
			const one = fitSinusoids(t, resid, [lin[0], lin[1], lin[2], f0]).theta;
			theta = [theta[0] + one[0], ...theta.slice(1), one[1], one[2], one[3]];
		}
		step.accepted = true;
		meta.push({ power: step.power, fap, gridPeriod: step.gridPeriod });
		resid = y.map((v, i) => v - sinusoidModelAt(theta, t[i]));
	}

	const components = meta.map((m, j) => ({ ...componentOf(theta, j), ...m }));
	const model = (x) => sinusoidModelAt(theta, x);
	return { components, steps, stopReason, mesor: theta[0], theta, nObs: n, model };
}
