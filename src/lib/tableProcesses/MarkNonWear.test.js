import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockColumns = {};
vi.mock('$lib/core/core.svelte', () => ({
	core: { rawData: new Map(), tableProcesses: [], storedValues: {} }
}));
vi.mock('$lib/core/Column.svelte', () => ({
	getColumnById: (id) => mockColumns[id],
	Column: class {}
}));
vi.mock('$lib/core/columnLabels.js', () => ({
	displayNameById: (id, fb) => mockColumns[id]?.name ?? fb,
	columnNamer: () => null
}));
// Clock zone of the x column: UTC unless a test says otherwise.
let mockZone = 'utc';
vi.mock('$lib/core/columnTimeZone.js', () => ({
	columnClock: () => ({ zone: mockZone, named: mockZone, wall: true, legacy: false }),
	clockCacheKey: () => mockZone,
	clockDstChanges: () => []
}));
vi.mock('$lib/components/inputs/ColumnSelector.svelte', () => ({ default: {} }));

import {
	marknonwear,
	evaluateNonWear,
	nonWearMethodLine,
	nonWearSummary,
	nonWearRuleText
} from './MarkNonWear.svelte';
import { core } from '$lib/core/core.svelte';

const H = 3600000;
const T0 = Date.UTC(2024, 0, 1, 0, 0); // a Monday, midnight UTC

beforeEach(() => {
	Object.keys(mockColumns).forEach((k) => delete mockColumns[k]);
	core.rawData.clear();
	mockZone = 'utc';
});

const timeCol = (ms) => ({ type: 'time', name: 'time', getData: () => ms });
const numCol = (data, name = 'y') => ({ type: 'number', name, getData: () => data });
const outCol = () => ({ type: 'number', data: -1 });

/** 10-minute samples for `days` days; activity 5, with zeros at [from, to) (sample index). */
function record(days, zeroRanges = []) {
	const n = days * 144;
	const t = Array.from({ length: n }, (_, i) => T0 + i * 10 * 60000);
	const y = Array.from({ length: n }, (_, i) =>
		zeroRanges.some(([a, b]) => i >= a && i < b) ? 0 : 5
	);
	return { t, y };
}

const baseArgs = (o = {}) => ({
	xIN: 0,
	yIN: [1],
	threshold: 0,
	minRunMinutes: 60,
	spikeMinutes: 0,
	spikeWindowMinutes: 0,
	out: { nwday: -1 },
	...o
});

describe('evaluateNonWear', () => {
	it('is invalid without x or y', () => {
		expect(marknonwear(baseArgs({ xIN: -1 }))[1]).toBe(false);
		mockColumns[0] = timeCol([T0, T0 + H]);
		expect(marknonwear(baseArgs({ yIN: [] }))[1]).toBe(false);
	});

	it('marks a 3 h off-wrist episode and reports it per calendar day', () => {
		// 2 days; zeros from 22:00 on day 1 to 01:00 on day 2 (samples 132 to 150).
		const { t, y } = record(2, [[132, 150]]);
		mockColumns[0] = timeCol(t);
		mockColumns[1] = numCol(y, 'activity');
		const [res, valid] = marknonwear(baseArgs());
		expect(valid).toBe(true);
		expect(res.epoch).toBe(10);
		const r = res.perY[1];
		expect(r.runs).toEqual([{ start: 132, end: 149 }]);
		expect(r.offH).toBe(3);
		expect(r.dataH).toBe(48);
		expect(r.pct).toBeCloseTo(6.25, 10);
		expect(res.dayOut).toEqual([T0, T0 + 24 * H]);
		expect(r.daily.dataH).toEqual([24, 24]);
		expect(r.daily.offH).toEqual([2, 1]);
		expect(r.daily.wornH).toEqual([22, 23]);
		expect(r.daily.pctWorn[0]).toBeCloseTo((22 / 24) * 100, 10);
		expect(nonWearSummary(r)).toBe('Marked 3.0 h of 48.0 h as non-wear (6.3%) in 1 run.');
		// No warnings: regular, epoch below the minimum run, share under 10%.
		expect(res.warnings).toEqual([]);
	});

	it('takes calendar days in the x column clock zone', () => {
		mockZone = '+12:00';
		const { t, y } = record(1);
		mockColumns[0] = timeCol(t);
		mockColumns[1] = numCol(y);
		const res = evaluateNonWear(baseArgs());
		// 00:00 UTC is 12:00 at +12:00: the record covers two local days, split at 12:00 UTC.
		expect(res.dayOut).toEqual([T0 - 12 * H, T0 + 12 * H]);
		expect(res.perY[1].daily.dataH).toEqual([12, 12]);
	});

	it('reads a number x as hours and labels each day by its start hour', () => {
		const x = Array.from({ length: 60 }, (_, i) => i); // hourly, 0 to 59 h
		const y = x.map((h) => (h >= 30 && h < 34 ? 0 : 3));
		mockColumns[0] = numCol(x, 'hours');
		mockColumns[1] = numCol(y);
		const res = evaluateNonWear(baseArgs({ minRunMinutes: 120 }));
		expect(res.epoch).toBe(60);
		expect(res.dayOut).toEqual([0, 24, 48]);
		expect(res.perY[1].daily.offH).toEqual([0, 4, 0]);
		expect(res.perY[1].daily.dataH).toEqual([24, 24, 12]);
	});

	it('Day starts at: noon, a set time and the first sample move the day boundaries', () => {
		// 2 days from midnight; zeros 22:00 to 01:00 (samples 132 to 150).
		const { t, y } = record(2, [[132, 150]]);
		mockColumns[0] = timeCol(t);
		mockColumns[1] = numCol(y);
		const noon = evaluateNonWear(baseArgs({ dayStart: 'noon' }));
		// The last noon at or before the first sample is the day before.
		expect(noon.dayOut).toEqual([T0 - 12 * H, T0 + 12 * H, T0 + 36 * H]);
		expect(noon.perY[1].daily.dataH).toEqual([12, 24, 12]);
		// The whole 3 h episode falls in the noon-to-noon day.
		expect(noon.perY[1].daily.offH).toEqual([0, 3, 0]);
		const at = evaluateNonWear(baseArgs({ dayStart: 'clock', dayStartTime: '23:30' }));
		expect(at.dayOut[0]).toBe(T0 - 30 * 60000);
		// 23:30 to 23:30 days split the episode at 23:30: 1.5 h each side.
		expect(at.perY[1].daily.offH).toEqual([1.5, 1.5, 0]);
		// From 00:30: days start at the first sample.
		mockColumns[0] = timeCol(t.slice(3));
		mockColumns[1] = numCol(y.slice(3));
		const first = evaluateNonWear(baseArgs({ dayStart: 'first' }));
		expect(first.dayOut[0]).toBe(T0 + 30 * 60000);
		expect(first.perY[1].daily.dataH[0]).toBe(24);
	});

	it('days are 24 h of elapsed time across a daylight-saving change, as Nonparametric RA', () => {
		// Europe/London, hourly from 30 Mar 2024 00:00 GMT for 3 days; BST starts on 31 Mar.
		mockZone = 'Europe/London';
		const t0 = Date.UTC(2024, 2, 30, 0);
		const t = Array.from({ length: 72 }, (_, i) => t0 + i * H);
		mockColumns[0] = timeCol(t);
		mockColumns[1] = numCol(t.map(() => 5));
		const res = evaluateNonWear(baseArgs());
		// No 23 h day: the third day starts at 01:00 BST (00:00 UTC), not at local midnight.
		expect(res.dayOut).toEqual([t0, t0 + 24 * H, t0 + 48 * H]);
		expect(res.perY[1].daily.dataH).toEqual([24, 24, 24]);
	});

	it('a number x: noon is x = 12 h, and each day is labelled by the x it starts at', () => {
		const x = Array.from({ length: 60 }, (_, i) => i);
		mockColumns[0] = numCol(x, 'hours');
		mockColumns[1] = numCol(x.map((h) => (h >= 30 && h < 34 ? 0 : 3)));
		const res = evaluateNonWear(baseArgs({ minRunMinutes: 120, dayStart: 'noon' }));
		expect(res.dayOut).toEqual([-12, 12, 36]);
		expect(res.perY[1].daily.dataH).toEqual([12, 24, 24]);
		expect(res.perY[1].daily.offH).toEqual([0, 4, 0]);
		expect(nonWearMethodLine(res, baseArgs(), 'v')).toContain(
			'days start at x = 12 h (x has no clock time).'
		);
	});

	it('handles several series, each with its own runs', () => {
		const { t, y } = record(1, [[10, 20]]);
		const y2 = y.map((v, i) => (i >= 50 && i < 53 ? 0 : v)); // only 30 min: not marked
		mockColumns[0] = timeCol(t);
		mockColumns[1] = numCol(y, 'A');
		mockColumns[2] = numCol(y2, 'B');
		const res = evaluateNonWear(baseArgs({ yIN: [1, 2] }));
		expect(res.perY[1].nRuns).toBe(1);
		expect(res.perY[2].nRuns).toBe(1);
		expect(res.perY[2].runs).toEqual([{ start: 10, end: 19 }]);
		const line = nonWearMethodLine(res, baseArgs(), 'β.0');
		expect(line).toContain('(over 2 series)');
		expect(line).toContain('in 2 runs');
	});

	it('skips a series whose length differs from the time column, with a warning', () => {
		const { t, y } = record(1);
		mockColumns[0] = timeCol(t);
		mockColumns[1] = numCol(y.slice(1), 'short');
		const [res, valid] = marknonwear(baseArgs());
		expect(valid).toBe(false);
		expect(res.warnings[0]).toMatch(/short has 143 rows and the time column 144/);
	});

	it('warns on irregular time, an epoch as long as the run, a too-short spike tolerance and a large share', () => {
		const t = [0, 1, 2, 3, 4, 6, 7, 8].map((h) => T0 + h * H);
		const y = [5, 0, 0, 0, 0, 5, 5, 5];
		mockColumns[0] = timeCol(t);
		mockColumns[1] = numCol(y, 'act');
		const res = evaluateNonWear(baseArgs({ spikeMinutes: 30 }));
		expect(res.epoch).toBe(60);
		const text = res.warnings.join('\n');
		expect(text).toMatch(/not regular: 1 of 7 time steps/);
		expect(text).toMatch(/epoch \(60 min\) is as long as the minimum run \(60 min\)/);
		expect(text).toMatch(/shorter than one epoch/);
		expect(text).toMatch(/act: 50\.0% of the data were marked/);
	});

	it('writes every output column when wired', () => {
		const { t, y } = record(1, [[0, 12]]);
		mockColumns[0] = timeCol(t);
		mockColumns[1] = numCol(y);
		const ids = { nwday: 90, nwclean_1: 91, nwwear_1: 92, nwdata_1: 93, nwworn_1: 94 };
		ids.nwoff_1 = 95;
		ids.nwpct_1 = 96;
		for (const id of Object.values(ids)) mockColumns[id] = outCol();
		marknonwear(baseArgs({ out: ids }));
		expect(core.rawData.get(90)).toEqual([T0]);
		expect(mockColumns[90].type).toBe('time');
		expect(core.rawData.get(91).slice(0, 13)).toEqual([...Array(12).fill(null), 5]);
		expect(core.rawData.get(92).slice(10, 14)).toEqual([0, 0, 1, 1]);
		expect(core.rawData.get(93)).toEqual([24]);
		expect(core.rawData.get(95)).toEqual([2]);
		expect(core.rawData.get(96)[0]).toBeCloseTo((22 / 24) * 100, 10);
	});
});

describe('rule text and method line', () => {
	it('names every part of the rule', () => {
		expect(nonWearRuleText(baseArgs())).toBe(
			'runs of at least 60 min at or below 0 count as non-wear; no spikes allowed'
		);
		expect(
			nonWearRuleText(baseArgs({ minRunMinutes: 90, spikeMinutes: 2, spikeWindowMinutes: 30 }))
		).toBe(
			'runs of at least 90 min at or below 0 count as non-wear; spikes above 0 of up to 2 min are allowed inside a run when at least 30 min at or below 0 lies on each side'
		);
	});
	it('gives a method line with the version, the epoch and the exclusion strategy', () => {
		const { t, y } = record(2, [[132, 150]]);
		mockColumns[0] = timeCol(t);
		mockColumns[1] = numCol(y);
		const res = evaluateNonWear(baseArgs());
		expect(nonWearMethodLine(res, baseArgs(), 'β.83.1')).toBe(
			'Non-wear was marked with the Mark Non-wear node of AnCiR (version β.83.1): runs of at least 60 min at or below 0 count as non-wear; no spikes allowed. The epoch was 10 min, the median sampling interval. Non-wear was set to missing and excluded; existing missing values were left missing and no values were imputed. Of 48.0 h of data, 3.0 h (6.3%) were marked as non-wear in 1 run. Wear per day was counted on 24 h days; days start at midnight (clock times as recorded).'
		);
	});
});
