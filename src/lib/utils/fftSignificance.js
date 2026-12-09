// @ts-check
import { fftAnyLength } from './fft.js';
import { lag1Autocorrelation, ar1Spectrum, SHORT_SERIES_N } from './redNoise.js';

/**
 * Significance of the FFT spectrum's peak: Fisher's g test against white noise, and an
 * AR(1) red-noise background (the default for a new FFT series and Rhythmicity Analysis node;
 * a saved one that stored no background is read as white, as it was computed then).
 *
 * ── White noise: Fisher's g ────────────────────────────────────────────────────────────────
 * Fisher RA. Tests of significance in harmonic analysis. Proc R Soc Lond A 1929;125:54-59.
 * For the periodogram ordinates I_k at the Fourier frequencies k / (N dt), k = 1 .. m,
 *     g = max_k I_k / sum_k I_k
 * and under Gaussian white noise
 *     P(g > x) = sum_{j=1}^{floor(1/x)} (-1)^(j-1) C(m, j) (1 - j x)^(m-1).
 * Choices made here (and mirrored in the Python and R ports):
 *   - m = floor((N - 1) / 2): frequency 0 (the removed mean) and, for even N, the Nyquist
 *     frequency are left out. Both ordinates have one degree of freedom, not two, so they do
 *     not follow the exponential law the formula assumes. GeneCycle 1.1.6's fisher.g.test
 *     (R; Wichert, Fokianos and Strimmer 2004, doi:10.1093/bioinformatics/btg364) does the
 *     same: an untapered, unpadded, demeaned periodogram at k = 1 .. floor(N/2) with the last
 *     ordinate dropped for even N. AnCiR's spectrum never drew the Nyquist bin.
 *   - The test runs on the record's OWN Fourier frequencies (the transform at its own length
 *     N, no zero padding). A finer frequency step zero-pads the PLOTTED spectrum, which only
 *     interpolates between these ordinates; their correlated in-between values are not part
 *     of the test.
 *   - It covers ALL m Fourier frequencies, whatever period range the plot shows: g's null
 *     distribution is the maximum over all of them, so the p-value is family-wise over all m.
 *     The largest ordinate may lie outside the shown range; the report says so.
 *   - No taper (window) is applied: AnCiR's FFT uses none. A taper correlates neighbouring
 *     ordinates and changes the null distribution, so this test would not hold for one.
 *   - Only the mean is removed (as the spectrum does). Frequency 0 is excluded, so that does
 *     not matter; a trend that is not removed shows up as large low-frequency ordinates and
 *     can be the "largest peak" the test reports.
 *   - The ordinates of the plotted amplitude A_k = 2|X_k| / N are proportional to sqrt(I_k), so
 *     g is computed on A_k^2 and the threshold ordinate g_alpha * sum I_k is drawn in
 *     amplitude units as sqrt(g_alpha * sum_k A_k^2).
 * Numerics ({@link fisherGPValue}): each term is formed in log space, ln C(m, j) summed
 * incrementally as ln((m - j + 1) / j) (not as a difference of log-gammas: ln 5000! is 3.8e4, so
 * its rounding alone is ~1e-11 in absolute terms) and (1 - j g)^(m - 1) via log1p. With
 * lambda = m (1 - g)^(m-1) (the first term) the terms behave like lambda^j / j!: while lambda
 * is small the sum converges in a few terms and is exact to rounding, but for large lambda the
 * alternating terms (of size ~e^lambda) cancel and the rounding error grows. p is then within
 * about e^(-lambda) of 1. Measured against a 50-digit evaluation (mpmath, m = 200 to 20000),
 * the double-precision sum is within 7e-11 of the exact p up to lambda = 12 and within 3e-8 at
 * lambda = 18, while the independent-ordinates approximation
 *     p ~ 1 - (1 - (1 - g)^(m-1))^m
 * (first term identical to the exact one, evaluated with expm1/log1p) is within 1.3e-8 at
 * lambda = 18 and 2e-9 at 20, but off by up to 3e-2 at lambda = 1. So the exact sum is
 * used for lambda <= 18 and the approximation above, where p > 1 - 1e-8 anyway. Every p-value
 * that matters for a test (p < 0.5 needs lambda < 0.7) comes from the exact sum, accurate to
 * ~1e-15. (GeneCycle 1.1.6's fisher.g.test sums the same terms with lchoose and no switch;
 * it agrees to 1e-15 at small lambda and drifts by 6e-9 at m = 5000, g = 0.0012.)
 *
 * ── Red noise: AR(1) background ────────────────────────────────────────────────────────────
 * Torrence and Compo 1998 (see redNoise.js). lag-1 autocorrelation from the same gridded,
 * mean-removed series the spectrum is computed from (lag1Autocorrelation, detrend 'mean');
 * background scaled to that series' variance sigma^2 (divisor N); the confidence curve in
 * amplitude units is sqrt(4 sigma^2 / N * P(f dt) * (-ln a)) (Eq. 17 with 2 degrees of
 * freedom, the plotted frequencies never include 0 or Nyquist), and the peak's per-frequency
 * p = exp(-Pn / P) with Pn = A^2 N / (4 sigma^2). PER FREQUENCY: not corrected for the m
 * frequencies, so about a fraction a of pure red-noise ordinates cross the curve. A
 * non-positive lag-1 estimate falls back to white noise (alpha 0, a flat line) with a note.
 */

/** Significance level of the line and the tests, unless the user chooses another. */
export const FFT_SIGNIF_DEFAULT_ALPHA = 0.05;

// Past this first-term size the exact alternating sum cancels badly (see the header); p is
// then above 1 - 1e-8 and the approximation is the more accurate of the two.
const LAMBDA_APPROX = 18;

/** The independent-ordinates approximation 1 - (1 - (1 - g)^(m-1))^m. */
function fisherGApprox(g, m) {
	const q = Math.exp((m - 1) * Math.log1p(-g));
	return -Math.expm1(m * Math.log1p(-q));
}

/**
 * Exact p-value of Fisher's g statistic (P(G > g)) for m Fourier ordinates.
 * @param {number} g in [1/m, 1]
 * @param {number} m integer >= 2
 * @returns {number} NaN for invalid input
 */
export function fisherGPValue(g, m) {
	if (!Number.isFinite(g) || !Number.isInteger(m) || m < 2) return NaN;
	if (g <= 1 / m) return 1;
	if (g >= 1) return 0;
	const lnLambda = Math.log(m) + (m - 1) * Math.log1p(-g);
	if (lnLambda > Math.log(LAMBDA_APPROX)) return Math.min(1, fisherGApprox(g, m));
	const jMax = Math.min(m, Math.floor(1 / g));
	let sum = 0;
	let prev = Infinity;
	let lnC = 0;
	for (let j = 1; j <= jMax; j++) {
		const base = -j * g;
		if (!(base > -1)) break;
		lnC += Math.log((m - j + 1) / j);
		const term = Math.exp(lnC + (m - 1) * Math.log1p(base));
		sum += j % 2 === 1 ? term : -term;
		// Past the largest term they only shrink; stop once they no longer change the sum.
		if (term < prev && term <= 1e-17 * Math.abs(sum)) break;
		prev = term;
	}
	return Math.min(1, Math.max(0, sum));
}

/**
 * The critical value g_alpha with P(G > g_alpha) = alpha (bisection on the monotone p-value).
 * @param {number} alpha in (0, 1)
 * @param {number} m integer >= 2
 */
export function fisherGThreshold(alpha, m) {
	if (!(alpha > 0 && alpha < 1) || !Number.isInteger(m) || m < 2) return NaN;
	let lo = 1 / m;
	let hi = 1;
	for (let it = 0; it < 200 && hi - lo > 1e-15 * hi; it++) {
		const mid = (lo + hi) / 2;
		if (fisherGPValue(mid, m) > alpha) lo = mid;
		else hi = mid;
	}
	return (lo + hi) / 2;
}

/**
 * Amplitudes 2|X_k| / N at the record's own Fourier frequencies k = 1 .. floor((N-1)/2) of a
 * mean-removed, evenly spaced series (the unpadded spectrum computeFFT draws at its own length).
 * @param {ArrayLike<number>} y
 */
export function fourierAmplitudes(y) {
	const N = y.length;
	const re = new Float64Array(N);
	const im = new Float64Array(N);
	for (let i = 0; i < N; i++) re[i] = y[i];
	fftAnyLength(re, im);
	const out = [];
	for (let k = 1; 2 * k < N; k++) out.push((2 * Math.hypot(re[k], im[k])) / N);
	return out;
}

/**
 * Fisher's g (and optionally the AR(1) red-noise background) for a computeFFT result.
 *
 * @param {any} spec a computeFFT result (needs `grid`: the gridded, mean-removed series)
 * @param {{alpha?: number, background?: 'white'|'red', periodMin?: number|null,
 *          periodMax?: number|null}} [opts] `periodMin`/`periodMax` (hours) pick the peak the
 *          red-noise p is reported for (the plot's shown range); Fisher's g always covers all
 *          frequencies.
 * @returns {{ok: boolean, reason: string, n: number, m: number, alpha: number,
 *   background: string, notes: string[],
 *   fisher: null | {g: number, p: number, gThreshold: number, threshold: number, k: number,
 *     frequency: number, period: number, magnitude: number, inRange: boolean},
 *   red: null | {lag1: number, lag1Used: number, fallback: boolean, variance: number,
 *     k: number, frequency: number, period: number, magnitude: number, p: number,
 *     confidence: number, exceeds: boolean},
 *   line: number[]}} `line` is the drawn threshold in amplitude units on spec.frequencies:
 *   flat at fisher.threshold (white) or the AR(1) confidence curve (red).
 */
export function fftSignificance(spec, opts = {}) {
	const alpha = opts.alpha > 0 && opts.alpha < 1 ? opts.alpha : FFT_SIGNIF_DEFAULT_ALPHA;
	const background = opts.background === 'red' ? 'red' : 'white';
	const base = {
		ok: false,
		reason: '',
		n: 0,
		m: 0,
		alpha,
		background,
		notes: [],
		fisher: null,
		red: null,
		line: []
	};
	const y = spec?.grid?.y;
	const dt = spec?.grid?.dt;
	if (!y?.length || !(dt > 0)) return { ...base, reason: spec?.reason || 'no spectrum' };
	const N = y.length;
	const m = Math.floor((N - 1) / 2);
	base.n = N;
	base.m = m;
	if (m < 2)
		return { ...base, reason: 'too few samples for a significance test (need at least 5)' };
	if (spec.flat)
		return { ...base, reason: 'the series does not vary, so there is no peak to test' };

	// The record's own Fourier ordinates below Nyquist. Unpadded already when the plot drew no
	// finer step (the spectrum then also ends with the Nyquist term of an even N, not tested).
	const amps =
		spec.nTransform === N && spec.magnitudes?.length >= m
			? spec.magnitudes.slice(0, m)
			: fourierAmplitudes(y);
	const freqAt = (k) => k / (N * dt);

	let sumSq = 0;
	let kMax = 0;
	for (let i = 0; i < m; i++) {
		sumSq += amps[i] * amps[i];
		if (amps[i] > amps[kMax]) kMax = i;
	}
	if (!(sumSq > 0))
		return { ...base, reason: 'the series does not vary, so there is no peak to test' };
	const g = (amps[kMax] * amps[kMax]) / sumSq;
	const gThreshold = fisherGThreshold(alpha, m);
	const threshold = Math.sqrt(gThreshold * sumSq);
	const lo = opts.periodMin ?? 0;
	const hi = opts.periodMax ?? Infinity;
	const inRangeK = (i) => {
		const p = 1 / freqAt(i + 1);
		return p >= lo && p <= hi;
	};
	const fisher = {
		g,
		p: fisherGPValue(g, m),
		gThreshold,
		threshold,
		k: kMax + 1,
		frequency: freqAt(kMax + 1),
		period: 1 / freqAt(kMax + 1),
		magnitude: amps[kMax],
		inRange: inRangeK(kMax)
	};
	const notes = [];
	if (spec.nFilled > 0) {
		notes.push(
			`${spec.nFilled} missing sample${spec.nFilled > 1 ? 's were' : ' was'} filled by linear interpolation before the transform; the tests count them as data.`
		);
	}
	const freqs = spec.frequencies ?? [];
	let line = freqs.map(() => threshold);
	let red = null;
	if (background === 'red') {
		const lag1 = lag1Autocorrelation(y, { detrend: 'mean' });
		const fallback = !(lag1 > 0);
		const a1 = fallback ? 0 : lag1;
		if (fallback) {
			notes.push(
				Number.isFinite(lag1)
					? `The lag-1 autocorrelation is ${lag1.toFixed(2)} (not positive), so the red-noise background is white noise.`
					: 'The lag-1 autocorrelation could not be estimated, so the red-noise background is white noise.'
			);
		}
		if (N < SHORT_SERIES_N) {
			notes.push(
				`Only ${N} samples: the lag-1 autocorrelation is imprecise (standard error about ${(1 / Math.sqrt(N)).toFixed(2)}).`
			);
		}
		let ss = 0;
		for (const v of y) ss += v * v;
		const variance = ss / N;
		const factor = -Math.log(alpha);
		const ampScale = (4 * variance) / N;
		line = freqs.map((f) => Math.sqrt(ampScale * ar1Spectrum(a1, f * dt) * factor));
		// The peak the plot reports: the largest ordinate in the shown range (all, if none).
		let kr = -1;
		for (let i = 0; i < m; i++) if (inRangeK(i) && (kr < 0 || amps[i] > amps[kr])) kr = i;
		if (kr < 0) kr = kMax;
		const P = ar1Spectrum(a1, freqAt(kr + 1) * dt);
		const Pn = (amps[kr] * amps[kr]) / ampScale;
		const confidence = Math.sqrt(ampScale * P * factor);
		red = {
			lag1,
			lag1Used: a1,
			fallback,
			variance,
			k: kr + 1,
			frequency: freqAt(kr + 1),
			period: 1 / freqAt(kr + 1),
			magnitude: amps[kr],
			p: Math.exp(-Pn / P),
			confidence,
			exceeds: amps[kr] > confidence
		};
	}
	return { ...base, ok: true, notes, fisher, red, line };
}
