// @ts-nocheck
/**
 * The Periodogram's Lomb-Scargle significance (utils/lombScargleSignificance.js) as the app
 * holds and shows it:
 *  - a NEW series tests against red noise (REDFIT) at alpha 0.05 and stores it; a series
 *    saved with no background loads as white noise (Baluev 2008), as it was computed; a series
 *    from a session saved before the line existed loads with it hidden, so a finished figure is
 *    unchanged (a saved Chi-squared series keeps its threshold);
 *  - the line is where the peak's family-wise p crosses alpha, over the band the peak is
 *    searched in;
 *  - red noise (REDFIT) draws the 1 - alpha curve and the AR(1) background, and reports the
 *    peak's per-period p;
 *  - alpha, background and the line styles survive save and reload;
 *  - switching the background in the Data tab is ONE undo step that undoes exactly, and the
 *    tab says what each line tests.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import { flushSync, tick } from 'svelte';
import { core, appConsts, appState } from '$lib/core/core.svelte.js';
import { Plot } from '$lib/core/Plot.svelte';
import { Column } from '$lib/core/Column.svelte';
import { history } from '$lib/core/opHistory.svelte.js';
import { initUnsavedChanges } from '$lib/core/unsavedChanges.svelte.js';
import { loadPlots } from '$test/plotRegistry.js';
import ControlDisplay from '$lib/components/views/ControlDisplay.svelte';
import { runPeriodogramCalculation } from '$lib/utils/periodogram.js';
import { lombScargleFamilywiseP } from '$lib/utils/periodogramPeak.js';
import { baluevFalseAlarmLevel } from '$lib/utils/lombScargleSignificance.js';
import { redNoiseCurveNames } from './Periodogram.svelte';
import { strokeStyleName } from '$lib/components/plotbits/strokeStyles.js';
import { applyEdit } from '$lib/utils/aiEdit.js';

const N = 480;
// A 24 h rhythm in AR(1) noise, hourly (Park-Miller driven, so the data are fixed).
function series() {
	let x = 4242;
	let prev = 0;
	return Array.from({ length: N }, (_, i) => {
		x = (16807 * x) % 2147483647;
		prev = 0.6 * prev + (x / 2147483647 - 0.5);
		return prev + 0.2 * Math.sin((2 * Math.PI * i) / 24);
	});
}
const TIMES = Array.from({ length: N }, (_, i) => i);

function mkCol(values) {
	const c = new Column({ type: 'number', data: -1 });
	core.rawData.set(c.id, values);
	c.data = c.id;
	core.data.push(c);
	return c.id;
}

function newPeriodogram() {
	const plot = new Plot({ type: 'periodogram', name: 'pg', width: 500, height: 300, plot: {} });
	plot.plot.periodlimsIN = [10, 40];
	plot.plot.addData({ x: { refId: mkCol(TIMES) }, y: { refId: mkCol(series()) } });
	core.plots.push(plot);
	return core.plots[core.plots.length - 1];
}

/** A new periodogram whose series is switched to the white-noise line. */
function whitePeriodogram() {
	const plot = newPeriodogram();
	plot.plot.data[0].background = 'white';
	return plot;
}

/** The spectrum the component would compute for this series (no component is mounted). */
function compute(d) {
	d.periodData = runPeriodogramCalculation({
		method: d.method,
		xData: TIMES,
		yData: series(),
		binSize: 1,
		chiSquaredAlpha: d.chiSquaredAlpha,
		periodMin: 2.5,
		periodMax: 47.5,
		periodSteps: 0.25,
		background: d.background
	});
	return d;
}

async function settle() {
	await Promise.resolve();
	await new Promise((r) => setTimeout(r, 0));
	flushSync();
	await tick();
}

beforeAll(async () => {
	appConsts.plotMap = await loadPlots();
	history.init();
	initUnsavedChanges();
});
beforeEach(() => {
	core.data = [];
	core.plots = [];
	core.rawData = new Map();
	history.clear();
});
afterEach(() => cleanup());

describe('Periodogram significance: new and saved series', () => {
	it('a new Lomb-Scargle series tests against red noise at 5%, and stores it', () => {
		const plot = newPeriodogram();
		const d = compute(plot.plot.data[0]);
		expect(d.lsAlpha).toBe(0.05);
		expect(d.background).toBe('red');
		expect(d.thresholdline.draw).toBe(true);
		expect(d.backgroundline.draw).toBe(true);
		expect(d.significance.kind).toBe('red');
		expect(d.significanceCurve).toHaveLength(d.periodData.x.length);
		expect(d.backgroundCurve).toHaveLength(d.periodData.x.length);
		// Stored explicitly, so a reload and the Python and R exports reproduce it.
		expect(JSON.parse(JSON.stringify(plot)).plot.data[0].background).toBe('red');
		expect(Plot.fromJSON(JSON.parse(JSON.stringify(plot))).plot.data[0].background).toBe('red');
	});

	it('a series saved with no background loads as white noise, as it was computed', () => {
		const plot = newPeriodogram();
		const saved = JSON.parse(JSON.stringify(plot));
		// As v84.2 saved it before choosing red, less the field: lsAlpha stored, background not.
		delete saved.plot.data[0].background;
		const back = Plot.fromJSON(saved).plot.data[0];
		expect(back.background).toBe('white');
		expect(back.thresholdline.draw).toBe(true);
		expect(compute(back).significance.kind).toBe('white');
		// An unknown stored value reads as white too, never as the new default.
		saved.plot.data[0].background = 'pink';
		expect(Plot.fromJSON(saved).plot.data[0].background).toBe('white');
	});

	it('a new series switched to white noise draws the white-noise line at 5%', () => {
		const d = compute(whitePeriodogram().plot.data[0]);
		expect(d.lsAlpha).toBe(0.05);
		expect(d.background).toBe('white');
		expect(d.thresholdline.draw).toBe(true);
		expect(d.significance.kind).toBe('white');
		expect(d.significanceCurve).toHaveLength(d.periodData.x.length);
		expect(new Set(d.significanceCurve).size).toBe(1);
		// Dashed and thin in the series' colour; the red-noise background is dotted.
		expect(d.thresholdline.stroke).toBe('5, 5');
		expect(d.thresholdline.strokeWidth).toBe(1.5);
		expect(d.thresholdline.colour).toBe(d.line.colour);
		expect(d.backgroundline.stroke).toBe('2, 2');
		expect(d.backgroundline.strokeWidth).toBe(1.5);
	});

	it('the line is where the peak p crosses alpha, over the displayed band', () => {
		const d = compute(whitePeriodogram().plot.data[0]);
		const shownMin = Math.min(...d.periodData.x.filter((v) => v >= 10 && v <= 40));
		const { nObs, timeVar } = d.periodData;
		for (const alpha of [0.5, 0.05, 0.001]) {
			d.lsAlpha = alpha;
			const level = d.significanceCurve[0];
			expect(level).toBe(baluevFalseAlarmLevel(alpha, nObs, timeVar, 1 / shownMin));
			expect(lombScargleFamilywiseP(level, nObs, timeVar, 1 / shownMin)).toBeLessThan(alpha);
			expect(d.visiblePeak.power > level).toBe(d.visiblePeak.pvalue < alpha);
		}
		// Out of range: no line.
		d.lsAlpha = 0.7;
		expect(d.significanceCurve).toBeNull();
		expect(d.getThresholdLegendItem()).toBeNull();
	});

	it('a series saved before the line existed loads with it hidden; Chi-squared keeps its line', () => {
		const plot = newPeriodogram();
		plot.plot.addData({ x: { refId: plot.plot.data[0].x.refId }, y: { refId: mkCol(series()) } });
		plot.plot.data[1].method = 'Chi-squared';
		const saved = JSON.parse(JSON.stringify(plot));
		for (const s of saved.plot.data) {
			delete s.lsAlpha;
			delete s.background;
			delete s.backgroundline;
		}
		const back = Plot.fromJSON(saved).plot;
		const [ls, chi] = back.data;
		expect(ls.thresholdline.draw).toBe(false);
		expect(ls.background).toBe('white');
		expect(ls.lsAlpha).toBe(0.05);
		expect(compute(ls).significanceCurve).toBeNull();
		// The p is still reported, judged at 0.05 as before.
		expect(Number.isFinite(ls.peak.pvalue)).toBe(true);
		expect(chi.thresholdline.draw).toBe(true);
		expect(compute(chi).significanceCurve).toEqual(chi.periodData.threshold);
	});

	it('a saved line style is kept exactly (a solid chi-squared threshold saved before the dashed default)', () => {
		const plot = newPeriodogram();
		plot.plot.data[0].method = 'Chi-squared';
		const saved = JSON.parse(JSON.stringify(plot));
		saved.plot.data[0].thresholdline = {
			...saved.plot.data[0].thresholdline,
			stroke: 'solid',
			strokeWidth: 3
		};
		const back = Plot.fromJSON(saved).plot.data[0];
		expect(back.thresholdline.stroke).toBe('solid');
		expect(back.thresholdline.strokeWidth).toBe(3);
	});

	it('an inner built without stored styles (Quick-Plot, AI) draws the line', () => {
		const plot = newPeriodogram();
		const inner = { data: [{ x: plot.plot.data[0].x, y: plot.plot.data[0].y }] };
		const back = Plot.fromJSON({ type: 'periodogram', name: 'q', plot: inner }).plot;
		expect(back.data[0].thresholdline.draw).toBe(true);
		// Read as stored (no background: white); the AI builders store red explicitly.
		expect(back.data[0].background).toBe('white');
		expect(back.data[0].thresholdline.stroke).toBe('5, 5');
		expect(back.data[0].thresholdline.strokeWidth).toBe(1.5);
	});

	it('an AI-added periodogram and FFT are new: red noise, the significance line drawn', () => {
		const x = { colId: mkCol(TIMES) };
		const y = { colId: mkCol(series()) };
		const res = applyEdit({
			analyses: [],
			plots: ['periodogram', 'fft'].map((type) => ({
				type,
				name: type,
				series: [{ refs: { x, y } }]
			})),
			changes: [],
			bands: [],
			errors: []
		});
		expect(res.errors).toEqual([]);
		const [pg, fft] = core.plots.map((p) => p.plot.data[0]);
		expect(pg.background).toBe('red');
		expect(pg.lsAlpha).toBe(0.05);
		expect(pg.thresholdline.draw).toBe(true);
		expect(pg.backgroundline.draw).toBe(true);
		expect(fft.background).toBe('red');
		expect(fft.thresholdline.draw).toBe(true);
	});

	it('alpha, background and the line styles survive save and reload', () => {
		const plot = newPeriodogram();
		const d = plot.plot.data[0];
		d.lsAlpha = 0.01;
		d.background = 'red';
		d.thresholdline.colour = '#cc3300';
		d.backgroundline.colour = '#123456';
		d.backgroundline.stroke = '5, 2';
		d.thresholdline.strokeWidth = 2.5;
		const back = Plot.fromJSON(JSON.parse(JSON.stringify(plot))).plot.data[0];
		expect(back.lsAlpha).toBe(0.01);
		expect(back.background).toBe('red');
		expect(back.thresholdline.draw).toBe(true);
		expect(back.thresholdline.colour).toBe('#cc3300');
		expect(back.backgroundline.colour).toBe('#123456');
		expect(back.backgroundline.stroke).toBe('5, 2');
		expect(back.backgroundline.strokeWidth).toBe(1.5);
		expect(back.thresholdline.strokeWidth).toBe(2.5);
		expect(back.thresholdline.stroke).toBe('5, 5');
	});

	it('red noise: the dashed 1 - alpha curve over the dotted background, and the peak p agrees', () => {
		const inner = newPeriodogram().plot;
		const d = inner.data[0];
		d.background = 'red';
		compute(d);
		expect(d.significance.kind).toBe('red');
		const bg = d.backgroundCurve;
		expect(bg).toHaveLength(d.periodData.x.length);
		d.significanceCurve.forEach((v, i) =>
			Number.isFinite(v) ? expect(v).toBeCloseTo(bg[i] * -Math.log(0.05), 12) : null
		);
		const pk = d.visiblePeak;
		const i = d.periodData.x.indexOf(pk.period);
		expect(pk.redPvalue).toBeCloseTo(Math.exp(-pk.power / bg[i]), 12);
		expect(pk.power > d.significanceCurve[i]).toBe(pk.redPvalue < 0.05);
		expect(d.periodData.ar1.status).toBe('ok');
		// Both curves widen the power axis, and only while drawn.
		const top = Math.max(...d.significanceCurve.filter(Number.isFinite));
		expect(inner.ylims[1]).toBeGreaterThanOrEqual(top);
		expect(inner.getLegendItems.map((it) => it.label)).toEqual([
			expect.any(String),
			expect.stringMatching(/red noise 95% \(per period\)$/),
			expect.stringMatching(/AR\(1\) background$/)
		]);
		d.thresholdline.draw = false;
		d.backgroundline.draw = false;
		expect(d.significanceCurve).toBeNull();
		expect(d.backgroundCurve).toBeNull();
		expect(inner.getLegendItems).toHaveLength(1);
	});
});

describe('Periodogram red-noise curve names', () => {
	it('names each curve by its drawn style, or by what it is when the styles read the same', () => {
		expect(strokeStyleName('solid')).toBe('solid');
		expect(strokeStyleName('5, 5')).toBe('dashed');
		expect(strokeStyleName('2, 2')).toBe('dotted');
		expect(strokeStyleName('5, 2')).toBe('long-dashed');
		expect(strokeStyleName('8 3')).toBe('dashed');
		expect(redNoiseCurveNames({ stroke: '5, 5' }, { stroke: '2, 2' })).toEqual({
			level: 'dashed curve',
			background: 'dotted curve'
		});
		// A session saved with a solid threshold keeps it, and the note says solid.
		expect(redNoiseCurveNames({ stroke: 'solid' }, { stroke: '5, 5' })).toEqual({
			level: 'solid curve',
			background: 'dashed curve'
		});
		expect(redNoiseCurveNames({ stroke: '5, 5' }, { stroke: '5, 5' })).toEqual({
			level: 'level curve',
			background: 'background curve'
		});
	});
});

describe('Periodogram significance in the plot data download', () => {
	it('adds the drawn white-noise line as Threshold, and the red-noise level and background', () => {
		const inner = whitePeriodogram().plot;
		const d = compute(inner.data[0]);
		let { headers, rows } = inner.getDownloadData();
		expect(headers).toEqual(['DataSeries', 'Period (hours)', 'Normalised power', 'Threshold']);
		expect(rows).toHaveLength(d.periodData.x.length);
		expect(rows.map((r) => r[3])).toEqual(d.significanceCurve);

		d.background = 'red';
		compute(d);
		({ headers, rows } = inner.getDownloadData());
		expect(headers).toEqual([
			'DataSeries',
			'Period (hours)',
			'Normalised power',
			'Threshold',
			'AR(1) background'
		]);
		expect(rows.map((r) => r[3])).toEqual(d.significanceCurve.map((v) => v ?? ''));
		expect(rows.map((r) => r[4])).toEqual(d.backgroundCurve.map((v) => v ?? ''));

		// Only what is drawn: hiding a curve drops its column.
		d.backgroundline.draw = false;
		expect(inner.getDownloadData().headers).not.toContain('AR(1) background');
		d.thresholdline.draw = false;
		expect(inner.getDownloadData().headers).toEqual([
			'DataSeries',
			'Period (hours)',
			'Normalised power'
		]);
	});

	it('a Chi-squared series keeps its per-fold threshold and P-value beside a Lomb-Scargle line', () => {
		const plot = newPeriodogram();
		plot.plot.addData({ x: { refId: plot.plot.data[0].x.refId }, y: { refId: mkCol(series()) } });
		const [ls, chi] = plot.plot.data;
		chi.method = 'Chi-squared';
		ls.background = 'white';
		compute(ls);
		compute(chi);
		const { headers, rows } = plot.plot.getDownloadData();
		expect(headers).toEqual([
			'DataSeries',
			'Period (hours)',
			'Statistic (mixed methods)',
			'Threshold',
			'P-value',
			'Method'
		]);
		const lsRows = rows.filter((r) => r[0] === 0);
		const chiRows = rows.filter((r) => r[0] === 1);
		expect(lsRows.map((r) => r[3])).toEqual(ls.significanceCurve);
		expect(lsRows.every((r) => r[4] === '')).toBe(true);
		expect(chiRows.map((r) => r[3])).toEqual(chi.periodData.threshold.map((v) => v ?? ''));
		expect(chiRows.map((r) => r[4])).toEqual(chi.periodData.pvalue.map((v) => v ?? ''));
	});
});

describe('Periodogram significance in the Data tab', () => {
	async function panel(background) {
		const plot = newPeriodogram();
		if (background) plot.plot.data[0].background = background;
		compute(plot.plot.data[0]);
		plot.selected = true;
		appState.view = 'plots';
		appState.currentControlTab = 'data';
		const r = render(ControlDisplay);
		await settle();
		return { plot, container: r.container };
	}
	const noteText = (c) =>
		c
			.querySelector('[data-testid="periodogram-significance-note"]')
			.textContent.replace(/\s+/g, ' ');

	it('a new series explains its red-noise curve, and that the peak p is against white noise', async () => {
		const { plot, container } = await panel();
		expect(plot.plot.data[0].background).toBe('red');
		expect(container.querySelector('[data-testid="periodogram-background"]').value).toBe('red');
		const text = noteText(container);
		expect(text).toMatch(/red \(AR\(1\)\) noise with this record's own persistence/);
		expect(text).toMatch(/peak p is still family-wise against white noise \(Baluev 2008\)/);
		expect(text).not.toMatch(/—/);
	});

	it('says what the white-noise line tests, and points to the Surrogate Test node', async () => {
		const { container } = await panel('white');
		const text = noteText(container);
		expect(text).toMatch(/uncorrelated \(white\) noise/);
		expect(text).toMatch(/Baluev 2008/);
		expect(text).toMatch(/autocorrelated, so this line is optimistic/);
		expect(text).toMatch(/Surrogate Test node/);
		expect(text).not.toMatch(/—/);
	});

	it('switching to red noise is one undo step, and the tab explains the curve', async () => {
		const { plot, container } = await panel('white');
		const select = container.querySelector('[data-testid="periodogram-background"]');
		const before = JSON.stringify(plot);
		select.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
		select.focus();
		select.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
		select.value = 'red';
		for (const o of select.options) o.selected = o.value === 'red';
		select.dispatchEvent(new Event('input', { bubbles: true }));
		select.dispatchEvent(new Event('change', { bubbles: true }));
		select.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
		select.dispatchEvent(new MouseEvent('click', { bubbles: true }));
		await settle();
		expect(plot.plot.data[0].background).toBe('red');
		expect(history.undoCount).toBe(1);
		const text = noteText(container);
		expect(text).toMatch(/red \(AR\(1\)\) noise with this record's own persistence/);
		expect(text).toMatch(/per-period test, not corrected for the many periods tested/);
		expect(text).toMatch(/Surrogate Test node|REDFIT/);
		// The note points at the curves as they are drawn: dashed level, dotted background.
		expect(text).toMatch(/The dashed curve is the 95% level/);
		expect(text).toMatch(/the dotted curve is the power that noise gives on average/);
		expect(text).not.toMatch(/—/);
		history.undo();
		await settle();
		expect(JSON.stringify(core.plots[0])).toBe(before);
		expect(core.plots[0].plot.data[0].background).toBe('white');
	});
});
