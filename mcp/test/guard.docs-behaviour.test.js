// Guard: the node manifest (static/nodes.json, what the handbook's Node Reference, scripts and
// the MCP clients read) says what the engine and the GUI do, for EVERY registered table process,
// column transform and plot:
//
//   · port names: the manifest's inputs and outputs are the definition's nodeSpec ports, every
//     nodeSpec input is a field the engine wires (columnIdFields), and every output a run of the
//     node's catalogue instance makes is one the manifest names;
//   · defaults: a param's `default` is what a NEW node gets (the engine's fillOmittedArgs, the
//     same recipe as the palette's buildTableProcessDefaults), `savedDefault` (else `default`)
//     what a loaded session that never stored it reads (the registry default), and running the
//     node with a documented default written out gives what running it with the param left out
//     gives, unless the manifest says the param `follows` the data;
//   · optional inputs: a single-column input documented "Optional" runs with nothing wired, one
//     documented "Required" is refused without it, and every single-column input says which.
//
// Generalises 2026-12-03 exemplar findings: nodes.json listed Nonparametric RA's registry
// default (minValidHours 0) where a new node drops days under 16 h (study 37); add_plot
// refused a Boxplot with no x that the docs called optional (guard.plot-inputs covers plots'
// optional inputs); a new Cosinor's period range was listed as 1 to 48 h on any x.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AncirSession, fillOmittedArgs } from '../src/engine/session.js';
import { appConsts } from '$lib/core/core.svelte.js';
import { getColumnById } from '$lib/core/Column.svelte';
import { importSpecInputs, engineArgs } from './guardSupport.js';
import { ensureRegistry, specOf, tableProcesses, columnProcesses } from './seriesGuardSupport.js';

await ensureRegistry();

const MANIFEST = JSON.parse(
	readFileSync(join(import.meta.dirname, '..', '..', 'static', 'nodes.json'), 'utf8')
).nodes;
const docOf = (kind, id) => MANIFEST.find((n) => n.kind === kind && n.id === id);

/** Engine input fields that are not ports, with why. */
const NOT_PORTS = {
	// Filled from Collect Columns' yIN in collected mode (ColumnFunctions.svelte); the port is xsIN.
	'ColumnFunctions.yIN': 'collected-mode copy of xsIN',
	// The ids of the columns it owns (its outputs), not an input.
	'CollectColumns.outColIds': 'output column ids'
};

/** Ports that are not engine fields, with why. */
const NOT_FIELDS = {
	// Its column references live inside the formula's tokens ({ colId }), which the engine
	// resolves itself (session.js), not in a column-id field.
	'FormulaColumn.tokens': 'column refs inside formula tokens'
};

/**
 * What else an optional input's documented "empty" case needs, so the node is run as its
 * description says it works without that input.
 */
const WITHOUT = {
	// "Empty: two or more y columns, each its own group" (the catalogue wires one y).
	'GroupComparison.xIN': (a) => ({ yIN: [a.yIN[0], a.yIN[0]] }),
	// "Wire a time for both A and B ... or for neither": optional as a pair.
	'JoinData.aTimeIN': () => ({ bTimeIN: -1 }),
	'JoinData.bTimeIN': () => ({ aTimeIN: -1 })
};

/**
 * Nodes whose output KEYS the manifest does not spell, with why: their one port (cardinality
 * many) carries a key per column it makes, and the key has no fixed prefix to document.
 */
const KEYS_BY_PORT = {
	CollectColumns: 'one `col_<n>` per collected column, all on the outCols port',
	Split: 'one `<colId>_<segment>` per y and segment, all on the segments port'
};

/** Params whose behaviour with the documented default is not compared, with why. */
const NOT_RUN = {
	// Runtime values recorded as null in the manifest so it is deterministic (VOLATILE_DEFAULTS).
	seed: 'volatile (an RNG seed)',
	startTime: 'volatile (Date.now())',
	endTime: 'volatile (Date.now())',
	permutationSeed: 'a new node draws a fresh seed'
};

/** Outputs a run makes that match a documented name: exact, `prefix_*`, or `<colId>_<key>`. */
function documented(key, outputs) {
	return outputs.some((o) => {
		if (o.name === key) return true;
		if (o.name.endsWith('*')) return key.startsWith(o.name.slice(0, -1));
		if (/^<colId>_/.test(o.name)) return /^\d+_/.test(key);
		if (/^r\*_/.test(o.name)) return true;
		return false;
	});
}

/** Run a catalogue instance; outputs as { key: data } (ids normalised to their position). */
async function runSpec(name, over = {}, adjust = null) {
	const spec = specOf(name);
	const s = new AncirSession(`docs-${name}`);
	const ids = importSpecInputs(s, spec, 'd');
	const args = { ...engineArgs(spec, ids), ...over };
	if (adjust) Object.assign(args, adjust(args));
	const res = await s.runTableProcess(name, args);
	const out = {};
	for (const o of res.outputs ?? []) {
		let key = o.key;
		ids.forEach((id, i) => (key = key.replace(new RegExp(`(^|_)${id}(?=_|$)`), `$1#${i}`)));
		out[key] = getColumnById(o.columnId)?.getData() ?? [];
	}
	return {
		valid: res.valid !== false,
		error: res.error,
		out,
		keys: (res.outputs ?? []).map((o) => o.key)
	};
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const VOLATILE_OUT = /seed|perm_|permstats|null/i;

describe('the node manifest says what the engine and the GUI do', () => {
	it('lists every registered node, and nothing else', () => {
		const want = [
			...tableProcesses().map(([n]) => `tableProcess:${n}`),
			...columnProcesses().map(([n]) => `process:${n}`),
			...[...appConsts.plotMap.keys()].map((n) => `plot:${n}`)
		].sort();
		const have = MANIFEST.map((n) => `${n.kind}:${n.id}`).sort();
		expect(have).toEqual(want);
	});

	for (const [name, entry] of tableProcesses()) {
		it(`table process ${name}`, async () => {
			const doc = docOf('tableProcess', name);
			const spec = entry.definition?.nodeSpec ?? entry.nodeSpec ?? {};
			const problems = [];

			// Port names.
			const specIn = (spec.inputs ?? []).map((p) => p.name);
			const docIn = (doc.inputs ?? []).map((p) => p.name);
			if (!same(docIn, specIn)) problems.push(`inputs ${docIn} documented, ${specIn} defined`);
			const fields = [
				...(entry.columnIdFields?.scalar ?? []),
				...(entry.columnIdFields?.array ?? [])
			];
			for (const f of specIn)
				if (!fields.includes(f) && !NOT_FIELDS[`${name}.${f}`])
					problems.push(`input ${f} is not an engine field`);
			for (const f of fields)
				if (!specIn.includes(f) && !NOT_PORTS[`${name}.${f}`])
					problems.push(`engine field ${f} is neither a port nor listed in NOT_PORTS`);
			const docOut = (doc.outputs ?? []).map((p) => p.name);
			const specOut = (spec.outputs ?? []).map((p) => p.name);
			if (!same(docOut, specOut)) problems.push(`outputs ${docOut} documented, ${specOut} defined`);

			// Defaults: new node (engine) and loaded session (registry).
			const fresh = fillOmittedArgs(entry, {});
			for (const p of doc.params ?? []) {
				if (NOT_RUN[p.name] && p.default === null) continue;
				if (!same(fresh[p.name], p.default))
					problems.push(
						`${p.name}: default ${JSON.stringify(p.default)} documented, a new node gets ${JSON.stringify(fresh[p.name])}`
					);
				const saved = entry.defaults?.get?.(p.name)?.val;
				const docSaved = 'savedDefault' in p ? p.savedDefault : p.default;
				if (!same(saved, docSaved))
					problems.push(
						`${p.name}: savedDefault ${JSON.stringify(docSaved)} documented, a loaded session reads ${JSON.stringify(saved)}`
					);
			}

			// A param a new node takes from its data must say so (`follows`): on the catalogue's
			// inputs, a new node with every documented param left out gets the documented default.
			{
				const s = new AncirSession(`docs-fresh-${name}`);
				const ids = importSpecInputs(s, specOf(name), 'f');
				const wired = engineArgs(specOf(name), ids);
				const inputsOnly = Object.fromEntries(
					fields.filter((f) => f in wired).map((f) => [f, wired[f]])
				);
				const got = fillOmittedArgs(entry, structuredClone(inputsOnly));
				for (const p of doc.params ?? [])
					if (!p.follows && !NOT_RUN[p.name] && !same(got[p.name], p.default))
						problems.push(
							`${p.name}: a new node on this data gets ${JSON.stringify(got[p.name])}, documented ${JSON.stringify(p.default)} with no \`follows\``
						);
			}

			// Behaviour: the catalogue instance, and the same with every documented default it
			// leaves out written in. A param that follows the data is not a fixed default.
			const base = await runSpec(name);
			expect(base.valid, `${name}: ${base.error}`).toBe(true);
			if (!KEYS_BY_PORT[name])
				for (const k of base.keys)
					if (
						!documented(k.replace(/_\d+$/, '_*').replace(/^\d+_/, '0_'), doc.outputs ?? []) &&
						!documented(k, doc.outputs ?? [])
					)
						problems.push(`output ${k} is not documented`);
			const specArgs = engineArgs(specOf(name), [0, 1, 2, 3, 4, 5, 6, 7]);
			const written = {};
			for (const p of doc.params ?? [])
				if (!(p.name in specArgs) && !p.follows && !NOT_RUN[p.name]) written[p.name] = p.default;
			const explicit = await runSpec(name, structuredClone(written));
			for (const [k, v] of Object.entries(base.out)) {
				if (VOLATILE_OUT.test(k)) continue;
				if (!same(v, explicit.out[k]))
					problems.push(`${k}: differs when the documented defaults are written out`);
			}

			// Optional or required single-column inputs: the text says which, the engine agrees.
			for (const inp of doc.inputs ?? []) {
				if (inp.cardinality !== 'one') continue;
				const text = inp.description ?? '';
				const says = /\bOptional\b/.test(text)
					? 'optional'
					: /\bRequired\b/.test(text)
						? 'required'
						: null;
				if (!says) {
					problems.push(
						`input ${inp.name}: the description says neither "Required" nor "Optional"`
					);
					continue;
				}
				const without = await runSpec(name, { [inp.name]: -1 }, WITHOUT[`${name}.${inp.name}`]);
				const runs = without.valid && Object.keys(without.out).length > 0;
				if (says === 'optional' && !runs)
					problems.push(
						`input ${inp.name} is documented Optional, but nothing runs without it (${without.error})`
					);
				if (says === 'required' && runs)
					problems.push(`input ${inp.name} is documented Required, but the node runs without it`);
			}

			if (problems.length) throw new Error(`${name}:\n  ${problems.join('\n  ')}`);
		}, 60000);
	}

	for (const [name, entry] of columnProcesses()) {
		it(`transform ${name}`, () => {
			const doc = docOf('process', name);
			const problems = [];
			const spec = entry.definition?.nodeSpec ?? entry.nodeSpec ?? {};
			const specIn = (spec.inputs ?? []).map((p) => p.name);
			if (
				!same(
					(doc.inputs ?? []).map((p) => p.name),
					specIn
				)
			)
				problems.push('input names');
			// Defaults: a new transform (registry defaults + newNodeArgs, as the Process
			// constructor gives one) and a loaded one (the registry defaults alone).
			const extra = entry.definition?.newNodeArgs;
			const fresh = (typeof extra === 'function' ? extra({}) : extra) ?? {};
			for (const p of doc.params ?? []) {
				const reg = entry.defaults?.get?.(p.name)?.val;
				const made = p.name in fresh ? fresh[p.name] : reg;
				if ('default' in p && !same(made, p.default))
					problems.push(
						`${p.name}: default ${JSON.stringify(p.default)} documented, a new node gets ${JSON.stringify(made)}`
					);
				const docSaved = 'savedDefault' in p ? p.savedDefault : p.default;
				if ('default' in p && !same(reg, docSaved))
					problems.push(
						`${p.name}: savedDefault ${JSON.stringify(docSaved)} documented, a loaded node reads ${JSON.stringify(reg)}`
					);
			}
			const regKeys = [...(entry.defaults?.keys?.() ?? [])];
			const docKeys = (doc.params ?? []).map((p) => p.name);
			if (!same([...regKeys].sort(), [...docKeys].sort()))
				problems.push(`params ${docKeys} documented, ${regKeys} applied`);
			if (problems.length) throw new Error(`${name}:\n  ${problems.join('\n  ')}`);
		});
	}

	for (const [type, entry] of appConsts.plotMap) {
		it(`plot ${type}: its input ports are its data fields`, () => {
			const doc = docOf('plot', type);
			expect((doc.inputs ?? []).map((p) => p.name)).toEqual(entry.defaultInputs ?? []);
		});
	}
});
