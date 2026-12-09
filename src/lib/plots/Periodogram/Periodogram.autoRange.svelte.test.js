// @ts-nocheck
// The Periodogram plot's period range (MiMB 362 Ch 2, 8, 38). It used to default to 1 to 30 h
// whatever the sampling and whatever the analysis node used, so 2.06-h readings (Nyquist period
// 4.1 h) showed an alias at 2.3 h with nearly the power of the 23.3 h peak, and a 10 to 50 h
// Lomb-Scargle analysis was still plotted over 1 to 30 h. A NEW plot's range is now automatic:
// the range of a Rhythmicity Analysis periodogram on the same columns, else 1 to 30 h, never
// below the Nyquist period. A range the user set, and every session saved before, is kept.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import { flushSync } from 'svelte';
import { core, appConsts, appState } from '$lib/core/core.svelte.js';
import { loadPlots } from '$test/plotRegistry.js';
import { Plot } from '$lib/core/Plot.svelte';
import { Column } from '$lib/core/Column.svelte';
import Periodogram from './Periodogram.svelte';
import { getZoomAdapter } from '$lib/plots/zoomAdapters.js';

function mkCol(name, values) {
	const c = new Column({ type: 'number', data: -1 });
	c.customName = name;
	core.rawData.set(c.id, values);
	c.data = c.id;
	core.data.push(c);
	return c.id;
}

const N = 60;
const DT = 2.06;
function wired(dt = DT) {
	const t = mkCol(
		't',
		Array.from({ length: N }, (_, i) => i * dt)
	);
	const y = mkCol(
		'y',
		Array.from({ length: N }, (_, i) => Math.cos((2 * Math.PI * i * dt) / 24))
	);
	return { t, y };
}
function newPlot(ids) {
	const plot = new Plot({ type: 'periodogram', plot: { data: [] } });
	plot.plot.addData({ x: { refId: ids.t }, y: { refId: ids.y } });
	core.plots.push(plot);
	return plot;
}
const save = (plot) => JSON.parse(JSON.stringify(plot));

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

describe('Periodogram automatic period range', () => {
	it('starts at the Nyquist period, not 1 h, for coarse sampling (Ch 8)', () => {
		const plot = newPlot(wired());
		expect(plot.plot.periodlimsIN).toEqual([null, null]);
		expect(plot.plot.periodlims[0]).toBeCloseTo(2 * DT, 9);
		expect(plot.plot.periodlims[1]).toBe(30);
	});

	it('keeps 1 h when the sampling allows it', () => {
		const plot = newPlot(wired(0.25));
		expect(plot.plot.periodlims).toEqual([1, 30]);
	});

	it('takes the range of a Rhythmicity Analysis periodogram on the same columns (Ch 38)', () => {
		const ids = wired(1);
		core.tableProcesses = [
			{ name: 'RhythmicityAnalysis', args: { analysis: 'fft', xIN: ids.t, yIN: [ids.y] } },
			{
				name: 'RhythmicityAnalysis',
				args: { analysis: 'periodogram', xIN: ids.t, yIN: [ids.y], periodMin: 10, periodMax: 50 }
			}
		];
		const plot = newPlot(ids);
		expect(plot.plot.periodlims).toEqual([10, 50]);
	});

	it('draws and computes over the automatic range', () => {
		const plot = newPlot(wired());
		const { container } = render(Periodogram, { props: { theData: plot, which: 'plot' } });
		flushSync();
		const ticks = [...container.querySelectorAll('.axis-bottom .tick text')].map((t) =>
			Number(t.textContent)
		);
		expect(ticks.length).toBeGreaterThan(2);
		expect(Math.min(...ticks)).toBeGreaterThanOrEqual(2 * DT);
	});

	it('a typed end is the user’s and the other stays automatic', () => {
		const plot = newPlot(wired());
		plot.plot.periodlimsIN[1] = 40;
		expect(plot.plot.periodlims[0]).toBeCloseTo(2 * DT, 9);
		expect(plot.plot.periodlims[1]).toBe(40);
	});

	it('saves the numbers drawn and loads an automatic range automatic again', () => {
		const ids = wired();
		const plot = newPlot(ids);
		const json = save(plot);
		expect(json.plot.periodlimsIN[0]).toBeCloseTo(2 * DT, 9);
		expect(json.plot.periodlimsIN[1]).toBe(30);
		expect(json.plot.periodlimsAuto).toEqual([true, true]);
		const back = Plot.fromJSON(json);
		expect(back.plot.periodlimsIN).toEqual([null, null]);
		expect(save(back)).toEqual(json);
	});

	it('an end saved automatic loads automatic even when its data is not there yet', () => {
		// Review finding: the x column may be a table-process output that is empty at load, so
		// the automatic range cannot be worked out then (Nyquist NaN). Inferring "automatic" from
		// the saved number equalling it turned such an end into a fixed user value.
		const ids = wired();
		const json = save(newPlot(ids));
		expect(json.plot.periodlimsAuto).toEqual([true, true]);
		const saved = core.rawData.get(ids.t);
		core.rawData.set(ids.t, []); // not computed yet
		const back = Plot.fromJSON(json);
		expect(back.plot.periodlimsIN).toEqual([null, null]);
		core.rawData.set(ids.t, saved); // the upstream node fills it
		const fresh = newPlot(ids);
		expect(back.plot.autoPeriodlims).toEqual(fresh.plot.autoPeriodlims);
		// The flag decides, not the saved number: an automatic end saved as 40 (the range at
		// save time) loads automatic; a user end stays the user's.
		json.plot.periodlimsIN = [5, 40];
		json.plot.periodlimsAuto = [false, true];
		expect(Plot.fromJSON(json).plot.periodlimsIN).toEqual([5, null]);
	});

	it('keeps the range of a session saved before the automatic range (no periodlimsAuto)', () => {
		const ids = wired();
		const json = save(newPlot(ids));
		json.plot.periodlimsIN = [1, 30];
		delete json.plot.periodlimsAuto;
		const back = Plot.fromJSON(json);
		expect(back.plot.periodlimsIN).toEqual([1, 30]);
		expect(back.plot.periodlims).toEqual([1, 30]);
	});

	it('zoom reset returns to the automatic range', () => {
		const plot = newPlot(wired());
		plot.plot.periodlimsIN = [10, 20];
		const adapter = getZoomAdapter(plot);
		expect(adapter.isZoomed()).toBe(true);
		adapter.reset();
		expect(plot.plot.periodlimsIN).toEqual([null, null]);
		expect(getZoomAdapter(plot).isZoomed()).toBe(false);
	});
});
