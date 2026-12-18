/**
 * End-to-end SESSION parity — JS side (NOT a normal test).
 *
 * For every session under static/sessions/{demos,classroom}/ (and the parity-only sessions in
 * tools/parity/sessions/) this reconstructs
 * the session the way the app loads it, runs all table processes to completion
 * (synchronously, via the ThrowOnPost worker → workerPool sync fallback), then
 * records EVERY column's final data keyed by column id. tools/test_session_parity.py
 * runs the same sessions through ancir_runtime.py and asserts the per-column
 * outputs agree — a whole-session JS↔Python check.
 *
 * Run explicitly (gated):
 *   GEN_SESSION_PARITY=1 npx vitest run src/lib/_parity/emitSessionParity.svelte.test.js
 */
import { describe, it } from 'vitest';
import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { core, appConsts, pushObj } from '$lib/core/core.svelte.js';
import { Column } from '$lib/core/Column.svelte';
import { TableProcess } from '$lib/core/TableProcess.svelte';
import { loadProcesses } from '$test/processRegistry.js';
import { loadPlots } from '$test/plotRegistry.js';
import { loadTableProcesses } from '$test/tableProcessRegistry.js';
import { setWorkerFactory } from '$lib/workers/workerPool.js';
import { migrateNumericText } from '$lib/core/numericTextMigration.js';

const ROOT = process.cwd();
// tools/parity/sessions: parity-only sessions that no demo covers (per-column time zones).
const SESSION_DIRS = [
	join(ROOT, 'static', 'sessions', 'demos'),
	join(ROOT, 'static', 'sessions', 'classroom'),
	join(ROOT, 'tools', 'parity', 'sessions')
];
const OUT = join(ROOT, 'tools', 'parity', 'session_js_results.json');

class ThrowOnPost {
	postMessage() {
		throw new Error('session parity: forcing synchronous compute');
	}
	terminate() {}
}

function resetCore() {
	core.data = [];
	core.plots = [];
	core.tableProcesses = [];
	core.groups = [];
	core.notes = [];
	core.nodeNotes = {};
	core.orphanProcesses = [];
	core.storedValues = {};
	core.rawData = new Map();
}

function safeArray(arr) {
	return (arr ?? []).map((v) => (typeof v === 'number' && !Number.isFinite(v) ? null : v));
}

async function loadAndRun(session) {
	// As importJson does before it builds: numbers saved as text become numbers.
	session = migrateNumericText(session).json;
	resetCore();
	core.storedValues = session.storedValues ?? {};
	core.groups = session.groups ?? [];
	core.rawData = new Map(Object.entries(session.rawData ?? {}).map(([k, v]) => [+k, v]));
	for (const cd of session.data ?? []) pushObj(Column.fromJSON(cd));
	// Reconstruct free table-process nodes (out ids preserved → no recompute in
	// the constructor) then run each to completion in session order.
	// Empty every analysis output before anything runs, as test_session_parity.py does on the
	// Python side (blank_outputs). A saved session carries each output's last data, so a JS node
	// that threw or wrote nothing here used to leave that snapshot in place, and the Python port
	// was compared with the file rather than with the engine.
	const byId = new Map(core.data.map((c) => [c.id, c]));
	for (const tpj of session.tableProcesses ?? []) {
		for (let oid of Object.values(tpj.args?.out ?? {})) {
			if (oid && typeof oid === 'object') oid = oid.val;
			const c = byId.get(oid);
			if (c && core.rawData.has(c.data)) core.rawData.set(c.data, []);
		}
	}
	for (const tpj of session.tableProcesses ?? []) {
		core.tableProcesses.push(new TableProcess(tpj, null, tpj.id));
	}
	const errors = [];
	for (const tp of core.tableProcesses) {
		try {
			await tp.doProcess();
		} catch (e) {
			// Recorded, and test_session_parity.py fails the session on it: a JS node that
			// throws has no output to compare the port with.
			errors.push(`TP ${tp.name}: ${e?.message ?? e}`);
		}
	}
	const cols = {};
	for (const c of core.data) {
		cols[c.id] = { type: c.type, name: c.name, values: safeArray(c.getData?.()) };
	}
	return { columns: cols, errors };
}

describe.runIf(process.env.GEN_SESSION_PARITY)('emit session parity (JS)', () => {
	it('runs every session end-to-end', async () => {
		appConsts.processMap = await loadProcesses();
		appConsts.plotMap = await loadPlots();
		appConsts.tableProcessMap = await loadTableProcesses();
		setWorkerFactory(() => new ThrowOnPost());

		const results = {};
		for (const dir of SESSION_DIRS) {
			if (!existsSync(dir)) continue;
			const files = readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'index.json');
			for (const file of files) {
				const session = JSON.parse(readFileSync(join(dir, file), 'utf8'));
				const sid = file.replace(/\.json$/, '');
				try {
					const { columns, errors } = await loadAndRun(session);
					results[sid] = { ok: errors.length === 0, columns, errors };
				} catch (e) {
					results[sid] = { ok: false, error: String(e?.message ?? e) };
				}
			}
		}

		mkdirSync(join(ROOT, 'tools', 'parity'), { recursive: true });
		writeFileSync(OUT, JSON.stringify(results, null, 2), 'utf8');
		console.log(`SESSION PARITY: wrote ${Object.keys(results).length} sessions -> ${OUT}`);
	});
});
