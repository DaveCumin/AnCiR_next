// @ts-nocheck
/**
 * Book-session generator (NOT a normal test).
 *
 * Mints the sessions that the companion textbook's "Run it in AnCiR" boxes link to, with the
 * data and settings each box describes, and writes them to static/sessions/book/ with an
 * index.json. The book prints them with \ancirbooklink{<file>}, which expands to
 * https://ancir.pages.dev/?loadFromURL=https://ancir.pages.dev/sessions/book/<file>.
 *
 * Run it explicitly (it is gated so it never runs in the normal suite):
 *   GEN_BOOK=1 npx vitest run src/lib/_demos/generateBookSessions.svelte.test.js
 *
 * WHY A SEPARATE GENERATOR. The gallery demos (generateDemos.svelte.test.js) change for app
 * reasons: a node spec shared with the coverage test, a new default, a regenerated layout. The
 * book is printed, so the sessions it links to must change only when someone means them to.
 * Nothing here is shared with the gallery's specs, and the book sessions are not listed in the
 * gallery. bookSessions.guard.svelte.test.js loads every one through the real importer and
 * checks the numbers the book quotes, and (when the book's sources are on this machine) that
 * every file the book cites exists.
 *
 * DETERMINISM. All data come from seeded generators (mulberry32) or from files vendored in
 * src/lib/_demos/bookData/. crypto.randomUUID (output-column hashes, Enter Data columns) is
 * replaced by a counter for the run, so two runs write byte-identical files. The one input that
 * changes between releases is the version stamp (appConsts.version) that every session carries.
 *
 * Where a box quotes a figure or a worked example, the session holds that figure's data: the
 * seven counts of ch04, the 48 shifts of fig:ch15-prc, the melatonin profile of fig:ch15-dlmo,
 * the two records of fig:ch10-several (written by the book's figures/ch10_several_rhythms.py,
 * vendored as bookData/ch10-several-records.csv), and the aliasing record of fig:alias-periodogram
 * (the same seeded data as the gallery's aliasing workflow).
 */
import { describe, it, vi } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	core,
	appConsts,
	pushObj,
	outputCoreAsJson,
	createOrphanProcess,
	getProcessNodeGraph
} from '$lib/core/core.svelte.js';
import { Column } from '$lib/core/Column.svelte';
import { Plot } from '$lib/core/Plot.svelte';
import { TableProcess } from '$lib/core/TableProcess.svelte';
import { seriesChannelRefs } from '$lib/core/seriesChannelRefs.js';
import { layoutWorkspacePlots } from '$lib/core/workspaceLayout.js';
import { clearNotesFromPlots } from '$lib/core/notePlacement.js';
import { writeOutputColumn } from '$lib/tableProcesses/outputColumns.js';
import { loadProcesses } from '$test/processRegistry.js';
import { loadPlots } from '$test/plotRegistry.js';
import { loadTableProcesses } from '$test/tableProcessRegistry.js';
import { addCaptionNote } from './nodeDemoBuilders.js';

const BOOK_DIR = join(process.cwd(), 'static', 'sessions', 'book');
const DATA_DIR = join(process.cwd(), 'src', 'lib', '_demos', 'bookData');

const RAW = '#234154'; // raw data, navy (the gallery's palette)
const FIT = '#BE796B'; // fitted or derived, terracotta
const ALT = '#6A8D73'; // a second derived series, green

// --- deterministic data helpers ----------------------------------------------------------------
function mulberry32(seed) {
	return function () {
		seed |= 0;
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}
function normal(rng, mean = 0, sd = 1) {
	const u = Math.max(rng(), 1e-12);
	const v = rng();
	return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
const seq = (n, f) => Array.from({ length: n }, (_, i) => f(i));

// --- session-building helpers ------------------------------------------------------------------
function resetCore() {
	core.data = [];
	core.plots = [];
	core.tableProcesses = [];
	core.groups = [];
	core.notes = [];
	core.nodeNotes = {};
	core.orphanProcesses = [];
	core.storedValues = {};
	core.rawData = new Map();
	core.nodeLayout = {};
}

/** A source column holding `values`. Returns its id. */
function mkCol(type, values, name, extra = {}) {
	const c = new Column({ type, data: -1, ...extra });
	c.customName = name;
	core.rawData.set(c.id, values);
	c.data = c.id;
	core.data.push(c);
	return c.id;
}

function nameCol(id, name) {
	const c = core.data.find((cc) => cc.id === id);
	if (c) c.customName = name;
}

/** Run a table process (an analysis node) and bake its outputs. */
async function tp(name, args, displayName) {
	const node = new TableProcess({ name, args }, null);
	if (displayName) node.displayName = displayName;
	pushObj(node);
	await node.doProcess();
	return node;
}

/**
 * A free column-process node (Remove Outliers, Remove Trend, ...) on `inId`, named `nodeName`,
 * and its output column, named `outName`. Chain them by passing one's output id as the next
 * one's input.
 */
function processNode(name, inId, args, outName, nodeName) {
	const proc = createOrphanProcess(name, { inIN: [inId], ...args });
	if (nodeName) proc.displayName = nodeName;
	const out = new Column({
		type: 'number',
		producerNodeId: `process_${proc.id}`,
		producerPort: `out_${inId}`,
		producerArtifactKind: 'column'
	});
	out.customName = outName;
	core.data.push(out);
	return { proc, id: out.id };
}

/**
 * An Enter Data node holding typed-in columns, as a paste of several columns makes it: the
 * first column is the node's `result` output, the rest are `col_<j>` outputs.
 * @param {{name: string, values: any[]}[]} cols
 * @returns {{node: TableProcess, ids: number[]}}
 */
function enterData(cols, displayName) {
	const out = { result: -1 };
	for (let j = 1; j < cols.length; j++) out[`col_${j}`] = -1;
	const node = new TableProcess(
		{ name: 'BlankColumn', args: { N: cols[0].values.length, storedValueRefs: {}, out } },
		null
	);
	if (displayName) node.displayName = displayName;
	pushObj(node);
	const keys = ['result', ...cols.slice(1).map((_, j) => `col_${j + 1}`)];
	const ids = keys.map((k, j) => {
		const id = node.args.out[k];
		writeOutputColumn(id, [...cols[j].values], {
			type: cols[j].type ?? 'number',
			processHash: crypto.randomUUID()
		});
		nameCol(id, cols[j].name);
		return id;
	});
	node.args.valid = true;
	return { node, ids };
}

function setAxisLabels(p, axes) {
	if (!axes) return;
	if (axes.x != null && p.plot.xAxis) p.plot.xAxis.label = axes.x;
	if (axes.y != null && p.plot.yAxisLeft) p.plot.yAxisLeft.label = axes.y;
	if (axes.y != null && !p.plot.yAxisLeft && p.plot.yAxis) p.plot.yAxis.label = axes.y;
}

/** A scatterplot of explicit series: { x, y, label, kind: 'points'|'line', colour }. */
function scatterPlot(name, series, axes) {
	const p = new Plot({ name, type: 'scatterplot' });
	for (const s of series) {
		const isLine = s.kind === 'line';
		p.plot.addData({
			x: { refId: s.x },
			y: { refId: s.y },
			label: s.label,
			line: { colour: s.colour, draw: isLine, strokeWidth: isLine ? 2.5 : 2, stroke: 'solid' },
			points: { colour: s.colour, draw: !isLine, radius: 3, shape: 'circle' }
		});
	}
	setAxisLabels(p, axes);
	pushObj(p);
	return p;
}

function tablePlot(name, columnRefs) {
	const p = new Plot({ name, type: 'tableplot' });
	p.plot.columnRefs = [...columnRefs];
	p.plot.showCol = columnRefs.map(() => true);
	pushObj(p);
	return p;
}

/** A periodogram plot of one or more { time, values } pairs. */
function periodogramPlot(name, pairs, [min, max], step) {
	const p = new Plot({ name, type: 'periodogram' });
	for (const { time, values } of pairs) {
		p.plot.addData({ time: { refId: time }, values: { refId: values } });
	}
	p.plot.periodlimsIN = [min, max];
	p.plot.periodSteps = step;
	pushObj(p);
	return p;
}

function actogramPlot(name, pairs, { periodHrs = 24, doublePlot = 2 } = {}) {
	const p = new Plot({ name, type: 'actogram' });
	for (const { time, values } of pairs) {
		p.plot.addData({ time: { refId: time }, values: { refId: values } });
	}
	p.plot.periodHrs = periodHrs;
	p.plot.doublePlot = doublePlot;
	pushObj(p);
	return p;
}

/** Lomb-Scargle Rhythmicity Analysis with the period range the box names. */
function lsArgs(xIN, yIN, [periodMin, periodMax], periodStep) {
	return {
		xIN,
		yIN: [...yIN],
		analysis: 'periodogram',
		pgMethod: 'Lomb-Scargle',
		periodMin,
		periodMax,
		periodStep,
		pgBinSize: 0.25,
		pgAlpha: 0.05,
		preProcesses: [],
		out: { stat_peak_period: -1, stat_peak_power: -1, stat_peak_pvalue: -1 }
	};
}

/** See generateDemos prewarmWrapperNames: keeps serialisation from mutating state under DEV. */
function prewarmWrapperNames() {
	for (const plot of core.plots) {
		for (const series of plot.plot?.data ?? []) {
			for (const { holder: w } of seriesChannelRefs(series)) {
				if ('refId' in w && w.customName == null) {
					const real = core.data.find((c) => c.id === w.refId);
					w.customName = real ? `${real.name}` : 'col';
				}
			}
		}
	}
}

/** The caption every book session opens with: which box it belongs to, then what to do. */
let pendingCaption = null;
function caption(box, text) {
	pendingCaption = `From the book, ${box}.\n\n${text}`;
}

/** A caption note's height for its text: about 60 characters to a line at its 420 px width. */
function captionHeight(text) {
	const lines = text.split('\n').reduce((n, p) => n + Math.max(1, Math.ceil(p.length / 60)), 0);
	return 56 + 14 * lines;
}

/**
 * Lay the node graph out left to right in the order the data flow: a node's column is the
 * longest chain of wires from a source to it, plots in the last column, and within a column
 * nodes sit in the order of the rows that feed them. The boxes describe chains ("a preprocessing chain is a row of
 * connected nodes"), and the gallery's three-column layout (sources, operations, plots) stacks
 * a chain into one column with its wires crossing back and forth. Rows are generous because
 * nodes load expanded; on load the editor pushes any that still overlap down (settleOverlaps).
 */
function layoutByDepth() {
	const { nodes, connections } = getProcessNodeGraph();
	const ids = nodes.filter((n) => n.type !== 'note').map((n) => n.id);
	const into = new Map(ids.map((id) => [id, []]));
	for (const c of connections) {
		if (into.has(c.toId) && into.has(c.fromId) && c.fromId !== c.toId)
			into.get(c.toId).push(c.fromId);
	}
	const depth = new Map();
	const depthOf = (id, seen = new Set()) => {
		if (depth.has(id)) return depth.get(id);
		if (seen.has(id)) return 0; // a cycle never happens in a session; do not hang on one
		seen.add(id);
		const d = Math.max(-1, ...into.get(id).map((f) => depthOf(f, seen))) + 1;
		depth.set(id, d);
		return d;
	};
	const isPlot = (id) => nodes.find((n) => n.id === id)?.type === 'plot';
	const last = Math.max(0, ...ids.filter((id) => !isPlot(id)).map((id) => depthOf(id))) + 1;
	const COL_W = 400;
	const ROW_H = 460;
	const colOf = (id) => (isPlot(id) ? last : depthOf(id));
	// Column by column, each node's row follows the mean row of the nodes that feed it (sources
	// keep creation order), so a chain runs along one row instead of zig-zagging.
	const rowOf = new Map();
	const layout = {};
	for (let col = 0; col <= last; col++) {
		const members = ids.filter((id) => colOf(id) === col);
		const key = (id) => {
			const fed = into.get(id).filter((f) => rowOf.has(f));
			return fed.length ? fed.reduce((a, f) => a + rowOf.get(f), 0) / fed.length : -1;
		};
		const order = members
			.map((id, i) => ({ id, i, k: key(id) }))
			.sort((a, b) => a.k - b.k || a.i - b.i);
		order.forEach(({ id }, row) => {
			rowOf.set(id, row);
			layout[id] = { x: 60 + col * COL_W, y: 60 + row * ROW_H };
		});
	}
	core.nodeLayout = layout;
}

// --- the sessions ------------------------------------------------------------------------------
/**
 * One entry per session. `box` is the box's chapter and title (the line number moves as the book
 * is edited; the guard finds the box by its \ancirbooklink). `build` fills the (reset) core.
 */
const BOOK_SESSIONS = [
	{
		file: 'book-ch03-aliasing.json',
		chapter: 3,
		box: 'chapter 3, "Run it in AnCiR: sampling rate and aliasing"',
		title: 'Sampling rate and aliasing, one analysis per record',
		async build() {
			// The record of fig:alias-periodogram: the gallery's aliasing workflow data (same seed,
			// same draws in the same order), so the book's figure, this session and the gallery
			// example agree.
			const rng = mulberry32(67);
			const DAYS = 20;
			const fine = seq(DAYS * 48, (i) => i * 0.5);
			const signal = (h) => 50 + 40 * Math.sin((2 * Math.PI * h) / 24);
			const fineVals = fine.map((h) => Math.max(0, signal(h) + normal(rng, 0, 6)));
			const slow = seq(Math.floor((DAYS * 24) / 13), (i) => i * 13);
			const slowVals = slow.map((h) => Math.max(0, signal(h) + normal(rng, 0, 6)));

			const fineT = mkCol('number', fine, 'hour (30 min epochs)');
			const fineY = mkCol('number', fineVals, 'activity (30 min)');
			const slowT = mkCol('number', slow, 'hour (13 h epochs)');
			const slowY = mkCol('number', slowVals, 'activity (13 h)');

			periodogramPlot(
				'Periodogram: 30 min epochs',
				[{ time: fineT, values: fineY }],
				[10, 40],
				0.05
			);
			periodogramPlot('Periodogram: 13 h epochs', [{ time: slowT, values: slowY }], [10, 40], 0.05);

			const raFine = await tp(
				'RhythmicityAnalysis',
				lsArgs(fineT, [fineY], [10, 40], 0.05),
				'Rhythmicity Analysis: 30 min record'
			);
			const raSlow = await tp(
				'RhythmicityAnalysis',
				lsArgs(slowT, [slowY], [10, 40], 0.05),
				'Rhythmicity Analysis: 13 h record'
			);
			nameCol(raFine.args.out.stat_peak_period, '30 min: peak period (h)');
			nameCol(raSlow.args.out.stat_peak_period, '13 h: peak period (h)');
			tablePlot('Peak period of each record', [
				raFine.args.out.stat_peak_period,
				raFine.args.out.stat_peak_power,
				raSlow.args.out.stat_peak_period,
				raSlow.args.out.stat_peak_power
			]);
			caption(
				box(this),
				'One 24 h rhythm recorded twice: at 30-minute epochs (960 rows, 20 days) and every 13 h (36 rows, with their own noise). Each record has its own Rhythmicity Analysis node (Lomb-Scargle, 10 to 40 h) and Periodogram plot. The 30-minute record peaks at 24.0 h. The 13 h record has two peaks of equal height, near 24.0 h and 28.4 h, the alias 1/|1/24 - 1/13|; its node reports whichever is a hair higher.'
			);
		}
	},
	{
		file: 'book-ch04-time-zones.json',
		chapter: 4,
		box: 'chapter 4, "Run it in AnCiR: time zones and daylight saving"',
		title: 'A record across the end of daylight saving',
		async build() {
			// Three weeks of hourly activity written by a logger on UK local time, through the end
			// of British Summer Time (01:00 BST on Sunday 27 October 2024 became 01:00 GMT): the
			// text has no offset, and the hour 01:00 appears twice, in order. The wearer keeps
			// local time (active 07:00 to 23:00 local) on both sides of the change.
			const ZONE = 'Europe/London';
			const START = Date.UTC(2024, 9, 13, 23); // 00:00 BST on Monday 14 October 2024
			const N = 21 * 24 + 1; // the repeated hour adds one row to 21 local days
			const fmt = new Intl.DateTimeFormat('en-GB', {
				timeZone: ZONE,
				year: 'numeric',
				month: '2-digit',
				day: '2-digit',
				hour: '2-digit',
				minute: '2-digit',
				hourCycle: 'h23'
			});
			const local = (ms) => {
				const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
				return {
					text: `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`,
					hour: Number(p.hour)
				};
			};
			const rng = mulberry32(404);
			const rows = seq(N, (i) => local(START + i * 3600000));
			const text = rows.map((r) => r.text);
			const activity = rows.map(({ hour }) => {
				const awake = hour >= 7 && hour < 23;
				return Math.round(Math.max(0, awake ? 220 + normal(rng, 0, 45) : 12 + normal(rng, 0, 6)));
			});
			const FORMAT = 'YYYY-MM-DD HH:mm';
			const zonedT = mkCol('time', text, 'time (Europe/London)', {
				timeFormat: FORMAT,
				timeZone: ZONE
			});
			const asWrittenT = mkCol('time', [...text], 'time (as written)', { timeFormat: FORMAT });
			const act = mkCol('number', activity, 'activity');

			actogramPlot('Actogram: time read in Europe/London', [{ time: zonedT, values: act }]);
			actogramPlot('Actogram: time read as written', [{ time: asWrittenT, values: act }]);

			const npcra = await tp(
				'NonparametricRA',
				{
					xIN: zonedT,
					yIN: [act],
					epochHours: 1,
					period: 24,
					mWindow: 10,
					lWindow: 5,
					dayStart: 'midnight',
					dayStartTime: '00:00',
					preProcesses: [],
					out: { npcrax: -1, IS: -1, IV: -1, RA: -1, M10: -1, L5: -1, M10onset: -1, L5onset: -1 }
				},
				'Nonparametric RA: days from midnight'
			);
			const binArgs = (hours) => ({
				xIN: zonedT,
				yIN: [act],
				binMode: 'uniform',
				binSize: hours,
				binStart: 0,
				stepSize: hours,
				diffStep: false,
				cuts: [],
				aggFunction: 'mean',
				preProcesses: [],
				out: { binnedx: -1 }
			});
			const daily = await tp('BinnedData', binArgs(24), 'Bin Data: daily (24 h)');
			const hourly = await tp('BinnedData', binArgs(1), 'Bin Data: hourly (1 h)');
			nameCol(daily.args.out.binnedx, 'daily bin centre');
			nameCol(daily.args.out[`binnedy_${act}`], 'daily mean activity');
			nameCol(hourly.args.out.binnedx, 'hourly bin centre');
			tablePlot('Daily bins', [daily.args.out.binnedx, daily.args.out[`binnedy_${act}`]]);
			tablePlot('Rest-activity measures', [
				npcra.args.out.IS,
				npcra.args.out.IV,
				npcra.args.out.RA,
				npcra.args.out.M10onset,
				npcra.args.out.L5onset
			]);
			caption(
				box(this),
				'Three weeks of hourly activity from a logger on UK local time, through the end of daylight saving on Sunday 27 October 2024. The file has no offsets and writes 01:00 twice that night. The same text is imported twice: "time (Europe/London)" has its zone set (column properties), so the repeated hour is read in order as the first pass, then the second; "time (as written)" keeps the clock times exactly as written, with no daylight saving, so the two 01:00 rows share one time. Read the notes on the Europe/London actogram, Nonparametric RA (days from midnight) and the daily Bin Data: rows, days and daily bins are 24 h of elapsed time, so after the change they start at 23:00 local time. The hourly bins keep their clock times. Each bin is labelled by its centre, not its start: the daily bins read 12:00 local time before the change and 11:00 from the day of the change on (the bins after it start at 23:00 GMT), and the hourly bins read half past each hour.'
			);
		}
	},
	{
		file: 'book-ch04-preprocessing.json',
		chapter: 4,
		box: 'chapter 4, "Run it in AnCiR: a preprocessing chain you can inspect"',
		title: 'Remove Outliers on the seven counts, and a preprocessing chain',
		async build() {
			// Part 1: the worked example's seven counts, typed into Enter Data, through Remove
			// Outliers twice: the z-score rule (threshold 3) and the IQR fences (multiplier 1.5).
			const {
				ids: [counts]
			} = enterData(
				[{ name: 'count', values: [12, 15, 11, 14, 13, 16, 250] }],
				'Enter Data: the seven counts'
			);
			const z = processNode(
				'OutlierRemoval',
				counts,
				{ method: 'zscore', zThreshold: 3 },
				'count, z-score rule (3)',
				'Remove Outliers: z-score (3)'
			);
			const iqr = processNode(
				'OutlierRemoval',
				counts,
				{ method: 'iqr', iqrMultiplier: 1.5 },
				'count, IQR fences (1.5)',
				'Remove Outliers: IQR fences (1.5)'
			);
			tablePlot('The seven counts: z-score rule vs IQR fences', [counts, z.id, iqr.id]);

			// Part 2: a chain on a rhythmic, drifting record with three spikes and a 3 h logger gap.
			// The outlier rule runs on the residuals of Remove Trend, as the box advises.
			const rng = mulberry32(4120);
			const hours = seq(240, (i) => i);
			const SPIKES = new Set([37, 101, 170]);
			const GAP = new Set([130, 131, 132]);
			const record = hours.map((h) => {
				if (GAP.has(h)) return null;
				const v = 50 + 20 * Math.cos((2 * Math.PI * (h - 14)) / 24) + 0.12 * h + normal(rng, 0, 3);
				return SPIKES.has(h) ? v + 90 : v;
			});
			const hourId = mkCol('number', hours, 'hour');
			const raw = mkCol('number', record, 'signal');
			const detrended = processNode(
				'RemoveTrend',
				raw,
				{ xColId: hourId, model: 'linear' },
				'signal, trend removed',
				'Remove Trend: linear'
			);
			const cleaned = processNode(
				'OutlierRemoval',
				detrended.id,
				{ method: 'iqr', iqrMultiplier: 1.5 },
				'trend removed, outliers removed',
				'Remove Outliers: IQR on the residuals'
			);
			const interp = await tp(
				'Interpolate',
				{
					xIN: hourId,
					yIN: [cleaned.id],
					mode: 'fill',
					method: 'linear',
					step: 1,
					start: null,
					end: null,
					out: { interpx: -1 }
				},
				'Interpolate: fill the gaps'
			);
			const interpY = interp.args.out[`interpy_${cleaned.id}`];
			nameCol(interpY, 'gaps filled');
			const binned = await tp(
				'BinnedData',
				{
					xIN: interp.args.out.interpx,
					yIN: [interpY],
					binMode: 'uniform',
					binSize: 2,
					binStart: 0,
					stepSize: 2,
					diffStep: false,
					cuts: [],
					aggFunction: 'mean',
					preProcesses: [],
					out: { binnedx: -1 }
				},
				'Bin Data: 2 h means'
			);
			const binY = binned.args.out[`binnedy_${interpY}`];
			nameCol(binY, '2 h means');
			const smooth = await tp(
				'SmoothedData',
				{
					xIN: binned.args.out.binnedx,
					yIN: [binY],
					smootherType: 'whittaker',
					whittakerLambda: 100,
					whittakerOrder: 2,
					preProcesses: [],
					out: { smoothedx: -1 }
				},
				'Smooth Data: Whittaker'
			);
			const smoothY = smooth.args.out[`smoothedy_${binY}`];
			nameCol(smoothY, 'smoothed');

			scatterPlot(
				'1. Raw record',
				[{ x: hourId, y: raw, label: 'signal', kind: 'points', colour: RAW }],
				{ x: 'Hour', y: 'Signal' }
			);
			scatterPlot(
				'2. Trend removed',
				[{ x: hourId, y: detrended.id, label: 'trend removed', kind: 'points', colour: RAW }],
				{ x: 'Hour', y: 'Residual' }
			);
			scatterPlot(
				'3. Outliers removed (IQR on the residuals)',
				[{ x: hourId, y: cleaned.id, label: 'outliers removed', kind: 'points', colour: RAW }],
				{ x: 'Hour', y: 'Residual' }
			);
			scatterPlot(
				'4. Gaps filled',
				[
					{
						x: interp.args.out.interpx,
						y: interpY,
						label: 'gaps filled',
						kind: 'points',
						colour: RAW
					}
				],
				{ x: 'Hour', y: 'Residual' }
			);
			scatterPlot(
				'5. Binned and smoothed',
				[
					{ x: binned.args.out.binnedx, y: binY, label: '2 h means', kind: 'points', colour: RAW },
					{ x: smooth.args.out.smoothedx, y: smoothY, label: 'smoothed', kind: 'line', colour: FIT }
				],
				{ x: 'Hour', y: 'Residual' }
			);
			caption(
				box(this),
				'Top: the seven counts of the worked example (12, 15, 11, 14, 13, 16, 250) through Remove Outliers twice. The z-score rule (threshold 3) keeps 250; the IQR fences (multiplier 1.5) are 8 and 20, so 250 is removed. Below: a chain on a drifting rhythmic record with three spikes and a 3 h gap. Remove Trend, then Remove Outliers (IQR) on the residuals, Interpolate, Bin Data (2 h) and Smooth Data, with a scatterplot after each step. Click any node to change its settings and watch the plots below it.'
			);
		}
	},
	{
		file: 'book-ch06-surrogates.json',
		chapter: 6,
		box: 'chapter 6, "Run it in AnCiR: one record, three nulls"',
		title: 'Surrogate Test with 199 surrogates',
		async build() {
			// The intact record of the gallery's arrhythmic workflow (same seed and draws), so the
			// box's next step, the same test on that workflow's arrhythmic record, compares like
			// with like.
			const rng = mulberry32(43);
			const hours = seq(24 * 14, (i) => i);
			const intact = hours.map((h) => {
				const tod = h % 24;
				const active = tod >= 18 || tod < 6;
				return Math.max(0, (active ? 70 : 5) + normal(rng, 0, active ? 12 : 3));
			});
			const hourId = mkCol('number', hours, 'hour');
			const act = mkCol('number', intact, 'activity');
			// The node's defaults: block bootstrap with 12 h blocks, 199 surrogates, 20 to 28 h.
			const st = await tp(
				'SurrogateTest',
				{
					xIN: hourId,
					yIN: act,
					method: 'block',
					nSurrogates: 199,
					seed: 12345,
					blockLengthHours: 12,
					periodMin: 20,
					periodMax: 28,
					out: { pvalue: -1, observed: -1 }
				},
				'Surrogate Test'
			);
			nameCol(st.args.out.pvalue, 'p-value');
			nameCol(st.args.out.observed, 'observed band amplitude');
			scatterPlot(
				'Activity',
				[{ x: hourId, y: act, label: 'activity', kind: 'line', colour: RAW }],
				{ x: 'Hour', y: 'Activity' }
			);
			tablePlot('Surrogate Test result', [st.args.out.pvalue, st.args.out.observed]);
			caption(
				box(this),
				'A 14-day hourly activity record with a nocturnal rhythm, and a Surrogate Test with its defaults: block bootstrap with 12 h blocks, 199 surrogates, the largest spectral amplitude between 20 and 28 h, seed 12345. Note the p-value; with 199 surrogates the smallest possible is 1/200 = 0.005. Change the method to Shuffle and then to AR(1) red noise and compare. Then open "Workflow: arrhythmic record (negative control)", add a Surrogate Test to its arrhythmic record, and repeat.'
			);
		}
	},
	{
		file: 'book-ch10-several-components.json',
		chapter: 10,
		box: 'chapter 10, "Run it in AnCiR: one record, several components"',
		title: 'Several components in one record: records A and B',
		async build() {
			// The two records of fig:ch10-several, as the book's script writes them.
			const csv = readFileSync(join(DATA_DIR, 'ch10-several-records.csv'), 'utf8')
				.trim()
				.split('\n');
			const rows = csv.slice(1).map((l) => l.split(',').map(Number));
			const hourId = mkCol(
				'number',
				rows.map((r) => r[0]),
				'hours'
			);
			const aId = mkCol(
				'number',
				rows.map((r) => r[1]),
				'A'
			);
			const bId = mkCol(
				'number',
				rows.map((r) => r[2]),
				'B'
			);

			const dA = processNode(
				'RemoveTrend',
				aId,
				{ xColId: hourId, model: 'linear' },
				'A detrended',
				'Remove Trend: A'
			);
			const dB = processNode(
				'RemoveTrend',
				bId,
				{ xColId: hourId, model: 'linear' },
				'B detrended',
				'Remove Trend: B'
			);

			const fft = new Plot({ name: 'Fourier analysis: A and B detrended', type: 'fft' });
			fft.plot.addData({ time: { refId: hourId }, values: { refId: dA.id } });
			fft.plot.addData({ time: { refId: hourId }, values: { refId: dB.id } });
			pushObj(fft);

			const ra = await tp(
				'RhythmicityAnalysis',
				lsArgs(hourId, [dA.id, dB.id], [2, 30], 0.01),
				'Rhythmicity Analysis: Lomb-Scargle, 2 to 30 h'
			);
			periodogramPlot(
				'Lomb-Scargle periodogram, 2 to 30 h',
				[
					{ time: hourId, values: dA.id },
					{ time: hourId, values: dB.id }
				],
				[2, 30],
				0.01
			);

			const fixed = await tp(
				'Cosinor',
				{
					xIN: hourId,
					yIN: [dA.id, dB.id],
					Ncurves: 1,
					useFixedPeriod: true,
					fixedPeriod: 24,
					nHarmonics: 2,
					alpha: 0.05,
					outputX: -1,
					preProcesses: [],
					out: { cosinorx: -1, rsquared: -1 }
				},
				'Cosinor: fixed 24 h, 2 harmonics'
			);
			const free = await tp(
				'Cosinor',
				{
					xIN: hourId,
					yIN: [dA.id, dB.id],
					Ncurves: 3,
					useFixedPeriod: false,
					minPeriod: 2,
					maxPeriod: 30,
					alpha: 0.05,
					outputX: -1,
					preProcesses: [],
					out: { cosinorx: -1, period: -1, period_c2: -1, period_c3: -1, rsquared: -1 }
				},
				'Cosinor: free periods, 3 curves'
			);
			nameCol(fixed.args.out.rsquared, 'fixed 24 h + 12 h: R²');
			nameCol(free.args.out.period, 'free: period 1 (h)');
			nameCol(free.args.out.period_c2, 'free: period 2 (h)');
			nameCol(free.args.out.period_c3, 'free: period 3 (h)');
			nameCol(free.args.out.rsquared, 'free: R²');
			tablePlot('Fitted periods and R² (row 1 = A, row 2 = B)', [
				ra.args.out.stat_peak_period,
				fixed.args.out.rsquared,
				free.args.out.period,
				free.args.out.period_c2,
				free.args.out.period_c3,
				free.args.out.rsquared
			]);
			for (const [label, id, fx, fr] of [
				['A', dA.id, fixed, free],
				['B', dB.id, fixed, free]
			]) {
				scatterPlot(
					`Residuals of record ${label}: fixed 24 h + harmonic vs free periods`,
					[
						{
							x: hourId,
							y: fx.args.out[`resid_${id}`],
							label: 'fixed 24 h, 2 harmonics',
							kind: 'line',
							colour: RAW
						},
						{
							x: hourId,
							y: fr.args.out[`resid_${id}`],
							label: 'free periods, 3 curves',
							kind: 'line',
							colour: FIT
						}
					],
					{ x: 'Hours', y: 'Residual' }
				);
			}
			caption(
				box(this),
				'Records A and B of the figure "Several rhythms in one record" (20 days at 15 minutes; the book\'s script figures/ch10_several_rhythms.py, seed 20261208). Both carry a daily rhythm, a 6.7 h ultradian rhythm, a trend and noise; A has a 12 h harmonic, B a separate 12.4 h component. Remove Trend, then screen with the Fourier analysis plot and a Lomb-Scargle Rhythmicity Analysis widened to 2 to 30 h. Two Cosinor models: fixed 24 h with 2 harmonics (the 12 h term is forced to be a harmonic), and free periods with 3 cosine curves (each component has its own period, searched from 2 to 30 h). Compare the fitted periods and the residuals for A and B.'
			);
		}
	},
	{
		file: 'book-ch14-prc.json',
		chapter: 14,
		box: 'chapter 14, section "Phase response curves" (sec:prc), "Run it in AnCiR: fitting a PRC with the Cosinor node"',
		title: 'Fitting a phase response curve with the Cosinor node',
		async build() {
			// The 48 shifts of fig:ch15-prc (four animals at each of twelve circadian times), as the
			// figure prints them (two decimals).
			const PRC = [
				[0, [0.83, 0.55, 0.21, 0.99]],
				[2, [0.29, -0.15, 0.02, -0.26]],
				[4, [-0.17, -1.27, -0.16, -0.01]],
				[6, [0.31, -0.02, -0.1, 0.18]],
				[8, [0.16, 0.36, -0.4, 0.22]],
				[10, [-0.2, 0.12, 0.55, -0.33]],
				[12, [-0.72, -0.75, -0.26, -0.83]],
				[14, [-1.83, -2.18, -2.43, -1.39]],
				[16, [-1.77, -1.34, -1.28, -1.05]],
				[18, [-0.08, 0.16, -0.47, -0.18]],
				[20, [1.34, 1.36, 0.91, 1.52]],
				[22, [1.12, 1.56, 1.15, 1.75]]
			];
			const ct = PRC.flatMap(([c, s]) => s.map(() => c));
			const shift = PRC.flatMap(([, s]) => s);
			const {
				ids: [ctId, shiftId]
			} = enterData(
				[
					{ name: 'CT', values: ct },
					{ name: 'shift (h)', values: shift }
				],
				'Enter Data: stimulus CT and shift'
			);
			const cos = await tp(
				'Cosinor',
				{
					xIN: ctId,
					yIN: [shiftId],
					Ncurves: 1,
					useFixedPeriod: true,
					fixedPeriod: 24,
					nHarmonics: 2,
					alpha: 0.05,
					outputX: ctId,
					outputXMode: 'sequence',
					outputXStep: 0.1,
					preProcesses: [],
					out: { cosinorx: -1, rsquared: -1, pvalue: -1 }
				},
				'Cosinor: PRC, fixed 24 h, 2 harmonics'
			);
			const fitY = cos.args.out[`cosinory_${shiftId}`];
			nameCol(cos.args.out.cosinorx, 'CT (fit)');
			nameCol(fitY, 'fitted shift (h)');
			nameCol(cos.args.out.rsquared, 'R²');
			scatterPlot(
				'Phase response curve',
				[
					{ x: ctId, y: shiftId, label: 'measured shifts', kind: 'points', colour: RAW },
					{
						x: cos.args.out.cosinorx,
						y: fitY,
						label: 'two-harmonic fit',
						kind: 'line',
						colour: FIT
					}
				],
				{ x: 'Circadian time of the stimulus (h)', y: 'Phase shift (h)' }
			);
			tablePlot('Fit', [cos.args.out.rsquared, cos.args.out.pvalue]);
			caption(
				box(this),
				'The 48 simulated shifts of the figure "A simulated phase response curve" (four animals at each of twelve circadian times), typed into Enter Data as two columns. Circadian time is wired into xIN and the shifts into yIN of a Cosinor node with the fixed period on (24 h) and 2 harmonics; the scatterplot draws the fit over the points. Change the number of harmonics to 1 and to 3 and read rsquared each time (the book reports 40%, 88% and 89%).'
			);
		}
	},
	{
		file: 'book-ch15-dlmo.json',
		chapter: 15,
		box: 'chapter 15, "Run it in AnCiR: finding a threshold crossing"',
		title: 'Finding a melatonin threshold crossing',
		async build() {
			// The evening melatonin profile of fig:ch15-dlmo: half-hourly from 19:00, pg/mL.
			const t = seq(10, (i) => 19 + i * 0.5);
			const mel = [0.9, 1.3, 0.8, 1.2, 1.6, 2.4, 4.4, 7.5, 11.8, 15.1];
			const {
				ids: [tId, melId]
			} = enterData(
				[
					{ name: 'clock time (h)', values: t },
					{ name: 'melatonin (pg/mL)', values: mel }
				],
				'Enter Data: melatonin profile'
			);
			const cr = await tp(
				'Crossing',
				{
					xIN: tId,
					yIN: [melId],
					thresholdIN: [],
					groups: [[{ target: melId, isOperator: '>=', source: -1, value: 3 }]],
					persistence: 0,
					out: { breach: -1, crossing: -1, count: -1 }
				},
				'Crossing: melatonin at or above 3 pg/mL'
			);
			nameCol(cr.args.out.crossing, 'crossing (clock h)');
			nameCol(cr.args.out.breach, 'at or above 3');
			nameCol(cr.args.out.count, 'crossings');
			scatterPlot(
				'Melatonin profile',
				[{ x: tId, y: melId, label: 'samples', kind: 'line', colour: RAW }],
				{ x: 'Clock time (h)', y: 'Salivary melatonin (pg/mL)' }
			);
			tablePlot('Crossing', [cr.args.out.crossing, cr.args.out.count]);
			caption(
				box(this),
				'The evening profile of the figure "One evening melatonin profile and two onsets" (half-hourly from 19:00, pg/mL; clock time in hours, so 21.5 is 21:30). The Crossing node applies the rule "at or above 3" with no persistence. Its crossing output is 22, the first sample that meets the rule (22:00), not the interpolated crossing: between 21:30 (2.4) and 22:00 (4.4) the fixed threshold is crossed at 21.65 h, 21:39, which you work out by hand.'
			);
		}
	},
	{
		file: 'book-ch17-tests-disagree.json',
		chapter: 17,
		box: 'chapter 17, "Run it in AnCiR: running the tour"',
		title: 'A noise record and the tests that disagree about its largest peak',
		async build() {
			// Red noise with no rhythm: 14 days hourly, AR(1) with lag-one autocorrelation 0.86 and
			// marginal SD 1 around 10, like dataset B of pitfall 2. The book does not publish dataset
			// B's draws; this realisation (seed 40) tells the same story with its own numbers.
			const RHO = 0.86;
			const rng = mulberry32(40);
			let x = normal(rng, 0, 1);
			const innov = Math.sqrt(1 - RHO * RHO);
			const values = seq(336, (i) => {
				if (i > 0) x = RHO * x + normal(rng, 0, innov);
				return 10 + x;
			});
			const hourId = mkCol(
				'number',
				seq(336, (i) => i),
				'hour'
			);
			const y = mkCol('number', values, 'record (red noise)');

			periodogramPlot('Periodogram, 16 to 32 h', [{ time: hourId, values: y }], [16, 32], 0.05);
			actogramPlot('Actogram', [{ time: hourId, values: y }]);
			const ra = await tp(
				'RhythmicityAnalysis',
				lsArgs(hourId, [y], [16, 32], 0.05),
				'Rhythmicity Analysis: white-noise p'
			);
			const cos = await tp(
				'Cosinor',
				{
					xIN: hourId,
					yIN: [y],
					Ncurves: 1,
					useFixedPeriod: true,
					fixedPeriod: 24,
					nHarmonics: 1,
					alpha: 0.05,
					outputX: -1,
					preProcesses: [],
					out: { cosinorx: -1, rsquared: -1, pvalue: -1 }
				},
				'Cosinor: fixed 24 h'
			);
			const surrogate = (method, label) =>
				tp(
					'SurrogateTest',
					{
						xIN: hourId,
						yIN: y,
						method,
						nSurrogates: 199,
						seed: 12345,
						blockLengthHours: 12,
						periodMin: 20,
						periodMax: 28,
						out: { pvalue: -1, observed: -1 }
					},
					label
				);
			const shuffle = await surrogate('shuffle', 'Surrogate Test: shuffle');
			const ar1 = await surrogate('ar1', 'Surrogate Test: AR(1) red noise');
			nameCol(ra.args.out.stat_peak_period, 'peak period (h)');
			nameCol(ra.args.out.stat_peak_pvalue, 'Lomb-Scargle p (white noise)');
			nameCol(cos.args.out.pvalue, 'Cosinor 24 h p');
			nameCol(shuffle.args.out.pvalue, 'shuffle p');
			nameCol(ar1.args.out.pvalue, 'AR(1) red-noise p');
			tablePlot('Four tests of one peak', [
				ra.args.out.stat_peak_period,
				ra.args.out.stat_peak_pvalue,
				cos.args.out.pvalue,
				shuffle.args.out.pvalue,
				ar1.args.out.pvalue
			]);
			caption(
				box(this),
				'Pitfall 2. Fourteen days of hourly red noise (AR(1), lag-one autocorrelation 0.86, no rhythm). The Lomb-Scargle periodogram (16 to 32 h) has its largest peak near 23 h. Three tests that take "no rhythm" to mean independent noise call it significant: the Rhythmicity Analysis p-value, a Cosinor fixed at 24 h, and a Surrogate Test with shuffled surrogates. A Surrogate Test against AR(1) red noise, a null with the record\'s own autocorrelation, does not. All surrogate tests use 199 surrogates, 20 to 28 h, seed 12345.'
			);
		}
	},
	{
		file: 'book-ch17-reproducible-record.json',
		chapter: 17,
		box: 'chapter 17, "Run it in AnCiR: making a session the reproducible record"',
		title: 'A session as the reproducible record',
		async build() {
			// Raw 10-minute activity for 14 days with what a real record carries: a slow drift, two
			// glitches and a 2 h logger gap. Every cleaning step is a node.
			const rng = mulberry32(1717);
			const N = 14 * 144;
			const GLITCH = new Set([3 * 144 + 40, 9 * 144 + 100]);
			const hours = seq(N, (i) => i / 6);
			const activity = hours.map((h, i) => {
				if (i >= 6 * 144 + 60 && i < 6 * 144 + 72) return null; // 2 h gap
				const tod = h % 24;
				const active = tod >= 7 && tod < 23;
				const v = (active ? 120 : 15) + 0.15 * h + normal(rng, 0, active ? 25 : 6);
				return GLITCH.has(i) ? v + 900 : Math.max(0, v);
			});
			const hourId = mkCol('number', hours, 'hour');
			const raw = mkCol('number', activity, 'activity (raw)');

			const outliers = processNode(
				'OutlierRemoval',
				raw,
				{ method: 'iqr', iqrMultiplier: 1.5 },
				'outliers removed',
				'Remove Outliers: IQR (1.5)'
			);
			const interp = await tp(
				'Interpolate',
				{
					xIN: hourId,
					yIN: [outliers.id],
					mode: 'fill',
					method: 'linear',
					step: 1,
					start: null,
					end: null,
					out: { interpx: -1 }
				},
				'Interpolate: fill the gap'
			);
			const filled = interp.args.out[`interpy_${outliers.id}`];
			nameCol(filled, 'gap filled');
			const detrended = processNode(
				'RemoveTrend',
				filled,
				{ xColId: interp.args.out.interpx, model: 'linear' },
				'trend removed',
				'Remove Trend: linear'
			);

			// Main branch and its sensitivity copy: identical except the bin size (60 vs 15 minutes).
			const branch = async (binHrs, label) => {
				const b = await tp(
					'BinnedData',
					{
						xIN: interp.args.out.interpx,
						yIN: [detrended.id],
						binMode: 'uniform',
						binSize: binHrs,
						binStart: 0,
						stepSize: binHrs,
						diffStep: false,
						cuts: [],
						aggFunction: 'mean',
						preProcesses: [],
						out: { binnedx: -1 }
					},
					`Bin Data: ${label}`
				);
				const by = b.args.out[`binnedy_${detrended.id}`];
				nameCol(by, `${label} bins`);
				const c = await tp(
					'Cosinor',
					{
						xIN: b.args.out.binnedx,
						yIN: [by],
						Ncurves: 1,
						useFixedPeriod: true,
						fixedPeriod: 24,
						nHarmonics: 1,
						alpha: 0.05,
						permuteTest: true,
						nPermutations: 999,
						permutationSeed: 2024,
						permutationStatistic: 'rSquared',
						permutationScheme: 'block',
						outputX: -1,
						preProcesses: [],
						out: {
							cosinorx: -1,
							amplitude: -1,
							acrophase: -1,
							rsquared: -1,
							pvalue: -1,
							perm_pvalue: -1
						}
					},
					`Cosinor: ${label} bins (permutation seed 2024)`
				);
				nameCol(c.args.out.amplitude, `${label}: amplitude`);
				nameCol(c.args.out.acrophase, `${label}: acrophase (h)`);
				nameCol(c.args.out.perm_pvalue, `${label}: permutation p`);
				return { b, by, c };
			};
			const main = await branch(1, '60 min');
			const sens = await branch(0.25, '15 min');
			const st = await tp(
				'SurrogateTest',
				{
					xIN: main.b.args.out.binnedx,
					yIN: main.by,
					method: 'ar1',
					nSurrogates: 199,
					seed: 12345,
					blockLengthHours: 12,
					periodMin: 20,
					periodMax: 28,
					out: { pvalue: -1, observed: -1 }
				},
				'Surrogate Test: AR(1), seed 12345'
			);
			nameCol(st.args.out.pvalue, 'surrogate p (AR(1))');

			scatterPlot(
				'Raw record',
				[{ x: hourId, y: raw, label: 'raw', kind: 'points', colour: RAW }],
				{ x: 'Hour', y: 'Activity' }
			);
			scatterPlot(
				'Cleaned and binned: 60 vs 15 minute bins',
				[
					{
						x: sens.b.args.out.binnedx,
						y: sens.by,
						label: '15 min bins',
						kind: 'line',
						colour: ALT
					},
					{
						x: main.b.args.out.binnedx,
						y: main.by,
						label: '60 min bins',
						kind: 'line',
						colour: RAW
					}
				],
				{ x: 'Hour', y: 'Activity (detrended)' }
			);
			tablePlot('Main analysis and its sensitivity copy', [
				main.c.args.out.amplitude,
				main.c.args.out.acrophase,
				main.c.args.out.perm_pvalue,
				sens.c.args.out.amplitude,
				sens.c.args.out.acrophase,
				sens.c.args.out.perm_pvalue,
				st.args.out.pvalue
			]);
			caption(
				box(this),
				`The analysis is the graph. The raw import ("activity (raw)", 10-minute epochs, 14 days, two glitches and a 2 h gap) is cleaned only with nodes: Remove Outliers (IQR 1.5), Interpolate, Remove Trend, Bin Data. Every node that uses random numbers has its seed set and shown in its name: the Cosinor permutation tests (seed 2024) and the Surrogate Test (seed 12345). The sensitivity analysis is a duplicated branch that differs in one setting, 15 instead of 60 minute bins, side by side. Built with AnCiR ${appConsts.version}; record the version in your methods and deposit this file with the raw data.`
			);
		}
	}
];

/** The box a session belongs to, for its caption. */
function box(entry) {
	return entry.box;
}

describe.runIf(process.env.GEN_BOOK)('generate book sessions', () => {
	it('writes the book sessions + index.json', async () => {
		appConsts.processMap = await loadProcesses();
		appConsts.plotMap = await loadPlots();
		appConsts.tableProcessMap = await loadTableProcesses();
		// Deterministic ids for output-column hashes and Enter Data columns: two runs, one file.
		let uuid = 0;
		const spy = vi
			.spyOn(globalThis.crypto, 'randomUUID')
			.mockImplementation(() => `00000000-0000-4000-8000-${String(++uuid).padStart(12, '0')}`);
		try {
			mkdirSync(BOOK_DIR, { recursive: true });
			const manifest = [];
			for (const s of BOOK_SESSIONS) {
				resetCore();
				pendingCaption = null;
				await s.build();
				layoutByDepth();
				// After the layout: the caption takes a lane above it and pushes the nodes down.
				if (pendingCaption) {
					addCaptionNote(pendingCaption, { width: 420, height: captionHeight(pendingCaption) });
				}
				prewarmWrapperNames();
				layoutWorkspacePlots(core.plots);
				clearNotesFromPlots();
				writeFileSync(join(BOOK_DIR, s.file), outputCoreAsJson(), 'utf8');
				manifest.push({
					file: s.file,
					url: `sessions/book/${s.file}`,
					chapter: s.chapter,
					box: s.box,
					title: s.title
				});
			}
			const index = { version: 1, count: manifest.length, sessions: manifest };
			writeFileSync(join(BOOK_DIR, 'index.json'), JSON.stringify(index, null, 2) + '\n', 'utf8');
		} finally {
			spy.mockRestore();
		}
	}, 300_000);
});
