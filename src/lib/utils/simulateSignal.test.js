import { describe, it, expect } from 'vitest';
import {
	simulateSignal,
	NOISE_TYPES,
	NOISE_TYPE_IDS,
	defaultNoiseComponent,
	noiseComponentsOf,
	noiseListError,
	waveformOf
} from './simulateSignal.js';

const base = (section, extra = {}) => ({
	startTime: '2024-01-01T00:00:00.000Z',
	seed: 42,
	samplingPeriod_hours: 0.25,
	sections: [
		{
			duration_hours: 240,
			rhythmPeriod_hours: 24,
			rhythmPhase_hours: 0,
			rhythmAmplitude: 101,
			...section
		}
	],
	...extra
});

const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
const sd = (a) => {
	const m = mean(a);
	return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length);
};
const lag1 = (a) => {
	const m = mean(a);
	let num = 0;
	let den = 0;
	for (let i = 0; i < a.length; i++) {
		den += (a[i] - m) ** 2;
		if (i > 0) num += (a[i] - m) * (a[i - 1] - m);
	}
	return num / den;
};
/** Noise alone: the simulated series minus the clean one. */
function noiseOf(component, extra) {
	const noisy = simulateSignal(base({ waveform: 'sine', noise: [component] }, extra)).values;
	const clean = simulateSignal(base({ waveform: 'sine', noise: [] }, extra)).values;
	return noisy.map((v, i) => v - clean[i]);
}

describe('waveforms', () => {
	it('sine runs between 1 and the amplitude, peaking a quarter period in', () => {
		const { values } = simulateSignal(base({ waveform: 'sine', noise: [] }));
		expect(Math.min(...values)).toBeCloseTo(1, 10);
		expect(Math.max(...values)).toBeCloseTo(101, 10);
		expect(values[24]).toBeCloseTo(101, 10); // 6 h at 0.25 h steps
		expect(values[72]).toBeCloseTo(1, 10); // 18 h
		expect(values[0]).toBeCloseTo(51, 10); // MESOR (A + 1) / 2 at the cycle start
		expect(mean(values)).toBeCloseTo(51, 8);
	});

	it('a positive phase shift advances the sine, as it does the square wave', () => {
		const { values } = simulateSignal(base({ waveform: 'sine', rhythmPhase_hours: 2, noise: [] }));
		expect(values[16]).toBeCloseTo(101, 10); // peak now at 4 h
	});

	it('square is the default and an unknown waveform falls back to it', () => {
		expect(waveformOf({})).toBe('square');
		expect(waveformOf({ waveform: 'nope' })).toBe('square');
		const { values } = simulateSignal(base({ noise: [] }));
		expect(new Set(values)).toEqual(new Set([101, 1]));
	});
});

describe('noise list', () => {
	it('an empty list is the clean waveform and draws nothing', () => {
		const a = simulateSignal(base({ noise: [] }, { seed: 1 })).values;
		const b = simulateSignal(base({ noise: [] }, { seed: 2 })).values;
		expect(a).toEqual(b);
	});

	it('sections without a list read the old noise fields as one uniform component', () => {
		expect(noiseComponentsOf({})).toEqual([{ type: 'uniform', mode: 'multiply', amplitude: 1 }]);
		expect(noiseComponentsOf({ noiseEnabled: false })).toEqual([]);
		expect(noiseComponentsOf({ noiseMode: 'add', noiseAmplitude: 20 })).toEqual([
			{ type: 'uniform', mode: 'add', amplitude: 20 }
		]);
		const legacy = simulateSignal(
			base({ noiseEnabled: true, noiseMode: 'add', noiseAmplitude: 20 })
		);
		const listed = simulateSignal(
			base({ noise: [{ type: 'uniform', mode: 'add', amplitude: 20 }] })
		);
		expect(listed.values).toEqual(legacy.values);
	});

	it('every class has a default component that validates and runs', () => {
		for (const t of NOISE_TYPES) {
			const c = defaultNoiseComponent(t.id);
			expect(c.type).toBe(t.id);
			expect(noiseListError([c])).toBeNull();
			const { values } = simulateSignal(base({ waveform: 'sine', noise: [c] }));
			expect(values).toHaveLength(960);
			expect(values.every((v) => v === null || Number.isFinite(v))).toBe(true);
		}
	});

	it('rejects an unknown class by name', () => {
		expect(noiseListError([{ type: 'brown' }])).toContain('brown');
		expect(noiseListError('gaussian')).toContain('array');
		expect(noiseListError(undefined)).toBeNull();
		expect(NOISE_TYPE_IDS).toContain('pink');
	});

	it('is reproducible per seed and differs between seeds', () => {
		const noise = [defaultNoiseComponent('pink'), defaultNoiseComponent('gaps')];
		const a = simulateSignal(base({ noise }, { seed: 5 })).values;
		expect(simulateSignal(base({ noise }, { seed: 5 })).values).toEqual(a);
		expect(simulateSignal(base({ noise }, { seed: 6 })).values).not.toEqual(a);
	});

	it('components stack: two together are the sum of their effects', () => {
		const both = simulateSignal(
			base({
				waveform: 'sine',
				noise: [
					{ type: 'trend', slopePerDay: 10 },
					{ type: 'spikes', ratePerDay: 4, amplitude: 500 }
				]
			})
		).values;
		const spikesOnly = simulateSignal(
			base({ waveform: 'sine', noise: [{ type: 'spikes', ratePerDay: 4, amplitude: 500 }] })
		).values;
		both.forEach((v, i) => expect(v).toBeCloseTo(spikesOnly[i] + (10 * i * 0.25) / 24, 9));
	});
});

describe('noise classes have the statistics they claim', () => {
	const long = { samplingPeriod_hours: 0.1 }; // 2400 samples

	it('gaussian: mean 0, the stated SD, no autocorrelation', () => {
		const e = noiseOf({ type: 'gaussian', mode: 'add', sd: 7 }, long);
		expect(Math.abs(mean(e))).toBeLessThan(0.5);
		expect(sd(e)).toBeGreaterThan(6.5);
		expect(sd(e)).toBeLessThan(7.5);
		expect(Math.abs(lag1(e))).toBeLessThan(0.08);
	});

	it('gaussian multiply is proportional to the signal', () => {
		const noisy = simulateSignal(
			base({ waveform: 'sine', noise: [{ type: 'gaussian', mode: 'multiply', sd: 0.1 }] }, long)
		).values;
		const clean = simulateSignal(base({ waveform: 'sine', noise: [] }, long)).values;
		const rel = noisy.map((v, i) => v / clean[i] - 1);
		expect(sd(rel)).toBeGreaterThan(0.09);
		expect(sd(rel)).toBeLessThan(0.11);
	});

	it('uniform: between 0 and the amplitude', () => {
		const e = noiseOf({ type: 'uniform', mode: 'add', amplitude: 4 }, long);
		expect(Math.min(...e)).toBeGreaterThanOrEqual(-1e-9);
		expect(Math.max(...e)).toBeLessThan(4);
		expect(mean(e)).toBeGreaterThan(1.8);
		expect(mean(e)).toBeLessThan(2.2);
	});

	it('ar1: the stated SD and lag-one correlation exp(-dt / tau)', () => {
		const e = noiseOf({ type: 'ar1', sd: 5, tau_hours: 0.5 }, long);
		expect(sd(e)).toBeGreaterThan(4);
		expect(sd(e)).toBeLessThan(6);
		const expected = Math.exp(-0.1 / 0.5);
		expect(Math.abs(lag1(e) - expected)).toBeLessThan(0.05);
	});

	it('pink: the stated SD (within sampling error) and long memory', () => {
		const sds = [];
		for (let seed = 1; seed <= 30; seed++)
			sds.push(sd(noiseOf({ type: 'pink', sd: 5 }, { ...long, seed })));
		// A single realisation's SD varies (the slow terms barely average out), so check the
		// root-mean-square across seeds, which estimates the process SD.
		const rms = Math.sqrt(mean(sds.map((s) => s * s)));
		expect(rms).toBeGreaterThan(3.5);
		expect(rms).toBeLessThan(5.5);
		expect(lag1(noiseOf({ type: 'pink', sd: 5 }, long))).toBeGreaterThan(0.5);
	});

	it('random walk: starts at 0 and gains the stated SD per hour', () => {
		const ends = [];
		for (let seed = 1; seed <= 200; seed++) {
			const e = noiseOf({ type: 'randomwalk', sd: 2 }, { seed, samplingPeriod_hours: 1 });
			expect(e[0]).toBe(0);
			ends.push(e[100]); // after 100 h: SD 2 * sqrt(100) = 20
		}
		expect(sd(ends)).toBeGreaterThan(16);
		expect(sd(ends)).toBeLessThan(24);
	});

	it('trend: slope per day from the start of the simulation, across sections', () => {
		const section = {
			duration_hours: 48,
			rhythmPeriod_hours: 24,
			rhythmAmplitude: 1, // flat at 1
			waveform: 'sine',
			noise: [{ type: 'trend', slopePerDay: 12 }]
		};
		const { values } = simulateSignal({
			startTime: 0,
			seed: 1,
			samplingPeriod_hours: 1,
			sections: [section, section]
		});
		expect(values[0]).toBeCloseTo(1, 12);
		expect(values[24]).toBeCloseTo(13, 12);
		expect(values[72]).toBeCloseTo(37, 12); // second section carries on, no reset
	});

	it('poisson: non-negative integers with mean and variance near the signal', () => {
		for (const level of [4, 400]) {
			// rhythmAmplitude = level on a square wave that is always active
			const { values } = simulateSignal(
				base(
					{
						rhythmAmplitude: level,
						alphaFraction: 0.99,
						rhythmPeriod_hours: 1e9,
						noise: [{ type: 'poisson' }]
					},
					long
				)
			);
			expect(values.every((v) => Number.isInteger(v) && v >= 0)).toBe(true);
			expect(Math.abs(mean(values) - level)).toBeLessThan(level * 0.05 + 0.2);
			const variance = sd(values) ** 2;
			expect(variance).toBeGreaterThan(level * 0.8);
			expect(variance).toBeLessThan(level * 1.2);
		}
	});

	it('spikes: the stated rate, each of the stated height', () => {
		const e = noiseOf({ type: 'spikes', ratePerDay: 6, amplitude: -50 }, long);
		const hits = e.filter((v) => Math.abs(v) > 1e-9);
		hits.forEach((v) => expect(v).toBeCloseTo(-50, 9));
		expect(hits.length).toBeGreaterThan(35); // 10 days x 6 = 60 expected
		expect(hits.length).toBeLessThan(90);
	});

	it('gaps: missing runs at the stated rate and mean duration', () => {
		let starts = 0;
		let missing = 0;
		const runs = 100;
		for (let k = 0; k < runs; k++) {
			const seed = 5 + k * 104729; // well apart: neighbouring small seeds start alike
			const { values } = simulateSignal(
				base({ noise: [{ type: 'gaps', ratePerDay: 1, duration_hours: 2 }] }, { ...long, seed })
			);
			values.forEach((v, i) => {
				if (v === null) {
					missing++;
					if (i === 0 || values[i - 1] !== null) starts++;
				}
			});
		}
		// 1000 days in all. A gap cannot start inside a gap, so slightly under one a day.
		expect(starts / (runs * 10)).toBeGreaterThan(0.85);
		expect(starts / (runs * 10)).toBeLessThan(1.05);
		const meanHours = (missing / starts) * 0.1;
		expect(meanHours).toBeGreaterThan(1.8);
		expect(meanHours).toBeLessThan(2.3);
	});

	it('a gap stays missing whatever follows it in the list', () => {
		const { values } = simulateSignal(
			base({
				noise: [
					{ type: 'gaps', ratePerDay: 2, duration_hours: 3 },
					{ type: 'gaussian', mode: 'add', sd: 1 },
					{ type: 'poisson' }
				]
			})
		);
		expect(values.some((v) => v === null)).toBe(true);
		expect(values.every((v) => v === null || Number.isFinite(v))).toBe(true);
	});
});
