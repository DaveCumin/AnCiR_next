// The cases of the duplicate-name guards (guard.duplicate-names.test.js in the engine, and
// src/lib/_tests/duplicateNames.gui.guard.svelte.test.js in the app's views): every table
// process with a LIST input (an array field of its `columnIdFields`), from the node catalogue
// (src/lib/_demos/nodeCatalog.js TP_SPECS), with every list holding at least two columns, run
// through the headless engine with the list columns named as the caller says.
import { AncirSession } from '../src/engine/session.js';
import { selectOptionsOf } from '../src/engine/paramOptions.js';
import { getColumnById } from '$lib/core/Column.svelte';
import { displayNameOf } from '$lib/core/columnLabels.js';
import { resolveData } from './guardSupport.js';
import { specOf, tableProcesses, entryOf, paramNames } from './seriesGuardSupport.js';

/**
 * Nodes left out, with why. Every other node with a list input is checked, and a node with a
 * list input that is neither checked nor listed here fails 'covers every node with a list input'.
 */
export const EXCLUDED = {
	// Its list input is a bundle of columns it passes on by id (`set` port); it has no outputs
	// and computes nothing, so there are no numbers or labels to compare.
	ColumnSet: 'no outputs: forwards column ids',
	// `outColIds` is CollectColumns' own record of the columns it made, not an input a person
	// wires; its `colIds` list is checked.
	CollectColumns_outColIds: 'output bookkeeping, not an input'
};

/**
 * Params that keep a slow node quick here without changing what is checked: Moving Analysis
 * steps a week at a time over the catalogue's two weeks (two windows, not nine), as every
 * one of its analyses is run.
 */
const QUICK = { MovingAnalysis: { stepSize: 168 } };

/** Every node with a list input, with the list fields its catalogue instance wires. */
export function listNodes() {
	return tableProcesses()
		.map(([name, e]) => [name, e.columnIdFields?.array ?? []])
		.filter(([, fields]) => fields.length > 0);
}

/** A second, different column of the same kind (numbers moved, categories kept). */
const variant = (values, k) =>
	values.map((v) => (typeof v === 'number' ? v * (1 + 0.137 * k) + 0.71 * k : v));

/**
 * The catalogue instance of `name`, with every list field holding at least two columns (the
 * first column copied with different numbers when the catalogue wires one), all named by
 * `nameOf(field, position)`; the other inputs keep unique names.
 */
export function buildCase(name) {
	const spec = specOf(name);
	const data = spec.inputs.map((inp) => resolveData(inp.data));
	// The catalogue's args, wired with input POSITIONS, say which input goes in which field.
	const byPos = spec.args(spec.inputs.map((_, i) => i));
	const fields = (specFields(name) ?? []).filter((f) => !EXCLUDED[`${name}_${f}`]);
	const columns = spec.inputs.map((inp, i) => ({ type: inp.type, values: data[i], field: null }));
	const lists = {};
	for (const f of fields) {
		let pos = Array.isArray(byPos[f]) ? [...byPos[f]] : byPos[f] != null ? [byPos[f]] : [];
		if (pos.length === 0) continue; // the catalogue instance leaves this list empty
		while (pos.length < 2) {
			columns.push({
				type: columns[pos[0]].type,
				values: variant(columns[pos[0]].values, pos.length),
				field: f
			});
			pos.push(columns.length - 1);
		}
		for (const p of pos) columns[p].field = f;
		lists[f] = pos;
	}
	return { spec, columns, lists, byPos };
}

const specFields = (name) =>
	tableProcesses().find(([n]) => n === name)?.[1].columnIdFields?.array ?? [];

/**
 * The ways to wire a case: as the catalogue does, and with each single-column input left
 * unwired (`{ xIN: -1 }`), since a node may read its list differently then (Group Comparison
 * with no group column makes each y column a group, named by the column).
 */
export function wirings(name, kase) {
	const scalar = entryOf(name).columnIdFields?.scalar ?? [];
	return [{}, ...scalar.filter((f) => typeof kase.byPos[f] === 'number').map((f) => ({ [f]: -1 }))];
}

/**
 * Every choice of every select param of the node, one at a time (`{ method: 'kruskal' }`), read
 * from the node's own markup (engine/paramOptions.js): a node may handle names in one method
 * only (Kruskal-Wallis keyed its rank sums by group name; the t-test did not).
 */
export function choices(name) {
	const out = [];
	for (const [param, options] of selectOptionsOf('tableProcess', name))
		for (const v of options ?? [])
			if (!SLOW_CHOICES[`${name}.${param}=${v}`]) out.push({ [param]: v });
	return out;
}

/** Choices left out of choices(), with why: each takes seconds here. */
const SLOW_CHOICES = {
	// A rectangular-wave fit per window and series (about 1 s each); the fit's own handling of
	// names is checked through the Rectangular wave node.
	'MovingAnalysis.analysis=rectfit': 'a free rectangular-wave fit per window'
};

/**
 * Run a case with the list columns named by `listName(field, k)` (k = place in its list), and
 * the inputs in `unwire` (from wirings()) left unwired.
 */
export async function runCase(name, kase, listName, unwire = {}) {
	const s = new AncirSession(`dupnames-${name}`);
	const names = kase.columns.map((c, i) => `in${i}`);
	for (const [f, pos] of Object.entries(kase.lists))
		pos.forEach((p, k) => (names[p] = listName(f, k)));
	const added = s.importColumns(
		kase.columns.map((c, i) => ({ name: names[i], type: c.type, values: c.values }))
	);
	const ids = added.map((a) => a.id);
	const args = kase.spec.args(ids.slice(0, kase.spec.inputs.length));
	for (const [f, pos] of Object.entries(kase.lists)) args[f] = pos.map((p) => ids[p]);
	Object.assign(args, unwire);
	delete args.out;
	delete args.preProcesses;
	// Per-series reports a node can switch on are switched on, so what they show is checked
	// too: a permutation test (with few permutations, to stay quick).
	const params = paramNames(entryOf(name));
	if (params.includes('permuteTest')) Object.assign(args, { permuteTest: true, nPermutations: 9 });
	Object.assign(args, QUICK[name] ?? {});
	const res = await s.runTableProcess(name, args);
	const outputs = (res.outputs ?? []).map((o) => {
		const col = getColumnById(o.columnId);
		return { key: o.key, data: col.getData() ?? [], name: col.name, label: displayNameOf(col) };
	});
	return { res, outputs, stats: res.stats ?? null, session: s };
}
