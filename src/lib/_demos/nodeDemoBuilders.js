// nodeDemoBuilders.js — shared builders for the gallery's node demos.
//
// Every column-process demo follows the same shape (mirroring the original "add"
// demo): a Sequence source for x, ONE source column for y, and the process as a
// free/orphan node that turns y into a result column (y → [Process] → result):
//
//   Sequence (x) ───────────────┐
//                                ├─→ Scatter (Before: x,y | After: x,result)
//   y (source) ──┬──────────────┘
//                └─→ [Process] ─→ result ─┬─→ Table (y, result)
//                                          └─→ (also on the scatter, as "After")
//
// This replaces the old before/after pattern that had THREE raw sources (index +
// input + result). Here there are only TWO sources (Sequence x, y); `result` is
// the process node's OUTPUT (a producer column), not a third source. All nodes
// load EXPANDED, and positions are baked with generous rows because the canvas
// auto-layout underestimates an expanded node's height.
import {
	core,
	pushObj,
	createOrphanProcess,
	getProcessNodeGraph,
	createNote,
	createGroup,
	absorbColumnIntoGroup
} from '$lib/core/core.svelte.js';
import { Column } from '$lib/core/Column.svelte';
import { Plot } from '$lib/core/Plot.svelte';
import { NODE_NOTES } from '$lib/_demos/nodeNotes.js';
import { TableProcess } from '$lib/core/TableProcess.svelte';
import { SAMPLE } from './nodeCatalog.js';

/**
 * Add the node's explanatory Note (from NODE_NOTES) to the demo canvas, sized
 * for a few sentences. No-op when the node has no note. Placed top-left so it
 * reads as the caption; the baked node layout starts below/right of it.
 * `options` are addCaptionNote's.
 */
export function addDemoNote(nodeId, options) {
	const text = NODE_NOTES[nodeId];
	if (!text) return;
	addCaptionNote(text, options);
}

/**
 * Add `text` as the session's caption Note, in a lane above the node graph (see addDemoNote).
 * The book-session generator captions its sessions with their own text, not a NODE_NOTES entry.
 * @param {string} text
 * @param {{width?: number, height?: number, analysisDrop?: number}} [options]
 *   width, height: the note's size (the default fits a few sentences).
 *   analysisDrop: how far below the row tops the analysis column starts, when this bakes the
 *   layout. At 0 the data, the first analysis and the first plot share a top edge, so the wires
 *   from the data to the plots run behind the analysis. A wire to the SECOND plot then meets the
 *   analysis at its input ports, next to the wire that does end there, and reads as a doubled
 *   connection. Dropped, the first plot's wires pass above the analysis and the second's go
 *   behind its title, clear of the ports (tests/e2e/doubled-wires.spec.js).
 */
export function addCaptionNote(text, { width = 360, height = 190, analysisDrop = 0 } = {}) {
	const NOTE_W = width;
	const NOTE_H = height;
	const NOTE_X = 40;
	const NOTE_Y = 24;
	const LANE = NOTE_Y + NOTE_H + 40; // vertical space to reserve above the graph

	// clear: false, the generator packs the plots afterwards and then gives the note its lane
	// (generateDemos tidyPlots, workspaceLayout.noteLaneLayout).
	createNote({ x: NOTE_X, y: NOTE_Y, text, clear: false });
	const n = core.notes[core.notes.length - 1];
	if (!n) return;
	n.width = NOTE_W;
	n.height = NOTE_H;

	// Position the note in a clear lane ABOVE the node graph so it reads as a
	// caption and never sits under a node. The note is driven by nodeLayout (the
	// WorkflowEditor honours saved positions), so pin it there and push the nodes
	// down by one note-lane. Two cases:
	//   • baked layout already present (TP / process demos) → shift it down.
	//   • empty layout (plot demos, which rely on the topo auto-layout) → bake a
	//     tidy columnar layout, already shifted below the lane.
	const existing = core.nodeLayout ?? {};
	const layout = {};
	if (Object.keys(existing).length > 0) {
		for (const [id, pos] of Object.entries(existing)) {
			layout[id] = { x: pos.x, y: (pos.y ?? 0) + LANE };
		}
	} else {
		const { nodes } = getProcessNodeGraph();
		const sources = [];
		const ops = [];
		const plots = [];
		for (const nd of nodes) {
			if (nd.type === 'plot') plots.push(nd.id);
			else if (isSourceNode(nd)) sources.push(nd);
			else ops.push(nd.id);
		}
		const COL = [60, 440, 820];
		const ROW = 500;
		stackSources(sources, layout, COL[0], LANE + 60, ROW);
		ops.forEach((id, i) => (layout[id] = { x: COL[1], y: LANE + 60 + analysisDrop + i * ROW }));
		plots.forEach((id, i) => (layout[id] = { x: COL[2], y: LANE + 60 + i * ROW }));
	}
	layout[n.id] = { x: NOTE_X, y: NOTE_Y };
	core.nodeLayout = layout;
}

/**
 * Put every loose SOURCE column into a data group named for its dataset (E5, 2026-12: "make all
 * data in examples be grouped, not separate columns"). An example then opens the way an imported
 * file does: one node holding the record's columns, not one node per column.
 *
 * A source column is one the demo created itself: not an analysis output (`tableProcessGUId`)
 * and not a node's result (`producerNodeId`); those are drawn inside the node that makes them
 * and stay there. Columns already in a group are left where they are, so a builder with two
 * datasets groups the first by hand (pass `ids`) and lets this collect the rest.
 *
 * Call it BEFORE any layout is baked (bakeLayoutFromGraph, addDemoNote): a grouped column has
 * no canvas node of its own, so the layout is keyed by the group. Column ids do not change.
 *
 * @param {string} name the group's name: the dataset's
 * @param {number[]|null} [ids] the columns to group; default every loose source column
 * @returns {string|null} the group's id, or null when there was nothing to group
 */
export function groupSourceColumns(name, ids = null) {
	const grouped = new Set((core.groups ?? []).flatMap((g) => g.sourceColumnIds ?? []));
	const loose = (
		ids ?? core.data.filter((c) => !c.tableProcessGUId && !c.producerNodeId).map((c) => c.id)
	).filter((id) => !grouped.has(id));
	if (!loose.length) return null;
	const groupId = createGroup({ name });
	for (const id of loose) absorbColumnIntoGroup(id, groupId);
	// As tall as its rows, so a two-column record is not a mostly empty card and a ten-column
	// one shows every column without scrolling. Past GROUP_MAX_ROWS the card scrolls.
	const group = core.groups.find((g) => g.id === groupId);
	if (group) group.height = groupCardHeight(loose.length);
	return groupId;
}

// A data group's card: its header, one row per column, and a little room under the last row.
const GROUP_HEADER = 28;
const GROUP_ROW = 24;
const GROUP_FOOT = 14;
const GROUP_MAX_ROWS = 16;
function groupCardHeight(rows) {
	return GROUP_HEADER + GROUP_ROW * Math.min(Math.max(rows, 1), GROUP_MAX_ROWS) + GROUP_FOOT;
}

/**
 * Stack the source nodes down the first column: a data group takes its own height (they are
 * short), anything else a full row, as before.
 */
function stackSources(sources, layout, x, top, row) {
	let y = top;
	for (const n of sources) {
		layout[n.id] = { x, y };
		y += n.type === 'group' ? (n.groupObj?.height ?? 180) + 60 : row;
	}
}

/** Canvas nodes that start a workflow: loose columns, data groups, and nodes with no input. */
function isSourceNode(n) {
	return (
		n.type === 'data' ||
		n.type === 'group' ||
		(n.type === 'tableprocess' && (n.ports?.inputs?.length ?? 0) === 0)
	);
}

/** The group that holds a single-node demo's sample columns (its own data, of no dataset). */
const SAMPLE_GROUP = 'Sample data';

// Deterministic RNG (seeded) so the fit demos' noisy data is stable across runs.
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

// Analyses that produce a fitted curve aligned to an x grid (raw points + fit
// line). Their y is made noisy so the fit visibly threads through the scatter.
const FIT_ANALYSES = new Set([
	'Cosinor',
	'FitFunction',
	'DoubleLogistic',
	'TrendFit',
	'SmoothedData',
	'BinnedData',
	'RectangularWave'
]);
// x+y → output analyses without a fitted curve (windowed / scalar outputs).
const SCALAR_ANALYSES = new Set(['MovingAnalysis', 'RhythmicityAnalysis']);
const isAnalysisTP = (name) => FIT_ANALYSES.has(name) || SCALAR_ANALYSES.has(name);

// Per-fit-analysis noisy y data (+ optional x override) and axis labels.
const FIT_DEMO = {
	Cosinor: {
		seed: 31,
		y: (rng) =>
			seq(50, (i) => 50 + 40 * Math.sin((2 * Math.PI * i) / 24 - Math.PI / 2) + normal(rng, 0, 7)),
		axes: { x: 'Hour', y: 'Activity' }
	},
	FitFunction: {
		seed: 32,
		y: (rng) =>
			seq(50, (i) => 50 + 40 * Math.sin((2 * Math.PI * i) / 24 - Math.PI / 2) + normal(rng, 0, 7)),
		axes: { x: 'Hour', y: 'Signal' }
	},
	DoubleLogistic: {
		seed: 33,
		y: (rng) =>
			seq(
				50,
				(i) =>
					25 + 50 / (1 + Math.exp(-(i - 12))) - 50 / (1 + Math.exp(-(i - 36))) + normal(rng, 0, 3)
			),
		axes: { x: 'Time', y: 'Level' }
	},
	TrendFit: {
		seed: 34,
		y: (rng) => seq(50, (i) => 5 + 1.8 * i + normal(rng, 0, 6)),
		axes: { x: 'x', y: 'y' }
	},
	SmoothedData: {
		seed: 35,
		y: (rng) => seq(50, (i) => 30 + 15 * Math.sin((2 * Math.PI * i) / 25) + normal(rng, 0, 6)),
		axes: { x: 'x', y: 'Value' }
	},
	BinnedData: {
		seed: 36,
		y: (rng) => seq(50, (i) => 50 + 40 * Math.sin((2 * Math.PI * i) / 24) + normal(rng, 0, 9)),
		axes: { x: 'x', y: 'Value' }
	},
	RectangularWave: {
		seed: 37,
		x: () => seq(48, (i) => i),
		y: (rng) => seq(48, (i) => (i % 24 < 12 ? 75 : 25) + normal(rng, 0, 5)),
		axes: { x: 'Hour', y: 'Signal' }
	}
};

const RAW_COLOUR = '#234154'; // navy — the input (Before)
const OUT_COLOUR = '#BE796B'; // terracotta — the processed result (After)

const resolve = (d) => (typeof d === 'function' ? d() : d);

// --- shared helpers ----------------------------------------------------------

/** A raw source column holding `values`, named `name`. Returns its id. */
function mkCol(type, values, name) {
	const c = new Column({ type, data: -1 });
	c.customName = name;
	core.rawData.set(c.id, values);
	c.data = c.id;
	if (type === 'time') c.timeFormat = 'YYYY-MM-DD[T]HH:mm:ss.SSS[Z]';
	core.data.push(c);
	return c.id;
}

// Build a scatterplot from explicit series. Each series may set `yAxis: 'right'`
// to plot on the second y-axis; `axes.yRight` labels it. Returns the Plot.
function scatterPlot(name, series, axes) {
	const p = new Plot({ name, type: 'scatterplot' });
	for (const s of series) {
		const isLine = s.kind === 'line';
		p.plot.addData({
			x: { refId: s.x },
			y: { refId: s.y },
			label: s.label,
			yAxis: s.yAxis || 'left',
			line: { colour: s.colour, draw: isLine, strokeWidth: isLine ? 2.5 : 2, stroke: 'solid' },
			points: { colour: s.colour, draw: !isLine, radius: 3, shape: 'circle' }
		});
	}
	if (axes?.x != null && p.plot.xAxis) p.plot.xAxis.label = axes.x;
	if (axes?.y != null && p.plot.yAxisLeft) p.plot.yAxisLeft.label = axes.y;
	if (axes?.yRight != null && p.plot.yAxisRight) p.plot.yAxisRight.label = axes.yRight;
	pushObj(p);
	return p;
}

/** Build a tableplot listing `columnRefs`. Returns the Plot. */
function tablePlot(name, columnRefs) {
	const p = new Plot({ name, type: 'tableplot' });
	p.plot.columnRefs = [...columnRefs];
	p.plot.showCol = p.plot.columnRefs.map(() => true);
	pushObj(p);
	return p;
}

// Pre-set customName on plot-wrapper columns so the `name` $derived short-circuits
// instead of mutating state during serialization (the generator runs under DEV).
function prewarmWrapperNames() {
	for (const plot of core.plots) {
		for (const series of plot.plot?.data ?? []) {
			for (const field of ['x', 'y']) {
				const w = series?.[field];
				if (w && typeof w === 'object' && 'refId' in w && w.customName == null) {
					const real = core.data.find((c) => c.id === w.refId);
					w.customName = real ? `${real.name}` : 'col';
				}
			}
		}
	}
}

function setAxisLabels(p, axes) {
	if (!axes) return;
	if (axes.x != null && p.plot.xAxis) p.plot.xAxis.label = axes.x;
	if (axes.y != null && p.plot.yAxisLeft) p.plot.yAxisLeft.label = axes.y;
	if (axes.y != null && !p.plot.yAxisLeft && p.plot.yAxis) p.plot.yAxis.label = axes.y;
}

// Bake a tidy left→right layout from the live node graph: source nodes (raw data
// + input-less generator TPs) in column 1, operations (processing TPs + free
// processes) in column 2, plots in column 3 — each column stacked with tall rows.
// Rows are generous (≈500px) because nodes load EXPANDED and the canvas
// auto-layout can't measure an expanded node's height; the WorkflowEditor
// `_importedLayout` restore honours these even for late-loading plot nodes.
// A node taller than its row (a Cosinor with many y-inputs) would still land on
// the next one, so on import WorkflowEditor measures the rendered nodes and pushes
// overlapping ones down (settleOverlaps.js); these rows are a starting point, not
// a guarantee. tests/e2e/demo-layout.spec.js checks shipped demos for overlaps.
function bakeLayoutFromGraph() {
	const { nodes } = getProcessNodeGraph();
	const sources = [];
	const ops = [];
	const plots = [];
	for (const n of nodes) {
		if (n.type === 'plot') plots.push(n.id);
		else if (isSourceNode(n)) sources.push(n);
		else ops.push(n.id);
	}
	const COL = [60, 440, 820];
	const ROW = 500;
	const layout = {};
	stackSources(sources, layout, COL[0], 60, ROW);
	ops.forEach((id, i) => (layout[id] = { x: COL[1], y: 60 + i * ROW }));
	plots.forEach((id, i) => (layout[id] = { x: COL[2], y: 60 + i * ROW }));
	core.nodeLayout = layout;
}

/** A Sequence source TP producing 0..count-1. Returns { nodeId, colId }. */
async function makeSequenceX(count, name = 'x') {
	const tp = new TableProcess(
		{
			name: 'SequenceColumn',
			args: { seqType: 'number', start: 0, step: 1, count, end: count - 1, out: { result: -1 } }
		},
		null
	);
	pushObj(tp);
	await tp.doProcess();
	const colId = tp.args.out.result;
	const col = core.data.find((c) => c.id === colId);
	if (col) col.customName = name;
	return { nodeId: `tableprocess_${tp.id}`, colId };
}

// --- the column-process demo -------------------------------------------------

/**
 * Build a column-process demo into the (reset) core. Async because the Sequence
 * source runs to bake its column.
 *
 * @param spec  a PROCESS_SPECS entry ({ name, colType, data, setup, needsOther })
 * @param display  the process display name (for plot titles)
 */
export async function buildProcessDemo(spec, display) {
	const data = resolve(spec.data);
	const N = data.length;

	// x — a Sequence source (0..N-1).
	const x = await makeSequenceX(N, 'x');

	// y — one source column holding the sample data.
	const yId = mkCol(spec.colType, [...data], 'y');

	// A second "reference" column for the rare cross-column process.
	let otherId = -1;
	if (spec.needsOther) {
		otherId = mkCol('number', SAMPLE.index(), 'reference');
	}

	// The process as a free/orphan node consuming y → result (a producer column).
	const args = { inIN: [yId] };
	spec.setup?.(args, { selfId: yId, otherId });
	const proc = createOrphanProcess(spec.name, args);
	const result = new Column({
		type: spec.colType,
		producerNodeId: `process_${proc.id}`,
		producerPort: `out_${yId}`,
		producerArtifactKind: 'column'
	});
	result.customName = `${display} result`;
	core.data.push(result);

	// Before/After scatter + a table of y alongside the result.
	const scatter = scatterPlot(
		`${display}: before vs after`,
		[
			{ x: x.colId, y: yId, label: 'Before', kind: 'points', colour: RAW_COLOUR },
			{ x: x.colId, y: result.id, label: 'After', kind: 'points', colour: OUT_COLOUR }
		],
		{ x: 'x', y: 'value' }
	);
	const table = tablePlot(`${display}: values`, [yId, result.id]);

	prewarmWrapperNames();
	groupSourceColumns(SAMPLE_GROUP);
	bakeLayoutFromGraph();
	addDemoNote(spec.name);
	return { proc, xId: x.colId, yId, resultId: result.id, scatter, table };
}

/**
 * Build a table-process (analysis) demo into the (reset) core.
 *
 * Analysis TPs (fit curves + windowed/scalar analyses) get the same shape as the
 * process demos: a Sequence x-source + one y source feeding the analysis node,
 * with a scatter + a table. Every other TP (sources, reshapers, multi-column,
 * categorical) keeps its natural structure and viz. All get a tidy baked layout.
 *
 * @param spec  a TP_SPECS entry
 * @param entry the tableProcessMap registry entry (for displayName / out keys)
 * @param display the TP display name
 */
export async function buildTPDemo(spec, entry, display) {
	if (spec.name === 'JoinData') return buildJoinDataDemo(display);
	if (spec.name === 'PopulationCosinor') return buildPopulationCosinorDemo(display);
	const isFit = FIT_ANALYSES.has(spec.name);
	const analysis = isAnalysisTP(spec.name);

	// Inputs. Analysis TPs use a Sequence x-source + one y source; everything else
	// builds its declared inputs as plain source columns.
	let ids;
	if (analysis) {
		const cfg = isFit ? FIT_DEMO[spec.name] : null;
		const yData = cfg ? cfg.y(mulberry32(cfg.seed)) : resolve(spec.inputs[1].data);
		const x = await makeSequenceX(yData.length, 'x');
		const yId = mkCol(spec.inputs[1].type, yData, 'y');
		ids = [x.colId, yId];
	} else {
		// Disambiguate when there's more than one input ("… input 1", "… input 2").
		ids = spec.inputs.map((inp, i) =>
			mkCol(
				inp.type,
				resolve(inp.data),
				spec.inputs.length > 1 ? `${display} input ${i + 1}` : `${display} input`
			)
		);
	}

	if (spec.needsStoredValues) {
		core.storedValues.demoSV1 = { staticValue: 12, source: 'manual' };
		core.storedValues.demoSV2 = { staticValue: 34, source: 'manual' };
	}

	const args = spec.args(ids);
	// Materialise the SAME fixed output ports a freshly-added node exposes. A demo
	// spec often lists only the primary output (e.g. `cosinorx`), but the node
	// definition may declare extra fixed scalar-metric ports (period, amplitude,
	// rsquared, pvalue …). The TableProcess constructor only creates columns for
	// keys already in args.out, so merge any missing definition-default out keys
	// here — otherwise the baked demo shows fewer ports than the palette node.
	const defOut = entry?.defaults?.get?.('out');
	if (defOut && args.out) {
		for (const key of Object.keys(defOut)) {
			if (!(key in args.out)) args.out[key] = -1;
		}
	}
	const tp = new TableProcess({ name: spec.name, args }, null);
	pushObj(tp);
	try {
		await tp.doProcess();
	} catch (err) {
		console.warn(`doProcess failed for ${spec.name}:`, err?.message ?? err);
	}

	const outIds = Object.values(tp.args.out ?? {}).filter((v) => typeof v === 'number' && v >= 0);

	if (isFit) {
		// raw points + fitted curve as a line, plus a table of y and the fit.
		const cfg = FIT_DEMO[spec.name];
		const xRaw = ids[0];
		const yRaw = ids[1];
		const xOut = tp.args.out[entry.xOutKey];
		const yOut = tp.args.out[(entry.yOutKeyPrefix ?? '') + yRaw];
		const series = [{ x: xRaw, y: yRaw, label: 'Data', kind: 'points', colour: RAW_COLOUR }];
		if (xOut >= 0 && yOut >= 0) {
			series.push({ x: xOut, y: yOut, label: display, kind: 'line', colour: OUT_COLOUR });
		}
		scatterPlot(`${display}: data + fit`, series, cfg.axes);
		tablePlot(`${display}: values`, yOut >= 0 ? [yRaw, yOut] : [yRaw]);
	} else if (spec.name === 'MovingAnalysis') {
		// Raw signal (left axis) + the windowed period output as a second series on
		// the right axis (movex → x, peak_period → y).
		const yId = ids[1];
		const movex = tp.args.out.movex;
		const period = tp.args.out[`${yId}_peak_period`];
		const series = [
			{ x: ids[0], y: ids[1], label: 'Signal', kind: 'points', colour: RAW_COLOUR, yAxis: 'left' }
		];
		if (movex >= 0 && period >= 0) {
			series.push({
				x: movex,
				y: period,
				label: 'Moving period',
				kind: 'line',
				colour: OUT_COLOUR,
				yAxis: 'right'
			});
		}
		scatterPlot(`${display}: signal + moving period`, series, {
			x: 'time',
			y: 'signal',
			yRight: 'period (h)'
		});
		tablePlot(`${display}: result`, outIds.length ? outIds : ids);
	} else if (spec.name === 'RhythmicityAnalysis') {
		// Two scatterplots: the raw signal, and the analysis output (periodogram:
		// power vs period).
		const yId = ids[1];
		const period = tp.args.out[`${yId}_period`];
		const power = tp.args.out[`${yId}_power`];
		scatterPlot(
			`${display}: signal`,
			[{ x: ids[0], y: ids[1], label: 'Signal', kind: 'points', colour: RAW_COLOUR }],
			{ x: 'time', y: 'signal' }
		);
		if (period >= 0 && power >= 0) {
			scatterPlot(
				`${display}: periodogram`,
				[{ x: period, y: power, label: 'Power', kind: 'line', colour: OUT_COLOUR }],
				{ x: 'period (h)', y: 'power' }
			);
		}
	} else if (spec.name === 'NonparametricRA') {
		// The average 24 h activity profile (npcrax → x, npcray → y) as a line —
		// the classic NPCRA view — plus a table of the scalar metrics.
		const yId = ids[1];
		const profX = tp.args.out.npcrax;
		const profY = tp.args.out[`npcray_${yId}`];
		if (profX >= 0 && profY >= 0) {
			scatterPlot(
				`${display}: average day`,
				[{ x: profX, y: profY, label: 'Average profile', kind: 'line', colour: OUT_COLOUR }],
				{ x: 'hour of day', y: 'activity' }
			);
		}
		const metricIds = ['IS', 'IV', 'RA', 'M10', 'L5']
			.map((k) => tp.args.out[k])
			.filter((v) => typeof v === 'number' && v >= 0);
		tablePlot(`${display}: metrics`, metricIds.length ? metricIds : outIds);
	} else if (spec.name === 'GroupComparison') {
		const p = new Plot({ name: `${display}: groups`, type: 'boxplot' });
		p.plot.addData({ x: { refId: ids[0] }, y: { refId: ids[1] } });
		setAxisLabels(p, { x: 'Group', y: 'Value' });
		// Show the pairwise significance bars — the whole point of a group comparison.
		p.plot.showSigBars = true;
		pushObj(p);
	} else if (spec.name === 'LogisticRegression') {
		// Fitted probability vs the linear predictor η, with the observed 0/1 outcomes overlaid.
		// fitted = sigmoid(η), so the fitted points trace the S-curve while the observed points
		// show the separation; this generalises to any number of predictors. The per-observation
		// columns fill when the demo loads (the component writes them on recompute).
		const etaId = tp.args.out.eta;
		const fittedId = tp.args.out.fitted;
		const outcomeId = tp.args.out.outcome;
		const series = [];
		if (etaId >= 0 && outcomeId >= 0)
			series.push({
				x: etaId,
				y: outcomeId,
				label: 'observed outcome',
				kind: 'points',
				colour: RAW_COLOUR
			});
		if (etaId >= 0 && fittedId >= 0)
			series.push({
				x: etaId,
				y: fittedId,
				label: 'fitted P(y=1)',
				kind: 'points',
				colour: OUT_COLOUR
			});
		if (series.length)
			scatterPlot(`${display}: fit`, series, { x: 'linear predictor (η)', y: 'P(y=1)' });
		const termIds = ['term', 'coef', 'oddsRatio', 'pvalue']
			.map((k) => tp.args.out[k])
			.filter((v) => typeof v === 'number' && v >= 0);
		if (termIds.length) tablePlot(`${display}: coefficients`, termIds);
	} else if (spec.name === 'Crossing') {
		// The canonical wiring from plan 2026-09-13: the series with the rule's
		// threshold as a horizontal reference line (typed, the same 20 the rule
		// uses) and every detection as a vertical line wired to `crossing`, so
		// what the node found is visible on the plot rather than only in a table.
		const p = scatterPlot(
			`${display}: signal + detections`,
			[{ x: ids[0], y: ids[1], label: 'Signal', kind: 'points', colour: RAW_COLOUR }],
			{ x: 'time (h)', y: 'activity' }
		);
		const threshold = spec.args(ids).groups?.[0]?.[0]?.value;
		if (Number.isFinite(threshold)) {
			const limit = p.plot.addOverlay('line', 'horizontal');
			limit.setTyped('at', threshold);
			limit.label = 'threshold';
			limit.colour = OUT_COLOUR;
		}
		const crossing = tp.args.out.crossing;
		if (crossing >= 0) {
			const events = p.plot.addOverlay('line', 'vertical');
			events.addWire('at', crossing);
			events.label = 'crossing';
		}
		tablePlot(`${display} result`, [...ids, ...outIds]);
	} else if (spec.name === 'MarkNonWear') {
		// The activity as recorded and with non-wear removed, on one clock axis (the removed
		// stretch shows as raw points with nothing over them), and the per-day wear table.
		const [t, y] = ids;
		const out = tp.args.out;
		// The catalog names its inputs (time, activity); the generic "<node> input n" names
		// would otherwise run into every output label ("Hours worn per day: Mark Non-wear input 2").
		spec.inputs.forEach((inp, i) => {
			const c = core.data.find((cc) => cc.id === ids[i]);
			if (c && inp.name) c.customName = inp.name;
		});
		const series = [{ x: t, y, label: 'as recorded', kind: 'points', colour: RAW_COLOUR }];
		if (out[`nwclean_${y}`] >= 0) {
			series.push({
				x: t,
				y: out[`nwclean_${y}`],
				label: 'without non-wear',
				kind: 'points',
				colour: OUT_COLOUR
			});
		}
		scatterPlot(`${display}: activity as recorded and without non-wear`, series, {
			x: 'time',
			y: 'activity'
		});
		const dayIds = ['nwday', `nwdata_${y}`, `nwworn_${y}`, `nwoff_${y}`, `nwpct_${y}`]
			.map((k) => out[k])
			.filter((v) => typeof v === 'number' && v >= 0);
		tablePlot(`${display}: wear per day`, dayIds);
	} else {
		tablePlot(`${display} result`, [...ids, ...outIds]);
	}

	prewarmWrapperNames();
	groupSourceColumns(SAMPLE_GROUP);
	bakeLayoutFromGraph();
	addDemoNote(spec.name);
	return { tp };
}

/**
 * The Join Data demo: hourly "ambient" temperature (A) and a 15 min "hive" temperature (B)
 * that follows it 2 h late, sampled 7 min past the quarter hour so the two never share a time.
 * Join Data puts all 360 rows on one time column; Bin Data at 1 h then averages both onto one
 * hourly grid, and the scatterplot shows the two hourly series side by side, the hive's peak
 * 2 h after the ambient one. Synthetic, seeded, deterministic.
 */
async function buildJoinDataDemo(display) {
	const H = 3600000;
	const T0 = Date.UTC(2024, 6, 1);
	const DAYS = 3;
	const LAG_H = 2;
	const rand = mulberry32(2039);
	const ambientAt = (h) => 14 + 6 * Math.sin((2 * Math.PI * (h - 9)) / 24);
	const iso = (ms) => new Date(ms).toISOString();

	const nA = DAYS * 24;
	const tA = mkCol(
		'time',
		Array.from({ length: nA }, (_, i) => iso(T0 + i * H)),
		'weather time'
	);
	const ambient = mkCol(
		'number',
		Array.from({ length: nA }, (_, i) => Math.round((ambientAt(i) + (rand() - 0.5)) * 100) / 100),
		'ambient temp'
	);
	const nB = DAYS * 96;
	const hourOfB = (i) => (7 + 15 * i) / 60;
	const tB = mkCol(
		'time',
		Array.from({ length: nB }, (_, i) => iso(T0 + Math.round(hourOfB(i) * H))),
		'hive time'
	);
	const hive = mkCol(
		'number',
		Array.from(
			{ length: nB },
			(_, i) =>
				Math.round((20 + 0.5 * ambientAt(hourOfB(i) - LAG_H) + 0.6 * (rand() - 0.5)) * 100) / 100
		),
		'hive temp'
	);

	const join = new TableProcess(
		{
			name: 'JoinData',
			args: {
				aTimeIN: tA,
				aValuesIN: [ambient],
				bTimeIN: tB,
				bValuesIN: [hive],
				pairing: {},
				shiftB: 0,
				sourceColumn: false,
				out: { jointime: -1, [`joined_${ambient}`]: -1, [`joined_${hive}`]: -1 }
			}
		},
		null
	);
	pushObj(join);
	await join.doProcess();
	const time = join.args.out.jointime;
	const jAmbient = join.args.out[`joined_${ambient}`];
	const jHive = join.args.out[`joined_${hive}`];

	const bin = new TableProcess(
		{
			name: 'BinnedData',
			args: {
				xIN: time,
				yIN: [jAmbient, jHive],
				binMode: 'uniform',
				binSize: 1,
				binStart: 0,
				stepSize: 1,
				diffStep: false,
				cuts: [],
				aggFunction: 'mean',
				out: { binnedx: -1 }
			}
		},
		null
	);
	pushObj(bin);
	await bin.doProcess();
	const bx = bin.args.out.binnedx;

	const plot = scatterPlot(
		`${display}: hourly ambient and hive`,
		[
			{
				x: bx,
				y: bin.args.out[`binnedy_${jAmbient}`],
				label: 'Ambient (1 h)',
				kind: 'line',
				colour: RAW_COLOUR,
				yAxis: 'left'
			},
			{
				x: bx,
				y: bin.args.out[`binnedy_${jHive}`],
				label: 'Hive (1 h)',
				kind: 'line',
				colour: OUT_COLOUR,
				yAxis: 'right'
			}
		],
		{ x: 'time', y: 'ambient temp (°C)', yRight: 'hive temp (°C)' }
	);
	// Both curves span their full axis, so the top-right legend would sit on a peak. Headroom
	// on both axes keeps the legend over empty space, inside a plot of the standard size.
	plot.plot.ylimsLeftIN = [5, 30];
	plot.plot.ylimsRightIN = [22, 36];

	prewarmWrapperNames();
	// Two recordings, two groups: each is what importing its file would give.
	groupSourceColumns('Weather station', [tA, ambient]);
	groupSourceColumns('Hive logger', [tB, hive]);
	bakeLayoutFromGraph();
	addDemoNote('JoinData');
	return { tp: join };
}

/**
 * The Population cosinor demo: ten simulated individuals, each a noisy 24 h rhythm sampled
 * hourly for four days, with their own MESOR, amplitude and peak time (peaks scattered around
 * hour 14). ONE Cosinor node fits all ten at a fixed 24 h period, so its mesor / amplitude /
 * acrophase / period ports each hold one value per individual; the Population cosinor node is
 * wired to those four ports and a table shows its result. Synthetic, seeded, deterministic.
 */
async function buildPopulationCosinorDemo(display) {
	const N_INDIVIDUALS = 10;
	const DAYS = 4;
	const rng = mulberry32(1982);
	const hours = seq(24 * DAYS, (i) => i);
	const hourId = mkCol('number', hours, 'hour');
	const yIds = seq(N_INDIVIDUALS, (s) => {
		const mesor = normal(rng, 10, 1);
		const amplitude = normal(rng, 3, 0.5);
		const peak = normal(rng, 14, 1.5);
		const values = hours.map(
			(h) =>
				Math.round(
					(mesor + amplitude * Math.cos((2 * Math.PI * (h - peak)) / 24) + normal(rng, 0, 1)) * 100
				) / 100
		);
		return mkCol('number', values, `individual ${s + 1}`);
	});
	const groupId = createGroup({ name: 'Ten individuals' });
	for (const id of [hourId, ...yIds]) absorbColumnIntoGroup(id, groupId);

	const cosinor = new TableProcess(
		{
			name: 'Cosinor',
			args: {
				xIN: hourId,
				yIN: [...yIds],
				Ncurves: 1,
				useFixedPeriod: true,
				fixedPeriod: 24,
				nHarmonics: 1,
				outputX: -1,
				// The metric out-keys this demo consumes (the constructor mints one column per key
				// present; the rest are added by the component when the session opens).
				out: { cosinorx: -1, mesor: -1, amplitude: -1, acrophase: -1, period: -1 }
			}
		},
		null
	);
	cosinor.displayName = 'Cosinor: each individual at 24 h';
	pushObj(cosinor);
	await cosinor.doProcess();

	// Every port a node added from the palette has (the constructor mints one column per key).
	const outKeys = Object.fromEntries(
		[
			'k',
			'mesor',
			'mesor_ciLow',
			'mesor_ciHigh',
			'amplitude',
			'amplitude_ciLow',
			'amplitude_ciHigh',
			'acrophase',
			'acrophase_ciLow',
			'acrophase_ciHigh',
			'F',
			'df1',
			'df2',
			'pvalue'
		].map((key) => [key, -1])
	);
	const population = new TableProcess(
		{
			name: 'PopulationCosinor',
			args: {
				mesorIN: cosinor.args.out.mesor,
				amplitudeIN: cosinor.args.out.amplitude,
				acrophaseIN: cosinor.args.out.acrophase,
				periodIN: cosinor.args.out.period,
				unit: 'hours',
				period: 24,
				alpha: 0.05,
				out: outKeys
			}
		},
		null
	);
	pushObj(population);
	await population.doProcess();

	const out = population.args.out;
	tablePlot(`${display} result`, [
		out.k,
		out.mesor,
		out.amplitude,
		out.amplitude_ciLow,
		out.amplitude_ciHigh,
		out.acrophase,
		out.acrophase_ciLow,
		out.acrophase_ciHigh,
		out.F,
		out.pvalue
	]);

	prewarmWrapperNames();
	// Left to right: the data, the per-individual fits, the population result, the table.
	const { nodes } = getProcessNodeGraph();
	const layout = {};
	const COL = { data: 60, cosinor: 440, population: 860, plot: 1280 };
	let dataRow = 0;
	for (const n of nodes) {
		if (n.id === `tableprocess_${cosinor.id}`) layout[n.id] = { x: COL.cosinor, y: 60 };
		else if (n.id === `tableprocess_${population.id}`) layout[n.id] = { x: COL.population, y: 60 };
		else if (n.type === 'plot') layout[n.id] = { x: COL.plot, y: 60 };
		else layout[n.id] = { x: COL.data, y: 60 + 500 * dataRow++ };
	}
	core.nodeLayout = layout;
	addDemoNote('PopulationCosinor');
	return { tp: population };
}
