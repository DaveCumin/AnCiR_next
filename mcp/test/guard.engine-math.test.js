// Guard: a node's results do not depend on the last bit of Math.exp, Math.log, Math.sin and
// friends. For EVERY series table process (from the registry), with its defaults and then each
// option of each of its selects in turn, the node is run on activity-like records twice: once
// with the engine's own Math, once with those functions moved by one unit in the last place for
// some arguments (as another JavaScript engine computes them), and every output must agree to
// 1e-6 relative.
//
// Why: the ECMAScript spec leaves those functions "implementation-approximated", and engines
// differ in the last bit (Node 24 and Chrome 147 disagree on Math.exp for about 1 argument in
// 1,200 and on Math.log for about 1 in 280). The headless engine runs in Node and the app in the
// browser, so a node whose answer moves with that bit gives a saved session one answer and the
// app another. Generalises study 53 (Evans 2015, 2026-12-04): the moving double-logistic fit
// (an LM optimiser with a relative-improvement stopping rule) differed between the engine's
// saved session and the app's recompute in 64 columns, onsets by up to 0.2 h. Fixed by
// computing such fits with utils/portableMath.js (fdlibm exp and log, the same bits everywhere).
import { afterEach, describe, expect, it } from 'vitest';
import { selectOptionsOf } from '../src/engine/paramOptions.js';
import {
	ensureRegistry,
	tableProcesses,
	isSeriesNode,
	runSeries,
	times,
	rng,
	closeValue,
	describeDifference
} from './seriesGuardSupport.js';

// The registry is loaded before the tests are defined: they are one per registered node.
await ensureRegistry();

const TOL = 1e-6;

/**
 * Nodes left out, with why. Every other series node is checked, and a new one fails 'covers
 * every series node' until it is checked or listed here.
 */
const EXCLUDED = {};

/** Params where the defaults are slow; what is checked is unchanged. */
const QUICK = {
	// One fit per day over the 5-day record.
	MovingAnalysis: { windowSize: 24, stepSize: 24 },
	Split: { splitTimes: [60] }
};

/** Select params that are not a computation choice (display, labelling, bookkeeping). */
const NOT_A_METHOD = new Set(['collectedType', 'outputXMode', 'binLabel', 'phaseReference']);

// ─── The "other engine" ───────────────────────────────────────────────────────

const PERTURBED = [
	'exp',
	'log',
	'sin',
	'cos',
	'tan',
	'atan',
	'atan2',
	'expm1',
	'log1p',
	'log10',
	'log2',
	'pow',
	'cbrt',
	'tanh',
	'sinh',
	'cosh',
	'asin',
	'acos',
	'hypot'
];
const native = Object.fromEntries(PERTURBED.map((f) => [f, Math[f]]));
const f64 = new Float64Array(1);
const u32 = new Uint32Array(f64.buffer);

/** One ulp away from v, for about one argument in four (chosen by the argument's own bits). */
function nudge(v, arg) {
	if (!Number.isFinite(v) || v === 0 || Number.isInteger(v)) return v; // exact results stay
	f64[0] = arg;
	if (((u32[0] ^ u32[1]) & 3) !== 0) return v;
	f64[0] = v;
	u32[0] = (u32[0] + 1) >>> 0;
	if (u32[0] === 0) u32[1] = (u32[1] + 1) >>> 0;
	return f64[0];
}

function useOtherEngine() {
	for (const f of PERTURBED) {
		const g = native[f];
		Math[f] = (a, b) => nudge(g(a, b), a);
	}
}
function useOwnEngine() {
	for (const f of PERTURBED) Math[f] = native[f];
}
afterEach(useOwnEngine);

// ─── Records ──────────────────────────────────────────────────────────────────

// 5 days of 10-minute wheel-running-like counts: rest at zero with rare twitches, bursts of
// activity in the active phase. Steep edges and a heavy-tailed active phase are what make a
// nonlinear fit's optimum flat (study 53's wheel data).
const N = 5 * 144;
const X = times(N, 1 / 6);
function wheel(seed, onset, duration, weak = false) {
	const r = rng(seed);
	return X.map((t) => {
		const ph = (((t - onset) % 24) + 24) % 24;
		const active = ph < duration;
		if (!active) return r() < (weak ? 0.25 : 0.04) ? Math.floor(r() * 60) : 0;
		const burst = r() < (weak ? 0.35 : 0.75);
		return burst ? Math.floor(-Math.log(1 - r()) * (weak ? 120 : 400)) : 0;
	});
}
// One real day of short bursts on a zero floor (mouse m360, protocol day 101 of the study 53
// exemplar, 10-min wheel counts), repeated: its double-logistic optimum is flat enough that one
// bit moved the fitted mesor from -90.6 to -78.7 and the offset by 1.6 h. Each repeat is scaled
// a little: an exactly periodic record leaves FFT bins whose content is pure rounding, and the
// phase of such a bin (atan2 of two rounding residues) is noise in any engine.
// prettier-ignore
const M360_DAY = [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,180,367,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,186,528,498,401,319,179,201,511,362,408,352,482,207,0,257,423,236,0,0,0,0,0,0,0,0,0,0,412,303,360,199,0,0,0,0,0,0,0,92,73,555,151,485,99,457,299,208,329,40,50,0,0,0,7,0,0,237,103,73,6,0,0,0,0,0,0,28,417,396,54,104,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0];
const YS = [
	{ name: 'bursts', values: X.map((_, i) => M360_DAY[i % 144] * (1 + 0.03 * Math.floor(i / 144))) },
	{ name: 'clean', values: wheel(11, 18, 10) },
	{ name: 'weak', values: wheel(23, 19.5, 6, true) },
	{ name: 'short', values: wheel(37, 20, 3) }
];

// ─── The runs ─────────────────────────────────────────────────────────────────

const seriesNodes = () =>
	tableProcesses().filter(([name, e]) => isSeriesNode(e) && !EXCLUDED[name]);

/** The defaults, then each option of each computation select (one change at a time). */
function variants(name) {
	const out = [{ label: 'defaults', params: { ...(QUICK[name] ?? {}) } }];
	for (const [param, options] of selectOptionsOf('tableProcess', name)) {
		if (NOT_A_METHOD.has(param) || !Array.isArray(options)) continue;
		for (const v of options) {
			out.push({ label: `${param}=${v}`, params: { ...(QUICK[name] ?? {}), [param]: v } });
		}
	}
	return out;
}

/** Every output's values, or the error that stopped the run. */
async function outputsOf(name, params) {
	try {
		const run = await runSeries(name, { x: X, ys: YS, params });
		return { valid: run.valid, outputs: run.outputs };
	} catch (e) {
		return { error: String(e?.message ?? e) };
	}
}

describe('results do not depend on the last bit of Math.exp, Math.log, Math.sin...', () => {
	it('covers every series node', () => {
		expect(seriesNodes().length).toBeGreaterThanOrEqual(15);
		const stale = Object.keys(EXCLUDED).filter(
			(n) => !tableProcesses().some(([name]) => name === n)
		);
		expect(stale).toEqual([]);
	});

	it('the other engine really differs from this one', () => {
		let differ = 0;
		const r = rng(5);
		const before = Array.from({ length: 1000 }, () => Math.exp((r() - 0.5) * 40));
		useOtherEngine();
		const r2 = rng(5);
		for (let i = 0; i < 1000; i++) if (Math.exp((r2() - 0.5) * 40) !== before[i]) differ++;
		useOwnEngine();
		expect(differ).toBeGreaterThan(100);
	});

	for (const [name] of seriesNodes()) {
		it(`node ${name}`, async () => {
			const problems = [];
			for (const { label, params } of variants(name)) {
				useOwnEngine();
				const own = await outputsOf(name, params);
				useOtherEngine();
				const other = await outputsOf(name, params);
				useOwnEngine();
				if (own.error || other.error) {
					if (own.error !== other.error) problems.push(`${label}: ${own.error} vs ${other.error}`);
					continue;
				}
				for (const [key, o] of own.outputs) {
					const b = other.outputs.get(key);
					if (!b) {
						problems.push(`${label}: ${key} missing from the other engine's run`);
						continue;
					}
					const a = o.data;
					const c = b.data;
					const same = a.length === c.length && a.every((v, i) => closeValue(v, c[i], TOL));
					if (!same) problems.push(`${label}: ${describeDifference(key, a, c, TOL)}`);
				}
			}
			expect(problems).toEqual([]);
		}, 600000);
	}
});
