// @ts-nocheck
// A free column-process node and its output column keep the names the user gave them through
// a save and a load.
//
// Both names are derived by default (the node's from the registry, "Remove Outliers"; the
// output's from its input and producer, "y → Remove Outliers"), and neither rename was saved:
// a session came back with the defaults, so two Remove Outliers nodes on one column read
// "y → Remove Outliers" and "y → Remove Outliers (2)", whatever the user had called them.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { core, appConsts, outputCoreAsJson, createOrphanProcess } from '$lib/core/core.svelte.js';
import { Column, getColumnById } from '$lib/core/Column.svelte';
import { importJson } from '$lib/components/iconActions/Setting.svelte';
import { applyOp } from '$lib/core/operations.js';
import { history } from '$lib/core/opHistory.svelte.js';
import { loadProcesses } from '$test/processRegistry.js';
import { loadPlots } from '$test/plotRegistry.js';
import { loadTableProcesses } from '$test/tableProcessRegistry.js';

beforeAll(async () => {
	appConsts.processMap = await loadProcesses();
	appConsts.plotMap = await loadPlots();
	appConsts.tableProcessMap = await loadTableProcesses();
	history.init();
}, 60000);

beforeEach(() => {
	core.data = [];
	core.rawData = new Map();
	core.orphanProcesses = [];
	core.tableProcesses = [];
	core.plots = [];
	history.clear();
});

/** A source column `y` with a free Remove Outliers node on it, and the node's output column. */
function build() {
	const y = new Column({ type: 'number', data: -1 });
	y.customName = 'y';
	core.rawData.set(y.id, [1, 2, 3, 4, 5, 100]);
	y.data = y.id;
	core.data.push(y);
	const proc = createOrphanProcess('OutlierRemoval', { inIN: [y.id] });
	const out = new Column({
		type: 'number',
		producerNodeId: `process_${proc.id}`,
		producerPort: `out_${y.id}`,
		producerArtifactKind: 'column'
	});
	core.data.push(out);
	return { proc, out };
}

const reload = async () => importJson(JSON.parse(outputCoreAsJson()));

describe('renames of a free process node and its output survive a save and load', () => {
	it('keeps both names the user gave', async () => {
		const { proc, out } = build();
		applyOp({ kind: 'renameColumn', id: out.id, name: 'y without outliers' });
		applyOp({ kind: 'renameNode', target: 'process', id: proc.id, name: 'IQR fences' });
		await reload();
		expect(getColumnById(out.id).name).toBe('y without outliers');
		expect(core.orphanProcesses.find((p) => p.id === proc.id).displayName).toBe('IQR fences');
	});

	it('saves nothing extra for default names, which still load as the defaults', async () => {
		const { proc, out } = build();
		const saved = JSON.parse(outputCoreAsJson());
		expect('customName' in saved.data.find((c) => c.id === out.id)).toBe(false);
		expect('displayName' in saved.orphanProcesses.find((p) => p.id === proc.id)).toBe(false);
		await importJson(saved);
		expect(getColumnById(out.id).name).toBe('y → Remove Outliers');
		expect(core.orphanProcesses.find((p) => p.id === proc.id).displayName).toBe('Remove Outliers');
	});
});
