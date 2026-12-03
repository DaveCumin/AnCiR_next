// Guard: a node with several y inputs treats each one on its own. For EVERY table process with
// a `yIN` list (from the registry), each series' results when run together with another equal
// its results when run alone, also when the series start and end at different times (one has
// blank cells where the other has data, on the shared x).
//
// Generalises 2026-12-03 exemplar finding (Average Profile): several series on one x were
// folded from each series' own first sample, so a series that started later was shifted
// against the shared bin times (engine.average-profile-shared-x.test.js pins that node).
//
// How results are matched (seriesGuardSupport.js normalises the keys):
//   · a per-series output (`avgprof_#1`) is compared with the lone run's (`avgprof_#0`), value
//     by value; when the node puts every series on one shared x output (`avgprofx`, `binnedx`)
//     and the grids differ, the values are compared at the x both grids hold, and every x only
//     the joint grid holds must be blank for that series;
//   · a per-series row of a shared output (one row per y: `mesor`, `IS`) is compared with the
//     lone run's single row.
import { describe, expect, it } from 'vitest';
import {
	ensureRegistry,
	tableProcesses,
	runSeries,
	times,
	cosine,
	closeValue,
	describeDifference,
	firstDifference
} from './seriesGuardSupport.js';

// The registry is loaded before the tests are defined: they are one per registered node.
await ensureRegistry();

/**
 * Nodes left out, with why. Every other node with a `yIN` list is checked, and a new one fails
 * 'covers every node with a y list' until it is checked or listed here.
 */
const EXCLUDED = {
	// Compares its y columns WITH each other (each column a group, or tested across groups of x
	// with a family-wise correction): a joint result is the point.
	GroupComparison: 'compares the columns with each other',
	// Correlates every PAIR of its y columns, with a correction over the pairs.
	Correlation: 'correlates pairs of columns',
	// One key column orders every column together.
	Sort: 'one key orders all columns',
	// Its rule reads named y columns (groups[].target); the others ride along.
	Crossing: 'one rule over named columns',
	// Combines its columns (xsIN) into ONE result column, row by row; `yIN` is a legacy field.
	ColumnFunctions: 'combines its columns into one'
};

/** Params where the defaults are slow or do nothing; what is checked is unchanged. */
const QUICK = {
	// A periodogram per window: 2-day windows a day apart over the 8-day record.
	MovingAnalysis: { windowSize: 48, stepSize: 24 },
	// A new Split has no split times (it waits for them); one cut halfway.
	Split: { splitTimes: [96] }
};

const yNodes = () =>
	tableProcesses()
		.filter(([, e]) => (e.columnIdFields?.array ?? []).includes('yIN'))
		.map(([name]) => name);

// 8 days hourly. A covers the record; B starts 31 h later and stops 13 h earlier.
const X = times(192, 1);
const A = cosine(X, { phase: 3, amp: 4, seed: 1 });
const B = cosine(X, { phase: 9, amp: 2, mesor: 6, seed: 2 }).map((v, i) =>
	i < 31 || i >= 179 ? null : v
);

const perSeries = (key) => /#\d+/.test(key);
const SHARED_ROWS = 2; // one row per y in the joint run

/** The shared x output of a run: a key with no series in it whose length is `len`. */
function sharedX(run, len) {
	for (const [k, o] of run.outputs)
		if (!perSeries(k) && o.data.length === len && len > SHARED_ROWS) return o.data;
	return null;
}

/** Compare series `i` of the joint run with its lone run; returns the problems found. */
function compareSeries(name, joint, alone, i) {
	const problems = [];
	for (const [k, o] of joint.outputs) {
		if (perSeries(k)) {
			if (!new RegExp(`#${i}(?!\\d)`).test(k)) continue;
			const ak = k.replace(new RegExp(`#${i}(?!\\d)`, 'g'), '#0');
			const a = alone.outputs.get(ak);
			if (!a) {
				problems.push(`${k}: no ${ak} when run alone`);
				continue;
			}
			if (firstDifference(o.data, a.data, 1e-9) < 0) continue;
			// Different grids: compare on the x both hold.
			const xj = sharedX(joint, o.data.length);
			const xa = sharedX(alone, a.data.length);
			if (!xj || !xa) {
				problems.push(describeDifference(`${k} (no shared x to align on)`, o.data, a.data));
				continue;
			}
			const at = new Map(xa.map((x, n) => [String(x), a.data[n]]));
			for (let n = 0; n < xj.length; n++) {
				const want = at.has(String(xj[n])) ? at.get(String(xj[n])) : null;
				if (!closeValue(o.data[n], want, 1e-9)) {
					problems.push(`${k} at x ${xj[n]}: ${o.data[n]} together, ${want} alone`);
					break;
				}
			}
		} else if (o.data.length === SHARED_ROWS) {
			const a = alone.outputs.get(k);
			if (!a || a.data.length !== 1) continue; // not a per-y row (a 2-point grid)
			if (!closeValue(o.data[i], a.data[0], 1e-9))
				problems.push(`${k}[${i}]: ${o.data[i]} together, ${a.data[0]} alone`);
		}
	}
	return problems;
}

describe('each y input gives what it gives alone', () => {
	it('covers every node with a y list', () => {
		expect(yNodes().length).toBeGreaterThanOrEqual(22);
	});

	for (const name of yNodes()) {
		if (EXCLUDED[name]) continue;
		it(
			name,
			async () => {
				const run = (ys) => runSeries(name, { x: X, ys, params: QUICK[name] ?? {} });
				const joint = await run([
					{ name: 'A', values: A },
					{ name: 'B', values: B }
				]);
				expect(joint.valid, `${name}: ${joint.error}`).toBe(true);
				const loneA = await run([{ name: 'A', values: A }]);
				const loneB = await run([{ name: 'B', values: B }]);
				const problems = [
					...compareSeries(name, joint, loneA, 0).map((p) => `A: ${p}`),
					...compareSeries(name, joint, loneB, 1).map((p) => `B: ${p}`)
				];
				expect(problems, name).toEqual([]);
				// Something was compared: a node whose outputs this guard cannot read is not passed.
				const compared = [...joint.outputs.keys()].filter(
					(k) => perSeries(k) || joint.outputs.get(k).data.length === SHARED_ROWS
				);
				expect(compared.length, `${name}: outputs ${[...joint.outputs.keys()]}`).toBeGreaterThan(0);
			},
			60000
		);
	}
});
