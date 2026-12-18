// @ts-nocheck
/**
 * Guard: every analysis survives degenerate input. For EVERY table process in the node
 * catalogue (src/lib/_demos/nodeCatalog.js TP_SPECS, which allNodesCoverage.test.js keeps in
 * step with the registry), its input columns are replaced by
 *
 *   empty      no rows at all
 *   one row    the first row only
 *   missing    every cell blank (null), at the catalogue's length
 *   constant   every number column one value (time and category columns kept)
 *   two rows   the first two rows (the least most fits can be asked to use)
 *
 * and the node's func must return (never throw, never hang), with a boolean valid flag. A
 * node that refuses ("valid" false, a reason) passes; a crash in an editor is what a user
 * sees as a blank panel or a stuck spinner. A test review (2026-12-18) found no registry-wide
 * check of this: the mcp guards cover blank ENDS, rounded times and window widths, all on
 * well-formed data.
 *
 * KNOWN lists a node and variant that throws today, with why; it only shrinks (an entry that
 * now passes fails as stale).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { core, appConsts } from '$lib/core/core.svelte.js';
import { getColumnById } from '$lib/core/Column.svelte';
import { clearProcessNodeGraphCache } from '$lib/core/ProcessNode.svelte.js';
import { loadProcesses } from '$test/processRegistry.js';
import { loadPlots } from '$test/plotRegistry.js';
import { loadTableProcesses } from '$test/tableProcessRegistry.js';
import { TP_SPECS, buildAllNodes } from '$lib/_demos/nodeCatalog.js';

// `<node> | <variant>` -> why it throws today (each one reported in the review note).
const KNOWN = {};

const VARIANTS = {
	empty: () => [],
	'one row': (vals) => vals.slice(0, 1),
	'two rows': (vals) => vals.slice(0, 2),
	missing: (vals) => vals.map(() => null),
	constant: (vals, col) => (col.type === 'number' ? vals.map(() => 7) : vals)
};

let built;
const original = new Map();

beforeAll(async () => {
	appConsts.processMap = await loadProcesses();
	appConsts.plotMap = await loadPlots();
	appConsts.tableProcessMap = await loadTableProcesses();
	core.data = [];
	core.plots = [];
	core.tableProcesses = [];
	core.groups = [];
	core.notes = [];
	core.orphanProcesses = [];
	core.storedValues = {};
	core.rawData = new Map();
	clearProcessNodeGraphCache();
	built = buildAllNodes();
	for (const [k, v] of core.rawData) original.set(k, v);
}, 120000);

/**
 * The columns a node reads: its registry `columnIdFields` (scalar and array), and the column
 * tokens of a formula. Only source columns the catalogue created are replaced.
 */
function inputColumns(spec, tp) {
	const cif = appConsts.tableProcessMap.get(spec.name)?.columnIdFields ?? {};
	const ids = new Set();
	const add = (v) => {
		if (typeof v === 'number' && v >= 0) ids.add(v);
	};
	for (const f of cif.scalar ?? []) add(tp.args?.[f]);
	for (const f of cif.array ?? []) {
		const v = tp.args?.[f];
		for (const x of Array.isArray(v) ? v : [v]) add(x);
	}
	for (const t of tp.args?.tokens ?? []) if (t?.type === 'col') add(t.id);
	return [...ids].map(getColumnById).filter((c) => c && original.has(c.data));
}

function setData(col, values) {
	core.rawData.set(col.data, values);
	if (typeof col.rawDataVersion === 'number') col.rawDataVersion++;
}

async function runWith(spec, variant) {
	const tp = core.tableProcesses.find((t) => t.name === spec.name);
	const cols = inputColumns(spec, tp);
	try {
		for (const c of cols) setData(c, VARIANTS[variant](original.get(c.data), c));
		// The node must really read the replaced data (not a cached copy of the original).
		for (const c of cols) {
			const want = VARIANTS[variant](original.get(c.data), c).length;
			if (c.getData().length !== want) throw new Error(`${c.name}: replaced data not read`);
		}
		const entry = appConsts.tableProcessMap.get(spec.name);
		let res = entry.func(tp.args);
		if (spec.isAsync || typeof res?.then === 'function') res = await res;
		return { res, cols };
	} finally {
		for (const c of cols) setData(c, original.get(c.data));
	}
}

const CASES = TP_SPECS.filter((s) => s.inputs.length > 0).flatMap((s) =>
	Object.keys(VARIANTS).map((v) => [s, v])
);

describe('every analysis returns on degenerate input', () => {
	it('covers every catalogued table process with inputs', () => {
		expect(built.tpIds.length).toBe(TP_SPECS.length);
		const withInputs = TP_SPECS.filter((s) => s.inputs.length > 0);
		expect(withInputs.length).toBeGreaterThanOrEqual(35);
		expect(CASES).toHaveLength(withInputs.length * Object.keys(VARIANTS).length);
	});

	it.each(CASES.map(([s, v]) => [`${s.name} | ${v}`, s, v]))('%s', async (key, spec, variant) => {
		let error = null;
		let out;
		try {
			out = await runWith(spec, variant);
		} catch (e) {
			error = e;
		}
		if (KNOWN[key]) {
			expect(error, `${key} no longer throws: remove it from KNOWN`).not.toBeNull();
			return;
		}
		expect(error, `${key} threw: ${error?.stack?.split('\n').slice(0, 3).join(' | ')}`).toBeNull();
		expect(out.cols.length, `${spec.name}: found no input columns to replace`).toBeGreaterThan(0);
		const validAt = spec.validAt ?? 1;
		const valid = Array.isArray(out.res) ? out.res[validAt] : out.res?.valid;
		expect(typeof valid, `${key}: valid flag`).toBe('boolean');
	});
});
