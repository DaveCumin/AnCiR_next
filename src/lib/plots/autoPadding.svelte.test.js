// @ts-nocheck
// Automatic padding never overwrites a side the user set (review of the MiMB 362 fixes).
//
// The eight plots that measure their margins (autoPadWhenDrawn, plots/viewBox.js) re-measure
// whenever what their axes print changes, and with the control panel open on every limit or
// label edit. Each measure wrote all four sides, so a padding the user had typed was replaced
// the next time the limits moved. A side now follows the measure only while it still holds the
// value the measure last wrote (`paddingAuto`, saved with the plot); a side the user changed
// keeps its value until its reset button hands it back.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import { flushSync, tick } from 'svelte';
import { core, appConsts, appState } from '$lib/core/core.svelte.js';
import { loadPlots } from '$test/plotRegistry.js';
import { Plot } from '$lib/core/Plot.svelte';
import { Column } from '$lib/core/Column.svelte';
import Scatterplot from './Scatterplot/Scatterplot.svelte';

const TYPES = [
	'scatterplot',
	'periodogram',
	'fft',
	'correlogram',
	'histogram',
	'boxplot',
	'meansem',
	'qqplot'
];

beforeEach(async () => {
	appConsts.plotMap = await loadPlots();
	core.data = [];
	core.plots = [];
	core.rawData = new Map();
	core.tableProcesses = [];
	core.seriesAppearance = {};
	appState.gridSize = 15;
});
afterEach(() => cleanup());

function measuring(plot, values) {
	plot.plot.getAutoScaleValues = () => ({ ...values });
}

describe.each(TYPES)('%s: automatic padding', (type) => {
	it('keeps a side the user set when the axes are re-measured', () => {
		const plot = new Plot({ type, plot: { data: [] } });
		const p = plot.plot;
		measuring(plot, { top: 11, right: 22, bottom: 33, left: 44 });
		p.autoScalePadding('all');
		expect({ ...p.figurePadding }).toEqual({ top: 11, right: 22, bottom: 33, left: 44 });

		p.figurePadding.left = 99; // typed in the Padding controls
		measuring(plot, { top: 12, right: 23, bottom: 34, left: 45 }); // the limits changed
		p.autoScalePadding('all');
		expect({ ...p.figurePadding }).toEqual({ top: 12, right: 23, bottom: 34, left: 99 });

		// Saved and loaded: still the user's.
		const back = Plot.fromJSON
			? Plot.fromJSON(JSON.parse(JSON.stringify(plot)))
			: new Plot(JSON.parse(JSON.stringify(plot)));
		measuring(back, { top: 13, right: 24, bottom: 35, left: 46 });
		back.plot.autoScalePadding('all');
		expect({ ...back.plot.figurePadding }).toEqual({ top: 13, right: 24, bottom: 35, left: 99 });

		// The side's reset hands it back to the measure.
		back.plot.autoScalePadding('left');
		expect(back.plot.figurePadding.left).toBe(46);
		measuring(back, { top: 13, right: 24, bottom: 35, left: 50 });
		back.plot.autoScalePadding('all');
		expect(back.plot.figurePadding.left).toBe(50);
	});
});

describe('a mounted plot re-measures on a limits change', () => {
	it('does not overwrite the padding the user set (controls closed)', async () => {
		const mk = (name, values) => {
			const c = new Column({ type: 'number', data: -1 });
			c.customName = name;
			core.rawData.set(c.id, values);
			c.data = c.id;
			core.data.push(c);
			return c.id;
		};
		const x = mk(
			'x',
			Array.from({ length: 20 }, (_, i) => i)
		);
		const y = mk(
			'y',
			Array.from({ length: 20 }, (_, i) => i * i)
		);
		const plot = new Plot({ type: 'scatterplot', plot: { data: [] } });
		plot.plot.addData({ x: { refId: x }, y: { refId: y } });
		core.plots.push(plot);
		let auto = { top: 11, right: 22, bottom: 33, left: 44 };
		plot.plot.getAutoScaleValues = () => ({ ...auto });
		render(Scatterplot, { theData: plot, which: 'plot' });
		for (let i = 0; i < 6; i++) await tick();
		expect(plot.plot.figurePadding.left).toBe(44);

		plot.plot.figurePadding.left = 99;
		auto = { top: 12, right: 23, bottom: 34, left: 45 };
		plot.plot.xlims = [0, 40]; // the limits change with the control panel closed
		flushSync();
		for (let i = 0; i < 6; i++) await tick();
		expect(plot.plot.figurePadding.top).toBe(12);
		expect(plot.plot.figurePadding.left).toBe(99);
	});
});
