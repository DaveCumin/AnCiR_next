import { test, expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { openApp, expectNoOverflow } from './helpers.js';

// One mistyped year in a day of 1-min data must not stop Double Logistic, Fit waveform model or
// Moving Analysis (C27 and C28, 2026-12-25; the correlogram's own case is
// correlogram-stray-time.spec.js). The double-logistic fit summed every 24 h cycle between
// 2024 and 2206 at every sample and never came back: the panel said "Need valid inputs to fit
// a double logistic" for as long as it was left. Moving Analysis listed 132,946 windows, all
// but a few of them blank. Crossed here as a user meets it: the file is imported through the
// dialog and each node is added from the palette.
//
// Runs against the built preview or a dev server; it uses the interface only.
//   E2E_BASE_URL=http://localhost:5431 pnpm exec playwright test tests/e2e/stray-time-fits-and-windows.spec.js
// Screenshots go to E2E_SHOTS (default test-results/stray-time-fits-and-windows).

test.use({ viewport: { width: 1500, height: 1000 } });
test.setTimeout(120_000);

const SHOTS = process.env.E2E_SHOTS || 'test-results/stray-time-fits-and-windows';
mkdirSync(SHOTS, { recursive: true });

const FIT_WARNING =
	'One or more times are far from the rest, so the fit covers a mostly empty record and may mean little. Check the time column for a mistyped value.';

/** A day of 1-min data with a 12 h rhythm, row 1000 dated `year` for 2024. */
function strayFile(year) {
	const t0 = Date.UTC(2024, 0, 1);
	const rows = Array.from({ length: 1440 }, (_, i) => [
		i === 1000 ? Date.UTC(year, 0, 1, 16, 40) : t0 + i * 60000,
		(50 + 40 * Math.sin((2 * Math.PI * i) / 720) + ((i * 7919) % 13)).toFixed(2)
	]);
	const stamp = (ms) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
	const lines = ['DateTime,Activity', ...rows.map(([t, y]) => `${stamp(t)},${y}`)];
	return { name: 'stray-time.csv', mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n')) };
}

/** Import the file, add the node from the palette, and open the control panel on it. */
async function addNode(page, type, year = 2206) {
	await page.routeWebSocket(/.*/, () => {}); // no live reload mid-test on a dev server
	await openApp(page);
	await page.locator('button.primary-card', { hasText: 'Import data' }).click();
	await page.locator('#fileInput').setInputFiles(strayFile(year));
	await expect(page.locator('#confirmImport')).toBeVisible({ timeout: 30_000 });
	await page.locator('#confirmImport').click();
	await expect(page.locator('dialog[open]')).toHaveCount(0, { timeout: 30_000 });
	await expect(page.locator('.workflow-node-wrapper')).toHaveCount(1, { timeout: 30_000 });
	await page.getByTestId('palette-trigger').click();
	await page.getByTestId(`palette-item-${type}`).click();
	await expect(page.locator('.workflow-node-wrapper')).toHaveCount(2, { timeout: 20_000 });
	const openBtn = page.locator('button[aria-label="Open control panel"]');
	if (await openBtn.isVisible()) await openBtn.click();
	return page.getByRole('complementary', { name: 'Control panel' });
}

for (const year of [2206, 2025])
	test(`Double Logistic with one row dated ${year} fits the day, and says so`, async ({ page }) => {
		const panel = await addNode(page, 'DoubleLogistic', year);
		await expect(panel.getByText(/Period:\s*(11\.9\d|12\.0\d)\d*\s*h/)).toBeVisible({
			timeout: 25_000
		});
		await expect(panel.getByText(FIT_WARNING)).toBeVisible();
		await expectNoOverflow(panel);
		await page.screenshot({ path: `${SHOTS}/double-logistic-${year}.png` });
	});

test('Fit waveform model as a double logistic on the same file fits, and says so', async ({
	page
}) => {
	const panel = await addNode(page, 'FitFunction');
	await panel.getByRole('combobox', { name: 'Model', exact: true }).selectOption('doublelogistic');
	await expect(panel.getByText(FIT_WARNING)).toBeVisible({ timeout: 25_000 });
	await expect(panel.getByText(/Period:\s*(11\.9\d|12\.0\d)\d*\s*h/)).toBeVisible();
	await expectNoOverflow(panel);
	await page.screenshot({ path: `${SHOTS}/fit-function.png` });
});

test('Moving Analysis on the same file lists the windows with data, and says so', async ({
	page
}) => {
	await addNode(page, 'MovingAnalysis');
	// The node's warnings are at the top of its card.
	const warnings = page.locator('.tp-warnings li');
	await expect(
		warnings.filter({
			hasText:
				/^One or more times are far from the rest, so \d{5,} windows that hold no data, in the empty stretch between them, were left out of the output\. Check the time column for a mistyped value\.$/
		})
	).toBeVisible({ timeout: 25_000 });
	// The windows any other warning counts are the few that were listed.
	const said = (await warnings.allTextContents()).join(' ');
	for (const [, total] of said.matchAll(/\d+ of (\d+) windows?/g))
		expect(Number(total)).toBeLessThan(50);
	await page.screenshot({ path: `${SHOTS}/moving-analysis.png` });
});
