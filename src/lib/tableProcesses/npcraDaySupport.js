// @ts-nocheck
// Node-side glue for the day start of the nonparametric rest-activity nodes (Nonparametric
// RA, Circadian Function Index, Moving Analysis's rolling NPCRA): reads the x column's clock
// (core/columnTimeZone.js columnClock) and origin, which the pure utils/npcraDays.js must not
// touch. The clock is read ONLY when the day starts on the clock of a time x, as
// phaseReferenceSupport.js does: node compute tests mock core.svelte without `appState`.
import { columnClock, clockDstChanges } from '$lib/core/columnTimeZone.js';
import { timeOriginMs } from '$lib/utils/phaseReference.js';
import { max } from '$lib/utils/stats.js';
import { DAY_START_FIRST, resolveDayOrigin, dayStartDstNote } from '$lib/utils/npcraDays.js';

function timeEndMs(col) {
	if (!col || col.type !== 'time' || typeof col.getData !== 'function') return null;
	const m = max(col.getData() ?? []);
	const n = Number(m);
	return m == null || !Number.isFinite(n) ? null : n;
}

/**
 * Resolve a node's day start against its x column.
 * @param {string|undefined} dayStart  the node's setting (absent = first sample)
 * @param {string|undefined} dayStartTime  "hh:mm" for a set time
 * @param {object|null} xCol
 * @param {number} [period=24]
 * @returns {{origin: number|null, label: string, warning: string|null, dstNote: string|null,
 *   clock: object|null, originMs: number|null}}
 */
export function resolveNodeDayStart(dayStart, dayStartTime, xCol, period = 24) {
	const none = { clock: null, originMs: null, dstNote: null };
	if (dayStart == null || dayStart === DAY_START_FIRST) {
		return { ...resolveDayOrigin({ dayStart: DAY_START_FIRST, isTime: false }), ...none };
	}
	const isTime = xCol?.type === 'time';
	if (!isTime) return { ...resolveDayOrigin({ dayStart, dayStartTime, isTime: false }), ...none };
	const clock = columnClock(xCol);
	const originMs = timeOriginMs(xCol);
	const r = resolveDayOrigin({ dayStart, dayStartTime, isTime: true, originMs, clock });
	let dstNote = null;
	if (r.origin != null) {
		const changes = clockDstChanges(clock, originMs, timeEndMs(xCol));
		dstNote = dayStartDstNote(clock, changes, originMs + r.origin * 3600000, period);
	}
	return { ...r, clock, originMs, dstNote };
}
