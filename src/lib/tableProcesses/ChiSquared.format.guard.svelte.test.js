// @ts-nocheck
// The Categorical tests node's input format, end to end through the real app.
//
// Review 2026-11-30: a new node wired to tidy one-row-per-subject data (a treatment column
// and an outcome column, 200 rows) read them as one column per group and reported
// chi-squared = 400, df = 3, p = 2.2e-86, Cramer's V = 1, on the panel and on the ports.
// Pinned here by loading a real session through the real importJson and mounting the real
// components:
//   1. a NEW node reads the format from its columns (dataFormatAuto.svelte.js);
//   2. the user's choice sticks, in one undo step;
//   3. a saved session keeps its format, and when that format cannot fit the columns the test
//      is refused and the ports are blank, never the meaningless number.
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/svelte';
import { flushSync, tick } from 'svelte';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { core, appConsts, appState, outputCoreAsJson } from '$lib/core/core.svelte.js';
import { getColumnById } from '$lib/core/Column.svelte';
import { _resetComputeOwners } from '$lib/core/computeOwners.svelte.js';
import { importJson } from '$lib/components/iconActions/Setting.svelte';
import { history } from '$lib/core/opHistory.svelte.js';
import { paramDiffWatcher } from '$lib/core/paramDiffWatcher.svelte.js';
import { mutationService } from '$lib/core/mutationService.js';
import { buildTableProcessDefaults } from '$lib/core/tpDefaults.js';
import { applyEdit } from '$lib/utils/aiEdit.js';
import { loadProcesses } from '$test/processRegistry.js';
import { loadPlots } from '$test/plotRegistry.js';
import { loadTableProcesses } from '$test/tableProcessRegistry.js';
import { setWorkerFactory } from '$lib/workers/workerPool.js';
import AppViews from '$lib/components/views/__fixtures__/AppViews.svelte';

const DEMO = join(process.cwd(), 'static/sessions/demos/demo-tp-chisquared.json');
// The demo's ChiSquared node and its two input columns, read from the shipped demo rather than
// hard-coded: a demo regeneration renumbers columns whenever an earlier demo gains an output.
const DEMO_TP = JSON.parse(readFileSync(DEMO, 'utf8')).tableProcesses.find(
	(t) => t.name === 'ChiSquared'
);
const TP_ID = DEMO_TP.id;
const A = DEMO_TP.args.xIN;
const B = DEMO_TP.args.yIN;
/** The rawData key of a column of the shipped demo. */
const rawKey = (json, id) => json.data.find((d) => d.id === id).data;

// 200 subjects, one row each: treatment A or B, outcome yes or no (75/25 v 30/70).
const TRT = [...Array(100).fill('A'), ...Array(100).fill('B')];
const OUT = [
	...Array(75).fill('yes'),
	...Array(25).fill('no'),
	...Array(30).fill('yes'),
	...Array(70).fill('no')
];
// Two independent groups of different sizes: 7 of 10 v 2 of 25.
const G1 = [...Array(7).fill('yes'), ...Array(3).fill('no')];
const G2 = [...Array(2).fill('yes'), ...Array(23).fill('no')];

class ThrowOnPost {
	postMessage() {
		throw new Error('synchronous compute in tests');
	}
	terminate() {}
}

beforeAll(async () => {
	appConsts.processMap = await loadProcesses();
	appConsts.plotMap = await loadPlots();
	appConsts.tableProcessMap = await loadTableProcesses();
	setWorkerFactory(() => new ThrowOnPost());
	history.init();
});
beforeEach(() => {
	appState.view = 'canvas';
	appState.canvasSelectedNodeId = null;
});
afterEach(() => {
	cleanup();
	paramDiffWatcher._disposeForTests();
	_resetComputeOwners();
	appState.canvasSelectedNodeId = null;
	history.clear();
});

async function settle(rounds = 8) {
	for (let i = 0; i < rounds; i++) {
		flushSync();
		await tick();
		await new Promise((r) => setTimeout(r, 20));
	}
	flushSync();
}
async function until(ok, ms = 25_000) {
	const t0 = Date.now();
	while (!ok() && Date.now() - t0 < ms) await settle(1);
	await settle(2);
}
async function load(json) {
	const view = render(AppViews);
	await settle(2);
	await importJson(json);
	await settle();
	return view;
}
function session(a, b, mutateArgs) {
	const json = JSON.parse(readFileSync(DEMO, 'utf8'));
	json.rawData[rawKey(json, A)] = a;
	json.rawData[rawKey(json, B)] = b;
	mutateArgs?.(json.tableProcesses.find((t) => t.name === 'ChiSquared').args);
	return json;
}
const saved = () => core.tableProcesses.find((t) => t.id === TP_ID);
const port = (tp, key) => getColumnById(tp.args.out[key])?.getData()?.[0];

/** A node as the palette adds it, then wired. */
async function newNode(explicit = {}) {
	const entry = appConsts.tableProcessMap.get('ChiSquared');
	const tp = mutationService.addFreeTableProcess('ChiSquared', {
		...buildTableProcessDefaults(entry, explicit),
		...explicit
	});
	tp.args.xIN = A;
	tp.args.yIN = B;
	await settle();
	return tp;
}
function formatSelect(container, tp) {
	const wrap = container.querySelector(
		`.workflow-node-wrapper[data-node-id="tableprocess_${tp.id}"]`
	);
	return [...(wrap ?? container).querySelectorAll('select')].find((s) =>
		[...s.options].some((o) => o.value === 'groups')
	);
}
async function choose(container, tp, format) {
	const select = formatSelect(container, tp);
	expect(select, 'the Input format select is shown').toBeTruthy();
	select.value = format;
	await fireEvent.change(select);
	await settle();
}

describe('the flag', () => {
	it('comes only from newNodeArgs, never from defaults, and not with an explicit format', () => {
		const entry = appConsts.tableProcessMap.get('ChiSquared');
		expect(buildTableProcessDefaults(entry).dataFormatAuto).toBe(true);
		expect(buildTableProcessDefaults(entry).dataFormat).toBe('groups');
		for (const dataFormat of ['paired', 'groups'])
			expect(buildTableProcessDefaults(entry, { dataFormat }).dataFormatAuto).toBe(false);
		expect(entry.defaults.has('dataFormatAuto')).toBe(false);
		expect(entry.defaults.get('dataFormat').val).toBe('groups');
	});
});

describe('a new node reads its input format from the columns', () => {
	it('the review case: tidy treatment and outcome columns are one row per subject', async () => {
		await load(session(TRT, OUT));
		const tp = await newNode();
		await until(() => tp.args.dataFormat === 'paired' && Number.isFinite(port(tp, 'pvalue')));
		expect(tp.args).toMatchObject({ dataFormat: 'paired', dataFormatAuto: true });
		// R: chisq.test(table(trt, out)): X-squared = 38.8170426065, df = 1,
		//    p-value = 4.65446347877e-10 (Yates); sqrt(40.6015037594 / 200) = 0.45056355689
		expect(port(tp, 'statistic')).toBeCloseTo(38.8170426065, 9);
		expect(port(tp, 'df')).toBe(1);
		expect(port(tp, 'pvalue') / 4.65446347877e-10).toBeCloseTo(1, 9);
		expect(port(tp, 'effectSize')).toBeCloseTo(0.45056355689, 10);
		expect(tp.warnings ?? []).toEqual([]);
	});

	it('two groups of different sizes stay one column per group', async () => {
		await load(session(G1, G2));
		const tp = await newNode();
		await until(() => Number.isFinite(port(tp, 'pvalue')));
		expect(tp.args).toMatchObject({ dataFormat: 'groups', dataFormatAuto: true });
		// 7/3 v 2/23, Yates: chisq.test(matrix(c(7, 2, 3, 23), 2))$p.value = 0.00119...
		expect(port(tp, 'df')).toBe(1);
		expect(port(tp, 'pvalue')).toBeLessThan(0.01);
	});

	it('equal lengths with a shared vocabulary stay one column per group (ambiguous: not guessed)', async () => {
		await load(session(G1, [...G1].reverse()));
		const tp = await newNode();
		await until(() => Number.isFinite(port(tp, 'pvalue')));
		expect(tp.args.dataFormat).toBe('groups');
	});

	it('a node created with an explicit format keeps it', async () => {
		await load(session(TRT, OUT));
		const tp = await newNode({ dataFormat: 'groups' });
		await until(() => (tp.warnings ?? []).length > 0);
		expect(tp.args).toMatchObject({ dataFormat: 'groups', dataFormatAuto: false });
	});
});

describe('the wrong format never puts a number on the ports', () => {
	it('one column per group on tidy columns: refused, every port blank, the reason on the node', async () => {
		// The saved demo holds a valid result on its ports; the format is then set to groups.
		await load(session(TRT, OUT));
		const tp = saved();
		await until(() => Number.isFinite(port(tp, 'pvalue')));
		tp.args.dataFormat = 'groups';
		await until(() => Number.isNaN(port(tp, 'pvalue')));
		for (const key of ['statistic', 'pvalue', 'df', 'effectSize', 'ciLow', 'ciHigh'])
			expect(Number.isNaN(port(tp, key)), key).toBe(true);
		expect((tp.warnings ?? []).join(' ')).toMatch(/share no values/);
		expect((tp.warnings ?? []).join(' ')).toMatch(/Two variables, one row per subject/);
	});
});

describe("the user's choice sticks", () => {
	it('choosing a format stops the following, through re-wiring, save and reload; one undo restores both', async () => {
		const { container } = await load(session(TRT, OUT));
		let tp = await newNode();
		await until(() => tp.args.dataFormat === 'paired');
		paramDiffWatcher.init();
		history.clear();
		await settle();
		await choose(container, tp, 'groups');
		expect(tp.args).toMatchObject({ dataFormat: 'groups', dataFormatAuto: false });
		expect(history.undoCount).toBe(1);
		history.undo();
		await settle();
		expect(tp.args).toMatchObject({ dataFormat: 'paired', dataFormatAuto: true });
		history.redo();
		await settle();
		expect(tp.args).toMatchObject({ dataFormat: 'groups', dataFormatAuto: false });

		tp.args.yIN = -1;
		await settle();
		tp.args.yIN = B;
		await settle();
		expect(tp.args.dataFormat).toBe('groups');

		const stored = JSON.parse(outputCoreAsJson());
		const id = tp.id;
		expect(stored.tableProcesses.find((t) => t.id === id).args).toMatchObject({
			dataFormat: 'groups',
			dataFormatAuto: false
		});
		cleanup();
		_resetComputeOwners();
		await load(stored);
		tp = core.tableProcesses.find((t) => t.id === id);
		await settle();
		expect(tp.args).toMatchObject({ dataFormat: 'groups', dataFormatAuto: false });
	});

	it('a format set by the in-app AI edit is a choice too', async () => {
		await load(session(TRT, OUT));
		const tp = await newNode();
		await until(() => tp.args.dataFormat === 'paired');
		const res = applyEdit({
			analyses: [],
			plots: [],
			bands: [],
			changes: [{ tpId: tp.id, key: 'dataFormat', value: 'groups' }]
		});
		expect(res.ok).toBe(true);
		await settle();
		expect(tp.args).toMatchObject({ dataFormat: 'groups', dataFormatAuto: false });
	});

	it('the format the node reads is not an undo step of its own', async () => {
		await load(session(G1, G2));
		const tp = await newNode();
		await until(() => Number.isFinite(port(tp, 'pvalue')));
		expect(tp.args.dataFormat).toBe('groups');
		paramDiffWatcher.init();
		history.clear();
		await settle();
		// The columns' values change to tidy one-row-per-subject data: the node follows, and
		// there is nothing to undo (an undo would put back the format the data just ruled out).
		for (const [id, values] of [
			[A, TRT],
			[B, OUT]
		]) {
			const col = getColumnById(id);
			core.rawData.set(col.data, values);
			col.rawDataVersion++;
		}
		await until(() => tp.args.dataFormat === 'paired');
		await settle();
		expect(tp.args).toMatchObject({ dataFormat: 'paired', dataFormatAuto: true });
		expect(history.undoCount).toBe(0);
	});
});

describe('saved sessions are untouched', () => {
	it('a node saved without the flag keeps its format whatever the columns look like', async () => {
		// The shipped demo: saved as one row per subject, no dataFormatAuto.
		await load(session(G1, [...G1]));
		const tp = saved();
		await settle();
		expect(tp.args.dataFormat).toBe('paired');
		expect(tp.args.dataFormatAuto).toBeFalsy();
	});

	it('a session saved before the format existed still reads as one column per group', async () => {
		await load(session(G1, G2, (args) => delete args.dataFormat));
		const tp = saved();
		await until(() => Number.isFinite(port(tp, 'pvalue')));
		expect(tp.args.dataFormat).toBe('groups');
		expect(tp.args.dataFormatAuto).toBeFalsy();
	});
});
