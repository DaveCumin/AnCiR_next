// @ts-nocheck
/**
 * Every op kind is exactly undoable and redoable, judged on the SAVED SESSION.
 *
 * operations.roundtrip.test.js says "for every op kind" but covers 19 of the 33 kinds, each
 * with its own ad hoc check, against registry stubs. This guard iterates the kinds the op
 * engine actually dispatches (read from operations.js, so a new kind fails here until it has
 * a case below) and, for each, on the real node registry:
 *
 *   S0 = the saved session (outputCoreAsJson)
 *   apply the op                       -> S1, which must differ from S0 (the op did something)
 *   apply its inverse (undo)           -> exactly S0
 *   apply its canonical form (redo)    -> exactly S1
 *   apply the redo's inverse (undo)    -> exactly S0 again
 *
 * The canonical form is what the op listener receives (what history replays on redo), not the
 * op as written, so an op that records the wrong redo fails the third check.
 */
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { flushSync } from 'svelte';
import { core, appConsts, appState, pushObj, outputCoreAsJson } from './core.svelte.js';
import { Column } from './Column.svelte';
import { Plot, removePlotsCascade } from './Plot.svelte';
import { Process } from './Process.svelte';
import { applyOp, addOpListener } from './operations.js';
import { captureGraph, makePatch, applyPatch } from './graphPatch.js';
import { loadPlots } from '$test/plotRegistry.js';
import { loadProcesses } from '$test/processRegistry.js';
import { loadTableProcesses } from '$test/tableProcessRegistry.js';

const OPS_SOURCE = readFileSync(join(process.cwd(), 'src/lib/core/operations.js'), 'utf8');
const DISPATCHED = [...OPS_SOURCE.matchAll(/case '(\w+)':\s*\n\s*return op_\w+\(op\);/g)].map(
	(m) => m[1]
);

const N = 48;
const HOUR = 3600000;
const T0 = Date.UTC(2024, 0, 1);

function col(name, values, extra = {}) {
	const c = new Column({ type: 'number', ...extra });
	c.name = name;
	core.rawData.set(c.id, values);
	c.data = c.id;
	pushObj(c);
	return c;
}

/** A small session: a time column, two value columns, a scatterplot and an actogram on them. */
function fixture() {
	core.data = [];
	core.rawData = new Map();
	core.plots = [];
	core.tableProcesses = [];
	core.orphanProcesses = [];
	core.groups = [];
	core.storedValues = {};
	core.seriesAppearance = {};
	core.categoryColours = {};
	appState.displayTimezone = 'utc';
	appState.showTimesIn = 'column';
	const t = col(
		'time',
		Array.from({ length: N }, (_, i) => T0 + i * HOUR),
		{ type: 'time', timeFormat: '' }
	);
	const v = col(
		'activity',
		Array.from({ length: N }, (_, i) => 50 + 30 * Math.cos((2 * Math.PI * i) / 24))
	);
	const w = col(
		'temperature',
		Array.from({ length: N }, (_, i) => 37 + 0.1 * (i % 5))
	);
	const scatter = new Plot({
		type: 'scatterplot',
		name: 'Scatter',
		plot: { data: [{ x: { refId: t.id }, y: { refId: v.id } }] }
	});
	core.plots.push(scatter);
	const acto = new Plot({
		type: 'actogram',
		name: 'Actogram',
		plot: {
			data: [{ x: { refId: t.id }, y: { refId: v.id } }],
			markerRules: [
				{
					id: 'r1',
					name: 'Rule 1',
					type: 'onset',
					templateHrsBefore: 3,
					templateHrsAfter: 3,
					centileThreshold: 50
				}
			]
		}
	});
	core.plots.push(acto);
	const proc = new Process({ name: 'Normalize', args: {} }, v, null);
	v.processes.push(proc);
	core.storedValues.k = { source: 'manual', value: 3 };
	flushSync();
	return { t, v, w, scatter, acto, proc };
}

const saved = () => {
	flushSync();
	return JSON.parse(outputCoreAsJson());
};

/**
 * Each kind: a function of the fixture returning the op to apply. Setup that is not part of the
 * op (an orphan process to edit, a table process to remove) happens here, before S0 is taken.
 */
const CASES = {
	addPlot: ({ t, w }) => {
		const p = new Plot({
			type: 'scatterplot',
			name: 'New',
			plot: { data: [{ x: { refId: t.id }, y: { refId: w.id } }] }
		});
		return { kind: 'addPlot', plotData: JSON.parse(JSON.stringify(p)) };
	},
	removePlot: ({ scatter }) => ({ kind: 'removePlot', id: scatter.id }),
	setPlotProperty: ({ scatter }) => ({
		kind: 'setPlotProperty',
		id: scatter.id,
		key: 'name',
		value: 'Renamed'
	}),
	setPlotPosition: ({ scatter }) => ({
		kind: 'setPlotPosition',
		id: scatter.id,
		x: 123,
		y: 45,
		width: 321,
		height: 210
	}),
	setPlotInner: ({ scatter, w }) => {
		// What the recorders pass (plots/seriesDelete.js recordInnerEdit, plotEdits.js): a
		// serialised live inner, so each series column keeps its saved id. (Given a series
		// without an id, redo mints a fresh one each time; see the review note 2026-12-18.)
		const inner = JSON.parse(JSON.stringify(scatter.plot));
		inner.data[0].y = { id: inner.data[0].y.id, refId: w.id };
		return { kind: 'setPlotInner', id: scatter.id, inner };
	},
	setPlotInnerField: ({ scatter }) => ({
		kind: 'setPlotInnerField',
		id: scatter.id,
		path: 'padding.top',
		value: (scatter.plot.padding?.top ?? 0) + 17
	}),
	setPlotFields: ({ scatter }) => ({
		kind: 'setPlotFields',
		id: scatter.id,
		edits: [
			{ path: 'width', value: 432 },
			{ path: 'plot.padding.left', value: (scatter.plot.padding?.left ?? 0) + 9 }
		]
	}),
	setFacetOverride: ({ scatter }) => ({
		kind: 'setFacetOverride',
		id: scatter.id,
		unitKey: 'u1',
		path: 'ylimsLeftIN',
		value: [0, 5]
	}),
	setMarkerRule: ({ acto }) => ({
		kind: 'setMarkerRule',
		id: acto.id,
		ruleId: 'r1',
		patch: { centileThreshold: 70 }
	}),
	renameColumn: ({ w }) => ({ kind: 'renameColumn', id: w.id, name: 'Core temperature' }),
	renameNode: ({ acto }) => ({ kind: 'renameNode', target: 'plot', id: acto.id, name: 'Acto 2' }),
	setColumnTimeZone: ({ t }) => ({ kind: 'setColumnTimeZone', id: t.id, zone: '+13:00' }),
	setTimeSettings: () => ({ kind: 'setTimeSettings', showTimesIn: 'Pacific/Auckland' }),
	setRawCell: ({ w }) => ({ kind: 'setRawCell', columnId: w.id, row: 3, value: 99 }),
	setPlotMetricOut: ({ acto, w }) => ({
		kind: 'setPlotMetricOut',
		id: acto.id,
		metricOut: { r1_tau: w.id }
	}),
	addColumn: () => ({ kind: 'addColumn', columnData: { name: 'extra', type: 'number' } }),
	removeColumn: ({ v }) => ({ kind: 'removeColumn', id: v.id }),
	addProcess: ({ w }) => ({ kind: 'addProcess', columnId: w.id, processType: 'Normalize' }),
	removeProcess: ({ v, proc }) => ({ kind: 'removeProcess', columnId: v.id, processId: proc.id }),
	setProcessArg: ({ v, proc }) => ({
		kind: 'setProcessArg',
		columnId: v.id,
		processId: proc.id,
		key: 'normalizationType',
		value: 'min-max'
	}),
	addFreeTableProcess: ({ t, v }) => ({
		kind: 'addFreeTableProcess',
		tpType: 'BinnedData',
		args: { xIN: t.id, yIN: [v.id] }
	}),
	removeFreeTableProcess: ({ t, v }) => {
		applyOp({
			kind: 'addFreeTableProcess',
			tpType: 'BinnedData',
			args: { xIN: t.id, yIN: [v.id] }
		});
		flushSync();
		return { kind: 'removeFreeTableProcess', tpId: core.tableProcesses.at(-1).id };
	},
	setFreeTableProcessArg: ({ t, v }) => {
		applyOp({
			kind: 'addFreeTableProcess',
			tpType: 'BinnedData',
			args: { xIN: t.id, yIN: [v.id] }
		});
		flushSync();
		return {
			kind: 'setFreeTableProcessArg',
			tpId: core.tableProcesses.at(-1).id,
			key: 'binSize',
			value: 2
		};
	},
	setOrphanProcessArg: ({ w }) => {
		const orphan = new Process({ name: 'Normalize', args: { inIN: [w.id] } }, null, null);
		core.orphanProcesses.push(orphan);
		return {
			kind: 'setOrphanProcessArg',
			processId: orphan.id,
			key: 'normalizationType',
			value: 'min-max'
		};
	},
	setStoredValue: () => ({
		kind: 'setStoredValue',
		name: 'newValue',
		entry: { source: 'manual', value: 12 }
	}),
	removeStoredValue: () => ({ kind: 'removeStoredValue', name: 'k' }),
	renameStoredValue: () => ({ kind: 'renameStoredValue', oldName: 'k', newName: 'k2' }),
	setAppearanceMaps: ({ v }) => ({
		kind: 'setAppearanceMaps',
		series: { [v.id]: { colour: '#aa0000', edited: true } },
		categories: { A: { hex: '#00aa00' } }
	}),
	setAppColours: () => ({
		kind: 'setAppColours',
		colours: ['#112233', '#445566', '#778899', '#aabbcc']
	}),
	replaceColumnRefs: ({ v, w }) => ({ kind: 'replaceColumnRefs', newColId: w.id, oldColId: v.id }),
	swapColumnRefs: ({ v, w }) => ({ kind: 'swapColumnRefs', idA: v.id, idB: w.id }),
	graphPatch: ({ scatter }) => {
		// A recorded cascade, as recordGraphMutation stores it: capture, change, capture, and
		// put the graph back so the op is applied from the state it was recorded against.
		const before = captureGraph();
		removePlotsCascade([scatter.id]);
		const after = captureGraph();
		applyPatch(makePatch(after, before));
		flushSync();
		return { kind: 'graphPatch', patch: makePatch(before, after) };
	},
	batch: ({ scatter, w }) => ({
		kind: 'batch',
		ops: [
			{ kind: 'setPlotProperty', id: scatter.id, key: 'name', value: 'In a batch' },
			{ kind: 'renameColumn', id: w.id, name: 'Batched name' }
		]
	})
};

beforeAll(async () => {
	appConsts.plotMap = await loadPlots();
	appConsts.processMap = await loadProcesses();
	appConsts.tableProcessMap = await loadTableProcesses();
}, 120000);

let fx;
beforeEach(() => {
	fx = fixture();
});

describe('the op kinds this guard covers', () => {
	it('reads the dispatched kinds from operations.js', () => {
		expect(DISPATCHED.length).toBeGreaterThanOrEqual(33);
		expect(DISPATCHED).toContain('graphPatch');
		expect(DISPATCHED).toContain('batch');
	});

	it('has a case for every dispatched kind, and none for a kind that does not exist', () => {
		expect(Object.keys(CASES).sort()).toEqual([...DISPATCHED].sort());
	});
});

describe('undo and redo of every op kind restore the saved session exactly', () => {
	it.each(DISPATCHED)('%s', (kind) => {
		expect(CASES[kind], `no case for '${kind}'`).toBeTypeOf('function');
		const op = CASES[kind](fx);
		const s0 = saved();

		let canonical = null;
		const off = addOpListener((forward) => (canonical = forward));
		let inverse;
		try {
			inverse = applyOp(op);
		} finally {
			off();
		}
		expect(inverse, `${kind} was a no-op`).toBeTruthy();
		expect(canonical, `${kind} emitted nothing`).toBeTruthy();
		const s1 = saved();
		expect(s1, `${kind} changed nothing saved`).not.toEqual(s0);

		applyOp(inverse); // undo
		expect(saved()).toEqual(s0);

		const redoInverse = applyOp(canonical); // redo
		expect(saved()).toEqual(s1);

		applyOp(redoInverse); // undo again
		expect(saved()).toEqual(s0);
	});
});
