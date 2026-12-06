// @ts-nocheck
/* global $state, $derived, $effect */
// A node's stored value, read while its button is gone, never reaches into the destroyed
// panel block (storedValueClaims.js, lastGetter).
//
// REPORTED 2026-12-06: loading the saved sessions of exemplar studies 02 and 70 logged 44
// and 3 Svelte `derived_inert` warnings ("Reading a derived belonging to a now-destroyed
// effect may result in stale values"). Each Cosinor showed its saved results at once, so its
// value buttons claimed their values; its recompute then put a spinner in place of the
// results, which destroyed the block and its buttons, and the values were RETAINED for the
// node with the last button's getter. That getter read `{@const yResult = ...}`, a derived of
// the destroyed block. When the recompute landed, it rewrote the state the derived read, and
// every formula using the value read the destroyed derived: a warning per read, and the old
// number. The same sessions with every output emptied showed no results until the recompute
// was done, so no button mounted early and nothing warned.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import { flushSync } from 'svelte';
import { core, getStoredValue } from '$lib/core/core.svelte.js';
import {
	resetStoredValueClaimsForTest,
	storedValueHolderCount
} from '$lib/core/storedValueClaims.js';
import Panel from './__fixtures__/RecomputingValuePanel.svelte';

const NAME = 'fixture_R';
const KEY = `tp:7|${NAME}`;

let warns;
let spy;
beforeEach(() => {
	resetStoredValueClaimsForTest();
	for (const k of Object.keys(core.storedValues)) delete core.storedValues[k];
	core.tableProcesses.length = 0;
	core.tableProcesses.push({ id: 7, name: 'Cosinor', args: {} });
	warns = [];
	spy = vi.spyOn(console, 'warn').mockImplementation((...a) => warns.push(a.map(String).join(' ')));
});
afterEach(() => {
	spy.mockRestore();
	cleanup();
	core.tableProcesses.length = 0;
	for (const k of Object.keys(core.storedValues)) delete core.storedValues[k];
	resetStoredValueClaimsForTest();
});

const inert = () => warns.filter((w) => w.includes('derived_inert'));

describe('a node value while its panel recomputes', () => {
	it('reads the last number shown, without reading the destroyed block', () => {
		// A formula using the value, reading it reactively as Formula Column does.
		let seen = [];
		const stopFormula = $effect.root(() => {
			const v = $derived(getStoredValue(NAME));
			$effect(() => {
				seen.push(v);
			});
		});
		const { component } = render(Panel, { props: { p: { id: 7 } } });
		flushSync();
		expect(storedValueHolderCount(KEY)).toBe(1);
		expect(getStoredValue(NAME)).toBe(0.5);

		component.startCompute();
		flushSync();
		// The button is gone; the node keeps the value.
		expect(storedValueHolderCount(KEY)).toBe(0);
		expect(Object.keys(core.storedValues)).toEqual([NAME]);

		component.land(0.9);
		flushSync();
		// Read while the spinner is still up: the number the panel last showed.
		expect(getStoredValue(NAME)).toBe(0.5);
		expect(core.storedValues[NAME].staticValue).toBe(0.5);
		expect(inert()).toEqual([]);

		component.finish();
		flushSync();
		// The results show again: their button claims the value back, live.
		expect(storedValueHolderCount(KEY)).toBe(1);
		expect(getStoredValue(NAME)).toBe(0.9);
		expect(seen.at(-1)).toBe(0.9);
		stopFormula();
		expect(inert()).toEqual([]);
	});

	it("a plot's retained value stays live (its getter reads the plot model)", async () => {
		const { claimStoredValue, releaseStoredValue } = await import('$lib/core/storedValueClaims.js');
		core.plots.push({ id: 5 });
		const model = $state({ peak: 24.1 });
		const token = {};
		claimStoredValue({ key: 'plot:5|peak', base: 'peak', getter: () => model.peak, token });
		releaseStoredValue('plot:5|peak', token);
		model.peak = 23.6;
		expect(getStoredValue('peak')).toBe(23.6);
		core.plots.length = 0;
	});
});
