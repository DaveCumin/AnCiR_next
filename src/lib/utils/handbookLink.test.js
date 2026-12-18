// @ts-nocheck
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Fresh module per test: the answer is cached for the session.
async function load({ offline = false } = {}) {
	vi.resetModules();
	vi.doMock('$lib/start/offline.js', () => ({ isOfflineFile: () => offline }));
	return import('./handbookLink.js');
}

describe('handbookReachable', () => {
	let fetchSpy;
	beforeEach(() => {
		fetchSpy = vi.spyOn(globalThis, 'fetch');
	});
	afterEach(() => {
		fetchSpy.mockRestore();
		vi.doUnmock('$lib/start/offline.js');
	});

	it('asks once per session with a HEAD request', async () => {
		fetchSpy.mockResolvedValue(new Response(null, { status: 200 }));
		const { handbookReachable, HANDBOOK_URL } = await load();
		expect(await handbookReachable()).toBe(true);
		expect(await handbookReachable()).toBe(true);
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		expect(fetchSpy).toHaveBeenCalledWith(HANDBOOK_URL, { method: 'HEAD' });
	});

	it('a missing handbook is false', async () => {
		fetchSpy.mockResolvedValue(new Response(null, { status: 404 }));
		const { handbookReachable } = await load();
		expect(await handbookReachable()).toBe(false);
	});

	it('a failed request is not remembered: the next call asks again', async () => {
		fetchSpy.mockRejectedValueOnce(new TypeError('offline'));
		fetchSpy.mockResolvedValueOnce(new Response(null, { status: 200 }));
		const { handbookReachable } = await load();
		expect(await handbookReachable()).toBe(false);
		expect(await handbookReachable()).toBe(true);
		expect(fetchSpy).toHaveBeenCalledTimes(2);
	});

	it('the offline download (file://) never asks', async () => {
		const { handbookReachable } = await load({ offline: true });
		expect(await handbookReachable()).toBe(false);
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('links the method guide by its handbook section id', async () => {
		const { CHOOSING_METHOD_URL } = await load();
		expect(CHOOSING_METHOD_URL).toBe('/handbook.html#choosing');
	});
});
