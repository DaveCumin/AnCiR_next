import { test, expect } from '@playwright/test';
import { startBlankCanvas } from './helpers.js';

// U34 (UX review 2026-12-18, design improvement 1), walked as a newcomer with a temperature
// logger file: after the import a card asks "What do you want to know?", and each question
// makes the canonical chain already wired; an analysis added from the palette is wired by
// itself when the data leaves no choice. Each is one undo step with the add.
//
// Runs against a dev server (E2E_BASE_URL): it reads the dev-only `window.__core`.

const pad = (n) => String(n).padStart(2, '0');

/** `days` of 10-min temperature, day-first dates, a 24 h rhythm peaking at 15:00 (18 ± 5 °C). */
function temperatureCsv(days = 14) {
	const out = ['Date time,Temperature (°C)'];
	const t0 = Date.UTC(2026, 2, 1);
	for (let i = 0; i < days * 144; i++) {
		const d = new Date(t0 + i * 10 * 60000);
		const stamp = `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
		const h = d.getUTCHours() + d.getUTCMinutes() / 60;
		const wobble = (((i * 7) % 5) - 2) / 10;
		out.push(`${stamp},${(18 + 5 * Math.cos((2 * Math.PI * (h - 15)) / 24) + wobble).toFixed(2)}`);
	}
	return Buffer.from(out.join('\n'));
}
const file = (days = 14) => ({
	name: 'hive_temperature.csv',
	mimeType: 'text/csv',
	buffer: temperatureCsv(days)
});

async function importFile(page, f = file()) {
	await page.getByTestId('palette-trigger').click();
	await page.getByTestId('palette-item-import-file').click();
	await page.locator('#fileInput').setInputFiles([f]);
	await expect(page.locator('#confirmImport')).toBeVisible({ timeout: 30000 });
	await page.locator('#confirmImport').click();
	await expect(page.locator('dialog[open]')).toHaveCount(0, { timeout: 30000 });
}

const card = (page) => page.getByRole('region', { name: 'What do you want to know?' });
const tps = (page) => page.evaluate(() => window.__core.tableProcesses.map((t) => t.toJSON()));
const plots = (page) =>
	page.evaluate(() =>
		window.__core.plots.map((p) => ({ type: p.type, sourceNodeId: p.sourceNodeId }))
	);

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ page }) => {
	await startBlankCanvas(page);
});

test('import, ask "Is there a daily rhythm?", get a wired Cosinor that says so, and a plot', async ({
	page
}) => {
	await expect(card(page)).toHaveCount(0);
	await importFile(page);
	await expect(card(page)).toBeVisible();
	await expect(card(page)).toContainText('About hive_temperature');
	// Announced to screen readers when it appears.
	await expect(page.getByTestId('app-announcer')).toContainText('What do you want to know?');

	await card(page)
		.getByRole('button', { name: /Is there a daily rhythm\?/ })
		.click();
	await expect(card(page)).toHaveCount(0);

	const [cos] = await tps(page);
	expect(cos.name).toBe('Cosinor');
	expect(cos.args.xIN).toBeGreaterThanOrEqual(0);
	expect(cos.args.yIN).toHaveLength(1);
	const nodeId = `tableprocess_${cos.id}`;
	expect(await plots(page)).toEqual([{ type: 'scatterplot', sourceNodeId: nodeId }]);

	const cosCard = page.locator(`.workflow-node-wrapper[data-node-id="${nodeId}"]`);
	await expect(cosCard.getByTestId('result-summary')).toContainText('Clear daily rhythm', {
		timeout: 30000
	});
	await expect(cosCard.getByTestId('result-summary')).toContainText('peak about 15:00');
	// The plot draws: points and a fitted line.
	const plotNode = page.locator('.workflow-node-wrapper[data-node-id^="plot_"]');
	await expect(plotNode).toBeVisible();
	await expect(plotNode.locator('svg path').first()).toBeAttached({ timeout: 30000 });

	// The notice says what was made, with Undo.
	const toast = page.locator('.toast', { hasText: 'Added a Cosinor fit of Temperature' });
	await expect(toast).toBeVisible();
	await expect(toast.getByRole('button', { name: 'Undo' })).toBeVisible();

	// One undo removes the whole chain, and the card comes back.
	await page.keyboard.press('ControlOrMeta+z');
	await expect.poll(() => tps(page)).toEqual([]);
	expect(await plots(page)).toEqual([]);
	await expect(card(page)).toBeVisible();
});

test('the questions work from the keyboard', async ({ page }) => {
	await importFile(page);
	const button = card(page).getByRole('button', { name: /Show me the data over time/ });
	await button.focus();
	await page.keyboard.press('Enter');
	await expect
		.poll(() => plots(page))
		.toEqual([
			{ type: 'scatterplot', sourceNodeId: null },
			{ type: 'actogram', sourceNodeId: null }
		]);
});

test('a question the data cannot answer says why, plainly, and makes nothing', async ({ page }) => {
	// 10 hours of data: less than one day.
	await importFile(page, file(10 / 24));
	await card(page)
		.getByRole('button', { name: /Is there a daily rhythm\?/ })
		.click();
	await expect(page.getByTestId('question-card-message')).toContainText(
		'A daily rhythm needs at least one whole day of data'
	);
	expect(await tps(page)).toEqual([]);
});

test('closed once, the card stays closed in this browser until Help brings it back', async ({
	page
}) => {
	await importFile(page);
	await card(page)
		.getByRole('button', { name: /Close these questions/ })
		.click();
	await expect(card(page)).toHaveCount(0);
	expect(await page.evaluate(() => localStorage.getItem('ancir.questionCard.dismissed'))).toBe('1');
	await page.reload();
	await page.locator('button.primary-card', { hasText: 'Start with a blank canvas' }).click();
	await importFile(page);
	await page.waitForTimeout(500);
	await expect(card(page)).toHaveCount(0);
	// Help brings it back.
	await page.getByTestId('nav-help').click();
	await page.getByTestId('help-questions').click();
	await expect(card(page)).toBeVisible();
	expect(await page.evaluate(() => localStorage.getItem('ancir.questionCard.dismissed'))).toBe(
		null
	);
});

test('an analysis added from the palette is wired when the data leaves no choice; one undo removes it', async ({
	page
}) => {
	await importFile(page);
	const columns = await page.evaluate(() => window.__core.data.length);
	await page.getByTestId('palette-trigger').click();
	await page.getByLabel('Search nodes').fill('Cosinor');
	await page.locator('.np-item', { hasText: 'Cosinor' }).first().click();
	await expect(
		page.locator('.toast', {
			hasText: 'Added Cosinor and connected it to Temperature (°C) over Date time.'
		})
	).toBeVisible();
	const [cos] = await tps(page);
	expect(cos.args.xIN).toBeGreaterThanOrEqual(0);
	expect(cos.args.yIN).toHaveLength(1);
	await expect(
		page
			.locator(`.workflow-node-wrapper[data-node-id="tableprocess_${cos.id}"]`)
			.getByTestId('result-summary')
	).toContainText('Clear daily rhythm', { timeout: 30000 });

	// A plot added next has a choice (the raw data or the Cosinor's fit): it stays unwired.
	await page.getByTestId('palette-trigger').click();
	await page.getByLabel('Search nodes').fill('Scatterplot');
	await page.locator('.np-item', { hasText: 'Scatterplot' }).first().click();
	await expect.poll(() => plots(page)).toHaveLength(1);
	expect(await page.evaluate(() => window.__core.plots[0].plot.data.length ?? 0)).toBe(0);

	// Undo the plot, then the Cosinor: each add was one step, wires and outputs included.
	await page.keyboard.press('ControlOrMeta+z');
	await expect.poll(() => plots(page)).toEqual([]);
	await page.keyboard.press('ControlOrMeta+z');
	await expect.poll(() => tps(page)).toEqual([]);
	expect(await page.evaluate(() => window.__core.data.length)).toBe(columns);
});
