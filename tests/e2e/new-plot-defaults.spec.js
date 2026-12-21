import { test, expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { startBlankCanvas } from './helpers.js';

// What a NEW plot of a time series looks like before anyone styles it (UX review 2026-12-18,
// U39), walked as the reviewer did: import a temperature logger file (14 days at 10 min,
// 2,016 rows), add a Scatterplot and an Actogram from the palette (each wires itself to the file's one
// time column and one number column).
// The scatterplot draws a line (2,016 radius-4 dots were a blob) and no legend for its one
// series; the actogram titles its axes and numbers its days. The rules are in
// plots/newPlotDefaults.js; a plot in a saved session is never restyled (unit tests).

// SHOTS_DIR=<folder> keeps a picture of each plot (for a review by eye).
const SHOTS = process.env.SHOTS_DIR;
async function shot(locator, name) {
	if (!SHOTS) return;
	mkdirSync(SHOTS, { recursive: true });
	await locator.screenshot({ path: join(SHOTS, name) });
}

function loggerCsv(days, perHour) {
	const out = ['DateTime,Temperature'];
	const t0 = Date.UTC(2026, 2, 1);
	const stepMin = 60 / perHour;
	for (let i = 0; i < days * 24 * perHour; i++) {
		const t = new Date(t0 + i * stepMin * 60000).toISOString().replace('T', ' ').slice(0, 19);
		const h = (i * stepMin) / 60;
		const temp = 18 + 5 * Math.cos((2 * Math.PI * (h - 15)) / 24) + ((i * 7) % 11) / 10;
		out.push(`${t},${temp.toFixed(2)}`);
	}
	return { name: 'logger.csv', mimeType: 'text/csv', buffer: Buffer.from(out.join('\n')) };
}

const node = (page, id) => page.locator(`.workflow-node-wrapper[data-node-id="${id}"]`);

async function importFile(page, file) {
	await page.getByTestId('palette-trigger').click();
	await page.getByTestId('palette-item-import-file').click();
	await page.locator('#fileInput').setInputFiles([file]);
	await expect(page.locator('#confirmImport')).toBeVisible({ timeout: 30000 });
	await page.locator('#confirmImport').click();
	await expect(page.locator('dialog[open]')).toHaveCount(0, { timeout: 30000 });
	await page.waitForTimeout(500);
	return page
		.locator('.workflow-node-wrapper[data-node-id^="group"]')
		.first()
		.getAttribute('data-node-id');
}

async function addNode(page, query) {
	const before = await page
		.locator('.workflow-node-wrapper')
		.evaluateAll((els) => els.map((e) => e.dataset.nodeId));
	await page.getByTestId('palette-trigger').click();
	await page.getByLabel('Search nodes').fill(query);
	await page.locator('.np-item', { hasText: query }).first().click();
	await expect(page.locator('.workflow-node-wrapper')).toHaveCount(before.length + 1);
	await page.waitForTimeout(500);
	const after = await page
		.locator('.workflow-node-wrapper')
		.evaluateAll((els) => els.map((e) => e.dataset.nodeId));
	return after.find((id) => !before.includes(id));
}

/**
 * What the plot inside a node draws: series lines (Line.svelte: an unfilled path in a clipped
 * group), point marks (Points.svelte: filled paths with no stroke, one per colour), a legend.
 */
function drawn(plotNode) {
	return plotNode.evaluate((el) => ({
		lines: el.querySelectorAll('svg g[clip-path] > path[fill="none"][stroke-width]').length,
		points: [...el.querySelectorAll('svg path[stroke="none"]')].filter(
			(p) => (p.getAttribute('d') ?? '').length > 0
		).length,
		legend: el.querySelectorAll('svg .plot-legend').length
	}));
}

test.beforeEach(async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 900 });
});

test('a new scatterplot of a long time series draws a line and no legend', async ({ page }) => {
	await startBlankCanvas(page);
	await importFile(page, loggerCsv(14, 6));
	const plotId = await addNode(page, 'Scatterplot');
	const plot = node(page, plotId);
	await expect(plot.locator('svg').first()).toBeVisible();
	await expect.poll(async () => (await drawn(plot)).lines).toBeGreaterThan(0);
	const seen = await drawn(plot);
	expect(seen.points).toBe(0);
	expect(seen.legend).toBe(0);
	await shot(plot, 'new-timeseries-scatter-node.png');

	await page.getByTestId('nav-workspace-view').click();
	await page.waitForTimeout(800);
	await shot(page.locator('.canvas-viewport'), 'new-timeseries-scatter-workspace.png');
});

test('a new scatterplot of a short time series keeps its points', async ({ page }) => {
	await startBlankCanvas(page);
	// 4 days hourly: 96 points, under the 200 the rule starts at.
	await importFile(page, loggerCsv(4, 1));
	const plotId = await addNode(page, 'Scatterplot');
	const plot = node(page, plotId);
	await expect.poll(async () => (await drawn(plot)).points).toBeGreaterThan(0);
	const seen = await drawn(plot);
	expect(seen.lines).toBe(0);
	expect(seen.legend).toBe(0);
});

test('a new actogram titles its axes and numbers its days', async ({ page }) => {
	await startBlankCanvas(page);
	await importFile(page, loggerCsv(14, 6));
	const plotId = await addNode(page, 'Actogram');
	const plot = node(page, plotId);
	await expect(plot.locator('svg text', { hasText: 'Hour of day' })).toBeVisible();
	await expect(plot.locator('svg text.row-axis-title')).toHaveText('Day');
	// Day numbers 1 to 14 beside the rows.
	const labels = await plot.locator('svg text').allTextContents();
	for (const d of ['1', '7', '14']) expect(labels).toContain(d);
	await shot(plot, 'new-actogram-node.png');
	await page.getByTestId('nav-workspace-view').click();
	await page.waitForTimeout(800);
	await shot(page.locator('.canvas-viewport'), 'new-actogram-workspace.png');
});
