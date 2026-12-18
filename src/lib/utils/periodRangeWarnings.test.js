// @ts-nocheck
// Direct tests of the free-period range warning shared by Rectangular wave and Double
// logistic (review finding FIT-1). The nodes' panels use it; these pin each branch.
import { describe, it, expect } from 'vitest';
import { periodRangeWarnings } from './periodRangeWarnings.js';
import { FREE_PERIOD_DEFAULTS } from './cosinor.js';

const hourly = Array.from({ length: 72 }, (_, i) => i);

describe('periodRangeWarnings', () => {
	it('is silent for a range the sampling resolves', () => {
		expect(periodRangeWarnings(hourly, 20, 28)).toEqual([]);
	});

	it('uses the defaults when the bounds are missing', () => {
		expect(periodRangeWarnings(hourly, undefined, null)).toEqual([]);
		// The defaults appear in the empty-range message, so a change to them shows here.
		expect(FREE_PERIOD_DEFAULTS).toEqual({ minPeriod: 1, maxPeriod: 48 });
	});

	it('refuses an empty range (min at or above max), naming the hour defaults', () => {
		const [w, ...rest] = periodRangeWarnings(hourly, 30, 30);
		expect(rest).toEqual([]);
		expect(w).toMatch(/^Period range 30 to 30 h is empty/);
		expect(w).toMatch(/default 1 to 48 h/);
		expect(periodRangeWarnings(hourly, 40, 20)[0]).toMatch(/is empty/);
	});

	it('refuses a zero or negative minimum', () => {
		expect(periodRangeWarnings(hourly, 0, 24)[0]).toMatch(/is empty/);
		expect(periodRangeWarnings(hourly, -2, 24)[0]).toMatch(/is empty/);
	});

	it('does not offer hour defaults for a number x', () => {
		const [w] = periodRangeWarnings([0, 1, 2, 3], 5, 5, { unit: 'x units' });
		expect(w).toMatch(/5 to 5 x units is empty/);
		expect(w).not.toMatch(/default/);
	});

	it('warns when the whole range lies below the Nyquist period', () => {
		// Sampled every 2 h, so the shortest resolvable period is 4 h.
		const t = Array.from({ length: 40 }, (_, i) => 2 * i);
		const [w, ...rest] = periodRangeWarnings(t, 1, 3);
		expect(rest).toEqual([]);
		expect(w).toMatch(/1 to 3 h lies below what the sampling can resolve/);
		// A range reaching above 4 h is fine.
		expect(periodRangeWarnings(t, 1, 6)).toEqual([]);
	});

	it('ignores blank and non-finite times when judging the sampling', () => {
		const t = [0, null, 2, NaN, 4, undefined, 6, 8];
		expect(periodRangeWarnings(t, 1, 3)[0]).toMatch(/below what the sampling can resolve/);
	});

	it('cannot judge the sampling from fewer than two times, so says nothing about it', () => {
		expect(periodRangeWarnings([], 1, 3)).toEqual([]);
		expect(periodRangeWarnings([5], 1, 3)).toEqual([]);
		expect(periodRangeWarnings(null, 1, 3)).toEqual([]);
	});
});
