<script module>
	import { normalizeYInputs, migrateLegacyYIN } from '$lib/tableProcesses/tpArgHelpers.js';
	import { writeOutputColumn } from '$lib/tableProcesses/outputColumns.js';
	// @ts-nocheck
	import { mean, sampleVariance, sampleStd, median } from '$lib/utils/sampleStats.js';
	import { getColumnById } from '$lib/core/Column.svelte';
	import { columnDisplayName, columnNamer } from '$lib/core/columnLabels.js';
	import { uniqueNames } from '$lib/core/uniqueNames.js';
	import { isInvalidValue } from '$lib/utils/stats.js';
	import { isMissingCategory } from '$lib/utils/chisquare.js';
	import { nodeMemo, restoreOrCompute } from '$lib/core/computeMemo.js';
	// Upper tails computed directly (fdist.js, chisqSf.js), not as 1 - cdf, so a strong
	// effect's p is reported (e.g. 1e-34) instead of being rounded to 0.
	import { pUpperFromF } from '$lib/utils/fdist.js';
	import { pAdjust } from '$lib/utils/pAdjust.js';
	import { formatP, isPValueLabel, pEquals as pEqualsText } from '$lib/utils/formatNumber.js';
	import { pUpperFromChiSq } from '$lib/utils/chisquare.js';
	import { jarqueBera } from '$lib/utils/normality.js';
	import { mannWhitneyExactP, mannWhitneyUsesExact } from '$lib/utils/mannWhitneyExact.js';
	import { studentizedRangeSf, studentizedRangeQuantile } from '$lib/utils/studentizedRange.js';
	import tQuantile from '@stdlib/stats-base-dists-t-quantile';
	import { pairedTTest, wilcoxonSignedRank, pairedDifferences } from '$lib/utils/pairedTests.js';
	import {
		labelPermutationTest,
		countLabellings,
		minAttainableP,
		DEFAULT_LABEL_PERMUTATIONS,
		DEFAULT_LABEL_PERMUTATION_SEED
	} from '$lib/utils/labelPermutation.js';

	const displayName = 'Compare groups (stats)';

	/**
	 * The name a column is SHOWN by (a node output's label, e.g. Join Data's "amplitude", not its
	 * stored `joined_21_3`), for the stats table, the warnings and the export.
	 * `namer`: one columnNamer() shared by every series of a run (a namer indexes every column
	 * owner in the session, so one per series made n y columns cost O(n^2)).
	 */
	const shownName = (col, namer) => columnDisplayName(col, namer) || col.name;
	const defaults = new Map([
		['xIN', { val: -1 }],
		['yIN', { val: [] }],
		['method', { val: 'auto' }], // auto | ttest | anova | mannwhitney | kruskal | permutation
		// The permutation test of the group labels (method 'permutation'; utils/labelPermutation.js):
		// every labelling when there are no more than nPermutations, else nPermutations random ones
		// drawn from permSeed. Read only by that method.
		['nPermutations', { val: DEFAULT_LABEL_PERMUTATIONS }],
		['permSeed', { val: DEFAULT_LABEL_PERMUTATION_SEED }],
		// The design. 'independent' (the default, and what every session saved before the
		// option existed gets): the groups are separate subjects, tested with `method`.
		// 'paired': exactly two y columns of MATCHED rows (row i is the same subject in both),
		// tested with `pairedMethod` on the row differences (first - second); the group column
		// is not used. The paired test is always the user's choice: nothing switches between
		// the two paired methods from a normality pre-test.
		['design', { val: 'independent' }], // independent | paired
		['pairedMethod', { val: 'pairedt' }], // pairedt | wilcoxon
		['alpha', { val: 0.05 }],
		['postHocEnabled', { val: true }],
		// Scalar-metric output ports (one value per y input, in yIN order; a
		// single value in the no-group multi-Y fallback mode). `statistic` is the
		// chosen test's statistic (t / F / U / H), `pvalue` its p-value.
		// effectSize: the effect size belonging to whichever test ran — Cohen's d
		// (Welch t), eta-squared (ANOVA), r = |z|/sqrt(n) (Mann-Whitney),
		// epsilon-squared (Kruskal-Wallis), Cohen's d_z (paired t) or the matched-pairs
		// rank-biserial r (Wilcoxon signed-rank). Without a port they could not be
		// plotted, corrected or compared downstream.
		['out', { statistic: { val: -1 }, pvalue: { val: -1 }, effectSize: { val: -1 } }],
		['valid', { val: false }],
		['forcollected', { val: false }],
		['collectedType', { val: 'groupcomparison' }]
	]);

	export const definition = {
		displayName,
		defaults,
		func: groupcomparison,
		columnIdFields: { scalar: ['xIN'], array: ['yIN'] },
		nodeSpec: {
			id: 'tableprocess.groupcomparison',
			inputs: [
				{ name: 'xIN', kind: 'column', cardinality: 'one' },
				{ name: 'yIN', kind: 'column', cardinality: 'many' }
			],
			outputs: [
				// Scalar-metric ports (one value per y input).
				{ name: 'statistic', kind: 'column', cardinality: 'one', metric: true },
				{ name: 'pvalue', kind: 'column', cardinality: 'one', metric: true },
				{ name: 'effectSize', kind: 'column', cardinality: 'one', metric: true }
			]
		}
	};

	/**
	 * The present values of a column as numbers: the house rule (isInvalidValue) drops null,
	 * blank, whitespace-only and non-numeric text, then Number() converts what is left. A bare
	 * `!Number.isNaN(v)` does not coerce, so '' and ' ' became 0 and 'n/a' survived as NaN.
	 */
	function presentNumbers(values) {
		const out = [];
		for (const v of values ?? []) if (!isInvalidValue(v)) out.push(Number(v));
		return out;
	}

	/** The reason given when a test statistic comes out NaN (never reported as p = 0). */
	const NON_FINITE_REASON =
		'The test statistic could not be computed: a group contains a non-finite value.';

	function buildGroups(groupData, yData) {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local grouping map drained into an array before buildGroups() returns; never read reactively
		const buckets = new Map();
		for (let i = 0; i < yData.length; i++) {
			const gRaw = groupData?.[i];
			const yRaw = yData?.[i];
			// A missing label (null, blank, NaN or 'NaN') is not a group, and a missing value is
			// not a zero: both rows are dropped (isMissingCategory / isInvalidValue).
			if (isMissingCategory(gRaw) || isInvalidValue(yRaw)) continue;
			const g = String(gRaw);
			if (!buckets.has(g)) buckets.set(g, []);
			buckets.get(g).push(Number(yRaw));
		}
		return Array.from(buckets.entries()).map(([name, values]) => {
			const n = values.length;
			const m = mean(values);
			const sd = sampleStd(values);
			return { name, values, n, mean: m, sd };
		});
	}

	/**
	 * Group labels made unique with the app's "(n)" suffix: "phase", "phase (2)". Columns used
	 * as groups often share a name (every Cosinor acrophase output is "Acrophase"), and two
	 * groups both called "phase" cannot be told apart in the summary or the post-hoc pairs.
	 * The rule is the app's one for every node's inputs (core/uniqueNames.js). Exported for its
	 * test.
	 */
	export function uniqueGroupNames(names) {
		return uniqueNames(names);
	}

	function buildGroupsFromYColumns(yINs) {
		const groups = [];
		// One namer for every group name, built on first use (see shownName).
		let namer = null;
		for (const yId of yINs) {
			if (yId == null || yId === -1) continue;
			const yCol = getColumnById(yId);
			if (!yCol) continue;
			const values = presentNumbers(yCol.getData());
			if (!values.length) continue;
			groups.push({
				name: shownName(yCol, (namer ??= columnNamer())) || String(yId),
				values,
				n: values.length,
				mean: mean(values),
				sd: sampleStd(values)
			});
		}
		const names = uniqueGroupNames(groups.map((g) => g.name));
		return groups.map((g, i) => ({ ...g, name: names[i] }));
	}

	function rankWithTies(values) {
		const indexed = values.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
		const ranks = new Array(values.length);
		const tieCounts = [];
		let pos = 1;
		let i = 0;
		while (i < indexed.length) {
			let j = i + 1;
			while (j < indexed.length && indexed[j].v === indexed[i].v) j++;
			const count = j - i;
			const avgRank = (2 * pos + count - 1) / 2;
			for (let k = i; k < j; k++) ranks[indexed[k].i] = avgRank;
			if (count > 1) tieCounts.push(count);
			pos += count;
			i = j;
		}
		return { ranks, tieCounts };
	}

	/**
	 * Holm (1979) step-down across the post-hoc pairs, via the shared pAdjust. A pair whose p
	 * is not finite gets a NaN adjusted p and is left out of the family size n, as R p.adjust
	 * does for NA. This used to read it as p = 1 and count it in n, which inflated every other
	 * pair's adjusted p (review STAT-U6). Exported for its test.
	 */
	export function holmAdjust(pairs) {
		const adjusted = pAdjust(
			pairs.map((p) => p.pValue),
			'holm'
		);
		return pairs.map((p, i) => ({ ...p, pAdjusted: adjusted[i] }));
	}

	// "= 0.0123" or "< 1e-300": the app's one p-value rule (utils/formatNumber.js).
	function formatPValue(pValue) {
		return pEqualsText(pValue, { missing: 'NaN' });
	}

	export function jarqueBeraNormality(values) {
		const clean = presentNumbers(values);
		const n = clean.length;
		if (n < 8) {
			return {
				evaluable: false,
				normal: null,
				reason: `Normality check skipped because n = ${n} (< 8).`
			};
		}

		const variance = sampleVariance(clean);
		if (!Number.isFinite(variance) || variance === 0) {
			return {
				evaluable: true,
				normal: false,
				statistic: Number.POSITIVE_INFINITY,
				pValue: 0,
				reason: 'All values are identical or have zero variance.'
			};
		}

		// The textbook statistic on the population (n-divisor) moments, shared with the
		// NormalityTest node (Jarque and Bera 1987; scipy.stats.jarque_bera). This used to be a
		// local copy standardised by the n - 1 SD, which shrank skewness and kurtosis (STAT-25).
		const jb = jarqueBera(clean);
		const pValue = jb.pvalue;

		return {
			evaluable: true,
			normal: Number.isFinite(pValue) ? pValue >= 0.05 : false,
			statistic: jb.statistic,
			pValue
		};
	}

	// `alpha` is read by the permutation warning (the smallest attainable p against alpha).
	export function getComparisonWarnings(groups, chosen, alpha = 0.05) {
		if (!chosen || !Array.isArray(groups) || groups.length < 2) return [];

		const warnings = [];
		const parametric = chosen === 'ttest' || chosen === 'anova';

		if (chosen === 'permutation') {
			// The book's point (Ch 6, sec:permutation): with few subjects there are few labellings,
			// and the smallest p the test can give may be above alpha whatever the data.
			const sizes = groups.map((g) => g.n);
			const minP = minAttainableP(sizes);
			if (sizes.every((n) => n > 0) && minP > alpha) {
				warnings.push(
					`With groups of ${sizes.join(', ')} there are only ${countLabellings(sizes)} ways to assign the labels, so the smallest p this test can give is ${formatNumberShort(minP)}, above alpha (${alpha}): no difference, however large, can be significant. Add subjects.`
				);
			}
			return warnings;
		}

		if (parametric) {
			for (const group of groups) {
				const normality = jarqueBeraNormality(group.values);
				if (!normality.evaluable) {
					warnings.push(
						`Group "${group.name}": ${normality.reason} Parametric tests are less robust with very small groups.`
					);
					continue;
				}
				if (normality.normal === false) {
					warnings.push(
						`Group "${group.name}" appears non-normal by Jarque-Bera (p ${formatPValue(normality.pValue)}). ${chosen === 'ttest' ? 'Welch t-test' : 'ANOVA'} assumes approximately normal data within each group.`
					);
				}
			}

			const variances = groups
				.map((group) => sampleVariance(group.values))
				.filter((value) => Number.isFinite(value) && value > 0);
			if (variances.length >= 2) {
				const minVariance = Math.min(...variances);
				const maxVariance = Math.max(...variances);
				if (minVariance > 0 && maxVariance / minVariance > 4) {
					warnings.push(
						`Group variances differ by more than 4×. ${chosen === 'anova' ? 'ANOVA can be sensitive to heteroscedasticity.' : 'Welch t-test is variance-robust, but interpretation still needs caution.'}`
					);
				}
			}
		} else {
			for (const group of groups) {
				if (group.n < 5) {
					warnings.push(
						`Group "${group.name}" has only ${group.n} values. Rank-based tests will run, but p-values are coarse with very small groups.`
					);
				}
				const variance = sampleVariance(group.values);
				if (group.n > 1 && Number.isFinite(variance) && variance === 0) {
					warnings.push(
						`Group "${group.name}" has zero variance. Rank-based comparisons may be dominated by ties.`
					);
				}
			}
		}

		return Array.from(new Set(warnings));
	}

	/** A number for a sentence: at most 3 significant figures. */
	function formatNumberShort(v) {
		return String(Number(Number(v).toPrecision(3)));
	}

	export const PERMUTATION_TEST = 'Permutation (labels)';

	/** A count of labellings in words: 40,116,600 (more than 1e15: 3.2e+20). */
	function countText(n) {
		if (n < 1e15) return n.toLocaleString('en-US');
		// Past exact integers: "about 1.1 × 10²²", not "1.1e+22".
		const [mant, exp] = Number(n).toExponential(1).split('e');
		const sup = String(Number(exp)).replace(
			/[-0-9]/g,
			(c) => '⁻⁰¹²³⁴⁵⁶⁷⁸⁹'['-0123456789'.indexOf(c)]
		);
		return `about ${mant} × 10${sup}`;
	}

	/**
	 * The permutation test of the group labels (utils/labelPermutation.js): two groups, the
	 * difference in means (first minus second), two-sided; three or more, the one-way F. The
	 * effect size is the one the matching parametric test reports (Cohen's d with the pooled
	 * SD; eta squared), so a permutation run and a Welch / ANOVA run of the same data share it.
	 * Post-hoc (3+ groups): every pair by the same test on the difference in means, Holm
	 * adjusted.
	 */
	export function permutationComparison(groups, perm, alpha = 0.05, postHocEnabled = true) {
		// A missing setting (null or undefined) is the default; so is a non-number.
		const num = (v) => (v == null || v === '' ? NaN : Number(v));
		const opts = {
			nPermutations: num(perm?.nPermutations) || DEFAULT_LABEL_PERMUTATIONS,
			seed: Number.isFinite(num(perm?.seed)) ? num(perm.seed) : DEFAULT_LABEL_PERMUTATION_SEED
		};
		const r = labelPermutationTest(
			groups.map((g) => g.values),
			opts
		);
		if (!r.valid) return { valid: false, reason: r.reason };
		const two = groups.length === 2;
		const base = two ? welchTTest(groups[0], groups[1], alpha) : oneWayAnova(groups);
		const out = {
			valid: true,
			permStatistic: r.statistic,
			pValue: r.pValue,
			pExact: r.exact,
			nLabellings: r.nLabellings,
			nPermutations: r.nPermutations,
			permSeed: opts.seed,
			minP: r.minP
		};
		if (two) {
			out.difference = r.statistic;
			out.cohenD = base?.cohenD ?? NaN;
		} else {
			out.etaSquared = base?.etaSquared ?? NaN;
			if (postHocEnabled) {
				const pairs = [];
				for (let i = 0; i < groups.length; i++) {
					for (let j = i + 1; j < groups.length; j++) {
						const pr = labelPermutationTest([groups[i].values, groups[j].values], opts);
						pairs.push({
							groupA: groups[i].name,
							groupB: groups[j].name,
							diff: pr.statistic,
							statistic: pr.statistic,
							pValue: pr.pValue,
							pMethod: pr.exact ? 'permutation-exact' : 'permutation-random'
						});
					}
				}
				out.postHoc = holmAdjust(pairs).map((q) => ({ ...q, significant: q.pAdjusted < alpha }));
				out.postHocLabel =
					'Pairwise permutation tests, difference in means (Holm adjusted p-values)';
			}
		}
		return out;
	}

	export function welchTTest(groupA, groupB, alpha = 0.05) {
		const n1 = groupA.n;
		const n2 = groupB.n;
		if (n1 < 2 || n2 < 2) {
			return { valid: false, reason: 'Each group needs at least 2 valid values for a t-test.' };
		}

		const m1 = groupA.mean;
		const m2 = groupB.mean;
		if (!Number.isFinite(m1) || !Number.isFinite(m2)) {
			return { valid: false, t: NaN, pValue: NaN, reason: NON_FINITE_REASON };
		}
		const v1 = sampleVariance(groupA.values);
		const v2 = sampleVariance(groupB.values);
		const a = v1 / n1;
		const b = v2 / n2;
		const se = Math.sqrt(a + b);
		const diff = m1 - m2;

		if (!Number.isFinite(se) || se < 0) {
			return { valid: false, reason: 'Unable to compute standard error for t-test.' };
		}

		const t = se === 0 ? (diff === 0 ? 0 : Number.POSITIVE_INFINITY) : diff / se;
		const dfNum = (a + b) ** 2;
		const dfDen = (a * a) / (n1 - 1) + (b * b) / (n2 - 1);
		const df = dfDen === 0 ? n1 + n2 - 2 : dfNum / dfDen;
		// t = +-Infinity only from the se === 0 branch above (zero variance in both groups,
		// different means): p = 0 is its limit. A NaN t is never mapped to 0.
		const pValue = Number.isFinite(t) ? pUpperFromF(t * t, 1, df) : 0;

		const tCrit = Number.isFinite(df) ? tQuantile(1 - alpha / 2, df) : NaN;
		const ciHalf = Number.isFinite(tCrit) && Number.isFinite(se) ? tCrit * se : NaN;
		const ciLow = Number.isFinite(ciHalf) ? diff - ciHalf : NaN;
		const ciHigh = Number.isFinite(ciHalf) ? diff + ciHalf : NaN;

		const pooledDen = n1 + n2 - 2;
		const pooledVar = pooledDen > 0 ? ((n1 - 1) * v1 + (n2 - 1) * v2) / pooledDen : NaN;
		const cohenD = Number.isFinite(pooledVar) && pooledVar > 0 ? diff / Math.sqrt(pooledVar) : NaN;

		return {
			valid: true,
			t,
			df,
			pValue,
			difference: diff,
			ciLow,
			ciHigh,
			cohenD
		};
	}

	export function oneWayAnova(groups) {
		const usable = groups.filter((g) => g.n > 0);
		if (usable.length < 2) {
			return { valid: false, reason: 'ANOVA needs at least 2 non-empty groups.' };
		}

		const nTotal = usable.reduce((acc, g) => acc + g.n, 0);
		const k = usable.length;
		if (nTotal <= k) {
			return { valid: false, reason: 'ANOVA needs at least one group with more than 1 value.' };
		}

		const grandMean = usable.reduce((acc, g) => acc + g.mean * g.n, 0) / nTotal;
		let ssBetween = 0;
		let ssWithin = 0;
		for (const g of usable) {
			ssBetween += g.n * (g.mean - grandMean) ** 2;
			for (const v of g.values) ssWithin += (v - g.mean) ** 2;
		}

		const dfBetween = k - 1;
		const dfWithin = nTotal - k;
		const msBetween = ssBetween / dfBetween;
		const msWithin = ssWithin / dfWithin;
		let f = NaN;
		if (msWithin === 0) {
			f = msBetween === 0 ? 0 : Number.POSITIVE_INFINITY;
		} else {
			f = msBetween / msWithin;
		}
		if (Number.isNaN(f)) return { valid: false, f: NaN, pValue: NaN, reason: NON_FINITE_REASON };
		// f = Infinity only when msWithin === 0 and the means differ: p = 0 is its limit.
		const pValue = Number.isFinite(f) ? pUpperFromF(f, dfBetween, dfWithin) : 0;
		const etaSquared = ssBetween + ssWithin > 0 ? ssBetween / (ssBetween + ssWithin) : NaN;

		return {
			valid: true,
			f,
			dfBetween,
			dfWithin,
			msWithin,
			pValue,
			ssBetween,
			ssWithin,
			etaSquared
		};
	}

	/**
	 * Tukey-Kramer post-hoc for a one-way ANOVA (Tukey's HSD with Kramer's
	 * adjustment for unequal group sizes), as scipy.stats.tukey_hsd and
	 * statsmodels pairwise_tukeyhsd compute it. For each pair,
	 *   q = |mean_i - mean_j| / sqrt(MSE / 2 * (1/n_i + 1/n_j)),
	 * referred to the studentized range with k = number of non-empty groups and
	 * df = N - k (the ANOVA error df). That p already controls the familywise
	 * error over all pairs, so it is reported as `pAdjusted`; `pValue` is the same
	 * q against the range of two means (the pooled-variance t-test), i.e. the
	 * per-comparison p before any adjustment. ciLow/ciHigh are the simultaneous
	 * (1 - alpha) intervals for mean_i - mean_j.
	 */
	export function tukeyKramerPostHoc(groups, msWithin, dfWithin, alpha = 0.05) {
		if (!Number.isFinite(msWithin) || !Number.isFinite(dfWithin) || dfWithin <= 0) return [];
		const k = groups.filter((g) => g.n > 0).length;
		if (k < 2) return [];
		const qCrit = studentizedRangeQuantile(1 - alpha, k, dfWithin);
		const pairs = [];
		for (let i = 0; i < groups.length; i++) {
			for (let j = i + 1; j < groups.length; j++) {
				const a = groups[i];
				const b = groups[j];
				if (a.n === 0 || b.n === 0) continue;
				const diff = a.mean - b.mean;
				const se = Math.sqrt((msWithin / 2) * (1 / a.n + 1 / b.n));
				// se = 0 (no within-group spread): q is 0 for equal means and infinite
				// otherwise, whose limiting p is 0. A non-finite mean gives NaN.
				const q = !Number.isFinite(diff)
					? NaN
					: se === 0
						? diff === 0
							? 0
							: Number.POSITIVE_INFINITY
						: Math.abs(diff) / se;
				// Range of two means = sqrt(2) |t|, so this is exactly the F(1, df) tail of t^2.
				const pValue = Number.isNaN(q)
					? NaN
					: Number.isFinite(q)
						? pUpperFromF((q * q) / 2, 1, dfWithin)
						: 0;
				const pAdjusted = Number.isNaN(q) ? NaN : studentizedRangeSf(q, k, dfWithin);
				const half = qCrit * se;
				pairs.push({
					groupA: a.name,
					groupB: b.name,
					diff,
					statistic: q,
					pValue,
					pAdjusted,
					ciLow: diff - half,
					ciHigh: diff + half,
					significant: pAdjusted < alpha
				});
			}
		}
		return pairs;
	}

	export function mannWhitneyTwoGroups(groupA, groupB) {
		const n1 = groupA.n;
		const n2 = groupB.n;
		if (n1 < 1 || n2 < 1)
			return { valid: false, reason: 'Mann-Whitney needs data in both groups.' };

		const tagged = [
			...groupA.values.map((v) => ({ v, g: 'A' })),
			...groupB.values.map((v) => ({ v, g: 'B' }))
		];
		const { ranks, tieCounts } = rankWithTies(tagged.map((x) => x.v));
		let rankSumA = 0;
		for (let i = 0; i < tagged.length; i++) {
			if (tagged[i].g === 'A') rankSumA += ranks[i];
		}
		const u1 = rankSumA - (n1 * (n1 + 1)) / 2;
		const u2 = n1 * n2 - u1;
		const u = Math.min(u1, u2);

		const n = n1 + n2;
		let tieTerm = 0;
		for (const t of tieCounts) tieTerm += t ** 3 - t;
		const sigmaSq = (n1 * n2 * (n + 1 - tieTerm / (n * (n - 1)))) / 12;
		const sigma = Math.sqrt(Math.max(0, sigmaSq));
		const meanU = (n1 * n2) / 2;
		const cc = u > meanU ? 0.5 : -0.5;
		const z = sigma > 0 ? (u - meanU - cc) / sigma : 0;
		// STAT-28: the exact null distribution for small samples without ties (Mann and Whitney
		// 1947), switched as R's wilcox.test does by default: exact when both samples have fewer
		// than 50 values and there are no ties, else the tie-corrected normal approximation with
		// continuity correction (the pairwise post-hoc comparisons go through here too). z (and
		// r = |z| / sqrt(n)) stay the normal approximation's in both cases, as the effect size is
		// defined on it.
		const pMethod = mannWhitneyUsesExact(n1, n2, tieCounts.length > 0) ? 'exact' : 'asymptotic';
		// The chi-square tail is at most 1 already; the exact sum is capped inside.
		const pValue = pMethod === 'exact' ? mannWhitneyExactP(u, n1, n2) : pUpperFromChiSq(z * z, 1);
		const rEffect = Math.abs(z) / Math.sqrt(n);

		return {
			valid: true,
			u,
			z,
			pValue,
			pMethod,
			rEffect,
			n1,
			n2
		};
	}

	export function kruskalWallis(groups) {
		const usable = groups.filter((g) => g.n > 0);
		if (usable.length < 2) {
			return { valid: false, reason: 'Kruskal-Wallis needs at least 2 non-empty groups.' };
		}

		// Each value is tagged with its group's INDEX, never its name: two groups can share a
		// name (every Cosinor acrophase output is "Acrophase"), and keying by name pooled their
		// rank sums (H = 63 for [0,1,2] vs [3,4,5], where scipy gives 3.857).
		const tagged = [];
		usable.forEach((g, gi) => {
			for (const v of g.values) tagged.push({ v, group: gi });
		});
		const n = tagged.length;
		if (n <= usable.length) {
			return {
				valid: false,
				reason: 'Kruskal-Wallis needs at least one group with more than one value.'
			};
		}

		const { ranks, tieCounts } = rankWithTies(tagged.map((x) => x.v));
		const rankSums = new Array(usable.length).fill(0);
		for (let i = 0; i < tagged.length; i++) rankSums[tagged[i].group] += ranks[i];

		let h = 0;
		usable.forEach((g, gi) => {
			h += (rankSums[gi] * rankSums[gi]) / g.n;
		});
		h = (12 / (n * (n + 1))) * h - 3 * (n + 1);

		let tieCorrection = 1;
		if (n > 1) {
			let tieTerm = 0;
			for (const t of tieCounts) tieTerm += t ** 3 - t;
			tieCorrection = 1 - tieTerm / (n ** 3 - n);
		}
		if (tieCorrection <= 0) tieCorrection = 1;
		const hCorrected = h / tieCorrection;
		const df = usable.length - 1;
		const pValue = pUpperFromChiSq(hCorrected, df);
		// Tomczak and Tomczak (2014) epsilon-squared, E2_R = H / ((n^2 - 1) / (n + 1)) = H / (n - 1),
		// as rcompanion::epsilonSquared. The old (H - df) / (n - 1) matched no published estimator.
		const epsilonSquared = hCorrected / (n - 1);

		return {
			valid: true,
			h: hCorrected,
			df,
			pValue,
			epsilonSquared,
			nTotal: n
		};
	}

	export function pairwiseMannWhitney(groups, alpha = 0.05) {
		const pairs = [];
		for (let i = 0; i < groups.length; i++) {
			for (let j = i + 1; j < groups.length; j++) {
				const a = groups[i];
				const b = groups[j];
				const m = mannWhitneyTwoGroups(a, b);
				if (!m.valid) continue;
				pairs.push({
					groupA: a.name,
					groupB: b.name,
					statistic: m.u,
					pValue: m.pValue,
					pMethod: m.pMethod,
					effect: m.rEffect
				});
			}
		}
		return holmAdjust(pairs).map((p) => ({ ...p, significant: p.pAdjusted < alpha }));
	}

	function resolveMethod(requested, groupsCount) {
		if (requested === 'ttest') return groupsCount === 2 ? 'ttest' : null;
		if (requested === 'anova') return groupsCount >= 2 ? 'anova' : null;
		if (requested === 'mannwhitney') return groupsCount === 2 ? 'mannwhitney' : null;
		if (requested === 'kruskal') return groupsCount >= 2 ? 'kruskal' : null;
		if (requested === 'permutation') return groupsCount >= 2 ? 'permutation' : null;
		return groupsCount === 2 ? 'ttest' : groupsCount > 2 ? 'anova' : null;
	}

	function runSelectedComparison(groups, chosen, alpha, postHocEnabled, perm = {}) {
		if (!chosen) {
			return {
				valid: false,
				groups,
				warnings: [],
				reason: 'Need at least 2 groups with data for comparison.'
			};
		}

		const warnings = getComparisonWarnings(groups, chosen, alpha);

		if (chosen === 'permutation') {
			const pRes = permutationComparison(groups, perm, alpha, postHocEnabled);
			return {
				valid: pRes.valid,
				test: PERMUTATION_TEST,
				groupCount: groups.length,
				nTotal: groups.reduce((acc, g) => acc + g.n, 0),
				groups,
				warnings,
				...pRes
			};
		}

		if (chosen === 'ttest') {
			const tRes = welchTTest(groups[0], groups[1], alpha);
			return {
				valid: tRes.valid,
				test: 'Welch t-test',
				groupCount: groups.length,
				nTotal: groups[0].n + groups[1].n,
				groups,
				warnings,
				...tRes
			};
		}

		if (chosen === 'anova') {
			const aRes = oneWayAnova(groups);
			const postHoc =
				postHocEnabled && aRes.valid && groups.length > 2
					? tukeyKramerPostHoc(groups, aRes.msWithin, aRes.dfWithin, alpha)
					: [];
			return {
				valid: aRes.valid,
				test: 'One-way ANOVA',
				groupCount: groups.length,
				nTotal: groups.reduce((acc, g) => acc + g.n, 0),
				groups,
				warnings,
				postHoc,
				postHocLabel: 'Tukey-Kramer post-hoc (q statistic; adjusted p from the studentized range)',
				...aRes
			};
		}

		if (chosen === 'mannwhitney') {
			const mRes = mannWhitneyTwoGroups(groups[0], groups[1]);
			return {
				valid: mRes.valid,
				test: 'Mann-Whitney U',
				groupCount: groups.length,
				nTotal: groups[0].n + groups[1].n,
				groups,
				warnings,
				...mRes
			};
		}

		const kRes = kruskalWallis(groups);
		const postHoc =
			postHocEnabled && kRes.valid && groups.length > 2 ? pairwiseMannWhitney(groups, alpha) : [];
		return {
			valid: kRes.valid,
			test: 'Kruskal-Wallis',
			groupCount: groups.length,
			nTotal: groups.reduce((acc, g) => acc + g.n, 0),
			groups,
			warnings,
			postHoc,
			postHocLabel: 'Pairwise Mann-Whitney (Holm adjusted p-values)',
			...kRes
		};
	}

	/** The chosen test's statistic, whichever field it used (t / F / U / H / V). */
	function statisticOf(comp) {
		return comp?.t ?? comp?.f ?? comp?.u ?? comp?.h ?? comp?.v ?? comp?.permStatistic ?? NaN;
	}

	/**
	 * Scalar-metric ports: one value per y input, in yIN order (a single value
	 * in the no-group multi-Y fallback mode, where all selected Y columns form
	 * one comparison). Values match the stats shown in the editor panel.
	 */
	/**
	 * The effect size that belongs with the test that actually ran. Each test has
	 * its own conventional measure and they are not interchangeable, so this is a
	 * lookup rather than one shared number.
	 */
	function effectSizeOf(comp) {
		if (!comp) return NaN;
		if (Number.isFinite(comp.cohenD)) return comp.cohenD; // Welch t
		if (Number.isFinite(comp.etaSquared)) return comp.etaSquared; // one-way ANOVA
		if (Number.isFinite(comp.rEffect)) return comp.rEffect; // Mann-Whitney
		if (Number.isFinite(comp.epsilonSquared)) return comp.epsilonSquared; // Kruskal-Wallis
		if (Number.isFinite(comp.dz)) return comp.dz; // paired t
		if (Number.isFinite(comp.rankBiserial)) return comp.rankBiserial; // Wilcoxon signed-rank
		return NaN;
	}

	export const PAIRED_T_TEST = 'Paired t-test';
	export const WILCOXON_SIGNED_RANK = 'Wilcoxon signed-rank';

	/**
	 * What the reported effect size IS, by the test that ran: each test has its own measure,
	 * and an unnamed "Effect size" cannot go into a methods sentence.
	 */
	export function effectSizeNameOf(comp) {
		switch (comp?.test) {
			case 'Welch t-test':
				return "Cohen's d (pooled SD)";
			case 'One-way ANOVA':
				return 'eta squared (η²)';
			case 'Mann-Whitney U':
				return 'r = |z| / √N';
			case 'Kruskal-Wallis':
				return 'epsilon squared (ε²)';
			case PAIRED_T_TEST:
				return "Cohen's d_z (mean difference / SD of the differences)";
			case WILCOXON_SIGNED_RANK:
				return 'matched-pairs rank-biserial r';
			case PERMUTATION_TEST:
				return comp.groupCount === 2 ? "Cohen's d (pooled SD)" : 'eta squared (η²)';
			default:
				return '';
		}
	}

	/** The symbol of the reported statistic, by the test that ran. */
	export function statisticNameOf(comp) {
		switch (comp?.test) {
			case 'Welch t-test':
			case PAIRED_T_TEST:
				return 't';
			case 'One-way ANOVA':
				return 'F';
			case 'Mann-Whitney U':
				return 'U';
			case 'Kruskal-Wallis':
				return 'H';
			case WILCOXON_SIGNED_RANK:
				return 'V';
			case PERMUTATION_TEST:
				return comp.groupCount === 2 ? 'difference in means' : 'F';
			default:
				return '';
		}
	}

	/** "exact p" or the approximation actually used, for the two rank tests. */
	function pMethodText(comp) {
		return comp?.pMethod === 'exact'
			? 'exact p'
			: 'normal approximation with continuity correction';
	}

	/**
	 * One line saying exactly what was computed, for a methods sentence: the test, that it is
	 * two-sided, and, for the rank tests, whether the p is exact or the normal approximation
	 * and how zeros and ties were handled.
	 */
	export function methodLineOf(comp) {
		switch (comp?.test) {
			case 'Welch t-test':
				return 'Welch t-test (unequal variances), two-sided';
			case 'One-way ANOVA':
				return 'One-way ANOVA (equal variances assumed)';
			case 'Mann-Whitney U':
				// States the rule as well as the outcome (R wilcox.test's default switch).
				return comp.pMethod === 'exact'
					? 'Mann-Whitney U, two-sided, exact p (both groups have fewer than 50 values and there are no ties); U is the smaller of U1 and U2'
					: 'Mann-Whitney U, two-sided, normal approximation with continuity correction, corrected for ties (the exact p needs both groups under 50 values and no ties); U is the smaller of U1 and U2';
			case 'Kruskal-Wallis':
				return 'Kruskal-Wallis, chi-squared approximation, corrected for ties';
			case PAIRED_T_TEST:
				return 'Paired t-test, two-sided, on the row differences';
			case WILCOXON_SIGNED_RANK: {
				const zeros =
					comp.nZeros > 0
						? `${comp.nZeros} zero ${comp.nZeros === 1 ? 'difference' : 'differences'} dropped`
						: 'no zero differences';
				const ties = comp.hasTies ? 'tied |differences| given their average rank' : 'no ties';
				return `Wilcoxon signed-rank, two-sided, ${pMethodText(comp)}; ${zeros}, ${ties}`;
			}
			case PERMUTATION_TEST: {
				const stat =
					comp.groupCount === 2
						? 'difference in means (first group minus second), two-sided'
						: 'one-way ANOVA F';
				const how = comp.pExact
					? `exact over all ${comp.nLabellings} labellings`
					: `${countText(comp.nPermutations)} random labellings of ${countText(comp.nLabellings)} (seed ${comp.permSeed}), p = (b + 1) / (m + 1)`;
				return `Permutation test of the group labels, ${stat}, ${how}`;
			}
			default:
				return '';
		}
	}

	/**
	 * The hint shown when two y columns with the same number of rows are compared as
	 * independent groups with no group column: before/after columns of the same subjects are
	 * the commonest two-column layout, and an independent test on them is the wrong test.
	 */
	export const PAIRED_HINT =
		'These two columns have the same number of rows. If each row is the same subject measured twice, choose Paired.';

	/**
	 * The paired design: exactly two y columns of matched rows, tested on their differences
	 * (first - second) with the method the user chose. Returns the comparison (under the same
	 * `multiY` key as the no-group comparison, so the metric ports carry one value).
	 */
	function runPairedComparison(yINs, pairedMethod, alpha, groupWired, nameOf) {
		const cols = yINs
			.filter((id) => id != null && id !== -1)
			.map((id) => getColumnById(id))
			.filter(Boolean);
		if (cols.length !== 2) {
			return {
				valid: false,
				design: 'paired',
				columnName: 'Paired columns',
				groups: [],
				warnings: [],
				reason: `The paired design needs exactly 2 value columns, one row per subject (found ${cols.length}).`
			};
		}
		const [a, b] = cols.map((c) => c.getData() ?? []);
		const [nameA, nameB] = uniqueGroupNames(cols.map((c) => nameOf(c)));
		const res = pairedMethod === 'wilcoxon' ? wilcoxonSignedRank(a, b) : pairedTTest(a, b, alpha);
		const warnings = [];
		if (a.length !== b.length) {
			warnings.push(
				`The two columns have different numbers of rows (${a.length} and ${b.length}). Pairs are matched by row, so check that row 1 of each is the same subject.`
			);
		}
		if (groupWired) {
			warnings.push('The paired design does not use the group column.');
		}
		// The two columns as they enter the test (complete pairs only), for the summary.
		const { x: xs, y: ys } = pairedDifferences(a, b);
		const groups = [
			{ name: nameA, values: xs, n: xs.length, mean: mean(xs), sd: sampleStd(xs) },
			{ name: nameB, values: ys, n: ys.length, mean: mean(ys), sd: sampleStd(ys) }
		];
		return {
			...res,
			design: 'paired',
			test: pairedMethod === 'wilcoxon' ? WILCOXON_SIGNED_RANK : PAIRED_T_TEST,
			columnName: `${nameA} - ${nameB}`,
			groupCount: 2,
			nTotal: res.nPairs,
			groups,
			warnings
		};
	}

	function writeGroupComparisonMetrics(argsIN, result) {
		const outStat = argsIN.out?.statistic;
		const outP = argsIN.out?.pvalue;
		const outE = argsIN.out?.effectSize;
		const wired = (id) => id != null && id !== -1;
		if (!wired(outStat) && !wired(outP) && !wired(outE)) return;

		const statArr = [];
		const pArr = [];
		const eArr = [];
		if (result.comparisons.multiY) {
			statArr.push(statisticOf(result.comparisons.multiY));
			pArr.push(result.comparisons.multiY?.pValue ?? NaN);
			eArr.push(effectSizeOf(result.comparisons.multiY));
		} else {
			for (const yId of normalizeYInputs(argsIN.yIN)) {
				const comp = result.comparisons[yId];
				statArr.push(statisticOf(comp));
				pArr.push(comp?.pValue ?? NaN);
				eArr.push(effectSizeOf(comp));
			}
		}

		const processHash = crypto.randomUUID();
		writeOutputColumn(outStat, statArr, { processHash });
		writeOutputColumn(outP, pArr, { processHash });
		writeOutputColumn(outE, eArr, { processHash });
	}

	export function groupcomparison(argsIN) {
		const xIN = argsIN.xIN;
		const yINs = normalizeYInputs(argsIN.yIN);

		const result = {
			comparisons: {},
			warnings: []
		};
		let anyValid = false;
		// One namer for every series label below, built on first use (see shownName).
		let namer = null;
		const nameOf = (col) => shownName(col, (namer ??= columnNamer()));

		const groupCol = xIN != null && xIN !== -1 ? getColumnById(xIN) : null;
		const mode = argsIN.method ?? 'auto';
		const alpha = Number.isFinite(argsIN.alpha) ? argsIN.alpha : 0.05;
		const postHocEnabled = argsIN.postHocEnabled !== false;
		const perm = { nPermutations: argsIN.nPermutations, seed: argsIN.permSeed };

		// Paired design: two y columns of matched rows, with or without a group column wired.
		if (argsIN.design === 'paired') {
			const comp = runPairedComparison(
				yINs,
				argsIN.pairedMethod === 'wilcoxon' ? 'wilcoxon' : 'pairedt',
				alpha,
				!!groupCol,
				nameOf
			);
			result.warnings.push(...(comp.warnings ?? []));
			result.comparisons.multiY = comp;
			writeGroupComparisonMetrics(argsIN, result);
			return [result, !!comp.valid];
		}

		// Boxplot-like fallback: with multiple Y columns, allow no group column and
		// treat each Y column as one group distribution.
		if ((xIN == null || xIN === -1 || !groupCol) && yINs.length > 1) {
			const groups = buildGroupsFromYColumns(yINs);
			const chosen = resolveMethod(mode, groups.length);
			const comp = runSelectedComparison(groups, chosen, alpha, postHocEnabled, perm);
			result.warnings.push(...(comp.warnings ?? []).map((w) => `Selected Y columns: ${w}`));
			result.comparisons.multiY = {
				columnName: 'Selected Y columns',
				...comp
			};
			// Two columns with the same number of rows may be the same subjects measured
			// twice. A hint, not a warning: the independent test is right for separate groups.
			const wired = yINs
				.filter((id) => id != null && id !== -1)
				.map((id) => getColumnById(id))
				.filter(Boolean);
			if (wired.length === 2) {
				const [la, lb] = wired.map((c) => (c.getData() ?? []).length);
				if (la === lb && la > 1) result.hint = PAIRED_HINT;
			}
			writeGroupComparisonMetrics(argsIN, result);
			return [result, !!comp.valid];
		}

		if (xIN == null || xIN === -1 || !groupCol || yINs.length === 0) {
			return [result, false];
		}

		const groupData = groupCol.getData();

		for (const yId of yINs) {
			if (yId == null || yId === -1) continue;
			const yCol = getColumnById(yId);
			if (!yCol) continue;
			const yData = yCol.getData();
			const groups = buildGroups(groupData, yData).filter((g) => g.n > 0);
			const chosen = resolveMethod(mode, groups.length);
			if (!chosen) {
				result.comparisons[yId] = {
					valid: false,
					columnName: nameOf(yCol),
					groups,
					warnings: [],
					reason:
						mode === 'ttest' || mode === 'mannwhitney'
							? 'Selected test requires exactly 2 groups with data.'
							: 'Need at least 2 groups with data for comparison.'
				};
				continue;
			}

			const comp = runSelectedComparison(groups, chosen, alpha, postHocEnabled, perm);
			result.comparisons[yId] = { columnName: nameOf(yCol), ...comp };
			result.warnings.push(...(comp.warnings ?? []).map((w) => `${nameOf(yCol)}: ${w}`));
			if (comp.valid) anyValid = true;
		}

		writeGroupComparisonMetrics(argsIN, result);
		return [result, anyValid];
	}
</script>

<script>
	// @ts-nocheck
	import ColumnSelector from '$lib/components/inputs/ColumnSelector.svelte';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import NumberWithUnits from '$lib/components/inputs/NumberWithUnits.svelte';
	import StoreValueButton from '$lib/components/inputs/StoreValueButton.svelte';
	import { storedValueNames } from '$lib/core/storedValueNames.js';
	import { provideStoredValueOwner } from '$lib/core/storedValueClaims.js';
	import { getColumnById as getColumnByIdLocal } from '$lib/core/Column.svelte';
	import { syncMetricOutColumns } from '$lib/tableProcesses/metricOutputs.js';
	import { onMount, untrack } from 'svelte';
	import {
		showNodeResultTable,
		saveStaticDataAsCSV
	} from '$lib/components/plotbits/helpers/save.svelte.js';
	import { useNodeResultTables } from '$lib/core/nodeResultTables.svelte.js';
	import { formatNumber, pEquals } from '$lib/utils/formatNumber.js';

	let { p = $bindable(), hideInputs = false } = $props();
	// Every stored-value button here is one entry per node, however many copies of this
	// node are mounted (canvas + control panel): see storedValueClaims.js.
	provideStoredValueOwner('tp', () => p?.id);

	migrateLegacyYIN(p.args);
	// A node saved before the permutation test had no settings for it; the compute reads a
	// missing one as the default, so write the defaults for the panel to show them.
	if (p.args.nPermutations == null) p.args.nPermutations = DEFAULT_LABEL_PERMUTATIONS;
	if (p.args.permSeed == null) p.args.permSeed = DEFAULT_LABEL_PERMUTATION_SEED;
	if (typeof p.args.out !== 'object' || p.args.out === null) {
		p.args.out = {};
	}
	if (typeof p.args.postHocEnabled !== 'boolean') {
		p.args.postHocEnabled = true;
	}

	let comparisonData = $state({ comparisons: {}, warnings: [] });
	let mounted = $state(false);
	// Backed by the session-lifetime compute memo, so a view switch (which destroys
	// and rebuilds this component) does not recompute unchanged inputs.
	const memo = nodeMemo(p, 'tableprocess');

	let groupCol = $derived.by(() => (p.args.xIN >= 0 ? getColumnByIdLocal(p.args.xIN) : null));
	let yCols = $derived.by(() =>
		(p.args.yIN ?? []).map((id) => getColumnByIdLocal(id)).filter(Boolean)
	);
	let yExcludeIds = $derived.by(() => {
		if (hideInputs) return [];
		return [p.args.xIN].filter((id) => id >= 0);
	});
	let getHash = $derived.by(() => {
		let out = '';
		out += groupCol?.getDataHash ?? '';
		for (const col of yCols) out += col?.getDataHash ?? '';
		out += p.args.method ?? 'auto';
		out += `|${p.args.design ?? 'independent'}|${p.args.pairedMethod ?? 'pairedt'}|`;
		out += p.args.alpha ?? 0.05;
		out += p.args.postHocEnabled ? '1' : '0';
		out += `|${p.args.nPermutations ?? ''}|${p.args.permSeed ?? ''}`;
		return out;
	});
	let hasAnyPostHoc = $derived.by(() =>
		Object.values(comparisonData?.comparisons ?? {}).some((r) => (r?.postHoc?.length ?? 0) > 0)
	);
	let statsPreviewStart = $state(1);
	let summaryPreviewStart = $state(1);
	let postHocPreviewStart = $state(1);

	function doComparison() {
		[comparisonData, p.args.valid] = groupcomparison(p.args);
		// Publish warnings onto the TP object so the node (collapsed or expanded)
		// can surface them without the control panel being open. See the node
		// warning badge in TableProcessNode/CompactNode.
		p.warnings = comparisonData?.warnings ?? [];
		// Record the result so a remount (a view switch rebuilds this component)
		// can restore it instead of running the analysis again.
		memo.hash = getHash;
		memo.payload = comparisonData;
	}

	$effect(() => {
		const h = getHash;
		if (!mounted) return;
		if (h !== memo.hash) {
			untrack(() => doComparison());
		}
	});
	function restore(cached) {
		comparisonData = cached;
		p.warnings = cached?.warnings ?? [];
	}
	// Every mounted instance follows the shared result: with the node expanded on
	// the canvas AND selected in the control panel there are two, and only the
	// first to run the effect above computes (see computeMemo.js).
	$effect(() => memo.follow(getHash, restore));

	onMount(() => {
		if (!p.args.out) p.args.out = {};
		// Backfill metric out-columns for sessions saved before they existed.
		syncMetricOutColumns(p, ['statistic', 'pvalue'], (k) => k === 'statistic' || k === 'pvalue');
		// Nothing changed since this node last ran? Put the previous result back
		// rather than recomputing: comparisonData lives only in this component, so it
		// was lost when the view switch destroyed the last instance.
		restoreOrCompute(memo, getHash, restore, doComparison);
		mounted = true;
	});

	function getPreviewRows(rows, start = 1, count = 6) {
		return rows.slice(Math.max(0, start - 1), Math.max(0, start - 1) + count);
	}

	// The stats readout's labels, in sentence case (the keys stay the CSV headers): it used to
	// title-case the keys ("Group Count", "Ci Low").
	const STAT_READOUT_LABELS = {
		column: 'Column',
		test: 'Test',
		method: 'Method',
		group_count: 'Group count',
		n_total: 'N total',
		n1: 'n1',
		n2: 'n2',
		n_pairs: 'Complete pairs',
		pairs_dropped: 'Rows dropped (missing value)',
		statistic: 'Statistic',
		df1: 'df1',
		df2: 'df2',
		p_value: 'p-value',
		effect_size: 'Effect size',
		difference: 'Mean difference',
		ci_level: 'CI level',
		ci_low: 'CI low',
		ci_high: 'CI high',
		warnings: 'Warnings'
	};
	// Shown inside another line's label (the statistic's symbol, the effect size's name), so
	// they get no line of their own in the readout. They stay columns of the table and CSV.
	const STAT_READOUT_HIDDEN = new Set(['statistic_name', 'effect_size_name']);

	/**
	 * A stats row's label in the readout. The statistic and the effect size are NAMED ("Statistic
	 * (t)", "Effect size, Cohen's d (pooled SD)"), and a single df is "df", not "df1".
	 */
	function statRowLabel(header, headers, row) {
		const at = (key) => row[headers.indexOf(key)];
		if (header === 'statistic' && at('statistic_name'))
			return `Statistic (${at('statistic_name')})`;
		if (header === 'effect_size' && at('effect_size_name'))
			return `Effect size, ${at('effect_size_name')}`;
		if (header === 'df1') return at('df2') == null ? 'df' : 'df1 (between groups)';
		if (header === 'df2') return 'df2 (within groups)';
		return formatValueLabel(header);
	}

	function formatValueLabel(label) {
		const key = String(label ?? '');
		if (Object.hasOwn(STAT_READOUT_LABELS, key)) return STAT_READOUT_LABELS[key];
		const text = key.replaceAll('_', ' ');
		return text.charAt(0).toUpperCase() + text.slice(1);
	}

	// `header` names the value's column: a p-value column (`p_value`, `p_adjusted`, `jb_p`)
	// uses the app's p rule and never shows as 0.
	function formatValueDisplay(value, header) {
		if (typeof value === 'boolean') return value ? 'Yes' : 'No';
		if (isPValueLabel(header) && Number.isFinite(value)) return formatP(value);
		// Counts and degrees of freedom are whole numbers: "4", not "4.000".
		if (Number.isInteger(value)) return String(value);
		if (Number.isFinite(value)) return Number(value).toPrecision(4);
		if (value == null || value === '') return '-';
		return String(value);
	}

	/** The level of the intervals, 1 - alpha, as a fraction (0.95) and as text ("95%"). */
	function ciLevel() {
		const alpha = Number.isFinite(p.args.alpha) ? p.args.alpha : 0.05;
		return 1 - alpha;
	}
	let ciLevelText = $derived(`${Number((ciLevel() * 100).toPrecision(4))}%`);

	const STATS_HEADERS = [
		'column',
		'test',
		'method',
		'group_count',
		'n_total',
		'n1',
		'n2',
		'n_pairs',
		'pairs_dropped',
		'statistic_name',
		'statistic',
		'df1',
		'df2',
		'p_value',
		'effect_size_name',
		'effect_size',
		'difference',
		'ci_level',
		'ci_low',
		'ci_high',
		'warnings'
	];

	/**
	 * One row per comparison. Group sizes go in n1 / n2 (a rank test has no degrees of freedom,
	 * so they are never written under df1 / df2), and the statistic and the effect size carry
	 * their names.
	 */
	function getStatsData() {
		const headers = STATS_HEADERS;
		const rows = [];
		for (const result of Object.values(comparisonData?.comparisons ?? {})) {
			if (!result?.valid) continue;
			const twoGroups = result.groupCount === 2 && result.design !== 'paired';
			const paired = result.design === 'paired';
			const hasInterval = Number.isFinite(result.ciLow) && Number.isFinite(result.ciHigh);
			const byHeader = {
				column: result.columnName,
				test: result.test,
				method: methodLineOf(result),
				group_count: result.groupCount,
				n_total: paired ? null : result.nTotal,
				n1: twoGroups ? result.groups?.[0]?.n : null,
				n2: twoGroups ? result.groups?.[1]?.n : null,
				n_pairs: paired ? result.nPairs : null,
				pairs_dropped: paired ? result.nDropped : null,
				statistic_name: statisticNameOf(result),
				statistic: statisticOf(result),
				df1: result.dfBetween ?? result.df ?? null,
				df2: result.dfWithin ?? null,
				p_value: result.pValue,
				effect_size_name: effectSizeNameOf(result),
				effect_size: effectSizeOf(result),
				difference: result.difference ?? null,
				ci_level: hasInterval ? ciLevel() : null,
				ci_low: hasInterval ? result.ciLow : null,
				ci_high: hasInterval ? result.ciHigh : null,
				warnings: (result.warnings ?? []).join(' | ')
			};
			rows.push(headers.map((h) => byHeader[h] ?? null));
		}
		return { headers, rows };
	}

	const POSTHOC_HEADERS = [
		'column',
		'family',
		'group_a',
		'group_b',
		'difference',
		'statistic_name',
		'statistic',
		'p_unadjusted',
		'p_adjusted',
		'adjustment',
		'p_method',
		'significant',
		'ci_level',
		'ci_low',
		'ci_high'
	];

	/**
	 * One row per post-hoc pair. Tukey-Kramer: the difference of means (A - B), q, the
	 * unadjusted p (that pair's pooled-variance t-test), the studentized-range p and the
	 * simultaneous interval of the difference. Pairwise Mann-Whitney: U, its p and the Holm p.
	 */
	function getPostHocData() {
		const headers = POSTHOC_HEADERS;
		const rows = [];
		for (const result of Object.values(comparisonData?.comparisons ?? {})) {
			const tukey = result?.test === 'One-way ANOVA';
			const perm = result?.test === PERMUTATION_TEST;
			for (const pair of result?.postHoc ?? []) {
				const hasInterval = Number.isFinite(pair.ciLow) && Number.isFinite(pair.ciHigh);
				const byHeader = {
					column: result.columnName,
					family: result.postHocLabel,
					group_a: pair.groupA,
					group_b: pair.groupB,
					difference: pair.diff ?? null,
					statistic_name: tukey ? 'q' : perm ? 'difference in means' : 'U',
					statistic: pair.statistic,
					p_unadjusted: pair.pValue,
					p_adjusted: pair.pAdjusted,
					adjustment: tukey ? 'Tukey-Kramer (studentized range)' : 'Holm',
					p_method: tukey ? null : pMethodLabel(pair.pMethod),
					significant: pair.significant,
					// Tukey-Kramer only: simultaneous (1 - alpha) interval for mean A - mean B.
					ci_level: hasInterval ? ciLevel() : null,
					ci_low: hasInterval ? pair.ciLow : null,
					ci_high: hasInterval ? pair.ciHigh : null
				};
				rows.push(headers.map((h) => byHeader[h] ?? null));
			}
		}
		return { headers, rows };
	}

	/** "n = 37 complete pairs (3 rows left out for a missing value)". */
	function pairsText(res) {
		const pairs = `n = ${res.nPairs} complete ${res.nPairs === 1 ? 'pair' : 'pairs'}`;
		if (!(res.nDropped > 0)) return pairs;
		return `${pairs} (${res.nDropped} ${res.nDropped === 1 ? 'row' : 'rows'} left out for a missing value)`;
	}

	/** A rank test's p method in words. */
	function pMethodLabel(pMethod) {
		if (pMethod === 'permutation-exact') return 'exact permutation';
		if (pMethod === 'permutation-random') return 'random permutations';
		return pMethod === 'exact' ? 'exact' : 'normal approximation with continuity correction';
	}

	/**
	 * Everything the node reports, as one CSV: the test rows, then the post-hoc pairs and the
	 * group summary, each under its own title and header line. "Download CSV" used to hold
	 * the omnibus row only, so the pairwise results never reached a report.
	 */
	function getDownloadData() {
		const stats = getStatsData();
		const rows = [...stats.rows];
		const section = (title, data) => {
			if (!data.rows.length) return;
			rows.push([], [title], data.headers, ...data.rows);
		};
		section('Post-hoc comparisons', getPostHocData());
		section('Group summary', getGroupSummaryData());
		return { headers: stats.headers, rows };
	}

	function getGroupSummaryData() {
		const headers = ['column', 'group', 'n', 'mean', 'sd', 'min', 'max', 'median', 'jb_p'];
		const rows = [];
		for (const result of Object.values(comparisonData?.comparisons ?? {})) {
			for (const g of result?.groups ?? []) {
				const vals = g.values ?? [];
				// Loop rather than Math.min(...vals): a spread of a large group overflows the
				// stack. Like Math.min/max, any NaN (or an empty group) gives NaN.
				let gMin = vals.length ? Infinity : NaN;
				let gMax = vals.length ? -Infinity : NaN;
				for (const v of vals) {
					const x = Number(v);
					if (Number.isNaN(x)) {
						gMin = gMax = NaN;
						break;
					}
					if (x < gMin) gMin = x;
					if (x > gMax) gMax = x;
				}
				const gMed = median(vals);
				// JB requires n >= 8; use null when not evaluable so formatter renders '-'
				const jb = jarqueBeraNormality(vals);
				const jbP = jb.evaluable ? jb.pValue : null;
				rows.push([result.columnName, g.name, g.n, g.mean, g.sd, gMin, gMax, gMed, jbP]);
			}
		}
		return { headers, rows };
	}

	let statsTableData = $derived.by(() => getStatsData());
	let groupSummaryTableData = $derived.by(() => getGroupSummaryData());
	let postHocTableData = $derived.by(() => getPostHocData());

	function hasComparisons() {
		return Object.keys(comparisonData?.comparisons ?? {}).length > 0;
	}

	// Publish this node's result tables live, for the Tables that "View stats" (and "View
	// permutations") open; see core/nodeResultTables.
	useNodeResultTables(() => `tableprocess_${p.id}`, {
		// No tables until a comparison has run, so a reloaded Table keeps its snapshot meanwhile.
		stats: {
			title: 'Group comparison stats',
			get: () => (hasComparisons() ? getStatsData() : null)
		},
		summary: {
			title: 'Group summary',
			get: () => (hasComparisons() ? getGroupSummaryData() : null)
		},
		posthoc: { title: 'Group post-hoc', get: () => (hasComparisons() ? getPostHocData() : null) }
	});
</script>

<div style="display: block;">
	<div class="section-row">
		<div class="tableProcess-label">
			<span>Group comparison</span>
		</div>
	</div>

	{#if !hideInputs}
		<div class="control-input-vertical">
			{#if p.args.design !== 'paired'}
				<ControlInput label="Group column (optional with 2+ Y columns)" associate={false}>
					<ColumnSelector bind:value={p.args.xIN} />
				</ControlInput>
			{/if}

			<ControlInput
				label={p.args.design === 'paired' ? 'Two matched columns (y)' : 'Values (y)'}
				associate={false}
			>
				<ColumnSelector bind:value={p.args.yIN} multiple={true} excludeColIds={yExcludeIds} />
			</ControlInput>
		</div>
	{/if}

	<!-- Method gets a row to itself: its option names are long, and beside two
	     other fields in a node's editor panel the select was ~60px wide. -->
	<div class="control-input-horizontal">
		<ControlInput label="Design">
			<select bind:value={p.args.design} onchange={doComparison}>
				<option value="independent">Independent groups</option>
				<option value="paired">Paired (matched rows)</option>
			</select>
		</ControlInput>
	</div>
	<div class="control-input-horizontal">
		{#if p.args.design === 'paired'}
			<ControlInput label="Method">
				<select bind:value={p.args.pairedMethod} onchange={doComparison}>
					<option value="pairedt">Paired t-test</option>
					<option value="wilcoxon">Wilcoxon signed-rank</option>
				</select>
			</ControlInput>
		{:else}
			<ControlInput label="Method">
				<select bind:value={p.args.method} onchange={doComparison}>
					<option value="auto">Auto (2 groups: Welch t-test, 3+ groups: ANOVA)</option>
					<option value="ttest">Welch t-test (exactly 2 groups)</option>
					<option value="anova">One-way ANOVA (+ Tukey-Kramer post-hoc)</option>
					<option value="mannwhitney">Mann-Whitney U (exactly 2 groups)</option>
					<option value="kruskal">Kruskal-Wallis (+ pairwise Mann-Whitney)</option>
					<option value="permutation">Permutation of subject labels (+ pairwise)</option>
				</select>
			</ControlInput>
		{/if}
	</div>
	{#if p.args.design !== 'paired' && p.args.method === 'permutation'}
		<div class="control-input-horizontal">
			<ControlInput label="Permutations">
				<NumberWithUnits min="99" step="1000" bind:value={p.args.nPermutations} />
			</ControlInput>
			<ControlInput label="Seed">
				<NumberWithUnits step="1" bind:value={p.args.permSeed} />
			</ControlInput>
		</div>
		<p class="design-hint">
			Each subject keeps its value; only the group labels are reassigned. Every assignment is tried
			when there are no more than this many, otherwise this many are drawn at random.
		</p>
	{/if}
	{#if p.args.design === 'paired'}
		<p class="design-hint">
			Row 1 of each column is the same subject. The test is on the differences, first column minus
			second; a row with a missing value in either column is left out.
		</p>
	{/if}
	<div class="control-input-horizontal">
		<ControlInput label="Alpha">
			<NumberWithUnits min="0.001" max="1" step="0.001" bind:value={p.args.alpha} />
		</ControlInput>
		{#if p.args.design !== 'paired'}
			<label
				class="control-input-checkbox posthoc-toggle"
				title="Run pairwise post-hoc tests when there are 3+ groups"
			>
				<input type="checkbox" bind:checked={p.args.postHocEnabled} />
				<span class="ci-label">Post-hoc</span>
			</label>
		{/if}
	</div>

	{#if p.args.valid}
		{#if comparisonData.hint}
			<p class="design-hint" data-testid="paired-hint">{comparisonData.hint}</p>
		{/if}
		{#if comparisonData.warnings.length > 0}
			<div class="data-warning" style="margin-top: var(--space-4);">
				{#each comparisonData.warnings as warning, i (i)}
					<p>⚠ {warning}</p>
				{/each}
			</div>
		{/if}

		<details class="tp-output-panel" open>
			<summary class="tp-output-summary">Stats table</summary>
			{#if statsTableData.rows.length > 0}
				{#each getPreviewRows(statsTableData.rows, statsPreviewStart) as row, i (i)}
					<div class="control-input-horizontal">
						<div class="control-input">
							{#each statsTableData.headers as header, idx (idx)}
								{#if row[idx] != null && row[idx] !== '' && !STAT_READOUT_HIDDEN.has(header)}
									<p>
										<strong>{statRowLabel(header, statsTableData.headers, row)}:</strong>
										{header === 'ci_level'
											? `${Number((row[idx] * 100).toPrecision(4))}%`
											: formatValueDisplay(row[idx], header)}
									</p>
								{/if}
							{/each}
						</div>
					</div>
				{/each}
			{/if}
			<div class="tp-stat-actions">
				<button
					class="tp-stat-btn"
					onclick={() =>
						showNodeResultTable({
							sourceNodeId: `tableprocess_${p.id}`,
							resultKey: 'stats',
							title: 'Group comparison stats',
							get: getStatsData
						})}
				>
					Open full table
				</button>
				<button
					class="tp-stat-btn"
					title="The test results, the post-hoc comparisons and the group summary in one file"
					onclick={() => {
						const { headers, rows } = getDownloadData();
						saveStaticDataAsCSV('group_comparison_stats', headers, rows);
					}}
				>
					Download CSV
				</button>
			</div>
		</details>

		<details class="tp-output-panel">
			<summary class="tp-output-summary">Group summary</summary>
			{#if groupSummaryTableData.rows.length > 0}
				{#each getPreviewRows(groupSummaryTableData.rows, summaryPreviewStart) as row, i (i)}
					<div class="control-input-horizontal">
						<div class="control-input">
							<p><strong>Column:</strong> {formatValueDisplay(row[0])}</p>
							<p><strong>Group:</strong> {formatValueDisplay(row[1])}</p>
							<p><strong>n:</strong> {formatValueDisplay(row[2])}</p>
							<p><strong>Mean:</strong> {formatValueDisplay(row[3])}</p>
							<p><strong>SD:</strong> {formatValueDisplay(row[4])}</p>
							<p><strong>Min:</strong> {formatValueDisplay(row[5])}</p>
							<p><strong>Max:</strong> {formatValueDisplay(row[6])}</p>
							<p><strong>Median:</strong> {formatValueDisplay(row[7])}</p>
							<p><strong>JB p:</strong> {formatValueDisplay(row[8], 'jb_p')}</p>
						</div>
					</div>
				{/each}
			{/if}
			<div class="tp-stat-actions">
				<button
					class="tp-stat-btn"
					onclick={() =>
						showNodeResultTable({
							sourceNodeId: `tableprocess_${p.id}`,
							resultKey: 'summary',
							title: 'Group summary',
							get: getGroupSummaryData
						})}
				>
					Open full table
				</button>
			</div>
		</details>

		{#if hasAnyPostHoc}
			<details class="tp-output-panel">
				<summary class="tp-output-summary">Post-hoc comparisons</summary>
				{#if postHocTableData.rows.length > 0}
					{#each getPreviewRows(postHocTableData.rows, postHocPreviewStart) as row, i (i)}
						{@const cell = (key) => row[postHocTableData.headers.indexOf(key)]}
						<div class="control-input-horizontal">
							<div class="control-input">
								<p>
									<strong>{formatValueDisplay(cell('column'))}:</strong>
									{formatValueDisplay(cell('group_a'))} vs {formatValueDisplay(cell('group_b'))}
								</p>
								<p><strong>Family:</strong> {formatValueDisplay(cell('family'))}</p>
								{#if cell('difference') != null}
									<p>
										<strong>Difference of means (A - B):</strong>
										{formatValueDisplay(cell('difference'))}
									</p>
								{/if}
								<p>
									<strong>Statistic ({cell('statistic_name')}):</strong>
									{formatValueDisplay(cell('statistic'))}
								</p>
								<p>
									<strong>p (unadjusted):</strong>
									{formatValueDisplay(cell('p_unadjusted'), 'p_unadjusted')}
								</p>
								<p>
									<strong>p ({cell('adjustment')} adjusted):</strong>
									{formatValueDisplay(cell('p_adjusted'), 'p_adjusted')}
								</p>
								{#if cell('p_method')}
									<p><strong>p method:</strong> {cell('p_method')}</p>
								{/if}
								<p><strong>Significant:</strong> {formatValueDisplay(cell('significant'))}</p>
								{#if cell('ci_low') != null}
									<p>
										<strong>{ciLevelText} simultaneous CI of the difference:</strong>
										[{formatValueDisplay(cell('ci_low'))}, {formatValueDisplay(cell('ci_high'))}]
									</p>
								{/if}
							</div>
						</div>
					{/each}
				{/if}
				<div class="tp-stat-actions">
					<button
						class="tp-stat-btn"
						onclick={() =>
							showNodeResultTable({
								sourceNodeId: `tableprocess_${p.id}`,
								resultKey: 'posthoc',
								title: 'Group post-hoc',
								get: getPostHocData
							})}
					>
						Open full table
					</button>
					<button
						class="tp-stat-btn"
						onclick={() => {
							const { headers, rows } = getPostHocData();
							saveStaticDataAsCSV('group_comparison_posthoc', headers, rows);
						}}
					>
						Download CSV
					</button>
				</div>
			</details>
		{/if}

		{#each Object.entries(comparisonData.comparisons) as [yId, res] (yId)}
			<div
				class="result-card"
				style="margin-top: var(--space-4); border: 1px solid var(--stroke2); padding: var(--space-4); border-radius: 0.375rem;"
			>
				<p><strong>{res.columnName || 'Column ' + yId}</strong></p>
				{#if res.valid}
					<!-- What was computed, in words a methods sentence can use. -->
					<p class="method-line" data-testid="method-line">{methodLineOf(res)}</p>
				{/if}
				{#if !res.valid}
					<p>{res.reason || 'Not enough valid grouped data.'}</p>
				{:else if res.test === 'Welch t-test'}
					<!-- Numbers sit in .num spans (app.css) so they never break inside ("e-", a
					     minus sign); each stored value's button sits beside its value. -->
					<p>
						{res.test}: t(<span class="num">{res.df.toFixed(2)}</span>) =
						<span class="num">{res.t.toFixed(4)}</span><StoreValueButton
							label="t-stat"
							getter={() => res.t}
							{...storedValueNames('groupcmp_ttest_t', yId)}
							source="GroupComparison"
						/>, p <span class="num">{pEquals(res.pValue)}</span><StoreValueButton
							label="p-value"
							getter={() => res.pValue}
							{...storedValueNames('groupcmp_ttest_p', yId)}
							source="GroupComparison"
						/>
					</p>
					<p>
						Mean difference ({res.groups[0].name} - {res.groups[1].name}) =
						<span class="num">{res.difference.toFixed(4)}</span>
						({ciLevelText} CI <span class="num">{res.ciLow.toFixed(4)}</span> to
						<span class="num">{res.ciHigh.toFixed(4)}</span>)
					</p>
					<p>
						{effectSizeNameOf(res)} =
						<span class="num">{Number.isFinite(res.cohenD) ? res.cohenD.toFixed(4) : 'NaN'}</span>
					</p>
				{:else if res.test === PAIRED_T_TEST}
					<p>
						{res.test}: t(<span class="num">{res.df}</span>) =
						<span class="num">{Number.isFinite(res.t) ? res.t.toFixed(4) : String(res.t)}</span
						><StoreValueButton
							label="t-stat"
							getter={() => res.t}
							{...storedValueNames('groupcmp_paired_t', yId)}
							source="GroupComparison"
						/>, p <span class="num">{pEquals(res.pValue, { sig: 4 })}</span><StoreValueButton
							label="p-value"
							getter={() => res.pValue}
							{...storedValueNames('groupcmp_paired_p', yId)}
							source="GroupComparison"
						/>
					</p>
					<p>
						Mean difference ({res.groups[0].name} - {res.groups[1].name}) =
						<span class="num">{res.difference.toFixed(4)}</span>
						({ciLevelText} CI <span class="num">{res.ciLow.toFixed(4)}</span> to
						<span class="num">{res.ciHigh.toFixed(4)}</span>)
					</p>
					<p>
						{effectSizeNameOf(res)} =
						<span class="num">{Number.isFinite(res.dz) ? res.dz.toFixed(4) : 'NaN'}</span>
					</p>
					<p>{pairsText(res)}</p>
				{:else if res.test === WILCOXON_SIGNED_RANK}
					<p>
						{res.test}: V = <span class="num">{formatNumber(res.v)}</span><StoreValueButton
							label="V"
							getter={() => res.v}
							{...storedValueNames('groupcmp_wilcoxon_v', yId)}
							source="GroupComparison"
						/>, z = <span class="num">{res.z.toFixed(3)}</span>, p
						<span class="num">{pEquals(res.pValue, { sig: 4 })}</span><StoreValueButton
							label="p-value"
							getter={() => res.pValue}
							{...storedValueNames('groupcmp_wilcoxon_p', yId)}
							source="GroupComparison"
						/>
						({res.pMethod === 'exact' ? 'exact' : 'normal approximation'})
					</p>
					<p>
						V is the sum of the ranks of the positive differences ({res.groups[0].name} - {res
							.groups[1].name}); median difference =
						<span class="num">{formatNumber(res.medianDifference)}</span>
					</p>
					<p>
						{effectSizeNameOf(res)} =
						<span class="num">{res.rankBiserial.toFixed(4)}</span>
					</p>
					<p>{pairsText(res)}</p>
				{:else if res.test === 'One-way ANOVA'}
					<p>
						{res.test}: F({res.dfBetween}, {res.dfWithin}) =
						<span class="num">{res.f.toFixed(4)}</span>, p
						<span class="num">{pEquals(res.pValue)}</span>
					</p>
					<p>
						Effect size, {effectSizeNameOf(res)} =
						<span class="num"
							>{Number.isFinite(res.etaSquared) ? res.etaSquared.toFixed(4) : 'NaN'}</span
						>
					</p>
				{:else if res.test === PERMUTATION_TEST}
					<p>
						{#if res.groupCount === 2}
							Difference in means ({res.groups[0].name} - {res.groups[1].name}) =
							<span class="num">{formatNumber(res.permStatistic)}</span>,
						{:else}
							F = <span class="num">{formatNumber(res.permStatistic)}</span>,
						{/if}
						permutation p <span class="num">{pEquals(res.pValue)}</span>
					</p>
					<p class="design-hint">
						{res.pExact
							? `Exact: all ${countText(res.nLabellings)} ways of assigning the labels were tried.`
							: `${countText(res.nPermutations)} of ${res.nLabellings < 1e15 ? 'the ' : ''}${countText(res.nLabellings)} ways of assigning the labels, drawn at random (seed ${res.permSeed}); the smallest p this can report is ${formatNumber(res.minP)}.`}
					</p>
					<p>
						Effect size, {effectSizeNameOf(res)} =
						<span class="num"
							>{formatNumber(res.groupCount === 2 ? res.cohenD : res.etaSquared)}</span
						>
					</p>
				{:else if res.test === 'Mann-Whitney U'}
					<p>
						{res.test}: U = <span class="num">{res.u.toFixed(3)}</span>, z =
						<span class="num">{res.z.toFixed(3)}</span>, p
						<span class="num">{pEquals(res.pValue)}</span>
						({res.pMethod === 'exact' ? 'exact' : 'normal approximation'})
					</p>
					<p>
						Effect size, {effectSizeNameOf(res)} =
						<span class="num">{Number.isFinite(res.rEffect) ? res.rEffect.toFixed(4) : 'NaN'}</span>
					</p>
				{:else}
					<p>
						{res.test}: H({res.df}) = <span class="num">{res.h.toFixed(4)}</span>, p
						<span class="num">{pEquals(res.pValue)}</span>
					</p>
					<p>
						Effect size, {effectSizeNameOf(res)} =
						<span class="num"
							>{Number.isFinite(res.epsilonSquared) ? res.epsilonSquared.toFixed(4) : 'NaN'}</span
						>
					</p>
				{/if}

				{#if (res.warnings?.length ?? 0) > 0}
					<div class="data-warning" style="margin-top: 0.35rem;">
						{#each res.warnings as warning, i (i)}
							<p>⚠ {warning}</p>
						{/each}
					</div>
				{/if}

				{#if (res.postHoc?.length ?? 0) > 0}
					<p style="margin-top: 0.35rem;"><strong>{res.postHocLabel}</strong></p>
					{@const tukey = res.test === 'One-way ANOVA'}
					{@const permPairs = res.test === PERMUTATION_TEST}
					{#each res.postHoc as pair, pi (pi)}
						{@const n = (v, d) => (Number.isFinite(v) ? v.toFixed(d) : 'NaN')}
						{@const pr = (v) => pEquals(v, { missing: 'NaN' })}
						<p>
							<strong>{pair.groupA}</strong> vs <strong>{pair.groupB}</strong>:
							{#if tukey}difference ({pair.groupA} - {pair.groupB}) =
								<span class="num">{n(pair.diff, 4)}</span>{Number.isFinite(pair.ciLow)
									? ` (${ciLevelText} simultaneous CI ${pair.ciLow.toFixed(4)} to ${pair.ciHigh.toFixed(4)})`
									: ''},
							{/if}
							{tukey ? 'q' : permPairs ? `difference (${pair.groupA} - ${pair.groupB})` : 'U'} =
							<span class="num">{n(pair.statistic, 4)}</span>, unadjusted p
							<span class="num">{pr(pair.pValue)}</span>{tukey
								? ''
								: ` (${pMethodLabel(pair.pMethod)})`},
							{tukey ? 'Tukey-adjusted' : 'Holm-adjusted'} p
							<span class="num">{pr(pair.pAdjusted)}</span>, significant = {pair.significant
								? 'Yes'
								: 'No'}
						</p>
					{/each}
				{/if}

				{#if (res.groups?.length ?? 0) > 0}
					{#each res.groups as g, gi (gi)}
						<p>
							<strong>{g.name}</strong>: n = <span class="num">{g.n}</span>, mean =
							<span class="num">{Number.isFinite(g.mean) ? g.mean.toFixed(4) : 'NaN'}</span>, sd =
							<span class="num">{Number.isFinite(g.sd) ? g.sd.toFixed(4) : 'NaN'}</span>
						</p>
					{/each}
				{/if}
			</div>
		{/each}
	{:else if p.args.design === 'paired'}
		<p>
			{comparisonData?.comparisons?.multiY?.reason ??
				'Select two numeric Y columns, one row per subject.'}
		</p>
	{:else}
		<p>Select a grouping column and one or more numeric Y columns.</p>
	{/if}
</div>

<style>
	.tp-output-panel {
		margin-top: 0.6rem;
		padding: 0.45rem 0.55rem;
		border: 1px solid var(--stroke2, var(--color-lightness-85));
		border-radius: 0.375rem;
		background: var(--color-lightness-99);
		font-size: var(--font-xs);
		line-height: 1.25;
	}

	.tp-output-panel[open] {
		max-height: 14rem;
		overflow-y: auto;
		scrollbar-gutter: stable;
	}
	/* In a canvas node's editor panel, which already scrolls (and fades its cut
	   edge), a second scroll box inside it cut its own last line in half. Let the
	   output flow and scroll with the panel instead. */
	:global(.process-editor-panel) .tp-output-panel[open] {
		max-height: none;
		overflow-y: visible;
		scrollbar-gutter: auto;
	}

	.tp-output-summary {
		cursor: pointer;
		font-weight: 600;
		position: sticky;
		top: 0;
		z-index: 1;
		background: var(--color-lightness-99);
		padding: 0.1rem 0;
	}

	.result-card {
		font-size: var(--font-xs);
		line-height: 1.2;
	}

	.design-hint {
		margin: var(--space-2) 0 var(--space-3);
		font-size: var(--font-xs);
		color: var(--color-text-muted);
	}

	.method-line {
		color: var(--color-text-muted);
	}

	.result-card p {
		margin: 0.14rem 0;
	}

	.tp-stat-actions {
		display: flex;
		gap: 0.4rem;
		margin-top: 0.3rem;
		flex-wrap: wrap;
	}

	.tp-stat-btn {
		font-size: var(--font-xs);
		padding: var(--space-2) var(--space-4);
		border: 1px solid var(--color-lightness-75);
		border-radius: var(--radius-xs);
		background: none;
		cursor: pointer;
		color: var(--color-lightness-35);
	}

	.tp-stat-btn:hover {
		background: var(--color-lightness-95);
		border-color: var(--color-lightness-55);
	}

	.tp-stat-btn:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	.data-warning {
		margin-top: 0.4rem;
		padding: 0.45rem 0.6rem;
		border-radius: 0.375rem;
		background: color-mix(in srgb, #f5c76a 18%, white);
		border: 1px solid color-mix(in srgb, #d89c1b 35%, white);
	}

	.data-warning p {
		margin: 0.15rem 0;
		font-size: 0.92em;
	}
	/* Sits on the Alpha input's line (not centred on label + input) so the two
	   controls read as one row. */
	.posthoc-toggle {
		align-self: flex-end;
		min-height: var(--control-input-height);
	}
</style>
