import { describe, it, expect } from 'vitest';
import {
	legendBoxSize,
	buildOccupancy,
	coveredFraction,
	chooseLegendPlacement,
	insideCandidates,
	measureLabelWidths,
	avoidsData,
	mayMoveOutside,
	DATA_AVOIDING_POSITIONS,
	LEGACY_LEGEND_POSITION
} from './legendLayout.js';

const W = 400;
const H = 200;
const BOX = { boxW: 100, boxH: 50, margin: 10 };

/** Points filling the given rectangles of the plot area, one every 2 px. */
function occ(rects) {
	const px = [];
	const py = [];
	for (const [x0, y0, x1, y1] of rects) {
		for (let x = x0; x <= x1; x += 2) {
			for (let y = y0; y <= y1; y += 2) {
				px.push(x);
				py.push(y);
			}
		}
	}
	return buildOccupancy({ width: W, height: H, series: [{ px, py, radius: 1 }] });
}

describe('legendBoxSize', () => {
	it('matches the formula Legend.svelte always drew with', () => {
		const v = legendBoxSize({
			labelWidths: [50, 80],
			fontPx: 12,
			padding: 8,
			itemSpacing: 4,
			orientation: 'vertical'
		});
		// 25 icon + 4 gap + (80 + 2 + 4) + 16
		expect(v.width).toBe(131);
		// 2 lines of (12 + 4 + 4) + 16
		expect(v.height).toBe(56);
	});

	it('is empty with no items', () => {
		expect(legendBoxSize({ labelWidths: [], fontPx: 12, padding: 8, itemSpacing: 4 }).width).toBe(
			0
		);
	});
});

describe('measureLabelWidths', () => {
	it('estimates when there is no canvas, and grows with the text', () => {
		const [a, b] = measureLabelWidths(['ab', 'abcd'], 10, 'sans-serif');
		expect(b).toBeGreaterThan(a);
	});
});

describe('buildOccupancy', () => {
	it('marks the cells a sparse line passes through, not only its vertices', () => {
		const o = buildOccupancy({
			width: W,
			height: H,
			series: [{ px: [0, 400], py: [100, 100], line: true }]
		});
		expect(coveredFraction(o, 180, 96, 40, 8)).toBeGreaterThan(0);
	});

	it('breaks a line at a gap', () => {
		const o = buildOccupancy({
			width: W,
			height: H,
			series: [{ px: [0, NaN, 400], py: [100, NaN, 100], line: true }]
		});
		expect(coveredFraction(o, 180, 96, 40, 8)).toBe(0);
	});
});

describe('chooseLegendPlacement', () => {
	it('keeps the conventional top right when it is clear', () => {
		const p = chooseLegendPlacement({ occupancy: occ([]), plotW: W, plotH: H, ...BOX });
		expect(p).toMatchObject({ outside: false, name: 'topright', x: 290, y: 10 });
	});

	it('moves to a clear corner when the top right holds data', () => {
		const p = chooseLegendPlacement({
			occupancy: occ([[280, 0, 400, 80]]),
			plotW: W,
			plotH: H,
			...BOX
		});
		expect(p.name).toBe('topleft');
		expect(p.covered).toBe(0);
	});

	it('goes outside when data fill the plot and the plot can make room (the paper figure)', () => {
		const p = chooseLegendPlacement({
			occupancy: occ([[0, 0, 400, 200]]),
			plotW: W,
			plotH: H,
			...BOX,
			allowOutside: true
		});
		expect(p.outside).toBe(true);
	});

	it('takes the least-covered spot when it cannot go outside', () => {
		// Everything full except the bottom-left, which is half full.
		const p = chooseLegendPlacement({
			occupancy: occ([
				[0, 0, 400, 130],
				[120, 130, 400, 200],
				[0, 130, 50, 200]
			]),
			plotW: W,
			plotH: H,
			...BOX
		});
		expect(p.outside).toBe(false);
		expect(p.name).toBe('bottomleft');
	});
});

describe("'best' and 'auto'", () => {
	it('both search the marks; only auto may move outside', () => {
		expect(DATA_AVOIDING_POSITIONS).toEqual(['best', 'auto']);
		expect(avoidsData('best')).toBe(true);
		expect(avoidsData('auto')).toBe(true);
		for (const p of [
			'topright',
			'topleft',
			'bottomright',
			'bottomleft',
			'custom',
			'outsideright'
		]) {
			expect(avoidsData(p)).toBe(false);
		}
		expect(mayMoveOutside('auto')).toBe(true);
		expect(mayMoveOutside('best')).toBe(false);
		expect(LEGACY_LEGEND_POSITION).toBe('topright');
	});
});

// Exemplar study 18 (Archer et al. 2014, pooled z-scores against clock time): a 500 x 250
// scatterplot whose ~140 points reach every corner. Its legend sat top right over the data
// (new legends defaulted to 'topright'), and 'auto' moved it outside, halving the plot. The
// exemplar data stay out of the repo, so this is a synthetic equivalent: seeded points around
// a 24 h cosine over 18 to 46 h, z-scored, in the same plot area and legend box.
describe('study 18 regression (a full scatterplot)', () => {
	// mulberry32: a small seeded generator, so the points are the same on every run.
	function rng(seed) {
		let a = seed >>> 0;
		return () => {
			a = (a + 0x6d2b79f5) >>> 0;
			let t = a;
			t = Math.imul(t ^ (t >>> 15), t | 1);
			t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
			return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
		};
	}
	const PW = 410; // the 500 px figure less its left and right padding
	const PH = 170; // the 250 px figure less its top and bottom padding
	const LEGEND = { boxW: 171, boxH: 32, margin: 10 }; // one 'pooled_out_z_ARNTL' entry

	function study18Occupancy(seed) {
		const r = rng(seed);
		const t = [];
		const y = [];
		for (let i = 0; i < 140; i++) {
			const ti = 18 + 28 * r();
			// Box-Muller noise on a cosine peaking at 26 h
			const n = Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
			t.push(ti);
			y.push(0.9 * Math.cos((2 * Math.PI * (ti - 26)) / 24) + 0.8 * n);
		}
		const [lo, hi] = [Math.min(...y), Math.max(...y)];
		const px = t.map((v) => ((v - 17.5) / (46.5 - 17.5)) * PW);
		const py = y.map((v) => PH - ((v - lo) / (hi - lo)) * PH);
		return buildOccupancy({ width: PW, height: PH, series: [{ px, py, radius: 4 }] });
	}

	for (const seed of [18, 1804, 2014]) {
		it(`'best' stays inside, on the least-covered spot (seed ${seed})`, () => {
			const occupancy = study18Occupancy(seed);
			const covers = insideCandidates(PW, PH, LEGEND.boxW, LEGEND.boxH, LEGEND.margin).map((c) => ({
				...c,
				covered: coveredFraction(occupancy, c.x, c.y, LEGEND.boxW, LEGEND.boxH)
			}));
			const least = Math.min(...covers.map((c) => c.covered));
			// The plot is full: no spot is clear, so 'auto' would leave the plot area.
			expect(least).toBeGreaterThan(0.01);
			const auto = chooseLegendPlacement({
				occupancy,
				plotW: PW,
				plotH: PH,
				...LEGEND,
				allowOutside: true
			});
			expect(auto.outside).toBe(true);
			// 'best' (allowOutside false) takes the least-covered spot, ties to the earlier.
			const best = chooseLegendPlacement({ occupancy, plotW: PW, plotH: PH, ...LEGEND });
			expect(best.outside).toBe(false);
			expect(best.covered).toBe(least);
			expect(best.name).toBe(covers.find((c) => c.covered === least).name);
			// and never covers more than the old fixed top right did
			expect(best.covered).toBeLessThanOrEqual(covers[0].covered);
			// Seed 18 is the figure's shape: top right covers 8% of its box, bottom left 2%.
			if (seed === 18) expect(best.name).toBe('bottomleft');
		});
	}
});
