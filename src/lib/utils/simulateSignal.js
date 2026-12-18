// Pure generator behind the Simulate Data node: a rhythm (square or sine wave) per section,
// with any number of noise and artefact components stacked on top.
//
// Import-free apart from the seeded PRNG, so the node (SimulatedData.svelte), the MCP emitter
// (mcp/src/emit/generators.js) and tests all run this one implementation. The Python and R
// runtimes (tp_simulateddata in tools/ancir_runtime.py and .R) port it draw for draw from the
// same seeded minstd stream (C10); exports still bake the simulated values, so only the app's
// own numbers are ever analysed.
//
// Reproducibility: one minstd stream per simulation. Sections are generated in order; within a
// section each noise component draws its whole series in list order, then the components are
// applied to the clean rhythm sample by sample, top to bottom. A section holding the single
// legacy component (uniform noise) therefore draws exactly one uniform per sample in sample
// order, as every version before the noise list did, and reproduces those series bit for bit.

import minstd from '@stdlib/random-base-minstd-shuffle';

const MINSTD_MAX = 2147483646;

/** Coerce any user seed into minstd's valid range [1, 2147483646]. 0/NaN: a fixed seed. */
export function normalizeSeed(seed) {
	const n = Math.trunc(Number(seed));
	if (!Number.isFinite(n) || n === 0) return 12345;
	return ((((n - 1) % MINSTD_MAX) + MINSTD_MAX) % MINSTD_MAX) + 1;
}

// The active (high) share of each square-wave cycle: alpha / (alpha + rho) in the circadian
// sense, so 0.5 is LD 12:12 at 24 h and 1/3 a short-day LD 8:16. Clamped so a cycle always
// has some rest and some activity; missing or non-numeric is 0.5.
export const ALPHA_FRACTION_MIN = 0.01;
export const ALPHA_FRACTION_MAX = 0.99;
export function activeFraction(alphaFraction) {
	if (alphaFraction == null || alphaFraction === '') return 0.5;
	const a = Number(alphaFraction);
	if (!Number.isFinite(a)) return 0.5;
	return Math.min(ALPHA_FRACTION_MAX, Math.max(ALPHA_FRACTION_MIN, a));
}

/**
 * Waveforms. Both run between 1 (trough) and `rhythmAmplitude` (peak), so swapping the
 * waveform keeps the range. For the sine that is MESOR (A + 1) / 2 and cosinor amplitude
 * (A - 1) / 2, peaking a quarter period after the cycle start: the middle of the square
 * wave's active half at the default active fraction.
 */
export const WAVEFORMS = [
	{ id: 'square', label: 'Square wave' },
	{ id: 'sine', label: 'Sine wave' }
];
const WAVEFORM_IDS = new Set(WAVEFORMS.map((w) => w.id));
export function waveformOf(section) {
	return WAVEFORM_IDS.has(section?.waveform) ? section.waveform : 'square';
}

/**
 * Noise and artefact classes. `params` lists each class's fields with the default a new
 * component gets, and the label and limits the node shows. `mode` (uniform and Gaussian only)
 * is 'add' or 'multiply'.
 */
export const NOISE_TYPES = [
	{
		id: 'gaussian',
		label: 'White (Gaussian)',
		hint: 'Independent measurement error. Add: value + N(0, SD). Multiply: value x (1 + N(0, SD)), an error proportional to the signal.',
		modes: true,
		params: [{ key: 'sd', label: 'SD', def: 10, min: 0, step: 0.1 }]
	},
	{
		id: 'uniform',
		label: 'White (uniform)',
		hint: 'A uniform draw between 0 and the amplitude. Add: value + draw. Multiply: value x draw, the bursty activity-count look.',
		modes: true,
		params: [{ key: 'amplitude', label: 'Amplitude', def: 1, min: 0, step: 0.1 }]
	},
	{
		id: 'ar1',
		label: 'Red (autocorrelated, AR(1))',
		hint: 'Slowly wandering background that returns to zero, as in most physiological series. The correlation time sets how long an excursion lasts.',
		params: [
			{ key: 'sd', label: 'SD', def: 10, min: 0, step: 0.1 },
			{ key: 'tau_hours', label: 'Correlation time', def: 3, min: 0, step: 0.1, hours: true }
		]
	},
	{
		id: 'pink',
		label: 'Pink (1/f)',
		hint: 'Power falls as 1/frequency: fluctuations on every time scale, typical of heart rate, activity and many biological signals.',
		params: [{ key: 'sd', label: 'SD', def: 10, min: 0, step: 0.1 }]
	},
	{
		id: 'randomwalk',
		label: 'Random walk (baseline drift)',
		hint: 'A baseline that drifts without returning (Brownian). The SD is the drift accumulated over one hour.',
		params: [{ key: 'sd', label: 'SD per hour', def: 1, min: 0, step: 0.1 }]
	},
	{
		id: 'trend',
		label: 'Linear trend',
		hint: 'A steady rise or fall, counted from the start of the simulation (negative for a decay).',
		params: [{ key: 'slopePerDay', label: 'Slope per day', def: 5, step: 0.1 }]
	},
	{
		id: 'poisson',
		label: 'Counting (Poisson)',
		hint: 'Replaces each value with a Poisson count whose mean is that value, as for photon or movement counts. Scatter grows with the signal.',
		params: []
	},
	{
		id: 'spikes',
		label: 'Spikes (outliers)',
		hint: 'Isolated artefacts: single samples shifted by the height, at random times.',
		params: [
			{ key: 'ratePerDay', label: 'Spikes per day', def: 2, min: 0, step: 0.1 },
			{ key: 'amplitude', label: 'Height', def: 100, step: 1 }
		]
	},
	{
		id: 'gaps',
		label: 'Gaps (missing data)',
		hint: 'Runs of missing values at random times, as when a device is taken off. Durations are exponentially distributed around the mean.',
		params: [
			{ key: 'ratePerDay', label: 'Gaps per day', def: 0.5, min: 0, step: 0.1 },
			{ key: 'duration_hours', label: 'Mean duration', def: 2, min: 0, step: 0.1, hours: true }
		]
	}
];
const NOISE_BY_ID = new Map(NOISE_TYPES.map((t) => [t.id, t]));
export const NOISE_TYPE_IDS = NOISE_TYPES.map((t) => t.id);

/** A new component of the given class with its default parameters. */
export function defaultNoiseComponent(type = 'gaussian') {
	const spec = NOISE_BY_ID.get(type) ?? NOISE_BY_ID.get('gaussian');
	const c = { type: spec.id };
	if (spec.modes) c.mode = 'add';
	for (const p of spec.params) c[p.key] = p.def;
	return c;
}

/**
 * The noise list a section runs with. A section saved before the list existed carries
 * `noiseEnabled` / `noiseMode` / `noiseAmplitude`: one uniform component, or none.
 */
export function noiseComponentsOf(section) {
	if (Array.isArray(section?.noise)) return section.noise;
	if (!(section?.noiseEnabled ?? true)) return [];
	return [
		{
			type: 'uniform',
			mode: (section?.noiseMode ?? 'multiply') === 'multiply' ? 'multiply' : 'add',
			amplitude: section?.noiseAmplitude ?? 1
		}
	];
}

/** Error text for a noise list that names an unknown class, else null. */
export function noiseListError(noise) {
	if (noise == null) return null;
	if (!Array.isArray(noise)) return 'noise must be an array of components';
	for (const c of noise) {
		if (!c || !NOISE_BY_ID.has(c.type))
			return `unknown noise type "${c?.type}"; use one of ${NOISE_TYPE_IDS.join(', ')}`;
	}
	return null;
}

function num(v, fallback) {
	if (v == null || v === '') return fallback;
	const n = Number(v);
	return Number.isFinite(n) ? n : fallback;
}

/** Cap on the octave-spaced terms of the pink-noise sum (2^20 samples of 1/f range). */
const PINK_MAX_TERMS = 20;

/**
 * Draw one component's series for a section of n samples at step dt (hours).
 * Returns what the apply pass needs; value-dependent classes draw there instead.
 */
function drawComponent(c, n, dt, uniform, gaussian) {
	const out = new Array(n);
	switch (c.type) {
		case 'uniform': {
			const a = num(c.amplitude, 1);
			for (let i = 0; i < n; i++) out[i] = uniform() * a;
			return out;
		}
		case 'gaussian': {
			const sd = Math.abs(num(c.sd, 0));
			for (let i = 0; i < n; i++) out[i] = gaussian() * sd;
			return out;
		}
		case 'ar1': {
			// Stationary AR(1): lag-one correlation exp(-dt / tau), marginal SD `sd`.
			const sd = Math.abs(num(c.sd, 0));
			const tau = num(c.tau_hours, 0);
			const phi = tau > 0 ? Math.exp(-dt / tau) : 0;
			const innov = Math.sqrt(1 - phi * phi);
			let x = 0;
			for (let i = 0; i < n; i++) {
				x = i === 0 ? gaussian() : phi * x + innov * gaussian();
				out[i] = x * sd;
			}
			return out;
		}
		case 'pink': {
			// 1/f as a sum of AR(1) relaxations with octave-spaced correlation times
			// (2 dt, 4 dt, ... up to the section length), each of unit variance: equal power
			// per octave. Scaled so the sum has SD `sd`.
			const sd = Math.abs(num(c.sd, 0));
			const terms = Math.min(PINK_MAX_TERMS, Math.max(1, Math.ceil(Math.log2(Math.max(2, n)))));
			out.fill(0);
			for (let k = 1; k <= terms; k++) {
				const phi = Math.exp(-1 / Math.pow(2, k));
				const innov = Math.sqrt(1 - phi * phi);
				let x = 0;
				for (let i = 0; i < n; i++) {
					x = i === 0 ? gaussian() : phi * x + innov * gaussian();
					out[i] += x;
				}
			}
			const scale = sd / Math.sqrt(terms);
			for (let i = 0; i < n; i++) out[i] *= scale;
			return out;
		}
		case 'randomwalk': {
			// Brownian drift from 0: variance grows by sd^2 per hour.
			const stepSd = Math.abs(num(c.sd, 0)) * Math.sqrt(dt);
			let x = 0;
			for (let i = 0; i < n; i++) {
				if (i > 0) x += gaussian() * stepSd;
				out[i] = x;
			}
			return out;
		}
		case 'spikes': {
			const p = Math.min(1, (Math.max(0, num(c.ratePerDay, 0)) * dt) / 24);
			const a = num(c.amplitude, 0);
			for (let i = 0; i < n; i++) out[i] = uniform() < p ? a : 0;
			return out;
		}
		case 'gaps': {
			// true = missing. A gap starts with probability rate * dt / 24 per sample and lasts
			// an exponential time with the given mean (at least one sample).
			const p = Math.min(1, (Math.max(0, num(c.ratePerDay, 0)) * dt) / 24);
			const mean = Math.max(0, num(c.duration_hours, 0));
			let remaining = 0;
			for (let i = 0; i < n; i++) {
				if (remaining > 0) {
					out[i] = true;
					remaining--;
				} else if (uniform() < p) {
					const hours = -Math.log(1 - uniform()) * mean;
					remaining = Math.max(1, Math.ceil(hours / dt)) - 1;
					out[i] = true;
				} else {
					out[i] = false;
				}
			}
			return out;
		}
		default:
			return null; // trend and poisson need no series of their own
	}
}

/** One Poisson draw. Knuth's product method below 30, the rounded normal limit above. */
function poissonDraw(lambda, uniform, gaussian) {
	if (!(lambda > 0)) return 0;
	if (lambda < 30) {
		const limit = Math.exp(-lambda);
		let k = 0;
		let prod = uniform();
		while (prod > limit) {
			k++;
			prod *= uniform();
		}
		return k;
	}
	return Math.max(0, Math.round(lambda + Math.sqrt(lambda) * gaussian()));
}

/**
 * Simulate the series.
 *
 * @param {{startTime:*, seed:*, samplingPeriod_hours:*, sections:Array}} args
 * @param {{ nowMs?: () => number }} [opts] fallback clock for a missing/invalid start time
 * @returns {{ time: string[], values: (number|null)[] }} ISO times; null marks a missing value
 */
export function simulateSignal(args, opts = {}) {
	// A missing/invalid startTime would throw "Invalid time value" and a non-positive sampling
	// period would loop forever, so a bad node must fall back and skip rather than hang a load.
	const startMs = (() => {
		const t = new Date(args.startTime ?? NaN).getTime();
		return Number.isFinite(t) ? t : (opts.nowMs?.() ?? Date.now());
	})();
	const step = Number(args.samplingPeriod_hours) > 0 ? Number(args.samplingPeriod_hours) : null;

	const prng = minstd.factory({ seed: normalizeSeed(args.seed) });
	const uniform = () => prng.normalized(); // [0, 1)
	// Box-Muller, two uniforms per draw and no cached spare, so the stream is easy to follow.
	const gaussian = () => {
		const u1 = uniform();
		const u2 = uniform();
		return Math.sqrt(-2 * Math.log(1 - u1)) * Math.cos(2 * Math.PI * u2);
	};

	const time = [];
	const values = [];
	let currentTime = 0;

	for (const section of step && Array.isArray(args.sections) ? args.sections : []) {
		const duration = section.duration_hours;
		const period = section.rhythmPeriod_hours;
		const phase = section.rhythmPhase_hours || 0;
		const amplitude = section.rhythmAmplitude;
		const waveform = waveformOf(section);
		const activeUntil = period * activeFraction(section.alphaFraction);

		// Clean rhythm. The loop accumulates i exactly as every earlier version did, so sample
		// counts and times are unchanged.
		const offsets = [];
		const clean = [];
		for (let i = 0; i < duration; i += step) {
			offsets.push(i);
			const shifted = i + phase;
			if (waveform === 'sine') {
				clean.push(1 + (amplitude - 1) * (0.5 + 0.5 * Math.sin((2 * Math.PI * shifted) / period)));
			} else {
				// Active for exactly the first `alphaFraction` of each cycle. The within-cycle time
				// is JS's remainder, which keeps the dividend's sign: with a negative phase shift
				// the samples before t + phase reaches 0 read as active, as they always have.
				clean.push(shifted % period < activeUntil ? amplitude : 1);
			}
		}
		const n = clean.length;

		const components = noiseComponentsOf(section).filter((c) => c && NOISE_BY_ID.has(c.type));
		const series = components.map((c) => drawComponent(c, n, step, uniform, gaussian));

		for (let s = 0; s < n; s++) {
			let value = clean[s];
			for (let k = 0; k < components.length && value !== null; k++) {
				const c = components[k];
				const d = series[k];
				switch (c.type) {
					case 'uniform':
						value = c.mode === 'multiply' ? d[s] * value : value + d[s];
						break;
					case 'gaussian':
						value = c.mode === 'multiply' ? value * (1 + d[s]) : value + d[s];
						break;
					case 'ar1':
					case 'pink':
					case 'randomwalk':
					case 'spikes':
						value = value + d[s];
						break;
					case 'trend':
						value = value + (num(c.slopePerDay, 0) * (currentTime + offsets[s])) / 24;
						break;
					case 'poisson':
						value = poissonDraw(value, uniform, gaussian);
						break;
					case 'gaps':
						if (d[s]) value = null;
						break;
				}
			}
			time.push(new Date(startMs + (currentTime + offsets[s]) * 3600000).toISOString());
			values.push(value);
		}
		currentTime += duration;
	}

	return { time, values };
}
