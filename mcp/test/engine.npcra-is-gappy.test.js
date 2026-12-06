// Interdaily stability on gappy data (TODO C1): the non-wear demo with two off-wrist nights,
// cleaned by Mark Non-wear, gave IS 1.016. IS is the between-hour sum of squares over the total
// one, so it cannot exceed 1 when each hour is weighted by the epochs it holds (npcra.js, EMPTY
// EPOCHS).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { AncirSession, ensureRegistry } from '../src/engine/session.js';

beforeAll(async () => {
	await ensureRegistry();
});

const CSV = join(
	import.meta.dirname,
	'..',
	'..',
	'static',
	'sessions',
	'demos',
	'non-wear-in-actigraphy.csv'
);

/** The demo's 14 days of 10-min activity, plus a second off-wrist night (day 6, 22:00 to 06:00). */
function demoWithTwoNights() {
	const rows = readFileSync(CSV, 'utf8').trim().split('\n').slice(1);
	const time = [];
	const act = [];
	for (const r of rows) {
		const [t, a] = r.split(',');
		time.push(Number(t));
		act.push(Number(a));
	}
	for (let i = 5 * 144 + 132; i < 6 * 144 + 36; i++) act[i] = 0;
	return { time, act };
}

describe('Nonparametric RA, IS on the non-wear demo with two off-wrist nights', () => {
	it('stays within 0..1 after Mark Non-wear blanks both nights', async () => {
		const s = new AncirSession('npcra-is-gappy');
		const { time, act } = demoWithTwoNights();
		const [t, a] = s.importColumns([
			{ name: 'time', type: 'time', values: time },
			{ name: 'activity', values: act }
		]);
		const nw = await s.runTableProcess('MarkNonWear', {
			xIN: t.id,
			yIN: [a.id],
			threshold: 0,
			minRunMinutes: 60
		});
		const clean = nw.outputs.find((o) => o.key === `nwclean_${a.id}`);
		const res = await s.runTableProcess('NonparametricRA', {
			xIN: t.id,
			yIN: [clean.columnId],
			epochHours: 1,
			period: 24,
			fullDays: true
		});
		const IS = res.outputs.find((o) => o.key === 'IS').preview[0];
		// 1.016 before the fix (every hour of the day weighted by n/p epochs although the
		// blanked nights left the night hours with fewer); 0.978 with each hour weighted by
		// the epochs it holds.
		expect(IS).toBeGreaterThan(0);
		expect(IS).toBeLessThanOrEqual(1);
		expect(IS).toBeCloseTo(0.9782, 4);
	});
});
