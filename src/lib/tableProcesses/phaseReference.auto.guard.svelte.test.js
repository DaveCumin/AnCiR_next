// @ts-nocheck
// The phase reference of a new node, end to end through the real app (review 2026-11-30,
// biology undergraduate persona, item 7; David's decision: clock time by default).
//
// "Acrophase 5.31 h" on a record that starts at 08:00 is 13:19 on the clock, and students read
// the 5.31 as a clock time. So a NEW node whose x is a time column reports its phases as clock
// time of day (tableProcesses/phaseReferenceAuto.svelte.js). Four things must hold, and are
// pinned here by loading real sessions through the real importJson and mounting the real
// components:
//   1. a new node on a time x reports clock time, in the x column's zone; on a number x it
//      keeps "since first sample";
//   2. saved sessions are untouched: a node saved before this (no `phaseReferenceAuto`) keeps
//      its reference and its numbers, whether it stored 'start', 'clock' or nothing at all;
//   3. the user's choice sticks, through re-wiring, save and reload, in one undo step;
//   4. the node card says which reference a row is in, and shows clock time as HH:MM beside
//      the decimal hours the port carries.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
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
import { timeOriginMs, clockHourOfDay } from '$lib/utils/phaseReference.js';
import { wrapToPeriod } from '$lib/utils/cosinorAddons.js';
import { clockHHMM } from '$lib/utils/clockTimeFormat.js';
import { loadProcesses } from '$test/processRegistry.js';
import { loadPlots } from '$test/plotRegistry.js';
import { loadTableProcesses } from '$test/tableProcessRegistry.js';
import { setWorkerFactory } from '$lib/workers/workerPool.js';
import AppViews from '$lib/components/views/__fixtures__/AppViews.svelte';

// A zoned time column ("hive time", Pacific/Auckland), its activity, and a zone-less one.
const SESSION = join(process.cwd(), 'tools/parity/sessions/parity-zoned-time.json');
const TIME = 1; // 'hive time', Pacific/Auckland
const ACT = 2; // 'activity'
const ZONE = 'Pacific/Auckland';
const START_ROW = 29; // 15 min samples: the record then starts at 07:15
const SAVED_COSINOR = 1; // fixed 24 h cosinor on TIME / ACT, stored with phaseReference 'clock'

const PHASE_NODES = [
	'Cosinor',
	'NonparametricRA',
	'MovingAnalysis',
	'AverageProfile',
	'FitFunction',
	'DoubleLogistic',
	'RectangularWave'
];

// Each test loads a real session (some load two) and waits for real fits.
vi.setConfig({ testTimeout: 60000 });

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

/** The session as saved, with the saved Cosinor's args changed by `mutate` (a legacy save). */
function session(mutate) {
	const json = JSON.parse(readFileSync(SESSION, 'utf8'));
	// The saved record starts at local midnight, where clock time and "since first sample" are
	// the same number. Start it at 07:15 instead, so the two references differ.
	json.rawData[TIME] = json.rawData[TIME].slice(START_ROW);
	json.rawData[ACT] = json.rawData[ACT].slice(START_ROW);
	mutate?.(json.tableProcesses.find((t) => t.id === SAVED_COSINOR).args, json);
	return json;
}

const out = (tp, key, i = 0) => getColumnById(tp.args.out?.[key])?.getData()?.[i];

/** A node as the palette adds it (defaults + newNodeArgs), then wired. */
async function newNode(name, wiring, explicit = {}) {
	const entry = appConsts.tableProcessMap.get(name);
	const tp = mutationService.addFreeTableProcess(name, {
		...buildTableProcessDefaults(entry, explicit),
		...explicit
	});
	Object.assign(tp.args, wiring);
	await settle();
	return tp;
}
const newCosinor = async (wiring, explicit = {}) => {
	const tp = await newNode('Cosinor', wiring, {
		useFixedPeriod: true,
		fixedPeriod: 24,
		...explicit
	});
	await until(() => Number.isFinite(out(tp, 'acrophase')));
	return tp;
};

/** The clock hour of the record's first sample, in the column's zone. */
const originClockHour = () => clockHourOfDay(timeOriginMs(getColumnById(TIME)), ZONE);

/** The node's own Phase reference select (the canvas node and the panel each mount one). */
function referenceSelect(container, tp) {
	const wrap = container.querySelector(
		`.workflow-node-wrapper[data-node-id="tableprocess_${tp.id}"]`
	);
	return [...(wrap ?? container).querySelectorAll('select')].find((s) =>
		[...s.options].some((o) => o.value === 'clock' && o.textContent.trim() === 'Clock time of day')
	);
}
async function choose(container, tp, reference) {
	const select = referenceSelect(container, tp);
	expect(select, 'the Phase reference select is shown').toBeTruthy();
	select.value = reference;
	await fireEvent.change(select);
	await settle();
}
/**
 * The value shown on the node card's metric row whose label starts with `label`, or null. A
 * rhythm node's metric rows sit under "Details", closed until opened (U35): a closed one is
 * opened here, so the rows show on the next render (callers poll with `until`).
 */
function rowText(container, tp, label) {
	const wrap = container.querySelector(
		`.workflow-node-wrapper[data-node-id="tableprocess_${tp.id}"]`
	);
	wrap?.querySelector('button.metrics-header[aria-expanded="false"]')?.click();
	const text = (el) => el?.textContent.replace(/\s+/g, ' ').trim() ?? '';
	const row = [...(wrap?.querySelectorAll('.metric-row') ?? [])].find((r) =>
		text(r.querySelector('.row-name')).startsWith(label)
	);
	return row ? text(row.querySelector('.metric-value')) : null;
}
const cardText = (container, tp) =>
	container
		.querySelector(`.workflow-node-wrapper[data-node-id="tableprocess_${tp.id}"]`)
		?.textContent.replace(/\s+/g, ' ') ?? '';

describe('the flag', () => {
	it('comes only from newNodeArgs, never from defaults, and not with an explicit reference', () => {
		for (const name of PHASE_NODES) {
			const entry = appConsts.tableProcessMap.get(name);
			const args = buildTableProcessDefaults(entry);
			expect(args.phaseReferenceAuto, name).toBe(true);
			// Until an x is wired the stored reference is the old default.
			expect(args.phaseReference, name).toBe('start');
			for (const phaseReference of ['start', 'clock'])
				expect(buildTableProcessDefaults(entry, { phaseReference }).phaseReferenceAuto, name).toBe(
					false
				);
			expect(entry.defaults.has('phaseReferenceAuto'), name).toBe(false);
			expect(entry.defaults.get('phaseReference').val, name).toBe('start');
		}
	});

	it('keeps what each node already gave a new node', () => {
		const of = (name, explicit) =>
			buildTableProcessDefaults(appConsts.tableProcessMap.get(name), explicit);
		expect(of('Cosinor').periodRangeAuto).toBe(true);
		expect(of('Cosinor', { minPeriod: 20 }).periodRangeAuto).toBe(false);
		expect(of('FitFunction').periodRangeAuto).toBe(true);
		expect(of('NonparametricRA').fullDays).toBe(true);
		expect(of('MovingAnalysis')).toMatchObject({ npcraFullDays: true, pgBinSizeAuto: true });
	});
});

describe('a new node reports clock time on a time column', () => {
	it('Cosinor: the acrophase is the clock time of the peak, in the column’s zone', async () => {
		await load(session());
		const clock = await newCosinor({ xIN: TIME, yIN: [ACT] });
		await until(() => clock.args.phaseReference === 'clock');
		expect(clock.args).toMatchObject({ phaseReference: 'clock', phaseReferenceAuto: true });
		// The same fit, asked for since the first sample.
		const start = await newCosinor({ xIN: TIME, yIN: [ACT] }, { phaseReference: 'start' });
		expect(start.args).toMatchObject({ phaseReference: 'start', phaseReferenceAuto: false });

		const offset = originClockHour();
		expect(offset).toBeCloseTo(7.25, 9); // 07:15 in Pacific/Auckland
		await until(
			() =>
				Math.abs(out(clock, 'acrophase') - wrapToPeriod(out(start, 'acrophase') + offset, 24)) <
				1e-9
		);
		for (const key of ['acrophase', 'bathyphase', 'acrophase_ciLow', 'acrophase_ciHigh']) {
			expect(out(clock, key), key).toBeCloseTo(wrapToPeriod(out(start, key) + offset, 24), 9);
		}
		// Only the phases move: the fit is the same fit.
		for (const key of ['mesor', 'amplitude', 'rsquared', 'pvalue', 'period']) {
			expect(out(clock, key), key).toBe(out(start, key));
		}
		// And it equals the node the session saved with the reference spelled out.
		const saved = core.tableProcesses.find((t) => t.id === SAVED_COSINOR);
		await until(() => Number.isFinite(out(saved, 'acrophase')));
		expect(out(clock, 'acrophase')).toBeCloseTo(out(saved, 'acrophase'), 9);
	});

	it('Nonparametric RA: the M10 and L5 onsets are clock times', async () => {
		await load(session());
		const clock = await newNode('NonparametricRA', { xIN: TIME, yIN: [ACT] });
		await until(
			() => clock.args.phaseReference === 'clock' && Number.isFinite(out(clock, 'M10onset'))
		);
		expect(clock.args).toMatchObject({ phaseReference: 'clock', phaseReferenceAuto: true });
		const start = await newNode(
			'NonparametricRA',
			{ xIN: TIME, yIN: [ACT] },
			{ phaseReference: 'start' }
		);
		await until(() => Number.isFinite(out(start, 'M10onset')));
		const offset = originClockHour();
		for (const key of ['M10onset', 'L5onset']) {
			expect(out(clock, key), key).toBeCloseTo(wrapToPeriod(out(start, key) + offset, 24), 9);
		}
		for (const key of ['IS', 'IV', 'RA', 'M10', 'L5']) {
			expect(out(clock, key), key).toBe(out(start, key));
		}
	});

	it('every other node with a phase reference follows its x too', async () => {
		await load(session());
		for (const name of PHASE_NODES.filter((n) => n !== 'Cosinor' && n !== 'NonparametricRA')) {
			const tp = await newNode(name, { xIN: TIME, yIN: [ACT] });
			await until(() => tp.args.phaseReference === 'clock');
			expect(tp.args, name).toMatchObject({ phaseReference: 'clock', phaseReferenceAuto: true });
		}
	});

	it('a number x keeps "since first sample", with no clock-time warning', async () => {
		await load(session());
		// The activity column as x: a plain number column.
		const tp = await newCosinor({ xIN: ACT, yIN: [ACT] });
		expect(tp.args).toMatchObject({ phaseReference: 'start', phaseReferenceAuto: true });
		expect((tp.warnings ?? []).filter((w) => /Clock time of day/.test(w))).toEqual([]);
	});

	it('re-wiring x while still following moves the reference with it', async () => {
		await load(session());
		const tp = await newCosinor({ xIN: ACT, yIN: [ACT] });
		expect(tp.args.phaseReference).toBe('start');
		tp.args.xIN = TIME;
		await until(() => tp.args.phaseReference === 'clock');
		expect(tp.args.phaseReference).toBe('clock');
		tp.args.xIN = ACT;
		await until(() => tp.args.phaseReference === 'start');
		expect(tp.args).toMatchObject({ phaseReference: 'start', phaseReferenceAuto: true });
	});

	it('the reference the node reads is not an undo step of its own', async () => {
		await load(session());
		const tp = await newCosinor({ xIN: ACT, yIN: [ACT] });
		paramDiffWatcher.init();
		history.clear();
		await settle();
		mutationService.setFreeTableProcessArg(tp.id, 'xIN', TIME);
		await until(() => tp.args.phaseReference === 'clock');
		await settle();
		expect(history.undoCount).toBe(1); // the wiring, and nothing for the reference
	});
});

describe('saved sessions keep their reference and their numbers', () => {
	/** The saved Cosinor's acrophase in each reference, from a session that states it. */
	async function reference(phaseReference) {
		await load(session((a) => (a.phaseReference = phaseReference)));
		const tp = core.tableProcesses.find((t) => t.id === SAVED_COSINOR);
		await until(() => Number.isFinite(out(tp, 'acrophase')));
		const value = out(tp, 'acrophase');
		cleanup();
		_resetComputeOwners();
		return value;
	}

	it('a node saved with no reference at all (before the option) stays "since first sample"', async () => {
		const expected = await reference('start');
		const { container } = await load(session((a) => delete a.phaseReference));
		const tp = core.tableProcesses.find((t) => t.id === SAVED_COSINOR);
		await until(() => Number.isFinite(out(tp, 'acrophase')));
		expect(tp.args.phaseReference ?? 'start').toBe('start');
		expect(tp.args.phaseReferenceAuto ?? false).toBe(false);
		expect(out(tp, 'acrophase')).toBe(expected);
		// Not written back on save either.
		const args = JSON.parse(outputCoreAsJson()).tableProcesses.find(
			(t) => t.id === SAVED_COSINOR
		).args;
		expect(args.phaseReference ?? 'start').toBe('start');
		expect(args.phaseReferenceAuto ?? false).toBe(false);
		// The card names the reference the number is in (once its Details are open).
		await until(() => !!rowText(container, tp, 'Acrophase (h after start)'));
		expect(rowText(container, tp, 'Acrophase (h after start)')).toMatch(/^\d+(\.\d+)?$/);
		expect(cardText(container, tp)).not.toContain('clock time');
	});

	it('a node saved "since first sample" on a time x is not moved to clock time', async () => {
		const expected = await reference('start');
		await load(session((a) => (a.phaseReference = 'start')));
		const tp = core.tableProcesses.find((t) => t.id === SAVED_COSINOR);
		await until(() => Number.isFinite(out(tp, 'acrophase')));
		await settle();
		expect(tp.args.phaseReference).toBe('start');
		expect(tp.args.phaseReferenceAuto ?? false).toBe(false);
		expect(out(tp, 'acrophase')).toBe(expected);
	});

	it('a node saved in clock time stays in clock time, and differs from "since first sample"', async () => {
		const start = await reference('start');
		await load(session());
		const tp = core.tableProcesses.find((t) => t.id === SAVED_COSINOR);
		await until(() => Number.isFinite(out(tp, 'acrophase')));
		expect(tp.args.phaseReference).toBe('clock');
		expect(out(tp, 'acrophase')).toBeCloseTo(wrapToPeriod(start + originClockHour(), 24), 9);
		expect(out(tp, 'acrophase')).not.toBeCloseTo(start, 3);
	});

	it('a saved Nonparametric RA with no reference keeps its onsets', async () => {
		// Saved by this build "since first sample", then stripped of the arg as an old save.
		await load(session());
		const made = await newNode(
			'NonparametricRA',
			{ xIN: TIME, yIN: [ACT] },
			{ phaseReference: 'start' }
		);
		await until(() => Number.isFinite(out(made, 'M10onset')));
		const onsets = [out(made, 'M10onset'), out(made, 'L5onset')];
		const stored = JSON.parse(outputCoreAsJson());
		const args = stored.tableProcesses.find((t) => t.id === made.id).args;
		delete args.phaseReference;
		delete args.phaseReferenceAuto;
		const id = made.id;
		cleanup();
		_resetComputeOwners();

		await load(stored);
		const tp = core.tableProcesses.find((t) => t.id === id);
		await until(() => Number.isFinite(out(tp, 'M10onset')));
		await settle();
		expect(tp.args.phaseReference ?? 'start').toBe('start');
		expect(tp.args.phaseReferenceAuto ?? false).toBe(false);
		expect([out(tp, 'M10onset'), out(tp, 'L5onset')]).toEqual(onsets);
	});
});

describe("the user's choice sticks", () => {
	it('choosing "Since first sample" stops the following: re-wiring, save and reload', async () => {
		const { container } = await load(session());
		let tp = await newCosinor({ xIN: TIME, yIN: [ACT] });
		await until(() => tp.args.phaseReference === 'clock');
		const clock = out(tp, 'acrophase');
		await choose(container, tp, 'start');
		expect(tp.args).toMatchObject({ phaseReference: 'start', phaseReferenceAuto: false });
		await until(() => Math.abs(out(tp, 'acrophase') - clock) > 1e-6);

		tp.args.xIN = ACT;
		await settle();
		tp.args.xIN = TIME;
		await settle();
		expect(tp.args.phaseReference).toBe('start');

		const stored = JSON.parse(outputCoreAsJson());
		expect(stored.tableProcesses.find((t) => t.id === tp.id).args).toMatchObject({
			phaseReference: 'start',
			phaseReferenceAuto: false
		});
		const id = tp.id;
		cleanup();
		_resetComputeOwners();
		await load(stored);
		tp = core.tableProcesses.find((t) => t.id === id);
		await until(() => Number.isFinite(out(tp, 'acrophase')));
		await settle();
		expect(tp.args).toMatchObject({ phaseReference: 'start', phaseReferenceAuto: false });
	});

	it('a node still following survives save and reload, with the reference it resolved', async () => {
		await load(session());
		let tp = await newCosinor({ xIN: TIME, yIN: [ACT] });
		await until(() => tp.args.phaseReference === 'clock');
		const value = out(tp, 'acrophase');
		const stored = JSON.parse(outputCoreAsJson());
		expect(stored.tableProcesses.find((t) => t.id === tp.id).args).toMatchObject({
			phaseReference: 'clock',
			phaseReferenceAuto: true
		});
		const id = tp.id;
		cleanup();
		_resetComputeOwners();
		await load(stored);
		tp = core.tableProcesses.find((t) => t.id === id);
		await until(() => Number.isFinite(out(tp, 'acrophase')));
		expect(tp.args).toMatchObject({ phaseReference: 'clock', phaseReferenceAuto: true });
		expect(out(tp, 'acrophase')).toBeCloseTo(value, 9);
	});

	it('one undo of the choice gives back the reference it replaced, and the following', async () => {
		const { container } = await load(session());
		const tp = await newCosinor({ xIN: TIME, yIN: [ACT] });
		await until(() => tp.args.phaseReference === 'clock');
		paramDiffWatcher.init();
		history.clear();
		await settle();
		await choose(container, tp, 'start');
		expect(tp.args).toMatchObject({ phaseReference: 'start', phaseReferenceAuto: false });
		expect(history.undoCount).toBe(1);
		history.undo();
		await settle();
		expect(tp.args).toMatchObject({ phaseReference: 'clock', phaseReferenceAuto: true });
		history.redo();
		await settle();
		expect(tp.args).toMatchObject({ phaseReference: 'start', phaseReferenceAuto: false });
	});

	it('a reference set by the in-app AI edit is a choice too', async () => {
		await load(session());
		const tp = await newCosinor({ xIN: TIME, yIN: [ACT] });
		await until(() => tp.args.phaseReference === 'clock');
		paramDiffWatcher.init();
		history.clear();
		await settle();
		const res = applyEdit({
			analyses: [],
			plots: [],
			bands: [],
			changes: [{ tpId: tp.id, key: 'phaseReference', value: 'start' }]
		});
		expect(res.ok).toBe(true);
		await settle();
		expect(tp.args).toMatchObject({ phaseReference: 'start', phaseReferenceAuto: false });
		expect(history.undoCount).toBe(1);
	});
});

describe('the node card says which reference a row is in', () => {
	it('clock time: HH:MM, the decimal hours on hover; the reference in the label', async () => {
		const { container } = await load(session());
		const tp = await newCosinor({ xIN: TIME, yIN: [ACT] });
		await until(() => tp.args.phaseReference === 'clock');
		await until(() => !!rowText(container, tp, 'Acrophase (clock time, h)'));
		const acro = out(tp, 'acrophase');
		// The clock reading once (U35); the decimal hours the port carries are in the hover text.
		expect(rowText(container, tp, 'Acrophase (clock time, h)')).toBe(clockHHMM(acro));
		const acroRow = [
			...container.querySelectorAll(
				`.workflow-node-wrapper[data-node-id="tableprocess_${tp.id}"] .metric-row`
			)
		].find((r) => r.querySelector('.row-name')?.textContent.includes('Acrophase (clock time, h)'));
		expect(acroRow.querySelector('.metric-value').getAttribute('title')).toBe(
			`${clockHHMM(acro)} (${acro.toFixed(2)} h)`
		);
		expect(rowText(container, tp, 'Bathyphase (clock time, h)')).toContain(
			clockHHMM(out(tp, 'bathyphase'))
		);
		// A phase ANGLE is a difference, not a clock time.
		expect(rowText(container, tp, 'Phase angle (h)')).not.toMatch(/\d\d:\d\d/);
	});

	it('since first sample: "(h after start)" in the label, plain hours in the value', async () => {
		const { container } = await load(session());
		const tp = await newCosinor({ xIN: TIME, yIN: [ACT] }, { phaseReference: 'start' });
		await until(() => !!rowText(container, tp, 'Acrophase (h after start)'));
		expect(rowText(container, tp, 'Acrophase (h after start)')).not.toMatch(/\d\d:\d\d/);
		expect(rowText(container, tp, 'Bathyphase (h after start)')).toMatch(/^\d+(\.\d+)?$/);
	});

	it('Nonparametric RA onsets read as clock times', async () => {
		const { container } = await load(session());
		const tp = await newNode('NonparametricRA', { xIN: TIME, yIN: [ACT] });
		await until(() => !!rowText(container, tp, 'M10 onset (clock time, h)'));
		const onset = out(tp, 'M10onset');
		expect(rowText(container, tp, 'M10 onset (clock time, h)')).toContain(clockHHMM(onset));
	});
});

describe('the Cosinor card explains its empty rows and hides the repeats', () => {
	const H1_ROWS = ['H1 amplitude', 'H1 acrophase', 'H1 bathyphase'];

	it('free period: no H1 rows; one line says why the p-value and CI rows are empty', async () => {
		const { container } = await load(session());
		// A new Cosinor on clock time starts on the fixed period (U36): untick it, as a user would.
		const tp = await newNode('Cosinor', { xIN: TIME, yIN: [ACT] }, { useFixedPeriod: false });
		await until(() => Number.isFinite(out(tp, 'acrophase')));
		await until(() => !!rowText(container, tp, 'p-value'));
		for (const label of H1_ROWS) expect(rowText(container, tp, label), label).toBeNull();
		// The ports and their columns are still there: only the rows are left out.
		for (const key of ['amplitude_h1', 'acrophase_h1', 'bathyphase_h1']) {
			expect(getColumnById(tp.args.out[key]), key).toBeTruthy();
			expect(out(tp, key), key).toBe(out(tp, key.replace('_h1', '')));
		}
		expect(rowText(container, tp, 'p-value')).toBe('–');
		expect(rowText(container, tp, 'Amplitude CI low')).toBe('–');
		const text = cardText(container, tp);
		expect(text).toContain(
			'The p-value and CI rows show "–" because they need a fixed period: tick "Use fixed period".'
		);
		expect(text).toContain(
			'Permutation p-value shows "–" until you tick "Test significance (model vs chance)".'
		);
		expect(text).toContain('Details (13)');
	});

	it('fixed period: the p-value has a value and its note is gone', async () => {
		const { container } = await load(session());
		const tp = await newCosinor({ xIN: TIME, yIN: [ACT] });
		await until(() => !!rowText(container, tp, 'p-value'));
		expect(rowText(container, tp, 'p-value')).not.toBe('–');
		expect(cardText(container, tp)).not.toContain('need a fixed period');
		for (const label of H1_ROWS) expect(rowText(container, tp, label), label).toBeNull();
	});

	it('several harmonics: the H1 rows differ from the overall ones, so they show', async () => {
		const { container } = await load(session());
		const tp = await newCosinor({ xIN: TIME, yIN: [ACT] }, { nHarmonics: 2 });
		await until(() => !!rowText(container, tp, 'H1 amplitude'));
		for (const label of H1_ROWS) expect(rowText(container, tp, label), label).toBeTruthy();
		expect(cardText(container, tp)).toContain('Details (16)');
	});
});
