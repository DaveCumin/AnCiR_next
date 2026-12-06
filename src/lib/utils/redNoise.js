// @ts-check
import quantile_chisq from '@stdlib/stats-base-dists-chisquare-quantile';
import { chisqSf } from './chisqSf.js';

/**
 * AR(1) red-noise background for spectral significance (shared helper).
 *
 * Reference: Torrence C, Compo GP. A practical guide to wavelet analysis. Bull Am Meteorol Soc
 * 1998;79:61-78, Section 4a. A first-order autoregressive (AR(1), "red noise") process
 * x_n = alpha * x_{n-1} + z_n with lag-1 autocorrelation alpha and Gaussian white noise z has
 * the normalised Fourier power spectrum (their Eq. 16)
 *
 *     P_k = (1 - alpha^2) / (1 + alpha^2 - 2 alpha cos(2 pi k / N)),   k = 0 .. N/2
 *
 * Written here in frequency form, P(f) = (1 - alpha^2) / (1 + alpha^2 - 2 alpha cos(2 pi f dt)),
 * which is Eq. 16 with k / N = f * dt (dt the sampling step, f in cycles per unit of dt). It is
 * the AR(1) spectral density divided by the process variance, so alpha = 0 gives P = 1 (white
 * noise) and the mean of P over the Fourier frequencies is close to 1.
 *
 * The power it describes is the VARIANCE-NORMALISED Fourier power
 *     Pn_k = |X_k|^2 / (N sigma^2),   X_k = sum_n y_n exp(-2 pi i k n / N)
 * sigma^2 the variance of the mean-removed series (divisor N). In this normalisation white
 * noise has expectation 1 at every frequency (as Torrence and Compo's Fig. 3 normalisation;
 * their N |x^_k|^2 / 2 sigma^2 uses x^_k = X_k / N and a different constant), and under the
 * AR(1) null each ordinate is distributed as (their Eq. 17, "(1/2) P_k chi2_2")
 *     Pn_k  ~  P_k * chi2_nu / nu,   nu = 2,
 * except at k = 0 and the Nyquist frequency, where X_k is real (no imaginary part), so nu = 1.
 * That last point is the standard periodogram result, not stated in Torrence and Compo
 * (redNoise.test.js checks the mean against simulated AR(1) noise). The (1 - a) confidence curve is
 *     P_k * chi2_nu(1 - a) / nu      (for nu = 2: P_k * (-ln a)),
 * and the per-frequency p-value of an observed ordinate is P(chi2_nu > nu * Pn_k / P_k).
 * These are PER-FREQUENCY statements: across many frequencies about a * (number of frequencies)
 * ordinates of pure red noise exceed the curve. Nothing here corrects for that.
 *
 * Converting to other plotted units (the caller's job; the factor is the plot's own):
 *   - FFT amplitude A_k = 2 |X_k| / N (AnCiR's FFT plot): Pn_k = A_k^2 N / (4 sigma^2), so the
 *     curve in amplitude is A = sqrt(4 sigma^2 * curve / N).
 *   - Classical Lomb-Scargle power (Scargle 1982, the 1/2 [(sum y cos)^2 / sum cos^2 +
 *     (sum y sin)^2 / sum sin^2] form) divided by the variance: on evenly spaced data at a
 *     Fourier frequency it equals |X_k|^2 / (N sigma^2), i.e. Pn itself, so the curve applies
 *     unscaled. Any other normalisation: scale the curve by the constant that maps Pn to the
 *     plotted power (check the caller's own definition; uneven sampling makes this approximate).
 *
 * Lag-1 estimator ({@link lag1Autocorrelation}): the sample autocorrelation at lag 1 with the
 * usual (biased, divisor-free ratio) normalisation
 *     r1 = sum_{i=1}^{n-1} d_i d_{i-1} / sum_{i=0}^{n-1} d_i^2,
 * d the detrended series (mean removed by default). This is the 'biased' ACF of
 * correlogram.js at lag one step (Box and Jenkins; what R's acf() reports) and the estimate
 * ar1Surrogate in surrogates.js already uses, so the Surrogate Test node's AR(1) null and this
 * background agree. Torrence and Compo also mention (alpha1 + sqrt(alpha2)) / 2 from the lag-1
 * and lag-2 autocorrelations for their Nino3 example; that variant is not used here.
 * The samples must be evenly spaced and consecutive (one value per grid step). Under no
 * autocorrelation the standard error of r1 is about 1 / sqrt(n) (Bartlett), so a short series
 * gives an imprecise alpha: {@link SHORT_SERIES_N} sets when a note says so.
 *
 * API (all pure, no Svelte):
 *   lag1Autocorrelation(values, { detrend: 'mean' | 'linear' | 'none' } = {}) -> number (NaN
 *       when fewer than 3 finite values or zero variance)
 *   ar1Spectrum(alpha, fdt) -> number            P(f) at f * dt = fdt (Eq. 16)
 *   ar1SpectrumArray(alpha, frequencies, dt) -> number[]
 *   redNoiseDof(fdt) -> 1 | 2                    1 at f = 0 and at Nyquist (fdt = 0.5), else 2
 *   redNoiseConfidenceFactor(level, dof = 2) -> number   chi2_dof(level) / dof
 *   redNoiseConfidence(alpha, frequencies, dt, { level = 0.95 } = {}) -> number[]
 *       the (level) confidence curve in variance-normalised power units, P(f) * chi2/dof
 *   redNoisePValue(normPower, alpha, fdt) -> number   per-frequency p, P(chi2_nu > nu Pn / P)
 *   redNoiseBackground(values, frequencies, dt, { level, detrend } = {}) -> {
 *       alpha, alphaRaw, variance, n, spectrum[], confidence[], level, fallback, notes[] }
 *       one call that estimates alpha from `values`, applies the alpha <= 0 fallback (white
 *       noise, alpha taken as 0, with a note) and returns both curves in variance-normalised
 *       power units on `frequencies`. Multiply by the caller's own scale to plot.
 *
 * Mirrored in tools/ancir_runtime.py and tools/ancir_runtime.R (red_noise_* functions).
 */

/** Below this many samples a note says the lag-1 estimate is imprecise (SE about 1/sqrt(n)). */
export const SHORT_SERIES_N = 30;

/**
 * Remove the mean (default), a least-squares line on the sample index, or nothing.
 * Non-finite entries stay NaN.
 * @param {number[]} y
 * @param {'mean'|'linear'|'none'} detrend
 */
function detrendSeries(y, detrend) {
	const idx = [];
	for (let i = 0; i < y.length; i++) if (Number.isFinite(y[i])) idx.push(i);
	const out = y.map((v) => (Number.isFinite(v) ? v : NaN));
	if (detrend === 'none' || idx.length === 0) return out;
	let mx = 0;
	let my = 0;
	for (const i of idx) {
		mx += i;
		my += y[i];
	}
	mx /= idx.length;
	my /= idx.length;
	let slope = 0;
	if (detrend === 'linear') {
		let sxx = 0;
		let sxy = 0;
		for (const i of idx) {
			sxx += (i - mx) * (i - mx);
			sxy += (i - mx) * (y[i] - my);
		}
		slope = sxx > 0 ? sxy / sxx : 0;
	}
	for (const i of idx) out[i] = y[i] - my - slope * (i - mx);
	return out;
}

/**
 * Lag-1 sample autocorrelation of an evenly spaced series (see the header for the estimator).
 * A pair with a non-finite member is left out of the numerator, a non-finite value out of the
 * denominator.
 * @param {ArrayLike<number|null>} values
 * @param {{detrend?: 'mean'|'linear'|'none'}} [opts]
 * @returns {number}
 */
export function lag1Autocorrelation(values, opts = {}) {
	const y = Array.from(values ?? [], (v) => (v == null ? NaN : Number(v)));
	let finite = 0;
	for (const v of y) if (Number.isFinite(v)) finite++;
	if (finite < 3) return NaN;
	const d = detrendSeries(y, opts.detrend ?? 'mean');
	let num = 0;
	let den = 0;
	for (let i = 0; i < d.length; i++) {
		if (!Number.isFinite(d[i])) continue;
		den += d[i] * d[i];
		if (i > 0 && Number.isFinite(d[i - 1])) num += d[i] * d[i - 1];
	}
	if (!(den > 0)) return NaN;
	return num / den;
}

/**
 * Torrence and Compo (1998) Eq. 16 at f * dt = fdt.
 * @param {number} alpha lag-1 autocorrelation, |alpha| < 1
 * @param {number} fdt frequency times sampling step (0 .. 0.5)
 */
export function ar1Spectrum(alpha, fdt) {
	if (!Number.isFinite(alpha) || !Number.isFinite(fdt)) return NaN;
	const a2 = alpha * alpha;
	return (1 - a2) / (1 + a2 - 2 * alpha * Math.cos(2 * Math.PI * fdt));
}

/**
 * @param {number} alpha
 * @param {ArrayLike<number>} frequencies cycles per unit of dt
 * @param {number} dt sampling step
 */
export function ar1SpectrumArray(alpha, frequencies, dt) {
	return Array.from(frequencies, (f) => ar1Spectrum(alpha, f * dt));
}

/**
 * Degrees of freedom of a Fourier ordinate: 2 (Torrence and Compo 1998, Eq. 17), except 1 at
 * zero frequency and at Nyquist, where the Fourier coefficient of a real series is real.
 * @param {number} fdt
 */
export function redNoiseDof(fdt) {
	const tol = 1e-9;
	return Math.abs(fdt) < tol || Math.abs(fdt - 0.5) < tol ? 1 : 2;
}

/**
 * chi2_dof(level) / dof: the factor that turns the background spectrum into its `level`
 * confidence curve (Torrence and Compo 1998, the 95% Fourier red-noise level of Sect. 4; their
 * Eq. 18 is the wavelet version).
 * For dof = 2 this is -ln(1 - level).
 * @param {number} level e.g. 0.95
 * @param {number} [dof=2]
 */
export function redNoiseConfidenceFactor(level, dof = 2) {
	if (!(level > 0 && level < 1)) return NaN;
	if (dof === 2) return -Math.log1p(-level);
	return quantile_chisq(level, dof) / dof;
}

/**
 * The `level` confidence curve of AR(1) noise, variance-normalised power units.
 * @param {number} alpha
 * @param {ArrayLike<number>} frequencies
 * @param {number} dt
 * @param {{level?: number}} [opts]
 */
export function redNoiseConfidence(alpha, frequencies, dt, opts = {}) {
	const level = opts.level ?? 0.95;
	return Array.from(frequencies, (f) => {
		const fdt = f * dt;
		return ar1Spectrum(alpha, fdt) * redNoiseConfidenceFactor(level, redNoiseDof(fdt));
	});
}

/**
 * Per-frequency p-value of a variance-normalised ordinate against AR(1) noise.
 * @param {number} normPower |X_k|^2 / (N sigma^2)
 * @param {number} alpha
 * @param {number} fdt
 */
export function redNoisePValue(normPower, alpha, fdt) {
	const P = ar1Spectrum(alpha, fdt);
	if (!(P > 0) || !Number.isFinite(normPower)) return NaN;
	const nu = redNoiseDof(fdt);
	if (nu === 2) return Math.exp(-normPower / P);
	return chisqSf((nu * normPower) / P, nu);
}

/**
 * Estimate alpha from `values` and return the AR(1) background and its confidence curve on
 * `frequencies`, in variance-normalised power units (see the header).
 *
 * alpha <= 0 (or not estimable) falls back to white noise: alpha is taken as 0, so the
 * background is flat at 1, and a note says so. `alphaRaw` keeps the estimate.
 *
 * @param {ArrayLike<number|null>} values evenly spaced, consecutive
 * @param {ArrayLike<number>} frequencies cycles per unit of dt
 * @param {number} dt
 * @param {{level?: number, detrend?: 'mean'|'linear'|'none'}} [opts]
 */
export function redNoiseBackground(values, frequencies, dt, opts = {}) {
	const level = opts.level ?? 0.95;
	const detrend = opts.detrend ?? 'mean';
	const y = Array.from(values ?? [], (v) => (v == null ? NaN : Number(v)));
	const d = detrendSeries(y, detrend);
	let n = 0;
	let ss = 0;
	for (const v of d) {
		if (Number.isFinite(v)) {
			n++;
			ss += v * v;
		}
	}
	const variance = n > 0 ? ss / n : NaN;
	const alphaRaw = lag1Autocorrelation(y, { detrend });
	const notes = [];
	let alpha = alphaRaw;
	let fallback = false;
	if (!(alphaRaw > 0)) {
		alpha = 0;
		fallback = true;
		notes.push(
			Number.isFinite(alphaRaw)
				? `The lag-1 autocorrelation is ${alphaRaw.toFixed(2)} (not positive), so the red-noise background falls back to white noise.`
				: 'The lag-1 autocorrelation could not be estimated, so the red-noise background falls back to white noise.'
		);
	}
	if (n > 0 && n < SHORT_SERIES_N) {
		notes.push(
			`Only ${n} samples: the lag-1 autocorrelation is imprecise (standard error about ${(1 / Math.sqrt(n)).toFixed(2)}).`
		);
	}
	const spectrum = ar1SpectrumArray(alpha, frequencies, dt);
	const confidence = redNoiseConfidence(alpha, frequencies, dt, { level });
	return { alpha, alphaRaw, variance, n, spectrum, confidence, level, fallback, notes };
}
