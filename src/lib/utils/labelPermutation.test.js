import { describe, it, expect } from 'vitest';
import { labelPermutationTest, countLabellings } from './labelPermutation.js';

// The book's worked example (Analysis book Ch 6, sec:permutation, tab:ch06-perm-toy): three
// control periods and three treated, 20 relabellings, difference in means 0.53 h, two-sided
// p = 2/20 = 0.10 (checked there by figures/ch06_worked_examples.py).
const CONTROL = [23.4, 23.6, 23.7];
const TREATED = [23.9, 24.1, 24.3];

describe('countLabellings', () => {
	it('is the multinomial coefficient N! / (n1! n2! ...)', () => {
		expect(countLabellings([3, 3])).toBe(20);
		expect(countLabellings([2, 2, 2])).toBe(90);
		expect(countLabellings([10, 10])).toBe(184756);
		expect(countLabellings([1, 1])).toBe(2);
	});
});

describe('labelPermutationTest, two groups', () => {
	it("reproduces the book's worked example exactly (all 20 labellings)", () => {
		const r = labelPermutationTest([TREATED, CONTROL]);
		expect(r.valid).toBe(true);
		expect(r.exact).toBe(true);
		expect(r.nLabellings).toBe(20);
		expect(r.statisticName).toBe('difference in means');
		expect(r.statistic).toBeCloseTo(0.5333333, 6);
		expect(r.pValue).toBeCloseTo(2 / 20, 12);
		// The smallest p these group sizes can give, whatever the data (the book's point).
		expect(r.minP).toBeCloseTo(2 / 20, 12);
	});

	it('is two-sided: swapping the groups changes the sign, not p', () => {
		const a = labelPermutationTest([TREATED, CONTROL]);
		const b = labelPermutationTest([CONTROL, TREATED]);
		expect(b.statistic).toBeCloseTo(-a.statistic, 12);
		expect(b.pValue).toBe(a.pValue);
	});

	it('counts ties with the observed value as at least as extreme', () => {
		// Every labelling of identical values ties: p = 1.
		const r = labelPermutationTest([
			[5, 5, 5],
			[5, 5]
		]);
		expect(r.pValue).toBe(1);
	});

	it('samples labellings at random (seeded) when there are more than the permutations asked for', () => {
		const a = Array.from({ length: 12 }, (_, i) => 10 + i * 0.1);
		const b = Array.from({ length: 12 }, (_, i) => 10.6 + i * 0.1);
		const r = labelPermutationTest([a, b], { nPermutations: 999, seed: 7 });
		expect(r.exact).toBe(false);
		expect(r.nLabellings).toBe(2704156);
		expect(r.nPermutations).toBe(999);
		// (b + 1) / (m + 1): never 0, and a multiple of 1/1000.
		expect(r.pValue).toBeGreaterThan(0);
		expect(Math.round(r.pValue * 1000) / 1000).toBeCloseTo(r.pValue, 12);
		// Reproducible from its seed.
		expect(labelPermutationTest([a, b], { nPermutations: 999, seed: 7 }).pValue).toBe(r.pValue);
	});

	it('agrees with the exact p when sampling (Monte Carlo error only)', () => {
		const a = [1.2, 2.3, 2.9, 3.1, 4.4, 2.2, 3.3];
		const b = [2.8, 3.9, 4.2, 3.6, 5.1, 4.8, 3.0];
		const exact = labelPermutationTest([a, b], { nPermutations: 5000 });
		expect(exact.exact).toBe(true); // 3432 labellings
		const mc = labelPermutationTest([a, b], { nPermutations: 1999, seed: 3 });
		expect(mc.exact).toBe(false);
		// SE of a Monte Carlo p near 0.03 with 2000 draws is about 0.004.
		expect(Math.abs(mc.pValue - exact.pValue)).toBeLessThan(0.015);
	});

	it('holds its level on exchangeable data (seeded simulation)', () => {
		let s = 99;
		const rnd = () => {
			s = (s * 1103515245 + 12345) % 2147483648;
			return s / 2147483648;
		};
		let rej = 0;
		const R = 300;
		for (let k = 0; k < R; k++) {
			const a = Array.from({ length: 8 }, () => -Math.log(rnd() || 1e-12));
			const b = Array.from({ length: 6 }, () => -Math.log(rnd() || 1e-12));
			if (labelPermutationTest([a, b], { nPermutations: 999, seed: k + 1 }).pValue <= 0.05) rej++;
		}
		// Nominal 0.05; 3 SE over 300 records is about 0.04.
		expect(rej / R).toBeLessThan(0.09);
	});
});

describe('labelPermutationTest, three or more groups', () => {
	it('uses the one-way F, and enumerates every labelling when they fit', () => {
		const r = labelPermutationTest([
			[1, 2],
			[3, 4],
			[8, 9]
		]);
		expect(r.statisticName).toBe('F');
		expect(r.exact).toBe(true);
		expect(r.nLabellings).toBe(90);
		// The observed grouping and the 5 others that put the same pairs together (3! label
		// orders) are the most extreme: p = 6 / 90.
		expect(r.pValue).toBeCloseTo(6 / 90, 12);
		// F from the one-way ANOVA: SSB = 2*(1.5-4.5)^2 + 2*(3.5-4.5)^2 + 2*(8.5-4.5)^2 = 52,
		// SSW = 1.5, F = (52/2)/(1.5/3) = 52.
		expect(r.statistic).toBeCloseTo(52, 10);
		expect(r.minP).toBeCloseTo(6 / 90, 12);
	});

	it('the smallest attainable p has no mirror image for unequal sizes', () => {
		const r = labelPermutationTest([
			[10, 11],
			[1, 2, 3, 4]
		]);
		expect(r.nLabellings).toBe(15);
		expect(r.minP).toBeCloseTo(1 / 15, 12);
		expect(r.pValue).toBeCloseTo(1 / 15, 12);
	});
});

describe('labelPermutationTest, refusals', () => {
	it('needs two groups with a value each', () => {
		expect(labelPermutationTest([[1, 2, 3]]).valid).toBe(false);
		expect(labelPermutationTest([[1, 2], []]).valid).toBe(false);
		expect(labelPermutationTest([[1], [2]]).valid).toBe(true);
	});

	it('refuses a non-finite value rather than ranking it', () => {
		const r = labelPermutationTest([
			[1, Infinity],
			[2, 3]
		]);
		expect(r.valid).toBe(false);
		expect(r.reason).toMatch(/non-finite/);
	});
});
