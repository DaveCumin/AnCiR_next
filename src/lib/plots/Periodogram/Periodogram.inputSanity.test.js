// The Periodogram plot says what is wrong with its inputs (review 2026-11-30, biology
// undergraduate persona, items 4 and 5): a short record under the peak (every method), a time
// column on y, text columns, and why an empty plot is empty. Texts: utils/inputSanityWarnings.js.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { Periodogramclass } from './Periodogram.svelte';
import { seriesInputKindProblems } from '$lib/plots/seriesHealth.js';

const col = (type, name, data = []) => ({ type, name, getData: () => data });

function plotWith(x, y, { width = 500 } = {}) {
	const plot = new Periodogramclass({ width, height: 250, id: 1 }, null);
	plot.addData({ x: { refId: 0 }, y: { refId: 1 } });
	const d = plot.data[0];
	Object.defineProperty(d, 'x', { value: x, configurable: true });
	Object.defineProperty(d, 'y', { value: y, configurable: true });
	return { plot, d };
}

const hourly = (days) => Array.from({ length: 24 * days }, (_, i) => i);
const wave = (t) =>
	t.map((h) => 100 + 50 * Math.cos((2 * Math.PI * h) / 24) + 5 * Math.sin(h * 1.7));

/** Run the series' calculation to the end (the debounce and the zero-delay start). */
function compute(d, x, y, method = 'Lomb-Scargle', min = 1) {
	d.method = method;
	d.parentPlot.periodlimsIN = [min, 30];
	d.triggerCalculation(
		x,
		y,
		1,
		method,
		0.05,
		0.25,
		min,
		30,
		`x${x.length}`,
		`y${y.length}${method}`
	);
	vi.runAllTimers();
}

describe('Periodogram plot: short record', () => {
	afterEach(() => vi.useRealTimers());

	it('1.5 days: indicative, counted at the peak, for every method', () => {
		vi.useFakeTimers();
		for (const method of ['Lomb-Scargle', 'Chi-squared', 'Enright']) {
			const { d } = plotWith(col('time', 'Time'), col('number', 'Activity'));
			const x = hourly(1.5);
			// Circadian range only, so the peak is the daily one and not a short harmonic.
			compute(d, x, wave(x), method, 18);
			expect(d.peak, method).not.toBe(null);
			expect(d.shortRecordNote, method).toMatch(
				/^Short recording: 1\.5 days of data is only \d(\.\d)? cycles of the peak period \(\d+(\.\d)? h\)\. With fewer than 3 cycles the period should be read as indicative, not quantitative/
			);
			expect(/p-value/.test(d.shortRecordNote), method).toBe(method !== 'Enright');
		}
	});

	it('5 days: approximate for Lomb-Scargle and Enright; chi-squared keeps its own warning only', () => {
		vi.useFakeTimers();
		const x = hourly(5);
		for (const method of ['Lomb-Scargle', 'Enright']) {
			const { d } = plotWith(col('time', 'Time'), col('number', 'Activity'));
			compute(d, x, wave(x), method);
			expect(d.shortRecordNote, method).toMatch(
				/^Short recording: 5 days of data is \d(\.\d)? cycles of the peak period .*Treat the period as approximate/
			);
		}
		const { d } = plotWith(col('time', 'Time'), col('number', 'Activity'));
		compute(d, x, wave(x), 'Chi-squared');
		expect(d.shortRecordNote).toBe('');
		expect(d.dataWarnings.some((w) => /chi-squared test is very conservative/.test(w))).toBe(true);
	});

	it('10 days: nothing; a number x counts cycles without days', () => {
		vi.useFakeTimers();
		let { d } = plotWith(col('time', 'Time'), col('number', 'Activity'));
		let x = hourly(10);
		compute(d, x, wave(x));
		expect(d.shortRecordNote).toBe('');
		({ d } = plotWith(col('number', 'hours'), col('number', 'Activity')));
		x = hourly(2);
		compute(d, x, wave(x));
		expect(d.shortRecordNote).toMatch(
			/^Short recording: this record holds only \d(\.\d)? cycles of the peak period \(\d+(\.\d)?\)\./
		);
	});

	it('the spectrum and the peak are the ones computed without the note', () => {
		vi.useFakeTimers();
		const x = hourly(1.5);
		const a = plotWith(col('time', 'Time'), col('number', 'Activity')).d;
		compute(a, x, wave(x));
		// The same data through unwired-looking columns (no type, so no check applies).
		const b = plotWith({ getData: () => [] }, { getData: () => [] }).d;
		compute(b, x, wave(x));
		expect(b.shortRecordNote).not.toBe('');
		expect(a.periodData).toEqual(b.periodData);
		expect(a.peak).toEqual(b.peak);
	});
});

describe('Periodogram plot: peak at the edge of the period range', () => {
	afterEach(() => vi.useRealTimers());

	it('a 24 h rhythm shown from 25 to 30 h: the note, with the displayed range', () => {
		vi.useFakeTimers();
		for (const method of ['Lomb-Scargle', 'Chi-squared', 'Enright']) {
			const { d } = plotWith(col('time', 'Time'), col('number', 'Activity'));
			const x = hourly(10);
			compute(d, x, wave(x), method, 25);
			expect(d.visiblePeak, method).not.toBe(null);
			const { period } = d.visiblePeak;
			const shown = d.periodData.x.filter((v) => v >= 25 && v <= 30);
			expect(period, method).toBe(Math.min(...shown));
			expect(d.rangeEdgeNote, method).toMatch(
				/^The peak \(25(\.\d+)? h\) is at the edge of the period range searched \(25(\.\d+)? to (29\.\d+|30) h\), so the true peak may lie outside it\. Widen the range\.$/
			);
		}
	});

	it('the same record shown from 1 to 30 h has its peak inside: no note', () => {
		vi.useFakeTimers();
		const { d } = plotWith(col('time', 'Time'), col('number', 'Activity'));
		const x = hourly(10);
		compute(d, x, wave(x));
		expect(d.visiblePeak.period).toBeCloseTo(24, 0);
		expect(d.rangeEdgeNote).toBe('');
	});

	it('a number x: no hours; and no note beside a refusal or a time column on y', () => {
		vi.useFakeTimers();
		const x = hourly(10);
		let { d } = plotWith(col('number', 'hours'), col('number', 'Activity'));
		compute(d, x, wave(x), 'Lomb-Scargle', 25);
		expect(d.rangeEdgeNote).toMatch(/^The peak \(25(\.\d+)?\) is at the edge .*\(25(\.\d+)? to /);
		({ d } = plotWith(col('number', 'Activity'), col('time', 'Time')));
		compute(d, x, wave(x), 'Lomb-Scargle', 25);
		expect(d.rangeEdgeNote).toBe('');
	});
});

describe('Periodogram plot: the wrong kind of column', () => {
	afterEach(() => vi.useRealTimers());

	it('time on y, a number on x: a warning, the on-plot question, and still a spectrum', () => {
		vi.useFakeTimers();
		const { plot, d } = plotWith(col('number', 'Activity'), col('time', 'Time'));
		expect(d.inputProblems.refusal).toBe('');
		expect(d.inputProblems.warnings).toEqual([
			'Time is a time column. Did you mean to connect it to x? Activity looks like the ' +
				'measurements: connect it to y. As wired, the clock times are being analysed as if ' +
				'they were measurements, so the numbers here are not a result.'
		]);
		const x = hourly(2);
		compute(d, x, wave(x));
		expect(d.periodData.x.length).toBeGreaterThan(0);
		// No talk of record length beside numbers that are not a result.
		expect(d.shortRecordNote).toBe('');
		expect(plot.plotNoteLines.join(' ')).toBe(
			'Time is a time column. Did you mean to connect it to x?'
		);
		expect(plot.allBlocked).toBe(false);
	});

	it('two text columns: refused, nothing computed, and the empty plot says why', () => {
		vi.useFakeTimers();
		const { plot, d } = plotWith(col('category', 'animal'), col('category', 'group'));
		expect(d.inputProblems.refusal).toBe(
			'animal and group are text columns, so there are no numbers to analyse. Connect a ' +
				'time column to x and a number column to y.'
		);
		// A spectrum from earlier inputs does not survive the refusal.
		const x = hourly(3);
		compute(d, x, wave(x));
		expect(d.periodData.x.length).toBeGreaterThan(0);
		d.refuseCalculation();
		expect(d.periodData).toEqual({ x: [], y: [], threshold: [], pvalue: [] });
		expect(d.peak).toBe(null);
		expect(d.calculating).toBe(false);
		expect(d.shortRecordNote).toBe('');
		expect(plot.plotNoteLines.join(' ')).toBe(
			'No periodogram: animal and group are text columns, so there are no numbers to analyse.'
		);
		expect(plot.allBlocked).toBe(true);
		// An empty plot has a plain axis, not one tick at "0.000000".
		expect(plot.ylims).toEqual([0, 1]);
	});

	it('a calculation in flight when the inputs are refused is discarded', () => {
		vi.useFakeTimers();
		const { d } = plotWith(col('category', 'animal'), col('category', 'group'));
		const x = hourly(3);
		d.triggerCalculation(x, wave(x), 1, 'Lomb-Scargle', 0.05, 0.25, 1, 30, 'a', 'b');
		d.refuseCalculation();
		vi.runAllTimers();
		expect(d.periodData.x).toEqual([]);
	});

	it('the note wraps to the width of a small node', () => {
		const { plot } = plotWith(col('category', 'animal'), col('category', 'group'), { width: 220 });
		const maxChars =
			(plot.viewWidth - plot.padding.left - plot.padding.right - 8) / (0.55 * plot.noteFontSize);
		expect(plot.plotNoteLines.length).toBeGreaterThan(1);
		for (const line of plot.plotNoteLines) expect(line.length).toBeLessThanOrEqual(maxChars);
	});

	it('several series: each note is named', () => {
		const { plot } = plotWith(col('time', 'Time'), col('category', 'group'));
		plot.addData({ x: { refId: 0 }, y: { refId: 1 } });
		expect(plot.plotNoteLines.join(' ')).toBe(
			'group: no periodogram: group is a text column, so there are no numbers to analyse.'
		);
		expect(plot.allBlocked).toBe(false);
	});
});

describe('Periodogram plot: why an empty plot is empty', () => {
	afterEach(() => vi.useRealTimers());

	it('no rows with a number in both columns', () => {
		vi.useFakeTimers();
		const { plot, d } = plotWith(col('time', 'Time'), col('number', 'Activity'));
		const x = hourly(2);
		compute(
			d,
			x,
			x.map(() => null)
		);
		expect(d.emptyProblem.kind).toBe('no-rows');
		expect(plot.plotNoteLines.join(' ')).toBe(
			'No periodogram: No rows have a number in both x and y, so there is nothing to analyse.'
		);
		expect(plot.allBlocked).toBe(true);
		expect(d.shortRecordNote).toBe('');
	});

	it('a flat y: no peak, and the plot says why', () => {
		vi.useFakeTimers();
		const { plot, d } = plotWith(col('time', 'Time'), col('number', 'Activity'));
		const x = hourly(2);
		compute(
			d,
			x,
			x.map(() => 5)
		);
		expect(d.peak).toBe(null);
		expect(d.emptyProblem.kind).toBe('flat');
		expect(plot.plotNoteLines.join(' ')).toBe(
			'No peak: Activity has the same value (5) in every row, so there is no rhythm to find.'
		);
	});

	it('an unwired series stays quiet', () => {
		vi.useFakeTimers();
		const plot = new Periodogramclass({ width: 500, height: 250, id: 1 }, null);
		plot.addData({ x: { refId: -1 }, y: { refId: -1 } });
		const d = plot.data[0];
		d.triggerCalculation([], [], 1, 'Lomb-Scargle', 0.05, 0.25, 1, 30, '', '');
		expect(d.emptyProblem.kind).toBe('');
		expect(plot.plotNoteLines).toEqual([]);
	});
});

describe('seriesInputKindProblems', () => {
	it('speaks only for plots that declare rhythm inputs', () => {
		const datum = { x: col('category', 'animal'), y: col('category', 'group') };
		class Rhythm {
			static rhythmInputs = true;
		}
		class Other {}
		expect(seriesInputKindProblems(new Rhythm(), datum).refusal).toMatch(
			/^animal and group are text/
		);
		expect(seriesInputKindProblems(new Other(), datum)).toEqual({
			refusal: '',
			warnings: [],
			short: ''
		});
		expect(seriesInputKindProblems(new Rhythm(), null).refusal).toBe('');
	});
});
