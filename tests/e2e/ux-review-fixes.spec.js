import { test, expect } from '@playwright/test';
import { startBlankCanvas } from './helpers.js';

// The fixes from the non-technical UX review (vault note 2026-12-18-ux-review-non-technical),
// walked as a newcomer with a temperature logger file: import it, add nodes from the palette,
// wire them by dragging, and use what each fix changed. Unit tests pin the logic; this pins
// that a real user, in a real browser, gets it.

/** 4 days of 30-min "logger" temperature with a 24 h rhythm, plus a second sensor. */
function loggerCsv() {
	const out = ['DateTime,Temperature,Humidity'];
	const t0 = Date.UTC(2026, 2, 1);
	for (let i = 0; i < 4 * 48; i++) {
		const t = new Date(t0 + i * 30 * 60000).toISOString().replace('T', ' ').slice(0, 19);
		const h = i / 2;
		const temp = 18 + 5 * Math.cos((2 * Math.PI * (h - 15)) / 24) + ((i * 7) % 5) / 10;
		const hum = 60 - 10 * Math.cos((2 * Math.PI * (h - 15)) / 24) + ((i * 3) % 7) / 10;
		out.push(`${t},${temp.toFixed(2)},${hum.toFixed(2)}`);
	}
	return Buffer.from(out.join('\n'));
}
const LOGGER = { name: 'logger.csv', mimeType: 'text/csv', buffer: loggerCsv() };
const TEXT = {
	name: 'notes.csv',
	mimeType: 'text/csv',
	buffer: Buffer.from(['Name,Notes', 'a,hello', 'b,there', 'c,again', 'd,more'].join('\n'))
};

const node = (page, id) => page.locator(`.workflow-node-wrapper[data-node-id="${id}"]`);
const port = (page, id, dir, name) =>
	page.locator(`.port-dot[data-node-id="${id}"][data-port-dir="${dir}"][data-port-name="${name}"]`);

async function importFile(page, file) {
	await page.getByTestId('palette-trigger').click();
	await page.getByTestId('palette-item-import-file').click();
	await page.locator('#fileInput').setInputFiles([file]);
	await expect(page.locator('#confirmImport')).toBeVisible({ timeout: 30000 });
	await page.locator('#confirmImport').click();
	await expect(page.locator('dialog[open]')).toHaveCount(0, { timeout: 30000 });
	await page.waitForTimeout(500);
}

/** Add a node from the palette by searching; returns its canvas id. */
async function addNode(page, query, tileText = query) {
	const before = await page
		.locator('.workflow-node-wrapper')
		.evaluateAll((els) => els.map((e) => e.dataset.nodeId));
	await page.getByTestId('palette-trigger').click();
	await page.getByLabel('Search nodes').fill(query);
	await page.locator('.np-item', { hasText: tileText }).first().click();
	await expect(page.locator('.workflow-node-wrapper')).toHaveCount(before.length + 1);
	await page.waitForTimeout(500);
	const after = await page
		.locator('.workflow-node-wrapper')
		.evaluateAll((els) => els.map((e) => e.dataset.nodeId));
	return after.find((id) => !before.includes(id));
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

/** The data node's id and its first two column ports (time, temperature). */
async function dataPorts(page) {
	const id = await page
		.locator('.workflow-node-wrapper[data-node-id^="group"]')
		.first()
		.getAttribute('data-node-id');
	const names = await page
		.locator(`.port-dot[data-node-id="${id}"][data-port-dir="out"]`)
		.evaluateAll((els) => els.map((e) => e.dataset.portName));
	return { id, time: names[0], temp: names[1], hum: names[2] };
}

async function cosinorOnLogger(page) {
	await startBlankCanvas(page);
	await importFile(page, LOGGER);
	const data = await dataPorts(page);
	const tp = await addNode(page, 'Cosinor');
	await dragWire(page, port(page, data.id, 'out', data.time), port(page, tp, 'in', 'xIN'));
	await dragWire(page, port(page, data.id, 'out', data.temp), port(page, tp, 'in', 'yIN'));
	// The result reads as a sentence on top; the metric rows are under "Details" (U35).
	await expect(node(page, tp).getByTestId('result-summary')).toBeVisible({ timeout: 15000 });
	await node(page, tp).locator('button.metrics-header[aria-expanded="false"]').click();
	await expect(node(page, tp).locator('.metric-row').first()).toBeVisible({ timeout: 15000 });
	return { data, tp };
}

test.describe('UX review fixes', () => {
	test('D1: the import dialog keeps its primary action on screen on a small window', async ({
		page
	}) => {
		await page.setViewportSize({ width: 1024, height: 768 });
		await startBlankCanvas(page);
		await page.getByTestId('palette-trigger').click();
		await page.getByTestId('palette-item-import-file').click();
		await page.locator('#fileInput').setInputFiles([LOGGER]);
		const confirm = page.locator('#confirmImport');
		await expect(confirm).toBeInViewport({ ratio: 1 });
		await expect(confirm).toHaveClass(/primary/);
	});

	test('D3: a node cannot be wired into its own results', async ({ page }) => {
		const { tp } = await cosinorOnLogger(page);
		const mesor = await page
			.locator(`.port-dot[data-node-id="${tp}"][data-port-dir="out"]`)
			.evaluateAll(
				(els) => els.find((e) => /Mesor/.test(e.getAttribute('aria-label')))?.dataset.portName
			);
		expect(mesor).toBeTruthy();
		await dragWire(page, port(page, tp, 'out', mesor), port(page, tp, 'in', 'yIN'));
		await expect(page.locator('.toast', { hasText: "can't use its own results" })).toBeVisible();
	});

	test('D4: wrong data shows its warning in words at the top of the card', async ({ page }) => {
		await startBlankCanvas(page);
		await importFile(page, TEXT);
		const data = await dataPorts(page);
		const tp = await addNode(page, 'Cosinor');
		await dragWire(page, port(page, data.id, 'out', data.time), port(page, tp, 'in', 'xIN'));
		await dragWire(page, port(page, data.id, 'out', data.temp), port(page, tp, 'in', 'yIN'));
		const warnings = node(page, tp).locator('.tp-warnings li');
		await expect(warnings.first()).toBeVisible();
		await expect(warnings.first()).toContainText(/\w+/);
		// The card does not blame a setting for dashes the wrong data caused.
		await expect(node(page, tp)).not.toContainText('need a fixed period');
	});

	test('D6: the control panel opens and closes from its edge strip', async ({ page }) => {
		await startBlankCanvas(page);
		const open = page.getByRole('button', { name: 'Open control panel' });
		await expect(open).toBeVisible();
		await open.click();
		const close = page.getByRole('button', { name: 'Close control panel' });
		await expect(close).toBeVisible();
		// Nothing covers it, once the strip has slid in beside the panel (0.6 s).
		await page.mouse.move(10, 400);
		await expect
			.poll(async () => {
				const b = await close.boundingBox();
				return page.evaluate(
					([x, y]) =>
						document.elementFromPoint(x, y)?.closest('button')?.getAttribute('aria-label'),
					[b.x + b.width / 2, b.y + b.height / 2]
				);
			})
			.toBe('Close control panel');
		await close.click();
		await expect(open).toBeVisible();
	});

	test('D7: the column list stays with its field while ticking columns grows the node', async ({
		page
	}) => {
		await startBlankCanvas(page);
		await importFile(page, LOGGER);
		const tp = await addNode(page, 'Cosinor');
		const field = node(page, tp).locator('.select-container button[aria-expanded]').last();
		await field.click();
		const menu = page.locator('body > .dropdown');
		await expect(menu).toBeVisible();
		const start = await field.boundingBox();
		for (const name of ['Temperature', 'Humidity']) {
			await menu.locator('.option[role="checkbox"]', { hasText: name }).click();
			await page.waitForTimeout(600);
			const now = await field.boundingBox();
			const m = await menu.boundingBox();
			// The field stays where it was, and the list stays against it.
			expect(Math.abs(now.y - start.y)).toBeLessThan(2);
			const gap = Math.min(Math.abs(m.y + m.height - now.y), Math.abs(m.y - (now.y + now.height)));
			expect(gap).toBeLessThan(2);
		}
	});

	test('D8: "View stats" lands in view, and the viewport button fits everything', async ({
		page
	}) => {
		const { tp } = await cosinorOnLogger(page);
		const viewport = await page.locator('.canvas-viewport').boundingBox();
		await node(page, tp).getByRole('button', { name: 'View stats' }).click();
		const table = page.locator('.workflow-node-wrapper[data-node-id^="plot"]').last();
		await expect(table).toBeVisible();
		await page.waitForTimeout(500);
		const t = await table.boundingBox();
		expect(t.y).toBeGreaterThanOrEqual(viewport.y - 1);
		expect(t.y).toBeLessThan(viewport.y + viewport.height);
		await page.getByRole('button', { name: 'Fit everything in view' }).click();
		await page.waitForTimeout(300);
		for (const box of await page
			.locator('.workflow-node-wrapper')
			.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON()))) {
			expect(box.top).toBeGreaterThanOrEqual(viewport.y - 1);
			expect(box.bottom).toBeLessThanOrEqual(viewport.y + viewport.height + 1);
		}
	});

	test('D9: deleting a data node deletes its columns, undo brings them back, Ungroup splits', async ({
		page
	}) => {
		await startBlankCanvas(page);
		await importFile(page, LOGGER);
		const { id } = await dataPorts(page);
		await expect(node(page, id).getByRole('button', { name: 'Ungroup columns' })).toBeVisible();
		await node(page, id).getByRole('button', { name: 'Delete this data' }).click();
		await page.locator('dialog[open] button', { hasText: 'Delete' }).click();
		await expect(page.locator('.workflow-node-wrapper')).toHaveCount(0);
		await page.keyboard.press('ControlOrMeta+z');
		await expect(node(page, id)).toBeVisible();
		await node(page, id).getByRole('button', { name: 'Ungroup columns' }).click();
		await expect(page.locator('.workflow-node-wrapper[data-node-id^="group"]')).toHaveCount(0);
		await expect(page.locator('.workflow-node-wrapper')).toHaveCount(3);
	});

	test('D11: a quick plot titles its axes by quantity, with no legend for one series', async ({
		page
	}) => {
		await startBlankCanvas(page);
		await importFile(page, LOGGER);
		const data = await dataPorts(page);
		const tp = await addNode(page, 'Rhythmicity', 'Rhythmicity Analysis');
		await dragWire(page, port(page, data.id, 'out', data.time), port(page, tp, 'in', 'xIN'));
		await dragWire(page, port(page, data.id, 'out', data.temp), port(page, tp, 'in', 'yIN'));
		await page.waitForTimeout(1500);
		await node(page, tp).hover();
		await node(page, tp).getByRole('button', { name: 'Quick plot' }).click();
		const plot = page.locator('.workflow-node-wrapper[data-node-id^="plot"]').last();
		await expect(plot.locator('svg text', { hasText: 'Period (h)' }).first()).toBeVisible();
		await expect(plot.locator('svg text', { hasText: 'Period (h):' })).toHaveCount(0);
		await expect(plot.locator('svg .legend, svg [class*="legend"]')).toHaveCount(0);
	});

	test('D12: an empty plot says what it needs; the column search is not cut off', async ({
		page
	}) => {
		await startBlankCanvas(page);
		await importFile(page, LOGGER);
		const plot = await addNode(page, 'Scatterplot');
		await expect(node(page, plot).locator('.plot-empty-hint')).toContainText(
			'Wire a column into the input marked * to draw this plot.'
		);
		await expect(node(page, plot)).not.toContainText('0.000000');
		const tp = await addNode(page, 'Cosinor');
		await node(page, tp).locator('.select-container button[aria-expanded]').last().click();
		const search = page.locator('body > .dropdown input[type="text"]');
		await expect(search).toHaveAttribute('placeholder', 'Search columns');
		const fits = await search.evaluate((el) => {
			const probe = document.createElement('span');
			probe.style.font = getComputedStyle(el).font;
			probe.textContent = el.placeholder;
			document.body.appendChild(probe);
			const w = probe.getBoundingClientRect().width;
			probe.remove();
			return w <= el.clientWidth;
		});
		expect(fits).toBe(true);
	});

	test('D2: a plot saved from the canvas keeps both axis titles inside the image', async ({
		page
	}) => {
		await startBlankCanvas(page);
		await importFile(page, LOGGER);
		const data = await dataPorts(page);
		const plot = await addNode(page, 'Scatterplot');
		await dragWire(page, port(page, data.id, 'out', data.time), port(page, plot, 'in', 'x1'));
		await dragWire(page, port(page, data.id, 'out', data.temp), port(page, plot, 'in', 'ys1'));
		await node(page, plot)
			.locator('.workflow-node-header, .node-header')
			.first()
			.click({
				position: { x: 60, y: 10 }
			});
		await page.getByRole('button', { name: 'Open control panel' }).click();
		await page
			.getByRole('button', { name: /^Save plot/ })
			.first()
			.click();
		await page.locator('dialog[open]').getByText('SVG', { exact: true }).click();
		const img = page.locator('dialog[open] img.export-preview');
		await expect(img).toHaveAttribute('src', /^data:image\/svg\+xml/);
		await page.waitForTimeout(500);
		// Lay the exported svg out in the page and check every axis title lies inside it.
		const out = await img.evaluate((el) => {
			const svg = atob(el.getAttribute('src').split(',')[1]);
			const host = document.createElement('div');
			host.innerHTML = svg.replace(/^<\?xml[^>]*>/, '');
			document.body.appendChild(host);
			const root = host.querySelector('svg');
			root.setAttribute('width', root.viewBox.baseVal.width);
			root.setAttribute('height', root.viewBox.baseVal.height);
			const r = root.getBoundingClientRect();
			const titles = [...root.querySelectorAll('text')]
				.filter((t) => /^(DateTime|Temperature)$/.test(t.textContent.trim()))
				.map((t) => {
					const b = t.getBoundingClientRect();
					return {
						text: t.textContent.trim(),
						inside:
							b.left >= r.left - 0.5 &&
							b.right <= r.right + 0.5 &&
							b.top >= r.top - 0.5 &&
							b.bottom <= r.bottom + 0.5
					};
				});
			host.remove();
			return titles;
		});
		// The axis titles (the legend may repeat "Temperature" too).
		expect([...new Set(out.map((t) => t.text))].sort()).toEqual(['DateTime', 'Temperature']);
		for (const t of out) expect(t.inside, t.text).toBe(true);
	});

	test('U37: everyday words find nodes, with the common nodes first', async ({ page }) => {
		// The "Choosing a method" link shows only in a build that ships the handbook (a dev
		// server has none): paletteHandbookLink.svelte.test.js covers it.
		await startBlankCanvas(page);
		await page.getByTestId('palette-trigger').click();
		await expect(page.locator('.palette-family-header').first()).toHaveText('Common');
		await page.getByLabel('Search nodes').fill('daily rhythm');
		await expect(page.locator('.np-item', { hasText: 'Cosinor' })).toBeVisible();
		await page.getByLabel('Search nodes').fill('line graph');
		await expect(page.locator('.np-item').first()).toContainText('Scatterplot');
		await page.getByLabel('Search nodes').fill('average day');
		await expect(page.locator('.np-item').first()).toContainText('Average Profile');
	});
});
