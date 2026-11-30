// @ts-nocheck
// Clock time of day for display: a phase reported as decimal hours after local midnight
// (utils/phaseReference.js, "Clock time of day") shown the way a clock reads, "16:38".
//
// Display only. The ports, stored values, tables and exports keep the decimal hours.
// Pure: no Svelte, no app state.

const pad2 = (n) => String(n).padStart(2, '0');

/**
 * "16:38" for 16.63 (hours after midnight), to the nearest minute. A phase is wrapped to one
 * PERIOD, not one day, so with a period over 24 h it can pass midnight: 24.3 reads
 * "00:18 next day". Empty string for a value that is not a finite number of hours >= 0.
 * @param {number} hours
 * @returns {string}
 */
export function clockHHMM(hours) {
	if (typeof hours !== 'number' || !Number.isFinite(hours) || hours < 0) return '';
	const totalMin = Math.round(hours * 60);
	const days = Math.floor(totalMin / 1440);
	const min = totalMin - days * 1440;
	const text = `${pad2(Math.floor(min / 60))}:${pad2(min % 60)}`;
	if (days === 0) return text;
	return days === 1 ? `${text} next day` : `${text} +${days} days`;
}

/**
 * "16:38 (16.63 h)": the clock reading with the decimal hours a port carries beside it.
 * Falls back to the decimal hours alone ("-0.50 h"), or `empty` for a non-finite value.
 * @param {number} hours
 * @param {{dp?: number, empty?: string}} [opts]
 * @returns {string}
 */
export function formatClockHours(hours, { dp = 2, empty = '–' } = {}) {
	if (typeof hours !== 'number' || !Number.isFinite(hours)) return empty;
	const hhmm = clockHHMM(hours);
	const dec = `${hours.toFixed(dp)} h`;
	return hhmm ? `${hhmm} (${dec})` : dec;
}
