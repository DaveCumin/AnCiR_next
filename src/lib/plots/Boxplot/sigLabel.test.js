// The text on a significance bracket is the (adjusted) p-value, not stars: a figure carrying
// "***" with no key cannot be read (review 2026-11-30, item 9). tools/ancir_runtime.py
// format_sig_label prints the same text (tools/test_paired_tests.py; the boxplot parity
// fixture compares every label).
import { describe, it, expect } from 'vitest';
import { formatSigLabel } from './Boxplot.svelte';

describe('formatSigLabel', () => {
	it('prints the p-value to two significant figures', () => {
		expect(formatSigLabel(0.0125)).toBe('p = 0.013');
		expect(formatSigLabel(0.0012345)).toBe('p = 0.0012');
		expect(formatSigLabel(0.2149)).toBe('p = 0.21');
		expect(formatSigLabel(0.05)).toBe('p = 0.05');
		expect(formatSigLabel(0.5)).toBe('p = 0.5');
		expect(formatSigLabel(1)).toBe('p = 1');
	});

	it('a p below 0.001 is a bound, never "p = 0"', () => {
		expect(formatSigLabel(0.00099)).toBe('p < 0.001');
		expect(formatSigLabel(1e-20)).toBe('p < 0.001');
		expect(formatSigLabel(0)).toBe('p < 0.001');
	});

	it('no stars and no "ns", whatever the p', () => {
		for (const p of [0, 1e-9, 0.0009, 0.004, 0.03, 0.2, 0.9, 1, NaN])
			expect(formatSigLabel(p)).not.toMatch(/\*|ns/);
		expect(formatSigLabel(NaN)).toBe('p = n/a');
	});
});
