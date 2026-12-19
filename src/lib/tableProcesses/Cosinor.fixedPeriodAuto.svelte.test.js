// @ts-nocheck
// A new Cosinor fits a fixed 24 h period on a clock-time x, so its p-value and confidence
// intervals are reported without the user finding "Use fixed period" (UX review 2026-12-18,
// U36; tableProcesses/fixedPeriodAuto.svelte.js). Pinned through the real app: a real session
// loaded by importJson, the real Cosinor component mounted.
//   1. the flag comes only from newNodeArgs; a creator that names useFixedPeriod keeps it;
//   2. a new node on a time x fits a fixed period (finite p); on a number x the free fit;
//   3. a saved node (no flag) keeps its stored choice and its numbers, and saves unchanged;
//   4. ticking or unticking the box ends the following; the node's own write is no undo step;
//   5. the MCP engine resolves the same (fillOmittedArgs).
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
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
import { buildTableProcessDefaults, FOLLOWING_FLAG_OF } from '$lib/core/tpDefaults.js';
import { applyAutoFixedPeriod, stopFollowingFixedPeriod } from './fixedPeriodAuto.svelte.js';
import { loadProcesses } from '$test/processRegistry.js';
import { loadPlots } from '$test/plotRegistry.js';
import { loadTableProcesses } from '$test/tableProcessRegistry.js';
import { setWorkerFactory } from '$lib/workers/workerPool.js';
import AppViews from '$lib/components/views/__fixtures__/AppViews.svelte';

const SESSION = join(process.cwd(), 'tools/parity/sessions/parity-zoned-time.json');
const TIME = 1; // a time column
const ACT = 2; // a number column
const SAVED_COSINOR = 1;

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
function session(mutate) {
	const json = JSON.parse(readFileSync(SESSION, 'utf8'));
	mutate?.(json.tableProcesses.find((t) => t.id === SAVED_COSINOR).args);
	return json;
}
async function load(json) {
	render(AppViews);
	await settle(2);
	await importJson(json);
	await settle();
}
const out = (tp, key) => getColumnById(tp.args.out?.[key])?.getData()?.[0];
const cosinorEntry = () => appConsts.tableProcessMap.get('Cosinor');

/** A Cosinor as the palette adds it (defaults + newNodeArgs), then wired. */
async function newCosinor(wiring, explicit = {}) {
	const tp = mutationService.addFreeTableProcess('Cosinor', {
		...buildTableProcessDefaults(cosinorEntry(), explicit),
		...explicit
	});
	Object.assign(tp.args, wiring);
	await settle();
	await until(() => Number.isFinite(out(tp, 'amplitude')));
	return tp;
}

describe('the flag', () => {
	it('comes only from newNodeArgs, and not when the creator names useFixedPeriod', () => {
		expect(buildTableProcessDefaults(cosinorEntry()).fixedPeriodAuto).toBe(true);
		for (const useFixedPeriod of [true, false]) {
			expect(buildTableProcessDefaults(cosinorEntry(), { useFixedPeriod }).fixedPeriodAuto).toBe(
				false
			);
		}
		expect(cosinorEntry().defaults.has('fixedPeriodAuto')).toBe(false);
		// The saved-session default is unchanged: a node saved without the arg stays free.
		expect(cosinorEntry().defaults.get('useFixedPeriod').val).toBe(false);
		// An AI edit that sets useFixedPeriod ends the following (aiEdit reads this map).
		expect(FOLLOWING_FLAG_OF.useFixedPeriod).toBe('fixedPeriodAuto');
	});

	it('resolves from the x column alone, and only while following', () => {
		const time = { type: 'time' };
		const num = { type: 'number' };
		const args = { fixedPeriodAuto: true, useFixedPeriod: false };
		expect(applyAutoFixedPeriod(args, time)).toBe(true);
		expect(args.useFixedPeriod).toBe(true);
		expect(applyAutoFixedPeriod(args, time)).toBe(false);
		expect(applyAutoFixedPeriod(args, num)).toBe(true);
		expect(args.useFixedPeriod).toBe(false);
		stopFollowingFixedPeriod(args);
		expect(applyAutoFixedPeriod(args, time)).toBe(false);
		expect(args).toEqual({ fixedPeriodAuto: false, useFixedPeriod: false });
	});
});

describe('a new Cosinor', () => {
	it('on a time x fits a fixed 24 h period and reports a p-value', async () => {
		await load(session());
		const tp = await newCosinor({ xIN: TIME, yIN: [ACT] });
		await until(() => Number.isFinite(out(tp, 'pvalue')));
		expect(tp.args).toMatchObject({ useFixedPeriod: true, fixedPeriod: 24, fixedPeriodAuto: true });
		expect(out(tp, 'pvalue')).toBeGreaterThanOrEqual(0);
		expect(Number.isFinite(out(tp, 'amplitude_ciLow'))).toBe(true);
		expect(out(tp, 'period')).toBe(24);
	});

	it('on a number x keeps the free-period fit', async () => {
		await load(session());
		const tp = await newCosinor({ xIN: ACT, yIN: [ACT] });
		expect(tp.args).toMatchObject({ useFixedPeriod: false, fixedPeriodAuto: true });
	});

	it('the choice the node reads is not an undo step of its own', async () => {
		await load(session());
		const tp = await newCosinor({ xIN: ACT, yIN: [ACT] });
		paramDiffWatcher.init();
		history.clear();
		await settle();
		mutationService.setFreeTableProcessArg(tp.id, 'xIN', TIME);
		await until(() => tp.args.useFixedPeriod === true);
		await settle();
		expect(history.undoCount).toBe(1); // the wiring only
	});

	it('the user’s tick or untick sticks through re-wiring', async () => {
		await load(session());
		const tp = await newCosinor({ xIN: TIME, yIN: [ACT] });
		expect(tp.args.useFixedPeriod).toBe(true);
		// What the checkbox does: the bound value, then its onchange.
		tp.args.useFixedPeriod = false;
		stopFollowingFixedPeriod(tp.args);
		tp.args.xIN = ACT;
		await settle();
		tp.args.xIN = TIME;
		await settle();
		expect(tp.args).toMatchObject({ useFixedPeriod: false, fixedPeriodAuto: false });
	});
});

describe('saved sessions keep their fit', () => {
	it('a free-period node saved on a time x stays free, with the same numbers, and saves unchanged', async () => {
		await load(session((a) => (a.useFixedPeriod = false)));
		const tp = core.tableProcesses.find((t) => t.id === SAVED_COSINOR);
		await until(() => Number.isFinite(out(tp, 'amplitude')));
		expect(getColumnById(tp.args.xIN)?.type).toBe('time');
		expect(tp.args.useFixedPeriod).toBe(false);
		expect(tp.args.fixedPeriodAuto ?? false).toBe(false);
		expect(Number.isNaN(out(tp, 'pvalue'))).toBe(true);
		const args = JSON.parse(outputCoreAsJson()).tableProcesses.find(
			(t) => t.id === SAVED_COSINOR
		).args;
		expect(args.useFixedPeriod).toBe(false);
		expect(args.fixedPeriodAuto ?? false).toBe(false);
	});

	it('a node saved before the arg existed (no useFixedPeriod at all) stays free', async () => {
		await load(session((a) => delete a.useFixedPeriod));
		const tp = core.tableProcesses.find((t) => t.id === SAVED_COSINOR);
		await until(() => Number.isFinite(out(tp, 'amplitude')));
		expect(tp.args.useFixedPeriod ?? false).toBe(false);
	});
});

describe('the MCP engine', () => {
	it('fills a Cosinor called without useFixedPeriod the same way', async () => {
		const { fillOmittedArgs } = await import('../../../mcp/src/engine/session.js');
		await load(session());
		const onTime = fillOmittedArgs(cosinorEntry(), { xIN: TIME, yIN: [ACT] });
		expect(onTime).toMatchObject({ useFixedPeriod: true, fixedPeriod: 24 });
		const onNumber = fillOmittedArgs(cosinorEntry(), { xIN: ACT, yIN: [ACT] });
		expect(onNumber.useFixedPeriod).toBe(false);
		const named = fillOmittedArgs(cosinorEntry(), { xIN: TIME, yIN: [ACT], useFixedPeriod: false });
		expect(named.useFixedPeriod).toBe(false);
	});
});
