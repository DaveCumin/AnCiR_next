/**
 * nodeCatalog — the single source of truth for "one of every node type".
 *
 * Encodes, for every registered plot, column-process, and table-process, how to
 * construct a valid instance with real input data. Consumed by:
 *   - allNodesCoverage.test.js — asserts every registered node type has a spec,
 *     produces valid output, and wires up in getProcessNodeGraph().
 *   - the cmd-shift-s demo (refresh() in +page.svelte) via buildAllNodes(), so the
 *     loadable demo visibly covers every node.
 *
 * Specs are deterministic (no Math.random) so tests are stable. Each TP spec's
 * `args(ids)` returns the full args object EXCEPT the auto-seeded per-Y output
 * keys (TableProcess seeds those from yOutKeyPrefix); it must seed at least the
 * shared/X output key (or {} for output-less TPs like GroupComparison).
 */
import { core } from '$lib/core/core.svelte.js';
import { Column } from '$lib/core/Column.svelte';
import { seriesChannelRefs } from '$lib/core/seriesChannelRefs.js';
import { Plot } from '$lib/core/Plot.svelte';
import { TableProcess } from '$lib/core/TableProcess.svelte';
import { nonWearOutKeys } from '$lib/utils/nonwear.js';

// --- deterministic sample-data helpers ---------------------------------------
const seq = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const N = 50;
export const SAMPLE = {
	index: () => seq(N, (i) => i),
	hours: () => seq(N, (i) => i),
	rhythm: (period = 24, amp = 40, base = 50, phaseHrs = 0) =>
		seq(N, (i) => base + amp * Math.sin((2 * Math.PI * (i - phaseHrs)) / period - Math.PI / 2)),
	linear: (m = 2, c = 1) => seq(N, (i) => m * i + c),
	category3: () => seq(N, (i) => ['A', 'B', 'C'][i % 3]),
	// ISO timestamps, hourly — becomes a 'time' column.
	isoHours: () => seq(N, (i) => new Date(Date.UTC(2024, 0, 1, i)).toISOString())
};

// --- PLOTS -------------------------------------------------------------------
// type = lowercased plot folder name. `wire(plot, ids)` attaches input columns.
// `inputs` lists the source columns to create (in order passed to wire).
export const PLOT_SPECS = [
	{
		type: 'scatterplot',
		inputs: [
			{ type: 'number', data: SAMPLE.index },
			{ type: 'number', data: SAMPLE.linear },
			{ type: 'time', data: SAMPLE.isoHours }
		],
		// Points coloured by the hour of day of a time column (colour by, encodingHost.js), so
		// every registry guard that builds this catalogue also covers the colour channel and its
		// `enc<id>_colour` port.
		wire: (p, [x, y, c]) => {
			p.plot.addData({ x: { refId: x }, y: { refId: y } });
			const series = p.plot.data[p.plot.data.length - 1];
			series.enableColourBy();
			series.colourBy.refId = c;
		}
	},
	{
		type: 'boxplot',
		inputs: [
			{ type: 'category', data: SAMPLE.category3 },
			{ type: 'number', data: SAMPLE.rhythm }
		],
		wire: (p, [x, y]) => p.plot.addData({ x: { refId: x }, y: { refId: y } })
	},
	{
		type: 'histogram',
		inputs: [{ type: 'number', data: SAMPLE.rhythm }],
		wire: (p, [c]) => p.plot.addData({ column: { refId: c } })
	},
	{
		type: 'actogram',
		inputs: [
			{ type: 'time', data: SAMPLE.isoHours },
			{ type: 'number', data: SAMPLE.rhythm }
		],
		wire: (p, [t, v]) => p.plot.addData({ time: { refId: t }, values: { refId: v } })
	},
	{
		type: 'periodogram',
		inputs: [
			{ type: 'time', data: SAMPLE.isoHours },
			{ type: 'number', data: SAMPLE.rhythm }
		],
		wire: (p, [t, v]) => p.plot.addData({ time: { refId: t }, values: { refId: v } })
	},
	{
		type: 'correlogram',
		inputs: [
			{ type: 'time', data: SAMPLE.isoHours },
			{ type: 'number', data: SAMPLE.rhythm }
		],
		wire: (p, [t, v]) => p.plot.addData({ time: { refId: t }, values: { refId: v } })
	},
	{
		type: 'fft',
		inputs: [
			{ type: 'time', data: SAMPLE.isoHours },
			{ type: 'number', data: SAMPLE.rhythm }
		],
		wire: (p, [t, v]) => p.plot.addData({ time: { refId: t }, values: { refId: v } })
	},
	{
		type: 'tableplot',
		inputs: [
			{ type: 'number', data: SAMPLE.index },
			{ type: 'category', data: SAMPLE.category3 }
		],
		wire: (p, ids) => {
			p.plot.columnRefs = [...ids];
			p.plot.showCol = ids.map(() => true);
		}
	},
	{
		type: 'meansem',
		inputs: [
			{ type: 'category', data: SAMPLE.category3 },
			{ type: 'number', data: SAMPLE.rhythm }
		],
		wire: (p, [x, y]) => p.plot.addData({ x: { refId: x }, y: { refId: y } })
	},
	{
		// Time is optional (['time','values']); this spec wires only `values`,
		// leaving time unwired — the plot's legacy/untimed render mode.
		type: 'circularphase',
		inputs: [{ type: 'number', data: [6.9, 7.4, 7.1, 8.0, 7.6, 6.6, 7.9, 7.2] }],
		wire: (p, [v]) => p.plot.addData({ values: { refId: v } })
	},
	{
		// Scalogram. Self-contained: runs the wavelet transform on the wired pair.
		// The x column must be UNIFORMLY sampled — cwtFromSeries refuses otherwise.
		type: 'cwt',
		inputs: [
			{ type: 'number', data: SAMPLE.hours },
			{ type: 'number', data: () => SAMPLE.rhythm(24, 40, 50) }
		],
		wire: (p, [x, y]) => p.plot.addData({ x: { refId: x }, y: { refId: y } })
	},
	{
		// Self-contained: takes the raw columns and computes the matrix itself.
		type: 'correlationheatmap',
		inputs: [
			{ type: 'number', data: () => SAMPLE.rhythm(24, 40, 50) },
			{ type: 'number', data: () => SAMPLE.rhythm(24, 35, 60) },
			{ type: 'number', data: () => SAMPLE.linear(-2, 100) }
		],
		wire: (p, ids) => ids.forEach((id) => p.plot.addData({ column: { refId: id } }))
	},
	{
		// Scatterplot matrix — same self-contained many-column input.
		type: 'pairsplot',
		inputs: [
			{ type: 'number', data: () => SAMPLE.rhythm(24, 40, 50) },
			{ type: 'number', data: () => SAMPLE.rhythm(24, 35, 60) },
			{ type: 'number', data: () => SAMPLE.linear(-2, 100) }
		],
		wire: (p, ids) => ids.forEach((id) => p.plot.addData({ column: { refId: id } }))
	},
	{
		// Normal Q-Q plot — self-computing, one `column` ref per series (like Histogram).
		type: 'qqplot',
		inputs: [{ type: 'number', data: SAMPLE.rhythm }],
		wire: (p, [c]) => p.plot.addData({ column: { refId: c } })
	}
];

// --- COLUMN PROCESSES --------------------------------------------------------
// Attached via column.addProcess(name). `setup(proc, ctx)` overrides args.
// ctx = { selfId, otherId } (otherId is a sibling column for cross-col procs).
export const PROCESS_SPECS = [
	{ name: 'Add', colType: 'number', data: SAMPLE.index, setup: (a) => (a.value = 5) },
	{
		name: 'Sub',
		colType: 'number',
		data: SAMPLE.index,
		// find=5 → replace=10 actually substitutes a value (the sample data is 0,1,2,…),
		// so the before/after scatter shows a visible change. (find=0/replace=0 was a
		// no-op: it "replaced 0 with 0".)
		setup: (a) => ((a.find = 5), (a.replace = 10))
	},
	{ name: 'Multiply', colType: 'number', data: SAMPLE.index, setup: (a) => (a.value = 2) },
	{
		name: 'EditValue',
		colType: 'number',
		data: SAMPLE.index,
		setup: (a) => (a.edits = [{ position: 2, value: 99 }])
	},
	{
		name: 'FilterByOtherCol',
		colType: 'number',
		data: SAMPLE.index,
		needsOther: true,
		setup: (a, ctx) => {
			a.parentColId = ctx.selfId;
			a.conditions = [{ byColId: ctx.otherId, isOperator: '>', byColValue: 2 }];
		}
	},
	{
		name: 'OutlierRemoval',
		colType: 'number',
		data: () => [...SAMPLE.index(), 1000],
		setup: () => {}
	},
	{ name: 'RemoveTrend', colType: 'number', data: SAMPLE.linear, setup: () => {} },
	{ name: 'normalize', colType: 'number', data: SAMPLE.index, setup: () => {} },
	{ name: 'FrequencyFilter', colType: 'number', data: SAMPLE.rhythm, setup: () => {} }
];

// --- TABLE PROCESSES ---------------------------------------------------------
// `inputs` = source columns to create. `args(ids)` returns the full args object
// (input refs + scalar params + `out` seed). For yOutKeyPrefix TPs the per-Y out
// keys are auto-seeded by the TableProcess constructor, so only the X key is set.
// `isAsync` / `validAt` describe how the func reports validity (for correctness).
// `name` (optional) names the source column; nodes that match columns by name need it.
const T = (type, data, name) => ({ type, data, name });
export const TP_SPECS = [
	{
		name: 'BinnedData',
		inputs: [T('number', SAMPLE.index), T('number', SAMPLE.rhythm)],
		args: ([x, y]) => ({
			xIN: x,
			yIN: [y],
			binMode: 'uniform',
			binSize: 2,
			binStart: 0,
			stepSize: 2,
			diffStep: false,
			cuts: [],
			aggFunction: 'mean',
			preProcesses: [],
			out: { binnedx: -1 }
		})
	},
	{
		name: 'Interpolate',
		inputs: [T('number', SAMPLE.index), T('number', SAMPLE.rhythm)],
		args: ([x, y]) => ({
			xIN: x,
			yIN: [y],
			mode: 'resample',
			method: 'linear',
			step: 2,
			start: null,
			end: null,
			out: { interpx: -1 }
		})
	},
	{
		name: 'Sort',
		// Two inputs (a reversed index + a rhythm); sort on the index so both columns
		// visibly reorder together.
		inputs: [T('number', () => SAMPLE.index().reverse()), T('number', SAMPLE.rhythm)],
		args: ([key, y]) => ({
			yIN: [key, y],
			sortOnId: key,
			direction: 'asc',
			preProcesses: [],
			out: {}
		})
	},
	{
		name: 'BlankColumn',
		inputs: [],
		args: () => ({ N: 10, storedValueRefs: {}, out: { result: -1 } })
	},
	{
		name: 'CollectColumns',
		inputs: [T('number', SAMPLE.index), T('number', SAMPLE.linear)],
		args: ([c1, c2]) => ({
			colIds: [c1, c2],
			preProcesses: [],
			aggregates: [],
			out: { [`col_${c1}`]: -1, [`col_${c2}`]: -1 }
		})
	},
	{
		name: 'ColumnSet',
		inputs: [T('number', SAMPLE.index), T('number', SAMPLE.linear)],
		// Curate a subset of the two candidate columns by a name/label rule; empty
		// pattern selects both. No output columns — the `set` port carries the ids.
		args: ([c1, c2]) => ({ colsIN: [c1, c2], pattern: '', matchField: 'either', out: {} })
	},
	{
		name: 'ColumnFunctions',
		inputs: [T('number', SAMPLE.index), T('number', SAMPLE.linear)],
		args: ([c1, c2]) => ({ func: 'add', xsIN: [c1, c2], out: { result: -1 } })
	},
	{
		name: 'Threshold',
		inputs: [T('number', () => SAMPLE.rhythm(24))],
		args: ([x]) => ({ xIN: x, threshold: 0, comparison: '>=', out: { binary: -1 } })
	},
	{
		// Rule: activity below 20 sustained for 2 h — dips near each trough of
		// the 24 h rhythm, so several crossings with re-arming in between.
		name: 'Crossing',
		inputs: [T('number', SAMPLE.hours), T('number', () => SAMPLE.rhythm(24))],
		args: ([x, y]) => ({
			xIN: x,
			yIN: [y],
			thresholdIN: [],
			groups: [[{ target: y, isOperator: '<', source: -1, value: 20 }]],
			persistence: 2,
			out: { breach: -1, crossing: -1, count: -1 }
		})
	},
	{
		// A column of raw p-values is exactly what a metric out-key holds (one
		// value per y input), so this is the realistic input shape.
		name: 'FDRCorrection',
		inputs: [T('number', () => [0.001, 0.008, 0.039, 0.041, 0.042, 0.2, 0.6, 0.9])],
		args: ([p]) => ({
			xIN: p,
			method: 'benjamini-hochberg',
			alpha: 0.05,
			out: { padj: -1, reject: -1 }
		})
	},
	{
		name: 'SurrogateTest',
		inputs: [T('number', SAMPLE.hours), T('number', () => SAMPLE.rhythm(24))],
		args: ([t, y]) => ({
			xIN: t,
			yIN: y,
			method: 'block',
			// Kept small: the coverage test only needs a valid run, and each
			// surrogate costs an FFT.
			nSurrogates: 19,
			seed: 12345,
			blockLengthHours: 12, // a new node's default (SurrogateTest NEW_NODE_BLOCK_HOURS)
			periodMin: 20,
			periodMax: 28,
			out: { pvalue: -1, observed: -1 }
		})
	},
	{
		name: 'Cosinor',
		isAsync: true,
		inputs: [T('number', SAMPLE.hours), T('number', () => SAMPLE.rhythm(24))],
		args: ([t, y]) => ({
			xIN: t,
			yIN: [y],
			Ncurves: 1,
			outputX: -1,
			useFixedPeriod: true,
			fixedPeriod: 24,
			nHarmonics: 1,
			alpha: 0.05,
			preProcesses: [],
			out: { cosinorx: -1 }
		})
	},
	{
		name: 'DoubleLogistic',
		isAsync: true,
		inputs: [
			T('number', SAMPLE.hours),
			T('number', () =>
				seq(N, (i) => 25 + 50 / (1 + Math.exp(-(i - 12))) - 50 / (1 + Math.exp(-(i - 36))))
			)
		],
		args: ([t, y]) => ({
			xIN: t,
			yIN: [y],
			outputX: -1,
			fixK1: false,
			fixedK1: 0.5,
			fixK2: false,
			fixedK2: 0.5,
			fixPeriod: false,
			fixedPeriod: 24,
			out: { dlogx: -1 }
		})
	},
	{
		name: 'FitFunction',
		isAsync: true,
		inputs: [T('number', SAMPLE.hours), T('number', () => SAMPLE.rhythm(24))],
		args: ([t, y]) => ({
			xIN: t,
			yIN: [y],
			model: 'cosinor',
			outputX: -1,
			useFixedPeriod: true,
			fixedPeriod: 24,
			Ncurves: 1,
			nHarmonics: 1,
			alpha: 0.05,
			periodic: true,
			fixK1: false,
			fixedK1: 0.5,
			fixK2: false,
			fixedK2: 0.5,
			fixKappa: false,
			fixedKappa: 5,
			fixOmega: false,
			fixDutyCycle: false,
			fixedDutyCycle: 0.5,
			permuteTest: false,
			autoPermutations: false,
			nPermutations: 999,
			permutationSeed: 12345,
			permutationStatistic: 'rSquared',
			preProcesses: [],
			out: { fitx: -1 }
		})
	},
	{
		name: 'FormulaColumn',
		inputs: [
			T('number', () => seq(N, (i) => i + 1)),
			T('number', () => seq(N, (i) => (i + 1) * 10))
		],
		args: ([c1, c2]) => ({
			tokens: [
				{ type: 'col', id: c1 },
				{ type: 'text', value: ' + ' },
				{ type: 'col', id: c2 }
			],
			out: { result: -1 }
		})
	},
	{
		name: 'GroupComparison',
		inputs: [
			T('category', SAMPLE.category3),
			T('number', () => seq(N, (i) => (i % 3) * 5 + (i % 7)))
		],
		args: ([g, y]) => ({
			xIN: g,
			yIN: [y],
			method: 'auto',
			alpha: 0.05,
			postHocEnabled: true,
			out: {}
		}),
		noOutputs: true
	},
	{
		name: 'DescribeData',
		inputs: [T('number', () => SAMPLE.rhythm(24, 40, 50)), T('number', () => SAMPLE.linear(2, 1))],
		args: ([a, b]) => ({ yIN: [a, b], out: {} }),
		noOutputs: true
	},
	{
		name: 'LogisticRegression',
		// Two numeric predictors and a binary outcome driven by them with injected noise (every
		// 7th label flipped) so the fit is non-separable and converges.
		inputs: [
			T('number', () => seq(60, (i) => ((i * 7) % 11) + 1)),
			T('number', () => seq(60, (i) => ((i * 5) % 9) + 1)),
			T('number', () =>
				seq(60, (i) => {
					const x1 = ((i * 7) % 11) + 1;
					const x2 = ((i * 5) % 9) + 1;
					const base = 0.6 * x1 - 0.5 * x2 - 1 > 0 ? 1 : 0;
					return i % 7 === 0 ? 1 - base : base;
				})
			)
		],
		args: ([x1, x2, y]) => ({ yIN: y, xIN: [x1, x2], out: {} }),
		noOutputs: true
	},
	{
		name: 'ChiSquared',
		// Two categorical columns with a mild association, for a test of independence.
		inputs: [
			T('category', () => seq(90, (i) => ['ctrl', 'drug'][i % 2])),
			T('category', () => seq(90, (i) => (i % 5 === 0 ? 'responder' : 'non-responder')))
		],
		// Tidy PAIRED sample data (one row per subject, two variables), so state the
		// format: the node defaults to reading two columns as INDEPENDENT GROUPS.
		args: ([g, o]) => ({
			testType: 'independence',
			dataFormat: 'paired',
			xIN: g,
			yIN: o,
			correction: true,
			out: {}
		}),
		noOutputs: true
	},
	{
		name: 'CrossCorrelation',
		// Series B is series A shifted, so the demo shows a clear off-zero peak.
		inputs: [
			T('number', () => SAMPLE.rhythm(24, 40, 50)),
			T('number', () => SAMPLE.rhythm(24, 40, 50, 6)) // 6 h phase shift
		],
		args: ([a, b]) => ({ xIN: a, yIN: b, maxLag: 12, method: 'pearson', out: {} }),
		noOutputs: true
	},
	{
		name: 'NormalityTest',
		// One roughly-normal column and one strongly right-skewed column, so the demo shows both a
		// pass and a fail.
		inputs: [
			T('number', () => SAMPLE.rhythm(24, 40, 50)),
			T('number', () => seq(50, (i) => Math.exp(((i * 37) % 50) / 12)))
		],
		args: ([a, b]) => ({ yIN: [a, b], method: 'shapiro', alpha: 0.05, out: {} }),
		noOutputs: true
	},
	{
		name: 'Correlation',
		// Three columns with a real correlation structure so the demo shows a range of r:
		// b tracks a (positive), c opposes a (negative).
		inputs: [
			T('number', () => SAMPLE.rhythm(24, 40, 50)),
			T('number', () => SAMPLE.rhythm(24, 35, 60)),
			T('number', () => SAMPLE.linear(-2, 100))
		],
		args: ([a, b, c]) => ({
			yIN: [a, b, c],
			// The method a new node starts on, stated so the demo never rests on a default.
			method: 'spearman',
			alpha: 0.05,
			out: {}
		}),
		noOutputs: true
	},
	{
		name: 'LongToWide',
		inputs: [
			T('category', () => seq(60, (i) => ['A', 'B', 'C'][i % 3])),
			T('number', () => seq(60, (i) => Math.floor(i / 3))),
			T('number', () => seq(60, (i) => (i % 3) * 100 + Math.floor(i / 3)))
		],
		args: ([cat, time, val]) => ({
			categoryIN: cat,
			timeIN: time,
			valueIN: val,
			preProcesses: [],
			out: { time: -1, value_A: -1, value_B: -1, value_C: -1 }
		})
	},
	{
		name: 'MovingAnalysis',
		isAsync: true,
		inputs: [
			// 14 days hourly; a 7-day (168 h) window holds ~7 cycles of the 24 h
			// rhythm so the Lomb–Scargle peak is sharp (a 48 h / ~2-cycle window
			// gives a broad, poorly-resolved peak).
			T('number', () => seq(336, (i) => i)),
			T('number', () => seq(336, (i) => Math.cos((2 * Math.PI * i) / 24)))
		],
		args: ([x, y]) => ({
			xIN: x,
			yIN: [y],
			windowSize: 168,
			stepSize: 24,
			binLabel: 'center',
			analysis: 'periodogram',
			pgMethod: 'Lomb-Scargle',
			periodMin: 20,
			periodMax: 28,
			periodStep: 0.5,
			pgBinSize: 0.25,
			pgAlpha: 0.05,
			useFixedPeriod: true,
			fixedPeriod: 24,
			nHarmonics: 1,
			Ncurves: 1,
			alpha: 0.05,
			preProcesses: [],
			out: { movex: -1, [`${y}_peak_period`]: -1, [`${y}_peak_power`]: -1 }
		})
	},
	{
		name: 'Random',
		inputs: [],
		args: () => ({
			N: 50,
			offset: 0,
			multiply: 10,
			seed: 12345,
			distribution: 'uniform',
			out: { result: -1 }
		})
	},
	{
		name: 'RectangularWave',
		inputs: [
			T('number', () => seq(48, (i) => i)),
			T('number', () => seq(48, (i) => (i % 24 < 12 ? 75 : 25)))
		],
		args: ([x, y]) => ({
			xIN: x,
			yIN: [y],
			outputX: -1,
			fixKappa: false,
			fixedKappa: 5,
			fixOmega: false,
			fixedPeriod: 24,
			fixDutyCycle: false,
			fixedDutyCycle: 0.5,
			preProcesses: [],
			out: { rectwavex: -1 }
		})
	},
	{
		name: 'RhythmicityAnalysis',
		isAsync: true,
		inputs: [
			// 14 days hourly (~14 cycles of the 24 h rhythm) so the Lomb–Scargle
			// peak is sharply resolved instead of broad.
			T('number', () => seq(336, (i) => i)),
			T('number', () => seq(336, (i) => Math.cos((2 * Math.PI * i) / 24)))
		],
		args: ([x, y]) => ({
			xIN: x,
			yIN: [y],
			analysis: 'periodogram',
			pgMethod: 'Lomb-Scargle',
			periodMin: 20,
			periodMax: 28,
			periodStep: 0.5,
			pgBinSize: 0.25,
			pgAlpha: 0.05,
			fftFreqStep: 0,
			corrMinLag: 0,
			corrMaxLag: 0,
			preProcesses: [],
			out: { [`${y}_period`]: -1, [`${y}_power`]: -1 }
		})
	},
	{
		name: 'NonparametricRA',
		isAsync: true,
		inputs: [
			// 14 days hourly, a clean square rest-activity rhythm (active 08:00–18:00)
			// → IS≈1, RA≈1, low IV.
			T('number', () => seq(336, (i) => i)),
			T('number', () => seq(336, (i) => (i % 24 >= 8 && i % 24 < 18 ? 100 : 0)))
		],
		args: ([x, y]) => ({
			xIN: x,
			yIN: [y],
			epochHours: 1,
			period: 24,
			mWindow: 10,
			lWindow: 5,
			preProcesses: [],
			out: {
				npcrax: -1,
				[`npcray_${y}`]: -1,
				IS: -1,
				IV: -1,
				RA: -1,
				M10: -1,
				L5: -1,
				M10onset: -1,
				L5onset: -1
			}
		})
	},
	{
		name: 'SequenceColumn',
		inputs: [],
		args: () => ({ seqType: 'number', start: 0, step: 1, count: 50, end: 49, out: { result: -1 } })
	},
	{
		name: 'SimulatedData',
		validAt: 2,
		inputs: [],
		args: () => ({
			startTime: new Date(Date.UTC(2024, 0, 1)).toISOString(),
			sections: [
				{
					duration_hours: 48,
					rhythmPeriod_hours: 24,
					rhythmPhase_hours: 0,
					rhythmAmplitude: 100,
					waveform: 'square',
					alphaFraction: 0.5,
					noise: []
				}
			],
			samplingPeriod_hours: 1,
			out: { time: -1, values: -1 }
		})
	},
	{
		name: 'SmoothedData',
		isAsync: true,
		inputs: [
			T('number', SAMPLE.index),
			T('number', () => seq(N, (i) => 10 + Math.sin(i) + (i % 2 ? 1 : -1)))
		],
		args: ([x, y]) => ({
			xIN: x,
			yIN: [y],
			smootherType: 'moving',
			whittakerLambda: 100,
			whittakerOrder: 2,
			savitzkyWindowSize: 5,
			savitzkyPolyOrder: 2,
			loessBandwidth: 0.3,
			movingAvgWindowSize: 5,
			movingAvgType: 'simple',
			preProcesses: [],
			out: { smoothedx: -1 }
		})
	},
	{
		name: 'Split',
		inputs: [T('number', () => seq(N, (i) => i)), T('number', () => seq(N, (i) => i * 10))],
		args: ([x, y]) => ({
			xIN: x,
			yIN: [y],
			splitTimes: [15, 30],
			out: { [`${y}_1`]: -1, [`${y}_2`]: -1, [`${y}_3`]: -1 }
		})
	},
	{
		name: 'StoredValueGroup',
		inputs: [],
		needsStoredValues: true,
		args: () => ({
			groups: [{ id: 'g1', name: 'GroupA', keys: ['demoSV1', 'demoSV2'] }],
			out: { group_g1: -1 }
		})
	},
	{
		name: 'TrendFit',
		isAsync: true,
		inputs: [T('number', SAMPLE.index), T('number', SAMPLE.linear)],
		args: ([x, y]) => ({
			xIN: x,
			yIN: [y],
			model: 'linear',
			polyDegree: 2,
			outputX: -1,
			preProcesses: [],
			out: { trendx: -1 }
		})
	},
	{
		// Hourly A against 15 min B; B's "Temperature" pairs with A's "temperature" by name
		// (case ignored), B's humidity is a column of its own.
		name: 'JoinData',
		inputs: [
			T('time', () => seq(12, (i) => new Date(Date.UTC(2024, 0, 1, i)).toISOString()), 'time'),
			T('number', () => seq(12, (i) => 10 + 5 * Math.sin((2 * Math.PI * i) / 24)), 'temperature'),
			T(
				'time',
				() => seq(48, (i) => new Date(Date.UTC(2024, 0, 1, 0, 7 + 15 * i)).toISOString()),
				'time'
			),
			T(
				'number',
				() => seq(48, (i) => 30 + 3 * Math.sin((2 * Math.PI * (i / 4 - 2)) / 24)),
				'Temperature'
			),
			T('number', () => seq(48, (i) => 60 + (i % 8)), 'humidity')
		],
		args: ([tA, vA, tB, vB, hB]) => ({
			aTimeIN: tA,
			aValuesIN: [vA],
			bTimeIN: tB,
			bValuesIN: [vB, hB],
			pairing: {},
			shiftB: 0,
			sourceColumn: false,
			out: { jointime: -1, [`joined_${vA}`]: -1, [`joined_${hB}`]: -1 }
		})
	},
	{
		name: 'WideToLong',
		inputs: [
			T('time', SAMPLE.isoHours),
			T('number', () => seq(N, (i) => 10 + i)),
			T('number', () => seq(N, (i) => 100 - i))
		],
		args: ([t, v1, v2]) => ({
			timeIN: t,
			valueColIds: [v1, v2],
			out: { time: -1, category: -1, value: -1 }
		})
	},
	{
		name: 'AverageProfile',
		inputs: [
			T('number', () => seq(96, (i) => i)),
			T('number', () => seq(96, (i) => 50 + 40 * Math.sin((2 * Math.PI * i) / 24 - Math.PI / 2)))
		],
		args: ([x, y]) => ({
			xIN: x,
			yIN: [y],
			period: 24,
			nBins: 24,
			preProcesses: [],
			out: { avgprofx: -1, [`avgprof_${y}`]: -1 }
		})
	},
	{
		name: 'RayleighTest',
		// Two clustered angle samples with DIFFERENT mean directions so the demo
		// showcases both the always-on Rayleigh test (each column is non-uniform)
		// and the optional Watson-Williams test (the two means differ).
		inputs: [
			T('number', () => seq(20, (i) => 0.4 + Math.cos(i * 1.3) * 0.35)),
			T('number', () => seq(20, (i) => 2.2 + Math.cos(i * 1.3) * 0.35))
		],
		args: ([a, b]) => ({
			yIN: [a, b],
			unit: 'radians',
			period: 24,
			showWatsonWilliams: true,
			out: {}
		}),
		noOutputs: true
	},
	{
		name: 'CircadianFunctionIndex',
		isAsync: true,
		inputs: [
			T('number', () => seq(336, (i) => i)),
			T('number', () => seq(336, (i) => (i % 24 >= 8 && i % 24 < 18 ? 100 : 0)))
		],
		args: ([x, y]) => ({
			xIN: x,
			yIN: [y],
			epochHours: 1,
			period: 24,
			mWindow: 10,
			lWindow: 5,
			preProcesses: [],
			out: { CFI: -1, IS: -1, IV: -1, RA: -1 }
		})
	},
	{
		// LAST on purpose: the demo generator's id counter runs across demos, so a spec added
		// anywhere else renumbers every later demo. The gallery demo is a small workflow of its
		// own (nodeDemoBuilders.js buildPopulationCosinorDemo); these columns are the
		// per-individual cosinor results that workflow's Cosinor node would hand over.
		name: 'PopulationCosinor',
		inputs: [
			T('number', () => [10.2, 11.5, 9.8, 10.9, 12.1, 10.4, 9.5, 11.0, 10.7, 11.8], 'mesor'),
			T('number', () => [3.1, 2.4, 3.8, 2.9, 3.3, 1.9, 2.7, 3.5, 2.2, 3.0], 'amplitude'),
			T('number', () => [14.2, 15.1, 13.0, 16.4, 14.8, 12.5, 15.9, 13.6, 17.2, 14.0], 'acrophase'),
			T('number', () => seq(10, () => 24), 'period')
		],
		args: ([mesor, amplitude, acrophase, period]) => ({
			mesorIN: mesor,
			amplitudeIN: amplitude,
			acrophaseIN: acrophase,
			periodIN: period,
			unit: 'hours',
			period: 24,
			alpha: 0.05,
			out: {}
		})
	},
	{
		// Appended after PopulationCosinor for the same reason (the shared id counter). Two days
		// of 10-minute activity on a clock: a daily rhythm that never reaches 0, a 4 h off-wrist
		// episode of zeros from 10:00 on day 2 (marked), and a 30 min run of zeros at night on
		// day 1 (too short for the 60 min rule, so it stays as data).
		name: 'MarkNonWear',
		inputs: [
			T(
				'time',
				() => seq(288, (i) => new Date(Date.UTC(2024, 0, 1, 0, i * 10)).toISOString()),
				'time'
			),
			T(
				'number',
				() =>
					seq(288, (i) => {
						if (i >= 168 && i < 192) return 0; // day 2, 10:00 to 14:00
						if (i >= 18 && i < 21) return 0; // day 1, 03:00 to 03:30
						const h = (i / 6) % 24;
						return Math.round(30 + 25 * Math.sin((2 * Math.PI * (h - 8)) / 24) + (i % 5));
					}),
				'activity'
			)
		],
		args: ([x, y]) => ({
			xIN: x,
			yIN: [y],
			threshold: 0,
			minRunMinutes: 60,
			spikeMinutes: 0,
			spikeWindowMinutes: 0,
			preProcesses: [],
			out: Object.fromEntries(nonWearOutKeys([y]).map((k) => [k, -1]))
		})
	},
	{
		// Appended last (the shared id counter, as above). Refinetti, Cornelissen and Halberg
		// (2007, Biol Rhythm Res 38:275) Table II / Figure 19: "Yi = 100 + 10 cos(2 pi ti/24 - pi)
		// + 2 cos(2 pi ti/24.8 - pi) + 5 R, where i = 1, ..., 336 (dt = 1 h) and R is uniformly
		// distributed with zero mean and range = 1". R here is a seeded mulberry32 draw, so the
		// demo is the same every run. Single-peak periodograms report about 24.0 h; prewhitening
		// finds 24.0 and 24.8 h.
		name: 'Prewhitening',
		isAsync: true,
		inputs: [
			T('number', () => seq(336, (i) => i + 1), 'hour'),
			T('number', () => refinettiTableTwo(20071), 'two rhythms')
		],
		args: ([x, y]) => ({
			xIN: x,
			yIN: [y],
			periodMin: 20,
			periodMax: 28,
			periodStep: 0.1,
			maxComponents: 3,
			alpha: 0.05,
			refitAll: true,
			preProcesses: [],
			out: {
				n_components: -1,
				mesor: -1,
				...Object.fromEntries(
					[1, 2, 3].flatMap((k) =>
						['period', 'amplitude', 'acrophase', 'power', 'fap'].map((m) => [`${m}_c${k}`, -1])
					)
				)
			}
		})
	}
];

/** The Refinetti et al. (2007) Table II series with a seeded uniform R (see the spec). */
function refinettiTableTwo(seed) {
	let a = seed;
	const rng = () => {
		a |= 0;
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	return seq(336, (k) => {
		const i = k + 1;
		return (
			100 +
			10 * Math.cos((2 * Math.PI * i) / 24 - Math.PI) +
			2 * Math.cos((2 * Math.PI * i) / 24.8 - Math.PI) +
			5 * (rng() - 0.5)
		);
	});
}

// --- builder -----------------------------------------------------------------
function mkCol(type, values, name) {
	const c = new Column({ type, data: -1, provenance: 'nodeCatalog demo' });
	// `name` is a $derived getter; set the backing customName so reads are stable
	// and don't enter the mutating (referencial) branch of the derived.
	c.customName = name;
	core.rawData.set(c.id, values);
	c.data = c.id;
	if (type === 'time') c.timeFormat = 'YYYY-MM-DD[T]HH:mm:ss.SSS[Z]';
	core.data.push(c);
	return c.id;
}

// Pre-set customName on referencial plot-wrapper columns so reading their `name`
// later (e.g. inside makeProcessNodeHash's JSON.stringify while building the
// graph) short-circuits instead of mutating state — which trips
// state_unsafe_mutation in dev and silently blanks the canvas edges. Mirrors the
// prewarm in Setting.svelte and generateDemos.svelte.test.js.
function prewarmWrapperNames() {
	for (const plot of core.plots) {
		for (const series of plot.plot?.data ?? []) {
			for (const { holder: w } of seriesChannelRefs(series)) {
				if ('refId' in w && w.customName == null) {
					const real = core.data.find((c) => c.id === w.refId);
					w.customName = real ? `${real.name}` : 'col';
				}
			}
		}
	}
}

function resolve(d) {
	return typeof d === 'function' ? d() : d;
}

/** One column process from its spec, on a fresh source column. */
export function buildProcessSpec(spec) {
	const selfId = mkCol(spec.colType, resolve(spec.data), `${spec.name} src`);
	const otherId = spec.needsOther ? mkCol('number', SAMPLE.index(), `${spec.name} other`) : -1;
	const colObj = core.data.find((c) => c.id === selfId);
	colObj.addProcess(spec.name);
	const proc = colObj.processes[colObj.processes.length - 1];
	spec.setup?.(proc.args, { selfId, otherId });
	return { processId: proc.id, columnId: selfId };
}

/** One table process from its spec, with its input columns. */
export function buildTPSpec(spec) {
	const columnIds = spec.inputs.map((inp) =>
		mkCol(inp.type, resolve(inp.data), inp.name ?? `${spec.name} in`)
	);
	const tp = new TableProcess({ name: spec.name, args: spec.args(columnIds) }, null);
	core.tableProcesses.push(tp);
	return { tpId: tp.id, columnIds };
}

/** One plot from its spec, with its input columns. */
export function buildPlotSpec(spec, place = () => {}) {
	const columnIds = spec.inputs.map((inp) => mkCol(inp.type, resolve(inp.data), `${spec.type} in`));
	const p = new Plot({ name: spec.type, type: spec.type });
	spec.wire(p, columnIds);
	place(p);
	core.plots.push(p);
	prewarmWrapperNames();
	return { plotId: p.id, columnIds };
}

/**
 * Build one of every node type into core, laid out in a grid. Caller is
 * responsible for clearing core first if a clean slate is wanted.
 * Returns { plotIds, processIds, tpIds, columnIds } for assertions/inspection.
 */
export function buildAllNodes({ x0 = 40, y0 = 40, colW = 320, rowH = 240 } = {}) {
	const out = { plotIds: [], processIds: [], tpIds: [], columnIds: [] };
	let col = 0;
	const place = (obj) => {
		obj.x = x0 + (col % 5) * colW;
		obj.y = y0 + Math.floor(col / 5) * rowH;
		col++;
	};

	// Stored values for StoredValueGroup.
	core.storedValues = core.storedValues ?? {};
	core.storedValues.demoSV1 = { staticValue: 12, source: 'manual' };
	core.storedValues.demoSV2 = { staticValue: 34, source: 'manual' };

	// Column processes — each on its own fresh source column.
	for (const spec of PROCESS_SPECS) {
		const { processId, columnId } = buildProcessSpec(spec);
		out.processIds.push(processId);
		out.columnIds.push(columnId);
	}

	// Table processes.
	for (const spec of TP_SPECS) {
		const { tpId, columnIds } = buildTPSpec(spec);
		out.columnIds.push(...columnIds);
		out.tpIds.push(tpId);
	}

	// Plots.
	for (const spec of PLOT_SPECS) {
		const { plotId, columnIds } = buildPlotSpec(spec, place);
		out.columnIds.push(...columnIds);
		out.plotIds.push(plotId);
	}

	prewarmWrapperNames();
	return out;
}
