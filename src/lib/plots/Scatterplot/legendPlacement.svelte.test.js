// @ts-nocheck
// Automatic legend placement on a real scatterplot.
//
// The paper's cosinor figure had data in every corner, and the fixed top-right legend
// covered a week of points. 'auto' keeps the corner when it is clear, and otherwise, when no
// inside position is clear, moves the legend outside and narrows the plot area to make room.
// 'auto' is a choice in the dropdown, not the default: a new legend starts 'best' (v84.4),
// which searches the same way but never leaves the plot area: with no clear spot it takes
// the least-covered one (matplotlib's loc='best'). The 'auto' cases below ask for it as a
// saved legend would.
import { describe, it, expect, beforeEach } from 'vitest';
import { core, appConsts } from '$lib/core/core.svelte.js';
import { loadPlots } from '$lib/plots/plotMap.js';
import { Plot } from '$lib/core/Plot.svelte';
import { Column } from '$lib/core/Column.svelte';
import { LEGEND_MARGIN } from '$lib/components/plotbits/Legend.svelte';

function mkCol(name, values) {
	const c = new Column({ type: 'number', data: -1 });
	c.customName = name;
	core.rawData.set(c.id, values);
	c.data = c.id;
	core.data.push(c);
	return c.id;
}

const AUTO = { position: 'auto', show: true };

function scatter(xs, ys, legend) {
	const plot = new Plot({
		type: 'scatterplot',
		width: 600,
		height: 300,
		plot: { data: [], ...(legend ? { legend } : {}) }
	});
	plot.plot.addData({ x: { refId: mkCol('t', xs) }, y: { refId: mkCol('y', ys) } });
	// These plots have one series, and a NEW legend is not drawn for one (LegendClass
	// hideWhenSingle, 2026-12): placement is what is under test, so ask for it to be drawn.
	plot.plot.legend.hideWhenSingle = false;
	plot.plot.padding = { top: 15, right: 30, bottom: 30, left: 30 };
	core.plots.push(plot);
	return plot.plot;
}

/** Points on a grid dense enough that no legend-sized gap is left anywhere. */
function fullGrid() {
	const xs = [];
	const ys = [];
	for (let i = 0; i <= 80; i++) {
		for (let j = 0; j <= 40; j++) {
			xs.push(i);
			ys.push(j);
		}
	}
	return [xs, ys];
}

beforeEach(async () => {
	appConsts.plotMap = await loadPlots();
	core.data = [];
	core.plots = [];
	core.rawData = new Map();
	core.seriesAppearance = {};
}, 60_000); // loadPlots() imports every plot module: past 10 s on a loaded machine (gate 2026-12-19)

describe('scatterplot legend placement', () => {
	it("a new plot starts its legend 'best', placed by the search", () => {
		const p = scatter([0, 1], [0, 1]);
		expect(p.legend.position).toBe('best');
		expect(p.legendLayout.auto).toMatchObject({ outside: false });
	});

	it("'best' keeps a clear top right, and moves to a clear corner when it holds data", () => {
		const clear = scatter([0, 0], [0, 10]);
		expect(clear.legendLayout.auto).toMatchObject({ outside: false, name: 'topright' });
		// A point bottom left and a block of points top right: top left is the first clear
		// candidate.
		const xs = [0];
		const ys = [0];
		for (let i = 6; i <= 10; i += 0.25) {
			for (let j = 7; j <= 10; j += 0.25) {
				xs.push(i);
				ys.push(j);
			}
		}
		const moved = scatter(xs, ys);
		expect(moved.legendLayout.auto).toMatchObject({ outside: false, name: 'topleft' });
		expect(moved.legendLayout.auto.covered).toBe(0);
	});

	it("'best' stays inside a full plot and reserves nothing (exemplar study 18)", () => {
		const [xs, ys] = fullGrid();
		const p = scatter(xs, ys);
		expect(p.legend.position).toBe('best');
		expect(p.legendLayout.auto.outside).toBe(false);
		expect(p.legendLayout.outsidePlacement).toBeNull();
		expect(p.plotwidth).toBe(p.basePlotWidth);
	});

	it('keeps the top-right corner when the data leave it clear', () => {
		// Two points, bottom left and top left: the top right is clear.
		const p = scatter([0, 0], [0, 10], AUTO);
		const a = p.legendLayout.auto;
		expect(a.outside).toBe(false);
		expect(a.name).toBe('topright');
		expect(p.plotwidth).toBe(p.basePlotWidth);
	});

	it('moves outside and narrows the plot when data fill every inside spot', () => {
		// Points everywhere, as in the paper figure.
		const [xs, ys] = fullGrid();
		const p = scatter(xs, ys, AUTO);
		expect(p.legendLayout.auto.outside).toBe(true);
		expect(p.legendLayout.outsidePlacement != null).toBe(true);
		expect(p.plotwidth).toBeCloseTo(p.basePlotWidth - p.legendLayout.box.width - LEGEND_MARGIN, 6);
		// The legend sits just right of the plot area and ends where the area used to end.
		expect(p.legendLayout.outsidePosition.x).toBeCloseTo(p.plotwidth + LEGEND_MARGIN, 6);
		expect(p.legendLayout.outsidePosition.x + p.legendLayout.box.width).toBeCloseTo(
			p.basePlotWidth,
			6
		);
	});

	it('a saved legend keeps its saved corner and reserves nothing', () => {
		const [xs, ys] = fullGrid();
		const p = scatter(xs, ys, { position: 'topright', show: true });
		expect(p.legend.position).toBe('topright');
		expect(p.legendLayout.auto).toBeNull();
		expect(p.plotwidth).toBe(p.basePlotWidth);
	});

	it('an explicit outside-right legend reserves room whatever the data', () => {
		const p = scatter([0, 10], [10, 0], { position: 'outsideright', show: true });
		expect(p.legendLayout.outsidePlacement != null).toBe(true);
		expect(p.plotwidth).toBeLessThan(p.basePlotWidth);
	});

	it('a hidden legend reserves nothing', () => {
		const p = scatter([0, 10], [10, 0], { position: 'outsideright', show: false });
		expect(p.legendLayout.outsidePlacement != null).toBe(false);
		expect(p.plotwidth).toBe(p.basePlotWidth);
	});
});
