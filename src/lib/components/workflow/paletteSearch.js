// @ts-nocheck

/**
 * Palette search, extracted from NodePalette.svelte so it is testable in isolation.
 *
 * A query is split into words, and an entry matches when EVERY word is found (case-insensitive,
 * as a substring) somewhere in its haystack: family, display name, registry key (type),
 * description, and its hidden `keywords` (from nodeMeta.js; search-only, never rendered). The
 * whole query used to be one substring, so "daily rhythm" found nothing although "rhythm" did
 * (UX review 2026-12-18, U37). Plain-language phrases a newcomer types ("line graph", "average
 * day", "time of day") live in the nodes' keywords.
 *
 * Matches are ranked, best first: the name itself, then a name that starts with the query, then
 * every word in the name, then a keyword phrase, then the rest (description, family). Ties keep
 * the input order.
 */

/**
 * Build the lowercase haystack string a query is matched against.
 * @param {{family?: string, displayName?: string, type?: string, description?: string, keywords?: string[]}} item
 */
export function paletteHaystack(item) {
	const kw = Array.isArray(item.keywords) ? item.keywords.join(' ') : '';
	return `${item.family ?? ''} ${item.displayName ?? ''} ${item.type ?? ''} ${item.description ?? ''} ${kw}`.toLowerCase();
}

/** The words of a query, lowercased. */
export function queryWords(query) {
	return (query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
}

/**
 * How well an entry matches: 0 (best) to 4, or null when it does not match.
 * @param {object} item
 * @param {string} query
 */
export function paletteRank(item, query) {
	const q = (query ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
	const words = queryWords(q);
	if (!words.length) return 4;
	const hay = paletteHaystack(item);
	if (!words.every((w) => hay.includes(w))) return null;
	const name = (item.displayName ?? '').toLowerCase();
	if (name === q) return 0;
	if (name.startsWith(q)) return 1;
	if (words.every((w) => name.includes(w))) return 2;
	const keywords = (Array.isArray(item.keywords) ? item.keywords : []).map((k) =>
		String(k).toLowerCase()
	);
	if (keywords.some((k) => k.includes(q))) return 3;
	return 4;
}

/**
 * Filter palette items by a free-text query, best matches first. An empty or whitespace query
 * returns the input array unchanged.
 * @param {Array} items
 * @param {string} query
 */
export function filterPaletteItems(items, query) {
	if (!queryWords(query).length) return items;
	return items
		.map((item, i) => ({ item, i, rank: paletteRank(item, query) }))
		.filter((r) => r.rank != null)
		.sort((a, b) => a.rank - b.rank || a.i - b.i)
		.map((r) => r.item);
}

/**
 * Every entry the palette offers, sorted by family then name: the import source, the column
 * processes, the table processes and plots not hidden from the palette, a Note and a Group.
 * @param {{processMap?: Map, tableProcessMap?: Map, plotMap?: Map}} maps the registries
 * @param {(name: string) => string} [resolveIcon] maps an icon name to one that exists
 */
export function buildPaletteItems(
	{ processMap = new Map(), tableProcessMap = new Map(), plotMap = new Map() } = {},
	resolveIcon = (name) => name
) {
	const items = [];
	// Import-from-file source. Not a registered table process (the import flow
	// is a modal), so it's injected here so users can always reach it from the
	// Sources family alongside Simulate / Sequence / Blank.
	items.push({
		type: 'import-file',
		kind: 'import',
		displayName: 'Import file',
		family: 'Sources',
		nodeIcon: resolveIcon('add-file'),
		description: 'Import data from a CSV, Excel or AWD file on your computer.',
		keywords: [
			'load',
			'open',
			'upload',
			'csv',
			'excel',
			'awd',
			'data',
			'logger',
			'my file',
			'temperature',
			'activity'
		]
	});
	for (const [key, entry] of processMap.entries()) {
		items.push({
			type: key,
			kind: 'process',
			displayName: entry.displayName || key,
			family: entry.family || 'Other',
			nodeIcon: resolveIcon(entry.nodeIcon),
			description: entry.description || '',
			keywords: entry.keywords || []
		});
	}
	for (const [key, entry] of tableProcessMap.entries()) {
		if (entry.hideFromPalette) continue;
		items.push({
			type: key,
			kind: 'tableProcess',
			displayName: entry.displayName || key,
			family: entry.family || 'Other',
			nodeIcon: resolveIcon(entry.nodeIcon),
			description: entry.description || '',
			keywords: entry.keywords || []
		});
	}
	for (const [key, entry] of plotMap.entries()) {
		if (entry.hideFromPalette) continue;
		items.push({
			type: key,
			kind: 'plot',
			displayName: entry.displayName || key,
			family: entry.family || 'Plots',
			nodeIcon: resolveIcon(entry.nodeIcon),
			description: entry.description || '',
			keywords: entry.keywords || []
		});
	}
	// Annotation node: a pure-canvas Note, no data behaviour.
	items.push({
		type: 'note',
		kind: 'note',
		displayName: 'Note',
		family: 'Other',
		nodeIcon: resolveIcon('edit-value'),
		description: 'Standalone canvas note. Free-form text annotation.',
		keywords: ['comment', 'label', 'text', 'sticky', 'annotate']
	});
	// Visual-container node: a group box that data nodes can be dragged into.
	items.push({
		type: 'group',
		kind: 'group',
		displayName: 'Group',
		family: 'Other',
		nodeIcon: resolveIcon('layer'),
		description: 'A visual container. Drag data nodes into it to group them; drag out to release.',
		keywords: ['container', 'box', 'organise', 'organize', 'frame']
	});
	return items.sort(
		(a, b) => a.family.localeCompare(b.family) || a.displayName.localeCompare(b.displayName)
	);
}

/**
 * The nodes a newcomer most often needs, shown first under "Common" when the search is empty,
 * by palette type (registry key). They also stay in their own families.
 */
export const COMMON_NODE_TYPES = Object.freeze([
	'import-file',
	'scatterplot',
	'actogram',
	'AverageProfile',
	'RhythmicityAnalysis',
	'Cosinor'
]);
