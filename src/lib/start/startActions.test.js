import { describe, it, expect, beforeEach, vi } from 'vitest';

// importJson touches the whole session machinery; the unit under test is the *chokepoint*
// (parse → load → record), so the load itself is stubbed and asserted on by call.
const importJson = vi.fn(async () => {});
vi.mock('$lib/components/iconActions/Setting.svelte', () => ({ importJson }));
vi.mock('$app/paths', () => ({ base: '' }));

const {
	openSessionFile,
	openExample,
	pickSessionFile,
	displayName,
	resolveExampleUrl,
	sessionMeta,
	loadExampleManifest
} = await import('./startActions.js');
const { loadRecents } = await import('./recentSessions.svelte.js');
const { fakeIndexedDB, fileHandle } = await import('./__fixtures__/fakeHandles.js');

const fileOf = (name, json) => ({ name, text: async () => JSON.stringify(json) });
/** A file as the picker hands it over: the File and its handle. */
const picked = (name, json) => {
	const file = fileOf(name, json);
	return { file, handle: fileHandle(name, { getFile: async () => file }) };
};

beforeEach(() => {
	window.indexedDB = fakeIndexedDB();
	window.localStorage.clear();
	loadRecents();
	importJson.mockClear();
	delete window.showOpenFilePicker;
});

describe('displayName', () => {
	it('strips the "Workflow: " prefix and capitalises', () => {
		expect(displayName('Workflow: compare two groups')).toBe('Compare two groups');
	});

	it('still strips the older em-dash prefix (a manifest cached before the rename)', () => {
		expect(displayName('Workflow — compare two groups')).toBe('Compare two groups');
	});

	it('leaves a non-workflow name alone apart from capitalising', () => {
		expect(displayName('Scatter: activity vs hour')).toBe('Scatter: activity vs hour');
	});
});

describe('openSessionFile', () => {
	it('parses, loads, and records a file opened through a handle as a recent file', async () => {
		const { file, handle } = picked('Cohort A.json', { data: [] });
		await openSessionFile(file, handle);
		expect(importJson).toHaveBeenCalledOnce();
		const [entry] = loadRecents();
		expect(entry.name).toBe('Cohort A'); // .json stripped for display
		expect(entry.id).toBe('file::Cohort A.json');
		expect(entry.action).toBe('opened');
		expect(entry.thumb).toContain('<svg'); // procedural fallback for an unknown id
	});

	it('does not list a file opened without a handle: nothing could reopen it', async () => {
		await openSessionFile(fileOf('Cohort A.json', { data: [] }));
		expect(importJson).toHaveBeenCalledOnce();
		expect(loadRecents()).toEqual([]);
	});

	it('reopening the same file refreshes the row instead of duplicating it', async () => {
		const a = picked('Cohort A.json', { data: [] });
		await openSessionFile(a.file, a.handle);
		const o = picked('other.json', { data: [] });
		await openSessionFile(o.file, o.handle);
		await openSessionFile(a.file, a.handle);
		const items = loadRecents();
		expect(items.filter((e) => e.id === 'file::Cohort A.json')).toHaveLength(1);
		expect(items[0].name).toBe('Cohort A');
	});

	it('does not record anything when the file is not valid JSON', async () => {
		const bad = { name: 'broken.json', text: async () => '{not json' };
		await expect(openSessionFile(bad)).rejects.toThrow();
		expect(importJson).not.toHaveBeenCalled();
		expect(loadRecents()).toEqual([]);
	});
});

describe('openSessionFile with a .ancir file', () => {
	it('opens a .ancir session exactly like a .json one, and records it without the extension', async () => {
		const { file, handle } = picked('Cohort B.ancir', { data: [] });
		await openSessionFile(file, handle);
		expect(importJson).toHaveBeenCalledOnce();
		expect(importJson.mock.calls[0][0]).toEqual({ data: [] });
		const [entry] = loadRecents();
		expect(entry.name).toBe('Cohort B'); // .ancir stripped for display
		expect(entry.id).toBe('file::Cohort B.ancir');
	});

	it('refuses a .ancir that is not JSON as "not an AnCiR session", loading and recording nothing', async () => {
		const bad = { name: 'notes.ancir', text: async () => 'just some text' };
		await expect(openSessionFile(bad)).rejects.toThrow('not an AnCiR session (it is not JSON)');
		expect(importJson).not.toHaveBeenCalled();
		expect(loadRecents()).toEqual([]);
	});
});

describe('openExample', () => {
	it('loads an example without adding it to the recent files (it is on the start screen already)', async () => {
		global.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ data: [] }) }));
		await openExample({ id: 'stats-anova', name: 'One-way ANOVA', url: 'sessions/demos/a.json' });
		expect(importJson).toHaveBeenCalledOnce();
		expect(loadRecents()).toEqual([]);
	});

	it('propagates a failed fetch rather than recording a session that never loaded', async () => {
		global.fetch = vi.fn(async () => ({ ok: false, status: 404 }));
		await expect(openExample({ id: 'x', name: 'x', url: 'nope.json' })).rejects.toThrow('404');
		expect(loadRecents()).toEqual([]);
	});
});

describe('pickSessionFile', () => {
	it('reports unsupported when the browser has no file picker, so callers can fall back', async () => {
		expect(await pickSessionFile()).toEqual({ status: 'unsupported' });
	});

	it('returns the file and its handle when the picker is available', async () => {
		const handle = { getFile: async () => fileOf('s.json', {}) };
		window.showOpenFilePicker = vi.fn(async () => [handle]);
		const res = await pickSessionFile();
		expect(res.status).toBe('ok');
		expect(res.handle).toBe(handle); // the handle is what makes one-click reopen possible
	});

	it('offers .ancir as well as .json in the OS picker', async () => {
		const handle = { getFile: async () => fileOf('s.ancir', {}) };
		window.showOpenFilePicker = vi.fn(async () => [handle]);
		const res = await pickSessionFile();
		expect(res.status).toBe('ok');
		const [{ types }] = window.showOpenFilePicker.mock.calls[0];
		const exts = types.flatMap((t) => Object.values(t.accept).flat());
		expect(exts).toEqual(expect.arrayContaining(['.json', '.ancir']));
	});

	it('treats a dismissed picker as a cancel, not a failure', async () => {
		window.showOpenFilePicker = vi.fn(async () => {
			throw Object.assign(new Error('abort'), { name: 'AbortError' });
		});
		expect(await pickSessionFile()).toEqual({ status: 'cancelled' });
	});
});

describe('loadExampleManifest', () => {
	const serve = (sessions) => {
		global.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ sessions }) }));
	};
	const ids = (groups) => groups.flatMap(([, sessions]) => sessions.map((s) => s.id));

	it('keeps workflows, plus node demos the manifest marks for the start screen, and nothing else', async () => {
		serve([
			{ id: 'workflow-a', kind: 'workflow', group: 'General statistics' },
			{ id: 'tp-crossing', kind: 'tableProcess', group: 'General statistics', startScreen: true },
			{ id: 'tp-cosinor', kind: 'tableProcess' },
			// A dataset carries a group too, so the group alone must not be what admits an entry.
			{ id: 'dataset-workflow-a', kind: 'dataset', group: 'General statistics' }
		]);
		const groups = await loadExampleManifest();
		expect(ids(groups)).toEqual(['workflow-a', 'tp-crossing']);
		expect(groups.map(([g]) => g)).toEqual(['General statistics']);
	});

	it('lists a featured example first in its group, and leaves the rest in manifest order', async () => {
		serve([
			{ id: 'workflow-a', kind: 'workflow', group: 'Rhythm & circadian' },
			{ id: 'workflow-b', kind: 'workflow', group: 'Rhythm & circadian' },
			{ id: 'workflow-s', kind: 'workflow', group: 'General statistics' },
			{ id: 'workflow-new', kind: 'workflow', group: 'Rhythm & circadian', featured: true }
		]);
		const groups = await loadExampleManifest();
		expect(ids(groups)).toEqual(['workflow-new', 'workflow-a', 'workflow-b', 'workflow-s']);
	});

	it('reaches the Crossing demo from the shipped manifest', async () => {
		const { readFileSync } = await import('node:fs');
		const idx = JSON.parse(readFileSync('static/sessions/demos/index.json', 'utf8'));
		serve(idx.sessions);
		const groups = await loadExampleManifest();
		const hit = groups.flatMap(([, sessions]) => sessions).find((s) => s.id === 'tp-crossing');
		expect(hit?.url).toBe('sessions/demos/demo-tp-crossing.json');
		// A card summary, not the gallery's run-on first clause.
		expect(hit.summary).toMatch(/\.$/);
	});
});

describe('helpers', () => {
	it('leaves absolute urls alone and roots relative ones at the base path', () => {
		expect(resolveExampleUrl('https://x.test/a.json')).toBe('https://x.test/a.json');
		expect(resolveExampleUrl('sessions/demos/a.json')).toBe('/sessions/demos/a.json');
	});

	it('singularises the session summary', () => {
		expect(sessionMeta()).toBe('0 columns · 0 plots');
	});
});

// The start screen can be summoned over open work (Help → Welcome screen), so opening from it
// must ask before replacing that work (review ROB-1), and a "no" must change nothing at all.
const { core, appState } = await import('$lib/core/core.svelte.js');
describe('confirm before replacing open work', () => {
	function withOpenWork() {
		core.notes = [{ id: 'note_1', text: 'unsaved' }];
	}
	function answer(choice) {
		appState.AYScallback(choice);
		appState.showAYSModal = false;
	}

	it('an example the user declines is neither fetched, loaded nor recorded', async () => {
		withOpenWork();
		global.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ data: [] }) }));
		const pending = openExample({ id: 'x', name: 'Workflow: demo', url: 'sessions/demos/a.json' });
		expect(appState.showAYSModal).toBe(true);
		expect(appState.AYStext).toContain('"Demo"');
		answer('Cancel');
		expect(await pending).toBe(false);
		expect(global.fetch).not.toHaveBeenCalled();
		expect(importJson).not.toHaveBeenCalled();
		expect(loadRecents()).toEqual([]);
		core.notes = [];
	});

	it('a session file the user confirms loads and is recorded', async () => {
		withOpenWork();
		const { file, handle } = picked('mine.json', { data: [] });
		const pending = openSessionFile(file, handle);
		await vi.waitFor(() => expect(appState.showAYSModal).toBe(true));
		answer('Replace session');
		expect(await pending).toBe(true);
		expect(importJson).toHaveBeenCalledOnce();
		expect(loadRecents()[0].id).toBe('file::mine.json');
		core.notes = [];
	});

	it('a .ancir that is not a session is refused WITHOUT asking to replace the open work', async () => {
		withOpenWork();
		appState.showAYSModal = false;
		await expect(openSessionFile(fileOf('data.ancir', [1, 2, 3]))).rejects.toThrow(
			'not an AnCiR session (it is a JSON array, not a session object)'
		);
		expect(appState.showAYSModal).toBe(false);
		expect(importJson).not.toHaveBeenCalled();
		expect(core.notes).toEqual([{ id: 'note_1', text: 'unsaved' }]); // open work untouched
		core.notes = [];
	});

	it('a session file the user declines is not loaded', async () => {
		withOpenWork();
		const pending = openSessionFile(fileOf('mine.json', { data: [] }));
		await vi.waitFor(() => expect(appState.showAYSModal).toBe(true));
		answer('Cancel');
		expect(await pending).toBe(false);
		expect(importJson).not.toHaveBeenCalled();
		core.notes = [];
	});
});
