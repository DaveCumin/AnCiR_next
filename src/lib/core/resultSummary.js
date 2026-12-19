// @ts-nocheck
// The plain-language sentence at the top of a rhythm node (U35): "Clear daily rhythm: period
// 24.0 h, peak about 15:00, average 18.0 °C, swing ±5.0 °C; very unlikely without a real
// rhythm (p < 0.001)." Built from plain values the node reads off its own metric outputs, so
// it says what the Details rows say, in words. Display only: nothing here changes a result.
//
// A sentence comes back as SEGMENTS, `{ text }`, `{ text, term }` or `{ text, lead }`: `term`
// is a core/glossary.js id, whose words the card renders as glossary popovers, and `lead`
// marks the headline before the colon. `text` is the segments joined.
//
// THE WORDING
//
//   Significance (p). A p-value is how often a result at least this striking would turn up
//   if there were no rhythm (the handbook glossary's p-value entry). It is NOT the chance
//   that the result is "due to chance" or a fluke, and it does not measure how big the rhythm
//   is (Wasserstein RL, Lazar NA 2016, "The ASA statement on p-values: context, process, and
//   purpose", The American Statistician 70(2):129-133, principles 2 and 5). So the sentence
//   says how unlikely the pattern would be WITHOUT a rhythm, never that a rhythm is proven:
//       p < 0.001            "very unlikely without a real rhythm (p < 0.001)"
//       0.001 <= p < 0.01    "unlikely without a real rhythm (p = 0.0041)"
//       0.01 <= p < 0.05     "fairly unlikely without a real rhythm (p = 0.031)"
//       p >= 0.05            "could turn up without a real rhythm (p = 0.21); that does
//                             not rule one out"   (a large p-value is not evidence that
//                             there is no rhythm: ASA principle 6)
//   The 0.05 line is the app's significance level everywhere else (Cosinor's "Significant
//   (p < 0.05)", the periodogram's default alpha), not a law of nature.
//
//   Headline. "Clear" needs p < 0.01; 0.01 to 0.05 reads "A rhythm"; p >= 0.05 reads "No
//   clear rhythm". No p-value at all (a free-period cosinor without the permutation test, an
//   Enright periodogram) reads "Best fit" and says that no test was run and how to run one.
//   "Daily" needs a period in hours between 20 and 28 h: the circadian band as the handbook
//   uses it (Chapter 8, "20-28 h if you only care about the circadian band"; the glossary's
//   "Circadian rhythm": a period close to 24 hours) and the Rhythmicity node's default range.
//   A number x (not a time) never reads "daily": its period is in x units.
//
//   Numbers. Period to 1 decimal; a clock time rounded to the nearest 10 minutes with
//   "about"; hours after the start to 1 decimal; the average and swing to the precision of 2
//   significant figures of the swing (so 18.0 °C and ±5.0 °C read alike), with the unit
//   taken from the y column's name ("Temperature (°C)" gives °C; portLabels.splitTrailingUnit).
//   "Swing ±A" is the amplitude, half the peak-to-trough range (handbook glossary).
//
//   Sign. A fit may return a negative amplitude with its peak where the trough is
//   (A·cos(ωt + φ) = (−A)·cos(ωt + φ + π)); the sentence reports the positive swing and moves
//   the peak half a period.
//
// Pure: no Svelte, no app state.

import { splitTrailingUnit } from '$lib/components/workflow/portLabels.js';
import { formatP } from '$lib/utils/formatNumber.js';

/** The circadian band, in hours (see "Headline" above). */
export const DAILY_MIN_H = 20;
export const DAILY_MAX_H = 28;
/** Series shown before "and N more (see Details)". */
export const SUMMARY_SERIES_CAP = 3;

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const t = (text) => ({ text });
const g = (text, term) => ({ text, term });
// The headline before the colon ("Clear daily rhythm: "), which the card sets in bold.
const lead = (text) => ({ text, lead: true });
const join = (segments) => segments.map((s) => s.text).join('');

/**
 * The unit at the end of a column name, without its brackets: "Temperature (°C)" gives "°C".
 * Null when the name ends in no bracketed unit.
 * @param {string} name
 */
export function unitFromName(name) {
	const parts = splitTrailingUnit(typeof name === 'string' ? name.trim() : '');
	if (!parts) return null;
	const unit = parts.unit.slice(1, -1).trim();
	return unit || null;
}

/** "18.0 °C", "45%", "120 counts", or the bare number when there is no unit. */
export function withUnit(text, unit) {
	if (!unit) return text;
	return unit === '%' ? `${text}%` : `${text} ${unit}`;
}

/**
 * Decimals that show `ref` (the swing) to 2 significant figures, at least 0 and at most 6.
 * @param {number} ref
 */
export function decimalsFor(ref) {
	if (!finite(ref) || ref === 0) return 2;
	const d = 1 - Math.floor(Math.log10(Math.abs(ref)));
	return Math.min(6, Math.max(0, d));
}

/** A number to `dp` decimals, never "-0". */
function fixed(v, dp) {
	const s = v.toFixed(dp);
	return /^-0(\.0+)?$/.test(s) ? s.slice(1) : s;
}

/**
 * A clock time of day, rounded to the nearest 10 minutes: 15.03 gives "15:00". Hours past 24
 * (a phase wrapped to a period over 24 h) read as the time of day they fall on.
 * @param {number} hours  hours after midnight
 */
export function clockAbout(hours) {
	if (!finite(hours)) return '';
	const step = 10;
	let min = Math.round((hours * 60) / step) * step;
	min = ((min % 1440) + 1440) % 1440;
	const pad = (n) => String(n).padStart(2, '0');
	return `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;
}

/**
 * "< 0.001" or "= 0.031": the p-value to 2 significant figures, with more where 2 would land
 * on one of the wording's boundaries (0.0499 must not read "0.05").
 * @param {number} p
 */
export function pText(p) {
	if (p < 0.001) return '< 0.001';
	for (const sig of [2, 3, 4]) {
		const s = formatP(p, { sig });
		if (!['0.05', '0.01', '0.001'].includes(s) || Number(s) === p) return `= ${s}`;
	}
	return `= ${formatP(p, { sig: 6 })}`;
}

/** True for a p-value the sentence can use. */
export const usableP = (p) => finite(p) && p >= 0 && p <= 1;

/**
 * How strong the evidence is: 'strong' (p < 0.01), 'some' (p < 0.05), 'none', or null with no
 * usable p-value.
 * @param {number} p
 */
export function evidenceLevel(p) {
	if (!usableP(p)) return null;
	if (p < 0.01) return 'strong';
	if (p < 0.05) return 'some';
	return 'none';
}

/** The significance clause, as segments (see "Significance" above). */
export function evidenceSegments(p) {
	const pSeg = [t(' ('), g('p', 'p-value'), t(` ${pText(p)})`)];
	if (p < 0.001) return [t('very unlikely without a real rhythm'), ...pSeg];
	if (p < 0.01) return [t('unlikely without a real rhythm'), ...pSeg];
	if (p < 0.05) return [t('fairly unlikely without a real rhythm'), ...pSeg];
	return [t('could turn up without a real rhythm'), ...pSeg, t('; that does not rule one out')];
}

/** True when `period` (in hours) is in the circadian band. */
export function isDaily(period, xUnit = 'h') {
	return xUnit === 'h' && finite(period) && period >= DAILY_MIN_H && period <= DAILY_MAX_H;
}

/** "24.0 h" or "24.0 x units". */
function periodText(period, xUnit) {
	return `${fixed(period, 1)} ${xUnit === 'h' ? 'h' : 'x units'}`;
}

/** The headline before the colon, from the evidence and whether the period is daily. */
function headline(level, daily, untestedHeadline) {
	if (level === 'strong') return daily ? 'Clear daily rhythm' : 'Clear rhythm';
	if (level === 'some') return daily ? 'A daily rhythm' : 'A rhythm';
	if (level === 'none') return 'No clear rhythm';
	return untestedHeadline;
}

/**
 * Where the peak falls, as segments: "peak about 15:00" (clock time), "peak about 5.3 h after
 * the start" (hours after the first sample) or "peak about 5.3 x units after x = 0".
 */
function peakSegments(acrophase, { clock, xUnit, word = 'peak' }) {
	if (clock) return [g(word, 'acrophase'), t(` about ${clockAbout(acrophase)}`)];
	if (xUnit === 'h')
		return [g(word, 'acrophase'), t(` about ${fixed(acrophase, 1)} h after the start`)];
	return [g(word, 'acrophase'), t(` about ${fixed(acrophase, 1)} x units after x = 0`)];
}

/**
 * Normalise a fitted cosine to a positive amplitude: a negative one peaks half a period later.
 * Returns { amplitude, acrophase } (acrophase wrapped into [0, period) when it moved).
 */
export function positiveSwing(amplitude, acrophase, period) {
	if (!finite(amplitude) || amplitude >= 0) return { amplitude, acrophase };
	let acro = acrophase;
	if (finite(acro) && finite(period) && period > 0) {
		acro = (((acro + period / 2) % period) + period) % period;
	}
	return { amplitude: -amplitude, acrophase: acro };
}

/**
 * The sentence for one fitted cosine-like rhythm (Cosinor, Fit waveform model).
 * @param {object} r
 * @param {number} r.period
 * @param {number} [r.mesor]
 * @param {number} [r.amplitude]
 * @param {number} [r.acrophase]  in the node's phase reference (clock hours, or hours/x units
 *   after the start)
 * @param {number} [r.p]
 * @param {boolean} [r.clock]  the acrophase is a clock time of day
 * @param {'h'|'x units'} [r.xUnit]
 * @param {string|null} [r.yUnit]
 * @param {string|null} [r.untested]  how to get a p-value when there is none
 * @returns {{segments: object[], text: string, level: string|null} | null}  null when there
 *   is no period and no amplitude to speak of
 */
export function fitSentence(r) {
	const xUnit = r.xUnit === 'x units' ? 'x units' : 'h';
	const { amplitude, acrophase } = positiveSwing(r.amplitude, r.acrophase, r.period);
	if (!finite(r.period) && !finite(amplitude)) return null;
	const level = evidenceLevel(r.p);
	const daily = isDaily(r.period, xUnit);
	const dp = decimalsFor(amplitude);
	const parts = [];
	if (finite(r.period)) parts.push([g('period', 'period'), t(` ${periodText(r.period, xUnit)}`)]);
	if (finite(acrophase) && finite(amplitude) && amplitude > 0) {
		parts.push(peakSegments(acrophase, { clock: !!r.clock, xUnit }));
	}
	if (finite(r.mesor))
		parts.push([g('average', 'mesor'), t(` ${withUnit(fixed(r.mesor, dp), r.yUnit)}`)]);
	if (finite(amplitude)) {
		parts.push([g('swing', 'amplitude'), t(` ±${withUnit(fixed(amplitude, dp), r.yUnit)}`)]);
	}
	const segments = [lead(`${headline(level, daily, 'Best fit')}: `)];
	if (level === 'none') segments.push(t('best fit '));
	parts.forEach((p, i) => {
		if (i > 0) segments.push(t(', '));
		segments.push(...p);
	});
	segments.push(t('; '));
	segments.push(...untestedOr(level, r.p, r.untested));
	segments.push(t('.'));
	return { segments, text: join(segments), level };
}

/** The significance clause, or what to do when no test was run. */
function untestedOr(level, p, untested) {
	if (level) return evidenceSegments(p);
	return [t(untested ? `not tested against chance (${untested})` : 'not tested against chance')];
}

/**
 * The sentence for a spectrum's strongest period (Rhythmicity Analysis: periodogram, FFT).
 * @param {object} r
 * @param {number} r.period  the peak's period
 * @param {number} [r.p]  its significance
 * @param {number} [r.pRed]  the same peak against red (AR(1)) noise at that one period
 * @param {'h'|'x units'} [r.xUnit]
 * @param {string|null} [r.untested]
 * @returns {{segments: object[], text: string, level: string|null} | null}
 */
export function spectrumSentence(r) {
	const xUnit = r.xUnit === 'x units' ? 'x units' : 'h';
	if (!finite(r.period)) return null;
	const level = evidenceLevel(r.p);
	const daily = isDaily(r.period, xUnit);
	const segments = [
		lead(`${headline(level, daily, 'Strongest rhythm')}: `),
		t(level ? 'strongest ' : ''),
		g('period', 'period'),
		t(` ${periodText(r.period, xUnit)}; `),
		...untestedOr(level, r.p, r.untested)
	].filter((s) => s.text !== '');
	// A peak that beats white noise but not the record's own slow drift (REDFIT, Schulz and
	// Mudelsee 2002): say so, so "clear" is not read past the caution.
	if (level && level !== 'none' && usableP(r.pRed) && r.pRed >= 0.05) {
		segments.push(
			t('; but it does not stand out from slowly drifting (red) noise at that period ('),
			g('p', 'p-value'),
			t(` ${pText(r.pRed)})`)
		);
	}
	segments.push(t('.'));
	return { segments, text: join(segments), level };
}

/**
 * The sentence for a correlogram's first clear peak (Rhythmicity Analysis, correlogram).
 * @param {{lag: number, xUnit?: 'h'|'x units'}} r
 */
export function correlogramSentence(r) {
	const xUnit = r.xUnit === 'x units' ? 'x units' : 'h';
	if (!finite(r.lag)) return null;
	const segments = [
		lead('Repeating pattern: '),
		t('about every '),
		t(periodText(r.lag, xUnit)),
		t(" (the correlogram's first clear peak); this method gives no p-value.")
	];
	return { segments, text: join(segments), level: null };
}

/**
 * The sentence for nonparametric rest-activity measures (NonparametricRA).
 * @param {object} r  { M10onset, L5onset, IS, IV, RA, mWindow, lWindow, clock, xUnit }
 */
export function npcraSentence(r) {
	const xUnit = r.xUnit === 'x units' ? 'x units' : 'h';
	const any = ['M10onset', 'L5onset', 'IS', 'IV', 'RA'].some((k) => finite(r[k]));
	if (!any) return null;
	const m = finite(r.mWindow) && r.mWindow > 0 ? r.mWindow : 10;
	const l = finite(r.lWindow) && r.lWindow > 0 ? r.lWindow : 5;
	const when = (h) =>
		r.clock
			? `about ${clockAbout(h)}`
			: `about ${fixed(h, 1)} ${xUnit === 'h' ? 'h' : 'x units'} after the start`;
	const parts = [];
	if (finite(r.M10onset)) parts.push(`most active ${m} h start ${when(r.M10onset)}`);
	if (finite(r.L5onset)) parts.push(`least active ${l} h start ${when(r.L5onset)}`);
	const scores = [];
	if (finite(r.IS)) scores.push(`day-to-day regularity (IS) ${fixed(r.IS, 2)}`);
	if (finite(r.IV)) scores.push(`fragmentation (IV) ${fixed(r.IV, 2)}`);
	if (finite(r.RA)) scores.push(`rest-activity contrast (RA) ${fixed(r.RA, 2)}`);
	let text = [parts.join(', '), scores.join(', ')].filter(Boolean).join('; ');
	text = `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
	return { segments: [t(text)], text, level: null };
}

// ---------------------------------------------------------------------------------------------
// Per node: which nodes have a summary, and how their metric outputs map onto a sentence.

const RHYTHMICITY_ANALYSES = new Set(['periodogram', 'fft', 'correlogram']);

/**
 * True when the node shows a summary sentence (and its metric rows go under "Details").
 * @param {string} tpName  the TableProcess name (registry key)
 * @param {object} [args]
 */
export function hasResultSummary(tpName, args) {
	if (tpName === 'Cosinor' || tpName === 'NonparametricRA') return true;
	if (tpName === 'FitFunction') return (args?.model ?? 'cosinor') === 'cosinor';
	if (tpName === 'RhythmicityAnalysis') return RHYTHMICITY_ANALYSES.has(args?.analysis);
	return false;
}

export const CONNECT_TEXT = 'Connect a time column to x and a number column to y to see a result.';
export const NO_DATA_TEXT = 'Not enough data to fit a rhythm yet.';
export const NO_RESULT_TEXT = 'No result yet: there may be too few points to analyse.';
export const SEE_NOTE_TEXT = 'No result yet: the note below says why.';

const at = (metrics, key, i) => {
	const arr = metrics?.[key];
	return Array.isArray(arr) ? arr[i] : undefined;
};

/** What to say for a series with no result, by node. */
function emptyText(tpName) {
	return tpName === 'Cosinor' || tpName === 'FitFunction' ? NO_DATA_TEXT : NO_RESULT_TEXT;
}

/** One series' sentence, or null when it has no result. */
function seriesSentence(tpName, args, metrics, i, { xUnit, yUnit, clock }) {
	const v = (key) => at(metrics, key, i);
	if (tpName === 'Cosinor') {
		const perm = v('perm_pvalue');
		return fitSentence({
			period: v('period'),
			mesor: v('mesor'),
			amplitude: v('amplitude'),
			acrophase: v('acrophase'),
			// The permutation test, when it ran, is the one the user asked for; otherwise the
			// fixed-period zero-amplitude F-test (Cornelissen 2014).
			p: usableP(perm) ? perm : v('pvalue'),
			clock,
			xUnit,
			yUnit,
			untested: args?.useFixedPeriod ? null : 'tick "Use fixed period" for a p-value'
		});
	}
	if (tpName === 'FitFunction') {
		return fitSentence({
			period: v('period'),
			mesor: v('mesor'),
			amplitude: v('amplitude'),
			acrophase: v('acrophase'),
			p: v('perm_pvalue'),
			clock,
			xUnit,
			yUnit,
			untested: 'tick "Permutation test for significance" for a p-value'
		});
	}
	if (tpName === 'RhythmicityAnalysis') {
		const analysis = args?.analysis;
		if (analysis === 'correlogram') return correlogramSentence({ lag: v('peak_lag'), xUnit });
		if (analysis === 'fft') {
			const fp = v('fisher_period');
			return spectrumSentence({
				period: finite(fp) ? fp : v('peak_period'),
				p: v('fisher_p'),
				pRed: v('red_p'),
				xUnit,
				untested: null
			});
		}
		const method = args?.pgMethod ?? 'Lomb-Scargle';
		return spectrumSentence({
			period: v('peak_period'),
			p: v('peak_pvalue'),
			pRed: v('red_p'),
			xUnit,
			untested: method === 'Enright' ? 'Enright gives no p-value; Lomb-Scargle does' : null
		});
	}
	if (tpName === 'NonparametricRA') {
		return npcraSentence({
			M10onset: v('M10onset'),
			L5onset: v('L5onset'),
			IS: v('IS'),
			IV: v('IV'),
			RA: v('RA'),
			mWindow: Number(args?.mWindow),
			lWindow: Number(args?.lWindow),
			clock,
			xUnit
		});
	}
	return null;
}

/** "No clear peak between 20 and 28 h." when a spectrum ran but found no peak. */
function noPeakText(tpName, args, metrics, i, xUnit) {
	if (tpName !== 'RhythmicityAnalysis') return null;
	const anyValue = Object.values(metrics ?? {}).some((arr) => finite(arr?.[i]));
	if (!anyValue) return null;
	if (args?.analysis === 'correlogram') return 'No repeating pattern found in the lags checked.';
	const lo = Number(args?.periodMin);
	const hi = Number(args?.periodMax);
	const unit = xUnit === 'h' ? 'h' : 'x units';
	if (args?.analysis === 'periodogram' && finite(lo) && finite(hi)) {
		return `No clear peak between ${lo} and ${hi} ${unit}.`;
	}
	return 'No clear peak found.';
}

/**
 * The summary of one node, or null when the node has none (hasResultSummary).
 *
 * @param {string} tpName
 * @param {object} args  the node args
 * @param {Record<string, number[]>} metrics  metric values by out-key (a `stat_` prefix is
 *   dropped), one value per y series in yIN order
 * @param {object} ctx
 * @param {string[]} ctx.seriesNames  the y columns' display names, in yIN order
 * @param {string|null} [ctx.xType]  the x column's type ('time', 'number', ...)
 * @param {boolean} [ctx.hasX]
 * @param {boolean} [ctx.hasY]
 * @param {boolean} [ctx.hasWarnings]  the node shows warnings that say why there is no result
 * @returns {null | {message: string|null, lines: {name: string|null, segments: object[], text: string}[], more: number}}
 */
export function nodeResultSummary(tpName, args, metrics, ctx = {}) {
	if (!hasResultSummary(tpName, args)) return null;
	const byKey = {};
	for (const [k, arr] of Object.entries(metrics ?? {})) byKey[k.replace(/^stat_/, '')] = arr;
	if (!ctx.hasX || !ctx.hasY) return { message: CONNECT_TEXT, lines: [], more: 0 };
	const names = Array.isArray(ctx.seriesNames) ? ctx.seriesNames : [];
	const xUnit = ctx.xType && ctx.xType !== 'time' ? 'x units' : 'h';
	const clock = args?.phaseReference === 'clock';
	const results = names.map((name, i) => {
		const r = seriesSentence(tpName, args, byKey, i, { xUnit, yUnit: unitFromName(name), clock });
		return { name, r, empty: r ? null : noPeakText(tpName, args, byKey, i, xUnit) };
	});
	if (results.every((x) => !x.r && !x.empty)) {
		return { message: ctx.hasWarnings ? SEE_NOTE_TEXT : emptyText(tpName), lines: [], more: 0 };
	}
	const multi = results.length > 1;
	const lines = results.slice(0, SUMMARY_SERIES_CAP).map(({ name, r, empty }) => {
		const segments = r ? r.segments : [{ text: empty ?? emptyText(tpName) }];
		const text = join(segments);
		return { name: multi ? name : null, segments, text: multi ? `${name}: ${text}` : text };
	});
	return { message: null, lines, more: Math.max(0, results.length - SUMMARY_SERIES_CAP) };
}
