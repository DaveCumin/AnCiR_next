import { test, expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { openApp, startBlankCanvas } from './helpers.js';

// First impressions for a newcomer (UX review 2026-12-18, U41): the start screen says what the
// app is and has one link to more examples (there were three); the AI dialog's example prompts
// lead with questions; and a column in the Data panel carries no empty "Label" field, only an
// "Add group label" button, while a column that has a label shows it.

// SHOTS_DIR=<folder> keeps pictures (for a review by eye).
const SHOTS = process.env.SHOTS_DIR;
async function shot(target, name) {
	if (!SHOTS) return;
	mkdirSync(SHOTS, { recursive: true });
	await target.screenshot({ path: join(SHOTS, name) });
}

test('the start screen names the app, says what it is for, and has one link to more examples', async ({
	page
}) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	await openApp(page);
	const start = page.locator('[aria-labelledby="start-heading"]');
	const brand = start.getByTestId('start-brand');
	await expect(brand).toContainText('AnCiR');
	await expect(brand).toContainText('Find and measure daily rhythms in time-series data');
	// Above the heading, and inside the card.
	const b = await brand.boundingBox();
	const h = await start.getByRole('heading', { level: 1 }).boundingBox();
	expect(b.y + b.height).toBeLessThanOrEqual(h.y + 1);

	// One way to more examples.
	await page.locator('button.example-open').first().waitFor();
	const links = start
		.locator('button:not(.example-open):not(.primary-card), a')
		.filter({ hasText: /show all|more|library|browse/i });
	await expect(links).toHaveCount(1);
	await expect(links).toHaveText(/^Show all \d+$/);
	const shown = await page.locator('button.example-open').count();
	await shot(page, 'start-screen-1440x900.png');
	await links.click();
	expect(await page.locator('button.example-open').count()).toBeGreaterThan(shown);
	await expect(start.getByRole('button', { name: 'Show fewer' })).toBeVisible();

	// The whole card still fits a small laptop window without scrolling sideways.
	await page.setViewportSize({ width: 1024, height: 700 });
	await start.getByRole('button', { name: 'Show fewer' }).click();
	await shot(page, 'start-screen-1024x700.png');
	const inner = await page.locator('.start-inner').boundingBox();
	expect(inner.x).toBeGreaterThanOrEqual(0);
	expect(inner.x + inner.width).toBeLessThanOrEqual(1024);
});

test('the AI dialog offers questions, not only things to simulate', async ({ page }) => {
	await openApp(page);
	await page.locator('button.primary-card', { hasText: 'Build a session with AI' }).click();
	const chips = page.locator('dialog[open] .suggestions .chip');
	await expect(chips.first()).toBeVisible();
	const texts = await chips.allTextContents();
	expect(texts[0]).toMatch(/^Is there a daily rhythm\?/);
	expect(texts.filter((t) => t.includes('?')).length).toBeGreaterThanOrEqual(2);
	expect(texts.every((t) => /^Simulate/.test(t))).toBe(false);
	// A chip fills the prompt box.
	await chips.first().click();
	await expect(page.locator('dialog[open] textarea')).toHaveValue(texts[0].trim());
	await shot(page.locator('dialog[open]'), 'ai-chips.png');
});

test('a column shows its Label field only when it has a label or the user asks for one', async ({
	page
}) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	await startBlankCanvas(page);
	const csv = ['Time,Control,Treated', '0,1,2', '1,2,3', '2,3,4', '3,4,5'].join('\n');
	await page.getByTestId('palette-trigger').click();
	await page.getByTestId('palette-item-import-file').click();
	await page
		.locator('#fileInput')
		.setInputFiles([{ name: 'groups.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) }]);
	await expect(page.locator('#confirmImport')).toBeVisible({ timeout: 30000 });
	await page.locator('#confirmImport').click();
	await expect(page.locator('dialog[open]')).toHaveCount(0, { timeout: 30000 });

	await page.getByTestId('nav-data-panel').click();
	const panel = page.locator('.display-list').first();
	const add = panel.getByRole('button', { name: 'Add group label' });
	const field = panel.getByTestId('column-group-label');
	const rowCaret = (name) =>
		panel
			.locator('.clps-container')
			.filter({ has: page.getByText(name, { exact: true }) })
			.last()
			.getByRole('button', { name: /preview/i });
	// The file is one row of the list; open it to its columns.
	await page
		.getByRole('row', { name: /groups/ })
		.first()
		.click();
	await expect(panel.getByText('Control')).toBeVisible();
	// The list is just the columns: no empty field, and no button until a row is opened.
	await expect(field).toHaveCount(0);
	await expect(add).toHaveCount(0);
	await shot(panel, 'data-panel-no-labels.png');

	// Open a column's row: its details offer the label. Ask for it: the field opens focused,
	// and what is typed is the column's label.
	await rowCaret('Control').click();
	await expect(add).toHaveCount(1);
	await shot(panel, 'data-panel-row-open.png');
	await add.click();
	await expect(field).toHaveCount(1);
	await expect(field).toBeFocused();
	await page.keyboard.type('control');
	await expect(add).toHaveCount(0);

	// The label is the column's, not the panel's: with the row closed, and after the panel is
	// closed and reopened, a column that has a label shows it; the others show nothing.
	await rowCaret('Control').click();
	await expect(field).toHaveValue('control');
	await page.getByTestId('nav-data-panel').click();
	await page.getByTestId('nav-data-panel').click();
	await expect(field).toHaveCount(1);
	await expect(field).toHaveValue('control');
	await expect(add).toHaveCount(0);
	await shot(panel, 'data-panel-with-label.png');
});
