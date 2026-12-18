// @ts-nocheck

import { countOp } from './opCounts.js';
import { OverlayClass } from '$lib/components/plotbits/Overlay.svelte';
import {
	plotMetricKeys,
	plotMetricLabel,
	plotMetricColumnName,
	plotOutputsAreMetric
} from '$lib/plots/plotMetricDefs.js';
import { createColumnNamer } from './outputLabels.js';
import { liveColumnNamerFor } from './columnNameTable.svelte.js';
import { tableTakesColumns } from '$lib/plots/Tableplot/tableSource.js';
import { seriesChannelRefs, plotInnerUsesColumn, isWiredRef } from './seriesChannelRefs.js';
import { inputPortDisplay } from './inputPortDisplay.js';
import {
	encodingPortName,
	encodedSeries,
	seriesEncoding,
	seriesEncodingColumn,
	ENCODING_CHANNELS
} from '$lib/components/plotbits/encodingHost.js';

/**
 * ProcessNode: a normalized node model used by the workflow layer.
 * This is intentionally independent from Column/Process/TableProcess classes
 * so workflow logic can reason about typed inputs/outputs without duplicating
 * edge-derivation code inside UI components.
 */
export class ProcessNode {
	constructor({
		id,
		kind,
		label,
		sublabel = '',
		ports = { inputs: [], outputs: [] },
		refId = null,
		meta = {}
	}) {
		this.id = id;
		this.kind = kind;
		this.label = label;
		this.sublabel = sublabel;
		this.ports = {
			inputs: ports.inputs ?? [],
			outputs: ports.outputs ?? []
		};
		this.refId = refId;
		this.meta = meta;
	}
}

function makeNodePort(name, direction, artifactKind = 'column', dynamic = false) {
	return { name, direction, artifactKind, dynamic };
}

// ---- Overlay ports (scatterplot reference lines / bands) ---------------------
//
// A plot's overlays (`plot.plot.overlays`, OverlayClass instances) each expose
// one INPUT port per channel of their current (kind, form), named
// `ov<overlayId>_<channelKey>` (e.g. `ov3_at`, `ov3_lower`). The channel list and
// its order come from `OverlayClass.channelsFor`, so the port emitter, the
// wire-apply paths in WorkflowEditor and the Overlays tab all read one table.
// There are no passthrough OUTPUT ports for overlay columns: an overlay is a
// reference mark, not a series to chain off.

const OVERLAY_PORT_RE = /^ov(\d+)_([A-Za-z]\w*)$/;

// The always-visible trailing "Line" drop target (plan B4, decision
// 2026-09-17): one port, display `line`, under a `Line` header after the
// named overlay groups, mirroring the empty "Series N+1" pair. Dropping a
// column on it CREATES a Line overlay in the host's default form (vertical, or
// horizontal on a categorical-x plot) wired into `at`
// (overlayWiring.applyOverlayWire); nothing is ever stored under the port
// itself, so it is deliberately NOT an `ov<id>_<key>` port: parseOverlayPort
// and resolveOverlayPort return null for it. Orientation is chosen in the
// control panel afterwards. NOT dynamic (decision 2026-09-18: a Line holds one
// column, so the port takes one drop at a time and WorkflowNode must not star
// it as "accepts one or more columns"); every drop makes its own Line.
export const NEW_LINE_PORT = 'ovnew_line';

/** True for the trailing "Line" drop port. */
export function isNewLinePort(portName) {
	return portName === NEW_LINE_PORT;
}

/** Whether a plot's inner data object carries overlays at all (scatterplot). */
export function supportsOverlays(inner) {
	return Array.isArray(inner?.overlays);
}

/** `ov<id>_<key>` for an overlay id and channel key. */
export function overlayPortName(overlayId, key) {
	return `ov${overlayId}_${key}`;
}

/** Parse an overlay port name into `{ id, key }`, or null for any other port. */
export function parseOverlayPort(portName) {
	const m = OVERLAY_PORT_RE.exec(portName ?? '');
	return m ? { id: Number(m[1]), key: m[2] } : null;
}

/**
 * Resolve an overlay port on a plot's inner data object to the overlay it
 * belongs to: `{ overlay, key, spec }` where `spec` is the channel spec
 * `{ key, axis, dynamic, display }` for the overlay's CURRENT form, or null
 * when the port is not an overlay port, the overlay is gone, or the channel no
 * longer exists (the form changed).
 */
export function resolveOverlayPort(inner, portName) {
	const parsed = parseOverlayPort(portName);
	if (!parsed) return null;
	const overlay = (inner?.overlays ?? []).find((o) => o?.id === parsed.id);
	if (!overlay) return null;
	const spec = OverlayClass.channelsFor(overlay.kind, overlay.form).find(
		(c) => c.key === parsed.key
	);
	return spec ? { overlay, key: parsed.key, spec } : null;
}

/** The refIds wired into an overlay channel (class instance or plain JSON). */
function overlayWiredRefIds(overlay, key) {
	if (typeof overlay?.wiredRefIds === 'function') return overlay.wiredRefIds(key);
	return (overlay?.channels?.[key]?.columns ?? []).map((c) => c?.refId);
}

/**
 * Unified slot layout for a GROUPED plot node (inputs carrying axis/series
 * metadata): both the left (input) rows and right (output) rows are assigned
 * absolute slot indices so each passthrough output sits BESIDE the series it
 * belongs to — x-out on the x-input row, y-outs from the ys row downward — and
 * metric outputs follow after all series instead of cutting across them.
 *
 * A series with more y outputs than input rows (multi-y sets have ONE dynamic
 * ys input row) stretches its block; the next series starts below. Renderer
 * (WorkflowNode) and edge anchoring (WorkflowEditor.getPortAnchorY) both use
 * this, so dots and wires always agree.
 *
 * @returns {{ inputRows: Array<{slot, kind: 'header'|'port', label?, port?}>,
 *             outputRows: Array<{slot, port}>, totalSlots: number }}
 */
export function plotNodeSlots(inputs = [], outputs = []) {
	const inputRows = [];
	const outputRows = [];

	// Series structure from the input ports (x starts a series, ys joins it).
	// Overlay ports (tagged `overlay: { id, name }`) are NOT series: they are
	// collected per overlay and laid out after the series groups, each under a
	// header carrying the overlay's name. The trailing "Line" drop port carries
	// `overlay: { id: null, name: 'Line' }` and so forms its own last group.
	// A PLAIN port (neither tag: a Histogram's or Q-Q plot's one dynamic `data`
	// port) leads, unheaded, as on an ungrouped node; an overlay host of that
	// kind is grouped only because of its overlay ports.
	const series = [];
	const overlayGroups = [];
	const plainInputs = [];
	for (const p of inputs) {
		if (p?.encoding) {
			// A series' encoding port (`enc<id>_colour` / `enc<id>_size`): a row of ITS series
			// block, under y.
			const s = series.find((ss) => ss.n === p.series);
			if (s) s.enc.push(p);
			else plainInputs.push(p);
		} else if (p?.overlay) {
			let g = overlayGroups.find((og) => og.id === p.overlay.id);
			if (!g) {
				g = { id: p.overlay.id, label: p.overlay.name, ports: [] };
				overlayGroups.push(g);
			}
			g.ports.push(p);
		} else if (p?.axis === 'x') series.push({ n: p.series, x: p, ys: null, enc: [] });
		else if (p?.axis === 'y' && series.length > 0) series[series.length - 1].ys = p;
		else if (!p?.axis) plainInputs.push(p);
	}

	// Outputs by series; metrics (and series-less passthroughs) go at the end.
	// (Plain object keyed by series number — local, non-reactive builder state.)
	const outBySeries = {};
	const tailOutputs = [];
	for (const o of outputs) {
		if (!o?.metric && o?.series != null) {
			const entry = (outBySeries[o.series] ??= { x: null, ys: [] });
			if (o.axis === 'x' && !entry.x) entry.x = o;
			else entry.ys.push(o);
		} else {
			tailOutputs.push(o);
		}
	}

	// The plain block: its ports from the top, with the series-less passthrough
	// outputs beside them (each wired column, as an ungrouped node lists them),
	// as tall as its longer side. Without plain inputs those outputs stay in the
	// tail, as before.
	let slot = 0;
	if (plainInputs.length > 0) {
		const plainOutputs = tailOutputs.filter((o) => !o?.metric);
		plainInputs.forEach((p, i) => inputRows.push({ slot: i, kind: 'port', port: p }));
		plainOutputs.forEach((o, i) => outputRows.push({ slot: i, port: o }));
		slot = Math.max(plainInputs.length, plainOutputs.length);
		tailOutputs.splice(0, tailOutputs.length, ...tailOutputs.filter((o) => o?.metric));
	}
	for (const s of series) {
		const outs = outBySeries[s.n] ?? { x: null, ys: [] };
		inputRows.push({ slot: slot++, kind: 'header', label: `Series ${s.n}` });
		inputRows.push({ slot, kind: 'port', port: s.x });
		if (outs.x) outputRows.push({ slot, port: outs.x });
		slot++;
		if (s.ys) inputRows.push({ slot, kind: 'port', port: s.ys });
		outs.ys.forEach((yPort, i) => outputRows.push({ slot: slot + i, port: yPort }));
		slot += Math.max(s.ys ? 1 : 0, outs.ys.length);
		// Colour-by ports close the series block, under the y row and its passthroughs (beside
		// a y passthrough they would read as its colour).
		s.enc.forEach((p) => inputRows.push({ slot: slot++, kind: 'port', port: p }));
	}
	// Orphan series-tagged outputs (series not among the input sets — shouldn't
	// happen, but never drop a port silently) join the tail.
	for (const [n, entry] of Object.entries(outBySeries)) {
		if (series.some((s) => String(s.n) === n)) continue;
		for (const o of [entry.x, ...entry.ys]) if (o) tailOutputs.push(o);
	}
	// Overlay groups: header (the overlay's name) then one row per channel port.
	// Nothing sits on the output side of these rows (no passthroughs for overlays).
	for (const g of overlayGroups) {
		inputRows.push({ slot: slot++, kind: 'header', label: g.label, overlayId: g.id });
		for (const p of g.ports) inputRows.push({ slot: slot++, kind: 'port', port: p });
	}
	for (const o of tailOutputs) {
		outputRows.push({ slot: slot++, port: o });
	}

	return { inputRows, outputRows, totalSlots: slot };
}

/**
 * Group plot data points by x.refId so each unique x forms a "set" with its
 * own `xN`/`ysN` port pair. Preserves the order in which xRefIds first appear
 * in the data array. Data points with no x ref (refId === -1 or null) form
 * their own "orphan" set keyed by -1, so the user can wire an x to them later.
 *
 * Shared by ProcessNode (port emission + connection routing) and WorkflowEditor
 * (apply/disconnect/edge-delete routing). Re-declared locally there to avoid
 * an extra import cycle.
 */
export function groupPlotData(data) {
	const groups = [];
	for (const dp of data ?? []) {
		const xRef = dp?.x?.refId ?? -1;
		let g = groups.find((gg) => gg.xRefId === xRef);
		if (!g) {
			g = { xRefId: xRef, dataPoints: [] };
			groups.push(g);
		}
		g.dataPoints.push(dp);
	}
	return groups;
}

function makePortsFromNodeSpec(nodeSpec = {}, fallback = { inputs: [], outputs: [] }) {
	const inputs = (nodeSpec.inputs ?? fallback.inputs ?? []).map((p) => {
		const port = makeNodePort(p.name, 'input', p.kind ?? 'column', p.cardinality === 'many');
		// A port is named for people (`display`) apart from its arg key, which must end in `IN`
		// for the wiring and the input scrubs to find it: xIN / yIN show as x / y, and a spec may
		// declare its own (Join Data's `aTimeIN` shows as "time A"). core/inputPortDisplay.js.
		const shown = inputPortDisplay(p);
		if (shown && shown !== p.name) port.display = shown;
		return port;
	});
	const outputs = (nodeSpec.outputs ?? fallback.outputs ?? []).map((p) =>
		makeNodePort(
			p.name,
			'output',
			p.kind ?? 'column',
			p.cardinality === 'many' || !!p.dynamicPrefix
		)
	);
	return { inputs, outputs };
}

function collectTableProcessInputRefs(tpArgs, nodeSpec) {
	const refs = [];
	const inputs = nodeSpec?.inputs ?? [];

	if (inputs.length === 0) {
		if (typeof tpArgs?.xIN === 'number') refs.push({ colId: tpArgs.xIN, port: 'xIN' });
		if (typeof tpArgs?.yIN === 'number') refs.push({ colId: tpArgs.yIN, port: 'yIN' });
		if (Array.isArray(tpArgs?.yIN)) {
			for (const colId of tpArgs.yIN) refs.push({ colId, port: 'yIN' });
		}
		if (Array.isArray(tpArgs?.xsIN)) {
			for (const colId of tpArgs.xsIN) refs.push({ colId, port: 'xsIN' });
		}
		return refs;
	}

	for (const input of inputs) {
		const port = input?.name;
		if (!port) continue;
		const value = tpArgs?.[port];
		if (Array.isArray(value)) {
			for (const item of value) {
				// FormulaColumn-style token arrays hold {type, id|value} objects; only
				// `col` tokens reference a column. Plain-number arrays (yIN, colIds,
				// valueColIds, …) fall through to the numeric branch unchanged.
				if (item && typeof item === 'object') {
					if (item.type === 'col' && typeof item.id === 'number')
						refs.push({ colId: item.id, port });
				} else {
					refs.push({ colId: item, port });
				}
			}
		} else {
			refs.push({ colId: value, port });
		}
	}

	return refs;
}

function makeProcessNodeHash(core) {
	let out = '';
	for (const col of core.data ?? []) {
		// `col.name` is included so renaming a data node invalidates the graph
		// cache and the node re-renders with the new label. customName mutates
		// col.name via Column's $derived; name flows through here.
		// `refUpToProcessId` is included so that creating, breaking, or moving
		// a tap point re-derives the graph (tap columns are hidden, and their
		// downstream wires reroute through process_<refUpToProcessId>.output).
		out += `c:${col.id}:${col.name ?? ''}:${col.refId ?? ''}:${col.refUpToProcessId ?? ''}:${col.isTap ? 't' : ''}:${col.tableProcessGUId ?? ''}:${col.getDataHash ?? ''}|`;
		for (const p of col.processes ?? []) {
			out += `p:${p.id}:${p.name}:${JSON.stringify(p.args ?? {})}|`;
		}
	}
	for (const tp of core.tableProcesses ?? []) {
		out += `tp:${tp.id}:${tp.name}:${tp.refTPId ?? ''}:${JSON.stringify(tp.args ?? {})}|`;
	}
	for (const plot of core.plots ?? []) {
		// Overlays are listed explicitly as well as through plot.plot's own toJSON:
		// their ports (`ov<id>_<key>`) depend on each overlay's form and wiring, so
		// adding one, changing its form or wiring a channel must re-derive the graph
		// whether or not the plot class serialises them.
		out += `pl:${plot.id}:${plot.type}:${JSON.stringify(plot.plot ?? {})}:${JSON.stringify(plot.setRefs ?? {})}:${JSON.stringify(plot.metricOut ?? {})}:${JSON.stringify(plot.plot?.overlays ?? [])}|`;
	}
	// Chained wires re-route consumer edges (plot passthrough → consumer).
	out += `cr:${JSON.stringify(core.chainRefs ?? [])}|`;
	// Notes and groups don't drive data flow but their presence/identity must
	// invalidate the graph cache so they appear / disappear as canvas nodes.
	for (const note of core.notes ?? []) {
		out += `n:${note.id}|`;
	}
	for (const group of core.groups ?? []) {
		const srcIds = (group.sourceColumnIds ?? []).join(',');
		const allIds = Array.isArray(group.allColumnIds) ? group.allColumnIds.join(',') : 'null';
		const collapsed = group.collapsed === true ? 'c' : 'e';
		out += `g:${group.id}:${group.name}:${group.width}:${group.height}:${srcIds}:${allIds}:${collapsed}|`;
	}
	// Orphan processes invalidate the graph when added, removed, or re-named.
	for (const p of core.orphanProcesses ?? []) {
		out += `op:${p.id}:${p.name}:${JSON.stringify(p.args ?? {})}|`;
	}
	// Composites: identity, name, collapse state, members, and interface port
	// ids all affect which nodes/edges render, so they invalidate the cache.
	for (const comp of core.composites ?? []) {
		const ins = (comp.interface?.inputs ?? []).map((p) => p.id).join(',');
		const outs = (comp.interface?.outputs ?? []).map((p) => p.id).join(',');
		out += `cmp:${comp.id}:${comp.name}:${comp.collapsed ? 'c' : 'e'}:${(comp.memberIds ?? []).join(',')}:${ins}:${outs}|`;
	}
	return out;
}

let _cachedHash = '';
let _cachedGraph = { nodes: [], connections: [] };
let _cachedNodeExecutionKeys = new Map();

function _safeJson(value) {
	try {
		return JSON.stringify(value ?? {});
	} catch (e) {
		// Non-serialisable state (circular ref?) degrades the execution key to a
		// lossy String() — dirty-detection still works but can over/under-fire, so
		// surface it in dev rather than hiding the malformed state.
		if (import.meta.env?.DEV) console.warn('ProcessNode: failed to serialise node state', value, e);
		return String(value);
	}
}

function _colDataHash(colById, colId) {
	const col = colById.get(colId);
	if (!col) return 'missing';
	return String(col.getDataHash ?? col.rawDataVersion ?? '0');
}

// `procParent()`: process id -> the first column (core.data order) whose processes hold it, as
// the linear find it replaces returned; built on first use, once per graph build. The find ran
// once per process node over every column's processes: O(process nodes x columns), a sixth of
// the load of a session with hundreds of transforms (exemplar study 54, 2026-12-06).
function buildNodeExecutionKey(core, node, colById, procParent) {
	// A builder node keeps its kind in `meta`; a workflow node (flatWorkflowNode) has it spread on.
	const meta = node.meta ?? node;
	if (meta.type === 'data') {
		const col = colById.get(node.refId);
		if (!col) return `data:${node.id}:missing`;
		return [
			`data:${node.id}`,
			String(col.getDataHash ?? ''),
			String(col.refId ?? ''),
			String(col.tableProcessGUId ?? ''),
			_safeJson(col.processes?.map((p) => ({ id: p.id, name: p.name, args: p.args })))
		].join('|');
	}

	if (meta.type === 'process') {
		const p = meta.processObj;
		if (!p) return `process:${node.id}:missing`;
		const parentCol = procParent().get(p.id);
		return [
			`process:${node.id}`,
			String(parentCol?.getDataHash ?? 'missing'),
			String(p.name ?? ''),
			_safeJson(p.args)
		].join('|');
	}

	if (meta.type === 'tableprocess') {
		const tp = meta.tpObj;
		if (!tp) return `tp:${node.id}:missing`;
		const inHashes = collectTableProcessInputRefs(tp.args, meta.nodeSpec)
			.filter(({ colId }) => typeof colId === 'number' && colId >= 0)
			.map(({ colId }) => _colDataHash(colById, colId));
		return [
			`tp:${node.id}`,
			String(tp.name ?? ''),
			String(tp.refTPId ?? ''),
			_safeJson(tp.args),
			inHashes.join(',')
		].join('|');
	}

	if (meta.type === 'plot') {
		const plot = meta.plotObj;
		if (!plot) return `plot:${node.id}:missing`;
		const refs = [];
		if (plot.type === 'tableplot') {
			for (const colId of plot.plot?.columnRefs ?? []) refs.push(_colDataHash(colById, colId));
		} else {
			// Every column channel of every series (seriesChannelRefs, the one list).
			for (const d of plot.plot?.data ?? []) {
				for (const { refId } of seriesChannelRefs(d)) {
					if (refId != null) refs.push(_colDataHash(colById, refId));
				}
			}
			// Overlay channels read columns too: a reference line wired to an
			// analysis output must redraw when that output's data changes.
			for (const ov of plot.plot?.overlays ?? []) {
				for (const { key } of OverlayClass.channelsFor(ov?.kind, ov?.form)) {
					for (const refId of overlayWiredRefIds(ov, key)) {
						if (refId != null) refs.push(_colDataHash(colById, refId));
					}
				}
			}
		}
		return [
			`plot:${node.id}`,
			String(plot.type ?? ''),
			_safeJson(plot.plot ?? {}),
			refs.join(',')
		].join('|');
	}

	return `node:${node.id}`;
}

/**
 * Build a normalized process-node graph from existing core classes.
 * Kept backward-compatible by preserving node IDs used by WorkflowEditor.
 */
export function getCachedProcessNodeGraph(core, appConsts) {
	const nextHash = makeProcessNodeHash(core);
	if (_cachedHash === nextHash) return _cachedGraph;
	const { nodes, connections, rawConnections } = buildGraph(core, appConsts);
	const executed = processNodeExecutionKeys(core, nodes, _cachedNodeExecutionKeys);
	_cachedHash = nextHash;
	_cachedNodeExecutionKeys = executed.keys;
	_cachedGraph = {
		nodes: nodes.map((n) => ({ ...flatWorkflowNode(n), executionKey: executed.keys.get(n.id) })),
		connections,
		rawConnections,
		changedNodeIds: executed.changedNodeIds
	};
	return _cachedGraph;
}

/**
 * The process-node graph of `core`, built from scratch: no cache, no execution keys. The
 * from-scratch side of the bookkeeping oracle (bookkeeping.oracle.svelte.test.js), and the
 * builder every cached or live graph comes from.
 */
export function buildProcessNodeGraph(core, appConsts) {
	const { nodes, connections, rawConnections } = buildGraph(core, appConsts);
	return { nodes: nodes.map(flatWorkflowNode), connections, rawConnections };
}

/**
 * Each node's execution key (its inputs' data hashes and its own settings), and the ids whose
 * key differs from `previous` (a Map id -> key): the nodes that recomputed since. `nodes` are
 * builder nodes or workflow nodes (buildProcessNodeGraph's).
 */
export function processNodeExecutionKeys(core, nodes, previous) {
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local lookup built and consumed here
	const colById = new Map();
	for (const c of core.data ?? []) if (c != null && !colById.has(c.id)) colById.set(c.id, c);
	let parents = null;
	const procParent = () => {
		if (parents) return parents;
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local lookup built and consumed here
		parents = new Map();
		for (const d of core.data ?? []) {
			for (const x of d?.processes ?? []) if (!parents.has(x.id)) parents.set(x.id, d);
		}
		return parents;
	};
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- plain snapshot compared in plain JS; never read reactively
	const keys = new Map();
	const changedNodeIds = [];
	for (const n of nodes) {
		const key = buildNodeExecutionKey(core, n, colById, procParent);
		keys.set(n.id, key);
		if (previous.get(n.id) !== key) changedNodeIds.push(n.id);
	}
	return { keys, changedNodeIds };
}

function buildGraph(core, appConsts) {
	countOp('graphBuilds');
	const nodes = [];
	const connections = [];
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local dedupe set for this graph build; never read reactively
	const seenConnections = new Set();
	// Display names for output columns and ports (UI-4): the node's label ("Cosinor fit: A1",
	// "R²") where the column still has its auto name, the user's name where they renamed it.
	// Display only: port names, keys and column ids below are unchanged.
	// id -> column, built once per graph build: every lookup below was a linear scan of
	// core.data, O(columns) per output row, input wire and execution key (exemplar sessions
	// with thousands of columns spent most of their load here, 2026-12-04). First match wins,
	// as find did.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local lookup built and consumed inside this pure graph builder
	const colById = new Map();
	for (const c of core.data ?? []) if (c != null && !colById.has(c.id)) colById.set(c.id, c);
	// The live session's names are already worked out once for every reader
	// (columnNameTable.svelte.js); a graph built for another session names its own.
	const displayName =
		liveColumnNamerFor(core) ?? createColumnNamer(core, { byId: (id) => colById.get(id) });

	// ORDER MATTERS in this block: tpOutputColIds/tpOutputColToTP,
	// absorbedColToGroup, tapColMeta and producerColMeta must ALL be fully
	// populated before the node/edge construction below first calls
	// columnSourceRef() — it silently falls back to the standalone data_<colId>
	// node for any colId missing from these maps, which mis-routes wires rather
	// than erroring. Add any new column-routing lookup here, not further down.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local lookup built and consumed inside this pure graph builder
	const tpOutputColIds = new Set();
	// colId → { nodeId, port } pointing at the producing TP node's inline
	// output-column row. TP output columns render as rows INSIDE the TP node
	// (flowtest Group-style), not as standalone data_<colId> nodes, so every
	// downstream consumer anchors its wire on the TP node's `col_<colId>` port.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local lookup built and consumed inside this pure graph builder
	const tpOutputColToTP = new Map();
	const collectTPOutputs = (tp) => {
		const tpNodeId = `tableprocess_${tp.id}`;
		for (const colId of Object.values(tp.args?.out ?? {})) {
			if (colId != null && colId >= 0) {
				tpOutputColIds.add(colId);
				tpOutputColToTP.set(colId, { nodeId: tpNodeId, port: `col_${colId}` });
			}
		}
	};
	for (const tp of core.tableProcesses ?? []) collectTPOutputs(tp);

	// Plot metric out-columns (peak stats — see plots/plotMetricOutputs.svelte.js)
	// live as `col_<colId>` output ports on the OWNING PLOT node, exactly like TP
	// output columns live on their TP node: no standalone data_<colId> node, and
	// consumer wires route to the plot node's port via columnSourceRef.
	// (Plain object keyed by colId — local, non-reactive builder state.)
	const plotMetricColRefs = {};
	for (const plot of core.plots ?? []) {
		for (const colId of Object.values(plot.metricOut ?? {})) {
			if (colId != null && colId >= 0) {
				plotMetricColRefs[colId] = { nodeId: `plot_${plot.id}`, port: `col_${colId}` };
			}
		}
	}

	// Chained wires (core.chainRefs): a consumer input wired FROM a plot's
	// passthrough port draws its edge from that plot node. Honoured only while
	// the via-plot still shows the column (reconcileChainRefs prunes/follows;
	// this is just the render-time validation so a half-stale entry can never
	// draw a port that doesn't exist).
	const chainRouteByTarget = {}; // `${toId}|${toPort}|${colId}` → { nodeId, port }
	for (const entry of core.chainRefs ?? []) {
		const viaPlot = (core.plots ?? []).find((p) => p.id === entry.viaPlotId);
		if (!viaPlot) continue;
		if (!plotInnerUsesColumn(viaPlot.plot, entry.colId)) continue;
		chainRouteByTarget[`${entry.toId}|${entry.toPort}|${entry.colId}`] = {
			nodeId: `plot_${viaPlot.id}`,
			port: `col_${entry.colId}`
		};
	}

	// Map colId → owning groupId for any column absorbed as a Source-group row.
	// Standalone `data_${col.id}` nodes are suppressed for absorbed columns; edges
	// that previously emitted from those data nodes get re-routed to a per-row
	// output port on the owning group (`col_${colId}`). Table-process / plot
	// output columns are never absorbable here (they have no standalone data
	// node to drag from), so we just ignore those entries.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local lookup built and consumed inside this pure graph builder
	const absorbedColToGroup = new Map();
	for (const group of core.groups ?? []) {
		for (const colId of group.sourceColumnIds ?? []) {
			if (typeof colId !== 'number') continue;
			if (tpOutputColIds.has(colId)) continue;
			if (plotMetricColRefs[colId]) continue;
			absorbedColToGroup.set(colId, group.id);
		}
	}

	// Tap columns: hidden from the canvas, used as an internal carrier so a
	// process inserted by single-edge splice doesn't have to physically join
	// the source column's process chain (which would re-route every other
	// consumer of that source). Two ways a column qualifies:
	//   - `refUpToProcessId` set & non-broken: tap exposes refColumn's state
	//     truncated AFTER that process id.
	//   - `isTap === true`: synthetic tap (the only way to mark a tap whose
	//     source has no processes — refUpToProcessId is null in that case).
	// Broken taps (refUpToProcessId === -1) are skipped so their consumers
	// fall back to the normal data_X path (where getData() returns []).
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local lookup built and consumed inside this pure graph builder
	const tapColMeta = new Map(); // colId → { refId, refUpToProcessId }
	for (const col of core.data ?? []) {
		const hasUpTo = col.refUpToProcessId != null && col.refUpToProcessId !== -1;
		if (hasUpTo || (col.isTap === true && col.refId != null)) {
			tapColMeta.set(col.id, {
				refId: col.refId,
				refUpToProcessId: hasUpTo ? col.refUpToProcessId : null
			});
		}
	}

	// Producer columns (dataflow model): a column whose value IS the output of a
	// node (producerNodeId/producerPort), with no rawData/ref of its own. Like
	// taps, they are model-only on the canvas — represented by the producing
	// node's output port, not a standalone data_<id> node. Consumer wires route
	// through columnSourceRef → the producing node's output.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local lookup built and consumed inside this pure graph builder
	const producerColMeta = new Map(); // colId → { nodeId, port }
	for (const col of core.data ?? []) {
		if (
			col.producerNodeId != null &&
			col.refId == null &&
			col.data == null &&
			!tapColMeta.has(col.id)
		) {
			producerColMeta.set(col.id, {
				nodeId: col.producerNodeId,
				port: col.producerPort || 'output'
			});
		}
	}

	// Resolve a column's "starting" canvas node + port. For absorbed columns
	// this is the owning group's per-row output port; for tap columns we
	// route to the source's pipeline end (either a specific process for
	// truncated taps, or the source's own last process / data node for
	// synthetic full-pass taps); otherwise it's the standalone
	// `data_${col.id}` node's `column` port.
	function columnSourceRef(colId) {
		const tap = tapColMeta.get(colId);
		if (tap) {
			if (tap.refUpToProcessId != null) {
				return { nodeId: `process_${tap.refUpToProcessId}`, port: 'output' };
			}
			// Synthetic raw-data tap: chain wire comes from the source's
			// last-process output, OR from the source's own data node if
			// the source has no processes. Recurse so absorbed/tap chains
			// of taps still resolve.
			const refCol = colById.get(tap.refId);
			if (refCol && (refCol.processes ?? []).length > 0) {
				const last = refCol.processes[refCol.processes.length - 1];
				return { nodeId: `process_${last.id}`, port: 'output' };
			}
			return columnSourceRef(tap.refId);
		}
		const gid = absorbedColToGroup.get(colId);
		if (gid) return { nodeId: gid, port: `col_${colId}` };
		// TP-output column: route to the producing TP node's inline row port.
		const tpRef = tpOutputColToTP.get(colId);
		if (tpRef) return { nodeId: tpRef.nodeId, port: tpRef.port };
		// Plot metric column: route to the owning plot node's metric port.
		const plotRef = plotMetricColRefs[colId];
		if (plotRef) return { nodeId: plotRef.nodeId, port: plotRef.port };
		// Producer column: route to the producing node's output port.
		const prod = producerColMeta.get(colId);
		if (prod) return { nodeId: prod.nodeId, port: prod.port };
		return { nodeId: `data_${colId}`, port: 'column' };
	}

	for (const col of core.data ?? []) {
		if (tpOutputColIds.has(col.id)) continue;
		// Plot metric columns render as output ports on their plot node.
		if (plotMetricColRefs[col.id]) continue;
		// Columns absorbed by a group render as inline rows on that group, not
		// as standalone canvas nodes.
		if (absorbedColToGroup.has(col.id)) continue;
		// Tap columns are model-only: hidden on the canvas, with their consumer
		// wires re-routed via columnSourceRef to come from process_<...>.output.
		if (tapColMeta.has(col.id)) continue;
		// Producer columns are likewise model-only: represented by the producing
		// node's output port, not a standalone data node.
		if (producerColMeta.has(col.id)) continue;
		nodes.push(
			new ProcessNode({
				id: `data_${col.id}`,
				kind: 'data',
				label: col.name,
				ports: {
					inputs: [],
					outputs: [makeNodePort('column', 'output', 'column')]
				},
				refId: col.id,
				meta: {
					type: 'data',
					refId: col.id
				}
			})
		);
	}

	for (const col of core.data ?? []) {
		for (const p of col.processes ?? []) {
			const entry = appConsts.processMap.get(p.name);
			const ports = makePortsFromNodeSpec(entry?.nodeSpec, {
				inputs: [{ name: 'input', kind: 'column', cardinality: 'one' }],
				outputs: [{ name: 'output', kind: 'column', cardinality: 'one' }]
			});
			nodes.push(
				new ProcessNode({
					id: `process_${p.id}`,
					kind: 'process',
					label: p.displayName || p.name,
					ports,
					refId: p.id,
					meta: {
						type: 'process',
						refId: p.id,
						processObj: p,
						processName: p.name
					}
				})
			);
		}
	}

	// Free (orphan) process nodes: dataflow operations not owned by a column.
	// They FAN OUT — one growing `input` port (accepts several columns) and one
	// paired output port per wired column. Each output is named after the producer
	// column it feeds (`out_<inputColId>`, or legacy `output`) and labelled with
	// that input column's name, so a node adding a constant to A and B shows two
	// outputs "A" and "B". A fresh node (no inputs yet) shows a single open output.
	for (const p of core.orphanProcesses ?? []) {
		const procNodeId = `process_${p.id}`;
		const producerCols = (core.data ?? []).filter(
			(c) => c.producerNodeId === procNodeId && c.refId == null && c.data == null
		);
		const fallbackIn = Array.isArray(p.args?.inIN) ? p.args.inIN[0] : p.args?.inIN;
		const colOutputs = producerCols.map((pc) => {
			const port = makeNodePort(pc.producerPort || 'output', 'output', 'column', false);
			const m = /^out_(\d+)$/.exec(pc.producerPort || '');
			const inId = m ? Number(m[1]) : fallbackIn;
			const inCol = colById.get(inId);
			port.display = inCol ? displayName(inCol) : port.name;
			return port;
		});
		const outputs = producerCols.length
			? colOutputs
			: [makeNodePort('output', 'output', 'column', true)];
		const ports = { inputs: [makeNodePort('input', 'input', 'column', true)], outputs };
		// Render free process nodes like TableProcess nodes: inline output-column
		// rows with per-output mini tables. Each entry carries its `port` (the
		// producer column's producerPort, e.g. out_<inputColId>) so the rendered
		// dot's name matches what columnSourceRef anchors consumers to.
		const outputColumns = producerCols.map((pc) => ({
			key: pc.producerPort || 'output',
			colId: pc.id,
			port: pc.producerPort || 'output'
		}));
		nodes.push(
			new ProcessNode({
				id: `process_${p.id}`,
				kind: 'process',
				label: p.displayName || p.name,
				ports,
				refId: p.id,
				meta: {
					type: 'process',
					refId: p.id,
					processObj: p,
					processName: p.name,
					isOrphan: true,
					outputColumns
				}
			})
		);
	}

	// Ordered list of a TP's output columns ({ key, colId }) from args.out, and
	// one `col_<colId>` output port per column. Output columns render as inline
	// rows INSIDE the TP node, so there are no abstract xOut/yOut_* ports.
	// Out-keys matching a nodeSpec output flagged `metric: true` (scalar-metric
	// ports: one value per y input) are marked so the node UI can group them
	// into its Metrics section and style their dots hollow.
	const buildTPOutputs = (args, nodeSpec) => {
		const metricOutputs = (nodeSpec?.outputs ?? []).filter((o) => o?.metric);
		const isMetricKey = (key) =>
			metricOutputs.some((o) =>
				typeof o.dynamicPrefix === 'string' ? key.startsWith(o.dynamicPrefix) : key === o.name
			);
		const outputColumns = [];
		for (const [key, colId] of Object.entries(args?.out ?? {})) {
			if (typeof colId !== 'number' || colId < 0) continue;
			const entry = { key, colId, port: `col_${colId}`, metric: isMetricKey(key) };
			// Carried only where the label differs from the column's own name.
			const shown = displayName.byId(colId);
			const own = colById.get(colId)?.name;
			if (shown && shown !== own) entry.display = shown;
			outputColumns.push(entry);
		}
		const outputPorts = [];
		for (const { colId, metric, display } of outputColumns) {
			const port = makeNodePort(`col_${colId}`, 'output', 'column');
			port.metric = metric;
			if (display) port.display = display;
			outputPorts.push(port);
		}
		return { outputColumns, outputPorts };
	};

	const emitTableProcessNode = (tp, parentLabel = '') => {
		const entry = appConsts.tableProcessMap.get(tp.name);
		const nodeSpec = entry?.nodeSpec;
		const { inputs } = makePortsFromNodeSpec(entry?.nodeSpec, {
			inputs: [
				{ name: 'xIN', kind: 'column', cardinality: 'one' },
				{ name: 'yIN', kind: 'column', cardinality: 'many' }
			]
		});
		const { outputColumns, outputPorts } = buildTPOutputs(tp.args, nodeSpec);

		// Bundle outputs (a Column Set's `set` port) are declared statically on the
		// nodeSpec with a non-`column` kind — they carry a set of columns down one
		// wire rather than one column each, so they aren't per-column `col_*` ports.
		const bundleOutputPorts = (nodeSpec?.outputs ?? [])
			.filter((o) => o?.kind && o.kind !== 'column')
			.map((o) => makeNodePort(o.name, 'output', o.kind, o.cardinality === 'many'));

		nodes.push(
			new ProcessNode({
				id: `tableprocess_${tp.id}`,
				kind: 'tableprocess',
				label: tp.displayName || tp.name,
				sublabel: parentLabel,
				ports: { inputs, outputs: [...outputPorts, ...bundleOutputPorts] },
				refId: tp.id,
				meta: {
					type: 'tableprocess',
					refId: tp.id,
					tpObj: tp,
					tpName: tp.name,
					nodeSpec,
					outputColumns
				}
			})
		);
	};

	for (const tp of core.tableProcesses ?? []) emitTableProcessNode(tp);

	// Colour by and Size by (components/plotbits/encodingHost.js): one `enc<id>_<channel>`
	// input port per series with that encoding on (colour first, then size), tagged `encoding`
	// so plotNodeSlots puts it in its series block (`series`), or after the plain inputs of a
	// single-input plot (`series` null). Named after the series it encodes when there are
	// several to tell apart.
	const pushEncodingPorts = (inputs, dataPoints, series) => {
		for (const channel of ENCODING_CHANNELS) {
			const encoded = encodedSeries({ data: dataPoints }, channel);
			for (const dp of encoded) {
				const ref = dp?.y?.refId ?? dp?.column?.refId;
				const yCol = isWiredRef(ref) ? colById.get(ref) : null;
				// The series as its legend names it (a label, else its column), the shorter handle.
				const seriesName = dp.label || (yCol ? displayName(yCol) : '');
				const several = series == null ? encoded.length > 1 : dataPoints.length > 1;
				const id = seriesEncoding(dp, channel).id;
				inputs.push({
					...makeNodePort(encodingPortName(id, channel), 'input', 'column', false),
					series,
					display: several && seriesName ? `${channel}: ${seriesName}` : channel,
					encoding: { id, channel }
				});
			}
		}
	};

	for (const plot of core.plots ?? []) {
		// Tableplots have a flat `columnRefs` list — keep them as a single `series`
		// port. Every other plot type carries `data: [{x: {refId}, y: {refId}, z?:
		// {refId}}, ...]`, so expose flowtest-style {x, ys[, zs]} ports.
		const inputs = [];
		const plotEntry = appConsts?.plotMap?.get(plot.type);
		if (plot.type === 'tableplot') {
			// Only a Columns-mode Table takes wires. A Table showing a plot's computed data or
			// a node's results has no input ports at all (its link is a reference edge).
			if (tableTakesColumns(plot)) inputs.push(makeNodePort('series', 'input', 'column', true));
		} else {
			const defaultInputs = plotEntry?.defaultInputs ?? [];

			if (defaultInputs.length === 1) {
				// Single-input plots (Histogram). One dynamic `data` port: each wire
				// becomes its own series with independent binning/colour. Mirrors the
				// tableplot `series` pattern.
				inputs.push(makeNodePort('data', 'input', 'column', true));
				// Colour by (the Q-Q plot): a coloured series' colour port follows the data port,
				// named after its series when several are coloured (no series blocks here).
				pushEncodingPorts(inputs, plot.plot?.data ?? [], null);
			} else {
				// Every other plot stores its data points as {x, y} — Scatterplot and
				// Boxplot label these x/y, while the time-series plots (Actogram,
				// Periodogram, Correlogram, FFT) label them time/values but addData()
				// remaps those to x/y. So they all share the x/y "set" port scheme:
				// each unique x.refId becomes an (xN, ysN) pair, and a trailing empty
				// pair is always appended so the user can drop a wire to start a set.
				const groups = groupPlotData(plot.plot?.data);
				// Each (xN, ysN) pair is one plot "series". We tag the ports with
				// display metadata (axis/series/newSeries/display) so the node can
				// render them grouped under a "Series N" header with friendly x/y
				// labels. Internal port.name stays xN/ysN so wiring is unchanged.
				const addSeriesPorts = (n, isNew) => {
					inputs.push({
						...makeNodePort(`x${n}`, 'input', 'column', false),
						axis: 'x',
						series: n,
						newSeries: isNew,
						display: 'x'
					});
					inputs.push({
						...makeNodePort(`ys${n}`, 'input', 'column', true),
						axis: 'y',
						series: n,
						newSeries: isNew,
						display: 'y'
					});
				};
				groups.forEach((_, i) => addSeriesPorts(i + 1, false));
				addSeriesPorts(groups.length + 1, true);

				// Colour by / Size by: one `enc<id>_<channel>` port per encoded series, in its
				// series block.
				groups.forEach((g, i) => pushEncodingPorts(inputs, g.dataPoints, i + 1));
			}

			// Overlays (reference lines / bands): one input port per channel of the
			// overlay's current form, tagged `overlay: { id, name }` so plotNodeSlots /
			// WorkflowNode render them as a group headed by the overlay's name beneath
			// the series groups. `dynamic` follows the channel table, where no channel
			// is dynamic any more (one column per channel, decision 2026-09-18), so a
			// drop on a wired `at` replaces the column exactly as on an x port. No
			// passthrough outputs (see addPassthrough). Bands are created in the panel
			// or via MCP (a ribbon needs three wires, a repeating band none).
			for (const ov of plot.plot?.overlays ?? []) {
				if (ov?.id == null) continue;
				for (const spec of OverlayClass.channelsFor(ov.kind, ov.form)) {
					inputs.push({
						...makeNodePort(overlayPortName(ov.id, spec.key), 'input', 'column', !!spec.dynamic),
						display: spec.display,
						overlay: { id: ov.id, name: ov.name },
						channel: spec.key
					});
				}
			}
			// Trailing "Line" group: one always-visible drop target that creates a
			// Line overlay on drop (see NEW_LINE_PORT). Emitted only where the inner
			// carries overlays at all, the same key the loop above reads.
			if (supportsOverlays(plot.plot)) {
				inputs.push({
					...makeNodePort(NEW_LINE_PORT, 'input', 'column', false),
					display: 'line',
					overlay: { id: null, name: 'Line' },
					newOverlay: true,
					channel: 'at'
				});
			}
		}

		// Output ports, two families sharing the `col_<colId>` scheme (so
		// resolveOutputColumnId and wire-apply need no plot special-casing):
		//  - PASSTHROUGH: each unique input column re-exposed as an output, so a
		//    downstream plot/analysis can be chained straight off this plot
		//    without hunting for the upstream source node. Drag-source only —
		//    the resulting edge still draws from the column's true owner.
		//  - METRIC: the plot's computed peak stats (plot.metricOut, one value
		//    per series — see plots/plotMetricOutputs.js), styled like TP metric
		//    ports.
		const outputs = [];
		const outputColumns = [];
		const seenOutCols = {};
		// `series`/`axis` tags let plotNodeSlots place each passthrough row beside
		// the input series it came from (x-out next to the x row, y-outs from the
		// ys row down) instead of stacking from the top across series boundaries.
		const addPassthrough = (colId, display, series = null, axis = null) => {
			if (typeof colId !== 'number' || colId < 0 || seenOutCols[colId]) return;
			// A plot metric column shown in a plot (its own or another's) keeps its
			// metric port on the OWNER; don't double-expose it here.
			if (plotMetricColRefs[colId]) return;
			seenOutCols[colId] = true;
			const col = colById.get(colId);
			if (!col) return;
			const port = { ...makeNodePort(`col_${colId}`, 'output', 'column'), passthrough: true };
			const shown = displayName(col);
			port.display = display ? `${shown} (${display})` : shown;
			if (series != null) port.series = series;
			if (axis != null) port.axis = axis;
			outputs.push(port);
			outputColumns.push({ key: `col_${colId}`, colId, port: `col_${colId}`, metric: false });
		};
		if (plot.type === 'tableplot') {
			if (tableTakesColumns(plot)) {
				for (const colId of plot.plot?.columnRefs ?? []) addPassthrough(colId, '');
			}
		} else {
			// Iterate by series set (same grouping as the input ports) so each
			// passthrough carries its series number. The channels come from
			// seriesChannelRefs (the one list); a single-input plot's `column`
			// (Histogram) has no x/y grouping, so no series number or axis.
			groupPlotData(plot.plot?.data).forEach((group, i) => {
				const seriesN = i + 1;
				for (const dp of group.dataPoints) {
					for (const ch of seriesChannelRefs(dp)) {
						// An encoding column (colour by) has its own `enc<id>_<channel>` input port
						// and no passthrough, as overlays have none.
						if (!ch.passthrough) continue;
						if (ch.perSeries) addPassthrough(ch.refId, ch.display, seriesN, ch.axis);
						else addPassthrough(ch.refId, ch.display);
					}
				}
			});
		}
		// In the type's key order (an actogram's rules in rule order, five ports each), then any
		// key the def no longer lists (stale until the next column sync drops it). Labelled by
		// the def (`Onsets τ (h)`), so renaming a rule relabels its ports; the port id is the
		// column id, which a rename never changes.
		// A node-results Table's ports carry whole columns, so they are plain output ports
		// (no '#', no "one value per series" tooltip, no stored-value tagging).
		const metricOut = plot.metricOut ?? {};
		const isMetric = plotOutputsAreMetric(plot.type);
		const ordered = plotMetricKeys(plot).filter((k) => k in metricOut);
		for (const k of Object.keys(metricOut)) if (!ordered.includes(k)) ordered.push(k);
		for (const key of ordered) {
			const colId = metricOut[key];
			if (typeof colId !== 'number' || colId < 0) continue;
			if (!colById.has(colId)) continue;
			const port = { ...makeNodePort(`col_${colId}`, 'output', 'column'), metric: isMetric };
			const col = colById.get(colId);
			const shown = displayName(col);
			// A type with no label table keeps the def's text for its auto-named column.
			port.display =
				shown === col.name && col.name === plotMetricColumnName(plot, key)
					? plotMetricLabel(plot, key)
					: shown;
			outputs.push(port);
			outputColumns.push({ key, colId, port: `col_${colId}`, metric: isMetric });
		}

		nodes.push(
			new ProcessNode({
				id: `plot_${plot.id}`,
				kind: 'plot',
				label: plot.name,
				sublabel: plot.type,
				ports: { inputs, outputs },
				refId: plot.id,
				meta: {
					type: 'plot',
					refId: plot.id,
					plotObj: plot,
					outputColumns
				}
			})
		);
	}

	// Standalone Note nodes — pure annotation, no ports, no edges.
	for (const note of core.notes ?? []) {
		nodes.push(
			new ProcessNode({
				id: note.id,
				kind: 'note',
				label: 'Note',
				sublabel: '',
				ports: { inputs: [], outputs: [] },
				refId: note.id,
				meta: {
					type: 'note',
					refId: note.id,
					noteObj: note
				}
			})
		);
	}

	// Group nodes — flowtest-style Source group. One output port per absorbed
	// column (`col_${colId}`). The standalone `data_X` nodes for absorbed columns
	// are suppressed above, and downstream edges get re-routed via
	// `columnSourceRef` below.
	for (const group of core.groups ?? []) {
		const sourceIds = (group.sourceColumnIds ?? []).filter((id) => typeof id === 'number');
		const outputs = [];
		for (const colId of sourceIds) {
			outputs.push(makeNodePort(`col_${colId}`, 'output', 'column'));
		}
		nodes.push(
			new ProcessNode({
				id: group.id,
				kind: 'group',
				label: group.name,
				sublabel: '',
				ports: { inputs: [], outputs },
				refId: group.id,
				meta: {
					type: 'group',
					refId: group.id,
					groupObj: group
				}
			})
		);
	}

	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local id lookup built and consumed inside this pure graph builder
	const nodeMap = new Map(nodes.map((n) => [n.id, n]));

	function addConnection(fromId, toId, type, fromPort = 'output', toPort = 'input') {
		if (!nodeMap.has(fromId) || !nodeMap.has(toId)) return;
		const key = `${fromId}|${fromPort}|${toId}|${toPort}|${type}`;
		if (seenConnections.has(key)) return;
		seenConnections.add(key);
		connections.push({ fromId, fromPort, toId, toPort, type });
	}

	for (const col of core.data ?? []) {
		const initial = columnSourceRef(col.id);
		let prevId = initial.nodeId;
		let prevPort = initial.port;
		for (const p of col.processes ?? []) {
			const pid = `process_${p.id}`;
			addConnection(prevId, pid, 'data-process', prevPort, 'input');
			prevId = pid;
			prevPort = 'column';
		}
	}

	// Free process nodes (dataflow model): a process living in core.orphanProcesses
	// that declares its input column in args.inIN gets an input edge from that
	// column's source. Its output feeds a producer column (hidden), so downstream
	// consumers route to this node's output via columnSourceRef.
	for (const p of core.orphanProcesses ?? []) {
		const raw = p.args?.inIN;
		const inIN = Array.isArray(raw) ? raw : raw != null ? [raw] : [];
		for (const inId of inIN) {
			if (inId == null || inId < 0) continue;
			const src = columnSourceRef(inId);
			addConnection(src.nodeId, `process_${p.id}`, 'data-process', src.port, 'input');
		}
	}

	const emitTPConnections = (tp) => {
		const tpNodeId = `tableprocess_${tp.id}`;
		const entry = appConsts.tableProcessMap.get(tp.name);
		const tpInputs = collectTableProcessInputRefs(tp.args, entry?.nodeSpec);

		// Columns owned by a wired Column Set are represented by the SINGLE bundle
		// wire, so suppress their individual data edges — but only ON THE PORT the
		// set feeds. The same column used on ANOTHER port (e.g. a set feeds yIN and
		// that column is also the xIN) must still draw its own edge to that port.
		const tpSetRefs = tp.args?.setRefs ?? {};
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local per-port lookup consumed inside this loop; never read reactively
		const setOwnedByPort = new Map(); // port → Set of candidate colIds fed by a set there
		for (const port of Object.keys(tpSetRefs)) {
			// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local per-port set consumed inside this loop; never read reactively
			const owned = new Set();
			for (const csId of tpSetRefs[port] ?? []) {
				const cs = core.tableProcesses.find((t) => t.id === csId);
				for (const id of cs?.args?.colsIN ?? [])
					if (typeof id === 'number' && id >= 0) owned.add(id);
			}
			setOwnedByPort.set(port, owned);
		}

		// One bundle wire per wired Column Set → the port it feeds.
		for (const port of Object.keys(tpSetRefs)) {
			for (const csId of tpSetRefs[port] ?? []) {
				if (!core.tableProcesses.some((t) => t.id === csId)) continue;
				addConnection(`tableprocess_${csId}`, tpNodeId, 'data-tp', 'set', port);
			}
		}

		for (const ref of tpInputs) {
			const { colId, port } = ref;
			if (colId == null || colId < 0) continue;
			if (setOwnedByPort.get(port)?.has(colId)) continue; // represented by the bundle wire on THIS port
			const col = colById.get(colId);
			if (!col) continue;
			let fromId, fromPort;
			const chained = chainRouteByTarget[`${tpNodeId}|${port}|${colId}`];
			if (chained) {
				// Wired via a plot's passthrough port — draw from the plot.
				fromId = chained.nodeId;
				fromPort = chained.port;
			} else if ((col.processes ?? []).length > 0) {
				fromId = `process_${col.processes[col.processes.length - 1].id}`;
				fromPort = 'output';
			} else {
				const src = columnSourceRef(colId);
				fromId = src.nodeId;
				fromPort = src.port;
			}
			addConnection(fromId, tpNodeId, 'data-tp', fromPort, port);
		}

		// No tp→data output edges: TP output columns are inline rows on the TP
		// node itself, and downstream consumers anchor on `col_<colId>` ports
		// (resolved via columnSourceRef → tpOutputColToTP).
	};

	for (const tp of core.tableProcesses ?? []) emitTPConnections(tp);

	for (const plot of core.plots ?? []) {
		const plotNodeId = `plot_${plot.id}`;
		// Columns owned by a wired Column Set are represented by the SINGLE bundle
		// wire, so suppress their individual data edges — but only on the CHANNEL
		// the set feeds. A set feeds `y` (ysN ports), `series`, or `data`; the same
		// column used as the plot's x (an xN port, not a set channel) must still
		// draw its own edge.
		const plotSetRefs = plot.setRefs ?? {};
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local per-channel lookup consumed inside this loop; never read reactively
		const setOwnedByChannel = new Map(); // channel → Set of candidate colIds
		for (const ch of Object.keys(plotSetRefs)) {
			// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local per-channel set consumed inside this loop; never read reactively
			const owned = new Set();
			for (const csId of plotSetRefs[ch] ?? []) {
				const cs = core.tableProcesses.find((tp) => tp.id === csId);
				for (const id of cs?.args?.colsIN ?? [])
					if (typeof id === 'number' && id >= 0) owned.add(id);
			}
			setOwnedByChannel.set(ch, owned);
		}
		// Map a plot input port to the set channel it belongs to (or null).
		const portChannel = (port) =>
			port === 'series' ? 'series' : port === 'data' ? 'data' : /^ys\d+$/.test(port) ? 'y' : null;
		function addPlotCol(colId, port) {
			if (colId == null || colId < 0) return;
			const ch = portChannel(port);
			if (ch && setOwnedByChannel.get(ch)?.has(colId)) return; // represented by the bundle wire on THIS channel
			const col = colById.get(colId);
			if (!col) return;
			let fromId, fromPort;
			const chained = chainRouteByTarget[`${plotNodeId}|${port}|${colId}`];
			if (chained) {
				// Wired via a plot's passthrough port — draw from the plot.
				fromId = chained.nodeId;
				fromPort = chained.port;
			} else if ((col.processes ?? []).length > 0) {
				fromId = `process_${col.processes[col.processes.length - 1].id}`;
				fromPort = 'output';
			} else {
				const src = columnSourceRef(colId);
				fromId = src.nodeId;
				fromPort = src.port;
			}
			addConnection(fromId, plotNodeId, 'data-plot', fromPort, port);
		}
		// A series' Colour by / Size by columns, each into its own `enc<id>_<channel>` port.
		function addEncodingCols(dp) {
			for (const channel of ENCODING_CHANNELS) {
				const enc = seriesEncoding(dp, channel);
				const ref = seriesEncodingColumn(dp, channel)?.refId;
				if (enc && isWiredRef(ref)) addPlotCol(ref, encodingPortName(enc.id, channel));
			}
		}

		// One bundle wire per wired Column Set → the channel's anchor port.
		const anchorPort = { series: 'series', data: 'data', y: 'ys1' };
		for (const ch of Object.keys(plotSetRefs)) {
			// No `series` port on a Table that does not take columns, so no bundle wire to it.
			if (ch === 'series' && plot.type === 'tableplot' && !tableTakesColumns(plot)) continue;
			for (const csId of plotSetRefs[ch] ?? []) {
				if (!core.tableProcesses.some((tp) => tp.id === csId)) continue;
				addConnection(
					`tableprocess_${csId}`,
					plotNodeId,
					'data-plot',
					'set',
					anchorPort[ch] ?? 'ys1'
				);
			}
		}

		if (plot.type === 'tableplot') {
			if (tableTakesColumns(plot)) {
				(plot.plot?.columnRefs ?? []).forEach((colId) => addPlotCol(colId, 'series'));
			}
		} else {
			const defaultInputs = appConsts?.plotMap?.get(plot.type)?.defaultInputs ?? [];

			if (defaultInputs.length === 1) {
				// Single-input plots: every datum's input column wires into the same
				// dynamic `data` port (one wire per series).
				const field = defaultInputs[0];
				for (const dp of plot.plot?.data ?? []) {
					const refId = dp?.[field]?.refId;
					if (refId != null && refId >= 0) addPlotCol(refId, 'data');
					// Colour by / Size by: each encoding column into the series' own port.
					addEncodingCols(dp);
				}
			} else {
				// All other plots store {x, y} data points (see the port block
				// above). Per-set wires: each group contributes ONE x wire (since all
				// data points in the set share x) and one ys wire per data point.
				const groups = groupPlotData(plot.plot?.data);
				groups.forEach((g, i) => {
					const portX = `x${i + 1}`;
					const portYs = `ys${i + 1}`;
					if (g.xRefId != null && g.xRefId >= 0) addPlotCol(g.xRefId, portX);
					for (const dp of g.dataPoints) {
						if (dp?.y?.refId != null && dp.y.refId >= 0) addPlotCol(dp.y.refId, portYs);
						// Colour by / Size by: each encoding column into the series' own port.
						addEncodingCols(dp);
					}
				});
			}

			// Overlay wires: one edge per wired column into its `ov<id>_<key>` port,
			// drawn from the column's true owner exactly like a series wire.
			for (const ov of plot.plot?.overlays ?? []) {
				if (ov?.id == null) continue;
				for (const { key } of OverlayClass.channelsFor(ov.kind, ov.form)) {
					for (const refId of overlayWiredRefIds(ov, key)) {
						if (refId != null && refId >= 0) addPlotCol(refId, overlayPortName(ov.id, key));
					}
				}
			}
		}
	}

	// Snapshot the un-rerouted connections so callers (combine / add-to-composite)
	// can recompute a composite's interface from the true member edges regardless
	// of any composite's collapsed/rerouted display state.
	const rawConnections = connections.map((c) => ({ ...c }));

	// --- Composite nodes: add one node per composite; when collapsed, hide its
	// member nodes and reroute their boundary edges through the composite's
	// interface ports (display-only — mirrors group absorption). ---------------

	const compById = new Map((core.composites ?? []).map((c) => [c.id, c]));
	// An interface port carries the member node it stands for (flattened like the workflow
	// nodes below) and that node's port, so its tooltip can say what the member's port expects
	// or produces (portDescriptions.js describeNodePort), even while the member is hidden.
	const interfacePort = (p) => {
		const m = nodeMap.get(p.member);
		// An input shows as the member's port shows (x, not xIN); `p.name` is the stored port
		// name. Outputs keep it: a col_<id> name resolves to its column's name where drawn.
		const own = (m?.ports?.inputs ?? []).find((q) => q?.name === p.port);
		return {
			name: p.id,
			display: own?.display ?? p.name,
			memberNode: m ? flatWorkflowNode(m) : null,
			memberPort: p.port
		};
	};
	for (const comp of core.composites ?? []) {
		const cnode = {
			id: comp.id,
			label: comp.name,
			refId: comp.id,
			ports: {
				inputs: (comp.interface?.inputs ?? []).map(interfacePort),
				outputs: (comp.interface?.outputs ?? []).map(interfacePort)
			},
			meta: { type: 'composite', refId: comp.id, compositeObj: comp }
		};
		nodes.push(cnode);
		nodeMap.set(comp.id, cnode);
	}
	// Transitive collapse: walk each collapsed composite; leaf member ids map to
	// the TOP collapsed composite, and any nested composite ids are hidden too.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local lookup built and consumed inside this pure graph builder
	const memberToCollapsed = new Map();
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local set built and consumed inside this pure graph builder
	const hiddenComposites = new Set();
	for (const comp of core.composites ?? []) {
		if (!comp.collapsed) continue;
		const stack = [...(comp.memberIds ?? [])];
		while (stack.length) {
			const m = stack.pop();
			if (typeof m === 'string' && m.startsWith('composite_')) {
				hiddenComposites.add(m);
				stack.push(...(compById.get(m)?.memberIds ?? []));
			} else if (!memberToCollapsed.has(m)) {
				memberToCollapsed.set(m, comp);
			}
		}
	}
	if (memberToCollapsed.size || hiddenComposites.size) {
		const portIdFor = (comp, list, member, port) =>
			(comp.interface?.[list] ?? []).find((p) => p.member === member && p.port === port)?.id;
		const rerouted = [];
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local dedupe set for the reroute pass; never read reactively
		const seen = new Set();
		for (const c of connections) {
			const fromComp = memberToCollapsed.get(c.fromId);
			const toComp = memberToCollapsed.get(c.toId);
			if (fromComp && toComp && fromComp.id === toComp.id) continue; // internal edge — drop
			let { fromId, fromPort, toId, toPort, type } = c;
			if (fromComp) {
				const pid = portIdFor(fromComp, 'outputs', c.fromId, c.fromPort);
				if (!pid) continue; // member output not exposed — drop from display
				fromId = fromComp.id;
				fromPort = pid;
			}
			if (toComp) {
				const pid = portIdFor(toComp, 'inputs', c.toId, c.toPort);
				if (!pid) continue;
				toId = toComp.id;
				toPort = pid;
			}
			const key = `${fromId}|${fromPort}|${toId}|${toPort}|${type}`;
			if (seen.has(key)) continue;
			seen.add(key);
			rerouted.push({ fromId, fromPort, toId, toPort, type });
		}
		connections.length = 0;
		connections.push(...rerouted);

		const hidden = new Set([...memberToCollapsed.keys(), ...hiddenComposites]);
		for (let i = nodes.length - 1; i >= 0; i--) {
			if (hidden.has(nodes[i].id)) nodes.splice(i, 1);
		}
	}

	return { nodes, connections, rawConnections };
}

/** A graph builder node as the workflow cards see it: its meta spread onto the node. */
function flatWorkflowNode(n) {
	return {
		id: n.id,
		label: n.label,
		sublabel: n.sublabel,
		type: n.meta.type,
		refId: n.refId,
		ports: n.ports,
		...n.meta
	};
}

export function clearProcessNodeGraphCache() {
	_cachedHash = '';
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- module-private execution-key cache compared in plain JS; never read reactively
	_cachedNodeExecutionKeys = new Map();
	_cachedGraph = { nodes: [], connections: [] };
}
