// Guard: a node's number box never refuses a value the node itself accepts, and never changes a
// value it is given.
//
// Every number box in a table process's editor that is bound to a parameter (`p.args.X`) with a
// literal `min` or `max` is read from the component's markup (registry-driven: every registered
// table process's .svelte file).
//   · MAX: the node is run through the headless engine (its catalogue instance) with the
//     parameter just past the bound. If the engine gives a valid result, the box refuses a value
//     the node accepts: the bound fails here unless it is in REVIEWED_MAX with why it stays (a
//     probability is at most 1).
//   · MIN: a floor keeps a typed value out of a range that is meaningless or would run for
//     minutes (a 0.0005 h period step, a 1e-11 h sampling period), so it is not run past.
//     Each must be listed in FLOORS (a new one fails until it is reviewed), and must sit at or
//     below the parameter's default, so a new node never starts outside its own box.
// Neither bound changes a value the box is given: components/inputs/NumberWithUnits.svelte
// limits only what is typed (its tests check that a loaded value past either bound is kept).
//
// Generalises exemplar study 45 (2026-12-04): Smooth Data's moving-average box had max 51 and
// clamped on mount, so a saved window of 60 became 51 when the panel opened and the app's
// smoothed values differed from the engine's by up to 23 %. The first run of this guard also
// removed Smooth Data's other maxima (Whittaker lambda 10000 and order 4, Savitzky-Golay
// window 21 and order 6), the 9999 cap on permutations (Fit Function, Trend Fit), Simulate
// Data's 50 h cap on the sampling period, and widened the alpha boxes of Fit Function (0.2)
// and Group Comparison (0.5) to 1.
//
// Bounds that are not literals (`max={Math.max(1, totalRows - 5)}`, a named constant) are not
// read: they are worked out from the data or named where they are defined.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AncirSession } from '../src/engine/session.js';
import {
	ensureRegistry,
	tableProcesses,
	specOf,
	defaultOf,
	entryOf
} from './seriesGuardSupport.js';
import { importSpecInputs, engineArgs } from './guardSupport.js';

await ensureRegistry();

const TP_DIR = join(import.meta.dirname, '..', '..', 'src', 'lib', 'tableProcesses');

const ALPHA = 'a significance level is a probability, at most 1';
const RHYTHMICITY_ALPHA = `${ALPHA}; a value past the analysis' own range (FFT (0, 1), Lomb-Scargle (0, 0.5]) keeps its fallback and the node warns, naming it (RhythmicityAnalysis.svelte rhythmicityAlphaWarning)`;
const DUTY = 'a duty cycle is the fraction of the cycle that is active, below 1';
const PERCENT = 'a percentile is at most 100';
const SEED =
	'the permutation generator seed range: utils/permutationTest.js normalizeSeed wraps a larger seed into 1 to 2147483646, so it repeats one inside the box';

/** Literal maxima the engine accepts values past, kept on purpose, with why (`<node>.<param>`). */
export const REVIEWED_MAX = {
	'ColumnFunctions.percentile': PERCENT,
	'MovingAnalysis.summaryPercentile': PERCENT,
	'Correlation.alpha': ALPHA,
	'FDRCorrection.alpha': ALPHA,
	'FitFunction.alpha': ALPHA,
	'GroupComparison.alpha': ALPHA,
	'NormalityTest.alpha': ALPHA,
	'PopulationCosinor.alpha': ALPHA,
	'RhythmicityAnalysis.pgAlpha': RHYTHMICITY_ALPHA,
	'RhythmicityAnalysis.fftAlpha': RHYTHMICITY_ALPHA,
	'Random.probability': 'a probability is at most 1',
	'Prewhitening.alpha': `${ALPHA}; the Baluev false-alarm probability is only checked up to 0.5, so a value past it keeps the 0.05 fallback and the node warns, naming it (Prewhitening.svelte prewhiteningAlphaWarning)`,
	'Prewhitening.maxComponents':
		'the component ports are capped at 10 (utils/prewhitening.js PREWHITEN_MAX_COMPONENTS): a larger count runs as 10, the ports a node can show',
	'FitFunction.fixedDutyCycle': DUTY,
	'MovingAnalysis.rwFixedDutyCycle': DUTY,
	'RectangularWave.fixedDutyCycle': DUTY,
	'FitFunction.permutationSeed': SEED,
	'TrendFit.permutationSeed': SEED,
	'SmoothedData.loessBandwidth':
		'the LOESS span is the fraction of the points each local fit uses, at most all of them'
};

/**
 * Literal minima, reviewed: each keeps a typed value out of a range that is meaningless (a
 * count below 1, a negative lag) or that would take minutes to compute (a period step, epoch or
 * sampling period far finer than any record). Values below them that arrive from a saved
 * session or the engine are honoured. `<node>.<param>`.
 */
export const FLOORS = new Set([
	'AverageProfile.nBins',
	'AverageProfile.period',
	'BinnedData.binSize',
	'BinnedData.stepSize',
	'BlankColumn.N',
	'CircadianFunctionIndex.epochHours',
	'CircadianFunctionIndex.lWindow',
	'CircadianFunctionIndex.mWindow',
	'CircadianFunctionIndex.period',
	'ColumnFunctions.percentile',
	'Correlation.alpha',
	'Cosinor.Ncurves',
	'Cosinor.fixedPeriod',
	'Cosinor.nHarmonics',
	'Cosinor.nPermutations',
	'Cosinor.permutationSeed',
	'CrossCorrelation.maxLag',
	'DoubleLogistic.fixedK1',
	'DoubleLogistic.fixedK2',
	'DoubleLogistic.fixedPeriod',
	'DoubleLogistic.nPermutations',
	'DoubleLogistic.permutationSeed',
	'FDRCorrection.alpha',
	'FitFunction.Ncurves',
	'FitFunction.alpha',
	'FitFunction.fixedDutyCycle',
	'FitFunction.fixedK1',
	'FitFunction.fixedK2',
	'FitFunction.fixedKappa',
	'FitFunction.fixedPeriod',
	'FitFunction.nHarmonics',
	'FitFunction.nPermutations',
	'FitFunction.permutationSeed',
	'GroupComparison.alpha',
	'GroupComparison.nPermutations',
	'MarkNonWear.minRunMinutes',
	'MarkNonWear.spikeMinutes',
	'MarkNonWear.spikeWindowMinutes',
	'MovingAnalysis.Ncurves',
	'MovingAnalysis.corrMaxLag',
	'MovingAnalysis.corrMinLag',
	'MovingAnalysis.dlFixedK1',
	'MovingAnalysis.dlFixedK2',
	'MovingAnalysis.fftFreqStep',
	'MovingAnalysis.fixedPeriod',
	'MovingAnalysis.nHarmonics',
	'MovingAnalysis.npcraEpochHours',
	'MovingAnalysis.npcraLWindow',
	'MovingAnalysis.npcraMWindow',
	'MovingAnalysis.npcraPeriod',
	'MovingAnalysis.periodMax',
	'MovingAnalysis.periodMin',
	'MovingAnalysis.periodStep',
	'MovingAnalysis.rwFixedDutyCycle',
	'MovingAnalysis.rwFixedKappa',
	'MovingAnalysis.stepSize',
	'MovingAnalysis.summaryPercentile',
	'MovingAnalysis.trendPolyDegree',
	'MovingAnalysis.windowSize',
	'NonparametricRA.epochHours',
	'NonparametricRA.lWindow',
	'NonparametricRA.mWindow',
	'NonparametricRA.period',
	'NormalityTest.alpha',
	'PopulationCosinor.alpha',
	'PopulationCosinor.period',
	'Prewhitening.alpha',
	'Prewhitening.maxComponents',
	'Prewhitening.periodMax',
	'Prewhitening.periodMin',
	'Prewhitening.periodStep',
	'Random.probability',
	'RayleighTest.period',
	'RectangularWave.fixedDutyCycle',
	'RectangularWave.fixedKappa',
	'RectangularWave.fixedPeriod',
	'RectangularWave.nPermutations',
	'RectangularWave.permutationSeed',
	'RhythmicityAnalysis.corrMaxLag',
	'RhythmicityAnalysis.corrMinLag',
	'RhythmicityAnalysis.fftAlpha',
	'RhythmicityAnalysis.fftFreqStep',
	'RhythmicityAnalysis.periodMax',
	'RhythmicityAnalysis.periodMin',
	'RhythmicityAnalysis.periodStep',
	'RhythmicityAnalysis.pgAlpha',
	'SequenceColumn.count',
	'SequenceColumn.stepHours',
	'SimulatedData.samplingPeriod_hours',
	'SimulatedData.seed',
	'SmoothedData.loessBandwidth',
	'SmoothedData.movingAvgWindowSize',
	'SmoothedData.savitzkyPolyOrder',
	'SmoothedData.savitzkyWindowSize',
	'SmoothedData.whittakerLambda',
	'SmoothedData.whittakerOrder',
	'SurrogateTest.blockLengthHours',
	'SurrogateTest.nSurrogates',
	'SurrogateTest.periodMax',
	'SurrogateTest.periodMin',
	'TrendFit.nPermutations',
	'TrendFit.permutationSeed',
	'TrendFit.polyDegree'
]);

/**
 * The opening tags `<NumberWithUnits ...>` and `<input ...>` of a component, read brace-aware so
 * an attribute like `onInput={() => recompute()}` does not end the tag at its `>`.
 */
function openingTags(source) {
	const tags = [];
	for (const m of source.matchAll(/<(NumberWithUnits|input)\b/g)) {
		let depth = 0;
		let i = m.index + m[0].length;
		for (; i < source.length; i++) {
			const ch = source[i];
			if (ch === '{') depth++;
			else if (ch === '}') depth--;
			else if (ch === '>' && depth === 0) break;
		}
		tags.push({ tag: m[1], body: source.slice(m.index + m[0].length, i) });
	}
	return tags;
}

/** Every number box bound to `p.args.<param>` with a literal min or max, from the markup. */
export function literalBounds(source) {
	const found = [];
	for (const { tag, body } of openingTags(source)) {
		if (tag === 'input' && !/type="number"/.test(body)) continue;
		const bound = /(?:bind:)?value=\{p\.args\.(\w+)\}/.exec(body);
		if (!bound) continue;
		for (const side of ['min', 'max']) {
			const lit = new RegExp(`\\b${side}=(?:\\{\\s*(-?[\\d.eE+-]+)\\s*\\}|"(-?[\\d.eE+-]+)")`).exec(
				body
			);
			if (!lit) continue;
			const value = Number(lit[1] ?? lit[2]);
			if (Number.isFinite(value)) found.push({ param: bound[1], side, value });
		}
	}
	return found;
}

/** A value just past a maximum: the next whole number for a whole-number parameter, else half again. */
function pastMax(bound, def) {
	const whole = Number.isInteger(def) && Number.isInteger(bound);
	return whole ? bound + 1 : bound + Math.max(Math.abs(bound) * 0.5, 1e-3);
}

const cases = [];
for (const [name] of tableProcesses()) {
	let source;
	try {
		source = readFileSync(join(TP_DIR, `${name}.svelte`), 'utf8');
	} catch {
		continue;
	}
	for (const b of literalBounds(source)) cases.push({ name, key: `${name}.${b.param}`, ...b });
}
const maxima = cases.filter((c) => c.side === 'max');
const minima = cases.filter((c) => c.side === 'min');

let n = 0;
/** Whether the engine gives a valid result for the catalogue instance with `param` = `value`. */
async function engineAccepts(name, param, value) {
	const spec = specOf(name);
	const s = new AncirSession(`bounds-${name}-${n++}`);
	const args = engineArgs(spec, importSpecInputs(s, spec, 'b'));
	args[param] = value;
	try {
		const res = await s.runTableProcess(name, args);
		return res.valid === true && !res.error;
	} catch {
		return false;
	}
}

describe('number boxes do not refuse values the node accepts', () => {
	it('reads the bounds of the node editors', () => {
		expect(minima.length).toBeGreaterThanOrEqual(50);
		expect(maxima.length).toBeGreaterThanOrEqual(10);
		// The reader still finds the bound that started this, and reads past an arrow function.
		expect(
			literalBounds(
				'<NumberWithUnits min={3} onInput={() => go()} max={51} bind:value={p.args.w} />'
			)
		).toEqual([
			{ param: 'w', side: 'min', value: 3 },
			{ param: 'w', side: 'max', value: 51 }
		]);
	});

	it('every reviewed bound still exists', () => {
		const maxKeys = new Set(maxima.map((c) => c.key));
		const minKeys = new Set(minima.map((c) => c.key));
		expect(Object.keys(REVIEWED_MAX).filter((k) => !maxKeys.has(k))).toEqual([]);
		expect([...FLOORS].filter((k) => !minKeys.has(k))).toEqual([]);
	});

	it('every minimum is a reviewed floor at or below its default', () => {
		const unreviewed = minima
			.filter((c) => !FLOORS.has(c.key))
			.map((c) => `${c.key} >= ${c.value}`);
		expect(unreviewed, 'review each new floor and add it to FLOORS').toEqual([]);
		const above = minima
			.filter((c) => {
				const def = defaultOf(entryOf(c.name), c.param);
				return typeof def === 'number' && def < c.value;
			})
			.map((c) => `${c.key}: default ${defaultOf(entryOf(c.name), c.param)} < min ${c.value}`);
		expect(above).toEqual([]);
	});

	for (const c of maxima) {
		if (REVIEWED_MAX[c.key]) continue;
		it(`${c.key} max ${c.value}`, async () => {
			const v = pastMax(c.value, defaultOf(entryOf(c.name), c.param));
			expect(
				await engineAccepts(c.name, c.param, v),
				`${c.name} accepts ${c.param} = ${v}, past its box's max of ${c.value}: remove or widen the bound, or list it in REVIEWED_MAX with why`
			).toBe(false);
		}, 60000);
	}
});
