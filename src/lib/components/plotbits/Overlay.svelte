<script module>
	import { Column as ColumnClass } from '$lib/core/Column.svelte';
	import { isInvalidValue } from '$lib/utils/stats.js';
	import {
		FORMS,
		PAIRED_FORMS,
		OVERLAY_POSITION_CAP as POSITION_CAP,
		channelsFor,
		allowedForms,
		coerceForm,
		capabilitiesOf
	} from './overlaySpec.js';
	import { facetPanelOverlayRows } from './overlayFacetRows.js';

	// One family for everything that is "geometry positioned by values" on a
	// plot: reference LINES and shaded BANDS (plan 2026-09-13, part B; moved out
	// of Scatterplot by the overlays plan 2026-10-15). A night band is a band of
	// form `repeating`; a 95% CI is a band of form `ribbon`; an alert time is a
	// vertical line. What differs between them is only WHICH channels exist, and
	// that is decided by (kind, form) in overlaySpec.js.
	//
	// The class is the whole contract: the Overlays tab, the plotbits renderers
	// and the canvas port emitter all read it and never each other, so the
	// names here are load-bearing (`channelsFor`, `setWire`, `addWire`,
	// `removeWire`, `setTyped`, `values`, `positions`, `capped`, `geometry`,
	// `warning`, `domainExtension`, `getLegendItem`, `toJSON`/`fromJSON`,
	// `fromLegacyNightBand`).
	//
	// The class reads its HOST plot (`parentPlot`) only through the contract in
	// overlayHost.js: `overlays` (for "Line N" naming), `overlaySeriesColour()`
	// (the ribbon's default fill), `overlayXValueFor(column)` (x channels on a
	// time axis), `overlayXTransform(v)` (stored x to axis x when drawing, FFT),
	// `overlayContext()` (repeating bands, legacy night bands) and the class's
	// `overlayCapabilities` (which forms the host allows).

	/** Position-style channels are collapsed to finite uniques and cut here (overlaySpec.js). */
	export const OVERLAY_POSITION_CAP = POSITION_CAP;

	let _overlayCounter = 0;

	// Only for a store that has just been emptied (the headless engine's fresh session,
	// mcp/src/engine/session.js): ids then restart at 0 so the same build gives the same ids.
	// Never call it while any overlay is still live: it would hand out a held id again.
	export function resetOverlayIdCounter() {
		_overlayCounter = 0;
	}

	const MS_PER_HOUR = 3600000;

	/** Colours for reference lines: explicit, never the series identity map. */
	const LINE_PALETTE = ['#2C2C2C', '#C0392B', '#2980B9', '#27AE60', '#8E44AD'];
	const BAND_FILL_DEFAULT = '#2C2C2C30'; // the NightBand grey
	const RIBBON_FILL_FALLBACK = '#4682B430';
	const EDGE_COLOUR_DEFAULT = '#2C2C2C';

	const toFinite = (v) => {
		if (isInvalidValue(v)) return null;
		const n = typeof v === 'number' ? v : Number(v);
		return Number.isFinite(n) ? n : null;
	};

	/** '#RRGGBB' → '#RRGGBBAA'; anything else → null. */
	function withAlpha(hex, alphaByte) {
		if (typeof hex !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(hex)) return null;
		return hex + alphaByte;
	}

	export class OverlayClass {
		/** Forms per kind, in the order the panel offers them. */
		static FORMS = FORMS;

		/**
		 * The ordered channel list for a (kind, form), each
		 * `{ key, axis: 'x'|'y', dynamic, display }` with display like 'at (x)'.
		 * Repeating bands have no channels; an unknown pair gives [].
		 */
		static channelsFor(kind, form) {
			return channelsFor(kind, form);
		}

		static defaultForm(kind) {
			return OverlayClass.FORMS[kind]?.[0] ?? 'vertical';
		}

		/** The fill a band of this form starts with; ribbon borrows the host's series colour. */
		static defaultFillFor(parent, form) {
			if (form !== 'ribbon') return BAND_FILL_DEFAULT;
			const first = parent?.overlaySeriesColour?.();
			return withAlpha(first, '33') ?? RIBBON_FILL_FALLBACK;
		}

		parentPlot = $state();
		id;
		kind; // 'line' | 'band' — fixed for the overlay's lifetime
		name = $state('');
		form = $state('vertical');
		enabled = $state(true);
		label = $state(''); // legend entry when non-empty

		// Line style.
		colour = $state('#2C2C2C');
		strokeWidth = $state(1.5);
		stroke = $state('5, 5'); // STROKE_STYLES vocabulary (Line.svelte)

		// Band style.
		fill = $state(BAND_FILL_DEFAULT);
		edge = $state(false);
		edgeColour = $state(EDGE_COLOUR_DEFAULT);
		edgeWidth = $state(1);

		// Repeating band fields, exactly NightBand's.
		repeatEveryHours = $state(24);
		nightDurationHours = $state(12);
		startTimeHours = $state(0);
		useDataMin = $state(true);

		// Keyed by channel key; only keys valid for the current form exist.
		// Each value is `{ columns: ColumnClass[], typed: number[] }`, and a
		// channel is wired OR typed, never both (see setWire/setTyped).
		channels = $state({});

		constructor(parent, dataIN) {
			this.parentPlot = parent;
			// The id is the overlay's canvas identity: its ports are named
			// `ov<id>_<key>` and the right-click picker / history ops address it by
			// that name. A saved id therefore SURVIVES fromJSON (history replay,
			// session load, a facet panel's projected copy); only a brand-new overlay mints one, and the
			// counter always stays above every id it has seen so a re-minted id can
			// never collide with a restored one.
			const savedId = dataIN?.id;
			this.id = Number.isInteger(savedId) && savedId >= 0 ? savedId : _overlayCounter++;
			_overlayCounter = Math.max(_overlayCounter, this.id + 1);
			this.kind = dataIN?.kind === 'band' ? 'band' : 'line';

			const sameKind = (parent?.overlays ?? []).filter((o) => o?.kind === this.kind).length;
			this.name = dataIN?.name ?? `${this.kind === 'line' ? 'Line' : 'Band'} ${sameKind + 1}`;

			// A form the host does not allow becomes the host's first form of the kind
			// (every form, on a host that declares no capabilities).
			this.form =
				coerceForm(capabilitiesOf(parent), this.kind, dataIN?.form) ??
				OverlayClass.defaultForm(this.kind);

			this.enabled = dataIN?.enabled ?? true;
			this.label = dataIN?.label ?? '';

			this.colour = dataIN?.colour ?? LINE_PALETTE[sameKind % LINE_PALETTE.length];
			this.strokeWidth = dataIN?.strokeWidth ?? 1.5;
			this.stroke = dataIN?.stroke ?? '5, 5';

			this.fill = dataIN?.fill ?? OverlayClass.defaultFillFor(parent, this.form);
			this.edge = dataIN?.edge ?? false;
			this.edgeColour = dataIN?.edgeColour ?? EDGE_COLOUR_DEFAULT;
			this.edgeWidth = dataIN?.edgeWidth ?? 1;

			this.repeatEveryHours = dataIN?.repeatEveryHours ?? 24;
			this.nightDurationHours = dataIN?.nightDurationHours ?? 12;
			this.startTimeHours = dataIN?.startTimeHours ?? 0;
			this.useDataMin = dataIN?.useDataMin ?? true;

			// Channels: one empty slot per valid key, then whatever the json holds
			// for those keys (a saved channel that no longer fits the form is dropped).
			// Only the FIRST saved column is kept: a channel holds one column, and a
			// legacy multi-column `at` is split by fromJSONSplit before it gets here.
			for (const { key } of OverlayClass.channelsFor(this.kind, this.form)) {
				const saved = dataIN?.channels?.[key];
				this.channels[key] = {
					columns: (saved?.columns ?? [])
						.filter((c) => c?.refId != null)
						.slice(0, 1)
						.map((c) => ColumnClass.fromJSON({ refId: c.refId })),
					typed: (saved?.typed ?? []).map(toFinite).filter((v) => v != null)
				};
			}
		}

		// ---- form ----------------------------------------------------------

		/**
		 * Change the form, swapping channel keys IN PLACE: keys the new form
		 * shares keep their wires/typed values, dropped keys vanish (and with
		 * them their canvas ports), new keys start empty. A form that does not
		 * belong to this kind, or that the host does not allow, is ignored.
		 */
		setForm(form) {
			if (!allowedForms(capabilitiesOf(this.parentPlot), this.kind).includes(form)) return;
			if (form === this.form) return;
			const wasDefaultFill = this.fill === OverlayClass.defaultFillFor(this.parentPlot, this.form);
			const keep = new Set(OverlayClass.channelsFor(this.kind, form).map((c) => c.key));
			for (const key of Object.keys(this.channels)) {
				if (!keep.has(key)) delete this.channels[key];
			}
			for (const key of keep) {
				if (!this.channels[key]) this.channels[key] = { columns: [], typed: [] };
			}
			this.form = form;
			if (this.kind === 'band' && wasDefaultFill) {
				this.fill = OverlayClass.defaultFillFor(this.parentPlot, form);
			}
		}

		/** The channel spec `{ key, axis, dynamic, display }` for a key of the current form, or null. */
		channelSpec(key) {
			return OverlayClass.channelsFor(this.kind, this.form).find((c) => c.key === key) ?? null;
		}

		// ---- wiring --------------------------------------------------------

		/** Replace the channel's wires with one column; typed values are cleared. */
		setWire(key, refId) {
			const ch = this.channels[key];
			if (!ch) return;
			ch.columns = [new ColumnClass({ refId })];
			ch.typed = [];
		}

		/**
		 * Kept for API compatibility with the dynamic-`at` era: every channel is
		 * single now, so this is `setWire` (a second wire replaces the first).
		 */
		addWire(key, refId) {
			this.setWire(key, refId);
		}

		removeWire(key, refId) {
			const ch = this.channels[key];
			if (!ch) return;
			ch.columns = ch.columns.filter((c) => c.refId !== refId);
		}

		/**
		 * Type values into the channel; wires are cleared. Accepts a number, a
		 * number[] or a comma-separated string; tokens that are not finite
		 * numbers are ignored.
		 */
		setTyped(key, numbersOrString) {
			const ch = this.channels[key];
			if (!ch) return;
			let raw;
			if (Array.isArray(numbersOrString)) raw = numbersOrString;
			else if (typeof numbersOrString === 'string') raw = numbersOrString.split(',');
			else raw = [numbersOrString];
			ch.typed = raw.map(toFinite).filter((v) => v != null);
			ch.columns = [];
		}

		wiredRefIds(key) {
			return (this.channels[key]?.columns ?? []).map((c) => c.refId);
		}

		// ---- resolution ----------------------------------------------------

		/**
		 * The finite numbers a channel provides, in order: wired → the column's
		 * data (null/blank/NaN skipped; on a facet panel only the panel's rows of
		 * its generator's own per-series metric), typed → the typed list, neither → [].
		 * An x-axis channel's values go through the host's
		 * `overlayXValueFor(column)` when it has one (Scatterplot: an
		 * hours-from-origin column lands on the time axis exactly as series x does).
		 */
		values(key) {
			return this.rows(key).filter((v) => v != null);
		}

		/**
		 * A channel's values ROW BY ROW, a blank (null/blank/NaN) kept as null so the
		 * row positions survive: what paired channels (start/end, lower/upper) and a
		 * ribbon's x/lower/upper are zipped from, dropping a row when any side of it
		 * is blank. Filtering each channel first would shift every later value onto
		 * the wrong partner. A typed list has no blanks and is returned as is.
		 */
		rows(key) {
			const ch = this.channels[key];
			if (!ch) return [];
			const col = ch.columns[0];
			if (!col) return ch.typed.slice();
			const spec = this.channelSpec(key);
			const all = typeof col?.getData === 'function' ? (col.getData() ?? []) : [];
			// On a facet panel, the generator's own per-series metric gives only this panel's
			// series (overlayFacetRows.js); anything else gives every row.
			const rows = facetPanelOverlayRows(this.parentPlot, col.refId);
			const data = rows ? rows.map((i) => all[i]) : all;
			const toAxis = spec?.axis === 'x' ? (this.parentPlot?.overlayXValueFor?.(col) ?? null) : null;
			const out = [];
			for (const raw of data) {
				const v = toFinite(raw);
				out.push(v == null ? null : toAxis ? toAxis(v) : v);
			}
			return out;
		}

		/** True when the user has put something into the channel: a wire or a typed value. */
		hasInput(key) {
			const ch = this.channels[key];
			return !!ch && (ch.columns.length > 0 || ch.typed.length > 0);
		}

		#isPositionChannel(key) {
			return this.kind === 'line' && key === 'at';
		}

		#uniques(list) {
			// Local scratch, never reactive state: a plain Set is right here.
			// eslint-disable-next-line svelte/prefer-svelte-reactivity
			const seen = new Set();
			const out = [];
			for (const v of list) {
				if (seen.has(v)) continue;
				seen.add(v);
				out.push(v);
			}
			return out;
		}

		/**
		 * `values(key)` as they are drawn: the `at` channel is collapsed to
		 * uniques and capped; a paired channel (start/end, lower/upper) lists its
		 * side of the distinct bands, capped (see #distinctPairs); ribbon channels
		 * are returned whole.
		 */
		positions(key) {
			const vals = this.values(key);
			if (this.form === 'ribbon') return vals;
			const pair = this.#pairOf(key);
			if (pair) {
				const side = pair.indexOf(key) === 0 ? 'lo' : 'hi';
				return this.#distinctPairs(...pair)
					.slice(0, OVERLAY_POSITION_CAP)
					.map((p) => p[side]);
			}
			const base = this.#isPositionChannel(key) ? this.#uniques(vals) : vals;
			return base.slice(0, OVERLAY_POSITION_CAP);
		}

		/** `{ shown, total }` so the panel can say "showing the first 50". */
		capped(key) {
			const pair = this.#pairOf(key);
			const total = pair
				? this.#distinctPairs(...pair).length
				: this.#isPositionChannel(key)
					? this.#uniques(this.values(key)).length
					: this.values(key).length;
			const shown = this.form === 'ribbon' ? total : Math.min(total, OVERLAY_POSITION_CAP);
			return { shown, total };
		}

		/** The [k0, k1] pair a key belongs to on this band form, or null. */
		#pairOf(key) {
			const pair = this.kind === 'band' ? PAIRED_FORMS[this.form] : null;
			return pair && pair.includes(key) ? pair : null;
		}

		/**
		 * The distinct non-empty bands of a paired channel, in row order, UNCAPPED:
		 * k0[i] with k1[i] by row (a row blank on either side dropped), ordered lo <= hi,
		 * empty pairs skipped, repeats dropped.
		 * Deduped before the cap, so a start/end column repeated on every row (a
		 * lights-off time per sample) shows all of its bands, not those in its
		 * first 50 rows.
		 */
		#distinctPairs(k0, k1) {
			// Paired by ROW, then a row with a blank on either side is dropped (rows()).
			const a = this.rows(k0);
			const b = this.rows(k1);
			const n = Math.min(a.length, b.length);
			// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local scratch, not state
			const seen = new Set();
			const out = [];
			for (let i = 0; i < n; i++) {
				if (a[i] == null || b[i] == null) continue;
				const lo = Math.min(a[i], b[i]);
				const hi = Math.max(a[i], b[i]);
				if (!(hi > lo)) continue; // an empty pair draws nothing (NightBand skipped these too)
				const sig = `${lo}|${hi}`;
				if (seen.has(sig)) continue;
				seen.add(sig);
				out.push({ lo, hi });
			}
			return out;
		}

		// ---- geometry ------------------------------------------------------

		#pairedSegments(k0, k1, n0, n1) {
			return this.#distinctPairs(k0, k1)
				.slice(0, OVERLAY_POSITION_CAP)
				.map(({ lo, hi }) => ({ [n0]: lo, [n1]: hi }));
		}

		// NightBand's repeating maths, ported verbatim: `startTimeHours` is in
		// AXIS units (ms when x is time, because the control is a date picker
		// there), while `nightDurationHours`/`repeatEveryHours` are hours and
		// scale to ms on a time axis.
		#repeatingSegments(ctx) {
			// What `ctx` leaves out comes from the host's own draw context.
			const host =
				ctx?.xDomainMin == null ||
				ctx?.xDomainMax == null ||
				ctx?.xIsTime == null ||
				(this.useDataMin && ctx?.xAnchorMin == null)
					? (this.parentPlot?.overlayContext?.() ?? {})
					: {};
			const minX = ctx?.xDomainMin ?? host.xDomainMin;
			const maxX = ctx?.xDomainMax ?? host.xDomainMax;
			const isTime = ctx?.xIsTime ?? host.xIsTime ?? false;
			if (!Number.isFinite(minX) || !Number.isFinite(maxX)) return [];

			const bandWidth = isTime ? this.nightDurationHours * MS_PER_HOUR : this.nightDurationHours;
			const step = isTime ? this.repeatEveryHours * MS_PER_HOUR : this.repeatEveryHours;
			if (!(step > 0) || !(bandWidth > 0)) return [];
			// Following the data: the cycle is anchored at the DATA minimum (the domain's
			// automatic ends carry a little room for markers, which must not shift the phase),
			// and continued backwards across that room so the pattern reaches the axis.
			let bandStart = this.useDataMin
				? (ctx?.xAnchorMin ?? host.xAnchorMin ?? minX)
				: this.startTimeHours;
			if (this.useDataMin && Number.isFinite(bandStart) && bandStart > minX) {
				bandStart -= Math.ceil((bandStart - minX) / step) * step;
			}
			if (!Number.isFinite(bandStart)) return [];

			const segments = [];
			while (bandStart < maxX) {
				const bandEnd = bandStart + bandWidth;
				if (bandEnd > minX && bandStart < maxX) {
					segments.push({ x0: Math.max(bandStart, minX), x1: Math.min(bandEnd, maxX) });
				}
				bandStart += step;
			}
			return segments;
		}

		#ribbon() {
			// Zipped by ROW: a row blank in any of the three channels is dropped from all
			// three, so they stay parallel (rows()).
			const x = this.rows('x');
			const lower = this.rows('lower');
			const upper = this.rows('upper');
			if (x.length !== lower.length || x.length !== upper.length || x.length === 0) {
				return { x: [], lower: [], upper: [] };
			}
			const toAxis = this.#xTransform() ?? ((v) => v);
			// A point whose x the host cannot place is dropped from all three channels too.
			const out = { x: [], lower: [], upper: [] };
			x.forEach((v, i) => {
				if (v == null || lower[i] == null || upper[i] == null) return;
				const ax = toAxis(v);
				if (ax == null) return;
				out.x.push(ax);
				out.lower.push(lower[i]);
				out.upper.push(upper[i]);
			});
			return out;
		}

		/**
		 * The host's `overlayXTransform(v)` as a function, or null for identity. It maps a
		 * STORED x value to the axis value it is drawn at, or null when it has no place on the
		 * axis (FFT: positions are stored as periods in hours and drawn at 1/p while the axis
		 * shows frequency; p <= 0 is dropped). Only drawing reads it: the channels, the saved
		 * JSON and the warnings stay in the stored units. Repeating bands are already in axis
		 * units (they are built from the host's draw context) and never go through it.
		 */
		#xTransform() {
			const host = this.parentPlot;
			if (typeof host?.overlayXTransform !== 'function') return null;
			return (v) => {
				const ax = host.overlayXTransform(v);
				return typeof ax === 'number' && Number.isFinite(ax) ? ax : null;
			};
		}

		#axisXPositions(list) {
			const toAxis = this.#xTransform();
			if (!toAxis) return list;
			const out = [];
			for (const v of list) {
				const ax = toAxis(v);
				if (ax != null) out.push(ax);
			}
			return out;
		}

		#axisXSegments(segments) {
			const toAxis = this.#xTransform();
			if (!toAxis) return segments;
			const out = [];
			for (const { x0, x1 } of segments) {
				const a = toAxis(x0);
				const b = toAxis(x1);
				if (a == null || b == null) continue;
				// 1/p reverses the order of the edges; keep x0 <= x1 as the segments promise.
				out.push({ x0: Math.min(a, b), x1: Math.max(a, b) });
			}
			return out;
		}

		/**
		 * What to draw, as plain data, in AXIS units: x values go through the host's
		 * `overlayXTransform` when it has one (see #xTransform). `ctx` =
		 * `{ xDomainMin, xDomainMax, xAnchorMin, xIsTime }` (only repeating bands read it; a
		 * missing field falls back to the host's `overlayContext()`).
		 *
		 *   line             → { kind:'line', orientation:'vertical'|'horizontal', positions:number[] }
		 *   band vertical    → { kind:'band', form, segments:[{x0,x1}] }   (start[i] with end[i])
		 *   band repeating   → { kind:'band', form, segments:[{x0,x1}] }   (NightBand maths)
		 *   band horizontal  → { kind:'band', form, segments:[{y0,y1}] }   (lower[i] with upper[i])
		 *   band ribbon      → { kind:'band', form, x:[], lower:[], upper:[] } (equal lengths, or all empty)
		 */
		geometry(ctx = {}) {
			if (this.kind === 'line') {
				const at = this.positions('at');
				return {
					kind: 'line',
					orientation: this.form,
					positions: this.form === 'vertical' ? this.#axisXPositions(at) : at
				};
			}
			switch (this.form) {
				case 'vertical':
					return {
						kind: 'band',
						form: 'vertical',
						segments: this.#axisXSegments(this.#pairedSegments('start', 'end', 'x0', 'x1'))
					};
				case 'horizontal':
					return {
						kind: 'band',
						form: 'horizontal',
						segments: this.#pairedSegments('lower', 'upper', 'y0', 'y1')
					};
				case 'repeating':
					return { kind: 'band', form: 'repeating', segments: this.#repeatingSegments(ctx) };
				case 'ribbon':
				default:
					return { kind: 'band', form: 'ribbon', ...this.#ribbon() };
			}
		}

		// ---- warnings ------------------------------------------------------

		// Read-only, in the seriesHealth.js house style (requirement / actual /
		// remedy where there is one). A PRISTINE overlay (nothing wired, nothing
		// typed) is silent, like an unwired series: it is not broken, just not
		// filled in yet. Repeating never warns.
		warning = $derived.by(() => {
			const specs = OverlayClass.channelsFor(this.kind, this.form);
			if (specs.length === 0) return null;
			if (!specs.some((c) => this.hasInput(c.key))) return null;

			for (const { key } of specs) {
				if (this.values(key).length === 0) {
					return `${this.name} cannot be drawn: ${key} has no values`;
				}
			}

			if (this.form === 'ribbon') {
				// Rows, not finite values: a blank is dropped with its row, not a mismatch.
				const nx = this.rows('x').length;
				const nl = this.rows('lower').length;
				const nu = this.rows('upper').length;
				if (nx !== nl || nx !== nu) {
					return (
						`${this.name} cannot be drawn: x, lower and upper must provide the same number of values, ` +
						`but x has ${nx}, lower has ${nl} and upper has ${nu}`
					);
				}
				return null;
			}

			for (const { key } of specs) {
				const { shown, total } = this.capped(key);
				if (total > shown) {
					// A paired form counts bands (start/end pairs), the same number on both keys.
					if (this.kind === 'band' && PAIRED_FORMS[this.form]) {
						return `${this.name} has ${total} bands; showing the first ${shown}`;
					}
					const where = specs.length > 1 ? ` ${key}` : '';
					return `${this.name} has ${total}${where} positions; showing the first ${shown}`;
				}
			}

			const pair = PAIRED_FORMS[this.form];
			if (pair) {
				const n0 = this.rows(pair[0]).length;
				const n1 = this.rows(pair[1]).length;
				if (n0 !== n1) {
					return `${this.name}: ${pair[0]} has ${n0} values and ${pair[1]} has ${n1}; extra values are ignored`;
				}
			}
			return null;
		});

		// ---- axis limits ---------------------------------------------------

		#extent(list) {
			if (list.length === 0) return null;
			let lo = Infinity;
			let hi = -Infinity;
			for (const v of list) {
				if (v < lo) lo = v;
				if (v > hi) hi = v;
			}
			return [lo, hi];
		}

		/**
		 * The positions a line of geometry `g` is DRAWN at: a horizontal line's go through the
		 * host's `overlayHorizontalLineAt(v)` when it has one (the y each is drawn at, or null
		 * to skip it: CWT skips a period outside the range it is computed over, which it never
		 * widens). Only drawing reads this; geometry(), the range note and the domain extension
		 * keep every stored position, so the note can say a mark is not drawn.
		 */
		drawnLinePositions(g, host = this.parentPlot) {
			if (g?.orientation !== 'horizontal' || typeof host?.overlayHorizontalLineAt !== 'function')
				return g?.positions ?? [];
			const out = [];
			for (const v of g.positions ?? []) {
				const y = host.overlayHorizontalLineAt(v);
				if (typeof y === 'number' && Number.isFinite(y)) out.push(y);
			}
			return out;
		}

		/**
		 * `{ x: [min,max]|null, y: [min,max]|null }` from what would be drawn, so
		 * the plot can widen its AUTO limits and never leave a reference mark
		 * off-screen. Empty when disabled, when nothing resolves, and always for
		 * repeating (which clamps itself to the domain).
		 */
		domainExtension() {
			const none = { x: null, y: null };
			if (!this.enabled || this.form === 'repeating') return none;
			const g = this.geometry({});
			if (g.kind === 'line') {
				const ext = this.#extent(g.positions);
				return g.orientation === 'vertical' ? { x: ext, y: null } : { x: null, y: ext };
			}
			if (g.form === 'ribbon') {
				return { x: this.#extent(g.x), y: this.#extent([...g.lower, ...g.upper]) };
			}
			if (g.form === 'vertical') {
				return { x: this.#extent(g.segments.flatMap((s) => [s.x0, s.x1])), y: null };
			}
			return { x: null, y: this.#extent(g.segments.flatMap((s) => [s.y0, s.y1])) };
		}

		// ---- legend --------------------------------------------------------

		/** One legend item when labelled, else null. Bands use Legend.svelte's rect swatch (`boxplot`). */
		getLegendItem() {
			const label = (this.label ?? '').trim();
			if (!label) return null;
			if (this.kind === 'line') {
				return {
					label,
					elements: [
						{ type: 'line', color: this.colour, strokeWidth: this.strokeWidth, stroke: this.stroke }
					]
				};
			}
			return {
				label,
				elements: [
					{
						type: 'boxplot',
						fillColor: this.fill,
						fillOpacity: 1,
						color: this.edge ? this.edgeColour : 'none'
					}
				]
			};
		}

		// ---- persistence ---------------------------------------------------

		toJSON() {
			const channels = {};
			for (const [key, ch] of Object.entries(this.channels)) {
				channels[key] = {
					columns: ch.columns.map((c) => ({ refId: c.refId })),
					typed: ch.typed.slice()
				};
			}
			return {
				id: this.id,
				name: this.name,
				kind: this.kind,
				form: this.form,
				enabled: this.enabled,
				label: this.label,
				colour: this.colour,
				strokeWidth: this.strokeWidth,
				stroke: this.stroke,
				fill: this.fill,
				edge: this.edge,
				edgeColour: this.edgeColour,
				edgeWidth: this.edgeWidth,
				repeatEveryHours: this.repeatEveryHours,
				nightDurationHours: this.nightDurationHours,
				startTimeHours: this.startTimeHours,
				useDataMin: this.useDataMin,
				channels
			};
		}

		// `json` may be absent or partial; the constructor's `??` guards keep
		// every default, and channel columns are rebuilt from refId ONLY (see the
		// Scatterplot.svelte note on why saved column fields must not be replayed).
		static fromJSON(parent, json) {
			return new OverlayClass(parent, json ?? undefined);
		}

		/**
		 * Session-load variant of fromJSON that honours the one-column rule: a
		 * saved Line whose `at.columns` holds N > 1 entries (the dynamic-`at` era,
		 * before 2026-09-18) becomes N Line overlays, one column each. The first
		 * keeps the saved id, name, label and style; the others are copies with a
		 * fresh id and the usual "Line N" name (counted from the lines already in
		 * `parent` plus the first), sharing the style and label. Anything else
		 * (a single or unwired line, a typed line, any band) is one overlay, as
		 * fromJSON. The caller pushes the result onto `parent.overlays` in order.
		 */
		static fromJSONSplit(parent, json) {
			const first = OverlayClass.fromJSON(parent, json);
			const saved = (json?.channels?.at?.columns ?? []).filter((c) => c?.refId != null);
			if (first.kind !== 'line' || saved.length <= 1) return [first];
			// Copies share everything but identity and the column. `name` is minted
			// explicitly because the constructor's counter only sees overlays that
			// are already in the parent, and none of these are yet.
			const shared = { ...first.toJSON() };
			delete shared.id;
			delete shared.name;
			delete shared.channels;
			const lineCount = (parent?.overlays ?? []).filter((o) => o?.kind === 'line').length + 1;
			const rest = saved.slice(1).map((c, i) => {
				const copy = new OverlayClass(parent, {
					...shared,
					channels: { at: { columns: [{ refId: c.refId }], typed: [] } }
				});
				copy.name = `Line ${lineCount + i + 1}`;
				return copy;
			});
			return [first, ...rest];
		}

		/**
		 * Migrate a saved NightBand: mode 'repeating' → a repeating band with the
		 * four fields; mode 'custom' → a vertical band whose start/end are typed
		 * from `customBands` (`{startTime, durationHours}` or the older
		 * `{startTime, endTime}`), with durations scaled to ms on a time axis as
		 * NightBand did. `name`, `colour` → `fill` and `enabled` are kept.
		 */
		static fromLegacyNightBand(parent, json) {
			const nb = json ?? {};
			const base = {
				kind: 'band',
				name: nb.name ?? 'Night',
				fill: nb.colour ?? BAND_FILL_DEFAULT,
				enabled: nb.enabled ?? true
			};
			if (nb.mode !== 'custom') {
				return new OverlayClass(parent, {
					...base,
					form: 'repeating',
					repeatEveryHours: nb.repeatEveryHours ?? 24,
					nightDurationHours: nb.nightDurationHours ?? 12,
					startTimeHours: nb.startTimeHours ?? 0,
					useDataMin: nb.useDataMin ?? true
				});
			}
			const msPerUnit = parent?.overlayContext?.()?.xIsTime ? MS_PER_HOUR : 1;
			const start = [];
			const end = [];
			for (const band of nb.customBands ?? []) {
				const s = toFinite(band?.startTime);
				if (s == null) continue;
				let e = toFinite(band?.endTime);
				const dur = toFinite(band?.durationHours);
				if (dur != null) e = s + dur * msPerUnit;
				if (e == null || !(e > s)) continue;
				start.push(s);
				end.push(e);
			}
			return new OverlayClass(parent, {
				...base,
				form: 'vertical',
				channels: { start: { typed: start }, end: { typed: end } }
			});
		}
	}
</script>

<script>
	// Component half: the Overlays-tab block (`which="controls"`) and the plot-side
	// rendering (`which="plot"`), both driven entirely by the model above.
	import Column from '$lib/core/Column.svelte';
	import Line from '$lib/components/plotbits/Line.svelte';
	import Band from '$lib/components/plotbits/Band.svelte';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import NumberWithUnits from '$lib/components/inputs/NumberWithUnits.svelte';
	import ColourPicker from '$lib/components/inputs/ColourPicker.svelte';
	import { commitObjectEdit } from '$lib/plots/plotEdits.js';
	import DateTimeHrs from '$lib/components/inputs/DateTimeHrs.svelte';
	import Editable from '$lib/components/inputs/Editable.svelte';
	import Icon from '$lib/icons/Icon.svelte';
	import { tooltip as attachTooltip } from '$lib/utils/tooltip.js';
	import { removeOverlayWithUndo } from '$lib/plots/seriesDelete.js';
	import {
		overlayClipPrefix,
		overlayRangeNote,
		overlayLegendNote,
		overlayXNote
	} from './overlayDisplay.js';

	let {
		/** the OverlayClass instance */
		overlay,
		/** the host plot's inner data object (see overlayHost.js for the contract it meets) */
		inner,
		which = 'controls'
	} = $props();
	// Prefix for the ids that tie each channel's label to its column picker.
	const labelUid = $props.id();

	const FORM_LABELS = {
		vertical: 'Vertical',
		horizontal: 'Horizontal',
		ribbon: 'Ribbon',
		repeating: 'Repeating'
	};

	const channelSpecs = $derived(OverlayClass.channelsFor(overlay?.kind, overlay?.form));
	const isTimeX = $derived(!!inner?.overlayContext?.()?.xIsTime);
	// The clock zone a typed time or a band start is read in: the host's x column's
	// (per-column time zone, phase 2). Null falls back to DateTimeHrs's own default.
	const xClockZone = $derived(inner?.overlayContext?.()?.xClockZone ?? null);
	// The forms this host offers for the overlay's kind, and whether it has a legend.
	const formChoices = $derived(allowedForms(capabilitiesOf(inner), overlay?.kind));
	const hasLegend = $derived(capabilitiesOf(inner)?.legend !== false);
	// Block notes: the mark falls outside a range the host will not widen (decision Q7), and
	// a label that cannot show because the plot's legend is off.
	const rangeNote = $derived(overlay && inner ? overlayRangeNote(inner, overlay) : null);
	const legendNote = $derived(overlay && inner ? overlayLegendNote(inner, overlay) : null);
	// How the host reads an x position when that differs from the axis as shown (FFT: periods).
	const xNote = $derived(overlay && inner ? overlayXNote(inner, overlay) : null);

	// The EMPTY picker (shown while a channel is unwired): a blank wrapper column
	// that is NOT in the model. Once it resolves to a real column the wire goes in
	// through the API, the wired column's own picker takes the slot, and the blank
	// is replaced (its picker re-mounted via `blankGen`) so that if the wire is
	// later removed the slot reads empty again. Plain objects on purpose: the
	// blank is scratch, and a Column must not be constructed inside an effect (see
	// the vault note on derived_inert).
	const blanks = {};
	let blankGen = $state({});
	function blankFor(key) {
		if (!blanks[key]) blanks[key] = new ColumnClass({ refId: -1 });
		return blanks[key];
	}
	function resetBlank(key) {
		blanks[key] = new ColumnClass({ refId: -1 });
		blankGen[key] = (blankGen[key] ?? 0) + 1;
	}

	/** The empty picker resolved: the channel takes the column as its one wire. */
	function onBlankChange(key, refId) {
		if (refId == null || refId < 0) return;
		overlay.setWire(key, refId);
		resetBlank(key);
	}

	/** The wired column's picker changed column: replace the wire (typed values clear). */
	function onWireChange(key, refId) {
		if (refId == null || refId < 0) return;
		overlay.setWire(key, refId);
	}

	function typedText(key) {
		return (overlay.channels[key]?.typed ?? []).join(', ');
	}

	// Typed x values on a time axis are ms (what the date picker stores).
	function setTypedAt(key, index, value) {
		const arr = (overlay.channels[key]?.typed ?? []).slice();
		arr[index] = Number(value);
		overlay.setTyped(key, arr);
	}
	function addTypedTime(key) {
		const arr = (overlay.channels[key]?.typed ?? []).slice();
		const last = arr[arr.length - 1];
		arr.push(Number.isFinite(last) ? last : (inner?.overlayContext?.()?.xDomainMin ?? Date.now()));
		overlay.setTyped(key, arr);
	}
	function removeTypedAt(key, index) {
		const arr = (overlay.channels[key]?.typed ?? []).slice();
		arr.splice(index, 1);
		overlay.setTyped(key, arr);
	}

	function isXChannel(spec) {
		return spec.axis === 'x';
	}

	function capNote(key) {
		const { shown, total } = overlay.capped(key);
		const what = overlay.kind === 'band' && PAIRED_FORMS[overlay.form] ? 'bands' : 'positions';
		return total > shown ? `${total} ${what}; showing the first ${shown}` : null;
	}

	function remove() {
		removeOverlayWithUndo(inner, overlay.id);
	}
</script>

{#snippet header(overlay)}
	<div class="overlay-block-header">
		<div class="overlay-block-identity">
			<p class="overlay-title" title={overlay.name}>
				<!-- One undo step on commit (plots/plotEdits.js), not a write per keystroke. -->
				<Editable
					value={overlay.name}
					onCommit={(final) => commitObjectEdit(overlay, 'name', final)}
					placeholder={overlay.kind === 'line' ? 'Line' : 'Band'}
				/>
			</p>
		</div>
		<div class="overlay-block-icons">
			<button
				class="icon"
				title={overlay.enabled ? 'Hide this overlay' : 'Show this overlay'}
				onclick={(e) => {
					e.stopPropagation();
					overlay.enabled = !overlay.enabled;
				}}
			>
				{#if !overlay.enabled}
					<Icon name="eye-slash" width={16} height={16} />
				{:else}
					<Icon name="eye" width={16} height={16} className="visible" />
				{/if}
			</button>
			<button
				class="icon"
				title={overlay.kind === 'line' ? 'Remove this line' : 'Remove this band'}
				onclick={remove}
				{@attach attachTooltip(overlay.kind === 'line' ? 'Remove this line' : 'Remove this band')}
			>
				<Icon name="trash" width={16} height={16} className="series-block-icon" />
			</button>
		</div>
	</div>
	{#if overlay.warning}
		<div class="data-warning">
			<p>⚠ {overlay.warning}</p>
		</div>
	{/if}
	{#if rangeNote}
		<p class="overlay-note overlay-range-note">{rangeNote}</p>
	{/if}
{/snippet}

{#snippet channelRow(spec)}
	{@const key = spec.key}
	{@const ch = overlay.channels[key]}
	<div class="overlay-channel">
		<div class="overlay-channel-head">
			<ControlInput label={spec.display} associate={false} id="{labelUid}-ch-{key}"></ControlInput>
		</div>
		<div class="overlay-channel-pickers">
			<!-- Exactly one picker per channel: the wired column when wired, else
			     the blank one (a channel holds one column; see the model). -->
			{#if ch?.columns?.[0]}
				{#key ch.columns[0].id}
					<Column
						col={ch.columns[0]}
						labelledby="{labelUid}-ch-{key}"
						canChange={true}
						onChange={(refId) => onWireChange(key, refId)}
					/>
				{/key}
			{:else}
				{#key blankGen[key] ?? 0}
					<Column
						col={blankFor(key)}
						labelledby="{labelUid}-ch-{key}"
						canChange={true}
						onChange={(refId) => onBlankChange(key, refId)}
					/>
				{/key}
			{/if}
		</div>
		{#if isTimeX && isXChannel(spec)}
			<div class="overlay-typed-times">
				<p class="overlay-or">or pick times:</p>
				{#each ch?.typed ?? [] as v, i (i)}
					<div class="overlay-typed-time">
						<DateTimeHrs
							value={v}
							zone={xClockZone}
							onChange={(val) => setTypedAt(key, i, val)}
							label={`Time ${i + 1}`}
						/>
						<button class="icon" title="Remove this value" onclick={() => removeTypedAt(key, i)}>
							<Icon name="trash" width={14} height={14} className="series-block-icon" />
						</button>
					</div>
				{/each}
				<button class="btn-add" onclick={() => addTypedTime(key)}>+ Add time</button>
			</div>
		{:else}
			<div class="overlay-typed">
				<p class="overlay-or">or type:</p>
				<input
					type="text"
					class="overlay-typed-input"
					placeholder="35, 55.6"
					value={typedText(key)}
					onchange={(e) => overlay.setTyped(key, e.currentTarget.value)}
				/>
			</div>
		{/if}
		{#if capNote(key)}
			<p class="overlay-cap-note">{capNote(key)}</p>
		{/if}
	</div>
{/snippet}

{#snippet repeatingFields(overlay)}
	<div class="control-input">
		<label class="overlay-check">
			<input type="checkbox" bind:checked={overlay.useDataMin} />
			<span>Use data minimum as reference</span>
		</label>
	</div>

	{#if !overlay.useDataMin}
		<!-- The time fields name themselves ("Start time (date)"); a number box takes the label. -->
		<ControlInput label="Start time (h)" associate={!isTimeX}>
			{#if isTimeX}
				<DateTimeHrs
					step="0.5"
					bind:value={overlay.startTimeHours}
					zone={xClockZone}
					label="Start time"
				/>
			{:else}
				<NumberWithUnits step="0.5" bind:value={overlay.startTimeHours} />
			{/if}
		</ControlInput>
	{:else}
		<div class="control-input">
			<p>Start Time: Data Min + {overlay.startTimeHours} h</p>
		</div>
	{/if}

	<ControlInput label="Period (h)">
		<NumberWithUnits min="0.5" step="0.5" bind:value={overlay.repeatEveryHours} />
	</ControlInput>

	<ControlInput label="Night duration (h)">
		<NumberWithUnits
			min="0.1"
			max={overlay.repeatEveryHours * 0.99}
			step="0.5"
			bind:value={overlay.nightDurationHours}
		/>
	</ControlInput>

	{#if inner}
		{@const n = overlay.geometry(inner.overlayContext?.() ?? {}).segments?.length ?? 0}
		{#if n > 0}
			<div class="control-input">
				<p>Generates {n} band(s)</p>
			</div>
		{/if}
	{/if}
{/snippet}

{#snippet controls(overlay)}
	{@render header(overlay)}

	<div class="control-input-horizontal">
		<ControlInput label="Form">
			<select
				class="overlay-form"
				value={overlay.form}
				disabled={formChoices.length < 2}
				title={formChoices.length < 2 ? 'The only form this plot allows' : undefined}
				onchange={(e) => overlay.setForm(e.currentTarget.value)}
			>
				{#each formChoices as form (form)}
					<option value={form}>{FORM_LABELS[form] ?? form}</option>
				{/each}
			</select>
		</ControlInput>
	</div>

	{#if xNote}
		<p class="overlay-note overlay-x-note">{xNote}</p>
	{/if}

	{#each channelSpecs as spec (spec.key)}
		{@render channelRow(spec)}
	{/each}

	{#if overlay.kind === 'band' && overlay.form === 'repeating'}
		{@render repeatingFields(overlay)}
	{/if}

	{#if overlay.kind === 'line'}
		<Line lineData={overlay} which="styleRow" />
	{:else}
		<div class="control-input-horizontal">
			<ControlInput label="Fill" class="overlay-swatch" associate={false}>
				<ColourPicker bind:value={overlay.fill} />
			</ControlInput>
			<label class="overlay-check">
				<input type="checkbox" bind:checked={overlay.edge} />
				<span>Edge line</span>
			</label>
		</div>
		{#if overlay.edge}
			<div class="control-input-horizontal">
				<ControlInput label="Edge" class="overlay-swatch" associate={false}>
					<ColourPicker bind:value={overlay.edgeColour} />
				</ControlInput>
				<ControlInput label="Edge width">
					<NumberWithUnits step="0.2" min={0.1} bind:value={overlay.edgeWidth} />
				</ControlInput>
			</div>
		{/if}
	{/if}

	{#if hasLegend}
		<ControlInput label="Label">
			<input
				type="text"
				bind:value={overlay.label}
				placeholder="shown in legend when set"
				title="Shown in the legend when set"
			/>
		</ControlInput>
		{#if legendNote}
			<p class="overlay-note overlay-legend-note">{legendNote}</p>
		{/if}
	{/if}
{/snippet}

{#snippet plot(overlay)}
	{#if inner && overlay.enabled}
		{@const g = overlay.geometry(inner.overlayContext?.() ?? {})}
		{#if g.kind === 'line'}
			<Line
				lineData={overlay}
				positions={overlay.drawnLinePositions(g, inner)}
				orientation={g.orientation}
				xscale={inner.overlayXScale}
				yscale={inner.overlayYScale}
				xoffset={inner.padding.left}
				yoffset={inner.padding.top}
				clipPrefix={overlayClipPrefix(inner, overlay)}
				which="rules"
			/>
		{:else}
			<Band
				{overlay}
				geometry={g}
				xscale={inner.overlayXScale}
				yscale={inner.overlayYScale}
				xoffset={inner.padding.left}
				yoffset={inner.padding.top}
				clipPrefix={overlayClipPrefix(inner, overlay)}
			/>
		{/if}
	{/if}
{/snippet}

{#if overlay && which === 'plot'}
	{@render plot(overlay)}
{:else if overlay && which === 'controls'}
	{@render controls(overlay)}
{/if}

<style>
	.overlay-block-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		font-weight: 600;
		margin-bottom: var(--space-2);
	}
	.overlay-block-identity {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-width: 0;
		flex: 1;
	}
	.overlay-title {
		margin: 0;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.overlay-title :global(span),
	.overlay-title :global(input) {
		white-space: nowrap;
	}
	.overlay-block-icons {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex-shrink: 0;
	}
	button.icon {
		background: none;
		border: none;
		padding: 0;
		cursor: pointer;
		display: inline-flex;
		align-items: center;
	}
	.data-warning {
		margin: 0 0 var(--space-2);
		padding: 0.45rem 0.6rem;
		border-radius: 0.375rem;
		background: color-mix(in srgb, #f5c76a 18%, white);
		border: 1px solid color-mix(in srgb, #d89c1b 35%, white);
		font-weight: 400;
	}
	.data-warning p {
		margin: 0.15rem 0;
		font-size: 0.92em;
	}
	.overlay-channel {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		margin-bottom: var(--space-3);
	}
	.overlay-channel-pickers {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}
	.overlay-typed,
	.overlay-typed-time {
		display: flex;
		align-items: center;
		gap: var(--space-3);
	}
	.overlay-typed-times {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}
	.overlay-or {
		margin: 0;
		font-size: var(--font-sm);
		color: var(--color-lightness-35);
		white-space: nowrap;
	}
	.overlay-typed-input {
		flex: 1;
		min-width: 0;
	}
	.overlay-cap-note,
	.overlay-note {
		margin: 0;
		font-size: var(--font-xs);
		color: var(--color-lightness-35);
	}
	.overlay-range-note,
	.overlay-x-note {
		margin-bottom: var(--space-2);
	}
	.overlay-check {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		font-size: var(--font-sm);
		cursor: pointer;
	}
	.overlay-check input[type='checkbox'] {
		cursor: pointer;
		width: 16px;
		height: 16px;
	}
	.overlay-form {
		width: 100%;
	}
	/* The Fill / Edge swatch columns: wide enough for their four-letter labels
	   (Line.svelte's 1.5rem "Col" column wraps "Edge" onto two lines). */
	/* Global: the column is ControlInput's element, outside this component's scope. */
	:global(.control-input.overlay-swatch) {
		max-width: 2.5rem;
	}
	:global(.overlay-swatch > .ci-label) {
		white-space: nowrap;
	}
</style>
