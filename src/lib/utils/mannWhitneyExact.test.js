import { describe, it, expect } from 'vitest';
import { mannWhitneyExactP, mannWhitneyUsesExact } from './mannWhitneyExact.js';
import { fastestRun } from '../../test/timing.js';

// The exact distribution itself (independent of the switching rule), far outside the sizes
// the rule admits too. Reference: scipy 1.18 exact two-sided p, min(1, 2 * _MWU(n1, n2).sf(max(U1, U2))), the value
// scipy.stats.mannwhitneyu(method='exact') returns.
const SCIPY = [
	[0, 5, 6, 0.004329004329004329],
	[5, 3, 20, 0.018068887634105024],
	[100, 8, 600, 1.0452269079413148e-10],
	[1000, 8, 600, 0.0032008013572665845],
	[2400, 8, 600, 1.0],
	[12, 4, 6, 1.0],
	[0, 1, 1, 1.0],
	[0, 8, 10000, 8.035029984327765e-28],
	[7, 2, 9, 0.7272727272727273]
];

describe('mannWhitneyExactP', () => {
	it.each(SCIPY)('U = %d, n1 = %d, n2 = %d matches scipy', (u, n1, n2, p) => {
		expect(mannWhitneyExactP(u, n1, n2)).toBeCloseTo(p, 14);
		expect(mannWhitneyExactP(u, n1, n2) / p).toBeCloseTo(1, 10);
		// Either U gives the same p, and the sample order does not matter.
		expect(mannWhitneyExactP(n1 * n2 - u, n2, n1)).toBeCloseTo(p, 14);
	});

	it('sums to 1 over the whole distribution (n1 = 4, n2 = 5 by enumeration)', () => {
		// P(U <= k) from the function, against a brute-force count over all C(9, 4) = 126 splits.
		const counts = new Array(21).fill(0);
		for (let mask = 0; mask < 1 << 9; mask++) {
			let bits = 0;
			for (let b = 0; b < 9; b++) if (mask & (1 << b)) bits++;
			if (bits !== 4) continue;
			let rankSum = 0;
			for (let b = 0; b < 9; b++) if (mask & (1 << b)) rankSum += b + 1;
			counts[rankSum - 10]++;
		}
		let cum = 0;
		for (let k = 0; k <= 10; k++) {
			cum += counts[k];
			expect(mannWhitneyExactP(k, 4, 5)).toBeCloseTo(Math.min(1, (2 * cum) / 126), 14);
		}
	});

	it('is NaN for a U outside [0, n1 n2] or a half-integer (ties)', () => {
		expect(mannWhitneyExactP(-1, 3, 3)).toBeNaN();
		expect(mannWhitneyExactP(10, 3, 3)).toBeNaN();
		expect(mannWhitneyExactP(2.5, 3, 3)).toBeNaN();
		expect(mannWhitneyExactP(1, 0, 3)).toBeNaN();
	});
});

// R 4.x, options(digits = 17): min(1, 2 * pwilcox(u, n1, n2)), the exact two-sided p
// wilcox.test(x, y) reports for U = u (R's W is U1 of the first sample; pwilcox is symmetric
// in the sample sizes). Every value was produced by running the call shown.
const R_PWILCOX = [
	// 2 * pwilcox(178, 19, 20): the 2026-11-30 review's 19 v 20 data (R: W = 202, p = 0.7494)
	[178, 19, 20, 0.74936702357508078],
	[202, 19, 20, 0.74936702357508078], // either U gives the same p
	// 2 * pwilcox(0, 49, 49) = 2 / choose(98, 49): complete separation at the largest sizes
	[0, 49, 49, 7.8500291929634016e-29],
	[574, 49, 49, 4.6942366950547943e-6], // 2 * pwilcox(574, 49, 49)
	[1000, 49, 49, 0.15593632404685734], // 2 * pwilcox(1000, 49, 49)
	[1200, 49, 49, 1], // min(1, 2 * pwilcox(1200, 49, 49))
	[0, 49, 1, 0.04], // 2 * pwilcox(0, 49, 1)
	[60, 8, 49, 0.00099160531428771413], // 2 * pwilcox(60, 8, 49)
	[400, 30, 45, 0.0026288021422476329], // 2 * pwilcox(400, 30, 45)
	// The ANOVA example's pairwise tails (30 v 30): wilcox.test(g$A, g$D), wilcox.test(g$A, g$C)
	[119, 30, 30, 1.7138933983276715e-7],
	[146, 30, 30, 2.2394677768740553e-6]
];

describe('mannWhitneyExactP against R pwilcox, up to 49 v 49', () => {
	it.each(R_PWILCOX)('U = %d, n1 = %d, n2 = %d matches R', (u, n1, n2, p) => {
		// R's own counts are doubles too, so agreement is to rounding (1e-13 relative), not bits.
		expect(mannWhitneyExactP(u, n1, n2) / p).toBeCloseTo(1, 12);
		expect(mannWhitneyExactP(n1 * n2 - u, n2, n1) / p).toBeCloseTo(1, 12);
	});
});

// The counts are doubles and exceed 2^53 for the larger samples (C(98, 49) is about 2.5e28),
// so the p is checked against exact integer arithmetic over the WHOLE distribution: the
// additions-only recurrence p(u; a, b) = p(u; a - 1, b) + p(u - a; a, b - 1) (partitions of u
// into at most a parts, each at most b) in BigInt.
function exactCdfBigInt(m, n, K) {
	const row0 = () => {
		const r = new Array(K + 1).fill(0n);
		r[0] = 1n;
		return r;
	};
	let prev = Array.from({ length: n + 1 }, row0);
	for (let a = 1; a <= m; a++) {
		const cur = [row0()];
		for (let b = 1; b <= n; b++) {
			const r = new Array(K + 1);
			for (let u = 0; u <= K; u++) r[u] = prev[b][u] + (u >= a ? cur[b - 1][u - a] : 0n);
			cur.push(r);
		}
		prev = cur;
	}
	let total = 1n;
	for (let i = 1n; i <= BigInt(m); i++) total = (total * (BigInt(n) + i)) / i;
	const SCALE = 10n ** 70n;
	const out = [];
	let cum = 0n;
	for (let u = 0; u <= K; u++) {
		cum += prev[n][u];
		out.push(Math.min(1, Number((2n * cum * SCALE) / total) / 1e70));
	}
	return out;
}

describe('mannWhitneyExactP precision against exact integer arithmetic', () => {
	it.each([
		[49, 49],
		[49, 48],
		[30, 49],
		[19, 20],
		[10, 49]
	])('%d v %d: every U to 1e-14 relative', (n1, n2) => {
		const m = Math.min(n1, n2);
		const n = Math.max(n1, n2);
		const K = Math.floor((n1 * n2) / 2);
		const exact = exactCdfBigInt(m, n, K);
		let worst = 0;
		for (let u = 0; u <= K; u++) {
			worst = Math.max(worst, Math.abs(mannWhitneyExactP(u, n1, n2) / exact[u] - 1));
		}
		expect(worst).toBeLessThan(1e-14);
	});

	// About 60 000 additions; the bound is loose, and the fastest of three batches counts, so a
	// busy machine does not flake it.
	it('49 v 49 at the centre takes under 5 ms per call', () => {
		const { ms } = fastestRun(() => {
			for (let i = 0; i < 200; i++) mannWhitneyExactP(1200, 49, 49);
		});
		expect(ms / 200).toBeLessThan(5);
	});
});

describe('mannWhitneyUsesExact (R wilcox.test default)', () => {
	it('exact when both samples have fewer than 50 values and there are no ties', () => {
		expect(mannWhitneyUsesExact(49, 49, false)).toBe(true);
		expect(mannWhitneyUsesExact(9, 9, false)).toBe(true);
		expect(mannWhitneyUsesExact(19, 20, false)).toBe(true);
		expect(mannWhitneyUsesExact(1, 49, false)).toBe(true);
		expect(mannWhitneyUsesExact(50, 3, false)).toBe(false);
		expect(mannWhitneyUsesExact(8, 100, false)).toBe(false);
		expect(mannWhitneyUsesExact(49, 50, false)).toBe(false);
		expect(mannWhitneyUsesExact(5, 5, true)).toBe(false);
		expect(mannWhitneyUsesExact(0, 5, false)).toBe(false);
	});
});
