// @ts-nocheck
import { describe, it, expect, vi, afterEach } from 'vitest';

// Fresh module per test, with or without the offline download's file:// address.
async function load({ offline = false } = {}) {
	vi.resetModules();
	vi.doMock('$lib/start/offline.js', () => ({ isOfflineFile: () => offline }));
	return import('./handbookLink.js');
}

describe('handbookAvailable', () => {
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.doUnmock('$lib/start/offline.js');
		vi.restoreAllMocks();
	});

	it('a build that ships the handbook offers it, without asking the server', async () => {
		vi.stubEnv('VITE_HANDBOOK_SHIPPED', 'true');
		const fetchSpy = vi.spyOn(globalThis, 'fetch');
		const { handbookAvailable } = await load();
		expect(handbookAvailable()).toBe(true);
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('a build without the handbook (a dev server, a plain vite build) does not', async () => {
		vi.stubEnv('VITE_HANDBOOK_SHIPPED', '');
		const { handbookAvailable } = await load();
		expect(handbookAvailable()).toBe(false);
	});

	it('the offline download (file://) has none, whatever the build', async () => {
		vi.stubEnv('VITE_HANDBOOK_SHIPPED', 'true');
		const { handbookAvailable } = await load({ offline: true });
		expect(handbookAvailable()).toBe(false);
	});

	it('links the method guide by its handbook section id', async () => {
		const { CHOOSING_METHOD_URL } = await load();
		expect(CHOOSING_METHOD_URL).toBe('/handbook.html#choosing');
	});
});
