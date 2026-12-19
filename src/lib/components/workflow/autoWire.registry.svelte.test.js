// @ts-nocheck
// Auto-wiring of new nodes (U34), across EVERY registered analysis and plot: each has a
// decided rule (TP_AUTO_WIRE / PLOT_AUTO_WIRE), a node with a rule is wired when the session
// leaves exactly one candidate per input and left alone otherwise, and the add plus its wires
// is ONE undo step (undo restores the graph exactly; redo brings the same wired node back).
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { core, appConsts, createGroup, outputCoreAsJson } from '$lib/core/core.svelte.js';
import { Column } from '$lib/core/Column.svelte';
import { clearProcessNodeGraphCache } from '$lib/core/ProcessNode.svelte.js';
import { history } from '$lib/core/opHistory.svelte.js';
import { settleGraphMutation } from '$lib/core/operations.js';
import { notifications } from '$lib/core/notifications.svelte.js';
import { tourState } from '$lib/core/tourRunner.svelte.js';
import { mutationService as M } from '$lib/core/mutationService.js';
import { buildTableProcessDefaults } from '$lib/core/tpDefaults.js';
import { loadProcesses } from '$test/processRegistry.js';
import { loadPlots } from '$test/plotRegistry.js';
import { loadTableProcesses } from '$test/tableProcessRegistry.js';
import { TP_AUTO_WIRE, PLOT_AUTO_WIRE } from './autoWire.js';
import { addAnalysis, addPlotNode, answerQuestion, currentDataSources } from './autoWireSpawn.js';
import { QUESTIONS } from './questionChains.js';

beforeAll(async () => {
	appConsts.processMap = await loadProcesses();
	appConsts.plotMap = await loadPlots();
	appConsts.tableProcessMap = await loadTableProcesses();
	history.init();
}, 120000);

function reset() {
	core.plots.length = 0;
	core.data.length = 0;
	core.tableProcesses.length = 0;
	core.orphanProcesses.length = 0;
	core.notes.length = 0;
	core.groups.length = 0;
	core.composites.length = 0;
	core.chainRefs = [];
	core.nodeLayout = {};
	core.rawData = new Map();
	notifications.list.length = 0;
	tourState.activeTour = null;
	clearProcessNodeGraphCache();
	history.clear();
}
beforeEach(reset);
afterEach(() => settleGraphMutation());

const N = 96;
const SAMPLES = {
	time: () => Array.from({ length: N }, (_, i) => new Date(Date.UTC(2024, 0, 1, i)).toISOString()),
	number: () => Array.from({ length: N }, (_, i) => 10 + 5 * Math.cos((2 * Math.PI * i) / 24)),
	category: () => Array.from({ length: N }, (_, i) => ['a', 'b', 'c'][i % 3])
};

/** A raw data column, the way import makes one. */
function column(type, name) {
	const c = new Column({ type, data: -1 });
	c.customName = name;
	core.rawData.set(c.id, SAMPLES[type]());
	c.data = c.id;
	if (type === 'time') c.timeFormat = 'YYYY-MM-DD[T]HH:mm:ss.SSS[Z]';
	core.data.push(c);
	return c.id;
}

/** An imported file: a group holding one column of each type given. Returns ids by name. */
function dataNode(name, types) {
	const gid = createGroup({ name });
	const g = core.groups.find((x) => x.id === gid);
	const ids = {};
	types.forEach((t, i) => {
		const id = column(t, `${name} ${t} ${i}`);
		g.sourceColumnIds.push(id);
		ids[`${t}${i}`] = id;
	});
	clearProcessNodeGraphCache();
	return { gid, ids, byType: (t) => types.flatMap((tt, i) => (tt === t ? [ids[`${t}${i}`]] : [])) };
}

/** The data types a recipe needs, one column each. */
const typesFor = (recipe) => Object.values(recipe);

/** Every refId in a value (a plot's saved form). */
function refIds(v, out = []) {
	if (Array.isArray(v)) v.forEach((x) => refIds(x, out));
	else if (v && typeof v === 'object') {
		for (const [k, x] of Object.entries(v)) {
			if (k === 'refId' && typeof x === 'number') out.push(x);
			else refIds(x, out);
		}
	}
	return out;
}

const graphJson = () =>
	JSON.parse(outputCoreAsJson(), (k, v) => (k === 'appState' || k === 'version' ? undefined : v));

const tpEntries = () => [...appConsts.tableProcessMap.keys()];
const plotTypes = () => [...appConsts.plotMap.keys()];

describe('every node type has a decided auto-wire rule', () => {
	it('covers every analysis, and nothing that is not one', () => {
		expect(new Set(Object.keys(TP_AUTO_WIRE))).toEqual(new Set(tpEntries()));
	});
	it('covers every plot, and nothing that is not one', () => {
		expect(new Set(Object.keys(PLOT_AUTO_WIRE))).toEqual(new Set(plotTypes()));
	});
	it.each(Object.entries(TP_AUTO_WIRE).filter(([, r]) => r))(
		'%s wires only its own column inputs, each role once',
		(name, recipe) => {
			const f = appConsts.tableProcessMap.get(name).definition.columnIdFields ?? {};
			const fields = new Set([...(f.scalar ?? []), ...(f.array ?? [])]);
			for (const key of Object.keys(recipe)) expect(fields.has(key)).toBe(true);
			const roles = Object.values(recipe);
			expect(new Set(roles).size).toBe(roles.length);
		}
	);
	it.each(Object.entries(PLOT_AUTO_WIRE).filter(([, r]) => r))(
		'%s wires only its own data inputs, each role once',
		(type, recipe) => {
			const entry = appConsts.plotMap.get(type);
			const inputs = new Set(entry.defaultDataInputs ?? entry.definition?.defaultDataInputs ?? []);
			for (const key of Object.keys(recipe)) expect(inputs.has(key)).toBe(true);
			const roles = Object.values(recipe);
			expect(new Set(roles).size).toBe(roles.length);
		}
	);
});

describe('analyses: wired when unambiguous, one undo step with the add', () => {
	it.each(Object.entries(TP_AUTO_WIRE).filter(([, r]) => r))('%s', (name, recipe) => {
		const { ids } = dataNode('file', typesFor(recipe));
		const before = graphJson();
		const { tp, plan } = addAnalysis(name);
		expect(plan).not.toBeNull();
		const arrays = new Set(
			appConsts.tableProcessMap.get(name).definition.columnIdFields.array ?? []
		);
		Object.keys(recipe).forEach((key, i) => {
			const id = ids[`${recipe[key]}${i}`];
			expect(tp.args[key]).toEqual(arrays.has(key) ? [id] : id);
		});
		expect(notifications.list.at(-1)?.message).toMatch(/^Added .* and connected it to /);
		const wired = JSON.parse(JSON.stringify(tp.args));

		settleGraphMutation();
		expect(history.undoStack.length).toBe(1);
		history.undo();
		expect(core.tableProcesses).toHaveLength(0);
		expect(graphJson()).toEqual(before);

		history.redo();
		expect(core.tableProcesses).toHaveLength(1);
		for (const key of Object.keys(recipe)) {
			expect(core.tableProcesses[0].args[key]).toEqual(wired[key]);
		}
	});
});

describe('analyses: never wired when a choice is left', () => {
	it.each(Object.entries(TP_AUTO_WIRE).filter(([, r]) => r))(
		'%s: two columns of one kind',
		(name, recipe) => {
			const types = typesFor(recipe);
			dataNode('file', [...types, types[types.length - 1]]);
			const { tp, plan } = addAnalysis(name);
			expect(plan).toBeNull();
			const defaults = buildTableProcessDefaults(appConsts.tableProcessMap.get(name));
			for (const key of Object.keys(recipe)) expect(tp.args[key]).toEqual(defaults[key]);
			expect(notifications.list).toHaveLength(0);
		}
	);
	it.each(Object.entries(TP_AUTO_WIRE).filter(([, r]) => r))(
		'%s: two data files',
		(name, recipe) => {
			dataNode('a', typesFor(recipe));
			dataNode('b', typesFor(recipe));
			expect(addAnalysis(name).plan).toBeNull();
		}
	);
	it.each(Object.entries(TP_AUTO_WIRE).filter(([, r]) => !r))(
		'%s has no rule and stays unwired',
		(name) => {
			dataNode('file', ['time', 'number', 'category']);
			const { tp, plan } = addAnalysis(name);
			expect(plan).toBeNull();
			expect(tp).not.toBeNull();
			expect(notifications.list).toHaveLength(0);
		}
	);
});

describe('plots: wired when unambiguous, one undo step with the add', () => {
	it.each(Object.entries(PLOT_AUTO_WIRE).filter(([, r]) => r))('%s', (type, recipe) => {
		const { ids } = dataNode('file', typesFor(recipe));
		const before = graphJson();
		const { plot, plan } = addPlotNode({ name: type, type, x: 0, y: 0 });
		expect(plan).not.toBeNull();
		const want = Object.values(recipe).map((role, i) => ids[`${role}${i}`]);
		const saved = JSON.parse(JSON.stringify(plot));
		expect(new Set(refIds(saved.plot))).toEqual(new Set(want));
		expect(notifications.list.at(-1)?.message).toMatch(/^Added .* and connected it to /);

		settleGraphMutation();
		expect(history.undoStack.length).toBe(1);
		history.undo();
		expect(core.plots).toHaveLength(0);
		expect(graphJson()).toEqual(before);

		history.redo();
		expect(core.plots).toHaveLength(1);
		expect(new Set(refIds(JSON.parse(JSON.stringify(core.plots[0])).plot))).toEqual(new Set(want));
	});
	it.each(Object.entries(PLOT_AUTO_WIRE).filter(([, r]) => r))(
		'%s: two columns of one kind stay unwired',
		(type, recipe) => {
			const types = typesFor(recipe);
			dataNode('file', [...types, types[types.length - 1]]);
			const { plot, plan } = addPlotNode({ name: type, type, x: 0, y: 0 });
			expect(plan).toBeNull();
			expect(refIds(JSON.parse(JSON.stringify(plot)).plot)).toEqual([]);
		}
	);
	it.each(Object.entries(PLOT_AUTO_WIRE).filter(([, r]) => !r))(
		'%s has no rule and stays unwired',
		(type) => {
			dataNode('file', ['time', 'number', 'category']);
			const { plot, plan } = addPlotNode({ name: type, type, x: 0, y: 0 });
			expect(plan).toBeNull();
			expect(plot).not.toBeNull();
		}
	);
});

describe('which candidates count', () => {
	it('a selected data node narrows the choice to its own columns', () => {
		const a = dataNode('a', ['time', 'number']);
		dataNode('b', ['time', 'number']);
		const { tp } = addAnalysis('Cosinor', { selectedNodeId: a.gid });
		expect(tp.args.xIN).toBe(a.ids.time0);
		expect(tp.args.yIN).toEqual([a.ids.number1]);
	});

	it('the outputs of an analysis already on the canvas make the choice ambiguous', () => {
		const a = dataNode('a', ['time', 'number']);
		const defaults = buildTableProcessDefaults(appConsts.tableProcessMap.get('BinnedData'));
		M.addFreeTableProcess('BinnedData', { ...defaults, xIN: a.ids.time0, yIN: [a.ids.number1] });
		clearProcessNodeGraphCache();
		expect(addPlotNode({ name: 'Actogram', type: 'actogram', x: 0, y: 0 }).plan).toBeNull();
	});

	it('a source analysis (Simulate Data) counts as data', () => {
		const sim = appConsts.tableProcessMap.get('SimulatedData');
		M.addFreeTableProcess('SimulatedData', buildTableProcessDefaults(sim));
		clearProcessNodeGraphCache();
		const plan = addAnalysis('Cosinor').plan;
		// Simulate Data makes one time column and one value column by default.
		expect(plan).not.toBeNull();
	});

	it('nothing is wired during a guided tour, which teaches wiring by hand', () => {
		dataNode('file', ['time', 'number']);
		tourState.activeTour = { id: 'x', steps: [] };
		expect(addAnalysis('Cosinor').plan).toBeNull();
		expect(addPlotNode({ name: 'Scatterplot', type: 'scatterplot', x: 0, y: 0 }).plan).toBeNull();
	});

	it('an unwired add stays as it was: no notice', () => {
		dataNode('file', ['number', 'number']);
		addAnalysis('Cosinor');
		expect(notifications.list).toHaveLength(0);
	});
});

describe('"What do you want to know?": each answer is one undo step', () => {
	// 96 hourly rows: 4 days, so every question can be answered.
	const sourceOf = (types) => {
		dataNode('hive', types);
		return currentDataSources().find((x) => !x.derived);
	};

	it.each(QUESTIONS.map((q) => [q.key]))('%s', (key) => {
		const source = sourceOf(['time', 'number']);
		const before = graphJson();
		const result = answerQuestion(key, source);
		expect(result.ok).toBe(true);
		expect(result.nodeIds.length).toBeGreaterThan(0);
		expect(notifications.list.at(-1)?.message).toBe(result.message);
		settleGraphMutation();
		expect(history.undoStack.length).toBe(1);
		const after = graphJson();
		history.undo();
		expect(graphJson()).toEqual(before);
		history.redo();
		expect(graphJson()).toEqual(after);
	});

	it('rhythm: the plot shows the data and the fit the Cosinor makes', () => {
		const source = sourceOf(['time', 'number']);
		answerQuestion('rhythm', source);
		const tp = core.tableProcesses[0];
		expect(tp.name).toBe('Cosinor');
		const [t, y] = source.columns.map((c) => c.id);
		expect(tp.args.xIN).toBe(t);
		expect(tp.args.yIN).toEqual([y]);
		const plot = core.plots[0];
		expect(plot.sourceNodeId).toBe(`tableprocess_${tp.id}`);
		const refs = new Set(refIds(JSON.parse(JSON.stringify(plot)).plot));
		expect(refs).toEqual(new Set([t, y, tp.args.out.cosinorx, tp.args.out[`cosinory_${y}`]]));
	});

	it('a question the data cannot answer makes nothing', () => {
		dataNode('short', ['time', 'number']);
		// Only the first 10 hourly rows exist: 10 hours.
		for (const c of core.data) core.rawData.set(c.id, core.rawData.get(c.id).slice(0, 10));
		const source = currentDataSources()[0];
		const result = answerQuestion('rhythm', source);
		expect(result.ok).toBe(false);
		expect(result.message).toMatch(/10 hours/);
		expect(core.tableProcesses).toHaveLength(0);
		expect(history.undoStack).toHaveLength(0);
	});
});
