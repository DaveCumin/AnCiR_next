/**
 * The epoch length coded on line 4 (index 3) of an Actiwatch / MotionWatch AWD header.
 *
 * Review STAT-U1 (2026-10-03): the importer read every code as code x 15 s. No manufacturer
 * (CamNtech) specification of the AWD header was found. The only published mapping found is
 * the one in pyActigraphy (Hammad et al. 2021, PLoS Comput. Biol. 17:e1009302;
 * pyActigraphy/io/awd/awd.py, `frequency_code`):
 *
 *   '1' 15 s, '2' 30 s, '4' 60 s, '8' 2 min, '20' 5 min, '81' 2 s, 'C1' 5 s, 'C2' 10 s.
 *
 * The first five are code x 15 s, so the old rule agreed with them. '81' read as 1,215 s
 * (20 min 15 s) instead of 2 s, and 'C1' / 'C2' (not numbers) fell back to 1 min instead of
 * 5 s and 10 s. Those three now follow the table. Any other code keeps the old x 15 s reading
 * (or 1 min when it is not a positive number) with `known: false`, so the importer can say
 * the epoch length is a guess.
 */

/** pyActigraphy's frequency_code, in seconds. */
export const AWD_EPOCH_SECONDS = Object.freeze({
	1: 15,
	2: 30,
	4: 60,
	8: 120,
	20: 300,
	81: 2,
	C1: 5,
	C2: 10
});

/**
 * @param {unknown} raw  the header cell (line index 3)
 * @returns {{ seconds: number, known: boolean, code: string }}
 */
export function awdEpochSeconds(raw) {
	const code = String(raw ?? '')
		.trim()
		.toUpperCase();
	if (Object.prototype.hasOwnProperty.call(AWD_EPOCH_SECONDS, code)) {
		return {
			seconds: AWD_EPOCH_SECONDS[/** @type {keyof typeof AWD_EPOCH_SECONDS} */ (code)],
			known: true,
			code
		};
	}
	const n = Number(code);
	if (code !== '' && Number.isFinite(n) && n > 0) return { seconds: n * 15, known: false, code };
	return { seconds: 60, known: false, code };
}

/** True when the header cell is an epoch code the importer can read (a known code or a positive number). */
export function isAwdIntervalCode(raw) {
	const code = String(raw ?? '')
		.trim()
		.toUpperCase();
	if (Object.prototype.hasOwnProperty.call(AWD_EPOCH_SECONDS, code)) return true;
	const n = Number(code);
	return code !== '' && Number.isFinite(n) && n > 0;
}

/**
 * The start time on line 3 (index 2) of an AWD header.
 *
 * Review 2026-11-30 (biology undergraduate persona, item 2): only "HH:mm" was read, so a
 * header written "09:38:00 AM" (a 12-hour clock with seconds) was silently imported as
 * midnight and every time in the record was 9 h 38 min early. Read here:
 *
 *   24-hour  "16:22", "16:22:05", "9:05"
 *   12-hour  "09:38 AM", "9:38:00 pm", "12:05am", "12:00 P.M."   (12 AM is 00, 12 PM is 12)
 *
 * Fractions of a second are dropped. Anything else (an hour above 23, an hour above 12 or
 * equal to 0 with PM, words) is null, and the importer says so instead of guessing.
 *
 * @param {unknown} raw  the header cell
 * @returns {{ hour: number, minute: number, second: number } | null}
 */
export function parseAwdStartTime(raw) {
	const m = String(raw ?? '')
		.trim()
		.match(/^(\d{1,2}):(\d{2})(?::(\d{2})(?:[.,]\d+)?)?\s*(?:([AaPp])\.?\s*[Mm]\.?)?$/);
	if (!m) return null;
	let hour = Number(m[1]);
	const minute = Number(m[2]);
	const second = m[3] == null ? 0 : Number(m[3]);
	if (minute > 59 || second > 59) return null;
	const half = m[4]?.toUpperCase();
	if (half) {
		// "00:15 AM" is unambiguous (a quarter past midnight); "00:15 PM" and "13:00 AM" are not.
		if (hour > 12 || (hour === 0 && half === 'P')) return null;
		if (half === 'A') hour = hour === 12 ? 0 : hour;
		else hour = hour === 12 ? 12 : hour + 12;
	} else if (hour > 23) {
		return null;
	}
	return { hour, minute, second };
}

/**
 * What the import preview says when an AWD header's start date or time could not be read,
 * or '' when both were. The recording is still shown (from midnight, or from today's date),
 * so the message says exactly what was assumed and how to put it right.
 *
 * @param {object} o
 * @param {string} o.dateStr      header line 2 as written
 * @param {string} o.timeStr      header line 3 as written
 * @param {boolean} o.dateOk      the date was read
 * @param {boolean} o.timeOk      the time was read
 * @returns {string}
 */
export function awdStartWarning({ dateStr, timeStr, dateOk, timeOk }) {
	const shown = (s) => (String(s ?? '').trim() === '' ? 'blank' : `"${String(s).trim()}"`);
	const fix =
		'Open the file in a text editor, correct the line, and import it again, or keep in mind ' +
		'that every clock time in this recording is shifted.';
	if (!dateOk) {
		return (
			`The start date on line 2 of this AWD file (${shown(dateStr)}) could not be read. ` +
			`It should look like 22-Apr-1997. The recording is shown as starting at midnight today ` +
			`instead, so its dates and clock times are not the real ones. ${fix}`
		);
	}
	if (!timeOk) {
		return (
			`The start time on line 3 of this AWD file (${shown(timeStr)}) could not be read. ` +
			`It should look like 16:22 or 09:38:00 AM. The recording is shown as starting at ` +
			`midnight (00:00) instead, so every time is earlier than it really was. ${fix}`
		);
	}
	return '';
}
