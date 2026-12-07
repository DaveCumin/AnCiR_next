import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
	registerDataSourceActions,
	handleCanvasFileDrop,
	planFileDrop
} from './dataSourceActions.js';

// Canvas drop routing: a session file goes to the session loader (which checks the CONTENT and
// re-routes anything that is not a session to the Import modal); data files go to the Import modal.
const loadSessionFile = vi.fn();
const openImportFiles = vi.fn();
const notify = vi.fn();

beforeEach(() => {
	loadSessionFile.mockClear();
	openImportFiles.mockClear();
	notify.mockClear();
	registerDataSourceActions({ loadSessionFile, openImportFiles });
});

const file = (name) => ({ name });

describe('handleCanvasFileDrop', () => {
	it('a dropped .ancir goes to the session loader', () => {
		const f = file('Cohort A.ancir');
		expect(handleCanvasFileDrop([f])).toBe(true);
		expect(loadSessionFile).toHaveBeenCalledWith(f);
		expect(openImportFiles).not.toHaveBeenCalled();
	});

	it('a dropped .json still goes to the session loader', () => {
		const f = file('Cohort A.json');
		handleCanvasFileDrop([f]);
		expect(loadSessionFile).toHaveBeenCalledWith(f);
	});

	it('the extension match is case-insensitive', () => {
		const f = file('COHORT.ANCIR');
		handleCanvasFileDrop([f]);
		expect(loadSessionFile).toHaveBeenCalledWith(f);
	});

	it('data files win over a session file in the same drop, and the skipped session is named', () => {
		const csv = file('a.csv');
		handleCanvasFileDrop([file('s.ancir'), csv], { notify });
		expect(openImportFiles).toHaveBeenCalledWith([csv]);
		expect(loadSessionFile).not.toHaveBeenCalled();
		expect(notify).toHaveBeenCalledTimes(1);
		expect(notify.mock.calls[0][0]).toMatch(/can't be opened in one drop/);
		expect(notify.mock.calls[0][0]).toMatch(/"s\.ancir" was not opened/);
	});

	it('a lone data file or a lone session needs no notice', () => {
		handleCanvasFileDrop([file('a.csv')], { notify });
		handleCanvasFileDrop([file('s.json')], { notify });
		expect(notify).not.toHaveBeenCalled();
	});

	it('several sessions: the first is loaded and the rest are named', () => {
		const a = file('a.ancir');
		handleCanvasFileDrop([a, file('b.json'), file('c.ancir')], { notify });
		expect(loadSessionFile).toHaveBeenCalledTimes(1);
		expect(loadSessionFile).toHaveBeenCalledWith(a);
		expect(openImportFiles).not.toHaveBeenCalled();
		expect(notify.mock.calls[0][0]).toBe(
			'Only one session can be open at a time, so only "a.ancir" is being loaded. ' +
				'"b.json" and "c.ancir" were not opened.'
		);
	});

	it('a session with an unknown-extension file: the unknown file goes to Import to be sniffed', () => {
		const dat = file('mystery.dat');
		handleCanvasFileDrop([file('s.json'), dat], { notify });
		expect(openImportFiles).toHaveBeenCalledWith([dat]);
		expect(loadSessionFile).not.toHaveBeenCalled();
		expect(notify).toHaveBeenCalledTimes(1);
	});

	it('an empty drop does nothing', () => {
		expect(handleCanvasFileDrop([], { notify })).toBe(false);
		expect(handleCanvasFileDrop(null, { notify })).toBe(false);
		expect(openImportFiles).not.toHaveBeenCalled();
		expect(loadSessionFile).not.toHaveBeenCalled();
	});

	it('an unknown extension goes to the Import modal to be sniffed', () => {
		const f = file('mystery.dat');
		handleCanvasFileDrop([f]);
		expect(openImportFiles).toHaveBeenCalledWith([f]);
		expect(loadSessionFile).not.toHaveBeenCalled();
	});
});

describe('planFileDrop', () => {
	it('data only: import it all', () => {
		const d = [file('a.csv'), file('b.awd')];
		expect(planFileDrop({ sessions: [], data: d })).toEqual({
			importFiles: d,
			session: null,
			notice: null
		});
	});

	it('mixed: import the data, name every session left out (plural wording)', () => {
		const d = [file('a.csv'), file('b.csv')];
		const plan = planFileDrop({ sessions: [file('x.json'), file('y.ancir')], data: d });
		expect(plan.importFiles).toBe(d);
		expect(plan.session).toBeNull();
		expect(plan.notice).toBe(
			"A session and data files can't be opened in one drop, so only the data files were " +
				'opened for import. "x.json" and "y.ancir" were not opened; drop a session on its own to load it.'
		);
	});

	it('mixed, one of each: singular wording', () => {
		const plan = planFileDrop({ sessions: [file('x.json')], data: [file('a.csv')] });
		expect(plan.notice).toBe(
			"A session and data files can't be opened in one drop, so only the data file was " +
				'opened for import. "x.json" was not opened; drop it on its own to load it.'
		);
	});

	it('one session: load it quietly', () => {
		const s = file('x.ancir');
		expect(planFileDrop({ sessions: [s], data: [] })).toEqual({
			importFiles: [],
			session: s,
			notice: null
		});
	});

	it('nothing: nothing to do', () => {
		expect(planFileDrop({ sessions: [], data: [] })).toEqual({
			importFiles: [],
			session: null,
			notice: null
		});
	});

	it('no notice uses an em-dash', () => {
		const texts = [
			planFileDrop({ sessions: [file('x.json')], data: [file('a.csv')] }).notice,
			planFileDrop({ sessions: [file('x.json'), file('y.json')], data: [] }).notice
		];
		for (const t of texts) expect(t).not.toMatch(/\u2014/);
	});
});
