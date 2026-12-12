// @ts-nocheck
/**
 * Plateau models on data without plateaus (2026-12-13).
 *
 * The rectangular wave (rectwave.js) and the double logistic (doublelogistic.js) describe a
 * curve that sits at a low level, steps to a high level and steps back. Their A and M are the
 * two PLATEAU levels. On a smooth waveform the best fit never reaches them: the edges are so
 * gradual that the curve turns round first, and A and M can then take almost any value as
 * long as the visible part of the curve stays the same (see rectWaveCurve and
 * doubleLogisticCurve for the two mechanisms and the reproduction). Three consequences, all
 * handled here so the four places that report these fits (the Rectangular Wave, Double
 * Logistic and Fit Function nodes and Moving Analysis) and the Python and R ports agree:
 *
 *  1. The amplitude and level a node REPORTS are the fitted curve's own (`result.curve`),
 *     not A and M. For a fit that reaches its plateaus the two are the same number, so
 *     square-wave results are unchanged. The rectangular wave reports the curve's half
 *     peak-to-trough range and midline (what A and M are there); the double logistic its
 *     peak-to-trough height and lowest level (what its A, a step height, and its M, a rest
 *     level, are there). A and M stay available as model parameters.
 *  2. `curve.plateauFraction` is the fitted curve's peak-to-trough range as a fraction of the
 *     distance between the two plateaus (1 = both reached). It is 1 / (how many times A
 *     overstates the curve).
 *  3. A fit whose fraction is below PLATEAU_MIN_FRACTION warns.
 *
 * THE THRESHOLD, 0.9: the plateaus count as reached while A overstates the fitted curve by
 * at most 11%. Chosen from fits to 7 days of hourly data, level 1 to 11, period 24 h
 * (noise-free figures unless a signal-to-noise ratio is given; 20 noise seeds per cell):
 *   - square waves (and trapezoids with linear edges of 2 h), noise-free and at SNR 2 and 1:
 *     the rectangular wave's fraction is 1.000 in every fit, so it does not warn on
 *     rectangular data. The double logistic's is 1.000 too, except in the occasional poor
 *     fit at SNR 1;
 *   - trapezoids with 4 h edges: rectangular wave 0.986, double logistic 0.998 (no warning);
 *   - 6 h edges: rectangular wave 0.86, A 16% over (warns); double logistic 0.96 (no
 *     warning: two logistic edges do follow a slow ramp);
 *   - 9 h edges, a triangle and a sine: rectangular wave 0.01; double logistic 0.06, 0.04
 *     and 0.14 (all warn). In noise these fractions scatter upwards (medians of 0.1 to 0.4
 *     at SNR 2 and 1) and stay well below the threshold;
 *   - a noisy smooth series can still, now and then, be fitted by a curve that does reach
 *     its plateaus. That fit does not warn, and its reported amplitude is the curve's all
 *     the same.
 */
/** Warn when the fitted curve covers less than this fraction of the plateau-to-plateau range. */
export const PLATEAU_MIN_FRACTION = 0.9;

const pct = (f) => `${Math.max(0, Math.round(f * 100))}%`;
const fmt3 = (v) => (Number.isFinite(v) ? v.toFixed(3) : 'n/a');

/**
 * The amplitude and midline a rectangular-wave fit reports: the fitted curve's, or A and M for
 * a result without `curve` (none is produced by the engine; kept so a caller's own object
 * still reads).
 * @param {object|null} fr  a fitRectangularWave (or fitCurveModel 'rectangular') result
 */
export function rectWaveReported(fr) {
	return {
		amplitude: fr?.curve?.amplitude ?? fr?.parameters?.A ?? NaN,
		midline: fr?.curve?.midline ?? fr?.parameters?.M ?? NaN
	};
}

/**
 * The height (peak to trough) and baseline (lowest level) a double-logistic fit reports: the
 * fitted curve's, or A and M for a result without `curve`.
 * @param {object|null} fr  a fitDoubleLogistic (or fitCurveModel 'doublelogistic') result
 */
export function doubleLogisticReported(fr) {
	return {
		height: fr?.curve?.height ?? fr?.parameters?.A ?? NaN,
		baseline: fr?.curve?.min ?? fr?.parameters?.M ?? NaN
	};
}

/**
 * rectWaveCurve's plateauFraction from the sharpness and duty cycle alone (it does not depend
 * on A or M), for callers that hold only those (Moving Analysis's per-window columns).
 */
export function rectWavePlateauFraction(kappa, dutyCycle) {
	const c = Math.cos(Math.PI * dutyCycle);
	return (Math.tanh(kappa * (1 - c)) + Math.tanh(kappa * (1 + c))) / 2;
}

const BOUND_WORDS = {
	kappa: 'the sharpness κ is at its lower bound',
	dutyCycle: 'the duty cycle is at a bound',
	k1: 'the rise rate k1 is at its lower bound',
	k2: 'the fall rate k2 is at its lower bound'
};

/**
 * One plain-language warning per series whose fitted curve does not reach its plateaus.
 * @param {{label: string, result: object|null}[]} entries  `result` a fit result with `curve`
 * @param {{model: 'rectangular'|'doublelogistic'}} opts
 * @returns {string[]}
 */
export function plateauWarnings(entries, { model } = {}) {
	const out = [];
	const rect = model === 'rectangular';
	for (const e of entries ?? []) {
		const curve = e?.result?.curve;
		const f = curve?.plateauFraction;
		if (!Number.isFinite(f) || f >= PLATEAU_MIN_FRACTION) continue;
		const bounds = (e.result.diagnostics?.paramsAtBound ?? [])
			.map((k) => BOUND_WORDS[k])
			.filter(Boolean);
		const why = [
			`its peak-to-trough range is ${pct(f)} of the distance between them`,
			...bounds
		].join('; ');
		const tail = rect
			? `so the data are not rectangular. The plateau parameters (A, M), the sharpness and the duty cycle, and so the onset and offset, are not identifiable; read the amplitude and midline of the fitted curve (${fmt3(curve.amplitude)} and ${fmt3(curve.midline)}).`
			: `so the data are not plateau-shaped. The plateau parameters (A, M), the duty cycle and the onset and offset are not identifiable; read the height and baseline of the fitted curve (${fmt3(curve.height)} and ${fmt3(curve.min)}).`;
		out.push(`${e.label}: the fitted curve does not reach its plateaus (${why}), ${tail}`);
	}
	return out;
}

/**
 * Moving Analysis, rectangular-wave fit: one sentence per series counting the windows whose
 * fitted curve does not reach its plateaus, or null when none. `stats` is one series'
 * per-window stat arrays (computeMovingWindows: kappa, duty_cycle, r2).
 * @param {object} stats
 * @param {{label?: string}} [opts]
 * @returns {string|null}
 */
export function rollingRectWavePlateauWarning(stats, { label = '' } = {}) {
	const r2 = stats?.r2 ?? [];
	let fitted = 0;
	let missed = 0;
	for (let w = 0; w < r2.length; w++) {
		const f = rectWavePlateauFraction(stats.kappa?.[w], stats.duty_cycle?.[w]);
		if (!Number.isFinite(r2[w]) || !Number.isFinite(f)) continue;
		fitted++;
		if (f < PLATEAU_MIN_FRACTION) missed++;
	}
	if (!missed) return null;
	return `${label ? `${label}: ` : ''}in ${missed} of ${fitted} fitted windows the fitted curve does not reach its plateaus, so the data there are not rectangular; the duty cycle and sharpness of those windows are not identifiable. The amplitude and midline are those of the fitted curve in every window.`;
}
