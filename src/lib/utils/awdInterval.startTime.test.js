// The AWD header's start time (review 2026-11-30, biology undergraduate persona, item 2):
// "09:38:00 AM" was imported as midnight. Synthetic header lines only.
import { describe, it, expect } from 'vitest';
import { parseAwdStartTime, awdStartWarning } from './awdInterval.js';

const hms = (hour, minute, second = 0) => ({ hour, minute, second });

describe('parseAwdStartTime', () => {
	it('reads 24-hour times, with or without seconds', () => {
		expect(parseAwdStartTime('16:22')).toEqual(hms(16, 22));
		expect(parseAwdStartTime('16:22:05')).toEqual(hms(16, 22, 5));
		expect(parseAwdStartTime('9:05')).toEqual(hms(9, 5));
		expect(parseAwdStartTime('00:00')).toEqual(hms(0, 0));
		expect(parseAwdStartTime('23:59:59')).toEqual(hms(23, 59, 59));
		expect(parseAwdStartTime(' 12:00 ')).toEqual(hms(12, 0));
	});

	it('reads 12-hour times, with or without seconds, in any case', () => {
		expect(parseAwdStartTime('09:38:00 AM')).toEqual(hms(9, 38));
		expect(parseAwdStartTime('09:38:00 AM ')).toEqual(hms(9, 38));
		expect(parseAwdStartTime('9:38 pm')).toEqual(hms(21, 38));
		expect(parseAwdStartTime('09:38:27 Pm')).toEqual(hms(21, 38, 27));
		expect(parseAwdStartTime('1:05am')).toEqual(hms(1, 5));
		expect(parseAwdStartTime('11:59:59 P.M.')).toEqual(hms(23, 59, 59));
	});

	it('12 AM is midnight and 12 PM is midday', () => {
		expect(parseAwdStartTime('12:00 AM')).toEqual(hms(0, 0));
		expect(parseAwdStartTime('12:30:15 am')).toEqual(hms(0, 30, 15));
		expect(parseAwdStartTime('12:00 PM')).toEqual(hms(12, 0));
		expect(parseAwdStartTime('12:30 pm')).toEqual(hms(12, 30));
		expect(parseAwdStartTime('00:15 AM')).toEqual(hms(0, 15));
	});

	it('drops fractions of a second', () => {
		expect(parseAwdStartTime('16:22:05.75')).toEqual(hms(16, 22, 5));
	});

	it('is null for anything it cannot read, never a guess', () => {
		for (const bad of [
			'',
			null,
			undefined,
			'garbage',
			'half past nine',
			'25:00',
			'24:00',
			'12:60',
			'12:00:60',
			'13:00 AM',
			'13:00 PM',
			'00:15 PM',
			'9',
			'0938',
			'09:38 XM',
			'09-38'
		])
			expect(parseAwdStartTime(bad), String(bad)).toBe(null);
	});
});

describe('awdStartWarning', () => {
	it('says nothing when both lines were read', () => {
		expect(
			awdStartWarning({ dateStr: '05-Mar-2024', timeStr: '09:38', dateOk: true, timeOk: true })
		).toBe('');
	});

	it('an unreadable time: what was written, what was assumed, what to do', () => {
		expect(
			awdStartWarning({
				dateStr: '05-Mar-2024',
				timeStr: 'half past nine',
				dateOk: true,
				timeOk: false
			})
		).toBe(
			'The start time on line 3 of this AWD file ("half past nine") could not be read. It should ' +
				'look like 16:22 or 09:38:00 AM. The recording is shown as starting at midnight (00:00) ' +
				'instead, so every time is earlier than it really was. Open the file in a text editor, ' +
				'correct the line, and import it again, or keep in mind that every clock time in this ' +
				'recording is shifted.'
		);
		expect(awdStartWarning({ dateStr: 'x', timeStr: ' ', dateOk: true, timeOk: false })).toContain(
			'(blank) could not be read'
		);
	});

	it('an unreadable date comes first', () => {
		const w = awdStartWarning({
			dateStr: '2024/03/05',
			timeStr: '?',
			dateOk: false,
			timeOk: false
		});
		expect(w).toMatch(
			/^The start date on line 2 of this AWD file \("2024\/03\/05"\) could not be read\./
		);
		expect(w).toContain('It should look like 22-Apr-1997.');
		expect(w).toContain('starting at midnight today');
	});

	it('has no em-dash', () => {
		for (const o of [
			{ dateOk: false, timeOk: true },
			{ dateOk: true, timeOk: false }
		])
			expect(awdStartWarning({ dateStr: 'a', timeStr: 'b', ...o })).not.toMatch(/—/);
	});
});
