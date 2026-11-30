// @ts-nocheck
// How a Table prints numbers (2026-11-30 statistics review, items 2 and 3): the default is the
// app's shared rule (utils/formatNumber.js), not two fixed decimals, and a p-value never
// prints as 0.00 whatever the decimal-places setting.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import { flushSync } from 'svelte';
import { core, appConsts } from '$lib/core/core.svelte.js';
import { loadPlots } from '$test/plotRegistry.js';
import { Plot } from '$lib/core/Plot.svelte';
import Tableplot, { legacyNumberFormat } from './Tableplot.svelte';

appConsts.plotMap = await loadPlots();

function sourcePlot(id, headers, rows) {
	core.plots.push({
		id,
		name: `Source ${id}`,
		type: 'scatterplot',
		x: 0,
		y: 0,
		width: 400,
		height: 300,
		plot: { getDownloadData: () => ({ headers, rows }) }
	});
}

const table = (plot) => new Plot({ type: 'tableplot', name: 'T', plot });
const cellsOf = (container) =>
	[...container.querySelectorAll('.tp-tr .tp-td')].map((d) => d.textContent.trim());
const titlesOf = (container) =>
	[...container.querySelectorAll('.tp-tr .tp-td')].map((d) => d.getAttribute('title'));

beforeEach(() => {
	core.plots.length = 0;
});
afterEach(() => cleanup());

describe('number format: saved files', () => {
	it('a new Table shows 4 significant figures', () => {
		const t = table({ columnRefs: [] });
		expect(t.plot.numberFormat).toBe('significant');
		expect(JSON.parse(JSON.stringify(t.plot)).numberFormat).toBe('significant');
	});

	it('a file from before the setting: 2 decimals (the old default) loads as 4 significant figures', () => {
		expect(legacyNumberFormat({ decimalPlaces: 2 })).toBe('significant');
		expect(legacyNumberFormat({})).toBe('significant');
		expect(table({ columnRefs: [], decimalPlaces: 2 }).plot.numberFormat).toBe('significant');
	});

	it('a file from before the setting with any other decimals keeps its look', () => {
		expect(legacyNumberFormat({ decimalPlaces: 3 })).toBe('fixed');
		expect(legacyNumberFormat({ decimalPlaces: 0 })).toBe('fixed');
		const t = table({ columnRefs: [], decimalPlaces: 3 });
		expect(t.plot.numberFormat).toBe('fixed');
		expect(t.plot.decimalPlaces).toBe(3);
	});

	it('a file that names the format is taken at its word, 2 decimals included', () => {
		const t = table({ columnRefs: [], numberFormat: 'fixed', decimalPlaces: 2 });
		expect(t.plot.numberFormat).toBe('fixed');
		const back = Plot.fromJSON(JSON.parse(JSON.stringify(t)));
		expect(back.plot.numberFormat).toBe('fixed');
		expect(back.plot.decimalPlaces).toBe(2);
		expect(legacyNumberFormat({ numberFormat: 'significant', decimalPlaces: 5 })).toBe(
			'significant'
		);
		expect(legacyNumberFormat({ numberFormat: 'nonsense', decimalPlaces: 5 })).toBe('fixed');
	});
});

describe('number format: rendered cells', () => {
	const HEADERS = ['Variable', 'n', 'Mean', 'Test statistic', 'p-value'];
	const ROWS = [
		['response', 38, 8.62e-8, -3.5226, 0.000681234],
		['other', 90, 100.1094, 38.8235, 3.5e-10],
		['third', 12, 0.5, 1e9, 0]
	];

	it('significant figures (default 4): integers whole, 4 significant figures, p by the p rule, never 0', () => {
		sourcePlot(3, HEADERS, ROWS);
		const t = table({ source: 'plot', sourcePlotId: 3 });
		const { container } = render(Tableplot, { props: { theData: t, which: 'plot' } });
		flushSync();
		expect(cellsOf(container)).toEqual([
			'response',
			'38',
			'8.62e-8',
			'-3.523',
			'0.000681',
			'other',
			'90',
			'100.1',
			'38.82',
			'3.5e-10',
			'third',
			'12',
			'0.5',
			'1000000000',
			'< 1e-300'
		]);
		// The exact value stays on hover.
		expect(titlesOf(container)[4]).toBe('0.000681234');
		expect(titlesOf(container)[2]).toBe('8.62e-8');
		expect(titlesOf(container)[0]).toBe('response');
	});

	it('a legacy 2-decimal Table (every shipped example) no longer prints p as 0.00', () => {
		sourcePlot(3, HEADERS, ROWS);
		const t = table({ source: 'plot', sourcePlotId: 3, decimalPlaces: 2 });
		const { container } = render(Tableplot, { props: { theData: t, which: 'plot' } });
		flushSync();
		const cells = cellsOf(container);
		expect(cells).not.toContain('0.00');
		expect(cells).not.toContain('38.00');
		expect(cells[4]).toBe('0.000681');
	});

	it('fixed decimals: ordinary numbers follow it, p-values and tiny values do not vanish', () => {
		sourcePlot(3, HEADERS, ROWS);
		const t = table({ source: 'plot', sourcePlotId: 3, numberFormat: 'fixed', decimalPlaces: 2 });
		const { container } = render(Tableplot, { props: { theData: t, which: 'plot' } });
		flushSync();
		expect(cellsOf(container).slice(0, 10)).toEqual([
			'response',
			'38.00',
			'8.62e-8',
			'-3.52',
			'0.000681',
			'other',
			'90.00',
			'100.11',
			'38.82',
			'3.5e-10'
		]);
		expect(cellsOf(container)[14]).toBe('< 1e-300');
	});

	it("the number of significant figures is the user's to set, and is saved", () => {
		sourcePlot(3, ['n', 'v', 'p-value'], [[38, 3.14159265, 0.000681234]]);
		const t = table({ source: 'plot', sourcePlotId: 3 });
		expect(t.plot.significantFigures).toBe(4);
		const { container } = render(Tableplot, { props: { theData: t, which: 'plot' } });
		flushSync();
		expect(cellsOf(container)).toEqual(['38', '3.142', '0.000681']);
		t.plot.significantFigures = 7;
		flushSync();
		expect(cellsOf(container)).toEqual(['38', '3.141593', '0.000681']);
		t.plot.significantFigures = 1;
		flushSync();
		expect(cellsOf(container)).toEqual(['38', '3', '0.000681']);
		const back = Plot.fromJSON(JSON.parse(JSON.stringify(t)));
		expect(back.plot.numberFormat).toBe('significant');
		expect(back.plot.significantFigures).toBe(1);
	});

	it('an old file has no figure count and gets 4; a bad one is brought into range', () => {
		expect(table({ columnRefs: [], decimalPlaces: 2 }).plot.significantFigures).toBe(4);
		expect(table({ columnRefs: [], significantFigures: 99 }).plot.significantFigures).toBe(12);
		expect(table({ columnRefs: [], significantFigures: 0 }).plot.significantFigures).toBe(1);
		expect(table({ columnRefs: [], significantFigures: 'x' }).plot.significantFigures).toBe(4);
	});

	it('follows the setting when it changes', () => {
		sourcePlot(3, ['v'], [[3.14159265]]);
		const t = table({ source: 'plot', sourcePlotId: 3 });
		const { container } = render(Tableplot, { props: { theData: t, which: 'plot' } });
		flushSync();
		expect(cellsOf(container)).toEqual(['3.142']);
		t.plot.numberFormat = 'fixed';
		t.plot.decimalPlaces = 1;
		flushSync();
		expect(cellsOf(container)).toEqual(['3.1']);
	});

	it('a statistic-per-row table: the row named "p-value" is a p-value', () => {
		sourcePlot(
			3,
			['Statistic', 'response'],
			[
				['N total', 90],
				['Statistic', -3.5226],
				['p-value', 0.000681234],
				['Adjusted p', 0]
			]
		);
		const t = table({ source: 'plot', sourcePlotId: 3, numberFormat: 'fixed', decimalPlaces: 2 });
		const { container } = render(Tableplot, { props: { theData: t, which: 'plot' } });
		flushSync();
		expect(cellsOf(container)).toEqual([
			'N total',
			'90.00',
			'Statistic',
			'-3.52',
			'p-value',
			'0.000681',
			'Adjusted p',
			'< 1e-300'
		]);
	});
});
