// @ts-nocheck
// AI edits to the OPEN session — the model proposes, this compiles it to ops, the user applies.
//
// Why this can exist at all: AnCiR's op engine already takes plain JSON
// (`{kind:'addFreeTableProcess', tpType:'Cosinor', args:{…}}`), applies it atomically via a
// `batch`, and hands back an inverse. So a remote edit needs no new mutation layer — only a
// translation from what a model is good at (NAMES) into what the engine wants (ids).
//
// Three rules shape everything here:
//
//  1. The model speaks DRAFTS, not ops. It already emits `{analyses, plots}` with column names
//     for the build path, and it's demonstrably good at it. Teaching it raw ops with numeric
//     column ids would trade a working vocabulary for the one thing models are worst at. So the
//     spec below is the draft language, and the compiling happens here.
//
//  2. Never trust the model's output. Everything is checked against the live registry and the
//     real session before a single op runs — `op_batch` has no rollback, so a bad child op
//     leaves a half-applied session. Validation isn't politeness, it's the safety net.
//
//  3. Output columns are allocated by the TableProcess CONSTRUCTOR, not by us. Re-deriving
//     which columns a node produces is exactly the bug class that silently broke the cosinor
//     fit (a missed fixed output, `cosinorx`; see ADR 2026-07-15). The constructor owns that
//     rule, so we let it run and read the ids back — which is why applying is two-phase.
//
// Additions and parameter changes only: no deletes. A model deleting a user's work on a
// misread instruction is a much worse failure than one that declines to.

import { core, appConsts } from '$lib/core/core.svelte.js';
import { resolvePlotRef, ownerPlotOf } from '$lib/core/plotRefs.js';
import { applyOp } from '$lib/core/operations.js';
import { buildTableProcessDefaults } from '$lib/core/tpDefaults.js';
import { columnRefParamsOf } from '$lib/core/columnRefParams.js';
import { getSharedSchema, getSharedDataSchema } from '$lib/plots/sharedControls.js';
import { getByPath } from '$lib/utils/objectPath.js';
import { applyInnerEdits, facetOverrideOps } from '$lib/plots/pairedEdits.js';
import { OverlayClass } from '$lib/components/plotbits/Overlay.svelte';
import * as encodingsLib from '$lib/components/plotbits/encodings.js';
import { COLORMAP_META } from '$lib/components/plotbits/colormaps.js';
import { nextEncodingId } from '$lib/components/plotbits/encodingHost.js';
import {
	ENCODING_SPEC_CHANNELS,
	encodingFacts,
	encodingCapsOf,
	encodingColumnKind,
	encodingEntries,
	encodingFieldsOf,
	draftEncoding,
	draftSeriesEncodings,
	applySeriesEncodings
} from '$lib/components/plotbits/encodingSpec.js';
import { instantToWallClock, normalizeZone, wallClockToInstant } from '$lib/utils/time/zones.js';

const DAY_MS = 86400000;
import { getClockZone } from '$lib/utils/time/displayTime.js';

// Mirrors the emitted-session series colours (plots/canonicalNodeViz.js), so an AI-added plot
// looks like one Quick-Plot would produce: navy for measured data, terracotta for a fit.
const RAW_COLOUR = '#234154';
const FIT_COLOUR = '#BE796B';

// A plot type ignores the style slots it doesn't read, so emitting the union is safe — and a
// slot with no colour throws in some fromJSON paths. Same list the normalizer emits.
const STYLE_SLOTS = ['line', 'points', 'thresholdline', 'confidenceLine'];

// One series can draw with several colour-bearing slots at once — a scatter series has a `line`
// AND a `points`, a boxplot series a `boxPlot` outline AND fill. "Change the plot's colour" means
// all of them; the model, offered the slots separately, could only pick one (it set the line and
// left the points). The fix is a single combined handle, `plot.data[i].colour`, that fans out to
// every slot the series has — while the scoped `line.colour`/`points.colour` paths stay for the
// "make ONLY the line red" case. This is the union of colour-carrying slots we mirror across.
const COLOUR_SLOTS = ['line', 'points', 'boxPlot', 'thresholdline', 'confidenceLine'];

// A restyle path addressing a whole series' colour (as opposed to `…line.colour`). The capture is
// the series index. applyEdit matches on this to fan the one value out across COLOUR_SLOTS.
const SERIES_COLOUR_PATH = /^plot\.data\[(\d+)\]\.colour$/;

/** The colour a series currently reads as: points win (they're the legend swatch), then line, then box. */
function seriesColour(row) {
	if (!row || typeof row !== 'object') return undefined;
	const fromSlot = (slot) =>
		row[slot] && typeof row[slot] === 'object' ? row[slot].colour : undefined;
	return (
		fromSlot('points') ??
		fromSlot('line') ??
		fromSlot('boxPlot') ??
		(typeof row.colour === 'string' ? row.colour : undefined) ??
		fromSlot('thresholdline') ??
		fromSlot('confidenceLine')
	);
}

/**
 * Write `value` into every colour leaf a series row HAS — line, points, a box's outline and fill —
 * without inventing a colour on a slot that carries none. Operates on a plain toJSON snapshot (the
 * shape applyEdit builds), so slots are plain objects with own `colour`/`fillColour` keys.
 * @returns {boolean} whether anything was actually recoloured.
 */
export function fanOutSeriesColour(row, value) {
	if (!row || typeof row !== 'object') return false;
	let touched = false;
	if (typeof row.colour === 'string') {
		row.colour = value; // a row that carries its own top-level colour (fromJSON fallback)
		touched = true;
	}
	for (const slot of COLOUR_SLOTS) {
		const s = row[slot];
		if (!s || typeof s !== 'object') continue;
		if ('colour' in s) {
			s.colour = value;
			touched = true;
		}
		if ('fillColour' in s) {
			s.fillColour = value;
			touched = true;
		}
	}
	return touched;
}

// Arg keys that are wiring/bookkeeping rather than user-facing params (mirrors the engine's
// describeCapabilities() and gen-schema.js). A model must never set these.
const STRUCTURAL = new Set([
	'out',
	'valid',
	'forcollected',
	'collectedType',
	'preProcesses',
	'tableProcesses',
	'outColIds',
	'storedValueRefs',
	'aggregates'
]);

/** Style slots for one series. `kind:'line'` draws a connected curve (a fit), else points. */
function seriesStyle(kind) {
	const isLine = kind === 'line';
	const c = isLine ? FIT_COLOUR : RAW_COLOUR;
	const style = {
		line: { colour: c, draw: isLine, strokeWidth: isLine ? 2.5 : 2, stroke: 'solid' },
		points: { colour: c, draw: !isLine, radius: 3, shape: 'circle' }
	};
	for (const slot of STYLE_SLOTS) style[slot] ??= { colour: c };
	return style;
}

/**
 * The field a plot class actually STORES a series input under, given its i-th PORT name.
 *
 * These are two different vocabularies and conflating them silently unwires the plot: an
 * actogram advertises ports `time`/`values` but persists them as `x`/`y`, and its fromJSON
 * reads nothing else. Two-input plots store positionally; a single input keeps its own name
 * (histogram's `column`).
 */
function storageField(fields, i) {
	if (fields.length === 2) return i === 0 ? 'x' : 'y';
	return fields[i];
}

/**
 * Registry facts the planner needs, lifted out of the live registry so the planner itself stays
 * pure (and testable without booting the app).
 */
export function registryFacts(consts = appConsts) {
	const tps = {};
	for (const [name, entry] of consts.tableProcessMap ?? new Map()) {
		const cif = entry.columnIdFields ?? {};
		const inputFields = new Set([...(cif.scalar ?? []), ...(cif.array ?? [])]);
		tps[name] = {
			scalar: cif.scalar ?? [],
			array: cif.array ?? [],
			yOutKeyPrefix: entry.yOutKeyPrefix ?? null,
			// The node's fixed output keys, taken verbatim from its `out` template — the same
			// list the TableProcess constructor materialises a column for. Reading the template
			// (rather than reasoning about what a node "should" produce) is what makes
			// `cosinorx` resolvable instead of silently missing.
			fixedOut: Object.keys(entry.defaults?.get?.('out') ?? {}),
			// Param names only: not `out`, not wiring/bookkeeping, not input fields. Used to
			// reject invented params before they reach a node's args.
			params: Array.from(entry.defaults?.keys() ?? []).filter(
				(k) => !STRUCTURAL.has(k) && !inputFields.has(k)
			)
		};
		// Params that name a column without being a port (a fit's outputX, Sort's sortOnId):
		// resolved from a name like an input (core/columnRefParams.js).
		tps[name].columnParams = columnRefParamsOf(tps[name].params);
	}
	const plots = {};
	for (const [type, entry] of consts.plotMap ?? new Map()) {
		const encodingCaps = encodingCapsOf(entry.data?.encodingCapabilities);
		plots[type] = {
			inputs: entry.defaultInputs ?? [],
			// Shading (light/dark bands) is a scatterplot feature today: a repeating band
			// OVERLAY, added through the class's `addNightBand` wrapper. Asked of the class
			// rather than hardcoded, so a plot that gains the wrapper is covered for free.
			supportsBands: typeof entry.data?.prototype?.addNightBand === 'function',
			// Colour by / Size by: what the class declares (plotbits/encodingHost.js).
			...(encodingCaps ? { encodings: encodingCaps } : {})
		};
	}
	// The Colour by / Size by facts, live from the app's encodings.js and colormaps.js: the same
	// builder the Worker's generated catalogue is made with (plotbits/encodingSpec.js).
	return { tps, plots, encodings: encodingFacts(encodingsLib, COLORMAP_META) };
}

/**
 * What the planner needs to know about the open session that the model is NOT sent: each
 * column's kind for Colour by / Size by (encodingSpec.js encodingColumnKind; null while it holds
 * no data) and each plot's series labels. Kept apart from summariseSession because that summary
 * goes to the Worker, whose schema is strict (mcp/app/validation.js): a new key there would
 * break every edit until the Worker is redeployed.
 */
export function sessionFacts(c = core) {
	const columns = {};
	for (const col of c.data ?? []) {
		let kind = null;
		try {
			const data = typeof col.getData === 'function' ? col.getData() : null;
			kind = encodingColumnKind(
				{ type: col.type, originTime_ms: col.originTime_ms },
				(data?.length ?? 0) > 0
			);
		} catch {
			kind = null; // a column that cannot read itself is "not known yet"
		}
		columns[col.id] = kind;
	}
	const plots = {};
	for (const p of c.plots ?? []) {
		const rows = p?.plot?.data;
		plots[p.id] = Array.isArray(rows) ? rows.map((row) => ({ label: row?.label ?? null })) : [];
	}
	return { columns, plots };
}

/**
 * Why a value can't go in this property, or null if it can.
 *
 * Lenient on purpose. `input` is INFERRED from the current value, so a field that happens to be
 * null right now reports 'text' even though it wants a number — every axis limit defaults to
 * null (meaning "auto"). Rejecting a number there because reflection guessed 'text' would refuse
 * the most ordinary request there is ("set the y axis to 0–100"). So this checks the things that
 * are genuinely wrong — an object, a made-up select option, a string where only true/false makes
 * sense — and lets the rest through to the plot, which defaults anything it dislikes.
 */
function propertyIssue(prop, value) {
	if (value !== null && typeof value === 'object') return 'must be a single value, not an object';
	if (prop.options?.length && !prop.options.includes(value))
		return `must be one of ${prop.options.join(', ')}`;
	if (prop.input === 'boolean' && typeof value !== 'boolean') return 'must be true or false';
	if (prop.input === 'number' && value !== null && !Number.isFinite(Number(value)))
		return 'must be a number';
	// A descriptor minimum (e.g. a periodogram step, where 0 never finishes, ROB-24).
	if (prop.min != null && value !== null && Number(value) < prop.min)
		return `must be at least ${prop.min}`;
	return null;
}

/**
 * Hours between two clock hours, wrapping midnight: 18:00→06:00 is 12 h, not -12.
 * @returns {number|null} null when the two are the same hour (a zero-width band)
 */
export function bandDuration(fromHour, toHour) {
	const d = (((toHour - fromHour) % 24) + 24) % 24;
	return d === 0 ? null : d;
}

/**
 * A compact description of the open session for the model: what it can refer to, and nothing
 * else. Deliberately no rawData — it's the bulk of a session, it would dwarf the prompt, and
 * the model never needs a single number to decide "add a periodogram of activity".
 */
export function summariseSession(c = core) {
	return {
		columns: (c.data ?? []).map((col) => ({
			id: col.id,
			name: col.name,
			type: col.type ?? 'number'
		})),
		analyses: (c.tableProcesses ?? []).map((tp) => ({
			id: tp.id,
			name: tp.name,
			// Inputs + params, but not `out` — output wiring is ours to manage, and exposing it
			// invites the model to try to set it.
			args: Object.fromEntries(Object.entries(tp.args ?? {}).filter(([k]) => k !== 'out'))
		})),
		plots: (c.plots ?? []).map((p) => ({
			id: p.id,
			type: p.type,
			name: p.name,
			props: plotProps(p)
		}))
	};
}

/**
 * The restyle-able properties of one plot: path, what it is, and its value right now.
 *
 * Straight from the app's own reflection — the same schemas that build the shared-options panel,
 * so the AI is offered exactly what a user can change by hand, and a plot that gains a property
 * is covered without anyone editing a list here. This is also the ALLOW-LIST the planner checks
 * against, which is why it must come from the app rather than from anything the model says.
 *
 * TWO schemas, because the panel has two tabs and the interesting things live in the second:
 *   - getSharedSchema     → the plot: axis limits, log scales, padding. It SKIPS `data`.
 *   - getSharedDataSchema → one SERIES: colour, marker shape, line width.
 * Using only the first is why "change the colour of the actogram" did nothing — a colour isn't
 * a property of the plot, it's a property of a series, and none were on offer.
 *
 * Only the plots in the open session are described, so the cost stays bounded by what's on
 * screen rather than by all 11 plot types.
 */
/**
 * The per-series fields, expanded across EVERY series and addressed from the wrapper.
 *
 * getSharedDataSchema describes one row (the panel applies an edit to whichever rows are
 * selected) with paths relative to it — `line.colour`. A model has no selection, so each series
 * gets its own absolute path, `plot.data[0].line.colour`, and a label naming the series so
 * "make the fit red" can pick the right one out of a data+fit plot.
 *
 * `refId`/`id` are dropped: those are the plot's WIRING, and rewiring a plot by writing a raw
 * column id is not something the model should be invited to do.
 */
function seriesFields(plotWrapper) {
	const rows = plotWrapper?.plot?.data;
	if (!Array.isArray(rows) || !rows.length) return [];

	let rowSchema;
	try {
		rowSchema = getSharedDataSchema(plotWrapper);
	} catch {
		return [];
	}

	return rows.flatMap((row, i) => {
		const seriesName = row?.label || `series ${i + 1}`;
		const fields = rowSchema
			.filter((f) => !/(^|\.)(refId|id)$/.test(f.path))
			.map((f) => ({
				...f,
				path: `plot.data[${i}].${f.path}`,
				label: `${seriesName}: ${f.label}`,
				group: `Series ${i + 1}`
			}));
		// One combined-colour handle for the whole series. The model is steered to THIS for a plain
		// "recolour" (it fans out to line + points at apply time), keeping the scoped line.colour /
		// points.colour above for "only the line" / "only the markers". Its value is precomputed —
		// there is no live `row.colour` to read, so plotProps honours an explicit `value`.
		const colour = seriesColour(row);
		if (colour !== undefined) {
			fields.push({
				path: `plot.data[${i}].colour`,
				label: `${seriesName}: Colour (line + points)`,
				input: 'color',
				group: `Series ${i + 1}`,
				value: colour
			});
		}
		return fields;
	});
}

export function plotProps(plotWrapper) {
	let schema;
	try {
		schema = [...getSharedSchema(plotWrapper), ...seriesFields(plotWrapper)];
	} catch {
		return []; // a plot that can't describe itself simply isn't restyle-able
	}
	return schema
		.map((f) => {
			// A synthetic field (the combined series colour) carries its own precomputed value —
			// there's no real property at `plot.data[i].colour` for getByPath to read.
			const value = Object.prototype.hasOwnProperty.call(f, 'value')
				? f.value
				: getByPath(plotWrapper, f.path);
			// Objects/arrays aren't settable in one go, and a model shouldn't try.
			if (value != null && typeof value === 'object') return null;
			return {
				path: f.path,
				label: f.label,
				input: f.input,
				...(f.options ? { options: f.options } : {}),
				...(f.optionLabels ? { optionLabels: f.optionLabels } : {}),
				...(f.min != null ? { min: f.min } : {}),
				value: value ?? null
			};
		})
		.filter(Boolean);
}

/** Case-insensitive name → id, so "Time" resolves to the column called "time". */
function nameIndex(columns) {
	const m = new Map();
	for (const col of columns) {
		if (typeof col.name !== 'string') continue;
		if (!m.has(col.name)) m.set(col.name, col.id);
		const lower = col.name.toLowerCase();
		if (!m.has(lower)) m.set(lower, col.id);
	}
	return m;
}

/**
 * Resolve one column reference to `{colId}` or a SYMBOLIC `{analysis, outKey}`.
 *
 * The symbolic case is the interesting one. A model asked to "fit a cosinor and plot the fit"
 * must name a column that does not exist yet — the fit curve appears only once the node is
 * constructed. It refers to it the same way the build path taught it: `<prefix><Y name>`
 * (`cosinory_values`) or a fixed output by name (`cosinorx`). We record the intent and resolve
 * it for real in phase 2, once the constructor has minted the columns.
 */
function resolveRef(ref, { index, pending }) {
	if (typeof ref === 'number') return index.byId.has(ref) ? { colId: ref } : null;
	if (typeof ref !== 'string') return null;
	const name = ref.trim();

	const direct = index.names.get(name) ?? index.names.get(name.toLowerCase());
	if (direct != null) return { colId: direct };

	// An output of an analysis this same edit is about to add.
	for (let i = 0; i < pending.length; i++) {
		const p = pending[i];
		if (p.fixedOutKeys.has(name)) return { analysis: i, outKey: name };
		if (p.aliases.has(name)) return { analysis: i, outKey: p.aliases.get(name) };
	}
	return null;
}

/**
 * Compile a model's edit spec into a plan. PURE: no core, no registry, no mutation — hand it a
 * summary and facts and it tells you exactly what would happen, which is what makes both the
 * preview and the tests possible.
 *
 * @param {{analyses?: any[], plots?: any[], changes?: any[], bands?: any[]}} spec
 * @param {{summary: object, facts: object, local?: object}} ctx  `local` is sessionFacts():
 *   column kinds and series labels for Colour by / Size by (without it a column's kind is read
 *   from its summary type, and a series index is checked at apply time)
 * @returns {{analyses, plots, changes, bands, errors: string[], warnings: string[], preview: string[]}}
 *   `warnings`: what was adjusted rather than dropped (a range hour of day ignores, say)
 */
export function planEdit(spec, { summary, facts, local = null }) {
	const errors = [];
	const warnings = [];
	const preview = [];
	const analyses = [];
	const plots = [];
	const changes = [];
	const bands = [];

	const index = {
		names: nameIndex(summary.columns ?? []),
		byId: new Set((summary.columns ?? []).map((c) => c.id))
	};
	const nameOf = new Map((summary.columns ?? []).map((c) => [c.id, c.name]));
	// Analyses queued by THIS edit, so a later plot can refer to their outputs.
	const pending = [];

	// Colour by / Size by: the same rules, words and saved shape as a session draft
	// (plotbits/encodingSpec.js). A column is a ref ({colId} or a symbolic {analysis, outKey}),
	// resolved to an id at apply time like a series' x and y.
	const colById = new Map((summary.columns ?? []).map((c) => [c.id, c]));
	const kindOfColumn = (col) =>
		local?.columns ? (local.columns[col.id] ?? null) : encodingColumnKind(col);
	const encodingCtx = (plotType, where) => ({
		plotType,
		plotSchemas: facts.plots,
		encodings: facts.encodings,
		resolveRef: (ref) => resolveRef(ref, { index, pending }),
		data: summary.columns ?? [],
		columnOf: (r) => (r.colId != null ? colById.get(r.colId) : { id: null, name: r.outKey }),
		// A column this edit is about to make holds no data yet: its kind is not known.
		kindOf: (col, r) => (r.colId != null ? kindOfColumn(col) : null),
		where,
		errors,
		warnings
	});
	const encodingWords = (fields, nameOfRef) =>
		ENCODING_SPEC_CHANNELS.map((channel) => {
			const f = encodingFieldsOf(channel);
			const ref = fields?.[f.column]?.refId;
			if (!fields?.[f.encoding] || ref == null) return null;
			return `${channel} by ${nameOfRef(ref)} (${fields[f.encoding].mode})`;
		}).filter(Boolean);
	const nameOfRef = (r) => (r.colId != null ? nameOf.get(r.colId) : r.outKey);

	// ---- analyses ----
	for (const a of spec?.analyses ?? []) {
		const tpType = a?.name;
		const f = facts.tps[tpType];
		if (!f) {
			errors.push(`Unknown analysis "${tpType}"; skipped.`);
			continue;
		}
		const raw = { ...(a.args ?? {}) };
		// The draft contract is FLAT, but models occasionally nest anyway. Cheap to accept.
		if (raw.inputs && typeof raw.inputs === 'object') Object.assign(raw, raw.inputs);
		if (raw.params && typeof raw.params === 'object') Object.assign(raw, raw.params);
		delete raw.inputs;
		delete raw.params;
		delete raw.out; // never the model's to set

		const inputs = {};
		let failed = false;

		for (const field of f.scalar) {
			if (!(field in raw)) continue;
			const r = resolveRef(raw[field], { index, pending });
			if (!r || r.analysis != null) {
				// An analysis can't read a column that another analysis in this same edit hasn't
				// produced yet — we'd have to order and re-resolve mid-phase. Reject rather than
				// wire it to the wrong column.
				errors.push(`${tpType}: can't resolve ${field} = "${raw[field]}"; skipped.`);
				failed = true;
				break;
			}
			inputs[field] = r.colId;
			delete raw[field];
		}
		if (failed) continue;

		for (const field of f.array) {
			if (!(field in raw)) continue;
			const list = Array.isArray(raw[field]) ? raw[field] : [raw[field]];
			const ids = [];
			for (const item of list) {
				const r = resolveRef(item, { index, pending });
				if (!r || r.analysis != null) {
					errors.push(`${tpType}: can't resolve ${field} = "${item}"; skipped.`);
					failed = true;
					break;
				}
				ids.push(r.colId);
			}
			if (failed) break;
			inputs[field] = ids;
			delete raw[field];
		}
		if (failed) continue;

		// A column-valued param by name or id, like an input: an existing column only (one this
		// edit is about to add has no id yet). -1 / null keep their "use the default" meaning.
		for (const field of f.columnParams ?? []) {
			const v = raw[field];
			if (v == null || v === -1) continue;
			const r = resolveRef(v, { index, pending });
			if (!r || r.analysis != null) {
				errors.push(`${tpType}: can't resolve ${field} = "${v}"; skipped.`);
				failed = true;
				break;
			}
			raw[field] = r.colId;
		}
		if (failed) continue;

		const params = {};
		for (const [k, v] of Object.entries(raw)) {
			if (!f.params.includes(k)) {
				// Not fatal: drop the invented param and keep the node, which is nearly always
				// what the user wanted. Reported so it isn't a silent difference.
				errors.push(`${tpType}: ignored unknown parameter "${k}".`);
				continue;
			}
			params[k] = v;
		}

		// What this node WILL produce, so a plot in the same edit can point at it. Keys only —
		// the ids don't exist until the constructor runs.
		//
		// Per-Y outputs are keyed `${prefix}${yId}`, but the model was taught to name them
		// `${prefix}${Y column name}` (`cosinory_values`) — it has no way to know the id. Map
		// one to the other here, exactly as the build path's normalizer does.
		const yIds = inputs.yIN ?? inputs[f.array[0]] ?? [];
		const aliases = new Map();
		if (f.yOutKeyPrefix) {
			for (const yId of Array.isArray(yIds) ? yIds : [yIds]) {
				const n = nameOf.get(yId);
				if (n != null) aliases.set(`${f.yOutKeyPrefix}${n}`, `${f.yOutKeyPrefix}${yId}`);
			}
		}
		pending.push({ tpType, aliases, fixedOutKeys: new Set(f.fixedOut) });

		analyses.push({ tpType, inputs, params });
		const inputBits = Object.entries(inputs)
			.map(
				([k, v]) =>
					`${k}=${Array.isArray(v) ? v.map((i) => nameOf.get(i)).join(', ') : nameOf.get(v)}`
			)
			.join('; ');
		preview.push(`Add analysis: ${tpType}${inputBits ? ` (${inputBits})` : ''}`);
	}

	// ---- plots ----
	for (const pl of spec?.plots ?? []) {
		const type = pl?.type;
		const pf = facts.plots[type];
		if (!pf) {
			errors.push(`Unknown plot type "${type}"; skipped.`);
			continue;
		}
		const fields = pf.inputs;
		if (!fields.length) {
			errors.push(`Plot type "${type}" isn't supported for AI edits yet; skipped.`);
			continue;
		}
		const rawSeries = Array.isArray(pl.series) ? pl.series : pl.inputs ? [pl.inputs] : [];
		if (!rawSeries.length) {
			errors.push(`Plot "${type}" had no series; skipped.`);
			continue;
		}

		const name = typeof pl.name === 'string' && pl.name.trim() ? pl.name.trim() : type;
		const series = [];
		let failed = false;
		for (const s of rawSeries) {
			const refs = {};
			for (let i = 0; i < fields.length; i++) {
				const field = fields[i];
				const r = resolveRef(s?.[field], { index, pending });
				if (!r) {
					errors.push(`Plot "${type}": can't resolve ${field} = "${s?.[field]}"; skipped.`);
					failed = true;
					break;
				}
				refs[storageField(fields, i)] = r;
			}
			if (failed) break;
			const k = series.length;
			const encodings =
				s && typeof s === 'object'
					? draftSeriesEncodings(s, k, encodingCtx(type, `Plot "${name}" series ${k + 1}:`))
					: {};
			series.push({
				refs,
				kind: s?.kind === 'line' ? 'line' : 'points',
				label: s?.label,
				...(Object.keys(encodings).length ? { encodings } : {})
			});
		}
		if (failed) continue;

		plots.push({ type, name, series });
		const encoded = series.flatMap((s) => encodingWords(s.encodings, nameOfRef));
		preview.push(
			`Add plot: ${type} named "${name}" (${series.length} series${encoded.length ? `; ${encoded.join(', ')}` : ''})`
		);
	}

	// ---- changes to an existing analysis or plot ----
	//
	// One verb, two targets: `{analysis: 3, set: {...}}` tunes a node's params, `{plot: 2,
	// set: {...}}` restyles a plot by descriptor path. Both are checked against an allow-list
	// the APP produced (registry params / getSharedSchema paths) — never against anything the
	// model asserted.
	const byId = new Map((summary.analyses ?? []).map((a) => [a.id, a]));
	const plotById = new Map((summary.plots ?? []).map((p) => [p.id, p]));

	// Colour by / Size by on an EXISTING series: `{plot, series, colourBy, sizeBy}`. A spec
	// switches the channel on (or replaces its settings and column); null or false switches it
	// off. `series` is the index i of the plot.data[i] paths, or the series' label.
	function planSeriesEncodings(ch, target) {
		const entries = encodingEntries(ch);
		if (!entries.length) return;
		const plotWord = `Plot "${target.name || target.type}"`;
		const known = local?.plots?.[target.id];
		let i = null;
		if (Number.isInteger(ch.series) && ch.series >= 0) i = ch.series;
		else if (typeof ch.series === 'string' && known) {
			const hit = known.findIndex((r) => r.label === ch.series);
			if (hit >= 0) i = hit;
		}
		if (i == null || (known && i >= known.length)) {
			const labels = known?.map((r, k) => `${k}${r.label ? ` "${r.label}"` : ''}`).join(', ');
			errors.push(
				`${plotWord}: Colour by / Size by needs "series", the index of one of its series${
					labels ? ` (${labels})` : ''
				}; got ${JSON.stringify(ch.series ?? null)}. Skipped.`
			);
			return;
		}
		const where = `${plotWord} series ${i + 1}:`;
		const fields = {};
		const off = [];
		for (const [channel, value] of entries) {
			if (value === null || value === false) {
				off.push(channel);
				continue;
			}
			// The id is the series' own if this channel is on already, else the panel's next one;
			// only the live plot knows which, so applyEdit fills it in.
			const one = draftEncoding({ ...encodingCtx(target.type, where), channel, value, id: null });
			if (one) Object.assign(fields, one);
		}
		if (!off.length && !Object.keys(fields).length) return;
		changes.push({ plotId: target.id, series: i, encodings: fields, off });
		const bits = [
			...encodingWords(fields, nameOfRef),
			...off.map((channel) => `${channel} by off`)
		];
		preview.push(
			`Restyle ${target.type}${target.name ? ` "${target.name}"` : ''} series ${i + 1}: ${bits.join(', ')}`
		);
	}

	for (const ch of spec?.changes ?? []) {
		if (ch?.plot != null) {
			const target = plotById.get(ch.plot);
			if (!target) {
				errors.push(`Can't restyle plot ${ch.plot}: no such plot.`);
				continue;
			}
			const propByPath = new Map((target.props ?? []).map((p) => [p.path, p]));
			for (const [path, v] of Object.entries(ch?.set ?? {})) {
				const prop = propByPath.get(path);
				if (!prop) {
					errors.push(`${target.type}: "${path}" isn't a property of this plot.`);
					continue;
				}
				const bad = propertyIssue(prop, v);
				if (bad) {
					errors.push(`${target.type} ${path}: ${bad}`);
					continue;
				}
				changes.push({ plotId: target.id, path, value: v });
				preview.push(
					`Restyle ${target.type}${target.name ? ` "${target.name}"` : ''}: ${prop.label} = ${JSON.stringify(v)}`
				);
			}
			planSeriesEncodings(ch, target);
			continue;
		}

		const target = byId.get(ch?.analysis);
		if (!target) {
			errors.push(`Can't change analysis ${ch?.analysis}: no such node.`);
			continue;
		}
		const f = facts.tps[target.name];
		for (const [k, raw] of Object.entries(ch?.set ?? {})) {
			if (!f?.params.includes(k)) {
				errors.push(`${target.name}: can't set unknown parameter "${k}".`);
				continue;
			}
			let v = raw;
			if ((f.columnParams ?? []).includes(k) && v != null && v !== -1) {
				const r = resolveRef(v, { index, pending: [] });
				if (!r) {
					errors.push(`${target.name}: can't resolve ${k} = "${raw}"; not changed.`);
					continue;
				}
				v = r.colId;
			}
			changes.push({ tpId: target.id, key: k, value: v });
			const shown = v !== raw ? `"${nameOf.get(v) ?? v}"` : JSON.stringify(v);
			preview.push(`Change ${target.name} (#${target.id}): ${k} = ${shown}`);
		}
	}

	// ---- shading (light/dark bands) on an existing plot ----
	//
	// Expressed in CLOCK HOURS ("shade 18:00 → 06:00"), which is what a chronobiologist means
	// and all a model can sensibly know. It is NOT the field the plot stores: on a time axis
	// `startTimeHours` holds an absolute epoch-ms, so 18 would put the first band 18 ms after
	// 1970 and shade nothing. applyEdit converts to the axis's own units, because only it can
	// see the axis and the session's timezone.
	for (const b of spec?.bands ?? []) {
		const target = plotById.get(b?.plot);
		if (!target) {
			errors.push(`Can't shade plot ${b?.plot}: no such plot.`);
			continue;
		}
		if (!facts.plots[target.type]?.supportsBands) {
			errors.push(`A ${target.type} doesn't support shading; only some plot types do.`);
			continue;
		}
		const from = Number(b?.fromHour);
		const to = Number(b?.toHour);
		if (
			!Number.isFinite(from) ||
			!Number.isFinite(to) ||
			from < 0 ||
			from >= 24 ||
			to < 0 ||
			to >= 24
		) {
			errors.push(
				`Shading needs fromHour and toHour as clock hours 0–24 (got ${b?.fromHour}–${b?.toHour}).`
			);
			continue;
		}
		const durationHours = bandDuration(from, to);
		if (durationHours == null) {
			errors.push(`Shading from ${from}:00 to ${to}:00 covers nothing; skipped.`);
			continue;
		}
		const label = typeof b?.label === 'string' && b.label.trim() ? b.label.trim() : 'Night';
		bands.push({ plotId: target.id, fromHour: from, durationHours, label });
		const hh = (h) =>
			`${String(Math.floor(h)).padStart(2, '0')}:${String(Math.round((h % 1) * 60)).padStart(2, '0')}`;
		preview.push(
			`Shade ${target.type}${target.name ? ` "${target.name}"` : ''}: ${hh(from)}–${hh(to)} each day`
		);
	}

	return { analyses, plots, changes, bands, errors, warnings, preview };
}

/**
 * Where the FIRST shaded band starts, in the units the plot's x axis actually uses.
 *
 * This is the whole reason shading isn't just "set a property". `NightBandClass.startTimeHours`
 * means two different things depending on the axis, and the plot's own UI swaps between a
 * date-time picker and a number box to match:
 *
 *   - numeric x (hours since start): it IS the clock hour → 18.
 *   - time x (epoch ms): it's an absolute x VALUE, so 18 means 18 ms after 1970 — the band would
 *     land nowhere near the data and the renderer would step 24 h at a time across half a
 *     century to reach it.
 *
 * So for a time axis, find the first `fromHour` o'clock at or after the data starts, in the
 * x column's clock zone (core/columnTimeZone.js columnClock; a legacy session's one zone).
 * 18:00 is a LOCAL hour; using UTC would silently shift the shading by the offset, the kind
 * of error that looks plausible on screen.
 *
 * @param {object} inner the plot's data object (plot.plot)
 * @param {number} fromHour clock hour 0–24
 * @param {string} tz the clock zone: 'utc', a fixed offset or an IANA zone
 */
export function firstBandStart(inner, fromHour, tz) {
	const minX = inner?.xlims?.[0];
	if (!inner?.anyXdataTime) return fromHour; // numeric axis: the hour is the value
	if (!Number.isFinite(minX)) return fromHour; // no data yet — harmless; bands render off none

	const h = Math.floor(fromHour);
	const m = Math.round((fromHour % 1) * 60);
	// The same clock hour on the data's own first day, then step forward if that's already past.
	// On the wall clock of the zone (zones.js), never the computer's: the same on every machine.
	const zone = normalizeZone(tz) ?? 'utc';
	const day = Math.floor(instantToWallClock(minX, zone) / DAY_MS) * DAY_MS;
	const wall = day + (h * 60 + m) * 60000;
	const start = wallClockToInstant(wall, zone);
	return start < minX ? wallClockToInstant(wall + DAY_MS, zone) : start;
}

/**
 * Planned encoding fields with each column ref resolved to a real id. A channel whose column
 * did not survive (an output the node turned out not to make) is dropped, and said so.
 */
function resolvedEncodings(fields, resolve, where, errors) {
	const out = {};
	for (const channel of ENCODING_SPEC_CHANNELS) {
		const f = encodingFieldsOf(channel);
		const enc = fields?.[f.encoding];
		const ref = fields?.[f.column]?.refId;
		if (!enc || ref == null) continue;
		const id = resolve(ref);
		if (id === -1) {
			errors.push(`${where} its ${channel} column couldn't be wired; that encoding was dropped.`);
			continue;
		}
		out[f.column] = { refId: id };
		out[f.encoding] = { ...enc };
	}
	return out;
}

/** Plot JSON for `addPlot`, with every ref already a real column id. */
function plotData(plan, resolve, errors) {
	const data = plan.series.map((s, k) => {
		const entry = { ...seriesStyle(s.kind) };
		for (const [field, ref] of Object.entries(s.refs)) entry[field] = { refId: resolve(ref) };
		if (s.label) entry.label = s.label;
		if (s.encodings) {
			const where = `Plot "${plan.name}" series ${k + 1}:`;
			applySeriesEncodings(entry, resolvedEncodings(s.encodings, resolve, where, errors));
		}
		return entry;
	});
	return {
		name: plan.name,
		type: plan.type,
		x: 0,
		y: 0,
		width: 420,
		height: 300,
		plot: { data }
	};
}

/**
 * Colour by / Size by on an existing series, written into the plot's inner SNAPSHOT (so it
 * lands with the other edits of that plot in one setPlotInner, one undo step). The same JSON
 * the panel's checkbox and a wire produce: `colourBy: {refId}` and the settings, or both null
 * when switched off. A channel already on keeps its id (its canvas port and wire); a new one
 * takes the panel's next id (encodingHost.js nextEncodingId), written channel by channel so
 * size pairs with a colour switched on in the same breath.
 */
function applySeriesEncodingChange(inner, plot, c, resolve, errors) {
	const row = inner.data?.[c.series];
	const where = `Plot "${plot.name || plot.type}" series ${c.series + 1}:`;
	if (!row || typeof row !== 'object') {
		errors.push(`${where} no such series; its Colour by / Size by change was skipped.`);
		return;
	}
	for (const channel of c.off ?? []) {
		const f = encodingFieldsOf(channel);
		row[f.column] = null;
		row[f.encoding] = null;
	}
	const fields = resolvedEncodings(c.encodings, resolve, where, errors);
	for (const channel of ENCODING_SPEC_CHANNELS) {
		const f = encodingFieldsOf(channel);
		const enc = fields[f.encoding];
		if (!enc) continue;
		enc.id = row[f.encoding]?.id ?? nextEncodingId(inner, channel, row);
		applySeriesEncodings(row, { [f.column]: fields[f.column], [f.encoding]: enc });
	}
}

// Args a NEW node reads from its data until the user sets them, and the flag that says it is
// still doing so (unitAuto.svelte.js, binSizeAuto.svelte.js, periodRangeAuto.svelte.js,
// phaseReferenceAuto.svelte.js, dataFormatAuto.svelte.js).
const FOLLOWING_FLAG_OF = {
	unit: 'unitAuto',
	dataFormat: 'dataFormatAuto',
	phaseReference: 'phaseReferenceAuto',
	pgBinSize: 'pgBinSizeAuto',
	minPeriod: 'periodRangeAuto',
	maxPeriod: 'periodRangeAuto'
};

/**
 * Apply a plan. Two phases, because an analysis's output columns don't exist until its
 * TableProcess constructor runs — that's what mints them (and per-Y expansion with them). So we
 * add the analyses, read the ids the constructor chose, and only then wire the plots.
 *
 * The cost is that a plan with both lands as TWO undo entries rather than one: "undo the plots",
 * then "undo the analyses". The alternative is re-deriving each node's output keys here so
 * everything could go in a single batch — which is precisely the duplication that produced the
 * cosinorx bug. One extra keypress is the better trade.
 *
 * @returns {{ok: boolean, errors: string[], added: {analyses: number, plots: number, changes: number}}}
 */
export function applyEdit(plan) {
	const errors = [...(plan.errors ?? [])];

	// --- phase 1: analyses (the constructor materialises their outputs) ---
	let tps = [];
	if (plan.analyses.length) {
		const ops = plan.analyses.map(({ tpType, inputs, params }) => {
			const entry = appConsts.tableProcessMap.get(tpType);
			// Same recipe as the palette, so an AI-added node is indistinguishable from a
			// hand-added one — including the fresh `out` template the constructor fills in.
			const args = { ...buildTableProcessDefaults(entry, params), ...params, ...inputs };
			return { kind: 'addFreeTableProcess', tpType, args };
		});
		const inverse = applyOp({ kind: 'batch', ops });
		// The inverse batch carries the ids the constructor minted — the only way back to the
		// instances, since a batch returns inverses rather than the objects it made. op_batch
		// unshifts each inverse, so the list is reversed.
		const tpIds = [...(inverse?.ops ?? [])].reverse().map((o) => o.tpId);
		tps = tpIds.map((id) => core.tableProcesses.find((t) => t.id === id));
		if (tps.length !== plan.analyses.length || tps.some((t) => !t)) {
			// Shouldn't happen (addFreeTableProcess never no-ops), but wiring plots against a
			// mismatched list would be worse than stopping.
			errors.push('Some analyses could not be added; plots were skipped.');
			return {
				ok: false,
				errors,
				added: { analyses: tps.filter(Boolean).length, plots: 0, changes: 0 }
			};
		}
	}

	// --- phase 2: plots + param changes ---
	const resolve = (ref) => {
		if (ref.colId != null) return ref.colId;
		const tp = tps[ref.analysis];
		return tp?.args?.out?.[ref.outKey] ?? -1;
	};

	const ops = [];
	let skippedPlots = 0;
	for (const p of plan.plots) {
		// A symbolic ref that didn't survive (a fixed output key the node doesn't actually have)
		// would wire the series to -1 — an unwired plot that throws at render. Drop it and say so.
		const unresolved = p.series.some((s) => Object.values(s.refs).some((r) => resolve(r) === -1));
		if (unresolved) {
			errors.push(`Plot "${p.name}": its inputs couldn't be wired; skipped.`);
			skippedPlots++;
			continue;
		}
		ops.push({ kind: 'addPlot', plotData: plotData(p, resolve, errors) });
	}
	// Both restyles and shading rewrite a plot's inner, so they share ONE snapshot per plot,
	// taken once and emitted once at the end. Snapshotting per edit would read the same
	// unmutated live plot each time (the ops don't run until the batch below), and the last
	// setPlotInner would silently discard the others — shading a plot and setting its axis in
	// one breath would lose whichever came first.
	const inners = new Map(); // plotId -> the inner snapshot being built up
	const innerFor = (plot) => {
		if (!inners.has(plot.id)) {
			// DEEP copy, not just toJSON(). A plot's toJSON hands out its live $state arrays by
			// reference (`ylimsLeftIN: this.ylimsLeftIN`), so writing into the "snapshot" would
			// write straight through into the plot — before the op ran. setPlotInner would then
			// capture the ALREADY-mutated state as its undo point, and the restyle became
			// permanent: undo took the band away and left the axis limits behind.
			inners.set(plot.id, JSON.parse(JSON.stringify(plot.plot.toJSON())));
		}
		return inners.get(plot.id);
	};

	const innerEdits = new Map(); // plotId -> { plot, edits: [{ path, value }] } (inner paths)

	// Analysis params, and plot restyles. A restyle addresses the plot WRAPPER by path
	// ('width', 'plot.ylimsIN[0]'), so it splits two ways: a wrapper-level key is a plain
	// property op, anything under `plot.` goes into the inner snapshot.
	for (const c of plan.changes) {
		if (c.tpId != null) {
			// A value the node was reading from its data (a new Rayleigh test's unit, a new
			// periodogram's bin size, a new fit's period range) becomes the user's when an edit
			// names it, exactly as when they change the control by hand: the following ends in
			// the same undo step. Without this the node's next read of its data put its own
			// value back, and the edit did nothing.
			const flag = FOLLOWING_FLAG_OF[c.key];
			if (flag && core.tableProcesses.find((t) => t.id === c.tpId)?.args?.[flag]) {
				ops.push({ kind: 'setFreeTableProcessArg', tpId: c.tpId, key: flag, value: false });
			}
			ops.push({ kind: 'setFreeTableProcessArg', tpId: c.tpId, key: c.key, value: c.value });
			continue;
		}
		// A panel id names a facet panel; Phase 1 routes its edit to the generator it projects.
		const plot = ownerPlotOf(resolvePlotRef(c.plotId));
		if (!plot?.plot?.toJSON) {
			errors.push(`Couldn't restyle plot ${c.plotId}; it's no longer there.`);
			continue;
		}
		if (c.encodings) {
			applySeriesEncodingChange(innerFor(plot), plot, c, resolve, errors);
			continue;
		}
		if (!c.path.startsWith('plot.')) {
			ops.push({ kind: 'setPlotProperty', id: plot.id, key: c.path, value: c.value });
			continue;
		}
		// A whole-series colour change fans out to every slot the series draws with (line + points,
		// or a box's outline + fill), so "change the plot's colour" moves all of it — not just the
		// one slot a scoped `…line.colour` path would touch.
		const seriesMatch = SERIES_COLOUR_PATH.exec(c.path);
		if (seriesMatch) {
			const row = innerFor(plot).data?.[Number(seriesMatch[1])];
			if (!fanOutSeriesColour(row, c.value)) {
				errors.push(`Couldn't recolour a series of plot ${plot.id}; it has no colour to set.`);
			}
			continue;
		}
		// The path addresses the wrapper; the snapshot IS the inner, so drop the `plot.` head.
		// Collected per plot and applied below, all at once, so a paired field (an FFT's
		// period/frequency switch) converts its partners BEFORE any value the model gave for
		// them, whatever order the changes came in (plots/pairedEdits.js).
		if (!innerEdits.has(plot.id)) innerEdits.set(plot.id, { plot, edits: [] });
		innerEdits.get(plot.id).edits.push({ path: c.path.slice('plot.'.length), value: c.value });
	}
	for (const { plot, edits } of innerEdits.values()) {
		const applied = applyInnerEdits(innerFor(plot), edits, plot.plot.constructor);
		ops.push(...facetOverrideOps(plot, applied));
	}

	// Shading. Clock hours become axis units here, where the axis and timezone are visible.
	let skippedBands = 0;
	for (const b of plan.bands ?? []) {
		const plot = ownerPlotOf(resolvePlotRef(b.plotId));
		if (!plot?.plot?.toJSON) {
			errors.push(`Couldn't shade plot ${b.plotId}; it's no longer there.`);
			skippedBands++;
			continue;
		}
		const inner = innerFor(plot);
		// A shaded window is a REPEATING BAND OVERLAY (plan 2026-09-13 B5; `nightBands` is
		// only a migration input now). The mapping from the night-band shape to an overlay
		// lives in one place, OverlayClass.fromLegacyNightBand (what `addNightBand` calls),
		// so this writes exactly the JSON the plot itself would have produced.
		const overlay = OverlayClass.fromLegacyNightBand(plot.plot, {
			name: b.label,
			mode: 'repeating',
			enabled: true,
			repeatEveryHours: 24,
			nightDurationHours: b.durationHours,
			startTimeHours: firstBandStart(
				plot.plot,
				b.fromHour,
				plot.plot.overlayContext?.()?.xClockZone ?? getClockZone()
			),
			// The band starts at a clock time we computed, NOT at whenever the data happens
			// to begin — which is what useDataMin would mean.
			useDataMin: false
		});
		inner.overlays = [...(inner.overlays ?? []), overlay.toJSON()];
	}

	for (const [id, inner] of inners) ops.push({ kind: 'setPlotInner', id, inner });

	if (ops.length) applyOp({ kind: 'batch', ops });

	return {
		ok: true,
		errors,
		warnings: [...(plan.warnings ?? [])],
		added: {
			analyses: tps.length,
			plots: plan.plots.length - skippedPlots,
			changes: plan.changes.length,
			bands: (plan.bands?.length ?? 0) - skippedBands
		}
	};
}
