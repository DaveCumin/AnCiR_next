// FDR Correction's legacy and R-style method names (sessions and scripts from before v84 stored
// "BH") are read as the method they name, by the engine and by a session load, in one place
// (FDRCorrection definition.normaliseArgs over utils/pAdjust.js normalisePAdjustMethod).
import { beforeAll, describe, expect, it } from 'vitest';
import { AncirSession, ensureRegistry } from '../src/engine/session.js';
import { core } from '$lib/core/core.svelte.js';
import { getColumnById } from '$lib/core/Column.svelte';
import { TableProcess } from '$lib/core/TableProcess.svelte';

beforeAll(async () => {
	await ensureRegistry();
});

const P = [0.001, 0.008, 0.039, 0.041, 0.042, 0.06, 0.2, 0.5];

async function run(method) {
	const s = new AncirSession(`fdr-${method}`);
	const [p] = s.importColumns([{ name: 'p', values: P }]);
	const res = await s.runTableProcess('FDRCorrection', { xIN: p.id, method });
	const padj = res.outputs.find((o) => o.key === 'padj');
	return { s, res, padj: padj ? getColumnById(padj.columnId).getData() : null };
}

describe('FDR Correction method aliases', () => {
	it.each([
		['BH', 'benjamini-hochberg'],
		['BY', 'benjamini-yekutieli'],
		['fdr_by', 'benjamini-yekutieli'],
		['holm', 'holm'],
		['Bonferroni', 'bonferroni']
	])('the engine runs %s as %s', async (alias, canonical) => {
		const a = await run(alias);
		expect(a.res.error).toBeUndefined();
		expect(a.res.valid).toBe(true);
		const c = await run(canonical);
		expect(a.padj).toEqual(c.padj);
		// The node keeps the canonical name, so the app's select shows it.
		const tp = core.tableProcesses.find((t) => t.id === a.res.tableProcessId);
		expect(tp.args.method).toBe(canonical);
	});

	it('still refuses a name that is no correction it offers', async () => {
		await expect(run('hochberg')).rejects.toThrow(/must be one of/);
	});

	it('a saved node with method "BY" loads as Benjamini-Yekutieli', async () => {
		const { s } = await run('benjamini-yekutieli');
		const saved = s.exportSessionObject().tableProcesses.find((t) => t.name === 'FDRCorrection');
		// The constructor every session load goes through (saved out ids, so the load path).
		const tp = new TableProcess(
			{ name: saved.name, args: { ...structuredClone(saved.args), method: 'BY' } },
			null,
			9000
		);
		expect(tp.args.method).toBe('benjamini-yekutieli');
	});
});
