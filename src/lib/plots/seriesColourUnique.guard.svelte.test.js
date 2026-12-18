// @ts-nocheck
// Two series of ONE column in one plot draw in two colours, for EVERY plot type.
//
// Column identity (appearanceIdentity.js) gives a column one colour across the session, so a
// second series of the same column (or of a column derived from it, through ancestry
// adoption) took the same colour as the first on the same figure. Seen 2026-12-07 on the
// shipped Lomb-Scargle example: "Add a series", pick `activity`, and both series were navy.
// The first series keeps the column's colour; the later one takes the next unused palette
// colour, preferring one no other column has claimed. A pick still wins, and a saved
// session's picks are kept.
import { describe, it, expect, beforeEach } from 'vitest';
import { getPaletteColor } from '$lib/components/inputs/ColourPicker.svelte';
import { STYLE_SLOTS } from './legacyAutoColours.js';
import { pinAppearance, plotAutoColours } from './appearanceIdentity.js';

const { AncirSession, ensureRegistry } = await import('../../../mcp/src/engine/session.js');
const { core, appConsts } = await import('$lib/core/core.svelte.js');
await ensureRegistry();

const PLOTS = [...appConsts.plotMap.keys()].filter((t) => t !== 'tableplot').sort();
const OWN_COLOUR = ['colour', 'fillColour'];
// Plot types the per-type check could not exercise, with why (pinned in the last test).
const SKIPPED = {};

/** Every automatic colour a series draws in: its style slots and its own colour field. */
function drawnColours(s) {
	const out = [];
	for (const slot of STYLE_SLOTS) {
		const style = s[slot];
		if (style && typeof style === 'object' && 'colour' in style) out.push(style.colour);
	}
	for (const field of OWN_COLOUR) if (typeof s[field] === 'string') out.push(s[field]);
	return out;
}

/**
 * A plot whose series are `cols` (column names), via add_plot. Null for a plot type that
 * draws one series only.
 */
function plotOf(type, cols, extra = []) {
	const s = new AncirSession(`unique-${type}-${cols.join('')}`);
	const t = Array.from({ length: 48 }, (_, i) => i);
	s.importColumns([
		{ name: 't', values: t },
		...['a', 'b', ...extra].map((n, k) => ({
			name: n,
			values: t.map((h) => 10 + (k + 1) * Math.cos((2 * Math.PI * h) / 24) + k)
		}))
	]);
	const fields = appConsts.plotMap.get(type).defaultInputs ?? [];
	const inputs =
		fields.length === 1 ? { [fields[0]]: cols } : { [fields[0]]: 't', [fields[1]]: cols };
	try {
		const r = s.addPlot(type, inputs);
		return core.plots.find((p) => p.id === r.plotId);
	} catch (e) {
		if (/draws one series/.test(e.message)) return null;
		throw e;
	}
}

// { shuffle: false }: the last tests read what the per-type tests above recorded, so this
// block must run in file order (it failed under --sequence.shuffle; test review 2026-12-18).
describe('series colours are unique within a plot', { shuffle: false }, () => {
	// Other tests here pin columns' palette slots; each test starts with none pinned.
	beforeEach(() => {
		core.seriesAppearance = {};
	});

	it('covers the plot types', () => expect(PLOTS.length).toBeGreaterThanOrEqual(12));

	for (const type of PLOTS) {
		it(`${type}: a second series of the same column takes the next unused colour`, () => {
			const plot = plotOf(type, ['a', 'a']);
			if (!plot) return void (SKIPPED[type] = 'one series'); // no second series to colour
			const [first, second] = plot.plot.data;
			expect(second, `${type} second series`).toBeTruthy();
			const one = drawnColours(first);
			const two = drawnColours(second);
			// Matrix plots (correlation heatmap, pairs plot) have no per-series colour.
			if (one.length === 0) return void (SKIPPED[type] = 'no series colour');
			// The first keeps the column's colour (slot 0); the second is the next free slot.
			for (const c of one) expect(c, `${type} first series`).toBe(getPaletteColor(0));
			for (const c of two) expect(c, `${type} second series`).toBe(getPaletteColor(1));
		});
	}

	it("skips a slot another column has claimed, so it does not borrow that column's identity", () => {
		const plot = plotOf('scatterplot', ['a', 'a'], ['c']);
		const ids = Object.fromEntries(core.data.map((c) => [c.name, c.id]));
		// `a` owns slot 0, `b` slot 1 (pinned, as a figure elsewhere would), `c` slot 2.
		core.seriesAppearance = {};
		pinAppearance(ids.a, 0);
		pinAppearance(ids.b, 1);
		pinAppearance(ids.c, 2);
		const [first, second] = plot.plot.data;
		expect(first.line.colour).toBe(getPaletteColor(0));
		expect(second.line.colour).toBe(getPaletteColor(3));
		expect(second.points.colour).toBe(getPaletteColor(3));
	});

	it('different columns keep their own identity colours, untouched', () => {
		const plot = plotOf('scatterplot', ['b', 'a']);
		const ids = Object.fromEntries(core.data.map((c) => [c.name, c.id]));
		core.seriesAppearance = {};
		pinAppearance(ids.a, 0);
		pinAppearance(ids.b, 1);
		expect(plot.plot.data.map((d) => d.line.colour)).toEqual([
			getPaletteColor(1),
			getPaletteColor(0)
		]);
		expect(plotAutoColours(plot.plot.data)).toEqual([getPaletteColor(1), getPaletteColor(0)]);
	});

	it('a pick wins and is saved; the automatic colour of the other series is still unique', () => {
		const plot = plotOf('scatterplot', ['a', 'a']);
		core.seriesAppearance = {};
		const [first, second] = plot.plot.data;
		first.line.colour = '#123456';
		expect(first.line.colour).toBe('#123456');
		expect(first.line.toJSON().colour).toBe('#123456');
		expect(second.line.toJSON().colour).toBeNull();
		expect(second.line.colour).toBe(getPaletteColor(1));
	});

	// Last, so it sees every per-type result: only the matrix plots are skipped, so a plot type
	// that stops drawing a series colour (or starts refusing two series) is noticed here.
	it('exercised every plot type that colours its series', () => {
		expect(SKIPPED).toEqual({
			cwt: 'one series',
			correlationheatmap: 'no series colour',
			pairsplot: 'no series colour'
		});
	});
});
