// A plot spawned by the Quick-Plot button is created via mutationService.addPlot
// with a PARTIAL inner (just `{ data: [...] }`) — no padding/axis fields. Each
// plot class's fromJSON must keep its default padding rather than clobber it with
// `undefined`, or the plotheight derived throws
// "Cannot read properties of undefined (reading 'top')" at render.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { Scatterplotclass } from './Scatterplot/Scatterplot.svelte';
import { Boxplotclass } from './Boxplot/Boxplot.svelte';
import { loadPlots } from '$test/plotRegistry.js';
import { core, appConsts } from '$lib/core/core.svelte.js';
import { Plot } from '$lib/core/Plot.svelte';
import { notifications } from '$lib/core/notifications.svelte.js';

describe('plot fromJSON is robust to a partial (quick-plot) inner', () => {
	it('Scatterplot.fromJSON({data:[]}) keeps a valid padding + computable plotheight', () => {
		const s = Scatterplotclass.fromJSON(null, { data: [] });
		expect(s.padding).toMatchObject({
			top: expect.any(Number),
			bottom: expect.any(Number)
		});
		s.parentBox = { width: 400, height: 300 };
		expect(s.plotheight).toBe(300 - s.padding.top - s.padding.bottom);
	});

	it('Boxplot.fromJSON({data:[]}) keeps a valid padding + computable plotheight', () => {
		const b = Boxplotclass.fromJSON(null, { data: [] });
		expect(b.padding).toMatchObject({
			top: expect.any(Number),
			bottom: expect.any(Number)
		});
		b.parentBox = { width: 400, height: 300 };
		expect(b.plotheight).toBe(300 - b.padding.top - b.padding.bottom);
	});
});

// The case above only covers an EMPTY data array, so it never exercised a series that omits
// its style. A partial SERIES is just as real: Quick-Plot builds `{x:{refId},y:{refId},...}`
// and a session written by a tool may carry no `line`/`points` at all. Those slots are
// deserialised with an unguarded `LineClass.fromJSON(json.line)`, so a missing slot threw
// `undefined (reading 'colour')` — and because importJson wraps each plot in a try/catch and
// only console.errors, the entire plot vanished with no visible error.
describe('plot fromJSON is robust to a series with no style slots', () => {
	const series = { x: { refId: 1 }, y: { refId: 2 } }; // no line, no points

	it('Scatterplot.fromJSON survives a series with no line/points and defaults them', () => {
		const s = Scatterplotclass.fromJSON(null, { data: [series] });
		expect(s.data).toHaveLength(1);
		// defaulted, not undefined — a colour must come from the palette
		expect(s.data[0].line.colour).toEqual(expect.any(String));
		expect(s.data[0].points.colour).toEqual(expect.any(String));
		expect(s.data[0].line.strokeWidth).toEqual(expect.any(Number));
		expect(s.data[0].points.radius).toEqual(expect.any(Number));
	});

	it('an explicitly undefined colour also defaults (the palette fallback needs no parent)', () => {
		const s = Scatterplotclass.fromJSON(null, {
			data: [{ ...series, line: { colour: undefined }, points: { colour: undefined } }]
		});
		expect(s.data[0].line.colour).toEqual(expect.any(String));
		expect(s.data[0].points.colour).toEqual(expect.any(String));
	});

	it('an explicit colour is still honoured', () => {
		const s = Scatterplotclass.fromJSON(null, {
			data: [{ ...series, line: { colour: '#234154' }, points: { colour: '#BE796B' } }]
		});
		expect(s.data[0].line.colour).toBe('#234154');
		expect(s.data[0].points.colour).toBe('#BE796B');
	});
});

// The two suites above hand-pick Scatterplot and Boxplot — the only plots Quick-Plot could
// spawn when they were written. That left the other nine untested, and three of them
// (Actogram, Histogram, MeanSEM) assigned `json.padding` straight over their default. A
// session written by a tool omits padding, so the default became `undefined` and rendering
// threw "Cannot read properties of undefined (reading 'left')" out of the actogram's
// LightBand. Drive every plot in the registry instead of a hand-kept list, so a new plot
// class is covered the day it is added.
describe('EVERY registered plot survives a partial inner', () => {
	let plotMap;
	beforeAll(async () => {
		plotMap = await loadPlots();
	});

	it('covers the whole registry (guards against the list silently shrinking)', () => {
		expect(plotMap.size).toBeGreaterThanOrEqual(10);
	});

	it('keeps a usable padding for a minimal `{data:[]}` inner', async () => {
		for (const [key, entry] of await loadPlots()) {
			const cls = entry.data;
			// Compare against the class's OWN defaults rather than a hardcoded expectation: plots
			// name the box `padding` or `paddingIN`, and the Table (tableplot) has no padding at
			// all. Deriving the field from a fresh instance keeps
			// this honest — it asserts only where a default actually exists, and adapts to a new
			// plot without anyone remembering to update a list.
			const fresh = cls.fromJSON(null, null);
			const field =
				fresh?.paddingIN !== undefined
					? 'paddingIN'
					: fresh?.padding !== undefined
						? 'padding'
						: null;
			if (!field) continue; // no padding concept (tableplot)

			const partial = cls.fromJSON(null, { data: [] });
			const box = partial[field];
			expect(
				box,
				`${key}: ${field} is undefined — fromJSON clobbered the class default`
			).toBeDefined();
			for (const side of ['top', 'right', 'bottom', 'left']) {
				expect(box?.[side], `${key}.${field}.${side}`).toEqual(expect.any(Number));
			}
		}
	});

	it('survives a completely empty inner `{}` and a null inner', async () => {
		for (const [key, entry] of await loadPlots()) {
			expect(() => entry.data.fromJSON(null, {}), `${key} with {}`).not.toThrow();
			expect(() => entry.data.fromJSON(null, null), `${key} with null`).not.toThrow();
		}
	});

	// `padding` was only the first field to be clobbered this way, and fixing it one field at a
	// time is how Periodogram kept `periodlimsIN = json.periodlimsIN` three lines below the
	// comment explaining the bug. That undefined reached the renderer as
	// `theData.plot.periodlimsIN[0]` → "Cannot read properties of undefined (reading '0')", and
	// took the whole plot node down with it.
	//
	// So assert the general rule instead of a list: a class's own toJSON says what it considers
	// state; anything it can WRITE it must be able to READ BACK from an inner that omits it.
	// Derived from each class at runtime, so a new plot (or a new field) is covered without
	// anyone remembering this file exists.
	it('never clobbers a serialisable default with undefined', async () => {
		for (const [key, entry] of await loadPlots()) {
			const cls = entry.data;
			const fresh = cls.fromJSON(null, null);
			if (typeof fresh?.toJSON !== 'function') continue;

			let defaults;
			try {
				defaults = fresh.toJSON();
			} catch {
				continue; // toJSON needs a live parent/box — not this test's business
			}

			const partial = cls.fromJSON(null, { data: [] });
			let got;
			try {
				got = partial.toJSON();
			} catch (e) {
				throw new Error(`${key}: toJSON threw after a partial inner — ${e.message}`);
			}

			for (const [field, value] of Object.entries(defaults)) {
				if (value === undefined) continue; // never had a default to lose
				expect(
					got[field],
					`${key}.${field}: the class defaults it, but fromJSON({data:[]}) left it undefined`
				).toBeDefined();
			}
		}
	});
});

// Every plot keeps a series colour in a DIFFERENT place: line/points plots in their `line`/
// `points` slots, the actogram in a top-level `colour`, the boxplot in its own `boxPlot` slot.
// So the normalizer emits all of them (the union) and each type reads the one it knows. These
// pin that contract from the plot side: the colour must reach the plots that read it, and must
// not disturb the plots that don't.
describe('a normalizer-emitted series colour reaches the plots that read it', () => {
	// Exactly the shape the normalizer's seriesStyle() produces for `colour: 'pink'`.
	const emitted = (colour) => ({
		x: { refId: 1 },
		y: { refId: 2 },
		colour,
		line: { colour, draw: false, strokeWidth: 2, stroke: 'solid' },
		points: { colour, draw: true, radius: 3, shape: 'circle' },
		boxPlot: { colour, fillColour: colour }
	});

	it('the actogram honours the top-level colour (its reported bug)', async () => {
		const acto = (await loadPlots())
			.get('actogram')
			.data.fromJSON(null, { data: [emitted('pink')] });
		expect(acto.data[0].colour).toBe('pink');
	});

	it('the boxplot honours the boxPlot-slot colour', async () => {
		const box = (await loadPlots()).get('boxplot').data.fromJSON(null, { data: [emitted('pink')] });
		expect(box.data[0].boxPlot.colour).toBe('pink');
		expect(box.data[0].boxPlot.fillColour).toBe('pink');
	});

	it('a boxplot series with NO boxPlot slot survives instead of dropping the whole plot', async () => {
		// The original bug: BoxPlotDataClass.fromJSON eagerly called BoxClass.fromJSON(undefined),
		// which read `undefined.colour` and threw, so importJson dropped the plot silently. Now the
		// raw slot goes through the constructor, which defaults it.
		const boxCls = (await loadPlots()).get('boxplot').data;
		const bare = { x: { refId: 1 }, y: { refId: 2 } };
		let box;
		expect(() => {
			box = boxCls.fromJSON(null, { data: [bare] });
		}, 'a boxplot with no boxPlot slot must not throw').not.toThrow();
		expect(box.data[0].boxPlot, 'a box style is present, defaulted').toBeTruthy();
		expect(box.data[0].boxPlot.colour, 'colour defaulted from the palette').toEqual(
			expect.any(String)
		);
	});

	it('a line/points plot ignores the extra slots and keeps reading its own', async () => {
		const s = Scatterplotclass.fromJSON(null, {
			data: [{ ...emitted('pink'), line: { colour: '#234154' }, points: { colour: '#BE796B' } }]
		});
		expect(s.data[0].line.colour).toBe('#234154');
		expect(s.data[0].points.colour).toBe('#BE796B');
	});
});

// The WRAPPER's own fields go through the same door (Plot.fromJSON). `facetOverrides` is the
// one field whose shape the projection depends on, so a wrong shape anywhere in the map loads
// as {} with one load warning naming the plot (plan 2026-09-26-facets-as-views, 2.4). And the
// two legacy child fields (`facetParent`, `facetKey`) are gone from the class: a session that
// still carries them after the migration ran is a bug elsewhere, and the wrapper must ignore
// them rather than hide the plot.
describe('Plot.fromJSON is robust to a wrong-shaped facetOverrides and to stray legacy fields', () => {
	beforeEach(async () => {
		appConsts.plotMap = await loadPlots();
		core.plots = [];
		notifications.list.length = 0;
	});

	it.each([
		['an array', []],
		['a string', 'nope'],
		['a unit entry that is not an object', { 'y1#0': 5 }],
		['a value that is an object', { 'y1#0': { xlimsIN: { a: 1 } } }],
		['a nested array', { 'y1#0': { xlimsIN: [[1]] } }]
	])('loads facetOverrides = %s as {} with one load warning naming the plot', (_label, bad) => {
		const p = Plot.fromJSON({
			id: 5,
			name: 'Dist',
			type: 'histogram',
			plot: { data: [] },
			facetOverrides: bad
		});
		expect(p.facetOverrides).toEqual({});
		const w = notifications.list.filter((n) => n.type === 'warning');
		expect(w).toHaveLength(1);
		expect(w[0].message).toContain("Plot 'Dist'");
		expect(w[0].message).toContain('facetOverrides');
	});

	it('a stray facetParent / facetKey on a top-level plot is ignored, not a reason to hide it', () => {
		const p = Plot.fromJSON({
			id: 5,
			name: 'Dist',
			type: 'histogram',
			plot: { data: [] },
			facetParent: 7,
			facetKey: '7:0:112'
		});
		expect(p).toBeInstanceOf(Plot);
		expect(p.facet).toBe(false);
		expect(p).not.toHaveProperty('facetParent');
		expect(p).not.toHaveProperty('facetKey');
		expect(p.toJSON()).not.toHaveProperty('facetParent');
		expect(p.toJSON()).not.toHaveProperty('facetKey');
		expect(notifications.list).toHaveLength(0);
	});
});

// A plot's METRIC OUTPUT map ({ key: colId }) is what the metric sync reconciles: every key
// the type no longer lists has its column DELETED. So a wrong-shaped map is not cosmetic. An
// array `[3, 4]` used to spread into { 0: 3, 1: 4 }, keys no def lists, and the next sync
// deleted columns 3 and 4, which are whatever the session put there (user data).
describe('Plot.fromJSON keeps only a well-formed metricOut', () => {
	beforeEach(async () => {
		appConsts.plotMap = await loadPlots();
		core.plots = [];
	});

	it.each([
		['an array', [3, 4], {}],
		['a string', 'nope', {}],
		['null', null, {}],
		['non-integer ids', { peak_period: 'x', peak_power: 2.5, peak_pvalue: { a: 1 } }, {}],
		[
			'a mix',
			{ peak_period: 7, peak_power: -1, peak_pvalue: null },
			{ peak_period: 7, peak_power: -1 }
		]
	])('metricOut = %s', (_label, bad, expected) => {
		const p = Plot.fromJSON({
			id: 3,
			name: 'P',
			type: 'periodogram',
			plot: { data: [] },
			metricOut: bad
		});
		expect(p.metricOut).toEqual(expected);
	});
});

// The actogram's metric keys FOLLOW ITS STATE (five per marker rule). Whatever wrong shapes a
// saved inner carries, the keys must come only from the rules that survived the load: a key
// for a rule that did not would get a column minted for nothing.
describe('an actogram inner with wrong-shaped marker-rule fields', () => {
	beforeAll(async () => {
		appConsts.plotMap = await loadPlots();
	});

	it.each([
		['markerRules not an array', { markerRules: { id: 'r1' } }, []],
		[
			'a rule with no id, a duplicate id, a null',
			{ markerRules: [{ name: 'x' }, null, { id: 'r2' }, { id: 'r2' }] },
			['r2']
		],
		[
			'a rule id of the wrong form',
			{ markerRules: [{ id: 7 }, { id: 'rule1' }, { id: 'r3' }] },
			['r3']
		],
		[
			'series ruleData / detachedRules / fromRule / fitWithinRange of the wrong shape',
			{
				markerRules: [{ id: 'r1', name: 'A' }],
				data: [
					{
						x: { refId: -1 },
						y: { refId: -1 },
						ruleData: 'no',
						detachedRules: 5,
						phaseMarkers: [{ fromRule: 9, fitWithinRange: 'yes' }]
					}
				]
			},
			['r1']
		]
	])('%s', async (_label, inner, ruleIds) => {
		const { plotMetricKeys } = await import('./plotMetricOutputs.svelte.js');
		const cls = appConsts.plotMap.get('actogram').data;
		const act = cls.fromJSON(null, { data: [], ...inner });
		expect(act.markerRules.map((r) => r.id)).toEqual(ruleIds);
		const keys = plotMetricKeys({ type: 'actogram', id: 0, plot: act });
		expect(keys).toEqual(
			ruleIds.flatMap((id) =>
				['tau', 'tau_se', 'tau_lo', 'tau_hi', 'phi', 'r2', 'rmse', 'n'].map((s) => `${id}_${s}`)
			)
		);
		for (const d of act.data) {
			expect(d.ruleData).toEqual({});
			expect(d.detachedRules).toEqual([]);
			for (const m of d.phaseMarkers) {
				expect(m.fromRule).toBeNull();
				expect(m.fitWithinRange).toBe(false);
			}
		}
	});
});
