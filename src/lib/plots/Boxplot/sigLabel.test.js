// The text on a significance bracket is the (adjusted) p-value by default, not stars: a figure
// carrying "***" with no key cannot be read (review 2026-11-30, item 9). tools/ancir_runtime.py
// format_sig_label prints the same text (tools/test_paired_tests.py; the boxplot parity
// fixture compares every label).
import { describe, it, expect } from 'vitest';
import {
	formatSigLabel,
	sigStarLabel,
	sigBracketLabel,
	sigStarKey,
	sigKeyLines,
	sigKeyHeight,
	sigLabelDy,
	normaliseSigLabelMode,
	SIG_LABEL_MODE_DEFAULT,
	SIG_LABEL_MODE_VALUES
} from './sigLabels.js';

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

	it('the p-value label: no stars and no "ns", whatever the p', () => {
		for (const p of [0, 1e-9, 0.0009, 0.004, 0.03, 0.2, 0.9, 1, NaN])
			expect(formatSigLabel(p)).not.toMatch(/\*|ns/);
		expect(formatSigLabel(NaN)).toBe('p = n/a');
	});
});

// Stars are a choice (David, 2026-11-30), never the default, and always come with a key that
// states the thresholds actually used.
describe('star labels and their key', () => {
	it('the mode defaults to the p-value, and anything unknown reads as the p-value', () => {
		expect(SIG_LABEL_MODE_DEFAULT).toBe('pvalue');
		expect(SIG_LABEL_MODE_VALUES).toEqual(['pvalue', 'stars']);
		for (const v of [undefined, null, '', 'star', 3, {}])
			expect(normaliseSigLabelMode(v)).toBe('pvalue');
		expect(normaliseSigLabelMode('stars')).toBe('stars');
		expect(sigBracketLabel(0.004, undefined, 0.05)).toBe('p = 0.004');
		expect(sigBracketLabel(0.004, 'pvalue', 0.05)).toBe('p = 0.004');
		expect(sigBracketLabel(0.004, 'stars', 0.05)).toBe('**');
	});

	it('alpha = 0.05: the conventional stars, "ns" at or above alpha', () => {
		expect(sigStarLabel(0.0009)).toBe('***');
		expect(sigStarLabel(0.001)).toBe('**');
		expect(sigStarLabel(0.0099)).toBe('**');
		expect(sigStarLabel(0.01)).toBe('*');
		expect(sigStarLabel(0.049)).toBe('*');
		expect(sigStarLabel(0.05)).toBe('ns');
		expect(sigStarLabel(0.7)).toBe('ns');
		expect(sigStarLabel(NaN)).toBe('n/a');
		expect(sigStarKey(0.05)).toEqual(['* p < 0.05', '** p < 0.01', '*** p < 0.001']);
		expect(sigStarKey(0.05, { showNs: true })).toEqual([
			'* p < 0.05',
			'** p < 0.01',
			'*** p < 0.001',
			'ns p ≥ 0.05'
		]);
	});

	it('another alpha: a pair is starred only when significant, and the key says where', () => {
		// alpha = 0.01: p = 0.03 is not significant, so it is "ns", never "*".
		expect(sigStarLabel(0.03, 0.01)).toBe('ns');
		expect(sigStarLabel(0.005, 0.01)).toBe('**');
		expect(sigStarKey(0.01, { showNs: true })).toEqual([
			'** p < 0.01',
			'*** p < 0.001',
			'ns p ≥ 0.01'
		]);
		// alpha = 0.1: p = 0.07 is significant and gets its one star; the key gives the cut.
		expect(sigStarLabel(0.07, 0.1)).toBe('*');
		expect(sigStarLabel(0.02, 0.1)).toBe('*');
		expect(sigStarLabel(0.002, 0.1)).toBe('**');
		expect(sigStarKey(0.1)).toEqual(['* p < 0.1', '** p < 0.01', '*** p < 0.001']);
		expect(sigStarKey(0.02)).toEqual(['* p < 0.02', '** p < 0.01', '*** p < 0.001']);
		expect(sigStarKey(0.005)).toEqual(['** p < 0.005', '*** p < 0.001']);
		expect(sigStarLabel(0.004, 0.005)).toBe('**');
		expect(sigStarKey(0.0001)).toEqual(['*** p < 0.0001']);
		expect(sigStarLabel(0.00005, 0.0001)).toBe('***');
		expect(sigStarLabel(0.0005, 0.0001)).toBe('ns');
	});

	it('every label agrees with the key for its alpha', () => {
		for (const alpha of [0.1, 0.05, 0.02, 0.01, 0.005, 0.001, 0.0001]) {
			const key = sigStarKey(alpha, { showNs: true }).map((e) => {
				const [sym, , op, t] = e.split(' ');
				return { sym, op, t: Number(t) };
			});
			for (const p of [1e-6, 0.0005, 0.003, 0.008, 0.015, 0.04, 0.07, 0.3]) {
				const label = sigStarLabel(p, alpha);
				// The entry a reader would pick: the most stars whose threshold p is below.
				const starred = key.filter((k) => k.op === '<' && p < k.t).at(-1);
				expect(label, `p = ${p}, alpha = ${alpha}`).toBe(starred ? starred.sym : 'ns');
			}
		}
	});

	it('stars are drawn lower than text, so they sit in the gap the halo cuts in the bar', () => {
		expect(sigLabelDy('***', 10)).toBeCloseTo(3, 12);
		expect(sigLabelDy('*', 14)).toBeCloseTo(4.2, 12);
		for (const text of ['ns', 'n/a', 'p = 0.012', 'p < 0.001', ''])
			expect(sigLabelDy(text, 10)).toBe(0);
	});

	it('the key wraps to the figure width and reserves its height', () => {
		const entries = sigStarKey(0.05, { showNs: true });
		expect(sigKeyLines(entries, 11, 500)).toEqual([
			'* p < 0.05,  ** p < 0.01,  *** p < 0.001,  ns p ≥ 0.05'
		]);
		const narrow = sigKeyLines(entries, 11, 180);
		expect(narrow.length).toBeGreaterThan(1);
		expect(narrow.join(',  ')).toBe(entries.join(',  '));
		for (const line of narrow) expect(line.length * 11 * 0.6).toBeLessThanOrEqual(180 - 12);
		expect(sigKeyHeight(0, 11)).toBe(0);
		expect(sigKeyHeight(1, 11)).toBe(Math.ceil(11 * 1.25 + 4));
		expect(sigKeyHeight(2, 11)).toBe(Math.ceil(2 * 11 * 1.25 + 4));
	});
});
