// hasStrayTime: a few times far from all the others, and nothing an ordinary record does.
import { describe, expect, it } from 'vitest';
import { hasStrayTime, strayTimeFitWarnings, STRAY_TIME_FIT_WARNING } from './strayTime.js';

const even = (n, dt = 1, from = 0) => Array.from({ length: n }, (_, i) => from + i * dt);

describe('hasStrayTime', () => {
	it('a mistyped year, later or earlier, near or far, one row or a few', () => {
		const day = even(1440, 1 / 60);
		for (const far of [366 * 24, 1595424, -1595424, 1e300]) {
			expect(hasStrayTime([...day.slice(0, 700), far, ...day.slice(701)])).toBe(true);
		}
		expect(hasStrayTime([...day, 1.6e6, 2.5e6, -9e5])).toBe(true);
		expect(hasStrayTime(day.map(String).concat('1595424'))).toBe(true);
	});
	it('not an ordinary record: even, bursts, a long gap between two stretches, few rows', () => {
		expect(hasStrayTime(even(1440, 1 / 60))).toBe(false);
		// One minute of 1 s data every day for 30 days.
		expect(hasStrayTime(even(30, 24).flatMap((d) => even(60, 1 / 3600, d)))).toBe(false);
		// A day of data, and another ten years later.
		expect(hasStrayTime([...even(24), ...even(24, 1, 87600)])).toBe(false);
		// Dose times a few rows long, spread over a wide range.
		expect(hasStrayTime([0, 0.5, 1, 2, 4, 8, 24, 72])).toBe(false);
		expect(hasStrayTime([])).toBe(false);
		expect(hasStrayTime([0, 1, 1e6])).toBe(false);
		// All but one at the same time: no record to be far from.
		expect(hasStrayTime([5, 5, 5, 5, 5, 9])).toBe(false);
	});
	it('the fit warning is said once however many series', () => {
		const t = [...even(50), 1e6];
		expect(strayTimeFitWarnings([even(50), t, t])).toEqual([STRAY_TIME_FIT_WARNING]);
		expect(strayTimeFitWarnings([even(50)])).toEqual([]);
	});
});
