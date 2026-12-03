// Guard: times rounded to 3, 4 or 5 decimals give the same results as the exact times. For
// EVERY node in the registry with a time input (xIN, timeIN, aTimeIN or bTimeIN), a record sampled every
// minute and every 10 minutes, its x in hours (as a spreadsheet stores them: 1 min is
// 0.016666... h, saved as 0.017, 0.0167 or 0.01667), must give every output within TOL of the
// run on the exact times. A new node with a time input fails 'covers every node with a time
// input' until it is run here or excluded with a reason.
//
// Generalises 2026-12-03 exemplar study 52: rounded times put a sample on the wrong side of an
// epoch edge (11.999 h floors into hour 11), so NPCRA's hourly epochs held 59 or 61 samples
// (src/lib/utils/npcra.roundedTimes.guard.test.js pins that one function).
//
// TOL: rounding to 3 decimals moves a time by up to 1.8 s, 3 % of a 1-min step. A result that
// reads the times continuously (a fit, a periodogram) moves by about that share of its own
// scale times the noise, far below TOL; one that assigns samples to bins, epochs or windows
// either assigns them as the exact times do or moves by a whole sample, far above TOL.
import { describe, expect, it } from 'vitest';
import { selectOptionsOf } from '../src/engine/paramOptions.js';
import {
	ensureRegistry,
	tableProcesses,
	isSeriesNode,
	entryOf,
	catalogueParams,
	runSeries,
	compareRuns,
	cosine
} from './seriesGuardSupport.js';

await ensureRegistry();

const TOL = 2e-3;
const DAYS = 3;
/**
 * Nodes whose fits take seconds on 3 days at 1 min, run on 1 day (still 1440 samples, every
 * one of them rounded).
 */
const SHORT_RECORD = new Set(['DoubleLogistic', 'RectangularWave', 'FitFunction', 'SmoothedData']);

/**
 * The values: a noisy cosine, or for a double-logistic model a smooth square wave (5 at rest,
 * 15 active): a cosine gives a double logistic no rest and no active level to find, so its
 * mesor and amplitude trade against its slopes and move with any change of the data.
 */
const valuesOf = (t, over) =>
	over.model === 'doublelogistic'
		? t.map((h) => 5 + 10 / (1 + Math.exp(-4 * Math.sin((2 * Math.PI * (h - 3)) / 24))))
		: cosine(t, { seed: 3 });
/** Sampling intervals, in hours. */
const INTERVALS = { '1 min': 1 / 60, '10 min': 1 / 6 };
const DECIMALS = [3, 4, 5];

const TIME_FIELD = /^(xIN|timeIN|aTimeIN|bTimeIN)$/;

/** Nodes whose time-named input is not a time, with what it is. */
const EXCLUDED = {
	ChiSquared: 'xIN is a category column',
	CrossCorrelation: 'xIN and yIN are two value series, no times',
	FDRCorrection: 'xIN is a column of p-values',
	GroupComparison: 'xIN is the group labels: a rounded time is another group, by design',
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
		// Two subjects, one row each per time: a category, the times and the values.
		long: true,
		wire: ({ ys }) => ({ categoryIN: ys[0], timeIN: ys[1], valueIN: ys[2], yIN: undefined })
	}
};

/** Every node with a time input, from the registry. */
const timeNodes = () =>
	tableProcesses().filter(([, e]) =>
		(e.columnIdFields?.scalar ?? []).some((f) => TIME_FIELD.test(f))
	);

/** Outputs that do not depend on the times by design (seeded resampling), per node. */
const SKIP_KEYS = /perm_|permstats|seed/;

const round = (v, d) => Number(v.toFixed(d));

/**
 * `n` times `dt` apart from 0, each the last plus `dt`, as a logger that adds its step stores
 * elapsed time: the floating-point sum drifts below a whole hour now and then (11.999999999 h
 * for hour 12, 56 times in 3 days at 1 min), the exact-time edge case a bin rule must snap.
 */
function elapsed(n, dt) {
	const t = new Array(n);
	let acc = 0;
	for (let i = 0; i < n; i++) {
		t[i] = acc;
		acc += dt;
	}
	return t;
}

/** Choices left out, with why (each takes seconds on a 3-day record at 1 min). */
const SLOW_CHOICES = {
	'MovingAnalysis.analysis=rectfit': 'a free rectangular-wave fit per window',
	'MovingAnalysis.analysis=doublelogistic': 'a free double-logistic fit per window'
};

/** The catalogue's params, then each choice of each select param on its own. */
function variants(name) {
	const out = [{}];
	for (const [param, options] of selectOptionsOf('tableProcess', name)) {
		// Read only with permuteTest on, which the catalogue leaves off: the same run again.
		if (/^permutation/.test(param)) continue;
		for (const v of options ?? [])
			if (!SLOW_CHOICES[`${name}.${param}=${v}`]) out.push({ [param]: v });
	}
	return out;
}

describe('times rounded to 3, 4 or 5 decimals give the results of the exact times', () => {
	const nodes = timeNodes();

	it('covers every node with a time input (run here or excluded with a reason)', () => {
		expect(nodes.length).toBeGreaterThanOrEqual(20);
		const names = nodes.map(([n]) => n);
		const unrun = names.filter((n) => !EXCLUDED[n] && !isSeriesNode(entryOf(n)) && !WIRING[n]);
		expect(unrun, 'nodes with a time input and no way to run them').toEqual([]);
		expect(
			[...Object.keys(EXCLUDED), ...Object.keys(WIRING)].filter((n) => !names.includes(n))
		).toEqual([]);
	});

	for (const [name] of nodes) {
		if (EXCLUDED[name]) continue;
		it(
			name,
			async () => {
				const problems = [];
				for (const over of variants(name))
					for (const [label, dt] of Object.entries(INTERVALS)) {
						const params = { ...catalogueParams(name), ...over };
						const days = SHORT_RECORD.has(name) ? 1 : DAYS;
						const exact = elapsed(Math.round((days * 24) / dt), dt);
						const y = valuesOf(exact, params);
						const w = WIRING[name];
						const run = (x) =>
							!w
								? runSeries(name, { x, ys: [{ name: 'y', values: y }], params })
								: w.long
									? runSeries(name, {
											ys: [
												{
													name: 'id',
													type: 'category',
													values: [...x.map(() => 'a'), ...x.map(() => 'b')]
												},
												{ name: 't', values: [...x, ...x] },
												{ name: 'v', values: [...y, ...y.map((v) => v + 1)] }
											],
											params,
											wire: w.wire
										})
									: runSeries(name, {
											x: w.timeAsX ? x : undefined,
											ys: [
												...(w.timeAsX ? [] : [{ name: 't', values: x }]),
												{ name: 'y', values: y }
											],
											params,
											wire: w.wire
										});
						const base = await run(exact);
						for (const d of DECIMALS) {
							const rounded = await run(exact.map((v) => round(v, d)));
							problems.push(
								...compareRuns(base, rounded, {
									tol: TOL,
									skip: (k) => SKIP_KEYS.test(k),
									label: `${JSON.stringify(over)} ${label}, ${d} decimals`
								})
							);
						}
					}
				expect(problems).toEqual([]);
			},
			120000
		);
	}
});
