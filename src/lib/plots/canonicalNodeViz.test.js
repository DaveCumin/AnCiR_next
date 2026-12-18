import { describe, it, expect, beforeEach } from 'vitest';
import { core, appConsts } from '$lib/core/core.svelte.js';
import { loadTableProcesses } from '$test/tableProcessRegistry.js';
import { canonicalNodeViz, plotDataFromSpec } from './canonicalNodeViz.js';

beforeEach(async () => {
	core.data = [];
	core.rawData = new Map();
	appConsts.tableProcessMap = await loadTableProcesses();
});

// Minimal fake nodes (the shape WorkflowEditor's allNodes exposes). `args` is passed through
// whole rather than picked apart, so node-specific params (e.g. RhythmicityAnalysis's
// `analysis` mode, which selects its output pair) actually reach the code under test.
function fitNode(name, args) {
	return { id: `tableprocess_1`, type: 'tableprocess', tpObj: { id: 1, name, args } };
}

describe('canonicalNodeViz', () => {
	it('fit TP (Cosinor) → data+fit scatter: raw points + fitted line per Y', () => {
		// Cosinor declares xOutKey:'cosinorx', yOutKeyPrefix:'cosinory_'.
		const node = fitNode('Cosinor', {
			xIN: 10,
			yIN: [20],
			out: { cosinorx: 30, cosinory_20: 40, period: 50 }
		});
		const spec = canonicalNodeViz(node);
		expect(spec.type).toBe('scatterplot');
		// series[0] = raw (points, x=10,y=20); series[1] = fit (line, x=30,y=40)
		expect(spec.series[0]).toMatchObject({ x: 10, y: 20, kind: 'points' });
		expect(spec.series[1]).toMatchObject({ x: 30, y: 40, kind: 'line' });
	});

	it('JoinData → every joined value column against the joined time, as points', () => {
		const node = fitNode('JoinData', {
			aTimeIN: 1,
			aValuesIN: [2],
			bTimeIN: 3,
			bValuesIN: [4, 5],
			out: { jointime: 30, joined_2: 31, joined_5: 32, source: 33 }
		});
		const spec = canonicalNodeViz(node);
		expect(spec.type).toBe('scatterplot');
		expect(spec.series.map((s) => [s.x, s.y, s.kind])).toEqual([
			[30, 31, 'points'],
			[30, 32, 'points']
		]);
	});

	it('JoinData with nothing joined yet → tableplot fallback', () => {
		const node = fitNode('JoinData', { aTimeIN: 1, bTimeIN: 3, out: { jointime: 30 } });
		expect(canonicalNodeViz(node).type).toBe('tableplot');
	});

	it('JoinData stacked (no time wired) with Source → boxplot of the first NUMERIC value column by Source', () => {
		// Stack mode has no time, so the time-mode scatter cannot be drawn; the Source column
		// is the group factor the stacked rows carry (v82.32), so the canonical picture is the
		// first joined measurement by dataset. The first joined column is often an id (the
		// shipped example stacks animal, amplitude, acrophase): a boxplot of an id column is
		// empty, so the first NUMBER column is used. No sig bars: Join Data runs no test.
		core.data = [
			{ id: 31, name: 'animal', type: 'category' },
			{ id: 32, name: 'amplitude', type: 'number' },
			{ id: 34, name: 'acrophase', type: 'number' },
			{ id: 33, name: 'source', type: 'category' }
		];
		const node = fitNode('JoinData', {
			aTimeIN: -1,
			aValuesIN: [2, 6, 8],
			bTimeIN: -1,
			bValuesIN: [4, 7, 9],
			out: { joined_2: 31, joined_6: 32, joined_8: 34, source: 33 }
		});
		const spec = canonicalNodeViz(node);
		expect(spec).toMatchObject({ type: 'boxplot', box: { x: 33, y: 32 }, showSigBars: false });
		const pd = plotDataFromSpec(spec, { x: 0, y: 0 });
		expect(pd.type).toBe('boxplot');
		expect(pd.plot.data).toEqual([{ x: { refId: 33 }, y: { refId: 32 } }]);
	});

	it('JoinData stacked with no numeric value column → tableplot fallback', () => {
		core.data = [
			{ id: 31, name: 'animal', type: 'category' },
			{ id: 33, name: 'source', type: 'category' }
		];
		const node = fitNode('JoinData', {
			aValuesIN: [2],
			bValuesIN: [4],
			out: { joined_2: 31, source: 33 }
		});
		expect(canonicalNodeViz(node).type).toBe('tableplot');
	});

	it('JoinData stacked with the Source column switched off → tableplot fallback', () => {
		core.data = [
			{ id: 31, name: 'amplitude', type: 'number' },
			{ id: 33, name: 'source', type: 'category' }
		];
		const node = fitNode('JoinData', {
			aValuesIN: [2],
			bValuesIN: [4],
			sourceColumn: false,
			// A Source output id left from before the box was unticked is not a factor to plot.
			out: { joined_2: 31, source: 33 }
		});
		expect(canonicalNodeViz(node).type).toBe('tableplot');
	});

	it('JoinData in time mode keeps the scatter even when a Source column is on', () => {
		const node = fitNode('JoinData', {
			aTimeIN: 1,
			aValuesIN: [2],
			bTimeIN: 3,
			bValuesIN: [4],
			sourceColumn: true,
			out: { jointime: 30, joined_2: 31, source: 33 }
		});
		expect(canonicalNodeViz(node).type).toBe('scatterplot');
	});

	it('GroupComparison → boxplot with sig bars', () => {
		const node = fitNode('GroupComparison', { xIN: 11, yIN: [22], out: {} });
		const spec = canonicalNodeViz(node);
		expect(spec).toMatchObject({ type: 'boxplot', box: { x: 11, y: 22 }, showSigBars: true });
	});

	it('GroupComparison, paired design → one point per subject (second column against first)', () => {
		const node = fitNode('GroupComparison', { xIN: -1, yIN: [21, 22], design: 'paired', out: {} });
		const spec = canonicalNodeViz(node);
		expect(spec.type).toBe('scatterplot');
		expect(spec.series).toHaveLength(1);
		expect(spec.series[0]).toMatchObject({ x: 21, y: 22, kind: 'points' });
	});

	it('Prewhitening → data as points + the multi-component model as a line, on the input x', () => {
		const node = fitNode('Prewhitening', {
			xIN: 10,
			yIN: [20],
			out: { prewhitenfit_20: 40, resid_20: 41, n_components: 50 }
		});
		const spec = canonicalNodeViz(node);
		expect(spec.type).toBe('scatterplot');
		expect(spec.title).toBe('Prewhitening: data + model');
		expect(spec.series[0]).toMatchObject({ x: 10, y: 20, kind: 'points' });
		expect(spec.series[1]).toMatchObject({ x: 10, y: 40, kind: 'line' });
		// Not computed yet (no model column): the table of its inputs, not a bare scatter.
		const empty = canonicalNodeViz(fitNode('Prewhitening', { xIN: -1, yIN: [], out: {} }));
		expect(empty).toBeNull();
	});

	it('RayleighTest → circular phase plot: one series per Y, time from timeIN', () => {
		const node = {
			id: 'tableprocess_2',
			type: 'tableprocess',
			tpObj: { id: 2, name: 'RayleighTest', args: { timeIN: 7, yIN: [21, 22], out: {} } }
		};
		const spec = canonicalNodeViz(node);
		expect(spec.type).toBe('circularphase');
		expect(spec.series).toEqual([
			{ x: 7, y: 21, label: expect.any(String) },
			{ x: 7, y: 22, label: expect.any(String) }
		]);
	});

	it('RayleighTest with no timeIN → circular series with x = -1', () => {
		const node = {
			id: 'tableprocess_3',
			type: 'tableprocess',
			tpObj: { id: 3, name: 'RayleighTest', args: { timeIN: -1, yIN: [21], out: {} } }
		};
		expect(canonicalNodeViz(node).series[0]).toMatchObject({ x: -1, y: 21 });
	});

	it('other TP → tableplot fallback of inputs + numeric outputs', () => {
		// MovingAnalysis has no xOutKey/yOutKeyPrefix (not a fit node), so it
		// should fall through to the generic tableplot fallback.
		const node = fitNode('MovingAnalysis', { xIN: 1, yIN: [2], out: { a: 3, b: 4 } });
		const spec = canonicalNodeViz(node);
		expect(spec.type).toBe('tableplot');
		expect(spec.columnRefs).toEqual(expect.arrayContaining([1, 2, 3, 4]));
	});

	it('Correlation → correlationheatmap wired to its INPUT columns (the heatmap is self-contained)', () => {
		const node = fitNode('Correlation', {
			yIN: [1, 2, 3],
			out: { var_i: 30, var_j: 31, r: 32, pvalue: 33, n: 34 }
		});
		const spec = canonicalNodeViz(node);
		expect(spec.type).toBe('correlationheatmap');
		expect(spec.columns).toEqual([1, 2, 3]);
	});

	it('NormalityTest → qqplot wired to its INPUT columns (the Q-Q plot is self-computing)', () => {
		const node = fitNode('NormalityTest', {
			yIN: [1, 2],
			out: { variable: 30, statistic: 31, pvalue: 32, n: 33, normal: 34 }
		});
		const spec = canonicalNodeViz(node);
		expect(spec.type).toBe('qqplot');
		expect(spec.columns).toEqual([1, 2]);
	});

	it('NormalityTest with no wired inputs → tableplot fallback (from outputs)', () => {
		const node = fitNode('NormalityTest', { yIN: [-1], out: { variable: 30 } });
		expect(canonicalNodeViz(node).type).toBe('tableplot');
	});

	it('returns null for a plot node', () => {
		expect(canonicalNodeViz({ id: 'plot_1', type: 'plot', plotObj: {} })).toBeNull();
	});

	// ---- nodes whose output X is NOT the input's axis ----
	// These used to take the generic fit branch, which overlays the raw series on the output.
	// That only makes sense when the output X is the same quantity as the input X. For these
	// three it isn't, so the raw series has to go. Domains observed in the shipped demos:
	//   AverageProfile   raw x [0..95]  vs avgprofx [0.5..23.5]   (folded onto one day)
	//   NonparametricRA  raw x [0..335] vs npcrax   [0.5..23.5]   (folded onto one day)
	//   Rhythmicity      raw x = time   vs period / lag           (a different quantity entirely)

	it('RhythmicityAnalysis → its own period/power outputs, NOT the raw input series', () => {
		// Standalone nodes emit per-Y `<yId>_<key>` columns (see syncOutputColumns); the
		// registry's rhythmicityx/rhythmicityy_ pair exists ONLY in collected/L2W mode. The fit
		// branch looked for the collected keys, missed, dropped the fit line, and emitted the
		// raw data alone under a "data + fit" title — the reported bug.
		const node = fitNode('RhythmicityAnalysis', {
			analysis: 'periodogram', // the node's default; a real node always carries it
			xIN: 313,
			yIN: [314],
			out: { '314_period': 315, '314_power': 316, stat_peak_period: 318, stat_peak_power: 319 }
		});
		const spec = canonicalNodeViz(node);
		expect(spec.type).toBe('scatterplot');
		expect(spec.series).toHaveLength(1);
		expect(spec.series[0]).toMatchObject({ x: 315, y: 316, kind: 'line' }); // period vs power
		// The raw input series must not appear: its x is time, not period.
		expect(spec.series.some((s) => s.x === 313 || s.y === 314)).toBe(false);
		expect(spec.title).toContain('power');
		expect(spec.title).toContain('period');
	});

	it('RhythmicityAnalysis quick plot: plain quantity axis titles, no legend for one series', () => {
		// UX review 2026-12-18 D11: the x axis read "Period (h): Temperature (°C)" and the legend
		// sat on the peak.
		core.data = [
			{ id: 314, name: 'Temperature (°C)', type: 'number' },
			{ id: 315, name: 'Period (h): Temperature (°C)', type: 'number' },
			{ id: 316, name: 'Power: Temperature (°C)', type: 'number' }
		];
		const node = fitNode('RhythmicityAnalysis', {
			analysis: 'periodogram',
			xIN: 313,
			yIN: [314],
			out: { '314_period': 315, '314_power': 316 }
		});
		const spec = canonicalNodeViz(node);
		expect(spec).toMatchObject({ xLabel: 'Period (h)', yLabel: 'Power' });
		const pd = plotDataFromSpec(spec, { x: 0, y: 0 });
		expect(pd.plot.xAxis).toEqual({ label: 'Period (h)' });
		expect(pd.plot.yAxisLeft).toEqual({ label: 'Power' });
		expect(pd.plot.legend.show).toBe(false);
	});

	it('several series keep their legend, and unrelated names keep the automatic title', () => {
		core.data = [
			{ id: 2, name: 'A', type: 'number' },
			{ id: 3, name: 'B', type: 'number' },
			{ id: 10, name: 'Period (h): A', type: 'number' },
			{ id: 11, name: 'renamed by me', type: 'number' },
			{ id: 12, name: 'Period (h): B', type: 'number' },
			{ id: 13, name: 'Power: B', type: 'number' }
		];
		const node = fitNode('RhythmicityAnalysis', {
			analysis: 'periodogram',
			xIN: 1,
			yIN: [2, 3],
			out: { '2_period': 10, '2_power': 11, '3_period': 12, '3_power': 13 }
		});
		const spec = canonicalNodeViz(node);
		expect(spec.xLabel).toBe('Period (h)');
		expect(spec.yLabel).toBe('');
		const pd = plotDataFromSpec(spec, { x: 0, y: 0 });
		expect(pd.plot.legend).toBeUndefined();
		expect(pd.plot.yAxisLeft).toBeUndefined();
	});

	it('RhythmicityAnalysis follows the analysis mode (correlogram → lag vs correlation)', () => {
		const node = {
			id: 'tableprocess_4',
			type: 'tableprocess',
			tpObj: {
				id: 4,
				name: 'RhythmicityAnalysis',
				args: {
					analysis: 'correlogram',
					xIN: 1,
					yIN: [2],
					out: { '2_lag': 5, '2_correlation': 6 }
				}
			}
		};
		const spec = canonicalNodeViz(node);
		expect(spec.series[0]).toMatchObject({ x: 5, y: 6, kind: 'line' });
		expect(spec.title).toContain('lag');
	});

	it('RhythmicityAnalysis with one output column per Y, for several Ys', () => {
		const node = fitNode('RhythmicityAnalysis', {
			analysis: 'periodogram',
			xIN: 1,
			yIN: [2, 3],
			out: { '2_period': 10, '2_power': 11, '3_period': 12, '3_power': 13 }
		});
		const spec = canonicalNodeViz(node);
		expect(spec.series).toHaveLength(2);
		expect(spec.series[0]).toMatchObject({ x: 10, y: 11 });
		expect(spec.series[1]).toMatchObject({ x: 12, y: 13 });
	});

	it('RhythmicityAnalysis with no computed outputs → tableplot, not an empty scatter', () => {
		const node = fitNode('RhythmicityAnalysis', {
			analysis: 'periodogram',
			xIN: 1,
			yIN: [2],
			out: {}
		});
		expect(canonicalNodeViz(node).type).toBe('tableplot');
	});

	it('RhythmicityAnalysis in an unknown mode → tableplot, never the raw input series', () => {
		// No primary key pair for the mode means we cannot know which output is the X. Show the
		// columns rather than guess — and crucially, never fall back to plotting raw time data,
		// which is what made the original bug look like a working plot.
		const node = fitNode('RhythmicityAnalysis', {
			analysis: 'somethingNew',
			xIN: 1,
			yIN: [2],
			out: { '2_period': 10, '2_power': 11 }
		});
		expect(canonicalNodeViz(node).type).toBe('tableplot');
	});

	it('AverageProfile → the profile alone, without the unfolded raw series over it', () => {
		const node = fitNode('AverageProfile', {
			xIN: 370,
			yIN: [371],
			out: { avgprofx: 372, avgprof_371: 373, avgprofsem_371: 374 }
		});
		const spec = canonicalNodeViz(node);
		expect(spec.type).toBe('scatterplot');
		expect(spec.series).toHaveLength(1);
		expect(spec.series[0]).toMatchObject({ x: 372, y: 373, kind: 'line' });
		expect(spec.series.some((s) => s.x === 370)).toBe(false); // raw x [0..95] must not join
		expect(spec.title).not.toContain('fit'); // a folded profile is not a fit of the data
	});

	it('NonparametricRA → the average-day profile alone', () => {
		const node = fitNode('NonparametricRA', {
			xIN: 322,
			yIN: [323],
			out: { npcrax: 324, npcray_323: 325, IS: 326, IV: 327 }
		});
		const spec = canonicalNodeViz(node);
		expect(spec.series).toHaveLength(1);
		expect(spec.series[0]).toMatchObject({ x: 324, y: 325, kind: 'line' });
		expect(spec.series.some((s) => s.x === 322)).toBe(false);
	});

	it('AverageProfile with no computed profile → tableplot, not an empty scatter', () => {
		const node = fitNode('AverageProfile', { xIN: 1, yIN: [2], out: {} });
		expect(canonicalNodeViz(node).type).toBe('tableplot');
	});

	it('the same-axis fit nodes still overlay raw + fit', () => {
		// Guard the 8 nodes whose output X genuinely IS the input axis — the fix must not
		// strip their raw series (verified against the demos: BinnedData, Cosinor,
		// DoubleLogistic, FitFunction, Interpolate, RectangularWave, SmoothedData, TrendFit).
		for (const [name, xKey, yKey] of [
			['BinnedData', 'binnedx', 'binnedy_20'],
			['SmoothedData', 'smoothedx', 'smoothedy_20'],
			['TrendFit', 'trendx', 'trendy_20'],
			['Interpolate', 'interpx', 'interpy_20']
		]) {
			const node = fitNode(name, { xIN: 10, yIN: [20], out: { [xKey]: 30, [yKey]: 40 } });
			const spec = canonicalNodeViz(node);
			expect(spec.series, name).toHaveLength(2);
			expect(spec.series[0], name).toMatchObject({ x: 10, y: 20, kind: 'points' });
			expect(spec.series[1], name).toMatchObject({ x: 30, y: 40, kind: 'line' });
		}
	});

	it('fit TP with no x wired → falls back to tableplot (no broken scatter)', () => {
		const node = {
			id: 'tableprocess_9',
			type: 'tableprocess',
			tpObj: {
				id: 9,
				name: 'Cosinor',
				args: { xIN: -1, yIN: [20], out: { cosinory_20: 40, period: 50 } }
			}
		};
		const spec = canonicalNodeViz(node);
		expect(spec.type).toBe('tableplot');
	});
});

describe('plotDataFromSpec', () => {
	it('scatterplot spec → addPlot payload with refId-wired series + sourceNodeId', () => {
		const spec = {
			type: 'scatterplot',
			title: 'Cosinor: data + fit',
			series: [
				{ x: 10, y: 20, label: 'y', kind: 'points', colour: '#234154' },
				{ x: 30, y: 40, label: 'y fit', kind: 'line', colour: '#BE796B' }
			]
		};
		const pd = plotDataFromSpec(spec, { x: 800, y: 60, sourceNodeId: 'tableprocess_1' });
		expect(pd).toMatchObject({
			name: 'Cosinor: data + fit',
			type: 'scatterplot',
			x: 800,
			y: 60,
			sourceNodeId: 'tableprocess_1'
		});
		expect(pd.plot.data[0]).toMatchObject({ x: { refId: 10 }, y: { refId: 20 } });
		expect(pd.plot.data[1].line.draw).toBe(true); // fit series is a line
		expect(pd.plot.data[0].points.draw).toBe(true); // raw series is points
	});

	it('boxplot + tableplot specs → correct inner shapes', () => {
		const box = plotDataFromSpec(
			{ type: 'boxplot', title: 't', box: { x: 1, y: 2 }, showSigBars: true },
			{ x: 0, y: 0 }
		);
		expect(box.plot).toMatchObject({
			data: [{ x: { refId: 1 }, y: { refId: 2 } }],
			showSigBars: true
		});
		const tbl = plotDataFromSpec(
			{ type: 'tableplot', title: 't', columnRefs: [1, 2, 3] },
			{ x: 0, y: 0 }
		);
		expect(tbl.plot).toMatchObject({ columnRefs: [1, 2, 3], showCol: [true, true, true] });
	});

	it('qqplot spec → one column-wired series per input column', () => {
		const qq = plotDataFromSpec(
			{ type: 'qqplot', title: 'NormalityTest: Q-Q', columns: [7, 8] },
			{ x: 0, y: 0 }
		);
		expect(qq.type).toBe('qqplot');
		expect(qq.plot).toMatchObject({ data: [{ column: { refId: 7 } }, { column: { refId: 8 } }] });
	});

	it('circularphase spec → data series wired {x:time, y:phase}', () => {
		const cp = plotDataFromSpec(
			{
				type: 'circularphase',
				title: 'c',
				series: [
					{ x: 7, y: 21, label: 'a' },
					{ x: -1, y: 22, label: 'b' }
				]
			},
			{ x: 0, y: 0 }
		);
		expect(cp.type).toBe('circularphase');
		expect(cp.plot.data).toEqual([
			{ x: { refId: 7 }, y: { refId: 21 }, label: 'a' },
			{ x: { refId: -1 }, y: { refId: 22 }, label: 'b' }
		]);
	});
});
