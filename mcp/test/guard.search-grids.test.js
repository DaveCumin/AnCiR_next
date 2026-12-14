// Guard: every node that searches over periods finds a clean sinusoid anywhere in its range: near
// the low end, in the middle and near the high end of its DEFAULT range (as a new node gets it on
// a time x), and of a WIDE range (2 to 200 h). The nodes are found from the registry: every
// table process with a period range (minPeriod/maxPeriod or periodMin/periodMax), and every plot
// whose source declares one. A new one fails 'covers every period search' until it has a case
// or is excluded with a reason.
//
// Generalises 2026-12-03 exemplar findings where a search grid could not reach part of its own
// range (a Lomb-Scargle grid too coarse at long periods, a fold grid that skipped periods).
//
// "Finds" means: the reported period is within max(2 %, one grid step) of the true one, and a
// periodogram's peak holds at least 90 % of the power at the true period (on clean data the
// nearest trial period always wins, so a grid that steps over a narrow peak shows only in the
// power it reports: its flank). A node that reports no period (Double Logistic, Rectangular Wave keep it inside the fit) must fit the
// sinusoid with R² >= 0.999, which over 8 cycles no wrong period can.
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AncirSession, fillOmittedArgs } from '../src/engine/session.js';
import { appConsts } from '$lib/core/core.svelte.js';
import { runPeriodogramCalculation } from '$lib/utils/periodogram.js';
import { periodogramPeakIndex } from '$lib/utils/periodogramPeak.js';
import { cwtFromSeries, globalWaveletSpectrum } from '$lib/utils/cwt.js';
import { ensureRegistry, runSeries, catalogueParams, paramNames } from './seriesGuardSupport.js';

await ensureRegistry();

const CYCLES = 8;
const PER_CYCLE = 24;
const WIDE = [2, 200];
/**
 * Where in a range [lo, hi] the true period sits. 0.013 puts a short period on a long record
 * (two cycles of hi), where a peak is narrowest, between the requested trial periods: a grid
 * that is not refined steps over it (exemplar study 47).
 */
const POSITIONS = [0.013, 0.1, 0.5, 0.9];
/**
 * The free fits (no grid: a scan seeds a Levenberg-Marquardt fit) skip 0.013: its record holds
 * thousands of samples and each fit takes seconds, and their scan is the Cosinor's, which runs
 * every position.
 */
const FIT_POSITIONS = [0.1, 0.5, 0.9];
const SLOW_FITS = new Set([
	'DoubleLogistic',
	'RectangularWave',
	'FitFunction:rectangular',
	'FitFunction:doublelogistic'
]);

/**
 * A clean sinusoid of period P: PER_CYCLE samples a cycle, on hours from 0, over CYCLES cycles
 * or two cycles of the longest period searched (`hi`), whichever is longer: a period is only
 * testable on a record that holds it at least twice.
 */
function sinusoid(P, hi = 0) {
	const dt = P / PER_CYCLE;
	const n = Math.ceil(Math.max(CYCLES * P, 2 * hi) / dt);
	const x = Array.from({ length: n }, (_, i) => i * dt);
	const y = x.map((t) => 10 + 3 * Math.cos((2 * Math.PI * (t - 0.3 * P)) / P));
	return { x, y, dt };
}

/** Epoch ms of hours since a fixed start (a time x). */
const T0 = Date.UTC(2026, 0, 5);
const asTime = (hours) => hours.map((h) => T0 + h * 3600000);

/**
 * The period range a NEW node gets on a time x: the engine's own defaults (fillOmittedArgs,
 * which applies the auto range that follows the x column).
 */
function defaultRange(name, lo, hi) {
	const s = new AncirSession(`range-${name}`);
	const { x, y } = sinusoid(24);
	const [xc, yc] = s.importColumns([
		{ name: 'x', type: 'time', values: asTime(x) },
		{ name: 'y', type: 'number', values: y }
	]);
	const args = fillOmittedArgs(appConsts.tableProcessMap.get(name), { xIN: xc.id, yIN: [yc.id] });
	return [Number(args[lo]), Number(args[hi])];
}

/**
 * The catalogue's params, less those that follow the data on a new node (the bin size: the
 * sampling interval of x), so each run gets what a new node would on its own data.
 */
function tpParams(name) {
	const p = catalogueParams(name);
	delete p.pgBinSize;
	return p;
}

const first = (o, k) => {
	const v = o.get(k)?.data?.[0];
	return v == null ? NaN : Number(v);
};

/**
 * Each case: [settings, read] where read(outputs) is { period } or { r2 }, the grid step (or 0
 * for a free fit). Every case runs every position of both ranges.
 */
const TP_CASES = {
	Cosinor: [{ useFixedPeriod: false }, (o) => ({ period: first(o, 'period') })],
	DoubleLogistic: [{ fixPeriod: false }, (o) => ({ r2: first(o, 'r2') })],
	RectangularWave: [{ fixOmega: false }, (o) => ({ r2: first(o, 'r2') })],
	FitFunction: [
		{ model: 'cosinor', useFixedPeriod: false },
		(o) => ({ period: first(o, 'period') })
	],
	'FitFunction:rectangular': [
		{ model: 'rectangular', fixOmega: false },
		(o) => ({ period: first(o, 'period') })
	],
	'FitFunction:doublelogistic': [
		{ model: 'doublelogistic', periodic: true, fixPeriod: false },
		(o) => ({ period: first(o, 'period'), r2: first(o, 'r2') })
	],
	// The first component: a Lomb-Scargle scan refined by a least-squares fit.
	Prewhitening: [{ maxComponents: 1 }, (o) => ({ period: first(o, 'period_c1') })],
	...Object.fromEntries(
		['Lomb-Scargle', 'Chi-squared', 'Enright'].flatMap((m) => [
			[
				`RhythmicityAnalysis:${m}`,
				[
					{ analysis: 'periodogram', pgMethod: m },
					(o) => ({ period: first(o, 'stat_peak_period'), power: first(o, 'stat_peak_power') })
				]
			],
			[
				`MovingAnalysis:${m}`,
				[
					{ analysis: 'periodogram', pgMethod: m, windowStart: 'first' },
					(o) => ({ period: first(o, '#0_peak_period'), power: first(o, '#0_peak_power') })
				]
			]
		])
	)
};

/** Period-range nodes left out, with why. */
const EXCLUDED_TP = {
	// Tests whether a rhythm is there (a p-value against surrogates); it reports no period.
	SurrogateTest: 'reports a p-value, not a period'
};

/** Plots that search periods, each computed as the plot does with its own defaults. */
const PLOT_CASES = {
	// Periodogram.svelte: periodlimsIN [1, 30], periodSteps 0.25, the bin size follows the data.
	Periodogram: {
		range: [1, 30],
		step: 0.25,
		methods: ['Lomb-Scargle', 'Chi-squared', 'Enright'],
		find({ x, y, dt }, [lo, hi], method) {
			const res = runPeriodogramCalculation({
				method,
				xData: x,
				yData: y,
				periodMin: lo,
				periodMax: hi,
				periodSteps: this.step,
				binSize: dt,
				chiSquaredAlpha: 0.05
			});
			const i = periodogramPeakIndex(res);
			return i >= 0 ? { period: res.x[i], power: res.y[i] } : { period: NaN, power: NaN };
		}
	},
	// CWT.svelte: periodMin 1, periodMax 48, dj 0.125 (the grid step is a factor 2^0.125).
	CWT: {
		range: [1, 48],
		step: 2 ** 0.125 - 1,
		methods: ['morlet'],
		find({ x, y }, [lo, hi]) {
			const tr = cwtFromSeries(x, y, {
				wavelet: 'morlet',
				param: 6,
				dj: 0.125,
				rectify: true,
				periodRange: [lo, hi]
			});
			const g = globalWaveletSpectrum(tr.power ?? []);
			let best = -1;
			g.forEach((v, i) => {
				if (Number.isFinite(v) && (best < 0 || v > g[best])) best = i;
			});
			return { period: best >= 0 ? tr.periods[best] : NaN };
		}
	}
};

const PLOT_RANGE_SOURCE = /periodlimsIN|periodMin\s*=\s*\$state/;

const positionsIn = ([lo, hi], positions = POSITIONS) =>
	positions.map((f) => +(lo + f * (hi - lo)).toFixed(2));

/** The power `method` gives a series at exactly its period P (one trial period, one fold). */
function powerAt({ x, y, dt }, P, method) {
	const res = runPeriodogramCalculation({
		method,
		xData: x,
		yData: y,
		periodMin: P,
		periodMax: P,
		periodSteps: 1,
		binSize: dt,
		chiSquaredAlpha: 0.05
	});
	return res.y?.[0];
}

/** Problems finding P: the `period` against the tolerance, `power` against `truePower`, `r2`. */
function judge(P, { period, r2, power }, step, how, truePower) {
	const tol = Math.max(0.02 * P, step);
	const problems = [];
	if (power !== undefined && !(power >= 0.9 * truePower))
		problems.push(`${how}: peak power ${power} at ${period}, ${truePower} at the true period`);
	if (period !== undefined && !(Math.abs(period - P) <= tol))
		problems.push(`${how}: found ${period}, true ${P} (tolerance ${+tol.toFixed(3)})`);
	if (r2 !== undefined && !(r2 >= 0.999)) problems.push(`${how}: R² ${r2} on a clean sinusoid`);
	return problems;
}

const isRangeNode = (entry) => {
	const ps = new Set(paramNames(entry));
	return (
		(ps.has('minPeriod') && ps.has('maxPeriod')) || (ps.has('periodMin') && ps.has('periodMax'))
	);
};

describe('every period search finds a clean sinusoid anywhere in its range', () => {
	it('covers every period search (checked here or excluded with a reason)', () => {
		const nodes = [...appConsts.tableProcessMap]
			.filter(([, e]) => isRangeNode(e))
			.map(([n]) => n)
			.sort();
		const covered = new Set(Object.keys(TP_CASES).map((k) => k.split(':')[0]));
		expect(nodes.filter((n) => !covered.has(n) && !EXCLUDED_TP[n])).toEqual([]);
		expect([...covered, ...Object.keys(EXCLUDED_TP)].filter((n) => !nodes.includes(n))).toEqual([]);
		const plotsDir = join(import.meta.dirname, '..', '..', 'src', 'lib', 'plots');
		const plots = readdirSync(plotsDir, { withFileTypes: true })
			.filter((d) => d.isDirectory())
			.map((d) => d.name)
			.filter((d) => {
				try {
					return PLOT_RANGE_SOURCE.test(readFileSync(join(plotsDir, d, `${d}.svelte`), 'utf8'));
				} catch {
					return false;
				}
			})
			.sort();
		expect(plots).toEqual(Object.keys(PLOT_CASES).sort());
	});

	for (const [key, [settings, read]] of Object.entries(TP_CASES)) {
		const name = key.split(':')[0];
		it(
			key,
			async () => {
				const ps = new Set(paramNames(appConsts.tableProcessMap.get(name)));
				const [lo, hi] = ps.has('minPeriod')
					? ['minPeriod', 'maxPeriod']
					: ['periodMin', 'periodMax'];
				const step = ps.has('periodStep') ? Number(catalogueParams(name).periodStep ?? 0.1) : 0;
				const problems = [];
				for (const [label, range] of [
					['default', defaultRange(name, lo, hi)],
					['wide', WIDE]
				]) {
					for (const P of positionsIn(range, SLOW_FITS.has(key) ? FIT_POSITIONS : POSITIONS)) {
						const series = sinusoid(P, range[1]);
						const { x, y } = series;
						const r = await runSeries(name, {
							x: asTime(x),
							xType: 'time',
							ys: [{ name: 'y', values: y }],
							params: {
								...tpParams(name),
								...settings,
								[lo]: range[0],
								[hi]: range[1],
								// A moving window holds the whole record: the search, not the windows, is under test.
								...(name === 'MovingAnalysis'
									? { windowSize: x.at(-1) + P / PER_CYCLE, stepSize: x.at(-1) + 1 }
									: {})
							}
						});
						const how = `${label} [${range}] P ${P}`;
						if (!r.valid) problems.push(`${how}: no result (${r.error})`);
						else
							problems.push(
								...judge(
									P,
									read(r.outputs),
									step,
									how,
									settings.pgMethod && powerAt(series, P, settings.pgMethod)
								)
							);
					}
				}
				expect(problems).toEqual([]);
			},
			120000
		);
	}

	for (const [plot, c] of Object.entries(PLOT_CASES)) {
		for (const method of c.methods) {
			it(`plot ${plot} ${method}`, () => {
				const problems = [];
				for (const [label, range] of [
					['default', c.range],
					['wide', WIDE]
				])
					for (const P of positionsIn(range)) {
						const series = sinusoid(P, range[1]);
						problems.push(
							...judge(
								P,
								c.find(series, range, method),
								c.step * (plot === 'CWT' ? P : 1),
								`${label} [${range}] P ${P}`,
								plot === 'Periodogram' ? powerAt(series, P, method) : undefined
							)
						);
					}
				expect(problems).toEqual([]);
			});
		}
	}
});
