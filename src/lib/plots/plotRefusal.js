// The message a plot draws on itself when its analysis refused a series (an FFT over a long
// gap, for example). The full reason, with its advice, stays in the Data tab; the plot shows
// its first sentence, wrapped to the plot's width, so a node on the canvas says WHY it is
// empty instead of drawing bare axes.
//
// Widths are in whatever unit `widthOf` measures: characters by default (the Python export,
// tools/ancir_runtime.py plot_refusal_lines, and the unit tests), pixels in the app, where
// textWidthOf measures the words in the font they are drawn in. A fixed 0.55 em a character
// overestimated system-ui text by about 15% and wrapped it short of the plot's width.

import { measureTextWidths } from '$lib/components/plotbits/legendLayout.js';

/** Average glyph advance as a fraction of the font size, for when there is no canvas. */
export const REFUSAL_CHAR_EM = 0.55;

const byChars = (s) => s.length;

/** The first sentence of a reason ("a. b." -> "a."), or the whole text when it has one. */
export function firstSentence(reason) {
	const text = String(reason ?? '').trim();
	// A full stop followed by a space ends a sentence; "0.5 h" (a stop before a digit) does not.
	const m = /^(.*?\.)\s/.exec(text);
	// Keep a number with the unit after it on one line when the message wraps.
	return (m ? m[1] : text).replace(/(\d) (h|%|samples?)\b/g, '$1 $2');
}

// Split on ordinary spaces only: a no-break space keeps a number with its unit ("50 h").
function splitWords(text) {
	return String(text ?? '')
		.split(/[ \t\n]+/)
		.filter(Boolean);
}

// Greedy packing: each line takes words while it stays within `limit` (a longer word gets its
// own line).
function pack(words, limit, widthOf) {
	const lines = [];
	let line = '';
	for (const w of words) {
		const next = line ? `${line} ${w}` : w;
		if (line && widthOf(next) > limit) {
			lines.push(line);
			line = w;
		} else {
			line = next;
		}
	}
	if (line) lines.push(line);
	return lines;
}

// The narrowest limit is never below eight characters' worth, so a tiny view does not stack
// one word to a line.
function floorLimit(maxWidth, widthOf) {
	return Math.max(maxWidth, widthOf('nnnnnnnn'));
}

/**
 * Words of `text` packed greedily into lines no wider than `maxWidth` (a longer word gets its
 * own line). The last line can be a lone short word ("all).").
 *
 * @param {string} text
 * @param {number} maxWidth in `widthOf`'s unit (characters by default)
 * @param {(s: string) => number} [widthOf]
 * @returns {string[]}
 */
export function wrapWords(text, maxWidth, widthOf = byChars) {
	return pack(splitWords(text), floorLimit(maxWidth, widthOf), widthOf);
}

/**
 * Words of `text` in the fewest lines that fit `maxWidth` (as wrapWords), then re-packed at
 * the narrowest width that still needs no more lines, so the lines come out about equally
 * long and no short word is left alone on the last one. Line count is monotone in the width,
 * so a bisection finds that width; the fixed 40 steps keep the Python port's result equal.
 *
 * @param {string} text
 * @param {number} maxWidth in `widthOf`'s unit (characters by default)
 * @param {(s: string) => number} [widthOf]
 * @returns {string[]}
 */
export function balancedWrap(text, maxWidth, widthOf = byChars) {
	const words = splitWords(text);
	const limit = floorLimit(maxWidth, widthOf);
	const greedy = pack(words, limit, widthOf);
	if (greedy.length < 2) return greedy;
	// Never narrower than the widest word, which has to fit on a line of its own.
	let lo = Math.max(...words.map(widthOf));
	let hi = limit;
	if (pack(words, lo, widthOf).length <= greedy.length) return pack(words, lo, widthOf);
	for (let i = 0; i < 40 && hi - lo > 1e-6; i++) {
		const mid = (lo + hi) / 2;
		if (pack(words, mid, widthOf).length <= greedy.length) hi = mid;
		else lo = mid;
	}
	return pack(words, hi, widthOf);
}

/**
 * A width measure in px for text at `fontPx` in `fontFamily`: measured on a canvas in the
 * app, else estimated at REFUSAL_CHAR_EM a character (tests, SSR).
 *
 * @param {number} fontPx
 * @param {string} [fontFamily]
 * @returns {(s: string) => number}
 */
export function textWidthOf(fontPx, fontFamily) {
	const cache = new Map();
	return (s) => {
		let w = cache.get(s);
		if (w === undefined) {
			w = measureTextWidths([s], fontPx, fontFamily)?.[0] ?? s.length * fontPx * REFUSAL_CHAR_EM;
			cache.set(s, w);
		}
		return w;
	};
}

/**
 * Lines to draw for the refused series of a plot: each series' message balanced across the
 * available width (balancedWrap).
 *
 * @param {{label: string, reason: string}[]} refused series that produced no result, with why
 * @param {number} maxWidth room across the plot, in `widthOf`'s unit (characters by default)
 * @param {string} [what] what the plot could not make, e.g. 'No spectrum'
 * @param {number} [seriesCount] how many series the plot has; with one, the label is left out
 * @param {(s: string) => number} [widthOf] text width measure (textWidthOf in the app)
 * @returns {string[]}
 */
export function refusalLines(refused, maxWidth, what = 'No result', seriesCount = 1, widthOf) {
	const lines = [];
	for (const { label, reason } of refused ?? []) {
		if (!reason) continue;
		const head = seriesCount > 1 && label ? `${label}: ${what.toLowerCase()}` : what;
		lines.push(...balancedWrap(`${head}: ${firstSentence(reason)}`, maxWidth, widthOf));
	}
	return lines;
}
