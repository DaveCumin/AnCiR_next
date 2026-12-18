// @ts-nocheck
// Short, plain definitions of the result words a node shows (U35): the glossary popovers on
// the summary sentence and on the metric labels under "Details". One or two sentences each,
// with the handbook glossary row they come from (`anchor`, a row id in
// handbook/src/lib/sections/GlossarySection.svelte, deep-linked as HANDBOOK_URL#<anchor>) and
// the source the wording rests on (`source`). glossary.test.js checks every entry has all
// three and that each anchor exists in the handbook.
//
// Sources:
//   - The AnCiR handbook glossary (Appendix A), whose wording these follow.
//   - Cornelissen G (2014). Cosinor-based rhythmometry. Theoretical Biology and Medical
//     Modelling 11:16. https://doi.org/10.1186/1742-4682-11-16. Defines the MESOR (Midline
//     Estimating Statistic Of Rhythm, a rhythm-adjusted mean), the amplitude (half the extent
//     of the rhythmic change in a cycle approximated by the fitted cosine) and the acrophase
//     (the timing of the overall high values recurring in each cycle).
//   - Wasserstein RL, Lazar NA (2016). The ASA statement on p-values: context, process, and
//     purpose. The American Statistician 70(2):129-133.
//     https://doi.org/10.1080/00031305.2016.1154108. Principle 2: a p-value is not the
//     probability that the data were produced by random chance alone; principle 5: it does not
//     measure the size of an effect.
//
// Pure data and functions, no imports.

const HANDBOOK = 'AnCiR handbook, Appendix A Glossary';
const CORNELISSEN = 'Cornelissen 2014, Theor Biol Med Model 11:16';
const ASA = 'Wasserstein and Lazar 2016, Am Stat 70:129-133 (principles 2 and 5)';

/** @type {Record<string, {term: string, text: string, anchor: string, source: string}>} */
export const GLOSSARY = Object.freeze({
	mesor: {
		term: 'MESOR',
		text: 'The average level of the fitted rhythm, its midline. A "rhythm-adjusted mean" that is not thrown off by uneven sampling across the cycle.',
		anchor: 'gloss-mesor',
		source: `${HANDBOOK} (MESOR); ${CORNELISSEN}`
	},
	amplitude: {
		term: 'Amplitude',
		text: "How big the rhythm's swing is: half the distance from the lowest to the highest point of the fitted curve. (Some authors use the full height instead.)",
		anchor: 'gloss-amplitude',
		source: `${HANDBOOK} (Amplitude); ${CORNELISSEN}`
	},
	acrophase: {
		term: 'Acrophase',
		text: 'The time the fitted rhythm reaches its peak in each cycle, for example the warmest time of day. AnCiR gives it as a time of day or as hours after the first sample.',
		anchor: 'gloss-acrophase',
		source: `${HANDBOOK} (Acrophase); ${CORNELISSEN}`
	},
	bathyphase: {
		term: 'Bathyphase',
		text: 'The time the fitted rhythm reaches its lowest point (its trough). For a single cosine it is half a period after the acrophase.',
		anchor: 'gloss-bathyphase',
		source: `${HANDBOOK} (Bathyphase)`
	},
	period: {
		term: 'Period',
		text: 'The length of one full cycle of a rhythm, usually in hours. A daily rhythm has a period of about 24 h.',
		anchor: 'gloss-period',
		source: `${HANDBOOK} (Period, Circadian rhythm)`
	},
	'p-value': {
		term: 'p-value',
		text: 'How often a result at least this striking would turn up if there were no real effect (here, no rhythm). A small p is evidence against "no rhythm"; it is not the chance the result is a fluke, and it does not say how big the rhythm is.',
		anchor: 'gloss-p-value',
		source: `${HANDBOOK} (p-value); ${ASA}`
	},
	'r-squared': {
		term: 'R²',
		text: 'How much of the ups and downs in the data the fitted curve explains, from 0 (none of it) to 1 (all of it).',
		anchor: 'gloss-r-squared',
		source: `${HANDBOOK} (Coefficient of determination)`
	},
	'confidence-interval': {
		term: 'Confidence interval (CI)',
		text: 'A range of plausible values for a result. For a 95% interval: if the study were repeated many times, about 95% of such intervals would contain the true value.',
		anchor: 'gloss-confidence-interval',
		source: `${HANDBOOK} (Confidence interval)`
	}
});

/**
 * The entry for `id`, or null.
 * @param {string} id
 */
export function glossaryEntry(id) {
	return typeof id === 'string' && Object.hasOwn(GLOSSARY, id) ? GLOSSARY[id] : null;
}

// Metric out-keys whose words have an entry, by node. The cosine fits only for the cosine
// words: a rectangular wave's or a double logistic's `mesor` is a midline or a baseline, not a
// MESOR (core/outputLabels.js MIDLINE / BASELINE), so it gets none.
const COSINE_KEYS = [
	[/^(period|period_c\d+|period_h1)$/, 'period'],
	[/^mesor$/, 'mesor'],
	[/^(amplitude|amplitude_h1|amplitude_c\d+)$/, 'amplitude'],
	[/^(acrophase|acrophase_h1|acrophase_c\d+)$/, 'acrophase'],
	[/^(bathyphase|bathyphase_h1|bathyphase_c\d+)$/, 'bathyphase']
];
const SHARED_KEYS = [
	[/^(pvalue|perm_pvalue|peak_pvalue|fisher_p|red_p)$/, 'p-value'],
	[/^(rsquared|r2)$/, 'r-squared'],
	[/(_ci(Low|High)|^ci(Low|High))$/, 'confidence-interval'],
	[/^peak_period$|^fisher_period$/, 'period']
];

/**
 * The glossary id for one metric row, or null.
 * @param {string} tpName  the TableProcess name (registry key)
 * @param {string} key     the `args.out` key (`stat_` prefix allowed)
 * @param {object} [args]
 * @returns {string|null}
 */
export function glossaryIdForMetric(tpName, key, args) {
	if (typeof key !== 'string') return null;
	const k = key.replace(/^stat_/, '');
	for (const [re, id] of SHARED_KEYS) if (re.test(k)) return id;
	const cosine =
		tpName === 'Cosinor' || (tpName === 'FitFunction' && (args?.model ?? 'cosinor') === 'cosinor');
	if (cosine) for (const [re, id] of COSINE_KEYS) if (re.test(k)) return id;
	return null;
}
