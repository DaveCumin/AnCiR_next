// Guard: a bin, epoch, step or window finer than the data's sampling interval either gives the
// results the data supports or says why not. For every numeric param of every table process in
// the registry whose name says it is a bin, epoch, step or window (in x units), the node runs on
// a record sampled every DT with the param at DT and at DT / 4. The finer run must either give
// the same results where both runs have them (the same values at the x both hold; the finer grid
// may add blank rows between) or carry a notice; a run that silently gives other numbers fails.
// A new such param fails 'covers every resolution param' until it has a case or is excluded with
// a reason.
//
// Generalises 2026-12-03 exemplar study 49: Nonparametric RA at 1-min epochs on 5-min data
// counted the empty epochs as data (IS 0.31 for a clean rhythm) without a word; it now warns
// (src/lib/utils/npcra.epochFiner.guard.test.js pins that one function).
import { describe, expect, it } from 'vitest';
import { appConsts } from '$lib/core/core.svelte.js';
import {
	ensureRegistry,
	catalogueParams,
	defaultOf,
	paramNames,
	runSeries,
	cosine,
	times,
	closeValue
} from './seriesGuardSupport.js';

await ensureRegistry();

/** The sampling interval of every record here, hours. */
const DT = 0.5;
const DAYS = 4;
const RESOLUTION = /bin|epoch|step|window/i;
const TOL = 1e-9;

/**
 * Params left out, with why. Each is either not in x units (a count of samples, of bins, a
 * period step) or a resolution finer than the data by design.
 */
const EXCLUDED = {
	'tableProcess.BinnedData.binStart': 'where the bins start, not how wide they are',
	'tableProcess.Interpolate.step': 'a grid finer than the data is what interpolation is for',
	'tableProcess.SequenceColumn.step': 'makes a sequence; it reads no data',
	'tableProcess.SequenceColumn.stepHours': 'makes a sequence; it reads no data',
	'tableProcess.SmoothedData.savitzkyWindowSize': 'counted in samples (guard.window-width)',
	'tableProcess.SmoothedData.movingAvgWindowSize': 'counted in samples (guard.window-width)',
	'process.RemoveTrend.windowSize': 'counted in samples (guard.window-width)',
	'tableProcess.MarkNonWear.spikeWindowMinutes': 'a spike tolerance; 0 (the default) is off',
	'tableProcess.CircadianFunctionIndex.mWindow': 'hours of epochs, not of samples',
	'tableProcess.CircadianFunctionIndex.lWindow': 'hours of epochs, not of samples',
	'tableProcess.NonparametricRA.mWindow': 'hours of epochs, not of samples',
	'tableProcess.NonparametricRA.lWindow': 'hours of epochs, not of samples',
	'tableProcess.MovingAnalysis.npcraMWindow': 'hours of epochs, not of samples',
	'tableProcess.MovingAnalysis.npcraLWindow': 'hours of epochs, not of samples',
	'tableProcess.MovingAnalysis.periodStep': 'a step between trial PERIODS, not along x',
	'tableProcess.RhythmicityAnalysis.periodStep': 'a step between trial PERIODS, not along x',
	'tableProcess.Prewhitening.periodStep': 'a step between trial PERIODS, not along x',
	'tableProcess.MovingAnalysis.fftFreqStep': 'a step in frequency, not along x',
	'tableProcess.RhythmicityAnalysis.fftFreqStep': 'a step in frequency, not along x'
};

/**
 * Each case: the settings it needs, and the x output its gridded outputs sit on (null: every
 * output is one value, compared directly). `at(r)` gives the params for resolution r hours.
 */
const CASES = {
	'tableProcess.BinnedData.binSize': {
		// The x is each bin's centre, so the runs share none: bin k of DT holds the samples of
		// finer bin 4k.
		at: (r) => ({ binSize: r, stepSize: r, binStart: 0 }),
		xKey: null,
		align: (i) => 4 * i,
		skip: /x$/
	},
	'tableProcess.BinnedData.stepSize': {
		// Bins one sampling interval wide, stepped every DT or DT / 4 (overlapping).
		at: (r) => ({ binSize: DT, stepSize: r, binStart: 0 }),
		xKey: 'binnedx'
	},
	'tableProcess.AverageProfile.nBins': {
		// Bins DT wide, or DT / 4: base bin k holds the samples of finer bin 4k (the three
		// between hold none and are blank).
		at: (r) => ({ nBins: Math.round(24 / r) }),
		xKey: null,
		align: (i) => 4 * i,
		skip: /x$/
	},
	'tableProcess.NonparametricRA.epochHours': {
		// The statistics compared directly; the mean profile as AverageProfile's (epoch k of DT
		// holds the samples of finer epoch 4k).
		at: (r) => ({ epochHours: r }),
		xKey: null,
		align: (i) => 4 * i,
		skip: /x$/
	},
	'tableProcess.CircadianFunctionIndex.epochHours': { at: (r) => ({ epochHours: r }), xKey: null },
	'tableProcess.MovingAnalysis.npcraEpochHours': {
		at: (r) => ({ analysis: 'npcra', npcraEpochHours: r, windowSize: 48, stepSize: 24 }),
		xKey: 'movex'
	},
	'tableProcess.MovingAnalysis.windowSize': {
		at: (r) => ({ analysis: 'summary', windowSize: r, stepSize: 24, windowStart: 'first' }),
		xKey: 'movex'
	},
	'tableProcess.MovingAnalysis.stepSize': {
		at: (r) => ({ analysis: 'summary', windowSize: 24, stepSize: r, windowStart: 'first' }),
		xKey: 'movex'
	},
	'tableProcess.MovingAnalysis.pgBinSize': {
		at: (r) => ({
			analysis: 'periodogram',
			pgMethod: 'Chi-squared',
			pgBinSize: r,
			windowSize: 72,
			stepSize: 24
		}),
		xKey: 'movex'
	},
	'tableProcess.RhythmicityAnalysis.pgBinSize': {
		at: (r) => ({ analysis: 'periodogram', pgMethod: 'Chi-squared', pgBinSize: r }),
		xKey: '#0_period'
	}
};

/** Every numeric resolution param of every registered node. */
function resolutionParams() {
	const found = [];
	for (const [kind, map] of [
		['tableProcess', appConsts.tableProcessMap],
		['process', appConsts.processMap]
	])
		for (const [name, entry] of map)
			for (const p of paramNames(entry)) {
				const d = defaultOf(entry, p);
				if (RESOLUTION.test(p) && typeof d === 'number') found.push(`${kind}.${name}.${p}`);
			}
	return found.sort();
}

/**
 * Where the finer run disagrees with the base: per output, compared at the x both runs hold
 * (`xKey`), else element by element; a finer-grid row the base lacks must be blank or new.
 */
function disagreements(base, fine, xKey, { align, skip } = {}) {
	const out = [];
	const baseX = xKey ? (base.outputs.get(xKey)?.data ?? []) : null;
	const fineX = xKey ? (fine.outputs.get(xKey)?.data ?? []) : null;
	const index = fineX ? new Map(fineX.map((v, i) => [Number(v).toFixed(6), i])) : null;
	for (const [k, o] of base.outputs) {
		if (k === xKey || skip?.test(k)) continue;
		const f = fine.outputs.get(k);
		if (!f) {
			out.push(`${k}: missing in the finer run`);
			continue;
		}
		if (!xKey) {
			const at = align ?? ((j) => j);
			const i = o.data.findIndex((v, j) => !closeValue(v, f.data[at(j)], TOL));
			if (i >= 0 || (!align && o.data.length !== f.data.length))
				out.push(`${k}[${i}]: ${o.data[i]} at DT, ${f.data[i]} finer`);
			continue;
		}
		let shared = 0;
		for (let i = 0; i < baseX.length; i++) {
			const j = index.get(Number(baseX[i]).toFixed(6));
			if (j === undefined) continue;
			shared++;
			if (!closeValue(o.data[i], f.data[j], TOL)) {
				out.push(`${k} at x ${baseX[i]}: ${o.data[i]} at DT, ${f.data[j]} finer`);
				break;
			}
		}
		// The runs share no x: nothing was compared, so nothing is shown to agree.
		if (baseX.length && !shared) out.push(`${k}: no x in common (${baseX[0]} vs ${fineX[0]})`);
	}
	return out;
}

describe('a resolution finer than the data gives the same results or a notice', () => {
	it('covers every resolution param (checked here or excluded with a reason)', () => {
		const found = resolutionParams();
		expect(found.filter((k) => !CASES[k] && !EXCLUDED[k])).toEqual([]);
		expect(
			[...Object.keys(CASES), ...Object.keys(EXCLUDED)].filter((k) => !found.includes(k))
		).toEqual([]);
	});

	for (const [key, c] of Object.entries(CASES)) {
		const name = key.split('.')[1];
		it(key, async () => {
			const x = times(Math.round((DAYS * 24) / DT), DT);
			const y = cosine(x, { seed: 5, mesor: 20, amp: 8 });
			const run = (r) =>
				runSeries(name, {
					x,
					ys: [{ name: 'y', values: y }],
					params: { ...catalogueParams(name), ...c.at(r) }
				});
			const base = await run(DT);
			const fine = await run(DT / 4);
			expect(base.valid, `${key} at DT: ${base.error}`).toBe(true);
			const differs = disagreements(base, fine, c.xKey, c);
			// A notice about the finer resolution: one the run at DT does not give.
			const notices = fine.warnings.filter((w) => !base.warnings.includes(w));
			if (differs.length && !notices.length)
				expect(differs, `${key} at DT / 4: other results and no notice`).toEqual([]);
		});
	}
});
