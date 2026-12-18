// No node may be wired into itself (UX review 2026-12-18, D3).
//
// The Cosinor's Values picker listed the node's own Mesor, Amplitude, ... outputs; picking one
// wired the fit into itself. The rule is general: a column a node writes, or anything computed
// from one at any depth, must never feed that node. These tests cover the three ways a column
// is computed from others (refId, a free process's producer port, a TableProcess's args.out),
// then iterate the node registry so a node whose inputs the walk cannot see fails here.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { core, appConsts } from '$lib/core/core.svelte.js';
import { loadTableProcesses } from '$test/tableProcessRegistry.js';
import { TP_SPECS } from '$lib/_demos/nodeCatalog.js';
import { makeCycleCheck, wouldCreateCycle, nodeOutputIds, nodeInputIds } from './wiringCycles.js';

const setup = ({ columns = [], processes = [], tableProcesses = [] } = {}) => {
	core.data = columns;
	core.orphanProcesses = processes;
	core.tableProcesses = tableProcesses;
};

beforeEach(() => setup());

describe('a node and its own outputs', () => {
	const cosinor = { id: 1, args: { xIN: 10, yIN: [11], out: { mesor_11: 20, amplitude_11: 21 } } };
	beforeEach(() =>
		setup({
			columns: [{ id: 10 }, { id: 11 }, { id: 20 }, { id: 21 }, { id: 30 }],
			tableProcesses: [cosinor]
		})
	);

	it('flags every output column the node writes', () => {
		expect(wouldCreateCycle(cosinor, 20)).toBe(true);
		expect(wouldCreateCycle(cosinor, 21)).toBe(true);
	});

	it('leaves its inputs and unrelated columns alone', () => {
		const loops = makeCycleCheck(cosinor);
		expect([10, 11, 30].map(loops)).toEqual([false, false, false]);
	});

	it('ignores unwired outputs (-1, null) and junk ids', () => {
		const tp = { id: 2, args: { yIN: [11], out: { a: -1, b: null, c: 20 } } };
		expect([...nodeOutputIds(tp)]).toEqual([20]);
		expect(wouldCreateCycle(tp, 0)).toBe(false);
		expect(wouldCreateCycle(tp, -1)).toBe(false);
		expect(wouldCreateCycle(tp, 'x')).toBe(false);
	});

	it('checks nothing for no node (a plot, a data node)', () => {
		expect(wouldCreateCycle(null, 20)).toBe(false);
	});
});

describe('anything computed from the outputs, at any depth', () => {
	it('through another analysis (args.out)', () => {
		const a = { id: 1, args: { yIN: [10], out: { m: 20 } } };
		const b = { id: 2, args: { yIN: [20], out: { s: 21 } } };
		const c = { id: 3, args: { xIN: 10, yIN: [21], out: { t: 22 } } };
		setup({ columns: [10, 20, 21, 22].map((id) => ({ id })), tableProcesses: [a, b, c] });
		expect(wouldCreateCycle(a, 22)).toBe(true);
		expect(wouldCreateCycle(c, 20)).toBe(false); // upstream of c, not downstream
	});

	it('through a referential column (refId)', () => {
		const a = { id: 1, args: { yIN: [10], out: { m: 20 } } };
		setup({ columns: [{ id: 10 }, { id: 20 }, { id: 21, refId: 20 }], tableProcesses: [a] });
		expect(wouldCreateCycle(a, 21)).toBe(true);
	});

	it('through a free process (producer column), and for a free process itself', () => {
		const a = { id: 1, args: { yIN: [10], out: { m: 20 } } };
		const smooth = { id: 5, args: { inIN: [20] } };
		setup({
			columns: [
				{ id: 10 },
				{ id: 20 },
				{ id: 21, producerNodeId: 'process_5', producerPort: 'out_20' }
			],
			processes: [smooth],
			tableProcesses: [a]
		});
		expect(wouldCreateCycle(a, 21)).toBe(true);
		// The free process's own output feeding the free process.
		expect(wouldCreateCycle(smooth, 21)).toBe(true);
		expect(wouldCreateCycle(smooth, 10)).toBe(false);
	});

	it('terminates on a graph that already loops', () => {
		const a = { id: 1, args: { yIN: [21], out: { m: 20 } } };
		const b = { id: 2, args: { yIN: [20], out: { s: 21 } } };
		setup({ columns: [{ id: 20 }, { id: 21 }, { id: 99 }], tableProcesses: [a, b] });
		const other = { id: 3, args: { yIN: [], out: { z: 98 } } };
		expect(wouldCreateCycle(other, 21)).toBe(false);
		expect(wouldCreateCycle(a, 21)).toBe(true);
	});
});

describe('every registered analysis', () => {
	beforeAll(async () => {
		appConsts.tableProcessMap = await loadTableProcesses();
	});

	it('has a catalog spec to wire it with', () => {
		const specd = new Set(TP_SPECS.map((s) => s.name));
		expect([...appConsts.tableProcessMap.keys()].filter((k) => !specd.has(k))).toEqual([]);
	});

	// A node whose inputs the walk cannot see would let a loop through it go unnoticed: the
	// column picker of an UPSTREAM node would offer this node's output.
	it.each(TP_SPECS.map((s) => [s.name, s]))(
		'%s: its inputs are seen, its outputs and their descendants are refused',
		(name, spec) => {
			const inputIds = spec.inputs.map((_, i) => 100 + i);
			const args = spec.args(inputIds);
			const tp = { id: 1, name, args: { ...args, out: { first: 200, second: 201 } } };
			const downstream = { id: 2, name: 'Downstream', args: { yIN: [200], out: { r: 300 } } };
			setup({
				columns: [...inputIds, 200, 201, 300].map((id) => ({ id })),
				tableProcesses: [tp, downstream]
			});
			const loops = makeCycleCheck(tp);
			expect(loops(200)).toBe(true);
			expect(loops(201)).toBe(true);
			expect(loops(300)).toBe(true);
			expect(inputIds.filter(loops)).toEqual([]);
			// An upstream node's picker must see through this one: every column the spec wires
			// in counts as an input of it.
			const live = nodeInputIds(tp);
			const wired = inputIds.filter((id) => JSON.stringify(args).match(new RegExp(`\\b${id}\\b`)));
			expect(wired.filter((id) => !live.has(id))).toEqual([]);
			const upstream = { id: 3, args: { yIN: [], out: { u: inputIds[0] } } };
			if (live.size) expect(wouldCreateCycle(upstream, 200)).toBe(live.has(inputIds[0]));
		}
	);
});
