// @ts-nocheck
// The 'exponentialOffset' trend: y = c + a·e^(b·x), fitted by nonlinear least squares on the
// ORIGINAL scale (variable projection over b, then a Gauss-Newton polish). It exists for
// luciferase bioluminescence baselines, which decay exponentially and level off ABOVE zero;
// the plain 'exponential' model (a·e^(b·x) fitted to ln y) assumes they decay to 0.
// a is the trend's distance from its asymptote c at x = 0 (the same reference point as the
// 'exponential' model's a), b is the rate per unit of x, c is the asymptote.
// The independent reference is scipy.optimize.curve_fit in the Python port (parity fixtures
// col-removetrend-expoffset-* and tp-trendfit-exponential-offset).
import { describe, it, expect } from 'vitest';
import { fitTrendSync, fitTrend, evaluateTrendAtPoints } from './trendfit.js';

function mulberry32(seed) {
	let s = seed >>> 0;
	return () => {
		s = (s + 0x6d2b79f5) >>> 0;
		let t = s;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}
function gaussian(rand) {
	const u = Math.max(rand(), 1e-12);
	const v = rand();
	return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
const seq = (from, to, step) =>
	Array.from({ length: Math.round((to - from) / step) + 1 }, (_, i) => from + i * step);
const model = (a, b, c) => (x) => c + a * Math.exp(b * x);

// Least-squares amplitude of a fixed-period cosine (with a mean term) in r.
function cosineAmplitude(t, r, period) {
	const w = (2 * Math.PI) / period;
	let sCC = 0,
		sSS = 0,
		sCS = 0,
		sC = 0,
		sS = 0,
		sY = 0,
		sYC = 0,
		sYS = 0;
	const n = t.length;
	for (let i = 0; i < n; i++) {
		const c = Math.cos(w * t[i]);
		const s = Math.sin(w * t[i]);
		sCC += c * c;
		sSS += s * s;
		sCS += c * s;
		sC += c;
		sS += s;
		sY += r[i];
		sYC += r[i] * c;
		sYS += r[i] * s;
	}
	// Normal equations for [m, beta, gamma] in r = m + beta cos + gamma sin.
	const A = [
		[n, sC, sS],
		[sC, sCC, sCS],
		[sS, sCS, sSS]
	];
	const v = [sY, sYC, sYS];
	// Cramer's rule (3x3).
	const det = (M) =>
		M[0][0] * (M[1][1] * M[2][2] - M[1][2] * M[2][1]) -
		M[0][1] * (M[1][0] * M[2][2] - M[1][2] * M[2][0]) +
		M[0][2] * (M[1][0] * M[2][1] - M[1][1] * M[2][0]);
	const D = det(A);
	const col = (k) => A.map((row, i) => row.map((x, j) => (j === k ? v[i] : x)));
	const beta = det(col(1)) / D;
	const gamma = det(col(2)) / D;
	return Math.hypot(beta, gamma);
}

describe("fitTrendSync 'exponentialOffset': recovering known parameters", () => {
	it('recovers a decay that levels off above zero (noise-free)', () => {
		const [a, b, c] = [400, -1 / 30, 100];
		const x = seq(0, 120, 1);
		const y = x.map(model(a, b, c));
		const r = fitTrendSync(x, y, 'exponentialOffset');
		expect(r.parameters.reducedToLine).toBeFalsy();
		expect(r.parameters.a).toBeCloseTo(a, 6);
		expect(r.parameters.b).toBeCloseTo(b, 9);
		expect(r.parameters.c).toBeCloseTo(c, 6);
		expect(r.rSquared).toBeCloseTo(1, 12);
		expect(r.rmse).toBeLessThan(1e-7);
	});

	it('recovers a growth curve (b > 0) with a negative asymptote, so y crosses 0', () => {
		const [a, b, c] = [2, 0.05, -5];
		const x = seq(0, 60, 0.5);
		const y = x.map(model(a, b, c));
		expect(y.some((v) => v <= 0)).toBe(true); // allowed: no log is taken
		const r = fitTrendSync(x, y, 'exponentialOffset');
		expect(r.parameters.a).toBeCloseTo(a, 7);
		expect(r.parameters.b).toBeCloseTo(b, 9);
		expect(r.parameters.c).toBeCloseTo(c, 6);
	});

	it('recovers a curve that saturates upwards (a < 0, b < 0)', () => {
		const [a, b, c] = [-30, -0.2, 50];
		const x = seq(0, 30, 0.25);
		const y = x.map(model(a, b, c));
		const r = fitTrendSync(x, y, 'exponentialOffset');
		expect(r.parameters.a).toBeCloseTo(a, 6);
		expect(r.parameters.b).toBeCloseTo(b, 8);
		expect(r.parameters.c).toBeCloseTo(c, 6);
	});

	it('reports a at x = 0 even when x starts far from 0 (internally centred)', () => {
		const [b, c] = [-0.05, 20];
		const a = 10 * Math.exp(0.05 * 1000); // 10 above c at x = 1000, so about 5e22 at x = 0
		const x = seq(1000, 1100, 0.5);
		const y = x.map(model(a, b, c));
		const r = fitTrendSync(x, y, 'exponentialOffset');
		expect(r.parameters.a / a).toBeCloseTo(1, 7);
		expect(r.parameters.b).toBeCloseTo(b, 9);
		expect(r.parameters.c).toBeCloseTo(c, 6);
		// The evaluator reproduces the in-sample fit at the data's own x.
		const ev = evaluateTrendAtPoints(r.parameters, 'exponentialOffset', x);
		for (let i = 0; i < x.length; i += 25) expect(ev[i]).toBeCloseTo(y[i], 6);
	});

	it('recovers parameters from seeded noisy data to within their sampling error', () => {
		const rand = mulberry32(20261216);
		const [a, b, c] = [300, -0.04, 150];
		const x = seq(0, 96, 0.5);
		const y = x.map((xi) => model(a, b, c)(xi) + 5 * gaussian(rand));
		const r = fitTrendSync(x, y, 'exponentialOffset');
		expect(Math.abs(r.parameters.a - a) / a).toBeLessThan(0.03);
		expect(Math.abs(r.parameters.b - b) / -b).toBeLessThan(0.05);
		expect(Math.abs(r.parameters.c - c) / c).toBeLessThan(0.03);
		expect(r.rmse).toBeGreaterThan(4);
		expect(r.rmse).toBeLessThan(6);
		expect(r.rSquared).toBeGreaterThan(0.99);
	});

	it('fits at least as well as the plain exponential, on the original scale', () => {
		const x = seq(0, 72, 1);
		const y = x.map(model(200, -0.06, 80));
		const off = fitTrendSync(x, y, 'exponentialOffset');
		const plain = fitTrendSync(x, y, 'exponential');
		expect(off.rmse).toBeLessThan(plain.rmse / 100);
	});

	it('coerces numeric strings, as every other model does', () => {
		const x = seq(0, 40, 1);
		const y = x.map(model(50, -0.1, 10));
		const num = fitTrendSync(x, y, 'exponentialOffset');
		const str = fitTrendSync(
			x.map(String),
			y.map((v) => String(v)),
			'exponentialOffset'
		);
		expect(str.parameters.a).toBeCloseTo(num.parameters.a, 8);
		expect(str.rSquared).toBeCloseTo(num.rSquared, 12);
	});

	it('returns one fitted value per point, matching the evaluator', () => {
		const x = seq(0, 20, 0.5);
		const y = x.map(model(5, -0.3, 1));
		const r = fitTrendSync(x, y, 'exponentialOffset');
		expect(r.fitted).toHaveLength(x.length);
		const ev = evaluateTrendAtPoints(r.parameters, 'exponentialOffset', x);
		for (let i = 0; i < x.length; i++) expect(ev[i]).toBeCloseTo(r.fitted[i], 9);
	});
});

describe("fitTrendSync 'exponentialOffset': no curvature reduces to a line", () => {
	// As b -> 0, c + a·e^(bx) -> (c + a) + a·b·x: a straight line, with a and c running off to
	// infinity in opposite directions. When the data show no exponential curvature the best
	// fit IS that limit, so the trend is the least-squares line and a, b, c are NaN (not
	// identifiable), flagged by parameters.reducedToLine.
	it('straight-line data give the linear fit, flagged, with NaN coefficients', () => {
		const x = seq(0, 30, 1);
		const y = x.map((xi) => 3 - 0.5 * xi);
		const r = fitTrendSync(x, y, 'exponentialOffset');
		const lin = fitTrendSync(x, y, 'linear');
		expect(r.parameters.reducedToLine).toBe(true);
		expect(r.parameters.a).toBeNaN();
		expect(r.parameters.b).toBeNaN();
		expect(r.parameters.c).toBeNaN();
		expect(r.parameters.slope).toBeCloseTo(lin.parameters.slope, 12);
		expect(r.parameters.intercept).toBeCloseTo(lin.parameters.intercept, 12);
		for (let i = 0; i < x.length; i++) expect(r.fitted[i]).toBeCloseTo(lin.fitted[i], 10);
		expect(r.rSquared).toBeCloseTo(1, 12);
		const ev = evaluateTrendAtPoints(r.parameters, 'exponentialOffset', [100]);
		expect(ev[0]).toBeCloseTo(3 - 50, 9);
	});

	it('a constant y reduces to a flat line (residuals exactly the noise: zero)', () => {
		const x = seq(0, 10, 1);
		const y = x.map(() => 7);
		const r = fitTrendSync(x, y, 'exponentialOffset');
		expect(r.parameters.reducedToLine).toBe(true);
		for (const f of r.fitted) expect(f).toBeCloseTo(7, 12);
		expect(r.rmse).toBeCloseTo(0, 12);
	});

	it('curvature the wrong way for any exponential with a real asymptote is still fitted', () => {
		// 1 - e^(x/10): decreasing and concave, which is a < 0, b > 0 (no line limit needed).
		const x = seq(0, 30, 0.5);
		const y = x.map(model(-1, 0.1, 1));
		const r = fitTrendSync(x, y, 'exponentialOffset');
		expect(r.parameters.reducedToLine).toBeFalsy();
		expect(r.parameters.b).toBeCloseTo(0.1, 8);
	});
});

describe("'exponentialOffset' detrends a luciferase-like record", () => {
	// A bioluminescence baseline: 400 counts of decay with a 30 h time constant onto a floor of
	// 150, a 24 h rhythm of amplitude 40 on top, and seeded noise. The rhythm must survive the
	// detrend at close to its true amplitude.
	const rand = mulberry32(42);
	const t = seq(0, 120, 0.5);
	const truthAmp = 40;
	const y = t.map(
		(ti) =>
			150 +
			400 * Math.exp(-ti / 30) +
			truthAmp * Math.cos((2 * Math.PI * ti) / 24) +
			4 * gaussian(rand)
	);

	it('recovers the baseline and keeps the 24 h amplitude within 5% of the truth', () => {
		const r = fitTrendSync(t, y, 'exponentialOffset');
		expect(r.parameters.c).toBeGreaterThan(140);
		expect(r.parameters.c).toBeLessThan(160);
		expect(-1 / r.parameters.b).toBeGreaterThan(27);
		expect(-1 / r.parameters.b).toBeLessThan(33);
		const resid = y.map((yi, i) => yi - r.fitted[i]);
		const amp = cosineAmplitude(t, resid, 24);
		expect(Math.abs(amp - truthAmp) / truthAmp).toBeLessThan(0.05);
	});

	it('does better than the plain exponential, which assumes the baseline decays to 0', () => {
		const off = fitTrendSync(t, y, 'exponentialOffset');
		const plain = fitTrendSync(t, y, 'exponential');
		const ampOff = cosineAmplitude(
			t,
			y.map((yi, i) => yi - off.fitted[i]),
			24
		);
		const ampPlain = cosineAmplitude(
			t,
			y.map((yi, i) => yi - plain.fitted[i]),
			24
		);
		expect(Math.abs(ampOff - truthAmp)).toBeLessThan(Math.abs(ampPlain - truthAmp));
		expect(off.rmse).toBeLessThan(plain.rmse);
		expect(off.rSquared).toBeGreaterThan(plain.rSquared);
	});
});

describe("'exponentialOffset' through the async entry point", () => {
	it('runs the permutation test over the same fit', async () => {
		const x = seq(0, 30, 1);
		const y = x.map(model(20, -0.15, 5));
		const r = await fitTrend(x, y, 'exponentialOffset', {
			permuteTest: true,
			nPermutations: 49,
			seed: 3
		});
		expect(r.parameters.b).toBeCloseTo(-0.15, 8);
		expect(r.pValue).toBeLessThan(0.05);
	});
});
