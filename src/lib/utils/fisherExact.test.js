import { describe, it, expect } from 'vitest';
import {
	fisherExact,
	fisherExactFromColumns,
	conditionalOddsRatio,
	oddsRatioCI
} from './fisherExact.js';

// Every p-value and odds ratio below was checked against
// scipy.stats.fisher_exact. A 180-comparison sweep (all three alternatives over
// fixed edge cases plus 50 random tables, n up to ~400) agreed to 2.4e-14; the
// cases pinned here are the informative ones from that sweep.

describe('fisherExact — agreement with scipy', () => {
	it("Fisher's tea-tasting table", () => {
		// The original worked example: 4 cups each way, 3 correct.
		const r = fisherExact(
			[
				[3, 1],
				[1, 3]
			],
			'greater'
		);
		expect(r.valid).toBe(true);
		expect(r.pvalue).toBeCloseTo(0.24285714285714285, 12);
	});

	it('two-sided on a small asymmetric table', () => {
		const r = fisherExact([
			[1, 9],
			[11, 3]
		]);
		expect(r.pvalue).toBeCloseTo(0.0027594561852521166, 12);
		expect(r.oddsRatio).toBeCloseTo(0.030303030303030304, 12);
	});

	it('one-sided tails on the same table', () => {
		expect(
			fisherExact(
				[
					[1, 9],
					[11, 3]
				],
				'less'
			).pvalue
		).toBeCloseTo(0.0013797280926100418, 12);
		expect(
			fisherExact(
				[
					[1, 9],
					[11, 3]
				],
				'greater'
			).pvalue
		).toBeCloseTo(0.9999663480953022, 12);
	});

	it('a balanced table is far from significant', () => {
		const r = fisherExact([
			[3, 3],
			[3, 3]
		]);
		expect(r.pvalue).toBeCloseTo(1, 12);
		expect(r.oddsRatio).toBeCloseTo(1, 12);
	});

	it('perfect separation', () => {
		const r = fisherExact([
			[10, 0],
			[0, 10]
		]);
		expect(r.pvalue).toBeCloseTo(1.0825088224469013e-5, 15);
		expect(r.oddsRatio).toBe(Infinity);
	});

	it('handles a moderately large table without overflowing', () => {
		// Factorial-ratio implementations blow up here; the log-space version does not.
		const r = fisherExact([
			[100, 50],
			[40, 110]
		]);
		expect(r.valid).toBe(true);
		expect(r.pvalue).toBeCloseTo(4.467383093506087e-12, 20);
		expect(r.oddsRatio).toBeCloseTo(5.5, 12);
	});

	it('agrees with scipy on a skewed-margin table where doubling the tail would not', () => {
		// The two-sided convention matters: doubling the smaller tail gives
		// ~0.0699 here, and on other tables can exceed 1.
		const r = fisherExact([
			[8, 2],
			[1, 5]
		]);
		expect(r.pvalue).toBeCloseTo(0.034965034965034975, 12);
	});
});

describe('fisherExact — structural properties', () => {
	it('the two one-sided tails cover the whole distribution', () => {
		// P(A<=a) + P(A>=a) = 1 + P(A=a), since the observed point is in both.
		const table = [
			[6, 12],
			[12, 6]
		];
		const less = fisherExact(table, 'less').pvalue;
		const greater = fisherExact(table, 'greater').pvalue;
		expect(less + greater).toBeGreaterThan(1);
		expect(less + greater).toBeLessThan(2);
	});

	it('is invariant to transposing the table', () => {
		const a = fisherExact([
			[3, 7],
			[8, 2]
		]).pvalue;
		const b = fisherExact([
			[3, 8],
			[7, 2]
		]).pvalue;
		expect(a).toBeCloseTo(b, 12);
	});

	it('swapping both rows and columns leaves the p-value unchanged', () => {
		const a = fisherExact([
			[3, 7],
			[8, 2]
		]).pvalue;
		const b = fisherExact([
			[2, 8],
			[7, 3]
		]).pvalue;
		expect(a).toBeCloseTo(b, 12);
	});

	it('every p-value lies in [0, 1]', () => {
		for (const t of [
			[
				[0, 5],
				[7, 2]
			],
			[
				[1, 1],
				[1, 1]
			],
			[
				[2, 7],
				[8, 2]
			],
			[
				[50, 1],
				[1, 50]
			]
		]) {
			for (const alt of ['two-sided', 'less', 'greater']) {
				const p = fisherExact(t, alt).pvalue;
				expect(p).toBeGreaterThanOrEqual(0);
				expect(p).toBeLessThanOrEqual(1);
			}
		}
	});

	it('scaling counts up makes the same association more significant', () => {
		const small = fisherExact([
			[4, 1],
			[1, 4]
		]).pvalue;
		const large = fisherExact([
			[40, 10],
			[10, 40]
		]).pvalue;
		expect(large).toBeLessThan(small);
	});
});

describe('fisherExact — degenerate margins', () => {
	it('returns p = 1 when a row margin is zero (only one table is possible)', () => {
		expect(
			fisherExact([
				[0, 0],
				[3, 5]
			]).pvalue
		).toBe(1);
	});

	it('returns p = 1 when a column margin is zero', () => {
		expect(
			fisherExact([
				[0, 4],
				[0, 6]
			]).pvalue
		).toBe(1);
	});

	it('an all-zero table is reported as empty rather than significant', () => {
		const r = fisherExact([
			[0, 0],
			[0, 0]
		]);
		expect(r.valid).toBe(false);
		expect(r.reason).toMatch(/empty/);
	});

	it('an undefined odds ratio is NaN, not Infinity', () => {
		// b*c = 0 AND a*d = 0 — genuinely 0/0.
		const r = fisherExact([
			[0, 0],
			[0, 5]
		]);
		expect(Number.isNaN(r.oddsRatio)).toBe(true);
	});
});

describe('fisherExact — guards', () => {
	it('rejects tables that are not 2x2', () => {
		expect(
			fisherExact([
				[1, 2, 3],
				[4, 5, 6]
			]).valid
		).toBe(false);
		expect(fisherExact([[1, 2]]).valid).toBe(false);
		expect(
			fisherExact([
				[1, 2],
				[3, 4],
				[5, 6]
			]).valid
		).toBe(false);
	});

	it('rejects non-array input without throwing', () => {
		expect(fisherExact(null).valid).toBe(false);
		expect(fisherExact(undefined).valid).toBe(false);
		expect(fisherExact([1, 2]).valid).toBe(false);
	});

	it('rejects negative counts', () => {
		const r = fisherExact([
			[-1, 2],
			[3, 4]
		]);
		expect(r.valid).toBe(false);
		expect(r.reason).toMatch(/non-negative/);
	});

	it('REFUSES non-integer counts rather than rounding them', () => {
		// Rounding would silently answer a different question; there is no exact
		// distribution for fractional counts.
		const r = fisherExact([
			[1.5, 2],
			[3, 4]
		]);
		expect(r.valid).toBe(false);
		expect(r.reason).toMatch(/whole numbers/);
	});

	it('rejects an unknown alternative', () => {
		const r = fisherExact(
			[
				[1, 2],
				[3, 4]
			],
			'both'
		);
		expect(r.valid).toBe(false);
		expect(r.reason).toMatch(/unknown alternative/);
	});
});

describe('fisherExactFromColumns', () => {
	const treated = ['A', 'A', 'A', 'A', 'B', 'B', 'B', 'B'];
	const outcome = ['yes', 'yes', 'yes', 'no', 'no', 'no', 'no', 'yes'];

	it('builds the table in first-seen label order and tests it', () => {
		const r = fisherExactFromColumns(treated, outcome);
		expect(r.valid).toBe(true);
		expect(r.rowLabels).toEqual(['A', 'B']);
		expect(r.colLabels).toEqual(['yes', 'no']);
		expect(r.table).toEqual([
			[3, 1],
			[1, 3]
		]);
		expect(r.n).toBe(8);
		expect(r.pvalue).toBeCloseTo(0.4857142857142857, 12);
	});

	it('drops pairs where either value is missing', () => {
		// A row recording only one of the two variables says nothing about their
		// association, so it must not inflate n.
		const r = fisherExactFromColumns([...treated, 'A', null, ''], [...outcome, null, 'yes', 'no']);
		expect(r.n).toBe(8);
		expect(r.table).toEqual([
			[3, 1],
			[1, 3]
		]);
	});

	it('refuses more than two categories, naming the counts', () => {
		const r = fisherExactFromColumns(['A', 'B', 'C'], ['x', 'y', 'x']);
		expect(r.valid).toBe(false);
		expect(r.reason).toMatch(/exactly 2 categories/);
		expect(r.reason).toMatch(/3 and 2/);
	});

	it('treats numeric categories consistently with string ones', () => {
		const a = fisherExactFromColumns([0, 0, 1, 1], [1, 1, 0, 1]);
		const b = fisherExactFromColumns(['0', '0', '1', '1'], ['1', '1', '0', '1']);
		expect(a.table).toEqual(b.table);
	});

	it('passes the alternative through', () => {
		const two = fisherExactFromColumns(treated, outcome, 'two-sided').pvalue;
		const greater = fisherExactFromColumns(treated, outcome, 'greater').pvalue;
		expect(greater).toBeCloseTo(0.24285714285714285, 12);
		expect(greater).toBeLessThan(two);
	});

	it('handles empty or non-array input', () => {
		expect(fisherExactFromColumns([], []).valid).toBe(false);
		expect(fisherExactFromColumns(null, null).valid).toBe(false);
	});

	it('tolerates columns of different lengths by using the shorter', () => {
		const r = fisherExactFromColumns(treated, outcome.slice(0, 6));
		expect(r.n).toBe(6);
	});
});

describe('conditionalOddsRatio and oddsRatioCI', () => {
	// Checked against scipy.stats.contingency.odds_ratio(kind='conditional') and
	// its confidence_interval(). R's fisher.test prints the same quantities;
	// small last-digit differences from R are its own root-finding tolerance.
	const T = [
		[7, 3],
		[2, 23]
	];

	it('matches scipy on the conditional MLE (R prints 22.93777)', () => {
		expect(conditionalOddsRatio(T)).toBeCloseTo(22.925349960050752, 6);
	});

	it('is NOT the sample odds ratio', () => {
		// The whole point of the distinction: ad/bc = 26.83 here.
		expect(conditionalOddsRatio(T)).toBeLessThan(26.8);
	});

	it('matches scipy on the confidence interval', () => {
		const [lo, hi] = oddsRatioCI(T);
		expect(lo).toBeCloseTo(2.831609489743858, 5);
		expect(hi).toBeCloseTo(330.2511114617492, 2);
	});

	it('brackets the estimate', () => {
		const [lo, hi] = oddsRatioCI(T);
		expect(lo).toBeLessThan(conditionalOddsRatio(T));
		expect(hi).toBeGreaterThan(conditionalOddsRatio(T));
	});

	it('a wider confidence level gives a wider interval', () => {
		const [lo95, hi95] = oddsRatioCI(T, 0.95);
		const [lo99, hi99] = oddsRatioCI(T, 0.99);
		expect(lo99).toBeLessThan(lo95);
		expect(hi99).toBeGreaterThan(hi95);
	});

	it('a null table gives an interval containing 1 and an estimate near 1', () => {
		const balanced = [
			[5, 5],
			[5, 5]
		];
		expect(conditionalOddsRatio(balanced)).toBeCloseTo(1, 6);
		const [lo, hi] = oddsRatioCI(balanced);
		expect(lo).toBeLessThan(1);
		expect(hi).toBeGreaterThan(1);
	});

	it('perfect separation gives an infinite estimate and an open interval', () => {
		const sep = [
			[10, 0],
			[0, 10]
		];
		expect(conditionalOddsRatio(sep)).toBe(Infinity);
		expect(oddsRatioCI(sep)[1]).toBe(Infinity);
		expect(oddsRatioCI(sep)[0]).toBeGreaterThan(1);
	});

	it('the reverse separation gives zero and a bounded upper limit', () => {
		const sep = [
			[0, 10],
			[10, 0]
		];
		expect(conditionalOddsRatio(sep)).toBe(0);
		expect(oddsRatioCI(sep)[0]).toBe(0);
		expect(oddsRatioCI(sep)[1]).toBeLessThan(1);
	});

	it('is symmetric under transposition, like the p-value', () => {
		const a = conditionalOddsRatio([
			[7, 3],
			[2, 23]
		]);
		const b = conditionalOddsRatio([
			[7, 2],
			[3, 23]
		]);
		expect(a).toBeCloseTo(b, 6);
	});

	it('returns NaN on degenerate margins rather than a number', () => {
		expect(
			Number.isNaN(
				conditionalOddsRatio([
					[0, 0],
					[3, 5]
				])
			)
		).toBe(true);
		expect(
			oddsRatioCI([
				[0, 0],
				[3, 5]
			]).every(Number.isNaN)
		).toBe(true);
	});

	it('is safe on malformed input', () => {
		expect(Number.isNaN(conditionalOddsRatio(null))).toBe(true);
		expect(oddsRatioCI('x').every(Number.isNaN)).toBe(true);
	});

	// STAT-26: a one-sided test gets a ONE-sided interval, as R fisher.test(alternative =
	// "less" | "greater") reports: [0, upper] or [lower, Inf], each bound at the full 1 - conf
	// tail. Values from scipy odds_ratio(kind='conditional').confidence_interval(0.95,
	// alternative=...); R prints 0 to 218.7958 and 3.640585 to Inf (its uniroot is looser).
	it('one-sided alternatives give the one-sided interval', () => {
		const [lLo, lHi] = oddsRatioCI(T, 0.95, 'less');
		expect(lLo).toBe(0);
		expect(lHi).toBeCloseTo(219.2105638468084, 2);
		const [gLo, gHi] = oddsRatioCI(T, 0.95, 'greater');
		expect(gLo).toBeCloseTo(3.640191660532765, 5);
		expect(gHi).toBe(Infinity);
		// The default stays two-sided.
		expect(oddsRatioCI(T)[0]).toBeCloseTo(2.831609489743858, 5);
	});

	it('fisherExact reports the interval that matches its alternative', () => {
		const X = [
			[1, 9],
			[11, 3]
		];
		const less = fisherExact(X, 'less').oddsRatioCI;
		expect(less[0]).toBe(0);
		expect(less[1]).toBeCloseTo(0.32600296913222926, 6);
		const greater = fisherExact(X, 'greater').oddsRatioCI;
		expect(greater[0]).toBeCloseTo(0.0012948958389639724, 8);
		expect(greater[1]).toBe(Infinity);
		const two = fisherExact(X).oddsRatioCI;
		expect(two[0]).toBeCloseTo(0.0006360029488741693, 8);
		expect(two[1]).toBeCloseTo(0.42586647569637337, 6);
	});
});

describe('the odds-ratio interval against R fisher.test (review 2026-11-30)', () => {
	// The review found the upper limit 0.3% to 1.2% above R's: 8/1/2/7 gives 1413 here and
	// 1396.0 in R; 7/3/2/23 gives 330.3 here and 329.31 in R. The cause is R's root finder, not
	// this one: fisher.test solves each limit with uniroot() at its DEFAULT tolerance
	// (.Machine$double.eps^0.25, about 1.2e-4), and solves the upper limit on 1/psi, where a
	// root near 1/1400 = 7e-4 is only good to a few percent. The same construction with a tight
	// tolerance gives this file's numbers:
	//
	//   # table 8 1 / 2 7: column sums 10 and 8, first row sum 9, so the support of a is 1..9
	//   pn <- function(q, ncp) { s <- 1:9; d <- dhyper(s, 10, 8, 9, log = TRUE) + log(ncp) * s
	//                            d <- exp(d - max(d)); sum((d / sum(d))[s <= q]) }
	//   exp(uniroot(function(l) pn(8, exp(l)) - 0.025, c(-50, 50), tol = 1e-14)$root)
	//   # 1413.294936   (fisher.test(matrix(c(8, 2, 1, 7), 2))$conf.int: 1.533351 1396.017102)
	//
	// and scipy.stats.contingency.odds_ratio(kind = 'conditional').confidence_interval(0.95)
	// agrees to 12 figures. So the exact values are kept, here and in the Python and R ports.
	const close = (got, want) => expect(Math.abs(got / want - 1)).toBeLessThan(1e-9);

	it('8/1 v 2/7: 1.533350591 to 1413.294936 (R prints 1.533351 to 1396.017)', () => {
		const table = [
			[8, 1],
			[2, 7]
		];
		const [lo, hi] = oddsRatioCI(table);
		close(lo, 1.5333505912819876);
		close(hi, 1413.294936214241);
		// R's limit differs from the exact one by 1.2%, far more than this solver's error.
		expect(Math.abs(1396.017102 / hi - 1)).toBeGreaterThan(0.01);
		// Conditional MLE: scipy 21.399799899567586 (R prints 21.39941, same cause).
		close(conditionalOddsRatio(table), 21.399799899567586);
	});

	it('7/3 v 2/23: 2.83160949 to 330.2511115 (R prints 2.831634 to 329.3148)', () => {
		const table = [
			[7, 3],
			[2, 23]
		];
		const [lo, hi] = oddsRatioCI(table);
		close(lo, 2.831609489743858);
		close(hi, 330.2511114617492);
	});

	it('each limit sits exactly at its 2.5% tail (the definition of the interval)', () => {
		// The upper limit is the psi with P(X <= a; psi) = 0.025. Checked from first principles
		// for 8/1 v 2/7 (row sums 9 and 9, first column sum 10): weights
		// C(9, k) C(9, 10 - k) psi^k over the support k = 1..9.
		const choose = (n, k) => {
			let c = 1;
			for (let i = 1; i <= k; i++) c = (c * (n - k + i)) / i;
			return c;
		};
		const lower = (psi, a) => {
			let num = 0;
			let den = 0;
			for (let k = 1; k <= 9; k++) {
				const w = choose(9, k) * choose(9, 10 - k) * psi ** k;
				den += w;
				if (k <= a) num += w;
			}
			return num / den;
		};
		const [, hi] = oddsRatioCI([
			[8, 1],
			[2, 7]
		]);
		expect(lower(hi, 8)).toBeCloseTo(0.025, 12);
		// At R's printed limit the tail is not 2.5%.
		expect(Math.abs(lower(1396.017102, 8) - 0.025)).toBeGreaterThan(1e-4);
	});
});
