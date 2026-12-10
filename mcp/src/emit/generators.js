// AnCiR's data GENERATORS, for the normalizer to bake outputs at emit time.
//
// Why bake at all: an analysis only recomputes on load when its INPUTS already hold data.
// A generator→analysis chain where the generator's output is left empty leaves the analysis
// stale (the GUI regenerates the generator, but the downstream analysis has already run
// against empty inputs and doesn't re-fire). See ADR 2026-07-15-static-session-emission.
//
// SimulatedData runs the app's own generator: it lives in the import-free
// src/lib/utils/simulateSignal.js, which the node itself calls, so there is nothing to port.
// SequenceColumn and Random still live inside .svelte modules that write straight into
// `core`, so those two are ported EXACTLY (same PRNG, same loop, same rounding) and held by
// a parity test (generators.parity.test.js) against the real functions. Do not "improve" the
// maths of the ports; if the upstream algorithm changes, the parity test fails and this file
// must follow it.

import minstd from '@stdlib/random-base-minstd-shuffle';
import uniform from '@stdlib/random-base-uniform';
import normal from '@stdlib/random-base-normal';
import exponential from '@stdlib/random-base-exponential';
import { simulateSignal } from '../../../src/lib/utils/simulateSignal.js';

const MINSTD_MAX = 2147483646;

// NB Random normalises its seed differently from SimulatedData (simulateSignal.js): NaN → 1,
// and 0 is not special-cased. Do not "unify" them; the numbers would silently change.

/** Random.svelte's normalizeSeed. */
function normalizeSeedRandom(seed) {
	const n = Math.trunc(Number(seed));
	if (!Number.isFinite(n)) return 1;
	return ((((n - 1) % MINSTD_MAX) + MINSTD_MAX) % MINSTD_MAX) + 1;
}

/**
 * SimulatedData: the app's generator. Each section is a square or sine wave between 1 and
 * `rhythmAmplitude`, with its `noise` components applied in list order; null marks a missing
 * value (the `gaps` class).
 *
 * @param {{startTime:*, seed:*, samplingPeriod_hours:*, sections:Array}} args
 * @returns {{time:string[], values:(number|null)[]}}
 */
export function simulatedData(args) {
	return simulateSignal(args);
}

/**
 * Port of Random's `makeDistributionGenerator(args)`. One minstd stream feeds whichever
 * distribution is selected; a zero/non-finite scale collapses to a constant (upstream guards
 * against a degenerate sigma/mean). Keep the branch order and the guards exactly as upstream.
 */
function randomGenerator(args) {
	const prng = minstd.factory({ seed: normalizeSeedRandom(args.seed) });
	const distribution = args.distribution ?? 'uniform';

	if (distribution === 'gaussian') {
		const sigma = Math.abs(Number(args.multiply));
		if (!Number.isFinite(sigma) || sigma === 0) {
			const fixed = Number(args.offset);
			return () => fixed;
		}
		return normal.factory(Number(args.offset), sigma, { prng: prng.normalized });
	}

	if (distribution === 'exponential') {
		const mean = Math.abs(Number(args.multiply));
		if (!Number.isFinite(mean) || mean === 0) {
			const fixed = Number(args.offset);
			return () => fixed;
		}
		const randExp = exponential.factory(1 / mean, { prng: prng.normalized });
		const base = Number(args.offset);
		return () => base + randExp();
	}

	if (distribution === 'bernoulli') {
		// A 0/1 outcome — one uniform draw < p is a success. Must match Random.svelte exactly
		// (same draw, same clamp) so generators.parity keeps this port bit-identical to the app.
		const rawP = Number(args.probability);
		const p = Number.isFinite(rawP) ? Math.min(1, Math.max(0, rawP)) : 0.5;
		const draw = uniform.factory(0, 1, { prng: prng.normalized });
		return () => (draw() < p ? 1 : 0);
	}

	const randUnit = uniform.factory(0, 1, { prng: prng.normalized });
	const base = Number(args.offset);
	const scale = Number(args.multiply);
	return () => base + randUnit() * scale;
}

/**
 * How to DRIVE a generator, in the model's own terms — as opposed to OUTPUT_NOTES, which says
 * what a node produces. Baked into the catalogue by gen-schema.js and rendered by draftPrompt.
 *
 * Params alone are not a usable description. The catalogue printed Random as
 * `args={"offset":0,"multiply":10,"N":10,"seed":0,"distribution":"uniform"}` and stopped there,
 * which tells a model nothing: not that "gaussian" is a legal `distribution` (the only value it
 * ever saw was the default, "uniform"), nor that `offset`/`multiply` change MEANING per
 * distribution — mean/SD for gaussian, base/scale for uniform.
 *
 * That gap made a whole class of request unreachable. Asked for "50 phases around 0 h and 50
 * around 5 h on a Rayleigh plot" — which is Random twice, and nothing else — the model had no
 * tool it could see, so it hand-typed 100 values into `columns` and ran them together into one
 * unusable string. It didn't reach for the wrong node; it couldn't see the right one.
 *
 * Kept next to randomGenerator/sequenceColumn because these notes state what THAT code does.
 * A note that drifts from the rule is worse than no note (same reasoning as OUTPUT_NOTES).
 */
export const USAGE_NOTES = {
	Random:
		'N random values. `distribution` is "uniform" (each value = offset + multiply×[0,1)), "gaussian" (offset = the MEAN, multiply = the SD), "exponential" (offset + an exponential with mean=multiply), or "bernoulli" (a 0/1 outcome; `probability` is P(1), default 0.5 — offset/multiply are ignored). Use "bernoulli" for a binary outcome, e.g. the yIN of a LogisticRegression. So 50 values scattered around 5 with a little jitter = {N:50, distribution:"gaussian", offset:5, multiply:0.5}; a coin-flip column = {N:50, distribution:"bernoulli", probability:0.5}. A gaussian with multiply:0 gives a CONSTANT column of `offset` — that is how to make a column of 1s. Values are rounded to 2 dp. Give each Random node a DIFFERENT `seed`, or they return identical columns',
	SequenceColumn:
		'a plain arithmetic sequence: `count` values from `start`, adding `step` each time (seqType:"number"), or a run of timestamps from `startTime` every `stepHours` (seqType:"time"). `step` (or `stepHours`) of 0 yields NOTHING — for a constant column use Random with distribution:"gaussian" and multiply:0',
	SimulatedData:
		'one rhythmic time series, sampled every `samplingPeriod_hours`. `sections` run BACK-TO-BACK IN TIME, each for its own `duration_hours` — so 2 sections give one recording whose period changes part-way through, NOT two separate datasets. For N independent datasets use N SimulatedData nodes, each with its own `seed`. Per section: `waveform` is "square" (default) or "sine"; both run between 1 (trough) and `rhythmAmplitude` (peak), so a sine has MESOR (A+1)/2 and amplitude (A-1)/2. `alphaFraction` (0.01 to 0.99, default 0.5; square only) is the ACTIVE share of every cycle: 1/3 at 24 h is a short day (8 h active), 2/3 a long day. `noise` is a LIST of components applied in order, [] for a clean signal: {type:"gaussian", sd, mode:"add"|"multiply"} white; {type:"uniform", amplitude, mode} white, uniform on 0 to amplitude; {type:"ar1", sd, tau_hours} red, autocorrelated; {type:"pink", sd} 1/f; {type:"randomwalk", sd} drift, SD gained per hour; {type:"trend", slopePerDay}; {type:"poisson"} replaces each value with a Poisson count of that mean; {type:"spikes", ratePerDay, amplitude} outliers; {type:"gaps", ratePerDay, duration_hours} runs of missing values. Left out, `noise` is one multiplied uniform component (the old default)'
};

/**
 * Port of Random's `random(args)` — N draws from uniform/gaussian/exponential, each rounded
 * to 2 dp exactly as upstream does (`Number(x.toFixed(2))`).
 * @returns {{result: number[]}}
 */
export function randomColumn(args) {
	const n = Math.max(0, Math.trunc(Number(args.N) || 0));
	const gen = randomGenerator(args);
	const result = [];
	for (let i = 0; i < n; i++) result.push(Number(gen().toFixed(2)));
	return { result };
}

/**
 * Port of SequenceColumn's `sequencecolumn(args)`. Two branches: `seqType === 'number'`
 * yields an arithmetic sequence (rounded to 10 dp — matching upstream exactly, so floats
 * like 0.1+0.2 agree), anything else yields an ISO time sequence from startTime/stepHours.
 * A zero step yields an empty (invalid) result upstream; mirror that.
 *
 * @returns {{result: Array<number|string>}}
 */
export function sequenceColumn(args) {
	let result = [];
	if (args.seqType === 'number') {
		const start = Number(args.start);
		const step = Number(args.step);
		if (step === 0) return { result: [] };
		const count = Math.max(1, Math.floor(Number(args.count)));
		for (let i = 0; i < count; i++) result.push(Number((start + i * step).toFixed(10)));
		if (result.length > 100000) result = result.slice(0, 100000);
	} else {
		const startMs = Number(args.startTime);
		const stepMs = Number(args.stepHours) * 3600000;
		if (stepMs === 0) return { result: [] };
		const count = Math.max(1, Math.floor(Number(args.count)));
		for (let i = 0; i < count; i++) result.push(new Date(startMs + i * stepMs).toISOString());
		if (result.length > 100000) result = result.slice(0, 100000);
	}
	return { result };
}
