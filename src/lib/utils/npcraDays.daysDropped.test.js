// Days left out of a computed Nonparametric RA / CFI result are reported (study 37,
// 2026-12-03): a new node drops days under 16 h, and a script that left the rule at its
// default got IS 0.402 instead of 0.320 with nothing said.
import { describe, it, expect } from 'vitest';
import { computeNPCRA } from './npcra.js';
import {
	allSeriesRefusedNotice,
	daysDroppedNotice,
	NEW_NODE_DAY_ARGS,
	npcraRefuseBelowDays
} from './npcraDays.js';

/** Hourly 12:12 record from `start` h for `hours` h. */
function rec(start, hours) {
	const t = Array.from({ length: hours }, (_, k) => start + k);
	const y = t.map((v) => (((v % 24) + 24) % 24 < 12 ? 50 + (v % 7) : 5 + (v % 3)));
	return { t, y };
}

describe('daysDroppedNotice', () => {
	const opts = { ...NEW_NODE_DAY_ARGS, dayOrigin: 0, fullDays: true };
	const run = (t, y) =>
		computeNPCRA(t, y, {
			...opts,
			minValidDays: npcraRefuseBelowDays(opts.minValidHours, opts.minValidDays)
		});

	it('names partial days and days under the valid-hours rule, with the kept count', () => {
		// 16:45 on day 0 to 11:00 on day 8: partial first and last days, 7 whole days kept.
		const { t, y } = rec(16, 8 * 24 - 5);
		const res = run(t, y);
		const w = daysDroppedNotice('act', res, opts);
		expect(w).toBe(
			'"act": 2 of 9 days left out (2 partial (full days only)). IS, IV, RA, M10 and L5 rest on the 7 kept days.'
		);
		// Blank a day to under 16 h.
		const y2 = y.map((v, i) => (t[i] >= 48 && t[i] < 58 ? null : v));
		const w2 = daysDroppedNotice('act', run(t, y2), opts);
		expect(w2).toContain('1 with less than 16 h of data');
		expect(w2).toContain('rest on the 6 kept days');
	});

	it('is null when every day is kept, and for a refused result', () => {
		const { t, y } = rec(0, 7 * 24);
		expect(daysDroppedNotice('act', run(t, y), opts)).toBeNull();
		const short = rec(5, 30);
		const r = run(short.t, short.y);
		expect(r.refused).toBe(true);
		expect(daysDroppedNotice('act', r, opts)).toBeNull();
	});
});

describe('allSeriesRefusedNotice', () => {
	it('is null unless every one of two or more series was refused', () => {
		expect(allSeriesRefusedNotice([], {})).toBeNull();
		expect(allSeriesRefusedNotice([{ refused: true }], {})).toBeNull();
		expect(allSeriesRefusedNotice([{ refused: true }, { refused: false }], {})).toBeNull();
	});
	it('names the count and the rule, and the fix that applies', () => {
		const withHours = allSeriesRefusedNotice([{ refused: true }, { refused: true }, null], {
			minValidHours: 16
		});
		expect(withHours).toMatch(/all 2 have fewer valid days than the at least 2 days with 16 h/);
		expect(withHours).toMatch(/Lower "Min valid hours per day"/);
		const noHours = allSeriesRefusedNotice([{ refused: true }, { refused: true }], {});
		expect(noHours).toMatch(/at least 2 days needed/);
		expect(noHours).toMatch(/Use longer recordings\.$/);
	});
});
