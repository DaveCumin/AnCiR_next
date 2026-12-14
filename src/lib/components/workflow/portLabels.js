// What a port says about itself, for every node card (WorkflowNode, TableProcessNode,
// GroupNode, CompactNode): its label, its hover/focus tooltip and its accessible name.
//
// A `*` after a port's label marks a port that takes one or more columns (port.dynamic: a
// plot's y port, where each column is its own series, or an analysis's many-in input). The
// tooltip says so, in the same words everywhere (UI-20).
//
// What the port expects or produces (core/portDescriptions.js, one registry shared with the
// Data panel and the MCP catalogue) follows the port's name in the tooltip, and reaches screen
// readers through the port's aria-describedby (the cards render it in a hidden element).
//
// Pure module, no imports.

export const MANY_NOTE = 'The * means it takes one or more columns.';

/**
 * The shape note of a metric port that has NO description. It is only a fallback: a metric is
 * not always one value per series (a Population cosinor, a Categorical test and a
 * Watson-Williams F hold one value for the whole node), and every description in
 * core/portDescriptions.js states the port's own shape ("One value per wired y column.",
 * "One value for the node."; its guard test requires it). So wherever a description is shown
 * or announced, this note gives way to it.
 */
export const METRIC_FALLBACK_NOTE = 'one value per series';

const hasText = (v) => typeof v === 'string' && v.trim() !== '';

/**
 * Tooltip of the `#` glyph on a metric row. With a description the glyph only names the kind
 * of port (the port dot beside it says what the value is and how many there are).
 * @param {string | null} [description]
 */
export function metricGlyphTitle(description) {
	return hasText(description) ? 'Metric output' : `Metric output: ${METRIC_FALLBACK_NOTE}`;
}

/**
 * The port's visible label: its display name, else its name; a per-column port (col_<id>)
 * shows its column's name when `colName` knows it.
 * @param {{ name: string, display?: string }} port
 * @param {(id: number) => string | null | undefined} [colName]
 */
export function portLabel(port, colName) {
	const label = port?.display ?? port?.name ?? '';
	if (colName && typeof label === 'string' && label.startsWith('col_')) {
		const name = colName(Number(label.slice(4)));
		if (name) return name;
	}
	return label;
}

/**
 * Tooltip for a port dot.
 * @param {any} port
 * @param {'in' | 'out'} dir
 * @param {{ label?: string, nodeName?: string, description?: string | null }} [opts] label
 *   overrides portLabel(port); nodeName leads the text (a compact square shows no labels of its
 *   own); description (portDescriptions.js) says what the port expects or produces
 */
export function portTooltip(port, dir, opts = {}) {
	const label = opts.label ?? portLabel(port);
	const star = port?.dynamic ? '*' : '';
	const description = typeof opts.description === 'string' ? opts.description.trim() : '';
	let text;
	if (dir === 'out' && port?.metric) {
		// A description says how many values the port holds (per series, per window, one for the
		// node), so the generic note gives way to it.
		text = description
			? `Metric output: ${label}. ${description}`
			: `Metric output: ${label} (${METRIC_FALLBACK_NOTE})`;
	} else {
		const parts = [`${dir === 'out' ? 'Output' : 'Input'}: ${label}${star}`];
		if (description) parts.push(description);
		if (dir === 'in' && port?.newSeries) {
			const what = port.dynamic ? 'Drop columns' : 'Drop a column';
			parts.push(`${what} here to start series ${port.series}.`);
		} else if (dir === 'in' && port?.newOverlay) {
			parts.push('Drop a column here to add a line to the plot.');
		}
		if (port?.dynamic) parts.push(MANY_NOTE);
		text = parts.length > 1 ? `${parts[0]}. ${parts.slice(1).join(' ')}` : parts[0];
	}
	return opts.nodeName ? `${opts.nodeName}. ${text}` : text;
}

/**
 * Accessible name for a port dot: node name, direction, port name and what kind of port it is.
 * @param {string} nodeName
 * @param {any} port
 * @param {'in' | 'out'} dir
 * @param {{ label?: string, description?: string | null }} [opts] description: the port's
 *   description (portDescriptions.js) when the card also announces it through
 *   aria-describedby. It states how many values a metric port holds, so the generic
 *   per-series note is left out (it is false for a port that holds one value for the node).
 */
export function portAriaLabel(nodeName, port, dir, opts = {}) {
	const label = opts.label ?? portLabel(port);
	const kind = dir === 'out' ? (port?.metric ? 'metric output port' : 'output port') : 'input port';
	const notes = [];
	if (dir === 'out' && port?.metric && !hasText(opts.description)) notes.push(METRIC_FALLBACK_NOTE);
	if (port?.dynamic) notes.push('takes one or more columns');
	if (dir === 'in' && port?.newSeries) notes.push(`starts series ${port.series}`);
	if (dir === 'in' && port?.newOverlay) notes.push('adds a line');
	return `${nodeName}: ${kind} ${label}${notes.length ? `, ${notes.join(', ')}` : ''}`;
}

/**
 * The dimmed hint a plot node shows in place of the header of its trailing empty slot (the
 * "Series N+1" pair, or the "Line" drop port), given that slot's first port. `short` is for a
 * node too narrow for `full`.
 * @param {any} port
 * @returns {{ full: string, short: string } | null}
 */
export function newSlotHint(port) {
	if (port?.newSeries) return { full: '+ Drop a column to add a series', short: '+ New series' };
	if (port?.newOverlay) return { full: '+ Drop a column to add a line', short: '+ New line' };
	return null;
}

/**
 * A metric name split before its trailing unit, so the card can keep the unit on one line:
 * "C1 period (x units)" wraps as "C1 period" over "(x units)" in a narrow node rather than
 * breaking inside the unit ("C1 period (x" over "units)"). Only a short parenthetical counts
 * as a unit (the longest the labels use, "(clock time, h)", is 15 characters); a longer one
 * ("Significant (1 = yes, Holm-adjusted)") is wider than the name column, so it must stay
 * free to wrap. Returns null when there is nothing to keep together.
 * @param {string} label
 * @returns {{ head: string, unit: string } | null}
 */
export function splitTrailingUnit(label) {
	if (typeof label !== 'string') return null;
	const m = /^(.*\S)(\s+)(\([^()]{1,14}\))$/.exec(label);
	return m ? { head: m[1] + m[2], unit: m[3] } : null;
}
