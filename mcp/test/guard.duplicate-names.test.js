// Guard: an input's NAME is a label, never a key. For EVERY table process that takes a list of
// columns in one input (an array field of `columnIdFields`: yIN, xsIN, colIds, valueColIds,
// aValuesIN, ...), two columns that share a name give the same numbers as the same columns
// with unique names, and the node keeps them apart in what it shows: its output column names,
// their display labels, and any output whose VALUES are input names (DescribeData's
// `variable`, WideToLong's `category`) stay as distinct as they were with unique names.
//
// Generalises 2026-12-03 exemplar study 56: Kruskal-Wallis keyed its rank sums by group name,
// so two Cosinor acrophase columns (both "Acrophase") pooled their ranks (H 63 for scipy's
// 3.857). GroupComparison.duplicateNames.guard.test.js pins that node's every test mode.
//
// The nodes and their inputs come from the registry and the node catalogue
// (src/lib/_demos/nodeCatalog.js TP_SPECS, a valid instance of every node), not a hand list.
// A field the catalogue instance leaves empty gets the column the node's first list holds.
import { describe, expect, it } from 'vitest';
import { ensureRegistry, describeDifference, firstDifference } from './seriesGuardSupport.js';
import {
	EXCLUDED,
	listNodes,
	buildCase,
	runCase,
	wirings,
	choices
} from './duplicateNamesCases.js';

// The registry is loaded before the tests are defined: they are one per registered node.
await ensureRegistry();

/** The numbers of a stats object (GroupComparison, Rayleigh...), without names and text. */
const statNumbers = (stats) =>
	JSON.parse(
		JSON.stringify(stats ?? null, (k, v) =>
			typeof v === 'string' || k === 'warnings' || k === 'notes' ? undefined : v
		)
	);

/** True when equal things in `b` were equal in `a` (b keeps every distinction a makes). */
function keepsDistinct(a, b) {
	const seen = new Map();
	for (let i = 0; i < a.length; i++) {
		const kb = JSON.stringify(b[i]);
		const ka = JSON.stringify(a[i]);
		if (seen.has(kb) && seen.get(kb) !== ka)
			return `"${b[i]}" stands for both "${seen.get(kb)}" and ${ka}`;
		seen.set(kb, ka);
	}
	return null;
}

describe('two inputs with one name: same numbers, still told apart', () => {
	it('covers every node with a list input', () => {
		const nodes = listNodes();
		expect(nodes.length).toBeGreaterThanOrEqual(25);
		for (const [name, fields] of nodes) {
			if (EXCLUDED[name]) continue;
			const kase = buildCase(name);
			const wired = Object.keys(kase.lists);
			const unwired = fields.filter((f) => !wired.includes(f) && !EXCLUDED[`${name}_${f}`]);
			// A list the catalogue leaves empty is allowed only when another list is checked.
			expect(
				wired.length,
				`${name}: no list input wired (${fields.join(', ')}); ${unwired}`
			).toBeGreaterThan(0);
		}
	});

	for (const [name] of listNodes()) {
		if (EXCLUDED[name]) continue;
		it(
			name,
			async () => {
				const kase = buildCase(name);
				let checked = 0;
				// Each wiring with the node's defaults, then (as wired by the catalogue, and with each
				// single-column input unwired) every choice of every select param.
				const runs = wirings(name, kase).flatMap((w) => [
					w,
					...choices(name).map((c) => ({ ...w, ...c }))
				]);
				for (const unwire of runs) {
					const how = `${name} ${JSON.stringify(unwire)}`;
					const unique = await runCase(name, kase, (f, k) => `${f}_u${k}`, unwire);
					// Some inputs and choices need other data: a run the node refuses with unique names
					// is skipped (the catalogue's own wiring with defaults must run).
					if (!unique.res.valid && Object.keys(unwire).length) continue;
					expect(unique.res.valid, `${how}: ${unique.res.error}`).toBe(true);
					// One shared name per list (`same_yIN`): names repeat within a list, never across
					// lists, as Join Data pairs its A and B columns BY NAME on purpose (v82.29).
					const dup = await runCase(name, kase, (f) => `same_${f}`, unwire);
					expect(dup.res.valid, `${how} with duplicate names: ${dup.res.error}`).toBe(true);
					checkSame(how, unique, dup);
					checked++;
				}
				expect(checked).toBeGreaterThan(0);
			},
			60000
		);
	}
});

/** The duplicate-name run gives the unique-name run's numbers, and tells its inputs apart. */
function checkSame(how, unique, dup) {
	// The same outputs, with the same numbers.
	expect(
		dup.outputs.map((o) => o.key),
		how
	).toEqual(unique.outputs.map((o) => o.key));
	for (const [i, u] of unique.outputs.entries()) {
		const d = dup.outputs[i];
		const numeric = u.data.some((v) => typeof v === 'number');
		if (numeric) {
			expect(
				firstDifference(u.data, d.data, 1e-9),
				`${how}: ${describeDifference(u.key, u.data, d.data)}`
			).toBe(-1);
		} else {
			// Values that are names: every distinction of the unique run is kept.
			expect(keepsDistinct(u.data, d.data), `${how}: ${u.key} values`).toBeNull();
		}
	}
	expect(statNumbers(dup.stats), `${how}: statistics`).toEqual(statNumbers(unique.stats));

	// Output columns keep distinct names and labels.
	const names = dup.outputs.map((o) => o.name);
	expect(
		names.filter((n, i) => names.indexOf(n) !== i),
		`${how}: duplicate output names`
	).toEqual([]);
	expect(
		keepsDistinct(
			unique.outputs.map((o) => o.label),
			dup.outputs.map((o) => o.label)
		),
		`${how}: output labels`
	).toBeNull();
}
