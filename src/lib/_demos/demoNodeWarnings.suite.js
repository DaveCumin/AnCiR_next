// @ts-nocheck
// Every shipped example (demos, classroom lessons and the book's sessions) loads through the real importJson and
// the real components, and no analysis node shows a warning the example does not mean to
// show.
//
// Why: the crepuscular example shipped with its Rayleigh time wired to `xIN`, a key the node
// does not read, so the test ran on the activity counts as clock hours. Nothing failed; the
// node only showed a notice, and nobody looked. A warning on a shipped example is either a
// lesson (listed below, with the reason) or a bug.
//
// It also checks the wires each example draws: one per connection, never two (checkWires).
//
// The examples are split across SHARDS test files (demoNodeWarnings.guard*.svelte.test.js),
// each taking every SHARDS-th example, so Vitest runs them on separate workers instead of one
// 40 s file. Each example is independent: the next one starts only after the previous one's
// load has finished (even one that timed out), on an emptied session (see afterEach).
import { describe, expect, beforeAll, afterEach } from 'vitest';
import { trackedTests } from '$test/trackedTests.js';
import { render, cleanup } from '@testing-library/svelte';
import { flushSync, tick } from 'svelte';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { core, appConsts, appState, getProcessNodeGraph } from '$lib/core/core.svelte.js';
import { _resetComputeOwners } from '$lib/core/computeOwners.svelte.js';
import { resetSession } from '$lib/core/sessionLoad.svelte.js';
import { importJson } from '$lib/components/iconActions/Setting.svelte';
import { history } from '$lib/core/opHistory.svelte.js';
import { paramDiffWatcher } from '$lib/core/paramDiffWatcher.svelte.js';
import { loadProcesses } from '$test/processRegistry.js';
import { loadPlots } from '$test/plotRegistry.js';
import { loadTableProcesses } from '$test/tableProcessRegistry.js';
import { setWorkerFactory } from '$lib/workers/workerPool.js';
import AppViews from '$lib/components/views/__fixtures__/AppViews.svelte';

/** How many guard files share the examples; shard k is demoNodeWarnings.guard.<k>... (k > 0). */
export const SHARDS = 4;

/**
 * Per-example budget. Measured 2026-11-21 (8 cores, load average ~19 from other processes):
 * one example takes 0.3 s at the median and 1.4 s at the slowest (demo-workflow-masking), so
 * 60 s is about 40 times the slowest. That covers a heavily loaded machine; a machine that
 * SLEEPS mid-run (the v82.70 gate ran with the lid closed for 6.5 h) fails any wall-clock
 * budget, and afterEach below keeps that to the examples it actually caught.
 */
const EXAMPLE_TIMEOUT_MS = 60_000;

const DIRS = ['static/sessions/demos', 'static/sessions/classroom', 'static/sessions/book'].map(
	(d) => join(process.cwd(), d)
);

/**
 * Warnings an example shows on purpose: `file -> [pattern, ...]`. Each pattern must match a
 * warning that is actually shown (a stale entry fails), and every shown warning must match
 * one pattern.
 */
const INTENDED = {
	// The node's own caveats, true of the example's data (listed 2026-11-21 when this guard
	// was added; each is a statistical caveat, not a wiring or unit error).
	// Timed (weighted) Rayleigh has no valid p-value; the example reads R and the acrophase.
	'demo-workflow-crepuscular.json': [/^RayleighTest: Timed mode reports R and the acrophase/],
	// The demo's inputs include a non-normal variable, which is what the node is for.
	'demo-tp-normalitytest.json': [/^NormalityTest: Non-normal at α=0\.05/],
	// Exploratory analysis: income is right-skewed on purpose.
	// Spearman is the Correlation default since v85.2, and this example's variables hold tied
	// values, so the node says its p-value is the t approximation.
	'demo-workflow-stats-eda.json': [
		/^NormalityTest: Non-normal at α=0\.05: income\./,
		/^Correlation: Tied values are present; the Spearman p-value is then the t approximation/
	],
	'demo-tp-correlation.json': [
		/^Correlation: Tied values are present; the Spearman p-value is then the t approximation/
	],
	// Twelve noise records and Anscombe's 11-point sets are small samples for shape statistics.
	// Pure-noise records: a spurious peak can land anywhere, including on the edge of the
	// 20 to 28 h range, which is part of what the example shows.
	'demo-workflow-noise-peak.json': [
		/^DescribeData: Skewness and kurtosis need about n ≥ 20/,
		/^RhythmicityAnalysis: noise \d+: The peak \(\d+\) is at the edge of the period range searched/
	],
	'demo-workflow-stats-anscombe.json': [/^DescribeData: Skewness and kurtosis need about n ≥ 20/],
	// Small counts: the example then runs Fisher's exact test beside chi-square.
	'demo-workflow-stats-fisher-exact.json': [/^ChiSquared: \d of 4 expected counts are below 5/],
	'demo-workflow-stats-two-groups-counts.json': [
		/^ChiSquared: \d of 4 expected counts are below 5/
	],
	// Six subjects per group, hourly actigraphy (autocorrelated residuals), unequal spread.
	'demo-workflow-rest-activity.json': [
		/^Cosinor: The F-test p-value for "Consolidated\d" assumes independent/,
		/^GroupComparison: .*Normality check skipped because n = 6/,
		/^GroupComparison: .*Group variances differ by more than 4×/
	],
	// Three off-wrist episodes (36 h of 14 days) are marked on purpose: the share passes the
	// 10% check, and the cleaned series then has that many empty epochs, which is the point.
	// Book sessions (static/sessions/book, generateBookSessions.svelte.test.js). Each warning is
	// part of what the book's box teaches, or a caveat true of the box's data.
	// The daylight-saving note is the box's subject.
	'book-ch04-time-zones.json': [
		/^NonparametricRA: Daylight saving ended on 27 Oct 2024 in Europe\/London\. Days are 24 h of elapsed time/
	],
	// Record B's 12.4 h component is not a harmonic, so the fixed 24 h model leaves it in the
	// residuals: the comparison the box asks for.
	'book-ch10-several-components.json': [
		/^Cosinor: The F-test p-value for "B detrended" assumes independent/
	],
	// A phase response curve spans one circadian cycle (CT 0 to 22) by design.
	'book-ch14-prc.json': [/^Cosinor: Short record: 0\.9 cycles at a period of 24/],
	// Binned activity is autocorrelated; the session reads the block permutation p-value.
	'book-ch17-reproducible-record.json': [
		/^Cosinor: The F-test p-value for "60 min bins" assumes independent/,
		/^Cosinor: The F-test p-value for "15 min bins" assumes independent/
	],
	// Red noise: the warning is pitfall 2 itself.
	'book-ch17-tests-disagree.json': [
		/^Cosinor: The F-test p-value for "record \(red noise\)" assumes independent/
	],
	'demo-workflow-nonwear-actigraphy.json': [
		/^MarkNonWear: activity: [\d.]+% of the data were marked as non-wear/,
		/^NonparametricRA: "activity without non-wear": \d+% of the 1 h epochs have no data/
	]
};

/** Every shipped example, in a fixed (sorted) order so the shards are stable. */
const sessions = DIRS.flatMap((dir) =>
	readdirSync(dir)
		.filter((f) => f.endsWith('.json') && f !== 'index.json' && !f.includes('[conflicted]'))
		.sort()
		.map((f) => ({ file: f, path: join(dir, f) }))
);

class ThrowOnPost {
	postMessage() {
		throw new Error('synchronous compute in tests');
	}
	terminate() {}
}

async function settle(rounds = 8) {
	for (let i = 0; i < rounds; i++) {
		flushSync();
		await tick();
		await new Promise((r) => setTimeout(r, 20));
	}
	flushSync();
}

/**
 * One wire per connection: no two drawn wires join the same output port to the same input port,
 * and every connection of the graph is drawn. (Two wires that only LOOK like one connection, by
 * running into the same port on their way elsewhere, are tests/e2e/doubled-wires.spec.js.)
 */
function checkWires() {
	const connectionOf = (parts) => parts.slice(0, 4).join('|'); // without the wire's type
	const drawn = [...document.querySelectorAll('.canvas-edges .edge-hit')].map((el) =>
		connectionOf(el.dataset.edgeKey.split('|'))
	);
	const inGraph = getProcessNodeGraph().connections.map((c) =>
		connectionOf([c.fromId, c.fromPort, c.toId, c.toPort])
	);
	expect(drawn.filter((k, i) => drawn.indexOf(k) !== i)).toEqual([]);
	expect(inGraph.filter((k, i) => inGraph.indexOf(k) !== i)).toEqual([]);
	expect([...drawn].sort()).toEqual([...inGraph].sort());
}

async function checkExample(file, path) {
	appState.view = 'canvas';
	render(AppViews);
	await settle(2);
	await importJson(JSON.parse(readFileSync(path, 'utf8')));
	await settle();
	const shown = core.tableProcesses.flatMap((tp) =>
		(tp.warnings ?? []).map((w) => `${tp.name}: ${w}`)
	);
	const intended = INTENDED[file] ?? [];
	const unexplained = shown.filter((w) => !intended.some((re) => re.test(w)));
	const stale = intended.filter((re) => !shown.some((w) => re.test(w)));
	expect({ unexplained, stale }).toEqual({ unexplained: [], stale: [] });
	checkWires();
}

/**
 * Define the guard for one shard (0 .. SHARDS-1). Shard 0 also checks that the examples are
 * found and that every shard file exists, so no example can drop out of the guard unnoticed.
 */
export function defineDemoWarningGuard(shard) {
	// A test that times out is only abandoned by Vitest, not stopped: its load keeps running and
	// holds importJson's one-load-at-a-time lock, so the next example would fail with "Another
	// session is still loading". afterEach waits for it, so one slow example only fails itself.
	const { it, settled } = trackedTests();

	beforeAll(async () => {
		appConsts.processMap = await loadProcesses();
		appConsts.plotMap = await loadPlots();
		appConsts.tableProcessMap = await loadTableProcesses();
		setWorkerFactory(() => new ThrowOnPost());
		history.init();
	});
	afterEach(async () => {
		await settled();
		cleanup();
		paramDiffWatcher._disposeForTests();
		_resetComputeOwners();
		// Each example starts from an empty session, not from the previous example's nodes.
		resetSession();
		appState.canvasSelectedNodeId = null;
		history.clear();
	}, EXAMPLE_TIMEOUT_MS);

	describe(`shipped examples show no unintended node warnings (shard ${shard + 1} of ${SHARDS})`, () => {
		if (shard === 0) {
			it('the examples are found', () => expect(sessions.length).toBeGreaterThan(50));
			it('every shard has its guard file', () => {
				const here = readdirSync(join(process.cwd(), 'src/lib/_demos'));
				const want = Array.from({ length: SHARDS }, (_, k) =>
					k === 0
						? 'demoNodeWarnings.guard.svelte.test.js'
						: `demoNodeWarnings.guard.${k}.svelte.test.js`
				);
				expect(want.filter((f) => !here.includes(f))).toEqual([]);
			});
		}
		sessions.forEach(({ file, path }, i) => {
			if (i % SHARDS !== shard) return;
			it(file, () => checkExample(file, path), EXAMPLE_TIMEOUT_MS);
		});
	});
}
