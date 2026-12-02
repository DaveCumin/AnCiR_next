import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mirror the Cosinor test setup: mock the core write-path and column lookup, and
// the Svelte input components the module script imports. computeNPCRA (npcra.js)
// is pure and separately tested — we use the REAL implementation here so this is
// a genuine end-to-end check of the table-process wrapper.
const mockColumns = {};
vi.mock('$lib/core/core.svelte', () => ({ core: { rawData: { set: vi.fn() } } }));
vi.mock('$lib/core/Column.svelte', () => ({ getColumnById: (id) => mockColumns[id] }));
vi.mock('$lib/components/inputs/NumberWithUnits.svelte', () => ({ default: {} }));
vi.mock('$lib/components/inputs/ControlInput.svelte', () => ({ default: {} }));

import { nonparametricRA, evaluateNPCRA, definition } from './NonparametricRA.svelte';

beforeEach(() => {
	Object.keys(mockColumns).forEach((k) => delete mockColumns[k]);
});

// A clean 7-day rest–activity rhythm at 1 h resolution: high (100) for the 10 h
// "active" window each day, low (10) otherwise. Perfectly periodic → high IS,
// low IV, M10 ≫ L5, RA = (100 − 10)/(100 + 10) ≈ 0.818.
function restActivity(days = 7) {
	const t = [];
	const y = [];
	for (let h = 0; h < days * 24; h++) {
		t.push(h);
		const hourOfDay = h % 24;
		y.push(hourOfDay >= 8 && hourOfDay < 18 ? 100 : 10);
	}
	return { t, y };
}

const previewOut = { npcrax: -1 };

describe('NonparametricRA — definition', () => {
	it('declares the expected id, inputs and scalar output ports', () => {
		expect(definition.displayName).toBe('Nonparametric RA');
		expect(definition.nodeSpec.id).toBe('tableprocess.nonparametricra');
		const inNames = definition.nodeSpec.inputs.map((i) => i.name);
		expect(inNames).toEqual(['xIN', 'yIN']);
		const outNames = definition.nodeSpec.outputs.map((o) => o.name);
		for (const key of ['IS', 'IV', 'RA', 'M10', 'L5', 'M10onset', 'L5onset']) {
			expect(outNames).toContain(key);
		}
		expect(definition.xOutKey).toBe('npcrax');
		expect(definition.yOutKeyPrefix).toBe('npcray_');
	});
});

describe('NonparametricRA — nonparametricRA()', () => {
	it('returns invalid when yIN is -1', async () => {
		const [, valid] = await nonparametricRA({ xIN: -1, yIN: -1, out: previewOut });
		expect(valid).toBe(false);
	});

	it('returns invalid when there are no y columns', async () => {
		const { t } = restActivity();
		mockColumns[1] = { type: 'number', getData: () => t };
		const [, valid] = await nonparametricRA({ xIN: 1, yIN: [], out: previewOut });
		expect(valid).toBe(false);
	});

	it('computes IS/IV/RA/M10/L5 for a clean rest–activity rhythm', async () => {
		const { t, y } = restActivity(7);
		mockColumns[1] = { type: 'number', getData: () => t };
		mockColumns[2] = { getData: () => y };

		const [result, valid] = await nonparametricRA({
			xIN: 1,
			yIN: [2],
			epochHours: 1,
			period: 24,
			mWindow: 10,
			lWindow: 5,
			out: previewOut
		});

		expect(valid).toBe(true);
		const res = result.perY[2];
		expect(res).toBeTruthy();
		// M10 sits in the active window, L5 in the rest window.
		expect(res.M10).toBeCloseTo(100, 5);
		expect(res.L5).toBeCloseTo(10, 5);
		expect(res.M10).toBeGreaterThan(res.L5);
		// RA = (M10 − L5)/(M10 + L5).
		expect(res.RA).toBeCloseTo((res.M10 - res.L5) / (res.M10 + res.L5), 6);
		// A perfectly repeating pattern is maximally stable and minimally variable.
		expect(res.IS).toBeGreaterThan(0.9);
		expect(res.IV).toBeGreaterThanOrEqual(0);
		expect(res.IV).toBeLessThan(1);
		// M10 onset should land inside the active window (08:00–18:00).
		expect(res.M10onset).toBeGreaterThanOrEqual(8);
		expect(res.M10onset).toBeLessThanOrEqual(18);
	});

	it('handles multiple y inputs, one result per series in yIN order', async () => {
		const { t, y } = restActivity(5);
		const yFlat = t.map(() => 42); // constant → degenerate but must not throw
		mockColumns[1] = { type: 'number', getData: () => t };
		mockColumns[2] = { getData: () => y };
		mockColumns[3] = { getData: () => yFlat };

		const { perY, anyValid, yINs } = evaluateNPCRA({
			xIN: 1,
			yIN: [2, 3],
			epochHours: 1,
			period: 24,
			mWindow: 10,
			lWindow: 5,
			out: previewOut
		});

		expect(anyValid).toBe(true);
		expect(yINs).toEqual([2, 3]);
		expect(perY[2]).toBeTruthy();
		expect(perY[3]).toBeTruthy();
		// Flat series: M10 === L5, so RA is 0 (or NaN if the denominator is 0).
		expect(perY[3].M10).toBeCloseTo(perY[3].L5, 6);
	});

	it('returns anyValid=false when the x column is empty', async () => {
		mockColumns[1] = { type: 'number', getData: () => [] };
		mockColumns[2] = { getData: () => [] };
		const { anyValid } = evaluateNPCRA({ xIN: 1, yIN: [2], out: previewOut });
		expect(anyValid).toBe(false);
	});
});

// FIT-8: IV now divides by the valid successive pairs; the node also says when more than 10%
// of the epochs are empty, since IS and IV then rest on a thinner record than it looks.
describe('NonparametricRA: missing-epoch warning (FIT-8)', () => {
	const args = { xIN: 1, yIN: [2], epochHours: 1, period: 24, out: previewOut };

	it('warns, naming the column and the share, when more than 10% of epochs are missing', () => {
		const { t, y } = restActivity(10);
		mockColumns[1] = { type: 'number', getData: () => t };
		mockColumns[2] = { name: 'wheel', getData: () => y.map((v, i) => (i % 5 === 2 ? null : v)) };
		const { warnings } = evaluateNPCRA(args);
		const w = warnings.find((m) => /epochs have no data/.test(m));
		expect(w).toMatch(/"wheel"/);
		expect(w).toMatch(/20% of the 1 h epochs/);
	});

	it('does not warn at 10% or less', () => {
		const { t, y } = restActivity(10);
		mockColumns[1] = { type: 'number', getData: () => t };
		mockColumns[2] = { name: 'wheel', getData: () => y.map((v, i) => (i % 10 === 2 ? null : v)) };
		expect(evaluateNPCRA(args).warnings.some((m) => /epochs have no data/.test(m))).toBe(false);
	});
});

describe('NonparametricRA — full days only (decision 2026-11-01)', () => {
	// 7.5 days whose extra half day is unlike the rest, so the partial day moves IS.
	function withPartialDay() {
		const { t, y } = restActivity(7);
		for (let h = 168; h < 180; h++) {
			t.push(h);
			y.push(55);
		}
		return { t, y };
	}
	it('defaults OFF (saved sessions), ON for a new node (newNodeArgs)', async () => {
		expect(definition.defaults.get('fullDays')?.val).toBe(false);
		// A function since 2026-11-30: it also starts the phase-reference following
		// (phaseReferenceAuto.svelte.js), unless the creator names a reference.
		// ... and, since 2026-12-02, days from midnight with the valid-day rule (npcraDays.js).
		const dayArgs = {
			dayStart: 'midnight',
			dayStartTime: '00:00',
			minValidHours: 16,
			minValidDays: 7
		};
		expect(definition.newNodeArgs()).toEqual({
			fullDays: true,
			...dayArgs,
			phaseReferenceAuto: true
		});
		expect(definition.newNodeArgs({ phaseReference: 'start' })).toEqual({
			fullDays: true,
			...dayArgs,
			phaseReferenceAuto: false
		});
		const { buildTableProcessDefaults } = await import('$lib/core/tpDefaults.js');
		expect(buildTableProcessDefaults({ defaults: definition.defaults, definition }).fullDays).toBe(
			true
		);
	});
	it('ON cuts to whole days; OFF (or absent) keeps the partial day', () => {
		const { t, y } = withPartialDay();
		mockColumns[1] = { type: 'number', getData: () => t };
		mockColumns[2] = { type: 'number', getData: () => y };
		const on = evaluateNPCRA({ xIN: 1, yIN: [2], fullDays: true }).perY[2];
		const off = evaluateNPCRA({ xIN: 1, yIN: [2], fullDays: false }).perY[2];
		const absent = evaluateNPCRA({ xIN: 1, yIN: [2] }).perY[2];
		expect(on.nEpochs).toBe(168);
		expect(on.IS).toBeCloseTo(1, 12); // the 7 clean days alone
		expect(off.nEpochs).toBe(180);
		expect(off.IS).toBeLessThan(0.99);
		expect(absent.IS).toBe(off.IS);
	});
	it('a record shorter than one period warns that nothing could be cut', () => {
		const t = Array.from({ length: 20 }, (_, i) => i);
		mockColumns[1] = { type: 'number', getData: () => t };
		mockColumns[2] = { type: 'number', getData: () => t.map((h) => (h < 10 ? 100 : 10)) };
		const r = evaluateNPCRA({ xIN: 1, yIN: [2], fullDays: true });
		expect(r.warnings.some((w) => w.startsWith('Full days only: the recording is shorter'))).toBe(
			true
		);
		const off = evaluateNPCRA({ xIN: 1, yIN: [2], fullDays: false });
		expect(off.warnings.some((w) => w.startsWith('Full days only'))).toBe(false);
	});
});

describe('NonparametricRA: day start and valid-day rule (review 2026-12-02)', () => {
	// 8 days hourly on a number x from 6 h, day 3 (x 48 to 72) holding 8 h of data.
	function gappy() {
		const t = Array.from({ length: 192 }, (_, i) => 6 + i);
		const y = t.map((x) => {
			if (x >= 50 && x < 66) return null;
			const h = x % 24;
			return h >= 8 && h < 20 ? 100 + (x % 7) : 10 + (x % 3);
		});
		return { t, y };
	}

	it('saved sessions: first sample, no rule, so the day args change nothing', () => {
		expect(definition.defaults.get('dayStart')?.val).toBe('first');
		expect(definition.defaults.get('minValidHours')?.val).toBe(0);
		expect(definition.defaults.get('minValidDays')?.val).toBe(0);
		const { t, y } = gappy();
		mockColumns[1] = { type: 'number', getData: () => t };
		mockColumns[2] = { type: 'number', getData: () => y };
		const absent = evaluateNPCRA({ xIN: 1, yIN: [2], fullDays: true }).perY[2];
		const stored = evaluateNPCRA({
			xIN: 1,
			yIN: [2],
			fullDays: true,
			dayStart: 'first',
			dayStartTime: '00:00',
			minValidHours: 0,
			minValidDays: 0
		}).perY[2];
		for (const k of ['IS', 'IV', 'RA', 'M10', 'L5', 'M10onset', 'L5onset']) {
			expect(stored[k]).toBe(absent[k]);
		}
		expect(stored.profile).toEqual(absent.profile);
	});

	it('a new node (midnight on a number x = x 0 h, 16 h, 7 days): the 8 h day is left out', () => {
		const { t, y } = gappy();
		mockColumns[1] = { type: 'number', getData: () => t };
		mockColumns[2] = { type: 'number', getData: () => y };
		const r = evaluateNPCRA({ xIN: 1, yIN: [2], fullDays: true, ...newDayArgs() });
		const res = r.perY[2];
		expect(res.days.map((d) => d.status)).toEqual([
			'partial',
			'kept',
			'hours',
			'kept',
			'kept',
			'kept',
			'kept',
			'kept',
			'partial'
		]);
		expect(res.daysKept).toBe(6);
		// 6 kept days < 7: computed, with a warning naming the count, the recommendation and
		// the source (only fewer than 2 are refused).
		expect(res.refused).toBe(false);
		expect(res.IS).toBeGreaterThan(0.9);
		expect(
			r.warnings.some((w) =>
				w.startsWith(
					'"column 2": 6 valid days with at least 16 h of data, fewer than the 7 recommended. Tonon et al. (2026, p.4)'
				)
			)
		).toBe(true);
		expect(r.warnings.some((w) => w.includes('left blank'))).toBe(false);
		expect(r.dayStart.label).toBe('days start at x = 0 h (x has no clock time)');
	});

	it('one valid day is refused: blank (NaN) ports, so no stale value is left behind', async () => {
		// x 6 to 55 h: a partial day, one whole day (24 to 48) and a partial day.
		const { t: tAll, y: yAll } = gappy();
		const t = tAll.slice(0, 50);
		const y = yAll.slice(0, 50);
		mockColumns[1] = { type: 'number', getData: () => t };
		mockColumns[2] = { type: 'number', getData: () => y };
		const ev = evaluateNPCRA({ xIN: 1, yIN: [2], fullDays: true, ...newDayArgs() });
		expect(ev.perY[2].daysKept).toBe(1);
		expect(ev.perY[2].refused).toBe(true);
		expect(
			ev.warnings.some((w) =>
				w.includes(
					'1 valid day with at least 16 h of data, so IS, IV, RA, M10 and L5 are left blank'
				)
			)
		).toBe(true);
		for (const id of [11, 12, 13, 14]) mockColumns[id] = { id };
		const { core } = await import('$lib/core/core.svelte');
		core.rawData.set.mockClear();
		const [result, valid] = await nonparametricRA({
			xIN: 1,
			yIN: [2],
			fullDays: true,
			...newDayArgs(),
			out: {
				npcrax: 11,
				IS: 12,
				IV: 13,
				npcray_2: 14,
				RA: -1,
				M10: -1,
				L5: -1,
				M10onset: -1,
				L5onset: -1
			}
		});
		expect(valid).toBe(true);
		expect(Number.isNaN(result.perY[2].IS)).toBe(true);
		const written = Object.fromEntries(core.rawData.set.mock.calls);
		expect(written[12]).toEqual([NaN]);
		expect(written[13]).toEqual([NaN]);
		expect(written[14].every(Number.isNaN)).toBe(true);
	});

	it('with the warning level at 5 the node computes on the 6 kept days, with no warning', () => {
		const { t, y } = gappy();
		mockColumns[1] = { type: 'number', getData: () => t };
		mockColumns[2] = { type: 'number', getData: () => y };
		const res = evaluateNPCRA({
			xIN: 1,
			yIN: [2],
			fullDays: true,
			...newDayArgs(),
			minValidDays: 5
		}).perY[2];
		expect(res.refused).toBe(false);
		expect(res.IS).toBeGreaterThan(0.9);
		// Onsets in "since first sample" (the node's reference on a number x): the 08:00 block
		// (midnight-folded) re-measured from x = 6: 2 h.
		expect(res.M10onset).toBe(2);
	});
});

function newDayArgs() {
	const { phaseReferenceAuto, fullDays, ...day } = definition.newNodeArgs();
	void phaseReferenceAuto;
	void fullDays;
	return day;
}
