import { describe, it, expect } from 'vitest';
import {
	autoPeriodRange,
	analysisPeriodRange,
	nyquistPeriod,
	DEFAULT_PERIOD_RANGE
} from './periodRange.js';

describe('nyquistPeriod', () => {
	it('is twice the median sampling interval', () => {
		expect(nyquistPeriod([0, 2, 4, 6, 9])).toBe(4);
		expect(nyquistPeriod([5])).toBeNaN();
	});
});

describe('analysisPeriodRange', () => {
	const tps = [
		{ name: 'Cosinor', args: { xIN: 1, yIN: [2] } },
		{ name: 'RhythmicityAnalysis', args: { analysis: 'correlogram', xIN: 1, yIN: [2] } },
		{
			name: 'RhythmicityAnalysis',
			args: { analysis: 'periodogram', xIN: 1, yIN: [3, 2], periodMin: 10, periodMax: 50 }
		}
	];
	it('finds the periodogram node on the same time and value columns', () => {
		expect(analysisPeriodRange(tps, 1, 2)).toEqual([10, 50]);
	});
	it('ignores other columns, other analyses and broken ranges', () => {
		expect(analysisPeriodRange(tps, 9, 2)).toBeNull();
		expect(analysisPeriodRange(tps, 1, 4)).toBeNull();
		expect(
			analysisPeriodRange(
				[{ name: 'RhythmicityAnalysis', args: { xIN: 1, yIN: [2], periodMin: 30, periodMax: 20 } }],
				1,
				2
			)
		).toBeNull();
	});
});

describe('autoPeriodRange', () => {
	it('falls back to 1 to 30 h', () => {
		expect(autoPeriodRange([])).toEqual([...DEFAULT_PERIOD_RANGE]);
		expect(autoPeriodRange([{ nyquist: 0.5, range: null }])).toEqual([1, 30]);
	});
	it('never starts below the largest Nyquist period', () => {
		expect(autoPeriodRange([{ nyquist: 4.12, range: null }])).toEqual([4.12, 30]);
		expect(
			autoPeriodRange([
				{ nyquist: 0.5, range: [10, 50] },
				{ nyquist: 12, range: [5, 40] }
			])
		).toEqual([12, 50]);
	});
	it('keeps a span when the Nyquist period passes the top', () => {
		expect(autoPeriodRange([{ nyquist: 48, range: null }])).toEqual([48, 144]);
	});
});
