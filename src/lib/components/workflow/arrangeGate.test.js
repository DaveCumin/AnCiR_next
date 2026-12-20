import { describe, it, expect } from 'vitest';
import { readyToArrange, sizeWatch, STILL_MS, MAX_WAIT_MS } from './arrangeGate.js';

// When a loaded session may be arranged and shown (arrangeGate.js): once its node sizes have
// stopped changing and nothing is computing, or after a bounded wait whatever is running.

describe('readyToArrange', () => {
	const since = 1000;

	it('waits for the still period after the last node was mounted', () => {
		const s = { since, lastChange: 0, pending: 0 };
		expect(readyToArrange({ ...s, now: since })).toBe(false);
		expect(readyToArrange({ ...s, now: since + STILL_MS - 1 })).toBe(false);
		expect(readyToArrange({ ...s, now: since + STILL_MS })).toBe(true);
	});

	it('a change (a card grew, an output was written, an axis drew) restarts the still period', () => {
		const lastChange = since + 50;
		const s = { since, lastChange, pending: 0 };
		expect(readyToArrange({ ...s, now: since + STILL_MS })).toBe(false);
		expect(readyToArrange({ ...s, now: lastChange + STILL_MS - 1 })).toBe(false);
		expect(readyToArrange({ ...s, now: lastChange + STILL_MS })).toBe(true);
	});

	it('is not ready while a compute task is in flight, however still the page is', () => {
		expect(readyToArrange({ since, lastChange: 0, pending: 1, now: since + MAX_WAIT_MS - 1 })).toBe(
			false
		);
	});

	it('does not hold a session back for long computes: ready after the bounded wait', () => {
		const now = since + MAX_WAIT_MS;
		expect(readyToArrange({ since, lastChange: now, pending: 12, now })).toBe(true);
	});

	it('the bounded wait is long enough to mean something and short enough not to be a delay', () => {
		expect(MAX_WAIT_MS).toBeGreaterThan(STILL_MS * 4);
		expect(MAX_WAIT_MS).toBeLessThanOrEqual(1500);
		expect(STILL_MS).toBeLessThanOrEqual(150);
	});
});

describe('sizeWatch', () => {
	it('reports when the signature last changed', () => {
		const watch = sizeWatch();
		expect(watch('a', 10)).toBe(10); // the first reading counts as a change
		expect(watch('a', 20)).toBe(10);
		expect(watch('b', 30)).toBe(30);
		expect(watch('b', 45)).toBe(30);
		expect(watch('a', 50)).toBe(50);
	});
});
