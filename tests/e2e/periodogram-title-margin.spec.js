import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';

// A spectrum that arrives after the first draw sets the margins too (MiMB 362 Ch 2, Fig. 5).
//
// The plots measured their margins once, when they mounted, and again only while their control
// panel was open. A Periodogram computes its spectrum afterwards (a debounce, then a worker), so
// the y ticks grew from "1.0" to "2,000" after the measurement and pushed the "Normalised power"
// title out of the figure: in the workspace, and in every headless render. The shipped
// periodogram example is loaded with a long, clean record (2880 five-minute samples, power about
// 1,400), and the plot is NOT selected, so only the plot itself can re-measure.
//
// Runs against a dev server (E2E_BASE_URL): it reads state through `window.__core`.

test.use({ viewport: { width: 1400, height: 900 } });

const DEMO = 'demo-periodogram-rhythm.json';
const URL = '/sessions/e2e/periodogram-wide-ticks.json';

function longRecord() {
	const json = JSON.parse(readFileSync(path.join('static/sessions/demos', DEMO), 'utf8'));
	const plot = json.plots.find((p) => p.type === 'periodogram');
	const [xId, yId] = [plot.plot.data[0].x.refId, plot.plot.data[0].y.refId];
	const n = 2880;
	const t = Array.from({ length: n }, (_, i) => i / 12);
	let seed = 7;
	const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
	json.rawData[xId] = t;
	json.rawData[yId] = t.map(
		(x) => 10 * (1 + Math.cos((2 * Math.PI * x) / 24.75)) + 0.3 * (rnd() - 0.5)
	);
	// Keep only the periodogram (the demo's other nodes read the same columns).
	json.plots = [plot];
	return JSON.stringify(json);
}

test('the y title stays inside the figure when the spectrum brings wide ticks', async ({
	page
}) => {
	await page.routeWebSocket(/.*/, () => {});
	await page.route(`**${URL}`, (route) =>
		route.fulfill({ contentType: 'application/json', body: longRecord() })
	);
	await page.goto(`/?loadFromURL=${encodeURIComponent(URL)}`);
	await page.waitForFunction(
		() => window.__core?.plots?.length && !window.__appState.loadingState.isLoading,
		null,
		{ timeout: 60_000 }
	);
	await page.getByTestId('nav-workspace-view').click();
	const id = await page.evaluate(() => window.__core.plots[0].id);
	const svg = page.locator(`svg[id="plot${id}"]`);
	await expect(svg).toBeVisible();
	// The spectrum is in, with four-character ticks.
	await page.waitForFunction(
		() => {
			const d = window.__core.plots[0].plot.data[0];
			return !d.calculating && d.periodData?.x?.length > 0;
		},
		null,
		{ timeout: 60_000 }
	);
	await expect(svg.locator('.axis-left .tick text', { hasText: /\d,\d{3}/ }).first()).toBeVisible();
	// Let the re-measure land (autoPadWhenDrawn: a few ticks).
	await page.waitForTimeout(800);
	const box = await svg.boundingBox();
	const title = await svg.locator('.axis-left .axis-label').first().boundingBox();
	expect(title).not.toBeNull();
	expect(title.x).toBeGreaterThanOrEqual(box.x - 0.5);
	const ticks = await svg
		.locator('.axis-left .tick text')
		.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().left));
	// The title sits left of the tick labels, not on top of them.
	expect(title.x + title.width).toBeLessThanOrEqual(Math.min(...ticks) + 0.5);
});
