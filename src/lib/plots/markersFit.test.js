// The shared crowded-marker rule (plots/markersFit.js) used by the Periodogram and the FFT,
// with the same cases as tools/test_plot_series_marks.py pins for the Python export.
import { describe, it, expect } from 'vitest';
import { markersFit } from './markersFit.js';

describe('markersFit', () => {
	it('fits when the points on screen are, on median, at least 2 radius + 1 px apart', () => {
		expect(markersFit([1, 2, 3], [1, 3], 520, 4)).toBe(true);
		// The Periodogram demo's 0.1 h grid over 1 to 30 h: a fraction of the 9 px needed.
		expect(
			markersFit(
				Array.from({ length: 291 }, (_, i) => 1 + 0.1 * i),
				[1, 30],
				460,
				4
			)
		).toBe(false);
		// Zoomed to 22 to 26 h the same grid is about 11.5 px apart.
		expect(
			markersFit(
				Array.from({ length: 41 }, (_, i) => 22 + 0.1 * i),
				[22, 26],
				460,
				4
			)
		).toBe(true);
		// Exactly at the boundary: 9 px apart for radius 4.
		expect(markersFit([0, 9, 18], [0, 18], 18, 4)).toBe(true);
		expect(markersFit([0, 8.9, 17.8], [0, 18], 18, 4)).toBe(false);
	});

	it('judges only the points inside the axis range, and the median gap', () => {
		// Dense points off screen do not count.
		const offScreen = Array.from({ length: 1000 }, (_, i) => 100 + i * 1e-3);
		expect(markersFit([0, 10, 20, ...offScreen], [0, 20], 200, 4)).toBe(true);
		// One wide gap among crowded points does not rescue them.
		expect(markersFit([0, 0.1, 0.2, 0.3, 20], [0, 20], 200, 4)).toBe(false);
	});

	it('has nothing to judge with no range, no width or fewer than two points', () => {
		expect(markersFit([1, 1.0001], [3, 3], 500, 4)).toBe(true);
		expect(markersFit([1, 1.0001], undefined, 500, 4)).toBe(true);
		expect(markersFit([1, 1.0001], [0, 2], 0, 4)).toBe(true);
		expect(markersFit([1], [0, 2], 500, 4)).toBe(true);
		expect(markersFit([NaN, null, 1], [0, 2], 500, 4)).toBe(true);
	});

	it('reads a radius that is not a number as 0 (1 px apart)', () => {
		expect(markersFit([0, 1, 2], [0, 2], 2, undefined)).toBe(true);
		expect(markersFit([0, 0.5, 1], [0, 2], 2, 'x')).toBe(false);
	});
});
