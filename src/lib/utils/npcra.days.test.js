// Day start and valid-day rule of the nonparametric rest-activity analysis (review 2026-12-02;
// utils/npcra.js DAYS and VALID DAYS, utils/npcraDays.js). Hand-checkable records.
import { describe, it, expect } from 'vitest';
import { computeNPCRA } from './npcra.js';
import {
	resolveDayOrigin,
	parseDayStartTime,
	dayStartDstNote,
	daysSummary,
	validDaysRefusal,
	fewValidDaysWarning,
	npcraRefuseBelowDays,
	NPCRA_MIN_DAYS,
	npcraMethodLine,
	dayTableRows,
	NEW_NODE_DAY_ARGS
} from './npcraDays.js';
import { zoneTransitions } from './time/zones.js';

const hourly = (from, n) => Array.from({ length: n }, (_, i) => from + i);
// 8 h to 18 h active (10), else rest (0): a clean day pattern by x mod 24.
const dayPattern = (t) =>
	t.map((x) => (((x % 24) + 24) % 24 >= 8 && ((x % 24) + 24) % 24 < 18 ? 10 : 0));

describe('computeNPCRA: a 12 h epoch record checked by hand', () => {
	// p = 2 epochs a day; three days at 0, 24, 48 h. Day 2 has one of its two samples missing,
	// so 12 valid hours (one sample x the 12 h sampling step).
	const t = [0, 12, 24, 36, 48, 60];
	const y = [10, 0, 8, null, 6, 4];
	const opts = { epochHours: 12, period: 24, mWindow: 12, lWindow: 12 };

	it('a day below the hours rule contributes no epoch, and no IV pair crosses it', () => {
		const r = computeNPCRA(t, y, { ...opts, dayOrigin: 0, minValidHours: 13 });
		expect(r.days.map((d) => [d.validHours, d.status])).toEqual([
			[24, 'kept'],
			[12, 'hours'],
			[24, 'kept']
		]);
		expect(r.daysKept).toBe(2);
		// Kept epochs 10, 0 | 6, 4: mean 5, overall SS 52; profile (8, 2), profile SS 18.
		// IS = n * 18 / (p * 52) = 4 * 18 / (2 * 52) = 72 / 104.
		expect(r.IS).toBeCloseTo(72 / 104, 12);
		// IV pairs: (10, 0) and (6, 4) only (0 -> 6 spans the excluded day): diff SS 104 over
		// 2 pairs = 52, over the variance 52 / 4 = 13: IV = 4.
		expect(r.IV).toBeCloseTo(4, 12);
		expect(r.M10).toBeCloseTo(8, 12);
		expect(r.L5).toBeCloseTo(2, 12);
		// The excluded day's epochs are not counted as missing epochs.
		expect(r.nEpochs).toBe(4);
		expect(r.missingEpochFraction).toBe(0);
	});

	it('the same record with the rule off keeps day 2 (its one sample and its gap)', () => {
		const r = computeNPCRA(t, y, { ...opts, dayOrigin: 0 });
		expect(r.daysKept).toBe(3);
		expect(r.n).toBe(5);
		expect(r.missingEpochFraction).toBeCloseTo(1 / 6, 12);
	});

	it('too few kept days refuse: every statistic NaN, the days still reported', () => {
		const r = computeNPCRA(t, y, { ...opts, dayOrigin: 0, minValidHours: 13, minValidDays: 3 });
		expect(r.refused).toBe(true);
		for (const k of ['IS', 'IV', 'RA', 'M10', 'L5', 'M10onset', 'L5onset']) {
			expect(Number.isNaN(r[k])).toBe(true);
		}
		expect(r.profile.every(Number.isNaN)).toBe(true);
		expect(r.daysKept).toBe(2);
	});

	it('a node refuses only below 2 kept days: 1 kept day is blank, with the reason', () => {
		expect(NPCRA_MIN_DAYS).toBe(2);
		expect(npcraRefuseBelowDays(16, 7)).toBe(2);
		expect(npcraRefuseBelowDays(0, 7)).toBe(2);
		expect(npcraRefuseBelowDays(16, 0)).toBe(2);
		// Saved sessions (both rules off) refuse nothing.
		expect(npcraRefuseBelowDays(0, 0)).toBe(0);
		// Two days of 24 h data, one of them only 12 h: 1 kept day at 13 h.
		const r = computeNPCRA([0, 12, 24], [10, 0, 8], {
			...opts,
			dayOrigin: 0,
			minValidHours: 13,
			minValidDays: npcraRefuseBelowDays(13, 7)
		});
		expect(r.daysKept).toBe(1);
		expect(r.refused).toBe(true);
		expect(validDaysRefusal('act', r, { minValidHours: 13, minValidDays: 7 })).toBe(
			'"act": 1 valid day with at least 13 h of data, so IS, IV, RA, M10 and L5 are left blank. At least 2 are needed: with one day the average day is that day, so IS is 1 whatever the data. Lower "Min valid hours per day", or use a longer recording.'
		);
		expect(fewValidDaysWarning('act', r, { minValidHours: 13, minValidDays: 7 })).toBe(null);
	});

	it('why: from one day IS is 1 whatever the data', () => {
		// Any one-day record: the average day is that day, so IS = n * SS / (p * SS) = 1.
		const t1 = hourly(0, 24);
		for (const seed of [1, 7, 13]) {
			const y1 = t1.map((x) => ((x * seed * 37) % 23) + (x % 5));
			expect(computeNPCRA(t1, y1).IS).toBeCloseTo(1, 12);
		}
	});

	it('fewer kept days than the warning level: computed, with a warning naming count and source', () => {
		const r = computeNPCRA(t, y, {
			...opts,
			dayOrigin: 0,
			minValidHours: 13,
			minValidDays: npcraRefuseBelowDays(13, 3)
		});
		expect(r.refused).toBe(false);
		expect(r.IS).toBeCloseTo(72 / 104, 12);
		expect(validDaysRefusal('act', r, { minValidHours: 13, minValidDays: 3 })).toBe(null);
		expect(fewValidDaysWarning('act', r, { minValidHours: 13, minValidDays: 3 })).toBe(
			'"act": 2 valid days with at least 13 h of data, fewer than the 3 recommended. Tonon et al. (2026, p.4) recommend at least 7 consecutive full days, and IS and IV may need longer records. The results are computed; report the number of days with them.'
		);
		expect(fewValidDaysWarning('act', r, { minValidHours: 13, minValidDays: 2 })).toBe(null);
		expect(fewValidDaysWarning('act', r, { minValidHours: 13, minValidDays: 0 })).toBe(null);
	});

	it('no day passing the hours rule refuses even without a minimum day count', () => {
		const r = computeNPCRA(t, y, { ...opts, dayOrigin: 0, minValidHours: 25 });
		expect(r.refused).toBe(true);
		expect(validDaysRefusal('act', r, { minValidHours: 25 })).toMatch(
			/^"act": no day has at least 25 h of data/
		);
	});
});

describe('computeNPCRA: day start and partial days', () => {
	it('without a day origin and with both rules off, every result is the old one', () => {
		const t = hourly(0, 180);
		const y = dayPattern(t).map((v, i) => v + ((i * 7) % 5));
		for (const fullDays of [false, true]) {
			const a = computeNPCRA(t, y, { fullDays });
			const b = computeNPCRA(t, y, {
				fullDays,
				dayOrigin: null,
				minValidHours: 0,
				minValidDays: 0
			});
			expect(b).toEqual(a);
			expect(a.phaseOrigin).toBe(a.t0);
			expect(a.refused).toBe(false);
		}
	});

	it('days from midnight on a record starting at 06:00: full days drop the partial first and last', () => {
		// x = 6 .. 77 h (72 hourly samples); midnight is x = 0 mod 24.
		const t = hourly(6, 72);
		const y = dayPattern(t).map((v, i) => v + ((i * 3) % 4));
		const r = computeNPCRA(t, y, { fullDays: true, dayOrigin: 0 });
		expect(r.days.map((d) => [d.start, d.hours, d.status])).toEqual([
			[6, 18, 'partial'],
			[24, 24, 'kept'],
			[48, 24, 'kept'],
			[72, 6, 'partial']
		]);
		expect(r.fullDaysKept).toBe(2);
		expect(r.nEpochs).toBe(48);
		// The same two days analysed on their own (days from their first sample) give the same
		// statistics, and the onsets are hours after midnight (phaseOrigin 24).
		const sub = computeNPCRA(t.slice(18, 66), y.slice(18, 66), {});
		for (const k of ['IS', 'IV', 'RA', 'M10', 'L5', 'M10onset', 'L5onset']) {
			expect(r[k]).toBeCloseTo(sub[k], 12);
		}
		expect(r.phaseOrigin).toBe(0);
		expect(r.M10onset).toBe(8);
	});

	it('without full days, the partial days stay in and the profile is folded on midnight', () => {
		const t = hourly(6, 72);
		const y = dayPattern(t);
		const r = computeNPCRA(t, y, { dayOrigin: 0 });
		expect(r.days.map((d) => d.status)).toEqual(['kept', 'kept', 'kept', 'kept']);
		// Bin 0 is midnight: the active block starts in bin 8 whatever the first sample.
		expect(r.M10onset).toBe(8);
		expect(r.profile[8]).toBe(10);
		expect(r.profile[0]).toBe(0);
		// The first epoch is the one holding the first sample: no empty epochs before it.
		expect(r.missingEpochFraction).toBe(0);
	});

	it('a partial day below the hours rule is dropped, one above it is kept', () => {
		const t = hourly(6, 72); // first day 18 h, last 6 h
		const y = dayPattern(t);
		const r = computeNPCRA(t, y, { dayOrigin: 0, minValidHours: 16 });
		expect(r.days.map((d) => d.status)).toEqual(['kept', 'kept', 'kept', 'hours']);
		expect(daysSummary(r.days, 16)).toBe(
			'Days: 3 kept, 1 left out: 1 with less than 16 h of data.'
		);
	});
});

describe('resolveDayOrigin and daylight saving', () => {
	const london = { zone: 'Europe/London', named: 'Europe/London', wall: false, legacy: false };

	it('a number x: midnight is x = 0 h, noon x = 12 h, a set time its hours', () => {
		expect(resolveDayOrigin({ dayStart: 'midnight', isTime: false }).origin).toBe(0);
		expect(resolveDayOrigin({ dayStart: 'noon', isTime: false })).toEqual({
			origin: 12,
			label: 'days start at x = 12 h (x has no clock time)',
			warning: null
		});
		expect(
			resolveDayOrigin({ dayStart: 'clock', dayStartTime: '06:30', isTime: false }).origin
		).toBe(6.5);
		expect(resolveDayOrigin({ dayStart: 'first', isTime: false }).origin).toBeNull();
	});

	it('a time that is not hh:mm falls back to the first sample and says so', () => {
		const r = resolveDayOrigin({ dayStart: 'clock', dayStartTime: '25:00', isTime: false });
		expect(r.origin).toBeNull();
		expect(r.warning).toBe(
			'The day start time "25:00" is not a time of day (hh:mm), so days start at the first sample.'
		);
		expect(parseDayStartTime('7:05')).toBeCloseTo(7 + 5 / 60, 12);
		expect(parseDayStartTime('07:60')).toBeNaN();
	});

	it('local midnight in the column zone, the last one at or before the first sample', () => {
		// 2024-03-30 07:00 UTC is 07:00 GMT: midnight is 7 h before.
		const originMs = Date.UTC(2024, 2, 30, 7);
		const r = resolveDayOrigin({ dayStart: 'midnight', isTime: true, originMs, clock: london });
		expect(r.origin).toBe(-7);
		expect(r.label).toBe('days start at midnight (Europe/London)');
		// In summer (BST, UTC+1) 07:00 UTC is 08:00 local: midnight is 8 h before.
		const summer = Date.UTC(2024, 5, 3, 7);
		expect(
			resolveDayOrigin({ dayStart: 'midnight', isTime: true, originMs: summer, clock: london })
				.origin
		).toBe(-8);
		// Noon after the first sample: the previous day's noon is the first boundary.
		expect(
			resolveDayOrigin({ dayStart: 'noon', isTime: true, originMs, clock: london }).origin
		).toBe(-19);
		// A wall-clock column ("as recorded") is read in UTC and named so.
		const wall = { zone: 'utc', named: 'utc', wall: true, legacy: false };
		expect(
			resolveDayOrigin({ dayStart: 'midnight', isTime: true, originMs, clock: wall }).label
		).toBe('days start at midnight (clock times as recorded)');
	});

	it('a set time inside the skipped hour moves forward, as a typed time does', () => {
		// 31 Mar 2024, Europe/London: 01:00 GMT becomes 02:00 BST. First sample 06:00 BST.
		const originMs = Date.UTC(2024, 2, 31, 5);
		const r = resolveDayOrigin({
			dayStart: 'clock',
			dayStartTime: '01:30',
			isTime: true,
			originMs,
			clock: london
		});
		// 01:30 does not exist; read with the offset before the change it is 01:30 UTC.
		expect(r.origin).toBe(-3.5);
	});

	it('days are elapsed time: after the BST start they begin at 01:00 local, after its end at 23:00', () => {
		const spring = Date.UTC(2024, 2, 30, 0); // midnight GMT, 30 Mar
		const changes = zoneTransitions('Europe/London', spring, spring + 5 * 86400000);
		expect(dayStartDstNote(london, changes, spring, 24)).toBe(
			'Daylight saving began on 31 Mar 2024 in Europe/London. Days are 24 h of elapsed time from the first day start, so days after it start at 01:00 local time.'
		);
		const autumn = Date.UTC(2024, 9, 25, 23); // midnight BST, 26 Oct
		const ch2 = zoneTransitions('Europe/London', autumn, autumn + 5 * 86400000);
		expect(dayStartDstNote(london, ch2, autumn, 24)).toMatch(
			/^Daylight saving ended on 27 Oct 2024 .* start at 23:00 local time\.$/
		);
		expect(dayStartDstNote(london, [], spring, 24)).toBeNull();
	});

	it('the 23 h day of the BST start is not a 23 h day here: every day is 24 h', () => {
		const originMs = Date.UTC(2024, 2, 29, 0); // 29 Mar midnight GMT
		const t = hourly(0, 24 * 5); // hours since originMs
		const y = dayPattern(t);
		const o = resolveDayOrigin({ dayStart: 'midnight', isTime: true, originMs, clock: london });
		const r = computeNPCRA(t, y, { dayOrigin: o.origin, fullDays: true });
		expect(r.days.map((d) => d.hours)).toEqual([24, 24, 24, 24, 24]);
		const rows = dayTableRows(r.days, { originMs, clock: london });
		expect(rows.map((d) => d.start)).toEqual([
			'2024-03-29 00:00',
			'2024-03-30 00:00',
			'2024-03-31 00:00',
			'2024-04-01 01:00',
			'2024-04-02 01:00'
		]);
	});
});

describe('method line and new-node defaults', () => {
	it('names the epoch, windows, day start, full days, the rule, the counts and how days combine', () => {
		expect(
			npcraMethodLine({
				kind: 'npcra',
				epochHours: 1 / 6,
				period: 24,
				mWindow: 10,
				lWindow: 5,
				fullDays: true,
				dayStartLabel: 'days start at midnight (Europe/London)',
				minValidHours: 16,
				minValidDays: 7,
				counts: [{ kept: 12, considered: 14, partial: 2 }],
				version: 'β.83.1'
			})
		).toBe(
			'Nonparametric rest-activity analysis (IS, IV, RA, M10, L5; Witting et al. 1990; Van Someren et al. 1999) on 0.1667 h epochs; period 24 h; M10 and L5 windows of 10 h and 5 h; days start at midnight (Europe/London); full days only (2 partial days left out); days with at least 16 h of valid data kept (12 of 14 days); at least 2 valid days required and 7 recommended (Tonon et al. 2026); values from the 24 h profile averaged across the kept days; missing epochs left out, not imputed; AnCiR β.83.1.'
		);
	});

	it('a saved session line (first sample, no rule) says every day was kept', () => {
		const line = npcraMethodLine({
			kind: 'cfi',
			epochHours: 1,
			period: 24,
			mWindow: 10,
			lWindow: 5,
			fullDays: false,
			dayStartLabel: 'days start at the first sample',
			counts: [{ kept: 7, considered: 7, partial: 0 }]
		});
		expect(line).toMatch(/^Circadian Function Index \(Ortiz-Tudela et al\. 2010\)/);
		expect(line).toContain('days start at the first sample; every day kept (7 of 7 days)');
		expect(line).toContain('averaged across the days;');
	});

	it('new nodes: midnight, 16 h, 7 days', () => {
		expect(NEW_NODE_DAY_ARGS).toEqual({
			dayStart: 'midnight',
			dayStartTime: '00:00',
			minValidHours: 16,
			minValidDays: 7
		});
	});
});
