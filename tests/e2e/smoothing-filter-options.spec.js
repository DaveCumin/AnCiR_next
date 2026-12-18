import { test, expect } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expectNoOverflow } from './helpers.js';

// The window and transform settings added for the MiMB 362 replications, as a user meets them
// on the shipped examples (saved before the settings existed):
// - Smooth Data's moving average: the Window select (centred, trailing, forward-reverse;
//   utils/smoothing.js ALIGN). The saved node reads Centred and keeps its values; choosing
//   Forward-reverse changes the curve and the hint; Weighted says its weights are not a
//   triangle.
// - Frequency Filter: the Transform select (utils/filters.js TRANSFORM LENGTH). A node saved
//   before the setting (the example with its stored `length` removed) reads "Zero-padded to a
//   power of 2" and says what the padding does.
// Both panels fit at the default width (250 px) and the narrowest (200 px).
// Runs against a dev server (E2E_BASE_URL): it reads state through `window.__core`.

test.use({ viewport: { width: 1500, height: 1000 } });

const SHOTS = process.env.E2E_SHOTS || 'test-results/smoothing-filter-options';
mkdirSync(SHOTS, { recursive: true });

async function open(page, demo, nodeId, legacy) {
	await page.routeWebSocket(/.*/, () => {});
	// `legacy(session)`: serve the example as it was saved before a setting existed.
	if (legacy) {
		const json = JSON.parse(readFileSync(path.join('static/sessions/demos', demo), 'utf8'));
		legacy(json);
		await page.route(`**/sessions/demos/${demo}`, (route) =>
			route.fulfill({ contentType: 'application/json', body: JSON.stringify(json) })
		);
	}
	await page.goto(`/?loadFromURL=${encodeURIComponent(`/sessions/demos/${demo}`)}`);
	await page.waitForFunction(
		() => window.__core && !window.__appState.loadingState.isLoading,
		null,
		{ timeout: 60_000 }
	);
	await page.waitForTimeout(1000);
	await page.locator(`.workflow-node-wrapper[data-node-id="${nodeId}"] .tp-title`).first().click();
	const openBtn = page.locator('button[aria-label="Open control panel"]');
	if (await openBtn.isVisible()) await openBtn.click();
	return page.getByRole('complementary', { name: 'Control panel' });
}

async function fits(page, panel, name) {
	for (const w of [250, 200]) {
		await page.evaluate((v) => (window.__appState.widthControlPanel = v), w);
		await page.waitForTimeout(300);
		await expectNoOverflow(panel);
		await panel.screenshot({ path: path.join(SHOTS, `${name}-${w}.png`) });
	}
	await page.evaluate(() => (window.__appState.widthControlPanel = 250));
}

const select = (panel, label) => panel.getByRole('combobox', { name: label, exact: true });

test('Smooth Data: the moving-average window', async ({ page }) => {
	const panel = await open(page, 'demo-tp-smootheddata.json', 'tableprocess_89');
	const window_ = select(panel, 'Window');
	await expect(window_).toBeVisible();
	const curve = () =>
		page.evaluate(() => {
			const tp = window.__core.tableProcesses.find((t) => t.id === 89);
			const id = Object.entries(tp.args.out).find(([k]) => k !== 'smoothedx')[1];
			return window.__core.data
				.find((c) => c.id === id)
				.getData()
				.slice(0, 40);
		});
	await expect(window_).toHaveValue('centred');
	const hint = panel.getByTestId('moving-average-hint');
	await expect(hint).toContainText('centred');
	const before = await curve();
	await fits(page, panel, 'smooth-centred');

	await window_.selectOption('forward-reverse');
	await expect(hint).toContainText('zero phase');
	await expect.poll(curve).not.toEqual(before);
	// The second 'Type' (the first is the smoother's).
	await select(panel, 'Type').last().selectOption('weighted');
	await expect(hint).toContainText('3): not a triangle');
	await fits(page, panel, 'smooth-forward-reverse-weighted');
});

test('Frequency Filter: a saved node says it zero-pads', async ({ page }) => {
	// The shipped example stores its transform length (mirror) since the demos were regenerated
	// in v84.10; without it, it reads as a node saved before the setting, which means 'pad'.
	const panel = await open(page, 'demo-process-frequencyfilter.json', 'process_8', (json) => {
		for (const p of json.orphanProcesses ?? []) delete p.args?.length;
		for (const c of json.data ?? []) for (const p of c.processes ?? []) delete p.args?.length;
	});
	const transform = select(panel, 'Transform');
	await expect(transform).toHaveValue('pad');
	const note = panel.getByTestId('frequencyfilter-length-note');
	await expect(note).toContainText('zero-padded to the next power of two');
	await fits(page, panel, 'filter-pad');
	await transform.selectOption('mirror');
	await expect(note).toContainText('mirror image');
	await fits(page, panel, 'filter-mirror');
});
