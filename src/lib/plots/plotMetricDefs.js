// @ts-nocheck
// The DEFINITIONS of the plots' metric output ports (Periodogram, FFT, Correlogram, Q-Q,
// Actogram, and a Table showing a node's results): which keys a plot carries, what each port is called, what each column is named,
// what the manifest says, and how a series' values are read. Pure data and duck-typed reads,
// with NO imports, so the workflow graph (ProcessNode.svelte.js, which core.svelte.js
// imports), the node manifest and the MCP schema generator can all use it without an import
// cycle. The runtime half (column sync, writes, the component hook) is
// plotMetricOutputs.svelte.js, which re-exports everything here.

// ---------------------------------------------------------------------------
// Actogram marker rules (plan docs/plans/2026-09-30-actogram-marker-rules-and-outputs.md,
// Phase B). Eight keys per rule, keyed on the rule's persisted ID, never its name, so a
// rename relabels the ports and renames the columns without re-minting either (a key that
// left `plotMetricKeys` would have its column deleted by syncPlotMetricColumns, and a new
// key gets a fresh column id, which would strand every downstream wire).
// ---------------------------------------------------------------------------

/** The per-rule output suffixes, in port order. */
export const RULE_OUTPUT_SUFFIXES = Object.freeze([
	'tau',
	'tau_se',
	'tau_lo',
	'tau_hi',
	'phi',
	'r2',
	'rmse',
	'n'
]);
const RULE_KEY = /^(r\d+)_(tau_se|tau_lo|tau_hi|tau|phi|r2|rmse|n)$/;

/** `{ ruleId, stat }` for an actogram rule output key ('r3_phi'), or null. */
export function parseRuleOutputKey(key) {
	const m = typeof key === 'string' ? RULE_KEY.exec(key) : null;
	return m ? { ruleId: m[1], stat: m[2] } : null;
}

// What a user reads on the port. Units are hours for tau, phi and RMSE. The rule summary
// table (MarkerRuleBlock.svelte) labels its cells with these same strings.
export const RULE_STAT_LABEL = Object.freeze({
	tau: 'τ (h)',
	tau_se: 'τ SE (h)',
	tau_lo: 'τ 95% CI low (h)',
	tau_hi: 'τ 95% CI high (h)',
	phi: 'φ (h)',
	r2: 'R²',
	rmse: 'RMSE (h)',
	n: 'n'
});

/**
 * The eight values one block (a rule instance, or the own block a series detached from the
 * rule, which carries `fromRule`) contributes to its rule's columns. Reads what the block
 * already computes to draw its line; the harmonic check is its own cached $derived
 * (Decision 2b), recomputed only when the fitted slope's value or the series data change.
 *
 *   tau   the harmonic-check pick, `harmonicCheck.strongest.peakPeriod`; the UI's "τ (h)" readouts show
 *         this value with the line's slope beside it (tauReadout in markerRules.svelte.js)
 *   tau_se, tau_lo, tau_hi
 *         the standard error and 95% confidence interval of tau: the interval of the line's
 *         fitted slope (lineFit.js slopeInterval, the onset regression of the analysis book's
 *         Ch 5) scaled by tau / slope, which is 1, 1/2 or 2 as the harmonic check keeps the
 *         slope or picks tau/2 or 2 tau, so the interval always describes the reported tau.
 *         NaN when tau is fixed (no estimate) or the fit has no residual degrees of freedom
 *   phi   `estimatedPhase.phase`: hours after the row start at the reference day
 *   r2    R² of the line as drawn against the fitted markers
 *   rmse  RMSE of the same, in hours
 *   n     markers that entered the fit (`fitPoints.xs.length`)
 *
 * No valid line (no markers and nothing fixed, one marker with both parameters free, no
 * data): tau, phi, r2 and rmse are NaN, the `?? NaN` rule of every other def. r2 and rmse
 * are also NaN when the line has no markers to be compared with (a fixed line on a
 * line-only rule). n is always the count, 0 included, as the Q-Q plot's `qq_n` is reported
 * whether or not its r is defined. A series with no block for the rule: all five NaN.
 */
export function ruleOutputValues(block) {
	if (!block) {
		return {
			tau: NaN,
			tau_se: NaN,
			tau_lo: NaN,
			tau_hi: NaN,
			phi: NaN,
			r2: NaN,
			rmse: NaN,
			n: NaN
		};
	}
	const reg = block.linearRegression;
	const ok = reg != null && typeof reg === 'object';
	const n = block.fitPoints?.xs?.length;
	const tau = ok ? (block.harmonicCheck?.strongest?.peakPeriod ?? NaN) : NaN;
	// tau is the slope, half it or twice it (harmonicCheck.js): the same factor carries the
	// slope's interval over to tau.
	const k = ok && Number.isFinite(tau) && reg.slope ? tau / reg.slope : NaN;
	const scaled = (v) => (ok && Number.isFinite(v) ? v * k : NaN);
	return {
		tau,
		tau_se: scaled(reg?.tauSE),
		tau_lo: scaled(reg?.tauLo),
		tau_hi: scaled(reg?.tauHi),
		phi: ok ? (block.estimatedPhase?.phase ?? NaN) : NaN,
		r2: ok ? (reg.rSquared ?? NaN) : NaN,
		rmse: ok ? (reg.rmse ?? NaN) : NaN,
		n: Number.isFinite(n) ? n : NaN
	};
}

/** The block that fills rule `ruleId`'s cells for one series: its instance, else a detached copy. */
function ruleBlockFor(datum, ruleId) {
	return (
		datum?.ruleInstances?.find((i) => i.ruleId === ruleId) ??
		datum?.phaseMarkers?.find((m) => m.fromRule === ruleId) ??
		null
	);
}

const ruleOf = (inner, ruleId) => (inner?.markerRules ?? []).find((r) => r.id === ruleId) ?? null;

// ---------------------------------------------------------------------------
// Table in "Node results" mode (plan 2026-10-15 "fold Data View into Table", step 2). The
// node that publishes the result table DECLARES which of its columns are outputs
// (core/nodeResultTables `outputs`); the Table reads that declaration into its `outputDecl`
// ([{ key, type, label }], [] outside Node results, null while no mounted instance of the
// node publishes the table). Keys are the declared header names, never the headers seen, so
// a header that comes and goes cannot re-mint a column; and an UNKNOWN declaration (the node
// briefly unmounted, or gone) leaves the columns alone instead of reading as "no outputs".
// ---------------------------------------------------------------------------

/** A Table's declared outputs, or null while unknown. */
const tableOutputsOf = (inner) => (Array.isArray(inner?.outputDecl) ? inner.outputDecl : null);

/** One table column as an output column's data: numbers stay numbers, labels become text. */
function tableColumnData(rows, index, type) {
	if (index < 0) return [];
	return rows.map((r) => {
		const v = Array.isArray(r) ? r[index] : undefined;
		if (type === 'number') {
			if (typeof v === 'number') return v;
			return v == null || v === '' ? NaN : Number(v);
		}
		return v == null ? '' : String(v);
	});
}

// The FFT's significance ports read as what they carry (the keys stay short and stable).
const FFT_METRIC_LABELS = Object.freeze({
	fisher_p: 'Fisher p (all frequencies)',
	red_p: 'Red-noise p (this frequency)'
});

/**
 * Per-plot-type metric definitions. `statsFor(datum)` reads the same deriveds
 * the plot's stats panel shows (visiblePeak preferred, matching the display
 * and the legacy StoreValueButton getters).
 *
 * A def has EITHER static `keys` OR `keysFor(inner)`, for a type whose outputs follow its
 * state (the actogram: five per marker rule). Always read the key list through
 * `plotMetricKeys(plot)`. Optional hooks, each with a default:
 *   labelFor(inner, key)              the port's display text (default: the key)
 *   columnNameFor(inner, key, plotId) the column's name (default: `${key}_${plotId}`)
 *   manifest                          nodes.json / MCP output entries for a dynamic def
 *                                     (default: one entry per static key)
 *   keysKnown(inner)                  false while the keys cannot be known (they come from
 *                                     outside the plot): the columns are then left exactly
 *                                     as they are, never synced or written (default: true)
 *   columnsFor(plot)                  WHOLE columns instead of one value per series:
 *                                     `{ [key]: { data, type } }`, or null when there is
 *                                     nothing to write yet (replaces statsFor)
 *   portKind                          'column' for plain output ports; the default is a
 *                                     metric port (one value per series, drawn hollow)
 */
export const PLOT_METRIC_DEFS = {
	periodogram: {
		keys: ['peak_period', 'peak_power', 'peak_pvalue'],
		// The key stays `peak_pvalue` so existing wires and columns survive; the port reads
		// as what it now carries.
		labelFor(_inner, key) {
			return key === 'peak_pvalue' ? 'Peak p (family-wise)' : key;
		},
		statsFor(datum) {
			const p = datum?.visiblePeak ?? datum?.peak;
			// peak_pvalue is the chi-squared significance of the peak, FAMILY-WISE over the
			// folds the threshold line uses (Periodogram.svelte peakFamilywiseP), so it is below
			// alpha exactly when the peak crosses the drawn line. Until SPEC-6 it was the
			// uncorrected per-period p at the maximum. For Lomb-Scargle it is Baluev's (2008)
			// false-alarm probability over the visible band (periodogramPeak.js
			// lombScargleFamilywiseP); NaN for Enright (no analytic p). This supersedes the standalone Free-Running Period node, which was
			// a thin chi-squared periodogram wrapper.
			return {
				peak_period: p?.period ?? NaN,
				peak_power: p?.power ?? NaN,
				peak_pvalue: p?.pvalue ?? NaN
			};
		}
	},
	fft: {
		keys: [
			'peak_period',
			'peak_frequency',
			'peak_magnitude',
			'fisher_period',
			'fisher_g',
			'fisher_m',
			'fisher_p',
			'red_lag1',
			'red_p'
		],
		labelFor(_inner, key) {
			return FFT_METRIC_LABELS[key] ?? key;
		},
		statsFor(datum) {
			const p = datum?.visiblePeak ?? datum?.peak;
			// Fisher's g (utils/fftSignificance.js): the largest ordinate over ALL the record's
			// Fourier frequencies (its period may differ from the refined, shown-range peak above),
			// p family-wise over all m. red_*: the AR(1) background's lag-1 and the per-frequency
			// p of the largest ordinate in the shown range; NaN unless the background is red.
			const s = datum?.significance;
			const f = s?.ok ? s.fisher : null;
			const r = s?.ok ? s.red : null;
			return {
				peak_period: p?.period ?? NaN,
				peak_frequency: p?.frequency ?? NaN,
				peak_magnitude: p?.magnitude ?? NaN,
				fisher_period: f?.period ?? NaN,
				fisher_g: f?.g ?? NaN,
				fisher_m: f ? s.m : NaN,
				fisher_p: f?.p ?? NaN,
				red_lag1: r?.lag1 ?? NaN,
				red_p: r?.p ?? NaN
			};
		}
	},
	correlogram: {
		keys: ['peak_lag', 'peak_correlation', 'rhythmicity_index'],
		statsFor(datum) {
			const p = datum?.visiblePeak ?? datum?.peak;
			return {
				peak_lag: p?.lag ?? NaN,
				peak_correlation: p?.correlation ?? NaN,
				// Dowse's RI over the whole correlogram (utils/correlogram.js rhythmicityIndex);
				// blank with a min lag, which cuts off lag 0.
				rhythmicity_index: datum?.acfData?.rhythmicityIndex ?? NaN
			};
		}
	},
	qqplot: {
		keys: ['qq_r', 'qq_n'],
		statsFor(datum) {
			// datum.qq is the series' full Q-Q computation (utils/qq.js): r is the
			// probability-plot correlation on the plotted Blom-position pairs, n the
			// valid-value count. r is null when undefined (constant data / n < 3) —
			// NaN in the column, like the other defs' missing stats. Deliberately NO
			// p-value output: the Q-Q plot is descriptive, the NormalityTest node
			// owns W/p (and the sample-size policy guard watches pvalue outputs).
			const q = datum?.qq;
			return { qq_r: q?.r ?? NaN, qq_n: q?.n ?? NaN };
		}
	},
	actogram: {
		keysFor(inner) {
			return (inner?.markerRules ?? []).flatMap((r) =>
				RULE_OUTPUT_SUFFIXES.map((s) => `${r.id}_${s}`)
			);
		},
		labelFor(inner, key) {
			const k = parseRuleOutputKey(key);
			const rule = k && ruleOf(inner, k.ruleId);
			return rule ? `${rule.name} ${RULE_STAT_LABEL[k.stat]}` : key;
		},
		columnNameFor(inner, key, plotId) {
			const k = parseRuleOutputKey(key);
			const rule = k && ruleOf(inner, k.ruleId);
			if (!rule) return `${key}_${plotId}`;
			// Spaces become '_', as column names elsewhere ('Onsets_tau_0').
			return `${String(rule.name).trim().replace(/\s+/g, '_')}_${k.stat}_${plotId}`;
		},
		statsFor(datum) {
			const out = {};
			for (const r of datum?.parentPlot?.markerRules ?? []) {
				const v = ruleOutputValues(ruleBlockFor(datum, r.id));
				for (const s of RULE_OUTPUT_SUFFIXES) out[`${r.id}_${s}`] = v[s];
			}
			return out;
		},
		// One entry per suffix, standing for "one column per marker rule".
		manifest: RULE_OUTPUT_SUFFIXES.map((s) => ({
			name: `r*_${s}`,
			kind: 'column',
			cardinality: 'many',
			metric: true,
			dynamicSuffix: `_${s}`,
			per: 'marker rule'
		}))
	},
	// A Table showing a node's result table: one port per column the node declares (today the
	// permutations table's series, permutation and permuted_statistic). "View stats" tables
	// declare none, and plot-data and Columns Tables have none (outputDecl is []).
	tableplot: {
		keysFor(inner) {
			return (tableOutputsOf(inner) ?? []).map((o) => o.key);
		},
		keysKnown(inner) {
			return tableOutputsOf(inner) != null;
		},
		labelFor(inner, key) {
			return tableOutputsOf(inner)?.find((o) => o.key === key)?.label ?? key;
		},
		// Named by the result table, not the Table's title, so renaming the Table never leaves
		// a column carrying an old name: 'permutations_permuted_statistic_7'.
		columnNameFor(inner, key, plotId) {
			const table =
				typeof inner?.resultKey === 'string' && inner.resultKey ? inner.resultKey : 'result';
			return `${table}_${key}_${plotId}`;
		},
		columnsFor(plot) {
			const inner = plot?.plot;
			const decl = tableOutputsOf(inner);
			if (!decl) return null;
			if (decl.length === 0) return {};
			// The rows the Table shows: the node's live table, else its snapshot.
			const view = inner.view;
			const headers = Array.isArray(view?.headers) ? view.headers : [];
			if (headers.length === 0) return null;
			const rows = Array.isArray(view?.rows) ? view.rows : [];
			const out = {};
			for (const o of decl) {
				out[o.key] = { type: o.type, data: tableColumnData(rows, headers.indexOf(o.key), o.type) };
			}
			return out;
		},
		// Whole columns, not one value per series.
		portKind: 'column',
		// The engine (MCP drafts, exports) cannot make a node-results Table, so no entry.
		manifest: []
	}
};

/**
 * The metric output keys a plot carries now: a static def's `keys`, or a dynamic def's
 * `keysFor(plot.plot)`. The ONE place a key list is read (column sync, writes, node ports).
 */
export function plotMetricKeys(plot) {
	const def = PLOT_METRIC_DEFS[plot?.type];
	if (!def) return [];
	return typeof def.keysFor === 'function' ? def.keysFor(plot.plot) : def.keys;
}

/**
 * Whether a plot's output columns need its component computing when it is off screen (the
 * compute host's test). Every plot of a type with static keys does. A type whose keys come
 * from outside the plot (a node-results Table) only while its keys are known and it has
 * outputs to keep current, or old columns to remove.
 */
export function plotHasOutputs(plot) {
	const def = PLOT_METRIC_DEFS[plot?.type];
	if (!def) return false;
	if (typeof def.keysKnown !== 'function') return true;
	if (!def.keysKnown(plot.plot)) return false;
	return plotMetricKeys(plot).length > 0 || Object.keys(plot.metricOut ?? {}).length > 0;
}

/** Whether a plot type's output ports are metric ports (one value per series) or plain ones. */
export function plotOutputsAreMetric(type) {
	return PLOT_METRIC_DEFS[type]?.portKind !== 'column';
}

/** The node port's display text for one metric key (e.g. 'Onsets τ (h)'). */
export function plotMetricLabel(plot, key) {
	const def = PLOT_METRIC_DEFS[plot?.type];
	return typeof def?.labelFor === 'function' ? def.labelFor(plot.plot, key) : key;
}

/** The output column's name for one metric key. */
export function plotMetricColumnName(plot, key) {
	const def = PLOT_METRIC_DEFS[plot?.type];
	return typeof def?.columnNameFor === 'function'
		? def.columnNameFor(plot.plot, key, plot.id)
		: `${key}_${plot.id}`;
}

/**
 * The outputs a plot type declares, in the nodes.json port shape (shared by the node
 * manifest and the MCP schema so the two cannot disagree). Static keys are one column each;
 * a dynamic def lists its pattern entries.
 */
export function plotMetricManifestOutputs(type) {
	const def = PLOT_METRIC_DEFS[type];
	if (!def) return [];
	if (Array.isArray(def.manifest)) return def.manifest.map((o) => ({ ...o }));
	return (def.keys ?? []).map((name) => ({
		name,
		kind: 'column',
		cardinality: 'one',
		metric: true
	}));
}
