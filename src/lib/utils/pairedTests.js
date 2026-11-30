// @ts-nocheck
// Paired (within-subject) tests for two columns of matched rows: the paired t-test and the
// Wilcoxon signed-rank test. Used by the Compare groups node's "Paired" design.
//
// Row i of the first column and row i of the second are the same subject. A pair with a
// missing value in either column is dropped (the house rule, isInvalidValue), and the number
// of complete pairs is reported. The difference is always FIRST minus SECOND.
//
// PAIRED T-TEST (Student 1908): a one-sample t-test on the differences d,
//     t = mean(d) / (sd(d) / sqrt(n)),  df = n - 1,
// two-sided p from the t distribution, and the (1 - alpha) interval of the mean difference
// mean(d) -+ t(1 - alpha/2, df) sd(d) / sqrt(n). As R t.test(x, y, paired = TRUE) and
// scipy.stats.ttest_rel. Effect size: Cohen's d_z = mean(d) / sd(d) (Cohen 1988, sect. 2.3.5;
// Lakens 2013, eq. 6), the standardised mean of the differences; not the two-sample d.
//
// WILCOXON SIGNED-RANK (Wilcoxon 1945), by the rules of R wilcox.test(x, y, paired = TRUE):
//   - zero differences are DROPPED before ranking (Wilcoxon's own rule; scipy's
//     zero_method = 'wilcox');
//   - the absolute differences are ranked, ties sharing their AVERAGE rank;
//   - V is the sum of the ranks of the positive differences;
//   - the p is EXACT (the null distribution of V: every one of the 2^n sign patterns equally
//     likely) when fewer than 50 non-zero differences remain and there are no ties and no
//     zeros; otherwise the normal approximation with the tie-corrected variance
//     n(n + 1)(2n + 1)/24 - sum(t^3 - t)/48 and a continuity correction of 0.5.
// Effect size: the matched-pairs rank-biserial correlation r = (R+ - R-) / (R+ + R-)
// (Kerby 2014, the simple difference formula), from -1 (every difference negative) to 1.
//
// STATS-LIBRARY POLICY (D13): the t and chi-square tails come from the shared @stdlib-backed
// helpers; the ranking and the exact count are elementary and kept bespoke, pinned to R and
// scipy in pairedTests.test.js and the parity fixtures. Mirrored in tools/ancir_runtime.py
// (paired_t_test, wilcoxon_signed_rank) and tools/ancir_runtime.R.
import tQuantile from '@stdlib/stats-base-dists-t-quantile';
import { isInvalidValue } from './stats.js';
import { pUpperFromF } from './fdist.js';
import { pUpperFromChiSq } from './chisquare.js';
import { median } from './sampleStats.js';

/** R's rule: the exact signed-rank p needs fewer than this many non-zero differences. */
export const WILCOXON_EXACT_MAX_N = 50;

/**
 * The complete pairs of two columns matched by row, and their differences (first - second).
 * @param {ArrayLike<any>} a
 * @param {ArrayLike<any>} b
 * @returns {{x:number[], y:number[], diffs:number[], nPairs:number, nDropped:number}}
 *   nDropped counts the rows (up to the longer column) left out for a missing value.
 */
export function pairedDifferences(a, b) {
	const la = a?.length ?? 0;
	const lb = b?.length ?? 0;
	const rows = Math.max(la, lb);
	const x = [];
	const y = [];
	const diffs = [];
	for (let i = 0; i < rows; i++) {
		const av = i < la ? a[i] : null;
		const bv = i < lb ? b[i] : null;
		if (isInvalidValue(av) || isInvalidValue(bv)) continue;
		const xn = Number(av);
		const yn = Number(bv);
		x.push(xn);
		y.push(yn);
		diffs.push(xn - yn);
	}
	return { x, y, diffs, nPairs: diffs.length, nDropped: rows - diffs.length };
}

/** Plain left-to-right mean (as sampleStats.mean), so the ports can reproduce it exactly. */
function plainMean(values) {
	let s = 0;
	for (const v of values) s += v;
	return s / values.length;
}

/**
 * Paired t-test on two columns matched by row.
 * @param {ArrayLike<any>} a first column
 * @param {ArrayLike<any>} b second column
 * @param {number} [alpha=0.05] the interval is at the 1 - alpha level
 */
export function pairedTTest(a, b, alpha = 0.05) {
	const { diffs, nPairs, nDropped } = pairedDifferences(a, b);
	if (nPairs < 2) {
		return {
			valid: false,
			nPairs,
			nDropped,
			reason: `A paired t-test needs at least 2 complete pairs (found ${nPairs}).`
		};
	}
	const n = nPairs;
	const meanDiff = plainMean(diffs);
	let ss = 0;
	for (const d of diffs) ss += (d - meanDiff) ** 2;
	const sdDiff = Math.sqrt(ss / (n - 1));
	const se = sdDiff / Math.sqrt(n);
	if (!Number.isFinite(meanDiff) || !Number.isFinite(se)) {
		return {
			valid: false,
			nPairs,
			nDropped,
			t: NaN,
			pValue: NaN,
			reason: 'The test statistic could not be computed: a column contains a non-finite value.'
		};
	}
	const df = n - 1;
	// se = 0 (every difference identical): t is 0 for a zero mean difference and infinite
	// otherwise, whose limiting p is 0. The same convention as the Welch t-test here.
	const t = se === 0 ? (meanDiff === 0 ? 0 : Math.sign(meanDiff) * Infinity) : meanDiff / se;
	const pValue = Number.isFinite(t) ? pUpperFromF(t * t, 1, df) : 0;
	const tCrit = tQuantile(1 - alpha / 2, df);
	const half = tCrit * se;
	return {
		valid: true,
		t,
		df,
		pValue,
		difference: meanDiff,
		sdDiff,
		seDiff: se,
		ciLow: meanDiff - half,
		ciHigh: meanDiff + half,
		// Cohen's d_z: undefined when the differences do not vary.
		dz: sdDiff > 0 ? meanDiff / sdDiff : NaN,
		nPairs,
		nDropped
	};
}

/** Average ranks (1-based) of `values`, and the size of each group of tied values. */
function averageRanks(values) {
	const order = values.map((v, i) => i).sort((p, q) => values[p] - values[q]);
	const ranks = new Array(values.length);
	const tieCounts = [];
	let i = 0;
	while (i < order.length) {
		let j = i + 1;
		while (j < order.length && values[order[j]] === values[order[i]]) j++;
		const rank = (i + 1 + j) / 2;
		for (let k = i; k < j; k++) ranks[order[k]] = rank;
		if (j - i > 1) tieCounts.push(j - i);
		i = j;
	}
	return { ranks, tieCounts };
}

/**
 * Two-sided exact p for the signed-rank statistic: 2 P(V <= min(V, M - V)), at most 1, where
 * M = n(n + 1)/2. Under H0 with no ties and no zeros each rank 1..n is positive with
 * probability 1/2, so the number of sign patterns with V = s is the number of subsets of
 * {1..n} that sum to s (a subset-sum count: one pass per rank). Counts stay exact integers
 * below 2^53 for n < 50. Equal to R's psignrank-based p by the symmetry of the distribution.
 * NaN for a V that is not a whole number in [0, M].
 * @param {number} v sum of the positive ranks
 * @param {number} n number of non-zero differences
 */
export function wilcoxonSignedRankExactP(v, n) {
	if (!Number.isInteger(n) || n < 1 || n >= 53) return NaN;
	const total = (n * (n + 1)) / 2;
	if (!(v >= 0 && v <= total)) return NaN;
	const lo = Math.min(v, total - v);
	const k = Math.round(lo);
	if (Math.abs(lo - k) > 1e-7) return NaN;
	const counts = new Array(k + 1).fill(0);
	counts[0] = 1;
	for (let i = 1; i <= n; i++) {
		for (let j = k; j >= i; j--) counts[j] += counts[j - i];
	}
	let cdf = 0;
	for (const c of counts) cdf += c;
	return Math.min(1, (2 * cdf) / 2 ** n);
}

/**
 * Wilcoxon signed-rank test on two columns matched by row (see the header for the rules).
 * @param {ArrayLike<any>} a first column
 * @param {ArrayLike<any>} b second column
 */
export function wilcoxonSignedRank(a, b) {
	const { diffs, nPairs, nDropped } = pairedDifferences(a, b);
	if (nPairs < 1) {
		return {
			valid: false,
			nPairs,
			nDropped,
			reason: 'The Wilcoxon signed-rank test needs at least 1 complete pair (found 0).'
		};
	}
	if (diffs.some((d) => !Number.isFinite(d))) {
		return {
			valid: false,
			nPairs,
			nDropped,
			v: NaN,
			pValue: NaN,
			reason: 'The test statistic could not be computed: a column contains a non-finite value.'
		};
	}
	const nonZero = diffs.filter((d) => d !== 0);
	const nZeros = diffs.length - nonZero.length;
	const n = nonZero.length;
	if (n === 0) {
		return {
			valid: false,
			nPairs,
			nDropped,
			nZeros,
			reason: 'Every difference is zero, so there is nothing to rank.'
		};
	}
	const { ranks, tieCounts } = averageRanks(nonZero.map(Math.abs));
	let v = 0;
	for (let i = 0; i < n; i++) if (nonZero[i] > 0) v += ranks[i];
	const total = (n * (n + 1)) / 2;
	const hasTies = tieCounts.length > 0;

	// The normal approximation's z (reported in both cases, as the Mann-Whitney z is).
	let tieTerm = 0;
	for (const t of tieCounts) tieTerm += t ** 3 - t;
	const sigma = Math.sqrt((n * (n + 1) * (2 * n + 1)) / 24 - tieTerm / 48);
	const centred = v - total / 2;
	const z = sigma > 0 ? (centred - Math.sign(centred) * 0.5) / sigma : 0;

	const pMethod = n < WILCOXON_EXACT_MAX_N && !hasTies && nZeros === 0 ? 'exact' : 'asymptotic';
	const pValue = pMethod === 'exact' ? wilcoxonSignedRankExactP(v, n) : pUpperFromChiSq(z * z, 1);

	return {
		valid: true,
		v,
		vMinus: total - v,
		z,
		pValue,
		pMethod,
		// (R+ - R-) / (R+ + R-), on the non-zero differences.
		rankBiserial: (2 * v) / total - 1,
		medianDifference: median(diffs),
		nPairs,
		nDropped,
		nUsed: n,
		nZeros,
		hasTies
	};
}
