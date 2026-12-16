/* ═══════════════════════════════════════════════════════════════════
   animMath.js: the numerical methods the handbook animations draw.

   Pure functions with no DOM, so the root test suite can check them
   (src/lib/_demos/handbookAnimMath.test.js) against the numbers the book
   quotes. Times are in hours throughout. A missing value is NaN, and every
   fit skips NaN values (a centred moving average has none at the ends).
   ═══════════════════════════════════════════════════════════════════ */

/** A standard normal deviate from a uniform generator (Box-Muller). */
export function gaussian(rng) {
	let u = 0,
		v = 0;
	while (!u) u = rng();
	while (!v) v = rng();
	return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** A Poisson count with mean `lambda` (Knuth's method; fine for lambda below about 60). */
export function poisson(rng, lambda) {
	const L = Math.exp(-lambda);
	let k = 0,
		p = 1;
	do {
		k++;
		p *= rng();
	} while (p > L);
	return k - 1;
}

/** Solve the square system A x = b by Gaussian elimination with partial pivoting. */
export function solveLinear(A, b) {
	const n = b.length;
	const M = A.map((row, i) => [...row, b[i]]);
	for (let c = 0; c < n; c++) {
		let p = c;
		for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
		[M[c], M[p]] = [M[p], M[c]];
		const d = M[c][c];
		if (Math.abs(d) < 1e-300) return new Array(n).fill(NaN);
		for (let r = c + 1; r < n; r++) {
			const f = M[r][c] / d;
			for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
		}
	}
	const x = new Array(n).fill(0);
	for (let r = n - 1; r >= 0; r--) {
		let s = M[r][n];
		for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k];
		x[r] = s / M[r][r];
	}
	return x;
}

/**
 * Least-squares fit of y = Σ b_j f_j(t) for the basis functions `fns`, skipping
 * NaN values of y. Returns the coefficients.
 */
export function leastSquares(t, y, fns) {
	const m = fns.length;
	const A = Array.from({ length: m }, () => new Array(m).fill(0));
	const b = new Array(m).fill(0);
	const row = new Array(m);
	for (let i = 0; i < t.length; i++) {
		if (!Number.isFinite(y[i])) continue;
		for (let j = 0; j < m; j++) row[j] = fns[j](t[i]);
		for (let j = 0; j < m; j++) {
			b[j] += row[j] * y[i];
			for (let k = 0; k < m; k++) A[j][k] += row[j] * row[k];
		}
	}
	return solveLinear(A, b);
}

/**
 * Single-component cosinor: y = M + A cos(2π(t − φ)/τ). Returns the MESOR, the
 * amplitude, the acrophase φ in hours (the time of the fitted peak, in [0, τ)),
 * and R², the share of the variance the cosine explains. NaN values are skipped.
 */
export function cosinor(t, y, tau) {
	const w = (2 * Math.PI) / tau;
	const [m, a, b] = leastSquares(t, y, [() => 1, (x) => Math.cos(w * x), (x) => Math.sin(w * x)]);
	const amplitude = Math.hypot(a, b);
	let acrophase = Math.atan2(b, a) / w;
	acrophase = ((acrophase % tau) + tau) % tau;
	let ss = 0,
		sr = 0,
		n = 0,
		mean = 0;
	for (let i = 0; i < t.length; i++) {
		if (!Number.isFinite(y[i])) continue;
		mean += y[i];
		n++;
	}
	mean /= n || 1;
	for (let i = 0; i < t.length; i++) {
		if (!Number.isFinite(y[i])) continue;
		const fit = m + a * Math.cos(w * t[i]) + b * Math.sin(w * t[i]);
		ss += (y[i] - mean) ** 2;
		sr += (y[i] - fit) ** 2;
	}
	return { mesor: m, amplitude, acrophase, r2: ss > 0 ? 1 - sr / ss : 0 };
}

/**
 * Floating-mean Lomb-Scargle periodogram, as the share of variance (R²) that a
 * cosine of each trial period explains: 0 to 1, the "normalised power" the book
 * plots. For evenly spaced data this equals the classical normalised
 * Lomb-Scargle power times 2/N. Uses sums of cos and sin (no per-period solve
 * allocations), so a few hundred periods over a few thousand points is quick.
 */
export function lombScargleR2(t, y, periods) {
	const n = t.length;
	let mean = 0;
	for (let i = 0; i < n; i++) mean += y[i];
	mean /= n;
	let ss = 0;
	for (let i = 0; i < n; i++) ss += (y[i] - mean) ** 2;
	const out = new Float64Array(periods.length);
	if (!(ss > 0)) return out;
	for (let p = 0; p < periods.length; p++) {
		const w = (2 * Math.PI) / periods[p];
		let sc = 0,
			ssn = 0,
			scc = 0,
			sss = 0,
			scs = 0,
			syc = 0,
			sys = 0;
		for (let i = 0; i < n; i++) {
			const c = Math.cos(w * t[i]),
				s = Math.sin(w * t[i]),
				d = y[i] - mean;
			sc += c;
			ssn += s;
			scc += c * c;
			sss += s * s;
			scs += c * s;
			syc += d * c;
			sys += d * s;
		}
		// Regress the centred data on centred cos and sin (the floating mean).
		const cc = scc - (sc * sc) / n,
			s2 = sss - (ssn * ssn) / n,
			cs = scs - (sc * ssn) / n;
		const det = cc * s2 - cs * cs;
		if (Math.abs(det) < 1e-12) continue;
		const a = (syc * s2 - sys * cs) / det,
			b = (sys * cc - syc * cs) / det;
		out[p] = Math.max(0, Math.min(1, (a * syc + b * sys) / ss));
	}
	return out;
}

/**
 * Local maxima of ys at least `minRel` of the highest value, as indices, in
 * order of position. A flat top counts once.
 */
export function findPeaks(ys, minRel = 0.2) {
	let max = 0;
	for (const v of ys) if (v > max) max = v;
	const peaks = [];
	for (let i = 1; i < ys.length - 1; i++) {
		if (ys[i] > ys[i - 1] && ys[i] >= ys[i + 1] && ys[i] >= minRel * max) peaks.push(i);
	}
	return peaks;
}

/**
 * Centred moving average over n samples, as the book's figures compute it
 * (figures/ch04_preprocessing_figs.py): an even n uses n + 1 points with half
 * weights at the two ends, so a window exactly one period wide removes a
 * sinusoid of that period completely. Ends without a full window are NaN.
 */
export function centredMovingAverage(y, n) {
	const len = y.length;
	const out = new Array(len).fill(NaN);
	if (n <= 1) return y.slice();
	const even = n % 2 === 0;
	const h = even ? n / 2 : (n - 1) / 2;
	for (let i = h; i < len - h; i++) {
		let s = 0;
		for (let k = -h; k <= h; k++) {
			const wt = even && (k === -h || k === h) ? 0.5 : 1;
			s += wt * y[i + k];
		}
		out[i] = s / n;
	}
	return out;
}

/**
 * Trailing moving average over n samples: the mean of this value and the n − 1
 * before it, as a live display computes it. The first n − 1 values are NaN.
 * It delays every feature by (n − 1)/2 samples, about half the window.
 */
export function trailingMovingAverage(y, n) {
	const len = y.length;
	const out = new Array(len).fill(NaN);
	if (n <= 1) return y.slice();
	let s = 0;
	for (let i = 0; i < len; i++) {
		s += y[i];
		if (i >= n) s -= y[i - n];
		if (i >= n - 1) out[i] = s / n;
	}
	return out;
}

/**
 * Amplitude gain of a moving average of width w on a sinusoid of period tau:
 * G = sin(πw/τ)/(πw/τ) (the book's eq:ma-gain). Negative past w = τ, where the
 * smoothed rhythm is inverted; 1 at w = 0.
 */
export function maGain(w, tau) {
	const x = (Math.PI * w) / tau;
	return Math.abs(x) < 1e-12 ? 1 : Math.sin(x) / x;
}

/** Means of consecutive blocks of `width` values (a final partial block is averaged too). */
export function binMeans(y, width) {
	const out = [];
	for (let i = 0; i < y.length; i += width) {
		let s = 0,
			n = 0;
		for (let k = i; k < Math.min(i + width, y.length); k++) {
			s += y[k];
			n++;
		}
		out.push(s / n);
	}
	return out;
}

/** Sample standard deviation (n − 1), skipping NaN. */
export function sd(y) {
	const v = y.filter(Number.isFinite);
	if (v.length < 2) return NaN;
	const m = v.reduce((a, b) => a + b, 0) / v.length;
	return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1));
}

/**
 * Least-squares polynomial of degree `deg` through (t, y), evaluated at t.
 * t is rescaled to [−1, 1] first, so a cubic over a week is well conditioned.
 */
export function polynomialTrend(t, y, deg) {
	const t0 = t[0],
		t1 = t[t.length - 1];
	const u = (x) => (2 * (x - t0)) / (t1 - t0 || 1) - 1;
	const fns = Array.from({ length: deg + 1 }, (_, j) => (x) => u(x) ** j);
	const c = leastSquares(t, y, fns);
	return t.map((x) => fns.reduce((s, f, j) => s + c[j] * f(x), 0));
}

/**
 * Exponential-decay trend a + b·exp(−t/k), the shape of a luciferase baseline
 * as the substrate runs out. For each time constant k on a log grid (and a
 * golden-section polish around the best) the offset a and size b are a linear
 * least-squares fit; the k with the smallest residual wins. Evaluated at t.
 */
export function exponentialTrend(t, y) {
	const t0 = t[0];
	const sse = (k) => {
		const fns = [() => 1, (x) => Math.exp(-(x - t0) / k)];
		const [a, b] = leastSquares(t, y, fns);
		let s = 0;
		for (let i = 0; i < t.length; i++) {
			if (!Number.isFinite(y[i])) continue;
			s += (y[i] - a - b * fns[1](t[i])) ** 2;
		}
		return { s, a, b };
	};
	const span = t[t.length - 1] - t0 || 1;
	let lo = Math.log(span / 200),
		hi = Math.log(span * 20);
	let best = lo,
		bestS = Infinity;
	for (let i = 0; i <= 60; i++) {
		const lk = lo + ((hi - lo) * i) / 60;
		const { s } = sse(Math.exp(lk));
		if (s < bestS) {
			bestS = s;
			best = lk;
		}
	}
	const step = (hi - lo) / 60;
	lo = best - step;
	hi = best + step;
	const g = (Math.sqrt(5) - 1) / 2;
	for (let it = 0; it < 40; it++) {
		const x1 = hi - g * (hi - lo),
			x2 = lo + g * (hi - lo);
		if (sse(Math.exp(x1)).s < sse(Math.exp(x2)).s) hi = x2;
		else lo = x1;
	}
	const k = Math.exp((lo + hi) / 2);
	const { a, b } = sse(k);
	return t.map((x) => a + b * Math.exp(-(x - t0) / k));
}

/**
 * The slowest cosine that passes through every sample of cos(2πt/τ) taken
 * every Ts hours from t0 (t = t0, t0 + Ts, ...): the apparent rhythm a
 * reconstruction sees. Returns null below the Nyquist interval (Ts < τ/2),
 * where the samples are faithful.
 *
 * Past the limit it is cos(2π f t + 2π k t0/Ts), with f = 1/τ − k/Ts and k the
 * whole number nearest Ts/τ (the book's f_alias = |f − k f_s|); the phase term
 * makes it pass through the samples whatever the start. At exactly two samples
 * per cycle (Ts = τ/2) the samples alternate ±cos(2πt0/τ), so the apparent
 * rhythm has the true period but only |cos(2πt0/τ)| of the amplitude: all of it
 * when sampling starts at a peak, none of it when every sample is a zero.
 */
export function aliasCurve(Ts, t0, tau) {
	const half = tau / 2;
	if (Ts < half - 1e-9) return null;
	if (Math.abs(Ts - half) < 1e-9) {
		const amp = Math.cos((2 * Math.PI * t0) / tau);
		return {
			frequency: 1 / tau,
			amplitude: Math.abs(amp),
			at: (t) => amp * Math.cos((2 * Math.PI * (t - t0)) / tau)
		};
	}
	const k = Math.round(Ts / tau);
	const f = 1 / tau - k / Ts;
	const phase = (2 * Math.PI * k * t0) / Ts;
	return {
		frequency: Math.abs(f),
		// Every sample at the same phase (Ts a whole number of periods): a flat line.
		amplitude: Math.abs(f) < 1e-12 ? 0 : 1,
		at: (t) => Math.cos(2 * Math.PI * f * t + phase)
	};
}
