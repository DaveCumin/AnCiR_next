// @ts-nocheck
// One batched layout read per turn (P13, 2026-12-19).
//
// Reading a layout property (getBoundingClientRect, scrollHeight, offsetHeight) after the DOM
// has changed makes the browser lay the page out there and then. Port publishing on every node
// card and the scroll-edge fades each read on their own schedule, between other DOM writes, so
// one session load laid the page out thousands of times (9,314 port measurements and the
// scroll-edge reads were 0.7 s of one load of exemplar 37). Here every such read is queued and
// the queue runs once, after the current task's DOM writes: all reads first (one layout for
// the lot), then all writes the reads asked for.
//
// A macrotask, not requestAnimationFrame: a hidden tab never runs animation frames, and the
// ports and fades must still be right when it is shown (and in headless runs).

/** @type {Map<object, () => (void | (() => void))>} */
const queue = new Map();
let scheduled = false;

function flush() {
	scheduled = false;
	const reads = [...queue.values()];
	queue.clear();
	const writes = [];
	for (const read of reads) {
		try {
			const write = read();
			if (typeof write === 'function') writes.push(write);
		} catch (e) {
			console.error('layout read failed', e);
		}
	}
	for (const write of writes) write();
}

/**
 * Run `read` in the next batched read pass. `read` measures only (no DOM writes) and may
 * return a function that applies what it measured, which runs after every read of the pass.
 * Queued again under the same `owner` before the pass runs, the later `read` replaces the
 * earlier one, so an owner is measured at most once per pass.
 */
export function readLayoutSoon(owner, read) {
	queue.set(owner, read);
	if (!scheduled) {
		scheduled = true;
		setTimeout(flush, 0);
	}
}

/** Drop `owner`'s queued read (it unmounted). */
export function cancelLayoutRead(owner) {
	queue.delete(owner);
}

/** Test seam: run the pending pass now. */
export function _flushLayoutReads() {
	if (scheduled) flush();
}
