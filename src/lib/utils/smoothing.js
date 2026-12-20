// @ts-nocheck
// Pure smoothing algorithms — extracted so they can be tested and reused.
import { isInvalidValue } from './stats.js';

// ─── Matrix helpers (used by Whittaker-Eilers and Savitzky-Golay) ──────────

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

function _invertMatrix(matrix) {
	const n = matrix.length;
	const identity = Array(n)
		.fill()
		.map((_, i) =>
			Array(n)
				.fill(0)
				.map((_, j) => (i === j ? 1 : 0))
		);
	const augmented = matrix.map((row, i) => [...row, ...identity[i]]);
	for (let i = 0; i < n; i++) {
		let maxRow = i;
		for (let k = i + 1; k < n; k++)
			if (Math.abs(augmented[k][i]) > Math.abs(augmented[maxRow][i])) maxRow = k;
		[augmented[i], augmented[maxRow]] = [augmented[maxRow], augmented[i]];
		const pivot = augmented[i][i];
		for (let j = 0; j < 2 * n; j++) augmented[i][j] /= pivot;
		for (let k = 0; k < n; k++) {
			if (k !== i) {
				const factor = augmented[k][i];
				for (let j = 0; j < 2 * n; j++) augmented[k][j] -= factor * augmented[i][j];
			}
		}
	}
	return augmented.map((row) => row.slice(n));
}

function _binomial(n, k) {
	if (k > n) return 0;
	if (k === 0 || k === n) return 1;
	let result = 1;
	for (let i = 0; i < k; i++) result = (result * (n - i)) / (i + 1);
	return result;
}

function _tricubeWeight(u) {
	if (u >= 1) return 0;
	return Math.pow(1 - Math.pow(u, 3), 3);
}

function _getSavitzkyGolayCoeffs(windowSize, polyOrder) {
	const halfWindow = Math.floor(windowSize / 2);
	const A = [];
	for (let i = -halfWindow; i <= halfWindow; i++) {
		const row = [];
		for (let j = 0; j <= polyOrder; j++) row.push(Math.pow(i, j));
		A.push(row);
	}
	const AT = _transpose(A);
	const ATA = _multiplyMatrices(AT, A);
	const ATAinv = _invertMatrix(ATA);
	const pinv = _multiplyMatrices(ATAinv, AT);
	return pinv[0];
}

// ─── Public smoother functions ────────────────────────────────────────────

/**
 * Whittaker-Eilers smoother.
 * Penalised least squares with finite-difference penalty of given order.
 *
 * @param {number[]} y       - Input signal (no NaNs expected)
 * @param {number}   lambda  - Smoothing strength (higher = smoother)
 * @param {number}   order   - Penalty order (1 = first differences, 2 = second)
 * @returns {number[]}
 */
/**
 * Solve a symmetric positive-definite BANDED system by Cholesky, in O(n·m²).
 *
 * `bands[d][i]` holds A[i][i+d] for d = 0..m (the upper half; A is symmetric).
 * `L[i][d]` holds L[i][i-d], the same banded layout for the factor.
 *
 * Exported for testing: its agreement with a dense solve is the property that makes
 * the fast path safe to substitute for the slow one.
 */
export function _bandedCholeskySolve(bands, b, m) {
	const n = b.length;
	const L = Array.from({ length: n }, () => new Float64Array(m + 1));

	// d descending => j ascending, so L[i][k] for k < j is already known when needed.
	for (let i = 0; i < n; i++) {
		for (let d = Math.min(m, i); d >= 0; d--) {
			const j = i - d;
			let s = bands[d][j]; // A[i][j] = A[j][j+d]
			for (let k = Math.max(0, i - m, j - m); k < j; k++) s -= L[i][i - k] * L[j][j - k];
			if (d === 0) {
				// A tiny or negative pivot means the system is not positive-definite (or has
				// been made singular by an extreme lambda). Fall back rather than return NaN.
				if (!(s > 0)) return null;
				L[i][0] = Math.sqrt(s);
			} else {
				L[i][d] = s / L[j][0];
			}
		}
	}

	const z = new Float64Array(n);
	for (let i = 0; i < n; i++) {
		let s = b[i];
		for (let k = Math.max(0, i - m); k < i; k++) s -= L[i][i - k] * z[k];
		z[i] = s / L[i][0];
	}
	const x = new Float64Array(n);
	for (let i = n - 1; i >= 0; i--) {
		let s = z[i];
		for (let k = i + 1; k < Math.min(n, i + m + 1); k++) s -= L[k][k - i] * x[k];
		x[i] = s / L[i][0];
	}
	return Array.from(x);
}

/**
 * Whittaker-Eilers smoother: minimise ||y - z||² + lambda·||D_order z||².
 *
 * The normal equations are (W + lambda·DᵀD) z = W y. This used to build D as a dense
 * (n-order)×n matrix, form DᵀD by dense multiplication and solve by Gaussian
 * elimination — O(n³) time and O(n²) memory. Measured: 171 ms at n = 400, 1.8 s at
 * n = 800, 17.8 s at n = 1600, i.e. roughly 9x per doubling. A month of 15-minute
 * epochs (~2880 points) took about two minutes PER COLUMN, and SmoothedData awaits
 * its columns one at a time — which is what "the node never finishes" looked like.
 *
 * But D is a banded difference operator, so DᵀD has half-bandwidth `order` and the
 * whole system is banded. That is the entire point of Eilers' formulation. Building
 * the band directly and solving by banded Cholesky is O(n·order²) — linear in n.
 *
 * This solves the SAME system, so the result is identical to floating-point
 * tolerance; it is a change of algorithm, not of definition, and the parity fixtures
 * against the Python and R ports still hold.
 */
export function whittakerEilers(y, lambda = 100, order = 2) {
	const n = y.length;
	if (n < 3) return y;
	// Fewer rows than the difference order leaves DᵀD empty; nothing to smooth.
	if (n <= order) return y;

	const c = [];
	for (let j = 0; j <= order; j++) c.push(Math.pow(-1, j) * _binomial(order, j));

	// (DᵀD)[i][j] with d = i - j is sum over t of c[d+t]·c[t], where t = j - k indexes
	// the difference rows k that touch both i and j.
	const rows = n - order; // number of rows in D
	const bands = [];
	for (let d = 0; d <= order; d++) {
		const band = new Float64Array(n);
		for (let j = 0; j + d < n; j++) {
			let sum = 0;
			const tMax = Math.min(order - d, j);
			for (let t = Math.max(0, j - (rows - 1)); t <= tMax; t++) sum += c[d + t] * c[t];
			band[j] = lambda * sum + (d === 0 ? 1 : 0); // W = I
		}
		bands.push(band);
	}

	const solved = _bandedCholeskySolve(bands, y.slice(), order);
	return solved ?? y.slice();
}

/**
 * The window a Savitzky-Golay filter actually uses: it is centred, so it needs an odd number of
 * points and an even request grows by one. SmoothedData says so beside its result
 * (guard.window-width, 2026-12-03: a window of 6 used 7 points without a word).
 *
 * @param {number} windowSize - The requested window, in points
 * @returns {number}
 */
export function savitzkyWindowUsed(windowSize) {
	return windowSize % 2 === 0 ? windowSize + 1 : windowSize;
}

/**
 * Savitzky-Golay smoothing filter.
 * Fits a polynomial of `polyOrder` over a sliding `windowSize` window.
 *
 * @param {number[]} y          - Input signal
 * @param {number}   windowSize - Must be odd; even values are incremented by 1
 * @param {number}   polyOrder  - Polynomial order (< windowSize)
 * @returns {number[]}
 */
export function savitzkyGolay(y, windowSize = 5, polyOrder = 2) {
	windowSize = savitzkyWindowUsed(windowSize);
	const halfWindow = Math.floor(windowSize / 2);
	const result = [...y];
	const coeffs = _getSavitzkyGolayCoeffs(windowSize, polyOrder);
	for (let i = halfWindow; i < y.length - halfWindow; i++) {
		let sum = 0;
		for (let j = -halfWindow; j <= halfWindow; j++) sum += coeffs[j + halfWindow] * y[i + j];
		result[i] = sum;
	}
	return result;
}

/**
 * LOESS (locally-weighted scatterplot smoothing).
 *
 * Each point is fitted by a weighted straight line through its h = max(floor(bandwidth * n), 1)
 * nearest points (nearest in x; equally distant points in index order), with tricube weights
 * on distance / the furthest of those distances; a degenerate line gives the weighted mean.
 *
 * The h nearest points are found in one of two ways that give the same points in the same
 * order, hence the same sums to the last bit:
 *   - x finite and in non-decreasing order (what smoothArrays is given): by walking outwards
 *     from the point (_loessSorted), O(h) per point;
 *   - anything else (unsorted x, a NaN, an infinite or non-numeric value, a typed array, a
 *     bandwidth that is not a number): by sorting all the distances (_loessBySort), O(n log n)
 *     per point.
 * smoothing.loess.identity.test.js holds both against the pre-optimisation loess.
 *
 * @param {number[]} x         - X values (sorted)
 * @param {number[]} y         - Y values
 * @param {number}   bandwidth - Fraction of data used for each local fit (0–1)
 * @returns {number[]}
 */
export function loess(x, y, bandwidth = 0.3) {
	const n = x.length;
	const h = Math.max(Math.floor(bandwidth * n), 1);
	// The walk needs: a plain array (the sort path's x.map on a typed array is a different
	// thing), a usable h, every x a finite number, non-decreasing, and a finite range (so no
	// distance overflows to Infinity, which the walk uses for "no point left on this side").
	let canWalk = Array.isArray(x) && h >= 1 && n > 0 && Number.isFinite(x[0]);
	for (let i = 1; canWalk && i < n; i++) {
		if (!Number.isFinite(x[i]) || !(x[i] >= x[i - 1])) canWalk = false;
	}
	if (canWalk && !Number.isFinite(x[n - 1] - x[0])) canWalk = false;
	return canWalk ? _loessSorted(x, y, Math.min(h, n)) : _loessBySort(x, y, bandwidth);
}

/**
 * loess for finite x in non-decreasing order: the k nearest points of each point, found by
 * walking outwards from it.
 *
 * The order the neighbours are taken in is the order a stable sort on distance gives
 * (distance ascending, equal distances in index order), because the weighted sums below are
 * added in that order and floating-point addition is not associative. With x in order, the
 * distance |x[i] - x[j]| never falls as j moves away from i on either side (a rounded
 * subtraction keeps the order of its operands), so:
 *   - the points at distance 0 are one run around i, taken in index order;
 *   - after that the nearest point not yet taken is the next one on the left or the next one
 *     on the right. If the left one is nearer OR EQUALLY near, the whole run of left points at
 *     exactly that distance is taken, in index order (lowest index first): they all have a
 *     lower index than any right point, and among themselves index order is right to left of
 *     the walk. The run is found by comparing DISTANCES, not x values: two different x can
 *     round to the same distance from x[i]. Otherwise the right point is taken; right points
 *     at one distance come out in index order one at a time.
 *
 * @param {number[]} x  finite, non-decreasing
 * @param {number[]} y
 * @param {number} k    neighbours per point, 1 to x.length
 * @returns {number[]}
 */
function _loessSorted(x, y, k) {
	const n = x.length;
	const result = new Array(n);
	const nbIdx = new Int32Array(k);
	const nbDist = new Float64Array(k);

	for (let i = 0; i < n; i++) {
		const xi = x[i];
		// The run of points at distance 0 (x equal to xi), which includes i.
		let a = i;
		let b = i;
		while (a > 0 && Math.abs(xi - x[a - 1]) === 0) a--;
		while (b < n - 1 && Math.abs(xi - x[b + 1]) === 0) b++;
		let m = 0;
		for (let j = a; j <= b && m < k; j++) {
			nbIdx[m] = j;
			nbDist[m++] = Math.abs(xi - x[j]);
		}
		let l = a - 1;
		let r = b + 1;
		while (m < k) {
			const dl = l >= 0 ? Math.abs(xi - x[l]) : Infinity;
			const dr = r < n ? Math.abs(xi - x[r]) : Infinity;
			if (dl <= dr) {
				let s = l;
				while (s > 0 && Math.abs(xi - x[s - 1]) === dl) s--;
				for (let j = s; j <= l && m < k; j++) {
					nbIdx[m] = j;
					nbDist[m++] = dl;
				}
				l = s - 1;
			} else {
				nbIdx[m] = r;
				nbDist[m++] = dr;
				r++;
			}
		}
		const maxDist = nbDist[k - 1];

		let sumW = 0,
			sumWX = 0,
			sumWY = 0,
			sumWXX = 0,
			sumWXY = 0;
		for (let j = 0; j < k; j++) {
			const idx = nbIdx[j];
			const w = _tricubeWeight(nbDist[j] / (maxDist || 1));
			const xj = x[idx];
			const yj = y[idx];
			sumW += w;
			sumWX += w * xj;
			sumWY += w * yj;
			sumWXX += w * xj * xj;
			sumWXY += w * xj * yj;
		}

		const denom = sumW * sumWXX - sumWX * sumWX;
		if (Math.abs(denom) < 1e-10) {
			result[i] = sumWY / sumW;
		} else {
			const slope = (sumW * sumWXY - sumWX * sumWY) / denom;
			const intercept = (sumWY - slope * sumWX) / sumW;
			result[i] = slope * xi + intercept;
		}
	}
	return result;
}

/**
 * loess for any x: the h nearest points of each point, found by sorting every distance (a
 * stable sort, so equal distances stay in index order). The definition _loessSorted follows.
 */
function _loessBySort(x, y, bandwidth) {
	const n = x.length;
	const result = new Array(n);
	const h = Math.max(Math.floor(bandwidth * n), 1);

	for (let i = 0; i < n; i++) {
		const xi = x[i];
		const distances = x.map((xj, j) => ({ dist: Math.abs(xi - xj), index: j }));
		distances.sort((a, b) => a.dist - b.dist);
		const neighbors = distances.slice(0, h);
		const maxDist = neighbors[neighbors.length - 1].dist;
		const weights = neighbors.map((nb) => _tricubeWeight(nb.dist / (maxDist || 1)));

		let sumW = 0,
			sumWX = 0,
			sumWY = 0,
			sumWXX = 0,
			sumWXY = 0;
		for (let j = 0; j < neighbors.length; j++) {
			const idx = neighbors[j].index;
			const w = weights[j];
			const xj = x[idx];
			const yj = y[idx];
			sumW += w;
			sumWX += w * xj;
			sumWY += w * yj;
			sumWXX += w * xj * xj;
			sumWXY += w * xj * yj;
		}

		const denom = sumW * sumWXX - sumWX * sumWX;
		if (Math.abs(denom) < 1e-10) {
			result[i] = sumWY / sumW;
		} else {
			const slope = (sumW * sumWXY - sumWX * sumWY) / denom;
			const intercept = (sumWY - slope * sumWX) / sumW;
			result[i] = slope * xi + intercept;
		}
	}
	return result;
}

/**
 * Dispatch to the appropriate smoother based on `smootherType`.
 * Expects pre-filtered, sorted, NaN-free arrays.
 *
 * @param {number[]} xVals       - sorted x values
 * @param {number[]} yVals       - corresponding y values
 * @param {string}   smootherType - 'moving' | 'whittaker' | 'savitzky' | 'loess'
 * @param {object}   options     - type-specific params
 * @returns {{ x_out: number[], y_out: number[] }}
 */
export function smoothArrays(xVals, yVals, smootherType, options = {}) {
	let smoothedY;
	switch (smootherType) {
		case 'whittaker':
			smoothedY = whittakerEilers(
				yVals,
				options.whittakerLambda ?? 100,
				options.whittakerOrder ?? 2
			);
			break;
		case 'savitzky':
			smoothedY = savitzkyGolay(
				yVals,
				options.savitzkyWindowSize ?? 5,
				options.savitzkyPolyOrder ?? 2
			);
			break;
		case 'loess':
			smoothedY = loess(xVals, yVals, options.loessBandwidth ?? 0.3);
			break;
		case 'moving':
		default:
			smoothedY = movingAverage(
				yVals,
				options.movingAvgWindowSize ?? 5,
				options.movingAvgType ?? 'simple',
				options.movingAvgAlign ?? 'centred'
			);
			break;
	}
	return { x_out: xVals, y_out: smoothedY };
}

/** Where the moving average's window sits (movingAverage, ALIGN). */
export const MOVING_ALIGNS = ['centred', 'trailing', 'forward-reverse'];

/**
 * Moving average smoother over a window of exactly `windowSize` samples.
 *
 * ALIGN.
 *   - 'centred' (the default, and the rule of a node saved without one): an odd window w has
 *     (w - 1) / 2 samples each side. An even window cannot be centred on a sample, so it has
 *     w / 2 - 1 samples before and w / 2 after, as R's stats::filter(sides = 2) and
 *     zoo::rollapply(align = "center") place it ("more of the filter is forward in time than
 *     backward"; pandas rolling(center = True) puts the extra one before). Window 60 averages
 *     60 samples. It used to take floor(w / 2) each side, so an even window averaged w + 1
 *     (60 averaged 61: study 45, 2026-12-03).
 *   - 'trailing': the sample and the w - 1 before it (R's stats::filter(sides = 1), pandas
 *     rolling(w)). Uses only the past, so it lags the signal by (w - 1) / 2 samples.
 *   - 'forward-reverse': the trailing average run forward, then run again over the result in
 *     reverse (the same filter on the reversed series), so the second pass takes the sample and
 *     the w - 1 after it. The lags cancel (zero phase). For 'simple' the two passes together
 *     are the triangular (Bartlett) window of 2w - 1 samples, weights w - |d|: w = 3 gives
 *     (1, 2, 3, 2, 1) / 9. This is the "Butterworth" conditioning of luciferase records in
 *     Yu & Hardin (2007, Methods Mol Biol 362:465-480, doi:10.1007/978-1-59745-257-1_38,
 *     p. 473-476), which runs a 3-h and a 72-h
 *     trailing mean forward and in reverse.
 *
 * ENDS. Near the start and end of the record the window is cut to the samples that exist and
 * the average is over those (R's filter gives NA there instead), so the first and last
 * values average fewer samples than the window. A trailing window at the start averages the
 * samples so far. On Yu & Hardin's record (digitised from their Fig. 2, so approximate) only
 * this rule reproduces the published 72-h trend: r = 0.9996, against 0.74 for keeping the raw
 * value until the window is full.
 *
 * TYPE. 'simple' weights every sample alike. 'weighted' weights a sample max(0, w - distance),
 * distance in samples from the output sample: for a centred window 5 that is (3, 4, 5, 4, 3) / 19,
 * NOT a triangle (whose ends would be small); a trailing window w gets w, w - 1, ..., 1 (the
 * usual linearly weighted moving average). For a triangle use 'simple' with 'forward-reverse'.
 * 'exponential' weights exp(-distance / (w / 3)).
 *
 * MISSING. Missing values (the house rule) are skipped: the average is over the window's
 * present samples. A window with none keeps the input value. In 'forward-reverse' a missing
 * sample is skipped by both passes.
 *
 * @param {number[]} y          - Input signal
 * @param {number}   windowSize - Number of samples averaged
 * @param {string}   type       - 'simple' | 'weighted' | 'exponential' (TYPE)
 * @param {string}   [align]    - 'centred' | 'trailing' | 'forward-reverse' (ALIGN)
 * @returns {number[]}
 */
export function movingAverage(y, windowSize = 5, type = 'simple', align = 'centred') {
	if (align === 'forward-reverse') {
		// A missing sample stays missing for the reverse pass (the forward pass gives it a value
		// from the samples before it, which the reverse pass must not read as data).
		const forward = movingAverage(y, windowSize, type, 'trailing').map((v, i) =>
			isInvalidValue(y[i]) ? null : v
		);
		return movingAverage(forward.reverse(), windowSize, type, 'trailing').reverse();
	}
	const result = [...y];
	const { before, after } =
		align === 'trailing' ? trailingWindowSides(windowSize) : movingWindowSides(windowSize);

	for (let i = 0; i < y.length; i++) {
		let sum = 0;
		let count = 0;
		let weightSum = 0;
		const start = Math.max(0, i - before);
		const end = Math.min(y.length - 1, i + after);

		for (let j = start; j <= end; j++) {
			// The house rule decides what is missing (null, blank, whitespace, text), and Number()
			// converts the rest: `sum += y[j]` on a numeric string concatenated (ROB-8).
			if (!isInvalidValue(y[j])) {
				const yj = Number(y[j]);
				if (type === 'simple') {
					sum += yj;
					count++;
				} else if (type === 'weighted') {
					const distance = Math.abs(i - j);
					const weight = Math.max(0, windowSize - distance);
					sum += yj * weight;
					weightSum += weight;
				} else if (type === 'exponential') {
					const distance = Math.abs(i - j);
					const weight = Math.exp(-distance / (windowSize / 3));
					sum += yj * weight;
					weightSum += weight;
				}
			}
		}

		if (type === 'simple') {
			result[i] = count > 0 ? sum / count : y[i];
		} else {
			result[i] = weightSum > 0 ? sum / weightSum : y[i];
		}
	}
	return result;
}

/** A trailing window of `windowSize`: the sample and the w - 1 before it (movingAverage, ALIGN). */
function trailingWindowSides(windowSize) {
	const w = Math.floor(Number(windowSize));
	return { before: w >= 1 ? w - 1 : 0, after: 0 };
}

/**
 * The samples a centred moving window of `windowSize` takes before and after its centre
 * (movingAverage, WINDOW): (w - 1) / 2 each side for an odd w; w / 2 - 1 before and w / 2
 * after for an even w, as R's stats::filter(sides = 2). Mirrored in tools/ancir_runtime.py and
 * .R (moving_average).
 * @param {number} windowSize
 * @returns {{before: number, after: number}}
 */
export function movingWindowSides(windowSize) {
	const w = Math.floor(Number(windowSize));
	if (!(w >= 1)) return { before: 0, after: 0 };
	return { before: Math.floor((w - 1) / 2), after: Math.floor(w / 2) };
}
