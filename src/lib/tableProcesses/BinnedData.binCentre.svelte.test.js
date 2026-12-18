// @ts-nocheck
// A bin's time is its CENTRE, start + width / 2, for every x type (owner decision,
// 2026-12-13; core/binColumn.js). Bin Data on a TIME x used to write each bin's START into
// its time column while a number x read as the centre, so a rhythm binned on a time x read
// half a bin early: a sine peaking at 06:00, sampled every 15 min and binned to 1 h, gave a
// cosinor acrophase of 5.625 h. With centres it is 6.125 h on both x types: the raw 6.000 h
// plus half the sampling interval, because the mean of the samples at :00, :15, :30 and :45
// sits at :22.5, not at the bin centre :30. That 0.125 h is the binning, not a fault.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { flushSync } from 'svelte';
import { core, appConsts, appState, pushObj, outputCoreAsJson } from '$lib/core/core.svelte.js';
import { Column, getColumnById } from '$lib/core/Column.svelte';
import { TableProcess } from '$lib/core/TableProcess.svelte';
import { Plot } from '$lib/core/Plot.svelte';
import { loadTableProcesses } from '$lib/tableProcesses/tableProcessMap.js';
import { loadProcesses } from '$lib/processes/processMap.js';
import { loadPlots } from '$lib/plots/plotMap.js';
import { importJson } from '$lib/components/iconActions/Setting.svelte';
import { buildTableProcessDefaults } from '$lib/core/tpDefaults.js';
import { history } from '$lib/core/opHistory.svelte.js';
import { binneddata } from '$lib/tableProcesses/BinnedData.svelte';
import { cosinor, cosinorMetrics } from '$lib/tableProcesses/Cosinor.svelte';
import { evaluateNPCRA } from '$lib/tableProcesses/NonparametricRA.svelte';
import { evaluateAverageProfile } from '$lib/tableProcesses/AverageProfile.svelte';
import { timeOriginMs } from '$lib/utils/phaseReference.js';
import { binSeriesLead } from '$lib/core/binColumn.js';

const H = 3600000;
const T0 = Date.UTC(2024, 2, 4); // a Monday, 00:00 UTC
const FMT = 'YYYY-MM-DD HH:mm';
const text = (ms) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
/** 7 days every 15 min; a sine that peaks at 06:00. */
const HOURS = Array.from({ length: 7 * 96 }, (_, i) => i / 4);
const SINE = HOURS.map((h) => 10 + 5 * Math.cos((2 * Math.PI * (h - 6)) / 24));

function col(type, values, extra = {}) {
	const c = new Column({ type, ...extra });
	c.name = `${type}${c.id}`;
	core.rawData.set(c.id, values);
	c.data = c.id;
	pushObj(c);
	return getColumnById(c.id);
}
const timeCol = (hours) =>
	col(
		'time',
		hours.map((h) => text(T0 + h * H)),
		{ timeFormat: FMT }
	);
const numCol = (values) => col('number', values);

/** A Bin Data node on (x, y); returns the node and its x and y output columns. */
function binNode(x, y, args = {}) {
	const a = buildTableProcessDefaults(appConsts.tableProcessMap.get('BinnedData'));
	Object.assign(a, { xIN: x.id, yIN: [y.id], binSize: 1, binStart: 0, aggFunction: 'mean' }, args);
	const tp = new TableProcess({ name: 'BinnedData', args: a }, null);
	pushObj(tp);
	flushSync();
	const [, valid] = binneddata(tp.args);
	return {
		tp,
		valid,
		xOut: getColumnById(tp.args.out.binnedx),
		yOut: getColumnById(tp.args.out['binnedy_' + y.id])
	};
}

/** Fixed 24 h cosinor acrophase of (x, y), in the node's default phase frame for that x. */
async function acrophase(x, y, phaseReference = null) {
	const a = buildTableProcessDefaults(appConsts.tableProcessMap.get('Cosinor'));
	Object.assign(a, {
		xIN: x.id,
		yIN: [y.id],
		useFixedPeriod: true,
		fixedPeriod: 24,
		// What a new node takes: clock time of day on a time x, x units after 0 otherwise.
		phaseReference: phaseReference ?? (x.type === 'time' ? 'clock' : 'start'),
		out: { cosinorx: -1 }
	});
	const [result, valid] = await cosinor(a);
	expect(valid).toBe(true);
	return cosinorMetrics(result.y_results[y.id], a, result.phaseRef).acrophase;
}

beforeAll(async () => {
	appConsts.tableProcessMap = await loadTableProcesses();
	appConsts.processMap = await loadProcesses();
	appConsts.plotMap = await loadPlots();
	history.init();
}, 60000);

beforeEach(() => {
	core.data = [];
	core.rawData = new Map();
	core.tableProcesses = [];
	core.orphanProcesses = [];
	core.plots = [];
	appState.displayTimezone = 'utc';
	appState.showTimesIn = 'column';
	history.clear();
});

describe('the reproduction: a sine peaking at 06:00, 15 min samples, 1 h bins', () => {
	it('raw: the acrophase is 6.000 h on a time x and on a number x', async () => {
		expect(await acrophase(timeCol(HOURS), numCol(SINE))).toBeCloseTo(6, 6);
		expect(await acrophase(numCol(HOURS), numCol(SINE))).toBeCloseTo(6, 6);
	});

	it('binned on a TIME x: 6.125 h (was 5.625 h, the bin start)', async () => {
		const { xOut, yOut } = binNode(timeCol(HOURS), numCol(SINE));
		expect(xOut.type).toBe('time');
		expect(await acrophase(xOut, yOut)).toBeCloseTo(6.125, 6);
	});

	it('binned on a NUMBER x: 6.125 h, the same', async () => {
		const { xOut, yOut } = binNode(numCol(HOURS), numCol(SINE));
		expect(xOut.type).toBe('bin');
		expect(await acrophase(xOut, yOut)).toBeCloseTo(6.125, 6);
	});
});

describe('every bin is labelled with its centre', () => {
	it('time x: start + width / 2, as times', () => {
		const { xOut } = binNode(timeCol(HOURS), numCol(SINE));
		const x = Array.from(xOut.getData());
		expect(x.slice(0, 3)).toEqual([T0 + 0.5 * H, T0 + 1.5 * H, T0 + 2.5 * H]);
		expect(xOut.binWidth).toBe(1);
		expect(xOut.binAnchor).toBe('centre');
	});

	it('uneven sampling and bins with missing points: still the centre, not the mean time', () => {
		// Samples bunched at the start of each 2 h bin, none in the second bin, a missing y.
		const hours = [0, 0.1, 0.2, 4.0, 4.05, 6.9, 7.0];
		const y = [1, 2, 3, 4, null, 6, 7];
		for (const x of [timeCol(hours.map((h) => Math.round(h * 60) / 60)), numCol(hours)]) {
			const { xOut, yOut } = binNode(x, numCol(y), { binSize: 2 });
			const centres =
				x.type === 'time'
					? Array.from(xOut.getData()).map((ms) => (ms - T0) / H)
					: Array.from(xOut.getData());
			// (binData adds one bin past the last sample; it is empty.)
			expect(centres).toEqual([1, 3, 5, 7, 9]);
			const ys = Array.from(yOut.getData());
			expect(ys[0]).toBe(2);
			expect(ys[1]).toBeNaN();
			expect(ys[2]).toBe(4);
		}
	});

	it('a different step (overlapping windows): the centre of each window', () => {
		const args = { binSize: 4, diffStep: true, stepSize: 1 };
		const t = binNode(timeCol(HOURS), numCol(SINE), args);
		expect(Array.from(t.xOut.getData()).slice(0, 3)).toEqual([T0 + 2 * H, T0 + 3 * H, T0 + 4 * H]);
		const n = binNode(numCol(HOURS), numCol(SINE), args);
		expect(Array.from(n.xOut.getData()).slice(0, 3)).toEqual([2, 3, 4]);
	});

	it('a bin start other than 0: start + width / 2', () => {
		const t = binNode(timeCol(HOURS), numCol(SINE), { binStart: 0.25 });
		expect(t.xOut.getData()[0]).toBe(T0 + 0.75 * H);
		const n = binNode(numCol(HOURS), numCol(SINE), { binStart: 0.25 });
		expect(n.xOut.getData()[0]).toBe(0.75);
	});

	it('custom edges: the midpoint of each pair of edges (was the lower edge)', () => {
		const { xOut, yOut, valid } = binNode(numCol(HOURS), numCol(SINE), {
			binMode: 'cuts',
			cuts: [0, 1, 4, 12]
		});
		expect(valid).toBe(true);
		expect(Array.from(xOut.getData())).toEqual([0.5, 2.5, 8]);
		expect(yOut.getData()).toHaveLength(3);
	});
});

describe('the Actogram still draws each bar over [start, start + width)', () => {
	function barsOf(xOut, yOut) {
		const plot = Plot.fromJSON({
			id: 900,
			name: 'a',
			type: 'actogram',
			plot: { periodHrs: 24, data: [{ x: { refId: xOut.id }, y: { refId: yOut.id } }] }
		});
		core.plots.push(plot);
		plot.parentBox = { id: plot.id, width: 600, height: 500 };
		return plot.plot.data[0].allBins;
	}
	it('time x', () => {
		const { xOut, yOut } = binNode(timeCol(HOURS), numCol(SINE));
		const bars = barsOf(xOut, yOut);
		expect(bars.slice(0, 2).map((b) => [b.start, b.end])).toEqual([
			[0, 1],
			[1, 2]
		]);
	});
	it('number x', () => {
		const { xOut, yOut } = binNode(numCol(HOURS), numCol(SINE));
		const bars = barsOf(xOut, yOut);
		expect(bars.slice(0, 2).map((b) => [b.start, b.end])).toEqual([
			[0, 1],
			[1, 2]
		]);
	});
});

describe('saved sessions', () => {
	it('a round trip keeps the centres and what they are (no second shift)', async () => {
		const made = binNode(timeCol(HOURS), numCol(SINE));
		const before = Array.from(made.xOut.getData());
		const id = made.xOut.id;
		const saved = JSON.parse(outputCoreAsJson());
		const rec = saved.data.find((d) => d.id === id);
		expect(rec.binWidth).toBe(1);
		expect(rec.binAnchor).toBe('centre');
		core.data = [];
		core.tableProcesses = [];
		await importJson(saved);
		const back = getColumnById(id);
		expect(Array.from(back.getData())).toEqual(before);
		expect(back.binAnchor).toBe('centre');
		expect(back.binWidth).toBe(1);
	});

	it('custom edges survive a round trip as midpoints', async () => {
		const made = binNode(numCol(HOURS), numCol(SINE), { binMode: 'cuts', cuts: [0, 1, 4, 12] });
		const id = made.xOut.id;
		const saved = JSON.parse(outputCoreAsJson());
		core.data = [];
		core.tableProcesses = [];
		await importJson(saved);
		expect(Array.from(getColumnById(id).getData())).toEqual([0.5, 2.5, 8]);
	});

	it('a session saved before the change loads its stored bin STARTS as they were, and the node recomputes them as centres', async () => {
		const made = binNode(timeCol(HOURS), numCol(SINE));
		const id = made.xOut.id;
		const saved = JSON.parse(outputCoreAsJson());
		// As v84.8 wrote it: bin starts, and no bin fields on a time column.
		const rec = saved.data.find((d) => d.id === id);
		delete rec.binWidth;
		delete rec.binAnchor;
		saved.rawData[id] = saved.rawData[id].map((ms) => ms - 0.5 * H);
		core.data = [];
		core.tableProcesses = [];
		await importJson(saved);
		const old = getColumnById(id);
		// Not shifted on load: the stored values are what that session showed.
		expect(old.getData()[0]).toBe(T0);
		expect(old.binAnchor ?? null).toBe(null);
		// The node's compute (mounted panel or compute host in the app) writes centres.
		binneddata(core.tableProcesses[0].args);
		expect(getColumnById(id).getData()[0]).toBe(T0 + 0.5 * H);
		expect(getColumnById(id).binAnchor).toBe('centre');
	});
});

// Follow-up (2026-12-13): "hours since start" of a binned series counts from the START of its
// first bin, so the binned series and the raw series it came from share hour 0. With the
// DEFAULT phase reference ("since first sample") a time x used to count from the first bin's
// CENTRE and read 5.625 h, half a bin early again.
describe('a binned series starts at the start of its first bin', () => {
	/** A record that starts at 03:00, so the series start is not midnight. */
	const LATE = HOURS.map((h) => h + 3);
	const LATE_SINE = LATE.map((h) => 10 + 5 * Math.cos((2 * Math.PI * (h - 6)) / 24));

	it('the default reference (since first sample): 6.125 h on a time x and on a number x', async () => {
		const t = binNode(timeCol(HOURS), numCol(SINE));
		expect(await acrophase(t.xOut, t.yOut, 'start')).toBeCloseTo(6.125, 6);
		const n = binNode(numCol(HOURS), numCol(SINE));
		expect(await acrophase(n.xOut, n.yOut, 'start')).toBeCloseTo(6.125, 6);
		expect(await acrophase(timeCol(HOURS), numCol(SINE), 'start')).toBeCloseTo(6, 6);
	});

	it('hour 0 is the first bin start: hoursSinceStart begins at half a width, the origin at the raw start', () => {
		const raw = timeCol(HOURS);
		const { xOut } = binNode(raw, numCol(SINE));
		expect(xOut.hoursSinceStart.slice(0, 3)).toEqual([0.5, 1.5, 2.5]);
		expect(timeOriginMs(xOut)).toBe(T0);
		expect(timeOriginMs(xOut)).toBe(timeOriginMs(raw));
	});

	it('the clock reference is unchanged: 6.125 h, whatever time the record starts at', async () => {
		const a = binNode(timeCol(HOURS), numCol(SINE));
		expect(await acrophase(a.xOut, a.yOut, 'clock')).toBeCloseTo(6.125, 6);
		const b = binNode(timeCol(LATE), numCol(LATE_SINE));
		expect(await acrophase(b.xOut, b.yOut, 'clock')).toBeCloseTo(6.125, 6);
		// Since first sample: the record starts at 03:00, so the peak is 3.125 h after it.
		expect(await acrophase(b.xOut, b.yOut, 'start')).toBeCloseTo(3.125, 6);
	});

	it('custom edges and a uniform bin column: the series start is the first lower edge', () => {
		expect(binSeriesLead({ type: 'bin', binWidth: 2 }, 5)).toBe(1);
		expect(binSeriesLead({ type: 'bin', binWidth: null, cutsList: [0, 1, 4, 12] }, 2.5)).toBe(1.5);
		expect(binSeriesLead({ type: 'time', binWidth: 1, binAnchor: 'centre' })).toBe(0.5);
		// A time column of bin starts (a session saved before the marker) and a plain column: 0.
		expect(binSeriesLead({ type: 'time', binWidth: 1 })).toBe(0);
		expect(binSeriesLead({ type: 'number' }, 3)).toBe(0);
	});

	// 1 h bins of 15 min samples are exactly the 1 h epochs and profile bins these nodes make
	// from the raw series, so every output must be the same from either, in both references.
	for (const phaseReference of ['start', 'clock']) {
		for (const xType of ['time', 'number']) {
			// No clock on a number x. (This used to be a test that returned before asserting
			// anything, so it passed as a check it never made; test review 2026-12-18.)
			if (xType === 'number' && phaseReference === 'clock') continue;
			it(`Nonparametric RA and Average Profile read the same from raw and binned (${xType} x, ${phaseReference})`, () => {
				const mk = xType === 'time' ? timeCol : numCol;
				const rawX = mk(LATE);
				const rawY = numCol(LATE_SINE);
				const b = binNode(rawX, rawY, xType === 'number' ? { binStart: 3 } : {});
				const np = (x, y) =>
					evaluateNPCRA({
						...buildTableProcessDefaults(appConsts.tableProcessMap.get('NonparametricRA')),
						xIN: x.id,
						yIN: [y.id],
						dayStart: 'first',
						phaseReference
					}).perY[y.id];
				const r = np(rawX, rawY);
				// (Bin Data adds one empty bin past the last sample: it holds no value.)
				const q = np(b.xOut, b.yOut);
				expect(q.M10onset).toBeCloseTo(r.M10onset, 9);
				expect(q.L5onset).toBeCloseTo(r.L5onset, 9);
				expect(q.IS).toBeCloseTo(r.IS, 9);
				const ap = (x, y) =>
					evaluateAverageProfile({
						...buildTableProcessDefaults(appConsts.tableProcessMap.get('AverageProfile')),
						xIN: x.id,
						yIN: [y.id],
						period: 24,
						nBins: 24,
						phaseReference
					}).perY[y.id];
				const pr = ap(rawX, rawY);
				const pq = ap(b.xOut, b.yOut);
				expect(pq.binCentres).toEqual(pr.binCentres);
				for (let i = 0; i < 24; i++) expect(pq.profile[i]).toBeCloseTo(pr.profile[i], 9);
			});
		}
	}
});
