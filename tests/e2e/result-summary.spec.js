import { test, expect } from '@playwright/test';
import { startBlankCanvas } from './helpers.js';

// U35 (UX review 2026-12-18, design improvement 2): a rhythm node says its result in one plain
// sentence, keeps its metric rows under a "Details" disclosure that remembers being opened,
// and explains its words (mesor, acrophase, p-value, ...) in glossary popovers that work by
// hover AND keyboard. Walked as a newcomer: import a temperature logger file through the
// Import dialog, add the analysis from the palette, wire it by dragging.
//
// Runs against a dev server (E2E_BASE_URL): it reads the dev-only `window.__core`.

/** 14 days of 10-min temperature, day-first dates, a 24 h rhythm peaking at 15:00 (18 ± 5 °C). */
function temperatureCsv() {
	const out = ['Date time,Temperature (°C)'];
	const pad = (n) => String(n).padStart(2, '0');
	const t0 = Date.UTC(2026, 2, 1);
	for (let i = 0; i < 14 * 144; i++) {
		const d = new Date(t0 + i * 10 * 60000);
		const stamp = `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
		const h = d.getUTCHours() + d.getUTCMinutes() / 60;
		// Small, zero-mean, deterministic wobble so the fit has residuals.
		const wobble = (((i * 7) % 5) - 2) / 10;
		out.push(`${stamp},${(18 + 5 * Math.cos((2 * Math.PI * (h - 15)) / 24) + wobble).toFixed(2)}`);
	}
	return Buffer.from(out.join('\n'));
}
const FILE = { name: 'hive_temperature.csv', mimeType: 'text/csv', buffer: temperatureCsv() };

const node = (page, id) => page.locator(`.workflow-node-wrapper[data-node-id="${id}"]`);
const port = (page, id, dir, name) =>
	page.locator(`.port-dot[data-node-id="${id}"][data-port-dir="${dir}"][data-port-name="${name}"]`);

async function importFile(page) {
	await page.getByTestId('palette-trigger').click();
	await page.getByTestId('palette-item-import-file').click();
	await page.locator('#fileInput').setInputFiles([FILE]);
	await expect(page.locator('#confirmImport')).toBeVisible({ timeout: 30000 });
	await page.locator('#confirmImport').click();
	await expect(page.locator('dialog[open]')).toHaveCount(0, { timeout: 30000 });
	await page.waitForTimeout(500);
}

async function addNode(page, query, tileText = query) {
	const ids = () =>
		page.locator('.workflow-node-wrapper').evaluateAll((els) => els.map((e) => e.dataset.nodeId));
	const before = await ids();
	await page.getByTestId('palette-trigger').click();
	await page.getByLabel('Search nodes').fill(query);
	await page.locator('.np-item', { hasText: tileText }).first().click();
	await expect(page.locator('.workflow-node-wrapper')).toHaveCount(before.length + 1);
	await page.waitForTimeout(500);
	return (await ids()).find((id) => !before.includes(id));
}

async function dragWire(page, from, to) {
	const a = await from.boundingBox();
	const b = await to.boundingBox();
	await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
	await page.mouse.down();
	for (let k = 1; k <= 12; k++) {
		await page.mouse.move(
			a.x + a.width / 2 + ((b.x - a.x) * k) / 12,
			a.y + a.height / 2 + ((b.y - a.y) * k) / 12
		);
	}
	await page.mouse.up();
	await page.waitForTimeout(400);
}

/** Wire the data node's time and temperature columns into analysis `tp`, unless already wired. */
async function wire(page, tp) {
	const dataId = await page
		.locator('.workflow-node-wrapper[data-node-id^="group"]')
		.first()
		.getAttribute('data-node-id');
	const [time, temp] = await page
		.locator(`.port-dot[data-node-id="${dataId}"][data-port-dir="out"]`)
		.evaluateAll((els) => els.map((e) => e.dataset.portName));
	const args = () =>
		page.evaluate(
			(id) => window.__core.tableProcesses.find((t) => `tableprocess_${t.id}` === id)?.args,
			tp
		);
	if (!((await args()).xIN >= 0))
		await dragWire(page, port(page, dataId, 'out', time), port(page, tp, 'in', 'xIN'));
	if (!((await args()).yIN ?? []).length)
		await dragWire(page, port(page, dataId, 'out', temp), port(page, tp, 'in', 'yIN'));
}

test.use({ viewport: { width: 1440, height: 900 } });

test('Cosinor: the result in one sentence, Details closed until opened, then remembered', async ({
	page
}) => {
	await startBlankCanvas(page);
	await importFile(page);
	const tp = await addNode(page, 'Cosinor');
	await wire(page, tp);
	const card = node(page, tp);
	const summary = card.getByTestId('result-summary');
	await expect(summary).toHaveText(
		'Clear daily rhythm: period 24.0 h, peak about 15:00, average 18.0 °C, swing ±5.0 °C; very unlikely without a real rhythm (p < 0.001).',
		{ timeout: 30000 }
	);
	// No raw phase in radians, and no second acrophase, on the novice view.
	await expect(card.locator('.tp-card')).not.toContainText('Phase φ');
	// The settings below the card keep the model's φ behind a closed "Equation phase".
	const eq = card.locator('details.more-detail').first();
	await expect(eq).toHaveText(/Equation phase/);
	expect(await eq.evaluate((el) => el.open)).toBe(false);

	// Details: closed by default, rows hidden; opening shows them and is remembered per node.
	const details = card.locator('button.metrics-header');
	await expect(details).toHaveText(/Details \(\d+\)/);
	await expect(details).toHaveAttribute('aria-expanded', 'false');
	await expect(card.locator('.metric-row')).toHaveCount(0);
	await details.click();
	await expect(details).toHaveAttribute('aria-expanded', 'true');
	await expect(card.locator('.metric-row').first()).toBeVisible();
	expect(await page.evaluate((id) => window.__appState.nodeDetailsOpen[id], tp)).toBe(true);
	// One acrophase, as a clock reading; the decimal hours on hover.
	const acro = card.locator('.metric-row', { hasText: 'Acrophase (clock time, h)' }).first();
	await expect(acro.locator('.metric-value')).toHaveText(/^\s*\d\d:\d\d\s*$/);
	await expect(acro.locator('.metric-value')).toHaveAttribute(
		'title',
		/^\d\d:\d\d \(\d+\.\d\d h\)$/
	);
	// The phase angle (a difference, not a clock time) stays a plain number, under Details.
	await expect(
		card.locator('.metric-row', { hasText: 'Phase angle (h)' }).locator('.metric-value')
	).not.toHaveText(/\d\d:\d\d/);

	await details.click();
	await expect(card.locator('.metric-row')).toHaveCount(0);

	// The control panel shows the same sentence above the settings.
	await card.locator('.tp-title').click();
	const openBtn = page.locator('button[aria-label="Open control panel"]');
	if (await openBtn.isVisible()) await openBtn.click();
	await expect(
		page.locator('.control-display').getByTestId('result-summary').first()
	).toContainText('Clear daily rhythm: period 24.0 h');
});

test('glossary popovers open on hover and on keyboard focus, and Escape closes them', async ({
	page
}) => {
	await startBlankCanvas(page);
	await importFile(page);
	const tp = await addNode(page, 'Cosinor');
	await wire(page, tp);
	const card = node(page, tp);
	const summary = card.getByTestId('result-summary');
	await expect(summary).toContainText('Clear daily rhythm', { timeout: 30000 });

	// Hover: the real pointer over "average" shows the MESOR definition.
	const average = summary.getByRole('button', { name: 'average' });
	await average.hover();
	const tip = page.getByRole('tooltip');
	await expect(tip).toBeVisible();
	await expect(tip).toContainText('MESOR');
	await expect(tip).toContainText('average level of the fitted rhythm');
	await page.mouse.move(5, 895);
	await expect(tip).toHaveCount(0);

	// Not while a wire is being dragged across it: the popover would cover the drop target.
	const dataId = await page
		.locator('.workflow-node-wrapper[data-node-id^="group"]')
		.first()
		.getAttribute('data-node-id');
	const from = await page
		.locator(`.port-dot[data-node-id="${dataId}"][data-port-dir="out"]`)
		.first()
		.boundingBox();
	const over = await average.boundingBox();
	await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
	await page.mouse.down();
	for (let k = 1; k <= 10; k++)
		await page.mouse.move(
			from.x + ((over.x + over.width / 2 - from.x) * k) / 10,
			from.y + ((over.y + over.height / 2 - from.y) * k) / 10
		);
	await page.waitForTimeout(300);
	await expect(tip).toHaveCount(0);
	await page.mouse.move(5, 895);
	await page.mouse.up();
	await page.keyboard.press('Escape');

	// Keyboard: Tab onto "p" opens its definition; the definition is the button's description.
	const p = summary.getByRole('button', { name: 'p', exact: true });
	await average.focus();
	await page.keyboard.press('Escape');
	await expect(tip).toHaveCount(0);
	// Tab moves along the sentence's terms: period, peak, average, swing, p (focus-visible, as
	// a keyboard user gets it). Where the handbook ships (vite.config.js reads whether
	// static/handbook.html is there when the server starts), each definition ends with a link
	// to it, and Tab from an open term goes through that link before the next term.
	const swing = summary.getByRole('button', { name: 'swing', exact: true });
	await page.keyboard.press('Tab');
	await expect(swing).toBeFocused();
	await expect(tip).toBeVisible();
	const handbookLink = tip.getByRole('link');
	if ((await handbookLink.count()) > 0) {
		await page.keyboard.press('Tab');
		await expect(handbookLink).toBeFocused();
	}
	await page.keyboard.press('Tab');
	await expect(p).toBeFocused();
	await expect(tip).toBeVisible();
	await expect(tip).toContainText('p-value');
	await expect(p).toHaveAttribute('aria-expanded', 'true');
	const describedBy = await p.getAttribute('aria-describedby');
	await expect(page.locator(`[id="${describedBy}"]`)).toHaveText(/no real effect/);
	await page.keyboard.press('Escape');
	await expect(tip).toHaveCount(0);
	await expect(p).toBeFocused();

	// The metric rows' "?" buttons: keyboard focus shows the definition too.
	await card.locator('button.metrics-header').click();
	const q = card.getByRole('button', { name: 'What is MESOR?' });
	await q.focus();
	await expect(tip).toBeVisible();
	await expect(tip).toContainText('rhythm-adjusted mean');
	await page.keyboard.press('Escape');
	await expect(tip).toHaveCount(0);

	// The popover sits on <body>: at a small canvas zoom it keeps its own, readable size.
	await page.mouse.move(5, 895);
	for (let i = 0; i < 4; i++) await page.getByRole('button', { name: 'Zoom out' }).click();
	await page.waitForTimeout(400);
	expect(await page.evaluate(() => window.__appState.workflowViewport.z)).toBeLessThan(0.8);
	await average.hover();
	await expect(tip).toBeVisible();
	expect(await tip.evaluate((el) => getComputedStyle(el).fontSize)).toBe('12px');
	const box = await tip.boundingBox();
	expect(box.width).toBeGreaterThan(150);
});

test('Rhythmicity Analysis: a sentence on the card, words not keys in the panel', async ({
	page
}) => {
	await startBlankCanvas(page);
	await importFile(page);
	const tp = await addNode(page, 'Rhythmicity', 'Rhythmicity Analysis');
	await wire(page, tp);
	const card = node(page, tp);
	await expect(card.getByTestId('result-summary')).toHaveText(
		'Clear daily rhythm: strongest period 24.0 h; very unlikely without a real rhythm (p < 0.001).',
		{ timeout: 30000 }
	);
	await card.locator('.tp-title').click();
	const openBtn = page.locator('button[aria-label="Open control panel"]');
	if (await openBtn.isVisible()) await openBtn.click();
	const panel = page.locator('.control-display');
	await expect(panel).toContainText(/Peak period \(h\): 24/);
	await expect(panel).toContainText(/Peak p \(family-wise\): < 1e-300/);
	await expect(panel).not.toContainText('peak_period');
	await expect(panel).not.toContainText('peak_pvalue');
});
