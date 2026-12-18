// @ts-nocheck
// Palette search over the REAL palette (every registry entry, as NodePalette lists them), for the
// words a newcomer types (UX review 2026-12-18, U37: "daily rhythm", "time of day", "average
// day", "peak time", "line graph" and "temperature" all found nothing, because the whole query
// was one substring).
import { describe, it, expect, beforeAll } from 'vitest';
import { loadProcesses } from '$test/processRegistry.js';
import { loadPlots } from '$test/plotRegistry.js';
import { loadTableProcesses } from '$test/tableProcessRegistry.js';
import {
	buildPaletteItems,
	filterPaletteItems,
	paletteRank,
	COMMON_NODE_TYPES
} from './paletteSearch.js';

let items = [];
beforeAll(async () => {
	items = buildPaletteItems({
		processMap: await loadProcesses(),
		tableProcessMap: await loadTableProcesses(),
		plotMap: await loadPlots()
	});
});
const found = (query) => filterPaletteItems(items, query).map((i) => i.type);
const top = (query, n) => found(query).slice(0, n);

describe('a newcomer’s words find the node they mean', () => {
	it('"daily rhythm" finds the rhythm nodes', () => {
		const hits = found('daily rhythm');
		for (const t of ['Cosinor', 'RhythmicityAnalysis', 'AverageProfile', 'actogram'])
			expect(hits, t).toContain(t);
	});
	it('"time of day" and "average day" find the average daily profile first', () => {
		expect(found('time of day')).toContain('AverageProfile');
		expect(top('average day', 1)).toEqual(['AverageProfile']);
	});
	it('"peak time" finds Cosinor', () => {
		expect(top('peak time', 3)).toContain('Cosinor');
	});
	it('"line graph" finds the Scatterplot first', () => {
		expect(top('line graph', 1)).toEqual(['scatterplot']);
	});
	it('"temperature" finds a way in: import, plot, and the rhythm nodes', () => {
		const hits = found('temperature');
		for (const t of ['import-file', 'scatterplot', 'Cosinor']) expect(hits, t).toContain(t);
	});
	it('words match in any order and across fields (token AND), not as one phrase', () => {
		expect(found('rhythm daily')).toEqual(found('daily rhythm'));
		expect(found('daily nonsenseword')).toEqual([]);
	});
});

describe('ranking', () => {
	it('every palette entry is found by its own name, ranked first', () => {
		for (const it of items) {
			expect(paletteRank(it, it.displayName), it.type).toBe(0);
			const hits = filterPaletteItems(items, it.displayName);
			expect(paletteRank(hits[0], it.displayName), it.type).toBe(0);
			expect(hits, it.type).toContain(it);
		}
	});
	it('a name match outranks a description or keyword match', () => {
		// "cosinor" is in several descriptions; the Cosinor node is first.
		expect(top('cosinor', 1)).toEqual(['Cosinor']);
		expect(top('scatter', 1)).toEqual(['scatterplot']);
	});
});

describe('the Common group', () => {
	it('names six real palette entries', () => {
		const types = new Set(items.map((i) => i.type));
		expect(COMMON_NODE_TYPES).toHaveLength(6);
		for (const t of COMMON_NODE_TYPES) expect(types.has(t), t).toBe(true);
	});
});
