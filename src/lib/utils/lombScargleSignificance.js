// @ts-check
/**
 * Significance lines for the Lomb-Scargle periodogram (the Periodogram plot and the Rhythmicity
 * Analysis node). Mirrored in tools/ancir_runtime.py and tools/ancir_runtime.R
 * (ls_false_alarm_level, ls_ar1_persistence, ls_red_noise_*); the parity fixtures pin all three.
 *
 * ── White noise: Baluev's false-alarm level ─────────────────────────────────────────────────
 * The peak's family-wise p is Baluev's (2008, MNRAS 385:1279-1285) false-alarm probability over
 * the band (periodogramPeak.js lombScargleFamilywiseP, astropy-pinned). The line is its inverse:
 * the power P whose false-alarm probability equals alpha, found by bisection ON THAT SAME
 * FUNCTION (baluevFalseAlarmLevel), so a peak is above the line exactly when its p is below
 * alpha. astropy's LombScargle.false_alarm_level(alpha, method='baluev') solves the same
 * equation (from a different starting point, with scipy's root finder); the reference values
 * are pinned in lombScargleSignificance.test.js.
 *
 * The false-alarm probability of a power P rises from 1 at P = 0 to a hair below 1, dips, rises
 * again by less than 1e-5, then falls to 0: a numerical scan over N = 5 to 1e5 and
 * W = fmax sqrt(4 pi var(t)) = 0.01 to 1e5 found the only rise at false-alarm probabilities
 * above 0.994. Below that the crossing is unique, so alpha is limited to LS_ALPHA_MAX = 0.5.
 *
 * ── Red noise: REDFIT ───────────────────────────────────────────────────────────────────────
 * Schulz M, Mudelsee M. REDFIT: estimating red-noise spectra directly from unevenly spaced
 * paleoclimatic time series. Computers & Geosciences 2002;28:421-426
 * (doi:10.1016/S0098-3004(01)00044-9). The null hypothesis is a first-order autoregressive
 * (AR(1)) process sampled at the record's own times, x(t_i) = exp(-(t_i - t_{i-1}) / tau)
 * x(t_{i-1}) + e_i. The persistence tau comes from Mudelsee's least-squares estimator for
 * unevenly spaced data (TAUEST: Mudelsee M. Computers & Geosciences 2002;28:69-72,
 * doi:10.1016/S0098-3004(01)00041-3). Neither paper's text could be read here (publisher
 * access refused, 2026-12-06), so the estimator follows the dplR package's line-by-line R
 * translation of REDFIT 3.8e (Bunn AG. Dendrochronologia 2008;26:115-124; dplR R/redfit.R,
 * functions redfitTauest, redfitMinls and redfitGetrho, read 2026-12-06), step for step:
 *
 *   1. remove a least-squares line in time ("A linear trend is subtracted from each WOSA
 *      segment"; here one segment, the whole record) and scale to unit standard deviation;
 *   2. avgdt = (t_N - t_1) / (N - 1), the mean spacing (gaps included);
 *   3. a start value rho0 = sum x_i x_{i+1} / sum x_i^2 (0.05 if <= 0, 0.95 if > 1), and time
 *      scaled by -ln(rho0) / avgdt so the search starts near a = 1/e;
 *   4. minimise S(a) = sum (x_i - x_{i-1} a^(t_i - t_{i-1}))^2 (scaled times) with Brent's
 *      method on (-2, 2), (1/e, 2) and (-2, 1/e), tolerance 3e-8, keep the smallest S; the
 *      search "has more than one minimum" when either sub-search found a different interior
 *      minimum (dplR's nmu);
 *   5. tau = -1 / (scale ln a), rho = exp(-avgdt / tau);
 *   6. bias correction (Kendall and Stuart 1967, as REDFIT cites it): rho' = (rho (N - 1) + 1)
 *      / (N - 4); tau' = -avgdt / ln rho'.
 * The time direction: dplR keeps REDFIT's convention that ages are input and reverses inside
 * the least-squares function instead; here the record is put in AGE order (latest first) and
 * the same sums are formed, so both the start value and S(a) are dplR's to the last term.
 * Brent's method is a port of R's Brent_fmin (src/library/stats/src/optimize.c, the routine
 * behind optimize()); the R port calls optimize() itself.
 *
 * Where this departs from dplR, and why:
 *   - dplR stops with an error for a minimum at a <= 0, at a >= 1 or with several minima.
 *     Here a <= 0 (no positive persistence) falls back to white noise with a note, a >= 1 or a
 *     corrected rho' >= 1 gives no red-noise curve with a note, and several minima keep the
 *     smallest S with a note.
 *   - Fewer than LS_AR1_MIN_POINTS points: no estimate (a choice; the bias correction needs
 *     N > 4 and a lag-one estimate from a handful of points is meaningless).
 *
 * THE BACKGROUND. REDFIT's theoretical spectrum (dplR's comment cites Mann and Lees 1996, Eq. 4)
 *   G(f) = (1 - rho^2) / (1 + rho^2 - 2 rho cos(pi f / f_Nyq)),  f_Nyq = 1 / (2 avgdt)
 * (redNoise.js ar1Spectrum(rho, f avgdt); lsAr1TheoreticalSpectrum here) is the spectrum of
 * AR(1) noise sampled EVENLY at avgdt. The Lomb-Scargle spectrum of the same noise sampled at
 * uneven times is biased away from it, and REDFIT corrects that bias by Monte Carlo: it
 * simulates nsim AR(1) series at the record's own times, takes the mean of their periodograms
 * (grravg) and divides the data spectrum by corr = grravg / G before comparing it with G. That
 * is the same as comparing the data spectrum with grravg itself. Here grravg is computed
 * EXACTLY instead of simulated (lsRedNoiseExpected): for the covariance exp(-|t_i - t_j| / tau)
 * of the fitted process, the expected squared projection of the mean-removed data on the
 * Lomb-Scargle cosine (and sine) at each period,
 *   E[(sum_i (y_i - ybar) c_i)^2] = sigma^2 sum_i sum_j a_i a_j exp(-|t_i - t_j| / tau),
 *   a_i = c_i - mean(c),
 * is summed in O(N) per period by the recursion S_i = exp(-(t_i - t_{i-1}) / tau)
 * (S_{i-1} + a_{i-1}) over the sorted times, and divided by the same denominators and by the
 * expected sample variance the app's power uses (E[P] ~ E[numerator] / E[variance], the
 * ratio of expectations, as the Monte Carlo's area scaling also takes it). It costs about as
 * much as the periodogram, where 1000 simulated periodograms would cost 1000 times that. On
 * evenly spaced data it agrees with G to within leakage and the removed mean; on unevenly
 * spaced data G is badly wrong (AR(1) noise with tau = 2 h sampled at exponential intervals
 * averaging 1 h gave Lomb-Scargle powers 2.6 times G on average, and 29% of periods above G's
 * 95% curve; against the expected spectrum, 1.00 times and about 5%: see the tests).
 * Because the app's power is divided by the variance, no further scaling (REDFIT's area
 * matching) is needed: white noise gives 1 at every period.
 *
 * DEGREES OF FREEDOM. REDFIT averages n50 overlapping, tapered segments (WOSA) and uses
 * dof = n50 / (0.5 + c^2 - c^2 / n50) (Harris 1978; dplR redfitGetdof), which is exactly 2 for
 * n50 = 1 whatever the window. The app draws ONE untapered Lomb-Scargle periodogram of the
 * whole record, so its ordinates have dof = 2 and the 1 - alpha curve is
 * B(f) chi2_2(1 - alpha) / 2 = B(f) (-ln alpha), B the expected spectrum. Segment averaging
 * would narrow the interval but change the spectrum drawn (coarser frequency resolution); the
 * curve must be read against the spectrum that is on the screen, so segments are not used.
 *
 * NO CURVE BELOW THE NYQUIST PERIOD. The background and the curve are NaN (a gap on the plot)
 * at periods shorter than the (pseudo-)Nyquist period, twice the sampling interval
 * (lsRedNoiseExpected's `nyquistPeriod`; runPeriodogramCalculation passes
 * 2 * samplingStep(times), the floor lombScargleGrid already uses). Below it a period is an
 * alias of a longer one: on hourly samples cos(2 pi t / 1.01) equals cos(2 pi t / 101) at every
 * sample, so the expected power there IS the AR(1) power at 101 h, which is large because red
 * noise concentrates its power at long periods. The computation is right, but drawn at 1.01 h it
 * is a tall spike that says nothing about a 1.01 h rhythm, and the same test is already made at
 * 101 h. REDFIT never evaluates there: its frequency grid runs from 0 to hifac times the average
 * Nyquist frequency 1 / (2 avgdt), hifac = 1 by default (dplR R/redfit.R: "Default max.
 * frequency = avg. Nyquist freq. (hifac = 1.0)", redfitSetdim's fnyq, read 2026-12-07).
 * Here the Nyquist period comes from the typical (median-based) sampling step, not REDFIT's
 * average spacing (t_N - t_1) / (N - 1): gaps lengthen the average spacing, and on a regular
 * grid with gaps the exact aliases still start at twice the regular step, so the average would
 * blank periods that are not aliases. The white-noise line is not affected (it is flat).
 *
 * LIMITATIONS (stated on screen and in the Handbook):
 *   - The red-noise test is PER PERIOD: at a level of 0.05, about 5% of the periods of pure AR(1)
 *     noise cross the curve. It is not corrected for the number of periods tested, and the peak
 *     is the highest of them, so its per-period p is optimistic as a test of the whole record.
 *   - chi-square(2) is exact for Gaussian noise at a period where the cosine and sine terms are
 *     independent with equal variance; with uneven sampling or strong persistence they are not
 *     quite, and the curve is an approximation (as REDFIT's is).
 *   - tau is estimated from the record, rhythm included, and the null hypothesis is AR(1) noise
 *     with that persistence. A strong rhythm inflates the estimate and raises the curve.
 */
import { lombScargleFamilywiseP } from './periodogramPeak.js';
import { ar1Spectrum } from './redNoise.js';

/** The largest alpha the Lomb-Scargle significance settings accept (see the header). */
export const LS_ALPHA_MAX = 0.5;

/** Fewer usable points than this give no AR(1) persistence estimate. */
export const LS_AR1_MIN_POINTS = 10;

/**
 * The power whose Baluev false-alarm probability over the band (lombScargleFamilywiseP) is
 * alpha: the white-noise significance line. Bisection on the same function the peak's p comes
 * from, to adjacent doubles, returning the upper end (the smallest power found with p < alpha).
 *
 * @param {number} alpha in (0, LS_ALPHA_MAX]
 * @param {number} n samples in the spectrum
 * @param {number} timeVar population variance of their times
 * @param {number} fmax highest frequency of the band (1 / shortest period)
 * @returns {number} NaN when alpha or the inputs are out of range (as lombScargleFamilywiseP)
 */
export function baluevFalseAlarmLevel(alpha, n, timeVar, fmax) {
	if (!(alpha > 0 && alpha <= LS_ALPHA_MAX)) return NaN;
	if (!(n >= 5) || !(timeVar > 0) || !(fmax > 0)) return NaN;
	// p is 1 at P = 0 and 0 at P = (n - 1) / 2 (z = 1).
	let lo = 0;
	let hi = (n - 1) / 2;
	for (let i = 0; i < 2000; i++) {
		const mid = lo + (hi - lo) / 2;
		if (!(mid > lo && mid < hi)) break;
		if (lombScargleFamilywiseP(mid, n, timeVar, fmax) < alpha) hi = mid;
		else lo = mid;
	}
	return hi;
}

/**
 * R's Brent_fmin (src/library/stats/src/optimize.c), the minimiser behind optimize(): the
 * x in [ax, bx] at a local minimum of f, to within tol.
 * @param {(x:number)=>number} f
 * @param {number} ax
 * @param {number} bx
 * @param {number} tol
 * @returns {number}
 */
export function brentFmin(f, ax, bx, tol) {
	const c = (3 - Math.sqrt(5)) * 0.5;
	const eps = Math.sqrt(Number.EPSILON);
	let a = ax;
	let b = bx;
	let v = a + c * (b - a);
	let w = v;
	let x = v;
	let d = 0;
	let e = 0;
	let fx = f(x);
	let fv = fx;
	let fw = fx;
	const tol3 = tol / 3;
	for (;;) {
		const xm = (a + b) * 0.5;
		const tol1 = eps * Math.abs(x) + tol3;
		const t2 = tol1 * 2;
		if (Math.abs(x - xm) <= t2 - (b - a) * 0.5) break;
		let p = 0;
		let q = 0;
		let r = 0;
		if (Math.abs(e) > tol1) {
			// fit a parabola
			r = (x - w) * (fx - fv);
			q = (x - v) * (fx - fw);
			p = (x - v) * q - (x - w) * r;
			q = (q - r) * 2;
			if (q > 0) p = -p;
			else q = -q;
			r = e;
			e = d;
		}
		let u;
		if (Math.abs(p) >= Math.abs(q * 0.5 * r) || p <= q * (a - x) || p >= q * (b - x)) {
			// a golden-section step
			e = x < xm ? b - x : a - x;
			d = c * e;
		} else {
			// a parabolic-interpolation step
			d = p / q;
			u = x + d;
			// f must not be evaluated too close to ax or bx
			if (u - a < t2 || b - u < t2) {
				d = tol1;
				if (x >= xm) d = -d;
			}
		}
		// f must not be evaluated too close to x
		if (Math.abs(d) >= tol1) u = x + d;
		else if (d > 0) u = x + tol1;
		else u = x - tol1;
		const fu = f(u);
		if (fu <= fx) {
			if (u < x) b = x;
			else a = x;
			v = w;
			w = x;
			x = u;
			fv = fw;
			fw = fx;
			fx = fu;
		} else {
			if (u < x) a = u;
			else b = u;
			if (fu <= fw || w === x) {
				v = w;
				fv = fw;
				w = u;
				fw = fu;
			} else if (fu <= fv || v === x || v === w) {
				v = u;
				fv = fu;
			}
		}
	}
	return x;
}

/**
 * dplR redfitMinls's least-squares function: with x in AGE order, sum over i of
 * (x_i - x_{i+1} a^(t_{i+1} - t_i))^2, i.e. each value predicted from the one before it in time.
 * Summed in order, as R's sum() does on this platform, so the three ports agree.
 */
function tauestLs(a, difft, xLater, xEarlier) {
	let s = 0;
	for (let i = 0; i < difft.length; i++) {
		let r;
		if (a > 0) r = xLater[i] - xEarlier[i] * Math.pow(a, difft[i]);
		else if (a < 0) r = xLater[i] + xEarlier[i] * Math.pow(-a, difft[i]);
		else r = xLater[i];
		s += r * r;
	}
	return s;
}

/**
 * @typedef {object} Ar1Persistence
 * @property {'ok'|'white'|'failed'|'tooFew'} status  'ok': AR(1) background; 'white': no
 *   positive persistence, the background falls back to white noise (rho 0); 'failed' and
 *   'tooFew': no red-noise curve
 * @property {number} rho   bias-corrected lag-one autocorrelation at the mean spacing (0 for
 *   'white', NaN when there is no estimate)
 * @property {number} rhoRaw  the estimate before the bias correction (NaN when none)
 * @property {number} tau   persistence time in the units of t (NaN unless 'ok')
 * @property {number} avgdt mean spacing (t_N - t_1) / (N - 1)
 * @property {number} n     points used
 * @property {boolean} multipleMinima  the least-squares function had more than one minimum
 * @property {string} note  plain-English note for the user ('' when there is nothing to say)
 */

/**
 * Mudelsee's (2002) least-squares persistence estimate of an unevenly spaced series, with
 * REDFIT's detrending and bias correction (see the header for every step and its source).
 *
 * @param {ArrayLike<number>} times
 * @param {ArrayLike<number>} values  the same length; pairs with a non-finite member are dropped
 * @returns {Ar1Persistence}
 */
export function lsAr1Persistence(times, values) {
	/** @type {[number, number][]} */
	const pairs = [];
	const len = Math.min(times?.length ?? 0, values?.length ?? 0);
	for (let i = 0; i < len; i++) {
		const t = times[i];
		const y = values[i];
		if (typeof t === 'number' && typeof y === 'number' && Number.isFinite(t) && Number.isFinite(y))
			pairs.push([t, y]);
	}
	const n = pairs.length;
	const none = (/** @type {'failed'|'tooFew'} */ status, note, extra = {}) => ({
		status,
		rho: NaN,
		rhoRaw: NaN,
		tau: NaN,
		avgdt: NaN,
		n,
		multipleMinima: false,
		note,
		...extra
	});
	if (n < LS_AR1_MIN_POINTS)
		return none(
			'tooFew',
			`Red noise needs at least ${LS_AR1_MIN_POINTS} points to estimate the persistence; this record has ${n}.`
		);
	// AGE order: latest first (stable for equal times), as REDFIT's input.
	const order = pairs.map((_, i) => i).sort((i, j) => pairs[j][0] - pairs[i][0] || i - j);
	const t = order.map((i) => -pairs[i][0]);
	const x0 = order.map((i) => pairs[i][1]);
	const avgdt = (t[n - 1] - t[0]) / (n - 1);
	if (!(avgdt > 0))
		return none(
			'failed',
			'Red noise needs the record to span some time; every point has the same time.'
		);
	// Remove a least-squares line in t (dplR: lm.fit on cbind(1, t), the residuals).
	let tm = 0;
	let xm = 0;
	for (let i = 0; i < n; i++) {
		tm += t[i];
		xm += x0[i];
	}
	tm /= n;
	xm /= n;
	let stt = 0;
	let stx = 0;
	for (let i = 0; i < n; i++) {
		stt += (t[i] - tm) * (t[i] - tm);
		stx += (t[i] - tm) * (x0[i] - xm);
	}
	const slope = stx / stt;
	const resid = x0.map((v, i) => v - xm - slope * (t[i] - tm));
	let rm = 0;
	for (const v of resid) rm += v;
	rm /= n;
	let ss = 0;
	for (const v of resid) ss += (v - rm) * (v - rm);
	const sd = Math.sqrt(ss / (n - 1));
	if (!(sd > 0) || !Number.isFinite(sd))
		return none('failed', 'Red noise needs values that vary about a straight line; these do not.', {
			avgdt
		});
	const x = resid.map((v) => v / sd);
	// Start value: the lag-one autocorrelation through the origin.
	let num = 0;
	let den = 0;
	for (let i = 0; i < n - 1; i++) {
		num += x[i] * x[i + 1];
		den += x[i] * x[i];
	}
	let rho0 = num / den;
	if (rho0 <= 0) rho0 = 0.05;
	else if (rho0 > 1) rho0 = 0.95;
	const scalt = -Math.log(rho0) / avgdt;
	const tscal = t.map((v) => v * scalt);
	const difft = [];
	for (let i = 0; i < n - 1; i++) difft.push(tscal[i + 1] - tscal[i]);
	const xLater = x.slice(0, n - 1);
	const xEarlier = x.slice(1);
	const f = (/** @type {number} */ a) => tauestLs(a, difft, xLater, xEarlier);
	const aAr1 = Math.exp(-1);
	const tol = 3e-8;
	const tol2 = 1e-6;
	const a1 = brentFmin(f, -2, 2, tol);
	const a2 = brentFmin(f, aAr1, 2, tol);
	const a3 = brentFmin(f, -2, aAr1, tol);
	const s = [f(a1), f(a2), f(a3)];
	let best = 0;
	for (let k = 1; k < 3; k++) if (s[k] < s[best]) best = k;
	const amin = [a1, a2, a3][best];
	const multipleMinima =
		(Math.abs(a2 - a1) > tol2 && Math.abs(a2 - aAr1) > tol2) ||
		(Math.abs(a3 - a1) > tol2 && Math.abs(a3 - aAr1) > tol2);
	const several = multipleMinima
		? ' The least-squares fit of the persistence had more than one minimum, so the estimate is uncertain.'
		: '';
	if (amin <= 0) {
		return {
			status: 'white',
			rho: 0,
			rhoRaw: NaN,
			tau: NaN,
			avgdt,
			n,
			multipleMinima,
			note:
				'The record shows no positive persistence (its estimated lag-one autocorrelation is not above 0), so the red-noise background is white noise.' +
				several
		};
	}
	if (amin >= 1)
		return none(
			'failed',
			'The persistence could not be estimated (the fit ran to a value of 1, as for a record that drifts rather than fluctuates). No red-noise curve is drawn.' +
				several,
			{ avgdt, multipleMinima }
		);
	const tauRaw = -1 / (scalt * Math.log(amin));
	const rhoRaw = Math.exp(-avgdt / tauRaw);
	const rho = (rhoRaw * (n - 1) + 1) / (n - 4);
	if (!(rho < 1))
		return none(
			'failed',
			'The persistence is too strong to model as AR(1) noise (the bias-corrected lag-one autocorrelation is 1 or more). No red-noise curve is drawn.' +
				several,
			{ avgdt, multipleMinima, rhoRaw }
		);
	return {
		status: 'ok',
		rho,
		rhoRaw,
		tau: -avgdt / Math.log(rho),
		avgdt,
		n,
		multipleMinima,
		note: several.trim()
	};
}

/**
 * REDFIT's theoretical AR(1) spectrum G at each period, for EVENLY spaced data at avgdt:
 * ar1Spectrum(rho, avgdt / period) (Torrence and Compo 1998 Eq. 16, redNoise.js). Not what
 * is drawn (lsRedNoiseExpected is); kept as the reference the expected spectrum is checked
 * against on evenly spaced data.
 * @param {ArrayLike<number>} periods
 * @param {Ar1Persistence | null | undefined} ar1
 * @returns {number[]}
 */
export function lsAr1TheoreticalSpectrum(periods, ar1) {
	const ok = ar1?.status === 'ok' || ar1?.status === 'white';
	return Array.from(periods ?? [], (p) =>
		ok && p > 0 ? ar1Spectrum(ar1.status === 'white' ? 0 : ar1.rho, ar1.avgdt / p) : NaN
	);
}

/**
 * The red-noise background B: the Lomb-Scargle power (the app's normalisation, see
 * periodogram.js calculateLombScarglePower) EXPECTED at each frequency from AR(1) noise with
 * persistence ar1.tau sampled at `times` (the header: REDFIT's Monte Carlo mean, computed
 * exactly). Status 'white' is tau = 0 (independent samples). No estimate ('failed', 'tooFew')
 * is NaN everywhere.
 *
 * Each frequency uses the same Lomb-Scargle offset tan(2 w tau_LS) = sum sin(2 w t) /
 * sum cos(2 w t) and the same rule for a constant basis (`degenerateBasis`, the app's
 * LS_DEGENERATE_BASIS) as the periodogram, so the background matches the spectrum drawn
 * term for term.
 *
 * Frequencies above 1 / nyquistPeriod (periods below the Nyquist period, aliases of longer
 * periods: see the header) are NaN. nyquistPeriod 0 or not finite: no limit.
 *
 * @param {ArrayLike<number>} times  the sample times the spectrum used (any order)
 * @param {ArrayLike<number>} frequencies  cycles per unit of t
 * @param {Ar1Persistence | null | undefined} ar1
 * @param {{degenerateBasis: number, nyquistPeriod?: number}} opts
 * @returns {number[]}
 */
export function lsRedNoiseExpected(
	times,
	frequencies,
	ar1,
	{ degenerateBasis, nyquistPeriod = 0 }
) {
	const freqs = Array.from(frequencies ?? []);
	const ok = ar1?.status === 'ok' || ar1?.status === 'white';
	const t = Array.from(times ?? [])
		.filter((v) => Number.isFinite(v))
		.sort((a, b) => a - b);
	const n = t.length;
	if (!ok || n < 2) return freqs.map(() => NaN);
	const tau = ar1.status === 'white' ? 0 : ar1.tau;
	// Correlation of each sample with the one before it (sorted times).
	const e = [0];
	for (let i = 1; i < n; i++) {
		const d = t[i] - t[i - 1];
		e.push(d > 0 ? (tau > 0 ? Math.exp(-d / tau) : 0) : 1);
	}
	// sum_ij a_i a_j rho_ij = sum a_i^2 + 2 sum_i a_i S_i, S_i = e_i (S_{i-1} + a_{i-1}).
	const quad = (/** @type {number[]} */ a) => {
		let sq = 0;
		let cross = 0;
		let S = 0;
		for (let i = 0; i < n; i++) {
			if (i > 0) S = e[i] * (S + a[i - 1]);
			sq += a[i] * a[i];
			cross += a[i] * S;
		}
		return sq + 2 * cross;
	};
	// Expected sample variance (divisor n - 1) over sigma^2: (n - sum_ij rho_ij / n) / (n - 1).
	const ones = new Array(n).fill(1);
	const expVar = (n - quad(ones) / n) / (n - 1);
	const minSpread = degenerateBasis * n;
	const fMax = lsRedNoiseMaxFrequency(nyquistPeriod);
	const c = new Array(n);
	const s = new Array(n);
	return freqs.map((f) => {
		if (!(f > 0) || !(f <= fMax) || !(expVar > 0)) return NaN;
		const omega = 2 * Math.PI * f;
		let sc = 0;
		let ss = 0;
		for (let i = 0; i < n; i++) {
			sc += Math.cos(2 * omega * t[i]);
			ss += Math.sin(2 * omega * t[i]);
		}
		const off = Math.atan2(ss, sc) / (2 * omega);
		let cSum = 0;
		let sSum = 0;
		let cDen = 0;
		let sDen = 0;
		for (let i = 0; i < n; i++) {
			c[i] = Math.cos(omega * (t[i] - off));
			s[i] = Math.sin(omega * (t[i] - off));
			cSum += c[i];
			sSum += s[i];
			cDen += c[i] * c[i];
			sDen += s[i] * s[i];
		}
		const cVaries = cDen - (cSum * cSum) / n > minSpread;
		const sVaries = sDen - (sSum * sSum) / n > minSpread;
		const cBar = cSum / n;
		const sBar = sSum / n;
		const termC = cVaries && cDen > 0 ? quad(c.map((v) => v - cBar)) / cDen : 0;
		const termS = sVaries && sDen > 0 ? quad(s.map((v) => v - sBar)) / sDen : 0;
		return (termC + termS) / (2 * expVar);
	});
}

/**
 * The highest frequency the red-noise background is drawn at: 1 / nyquistPeriod, with a
 * relative allowance of 1e-9 so a period that is the Nyquist period up to rounding (2 h on
 * hourly data, a grid value or 1 / (1 / 2)) is kept. Infinity without a usable Nyquist period.
 * @param {number} nyquistPeriod
 */
export function lsRedNoiseMaxFrequency(nyquistPeriod) {
	return nyquistPeriod > 0 && Number.isFinite(nyquistPeriod)
		? (1 / nyquistPeriod) * (1 + 1e-9)
		: Infinity;
}

/**
 * The note for a red-noise series whose periods (those shown, or those tested) reach below the
 * Nyquist period, '' otherwise. `hours` names the unit.
 * @param {number} nyquistPeriod  twice the sampling interval (periodogram.js redNoiseFromPeriod)
 * @param {number} shortestPeriod  the shortest period shown or tested
 * @param {{hours?: boolean}} [opts]
 */
export function lsRedNoiseNyquistNote(nyquistPeriod, shortestPeriod, { hours = true } = {}) {
	if (!(nyquistPeriod > 0) || !Number.isFinite(nyquistPeriod)) return '';
	if (!(shortestPeriod > 0) || shortestPeriod * lsRedNoiseMaxFrequency(nyquistPeriod) >= 1)
		return '';
	const p = `${Number(nyquistPeriod.toPrecision(4))}${hours ? ' h' : ''}`;
	return `The red-noise curves start at ${p}, twice the sampling interval (the Nyquist period). A shorter period is an alias of a longer one at these sample times, so there is no separate red-noise test for it.`;
}

/**
 * The 1 - alpha red-noise curve: B (-ln alpha), the chi-square(2) quantile over 2 (see the
 * header on the degrees of freedom).
 * @param {ArrayLike<number>} background  lsRedNoiseExpected's B at each period
 * @param {number} alpha in (0, LS_ALPHA_MAX]
 * @returns {number[]}
 */
export function lsRedNoiseLevel(background, alpha) {
	const factor = alpha > 0 && alpha <= LS_ALPHA_MAX ? -Math.log(alpha) : NaN;
	return Array.from(background ?? [], (b) => (b > 0 ? b * factor : NaN));
}

/**
 * The per-period red-noise p of a power P where the background is B:
 * P(chi2_2 > 2 P / B) = exp(-P / B). Below alpha exactly when P is above the 1 - alpha curve
 * (up to rounding in the last digit).
 * @param {number} power
 * @param {number} background  B at the same period
 * @returns {number} NaN without a background
 */
export function lsRedNoisePValue(power, background) {
	if (!(background > 0) || !Number.isFinite(power)) return NaN;
	return Math.exp(-Math.max(0, power) / background);
}
