import { describe, it, expect } from 'vitest';
import {
	MAD_CONSTANT,
	SN_CONSTANT,
	QN_CONSTANT,
	medianOfSorted,
	madScale,
	snScale,
	qnScale
} from './robustScale.js';
import { fastestRun } from '../../test/timing.js';

// The naive definitions, exactly as the analysis book computes them
// (ANALYSIS_BOOK/figures/ch04_preprocessing_figs.py, the worked example): the n x n matrix of
// |x_i - x_j| including the zero diagonal; Sn takes the high median over j of each row
// (0-based index n // 2 of the sorted row) and then the low median over i (index
// (n + 1) // 2 - 1); Qn takes the k-th smallest of the n(n - 1)/2 pairs i < j, with
// h = n // 2 + 1 and k = h(h - 1)/2. Large-sample constants, no small-sample correction.
function snNaive(x) {
	const n = x.length;
	const inner = x.map((xi) => {
		const row = x.map((xj) => Math.abs(xi - xj)).sort((a, b) => a - b);
		return row[Math.floor(n / 2)];
	});
	inner.sort((a, b) => a - b);
	return SN_CONSTANT * inner[Math.floor((n + 1) / 2) - 1];
}

function qnNaive(x) {
	const n = x.length;
	const pairs = [];
	for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) pairs.push(Math.abs(x[i] - x[j]));
	pairs.sort((a, b) => a - b);
	const h = Math.floor(n / 2) + 1;
	const k = (h * (h - 1)) / 2;
	return QN_CONSTANT * pairs[k - 1];
}

// A small seeded generator so the random comparisons are reproducible.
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

const BOOK = [12, 15, 11, 14, 13, 16, 250];

describe('robust scale estimators: the book worked example', () => {
	it('uses the large-sample constants', () => {
		expect(MAD_CONSTANT).toBe(1.4826);
		expect(SN_CONSTANT).toBe(1.1926);
		expect(QN_CONSTANT).toBe(2.2219);
	});

	it('scaled MAD = 1.4826 x 2 = 2.9652', () => {
		expect(madScale(BOOK)).toBeCloseTo(2.9652, 12);
	});

	it('Sn = 1.1926 x 2 = 2.3852', () => {
		expect(snScale(BOOK)).toBeCloseTo(2.3852, 12);
		expect(snNaive(BOOK)).toBeCloseTo(2.3852, 12);
	});

	it('Qn = 2.2219 x 2 = 4.4438', () => {
		expect(qnScale(BOOK)).toBeCloseTo(4.4438, 12);
		expect(qnNaive(BOOK)).toBeCloseTo(4.4438, 12);
	});

	it('does not depend on the order of the values', () => {
		const shuffled = [250, 16, 11, 13, 15, 12, 14];
		expect(madScale(shuffled)).toBe(madScale(BOOK));
		expect(snScale(shuffled)).toBe(snScale(BOOK));
		expect(qnScale(shuffled)).toBe(qnScale(BOOK));
	});

	it('does not modify its input', () => {
		const x = [...BOOK];
		madScale(x);
		snScale(x);
		qnScale(x);
		expect(x).toEqual(BOOK);
	});
});

describe('robust scale estimators: even n and edge cases', () => {
	it('MAD with even n averages the two middle deviations (as numpy.median)', () => {
		// median 2.5; deviations 1.5, 0.5, 0.5, 1.5, 97.5 ... -> [1, 2, 3, 4, 100, 5]
		// sorted [1,2,3,4,5,100], median 3.5, |dev| [2.5,1.5,0.5,0.5,1.5,96.5] -> median 1.5
		expect(madScale([1, 2, 3, 4, 100, 5])).toBeCloseTo(1.4826 * 1.5, 12);
	});

	it('Sn and Qn match the naive definition at even n', () => {
		const x = [1, 2, 3, 4, 100, 5];
		expect(snScale(x)).toBe(snNaive(x));
		expect(qnScale(x)).toBe(qnNaive(x));
	});

	it('empty input is NaN; Qn needs two values', () => {
		expect(madScale([])).toBeNaN();
		expect(snScale([])).toBeNaN();
		expect(qnScale([])).toBeNaN();
		expect(qnScale([5])).toBeNaN();
	});

	it('is 0 when more than half the values are identical', () => {
		const x = [0, 0, 0, 0, 0, 3, 9, 40];
		expect(madScale(x)).toBe(0);
		expect(snScale(x)).toBe(0);
		expect(qnScale(x)).toBe(0);
	});

	it('MAD and Sn are not 0 at exactly half identical, Qn follows its own pair count', () => {
		const x = [0, 0, 0, 0, 3, 9, 40, 41];
		expect(madScale(x)).toBeGreaterThan(0);
		expect(snScale(x)).toBe(snNaive(x));
		expect(qnScale(x)).toBe(qnNaive(x));
	});
});

describe('Sn and Qn: the fast algorithms equal the naive definition', () => {
	it('on random continuous data for every n from 2 to 80', () => {
		const rand = mulberry32(20261216);
		for (let n = 2; n <= 80; n++) {
			for (let rep = 0; rep < 5; rep++) {
				const x = Array.from({ length: n }, () => (rand() - 0.5) * 100);
				if (rep === 4) x[0] = 1e4; // an outlier
				expect(snScale(x), `Sn n=${n} rep=${rep}`).toBe(snNaive(x));
				expect(qnScale(x), `Qn n=${n} rep=${rep}`).toBe(qnNaive(x));
			}
		}
	});

	it('on heavily tied integer data (counts) for many n', () => {
		const rand = mulberry32(7);
		for (let n = 2; n <= 120; n += 1) {
			const x = Array.from({ length: n }, () =>
				rand() < 0.4 ? 0 : Math.floor(rand() * rand() * 12)
			);
			expect(snScale(x), `Sn n=${n}`).toBe(snNaive(x));
			expect(qnScale(x), `Qn n=${n}`).toBe(qnNaive(x));
		}
	});

	it('on a few larger samples, odd and even', () => {
		const rand = mulberry32(99);
		for (const n of [301, 400, 777, 1000]) {
			const x = Array.from({ length: n }, () => {
				const u = rand();
				return u < 0.05 ? rand() * 500 : Math.round((rand() + rand() + rand()) * 1000) / 100;
			});
			expect(snScale(x), `Sn n=${n}`).toBe(snNaive(x));
			expect(qnScale(x), `Qn n=${n}`).toBe(qnNaive(x));
		}
	});

	it('handles a 20 000 point column quickly (no n x n matrix)', () => {
		const rand = mulberry32(3);
		const x = Array.from({ length: 20000 }, () => rand() * 100);
		const {
			ms,
			value: [sn, qn]
		} = fastestRun(() => [snScale(x), qnScale(x)]);
		// For U(0, 100) both estimate the SD, 100 / sqrt(12) = 28.9, to within a few percent.
		expect(sn).toBeGreaterThan(27);
		expect(sn).toBeLessThan(31);
		expect(qn).toBeGreaterThan(27);
		expect(qn).toBeLessThan(31);
		expect(ms).toBeLessThan(2000);
	});
});

describe('medianOfSorted', () => {
	it('odd and even', () => {
		expect(medianOfSorted([1, 2, 9])).toBe(2);
		expect(medianOfSorted([1, 2, 4, 9])).toBe(3);
		expect(medianOfSorted([])).toBeNaN();
	});
});
