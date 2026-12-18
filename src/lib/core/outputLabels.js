// @ts-nocheck
// Human-readable DISPLAY labels for node output columns (review finding UI-4).
//
// Every analysis names its output columns after an internal key plus the owning node's id
// (`cosinory_66_5`, `rsquared_5`, `R_7`). Those names are load-bearing: the key lives in
// `args.out`, downstream wires hold the column id, and the saved session stores the name. So
// none of that changes here. This module only answers "what should a person READ for output
// `key` of node type `T`", and "is this column still carrying its auto-generated name (so the
// label may replace it), or did someone rename it (so their name wins)".
//
// Pure data and pure functions whose only imports are the (equally import-free) plot metric defs
// and Join Data's pairing rule (utils/joinPairing.js),
// so the workflow graph (ProcessNode.svelte.js, which core.svelte.js imports), the Data panel,
// the column pickers and tests can all use it without an import cycle. Session state comes in
// as a parameter (createColumnNamer(core)); core/columnLabels.js binds it to the live core.
//
// Label style: sentence case; hours as the SI symbol "h"; p-values as "p-value"; R² for the
// coefficient of determination, never a bare "R" (Rayleigh's mean resultant length is
// "Mean vector length (R)"). A per-input output (one column per wired y) appends the input
// column's name after a colon, label first: "Cosinor fit: A1", "Residuals: A1".
//
// Adding a node: give it an entry in NODE_OUTPUT_LABELS. The guard test
// (outputLabels.test.js) fails for any registered output key that falls through to its raw id.

import { plotMetricLabel, plotMetricColumnName } from '$lib/plots/plotMetricDefs.js';
// Import-free too (Join Data's pairing and output names), so no cycle.
import { joinPlan } from '$lib/utils/joinPairing.js';
import { uniqueNames } from './uniqueNames.js';

// ---------------------------------------------------------------------------------------------
// Shared vocabulary. One string per quantity, so the same quantity reads the same everywhere.
// ---------------------------------------------------------------------------------------------

/**
 * The fixed-period (linear least-squares) cosinor reports sqrt(SSres / (n - p)), the residual
 * standard error, under the `rmse` key; every other fit's `rmse` is sqrt(SSres / n). One label
 * per quantity (FIT-15).
 */
export const RESIDUAL_SE = 'Residual SE';
/** The rectangular wave's M: the level halfway between its high and low levels (FIT-16). */
export const MIDLINE = 'Midline';
/**
 * The double logistic's M: the rest level the activity bout rises from (review FIT-2), not a
 * time-averaged MESOR. Its `mesor` key stays, like the rectangular wave's.
 */
export const BASELINE = 'Baseline';

/** Statistic labels shared by every node that emits the quantity. */
export const STAT_LABELS = Object.freeze({
	pvalue: 'p-value',
	perm_pvalue: 'Permutation p-value',
	r2: 'R²',
	rsquared: 'R²',
	rmse: 'RMSE',
	// The fixed-period cosinor's sqrt(SS/n), beside its `rmse` (the residual SE): the RMSE
	// every other fit reports under `rmse`.
	rmse_n: 'RMSE',
	n: 'n',
	ciLow: 'CI low',
	ciHigh: 'CI high',
	// Rhythm parameters (hours unless stated)
	period: 'Period (h)',
	mesor: 'Mesor',
	amplitude: 'Amplitude',
	rel_amplitude: 'Relative amplitude',
	acrophase: 'Acrophase (h)',
	bathyphase: 'Bathyphase (h)',
	phase_angle: 'Phase angle (h)',
	duty_cycle: 'Duty cycle',
	kappa: 'Kappa (κ)',
	onset: 'Onset (h)',
	offset: 'Offset (h)',
	k1: 'Rise rate k1 (1/h)',
	k2: 'Fall rate k2 (1/h)',
	slope: 'Slope',
	intercept: 'Intercept',
	a: 'Coefficient a',
	b: 'Coefficient b',
	// Nonparametric rest-activity
	IS: 'Interdaily stability (IS)',
	IV: 'Intradaily variability (IV)',
	RA: 'Relative amplitude (RA)',
	// M10 / L5 / their onsets are window-dependent: see statLabel.
	CFI: 'Circadian function index (CFI)',
	// Spectral / autocorrelation peaks
	peak_period: 'Peak period (h)',
	peak_power: 'Peak power',
	// The chi-squared peak's FAMILY-WISE p (peakFamilywiseP), on the plot and the nodes alike.
	peak_pvalue: 'Peak p (family-wise)',
	peak_frequency: 'Peak frequency (1/h)',
	peak_magnitude: 'Peak magnitude',
	// FFT significance (utils/fftSignificance.js).
	fisher_period: "Fisher's g peak period (h)",
	fisher_g: "Fisher's g",
	fisher_m: 'Fourier frequencies tested (m)',
	fisher_p: 'Fisher p (all frequencies)',
	red_lag1: 'Lag-1 autocorrelation',
	red_p: 'Red-noise p (this frequency)',
	// Lomb-Scargle significance (utils/lombScargleSignificance.js).
	threshold_power: 'White-noise threshold power',
	red_tau: 'Red-noise persistence tau (h)',
	peak_lag: 'Peak lag (h)',
	peak_correlation: 'Peak correlation (r)',
	rhythmicity_index: 'Rhythmicity index (RI)',
	// Spectral / autocorrelation curves (one array per input)
	power: 'Power',
	threshold: 'Significance threshold',
	red_background: 'AR(1) red-noise background',
	red_level: 'Red-noise level (1 - α)',
	frequency: 'Frequency (1/h)',
	magnitude: 'Magnitude',
	phase: 'Phase (rad)',
	lag: 'Lag (h)',
	correlation: 'Correlation (r)',
	// Windowed summaries
	mean: 'Mean',
	sd: 'SD'
});

// Phase outputs of the nodes with a "Phase reference" option (review FIT-9;
// utils/phaseReference.js). The same key means a different hour 0 in each reference, so the
// label always names it: "(h after start)" for hours after the first sample, "(clock time, h)"
// for clock time of day. (Before the 2026-11-30 review the default read a bare "(h)", which
// students took for clock time.)
const PHASE_STAT =
	/^(acrophase|bathyphase|onset|offset|M10onset|L5onset|H\d+_acrophase|C\d+_acrophase)$/;
const isClockRef = (args) => args?.phaseReference === 'clock';
const clockUnit = (label) => label.replace(/\(h\)$/, '(clock time, h)');
const startUnit = (label) => label.replace(/\(h\)$/, '(h after start)');

// The nodes with a "Phase reference" option. The folding ones measure the default reference
// from the first sample whatever x is; the fits measure a NUMBER x from x = 0 in its own
// units, where "after start" would be wrong.
const PHASE_REFERENCE_FOLDING = new Set(['NonparametricRA', 'AverageProfile']);
const PHASE_REFERENCE_FITS = new Set([
	'Cosinor',
	'FitFunction',
	'DoubleLogistic',
	'RectangularWave',
	'MovingAnalysis'
]);

/**
 * Label for a statistic name, also covering the numbered families (H1_…, C2_…, c0).
 * `startNamed`: the node has a phase reference, so its default reads "(h after start)".
 */
export function statLabel(stat, args = {}, { startNamed = false } = {}) {
	const label = baseStatLabel(stat, args);
	if (!label || !PHASE_STAT.test(stat)) return label;
	if (isClockRef(args)) return clockUnit(label);
	return startNamed ? startUnit(label) : label;
}

function baseStatLabel(stat, args = {}) {
	if (typeof stat !== 'string') return null;
	if (stat === 'percentile') {
		const pct = Number(args?.summaryPercentile ?? 50);
		return `Percentile (P${Number.isFinite(pct) ? pct : 50})`;
	}
	// The keys stay M10 / L5 whatever the windows are; the labels follow the configured hours.
	const npcra = /^(M10|L5)(onset)?$/.exec(stat);
	if (npcra) {
		const isM = npcra[1] === 'M10';
		// NonparametricRA calls them mWindow / lWindow; Moving analysis npcraMWindow / npcraLWindow.
		const raw = Number(
			isM ? (args?.mWindow ?? args?.npcraMWindow) : (args?.lWindow ?? args?.npcraLWindow)
		);
		const h = Number.isFinite(raw) && raw > 0 ? raw : isM ? 10 : 5;
		const name = `${isM ? 'M' : 'L'}${h}`;
		if (npcra[2]) return `${name} onset (h)`;
		return `${name} (${isM ? 'most' : 'least'} active ${h} h mean)`;
	}
	// Moving analysis: the fixed-period cosinor's `rmse` is sqrt(SS/(n - p)), the residual
	// standard error, not the sqrt(SS/n) every other fit calls RMSE (FIT-15); the rectangular
	// wave's `mesor` is the midline halfway between its two levels, not a rhythm-adjusted mean
	// (FIT-16); the double logistic's `mesor` is its baseline (rest) level. The keys stay, so
	// saved wires and columns keep their meaning.
	if (stat === 'rmse' && args?.analysis === 'cosinor' && args?.useFixedPeriod) return RESIDUAL_SE;
	if (stat === 'mesor' && args?.analysis === 'rectfit') return MIDLINE;
	if (stat === 'mesor' && args?.analysis === 'doublelogistic') return BASELINE;
	if (Object.hasOwn(STAT_LABELS, stat)) return STAT_LABELS[stat];
	let m = /^H(\d+)_(amplitude|acrophase)$/.exec(stat);
	if (m) return `H${m[1]} ${m[2] === 'amplitude' ? 'amplitude' : 'acrophase (h)'}`;
	m = /^C(\d+)_(period|amplitude|phase|acrophase)$/.exec(stat);
	if (m) {
		// `C1_phase` is the model's phase angle φ in A·cos(ωt + φ), in radians; the time of
		// the peak is `C1_acrophase`.
		const what = {
			period: 'period (h)',
			amplitude: 'amplitude',
			phase: 'phase φ (rad)',
			acrophase: 'acrophase (h)'
		}[m[2]];
		return `C${m[1]} ${what}`;
	}
	m = /^c(\d+)$/.exec(stat);
	if (m) return `Coefficient c${m[1]}`;
	return null;
}

// ---------------------------------------------------------------------------------------------
// Per-node tables.
//
//   keys      { key: label | (ctx) => label }   exact output keys
//   perInput  [{ prefix, label, autoPrefixes? }] keys `${prefix}${inputColId}`, one column per
//             wired input: "label: <input name>". `autoPrefixes` are the name prefixes the node
//             gives such a column on creation (useMultiYTP's yColNamePrefix), which mark the
//             name as auto-generated.
//   perInputStat true: keys `${inputColId}_${stat}` (Rhythmicity, Moving window), labelled
//             "<stat label>: <input name>".
//   perInputStatAutoPrefixes  [prefix] further name prefixes that mark a perInputStat column's
//             name as auto-generated (a legacy key's seeded name kept under a renamed key).
//   statPrefix  'stat_': keys `stat_<stat>` labelled with statLabel(stat).
//   special   [{ re, label(m, ctx), auto?(name, m, ctx) }] anything else with a key shape.
//
// ctx: { args, ownerId, colName(id), colType(id), once?(key, fn) } where colName resolves an
// input column id to the name a person reads (itself display-resolved), or null, colType to the
// column's type ('time', 'number', ...), or null, and once (a namer's ctx only) works out a
// per-node value once for the namer's lifetime.
// ---------------------------------------------------------------------------------------------

const fit = (family) => () => `${family}: x`;

// Multi-harmonic fixed-period cosinor: amplitude / acrophase / bathyphase describe the
// overall fitted waveform, and the *_h1 ports carry harmonic 1 (review FIT-13).
const multiHarmonic = (ctx) =>
	(ctx?.args?.useFixedPeriod ?? false) && Number(ctx?.args?.nHarmonics ?? 1) > 1;
const fitMultiHarmonic = (ctx) =>
	(ctx?.args?.model ?? 'cosinor') === 'cosinor' &&
	(ctx?.args?.useFixedPeriod ?? true) &&
	Number(ctx?.args?.nHarmonics ?? 1) > 1;
/** "<name> (h after start)", or "(clock time, h)" when the node reports clock time of day. */
const phaseLabel = (name, ctx) =>
	`${name} (${isClockRef(ctx?.args) ? 'clock time, h' : 'h after start'})`;

// The free-period fits (Cosinor, Fit waveform model) report periods and phases in the units
// of their x: hours for a time column, the column's own numbers otherwise. A number column
// carries no unit, so it reads "x units" (same rule as utils/periodUnits.js, which this
// import-free module cannot import). Unknown x (no colType in ctx, or nothing wired): hours.
const fitUnit = (ctx) => {
	const id = Number(ctx?.args?.xIN);
	if (!(id >= 0) || typeof ctx?.colType !== 'function') return 'h';
	const type = ctx.colType(id);
	return type && type !== 'time' ? 'x units' : 'h';
};
/**
 * A label written in hours, restated in x units when the node's x is a number column: "(h)"
 * becomes "(x units)" and "(1/h)" becomes "(1/x unit)". Clock-time labels stay as they are.
 * For the nodes whose spec sets `xUnits` (Rhythmicity, Moving window), which analyse a number
 * x in its own numbers but share the hour-worded STAT_LABELS.
 */
const inXUnits = (label, ctx) =>
	typeof label === 'string' && fitUnit(ctx) === 'x units'
		? label.replace(/\(1\/h\)/g, '(1/x unit)').replace(/\((h|h after start)\)/g, '(x units)')
		: label;
/**
 * phaseLabel in the fit's x units: "(h after start)" on a time x, "(x units)" on a number x
 * (measured from x = 0); clock time (time x only) stays hours.
 */
const fitPhaseLabel = (name, ctx) =>
	isClockRef(ctx?.args) || fitUnit(ctx) === 'h' ? phaseLabel(name, ctx) : `${name} (x units)`;

// The Rayleigh node's acrophase port is the mean direction as HOURS of a cycle of its `period`
// (meanAngle / 2π × period, RayleighTest.svelte evaluateRayleigh), in both modes and whatever
// the input angle `unit` is; the unit only says how the y angles are read.
const rayleighAcrophase = () => 'Acrophase (h)';
// The Population cosinor's acrophase comes back in the unit it was given in (its `unit` arg).
const POPULATION_UNIT = { hours: 'h', radians: 'rad', degrees: '°' };
const populationAcrophase = (label) => (ctx) =>
	`${label} (${POPULATION_UNIT[ctx?.args?.unit] ?? 'h'})`;

const GROUP_STAT = { ttest: 't', anova: 'F', mannwhitney: 'U', kruskal: 'H' };
const GROUP_EFFECT = {
	ttest: "Effect size (Cohen's d)",
	anova: 'Effect size (η²)',
	mannwhitney: 'Effect size (r)',
	kruskal: 'Effect size (ε²)'
};

const CHI_EFFECT = {
	independence: "Effect size (Cramér's V)",
	goodness: "Effect size (Cohen's w)",
	fisher: 'Odds ratio'
};

export const NODE_OUTPUT_LABELS = {
	AverageProfile: {
		keys: { avgprofx: (ctx) => phaseLabel('Profile time', ctx) },
		perInput: [
			{ prefix: 'avgprof_', label: 'Mean profile' },
			{ prefix: 'avgprofsem_', label: 'Profile SEM' }
		]
	},
	BinnedData: {
		keys: { binnedx: 'Binned: x' },
		perInput: [{ prefix: 'binnedy_', label: 'Binned', autoPrefixes: ['bin_'] }]
	},
	BlankColumn: { keys: { result: 'Values' } },
	ChiSquared: {
		keys: {
			statistic: (ctx) => (ctx?.args?.testType === 'fisher' ? 'Test statistic' : 'Chi-square (χ²)'),
			pvalue: 'p-value',
			df: 'Degrees of freedom (df)',
			effectSize: (ctx) => CHI_EFFECT[ctx?.args?.testType ?? 'independence'] ?? 'Effect size',
			ciLow: 'CI low',
			ciHigh: 'CI high'
		}
	},
	CircadianFunctionIndex: {
		keys: { CFI: STAT_LABELS.CFI, IS: STAT_LABELS.IS, IV: STAT_LABELS.IV, RA: STAT_LABELS.RA }
	},
	CollectColumns: {
		special: [
			{
				re: /^col_(\d+)$/,
				label: (m, ctx) => `Collected: ${ctx.colName(Number(m[1])) ?? m[1]}`,
				// Seeded as "<input name>_<node id>"; the input may have been renamed since.
				auto: (name, m, ctx) => name.endsWith(`_${ctx.ownerId}`)
			}
		]
	},
	ColumnFunctions: { keys: { result: 'Row-wise result' } },
	Correlation: {
		keys: {
			var_i: 'Variable 1',
			var_j: 'Variable 2',
			r: 'Correlation (r)',
			pvalue: 'p-value',
			padj: 'Holm-adjusted p-value',
			n: 'n',
			ciLow: 'CI low',
			ciHigh: 'CI high',
			significant: 'Significant (1 = yes, Holm-adjusted)'
		}
	},
	Cosinor: {
		keys: {
			cosinorx: fit('Cosinor fit'),
			period: (ctx) => `Period (${fitUnit(ctx)})`,
			amplitude: (ctx) => (multiHarmonic(ctx) ? 'Overall amplitude' : 'Amplitude'),
			acrophase: (ctx) =>
				fitPhaseLabel(multiHarmonic(ctx) ? 'Orthophase, overall peak' : 'Acrophase', ctx),
			bathyphase: (ctx) =>
				fitPhaseLabel(multiHarmonic(ctx) ? 'Bathyphase, overall trough' : 'Bathyphase', ctx),
			amplitude_h1: 'H1 amplitude',
			acrophase_h1: (ctx) => fitPhaseLabel('H1 acrophase', ctx),
			bathyphase_h1: (ctx) => fitPhaseLabel('H1 bathyphase', ctx),
			// The confidence intervals are harmonic 1's.
			amplitude_ciLow: (ctx) => `${multiHarmonic(ctx) ? 'H1 amplitude' : 'Amplitude'} CI low`,
			amplitude_ciHigh: (ctx) => `${multiHarmonic(ctx) ? 'H1 amplitude' : 'Amplitude'} CI high`,
			acrophase_ciLow: (ctx) =>
				fitPhaseLabel(`${multiHarmonic(ctx) ? 'H1 acrophase' : 'Acrophase'} CI low`, ctx),
			acrophase_ciHigh: (ctx) =>
				fitPhaseLabel(`${multiHarmonic(ctx) ? 'H1 acrophase' : 'Acrophase'} CI high`, ctx),
			// Acrophase minus the reference time, both in the fit's x units.
			phase_angle: (ctx) => `Phase angle (${fitUnit(ctx)})`,
			// sqrt(SS/(n - p)) in fixed-period mode, sqrt(SS/n) in free mode (FIT-15).
			rmse: (ctx) => (ctx?.args?.useFixedPeriod ? RESIDUAL_SE : STAT_LABELS.rmse),
			// The AR(1) error model (fixed period, ar1Errors on).
			ar1_phi: 'AR(1) phi',
			ar1_phi_se: 'AR(1) phi SE',
			loglik: 'Log-likelihood',
			aic: 'AIC'
		},
		perInput: [
			{ prefix: 'cosinory_', label: 'Cosinor fit', autoPrefixes: ['cosinor_'] },
			{ prefix: 'resid_', label: 'Residuals' }
		],
		// Curves 2..Ncurves of a free-period fit (`amplitude_c2`, ...), labelled like Moving
		// analysis's per-curve stats ("C2 amplitude").
		special: [
			{
				re: /^(period|amplitude|acrophase|bathyphase)_c(\d+)$/,
				label: (m, ctx) =>
					m[1] === 'period'
						? `C${m[2]} period (${fitUnit(ctx)})`
						: m[1] === 'amplitude'
							? `C${m[2]} amplitude`
							: fitPhaseLabel(`C${m[2]} ${m[1]}`, ctx)
			}
		]
	},
	CrossCorrelation: {
		keys: {
			lag: 'Lag (samples)',
			correlation: 'Correlation (r)',
			pvalue: 'p-value',
			peakLag: 'Peak lag (samples)',
			peakR: 'Peak r'
		}
	},
	Crossing: {
		keys: { breach: 'Rule met (1 = yes)', crossing: 'Crossing at', count: 'Crossing count' }
	},
	DescribeData: {
		keys: {
			variable: 'Variable',
			n: 'n',
			mean: 'Mean',
			median: 'Median',
			sd: 'SD',
			sem: 'SEM',
			ciLow: 'Mean 95% CI low',
			ciHigh: 'Mean 95% CI high',
			min: 'Minimum',
			max: 'Maximum',
			range: 'Range',
			q1: 'Q1 (25th percentile)',
			q3: 'Q3 (75th percentile)',
			iqr: 'IQR',
			skewness: 'Skewness',
			kurtosis: 'Kurtosis'
		}
	},
	DoubleLogistic: {
		keys: { dlogx: fit('Double logistic fit') },
		perInput: [
			{ prefix: 'dlogy_', label: 'Double logistic fit', autoPrefixes: ['dlog_'] },
			{ prefix: 'resid_', label: 'Residuals' }
		]
	},
	FDRCorrection: { keys: { padj: 'Adjusted p-value', reject: 'Rejected (1 = yes)' } },
	MarkNonWear: {
		keys: { nwday: 'Day' },
		perInput: [
			{ prefix: 'nwclean_', label: 'Without non-wear', autoPrefixes: ['clean_'] },
			{ prefix: 'nwwear_', label: 'Worn (1) or non-wear (0)', autoPrefixes: ['wear_'] },
			{ prefix: 'nwdata_', label: 'Hours of data per day', autoPrefixes: ['dayhours_'] },
			{ prefix: 'nwworn_', label: 'Hours worn per day', autoPrefixes: ['dayworn_'] },
			{ prefix: 'nwoff_', label: 'Hours of non-wear per day', autoPrefixes: ['daynonwear_'] },
			{ prefix: 'nwpct_', label: 'Percent worn per day', autoPrefixes: ['daypctworn_'] }
		]
	},
	FitFunction: {
		keys: {
			fitx: fit('Fit'),
			period: (ctx) => `Period (${fitUnit(ctx)})`,
			amplitude: (ctx) => (fitMultiHarmonic(ctx) ? 'Overall amplitude' : 'Amplitude'),
			acrophase: (ctx) =>
				fitPhaseLabel(fitMultiHarmonic(ctx) ? 'Orthophase, overall peak' : 'Acrophase', ctx),
			amplitude_h1: 'H1 amplitude',
			acrophase_h1: (ctx) => fitPhaseLabel('H1 acrophase', ctx),
			onset: (ctx) => fitPhaseLabel('Onset', ctx),
			offset: (ctx) => fitPhaseLabel('Offset', ctx),
			// Double-logistic rates, per unit of x.
			// The rectangular wave's M is a midline (FIT-16) and the double logistic's a baseline
			// (rest level); the fixed-period cosinor's `rmse` is the residual SE (FIT-15). Fixed
			// period is this node's default.
			mesor: (ctx) =>
				ctx?.args?.model === 'rectangular'
					? MIDLINE
					: ctx?.args?.model === 'doublelogistic'
						? BASELINE
						: STAT_LABELS.mesor,
			rmse: (ctx) =>
				(ctx?.args?.model ?? 'cosinor') === 'cosinor' && (ctx?.args?.useFixedPeriod ?? true)
					? RESIDUAL_SE
					: STAT_LABELS.rmse,
			rmse_n: STAT_LABELS.rmse_n,
			k1: (ctx) => `Rise rate k1 (1/${fitUnit(ctx) === 'h' ? 'h' : 'x unit'})`,
			k2: (ctx) => `Fall rate k2 (1/${fitUnit(ctx) === 'h' ? 'h' : 'x unit'})`
		},
		perInput: [
			{ prefix: 'fity_', label: 'Fit', autoPrefixes: ['fit_'] },
			{ prefix: 'resid_', label: 'Residuals' },
			{ prefix: 'permstats_', label: 'Permutation statistics' }
		],
		// Curves 2..Ncurves of a free-period cosinor (`amplitude_c2`, ...), as on Cosinor.
		special: [
			{
				re: /^(period|amplitude|acrophase)_c(\d+)$/,
				label: (m, ctx) =>
					m[1] === 'period'
						? `C${m[2]} period (${fitUnit(ctx)})`
						: m[1] === 'amplitude'
							? `C${m[2]} amplitude`
							: fitPhaseLabel(`C${m[2]} acrophase`, ctx)
			}
		]
	},
	FormulaColumn: { keys: { result: 'Formula result' } },
	GroupComparison: {
		keys: {
			statistic: (ctx) => {
				const s = GROUP_STAT[ctx?.args?.method];
				return s ? `Test statistic (${s})` : 'Test statistic';
			},
			pvalue: 'p-value',
			effectSize: (ctx) => GROUP_EFFECT[ctx?.args?.method] ?? 'Effect size'
		}
	},
	Interpolate: {
		keys: { interpx: 'Interpolated: x' },
		perInput: [{ prefix: 'interpy_', label: 'Interpolated', autoPrefixes: ['interp_'] }]
	},
	// Join Data names a value column after its input (the A column's name for a pair), with
	// "(A)" / "(B)" and a number only where two would read the same (utils/joinPairing.js).
	// The pairs are the ones the node baked (`_resolvedPairs`), so the label always describes
	// the data the column holds.
	JoinData: {
		keys: { jointime: 'Time', source: 'Source' },
		special: [
			{
				re: /^joined_(\d+)$/,
				label: (m, ctx) => {
					const nameOf = (id) => ctx?.colName?.(id) ?? String(id);
					// One plan per node, not per output: a namer's ctx memoizes it (`once`).
					const plan = () =>
						new Map(
							joinPlan(ctx?.args ?? {}, nameOf, { useBaked: true }).outputs.map((o) => [
								o.key,
								o.label
							])
						);
					const labels = ctx?.once ? ctx.once('joinLabels', plan) : plan();
					return labels.get(m[0]) ?? nameOf(Number(m[1]));
				}
			}
		]
	},
	LogisticRegression: {
		keys: {
			term: 'Term',
			coef: 'Coefficient',
			se: 'Standard error',
			z: 'Wald z',
			pvalue: 'p-value',
			oddsRatio: 'Odds ratio',
			ciLow: 'CI low',
			ciHigh: 'CI high',
			outcome: 'Outcome',
			eta: 'Linear predictor (η)',
			fitted: 'Fitted probability'
		}
	},
	LongToWide: {
		keys: { time: 'Time' },
		special: [{ re: /^value_(.*)$/s, label: (m) => `Value: ${m[1] === '' ? '(blank)' : m[1]}` }]
	},
	// xUnits: the stats of a number x are in its own numbers (inXUnits).
	MovingAnalysis: { keys: { movex: 'Window time' }, perInputStat: true, xUnits: true },
	NonparametricRA: {
		keys: { npcrax: (ctx) => phaseLabel('Average day: time', ctx) },
		perInput: [{ prefix: 'npcray_', label: 'Average day', autoPrefixes: ['npcra_'] }]
	},
	NormalityTest: {
		keys: {
			variable: 'Variable',
			statistic: 'Test statistic',
			pvalue: 'p-value',
			n: 'n',
			normal: 'Normality not rejected (1 = yes)'
		}
	},
	PopulationCosinor: {
		keys: {
			k: 'Individuals (k)',
			mesor: 'Population MESOR',
			mesor_ciLow: 'MESOR CI low',
			mesor_ciHigh: 'MESOR CI high',
			amplitude: 'Population amplitude',
			amplitude_ciLow: 'Amplitude CI low',
			amplitude_ciHigh: 'Amplitude CI high',
			acrophase: populationAcrophase('Population acrophase'),
			acrophase_ciLow: populationAcrophase('Acrophase CI low'),
			acrophase_ciHigh: populationAcrophase('Acrophase CI high'),
			F: 'Zero-amplitude F',
			df1: 'F numerator df',
			df2: 'F denominator df',
			pvalue: 'Zero-amplitude p-value'
		}
	},
	Prewhitening: {
		keys: { n_components: 'Components found', mesor: STAT_LABELS.mesor },
		perInput: [
			{ prefix: 'prewhitenfit_', label: 'Prewhitening model', autoPrefixes: ['prewhitened_'] },
			{ prefix: 'resid_', label: 'Residuals' }
		],
		// One port set per component (`period_c1`, ...), periods and phases in the fit's x units.
		special: [
			{
				re: /^(period|amplitude|acrophase|power|fap)_c(\d+)$/,
				label: (m, ctx) =>
					({
						period: `C${m[2]} period (${fitUnit(ctx)})`,
						amplitude: `C${m[2]} amplitude`,
						acrophase: fitPhaseLabel(`C${m[2]} acrophase`, ctx),
						power: `C${m[2]} power`,
						fap: `C${m[2]} p-value`
					})[m[1]]
			}
		]
	},
	Random: { keys: { result: 'Random values' } },
	RayleighTest: {
		keys: {
			R: 'Mean vector length (R)',
			z: 'Rayleigh z',
			pvalue: 'Rayleigh p-value',
			F: 'Watson-Williams F',
			ww_pvalue: 'Watson-Williams p-value',
			acrophase: rayleighAcrophase
		}
	},
	RectangularWave: {
		keys: { rectwavex: fit('Rectangular wave fit') },
		perInput: [
			{ prefix: 'rectwavey_', label: 'Rectangular wave fit', autoPrefixes: ['rectwave_'] },
			{ prefix: 'resid_', label: 'Residuals' }
		]
	},
	RhythmicityAnalysis: {
		keys: {
			rhythmicityx: (ctx) => {
				const a = ctx?.args?.analysis;
				return a === 'correlogram' ? 'Lag (h)' : 'Period (h)';
			}
		},
		perInput: [
			{
				prefix: 'rhythmicityy_',
				label: (ctx) =>
					({ periodogram: 'Power', fft: 'Magnitude', correlogram: 'Correlation (r)' })[
						ctx?.args?.analysis
					] ?? 'Result'
			}
		],
		perInputStat: true,
		// A session saved before v84.1 may hold the collected-mode `rhythmicityy_<y>` column under
		// a standalone `<y>_<primary>` key (RhythmicityAnalysis foldCollectedOutputs renames the
		// key, not the column): its seeded name is still auto-generated, so it shows the label.
		perInputStatAutoPrefixes: ['rhythmicityy_'],
		statPrefix: 'stat_',
		xUnits: true
	},
	SequenceColumn: { keys: { result: 'Sequence' } },
	SimulatedData: { keys: { time: 'Time', values: 'Values' } },
	SmoothedData: {
		keys: { smoothedx: 'Smoothed: x' },
		perInput: [
			{ prefix: 'smoothedy_', label: 'Smoothed', autoPrefixes: ['smooth_'] },
			{ prefix: 'resid_', label: 'Residuals' }
		]
	},
	// Sort names its column "<input> sorted" (SORT_SUFFIX).
	Sort: { perInput: [{ prefix: 'sortedy_', label: 'Sorted' }] },
	Split: {
		special: [
			{
				re: /^(\d+)_(\d+)$/,
				label: (m, ctx) => `Segment ${m[2]}: ${ctx.colName(Number(m[1])) ?? m[1]}`,
				auto: (name, m) => name.endsWith(`_split${m[2]}`)
			}
		]
	},
	StoredValueGroup: {
		keys: { category: 'Category', value: 'Value' },
		special: [
			{
				re: /^group_(.+)$/,
				label: (m, ctx) => {
					const g = (ctx?.args?.groups ?? []).find((x) => String(x?.id) === m[1]);
					return g?.name ? String(g.name) : 'Group';
				},
				auto: (name, m, ctx) => {
					const g = (ctx?.args?.groups ?? []).find((x) => String(x?.id) === m[1]);
					return name === `${g?.name || 'group'}_${ctx.ownerId}`;
				}
			}
		]
	},
	SurrogateTest: { keys: { pvalue: 'Surrogate p-value', observed: 'Observed statistic' } },
	Threshold: { keys: { binary: 'Above threshold (1 = yes)' } },
	TrendFit: {
		keys: { trendx: 'Trend: x' },
		perInput: [
			{ prefix: 'trendy_', label: 'Trend', autoPrefixes: ['trend_'] },
			{ prefix: 'resid_', label: 'Residuals' },
			{ prefix: 'permstats_', label: 'Permutation statistics' }
		],
		special: [
			{
				re: /^coef_(.+)$/,
				label: (m) => statLabel(m[1]) ?? `Coefficient ${m[1]}`
			}
		]
	},
	WideToLong: { keys: { time: 'Time', category: 'Category', value: 'Value' } }
};

// Sort's auto-name shape for its per-input outputs.
const SORT_SUFFIX = ' sorted';

/**
 * Plot metric output labels (Periodogram / FFT / Correlogram / Q-Q). The actogram's per-rule
 * outputs are labelled by its own def (plotMetricDefs.js `labelFor`), which the runtime
 * resolver prefers whenever it returns something other than the raw key.
 */
export const PLOT_OUTPUT_LABELS = {
	periodogram: {
		peak_period: STAT_LABELS.peak_period,
		peak_power: STAT_LABELS.peak_power,
		peak_pvalue: STAT_LABELS.peak_pvalue
	},
	fft: {
		peak_period: STAT_LABELS.peak_period,
		peak_frequency: STAT_LABELS.peak_frequency,
		peak_magnitude: STAT_LABELS.peak_magnitude,
		fisher_period: STAT_LABELS.fisher_period,
		fisher_g: STAT_LABELS.fisher_g,
		fisher_m: STAT_LABELS.fisher_m,
		fisher_p: STAT_LABELS.fisher_p,
		red_lag1: STAT_LABELS.red_lag1,
		red_p: STAT_LABELS.red_p
	},
	correlogram: {
		peak_lag: STAT_LABELS.peak_lag,
		peak_correlation: STAT_LABELS.peak_correlation,
		rhythmicity_index: STAT_LABELS.rhythmicity_index
	},
	qqplot: { qq_r: 'Q-Q correlation (r)', qq_n: 'n' }
};

// ---------------------------------------------------------------------------------------------
// Resolution.
// ---------------------------------------------------------------------------------------------

const call = (v, ctx) => (typeof v === 'function' ? v(ctx) : v);
const inputName = (ctx, id) => ctx?.colName?.(id) ?? String(id);

/**
 * Match `key` against a node's table. Returns { label, auto(name) } or null when the node or
 * key is not covered (callers then keep the column's own name, so nothing regresses).
 */
function matchOutput(nodeType, key, ctx) {
	const spec = NODE_OUTPUT_LABELS[nodeType];
	if (!spec || typeof key !== 'string') return null;
	// The unit words of the node's own labels, never of an input name appended to them.
	const unit = (label) => (spec.xUnits ? inXUnits(label, ctx) : label);
	// A node with a phase reference names its default one ("h after start").
	const startNamed =
		PHASE_REFERENCE_FOLDING.has(nodeType) ||
		(PHASE_REFERENCE_FITS.has(nodeType) && fitUnit(ctx) === 'h');
	const stat = (name) => statLabel(name, ctx?.args, { startNamed });
	const ownerId = ctx?.ownerId;
	// The shapes a constructor / sync helper gives an output column on creation.
	const seeded = (name) =>
		name === key ||
		name === `${key}_${ownerId}` ||
		(key.startsWith('stat_') && name === `${key.slice(5)}_${ownerId}`);

	if (spec.keys && Object.hasOwn(spec.keys, key)) {
		return { label: unit(call(spec.keys[key], ctx)), auto: seeded };
	}
	for (const pi of spec.perInput ?? []) {
		if (!key.startsWith(pi.prefix)) continue;
		const rest = key.slice(pi.prefix.length);
		if (!/^\d+$/.test(rest)) continue;
		const id = Number(rest);
		const prefixes = [pi.prefix, ...(pi.autoPrefixes ?? [])];
		return {
			label: `${call(pi.label, ctx)}: ${inputName(ctx, id)}`,
			auto: (name) =>
				seeded(name) ||
				prefixes.some((p) => name.startsWith(p)) ||
				(nodeType === 'Sort' && name.endsWith(SORT_SUFFIX))
		};
	}
	if (spec.statPrefix && key.startsWith(spec.statPrefix)) {
		const label = unit(stat(key.slice(spec.statPrefix.length)));
		if (label) return { label, auto: seeded };
	}
	if (spec.perInputStat) {
		const m = /^(\d+)_(.+)$/.exec(key);
		if (m) {
			const label = unit(stat(m[2]));
			if (label) {
				return {
					label: `${label}: ${inputName(ctx, Number(m[1]))}`,
					auto: (name) =>
						seeded(name) ||
						name.endsWith(`_${m[2]}`) ||
						(spec.perInputStatAutoPrefixes ?? []).some((p) => name.startsWith(p))
				};
			}
		}
	}
	for (const sp of spec.special ?? []) {
		const m = sp.re.exec(key);
		if (!m) continue;
		return {
			label: sp.label(m, ctx),
			auto: (name) => seeded(name) || (sp.auto ? !!sp.auto(name, m, ctx) : false)
		};
	}
	// Shared statistics (r2, rmse, pvalue, period, …) on any covered node.
	const common = unit(stat(key));
	if (common) return { label: common, auto: seeded };
	return null;
}

/**
 * The display label for output `key` of a table-process of type `nodeType`, or null when the
 * pair is not covered.
 * @param {string} nodeType  the TableProcess name (registry key), e.g. 'Cosinor'
 * @param {string} key       the `args.out` key, e.g. 'cosinory_66'
 * @param {{args?:object, ownerId?:number|string, colName?:(id:number)=>string|null, colType?:(id:number)=>string|null}} [ctx]
 */
export function outputLabel(nodeType, key, ctx = {}) {
	return matchOutput(nodeType, key, ctx)?.label ?? null;
}

/**
 * True when `name` is still the auto-generated name of output `key`, so the display label may
 * stand in for it. A name a person typed is never auto: the user's rename wins.
 */
export function isAutoOutputName(nodeType, key, name, ctx = {}) {
	if (typeof name !== 'string') return false;
	const m = matchOutput(nodeType, key, ctx);
	return m ? m.auto(name) : false;
}

/** Display label for a plot metric key ('peak_period' on a periodogram), or null. */
export function plotOutputLabel(plotType, key) {
	const t = PLOT_OUTPUT_LABELS[plotType];
	return t && Object.hasOwn(t, key) ? t[key] : null;
}

/**
 * The name a column should SHOW: its own name if a person chose it, else the derived label.
 * @param {string} name          the column's current name
 * @param {string|null} label    the derived label (null = not covered)
 * @param {boolean} isAuto       whether `name` is the auto-generated one
 */
export function preferLabel(name, label, isAuto) {
	if (!label) return name;
	return isAuto ? label : name;
}

// ---------------------------------------------------------------------------------------------
// Column namer: which node output is this column, and what should it show?
//
//   - a name someone chose (renamed on the canvas, in the Data panel, in a table header, or
//     written by a demo generator) always wins, shown exactly as typed;
//   - an auto-generated name (`cosinory_66_5`, `rsquared_5`, `resid_A1`) is replaced by the
//     node's label ("Cosinor fit: A1", "R²", "Residuals: A1");
//   - anything not covered keeps its own name, so an unlabelled node never regresses.
//
// DISPLAY ONLY: Column.name, the out keys, the column ids and the saved session are untouched.
// ---------------------------------------------------------------------------------------------

// Input names are themselves display-resolved ("Residuals: Binned: A1"); cap the chain so a
// malformed (cyclic) graph cannot recurse forever.
const MAX_NAME_DEPTH = 4;

// The args of a node that hold a LIST of its input columns (yIN, xsIN, colIds, valueColIds,
// aValuesIN): inputs in one list are told apart by name in the node's labels.
const INPUT_LIST_FIELD = /(IN|Ids)$/;

/**
 * Map colId -> { kind: 'tableprocess' | 'plot', owner, key } for every node output column.
 * @param {{tableProcesses?:any[], plots?:any[]}} state  the core (or a core-shaped object)
 */
export function buildColumnOwnerIndex(state) {
	const index = new Map();
	for (const tp of state?.tableProcesses ?? []) {
		for (const [key, colId] of Object.entries(tp?.args?.out ?? {})) {
			if (typeof colId !== 'number' || colId < 0 || index.has(colId)) continue;
			index.set(colId, { kind: 'tableprocess', owner: tp, key });
		}
	}
	for (const plot of state?.plots ?? []) {
		for (const [key, colId] of Object.entries(plot?.metricOut ?? {})) {
			if (typeof colId !== 'number' || colId < 0 || index.has(colId)) continue;
			index.set(colId, { kind: 'plot', owner: plot, key });
		}
	}
	return index;
}

/**
 * Label + auto-name verdict for a plot metric output. The actogram's def labels its rule ports
 * itself (`Onsets τ (h)`), so a def label that differs from the raw key is preferred.
 */
function plotMetricDisplay(plot, key, name) {
	const defLabel = plotMetricLabel(plot, key);
	const label = defLabel && defLabel !== key ? defLabel : plotOutputLabel(plot?.type, key);
	if (!label) return null;
	const auto =
		name === key || name === plotMetricColumnName(plot, key) || name === `${key}_${plot?.id}`;
	return { label, auto };
}

/**
 * A resolver `(col) => displayName` over one snapshot of the session's node outputs.
 *
 * A namer is a SNAPSHOT: it indexes every output once and memoizes every answer, so labelling
 * all n columns of a session costs O(n), not O(n^2) (exemplar sessions with a few thousand
 * columns took minutes to load: every label scanned `data` for its column and re-resolved
 * every other input of its node to keep input names distinct). The memo is only right while
 * nothing it read changes, so build one per evaluation (a `$derived`, one compute, one export)
 * and drop it; never keep one across edits. The live app shares one through
 * core/columnNameTable.svelte.js, which rebuilds it whenever anything it read changes.
 *
 * @param {{data?:any[], tableProcesses?:any[], plots?:any[]}} state
 * @param {{byId?:(id:number)=>any}} [options]
 *   byId: an O(1) column lookup to use instead of the namer's own index of `state.data` (the
 *   live core passes Column.svelte's getColumnById).
 */
export function createColumnNamer(state, { byId: lookup } = {}) {
	const index = buildColumnOwnerIndex(state);
	// id -> column, built on the first lookup (one pass over the list; a namer that only names
	// columns it is handed never reads the list).
	let idIndex = null;
	const byId =
		typeof lookup === 'function'
			? (id) => lookup(id) ?? null
			: (id) => {
					if (idIndex === null) {
						idIndex = new Map();
						for (const c of state?.data ?? []) {
							if (c != null && !idIndex.has(c.id)) idIndex.set(c.id, c);
						}
					}
					return idIndex.get(id) ?? null;
				};

	// Memos, all keyed by the owning object (column or node) and the name depth. `frozen`: the
	// memos are read-only (see namer.freeze).
	let frozen = false;
	const names = new Map(); // col.id -> [{ col, value }] by depth
	const contexts = new Map(); // tp -> [ctx] by depth
	const lists = new Map(); // tp -> Map(`${field}|${depth}` -> { at: Map(id -> index), names })
	const matches = new Map(); // tp -> Map(`${depth}|${key}` -> matchOutput result)

	/**
	 * The name an input shows in its node's per-input labels: its display name, made distinct
	 * from the other columns of the same input list ("Residuals: activity" and "Residuals:
	 * activity (2)" when two inputs share a name), by core/uniqueNames.js, the rule the nodes
	 * that write input names as data follow (bakeInputLabels). The distinct names of a list are
	 * worked out once per namer, not once per label.
	 */
	const inputName = (tp, id, depth) => {
		const c = byId(id);
		if (!c) return null;
		const args = tp?.args ?? {};
		// Only the input-list fields are read, so a node's other args are not dependencies.
		for (const field of Object.keys(args)) {
			if (!INPUT_LIST_FIELD.test(field)) continue;
			const entry = distinctList(tp, field, args[field], depth);
			const at = entry?.at.get(id);
			if (at !== undefined) return entry.names[at];
		}
		return resolve(c, depth + 1);
	};

	// { at: id -> first index, names: the list's distinct display names }, or null when the
	// field is not a list of two or more.
	function distinctList(tp, field, list, depth) {
		if (!Array.isArray(list) || list.length < 2) return null;
		const memoKey = `${field}|${depth}`;
		const hit = lists.get(tp)?.get(memoKey);
		if (hit && hit.list === list) return hit;
		const at = new Map();
		const shown = list.map((other, i) => {
			if (typeof other === 'number' && !at.has(other)) at.set(other, i);
			const oc = typeof other === 'number' ? byId(other) : null;
			return oc ? resolve(oc, depth + 1) : `\u0000${i}`;
		});
		const entry = { list, at, names: uniqueNames(shown) };
		if (!frozen) {
			if (!lists.has(tp)) lists.set(tp, new Map());
			lists.get(tp).set(memoKey, entry);
		}
		return entry;
	}

	const outputCtx = (tp, depth) => {
		const hit = contexts.get(tp)?.[depth];
		if (hit) return hit;
		const memo = new Map();
		const ctx = {
			args: tp?.args ?? {},
			ownerId: tp?.id,
			colName: (id) => inputName(tp, id, depth),
			colType: (id) => byId(id)?.type ?? null,
			// A per-node value a label function works out once per namer (Join Data's plan).
			once: (key, fn) => {
				if (memo.has(key)) return memo.get(key);
				const v = fn();
				if (!frozen) memo.set(key, v);
				return v;
			}
		};
		if (!frozen) {
			if (!contexts.has(tp)) contexts.set(tp, []);
			contexts.get(tp)[depth] = ctx;
		}
		return ctx;
	};

	// matchOutput for a node's output key, once per namer.
	const match = (tp, key, depth) => {
		const memoKey = `${depth}|${key}`;
		const per = matches.get(tp);
		if (per?.has(memoKey)) return per.get(memoKey);
		const m = matchOutput(tp?.name, key, outputCtx(tp, depth));
		if (!frozen) {
			if (!per) matches.set(tp, new Map([[memoKey, m]]));
			else per.set(memoKey, m);
		}
		return m;
	};

	function compute(col, depth) {
		const name = col.name ?? '';
		const hit = index.get(col.id);
		if (!hit) return name;
		if (hit.kind === 'plot') {
			const r = plotMetricDisplay(hit.owner, hit.key, name);
			return r ? preferLabel(name, r.label, r.auto) : name;
		}
		const m = match(hit.owner, hit.key, depth);
		return m ? preferLabel(name, m.label, m.auto(name)) : name;
	}

	function resolve(col, depth = 0) {
		if (!col || depth > MAX_NAME_DEPTH) return col?.name ?? '';
		const slot = names.get(col.id)?.[depth];
		// The memo answers for this very column object (a stand-in with the same id is not it).
		if (slot && slot.col === col) return slot.value;
		const value = compute(col, depth);
		if (!frozen) {
			if (!names.has(col.id)) names.set(col.id, []);
			names.get(col.id)[depth] = { col, value };
		}
		return value;
	}

	const namer = (col) => resolve(col, 0);
	/** The label for a table-process output key, regardless of any column's current name. */
	namer.outputLabel = (tp, key) => match(tp, key, 0)?.label ?? null;
	/**
	 * When `text` is this column's display label (independent of its current name), the seeded
	 * auto name to store instead, else null. Rename handlers use it so that typing the label back
	 * (Escape after an edit, or committing it unchanged) does not freeze the label as a typed
	 * name: the label then keeps following its inputs.
	 */
	namer.autoNameFor = (col, text) => {
		const hit = col ? index.get(col.id) : null;
		if (!hit || typeof text !== 'string') return null;
		const t = text.trim();
		if (hit.kind === 'plot') {
			const r = plotMetricDisplay(hit.owner, hit.key, '');
			return r && r.label === t ? plotMetricColumnName(hit.owner, hit.key) : null;
		}
		const label = namer.outputLabel(hit.owner, hit.key);
		return label && label === t ? `${hit.key}_${hit.owner?.id}` : null;
	};
	namer.byId = (id) => {
		const c = byId(id);
		return c ? resolve(c, 0) : '';
	};
	/**
	 * Stop memoizing: what is in the memos stays and is answered, anything else is worked out
	 * afresh on every call. For a namer shared by many readers (core/columnNameTable.svelte.js):
	 * it fills its memos inside one tracked evaluation, so every memoized answer's inputs are
	 * that evaluation's dependencies; an answer memoized later, inside one reader, would hide
	 * its inputs from the others.
	 */
	namer.freeze = () => {
		frozen = true;
		return namer;
	};
	return namer;
}
