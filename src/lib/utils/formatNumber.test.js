import { describe, it, expect } from 'vitest';
import {
	formatNumber,
	formatP,
	pEquals,
	isPValueLabel,
	formatCellNumber,
	exactNumberText
} from './formatNumber.js';

describe('formatNumber', () => {
	it('keeps the exponent digits (the old /\\.?0+$/ regex ate them)', () => {
		expect(formatNumber(5.288e-20)).toBe('5.288e-20');
		expect(formatNumber(4.654463e-10)).toBe('4.654e-10');
		expect(formatNumber(1e-10)).toBe('1e-10');
		expect(formatNumber(1e-100)).toBe('1e-100');
		expect(formatNumber(2.5e30)).toBe('2.5e30');
	});

	it('prints integers as integers, zeros included', () => {
		expect(formatNumber(1500)).toBe('1500');
		expect(formatNumber(100)).toBe('100');
		expect(formatNumber(1000)).toBe('1000');
		expect(formatNumber(38)).toBe('38');
		expect(formatNumber(123456)).toBe('123456');
		expect(formatNumber(0)).toBe('0');
		expect(formatNumber(-0)).toBe('0');
		expect(formatNumber(-200)).toBe('-200');
	});

	it('gives four significant figures and drops trailing decimal zeros', () => {
		expect(formatNumber(0.1)).toBe('0.1');
		expect(formatNumber(0.5)).toBe('0.5');
		expect(formatNumber(38.823529)).toBe('38.82');
		expect(formatNumber(1234.5678)).toBe('1235');
		expect(formatNumber(0.000681234)).toBe('0.0006812');
		expect(formatNumber(100.04)).toBe('100');
	});

	it('handles negative numbers', () => {
		expect(formatNumber(-0.5)).toBe('-0.5');
		expect(formatNumber(-1500.5)).toBe('-1501');
		expect(formatNumber(-5.288e-20)).toBe('-5.288e-20');
		expect(formatNumber(-0.1)).toBe('-0.1');
	});

	it('switches to scientific below 1e-4 and from 1e6 for non-integers', () => {
		expect(formatNumber(8.62e-8)).toBe('8.62e-8');
		expect(formatNumber(0.0001)).toBe('0.0001');
		expect(formatNumber(0.00009999)).toBe('9.999e-5');
		expect(formatNumber(1234567.5)).toBe('1.235e6');
	});

	it('shows missing values as a dash and infinities as a sign', () => {
		expect(formatNumber(NaN)).toBe('—');
		expect(formatNumber(null)).toBe('—');
		expect(formatNumber(undefined)).toBe('—');
		expect(formatNumber('')).toBe('—');
		expect(formatNumber('abc')).toBe('—');
		expect(formatNumber(Infinity)).toBe('∞');
		expect(formatNumber(-Infinity)).toBe('-∞');
		expect(formatNumber(NaN, { missing: '' })).toBe('');
	});
});

describe('formatP', () => {
	it('gives three significant figures, scientific below 1e-4', () => {
		expect(formatP(0.000681234)).toBe('0.000681');
		expect(formatP(0.0123456)).toBe('0.0123');
		expect(formatP(0.05)).toBe('0.05');
		expect(formatP(0.5)).toBe('0.5');
		expect(formatP(1)).toBe('1');
		expect(formatP(4.654463e-10)).toBe('4.65e-10');
		expect(formatP(5.288e-20)).toBe('5.29e-20');
		expect(formatP(1e-10)).toBe('1e-10');
		expect(formatP(0.000004681)).toBe('4.68e-6');
		expect(formatP(2.66e-238)).toBe('2.66e-238');
		expect(formatP(3.7e-5)).toBe('3.7e-5');
	});

	it('never shows zero', () => {
		expect(formatP(0)).toBe('< 1e-300');
		expect(formatP(-0)).toBe('< 1e-300');
		expect(formatP(1e-310)).toBe('< 1e-300');
		expect(formatP(5e-324)).toBe('< 1e-300');
		expect(formatP(1e-300)).toBe('1e-300');
		for (const p of [0, 1e-320, 1e-200, 1e-17, 4.9e-5, 0.00049, 0.0049]) {
			expect(formatP(p)).not.toMatch(/^0(\.0*)?$/);
		}
	});

	it('shows missing values as a dash', () => {
		expect(formatP(NaN)).toBe('—');
		expect(formatP(null)).toBe('—');
		expect(formatP(undefined)).toBe('—');
		expect(formatP(Infinity)).toBe('—');
	});
});

describe('pEquals', () => {
	it('carries the relation, so a sentence never reads "p = < 1e-300"', () => {
		expect(`p ${pEquals(0.0123456)}`).toBe('p = 0.0123');
		expect(`p ${pEquals(4.654463e-10)}`).toBe('p = 4.65e-10');
		expect(`p ${pEquals(0)}`).toBe('p < 1e-300');
		expect(`p ${pEquals(NaN)}`).toBe('p = —');
	});
});

describe('isPValueLabel', () => {
	it('recognises the names the nodes give p-values', () => {
		for (const name of [
			'pvalue',
			'pvalue_11',
			'padj',
			'padj_61',
			'ww_pvalue_7',
			'perm_pvalue',
			'peak_pvalue',
			'stat_peak_pvalue',
			'p-value',
			'P value',
			'Peak p (family-wise)',
			'Holm-adjusted p',
			'p (adjusted)',
			'p_adjusted',
			'p',
			'lrPvalue'
		]) {
			expect(isPValueLabel(name), name).toBe(true);
		}
	});

	it('leaves other names alone', () => {
		for (const name of [
			'period',
			'peak_period',
			'power',
			'amplitude',
			'slope',
			'group',
			'temp',
			'pH',
			'n',
			'statistic_11',
			'phase',
			'pvaluable',
			'',
			null,
			7
		]) {
			expect(isPValueLabel(name), String(name)).toBe(false);
		}
	});
});

describe('formatCellNumber', () => {
	it('formats p-values with the p rule whatever the decimals setting', () => {
		expect(formatCellNumber(0.000681234, { label: 'pvalue_11', decimals: 2 })).toBe('0.000681');
		expect(formatCellNumber(3.5e-10, { label: 'p-value', decimals: 2 })).toBe('3.5e-10');
		expect(formatCellNumber(0, { label: 'pvalue', decimals: 2 })).toBe('< 1e-300');
		expect(formatCellNumber(0.000681234, { label: 'pvalue_11' })).toBe('0.000681');
	});

	it('does not treat a value outside [0, 1] as a probability', () => {
		expect(formatCellNumber(12.5, { label: 'p' })).toBe('12.5');
		expect(formatCellNumber(-0.25, { label: 'p', decimals: 2 })).toBe('-0.25');
	});

	it('uses significant figures by default, integers as integers', () => {
		expect(formatCellNumber(38)).toBe('38');
		expect(formatCellNumber(8.62e-8)).toBe('8.62e-8');
		expect(formatCellNumber(3.14159265)).toBe('3.142');
	});

	it('honours fixed decimals for ordinary numbers, but never prints a non-zero as zeros', () => {
		expect(formatCellNumber(38, { decimals: 2 })).toBe('38.00');
		expect(formatCellNumber(3.14159265, { decimals: 3 })).toBe('3.142');
		expect(formatCellNumber(0, { decimals: 2 })).toBe('0.00');
		expect(formatCellNumber(8.62e-8, { decimals: 2 })).toBe('8.62e-8');
		expect(formatCellNumber(-0.001, { decimals: 2 })).toBe('-0.001');
		expect(formatCellNumber(2.5, { decimals: 0 })).toBe('3');
	});

	it('uses the chosen number of significant figures; integers and p-values are unaffected', () => {
		expect(formatCellNumber(3.14159265, { sig: 2 })).toBe('3.1');
		expect(formatCellNumber(3.14159265, { sig: 8 })).toBe('3.1415927');
		expect(formatCellNumber(8.6234e-8, { sig: 2 })).toBe('8.6e-8');
		expect(formatCellNumber(123456, { sig: 2 })).toBe('123456');
		expect(formatCellNumber(1234.5678, { sig: 1 })).toBe('1000');
		expect(formatCellNumber(0.000681234, { label: 'pvalue', sig: 1 })).toBe('0.000681');
		expect(formatCellNumber(0, { label: 'pvalue', sig: 1 })).toBe('< 1e-300');
		expect(formatCellNumber(3.14159265, { sig: NaN })).toBe('3.142');
		expect(formatCellNumber(3.14159265, { sig: 0 })).toBe('3');
	});

	it('shows missing values with the given text', () => {
		expect(formatCellNumber(NaN)).toBe('—');
		expect(formatCellNumber(null, { missing: '' })).toBe('');
	});
});

describe('exactNumberText', () => {
	it('gives the full value for a hover title', () => {
		expect(exactNumberText(4.654463e-10)).toBe('4.654463e-10');
		expect(exactNumberText(NaN)).toBe('');
		expect(exactNumberText(null)).toBe('');
	});
});
