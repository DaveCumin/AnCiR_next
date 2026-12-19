// @ts-nocheck
// Making nodes that arrive wired: a palette add wired by autoWire.js, and the chain a
// "What do you want to know?" question asks for (questionChains.js). Each is ONE undo step
// with the creation (mutationService.record): one Cmd+Z removes the node and its wires, and a
// chain's analysis together with its plot. A notice says what was connected, with Undo.
import { appState, appConsts, getProcessNodeGraph } from '$lib/core/core.svelte.js';
import { getColumnById } from '$lib/core/Column.svelte';
import { mutationService } from '$lib/core/mutationService.js';
import { history } from '$lib/core/opHistory.svelte.js';
import { addNotification } from '$lib/core/notifications.svelte.js';
import { buildTableProcessDefaults } from '$lib/core/tpDefaults.js';
import { applyFollowingArgs } from '$lib/tableProcesses/followingArgs.js';
import { nextPlotSpawnPosition } from '$lib/core/Plot.svelte';
import { tourState } from '$lib/core/tourRunner.svelte.js';
import { canonicalNodeViz, plotDataFromSpec } from '$lib/plots/canonicalNodeViz.js';
import {
	TP_AUTO_WIRE,
	PLOT_AUTO_WIRE,
	collectDataSources,
	planAutoWire,
	tpArgsFromPlan,
	plotSeriesFromPlan,
	autoWireMessage
} from './autoWire.js';
import { planQuestion } from './questionChains.js';

const NOTICE_MS = 6000;

/** Every node on the canvas that offers columns (autoWire.collectDataSources). */
export function currentDataSources() {
	return collectDataSources(
		getProcessNodeGraph().nodes,
		(id) => getColumnById(id),
		appConsts.tableProcessMap
	);
}

/**
 * Whether new nodes may be wired for the user. Not during a guided tour: tours teach wiring
 * by hand, step by step, and wait for the user's own connection (tours/actigraphyQuickstart.js).
 */
export function autoWireAllowed() {
	return !tourState.activeTour;
}

/** The undo entry just recorded, and a notice whose Undo reverses it while it is still last. */
function notifyWithUndo(message) {
	const recorded = history.undoStack[history.undoStack.length - 1] ?? null;
	const isTop = () =>
		recorded != null && history.undoStack[history.undoStack.length - 1] === recorded;
	addNotification(message, 'info', NOTICE_MS, {
		label: 'Undo',
		enabled: isTop,
		run: () => {
			if (isTop()) history.undo();
		}
	});
}

/**
 * The args of a new analysis made wired: its defaults, the wiring, and the settings it takes
 * from the wired columns resolved now (followingArgs.js), so it computes once, on its real
 * settings (a Cosinor on a clock-time x fits its fixed 24 h period from the start).
 */
function wiredArgs(entry, wiring) {
	return applyFollowingArgs({ ...buildTableProcessDefaults(entry, wiring), ...wiring }, (id) =>
		getColumnById(id)
	);
}

/**
 * A new analysis from the palette, wired when its inputs are unambiguous.
 * @param {string} tpType  registry key
 * @param {{ selectedNodeId?: string|null }} [opts]  the canvas selection before the add
 * @returns {{ tp: object|null, plan: object|null }}
 */
export function addAnalysis(tpType, { selectedNodeId = null } = {}) {
	const entry = appConsts.tableProcessMap.get(tpType);
	if (!entry) return { tp: null, plan: null };
	const recipe = TP_AUTO_WIRE[tpType];
	const plan = autoWireAllowed()
		? planAutoWire(recipe, currentDataSources(), { selectedNodeId })
		: null;
	if (!plan) {
		const tp = mutationService.addFreeTableProcess(tpType, buildTableProcessDefaults(entry));
		return { tp, plan: null };
	}
	const wiring = tpArgsFromPlan(plan, entry.definition?.columnIdFields);
	// Recorded as a gesture so whatever the new node does as it mounts (its output columns,
	// its metric ports) folds into the same undo step as the add.
	const tp = mutationService.record(() =>
		mutationService.addFreeTableProcess(tpType, wiredArgs(entry, wiring))
	);
	if (tp) notifyWithUndo(autoWireMessage(tp.displayName || entry.displayName, plan, recipe));
	return { tp, plan };
}

/**
 * A new plot from a palette, wired when its inputs are unambiguous.
 * @param {{ name: string, type: string, x?: number, y?: number }} plotData
 * @param {{ selectedNodeId?: string|null }} [opts]
 * @returns {{ plot: object|null, plan: object|null }}
 */
export function addPlotNode(plotData, { selectedNodeId = null } = {}) {
	const recipe = PLOT_AUTO_WIRE[plotData?.type];
	const plan = autoWireAllowed()
		? planAutoWire(recipe, currentDataSources(), { selectedNodeId })
		: null;
	if (!plan) return { plot: mutationService.addPlot(plotData), plan: null };
	const plot = mutationService.record(() => {
		const p = mutationService.addPlot(plotData);
		p?.plot?.addData?.(plotSeriesFromPlan(plan));
		return p;
	});
	if (plot) notifyWithUndo(autoWireMessage(plot.name || plotData.name, plan, recipe));
	return { plot, plan };
}

// ---- Question chains ----

/** Hours the time column covers, and how many rows it has. */
export function timeSpan(timeColId) {
	const hours = getColumnById(timeColId)?.hoursSinceStart ?? [];
	let lo = Infinity;
	let hi = -Infinity;
	let n = 0;
	for (const h of hours) {
		if (typeof h !== 'number' || !Number.isFinite(h)) continue;
		n++;
		if (h < lo) lo = h;
		if (h > hi) hi = h;
	}
	// The record's length: first to last sample plus one sampling interval, so 24 hourly
	// samples count as the whole day they cover (the last sample stands for its hour too).
	return { spanHours: n > 1 ? ((hi - lo) * n) / (n - 1) : 0, points: n };
}

function makePlot(step, colours) {
	const pos = nextPlotSpawnPosition();
	if (step.type === 'scatterplot') {
		const series = step.series.map((s, i) => ({
			x: s.x.refId,
			y: s.y.refId,
			label: s.label,
			kind: step.line ? 'line' : 'points',
			colour: colours[i % Math.max(1, colours.length)] ?? undefined
		}));
		return mutationService.addPlot(
			plotDataFromSpec({ type: 'scatterplot', title: step.title, series }, { ...pos })
		);
	}
	const p = mutationService.addPlot({ name: step.title, type: step.type, x: pos.x, y: pos.y });
	for (const s of step.series) p?.plot?.addData?.(s);
	return p;
}

/**
 * Answer a question for one data source: make its chain as ONE undo step.
 * @param {string} key  questionChains QUESTIONS key
 * @param {{ nodeId: string, name: string, columns: Array<object> }} source
 * @returns {{ ok: boolean, message: string, nodeIds: string[] }}
 */
export function answerQuestion(key, source) {
	// The session palette, for a plot of several series (the last entry is a light band colour).
	const colours = (appState.appColours ?? []).slice(0, 8);
	const timeCol = source?.columns?.find((c) => c.type === 'time');
	const plan = planQuestion(key, source, timeCol ? timeSpan(timeCol.id) : { spanHours: 0 });
	if (!plan.ok) return { ok: false, message: plan.message, nodeIds: [] };
	const nodeIds = [];
	mutationService.record(() => {
		for (const step of plan.steps) {
			if (step.kind === 'analysis') {
				const entry = appConsts.tableProcessMap.get(step.type);
				if (!entry) continue;
				const tp = mutationService.addFreeTableProcess(step.type, wiredArgs(entry, step.inputs));
				if (!tp) continue;
				const nodeId = `tableprocess_${tp.id}`;
				nodeIds.push(nodeId);
				if (!step.quickPlot) continue;
				// The node's canonical plot (the Quick-plot button's): its output columns exist from
				// the moment it is made (the TableProcess constructor creates them), so the plot can
				// be wired to them now and fills in when the node has computed.
				const spec = canonicalNodeViz({ type: 'tableprocess', tpObj: tp });
				if (spec && spec.type !== 'tableplot') {
					const p = mutationService.addPlot(
						plotDataFromSpec(spec, { ...nextPlotSpawnPosition(), sourceNodeId: nodeId })
					);
					if (p) nodeIds.push(`plot_${p.id}`);
				}
			} else if (step.kind === 'plot') {
				const p = makePlot(step, colours);
				if (p) nodeIds.push(`plot_${p.id}`);
			}
		}
	});
	if (nodeIds.length) notifyWithUndo(plan.message);
	return { ok: nodeIds.length > 0, message: plan.message, nodeIds };
}
