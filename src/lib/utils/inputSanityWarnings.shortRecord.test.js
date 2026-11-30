// @ts-nocheck
/**
 * Where the short-record thresholds (3 and 7 cycles, utils/inputSanityWarnings.js) come from:
 * a simulation with the app's own periodogram, pinned here so the numbers quoted in that
 * file's header stay true.
 *
 * Each record is a 24 h sine of amplitude 1 plus AR(1) noise of standard deviation 1 (lag-1
 * correlation 0.9 at the 30 min sampling), with a random phase. For each record length the
 * periodogram is run over 12 to 36 h in 0.1 h steps and the peak period compared with 24 h.
 * Seeded, so every run gives the same table.
 */
import { describe, it, expect } from 'vitest';
import { runPeriodogramCalculation } from './periodogram.js';
import { periodogramPeakIndex } from './periodogramPeak.js';
import {
	SHORT_RECORD_INDICATIVE_CYCLES,
	SHORT_RECORD_RELIABLE_CYCLES
} from './inputSanityWarnings.js';

function mulberry32(seed) {
	return () => {
		seed |= 0;
		seed = (seed + 0x6d2b79f5) | 0;
		let v = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		v = (v + Math.imul(v ^ (v >>> 7), 61 | v)) ^ v;
		return ((v ^ (v >>> 14)) >>> 0) / 4294967296;
	};
}
const gauss = (r) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());

const TAU = 24;
const RUNS = 150;

function record(rng, hours) {
	const t = [];
	const y = [];
	const phase = rng() * TAU;
	let ar = 0;
	for (let h = 0; h < hours; h += 0.5) {
		ar = 0.9 * ar + gauss(rng) * Math.sqrt(1 - 0.81);
		t.push(h);
		y.push(Math.cos((2 * Math.PI * (h - phase)) / TAU) + ar);
	}
	return { t, y };
}

/** Share of RUNS records of `cycles` cycles whose peak period is within 1 h of 24 h. */
function withinOneHour(method, cycles) {
	const rng = mulberry32(1000 + Math.round(cycles * 10));
	let hit = 0;
	for (let i = 0; i < RUNS; i++) {
		const { t, y } = record(rng, cycles * TAU);
		const res = runPeriodogramCalculation({
			method,
			xData: t,
			yData: y,
			binSize: 0.5,
			periodMin: 12,
			periodMax: 36,
			periodSteps: 0.1,
			chiSquaredAlpha: 0.05
		});
		const idx = periodogramPeakIndex(res);
		if (idx >= 0 && Math.abs(res.x[idx] - TAU) <= 1) hit++;
	}
	return hit / RUNS;
}

describe('short-record thresholds: period accuracy against cycles in the record', () => {
	it('the thresholds are the ones the simulation supports', () => {
		expect(SHORT_RECORD_INDICATIVE_CYCLES).toBe(3);
		expect(SHORT_RECORD_RELIABLE_CYCLES).toBe(7);
	});

	// The table in inputSanityWarnings.js, to two decimals.
	const TABLE = {
		'Lomb-Scargle': { 1.5: 0.11, 2: 0.24, 2.5: 0.31, 3: 0.55, 5: 0.84, 7: 0.93, 10: 1.0 },
		'Chi-squared': { 1.5: 0.25, 2: 0.21, 2.5: 0.39, 3: 0.55, 5: 0.85, 7: 0.94, 10: 1.0 },
		Enright: { 1.5: 0.05, 2: 0.15, 2.5: 0.26, 3: 0.45, 5: 0.81, 7: 0.94, 10: 1.0 }
	};

	for (const [method, row] of Object.entries(TABLE)) {
		it(`${method}: under 3 cycles the period is within 1 h less than half the time; from 7, more than nine times in ten`, () => {
			for (const [k, quoted] of Object.entries(row)) {
				const cycles = Number(k);
				const share = withinOneHour(method, cycles);
				expect(share, `${method} at ${cycles} cycles`).toBeCloseTo(quoted, 2);
				if (cycles < SHORT_RECORD_INDICATIVE_CYCLES) expect(share).toBeLessThan(0.5);
				if (cycles >= SHORT_RECORD_RELIABLE_CYCLES) expect(share).toBeGreaterThan(0.9);
				if (cycles >= SHORT_RECORD_INDICATIVE_CYCLES && cycles < SHORT_RECORD_RELIABLE_CYCLES)
					expect(share).toBeLessThan(0.9);
			}
		}, 120_000);
	}
});
