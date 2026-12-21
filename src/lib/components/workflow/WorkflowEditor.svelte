<script>
	// @ts-nocheck
	import {
		core,
		appState,
		appConsts,
		getProcessNodeGraph,
		getChangedNodeIds,
		absorbColumnIntoGroup,
		extractColumnFromAnyGroup,
		createNote,
		removeNote,
		createGroup,
		createComposite,
		removeComposite,
		createOrphanProcess,
		replaceColumnRefs,
		deleteOperationNode,
		pushObj,
		controlPanelInset
	} from '$lib/core/core.svelte.js';
	import { untrack, tick, flushSync, onMount } from 'svelte';
	import ErrorBoundary from '$lib/components/reusables/ErrorBoundary.svelte';
	import { store } from '$lib/core/localData.svelte.js';
	import {
		encodeEnvelope,
		parseEnvelope,
		partitionEntries,
		writeToSystemClipboard,
		clearPlotInputs
	} from '$lib/core/nodeClipboard.js';
	import { reconcileOutputs } from '$lib/core/reconcileOutputs.js';
	import { computeInterface, flattenMembers } from '$lib/core/composite.js';
	import { addNotification } from '$lib/core/notifications.svelte.js';
	import { processInputRefusal } from '$lib/core/processInputRules.js';
	import { Column, getColumnById, removeColumn } from '$lib/core/Column.svelte';
	import { displayNameById } from '$lib/core/columnLabels.js';
	import { mutationService } from '$lib/core/mutationService.js';
	import { addAnalysis, addPlotNode, answerQuestion } from './autoWireSpawn.js';
	import { collectDataSources, isAnalysisOrPlot } from './autoWire.js';
	import { canAsk } from './questionChains.js';
	import { questionCard } from './questionCardPrefs.svelte.js';
	import { tourState } from '$lib/core/tourRunner.svelte.js';
	import QuestionCard from './QuestionCard.svelte';
	import { createLazyPointerCapture } from '$lib/core/lazyPointerCapture.js';
	import { canonicalNodeViz, plotDataFromSpec } from '$lib/plots/canonicalNodeViz.js';
	import { referenceEdges, findQuickPlot } from './referenceEdges.js';
	import { tableTakesColumns } from '$lib/plots/Tableplot/tableSource.js';
	import { history } from '$lib/core/opHistory.svelte.js';
	import { detachColumnSetFromTP } from '$lib/core/TableProcess.svelte';
	import {
		selectPlot,
		deselectAllPlots,
		nextPlotSpawnPosition,
		plotSetChannel,
		detachColumnSetFromPlot,
		plotInnerFromJSON
	} from '$lib/core/Plot.svelte';
	import {
		plotNodeSlots,
		resolveOverlayPort,
		isNewLinePort,
		supportsOverlays
	} from '$lib/core/ProcessNode.svelte.js';
	import {
		applyOverlayWire,
		clearOverlayPort,
		removeOverlayWire,
		rerouteOverlayWire,
		overlayPortSelection
	} from './overlayWiring.js';
	import {
		isEncodingPort,
		applyEncodingWire,
		clearEncodingPort,
		removeEncodingWire,
		rerouteEncodingWire,
		encodingPortSelection
	} from './encodingWiring.js';
	import { recordChainRef } from '$lib/core/chainRefs.js';
	import WorkflowNode from './WorkflowNode.svelte';
	import GroupNode from './GroupNode.svelte';
	import TableProcessNode from './TableProcessNode.svelte';
	import { getGroupPortY } from './groupPortPositions.svelte.js';
	import WorkflowEdges from './WorkflowEdges.svelte';
	import EmbeddedPlot from './EmbeddedPlot.svelte';
	import { positionEdges } from './edgeLayout.js';
	import Icon from '$lib/icons/Icon.svelte';
	import NodePalette from './NodePalette.svelte';
	import AddDataPrompt from '$lib/components/views/AddDataPrompt.svelte';
	import { tooltip } from '$lib/utils/tooltip.js';
	import { scrollFade } from '$lib/utils/scrollFade.js';
	import SelectionLayoutToolbar from '$lib/components/reusables/SelectionLayoutToolbar.svelte';
	import { alignBoxes, distributeBoxes, rectsIntersect } from '$lib/core/layoutHelpers.js';
	import { startEdgePan, noteEdgePanMouse, stopEdgePan } from '$lib/core/edgePan.svelte.js';
	import CompactNode from './CompactNode.svelte';
	import { computeOwner, computeKey } from '$lib/core/computeOwners.svelte.js';
	import NodeActions, { nodeActionsWidth } from './NodeActions.svelte';
	import ColumnSelector from '$lib/components/inputs/ColumnSelector.svelte';
	import {
		COMPACT_W,
		SQUARED_KINDS,
		compactNodeHeight,
		compactPortAnchorY
	} from './nodeGeometry.js';
	import { NODE_HEADER_H, nodeRowCentreY, nodePortAreaHeight } from './nodeRows.js';
	import { buildNodeLayout, nodeLayoutMatches, parseNodeLayout } from './nodeLayoutIO.js';
	import { markSessionEdited } from '$lib/core/unsavedChanges.svelte.js';
	import { settleBoxes, nudgeForGrowth } from './settleOverlaps.js';
	import { helpHintMayShow, HELP_CALLOUT_ROOM } from '$lib/core/helpHint.svelte.js';
	import {
		registerCanvas,
		placeNewNodes,
		placeNode,
		revealPan,
		fitViewport,
		openingViewport,
		allInView,
		boxesTouch,
		FIT_PAD,
		isSinkId
	} from '$lib/core/canvasPlacement.js';
	import { computeNodeLayers } from './nodeLayers.js';
	import { isEditableTarget, yieldEscapeToField } from '$lib/utils/editableTarget.js';
	import {
		portKeyAction,
		isWireCandidate,
		cycleIndex,
		wiringMessages,
		PORT_KEYS_HELP_ID,
		PORT_KEYS_HELP,
		NODE_KEYS_HELP_ID,
		NODE_KEYS_HELP,
		nodeCardKeyAction
	} from './keyboardWiring.js';
	import { portLabel } from './portLabels.js';
	import { getNodeName } from '$lib/core/nodeNaming.js';
	import NodeOwner from './NodeOwner.svelte';
	import { makeCycleCheck, CYCLE_REFUSAL } from '$lib/core/wiringCycles.js';
	import {
		loadProgress,
		registerSessionRevealer,
		setLoadPhase,
		setLoadDone,
		yieldToBrowser,
		lastLoadActivityAt
	} from '$lib/core/loadProgress.svelte.js';
	import { pendingComputeTasks } from '$lib/workers/workerPool.js';
	import { readyToArrange, sizeWatch } from './arrangeGate.js';

	// `addDataPrompt`: +page asks for the empty-session prompt only once the start screen is out of
	// the way (startVisibility.js), so the two never stack.
	let { inline = false, addDataPrompt = false } = $props();

	const NODE_WIDTH = 160;
	const TP_NODE_WIDTH = 230; // mirrors TableProcessNode .tp-card width
	const NODE_HEIGHT = 48;
	// Header strip height; port-row geometry (row height, row centres) lives in nodeRows.js.
	const HEADER_H = NODE_HEADER_H;
	// Per-layer horizontal step for the topological (Tidy) layout. Nodes are
	// 160–240px wide, so this needs generous headroom to leave a clear gap and
	// room for the connecting wires between columns.
	const COL_WIDTH = 320;
	const ROW_HEIGHT = 280;
	const PADDING = 50;
	const EDITOR_PANEL_WIDTH = 220;
	const EDITOR_PANEL_MAX_HEIGHT = 320;

	// Pan / zoom constants
	const MIN_ZOOM = 0.15;
	const MAX_ZOOM = 4;
	const ZOOM_STEP = 0.1;

	// Plot preview thumbnail constants
	const PLOT_PREVIEW_DEFAULT_W = 240; // px — default preview width (wider than node header)
	const MIN_PREVIEW_W = 80; // px — minimum preview panel width when resizing
	const MIN_PREVIEW_H = 60; // px — minimum preview panel height when resizing
	const MIN_NOTE_W = 140; // px — minimum note node width when resizing
	const MIN_NOTE_H = 70; // px — minimum note body height when resizing

	// Derive the natural preview height from a plot's aspect ratio (no cropping by default)
	function getDefaultPreviewH(plotObj) {
		if (!plotObj?.width) return PLOT_PREVIEW_DEFAULT_W; // fallback: square if no width info
		return plotObj.height * (PLOT_PREVIEW_DEFAULT_W / plotObj.width);
	}

	/**
	 * height ÷ width of the real plot, or 1 when it has no usable size yet.
	 *
	 * The preview box is LOCKED to this. EmbeddedPlot fits the plot into the box with a uniform
	 * `Math.min(w/plotW, h/plotH)` scale — aspect-preserving, so whichever axis is the tighter
	 * fit wins and the other is left with slack. The box starts at the plot's own ratio, so a
	 * fresh node fits exactly; the empty space only appeared once the resize handle moved the two
	 * dimensions independently. Keeping the box on the plot's ratio removes the slack at the
	 * source, without the alternative of a non-uniform scale, which would fill the panel by
	 * stretching the glyphs and turning round markers into ellipses.
	 */
	function plotAspect(plotObj) {
		const w = Number(plotObj?.width);
		const h = Number(plotObj?.height);
		return w > 0 && h > 0 ? h / w : 1;
	}

	/** A preview box of the plot's shape, honouring both minimums. */
	// Whether this plot can lay out to an arbitrary box (see Scatterplot's `renderBox`).
	// Feature-detected, so migrating another plot type is a change in that plot alone.
	function laysOutToBox(plotObj) {
		// plotObj is the Plot WRAPPER; the geometry (and `renderBox`) lives on plotObj.plot.
		return plotObj?.plot != null && 'renderBox' in plotObj.plot;
	}

	function previewBoxFor(plotObj, width) {
		const aspect = plotAspect(plotObj);
		let w = Math.max(MIN_PREVIEW_W, width);
		let h = w * aspect;
		// A very wide plot can hit the height floor first; widen back out so the ratio holds
		// rather than silently letterboxing again at small sizes.
		if (h < MIN_PREVIEW_H) {
			h = MIN_PREVIEW_H;
			w = Math.max(MIN_PREVIEW_W, h / aspect);
		}
		return { w: Math.round(w), h: Math.round(h) };
	}

	// Per-plot preview size overrides keyed by node id
	const plotPreviewSizes = $state({});

	// --- Insert modals ---

	const processGraph = $derived.by(() => getProcessNodeGraph());

	// Derive workflow nodes from the cached ProcessNode graph adapter.
	const allNodes = $derived.by(() => processGraph.nodes ?? []);

	const changedNodeIds = $derived.by(() => new Set(getChangedNodeIds()));

	// --- Session-load reveal (U32) ---
	// A loaded session's nodes are mounted a few at a time rather than in one frame: mounting
	// a large session at once froze the page for seconds with no progress (exemplar 37). While
	// a load is reading, none of its nodes is drawn; then revealSession mounts the analyses and
	// data nodes, then the plots, inside a time budget per turn, yielding to the browser between
	// turns so the load indicator paints its counts. Every node ends up mounted, in the same
	// positions and at the same zoom (the fit on load waits for the reveal), so what is drawn
	// once the load settles is what an all-at-once mount drew. core/loadProgress.svelte.js.
	// The nodes are mounted out of sight and shown together once arranged (`arranging`, below).
	const REVEAL_BUDGET_MS = 40;
	// The ids in reveal order, and how many of them are mounted; null when not revealing.
	let revealOrder = $state.raw(null);
	let revealedUpTo = $state(0);
	const drawnNodes = $derived.by(() => {
		if (!loadProgress.revealing) return allNodes;
		// Reading (a new load): nothing drawn yet. The previous load's order is not cleared
		// when its reveal ends (see revealSession), so the phase tells a new load apart.
		if (!revealOrder || loadProgress.phase === 'reading') return [];
		const pending = new Set(revealOrder.slice(revealedUpTo));
		return allNodes.filter((n) => !pending.has(n.id));
	});

	async function revealSession() {
		// In the graph's own order (data, analyses, plots, then notes, groups and composites),
		// as an all-at-once mount ran them: output columns an analysis or plot creates as it
		// mounts take the next free ids, so the order decides the ids, and a different order
		// would save the same session with renumbered columns.
		const ids = untrack(() => allNodes).map((n) => ({ id: n.id, plot: n.type === 'plot' }));
		const plotTotal = ids.filter((n) => n.plot).length;
		const firstPlot = ids.findIndex((n) => n.plot);
		revealOrder = ids.map((n) => n.id);
		revealedUpTo = 0;
		let analyses = 0;
		let plots = 0;
		let inPlots = false;
		setLoadPhase('analyses', firstPlot < 0 ? ids.length : firstPlot);
		try {
			while (revealedUpTo < ids.length) {
				// The first plot starts the plots step, in a turn of its own: the analyses
				// step has shown its full count ("5 of 5") before the turn that moved on.
				if (revealedUpTo === firstPlot && !inPlots) {
					inPlots = true;
					setLoadPhase('plots', plotTotal);
				}
				const t0 = performance.now();
				// Mount one node at a time until the turn's budget is spent: a heavy node (a
				// 600-column group, a plot of 100k points) ends its turn on its own.
				while (revealedUpTo < ids.length && performance.now() - t0 < REVEAL_BUDGET_MS) {
					if (!inPlots && revealedUpTo === firstPlot) break;
					if (ids[revealedUpTo].plot) plots++;
					else analyses++;
					revealedUpTo++;
					flushSync();
				}
				// Nodes after the last plot (notes, groups) count as finishing the plots step.
				setLoadDone(plots > 0 ? plots : analyses);
				await yieldToBrowser();
			}
		} finally {
			// Every node is mounted now: keep the order (nothing pending) until loadProgress
			// clears `revealing`. Nulling it here drew NO nodes for the turn in between, so the
			// whole canvas unmounted and mounted again, and an analysis destroyed mid-compute
			// left its result unpublished (its stored values never registered).
			revealedUpTo = revealOrder?.length ?? 0;
		}
	}

	onMount(() =>
		registerSessionRevealer(
			revealSession,
			// The settle pass below has run for the latest load (it skips an empty canvas).
			() => allNodes.length === 0 || appState.settleLayoutRequest === appState.settleLayoutHandled
		)
	);

	// "What do you want to know?" (QuestionCard): offered while the session holds data with a
	// time and a number column but nothing made from it yet, unless closed in this browser or a
	// tour is running (a tour has its own steps to follow).
	const askableSources = $derived(
		collectDataSources(allNodes, getColumnById, appConsts.tableProcessMap).filter(
			(s) => !s.derived && canAsk(s)
		)
	);
	const showQuestionCard = $derived(
		!addDataPrompt &&
			!questionCard.dismissed &&
			!tourState.activeTour &&
			askableSources.length > 0 &&
			!allNodes.some((n) => isAnalysisOrPlot(n, appConsts.tableProcessMap))
	);

	/** Answer a question from the card: make its chain, select the first node it made. */
	function askQuestion(key, source) {
		const result = answerQuestion(key, source);
		const first = result.nodeIds[0];
		if (first) {
			appState.canvasSelectedNodeId = first;
			multiSelectedNodeIds = new Set([first]);
			bringNodeToFront(first);
		}
		return result;
	}

	// --- Edge derivation split into topology + positioned ---

	// Whether a node renders as a compact square. Groups/composites track their own
	// persisted `collapsed` flag; data/process/tableprocess use collapsedNodeIds
	// (default expanded — a node is compact only if explicitly collapsed).
	// Plots and notes are never compact.
	function isCompact(node) {
		if (node?.type === 'group') return node?.groupObj?.collapsed === true;
		if (node?.type === 'composite') return node?.compositeObj?.collapsed === true;
		return SQUARED_KINDS.has(node?.type) && collapsedNodeIds.has(node?.id);
	}

	// Nodes that offer a compact/detailed toggle (the hover button on the card).
	function canToggleCompact(node) {
		return SQUARED_KINDS.has(node?.type) || node?.type === 'group' || node?.type === 'composite';
	}

	function getPortAnchorY(node, portName, direction) {
		// Compact nodes distribute their ports as a centered stack over the square
		// body (no header), so the anchor is purely formula-based here.
		if (isCompact(node)) {
			const ports = direction === 'out' ? (node.ports?.outputs ?? []) : (node.ports?.inputs ?? []);
			const h = compactNodeHeight(
				node.ports?.inputs?.length ?? 0,
				node.ports?.outputs?.length ?? 0
			);
			let idx = ports.findIndex((p) => p.name === portName);
			if (idx < 0) idx = 0;
			return compactPortAnchorY(idx, ports.length, h);
		}
		// Group rows can expand to show MiniDataTable previews, which makes
		// the simple index-based formula wrong. GroupNode publishes per-port Y
		// after layout — use that when available, otherwise fall through to
		// the formula (covers initial paint and non-group nodes).
		if (node?.type === 'group' || node?.type === 'tableprocess' || node?.type === 'process') {
			const published = getGroupPortY(node.id, portName);
			if (typeof published === 'number') return published;
		}
		// Grouped plot nodes: both sides use plotNodeSlots() — inputs include
		// "Series N" header rows, and output rows (passthrough + metric ports)
		// are slot-aligned with their series — shared with WorkflowNode's
		// renderer so the anchor lines up exactly with the rendered dot.
		if (node?.type === 'plot') {
			const ins = node.ports?.inputs ?? [];
			if (ins.some((p) => p?.axis || p?.overlay)) {
				const { inputRows, outputRows } = plotNodeSlots(ins, node.ports?.outputs ?? []);
				const row =
					direction === 'out'
						? outputRows.find((r) => r.port?.name === portName)
						: inputRows.find((r) => r.kind === 'port' && r.port?.name === portName);
				if (row) return nodeRowCentreY(row.slot);
			}
		}
		const ports = direction === 'out' ? (node.ports?.outputs ?? []) : (node.ports?.inputs ?? []);
		if (ports.length === 0) return nodeRowCentreY(0);
		let idx = ports.findIndex((p) => p.name === portName);
		if (idx < 0) {
			idx = ports.findIndex((p) => {
				if (!p?.name?.includes('*')) return false;
				const prefix = p.name.replace('*', '');
				return portName?.startsWith(prefix);
			});
		}
		idx = Math.max(0, idx);
		return nodeRowCentreY(idx);
	}

	/**
	 * Width of a node's card, used to compute the right-edge anchor X for
	 * outgoing edges. Group cards can be wider than the default NODE_WIDTH and
	 * are user-resizable, so we look up the live width on the group object.
	 */
	function getNodeWidth(node) {
		if (isCompact(node)) return COMPACT_W;
		if (node?.type === 'group') return node?.groupObj?.width ?? NODE_WIDTH;
		// Plot nodes match their (resizable) preview width. Process / table-process
		// nodes widen to the editor-panel width when expanded so the header and the
		// expanded panel form one clean column. This is the single source of truth
		// for the node's rendered width AND its output-port anchor X, so edges stay
		// attached when a node grows on expand.
		if (node?.type === 'plot') return plotPreviewSizes[node.id]?.w ?? PLOT_PREVIEW_DEFAULT_W;
		// Notes carry their own resizable width on the note object.
		if (node?.type === 'note') return node?.noteObj?.width ?? 200;
		const expanded = !collapsedNodeIds.has(node?.id);
		if (node?.type === 'tableprocess' || node?.type === 'process')
			return expanded ? EDITOR_PANEL_WIDTH : TP_NODE_WIDTH;
		return NODE_WIDTH;
	}

	/** Visual height of a node EXCLUDING any plot-preview/MiniDataTable body. */
	function getNodePortAreaHeight(node) {
		if (isCompact(node)) {
			return compactNodeHeight(node?.ports?.inputs?.length ?? 0, node?.ports?.outputs?.length ?? 0);
		}
		if (node?.type === 'tableprocess' || node?.type === 'process') {
			// Side-by-side: inputs left, output-column rows right. The `all` port
			// sits in the header, so output rows = outputColumns count. (Free process
			// nodes render via TableProcessNode too.)
			const ins = node?.ports?.inputs?.length ?? 0;
			const outs = node?.outputColumns?.length ?? 0;
			const rows = Math.max(1, ins, outs);
			return nodePortAreaHeight(rows);
		}
		// Grouped plot nodes use the unified plotNodeSlots layout (series headers +
		// series-aligned output rows + trailing metric rows); non-grouped plots
		// fall back to plain row counts.
		if (node?.type === 'plot') {
			const ins = node?.ports?.inputs ?? [];
			const outs = node?.ports?.outputs ?? [];
			if (ins.some((p) => p?.axis || p?.overlay)) {
				const { totalSlots } = plotNodeSlots(ins, outs);
				return nodePortAreaHeight(Math.max(1, totalSlots));
			}
			return nodePortAreaHeight(Math.max(1, ins.length, outs.length));
		}
		const ins = node?.ports?.inputs?.length ?? 0;
		const outs = node?.ports?.outputs?.length ?? 0;
		const rows = Math.max(1, ins, outs);
		return nodePortAreaHeight(rows);
	}

	// Step 1: edge connectivity only (re-derives when core changes, NOT when positions change)
	const edgeTopology = $derived.by(() => {
		return (processGraph.connections ?? []).map((e) => ({
			fromId: e.fromId,
			toId: e.toId,
			type: e.type,
			fromPort: e.fromPort,
			toPort: e.toPort
		}));
	});

	// Synthetic "reference" edges: a plot-sourced Table to the plot
	// whose computed data it mirrors, and any plot to the node it was spawned from (quick
	// plots, View stats / View permutations Tables). Port-less (null ports anchor at each
	// node's header, see getPortAnchorY); they drive BOTH the topological layout and the
	// rendered dashed link without the plot becoming a real dataflow sink.
	// See referenceEdges.js.
	const refEdges = $derived(referenceEdges(allNodes));

	// edgeTopology + the synthetic reference links, for layout + edge rendering.
	// Kept separate from edgeTopology so wiredOutPortsByNode (real ports only)
	// ignores these port-less reference edges.
	const layoutEdges = $derived([...edgeTopology, ...refEdges]);

	// nodeId → { [outputPortName]: true } for ports with an edge. TableProcessNode
	// uses this to keep wired metric rows rendered while its Metrics section is
	// collapsed, so their edges never point at an unmounted port element.
	// (Plain objects rebuilt wholesale by the derived — never mutated afterwards.)
	const wiredOutPortsByNode = $derived.by(() => {
		const map = {};
		for (const e of edgeTopology) {
			(map[e.fromId] ??= {})[e.fromPort] = true;
		}
		return map;
	});

	// Topological layer assignment (longest path; self-edges ignored): nodeLayers.js.

	// Compute default positions based on topological layers (all edges flow left → right)
	const defaultPositions = $derived.by(() => {
		const layers = computeNodeLayers(allNodes, layoutEdges);
		const layerOffsets = {};
		const positions = {};
		let maxLayer = 0;

		for (const node of allNodes) {
			const layer = layers.get(node.id) ?? 0;
			maxLayer = Math.max(maxLayer, layer);
			if (layerOffsets[layer] == null) layerOffsets[layer] = 0;

			positions[node.id] = {
				x: layer * COL_WIDTH + PADDING,
				y: layerOffsets[layer] + PADDING
			};

			if (node.type === 'plot') {
				const ps = plotPreviewSizes[node.id];
				const h = ps ? ps.h : getDefaultPreviewH(node.plotObj);
				layerOffsets[layer] += getNodePortAreaHeight(node) + h + 24;
			} else {
				layerOffsets[layer] += getNodePortAreaHeight(node) + 24; // 24px vertical gap
			}
		}

		return { positions, maxLayer, layerOffsets };
	});

	// Persistent positions — preserves layout when topology changes AND survives
	// view switches / page reloads via localStorage. Keyed by node id (strings like
	// `data_<colId>`, `process_<procId>`, `plot_<plotId>`, etc.) which stay stable
	// across reloads because the underlying col/process/plot ids are persisted in
	// core too.
	const NODE_POSITIONS_STORAGE_KEY = 'ancir.workflow.nodePositions';

	/** Parse the localStorage layout cache into {positions, collapsedIds, sizes}. */
	function loadStoredLayout() {
		try {
			const raw = typeof localStorage !== 'undefined' && store.getItem(NODE_POSITIONS_STORAGE_KEY);
			if (!raw) return parseNodeLayout(null);
			return parseNodeLayout(JSON.parse(raw));
		} catch {
			return parseNodeLayout(null);
		}
	}

	const _storedLayout = loadStoredLayout();
	let stablePositions = $state(_storedLayout.positions);
	// Seed resized plot preview boxes from the same cache, so a reload keeps a
	// node the size the user dragged it to (a session import overrides this via
	// the adopt effect below).
	Object.assign(plotPreviewSizes, _storedLayout.sizes);
	let _knownNodeIds = new Set(Object.keys(_storedLayout.positions));
	// Last layout object WorkflowEditor itself wrote into core.nodeLayout, so the
	// adopt-on-import effect can tell its own writes apart from an external (import)
	// replacement and avoid a feedback loop.
	let _mirroredLayout = null;
	// The layout object adopted from the last session import. The mirror effect
	// REPLACES core.nodeLayout (dropping entries for nodes not yet on the canvas),
	// so this retained snapshot is the authority for positioning a node that loads
	// AFTER its layout was adopted (plots / free processes appear last).
	let _importedLayout = null;

	// Whether the new-node effect below has run once. Nodes already in the session when the
	// canvas first lays itself out with nothing placed take the topological default; every
	// node that appears after that is one the user just added, and is placed by placeFresh.
	let _placedOnce = false;

	// Per-node stacking order so the most-recently added / selected node renders on
	// top (new nodes otherwise inherit graph order and can appear behind existing
	// ones). A monotonic counter; nodes never touched this session keep 0 and fall
	// back to the expanded/collapsed base z. Not persisted — order is only about the
	// live session; on reload nodes render in stable graph order.
	let nodeZ = $state({});
	let _nodeZCounter = 100;
	function bringNodeToFront(id) {
		if (id != null) nodeZ[id] = ++_nodeZCounter;
	}
	// Selecting a node (which every spawn does) brings it to the front.
	$effect(() => {
		const id = appState.canvasSelectedNodeId;
		if (id != null) untrack(() => bringNodeToFront(id));
	});

	$effect(() => {
		const currentNodes = allNodes;
		const currentIds = new Set(currentNodes.map((n) => n.id));
		const defaults = defaultPositions.positions;
		const prev = _knownNodeIds;
		// Nodes the user just added, placed below (placeFresh, canvasPlacement.js). Not during
		// a session import (its nodes keep their saved spots, or take the topo default and
		// its own settle pass), nor for the nodes already there when the canvas first lays
		// itself out with nothing placed.
		const fresh = [];
		const importSettling = untrack(
			() =>
				!!appState.settleLayoutRequest &&
				appState.settleLayoutRequest !== appState.settleLayoutHandled
		);
		// A canvas mounting onto a session that already has a layout (the user was in the
		// workspace view) places the nodes that were added while it was away by the same rule.
		const hasLayout = () =>
			untrack(() =>
				currentNodes.some(
					(n) => stablePositions[n.id] || Number.isFinite(core.nodeLayout?.[n.id]?.x)
				)
			);
		const live = !importSettling && (prev.size > 0 || _placedOnce || hasLayout());

		// Assign positions to newly appeared nodes only. Priority order:
		//   1. Already pinned in stablePositions before the effect ran (a paste, a column
		//      dragged out of a group to where it was dropped).
		//   2. Group nodes use their own persisted x/y (createGroup sets it; an add places
		//      it by the same view-centre rule, newGroupPosition).
		//   3. A saved session layout entry (a load, an undone delete).
		//   4. A node the user just added: beside the node it follows, else the middle of the
		//      view, never on top of another node (placeFresh, canvasPlacement.js).
		//   5. Fall back to the topo-layered default.
		for (const node of currentNodes) {
			if (prev.has(node.id)) continue;
			const saved = _importedLayout?.[node.id] ?? core.nodeLayout?.[node.id];
			if (stablePositions[node.id]) {
				// Already pinned by the caller — leave it untouched.
			} else if (node.type === 'group' && node.groupObj) {
				stablePositions[node.id] = { x: node.groupObj.x, y: node.groupObj.y };
			} else if (Number.isFinite(saved?.x) && Number.isFinite(saved?.y)) {
				// A persisted session layout pins this node — honour it even if the
				// node appeared AFTER the adopt-layout effect ran. Without this, a
				// late-arriving plot / free-process node (loaded after its layout was
				// adopted) loses its saved position and gets re-flowed by the topo
				// default, which can land it on top of another node.
				stablePositions[node.id] = { x: saved.x, y: saved.y };
			} else if (live) {
				fresh.push(node.id);
			} else if (defaults[node.id]) {
				stablePositions[node.id] = { ...defaults[node.id] };
			}

			// Same story for a saved preview size: plot nodes load AFTER the
			// adopt-layout effect has run, so without this a resized plot would
			// snap back to the default box on session load.
			if (!plotPreviewSizes[node.id] && Number(saved?.w) > 0 && Number(saved?.h) > 0) {
				// Keep the WIDTH the session chose and re-derive the height. Sessions saved
				// before the box was aspect-locked carry whatever shape the old free resize
				// left, and honouring that verbatim would reproduce the very gap this change
				// removes — on exactly the sessions that already have it.
				plotPreviewSizes[node.id] =
					node.plotObj && !laysOutToBox(node.plotObj)
						? previewBoxFor(node.plotObj, Number(saved.w))
						: { w: Number(saved.w), h: Number(saved.h) };
			}
		}

		// Clean up positions (and any saved preview size) for removed nodes. A node folded into
		// a composite is hidden, not removed: it keeps its spot (persistPositions pins it), so
		// uncombining puts it back where it was rather than placing it as a new node.
		const folded = untrack(() => new Set(core.composites.flatMap((c) => c.memberIds ?? [])));
		for (const id of prev) {
			if (!currentIds.has(id) && !folded.has(id)) {
				delete stablePositions[id];
				delete plotPreviewSizes[id];
			}
		}

		_knownNodeIds = currentIds;
		_placedOnce = true;
		// By their drawn size: this runs after the DOM update, so the new nodes have already
		// rendered (at the topo fallback) and an expanded analysis is measured at its full height.
		if (fresh.length > 0) untrack(() => placeFresh(fresh));
	});

	// The node a new one is placed beside when it is not wired to anything yet: the node
	// that was selected BEFORE the add (every add selects what it made, so the live selection
	// is no use by the time the new node is placed). Null once the user deselects.
	let _anchorId = null;
	$effect(() => {
		const id = appState.canvasSelectedNodeId;
		untrack(() => {
			if (id == null || _knownNodeIds.has(id)) _anchorId = id;
		});
	});

	// Hold the preview box on the plot's aspect ratio when the PLOT changes shape.
	//
	// The box and the real plot are independently sized on purpose — a workflow resize must not
	// touch the workspace layout — but the dependency runs one way: the box is a thumbnail OF the
	// plot, so resizing the plot in the workspace has to bring its thumbnail along or the slack
	// reappears the moment the user switches views. Width is what the user chose; height follows.
	$effect(() => {
		for (const node of allNodes) {
			if (node.type !== 'plot' || !node.plotObj) continue;
			const cur = plotPreviewSizes[node.id];
			if (!cur) continue; // not yet sized — the default already uses the plot's ratio
			// A plot that lays out to its box has no ratio to hold it to: the user's shape IS
			// the answer, and re-deriving it here would undo every free resize on the next
			// change to the figure.
			if (laysOutToBox(node.plotObj)) continue;
			const want = previewBoxFor(node.plotObj, cur.w);
			// Converges in one pass: previewBoxFor is a pure function of (aspect, width), and
			// width is carried through unchanged unless the height floor forced it wider.
			if (cur.w !== want.w || cur.h !== want.h) plotPreviewSizes[node.id] = want;
		}
	});

	// Mirror stablePositions[group.id] → group.x/y so that resize / drag of a
	// group survives serialisation via outputCoreAsJson (which only walks
	// core.groups, not stablePositions). This keeps the canvas-runtime
	// position and the persisted position in sync.
	$effect(() => {
		for (const g of core.groups) {
			const p = stablePositions[g.id];
			if (!p) continue;
			if (g.x !== p.x) g.x = p.x;
			if (g.y !== p.y) g.y = p.y;
		}
	});

	// Adopt an externally-supplied layout (a session import replaces core.nodeLayout
	// with a fresh, non-empty object). Declared BEFORE the mirror effect so on mount
	// it wins over the mirror's first localStorage-seeded write. Skips its own mirror
	// writes (identity guard) and empty layouts (so a fresh canvas keeps localStorage).
	$effect(() => {
		const cl = core.nodeLayout;
		if (cl === _mirroredLayout) return; // our own write
		if (!cl || Object.keys(cl).length === 0) return; // nothing to adopt
		untrack(() => {
			const { positions: pos, collapsedIds: collapsed, sizes } = parseNodeLayout(cl);
			// Second guard, on CONTENT rather than identity: adopting a layout we already
			// match would write stablePositions for no reason, and that write is what the
			// mirror effect below listens to. The identity guard alone only holds while a
			// single editor owns core.nodeLayout. The legacy fullscreen `showWorkflow`
			// branch in +page.svelte used to mount a SECOND WorkflowEditor alongside the
			// canvas one (that branch is gone, but nothing stops a future caller from
			// mounting two), and each instance's `_mirroredLayout` is blind to the
			// other's write. The
			// two then chase each other forever: A adopts B's layout, A's mirror publishes
			// a brand-new object, B adopts that, and so on until Svelte gives up with
			// effect_update_depth_exceeded. With this check the exchange stops after one
			// round trip, because by then both editors hold identical positions.
			if (
				nodeLayoutMatches(
					{ positions: pos, collapsedIds: collapsed, sizes },
					{ positions: stablePositions, collapsedIds: collapsedNodeIds, sizes: plotPreviewSizes }
				)
			) {
				// Still claim it, so the identity guard short-circuits the next run.
				_mirroredLayout = cl;
				_importedLayout = cl;
				return;
			}
			stablePositions = pos;
			collapsedNodeIds = collapsed;
			// Restore resized plot preview boxes. Clear first so a node the
			// incoming session never resized falls back to its default rather
			// than inheriting the size from whatever was on the canvas before.
			for (const id of Object.keys(plotPreviewSizes)) delete plotPreviewSizes[id];
			Object.assign(plotPreviewSizes, sizes);
			_knownNodeIds = new Set(Object.keys(pos));
			// Retain the full imported layout (incl. nodes not yet on the canvas) so
			// a late-arriving node can still adopt its saved position.
			_importedLayout = cl;
		});
	});

	// The localStorage write is debounced: the persistence effect below re-runs on
	// every position mutation (many times per frame during a drag), and JSON-encoding
	// the whole layout plus a synchronous localStorage.setItem on each run is the
	// single hottest path when dragging on a large canvas. core.nodeLayout stays
	// updated immediately (session export and the adopt effect rely on it); only the
	// localStorage cache trails by the debounce, and it is flushed on unmount.
	const LAYOUT_SAVE_DEBOUNCE_MS = 400;
	let _layoutSaveTimer = null;
	let _pendingLayoutSnapshot = null;
	function flushLayoutSave() {
		clearTimeout(_layoutSaveTimer);
		_layoutSaveTimer = null;
		if (_pendingLayoutSnapshot == null) return;
		try {
			if (typeof localStorage !== 'undefined') {
				store.setItem(NODE_POSITIONS_STORAGE_KEY, JSON.stringify(_pendingLayoutSnapshot));
			}
		} catch {
			/* private mode / quota — ignore */
		}
		_pendingLayoutSnapshot = null;
	}
	$effect(() => flushLayoutSave); // flush any pending save on unmount

	// Mirror stablePositions + collapsed state to localStorage AND core.nodeLayout
	// (the latter is serialised with the session). Reads every entry to register the
	// $derived dep, so dragging a node (mutating one entry) or collapsing triggers a
	// save.
	$effect(() => {
		// Read every entry so this effect re-runs on any position OR size change
		// (dragging mutates one position entry; resizing mutates one size entry).
		const positions = {};
		for (const [id, pos] of Object.entries(stablePositions)) {
			positions[id] = { x: pos.x, y: pos.y };
		}
		const sizes = {};
		for (const [id, s] of Object.entries(plotPreviewSizes)) {
			sizes[id] = { w: s.w, h: s.h };
		}
		// Layout snapshot = positions + collapsed flags + resized preview boxes.
		// The same object is cached in localStorage, so a resize survives both a
		// session save/load and a plain page reload.
		const layout = buildNodeLayout({ positions, collapsedIds: collapsedNodeIds, sizes });
		core.nodeLayout = layout;
		// Capture the PROXY identity Svelte wrapped `layout` in (not the raw object),
		// read untracked so this effect doesn't depend on core.nodeLayout. The adopt
		// effect compares against this to ignore our own writes (avoids a feedback loop).
		_mirroredLayout = untrack(() => core.nodeLayout);
		_pendingLayoutSnapshot = layout;
		clearTimeout(_layoutSaveTimer);
		_layoutSaveTimer = setTimeout(flushLayoutSave, LAYOUT_SAVE_DEBOUNCE_MS);
	});

	// Canvas dimensions
	const canvasWidth = $derived((defaultPositions.maxLayer + 1) * COL_WIDTH + 2 * PADDING + 200);
	const canvasHeight = $derived.by(() => {
		const heights = Object.values(defaultPositions.layerOffsets);
		return Math.max(...heights, 5 * ROW_HEIGHT) + 2 * PADDING;
	});

	// Step 2: attach positions (re-derives when topology OR any position changes)
	// The default layout is read ONCE and handed over as a value: read inside the per-edge
	// loop it was re-validated twice per edge (edgeLayout.js; guarded by
	// derivedLoopReads.guard.test.js).
	const allEdges = $derived.by(() =>
		positionEdges(layoutEdges, {
			nodeById: new Map(allNodes.map((n) => [n.id, n])),
			stablePositions,
			defaultPositions: defaultPositions.positions,
			nodeWidth: getNodeWidth,
			portAnchorY: getPortAnchorY
		})
	);

	// --- Pan / zoom ---
	// The viewport lives in appState.workflowViewport: it persists across view
	// switches (module state), rides the session save/load, and resets on a fresh
	// page load (see +page.svelte). Local panX/panY/zoom mirror it for cheap
	// per-gesture updates; the effects below keep the two in sync both ways.
	let panX = $state(appState.workflowViewport?.x ?? 0);
	let panY = $state(appState.workflowViewport?.y ?? 0);
	let zoom = $state(appState.workflowViewport?.z ?? 1);

	// Write-through: reflect the user's pan/zoom into appState so it persists and is
	// saved with the session. Guarded so it only writes on an actual change.
	// Not while a loaded session's viewport is waiting to be adopted (the effect below):
	// this one runs first, and used to write the old pan and zoom over the session's saved
	// viewport before it was read, so a session never reopened where it was saved.
	let _adoptedEpoch = untrack(() => appState.viewportEpoch);
	$effect(() => {
		const vp = appState.workflowViewport;
		// Read before the guard, so they stay dependencies: an effect that returned early
		// without reading them never re-ran when the fit on load (fitLoadedSession) moved the
		// view, and the session kept the old viewport.
		const [x, y, z] = [panX, panY, zoom];
		if (untrack(() => appState.viewportEpoch) !== _adoptedEpoch) return;
		if (!vp || vp.x !== x || vp.y !== y || vp.z !== z) {
			appState.workflowViewport = { x, y, z };
		}
	});

	// Adopt a freshly-loaded session's viewport even while this component stays
	// mounted (importJson bumps viewportEpoch after restoring appState). The
	// untracked read of workflowViewport avoids a loop with the write-through above.
	$effect(() => {
		const epoch = appState.viewportEpoch; // dependency: fires once per session load
		untrack(() => {
			const vp = appState.workflowViewport ?? { x: 0, y: 0, z: 1 };
			stopPanGlide();
			panX = vp.x ?? 0;
			panY = vp.y ?? 0;
			zoom = vp.z ?? 1;
			_adoptedEpoch = epoch;
		});
	});

	/** Reset pan + zoom so the user can always recover when the persisted viewport
	 *  has stranded the visible area away from any nodes. */
	function resetCanvasView() {
		panX = 0;
		panY = 0;
		zoom = 1;
	}

	/** The zoom-controls button: every node in view (zoomed out only as far as needed, never in
	 *  past 100%), not the origin, which may hold nothing (UX review 2026-12-18, D8). */
	function fitAllInView() {
		const fit = fitViewport(drawnNodeBoxes(), canvasViewSize());
		if (!fit) {
			resetCanvasView();
			return;
		}
		panX = fit.x;
		panY = fit.y;
		zoom = Math.max(fit.z, MIN_ZOOM);
	}

	/** A field with its menu open moved inside its node (ColumnSelector's `anchormoved`: rows
	 *  were added above it). Pan by the same amount, so it stays where the user is looking
	 *  and its menu stays beside it (UX review 2026-12-18, D7). */
	function keepAnchorInPlace(e) {
		const { dx = 0, dy = 0 } = e.detail ?? {};
		panX -= dx;
		panY -= dy;
	}

	/** Focus (Tab to a button inside a node off screen, a click that Playwright or the browser
	 *  scrolls into view) can scroll the overflow:hidden viewport. Everything on the canvas
	 *  moves by pan, and placement reads the pan, so a scroll is turned into the same pan: the
	 *  content stays where the scroll put it, and nodes added next land where they are seen. */
	function scrollToPan(e) {
		const vp = e.currentTarget;
		if (!vp.scrollTop && !vp.scrollLeft) return;
		panX -= vp.scrollLeft;
		panY -= vp.scrollTop;
		vp.scrollTop = 0;
		vp.scrollLeft = 0;
	}

	/** Pan (without changing zoom) so the given node is centred in the viewport.
	 *  Used by the Data panel's find/select button via appState.focusNodeRequest. */
	function panToNode(nodeId) {
		const node = allNodes.find((n) => n.id === nodeId);
		const pos = stablePositions[nodeId] ?? defaultPositions.positions?.[nodeId];
		const rect = canvasViewportEl?.getBoundingClientRect();
		if (!node || !pos || !rect) return;
		const w = getNodeWidth(node);
		const h = getNodeRenderHeight(node);
		panX = rect.width / 2 - (pos.x + w / 2) * zoom;
		panY = rect.height / 2 - (pos.y + h / 2) * zoom;
	}

	// Quick-Plot: spawn the node's canonical plot (undoable), or focus the existing
	// one if this node already has a quick plot on the canvas. Its result Tables (View
	// stats / View permutations) share the sourceNodeId link but are not its quick plot.
	function handleQuickPlot(node) {
		const existing = findQuickPlot(core.plots, node.id);
		if (existing) {
			appState.canvasSelectedNodeId = `plot_${existing.id}`;
			tick().then(() => panToNode(`plot_${existing.id}`));
			return;
		}
		const spec = canonicalNodeViz(node);
		if (!spec) {
			addNotification('Wire an input into this node first to quick-plot it.');
			return;
		}
		// The x/y here are the plot's WORKSHEET spot, tiled like a palette plot. On the canvas
		// it lands to the right of its source like every new node that follows one (the
		// new-node effect, which pans if it has to); the dashed reference edge leads back.
		const plotData = plotDataFromSpec(spec, { ...nextPlotSpawnPosition(), sourceNodeId: node.id });
		const p = mutationService.addPlot(plotData);
		if (p) {
			const nodeId = `plot_${p.id}`;
			appState.canvasSelectedNodeId = nodeId;
			multiSelectedNodeIds = new Set([nodeId]);
		}
	}

	// Find/select from the Data Sources panel: when a focus request comes in,
	// select the node and pan to it (after layout settles).
	$effect(() => {
		const req = appState.focusNodeRequest;
		if (!req?.id) return;
		untrack(() => {
			appState.canvasSelectedNodeId = req.id;
			multiSelectedNodeIds = new Set([req.id]);
			tick().then(() => panToNode(req.id));
		});
	});

	// Spawn-node request from OUTSIDE the canvas (e.g. the worksheet's "Simulate
	// data" empty-state switches to this view and asks for a SimulatedData node).
	// Consume-and-clear: null it out immediately so re-mounting the canvas — or
	// switching views back and forth — never re-spawns a duplicate. tick() lets
	// the viewport bind before we compute the spawn position.
	$effect(() => {
		const req = appState.spawnNodeRequest;
		if (!req?.tpType) return;
		untrack(() => {
			appState.spawnNodeRequest = null;
			tick().then(() => spawnTableProcessFromPalette(req.tpType));
		});
	});

	// Tidy-layout request (e.g. after the demo seed on cmd-shift-s): re-run the
	// layered layout once the freshly-spawned nodes have settled. The demo adds
	// nodes asynchronously (plots finish rendering after their workers), so poll
	// until the node count stops changing, then tidy after a paint so the wrappers
	// have measurable heights.
	let _tidyWindowReq = -1;
	let _tidyWindowUntil = 0;
	let _tidyDebounceTimer = null;
	$effect(() => {
		const req = appState.tidyLayoutRequest;
		const count = allNodes.length; // track so the effect re-runs as nodes appear
		if (!req || count === 0) return;
		untrack(() => {
			// The demo adds nodes asynchronously (plots finish after their workers). A
			// new request opens a window; every node-set change within it re-arms a
			// debounced tidy, so the final tidy fires once the nodes stop changing —
			// reading the live set + measuring rendered heights for a clean layout.
			// (setTimeout, not requestAnimationFrame, which is paused for hidden tabs.)
			const now = performance.now();
			if (req !== _tidyWindowReq) {
				_tidyWindowReq = req;
				_tidyWindowUntil = now + 4000;
			}
			if (now > _tidyWindowUntil) return;
			clearTimeout(_tidyDebounceTimer);
			_tidyDebounceTimer = setTimeout(() => tidyLayout(), 350);
		});
	});

	// --- New-node placement (the rule is in canvasPlacement.js) ---
	/** The canvas element's size in screen px, or null before it is laid out. */
	function canvasViewSize() {
		const rect = canvasViewportEl?.getBoundingClientRect();
		return rect && rect.width > 0 && rect.height > 0 ? { w: rect.width, h: rect.height } : null;
	}

	// Pan to (x, y) over a few frames. At once when motion is reduced or the page is hidden
	// (no frames are drawn there, so the pan would never finish).
	let _panFrame = 0;
	function stopPanGlide() {
		cancelAnimationFrame(_panFrame);
		_panFrame = 0;
	}
	function glidePanTo(x, y) {
		stopPanGlide();
		if (x === panX && y === panY) return;
		const still =
			document.hidden || window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
		if (still) {
			panX = x;
			panY = y;
			return;
		}
		const x0 = panX;
		const y0 = panY;
		const t0 = performance.now();
		const step = (t) => {
			const k = Math.min(1, (t - t0) / 220);
			const eased = 1 - (1 - k) ** 3;
			// Whole pixels on the way (crisp text), the exact target at the end.
			panX = k < 1 ? Math.round(x0 + (x - x0) * eased) : x;
			panY = k < 1 ? Math.round(y0 + (y - y0) * eased) : y;
			_panFrame = k < 1 ? requestAnimationFrame(step) : 0;
		};
		_panFrame = requestAnimationFrame(step);
	}

	/** Pan, by the smallest move, so a box placed off screen shows (canvas coordinates). */
	function revealBox(box) {
		const to = revealPan(box, { x: panX, y: panY, z: zoom }, canvasViewSize());
		glidePanTo(to.x, to.y);
	}

	/** The box around several boxes. */
	function boundsOf(boxes) {
		const x = Math.min(...boxes.map((b) => b.x));
		const y = Math.min(...boxes.map((b) => b.y));
		return {
			x,
			y,
			w: Math.max(...boxes.map((b) => b.x + b.w)) - x,
			h: Math.max(...boxes.map((b) => b.y + b.h)) - y
		};
	}

	/**
	 * Place just-added nodes (canvasPlacement.js): each to the right of the node it follows,
	 * by its drawn size, never on another node. A node follows the one it is wired to (or was
	 * quick-plotted from); one with no wire yet follows the node selected before the add; with
	 * neither, it takes the middle of the view. Sources (data, notes) take the middle of the view.
	 */
	function placeFresh(ids) {
		const mine = new Set(ids);
		const edges = layoutEdges;
		const byId = new Map(allNodes.map((n) => [n.id, n]));
		const targets = ids.map((id) => byId.get(id)).filter(Boolean);
		if (targets.length === 0) return;
		// Upstream first, so a node made with its source in the same step lands beside it.
		const layers = computeNodeLayers(
			targets,
			edges.filter((e) => mine.has(e.fromId) && mine.has(e.toId))
		);
		targets.sort((a, b) => (layers.get(a.id) ?? 0) - (layers.get(b.id) ?? 0));
		const others = drawnNodeBoxes().filter((b) => !mine.has(b.id));
		const there = new Map(others.map((b) => [b.id, b]));
		const selected = _anchorId != null ? (there.get(_anchorId) ?? null) : null;
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local lookup built and read inside this call only
		const order = new Map();
		// Wires into each new node, by node id (one pass, not a scan of every wire per node).
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local lookup built and read inside this call only
		const into = new Map();
		for (const e of edges) {
			if (!mine.has(e.toId) || e.fromId === e.toId) continue;
			if (!into.has(e.toId)) into.set(e.toId, []);
			into.get(e.toId).push(e);
		}
		const els = drawnWrappers();
		const items = targets.map((node, i) => {
			const kind = ['group', 'data', 'note'].includes(node.type) ? 'source' : 'flow';
			let anchor = null;
			if (kind === 'flow') {
				// The node it was made from (a quick plot's source) before any other wire.
				const ups = (into.get(node.id) ?? []).filter(
					(e) => order.has(e.fromId) || there.has(e.fromId)
				);
				const up = ups.find((e) => e.type === 'reference') ?? ups[0];
				anchor = !up
					? selected
					: order.has(up.fromId)
						? order.get(up.fromId)
						: there.get(up.fromId);
			}
			order.set(node.id, i);
			return { ...nodeSize(node, els), kind, sink: isSinkId(node.id), anchor };
		});
		const spots = placeNewNodes(items, {
			viewport: { x: panX, y: panY, z: zoom },
			viewSize: canvasViewSize(),
			others
		});
		const hidden = [];
		targets.forEach((node, i) => {
			stablePositions[node.id] = { x: spots[i].x, y: spots[i].y };
			if (spots[i].reveal) hidden.push({ ...spots[i], w: items[i].w, h: items[i].h });
		});
		if (hidden.length > 0) revealBox(boundsOf(hidden));
		// The next add follows the node this one selected.
		const sel = appState.canvasSelectedNodeId;
		if (sel != null && mine.has(sel)) _anchorId = sel;
	}

	/**
	 * Move a set of nodes that were just created together (a paste) as one block, keeping
	 * their layout: the block is placed by the same rule as a single node (the middle of the
	 * view, or beside what is already there).
	 */
	function placeBlock(ids) {
		const set = new Set(ids);
		const boxes = drawnNodeBoxes();
		const block = boxes.filter((b) => set.has(b.id));
		if (block.length === 0) return;
		const bounds = boundsOf(block);
		const spot = placeNode(bounds, {
			viewport: { x: panX, y: panY, z: zoom },
			viewSize: canvasViewSize(),
			others: boxes.filter((b) => !set.has(b.id))
		});
		for (const b of block) {
			stablePositions[b.id] = { x: b.x + spot.x - bounds.x, y: b.y + spot.y - bounds.y };
		}
		if (spot.reveal) revealBox({ ...bounds, x: spot.x, y: spot.y });
	}

	/**
	 * Palette entry point for column processes. Spawns the process as an
	 * orphan (no parent column) so it appears disconnected; the user then
	 * wires it to a data column's output to attach it. It is placed like every new node
	 * (placeFresh, from the new-node effect).
	 */
	function spawnColumnProcessFromPalette(processType) {
		// Recorded, so the spawn is one undo step like every other palette add.
		const proc = mutationService.record(() => createOrphanProcess(processType, {}));
		if (!proc) return { ok: false, reason: 'create-failed' };
		const newId = `process_${proc.id}`;
		appState.canvasSelectedNodeId = newId;
		multiSelectedNodeIds = new Set([newId]);
		bringNodeToFront(newId);
		// New nodes are expanded by default (collapsedNodeIds tracks the exceptions),
		// so no action needed to open it inline.
		return { ok: true, orphanProcessId: proc.id };
	}

	// Workflow-canvas adds skip the modal: spawn the node with defaults (placed by the
	// new-node effect) and (for editable nodes) open it inline, so the user
	// configures in place. Returns { ok }.
	function spawnTableProcessFromPalette(tpType) {
		const entry = appConsts.tableProcessMap.get(tpType);
		if (!entry) return { ok: false, reason: 'unknown-type' };
		// Wired to the session's data when its inputs leave no choice (autoWire.js), in the same
		// undo step as the add; otherwise unwired, as before.
		const { tp } = addAnalysis(tpType, { selectedNodeId: appState.canvasSelectedNodeId });
		if (!tp) return { ok: false };
		const nodeId = `tableprocess_${tp.id}`;
		appState.canvasSelectedNodeId = nodeId;
		multiSelectedNodeIds = new Set([nodeId]);
		bringNodeToFront(nodeId);
		// Expanded by default (collapsedNodeIds tracks exceptions).
		return { ok: true };
	}

	function spawnPlotFromPalette(plotType) {
		const displayName = appConsts.plotMap.get(plotType)?.displayName ?? plotType;
		// Give the plot a tiled WORKSHEET position (its canvas position comes from the
		// new-node effect) so plots added here don't stack in workspace view.
		const pos = nextPlotSpawnPosition();
		const { plot } = addPlotNode(
			{ name: displayName, type: plotType, x: pos.x, y: pos.y },
			{ selectedNodeId: appState.canvasSelectedNodeId }
		);
		if (!plot) return { ok: false };
		const nodeId = `plot_${plot.id}`;
		appState.canvasSelectedNodeId = nodeId;
		multiSelectedNodeIds = new Set([nodeId]);
		bringNodeToFront(nodeId);
		return { ok: true };
	}

	// One-shot guard: after the canvas mounts and the first non-empty node set is
	// laid out, sanity-check that AT LEAST ONE node falls inside the viewport. If
	// not (e.g. the persisted pan/zoom from a previous session leaves the user on
	// blank canvas), snap the viewport back to the origin. Without this, the user
	// has no UI affordance to recover.
	let _viewportSanityChecked = false;
	$effect(() => {
		if (_viewportSanityChecked) return;
		if (!canvasViewportEl) return;
		const nodes = allNodes;
		if (!nodes || nodes.length === 0) return;
		const rect = canvasViewportEl.getBoundingClientRect();
		if (!(rect.width > 0 && rect.height > 0)) return;
		const positions = stablePositions;
		const defaults = defaultPositions.positions;
		const margin = NODE_WIDTH; // half-node grace either side
		const anyVisible = nodes.some((n) => {
			const p = positions[n.id] ?? defaults[n.id];
			if (!p) return false;
			const sx = panX + p.x * zoom;
			const sy = panY + p.y * zoom;
			return sx > -margin && sx < rect.width + margin && sy > -margin && sy < rect.height + margin;
		});
		if (!anyVisible) resetCanvasView();
		_viewportSanityChecked = true;
	});
	let isPanning = $state(false);

	// --- Pointer input (mouse + touch + pen via the Pointer Events API) --------
	// The whole canvas interaction layer runs on pointer events so a finger drives
	// pan / node-move / wiring the same way a mouse does. `PointerEvent` extends
	// `MouseEvent`, so clientX/clientY/button/altKey/stopPropagation all behave
	// identically — the handler bodies are unchanged from their mouse originals.
	/** The .workflow-editor root — the element that owns move/up and takes pointer capture. */
	let editorEl = $state(null);
	/** The pointer currently driving a pan/drag/resize; others are ignored (until Tier 2 pinch). */
	let activePointerId = $state(null);
	/**
	 * Capture the pointer to the editor root so a drag keeps tracking even when the finger leaves
	 * the element (over a node panel, off-canvas) — without it a drag stops emitting move/up the
	 * moment it leaves the start element (the classic "lost drag").
	 *
	 * Capture is taken LAZILY, on the first move past a few pixels, NOT on pointerdown. Capturing at
	 * press time retargets the pointerup to the editor, so a button inside the canvas never receives
	 * its own pointerup and the browser never synthesises a click on it — that silently broke the
	 * "+" node palette and every other in-canvas button. Deferring until the gesture is genuinely a
	 * drag keeps click semantics intact and still makes drags robust.
	 */
	const lazyCapture = createLazyPointerCapture(() => editorEl);
	function capturePointer(e) {
		activePointerId = e.pointerId;
		lazyCapture.arm(e);
	}
	const takeCaptureIfMoved = (e) => lazyCapture.maybeTake(e);
	function releasePointer() {
		lazyCapture.release();
		activePointerId = null;
	}

	// --- Two-finger pinch-zoom + pan (Tier 2) ----------------------------------
	// Canvas-background pointers are tracked here (node/port pointerdowns stop
	// propagation, so they never enter this map — a pinch is a background gesture).
	// When a SECOND background finger lands, we switch from single-finger pan to
	// pinch mode: the finger-distance drives zoom (anchored at the centroid) and
	// the centroid's movement drives pan.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- per-gesture pointer bookkeeping for pinch/pan; read only from pointer handlers, never from markup or a $derived
	const activePointers = new Map(); // pointerId -> { x, y } in client coords
	let pinchPrev = null; // { cx, cy, dist } from the previous move, or null
	const pinchActive = () => activePointers.size >= 2;

	function pinchMetrics() {
		const pts = [...activePointers.values()];
		if (pts.length < 2) return null;
		const [a, b] = pts;
		return {
			cx: (a.x + b.x) / 2,
			cy: (a.y + b.y) / 2,
			dist: Math.hypot(b.x - a.x, b.y - a.y) || 1
		};
	}

	function updatePinch() {
		const cur = pinchMetrics();
		if (!cur) return;
		if (pinchPrev) {
			zoomAtClientPoint((zoom * cur.dist) / pinchPrev.dist, cur.cx, cur.cy);
			// Two-finger pan: translate by how far the centroid moved this frame.
			panX += cur.cx - pinchPrev.cx;
			panY += cur.cy - pinchPrev.cy;
		}
		pinchPrev = cur;
	}

	/** Bound to the .canvas-viewport element for precise coordinate conversion. */
	let canvasViewportEl = $state(null);
	let panStartX = $state(0);
	let panStartY = $state(0);

	// --- Alt-drag marquee selection ---
	// null when idle; otherwise the live rubber-band in CANVAS coords:
	//   { startX, startY, curX, curY, additive, base }
	// Plain background drag still pans (handleCanvasMouseDown); holding Alt starts
	// a marquee instead, and Alt+Shift adds to the existing selection rather than
	// replacing it. `base` snapshots the selection at drag-start so the live
	// intersect result is (base ∪ nodes-in-box) rather than compounding. Selection
	// updates live on every move; stopAll() just finalises the focused node.
	let marquee = $state(null);
	// The marquee's mouseup also produces a background `click`; without this guard
	// handleBackgroundClick would immediately wipe the selection we just made.
	let suppressBackgroundClick = false;
	// Rendered rect (canvas coords), normalised so width/height are non-negative.
	const marqueeRect = $derived.by(() => {
		if (!marquee) return null;
		return {
			x: Math.min(marquee.startX, marquee.curX),
			y: Math.min(marquee.startY, marquee.curY),
			w: Math.abs(marquee.curX - marquee.startX),
			h: Math.abs(marquee.curY - marquee.startY)
		};
	});

	// --- Node drag state ---
	// { nodeId, startMouseCanvas: {x,y}, startPos: {x,y}, moved: boolean }
	// Lifecycle: set on pointerdown on a node; `moved` flips true once the pointer
	// travels past the click threshold (so a drop with moved===false is treated as
	// a plain click/selection in handleNodeWrapperMouseUp). While dragging it feeds
	// the drop-target detection below (edge splice / port insert / group absorb);
	// stopAll() consumes the pending drop and clears this back to null.
	let dragInfo = $state(null);

	// --- Column drag-to-replace drop target ---
	// Edge-key of the wire the user is currently dragging a node toward.
	// When non-null on drop AND the dragged node has exactly one input and one
	// output, stopAll() splices the node onto that edge (flowtest-style).
	let dropTargetEdgeKey = $state(null);

	// Port the user is currently dragging a node toward, formatted as
	// `${nodeId}|${portName}`. Takes priority over dropTargetEdgeKey because it
	// expresses a more specific intent: insert the dragged node into EVERY edge at
	// that port. An OUTPUT port inserts the node after the source (between it and
	// all its consumers); an INPUT port inserts the node before the target (between
	// all its sources and it). Cleared in stopAll.
	let dropTargetPortKey = $state(null);
	// 'out' | 'in' — which side the detected port is on (drives the splice).
	let dropTargetPortDir = $state(null);

	// Set during drag whenever the dragged node's bbox overlaps a group's bbox.
	// Drives the .drop-target highlight on GroupNode so the user can see the
	// drop will be captured. Cleared in stopAll.
	let dragHoverGroupId = $state(null);

	// --- Plot resize state ---
	// { nodeId, plotObj, startMouse:{x,y}, startW, startH, startPlotW, startPlotH }
	let resizeInfo = $state(null);
	// { fromNodeId, fromPort } (or { toNodeId, toPort, reverse: true }). A wire started from
	// the keyboard (keyboardWiring.js) carries `keyboard: true`: Tab then steers focus among
	// the inputs that can take it, and the live region narrates.
	let pendingConnection = $state(null);
	// Live-region text for keyboard wiring (role="status" below the canvas).
	let wiringAnnouncement = $state('');
	// The input port the keyboard is on while a keyboard wire is in progress: the
	// provisional wire runs to it. { nodeId, port } or null.
	let kbFocusPort = $state(null);

	// Right-click column picker for an input port: { nodeId, port, x, y } while
	// open. `portPickerOpen` is bound to the ColumnSelector popover so an
	// outside-click close clears the picker.
	let portPicker = $state(null);
	let portPickerOpen = $state(false);
	// Bound to the picker's ColumnSelector: a colId array (multi ports) or a
	// single colId (single ports). Seeded from the port's current wiring on open.
	let portPickerValue = $state(-1);
	// The node the open port picker feeds: its own results are left out of the list.
	const portPickerOwner = $derived.by(() => {
		const n = portPicker && allNodes.find((x) => x.id === portPicker.nodeId);
		return n ? nodeLogicOwner(n) : null;
	});
	// The port a keyboard-opened picker returns focus to when it closes.
	let pickerReturnFocus = null;
	$effect(() => {
		// When the popover closes (outside click or selection), drop the picker.
		if (!portPickerOpen && portPicker) {
			portPicker = null;
			const el = pickerReturnFocus;
			pickerReturnFocus = null;
			if (el?.isConnected) el.focus({ preventScroll: true });
		}
	});
	let mouseCanvas = $state({ x: 0, y: 0 });

	// Extract-a-source-from-group gesture state. Mirrors flowtest's
	// `uiState.extractGesture`: pointerdown on a row's grip → window-level
	// pointermove tracks whether the pointer has left the group's bbox →
	// pointerup decides between cancel (still inside) and extract (outside).
	// Extract removes the column from its group, which makes ProcessNode re-
	// derive a standalone `data_${colId}` node. Its position is pinned first,
	// so the new node lands where the user dropped it.
	let extractGesture = $state(null);

	// --- Collapsed (compact) nodes. We track the COLLAPSED set so the default is
	// EXPANDED (a node not listed is shown in full). Persisted per-session via
	// core.nodeLayout, so collapsing survives save/load. ---
	let collapsedNodeIds = $state(new Set());

	// --- Focus / connected-node highlight ---
	// The focused ("primary" selected) node id is appState.canvasSelectedNodeId,
	// used directly rather than kept in a mirrored local copy: the side panels
	// (DataDisplay, NodeSourceItem, Navbar, CanvasNodeControls) also write it to
	// drive selection from outside the canvas, and a local mirror would clobber
	// those writes. The panel is NOT auto-opened on selection — single-click only
	// selects. The panel opens explicitly via double-click (handleNodeDblClick)
	// or the header arrow, and its open/closed state otherwise persists: an open
	// panel just re-renders for the newly selected node; a closed one stays closed.

	// Multi-select set. Holds every node id currently part of the marquee-style
	// selection (built up via alt/meta/shift-click on additional nodes). The
	// focused id is always inside the set when at least one node is selected;
	// it is the "primary" one whose editor shows in the panel for size === 1.
	// For size > 1 the panel shows a count message instead.
	let multiSelectedNodeIds = $state(new Set());

	// Mirror the multi-selection to appState so the ControlPanel can render a
	// count/editor for it. One-way (canvas → appState) — unlike the focused id,
	// external writes to these fields are not adopted back into the local Set.
	$effect(() => {
		appState.canvasMultiSelectedCount = multiSelectedNodeIds.size;
		appState.canvasMultiSelectedNodeIds = Array.from(multiSelectedNodeIds);
	});

	// Path-focus dim mode (flowtest-style). When true AND a node is selected,
	// non-connected nodes dim out. Toggled via the viewport toolbar button.
	// Persisted to localStorage so the user's preference sticks across reloads.
	const PATH_FOCUS_KEY = 'ancir.canvas.pathFocus';
	let pathFocusEnabled = $state(
		(() => {
			try {
				return store.getItem(PATH_FOCUS_KEY) === 'true';
			} catch {
				return false;
			}
		})()
	);
	$effect(() => {
		try {
			store.setItem(PATH_FOCUS_KEY, String(pathFocusEnabled));
		} catch {
			/* private mode / quota — ignore */
		}
	});

	// --- Click-selection (drives Delete/Backspace) ---
	// Either a node id OR an edge key (see edgeKeyFor below). At most one is set.
	let selectedEdgeKey = $state(null);

	// Canvas code maintains the node-XOR-edge invariant at each write site, but
	// external writers of appState.canvasSelectedNodeId (side panels) can't reach
	// selectedEdgeKey — enforce it here for those writes.
	$effect(() => {
		if (appState.canvasSelectedNodeId != null) selectedEdgeKey = null;
	});

	function edgeKeyFor(edge) {
		return `${edge.fromId}|${edge.fromPort}|${edge.toId}|${edge.toPort}|${edge.type}`;
	}

	// Highlight the two port dots of the hovered/selected edge so it's clear
	// what the wire connects. Done imperatively against the dots' data-*
	// attributes (they live across four node components — TableProcessNode,
	// WorkflowNode, GroupNode, CompactNode — so a prop would have to thread
	// through all of them); the effect's cleanup removes the class on change.
	let hoveredEdgeKey = $state(null);
	// Only highlight while the edge still exists: deleting a hovered edge removes
	// its DOM node without firing mouseleave, so hoveredEdgeKey (and a stale
	// selectedEdgeKey) would otherwise keep the ports lit after the wire is gone.
	const activePortHighlightKey = $derived.by(() => {
		const key = hoveredEdgeKey ?? selectedEdgeKey;
		if (!key) return null;
		return edgeTopology.some((edge) => edgeKeyFor(edge) === key) ? key : null;
	});
	$effect(() => {
		const key = activePortHighlightKey;
		if (!key) return;
		const [fromId, fromPort, toId, toPort] = key.split('|');
		const dots = (nodeId, portName, dir) =>
			document.querySelectorAll(
				`[data-node-id="${CSS.escape(nodeId)}"][data-port-name="${CSS.escape(portName)}"][data-port-dir="${dir}"]`
			);
		const els = [...dots(fromId, fromPort, 'out'), ...dots(toId, toPort, 'in')];
		for (const el of els) el.classList.add('port-edge-highlight');
		return () => {
			for (const el of els) el.classList.remove('port-edge-highlight');
		};
	});

	function selectEdge(edge) {
		selectedEdgeKey = edgeKeyFor(edge);
		appState.canvasSelectedNodeId = null;
		// Expansion is a separate, explicit gesture (double-click) — leave it
		// alone when the user selects an edge so already-expanded nodes stay open.
	}

	// Node currently under the cursor — drives path-focus highlighting on hover
	// (flowtest behaviour), in addition to the selected node.
	let hoveredNodeId = $state(null);

	// Separate hover state for the action-button overlay, with a short grace
	// period on leave so the floating toolbar (which sits just outside the node)
	// stays visible AND clickable while the cursor travels to it. Kept apart from
	// hoveredNodeId so edge-highlighting still clears immediately.
	let actionsHoverId = $state(null);
	let actionsHoverTimer = null;
	function showNodeActions(id) {
		clearTimeout(actionsHoverTimer);
		actionsHoverId = id;
	}
	function hideNodeActionsSoon() {
		clearTimeout(actionsHoverTimer);
		actionsHoverTimer = setTimeout(() => {
			actionsHoverId = null;
		}, 500);
	}
	// Don't let a pending hide-timer fire (and touch state) after unmount.
	$effect(() => () => clearTimeout(actionsHoverTimer));
	// Keyboard focus inside a node reveals its cluster too, so a keyboard user can
	// reach quick-plot / collapse / delete (they are display:none, so untabbable,
	// while hidden). Keyboard focus only: a click focuses the card as well, and the
	// canvas keeps that focus when the user clicks away, which would leave the icons
	// stuck on (hover and selection already reveal them for the mouse).
	let actionsFocusId = $state(null);
	function onNodeFocusIn(e, id) {
		let keyboard = true;
		try {
			keyboard = e.target.matches(':focus-visible');
		} catch {
			// engines without :focus-visible: treat focus as keyboard focus
		}
		if (keyboard) actionsFocusId = id;
	}
	function onNodeFocusOut(e, id) {
		if (e.currentTarget.contains(e.relatedTarget)) return;
		if (actionsFocusId === id) actionsFocusId = null;
	}

	// An expanded node's cluster overlays the header's right end (.node-actions-host:
	// right 6px). While it shows, the header reserves that strip plus a fixed gap, so
	// the title ellipsizes before the icons instead of running under them.
	const ACTIONS_HOST_RIGHT = 6;
	const ACTIONS_TITLE_GAP = 6;
	function actionsReservePx(count) {
		return count > 0 ? nodeActionsWidth(count) + ACTIONS_HOST_RIGHT + ACTIONS_TITLE_GAP : 0;
	}

	// --- Multi-node align / distribute + auto-tidy ---
	function getNodeRenderHeight(node) {
		const base = getNodePortAreaHeight(node);
		if (node.type === 'plot') {
			const ps = plotPreviewSizes[node.id];
			return base + (ps ? ps.h : getDefaultPreviewH(node.plotObj));
		}
		// Note nodes are a header + a resizable body of the stored height.
		if (node.type === 'note') return HEADER_H + (node.noteObj?.height ?? 120);
		return base;
	}
	function selectedNodeBoxes() {
		const out = [];
		for (const id of multiSelectedNodeIds) {
			const node = allNodes.find((n) => n.id === id);
			if (!node) continue;
			const pos = stablePositions[id] ?? defaultPositions.positions[id];
			if (!pos) continue;
			out.push({ id, x: pos.x, y: pos.y, w: getNodeWidth(node), h: getNodeRenderHeight(node) });
		}
		return out;
	}
	function applyNodePositions(map) {
		for (const [id, pos] of map) {
			if (stablePositions[id]) {
				stablePositions[id].x = pos.x;
				stablePositions[id].y = pos.y;
			} else {
				stablePositions[id] = { x: pos.x, y: pos.y };
			}
		}
	}
	function alignSelectedNodes(mode) {
		applyNodePositions(alignBoxes(selectedNodeBoxes(), mode));
		markSessionEdited();
	}
	function distributeSelectedNodes(axis) {
		applyNodePositions(distributeBoxes(selectedNodeBoxes(), axis));
		markSessionEdited();
	}
	// Measure a node's actual rendered height (canvas coordinates). offsetHeight is
	// the untransformed layout height, so it's unaffected by the canvas zoom and
	// already includes the expanded editor panel / plot preview / note body — which
	// the cheap port-area estimate used for initial placement does not. Falls back
	// to the estimate when the element isn't in the DOM (e.g. expanded composites).
	function measureNodeHeight(node) {
		if (typeof document !== 'undefined') {
			const el = document.querySelector(`[data-node-id="${CSS.escape(node.id)}"]`);
			if (el?.offsetHeight) return el.offsetHeight;
		}
		return getNodeRenderHeight(node);
	}

	// Re-run the topological layered layout for every node, restoring the clean
	// left-to-right DAG arrangement. Same column (layer) assignment as the initial
	// engine, but each column is re-stacked using measured node heights so expanded
	// nodes no longer overlap the node below them.
	function tidyLayout() {
		const layers = computeNodeLayers(allNodes, layoutEdges);
		const layerOffsets = {};
		const GAP = 24;
		for (const node of allNodes) {
			const layer = layers.get(node.id) ?? 0;
			if (layerOffsets[layer] == null) layerOffsets[layer] = 0;
			const x = layer * COL_WIDTH + PADDING;
			const y = layerOffsets[layer] + PADDING;
			if (stablePositions[node.id]) {
				stablePositions[node.id].x = x;
				stablePositions[node.id].y = y;
			} else {
				stablePositions[node.id] = { x, y };
			}
			layerOffsets[layer] += measureNodeHeight(node) + GAP;
		}
	}

	/**
	 * Push apart nodes that overlap after a session import (see settleOverlaps.js),
	 * using the nodes' rendered sizes. Unlike tidyLayout, nothing that does not overlap
	 * moves. 11 of the 86 shipped demos loaded with nodes on top of each other.
	 */
	function settleOverlaps() {
		const frames = [];
		for (const node of allNodes) {
			if (node.type !== 'group') continue;
			const p = stablePositions[node.id];
			const g = node.groupObj;
			if (p && g) frames.push({ x: p.x, y: p.y, w: g.width ?? 0, h: g.height ?? 0 });
		}
		for (const [id, y] of settleBoxes(renderedNodeBoxes(), frames)) stablePositions[id].y = y;
	}

	/** Every placed node (groups and composites aside) at its rendered size, canvas coords. */
	function renderedNodeBoxes() {
		const els = drawnWrappers();
		const boxes = [];
		for (const node of allNodes) {
			if (node.type === 'group' || node.type === 'composite') continue;
			const pos = stablePositions[node.id];
			if (!pos) continue;
			const el = els.get(node.id);
			boxes.push({
				id: node.id,
				x: pos.x,
				y: pos.y,
				w: el?.offsetWidth || getNodeWidth(node),
				h: el?.offsetHeight || getNodeRenderHeight(node)
			});
		}
		return boxes;
	}

	/** A node's drawn size (canvas px, unaffected by zoom), or its estimate before it renders. */
	// `els`: the drawn wrappers by node id (drawnWrappers), when sizing many nodes at once: a
	// document query per node made sizing every node O(nodes x DOM), minutes on sessions with
	// thousands of node cards (2026-12-04).
	function nodeSize(node, els = null) {
		const el = els
			? els.get(node.id)
			: document.querySelector(`.workflow-node-wrapper[data-node-id="${CSS.escape(node.id)}"]`);
		return {
			w: el?.offsetWidth || getNodeWidth(node),
			h:
				el?.offsetHeight ||
				(node.type === 'group' ? (node.groupObj?.height ?? 0) : getNodeRenderHeight(node))
		};
	}

	// Every placed node's drawn box, groups included, for placing a new node clear of them
	// (canvasPlacement.js reads it, with the canvas size, while this is mounted).
	function drawnNodeBoxes() {
		const els = drawnWrappers();
		const boxes = [];
		for (const node of allNodes) {
			const pos = stablePositions[node.id];
			if (!pos) continue;
			boxes.push({
				id: node.id,
				x: pos.x,
				y: pos.y,
				...nodeSize(node, els),
				sink: isSinkId(node.id)
			});
		}
		return boxes;
	}
	/** The drawn nodes' sizes as one string: equal strings mean no node changed size. */
	function drawnSizeSignature() {
		let sig = '';
		for (const el of document.querySelectorAll('.workflow-node-wrapper[data-node-id]'))
			sig += `${el.offsetWidth}x${el.offsetHeight};`;
		return sig;
	}
	/** Every drawn node wrapper by node id (the first, as querySelector found it), in one query. */
	function drawnWrappers() {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local lookup built and read inside one call
		const els = new Map();
		for (const el of document.querySelectorAll('.workflow-node-wrapper[data-node-id]')) {
			const id = el.getAttribute('data-node-id');
			if (!els.has(id)) els.set(id, el);
		}
		return els;
	}
	$effect(() =>
		registerCanvas({ boxes: drawnNodeBoxes, viewSize: canvasViewSize, reveal: revealBox })
	);

	/**
	 * A session that opens with the untouched viewport (every shipped example, and a session
	 * saved before its author moved the view) is fitted to the window when its nodes do not all
	 * show: the canvas is whatever the window and the open side panels leave, and an example
	 * laid out for a large window otherwise opened with half its nodes off screen. The fit never
	 * goes below a readable zoom (openingViewport): a session too big for that opens on its
	 * start. A viewport the author chose (any pan or zoom) is kept as saved.
	 */
	function fitLoadedSession() {
		if (panX !== 0 || panY !== 0 || zoom !== 1) return;
		const boxes = drawnNodeBoxes();
		const size = canvasViewSize();
		if (!size || boxes.length === 0) return;
		// A new user's "New here?" callout sits over the bottom left corner of the canvas: no
		// node may end up under it.
		const corner = helpHintMayShow()
			? { x: 0, y: size.h - HELP_CALLOUT_ROOM.h, w: HELP_CALLOUT_ROOM.w, h: HELP_CALLOUT_ROOM.h }
			: null;
		const underCallout = (vp) =>
			!!corner &&
			boxes.some((b) =>
				boxesTouch(
					{ x: b.x * vp.z + vp.x, y: b.y * vp.z + vp.y, w: b.w * vp.z, h: b.h * vp.z },
					corner
				)
			);
		const asSaved = { x: 0, y: 0, z: 1 };
		if (allInView(boxes, asSaved, size) && !underCallout(asSaved)) return;
		// Readable first (OPEN_MIN_ZOOM): everything in view when that is possible, otherwise the
		// start of the workflow, with the rest a pan or "Fit all" away (UX review 2026-12-18, U38).
		let fit = openingViewport(boxes, size);
		// Only when the plain fit leaves a node in that corner is the whole strip kept clear
		// (it costs zoom, and most sessions fit beside the callout). A session too big to show
		// whole runs off the bottom either way.
		if (fit && underCallout(fit) && allInView(boxes, fit, size)) {
			const clear = openingViewport(boxes, size, {
				pad: { ...FIT_PAD, bottom: FIT_PAD.bottom + HELP_CALLOUT_ROOM.h }
			});
			if (clear && allInView(boxes, clear, size)) fit = clear;
		}
		if (!fit) return;
		panX = fit.x;
		panY = fit.y;
		zoom = Math.max(fit.z, MIN_ZOOM);
	}

	// A node that grows (a plot draws its preview once wired, an analysis lists its results)
	// must not cover its neighbour: the nodes it newly covers move out of its way
	// (nudgeForGrowth). Not during a gesture (the user is resizing or dragging), nor while a
	// session load or a tidy is still arranging the canvas (their own passes follow).
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- size bookkeeping for the ResizeObserver below; never read in markup or a $derived
	const _drawnSizes = new Map();
	let _pointerHeld = false;
	function onNodesResized(entries) {
		const grew = [];
		for (const entry of entries) {
			const el = entry.target;
			const id = el.dataset?.nodeId;
			if (!id || !el.isConnected) continue;
			const now = { w: el.offsetWidth, h: el.offsetHeight };
			const before = _drawnSizes.get(id);
			_drawnSizes.set(id, now);
			if (before && (now.h > before.h || now.w > before.w)) grew.push({ id, before });
		}
		// A press anywhere is the user's own gesture (a node, plot, note or group resize, a
		// drag): what they size over a neighbour stays where they put it.
		if (grew.length === 0 || _pointerHeld || dragInfo || resizeInfo) return;
		if (appState.settleLayoutRequest !== appState.settleLayoutHandled) return;
		if (performance.now() < _tidyWindowUntil) return;
		for (const { id, before } of grew) {
			// Members of a composite move with it, and a composite frames them: neither is pushed.
			const boxes = drawnNodeBoxes().filter((b) => !b.id.startsWith('composite_'));
			for (const [moved, pos] of nudgeForGrowth(boxes, id, before)) {
				if (stablePositions[moved]) {
					stablePositions[moved].x = pos.x;
					stablePositions[moved].y = pos.y;
				}
			}
		}
	}
	$effect(() => {
		if (!canvasViewportEl || typeof ResizeObserver !== 'function') return;
		const observer = new ResizeObserver(onNodesResized);
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- the observed elements, kept so each is observed once; local to this effect
		const watched = new Set();
		const inner = canvasViewportEl.querySelector('.canvas-inner');
		if (!inner) return;
		const sync = () => {
			const drawn = new Set(inner.querySelectorAll(':scope > .workflow-node-wrapper'));
			for (const el of drawn) {
				if (watched.has(el)) continue;
				watched.add(el);
				observer.observe(el);
			}
			for (const el of watched) {
				if (drawn.has(el)) continue;
				watched.delete(el);
				observer.unobserve(el);
				_drawnSizes.delete(el.dataset?.nodeId);
			}
		};
		// The wrappers are direct children of the canvas, so a shallow watch sees every add.
		const added = new MutationObserver(sync);
		added.observe(inner, { childList: true });
		sync();
		const held = () => (_pointerHeld = true);
		const released = () => (_pointerHeld = false);
		window.addEventListener('pointerdown', held, true);
		window.addEventListener('pointerup', released, true);
		window.addEventListener('pointercancel', released, true);
		return () => {
			window.removeEventListener('pointerdown', held, true);
			window.removeEventListener('pointerup', released, true);
			window.removeEventListener('pointercancel', released, true);
			_pointerHeld = false;
			added.disconnect();
			observer.disconnect();
			_drawnSizes.clear();
		};
	});

	// Session import: once the imported nodes are all mounted and their sizes have stopped
	// changing (arrangeGate.js), move apart any that overlap and fit the view. The session is
	// out of sight until this has run (`arranging` below), so it is first seen arranged.
	// When the wait for the pending request began: a re-run of the effect (the node set changed
	// while waiting) carries on with the same bounded wait rather than starting another.
	let _arrangeWait = { req: 0, since: 0 };
	$effect(() => {
		const req = appState.settleLayoutRequest;
		const count = allNodes.length;
		// A load's nodes are still being mounted: arrange once they all are (this re-runs when
		// the reveal ends).
		if (!req || count === 0 || loadProgress.revealing) return;
		let timer = null;
		untrack(() => {
			if (req === appState.settleLayoutHandled) return;
			if (_arrangeWait.req !== req) _arrangeWait = { req, since: performance.now() };
			const sizesChangedAt = sizeWatch();
			const check = () => {
				timer = null;
				if (loadProgress.revealing) return;
				const now = performance.now();
				const ready = readyToArrange({
					now,
					since: _arrangeWait.since,
					lastChange: Math.max(sizesChangedAt(drawnSizeSignature(), now), lastLoadActivityAt()),
					pending: pendingComputeTasks()
				});
				if (!ready) {
					// A timer, not a frame: a hidden tab runs no frames and must still finish.
					timer = setTimeout(check, 16);
					return;
				}
				try {
					settleOverlaps();
					fitLoadedSession();
				} finally {
					// Whatever happens the session is shown, and the load can settle.
					appState.settleLayoutHandled = req;
				}
			};
			check();
		});
		// Re-runs start the check again; unmounting must not leave it to fire.
		return () => clearTimeout(timer);
	});

	// A loaded session is not shown until it is arranged: while a load is reading and mounting
	// its nodes, and until the pass above has run. Everything inside the canvas (nodes, wires,
	// group frames) is laid out and drawn but not painted, so sizes can be measured, and the
	// first frame that shows the session has every node, its final positions and the fitted
	// view. Shown as it mounted, it opened at 100% in the top left corner and jumped to the
	// fit a moment later.
	const arranging = $derived(
		loadProgress.revealing ||
			(allNodes.length > 0 &&
				!!appState.settleLayoutRequest &&
				appState.settleLayoutRequest !== appState.settleLayoutHandled)
	);

	// Path-focus: when enabled, highlight the active node (hovered, else selected)
	// plus its IMMEDIATE (1-hop) neighbours and lowlight everything else — matching
	// flowtest. Hovering a node previews its direct connections without selecting.
	const connectedNodeIds = $derived.by(() => {
		if (!pathFocusEnabled) return null;
		const active = hoveredNodeId ?? appState.canvasSelectedNodeId;
		if (!active) return null;
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- built fresh on every run of this $derived and never mutated afterwards; the derived recomputing is what drives the highlight
		const connected = new Set([active]);
		for (const edge of edgeTopology) {
			if (edge.fromId === active) connected.add(edge.toId);
			if (edge.toId === active) connected.add(edge.fromId);
		}
		return connected;
	});

	// Auto-prune collapsedNodeIds when a referenced node is genuinely deleted, so a
	// reused node id (e.g. a new tableprocess_0 after the old one was deleted)
	// defaults to expanded rather than inheriting a stale collapsed flag.
	//
	// Checked against `core` (the source of truth) rather than the derived
	// `allNodes` graph, which can be transiently stale right after an undo/redo
	// restore. The set built below is a superset of every compactable (data /
	// process / tableprocess) node id the projection can emit, so a live node is
	// never pruned — only truly-removed ones are.
	$effect(() => {
		if (collapsedNodeIds.size === 0) return;
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local lookup set built and consumed inside this $effect; never read reactively
		const liveIds = new Set();
		for (const col of core.data ?? []) {
			liveIds.add(`data_${col.id}`);
			for (const p of col.processes ?? []) liveIds.add(`process_${p.id}`);
		}
		for (const p of core.orphanProcesses ?? []) liveIds.add(`process_${p.id}`);
		for (const tp of core.tableProcesses ?? []) {
			liveIds.add(`tableprocess_${tp.id}`);
			for (const nested of tp.args?.tableProcesses ?? []) {
				liveIds.add(`tableprocess_nested_${nested.id}`);
			}
		}
		let changed = false;
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local set assigned wholesale to the $state holder collapsedNodeIds; the reassignment is what drives reactivity
		const next = new Set();
		for (const id of collapsedNodeIds) {
			if (liveIds.has(id)) next.add(id);
			else changed = true;
		}
		if (changed) collapsedNodeIds = next;
	});

	// Hook canvas selection into the undo/redo stack so that undoing a delete
	// restores the prior selection, and redoing re-applies the post-op state.
	// uiBefore is captured at the moment the op is recorded (selection updates
	// from the same gesture run synchronously after applyOp, so this is pre-
	// gesture state); uiAfter is captured via a microtask after the gesture
	// completes.
	//
	// NOTE: node collapse (`collapsedNodeIds`) is deliberately NOT part of this
	// snapshot. Collapse is an explicit per-node UI gesture and must stay put across
	// undo/redo. Deleted nodes are cleaned out of `collapsedNodeIds` by the
	// auto-prune effect above instead.
	$effect(() => {
		return history.registerUiHandlers(
			() => ({
				focusedNodeId: appState.canvasSelectedNodeId,
				multiSelectedNodeIds: Array.from(multiSelectedNodeIds),
				selectedEdgeKey
			}),
			(snap) => {
				appState.canvasSelectedNodeId = snap.focusedNodeId ?? null;
				multiSelectedNodeIds = new Set(snap.multiSelectedNodeIds ?? []);
				selectedEdgeKey = snap.selectedEdgeKey ?? null;
			}
		);
	});

	// Left offset to avoid the nav + display panels
	const leftPx = $derived.by(() => {
		return appState.showDisplayPanel
			? appState.widthDisplayPanel + appState.widthNavBar
			: appState.widthNavBar;
	});

	// Right offset to avoid the ControlPanel when present (only relevant for inline mode).
	const rightPx = $derived(controlPanelInset());

	// --- Event handlers ---

	/** Convert a mouse event's client coords to canvas-inner coordinates. */
	function toCanvasCoords(clientX, clientY) {
		const rect = canvasViewportEl?.getBoundingClientRect() ?? { left: 0, top: 0 };
		return {
			x: (clientX - rect.left - panX) / zoom,
			y: (clientY - rect.top - panY) / zoom
		};
	}

	function handleWheel(e) {
		// Don't hijack wheel events that originate inside floating overlays —
		// modal bodies, the palette popover, expanded process-editor panels,
		// node note popovers, plot resize handles, embedded plots' own scrollers.
		// Without this, scrolling inside any of those moves the canvas instead.
		// Exception: ctrl/meta + wheel is always a zoom gesture, so let it through.
		//
		// NEW overlays should just add the `.no-canvas-wheel` marker class rather
		// than extending this list; the explicit selectors below are retained for
		// the existing overlays that predate the marker.
		if (
			!e.ctrlKey &&
			!e.metaKey &&
			e.target?.closest?.(
				'.no-canvas-wheel, dialog, .backdrop, .np-menu, .palette-menu, .modal, .modal-content, ' +
					'.modal-overlay, .dropdown, .dropdown-menu, .submenu, .process-editor-panel, ' +
					'.node-note-popover, .plot-preview-panel, .plot-preview-inner, textarea'
			)
		) {
			return;
		}
		e.preventDefault();
		if (e.ctrlKey || e.metaKey) {
			// Trackpad pinch (ctrl/meta + wheel). Same anchored zoom as a touch pinch.
			const factor = e.deltaY > 0 ? 0.9 : 1.1;
			zoomAtClientPoint(zoom * factor, e.clientX, e.clientY);
		} else {
			// Regular scroll: pan the canvas
			panX -= e.deltaX;
			panY -= e.deltaY;
		}
	}

	/**
	 * Set the zoom to `targetZoom` (clamped) while keeping the canvas point currently under the
	 * given viewport point fixed — the "zoom about the cursor / pinch centroid" behaviour. Shared
	 * by the wheel, the trackpad pinch and the two-finger touch pinch so they can never drift apart.
	 */
	function zoomAtClientPoint(targetZoom, clientX, clientY) {
		const newZoom = Math.min(Math.max(targetZoom, MIN_ZOOM), MAX_ZOOM);
		const rect = canvasViewportEl?.getBoundingClientRect() ?? { left: 0, top: 0 };
		const relX = clientX - rect.left;
		const relY = clientY - rect.top;
		const canvasX = (relX - panX) / zoom;
		const canvasY = (relY - panY) / zoom;
		panX = relX - canvasX * newZoom;
		panY = relY - canvasY * newZoom;
		zoom = newZoom;
	}

	function handleCanvasPointerDown(e) {
		if (e.button !== 0) return;
		stopPanGlide();
		// Track background fingers for pinch. A SECOND finger switches from single-finger pan into
		// a pinch/zoom gesture: abandon the pan, capture the new finger, and let handlePointerMove
		// drive zoom + pan from the pair.
		activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
		if (activePointers.size >= 2) {
			isPanning = false;
			marquee = null;
			removeMarqueeListeners();
			pinchPrev = null;
			try {
				editorEl?.setPointerCapture?.(e.pointerId);
			} catch {
				/* ignore */
			}
			return;
		}
		// Alt+drag on empty canvas = marquee select (Alt+Shift adds to selection).
		// Plain drag keeps panning. The marquee only starts here, on the canvas
		// background — node wrappers stopPropagation, so an Alt-drag that begins on
		// a node still moves the node rather than starting a marquee.
		if (e.altKey) {
			// Stop the browser starting a native text/element selection under the
			// rubber-band (the .marquee-active class below is the belt-and-braces).
			e.preventDefault();
			const { x, y } = toCanvasCoords(e.clientX, e.clientY);
			marquee = {
				startX: x,
				startY: y,
				curX: x,
				curY: y,
				additive: e.shiftKey,
				base: e.shiftKey ? new Set(multiSelectedNodeIds) : new Set()
			};
			// Track on the window so the drag survives the cursor passing over nodes
			// and releasing anywhere (over an expanded node panel, off-canvas, etc.).
			window.addEventListener('pointermove', onMarqueeMove);
			window.addEventListener('pointerup', onMarqueeUp);
			return;
		}
		isPanning = true;
		panStartX = e.clientX - panX;
		panStartY = e.clientY - panY;
		capturePointer(e);
	}

	// The controls a press must NEVER turn into a node drag. Same list TableProcessNode
	// applies in its own card handler; it lives here too so EVERY node type gets it,
	// including the ones (plot, data, note) that have no card handler of their own and
	// reach this straight from the wrapper.
	//
	// Without it, those components had to defend themselves by stopping pointerdown on
	// the whole title wrapper — which also stopped the drag, so a plot node could not be
	// dragged by its header at all. Guarding the interactive elements here is what lets
	// the header stay a drag handle while the rename field still takes a click.
	const NODE_NO_DRAG_SELECTOR = 'button, input, textarea, select, .port-dot, .editable-input';

	function handleNodeWrapperMouseDown(e, node) {
		// Always prevent the canvas pan handler from firing
		e.stopPropagation();
		if (e.button !== 0) return;
		if (e.target?.closest?.(NODE_NO_DRAG_SELECTOR)) return;
		// Capture to the editor root (which owns pointermove/up) so the node keeps following the
		// finger even when it strays off the node. pointerdown here stopped propagation, so the
		// editor never saw it — capture is set explicitly rather than via the bubbled event.
		capturePointer(e);
		// Skip if the click is inside panels or action buttons that handle their own events
		if (e.target.closest('.process-editor-panel')) return;
		if (e.target.closest('.plot-resize-handle')) return;
		if (e.target.closest('.note-resize-handle')) return;
		// A port starts a WIRE, never a node drag. Ports stopPropagation on pointerdown so this is
		// belt-and-braces, but it also covers any node type whose ports lack that guard.
		if (e.target.closest('.port-dot')) return;
		// Group header/body has its own resize-handle and delete-X which stop
		// propagation themselves. We only need to swallow events landing on the
		// resize handle so a drag from there doesn't start a node-move.
		if (e.target.closest('.group-resize-handle')) return;

		const { x: canvasX, y: canvasY } = toCanvasCoords(e.clientX, e.clientY);
		const pos = stablePositions[node.id] ?? defaultPositions.positions[node.id];
		if (!pos) return;

		// Source-groups carry their absorbed columns inline (as rows inside
		// the card), so dragging the group moves them automatically. No
		// separate per-child position bookkeeping is needed any more.
		//
		// Multi-select drag: if the node being dragged is in the multi-select
		// set, snapshot every other selected node's starting position so the
		// move handler can apply the same delta to all of them in lockstep.
		const companions = [];
		const addCompanion = (otherId) => {
			if (otherId === node.id || companions.some((c) => c.id === otherId)) return;
			const op = stablePositions[otherId] ?? defaultPositions.positions[otherId];
			if (op) companions.push({ id: otherId, startPos: { x: op.x, y: op.y } });
		};
		if (multiSelectedNodeIds.has(node.id) && multiSelectedNodeIds.size > 1) {
			for (const otherId of multiSelectedNodeIds) addCompanion(otherId);
		}
		// Dragging a composite drags all its member nodes with it (collapsed or
		// expanded), so the bundle moves as one body.
		if (node.type === 'composite') {
			const comp = core.composites.find((c) => c.id === node.id);
			for (const mid of comp?.memberIds ?? []) addCompanion(mid);
		}
		dragInfo = {
			nodeId: node.id,
			startMouseCanvas: { x: canvasX, y: canvasY },
			startPos: { x: pos.x, y: pos.y },
			moved: false,
			companions
		};
		if (canvasViewportEl) {
			startEdgePan({
				getViewportRect: () => canvasViewportEl.getBoundingClientRect(),
				applyPan: (dx, dy) => {
					panX += dx;
					panY += dy;
				}
			});
			noteEdgePanMouse(e.clientX, e.clientY);
		}
	}

	// Note resize: same "drag the bottom-right handle, position stays put" model as
	// plots, but writes width/height straight onto the note object.
	function handleNoteResizeMouseDown(e, node) {
		e.stopPropagation();
		const n = node.noteObj;
		if (!n) return;
		capturePointer(e);
		resizeInfo = {
			nodeId: node.id,
			noteObj: n,
			startMouse: { x: e.clientX, y: e.clientY },
			startW: n.width ?? 200,
			startH: n.height ?? 120
		};
	}

	function handleResizeMouseDown(e, node) {
		e.stopPropagation();
		capturePointer(e);
		const id = node.id;
		const cur = plotPreviewSizes[id] ?? {
			w: PLOT_PREVIEW_DEFAULT_W,
			h: getDefaultPreviewH(node.plotObj)
		};
		resizeInfo = {
			nodeId: id,
			plotObj: node.plotObj,
			startMouse: { x: e.clientX, y: e.clientY },
			startW: cur.w,
			startH: cur.h,
			startPlotW: node.plotObj.width,
			startPlotH: node.plotObj.height
		};
	}

	function handlePointerMove(e) {
		// Pinch takes priority: while two background fingers are down, drive zoom + pan from the
		// pair and do nothing else.
		if (activePointers.has(e.pointerId)) {
			activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
			if (pinchActive()) {
				updatePinch();
				return;
			}
		}
		// Ignore stray pointers that aren't the one driving the current single-finger gesture.
		if (
			activePointerId != null &&
			e.pointerId !== activePointerId &&
			!activePointers.has(e.pointerId)
		)
			return;
		takeCaptureIfMoved(e);
		mouseCanvas = toCanvasCoords(e.clientX, e.clientY);

		// Feed the edge-pan engine so it nudges the canvas toward the cursor
		// while a node drag is in progress.
		if (dragInfo) noteEdgePanMouse(e.clientX, e.clientY);

		if (resizeInfo) {
			const dx = (e.clientX - resizeInfo.startMouse.x) / zoom;
			const dy = (e.clientY - resizeInfo.startMouse.y) / zoom;
			// Notes resize their own width/height in place (position fixed), like a plot.
			if (resizeInfo.noteObj) {
				resizeInfo.noteObj.width = Math.max(MIN_NOTE_W, Math.round(resizeInfo.startW + dx));
				resizeInfo.noteObj.height = Math.max(MIN_NOTE_H, Math.round(resizeInfo.startH + dy));
				return;
			}
			// Resize ONLY the workflow node's own preview box. The real plot
			// (plotObj.width/height) is owned by the workspace view and is left
			// untouched, so a workflow resize never changes the workspace layout.
			if (laysOutToBox(resizeInfo.plotObj)) {
				// FREE resize. The plot lays out to whatever box it is given, so any shape is a
				// real plot rather than a letterboxed thumbnail, and both axes of the drag mean
				// what they look like they mean.
				plotPreviewSizes[resizeInfo.nodeId] = {
					w: Math.round(Math.max(MIN_PREVIEW_W, resizeInfo.startW + dx)),
					h: Math.round(Math.max(MIN_PREVIEW_H, resizeInfo.startH + dy))
				};
				return;
			}
			// Aspect-locked: a scaled thumbnail can only be one shape without letterboxing, so
			// the drag picks a SIZE, not a shape. Whichever axis the pointer moved further
			// along drives, so a mostly-vertical drag still feels like it is doing something
			// rather than ignoring dy.
			const width =
				Math.abs(dy) > Math.abs(dx)
					? (resizeInfo.startH + dy) / plotAspect(resizeInfo.plotObj)
					: resizeInfo.startW + dx;
			plotPreviewSizes[resizeInfo.nodeId] = previewBoxFor(resizeInfo.plotObj, width);
			return;
		}
		if (dragInfo) {
			const { x: canvasX, y: canvasY } = toCanvasCoords(e.clientX, e.clientY);
			const dx = canvasX - dragInfo.startMouseCanvas.x;
			const dy = canvasY - dragInfo.startMouseCanvas.y;

			if (!dragInfo.moved && (Math.abs(dx) > 4 || Math.abs(dy) > 4)) {
				dragInfo.moved = true;
			}
			if (dragInfo.moved) {
				// Update dragged node position in canvas space
				const nx = dragInfo.startPos.x + dx;
				const ny = dragInfo.startPos.y + dy;
				if (stablePositions[dragInfo.nodeId]) {
					stablePositions[dragInfo.nodeId].x = nx;
					stablePositions[dragInfo.nodeId].y = ny;
				} else {
					stablePositions[dragInfo.nodeId] = { x: nx, y: ny };
				}

				// Apply the same delta to every co-selected node so the whole
				// multi-selection moves as one body.
				if (dragInfo.companions?.length) {
					for (const c of dragInfo.companions) {
						const cx = c.startPos.x + dx;
						const cy = c.startPos.y + dy;
						if (stablePositions[c.id]) {
							stablePositions[c.id].x = cx;
							stablePositions[c.id].y = cy;
						} else {
							stablePositions[c.id] = { x: cx, y: cy };
						}
					}
				}

				// Splice / insert detection. Bbox-overlap based (instead of the
				// old elementFromPoint approach, which fails because the dragged
				// node is rendered AT the cursor and blocks hit-testing of the
				// edge or port underneath). Gated to ORPHAN column-processes
				// only: once a process is already wired into a chain, dragging
				// it shouldn't yank it out and splice it elsewhere — the user
				// has to first detach it (delete its chain edge) to move it.
				const draggedNode = allNodes.find((n) => n.id === dragInfo.nodeId);
				// Only a FRESH, unconnected 1:1 node may be inserted onto an edge or
				// port. If it already has any wired input or output, dragging it must
				// not yank it out and splice it elsewhere — detach it first.
				const draggedHasConnections =
					!!draggedNode &&
					allEdges.some((e) => e.fromId === draggedNode.id || e.toId === draggedNode.id);
				const draggedFits =
					draggedNode &&
					draggedNode.type === 'process' &&
					draggedNode.processObj &&
					!draggedNode.processObj.parentCol &&
					(draggedNode.ports?.inputs?.length ?? 0) === 1 &&
					(draggedNode.ports?.outputs?.length ?? 0) === 1 &&
					!draggedHasConnections;
				if (draggedFits) {
					const dw = getNodeWidth(draggedNode);
					const dh = getNodePortAreaHeight(draggedNode);
					const cx = nx + dw / 2;
					const cy = ny + dh / 2;
					const draggedBox = { x1: nx, y1: ny, x2: nx + dw, y2: ny + dh };

					// 1) Port hit — preferred. Picks the closest overlapping port
					//    (output on the right edge, input on the left edge) to the
					//    dragged node's centre. Output → insert after the source;
					//    input → insert before the target.
					let bestPort = null;
					let bestPortDir = null;
					let bestPortDist = Infinity;
					for (const node of allNodes) {
						if (node.id === draggedNode.id) continue;
						const pos = stablePositions[node.id] ?? defaultPositions.positions[node.id];
						if (!pos) continue;
						const nw = getNodeWidth(node);
						const consider = (portName, portX, portY, dir) => {
							if (
								portX < draggedBox.x1 ||
								portX > draggedBox.x2 ||
								portY < draggedBox.y1 ||
								portY > draggedBox.y2
							)
								return;
							const d = (portX - cx) ** 2 + (portY - cy) ** 2;
							if (d < bestPortDist) {
								bestPortDist = d;
								bestPort = `${node.id}|${portName}`;
								bestPortDir = dir;
							}
						};
						// Plot output ports are ECHOES (passthrough columns / metric
						// stats) — a process can't meaningfully sit "on" them, so they
						// aren't splice targets (they remain drag-sources for chaining).
						if (node.type !== 'plot') {
							for (const port of node.ports?.outputs ?? []) {
								consider(
									port.name,
									pos.x + nw,
									pos.y + getPortAnchorY(node, port.name, 'out'),
									'out'
								);
							}
						}
						for (const port of node.ports?.inputs ?? []) {
							consider(port.name, pos.x, pos.y + getPortAnchorY(node, port.name, 'in'), 'in');
						}
					}

					// 2) Edge bbox overlap — fallback when no port is in range.
					let bestEdge = null;
					let bestEdgeDist = Infinity;
					if (!bestPort) {
						const pad = 6;
						for (const edge of allEdges) {
							if (
								!edge.from ||
								!edge.to ||
								edge.fromId === draggedNode.id ||
								edge.toId === draggedNode.id ||
								// A self-loop's from/to box is the node it loops over, so dragging
								// anything over that node would offer to splice into it.
								edge.fromId === edge.toId
							)
								continue;
							const ex1 = Math.min(edge.from.x, edge.to.x) - pad;
							const ey1 = Math.min(edge.from.y, edge.to.y) - pad;
							const ex2 = Math.max(edge.from.x, edge.to.x) + pad;
							const ey2 = Math.max(edge.from.y, edge.to.y) + pad;
							if (
								ex2 < draggedBox.x1 ||
								ex1 > draggedBox.x2 ||
								ey2 < draggedBox.y1 ||
								ey1 > draggedBox.y2
							)
								continue;
							const mx = (edge.from.x + edge.to.x) / 2;
							const my = (edge.from.y + edge.to.y) / 2;
							const d = (mx - cx) ** 2 + (my - cy) ** 2;
							if (d < bestEdgeDist) {
								bestEdgeDist = d;
								bestEdge = edgeKeyFor(edge);
							}
						}
					}

					dropTargetPortKey = bestPort;
					dropTargetPortDir = bestPort ? bestPortDir : null;
					dropTargetEdgeKey = bestEdge;
				} else {
					dropTargetPortKey = null;
					dropTargetPortDir = null;
					dropTargetEdgeKey = null;
				}

				// Live drop-target highlight on the Group being hovered. Only
				// data nodes can be absorbed, so other drags never highlight.
				const draggedNodeForGroup = allNodes.find((n) => n.id === dragInfo.nodeId);
				if (draggedNodeForGroup?.type === 'data') {
					let hover = null;
					for (const g of core.groups) {
						const gpos = stablePositions[g.id] ?? { x: g.x, y: g.y };
						const ax1 = nx;
						const ay1 = ny;
						const ax2 = nx + NODE_WIDTH;
						const ay2 = ny + NODE_HEIGHT;
						const bx1 = gpos.x;
						const by1 = gpos.y;
						const bx2 = gpos.x + g.width;
						const by2 = gpos.y + g.height;
						if (ax1 < bx2 && ax2 > bx1 && ay1 < by2 && ay2 > by1) {
							hover = g.id;
							break;
						}
					}
					dragHoverGroupId = hover;
				} else {
					dragHoverGroupId = null;
				}
			}
			return;
		}
		if (!isPanning) return;
		panX = e.clientX - panStartX;
		panY = e.clientY - panStartY;
	}

	function findPortDef(node, direction, portName) {
		const ports = direction === 'in' ? (node.ports?.inputs ?? []) : (node.ports?.outputs ?? []);
		let port = ports.find((p) => p.name === portName);
		if (port) return port;
		port = ports.find((p) => {
			if (!p?.name?.includes('*')) return false;
			const prefix = p.name.replace('*', '');
			return portName?.startsWith(prefix);
		});
		return port;
	}

	function isManyInputPort(node, portName) {
		const port = findPortDef(node, 'in', portName);
		return !!port?.dynamic;
	}

	// Is this an overlay port (`ov<id>_<key>`, see ProcessNode.svelte.js) of this
	// plot node, or its trailing `ovnew_line` drop port? Every wire path below
	// (connect, disconnect, picker, edge delete, edge reroute) gates on this and
	// then writes through overlayWiring.js, so the overlay channel is only ever
	// touched via the OverlayClass API. On the drop port a connect creates a Line
	// overlay plus its wire in one recordPlotEdit (one undo step); the other paths
	// are no-ops there, since nothing ever stays wired to it.
	function isOverlayPortOn(target, portName) {
		if (target?.type !== 'plot' || !target.plotObj || target.plotObj.type === 'tableplot') {
			return false;
		}
		if (isNewLinePort(portName)) return supportsOverlays(target.plotObj.plot);
		return resolveOverlayPort(target.plotObj.plot, portName) != null;
	}

	// Is this a series' encoding port (`enc<id>_colour` / `enc<id>_size`,
	// components/plotbits/encodingHost.js) of this plot node? Every wire path gates on it before
	// the overlay gate, and writes through encodingWiring.js (the series' colour or size column
	// wrapper, refId in place).
	function isEncodingPortOn(target, portName) {
		if (target?.type !== 'plot' || !target.plotObj || target.plotObj.type === 'tableplot') {
			return false;
		}
		return isEncodingPort(target.plotObj.plot, portName);
	}

	/** Mirrors groupPlotData in ProcessNode.svelte.js. Keep in sync. */
	function groupPlotData(data) {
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

	function resolveOutputColumnId(nodeId, portName) {
		const node = allNodes.find((n) => n.id === nodeId);
		if (!node) return -1;
		if (node.type === 'data') return node.refId ?? -1;
		if (node.type === 'group') {
			// `col_${colId}` is the per-source port; `all` is handled separately
			// by callers that want fan-out (see applyConnection).
			if (typeof portName === 'string' && portName.startsWith('col_')) {
				const id = Number(portName.slice(4));
				return Number.isFinite(id) ? id : -1;
			}
			return -1;
		}
		if (node.type === 'process') {
			// Free (orphan) process: each output is a producer column keyed by its
			// producerPort (out_<inputColId>). Resolve via the node's outputColumns
			// so removeEdge/splice can find the column behind an out_ / all edge.
			const oc = (node.outputColumns ?? []).find((o) => o.port === portName);
			if (oc) return oc.colId;
			const parent = core.data.find((c) => (c.processes ?? []).some((p) => p.id === node.refId));
			if (!parent) return -1;
			// If a tap exists at this process step, downstream wires reference the
			// tap column (not the parent's full-chain output). Prefer the tap so
			// removeEdge/splice can find it; fall back to parent for intra-chain
			// edges (which the existing branch-less consumers harmlessly ignore).
			const tap = findExistingTap(parent.id, node.refId);
			return tap ? tap.id : parent.id;
		}
		if (node.type === 'plot') {
			// Plot output ports (passthrough inputs + metric columns) are all
			// `col_<colId>`.
			if (typeof portName === 'string' && portName.startsWith('col_')) {
				const id = Number(portName.slice(4));
				return Number.isFinite(id) ? id : -1;
			}
			return -1;
		}
		if (node.type === 'tableprocess' && node.tpObj) {
			// Inline output-column rows expose `col_<colId>` ports directly.
			if (typeof portName === 'string' && portName.startsWith('col_')) {
				const id = Number(portName.slice(4));
				return Number.isFinite(id) ? id : -1;
			}
			const out = node.tpObj.args?.out ?? {};
			if (typeof out[portName] === 'number') return out[portName];
			if (portName?.includes('*')) {
				const prefix = portName.replace('*', '');
				for (const [k, v] of Object.entries(out)) {
					if (k.startsWith(prefix) && typeof v === 'number' && v >= 0) return v;
				}
			}
			for (const v of Object.values(out)) {
				if (typeof v === 'number' && v >= 0) return v;
			}
		}
		return -1;
	}

	// Look up an existing tap column for (parentCol, processId). Returns null if
	// none yet exists. Pure lookup — never creates.
	function findExistingTap(parentColId, processId) {
		return core.data.find((c) => c.refId === parentColId && c.refUpToProcessId === processId);
	}

	// Find an existing tap for this (parent, process) or create one. The tap is
	// a normal Column with refUpToProcessId set; ProcessNode graph hides its
	// data_X node and routes consumers' wires from process_<process.id>.output.
	function findOrCreateTapColumn(parent, process) {
		const existing = findExistingTap(parent.id, process.id);
		if (existing) return existing;
		const tap = new Column({
			refId: parent.id,
			refUpToProcessId: process.id
		});
		tap.customName = `${parent.name}@${process.displayName || process.name}`;
		core.data.push(tap);
		return tap;
	}

	// True when a node's output port carries a column SET (bundle) rather than a
	// single column — currently only a Column Set node's `set` port.
	function isColumnSetOutput(node, portName) {
		return findPortDef(node, 'out', portName)?.artifactKind === 'columnset';
	}

	// Wire a Column Set's bundle output into a consumer's many-in port by storing a
	// live reference token. Enforces the one connection rule the app has: a column
	// set may only feed a many-in input (Split's yIN, a grouped analysis, …).
	// Which many-in ports accept a column set:
	//  · table-process inputs (yIN, …) unless they opt out with
	//    `acceptsColumnSet: false` (e.g. CollectColumns, which reads colIds
	//    directly, not via normalizeYInputs);
	//  · plot many-in ports — series (tableplot), data (single-input), ysN (x/y).
	function portAcceptsColumnSet(target, portName) {
		if (!target) return false;
		if (target.type === 'plot' && target.plotObj) {
			// A Table showing a plot's data or a node's results takes no columns at all.
			if (target.plotObj.type === 'tableplot' && !tableTakesColumns(target.plotObj)) return false;
			return plotSetChannel(portName) != null;
		}
		if (target.type === 'tableprocess' && target.tpObj) {
			if (!(portName?.endsWith('IN') && isManyInputPort(target, portName))) return false;
			const entry = appConsts.tableProcessMap.get(target.tpObj.name);
			const inDef = (entry?.nodeSpec?.inputs ?? []).find((i) => i.name === portName);
			return inDef?.acceptsColumnSet !== false;
		}
		return false;
	}

	function connectColumnSetToInput(fromNode, toNodeId, toPort) {
		const colsetId = fromNode?.tpObj?.id;
		if (colsetId == null) return;
		const target = allNodes.find((n) => n.id === toNodeId);
		if (!portAcceptsColumnSet(target, toPort)) {
			addNotification('A column set can only connect to a many-in input port.');
			return;
		}
		// Plot target: record the set on the plot's channel; reconcileAllPlotSets
		// (a +page effect) materialises its selected columns into plot series and
		// keeps them live.
		if (target.type === 'plot' && target.plotObj) {
			const channel = plotSetChannel(toPort);
			const plot = target.plotObj;
			const cur = Array.isArray(plot.setRefs?.[channel]) ? plot.setRefs[channel] : [];
			if (!cur.includes(colsetId))
				plot.setRefs = { ...(plot.setRefs ?? {}), [channel]: [...cur, colsetId] };
			return;
		}
		// Table-process target: record the set on the port in a parallel setRefs
		// map; reconcileAllTPSets (a +page effect) materialises its selected columns
		// INTO tp.args[port] and keeps them live — so the node's picker, compute,
		// and output columns all see real columns.
		const tp = target.tpObj;
		const cur = Array.isArray(tp.args.setRefs?.[toPort]) ? tp.args.setRefs[toPort] : [];
		if (!cur.includes(colsetId))
			tp.args.setRefs = { ...(tp.args.setRefs ?? {}), [toPort]: [...cur, colsetId] };
	}

	function applyConnection(fromNodeId, fromPort, toNodeId, toPort) {
		// Process output → non-process target: this is a tap. Reuse or create a
		// tap column for (parent, process) so consumers can ref it like any col.
		const fromNode = allNodes.find((n) => n.id === fromNodeId);
		// Column Set bundle output → many-in input: store a live reference token
		// instead of resolving a single column.
		if (fromNode && isColumnSetOutput(fromNode, fromPort)) {
			connectColumnSetToInput(fromNode, toNodeId, toPort);
			return;
		}
		let colId;
		if (fromNode?.type === 'process') {
			// Free process (dataflow): each output port maps to one producer column.
			const producer = core.data.find(
				(c) =>
					c.producerNodeId === `process_${fromNode.refId}` &&
					(c.producerPort || 'output') === fromPort
			);
			if (producer) {
				colId = producer.id;
			} else {
				// Legacy: a process living in a column's processes[] chain — tap it.
				const parent = core.data.find((c) =>
					(c.processes ?? []).some((p) => p.id === fromNode.refId)
				);
				const proc = parent?.processes.find((p) => p.id === fromNode.refId);
				if (!parent || !proc) return;
				colId = findOrCreateTapColumn(parent, proc).id;
			}
		} else {
			colId = resolveOutputColumnId(fromNodeId, fromPort);
		}
		if (colId < 0) return;
		connectColumnToInput(colId, toNodeId, toPort);

		// Wired from a plot's PASSTHROUGH port: record the chain so the edge
		// draws plot → consumer and follows the plot's own input rewires
		// (reconcileChainRefs prunes the entry if the wire didn't stick).
		if (fromNode?.type === 'plot') {
			const portMeta = (fromNode.ports?.outputs ?? []).find((p) => p.name === fromPort);
			if (portMeta?.passthrough) {
				recordChainRef({
					toId: toNodeId,
					toPort,
					viaPlotId: fromNode.refId,
					colId,
					channel: portMeta.axis ?? null,
					series: portMeta.series ?? null
				});
			}
		}
	}

	// Wrap a direct, in-place edit to a plot's inner data object (plot.plot —
	// series data, columnRefs, dp.x.refId, …) so it lands on the undo stack.
	// Plot wiring mutates plot.plot directly (deliberately, to preserve the live
	// ColumnClass instances and their reactive derivations). Those writes don't
	// go through the op layer and the paramDiffWatcher only watches process /
	// table-process args, so without this they were invisible to history. Here we
	// snapshot before, run the mutation, snapshot after, revert, then replay the
	// after-state through the setPlotInner op — one undoable step per wire.
	function recordPlotEdit(plotObj, mutate) {
		const entry = plotObj && appConsts.plotMap.get(plotObj.type);
		const inner = plotObj?.plot;
		if (typeof entry?.data?.fromJSON !== 'function' || !inner) {
			mutate();
			return;
		}
		const serialize = (o) =>
			JSON.parse(JSON.stringify(o, (k, v) => (typeof v === 'function' ? undefined : v)));
		const before = serialize(inner);
		mutate();
		const after = serialize(plotObj.plot);
		if (JSON.stringify(before) === JSON.stringify(after)) return; // no-op wire
		// Revert the direct mutation, then route the after-state through the op so
		// it's recorded. fromJSON rebuilds plot.plot (now $state → reactive swap).
		plotObj.plot = plotInnerFromJSON(plotObj, before);
		mutationService.setPlotInner(plotObj.id, after);
	}

	// Target-side of a connection: wire an already-resolved source column (colId)	/** The TableProcess or free process behind a canvas node, or null (plots, data nodes). */
	function nodeLogicOwner(node) {
		if (node?.type === 'tableprocess') return node.tpObj ?? null;
		if (node?.type === 'process') return node.processObj ?? null;
		return null;
	}

	// into a node's input port. Shared by the drag-connect path (applyConnection)
	// and the right-click column picker (handlePortPick).
	function connectColumnToInput(colId, toNodeId, toPort) {
		if (colId < 0) return;
		const target = allNodes.find((n) => n.id === toNodeId);
		if (!target) return;
		// No node takes its own results (or anything computed from them) as input: the wire
		// would make a loop (core/wiringCycles.js).
		if (makeCycleCheck(nodeLogicOwner(target))(colId)) {
			addNotification(CYCLE_REFUSAL);
			return;
		}

		// Column process input (dataflow model): only free (orphan) process nodes
		// accept user-drawn input wires. Wiring a column into a free process input
		// records the process's input column (args.inIN) and, the first time,
		// creates a PRODUCER output column that represents the node's result. The
		// process stays free in core.orphanProcesses — it is no longer shoved onto
		// a column's processes[] chain. Both steps go through the op layer (batched)
		// so the wire is a single undo. The producer column is hidden on the canvas;
		// the node's output port is its handle (see ProcessNode columnSourceRef).
		if (target.type === 'process' && target.processObj && toPort === 'input') {
			const proc = target.processObj;
			if (!proc.parentCol) {
				const procNodeId = `process_${proc.id}`;
				// inIN is a list of input columns (fan-out). Append this one.
				const cur = Array.isArray(proc.args?.inIN)
					? proc.args.inIN
					: proc.args?.inIN != null && proc.args.inIN >= 0
						? [proc.args.inIN]
						: [];
				// The process's declared input rules (core/processInputRules.js): types it
				// refuses (`disallowTypes`), and whether every input must share one type
				// (`sameType`, default true: one shared setting is in the inputs' units).
				const refusal = processInputRefusal(proc, colId, cur);
				if (refusal) {
					addNotification(refusal);
					return;
				}
				const ops = [];
				if (!cur.includes(colId)) {
					ops.push({
						kind: 'setOrphanProcessArg',
						processId: proc.id,
						key: 'inIN',
						value: [...cur, colId]
					});
				}
				// One paired producer output column per input, keyed by the input id.
				const port = `out_${colId}`;
				const hasProducer = core.data.some(
					(c) => c.producerNodeId === procNodeId && (c.producerPort || 'output') === port
				);
				if (!hasProducer) {
					const srcType = core.data.find((c) => c.id === colId)?.type ?? 'number';
					ops.push({
						kind: 'addColumn',
						columnData: {
							type: srcType,
							producerNodeId: procNodeId,
							producerPort: port,
							producerArtifactKind: 'column'
						}
					});
				}
				// One undo step per wire (inIN + its paired output column together).
				if (ops.length) mutationService.atomicBatch(ops);
			}
			return;
		}

		if (target.type === 'tableprocess' && target.tpObj) {
			const tp = target.tpObj;
			if (!toPort?.endsWith('IN')) return;
			if (isManyInputPort(target, toPort)) {
				const next = Array.isArray(tp.args[toPort]) ? tp.args[toPort] : [];
				if (!next.includes(colId)) tp.args[toPort] = [...next, colId];
			} else {
				tp.args[toPort] = colId;
			}
			return;
		}

		if (target.type === 'plot' && target.plotObj?.type === 'tableplot' && toPort === 'series') {
			// Only a Columns-mode Table has this port; refuse rather than add a hidden column to
			// a Table that shows a plot's data or a node's results.
			if (!tableTakesColumns(target.plotObj)) return;
			recordPlotEdit(target.plotObj, () => {
				const refs = target.plotObj.plot.columnRefs ?? [];
				if (!refs.includes(colId)) target.plotObj.plot.columnRefs = [...refs, colId];
			});
			return;
		}

		// Single-input non-x/y plots (e.g. Histogram) expose a single dynamic `data`
		// port. Dropping a wire appends a new series with that column.
		if (
			target.type === 'plot' &&
			target.plotObj &&
			target.plotObj.type !== 'tableplot' &&
			toPort === 'data'
		) {
			recordPlotEdit(target.plotObj, () => {
				const plot = target.plotObj.plot;
				const defaultInputs = appConsts.plotMap.get(target.plotObj.type)?.defaultInputs ?? [];
				if (!plot || defaultInputs.length !== 1) return;
				const field = defaultInputs[0];
				const dataIn = { [field]: { refId: colId } };
				if (typeof plot.addData === 'function') plot.addData(dataIn);
				else plot.data = [...(plot.data ?? []), dataIn];
			});
			return;
		}

		// Overlay channel port (`ov<id>_<key>`): the channel takes the column as
		// its ONE wire (replacing any previous wire and clearing typed values; a
		// line's `at` included, since 2026-09-18 a Line holds one column). The
		// trailing `ovnew_line` port instead creates a new Line overlay in the
		// host's default form (vertical; horizontal on a categorical x) wired to
		// the column.
		// Either way it is recorded through the same setPlotInner op as series
		// wiring, so it is one undo step (overlay + wire together).
		if (isEncodingPortOn(target, toPort)) {
			recordPlotEdit(target.plotObj, () => applyEncodingWire(target.plotObj.plot, toPort, colId));
			return;
		}
		if (isOverlayPortOn(target, toPort)) {
			recordPlotEdit(target.plotObj, () => applyOverlayWire(target.plotObj.plot, toPort, colId));
			return;
		}

		// Non-tableplot plots: per-set {xN, ysN} ports. Existing sets reuse the
		// pair; the trailing empty pair (one past the last group) appends a new
		// set when a wire drops on it.
		if (target.type === 'plot' && target.plotObj && target.plotObj.type !== 'tableplot') {
			recordPlotEdit(target.plotObj, () => {
				const plot = target.plotObj.plot;
				if (!plot) return;
				plot.data = plot.data ?? [];

				const xMatch = toPort?.match(/^x(\d+)$/);
				const ysMatch = toPort?.match(/^ys(\d+)$/);
				if (!xMatch && !ysMatch) return;

				const groups = groupPlotData(plot.data);
				const setIdx = Number((xMatch ?? ysMatch)[1]) - 1;

				if (xMatch) {
					if (setIdx < groups.length) {
						// Update every data point in this set: new shared x.
						// Mutate refId in place so the ColumnClass instance (and its
						// getData() prototype) survives. Replacing dp.x with a plain
						// object spread silently breaks the reactive plot derivations.
						for (const dp of groups[setIdx].dataPoints) {
							if (dp?.x) dp.x.refId = colId;
						}
					} else {
						// Trailing empty pair — seed a new set with x but no y yet.
						const dataIn = { x: { refId: colId }, y: { refId: -1 } };
						if (typeof plot.addData === 'function') plot.addData(dataIn);
						else plot.data = [...plot.data, dataIn];
					}
					return;
				}

				// ysMatch: re-use a freed/orphan y-slot in the set if one exists (so
				// removing a y then adding a new one doesn't leave a duplicate orphan
				// series); otherwise append a new series to (or seed) the chosen set.
				const grp = setIdx < groups.length ? groups[setIdx] : null;
				const setX = grp ? grp.xRefId : -1;
				const orphanDp = grp?.dataPoints.find(
					(dp) => (dp?.y?.refId ?? -1) < 0 || !getColumnById(dp?.y?.refId)
				);
				if (orphanDp) {
					if (orphanDp.y) orphanDp.y.refId = colId;
					else orphanDp.y = { refId: colId };
				} else {
					const dataIn = { x: { refId: setX }, y: { refId: colId } };
					if (typeof plot.addData === 'function') plot.addData(dataIn);
					else plot.data = [...plot.data, dataIn];
				}
			});
		}
	}

	// One undo step. Clearing an analysis input drops the per-input output columns too, and
	// undo must bring those back with the same ids and the plot wires into them (ROB-4).
	function disconnectInputPort(nodeId, portName) {
		return mutationService.record(() => _disconnectInputPort(nodeId, portName));
	}
	function _disconnectInputPort(nodeId, portName) {
		const target = allNodes.find((n) => n.id === nodeId);
		if (!target) return;

		// A plot port may carry Column Set links — detach them first (strips their
		// materialised series and clears the channel) so the column clear below
		// doesn't leave setRefs pointing at nothing for the reconcile to rebuild.
		if (target.type === 'plot' && target.plotObj) {
			const channel = plotSetChannel(portName);
			for (const csId of [...(target.plotObj.setRefs?.[channel] ?? [])])
				detachColumnSetFromPlot(target.plotObj, csId);
		}

		// Free process node: clear every input (and its paired producer column).
		if (target.type === 'process' && target.processObj) {
			for (const c of _procInputIds(target.processObj)) _removeProcInput(target.processObj, c);
			return;
		}

		if (target.type === 'tableprocess' && target.tpObj) {
			const tp = target.tpObj;
			if (!portName?.endsWith('IN')) return;
			// Detach any Column Sets on this port first (clears their setRefs +
			// materialised ids) so the reconcile doesn't rebuild them after the clear.
			for (const csId of [...(tp.args.setRefs?.[portName] ?? [])]) detachColumnSetFromTP(tp, csId);
			tp.args[portName] = isManyInputPort(target, portName) ? [] : -1;
			// Clearing the port used to be the whole of it, so the node kept the output
			// columns describing the input that had just gone — ports, data, and any plot
			// drawn from them. The node's own syncYColumns() could not cover this: it runs
			// from an $effect, so a collapsed node (CompactNode, editor never mounted)
			// never reconciled, and re-expanding did not help either.
			reconcileOutputs(tp, removeColumn);
			return;
		}

		if (target.type === 'plot' && target.plotObj?.type === 'tableplot' && portName === 'series') {
			recordPlotEdit(target.plotObj, () => {
				target.plotObj.plot.columnRefs = [];
			});
			return;
		}

		// Single-input non-x/y plots: clearing the `data` port drops every series.
		if (
			target.type === 'plot' &&
			target.plotObj &&
			target.plotObj.type !== 'tableplot' &&
			portName === 'data'
		) {
			recordPlotEdit(target.plotObj, () => {
				const plot = target.plotObj.plot;
				if (plot) plot.data = [];
			});
			return;
		}

		// Overlay channel port: clearing the port removes the wire on that channel
		// (typed values, if any, are untouched: a wired channel has none).
		if (isEncodingPortOn(target, portName)) {
			recordPlotEdit(target.plotObj, () => clearEncodingPort(target.plotObj.plot, portName));
			return;
		}
		if (isOverlayPortOn(target, portName)) {
			recordPlotEdit(target.plotObj, () => clearOverlayPort(target.plotObj.plot, portName));
			return;
		}

		if (target.type === 'plot' && target.plotObj && target.plotObj.type !== 'tableplot') {
			recordPlotEdit(target.plotObj, () => {
				const plot = target.plotObj.plot;
				if (!plot?.data) return;
				const xMatch = portName?.match(/^x(\d+)$/);
				const ysMatch = portName?.match(/^ys(\d+)$/);
				if (!xMatch && !ysMatch) return;

				const groups = groupPlotData(plot.data);
				const setIdx = Number((xMatch ?? ysMatch)[1]) - 1;
				if (setIdx >= groups.length) return; // trailing empty pair — nothing to disconnect

				const g = groups[setIdx];
				if (xMatch) {
					// Orphan the set: clear x.refId on every data point in this group.
					// Mutate in place; see the note at the connect path above.
					for (const dp of g.dataPoints) {
						if (dp?.x) dp.x.refId = -1;
					}
				} else {
					// Clear every series in the set. If the set's x is still wired, keep
					// one data point as an x-seed (y = -1) so the x survives; otherwise
					// drop them all.
					if ((g.xRefId ?? -1) >= 0 && g.dataPoints[0]?.y) {
						const [seed, ...rest] = g.dataPoints;
						seed.y.refId = -1;
						const drop = new Set(rest);
						plot.data = plot.data.filter((dp) => !drop.has(dp));
					} else {
						const toRemove = new Set(g.dataPoints);
						plot.data = plot.data.filter((dp) => !toRemove.has(dp));
					}
				}
			});
		}
	}

	function handlePortStart(e) {
		e.stopPropagation();
		const { nodeId, port } = e.detail;
		const dir = e.detail.direction === 'in' ? 'in' : 'out';
		// Two gestures share these handlers:
		//  - press-drag-release: mousedown starts, mouseup on the far end applies.
		//  - click-to-start / click-to-drop: a click sets a pending wire that
		//    follows the cursor; a second click on a valid opposite-end port
		//    applies it. That second click arrives here as this port's mousedown,
		//    so complete the connection instead of restarting.
		if (pendingConnection) {
			if (pendingConnection.reverse && dir === 'out') {
				applyConnection(nodeId, port, pendingConnection.toNodeId, pendingConnection.toPort);
				pendingConnection = null;
				return;
			}
			if (!pendingConnection.reverse && dir === 'in') {
				applyConnection(pendingConnection.fromNodeId, pendingConnection.fromPort, nodeId, port);
				pendingConnection = null;
				return;
			}
			// Same-end click → re-pick the source/target from this port (fall through).
		}
		// A wire can start from either end: output → drag to an input (forward),
		// or input → drag to an output (reverse).
		if (dir === 'in') {
			pendingConnection = { toNodeId: nodeId, toPort: port, reverse: true };
		} else {
			pendingConnection = { fromNodeId: nodeId, fromPort: port };
		}
	}

	function pointerOutsideGroupRect(groupId, clientX, clientY) {
		const el = document.querySelector(`[data-group-id="${CSS.escape(groupId)}"]`);
		if (!el) return true;
		const r = el.getBoundingClientRect();
		return clientX < r.left || clientX > r.right || clientY < r.top || clientY > r.bottom;
	}

	function onExtractMove(e) {
		if (!extractGesture) return;
		// Small dead-zone so a stray click on the grip doesn't immediately
		// register as "outside" if the user happens to click near the card edge.
		const dx = e.clientX - extractGesture.startClientX;
		const dy = e.clientY - extractGesture.startClientY;
		const moved = Math.hypot(dx, dy) > 6;
		extractGesture.outside =
			moved && pointerOutsideGroupRect(extractGesture.groupId, e.clientX, e.clientY);
	}

	function onExtractUp(e) {
		window.removeEventListener('pointermove', onExtractMove);
		const g = extractGesture;
		extractGesture = null;
		if (!g) return;
		if (!g.outside) return;
		// Land the resurfaced data_X node at the drop pointer (top-left of card).
		const c = toCanvasCoords(e.clientX - NODE_WIDTH / 2, e.clientY - HEADER_H / 2);
		stablePositions[`data_${g.colId}`] = { x: c.x, y: c.y };
		extractColumnFromAnyGroup(g.colId);
	}

	function handleExtractStart(e) {
		const { groupId, colId, clientX, clientY } = e.detail ?? {};
		if (groupId == null || colId == null) return;
		extractGesture = {
			groupId,
			colId,
			startClientX: clientX,
			startClientY: clientY,
			outside: false
		};
		window.addEventListener('pointermove', onExtractMove);
		window.addEventListener('pointerup', onExtractUp, { once: true });
	}

	// If the editor unmounts mid-gesture (view switch, session load) the pointerup
	// that normally detaches these window listeners never reaches us — detach here.
	$effect(() => {
		return () => {
			window.removeEventListener('pointermove', onExtractMove);
			window.removeEventListener('pointerup', onExtractUp);
		};
	});

	function handlePortEnd(e) {
		e.stopPropagation();
		if (!pendingConnection) return;
		const { nodeId, port } = e.detail;
		const endDir = e.detail.direction ?? 'in';
		// Releasing on the ORIGINating port is a click-to-start (press+release
		// without a drag): keep the pending wire alive so the user can move and
		// click a target. Don't cancel.
		const isOrigin = pendingConnection.reverse
			? endDir === 'in' &&
				nodeId === pendingConnection.toNodeId &&
				port === pendingConnection.toPort
			: endDir === 'out' &&
				nodeId === pendingConnection.fromNodeId &&
				port === pendingConnection.fromPort;
		if (isOrigin) return;
		if (pendingConnection.reverse) {
			// Reverse drag completes on an OUTPUT dot; releasing on another input
			// just cancels.
			if (endDir === 'out') {
				applyConnection(nodeId, port, pendingConnection.toNodeId, pendingConnection.toPort);
			}
		} else if (endDir === 'in') {
			applyConnection(pendingConnection.fromNodeId, pendingConnection.fromPort, nodeId, port);
		}
		pendingConnection = null;
	}

	function handlePortDisconnect(e) {
		e.stopPropagation();
		disconnectInputPort(e.detail.nodeId, e.detail.port);
		if (pendingConnection) pendingConnection = null;
	}

	// The column(s) currently wired into an input port, and whether the port
	// accepts more than one (so the picker can pre-check them and allow
	// multi-select). Mirrors the per-type shapes used by connect/disconnect.
	function getInputPortSelection(nodeId, portName) {
		const target = allNodes.find((n) => n.id === nodeId);
		if (!target) return { many: false, ids: [] };

		if (target.type === 'process' && target.processObj) {
			return { many: true, ids: _procInputIds(target.processObj) };
		}
		if (target.type === 'tableprocess' && target.tpObj) {
			const raw = target.tpObj.args?.[portName];
			const ids = Array.isArray(raw)
				? raw.filter((n) => typeof n === 'number' && n >= 0)
				: typeof raw === 'number' && raw >= 0
					? [raw]
					: [];
			return { many: isManyInputPort(target, portName), ids };
		}
		if (target.type === 'plot' && target.plotObj?.type === 'tableplot' && portName === 'series') {
			return { many: true, ids: (target.plotObj.plot.columnRefs ?? []).filter((n) => n >= 0) };
		}
		// Overlay channel port: its one wired column; never many (see overlayWiring).
		if (isEncodingPortOn(target, portName)) {
			return encodingPortSelection(target.plotObj.plot, portName);
		}
		if (isOverlayPortOn(target, portName)) {
			return overlayPortSelection(target.plotObj.plot, portName);
		}
		if (target.type === 'plot' && target.plotObj && target.plotObj.type !== 'tableplot') {
			const plot = target.plotObj.plot;
			if (portName === 'data') {
				const field = (appConsts.plotMap.get(target.plotObj.type)?.defaultInputs ?? [])[0];
				const ids = (plot?.data ?? [])
					.map((dp) => dp?.[field]?.refId)
					.filter((n) => typeof n === 'number' && n >= 0);
				return { many: true, ids };
			}
			const setMatch = portName?.match(/^x(\d+)$/) ?? portName?.match(/^ys(\d+)$/);
			if (setMatch) {
				const groups = groupPlotData(plot?.data ?? []);
				const g = groups[Number(setMatch[1]) - 1];
				// x is a single shared column for the set; y* holds one-or-more series.
				if (portName.startsWith('x')) {
					return { many: false, ids: g && (g.xRefId ?? -1) >= 0 ? [g.xRefId] : [] };
				}
				const yids = g
					? g.dataPoints.map((dp) => dp?.y?.refId).filter((n) => typeof n === 'number' && n >= 0)
					: [];
				return { many: true, ids: yids };
			}
		}
		return { many: false, ids: [] };
	}

	// Remove a single source column from a multi-input port (per node type).
	function removeInputColumn(target, portName, colId) {
		if (!target) return;
		if (target.type === 'process' && target.processObj) {
			_removeProcInput(target.processObj, colId);
			return;
		}
		if (target.type === 'tableprocess' && target.tpObj) {
			const raw = target.tpObj.args?.[portName];
			if (Array.isArray(raw)) target.tpObj.args[portName] = raw.filter((id) => id !== colId);
			else if (raw === colId) target.tpObj.args[portName] = -1;
			// Third removal path into the same node (after removeEdge and
			// disconnectInputPort), and it owes the same cleanup. Found by
			// inputMutationsReconcile.test.js rather than by looking, which is the point
			// of that test — this bug had already been "fixed" twice by patching the
			// sites someone happened to think of.
			reconcileOutputs(target.tpObj, removeColumn);
			return;
		}
		if (target.type === 'plot' && target.plotObj?.type === 'tableplot' && portName === 'series') {
			const refs = target.plotObj.plot.columnRefs ?? [];
			target.plotObj.plot.columnRefs = refs.filter((id) => id !== colId);
			return;
		}
		if (target.type === 'plot' && target.plotObj && portName === 'data') {
			const plot = target.plotObj.plot;
			const field = (appConsts.plotMap.get(target.plotObj.type)?.defaultInputs ?? [])[0];
			if (plot?.data) plot.data = plot.data.filter((dp) => dp?.[field]?.refId !== colId);
			return;
		}
		// Overlay channel port (picker un-tick): drop that wire.
		if (isEncodingPortOn(target, portName)) {
			recordPlotEdit(target.plotObj, () =>
				removeEncodingWire(target.plotObj.plot, portName, colId)
			);
			return;
		}
		if (isOverlayPortOn(target, portName)) {
			recordPlotEdit(target.plotObj, () => removeOverlayWire(target.plotObj.plot, portName, colId));
			return;
		}
		// Per-series removal from a plot set's y* port: drop the data point carrying
		// this y column. If it is the set's last series and the x is still wired,
		// keep it as an x-seed (y = -1) so the set/x survives (mirrors disconnect).
		const ysMatch = portName?.match(/^ys(\d+)$/);
		if (
			target.type === 'plot' &&
			target.plotObj &&
			target.plotObj.type !== 'tableplot' &&
			ysMatch
		) {
			const plot = target.plotObj.plot;
			const groups = groupPlotData(plot?.data ?? []);
			const g = groups[Number(ysMatch[1]) - 1];
			if (!g) return;
			const dp = g.dataPoints.find((d) => d?.y?.refId === colId);
			if (!dp) return;
			const ysInSet = g.dataPoints.filter((d) => (d?.y?.refId ?? -1) >= 0);
			if (ysInSet.length <= 1 && (g.xRefId ?? -1) >= 0) {
				if (dp.y) dp.y.refId = -1;
			} else {
				plot.data = plot.data.filter((d) => d !== dp);
			}
		}
	}

	// Replace a multi-input port's columns with exactly `nextIds` (diff → add the
	// new ones via the shared connect path, remove the dropped ones per-type).
	function setInputPortColumns(target, portName, nextIds) {
		const cur = getInputPortSelection(target.id, portName).ids;
		const next = nextIds.filter((n) => typeof n === 'number' && n >= 0);
		for (const id of next) if (!cur.includes(id)) connectColumnToInput(id, target.id, portName);
		for (const id of cur) if (!next.includes(id)) removeInputColumn(target, portName, id);
	}

	// Right-click an input port: open a column picker anchored at the cursor,
	// pre-selecting the currently-wired column(s). Multi-input ports get a
	// multi-select list; single-input ports pick one and close.
	function handlePortPick(e) {
		e.stopPropagation();
		openPortPicker(e.detail);
	}
	// Also reached from the keyboard (Enter on an input port), anchored at the dot.
	function openPortPicker({ nodeId, port, x, y }) {
		if (pendingConnection) pendingConnection = null;
		const sel = getInputPortSelection(nodeId, port);
		portPicker = { nodeId, port, x, y, many: sel.many };
		portPickerValue = sel.many ? [...sel.ids] : (sel.ids[0] ?? -1);
		portPickerOpen = true;
	}

	// The picker's selection changed. Multi ports stay open so several columns can
	// be toggled; single ports wire the choice and close.
	function handlePortPickChoice(val) {
		if (!portPicker) return;
		const target = allNodes.find((n) => n.id === portPicker.nodeId);
		if (portPicker.many) {
			const arr = Array.isArray(val) ? val : typeof val === 'number' && val >= 0 ? [val] : [];
			if (target) setInputPortColumns(target, portPicker.port, arr);
			return; // keep the popover open for more toggles
		}
		if (typeof val === 'number' && val >= 0) {
			connectColumnToInput(val, portPicker.nodeId, portPicker.port);
		}
		portPickerOpen = false;
		portPicker = null;
	}

	function handleNodeWrapperMouseUp(e, node) {
		if (dragInfo && !dragInfo.moved) {
			// Short press with no movement → treat as a click. Pass the event
			// so handleNodeAction can read alt/meta/ctrl/shift for additive
			// multi-select.
			handleNodeAction(node, e);
		}
		// Don't clear dragInfo here — stopAll (which always fires) handles the drop and cleanup
	}

	/**
	 * After a data node finishes a drag, if it landed inside a Group's bbox,
	 * absorb its column into that group as a Source row. The standalone
	 * `data_${colId}` canvas node disappears on the next derive (suppressed in
	 * ProcessNode.svelte.js) and reappears as a row inside the group card.
	 * Non-data nodes are ignored — Source groups only accept columns.
	 */
	function reconcileGroupMembership(nodeId) {
		const draggedNode = allNodes.find((n) => n.id === nodeId);
		if (!draggedNode) return;
		const pos = stablePositions[nodeId] ?? defaultPositions.positions[nodeId];
		if (!pos) return;
		const ax1 = pos.x;
		const ay1 = pos.y;
		const ax2 = pos.x + NODE_WIDTH;
		const ay2 = pos.y + NODE_HEIGHT;
		let landedGroup = null;
		for (const g of core.groups) {
			const gpos = stablePositions[g.id] ?? { x: g.x, y: g.y };
			const bx1 = gpos.x;
			const by1 = gpos.y;
			const bx2 = gpos.x + g.width;
			const by2 = gpos.y + g.height;
			if (ax1 < bx2 && ax2 > bx1 && ay1 < by2 && ay2 > by1) {
				landedGroup = g;
				break;
			}
		}
		if (!landedGroup) return;
		// Only standalone column (data) nodes are absorbed into a group. A source /
		// analysis node (process / tableprocess) owns its output columns, so it can't
		// be dropped in — surface a toast so the user understands what groups accept.
		if (draggedNode.type === 'data') {
			const colId = draggedNode.refId;
			if (typeof colId === 'number') absorbColumnIntoGroup(colId, landedGroup.id);
		} else if (draggedNode.type === 'process' || draggedNode.type === 'tableprocess') {
			addNotification(
				'Groups hold individual data columns; a source or analysis node can’t be dropped into one.',
				'info'
			);
		}
	}

	// Window-level marquee tracking (added on drag-start in handleCanvasMouseDown).
	function onMarqueeMove(e) {
		if (!marquee) return;
		const { x, y } = toCanvasCoords(e.clientX, e.clientY);
		marquee.curX = x;
		marquee.curY = y;
		updateMarqueeSelection();
	}
	function onMarqueeUp() {
		removeMarqueeListeners();
		finishMarquee();
	}
	function removeMarqueeListeners() {
		window.removeEventListener('pointermove', onMarqueeMove);
		window.removeEventListener('pointerup', onMarqueeUp);
	}
	// Drop any dangling marquee listeners if the canvas unmounts mid-drag.
	$effect(() => removeMarqueeListeners);

	// Recompute the marquee selection = base ∪ (every node whose box intersects the
	// rubber-band). Called live on each move and once more on release.
	function updateMarqueeSelection() {
		const rect = marqueeRect;
		if (!marquee || !rect) return;
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local marquee hit-test set built and consumed inside this function; assigned wholesale to the $state holder
		const next = new Set(marquee.base);
		for (const node of allNodes) {
			const pos = stablePositions[node.id] ?? defaultPositions.positions[node.id];
			if (!pos) continue;
			const nodeBox = {
				x: pos.x,
				y: pos.y,
				w: getNodeWidth(node),
				h: getNodeRenderHeight(node)
			};
			if (rectsIntersect(rect, nodeBox)) next.add(node.id);
		}
		multiSelectedNodeIds = next;
	}

	// Finalise an in-progress Alt-drag marquee. Selection is already live from the
	// moves; here we just pick a focused/primary node and suppress the trailing
	// background click so it doesn't wipe the selection. A zero-drag alt-click that
	// selected nothing falls through to the normal deselect.
	function finishMarquee() {
		if (!marquee) return;
		updateMarqueeSelection();
		const selected = multiSelectedNodeIds;
		marquee = null;
		if (selected.size === 0) return;
		suppressBackgroundClick = true;
		const primary = Array.from(selected)[selected.size - 1];
		appState.canvasSelectedNodeId = primary;
		selectedEdgeKey = null;
	}

	// pointerup / pointercancel on the editor root.
	function handlePointerUp(e) {
		const wasBackground = activePointers.delete(e.pointerId);
		if (wasBackground) {
			try {
				editorEl?.releasePointerCapture?.(e.pointerId);
			} catch {
				/* ignore */
			}
			if (activePointers.size === 1) {
				// Dropped from a pinch back to one finger: end the pinch and hand the survivor to a
				// fresh single-finger pan so the gesture continues smoothly instead of jumping.
				pinchPrev = null;
				const [remaining] = activePointers.values();
				isPanning = true;
				panStartX = remaining.x - panX;
				panStartY = remaining.y - panY;
				return;
			}
			if (activePointers.size >= 2) return; // still pinching with the other fingers
		}
		// A single-finger gesture (or the last finger of a pinch) ended.
		releasePointer();
		stopAll();
	}

	/** Did the resize gesture `info` leave its node a different size? */
	function resizeChanged(info) {
		if (!info) return false;
		const now = info.noteObj
			? { w: info.noteObj.width, h: info.noteObj.height }
			: plotPreviewSizes[info.nodeId];
		return !!now && (now.w !== info.startW || now.h !== info.startH);
	}

	function stopAll() {
		// Marquee is driven by its own window-level listeners (onMarqueeUp), not by
		// this canvas pointerup — a release over a node/panel never reaches here.
		// Splice-on-port takes priority over splice-on-edge — it expresses a
		// more specific intent ("between this source and ALL its consumers").
		if (dragInfo?.moved && dropTargetPortKey) {
			const draggedNode = allNodes.find((n) => n.id === dragInfo.nodeId);
			const [portNodeId, portName] = dropTargetPortKey.split('|');
			if (draggedNode && portNodeId && portName) {
				if (dropTargetPortDir === 'in') {
					spliceNodeOntoTargetInput(draggedNode, portNodeId, portName);
				} else {
					spliceNodeOntoSourceOutput(draggedNode, portNodeId, portName);
				}
			}
		} else if (dragInfo?.moved && dropTargetEdgeKey) {
			// Splice-on-edge: dropped onto a wire (edge bbox-overlap).
			const draggedNode = allNodes.find((n) => n.id === dragInfo.nodeId);
			const targetEdge = edgeTopology.find((edge) => edgeKeyFor(edge) === dropTargetEdgeKey);
			if (draggedNode && targetEdge) spliceNodeOntoEdge(draggedNode, targetEdge);
		}
		// Group-membership reconciliation runs AFTER the splice check so a
		// node that just spliced onto a wire can still wind up inside a group.
		if (dragInfo?.moved && dragInfo.nodeId) {
			reconcileGroupMembership(dragInfo.nodeId);
			reconcileCompositeMembership(dragInfo.nodeId);
		}
		// A workflow plot resize now only changes the node's own preview box
		// (plotPreviewSizes) — it deliberately does NOT touch the real plot
		// width/height (owned by the workspace view), so there's nothing to commit to
		// plot history here.
		// A moved or resized node is not an operation, so tell the unsaved-changes tracker
		// here, where the user's gesture ends (unsavedChanges.svelte.js, point 3).
		if (dragInfo?.moved || resizeChanged(resizeInfo)) markSessionEdited();
		dropTargetEdgeKey = null;
		dropTargetPortKey = null;
		dropTargetPortDir = null;
		dragHoverGroupId = null;
		dragInfo = null;
		resizeInfo = null;
		isPanning = false;
		// Belt-and-braces: clear any lingering pinch bookkeeping (e.g. after a pointercancel).
		activePointers.clear();
		pinchPrev = null;
		stopEdgePan();
	}

	/**
	 * Splice a 1-in/1-out node into a wire. For AnCiR's column-process model the
	 * actual operation is "move the process to the source column's chain", since
	 * processes are bound to their parent column and the graph connections are
	 * derived from column ordering rather than stored as discrete edges.
	 */
	// --- Dataflow splice helpers (a free process node stays free; we set its
	// input column(s) and create paired producer columns, then reroute the
	// relevant consumers to read through the node). ---
	function _procInputIds(proc) {
		const raw = proc?.args?.inIN;
		if (Array.isArray(raw)) return raw.filter((id) => typeof id === 'number' && id >= 0);
		return typeof raw === 'number' && raw >= 0 ? [raw] : [];
	}
	function _addProcInput(proc, inputColId) {
		const cur = _procInputIds(proc);
		if (!cur.includes(inputColId)) proc.args = { ...proc.args, inIN: [...cur, inputColId] };
	}
	// Remove input column c from a free process + delete its paired producer column.
	// Mirrors the connect path (setOrphanProcessArg + addColumn), so the removal is
	// recorded on history as ONE undoable step. Orphan-process arg writes aren't
	// seen by the paramDiffWatcher (it only watches column / table-process args),
	// so a bare `proc.args = …` here would be invisible to undo — route it through
	// the op layer instead. Falls back to a direct write for a non-orphan process.
	function _removeProcInput(proc, c) {
		if (!proc) return;
		const newInIN = _procInputIds(proc).filter((id) => id !== c);
		const pc = core.data.find(
			(col) =>
				col.producerNodeId === `process_${proc.id}` && (col.producerPort || '') === `out_${c}`
		);
		const isOrphan = (core.orphanProcesses ?? []).some((p) => p.id === proc.id);
		if (isOrphan) {
			const ops = [
				{ kind: 'setOrphanProcessArg', processId: proc.id, key: 'inIN', value: newInIN }
			];
			if (pc) ops.push({ kind: 'removeColumn', id: pc.id });
			mutationService.atomicBatch(ops);
		} else {
			proc.args = { ...proc.args, inIN: newInIN };
			if (pc) removeColumn(pc.id);
		}
	}
	// A splice adds an input to the dragged process, so it obeys the same declared
	// input rules as drawing a wire (core/processInputRules.js). Notifies and returns
	// true when the column is refused.
	function _spliceRefused(proc, inputColId) {
		const refusal = processInputRefusal(proc, inputColId, _procInputIds(proc));
		if (refusal) addNotification(refusal);
		return !!refusal;
	}
	function _ensureProducerColumn(proc, inputColId) {
		const procNodeId = `process_${proc.id}`;
		const port = `out_${inputColId}`;
		let D = core.data.find(
			(c) => c.producerNodeId === procNodeId && (c.producerPort || '') === port
		);
		if (!D) {
			D = new Column({
				type: getColumnById(inputColId)?.type ?? 'number',
				producerNodeId: procNodeId,
				producerPort: port,
				producerArtifactKind: 'column'
			});
			pushObj(D);
		}
		return D;
	}
	// Reroute a downstream process node's input from oldColId → newColId, and
	// re-key its paired producer column (out_old → out_new) so its output stays.
	function _rerouteProcessInput(targetNodeId, oldColId, newColId) {
		const pid = Number(targetNodeId.slice('process_'.length));
		const tproc = (core.orphanProcesses ?? []).find((p) => p.id === pid);
		if (!tproc) return;
		const cur = _procInputIds(tproc);
		const idx = cur.indexOf(oldColId);
		if (idx < 0) return;
		const next = [...cur];
		next[idx] = newColId;
		tproc.args = { ...tproc.args, inIN: next };
		const pc = core.data.find(
			(c) => c.producerNodeId === targetNodeId && (c.producerPort || '') === `out_${oldColId}`
		);
		if (pc) pc.producerPort = `out_${newColId}`;
	}

	// Dataflow splice onto ONE edge: insert the dragged node between the edge's
	// source column and JUST this edge's consumer (other consumers untouched).
	function spliceNodeOntoEdge(draggedNode, edge) {
		if (draggedNode.type !== 'process' || !draggedNode.processObj) return;
		const proc = draggedNode.processObj;
		const sourceColId = resolveOutputColumnId(edge.fromId, edge.fromPort);
		if (sourceColId == null || sourceColId < 0) return;
		if (_spliceRefused(proc, sourceColId)) return;
		_addProcInput(proc, sourceColId);
		const D = _ensureProducerColumn(proc, sourceColId);
		if (
			typeof edge.toId === 'string' &&
			edge.toId.startsWith('process_') &&
			edge.toId !== draggedNode.id
		) {
			_rerouteProcessInput(edge.toId, sourceColId, D.id);
		} else {
			rerouteEdgeConsumer(edge, sourceColId, D.id);
		}
	}

	/**
	 * Swap a single column reference on the edge's consumer (TP arg / plot
	 * data point) from oldColId → newColId, scoped to the specific edge's
	 * port. Other consumers of oldColId — and other refs on the same node
	 * but different ports — are untouched.
	 */
	function rerouteEdgeConsumer(edge, oldColId, newColId) {
		const target = allNodes.find((n) => n.id === edge.toId);
		if (!target) return;

		if (target.type === 'tableprocess' && target.tpObj) {
			const tp = target.tpObj;
			const port = edge.toPort;
			if (!port?.endsWith('IN')) return;
			if (isManyInputPort(target, port)) {
				const arr = Array.isArray(tp.args[port]) ? tp.args[port] : [];
				const idx = arr.indexOf(oldColId);
				if (idx < 0) return;
				const next = [...arr];
				next[idx] = newColId;
				tp.args[port] = next;
			} else if (tp.args[port] === oldColId) {
				tp.args[port] = newColId;
			}
			return;
		}

		if (
			target.type === 'plot' &&
			target.plotObj?.type === 'tableplot' &&
			edge.toPort === 'series'
		) {
			const refs = target.plotObj.plot.columnRefs ?? [];
			const idx = refs.indexOf(oldColId);
			if (idx < 0) return;
			const next = [...refs];
			next[idx] = newColId;
			target.plotObj.plot.columnRefs = next;
			return;
		}

		// Single-input non-x/y plots: swap the column ref on the matching series.
		if (
			target.type === 'plot' &&
			target.plotObj &&
			target.plotObj.type !== 'tableplot' &&
			edge.toPort === 'data'
		) {
			const plot = target.plotObj.plot;
			const defaultInputs = appConsts.plotMap.get(target.plotObj.type)?.defaultInputs ?? [];
			if (!plot?.data || defaultInputs.length !== 1) return;
			const field = defaultInputs[0];
			for (const dp of plot.data) {
				if (dp?.[field]?.refId === oldColId) {
					dp[field].refId = newColId;
					return;
				}
			}
			return;
		}

		// Overlay channel port: swap the one wire when it matches.
		if (isEncodingPortOn(target, edge.toPort)) {
			recordPlotEdit(target.plotObj, () =>
				rerouteEncodingWire(target.plotObj.plot, edge.toPort, oldColId, newColId)
			);
			return;
		}
		if (isOverlayPortOn(target, edge.toPort)) {
			recordPlotEdit(target.plotObj, () =>
				rerouteOverlayWire(target.plotObj.plot, edge.toPort, oldColId, newColId)
			);
			return;
		}

		if (target.type === 'plot' && target.plotObj && target.plotObj.type !== 'tableplot') {
			const plot = target.plotObj.plot;
			if (!plot?.data) return;
			const xMatch = edge.toPort?.match(/^x(\d+)$/);
			const ysMatch = edge.toPort?.match(/^ys(\d+)$/);
			if (!xMatch && !ysMatch) return;
			const groups = groupPlotData(plot.data);
			const setIdx = Number((xMatch ?? ysMatch)[1]) - 1;
			if (setIdx >= groups.length) return;
			const g = groups[setIdx];
			if (xMatch) {
				// Update every data point in this set whose x matches the edge.
				for (const dp of g.dataPoints) {
					if (dp?.x && dp.x.refId === oldColId) dp.x.refId = newColId;
				}
			} else {
				// ys: re-route every data point in this set whose y matches.
				for (const dp of g.dataPoints) {
					if (dp?.y && dp.y.refId === oldColId) dp.y.refId = newColId;
				}
			}
		}
	}

	/**
	 * Drop the dragged node onto a source's OUTPUT port: insert it between that
	 * source column and EVERY consumer of the port (tweak #4). The node reads the
	 * source column and produces a paired output column; all the port's consumers
	 * — ref-based (plots / table-processes / ref columns) AND downstream process
	 * nodes — are rerouted to read through the node. The dragged node stays a free
	 * (orphan) process; nothing moves into a column.
	 */
	function spliceNodeOntoSourceOutput(draggedNode, sourceNodeId, sourcePort) {
		if (draggedNode.type !== 'process' || !draggedNode.processObj) return;
		const proc = draggedNode.processObj;
		const colId = resolveOutputColumnId(sourceNodeId, sourcePort);
		if (colId == null || colId < 0) return;
		if (_spliceRefused(proc, colId)) return;

		_addProcInput(proc, colId);
		const D = _ensureProducerColumn(proc, colId);
		// Reroute ref-based consumers (plots, table-process args, ref columns) of
		// colId → D. The node's own inIN is orphan-process args, untouched, so no
		// cycle.
		replaceColumnRefs(D.id, colId);
		// Reroute downstream process-node consumers (inIN) of colId → D too, so the
		// node truly sits on every edge leaving the port. Skip the dragged node.
		for (const op of [...(core.orphanProcesses ?? [])]) {
			if (op.id === proc.id) continue;
			if (_procInputIds(op).includes(colId)) {
				_rerouteProcessInput(`process_${op.id}`, colId, D.id);
			}
		}
	}

	/**
	 * Drop the dragged node onto a target's INPUT port: insert it between EVERY
	 * source feeding that port and the target (tweak #4, the "enter the node"
	 * case). For each incoming edge at the port, route its source column through
	 * the node and re-point the target's reference to the node's output.
	 */
	function spliceNodeOntoTargetInput(draggedNode, targetNodeId, targetPort) {
		if (draggedNode.type !== 'process' || !draggedNode.processObj) return;
		const proc = draggedNode.processObj;
		const isProcTarget = typeof targetNodeId === 'string' && targetNodeId.startsWith('process_');
		const edges = (edgeTopology ?? []).filter(
			(e) => e.toId === targetNodeId && e.toPort === targetPort && e.fromId !== draggedNode.id
		);
		for (const edge of edges) {
			const c = resolveOutputColumnId(edge.fromId, edge.fromPort);
			if (c == null || c < 0) continue;
			if (_spliceRefused(proc, c)) continue;
			_addProcInput(proc, c);
			const D = _ensureProducerColumn(proc, c);
			if (isProcTarget) {
				_rerouteProcessInput(targetNodeId, c, D.id);
			} else {
				rerouteEdgeConsumer(edge, c, D.id);
			}
		}
	}

	function handleNodeAction(node, e = null) {
		const additive = !!(e && (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey));

		// Selecting a node clears any edge selection regardless of mode.
		selectedEdgeKey = null;

		if (additive) {
			// Additive: toggle this node in the multi-select set without
			// touching focus on the others. The focused id moves to whichever
			// node was just acted on so the ControlPanel reflects it.
			toggleMultiSelect(node.id);
			appState.canvasSelectedNodeId = node.id;
		} else {
			// Plain click: replace selection with just this node. We do NOT
			// toggle off on a second click on the same node — that interferes
			// with double-click expansion (the second click would deselect
			// before dblclick fires, leaving an expanded-but-unselected node).
			// To deselect, click the background or press Escape.
			appState.canvasSelectedNodeId = node.id;
			multiSelectedNodeIds = new Set([node.id]);
		}

		// Inline expansion is now decoupled from selection — toggle it only on
		// double-click (see handleNodeDblClick). Single-click never expands.

		if (node.type === 'plot') {
			// Synthesise a minimal event-like object for selectPlot (needs altKey)
			selectPlot({ altKey: additive }, node.refId);
		} else if (node.type === 'data' && !additive) {
			appState.currentTab = 'data';
			appState.showDisplayPanel = true;
		}
	}

	/**
	 * Enter or Space on a focused node card (not on a port, button or field inside it): the
	 * click's path selects the node, and on a node that is already selected the double-click's
	 * path opens it in the control panel. The cards are focusable groups (WorkflowNode,
	 * TableProcessNode, CompactNode), so this is how a keyboard user reaches a node's settings.
	 */
	function handleNodeCardKey(e, node, isSelected) {
		// The card is the wrapper's own child; a key inside it (a port, a button) is not the card's.
		const card = e.target?.parentElement === e.currentTarget ? e.target : null;
		const action = nodeCardKeyAction(e, card, isSelected && multiSelectedNodeIds.size <= 1);
		if (!action) return;
		e.preventDefault();
		e.stopPropagation();
		if (action === 'open') handleNodeDblClick(node);
		else handleNodeAction(node, e);
	}

	/** Double-click opens the side Control Panel for the node (consistent with the
	 *  worksheet's double-click behaviour). Single-click only selects; the in-node
	 *  inline editor is toggled separately by the header arrow. */
	function handleNodeDblClick(node) {
		appState.canvasSelectedNodeId = node.id;
		multiSelectedNodeIds = new Set([node.id]);
		appState.showControlPanel = true;
	}

	/** Toggle a node between Compact (square) and Detailed (full view: table /
	 *  editor / group rows). Driven by the hover toggle button on the card.
	 *  Groups persist this on their own `collapsed` flag; other squared kinds use
	 *  collapsedNodeIds (default expanded), persisted via core.nodeLayout. */
	function handleNodeToggleExpand(node) {
		// The collapsed state is saved with the session (core.nodeLayout, or the group's or
		// composite's own flag) and is not an operation, so each branch that changes it tells
		// the unsaved-changes tracker.
		if (node.type === 'group') {
			if (node.groupObj) {
				node.groupObj.collapsed = !node.groupObj.collapsed;
				markSessionEdited();
			}
			return;
		}
		if (node.type === 'composite') {
			if (node.compositeObj) {
				node.compositeObj.collapsed = !node.compositeObj.collapsed;
				markSessionEdited();
			}
			return;
		}
		if (!SQUARED_KINDS.has(node.type)) return;
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- fresh copy assigned wholesale back to the $state holder collapsedNodeIds; the reassignment is what drives reactivity
		const next = new Set(collapsedNodeIds);
		if (next.has(node.id))
			next.delete(node.id); // currently collapsed → expand
		else next.add(node.id); // currently expanded → collapse
		collapsedNodeIds = next;
		markSessionEdited();
	}

	function toggleMultiSelect(id) {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- fresh copy assigned wholesale back to the $state holder multiSelectedNodeIds; the reassignment is what drives reactivity
		const next = new Set(multiSelectedNodeIds);
		if (next.has(id)) next.delete(id);
		else next.add(id);
		multiSelectedNodeIds = next;
	}

	function handleBackgroundClick(e) {
		// A marquee drag ends with a background click; don't let it wipe the
		// selection the marquee just made.
		if (suppressBackgroundClick) {
			suppressBackgroundClick = false;
			return;
		}
		// A click that lands on a port dot bubbles here too. It's a wire gesture
		// (click-to-start / click-to-drop), not a background click — ignore it so
		// the pending wire survives and the selection isn't cleared.
		if (e?.target?.closest?.('.port-dot')) return;
		// The + menu sits inside the canvas, so a click on one of its entries bubbles here
		// after the entry has added its node and selected it. That is not a click on the
		// background: clearing the selection left every palette add unselected.
		if (e?.target?.closest?.('.np-trigger, .np-menu, .palette-menu')) return;
		deselectAllPlots();
		appState.canvasSelectedNodeId = null;
		multiSelectedNodeIds = new Set();
		selectedEdgeKey = null;
		pendingConnection = null;
	}

	function clearSelection() {
		deselectAllPlots();
		// Note: collapse state is intentionally NOT reset here — it's a persistent,
		// per-node property now (saved with the session), not tied to selection.
		appState.canvasSelectedNodeId = null;
		multiSelectedNodeIds = new Set();
		selectedEdgeKey = null;
		pendingConnection = null;
	}

	/**
	 * Granular per-wire delete. Removes only the (fromId → toPort) connection,
	 * not every wire on the port. For chain-implied connections (data→firstProcess,
	 * tp→its-output-column) we no-op rather than tear out the surrounding node.
	 */
	// One undo step, for the same reason as disconnectInputPort (ROB-4).
	function removeEdge(edge) {
		return mutationService.record(() => _removeEdge(edge));
	}
	function _removeEdge(edge) {
		const target = allNodes.find((n) => n.id === edge.toId);
		if (!target) return;

		// Edge into a free process node's input: drop just that one input column
		// (and its paired producer column). The process stays free.
		if (target.type === 'process' && target.processObj) {
			const c = resolveOutputColumnId(edge.fromId, edge.fromPort);
			if (c != null && c >= 0) _removeProcInput(target.processObj, c);
			return;
		}

		// Column Set bundle edge: drop the link to the source Column Set node from
		// the consumer (no colId is involved).
		const fromNode = allNodes.find((n) => n.id === edge.fromId);
		if (fromNode && isColumnSetOutput(fromNode, edge.fromPort)) {
			const cid = fromNode.tpObj?.id;
			if (target.type === 'tableprocess' && target.tpObj) {
				detachColumnSetFromTP(target.tpObj, cid);
			} else if (target.type === 'plot' && target.plotObj) {
				detachColumnSetFromPlot(target.plotObj, cid);
			}
			return;
		}

		const colId = resolveOutputColumnId(edge.fromId, edge.fromPort);
		if (colId == null || colId < 0) return;

		if (target.type === 'tableprocess' && target.tpObj) {
			const tp = target.tpObj;
			const port = edge.toPort;
			if (!port?.endsWith('IN')) return;
			if (isManyInputPort(target, port)) {
				const arr = Array.isArray(tp.args[port]) ? tp.args[port] : [];
				tp.args[port] = arr.filter((id) => id !== colId);
			} else if (tp.args[port] === colId) {
				tp.args[port] = -1;
			}
			// Deleting ONE wire is a separate path from clearing a whole port
			// (disconnectInputPort), and it has the same obligation: the per-input output
			// columns describing the input that just went are now orphaned. Missing this
			// is why v70.5 did not fix the reported case — that commit covered the
			// clear-the-port path and the delete-the-column path, but a single wire comes
			// through here.
			reconcileOutputs(tp, removeColumn);
			return;
		}

		// Plot wires mutate plot.plot directly; route every branch through
		// recordPlotEdit so the removal lands on the undo stack as one step,
		// mirroring the connect path (connectColumnToInput).
		if (
			target.type === 'plot' &&
			target.plotObj?.type === 'tableplot' &&
			edge.toPort === 'series'
		) {
			recordPlotEdit(target.plotObj, () => {
				target.plotObj.plot.columnRefs = (target.plotObj.plot.columnRefs ?? []).filter(
					(id) => id !== colId
				);
			});
			return;
		}

		// Single-input non-x/y plots: removing one wire on `data` drops the
		// matching series (the datum whose input column refs this colId).
		if (
			target.type === 'plot' &&
			target.plotObj &&
			target.plotObj.type !== 'tableplot' &&
			edge.toPort === 'data'
		) {
			recordPlotEdit(target.plotObj, () => {
				const plot = target.plotObj.plot;
				const defaultInputs = appConsts.plotMap.get(target.plotObj.type)?.defaultInputs ?? [];
				if (!plot?.data || defaultInputs.length !== 1) return;
				const field = defaultInputs[0];
				const idx = plot.data.findIndex((dp) => dp?.[field]?.refId === colId);
				if (idx < 0) return;
				plot.data = plot.data.filter((_, i) => i !== idx);
			});
			return;
		}

		// Overlay channel port: deleting the wire drops that one column.
		if (isEncodingPortOn(target, edge.toPort)) {
			recordPlotEdit(target.plotObj, () =>
				removeEncodingWire(target.plotObj.plot, edge.toPort, colId)
			);
			return;
		}
		if (isOverlayPortOn(target, edge.toPort)) {
			recordPlotEdit(target.plotObj, () =>
				removeOverlayWire(target.plotObj.plot, edge.toPort, colId)
			);
			return;
		}

		if (target.type === 'plot' && target.plotObj && target.plotObj.type !== 'tableplot') {
			recordPlotEdit(target.plotObj, () => {
				const plot = target.plotObj.plot;
				if (!plot?.data) return;
				const xMatch = edge.toPort?.match(/^x(\d+)$/);
				const ysMatch = edge.toPort?.match(/^ys(\d+)$/);
				if (!xMatch && !ysMatch) return;

				const groups = groupPlotData(plot.data);
				const setIdx = Number((xMatch ?? ysMatch)[1]) - 1;
				if (setIdx >= groups.length) return;
				const g = groups[setIdx];

				if (xMatch) {
					// Edge for the set's shared x: clear x.refId on every data point
					// in this group so the set becomes "orphaned" (next derive groups
					// them under xRefId = -1). Mutate in place to preserve the
					// ColumnClass prototype (see connect path).
					if (g.xRefId === colId) {
						for (const dp of g.dataPoints) {
							if (dp?.x) dp.x.refId = -1;
						}
					}
					return;
				}

				// ysMatch: drop the data point whose y matches. If it's the last y
				// sharing this set's x, keep the data point as an x-seed (y = -1) so the
				// set's x wire survives and a re-added y re-uses the slot; otherwise
				// remove the data point outright.
				const idx = g.dataPoints.findIndex((dp) => dp?.y?.refId === colId);
				if (idx < 0) return;
				const removedDp = g.dataPoints[idx];
				const otherValidY = g.dataPoints.some(
					(dp) => dp !== removedDp && (dp?.y?.refId ?? -1) >= 0
				);
				if (!otherValidY && (g.xRefId ?? -1) >= 0 && removedDp.y) {
					removedDp.y.refId = -1;
				} else {
					plot.data = plot.data.filter((dp) => dp !== removedDp);
				}
			});
		}
	}

	// Every node kind deletes as one undo step that restores it with its ids, outputs and
	// wiring (ROB-3 / UI-2).
	function removeNode(node) {
		return mutationService.record(() => _removeNode(node));
	}
	function _removeNode(node) {
		if (!node) return;
		if (node.type === 'data') {
			mutationService.removeColumn(node.refId);
			return;
		}
		if (node.type === 'process') {
			const parent = core.data.find((c) => (c.processes ?? []).some((p) => p.id === node.refId));
			if (parent) {
				mutationService.removeProcess(parent.id, node.refId);
			} else if (core.orphanProcesses.some((p) => p.id === node.refId)) {
				// Free process: bridge + remove (shared with the Data panel's delete).
				deleteOperationNode(node);
			}
			return;
		}
		if (node.type === 'tableprocess' && node.tpObj) {
			deleteOperationNode(node);
			return;
		}
		if (node.type === 'plot' && node.refId != null) {
			mutationService.removePlot(node.refId);
			return;
		}
		if (node.type === 'note' && node.refId != null) {
			removeNote(node.refId);
			return;
		}
		if (node.type === 'group' && node.refId != null) {
			// Deleting a data node deletes its data (ungrouping, which keeps the columns, is the
			// group's own Ungroup button).
			mutationService.deleteGroupWithData(node.refId);
		}
	}

	// Per-node delete button (canvas). Shows the shared "Are you sure?" modal, then
	// removes via the same removeNode() the Delete key uses. Mirrors the worksheet's
	// delete-plot button (which also confirms before removing).
	function confirmDeleteNode(node) {
		if (!node) return;
		const name = node.label?.trim() || 'this node';
		const n = node.type === 'group' ? (node.groupObj?.sourceColumnIds?.length ?? 0) : 0;
		appState.AYStext =
			node.type === 'group'
				? `Delete ${name} and its ${n === 1 ? 'column' : `${n} columns`}? Anything wired to ${n === 1 ? 'it' : 'them'} loses its input. You can undo this.`
				: `Are you sure you want to remove ${name}?`;
		appState.AYSoptions = ['Yes', 'No'];
		appState.AYScallback = (option) => {
			if (option !== 'Yes') return;
			removeNode(node);
			if (appState.canvasSelectedNodeId === node.id) appState.canvasSelectedNodeId = null;
			if (multiSelectedNodeIds.has(node.id)) {
				// eslint-disable-next-line svelte/prefer-svelte-reactivity -- fresh copy assigned wholesale back to the $state holder multiSelectedNodeIds; the reassignment is what drives reactivity
				const next = new Set(multiSelectedNodeIds);
				next.delete(node.id);
				multiSelectedNodeIds = next;
			}
		};
		appState.showAYSModal = true;
	}

	// A multi-node delete is ONE undo step (nested records fold into this one).
	function deleteSelection() {
		return mutationService.record(() => _deleteSelection());
	}
	function _deleteSelection() {
		if (selectedEdgeKey) {
			const edge = edgeTopology.find((e) => edgeKeyFor(e) === selectedEdgeKey);
			if (edge) removeEdge(edge);
			selectedEdgeKey = null;
			return;
		}
		const targets =
			multiSelectedNodeIds.size > 1
				? Array.from(multiSelectedNodeIds)
				: appState.canvasSelectedNodeId
					? [appState.canvasSelectedNodeId]
					: [];
		if (targets.length === 0) return;
		for (const id of targets) {
			const node = allNodes.find((n) => n.id === id);
			if (node) removeNode(node);
		}
		appState.canvasSelectedNodeId = null;
		multiSelectedNodeIds = new Set();
		// Deleted nodes auto-prune from collapsedNodeIds via the effect above;
		// surviving nodes keep their collapse state.
	}

	// --- Clipboard for copy/paste ---
	// Each entry: { type, payload } where payload is whatever the corresponding
	// paste branch needs to recreate the node. Module-scoped (per workflow
	// instance) so it survives ControlPanel re-renders.
	let _clipboard = [];
	// Handshake between the Cmd+V keydown and the browser's `paste` event: the keydown bumps
	// the sequence, the paste handler stamps it, and the keydown's fallback timer only fires
	// when the stamp never arrived. A counter rather than a timestamp so a slow frame can't
	// make a handled paste look unhandled.
	let _pasteKeySeq = 0;
	let _pasteHandledSeq = -1;
	// Which copy the SYSTEM clipboard currently represents.
	//
	// A copy that produces no config entries — a data column, or a group carrying columns —
	// writes nothing to the system clipboard, so the envelope from some EARLIER copy is still
	// sitting there. Without this the next paste would find that stale envelope and paste the
	// last config node instead of what was just copied. Comparing generations makes "the most
	// recent copy in THIS tab" win over a system clipboard this tab did not just write.
	let _copySeq = 0;
	let _envelopeSeq = -1;

	// Dev-only diagnostic. Vite statically replaces import.meta.env.DEV with
	// `false` in production builds, so this whole helper is dropped from the
	// shipped bundle. Use for copy/paste/keydown tracing.
	const DEV = !!import.meta.env?.DEV;
	function _dbg(...args) {
		if (DEV) console.log('[canvas]', ...args);
	}

	/** Wipe every user-drawable column-ref input from a TP args object so the
	 *  pasted node lands without any of its previous incoming wires. Also
	 *  resets args.out values to -1 so the TP constructor allocates fresh
	 *  output columns (otherwise the new TP would alias the original's
	 *  output column ids — instant collision). */
	function clearTPInputsAndOutputs(args, nodeSpec) {
		const out = { ...(args ?? {}) };
		for (const inp of nodeSpec?.inputs ?? []) {
			if (!inp?.name) continue;
			out[inp.name] = inp.cardinality === 'many' ? [] : -1;
		}
		// Defensive fallback: any remaining key ending in 'IN' is also an
		// input port (matches the existing disconnectInputPort heuristic).
		for (const key of Object.keys(out)) {
			if (key.endsWith('IN')) {
				out[key] = Array.isArray(out[key]) ? [] : -1;
			}
		}
		if (out.out && typeof out.out === 'object') {
			const freshOut = {};
			for (const key of Object.keys(out.out)) freshOut[key] = -1;
			out.out = freshOut;
		}
		return out;
	}

	/** Safely deep-clone Svelte $state-backed values via JSON, dropping any
	 *  functions. structuredClone can throw on $state proxies in some Svelte 5
	 *  versions, which would silently abort copy and leave the clipboard
	 *  empty. JSON cloning matches what operations.js uses internally. */
	function jsonClone(value) {
		try {
			return JSON.parse(
				JSON.stringify(value ?? null, (_k, v) => (typeof v === 'function' ? undefined : v))
			);
		} catch (err) {
			console.warn('[canvas copy] failed to clone value:', err);
			return null;
		}
	}

	/** Build a clipboard entry from one canvas node. Returns null when the
	 *  node type can't be sensibly copied (e.g. TP-output data columns). */
	function snapshotNode(node) {
		const pos = stablePositions[node.id] ?? defaultPositions.positions[node.id] ?? { x: 80, y: 80 };
		const base = { id: node.id, pos: { x: pos.x, y: pos.y } };
		if (node.type === 'process' && node.processObj) {
			// Snapshot only the process type + args. Pasting always spawns an
			// orphan (unconnected) so we don't need the original parent column
			// id; the user wires the pasted node to whichever column they like.
			return {
				...base,
				type: 'process',
				processType: node.processObj.name,
				args: jsonClone(node.processObj.args ?? {}) ?? {}
			};
		}
		if (node.type === 'tableprocess' && node.tpObj) {
			const cloned = jsonClone(node.tpObj.args ?? {}) ?? {};
			return {
				...base,
				type: 'tableprocess',
				tpType: node.tpObj.name ?? node.tpName,
				args: clearTPInputsAndOutputs(cloned, node.nodeSpec)
			};
		}
		if (node.type === 'plot' && node.plotObj) {
			const snapshot =
				typeof node.plotObj.toJSON === 'function' ? node.plotObj.toJSON() : { ...node.plotObj };
			const cloned = jsonClone(snapshot);
			if (!cloned) return null;
			delete cloned.id;
			delete cloned.selected;
			return { ...base, type: 'plot', plotData: clearPlotInputs(cloned) };
		}
		if (node.type === 'note' && node.noteObj) {
			return { ...base, type: 'note', text: node.noteObj.text ?? '' };
		}
		if (node.type === 'group' && node.groupObj) {
			// A group is its contents. Copying one and getting an empty box back was the
			// surprising part — the columns it had absorbed are what the user means by "this
			// group". Carry them, which also makes a group with members a DATA-carrying node,
			// so it stays in this tab like a bare data column does.
			const columns = (node.groupObj.sourceColumnIds ?? [])
				.map((cid) => snapshotColumnById(cid, { rename: false }))
				.filter(Boolean);
			return {
				...base,
				type: 'group',
				name: node.groupObj.name,
				width: node.groupObj.width,
				height: node.groupObj.height,
				columns
			};
		}
		if (node.type === 'data' && node.refId != null) {
			const columnData = snapshotColumnById(node.refId, { rename: true });
			if (!columnData) return null;
			return { ...base, type: 'data', columnData };
		}
		return null;
	}

	/** Clone one column for the clipboard, or null when it must not be copied.
	 *  `rename` appends " copy" — wanted for a standalone paste, but not for the members of a
	 *  copied group, where the point is that the group comes back looking the same. */
	function snapshotColumnById(colId, { rename = true } = {}) {
		// Skip TP-output columns — those are derived; copying them as standalone
		// columns would orphan the data from its producer.
		const col = core.data.find((c) => c.id === colId);
		if (!col || typeof col.toJSON !== 'function') return null;
		const isTPOutput = (core.tableProcesses ?? []).some((tp) =>
			Object.values(tp.args?.out ?? {}).some((cid) => cid === col.id)
		);
		if (isTPOutput) return null;
		const cloned = jsonClone(col.toJSON());
		if (!cloned) return null;
		delete cloned.id;
		// Strip processes so the cloned column starts as a plain data carrier; the source
		// column's processes carry stale ids that would collide on import.
		cloned.processes = [];
		if (rename) cloned.name = `${cloned.name ?? 'column'} copy`;
		return cloned;
	}

	function copySelection() {
		const ids =
			multiSelectedNodeIds.size > 0
				? Array.from(multiSelectedNodeIds)
				: appState.canvasSelectedNodeId
					? [appState.canvasSelectedNodeId]
					: [];
		_dbg('copy: selection ids =', ids);
		if (ids.length === 0) {
			_dbg('copy: nothing selected; aborting');
			return;
		}
		const snapshots = [];
		const skipped = [];
		for (const id of ids) {
			const node = allNodes.find((n) => n.id === id);
			if (!node) {
				_dbg('copy: id not in allNodes:', id);
				continue;
			}
			const snap = snapshotNode(node);
			if (snap) {
				_dbg('copy: snapshot for', id, '→', snap);
				snapshots.push(snap);
			} else {
				_dbg('copy: snapshotNode returned null for', id, '(type:', node.type + ')');
				skipped.push(`${node.id} (${node.type})`);
			}
		}
		if (snapshots.length > 0) {
			_clipboard = snapshots;
			_dbg('copy: clipboard now holds', _clipboard.length, 'entries');
			if (skipped.length > 0) {
				console.warn('[canvas copy] some nodes skipped (not copyable):', skipped);
			}
			// Config nodes also go to the SYSTEM clipboard, which is what lets them be pasted
			// into another tab. Data columns deliberately do not travel (see core/nodeClipboard.js),
			// so say that plainly at the moment of copying rather than letting the user discover
			// it as an empty column in the other tab.
			const { config, local } = partitionEntries(snapshots);
			const envelope = encodeEnvelope(snapshots);
			const seq = ++_copySeq;
			writeToSystemClipboard(envelope).then((wrote) => {
				// Only claim the system clipboard when this copy actually wrote to it.
				if (wrote) _envelopeSeq = seq;
				const n = (arr) => `${arr.length} node${arr.length === 1 ? '' : 's'}`;
				if (local.length > 0) {
					addNotification(
						`Copied ${n(snapshots)}. ${local.length} data column${local.length === 1 ? '' : 's'} ` +
							`can only be pasted in this tab; data does not travel between tabs.`,
						'warning'
					);
				} else if (wrote && config.length > 0) {
					addNotification(`Copied ${n(config)}. You can paste into another AnCiR tab.`, 'info');
				} else {
					addNotification(`Copied ${n(snapshots)}. Paste in this tab.`, 'info');
				}
			});
		} else {
			console.warn(
				'[canvas copy] nothing copyable in selection (TP-output data columns are skipped)'
			);
		}
	}

	function pasteClipboard() {
		_dbg('paste: invoked. clipboard length =', _clipboard.length);
		if (!_clipboard.length) {
			console.warn('[canvas paste] clipboard is empty; nothing to paste');
			return;
		}
		pasteEntries(_clipboard);
	}

	/**
	 * The real `paste` event, which is the only way to read the system clipboard without a
	 * permission prompt. Anything that is not an AnCiR envelope falls through to this tab's own
	 * snapshots, so ordinary same-tab paste behaves exactly as before.
	 */
	function handlePaste(e) {
		// Never hijack a paste aimed at a text field inside an expanded node panel.
		if (isEditableTarget(e.target)) return;
		_pasteHandledSeq = _pasteKeySeq; // claim this keystroke from the keydown fallback
		const text = e.clipboardData?.getData('text/plain') ?? '';
		const parsed = parseEnvelope(text);
		// This tab copied something the system clipboard could not carry, so whatever envelope
		// is on the clipboard predates that copy. Honour the more recent local intent.
		if (_copySeq !== _envelopeSeq && _clipboard.length > 0) {
			_dbg('paste: local copy is newer than the system clipboard; using this tab’s snapshots');
			e.preventDefault();
			pasteClipboard();
			return;
		}
		if (parsed === null) {
			// Not ours. Use whatever this tab copied, if anything.
			if (_clipboard.length > 0) {
				e.preventDefault();
				pasteClipboard();
			}
			return;
		}
		e.preventDefault();
		if (!parsed.ok) {
			addNotification(parsed.reason, 'warning');
			return;
		}
		_dbg('paste: envelope from another tab,', parsed.entries.length, 'entries');
		pasteEntries(parsed.entries);
	}

	/** Create nodes from clipboard entries — either this tab's own snapshots or an envelope
	 *  pasted from another tab. Both are the same shape by construction. */
	// A pasted column gets its OWN stored series. The clipboard snapshot carries the original's
	// rawData key, so the copy used to read the original's series, and deleting the original
	// (which frees that key) emptied the copy (review ROB-16).
	function addPastedColumn(columnData) {
		const key = columnData?.data;
		const raw = key != null ? core.rawData.get(key) : undefined;
		const col = mutationService.addColumn(columnData);
		if (!col || raw === undefined || col.refId != null) return col;
		let copy = raw;
		try {
			copy =
				Array.isArray(raw) || ArrayBuffer.isView(raw)
					? raw.slice()
					: raw && typeof raw === 'object'
						? structuredClone(raw)
						: raw;
		} catch {
			copy = raw;
		}
		core.rawData.set(col.id, copy);
		col.data = col.id;
		return col;
	}

	// A paste is one undo step however many nodes it creates.
	function pasteEntries(entries) {
		return mutationService.record(() => _pasteEntries(entries));
	}
	function _pasteEntries(entries) {
		// Workspace (worksheet) spots for pasted plots and notes: just off the original's.
		const PASTE_OFFSET = 40;
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local id set built inside pasteEntries and assigned wholesale to the $state holder afterwards
		const newIds = new Set();
		for (const entry of entries) {
			// On the canvas the pasted nodes keep their copied layout, then move as one block
			// to a free spot (placeBlock below), like any new node.
			const canvasPos = { x: entry.pos?.x ?? 80, y: entry.pos?.y ?? 80 };
			const newPos = {
				x: (entry.pos?.x ?? 80) + PASTE_OFFSET,
				y: (entry.pos?.y ?? 80) + PASTE_OFFSET
			};
			let newCanvasId = null;
			_dbg('paste: entry', entry.type, 'target pos', newPos, 'entry =', entry);
			try {
				if (entry.type === 'process') {
					// Spawn as orphan so the pasted process lands with no
					// chain edges. The user wires it to a column afterwards.
					const proc = createOrphanProcess(entry.processType, entry.args ?? {});
					_dbg('paste: createOrphanProcess →', proc?.id ?? null);
					if (proc) newCanvasId = `process_${proc.id}`;
				} else if (entry.type === 'tableprocess') {
					const tp = mutationService.addFreeTableProcess(entry.tpType, entry.args);
					_dbg('paste: addFreeTableProcess →', tp?.id ?? null);
					if (tp) newCanvasId = `tableprocess_${tp.id}`;
				} else if (entry.type === 'plot') {
					const seed = { ...clearPlotInputs(entry.plotData), x: newPos.x, y: newPos.y };
					const plot = mutationService.addPlot(seed);
					_dbg('paste: addPlot →', plot?.id ?? null);
					if (plot) newCanvasId = `plot_${plot.id}`;
				} else if (entry.type === 'note') {
					const id = createNote({ x: newPos.x, y: newPos.y, text: entry.text });
					_dbg('paste: createNote →', id);
					newCanvasId = id;
				} else if (entry.type === 'group') {
					const id = createGroup({ ...canvasPos, name: `${entry.name} copy` });
					const g = core.groups.find((gg) => gg.id === id);
					if (g) {
						if (entry.width) g.width = entry.width;
						if (entry.height) g.height = entry.height;
						// Recreate the absorbed columns and re-absorb them, so the pasted group
						// arrives with its contents rather than as an empty box.
						for (const columnData of entry.columns ?? []) {
							const col = addPastedColumn(columnData);
							if (col) g.sourceColumnIds.push(col.id);
						}
					}
					_dbg('paste: createGroup →', id, 'with', entry.columns?.length ?? 0, 'columns');
					newCanvasId = id;
				} else if (entry.type === 'data') {
					const col = addPastedColumn(entry.columnData);
					_dbg('paste: addColumn →', col?.id ?? null);
					if (col) newCanvasId = `data_${col.id}`;
				} else {
					_dbg('paste: unknown entry type', entry.type);
				}
			} catch (err) {
				console.warn('[canvas paste] entry failed:', entry?.type, err);
			}
			if (newCanvasId) {
				newIds.add(newCanvasId);
				// Pin it (keeping the copied layout) so the new-node effect leaves it to the
				// block placement below.
				stablePositions[newCanvasId] = { ...canvasPos };
				_dbg('paste: pinned position for', newCanvasId, '@', canvasPos);
			}
		}
		if (newIds.size === 0) {
			console.warn(
				'[canvas paste] nothing created. Clipboard entries:',
				entries.map((e) => e.type)
			);
			// A node type the SOURCE build had and this one does not is the likely cause, and it is
			// worth naming rather than leaving the paste to look like it did nothing.
			addNotification(
				`Nothing could be pasted (${entries.map((e) => e.tpType ?? e.processType ?? e.type).join(', ')}).`,
				'warning'
			);
			return;
		}
		// Once drawn (so the block is measured at its real size), to a free spot in the view.
		const pasted = [...newIds];
		tick().then(() => placeBlock(pasted));
		// Focus the newly pasted set so the user sees what landed.
		multiSelectedNodeIds = newIds;
		appState.canvasSelectedNodeId = newIds.values().next().value;
		_dbg('paste: done. created', newIds.size, 'nodes, focused', appState.canvasSelectedNodeId);
	}

	// --- Composite (combine / uncombine) ---
	const COMPOSABLE = (id) => id?.startsWith('process_') || id?.startsWith('tableprocess_');

	// Selection-shape info that drives the toolbar combine/uncombine buttons.
	const compositeSelection = $derived.by(() => {
		const sel = [...multiSelectedNodeIds];
		const ops = sel.filter(COMPOSABLE);
		const comps = sel.filter((id) => id?.startsWith('composite_'));
		return {
			// Combine when there are >=2 composable items total: >=2 ops (new
			// composite), 1 composite + ops (add to it), or >=2 composites
			// (nest into a parent). A lone composite (1 comp, 0 ops) can't combine.
			canCombine: ops.length + comps.length >= 2,
			canUncombine: comps.length >= 1 || !!appState.canvasSelectedNodeId?.startsWith('composite_')
		};
	});

	// Combining is one undo step (uncombine is recorded by removeComposite).
	function combineSelection() {
		return mutationService.record(() => _combineSelection());
	}
	function _combineSelection() {
		const sel = [...multiSelectedNodeIds];
		const ops = sel.filter(COMPOSABLE);
		const comps = sel.filter((id) => id?.startsWith('composite_'));
		// Add to an existing composite: exactly one composite + one or more ops.
		if (comps.length === 1 && ops.length >= 1) {
			addToComposite(comps[0], ops);
			return;
		}
		// New composite. Members may include other composites (→ nesting).
		const members = [...ops, ...comps];
		if (members.length < 2) {
			addNotification('Select at least two nodes (analyses or composites) to combine.');
			return;
		}
		// Interface is over the flattened LEAF operation nodes (nested composites
		// expanded). Persist leaf + child-composite positions before they hide.
		const leaves = flattenMembers(members, core.composites);
		persistPositions([...leaves, ...comps]);
		const iface = computeInterface(new Set(leaves), processGraph.rawConnections ?? []);
		const ps = members
			.map((id) => stablePositions[id] ?? defaultPositions.positions[id])
			.filter(Boolean);
		const cx = ps.length ? Math.round(ps.reduce((s, p) => s + p.x, 0) / ps.length) : 80;
		const cy = ps.length ? Math.round(ps.reduce((s, p) => s + p.y, 0) / ps.length) : 80;
		const cid = createComposite({
			memberIds: members,
			interface: iface,
			x: cx,
			y: cy,
			name: 'Composite'
		});
		stablePositions[cid] = { x: cx, y: cy };
		appState.canvasSelectedNodeId = cid;
		multiSelectedNodeIds = new Set([cid]);
	}

	// Add operation nodes to an existing composite and recompute its interface
	// from the true (un-rerouted) member edges. Only operation nodes can join.
	// Give each node an explicit stablePositions entry so it persists even while
	// hidden inside a composite (and can be dragged with it). Reads the live
	// rendered position from the DOM (offsetLeft/Top are canvas coords, since
	// wrappers are absolutely positioned within canvas-inner) — reliable while
	// the member is still visible at combine time, where defaultPositions can lag.
	function persistPositions(ids) {
		for (const id of ids) {
			if (stablePositions[id]) continue;
			const el = document.querySelector(`[data-node-id="${CSS.escape(id)}"]`);
			if (el) {
				stablePositions[id] = { x: el.offsetLeft, y: el.offsetTop };
			} else {
				const p = defaultPositions.positions[id];
				if (p) stablePositions[id] = { x: p.x, y: p.y };
			}
		}
	}

	function addToComposite(compositeId, opIds, { select = true } = {}) {
		const comp = core.composites.find((c) => c.id === compositeId);
		if (!comp) return;
		const toAdd = opIds.filter((id) => COMPOSABLE(id) && !comp.memberIds.includes(id));
		if (!toAdd.length) return;
		persistPositions(toAdd);
		comp.memberIds = [...comp.memberIds, ...toAdd];
		comp.interface = computeInterface(
			new Set(flattenMembers(comp.memberIds, core.composites)),
			processGraph.rawConnections ?? []
		);
		if (select) {
			appState.canvasSelectedNodeId = compositeId;
			multiSelectedNodeIds = new Set([compositeId]);
		}
	}

	// After an explicit splice, absorb the spliced operation node into a composite
	// IFF it is now fully internal to one composite (every neighbour is a member of
	// the same composite). Touching anything external / a 2nd composite → skip.
	function reconcileCompositeMembership(nodeId) {
		if (!COMPOSABLE(nodeId)) return;
		if (core.composites.some((c) => c.memberIds.includes(nodeId))) return;
		const conns = processGraph.rawConnections ?? [];
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local neighbour set built and consumed inside this function; never read reactively
		const neighbours = new Set();
		for (const c of conns) {
			if (c.fromId === nodeId) neighbours.add(c.toId);
			else if (c.toId === nodeId) neighbours.add(c.fromId);
		}
		if (!neighbours.size) return;
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local id lookup built and consumed inside this function; never read reactively
		const memberToComp = new Map();
		for (const comp of core.composites)
			for (const m of comp.memberIds) memberToComp.set(m, comp.id);
		let target = null;
		for (const nb of neighbours) {
			const cid = memberToComp.get(nb);
			if (!cid) return; // external neighbour — not fully internal
			if (target && target !== cid) return; // bridges two composites
			target = cid;
		}
		if (target) addToComposite(target, [nodeId], { select: false });
	}

	/**
	 * Break a composite apart. Its members come back where they were when it was made, but
	 * nodes added since may sit there now (they kept clear of the composite's own, smaller
	 * box): a member that lands on another node moves the whole set, as a block, to a free
	 * spot by the placement rule (placeBlock), so uncombining never stacks nodes.
	 */
	function uncombineComposite(id) {
		const members = core.composites.find((c) => c.id === id)?.memberIds ?? [];
		removeComposite(id);
		tick().then(() => {
			const set = new Set(members);
			const boxes = drawnNodeBoxes();
			const block = boxes.filter((b) => set.has(b.id));
			const rest = boxes.filter((b) => !set.has(b.id));
			if (block.some((b) => rest.some((o) => boxesTouch(b, o)))) placeBlock(members);
		});
	}

	function uncombineSelection() {
		const composites = [...multiSelectedNodeIds].filter((id) => id?.startsWith('composite_'));
		const target =
			composites[0] ??
			(appState.canvasSelectedNodeId?.startsWith('composite_')
				? appState.canvasSelectedNodeId
				: null);
		if (!target) {
			addNotification('Select a composite to uncombine.');
			return;
		}
		uncombineComposite(target);
		appState.canvasSelectedNodeId = null;
		multiSelectedNodeIds = new Set();
	}

	// --- Keyboard wiring (UI-25; keyboardWiring.js has the key table) ---

	/** The port dot an element is (data-node-id / data-port-name / data-port-dir), or null. */
	function portRefOf(el) {
		const dot = el?.closest?.('.port-dot[data-port-dir]');
		if (!dot || !editorEl?.contains(dot)) return null;
		return {
			nodeId: dot.dataset.nodeId,
			port: dot.dataset.portName,
			dir: dot.dataset.portDir,
			el: dot
		};
	}

	/** Whether the input `port` accepts `wiring`: not from the same node (a loop), and a Column
	 *  Set bundle only feeds many-in ports; anything else is applyConnection's to resolve. */
	function wireAccepts(wiring, port) {
		const target = allNodes.find((n) => n.id === port.nodeId);
		if (!target) return false;
		// A node's own outputs never feed its inputs (connectColumnToInput refuses the loop).
		if (nodeLogicOwner(target) && wiring.fromNodeId === port.nodeId) return false;
		const fromNode = allNodes.find((n) => n.id === wiring.fromNodeId);
		if (fromNode && isColumnSetOutput(fromNode, wiring.fromPort))
			return portAcceptsColumnSet(target, port.port);
		return true;
	}

	/** Visible input dots that can finish the wire in progress, in document (Tab) order. */
	function wireCandidateDots(wiring = pendingConnection) {
		if (!editorEl || !wiring) return [];
		return [...editorEl.querySelectorAll('.port-dot[data-port-dir="in"]')].filter((el) => {
			const r = el.getBoundingClientRect();
			return r.width > 0 && isWireCandidate(wiring, portRefOf(el), wireAccepts);
		});
	}

	/** "Node name" and "port label" for announcements. */
	function portWords(nodeId, portName, dir) {
		const node = allNodes.find((n) => n.id === nodeId);
		const ports = dir === 'out' ? node?.ports?.outputs : node?.ports?.inputs;
		const port = (ports ?? []).find((p) => p.name === portName);
		return [
			(node && (getNodeName(node) || node.label)) || nodeId,
			port ? portLabel(port, (id) => displayNameById(id)) : portName
		];
	}

	function announce(msg) {
		// The same text twice must still be heard: vary it invisibly.
		wiringAnnouncement = msg === wiringAnnouncement ? `${msg}\u00a0` : msg;
	}

	/** Bring a focused port into view by panning (the viewport never scrolls). */
	function revealPort(el) {
		const vp = canvasViewportEl;
		if (!vp || !el) return;
		// Focus can scroll an overflow:hidden box; the canvas moves by pan only.
		if (vp.scrollTop || vp.scrollLeft) {
			vp.scrollTop = 0;
			vp.scrollLeft = 0;
		}
		const v = vp.getBoundingClientRect();
		const r = el.getBoundingClientRect();
		const m = 48;
		let dx = 0;
		let dy = 0;
		if (r.left < v.left + m) dx = v.left + m - r.left;
		else if (r.right > v.right - m) dx = v.right - m - r.right;
		if (r.top < v.top + m) dy = v.top + m - r.top;
		else if (r.bottom > v.bottom - m) dy = v.bottom - m - r.bottom;
		if (dx) panX += dx;
		if (dy) panY += dy;
	}

	function handleCanvasFocusIn(e) {
		const ref = portRefOf(e.target);
		if (!ref) return;
		revealPort(ref.el);
		kbFocusPort = ref.dir === 'in' ? { nodeId: ref.nodeId, port: ref.port } : null;
	}

	/** Keyboard wiring. True when the key was the wiring's (the caller stops there). */
	function handleWiringKey(e) {
		if (isEditableTarget(e.target)) return false;
		const port = portRefOf(e.target);
		const action = portKeyAction(pendingConnection, e, port, wireAccepts);
		if (!action) return false;
		e.preventDefault();
		const wiring = pendingConnection;
		switch (action) {
			case 'start': {
				pendingConnection = { fromNodeId: port.nodeId, fromPort: port.port, keyboard: true };
				const [n, p] = portWords(port.nodeId, port.port, 'out');
				announce(wiringMessages.start(n, p, wireCandidateDots().length));
				break;
			}
			case 'complete': {
				pendingConnection = null;
				// The mouse's path: same ops, same single undo step.
				applyConnection(wiring.fromNodeId, wiring.fromPort, port.nodeId, port.port);
				const [fn, fp] = portWords(wiring.fromNodeId, wiring.fromPort, 'out');
				const [tn, tp] = portWords(port.nodeId, port.port, 'in');
				announce(wiringMessages.done(fn, fp, tn, tp));
				break;
			}
			case 'invalid': {
				const [n, p] = portWords(port.nodeId, port.port, 'in');
				announce(wiringMessages.invalid(n, p));
				break;
			}
			case 'next':
			case 'prev': {
				const dots = wireCandidateDots();
				const at = cycleIndex(dots.length, dots.indexOf(port?.el), action === 'prev');
				if (at < 0) {
					const [n, p] = portWords(wiring.fromNodeId, wiring.fromPort, 'out');
					announce(wiringMessages.start(n, p, 0));
					break;
				}
				dots[at].focus({ preventScroll: true });
				break;
			}
			case 'cancel': {
				pendingConnection = null;
				announce(wiringMessages.cancel());
				// Back to where the wire started, so Tab carries on from there.
				if (wiring?.keyboard) {
					const src = editorEl?.querySelector(
						`.port-dot[data-node-id="${CSS.escape(wiring.fromNodeId)}"][data-port-name="${CSS.escape(wiring.fromPort)}"][data-port-dir="out"]`
					);
					src?.focus({ preventScroll: true });
				}
				break;
			}
			case 'pick': {
				const r = port.el.getBoundingClientRect();
				openPortPicker({ nodeId: port.nodeId, port: port.port, x: r.right, y: r.bottom });
				// Into the list's search box (its options are buttons, so Tab reaches them);
				// back to the port when the list closes.
				pickerReturnFocus = port.el;
				tick().then(() =>
					[...document.querySelectorAll('.dropdown .search-wrapper input')].at(-1)?.focus()
				);
				break;
			}
			case 'disconnect': {
				const [n, p] = portWords(port.nodeId, port.port, 'in');
				const wired = edgeTopology.some((ed) => ed.toId === port.nodeId && ed.toPort === port.port);
				if (wired) {
					disconnectInputPort(port.nodeId, port.port);
					announce(wiringMessages.removed(n, p));
				} else announce(wiringMessages.nothing(n, p));
				break;
			}
			default: // 'ignore'
		}
		return true;
	}

	// While a keyboard wire is in progress: ring its source dot and the inputs that can take
	// it. Imperative, as the edge highlight above (the dots live in four node components).
	$effect(() => {
		const wiring = pendingConnection;
		if (!wiring?.keyboard) return;
		allNodes; // re-mark when the graph (and so the dots) change
		const src = editorEl?.querySelector(
			`.port-dot[data-node-id="${CSS.escape(wiring.fromNodeId)}"][data-port-name="${CSS.escape(wiring.fromPort)}"][data-port-dir="out"]`
		);
		const els = untrack(() => wireCandidateDots(wiring));
		src?.classList.add('kb-wire-source');
		for (const el of els) el.classList.add('kb-wire-candidate');
		return () => {
			src?.classList.remove('kb-wire-source');
			for (const el of els) el.classList.remove('kb-wire-candidate');
		};
	});

	function handleKeyDown(e) {
		if (e.key !== 'Escape' && handleWiringKey(e)) return;
		if (e.key === 'Escape') {
			// Escape in a box (the plot panel, a node's inline editor, a dialog's field) cancels
			// that edit only; the next Escape deselects. One a popup or menu used to close itself
			// is not also a deselect.
			if (yieldEscapeToField(e) || e.defaultPrevented) return;
			// A wire in progress (mouse or keyboard): Escape drops the wire only.
			if (pendingConnection && handleWiringKey(e)) return;
			// Cancel an in-progress marquee, restoring the selection it started from.
			if (marquee) {
				removeMarqueeListeners();
				multiSelectedNodeIds = new Set(marquee.base);
				marquee = null;
				return;
			}
			clearSelection();
			return;
		}
		const mod = e.metaKey || e.ctrlKey;
		// Cmd/Ctrl+G — combine selection; Cmd/Ctrl+Shift+G — uncombine.
		if (mod && (e.key === 'g' || e.key === 'G')) {
			if (isEditableTarget(e.target)) return;
			e.preventDefault();
			if (e.shiftKey) uncombineSelection();
			else combineSelection();
			return;
		}
		if (mod && (e.key === 'c' || e.key === 'C')) {
			_dbg('keydown: Cmd/Ctrl+C', {
				editable: isEditableTarget(e.target),
				focusedNodeId: appState.canvasSelectedNodeId,
				multiSize: multiSelectedNodeIds.size,
				target: e.target?.tagName
			});
			if (isEditableTarget(e.target)) return;
			if (appState.canvasSelectedNodeId || multiSelectedNodeIds.size > 0) {
				e.preventDefault();
				copySelection();
			} else {
				_dbg('keydown: Cmd/Ctrl+C ignored: no canvas selection');
			}
			return;
		}
		if (mod && (e.key === 'v' || e.key === 'V')) {
			// Does NOT preventDefault: the browser's own `paste` event carries the system
			// clipboard, and it only fires if the default action is allowed to run.
			//
			// But it cannot be RELIED on to fire — a headless/automated context, a locked-down
			// browser policy or a focus state with no paste target all suppress it, and without
			// this fallback Cmd+V would then do nothing at all, which would be a regression on
			// same-tab paste. So: give the paste event a moment to claim the keystroke, and if
			// it doesn't, use this tab's own snapshots.
			if (isEditableTarget(e.target)) return;
			const at = ++_pasteKeySeq;
			setTimeout(() => {
				if (_pasteHandledSeq === at) return; // the paste event got there first
				if (_clipboard.length === 0) return;
				_dbg('keydown: no paste event arrived; falling back to this tab’s clipboard');
				pasteClipboard();
			}, 60);
			return;
		}
		if (e.key === 'Delete' || e.key === 'Backspace') {
			// Ignore if focus is in an editable text control inside an expanded node panel.
			if (isEditableTarget(e.target)) return;
			if (selectedEdgeKey || appState.canvasSelectedNodeId || multiSelectedNodeIds.size > 0) {
				e.preventDefault();
				deleteSelection();
			}
		}
	}

	// Expanded composites render as an auto-sized bordered frame behind their
	// member nodes (bounding box of the members + padding, with room for a title).
	const COMPOSITE_FRAME = { padX: 22, padTop: 30, padBottom: 22 };
	const expandedComposites = $derived.by(() => {
		const out = [];
		// Read once, not once per member (see allEdges).
		const nodes = allNodes;
		const defaults = defaultPositions.positions;
		for (const comp of core.composites ?? []) {
			if (comp.collapsed) continue;
			let x0 = Infinity,
				y0 = Infinity,
				x1 = -Infinity,
				y1 = -Infinity;
			let found = 0;
			for (const mid of comp.memberIds ?? []) {
				const n = nodes.find((nn) => nn.id === mid);
				const p = stablePositions[mid] ?? defaults[mid];
				if (!n || !p) continue;
				found++;
				const w = getNodeWidth(n);
				// Include the editor panel when a member node is individually expanded,
				// since it renders below the node body and getNodeRenderHeight omits it.
				const editorH =
					!collapsedNodeIds.has(n.id) && (n.type === 'process' || n.type === 'tableprocess')
						? EDITOR_PANEL_MAX_HEIGHT
						: 0;
				const h = getNodeRenderHeight(n) + editorH;
				x0 = Math.min(x0, p.x);
				y0 = Math.min(y0, p.y);
				x1 = Math.max(x1, p.x + w);
				y1 = Math.max(y1, p.y + h);
			}
			if (!found || !isFinite(x0)) continue;
			out.push({
				id: comp.id,
				name: comp.name,
				comp,
				x: x0 - COMPOSITE_FRAME.padX,
				y: y0 - COMPOSITE_FRAME.padTop,
				w: x1 - x0 + COMPOSITE_FRAME.padX * 2,
				h: y1 - y0 + COMPOSITE_FRAME.padTop + COMPOSITE_FRAME.padBottom
			});
		}
		return out;
	});

	const provisionalEdge = $derived.by(() => {
		if (!pendingConnection) return null;
		// Reverse drag (started from an INPUT port): the wire hangs off the
		// input dot on the node's left edge and follows the mouse.
		if (pendingConnection.reverse) {
			const toNode = allNodes.find((n) => n.id === pendingConnection.toNodeId);
			const toPos =
				stablePositions[pendingConnection.toNodeId] ??
				defaultPositions.positions[pendingConnection.toNodeId];
			if (!toNode || !toPos) return null;
			return {
				from: { x: mouseCanvas.x, y: mouseCanvas.y },
				to: {
					x: toPos.x,
					y: toPos.y + getPortAnchorY(toNode, pendingConnection.toPort, 'in')
				}
			};
		}
		const fromNode = allNodes.find((n) => n.id === pendingConnection.fromNodeId);
		const fromPos =
			stablePositions[pendingConnection.fromNodeId] ??
			defaultPositions.positions[pendingConnection.fromNodeId];
		if (!fromNode || !fromPos) return null;
		const from = {
			x: fromPos.x + getNodeWidth(fromNode),
			y: fromPos.y + getPortAnchorY(fromNode, pendingConnection.fromPort, 'out')
		};
		// A keyboard wire runs to the input the keyboard is on, else a short stub off its
		// source (there is no pointer to follow).
		if (pendingConnection.keyboard) {
			const k = kbFocusPort;
			const toNode = k && k.nodeId !== fromNode.id && allNodes.find((n) => n.id === k.nodeId);
			const toPos = toNode && (stablePositions[k.nodeId] ?? defaultPositions.positions[k.nodeId]);
			if (toNode && toPos)
				return { from, to: { x: toPos.x, y: toPos.y + getPortAnchorY(toNode, k.port, 'in') } };
			return { from, to: { x: from.x + 48, y: from.y } };
		}
		return { from, to: { x: mouseCanvas.x, y: mouseCanvas.y } };
	});
</script>

<!-- Window-level keydown so Cmd/Ctrl+C/V, Delete, Backspace, and Escape work
     without first clicking inside the canvas. handleKeyDown already guards
     against typing into inputs/textareas via isEditableTarget. -->
<svelte:window onkeydown={handleKeyDown} onpaste={handlePaste} />

<div
	class="workflow-editor"
	class:inline
	class:marquee-active={!!marquee}
	class:kb-wiring={!!pendingConnection?.keyboard}
	style="left: {leftPx}px; right: {rightPx}px;"
	bind:this={editorEl}
	onwheel={handleWheel}
	onpointerdown={handleCanvasPointerDown}
	onpointermove={handlePointerMove}
	onpointerup={handlePointerUp}
	onpointercancel={handlePointerUp}
	onclick={handleBackgroundClick}
	onfocusin={handleCanvasFocusIn}
	role="presentation"
	tabindex="-1"
>
	{#if multiSelectedNodeIds.size >= 2 || compositeSelection.canUncombine}
		<div class="selection-toolbar-host">
			<SelectionLayoutToolbar
				onAlign={alignSelectedNodes}
				onDistribute={distributeSelectedNodes}
				canDistribute={multiSelectedNodeIds.size >= 3}
				showAlign={multiSelectedNodeIds.size >= 2}
				onCombine={combineSelection}
				canCombine={compositeSelection.canCombine}
				onUncombine={uncombineSelection}
				canUncombine={compositeSelection.canUncombine}
			/>
		</div>
	{/if}

	<div
		class="canvas-viewport"
		bind:this={canvasViewportEl}
		class:panning={isPanning && !dragInfo}
		onscroll={scrollToPan}
		onanchormoved={keepAnchorInPlace}
	>
		<NodePalette
			onSpawnColumnProcess={spawnColumnProcessFromPalette}
			onSpawnTableProcess={spawnTableProcessFromPalette}
			onSpawnPlot={spawnPlotFromPalette}
		/>
		<div
			class="canvas-inner"
			class:arranging
			style="transform: translate({panX}px, {panY}px) scale({zoom}); transform-origin: 0 0; width: {canvasWidth}px; height: {canvasHeight}px; position: relative;"
		>
			{#if marqueeRect}
				<div
					class="marquee-rect"
					style="left:{marqueeRect.x}px; top:{marqueeRect.y}px; width:{marqueeRect.w}px; height:{marqueeRect.h}px; border-width:{1 /
						zoom}px;"
				></div>
			{/if}
			{#each expandedComposites as cc (cc.id)}
				<div
					class="composite-frame"
					style="left:{cc.x}px; top:{cc.y}px; width:{cc.w}px; height:{cc.h}px;"
				>
					<div
						class="composite-frame-title"
						role="presentation"
						onpointerdown={(e) => handleNodeWrapperMouseDown(e, { id: cc.id, type: 'composite' })}
						onpointerup={(e) => handleNodeWrapperMouseUp(e, { id: cc.id, type: 'composite' })}
						ondblclick={(e) => {
							e.stopPropagation();
							handleNodeDblClick({ id: cc.id, type: 'composite', compositeObj: cc.comp });
						}}
					>
						<span class="composite-frame-name" title={cc.name}>{cc.name}</span>
						<button
							type="button"
							class="composite-frame-collapse"
							title="Collapse composite"
							onmousedown={(e) => e.stopPropagation()}
							onpointerdown={(e) => e.stopPropagation()}
							onclick={(e) => {
								e.stopPropagation();
								handleNodeToggleExpand({ type: 'composite', id: cc.id, compositeObj: cc.comp });
							}}
							{@attach tooltip('Collapse')}>⤡</button
						>
					</div>
				</div>
			{/each}

			<WorkflowEdges
				edges={allEdges}
				width={canvasWidth}
				height={canvasHeight}
				highlightedIds={connectedNodeIds}
				{provisionalEdge}
				{selectedEdgeKey}
				{dropTargetEdgeKey}
				onEdgeClick={selectEdge}
				onEdgeHover={(edge) => (hoveredEdgeKey = edge ? edgeKeyFor(edge) : null)}
			/>

			{#each drawnNodes as node (node.id)}
				{@const pos = stablePositions[node.id] ?? defaultPositions.positions[node.id]}
				{@const isExpanded = SQUARED_KINDS.has(node.type) && !collapsedNodeIds.has(node.id)}
				{@const compact = isCompact(node)}
				{@const isDragging = dragInfo?.nodeId === node.id && dragInfo?.moved}
				{@const isDimmed = connectedNodeIds !== null && !connectedNodeIds.has(node.id)}
				{@const isRecentlyChanged = changedNodeIds.has(node.id)}
				{@const isGroup = node.type === 'group'}
				{@const isMultiSelected = multiSelectedNodeIds.has(node.id)}
				{@const isSelected = appState.canvasSelectedNodeId === node.id || isMultiSelected}
				{@const nodeZIndex = isDragging
					? 1000000
					: Math.max(nodeZ[node.id] ?? 0, isExpanded ? 20 : 1)}
				{@const actionsRevealed =
					isSelected || actionsHoverId === node.id || actionsFocusId === node.id}
				{@const showQuickPlot = node.type === 'tableprocess' || node.type === 'process'}
				{@const showCollapse = canToggleCompact(node)}
				{@const showDelete = node.type !== 'composite' && (node.type !== 'group' || compact)}
				{@const showUncombine = node.type === 'composite'}
				{@const actionsReserve =
					actionsRevealed && !compact && !isGroup
						? actionsReservePx(+showQuickPlot + +showCollapse + +showDelete + +showUncombine)
						: 0}
				{@const clusterNoteId = node.type !== 'group' || compact ? node.id : null}
				{@const clusterHasNote = !!(clusterNoteId && core.nodeNotes[clusterNoteId]?.trim())}
				<!-- Expanded composites render as the bordered frame backdrop above,
				     not as a node wrapper, so skip them here. -->
				{#if pos && !(node.type === 'composite' && !compact)}
					<div
						class="workflow-node-wrapper"
						class:dragging={isDragging}
						class:dimmed={isDimmed}
						class:changed={isRecentlyChanged}
						class:group-wrapper={isGroup}
						class:multi-selected={isMultiSelected && (multiSelectedNodeIds.size > 1 || !!marquee)}
						data-node-id={node.id}
						data-group-id={isGroup ? node.id : null}
						style="position: absolute; left: {pos.x}px; top: {pos.y}px; z-index: {nodeZIndex};{actionsReserve
							? ` --node-actions-reserve: ${actionsReserve}px;`
							: ''}"
						aria-label={node.label}
						onpointerdown={(e) => handleNodeWrapperMouseDown(e, node)}
						onpointerup={(e) => handleNodeWrapperMouseUp(e, node)}
						onmouseenter={() => {
							hoveredNodeId = node.id;
							showNodeActions(node.id);
						}}
						onmouseleave={() => {
							if (hoveredNodeId === node.id) hoveredNodeId = null;
							hideNodeActionsSoon();
						}}
						onfocusin={(e) => onNodeFocusIn(e, node.id)}
						onfocusout={(e) => onNodeFocusOut(e, node.id)}
						ondblclick={(e) => {
							e.stopPropagation();
							handleNodeDblClick(node);
						}}
						onclick={(e) => e.stopPropagation()}
						onkeydown={(e) => handleNodeCardKey(e, node, isSelected)}
						role="presentation"
					>
						{#if compact}
							<CompactNode
								{node}
								selected={isSelected}
								spliceTargetPort={dropTargetPortKey?.startsWith(`${node.id}|`)
									? dropTargetPortKey.slice(node.id.length + 1)
									: null}
								on:portstart={handlePortStart}
								on:portend={handlePortEnd}
								on:portdisconnect={handlePortDisconnect}
								on:portpick={handlePortPick}
							/>
						{:else if isGroup}
							<GroupNode
								{node}
								selected={isSelected}
								isDropTarget={dragHoverGroupId === node.id}
								spliceTargetPort={dropTargetPortKey?.startsWith(`${node.id}|`)
									? dropTargetPortKey.slice(node.id.length + 1)
									: null}
								on:portstart={handlePortStart}
								on:portend={handlePortEnd}
								on:portdisconnect={handlePortDisconnect}
								on:portpick={handlePortPick}
								on:delete={() => confirmDeleteNode(node)}
								on:extractstart={handleExtractStart}
								on:cardmousedown={(ev) => handleNodeWrapperMouseDown(ev.detail, node)}
							/>
						{:else if node.type === 'tableprocess' || node.type === 'process'}
							<TableProcessNode
								{node}
								selected={isSelected}
								expanded={isExpanded}
								width={getNodeWidth(node)}
								wiredOutPorts={wiredOutPortsByNode[node.id]}
								spliceTargetPort={dropTargetPortKey?.startsWith(`${node.id}|`)
									? dropTargetPortKey.slice(node.id.length + 1)
									: null}
								on:portstart={handlePortStart}
								on:portend={handlePortEnd}
								on:portdisconnect={handlePortDisconnect}
								on:portpick={handlePortPick}
								on:toggleexpand={() => handleNodeToggleExpand(node)}
								on:cardmousedown={(ev) => handleNodeWrapperMouseDown(ev.detail, node)}
							/>
						{:else}
							<WorkflowNode
								{node}
								selected={isSelected}
								expanded={isExpanded}
								width={getNodeWidth(node)}
								isDropTarget={false}
								spliceTargetPort={dropTargetPortKey?.startsWith(`${node.id}|`)
									? dropTargetPortKey.slice(node.id.length + 1)
									: null}
								on:portstart={handlePortStart}
								on:portend={handlePortEnd}
								on:portdisconnect={handlePortDisconnect}
								on:portpick={handlePortPick}
								on:toggleexpand={() => handleNodeToggleExpand(node)}
								on:resizestart={(ev) => handleNoteResizeMouseDown(ev.detail, node)}
							/>
						{/if}

						<!-- Grouped action cluster: note · collapse/expand · delete. Sits at
						     the header's top-right when expanded, and floats as an overlay just
						     above the square when collapsed (no header to sit in). Action buttons
						     reveal on hover OR selection (with a grace period so the overlay is
						     easy to reach); the note button also stays visible whenever a note
						     exists. Delete routes through the same removeNode() the Delete key
						     uses (AYS modal for table-processes). An EXPANDED group renders its
						     own header caret/note/delete, so the overlay would just stack a
						     duplicate (no-op) compact toggle on it — hence expanded groups are
						     excluded. A COLLAPSED group, though, renders as a bare CompactNode
						     square with NO header at all, so without this overlay it has no
						     visible way to expand, note, or delete — it needs the cluster.
						     Composites keep the overlay: it carries their expand/collapse toggle,
						     note, and uncombine (composites don't delete; members resurface on
						     uncombine). -->
						{#if node.type !== 'group' || compact}
							<div
								class="node-actions-host"
								class:compact
								class:visible={actionsRevealed || (compact && clusterHasNote)}
								onmouseenter={() => showNodeActions(node.id)}
								onmouseleave={hideNodeActionsSoon}
								role="presentation"
							>
								<NodeActions
									revealed={actionsRevealed}
									noteNodeId={compact ? clusterNoteId : null}
									hasNote={clusterHasNote}
									{showCollapse}
									expanded={!compact}
									onToggleCollapse={() => handleNodeToggleExpand(node)}
									{showDelete}
									onDelete={() => confirmDeleteNode(node)}
									deleteTooltip={node.type === 'group' ? 'Delete this data' : 'Delete node'}
									{showUncombine}
									onUncombine={() => uncombineComposite(node.id)}
									{showQuickPlot}
									onQuickPlot={() => handleQuickPlot(node)}
								/>
							</div>
						{/if}

						{#if isExpanded && node.type === 'process' && node.processObj}
							{@const PComp = appConsts.processMap.get(node.processName)?.component}
							{#if PComp}
								<!-- The node card (TableProcessNode) shows inputs + per-output mini
								     tables; this panel below it holds the operation's settings
								     (e.g. Add's constant). -->
								<!-- This panel is the node's visible computing instance: claiming it
								     stands down NodeComputeHost's hidden one (one writer per node). -->
								<div
									class="process-editor-panel"
									style="width:{EDITOR_PANEL_WIDTH}px; max-height:{EDITOR_PANEL_MAX_HEIGHT}px;"
									{@attach scrollFade()}
									{@attach computeOwner(computeKey('process', node.processObj.id))}
								>
									<!-- A function binding (getter plus a no-op setter), not p= and not
									     bind:p={node.processObj}. The node binds its inputs into p.args
									     (bind:value={p.args.yIN}), and Svelte's dev ownership check wants that
									     chain declared as a binding (ownership_invalid_binding), while a member
									     binding on the allNodes $derived warns binding_property_non_reactive.
									     p is a shared reactive model object mutated in place and never
									     reassigned, so the setter has nothing to do. -->
									<ErrorBoundary
										context={`showing the "${node.label ?? node.processObj?.name ?? 'process'}" process`}
										title="This process couldn't be shown."
									>
										<NodeOwner owner={node.processObj}>
											<PComp bind:p={() => node.processObj, () => {}} />
										</NodeOwner>
									</ErrorBoundary>
								</div>
							{/if}
						{:else if isExpanded && node.type === 'tableprocess' && node.tpObj}
							{@const TPComp = appConsts.tableProcessMap.get(node.tpName)?.component}
							{#if TPComp}
								<div
									class="process-editor-panel"
									style="width:{EDITOR_PANEL_WIDTH}px; max-height:{EDITOR_PANEL_MAX_HEIGHT}px;"
									{@attach scrollFade()}
									{@attach computeOwner(computeKey('tableprocess', node.tpObj.id))}
								>
									<!-- Function binding: see the process-panel note above. -->
									<ErrorBoundary
										context={`showing the "${node.label ?? node.tpName}" analysis`}
										title="This analysis couldn't be shown."
									>
										<NodeOwner owner={node.tpObj}>
											<TPComp bind:p={() => node.tpObj, () => {}} />
										</NodeOwner>
									</ErrorBoundary>
								</div>
							{/if}
						{/if}

						{#if node.type === 'plot' && node.plotObj}
							{@const pSize = plotPreviewSizes[node.id] ?? {
								w: PLOT_PREVIEW_DEFAULT_W,
								h: getDefaultPreviewH(node.plotObj)
							}}
							<EmbeddedPlot
								plot={node.plotObj}
								size={pSize}
								onResizeMouseDown={(e) => handleResizeMouseDown(e, node)}
							/>
						{/if}
					</div>
				{/if}
			{/each}
		</div>

		{#if addDataPrompt}
			<!-- On the canvas, "Simulate data" spawns the node directly (expanded,
			     no modal) like every other workflow add. -->
			<AddDataPrompt onSimulate={() => spawnTableProcessFromPalette('SimulatedData')} />
		{/if}
		{#if showQuestionCard}
			<QuestionCard sources={askableSources} onask={askQuestion} />
		{/if}
	</div>

	<div class="zoom-controls" style="right: calc({rightPx}px + 5px);">
		<button
			type="button"
			class="icon viewport-btn"
			onclick={(e) => {
				e.stopPropagation();
				tidyLayout();
				// Only the button counts: a tidy REQUESTED after a load or a seed is not the user's.
				markSessionEdited();
			}}
			aria-label="Tidy layout"
			{@attach tooltip('Tidy layout: arrange nodes left-to-right')}
		>
			<Icon name="distribute-vertical" width={22} height={22} />
		</button>
		<button
			type="button"
			class="icon viewport-btn"
			onclick={(e) => {
				e.stopPropagation();
				pathFocusEnabled = !pathFocusEnabled;
			}}
			aria-pressed={pathFocusEnabled}
			aria-label={pathFocusEnabled ? 'Show all paths' : 'Show connected paths'}
			{@attach tooltip(pathFocusEnabled ? 'Show all paths' : 'Show connected paths')}
		>
			<Icon
				name={pathFocusEnabled ? 'showconnectedpaths' : 'showallpaths'}
				width={22}
				height={22}
			/>
		</button>
		<button
			type="button"
			class="icon viewport-btn"
			onclick={(e) => {
				e.stopPropagation();
				fitAllInView();
			}}
			aria-label="Fit all"
			{@attach tooltip('Fit all: show the whole session')}
		>
			<Icon name="center" width={22} height={22} />
		</button>
		<div class="zc-sep"></div>
		<button
			class="icon zoomout"
			onclick={(e) => {
				e.stopPropagation();
				zoom = Math.max(zoom - ZOOM_STEP, MIN_ZOOM);
			}}
			aria-label="Zoom out"
			{@attach tooltip('Zoom out')}
		>
			<Icon name="zoom-out" width={24} height={24} />
		</button>
		<button
			class="icon zoomin"
			onclick={(e) => {
				e.stopPropagation();
				zoom = Math.min(zoom + ZOOM_STEP, MAX_ZOOM);
			}}
			aria-label="Zoom in"
			{@attach tooltip('Zoom in')}
		>
			<Icon name="zoom-in" width={24} height={24} />
		</button>
	</div>
</div>

<!-- Keyboard wiring: what each port key does (every port's aria-describedby), and the
     narration of a wire in progress. Visually hidden; screen readers only. -->
<p id={PORT_KEYS_HELP_ID} class="wiring-sr-only">{PORT_KEYS_HELP}</p>
<p id={NODE_KEYS_HELP_ID} class="wiring-sr-only">{NODE_KEYS_HELP}</p>
<div
	class="wiring-sr-only"
	role="status"
	aria-live="polite"
	aria-atomic="true"
	data-testid="wiring-status"
>
	{wiringAnnouncement}
</div>

{#if portPicker}
	<!-- Right-click column picker for an input port. Renders nothing until open;
	     the ColumnSelector portals its list to <body>, positioned at the cursor. -->
	<ColumnSelector
		hideTrigger
		multiple={portPicker.many}
		bind:open={portPickerOpen}
		bind:value={portPickerValue}
		anchor={{ x: portPicker.x, y: portPicker.y }}
		placeholder="Connect a column…"
		owner={portPickerOwner}
		onChange={handlePortPickChoice}
	/>
{/if}

<style>
	/* Port dots of the hovered/selected edge (class toggled imperatively — see
	   the port-highlight effect). Global: the dots live in child components. */
	:global(.port-dot.port-edge-highlight) {
		background: var(--color-accent) !important;
		border-color: var(--color-accent) !important;
		box-shadow: var(--shadow-focus);
	}

	.wiring-sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		margin: -1px;
		padding: 0;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
		border: 0;
	}

	/* Port dots take keyboard focus (UI-25): a clear ring, outside the dot. */
	:global(.workflow-editor .port-dot:focus-visible) {
		outline: var(--focus-ring);
		outline-offset: 2px;
	}
	/* A keyboard wire in progress: its source dot filled, the inputs that can take it ringed. */
	:global(.port-dot.kb-wire-source) {
		background: var(--color-accent) !important;
		border-color: var(--color-accent) !important;
	}
	:global(.port-dot.kb-wire-candidate) {
		border-color: var(--color-accent) !important;
		box-shadow: var(--shadow-focus);
	}

	.workflow-editor {
		position: fixed;
		top: 0;
		right: 0;
		bottom: 0;
		background: var(--surface-card);
		z-index: 800;
		display: flex;
		flex-direction: column;
		overflow: hidden;
		border-left: 1px solid var(--color-lightness-85);
		/* Own every touch gesture on the canvas ourselves — otherwise the browser
		   claims one-finger drags for page-scroll and two-finger for page-zoom, and
		   the pointer handlers never see them. Scrollable node internals (mini
		   tables) re-enable panning locally where they need it. */
		touch-action: none;
	}

	/* The canvas root takes focus programmatically (tabindex -1, for its key handling) and is
	   never a tab stop, so a focus ring around the whole canvas tells the user nothing. */
	.workflow-editor:focus-visible {
		outline: none;
	}

	.workflow-editor.inline {
		/* Inline mode keeps the same fixed-pane positioning model as PlotDisplay,
		   but drops the modal overlay z-index and the close-X chrome. */
		z-index: 1;
		border-left: none;
	}

	.canvas-viewport {
		flex: 1;
		overflow: hidden;
		cursor: grab;
		/* No grid here — the workflow canvas is a free layout (nodes don't snap),
		   so a flat surface distinguishes it from the snap-grid workspace. */
		background-color: var(--surface-canvas);
	}

	.canvas-viewport.panning {
		cursor: grabbing;
	}

	/* A loaded session is laid out but not painted until it is arranged (see `arranging`). */
	.canvas-inner.arranging {
		visibility: hidden;
	}

	/* While an Alt-drag marquee is active, suppress text/element selection across
	   the whole canvas and show the crosshair cursor. */
	.workflow-editor.marquee-active,
	.workflow-editor.marquee-active :global(*) {
		user-select: none;
		-webkit-user-select: none;
	}
	.workflow-editor.marquee-active {
		cursor: crosshair;
	}

	/* Alt-drag marquee rubber-band. Lives inside the scaled .canvas-inner, so the
	   border-width is divided by the zoom inline to keep a crisp ~1px edge. */
	.marquee-rect {
		position: absolute;
		z-index: 25;
		pointer-events: none;
		background: color-mix(in srgb, var(--color-accent) 12%, transparent);
		border: 1px dashed var(--color-accent);
	}

	.workflow-node-wrapper {
		cursor: grab;
		transition: opacity 0.15s;
	}

	/* Grouped action cluster (NodeActions). Expanded nodes: sits IN the header at
	   the top-right (transparent, blends in) like the worksheet plot header.
	   Compact nodes: floats as a small toolbar (with a card background) just above
	   the square — top-right aligned, clear of the right-edge ports. Visibility is
	   driven by `.visible` = revealed (hover-with-grace OR selection) OR has-note;
	   the note button inside stays put while collapse/delete fade in. */
	.node-actions-host {
		position: absolute;
		top: 3px;
		right: 6px;
		z-index: 6;
		display: flex;
		align-items: center;
		opacity: 0;
		pointer-events: none;
	}
	.node-actions-host.compact {
		top: auto;
		bottom: calc(100% + 3px);
		right: 0;
		padding: 1px 2px;
		background: var(--surface-card);
		border: 1px solid var(--color-lightness-80);
		border-radius: var(--radius-md);
		box-shadow: var(--shadow-1);
	}
	.node-actions-host.visible {
		opacity: 1;
		pointer-events: auto;
	}

	/* Expanded-composite frame: auto-sized backdrop behind member nodes. The
	   body is click-through (pointer-events:none) so panning + member interaction
	   pass through; only the title bar/button are interactive. */
	.composite-frame {
		position: absolute;
		z-index: 0;
		box-sizing: border-box;
		border: 1.5px dashed var(--color-accent);
		border-radius: 10px;
		background: rgba(77, 159, 227, 0.06);
		pointer-events: none;
	}
	.composite-frame-title {
		position: absolute;
		top: -11px;
		left: 10px;
		/* A long composite name ellipsizes inside the frame instead of running past it. */
		max-width: calc(100% - 20px);
		box-sizing: border-box;
		display: flex;
		align-items: center;
		gap: 6px;
		height: 20px;
		padding: 0 8px;
		background: var(--surface-card);
		border: 1px solid var(--color-accent);
		border-radius: 10px;
		font-size: var(--font-xs);
		font-weight: 600;
		color: var(--color-lightness-25);
		pointer-events: auto;
		cursor: grab;
		user-select: none;
	}
	.composite-frame-name {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.composite-frame-collapse {
		flex-shrink: 0;
		border: none;
		background: transparent;
		cursor: pointer;
		font-size: var(--font-xs);
		line-height: 1;
		padding: 0;
		color: var(--color-text-muted);
	}
	.composite-frame-collapse:hover {
		color: var(--color-accent-text);
	}

	/* When a node's note popover is open, lift the whole wrapper above its
	   neighbours so the popover paints on top of any adjacent node. Without
	   this, the popover sits inside a stacking context capped by the
	   wrapper's own z-index (typically 1) and gets covered by other nearby
	   nodes painted later in DOM order. `.node-note-popover` is declared in
	   NodeNoteButton.svelte; mark it :global so Svelte's scoped CSS still
	   matches it. */
	.workflow-node-wrapper:has(:global(.node-note-popover)) {
		z-index: 50 !important;
	}

	.workflow-node-wrapper.dragging {
		cursor: grabbing;
		opacity: 0.85;
	}

	/* Extra ring around every node in a >1 multi-selection so the user can see
	   which nodes will move together / be deleted / be copied. The primary
	   focused node still gets its own per-component "selected" border. */
	.workflow-node-wrapper.multi-selected {
		outline: 2px dashed rgba(77, 159, 227, 0.7);
		outline-offset: 2px;
		border-radius: var(--radius-lg);
	}

	.workflow-node-wrapper.dimmed {
		opacity: 0.2;
		pointer-events: none;
	}

	.workflow-node-wrapper.changed {
		animation: wfPulse 500ms ease-out;
	}

	@keyframes wfPulse {
		0% {
			filter: drop-shadow(0 0 0 rgba(2, 117, 255, 0));
		}
		50% {
			filter: drop-shadow(0 0 6px rgba(2, 117, 255, 0.45));
		}
		100% {
			filter: drop-shadow(0 0 0 rgba(2, 117, 255, 0));
		}
	}

	/* Capped height, so a tall editor scrolls. scrollFade flags an edge with more
	   content past it, and that edge fades out instead of cutting a line of text
	   in half (overlay scrollbars give no other hint that the panel scrolls). */
	.process-editor-panel {
		--panel-fade: 28px;
		overflow-y: auto;
		background: var(--surface-card);
		border: 1.5px solid rgba(0, 0, 0, 0.15);
		border-top: none;
		border-bottom-left-radius: 6px;
		border-bottom-right-radius: 6px;
		padding: 6px 8px;
		box-shadow: var(--shadow-2);
		cursor: default;
		box-sizing: border-box;
	}

	/* Edge fades: sticky pseudo-elements pinned to the panel's visible top /
	   bottom. The negative margin cancels their height, so they overlay the
	   content without changing the scroll height. A mask-image on the panel
	   itself would also fade its border and clip its shadow. */
	.process-editor-panel::before,
	.process-editor-panel::after {
		content: '';
		display: none;
		position: sticky;
		z-index: 1;
		height: var(--panel-fade);
		margin: 0 -8px; /* span the panel's side padding */
		pointer-events: none;
	}
	/* The top edge is a soft shadow, not a card-coloured fade. The panel's top edge is the
	   node card's bottom edge, so an opaque fade there hid the first line of whatever had
	   scrolled up to it (a hint under a select) and read as the card's last rows covering
	   it. The shadow says "scrolled under the card" and leaves that line readable. */
	.process-editor-panel::before {
		--panel-fade: 10px;
		top: -6px; /* the panel's top padding */
		margin-bottom: calc(-1 * var(--panel-fade));
		background: linear-gradient(rgba(0, 0, 0, 0.12), transparent);
	}
	.process-editor-panel::after {
		bottom: -6px; /* the panel's bottom padding */
		margin-top: calc(-1 * var(--panel-fade));
		background: linear-gradient(transparent, var(--surface-card));
	}
	/* :global — the flags are set at runtime, so Svelte would prune them as unused. */
	.process-editor-panel:global([data-more-above])::before,
	.process-editor-panel:global([data-more-below])::after {
		display: block;
	}

	/* Grouped viewport toolbar — a card matching the selection layout toolbar. */
	.zoom-controls {
		position: fixed;
		bottom: 10px;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 2px;
		z-index: 999;
		transition: right 0.6s ease;
		background: var(--surface-card);
		border: 1px solid var(--color-lightness-85);
		border-radius: var(--radius-lg);
		box-shadow: var(--shadow-card);
		padding: 4px;
	}
	.zoom-controls button {
		width: 28px;
		height: 26px;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		border: none;
		border-radius: 5px;
		background: transparent;
		cursor: pointer;
		transition: background 0.15s ease;
	}
	.zoom-controls button:hover {
		background: var(--color-lightness-95);
	}
	.zc-sep {
		width: 22px;
		height: 1px;
		background: var(--color-lightness-90);
		margin: 2px 0;
	}

	.selection-toolbar-host {
		position: absolute;
		top: 12px;
		left: 50%;
		transform: translateX(-50%);
		z-index: 40;
		pointer-events: none;
		display: flex;
		align-items: center;
		gap: 8px;
	}

	/* Most viewport icons (zoom, reset, paths) inherit their fill from the global
	   .icon rule (var(--color-icon-unselected)). The Tidy icon's SVG uses
	   fill="currentColor", so it follows `color` instead — match the two palettes
	   here so all the buttons render the same shade idle and on hover. */
	.viewport-btn {
		color: var(--color-icon-unselected, var(--color-lightness-50));
		transition:
			color 0.18s ease,
			transform 0.32s ease;
	}

	.viewport-btn:hover,
	.viewport-btn[aria-pressed='true'] {
		color: var(--color-hover);
	}

	.viewport-btn:active {
		transform: scale(0.95);
	}
</style>
