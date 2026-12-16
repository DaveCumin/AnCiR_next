// @ts-nocheck
/**
 * Permutation test of group labels: is a summary different between groups of subjects?
 *
 * Under the null hypothesis that the grouping does nothing, the labels are arbitrary: any
 * subject could equally have carried any label, so every relabelling that keeps the group
 * sizes is equally likely (Ernst 2004, Statistical Science 19:676-685; Analysis book Ch 6,
 * sec:permutation). Each SUBJECT keeps its value; only the labels move. That is why it is
 * valid for any per-subject rhythm summary (period, amplitude, acrophase as a number,
 * an NPCRA metric) however autocorrelated the record each summary came from, and for
 * summaries with no formula for a standard error.
 *
 * Statistic: two groups, the difference in means (first minus second), tested two-sided on
 * its absolute value, as the book's worked example; three or more, the one-way ANOVA F
 * (ranked by the between-group sum of squares, which orders the labellings exactly as F
 * does because the total sum of squares is the same for all of them).
 *
 * p-value: when the number of distinct labellings, N! / (n1! n2! ...), is no more than
 * `nPermutations`, every labelling is enumerated and p is the share at least as extreme as
 * the observed one (the observed labelling among them): the exact permutation p. Otherwise
 * `nPermutations` labellings are drawn at random (a seeded Fisher-Yates shuffle of the
 * pooled values, the RNG of permutationTest.js) and p = (b + 1) / (m + 1), which is never 0
 * and keeps the test's level (Phipson and Smyth 2010, Stat. Appl. Genet. Mol. Biol. 9:39).
 *
 * A labelling ties the observed one when its statistic is within a relative 1e-9 (rounding of
 * the sums), and a tie counts as at least as extreme.
 *
 * Mirrored in tools/ancir_runtime.py and tools/ancir_runtime.R (label_permutation_test).
 */
import { createSeededRNG } from './permutationTest.js';

export const DEFAULT_LABEL_PERMUTATIONS = 9999;
export const DEFAULT_LABEL_PERMUTATION_SEED = 12345;
const TIE = 1e-9;

/** N! / (n1! n2! ...) for group sizes `sizes`, as a float (Infinity past ~1e308). */
export function countLabellings(sizes) {
	let total = 0;
	let logCount = 0;
	for (const n of sizes) {
		for (let i = 1; i <= n; i++) logCount += Math.log(total + i) - Math.log(i);
		total += n;
	}
	return Math.round(Math.exp(logCount));
}

/**
 * The smallest p any data can give (distinct values), from the group sizes alone: the most
 * extreme grouping and every relabelling that only swaps the labels of groups of the same size
 * (the same split, so the same statistic), over all N! / (n1! n2! ...) labellings. Two groups
 * of equal size: the mirror image, 2 / N (Analysis book Ch 6: three animals per group can
 * never give p below 0.10); sizes 2 and 4: 1 / 15; three pairs: 3! / 90.
 * @param {number[]} sizes
 */
export function minAttainableP(sizes) {
	const sameSize = {};
	for (const n of sizes) sameSize[n] = (sameSize[n] ?? 0) + 1;
	let swaps = 1;
	for (const m of Object.values(sameSize)) for (let i = 2; i <= m; i++) swaps *= i;
	return Math.min(1, swaps / countLabellings(sizes));
}

/**
 * The statistic for one labelling given its group sums (the values themselves never move:
 * every labelling has the same pooled values, so only the sums differ).
 * Two groups: mean of the first minus mean of the second. More: the between-group SS.
 */
function makeStat(sizes, total) {
	const N = sizes.reduce((a, b) => a + b, 0);
	if (sizes.length === 2) {
		const [n1, n2] = sizes;
		return (sums) => sums[0] / n1 - (total - sums[0]) / n2;
	}
	return (sums) => {
		let ssb = 0;
		for (let g = 0; g < sizes.length; g++) ssb += (sums[g] * sums[g]) / sizes[g];
		return ssb - (total * total) / N;
	};
}

/** How extreme a statistic is: |difference| (two-sided), or the between-group SS. */
const extremity = (twoGroups) => (s) => (twoGroups ? Math.abs(s) : s);

/**
 * @param {number[][]} groups  one array of values per group, in the order the statistic uses
 * @param {object} [opts]
 * @param {number} [opts.nPermutations=9999]  random labellings when there are more than this
 * @param {number} [opts.seed=12345]
 * @returns {{valid:boolean, reason:string, statistic:number, statisticName:string,
 *   pValue:number, exact:boolean, nLabellings:number, nPermutations:number, minP:number}}
 */
export function labelPermutationTest(groups, opts = {}) {
	// A missing setting (null or undefined) is the default; so is a non-number.
	const num = (v) => (v == null || v === '' ? NaN : Number(v));
	const nPerm = Math.max(1, Math.floor(num(opts.nPermutations) || DEFAULT_LABEL_PERMUTATIONS));
	const seed = Number.isFinite(num(opts.seed)) ? num(opts.seed) : DEFAULT_LABEL_PERMUTATION_SEED;
	const fail = (reason) => ({
		valid: false,
		reason,
		statistic: NaN,
		statisticName: '',
		pValue: NaN,
		exact: false,
		nLabellings: NaN,
		nPermutations: 0,
		minP: NaN
	});
	const gs = (groups ?? []).map((g) => (g ?? []).map(Number));
	if (gs.length < 2 || gs.some((g) => g.length === 0)) {
		return fail('A permutation test needs at least 2 groups, each with at least one value.');
	}
	if (gs.some((g) => g.some((v) => !Number.isFinite(v)))) {
		return fail('The permutation test cannot rank a non-finite value; a group contains one.');
	}
	const sizes = gs.map((g) => g.length);
	const pooled = gs.flat();
	const N = pooled.length;
	const total = pooled.reduce((a, b) => a + b, 0);
	const twoGroups = gs.length === 2;
	const stat = makeStat(sizes, total);
	const ext = extremity(twoGroups);

	const observedSums = gs.map((g) => g.reduce((a, b) => a + b, 0));
	const observed = stat(observedSums);
	const obsExt = ext(observed);
	const atLeast = (s) => {
		const e = ext(s);
		return e >= obsExt - TIE * Math.max(Math.abs(obsExt), Math.abs(e), 1e-300);
	};

	// The statistic reported: the difference in means, or the one-way F.
	let reported = observed;
	if (!twoGroups) {
		let ssw = 0;
		gs.forEach((g, i) => {
			const m = observedSums[i] / g.length;
			for (const v of g) ssw += (v - m) * (v - m);
		});
		const dfB = gs.length - 1;
		const dfW = N - gs.length;
		reported = dfW > 0 ? observed / dfB / (ssw / dfW) : NaN;
		if (dfW > 0 && ssw === 0) reported = observed > 0 ? Infinity : 0;
	}

	const nLabellings = countLabellings(sizes);
	const minP = minAttainableP(sizes);

	let extreme = 0;
	let count = 0;
	let exact = false;
	if (nLabellings <= nPerm) {
		exact = true;
		// Enumerate: choose the members of group 0, then group 1 from what is left, ... The
		// last group takes the rest. Only the group sums are needed.
		const sums = new Array(gs.length).fill(0);
		const used = new Uint8Array(N);
		const recurse = (g) => {
			if (g === gs.length - 1) {
				let rest = total;
				for (let h = 0; h < g; h++) rest -= sums[h];
				sums[g] = rest;
				count++;
				if (atLeast(stat(sums))) extreme++;
				return;
			}
			const want = sizes[g];
			const pick = (from, left, acc) => {
				if (left === 0) {
					sums[g] = acc;
					recurse(g + 1);
					return;
				}
				for (let i = from; i <= N - left; i++) {
					if (used[i]) continue;
					used[i] = 1;
					pick(i + 1, left - 1, acc + pooled[i]);
					used[i] = 0;
				}
			};
			pick(0, want, 0);
		};
		recurse(0);
	} else {
		const rng = createSeededRNG(seed);
		const arr = [...pooled];
		const sums = new Array(gs.length).fill(0);
		for (let r = 0; r < nPerm; r++) {
			// Fisher-Yates, as permutationTest.js shuffleArraySeeded.
			for (let i = arr.length - 1; i > 0; i--) {
				const j = Math.floor(rng() * (i + 1));
				const tmp = arr[i];
				arr[i] = arr[j];
				arr[j] = tmp;
			}
			let k = 0;
			for (let g = 0; g < gs.length; g++) {
				let s = 0;
				for (let i = 0; i < sizes[g]; i++) s += arr[k++];
				sums[g] = s;
			}
			if (atLeast(stat(sums))) extreme++;
		}
		count = nPerm;
	}

	const pValue = exact ? extreme / count : (extreme + 1) / (count + 1);
	return {
		valid: true,
		reason: '',
		statistic: reported,
		statisticName: twoGroups ? 'difference in means' : 'F',
		pValue,
		exact,
		nLabellings,
		nPermutations: count,
		minP: exact ? minP : 1 / (count + 1)
	};
}
