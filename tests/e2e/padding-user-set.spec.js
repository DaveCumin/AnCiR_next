import { test, expect } from '@playwright/test';

// Automatic padding never overwrites a side the user typed (applyAutoPadding, plots/viewBox.js).
// The plot re-measures its margins whenever what its axes print changes: a padding typed in the
// Padding controls used to be replaced as soon as the limits moved, with the control panel open
// (its own re-measure) and closed (the plot's). Shown on the shipped periodogram example, in the
// workspace view. Runs against a dev server (E2E_BASE_URL).

test.use({ viewport: { width: 1500, height: 1000 } });

test('Periodogram: a typed left padding survives limit changes, open or closed', async ({
	page
}) => {
	await page.routeWebSocket(/.*/, () => {});
	await page.goto(
		`/?loadFromURL=${encodeURIComponent('/sessions/demos/demo-periodogram-rhythm.json')}`
	);
	await page.waitForFunction(
		() => window.__core?.plots?.length && !window.__appState.loadingState.isLoading,
		null,
		{ timeout: 60_000 }
	);
	await page.getByTestId('nav-workspace-view').click();
	const svg = page.locator('svg[id="plot80"]');
	await expect(svg).toBeVisible();
	await svg.click({ position: { x: 5, y: 5 } });
	const open = page.locator('button[aria-label="Open control panel"]');
	if (await open.isVisible()) await open.click();
	await page.getByRole('tab', { name: 'Properties' }).click();
	const panel = page.locator('.control-display');

	const left = () => page.evaluate(() => window.__core.plots[0].plot.figurePadding.left);
	const field = panel.getByRole('group').filter({ hasText: 'Padding' }).getByLabel('Left');
	const input = (await field.count()) ? field : panel.getByLabel('Left', { exact: true });
	await input.first().fill('120');
	await input.first().press('Enter');
	await expect.poll(left).toBe(120);
	await expect(
		panel.getByRole('button', { name: 'Reset left padding to automatic' })
	).toBeVisible();

	// Limits change with the panel open: the panel's re-measure leaves the typed side.
	await page.evaluate(() => (window.__core.plots[0].plot.ylimsIN = [0, 500]));
	await page.waitForTimeout(500);
	expect(await left()).toBe(120);

	// And with the panel closed: the plot's own re-measure leaves it too.
	await page.evaluate(() => (window.__appState.showControlPanel = false));
	await page.evaluate(() => (window.__core.plots[0].plot.ylimsIN = [0, 800]));
	await page.waitForTimeout(500);
	expect(await left()).toBe(120);

	// Its reset hands it back to the measure.
	await page.evaluate(() => (window.__appState.showControlPanel = true));
	await panel.getByRole('button', { name: 'Reset left padding to automatic' }).click();
	await expect.poll(left).not.toBe(120);
});
