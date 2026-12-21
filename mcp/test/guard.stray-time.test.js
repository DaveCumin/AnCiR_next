// Guard: one stray time does not decide how long a node runs. For EVERY node in the registry
// with a time input (xIN, timeIN, aTimeIN or bTimeIN), a day of 1-min data in which one row's
// time is mistyped far in the future (the year 2206 for 2024) must come back from the engine
// in about the time the clean record takes. A new node with a time input fails 'covers every
// node with a time input' until it is run here or excluded with a reason.
//
// Generalises C25 (2026-12-21): the autocorrelation took its lag count from the time span over
// the median step, so one stray time asked for 48 million lags and the Correlogram plot,
// Rhythmicity Analysis and the engine did not come back (utils/correlogram.js
// ACF_MAX_LAGS_PER_SAMPLE). The same shape, a loop count of span / step with no bound, is what
// this guard looks for in every other node: a grid, a window list or a bin list sized by the
// span.
//
// A node that does not come back cannot be failed by a time limit (the loop is synchronous, so
// the test never gets to its assertion): such a choice is listed in KNOWN_UNBOUNDED with what
// was measured, and is not run. To probe one node on its own (in a process that can be killed):
//   GUARD_STRAY_NODE=MovingAnalysis npx vitest run mcp/test/guard.stray-time.test.js
// GUARD_STRAY_LOG=<file> appends a line before and after each choice, so a run that is killed
// shows where it stopped; GUARD_STRAY_ALL=1 also runs the KNOWN_UNBOUNDED choices.
import { describe, expect, it } from 'vitest';
import { appendFileSync } from 'node:fs';
import { selectOptionsOf } from '../src/engine/paramOptions.js';
import {
	ensureRegistry,
	tableProcesses,
	isSeriesNode,
	entryOf,
	catalogueParams,
	runSeries,
	cosine
} from './seriesGuardSupport.js';

await ensureRegistry();

/** One day at 1 min. */
const N = 1440;
const DT = 1 / 60;
/** 2206-01-01 for 2024-01-01, in hours: where the stray row's time is. */
const STRAY_HOURS = (Date.UTC(2206, 0, 1) - Date.UTC(2024, 0, 1)) / 3600000;
/**
 * The stray run may take this many times the clean run, and always at least FLOOR_MS (a clean
 * run of a few ms says little about a loaded machine). A loop sized by the span is millions of
 * times longer, not 20.
 */
const FACTOR = 20;
const FLOOR_MS = 20000;

const TIME_FIELD = /^(xIN|timeIN|aTimeIN|bTimeIN)$/;

/** Nodes whose time-named input is not a time, with what it is. */
const EXCLUDED = {
	ChiSquared: 'xIN is a category column',
	CrossCorrelation: 'xIN and yIN are two value series, no times',
	FDRCorrection: 'xIN is a column of p-values',
	GroupComparison: 'xIN is the group labels',
	Threshold: 'xIN is the values compared with the threshold'
};

/**
 * Nodes with a time input that are not series nodes (x + a y list): how to wire a time column
 * `t` and a value column `v` (the ids runSeries imported, in `ys` order: [t, v]).
 */
const WIRING = {
	SurrogateTest: { timeAsX: true, wire: ({ ys }) => ({ yIN: ys[0] }) },
	RayleighTest: { wire: ({ ys }) => ({ timeIN: ys[0], yIN: [ys[1]] }) },
	WideToLong: { wire: ({ ys }) => ({ timeIN: ys[0], valueColIds: [ys[1]], yIN: undefined }) },
	JoinData: {
		wire: ({ ys }) => ({
			aTimeIN: ys[0],
			aValuesIN: [ys[1]],
			bTimeIN: ys[0],
			bValuesIN: [ys[1]],
			yIN: undefined
		})
	},
	LongToWide: {
		long: true,
		wire: ({ ys }) => ({ categoryIN: ys[0], timeIN: ys[1], valueIN: ys[2], yIN: undefined })
	}
};

/**
 * Choices that do not come back on the stray record, found by this guard on 2026-12-21 and
 * reported with C25, not fixed in that change: `<Node>` for every choice of a node, or
 * `<Node>.<param>=<value>` for one. Each entry says what was measured. Remove an entry when
 * its loop is bounded; the guard then holds it.
 */
export const KNOWN_UNBOUNDED = {
	DoubleLogistic:
		'the fit: 0.8 s on the clean day, not back after 400 s with the stray row (killed)',
	'FitFunction.model=doublelogistic':
		'the same double-logistic fit through Fit Function: not back after 200 s with the stray row (killed)'
};

/** Every node with a time input, from the registry. */
const timeNodes = () =>
	tableProcesses().filter(([, e]) =>
		(e.columnIdFields?.scalar ?? []).some((f) => TIME_FIELD.test(f))
	);

/** The catalogue's params, then each choice of each select param on its own. */
function variants(name) {
	const out = [{}];
	for (const [param, options] of selectOptionsOf('tableProcess', name)) {
		// Read only with permuteTest on, which the catalogue leaves off: the same run again.
		if (/^permutation/.test(param)) continue;
		for (const v of options ?? []) out.push({ [param]: v });
	}
	return out;
}

const choiceKey = (name, over) => {
	const [param] = Object.keys(over);
	return param ? `${name}.${param}=${over[param]}` : name;
};
const knownUnbounded = (name, over) =>
	!process.env.GUARD_STRAY_ALL && (KNOWN_UNBOUNDED[name] ?? KNOWN_UNBOUNDED[choiceKey(name, over)]);

const log = (line) => {
	if (process.env.GUARD_STRAY_LOG) appendFileSync(process.env.GUARD_STRAY_LOG, line + '\n');
};

/** Run the node on times `x` and return how long it took, in ms. */
async function timeRun(name, params, x) {
	const y = cosine(
		x.map((_, i) => i * DT),
		{ seed: 3 }
	);
	const w = WIRING[name];
	const t0 = performance.now();
	if (!w) await runSeries(name, { x, ys: [{ name: 'y', values: y }], params });
	else if (w.long)
		await runSeries(name, {
			ys: [
				{ name: 'id', type: 'category', values: [...x.map(() => 'a'), ...x.map(() => 'b')] },
				{ name: 't', values: [...x, ...x] },
				{ name: 'v', values: [...y, ...y.map((v) => v + 1)] }
			],
			params,
			wire: w.wire
		});
	else
		await runSeries(name, {
			x: w.timeAsX ? x : undefined,
			ys: [...(w.timeAsX ? [] : [{ name: 't', values: x }]), { name: 'y', values: y }],
			params,
			wire: w.wire
		});
	return performance.now() - t0;
}

describe('one stray time does not decide how long a node runs', () => {
	const nodes = timeNodes();
	const only = process.env.GUARD_STRAY_NODE;

	it('covers every node with a time input (run here or excluded with a reason)', () => {
		expect(nodes.length).toBeGreaterThanOrEqual(20);
		const names = nodes.map(([n]) => n);
		log(`nodes ${names.filter((n) => !EXCLUDED[n]).join(' ')}`);
		const unrun = names.filter((n) => !EXCLUDED[n] && !isSeriesNode(entryOf(n)) && !WIRING[n]);
		expect(unrun, 'nodes with a time input and no way to run them').toEqual([]);
		expect(
			[...Object.keys(EXCLUDED), ...Object.keys(WIRING)].filter((n) => !names.includes(n))
		).toEqual([]);
		// Every KNOWN_UNBOUNDED entry names a choice that exists.
		const choices = new Set(
			names.flatMap((n) => [n, ...variants(n).map((over) => choiceKey(n, over))])
		);
		expect(Object.keys(KNOWN_UNBOUNDED).filter((k) => !choices.has(k))).toEqual([]);
	});

	for (const [name] of nodes) {
		if (EXCLUDED[name] || (only && only !== name)) continue;
		it(
			name,
			async () => {
				const clean = Array.from({ length: N }, (_, i) => i * DT);
				const stray = clean.slice();
				stray[N - 1] = STRAY_HOURS;
				const problems = [];
				for (const over of variants(name)) {
					const key = choiceKey(name, over);
					if (knownUnbounded(name, over)) continue;
					const params = { ...catalogueParams(name), ...over };
					log(`start ${key}`);
					const cleanMs = await timeRun(name, params, clean);
					log(`clean ${key} ${cleanMs.toFixed(0)} ms`);
					const strayMs = await timeRun(name, params, stray);
					log(`done ${key} clean ${cleanMs.toFixed(0)} ms stray ${strayMs.toFixed(0)} ms`);
					if (strayMs > Math.max(FLOOR_MS, FACTOR * cleanMs))
						problems.push(
							`${key}: ${strayMs.toFixed(0)} ms with one stray time, ${cleanMs.toFixed(0)} ms without`
						);
				}
				expect(problems).toEqual([]);
			},
			600000
		);
	}
});
