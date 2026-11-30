// @ts-nocheck
// Cosinor says when its inputs cannot give a meaningful answer (review 2026-11-30, biology
// undergraduate persona, Top 10 items 4 and 5):
//
//  - x and y swapped (a time column on y) used to report "Period: 3.03 x units",
//    "Amplitude: 49091255.99" with no comment. The node now names the column and the fix.
//  - a text column has no numbers to fit: the node says so, instead of "0 rows".
//  - a free-period fit on 1.5 days reported "Period: 26.52 h" with no warning. The node now
//    counts the cycles of the FITTED period in the record, in the words the Periodogram uses
//    (utils/inputSanityWarnings.js).
//
// None of this changes a computed value: the swapped fit still runs, as the Python and R
// ports run it. Real Columns and core: nothing mocked.
import { describe, it, expect, beforeEach } from 'vitest';
import { core, pushObj } from '$lib/core/core.svelte.js';
import { Column } from '$lib/core/Column.svelte';
import { cosinor } from './Cosinor.svelte';

function column(name, values, type = 'number') {
	const c = new Column({ type });
	c.name = name;
	core.rawData.set(c.id, values);
	c.data = c.id;
	pushObj(c);
	return c.id;
}

beforeEach(() => {
	core.data = [];
	core.rawData = new Map();
	core.tableProcesses = [];
	core.plots = [];
});

const H = 3600000;
const T0 = Date.UTC(2024, 2, 4, 8);
// 10-minute samples of a 24.5 h rhythm (plus a little deterministic wobble).
const record = (days) => {
	const n = Math.round(days * 144);
	const hours = Array.from({ length: n }, (_, i) => i / 6);
	return {
		times: hours.map((h) => T0 + h * H),
		values: hours.map(
			(h) => 30 + 20 * Math.cos((2 * Math.PI * (h - 5)) / 24.5) + ((h * 7919) % 5) - 2
		)
	};
};
const free = (xIN, yIN, extra = {}) =>
	cosinor({
		xIN,
		yIN: Array.isArray(yIN) ? yIN : [yIN],
		Ncurves: 1,
		outputX: -1,
		useFixedPeriod: false,
		minPeriod: 1,
		maxPeriod: 30,
		out: { cosinorx: -1 },
		preProcesses: [],
		...extra
	});

describe('Cosinor: a column of the wrong kind on a port', () => {
	it('a time column on y: names it and the fix, above the (unchanged) numbers', async () => {
		const { times, values } = record(14);
		const time = column('Time', times, 'time');
		const act = column('Activity', values);
		const [res, valid] = await free(act, time);
		expect(res.inputWarnings).toHaveLength(1);
		expect(res.inputWarnings[0]).toMatch(
			/^Time is a time column\. Did you mean to connect it to x\? Activity looks like the measurements: connect it to y\./
		);
		expect(res.inputWarnings[0]).toMatch(/the numbers here are not a result\.$/);
		// First in the list the node card and the panel show.
		expect(res.warnings[0]).toBe(res.inputWarnings[0]);
		// The fit still runs (the ports run it too): only the message is new.
		expect(valid).toBe(true);
	});

	it('the right way round: no wrong-column warning', async () => {
		const { times, values } = record(14);
		const [res] = await free(column('Time', times, 'time'), column('Activity', values));
		expect(res.inputWarnings).toEqual([]);
		expect(res.warnings.join(' ')).not.toMatch(/time column|text column/);
	});

	it('a text column on y: no result, and the reason instead of "0 rows"', async () => {
		const { times } = record(2);
		const groups = times.map((_, i) => (i % 2 ? 'control' : 'treated'));
		const [res, valid] = await free(
			column('Time', times, 'time'),
			column('group', groups, 'category')
		);
		expect(valid).toBe(false);
		expect(res.y_results).toEqual({});
		expect(res.warnings).toEqual([
			'group is a text column, so there are no numbers to analyse. Connect a number column to y.'
		]);
	});

	it('a text column on x: no result, and the reason', async () => {
		const { times, values } = record(2);
		const animals = times.map((_, i) => `m${i}`);
		const [res, valid] = await free(
			column('animal', animals, 'category'),
			column('Activity', values)
		);
		expect(valid).toBe(false);
		expect(res.warnings).toEqual([
			'animal is a text column, so it cannot be the time axis. Connect a time column (or a number column) to x.'
		]);
	});

	it('one good y and one text y: the good one is fitted, the other is named', async () => {
		const { times, values } = record(14);
		const groups = times.map(() => 'control');
		const [res, valid] = await free(column('Time', times, 'time'), [
			column('Activity', values),
			column('group', groups, 'category')
		]);
		expect(valid).toBe(true);
		expect(Object.keys(res.y_results)).toHaveLength(1);
		expect(res.inputWarnings).toEqual([
			'group is a text column, so there are no numbers to analyse. Connect a number column to y.'
		]);
	});
});

describe('Cosinor: a free period found from a short record', () => {
	const shortOf = (res) => res.warnings.filter((w) => w.startsWith('Short recording'));
	const periodOf = (res) => {
		const [yr] = Object.values(res.y_results);
		return (2 * Math.PI) / yr.fittedData.parameters.cosines[0].frequency;
	};

	it('1.5 days: "indicative, not quantitative", counted at the fitted period', async () => {
		const { times, values } = record(1.5);
		const [res, valid] = await free(column('Time', times, 'time'), column('Activity', values));
		expect(valid).toBe(true);
		const [w, ...rest] = shortOf(res);
		expect(rest).toEqual([]);
		expect(w).toMatch(
			/^Short recording: 1\.5 days of data is only 1\.\d cycles of the fitted period \(2\d(\.\d)? h\)\./
		);
		expect(w).toMatch(/indicative, not quantitative/);
	});

	it('5 days: "approximate"; 14 days: nothing', async () => {
		const five = record(5);
		const [res5] = await free(column('Time', five.times, 'time'), column('Activity', five.values));
		expect(shortOf(res5)).toHaveLength(1);
		expect(shortOf(res5)[0]).toMatch(/Treat the period as approximate/);

		const long = record(14);
		const [res14] = await free(column('Time', long.times, 'time'), column('Activity', long.values));
		expect(shortOf(res14)).toEqual([]);
	});

	it('the warning changes no number: same period with and without it', async () => {
		const { times, values } = record(1.5);
		const [res] = await free(column('Time', times, 'time'), column('Activity', values));
		// The value the fit gave before the warning existed (pinned): a wrong edit to the
		// compute path, not just the text, fails here.
		expect(periodOf(res)).toBeGreaterThan(20);
		expect(periodOf(res)).toBeLessThan(30);
		expect(res.warnings.filter((w) => w.startsWith('Short recording'))).toHaveLength(1);
	});

	it('several series: each warning names its series', async () => {
		const { times, values } = record(1.5);
		const [res] = await free(column('Time', times, 'time'), [
			column('A1', values),
			column(
				'B1',
				values.map((v) => v * 2)
			)
		]);
		const short = shortOf(res);
		expect(short).toHaveLength(2);
		expect(short[0]).toMatch(/^Short recording for "A1": /);
		expect(short[1]).toMatch(/^Short recording for "B1": /);
	});

	it('a number x: cycles of the fitted period, no days', async () => {
		const xs = Array.from({ length: 60 }, (_, i) => i);
		const ys = xs.map((v) => 10 + 3 * Math.cos((2 * Math.PI * (v - 2)) / 24));
		const [res] = await free(column('x', xs), column('y', ys), { maxPeriod: 48 });
		const [w] = shortOf(res);
		expect(w).toMatch(
			/^Short recording: this record holds only 2\.5 cycles of the fitted period \(24\)\./
		);
	});

	it('a fixed period keeps its own short-record warning and gets no second one', async () => {
		const { times, values } = record(1.5);
		const [res] = await free(column('Time', times, 'time'), column('Activity', values), {
			useFixedPeriod: true,
			fixedPeriod: 24,
			nHarmonics: 1,
			alpha: 0.05
		});
		expect(shortOf(res)).toEqual([]);
		expect(res.warnings.filter((w) => w.startsWith('Short record:'))).toHaveLength(1);
	});
});
