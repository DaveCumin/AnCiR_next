// static/nodes.json must list, as each param's `default`, the value a NEW node gets: the
// registry default overlaid with the definition's newNodeArgs, as the palette, the AI edit and
// the headless engine create it (core/tpDefaults.js buildTableProcessDefaults). Listing only the
// registry default told scripts that Nonparametric RA keeps every day (minValidHours 0) when a
// new node drops days under 16 h (study 37, 2026-12-03). The registry default stays as
// `savedDefault` where it differs (what a saved session that never stored the param reads).
import { describe, it, expect } from 'vitest';
import { buildNodeManifest } from './buildNodeManifest.js';
import { appConsts } from '$lib/core/core.svelte.js';
import { buildTableProcessDefaults } from '$lib/core/tpDefaults.js';

describe('nodes.json param defaults are what a new node gets', () => {
	it('every table process with newNodeArgs', { timeout: 120000 }, async () => {
		const manifest = await buildNodeManifest();
		let checked = 0;
		for (const [id, entry] of appConsts.tableProcessMap.entries()) {
			if (!entry.definition?.newNodeArgs) continue;
			const node = manifest.nodes.find((n) => n.id === id && n.kind === 'tableProcess');
			expect(node, id).toBeTruthy();
			const fresh = buildTableProcessDefaults(entry, {});
			for (const p of node.params) {
				if (['seed', 'startTime', 'endTime'].includes(p.name)) continue;
				expect(JSON.stringify(p.default), `${id}.${p.name}`).toBe(JSON.stringify(fresh[p.name]));
				const reg = entry.defaults.get(p.name)?.val;
				if (JSON.stringify(reg) !== JSON.stringify(fresh[p.name]))
					expect(JSON.stringify(p.savedDefault), `${id}.${p.name} savedDefault`).toBe(
						JSON.stringify(reg)
					);
				else expect(p.savedDefault, `${id}.${p.name}`).toBeUndefined();
			}
			checked++;
		}
		expect(checked).toBeGreaterThan(5);
		const npcra = manifest.nodes.find((n) => n.id === 'NonparametricRA');
		const mvh = npcra.params.find((p) => p.name === 'minValidHours');
		expect(mvh).toEqual({ name: 'minValidHours', default: 16, savedDefault: 0 });
	});
});
