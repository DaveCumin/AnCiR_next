// @ts-nocheck
// Clock time of day for display (review 2026-11-30, item 7): a phase in decimal hours after
// midnight reads as a clock does, beside the decimal hours the port carries.
import { describe, it, expect } from 'vitest';
import { clockHHMM, formatClockHours } from './clockTimeFormat.js';

describe('clockHHMM', () => {
	it('reads decimal hours as HH:MM, to the nearest minute', () => {
		expect(clockHHMM(16.63)).toBe('16:38');
		expect(clockHHMM(0)).toBe('00:00');
		expect(clockHHMM(0.88)).toBe('00:53');
		expect(clockHHMM(13.3167)).toBe('13:19');
		expect(clockHHMM(12)).toBe('12:00');
		expect(clockHHMM(9.5)).toBe('09:30');
	});

	it('rounds up into the next hour, never to ":60"', () => {
		expect(clockHHMM(4.9999)).toBe('05:00');
		expect(clockHHMM(23.5 + 29.4 / 60)).toBe('23:59');
	});

	it('a phase past midnight (a period over 24 h, or rounding at 23:59:30) says so', () => {
		expect(clockHHMM(23.9999)).toBe('00:00 next day');
		expect(clockHHMM(24.3)).toBe('00:18 next day');
		expect(clockHHMM(49.5)).toBe('01:30 +2 days');
	});

	it('is empty for anything that is not a clock time', () => {
		for (const v of [NaN, Infinity, -0.5, null, undefined, '16.63']) expect(clockHHMM(v)).toBe('');
	});
});

describe('formatClockHours', () => {
	it('puts the decimal hours beside the clock reading', () => {
		expect(formatClockHours(16.63)).toBe('16:38 (16.63 h)');
		expect(formatClockHours(12, { dp: 1 })).toBe('12:00 (12.0 h)');
		expect(formatClockHours(24.3)).toBe('00:18 next day (24.30 h)');
	});

	it('a missing value is a dash (or the caller’s own), a negative one plain hours', () => {
		expect(formatClockHours(NaN)).toBe('–');
		expect(formatClockHours(undefined, { empty: '—' })).toBe('—');
		expect(formatClockHours(-0.5)).toBe('-0.50 h');
	});
});
