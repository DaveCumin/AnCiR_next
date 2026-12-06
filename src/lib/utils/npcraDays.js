// @ts-nocheck
// Day start, valid-day rule and the method line for the nonparametric rest-activity nodes
// (Nonparametric RA, Circadian Function Index, Moving Analysis's rolling NPCRA). Review
// 2026-12-02 of Tonon AC et al. (2026), Standardization of actigraphy processing for research
// platforms, Chronobiol Int, doi:10.1080/07420528.2026.2753649: specify how days are combined
// and where the 24 h cycle starts (p.6), predefine the analysis window, e.g. midnight-to-midnight
// or noon-to-noon (p.9), and exclude invalid periods by prespecified wear-time criteria rather
// than impute them (p.9). The statistics themselves are in utils/npcra.js (DAYS, VALID DAYS);
// this module turns the node's settings into its inputs and says what was done.
//
// DAY START. 'first' (days start at the first sample: what every session saved before the
// option computed), 'midnight', 'noon' or 'clock' (a set time, `dayStartTime` "hh:mm"). On a
// time x the boundary is read on the x column's clock (core/columnTimeZone.js columnClock: its
// own zone, a legacy session's one zone, or the times as written); on a number x, which has no
// clock, the same choices name a value of x: midnight is x = 0 h (and every period after it),
// noon x = 12 h, a set time hh:mm is x = hh + mm/60 h. The first boundary is the last one at or
// before the first sample.
//
// DAYLIGHT SAVING. Days are elapsed time: one period each from the first boundary, as actogram
// rows and Bin Data bins are (decision 5 of the per-column time zone plan: no 23 or 25 h days).
// After a change, days start an hour off the local clock; `dayStartDstNote` says so. A 23 or
// 25 h calendar day would need a profile bin with no epoch or two, and IS, IV and the onsets
// would no longer rest on equal days.
//
// Pure: no Svelte, no app state (the caller passes the zone and the x column's origin).
import { instantToWallClock, wallClockToInstant, wallClockDayjs, zoneLabel } from './time/zones.js';

export const DAY_START_FIRST = 'first';
export const DAY_START_MIDNIGHT = 'midnight';
export const DAY_START_NOON = 'noon';
export const DAY_START_CLOCK = 'clock';
export const DAY_START_VALUES = [
	DAY_START_FIRST,
	DAY_START_MIDNIGHT,
	DAY_START_NOON,
	DAY_START_CLOCK
];

/**
 * The defaults a NEW node starts with (definition.newNodeArgs). Saved sessions keep the
 * `defaults` (first sample, no valid-day rule), so their results do not move.
 *
 * - Day starts at midnight: GGIR's `dayborder` defaults to 0, midnight (GGIR parameter
 *   documentation, CRAN vignette "GGIRParameters"); pyActigraphy folds its profile by clock
 *   time of day (metrics.py `_interdaily_stability` groups by index hour, minute and second);
 *   Tonon et al. (2026, p.9) name midnight-to-midnight as the window commonly used for
 *   calendar-day summaries. On a number x it reads as x = 0 h (see DAY START).
 * - 16 valid hours per day: GGIR's `includedaycrit` default ("Minimum required number of valid
 *   hours in calendar day", default 16; same vignette). Tonon et al. (2026, p.9) say there is no
 *   consensus, so this is a choice to report, not a standard.
 * - 7 valid days: Tonon et al. (2026, p.4) recommend at least 7 consecutive full days
 *   (including Saturday and Sunday) and note that IS and IV may need longer records. This is
 *   a WARNING threshold: a typical 7-day recording that starts mid-morning holds only 6 whole
 *   midnight-to-midnight days, so refusing below 7 refused it. Fewer kept days warn
 *   (fewValidDaysWarning) and the results are computed; only fewer than NPCRA_MIN_DAYS (2)
 *   are refused (2026-12-02).
 * - Rolling NPCRA: 16 h and at least 1 valid day per window (a window is often only a few
 *   days long; 1 is a choice that only blanks a window with no valid day).
 */
export const NEW_NODE_DAY_ARGS = Object.freeze({
	dayStart: DAY_START_MIDNIGHT,
	dayStartTime: '00:00',
	minValidHours: 16,
	minValidDays: 7
});
export const NEW_ROLLING_DAY_ARGS = Object.freeze({
	npcraDayStart: DAY_START_MIDNIGHT,
	npcraDayStartTime: '00:00',
	npcraMinValidHours: 16,
	npcraMinValidDays: 1
});

/** The options of the "Day starts at" control, worded for a time x or a number x. */
export function dayStartOptions(xIsTime) {
	return xIsTime
		? [
				{ value: DAY_START_FIRST, label: 'First sample' },
				{ value: DAY_START_MIDNIGHT, label: 'Midnight' },
				{ value: DAY_START_NOON, label: 'Noon' },
				{ value: DAY_START_CLOCK, label: 'Set time' }
			]
		: [
				{ value: DAY_START_FIRST, label: 'First sample' },
				{ value: DAY_START_MIDNIGHT, label: 'x = 0 h' },
				{ value: DAY_START_NOON, label: 'x = 12 h' },
				{ value: DAY_START_CLOCK, label: 'Set x (h:mm)' }
			];
}

/** "06:30" (or "6:30", "06:30:00") as hours (6.5), or NaN when it is not a time of day. */
export function parseDayStartTime(text) {
	const m = /^\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*$/.exec(String(text ?? ''));
	if (!m) return NaN;
	const h = Number(m[1]);
	const min = Number(m[2]);
	const sec = m[3] == null ? 0 : Number(m[3]);
	if (h > 23 || min > 59 || sec > 59) return NaN;
	return h + min / 60 + sec / 3600;
}

/** The hour a day starts at, for a setting other than 'first' (NaN for a bad set time). */
export function dayStartHour(dayStart, dayStartTime) {
	if (dayStart === DAY_START_MIDNIGHT) return 0;
	if (dayStart === DAY_START_NOON) return 12;
	if (dayStart === DAY_START_CLOCK) return parseDayStartTime(dayStartTime);
	return NaN;
}

const DAY_MS = 86400000;
const clockText = (h) => {
	const totalMin = Math.round(h * 60);
	return `${String(Math.floor(totalMin / 60)).padStart(2, '0')}:${String(totalMin % 60).padStart(2, '0')}`;
};
const hoursText = (h) => `${+Number(h).toFixed(2)} h`;

/** How a clock (from columnClock) is named in a sentence: "Europe/London", "times as recorded". */
export function clockName(clock) {
	if (!clock) return 'UTC';
	if (clock.wall && !clock.legacy) return 'clock times as recorded';
	return zoneLabel(clock.named ?? clock.zone);
}

/**
 * Turn a node's day-start setting into computeNPCRA's `dayOrigin` (in the hours of the x it
 * is given: hours since `originMs` for a time x, the raw values for a number x).
 *
 * @param {{dayStart?: string, dayStartTime?: string, isTime: boolean, originMs?: number|null,
 *   clock?: {zone: string, named?: string, wall?: boolean, legacy?: boolean}}} o
 * @returns {{origin: number|null, label: string, warning: string|null}} `origin` null = days
 *   start at the first sample; `label` the method-line phrase ("days start at midnight
 *   (Europe/London)"); `warning` when the setting could not be used.
 */
export function resolveDayOrigin({
	dayStart,
	dayStartTime,
	isTime,
	originMs = null,
	clock = null
}) {
	const first = { origin: null, label: 'days start at the first sample', warning: null };
	if (!DAY_START_VALUES.includes(dayStart) || dayStart === DAY_START_FIRST) return first;
	const h = dayStartHour(dayStart, dayStartTime);
	if (!Number.isFinite(h)) {
		return {
			...first,
			warning: `The day start time "${dayStartTime ?? ''}" is not a time of day (hh:mm), so days start at the first sample.`
		};
	}
	const what =
		dayStart === DAY_START_MIDNIGHT
			? 'midnight'
			: dayStart === DAY_START_NOON
				? 'noon'
				: clockText(h);
	if (!isTime) {
		return {
			origin: h,
			label: `days start at x = ${hoursText(h)} (x has no clock time)`,
			warning: null
		};
	}
	if (!Number.isFinite(originMs)) return first;
	const zone = clock?.zone ?? 'utc';
	// The last boundary at or before the first sample, found on the local wall clock.
	const wall0 = instantToWallClock(originMs, zone);
	let wall = Math.floor(wall0 / DAY_MS) * DAY_MS + Math.round(h * 3600000);
	if (wall > wall0) wall -= DAY_MS;
	const instant = wallClockToInstant(wall, zone);
	return {
		origin: (instant - originMs) / 3600000,
		label: `days start at ${what} (${clockName(clock)})`,
		warning: null
	};
}

/**
 * The note when a daylight-saving change falls inside a record whose days start on the clock,
 * or null. Days are elapsed time (see DAYLIGHT SAVING), so after the change they start an hour
 * off the local clock.
 * @param {{zone: string, named?: string}} clock
 * @param {{at: number, before: number, after: number}[]} changes (clockDstChanges)
 * @param {number} firstStartMs the first day's start (an instant)
 * @param {number} periodHrs
 */
export function dayStartDstNote(clock, changes, firstStartMs, periodHrs = 24) {
	if (!clock || !changes?.length || !Number.isFinite(firstStartMs)) return null;
	const P = periodHrs > 0 ? periodHrs : 24;
	const c = changes[0];
	const k = Math.max(0, Math.ceil((c.at - firstStartMs) / (P * 3600000)));
	const local = wallClockDayjs(firstStartMs + k * P * 3600000, clock.zone).format('HH:mm');
	const date = wallClockDayjs(c.at, clock.named ?? clock.zone).format('D MMM YYYY');
	const verb = c.after < c.before ? 'ended' : 'began';
	return `Daylight saving ${verb} on ${date} in ${zoneLabel(clock.named ?? clock.zone)}. Days are ${+P.toFixed(4)} h of elapsed time from the first day start, so days after it start at ${local} local time.`;
}

const plural = (n, one, many = one + 's') => (n === 1 ? one : many);

/** Days kept and left out, from computeNPCRA's `days`. */
export function dayCounts(days) {
	const c = { kept: 0, partial: 0, hours: 0 };
	for (const d of days ?? []) c[d.status] = (c[d.status] ?? 0) + 1;
	return c;
}

/**
 * "Days: 12 kept, 2 left out: 1 partial (full days only), 1 with less than 16 h of data." for
 * the panel.
 * @param {object[]} days computeNPCRA's `days`
 * @param {number} minValidHours
 */
export function daysSummary(days, minValidHours = 0) {
	if (!days?.length) return '';
	const c = dayCounts(days);
	const out = c.partial + c.hours;
	if (!out) return `Days: ${c.kept} kept, none left out.`;
	const why = [];
	if (c.partial) why.push(`${c.partial} partial (full days only)`);
	if (c.hours) why.push(`${c.hours} with less than ${hoursText(minValidHours)} of data`);
	return `Days: ${c.kept} kept, ${out} left out: ${why.join(', ')}.`;
}

/**
 * The fewest kept days the nonparametric measures are computed from. IS (Van Someren et al.
 * 1999, p.509) is the variance of the average day's bin means over the variance of all
 * epochs: with one day the average day IS that day, so the two variances are the same and IS
 * is 1 whatever the data. One day carries no day-to-day stability to measure, so below 2 kept
 * days every result is left blank.
 */
export const NPCRA_MIN_DAYS = 2;

/**
 * The kept-day count computeNPCRA refuses below (its `minValidDays`) for a Nonparametric RA or
 * CFI node. The node's "minValidDays" setting is a RECOMMENDATION threshold (fewer kept days
 * give a warning, `fewValidDaysWarning`, and the results are still computed); only fewer than
 * NPCRA_MIN_DAYS are refused. With the valid-day rule off (both settings 0: every session saved
 * before the option) nothing is refused and every result is as before. Rolling NPCRA (Moving
 * Analysis) does not use this: its per-window minimum blanks the window.
 * @param {number} minValidHours
 * @param {number} minValidDays
 */
export function npcraRefuseBelowDays(minValidHours, minValidDays) {
	return Number(minValidHours) > 0 || Number(minValidDays) > 0 ? NPCRA_MIN_DAYS : 0;
}

/**
 * The refusal when too few days are kept (fewer than NPCRA_MIN_DAYS, or none passing the
 * hours rule), naming the series, or null.
 * @param {string} name the series' column name
 * @param {object} res computeNPCRA's result
 * @param {{minValidHours?: number}} opts
 */
export function validDaysRefusal(name, res, opts = {}) {
	if (!res?.refused) return null;
	const h = opts.minValidHours > 0 ? opts.minValidHours : 0;
	const kept = res.daysKept ?? 0;
	const fix =
		h > 0
			? 'Lower "Min valid hours per day", or use a longer recording.'
			: 'Use a longer recording.';
	if (kept === 0 && h > 0) {
		return `"${name}": no day has at least ${hoursText(h)} of data, so IS, IV, RA, M10 and L5 are left blank. ${fix}`;
	}
	const which = h > 0 ? ` with at least ${hoursText(h)} of data` : '';
	return `"${name}": ${kept} valid ${plural(kept, 'day')}${which}, so IS, IV, RA, M10 and L5 are left blank. At least ${NPCRA_MIN_DAYS} are needed: with one day the average day is that day, so IS is 1 whatever the data. ${fix}`;
}

/**
 * The headline when EVERY series was refused by the valid-day rule, so every IS, IV, RA, M10
 * and L5 output is blank; or null. Each series' own notice (validDaysRefusal) says why for that
 * series; with many series those lines are easy to miss, and the blank columns then reach the
 * nodes downstream (a group comparison with no numbers to compare) with nothing said there.
 * Non-blocking: the node still runs, as each refusal does.
 * @param {object[]} results computeNPCRA's result for each series that had data
 * @param {{minValidHours?: number}} opts the node's settings
 */
export function allSeriesRefusedNotice(results, opts = {}) {
	const list = (results ?? []).filter(Boolean);
	if (list.length < 2 || !list.every((r) => r.refused)) return null;
	const h = opts.minValidHours > 0 ? opts.minValidHours : 0;
	const rule =
		h > 0
			? `at least ${NPCRA_MIN_DAYS} days with ${hoursText(h)} of data or more`
			: `at least ${NPCRA_MIN_DAYS} days`;
	return `No series has a result: all ${list.length} have fewer valid days than the ${rule} needed, so every IS, IV, RA, M10 and L5 value is blank and nodes that use them get no numbers. ${h > 0 ? 'Lower "Min valid hours per day", or use longer recordings.' : 'Use longer recordings.'}`;
}

/**
 * The warning when fewer days are kept than the node's "Warn below this many valid days"
 * setting, naming the series, the count, the recommendation and its source; or null. The
 * results are still computed (only fewer than NPCRA_MIN_DAYS are refused).
 * @param {string} name the series' column name
 * @param {object} res computeNPCRA's result
 * @param {{minValidHours?: number, minValidDays?: number}} opts the node's settings
 */
export function fewValidDaysWarning(name, res, opts = {}) {
	if (!res || res.refused) return null;
	const d = opts.minValidDays > 0 ? Math.floor(opts.minValidDays) : 0;
	const kept = res.daysKept ?? 0;
	if (!(d > 0) || kept >= d) return null;
	const h = opts.minValidHours > 0 ? opts.minValidHours : 0;
	const which = h > 0 ? ` with at least ${hoursText(h)} of data` : '';
	return `"${name}": ${kept} valid ${plural(kept, 'day')}${which}, fewer than the ${d} recommended. Tonon et al. (2026, p.4) recommend at least 7 consecutive full days, and IS and IV may need longer records. The results are computed; report the number of days with them.`;
}

/**
 * The notice when days are left out of a series that is still computed (partial days under
 * Full days, days under the valid-hours rule), naming the series, or null. A new node drops
 * days under 16 h by default (NEW_NODE_DAY_ARGS), so a script that leaves the rule at its
 * default sees the count here rather than only in the day table (study 37, 2026-12-03:
 * participant 49 IS 0.402 with the rule, 0.320 without). Mirrored in tools/ancir_runtime.py
 * and .R (days_dropped_notice).
 * @param {string} name the series' column name
 * @param {object} res computeNPCRA's result
 * @param {{minValidHours?: number}} opts the node's settings
 */
export function daysDroppedNotice(name, res, opts = {}) {
	if (!res || res.refused || !res.days?.length) return null;
	const c = dayCounts(res.days);
	const out = (c.partial ?? 0) + (c.hours ?? 0);
	if (!out) return null;
	const why = [];
	if (c.partial) why.push(`${c.partial} partial (full days only)`);
	if (c.hours) {
		const h = opts.minValidHours > 0 ? opts.minValidHours : 0;
		why.push(`${c.hours} with less than ${hoursText(h)} of data`);
	}
	const total = res.days.length;
	return `"${name}": ${out} of ${total} ${plural(total, 'day')} left out (${why.join('; ')}). IS, IV, RA, M10 and L5 rest on the ${c.kept} kept ${plural(c.kept, 'day')}.`;
}

/** The day table rows for a series: [{ day, start, hours, validHours, kept, reason }]. */
export function dayTableRows(days, { originMs = null, clock = null, minValidHours = 0 } = {}) {
	return (days ?? []).map((d, i) => ({
		day: i + 1,
		start:
			Number.isFinite(originMs) && clock
				? wallClockDayjs(originMs + d.start * 3600000, clock.zone).format('YYYY-MM-DD HH:mm')
				: +d.start.toFixed(4),
		hours: +d.hours.toFixed(2),
		validHours: +d.validHours.toFixed(2),
		kept: d.status === 'kept',
		reason:
			d.status === 'partial'
				? 'partial day'
				: d.status === 'hours'
					? `less than ${hoursText(minValidHours)} of data`
					: ''
	}));
}

const epochText = (e) => `${+Number(e).toFixed(4)} h`;

/**
 * The ready-to-paste methods sentence.
 * @param {object} o
 * @param {'npcra'|'cfi'|'rolling'} o.kind
 * @param {number} o.epochHours @param {number} o.period @param {number} o.mWindow
 * @param {number} o.lWindow @param {boolean} o.fullDays @param {string} o.dayStartLabel
 * @param {number} [o.minValidHours] @param {number} [o.minValidDays]
 * @param {{kept: number, considered: number, partial: number}[]} [o.counts] per series
 * @param {number} [o.windowSize] @param {number} [o.stepSize] rolling only
 * @param {string} [o.version] e.g. "β.83.1"
 */
export function npcraMethodLine(o) {
	const M = `M${+Number(o.mWindow).toFixed(2)}`;
	const L = `L${+Number(o.lWindow).toFixed(2)}`;
	const stats = `IS, IV, RA, ${M}, ${L}; Witting et al. 1990; Van Someren et al. 1999`;
	const parts = [];
	if (o.kind === 'cfi') {
		parts.push(
			`Circadian Function Index (Ortiz-Tudela et al. 2010) from nonparametric rest-activity measures (${stats}) on ${epochText(o.epochHours)} epochs`
		);
	} else if (o.kind === 'rolling') {
		parts.push(
			`Rolling nonparametric rest-activity analysis (${stats}) on ${epochText(o.epochHours)} epochs in ${hoursText(o.windowSize)} windows every ${hoursText(o.stepSize)}`
		);
	} else {
		parts.push(
			`Nonparametric rest-activity analysis (${stats}) on ${epochText(o.epochHours)} epochs`
		);
	}
	parts.push(
		`period ${hoursText(o.period)}; ${M} and ${L} windows of ${hoursText(o.mWindow)} and ${hoursText(o.lWindow)}`
	);
	parts.push(o.dayStartLabel || 'days start at the first sample');
	const counts = (o.counts ?? []).filter(Boolean);
	const partial = counts.length ? Math.max(...counts.map((c) => c.partial)) : 0;
	if (o.fullDays) {
		parts.push(
			partial > 0
				? `full days only (${partial} partial ${plural(partial, 'day')} left out)`
				: 'full days only'
		);
	}
	const h = o.minValidHours > 0 ? o.minValidHours : 0;
	const keptText = () => {
		if (!counts.length) return '';
		const kept = counts.map((c) => c.kept);
		const of = counts.map((c) => c.considered);
		const lo = Math.min(...kept);
		const hi = Math.max(...kept);
		const ofLo = Math.min(...of);
		const ofHi = Math.max(...of);
		if (lo === hi && ofLo === ofHi) return ` (${lo} of ${ofLo} days)`;
		return ` (${lo} to ${hi} of ${ofLo === ofHi ? ofLo : `${ofLo} to ${ofHi}`} days per series)`;
	};
	if (h > 0) parts.push(`days with at least ${hoursText(h)} of valid data kept${keptText()}`);
	else if (counts.length && o.kind !== 'rolling') parts.push(`every day kept${keptText()}`);
	const d = o.minValidDays > 0 ? Math.floor(o.minValidDays) : 0;
	if (o.kind === 'rolling') {
		if (d > 0) parts.push(`at least ${d} valid ${plural(d, 'day')} per window`);
	} else if (npcraRefuseBelowDays(h, d) > 0) {
		parts.push(
			d > 0
				? `at least ${NPCRA_MIN_DAYS} valid days required and ${d} recommended (Tonon et al. 2026)`
				: `at least ${NPCRA_MIN_DAYS} valid days required`
		);
	}
	parts.push(
		`values from the ${hoursText(o.period)} profile averaged across the ${h > 0 || o.fullDays ? 'kept ' : ''}days; missing epochs left out, not imputed`
	);
	if (o.version) parts.push(`AnCiR ${o.version}`);
	return parts.join('; ') + '.';
}
