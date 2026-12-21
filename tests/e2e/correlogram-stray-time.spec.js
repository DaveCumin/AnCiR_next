import { test, expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { openApp, expectNoOverflow } from './helpers.js';

// One mistyped timestamp must not freeze the app (C25, 2026-12-21). The autocorrelation took
// its lag count from the time span over the typical step (utils/correlogram.js), so in 2,000
// rows of 1-min data one row dated 2206 for 2024 asked for 48 million lags: adding a
// Correlogram, or switching Rhythmicity Analysis to its correlogram, stopped the page for
// good. Crossed here as a user meets it: the file is imported through the dialog (which sorts
// by time, so the stray row ends up last), and each node is added from the palette. The page
// answers, the correlogram covers the real record (33 h, not 180 years), the 2 h rhythm is
// read, and the node says a time is far from the rest. A second file has its rows shuffled
// and is imported in file order: the correlogram is the one of the rows in time order, and
// says the rows were sorted (it used to be empty, with nothing to say why).
//
// Runs against the built preview or a dev server; it uses the interface only.
//   E2E_BASE_URL=http://localhost:5422 pnpm exec playwright test tests/e2e/correlogram-stray-time.spec.js
// Screenshots go to E2E_SHOTS (default test-results/correlogram-stray-time).

test.use({ viewport: { width: 1500, height: 1000 } });
test.setTimeout(120_000);

const SHOTS = process.env.E2E_SHOTS || 'test-results/correlogram-stray-time';
mkdirSync(SHOTS, { recursive: true });

const LIMITED =
	'One or more times are far from the rest, so the lags were limited. Check the time column for a mistyped value.';
const SORTED = 'The times were not in order, so the rows were sorted by time first.';
const ROWS = 2000;

/** 1-min data with a 2 h rhythm, as [epoch ms, value] rows. */
function rows() {
	const t0 = Date.UTC(2024, 0, 1);
	return Array.from({ length: ROWS }, (_, i) => [
		t0 + i * 60000,
		(50 + 40 * Math.sin((2 * Math.PI * i) / 120) + ((i * 7919) % 13)).toFixed(2)
	]);
}
function csv(name, data) {
	const stamp = (ms) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
	const lines = ['DateTime,Activity', ...data.map(([t, y]) => `${stamp(t)},${y}`)];
	return { name, mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n')) };
}
/** Row 1000 dated 2206 for 2024. */
function strayFile() {
	const data = rows();
	data[1000][0] = Date.UTC(2206, 0, 1, 16, 40);
	return csv('stray-time.csv', data);
}
/** The clean rows in a shuffled order (seeded). */
function shuffledFile() {
	const data = rows();
	let s = 12345;
	const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
	for (let i = data.length - 1; i > 0; i--) {
		const j = Math.floor(rnd() * (i + 1));
		[data[i], data[j]] = [data[j], data[i]];
	}
	return csv('shuffled-rows.csv', data);
}

async function importFile(page, file, { keepFileOrder = false } = {}) {
	await page.routeWebSocket(/.*/, () => {}); // no live reload mid-test on a dev server
	await openApp(page);
	await page.locator('button.primary-card', { hasText: 'Import data' }).click();
	await page.locator('#fileInput').setInputFiles(file);
	await expect(page.locator('#confirmImport')).toBeVisible({ timeout: 30_000 });
	if (keepFileOrder)
		await page
			.getByRole('combobox', { name: 'Sort by' })
			.selectOption({ label: 'None (keep file order)' });
	await page.locator('#confirmImport').click();
	await expect(page.locator('dialog[open]')).toHaveCount(0, { timeout: 30_000 });
	await expect(page.locator('.workflow-node-wrapper')).toHaveCount(1, { timeout: 30_000 });
}

async function addFromPalette(page, type) {
	await page.getByTestId('palette-trigger').click();
	await page.getByTestId(`palette-item-${type}`).click();
	await expect(page.locator('.workflow-node-wrapper')).toHaveCount(2, { timeout: 20_000 });
}

/** The control panel, opened on the node that was just added (it is selected). */
async function controlPanel(page) {
	const openBtn = page.locator('button[aria-label="Open control panel"]');
	if (await openBtn.isVisible()) await openBtn.click();
	return page.getByRole('complementary', { name: 'Control panel' });
}

/** The Correlogram's plot on the canvas. */
const plotOf = (page) => page.locator('svg[id^="plot"]').first();

/** The largest tick label on the plot's lag axis, in hours (NaN before the axis is drawn). */
async function lagAxisMax(page) {
	const ticks = await plotOf(page).locator('g.axis-bottom .tick text').allTextContents();
	const values = ticks.map(Number).filter((v) => Number.isFinite(v));
	return values.length ? Math.max(...values) : NaN;
}

test('a Correlogram of a file with one mistyped year answers, and says so', async ({ page }) => {
	await importFile(page, strayFile());
	await addFromPalette(page, 'correlogram');
	// The page still answers (it used to stop here), and the plot is drawn.
	await expect(plotOf(page)).toBeVisible({ timeout: 20_000 });
	expect(await page.evaluate(() => 1 + 1)).toBe(2);
	// The lag axis covers the real record (33 h of data: lags to 33 h), not 180 years.
	await expect.poll(() => lagAxisMax(page), { timeout: 20_000 }).toBeGreaterThan(10);
	expect(await lagAxisMax(page)).toBeLessThan(40);

	const panel = await controlPanel(page);
	await panel.getByRole('tab', { name: 'Data' }).click();
	await expect(panel.getByText(LIMITED)).toBeVisible();
	// The 2 h rhythm is still read.
	await expect(panel.getByText(/Peak lag: (1\.9\d|2\.0\d) h/)).toBeVisible();
	await expectNoOverflow(panel);
	await page.screenshot({ path: `${SHOTS}/correlogram-stray.png` });
});

test('Rhythmicity Analysis as a correlogram on the same file answers, and says so', async ({
	page
}) => {
	await importFile(page, strayFile());
	await addFromPalette(page, 'RhythmicityAnalysis');
	const panel = await controlPanel(page);
	await panel.getByRole('combobox', { name: 'Analysis', exact: true }).selectOption('correlogram');
	await expect(panel.getByText(LIMITED)).toBeVisible({ timeout: 20_000 });
	expect(await page.evaluate(() => 1 + 1)).toBe(2);
	await expect(panel.getByText(/^Peak lag/).first()).toBeVisible();
	await expectNoOverflow(panel);
	await page.screenshot({ path: `${SHOTS}/rhythmicity-stray.png` });
});

test('rows imported out of time order give the correlogram of the sorted rows', async ({
	page
}) => {
	await importFile(page, shuffledFile(), { keepFileOrder: true });
	await addFromPalette(page, 'correlogram');
	await expect(plotOf(page)).toBeVisible({ timeout: 20_000 });
	// Half the 33 h record, as for the same rows in time order (it used to have no lags).
	await expect.poll(() => lagAxisMax(page), { timeout: 20_000 }).toBeGreaterThan(10);
	expect(await lagAxisMax(page)).toBeLessThan(20);
	const panel = await controlPanel(page);
	await panel.getByRole('tab', { name: 'Data' }).click();
	await expect(panel.getByText(SORTED)).toBeVisible();
	await expect(panel.getByText(/Peak lag: (1\.9\d|2\.0\d) h/)).toBeVisible();
	await page.screenshot({ path: `${SHOTS}/correlogram-shuffled.png` });
});
