/**
 * Builds the AnCiR node manifest (static/nodes.json) from the LIVE registry —
 * every table-process, column-process and plot, with its inputs/params/outputs,
 * family, description, demo link, and the app version it was generated from.
 *
 * Shared by two tests so they can never disagree:
 *   • generateNodeManifest.svelte.test.js  — writes the file (GEN_MANIFEST=1)
 *   • nodeManifestFreshness.svelte.test.js — fails if the committed file drifts
 *
 * The handbook (a workspace member) imports the committed static/nodes.json
 * directly for its Node Reference, so keeping it fresh keeps the docs correct.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appConsts } from '$lib/core/core.svelte.js';
import { loadProcesses } from '$lib/processes/processMap.js';
import { loadPlots } from '$lib/plots/plotMap.js';
import { loadTableProcesses } from '$lib/tableProcesses/tableProcessMap.js';
import { plotMetricManifestOutputs } from '$lib/plots/plotMetricDefs.js';
import { manifestPortDescription } from '$lib/core/portDescriptions.js';
import { inputPortDisplay } from '$lib/core/inputPortDisplay.js';
import { FOLLOWING_FLAG_OF, FOLLOWS_TEXT } from '$lib/core/tpDefaults.js';

export const MANIFEST_PATH = join(process.cwd(), 'static', 'nodes.json');
const INDEX = join(process.cwd(), 'static', 'sessions', 'demos', 'index.json');

// Default-arg keys that are plumbing, not user-facing parameters.
const INTERNAL_KEYS = new Set([
	'out',
	'valid',
	'forcollected',
	'collectedType',
	'tableProcesses',
	'preProcesses',
	'outColIds',
	'storedValueRefs',
	'aggregates'
]);

// Params whose default is computed at runtime (an RNG seed, or a Date.now()-based
// start/end time) and therefore differs on every generation. Recording them as
// null keeps the manifest DETERMINISTIC — so it doesn't churn on each regen and
// the freshness test can compare byte-exactly. (If a new node adds a volatile
// default under a different name, the freshness test will flag it intermittently
// — add the name here when it does.)
const VOLATILE_DEFAULTS = new Set(['seed', 'startTime', 'endTime']);

// `default` is what a NEW node gets: the registry default overlaid with the definition's
// `newNodeArgs` (core/tpDefaults.js), as the palette, the AI edit and the headless engine's
// runTableProcess all create it. Where that differs from the registry default, the latter is
// `savedDefault`: what a saved session that never stored the param is read with. Listing only
// the registry default told scripts that Nonparametric RA keeps every day (minValidHours 0)
// when a new node drops days under 16 h (study 37, 2026-12-03). Only params the registry
// lists are overlaid; `*Auto` flags resolved from the inputs are not params.
function paramsFromDefaults(defaults, newNodeArgs) {
	const out = [];
	if (!defaults || typeof defaults.entries !== 'function') return out;
	const fresh = (typeof newNodeArgs === 'function' ? newNodeArgs({}) : newNodeArgs) ?? {};
	for (const [key, def] of defaults.entries()) {
		if (INTERNAL_KEYS.has(key)) continue;
		let val = def && Object.prototype.hasOwnProperty.call(def, 'val') ? def.val : undefined;
		if (VOLATILE_DEFAULTS.has(key)) val = null;
		const own = Object.prototype.hasOwnProperty.call(fresh, key) && !VOLATILE_DEFAULTS.has(key);
		// A param a new node reads from its data (FOLLOWING_FLAG_OF) has no fixed default: its
		// `default` is only what a node with no data to read holds, and `follows` says what it
		// takes instead. Listing `minPeriod: 1` alone told a script that a new Cosinor searches
		// from 1 h on any x (guard.docs-behaviour, 2026-12-03).
		const flag = FOLLOWING_FLAG_OF[key];
		const follows = flag && fresh[flag] === true ? { follows: FOLLOWS_TEXT[key] } : {};
		if (own && JSON.stringify(fresh[key]) !== JSON.stringify(val)) {
			out.push({ name: key, default: fresh[key], savedDefault: val, ...follows });
		} else out.push({ name: key, default: val, ...follows });
	}
	return out;
}

// `describe(name)`: what the port expects or produces (core/portDescriptions.js, the same text
// the canvas tooltips show), so the handbook's Node Reference can show it too.
// `shown(port)`: the name the canvas shows for an input (core/inputPortDisplay.js), carried
// as `display` where it differs from the internal name, so the Node Reference can show it.
function portList(ports, describe = () => null, shown = () => null) {
	return (ports ?? []).map((p) => {
		const description = describe(p.name);
		const display = shown(p);
		return {
			name: p.name,
			...(display && display !== p.name ? { display } : {}),
			kind: p.artifactKind ?? p.kind ?? 'column',
			cardinality: p.dynamic || p.cardinality === 'many' ? 'many' : 'one',
			...(p.metric ? { metric: true } : {}),
			...(p.dynamicPrefix ? { dynamicPrefix: p.dynamicPrefix } : {}),
			...(description ? { description } : {})
		};
	});
}

/**
 * Produce the manifest object (does not write it). Deterministic: nodes are
 * sorted by (kind, id), so two runs against the same registry are identical.
 */
export async function buildNodeManifest() {
	appConsts.processMap = await loadProcesses();
	appConsts.plotMap = await loadPlots();
	appConsts.tableProcessMap = await loadTableProcesses();

	// node id -> first showcase demo session url
	const idx = JSON.parse(readFileSync(INDEX, 'utf8'));
	const demoByNode = {};
	for (const s of idx.sessions ?? []) {
		for (const sc of s.showcases ?? []) if (!demoByNode[sc]) demoByNode[sc] = s.url;
	}

	const nodes = [];

	const pushTPorProc = (id, entry, kind) => {
		const spec = entry.nodeSpec ?? entry.definition?.nodeSpec ?? {};
		const inputs = portList(
			spec.inputs,
			(n) => manifestPortDescription(kind, id, n, 'in'),
			inputPortDisplay
		);
		// Params are configuration only — drop keys that are wired input ports.
		const inputNames = new Set(inputs.map((i) => i.name));
		const params = paramsFromDefaults(entry.defaults, entry.definition?.newNodeArgs).filter(
			(p) => !inputNames.has(p.name)
		);
		nodes.push({
			id,
			displayName: entry.displayName ?? id,
			kind,
			family: entry.family ?? 'Other',
			description: entry.description ?? '',
			keywords: entry.keywords ?? [],
			hideFromPalette: !!entry.hideFromPalette,
			inputs,
			params,
			outputs: portList(spec.outputs, (n) => manifestPortDescription(kind, id, n, 'out')),
			demo: demoByNode[id] ?? null
		});
	};

	for (const [id, entry] of appConsts.tableProcessMap.entries())
		pushTPorProc(id, entry, 'tableProcess');
	for (const [id, entry] of appConsts.processMap.entries()) pushTPorProc(id, entry, 'process');

	for (const [id, entry] of appConsts.plotMap.entries()) {
		const def = entry.definition ?? {};
		nodes.push({
			id,
			displayName: entry.displayName ?? def.displayName ?? id,
			kind: 'plot',
			family: entry.family ?? 'Plots',
			description: entry.description ?? '',
			keywords: entry.keywords ?? [],
			hideFromPalette: !!entry.hideFromPalette,
			inputs: (def.defaultDataInputs ?? entry.defaultInputs ?? []).map((n) => {
				const description = manifestPortDescription('plot', id, n, 'in');
				return {
					name: n,
					kind: 'column',
					cardinality: 'many',
					...(description ? { description } : {})
				};
			}),
			params: [],
			// The plot's metric output ports (peak stats, Q-Q r/n, an actogram's five per marker
			// rule), from the same definitions the app mints its columns from.
			outputs: plotMetricManifestOutputs(id).map((o) => {
				const description = manifestPortDescription('plot', id, o.name, 'out');
				return description ? { ...o, description } : o;
			}),
			demo: demoByNode[id] ?? null
		});
	}

	nodes.sort((a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));

	return {
		_comment:
			'Auto-generated from the live registry by generateNodeManifest.svelte.test.js (GEN_MANIFEST=1) / `pnpm manifest:gen`. Do not hand-edit. Consumed by the Chronobiology Handbook Node Reference.',
		generatedFromVersion: appConsts.version ?? null,
		count: nodes.length,
		nodes
	};
}
