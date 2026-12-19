import { test, expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expectNoOverflow } from './helpers.js';

// Dowse's rhythmicity index (utils/correlogram.js rhythmicityIndex) as a user meets it: the
// shipped Rhythmicity Analysis example switched to its correlogram reports
// rhythmicity_index beside peak_correlation, the note says which is which, a min lag blanks
// the index and the note says why. The panel fits at 250 px and 200 px.
// Runs against a dev server (E2E_BASE_URL): it reads state through `window.__core`.

test.use({ viewport: { width: 1500, height: 1000 } });

const SHOTS = process.env.E2E_SHOTS || 'test-results/rhythmicity-index';
mkdirSync(SHOTS, { recursive: true });

test('Rhythmicity Analysis correlogram reports the rhythmicity index', async ({ page }) => {
	await page.routeWebSocket(/.*/, () => {});
	await page.goto(
		`/?loadFromURL=${encodeURIComponent('/sessions/demos/demo-tp-rhythmicityanalysis.json')}`
	);
	await page.waitForFunction(
		() => window.__core && !window.__appState.loadingState.isLoading,
		null,
		{ timeout: 60_000 }
	);
	await page.waitForTimeout(1000);
	await page
		.locator('.workflow-node-wrapper[data-node-id="tableprocess_84"] .tp-title')
		.first()
		.click();
	const openBtn = page.locator('button[aria-label="Open control panel"]');
	if (await openBtn.isVisible()) await openBtn.click();
	const panel = page.getByRole('complementary', { name: 'Control panel' });

	await panel.getByRole('combobox', { name: 'Analysis', exact: true }).selectOption('correlogram');
	const note = panel.getByTestId('rhythmicity-index-note');
	await expect(note).toContainText('third peak counting lag 0');
	await expect(panel.getByText(/^Rhythmicity index \(RI\): /)).toBeVisible();

	const ri = () =>
		page.evaluate(() => {
			const tp = window.__core.tableProcesses.find((t) => t.id === 84);
			const id = Object.entries(tp.args.out).find(([k]) => k.endsWith('rhythmicity_index'))?.[1];
			const col = window.__core.data.find((c) => c.id === id);
			return col ? col.getData()[0] : undefined;
		});
	// A clean 24 h example: the third peak is near lag 48 h, well above 2 / sqrt(N).
	await expect.poll(ri).toBeGreaterThan(0.3);

	for (const w of [250, 200]) {
		await page.evaluate((v) => (window.__appState.widthControlPanel = v), w);
		await page.waitForTimeout(300);
		await expectNoOverflow(panel);
		await panel.screenshot({ path: path.join(SHOTS, `panel-${w}.png`) });
	}
	await page.evaluate(() => (window.__appState.widthControlPanel = 250));

	// A min lag cuts off lag 0: the index is blank and the note says why.
	await page.evaluate(() => {
		window.__core.tableProcesses.find((t) => t.id === 84).args.corrMinLag = 6;
	});
	await expect(note).toContainText('blank with a min lag');
	await expect.poll(ri).toBeNaN();
});
