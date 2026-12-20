// Identity proof for the loess neighbour walk.
//
// loess used to build and sort all n distances for every point (O(n^2 log n)). For finite x
// in non-decreasing order it now finds each point's h nearest neighbours by walking outwards
// from the point; any other x keeps the sort. The claim is not "close": every smoothed value
// is the SAME DOUBLE as before, because the same neighbours are summed in the same order
// (distance, then index: the order of the old stable sort).
//
// referenceLoess below is the implementation BEFORE that change, copied verbatim from commit
// 001d4eca (src/lib/utils/smoothing.js, loess and its _tricubeWeight; only the name loess is
// changed). Do not edit it: it is the reference the optimised code is held to.
//
// loess has one option, the bandwidth (the share of the points in each local fit). It has no
// degree or robustness-iteration option: the fit is always a weighted straight line, one pass.
import { describe, it, expect } from 'vitest';
import { loess, smoothArrays } from './smoothing.js';

// ---- Pre-optimisation reference: verbatim from 001d4eca. Do not edit. ----
function _tricubeWeight(u) {
	if (u >= 1) return 0;
	return Math.pow(1 - Math.pow(u, 3), 3);
}

function referenceLoess(x, y, bandwidth = 0.3) {
	const n = x.length;
	const result = new Array(n);
	const h = Math.max(Math.floor(bandwidth * n), 1);

	for (let i = 0; i < n; i++) {
		const xi = x[i];
		const distances = x.map((xj, j) => ({ dist: Math.abs(xi - xj), index: j }));
		distances.sort((a, b) => a.dist - b.dist);
		const neighbors = distances.slice(0, h);
		const maxDist = neighbors[neighbors.length - 1].dist;
		const weights = neighbors.map((nb) => _tricubeWeight(nb.dist / (maxDist || 1)));

		let sumW = 0,
			sumWX = 0,
			sumWY = 0,
			sumWXX = 0,
			sumWXY = 0;
		for (let j = 0; j < neighbors.length; j++) {
			const idx = neighbors[j].index;
			const w = weights[j];
			const xj = x[idx];
			const yj = y[idx];
			sumW += w;
			sumWX += w * xj;
			sumWY += w * yj;
			sumWXX += w * xj * xj;
			sumWXY += w * xj * yj;
		}

		const denom = sumW * sumWXX - sumWX * sumWX;
		if (Math.abs(denom) < 1e-10) {
			result[i] = sumWY / sumW;
		} else {
			const slope = (sumW * sumWXY - sumWX * sumWY) / denom;
			const intercept = (sumWY - slope * sumWX) / sumW;
			result[i] = slope * xi + intercept;
		}
	}
	return result;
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

const BANDWIDTHS = [0.3, 0.01, 0.05, 0.1, 0.2, 0.5, 0.75, 0.999, 1, 1.5, 0, -0.2, Infinity];

const X_MODES = [
	'even',
	'uneven',
	'integers',
	'duplicates',
	'manyDuplicates',
	'symmetricTies',
	'roundingTies',
	'clusters',
	'negative',
	'allEqual',
	'unsorted',
	'descending'
];

function makeX(mode, n, r) {
	const x = [];
	for (let i = 0; i < n; i++) {
		if (mode === 'even') x.push(i * 0.1);
		else if (mode === 'uneven') x.push(i * 0.1 + r() * 0.09);
		// Whole numbers: the points k steps left and right of a point are EXACTLY as far.
		else if (mode === 'integers') x.push(i);
		else if (mode === 'duplicates') x.push(Math.floor(i / 3) * 0.5);
		else if (mode === 'manyDuplicates') x.push(Math.floor(r() * 4));
		else if (mode === 'symmetricTies') x.push(Math.floor(r() * n * 0.6) * 0.25);
		// Different x at the SAME rounded distance: from a point near 1, the points at
		// k * 1e-17 are all exactly 1 away (1 - 1e-17 rounds to 1).
		else if (mode === 'roundingTies') {
			// A third group further off keeps the tied points inside the window (the furthest
			// neighbour has weight 0, so ties AT the edge of the window cannot show an order).
			if (i < n / 3) x.push(Math.floor(r() * 5) * 1e-17);
			else if (i < (2 * n) / 3) x.push(1 + Math.floor(r() * 4) * 2.220446049250313e-16);
			else x.push(3 + r());
		} else if (mode === 'clusters')
			x.push(Math.floor(r() * 4) * 100 + r() * (r() < 0.5 ? 1e-9 : 1));
		else if (mode === 'negative') x.push(-500 + i * 0.37 + (r() < 0.2 ? 0 : r() * 0.3));
		else if (mode === 'allEqual') x.push(4.2);
		else if (mode === 'unsorted') x.push(r() < 0.5 ? Math.floor(r() * n) : r() * n);
		else if (mode === 'descending') x.push((n - i) * 0.1);
	}
	if (mode !== 'unsorted' && mode !== 'descending') x.sort((a, b) => a - b);
	return x;
}

function compare(x, y, bandwidth) {
	const want = outcome(() =>
		bandwidth === undefined ? referenceLoess(x, y) : referenceLoess(x, y, bandwidth)
	);
	const got = outcome(() => (bandwidth === undefined ? loess(x, y) : loess(x, y, bandwidth)));
	return firstDifference(got, want);
}

/** Would loess take the neighbour walk for this x? (The rule in loess, restated.) */
function isWalkable(x) {
	if (!Array.isArray(x) || x.length === 0) return false;
	for (let i = 0; i < x.length; i++) {
		if (!Number.isFinite(x[i]) || (i > 0 && !(x[i] >= x[i - 1]))) return false;
	}
	return Number.isFinite(x[x.length - 1] - x[0]);
}

describe('loess is bit-identical to the sort-per-point version (001d4eca)', () => {
	it('seeded random x of every pattern, at every bandwidth', () => {
		let walked = 0;
		let sorted = 0;
		for (let seed = 1; seed <= 1200; seed++) {
			const r = mulberry32(seed);
			const mode = X_MODES[seed % X_MODES.length];
			const n = seed % 9 === 0 ? Math.floor(r() * 5) : Math.floor(r() * 70);
			const x = makeX(mode, n, r);
			const y = x.map((xi) => Math.sin(xi / 4) * 10 + r());
			for (const bandwidth of BANDWIDTHS) {
				expect(
					compare(x, y, bandwidth),
					`seed ${seed}, ${mode}, n ${n}, bandwidth ${bandwidth}`
				).toBeNull();
			}
			// A bandwidth that cuts the neighbour list at every possible place.
			const k = 1 + Math.floor(r() * (n + 2));
			expect(compare(x, y, (k + 0.5) / Math.max(n, 1)), `seed ${seed}, ${mode}, k ${k}`).toBeNull();
			if (isWalkable(x)) walked++;
			else sorted++;
		}
		// Both ways of finding the neighbours are compared, not one of them.
		expect(walked).toBeGreaterThan(800);
		expect(sorted).toBeGreaterThan(150);
	});

	it('every neighbour count from 1 to n, on x full of ties', () => {
		for (const mode of [
			'integers',
			'symmetricTies',
			'roundingTies',
			'manyDuplicates',
			'duplicates',
			'uneven'
		]) {
			for (let seed = 1; seed <= 6; seed++) {
				const r = mulberry32(700 + seed);
				const n = 24 + seed;
				const x = makeX(mode, n, r);
				const y = x.map(() => r() * 100 - 50);
				expect(isWalkable(x)).toBe(true);
				for (let k = 0; k <= n + 1; k++) {
					expect(compare(x, y, (k + 0.5) / n), `${mode} seed ${seed} k ${k}`).toBeNull();
				}
			}
		}
	});

	it('different x at the same rounded distance come out in index order', () => {
		// From x = 1 the four points near 0 are all exactly 1 away (1 - 3e-17 rounds to 1). A
		// walk that grouped the left-hand ties by equal x, not equal distance, would take them
		// right to left; the sort took them in index order. The points at 5 and 6 keep them
		// inside the window, where their weights are not 0 and the order of the sum shows.
		const x = [0, 1e-17, 2e-17, 3e-17, 1, 1, 1 + 2.220446049250313e-16, 2, 5, 6];
		for (let seed = 1; seed <= 25; seed++) {
			const r = mulberry32(4100 + seed);
			const y = x.map(() => (r() - 0.5) * 10 ** Math.floor(r() * 6));
			for (let k = 0; k <= x.length + 1; k++) {
				expect(compare(x, y, (k + 0.5) / x.length), `seed ${seed} k ${k}`).toBeNull();
			}
		}
		// (Checked once by breaking the walk that way: this case and the two above fail.)
	});

	it('tiny inputs: n = 0, 1, 2, 3', () => {
		const pair = (x, y) => [x, y];
		const inputs = [
			pair([], []),
			pair([5], [2]),
			pair([5, 5], [2, 3]),
			pair([5, 6], [2, 3]),
			pair([6, 5], [2, 3]),
			pair([1, 2, 3], [2, 3, 9]),
			pair([1, 1, 3], [2, 3, 9]),
			pair([1, 3, 3], [2, 3, 9]),
			pair([2, 2, 2], [2, 3, 9]),
			pair([3, 1, 2], [2, 3, 9]),
			pair([-0, 0, 0], [2, 3, 9]),
			pair([0, -0, 1], [2, 3, 9])
		];
		for (const [x, y] of inputs) {
			expect(compare(x, y, undefined), JSON.stringify([x, y])).toBeNull();
			for (const bandwidth of BANDWIDTHS) {
				expect(compare(x, y, bandwidth), JSON.stringify([x, y, bandwidth])).toBeNull();
			}
		}
	});

	it('x that is not finite, not in order or not a plain array, and odd y (the sort path)', () => {
		const y7 = [3, -1, 4, 1, -5, 9, 2];
		const xs = [
			[0, 1, NaN, 3, 4, 5, 6],
			[0, 1, null, 3, 4, 5, 6],
			[0, 1, undefined, 3, 4, 5, 6],
			[0, 1, '', 3, 4, 5, 6],
			[0, 1, 2, 3, 4, 5, Infinity],
			[-Infinity, 1, 2, 3, 4, 5, 6],
			[-Infinity, 1, 2, 3, 4, 5, Infinity],
			[-1e308, -1, 0, 1, 2, 3, 1e308],
			['0', '1', '2', '3', '4', '5', '6'],
			[0, 1, 2, '3', 4, 5, 6],
			[6, 5, 4, 3, 2, 1, 0],
			[0, 2, 1, 3, 5, 4, 6],
			// A sparse array (a hole at index 2).
			[0, 1, , 3, 4, 5, 6], // eslint-disable-line no-sparse-arrays
			Float64Array.from([0, 1, 2, 3, 4, 5, 6]),
			Float64Array.from([0, 1, 1, 3, 3, 5, 6])
		];
		for (const x of xs) {
			expect(isWalkable(x)).toBe(false);
			for (const bandwidth of [undefined, 0.3, 0.5, 1, 0.01]) {
				expect(compare(x, y7, bandwidth), `${String(x)} bandwidth ${bandwidth}`).toBeNull();
			}
		}
		const x7 = [0, 1, 2, 2, 4, 5, 6];
		const ys = [
			[3, NaN, 4, 1, -5, 9, 2],
			[3, null, 4, 1, undefined, 9, 2],
			[3, -1, 4],
			[],
			['3', '-1', '4', '1', '-5', '9', '2'],
			[3, Infinity, 4, 1, -Infinity, 9, 2],
			[1e308, -1e308, 1e308, 1e308, -1e308, 9, 2],
			Float64Array.from(y7)
		];
		for (const y of ys) {
			for (const bandwidth of [undefined, 0.3, 0.5, 1, 0.01]) {
				expect(compare(x7, y, bandwidth), `y ${String(y)} bandwidth ${bandwidth}`).toBeNull();
			}
		}
	});

	it('a bandwidth that is not a usable number fails, or works, as it did', () => {
		const x = [0, 1, 2, 2, 4, 5, 6];
		const y = [3, -1, 4, 1, -5, 9, 2];
		for (const bandwidth of [NaN, null, '0.5', 'wide', {}, [], true, -Infinity]) {
			expect(compare(x, y, bandwidth), `bandwidth ${String(bandwidth)}`).toBeNull();
			expect(compare([], [], bandwidth), `empty, bandwidth ${String(bandwidth)}`).toBeNull();
		}
		// NaN neighbours is an error in both (there is no furthest neighbour to scale by).
		expect(outcome(() => loess(x, y, NaN)).threw).toMatch(/TypeError/);
	});

	it('through smoothArrays, on larger sorted series (the case the change is for)', () => {
		for (const [n, mode] of [
			[1500, 'even'],
			[1500, 'uneven'],
			[1500, 'duplicates'],
			[900, 'integers']
		]) {
			const r = mulberry32(n);
			const x = makeX(mode, n, r);
			const y = x.map((xi) => Math.sin(xi / 4) * 10 + r());
			expect(isWalkable(x)).toBe(true);
			for (const options of [{}, { loessBandwidth: 0.1 }, { loessBandwidth: 0.75 }]) {
				const got = smoothArrays(x, y, 'loess', options).y_out;
				const want = referenceLoess(x, y, options.loessBandwidth ?? 0.3);
				expect(firstDifference(got, want), `${mode} ${JSON.stringify(options)}`).toBeNull();
			}
		}
	});
});
