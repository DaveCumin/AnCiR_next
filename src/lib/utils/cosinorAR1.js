// @ts-nocheck
//
// Fixed-period cosinor with AR(1) errors, by exact Gaussian maximum likelihood (TODO A19).
//
// WHY
//
// The ordinary cosinor (fitCosinorFixed) assumes independent errors. Activity and temperature
// records are autocorrelated: what the rhythm leaves behind drifts slowly, so neighbouring
// residuals are alike. Least squares still gives sensible coefficients, but its standard
// errors, confidence limits and F-test p-value are then far too small.
//
// THE MODEL
//
//   y(t) = M + sum_k [ beta_k cos(k w t) + gamma_k sin(k w t) ] + e(t),   w = 2 pi / period
//   e(t_i) = rho_i e(t_(i-1)) + a_i,   rho_i = phi^(k_i),   k_i = (t_i - t_(i-1)) / step
//
// with e stationary (marginal variance sigma^2 / (1 - phi^2)) and a_i independent normal with
// variance sigma^2 (1 - rho_i^2) / (1 - phi^2), so every e(t_i) has the same variance. On an
// even grid (every k_i = 1) this is the textbook regression with AR(1) errors; with whole-step
// gaps (k_i = 2, 3, ...) it is the same process with observations missing, whose exact
// likelihood a Kalman filter also gives (Jones 1980); on an uneven x it is the continuous-time
// AR(1) (Ornstein-Uhlenbeck) process sampled at the observed times (Jones 1981).
//
// THE FIT (exact ML; Beach and MacKinnon 1978)
//
// For a given phi the model is linear in (M, beta, gamma). The Prais-Winsten transform
// z_0 = sqrt(1 - phi^2) y_0, z_i = w_i (y_i - rho_i y_(i-1)), w_i = sqrt((1 - phi^2)/(1 - rho_i^2)),
// applied to y and to every column of the design matrix, makes the errors independent with
// variance sigma^2, so generalised least squares (ordinary least squares on the transformed
// data) gives the coefficients, sigma^2 = S / n, and the log-likelihood concentrated on phi:
//
//   l(phi) = -n/2 (log(2 pi S(phi) / n) + 1) + sum_i log w_i.
//
// phi is then chosen to maximise l. Maximising l by its VALUE pins phi only to about 1e-7
// (l is flat at its maximum), so the ports would differ in the 7th figure; instead the
// maximum is found as the root of the analytic derivative dl/dphi (by the envelope theorem
// dS/dphi is the partial derivative with the coefficients held at their GLS values), which is
// steep there. Search: dl/dphi on a grid of AR1_GRID_POINTS values phi = tanh(u), u evenly
// spaced in [-AR1_GRID_U, AR1_GRID_U] (|phi| <= 0.99998), every + to - sign change bisected to
// machine precision, and the highest likelihood among them wins. Deterministic (no random
// starts), so JS, Python and R choose the same root.
//
// INFERENCE (asymptotic maximum likelihood, as R arima and statsmodels SARIMAX report it)
//
// - Covariance of (coefficients, phi): the inverse of the observed information of the
//   log-likelihood with sigma^2 concentrated out, whose inverse has the same (coefficients,
//   phi) block as the full information (Pawitan 2001, In All Likelihood, Oxford University
//   Press, section 3.4). The Hessian is a central difference of the analytic gradient. The
//   information is block-diagonal between the regression and AR parameters only in
//   expectation, so this is a little wider than the GLS covariance sigma^2 (Z'Z)^-1 at the
//   fitted phi (used as the fallback, and when phi = 0 is on its bound on an uneven x);
//   it is what R arima and statsmodels SARIMAX (cov_type 'approx') report.
//   Amplitude and acrophase SEs by the delta method, as fitCosinorFixed. Limits are
//   estimate +/- z SE (normal quantile), not t.
// - The rhythm p-value is the likelihood-ratio test of zero amplitude against the
//   MESOR-plus-AR(1) model (chi-square with 2 * nHarmonics df). Each harmonic's own p (used
//   for the acrophase CI rule, FIT-7) is the Wald chi-square on 2 df.
// - AIC = -2 l + 2 (nCoefficients + 2): the coefficients, phi and sigma^2, the count R arima
//   and statsmodels use.
//
// REFUSALS (a plain message, no fit): duplicate x values (an AR(1) needs one value per time),
// fewer than nCoefficients + 3 points, a fit whose phi runs to the edge of the search
// (|phi| > 0.99998), or errors that stay correlated across the whole record,
// |phi|^(span/step) > 1/e. Exact ML keeps phi below 1 even for a trend or a random walk (the
// stationary first observation pays for phi near 1), so the edge alone seldom triggers: a
// linear trend fits phi = 0.99996 on 240 hourly points. With that much persistence the record
// cannot tell a stationary AR(1) from a random walk or a trend, and the MESOR and its
// limits mean nothing; a trend or a much slower cycle is in the data.
//
// References:
//   Beach CM, MacKinnon JG (1978). A maximum likelihood procedure for regression with
//     autocorrelated errors. Econometrica 46(1):51-58.
//   Prais SJ, Winsten CB (1954). Trend estimators and serial correlation. Cowles Commission
//     Discussion Paper 383.
//   Jones RH (1980). Maximum likelihood fitting of ARMA models to time series with missing
//     observations. Technometrics 22(3):389-395.
//   Jones RH (1981). Fitting a continuous time autoregression to discrete data. In Findley DF
//     (ed.), Applied Time Series Analysis II, Academic Press, 651-682.
//   Brockwell PJ, Davis RA (2002). Introduction to Time Series and Forecasting, 2nd ed.,
//     Springer (section 6.6, regression with ARMA errors).
//   Bingham C, Arbogast B, Guillaume GC, Lee JK, Halberg F (1982). Inferential statistical
//     methods for estimating and comparing cosinor parameters. Chronobiologia 9:397-439.
//   Cornelissen G (2014). Cosinor-based rhythmometry. Theor Biol Med Model 11:16.
//
// The Python (tools/ancir_runtime.py fit_cosinor_ar1) and R (tools/ancir_runtime.R) ports
// follow this file step for step; tools/test_cosinor_ar1_reference.py checks it against
// statsmodels SARIMAX and R arima.

import { KahanSum } from './numerics.js';
import quantile_chisq from '@stdlib/stats-base-dists-chisquare-quantile';
import { acrophaseCIDetermined, solveLinearSystem } from './cosinor.js';

/** Half-width of the phi search in u = atanh(phi): |phi| <= tanh(6) = 0.99998771. */
export const AR1_GRID_U = 6;
/** Grid points over [-AR1_GRID_U, AR1_GRID_U] (u step 0.1); half + 1 over [0, U] when uneven. */
export const AR1_GRID_POINTS = 121;
/** A step within this relative distance of a whole number of base steps counts as whole. */
export const AR1_STEP_RTOL = 1e-6;
const BISECT_MAX = 200;
// A later root replaces the best only if its log-likelihood is higher by more than this
// relative margin, so the ports agree on ties (as START_TIE_RTOL in cosinor.js).
const ROOT_TIE_RTOL = 1e-12;

/**
 * How the x values are spaced, for the AR(1) error model. Sorts (stably) by x.
 * @param {number[]} t  finite x values
 * @returns {{order:number[], k:number[], step:number, sampling:'regular'|'gaps'|'uneven',
 *   refusal:string|null}}  k[i] = (t_i - t_(i-1)) / step in sorted order (k[0] unused)
 */
export function ar1Sampling(t) {
	const n = t.length;
	const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => t[a] - t[b] || a - b);
	const steps = [];
	let step = Infinity;
	for (let i = 1; i < n; i++) {
		const d = t[order[i]] - t[order[i - 1]];
		steps.push(d);
		if (d < step) step = d;
	}
	if (!(step > 0)) {
		return {
			order,
			k: [],
			step: NaN,
			sampling: 'uneven',
			refusal:
				'Two or more rows share the same x value, and an AR(1) error model needs one value per time point. Average or bin the repeated times first (Bin Data), then fit.'
		};
	}
	let regular = true;
	let gaps = false;
	const k = [NaN];
	for (const d of steps) {
		const ratio = d / step;
		const whole = Math.round(ratio);
		if (Math.abs(ratio - whole) > AR1_STEP_RTOL * whole) regular = false;
		if (whole > 1) gaps = true;
		k.push(ratio);
	}
	if (regular) for (let i = 1; i < n; i++) k[i] = Math.round(k[i]);
	return {
		order,
		k,
		step,
		sampling: regular ? (gaps ? 'gaps' : 'regular') : 'uneven',
		refusal: null
	};
}

/**
 * The Prais-Winsten weights at one phi: rho_i = phi^k_i, w_i = sqrt((1 - phi^2)/(1 - rho_i^2))
 * (w_0 = sqrt(1 - phi^2)), and their derivatives drho_i and dlogw_i = d log w_i / d phi.
 */
function ar1Weights(phi, k, n) {
	const q = 1 - phi * phi;
	const w = new Array(n);
	const rho = new Array(n);
	const drho = new Array(n);
	const dlogw = new Array(n);
	w[0] = Math.sqrt(q);
	rho[0] = 0;
	drho[0] = 0;
	dlogw[0] = -phi / q;
	for (let i = 1; i < n; i++) {
		const r = Math.pow(phi, k[i]);
		const dr = k[i] * Math.pow(phi, k[i] - 1);
		const c = 1 - r * r;
		rho[i] = r;
		drho[i] = dr;
		w[i] = Math.sqrt(q / c);
		dlogw[i] = -phi / q + (r * dr) / c;
	}
	return { w, rho, drho, dlogw };
}

/**
 * The gradient of the log-likelihood with sigma^2 concentrated out, at ANY coefficients
 * `coef` and phi (not only the GLS ones): [dl/dcoef_0, ..., dl/dcoef_(p-1), dl/dphi], with
 * l = -n/2 log(S / n) + sum log w + const and S the transformed residuals' sum of squares.
 */
function ar1Gradient(coef, phi, X, y, k) {
	const n = y.length;
	const p = X[0].length;
	const { w, rho, drho, dlogw } = ar1Weights(phi, k, n);
	const r = new Array(n);
	for (let i = 0; i < n; i++) {
		let f = 0;
		for (let a = 0; a < p; a++) f += X[i][a] * coef[a];
		r[i] = y[i] - f;
	}
	const S = new KahanSum();
	const dS = new KahanSum();
	const dLogW = new KahanSum();
	const rz = Array.from({ length: p }, () => new KahanSum());
	for (let i = 0; i < n; i++) {
		const innov = i > 0 ? r[i] - rho[i] * r[i - 1] : r[i];
		const rt = w[i] * innov;
		const drt = w[i] * dlogw[i] * innov - (i > 0 ? w[i] * drho[i] * r[i - 1] : 0);
		S.add(rt * rt);
		dS.add(2 * rt * drt);
		dLogW.add(dlogw[i]);
		for (let a = 0; a < p; a++) {
			rz[a].add(rt * w[i] * (X[i][a] - (i > 0 ? rho[i] * X[i - 1][a] : 0)));
		}
	}
	const s = S.value;
	return [...rz.map((acc) => (n * acc.value) / s), ((-n / 2) * dS.value) / s + dLogW.value];
}

/**
 * The covariance of (coefficients, phi) as the inverse of the observed information, -H, of
 * the sigma^2-concentrated log-likelihood at the maximum (which has the same inverse block as
 * the full information on coefficients, phi and sigma^2). H by central differences of the
 * analytic gradient: steps of 1e-4 GLS standard errors for the coefficients and
 * min(1e-4, (1 - |phi|)/4) for phi. -H is scaled to a unit diagonal before it is inverted.
 * Null when -H is not positive definite enough to invert.
 */
function ar1Covariance(coef, phi, glsVar, X, y, k) {
	const p = coef.length;
	const m = p + 1;
	const steps = [
		...glsVar.map((v) => 1e-4 * Math.sqrt(v)),
		Math.min(1e-4, (1 - Math.abs(phi)) / 4)
	];
	if (!steps.every((h) => h > 0)) return null;
	const H = Array.from({ length: m }, () => new Array(m).fill(0));
	for (let j = 0; j < m; j++) {
		const up = [...coef, phi];
		const down = [...coef, phi];
		up[j] += steps[j];
		down[j] -= steps[j];
		const gu = ar1Gradient(up.slice(0, p), up[p], X, y, k);
		const gd = ar1Gradient(down.slice(0, p), down[p], X, y, k);
		for (let i = 0; i < m; i++) H[i][j] = (gu[i] - gd[i]) / (2 * steps[j]);
	}
	const d = new Array(m);
	for (let i = 0; i < m; i++) {
		const info = -H[i][i];
		if (!(info > 0)) return null;
		d[i] = Math.sqrt(info);
	}
	// -H symmetrised and scaled to a unit diagonal.
	const R = Array.from({ length: m }, (_, i) =>
		Array.from({ length: m }, (_, j) => -(H[i][j] + H[j][i]) / 2 / (d[i] * d[j]))
	);
	const V = Array.from({ length: m }, () => new Array(m).fill(0));
	for (let col = 0; col < m; col++) {
		const e = new Array(m).fill(0);
		e[col] = 1;
		let sol;
		try {
			sol = solveLinearSystem(R, e);
		} catch {
			return null;
		}
		for (let row = 0; row < m; row++) V[row][col] = sol[row] / (d[row] * d[col]);
	}
	for (let i = 0; i < m; i++) if (!(V[i][i] > 0)) return null;
	return V;
}

/**
 * The concentrated log-likelihood of the regression with AR(1) errors at one phi, its
 * derivative, and the GLS fit. X and y are in sorted order; k from ar1Sampling.
 * Null when the transformed design is singular.
 */
function ar1Profile(phi, X, y, k) {
	const n = y.length;
	const p = X[0].length;
	const { w, rho, drho, dlogw } = ar1Weights(phi, k, n);
	const ZtZ = Array.from({ length: p }, () => new Array(p).fill(0));
	const Zty = new Array(p).fill(0);
	const z = new Array(p);
	for (let i = 0; i < n; i++) {
		for (let a = 0; a < p; a++) z[a] = w[i] * (X[i][a] - (i > 0 ? rho[i] * X[i - 1][a] : 0));
		const zy = w[i] * (y[i] - (i > 0 ? rho[i] * y[i - 1] : 0));
		for (let a = 0; a < p; a++) {
			Zty[a] += z[a] * zy;
			for (let b = a; b < p; b++) ZtZ[a][b] += z[a] * z[b];
		}
	}
	for (let a = 0; a < p; a++) for (let b = a + 1; b < p; b++) ZtZ[b][a] = ZtZ[a][b];
	let coef;
	try {
		coef = solveLinearSystem(ZtZ, Zty);
	} catch {
		return null;
	}
	const r = new Array(n);
	for (let i = 0; i < n; i++) {
		let f = 0;
		for (let a = 0; a < p; a++) f += X[i][a] * coef[a];
		r[i] = y[i] - f;
	}
	const S = new KahanSum();
	const dS = new KahanSum();
	const logW = new KahanSum();
	const dLogW = new KahanSum();
	for (let i = 0; i < n; i++) {
		const innov = i > 0 ? r[i] - rho[i] * r[i - 1] : r[i];
		const rt = w[i] * innov;
		const drt = w[i] * dlogw[i] * innov - (i > 0 ? w[i] * drho[i] * r[i - 1] : 0);
		S.add(rt * rt);
		dS.add(2 * rt * drt);
		logW.add(Math.log(w[i]));
		dLogW.add(dlogw[i]);
	}
	const s = S.value;
	if (!(s > 0)) return null;
	return {
		phi,
		coef,
		ZtZ,
		S: s,
		ll: (-n / 2) * (Math.log((2 * Math.PI * s) / n) + 1) + logW.value,
		score: ((-n / 2) * dS.value) / s + dLogW.value
	};
}

/**
 * Maximise the concentrated likelihood over phi (see the header). Returns the best profile
 * with `boundary`: null for an interior maximum, 'upper' / 'lower' when the grid's end
 * (|phi| = tanh(AR1_GRID_U), or phi = 0 on an uneven x) is higher than every interior root.
 * Null when no grid point can be evaluated.
 */
export function ar1MaximiseProfile(X, y, k, uneven) {
	const uLo = uneven ? 0 : -AR1_GRID_U;
	const G = uneven ? (AR1_GRID_POINTS + 1) / 2 : AR1_GRID_POINTS;
	const grid = [];
	for (let j = 0; j < G; j++) {
		const phi = Math.tanh(uLo + (j * (AR1_GRID_U - uLo)) / (G - 1));
		grid.push(ar1Profile(phi, X, y, k));
	}
	if (grid.some((g) => g == null || !Number.isFinite(g.ll) || !Number.isFinite(g.score))) {
		return null;
	}
	let best = null;
	for (let j = 0; j < G - 1; j++) {
		if (!(grid[j].score > 0 && grid[j + 1].score <= 0)) continue;
		let lo = grid[j].phi;
		let hi = grid[j + 1].phi;
		for (let it = 0; it < BISECT_MAX; it++) {
			const mid = 0.5 * (lo + hi);
			if (mid <= lo || mid >= hi) break;
			const pr = ar1Profile(mid, X, y, k);
			if (pr == null || !Number.isFinite(pr.score)) break;
			if (pr.score > 0) lo = mid;
			else hi = mid;
		}
		const root = ar1Profile(0.5 * (lo + hi), X, y, k);
		if (root == null || !Number.isFinite(root.ll)) continue;
		if (!best || root.ll > best.ll + ROOT_TIE_RTOL * Math.abs(best.ll)) best = root;
	}
	const first = grid[0];
	const last = grid[G - 1];
	const endBest =
		last.ll >= first.ll ? { ...last, boundary: 'upper' } : { ...first, boundary: 'lower' };
	if (!best || endBest.ll > best.ll + ROOT_TIE_RTOL * Math.abs(best.ll)) return endBest;
	return { ...best, boundary: null };
}

/** The upper tail of a chi-square with an EVEN number of degrees of freedom, 2m: exact. */
export function chiSquareEvenSf(x, df) {
	if (!(x > 0)) return 1;
	const m = df / 2;
	const h = x / 2;
	let term = 1;
	let sum = 1;
	for (let j = 1; j < m; j++) {
		term *= h / j;
		sum += term;
	}
	return Math.exp(-h) * sum;
}

/** The design matrix rows [1, cos(k w t), sin(k w t), ...] for the given x values. */
function designRows(ts, period, nHarmonics) {
	const omega = (2 * Math.PI) / period;
	return ts.map((ti) => {
		const row = [1];
		for (let k = 1; k <= nHarmonics; k++) {
			row.push(Math.cos(k * omega * ti));
			row.push(Math.sin(k * omega * ti));
		}
		return row;
	});
}

/** The plain-language refusal for a fit whose phi runs to the edge of the search. */
function edgeRefusal(boundary) {
	return boundary === 'upper'
		? 'The AR(1) fit did not converge: the residuals behave like a random walk (phi runs to 1). A trend or a much slower cycle is in the data, and no stationary AR(1) describes it. Remove the trend (Fit trend, then fit its residuals) or fit a shorter stretch, then try again.'
		: 'The AR(1) fit did not converge: the residuals alternate in sign from one sample to the next (phi runs to -1), which no stationary AR(1) describes. Check the x column for interleaved series.';
}

/** The plain-language refusal for errors that stay correlated across the whole record. */
function persistenceRefusal(phi) {
	return `The AR(1) fit cannot be trusted on this record: phi is ${phi.toFixed(4)} per step, so the residuals stay correlated across the whole record and behave like a random walk. A trend or a much slower cycle is in the data. Remove the trend (Fit trend, then fit its residuals) or use a longer record, then try again.`;
}

/**
 * Fixed-period cosinor with AR(1) errors by exact maximum likelihood. Same result shape as
 * fitCosinorFixed (M, SE_M, CI_M, harmonics[], pF, R2, RMSE, RMSE_n, fitted, n, ...) with
 * `pF` the likelihood-ratio p of zero amplitude, F_stat NaN, and `ar1` holding phi, its SE
 * and limits, the log-likelihood, AIC, sigma^2 and how x is sampled. Returns
 * `{ refusal: string }` when the model cannot be fitted (see the header).
 *
 * @param {number[]} t  x values (hours for a time column)
 * @param {number[]} y  values, same length
 * @param {number} [period]
 * @param {number} [nHarmonics]
 * @param {number} [alpha]  1 - confidence level
 */
export function fitCosinorAR1(t, y, period = 24, nHarmonics = 1, alpha = 0.05) {
	const tt = [];
	const yy = [];
	for (let i = 0; i < t.length; i++) {
		if (Number.isFinite(t[i]) && Number.isFinite(y[i])) {
			tt.push(t[i]);
			yy.push(y[i]);
		}
	}
	const n = tt.length;
	const p = 2 * nHarmonics + 1;
	if (n < p + 3) {
		return {
			refusal: `Only ${n} usable points: a cosinor with ${nHarmonics} harmonic${nHarmonics > 1 ? 's' : ''} and AR(1) errors has ${p + 2} parameters and needs at least ${p + 3}.`
		};
	}
	const smp = ar1Sampling(tt);
	if (smp.refusal) return { refusal: smp.refusal };
	const ts = smp.order.map((i) => tt[i]);
	const ys = smp.order.map((i) => yy[i]);
	const X = designRows(ts, period, nHarmonics);
	const uneven = smp.sampling === 'uneven';

	const fit = ar1MaximiseProfile(X, ys, smp.k, uneven);
	if (!fit)
		return { refusal: 'The AR(1) fit failed: the design matrix is singular at this period.' };
	if (fit.boundary === 'upper' || (fit.boundary === 'lower' && !uneven)) {
		return { refusal: edgeRefusal(fit.boundary) };
	}
	const phi = fit.phi;
	const phiAtBound = fit.boundary === 'lower';
	// Identifiability: the residuals' correlation across the whole record, |phi|^(span/step).
	// Above 1/e (an e-folding time longer than the record) the record cannot tell a stationary
	// AR(1) from a random walk or a trend, and the MESOR and its limits mean nothing.
	const span = ts[n - 1] - ts[0];
	if (phi !== 0 && (span / smp.step) * Math.log(Math.abs(phi)) > -1) {
		return { refusal: persistenceRefusal(phi) };
	}

	// The MESOR-plus-AR(1) model, for the likelihood-ratio test. A null fit at the edge of the
	// search keeps the edge's likelihood (the supremum over the searched range).
	const X0 = X.map(() => [1]);
	const fit0 = ar1MaximiseProfile(X0, ys, smp.k, uneven);
	const ll0 = fit0 ? fit0.ll : NaN;

	const zCrit = Math.sqrt(quantile_chisq(1 - alpha, 1));
	const coef = fit.coef;
	const sigma2 = fit.S / n;
	// The GLS covariance sigma^2 (Z'Z)^-1 at the fitted phi: the coefficients' covariance with
	// phi taken as known, used for the steps of the joint information below and as the
	// fallback when that cannot be inverted or phi is on its bound.
	const inv = Array.from({ length: p }, () => new Array(p).fill(0));
	for (let col = 0; col < p; col++) {
		const e = new Array(p).fill(0);
		e[col] = 1;
		try {
			const sol = solveLinearSystem(fit.ZtZ, e);
			for (let row = 0; row < p; row++) inv[row][col] = sol[row];
		} catch {
			/* leave as zeros */
		}
	}
	let V = inv.map((row) => row.map((v) => sigma2 * v));
	// The joint covariance of (coefficients, phi): it carries phi's uncertainty into the
	// coefficients, which matters near the unit root (the MESOR SE is 0.6% larger at phi 0.94
	// on 336 points), and it is what R arima and SARIMAX report.
	let SE_phi = NaN;
	const joint = phiAtBound
		? null
		: ar1Covariance(
				coef,
				phi,
				V.map((row, i) => row[i]),
				X,
				ys,
				smp.k
			);
	if (joint) {
		V = joint.slice(0, p).map((row) => row.slice(0, p));
		SE_phi = Math.sqrt(joint[p][p]);
	}

	const M = coef[0];
	const SE_M = Math.sqrt(Math.max(0, V[0][0]));
	const LR = Math.max(0, 2 * (fit.ll - ll0));
	const pLR = Number.isFinite(LR) ? chiSquareEvenSf(LR, 2 * nHarmonics) : NaN;

	const harmonics = [];
	for (let k = 1; k <= nHarmonics; k++) {
		const bIdx = 2 * k - 1;
		const gIdx = 2 * k;
		const beta = coef[bIdx];
		const gamma = coef[gIdx];
		const A = Math.sqrt(beta ** 2 + gamma ** 2);
		const phiRad = Math.atan2(-gamma, beta);
		let acrophase_hrs = (-phiRad * period) / (2 * Math.PI * k);
		if (acrophase_hrs < 0) acrophase_hrs += period / k;
		if (acrophase_hrs >= period / k) acrophase_hrs -= period / k;
		const vB = V[bIdx][bIdx];
		const vG = V[gIdx][gIdx];
		const cBG = V[bIdx][gIdx];
		const varA = A > 0 ? (beta ** 2 * vB + gamma ** 2 * vG + 2 * beta * gamma * cBG) / A ** 2 : 0;
		const SE_A = Math.sqrt(Math.max(0, varA));
		const varPhi = A > 0 ? (gamma ** 2 * vB + beta ** 2 * vG - 2 * beta * gamma * cBG) / A ** 4 : 0;
		const SE_acrophase_hrs = (Math.sqrt(Math.max(0, varPhi)) * period) / (2 * Math.PI * k);
		// Wald chi-square on 2 df for this harmonic (beta_k = gamma_k = 0).
		const det = vB * vG - cBG ** 2;
		const W = det > 0 ? (beta ** 2 * vG - 2 * beta * gamma * cBG + gamma ** 2 * vB) / det : NaN;
		const pK = Number.isFinite(W) ? chiSquareEvenSf(W, 2) : NaN;
		const determined = acrophaseCIDetermined({
			pOverall: pLR,
			pHarmonic: pK,
			alpha,
			tCrit: zCrit,
			se: SE_acrophase_hrs,
			period: period / k
		});
		harmonics.push({
			k,
			beta,
			gamma,
			amplitude: A,
			acrophase_hrs,
			phi_rad: phiRad,
			SE_A,
			SE_acrophase_hrs,
			CI_A: [Math.max(0, A - zCrit * SE_A), A + zCrit * SE_A],
			CI_acrophase: determined
				? [acrophase_hrs - zCrit * SE_acrophase_hrs, acrophase_hrs + zCrit * SE_acrophase_hrs]
				: [NaN, NaN],
			pF: pK
		});
	}

	// Descriptive fit statistics on the plain residuals y - fitted, in the input order.
	const fitted = designRows(tt, period, nHarmonics).map((row) =>
		row.reduce((acc, v, a) => acc + v * coef[a], 0)
	);
	const yMeanAcc = new KahanSum();
	for (const v of yy) yMeanAcc.add(v);
	const yMean = yMeanAcc.value / n;
	const ssTot = new KahanSum();
	const ssRes = new KahanSum();
	for (let i = 0; i < n; i++) {
		ssTot.add((yy[i] - yMean) ** 2);
		ssRes.add((yy[i] - fitted[i]) ** 2);
	}
	const RSS = ssRes.value;

	return {
		M,
		SE_M,
		CI_M: [M - zCrit * SE_M, M + zCrit * SE_M],
		harmonics,
		F_stat: NaN,
		df: [2 * nHarmonics, n - p - 1],
		pF: pLR,
		R2: ssTot.value > 0 ? 1 - RSS / ssTot.value : 0,
		RMSE: Math.sqrt(RSS / (n - p)),
		RMSE_n: Math.sqrt(RSS / n),
		fitted,
		n,
		period,
		nHarmonics,
		alpha,
		ar1: {
			phi,
			SE_phi,
			CI_phi: Number.isFinite(SE_phi)
				? [Math.max(-1, phi - zCrit * SE_phi), Math.min(1, phi + zCrit * SE_phi)]
				: [NaN, NaN],
			phiAtBound,
			logLik: fit.ll,
			aic: -2 * fit.ll + 2 * (p + 2),
			sigma2,
			logLik0: ll0,
			LR,
			LRdf: 2 * nHarmonics,
			step: smp.step,
			sampling: smp.sampling
		}
	};
}
