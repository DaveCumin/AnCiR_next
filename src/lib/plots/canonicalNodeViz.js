// @ts-nocheck
// Maps a live canvas node to the canonical plot for it, as a plain SPEC (not a
// Plot object). Consumed by the Quick-Plot button (plotDataFromSpec below).
// The registry entry carries the wiring hints (xOutKey / yOutKeyPrefix); the node
// carries the live wired column ids (tpObj.args.xIN / .yIN / .out).
import { core, appConsts } from '$lib/core/core.svelte.js';
import { getColumnById } from '$lib/core/Column.svelte';
import { displayNameOf } from '$lib/core/columnLabels.js';
import { joinMode, joinSourceOn } from '$lib/utils/joinPairing.js';

export const RAW_COLOUR = '#234154'; // navy — input / raw
export const OUT_COLOUR = '#BE796B'; // terracotta — output / fitted

const toArray = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
// Labels and titles read what a person reads: a column's display name ("amplitude", not the
// internal `joined_483_38`) and the node's display name ("Join data", not the `JoinData` key).
const colName = (id) => displayNameOf(getColumnById(id)) || String(id);
const nodeTitle = (node) =>
	node?.displayName ||
	appConsts.tableProcessMap?.get?.(node?.name)?.displayName ||
	appConsts.processMap?.get?.(node?.name)?.displayName ||
	node?.name;
const isRef = (id) => typeof id === 'number' && id >= 0;

/**
 * The quantity an axis of per-input outputs shows, or '' to leave the axis on its automatic
 * title. A per-input output is named "<quantity>: <input>" ("Period (h): Temperature (°C)"),
 * which as an axis title put a temperature unit on a period axis (UX review 2026-12-18, D11).
 * The legend (or the title) names the input; the axis needs only the quantity. Set only when
 * every series' output carries the same quantity this way.
 *
 * @param {Array<[number, number]>} pairs  [output column id, the input column id it is for]
 */
function quantityLabel(pairs) {
	let label = null;
	for (const [outId, inId] of pairs) {
		const name = colName(outId);
		const suffix = `: ${colName(inId)}`;
		if (!name.endsWith(suffix) || name.length === suffix.length) return '';
		const q = name.slice(0, -suffix.length);
		if (label == null) label = q;
		else if (label !== q) return '';
	}
	return label ?? '';
}

/**
 * Nodes that fold their input onto a single period: the output X is a phase-within-one-day
 * axis, while the input X is elapsed time across the whole record. Same unit (hours),
 * different quantity — so the raw series must NOT be overlaid on the profile. In the shipped
 * demos the raw x spans [0..95] (AverageProfile) and [0..335] (NPCRA) against a profile on
 * [0.5..23.5], which drew the profile squashed into a corner of the raw record's axis and read
 * as though it described only the first day.
 *
 * Keyed by node name because this is a statement about what the plot MEANS, which is this
 * module's job (as with the GroupComparison / RayleighTest cases below); the registry's
 * xOutKey / yOutKeyPrefix stay generic wiring facts.
 */
const FOLDED_PROFILE = new Map([
	['AverageProfile', 'average profile'],
	['NonparametricRA', 'average profile']
]);

export function canonicalNodeViz(node) {
	if (!node) return null;
	if (node.type === 'tableprocess' && node.tpObj) return tpViz(node.tpObj);
	if (node.type === 'process' && node.processObj) return processViz(node.processObj);
	return null; // plots / data / groups / notes have no quick plot
}

function tpViz(tp) {
	const entry = appConsts.tableProcessMap?.get?.(tp.name);
	const out = tp.args?.out ?? {};
	const yINs = toArray(tp.args?.yIN);
	const xRaw = tp.args?.xIN;

	// Nodes whose output X is a different quantity from the input X. These return early even
	// when they can't build a spec (falling back to the table): dropping through to the fit
	// branch below would overlay the raw input on a foreign axis, which is the bug this
	// guards against — a Rhythmicity node with no outputs yet would plot the raw time series
	// under a "data + fit" title.
	if (tp.name === 'RhythmicityAnalysis') {
		// period vs power / magnitude, or lag vs correlation, per the analysis mode.
		return rhythmicityViz(tp, entry, out, yINs) ?? tableFallback(tp, yINs);
	}
	if (FOLDED_PROFILE.has(tp.name)) {
		return foldedProfileViz(tp, entry, out, yINs) ?? tableFallback(tp, yINs);
	}

	// Prewhitening: each series as points with its multi-component model as a line, both on the
	// input x (the model column is the model at every input row, so it shares the input's x).
	if (tp.name === 'Prewhitening') {
		const series = [];
		for (const yId of yINs) {
			if (!isRef(yId) || !isRef(xRaw)) continue;
			series.push({ x: xRaw, y: yId, label: colName(yId), kind: 'points', colour: RAW_COLOUR });
			const fit = out['prewhitenfit_' + yId];
			if (isRef(fit)) {
				series.push({
					x: xRaw,
					y: fit,
					label: `${colName(yId)} model`,
					kind: 'line',
					colour: OUT_COLOUR
				});
			}
		}
		if (series.length)
			return { type: 'scatterplot', title: `${nodeTitle(tp)}: data + model`, series };
		return tableFallback(tp, yINs);
	}

	// FIT: the node declares a fitted-curve output (xOutKey + yOutKeyPrefix) on the INPUT's own
	// x axis, so raw points and the fitted line belong on one plot.
	if (entry?.xOutKey && entry?.yOutKeyPrefix && isRef(xRaw)) {
		const xOut = out[entry.xOutKey];
		const series = [];
		for (const yId of yINs) {
			if (!isRef(yId)) continue;
			series.push({ x: xRaw, y: yId, label: colName(yId), kind: 'points', colour: RAW_COLOUR });
			const yOut = out[entry.yOutKeyPrefix + yId];
			if (isRef(xOut) && isRef(yOut)) {
				series.push({
					x: xOut,
					y: yOut,
					label: `${colName(yId)} fit`,
					kind: 'line',
					colour: OUT_COLOUR
				});
			}
		}
		if (series.length)
			return { type: 'scatterplot', title: `${nodeTitle(tp)}: data + fit`, series };
	}

	// JoinData by time: every joined value column against the joined time, as points (A's and
	// B's rows interleave, so a line would zig-zag between the two datasets).
	// JoinData stacked (neither time wired, v82.32): there is no time to plot against, and the
	// Source column is the group factor the stacked rows carry, so the picture is the first
	// joined MEASUREMENT by dataset as a boxplot: the first number column, as the first joined
	// column is often an id (the shipped example stacks animal, amplitude, acrophase) and a
	// boxplot of one is empty. Only one: the value columns can be different quantities
	// (temperature and activity), which one y axis cannot share. No sig bars, as Join Data runs
	// no test. Source switched off, or nothing numeric, leaves no boxplot: the table.
	if (tp.name === 'JoinData') {
		const joined = Object.entries(out).filter(([k, id]) => k.startsWith('joined_') && isRef(id));
		if (joinMode(tp.args) === 'stack') {
			const value = joined.find(([, id]) => getColumnById(id)?.type === 'number')?.[1];
			if (joinSourceOn(tp.args) && isRef(out.source) && isRef(value)) {
				return {
					type: 'boxplot',
					title: `${nodeTitle(tp)}: by source`,
					box: { x: out.source, y: value },
					showSigBars: false
				};
			}
			return tableFallback(tp, yINs);
		}
		const t = out.jointime;
		const series = joined.map(([, id], i) => ({
			x: t,
			y: id,
			label: colName(id),
			kind: 'points',
			colour: i === 0 ? RAW_COLOUR : OUT_COLOUR
		}));
		if (isRef(t) && series.length)
			return { type: 'scatterplot', title: `${nodeTitle(tp)}: joined`, series };
		return tableFallback(tp, yINs);
	}

	// MarkNonWear: each activity series against its own time, as recorded and with non-wear
	// removed, so the removed stretches show as raw points with no cleaned point over them.
	if (tp.name === 'MarkNonWear') {
		const series = [];
		for (const yId of yINs) {
			if (!isRef(yId) || !isRef(xRaw)) continue;
			series.push({ x: xRaw, y: yId, label: colName(yId), kind: 'points', colour: RAW_COLOUR });
			const clean = out['nwclean_' + yId];
			if (isRef(clean)) {
				series.push({
					x: xRaw,
					y: clean,
					label: `${colName(yId)} without non-wear`,
					kind: 'points',
					colour: OUT_COLOUR
				});
			}
		}
		if (series.length)
			return { type: 'scatterplot', title: `${nodeTitle(tp)}: raw and cleaned`, series };
		return tableFallback(tp, yINs);
	}

	// GroupComparison: category x + value y → boxplot with pairwise sig bars.
	// Paired design: the two matched columns against each other, one point per subject (the
	// second column on y, the first on x). Not the boxplot: it would hide the pairing, and its
	// significance bars run an independent-samples test, the wrong one for paired rows.
	if (tp.name === 'GroupComparison') {
		const x = tp.args?.xIN;
		const y = yINs[0];
		if (tp.args?.design === 'paired') {
			const [a, b] = yINs.filter(isRef);
			if (yINs.filter(isRef).length === 2) {
				return {
					type: 'scatterplot',
					title: `${nodeTitle(tp)}: paired values`,
					series: [
						{
							x: a,
							y: b,
							label: `${colName(b)} vs ${colName(a)}`,
							kind: 'points',
							colour: RAW_COLOUR
						}
					]
				};
			}
			return tableFallback(tp, yINs);
		}
		if (isRef(x) && isRef(y)) {
			return {
				type: 'boxplot',
				title: `${nodeTitle(tp)}: groups`,
				box: { x, y },
				showSigBars: true
			};
		}
	}

	// Correlation → the correlation heatmap. The heatmap is self-contained (it takes the raw
	// columns and computes the matrix itself), so wire it to this node's OWN input columns —
	// "show the heatmap of the columns being correlated".
	if (tp.name === 'Correlation') {
		const cols = yINs.filter(isRef);
		if (cols.length >= 2) {
			return { type: 'correlationheatmap', title: `${nodeTitle(tp)}: heatmap`, columns: cols };
		}
	}

	// NormalityTest → the Q-Q plot. Like the heatmap it is self-contained (it computes the
	// quantile pairs from the raw columns itself), so wire it to this node's OWN input
	// columns — the picture of exactly the departure from normality the test scores.
	if (tp.name === 'NormalityTest') {
		const cols = yINs.filter(isRef);
		if (cols.length) {
			return { type: 'qqplot', title: `${nodeTitle(tp)}: Q-Q`, columns: cols };
		}
	}

	// CrossCorrelation → the correlogram: lag (x) vs correlation (y) as a line.
	if (tp.name === 'CrossCorrelation') {
		const xOut = out.lag;
		const yOut = out.correlation;
		if (isRef(xOut) && isRef(yOut)) {
			return {
				type: 'scatterplot',
				title: `${nodeTitle(tp)}: correlogram`,
				series: [{ x: xOut, y: yOut, label: 'cross-correlation', kind: 'line', colour: OUT_COLOUR }]
			};
		}
	}

	// DescribeData → a histogram of each described column.
	if (tp.name === 'DescribeData') {
		const cols = yINs.filter(isRef);
		if (cols.length)
			return { type: 'histogram', title: `${nodeTitle(tp)}: histograms`, columns: cols };
	}

	// LogisticRegression → fitted probability vs the linear predictor η (the general logistic
	// visualisation for any number of predictors). fitted = sigmoid(η) exactly, so the fitted
	// points trace the S-curve; the observed 0/1 outcomes overlay to show the separation.
	if (tp.name === 'LogisticRegression') {
		const etaId = out.eta;
		const fittedId = out.fitted;
		const outcomeId = out.outcome;
		if (isRef(etaId) && isRef(fittedId)) {
			const series = [];
			if (isRef(outcomeId))
				series.push({
					x: etaId,
					y: outcomeId,
					label: 'observed outcome',
					kind: 'points',
					colour: RAW_COLOUR
				});
			series.push({
				x: etaId,
				y: fittedId,
				label: 'fitted P(y=1)',
				kind: 'points',
				colour: OUT_COLOUR
			});
			return { type: 'scatterplot', title: `${nodeTitle(tp)}: fit`, series };
		}
	}

	// Circular stats (Rayleigh) → the circular phase plot: each Y is a phase/angle
	// series on the clock; `x` is the node's optional time column (-1 when unwired).
	if (tp.name === 'RayleighTest') {
		const timeRef = isRef(tp.args?.timeIN) ? tp.args.timeIN : -1;
		const series = yINs.filter(isRef).map((yId) => ({ x: timeRef, y: yId, label: colName(yId) }));
		if (series.length)
			return { type: 'circularphase', title: `${nodeTitle(tp)}: circular phase`, series };
	}

	// Fallback: a table of the inputs + every numeric output column.
	return tableFallback(tp, yINs);
}

/** The folded curve alone, on its phase-within-one-period axis. Null when not yet computed. */
function foldedProfileViz(tp, entry, out, yINs) {
	if (!entry?.xOutKey || !entry?.yOutKeyPrefix) return null;
	const xOut = out[entry.xOutKey];
	if (!isRef(xOut)) return null;
	const series = [];
	const pairs = [];
	for (const yId of yINs) {
		const yOut = out[entry.yOutKeyPrefix + yId];
		if (isRef(yOut)) {
			series.push({ x: xOut, y: yOut, label: colName(yId), kind: 'line', colour: OUT_COLOUR });
			pairs.push([yOut, yId]);
		}
	}
	if (!series.length) return null;
	return {
		type: 'scatterplot',
		title: `${nodeTitle(tp)}: ${FOLDED_PROFILE.get(tp.name)}`,
		series,
		yLabel: quantityLabel(pairs)
	};
}

/**
 * RhythmicityAnalysis: the spectrum/correlogram the node actually computed.
 *
 * A standalone node emits one pair of array columns PER Y, named `<yId>_<key>` — the keys
 * depending on the analysis mode (periodogram → period/power, fft → period/magnitude,
 * correlogram → lag/correlation). `getPrimaryKeys` on the registry definition is the single
 * source of that mapping; without it we can't know which output is the X, so fall through to
 * the table rather than guess.
 *
 * Returns null when nothing has been computed yet, letting the caller use the table fallback
 * instead of emitting an empty scatter.
 */
function rhythmicityViz(tp, entry, out, yINs) {
	const primary = entry?.definition?.getPrimaryKeys?.(tp.args ?? {});
	if (!primary?.x || !primary?.y) return null;

	const series = [];
	const pairs = [];
	for (const yId of yINs) {
		const xOut = out[`${yId}_${primary.x}`];
		const yOut = out[`${yId}_${primary.y}`];
		if (isRef(xOut) && isRef(yOut)) {
			series.push({ x: xOut, y: yOut, label: colName(yId), kind: 'line', colour: OUT_COLOUR });
			pairs.push([xOut, yOut, yId]);
		}
	}
	if (!series.length) return null;
	return {
		type: 'scatterplot',
		title: `${nodeTitle(tp)}: ${primary.y} vs ${primary.x}`,
		series,
		xLabel: quantityLabel(pairs.map(([x, , yId]) => [x, yId])),
		yLabel: quantityLabel(pairs.map(([, y, yId]) => [y, yId]))
	};
}

function tableFallback(tp, yINs) {
	const outIds = Object.values(tp.args?.out ?? {}).filter(isRef);
	const refs = [...new Set([tp.args?.xIN, ...yINs, ...outIds].filter(isRef))];
	if (!refs.length) return null;
	return { type: 'tableplot', title: `${nodeTitle(tp)}: values`, columnRefs: refs };
}

function processViz(proc) {
	const inId = toArray(proc.args?.inIN)[0];
	const result = core.data.find((c) => c.producerNodeId === `process_${proc.id}`);
	const refs = [inId, result?.id].filter(isRef);
	if (!refs.length) return null;
	return { type: 'tableplot', title: `${nodeTitle(proc)}: values`, columnRefs: refs };
}

function scatterInner(series, { xLabel = '', yLabel = '' } = {}) {
	return {
		// Axis titles: the quantity, when the spec names it (empty keeps the automatic title).
		...(xLabel ? { xAxis: { label: xLabel } } : {}),
		...(yLabel ? { yAxisLeft: { label: yLabel } } : {}),
		// One series needs no legend: the title names it, and a legend box only covers data.
		...(series.length === 1 ? { legend: { show: false, position: 'best' } } : {}),
		data: series.map((s) => ({
			x: { refId: s.x },
			y: { refId: s.y },
			label: s.label,
			yAxis: s.yAxis || 'left',
			line: {
				colour: s.colour,
				draw: s.kind === 'line',
				strokeWidth: s.kind === 'line' ? 2.5 : 2,
				stroke: 'solid'
			},
			points: { colour: s.colour, draw: s.kind !== 'line', radius: 3, shape: 'circle' }
		}))
	};
}

export function plotDataFromSpec(spec, { x, y, width = 420, height = 300, sourceNodeId = null }) {
	if (!spec) return null;
	let inner;
	if (spec.type === 'scatterplot') inner = scatterInner(spec.series, spec);
	else if (spec.type === 'boxplot')
		inner = {
			data: [{ x: { refId: spec.box.x }, y: { refId: spec.box.y } }],
			showSigBars: !!spec.showSigBars
		};
	else if (spec.type === 'circularphase')
		inner = {
			data: spec.series.map((s) => ({ x: { refId: s.x }, y: { refId: s.y }, label: s.label }))
		};
	else if (spec.type === 'tableplot')
		inner = { columnRefs: [...spec.columnRefs], showCol: spec.columnRefs.map(() => true) };
	else if (spec.type === 'correlationheatmap')
		inner = { data: spec.columns.map((id) => ({ column: { refId: id } })) };
	else if (spec.type === 'histogram')
		inner = { data: spec.columns.map((id) => ({ column: { refId: id } })) };
	else if (spec.type === 'qqplot')
		inner = { data: spec.columns.map((id) => ({ column: { refId: id } })) };
	else return null;
	return { name: spec.title, type: spec.type, x, y, width, height, sourceNodeId, plot: inner };
}
