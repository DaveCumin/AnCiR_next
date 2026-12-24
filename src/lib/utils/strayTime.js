// @ts-nocheck
// One or a few times far from all the others, almost always a mistyped date (2206 for 2024).
// The analyses still return, but what they say about the record as a whole (a fitted period
// over 180 years, a list of windows across them) means little, so the node says why.
// Mirrored in tools/ancir_runtime.py and tools/ancir_runtime.R (has_stray_time).

/** At most this share of the times (and always one) may lie outside the main record. */
export const STRAY_TIME_MAX_SHARE = 0.05;
/**
 * The whole record is at least this many times as long as the shortest stretch that holds the
 * other times. An evenly sampled record is about 1.05 times as long; a record in bursts or with
 * a long gap keeps more than 5% of its times on each side of the gap, so it is not flagged
 * however long the gap is. A day of data with one year mistyped by one is at 366.
 */
export const STRAY_TIME_SPAN_RATIO = 100;

/** Said by Double Logistic and by Fit waveform model's double logistic. */
export const STRAY_TIME_FIT_WARNING =
	'One or more times are far from the rest, so the fit covers a mostly empty record and may mean little. Check the time column for a mistyped value.';
/** Said by Moving Analysis when every window kept its row (else windowsLeftOutWarning). */
export const STRAY_TIME_WINDOWS_WARNING =
	'One or more times are far from the rest, so many of the windows hold no data. Check the time column for a mistyped value.';

/**
 * True when a few times (STRAY_TIME_MAX_SHARE) are far from all the others
 * (STRAY_TIME_SPAN_RATIO).
 * @param {number[]} times  valid times, any order
 * @returns {boolean}
 */
export function hasStrayTime(times) {
	const xs = Float64Array.from(times ?? []).filter(Number.isFinite);
	const n = xs.length;
	if (n < 4) return false;
	xs.sort();
	const others = n - Math.max(1, Math.floor(STRAY_TIME_MAX_SHARE * n));
	let main = Infinity;
	for (let i = 0; i + others - 1 < n; i++) main = Math.min(main, xs[i + others - 1] - xs[i]);
	// main = 0: the other times are all one time, which is no record to be far from.
	return main > 0 && xs[n - 1] - xs[0] >= STRAY_TIME_SPAN_RATIO * main;
}

/** The fit warning, as a list, for the times of each fitted series: once however many. */
export function strayTimeFitWarnings(timesPerSeries) {
	return (timesPerSeries ?? []).some(hasStrayTime) ? [STRAY_TIME_FIT_WARNING] : [];
}
