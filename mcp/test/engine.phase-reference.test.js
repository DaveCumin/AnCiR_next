// A node with phase outputs called without a `phaseReference` reports clock time of day on a
// time x, as a node added from the app's palette does (review 2026-11-30, item 7; the app's
// own rule, tableProcesses/phaseReferenceAuto.svelte.js, run headless by fillOmittedArgs).
// A stated reference always wins, and a number x keeps "since first sample".
//
// The engine writes the resolved reference into the stored args, so the exported session, and
// with it the Python and R ports, compute from the same reference (the ports never read the
// flag; tools/parity pins that the references themselves agree: tp-cosinor-clock-reference,
// tp-npcra-clock-reference).
import { describe, it, expect, beforeAll } from 'vitest';
import { AncirSession, ensureRegistry } from '../src/engine/session.js';
import { core } from '$lib/core/core.svelte.js';
import { getColumnById } from '$lib/core/Column.svelte';

const H = 3600000;
// 5 days of 30 min samples from 08:00 UTC; the activity peaks at about 14:00 on the clock.
const T0 = Date.UTC(2024, 2, 4, 8);
const HOURS = Array.from({ length: 240 }, (_, i) => i / 2);
const Y = HOURS.map(
	(h) => 30 + 20 * Math.cos((2 * Math.PI * (h + 8 - 14)) / 24) + ((h * 7919) % 3)
);

beforeAll(async () => {
	await ensureRegistry();
}, 60000);

function columns(type) {
	return [
		type === 'time'
			? { name: 't', type: 'time', values: HOURS.map((h) => T0 + h * H) }
			: { name: 't', type: 'number', values: HOURS },
		{ name: 'y', type: 'number', values: Y }
	];
}
/**
 * Run `tool` in a session of its own and read what it stored and wrote straight away (the
 * engine's store is a singleton: the next session empties it).
 */
async function run(id, tool, args, type = 'time') {
	const s = new AncirSession(id);
	s.importColumns(columns(type));
	const r = await s.runTableProcess(tool, { xIN: 't', yIN: ['y'], ...args });
	const tp = core.tableProcesses.find((t) => t.id === r.tableProcessId);
	const values = {};
	for (const [key, colId] of Object.entries(tp?.args?.out ?? {})) {
		values[key] = getColumnById(colId)?.getData()?.[0];
	}
	return { r, stored: { ...(tp?.args ?? {}) }, values };
}
const outValue = (res, key) => res.values[key];
const wrap = (h, p) => ((h % p) + p) % p;

describe('Cosinor called without a phase reference', () => {
	const fixed = { useFixedPeriod: true, fixedPeriod: 24, nHarmonics: 1 };

	it('a time x: clock time of day, the same numbers as asking for it', async () => {
		const omitted = await run('pr-omitted', 'Cosinor', fixed);
		expect(omitted.r.valid, omitted.r.error).toBe(true);
		expect(omitted.stored).toMatchObject({ phaseReference: 'clock', phaseReferenceAuto: true });
		const acro = outValue(omitted, 'acrophase');

		const clock = await run('pr-clock', 'Cosinor', { ...fixed, phaseReference: 'clock' });
		expect(clock.stored).toMatchObject({ phaseReference: 'clock', phaseReferenceAuto: false });
		expect(outValue(clock, 'acrophase')).toBe(acro);

		const start = await run('pr-start', 'Cosinor', { ...fixed, phaseReference: 'start' });
		expect(start.stored).toMatchObject({ phaseReference: 'start', phaseReferenceAuto: false });
		// The record starts at 08:00 UTC (a zone-less epoch column reads as written).
		expect(acro).toBeCloseTo(wrap(outValue(start, 'acrophase') + 8, 24), 9);
		expect(acro).toBeCloseTo(14, 0);
		// Only the phases move.
		for (const key of ['mesor', 'amplitude', 'rsquared', 'pvalue'])
			expect(outValue(omitted, key), key).toBe(outValue(start, key));
	});

	it('a number x: hours after the first sample, and no clock-time warning', async () => {
		const res = await run('pr-number', 'Cosinor', fixed, 'number');
		expect(res.r.valid, res.r.error).toBe(true);
		expect(res.stored).toMatchObject({ phaseReference: 'start', phaseReferenceAuto: true });
		expect((res.r.warnings ?? []).filter((w) => /Clock time of day/.test(w))).toEqual([]);
	});
});

describe('the other nodes with a phase reference', () => {
	it('Nonparametric RA on a time x: onsets as clock time', async () => {
		const omitted = await run('pr-npcra', 'NonparametricRA', {});
		expect(omitted.r.valid, omitted.r.error).toBe(true);
		expect(omitted.stored).toMatchObject({ phaseReference: 'clock', phaseReferenceAuto: true });
		const start = await run('pr-npcra-start', 'NonparametricRA', { phaseReference: 'start' });
		for (const key of ['M10onset', 'L5onset'])
			expect(outValue(omitted, key), key).toBeCloseTo(wrap(outValue(start, key) + 8, 24), 9);
		for (const key of ['IS', 'IV', 'RA']) expect(outValue(omitted, key)).toBe(outValue(start, key));
	});

	for (const [tool, args] of [
		['AverageProfile', {}],
		['MovingAnalysis', { analysis: 'cosinor', windowSize: 48, stepSize: 24 }],
		['FitFunction', {}],
		['RectangularWave', {}],
		['DoubleLogistic', {}]
	]) {
		it(`${tool}: clock on a time x, start on a number x`, async () => {
			const onTime = await run(`pr-${tool}-t`, tool, args);
			expect(onTime.stored, tool).toMatchObject({
				phaseReference: 'clock',
				phaseReferenceAuto: true
			});
			const onNumber = await run(`pr-${tool}-n`, tool, args, 'number');
			expect(onNumber.stored, tool).toMatchObject({
				phaseReference: 'start',
				phaseReferenceAuto: true
			});
		});
	}
});

describe("the Worker's draft normalizer writes the same reference", () => {
	it('clock on a time x, start on a number x, and a stated reference is kept', async () => {
		const { normalizeSession } = await import('../src/emit/normalizer.js');
		const draft = (analyses) =>
			normalizeSession({
				columns: [
					{ name: 't', type: 'time', values: HOURS.map((h) => T0 + h * H) },
					{ name: 'hours', values: HOURS },
					{ name: 'y', values: Y }
				],
				analyses
			});
		const { session, errors } = draft([
			{ name: 'Cosinor', args: { xIN: 't', yIN: ['y'] } },
			{ name: 'Cosinor', args: { xIN: 'hours', yIN: ['y'] } },
			{ name: 'Cosinor', args: { xIN: 't', yIN: ['y'], phaseReference: 'start' } },
			{ name: 'NonparametricRA', args: { xIN: 't', yIN: ['y'] } },
			{ name: 'AverageProfile', args: { xIN: 't', yIN: ['y'] } }
		]);
		expect(errors).toEqual([]);
		expect(session.tableProcesses.map((tp) => tp.args.phaseReference)).toEqual([
			'clock',
			'start',
			'start',
			'clock',
			'clock'
		]);
	});
});
