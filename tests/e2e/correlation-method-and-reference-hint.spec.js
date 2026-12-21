import { test, expect } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expectNoOverflow, loadSampleData } from './helpers.js';

// Two decisions of 2026-12-21.
//
// Q3, Correlation ("Drop pre-test and default to Spearman"). A NEW node is Spearman, offers
// Spearman then Pearson, and neither runs nor mentions a normality pre-test. A session SAVED
// with the old default, Auto (or saved before the method was stored), must open with the
// numbers it was saved with, show Auto as selected but retired, and say which method Auto
// picked until the user chooses one. The saved session here is the Correlation example exactly
// as shipped in v85.1 (snapshots/correlation-legacy-auto-v85.1/session.json), whose baked
// outputs were written by the old code: Auto picked Pearson, so Spearman would change them.
//
// Q4, Cosinor ("Close with hint and handbook update"). The Reference time is read in the
// node's phase reference, and the hint under it says which: a clock time on Clock time of day,
// hours from the start of the record on Since first sample, a value of x on a number x.
//
// Panels are measured at the control panel's default (250 px) and narrowest (200 px) width.
// Screenshots go to E2E_SHOTS (default test-results/correlation-method).
// Runs against a dev server (E2E_BASE_URL): it reads state through `window.__core`.

test.use({ viewport: { width: 1500, height: 1000 } });

const SHOTS = process.env.E2E_SHOTS || 'test-results/correlation-method';
mkdirSync(SHOTS, { recursive: true });

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LEGACY = JSON.parse(
	readFileSync(path.join(HERE, 'snapshots/correlation-legacy-auto-v85.1/session.json'), 'utf8')
);
const LEGACY_TP = LEGACY.tableProcesses.find((t) => t.name === 'Correlation');
const NOTICE =
	'This session used Auto, which picked Pearson from a normality check. Auto is no longer offered: choose Spearman or Pearson to make the choice explicit.';
const PEARSON_HINT =
	'Use Pearson when the relationship is a straight line and there are no outliers.';

async function openPanel(page, nodeId, width) {
	await page.evaluate((w) => (window.__appState.widthControlPanel = w), width);
	await page.locator(`.workflow-node-wrapper[data-node-id="${nodeId}"] .tp-title`).first().click();
	const open = page.locator('button[aria-label="Open control panel"]');
	if (await open.count()) await open.click();
	const panel = page.locator('.control-display');
	await expect(panel).toBeVisible();
	return panel;
}

/** Add a node from the palette and return its table process id. */
async function addNode(page, name) {
	const before = await page.evaluate(() => window.__core.tableProcesses.map((t) => t.id));
	await page.locator('.np-trigger').click();
	await page
		.locator('.np-item', { hasText: new RegExp(`^\\s*${name}\\s*$`) })
		.first()
		.click();
	await page.waitForFunction((n) => window.__core.tableProcesses.length > n, before.length, {
		timeout: 10_000
	});
	return page.evaluate(
		(ids) => window.__core.tableProcesses.find((t) => !ids.includes(t.id)).id,
		before
	);
}

const colId = (page, name) =>
	page.evaluate((n) => window.__core.data.find((c) => c.name === n).id, name);
const tpArgs = (page, id, key) =>
	page.evaluate(
		([i, k]) => window.__core.tableProcesses.find((t) => t.id === i).args[k],
		[id, key]
	);

/** Load the v85.1 Correlation example, optionally edited, as a saved session. */
async function loadLegacy(page, edit = (s) => s) {
	const session = edit(structuredClone(LEGACY));
	await page.routeWebSocket(/.*/, () => {}); // no live reload mid-test
	await page.route('**/sessions/test/correlation-legacy-auto.json', (route) =>
		route.fulfill({ contentType: 'application/json', body: JSON.stringify(session) })
	);
	await page.goto(
		`/?loadFromURL=${encodeURIComponent('/sessions/test/correlation-legacy-auto.json')}`
	);
	await page.waitForFunction(
		() => window.__core?.tableProcesses?.length && !window.__appState.loadingState.isLoading,
		null,
		{ timeout: 60_000 }
	);
}

const outputs = (page) =>
	page.evaluate((out) => {
		const read = (k) => [...(window.__core.rawData.get(out[k]) ?? [])];
		return { r: read('r'), pvalue: read('pvalue'), padj: read('padj') };
	}, LEGACY_TP.args.out);
const saved = {
	r: LEGACY.rawData[LEGACY_TP.args.out.r],
	pvalue: LEGACY.rawData[LEGACY_TP.args.out.pvalue],
	padj: LEGACY.rawData[LEGACY_TP.args.out.padj]
};

for (const width of [250, 200]) {
	test(`a new Correlation node is Spearman with no pre-test notice (${width} px panel)`, async ({
		page
	}) => {
		await page.routeWebSocket(/.*/, () => {});
		await loadSampleData(page);
		const id = await addNode(page, 'Correlation');
		expect(await tpArgs(page, id, 'method')).toBe('spearman');
		const [a, b] = [await colId(page, 'val1'), await colId(page, 'more')];
		await page.evaluate(
			([i, ys]) => (window.__core.tableProcesses.find((t) => t.id === i).args.yIN = ys),
			[id, [a, b]]
		);

		const panel = await openPanel(page, `tableprocess_${id}`, width);
		const method = panel.getByLabel('Method');
		await expect(method).toHaveValue('spearman');
		expect(await method.locator('option').allInnerTexts()).toEqual([
			'Spearman (rank / monotonic)',
			'Pearson (linear)'
		]);
		await expect(panel.getByText(PEARSON_HINT)).toBeVisible();
		await expect(panel.getByText(/method:\s*spearman/)).toBeVisible();
		await expect(panel.getByText(/Auto|normality|Jarque/i)).toHaveCount(0);
		await expectNoOverflow(panel);
		await panel.screenshot({ path: path.join(SHOTS, `correlation-new-${width}.png`) });
	});

	test(`a saved Auto session keeps its numbers and shows the notice; choosing a method clears it (${width} px panel)`, async ({
		page
	}) => {
		expect(LEGACY_TP.args.method).toBe('auto');
		await loadLegacy(page);
		const nodeId = `tableprocess_${LEGACY_TP.id}`;
		const panel = await openPanel(page, nodeId, width);

		// The notice is written by the compute, so seeing it means the node has run here.
		await expect(panel.locator('.warn', { hasText: NOTICE })).toBeVisible();
		const method = panel.getByLabel('Method');
		await expect(method).toHaveValue('auto');
		const retired = method.locator('option[value="auto"]');
		await expect(retired).toHaveText('Auto (retired)');
		await expect(retired).toHaveAttribute('disabled', '');
		await expect(panel.getByText(/method:\s*pearson/)).toBeVisible();
		// Exactly the numbers the session was saved with (v85.1, before the change).
		expect(await outputs(page)).toEqual(saved);
		expect(await tpArgs(page, LEGACY_TP.id, 'method')).toBe('auto');
		await expectNoOverflow(panel);
		await panel.screenshot({ path: path.join(SHOTS, `correlation-legacy-auto-${width}.png`) });

		// Choosing a method makes the choice explicit: the notice and the retired option go.
		await method.selectOption('spearman');
		await expect(panel.getByText(/method:\s*spearman/)).toBeVisible();
		await expect(panel.getByText(/This session used Auto/)).toHaveCount(0);
		await expect(method.locator('option[value="auto"]')).toHaveCount(0);
		const now = await outputs(page);
		expect(now.r[0]).not.toBe(saved.r[0]);
		expect(now.r[0]).toBeCloseTo(0.9993989110175627, 9);

		// Pearson, chosen explicitly, is what Auto had picked: the saved numbers again.
		await method.selectOption('pearson');
		await expect(panel.getByText(/method:\s*pearson/)).toBeVisible();
		await expect(panel.getByText(/This session used Auto/)).toHaveCount(0);
		await expect.poll(() => outputs(page)).toEqual(saved);
		await expectNoOverflow(panel);
		await panel.screenshot({ path: path.join(SHOTS, `correlation-legacy-chosen-${width}.png`) });
	});
}

test('a session saved before the method was stored is read as Auto, with the same numbers', async ({
	page
}) => {
	await loadLegacy(page, (s) => {
		delete s.tableProcesses.find((t) => t.name === 'Correlation').args.method;
		return s;
	});
	const panel = await openPanel(page, `tableprocess_${LEGACY_TP.id}`, 250);
	await expect(panel.locator('.warn', { hasText: NOTICE })).toBeVisible();
	await expect(panel.getByLabel('Method')).toHaveValue('auto');
	expect(await outputs(page)).toEqual(saved);
});

for (const width of [250, 200]) {
	test(`Cosinor: the Reference time hint follows the phase reference (${width} px panel)`, async ({
		page
	}) => {
		await page.routeWebSocket(/.*/, () => {});
		await loadSampleData(page);
		const id = await addNode(page, 'Cosinor');
		const [x, y] = [await colId(page, 'REALTIME'), await colId(page, 'val1')];
		await page.evaluate(
			([i, xId, yId]) => {
				const tp = window.__core.tableProcesses.find((t) => t.id === i);
				tp.args.xIN = xId;
				tp.args.yIN = [yId];
			},
			[id, x, y]
		);
		const panel = await openPanel(page, `tableprocess_${id}`, width);
		const hint = panel.locator('.reference-time-hint');
		const reference = panel.getByLabel('Phase reference');

		// A new node on a time x reports clock time, so the reference is a clock time.
		await reference.selectOption('clock');
		await expect(hint).toHaveText(
			'A clock time: 7 is 07:00, for example lights-on. The phase angle is measured from it.'
		);
		await expectNoOverflow(panel);
		await hint.scrollIntoViewIfNeeded();
		await panel.screenshot({ path: path.join(SHOTS, `cosinor-reference-clock-${width}.png`) });

		await reference.selectOption('start');
		await expect(hint).toHaveText(
			'Hours from the start of the record. The phase angle is measured from it.'
		);
		await expectNoOverflow(panel);
		await hint.scrollIntoViewIfNeeded();
		await panel.screenshot({ path: path.join(SHOTS, `cosinor-reference-start-${width}.png`) });

		// On a number x there is no clock: the reference is a value of x.
		const numX = await colId(page, 'the time');
		await page.evaluate(
			([i, xId]) => (window.__core.tableProcesses.find((t) => t.id === i).args.xIN = xId),
			[id, numX]
		);
		await expect(hint).toHaveText(
			"A value of x, in x's units. The phase angle is measured from it."
		);
		await expectNoOverflow(panel);
	});
}
