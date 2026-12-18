// @ts-nocheck
// Direct tests of the two sampling-interval helpers. samplingStep is the fix behind several
// v84.0 guard findings (Mark Non-wear epoch, FFT regrid, rounded 1-min data; see the vault ADR
// 2026-12-03-class-level-guards), and until now it was only exercised end to end through the
// nodes that call it.
import { describe, it, expect } from 'vitest';
import { medianSamplingInterval, samplingStep } from './samplingInterval.js';

describe('medianSamplingInterval', () => {
	it('is the median gap of a regular record', () => {
		expect(medianSamplingInterval([0, 0.5, 1, 1.5, 2])).toBe(0.5);
	});

	it('sorts the times first and ignores repeated times (not a gap)', () => {
		expect(medianSamplingInterval([2, 0, 1, 1, 1, 3])).toBe(1);
	});

	it('averages the two middle gaps for an even count', () => {
		// gaps 1, 2, 3, 4 -> (2 + 3) / 2
		expect(medianSamplingInterval([0, 1, 3, 6, 10])).toBe(2.5);
	});

	it('skips blanks, NaN, null and non-numeric text', () => {
		expect(medianSamplingInterval([0, null, NaN, '', 'x', 1, undefined, 2])).toBe(1);
	});

	it('reads numeric text', () => {
		expect(medianSamplingInterval(['0', '0.25', '0.5'])).toBe(0.25);
	});

	it('is NaN with fewer than two distinct times', () => {
		expect(medianSamplingInterval([])).toBeNaN();
		expect(medianSamplingInterval(null)).toBeNaN();
		expect(medianSamplingInterval([5])).toBeNaN();
		expect(medianSamplingInterval([5, 5, 5])).toBeNaN();
	});

	it('is not pulled by one long gap', () => {
		expect(medianSamplingInterval([0, 1, 2, 3, 100, 101, 102])).toBe(1);
	});
});

describe('samplingStep', () => {
	it('is the exact step of a regular record', () => {
		const t = Array.from({ length: 50 }, (_, i) => i * 0.25);
		expect(samplingStep(t)).toBe(0.25);
	});

	it('recovers the true 1-min step from times rounded to 4 dp, where the median does not', () => {
		// 3 days of 1-minute data in hours, written to 4 decimal places (a logger export).
		const dt = 1 / 60;
		const t = Array.from({ length: 3 * 1440 }, (_, i) => Number((i * dt).toFixed(4)));
		const median = medianSamplingInterval(t);
		// The rounded gaps are 0.0166 or 0.0167; the median is one of them, about 0.2% off.
		expect(Math.abs(median - dt) / dt).toBeGreaterThan(1e-3);
		// The mean of the near-median gaps cancels the rounding.
		expect(Math.abs(samplingStep(t) - dt) / dt).toBeLessThan(1e-6);
	});

	it('leaves out gaps more than 10% from the median (a dropout, a jittered sample)', () => {
		// Steps of 1 with one 5 h dropout and one gap of 1.2 (20% off): neither moves the step.
		const t = [0, 1, 2, 3, 8, 9, 10, 11.2, 12.2, 13.2, 14.2];
		expect(samplingStep(t)).toBeCloseTo(1, 12);
	});

	it('averages gaps within 10% of the median', () => {
		// gaps 1, 1.05, 0.95, 1: all within 10% of the median 1
		expect(samplingStep([0, 1, 2.05, 3, 4])).toBeCloseTo(1, 12);
	});

	it('falls back to the median when no gap is near it (two interleaved spacings)', () => {
		// gaps alternate 0.25 and 0.75: the median is 0.5, which no gap is within 10% of.
		const t = [];
		for (let k = 0; k < 10; k++) t.push(k, k + 0.25);
		t.push(10); // ten gaps of each, so the median is their mean
		expect(medianSamplingInterval(t)).toBe(0.5);
		expect(samplingStep(t)).toBe(0.5);
	});

	it('does not depend on input order and skips invalid entries', () => {
		const t = [3, null, 1, 'x', 0, 2, NaN, 4];
		expect(samplingStep(t)).toBe(1);
	});

	it('is NaN with fewer than two distinct times', () => {
		expect(samplingStep([])).toBeNaN();
		expect(samplingStep(undefined)).toBeNaN();
		expect(samplingStep([7])).toBeNaN();
		expect(samplingStep([7, 7])).toBeNaN();
	});
});
