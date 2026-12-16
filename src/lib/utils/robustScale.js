// @ts-check
// Robust scale estimators for the median-based outlier rules (Remove Outliers node).
//
//   scaled MAD = 1.4826 * median_i |x_i - median(x)|
//   Sn         = 1.1926 * lomed_i himed_j |x_i - x_j|            (Rousseeuw and Croux 1993)
//   Qn         = 2.2219 * {|x_i - x_j| : i < j}_(k),  k = C(h, 2), h = floor(n/2) + 1
//
// Rousseeuw, P.J. and Croux, C. (1993) Alternatives to the median absolute deviation.
// Journal of the American Statistical Association 88:1273-1283. The constants make each
// estimator consistent for the SD of a normal distribution. They are the LARGE-SAMPLE
// constants with no small-sample correction factor (robustbase's finite.corr = FALSE), as
// in the analysis book (ANALYSIS_BOOK/figures/ch04_preprocessing_figs.py); the book's
// worked example [12, 15, 11, 14, 13, 16, 250] gives MAD 2.9652, Sn 2.3852, Qn 4.4438.
//
// For Sn the inner median runs over all n values of j INCLUDING j = i (a zero), taking the
// high median (0-based rank floor(n/2) of the sorted row), and the outer one is the low
// median (0-based rank floor((n + 1)/2) - 1).
//
// Algorithms. The definitions are O(n^2) in time and memory (20 000 points would be 4e8
// distances, 3.2 GB), so neither is computed that way here; both are EXACT, not
// approximations, and are tested against the naive definitions (robustScale.test.js):
//   · Sn: on the sorted data, row i's distances are two sorted runs (to the left
//     x_i - x_{i-m}, m = 0..i, and to the right x_{i+m} - x_i), so its himed is the
//     k-th smallest of two sorted sequences, found by binary search in O(log n).
//     O(n log n) in all.
//   · Qn: selection of the k-th smallest of the implicit sorted matrix x_j - x_i (j > i)
//     without materialising it. Each row keeps a window of candidate columns; a pivot is
//     drawn from the remaining candidates, the pairs below and at or below it are counted
//     in O(n) with two monotone pointers, and every row's window is cut to the side that
//     holds rank k. The pivot itself always leaves the candidates, and a random pivot
//     removes a constant fraction of them on average, so this takes O(log n) passes:
//     O(n log n) expected (the idea of Johnson and Mizoguchi 1978 that Croux and Rousseeuw
//     1992 use for Qn). The pivots come from a fixed-seed generator so runs are repeatable;
//     the RESULT does not depend on them, since the answer is always an actual distance.
// Distances are formed by the same floating-point subtraction the naive definition uses,
// so the fast and naive answers are bit-for-bit equal.

export const MAD_CONSTANT = 1.4826;
export const SN_CONSTANT = 1.1926;
export const QN_CONSTANT = 2.2219;

/**
 * Ascending numeric copy of the values.
 * @param {ArrayLike<number>} x
 */
function sortedCopy(x) {
	return Float64Array.from(x).sort();
}

/**
 * Median of an ascending array: the middle value, or the mean of the two middle values
 * (numpy.median's convention). NaN for an empty array.
 * @param {ArrayLike<number>} s
 */
export function medianOfSorted(s) {
	const n = s.length;
	if (!n) return NaN;
	const mid = n >> 1;
	return n % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * Median of clean numeric values (NaN for none).
 * @param {ArrayLike<number>} x
 */
export function medianValue(x) {
	return medianOfSorted(sortedCopy(x));
}

/**
 * Scaled MAD: 1.4826 * median |x_i - median(x)|. NaN for empty input; 0 when more than
 * half the values are identical.
 * @param {ArrayLike<number>} x clean numeric values
 */
export function madScale(x) {
	const n = x.length;
	if (!n) return NaN;
	const med = medianValue(x);
	const dev = new Float64Array(n);
	for (let i = 0; i < n; i++) dev[i] = Math.abs(x[i] - med);
	dev.sort();
	return MAD_CONSTANT * medianOfSorted(dev);
}

/**
 * Rousseeuw-Croux Sn with the large-sample constant 1.1926 (no small-sample factor).
 * Exact, O(n log n). NaN for empty input; 0 when more than half the values are identical.
 * @param {ArrayLike<number>} x clean numeric values
 */
export function snScale(x) {
	const n = x.length;
	if (!n) return NaN;
	const s = sortedCopy(x);
	const rank = n >> 1; // 0-based rank of the high median of a row of n distances
	const inner = new Float64Array(n);
	for (let i = 0; i < n; i++) {
		// Row i, as two ascending runs: left[m] = s[i] - s[i - m] (m = 0..i; m = 0 is the
		// zero distance to itself) and right[m] = s[i + 1 + m] - s[i] (m = 0..n - 2 - i).
		// The value of 0-based rank `rank` in their merge: take `ca` from the left run and
		// `rank + 1 - ca` from the right, with ca the smallest count at which the next left
		// value is no smaller than the last right value taken.
		const lenL = i + 1;
		const lenR = n - 1 - i;
		let lo = Math.max(0, rank + 1 - lenR);
		let hi = Math.min(rank + 1, lenL);
		while (lo < hi) {
			const ca = (lo + hi) >> 1;
			const cb = rank + 1 - ca;
			// ca < lenL and cb > 0 hold here: ca < hi <= lenL, and cb > rank + 1 - hi >= 0.
			if (s[i] - s[i - ca] < s[i + cb] - s[i]) lo = ca + 1;
			else hi = ca;
		}
		const ca = lo;
		const cb = rank + 1 - ca;
		const a = ca > 0 ? s[i] - s[i - (ca - 1)] : -Infinity;
		const b = cb > 0 ? s[i + cb] - s[i] : -Infinity;
		inner[i] = Math.max(a, b);
	}
	inner.sort();
	return SN_CONSTANT * inner[((n + 1) >> 1) - 1];
}

/**
 * Rousseeuw-Croux Qn with the large-sample constant 2.2219 (no small-sample factor).
 * Exact, O(n log n) expected. NaN for fewer than 2 values; 0 when at least C(h, 2) of the
 * pairs are tied (h = floor(n/2) + 1), for example when more than half the values agree.
 * @param {ArrayLike<number>} x clean numeric values
 */
export function qnScale(x) {
	const n = x.length;
	if (n < 2) return NaN;
	const s = sortedCopy(x);
	const h = (n >> 1) + 1;
	const k = (h * (h - 1)) / 2; // 1-based rank among the n(n - 1)/2 pairs
	// Candidate columns of row i (the pairs (i, j), j > i, distance s[j] - s[i], ascending
	// in j) are lo[i]..hi[i] inclusive; empty when lo[i] > hi[i].
	const lo = new Int32Array(n);
	const hi = new Int32Array(n);
	for (let i = 0; i < n; i++) {
		lo[i] = i + 1;
		hi[i] = n - 1;
	}
	const firstGE = new Int32Array(n); // first j > i with s[j] - s[i] >= pivot
	const firstGT = new Int32Array(n); // first j > i with s[j] - s[i] > pivot
	let seed = 0x9e3779b9;
	const rand = () => {
		// mulberry32: only steers the pivot choice, never the result.
		seed = (seed + 0x6d2b79f5) >>> 0;
		let t = seed;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	for (;;) {
		let total = 0;
		for (let i = 0; i < n - 1; i++) if (hi[i] >= lo[i]) total += hi[i] - lo[i] + 1;
		// The k-th pair always stays among the candidates, so total >= 1 here.
		let r = Math.floor(rand() * total);
		let pivot = NaN;
		for (let i = 0; i < n - 1; i++) {
			if (hi[i] < lo[i]) continue;
			const w = hi[i] - lo[i] + 1;
			if (r < w) {
				pivot = s[lo[i] + r] - s[i];
				break;
			}
			r -= w;
		}
		// Count pairs below and at or below the pivot. In row i the distance is ascending in
		// j, and the first qualifying j never moves left as i grows, so two pointers suffice.
		let below = 0;
		let atOrBelow = 0;
		let ja = 1;
		let jb = 1;
		for (let i = 0; i < n - 1; i++) {
			if (ja < i + 1) ja = i + 1;
			while (ja < n && s[ja] - s[i] < pivot) ja++;
			if (jb < i + 1) jb = i + 1;
			while (jb < n && s[jb] - s[i] <= pivot) jb++;
			firstGE[i] = ja;
			firstGT[i] = jb;
			below += ja - (i + 1);
			atOrBelow += jb - (i + 1);
		}
		if (k <= below) {
			for (let i = 0; i < n - 1; i++) if (hi[i] > firstGE[i] - 1) hi[i] = firstGE[i] - 1;
		} else if (k > atOrBelow) {
			for (let i = 0; i < n - 1; i++) if (lo[i] < firstGT[i]) lo[i] = firstGT[i];
		} else {
			return QN_CONSTANT * pivot;
		}
	}
}
