// @ts-nocheck
// Default args for a new table process, built from its registry `defaults` map.
//
// Extracted from WorkflowEditor so every path that spawns a node — the palette and the AI
// edit — uses ONE recipe. Three details here are load-bearing and easy to get subtly wrong in a
// reimplementation:
//
//   - `defaults` values are wrapped (`{val}`); `out` is a NESTED map of them.
//   - `out` must be a FRESH object. The TableProcess constructor writes the ids of the columns
//     it materialises straight into `args.out`, so handing it the registry's own template
//     object would poison the template for every node created afterwards.
//   - `definition.newNodeArgs` (optional) adds args only a NEW node gets, never a loaded one.
//     They must not live in `defaults`, which fillDefaults also writes into every saved
//     session's node on load. Used by the free-period fits' `periodRangeAuto`
//     (tableProcesses/periodRangeAuto.svelte.js). A function form receives the args the
//     creator set explicitly, so e.g. an AI edit that names a range keeps it.

/**
 * Args a NEW node reads from its data until the user sets them, and the flag (from the
 * definition's newNodeArgs) that says it is still doing so (unitAuto.svelte.js,
 * binSizeAuto.svelte.js, periodRangeAuto.svelte.js, phaseReferenceAuto.svelte.js,
 * fixedPeriodAuto.svelte.js,
 * dataFormatAuto.svelte.js). One list for every reader: the AI edit ends the following when it
 * sets one, and the node manifest (static/nodes.json) documents it.
 */
export const FOLLOWING_FLAG_OF = Object.freeze({
	unit: 'unitAuto',
	dataFormat: 'dataFormatAuto',
	phaseReference: 'phaseReferenceAuto',
	useFixedPeriod: 'fixedPeriodAuto',
	pgBinSize: 'pgBinSizeAuto',
	minPeriod: 'periodRangeAuto',
	maxPeriod: 'periodRangeAuto'
});

/**
 * What a new node's following param takes from its data, as the node manifest says it
 * (`follows`), keyed by param. The headless engine resolves the same (fillOmittedArgs).
 */
export const FOLLOWS_TEXT = Object.freeze({
	unit: 'the unit its angle columns are most likely in',
	dataFormat: 'the layout of its two columns',
	phaseReference: '"clock" on a time x, "start" on a number x',
	useFixedPeriod:
		'true on a time x (a fixed period, so the p-value and CIs are reported), false on a number x',
	pgBinSize: 'the median sampling interval of its x',
	minPeriod: '1 h on a time x; the Nyquist period (two sampling intervals) on a number x',
	maxPeriod: '30 h on a time x; the record span on a number x'
});

/**
 * @param {{defaults?: Map<string, any>, definition?: object}} entry a tableProcessMap registry entry
 * @param {object} [explicit] args the creator sets on top (passed to a `newNodeArgs` function)
 * @returns {object} plain args: params unwrapped, `out` a fresh deep copy of the template
 */
export function buildTableProcessDefaults(entry, explicit = {}) {
	const fromNested = (obj) => {
		const r = {};
		for (const [k, v] of Object.entries(obj)) {
			r[k] = v && v.val !== undefined ? v.val : fromNested(v ?? {});
		}
		return r;
	};
	const args = Object.fromEntries(
		Array.from(entry.defaults?.entries() ?? []).map(([key, value]) =>
			key === 'out' ? ['out', fromNested(value)] : [key, value?.val]
		)
	);
	const extra = entry.definition?.newNodeArgs;
	const fresh = typeof extra === 'function' ? extra(explicit ?? {}) : extra;
	return fresh ? { ...args, ...fresh } : args;
}
