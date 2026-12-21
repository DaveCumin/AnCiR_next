// @ts-nocheck
// Cutting a Moving Analysis into pieces of (one series, a run of windows) and putting the
// pieces back together gives exactly what the single computeMovingWindows call gives: every
// stat value by Object.is, the skip tallies, the key order. For every analysis, for every
// way of cutting from one piece to one window per piece, with the pieces computed in a
// scrambled order (they are independent, so the order cannot matter; this proves it).
import { describe, it, expect } from 'vitest';
import {
	computeMovingWindows,
	getStatKeys,
	mergeMovingPieces,
	movingPieceParams,
	movingWindowPieces,
	movingWindowStarts
} from '$lib/utils/movinganalysis.js';
import { firstDifference, countNumbers } from '$test/parallelIdentity.js';

function wobble(i, k) {
	const v = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453;
	return v - Math.floor(v) - 0.5;
}

// Six days at 30 min, with a gap in x, and four series: a rhythm, a rhythm that starts late
// and ends early (windows outside its record), one with a long blank run and values <= 0
// (domain skips), and one that is almost all blank (windows with too few points).
function inputs() {
	const tAll = [];
	for (let i = 0; i < 288; i++) tAll.push(i === 100 ? null : 0.25 + i * 0.5);
	const ys = [
		tAll.map((t, i) =>
			t == null ? 5 : 3 + 2 * Math.cos((2 * Math.PI * t) / 24) + 0.3 * wobble(i, 1)
		),
		tAll.map((t, i) =>
			i < 60 || i > 240 ? null : 1 + Math.cos((2 * Math.PI * (t - 5)) / 24) + 0.2 * wobble(i, 2)
		),
		tAll.map((t, i) =>
			i >= 120 && i < 170 ? null : Math.cos((2 * Math.PI * t) / 24) + 0.4 * wobble(i, 3)
		),
		tAll.map((_, i) => (i % 40 === 0 ? 1 + wobble(i, 4) : ''))
	];
	return { tAll, ys };
}

function paramsFor(args, { windowSize = 48, stepSize = 6, offsets = false } = {}) {
	const { tAll, ys } = inputs();
	const starts = movingWindowStarts(
		tAll.filter((v) => v != null),
		windowSize,
		stepSize
	);
	return {
		tAll,
		ys,
		starts,
		windowSize,
		statKeys: getStatKeys(args),
		args,
		phase: {
			recordStart: 0.25,
			ref: { clock: offsets, offsetHours: offsets ? 2 : 0 },
			// A daylight-saving change partway: each window has its own offset.
			windowOffsetHours: offsets ? starts.map((_, w) => (w < starts.length / 2 ? 2 : 3)) : null,
			dayOrigin: null,
			binLead: 0
		}
	};
}

/** The split computation, pieces run in a scrambled order, merged by position. */
function computeSplit(params, targetPieces) {
	const pieces = movingWindowPieces(params.ys.length, params.starts.length, targetPieces);
	const order = pieces.map((_, i) => i).sort((a, b) => ((a * 7919) % 13) - ((b * 7919) % 13));
	const results = new Array(pieces.length);
	for (const i of order) results[i] = computeMovingWindows(movingPieceParams(params, pieces[i]))[0];
	const perY = [];
	for (let i = 0; i < pieces.length; ) {
		const parts = [];
		const series = pieces[i].series;
		for (; i < pieces.length && pieces[i].series === series; i++) parts.push(results[i]);
		perY.push(mergeMovingPieces(params.statKeys, parts));
	}
	return { perY, pieces };
}

const ANALYSES = [
	['summary', { analysis: 'summary' }],
	[
		'periodogram, Lomb-Scargle',
		{ analysis: 'periodogram', periodMin: 18, periodMax: 30, periodStep: 0.5 }
	],
	[
		'periodogram, chi-squared',
		{
			analysis: 'periodogram',
			pgMethod: 'Chi-squared',
			periodMin: 18,
			periodMax: 30,
			periodStep: 0.5
		}
	],
	[
		'cosinor, fixed period',
		{ analysis: 'cosinor', useFixedPeriod: true, fixedPeriod: 24, nHarmonics: 2 }
	],
	['cosinor, free period', { analysis: 'cosinor', useFixedPeriod: false, Ncurves: 1 }],
	['trend, linear', { analysis: 'trend', trendModel: 'linear' }],
	['trend, exponential (domain skips)', { analysis: 'trend', trendModel: 'exponential' }],
	['trend, polynomial', { analysis: 'trend', trendModel: 'polynomial', trendPolyDegree: 3 }],
	['fft', { analysis: 'fft' }],
	['correlogram', { analysis: 'correlogram' }],
	['npcra', { analysis: 'npcra', npcraPeriod: 24 }],
	['rectangular wave', { analysis: 'rectfit', fixedPeriod: 24 }],
	['double logistic', { analysis: 'doublelogistic', dlPeriodic: true, fixedPeriod: 24 }]
];

describe('Moving Analysis: split into pieces and merged equals the single call', () => {
	for (const [label, args] of ANALYSES) {
		it(label, { timeout: 30_000 }, () => {
			const slow = args.analysis === 'doublelogistic' || args.analysis === 'rectfit';
			const params = paramsFor(args, slow ? { stepSize: 24 } : {});
			const whole = computeMovingWindows(params);
			const nWindows = params.starts.length;
			expect(nWindows).toBeGreaterThanOrEqual(4);
			expect(whole).toHaveLength(4);
			expect(countNumbers(whole)).toBeGreaterThan(nWindows * 4);
			// Real results, not blanks compared with blanks.
			const finite = params.statKeys.filter((k) => whole[0][k].some(Number.isFinite));
			expect(finite.length, 'no finite statistic in the first series').toBeGreaterThan(0);
			const targets = slow ? [3, 9] : [1, 2, 3, 4, 7, 8, 16, 28, 4 * nWindows, 1000];
			let most = 0;
			for (const target of targets) {
				const { perY, pieces } = computeSplit(params, target);
				most = Math.max(most, pieces.length);
				expect(firstDifference(whole, perY), `${label}, about ${target} pieces`).toBeNull();
			}
			expect(most).toBeGreaterThan(4);
		});
	}

	it("each window's own clock offset goes with its window", () => {
		const args = { analysis: 'cosinor', useFixedPeriod: true, fixedPeriod: 24 };
		const params = paramsFor(args, { offsets: true });
		const whole = computeMovingWindows(params);
		// The offsets matter to the result (or this test proves nothing).
		const flat = computeMovingWindows(paramsFor(args, { offsets: false }));
		expect(firstDifference(whole, flat)).not.toBeNull();
		for (const target of [2, 5, 16, 1000]) {
			expect(firstDifference(whole, computeSplit(params, target).perY)).toBeNull();
		}
	});
});

describe('movingWindowPieces', () => {
	it('covers every series and window exactly once, in order', () => {
		for (const [nSeries, nWindows, target] of [
			[1, 1, 1],
			[1, 10, 4],
			[3, 10, 4],
			[5, 7, 28],
			[40, 3, 8],
			[2, 5, 1000],
			[3, 4, 0]
		]) {
			const pieces = movingWindowPieces(nSeries, nWindows, target);
			const seen = [];
			for (const { series, from, to } of pieces) {
				expect(to).toBeGreaterThan(from);
				for (let w = from; w < to; w++) seen.push(`${series}:${w}`);
			}
			const all = [];
			for (let s = 0; s < nSeries; s++) for (let w = 0; w < nWindows; w++) all.push(`${s}:${w}`);
			expect(seen).toEqual(all);
		}
	});

	it('makes about the number of pieces asked for, and never splits a window', () => {
		expect(movingWindowPieces(1, 100, 8)).toHaveLength(8);
		expect(movingWindowPieces(4, 100, 8)).toHaveLength(8);
		expect(movingWindowPieces(20, 100, 8)).toHaveLength(20);
		expect(movingWindowPieces(1, 3, 8)).toHaveLength(3);
		expect(movingWindowPieces(0, 3, 8)).toEqual([]);
		expect(movingWindowPieces(2, 0, 8)).toEqual([]);
	});
});
