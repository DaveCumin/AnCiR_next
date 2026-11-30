// @ts-nocheck
import { describe, it, expect } from 'vitest';
import {
	SHORT_RECORD_INDICATIVE_CYCLES,
	SHORT_RECORD_RELIABLE_CYCLES,
	cyclesInRecord,
	shortRecordLevel,
	shortRecordWarning,
	recordLength,
	columnKind,
	inputKindProblems,
	emptyInputProblem,
	peakAtRangeEdgeWarning,
	periodRangeTested
} from './inputSanityWarnings.js';

const time = (name = 'Time') => ({ type: 'time', name });
const num = (name = 'Activity') => ({ type: 'number', name });
const text = (name) => ({ type: 'category', name });

describe('cyclesInRecord and shortRecordLevel', () => {
	it('counts cycles of the period in the record', () => {
		expect(cyclesInRecord(36, 24)).toBe(1.5);
		expect(cyclesInRecord(168, 24)).toBe(7);
		// 216 ten-minute samples from 0 h: the span plus one interval is 36 h.
		const t = Array.from({ length: 216 }, (_, i) => i / 6);
		expect(cyclesInRecord(recordLength(t), 24)).toBeCloseTo(1.5, 10);
	});

	it('is NaN when the length or the period is unusable', () => {
		for (const [l, p] of [
			[NaN, 24],
			[36, NaN],
			[0, 24],
			[36, 0],
			[-5, 24],
			[null, 24],
			[36, undefined],
			[Infinity, 24]
		])
			expect(cyclesInRecord(l, p)).toBeNaN();
	});

	it('has two steps, at 3 and at 7 cycles', () => {
		expect(SHORT_RECORD_INDICATIVE_CYCLES).toBe(3);
		expect(SHORT_RECORD_RELIABLE_CYCLES).toBe(7);
		expect(shortRecordLevel(1.5)).toBe('indicative');
		expect(shortRecordLevel(2.94)).toBe('indicative');
		// Judged as printed (one decimal): 2.96 reads "3 cycles", 6.97 reads "7 cycles".
		expect(shortRecordLevel(2.96)).toBe('approximate');
		expect(shortRecordLevel(6.97)).toBe('');
		expect(shortRecordLevel(3)).toBe('approximate');
		expect(shortRecordLevel(6.94)).toBe('approximate');
		expect(shortRecordLevel(7)).toBe('');
		expect(shortRecordLevel(30)).toBe('');
		expect(shortRecordLevel(NaN)).toBe('');
		expect(shortRecordLevel(0)).toBe('');
	});
});

describe('shortRecordWarning', () => {
	it('under 3 cycles: indicative, with the days, the cycles and the period named', () => {
		expect(shortRecordWarning({ length: 36, period: 27.76, hasP: true })).toBe(
			'Short recording: 1.5 days of data is only 1.3 cycles of the peak period (27.8 h). With ' +
				'fewer than 3 cycles the period should be read as indicative, not quantitative, and a ' +
				'small p-value does not make it accurate. Record at least 7 cycles for a period you can report.'
		);
	});

	it('leaves the p-value out when the analysis shows none', () => {
		const w = shortRecordWarning({ length: 36, period: 24 });
		expect(w).toBe(
			'Short recording: 1.5 days of data is only 1.5 cycles of the peak period (24 h). With ' +
				'fewer than 3 cycles the period should be read as indicative, not quantitative. ' +
				'Record at least 7 cycles for a period you can report.'
		);
	});

	it('from 3 to under 7 cycles: approximate', () => {
		expect(shortRecordWarning({ length: 120, period: 24.5, hasP: true })).toBe(
			'Short recording: 5 days of data is 4.9 cycles of the peak period (24.5 h). Treat the ' +
				'period as approximate: estimates settle at about 7 cycles or more.'
		);
	});

	it('says nothing from 7 cycles, or when nothing can be said', () => {
		expect(shortRecordWarning({ length: 168, period: 24 })).toBe('');
		expect(shortRecordWarning({ length: 166, period: 24 })).toMatch(/is 6\.9 cycles of/);
		// 7 days with a 24.1 h peak is 6.97 cycles: printed as 7, so not warned about.
		expect(shortRecordWarning({ length: 168, period: 24.1 })).toBe('');
		expect(shortRecordWarning({ length: NaN, period: 24 })).toBe('');
		expect(shortRecordWarning({ length: 36, period: NaN })).toBe('');
	});

	it('names the fitted period for a fit, and singular units', () => {
		expect(shortRecordWarning({ length: 24, period: 24, periodLabel: 'fitted period' })).toMatch(
			/^Short recording: 1 day of data is only 1 cycle of the fitted period \(24 h\)\./
		);
	});

	it('a number x has no days or hours', () => {
		expect(shortRecordWarning({ length: 50, period: 20, hours: false })).toBe(
			'Short recording: this record holds only 2.5 cycles of the peak period (20). With fewer ' +
				'than 3 cycles the period should be read as indicative, not quantitative. Record at ' +
				'least 7 cycles for a period you can report.'
		);
		expect(shortRecordWarning({ length: 100, period: 20, hours: false })).toBe(
			'Short recording: this record holds 5 cycles of the peak period (20). Treat the period ' +
				'as approximate: estimates settle at about 7 cycles or more.'
		);
	});

	it('with no peak, warns only under 3 cycles of the longest period tested', () => {
		expect(shortRecordWarning({ length: 36, period: 30, noPeak: true })).toBe(
			'Short recording: 1.5 days of data is only 1.2 cycles of the longest period tested ' +
				'(30 h). With fewer than 3 cycles, finding no peak does not show there is no rhythm. ' +
				'Record at least 7 cycles for a period you can report.'
		);
		expect(shortRecordWarning({ length: 120, period: 30, noPeak: true })).toBe('');
	});

	it('has no em-dash', () => {
		for (const o of [
			{ length: 36, period: 24, hasP: true },
			{ length: 120, period: 24 },
			{ length: 36, period: 30, noPeak: true },
			{ length: 50, period: 20, hours: false }
		])
			expect(shortRecordWarning(o)).not.toMatch(/—/);
	});
});

describe('columnKind', () => {
	it('reads the column type', () => {
		expect(columnKind({ type: 'time' })).toBe('time');
		expect(columnKind({ type: 'number' })).toBe('number');
		expect(columnKind({ type: 'bin' })).toBe('number');
		expect(columnKind({ type: 'category' })).toBe('text');
		expect(columnKind({})).toBe('none');
		expect(columnKind(null)).toBe('none');
	});
});

describe('inputKindProblems', () => {
	it('is silent for time or number on x and a number on y, and for unwired inputs', () => {
		const none = { refusal: '', warnings: [], short: '' };
		expect(inputKindProblems({ x: time(), y: num() })).toEqual(none);
		expect(inputKindProblems({ x: num('hours'), y: num() })).toEqual(none);
		expect(inputKindProblems({ x: null, y: null })).toEqual(none);
		expect(inputKindProblems({ x: time(), y: null })).toEqual(none);
		expect(inputKindProblems({ x: {}, y: num() })).toEqual(none);
	});

	it('swapped x and y: a warning that names the fix, not a refusal', () => {
		const r = inputKindProblems({ x: num('Activity'), y: time('Time') });
		expect(r.refusal).toBe('');
		expect(r.short).toBe('Time is a time column. Did you mean to connect it to x?');
		expect(r.warnings).toEqual([
			'Time is a time column. Did you mean to connect it to x? Activity looks like the ' +
				'measurements: connect it to y. As wired, the clock times are being analysed as if ' +
				'they were measurements, so the numbers here are not a result.'
		]);
	});

	it('a time column on y with a time (or nothing) on x', () => {
		const r = inputKindProblems({ x: time('Start'), y: time('End') });
		expect(r.refusal).toBe('');
		expect(r.warnings).toEqual([
			'End is a time column. Did you mean to connect it to x? y needs the measurements (a ' +
				'number column). As wired, the clock times are being analysed as if they were ' +
				'measurements, so the numbers here are not a result.'
		]);
		expect(inputKindProblems({ x: null, y: time('End') }).warnings).toHaveLength(1);
	});

	it('two text columns: refused, with both named', () => {
		const r = inputKindProblems({ x: text('animal'), y: text('group') });
		expect(r.refusal).toBe(
			'animal and group are text columns, so there are no numbers to analyse. Connect a ' +
				'time column to x and a number column to y.'
		);
		expect(r.short).toBe('animal and group are text columns, so there are no numbers to analyse.');
		expect(r.warnings).toEqual([]);
		expect(inputKindProblems({ x: text('group'), y: text('group') }).short).toBe(
			'group is a text column, so there are no numbers to analyse.'
		);
	});

	it('text on y only, and text on x only', () => {
		expect(inputKindProblems({ x: time(), y: text('group') }).refusal).toBe(
			'group is a text column, so there are no numbers to analyse. Connect a number column to y.'
		);
		expect(inputKindProblems({ x: text('animal'), y: num() }).refusal).toBe(
			'animal is a text column, so it cannot be the time axis. Connect a time column (or a ' +
				'number column) to x.'
		);
		// Text on x wins over a time column on y: nothing can be computed either way.
		expect(inputKindProblems({ x: text('animal'), y: time() }).refusal).toMatch(
			/^animal is a text/
		);
	});

	it('uses the port names the caller shows', () => {
		const r = inputKindProblems({
			x: num('Activity'),
			y: time('Time'),
			xPort: 'Time (x)',
			yPort: 'Values (y)'
		});
		expect(r.short).toBe('Time is a time column. Did you mean to connect it to Time (x)?');
		expect(r.warnings[0]).toContain('connect it to Values (y)');
		expect(
			inputKindProblems({ x: text('a'), y: text('b'), xPort: 'Time (x)', yPort: 'Values (y)' })
				.refusal
		).toContain('Connect a time column to Time (x) and a number column to Values (y).');
	});

	it('falls back to a plain name for an unnamed column', () => {
		expect(inputKindProblems({ x: { type: 'time' }, y: { type: 'category' } }).short).toBe(
			'The y column is a text column, so there are no numbers to analyse.'
		);
	});
});

describe('emptyInputProblem', () => {
	it('is silent when there is something to analyse', () => {
		expect(emptyInputProblem({ x: [0, 1, 2, 3], y: [1, 2, 1, 2] })).toEqual({ kind: '', text: '' });
	});

	it('no usable rows', () => {
		expect(emptyInputProblem({ x: [0, 1, 2], y: ['a', null, ''] })).toEqual({
			kind: 'no-rows',
			text: 'No rows have a number in both x and y, so there is nothing to analyse. Check the two columns in a Table.'
		});
		expect(emptyInputProblem({ x: undefined, y: [1, 2, 3] }).kind).toBe('no-rows');
		expect(emptyInputProblem({ x: [null, null], y: [1, 2] }).kind).toBe('no-rows');
	});

	it('too few rows', () => {
		expect(emptyInputProblem({ x: [0, 1, 2], y: [1, null, 3] })).toEqual({
			kind: 'few-rows',
			text: 'Only 2 rows have a number in both x and y; at least 3 are needed.'
		});
		expect(emptyInputProblem({ x: [0, 1, 2], y: [1, null, NaN] }).text).toBe(
			'Only 1 row has a number in both x and y; at least 3 are needed.'
		);
	});

	it('flat data', () => {
		expect(emptyInputProblem({ x: [0, 1, 2, 3], y: [5, 5, 5, 5], yName: 'Activity' })).toEqual({
			kind: 'flat',
			text: 'Activity has the same value (5) in every row, so there is no rhythm to find.'
		});
		expect(emptyInputProblem({ x: [0, 1, 2], y: [0, 0, 0] }).text).toMatch(
			/^The y column has the same/
		);
	});
});

describe('peakAtRangeEdgeWarning', () => {
	it('names the peak and the range when the peak is the last period searched', () => {
		expect(peakAtRangeEdgeWarning({ period: 28, min: 20, max: 28 })).toBe(
			'The peak (28 h) is at the edge of the period range searched (20 to 28 h), so the true ' +
				'peak may lie outside it. Widen the range.'
		);
	});

	it('also fires at the first period searched, without units on a number x', () => {
		expect(peakAtRangeEdgeWarning({ period: 1.25, min: 1.25, max: 30, hours: false })).toBe(
			'The peak (1.25) is at the edge of the period range searched (1.25 to 30), so the true ' +
				'peak may lie outside it. Widen the range.'
		);
	});

	it('treats rounding noise in the grid as the edge', () => {
		const grid = Array.from({ length: 81 }, (_, i) => 20 + i * 0.1);
		const { min, max } = periodRangeTested(grid);
		expect(peakAtRangeEdgeWarning({ period: 20 + 80 * 0.1, min, max })).not.toBe('');
		expect(peakAtRangeEdgeWarning({ period: 28.000000000001, min: 20, max: 28 })).not.toBe('');
	});

	it('is silent for a peak inside the range, one step in included', () => {
		expect(peakAtRangeEdgeWarning({ period: 24, min: 20, max: 28 })).toBe('');
		expect(peakAtRangeEdgeWarning({ period: 27.9, min: 20, max: 28 })).toBe('');
		expect(peakAtRangeEdgeWarning({ period: 20.1, min: 20, max: 28 })).toBe('');
	});

	it('is silent when nothing can be said', () => {
		expect(peakAtRangeEdgeWarning({ period: NaN, min: 20, max: 28 })).toBe('');
		expect(peakAtRangeEdgeWarning({ period: 28, min: null, max: 28 })).toBe('');
		expect(peakAtRangeEdgeWarning({ period: 28, min: 20, max: undefined })).toBe('');
		expect(peakAtRangeEdgeWarning({ period: 24, min: 24, max: 24 })).toBe('');
		expect(peakAtRangeEdgeWarning({ period: 28, min: 20, max: Infinity })).toBe('');
	});
});

describe('periodRangeTested', () => {
	it('is the smallest and largest finite period, optionally at chosen indices', () => {
		expect(periodRangeTested([20, 20.5, NaN, 28])).toEqual({ min: 20, max: 28 });
		expect(periodRangeTested([20, 24, 28, 32], [1, 2])).toEqual({ min: 24, max: 28 });
		expect(periodRangeTested(new Float64Array([3, 1, 2]))).toEqual({ min: 1, max: 3 });
	});

	it('is NaN when there are no periods', () => {
		expect(periodRangeTested([])).toEqual({ min: NaN, max: NaN });
		expect(periodRangeTested(null)).toEqual({ min: NaN, max: NaN });
		expect(periodRangeTested([NaN])).toEqual({ min: NaN, max: NaN });
	});
});
