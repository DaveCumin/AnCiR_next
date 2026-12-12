/**
 * Node level, on the real fits: the Rectangular Wave and Double Logistic nodes warn when the
 * fitted curve does not reach its plateaus, and carry the curve's own amplitude and level
 * (2026-12-13, utils/plateauFit.js).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockColumns } = vi.hoisted(() => ({ mockColumns: {} }));

vi.mock('$lib/core/core.svelte', () => ({
	core: { rawData: { set: vi.fn(), delete: vi.fn(), has: vi.fn(), get: vi.fn() } }
}));
vi.mock('$lib/core/Column.svelte', () => ({
	getColumnById: (id) => mockColumns[id],
	removeColumn: vi.fn(),
	Column: class {
		constructor() {
			this.id = -1;
			this.name = '';
			this.type = 'number';
			this.data = -1;
		}
	}
}));
vi.mock('$lib/components/inputs/NumberWithUnits.svelte', () => ({ default: {} }));
vi.mock('$lib/components/inputs/ColumnSelector.svelte', () => ({ default: {} }));

import { rectangularwave } from './RectangularWave.svelte';
import { doublelogistic } from './DoubleLogistic.svelte';

const W = (2 * Math.PI) / 24;
const t = Array.from({ length: 168 }, (_, i) => i);
const sine = t.map((x) => 6 + 5 * Math.cos(W * (x - 6)));
const square = t.map((x) => ((((x - 6) % 24) + 24) % 24 < 12 ? 11 : 1));
const PLATEAU = 'does not reach its plateaus';

beforeEach(() => {
	Object.keys(mockColumns).forEach((k) => delete mockColumns[k]);
	mockColumns[1] = { id: 1, name: 't', type: 'number', getData: () => t, hoursSinceStart: t };
	mockColumns[2] = { id: 2, name: 'sine', type: 'number', getData: () => sine };
	mockColumns[3] = { id: 3, name: 'square', type: 'number', getData: () => square };
});

describe('Rectangular Wave node', () => {
	const run = () =>
		rectangularwave({
			xIN: 1,
			yIN: [2, 3],
			outputX: -1,
			fixOmega: true,
			fixedPeriod: 24,
			out: { rectwavex: -1, rectwavey_2: -1, rectwavey_3: -1 }
		});

	it('warns for the sine only, and names what to read', () => {
		const [result, valid] = run();
		expect(valid).toBe(true);
		const w = result.warnings.filter((s) => s.includes(PLATEAU));
		expect(w).toHaveLength(1);
		expect(w[0]).toContain('"sine"');
		expect(w[0]).toContain('the data are not rectangular');
		expect(w[0]).toContain('(5.000 and 6.000)');
	});

	it('carries the curve: amplitude 5 and midline 6 for both, A only for the square', () => {
		const [result] = run();
		const s = result.y_results[2].fitResult;
		expect(s.curve.amplitude).toBeCloseTo(5, 3);
		expect(s.curve.midline).toBeCloseTo(6, 3);
		expect(s.parameters.A).toBeGreaterThan(100);
		const q = result.y_results[3].fitResult;
		expect(Math.abs(q.curve.amplitude - q.parameters.A)).toBeLessThan(1e-9);
		expect(Math.abs(q.curve.midline - q.parameters.M)).toBeLessThan(1e-9);
	});
});

describe('Double Logistic node', () => {
	const run = () =>
		doublelogistic({
			xIN: 1,
			yIN: [2, 3],
			outputX: -1,
			fixPeriod: true,
			fixedPeriod: 24,
			out: { dlogx: -1, dlogy_2: -1, dlogy_3: -1 }
		});

	it('warns for the sine only, and names what to read', async () => {
		const [result, valid] = await run();
		expect(valid).toBe(true);
		const w = result.warnings.filter((s) => s.includes(PLATEAU));
		expect(w).toHaveLength(1);
		expect(w[0]).toContain('"sine"');
		expect(w[0]).toContain('the data are not plateau-shaped');
	});

	it('carries the curve: height 10 from 1 for both, A and M only for the square', async () => {
		const [result] = await run();
		const s = result.y_results[2].fitResult;
		expect(Math.abs(s.curve.height - 10)).toBeLessThan(4e-3);
		expect(Math.abs(s.curve.min - 1)).toBeLessThan(4e-3);
		expect(s.parameters.A).toBeGreaterThan(30);
		const q = result.y_results[3].fitResult;
		expect(Math.abs(q.curve.height - q.parameters.A)).toBeLessThan(1e-2);
		expect(Math.abs(q.curve.min - q.parameters.M)).toBeLessThan(1e-2);
	});
});
