// @ts-nocheck
// The Frequency Filter's transform length (utils/filters.js TRANSFORM LENGTH): a NEW node
// mirrors the record (definition.newNodeArgs, applied by the Process constructor), a node
// saved before the option existed keeps the zero-padded rule it was computed with, on every
// path a saved process is read back by.
import { describe, it, expect, beforeAll } from 'vitest';
import { appConsts, core, createOrphanProcess } from '$lib/core/core.svelte.js';
import { Column } from '$lib/core/Column.svelte';
import { Process } from '$lib/core/Process.svelte';
import { loadProcesses } from '$lib/processes/processMap.js';
import { mutationService as M } from '$lib/core/mutationService.js';

beforeAll(async () => {
	appConsts.processMap = await loadProcesses();
});

const SAVED = { id: 9001, name: 'FrequencyFilter', args: { type: 'low', low: 0.1, high: 0.3 } };

describe('Frequency Filter transform length', () => {
	it('a node added in the app mirrors the record', () => {
		const col = new Column({ type: 'number' });
		core.data.push(col);
		col.addProcess('FrequencyFilter');
		expect(col.processes.at(-1).args.length).toBe('mirror');
		M.addProcess(col.id, 'FrequencyFilter', { high: 0.2 });
		expect(col.processes.at(-1).args).toMatchObject({ length: 'mirror', high: 0.2 });
		expect(createOrphanProcess('FrequencyFilter', { inIN: [] }).args.length).toBe('mirror');
	});

	it('a stated length wins', () => {
		const p = new Process({ name: 'FrequencyFilter', args: { length: 'exact' } }, null);
		expect(p.args.length).toBe('exact');
	});

	it('a node saved without a length keeps the padded rule', () => {
		expect(Process.fromJSON(structuredClone(SAVED), null).args.length).toBe('pad');
		const col = new Column({ type: 'number' });
		expect(Process.fromJSON(structuredClone(SAVED), col).args.length).toBe('pad');
	});

	it('and saves it, so it reloads as saved', () => {
		const p = Process.fromJSON(structuredClone(SAVED), null);
		const again = Process.fromJSON(JSON.parse(JSON.stringify(p.toJSON())), null);
		expect(again.args.length).toBe('pad');
	});

	it('the registry default (what the manifest lists for saved nodes) is the padded rule', () => {
		const entry = appConsts.processMap.get('FrequencyFilter');
		expect(entry.defaults.get('length').val).toBe('pad');
		expect(entry.definition.newNodeArgs).toEqual({ length: 'mirror' });
	});
});
