import { test, expect } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openApp, startBlankCanvas } from './helpers.js';

// A session opens READABLE (UX review 2026-12-18, U38). The fit on load used to go down to
// 35%, so most workflow examples opened with node text of 4 px. Now a session that does not fit
// at a readable zoom (canvasPlacement.js OPEN_MIN_ZOOM) opens on its start, the data source in
// view, and the rest is a pan away; "Fit all" in the canvas controls shows the whole of it. A
// session saved with its own view still reopens exactly there. That nothing moves after the
// session is first seen is load-no-jump.spec.js, which opens the same examples.

const DEMOS = join(process.cwd(), 'static/sessions/demos');
const OPEN_MIN_ZOOM = 0.8;

/** The canvas view as `{ x, y, z }`, read from the transform the user sees. */
async function view(page) {
	const t = await page.locator('.canvas-inner').evaluate((el) => el.style.transform);
	const m = /translate\((-?[\d.]+)px, (-?[\d.]+)px\) scale\(([\d.]+)\)/.exec(t);
	if (m) return { x: +m[1], y: +m[2], z: +m[3] };
	const z = /scale\(([\d.]+)\)/.exec(t);
	return { x: 0, y: 0, z: z ? +z[1] : 1 };
}

/** Every drawn node's box on screen, by node id. */
function nodeBoxes(page) {
	return page.locator('.workflow-node-wrapper[data-node-id]').evaluateAll((els) =>
		Object.fromEntries(
			els.map((el) => {
				const r = el.getBoundingClientRect();
				return [el.dataset.nodeId, { x: r.x, y: r.y, right: r.right, bottom: r.bottom }];
			})
		)
	);
}

async function openExample(page, name) {
	await openApp(page);
	await page.locator('button.example-open').first().waitFor();
	const row = page.locator('button.example-open', { hasText: name }).first();
	if ((await row.count()) === 0) await page.locator('button.browse-link').first().click();
	await row.scrollIntoViewIfNeeded();
	await row.click();
	await expect(page.locator('.workflow-node-wrapper').first()).toBeVisible({ timeout: 60_000 });
	await expect(page.locator('[data-load-phase]')).toHaveCount(0, { timeout: 60_000 });
}

async function loadFile(page, file) {
	await page.getByTestId('nav-load-session').click();
	const input = page.locator('input[type=file][accept*=json]').first();
	await input.waitFor({ state: 'attached' });
	await input.setInputFiles(file);
	await expect(page.locator('.workflow-node-wrapper').first()).toBeVisible({ timeout: 60_000 });
	await expect(page.locator('[data-load-phase]')).toHaveCount(0, { timeout: 60_000 });
}

const inside = (b, c, slack = 1) =>
	b.x >= c.x - slack &&
	b.y >= c.y - slack &&
	b.right <= c.x + c.width + slack &&
	b.bottom <= c.y + c.height + slack;

const EXAMPLES = ['Free-running period', 'Non-wear in actigraphy', 'Anscombe'];
const WINDOWS = [
	{ width: 1440, height: 900 },
	{ width: 1024, height: 700 }
];

for (const size of WINDOWS) {
	for (const name of EXAMPLES) {
		test(`an example opens readable, on its start: ${name} at ${size.width} x ${size.height}`, async ({
			page
		}) => {
			await page.setViewportSize(size);
			await openExample(page, name);
			const opened = await view(page);
			expect(opened.z).toBeGreaterThanOrEqual(OPEN_MIN_ZOOM);
			expect(opened.z).toBeLessThanOrEqual(1);

			// The data source (the first node that holds data: a group, or a node that makes
			// data) is whole in the canvas, and nothing is off the top or the left.
			const canvas = await page.locator('.canvas-viewport').boundingBox();
			const boxes = await nodeBoxes(page);
			const sources = Object.entries(boxes).filter(([id]) => !/^(note|plot)_/.test(id));
			sources.sort(([, a], [, b]) => a.y - b.y || a.x - b.x);
			expect(sources.length).toBeGreaterThan(0);
			const [sourceId, source] = sources[0];
			expect(source.x, `${sourceId} left`).toBeGreaterThanOrEqual(canvas.x - 1);
			expect(source.y, `${sourceId} top`).toBeGreaterThanOrEqual(canvas.y - 1);
			expect(source.y, `${sourceId} starts in view`).toBeLessThan(canvas.y + canvas.height / 2);
			expect(source.right, `${sourceId} right`).toBeLessThanOrEqual(canvas.x + canvas.width + 1);
			for (const [id, b] of Object.entries(boxes)) {
				expect(b.x, `${id} left`).toBeGreaterThanOrEqual(canvas.x - 1);
				expect(b.y, `${id} top`).toBeGreaterThanOrEqual(canvas.y - 1);
			}
			// Node text is drawn at a readable size: a node's title (11 px or more) at no less
			// than 8.8 px on screen.
			const px = await page
				.locator('.workflow-node-wrapper')
				.locator('.node-header, .tp-header, .group-header')
				.first()
				.evaluate((el) => parseFloat(getComputedStyle(el).fontSize) || 0);
			expect(px * opened.z).toBeGreaterThanOrEqual(8.8);

			// And it stays there.
			await page.waitForTimeout(1200);
			expect(await view(page)).toEqual(opened);
		});
	}
}

test('Fit all shows the whole session, by mouse and by keyboard', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	await openExample(page, 'Free-running period');
	const opened = await view(page);
	const canvas = await page.locator('.canvas-viewport').boundingBox();
	const allInside = async () =>
		Object.values(await nodeBoxes(page)).every((b) => inside(b, canvas));
	// Opened on its start: the last plot is below the fold.
	expect(await allInside()).toBe(false);

	const fitAll = page.getByRole('button', { name: 'Fit all', exact: true });
	await expect(fitAll).toBeVisible();
	// A tooltip that says what it does.
	await fitAll.hover();
	await expect(page.getByText('Fit all: show the whole session')).toBeVisible();
	await fitAll.click();
	await expect.poll(allInside).toBe(true);
	const fitted = await view(page);
	expect(fitted.z).toBeLessThan(opened.z);

	// Zoom back in, then the same by keyboard: focus the button, press Enter.
	const zoomIn = page.getByRole('button', { name: 'Zoom in' });
	for (let i = 0; i < 6; i++) await zoomIn.click();
	expect(await allInside()).toBe(false);
	await fitAll.focus();
	await expect(fitAll).toBeFocused();
	await page.keyboard.press('Enter');
	await expect.poll(allInside).toBe(true);
	expect(await view(page)).toEqual(fitted);
	// Space works as well.
	for (let i = 0; i < 6; i++) await zoomIn.click();
	await fitAll.focus();
	await page.keyboard.press('Space');
	await expect.poll(allInside).toBe(true);
});

test('a session saved zoomed out reopens at its own view, below the opening floor', async ({
	page
}, testInfo) => {
	const session = JSON.parse(readFileSync(join(DEMOS, 'demo-workflow-free-running.json'), 'utf8'));
	const saved = { x: 37, y: -12, z: 0.5 };
	session.appState = { ...session.appState, workflowViewport: saved };
	const file = testInfo.outputPath('saved-view.json');
	writeFileSync(file, JSON.stringify(session));

	await page.setViewportSize({ width: 1440, height: 900 });
	await startBlankCanvas(page);
	await loadFile(page, file);
	expect(await view(page)).toEqual(saved);
	await page.waitForTimeout(1200);
	expect(await view(page)).toEqual(saved);
});
