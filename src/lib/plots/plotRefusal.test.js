import { describe, it, expect } from 'vitest';
import { balancedWrap, refusalLines, textWidthOf, wrapWords } from './plotRefusal.js';

const CWT_GAP =
	'the record has a gap of 2 h (4 missing samples in a row at the 0.5 h interval; 4 missing in all). The CWT needs evenly spaced samples.';

describe('balancedWrap', () => {
	it('leaves no short word alone on the last line', () => {
		// The node the bug was seen on: greedy packing at 52 characters ended in "all).".
		const text =
			'No scalogram: the record has a gap of 2\u00a0h (4 missing samples in a row at the 0.5\u00a0h interval; 4 missing in all).';
		const greedy = wrapWords(text, 52);
		expect(greedy.at(-1)).toBe('all).');
		const lines = balancedWrap(text, 52);
		expect(lines).toHaveLength(greedy.length);
		expect(lines.join(' ')).toBe(text);
		const lens = lines.map((l) => l.length);
		expect(Math.max(...lens) - Math.min(...lens)).toBeLessThanOrEqual(6);
	});

	it('uses the narrowest width that keeps the line count, so it never overflows', () => {
		const text = 'one two three four five six seven eight nine ten';
		for (const w of [9, 12, 17, 23, 30, 47]) {
			const lines = balancedWrap(text, w);
			expect(lines).toHaveLength(wrapWords(text, w).length);
			expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(w);
			// One character narrower needs another line: nothing narrower keeps the count.
			const widest = Math.max(...lines.map((l) => l.length));
			if (widest > 5) expect(wrapWords(text, widest - 1).length).toBeGreaterThan(lines.length);
		}
	});

	it('keeps one line, and a word longer than the width on its own line', () => {
		expect(balancedWrap('short text', 40)).toEqual(['short text']);
		expect(balancedWrap('a extraordinarily b', 8)).toEqual(['a', 'extraordinarily', 'b']);
	});

	it('never splits a number from its unit', () => {
		const lines = refusalLines([{ label: '', reason: CWT_GAP }], 20, 'No scalogram');
		expect(lines.join('\n')).not.toMatch(/\d\n(h|samples?)\b/);
		expect(lines.some((l) => l.includes('2\u00a0h'))).toBe(true);
	});

	it('wraps by a measured width when given one', () => {
		// Wide letters fill a line sooner than narrow ones.
		const widthOf = (s) => [...s].reduce((a, c) => a + (c === 'W' ? 3 : 1), 0);
		const text = 'WW WW ii ii ii ii';
		// By character count 14 holds "WW WW ii ii ii"; measured, "WW WW ii" is already 16.
		expect(wrapWords(text, 14)).toEqual(['WW WW ii ii ii', 'ii']);
		expect(balancedWrap(text, 14, widthOf)).toEqual(['WW WW', 'ii ii ii ii']);
	});
});

describe('refusalLines', () => {
	it('balances each series message and keeps only its first sentence', () => {
		const lines = refusalLines([{ label: '', reason: CWT_GAP }], 52, 'No scalogram');
		expect(lines).toEqual([
			'No scalogram: the record has a gap of',
			'2\u00a0h (4 missing samples in a row at the',
			'0.5\u00a0h interval; 4 missing in all).'
		]);
	});

	it('equals the Python export (tools/test_cwt_gap_notice.py) for the same message', () => {
		const reason =
			'the record has a gap of 4 h (4 missing samples in a row at the 1 h interval; 5 missing in all). The CWT needs evenly spaced samples and fills at most 3 in a row.';
		expect(refusalLines([{ label: '', reason }], 40, 'No scalogram')).toEqual([
			'No scalogram: the record has a gap of',
			'4\u00a0h (4 missing samples in a row at',
			'the 1\u00a0h interval; 5 missing in all).'
		]);
	});
});

describe('textWidthOf', () => {
	it('estimates 0.55 em a character where there is no canvas to measure with', () => {
		expect(textWidthOf(10, 'system-ui')('abcd')).toBeCloseTo(22);
	});
});
