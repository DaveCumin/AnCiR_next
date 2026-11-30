// @ts-nocheck
// How a node card shows its scalar-metric rows (review 2026-11-30, items 7 and 8). Display
// only: the ports, their columns and their values are untouched, so saved wiring keeps working.
//
//   - metricRowHidden: a row that only repeats another one (Cosinor's H1 ports with a single
//     curve or harmonic). The card still shows it while a wire is attached to it.
//   - metricEmptyReason / metricEmptyNotes: why a row has no value under the node's current
//     settings ("needs a fixed period"), so a dash is never left unexplained.
//   - metricIsClockTime: the row is a phase reported as clock time of day, which the card
//     shows as HH:MM beside the decimal hours.
//
// Pure data and functions, import-free (like core/outputLabels.js), keyed by the TableProcess
// name (registry key). A node with no entry gets the plain behaviour.

const isClock = (args) => args?.phaseReference === 'clock';

// Phase keys per node that follow `phaseReference`. A phase ANGLE (a difference) is not a
// clock time, so `phase_angle` is not here.
const CLOCK_KEYS = {
	Cosinor: /^(acrophase|bathyphase)(_h1|_c\d+|_ciLow|_ciHigh)?$/,
	FitFunction: /^(acrophase|bathyphase|onset|offset)(_h1|_c\d+)?$/,
	DoubleLogistic: /^(acrophase|bathyphase|onset|offset)$/,
	RectangularWave: /^(acrophase|bathyphase|onset|offset)$/,
	NonparametricRA: /^(M10onset|L5onset)$/
};

const cosinorMultiHarmonic = (args) =>
	(args?.useFixedPeriod ?? false) && Number(args?.nHarmonics ?? 1) > 1;

const COSINOR_FIXED_ONLY = /^(pvalue|amplitude_ci(Low|High)|acrophase_ci(Low|High))$/;

export const FIXED_PERIOD_REASON = 'needs a fixed period: tick "Use fixed period"';
export const PERMUTATION_REASON = 'tick "Test significance (model vs chance)" to run it';

/**
 * True when the row for output `key` only repeats another row under these settings.
 * Cosinor: `amplitude_h1`, `acrophase_h1` and `bathyphase_h1` equal `amplitude`, `acrophase`
 * and `bathyphase` unless a fixed-period fit has more than one harmonic.
 * @param {string} tpName
 * @param {string} key  the `args.out` key
 * @param {object} args
 */
export function metricRowHidden(tpName, key, args) {
	if (tpName === 'Cosinor') return /_h1$/.test(key) && !cosinorMultiHarmonic(args);
	return false;
}

/**
 * Why output `key` has no value under these settings, or null when it should have one (a
 * dash then means the calculation gave nothing, which the node's warnings explain).
 * @param {string} tpName
 * @param {string} key
 * @param {object} args
 * @returns {string|null}
 */
export function metricEmptyReason(tpName, key, args) {
	if (tpName === 'Cosinor') {
		if (COSINOR_FIXED_ONLY.test(key) && !(args?.useFixedPeriod ?? false)) {
			return FIXED_PERIOD_REASON;
		}
		if (key === 'perm_pvalue' && !args?.permuteTest) return PERMUTATION_REASON;
	}
	return null;
}

/**
 * One plain sentence per reason for the empty rows among `keys` (the rows the card shows),
 * for a note under the metric rows. Empty when every shown row should have a value.
 * @param {string} tpName
 * @param {string[]} keys  the `args.out` keys of the visible metric rows
 * @param {object} args
 * @returns {string[]}
 */
export function metricEmptyNotes(tpName, keys, args) {
	const reasons = new Set((keys ?? []).map((k) => metricEmptyReason(tpName, k, args)));
	const notes = [];
	if (reasons.has(FIXED_PERIOD_REASON)) {
		notes.push(
			'The p-value and CI rows show "–" because they need a fixed period: tick "Use fixed period".'
		);
	}
	if (reasons.has(PERMUTATION_REASON)) {
		notes.push(
			'Permutation p-value shows "–" until you tick "Test significance (model vs chance)".'
		);
	}
	return notes;
}

/**
 * True when output `key` is a phase reported as clock time of day (decimal hours after local
 * midnight), which reads better as HH:MM.
 * @param {string} tpName
 * @param {string} key
 * @param {object} args
 */
export function metricIsClockTime(tpName, key, args) {
	return isClock(args) && !!CLOCK_KEYS[tpName]?.test(key);
}
