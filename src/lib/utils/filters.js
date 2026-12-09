// @ts-nocheck
/**
 * FFT-based frequency-domain filtering of a uniformly-sampled real series.
 *
 * This module is self-contained: `computeFFT` in `fft.js` only produces a
 * magnitude spectrum (no inverse transform), so we implement our own in-place
 * iterative radix-2 Cooley-Tukey FFT with a matching inverse here.
 *
 * TRANSFORM LENGTH (`opts.length`). The span from the first to the last valid value is
 * transformed in one of three ways:
 *   - 'mirror': the record followed by its mirror image (length 2n, fft.js fftAnyLength), so
 *     the signal the transform sees runs on smoothly past both ends of the record. The default
 *     for a new Frequency Filter node.
 *   - 'exact': the record at its own length. Every bin is a whole number of cycles over the
 *     record, but the transform treats the record as one period of a periodic signal, so a
 *     record whose end does not meet its start (a rhythm over a non-whole number of cycles)
 *     rings at both ends.
 *   - 'pad': zero-padded up to the next power of two, filtered, inverted and truncated back
 *     to the original length. The only method before 2026-12, and what a node saved without a
 *     `length` uses, so saved sessions give the same values. The padding puts a run of zeros
 *     (the mean, once it is removed) after the record, and the filter smears that step back
 *     into the data.
 * Low-pass at 8 h of a noisy 24 h rhythm (filters.test.js 'transform length'), error in the
 * first and last tenth of the record: 'exact' is best on whole days but 2.5 times 'mirror' on
 * 12.5 days; 'mirror' is within a quarter of the best on every record tried; 'pad' has nearly
 * eight times the error of the best when the length is far from a power of two.
 *
 * Cutoffs are expressed in **normalized frequency**: a fraction of the Nyquist
 * frequency in the range 0..1, where 0 is DC and 1 is Nyquist. For a padded
 * transform of length M, DFT bin k maps to normalized frequency
 * `2 * min(k, M - k) / M` (folding the negative-frequency half onto the
 * positive one).
 */
import { isInvalidValue } from './stats.js';
import { fftAnyLength } from './fft.js';

/** fftFilter's transform lengths (TRANSFORM LENGTH above); 'pad' is the saved-session rule. */
export const FILTER_LENGTHS = ['mirror', 'exact', 'pad'];

/** Next power of two >= n (>= 1). Uses integer shifts to avoid log2 rounding. */
export function nextPow2(n) {
	if (n <= 1) return 1;
	let p = 1;
	while (p < n) p <<= 1;
	return p;
}

/**
 * In-place iterative radix-2 FFT over parallel real/imag arrays.
 * `re.length` must be a power of two. Inverse divides by n.
 * @param {number[]} re
 * @param {number[]} im
 * @param {boolean} inverse
 */
export function fftInPlace(re, im, inverse = false) {
	const n = re.length;
	if (n <= 1) return;

	// Bit-reversal permutation.
	for (let i = 1, j = 0; i < n; i++) {
		let bit = n >> 1;
		for (; j & bit; bit >>= 1) j ^= bit;
		j ^= bit;
		if (i < j) {
			const tr = re[i];
			re[i] = re[j];
			re[j] = tr;
			const ti = im[i];
			im[i] = im[j];
			im[j] = ti;
		}
	}

	for (let len = 2; len <= n; len <<= 1) {
		const ang = ((inverse ? 2 : -2) * Math.PI) / len;
		const wr = Math.cos(ang);
		const wi = Math.sin(ang);
		const half = len >> 1;
		for (let i = 0; i < n; i += len) {
			let cwr = 1;
			let cwi = 0;
			for (let k = 0; k < half; k++) {
				const a = i + k;
				const b = a + half;
				const vr = re[b] * cwr - im[b] * cwi;
				const vi = re[b] * cwi + im[b] * cwr;
				re[b] = re[a] - vr;
				im[b] = im[a] - vi;
				re[a] += vr;
				im[a] += vi;
				const nwr = cwr * wr - cwi * wi;
				cwi = cwr * wi + cwi * wr;
				cwr = nwr;
			}
		}
	}

	if (inverse) {
		for (let i = 0; i < n; i++) {
			re[i] /= n;
			im[i] /= n;
		}
	}
}

// The house missing-value rule first: Number('') and Number(' ') are 0, which read a blank
// cell as a zero sample.
const isFiniteNum = (v) => !isInvalidValue(v) && Number.isFinite(Number(v));

/**
 * Whether DC (normalized frequency 0) is inside the passband for a filter type.
 */
function dcInBand(type, low, high) {
	if (type === 'high') return 0 >= low;
	if (type === 'band') return 0 >= low && 0 <= high;
	return 0 <= high; // 'low'
}

/**
 * Frequency-domain low/high/band-pass filter of a uniformly-sampled series.
 *
 * The series mean is subtracted before transforming (so the DC bin carries no
 * energy) and re-added afterwards only when DC lies inside the passband. This
 * keeps a high-pass filter zero-mean and a low/band-pass filter that includes
 * DC at the original offset.
 *
 * LEADING AND TRAILING BLANKS. Only the span from the first to the last valid value is
 * transformed (see TRANSFORM LENGTH); blanks before and after it
 * are `null` in the output and take no part. A column padded with blanks to the length of a
 * longer one (a wide CSV) is therefore filtered exactly as the same data without them. They
 * used to be filled with the mean and transformed, which changed the padded length and the
 * values of the real data (study 41, 2026-12-03: 65 of 78 bees' RS changed).
 *
 * INTERNAL GAPS. A missing entry between valid ones (null/undefined/NaN/±Infinity) is
 * substituted with the mean of the valid values for the transform, then re-emitted as `null`,
 * so downstream code still sees it as missing. The fill is flat, so a long gap pulls the
 * filtered values near it towards the mean; the filter assumes evenly sampled data.
 *
 * @param {Array<number|null>} y  Uniformly-sampled values.
 * @param {{ type?: 'low'|'high'|'band', low?: number, high?: number, length?: 'mirror'|'exact'|'pad' }} opts
 *        Normalized cutoffs (fraction of Nyquist, 0..1). `low` is the lower edge
 *        (high-pass / band-pass); `high` is the upper edge (low-pass / band-pass).
 *        `length`: see TRANSFORM LENGTH above; 'pad' when omitted (a saved node's rule).
 * @returns {Array<number|null>} Filtered series, same length as `y`.
 */
export function fftFilter(y, opts = {}) {
	const type = opts.type ?? 'low';
	const low = Number(opts.low ?? 0);
	const high = Number(opts.high ?? 1);
	const length = FILTER_LENGTHS.includes(opts.length) ? opts.length : 'pad';
	const n = y.length;
	if (n === 0) return [];

	const valid = new Array(n);
	const validVals = [];
	for (let i = 0; i < n; i++) {
		valid[i] = isFiniteNum(y[i]);
		if (valid[i]) validVals.push(Number(y[i]));
	}

	// Not enough signal to filter — return a numeric copy, preserving missing.
	if (validVals.length < 2) {
		return y.map((v) => (isFiniteNum(v) ? Number(v) : null));
	}

	let mean = 0;
	for (const v of validVals) mean += v;
	mean /= validVals.length;

	// The span from the first to the last valid value (see LEADING AND TRAILING BLANKS).
	const first = valid.indexOf(true);
	const last = valid.lastIndexOf(true);
	const span = last - first + 1;
	const M = length === 'mirror' ? 2 * span : length === 'exact' ? span : nextPow2(span);
	const re = new Float64Array(M);
	const im = new Float64Array(M);
	for (let i = 0; i < span; i++) {
		re[i] = (valid[first + i] ? Number(y[first + i]) : mean) - mean;
	}
	if (length === 'mirror') for (let i = 0; i < span; i++) re[M - 1 - i] = re[i];

	// fftAnyLength is the radix-2 transform itself on a power-of-two length.
	const transform = length === 'pad' ? fftInPlace : fftAnyLength;
	transform(re, im, false);

	for (let k = 0; k < M; k++) {
		const kk = Math.min(k, M - k);
		const normFreq = (2 * kk) / M;
		let keep;
		if (type === 'high') keep = normFreq >= low;
		else if (type === 'band') keep = normFreq >= low && normFreq <= high;
		else keep = normFreq <= high; // 'low'
		if (!keep) {
			re[k] = 0;
			im[k] = 0;
		}
	}

	transform(re, im, true);

	const addBack = dcInBand(type, low, high) ? mean : 0;
	const out = new Array(n);
	for (let i = 0; i < n; i++) {
		out[i] = valid[i] ? re[i - first] + addBack : null;
	}
	return out;
}
