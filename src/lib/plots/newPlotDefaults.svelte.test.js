// What a NEW plot looks like before anyone styles it, and that a SAVED plot is never restyled
// (UX review 2026-12-18, U39). Three rules, each carried by a field the plot saves:
//   - a new scatterplot series draws a line when x is time and it has more than 200 points
//     (`autoMarks`);
//   - a new legend is not drawn for a single entry (`hideWhenSingle`);
//   - a new actogram numbers its rows and titles its axes (`rowLabels`, `axisTitles`).
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { core, appConsts } from '$lib/core/core.svelte.js';
import { Plot } from '$lib/core/Plot.svelte';
import { Column } from '$lib/core/Column.svelte';
import { LegendClass } from '$lib/components/plotbits/Legend.svelte';
import { loadPlots } from '$test/plotRegistry.js';
import {
	AUTO_LINE_MIN_POINTS,
	AUTO_LINE_WIDTH,
	autoMarksDrawLine,
	actogramAxisTitles
} from './newPlotDefaults.js';

beforeAll(async () => {
	appConsts.plotMap = await loadPlots();
});
beforeEach(() => {
	core.data = [];
	core.plots = [];
	core.rawData = new Map();
});

function column(name, type, values) {
	const c = new Column({ type, data: -1, name });
	core.rawData.set(c.id, values);
	c.data = c.id;
	if (type === 'time') c.timeFormat = 'YYYY-MM-DD[T]HH:mm:ss.SSS[Z]';
	core.data.push(c);
	return c;
}
const T0 = Date.UTC(2026, 2, 1);
const times = (n) => Array.from({ length: n }, (_, i) => T0 + i * 600_000);
const values = (n) => Array.from({ length: n }, (_, i) => 18 + 5 * Math.sin(i / 23));

function plot(type, inner) {
	const p = new Plot({
		type,
		name: 'p',
		width: 400,
		height: 300,
		...(inner ? { plot: inner } : {})
	});
	core.plots.push(p);
	return core.plots.at(-1).plot;
}
const marks = (series) => ({ line: series.line.draw, points: series.points.draw });

describe('the pure rules', () => {
	it('a line for a time series of more than 200 points, points otherwise', () => {
		expect(AUTO_LINE_MIN_POINTS).toBe(200);
		expect(autoMarksDrawLine('time', 201)).toBe(true);
		expect(autoMarksDrawLine('time', 2016)).toBe(true);
		expect(autoMarksDrawLine('time', 200)).toBe(false);
		expect(autoMarksDrawLine('time', 0)).toBe(false);
		expect(autoMarksDrawLine('number', 5000)).toBe(false);
		expect(autoMarksDrawLine('category', 5000)).toBe(false);
		expect(autoMarksDrawLine(undefined, 5000)).toBe(false);
	});
	it('actogram titles: hour of day and Day at 24 h, of the period otherwise', () => {
		expect(actogramAxisTitles()).toEqual({ x: 'Hour of day', rows: 'Day' });
		expect(actogramAxisTitles({ periodHrs: 24, rowLabels: 'period' })).toEqual({
			x: 'Hour of day',
			rows: 'Day'
		});
		expect(actogramAxisTitles({ periodHrs: 24.8, rowLabels: 'period' })).toEqual({
			x: 'Hour of period',
			rows: 'Period'
		});
		// Date labels say what the rows are; no labels, nothing to title.
		expect(actogramAxisTitles({ periodHrs: 24, rowLabels: 'date' }).rows).toBe('');
		expect(actogramAxisTitles({ periodHrs: 24, rowLabels: 'none' }).rows).toBe('');
	});
});

describe('a new scatterplot series', () => {
	it('is automatic, and draws points until it holds a long time series', () => {
		const p = plot('scatterplot');
		p.addData({});
		const s = p.data[0];
		expect(s.autoMarks).toBe(true);
		// Not wired yet: points, as a new series always was.
		expect(marks(s)).toEqual({ line: false, points: true });
		// Wired afterwards, as the canvas does it.
		const t = column('time', 'time', times(2016));
		const y = column('temperature', 'number', values(2016));
		s.x.refId = t.id;
		s.y.refId = y.id;
		expect(marks(s)).toEqual({ line: true, points: false });
	});
	it('keeps points for a short time series, and for a long series on a numeric x', () => {
		const t = column('time', 'time', times(150));
		const y = column('temperature', 'number', values(150));
		const short = plot('scatterplot');
		short.addData({ x: { refId: t.id }, y: { refId: y.id } });
		expect(marks(short.data[0])).toEqual({ line: false, points: true });

		const h = column(
			'hour',
			'number',
			values(3000).map((_, i) => i)
		);
		const v = column('activity', 'number', values(3000));
		const numeric = plot('scatterplot');
		numeric.addData({ x: { refId: h.id }, y: { refId: v.id } });
		expect(marks(numeric.data[0])).toEqual({ line: false, points: true });
	});
	it('a caller that styles the series is not overridden', () => {
		const t = column('time', 'time', times(2016));
		const y = column('temperature', 'number', values(2016));
		const p = plot('scatterplot');
		p.addData({ x: { refId: t.id }, y: { refId: y.id }, points: { draw: true, radius: 3 } });
		expect(p.data[0].autoMarks).toBe(false);
		expect(p.data[0].points.draw).toBe(true);
		expect(p.data[0].line.draw).toBe(false);
	});
	it('the first choice ends it: the series keeps what it showed, changed as asked', () => {
		const t = column('time', 'time', times(2016));
		const y = column('temperature', 'number', values(2016));
		const p = plot('scatterplot');
		p.addData({ x: { refId: t.id }, y: { refId: y.id } });
		const s = p.data[0];
		expect(marks(s)).toEqual({ line: true, points: false });
		s.points.draw = true; // the user also wants the points
		expect(s.autoMarks).toBe(false);
		expect(marks(s)).toEqual({ line: true, points: true });
		expect('autoMarks' in s.toJSON()).toBe(false);
	});
	it('draws its automatic line thinner than a chosen one, and keeps that width when pinned', () => {
		const t = column('time', 'time', times(2016));
		const y = column('temperature', 'number', values(2016));
		const p = plot('scatterplot');
		p.addData({ x: { refId: t.id }, y: { refId: y.id } });
		const s = p.data[0];
		expect(s.line.strokeWidth).toBe(AUTO_LINE_WIDTH);
		expect(JSON.parse(JSON.stringify(p.toJSON())).data[0].line.strokeWidth).toBe(AUTO_LINE_WIDTH);
		s.points.draw = true; // a choice: the look it had is kept
		expect(s.autoMarks).toBe(false);
		expect(s.line.strokeWidth).toBe(AUTO_LINE_WIDTH);
		// A width the user sets is a choice too, and is what is drawn.
		const q = plot('scatterplot');
		q.addData({ x: { refId: t.id }, y: { refId: y.id } });
		q.data[0].line.strokeWidth = 4;
		expect(q.data[0].autoMarks).toBe(false);
		expect(q.data[0].line.strokeWidth).toBe(4);
		expect(marks(q.data[0])).toEqual({ line: true, points: false });
		// A series that was styled when it was made keeps the usual width.
		const r = plot('scatterplot');
		r.addData({ x: { refId: t.id }, y: { refId: y.id }, line: { draw: true } });
		expect(r.data[0].line.strokeWidth).toBe(3);
	});
	it('saves what it shows, and comes back automatic', () => {
		const t = column('time', 'time', times(2016));
		const y = column('temperature', 'number', values(2016));
		const p = plot('scatterplot');
		p.addData({ x: { refId: t.id }, y: { refId: y.id } });
		const json = JSON.parse(JSON.stringify(p.toJSON()));
		// Readers that do not know the flag (the Python and R exports) get the truth.
		expect(json.data[0].line.draw).toBe(true);
		expect(json.data[0].points.draw).toBe(false);
		expect(json.data[0].autoMarks).toBe(true);
		const back = plot('scatterplot', json);
		expect(back.data[0].autoMarks).toBe(true);
		expect(marks(back.data[0])).toEqual({ line: true, points: false });
	});
});

describe('a saved scatterplot is never restyled', () => {
	it('a long time series saved as points (before the rule) still draws points', () => {
		const t = column('time', 'time', times(2016));
		const y = column('temperature', 'number', values(2016));
		// What every version before this one wrote for a default series.
		const saved = {
			data: [
				{
					x: { refId: t.id },
					y: { refId: y.id },
					label: '',
					yAxis: 'left',
					line: { colour: null, strokeWidth: 3, stroke: 'solid', draw: false, joinGaps: false },
					points: { colour: null, radius: 4, shape: 'circle', draw: true }
				}
			],
			legend: { show: true, position: 'topright' }
		};
		const p = plot('scatterplot', saved);
		expect(p.data[0].autoMarks).toBe(false);
		expect(marks(p.data[0])).toEqual({ line: false, points: true });
		// And its legend is still drawn for the one series.
		expect(p.legend.hideWhenSingle).toBe(false);
		expect(p.legend.drawnFor(p.getLegendItems.length)).toBe(true);
		// Saved again unchanged: no new flag appears on the series.
		const again = JSON.parse(JSON.stringify(p.toJSON()));
		expect('autoMarks' in again.data[0]).toBe(false);
		expect(again.data[0].line.draw).toBe(false);
		expect(again.data[0].points.draw).toBe(true);
		expect(again.legend.hideWhenSingle).toBe(false);
	});
});

describe('a legend and its single entry', () => {
	it('a new legend is drawn from the second entry on', () => {
		const legend = new LegendClass();
		expect(legend.hideWhenSingle).toBe(true);
		expect(legend.drawnFor(0)).toBe(false);
		expect(legend.drawnFor(1)).toBe(false);
		expect(legend.drawnFor(2)).toBe(true);
		legend.hideWhenSingle = false;
		expect(legend.drawnFor(1)).toBe(true);
		legend.show = false;
		expect(legend.drawnFor(3)).toBe(false);
	});
	it('a saved legend keeps its rule through a save and a load; without the field it shows', () => {
		expect(new LegendClass({ show: true }).hideWhenSingle).toBe(false);
		expect(new LegendClass({ show: true }).drawnFor(1)).toBe(true);
		const json = new LegendClass().toJSON();
		expect(json.hideWhenSingle).toBe(true);
		expect(LegendClass.fromJSON(json).hideWhenSingle).toBe(true);
		// The plots whose legend defaults off (withDefaults) follow the same rule.
		expect(LegendClass.withDefaults(null, { show: false }).hideWhenSingle).toBe(true);
		expect(LegendClass.withDefaults({ position: 'best' }, { show: false }).hideWhenSingle).toBe(
			false
		);
	});
	it('a new scatterplot shows no legend for one series and one for two', () => {
		const h = column('hour', 'number', [0, 1, 2]);
		const a = column('a', 'number', [1, 2, 3]);
		const b = column('b', 'number', [2, 3, 4]);
		const p = plot('scatterplot');
		p.addData({ x: { refId: h.id }, y: { refId: a.id } });
		expect(p.legend.drawnFor(p.getLegendItems.length)).toBe(false);
		expect(p.legendLayout.box).toBeNull();
		p.addData({ x: { refId: h.id }, y: { refId: b.id } });
		expect(p.legend.drawnFor(p.getLegendItems.length)).toBe(true);
	});
});

describe('a new actogram', () => {
	it('numbers its rows and titles its axes; the titles take room', () => {
		const a = plot('actogram');
		expect(a.rowLabels).toBe('period');
		expect(a.axisTitles).toBe(true);
		expect(a.axisTitleText).toEqual({ x: 'Hour of day', rows: 'Day' });
		const withTitles = { ...a.padding };
		a.axisTitles = false;
		expect(a.axisTitleText).toEqual({ x: '', rows: '' });
		expect(a.padding.top).toBeLessThan(withTitles.top);
		expect(a.padding.left).toBeLessThan(withTitles.left);
		const json = a.toJSON();
		expect(json.axisTitles).toBe(false);
		expect(json.rowLabels).toBe('period');
	});
	it('one being created with its wiring is new too', () => {
		const t = column('time', 'time', times(300));
		const y = column('activity', 'number', values(300));
		const a = plot('actogram', { dataIn: { x: { refId: t.id }, y: { refId: y.id } } });
		expect(a.data.length).toBe(1);
		expect(a.rowLabels).toBe('period');
		expect(a.axisTitles).toBe(true);
	});
	it('a saved actogram loads as it was: no titles, and row labels only if it had them', () => {
		const before = plot('actogram', { data: [], periodHrs: 24, doublePlot: 2 });
		expect(before.rowLabels).toBe('none');
		expect(before.axisTitles).toBe(false);
		expect(before.axisTitleText).toEqual({ x: '', rows: '' });
		const labelled = plot('actogram', { data: [], rowLabels: 'date' });
		expect(labelled.rowLabels).toBe('date');
		expect(labelled.axisTitles).toBe(false);
		// Saved with titles: they come back.
		const round = plot('actogram', JSON.parse(JSON.stringify(plot('actogram').toJSON())));
		expect(round.axisTitles).toBe(true);
		expect(round.rowLabels).toBe('period');
	});
});
