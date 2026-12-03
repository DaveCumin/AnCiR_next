// Guard: blanks before the first value and after the last never change a result. For EVERY
// node that takes columns (every table process with an input and every column transform, from
// the registry), padding its input columns with blank cells at both ends, in every spelling of
// blank the app accepts (null, NaN, '' and undefined, each on its own), gives the same results
// on the real data: per-row outputs hold the same values on the real rows and blanks on the
// padding; everything else is unchanged.
//
// Two shapes of padding:
//   · blank ROWS (every input blank there, as a table's trailing empty lines), for every node;
//   · a series that starts later and stops earlier than its clock (y blank, x still counting),
//     for every node with an x and a y list; an output on a grid of x (bins, windows) may then
//     cover the padded times, with blanks there, but its values on the real data must not move.
//
// Generalises 2026-12-03 exemplar study 41: Frequency Filter filtered the blanks after a
// shorter colony's last value as data, and 65 of 78 bees' results changed
// (src/lib/utils/filters.blankEnds.guard.test.js pins that filter).
//
// The inputs and params come from the node catalogue (src/lib/_demos/nodeCatalog.js TP_SPECS
// and PROCESS_SPECS: a valid instance of every node), and each select param's every choice is
// run too, as the engine reads them from the node's markup (engine/paramOptions.js).
import { describe, expect, it } from 'vitest';
import { AncirSession } from '../src/engine/session.js';
import { selectOptionsOf } from '../src/engine/paramOptions.js';
import { core } from '$lib/core/core.svelte.js';
import { getColumnById } from '$lib/core/Column.svelte';
import { PROCESS_SPECS } from '$lib/_demos/nodeCatalog.js';
import { resolveData } from './guardSupport.js';
import {
	ensureRegistry,
	specOf,
	tableProcesses,
	columnProcesses,
	entryOf,
	paramNames as paramNamesOf,
	times,
	cosine,
	closeValue,
	describeDifference,
	firstDifference
} from './seriesGuardSupport.js';

// The registry is loaded before the tests are defined: they are one per registered node.
await ensureRegistry();

const LEAD = 5;
const TRAIL = 7;
/** Every way a cell can be blank in the app's columns. */
const BLANKS = { null: null, NaN: NaN, empty: '', undefined: undefined };
const isBlank = (v) => v == null || v === '' || (typeof v === 'number' && Number.isNaN(v));

/**
 * Table processes left out, with why. Every other node with an input is checked, and a new
 * one fails 'covers every node' until it is checked or listed here.
 */
const EXCLUDED_TP = {
	// Collects or forwards whole columns, by id, including their blanks: the padding IS the
	// output, by design, and there is no computation on the values to move.
	CollectColumns: 'passes its columns through as they are',
	ColumnSet: 'forwards column ids, no outputs',
	// Turns rows into rows: a blank row in is a blank row out, on purpose (one row per input row).
	WideToLong: 'one output row per input row, blank rows included',
	LongToWide: 'one output row per time, blank times included'
};

/** Column transforms left out, with why. */
const EXCLUDED_PROCESS = {
	// Its edits name rows by POSITION (row 3 set to 10): rows before the data move every edit, by
	// design.
	EditValue: 'edits refer to row positions'
};

/**
 * Nodes that reorder rows and put blank cells LAST, by design: the padded run's rows are the
 * plain run's rows, then the padding.
 */
const BLANKS_LAST = { Sort: 'sorts blank cells to the end' };

/** Choices left out, with why (each takes seconds). */
const SLOW_CHOICES = {
	'MovingAnalysis.analysis=rectfit': 'a free rectangular-wave fit per window'
};

/** A copy of `values` with `lead` and `trail` cells of `blank` around it. */
const pad = (values, blank, lead = LEAD, trail = TRAIL) => [
	...Array(lead).fill(blank),
	...values,
	...Array(trail).fill(blank)
];

/**
 * Import columns, then put the exact values (NaN, '', undefined included) into the store:
 * the engine's import takes null only, as a script's does, but the app's columns hold every
 * spelling (a CSV's empty cell is '', a transform's missing value NaN).
 */
function importExact(s, cols) {
	const added = s.importColumns(
		cols.map((c) => ({ ...c, values: c.values.map((v) => (isBlank(v) ? null : v)) }))
	);
	added.forEach((a, i) => core.rawData.set(a.id, cols[i].values.slice()));
	return added.map((a) => a.id);
}

/** Every choice of every select param of a node, one at a time. */
function choices(kind, name) {
	const out = [];
	for (const [param, options] of selectOptionsOf(kind, name))
		for (const v of options ?? [])
			if (!SLOW_CHOICES[`${name}.${param}=${v}`]) out.push({ [param]: v });
	return out;
}

/** Run a catalogue table process on its inputs as given; outputs as { key: data }. */
async function runTP(name, inputs, over = {}) {
	const spec = specOf(name);
	const s = new AncirSession(`blank-${name}`);
	const ids = importExact(s, inputs);
	const args = { ...spec.args(ids), ...over };
	delete args.out;
	delete args.preProcesses;
	const res = await s.runTableProcess(name, args);
	const out = {};
	for (const o of res.outputs ?? []) out[o.key] = getColumnById(o.columnId).getData() ?? [];
	return { valid: res.valid !== false, error: res.error, out };
}

/**
 * Problems in `padded` against `plain`: a per-row output (one value per input row) holds the
 * plain values on the real rows and blanks on the padding; an output on an x grid is compared
 * at the x both runs hold (the padded run's extra x must be blank in every series); anything
 * else must be equal.
 */
function compare(
	plain,
	padded,
	{ n, lead, gridKeys = [], curveKeys = [], blanksLast = false, tol = 1e-9 }
) {
	const problems = [];
	const keys = Object.keys(plain.out);
	const extra = Object.keys(padded.out).filter((k) => !(k in plain.out));
	if (extra.length) problems.push(`outputs only when padded: ${extra}`);
	const grid = (run) => gridKeys.map((g) => run.out[g]).find((x) => x);
	for (const k of keys) {
		const a = plain.out[k];
		const b = padded.out[k];
		if (!b) {
			problems.push(`${k}: missing when padded`);
			continue;
		}
		if (firstDifference(a, b, tol) < 0) continue;
		// A grid (bin or window times) may reach further when padded, over the padded times: it
		// must still hold every plain x, and the series' values there are checked below.
		if (gridKeys.includes(k) && a.every((x) => b.some((y) => closeValue(x, y, tol)))) continue;
		if (a.length === n && b.length !== n) {
			// One value per input row (a node that sorts blanks last has the real rows first).
			const from = blanksLast ? 0 : lead;
			const real = b.slice(from, from + n);
			if (firstDifference(a, real, tol) >= 0)
				problems.push(describeDifference(`${k} (real rows)`, a, real, tol));
			const padRows = [...b.slice(0, from), ...b.slice(from + n)];
			if (!gridKeys.includes(k) && !curveKeys.includes(k) && padRows.some((v) => !isBlank(v)))
				problems.push(
					`${k}: padding rows hold ${JSON.stringify(padRows.filter((v) => !isBlank(v)).slice(0, 3))}`
				);
			continue;
		}
		const ga = grid(plain);
		const gb = grid(padded);
		if (ga && gb && a.length === ga.length && b.length === gb.length && !gridKeys.includes(k)) {
			const at = new Map(ga.map((x, i) => [String(x), a[i]]));
			const bad = gb.findIndex((x, i) =>
				at.has(String(x)) ? !closeValue(b[i], at.get(String(x)), tol) : !isBlank(b[i])
			);
			if (bad >= 0)
				problems.push(`${k} at x ${gb[bad]}: ${b[bad]} padded, ${at.get(String(gb[bad]))} plain`);
			continue;
		}
		problems.push(describeDifference(k, a, b, tol));
	}
	return problems;
}

/** The catalogue inputs of a table process, resolved. */
const catalogueInputs = (name) =>
	specOf(name).inputs.map((inp, i) => ({
		name: inp.name ?? `in${i}`,
		type: inp.type,
		values: resolveData(inp.data)
	}));

const withInputs = () =>
	tableProcesses()
		.filter(([name]) => specOf(name).inputs.length > 0)
		.map(([name]) => name);

/** The grid output keys of a node: its x output (`xOutKey`, or `defaults.out`'s x-like key). */
function gridKeysOf(name) {
	const e = entryOf(name);
	const keys = Object.keys(e.defaults?.get?.('out') ?? {});
	return [e.xOutKey, ...keys.filter((k) => /x$|time$|^nwday$/.test(k))].filter(Boolean);
}

describe('blank rows before and after the data change nothing', () => {
	it('covers every node with an input', () => {
		expect(withInputs().length).toBeGreaterThanOrEqual(35);
		expect(columnProcesses().length).toBeGreaterThanOrEqual(9);
	});

	for (const name of withInputs()) {
		if (EXCLUDED_TP[name]) continue;
		it(`${name}`, async () => {
			const inputs = catalogueInputs(name);
			const n = inputs[0].values.length;
			const runs = [{}, ...choices('tableProcess', name)];
			let compared = 0;
			const all = [];
			for (const over of runs) {
				const plain = await runTP(name, inputs, over);
				if (!plain.valid) {
					// The catalogue's own params must run; another choice may need other data.
					expect(Object.keys(over).length, `${name}: ${plain.error}`).toBeGreaterThan(0);
					continue;
				}
				// Every spelling on its own with the defaults; with each other choice, one mix.
				const spellings = Object.keys(over).length ? [['mixed', null]] : Object.entries(BLANKS);
				for (const [spell, blank] of spellings) {
					const padded = await runTP(
						name,
						inputs.map((c) => ({
							...c,
							values:
								spell === 'mixed'
									? [
											NaN,
											'',
											null,
											undefined,
											NaN,
											...c.values,
											null,
											'',
											NaN,
											undefined,
											'',
											null,
											NaN
										]
									: pad(c.values, c.type === 'number' || isBlank(blank) ? blank : null)
						})),
						over
					);
					const how = `${name} ${JSON.stringify(over)} blanks ${spell}`;
					if (!padded.valid) {
						all.push(`${how}: refused when padded: ${padded.error}`);
						continue;
					}
					// Inputs of other lengths (an x and a y of the catalogue differ) are not row-aligned.
					const problems = compare(plain, padded, {
						n: inputs.every((c) => c.values.length === n) ? n : -1,
						lead: LEAD,
						gridKeys: gridKeysOf(name),
						blanksLast: Boolean(BLANKS_LAST[name])
					});
					if (problems.length) all.push(`${how}: ${problems.join(' | ')}`);
					compared++;
				}
			}
			if (all.length) throw new Error(all.join('\n'));
			expect(compared).toBeGreaterThan(0);
		}, 60000);
	}

	for (const [name] of columnProcesses()) {
		if (EXCLUDED_PROCESS[name]) continue;
		it(`transform ${name}`, () => {
			const spec = PROCESS_SPECS.find((p) => p.name === name);
			expect(spec, `nodeCatalog PROCESS_SPECS has ${name}`).toBeTruthy();
			const values = resolveData(spec.data);
			const run = (vals, over) => {
				const s = new AncirSession(`blank-t-${name}`);
				const [self, other] = importExact(s, [
					{ name: 'v', type: spec.colType, values: vals },
					{ name: 'other', type: 'number', values: vals.map((v) => (isBlank(v) ? v : v)) }
				]);
				const args = {};
				spec.setup(args, { selfId: self, otherId: other });
				Object.assign(args, over);
				s.addColumnProcess(self, name, args);
				return getColumnById(self).getData() ?? [];
			};
			const all = [];
			for (const over of [{}, ...choices('process', name)]) {
				const plain = run(values, over);
				for (const [spell, blank] of Object.entries(BLANKS)) {
					const padded = run(pad(values, blank), over);
					const how = `${name} ${JSON.stringify(over)} blanks ${spell}`;
					const real = padded.slice(LEAD, LEAD + values.length);
					if (firstDifference(plain, real, 1e-9) >= 0)
						all.push(`${how}: ${describeDifference('real rows', plain, real)}`);
					const padRows = [...padded.slice(0, LEAD), ...padded.slice(LEAD + values.length)];
					if (padRows.some((v) => !isBlank(v)))
						all.push(`${how}: padding rows hold ${JSON.stringify(padRows.slice(0, 4))}`);
				}
			}
			if (all.length) throw new Error(all.join('\n'));
		});
	}
});

describe('a series shorter than its clock (blank after its last value, the x still counting)', () => {
	// 6 days hourly; the series stops 14 h before its x does, as a shorter record in a longer
	// table. (A series that STARTS later than its x moves the record's start, which phase
	// outputs are measured from; guard.multi-input-independence covers that case.)
	const X = times(144, 1);
	const Y = cosine(X, { phase: 5, amp: 3, seed: 7 });
	const TAIL = 14;
	const seriesNodes = () =>
		tableProcesses()
			.filter(([, e]) => (e.columnIdFields?.scalar ?? []).includes('xIN'))
			.filter(([, e]) => (e.columnIdFields?.array ?? []).includes('yIN'))
			.map(([name]) => name);

	/** Params where the defaults do nothing or are slow. */
	const QUICK = {
		Split: { splitTimes: [72] },
		MovingAnalysis: { windowSize: 48, stepSize: 24 },
		// Its rule names its y column (wired in run below).
		Crossing: {}
	};
	// A new free-period fit's period range follows its X column (Nyquist to the x span,
	// periodRangeAuto.svelte.js), so the padded clock gives it a different, visible range. That is
	// the documented default, not blank handling: both runs get the plain run's range.
	const PINNED_RANGE = { minPeriod: 2, maxPeriod: 129 };
	/**
	 * Relative tolerances above 1e-9, with why. The periodic double logistic sums its tiles over
	 * the range of the points it is evaluated at plus ONE period (doublelogistic.js
	 * computeJRange), so its curve at an x moves when the x grid reaches one tile further (here
	 * by 1e-5 of the value, the fit itself unchanged; the truncation is 3e-3 of the amplitude at
	 * k = 0.1/h, T = 24 h, and makes the "periodic" curve not quite periodic). Summing enough
	 * tiles per point makes it exact but slowed a degenerate fit 30-fold and moves fitted
	 * parameters, so it is left for a decision.
	 */
	const TOLERANCE = { DoubleLogistic: 1e-4 };
	// Group Comparison reads x as group labels: one group per hour of a clock is not a test.
	const NOT_A_SERIES = { GroupComparison: 'x is its groups, not a clock' };

	async function run(name, x, y) {
		const s = new AncirSession(`short-${name}`);
		const [xId, yId] = importExact(s, [
			{ name: 'x', type: 'number', values: x },
			{ name: 'y', type: 'number', values: y }
		]);
		const args = { xIN: xId, yIN: [yId], ...(QUICK[name] ?? {}) };
		if (paramNamesOf(entryOf(name)).includes('maxPeriod')) Object.assign(args, PINNED_RANGE);
		if (name === 'Crossing')
			args.groups = [[{ target: yId, isOperator: '>', source: -1, value: 10 }]];
		const res = await s.runTableProcess(name, args);
		const out = {};
		for (const o of res.outputs ?? [])
			out[o.key.replace(`_${yId}`, '_Y')] = getColumnById(o.columnId).getData() ?? [];
		return { valid: res.valid !== false, error: res.error, out };
	}

	for (const name of seriesNodes()) {
		if (EXCLUDED_TP[name] || NOT_A_SERIES[name]) continue;
		it(
			name,
			async () => {
				const real = Y.slice(0, X.length - TAIL);
				const plain = await run(name, X.slice(0, real.length), real);
				expect(plain.valid, `${name}: ${plain.error}`).toBe(true);
				// A fitted curve is drawn at every row with an x (v82.68: curves cover every valid-x
				// row), so its value after the series ends is the model's, not a blank.
				const e = entryOf(name);
				const curve = paramNamesOf(e).includes('outputX') ? e.yOutKeyPrefix : null;
				const all = [];
				for (const [spell, blank] of Object.entries(BLANKS)) {
					const padded = await run(name, X, [...real, ...Array(TAIL).fill(blank)]);
					if (!padded.valid) {
						all.push(`${name} ${spell}: refused when padded: ${padded.error}`);
						continue;
					}
					const problems = compare(plain, padded, {
						n: real.length,
						lead: 0,
						gridKeys: gridKeysOf(name),
						curveKeys: curve ? [`${curve}Y`] : [],
						tol: TOLERANCE[name] ?? 1e-9
					});
					if (problems.length) all.push(`${name} blanks ${spell}: ${problems.join(' | ')}`);
				}
				if (all.length) throw new Error(all.join('\n'));
			},
			60000
		);
	}
});
