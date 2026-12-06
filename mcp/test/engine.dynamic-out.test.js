// Dynamic-output processes now run with NO hand-written `out` (the server
// synthesises the per-input/per-param keys), and GroupComparison surfaces stats.
import { beforeAll, describe, expect, it } from 'vitest';
import { AncirSession, ensureRegistry } from '../src/engine/session.js';

const seq = (n, f) => Array.from({ length: n }, (_, i) => f(i));

beforeAll(async () => {
	await ensureRegistry();
});

function rhythmSession() {
	const s = new AncirSession('dyn');
	s.importColumns([
		{ name: 'x', values: seq(96, (i) => i) },
		{ name: 'y', values: seq(96, (i) => Math.cos((2 * Math.PI * i) / 24)) }
	]);
	return s;
}

describe('dynamic-output processes auto-seed their out keys', () => {
	it('RhythmicityAnalysis (periodogram) — no explicit out', async () => {
		const s = rhythmSession();
		const res = await s.runTableProcess('RhythmicityAnalysis', {
			xIN: 0,
			yIN: [1],
			analysis: 'periodogram',
			pgMethod: 'Lomb-Scargle',
			periodMin: 20,
			periodMax: 28,
			periodStep: 0.5,
			pgBinSize: 0.25,
			pgAlpha: 0.05
		});
		expect(res.valid).toBe(true);
		const keys = res.outputs.map((o) => o.key).sort();
		// The per-y spectrum plus the peak statistics the node's standalone mode adds, including
		// the Lomb-Scargle white-noise threshold power (v84.2), and, as a NEW node tests against
		// red noise (significanceBackgrounds.js), the AR(1) background and its outputs.
		expect(keys).toEqual([
			'1_period',
			'1_power',
			'1_red_background',
			'1_red_level',
			'stat_peak_period',
			'stat_peak_power',
			'stat_peak_pvalue',
			'stat_red_lag1',
			'stat_red_p',
			'stat_red_tau',
			'stat_threshold_power'
		]);
	});

	it('Split — segment keys from splitTimes, no explicit out', async () => {
		const s = new AncirSession('dyn-split');
		s.importColumns([
			{ name: 'x', values: seq(50, (i) => i) },
			{ name: 'y', values: seq(50, (i) => i * 10) }
		]);
		const res = await s.runTableProcess('Split', { xIN: 0, yIN: [1], splitTimes: [15, 30] });
		expect(res.valid).toBe(true);
		// 2 split points → 3 segments per Y.
		expect(res.outputs.map((o) => o.key).sort()).toEqual(['1_1', '1_2', '1_3']);
	});

	it('JoinData: jointime plus one key per A column and per unpaired B column', async () => {
		const s = new AncirSession('dyn-join');
		s.importColumns([
			{ name: 'tA', values: seq(4, (i) => i) },
			{ name: 'temp', values: seq(4, (i) => 10 + i) },
			{ name: 'tB', values: seq(8, (i) => i / 2 + 0.25) },
			{ name: 'Temp', values: seq(8, (i) => 20 + i) },
			{ name: 'rh', values: seq(8, (i) => 50 + i) }
		]);
		const res = await s.runTableProcess('JoinData', {
			aTimeIN: 0,
			aValuesIN: [1],
			bTimeIN: 2,
			bValuesIN: [3, 4]
		});
		expect(res.valid).toBe(true);
		expect(res.outputs.map((o) => o.key).sort()).toEqual(['joined_1', 'joined_4', 'jointime']);
	});

	it('JoinData with no times stacks A then B, with a source column by default', async () => {
		const s = new AncirSession('dyn-join-stack');
		s.importColumns([
			{ name: 'amplitude', values: [3, 1, 2] },
			{ name: 'Amplitude', values: [9, 8] }
		]);
		const res = await s.runTableProcess('JoinData', { aValuesIN: [0], bValuesIN: [1] });
		expect(res.valid).toBe(true);
		expect(res.outputs.map((o) => o.key).sort()).toEqual(['joined_0', 'source']);
	});

	it('Cosinor with free curves: curves 2..Ncurves get their own metric ports', async () => {
		const s = new AncirSession('dyn-cosinor-curves');
		s.importColumns([
			{ name: 'x', values: seq(168, (i) => i) },
			{
				name: 'y',
				values: seq(
					168,
					(i) =>
						50 +
						12 * Math.cos((2 * Math.PI * (i - 7)) / 24) +
						5 * Math.cos((2 * Math.PI * (i - 2)) / 8.5)
				)
			}
		]);
		const free = { xIN: 0, yIN: [1], useFixedPeriod: false, minPeriod: 4, maxPeriod: 30 };
		const two = await s.runTableProcess('Cosinor', { ...free, Ncurves: 2 });
		expect(two.valid).toBe(true);
		const byKey = Object.fromEntries(two.outputs.map((o) => [o.key, o]));
		for (const k of ['period_c2', 'amplitude_c2', 'acrophase_c2', 'bathyphase_c2']) {
			expect(byKey[k]?.length).toBe(1);
		}
		const periods = [byKey.period.preview[0], byKey.period_c2.preview[0]].sort((a, b) => a - b);
		expect(periods[0]).toBeCloseTo(8.5, 1);
		expect(periods[1]).toBeCloseTo(24, 1);
		// One curve (or a fixed period) adds none.
		const one = await s.runTableProcess('Cosinor', { ...free, Ncurves: 1 });
		expect(one.outputs.some((o) => /_c\d+$/.test(o.key))).toBe(false);
	});

	it('Fit waveform model, free cosinor curves: curves 2..Ncurves get their own ports', async () => {
		const s = new AncirSession('dyn-fit-curves');
		s.importColumns([
			{ name: 'x', values: seq(168, (i) => i) },
			{
				name: 'y',
				values: seq(
					168,
					(i) =>
						50 +
						12 * Math.cos((2 * Math.PI * (i - 7)) / 24) +
						5 * Math.cos((2 * Math.PI * (i - 2)) / 8.5)
				)
			}
		]);
		const free = {
			xIN: 0,
			yIN: [1],
			model: 'cosinor',
			useFixedPeriod: false,
			minPeriod: 4,
			maxPeriod: 30
		};
		const two = await s.runTableProcess('FitFunction', { ...free, Ncurves: 2 });
		expect(two.valid).toBe(true);
		const byKey = Object.fromEntries(two.outputs.map((o) => [o.key, o]));
		for (const k of ['period_c2', 'amplitude_c2', 'acrophase_c2']) {
			expect(byKey[k]?.length).toBe(1);
		}
		expect(byKey.bathyphase_c2).toBeUndefined();
		const periods = [byKey.period.preview[0], byKey.period_c2.preview[0]].sort((a, b) => a - b);
		expect(periods[0]).toBeCloseTo(8.5, 1);
		expect(periods[1]).toBeCloseTo(24, 1);
		// A fixed period (the default) adds none.
		const fixed = await s.runTableProcess('FitFunction', { xIN: 0, yIN: [1], Ncurves: 3 });
		expect(fixed.outputs.some((o) => /_c\d+$/.test(o.key))).toBe(false);
	});

	it('CollectColumns — per-input col_<id> keys', async () => {
		const s = new AncirSession('dyn-collect');
		s.importColumns([
			{ name: 'a', values: seq(10, (i) => i) },
			{ name: 'b', values: seq(10, (i) => i * 2) }
		]);
		const res = await s.runTableProcess('CollectColumns', { colIds: [0, 1] });
		expect(res.valid).toBe(true);
		expect(res.outputs.map((o) => o.key).sort()).toEqual(['col_0', 'col_1']);
	});

	it('LongToWide — value_<category> keys from the category column data', async () => {
		const s = new AncirSession('dyn-l2w');
		s.importColumns([
			{ name: 'cat', type: 'category', values: seq(60, (i) => i % 3) },
			{ name: 'time', values: seq(60, (i) => Math.floor(i / 3)) },
			{ name: 'val', values: seq(60, (i) => (i % 3) * 100 + Math.floor(i / 3)) }
		]);
		const res = await s.runTableProcess('LongToWide', { categoryIN: 0, timeIN: 1, valueIN: 2 });
		expect(res.valid).toBe(true);
		const keys = res.outputs.map((o) => o.key).sort();
		expect(keys).toContain('time');
		expect(keys).toContain('value_0');
		expect(keys).toContain('value_2');
	});
});

describe('GroupComparison surfaces statistics (no output columns)', () => {
	it('returns a stats object with a test name and groups', async () => {
		const s = new AncirSession('gc');
		s.importColumns([
			{ name: 'group', type: 'category', values: seq(60, (i) => i % 3) },
			{ name: 'value', values: seq(60, (i) => (i % 3) * 5 + (i % 7)) }
		]);
		const res = await s.runTableProcess('GroupComparison', {
			xIN: 0,
			yIN: [1],
			method: 'auto',
			alpha: 0.05
		});
		// GroupComparison now emits statistic/pvalue output columns AND returns the rich
		// comparison stats — both are surfaced.
		expect(res.valid).toBe(true);
		expect(res.outputs.map((o) => o.key)).toEqual(expect.arrayContaining(['statistic', 'pvalue']));
		expect(res.stats).toBeTruthy();
		expect(res.stats.comparisons).toBeTruthy();
		const first = Object.values(res.stats.comparisons)[0];
		expect(typeof first.test).toBe('string');
		expect(first.groupCount).toBeGreaterThanOrEqual(2);
	});
});

// A caller's own `out` seed (as the exemplar build scripts pass) is completed to the node's key
// set and nothing else is kept: the TableProcess constructor used to add the collected-mode
// `rhythmicityy_<y>` key, which the app's reconcile then dropped on load (studies 06, 10, 11,
// 19, 28 lost 7 to 53 columns each).
describe('a caller out seed for a dynamic-output node', () => {
	it('RhythmicityAnalysis keeps exactly the standalone keys', async () => {
		const s = rhythmSession();
		const res = await s.runTableProcess('RhythmicityAnalysis', {
			xIN: 0,
			yIN: [1],
			analysis: 'periodogram',
			pgMethod: 'Lomb-Scargle',
			periodMin: 20,
			periodMax: 28,
			periodStep: 0.5,
			// White noise, so the keys are the ones study 11 met (a new node is red).
			pgBackground: 'white',
			// Only the stats, as study 11 seeded it.
			out: { stat_peak_period: -1, stat_peak_power: -1, stat_peak_pvalue: -1 }
		});
		expect(res.valid).toBe(true);
		expect(res.outputs.map((o) => o.key).sort()).toEqual([
			'1_period',
			'1_power',
			'stat_peak_period',
			'stat_peak_power',
			'stat_peak_pvalue',
			'stat_threshold_power'
		]);
		const tp = s.exportSessionObject().tableProcesses.find((t) => t.id === res.tableProcessId);
		expect(Object.keys(tp.args.out).some((k) => k.startsWith('rhythmicityy_'))).toBe(false);
	});
});
