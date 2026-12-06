// When the valid-day rule refuses EVERY series, Nonparametric RA and Circadian Function Index
// say so in one headline notice (first in the node's warnings, which the app shows on the node
// and in its panel, and run_table_process returns), not only in one line per series that is
// easy to miss among many. Non-blocking: the node still runs. Exemplar study 07 (per-day
// columns under the 16 h / 7 day defaults) gave blank outputs and an unexplained invalid
// Group Comparison downstream.
import { beforeAll, describe, expect, it } from 'vitest';
import { AncirSession, ensureRegistry } from '../src/engine/session.js';

beforeAll(async () => {
	await ensureRegistry();
});

const HEADLINE = /^No series has a result: all \d+ have fewer valid days/;

/** One column per day of a 24 h record (the per-day layout of study 07), plus a 3-day one. */
function session(tag) {
	const s = new AncirSession(`npcra-refused-${tag}`);
	const t = Array.from({ length: 72 * 2 }, (_, i) => i * 0.5);
	const day = (k) =>
		t.map((h) => (h < 24 ? 10 + k + 5 * Math.cos((2 * Math.PI * (h - 14)) / 24) : null));
	const cols = s.importColumns([
		{ name: 't', values: t },
		{ name: 'day0', values: day(0) },
		{ name: 'day1', values: day(1) },
		{ name: 'three_days', values: t.map((h) => 10 + 5 * Math.cos((2 * Math.PI * (h - 14)) / 24)) }
	]);
	return { s, x: cols[0].id, days: [cols[1].id, cols[2].id], full: cols[3].id };
}

describe.each(['NonparametricRA', 'CircadianFunctionIndex'])('%s, every series refused', (node) => {
	it('leads its warnings with one headline and still runs', async () => {
		const { s, x, days } = session(`${node}-all`);
		const res = await s.runTableProcess(node, { xIN: x, yIN: days, minValidHours: 16 });
		expect(res.error).toBeUndefined();
		expect(res.warnings[0]).toMatch(HEADLINE);
		expect(res.warnings[0]).toMatch(/all 2 have/);
		expect(res.warnings[0]).toMatch(/Min valid hours per day/);
		// Each series' own reason is still there.
		expect(res.warnings.filter((w) => /left blank/.test(w))).toHaveLength(2);
	});

	it('says nothing of the kind when one series has a result', async () => {
		const { s, x, days, full } = session(`${node}-some`);
		const res = await s.runTableProcess(node, { xIN: x, yIN: [...days, full], minValidHours: 16 });
		expect(res.warnings.some((w) => HEADLINE.test(w))).toBe(false);
	});
});
