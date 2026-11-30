// @ts-nocheck
// How a node card shows its metric rows (review 2026-11-30, items 7 and 8): duplicate rows
// hidden, dashes explained, clock-time phases marked. Display only: no port is removed.
import { describe, it, expect } from 'vitest';
import {
	metricRowHidden,
	metricEmptyReason,
	metricEmptyNotes,
	metricIsClockTime,
	FIXED_PERIOD_REASON,
	PERMUTATION_REASON
} from './metricDisplay.js';

const COSINOR_KEYS = [
	'period',
	'mesor',
	'amplitude',
	'acrophase',
	'amplitude_h1',
	'acrophase_h1',
	'bathyphase_h1',
	'amplitude_ciLow',
	'amplitude_ciHigh',
	'acrophase_ciLow',
	'acrophase_ciHigh',
	'rsquared',
	'pvalue',
	'perm_pvalue',
	'bathyphase',
	'phase_angle'
];
const hidden = (args) => COSINOR_KEYS.filter((k) => metricRowHidden('Cosinor', k, args));
const H1 = ['amplitude_h1', 'acrophase_h1', 'bathyphase_h1'];

describe('metricRowHidden', () => {
	it('Cosinor: the H1 rows repeat the main ones with one curve or one harmonic', () => {
		expect(hidden({ useFixedPeriod: false, Ncurves: 1 })).toEqual(H1);
		expect(hidden({ useFixedPeriod: false, Ncurves: 3 })).toEqual(H1);
		expect(hidden({ useFixedPeriod: true, nHarmonics: 1 })).toEqual(H1);
		expect(hidden({})).toEqual(H1);
	});

	it('Cosinor: with several harmonics the H1 rows differ, so they show', () => {
		expect(hidden({ useFixedPeriod: true, nHarmonics: 2 })).toEqual([]);
	});

	it('never hides a per-curve row, or a row of another node', () => {
		expect(metricRowHidden('Cosinor', 'amplitude_c2', { Ncurves: 2 })).toBe(false);
		expect(metricRowHidden('FitFunction', 'amplitude_h1', {})).toBe(false);
		expect(metricRowHidden('NonparametricRA', 'M10onset', {})).toBe(false);
		expect(metricRowHidden(undefined, 'amplitude_h1', undefined)).toBe(false);
	});
});

describe('metricEmptyReason / metricEmptyNotes', () => {
	const free = { useFixedPeriod: false, permuteTest: false };
	it('Cosinor, free period: the p-value and the four CI rows need a fixed period', () => {
		const need = COSINOR_KEYS.filter(
			(k) => metricEmptyReason('Cosinor', k, free) === FIXED_PERIOD_REASON
		);
		expect(need).toEqual([
			'amplitude_ciLow',
			'amplitude_ciHigh',
			'acrophase_ciLow',
			'acrophase_ciHigh',
			'pvalue'
		]);
		expect(metricEmptyReason('Cosinor', 'perm_pvalue', free)).toBe(PERMUTATION_REASON);
		expect(metricEmptyReason('Cosinor', 'amplitude', free)).toBeNull();
	});

	it('one plain sentence per reason, only for rows that are shown', () => {
		expect(metricEmptyNotes('Cosinor', COSINOR_KEYS, free)).toEqual([
			'The p-value and CI rows show "–" because they need a fixed period: tick "Use fixed period".',
			'Permutation p-value shows "–" until you tick "Test significance (model vs chance)".'
		]);
		expect(metricEmptyNotes('Cosinor', ['period', 'amplitude'], free)).toEqual([]);
		expect(metricEmptyNotes('Cosinor', ['perm_pvalue'], free)).toHaveLength(1);
	});

	it('nothing to explain once the setting is on', () => {
		const on = { useFixedPeriod: true, permuteTest: true };
		expect(COSINOR_KEYS.map((k) => metricEmptyReason('Cosinor', k, on)).filter(Boolean)).toEqual(
			[]
		);
		expect(metricEmptyNotes('Cosinor', COSINOR_KEYS, on)).toEqual([]);
		expect(metricEmptyNotes('Cosinor', COSINOR_KEYS, { useFixedPeriod: true })).toEqual([
			'Permutation p-value shows "–" until you tick "Test significance (model vs chance)".'
		]);
	});

	it('other nodes: no reason, no note', () => {
		expect(metricEmptyReason('NonparametricRA', 'IS', {})).toBeNull();
		expect(metricEmptyNotes('RayleighTest', ['pvalue'], {})).toEqual([]);
	});

	it('no em-dash in the notes', () => {
		for (const n of metricEmptyNotes('Cosinor', COSINOR_KEYS, free)) expect(n).not.toMatch(/—/);
	});
});

describe('metricIsClockTime', () => {
	const clock = { phaseReference: 'clock' };
	it('Cosinor: every phase row in clock time; the phase angle is a difference, not a time', () => {
		const rows = [...COSINOR_KEYS, 'acrophase_c2', 'bathyphase_c3', 'period_c2', 'amplitude_c2'];
		expect(rows.filter((k) => metricIsClockTime('Cosinor', k, clock))).toEqual([
			'acrophase',
			'acrophase_h1',
			'bathyphase_h1',
			'acrophase_ciLow',
			'acrophase_ciHigh',
			'bathyphase',
			'acrophase_c2',
			'bathyphase_c3'
		]);
	});

	it('only in the clock reference', () => {
		expect(metricIsClockTime('Cosinor', 'acrophase', { phaseReference: 'start' })).toBe(false);
		expect(metricIsClockTime('Cosinor', 'acrophase', {})).toBe(false);
	});

	it('Nonparametric RA onsets and the waveform fit phases', () => {
		expect(metricIsClockTime('NonparametricRA', 'M10onset', clock)).toBe(true);
		expect(metricIsClockTime('NonparametricRA', 'L5onset', clock)).toBe(true);
		expect(metricIsClockTime('NonparametricRA', 'M10', clock)).toBe(false);
		expect(metricIsClockTime('FitFunction', 'onset', clock)).toBe(true);
		expect(metricIsClockTime('FitFunction', 'acrophase_c2', clock)).toBe(true);
		expect(metricIsClockTime('FitFunction', 'duty_cycle', clock)).toBe(false);
		// The Rayleigh acrophase is hours of a cycle, never a clock reference.
		expect(metricIsClockTime('RayleighTest', 'acrophase', clock)).toBe(false);
	});
});
