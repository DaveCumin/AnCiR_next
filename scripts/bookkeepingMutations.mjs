#!/usr/bin/env node
// Mutation checks for the bookkeeping guards (vault TODO P9, P11, P12, P13; 2026-12-19).
//
// A guard that cannot fail proves nothing. Each mutation below removes one tracked dependency
// or invalidation that the performance work relies on, runs the guard that should catch it, and
// expects that guard to FAIL. Every file is restored afterwards (also on Ctrl-C).
//
//   node scripts/bookkeepingMutations.mjs                 the vitest guards only
//   E2E_BASE_URL=http://localhost:5173 node scripts/bookkeepingMutations.mjs
//                                                         also the layout ones, against a dev
//                                                         server of this checkout (it hot-reloads
//                                                         each mutation)
//   node scripts/bookkeepingMutations.mjs M3 M7           only these
//
// Exit code 0 when every mutation was caught. Slow (minutes per mutation): not part of the
// suite or the release gate; run it after changing the guards or the code they guard.
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const repo = fileURLToPath(new URL('..', import.meta.url));
const ORACLE_PROCESS = 'src/lib/_tests/bookkeepingOracle.process.guard.svelte.test.js';
const ORACLE_PLOT = 'src/lib/_tests/bookkeepingOracle.plot.guard.svelte.test.js';
const COUNTS = 'src/lib/core/bookkeepingCounts.svelte.test.js';
const E2E = 'tests/e2e/bookkeeping-oracle.spec.js';

const MUTATIONS = [
	{
		id: 'M1',
		what: 'P9: the live graph is built once and never again (tracks nothing)',
		file: 'src/lib/core/core.svelte.js',
		from: 'const liveGraph = $derived.by(() => buildProcessNodeGraph(core, appConsts));',
		to: 'const liveGraph = buildProcessNodeGraph(core, appConsts);',
		guard: ORACLE_PROCESS
	},
	{
		id: 'M2',
		what: 'P11: a claim is no longer created before it is read (no ensureComputeSlot)',
		file: 'src/lib/core/computeOwners.svelte.js',
		from: 'export function ensureComputeSlot(key) {\n\tif (key != null) slotFor(key);',
		to: 'export function ensureComputeSlot(key) {\n\treturn;',
		guard: ORACLE_PROCESS
	},
	{
		id: 'M3',
		what: 'P11: the hidden instance stops tracking its claim',
		file: 'src/lib/components/views/HiddenComputeSlot.svelte',
		from: 'return hasComputeOwner(key);',
		to: 'return untrack(() => hasComputeOwner(key));',
		imports: ["import { untrack } from 'svelte';"],
		guard: ORACLE_PROCESS
	},
	{
		id: 'M4',
		what: 'P12: the axis draw key drops the tick values',
		file: 'src/lib/components/plotbits/Axis.svelte',
		from: 'values.map((d) => [Number(scale(d)), String(format(d))]),',
		to: 'values.length,',
		guard: ORACLE_PLOT
	},
	{
		id: 'M5',
		what: 'P12: the axis draw key drops the label',
		file: 'src/lib/components/plotbits/Axis.svelte',
		from: '\t\t\taxisData.label || defaultLabel,\n',
		to: '',
		guard: ORACLE_PLOT
	},
	{
		id: 'M6',
		what: 'P11 cost: a new attachment function per render (claims churn)',
		file: 'src/lib/core/computeOwners.svelte.js',
		from: '\tlet a = attachments.get(key);',
		to: '\tlet a = null;',
		guard: COUNTS
	},
	{
		id: 'M7',
		what: 'P11 cost: the claim test reads the target object (re-runs on every re-walk)',
		file: 'src/lib/components/views/HiddenComputeSlot.svelte',
		from: 'return hasComputeOwner(key);',
		to: 'return hasComputeOwner(t.key);',
		guard: COUNTS
	},
	{
		id: 'M8',
		what: 'P12 cost: the axis redraws whenever its props are new objects',
		file: 'src/lib/components/plotbits/Axis.svelte',
		from: '\t\tuntrack(drawAxis);',
		to: '\t\tvoid [scale, plotPadding, axisData.label];\n\t\tuntrack(drawAxis);',
		guard: COUNTS
	},
	{
		id: 'M9',
		what: 'P13: the analysis card no longer re-publishes its ports when it resizes',
		file: 'src/lib/components/workflow/TableProcessNode.svelte',
		from: '\t\tconst ro = new ResizeObserver(publishSoon);\n\t\tro.observe(cardEl);',
		to: '\t\tconst ro = new ResizeObserver(() => {});\n\t\tro.observe(cardEl);',
		guard: E2E,
		e2e: true
	},
	{
		id: 'M10',
		what: 'P13: scroll fades no longer re-measure when content changes',
		file: 'src/lib/utils/scrollFade.js',
		from: '\t\t\t\tif (ro) for (const child of el.children) ro.observe(child);\n\t\t\t\tupdateSoon();',
		to: '\t\t\t\tif (ro) for (const child of el.children) ro.observe(child);',
		guard: E2E,
		e2e: true,
		also: {
			from: '\t\t\tro = new ResizeObserver(updateSoon);',
			to: '\t\t\tro = new ResizeObserver(() => {});'
		}
	}
];

const only = process.argv.slice(2);
const e2eBase = process.env.E2E_BASE_URL;
const originals = new Map();

function restoreAll() {
	for (const [file, text] of originals) writeFileSync(join(repo, file), text);
	originals.clear();
}
process.on('SIGINT', () => {
	restoreAll();
	process.exit(130);
});

function apply(m) {
	const path = join(repo, m.file);
	const text = readFileSync(path, 'utf8');
	originals.set(m.file, text);
	let next = text;
	for (const { from, to } of [m, ...(m.also ? [m.also] : [])]) {
		if (!next.includes(from)) throw new Error(`${m.id}: pattern not found in ${m.file}: ${from}`);
		next = next.replace(from, to);
	}
	if (m.imports) next = next.replace('<script>\n', `<script>\n\t${m.imports.join('\n\t')}\n`);
	writeFileSync(path, next);
}

function runGuard(m) {
	if (m.e2e) {
		// Let the dev server pick up the change.
		spawnSync('sleep', ['3']);
		return spawnSync('pnpm', ['exec', 'playwright', 'test', m.guard, '--reporter=line'], {
			cwd: repo,
			env: { ...process.env, E2E_BASE_URL: e2eBase },
			encoding: 'utf8'
		});
	}
	return spawnSync('pnpm', ['vitest', 'run', m.guard], { cwd: repo, encoding: 'utf8' });
}

let missed = 0;
for (const m of MUTATIONS) {
	if (only.length && !only.includes(m.id)) continue;
	if (m.e2e && !e2eBase) {
		console.log(`${m.id} skipped (no E2E_BASE_URL): ${m.what}`);
		continue;
	}
	let caught;
	let why = '';
	try {
		apply(m);
		const r = runGuard(m);
		caught = r.status !== 0;
		// The first failure line, to check it failed for the reason meant (not a crash).
		const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
		why = (out.match(/(AssertionError|Error): [^\n]*/) ?? [''])[0].slice(0, 240);
	} finally {
		restoreAll();
	}
	if (!caught) missed++;
	console.log(`${m.id} ${caught ? 'CAUGHT' : 'MISSED'} by ${m.guard}: ${m.what}`);
	if (caught && why) console.log(`    ${why}`);
}
if (missed) {
	console.log(`${missed} mutation(s) not caught`);
	process.exit(1);
}
