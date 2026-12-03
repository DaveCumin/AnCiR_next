// NPCRA must not depend on how many decimals the times were stored with. For regular records at
// several sampling intervals, epochs (equal to, coarser than and finer than the sampling) and
// rounding levels, times rounded to a few decimals must give the same IS, IV, RA, M10, L5 and
// onsets as the exact times, with and without a day origin and Full days.
//
// Generalises study 44 (2026-12-03): 1-min data with times to 4 dp (0.0333 h) and 1-min epochs
// read IS 0.9121 for 0.8533 and IV 0.2807 for 0.2503, because a time just below an epoch edge
// was floored into the epoch before it, which then held two samples and left the next empty.
// Same family as v82.69's 10-min case (IS 0.98597 vs 0.98185).
import { describe, it, expect } from 'vitest';
import { computeNPCRA } from './npcra.js';

/** Deterministic noise (mulberry32). */
function rng(seed) {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** `days` of a noisy 12:12 rest-activity record sampled every `dt` h from `start`. */
function series(dt, { days = 3, start = 0, seed = 3 } = {}) {
	const r = rng(seed);
	const n = Math.round((days * 24) / dt);
	const t = Array.from({ length: n }, (_, k) => start + k * dt);
	const y = t.map((_, k) => {
		const hod = (k * dt) % 24;
		return (hod >= 8 && hod < 20 ? 80 : 5) + 40 * r();
	});
	return { t, y };
}

const round = (v, dp) => Number(v.toFixed(dp));
const STATS = ['IS', 'IV', 'RA', 'M10', 'L5', 'M10onset', 'L5onset'];

// [label, sampling step (h), epochs (h)]
const CASES = [
	['1 min', 1 / 60, [1 / 60, 1 / 12, 0.25, 1]],
	['2 min', 1 / 30, [1 / 30, 1 / 60, 0.5]],
	['5 min', 1 / 12, [1 / 12, 0.25, 1]],
	['10 min', 1 / 6, [1 / 6, 1 / 12, 1]],
	['15 min', 0.25, [0.25, 1]],
	['30 min', 0.5, [0.5, 1]]
];
// Decimal places of a time stored in hours. 3 dp of 1-min data is 0.0005 h, 3% of the step.
const DPS = [5, 4, 3];
const OPTS = [
	['days from the first sample', {}],
	['midnight day start, Full days', { dayOrigin: 0, fullDays: true }],
	['18:00 day start', { dayOrigin: -6 }]
];

describe('NPCRA: rounded times give the results of the exact times', () => {
	for (const [label, dt, epochs] of CASES) {
		for (const e of epochs) {
			for (const dp of DPS) {
				for (const start of [0, 7.25]) {
					it(`${label} sampling, ${(e * 60).toFixed(0)} min epoch, ${dp} dp, start ${start} h`, () => {
						const { t, y } = series(dt, { start });
						const tr = t.map((v) => round(v, dp));
						for (const [, opts] of OPTS) {
							const a = computeNPCRA(t, y, { epochHours: e, ...opts });
							const b = computeNPCRA(tr, y, { epochHours: e, ...opts });
							for (const k of STATS) expect(b[k], k).toBeCloseTo(a[k], 3);
							expect(b.n).toBe(a.n);
							expect(b.nEpochs).toBe(a.nEpochs);
						}
					});
				}
			}
		}
	}

	it('study 44: 3 days of 1-min data, times to 4 dp, 1-min epochs', () => {
		const { t, y } = series(1 / 60, { seed: 44 });
		const a = computeNPCRA(t, y, { epochHours: 1 / 60 });
		const b = computeNPCRA(
			t.map((v) => round(v, 4)),
			y,
			{ epochHours: 1 / 60 }
		);
		expect(b.missingEpochFraction).toBe(0);
		expect(b.IS).toBeCloseTo(a.IS, 10);
		expect(b.IV).toBeCloseTo(a.IV, 10);
	});

	it('a sample well inside an epoch is not moved', () => {
		// Hourly epochs, samples 20 min before each hour: they stay in the hour they are in.
		const t = Array.from({ length: 48 }, (_, k) => k + 2 / 3);
		const y = t.map((_, k) => (k % 24 < 12 ? 10 : 1));
		const r = computeNPCRA(t, y, { epochHours: 1, dayOrigin: 0 });
		expect(r.profile[0]).toBe(10);
		expect(r.profile[12]).toBe(1);
	});
});
