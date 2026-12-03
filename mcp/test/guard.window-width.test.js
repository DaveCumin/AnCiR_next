// Guard: a window-size param uses exactly the number of points (or hours) it documents, for an
// odd and an even size, checked against a reference written here from the documented rule (not
// the node's own helper). Every numeric param whose name says "window", on every table process
// and column transform in the registry, is either checked here or excluded with a reason; a new
// one fails 'covers every window param' until it is one or the other.
//
// Generalises 2026-12-03 exemplar study 45: Smooth Data's moving average of 60 averaged 61
// samples (floor(w / 2) each side), as did Remove Trend's sliding standardisation. The guard
// found a third: a Savitzky-Golay window of 6 used 7 points without a word (it now warns).
//
// The documented rules checked:
//   · moving average, sliding standardisation: a centred window of exactly w samples; an even
//     window has w / 2 - 1 before the centre and w / 2 after (utils/smoothing.js movingAverage);
//   · Savitzky-Golay: a centred window, so an odd number of points; an even window uses w + 1
//     and the node warns;
//   · Moving Analysis windowSize: the window covers x in [start, start + w) (x units);
//   · Nonparametric RA / CFI / Moving Analysis (npcra) M and L windows: the most and least
//     active w consecutive epochs of the mean daily profile (Van Someren et al. 1999).
import { describe, expect, it } from 'vitest';
import { AncirSession } from '../src/engine/session.js';
import { appConsts } from '$lib/core/core.svelte.js';
import { getColumnById } from '$lib/core/Column.svelte';
import {
	ensureRegistry,
	runSeries,
	catalogueParams,
	defaultOf,
	paramNames,
	rng
} from './seriesGuardSupport.js';

await ensureRegistry();

const WINDOW_PARAM = /window/i;

/** Window params left out, with why. */
const EXCLUDED = {
	// A tolerance, not a window of points: how long a burst of activity inside a non-wear run
	// may last and still be read as a spike (minutes), so no count of samples to check.
	'tableProcess.MarkNonWear.spikeWindowMinutes':
		'a spike tolerance in minutes, not a window of samples'
};

/** The centred window's sides, from the documented rule (not smoothing.js). */
const sides = (w) =>
	w % 2 ? { before: (w - 1) / 2, after: (w - 1) / 2 } : { before: w / 2 - 1, after: w / 2 };

/** The rows an output depends on an impulse at row k through: those whose value is not 0. */
const support = (values) =>
	values
		.map((v, i) => [i, v])
		.filter(([, v]) => Math.abs(Number(v)) > 1e-12)
		.map(([i]) => i);

const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

/** An impulse of 1 at row k in n rows of 0, on x = 0..n-1. */
const impulse = (n, k) => Array.from({ length: n }, (_, i) => (i === k ? 1 : 0));

/**
 * A mean daily profile (24 hourly epochs, 8 days) with a known M and L for every window:
 * 2 at hours 0 to 3, 0 at hours 10 to 12, 1 elsewhere. The most active w hours (4 <= w <= 15)
 * hold the four 2s and w - 4 ones: M = (w + 4) / w. The least active v hours (3 <= v <= 9) hold
 * the three 0s and v - 3 ones: L = (v - 3) / v.
 */
const DAYS = 8;
const profileX = range(0, 24 * DAYS - 1);
const profileY = profileX.map((t) => {
	const h = t % 24;
	return h < 4 ? 2 : h >= 10 && h < 13 ? 0 : 1;
});
const M = (w) => (w + 4) / w;
const L = (v) => (v - 3) / v;

const close = (a, b, tol = 1e-9) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));

/** Run a series node and return its outputs as { normalisedKey: data } plus warnings. */
async function run(name, x, y, params) {
	const r = await runSeries(name, {
		x,
		ys: [{ name: 'y', values: y }],
		params: { ...catalogueParams(name), ...params }
	});
	const out = {};
	for (const [k, v] of r.outputs) out[k] = v.data;
	return { valid: r.valid, error: r.error, warnings: r.warnings, out };
}

/** Run a column transform on `values`; the transformed column. */
function runTransform(name, values, args) {
	const s = new AncirSession(`window-${name}`);
	const [{ id }] = s.importColumns([{ name: 'v', type: 'number', values }]);
	s.addColumnProcess(id, name, args);
	return getColumnById(id).getData() ?? [];
}

/** A linear least-squares fit's residuals on x = 0..n-1 (closed form). */
function linearResiduals(y) {
	const n = y.length;
	const xs = range(0, n - 1);
	const mx = xs.reduce((a, b) => a + b, 0) / n;
	const my = y.reduce((a, b) => a + b, 0) / n;
	let sxy = 0;
	let sxx = 0;
	for (let i = 0; i < n; i++) {
		sxy += (xs[i] - mx) * (y[i] - my);
		sxx += (xs[i] - mx) ** 2;
	}
	const b = sxy / sxx;
	return y.map((v, i) => v - (my + b * (xs[i] - mx)));
}

/**
 * Each case: `${kind}.${node}.${param}` → async (w) => problems ([] when it holds). Every case
 * runs for an odd and an even w.
 */
const CASES = {
	'tableProcess.SmoothedData.movingAvgWindowSize': async (w) => {
		const problems = [];
		const n = 41;
		const k = 20;
		for (const type of ['simple', 'weighted', 'exponential']) {
			const r = await run('SmoothedData', range(0, n - 1), impulse(n, k), {
				smootherType: 'moving',
				movingAvgWindowSize: w,
				movingAvgType: type
			});
			const ys = r.out['smoothedy_#0'] ?? [];
			// Row i averages rows [i - before, i + after], so the impulse at k reaches rows
			// [k - after, k + before]: exactly w of them.
			const { before, after } = sides(w);
			const want = range(k - after, k + before);
			const got = support(ys);
			if (JSON.stringify(got) !== JSON.stringify(want))
				problems.push(`${type} w ${w}: the impulse reaches rows ${got}, documented ${want}`);
			if (type === 'simple' && !want.every((i) => close(ys[i], 1 / w)))
				problems.push(`simple w ${w}: ${ys[k]} at the impulse, documented 1/${w}`);
		}
		return problems;
	},
	'tableProcess.SmoothedData.savitzkyWindowSize': async (w) => {
		const n = 41;
		const k = 20;
		const r = await run('SmoothedData', range(0, n - 1), impulse(n, k), {
			smootherType: 'savitzky',
			savitzkyWindowSize: w,
			savitzkyPolyOrder: 2
		});
		const used = w % 2 ? w : w + 1;
		const half = (used - 1) / 2;
		const want = range(k - half, k + half);
		const got = support(r.out['smoothedy_#0'] ?? []);
		const problems = [];
		if (JSON.stringify(got) !== JSON.stringify(want))
			problems.push(`w ${w}: the impulse reaches rows ${got}, documented ${want}`);
		const warned = r.warnings.some((m) => m.includes(`window of ${w} points used ${used}`));
		if (used !== w && !warned)
			problems.push(`w ${w} used ${used} points without a notice (${r.warnings})`);
		if (used === w && r.warnings.length) problems.push(`w ${w}: notice ${r.warnings}`);
		return problems;
	},
	'process.RemoveTrend.windowSize': async (w) => {
		const rand = rng(7);
		const y = range(0, 29).map((i) => 0.3 * i + 5 * rand());
		const got = runTransform('RemoveTrend', y, {
			model: 'linear',
			slidingWindow: true,
			windowSize: w
		});
		// Reference: the linear fit's residuals, then each row's z-score within its centred
		// window of w rows (cut at the ends; population SD, 1 when it is 0).
		const res = linearResiduals(y);
		const { before, after } = sides(w);
		const want = res.map((v, i) => {
			const win = res.slice(Math.max(0, i - before), Math.min(res.length - 1, i + after) + 1);
			const mean = win.reduce((a, b) => a + b, 0) / win.length;
			const sd = Math.sqrt(win.reduce((a, b) => a + (b - mean) ** 2, 0) / win.length) || 1;
			return (v - mean) / sd;
		});
		const bad = want.findIndex((v, i) => !close(Number(got[i]), v, 1e-7));
		return bad < 0 ? [] : [`w ${w}: row ${bad} is ${got[bad]}, the reference ${want[bad]}`];
	},
	'tableProcess.MovingAnalysis.windowSize': async (w) => {
		const rand = rng(11);
		const x = range(0, 59);
		const y = x.map(() => rand());
		const r = await run('MovingAnalysis', x, y, {
			analysis: 'summary',
			windowSize: w,
			stepSize: 7,
			windowStart: 'first',
			binLabel: 'start'
		});
		const starts = r.out.movex ?? [];
		const means = r.out['#0_mean'] ?? [];
		const problems = [];
		if (!starts.length) problems.push(`w ${w}: no windows (${r.error})`);
		starts.forEach((s, j) => {
			// The window holds x in [s, s + w): w hourly samples.
			const inWin = x.map((t, i) => [t, y[i]]).filter(([t]) => t >= s && t < s + w);
			const want = inWin.reduce((a, [, v]) => a + v, 0) / inWin.length;
			if (inWin.length !== w) problems.push(`w ${w}: window at ${s} is past the record end`);
			else if (!close(Number(means[j]), want))
				problems.push(`w ${w}: window at ${s} mean ${means[j]}, ${w} samples give ${want}`);
		});
		return problems;
	},
	// The M and L windows, three nodes. Each checks its documented outputs on the profile.
	...mlCases('NonparametricRA', 'mWindow', 'lWindow', (o) => ({ M: o.M10?.[0], L: o.L5?.[0] })),
	...mlCases('CircadianFunctionIndex', 'mWindow', 'lWindow', (o) => ({ RA: o.RA?.[0] })),
	...mlCases(
		'MovingAnalysis',
		'npcraMWindow',
		'npcraLWindow',
		(o) => ({ M: o['#0_M10']?.[0], L: o['#0_L5']?.[0] }),
		{
			analysis: 'npcra',
			windowSize: 24 * DAYS,
			stepSize: 24 * DAYS,
			windowStart: 'first',
			npcraDayStart: 'first',
			npcraMinValidHours: 0,
			npcraMinValidDays: 0
		}
	)
};

/** The M-window and L-window cases of one node; `read` picks M, L or RA from its outputs. */
function mlCases(name, mParam, lParam, read, extra = {}) {
	const check = async (mW, lW) => {
		const r = await run(name, profileX, profileY, {
			...extra,
			[mParam]: mW,
			[lParam]: lW
		});
		const got = read(r.out);
		const want = { M: M(mW), L: L(lW), RA: (M(mW) - L(lW)) / (M(mW) + L(lW)) };
		const problems = [];
		for (const [k, v] of Object.entries(got))
			if (!close(Number(v), want[k]))
				problems.push(`${mParam} ${mW}, ${lParam} ${lW}: ${k} ${v}, documented ${want[k]}`);
		if (!Object.keys(got).length || Object.values(got).every((v) => v == null))
			problems.push(`no ${Object.keys(got)} output (${r.error})`);
		return problems;
	};
	return {
		[`tableProcess.${name}.${mParam}`]: (w) => check(w, 5),
		[`tableProcess.${name}.${lParam}`]: (w) => check(10, w)
	};
}

/** Every numeric window param of every registered node, as `${kind}.${node}.${param}`. */
function windowParams() {
	const found = [];
	for (const [kind, map] of [
		['tableProcess', appConsts.tableProcessMap],
		['process', appConsts.processMap]
	])
		for (const [name, entry] of map)
			for (const p of paramNames(entry))
				if (WINDOW_PARAM.test(p) && typeof defaultOf(entry, p) === 'number')
					found.push(`${kind}.${name}.${p}`);
	return found.sort();
}

describe('every window-size param uses the documented number of points', () => {
	it('covers every window param (checked here or excluded with a reason)', () => {
		const found = windowParams();
		const missing = found.filter((k) => !CASES[k] && !EXCLUDED[k]);
		expect(missing, 'window params with no case and no exclusion').toEqual([]);
		const stale = [...Object.keys(CASES), ...Object.keys(EXCLUDED)].filter(
			(k) => !found.includes(k)
		);
		expect(stale, 'cases or exclusions for params that no longer exist').toEqual([]);
		expect(found.length).toBeGreaterThanOrEqual(10);
	});

	for (const key of Object.keys(CASES).sort()) {
		// The M window is at least 4 and the L window at least 3 on the profile (see above).
		const sizes = /\.(m|npcraM)Window$/.test(key) ? [10, 11] : [5, 6];
		it(
			key,
			async () => {
				const problems = [];
				for (const w of sizes) problems.push(...(await CASES[key](w)));
				expect(problems).toEqual([]);
			},
			60000
		);
	}
});
