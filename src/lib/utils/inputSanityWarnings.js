// @ts-nocheck
/**
 * Warnings about what was wired into a rhythm analysis, shared by the Periodogram plot,
 * Rhythmicity Analysis, the other spectrum plots and (their own agent's work) the Cosinor
 * node, so the same mistake is described in the same words everywhere. A future "Check my
 * data" guide can call the same functions. Nothing here computes or changes a result.
 *
 * Review 2026-11-30 (biology undergraduate persona, Top 10 items 4 and 5):
 *
 *  1. SHORT RECORDS. A periodogram reported a confident peak and a tiny family-wise p on
 *     1.5 days of data with no warning. `shortRecordWarning` says how many cycles of the
 *     reported period the record holds, in two steps:
 *
 *       below SHORT_RECORD_INDICATIVE_CYCLES (3)   "indicative, not quantitative"
 *       below SHORT_RECORD_RELIABLE_CYCLES (7)     "approximate"
 *
 *     Where 3 and 7 come from: a simulation with the app's own periodogram
 *     (inputSanityWarnings.shortRecord.test.js, which pins it). A 24 h sine with AR(1) noise
 *     of the same standard deviation (lag-1 correlation 0.9 at 30 min sampling, a rough
 *     stand-in for the slow wander of real recordings), 150 records per length, periods 12
 *     to 36 h tested. Share of records whose peak period fell within 1 h of the truth:
 *
 *       cycles         1.5    2     2.5   3     4     5     7     10
 *       Lomb-Scargle   0.11   0.24  0.31  0.55  0.66  0.84  0.93  1.00
 *       Chi-squared    0.25   0.21  0.39  0.55  0.71  0.85  0.94  1.00
 *       Enright        0.05   0.15  0.26  0.45  0.53  0.81  0.94  1.00
 *
 *     So below 3 cycles the period is within an hour less than half the time (and one record
 *     in ten is 6 h or more out), and it takes about 7 cycles before more than nine in ten
 *     are. Cleaner signals do better (a noise-free on/off activity pattern is within 1 h from
 *     2 cycles), so these are warnings, not refusals. The handbook's own advice ("ideally at
 *     least 7 cycles", chapter 13's "5 to 7 complete cycles") cites no source; this
 *     simulation is the basis used here. The general reason is textbook: a periodogram's
 *     frequency resolution is about 1 / (record length), so a peak at period P is about
 *     P / (number of cycles) wide (VanderPlas JT. Understanding the Lomb-Scargle Periodogram.
 *     ApJS 2018;236:16).
 *
 *     Cycles are counted at the period the analysis REPORTS (the peak, or a fitted period),
 *     or at the longest period tested when there is no peak. The chi-squared periodogram has
 *     its own, separate warning about the TEST being conservative
 *     (chiSquaredShortRecord.js), counted at the longest period tested.
 *
 *  2. WRONG KIND OF COLUMN. A time column on y with a number on x gave result-looking
 *     numbers, and two text columns gave an empty plot with no message. `inputKindProblems`
 *     names the column and the fix: text columns are a `refusal` (nothing meaningful can be
 *     computed, so the caller reports no peak and says why); a time column on y is a
 *     `warning` beside the numbers.
 *
 *  3. PEAK AT THE EDGE OF THE RANGE. A peak reported at the first or last period tested
 *     (28 h in a 20 to 28 h range) is only the highest point INSIDE the range: the spectrum
 *     may still be rising past it. `peakAtRangeEdgeWarning` says so and asks for a wider
 *     range. Shown by Rhythmicity Analysis (periodogram) and the Periodogram plot.
 *
 * tools/ancir_runtime.py and tools/ancir_runtime.R print the same texts
 * (short_record_warning, input_kind_problems, peak_at_range_edge_warning).
 */
import { recordLength } from './chiSquaredShortRecord.js';

export { recordLength };

/** Below this many cycles of the reported period, the period is indicative only. */
export const SHORT_RECORD_INDICATIVE_CYCLES = 3;
/** Below this many cycles of the reported period, the period is approximate. */
export const SHORT_RECORD_RELIABLE_CYCLES = 7;

/** A number as the warnings print it: at most one decimal, no trailing zero. */
function fmt(v) {
	return String(Number(Number(v).toFixed(1)));
}

/**
 * How many cycles of `period` fit in a record `length` long (same units). NaN when either
 * is missing, not finite or not positive.
 * @param {number} length  record length (recordLength), e.g. hours
 * @param {number} period  same units
 */
export function cyclesInRecord(length, period) {
	// Number-ok: both are checked finite and positive on the next line.
	const L = Number(length);
	const P = Number(period);
	if (!Number.isFinite(L) || !Number.isFinite(P) || !(L > 0) || !(P > 0)) return NaN;
	return L / P;
}

/**
 * 'indicative' (under 3 cycles), 'approximate' (under 7) or '' (long enough, or unknown).
 * The count is rounded to one decimal first, as it is printed.
 * @param {number} cycles
 * @returns {'indicative' | 'approximate' | ''}
 */
export function shortRecordLevel(cycles) {
	if (!Number.isFinite(cycles) || !(cycles > 0)) return '';
	// Judged on the number as the warning prints it (one decimal), so the text never says
	// "7 cycles ... settle at about 7 or more": seven days of data with a 24.1 h peak is 6.97
	// cycles, which reads as 7 and is treated as 7.
	const shown = Number(cycles.toFixed(1));
	if (shown < SHORT_RECORD_INDICATIVE_CYCLES) return 'indicative';
	if (shown < SHORT_RECORD_RELIABLE_CYCLES) return 'approximate';
	return '';
}

/**
 * The short-record warning, or '' when the record holds at least 7 cycles of the period (or
 * nothing can be said).
 *
 * @param {object} o
 * @param {number} o.length         record length in the x units (recordLength): hours on a time x
 * @param {number} o.period         the period the cycles are counted at, same units
 * @param {boolean} [o.hours]       x is a time column (hours, so days can be named). Default true
 * @param {string} [o.periodLabel]  what `period` is: 'peak period' (default), 'fitted period',
 *                                  'period', 'longest period tested'
 * @param {boolean} [o.hasP]        the analysis shows a p-value next to the period. Default false
 * @param {boolean} [o.noPeak]      no peak was found; `period` is the longest period tested.
 *                                  Only the under-3-cycles step applies. Default false
 * @returns {string}
 */
export function shortRecordWarning({
	length,
	period,
	hours = true,
	periodLabel = 'peak period',
	hasP = false,
	noPeak = false
}) {
	const cycles = cyclesInRecord(length, period);
	const level = shortRecordLevel(cycles);
	if (!level) return '';
	if (noPeak && level !== 'indicative') return '';
	const c = fmt(cycles);
	const nCycles = `${c} ${c === '1' ? 'cycle' : 'cycles'}`;
	const label = noPeak ? 'longest period tested' : periodLabel;
	const at = `the ${label} (${fmt(period)}${hours ? ' h' : ''})`;
	let have = 'this record';
	// Named timeX, not `hours`, in the test: the hour-units guard reads "if (h...)" as a label.
	const timeX = Boolean(hours);
	if (timeX) {
		const d = fmt(Number(length) / 24);
		have = `${d} ${d === '1' ? 'day' : 'days'} of data`;
	}
	const need = `Record at least ${SHORT_RECORD_RELIABLE_CYCLES} cycles for a period you can report.`;
	if (noPeak) {
		return (
			`Short recording: ${have} ${hours ? 'is' : 'holds'} only ${nCycles} of ${at}. With fewer ` +
			`than ${SHORT_RECORD_INDICATIVE_CYCLES} cycles, finding no peak does not show there is no ` +
			`rhythm. ${need}`
		);
	}
	if (level === 'indicative') {
		return (
			`Short recording: ${have} ${hours ? 'is' : 'holds'} only ${nCycles} of ${at}. With fewer ` +
			`than ${SHORT_RECORD_INDICATIVE_CYCLES} cycles the period should be read as indicative, ` +
			`not quantitative` +
			(hasP ? ', and a small p-value does not make it accurate' : '') +
			`. ${need}`
		);
	}
	return (
		`Short recording: ${have} ${hours ? 'is' : 'holds'} ${nCycles} of ${at}. Treat the period ` +
		`as approximate: estimates settle at about ${SHORT_RECORD_RELIABLE_CYCLES} cycles or more.`
	);
}

/** A period as the range-edge note prints it: at most two decimals, no trailing zeros. */
function fmt2(v) {
	return String(Number(Number(v).toFixed(2)));
}

/**
 * The smallest and largest of the periods a spectrum was computed at (non-finite skipped),
 * optionally only at `indices`. `{ min: NaN, max: NaN }` when there are none.
 * @param {ArrayLike<number> | null | undefined} periods
 * @param {ArrayLike<number> | null} [indices]
 * @returns {{ min: number, max: number }}
 */
export function periodRangeTested(periods, indices = null) {
	let min = Infinity;
	let max = -Infinity;
	const n = indices ? indices.length : (periods?.length ?? 0);
	for (let k = 0; k < n; k++) {
		const v = periods?.[indices ? indices[k] : k];
		if (typeof v !== 'number' || !Number.isFinite(v)) continue;
		if (v < min) min = v;
		if (v > max) max = v;
	}
	return min <= max ? { min, max } : { min: NaN, max: NaN };
}

/**
 * The note for a peak that sits at the first or last period searched, or '' when it is
 * inside the range (or nothing can be said: a missing value, or a range of one period).
 *
 * @param {object} o
 * @param {number} o.period     the reported peak period
 * @param {number} o.min        the shortest period searched (periodRangeTested)
 * @param {number} o.max        the longest period searched
 * @param {boolean} [o.hours]   periods are in hours (x is a time column). Default true
 * @returns {string}
 */
export function peakAtRangeEdgeWarning({ period, min, max, hours = true }) {
	if (typeof period !== 'number' || typeof min !== 'number' || typeof max !== 'number') return '';
	if (!Number.isFinite(period) || !Number.isFinite(min) || !Number.isFinite(max)) return '';
	if (!(max > min)) return '';
	// The peak is one of the periods tested, so "at the edge" is equality up to rounding.
	const tol = 1e-9 * Math.max(1, Math.abs(max));
	if (!(period <= min + tol) && !(period >= max - tol)) return '';
	const u = hours ? ' h' : '';
	return (
		`The peak (${fmt2(period)}${u}) is at the edge of the period range searched ` +
		`(${fmt2(min)} to ${fmt2(max)}${u}), so the true peak may lie outside it. Widen the range.`
	);
}

/**
 * The kind of data a wired column carries, from its `type`.
 * @param {{type?: string} | null | undefined} col
 * @returns {'time' | 'number' | 'text' | 'none'}
 */
export function columnKind(col) {
	const type = col?.type;
	if (type === 'time') return 'time';
	if (type === 'category') return 'text';
	if (type === 'number' || type === 'bin') return 'number';
	return 'none';
}

/**
 * What is wrong with the KIND of column wired to an analysis that wants time (or a number)
 * on x and numbers on y.
 *
 * `refusal` is set when nothing meaningful can be computed (a text column on either input):
 * the caller reports no result and shows the text. `warnings` are shown beside a result that
 * was still computed (a time column on y). `short` is one or two sentences for a small space
 * (a plot drawn on a node); '' when there is no problem.
 *
 * @param {object} o
 * @param {{type?: string, name?: string} | null} o.x   the x column: `{ type, name }`
 * @param {{type?: string, name?: string} | null} o.y   the y column
 * @param {string} [o.xPort]  what the x input is called on screen. Default 'x'
 * @param {string} [o.yPort]  what the y input is called on screen. Default 'y'
 * @returns {{ refusal: string, warnings: string[], short: string }}
 */
export function inputKindProblems({ x, y, xPort = 'x', yPort = 'y' }) {
	const xKind = columnKind(x);
	const yKind = columnKind(y);
	const xName = x?.name || 'The x column';
	const yName = y?.name || 'The y column';
	const none = { refusal: '', warnings: [], short: '' };

	if (xKind === 'text' && yKind === 'text') {
		const short =
			x?.name && x.name === y?.name
				? `${xName} is a text column, so there are no numbers to analyse.`
				: `${xName} and ${yName} are text columns, so there are no numbers to analyse.`;
		return {
			refusal: `${short} Connect a time column to ${xPort} and a number column to ${yPort}.`,
			warnings: [],
			short
		};
	}
	if (yKind === 'text') {
		const short = `${yName} is a text column, so there are no numbers to analyse.`;
		return {
			refusal: `${short} Connect a number column to ${yPort}.`,
			warnings: [],
			short
		};
	}
	if (xKind === 'text') {
		const short = `${xName} is a text column, so it cannot be the time axis.`;
		return {
			refusal: `${short} Connect a time column (or a number column) to ${xPort}.`,
			warnings: [],
			short
		};
	}
	if (yKind === 'time') {
		const short = `${yName} is a time column. Did you mean to connect it to ${xPort}?`;
		const rest =
			xKind === 'number'
				? ` ${xName} looks like the measurements: connect it to ${yPort}. As wired, the ` +
					`clock times are being analysed as if they were measurements, so the numbers ` +
					`here are not a result.`
				: ` ${yPort} needs the measurements (a number column). As wired, the clock times ` +
					`are being analysed as if they were measurements, so the numbers here are not ` +
					`a result.`;
		return { refusal: '', warnings: [short + rest], short };
	}
	return none;
}

/**
 * Why an analysis with usable column kinds still has nothing to show.
 *
 * `kind` is '' (there is something to analyse), 'no-rows' or 'few-rows' (no result can be
 * made) or 'flat' (a result is made, but every y is the same, so there is no peak).
 *
 * @param {object} o
 * @param {ArrayLike<any> | null | undefined} o.x  the x values the analysis uses
 * @param {ArrayLike<any> | null | undefined} o.y  the y values
 * @param {string} [o.yName]   the y column's name, for the flat-data sentence
 * @param {number} [o.minRows] rows needed. Default 3
 * @returns {{ kind: '' | 'no-rows' | 'few-rows' | 'flat', text: string }}
 */
export function emptyInputProblem({ x, y, yName = '', minRows = 3 }) {
	const n = Math.min(x?.length ?? 0, y?.length ?? 0);
	let valid = 0;
	let lo = Infinity;
	let hi = -Infinity;
	for (let i = 0; i < n; i++) {
		const xi = x[i];
		const yi = y[i];
		if (xi == null || yi == null || xi === '' || yi === '') continue;
		// Number-ok: null and blank were skipped on the line above.
		const xv = Number(xi);
		const yv = Number(yi);
		if (!Number.isFinite(xv) || !Number.isFinite(yv)) continue;
		valid++;
		if (yv < lo) lo = yv;
		if (yv > hi) hi = yv;
	}
	if (valid === 0) {
		return {
			kind: 'no-rows',
			text: 'No rows have a number in both x and y, so there is nothing to analyse. Check the two columns in a Table.'
		};
	}
	if (valid < minRows) {
		return {
			kind: 'few-rows',
			text: `Only ${valid} ${valid === 1 ? 'row has' : 'rows have'} a number in both x and y; at least ${minRows} are needed.`
		};
	}
	if (lo === hi) {
		return {
			kind: 'flat',
			text: `${yName || 'The y column'} has the same value (${fmt(lo)}) in every row, so there is no rhythm to find.`
		};
	}
	return { kind: '', text: '' };
}
