// @ts-nocheck
// Sessions built by engines before v84.1 saved a collected-mode `rhythmicityy_<y>` output on a
// standalone Rhythmicity Analysis (the TableProcess constructor added it to a caller's `out`
// seed): beside `<y>_power` (exemplar studies 06, 10, 28), or as the only per-y array (11, 19,
// which seeded only the stats). The app's reconcile dropped it on load, and its column with it.
// Now the column is kept as `<y>_<primary>` when that is missing, and anything wired to a dropped
// duplicate follows to the kept twin.
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import { flushSync, tick } from 'svelte';
import { core, appState } from '$lib/core/core.svelte.js';
import { _resetComputeOwners } from '$lib/core/computeOwners.svelte.js';
import { resetSession } from '$lib/core/sessionLoad.svelte.js';
import { importJson } from '$lib/components/iconActions/Setting.svelte';
import { history } from '$lib/core/opHistory.svelte.js';
import { paramDiffWatcher } from '$lib/core/paramDiffWatcher.svelte.js';
import { setWorkerFactory } from '$lib/workers/workerPool.js';
import AppViews from '$lib/components/views/__fixtures__/AppViews.svelte';
import { AncirSession, ensureRegistry } from '../../../mcp/src/engine/session.js';

await ensureRegistry();

class ThrowOnPost {
	postMessage() {
		throw new Error('synchronous compute in tests');
	}
	terminate() {}
}
async function settle(rounds) {
	for (let i = 0; i < rounds; i++) {
		flushSync();
		await tick();
		await new Promise((r) => setTimeout(r, 20));
	}
	flushSync();
}

beforeAll(() => {
	setWorkerFactory(() => new ThrowOnPost());
	history.init();
});
afterEach(() => {
	cleanup();
	paramDiffWatcher._disposeForTests();
	_resetComputeOwners();
	resetSession();
	appState.view = 'canvas';
	history.clear();
});

/**
 * A periodogram node as an old engine saved it: its outputs plus `rhythmicityy_<y>` holding the
 * power, and a scatter plot of that column. `keepPower: false` drops `<y>_power` and `<y>_period`
 * (the stats-only seed of studies 11 and 19).
 */
async function legacySession({ keepPower }) {
	const s = new AncirSession('legacy-rhythmicityy');
	const t = Array.from({ length: 96 }, (_, i) => i);
	const [x, y] = s.importColumns([
		{ name: 't', values: t },
		{ name: 'act', values: t.map((h) => 10 + 3 * Math.cos((2 * Math.PI * h) / 24)) }
	]);
	const res = await s.runTableProcess('RhythmicityAnalysis', {
		xIN: x.id,
		yIN: [y.id],
		analysis: 'periodogram',
		pgMethod: 'Lomb-Scargle',
		periodMin: 20,
		periodMax: 28,
		periodStep: 0.5
	});
	const json = s.exportSessionObject();
	const tp = json.tableProcesses.find((t) => t.id === res.tableProcessId);
	const powerId = tp.args.out[`${y.id}_power`];
	const periodId = tp.args.out[`${y.id}_period`];
	const legacyId = Math.max(...json.data.map((c) => c.id)) + 1;
	json.data.push({
		...json.data.find((c) => c.id === powerId),
		id: legacyId,
		data: legacyId,
		name: `rhythmicityy_${y.id}_${tp.id}`
	});
	json.rawData[legacyId] = [...json.rawData[powerId]];
	tp.args.out[`rhythmicityy_${y.id}`] = legacyId;
	if (!keepPower) {
		for (const id of [powerId, periodId]) {
			json.data = json.data.filter((c) => c.id !== id);
			delete json.rawData[id];
		}
		delete tp.args.out[`${y.id}_power`];
		delete tp.args.out[`${y.id}_period`];
	}
	const plot = s.addPlot('scatterplot', { x: x.id, y: [y.id] });
	const saved = s.exportSessionObject().plots.find((p) => p.id === plot.plotId);
	saved.plot.data[0].y.refId = legacyId;
	json.plots = [saved];
	return { json, tpId: tp.id, yId: y.id, legacyId, powerId };
}

async function load(json) {
	render(AppViews);
	await settle(1);
	await importJson(json);
	await settle(5);
}

describe('a saved collected-mode rhythmicityy_<y> output on a standalone node', () => {
	it('is kept as <y>_power when the session has no <y>_power (studies 11, 19)', async () => {
		const { json, tpId, yId, legacyId } = await legacySession({ keepPower: false });
		await load(json);
		const tp = core.tableProcesses.find((t) => t.id === tpId);
		expect(tp.args.out[`${yId}_power`]).toBe(legacyId);
		expect(core.data.some((c) => c.id === legacyId)).toBe(true);
		expect(core.plots[0].plot.data[0].y.refId).toBe(legacyId);
	});

	it('hands its wires to <y>_power when both were saved (studies 06, 10, 28)', async () => {
		const { json, tpId, yId, powerId } = await legacySession({ keepPower: true });
		await load(json);
		const tp = core.tableProcesses.find((t) => t.id === tpId);
		expect(tp.args.out[`${yId}_power`]).toBe(powerId);
		expect(Object.keys(tp.args.out).some((k) => k.startsWith('rhythmicityy_'))).toBe(false);
		expect(core.plots[0].plot.data[0].y.refId).toBe(powerId);
	});
});
