// @ts-nocheck

import { Column, removeColumn } from '$lib/core/Column.svelte';
import { Plot } from '$lib/core/Plot.svelte';
import { Process } from '$lib/core/Process.svelte';
import { TableProcess, deleteTableProcess } from '$lib/core/TableProcess.svelte';
import { buildProcessNodeGraph, processNodeExecutionKeys } from '$lib/core/ProcessNode.svelte.js';
import { transitionalFigureStyle } from '$lib/plots/figureStyle.js';
import { recordGraphMutation } from '$lib/core/operations.js';
import { mergeUnknown } from '$lib/core/unknownFields.js';
import { placeNoteClear } from '$lib/core/notePlacement.js';
import { remapSeriesRefs } from '$lib/core/seriesChannelRefs.js';

/**
 * A brand-new, empty session: every slice of `core` at its starting value. The ONE definition of
 * "empty", used for the initial state below and by resetSession (sessionLoad.svelte.js), so a
 * slice added here is reset everywhere without anyone having to remember a second list.
 * Returns fresh objects on every call; nothing is shared between two sessions.
 */
export function freshCoreState() {
	return {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- raw stored series keyed by column id; entries are written once at import and consumers re-read via the owning column, not per-key subscription. Making this a SvelteMap would add per-key subscriptions across every getData() path (TPs write outputs here from inside effects), which is a behaviour change
		rawData: new Map(),
		data: [],
		plots: [],
		// tableProcesses — free-standing TableProcess instances. Each TP's outputs
		// live in core.data like any other column; the TP itself just declares its
		// input refs and runs its func() reactively.
		tableProcesses: [],
		storedValues: {},
		// chainRefs — consumer inputs wired via a plot's passthrough output port,
		// so the edge draws plot → consumer and follows the plot's own rewires.
		// Shape: { toId, toPort, viaPlotId, colId, channel, series } (see
		// core/chainRefs.js, the single consistency authority).
		chainRefs: [],
		// nodeNotes — per-node text annotations keyed by canvas node id (e.g.
		// `data_5`, `process_3`, `plot_2`, `note_1`). Plain string values.
		nodeNotes: {},
		// notes — standalone Note nodes spawnable via the palette. Plain objects
		// shaped like `{ id, text, x, y, width, height }`. They render as a node
		// on the canvas but have no input/output ports.
		notes: [],
		// groups — flowtest-style Source-group nodes. Each absorbs data columns as
		// internal source rows with dynamic output ports. Shape:
		// `{ id, name, x, y, width, height,
		//    sourceColumnIds: number[],        // column ids absorbed as rows; order = row order
		//    allColumnIds: number[] | null,    // subset filter for the 'all' port (null = all sources)
		//    collapsed: boolean,               // hide/show the sources list
		//    rowState: { [colId]: { expanded: boolean } }  // per-row mini-table expansion
		// }`.
		groups: [],
		// composites — folded sub-pipelines of operation nodes (process / tableprocess).
		// Members stay in the normal arrays; a composite just owns their node ids + the
		// auto-detected boundary interface. Shape:
		// `{ id, name, x, y, collapsed, originId,
		//    memberIds: string[],                       // graph node ids ('process_N' | 'tableprocess_N')
		//    interface: { inputs: Port[], outputs: Port[] } }`  // Port = { id, name, member, port }
		composites: [],
		// orphanProcesses — column processes spawned via the palette or paste that
		// haven't been wired up to a parent column yet. Each is a real Process
		// instance with parentCol = null. The canvas renders them with an input
		// port; dragging a wire from any column output to that port attaches the
		// process to that column (moves it out of this list into col.processes).
		orphanProcesses: [],
		// categoryColours — one colour per CATEGORY LABEL. A boxplot's boxes come from unique
		// VALUES of an x column, and one y column split across three categories is ONE series, so
		// a column-keyed map resolves all three boxes to a single colour and cannot express
		// "control is always grey, treatment always red". There is no column per category to key
		// on, so here the label IS the identity. See plots/seriesColour.js.
		categoryColours: {},
		// seriesAppearance — ONE record per column: { colour, shape, dash, edited }. The whole of
		// "what this data looks like", in one place. It replaced three parallel maps
		// (seriesColours / seriesShapes / seriesDashes), which are still READ from a saved session
		// so a v72.1 file loads, and then dropped — two sources of truth for a column's colour is
		// how monochrome came to be one-way. See plots/appearanceIdentity.js.
		seriesAppearance: {},
		// plotColormaps — the colour map a heatmap-style plot (CWT, CorrelationHeatmap,
		// PairsPlot, Actogram in heatmap mode) had before monochrome switched it to greys,
		// keyed by plot id. Remembered so turning monochrome off restores the user's own
		// choice instead of dumping every heatmap on the default, and persisted so that
		// still holds after a reload. See plots/seriesAppearance.js.
		plotColormaps: {},
		// figureStyle — the session's figure style TEMPLATE: typeface, base type size,
		// physical figure width, export DPI, background, and the marker/monochrome
		// flags. See plots/figureStyle.js for the field registry and the pt/mm to px
		// derivation.
		//
		// A template, not a live global: it is COPIED into a plot when the plot is
		// created, and existing plots change only when the user asks ("Apply to all
		// plots"). So editing this never silently restyles work already done.
		//
		// Session-scoped so a paper's figures travel with the session that produced
		// them. Serialised automatically by outputCoreAsJson (which stringifies core
		// wholesale); the import side must reset and re-normalise it explicitly, the
		// same as seriesAppearance.
		figureStyle: transitionalFigureStyle(),
		// activeStyleName — the NAME of the saved figure-style preset this session was styled
		// with, or null. The styles themselves live per browser (plots/styleConfig.js); only the
		// name travels with the session, because a preset is a rule set and the session already
		// holds the RESULT of applying it.
		//
		// Displayed on load, never applied: applying a config when a session loads would override
		// what that session saved, which is the property that makes a paper's figures travel with
		// the session. If this browser holds no style of that name, Settings says so rather than
		// substituting one; a silently different style is worse than an honestly missing one.
		activeStyleName: null,
		// nodeLayout — workflow-canvas layout snapshot keyed by canvas node id
		// (`data_<colId>`, `process_<id>`, `tableprocess_<id>`, `plot_<id>`, group/
		// composite/note ids): `{ [id]: { x, y, collapsed? } }`. Maintained by
		// WorkflowEditor and serialised so a saved session restores node positions and
		// collapsed state on any machine (not just via per-browser localStorage).
		// `collapsed` is omitted for expanded nodes — absence means expanded (default).
		nodeLayout: {},
		// generatedBy — provenance for a session built by the AI service, shaped
		// `{ source, route, sessionId, model?, generatedAt }`. Held here (rather than being read
		// off the imported JSON and dropped) so it survives a re-export: a bug report arrives as a
		// saved session, and `sessionId` is what ties it back to the request that built it.
		// null ⇒ nobody claims to have generated this; a human did. Never set locally.
		generatedBy: null
	};
}

export const core = $state(freshCoreState());

let _nextNoteId = 1;
/**
 * A new standalone note. It lands at (x, y) on the workspace unless that covers a plot or
 * another note, in which case it moves to the nearest free spot (UI-7; notePlacement.js).
 * `clear: false` skips that, for a builder that lays the whole workspace out afterwards.
 */
export function createNote({ x = 80, y = 80, text = '', clear = true } = {}) {
	const id = `note_${_nextNoteId++}`;
	core.notes.push({ id, text, x, y, width: 200, height: 120 });
	if (clear) placeNoteClear(core.notes[core.notes.length - 1]);
	return id;
}

// Deletes of notes, groups, composites and operation nodes are each ONE undoable step
// (recordGraphMutation): undo restores the node with its id, contents and wiring. They used to
// write core directly, so nothing was recorded and the next Ctrl+Z silently reverted some
// unrelated earlier edit while the node stayed gone (review ROB-3 / UI-2).
export function removeNote(id) {
	recordGraphMutation(() => {
		core.notes = core.notes.filter((n) => n.id !== id);
		delete core.nodeNotes[id];
	});
}

let _nextGroupId = 1;
export function createGroup({ x = 80, y = 80, name = 'Group' } = {}) {
	const id = `group_${_nextGroupId++}`;
	core.groups.push({
		id,
		name,
		x,
		y,
		width: 240,
		height: 180,
		sourceColumnIds: [],
		allColumnIds: null,
		collapsed: false,
		rowState: {}
	});
	return id;
}

export function removeGroup(id) {
	recordGraphMutation(() => {
		core.groups = core.groups.filter((g) => g.id !== id);
		// Absorbed columns aren't deleted; they resurface as standalone data_X
		// canvas nodes on the next derive. Just drop the per-group note if any.
		delete core.nodeNotes[id];
	});
}

let _nextCompositeId = 1;
/** Fold a set of operation-node ids into a composite. Members stay in their
 *  normal arrays; the composite owns their ids + the boundary interface. */
export function createComposite({
	memberIds,
	interface: iface,
	x = 80,
	y = 80,
	name = 'Composite',
	originId = null
} = {}) {
	const id = `composite_${_nextCompositeId++}`;
	core.composites.push({
		id,
		name,
		x,
		y,
		collapsed: true,
		originId: originId ?? id,
		memberIds: [...(memberIds ?? [])],
		interface: iface ?? { inputs: [], outputs: [] }
	});
	return id;
}

/** Remove a composite (= "uncombine"). Members aren't deleted — they resurface
 *  as standalone canvas nodes on the next derive. */
export function removeComposite(id) {
	recordGraphMutation(() => {
		core.composites = core.composites.filter((c) => c.id !== id);
		delete core.nodeNotes[id];
	});
}

/**
 * Advance the note/group/composite id counters past any ids already present in
 * core. Session import pushes loaded nodes directly (not via create*), so
 * without this the next createGroup() can mint an id (`group_3`) that collides
 * with a loaded one and overwrites it. Only plain `group_<n>`/`composite_<n>`/
 * `note_<n>` ids participate; legacy `group_legacy_<n>` ids live in a separate
 * namespace and are intentionally ignored. Idempotent; safe to call any time.
 */
export function syncNodeIdCounters() {
	const maxSuffix = (arr, re) => {
		let m = 0;
		for (const item of arr ?? []) {
			const match = re.exec(item?.id ?? '');
			if (match) m = Math.max(m, Number(match[1]));
		}
		return m;
	};
	_nextNoteId = Math.max(_nextNoteId, maxSuffix(core.notes, /^note_(\d+)$/) + 1);
	_nextGroupId = Math.max(_nextGroupId, maxSuffix(core.groups, /^group_(\d+)$/) + 1);
	_nextCompositeId = Math.max(
		_nextCompositeId,
		maxSuffix(core.composites, /^composite_(\d+)$/) + 1
	);
}

/** Remove a free-standing TableProcess by id. Cleanup of its output columns
 *  is handled by deleteTableProcess in TableProcess.svelte. */
export function removeFreeTableProcess(id) {
	core.tableProcesses = core.tableProcesses.filter((tp) => tp.id !== id);
	delete core.nodeNotes[`tableprocess_${id}`];
}

/**
 * Create a Process with no parent column. The new process lands in
 * core.orphanProcesses and renders on the canvas as a free-standing node
 * with an `input` port the user can wire to. When wired, the canvas moves
 * the process from orphans into the target column's processes[] chain.
 *
 * Returns the new Process instance (so the caller can pin its canvas
 * position via stablePositions[`process_${proc.id}`]).
 */
export function createOrphanProcess(name, args = {}) {
	if (!name) return null;
	const proc = new Process({ name, args }, null);
	core.orphanProcesses = [...core.orphanProcesses, proc];
	return proc;
}

/** Remove an orphan process by id. Used by the delete handler. */
export function removeOrphanProcess(id) {
	recordGraphMutation(() => {
		core.orphanProcesses = core.orphanProcesses.filter((p) => p.id !== id);
		delete core.nodeNotes[`process_${id}`];
	});
}

function _procInputIds(proc) {
	const raw = proc?.args?.inIN;
	if (Array.isArray(raw)) return raw.filter((id) => typeof id === 'number' && id >= 0);
	return typeof raw === 'number' && raw >= 0 ? [raw] : [];
}

// Reroute a downstream free process's input oldColId → newColId and re-key its
// paired producer column (out_old → out_new) so its output survives.
function _rerouteProcessInput(targetProcId, oldColId, newColId) {
	const tproc = (core.orphanProcesses ?? []).find((p) => p.id === targetProcId);
	if (!tproc) return;
	const cur = _procInputIds(tproc);
	const idx = cur.indexOf(oldColId);
	if (idx < 0) return;
	const next = [...cur];
	next[idx] = newColId;
	tproc.args = { ...tproc.args, inIN: next };
	const pc = core.data.find(
		(c) =>
			c.producerNodeId === `process_${targetProcId}` && (c.producerPort || '') === `out_${oldColId}`
	);
	if (pc) pc.producerPort = `out_${newColId}`;
}

/**
 * Delete an operation node (free process or table-process) from anywhere — the
 * canvas removeNode handler and the Data panel both route here so behaviour
 * stays identical. A free 1:1 process is bridged (its output's consumers re-point
 * to its input source) rather than severed; a table-process removes via the
 * existing helper.
 */
export function deleteOperationNode(node) {
	if (!node) return;
	// One step, bridge included: undo puts the consumers' references back on the node's
	// output as well as the node itself.
	recordGraphMutation(() => _deleteOperationNode(node));
}

function _deleteOperationNode(node) {
	if (node.type === 'tableprocess' && node.tpObj) {
		deleteTableProcess(node.tpObj);
		return;
	}
	if (node.type === 'process') {
		const proc = (core.orphanProcesses ?? []).find((p) => p.id === node.refId);
		if (!proc) return;
		const inputs = _procInputIds(proc);
		const producerCols = (core.data ?? []).filter((c) => c.producerNodeId === node.id);
		// Bridge a 1:1 node: re-point every consumer of its output to its input.
		if (inputs.length === 1 && producerCols.length === 1) {
			const sourceColId = inputs[0];
			const outColId = producerCols[0].id;
			replaceColumnRefs(sourceColId, outColId);
			for (const op of [...(core.orphanProcesses ?? [])]) {
				if (op.id === proc.id) continue;
				if (_procInputIds(op).includes(outColId)) {
					_rerouteProcessInput(op.id, outColId, sourceColId);
				}
			}
		}
		for (const c of producerCols) removeColumn(c.id);
		removeOrphanProcess(node.refId);
	}
}

/**
 * Move an orphan process out of core.orphanProcesses and onto a column's
 * processes chain. No-op if the process isn't in orphans (e.g. already
 * attached). Returns true on success.
 */
export function attachOrphanProcessToColumn(processId, columnId) {
	const idx = core.orphanProcesses.findIndex((p) => p.id === processId);
	if (idx < 0) return false;
	const col = core.data.find((c) => c.id === columnId);
	if (!col) return false;
	const proc = core.orphanProcesses[idx];
	core.orphanProcesses = [
		...core.orphanProcesses.slice(0, idx),
		...core.orphanProcesses.slice(idx + 1)
	];
	proc.parentCol = col;
	col.processes = [...(col.processes ?? []), proc];
	return true;
}

/** Add colId to groupId's sources (and remove from any other group). */
export function absorbColumnIntoGroup(colId, groupId) {
	for (const g of core.groups ?? []) {
		const has = (g.sourceColumnIds ?? []).includes(colId);
		if (g.id === groupId && !has) {
			g.sourceColumnIds = [...(g.sourceColumnIds ?? []), colId];
		} else if (g.id !== groupId && has) {
			g.sourceColumnIds = (g.sourceColumnIds ?? []).filter((id) => id !== colId);
			if (Array.isArray(g.allColumnIds)) {
				g.allColumnIds = g.allColumnIds.filter((id) => id !== colId);
			}
		}
	}
}

/** Remove colId from every group's sources list. Returns the group it left, or null. */
export function extractColumnFromAnyGroup(colId) {
	let left = null;
	for (const g of core.groups ?? []) {
		if ((g.sourceColumnIds ?? []).includes(colId)) {
			g.sourceColumnIds = g.sourceColumnIds.filter((id) => id !== colId);
			if (Array.isArray(g.allColumnIds)) {
				g.allColumnIds = g.allColumnIds.filter((id) => id !== colId);
			}
			if (g.rowState && colId in g.rowState) {
				delete g.rowState[colId];
			}
			left = g;
		}
	}
	return left;
}

export const appState = $state({
	currentTab: initialiseCurrentTab(false, false), // change values if panel visibility initialised differently
	currentControlTab: 'properties',

	loadingState: {
		isLoading: true,
		loadingMsg: 'Warming up...'
	},

	showNavbar: true,
	showDisplayPanel: false,
	showControlPanel: false,
	// Mirrors the ImportData modal's local open state so anything reactive (the guided tours)
	// can tell whether it is showing. See the comment on the Modal in ImportData.svelte.
	importModalOpen: false,

	// Bumped to request a one-shot workflow auto-tidy (e.g. after the demo seed);
	// WorkflowEditor watches this counter. Pre-declared so the effect subscribes.
	tidyLayoutRequest: 0,
	// Bumped by every session import; WorkflowEditor then pushes apart any nodes that
	// load on top of one another (see settleOverlaps there). `settleLayoutHandled` is
	// the last request it acted on, kept here (not in the component) so remounting the
	// canvas does not re-run it against positions the user has since chosen.
	settleLayoutRequest: 0,
	settleLayoutHandled: 0,

	// One-shot request to spawn a table-process node on the workflow canvas from
	// OUTSIDE it (e.g. the worksheet's "Simulate data" empty-state). Shape:
	// { tpType: 'SimulatedData', n }. Set it together with view = 'canvas';
	// WorkflowEditor consumes it once (spawns the node) then clears it back to
	// null, so re-mounting the canvas never re-spawns. Pre-declared so the
	// effect subscribes.
	spawnNodeRequest: null,

	windowWidth: window.innerWidth,
	windowHeight: window.innerHeight,
	widthNavBar: 56,
	widthDisplayPanel: 250,
	widthControlPanel: 250,

	gridSize: 15,
	// Workspace (plot) view viewport — pan offset + zoom.
	canvasOffset: { x: 0, y: 0 },
	canvasScale: 1.0,
	// Workflow-canvas viewport — pan (x, y) + zoom (z). Both viewports live in
	// appState so they persist across view switches (module state) AND ride the
	// session save/load (appState is serialised whole in outputCoreAsJson).
	workflowViewport: { x: 0, y: 0, z: 1 },
	// Bumped by importJson after a session's appState is restored, so an already
	// mounted WorkflowEditor re-adopts the loaded viewport. Never restored FROM a
	// session (see LOAD_APP_STATE_SKIP_KEYS) — it's a live signal, not saved data.
	viewportEpoch: 0,

	// 'canvas' (default): WorkflowEditor renders inline as the centre pane.
	// 'plots': legacy free-positioned PlotDisplay grid.
	view: 'canvas',

	// LEGACY time zone. Before per-column time zones (STAT-18) this one setting relabelled
	// every time AND set the zone of clock-time analysis (actogram day starts, clock phase).
	// It is now 'utc' for every session, except one saved before with another zone: such a
	// session keeps that old meaning, exactly, until "Switch to each column's own zone" in
	// Settings converts it (one undo step). Saved under its old name so a legacy session
	// loads unchanged and the Python/R exports keep reading it. Read it through
	// utils/time/displayTime.js (getLegacyZone, getClockZone), never directly.
	displayTimezone: 'utc',
	// "Show times in" (Settings): 'column' shows each time in its own column's zone (the
	// default); a zone ('utc', '+13:00', an IANA name) relabels every time shown. Display
	// only: it never changes a result (plan decision 2).
	showTimesIn: 'column',

	invisiblePlotIds: [],

	// Whether each analysis node's "Details" section (its metric rows) is open, by canvas node
	// id: { 'tableprocess_3': true }. A node with no entry uses its default: closed when the
	// node shows a result sentence (U35, components/workflow/ResultSummary.svelte), open
	// otherwise. Saved with the session; a session saved before it existed gets {}.
	nodeDetailsOpen: {},

	// id of the currently selected canvas node (process/tableprocess/data/
	// group/note/plot). `null` when nothing is focused. This is the SINGLE
	// source of truth for the focused node: WorkflowEditor reads/writes it
	// directly (no local mirror), and the side panels (DataDisplay,
	// NodeSourceItem, Navbar, CanvasNodeControls) write it to drive selection
	// from outside the canvas. Plot selection still flows through
	// core.plots[].selected for backwards compat, but this is set in parallel.
	canvasSelectedNodeId: null,
	// Count of nodes in the multi-select set. >1 → ControlPanel shows a
	// "X nodes selected" placeholder instead of a single-node editor.
	canvasMultiSelectedCount: 0,
	// Canvas node ids currently in the multi-select set (e.g. 'plot_3',
	// 'process_7'). Mirrored from WorkflowEditor's local Set so other parts of
	// the UI (ControlPanel, Navbar view-switch) can react. One-way:
	// WorkflowEditor writes, others read; mutate it via Plot.svelte helpers
	// (which signal back through this same field).
	canvasMultiSelectedNodeIds: [],

	// pendingPalette — a palette picked in Settings but not yet pushed to the session:
	// `{ name, colours }`, or null. Slot records resolve against `appColours` on read, so
	// writing a new palette there repaints every existing figure immediately; holding the
	// choice here until "Apply to all plots" makes the palette behave like every other
	// default in that panel. Not persisted: it is an unfinished action, not a setting.
	pendingPalette: null,

	appColours: [
		'#234154',
		'#BE796B',
		'#3E7295',
		'#EDADAD',
		'#A6ACD5',
		'#83422A',
		'#6B9FD5',
		'#4A1E0E',
		'#fbe67280' // transparrent yellow for light
	],
	showColourPicker: false,

	showAYSModal: false, // AreYouSure modal
	AYStext: '',
	AYScallback: null,
	AYSoptions: ['Yes', 'No']
});

export const appConsts = $state({
	version: 'β.84.12',
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- registry assigned wholesale at startup (appConsts.processMap = await loadProcesses()); never mutated in place, so the $state reassignment already drives reactivity
	processMap: new Map(),
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- registry assigned wholesale at startup (appConsts.plotMap = await loadPlots()); never mutated in place, so the $state reassignment already drives reactivity
	plotMap: new Map(),
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- registry assigned wholesale at startup (appConsts.tableProcessMap = await loadTableProcesses()); never mutated in place, so the $state reassignment already drives reactivity
	tableProcessMap: new Map(),
	timeoutRefresh_ms: 20,
	colourPalettes: {
		batlowk: [
			'#04050A',
			'#FACCFA',
			'#4F6657',
			'#FDB9BF',
			'#6F7845',
			'#F6A986',
			'#A18E38',
			'#D89E50'
		],
		devon: ['#2C1A4C', '#3669AD', '#D0CCF5', '#6181D0', '#BAB3F1', '#989BE7', '#275186', '#E8E5FA'],
		glasgow: [
			'#361338',
			'#A6BED8',
			'#6B260B',
			'#74A9B0',
			'#716311',
			'#DBD3FF',
			'#687C48',
			'#60927D'
		],
		lipari: [
			'#031326',
			'#E9C99F',
			'#13385A',
			'#E7A279',
			'#47587A',
			'#BC6461',
			'#6B5F76',
			'#8E616C'
		],
		oslo: ['#010101', '#D4D6DB', '#133251', '#AAB6CA', '#1F4C7B', '#89A0CA', '#3869A8', '#658AC7'],
		berlin: ['#234154', '#BE796B', '#3E7295', '#EDADAD', '#A6ACD5', '#83422A', '#6B9FD5', '#4A1E0E']
	}
});

/** Width of the control panel's edge strip, which holds its open/close button (beside the
 *  open panel, or alone on the right edge when it is closed). The canvas and workspace stop
 *  short of it, so the button never covers their content and their menus never slide under it. */
export const CONTROL_PANEL_STRIP = 24;

/** Pixels the control panel takes from the right of the window: its strip, plus the panel
 *  when it is open. */
export function controlPanelInset() {
	return CONTROL_PANEL_STRIP + (appState.showControlPanel ? appState.widthControlPanel : 0);
}

function initialiseCurrentTab(showDisplayPanel, showControlPanel) {
	if (!showDisplayPanel && !showControlPanel) return 'null';
	return 'data';
}

// Keys that should never be restored from a saved session:
// viewport dimensions are runtime values; showColourPicker is transient UI state.
const LOAD_APP_STATE_SKIP_KEYS = new Set([
	'loadingState',
	'windowWidth',
	'windowHeight',
	'showColourPicker',
	// A live adoption signal, not persisted state — importJson bumps the live
	// counter itself; restoring a saved value would desync it.
	'viewportEpoch'
]);

export function loadAppState(newAppState) {
	for (const key in newAppState) {
		if (key in appState && !LOAD_APP_STATE_SKIP_KEYS.has(key)) {
			appState[key] = newAppState[key];
		}
	}
	// The time settings belong to the session, so a session saved without them (before
	// per-column zones) must not inherit the previous session's: it gets the defaults, which
	// for such a session means its own `displayTimezone` decides (legacy when not UTC).
	if (newAppState && !('showTimesIn' in newAppState)) appState.showTimesIn = 'column';
	if (newAppState && !('displayTimezone' in newAppState)) appState.displayTimezone = 'utc';
	// Each node's Details open state belongs to its session: one saved without it starts from the
	// defaults, not from the previous session's choices.
	const details = appState.nodeDetailsOpen;
	if (
		(newAppState && !('nodeDetailsOpen' in newAppState)) ||
		!details ||
		typeof details !== 'object' ||
		Array.isArray(details)
	) {
		appState.nodeDetailsOpen = {};
	}
}

export function pushObj(obj, autoPosition = true) {
	if (obj instanceof Column) {
		core.data.push(obj);
		void obj.hoursSinceStart; // eagerly compute while spinner is showing
		// console.log('Pushed column with id', obj.id, 'and name', obj.name);
	} else if (obj instanceof TableProcess) {
		core.tableProcesses.push(obj);
	} else if (obj instanceof Plot) {
		if (autoPosition) {
			const pos = findNextAvailablePosition(core.plots);
			const container = document.getElementsByClassName('canvas')[0];
			if (container) {
				obj.x = pos.x + container.scrollLeft;
				obj.y = pos.y + container.scrollTop;
			}
		}
		//now do sizing
		if (obj.type === 'scatterplot') {
			obj.width = obj.width ?? snapToGrid(500);
			obj.height = obj.height ?? snapToGrid(300);
		} else if (obj.type === 'periodogram') {
			obj.width = obj.width ?? snapToGrid(400);
			obj.height = obj.height ?? snapToGrid(250);
		} else if (obj.type === 'actogram') {
			obj.width = obj.width ?? snapToGrid(500);
			obj.height = obj.height ?? snapToGrid(600);
		}

		core.plots.push(obj);
	} else {
		console.warn('Error: object not instance of Column, Table or Plot');
	}
}

/**
 * Return a unique stored-value name by appending a counter if needed.
 * e.g. if "trend_slope" exists, returns "trend_slope_2", then "_3", etc.
 */
export function uniqueStoredValueName(base) {
	if (!(base in core.storedValues)) return base;
	let n = 2;
	while (`${base}_${n}` in core.storedValues) n++;
	return `${base}_${n}`;
}

/**
 * Store a named scalar value so it can be referenced later in formulas.
 * The getter maintains a live reference so the value auto-updates when the
 * source computation changes (e.g. markers move → τ updates).
 * @param {string} name     – user-visible name (e.g. "cosinor_amplitude")
 * @param {() => number} getter – function returning the current value
 * @param {string} [source] – optional description of where it came from
 */
export function storeValue(name, getter, source = '') {
	core.storedValues[name] = { getter, source };
}

/**
 * Store a named REFERENCE to a metric output port cell: `{ tpId, outKey, yId,
 * index }` picks one value out of a table process's metric out-column (one
 * value per y input, in yIN order); `{ plotId, outKey, index }` picks one out of a
 * plot's (one value per series, see resolveStoredValueRef). Unlike getter entries, refs live in core —
 * they are not tied to any component's lifetime, they serialize, and they
 * restore on session import.
 * @param {string} name
 * @param {{tpId: number, outKey: string, yId?: number|null, index?: number}} ref
 * @param {string} [source]
 */
export function storeValueRef(name, ref, source = '') {
	core.storedValues[name] = { ref: { ...ref }, source };
}

/**
 * Resolve a metric-port ref to its current value. Prefers yId (robust to yIN
 * reorder); falls back to a fixed index (e.g. GroupComparison's single-value
 * multi-Y mode). Returns NaN when the node/column/series is gone.
 */
export function resolveStoredValueRef(ref) {
	if (!ref) return NaN;
	// A PLOT metric port cell: `{ plotId, outKey, index }` picks series `index` of the plot's
	// metric out-column (one value per series, in plot-data order; e.g. an actogram marker
	// rule's `r1_tau`). Series have no stable id to prefer, so the index is the address.
	if (ref.plotId != null) {
		const plot = (core.plots ?? []).find((p) => p.id === ref.plotId);
		const colId = plot?.metricOut?.[ref.outKey];
		if (colId == null || colId === -1) return NaN;
		const data = core.rawData.get(colId);
		if (!Array.isArray(data) || !Number.isInteger(ref.index)) return NaN;
		const v = data[ref.index];
		return typeof v === 'number' ? v : NaN;
	}
	const tp = (core.tableProcesses ?? []).find((t) => t.id === ref.tpId);
	const colId = tp?.args?.out?.[ref.outKey];
	if (colId == null || colId === -1) return NaN;
	const data = core.rawData.get(colId);
	if (!Array.isArray(data)) return NaN;
	let idx = 0;
	if (ref.yId != null) {
		const yIN = tp.args.yIN;
		const yINs = Array.isArray(yIN) ? yIN : yIN != null && yIN !== -1 ? [yIN] : [];
		idx = yINs.indexOf(ref.yId);
		if (idx === -1) return NaN;
	} else if (Number.isFinite(ref.index)) {
		idx = ref.index;
	}
	const v = data[idx];
	return typeof v === 'number' ? v : NaN;
}

/**
 * Resolve the current numeric value of a stored value entry.
 * Ref entries resolve live from their metric output column; getter entries
 * call the live getter; both fall back to a static snapshot (used after
 * deserialisation when neither resolves).
 */
export function getStoredValue(name) {
	const entry = core.storedValues[name];
	if (!entry) return NaN;
	if (entry.ref) {
		const v = resolveStoredValueRef(entry.ref);
		return Number.isFinite(v) ? v : (entry.staticValue ?? v);
	}
	if (typeof entry.getter === 'function') {
		try {
			return entry.getter();
		} catch (e) {
			console.warn(`Stored value '${name}' getter failed:`, e.message);
			return entry.staticValue ?? NaN;
		}
	}
	return entry.staticValue ?? NaN;
}

/** Remove a stored value by name. */
export function removeStoredValue(name) {
	delete core.storedValues[name];
}

/**
 * Rewrite every consumer reference to a renamed stored value so formulas keep
 * working: FormulaColumn `{type:'stored', key}` tokens, BlankColumn
 * `storedValueRefs` (row → key), and StoredValueGroup `groups[].keys`.
 * Shared by renameStoredValue below and the undo/redo op (operations.js), so
 * both directions of an undo propagate symmetrically.
 */
export function propagateStoredValueRename(oldName, newName) {
	if (oldName === newName) return;
	for (const tp of core.tableProcesses ?? []) renameStoredValueInArgs(tp?.args, oldName, newName);
}

/**
 * propagateStoredValueRename for one node's args (live args, or a saved copy of them such as
 * the undo watcher's baseline, paramDiffWatcher.followStoredValueRename).
 */
export function renameStoredValueInArgs(args, oldName, newName) {
	if (!args || oldName === newName) return;
	if (Array.isArray(args.tokens)) {
		for (const t of args.tokens) {
			if (t?.type === 'stored' && t.key === oldName) t.key = newName;
		}
	}
	if (args.storedValueRefs && typeof args.storedValueRefs === 'object') {
		for (const [idx, key] of Object.entries(args.storedValueRefs)) {
			if (key === oldName) args.storedValueRefs[idx] = newName;
		}
	}
	if (Array.isArray(args.groups)) {
		for (const g of args.groups) {
			if (!Array.isArray(g?.keys)) continue;
			for (let i = 0; i < g.keys.length; i++) {
				if (g.keys[i] === oldName) g.keys[i] = newName;
			}
		}
	}
}

/** Rename a stored value (updating formula references), returning the new name. */
export function renameStoredValue(oldName, newName) {
	if (oldName === newName || !(oldName in core.storedValues)) return oldName;
	const finalName = uniqueStoredValueName(newName);
	core.storedValues[finalName] = core.storedValues[oldName];
	delete core.storedValues[oldName];
	propagateStoredValueRename(oldName, finalName);
	return finalName;
}

export function snapToGrid(value) {
	return Math.round(value / appState.gridSize) * appState.gridSize;
}

// TODO: change to grid* layout
function findNextAvailablePosition(existingPlots) {
	const baseX = 10;
	const baseY = 20;
	const offsetX = 40;
	const offsetY = 40;

	// Scan from zero each call; restarting avoids unbounded drift once plots
	// are deleted and prior slots become free again.
	for (let attempt = 0; attempt < 1000; attempt++) {
		const x = snapToGrid(baseX + attempt * offsetX);
		const y = snapToGrid(baseY + attempt * offsetY);
		const collision = existingPlots.some((p) => Math.abs(p.x - x) < 30 && Math.abs(p.y - y) < 30);
		if (!collision) return { x, y };
	}
	return { x: snapToGrid(baseX), y: snapToGrid(baseY) };
}

/**
 * Union of scalar / array column-ID field names across every registered
 * tableProcess. Each tableProcess declares its own columnIdFields on its
 * definition (see each TP's `export const definition`); this function
 * collects them so the generic ref-rewriting helpers don't need a
 * central hardcoded registry. Called lazily to give tableProcessMap time
 * to populate during module init.
 */
function _getColIdFieldSets() {
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local set built and consumed inside this function; never read reactively
	const scalar = new Set();
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local set built and consumed inside this function; never read reactively
	const array = new Set();
	const map = appConsts.tableProcessMap;
	if (map && typeof map.values === 'function') {
		for (const entry of map.values()) {
			const fields = entry?.definition?.columnIdFields ?? entry?.columnIdFields;
			if (!fields) continue;
			for (const f of fields.scalar ?? []) scalar.add(f);
			for (const f of fields.array ?? []) array.add(f);
		}
	}
	return { scalar, array };
}

/**
 * Replace all downstream references to `oldColId` with `newColId`.
 * Updates: column refIds, table-process input args and output args,
 * table columnRefs, and plot data refs.
 */
export function replaceColumnRefs(newColId, oldColId) {
	if (newColId === oldColId) return;

	core.data.forEach((col) => {
		if (col.refId === oldColId) col.refId = newColId;
	});

	// A single-entry remap: same walker as the bulk swap path, so scalar/array/
	// out/nested-TP handling can't drift between the two.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- single-entry remap lookup passed straight to the walker below; never read reactively
	const map = new Map([[oldColId, newColId]]);
	core.tableProcesses.forEach((tp) => {
		_remapInTPArgs(tp.args, map);
	});

	core.plots.forEach((plot) => {
		if (plot.type === 'tableplot') {
			if (plot.plot.columnRefs) {
				plot.plot.columnRefs = plot.plot.columnRefs.map((id) => (id === oldColId ? newColId : id));
			}
		} else {
			plot.plot.data?.forEach((d) => {
				remapSeriesRefs(d, (id) => (id === oldColId ? newColId : id));
			});
		}
	});
}

/**
 * Atomically swap all downstream references between two column IDs.
 * Uses a temporary sentinel (one below the minimum real column ID) so
 * the three-step A→temp, B→A, temp→B pattern cannot collide with any
 * existing column ID.
 */
export function swapColumnRefs(idA, idB) {
	if (idA === idB) return;
	// Pick a sentinel that cannot be a real column ID
	const allIds = core.data.map((c) => c.id);
	const TEMP_ID = allIds.length ? Math.min(...allIds) - 1 : -1;
	replaceColumnRefs(TEMP_ID, idA);
	replaceColumnRefs(idA, idB);
	replaceColumnRefs(idB, TEMP_ID);
}

/**
 * Walk a TP args tree applying an id→id swap map in-place.
 * Each slot is visited once, so a single map holding {a→b, b→a} yields
 * the same atomic swap as the 3-phase temp-id approach.
 */
function _remapInTPArgs(args, map) {
	if (!args || typeof args !== 'object') return;

	const { scalar, array } = _getColIdFieldSets();

	for (const field of scalar) {
		const v = args[field];
		if (typeof v === 'number' && map.has(v)) args[field] = map.get(v);
	}

	for (const field of array) {
		const arr = args[field];
		if (Array.isArray(arr)) {
			for (let i = 0; i < arr.length; i++) {
				if (map.has(arr[i])) arr[i] = map.get(arr[i]);
			}
		}
	}

	if (args.out && typeof args.out === 'object') {
		for (const key of Object.keys(args.out)) {
			if (map.has(args.out[key])) args.out[key] = map.get(args.out[key]);
		}
	}

	if (Array.isArray(args.tableProcesses)) {
		for (const nested of args.tableProcesses) {
			if (nested?.args) _remapInTPArgs(nested.args, map);
		}
	}
}

/**
 * Atomically swap all downstream references for multiple column pairs in a
 * single pass over core.data / tables / plots.
 * @param {Array<[number, number]>} pairs - array of [fromId, toId] pairs to swap
 */
export function swapColumnRefsBulk(pairs) {
	if (!pairs.length) return;
	const valid = pairs.filter(([a, b]) => a !== b && a >= 0 && b >= 0);
	if (!valid.length) return;

	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local remap lookup passed straight to the walker below; never read reactively
	const map = new Map();
	for (const [a, b] of valid) {
		map.set(a, b);
		map.set(b, a);
	}

	core.data.forEach((col) => {
		if (map.has(col.refId)) col.refId = map.get(col.refId);
	});

	core.tableProcesses.forEach((tp) => _remapInTPArgs(tp.args, map));

	core.plots.forEach((plot) => {
		if (plot.type === 'tableplot') {
			const refs = plot.plot.columnRefs;
			if (refs) {
				for (let i = 0; i < refs.length; i++) {
					if (map.has(refs[i])) refs[i] = map.get(refs[i]);
				}
			}
		} else {
			plot.plot.data?.forEach((d) => {
				remapSeriesRefs(d, (id) => (map.has(id) ? map.get(id) : id));
			});
		}
	});
}

export function outputCoreAsJson() {
	// One serialisation pass (ROB-U3). The top level is assembled as a plain object whose
	// values are the live session objects, and JSON.stringify walks them once; it already
	// drops function-valued properties and calls each class's toJSON. Key order matches the
	// old copy-parse-patch-stringify route, so the saved file is byte-identical: core's keys
	// in declaration order (rawData and storedValues keep their slots), then appState,
	// version and, when present, generatedBy.
	const output = {};
	for (const [key, val] of Object.entries(core)) {
		if (key !== 'generatedBy' && key !== 'unknownFields') output[key] = val;
	}
	// A Map stringifies as {}, so the raw series go in as a plain object.
	output.rawData = Object.fromEntries(core.rawData);
	// Resolve live getters into static snapshots for serialisation. Ref entries
	// (metric-port refs) additionally keep the ref itself so they re-resolve
	// live after import; the snapshot doubles as a fallback (and feeds the
	// Python export, which reads staticValue).
	const resolvedSV = {};
	for (const [name, entry] of Object.entries(core.storedValues)) {
		resolvedSV[name] = {
			source: entry.source,
			...(entry.ref ? { ref: { ...entry.ref } } : {}),
			// The identity key (`<owner>|<default name>`, see storedValueClaims.js) lets
			// the value's own button claim this snapshot after a reload, even renamed.
			// Anonymous `anon:` keys name one mounted button and are not saved.
			...(typeof entry.key === 'string' && !entry.key.startsWith('anon:')
				? { key: entry.key }
				: {}),
			staticValue: getStoredValue(name)
		};
	}
	output.storedValues = resolvedSV;
	output.appState = appState;
	output.version = appConsts.version;
	// generatedBy sits beside the version and is omitted entirely when absent: a session nobody
	// generated shouldn't carry `"generatedBy": null`, and re-exporting an AI-built session must
	// keep the fingerprint (that is the point; the copy a user sends back stays traceable).
	if (core.generatedBy) output.generatedBy = core.generatedBy;
	// Top-level fields of the loaded file this version does not know (ROB-22), written back
	// last and never over a field the save writes. Only a load sets core.unknownFields.
	mergeUnknown(output, Object.entries(core.unknownFields ?? {}));
	return JSON.stringify(output, null, 2);
}

// The live session's process-node graph (P9, 2026-12-19). It was cached under a key string
// that JSON-stringified every node's settings and every plot, plus every column's data hash,
// rebuilt on each read that saw a new key: so every computed value rebuilt the whole graph
// (206 rebuilds in one load of exemplar 37, 4 per edit), and every rebuild handed every node
// card new objects. Now the graph is one module-level $derived over what the builder reads:
// Svelte's own per-signal write versions are the version counters, so the graph is rebuilt
// exactly when something it was built from changed, and never for data alone (the builder
// reads no data). Module-level, so it has no owner and cannot go derived_inert (the same as
// columnNameTable.svelte.js), and every reader shares one build. The per-node execution keys,
// which DO follow the data, are a separate derived below that never rebuilds the graph.
const liveGraph = $derived.by(() => buildProcessNodeGraph(core, appConsts));

// Ids of the nodes whose execution key changed since the previous evaluation (the canvas's
// brief "changed" highlight). `previousKeys` is plain state the derived keeps between runs.
let previousKeys = new Map();
const liveChangedNodeIds = $derived.by(() => {
	const { keys, changedNodeIds } = processNodeExecutionKeys(core, liveGraph.nodes, previousKeys);
	previousKeys = keys;
	return changedNodeIds;
});

/**
 * The live session's workflow graph: `{ nodes, connections, rawConnections }`. Reactive: a
 * reader re-runs when the graph's shape, labels or ports change, not when data does.
 * Keeps graph derivation out of UI components.
 */
export function getProcessNodeGraph() {
	return liveGraph;
}

/** Ids of the nodes that recomputed since the graph's execution keys were last read. Reactive. */
export function getChangedNodeIds() {
	return liveChangedNodeIds;
}
