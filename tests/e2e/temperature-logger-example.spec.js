import { test, expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { openApp } from './helpers.js';

// The newcomer's example (UX review 2026-12-18, U41): "Temperature logger: is there a daily
// cycle?". It is the first card of its column, it opens with its record in ONE data group
// (E5: example data is grouped, not loose columns), its plot of the record draws a line with
// no legend (U39), and the table gives the right answer: a 24 h period, a small p-value, a
// swing of a few degrees, a mid-afternoon peak.

const SHOTS = process.env.SHOTS_DIR;
const NAME = 'Temperature logger: is there a daily cycle?';

/** The one value of the column called `name`, read from the running session. */
const valueOf = (page, name) =>
	page.evaluate((n) => {
		const col = window.__core.data.find((c) => (c.customName ?? c.name) === n);
		return col ? col.getData()[0] : undefined;
	}, name);

test('the temperature-logger example opens grouped, plots a line, and answers its question', async ({
	page
}) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	await openApp(page);
	await page.locator('button.example-open').first().waitFor();
	// First in "Rhythm and circadian": the card a newcomer meets first.
	const firstCard = page.locator('.example-column').first().locator('button.example-open').first();
	await expect(firstCard).toContainText(NAME);
	await firstCard.click();
	await expect(page.locator('.workflow-node-wrapper').first()).toBeVisible({ timeout: 60_000 });
	await expect(page.locator('[data-load-phase]')).toHaveCount(0, { timeout: 60_000 });

	// One data group holding the record's two columns, and no loose column nodes.
	const group = page.locator('.workflow-node-wrapper[data-node-id^="group_"]');
	await expect(group).toHaveCount(1);
	await expect(group).toContainText('time');
	await expect(group).toContainText('temperature (°C)');
	await expect(page.locator('.workflow-node-wrapper[data-node-id^="data_"]')).toHaveCount(0);
	// It is in view when the session opens (the data source is where a reader starts).
	const box = await group.boundingBox();
	const canvas = await page.locator('.canvas-inner').locator('xpath=..').boundingBox();
	expect(box.x).toBeGreaterThanOrEqual(canvas.x);
	expect(box.y).toBeGreaterThanOrEqual(canvas.y);
	expect(box.x + box.width).toBeLessThanOrEqual(canvas.x + canvas.width);
	expect(box.y + box.height).toBeLessThanOrEqual(canvas.y + canvas.height);

	// The answer, as the app computes it after the load.
	await expect.poll(() => valueOf(page, 'Peak period (h)'), { timeout: 30_000 }).toBeCloseTo(24, 1);
	expect(await valueOf(page, 'p-value (24 h cycle)')).toBeLessThan(0.001);
	const amplitude = await valueOf(page, 'Amplitude (°C)');
	expect(amplitude).toBeGreaterThan(3);
	expect(amplitude).toBeLessThan(4);
	const peak = await valueOf(page, 'Peak time (hour of day)');
	expect(peak).toBeGreaterThan(15);
	expect(peak).toBeLessThan(16);
	// And in words, on the node that finds the period.
	await expect(page.locator('.workflow-node-wrapper', { hasText: 'which period?' })).toContainText(
		/Clear daily rhythm/
	);

	// The record's plot: a line, no point marks, no legend (one series).
	const plot = page.locator('.workflow-node-wrapper', { hasText: 'Temperature as logged' });
	const seen = await plot.evaluate((el) => ({
		lines: el.querySelectorAll('svg g[clip-path] > path[fill="none"][stroke-width]').length,
		points: [...el.querySelectorAll('svg path[stroke="none"]')].filter(
			(p) => (p.getAttribute('d') ?? '').length > 200
		).length,
		legend: el.querySelectorAll('svg .plot-legend').length
	}));
	expect(seen.lines).toBeGreaterThan(0);
	expect(seen.points).toBe(0);
	expect(seen.legend).toBe(0);

	if (SHOTS) {
		mkdirSync(SHOTS, { recursive: true });
		await page.screenshot({ path: join(SHOTS, 'temperature-logger-canvas-1440x900.png') });
	}
});
