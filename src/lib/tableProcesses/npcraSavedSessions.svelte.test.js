// @ts-nocheck
// Saved sessions keep their results after the day start and valid-day rule (review 2026-12-02).
// Every shipped session with a Nonparametric RA or Circadian Function Index node is loaded
// through importJson; each node is recomputed from its SAVED args (with the day args the node
// stamps on load: first sample, no rule) and every metric port must equal the value saved in
// the file, which an older AnCiR wrote. The new-node defaults never reach a loaded node.
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { core, appConsts } from '$lib/core/core.svelte.js';
import { getColumnById } from '$lib/core/Column.svelte';
import { importJson } from '$lib/components/iconActions/Setting.svelte';
import { loadProcesses } from '$test/processRegistry.js';
import { loadPlots } from '$test/plotRegistry.js';
import { loadTableProcesses } from '$test/tableProcessRegistry.js';
import { setWorkerFactory } from '$lib/workers/workerPool.js';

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
});

const DEMOS = [
	'demo-tp-nonparametricra.json',
	'demo-workflow-rest-activity.json',
	'demo-tp-circadianfunctionindex.json'
];
const METRICS = {
	NonparametricRA: ['IS', 'IV', 'RA', 'M10', 'L5', 'M10onset', 'L5onset'],
	CircadianFunctionIndex: ['CFI', 'IS', 'IV', 'RA']
};
// What each node stamps on a loaded node without the args (NonparametricRA.svelte,
// CircadianFunctionIndex.svelte fillDefaults).
const LOADED_DAY_ARGS = {
	dayStart: 'first',
	dayStartTime: '00:00',
	minValidHours: 0,
	minValidDays: 0
};

describe('saved NPCRA and CFI sessions compute what they saved', () => {
	for (const file of DEMOS) {
		it(
			file,
			async () => {
				const json = JSON.parse(
					readFileSync(join(process.cwd(), 'static/sessions/demos', file), 'utf8')
				);
				await importJson(structuredClone(json));
				const nodes = core.tableProcesses.filter((tp) => METRICS[tp.name]);
				expect(nodes.length).toBeGreaterThan(0);
				for (const tp of nodes) {
					const savedArgs = json.tableProcesses.find((s) => s.id === tp.id)?.args;
					expect(savedArgs?.dayStart).toBeUndefined();
					const def = appConsts.tableProcessMap.get(tp.name);
					await def.func({ ...tp.args, ...LOADED_DAY_ARGS });
					for (const key of METRICS[tp.name]) {
						const id = tp.args.out[key];
						// An older session may not have every port (the onsets came later).
						if (!(id >= 0) || !json.rawData[String(id)]) continue;
						const saved = json.rawData[String(id)];
						const now = getColumnById(id).getData();
						expect(now.length, `${file} ${tp.name}.${key}`).toBe(saved.length);
						now.forEach((v, i) =>
							expect(v, `${file} ${tp.name}.${key}[${i}]`).toBeCloseTo(saved[i], 12)
						);
					}
				}
			},
			60000
		);
	}
});
