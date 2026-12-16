// @ts-nocheck
// Trend-fitting algorithms — extracted so they can be reused outside TrendFit.svelte.

import { linearRegression } from '$lib/components/plotbits/helpers/wrangleData.js';
import { permutationTestAsync } from './permutationTest.js';
// The exponential + offset fit is iterative (a grid, golden section and LM with relative
// stopping rules), so it uses fdlibm exp: the same bits in Node and every browser (study 53).
import { pexp } from './portableMath.js';

function _multiplyMatrices(A, B) {
	const rows = A.length;
	const cols = B[0].length;
	const common = B.length;
	const result = Array(rows)
		.fill()
		.map(() => Array(cols).fill(0));
	for (let i = 0; i < rows; i++)
		for (let j = 0; j < cols; j++)
			for (let k = 0; k < common; k++) result[i][j] += A[i][k] * B[k][j];
	return result;
}

function _transpose(matrix) {
	return matrix[0].map((_, colIndex) => matrix.map((row) => row[colIndex]));
}

function _solveLinearSystem(A, b) {
	const n = A.length;
	const augmented = A.map((row, i) => [...row, b[i]]);
	for (let i = 0; i < n; i++) {
		let maxRow = i;
		for (let k = i + 1; k < n; k++)
			if (Math.abs(augmented[k][i]) > Math.abs(augmented[maxRow][i])) maxRow = k;
		[augmented[i], augmented[maxRow]] = [augmented[maxRow], augmented[i]];
		for (let k = i + 1; k < n; k++) {
			const factor = augmented[k][i] / augmented[i][i];
			for (let j = i; j <= n; j++) augmented[k][j] -= factor * augmented[i][j];
		}
	}
	const result = new Array(n);
	for (let i = n - 1; i >= 0; i--) {
		result[i] = augmented[i][n];
		for (let j = i + 1; j < n; j++) result[i] -= augmented[i][j] * result[j];
		result[i] /= augmented[i][i];
	}
	return result;
}

function _polynomialFit(x, y, degree) {
	const n = x.length;
	const A = [];
	for (let i = 0; i < n; i++) {
		const row = [];
		for (let j = 0; j <= degree; j++) row.push(Math.pow(x[i], j));
		A.push(row);
	}
	const AT = _transpose(A);
	const ATA = _multiplyMatrices(AT, A);
	const ATy = _multiplyMatrices(
		AT,
		y.map((v) => [v])
	).map((r) => r[0]);
	return _solveLinearSystem(ATA, ATy);
}

function _evaluatePolynomial(coeffs, x) {
	return coeffs.reduce((sum, c, i) => sum + c * Math.pow(x, i), 0);
}

/**
 * R² on the ORIGINAL data scale: 1 - SSres/SStot against the observed y, never
 * against a transformed y. The exponential and logarithmic branches fit by
 * log-linearising, but the curve the user sees plotted lives on the original
 * scale, so that is the scale the reported fraction-of-variance-explained must
 * describe (a log-scale R² would flatter a fit that visibly misses the data).
 *
 * `y` may hold numeric STRINGS — a 'number' column's rawData is passed through
 * verbatim (Column#computePipeline coerces only 'time' columns), so values from
 * pastes, reshapes and hand-entered tables can arrive as strings. `+` would
 * CONCATENATE those instead of adding them, which is why the sums coerce
 * explicitly here.
 */
function _computeRSquared(y, fitted) {
	const n = y.length;
	let sumY = 0;
	for (let i = 0; i < n; i++) sumY += Number(y[i]);
	const meanY = sumY / n;
	let ssTot = 0;
	let ssRes = 0;
	for (let i = 0; i < n; i++) {
		const yi = Number(y[i]);
		ssTot += Math.pow(yi - meanY, 2);
		ssRes += Math.pow(yi - Number(fitted[i]), 2);
	}
	// A non-finite SStot means R² is not computable (NaN/Infinity in y), which is
	// NOT the same thing as "the model explains nothing". Only genuine zero
	// variance — every y identical — earns the 0.
	if (!Number.isFinite(ssTot)) return NaN;
	return ssTot > 0 ? 1 - ssRes / ssTot : 0;
}

// ─── Exponential with an offset: y = c + a·e^(b·x) ─────────────────────────────
//
// Fitted by nonlinear least squares on the ORIGINAL scale (unlike 'exponential', which fits
// ln y and so assumes the curve decays to 0). The motivating case is a luciferase
// bioluminescence baseline: an exponential decay that levels off ABOVE zero.
//
// Parameters, in the user's x units: a is the trend's distance from its asymptote at x = 0
// (the same reference point as the 'exponential' model's a), b is the rate per unit of x
// (b < 0 decays towards c, b > 0 grows away from it; the time constant is -1/b), and c is
// the asymptote. y may be zero or negative: no log is taken.
//
// Algorithm: variable projection. Internally x is mapped to u = (x - x0) / span in [0, 1]
// and the rate to s = b·span, and the exponential is anchored where it is largest
// (u_a = 0 for s < 0, u_a = 1 for s > 0) so it never overflows whatever x0 is. For a fixed s
// the model c + A·e^(s(u - u_a)) is LINEAR in (A, c), so A and c are an exact least-squares
// solve and the sum of squares is a function of s alone. That profile is scanned on a grid
// of |s| from 0.01 to 100 (0.1-decade steps, both signs), the best bracket is refined by
// golden-section search on log|s|, and a Levenberg-Marquardt polish on (A, s, c) then
// takes the joint optimum to full precision.
//
// No curvature: as s -> 0 the model tends to the straight line (c + a) + a·b·x with a and c
// running off to infinity in opposite directions. When the profile's minimum is at that end
// (the best grid point is the smallest |s|), when y is constant, or when the polished fit is
// no better than the least-squares line, the fit REDUCES TO THAT LINE: the fitted curve is
// the line, a, b and c are NaN (not identifiable), slope/intercept carry the line, and
// parameters.reducedToLine is true (fitDomain.checkTrendFitResult turns it into a warning).
// exp is portableMath.pexp throughout, so the engine and the browser agree to the bit.
// Python (tools/ancir_runtime.py, scipy.optimize.curve_fit) and R (tools/ancir_runtime.R,
// optimize + nls 'plinear') apply the same grid and the same rule.

const EXPO_GRID_K = 20; // |s| = 10^(k / 10), k = -20..20: 0.01 to 100
const EXPO_SMIN_LOG10 = -EXPO_GRID_K / 10;
// 10^L through fdlibm exp, not `**` (Math.pow is implementation-approximated too).
const pow10 = (L) => pexp(L * Math.LN10);

/** Least-squares (A, C) for y ≈ C + A·g, and the residual sum of squares. */
function _projectExponential(u, y, s) {
	const n = u.length;
	const ua = s > 0 ? 1 : 0;
	const g = new Array(n);
	let gBar = 0;
	let yBar = 0;
	for (let i = 0; i < n; i++) {
		g[i] = pexp(s * (u[i] - ua));
		gBar += g[i];
		yBar += y[i];
	}
	gBar /= n;
	yBar /= n;
	let sgg = 0;
	let sgy = 0;
	for (let i = 0; i < n; i++) {
		const dg = g[i] - gBar;
		sgg += dg * dg;
		sgy += dg * (y[i] - yBar);
	}
	const A = sgg > 0 ? sgy / sgg : 0;
	const C = yBar - A * gBar;
	let sse = 0;
	for (let i = 0; i < n; i++) {
		const r = y[i] - C - A * g[i];
		sse += r * r;
	}
	return { A, C, sse };
}

function _sse(y, fitted) {
	let s = 0;
	for (let i = 0; i < y.length; i++) {
		const r = y[i] - fitted[i];
		s += r * r;
	}
	return s;
}

/** Levenberg-Marquardt on (A, s, C) for y ≈ C + A·e^(s(u - ua)), ua fixed. */
function _polishExponential(u, y, start, ua) {
	let [A, s, C] = start;
	const n = u.length;
	const sseAt = (A_, s_, C_) => {
		let t = 0;
		for (let i = 0; i < n; i++) {
			const r = y[i] - C_ - A_ * pexp(s_ * (u[i] - ua));
			t += r * r;
		}
		return t;
	};
	let sse = sseAt(A, s, C);
	let lambda = 1e-3;
	for (let iter = 0; iter < 100; iter++) {
		const JtJ = [
			[0, 0, 0],
			[0, 0, 0],
			[0, 0, 0]
		];
		const Jtr = [0, 0, 0];
		for (let i = 0; i < n; i++) {
			const d = u[i] - ua;
			const g = pexp(s * d);
			const r = y[i] - C - A * g;
			const J = [g, A * d * g, 1];
			for (let p = 0; p < 3; p++) {
				Jtr[p] += J[p] * r;
				for (let q = 0; q < 3; q++) JtJ[p][q] += J[p] * J[q];
			}
		}
		let improved = false;
		for (let tries = 0; tries < 30; tries++) {
			const M = JtJ.map((row, p) => row.map((v, q) => (p === q ? v * (1 + lambda) : v)));
			const step = _solveLinearSystem(M, Jtr);
			if (!step.every(Number.isFinite)) {
				lambda *= 10;
				continue;
			}
			const [nA, ns, nC] = [A + step[0], s + step[1], C + step[2]];
			const nSse = sseAt(nA, ns, nC);
			if (Number.isFinite(nSse) && nSse <= sse) {
				const rel = (sse - nSse) / Math.max(sse, Number.MIN_VALUE);
				[A, s, C, sse] = [nA, ns, nC, nSse];
				lambda = Math.max(lambda / 10, 1e-12);
				improved = rel > 1e-15;
				break;
			}
			lambda *= 10;
		}
		if (!improved) break;
	}
	return { A, s, C, sse };
}

function _fitExponentialOffset(x, y) {
	const n = x.length;
	const lineFit = () => {
		const reg = linearRegression(x, y);
		const fitted = x.map((xi) => reg.slope * xi + reg.intercept);
		return {
			parameters: {
				a: NaN,
				b: NaN,
				c: NaN,
				slope: reg.slope,
				intercept: reg.intercept,
				reducedToLine: true
			},
			fitted
		};
	};
	let x0 = Infinity;
	let x1 = -Infinity;
	let yMin = Infinity;
	let yMax = -Infinity;
	for (let i = 0; i < n; i++) {
		x0 = Math.min(x0, x[i]);
		x1 = Math.max(x1, x[i]);
		yMin = Math.min(yMin, y[i]);
		yMax = Math.max(yMax, y[i]);
	}
	const span = x1 - x0;
	if (n < 3 || !(span > 0) || !(yMax > yMin)) return lineFit();
	const u = x.map((xi) => (xi - x0) / span);

	// 1. Grid over the profile: both signs of s, |s| from 0.01 to 100.
	let best = null;
	for (const sign of [-1, 1]) {
		for (let k = -EXPO_GRID_K; k <= EXPO_GRID_K; k++) {
			const s = sign * pow10(k / 10);
			const pr = _projectExponential(u, y, s);
			if (Number.isFinite(pr.sse) && (best === null || pr.sse < best.sse)) {
				best = { sign, k, ...pr };
			}
		}
	}
	if (best === null || best.k === -EXPO_GRID_K) return lineFit();

	// 2. Golden-section search on log10|s| over the best grid point's neighbours.
	const profile = (L) => _projectExponential(u, y, best.sign * pow10(L)).sse;
	let lo = (best.k - 1) / 10;
	let hi = Math.min(best.k + 1, EXPO_GRID_K) / 10;
	const phi = (Math.sqrt(5) - 1) / 2;
	let m1 = hi - phi * (hi - lo);
	let m2 = lo + phi * (hi - lo);
	let f1 = profile(m1);
	let f2 = profile(m2);
	for (let iter = 0; iter < 200 && hi - lo > 1e-13; iter++) {
		if (f1 <= f2) {
			hi = m2;
			m2 = m1;
			f2 = f1;
			m1 = hi - phi * (hi - lo);
			f1 = profile(m1);
		} else {
			lo = m1;
			m1 = m2;
			f1 = f2;
			m2 = lo + phi * (hi - lo);
			f2 = profile(m2);
		}
	}
	let L = f1 <= f2 ? m1 : m2;
	if (best.sse < Math.min(f1, f2)) L = best.k / 10;
	if (L <= EXPO_SMIN_LOG10) return lineFit();
	const s0 = best.sign * pow10(L);
	const pr = _projectExponential(u, y, s0);

	// 3. Levenberg-Marquardt polish on (A, s, C), anchor fixed by the sign found.
	const ua = s0 > 0 ? 1 : 0;
	const pol = _polishExponential(u, y, [pr.A, s0, pr.C], ua);

	const fitted = u.map((ui) => pol.C + pol.A * pexp(pol.s * (ui - ua)));
	const line = lineFit();
	if (!(pol.sse < _sse(y, line.fitted))) return line;

	const b = pol.s / span;
	const a = pol.A * pexp(-pol.s * ua - b * x0);
	return { parameters: { a, b, c: pol.C }, fitted };
}

/**
 * Internal fit function (no permutation test)
 * @private
 */
function _fitTrendInternal(x, y, model, polyDegree = 2) {
	// Coerce ONCE, up front: column data reaches here verbatim, so numeric
	// strings are possible (see _computeRSquared). linearRegression happens to
	// survive them because KahanSum.add subtracts before it adds, but every sum
	// written with `+` in this module would concatenate instead — which silently
	// produced R² = 0 for the exponential, logarithmic and polynomial fits while
	// the coefficients, the fitted curve and the RMSE all came out correct.
	x = Array.prototype.map.call(x, Number);
	y = Array.prototype.map.call(y, Number);
	let parameters, fitted, rSquared;
	if (model === 'linear') {
		const reg = linearRegression(x, y);
		parameters = { slope: reg.slope, intercept: reg.intercept };
		fitted = x.map((xi) => reg.slope * xi + reg.intercept);
		rSquared = reg.rSquared;
	} else if (model === 'exponential') {
		const logY = y.map(Math.log);
		const reg = linearRegression(x, logY);
		const a = Math.exp(reg.intercept);
		const b = reg.slope;
		parameters = { a, b };
		fitted = x.map((xi) => a * Math.exp(b * xi));
		rSquared = _computeRSquared(y, fitted);
	} else if (model === 'exponentialOffset') {
		({ parameters, fitted } = _fitExponentialOffset(x, y));
		rSquared = _computeRSquared(y, fitted);
	} else if (model === 'logarithmic') {
		const logX = x.map(Math.log);
		const reg = linearRegression(logX, y);
		parameters = { a: reg.intercept, b: reg.slope };
		fitted = x.map((xi) => reg.intercept + reg.slope * Math.log(xi));
		rSquared = _computeRSquared(y, fitted);
	} else if (model === 'polynomial') {
		const coeffs = _polynomialFit(x, y, polyDegree);
		parameters = { coeffs };
		fitted = x.map((xi) => _evaluatePolynomial(coeffs, xi));
		rSquared = _computeRSquared(y, fitted);
	}
	const rmse = Math.sqrt(fitted.reduce((sum, fi, i) => sum + Math.pow(y[i] - fi, 2), 0) / x.length);
	return { parameters, fitted, rmse, rSquared };
}

/**
 * Fit a trend model to x/y arrays.
 *
 * @param {number[]} x         - x values (hours or arbitrary numeric)
 * @param {number[]} y         - y values
 * @param {string}   model     - 'linear' | 'exponential' | 'exponentialOffset' | 'logarithmic' | 'polynomial'
 * @param {number|Object}   polyDegree - polynomial degree (default: 2), or options object for permutation test
 * @param {Object}   options   - optional {permuteTest, nPermutations, seed, testStatistic, onProgress}
 * @returns {Promise<Object>|Object} result with {parameters, fitted, rmse, rSquared, [pValue, significant]}
 *
 * If options.permuteTest is true, returns a Promise. Otherwise returns synchronously.
 */
export async function fitTrend(x, y, model, polyDegree = 2, options = {}) {
	// Handle case where polyDegree is actually an options object
	if (typeof polyDegree === 'object' && polyDegree !== null) {
		options = polyDegree;
		polyDegree = options.polyDegree || 2;
	}

	const result = _fitTrendInternal(x, y, model, polyDegree);

	// Optional permutation test
	if (options.permuteTest) {
		const { testStatistic = 'rSquared', nPermutations = 999, seed, onProgress } = options;

		const permResult = await permutationTestAsync(
			x,
			y,
			(xp, yp) => _fitTrendInternal(xp, yp, model, polyDegree),
			{
				statistic: testStatistic,
				nPermutations,
				seed,
				onProgress
			}
		);

		result.pValue = permResult.pValue;
		result.significant = permResult.significant;
		result.permutedStats = permResult.permutedStats;
		result.permutationSeed = permResult.seed;
		result.permutationNPermutations = permResult.nPermutations;
	}

	return result;
}

/**
 * Fit a trend model synchronously (no permutation test)
 * Use this when you don't need permutation testing.
 *
 * @param {number[]} x         - x values (hours or arbitrary numeric)
 * @param {number[]} y         - y values
 * @param {string}   model     - 'linear' | 'exponential' | 'exponentialOffset' | 'logarithmic' | 'polynomial'
 * @param {number}   polyDegree - polynomial degree (default: 2)
 * @returns {Object} result with {parameters, fitted, rmse, rSquared}
 */
export function fitTrendSync(x, y, model, polyDegree = 2) {
	return _fitTrendInternal(x, y, model, polyDegree);
}

/**
 * Evaluate a fitted trend model at new x points.
 *
 * @param {object}   parameters - from fitTrend
 * @param {string}   model
 * @param {number[]} xPoints
 * @returns {number[]}
 */
export function evaluateTrendAtPoints(parameters, model, xPoints) {
	if (model === 'linear') {
		return xPoints.map((xi) => parameters.slope * xi + parameters.intercept);
	} else if (model === 'exponential') {
		return xPoints.map((xi) => parameters.a * Math.exp(parameters.b * xi));
	} else if (model === 'exponentialOffset') {
		// A fit with no curvature reduced to its least-squares line (see _fitExponentialOffset).
		if (parameters.reducedToLine) {
			return xPoints.map((xi) => parameters.slope * xi + parameters.intercept);
		}
		return xPoints.map((xi) => parameters.c + parameters.a * pexp(parameters.b * xi));
	} else if (model === 'logarithmic') {
		return xPoints.map((xi) => parameters.a + parameters.b * Math.log(xi));
	} else if (model === 'polynomial') {
		return xPoints.map((xi) => _evaluatePolynomial(parameters.coeffs, xi));
	}
	return xPoints.map(() => NaN);
}
