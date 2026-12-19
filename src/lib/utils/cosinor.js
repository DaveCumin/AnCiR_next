// @ts-nocheck
import { KahanSum } from './numerics.js';
import quantile_t from '@stdlib/stats-base-dists-t-quantile';
import { pUpperFromF } from './fdist.js';
// The period range a free fit may use: in a pure module so the MCP Worker's draft normalizer
// can give a new node the same range (periodRangeDefaults.js).
import { resolvePeriodRange } from './periodRangeDefaults.js';

export { resolvePeriodRange };

// ─── Free-period search range ────────────────────────────────────────────────
//
// WHY THE FREE PERIOD IS BOUNDED
//
// The free-period cosinor is a nonlinear least-squares problem, and the period
// is the badly conditioned parameter: a trend, or a non-sinusoidal waveform
// whose power is split over harmonics, can lower the residual sum of squares
// further by stretching one cosine across the whole record than by fitting the
// rhythm. With no bound on the period the optimiser used to follow that slope
// until it hit its internal frequency clamp (ω = 0.001 rad/h, i.e. a 6,283 h
// "period"), with nothing on screen to say so. On real activity data that gave
// ≈6,275 h for a Drosophila group mean and ≈796 h for an intertidal isopod
// record whose periodogram peaks cleanly at 12.4 h.
//
// The fit is therefore restricted to a period range [minPeriod, maxPeriod]
// (the nodes expose it; FREE_PERIOD_DEFAULTS is the default), it STARTS from
// the best peaks of a least-squares periodogram inside that range, and it
// reports when the fitted period finishes on a bound or the optimiser runs out
// of iterations (`diagnostics`), so the node can say so instead of printing a
// number that is not a rhythm.

/** Default period range (h) for the Cosinor / Fit waveform model free-period fit. */
export const FREE_PERIOD_DEFAULTS = Object.freeze({ minPeriod: 1, maxPeriod: 48 });

// Periodogram used to seed the fit. Frequencies are spaced 1/(OVERSAMPLE·span)
// apart, which puts several grid points inside every peak's main lobe (width
// ≈ 1/span), capped so very long records stay affordable. Records longer than
// SCAN_MAX_POINTS are averaged into bins no wider than minPeriod/8 for the scan
// only (the fit itself always uses every point).
const SCAN_OVERSAMPLE = 4;
const SCAN_MIN_FREQS = 64;
const SCAN_MAX_FREQS = 5000;
const SCAN_MAX_POINTS = 10000;
const SCAN_PEAKS = 3;
// A fitted period within this relative distance of a bound counts as "on" it.
const BOUND_RTOL = 1e-6;
// Global search for N >= 2 (see "Global search" below): at most SCREEN_MAX_FREQS grid
// frequencies (so at most SCREEN_MAX_FREQS·(SCREEN_MAX_FREQS−1)/2 pairs are screened),
// SCREEN_STARTS screened start sets refined by the optimiser, and two of them must differ by
// more than SCREEN_SUPPRESS grid steps in some component.
const SCREEN_MAX_FREQS = 600;
const SCREEN_STARTS = 3;
const SCREEN_SUPPRESS = 2;
// A later start replaces the best so far only if its RSS is lower by more than this relative
// margin. Starts that reach the same minimum (possibly with the components in another order)
// differ by rounding only; the margin makes the earlier start win such ties in every port
// (JS, Python, R) instead of whichever rounding happens to favour.
const START_TIE_RTOL = 1e-9;

/**
 * Fits a model comprised of N cosine curves to data.
 * Model: O + Σ B_i·cos(ω_i·t + φ_i), with every period 2π/ω_i kept inside
 * [minPeriod, maxPeriod].
 *
 * @param {number[]} t - Time/input array
 * @param {number[]} x - Data/output array
 * @param {number} N - Number of cosine curves
 * @param {Object} options
 * @param {number} options.minPeriod       - Shortest allowed period (t units). Default: Nyquist.
 * @param {number} options.maxPeriod       - Longest allowed period (t units). Default: record span.
 * @param {number[]} options.initialGuess - Optional initial params [B1,w1,o1,...,BN,wN,oN,O]
 * @param {number} options.maxIterations   - Max LM iterations per start (default 10000)
 * @param {number} options.tolerance       - Relative convergence tolerance (default 1e-12)
 * @param {boolean} options.useMultiStart  - Try several starts (default true); false = the
 *   strongest-periodogram-peak start only
 * @param {boolean} options.globalSearch   - N >= 2: add the deterministic grid-screen starts
 *   (default true; false gives the periodogram-peak starts alone, for comparison)
 * @returns {Object|null} Fitting results, with `diagnostics` = { converged, iterations,
 *   atBound: ('min'|'max'|null)[] per curve, periodRange: [min, max] }; null when the
 *   period range is empty.
 */
export function fitCosineCurves(t, x, N, options = {}) {
	if (t.length !== x.length) {
		throw new Error('Arrays t and x must have the same length');
	}

	const {
		initialGuess = null,
		maxIterations = 10000,
		// Relative RSS improvement below which a step ends the fit. Near the optimum
		// the RSS gain is quadratic in the parameter error, so 1e-6 (the old default)
		// stopped with ~1e-3 relative error left in the period; 1e-12 is at the
		// floor of what a double RSS can resolve, and the damping ceiling ends the
		// fit if no step can improve it at all.
		tolerance = 1e-12,
		useMultiStart = true,
		globalSearch = true,
		minPeriod = null,
		maxPeriod = null
	} = options ?? {};

	if (initialGuess && initialGuess.length !== 3 * N + 1) {
		throw new Error(`Initial guess must have ${3 * N + 1} parameters`);
	}

	const range = resolvePeriodRange(t, minPeriod, maxPeriod);
	if (!range) return null;
	const wLo = (2 * Math.PI) / range.maxPeriod;
	const wHi = (2 * Math.PI) / range.minPeriod;

	let starts;
	if (initialGuess) {
		starts = [initialGuess];
	} else {
		const peaks = scanPeriodogram(t, x, range.minPeriod, range.maxPeriod, Math.max(SCAN_PEAKS, N));
		starts = buildStarts(t, x, N, peaks, wLo, wHi);
		if (!useMultiStart) starts = starts.slice(0, 1);
		else if (globalSearch && N >= 2) {
			const seeds = starts.map((p) => Array.from({ length: N }, (_, i) => p[3 * i + 1]));
			for (const ws of screenStarts(t, x, N, range.minPeriod, range.maxPeriod, seeds)) {
				starts.push(orderByAmplitude(linearInit(t, x, ws), N));
			}
		}
	}

	// Lowest RSS wins; the periodogram-peak starts come first, so the global search can only
	// lower (or keep) the RSS they reach. See START_TIE_RTOL for ties. The RSS compared (and
	// reported) is the one residualStats recomputes from each start's final residuals, never
	// the optimiser's running accumulator (see residualStats).
	let best = null;
	for (const start of starts) {
		const result = withResidualStats(
			fitWithInitialGuess(t, x, N, start, maxIterations, tolerance, wLo, wHi),
			x
		);
		if (!Number.isFinite(result.rss)) continue;
		if (!best || result.rss < best.rss * (1 - START_TIE_RTOL)) best = result;
	}
	if (!best) {
		// Every start went non-finite: return the first attempt so the caller's
		// non-finite check can report it, rather than a silent null.
		best = withResidualStats(
			fitWithInitialGuess(t, x, N, starts[0], maxIterations, tolerance, wLo, wHi),
			x
		);
	}
	best.diagnostics.periodRange = [range.minPeriod, range.maxPeriod];
	return best;
}

/**
 * Evaluate the fitted cosinor model at an array of x points.
 */
export function evaluateCosinorAtPoints(parameters, xPoints) {
	return xPoints.map((t) => {
		let result = parameters.A; // A is always 0 for free fits; kept for API compat
		for (const cosine of parameters.cosines) {
			result += cosine.amplitude * Math.cos(cosine.frequency * t + cosine.phase);
		}
		result += parameters.O;
		return result;
	});
}

// ─── A fit that ends on a bound: rhythm at the edge, or no rhythm? ──────────
//
// A period on a bound of the range has two very different causes. Either the data have no
// rhythm in the range and something else (a trend, red noise, a cycle far outside it) drags
// the period to the edge, or the data have a clear rhythm whose period sits at, or just past,
// that edge (the report behind this: a 1-day cycle on an x in days, R² 0.997, against a
// default lower limit of 1). Telling the second case "there is no clear rhythm" is wrong, so
// a fit on a bound counts as a rhythm AT THE EDGE only when:
//
//   1. R² >= EDGE_FIT_MIN_R2: the fitted cosine explains a large share of the variance;
//   2. the record holds >= EDGE_FIT_MIN_CYCLES cycles of the fitted period. A cosine
//      stretched across most of the record fits a trend with a HIGH R² (simulated linear and
//      saturating trends: median R² 0.95 to 0.97 on the upper bound), and one spanning about
//      two cycles fits a random walk's slow wander (R² 0.3 to 0.5);
//   3. on the lower bound, that bound is above the Nyquist period: at Nyquist there is no
//      shorter period to widen to, and a "rhythm" there is aliased.
//
// Simulation (a one-off script, summarised in the v80.1 notes), all fits on a bound: 445 real
// rhythms whose period was at or up to 10% past a limit (3 to 16 cycles, noise SD 0.05 to 1.5
// times the amplitude), against 1,006 non-rhythms (white noise, linear trends, random walks,
// with ranges ending well inside and outside the record). This rule called 281/445 rhythms
// "at the edge" (every miss had R² < 0.4: noise about as large as the rhythm) and 0/1,006
// non-rhythms. With R² >= 0.3 and 2 cycles, 32 random walks passed; R² alone passed most
// trends. A third test was tried and dropped: requiring the least-squares periodogram to peak
// inside a window reaching past the bound (power turning over at the limit, rather than still
// rising) rejected no case that the two tests above had not already rejected, here or in a
// targeted search of trend, two-rhythm, chirp and red-noise records.
export const EDGE_FIT_MIN_R2 = 0.4;
export const EDGE_FIT_MIN_CYCLES = 2.5;

/**
 * Whether a fit that ended on a bound of its period range describes a rhythm whose period
 * lies at or just beyond that bound (true), rather than no rhythm in the range (false).
 * Pure. False whenever x is missing.
 *
 * @param {object} o
 * @param {number[]} o.t           the x the fit used (hours for a time column)
 * @param {number} o.rSquared      the fit's R²
 * @param {number} o.period        the fitted period (on the bound)
 * @param {'min'|'max'} o.side     which bound
 */
export function boundFitIsStrong({ t, rSquared, period, side }) {
	if (!(Number(rSquared) >= EDGE_FIT_MIN_R2)) return false;
	if (!(period > 0) || (side !== 'min' && side !== 'max')) return false;
	const full = resolvePeriodRange(t, null, null);
	if (!full) return false;
	if (full.span / period < EDGE_FIT_MIN_CYCLES) return false;
	if (side === 'min' && period <= full.nyquist * (1 + 1e-9)) return false;
	return true;
}

/**
 * Plain-language warnings for free-period fits whose diagnostics show the
 * period estimate is not a free estimate: the period finished on a bound of the
 * allowed range, or the optimiser ran out of iterations. Pure; callers pass
 * `{ label, result, t? }` entries (result = a fitCosineCurves return value,
 * t = the x the fit used, which with R² tells a rhythm at the edge of the range
 * from no rhythm in it; see boundFitIsStrong).
 *
 * @param {Array<{label?: string, result: object, t?: number[]}>} entries
 * @param {string} [modelLabel]
 * @param {{unit?: string}} [opts]  the period's unit: 'h' (time x) or 'x units' (number x)
 */
export function freePeriodFitWarnings(
	entries,
	modelLabel = 'The free-period cosinor fit',
	{ unit = 'h' } = {}
) {
	const out = [];
	const fmt = (v) => (Math.abs(v) >= 100 ? v.toFixed(0) : String(Number(v.toPrecision(3))));
	for (const entry of entries ?? []) {
		const d = entry?.result?.diagnostics;
		if (!d) continue;
		const label = entry.label ? `${modelLabel} for ${entry.label}` : modelLabel;
		const [lo, hi] = d.periodRange ?? [NaN, NaN];
		const cosines = entry.result.parameters?.cosines ?? [];
		const r2 = entry.result.rSquared;
		(d.atBound ?? []).forEach((side, i) => {
			if (!side) return;
			const c = cosines[i];
			const period = c?.frequency ? (2 * Math.PI) / c.frequency : NaN;
			const which = cosines.length > 1 ? ` (curve ${i + 1})` : '';
			const limit = side === 'max' ? 'upper' : 'lower';
			const where = `${fmt(period)} ${unit}, range ${fmt(lo)} to ${fmt(hi)} ${unit}`;
			const strong = boundFitIsStrong({ t: entry.t, rSquared: r2, period, side });
			if (strong) {
				const cycles = (resolvePeriodRange(entry.t, null, null)?.span ?? NaN) / period;
				const widen = side === 'max' ? 'Raise the maximum period' : 'Lower the minimum period';
				out.push(
					`${label}${which} found its best period at the ${limit} limit of the period range: ${where}. The fit is good (R² ${Number(r2).toFixed(3)} over ${fmt(cycles)} cycles): the data have a rhythm, but the limit may be holding its period, and with it the acrophase. ${widen} to confirm the period.`
				);
				return;
			}
			out.push(
				`${label}${which} stopped at the ${limit} limit of the period range: ${where}. The data have no clear rhythm inside that range (a trend, or a longer or shorter cycle, is pulling the fit), so this period, amplitude and acrophase do not describe a rhythm. Widen the period range if a longer or shorter rhythm is plausible, remove the trend, or use a fixed period.`
			);
		});
		if (d.converged === false) {
			out.push(
				`${label} did not converge (${d.iterations} iterations), so the period, amplitude and acrophase may not be the best fit. Narrow the period range around the expected period, or use a fixed period.`
			);
		}
	}
	return out;
}

// ─── Starting values ─────────────────────────────────────────────────────────

/**
 * Least-squares ("floating-mean" / generalised Lomb-Scargle) periodogram on a
 * uniform frequency grid inside [minPeriod, maxPeriod]. For each frequency the
 * power is the variance explained by the best mean + cosine + sine fit at that
 * frequency, i.e. exactly the single-cosine fit the optimiser then refines, so
 * the highest peak is the best starting basin. Returns up to `nPeaks` local
 * maxima (range endpoints included), strongest first, as angular frequencies.
 */
export function scanPeriodogram(t, x, minPeriod, maxPeriod, nPeaks = SCAN_PEAKS) {
	const series = scanSeries(t, x, minPeriod);
	if (!series) return [];
	const { ts, xs, tMin, span } = series;
	const n = ts.length;
	let mean = 0;
	for (const v of xs) mean += v;
	mean /= n;

	const fLo = 1 / maxPeriod;
	const fHi = 1 / minPeriod;
	const nf = Math.min(
		SCAN_MAX_FREQS,
		Math.max(SCAN_MIN_FREQS, Math.ceil(SCAN_OVERSAMPLE * span * (fHi - fLo)) + 1)
	);
	const df = (fHi - fLo) / (nf - 1);

	// Accumulate the per-frequency sums point by point, stepping cos/sin across
	// the frequency grid by rotation (no trig in the inner loop).
	const Sc = new Float64Array(nf);
	const Ss = new Float64Array(nf);
	const Scc = new Float64Array(nf);
	const Sss = new Float64Array(nf);
	const Scs = new Float64Array(nf);
	const Syc = new Float64Array(nf);
	const Sys = new Float64Array(nf);
	for (let i = 0; i < n; i++) {
		const tau = ts[i] - tMin;
		const y = xs[i] - mean;
		const a0 = 2 * Math.PI * fLo * tau;
		const da = 2 * Math.PI * df * tau;
		let c = Math.cos(a0);
		let s = Math.sin(a0);
		const cd = Math.cos(da);
		const sd = Math.sin(da);
		for (let k = 0; k < nf; k++) {
			Sc[k] += c;
			Ss[k] += s;
			Scc[k] += c * c;
			Sss[k] += s * s;
			Scs[k] += c * s;
			Syc[k] += y * c;
			Sys[k] += y * s;
			const cn = c * cd - s * sd;
			s = s * cd + c * sd;
			c = cn;
		}
	}

	const power = new Float64Array(nf);
	for (let k = 0; k < nf; k++) {
		const C = Sc[k] / n;
		const S = Ss[k] / n;
		const CC = Scc[k] / n - C * C;
		const SS = Sss[k] / n - S * S;
		const CS = Scs[k] / n - C * S;
		const YC = Syc[k] / n;
		const YS = Sys[k] / n;
		const D = CC * SS - CS * CS;
		power[k] = D > 1e-12 ? (SS * YC * YC + CC * YS * YS - 2 * CS * YC * YS) / D : 0;
	}

	const peaks = [];
	for (let k = 0; k < nf; k++) {
		const left = k === 0 ? -Infinity : power[k - 1];
		const right = k === nf - 1 ? -Infinity : power[k + 1];
		if (power[k] >= left && power[k] > right) peaks.push(k);
	}
	peaks.sort((a, b) => power[b] - power[a] || a - b);
	return peaks.slice(0, nPeaks).map((k) => ({
		frequency: 2 * Math.PI * (fLo + k * df),
		period: 1 / (fLo + k * df),
		power: power[k]
	}));
}

/**
 * The finite (t, x) pairs a scan uses, with records longer than SCAN_MAX_POINTS averaged into
 * bins no wider than minPeriod/8 (for scans only: fits always use every point). Null when
 * fewer than 3 points or no span remain.
 */
function scanSeries(t, x, minPeriod) {
	let ts = [];
	let xs = [];
	for (let i = 0; i < t.length; i++) {
		if (Number.isFinite(t[i]) && Number.isFinite(x[i])) {
			ts.push(t[i]);
			xs.push(x[i]);
		}
	}
	if (ts.length < 3) return null;
	let tMin = Infinity;
	let tMax = -Infinity;
	for (const v of ts) {
		if (v < tMin) tMin = v;
		if (v > tMax) tMax = v;
	}
	const span = tMax - tMin;
	if (!(span > 0)) return null;

	if (ts.length > SCAN_MAX_POINTS) {
		const w = Math.min(span / SCAN_MAX_POINTS, minPeriod / 8);
		const nb = Math.floor(span / w) + 1;
		const st = new Float64Array(nb);
		const sx = new Float64Array(nb);
		const cnt = new Float64Array(nb);
		for (let i = 0; i < ts.length; i++) {
			const b = Math.min(nb - 1, Math.floor((ts[i] - tMin) / w));
			st[b] += ts[i];
			sx[b] += xs[i];
			cnt[b] += 1;
		}
		ts = [];
		xs = [];
		for (let b = 0; b < nb; b++) {
			if (cnt[b] > 0) {
				ts.push(st[b] / cnt[b]);
				xs.push(sx[b] / cnt[b]);
			}
		}
	}
	return { ts, xs, tMin, span };
}

// ─── Global search for N >= 2 ────────────────────────────────────────────────
//
// WHY THE PERIODOGRAM-PEAK STARTS ARE NOT ENOUGH
//
// The N-cosine fit is nonconvex in the periods. Started from the N highest periodogram peaks,
// it misses any component that has no peak of its own: one closer to a stronger component
// than the record's frequency resolution (1/span) sits inside that component's main lobe. On
// the Table II series of Refinetti, Cornelissen and Halberg (2007; 14 days hourly, 24.0 h
// plus a 24.8 h component at one fifth the amplitude, plus noise) the fit found both
// components in only 9.6% of 500 series and otherwise returned 24 h plus a spurious ~21 h
// component, although started at 24.0 and 24.8 h it reached a lower RSS (replication 04 of
// the comparative study).
//
// THE SEARCH (deterministic: no random numbers, so JS, Python and R choose the same starts)
//
// 1. Grid. nf frequencies evenly spaced over [1/maxPeriod, 1/minPeriod], step
//    1/(SCAN_OVERSAMPLE·span) (a quarter of the frequency resolution, i.e. a period step of
//    P²/(4·span)), with at least SCAN_MIN_FREQS and at most SCREEN_MAX_FREQS points. When the
//    cap binds (wide ranges on long records) the step is coarser than the resolution, and a
//    pair closer than about one step cannot be represented: narrow the period range for that.
// 2. Pair screen. With the frequencies fixed the model is linear in the offset and the
//    cos/sin coefficients, so the RSS of every grid pair (i < j) is a 5-parameter linear
//    least-squares fit. All of their normal equations come from per-frequency sums at the
//    grid, difference (d·df) and sum (2·fLo + m·df) frequencies, by the product-to-sum
//    identities, so each pair costs O(1) after an O(n·nf) pass; the explained variance is
//    solved by 2×2 blocks (Schur complement). Pairs are ranked by explained variance (ties
//    to the lower (i, j)).
// 3. Distinct starts. The SCREEN_STARTS best pairs, skipping any within SCREEN_SUPPRESS grid
//    steps (in both components) of one already taken, so the starts are separate basins.
// 4. N >= 3: each start pair is extended greedily, one component at a time: with the set so
//    far fixed, the grid frequency whose addition explains the most variance is added (a
//    linear solve per candidate from the same sums; ties to the lower index).
// 5. These starts are refined by the same nonlinear optimiser AFTER the periodogram-peak
//    starts, and the lowest RSS wins (START_TIE_RTOL), so the result can only improve. A
//    screened start within SCREEN_SUPPRESS steps, and within half the resolution 1/(2·span),
//    of a periodogram-peak start (every component, sorted) is skipped: it would repeat that
//    fit.
// Records longer than SCAN_MAX_POINTS are binned for the screen as for the periodogram.

/**
 * Starting frequency sets (rad per t unit) for an N-cosine fit from the pair screen, leaving
 * out any set whose sorted frequencies are each within min(SCREEN_SUPPRESS grid steps, half
 * the frequency resolution 1/(2·span)) of those of a set in `seeds` (the periodogram-peak
 * starts: refining it again would only repeat that fit). Each set is ordered by grid index (longest period first). Empty when the record is
 * too short to screen.
 */
function screenStarts(t, x, N, minPeriod, maxPeriod, seeds = []) {
	const series = scanSeries(t, x, minPeriod);
	if (!series) return [];
	const { ts, xs, tMin, span } = series;
	const n = ts.length;
	let mean = 0;
	for (const v of xs) mean += v;
	mean /= n;

	const fLo = 1 / maxPeriod;
	const fHi = 1 / minPeriod;
	const nf = Math.min(
		SCREEN_MAX_FREQS,
		Math.max(SCAN_MIN_FREQS, Math.ceil(SCAN_OVERSAMPLE * span * (fHi - fLo)) + 1)
	);
	if (nf < N) return [];
	const df = (fHi - fLo) / (nf - 1);
	const cov = gridCovariance(gridSums(ts, xs, tMin, mean, fLo, df, nf), n);

	// Pair screen: E[i·nf + j] = variance explained by the pair (i < j), −∞ when singular.
	const E = pairScreen(cov, nf);

	// Distinct starts: repeatedly the best pair not within SCREEN_SUPPRESS steps of one taken
	// (a scan in (i, j) order with a strict >, so ties go to the lower (i, j)).
	const chosen = [];
	while (chosen.length < SCREEN_STARTS) {
		let bi = -1;
		let bj = -1;
		let be = -Infinity;
		for (let i = 0; i < nf - 1; i++) {
			for (let j = i + 1; j < nf; j++) {
				const e = E[i * nf + j];
				if (!(e > be)) continue;
				let near = false;
				for (const [ci, cj] of chosen) {
					if (Math.abs(ci - i) <= SCREEN_SUPPRESS && Math.abs(cj - j) <= SCREEN_SUPPRESS) {
						near = true;
						break;
					}
				}
				if (near) continue;
				be = e;
				bi = i;
				bj = j;
			}
		}
		if (bi < 0) break;
		chosen.push([bi, bj]);
	}

	const out = [];
	for (const pair of chosen) {
		const idx = [...pair];
		while (idx.length < N) {
			let bestM = -1;
			let bestE = -Infinity;
			for (let m = 0; m < nf; m++) {
				if (idx.includes(m)) continue;
				const e = setExplained(cov, [...idx, m]);
				if (e !== null && e > bestE) {
					bestE = e;
					bestM = m;
				}
			}
			if (bestM < 0) break;
			idx.push(bestM);
		}
		if (idx.length < N) continue;
		const ws = idx.map((k) => 2 * Math.PI * (fLo + k * df));
		const sorted = [...ws].sort((p, q) => p - q);
		const tol = 2 * Math.PI * Math.min(SCREEN_SUPPRESS * df, 0.5 / span) * (1 + 1e-9);
		const repeat = seeds.some((seed) => {
			const ss = [...seed].sort((p, q) => p - q);
			return ss.every((w, k) => Math.abs(w - sorted[k]) <= tol);
		});
		if (!repeat) out.push(ws);
	}
	return out;
}

/**
 * Sums over the (binned) record at the screen's frequencies, τ = t − tMin, y = x − mean:
 *   C[k], S[k], YC[k], YS[k]  Σcos, Σsin, Σy·cos, Σy·sin at f_k = fLo + k·df   (k < nf)
 *   DC[d], DS[d]              Σcos, Σsin at d·df                               (d < nf)
 *   PC[m], PS[m]              Σcos, Σsin at 2·fLo + m·df                       (m < 2nf−1)
 * cos/sin are stepped across each grid by rotation, as in scanPeriodogram.
 */
function gridSums(ts, xs, tMin, mean, fLo, df, nf) {
	const C = new Float64Array(nf);
	const S = new Float64Array(nf);
	const YC = new Float64Array(nf);
	const YS = new Float64Array(nf);
	const DC = new Float64Array(nf);
	const DS = new Float64Array(nf);
	const np = 2 * nf - 1;
	const PC = new Float64Array(np);
	const PS = new Float64Array(np);
	for (let i = 0; i < ts.length; i++) {
		const tau = ts[i] - tMin;
		const y = xs[i] - mean;
		const da = 2 * Math.PI * df * tau;
		const cd = Math.cos(da);
		const sd = Math.sin(da);
		let c = Math.cos(2 * Math.PI * fLo * tau);
		let s = Math.sin(2 * Math.PI * fLo * tau);
		for (let k = 0; k < nf; k++) {
			C[k] += c;
			S[k] += s;
			YC[k] += y * c;
			YS[k] += y * s;
			const cn = c * cd - s * sd;
			s = s * cd + c * sd;
			c = cn;
		}
		c = 1;
		s = 0;
		for (let k = 0; k < nf; k++) {
			DC[k] += c;
			DS[k] += s;
			const cn = c * cd - s * sd;
			s = s * cd + c * sd;
			c = cn;
		}
		c = Math.cos(4 * Math.PI * fLo * tau);
		s = Math.sin(4 * Math.PI * fLo * tau);
		for (let k = 0; k < np; k++) {
			PC[k] += c;
			PS[k] += s;
			const cn = c * cd - s * sd;
			s = s * cd + c * sd;
			c = cn;
		}
	}
	return { C, S, YC, YS, DC, DS, PC, PS };
}

/**
 * Covariances (÷n) between the grid's cos/sin columns and with y, from gridSums by the
 * product-to-sum identities (a = 2π·f_i·τ, b = 2π·f_j·τ):
 *   cos a·cos b = ½[cos(a−b) + cos(a+b)]    sin a·sin b = ½[cos(a−b) − cos(a+b)]
 *   cos a·sin b = ½[sin(a+b) − sin(a−b)]
 */
function gridCovariance({ C, S, YC, YS, DC, DS, PC, PS }, n) {
	const scale = (arr) => arr.map((v) => v / n);
	const c = scale(C);
	const s = scale(S);
	const dc = scale(DC);
	const ds = scale(DS);
	const pc = scale(PC);
	const ps = scale(PS);
	const yc = scale(YC);
	const ys = scale(YS);
	const dS = (i, j) => (i >= j ? ds[i - j] : -ds[j - i]); // mean sin(2π(i−j)·df·τ)
	return {
		c,
		s,
		dc,
		ds,
		pc,
		ps,
		yc,
		ys,
		cc: (i, j) => 0.5 * (dc[Math.abs(i - j)] + pc[i + j]) - c[i] * c[j],
		ss: (i, j) => 0.5 * (dc[Math.abs(i - j)] - pc[i + j]) - s[i] * s[j],
		// cov(cos_i, sin_j)
		cs: (i, j) => 0.5 * (ps[i + j] - dS(i, j)) - c[i] * s[j]
	};
}

/**
 * Variance explained by every grid pair (i < j) with an offset, as a flat nf×nf array
 * (E[i·nf + j]; −∞ when singular or unused). For the pair it is v1ᵀA⁻¹v1 + rᵀS⁻¹r, where
 * A is i's 2×2 (cos, sin) covariance block, B the i×j cross block, S = D − BᵀA⁻¹B (D = j's
 * block), v1, v2 the covariances with y, and r = v2 − BᵀA⁻¹v1.
 */
function pairScreen(cov, nf) {
	const { c, s, dc, ds, pc, ps, yc, ys } = cov;
	const E = new Float64Array(nf * nf).fill(-Infinity);
	// Each frequency's own block: A = [[a, b], [b, d]].
	const A = new Float64Array(nf);
	const Bc = new Float64Array(nf);
	const D = new Float64Array(nf);
	for (let k = 0; k < nf; k++) {
		A[k] = 0.5 * (dc[0] + pc[2 * k]) - c[k] * c[k];
		Bc[k] = 0.5 * ps[2 * k] - c[k] * s[k];
		D[k] = 0.5 * (dc[0] - pc[2 * k]) - s[k] * s[k];
	}
	for (let i = 0; i < nf - 1; i++) {
		const a = A[i];
		const b = Bc[i];
		const d = D[i];
		const detA = a * d - b * b;
		if (!(detA > 1e-12)) continue;
		const u0 = (d * yc[i] - b * ys[i]) / detA;
		const u1 = (a * ys[i] - b * yc[i]) / detA;
		const p1 = yc[i] * u0 + ys[i] * u1;
		for (let j = i + 1; j < nf; j++) {
			const q = i + j;
			const m = j - i;
			// B = [[cov(c_i,c_j), cov(c_i,s_j)], [cov(s_i,c_j), cov(s_i,s_j)]]; i < j, so
			// mean sin(a_i − a_j) = −ds[m].
			const b00 = 0.5 * (dc[m] + pc[q]) - c[i] * c[j];
			const b01 = 0.5 * (ps[q] + ds[m]) - c[i] * s[j];
			const b10 = 0.5 * (ps[q] - ds[m]) - c[j] * s[i];
			const b11 = 0.5 * (dc[m] - pc[q]) - s[i] * s[j];
			const w00 = (d * b00 - b * b10) / detA;
			const w01 = (d * b01 - b * b11) / detA;
			const w10 = (a * b10 - b * b00) / detA;
			const w11 = (a * b11 - b * b01) / detA;
			const s00 = A[j] - (b00 * w00 + b10 * w10);
			const s01 = Bc[j] - (b00 * w01 + b10 * w11);
			const s11 = D[j] - (b01 * w01 + b11 * w11);
			const detS = s00 * s11 - s01 * s01;
			if (!(detS > 1e-12)) continue;
			const r0 = yc[j] - (b00 * u0 + b10 * u1);
			const r1 = ys[j] - (b01 * u0 + b11 * u1);
			E[i * nf + j] = p1 + (s11 * r0 * r0 - 2 * s01 * r0 * r1 + s00 * r1 * r1) / detS;
		}
	}
	return E;
}

/** Variance explained by a set of grid frequencies with an offset; null when singular. */
function setExplained(cov, idx) {
	const k = idx.length;
	const M = Array.from({ length: 2 * k }, () => new Array(2 * k).fill(0));
	const v = new Array(2 * k);
	for (let p = 0; p < k; p++) {
		const i = idx[p];
		v[2 * p] = cov.yc[i];
		v[2 * p + 1] = cov.ys[i];
		for (let q = 0; q < k; q++) {
			const j = idx[q];
			M[2 * p][2 * q] = cov.cc(i, j);
			M[2 * p][2 * q + 1] = cov.cs(i, j);
			M[2 * p + 1][2 * q] = cov.cs(j, i);
			M[2 * p + 1][2 * q + 1] = cov.ss(i, j);
		}
	}
	let sol;
	try {
		sol = solveLinearSystem(M, v);
	} catch {
		return null;
	}
	let e = 0;
	for (let p = 0; p < 2 * k; p++) e += v[p] * sol[p];
	return Number.isFinite(e) ? e : null;
}

/**
 * Reorders a start vector's components by amplitude, largest first (ties to the lower
 * frequency), so a screened start lists its components as the periodogram starts do
 * (strongest first).
 */
function orderByAmplitude(params, N) {
	const comps = [];
	for (let i = 0; i < N; i++) comps.push(params.slice(3 * i, 3 * i + 3));
	comps.sort((p, q) => q[0] - p[0] || p[1] - q[1]);
	return [...comps.flat(), params[3 * N]];
}

/**
 * Starting parameter vectors. With the frequencies fixed the model is linear in
 * (B·cos φ, B·sin φ) and the offset, so amplitude, phase and offset come from
 * an ordinary least-squares solve at the seed frequencies; the optimiser only
 * has to refine.
 *   N = 1: one start per periodogram peak.
 *   N > 1: the N strongest peaks together, then the strongest peak with its
 *          harmonics (2ω, 3ω, …) inside the range.
 */
function buildStarts(t, x, N, peaks, wLo, wHi) {
	const clampW = (w) => Math.min(wHi, Math.max(wLo, w));
	const fallback = clampW((2 * Math.PI) / 24);
	const top = peaks.length ? peaks.map((p) => p.frequency) : [fallback];
	const sets = [];
	if (N === 1) {
		for (const w of top) sets.push([w]);
	} else {
		const byPeaks = [];
		for (let i = 0; i < N; i++) byPeaks.push(i < top.length ? top[i] : clampW(top[0] * (i + 1)));
		sets.push(byPeaks);
		const harmonics = [];
		for (let i = 0; i < N; i++) harmonics.push(clampW(top[0] * (i + 1)));
		sets.push(harmonics);
	}
	return sets.map((ws) => linearInit(t, x, ws));
}

function linearInit(t, x, omegas) {
	const N = omegas.length;
	const p = 2 * N + 1;
	const XtX = Array.from({ length: p }, () => new Array(p).fill(0));
	const Xty = new Array(p).fill(0);
	let mean = 0;
	for (const v of x) mean += v;
	mean /= x.length;
	const row = new Array(p);
	for (let i = 0; i < t.length; i++) {
		row[0] = 1;
		for (let j = 0; j < N; j++) {
			row[2 * j + 1] = Math.cos(omegas[j] * t[i]);
			row[2 * j + 2] = Math.sin(omegas[j] * t[i]);
		}
		for (let a = 0; a < p; a++) {
			Xty[a] += row[a] * x[i];
			for (let b = a; b < p; b++) XtX[a][b] += row[a] * row[b];
		}
	}
	for (let a = 0; a < p; a++) for (let b = a + 1; b < p; b++) XtX[b][a] = XtX[a][b];
	let coef = null;
	try {
		coef = solveLinearSystem(XtX, Xty);
	} catch {
		coef = null;
	}
	const params = [];
	for (let j = 0; j < N; j++) {
		if (coef) {
			// a·cos ωt + b·sin ωt = B·cos(ωt + φ) with B = hypot(a, b), φ = atan2(−b, a)
			const a = coef[2 * j + 1];
			const b = coef[2 * j + 2];
			params.push(Math.hypot(a, b), omegas[j], Math.atan2(-b, a));
		} else {
			params.push(0, omegas[j], 0);
		}
	}
	params.push(coef ? coef[0] : mean);
	return params;
}

// ─── Core LM optimizer ───────────────────────────────────────────────────────

/**
 * Levenberg-Marquardt with step rejection, relative convergence and box bounds
 * on each angular frequency ([wLo, wHi]). A frequency sitting on a bound whose
 * descent direction points out of the range is held fixed for that step (a
 * simple active set), so the other parameters keep improving instead of the
 * step being clamped into a no-op.
 * Parameter layout: [B0, w0, o0,  B1, w1, o1,  …,  O]
 */
function fitWithInitialGuess(t, x, N, initialParams, maxIterations, tolerance, wLo, wHi) {
	const numParams = 3 * N + 1; // no redundant A term
	let params = [...initialParams];

	if (params.length !== numParams) {
		throw new Error(`Initial guess must have ${numParams} parameters`);
	}
	for (let i = 0; i < N; i++) {
		params[3 * i + 1] = Math.min(wHi, Math.max(wLo, params[3 * i + 1]));
	}

	let lambda = 0.01;
	let { JtJ, JtR, rss: currentRss } = computeNormalEquations(t, x, params, N);
	let converged = false;
	let iterations = 0;

	for (let iter = 0; iter < maxIterations; iter++) {
		iterations = iter + 1;
		// Frequencies pinned on a bound this step (descent would leave the range).
		// The Gauss-Newton move is −JtR (newParams = params − delta).
		const frozen = new Array(numParams).fill(false);
		for (let i = 0; i < N; i++) {
			const j = 3 * i + 1;
			const move = -JtR[j];
			if ((params[j] <= wLo && move < 0) || (params[j] >= wHi && move > 0)) frozen[j] = true;
		}
		// Damp diagonal: use JtJ[i][i] scaling (Marquardt's original scaling)
		const JtJ_d = JtJ.map((row, i) => {
			if (frozen[i]) return row.map((_, k) => (k === i ? 1 : 0));
			const r = row.map((v, k) => (frozen[k] ? 0 : v));
			r[i] += lambda * (row[i] > 0 ? row[i] : 1);
			return r;
		});
		const rhs = JtR.map((v, i) => (frozen[i] ? 0 : v));

		let delta;
		try {
			delta = solveLinearSystem(JtJ_d, rhs);
		} catch {
			lambda = Math.min(lambda * 10, 1e12);
			if (lambda >= 1e12) {
				converged = true; // no descent step exists at any damping
				break;
			}
			continue;
		}

		// Proposed new parameters, frequencies kept inside the period range.
		const newParams = params.map((p, i) => p - delta[i]);
		for (let i = 0; i < N; i++) {
			newParams[3 * i + 1] = Math.min(wHi, Math.max(wLo, newParams[3 * i + 1]));
		}

		const { JtJ: newJtJ, JtR: newJtR, rss: newRss } = computeNormalEquations(t, x, newParams, N);

		if (newRss < currentRss) {
			// Accept step — check relative improvement for convergence
			const relImprovement = (currentRss - newRss) / (currentRss + 1e-10);
			params = newParams;
			JtJ = newJtJ;
			JtR = newJtR;
			currentRss = newRss;
			lambda = Math.max(lambda / 3, 1e-10);
			if (relImprovement < tolerance) {
				converged = true;
				break;
			}
		} else {
			// Reject step — increase damping. At the damping ceiling no step
			// lowers the RSS: the fit is at a (constrained) minimum.
			lambda = Math.min(lambda * 10, 1e12);
			if (lambda >= 1e12) {
				converged = true;
				break;
			}
		}
	}

	// Canonical form: B ≥ 0 and φ in (−π, π]. B·cos(ωt + φ) = (−B)·cos(ωt + φ + π),
	// so the optimiser may return either sign; reporting one form keeps the
	// amplitude positive and the acrophase (−φ/ω) meaningful.
	for (let i = 0; i < N; i++) {
		if (params[3 * i] < 0) {
			params[3 * i] = -params[3 * i];
			params[3 * i + 2] += Math.PI;
		}
		params[3 * i + 2] = wrapPhase(params[3 * i + 2]);
	}

	// Final fit. rss, rmse and rSquared are NOT set here: withResidualStats derives them from
	// these residuals (see residualStats for why `currentRss` must not leave this function).
	const fitted = t.map((ti) => evaluateModel(ti, params, N));
	const residuals = t.map((ti, i) => x[i] - fitted[i]);

	const atBound = Array.from({ length: N }, (_, i) => {
		const w = params[3 * i + 1];
		if (Math.abs(w - wLo) <= BOUND_RTOL * wLo) return 'max'; // lowest frequency = longest period
		if (Math.abs(w - wHi) <= BOUND_RTOL * wHi) return 'min';
		return null;
	});
	const allFinite = params.every(Number.isFinite) && residuals.every(Number.isFinite);

	return {
		parameters: {
			A: 0, // kept for API compatibility with evaluateCosinorAtPoints
			cosines: Array.from({ length: N }, (_, i) => ({
				amplitude: params[3 * i],
				frequency: params[3 * i + 1],
				phase: params[3 * i + 2]
			})),
			O: params[params.length - 1]
		},
		fitted,
		residuals,
		diagnostics: { converged: converged && allFinite, iterations, atBound }
	};
}

/**
 * The fit statistics of a model, from its residuals alone: rss (compensated sum of squared
 * residuals), rmse = sqrt(rss / n) and R² = 1 - rss / SStot.
 *
 * Why not the optimiser's running RSS: under V8 Maglev on Node 24.12 (an OSR-compiled
 * fitWithInitialGuess with escape analysis; `--no-maglev`, `--no-maglev-osr`,
 * `--no-maglev-escape-analysis` and `--no-concurrent-recompilation` each make it go away) the
 * RSS returned with a fit could disagree with that fit's own residuals: 200,258 against 21,219
 * (R² 0.910 against 0.990) on the 2nd and 3rd of 40 identical fits, with identical parameters.
 * Start selection compares RSS, so a wrong value could also pick the wrong start. Deriving the
 * statistics here, outside the hot optimiser and from the residuals the caller sees, keeps
 * them consistent whatever the accumulator did. The Python and R ports also take rss from the
 * final residuals.
 *
 * @param {number[]} x          the data the model was fitted to
 * @param {number[]} residuals  x - fitted, same length
 * @returns {{rss:number, rmse:number, rSquared:number}}
 */
export function residualStats(x, residuals) {
	const rssAcc = new KahanSum();
	for (const r of residuals) rssAcc.add(r * r);
	const rss = rssAcc.value;
	const xMeanAcc = new KahanSum();
	for (const v of x) xMeanAcc.add(v);
	const xMean = xMeanAcc.value / x.length;
	const sstotAcc = new KahanSum();
	for (const v of x) sstotAcc.add((v - xMean) ** 2);
	return {
		rss,
		rmse: Math.sqrt(rss / residuals.length),
		rSquared: sstotAcc.value > 0 ? 1 - rss / sstotAcc.value : 0
	};
}

/** A fitWithInitialGuess result with rss, rmse and rSquared set from its residuals. */
function withResidualStats(result, x) {
	const { rss, rmse, rSquared } = residualStats(x, result.residuals);
	result.rmse = rmse;
	result.rSquared = rSquared;
	result.rss = rss;
	return result;
}

function wrapPhase(phi) {
	const twoPi = 2 * Math.PI;
	let p = phi % twoPi;
	if (p <= -Math.PI) p += twoPi;
	else if (p > Math.PI) p -= twoPi;
	return p;
}

// ─── Model evaluation ─────────────────────────────────────────────────────────

function evaluateModel(t, params, N) {
	// Layout: [B0, w0, o0, …, BN-1, wN-1, oN-1, O]
	let result = params[params.length - 1]; // O
	for (let i = 0; i < N; i++) {
		result += params[3 * i] * Math.cos(params[3 * i + 1] * t + params[3 * i + 2]);
	}
	return result;
}

// ─── Normal equations (JᵀJ and Jᵀr) in one pass ─────────────────────────────

/**
 * Accumulate JᵀJ and Jᵀr directly without materialising the full m×n Jacobian.
 * Dramatically reduces memory use for large datasets and improves cache locality.
 */
function computeNormalEquations(t, x, params, N) {
	const n = params.length; // 3N+1
	// Use flat arrays for JtJ for speed; symmetrise at the end
	const JtJ = Array.from({ length: n }, () => new Array(n).fill(0));
	const JtR = new Array(n).fill(0);
	let rss = 0;

	for (let i = 0; i < t.length; i++) {
		const ti = t[i];
		const predicted = evaluateModel(ti, params, N);
		const r = x[i] - predicted;
		rss += r * r;

		// Jacobian row: ∂residual/∂param_k  (residual = x - predicted)
		// ∂residual/∂B_j  = -cos(w_j·t + o_j)
		// ∂residual/∂w_j  =  B_j·t·sin(w_j·t + o_j)
		// ∂residual/∂o_j  =  B_j·sin(w_j·t + o_j)
		// ∂residual/∂O    = -1
		const jRow = new Array(n);
		for (let j = 0; j < N; j++) {
			const B = params[3 * j];
			const arg = params[3 * j + 1] * ti + params[3 * j + 2];
			const s = Math.sin(arg);
			const c = Math.cos(arg);
			jRow[3 * j] = -c;
			jRow[3 * j + 1] = B * ti * s;
			jRow[3 * j + 2] = B * s;
		}
		jRow[n - 1] = -1;

		// Accumulate upper triangle of JᵀJ and JᵀR
		for (let j = 0; j < n; j++) {
			JtR[j] += jRow[j] * r;
			for (let k = j; k < n; k++) {
				JtJ[j][k] += jRow[j] * jRow[k];
			}
		}
	}

	// Symmetrise JᵀJ
	for (let j = 0; j < n; j++) for (let k = j + 1; k < n; k++) JtJ[k][j] = JtJ[j][k];

	return { JtJ, JtR, rss };
}

// ─── Gaussian elimination with partial pivoting ───────────────────────────────

export function solveLinearSystem(A, b) {
	const n = A.length;
	const aug = A.map((row, i) => [...row, b[i]]);

	for (let i = 0; i < n; i++) {
		let maxRow = i;
		for (let k = i + 1; k < n; k++) {
			if (Math.abs(aug[k][i]) > Math.abs(aug[maxRow][i])) maxRow = k;
		}
		[aug[i], aug[maxRow]] = [aug[maxRow], aug[i]];

		if (Math.abs(aug[i][i]) < 1e-12) throw new Error('Singular matrix');

		for (let k = i + 1; k < n; k++) {
			const f = aug[k][i] / aug[i][i];
			for (let j = i; j <= n; j++) aug[k][j] -= f * aug[i][j];
		}
	}

	const sol = new Array(n);
	for (let i = n - 1; i >= 0; i--) {
		let s = aug[i][n];
		for (let j = i + 1; j < n; j++) s -= aug[i][j] * sol[j];
		sol[i] = s / aug[i][i];
	}
	return sol;
}

// ─── Classical (fixed-period / Halberg) cosinor via OLS ──────────────────────

/**
 * Whether a cosinor acrophase confidence interval is determined (FIT-7). The delta-method
 * interval acrophase +/- t * SE is only meaningful when the rhythm is detectable: Bingham,
 * Arbogast, Guillaume, Lee and Halberg (1982, Chronobiologia 9:397-439) and Cornelissen (2014,
 * Theoretical Biology and Medical Modelling 11:16, "Confidence intervals") give no acrophase
 * limits when the zero-amplitude test is not rejected, and an interval at least one period
 * wide says nothing about the phase. At low amplitude the linearised SE under-covers, and its
 * wrapped ends can even exclude the estimate.
 *
 * @param {{pOverall:number, pHarmonic:number, alpha:number, tCrit:number, se:number, period:number}} a
 *   pOverall: the model's zero-amplitude F-test p; pHarmonic: the harmonic's own (beta, gamma)
 *   test p; se: the acrophase SE in time units; period: the harmonic's period (period / k).
 * @returns {boolean} false (undetermined) when either test has p >= alpha, or 2 * t * SE >= period
 */
export function acrophaseCIDetermined({ pOverall, pHarmonic, alpha, tCrit, se, period }) {
	if (!(pOverall < alpha) || !(pHarmonic < alpha)) return false;
	return 2 * tCrit * se < period;
}

/**
 * Model: Y(t) = M + Σ_k [ β_k·cos(kωt) + γ_k·sin(kωt) ],  ω = 2π/period
 *
 * Each harmonic reports `acrophase_hrs` as the time of peak (t units after
 * t = 0, in [0, period/k)), with a delta-method SE and an unwrapped CI around it.
 */
export function fitCosinorFixed(t, y, period = 24, nHarmonics = 1, alpha = 0.05) {
	const n = t.length;
	const nParams = 2 * nHarmonics + 1;
	const df_res = n - nParams;
	if (df_res < 1) return null;

	const omega = (2 * Math.PI) / period;

	const X = t.map((ti) => {
		const row = [1];
		for (let k = 1; k <= nHarmonics; k++) {
			row.push(Math.cos(k * omega * ti));
			row.push(Math.sin(k * omega * ti));
		}
		return row;
	});

	const XtX = Array.from({ length: nParams }, () => new Array(nParams).fill(0));
	const Xty = new Array(nParams).fill(0);
	for (let i = 0; i < n; i++) {
		for (let j = 0; j < nParams; j++) {
			Xty[j] += X[i][j] * y[i];
			for (let k = 0; k < nParams; k++) XtX[j][k] += X[i][j] * X[i][k];
		}
	}

	let coeffs;
	try {
		coeffs = solveLinearSystem(XtX, Xty);
	} catch {
		return null;
	}

	const M = coeffs[0];

	const yMeanAcc = new KahanSum();
	for (const v of y) yMeanAcc.add(v);
	const yMean = yMeanAcc.value / n;

	const fitted = t.map((ti) => {
		let val = M;
		for (let k = 1; k <= nHarmonics; k++) {
			val += coeffs[2 * k - 1] * Math.cos(k * omega * ti);
			val += coeffs[2 * k] * Math.sin(k * omega * ti);
		}
		return val;
	});

	const sstotAcc = new KahanSum();
	const ssresAcc = new KahanSum();
	for (let i = 0; i < n; i++) {
		sstotAcc.add((y[i] - yMean) ** 2);
		ssresAcc.add((y[i] - fitted[i]) ** 2);
	}
	const SStot = sstotAcc.value;
	const SSres = ssresAcc.value;
	const MSE = SSres / df_res;
	// sqrt(SSres / (n - p)): the residual standard error. It keeps the RMSE name here (and the
	// `rmse` port key downstream) for saved sessions, but is labelled "Residual SE" wherever it
	// is shown, because every other fit's RMSE is sqrt(SSres / n) (FIT-15).
	const RMSE = Math.sqrt(MSE);
	// sqrt(SSres / n): the RMSE every other fit reports (free cosinor, rectangular wave, double
	// logistic, trend, line fits), so the fixed-period cosinor can be compared with them. Its
	// own port key is `rmse_n` (the divisor is the only difference from `rmse` here).
	const RMSE_n = n > 0 ? Math.sqrt(SSres / n) : NaN;
	const R2 = SStot > 0 ? 1 - SSres / SStot : 0;
	const F_stat = MSE > 0 ? (SStot - SSres) / (2 * nHarmonics) / MSE : NaN;
	// Upper-tail p-value P(F > F_stat), computed directly (fdist.js) so a strong rhythm's p is
	// not rounded to 0 by 1 - CDF. A rounding-negative F (SSres a hair above SStot) is F = 0.
	const pF = isNaN(F_stat) ? NaN : pUpperFromF(Math.max(0, F_stat), 2 * nHarmonics, df_res);

	// Covariance matrix V = MSE · (XᵀX)⁻¹
	const XtX_inv = Array.from({ length: nParams }, () => new Array(nParams).fill(0));
	for (let col = 0; col < nParams; col++) {
		const e = new Array(nParams).fill(0);
		e[col] = 1;
		try {
			const sol = solveLinearSystem(XtX, e);
			for (let row = 0; row < nParams; row++) XtX_inv[row][col] = sol[row];
		} catch {
			/* leave as zeros */
		}
	}

	const t_crit = quantile_t(1 - alpha / 2, df_res, 0);

	const SE_M = Math.sqrt(Math.max(0, MSE * XtX_inv[0][0]));
	const CI_M = [M - t_crit * SE_M, M + t_crit * SE_M];

	const harmonics = [];
	for (let k = 1; k <= nHarmonics; k++) {
		const bIdx = 2 * k - 1;
		const gIdx = 2 * k;
		const beta_k = coeffs[bIdx];
		const gamma_k = coeffs[gIdx];

		const A_k = Math.sqrt(beta_k ** 2 + gamma_k ** 2);
		const phi_k = Math.atan2(-gamma_k, beta_k);

		// ACROPHASE CONVENTION: `acrophase_hrs` is the TIME OF PEAK of harmonic k,
		// in t units (hours) after t = 0, wrapped into [0, period/k). β·cos + γ·sin
		// = A·cos(kωt − θ) with θ = atan2(γ, β) = −φ, which peaks at t = θ/(kω).
		// This function used to return the classical wrap(φ/(kω)) = wrap(−t_peak)
		// instead, and every consumer had to remember to negate it; the Cosinor
		// panel and stats CSV did not, so one node showed 06:00 on its port and
		// 18:00 in its panel for the same rhythm. `phi_rad` (the model phase used
		// for evaluation) is unchanged.
		let acrophase_hrs = (-phi_k * period) / (2 * Math.PI * k);
		if (acrophase_hrs < 0) acrophase_hrs += period / k;
		if (acrophase_hrs >= period / k) acrophase_hrs -= period / k;

		// Delta-method standard errors from the FULL covariance of (β, γ). On a
		// whole number of evenly sampled cycles cos and sin are orthogonal and
		// cov(β, γ) ≈ 0, but on short or uneven records it is not, and leaving it
		// out made SE(A) up to ~2% wrong against statsmodels (and SE of the
		// acrophase likewise). ∂A/∂β = β/A, ∂A/∂γ = γ/A; ∂θ/∂β = −γ/A², ∂θ/∂γ = β/A².
		const varBeta = MSE * XtX_inv[bIdx][bIdx];
		const varGamma = MSE * XtX_inv[gIdx][gIdx];
		const covBG = MSE * XtX_inv[bIdx][gIdx];

		const varA =
			A_k > 0
				? (beta_k ** 2 * varBeta + gamma_k ** 2 * varGamma + 2 * beta_k * gamma_k * covBG) /
					A_k ** 2
				: 0;
		const SE_A = Math.sqrt(Math.max(0, varA));
		const CI_A = [Math.max(0, A_k - t_crit * SE_A), A_k + t_crit * SE_A];

		const varPhi =
			A_k > 0
				? (gamma_k ** 2 * varBeta + beta_k ** 2 * varGamma - 2 * beta_k * gamma_k * covBG) /
					A_k ** 4
				: 0;
		const SE_acrophase_hrs = (Math.sqrt(Math.max(0, varPhi)) * period) / (2 * Math.PI * k);

		// This harmonic's own zero-amplitude test, H0: beta_k = gamma_k = 0, as the Wald F
		// b' V^-1 b / 2 on (2, df_res) with V the 2x2 covariance of (beta_k, gamma_k). For an
		// OLS fit this equals the extra-sum-of-squares F, so with one harmonic it IS pF.
		const detV = varBeta * varGamma - covBG ** 2;
		const F_k =
			detV > 0
				? (beta_k ** 2 * varGamma - 2 * beta_k * gamma_k * covBG + gamma_k ** 2 * varBeta) /
					detV /
					2
				: NaN;
		const pF_k = isNaN(F_k) ? NaN : pUpperFromF(Math.max(0, F_k), 2, df_res);

		// Symmetric interval around the peak time, NOT wrapped (so lo ≤ acrophase ≤ hi
		// always holds); wrap each end for clock-time display. Undetermined (NaN) when the
		// amplitude is not significantly non-zero or the interval spans a full cycle (FIT-7;
		// Bingham et al. 1982, Cornelissen 2014): see acrophaseCIDetermined.
		const determined = acrophaseCIDetermined({
			pOverall: pF,
			pHarmonic: pF_k,
			alpha,
			tCrit: t_crit,
			se: SE_acrophase_hrs,
			period: period / k
		});
		const CI_acrophase = determined
			? [acrophase_hrs - t_crit * SE_acrophase_hrs, acrophase_hrs + t_crit * SE_acrophase_hrs]
			: [NaN, NaN];

		harmonics.push({
			k,
			beta: beta_k,
			gamma: gamma_k,
			amplitude: A_k,
			acrophase_hrs,
			phi_rad: phi_k,
			SE_A,
			SE_acrophase_hrs,
			CI_A,
			CI_acrophase,
			pF: pF_k
		});
	}

	return {
		M,
		SE_M,
		CI_M,
		harmonics,
		F_stat,
		df: [2 * nHarmonics, df_res],
		pF,
		R2,
		RMSE,
		RMSE_n,
		fitted,
		n,
		period,
		nHarmonics,
		alpha
	};
}
