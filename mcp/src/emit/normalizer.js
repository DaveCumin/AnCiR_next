// Pure, dependency-free session normalizer (ADR 2026-07-15-static-session-emission).
//
// Turns an LLM-emitted session DRAFT (node types + column NAMES + loose args) into a
// canonical AnCiR `session.json` skeleton that opens in the GUI via `?loadFromURL=`.
// It does NOT run any analysis: it emits the structure + input data + PRE-ALLOCATED
// output columns/`out` wiring (with empty rawData), and the AnCiR GUI recomputes every
// analysis/generator output on load (verified end-to-end in the ADR).
//
// No app imports beyond the pure FormulaColumn grammar, no `core`, no vite: this runs unchanged in Node, a browser, or a
// Cloudflare Worker. That is the whole point — it removes the heavy engine from the
// session-creation path.
//
// Draft shape:
//   { id?, columns?: [{name, type?, values:number[], time_zone?}],
//     analyses?: [{name, args:{ xIN?, yIN?, ...params }}],
//     plots?:    [{type, inputs:{...}, overlays?:[...]}] }   // plots: minimal emit (see note)
//   A plot series may also carry `colourBy` / `sizeBy` (Colour by / Size by; encodings.js).
//
// Returns { session, warnings, errors } — a broken analysis is dropped with an error
// (mirroring the engine's discardTp) rather than poisoning the whole session.

// SESSION_VERSION is registry-derived (see schema.js): it's the app version gen-schema.js read
// when it built the catalogue, not a literal maintained by hand here — which is how it fell two
// versions behind the app before.
import { SCHEMA, PLOTS as plots_, ENCODINGS, columnIdFields, SESSION_VERSION } from './schema.js';
// Colour by / Size by on a draft series (pure; validated against the generated ENCODINGS).
import { draftSeriesEncodings, applySeriesEncodings } from './encodings.js';
// The app's FormulaColumn grammar, shared so the Worker refuses exactly what the GUI refuses.
// Pure and dependency-free like this file, so it bundles into the Worker unchanged.
import { validateFormulaTokens } from '../../../src/lib/utils/formulaExpression.js';
// The app's overlay spec (channel table + spec normaliser), shared for the same reason: a
// draft's plot overlays are refused exactly where add_plot and the GUI refuse them. Pure.
import { normalizeOverlaySpecs } from '../../../src/lib/components/plotbits/overlaySpec.js';
// The app's own rule for a new free-period fit's range (pure; periodRangeAuto.svelte.js applies
// it in the app, the MCP engine's fillOmittedArgs headless).
import { autoPeriodRange } from '../../../src/lib/utils/periodRangeDefaults.js';
// A Rayleigh test drafted without a `unit` reads it from its angle columns, as a node added
// from the palette does (the app's own rule).
import { inferAngleUnit } from '../../../src/lib/utils/angleUnit.js';
// A node with phase outputs drafted without a `phaseReference` reports clock time of day on a
// time x, as a node added from the palette does (the app's own rule; pure).
import { autoPhaseReference } from '../../../src/lib/utils/phaseReferenceDefaults.js';
// Params that name a column without being an input port (outputX, sortOnId): resolved from a
// name like xIN / yIN. The app's AI-edit planner reads the same list.
import { columnRefParamsOf } from '../../../src/lib/core/columnRefParams.js';
// A time column's text format and zone, read and refused as the app does (timeColumns.js).
import { timeTextFormat, columnZoneOf } from './timeColumns.js';
// The noise a NEW spectrum series or Rhythmicity Analysis node is tested against (pure).
import {
	NEW_RHYTHMICITY_BACKGROUNDS,
	newSpectrumSeriesFields
} from '../../../src/lib/utils/significanceBackgrounds.js';

// The free-period fits. A new one with no period range named starts where a node added from the
// palette or by the in-app AI edit does (autoPeriodRange, the app's own function): 1 to 30 h on
// a TIME x, and the Nyquist period to the record span on a NUMBER x with baked values. A range
// the model names is kept as given (either bound named: both as given, the other from the
// defaults). Written as numbers, so the engine and the ports compute with exactly what the
// session stores. A number x with no baked values (an analysis output, computed on load) gets
// the defaults (1 to 48), as a saved node with no range does.
const FREE_PERIOD_FITS = new Set(['Cosinor', 'RectangularWave', 'DoubleLogistic', 'FitFunction']);

// Per-series style slots, each with an explicit colour. Union across the types that read them:
//   Scatterplot: line, points · Periodogram: line, thresholdline, points
//   Correlogram: line, confidenceLine, points · MeanSEM: line, points
// A type ignores slots it doesn't read, so emitting the union is safe. The colour mirrors
// Quick-Plot's raw-series colour (plots/canonicalNodeViz.js RAW_COLOUR).
//
// AnCiR's Line/Points fromJSON used to read `json.colour` unguarded and drop the parent, so a
// missing slot — or a slot with no colour — threw, and importJson silently discarded the whole
// plot. That is FIXED upstream now (both default safely). We keep emitting explicit styles
// anyway: it costs nothing, and a session may well be opened by an older deployed AnCiR that
// still has the crash.
const STYLE_SLOTS = ['line', 'points', 'thresholdline', 'confidenceLine'];

// Series colours mirror Quick-Plot (plots/canonicalNodeViz.js): navy for raw/input data,
// terracotta for a fitted/derived curve.
const RAW_COLOUR = '#234154';
const FIT_COLOUR = '#BE796B';

/**
 * Style slots for one series. `kind:'line'` draws a connected curve (a fit); anything else
 * draws points (raw data). Mirrors Quick-Plot's scatterInner, so an emitted "data + fit" plot
 * looks like the one AnCiR's own Quick-Plot button produces.
 */
function seriesStyle(kind, colour) {
	const isLine = kind === 'line';
	const c = colour ?? (isLine ? FIT_COLOUR : RAW_COLOUR);
	const style = {
		// Every plot keeps colour in a different place, so emit the UNION and let each type read
		// the field it knows: line/points plots read `line`/`points`; the actogram reads a
		// TOP-LEVEL `colour`; the boxplot reads its own `boxPlot` slot. Emitting only line/points
		// (as this once did) is why "a pink actogram" put pink where the actogram never looks and
		// fell back to the palette. A type ignores the fields it doesn't read, so setting all of
		// them is safe.
		colour: c,
		line: { colour: c, draw: isLine, strokeWidth: isLine ? 2.5 : 2, stroke: 'solid' },
		points: { colour: c, draw: !isLine, radius: 3, shape: 'circle' },
		// Box outline and fill both in the asked colour (fill is drawn at low opacity, so it
		// reads as a light tint of the same hue rather than a second colour).
		boxPlot: { colour: c, fillColour: c }
	};
	// Slots only some plot types read; harmless elsewhere, and they must carry a colour.
	for (const slot of STYLE_SLOTS) style[slot] ??= { colour: c };
	return style;
}

/**
 * The field name a plot class actually STORES a series input under, given its i-th public
 * PORT name.
 *
 * These are two different vocabularies, and conflating them is what broke the actogram.
 * `defaultDataInputs` (which schema.plots[type].inputs mirrors) are the PORT names shown in
 * the UI: Actogram/Periodogram/FFT/Correlogram/CircularPhase advertise `time`/`values`. But
 * every one of those classes persists the series as generic `x`/`y` — their `fromJSON` reads
 * `json.x` / `json.y` and nothing else. AnCiR documents the convention in
 * plots/CircularPhase/CircularPhase.svelte: the workflow graph's edge detection
 * (ProcessNode.svelte.js) hardcodes `dp?.x?.refId` / `dp?.y?.refId` / `dp?.column?.refId`, so
 * series fields can't be arbitrary.
 *
 * Writing the PORT name instead produced a plot the class silently ignored: every input came
 * back `refId: -1`, so the actogram loaded unwired and then threw
 * "Cannot read properties of undefined (reading 'left')" out of LightBand at render.
 *
 * Two-input plots store x/y positionally; histogram's single input is stored under its own
 * name (`column`).
 */
function storageField(fields, i) {
	if (fields.length === 2) return i === 0 ? 'x' : 'y';
	return fields[i];
}

/** A blank AnCiR column descriptor owning its own rawData slot `id`. */
function columnDescriptor(id, name, type, timeFormat, timeZone) {
	return {
		id,
		name,
		type: type ?? 'number',
		// A time column needs its format, or it renders as a raw epoch number. Generators
		// normally stamp this when they compute; we bake their data, so we must emit it.
		...(timeFormat ? { timeFormat } : {}),
		// Per-column time zone: saved only when it is not 'utc', as the app's import does, so a
		// column with no zone saves exactly as before (timeColumns.js columnZoneOf).
		...(timeZone ? { timeZone } : {}),
		data: id,
		// The GUI expects this field present (empty string) — omitting it HANGS the workflow
		// load for free/source columns. NB: `tableProcessGUId` is a process-generated version
		// stamp (written during compute), NOT a static owner pointer — so `''` here is fine;
		// a process overwrites its own output columns' stamp when it computes. (An earlier note
		// blamed missing GUIDs for analyses not recomputing on load; that was disproven — the
		// real cause was a missing FIXED output column, cosinorx, now allocated in schema.js.
		// See ADR 2026-07-15-static-session-emission.)
		tableProcessGUId: '',
		producerNodeId: null,
		producerPort: null,
		producerArtifactKind: null,
		processes: []
	};
}

/**
 * @param {object} draft
 * @param {object} [opts]
 * @param {object} [opts.schema=SCHEMA] injected node schema (see schema.js) — swap for a
 *        registry-generated one without touching this logic.
 * @param {object} [opts.provenance] stamped into `session.generatedBy` — who built this
 *        session, so a user's copy can be traced back to the log line that made it. Injected
 *        rather than generated here on purpose: this function is PURE (same draft ⇒ byte-identical
 *        session), and a uuid/clock inside would destroy that. The caller owns both.
 * @returns {{session:object, warnings:string[], errors:string[]}}
 */
export function normalizeSession(
	draft,
	{ schema = SCHEMA, plots: plotSchemas = plots_, encodings = ENCODINGS, provenance = null } = {}
) {
	const warnings = [];
	const errors = [];

	const data = [];
	const rawData = {};
	const tableProcesses = [];
	const plots = [];

	// Column ids that are a RhythmicityAnalysis's OUTPUT — i.e. an already-computed spectrum
	// (period+power, lag+correlation, …). A periodogram/fft/correlogram PLOT computes a spectrum
	// FROM raw time-series, so feeding it these recomputes a spectrum of the spectrum and shows
	// nonsense (a user hit exactly this: a periodogram plot of values_1_period/values_1_power
	// peaked at ~6 h for a 20–28 h analysis). We retype such a plot to a scatterplot below. Only
	// RhythmicityAnalysis is tracked: its outputs are unambiguously a finished spectrum, so there
	// is no legitimate case where one feeds a spectrum plot.
	const rhythmicityOutputCols = new Set();

	let nextId = 0;
	const byName = new Map(); // column name -> id

	/**
	 * A name no other column has yet: `result`, then `result_1`, `result_2`, …
	 *
	 * Names are the ONLY way a draft refers to a column, so a duplicate name is not a cosmetic
	 * problem — it makes a column unreachable. Two Random nodes both produce `result`, and the
	 * name index kept only the first, so the second's column existed in the session with nothing
	 * able to point at it. Any request needing two generators of the same kind ("50 phases here,
	 * 50 there") was therefore unbuildable, however good the draft.
	 *
	 * `_N` rather than some new syntax because it's already the house convention the model is
	 * taught for Split's segments (`values_1`, `values_2`), so it costs no new vocabulary.
	 */
	const uniqueName = (name) => {
		if (name == null || !byName.has(name)) return name;
		for (let i = 1; ; i++) if (!byName.has(`${name}_${i}`)) return `${name}_${i}`;
	};

	const addColumn = (name, type, values, timeFormat, timeZone) => {
		const id = nextId++;
		const unique = uniqueName(name);
		data.push(columnDescriptor(id, unique, type, timeFormat, timeZone));
		// Inputs carry their values; outputs stay empty ([]) so the GUI recomputes them.
		rawData[id] = Array.isArray(values) ? values.slice() : [];
		if (unique != null) byName.set(unique, id);
		return id;
	};

	// Resolve a column reference (id, numeric string, or NAME) to a numeric id, or null.
	const resolveRef = (ref) => {
		if (typeof ref === 'number') return ref;
		if (typeof ref === 'string') {
			const t = ref.trim();
			if (/^-?\d+$/.test(t)) return Number(t);
			if (byName.has(ref)) return byName.get(ref);
			return null; // unresolved
		}
		return null;
	};

	// ---- 1. input columns (import_data) ----
	for (const c of draft.columns ?? []) {
		if (!c || typeof c.name !== 'string') {
			errors.push(`Skipped a column with no name.`);
			continue;
		}
		if (!Array.isArray(c.values)) {
			errors.push(`Column "${c.name}" has no numeric values[] — skipped.`);
			continue;
		}
		const issue = columnValuesIssue(c.name, c.type ?? 'number', c.values);
		if (issue) {
			errors.push(issue);
			continue;
		}
		// A time column: ISO text gets the format the app reads it with (without one the app shows
		// text times as blanks), and an optional zone (`time_zone`), refused when the app would not
		// know it. Text with no offset is then read in that zone; epoch ms and text with offsets
		// keep their instants and the zone names their clock (plan 3.2).
		let timeFormat = null;
		const zone = columnZoneOf(c);
		if (zone.error) {
			errors.push(`${zone.error} Skipped.`);
			continue;
		}
		if ((c.type ?? 'number') === 'time') {
			const fmt = timeTextFormat(c.name, c.values);
			if (fmt.error) {
				errors.push(`${fmt.error} Skipped.`);
				continue;
			}
			timeFormat = fmt.format;
		}
		addColumn(
			c.name,
			c.type ?? 'number',
			bakedValues(c.type ?? 'number', c.values),
			timeFormat,
			zone.zone
		);
	}

	// ---- 2. analyses (run_table_process) ----
	let tpId = 1000; // keep tp ids clear of column ids
	for (const spec of draft.analyses ?? []) {
		const name = spec?.name;
		const nodeSchema = schema[name];
		if (!nodeSchema) {
			errors.push(`Unknown analysis "${name}" — not in schema; skipped.`);
			continue;
		}

		// clone + flatten the common `params`/`inputs` wrapper mistake.
		const args = structuredClone(spec.args ?? {});
		for (const wrapper of ['params', 'inputs']) {
			const w = args[wrapper];
			if (w && typeof w === 'object' && !Array.isArray(w)) {
				for (const [k, v] of Object.entries(w)) if (args[k] == null) args[k] = v;
				delete args[wrapper];
			}
		}

		// resolve column refs on the declared input fields.
		const cif = columnIdFields(name);
		let refError = null;
		for (const f of cif.scalar) {
			if (args[f] == null) continue;
			const id = resolveRef(args[f]);
			if (id == null) refError = `${name}.${f}: no column named "${args[f]}"`;
			else args[f] = id;
		}
		for (const f of cif.array) {
			if (args[f] == null) continue;
			const list = Array.isArray(args[f]) ? args[f] : [args[f]]; // coerce scalar→array
			const ids = list.map(resolveRef);
			if (ids.some((id) => id == null))
				refError = `${name}.${f}: unresolved column ref in ${JSON.stringify(list)}`;
			else args[f] = ids;
		}
		for (const f of columnRefParamsOf(Object.keys(nodeSchema.params ?? {}))) {
			if (args[f] == null) continue;
			const id = resolveRef(args[f]);
			if (id == null) refError = `${name}.${f}: no column named "${args[f]}"`;
			else args[f] = id;
		}
		if (refError) {
			errors.push(`${refError}. Available: ${[...byName.keys()].join(', ') || '(none)'}. Skipped.`);
			continue;
		}

		// FormulaColumn keeps its column refs INSIDE args.tokens ({type:'col', id}), out of reach
		// of columnIdFields, and its text tokens are a formula the GUI parses on load. Resolve the
		// refs (a name or an id) and run the app's own grammar check (SEC-1): a token outside the
		// grammar, such as a JavaScript payload in a text token, is refused HERE, so a session
		// minted by the Worker can never carry one. The GUI refuses it again on load regardless.
		if (name === 'FormulaColumn') {
			const tokens = Array.isArray(args.tokens)
				? args.tokens.map((t) =>
						t && t.type === 'col' ? { ...t, id: resolveRef(t.id) ?? t.id } : t
					)
				: args.tokens;
			const bad = Array.isArray(tokens)
				? tokens.find((t) => t && t.type === 'col' && !Number.isInteger(t.id))
				: null;
			if (bad) {
				errors.push(
					`FormulaColumn: no column named "${bad.id}". Available: ${[...byName.keys()].join(', ') || '(none)'}. Skipped.`
				);
				continue;
			}
			const formulaErr = validateFormulaTokens(tokens ?? []);
			if (formulaErr) {
				errors.push(`FormulaColumn: ${formulaErr} Skipped.`);
				continue;
			}
			args.tokens = tokens;
		}

		if (FREE_PERIOD_FITS.has(name) && args.minPeriod == null && args.maxPeriod == null) {
			const xCol = data.find((c) => c.id === args.xIN);
			const range = xCol
				? autoPeriodRange({
						type: xCol.type,
						getData: () => rawData[xCol.data] ?? rawData[xCol.id] ?? []
					})
				: null;
			if (range) Object.assign(args, range);
		}

		// A stated unit is kept. Without one, and with no time wired (the values are then
		// weights and `unit` is unused), the unit comes from the values that hold data now.
		if (
			name === 'RayleighTest' &&
			args.unit == null &&
			!(Number.isInteger(args.timeIN) && args.timeIN >= 0)
		) {
			const yIds = Array.isArray(args.yIN) ? args.yIN : [args.yIN];
			const unit = inferAngleUnit(
				yIds.map((id) => rawData[id] ?? []),
				args.period ?? 24
			);
			if (unit) args.unit = unit;
		}

		// A stated phase reference is kept. Without one, a node that has the param follows its
		// x: clock time of day on a time column, hours after the first sample otherwise.
		if ('phaseReference' in (nodeSchema.params ?? {}) && args.phaseReference == null) {
			args.phaseReference = autoPhaseReference(data.find((c) => c.id === args.xIN));
		}

		// A drafted Rhythmicity Analysis is a NEW node: red-noise backgrounds unless named, as
		// its definition's newNodeArgs give one added from the palette or by the engine. The
		// schema's params are the saved-session defaults (white), filled below.
		if (name === 'RhythmicityAnalysis') {
			for (const [k, v] of Object.entries(NEW_RHYTHMICITY_BACKGROUNDS)) args[k] ??= v;
		}

		// A drafted Correlation is a NEW node, and the retired 'auto' (a normality pre-test picks
		// the method) is kept only for sessions saved with it: a draft that names it gets the new
		// node's method, said in a warning. An omitted method is filled below (the catalogue
		// default is the new node's 'spearman').
		if (name === 'Correlation' && args.method === 'auto') {
			args.method = nodeSchema.params.method;
			warnings.push(
				`Correlation: method "auto" is retired (it chose the method from a normality pre-test); used "${args.method}". Name "spearman" or "pearson".`
			);
		}

		// fill omitted params from defaults (without clobbering supplied values).
		for (const [k, v] of Object.entries(nodeSchema.params ?? {})) {
			if (args[k] == null) args[k] = structuredClone(v);
		}

		// Units bridge for Split on a TIME axis. A boundary reaches the Split node as an absolute
		// epoch-ms VALUE (it compares against the x column's stored epoch-ms), but the model can't
		// know those, so it speaks in one of two human conventions — and the entry's TYPE says which:
		//   • NUMBER → HOURS from the start of the recording (an offset: "14 days" → 336). Needs the
		//     baked start value to become epoch-ms. This is the original bridge; without it a user's
		//     periodograms went blank (336 ms landed on the first sample).
		//   • STRING → an absolute ISO DATE (a calendar question: "before/after 21 Aug"). Converted by
		//     Date.parse alone — no recording start, no rawData — so it also works where the data isn't
		//     baked. Only meaningful on a time column; on a relative-number axis a calendar date has no
		//     referent, so decline with a warning rather than emit a silent no-op split.
		// String-vs-number is unambiguous, so both conventions coexist in the one `splitTimes` array.
		if (name === 'Split' && Array.isArray(args.splitTimes) && args.splitTimes.length) {
			const xCol = data.find((c) => c.id === args.xIN);
			const isTime = xCol?.type === 'time';
			const raw = rawData[args.xIN];
			const asMs = (v) => (typeof v === 'number' ? v : Date.parse(v));
			const haveBounds = Array.isArray(raw) && raw.length;
			const startMs = haveBounds ? asMs(raw[0]) : NaN;
			const endMs = haveBounds ? asMs(raw[raw.length - 1]) : NaN;

			args.splitTimes = args.splitTimes.map((entry) => {
				if (typeof entry === 'string') {
					if (!isTime) {
						warnings.push(
							`Split: "${entry}" is a calendar date, but the split column isn't a time column — leaving it unconverted.`
						);
						return entry;
					}
					if (!/\d{4}/.test(entry)) {
						warnings.push(`Split: "${entry}" has no year — give a full date like 2024-08-21.`);
						return entry;
					}
					const ms = Date.parse(entry);
					if (!Number.isFinite(ms)) {
						warnings.push(`Split: couldn't read the date "${entry}" — give it as e.g. 2024-08-21.`);
						return entry;
					}
					return ms;
				}
				// A number is hours-from-start; only a TIME axis needs the conversion (a relative-number
				// axis takes the value literally, as before).
				if (isTime) {
					if (Number.isFinite(startMs)) return startMs + Number(entry) * 3600000;
					warnings.push(`Split: couldn't read the start time, so split points may be misplaced.`);
				}
				return entry;
			});

			// A converted split that lands outside the recording means the model's value wasn't what we
			// assumed — surface it rather than emit a silent no-op split.
			if (isTime && Number.isFinite(startMs) && Number.isFinite(endMs)) {
				if (args.splitTimes.some((t) => typeof t === 'number' && (t <= startMs || t >= endMs))) {
					warnings.push(
						`Split: a split point falls outside the recording — check the date, or that an offset is given as HOURS from the start.`
					);
				}
			}
		}

		// A group's outcomes must be one row PER SUBJECT — a single-row input to a ChiSquared
		// comparison is the "1111111000" bug: the model squeezed "7 of 10" into one concatenated
		// number instead of ten 0/1 values, so the test runs on one degenerate row. Catch it even if
		// the prompt guidance didn't (models still slip); warn rather than block.
		if (name === 'ChiSquared') {
			for (const id of [args.xIN, args.yIN]) {
				if (id == null || id === -1) continue;
				const raw = rawData[id];
				if (Array.isArray(raw) && raw.length === 1) {
					const col = data.find((c) => c.id === id);
					warnings.push(
						`ChiSquared: column "${col?.name ?? id}" has only ONE value — a group's outcomes must be one row per subject (e.g. "7 of 10" is ten values [1,1,1,1,1,1,1,0,0,0]), not the digits concatenated into a single number.`
					);
				}
			}
		}

		// semantic validation (the guards the engine gets for free by executing the node).
		const vErr = nodeSchema.validate ? nodeSchema.validate(args) : null;
		if (vErr) {
			errors.push(`${name}: ${vErr}. Skipped.`);
			continue;
		}

		// Computed-output nodes (Split, LongToWide, MovingAnalysis, …) derive their keys from
		// the args — and, for LongToWide, from the baked data — so give the schema a way to
		// read column values. Anything it still can't work out is a warning, not a guess: a
		// wrong key yields an analysis that silently never fills in.
		const outCtx = {
			getValues: (id) => rawData[id],
			// Join Data pairs value columns by NAME, so its output keys need the names.
			getName: (id) => data.find((c) => c.id === id)?.name
		};
		const issue = nodeSchema.dynamicIssue?.(args, outCtx);
		if (issue) warnings.push(`${name}: ${issue}; those outputs may not compute on load.`);

		// Generators: BAKE outputs so a downstream analysis sees populated inputs at load
		// (GUI regeneration is timing-fragile for generator→analysis chains — see ADR).
		// Returns a { outKey: number[] } map, or null when no baking is available yet.
		const baked = nodeSchema.generate ? nodeSchema.generate(args) : null;
		if (nodeSchema.generate && !baked)
			warnings.push(
				`${name}: generator outputs not baked (no generate()); downstream analyses may not compute on load.`
			);

		// PRE-ALLOCATE output columns + `out` wiring (required — see ADR Test C).
		const out = {};
		for (const { key, type, timeFormat } of nodeSchema.out(args, outCtx)) {
			const values = baked && Array.isArray(baked[key]) ? baked[key] : undefined;
			const colName = outputColumnName(name, key, args, byName);
			// Analyses: empty rawData → GUI recomputes. Generators: baked values.
			out[key] = addColumn(colName, type, values, timeFormat);
		}

		// Remember a RhythmicityAnalysis's outputs so a spectrum plot fed by them can be caught
		// and retyped to a scatterplot (see rhythmicityOutputCols).
		if (name === 'RhythmicityAnalysis')
			for (const id of Object.values(out)) rhythmicityOutputCols.add(id);

		tableProcesses.push({
			id: tpId++,
			name,
			displayName: nodeSchema.displayName ?? name,
			args: { ...args, out },
			refTPId: null
		});
	}

	// ---- 3. plots ----
	// A plot's series are NOT flat column ids: each is a wrapper `{ refId: <columnId> }`
	// inside the plot's inner `{ data: [...] }`. We emit that minimal inner shape — the same
	// one Quick-Plot uses (plots/canonicalNodeViz.js plotDataFromSpec), which every plot
	// class's fromJSON is explicitly tested to accept while keeping its own default
	// padding/axes (plots/plotFromJSONRobustness.test.js). The Plot constructor defaults
	// name/x/y/width/height, so we only position them so they don't stack.
	let plotId = 5000;
	let plotSlot = 0;
	const columns = data; // the session's columns (the series loop below has its own `data`)
	for (const p of draft.plots ?? []) {
		const pSchema = plotSchemas[p.type];
		if (!pSchema) {
			// Data View was removed in v82.0 (a Table shows a plot's computed data or a node's
			// results now, opened from the app). It is deliberately NOT aliased to a Table: the
			// engine builds Columns tables only, and a draft asking for a Data View meant
			// something else, so the model is told what exists instead.
			const removed =
				p.type === 'dataview'
					? ' Data View was removed; to show columns as a table use "tableplot" with a list of columns.'
					: '';
			errors.push(
				`Unknown plot type "${p.type}".${removed} Available: ${Object.keys(plotSchemas).join(', ')}. Skipped.`
			);
			continue;
		}

		const refsOf = (v) => (Array.isArray(v) ? v : [v]).map(resolveRef);
		let inner = null;

		if (p.type === 'tableplot') {
			// tableplot takes a bare list of columns, not x/y series.
			const raw = Array.isArray(p.inputs) ? p.inputs : Object.values(p.inputs ?? {});
			const ids = refsOf(raw.flat());
			if (ids.some((id) => id == null)) {
				errors.push(`Plot "tableplot": unresolved column ref — skipped.`);
				continue;
			}
			inner = { columnRefs: ids, showCol: ids.map(() => true) };
		} else {
			// A plot holds N series (plot.data[]), which is how "raw data + fitted curve" is
			// drawn. Accept either `series: [{x,y,label?,kind?}, …]` or the single-series
			// shorthand `inputs: {x,y}` — the latter is just one series.
			const specs = Array.isArray(p.series) && p.series.length ? p.series : [p.inputs ?? {}];
			const data = [];
			let bad = null;

			for (const spec of specs) {
				const series = {};
				for (let i = 0; i < pSchema.inputs.length; i++) {
					const field = pSchema.inputs[i]; // PORT name (what the draft/user says)
					const store = storageField(pSchema.inputs, i); // what the plot class READS
					// Accept either vocabulary from the draft. The prompt teaches the port names,
					// but a model that reaches for the generic x/y (its worked example is a
					// scatterplot) means the same thing, and refusing that costs the user a plot.
					const ref = Array.isArray(spec)
						? spec[i]
						: (spec?.[field] ?? (field === store ? undefined : spec?.[store]));
					if (ref == null) continue;
					const id = resolveRef(ref);
					if (id == null) bad ??= `${p.type}.${field}: no column named "${ref}"`;
					else series[store] = { refId: id };
				}
				if (bad) break;
				if (Object.keys(series).length === 0) {
					bad ??= `${p.type}: a series wired nothing (expected ${pSchema.inputs.join(', ')})`;
					break;
				}
				if (spec?.label != null) series.label = String(spec.label);
				series.yAxis = 'left';
				Object.assign(series, seriesStyle(spec?.kind, spec?.colour));
				// A drafted spectrum series is NEW: red-noise background (and a periodogram's
				// alpha, so its line is drawn), stored so the ports reproduce it.
				Object.assign(series, newSpectrumSeriesFields(p.type));
				// Colour by / Size by: the app's own series fields, or an error naming why not
				// (only that encoding is dropped; see encodings.js).
				if (spec && typeof spec === 'object' && !Array.isArray(spec)) {
					// Asking for the line to be coloured means wanting a line: a "points" series
					// draws none, so applySeriesEncodings draws it (the points stay).
					applySeriesEncodings(
						series,
						draftSeriesEncodings(spec, data.length, {
							plotType: p.type,
							plotSchemas,
							encodings,
							resolveRef,
							data: columns,
							rawData,
							where: `Plot "${p.name ?? p.type}" series ${data.length + 1}:`,
							errors,
							warnings
						})
					);
				}
				data.push(series);
			}

			if (bad) {
				errors.push(
					`Plot ${bad}. Available: ${[...byName.keys()].join(', ') || '(none)'}. Skipped.`
				);
				continue;
			}
			inner = { data };

			// A boxplot exists to COMPARE groups, so its significance bars ("show the differences")
			// are on by default — the same default Quick-Plot's GroupComparison boxplot uses. The
			// class itself defaults them OFF, and the minimal inner we emit never turned them on,
			// so an AI "boxplot showing the differences" came out with no sig bars. The model can
			// still say showSigBars:false to suppress them.
			if (p.type === 'boxplot') inner.showSigBars = p.showSigBars ?? true;
		}

		// Safety net for the "spectrum of a spectrum" mis-wire: a periodogram/fft/correlogram
		// plot computes its spectrum FROM raw time-series, so one fed a RhythmicityAnalysis output
		// (already a computed spectrum) is wrong. Retype it to a scatterplot — the stored series
		// is `{x, y}` either way (storageField maps both), so nothing else has to change. Only
		// triggers on RhythmicityAnalysis outputs, where there is no legitimate reading.
		let finalType = p.type;
		if (
			(p.type === 'periodogram' || p.type === 'fft' || p.type === 'correlogram') &&
			inner?.data?.some(
				(s) => rhythmicityOutputCols.has(s?.x?.refId) || rhythmicityOutputCols.has(s?.y?.refId)
			)
		) {
			finalType = 'scatterplot';
			warnings.push(
				`Plot "${p.name ?? p.type}": a ${p.type} plot computes a spectrum from raw data, but this one was given already-computed RhythmicityAnalysis outputs — shown as a scatterplot of period vs power instead.`
			);
		}

		// Reference lines / shaded bands, as add_plot takes them. Validated per plot against the
		// generated schema's table (plots[type].overlays, the class's overlayCapabilities), so
		// a bad overlay is dropped with an error and the plot it was on is kept.
		if (p.overlays != null && inner && finalType !== 'tableplot') {
			const overlays = draftOverlays(p.overlays, finalType, plotSchemas, resolveRef, data, errors);
			if (overlays) inner.overlays = overlays;
		} else if (p.overlays != null) {
			errors.push(overlaysUnsupported(finalType, plotSchemas));
		}

		plots.push({
			id: plotId++,
			name: p.name ?? pSchema.displayName ?? p.type,
			type: finalType,
			// Park plots clear of the auto-laid-out data/analysis chain (which starts near
			// x≈350) and stagger them so they don't stack. Cosmetic only — the user can hit
			// "Tidy layout"; the Plot constructor would otherwise default these to 350/150,
			// landing on top of the analysis nodes.
			x: 1200 + (plotSlot % 2) * 560,
			y: 80 + Math.floor(plotSlot / 2) * 320,
			width: 500,
			height: 250,
			plot: inner
		});
		plotSlot++;
	}

	const session = {
		rawData,
		data,
		plots,
		tableProcesses,
		storedValues: {},
		chainRefs: [],
		nodeNotes: {},
		notes: [],
		groups: [],
		composites: [],
		orphanProcesses: [],
		nodeLayout: {}, // omitted → GUI auto-lays-out
		// appState omitted → GUI keeps its defaults (no "Restoring settings" needed)
		version: SESSION_VERSION,
		// Provenance, next to the version: it says where this session CAME FROM, which is the
		// only way to tie a session someone sends us to the request that built it (join on
		// sessionId against the Worker's logs). Absent ⇒ a human built it; we never invent one.
		...(provenance ? { generatedBy: provenance } : {})
	};

	return { session, warnings, errors };
}

/** The draft error for overlays on a plot type without them, naming the plots that have them. */
function overlaysUnsupported(type, plotSchemas) {
	const hosts = Object.entries(plotSchemas)
		.filter(([, s]) => s?.overlays)
		.map(([id]) => id)
		.sort();
	return `Plot "${type}" does not support overlays. Plots that do: ${hosts.join(', ') || '(none)'}. Overlays dropped.`;
}

/**
 * A draft plot's `overlays` as overlay JSON (the shape the GUI's OverlayClass loads), or null
 * when the plot type has none (an error is pushed). The allowed kinds and forms are the keys of
 * the schema's `plots[type].overlays` table; each overlay is normalised on its own by the app's
 * pure spec normaliser, so one bad overlay costs only itself (an error says which and why).
 * Columns resolve by NAME (or id) and must exist.
 */
function draftOverlays(list, type, plotSchemas, resolveRef, data, errors) {
	const table = plotSchemas[type]?.overlays;
	if (!table) {
		errors.push(overlaysUnsupported(type, plotSchemas));
		return null;
	}
	if (!Array.isArray(list)) {
		errors.push(`Plot "${type}": overlays must be a list. Overlays dropped.`);
		return null;
	}
	const caps = { line: Object.keys(table.line ?? {}), band: Object.keys(table.band ?? {}) };
	const resolveCol = (ref) => {
		const id = resolveRef(ref);
		if (id == null || !data.some((c) => c.id === id)) {
			throw new Error(`no column named ${JSON.stringify(String(ref))}`);
		}
		return id;
	};
	const out = [];
	list.forEach((spec, i) => {
		try {
			out.push(...normalizeOverlaySpecs([spec], resolveCol, caps, { plot: type }));
		} catch (e) {
			// The spec normaliser numbers the one overlay it saw as overlays[0].
			const msg = String(e?.message ?? e);
			const where = msg.startsWith('overlays[0]')
				? msg.replace('overlays[0]', `overlays[${i}]`)
				: `overlays[${i}]: ${msg}`;
			errors.push(`Plot "${type}": ${where.replace(/\.?$/, '.')} Overlay dropped.`);
		}
	});
	return out;
}

/**
 * Is a literal `columns[]` entry's data actually usable? Returns an error message, or null.
 *
 * Until this existed, the only check was `Array.isArray(values)`, so the CONTENTS were never
 * looked at. A model asked for 100 phases emitted them as ONE run-together token blob —
 * `values: ["00.20.40.60000000000000010.8…"]` — which is an array, passed, and became a
 * 400-character string sitting in a column typed "number". Every downstream stage was blameless:
 * the wiring was valid, the plot resolved, and the user got a Rayleigh plot of one non-number.
 * Silent, confident, and completely wrong.
 *
 * Hand-typing long numeric arrays is the failure mode here (models are bad at it, and the prompt
 * already tells them not to), so the message names the generators instead of just complaining.
 * It reaches the model through the repair round, which is what makes this self-correcting rather
 * than merely honest.
 *
 * Deliberately does NOT try to rescue the blob by splitting it. There is no way to know where
 * `0.60000000000000001` ends and `0.8` begins without guessing, and a plausible reconstruction
 * of fabricated data is the worst outcome available: it would look right.
 */
/**
 * The values a column is baked with. A number column's numeric STRINGS ("1.5", which
 * columnValuesIssue accepts) are stored as the numbers they spell, and a blank or
 * whitespace-only cell as null (Number(" ") is 0, not missing). Baked as text, the app read
 * them as text: Correlation's sums concatenated ("0" + "1" + "2") and Pearson reported
 * r = 0.99999999 for data whose r is 0.93 (STAT-U4). Other types keep their values as given.
 */
export function bakedValues(type, values) {
	if (type !== 'number') return values;
	return values.map((v) => {
		if (typeof v !== 'string') return v;
		return v.trim() === '' ? null : Number(v);
	});
}

function columnValuesIssue(name, type, values) {
	if (!values.length) return `Column "${name}" has an empty values[] — skipped.`;

	// A blank is legitimate missing data in any column; only non-blanks must parse.
	const blank = (v) => v == null || v === '';
	const describe = (v) =>
		typeof v === 'string' && v.length > 40
			? `a ${v.length}-character string ("${v.slice(0, 30)}…")`
			: JSON.stringify(v);

	if (type === 'number') {
		const i = values.findIndex((v) => !blank(v) && !Number.isFinite(Number(v)));
		if (i !== -1)
			return `Column "${name}" is type "number" but values[${i}] is ${describe(values[i])}, not a number. Every value must be a plain JSON number, one per element — do NOT run them together into a single string. To GENERATE data use the Random, SequenceColumn or SimulatedData analyses rather than typing values; only use "columns" for data the user actually gave you. Skipped.`;
	}

	if (type === 'time') {
		const i = values.findIndex(
			(v) => !blank(v) && !Number.isFinite(Number.isFinite(Number(v)) ? Number(v) : Date.parse(v))
		);
		if (i !== -1)
			return `Column "${name}" is type "time" but values[${i}] is ${describe(values[i])}, which is neither an ISO timestamp nor an epoch number. Skipped.`;
	}

	return null;
}

/** Human-ish name for a pre-allocated output column. Per-Y keys borrow the source name. */
function outputColumnName(nodeName, key, args, byName) {
	const idToName = new Map([...byName.entries()].map(([n, i]) => [i, n]));
	// yIN is normally coerced to an id array upstream — but ONLY for nodes that declare it as an
	// input. A model that hallucinates a `yIN` onto a node without one (a generator, say) leaves
	// a raw scalar here, and `.map` on it threw an uncaught TypeError that took the whole request
	// down (surfacing in the browser as "Failed to fetch"). Coerce defensively: scalar → [scalar],
	// absent → []. A stray id simply matches no output-key suffix, so naming is unaffected.
	const yInRaw = args.yIN;
	const yIds = (Array.isArray(yInRaw) ? yInRaw : yInRaw == null ? [] : [yInRaw]).map(Number);
	const nameOf = (id) => idToName.get(Number(id)) ?? String(id);

	// Join Data's `joined_<columnId>` (the id is an A or B value column, not a yIN): name it
	// after that column, joined_temperature, as the catalogue's output note promises.
	const joined = nodeName === 'JoinData' ? /^joined_(\d+)$/.exec(key) : null;
	if (joined) return `joined_${nameOf(joined[1])}`;

	// `${yid}_${suffix}` — the id LEADS: RhythmicityAnalysis's `1_period`, Split's `1_2`.
	//
	// Checked FIRST because Split's keys are `${yid}_${segment}` and both rules match one:
	// `1_1` read as trailing gives prefix "1_" + name → `1_values`, while its sibling `1_2`
	// falls through to this rule and becomes `values_2`. One Split, two naming conventions, and
	// the model can't guess either. The id-leads reading is the right one whenever it applies —
	// `cosinory_1` doesn't start with digits, so the prefix nodes are unaffected.
	const leading = /^(\d+)_(.+)$/.exec(key);
	if (leading && yIds.includes(Number(leading[1]))) return `${nameOf(leading[1])}_${leading[2]}`;

	// `${prefix}${yid}` — the 'prefix' nodes: cosinory_1 → cosinory_values.
	const trailing = /^(.*?)(\d+)$/.exec(key);
	if (trailing && yIds.includes(Number(trailing[2]))) return `${trailing[1]}${nameOf(trailing[2])}`;

	return key;
}
