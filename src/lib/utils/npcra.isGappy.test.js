// @ts-nocheck
/**
 * Interdaily stability with missing epochs (TODO C1). Van Someren et al. (1999, Chronobiol Int
 * 16(4):505-518, p.509) give IS = n·Σ_h(x̄_h − X̄)² / (p·Σ_i(x_i − X̄)²), which weights every
 * hour of the day by n/p epochs. On a complete record of whole days that is the between-hour
 * sum of squares over the total, so IS lies in 0..1. With missing epochs the hours hold
 * different numbers of epochs and the n/p weighting can put IS above 1 (the non-wear demo with
 * two off-wrist nights blanked read 1.016). computeNPCRA weights each hour by the epochs it
 * holds. The references below are written independently of npcra.js.
 */
import { describe, it, expect } from 'vitest';
import { computeNPCRA } from './npcra.js';

function rng(seed) {
	let s = seed >>> 0 || 1;
	return () => {
		s = (Math.imul(1664525, s) + 1013904223) >>> 0;
		return s / 4294967296;
	};
}

/** Hourly activity over `days` days: high by day, near zero at night, a little noise. */
function hourly(days, seed) {
	const r = rng(seed);
	const t = [];
	const y = [];
	for (let k = 0; k < days * 24; k++) {
		const h = k % 24;
		t.push(k);
		y.push((h >= 7 && h < 23 ? 300 : 10) + 40 * (r() - 0.5));
	}
	return { t, y };
}

/** Blank 22:00 to 06:00 of the given nights (night d runs into day d + 1). */
function blankNights(y, nights) {
	const out = y.slice();
	for (const d of nights) for (let k = d * 24 + 22; k < d * 24 + 30; k++) out[k] = null;
	return out;
}

/** Hourly means and the grand mean over the present epochs, by direct summation. */
function hourStats(y) {
	const present = y.map((v, k) => [k % 24, v]).filter(([, v]) => v !== null);
	const mean = present.reduce((s, [, v]) => s + v, 0) / present.length;
	const sum = new Array(24).fill(0);
	const cnt = new Array(24).fill(0);
	for (const [h, v] of present) {
		sum[h] += v;
		cnt[h]++;
	}
	const hm = sum.map((s, h) => s / cnt[h]);
	const total = present.reduce((s, [, v]) => s + (v - mean) ** 2, 0);
	const within = present.reduce((s, [h, v]) => s + (v - hm[h]) ** 2, 0);
	return { n: present.length, mean, hm, cnt, total, within };
}

/** Van Someren's formula as published: every hour weighted by n/p. */
const publishedIS = ({ n, mean, hm, total }) =>
	(n * hm.reduce((s, m) => s + (m - mean) ** 2, 0)) / (24 * total);

/** One minus the within-hour share of the total sum of squares (the ANOVA identity). */
const anovaIS = ({ total, within }) => 1 - within / total;

describe('computeNPCRA, IS with missing epochs', () => {
	const { t, y } = hourly(14, 1207);
	const gappy = blankNights(y, [5, 11]);

	it('the published n/p weighting exceeds 1 on these data (the bug)', () => {
		expect(publishedIS(hourStats(gappy))).toBeGreaterThan(1);
	});

	it('stays within 0..1 and equals the between-hour share of the total sum of squares', () => {
		const got = computeNPCRA(t, gappy, { epochHours: 1, period: 24 });
		expect(got.IS).toBeGreaterThan(0);
		expect(got.IS).toBeLessThanOrEqual(1);
		expect(got.IS).toBeCloseTo(anovaIS(hourStats(gappy)), 12);
		expect(got.n).toBe(14 * 24 - 16);
	});

	it('is the published formula exactly on a complete record of whole days', () => {
		const got = computeNPCRA(t, y, { epochHours: 1, period: 24 });
		expect(got.IS).toBeCloseTo(publishedIS(hourStats(y)), 12);
		expect(got.IS).toBeCloseTo(anovaIS(hourStats(y)), 12);
	});

	it('never exceeds 1 over many random gap patterns', () => {
		const r = rng(42);
		for (let trial = 0; trial < 200; trial++) {
			const yy = hourly(7, 100 + trial).y.map((v) => (r() < 0.3 ? null : v));
			const got = computeNPCRA(t.slice(0, 7 * 24), yy, { epochHours: 1, period: 24 });
			expect(got.IS).toBeLessThanOrEqual(1 + 1e-12);
			expect(got.IS).toBeCloseTo(anovaIS(hourStats(yy)), 10);
		}
	});
});
