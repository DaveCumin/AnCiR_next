// Identity proof for the single-pass Lomb-Scargle sums.
//
// calculateLombScarglePower used to compute cos and sin of w(t - tau) twice per sample and
// frequency: once in the loop that projects the data on the two bases, and again in the loop
// that sums the bases. The two loops are now one, so each value is computed once. The claim is
// not "close": every power is the SAME DOUBLE as before, because each of the six Kahan sums
// still receives the same values in the same order.
//
// referenceLombScarglePower below is the implementation BEFORE that change, copied from commit
// 001d4eca (src/lib/utils/periodogram.js, calculateLombScarglePower). The code is verbatim;
// only the name is changed and the comment lines are left out. Do not edit it: it is the
// reference the optimised code is held to. validPairs, isFlatSeries, KahanSum and kahanMean
// were not changed and are imported.
import { describe, it, expect } from 'vitest';
import { validPairs } from './validPairs.js';
import { KahanSum, kahanMean } from './numerics.js';
import {
	calculateLombScarglePower,
	runPeriodogramCalculation,
	isFlatSeries,
	LS_DEGENERATE_BASIS,
	LS_MAX_GRID,
	LS_MAX_WORK,
	LS_OVERSAMPLING
} from './periodogram.js';

// ---- Pre-optimisation reference: code verbatim from 001d4eca. Do not edit. ----
function referenceLombScarglePower(times, values, frequencies, onProgress) {
	if (
		!times ||
		!values ||
		times.length < 2 ||
		values.length < 2 ||
		times.length !== values.length
	) {
		return new Array(frequencies.length).fill(NaN);
	}

	const { tt: t, yy: y } = validPairs(times, values);

	if (t.length === 0) return new Array(frequencies.length).fill(0);
	if (isFlatSeries(y)) return new Array(frequencies.length).fill(0);

	const yMean = kahanMean(y);

	const varSum = new KahanSum();
	for (let i = 0; i < y.length; i++) {
		const diff = y[i] - yMean;
		varSum.add(diff * diff);
	}
	const yVariance = varSum.value / (y.length - 1);

	if (!(yVariance > 0)) {
		return new Array(frequencies.length).fill(0);
	}

	const powers = frequencies.map((f, freqIndex) => {
		const omega = 2 * Math.PI * f;

		const twoOmega = 2 * omega;
		const cosAcc = new KahanSum();
		const sinAcc = new KahanSum();
		for (let i = 0; i < t.length; i++) {
			cosAcc.add(Math.cos(twoOmega * t[i]));
			sinAcc.add(Math.sin(twoOmega * t[i]));
		}
		const tau = Math.atan2(sinAcc.value, cosAcc.value) / twoOmega;

		const cosTermAcc = new KahanSum();
		const sinTermAcc = new KahanSum();
		for (let i = 0; i < y.length; i++) {
			const yDiff = y[i] - yMean;
			cosTermAcc.add(yDiff * Math.cos(omega * (t[i] - tau)));
			sinTermAcc.add(yDiff * Math.sin(omega * (t[i] - tau)));
		}

		const cosDenomAcc = new KahanSum();
		const sinDenomAcc = new KahanSum();
		const cosSumAcc = new KahanSum();
		const sinSumAcc = new KahanSum();
		for (let i = 0; i < t.length; i++) {
			const cosVal = Math.cos(omega * (t[i] - tau));
			const sinVal = Math.sin(omega * (t[i] - tau));
			cosDenomAcc.add(cosVal * cosVal);
			sinDenomAcc.add(sinVal * sinVal);
			cosSumAcc.add(cosVal);
			sinSumAcc.add(sinVal);
		}

		const cosTerm = cosTermAcc.value;
		const sinTerm = sinTermAcc.value;
		const n = t.length;
		const cosDenom = cosDenomAcc.value;
		const sinDenom = sinDenomAcc.value;
		const minSpread = LS_DEGENERATE_BASIS * n;
		const cosVaries = cosDenom - (cosSumAcc.value * cosSumAcc.value) / n > minSpread;
		const sinVaries = sinDenom - (sinSumAcc.value * sinSumAcc.value) / n > minSpread;
		const power =
			(cosVaries && cosDenom > 0 ? (cosTerm * cosTerm) / cosDenom : 0) +
			(sinVaries && sinDenom > 0 ? (sinTerm * sinTerm) / sinDenom : 0);

		if (onProgress && freqIndex % 10 === 0) {
			onProgress(freqIndex, frequencies.length);
		}
		const normalised = power / (2 * yVariance);
		return Number.isFinite(normalised) ? normalised : 0;
	});

	return powers;
}

// A seeded generator (mulberry32, as in src/lib/start/thumbnails.js), so a failure reproduces.
function mulberry32(seed) {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

// The first place two results differ, or null. Numbers are compared with Object.is (so the
// last bit, the sign of zero and NaN all count); arrays and objects are walked.
function firstDifference(a, b, path = 'result') {
	if (typeof a === 'number' || typeof b === 'number') {
		return Object.is(a, b) ? null : `${path}: ${a} vs ${b}`;
	}
	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b)) return `${path}: array vs not`;
		if (a.length !== b.length) return `${path}.length: ${a.length} vs ${b.length}`;
		for (let i = 0; i < a.length; i++) {
			if (i in a !== i in b) return `${path}[${i}]: hole vs value`;
			const d = firstDifference(a[i], b[i], `${path}[${i}]`);
			if (d) return d;
		}
		return null;
	}
	if (a && b && typeof a === 'object' && typeof b === 'object') {
		const ka = Object.keys(a);
		const kb = Object.keys(b);
		if (ka.join() !== kb.join()) return `${path}: keys ${ka} vs ${kb}`;
		for (const k of ka) {
			const d = firstDifference(a[k], b[k], `${path}.${k}`);
			if (d) return d;
		}
		return null;
	}
	return Object.is(a, b) ? null : `${path}: ${String(a)} vs ${String(b)}`;
}

// A call's outcome: its value, or the error it threw (an input both versions reject must be
// rejected the same way).
function outcome(fn) {
	try {
		return { value: fn() };
	} catch (e) {
		return { threw: `${e?.name}: ${e?.message}` };
	}
}

// ---- End of the reference. ----

const TIME_MODES = [
	'even',
	'oneGap',
	'gappy',
	'jitter',
	'veryUneven',
	'duplicates',
	'unsorted',
	'unixSeconds'
];

function makeSeries(mode, n, r) {
	const t = [];
	const dt = [1 / 60, 0.1, 0.25, 1, 2][Math.floor(r() * 5)];
	for (let i = 0; i < n; i++) {
		if (mode === 'even') t.push(i * dt);
		else if (mode === 'oneGap') t.push((i >= Math.floor(n / 3) ? i + 1 : i) * dt);
		else if (mode === 'gappy')
			t.push((t.length ? t[t.length - 1] : 0) + dt * (r() < 0.3 ? 2 + Math.floor(r() * 9) : 1));
		else if (mode === 'jitter') t.push(i * dt + r() * dt * 0.5);
		else if (mode === 'veryUneven')
			t.push((t.length ? t[t.length - 1] : -50) - dt * Math.log(1 - r()) * (r() < 0.1 ? 40 : 1));
		else if (mode === 'duplicates') t.push(Math.floor(i / 2) * dt);
		else if (mode === 'unsorted') t.push(r() * n * dt);
		else if (mode === 'unixSeconds') t.push(1.7e8 + i * dt + (r() < 0.1 ? dt : 0));
	}
	const period = [24, 24.3, 12, 1.604, 7][Math.floor(r() * 5)];
	const y = t.map((ti) => 50 + 40 * Math.sin((2 * Math.PI * ti) / period) + 20 * (r() - 0.5));
	return [t, y];
}

function addMissing(t, y, r, share) {
	const blanks = [NaN, null, undefined, '', '  '];
	const tt = t.slice();
	const yy = y.slice();
	for (let i = 0; i < tt.length; i++) {
		if (r() < share) yy[i] = blanks[Math.floor(r() * blanks.length)];
		if (r() < share / 3) tt[i] = blanks[Math.floor(r() * blanks.length)];
	}
	return [tt, yy];
}

function makeFrequencies(r) {
	const pick = (arr) => arr[Math.floor(r() * arr.length)];
	const kind = pick(['periods', 'periods', 'linear', 'random', 'odd']);
	const f = [];
	if (kind === 'periods') {
		const lo = pick([0.5, 2, 18]);
		const step = pick([0.1, 0.5, 1]);
		for (let p = lo; p <= lo + 30; p += step) f.push(1 / p);
	} else if (kind === 'linear') {
		for (let k = 1; k <= 60; k++) f.push(k / 240);
	} else if (kind === 'random') {
		for (let k = 0; k < 40; k++) f.push(r() * pick([0.01, 0.1, 1, 30]));
	} else {
		// Frequencies no grid would ask for; the answer must still be the old one. 1, 2, 4
		// and 10 per hour put every sample of an hourly or 0.25 h grid at one phase (the
		// degenerate-basis rule).
		f.push(0, -0.04, NaN, Infinity, 1e-12, 1e6, 1, 2, 4, 10, 0.5, 1 / 24, 1 / 3);
	}
	return f;
}

/** One direct comparison; also checks the progress calls are the same ones. */
function compareDirect(t, y, frequencies) {
	const calls = { want: [], got: [] };
	const want = outcome(() =>
		referenceLombScarglePower(t, y, frequencies, (i, n) => calls.want.push(i, n))
	);
	const got = outcome(() =>
		calculateLombScarglePower(t, y, frequencies, (i, n) => calls.got.push(i, n))
	);
	return firstDifference(got, want) ?? firstDifference(calls.got, calls.want, 'onProgress');
}

describe('calculateLombScarglePower is bit-identical to the two-loop version (001d4eca)', () => {
	it('seeded random series: every sampling pattern, missing cell and frequency list', () => {
		let withPower = 0;
		for (let seed = 1; seed <= 600; seed++) {
			const r = mulberry32(seed);
			const mode = TIME_MODES[seed % TIME_MODES.length];
			const n = seed % 7 === 0 ? Math.floor(r() * 5) : Math.floor(r() * 200);
			let [t, y] = makeSeries(mode, n, r);
			if (r() < 0.4) [t, y] = addMissing(t, y, r, 0.15);
			const f = makeFrequencies(r);
			expect(compareDirect(t, y, f), `seed ${seed}, ${mode}, n ${n}`).toBeNull();
			if (calculateLombScarglePower(t, y, f).some((p) => p > 0)) withPower++;
		}
		// Not passing by returning the early zeros: most cases have a real spectrum.
		expect(withPower).toBeGreaterThan(450);
	});

	it('tiny and degenerate inputs: n = 0 to 3, flat, all missing, ragged, strings', () => {
		const f = [1 / 30, 1 / 24, 1 / 12, 0.5, 1, 2, 0, NaN];
		const pair = (t, y) => [t, y];
		const inputs = [
			pair([], []),
			pair([0], [1]),
			pair([0, 1], [1, 2]),
			pair([0, 1], [2, 2]),
			pair([0, 1, 2], [1, 5, 2]),
			pair([0, 0, 0], [1, 5, 2]),
			pair([0, 1, 2, 3, 4, 5], [3, 3, 3, 3, 3, 3]),
			pair([0, 1, 2, 3, 4, 5], [3, 3 + 1e-15, 3, 3, 3, 3]),
			pair([0, 1, 2, 3], [NaN, null, undefined, '']),
			pair([0, 1, 2, 3], [1, null, 4, 3]),
			pair([null, 1, 2, 3, 4], [1, 2, 4, 3, 7]),
			pair([0, 1, 2], [1, 2]),
			pair([0, 1, 2, 3, 4], ['1', '2', '4', '3', '7']),
			pair(['0', '1', '2', '3', '4'], [1, 2, 4, 3, 7]),
			pair([0, 1, 2, 3, Infinity], [1, 2, 4, 3, 7]),
			pair([0, 1, 2, 3, 4], [1, 2, 4, 3, Infinity]),
			pair([0, 1, 2, 3, 4], [1e300, -1e300, 1e300, 3, 7]),
			pair([1e15, 1e15 + 1, 1e15 + 3, 1e15 + 4], [1, 2, 4, 3]),
			pair([0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5], [1, -1, 1, -1, 1, -1, 1, -1])
		];
		for (const [t, y] of inputs) expect(compareDirect(t, y, f), JSON.stringify([t, y])).toBeNull();
		expect(compareDirect(null, [1, 2], f)).toBeNull();
		expect(compareDirect([1, 2], undefined, f)).toBeNull();
		expect(compareDirect([0, 1, 2, 3], [1, 5, 2, 4], [])).toBeNull();
	});

	it('degenerate bases: periods that divide the sampling interval, and Nyquist', () => {
		// Every sample at one phase makes one basis constant; the rule that drops its term
		// reads the four basis sums, which now come out of the merged loop.
		for (const dt of [1, 0.5, 0.25, 1 / 6]) {
			const r = mulberry32(Math.round(dt * 1000));
			const t = [];
			for (let i = 0; i < 240; i++) if (r() > 0.1) t.push(i * dt);
			const y = t.map((ti) => Math.sin((2 * Math.PI * ti) / 24) + r());
			const f = [1 / dt, 2 / dt, 3 / dt, 0.5 / dt, 1 / (2 * dt), 1 / (3 * dt), 1 / 24];
			expect(compareDirect(t, y, f), `dt ${dt}`).toBeNull();
		}
	});
});

describe('the Lomb-Scargle periodogram is bit-identical on every grid path (001d4eca)', () => {
	// runPeriodogramCalculation builds the trial periods (lombScargleGrid: the requested grid,
	// a refined one, or a capped one) and reports the power at each. The grid code was not
	// touched; the powers on whatever grid it built must be the reference's at those periods.
	function comparePipeline(t, y, params) {
		const res = runPeriodogramCalculation({
			xData: t,
			yData: y,
			method: 'Lomb-Scargle',
			binSize: 0.25,
			alpha: 0.05,
			...params
		});
		const want = referenceLombScarglePower(
			t,
			y,
			res.x.map((p) => 1 / p)
		);
		return { diff: firstDifference(res.y, want, 'y'), res };
	}
	const requestedCount = (lo, hi, step) => Math.floor((hi - lo) / step) + 1;

	function signal(n, dt, seed, { gappy = false } = {}) {
		const r = mulberry32(seed);
		const t = [];
		const y = [];
		for (let i = 0; i < n; i++) {
			if (gappy && r() < 0.3) continue;
			const ti = i * dt + (gappy ? r() * dt * 0.3 : 0);
			t.push(ti);
			y.push(50 + 40 * Math.sin((2 * Math.PI * ti) / 24.3) + 20 * (r() - 0.5));
		}
		return [t, y];
	}

	it('the requested grid as it is (fine enough already)', () => {
		for (const gappy of [false, true]) {
			const [t, y] = signal(2016, 1 / 12, 11, { gappy });
			const { diff, res } = comparePipeline(t, y, {
				periodMin: 18,
				periodMax: 30,
				periodSteps: 0.1
			});
			expect(diff).toBeNull();
			expect(res.x.length).toBe(requestedCount(18, 30, 0.1));
			expect(res.lsOversampling).toBeGreaterThanOrEqual(LS_OVERSAMPLING * 0.999);
		}
	});

	it('a refined grid (periods added between the requested ones)', () => {
		for (const gappy of [false, true]) {
			const [t, y] = signal(2016, 1 / 12, 12, { gappy });
			const { diff, res } = comparePipeline(t, y, {
				periodMin: 1,
				periodMax: 48,
				periodSteps: 0.5
			});
			expect(diff).toBeNull();
			expect(res.x.length).toBeGreaterThan(requestedCount(1, 48, 0.5));
			expect(res.lsOversampling).toBeGreaterThanOrEqual(LS_OVERSAMPLING * 0.999);
		}
	});

	it('nothing added below the Nyquist period', () => {
		const [t, y] = signal(400, 1, 13);
		const { diff, res } = comparePipeline(t, y, { periodMin: 0.2, periodMax: 6, periodSteps: 0.2 });
		expect(diff).toBeNull();
		expect(res.x.filter((p) => p < 2).length).toBe(requestedCount(0.2, 1.8, 0.2));
		expect(res.x.length).toBeGreaterThan(requestedCount(0.2, 6, 0.2));
	});

	it('the work cap: a long record thins the refined grid (oversampling below 1)', () => {
		const [t, y] = signal(20000, 0.1, 14);
		const { diff, res } = comparePipeline(t, y, { periodMin: 1, periodMax: 48, periodSteps: 1 });
		expect(diff).toBeNull();
		expect(res.x.length).toBeLessThanOrEqual(Math.floor(LS_MAX_WORK / t.length));
		expect(res.x.length).toBeGreaterThan(requestedCount(1, 48, 1));
		expect(res.lsOversampling).toBeLessThan(1);
	});

	it('the grid cap, and a request already past it (nothing added)', () => {
		const [t, y] = signal(60, 6, 15, { gappy: true });
		// 0.01 to 30 h in 0.02 h steps is 1500 periods; a 0.001 h step is 30000, over LS_MAX_GRID.
		const capped = comparePipeline(t, y, { periodMin: 0.01, periodMax: 30, periodSteps: 0.02 });
		expect(capped.diff).toBeNull();
		const over = comparePipeline(t, y, { periodMin: 0.01, periodMax: 30, periodSteps: 0.001 });
		expect(over.diff).toBeNull();
		expect(over.res.x.length).toBeGreaterThan(LS_MAX_GRID);
		expect(over.res.x.length).toBe(requestedCount(0.01, 30, 0.001));
	});

	it('both backgrounds, and inputs with missing cells, give the reference powers', () => {
		const [t0, y0] = signal(600, 0.25, 16, { gappy: true });
		const [t, y] = addMissing(t0, y0, mulberry32(160), 0.1);
		for (const background of [undefined, 'white', 'red']) {
			const { diff, res } = comparePipeline(t, y, {
				periodMin: 4,
				periodMax: 40,
				periodSteps: 0.25,
				background
			});
			expect(diff, String(background)).toBeNull();
			expect(res.y.length).toBeGreaterThan(100);
		}
	});

	it('seeded random requests', () => {
		for (let seed = 1; seed <= 120; seed++) {
			const r = mulberry32(5000 + seed);
			const mode = TIME_MODES[seed % TIME_MODES.length];
			let [t, y] = makeSeries(mode, 20 + Math.floor(r() * 300), r);
			if (r() < 0.3) [t, y] = addMissing(t, y, r, 0.1);
			const periodMin = [0.5, 1, 4, 18, 20][Math.floor(r() * 5)];
			const periodMax = periodMin + [2, 8, 30][Math.floor(r() * 3)];
			const periodSteps = [0.05, 0.1, 0.25, 1][Math.floor(r() * 4)];
			const { diff } = comparePipeline(t, y, { periodMin, periodMax, periodSteps });
			expect(diff, `seed ${seed}, ${mode}`).toBeNull();
		}
	});
});
