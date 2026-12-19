// @ts-nocheck
// The bookkeeping around the analyses must cost work in proportion to what changed, not to the
// size of the session (vault TODO P9, P11, P12, P13; 2026-12-19). Work is COUNTED here, not
// timed (timing tests flake), through opCounts.js, the same way columnNamerScaling counts
// column reads.
//
// Measured on exemplar 37 (208 canvas nodes) before the fixes: the compute host re-walked the
// whole session 9,539 times in one load (P11), the process-node graph was rebuilt 206 times in a
// load and 4 times per edit (P9), axes redrew 3,203 times in a load and about 7 times per axis
// per edit, the edited plot's or not (P12), and port publishing read the layout 9,314 times (P13).
//
// The session: k binning analyses, each with a scatter plot of its output. Loaded through the
// real importJson into the mounted views (canvas, compute host), as a user loads a file.
import { writeFileSync } from 'node:fs';
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import { flushSync, tick } from 'svelte';
import { core, appConsts, appState, outputCoreAsJson, freshCoreState } from './core.svelte.js';
import { Column } from './Column.svelte';
import { TableProcess } from './TableProcess.svelte';
import { Plot } from './Plot.svelte';
import { opCounts, resetOpCounts } from './opCounts.js';
import { _resetComputeOwners } from './computeOwners.svelte.js';
import { mutationService } from './mutationService.js';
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

async function settle(rounds = 4) {
	for (let i = 0; i < rounds; i++) {
		flushSync();
		await tick();
		await new Promise((r) => setTimeout(r, i === rounds - 1 ? 80 : 10));
	}
	flushSync();
}

const N = 40;
function col(name, values) {
	const c = new Column({ type: 'number', data: -1 });
	c.customName = name;
	core.rawData.set(c.id, values);
	c.data = c.id;
	core.data.push(c);
	return c.id;
}

/** The session file for k analyses with a plot each (built once, then saved). */
async function sessionJson(k) {
	Object.assign(core, freshCoreState());
	render(AppViews);
	await settle();
	const tps = [];
	for (let i = 0; i < k; i++) {
		const x = col(
			`time ${i}`,
			Array.from({ length: N }, (_, j) => j)
		);
		const y = col(
			`activity ${i}`,
			Array.from({ length: N }, (_, j) => 50 + 40 * Math.sin(j / 4 + i))
		);
		const tp = new TableProcess(
			{
				name: 'BinnedData',
				args: {
					xIN: x,
					yIN: [y],
					binMode: 'uniform',
					binSize: 2,
					binStart: 0,
					stepSize: 2,
					diffStep: false,
					cuts: [],
					aggFunction: 'mean',
					preProcesses: [],
					out: { binnedx: -1 }
				}
			},
			null
		);
		core.tableProcesses.push(tp);
		tps.push(tp);
	}
	await settle(6);
	for (const tp of tps) {
		const outs = Object.values(tp.args.out).filter((id) => id >= 0);
		const p = new Plot({ name: 'scatterplot', type: 'scatterplot' });
		p.plot.addData({ x: { refId: outs[0] }, y: { refId: outs[1] } });
		core.plots.push(p);
	}
	await settle(6);
	const json = JSON.parse(outputCoreAsJson());
	cleanup();
	_resetComputeOwners();
	return json;
}

/** Counts for one load of `json`, and for one setting edit after it. */
async function measure(json) {
	render(AppViews);
	await settle();
	resetOpCounts();
	await importJson(json);
	await settle(8);
	const load = { ...opCounts };
	resetOpCounts();
	// A setting that changes the values, not the outputs (a bin size change re-creates the
	// bin column, which is a real change of shape).
	core.tableProcesses[0].args.aggFunction = 'median';
	await settle(8);
	const edit = { ...opCounts };
	// A rename: the graph changes (a label), and every plot is handed its props again.
	resetOpCounts();
	const renamed = Object.values(core.tableProcesses[0].args.out).find((id) => id >= 0);
	mutationService.renameColumn(renamed, 'a renamed output');
	await settle(8);
	const rename = { ...opCounts };
	cleanup();
	_resetComputeOwners();
	return {
		load,
		edit,
		rename,
		targets: core.tableProcesses.length + core.plots.length,
		axes: 2 * core.plots.length
	};
}

beforeAll(async () => {
	appConsts.processMap = await loadProcesses();
	appConsts.plotMap = await loadPlots();
	appConsts.tableProcessMap = await loadTableProcesses();
	setWorkerFactory(() => new ThrowOnPost());
	appState.view = 'canvas';
	appState.canvasSelectedNodeId = null;
}, 60_000);

afterEach(() => {
	cleanup();
	_resetComputeOwners();
});

describe('bookkeeping work grows with what changed, not with the session', () => {
	it('per load and per edit, at 8 and 32 analyses', async () => {
		const small = await measure(await sessionJson(8));
		const large = await measure(await sessionJson(32));
		const report = JSON.stringify({ small, large });
		if (process.env.BOOKKEEPING_COUNTS_OUT)
			writeFileSync(process.env.BOOKKEEPING_COUNTS_OUT, report);

		// P11: the claim test runs a bounded number of times per target over a whole load
		// (it re-ran for every target on every claim: quadratic), and the session is walked
		// for its targets only when the set of nodes changes.
		expect(large.load.unclaimed, report).toBeLessThanOrEqual(2 * large.targets);
		expect(large.load.targetWalks, report).toBeLessThanOrEqual(large.targets + 20);
		expect(large.edit.unclaimed, report).toBeLessThanOrEqual(4);
		expect(large.rename.unclaimed, report).toBeLessThanOrEqual(4);
		expect(large.edit.targetWalks, report).toBeLessThanOrEqual(2);

		// P9: a setting edit rebuilds the graph at most once (base: twice, plus a JSON hash of
		// every setting of every node on each read). The one rebuild is real: the column namer
		// re-runs on a setting edit because a display name may carry a setting, and the graph
		// carries the names. A load rebuilds a bounded number of times per node added.
		expect(large.edit.graphBuilds, report).toBeLessThanOrEqual(1);
		expect(large.load.graphBuilds, report).toBeLessThanOrEqual(large.targets + 20);

		// P12: an edit changes one plot (2 axes); the other plots' axes do not redraw, even
		// when the graph is rebuilt (the rename). A load draws each axis a bounded number of
		// times (measured 2026-12-19 at 32 analyses: 4 per axis, against 25 before the fix).
		expect(large.edit.axisRuns, report).toBeLessThanOrEqual(4);
		expect(large.rename.axisRuns, report).toBeLessThanOrEqual(4);
		expect(large.load.axisRuns, report).toBeLessThanOrEqual(5 * large.axes);

		// P13: layout is read a bounded number of times per edit, whatever the session size.
		expect(large.edit.layoutReads, report).toBeLessThanOrEqual(small.edit.layoutReads + 4);

		// Linear, not quadratic: four times the nodes costs at most about four times the work.
		for (const k of ['unclaimed', 'graphBuilds', 'axisRuns', 'layoutReads']) {
			expect(large.load[k], `${k}: ${report}`).toBeLessThanOrEqual(5 * small.load[k] + 20);
		}
	}, 300_000);
});
