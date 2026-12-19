// @ts-nocheck
// "What do you want to know?" (UX review 2026-12-18, U34): four plain questions offered after
// an import, each answered by the canonical chain of nodes, wired to the user's own columns.
//
// Pure planning: given one data source (its columns and how many hours its time column spans)
// and a question, say which nodes to make and how to wire them, or, in plain words, why the
// question cannot be answered from this data. questionSpawn.js turns a plan into nodes.
//
// Record length. A daily rhythm cannot be judged from less than one whole day: a part of a
// cycle fits a cosine as well as it fits a trend. From one to three days the answer is a first
// look only: the handbook (Chapter 6, "Short records", and its reference [67]) shows that with
// fewer than 3 cycles a period is within an hour of the truth about half the time or less, and
// the Cosinor and Rhythmicity nodes warn below 3 cycles for the same reason
// (utils/inputSanityWarnings.js). Comparing days needs at least two of them.

/** Below this many hours there is not one whole day: no daily-rhythm question is answered. */
export const MIN_DAY_HOURS = 24;
/** Below this many hours (3 cycles of 24 h) a daily-rhythm answer is a first look only. */
export const SHORT_RECORD_HOURS = 72;
/** Comparing days needs at least two of them. */
export const MIN_COMPARE_DAYS_HOURS = 48;
/** More points than this draw as a line, not dots that merge into a blob (review item 6). */
export const LINE_ABOVE_POINTS = 200;
/** At most this many number columns go into one chain (more would crowd one plot). */
export const MAX_SERIES = 6;

export const QUESTIONS = Object.freeze([
	{ key: 'rhythm', label: 'Is there a daily rhythm?' },
	{ key: 'peak', label: 'When does it peak?' },
	{ key: 'overTime', label: 'Show me the data over time' },
	{ key: 'compare', label: 'Compare days or groups' }
]);

/**
 * The columns of a source by kind.
 * @param {{ columns: Array<{ id: number, type: string, name: string }> }} source
 */
export function columnsByKind(source) {
	const cols = source?.columns ?? [];
	return {
		time: cols.filter((c) => c.type === 'time'),
		number: cols.filter((c) => c.type === 'number'),
		category: cols.filter((c) => c.type === 'category')
	};
}

/** Whether a source can be asked anything: a time column and a number column. */
export function canAsk(source) {
	const k = columnsByKind(source);
	return k.time.length > 0 && k.number.length > 0;
}

/** "10 hours", "1.5 days", "14 days": a span in the words a person uses. */
export function spanWords(hours) {
	if (!Number.isFinite(hours) || hours <= 0) return 'no time at all';
	if (hours < 48) {
		const h = Math.round(hours);
		return `${h} ${h === 1 ? 'hour' : 'hours'}`;
	}
	const d = Math.round((hours / 24) * 10) / 10;
	return `${Number.isInteger(d) ? d : d.toFixed(1)} days`;
}

const join = (names) =>
	names.length <= 1
		? (names[0] ?? '')
		: `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

/**
 * The plan for one question.
 *
 * @param {string} key  one of QUESTIONS[].key
 * @param {{ name: string, columns: Array<{ id: number, type: string, name: string }> }} source
 * @param {{ spanHours: number, points?: number }} data  hours the time column spans; rows
 * @returns {{ ok: false, message: string } | { ok: true, steps: Array<object>, message: string }}
 *   Steps: `{ kind: 'analysis', type, inputs, quickPlot }` (inputs are args: `xIN` an id,
 *   `yIN` an array) or `{ kind: 'plot', type, title, series, line? }` (series: the objects
 *   the plot's addData takes, `{ x: {refId}, y: {refId} }` or `{ time: {refId}, values: {refId} }`).
 *   `message` is the notice the spawner shows.
 */
export function planQuestion(key, source, { spanHours, points = 0 } = {}) {
	const k = columnsByKind(source);
	if (!k.time.length) {
		return {
			ok: false,
			message:
				'This data has no time column, so there is no time of day to look at. If one of its ' +
				'columns holds dates or times, set that column to Time in the import.'
		};
	}
	if (!k.number.length) {
		return {
			ok: false,
			message: 'This data has no number column to measure. Check the column types in the import.'
		};
	}
	const t = k.time[0];
	const nums = k.number.slice(0, MAX_SERIES);
	const yIds = nums.map((c) => c.id);
	const what = join(nums.map((c) => c.name));
	const span = spanWords(spanHours);
	const short =
		spanHours < SHORT_RECORD_HOURS
			? ` Your data covers ${span}; with less than 3 days, treat the answer as a first look.`
			: '';
	const tooShortForDay =
		!(spanHours >= MIN_DAY_HOURS) &&
		`Your data covers ${span}. A daily rhythm needs at least one whole day of data, and 3 or ` +
			`more days to judge it well, so this cannot be answered yet. "Show me the data over ` +
			`time" works on any length.`;
	const line = points > LINE_ABOVE_POINTS;

	if (key === 'rhythm') {
		if (tooShortForDay) return { ok: false, message: tooShortForDay };
		return {
			ok: true,
			steps: [
				{ kind: 'analysis', type: 'Cosinor', inputs: { xIN: t.id, yIN: yIds }, quickPlot: true }
			],
			message:
				`Added a Cosinor fit of ${what} over ${t.name}, and a plot of the data with the ` +
				`fitted daily curve. The sentence at the top of the Cosinor says what it found.${short}`
		};
	}

	if (key === 'peak') {
		if (tooShortForDay) return { ok: false, message: tooShortForDay };
		return {
			ok: true,
			steps: [
				{
					kind: 'analysis',
					type: 'AverageProfile',
					inputs: { xIN: t.id, yIN: yIds },
					quickPlot: true
				},
				{ kind: 'analysis', type: 'Cosinor', inputs: { xIN: t.id, yIN: yIds }, quickPlot: false }
			],
			message:
				`Added an average day of ${what} (the plot shows when it is highest) and a Cosinor ` +
				`fit, whose sentence gives the time of the peak.${short}`
		};
	}

	if (key === 'overTime') {
		const steps = [
			{
				kind: 'plot',
				type: 'scatterplot',
				title: `${what} over time`,
				line,
				series: nums.map((c) => ({ x: { refId: t.id }, y: { refId: c.id }, label: c.name }))
			}
		];
		// An actogram stacks one day per row: worth it from 3 days, and for one series (one
		// actogram per column would crowd the canvas).
		const actogram = spanHours >= SHORT_RECORD_HOURS && nums.length === 1;
		if (actogram) {
			steps.push({
				kind: 'plot',
				type: 'actogram',
				title: `${what}: day by day`,
				series: [{ time: { refId: t.id }, values: { refId: nums[0].id } }]
			});
		}
		return {
			ok: true,
			steps,
			message: actogram
				? `Added a plot of ${what} over time, and an actogram that stacks one day per row.`
				: `Added a plot of ${what} over time.`
		};
	}

	if (key === 'compare') {
		if (k.category.length === 1) {
			const g = k.category[0];
			return {
				ok: true,
				steps: [
					{
						kind: 'analysis',
						type: 'GroupComparison',
						inputs: { xIN: g.id, yIN: [nums[0].id] },
						quickPlot: true
					}
				],
				message: `Added a comparison of ${nums[0].name} between the groups in ${g.name}, with a box plot.`
			};
		}
		if (k.category.length > 1) {
			return {
				ok: false,
				message:
					`This data has ${k.category.length} group columns (${join(k.category.map((c) => c.name))}), ` +
					'so which one to compare by is your choice: add a Group comparison from the + menu ' +
					'and pick it there.'
			};
		}
		if (nums.length > 1) {
			if (tooShortForDay) return { ok: false, message: tooShortForDay };
			return {
				ok: true,
				steps: [
					{
						kind: 'analysis',
						type: 'AverageProfile',
						inputs: { xIN: t.id, yIN: yIds },
						quickPlot: true
					}
				],
				message: `Added an average day for each of ${what}, drawn on one plot to compare.${short}`
			};
		}
		if (!(spanHours >= MIN_COMPARE_DAYS_HOURS)) {
			return {
				ok: false,
				message:
					`Your data covers ${span} and has one series, so there are no days or groups to ` +
					'compare yet. Two or more days, or a column that names the groups, are needed.'
			};
		}
		return {
			ok: true,
			steps: [
				{
					kind: 'plot',
					type: 'actogram',
					title: `${what}: day by day`,
					series: [{ time: { refId: t.id }, values: { refId: nums[0].id } }]
				}
			],
			message: `Added an actogram of ${what}: one row per day, so the days can be compared by eye.`
		};
	}

	return { ok: false, message: 'Unknown question.' };
}
