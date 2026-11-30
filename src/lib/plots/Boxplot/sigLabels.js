// @ts-check
// What a Boxplot's significance bracket says: the (adjusted) p-value itself, or stars with a
// key (David, 2026-11-30: the user chooses; the p-value stays the default, for new plots and
// for every saved one).
//
// Stars are only readable with their key, so the key is part of the figure (drawn under the
// plot area by Boxplot.svelte, and so in the PNG/SVG export) and it states the thresholds
// ACTUALLY used, which depend on the plot's alpha:
//
//   - a pair is starred only when it is significant at alpha (p < alpha); otherwise it is "ns";
//   - the number of stars is the conventional one (* p < 0.05, ** p < 0.01, *** p < 0.001),
//     and at least one for a significant pair (alpha above 0.05);
//   - the key's first entry is therefore cut at alpha: with alpha = 0.01 it reads
//     "** p < 0.01, *** p < 0.001" (one star cannot occur), with alpha = 0.1
//     "* p < 0.1, ** p < 0.01, *** p < 0.001".
//
// tools/ancir_runtime.py (sig_star_label, sig_star_key, sig_key_lines) mirrors this file; the
// boxplot parity fixture compares every label and the key's lines.

/** @type {ReadonlyArray<{ value: string, label: string }>} */
export const SIG_LABEL_MODES = Object.freeze([
	Object.freeze({ value: 'pvalue', label: 'p-value' }),
	Object.freeze({ value: 'stars', label: 'Stars (with a key)' })
]);
export const SIG_LABEL_MODE_VALUES = Object.freeze(SIG_LABEL_MODES.map((m) => m.value));
export const SIG_LABEL_MODE_LABELS = Object.freeze(SIG_LABEL_MODES.map((m) => m.label));
export const SIG_LABEL_MODE_DEFAULT = 'pvalue';

/**
 * A saved bracket-label mode as one of SIG_LABEL_MODE_VALUES; anything else (a session saved
 * before the setting existed, a corrupt value) is the p-value.
 * @param {unknown} mode
 */
export function normaliseSigLabelMode(mode) {
	return typeof mode === 'string' && SIG_LABEL_MODE_VALUES.includes(mode)
		? mode
		: SIG_LABEL_MODE_DEFAULT;
}

/** The conventional star thresholds, loosest first: index + 1 stars below each. */
export const STAR_THRESHOLDS = Object.freeze([0.05, 0.01, 0.001]);

/** A usable alpha, else the default 0.05 (the significance flag itself reads the raw alpha). */
function alphaOf(alpha) {
	return Number.isFinite(alpha) && alpha > 0 ? Number(alpha) : 0.05;
}

/**
 * The bracket text as the p-value: "p = 0.012" to two significant figures, or "p < 0.001".
 * @param {number} pAdjusted
 */
export function formatSigLabel(pAdjusted) {
	if (!Number.isFinite(pAdjusted)) return 'p = n/a';
	if (pAdjusted < 0.001) return 'p < 0.001';
	return `p = ${Number(pAdjusted.toPrecision(2))}`;
}

/**
 * The bracket text as stars: "*", "**", "***", or "ns" for a pair that is not significant at
 * alpha ("n/a" when the p could not be computed).
 * @param {number} pAdjusted
 * @param {number} [alpha]
 */
export function sigStarLabel(pAdjusted, alpha = 0.05) {
	if (!Number.isFinite(pAdjusted)) return 'n/a';
	const a = alphaOf(alpha);
	if (!(pAdjusted < a)) return 'ns';
	let stars = 0;
	for (const t of STAR_THRESHOLDS) if (pAdjusted < t) stars++;
	return '*'.repeat(Math.max(1, stars));
}

/** The bracket text in the plot's label mode. */
export function sigBracketLabel(pAdjusted, mode, alpha = 0.05) {
	return normaliseSigLabelMode(mode) === 'stars'
		? sigStarLabel(pAdjusted, alpha)
		: formatSigLabel(pAdjusted);
}

/**
 * How far below the usual label baseline a bracket label is drawn, px. An asterisk sits high in
 * its line (it is a superscript-like glyph), so stars drawn on the p-value's baseline floated
 * above the gap the halo cuts in the bar; lowered by 0.3 of their size they sit in it. Text
 * ("p = 0.012", "ns") is not moved.
 * @param {string} label
 * @param {number} fontPx
 */
export function sigLabelDy(label, fontPx) {
	return /^\*+$/.test(label) ? fontPx * 0.3 : 0;
}

/** A threshold as the key prints it (0.05, 0.001, 0.1; never a float tail). */
function thresholdText(t) {
	return String(Number(t.toPrecision(3)));
}

/**
 * The key's entries for the star labels, in order: the star tiers that can occur at this
 * alpha, each with the threshold actually used, then "ns" when a non-significant bracket is
 * drawn.
 * @param {number} alpha
 * @param {{ showNs?: boolean }} [opts] whether a non-significant bracket is on the figure
 * @returns {string[]} e.g. ['* p < 0.05', '** p < 0.01', '*** p < 0.001', 'ns p ≥ 0.05']
 */
export function sigStarKey(alpha = 0.05, { showNs = false } = {}) {
	const a = alphaOf(alpha);
	// The fewest stars a significant pair can get: the conventional count just below alpha.
	let lowest = 0;
	for (const t of STAR_THRESHOLDS) if (a <= t) lowest++;
	lowest = Math.max(1, lowest);
	const entries = [`${'*'.repeat(lowest)} p < ${thresholdText(a)}`];
	for (let s = lowest + 1; s <= STAR_THRESHOLDS.length; s++) {
		entries.push(`${'*'.repeat(s)} p < ${thresholdText(STAR_THRESHOLDS[s - 1])}`);
	}
	if (showNs) entries.push(`ns p ≥ ${thresholdText(a)}`);
	return entries;
}

// The key's layout under the plot area. Widths are ESTIMATED (characters x 0.6 of the type
// size, generous for the proportional faces the figure styles offer), not measured, so the
// line breaks are the same in the app, in a headless export and in the Python export.
export const SIG_KEY_CHAR_EM = 0.6;
export const SIG_KEY_LINE_EM = 1.25;
/** px kept clear at each side of the figure, and under the last line. */
export const SIG_KEY_SIDE_PX = 6;
export const SIG_KEY_BOTTOM_PX = 4;
const SIG_KEY_SEPARATOR = ',  ';

/**
 * The key's entries packed into lines no wider than the figure.
 * @param {string[]} entries
 * @param {number} fontPx
 * @param {number} figureWidth px
 * @returns {string[]}
 */
export function sigKeyLines(entries, fontPx, figureWidth) {
	const max = Math.max(0, figureWidth - 2 * SIG_KEY_SIDE_PX);
	const widthOf = (s) => s.length * fontPx * SIG_KEY_CHAR_EM;
	const lines = [];
	let line = '';
	for (const e of entries) {
		const joined = line ? line + SIG_KEY_SEPARATOR + e : e;
		if (line && widthOf(joined) > max) {
			lines.push(line);
			line = e;
		} else {
			line = joined;
		}
	}
	if (line) lines.push(line);
	return lines;
}

/** The height the key takes under the plot area, px (0 with no lines). */
export function sigKeyHeight(lineCount, fontPx) {
	return lineCount > 0 ? Math.ceil(lineCount * fontPx * SIG_KEY_LINE_EM + SIG_KEY_BOTTOM_PX) : 0;
}
