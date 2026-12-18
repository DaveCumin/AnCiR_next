/* global $effect */
// @ts-nocheck
// The bookkeeping oracle (shared by src/lib/_tests/bookkeepingOracle.*.guard.svelte.test.js).
//
// The bookkeeping around the analyses (the process-node graph, which nodes the hidden compute
// host mounts, every plot axis) must equal what a from-scratch build of the SAME state gives,
// after every kind of edit. Registry-iterating: each node type in the node catalogue
// (nodeCatalog.js: one spec per registered plot, column process and table process) gets its
// own small session and goes through every edit route, so a new node type is covered the day
// it is registered.
//
// Why: the performance work on this bookkeeping (vault TODO P9, P11, P12, P13; 2026-12-19)
// replaced "recompute everything on any change" with tracked, incremental updates. The risk
// in all of them is dropping a real dependency, so a wire, label, port, hidden instance or
// axis goes stale. A stale result differs from a fresh one, and this compares the two:
//   - graph: the graph a reactive reader holds (an $effect re-reading getProcessNodeGraph, as
//     WorkflowEditor does) against buildProcessNodeGraph on the current state, and the
//     canvas's drawn node ids against the fresh graph's;
//   - compute owners: every compute target has exactly one computing instance (a visible one
//     that claims it, or the host's hidden one), read off the DOM;
//   - axes: every drawn axis group of every plot against a freshly mounted copy of the same
//     plot (in jsdom text has no size, so this checks domain, ticks, labels and gridlines).
// Port positions and scroll fades need a real layout: tests/e2e/bookkeeping-oracle.spec.js.
// Mutation checks (a guard that cannot fail proves nothing): scripts/bookkeepingMutations.mjs.
import { expect } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import { flushSync, tick, mount, unmount } from 'svelte';
import {
	core,
	appConsts,
	appState,
	outputCoreAsJson,
	getProcessNodeGraph,
	freshCoreState
} from '$lib/core/core.svelte.js';
import { buildProcessNodeGraph } from '$lib/core/ProcessNode.svelte.js';
import { computeOwnerCount, _resetComputeOwners } from '$lib/core/computeOwners.svelte.js';
import { mutationService } from '$lib/core/mutationService.js';
import { history } from '$lib/core/opHistory.svelte.js';
import { Plot } from '$lib/core/Plot.svelte';
import { computeTargets } from '$lib/components/views/NodeComputeHost.svelte';
import { importJson } from '$lib/components/iconActions/Setting.svelte';
import { loadProcesses } from '$test/processRegistry.js';
import { loadPlots } from '$test/plotRegistry.js';
import { loadTableProcesses } from '$test/tableProcessRegistry.js';
import { setWorkerFactory } from '$lib/workers/workerPool.js';
import AppViews from '$lib/components/views/__fixtures__/AppViews.svelte';

class ThrowOnPost {
	postMessage() {
		throw new Error('synchronous compute in tests');
	}
	terminate() {}
}

export async function settle(rounds = 3) {
	for (let i = 0; i < rounds; i++) {
		flushSync();
		await tick();
		// Past the compute host's grace period (50 ms) on the last round.
		await new Promise((r) => setTimeout(r, i === rounds - 1 ? 60 : 5));
	}
	flushSync();
}

let tracked = null;
let stopTracking = null;

export async function setupOracle() {
	appConsts.processMap = await loadProcesses();
	appConsts.plotMap = await loadPlots();
	appConsts.tableProcessMap = await loadTableProcesses();
	setWorkerFactory(() => new ThrowOnPost());
	appState.view = 'canvas';
	appState.canvasSelectedNodeId = null;
	stopTracking = $effect.root(() => {
		$effect(() => {
			tracked = getProcessNodeGraph();
		});
	});
}

export function teardownOracle() {
	stopTracking?.();
	cleanup();
	_resetComputeOwners();
}

// --- normalisation: compare what a user can see, not object identities --------------------------
const plainOnly = (_k, v) =>
	v && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) !== Object.prototype
		? '[obj]'
		: v;
function normGraph(g) {
	return {
		nodes: (g?.nodes ?? [])
			.map((n) => ({
				id: n.id,
				label: n.label,
				sublabel: n.sublabel ?? '',
				type: n.type,
				refId: n.refId ?? null,
				ports: JSON.stringify(n.ports, plainOnly)
			}))
			.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
		connections: (g?.connections ?? [])
			.map((c) => `${c.fromId}|${c.fromPort}|${c.toId}|${c.toPort}|${c.type}`)
			.sort()
	};
}

const wrapper = (nodeId) =>
	document.querySelector(`.workflow-node-wrapper[data-node-id="${nodeId}"]`);

function expectGraphFresh(route) {
	const fresh = buildProcessNodeGraph(core, appConsts);
	expect(normGraph(tracked), `${route}: live graph`).toEqual(normGraph(fresh));
	const drawn = [...document.querySelectorAll('.workflow-node-wrapper[data-node-id]')]
		.map((el) => el.getAttribute('data-node-id'))
		.sort();
	const expected = fresh.nodes
		.filter((n) => !(n.type === 'composite' && !n.compositeObj?.collapsed))
		.map((n) => n.id)
		.sort();
	expect(drawn, `${route}: canvas nodes`).toEqual(expected);
}

function expectOneWriterEach(route) {
	for (const t of computeTargets(core)) {
		const hidden = document.querySelectorAll(
			`.node-compute-host [data-compute-key="${t.key}"]`
		).length;
		const claims = computeOwnerCount(t.key);
		expect(hidden, `${route}: ${t.key} hidden instances (claims ${claims})`).toBe(
			claims > 0 ? 0 : 1
		);
	}
}

function axisMarkup(root) {
	return [...root.querySelectorAll('g[class^="axis-"]')].map((g) =>
		g.outerHTML.replace(/\s?svelte-[a-z0-9]+/g, '')
	);
}

async function expectAxesFresh(route) {
	const pairs = [];
	for (const plot of core.plots) {
		const el = wrapper(`plot_${plot.id}`)?.querySelector('.plot-preview-inner');
		if (!el || el.classList.contains('hidden-empty')) continue;
		const live = axisMarkup(el);
		if (live.length === 0) continue;
		const target = document.createElement('div');
		document.body.appendChild(target);
		const Comp = appConsts.plotMap.get(plot.type)?.plot;
		pairs.push({
			plot,
			live,
			target,
			inst: mount(Comp, { target, props: { theData: plot, which: 'plot' } })
		});
	}
	if (pairs.length === 0) return;
	await settle(1);
	for (const { plot, live, target, inst } of pairs) {
		const fresh = axisMarkup(target);
		unmount(inst);
		target.remove();
		expect(live, `${route}: axes of plot_${plot.id} (${plot.type})`).toEqual(fresh);
	}
}

export async function expectAllFresh(route) {
	await settle();
	expectGraphFresh(route);
	expectOneWriterEach(route);
	await expectAxesFresh(route);
}

// --- the edit routes ---------------------------------------------------------------------------------

/** A numeric setting that is not a wire or an output map. */
function numericSetting(args) {
	for (const [k, v] of Object.entries(args ?? {})) {
		if (/IN$|^out$|Id$|Ids$|^x$|^y$/.test(k)) continue;
		if (typeof v === 'number' && Number.isFinite(v)) return k;
	}
	return null;
}

function firstWire(args) {
	for (const [k, v] of Object.entries(args ?? {})) {
		if (!/IN$/.test(k)) continue;
		if (typeof v === 'number' && v >= 0) return { k, v };
		if (Array.isArray(v) && v.length && typeof v[0] === 'number') return { k, v: [...v] };
	}
	return null;
}

async function undoRedo(route) {
	history.undo();
	await expectAllFresh(`${route}, undo`);
	history.redo();
	await expectAllFresh(`${route}, redo`);
	history.undo();
	await settle(1);
}

/** A scatter plot of two of `colIds` (the wire route into a plot). */
function plotOf(colIds) {
	const [x, y] = colIds.length > 1 ? colIds : [colIds[0], colIds[0]];
	const p = new Plot({ name: 'scatterplot', type: 'scatterplot' });
	p.plot.addData({ x: { refId: x }, y: { refId: y } });
	core.plots.push(p);
	return p;
}

/**
 * Every edit route for one node, built by `build()` (which adds it and its inputs to an
 * empty session and returns a handle `{ kind, id }`), checked against a fresh build after each.
 */
export async function runRoutes(name, build) {
	Object.assign(core, freshCoreState());
	history.clear();
	render(AppViews);
	await settle(2);

	// add node (built into the live, mounted session)
	const h = build();
	await expectAllFresh(`${name}: add`);

	// wire its outputs into a plot (a table process or column process with numeric outputs)
	const outIds = () => {
		if (h.kind === 'tableprocess') {
			const tp = core.tableProcesses.find((t) => t.id === h.id);
			return Object.values(tp?.args?.out ?? {}).filter((id) => typeof id === 'number' && id >= 0);
		}
		return [];
	};
	if (outIds().length) {
		plotOf(outIds().slice(0, 2));
		await expectAllFresh(`${name}: plot of its outputs`);
	}

	// session load: save what is open and load it back
	const json = JSON.parse(outputCoreAsJson());
	await importJson(json);
	await expectAllFresh(`${name}: load`);

	const tp = () => core.tableProcesses.find((t) => t.id === h.id);
	const plot = () => core.plots.find((p) => p.id === h.id);
	const proc = () => computeTargets(core).find((t) => t.key === `process_${h.id}`)?.obj;

	// setting edit (recorded, so undo and redo are routes too)
	if (h.kind === 'tableprocess' && numericSetting(tp()?.args)) {
		const key = numericSetting(tp().args);
		const v = tp().args[key];
		mutationService.setFreeTableProcessArg(h.id, key, v === 0 ? 1 : v + 1);
		await expectAllFresh(`${name}: edit ${key}`);
		await undoRedo(`${name}: edit ${key}`);
	} else if (h.kind === 'process' && numericSetting(proc()?.args)) {
		const p = proc();
		const key = numericSetting(p.args);
		const v = p.args[key];
		p.args[key] = v === 0 ? 1 : v + 1;
		await expectAllFresh(`${name}: edit ${key}`);
		p.args[key] = v;
		await expectAllFresh(`${name}: edit ${key} back`);
	} else if (h.kind === 'plot') {
		const axis = plot()?.plot?.xAxis ?? plot()?.plot?.yAxis;
		if (axis && typeof axis.nticks === 'number') {
			const was = axis.nticks;
			axis.nticks = was + 3;
			await expectAllFresh(`${name}: axis ticks`);
			axis.nticks = was;
			await expectAllFresh(`${name}: axis ticks back`);
		}
		// Axis limits: two ranges with the same tick count and different tick values, so a
		// draw that tracked only the count would keep the old labels.
		const inner = plot()?.plot;
		// (Class $state fields are accessors, not own keys: look them up by name.)
		const limsKey = ['xlimsIN', 'ylimsIN', 'ylimsLeftIN', 'periodlimsIN', 'laglimsIN'].find(
			(k) => Array.isArray(inner?.[k]) && inner[k].length === 2
		);
		if (limsKey) {
			const was = [...inner[limsKey]];
			inner[limsKey] = [0, 10];
			await expectAllFresh(`${name}: ${limsKey} 0 to 10`);
			inner[limsKey] = [100, 110];
			await expectAllFresh(`${name}: ${limsKey} 100 to 110`);
			inner[limsKey] = was;
			await expectAllFresh(`${name}: ${limsKey} back`);
		}
		mutationService.setPlotProperty(h.id, 'width', (plot().width ?? 400) + 40);
		await expectAllFresh(`${name}: width`);
		await undoRedo(`${name}: width`);
	}

	// rename: an output of the node, else the first column it reads
	const renameTarget =
		outIds()[0] ??
		(h.kind === 'plot'
			? (plot()?.plot?.data?.[0]?.y?.refId ?? plot()?.plot?.columnRefs?.[0])
			: core.data[0]?.id);
	if (typeof renameTarget === 'number' && renameTarget >= 0) {
		mutationService.renameColumn(renameTarget, `renamed ${renameTarget}`);
		await expectAllFresh(`${name}: rename column ${renameTarget}`);
		await undoRedo(`${name}: rename column ${renameTarget}`);
	}

	// unwire an input and wire it back
	if (h.kind === 'tableprocess') {
		const w = firstWire(tp()?.args);
		if (w) {
			mutationService.setFreeTableProcessArg(h.id, w.k, Array.isArray(w.v) ? [] : -1);
			await expectAllFresh(`${name}: unwire ${w.k}`);
			mutationService.setFreeTableProcessArg(h.id, w.k, w.v);
			await expectAllFresh(`${name}: wire ${w.k}`);
		}
	}

	// delete the node, and undo the delete
	if (h.kind === 'tableprocess') {
		mutationService.removeFreeTableProcess(h.id);
		await expectAllFresh(`${name}: delete`);
		history.undo();
		await expectAllFresh(`${name}: delete, undo`);
	} else if (h.kind === 'plot') {
		mutationService.removePlot(h.id);
		await expectAllFresh(`${name}: delete`);
		history.undo();
		await expectAllFresh(`${name}: delete, undo`);
	}

	cleanup();
	_resetComputeOwners();
}
