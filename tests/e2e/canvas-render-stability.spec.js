import { test, expect } from '@playwright/test';
import { loadSampleData } from './helpers.js';

// Efficiency review 2026-12-20, findings 1 and 3, in the running app (the unit guards are
// WorkflowEdges.svelte.test.js and embeddedPlotStableBox.svelte.test.js). Needs the dev
// hooks (window.__core), so it runs against a dev server (E2E_BASE_URL).

test.use({ viewport: { width: 1500, height: 1000 } });

/** Count the travelling dots as they come and go, from before the app starts. */
async function watchDots(page) {
	await page.addInitScript(() => {
		window.__dots = { most: 0 };
		const count = () => {
			const n = document.querySelectorAll('.edge-flow-dot').length;
			window.__dots.most = Math.max(window.__dots.most, n);
		};
		const start = () =>
			new MutationObserver(count).observe(document.documentElement, {
				subtree: true,
				childList: true
			});
		if (document.documentElement) start();
		else document.addEventListener('DOMContentLoaded', start);
	});
}

test('the wire dots play once and leave nothing animating behind', async ({ page }) => {
	await watchDots(page);
	await loadSampleData(page);
	const wires = page.locator('.canvas-edges .edge-line:not(.reference)');
	await expect(wires.first()).toBeAttached();

	// Every dot has gone within the capped stagger (2 s) plus one run (1.5 s), and with the
	// dots gone no animation is left running on the wires.
	await expect(page.locator('.edge-flow-dot')).toHaveCount(0, { timeout: 8000 });
	expect(await page.evaluate(() => window.__dots.most)).toBeGreaterThan(0);
	const running = await page.evaluate(
		() =>
			document
				.getAnimations()
				.filter((a) => a.effect?.target?.closest?.('.canvas-edges') && a.playState === 'running')
				.length
	);
	expect(running).toBe(0);
	// The wires are still there.
	expect(await wires.count()).toBeGreaterThan(0);
});

test('a plot keeps its box through an unrelated edit, follows a resize, and gives the box back to the workspace', async ({
	page
}) => {
	await loadSampleData(page);
	const boxes = () =>
		page.evaluate(() =>
			window.__core.plots.map((p) => p.plot.renderBox && { ...p.plot.renderBox })
		);
	await expect.poll(async () => (await boxes()).every(Boolean)).toBe(true);

	// Remember each plot's box OBJECT and watch its drawing (once the sample's analyses
	// have finished filling the plots in), then edit the graph somewhere else: a new plot
	// node, which rebuilds the canvas's node list.
	await page.evaluate(() => {
		window.__redrawn = new Set();
		window.__lastDraw = performance.now();
		for (const el of document.querySelectorAll('.workflow-node-wrapper[data-node-id^=plot_]')) {
			const id = el.getAttribute('data-node-id');
			const panel = el.querySelector('.plot-preview-inner');
			if (!panel) continue;
			new MutationObserver(() => {
				window.__redrawn.add(id);
				window.__lastDraw = performance.now();
			}).observe(panel, {
				subtree: true,
				childList: true,
				attributes: true,
				characterData: true
			});
		}
	});
	await page.waitForFunction(() => performance.now() - window.__lastDraw > 1500, null, {
		timeout: 30_000
	});
	await page.evaluate(() => {
		window.__kept = window.__core.plots.map((p) => p.plot.renderBox);
		window.__redrawn.clear();
	});
	// (Read now: the sample session adds its plots one at a time.)
	const before = await boxes();
	expect(before.length).toBeGreaterThan(0);
	expect(before.every(Boolean)).toBe(true);
	const spawned = page
		.locator('.workflow-node')
		.filter({ has: page.locator('.node-label', { hasText: /^Scatterplot$/ }) });
	await page.locator('.np-trigger').click();
	await page.locator('.np-item', { hasText: 'Scatterplot' }).first().click();
	await expect(spawned).toHaveCount(1, { timeout: 5000 });
	await page.waitForTimeout(500);

	const after = await page.evaluate(() => ({
		same: window.__kept.map((box, i) => window.__core.plots[i].plot.renderBox === box),
		redrawn: [...window.__redrawn]
	}));
	expect(after.same, 'each plot still holds the box object it had').toEqual(before.map(() => true));
	expect(after.redrawn, 'plots redrawn by an edit that none of them depends on').toEqual([]);

	// A real resize of the first plot's node still reaches the plot.
	const first = page.locator('.workflow-node-wrapper[data-node-id^=plot_]').first();
	const handle = first.locator('.plot-resize-handle');
	await first.locator('.plot-preview-panel').hover();
	const h = await handle.boundingBox();
	await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
	await page.mouse.down();
	await page.mouse.move(h.x + h.width / 2 + 90, h.y + h.height / 2 + 60, { steps: 6 });
	await page.mouse.up();
	const firstId = await first.getAttribute('data-node-id');
	const boxOfFirst = () =>
		page.evaluate((id) => {
			const p = window.__core.plots.find((q) => `plot_${q.id}` === id);
			return p.plot.renderBox && { ...p.plot.renderBox };
		}, firstId);
	const firstIndex = await page.evaluate(
		(id) => window.__core.plots.findIndex((q) => `plot_${q.id}` === id),
		firstId
	);
	await expect.poll(async () => (await boxOfFirst())?.w).toBeGreaterThan(before[firstIndex].w + 20);
	const resized = await boxOfFirst();
	// The drawing fills the new box.
	const drawn = await first.locator('.plot-preview-inner').boundingBox();
	const panel = await first.locator('.plot-preview-panel').boundingBox();
	expect(Math.abs(drawn.width - (panel.width * resized.w) / (resized.w + 3))).toBeLessThan(1.5);

	// The workspace view draws each plot at its own size: the canvas has handed the box back.
	await page.getByTestId('nav-workspace-view').click();
	await expect.poll(async () => (await boxes()).every((b) => b === null)).toBe(true);

	// And back on the canvas the node has the size it was resized to.
	await page.getByTestId('nav-workflow-view').click();
	await expect.poll(boxOfFirst).toEqual(resized);
});
