// @ts-nocheck
// Auto-wiring for a NEW analysis or plot (UX review 2026-12-18, U34).
//
// A node added from the palette used to arrive unwired even when the session left no choice:
// one data node holding one time column and one number column, and a Cosinor still showed
// "Select a column...". Here each node type says what its required inputs ARE (a time column,
// a number column, a category column), and a new node is wired only when every one of those
// inputs has exactly one candidate among the session's data. Anything else (two number
// columns, two data files, no time column) leaves the node unwired, as before: a wrong guess
// that computes silently is worse than an empty picker.
//
// Pure: the caller passes the canvas graph's nodes and a column lookup, so the rules and the
// registry-wide tests run without Svelte or a live session. The spawn side (one undo step with
// the creation, the notice) is in autoWireSpawn.js. Saved sessions are never touched: only a
// node being created goes through here.

/**
 * What each analysis needs to be wired automatically, by registry key: `{ argName: role }`,
 * role one of 'time' | 'number' | 'category'. The arg is one of the node's `columnIdFields`
 * (an `array` field gets `[id]`, a `scalar` field gets `id`). `null` means never auto-wire:
 * the node has no column inputs (a source), needs several columns of one kind whose order or
 * count matters (correlation, joins, reshapes), or takes values no column type identifies
 * (p-values, phase angles, cosinor parameters). Every registered analysis must have an entry;
 * autoWire.registry.test.js fails on a new node until its author decides.
 */
export const TP_AUTO_WIRE = Object.freeze({
	// A series over time: x is the time, y the values.
	AverageProfile: { xIN: 'time', yIN: 'number' },
	BinnedData: { xIN: 'time', yIN: 'number' },
	CircadianFunctionIndex: { xIN: 'time', yIN: 'number' },
	Cosinor: { xIN: 'time', yIN: 'number' },
	Crossing: { xIN: 'time', yIN: 'number' },
	DoubleLogistic: { xIN: 'time', yIN: 'number' },
	FitFunction: { xIN: 'time', yIN: 'number' },
	Interpolate: { xIN: 'time', yIN: 'number' },
	MarkNonWear: { xIN: 'time', yIN: 'number' },
	MovingAnalysis: { xIN: 'time', yIN: 'number' },
	NonparametricRA: { xIN: 'time', yIN: 'number' },
	Prewhitening: { xIN: 'time', yIN: 'number' },
	RectangularWave: { xIN: 'time', yIN: 'number' },
	RhythmicityAnalysis: { xIN: 'time', yIN: 'number' },
	SmoothedData: { xIN: 'time', yIN: 'number' },
	Split: { xIN: 'time', yIN: 'number' },
	SurrogateTest: { xIN: 'time', yIN: 'number' },
	TrendFit: { xIN: 'time', yIN: 'number' },
	// One number column described or tested on its own.
	DescribeData: { yIN: 'number' },
	NormalityTest: { yIN: 'number' },
	Threshold: { xIN: 'number' },
	// Values by group.
	GroupComparison: { xIN: 'category', yIN: 'number' },
	// Never automatically.
	BlankColumn: null,
	ChiSquared: null, // two category columns; which is the group and which the outcome is a choice
	CollectColumns: null,
	ColumnFunctions: null,
	ColumnSet: null,
	Correlation: null, // needs two or more columns
	CrossCorrelation: null, // two series whose order sets the sign of the lag
	FDRCorrection: null, // a column of p-values, which no column type identifies
	FormulaColumn: null,
	JoinData: null,
	LogisticRegression: null,
	LongToWide: null,
	PopulationCosinor: null, // per-subject cosinor parameters
	Random: null,
	RayleighTest: null, // phase angles or clock times of events, not a measured series
	SequenceColumn: null,
	SimulatedData: null,
	Sort: null,
	StoredValueGroup: null,
	WideToLong: null
});

/**
 * Plots, by plot type: `{ dataKey: role }`, the keys of the series object the plot's
 * `addData` takes (the catalog's PLOT_SPECS wire the same way). `null`: never automatically.
 */
export const PLOT_AUTO_WIRE = Object.freeze({
	scatterplot: { x: 'time', y: 'number' },
	actogram: { time: 'time', values: 'number' },
	periodogram: { time: 'time', values: 'number' },
	correlogram: { time: 'time', values: 'number' },
	fft: { time: 'time', values: 'number' },
	cwt: { x: 'time', y: 'number' },
	histogram: { column: 'number' },
	qqplot: { column: 'number' },
	boxplot: { x: 'category', y: 'number' },
	meansem: { x: 'category', y: 'number' },
	circularphase: null, // phase angles or event times
	correlationheatmap: null, // two or more columns
	pairsplot: null, // two or more columns
	tableplot: null // shows whatever the user picks
});

// Column processes (Add, Normalize, Remove trend...) are transforms the user points at a
// column of their choosing: a time column and a number column are both valid inputs, so no
// column is ever the obvious one. They are never auto-wired.

/** A field of a canvas node: the workflow graph spreads a node's meta onto it, the graph
 *  builder keeps it under `meta`; either is read. */
const field = (node, key) => node?.[key] ?? node?.meta?.[key];

/** The column type each role accepts. */
const ROLE_TYPES = {
	time: new Set(['time']),
	number: new Set(['number']),
	category: new Set(['category'])
};

/**
 * Every node on the canvas that offers columns, with those columns: each data node (a group of
 * imported columns, or a lone column), each source analysis (no column inputs, such as
 * Simulate Data), and, marked `derived`, the outputs of every other analysis or process
 * (metric outputs, one value per input, are left out). Derived columns count as candidates
 * too: with a Cosinor's fitted curve on the canvas, a new plot could mean the raw data or the
 * fit, so it is not wired unless the user selected the node they mean.
 *
 * @param {Array<object>} nodes  canvas graph nodes (getProcessNodeGraph().nodes)
 * @param {(id: number) => object|null|undefined} getColumn
 * @param {Map<string, object>} [tableProcessMap]  registry, to tell a source analysis
 * @returns {Array<{ nodeId: string, name: string, derived: boolean, columns: Array<{ id: number, type: string, name: string }> }>}
 */
export function collectDataSources(nodes, getColumn, tableProcessMap = new Map()) {
	const sources = [];
	const col = (id) => {
		const c = typeof id === 'number' && id >= 0 ? getColumn(id) : null;
		return c ? { id, type: c.type ?? null, name: c.displayName || c.name || String(id) } : null;
	};
	const outputs = (node) =>
		(field(node, 'outputColumns') ?? [])
			.filter((o) => !o.metric)
			.map((o) => col(o.colId))
			.filter(Boolean);
	for (const node of nodes ?? []) {
		const type = field(node, 'type');
		const name = node?.label || node?.id;
		if (type === 'group') {
			const ids = field(node, 'groupObj')?.sourceColumnIds ?? [];
			const columns = [...new Set(ids)].map(col).filter(Boolean);
			sources.push({ nodeId: node.id, name, derived: false, columns });
		} else if (type === 'data') {
			const c = col(field(node, 'refId'));
			if (c) sources.push({ nodeId: node.id, name: c.name, derived: false, columns: [c] });
		} else if (type === 'tableprocess' || type === 'process') {
			const tp = field(node, 'tpObj');
			const fields = tp ? (tableProcessMap.get?.(tp.name)?.definition?.columnIdFields ?? {}) : null;
			const takesColumns =
				!fields || (fields.scalar?.length ?? 0) + (fields.array?.length ?? 0) > 0;
			const columns = outputs(node);
			if (columns.length) sources.push({ nodeId: node.id, name, derived: takesColumns, columns });
		}
	}
	return sources;
}

/**
 * The wiring for a new node, or null when any required input is ambiguous or missing.
 *
 * Candidates come from the selected node when it offers columns (the user pointed at it: a
 * data node, or an analysis whose outputs the new node should follow), else from every node
 * that offers columns. Each role must then have exactly one column of its type. A recipe never asks two inputs for the same role, so one
 * column cannot be wired twice.
 *
 * @param {Record<string, string>|null|undefined} recipe  TP_AUTO_WIRE / PLOT_AUTO_WIRE entry
 * @param {ReturnType<typeof collectDataSources>} sources
 * @param {{ selectedNodeId?: string|null }} [opts]
 * @returns {null | { inputs: Record<string, number>, columns: Record<string, { id: number, type: string, name: string }>, source: string }}
 */
export function planAutoWire(recipe, sources, { selectedNodeId = null } = {}) {
	if (!recipe) return null;
	const roles = Object.entries(recipe);
	if (!roles.length) return null;
	const picked = sources.find((s) => s.nodeId === selectedNodeId);
	const scope = picked ? [picked] : (sources ?? []);
	const inputs = {};
	const columns = {};
	const from = new Set();
	for (const [key, role] of roles) {
		const accepts = ROLE_TYPES[role];
		if (!accepts) return null;
		const candidates = [];
		for (const s of scope) {
			for (const c of s.columns) if (accepts.has(c.type)) candidates.push({ c, s });
		}
		if (candidates.length !== 1) return null;
		inputs[key] = candidates[0].c.id;
		columns[key] = candidates[0].c;
		from.add(candidates[0].s.name);
	}
	return { inputs, columns, source: [...from].join(', ') };
}

/**
 * The args a new analysis gets from a plan: each `array` field as `[id]`, each `scalar` as `id`.
 * @param {{ inputs: Record<string, number> }} plan
 * @param {{ scalar?: string[], array?: string[] }} columnIdFields
 */
export function tpArgsFromPlan(plan, columnIdFields = {}) {
	const arrays = new Set(columnIdFields.array ?? []);
	const out = {};
	for (const [key, id] of Object.entries(plan?.inputs ?? {}))
		out[key] = arrays.has(key) ? [id] : id;
	return out;
}

/** The series object a new plot's `addData` gets from a plan: `{ key: { refId } }`. */
export function plotSeriesFromPlan(plan) {
	const out = {};
	for (const [key, id] of Object.entries(plan?.inputs ?? {})) out[key] = { refId: id };
	return out;
}

/**
 * The notice after a node was wired: "Added Cosinor and connected it to Temperature over
 * Date time." The wording names the columns the way the node's pickers do.
 * @param {string} nodeName
 * @param {{ columns: Record<string, { name: string, type: string }> }} plan
 * @param {Record<string, string>} recipe
 */
export function autoWireMessage(nodeName, plan, recipe) {
	const byRole = {};
	for (const [key, role] of Object.entries(recipe ?? {})) {
		if (plan?.columns?.[key]) byRole[role] = plan.columns[key].name;
	}
	let what = byRole.number ?? byRole.category ?? byRole.time ?? '';
	if (byRole.number && byRole.time) what = `${byRole.number} over ${byRole.time}`;
	else if (byRole.number && byRole.category) what = `${byRole.number} by ${byRole.category}`;
	return `Added ${nodeName} and connected it to ${what}.`;
}

/**
 * Whether a canvas node is an analysis, a column process or a plot: something the user made to
 * look at their data, as opposed to the data itself (a data node, a source analysis such as
 * Simulate Data) or a note.
 * @param {object} node  a canvas graph node
 * @param {Map<string, object>} [tableProcessMap]
 */
export function isAnalysisOrPlot(node, tableProcessMap = new Map()) {
	const type = field(node, 'type');
	if (type === 'plot' || type === 'process' || type === 'composite') return true;
	if (type !== 'tableprocess') return false;
	const fields =
		tableProcessMap.get?.(field(node, 'tpObj')?.name)?.definition?.columnIdFields ?? {};
	return (fields.scalar?.length ?? 0) + (fields.array?.length ?? 0) > 0;
}
