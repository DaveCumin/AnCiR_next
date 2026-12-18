import { flushSync } from 'svelte';
import { core, appState } from '$lib/core/core.svelte';
import { resolvePlotRef, isFacetPanel, isPanelId } from '$lib/core/plotRefs.js';
import { addNotification } from '$lib/core/notifications.svelte.js';
import { mutationService } from '$lib/core/mutationService.js';
import { prepareExport, setPhysicalSize } from '$lib/plots/exportStyle.js';
import { exportScale, resolveStyle } from '$lib/plots/figureStyle.js';
import { setPngDataUrlDpi } from '$lib/utils/pngDpi.js';
import { downloadBlob } from '$lib/utils/downloadBlob.js';
import { tableSourceOf } from '$lib/plots/Tableplot/tableSource.js';
import { fitViewPadding } from '$lib/plots/viewBox.js';

/**
 * Convert headers and rows to a CSV string and trigger a download.
 * @param {number|string} plotId - The plot id (core.plots[].id) or a facet panel id, whose
 *   projected instance holds that panel's series
 */
export function saveDataAsCSV(plotId) {
	const plot = resolvePlotRef(plotId);
	if (!plot || !plot.plot) return;

	const plotData = plot.plot;
	if (typeof plotData.getDownloadData !== 'function') return;

	const { headers, rows, note } = plotData.getDownloadData();
	if (!headers || !rows || rows.length === 0) return;
	// A plot whose full data would be unmanageable exports a reduced form and says how
	// (e.g. the CWT bins time on long records); tell the user rather than hand them a
	// file that silently differs from what they expected.
	if (note) addNotification(note, 'info', 12000);

	const csvContent = [
		headers.map(escapeCSV).join(','),
		...rows.map((row) => row.map(escapeCSV).join(','))
	].join('\n');

	const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
	downloadBlob((plot.name || 'plot_data').replace(/[/\\:*?"<>|]/g, '_') + '.csv', blob);
}

/**
 * Open a Table on the canvas showing the computed data of the given plot or facet panel
 * ("View data"). The Table is in "Plot's computed data" mode, so it follows the source live
 * (it resolves a panel id to the panel's projected instance).
 * @param {number|string} plotId - The id of the source plot (core.plots[].id) or panel
 */
export function showDataAsTable(plotId) {
	const sourcePlot = resolvePlotRef(plotId);
	if (!sourcePlot?.plot || typeof sourcePlot.plot.getDownloadData !== 'function') return;
	// A Table that is already a view of other data IS the data view: focus it rather than
	// mirror a mirror (the Table refuses chains of views).
	if (sourcePlot.type === 'tableplot' && tableSourceOf(sourcePlot.plot) !== 'columns') {
		focusPlotNode(sourcePlot.id);
		return sourcePlot;
	}

	return mutationService.addPlot({
		name: 'Data: ' + (sourcePlot.name || 'Plot'),
		type: 'tableplot',
		x: sourcePlot.x + 20,
		y: sourcePlot.y + 20,
		width: Math.max(sourcePlot.width, 400),
		height: 300,
		plot: { source: 'plot', sourcePlotId: sourcePlot.id }
	});
}

/** The Table already showing this node's result table, if there is one. */
export function findNodeResultTable(sourceNodeId, resultKey) {
	return (
		core.plots.find(
			(p) =>
				p.sourceNodeId === sourceNodeId &&
				p.type === 'tableplot' &&
				p.plot?.source === 'node' &&
				p.plot?.resultKey === resultKey
		) ?? null
	);
}

/**
 * Open (or focus) a Table showing one of a node's live result tables ("View stats",
 * "View permutations"). The node publishes the table through core/nodeResultTables, and the
 * Table reads it from there, so it follows every recompute whether or not it is mounted.
 *
 * The Table is seeded with the current rows as its snapshot, so it is never empty on spawn.
 * A second click focuses the existing Table (selects and pans to it on the canvas) instead
 * of adding a duplicate.
 *
 * @param {{ sourceNodeId: string, resultKey: string, title: string,
 *           get?: () => { headers: string[], rows: any[][] } }} spec
 *   `get` is the node's getter, used only for the seed and the initial size.
 * @returns the new or existing Plot, or null when there is nothing to show
 */
export function showNodeResultTable({ sourceNodeId, resultKey, title, get = null }) {
	if (!sourceNodeId || !resultKey) return null;
	const existing = findNodeResultTable(sourceNodeId, resultKey);
	if (existing) {
		focusPlotNode(existing.id);
		return existing;
	}
	const seed = typeof get === 'function' ? get() : null;
	const headers = seed?.headers ?? [];
	const rows = seed?.rows ?? [];
	if (!headers.length || !rows.length) return null;
	// Place the table next to its source node so it appears where the user clicked. It used to
	// spawn at a hard-coded (80,80), usually off-screen or behind the canvas or notes, so the
	// button looked like it did nothing. Falls back to (80,80) only when the node has no layout yet.
	let x = 80;
	let y = 80;
	const layout = core.nodeLayout?.[sourceNodeId];
	if (layout) {
		x = (layout.x ?? 0) + 360;
		y = (layout.y ?? 0) + 40;
	}
	const newPlot = mutationService.addPlot({
		name: title,
		type: 'tableplot',
		x,
		y,
		sourceNodeId,
		width: Math.max(400, headers.length * 90),
		height: Math.min(500, 100 + rows.length * 33),
		plot: { source: 'node', resultKey, snapshot: { headers, rows } }
	});
	return newPlot;
}

// Select a plot's canvas node and pan to it (WorkflowEditor answers focusNodeRequest).
function focusPlotNode(plotId) {
	appState.focusNodeRequest = {
		id: `plot_${plotId}`,
		n: (appState.focusNodeRequest?.n ?? 0) + 1
	};
}

/**
 * Trigger a CSV download from static header/row data (e.g. table process stats).
 * @param {string} name - The base filename (without extension)
 * @param {string[]} headers
 * @param {any[][]} rows
 */
export function saveStaticDataAsCSV(name, headers, rows) {
	if (!headers?.length || !rows?.length) return;
	const csvContent = [
		headers.map(escapeCSV).join(','),
		...rows.map((row) => row.map(escapeCSV).join(','))
	].join('\n');
	const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
	downloadBlob(name.replace(/[/\\:*?"<>|]/g, '_') + '.csv', blob);
}

function escapeCSV(value) {
	if (value == null) return '';
	const str = String(value);
	if (str.includes(',') || str.includes('"') || str.includes('\n')) {
		return '"' + str.replace(/"/g, '""') + '"';
	}
	return str;
}

// ---------------------------------------------------------------------------
// Image export
//
// One pipeline feeds the Save dialog's preview AND the download: `buildExport` turns
// plot ids + options into export jobs (a detached svg each, with its final size and
// filename), and `saveExport` serialises those to files. The preview shows exactly the
// svg that will be written, so what you see is what you get.
//
// Nothing here touches the live plot or the session: the title band and panel
// labels exist only in the exported copy, and the options live in localStorage.
// ---------------------------------------------------------------------------

/** localStorage key for the last-used Save dialog options. */
export const EXPORT_OPTIONS_KEY = 'ancir.plotExportOptions';

/** The dpi a PNG may be asked for. Below 30 nothing is legible; above 1200 is a memory bomb. */
export const DPI_MIN = 30;
export const DPI_MAX = 1200;
/** Quick picks in the dialog: screen, web, print, line art. */
export const DPI_PRESETS = Object.freeze([72, 150, 300, 600]);

/** True for a dpi the export will honour. */
export function isValidDpi(dpi) {
	return typeof dpi === 'number' && Number.isFinite(dpi) && dpi >= DPI_MIN && dpi <= DPI_MAX;
}

/**
 * What the Save dialog starts with on a fresh browser.
 *
 * `dpi` here is only a FALLBACK: the dialog prefills from the plot's own figure style
 * (`style.exportDpi`), which is where the export resolution lives, and writes the chosen
 * value back there on Save. The remembered copy serves a plot with no style.
 * Dimensions are deliberately NOT an option: they belong to the plot, never to the browser.
 */
export const EXPORT_OPTION_DEFAULTS = Object.freeze({
	format: 'png',
	includeTitle: true,
	panelLabels: false,
	combined: true,
	labelStyle: 'lower',
	dpi: 300,
	lockAspect: true
});

/** Keep only well-typed values; anything else falls back to the default. */
function sanitiseOptions(raw) {
	const out = { ...EXPORT_OPTION_DEFAULTS };
	if (!raw || typeof raw !== 'object') return out;
	if (raw.format === 'png' || raw.format === 'svg') out.format = raw.format;
	for (const key of ['includeTitle', 'panelLabels', 'combined', 'lockAspect']) {
		if (typeof raw[key] === 'boolean') out[key] = raw[key];
	}
	if (isValidDpi(raw.dpi)) out.dpi = Math.round(raw.dpi);
	if (PANEL_LABEL_STYLES.some((st) => st.id === raw.labelStyle)) out.labelStyle = raw.labelStyle;
	return out;
}

/** The last-used options, or the defaults. Storage may be missing or blocked. */
export function loadExportOptions() {
	try {
		const raw = localStorage.getItem(EXPORT_OPTIONS_KEY);
		return raw ? sanitiseOptions(JSON.parse(raw)) : { ...EXPORT_OPTION_DEFAULTS };
	} catch {
		return { ...EXPORT_OPTION_DEFAULTS };
	}
}

/** Remember the options for next time. Best effort; a blocked store is not an error. */
export function saveExportOptions(options) {
	try {
		localStorage.setItem(EXPORT_OPTIONS_KEY, JSON.stringify(sanitiseOptions(options)));
	} catch {
		/* private window, quota, or storage disabled */
	}
}

/**
 * Plot refs from whatever a caller passes: a `plotN` string, a number, a facet panel id
 * (`7:c112#0`, or `plot7:c112#0` off an svg id), or an array of any. Callers historically
 * mixed all three, and `'plot5'[0]` is `'p'`.
 *
 * @returns {(number|string)[]} unique ids in the order given: numbers for plots, the
 *   panel id string for panels
 */
export function normalisePlotIds(Id) {
	const list = Array.isArray(Id) ? Id : [Id];
	const out = [];
	for (const v of list) {
		if (v == null) continue;
		if (typeof v === 'number') {
			if (Number.isFinite(v) && !out.includes(v)) out.push(v);
			continue;
		}
		const raw = String(v).replace(/^plot/, '');
		if (isPanelId(raw)) {
			if (!out.includes(raw)) out.push(raw);
			continue;
		}
		const n = Number(raw);
		if (Number.isFinite(n) && !out.includes(n)) out.push(n);
	}
	return out;
}

/**
 * The order plots are exported in: the Plots list in the Data view, top to bottom. That
 * list is `core.plots` REVERSED (its top row is the plot drawn last), so the plot at the
 * top of the list gets the first panel label and the first page of an individual export,
 * and dragging a row there moves its label. A facet panel takes its generator's place in
 * the list, and the panels of one generator stay in grid order. Ids that resolve to
 * nothing keep their given order after everything that does. Pure, and the ONE ordering
 * rule: `buildExport` (the combined figure, individual files, MCP) and the dialog (its
 * pager, its first-panel reads) both go through it. The combined figure's TILING is not
 * touched by this: panels sit where they are on the canvas (see prepareCombinedExport).
 *
 * @param {(number|string)[]} ids plot ids and panel ids, as normalisePlotIds returns them
 * @returns {(number|string)[]} the same ids, in export order
 */
export function exportOrder(ids) {
	const plots = core.plots ?? [];
	const unknown = plots.length;
	const rank = (id) => {
		const ref = resolvePlotRef(id);
		if (!ref) return [unknown, 0];
		const owner = isFacetPanel(ref) ? ref.generator : ref;
		const i = plots.findIndex((p) => p?.id === owner?.id);
		return [i < 0 ? unknown : plots.length - 1 - i, isFacetPanel(ref) ? ref.index : 0];
	};
	return ids
		.map((id, given) => ({ id, given, rank: rank(id) }))
		.sort((a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1] || a.given - b.given)
		.map((e) => e.id);
}

/** Panel letter for the i-th panel: a..z, then a1..z1, and so on. */
export function panelLetter(i) {
	const letter = String.fromCharCode(97 + (i % 26));
	const round = Math.floor(i / 26);
	return round ? letter + round : letter;
}

/** The ways a panel can be labelled, in the order the dialog offers them. */
export const PANEL_LABEL_STYLES = Object.freeze([
	{ id: 'upper', sample: 'A, B, C', glyph: 'A' },
	{ id: 'lower', sample: 'a, b, c', glyph: 'a' },
	{ id: 'number', sample: '1, 2, 3', glyph: '1' },
	{ id: 'roman', sample: 'i, ii, iii', glyph: 'i' }
]);

/** Lowercase roman numeral for n >= 1 (1 → i, 4 → iv, 29 → xxix). */
export function romanNumeral(n) {
	const table = [
		[1000, 'm'],
		[900, 'cm'],
		[500, 'd'],
		[400, 'cd'],
		[100, 'c'],
		[90, 'xc'],
		[50, 'l'],
		[40, 'xl'],
		[10, 'x'],
		[9, 'ix'],
		[5, 'v'],
		[4, 'iv'],
		[1, 'i']
	];
	let out = '';
	let rest = Math.floor(n);
	for (const [value, glyph] of table) {
		while (rest >= value) {
			out += glyph;
			rest -= value;
		}
	}
	return out;
}

/**
 * The label for the i-th panel (0-based) in a style: 'upper' (A, B, C), 'lower'
 * (a, b, c; the default, and what every earlier export used), 'number' (1, 2, 3) or
 * 'roman' (i, ii, iii). An unknown style falls back to lowercase letters.
 */
export function panelLabel(index, style = 'lower') {
	const i = Math.max(0, Math.floor(index));
	switch (style) {
		case 'upper':
			return panelLetter(i).toUpperCase();
		case 'number':
			return String(i + 1);
		case 'roman':
			return romanNumeral(i + 1);
		default:
			return panelLetter(i);
	}
}

/** A filename-safe version of a plot name. */
export function exportFilename(name) {
	const clean = String(name ?? '')
		.replace(/[/\\:*?"<>|]/g, '_')
		.trim();
	return clean || 'plot';
}

/** The live svg's size: explicit attributes, then the viewBox, then the box. */
function svgSize(svg) {
	let width = parseFloat(svg.getAttribute('width'));
	let height = parseFloat(svg.getAttribute('height'));
	if (!width || !height) {
		const viewBox = svg.getAttribute('viewBox');
		if (viewBox) {
			const parts = viewBox.split(/[\s,]+/);
			width = parseFloat(parts[2]);
			height = parseFloat(parts[3]);
		}
	}
	if (!width || !height) {
		const rect = svg.getBoundingClientRect?.();
		width = rect?.width || 0;
		height = rect?.height || 0;
	}
	return { width, height };
}

/** The title band spec for a plot, or null when nothing is to be drawn. */
function titleSpec(plot, includeTitle, label) {
	if (!includeTitle && !label) return null;
	const resolved = resolveStyle(plot?.style);
	return {
		text: includeTitle ? (plot?.name ?? '') : '',
		label,
		fontFamily: resolved.fontFamily,
		fontSize: resolved.sizes.title
	};
}

/** A finite, positive size, or null. */
function validSize(size) {
	const w = size?.width;
	const h = size?.height;
	return w > 0 && h > 0 && Number.isFinite(w) && Number.isFinite(h)
		? { width: w, height: h }
		: null;
}

/**
 * Run `fn` while the plot is drawn at `size`, then put the plot back.
 *
 * HOW A PLOT IS RE-RENDERED AT ANOTHER SIZE
 *
 * A plot's svg is drawn by its own component from `plot.width` / `plot.height` (every
 * renderer derives its viewWidth/viewHeight from the plot box), so the only way to get
 * that renderer's real layout at a new size (axes re-fitted, legend re-placed, text at
 * figure size rather than a scaled bitmap) is to change the box and let it render. This
 * does exactly that, synchronously: set the box, `flushSync()` so the DOM is updated
 * NOW, capture, restore, `flushSync()` again. All of it happens inside one JavaScript
 * task, so the browser never paints the intermediate state and the on-canvas plot does
 * not flash. Rendering off-screen was the alternative and is not available: a plot
 * component binds its svg to the plot object (`document.getElementById('plot' + id)`
 * is how the plot finds itself), so a second instance would fight the first.
 *
 * On the workflow canvas the live svg is a thumbnail drawn at the node's box
 * (`renderBox`, see plots/viewBox.js) with scaled type; that is overridden too, so the
 * export is the figure at figure size, not the node.
 *
 * The writes are plain property writes, not history ops: nothing is recorded, and the
 * plot ends exactly as it began. Not tracked either: callers run from timers and click
 * handlers, never inside an effect.
 *
 * @template T
 * @param {{width?: number, height?: number, plot?: {renderBox?: object|null}}|null} plot
 * @param {{width: number, height: number}|null} size
 * @param {() => T} fn
 * @returns {T}
 */
export function withPlotSize(plot, size, fn) {
	const target = validSize(size);
	if (!plot || !target) return fn();
	// Settle anything already pending: a caller that has just written the plot's size
	// (the dialog's Save applies its ops and exports in the same task) must capture the
	// svg drawn at that size, not the one still on screen from before the write.
	flushSync();
	// A facet panel's box is its generator's (a getter), so it is drawn at another size
	// through its own `renderSize` instead; same synchronous set, capture, restore.
	if (isFacetPanel(plot)) {
		if (plot.width === target.width && plot.height === target.height) return fn();
		try {
			plot.renderSize = { width: target.width, height: target.height };
			flushSync();
			return fn();
		} finally {
			plot.renderSize = null;
			flushSync();
		}
	}
	const inner = plot.plot;
	const hasBox = inner && typeof inner === 'object' && 'renderBox' in inner;
	const box = hasBox ? inner.renderBox : null;
	const sameSize = plot.width === target.width && plot.height === target.height;
	const sameBox = !box || (box.w === target.width && box.h === target.height);
	if (sameSize && sameBox) return fn();
	const before = { width: plot.width, height: plot.height };
	const floor = box && 'viewPadFloor' in inner ? inner.viewPadFloor : undefined;
	try {
		plot.width = target.width;
		plot.height = target.height;
		if (box) {
			inner.renderBox = { w: target.width, h: target.height };
			flushSync();
			fitExportPadding(inner);
		}
		flushSync();
		return fn();
	} finally {
		plot.width = before.width;
		plot.height = before.height;
		if (box) inner.renderBox = box;
		if (floor !== undefined) inner.viewPadFloor = floor;
		flushSync();
	}
}

/**
 * Make room for the axis titles of a plot drawn for export from the canvas.
 *
 * The figure's padding is measured only in the workspace (autoPadWhenDrawn); a node never
 * writes it. A plot made on the canvas and saved from there kept the padding it was created
 * with, so its PNG cut the x-axis title in half and lost the y-axis title (UX review
 * 2026-12-18, D2). The node's own fix (a view padding floor, fitViewPadding) is measured for
 * the node's box, which the export does not use; so the floor is measured again here, at the
 * export's box, and redrawn until it settles. The caller restores the node's floor after.
 */
function fitExportPadding(inner) {
	if (!('viewPadFloor' in inner)) return;
	for (let pass = 0; pass < 4; pass++) {
		if (!fitViewPadding(inner)) return;
		flushSync();
	}
}

/**
 * An export-ready copy of ONE plot's svg.
 *
 * Drawn at `size` when given, else at the plot's own width/height (which is also what
 * the on-canvas thumbnail is NOT drawn at; see withPlotSize). A plot with no box, as
 * in the MCP mount, exports its live svg as is.
 *
 * @param {number|string} plotId a plot id, or a facet panel id (its svg is `plot<panelId>`)
 * @param {{includeTitle?: boolean, label?: string, physical?: boolean,
 *          size?: {width: number, height: number}|null}} [opts]
 * @returns {{svg: SVGElement, width: number, height: number, style: object|null,
 *            name: string, plotId: number|string, x: number, y: number}|null}
 *          null when the plot is not on screen (a table, or a plot in another view)
 */
export function preparePlotExport(
	plotId,
	{ includeTitle = true, label = '', physical = false, size = null } = {}
) {
	if (!document.getElementById('plot' + plotId)) return null;
	const plot = resolvePlotRef(plotId);
	const style = plot?.style ?? null;
	const target = validSize(size) ?? validSize(plot);
	const prepared = withPlotSize(plot, target, () => {
		const live = document.getElementById('plot' + plotId);
		if (!live) return null;
		const { width, height } = svgSize(live);
		const resolved = resolveStyle(style);
		return prepareExport(live, {
			width,
			height,
			backgroundColour: resolved.backgroundColour,
			fontFamily: resolved.fontFamily,
			physical,
			title: titleSpec(plot, includeTitle, label)
		});
	});
	if (!prepared) return null;
	return {
		svg: prepared.svg,
		width: prepared.width,
		height: prepared.height,
		style,
		name: plot?.name ?? 'plot' + plotId,
		plotId,
		x: typeof plot?.x === 'number' ? plot.x : 0,
		y: typeof plot?.y === 'number' ? plot.y : 0
	};
}

/**
 * Row index for each panel, from its canvas position. Panels are in one row while
 * they overlap vertically with the row so far; a panel that starts at or below the
 * row's bottom opens the next row. Used to push rows down by the title band, so
 * a band never covers the panel beneath it and side-by-side panels stay aligned.
 *
 * @param {{y: number, height: number}[]} panels
 * @returns {number[]} row index per panel, in the panels' order
 */
export function panelRows(panels) {
	const order = panels.map((p, i) => i).sort((a, b) => panels[a].y - panels[b].y);
	const rows = new Array(panels.length).fill(0);
	let row = -1;
	let rowBottom = -Infinity;
	for (const i of order) {
		const p = panels[i];
		if (p.y >= rowBottom - 0.5) {
			row++;
			rowBottom = p.y + p.height;
		} else {
			rowBottom = Math.max(rowBottom, p.y + p.height);
		}
		rows[i] = row;
	}
	return rows;
}

/**
 * Several plots as ONE figure, laid out as they are on the canvas.
 *
 * Each panel goes in as a nested `<svg x y>`: it keeps its own defs, clip paths
 * and background, and nothing has to be re-keyed. Panel ids are already unique per
 * plot (`qqclip5`, `actogram-clip-5`) so nested documents do not collide.
 *
 * Panel labels (a, b, c) run in the order of `plotIds`, and the first id's style speaks
 * for the figure; `buildExport` passes the ids in export order (exportOrder), so callers
 * wanting the Plots-list order go through it rather than calling this directly.
 *
 * @param {number[]} plotIds
 * @param {{includeTitle?: boolean, panelLabels?: boolean, labelStyle?: string,
 *          physical?: boolean}} [opts]
 */
export function prepareCombinedExport(
	plotIds,
	{ includeTitle = true, panelLabels = false, labelStyle = 'lower', physical = false } = {}
) {
	const panels = [];
	for (const id of plotIds) {
		const panel = preparePlotExport(id, {
			includeTitle,
			label: panelLabels ? panelLabel(panels.length, labelStyle) : ''
		});
		if (panel) panels.push(panel);
	}
	if (!panels.length) return null;

	// The title band grew each panel; the raw (un-banded) height is what the canvas
	// laid out, so rows are found on that and then shifted by one band per row. The plot
	// box is that height (the panel was drawn at it; see preparePlotExport), and the live
	// svg is the fallback for a plot with no box.
	const liveHeights = panels.map(
		(p) =>
			validSize(resolvePlotRef(p.plotId))?.height ??
			svgSize(document.getElementById('plot' + p.plotId)).height
	);
	const bands = panels.map((p, i) => p.height - liveHeights[i]);
	const band = Math.max(0, ...bands);
	const rows = panelRows(panels.map((p, i) => ({ y: p.y, height: liveHeights[i] })));

	const minX = Math.min(...panels.map((p) => p.x));
	const minY = Math.min(...panels.map((p) => p.y));
	const placed = panels.map((p, i) => ({
		panel: p,
		x: p.x - minX,
		y: p.y - minY + rows[i] * band
	}));
	const width = Math.max(...placed.map((q) => q.x + q.panel.width));
	const height = Math.max(...placed.map((q) => q.y + q.panel.height));

	const ns = 'http://www.w3.org/2000/svg';
	const outer = document.createElementNS(ns, 'svg');
	outer.setAttribute('xmlns', ns);
	outer.setAttribute('width', String(width));
	outer.setAttribute('height', String(height));
	outer.setAttribute('viewBox', `0 0 ${width} ${height}`);

	// The first panel's style speaks for the figure: its background fills the gaps
	// between panels (a white figure should not have transparent holes), and its DPI
	// sets the raster scale.
	const style = panels[0].style;
	const background = resolveStyle(style).backgroundColour;
	if (background && background !== 'transparent') {
		const rect = document.createElementNS(ns, 'rect');
		rect.setAttribute('width', String(width));
		rect.setAttribute('height', String(height));
		rect.setAttribute('fill', background);
		outer.appendChild(rect);
	}

	for (const { panel, x, y } of placed) {
		const nested = panel.svg;
		nested.removeAttribute('id');
		nested.removeAttribute('style');
		nested.setAttribute('x', String(x));
		nested.setAttribute('y', String(y));
		nested.setAttribute('width', String(panel.width));
		nested.setAttribute('height', String(panel.height));
		nested.setAttribute('viewBox', `0 0 ${panel.width} ${panel.height}`);
		outer.appendChild(nested);
	}
	if (physical) setPhysicalSize(outer, width, height);

	const names = panels.map((p) => p.name).join(' + ');
	return {
		svg: outer,
		width,
		height,
		style,
		name: names.length > 80 ? `${panels[0].name} + ${panels.length - 1} more` : names,
		panels
	};
}

/** A serialised, standalone svg document. */
export function serialiseSvg(svg) {
	const s = new XMLSerializer().serializeToString(svg);
	return s.startsWith('<?xml') ? s : '<?xml version="1.0" encoding="UTF-8"?>\n' + s;
}

/**
 * Export jobs for a set of plots under the dialog's options.
 *
 * Two of the options are overrides the dialog uses BEFORE it has written anything to
 * the plots (the preview) and that the MCP path never passes:
 * - `dpi`: the raster scale for every job, instead of each plot's `style.exportDpi`.
 *   Ignored unless valid (see isValidDpi).
 * - `sizes`: `{[plotId]: {width, height}}`, the size to draw a plot at for single or
 *   individual export. Ignored for a combined figure, whose layout is the canvas.
 *
 * @param {number[]|string|number} Id plot ids in any of the accepted shapes
 * @param {{format?: 'png'|'svg', includeTitle?: boolean, panelLabels?: boolean,
 *          labelStyle?: string, combined?: boolean, dpi?: number|null,
 *          sizes?: Record<string|number, {width: number, height: number}>}} [options]
 * @returns {{svg: SVGElement, svgString: string, width: number, height: number,
 *            scale: number, filename: string, format: string}[]}
 */
export function buildExport(Id, options = {}) {
	const opts = { ...EXPORT_OPTION_DEFAULTS, ...options, dpi: options.dpi ?? null };
	// Plots-list order: labels, pages and the figure's first panel all follow it.
	const ids = exportOrder(normalisePlotIds(Id));
	const physical = opts.format === 'svg';
	const sizes = opts.sizes && typeof opts.sizes === 'object' ? opts.sizes : {};
	const prepared = [];
	if (ids.length > 1 && opts.combined) {
		const combined = prepareCombinedExport(ids, {
			includeTitle: opts.includeTitle,
			panelLabels: opts.panelLabels,
			labelStyle: opts.labelStyle,
			physical
		});
		if (combined) prepared.push(combined);
	} else {
		for (const id of ids) {
			const one = preparePlotExport(id, {
				includeTitle: opts.includeTitle,
				physical,
				size: sizes[id] ?? null
			});
			if (one) prepared.push(one);
		}
	}
	const scaleOverride = isValidDpi(opts.dpi) ? opts.dpi / 96 : null;
	return prepared.map((p) => ({
		svg: p.svg,
		svgString: serialiseSvg(p.svg),
		width: p.width,
		height: p.height,
		scale: scaleOverride ?? exportScale(p.style),
		filename: exportFilename(p.name),
		format: opts.format
	}));
}

/** A data: URL for an svg string, usable as an <img> src. */
export function svgDataUrl(svgString) {
	return 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(svgString)));
}

/**
 * Rasterise an svg string to a PNG data URL at `scale` times its px size.
 *
 * The svg is a vector source, so drawing it at the larger size rasterises it at that
 * resolution rather than upscaling a bitmap; that is what makes "85 mm at 300 dpi"
 * mean what it says. Rejects where there is no canvas (tests, very old browsers).
 *
 * The file also STATES that resolution (a pHYs chunk; see utils/pngDpi.js). A px is 1/96
 * inch, so drawing at `scale` is `scale * 96` dpi. Without the chunk a 300 dpi figure
 * opened as 72 dpi, i.e. at more than four times its intended physical size.
 *
 * @returns {Promise<string>}
 */
export function rasterisePng(svgString, width, height, scale = 1) {
	return new Promise((resolve, reject) => {
		const img = new Image();
		img.onload = () => {
			try {
				const canvas = document.createElement('canvas');
				canvas.width = Math.round(width * scale);
				canvas.height = Math.round(height * scale);
				const context = canvas.getContext('2d');
				if (!context) throw new Error('no 2d context');
				context.imageSmoothingEnabled = true;
				context.imageSmoothingQuality = 'high';
				context.drawImage(img, 0, 0, canvas.width, canvas.height);
				resolve(setPngDataUrlDpi(canvas.toDataURL('image/png'), scale * 96));
			} catch (e) {
				reject(e);
			}
		};
		img.onerror = () => reject(new Error('svg failed to load as an image'));
		img.src = svgDataUrl(svgString);
	});
}

/** Trigger a browser download for a data URL (a blob goes through downloadBlob). */
function downloadUrl(url, filename) {
	const link = document.createElement('a');
	link.href = url;
	link.download = filename;
	document.body.appendChild(link);
	link.click();
	document.body.removeChild(link);
}

/**
 * Write every job to a file.
 *
 * @param {number[]|string|number} Id
 * @param {object} [options] see buildExport
 * @returns {Promise<number>} how many files were written
 */
export async function saveExport(Id, options = {}) {
	const jobs = buildExport(Id, options);
	if (!jobs.length) {
		addNotification('Nothing to save: the selected plots are not on screen.');
		return 0;
	}
	let n = 0;
	for (const job of jobs) {
		if (job.format === 'svg') {
			const blob = new Blob([job.svgString], { type: 'image/svg+xml;charset=utf-8' });
			downloadBlob(job.filename + '.svg', blob);
			n++;
			continue;
		}
		try {
			const png = await rasterisePng(job.svgString, job.width, job.height, job.scale);
			downloadUrl(png, job.filename + '.png');
			n++;
		} catch (e) {
			console.error('PNG export failed:', e);
			addNotification('Error: could not render ' + job.filename + ' as PNG');
		}
	}
	return n;
}

/**
 * Save one plot. Kept for the caller that predates the dialog (the MCP rasteriser,
 * mcp/src/render/mount.js), whose output should not change under it: no title unless
 * asked for.
 * @param {string|number} svgId `plotN` or the id
 * @param {'png'|'svg'} [filetype]
 * @param {object} [options] see buildExport
 */
export function convertToImage(svgId, filetype = 'png', options = {}) {
	return saveExport(svgId, { includeTitle: false, ...options, format: filetype, combined: false });
}

/** Save each plot to its own file. */
export function saveMultipleAsIndividuals(svgIds, filetype = 'png', options = {}) {
	return saveExport(svgIds, { ...options, format: filetype, combined: false });
}

/** Save the plots as one figure laid out as on the canvas. */
export function saveMultipleAsImage(svgIds, filetype = 'png', options = {}) {
	return saveExport(svgIds, { ...options, format: filetype, combined: true });
}
