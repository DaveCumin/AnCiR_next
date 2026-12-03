// Moving Analysis windows on records that start at different times (study 36, 2026-12-03): a
// heart-rate record starting later than the others had its 15-day windows at different dates,
// with nothing said. A new node's windows start on multiples of the step from x = 0 (a number
// x) or local midnight (a time x), so nodes on different x columns share window times; a saved
// node (no `windowStart`) keeps its windows at its first sample.
import { beforeAll, describe, expect, it } from 'vitest';
import { AncirSession, ensureRegistry } from '../src/engine/session.js';
import { alignedFirstStart } from '$lib/utils/movinganalysis.js';

beforeAll(async () => {
	await ensureRegistry();
}, 60000);

const H = 3600000;
const wave = (t) => 10 + 5 * Math.sin((2 * Math.PI * t) / 24) + (Math.round(t * 7) % 5) / 10;

const firstBin = (s, r) => s.getColumnData(r.outputs.find((o) => o.key === 'movex').columnId)[0];

describe('Moving Analysis window starts', () => {
	it('alignedFirstStart: the first grid point at or after the first sample', () => {
		expect(alignedFirstStart(37.3, 0, 12)).toBe(48);
		expect(alignedFirstStart(36, 0, 12)).toBe(36);
		// A rounded first time just above a grid point stays on it.
		expect(alignedFirstStart(36.00004, 0, 12, 1 / 60)).toBe(36);
		expect(alignedFirstStart(-5, 0, 24)).toBe(0);
		expect(alignedFirstStart(3, 2, 4)).toBe(6);
	});

	for (const [label, type, conv] of [
		['number x (hours)', 'number', (h) => h],
		['time x', 'time', (h) => Date.UTC(2024, 0, 1) + h * H]
	]) {
		it(`${label}: two nodes on records starting at different times share window times`, async () => {
			const s = new AncirSession(`align-${type}`);
			const a = Array.from({ length: 24 * 10 }, (_, i) => i); // from 0 h
			const b = Array.from({ length: 24 * 8 }, (_, i) => 37.25 + i); // from 37.25 h
			s.importColumns([
				{ name: 'ta', type, values: a.map(conv), ...(type === 'time' ? { timeZone: 'UTC' } : {}) },
				{ name: 'ya', values: a.map(wave) },
				{ name: 'tb', type, values: b.map(conv), ...(type === 'time' ? { timeZone: 'UTC' } : {}) },
				{ name: 'yb', values: b.map(wave) }
			]);
			const args = { analysis: 'summary', windowSize: 24, stepSize: 12, binLabel: 'start' };
			const ra = await s.runTableProcess('MovingAnalysis', { xIN: 'ta', yIN: ['ya'], ...args });
			const rb = await s.runTableProcess('MovingAnalysis', { xIN: 'tb', yIN: ['yb'], ...args });
			expect(ra.valid, ra.error).toBe(true);
			expect(rb.valid, rb.error).toBe(true);
			const xa = firstBin(s, ra);
			const xb = firstBin(s, rb);
			// b's first window starts at 48 h, on a's grid (0, 12, 24, 36, 48, ...).
			const diffH = type === 'time' ? (Number(new Date(xb)) - Number(new Date(xa))) / H : xb - xa;
			expect(diffH).toBeCloseTo(48, 6);

			// A saved node (windowStart absent = first sample) keeps its windows at 37.25 h.
			const rf = await s.runTableProcess('MovingAnalysis', {
				xIN: 'tb',
				yIN: ['yb'],
				...args,
				windowStart: 'first'
			});
			const xf = firstBin(s, rf);
			const diffF = type === 'time' ? (Number(new Date(xf)) - Number(new Date(xa))) / H : xf - xa;
			expect(diffF).toBeCloseTo(37.25, 6);
		});
	}
});
