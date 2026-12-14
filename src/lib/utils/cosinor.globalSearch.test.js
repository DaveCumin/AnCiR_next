// The multi-cosine free-period fit must find a second component that has no periodogram peak
// of its own. Table II of Refinetti, Cornelissen and Halberg (2007, Biological Rhythm
// Research 38:275-325) is the case: 14 days hourly, 100 + 10 cos(2 pi t / 24 - pi)
// + 2 cos(2 pi t / 24.8 - pi) + 5 R (R uniform, zero mean, range 1). The 24.8 h component sits
// inside the 24 h peak's main lobe, so the fit used to start from the two highest periodogram
// peaks only and usually returned 24 h plus a spurious period near 21 h (both components in
// 9.6% of 500 series in the replication study). The deterministic pair screen in
// fitCosineCurves (cosinor.js, "Global search for N >= 2") fixes it. The series here are
// generated with a seeded PRNG; nothing is copied from the replication outputs.
import { describe, it, expect } from 'vitest';
import { fitCosineCurves } from './cosinor.js';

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

function tableII(seed) {
	const rnd = mulberry32(seed);
	const t = [];
	const y = [];
	for (let i = 1; i <= 336; i++) {
		t.push(i);
		y.push(
			100 +
				10 * Math.cos((2 * Math.PI * i) / 24 - Math.PI) +
				2 * Math.cos((2 * Math.PI * i) / 24.8 - Math.PI) +
				5 * (rnd() - 0.5)
		);
	}
	return { t, y };
}

const periods = (r) =>
	r.parameters.cosines.map((c) => (2 * Math.PI) / c.frequency).sort((a, b) => a - b);
// The replication's criterion: short component within 0.2 h of 24, long one in 24.3 to 25.3 h.
const foundBoth = (r) => {
	const [a, b] = periods(r);
	return Math.abs(a - 24) < 0.2 && b > 24.3 && b < 25.3;
};

describe('fitCosineCurves: global search for a close second component (Table II)', () => {
	const SERIES = 50;
	const opts = { minPeriod: 20, maxPeriod: 28 };

	it('periodogram-peak starts alone miss it in most series; the global search finds it', () => {
		let oldBoth = 0;
		let newBoth = 0;
		for (let s = 0; s < SERIES; s++) {
			const { t, y } = tableII(1000 + s);
			const old = fitCosineCurves(t, y, 2, { ...opts, globalSearch: false });
			const now = fitCosineCurves(t, y, 2, opts);
			if (foundBoth(old)) oldBoth++;
			if (foundBoth(now)) newBoth++;
			// The old starts are still tried, so the result can only improve.
			expect(now.rss).toBeLessThanOrEqual(old.rss * (1 + 1e-12));
		}
		// Reproduces the defect: the peak starts alone find both in a small minority.
		expect(oldBoth).toBeLessThan(SERIES * 0.3);
		expect(newBoth).toBeGreaterThanOrEqual(SERIES - 2);
	});

	it('is deterministic: the same series gives the same fit', () => {
		const { t, y } = tableII(7);
		const a = fitCosineCurves(t, y, 2, opts);
		const b = fitCosineCurves(t, y, 2, opts);
		expect(a.parameters).toEqual(b.parameters);
		expect(a.rss).toBe(b.rss);
	});

	it('keeps every component inside the user period range', () => {
		const { t, y } = tableII(11);
		const r = fitCosineCurves(t, y, 2, { minPeriod: 22, maxPeriod: 24.5 });
		for (const p of periods(r)) {
			expect(p).toBeGreaterThanOrEqual(22 * (1 - 1e-12));
			expect(p).toBeLessThanOrEqual(24.5 * (1 + 1e-12));
		}
	});

	it('three components: the close pair plus a 12 h component (greedy extension)', () => {
		const ok = (r) => {
			const [a, b, c] = periods(r);
			return Math.abs(a - 12) < 0.1 && Math.abs(b - 24) < 0.2 && c > 24.3 && c < 25.3;
		};
		let oldOk = 0;
		let newOk = 0;
		for (let s = 0; s < 20; s++) {
			const rnd = mulberry32(500 + s);
			const t = [];
			const y = [];
			for (let i = 1; i <= 336; i++) {
				t.push(i);
				y.push(
					100 +
						10 * Math.cos((2 * Math.PI * i) / 24 - Math.PI) +
						2.5 * Math.cos((2 * Math.PI * i) / 24.8 - Math.PI) +
						4 * Math.cos((2 * Math.PI * i) / 12 + 1) +
						5 * (rnd() - 0.5)
				);
			}
			const o = { minPeriod: 8, maxPeriod: 30 };
			const old = fitCosineCurves(t, y, 3, { ...o, globalSearch: false });
			const r = fitCosineCurves(t, y, 3, o);
			expect(r.rss).toBeLessThanOrEqual(old.rss * (1 + 1e-12));
			if (ok(old)) oldOk++;
			if (ok(r)) newOk++;
		}
		expect(oldOk).toBeLessThan(5);
		expect(newOk).toBeGreaterThanOrEqual(19);
	});

	it('a single start (useMultiStart false) or an initial guess skips the search', () => {
		const { t, y } = tableII(1000);
		const single = fitCosineCurves(t, y, 2, { ...opts, useMultiStart: false });
		const singleOld = fitCosineCurves(t, y, 2, {
			...opts,
			useMultiStart: false,
			globalSearch: false
		});
		expect(single.parameters).toEqual(singleOld.parameters);
		const guess = [10, (2 * Math.PI) / 24, -Math.PI, 2, (2 * Math.PI) / 21, -Math.PI, 100];
		const g = fitCosineCurves(t, y, 2, { ...opts, initialGuess: guess });
		const gOld = fitCosineCurves(t, y, 2, { ...opts, initialGuess: guess, globalSearch: false });
		expect(g.parameters).toEqual(gOld.parameters);
	});
});
