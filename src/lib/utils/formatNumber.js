// The ONE place numbers and p-values are turned into text for display: node metric rows,
// node panels, result sentences and the Table all go through here, so a value reads the same
// wherever it appears. Stored values, ports and CSV downloads keep full precision; these
// functions only shape what is shown (the exact value stays available on hover and in CSV).
//
// THE RULES
//
//   Ordinary numbers (formatNumber)
//     - integers print as integers ("38", "1500"), never "38.00";
//     - everything else to 4 significant figures, with trailing zeros after the decimal point
//       dropped ("0.1000" -> "0.1");
//     - scientific notation below 1e-4 and, for non-integers, from 1e6 ("8.62e-8"), again to
//       4 significant figures with the MANTISSA's trailing zeros dropped ("1e-10"). The
//       exponent's digits are never touched: an earlier formatter stripped /\.?0+$/ from
//       toPrecision() output and so turned "4.654e-10" into "4.654e-1" and "1500" into "15".
//
//   p-values (formatP)
//     - 3 significant figures ("0.0123", "0.000681");
//     - scientific notation below 1e-4 ("4.65e-10", "5.29e-20");
//     - never "0": a p that is 0 in floating point (the tail underflowed) or below 1e-300 is
//       shown as "< 1e-300". A p-value of exactly zero is not a result anyone can report.
//
// In a sentence use pEquals(), which gives "= 0.0123" or "< 1e-300", so the text never reads
// "p = < 1e-300".

/** What a missing or non-numeric value shows as. */
export const MISSING_TEXT = '—';

/** Below this a p-value is reported as a bound (it includes exact floating-point 0). */
export const P_FLOOR = 1e-300;
export const P_FLOOR_TEXT = '< 1e-300';

/** Scientific notation with `sig` significant figures; mantissa zeros dropped, exponent kept. */
function scientific(v, sig) {
	return v
		.toExponential(Math.max(0, sig - 1))
		.replace(/(\.\d*?)0+e/, '$1e')
		.replace(/\.e/, 'e')
		.replace('e+', 'e');
}

function toNumberOrNaN(v) {
	if (v == null || v === '' || typeof v === 'boolean') return NaN;
	return typeof v === 'number' ? v : Number(v);
}

/**
 * An ordinary number for display (see the rules at the top of this file).
 * @param {unknown} v
 * @param {{ sig?: number, missing?: string }} [opts]
 * @returns {string}
 */
export function formatNumber(v, { sig = 4, missing = MISSING_TEXT } = {}) {
	const x = toNumberOrNaN(v);
	if (Number.isNaN(x)) return missing;
	if (!Number.isFinite(x)) return x > 0 ? '∞' : '-∞';
	if (x === 0) return '0';
	const a = Math.abs(x);
	if (Number.isInteger(x) && a < 1e15) return String(x);
	if (a < 1e-4 || a >= 1e6) return scientific(x, sig);
	// Number() drops the trailing zeros toPrecision pads with; values in this range never
	// print with an exponent.
	return String(Number(x.toPrecision(sig)));
}

/**
 * A p-value for display (see the rules at the top of this file). Never returns "0".
 * @param {unknown} p
 * @param {{ sig?: number, missing?: string }} [opts]
 * @returns {string}
 */
export function formatP(p, { sig = 3, missing = MISSING_TEXT } = {}) {
	const x = toNumberOrNaN(p);
	if (!Number.isFinite(x)) return missing;
	if (x < P_FLOOR) return P_FLOOR_TEXT;
	if (x < 1e-4) return scientific(x, sig);
	return String(Number(x.toPrecision(sig)));
}

/**
 * A p-value with its relation, for sentences: "= 0.0123", "= 4.65e-10" or "< 1e-300".
 * Write `p ${pEquals(p)}`.
 * @param {unknown} p
 * @param {{ sig?: number, missing?: string }} [opts]
 * @returns {string}
 */
export function pEquals(p, opts) {
	const text = formatP(p, opts);
	return text.startsWith('<') ? text : `= ${text}`;
}

/**
 * Whether a column, row or metric name holds p-values: "pvalue", "pvalue_11", "padj",
 * "ww_pvalue", "perm_pvalue", "p-value", "p value", "Peak p (family-wise)",
 * "Holm-adjusted p", "p (adjusted)". A lone "p" counts only as a whole word.
 * @param {unknown} name
 * @returns {boolean}
 */
export function isPValueLabel(name) {
	if (typeof name !== 'string') return false;
	const s = name.toLowerCase();
	if (/p[\s_-]?val(ue)?s?(?![a-z])/.test(s)) return true;
	if (/(^|[^a-z0-9])p[\s_-]?adj(usted)?(?![a-z])/.test(s)) return true;
	return /(^|[^a-z0-9])p($|[^a-z0-9])/.test(s);
}

/**
 * One numeric cell of a table or node row.
 *
 *   - a p-value (`label` names one, and the value is a probability) always goes through
 *     formatP, whatever `decimals` says: a fixed "2 decimal places" must never print a
 *     p-value as "0.00";
 *   - with `decimals` set (the user asked for fixed decimal places) other numbers use it,
 *     except a non-zero value that would print as all zeros, which falls back to
 *     significant figures ("8.62e-8", not "0.00");
 *   - otherwise formatNumber, to `sig` significant figures (4 unless the user chose
 *     another number); integers stay whole.
 *
 * @param {unknown} v
 * @param {{ label?: unknown, decimals?: number|null, sig?: number, missing?: string }} [opts]
 * @returns {string}
 */
export function formatCellNumber(
	v,
	{ label, decimals = null, sig = 4, missing = MISSING_TEXT } = {}
) {
	const x = toNumberOrNaN(v);
	if (Number.isNaN(x)) return missing;
	const figures = Number.isFinite(sig) ? Math.min(21, Math.max(1, Math.round(sig))) : 4;
	if (!Number.isFinite(x)) return formatNumber(x);
	if (isPValueLabel(label) && x >= 0 && x <= 1) return formatP(x);
	if (Number.isFinite(decimals) && decimals >= 0) {
		const fixed = x.toFixed(Math.min(100, Math.floor(decimals)));
		return x !== 0 && Number(fixed) === 0 ? formatNumber(x, { sig: figures }) : fixed;
	}
	return formatNumber(x, { sig: figures });
}

/** The exact value, for a hover title beside a rounded one. Empty for a missing value. */
export function exactNumberText(v) {
	return typeof v === 'number' && Number.isFinite(v) ? String(v) : '';
}
