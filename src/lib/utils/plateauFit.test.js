/**
 * Rectangular-wave and double-logistic fits report the FITTED CURVE's amplitude and levels,
 * not the model's plateau parameters, and warn when the curve does not reach its plateaus
 * (2026-12-13; ComparativeStudy harness FINDINGS item 2).
 */
import { describe, it, expect } from 'vitest';
import { fitRectangularWave, rectWaveCurve, evaluateRectWaveAtPoints } from './rectwave.js';
import {
	fitDoubleLogistic,
	doubleLogisticCurve,
	evaluateDoubleLogisticAtPoints
} from './doublelogistic.js';
import {
	PLATEAU_MIN_FRACTION,
	plateauWarnings,
	rectWaveReported,
	doubleLogisticReported,
	rectWavePlateauFraction,
	rollingRectWavePlateauWarning
} from './plateauFit.js';
import { createSeededRNG } from './permutationTest.js';
import { fitCurveModel } from './fitFunction.js';
import { computeMovingWindows, getStatKeys } from './movinganalysis.js';

const W = (2 * Math.PI) / 24;
const t = Array.from({ length: 168 }, (_, i) => i);
// A noise-free sine between 1 and 11: half range 5, midline 6.
const sine = t.map((x) => 6 + 5 * Math.cos(W * (x - 6)));
// A square wave between 1 and 11, 12 h high from 6 h.
const square = t.map((x) => ((((x - 6) % 24) + 24) % 24 < 12 ? 11 : 1));
const gaussian = (seed) => {
	const u = createSeededRNG(seed);
	return () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u());
};
const halfRange = (v) => (Math.max(...v) - Math.min(...v)) / 2;
const dense = Array.from({ length: 2401 }, (_, i) => 72 + i / 100);

describe('rectangular wave: the fitted curve, not the plateaus', () => {
	const fit = fitRectangularWave(t, sine, { fixOmega: true, fixedOmega: W });

	it('noise-free sine: the model A is unbounded, the curve amplitude is 5 and its midline 6', () => {
		expect(fit.rSquared).toBeGreaterThan(0.999999);
		// The defect: kappa on its lower bound and A a hundred times the data's half range.
		expect(fit.parameters.kappa).toBeCloseTo(0.01, 6);
		expect(fit.parameters.A).toBeGreaterThan(100);
		expect(fit.diagnostics.paramsAtBound).toEqual(['kappa']);
		// What the curve does.
		expect(fit.curve.amplitude).toBeCloseTo(5, 3);
		expect(fit.curve.midline).toBeCloseTo(6, 3);
		expect(fit.curve.amplitude).toBeCloseTo(
			halfRange(evaluateRectWaveAtPoints(fit.parameters, dense)),
			4
		);
		expect(fit.curve.plateauFraction).toBeLessThan(0.02);
		expect(rectWaveReported(fit)).toEqual({
			amplitude: fit.curve.amplitude,
			midline: fit.curve.midline
		});
	});

	it('noise-free sine: a warning that says what to read', () => {
		const w = plateauWarnings([{ label: '"y"', result: fit }], { model: 'rectangular' });
		expect(w).toHaveLength(1);
		expect(w[0]).toBe(
			'"y": the fitted curve does not reach its plateaus (its peak-to-trough range is 1% of the distance between them; the sharpness κ is at its lower bound), so the data are not rectangular. The plateau parameters (A, M), the sharpness and the duty cycle, and so the onset and offset, are not identifiable; read the amplitude and midline of the fitted curve (5.000 and 6.000).'
		);
	});

	it('square wave: no warning, and the curve amplitude and midline are A and M', () => {
		const sq = fitRectangularWave(t, square, { fixOmega: true, fixedOmega: W });
		expect(sq.curve.plateauFraction).toBeGreaterThan(0.999999);
		expect(sq.diagnostics.paramsAtBound).toEqual([]);
		expect(plateauWarnings([{ label: '"y"', result: sq }], { model: 'rectangular' })).toEqual([]);
		expect(Math.abs(sq.curve.amplitude - sq.parameters.A)).toBeLessThan(1e-9);
		expect(Math.abs(sq.curve.midline - sq.parameters.M)).toBeLessThan(1e-9);
		expect(sq.curve.amplitude).toBeCloseTo(5, 6);
		expect(sq.curve.midline).toBeCloseTo(6, 6);
	});

	it('noisy square waves (SNR 2, 20 seeds): never a warning, amplitude = A to 1e-6', () => {
		for (let k = 0; k < 20; k++) {
			const g = gaussian(1009 + 104729 * k);
			const y = square.map((v) => v + 2.5 * g());
			const r = fitRectangularWave(t, y, { fixOmega: true, fixedOmega: W });
			expect(plateauWarnings([{ label: 'y', result: r }], { model: 'rectangular' })).toEqual([]);
			expect(Math.abs(r.curve.amplitude - r.parameters.A)).toBeLessThan(1e-6 * r.parameters.A);
			expect(Math.abs(r.curve.midline - r.parameters.M)).toBeLessThan(1e-6 * r.parameters.A);
		}
	});

	it('closed form: one plateau can be missed while the other is reached', () => {
		// A short active phase with a fixed, moderate sharpness: the high level is not reached.
		const c = rectWaveCurve({ M: 0, A: 1, kappa: 5, dutyCycle: 0.2 });
		expect(c.plateauHigh).toBeCloseTo(Math.tanh(5 * (1 - Math.cos(0.2 * Math.PI))), 15);
		expect(c.plateauLow).toBeCloseTo(1, 6);
		expect(c.plateauReach).toBe(c.plateauHigh);
		expect(c.plateauFraction).toBeCloseTo((c.plateauHigh + c.plateauLow) / 2, 15);
		expect(c.max).toBeCloseTo(c.plateauHigh, 15);
		expect(c.min).toBeCloseTo(-c.plateauLow, 15);
		expect(c.plateauFraction).toBeLessThan(PLATEAU_MIN_FRACTION);
		expect(rectWavePlateauFraction(5, 0.2)).toBe(c.plateauFraction);
	});

	it('Moving Analysis: counts the windows whose curve does not reach its plateaus', () => {
		const stats = {
			kappa: [0.01, 8, 0.2, NaN],
			duty_cycle: [0.5, 0.5, 0.5, NaN],
			r2: [1, 1, 1, NaN]
		};
		expect(rollingRectWavePlateauWarning(stats, { label: '"y"' })).toBe(
			'"y": in 2 of 3 fitted windows the fitted curve does not reach its plateaus, so the data there are not rectangular; the duty cycle and sharpness of those windows are not identifiable. The amplitude and midline are those of the fitted curve in every window.'
		);
		expect(rollingRectWavePlateauWarning({ kappa: [8], duty_cycle: [0.5], r2: [1] })).toBe(null);
	});
});

describe('double logistic: the fitted curve, not the plateaus', () => {
	const opts = { periodic: true, fixPeriod: true, fixedPeriod: 24 };
	const fit = fitDoubleLogistic(t, sine, opts);

	it('noise-free sine: M and A lie far outside the data; the curve runs from 1 to 11', () => {
		expect(fit.rSquared).toBeGreaterThan(0.99999);
		// The defect: a rest level far below the data and a step far larger than their range.
		expect(fit.parameters.M).toBeLessThan(-10);
		expect(fit.parameters.A).toBeGreaterThan(30);
		// What the curve does (half range 5, midline 6; rest level 1, height 10).
		// Two logistic edges are not exactly a sine (R squared 0.9999996), so the fitted curve's
		// half range is 4.9988, not 5: within 2e-3, where the rectangular wave is within 1e-6.
		expect(Math.abs(fit.curve.amplitude - 5)).toBeLessThan(2e-3);
		expect(fit.curve.midline).toBeCloseTo(6, 2);
		expect(Math.abs(fit.curve.height - 10)).toBeLessThan(4e-3);
		expect(fit.curve.min).toBeCloseTo(1, 2);
		// Against an independent dense evaluation over days 3 to 4 (to 1e-3: that call tiles
		// the pulse over its own x range, and with edges this gradual the truncated sum differs
		// from the fit's by 6e-5).
		expect(fit.curve.amplitude).toBeCloseTo(
			halfRange(evaluateDoubleLogisticAtPoints(fit.parameters, true, dense)),
			3
		);
		expect(fit.curve.plateauFraction).toBeLessThan(0.3);
		expect(doubleLogisticReported(fit)).toEqual({
			height: fit.curve.height,
			baseline: fit.curve.min
		});
	});

	it('noise-free sine: a warning that says what to read', () => {
		const w = plateauWarnings([{ label: '"y"', result: fit }], { model: 'doublelogistic' });
		expect(w).toHaveLength(1);
		expect(w[0]).toMatch(
			/^"y": the fitted curve does not reach its plateaus \(its peak-to-trough range is \d+% of the distance between them\), so the data are not plateau-shaped\. The plateau parameters \(A, M\), the duty cycle and the onset and offset are not identifiable; read the height and baseline of the fitted curve \(9\.99\d and 1\.00\d\)\.$/
		);
	});

	it('square wave: no warning, and the curve height and rest level are A and M', () => {
		const sq = fitDoubleLogistic(t, square, opts);
		expect(sq.curve.plateauFraction).toBeGreaterThan(0.999);
		expect(plateauWarnings([{ label: '"y"', result: sq }], { model: 'doublelogistic' })).toEqual(
			[]
		);
		expect(Math.abs(sq.curve.height - sq.parameters.A)).toBeLessThan(1e-3 * sq.parameters.A);
		expect(Math.abs(sq.curve.min - sq.parameters.M)).toBeLessThan(1e-3 * sq.parameters.A);
		expect(sq.curve.height).toBeCloseTo(10, 2);
		expect(sq.curve.min).toBeCloseTo(1, 2);
	});

	it('a single pulse reads its extremes over the fitted x range', () => {
		const tt = Array.from({ length: 49 }, (_, i) => i);
		const yy = tt.map((x) => (x >= 12 && x < 30 ? 9 : 2));
		const r = fitDoubleLogistic(tt, yy, { periodic: false });
		expect(r.curve.height).toBeCloseTo(7, 2);
		expect(r.curve.min).toBeCloseTo(2, 2);
		expect(r.curve.plateauFraction).toBeGreaterThan(0.99);
		const direct = doubleLogisticCurve(r.parameters, false, [0, 48]);
		expect(direct).toEqual(r.curve);
	});
});

describe('the consumers report the fitted curve', () => {
	it('Fit Function: the model wrappers carry the curve and the bound diagnostics', () => {
		const rw = fitCurveModel(t, sine, 'rectangular', { fixOmega: true, fixedPeriod: 24 });
		expect(rw.curve.amplitude).toBeCloseTo(5, 3);
		expect(rw.curve.midline).toBeCloseTo(6, 3);
		expect(plateauWarnings([{ label: 'y', result: rw }], { model: 'rectangular' })).toHaveLength(1);
		const dl = fitCurveModel(t, sine, 'doublelogistic', {
			periodic: true,
			fixPeriod: true,
			fixedPeriod: 24
		});
		expect(Math.abs(dl.curve.height - 10)).toBeLessThan(4e-3);
		expect(plateauWarnings([{ label: 'y', result: dl }], { model: 'doublelogistic' })).toHaveLength(
			1
		);
	});

	it('Moving Analysis: mesor and amplitude are the curve midline and half range (rectfit)', () => {
		const args = { analysis: 'rectfit', useFixedPeriod: true, fixedPeriod: 24 };
		const run = (y) =>
			computeMovingWindows({
				tAll: t,
				ys: [y],
				starts: [0, 48, 96],
				windowSize: 72,
				statKeys: getStatKeys(args),
				args
			})[0];
		const onSine = run(sine);
		for (let w = 0; w < 3; w++) {
			// Was the plateau parameter A, in the hundreds.
			expect(onSine.amplitude[w]).toBeCloseTo(5, 3);
			expect(onSine.mesor[w]).toBeCloseTo(6, 3);
		}
		expect(rollingRectWavePlateauWarning(onSine)).toMatch(/^in 3 of 3 fitted windows/);
		const onSquare = run(square);
		for (let w = 0; w < 3; w++) {
			expect(onSquare.amplitude[w]).toBeCloseTo(5, 6);
			expect(onSquare.mesor[w]).toBeCloseTo(6, 6);
		}
		expect(rollingRectWavePlateauWarning(onSquare)).toBe(null);
	});

	it('Moving Analysis: mesor and amplitude are the curve base and height (double logistic)', () => {
		const args = {
			analysis: 'doublelogistic',
			dlPeriodic: true,
			useFixedPeriod: true,
			fixedPeriod: 24
		};
		const out = computeMovingWindows({
			tAll: t,
			ys: [sine],
			starts: [0, 96],
			windowSize: 72,
			statKeys: getStatKeys(args),
			args
		})[0];
		for (let w = 0; w < 2; w++) {
			expect(Math.abs(out.amplitude[w] - 10)).toBeLessThan(0.02);
			expect(Math.abs(out.mesor[w] - 1)).toBeLessThan(0.02);
		}
	});
});
