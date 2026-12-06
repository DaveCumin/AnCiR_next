/* global $derived, $effect */
// @ts-nocheck
// Column display names must cost O(columns) for a whole session, not O(columns^2), and the
// shared live namer must stay reactive.
//
// 2026-12-04: 18 of 65 exemplar sessions did not finish loading in 300 s (01 with 1252
// columns, 39 with 2340, 56 with 7632). Every label looked its column up with a linear
// `data.find`, and a per-input label ("Residuals: A1") re-resolved EVERY other input of its node
// to keep repeated names apart; every column picker, node row and port built its own namer and
// labelled every column. Work is COUNTED here, not timed (timing tests flake).
import { describe, it, expect, beforeEach } from 'vitest';
import { flushSync } from 'svelte';
import { createColumnNamer } from './outputLabels.js';
import { core, pushObj } from '$lib/core/core.svelte.js';
import { Column, getColumnById } from '$lib/core/Column.svelte';
import { columnNamer, columnDisplayName } from './columnLabels.js';

/**
 * A plain session: k inputs, a Cosinor over all of them (one fit and one residual per input)
 * and a Smoothing over all the residuals (one smoothed and one residual per residual), so
 * labels nest two deep. Every read of a column off `data` and of a column's `name` is counted.
 */
function bigSession(k) {
	const work = { reads: 0, names: 0 };
	const col = (id, name) => {
		const c = { id, type: 'number' };
		Object.defineProperty(c, 'name', {
			get() {
				work.names++;
				return name;
			}
		});
		return c;
	};
	const data = [];
	const inputs = [];
	for (let i = 0; i < k; i++) {
		// Every input has the same name, so each label needs the whole list made distinct.
		data.push(col(i, 'activity'));
		inputs.push(i);
	}
	const cosOut = {};
	const resid = [];
	let next = k;
	for (const y of inputs) {
		cosOut[`cosinory_${y}`] = next;
		data.push(col(next++, `cosinory_${y}_1`));
		cosOut[`resid_${y}`] = next;
		resid.push(next);
		data.push(col(next++, `resid_${y}_1`));
	}
	const smOut = {};
	for (const r of resid) {
		smOut[`smoothedy_${r}`] = next;
		data.push(col(next++, `smoothedy_${r}_2`));
	}
	const counted = new Proxy(data, {
		get(arr, i) {
			if (typeof i === 'string' && /^\d+$/.test(i)) work.reads++;
			return Reflect.get(arr, i);
		}
	});
	const state = {
		data: counted,
		tableProcesses: [
			{ id: 1, name: 'Cosinor', args: { yIN: inputs, out: cosOut } },
			{ id: 2, name: 'SmoothedData', args: { yIN: resid, out: smOut } }
		],
		plots: []
	};
	return { state, data, work };
}

describe('createColumnNamer: labelling a whole session is linear in its columns', () => {
	it('labels stay right (repeated input names are told apart, nested labels resolve)', () => {
		const { state, data } = bigSession(3);
		const namer = createColumnNamer(state);
		const shown = data.map((c) => namer(c));
		expect(shown.slice(3, 9)).toEqual([
			'Cosinor fit: activity',
			'Residuals: activity',
			'Cosinor fit: activity (2)',
			'Residuals: activity (2)',
			'Cosinor fit: activity (3)',
			'Residuals: activity (3)'
		]);
		expect(shown[9]).toBe('Smoothed: Residuals: activity');
		expect(shown[10]).toBe('Smoothed: Residuals: activity (2)');
	});

	for (const k of [40, 80]) {
		it(`${k} inputs (${6 * k} columns): reads and name lookups are O(columns)`, () => {
			const { state, data, work } = bigSession(k);
			const namer = createColumnNamer(state);
			for (const c of data) namer(c);
			// One pass over `data` to index it; a linear find per label read O(n^2).
			expect(work.reads).toBeLessThanOrEqual(data.length);
			// Each column's name is read a bounded number of times (once per name depth at most);
			// re-resolving every input of a node per label read k^2 names.
			expect(work.names).toBeLessThanOrEqual(6 * data.length);
		});
	}
});

describe('the shared live namer', () => {
	const make = (name) => {
		const c = new Column({ type: 'number' });
		c.name = name;
		return c;
	};

	beforeEach(() => {
		core.data = [];
		core.tableProcesses = [];
		core.plots = [];
	});

	/** Two inputs named alike, a Cosinor with a fit per input. */
	function liveSession() {
		const a = make('activity');
		const b = make('activity');
		pushObj(a);
		pushObj(b);
		const fa = make(`cosinory_${a.id}_9`);
		const fb = make(`cosinory_${b.id}_9`);
		pushObj(fa);
		pushObj(fb);
		core.tableProcesses = [
			{
				id: 9,
				name: 'Cosinor',
				args: {
					yIN: [a.id, b.id],
					out: { [`cosinory_${a.id}`]: fa.id, [`cosinory_${b.id}`]: fb.id }
				}
			}
		];
		return { a, b, fa, fb };
	}

	it('is one namer until something changes, so taking it per label is O(1)', () => {
		const { fa, fb } = liveSession();
		const n1 = columnNamer();
		expect(columnNamer()).toBe(n1);
		expect(columnDisplayName(fa)).toBe('Cosinor fit: activity');
		expect(columnDisplayName(fb)).toBe('Cosinor fit: activity (2)');
		expect(columnNamer()).toBe(n1);
		getColumnById(fa.id).name = 'My fit';
		expect(columnNamer()).not.toBe(n1);
		expect(columnDisplayName(fa)).toBe('My fit');
	});

	it('every reader follows a rename of an input, including readers that share answers', () => {
		const { a, b, fa, fb } = liveSession();
		let seenA, seenB;
		const stop = $effect.root(() => {
			// Two readers whose labels both depend on BOTH inputs (the names are made distinct
			// across the list), as two rows of one node.
			const labelA = $derived(columnNamer()(fa));
			const labelB = $derived(columnNamer()(fb));
			$effect(() => {
				seenA = labelA;
			});
			$effect(() => {
				seenB = labelB;
			});
		});
		flushSync();
		expect([seenA, seenB]).toEqual(['Cosinor fit: activity', 'Cosinor fit: activity (2)']);
		b.name = 'temperature';
		flushSync();
		expect([seenA, seenB]).toEqual(['Cosinor fit: activity', 'Cosinor fit: temperature']);
		a.name = 'temperature';
		flushSync();
		expect([seenA, seenB]).toEqual(['Cosinor fit: temperature', 'Cosinor fit: temperature (2)']);
		stop();
	});

	it('a reader follows a column that appears after the namer was built', () => {
		const { a } = liveSession();
		let seen;
		const late = make(`resid_${a.id}_9`);
		const stop = $effect.root(() => {
			const label = $derived(columnNamer().byId(late.id));
			$effect(() => {
				seen = label;
			});
		});
		flushSync();
		expect(seen).toBe('');
		core.tableProcesses[0].args.out[`resid_${a.id}`] = late.id;
		pushObj(late);
		flushSync();
		expect(seen).toBe('Residuals: activity');
		stop();
	});
});
