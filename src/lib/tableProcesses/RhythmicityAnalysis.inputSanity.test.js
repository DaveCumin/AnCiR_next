// Rhythmicity Analysis says what is wrong with its inputs (review 2026-11-30, biology
// undergraduate persona, items 4 and 5): a short record under the peak, a time column on y,
// text columns. The texts are utils/inputSanityWarnings.js's; the periodogram is the real one.
// Nothing computed changes: the stats of a warned series are the ones it reported before.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockColumns, rawDataStore, coreMock } = vi.hoisted(() => {
	const rawDataStore = new Map();
	return {
		mockColumns: {},
		rawDataStore,
		coreMock: () => ({
			core: {
				rawData: {
					set: (k, v) => rawDataStore.set(k, v),
					get: (k) => rawDataStore.get(k),
					has: (k) => rawDataStore.has(k),
					delete: (k) => rawDataStore.delete(k)
				}
			},
			appConsts: { processMap: new Map() },
			pushObj: () => {}
		})
	};
});
vi.mock('$lib/core/core.svelte', coreMock);
vi.mock('$lib/core/core.svelte.js', coreMock);
vi.mock('$lib/core/Column.svelte', () => ({
	Column: class {},
	getColumnById: (id) => mockColumns[id],
	removeColumn: vi.fn()
}));
vi.mock('$lib/components/inputs/NumberWithUnits.svelte', () => ({ default: {} }));
vi.mock('$lib/components/inputs/ColumnSelector.svelte', () => ({ default: {} }));
vi.mock('$lib/components/inputs/AttributeSelect.svelte', () => ({ default: {} }));
vi.mock('$lib/components/inputs/StoreValueButton.svelte', () => ({ default: {} }));
vi.mock('$lib/components/LoadingSpinner.svelte', () => ({ default: {} }));
vi.mock('$lib/components/plotbits/helpers/save.svelte.js', () => ({
	showNodeResultTable: vi.fn(),
	saveStaticDataAsCSV: vi.fn()
}));

import { rhythmicityanalysis, periodogramShortRecordNote } from './RhythmicityAnalysis.svelte';

beforeEach(() => {
	Object.keys(mockColumns).forEach((k) => delete mockColumns[k]);
	rawDataStore.clear();
});

const args = {
	xIN: 1,
	yIN: [2],
	analysis: 'periodogram',
	pgMethod: 'Lomb-Scargle',
	periodMin: 20,
	periodMax: 28,
	periodStep: 0.1,
	pgBinSize: 1,
	pgAlpha: 0.05,
	out: {},
	preProcesses: []
};

/** Hourly samples for `days` days: a time column (hours since start) and a 24 h rhythm. */
function record(days, { noise = true } = {}) {
	const t = Array.from({ length: 24 * days }, (_, i) => i);
	const y = t.map(
		(h) => 100 + 50 * Math.cos((2 * Math.PI * h) / 24) + (noise ? 5 * Math.sin(h * 1.7) : 0)
	);
	mockColumns[1] = { type: 'time', name: 'Time', hoursSinceStart: t, getData: () => t };
	mockColumns[2] = { type: 'number', name: 'Activity', getData: () => y };
	return { t, y };
}

describe('Rhythmicity Analysis: short record', () => {
	it('1.5 days: indicative, on the series and on the node', async () => {
		record(1.5);
		const [result, valid] = await rhythmicityanalysis({ ...args });
		expect(valid).toBe(true);
		const r = result.y_results[2];
		expect(Number.isFinite(r.stats.peak_period)).toBe(true);
		expect(r.warnings).toHaveLength(1);
		expect(r.warnings[0]).toMatch(
			/^Short recording: 1\.5 days of data is only 1\.\d cycles of the peak period \(\d+(\.\d)? h\)\. With fewer than 3 cycles the period should be read as indicative, not quantitative, and a small p-value does not make it accurate\. Record at least 7 cycles for a period you can report\.$/
		);
		// The node's badge (tp.warnings) carries the same sentence.
		expect(result.warnings).toEqual(r.warnings);
	});

	it('5 days: approximate; 8 days: nothing', async () => {
		record(5);
		let [result] = await rhythmicityanalysis({ ...args });
		expect(result.y_results[2].warnings).toHaveLength(1);
		expect(result.y_results[2].warnings[0]).toMatch(
			/^Short recording: 5 days of data is \d(\.\d)? cycles of the peak period \(2\d(\.\d)? h\)\. Treat the period as approximate: estimates settle at about 7 cycles or more\.$/
		);
		record(8);
		[result] = await rhythmicityanalysis({ ...args });
		expect(result.y_results[2].warnings).toEqual([]);
		expect(result.warnings).toEqual([]);
	});

	it('every periodogram method warns under 3 cycles; Enright without the p-value clause', async () => {
		for (const pgMethod of ['Lomb-Scargle', 'Chi-squared', 'Enright']) {
			record(2);
			const [result] = await rhythmicityanalysis({ ...args, pgMethod });
			const w = result.y_results[2].warnings;
			expect(w, pgMethod).toHaveLength(1);
			expect(w[0], pgMethod).toMatch(/^Short recording: 2 days of data is only/);
			expect(/p-value/.test(w[0]), pgMethod).toBe(pgMethod !== 'Enright');
		}
	});

	it('chi-squared from 3 to 7 cycles keeps its own warning and adds no second one', async () => {
		record(5);
		const [result] = await rhythmicityanalysis({ ...args, pgMethod: 'Chi-squared' });
		const r = result.y_results[2];
		expect(r.notice).toMatch(/^With only 5 days of data .*chi-squared test is very conservative/);
		expect(r.warnings).toEqual([]);
		// Both reach the badge, the notice first.
		expect(result.warnings).toEqual([r.notice]);
		expect(
			periodogramShortRecordNote({
				length: 120,
				peakPeriod: 24,
				method: 'Chi-squared',
				hours: true
			})
		).toBe('');
		expect(
			periodogramShortRecordNote({ length: 48, peakPeriod: 24, method: 'Chi-squared', hours: true })
		).toMatch(/^Short recording: 2 days/);
	});

	it('a number x counts cycles without days or hours', async () => {
		const { t } = record(2);
		mockColumns[1] = { type: 'number', name: 'hours', getData: () => t };
		const [result] = await rhythmicityanalysis({ ...args });
		expect(result.y_results[2].warnings[0]).toMatch(
			/^Short recording: this record holds only 2 cycles of the peak period \(2\d(\.\d)?\)\./
		);
	});

	it('does not change what is computed', async () => {
		record(1.5);
		const [short] = await rhythmicityanalysis({ ...args });
		const { t, y } = record(1.5);
		// The same data through columns with no type (so no checks apply): the same numbers.
		mockColumns[1] = { type: 'time', hoursSinceStart: t, getData: () => t };
		mockColumns[2] = { getData: () => y };
		const [plain] = await rhythmicityanalysis({ ...args });
		expect(short.y_results[2].stats).toEqual(plain.y_results[2].stats);
		expect(short.y_results[2].outputs).toEqual(plain.y_results[2].outputs);
	});
});

describe('Rhythmicity Analysis: the wrong kind of column', () => {
	it('time on y, a number on x: computed as before, with the wiring question', async () => {
		const { t, y } = record(14);
		const ms = t.map((h) => 1.7e12 + h * 3600000);
		mockColumns[1] = { type: 'number', name: 'Activity', getData: () => y };
		mockColumns[2] = { type: 'time', name: 'Time', hoursSinceStart: t, getData: () => ms };
		const [result, valid] = await rhythmicityanalysis({ ...args });
		expect(valid).toBe(true);
		const r = result.y_results[2];
		expect(r.outputs.period.length).toBeGreaterThan(0);
		expect(r.warnings).toEqual([
			'Time is a time column. Did you mean to connect it to x? Activity looks like the ' +
				'measurements: connect it to y. As wired, the clock times are being analysed as if ' +
				'they were measurements, so the numbers here are not a result.'
		]);
		expect(result.warnings).toEqual(r.warnings);
	});

	it('two text columns: no result, nothing written, and the reason', async () => {
		mockColumns[1] = { type: 'category', name: 'animal', getData: () => ['m1', 'm2', 'm3', 'm4'] };
		mockColumns[2] = { type: 'category', name: 'group', getData: () => ['a', 'a', 'b', 'b'] };
		mockColumns[60] = { data: 60, type: 'number' };
		const [result, valid] = await rhythmicityanalysis({ ...args, out: { '2_period': 60 } });
		expect(valid).toBe(false);
		expect(result.y_results[2]).toBeUndefined();
		expect(rawDataStore.has(60)).toBe(false);
		expect(result.y_notes[2]).toEqual([
			'animal and group are text columns, so there are no numbers to analyse. Connect a ' +
				'time column to x and a number column to y.'
		]);
		expect(result.warnings).toEqual([`No result: ${result.y_notes[2][0]}`]);
	});

	it('one good y and one text y: the good one is analysed, the other says why not', async () => {
		record(10);
		mockColumns[3] = { type: 'category', name: 'group', getData: () => ['a', 'b'] };
		const [result, valid] = await rhythmicityanalysis({ ...args, yIN: [2, 3] });
		expect(valid).toBe(true);
		expect(result.y_results[2].warnings).toEqual([]);
		expect(result.y_results[3]).toBeUndefined();
		expect(result.y_notes[3][0]).toMatch(/^group is a text column, so there are no numbers/);
		// Named by y when there are several.
		expect(result.warnings).toEqual([`group: No result: ${result.y_notes[3][0]}`]);
	});

	it('a number column with no usable rows says so', async () => {
		const { t } = record(3);
		mockColumns[2] = { type: 'number', name: 'Activity', getData: () => t.map(() => null) };
		const [result, valid] = await rhythmicityanalysis({ ...args });
		expect(valid).toBe(false);
		expect(result.y_notes[2]).toEqual([
			'No rows have a number in both x and y, so there is nothing to analyse. Check the two columns in a Table.'
		]);
	});

	it('a flat y has no peak, says why, and gets no short-record talk', async () => {
		const { t } = record(2);
		mockColumns[2] = { type: 'number', name: 'Activity', getData: () => t.map(() => 5) };
		const [result] = await rhythmicityanalysis({ ...args });
		const r = result.y_results[2];
		expect(r.stats.peak_period).toBeNaN();
		expect(r.warnings).toEqual([
			'Activity has the same value (5) in every row, so there is no rhythm to find.'
		]);
	});
});

describe('Rhythmicity Analysis: peak at the edge of the period range', () => {
	const EDGE =
		/^The peak \((\d+(\.\d+)?) h\) is at the edge of the period range searched \(25 to 30 h\), so the true peak may lie outside it\. Widen the range\.$/;

	it('a 24 h rhythm searched from 25 to 30 h: the note, for every method', async () => {
		for (const pgMethod of ['Lomb-Scargle', 'Chi-squared', 'Enright']) {
			record(10);
			const [result] = await rhythmicityanalysis({
				...args,
				pgMethod,
				periodMin: 25,
				periodMax: 30,
				periodStep: 0.5
			});
			const r = result.y_results[2];
			expect(r.stats.peak_period, pgMethod).toBe(25);
			expect(r.warnings, pgMethod).toHaveLength(1);
			expect(r.warnings[0], pgMethod).toMatch(EDGE);
			expect(result.warnings, pgMethod).toContain(r.warnings[0]);
		}
	});

	it('the same record searched from 20 to 28 h has its peak inside: no note', async () => {
		record(10);
		const [result] = await rhythmicityanalysis({ ...args });
		expect(result.y_results[2].stats.peak_period).toBeCloseTo(24, 0);
		expect(result.y_results[2].warnings).toEqual([]);
	});

	it('changes no number: the stats are the ones the periodogram gives', async () => {
		record(10);
		const edge = { ...args, periodMin: 25, periodMax: 30, periodStep: 0.5 };
		const [a] = await rhythmicityanalysis({ ...edge });
		const [b] = await rhythmicityanalysis({ ...edge });
		expect(a.y_results[2].stats).toEqual(b.y_results[2].stats);
		expect(a.y_results[2].outputs.period[0]).toBe(25);
		expect(a.y_results[2].outputs.period.at(-1)).toBe(30);
	});

	it('not beside a time column on y, whose peak means nothing', async () => {
		const { t } = record(10);
		mockColumns[2] = { type: 'time', name: 'Clock', getData: () => t };
		const [result] = await rhythmicityanalysis({ ...args, periodMin: 25, periodMax: 30 });
		const w = result.y_results[2]?.warnings ?? [];
		expect(w.some((x) => /edge of the period range/.test(x))).toBe(false);
	});
});
