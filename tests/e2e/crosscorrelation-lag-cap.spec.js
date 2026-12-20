import { test, expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';

// Cross-correlation's automatic lag window is capped (crossCorrelation.js AUTO_MAX_LAG_CAP).
// Uncapped, "auto" was a quarter of the shorter series at any length: two 20,000-row series
// meant 5,000 lags each side and about a minute of frozen page (efficiency review 2.8,
// 2026-12-20). Crossed here as a user meets it: two long columns, a Cross-correlation node
// from the palette with its default settings, both series chosen. The node answers within
// seconds, says the lags were limited and how to look further, and an explicit Max lag past
// the cap is honoured. The notice fits the node at its default width.
//
// Dev-server only (columns are pushed through the dev-only window.__modules):
//   E2E_BASE_URL=http://localhost:5412 pnpm exec playwright test tests/e2e/crosscorrelation-lag-cap.spec.js
// Screenshots go to E2E_SHOTS (default test-results/crosscorrelation-lag-cap).

test.use({ viewport: { width: 1400, height: 1000 } });
test.setTimeout(240_000);

const SHOTS = process.env.E2E_SHOTS || 'test-results/crosscorrelation-lag-cap';
mkdirSync(SHOTS, { recursive: true });

const NOTICE = 'Lags limited to ±500 samples for speed. Set Max lag to look further.';
const N = 20_000;

async function blankCanvas(page) {
	await page.routeWebSocket(/.*/, () => {}); // no live reload mid-test
	await page.goto('/');
	await page.waitForFunction(() => window.__core, null, { timeout: 60_000 });
	await page.locator('button.primary-card', { hasText: 'Start with a blank canvas' }).click();
}

/** Every line of `el`'s text lies inside `box` horizontally, and `el` is not clipped by it. */
async function inside(el, box) {
	const outer = await box.boundingBox();
	return el.evaluate((node, outer) => {
		const range = document.createRange();
		range.selectNodeContents(node);
		const rects = [...range.getClientRects()];
		return (
			rects.length > 0 &&
			rects.every((r) => r.left >= outer.x - 0.5 && r.right <= outer.x + outer.width + 0.5) &&
			node.scrollWidth <= node.clientWidth
		);
	}, outer);
}

/** The node as it is on screen (a clip of the page: the node's own panel scrolls). */
async function shot(page, node, name) {
	const b = await node.boundingBox();
	await page.screenshot({
		path: `${SHOTS}/${name}.png`,
		clip: { x: b.x - 16, y: b.y - 16, width: b.width + 32, height: b.height + 32 }
	});
}

/** Two rhythmic number columns of `n` rows, B a copy of A delayed by 7 samples. */
async function addSeries(page, n) {
	return page.evaluate((n) => {
		const { Column } = window.__modules.Column;
		const { pushObj, core } = window.__modules.core;
		const wave = (i) => 10 + 5 * Math.sin((2 * Math.PI * i) / 96) + ((i * 7919) % 13) / 13;
		return ['A', 'B'].map((name, k) => {
			const c = new Column({ type: 'number', data: -1 });
			c.customName = name;
			core.rawData.set(
				c.id,
				Array.from({ length: n }, (_, i) => wave(i - 7 * k))
			);
			c.data = c.id;
			pushObj(c);
			return c.id;
		});
	}, n);
}

test('default settings on two 20,000-row series: capped, fast, and said so', async ({ page }) => {
	await blankCanvas(page);
	const [a, b] = await addSeries(page, N);

	await page.locator('.np-trigger').click();
	await page.locator('.np-item', { hasText: 'Cross-correlation' }).first().click();
	const node = page.locator('.workflow-node-wrapper[data-node-id^="tableprocess_"]').first();
	await expect(node).toBeVisible();

	const t0 = Date.now();
	await page.evaluate(
		([a, b]) => {
			const tp = window.__core.tableProcesses.at(-1);
			tp.args.xIN = a;
			tp.args.yIN = b;
		},
		[a, b]
	);
	await page.waitForFunction(() => window.__core.tableProcesses.at(-1).args.valid === true, null, {
		timeout: 200_000
	});
	const seconds = (Date.now() - t0) / 1000;
	console.log(`CCF_E2E_SECONDS ${seconds.toFixed(1)}`);
	const lagWindow = () =>
		page.evaluate(() => {
			const tp = window.__core.tableProcesses.at(-1);
			const d = window.__core.data.find((c) => c.id === tp.args.out.lag).getData();
			return { n: d.length, first: d[0], last: d.at(-1), warnings: [...(tp.warnings ?? [])] };
		});
	expect(await lagWindow()).toEqual({ n: 1001, first: -500, last: 500, warnings: [NOTICE] });
	// Uncapped this took 14 s here (5,000 lags each side); capped, under 2 s.
	expect(seconds).toBeLessThan(8);

	// The node says so at the top of its card, in full and inside the card at its default width.
	const notice = node.locator('.tp-warnings li', { hasText: NOTICE });
	await expect(notice).toBeVisible();
	expect(await inside(notice, node)).toBe(true);
	// The delay is still found: B repeats A 7 samples later.
	await expect(node.locator('.hint', { hasText: 'Peak at lag' })).toContainText('Peak at lag 7');
	// The Max lag field says what 0 (auto) means, and fits too.
	const hint = node.locator('.lag-hint');
	await expect(hint).toHaveText(
		'Auto: a quarter of the shorter series, up to 500 samples each side.'
	);
	expect(await inside(hint, node)).toBe(true);
	await shot(page, node, 'capped-node-top');
	// And again under the results, at the foot of the node's panel.
	const warn = node.locator('p.warn', { hasText: NOTICE });
	await warn.scrollIntoViewIfNeeded();
	expect(await inside(warn, node)).toBe(true);
	await shot(page, node, 'capped-node-foot');

	// The override: a typed Max lag past the cap is used as given, and the notice goes.
	const field = node.getByLabel('Max lag (0 = auto)');
	await field.fill('600');
	await field.press('Enter');
	await expect.poll(async () => (await lagWindow()).n, { timeout: 60_000 }).toBe(1201);
	expect(await lagWindow()).toEqual({ n: 1201, first: -600, last: 600, warnings: [] });
	await expect(node.locator('.tp-warnings')).toHaveCount(0);
	await shot(page, node, 'override-node-foot');

	// Back to 0: automatic, capped, and said so.
	await field.fill('0');
	await field.press('Enter');
	await expect.poll(async () => (await lagWindow()).n, { timeout: 60_000 }).toBe(1001);
	await expect(node.locator('.tp-warnings li', { hasText: NOTICE })).toBeVisible();
});
