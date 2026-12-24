// Moving Analysis on a record with one stray time (C28, 2026-12-25): the windows were listed one
// by one over the whole span, 132,946 of them for a year mistyped as 2206 in a day of data, and
// without end for a time further off. The windows of a gap past MOVING_MAX_BLANK_WINDOWS that
// hold no data are left out and counted. Everything else is as it was: a gap an ordinary record
// can have keeps every blank row and its tally.
import { describe, expect, it } from 'vitest';
import {
	MOVING_MAX_BLANK_WINDOWS,
	computeMovingWindows,
	mergeMovingPieces,
	movingPieceParams,
	movingWindowPieces,
	movingWindowPlan,
	movingWindowStarts,
	strayWindowWarnings
} from './movinganalysis.js';
import { samplingStep } from './samplingInterval.js';
import { STRAY_TIME_WINDOWS_WARNING } from './strayTime.js';

/** movingWindowStarts before the change (commit 8736b6b9), verbatim. Do not edit. */
function referenceStarts(validX, windowSize, stepSize, startAt = null) {
	if (!(windowSize > 0) || !(stepSize > 0)) return [];
	let xMin = Infinity;
	let xMax = -Infinity;
	for (const v of validX) {
		const x = Number(v); // Number-ok: valid values
		if (!Number.isFinite(x)) continue;
		if (x < xMin) xMin = x;
		if (x > xMax) xMax = x;
	}
	if (!Number.isFinite(xMin)) return [];
	const dt = samplingStep(validX);
	const step = dt > 0 ? dt : 0;
	const spanEnd = xMax + step;
	const tol = 0.5 * step + 1e-9 * Math.max(1, Math.abs(spanEnd));
	const starts = [];
	const first = Number.isFinite(startAt) ? startAt : xMin;
	for (let i = 0; ; i++) {
		const s = first + i * stepSize;
		if (s + windowSize > spanEnd + tol) break;
		starts.push(s);
	}
	return starts;
}

const day = Array.from({ length: 1440 }, (_, i) => i / 60);
const withStray = (far, at = 1000) => day.with(at, far);
const YEAR_2206 = 1595424;
const summary = (tAll, starts, windowSize) => ({
	tAll,
	ys: [tAll.map((_, i) => 5 + (i % 7))],
	starts,
	windowSize,
	statKeys: ['mean', 'sd', 'percentile'],
	args: { analysis: 'summary' }
});

describe('an ordinary record keeps every window', () => {
	it('seeded records with gaps: the same starts, none left out', () => {
		let s = 5;
		const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
		for (let c = 0; c < 300; c++) {
			const x = [];
			let v = rnd() * 100 - 50;
			for (let i = 0; i < 5 + rnd() * 300; i++) {
				x.push(v);
				v += rnd() < 0.04 ? rnd() * 3000 : 1;
			}
			const size = [1, 5, 48][c % 3];
			const step = [0.5, 1, 12, 24][c % 4];
			const at = c % 5 ? null : x[0] - 3.3;
			expect(movingWindowPlan(x, size, step, at)).toEqual({
				starts: referenceStarts(x, size, step, at),
				leftOut: 0
			});
		}
	});

	it('a gap of five years between two days, hourly windows: every blank row and the tally', () => {
		const x = [...day, ...day.map((h) => h + 5 * 8766)];
		const { starts, leftOut } = movingWindowPlan(x, 6, 1);
		expect(leftOut).toBe(0);
		expect(starts).toEqual(referenceStarts(x, 6, 1));
		const [r] = computeMovingWindows(summary(x, starts, 6));
		const holds = starts.map((s) => x.filter((h) => h >= s && h < s + 6).length >= 3);
		expect(r.mean.map(Number.isFinite)).toEqual(holds);
		expect(r.__skips.total).toBe(starts.length);
		expect(r.__skips.fewPoints).toBe(holds.filter((h) => !h).length);
		expect(strayWindowWarnings(x, leftOut)).toEqual([]);
	});

	it('a gap with fewer blank windows than the record has samples is kept', () => {
		// 1-min windows over 40 days of nothing: 57,600 blank rows next to 80,000 samples.
		const x = Array.from({ length: 80000 }, (_, i) => i / 60 + (i > 500 ? 960 : 0));
		const plan = movingWindowPlan(x, 1, 1 / 60);
		expect(plan.leftOut).toBe(0);
		expect(plan.starts.length).toBeGreaterThan(MOVING_MAX_BLANK_WINDOWS + 80000);
	});
});

describe('one stray time', () => {
	it.each([
		['2206', YEAR_2206],
		['two thousand times as far', YEAR_2206 * 2000],
		['a time nothing can be read into', 1e300],
		['as far in the past', -YEAR_2206]
	])('%s: only the windows that hold data are listed', (_, far) => {
		const x = withStray(far);
		const t0 = performance.now();
		const { starts, leftOut } = movingWindowPlan(x, 6, 1);
		expect(performance.now() - t0).toBeLessThan(2000);
		expect(starts.length).toBeGreaterThanOrEqual(24);
		expect(starts.length).toBeLessThan(40);
		expect(leftOut).toBeGreaterThan(MOVING_MAX_BLANK_WINDOWS);
		expect(strayWindowWarnings(x, leftOut)).toEqual([
			`One or more times are far from the rest, so ${leftOut} windows that hold no data, in the empty stretch between them, were left out of the output. Check the time column for a mistyped value.`
		]);
	});

	it('the windows kept are the ones that hold a sample, at the starts they had', () => {
		for (const [size, step, at] of [
			[48, 12, null],
			[6, 1, null],
			[7, 2.5, -3.1]
		]) {
			const x = withStray(YEAR_2206);
			const { starts, leftOut } = movingWindowPlan(x, size, step, at);
			const all = referenceStarts(x, size, step, at);
			const holdsOne = (s) =>
				(s < 24 && s + size > 0) || (s <= YEAR_2206 && s + size > YEAR_2206) || s <= x[0];
			expect(starts).toEqual(all.filter(holdsOne));
			expect(starts.length + leftOut).toBe(all.length);
		}
	});

	it('two stray times: both stretches are left out', () => {
		const x = withStray(YEAR_2206).with(400, 3 * YEAR_2206);
		const { starts, leftOut } = movingWindowPlan(x, 6, 1);
		expect(starts.length).toBeLessThan(50);
		expect(starts.length + leftOut).toBe(referenceStarts(x, 6, 1).length);
	});

	it('nearer than the limit: every window keeps its row, and the node still says why', () => {
		const x = withStray(366 * 24);
		const { starts, leftOut } = movingWindowPlan(x, 6, 1);
		expect(leftOut).toBe(0);
		expect(starts).toEqual(referenceStarts(x, 6, 1));
		expect(strayWindowWarnings(x, leftOut)).toEqual([STRAY_TIME_WINDOWS_WARNING]);
	});

	it('every window with enough data has the values it had; cut into pieces, the same', () => {
		const x = withStray(YEAR_2206);
		const all = referenceStarts(x, 6, 1);
		const { starts } = movingWindowPlan(x, 6, 1);
		const [was] = computeMovingWindows(summary(x, all, 6));
		const params = summary(x, starts, 6);
		const [now] = computeMovingWindows(params);
		for (const k of params.statKeys) {
			expect(now[k]).toEqual(starts.map((s) => was[k][all.indexOf(s)]));
			expect(now[k].filter(Number.isFinite)).toEqual(was[k].filter(Number.isFinite));
		}
		const parts = movingWindowPieces(1, starts.length, 7).map(
			(piece) => computeMovingWindows(movingPieceParams(params, piece))[0]
		);
		expect(mergeMovingPieces(params.statKeys, parts)).toEqual(now);
	});

	it('is the same list as movingWindowStarts', () => {
		const x = withStray(YEAR_2206);
		expect(movingWindowStarts(x, 6, 1)).toEqual(movingWindowPlan(x, 6, 1).starts);
	});
});
