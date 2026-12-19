// @ts-nocheck
// The Population cosinor's "Amplitude and acrophase limits" setting, as a user meets it: the
// shipped example loaded through importJson, the real components mounted, the live parameter
// watcher and the real op history, and a change on the node's own select. Switching to the
// separate limits narrows the amplitude and acrophase limits, relabels them, leaves the MESOR
// interval and the test alone, and is ONE undo step (it changes values, not ports, so the node
// needs no outputShapingArgs entry). Nothing mocked.
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/svelte';
import { flushSync, tick } from 'svelte';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { core, appConsts, appState } from '$lib/core/core.svelte.js';
import { getColumnById } from '$lib/core/Column.svelte';
import { _resetComputeOwners } from '$lib/core/computeOwners.svelte.js';
import { importJson } from '$lib/components/iconActions/Setting.svelte';
import { history } from '$lib/core/opHistory.svelte.js';
import { paramDiffWatcher } from '$lib/core/paramDiffWatcher.svelte.js';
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

beforeAll(async () => {
	appConsts.processMap = await loadProcesses();
	appConsts.plotMap = await loadPlots();
	appConsts.tableProcessMap = await loadTableProcesses();
	setWorkerFactory(() => new ThrowOnPost());
	history.init();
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

const session = () =>
	JSON.parse(
		readFileSync(
			join(process.cwd(), 'static/sessions/demos/demo-tp-populationcosinor.json'),
			'utf8'
		)
	);
const popTp = () => core.tableProcesses.find((t) => t.name === 'PopulationCosinor');
const value = (tp, key) => getColumnById(tp.args.out[key])?.getData()?.[0];
const KEYS = [
	'mesor_ciLow',
	'mesor_ciHigh',
	'amplitude_ciLow',
	'amplitude_ciHigh',
	'acrophase_ciLow',
	'acrophase_ciHigh',
	'F'
];
const values = (tp) => Object.fromEntries(KEYS.map((k) => [k, value(tp, k)]));
// The node is mounted twice (canvas card and control panel); every copy reads the same, so
// the first is checked.
const limitsText = (container) =>
	[...container.querySelector('.params').querySelectorAll('.param .limits')].map((el) =>
		el.textContent.replace(/\s+/g, ' ').trim()
	);

describe('Population cosinor limits setting', () => {
	it(
		'switches to the separate limits in one undo step, relabelled and narrower',
		{ timeout: 30000 },
		async () => {
			const { container } = render(AppViews);
			await settle(2);
			const json = session();
			// The example opens with joint limits: either no `limits` (saved before the setting
			// existed, read as joint) or `limits: 'joint'` once the demos are regenerated.
			expect([undefined, 'joint']).toContain(
				json.tableProcesses.find((t) => t.name === 'PopulationCosinor').args.limits
			);
			await importJson(json);
			await settle();
			const tp = popTp();
			await until(() => Number.isFinite(value(tp, 'amplitude_ciLow')));
			expect(tp.args.limits).toBe('joint');
			const ports = { ...tp.args.out };
			const joint = values(tp);

			paramDiffWatcher.init();
			history.clear();
			appState.canvasSelectedNodeId = `tableprocess_${tp.id}`;
			await settle();
			const select = container.querySelector('select[data-testid="popcosinor-limits"]');
			expect(select).toBeTruthy();
			expect(select.value).toBe('joint');
			expect(select.title).toMatch(/^Joint: .*Wider and conservative.*Separate: .*Narrower/);
			expect(limitsText(container)).toEqual([
				expect.stringMatching(/^95% CI [\d.]+ to [\d.]+$/),
				expect.stringMatching(/^95% joint CI [\d.]+ to [\d.]+$/),
				expect.stringMatching(/^95% joint CI [\d.]+ to [\d.]+$/)
			]);

			select.value = 'separate';
			await fireEvent.change(select);
			await until(() => value(tp, 'amplitude_ciLow') !== joint.amplitude_ciLow);
			expect(tp.args.limits).toBe('separate');
			expect(history.undoCount).toBe(1);
			// Same ports; narrower amplitude and acrophase limits; MESOR and F untouched.
			expect(tp.args.out).toEqual(ports);
			const sep = values(tp);
			expect(sep.mesor_ciLow).toBe(joint.mesor_ciLow);
			expect(sep.mesor_ciHigh).toBe(joint.mesor_ciHigh);
			expect(sep.F).toBe(joint.F);
			expect(sep.amplitude_ciLow).toBeGreaterThan(joint.amplitude_ciLow);
			expect(sep.amplitude_ciHigh).toBeLessThan(joint.amplitude_ciHigh);
			expect(sep.acrophase_ciLow).toBeGreaterThan(joint.acrophase_ciLow);
			expect(sep.acrophase_ciHigh).toBeLessThan(joint.acrophase_ciHigh);
			expect(limitsText(container)).toEqual([
				expect.stringMatching(/^95% CI [\d.]+ to [\d.]+$/),
				expect.stringMatching(/^95% separate CI [\d.]+ to [\d.]+$/),
				expect.stringMatching(/^95% separate CI [\d.]+ to [\d.]+$/)
			]);
			expect(container.querySelector('[data-testid="popcosinor-sentence"]').textContent).toMatch(
				/amplitude [\d.]+ \(95% separate CI/
			);

			history.undo();
			await until(() => value(tp, 'amplitude_ciLow') === joint.amplitude_ciLow);
			expect(tp.args.limits).toBe('joint');
			expect(values(tp)).toEqual(joint);
			expect(select.value).toBe('joint');
			expect(limitsText(container)[1]).toMatch(/^95% joint CI/);
			expect(history.undoCount).toBe(0);
			expect(history.redoCount).toBe(1);

			history.redo();
			await until(() => value(tp, 'amplitude_ciLow') === sep.amplitude_ciLow);
			expect(tp.args.limits).toBe('separate');
			expect(values(tp)).toEqual(sep);
		}
	);
});
