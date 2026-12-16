import { describe, it, expect } from 'vitest';
import {
	runPeriodogramCalculation,
	periodStepNotice,
	periodogramDataNotices
} from './periodogram.js';

// The binned periodograms (Chi-squared, Enright) fold the binned series at a whole number of
// bins per cycle, so two trial periods that round to the same number of bins are the same
// fold (foldGrid collapses them to one point). A period step finer than the bin therefore
// does not give a finer periodogram: the points are one bin apart whatever the step. Nothing
// said so (Analysis book Ch 7 review, 2026-12-16), and a user who set a 0.1 h step on 1 h
// bins read the peak to a precision the method does not have.

const hourly = (days) => Array.from({ length: days * 24 }, (_, i) => i);

const STEP_01_BIN_1 =
	'Period step 0.1 h is finer than the bin size (1 h). Chi-squared folds the data into a whole number of bins per cycle, so trial periods that round to the same number of bins are the same fold: the periodogram has a point only every 1 h (one bin), whatever the step. For a finer estimate use Lomb-Scargle.';

describe('periodStepNotice', () => {
	it('warns when the step is finer than the bin, and says what the spacing really is', () => {
		expect(periodStepNotice({ periodStep: 0.1, binSize: 1, dt: 1, method: 'Chi-squared' })).toBe(
			STEP_01_BIN_1
		);
	});

	it('suggests a smaller bin when the bin is coarser than the sampling interval', () => {
		expect(periodStepNotice({ periodStep: 0.1, binSize: 1, dt: 0.25, method: 'Enright' })).toBe(
			'Period step 0.1 h is finer than the bin size (1 h). Enright folds the data into a whole number of bins per cycle, so trial periods that round to the same number of bins are the same fold: the periodogram has a point only every 1 h (one bin), whatever the step. For a finer estimate use a smaller bin size (down to the sampling interval, 0.25 h) or Lomb-Scargle.'
		);
	});

	it('says nothing when the step is the bin or coarser, or for Lomb-Scargle', () => {
		expect(periodStepNotice({ periodStep: 1, binSize: 1, dt: 1, method: 'Chi-squared' })).toBe('');
		expect(periodStepNotice({ periodStep: 0.5, binSize: 0.25, dt: 0.25, method: 'Enright' })).toBe(
			''
		);
		expect(periodStepNotice({ periodStep: 0.1, binSize: 1, dt: 1, method: 'Lomb-Scargle' })).toBe(
			''
		);
		// Rounded stored steps: 0.999 against a 1 h bin is the bin.
		expect(periodStepNotice({ periodStep: 0.999, binSize: 1, dt: 1, method: 'Enright' })).toBe('');
	});

	it('Chi-squared with a bin finer than the data judges the step against the sampling interval', () => {
		// Chi-squared folds at the sampling interval then (chiSquaredBinSize), so that is the spacing.
		expect(periodStepNotice({ periodStep: 0.5, binSize: 0.1, dt: 1, method: 'Chi-squared' })).toBe(
			'Period step 0.5 h is finer than the bin Chi-squared folds at (1 h, the sampling interval, as the bin size 0.1 h is finer). Chi-squared folds the data into a whole number of bins per cycle, so trial periods that round to the same number of bins are the same fold: the periodogram has a point only every 1 h (one bin), whatever the step. For a finer estimate use Lomb-Scargle.'
		);
		expect(periodStepNotice({ periodStep: 1, binSize: 0.1, dt: 1, method: 'Chi-squared' })).toBe(
			''
		);
	});

	it('drops the unit for a numeric x', () => {
		expect(
			periodStepNotice({ periodStep: 0.1, binSize: 1, dt: 1, method: 'Chi-squared', hours: false })
		).toContain('Period step 0.1 is finer than the bin size (1).');
	});

	it('is invisible for missing or non-finite inputs', () => {
		for (const bad of [NaN, 0, -1, undefined, null]) {
			expect(periodStepNotice({ periodStep: bad, binSize: 1, dt: 1, method: 'Enright' })).toBe('');
			expect(periodStepNotice({ periodStep: 0.1, binSize: bad, dt: 1, method: 'Enright' })).toBe(
				''
			);
		}
		// No sampling interval known: still warn, without the bin-size advice.
		expect(periodStepNotice({ periodStep: 0.1, binSize: 1, dt: NaN, method: 'Enright' })).toContain(
			'For a finer estimate use Lomb-Scargle.'
		);
	});
});

describe('the warning matches what the periodogram computes', () => {
	it('a 0.1 h step on 1 h bins gives points exactly one bin apart (the claim the text makes)', () => {
		const t = hourly(10);
		const y = t.map((h) => Math.cos((2 * Math.PI * h) / 24));
		for (const method of ['Chi-squared', 'Enright']) {
			const res = runPeriodogramCalculation({
				method,
				xData: t,
				yData: y,
				periodMin: 20,
				periodMax: 28,
				periodSteps: 0.1,
				binSize: 1,
				chiSquaredAlpha: 0.05
			});
			const gaps = res.x.slice(1).map((v, i) => +(v - res.x[i]).toFixed(9));
			expect(new Set(gaps)).toEqual(new Set([1]));
		}
	});

	it('periodogramDataNotices carries it for both binned methods, judged against the step', () => {
		const t = hourly(10);
		const base = { times: t, values: t.map(Math.sin), binSize: 1, length: 240, period: 28 };
		for (const method of ['Chi-squared', 'Enright']) {
			const notes = periodogramDataNotices({ ...base, method, periodStep: 0.1, trend: false });
			expect(notes).toEqual([STEP_01_BIN_1.replace('Chi-squared', method)]);
			expect(periodogramDataNotices({ ...base, method, periodStep: 1, trend: false })).toEqual([]);
		}
		expect(
			periodogramDataNotices({ ...base, method: 'Lomb-Scargle', periodStep: 0.1, trend: false })
		).toEqual([]);
	});

	it('Chi-squared judges against the bin it folds at (the sampling interval, for a finer bin)', () => {
		// 0.1 h bin on hourly data: Chi-squared folds at 1 h; the fine-bin notice speaks, and the
		// step notice does not repeat it.
		const t = hourly(10);
		const notes = periodogramDataNotices({
			method: 'Chi-squared',
			times: t,
			values: t.map(Math.sin),
			binSize: 0.1,
			length: 240,
			period: 28,
			periodStep: 0.05,
			trend: false
		});
		expect(notes).toHaveLength(1);
		expect(notes[0]).toMatch(/^Bin size 0.1 h is finer than the sampling interval/);
	});
});
