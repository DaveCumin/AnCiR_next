import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { openApp, expectNoOverflow } from './helpers.js';

// Review 2026-11-30 (biology undergraduate persona, Top 10 items 2, 4 and 5), each case as the
// student met it: a file is imported through the dialog, a node is added from the palette and
// its columns are picked in the control panel.
//
//   2. An AWD header with a 12-hour start time ("09:38:00 AM") was imported as midnight.
//   4. A periodogram on 1.5 days of data gave a confident peak and p with no warning.
//   5. A time column on y, or two text columns, gave result-looking numbers or an empty plot.
//
// All data here are synthetic, made in this file.

// Screenshots for a person to look at (optional): E2E_SHOTS=/some/dir pnpm test:e2e ...
const SHOTS = process.env.E2E_SHOTS;
const shot = async (page, name) => {
	if (!SHOTS) return;
	fs.mkdirSync(SHOTS, { recursive: true });
	await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
};

/** A small linear congruential generator, so every run makes the same files. */
function lcg(seed) {
	let s = seed >>> 0;
	return () => {
		s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
		return s / 4294967296;
	};
}
const pad = (n) => String(n).padStart(2, '0');

/** Ten-minute activity counts with a 24.5 h rhythm, `days` long, as "Time,Activity". */
function activityCsv(days) {
	const r = lcg(12345);
	const rows = ['Time,Activity'];
	const t0 = Date.UTC(2024, 2, 4, 8, 0);
	for (let i = 0; i < days * 144; i++) {
		const d = new Date(t0 + i * 600000);
		const active = Math.cos((2 * Math.PI * (i / 6 - 6)) / 24.5) > 0;
		const v = active ? Math.round(40 + 60 * r()) : r() < 0.15 ? Math.round(20 * r()) : 0;
		rows.push(
			`${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ` +
				`${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:00,${v}`
		);
	}
	return rows.join('\n') + '\n';
}

/** Sixteen animals in two groups: two text columns and one number. */
function groupsCsv() {
	const r = lcg(7);
	const rows = ['animal,group,period_h'];
	for (let i = 0; i < 16; i++)
		rows.push(`m${i + 1},${i < 8 ? 'control' : 'treatment'},${(23.5 + r()).toFixed(2)}`);
	return rows.join('\n') + '\n';
}

/** An AWD file (7 header lines, then "activity,light" rows) with the given start time line. */
function awdFile(timeLine) {
	const r = lcg(99);
	const lines = ['synthetic', '05-Mar-2024', timeLine, ' 4 ', '30', 'S0000001', 'M'];
	for (let i = 0; i < 300; i++) lines.push(`${Math.round(100 * r())},${(10 * r()).toFixed(2)}`);
	return lines.join('\r\n') + '\r\n';
}

async function chooseFile(page, name, text) {
	await openApp(page);
	await page.locator('button.primary-card', { hasText: 'Import data' }).click();
	const [chooser] = await Promise.all([
		page.waitForEvent('filechooser'),
		page.locator('button.dialog-button', { hasText: /Choose File|Change file/ }).click()
	]);
	await chooser.setFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(text) });
	await expect(page.locator('dialog[open] button', { hasText: 'Confirm import' })).toBeVisible({
		timeout: 30000
	});
}

async function importFile(page, name, text) {
	await chooseFile(page, name, text);
	await page.locator('dialog[open] button', { hasText: 'Confirm import' }).click();
	await expect(page.locator('.workflow-node-wrapper').first()).toBeVisible({ timeout: 30000 });
	await expect(page.locator('dialog[open]')).toHaveCount(0);
}

/** Add a node from the palette, select it, and return its control panel. */
async function addNode(page, name) {
	await page.locator('.np-trigger').click();
	// The family tile: a common node is also listed under "Common" at the top.
	await page
		.locator('.palette-menu [data-testid^="palette-item-"]')
		.getByText(name, { exact: true })
		.click();
	const node = page
		.locator('.workflow-node-wrapper')
		.filter({ has: page.locator('.node-label, .tp-header', { hasText: name }) })
		.first();
	await expect(node).toBeVisible();
	const panel = page.locator('.control-display');
	if (!(await panel.isVisible().catch(() => false))) {
		await node
			.locator('.node-label, .tp-header')
			.first()
			.click({ position: { x: 60, y: 8 } });
		if (!(await panel.isVisible().catch(() => false)))
			await page.locator('.open-control-panel-icon-container').click();
	}
	await expect(panel).toBeVisible();
	await expect(panel).toContainText(name);
	return { node, panel };
}

/** Pick `label` in the panel's nth column picker. */
async function pick(page, panel, nth, label) {
	const trigger = panel.locator('button.trigger.ui-select').nth(nth);
	await trigger.scrollIntoViewIfNeeded();
	await trigger.click();
	const container = panel.locator('.select-container').nth(nth);
	let option = container.getByText(label, { exact: true }).last();
	if (!(await option.count())) option = page.getByText(label, { exact: true }).last();
	await option.click();
	// The column list's Close (not a notice's: the add's "connected it" notice has one too).
	const close = page
		.getByRole('button', { name: 'Close', exact: true })
		.and(page.locator(':not(.toast *)'));
	if ((await close.count()) && (await close.first().isVisible())) await close.first().click();
}

/**
 * A Periodogram plot with one series: `x` and `y` picked in its Data tab. On a file with one
 * time and one number column the new plot already has that series (U34 auto-wiring), and the
 * picks set its two columns.
 */
async function periodogram(page, x, y) {
	const { node, panel } = await addNode(page, 'Periodogram');
	await panel.getByText('Data', { exact: true }).first().click();
	// Without a time column there is a choice to make, so the plot starts with no series.
	if (!(await panel.locator('button.trigger.ui-select').count()))
		await panel.getByText('+ Add series').click();
	await expect(panel.locator('button.trigger.ui-select')).toHaveCount(2);
	await pick(page, panel, 0, x);
	await pick(page, panel, 1, y);
	return { node, panel };
}

/**
 * A Rhythmicity Analysis with `x` and `y` picked in its panel. It connects itself to the file's
 * one time and one number column (U34 auto-wiring); those wires come off first, as a user
 * takes them off (Delete on a focused input port), so the picks are the only wiring.
 */
async function rhythmicity(page, x, y) {
	const { node, panel } = await addNode(page, 'Rhythmicity Analysis');
	const nodeId = await node.getAttribute('data-node-id');
	for (const input of ['xIN', 'yIN']) {
		await page
			.locator(`.port-dot[data-node-id="${nodeId}"][data-port-dir="in"][data-port-name="${input}"]`)
			.focus();
		await page.keyboard.press('Delete');
	}
	await expect
		.poll(() =>
			page.evaluate(() => {
				const a = window.__core.tableProcesses[0].args;
				return `${a.xIN}|${JSON.stringify(a.yIN)}`;
			})
		)
		.toBe('-1|[]');
	await pick(page, panel, 0, x);
	await pick(page, panel, 1, y);
	return { node, panel };
}

/** The words a plot draws on itself (the on-plot note), as one string. */
const plotNote = (node) =>
	node
		.locator('text.plot-refusal')
		.first()
		.evaluate((el) => [...el.querySelectorAll('tspan')].map((t) => t.textContent).join(' '));

/** The note's text box lies inside the plot's SVG (it wraps; it is not cut off). */
async function expectNoteInsidePlot(node) {
	const box = await node.locator('text.plot-refusal').first().boundingBox();
	const svg = await node.locator('svg[id^="plot"]').first().boundingBox();
	expect(box.x).toBeGreaterThanOrEqual(svg.x - 0.5);
	expect(box.x + box.width).toBeLessThanOrEqual(svg.x + svg.width + 0.5);
	expect(box.y).toBeGreaterThanOrEqual(svg.y - 0.5);
	expect(box.y + box.height).toBeLessThanOrEqual(svg.y + svg.height + 0.5);
}

test.beforeEach(async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 900 });
});

test.describe('AWD start time', () => {
	test('a 12-hour start time with seconds is read, not imported as midnight', async ({ page }) => {
		await chooseFile(page, 'synthetic-12h.awd', awdFile('09:38:00 AM'));
		const dialog = page.locator('dialog[open]');
		await expect(dialog.locator('[data-testid="import-awd-start-warning"]')).toHaveCount(0);
		// The first preview row is the start: 09:38, not 00:00.
		await expect(dialog).toContainText('2024-03-05 09:38:00');
		await expect(dialog).not.toContainText('2024-03-05 00:00:00');
		// 300 readings: the line break after the last one is not a 301st row.
		await expect(dialog).toContainText('300 rows to import.');
		await shot(page, 'awd-12h-preview');
	});

	test('a PM start time lands in the afternoon', async ({ page }) => {
		await chooseFile(page, 'synthetic-pm.awd', awdFile('9:38 pm'));
		await expect(page.locator('dialog[open]')).toContainText('2024-03-05 21:38:00');
	});

	test('a start time that cannot be read is said so in the preview and again on import', async ({
		page
	}) => {
		await chooseFile(page, 'synthetic-bad.awd', awdFile('half past nine'));
		const dialog = page.locator('dialog[open]');
		const warning = dialog.locator('[data-testid="import-awd-start-warning"]');
		await expect(warning).toBeVisible();
		await expect(warning).toContainText('Check the start of this recording');
		await expect(warning).toContainText(
			'The start time on line 3 of this AWD file ("half past nine") could not be read.'
		);
		await expect(warning).toContainText('starting at midnight (00:00) instead');
		// It wraps inside the dialog.
		const w = await warning.boundingBox();
		const d = await dialog.boundingBox();
		expect(w.x + w.width).toBeLessThanOrEqual(d.x + d.width + 0.5);
		await shot(page, 'awd-unreadable-preview');

		await dialog.locator('button', { hasText: 'Confirm import' }).click();
		await expect(
			page.locator('.toast').filter({ hasText: 'could not be read' }).first()
		).toBeVisible();
		await shot(page, 'awd-unreadable-imported');
	});
});

test.describe('short record', () => {
	test('Periodogram plot: 1.5 days of data warns beside the peak', async ({ page }) => {
		await importFile(page, 'short.csv', activityCsv(1.5));
		const { panel } = await periodogram(page, 'Time', 'Activity');
		await expect(panel).toContainText('Peak period:', { timeout: 20000 });
		const note = panel.locator('[data-testid="periodogram-short-record"]');
		await expect(note).toBeVisible();
		await expect(note).toContainText(/Short recording: 1\.5 days of data is only 1\.\d cycles of/);
		await expect(note).toContainText('the peak period (');
		await expect(note).toContainText('indicative, not quantitative');
		await expect(note).toContainText('a small p-value does not make it accurate');
		await note.scrollIntoViewIfNeeded();
		await expectNoOverflow(panel);
		await shot(page, 'short-periodogram');

		// Every method says it. Enright has no p-value, so that clause goes.
		await panel.locator('select').filter({ hasText: 'Enright' }).first().selectOption('Enright');
		await expect(note).toContainText('indicative, not quantitative.', { timeout: 20000 });
		await expect(note).not.toContainText('p-value');
		await panel
			.locator('select')
			.filter({ hasText: 'Enright' })
			.first()
			.selectOption('Chi-squared');
		await expect(note).toContainText(/Short recording: 1\.5 days of data/, { timeout: 20000 });
		await expect(panel).toContainText('the chi-squared test is very conservative');
		await note.scrollIntoViewIfNeeded();
		await expectNoOverflow(panel);
		await shot(page, 'short-periodogram-chi-squared');
	});

	test('Rhythmicity Analysis: 1.5 days of data warns on the node and in the panel', async ({
		page
	}) => {
		await importFile(page, 'short.csv', activityCsv(1.5));
		const { node, panel } = await rhythmicity(page, 'Time', 'Activity');
		const notes = panel.locator('[data-testid="rhythmicity-warning"]');
		const note = notes.filter({ hasText: 'Short recording' });
		await expect(note).toBeVisible({ timeout: 20000 });
		await expect(note).toContainText(/Short recording: 1\.5 days of data is only 1\.\d cycles of/);
		await expect(note).toContainText('indicative, not quantitative');
		await note.scrollIntoViewIfNeeded();
		await expectNoOverflow(panel);
		// The peak of so short a record sits at the end of the default 20 to 28 h range: the
		// node says the true peak may lie outside it.
		const edge = notes.filter({ hasText: 'edge of the period range' });
		await expect(edge).toHaveText(
			/^The peak \(28 h\) is at the edge of the period range searched \(20 to 28 h\), so the true peak may lie outside it\. Widen the range\.$/
		);
		await edge.scrollIntoViewIfNeeded();
		await expectNoOverflow(panel);
		// The canvas node carries the warning badge.
		await expect(node.locator('.node-warning-badge')).toHaveAttribute(
			'aria-label',
			/^Warning: Short recording: 1\.5 days of data/
		);
		await shot(page, 'short-rhythmicity');
	});

	test('14 days of data: no short-record warning', async ({ page }) => {
		await importFile(page, 'long.csv', activityCsv(14));
		const { panel } = await periodogram(page, 'Time', 'Activity');
		await expect(panel).toContainText('Peak period:', { timeout: 30000 });
		await expect(panel.locator('[data-testid="periodogram-short-record"]')).toHaveCount(0);
		await expect(page.locator('text.plot-refusal')).toHaveCount(0);
	});
});

test.describe('wrong kind of column', () => {
	test('Periodogram plot: time on y and a number on x asks about the wiring', async ({ page }) => {
		await importFile(page, 'long.csv', activityCsv(14));
		const { node, panel } = await periodogram(page, 'Activity', 'Time');
		const warning = panel.locator('[data-testid="series-input-kind-warning"]');
		await expect(warning).toBeVisible();
		await expect(warning).toContainText('Time is a time column. Did you mean to connect it to x?');
		await expect(warning).toContainText('Activity looks like the measurements: connect it to y.');
		// The numbers are still computed, as before; the warning is what is new.
		await expect(panel).toContainText('Peak period:', { timeout: 30000 });
		// No talk of record length beside numbers that are not a result.
		await expect(panel.locator('[data-testid="periodogram-short-record"]')).toHaveCount(0);
		await expectNoOverflow(panel);
		// The plot on the canvas says it too, inside its own area.
		await expect
			.poll(() => plotNote(node))
			.toBe('Time is a time column. Did you mean to connect it to x?');
		await expectNoteInsidePlot(node);
		await shot(page, 'swapped-periodogram');
	});

	test('Rhythmicity Analysis: time on y and a number on x asks about the wiring', async ({
		page
	}) => {
		await importFile(page, 'long.csv', activityCsv(14));
		const { panel } = await rhythmicity(page, 'Activity', 'Time');
		const warning = panel.locator('[data-testid="rhythmicity-warning"]');
		await expect(warning).toBeVisible({ timeout: 30000 });
		await expect(warning).toHaveText(
			'Time is a time column. Did you mean to connect it to x? Activity looks like the ' +
				'measurements: connect it to y. As wired, the clock times are being analysed as if ' +
				'they were measurements, so the numbers here are not a result.'
		);
		await warning.scrollIntoViewIfNeeded();
		await expectNoOverflow(panel);
		await shot(page, 'swapped-rhythmicity');
	});

	test('Periodogram plot: two text columns give no peak, and the empty plot says why', async ({
		page
	}) => {
		await importFile(page, 'groups.csv', groupsCsv());
		const { node, panel } = await periodogram(page, 'animal', 'group');
		const warning = panel.locator('[data-testid="series-input-kind-warning"]');
		await expect(warning).toBeVisible();
		await expect(warning).toContainText(
			'animal and group are text columns, so there are no numbers to analyse. Connect a ' +
				'time column to x and a number column to y.'
		);
		await expect(panel).not.toContainText('Peak period');
		await expectNoOverflow(panel);
		await expect
			.poll(() => plotNote(node))
			.toBe(
				'No periodogram: animal and group are text columns, so there are no numbers to analyse.'
			);
		await expectNoteInsidePlot(node);
		await shot(page, 'text-periodogram');
	});

	test('Rhythmicity Analysis: two text columns give no result, and the node says why', async ({
		page
	}) => {
		await importFile(page, 'groups.csv', groupsCsv());
		const { panel } = await rhythmicity(page, 'animal', 'group');
		const note = panel.locator('[data-testid="rhythmicity-no-result"]');
		await expect(note).toBeVisible({ timeout: 20000 });
		await expect(note).toHaveText(
			'No result: animal and group are text columns, so there are no numbers to analyse. ' +
				'Connect a time column to x and a number column to y.'
		);
		await expect(panel).not.toContainText('Select X and Y columns to run the analysis.');
		await expectNoOverflow(panel);
		await shot(page, 'text-rhythmicity');
	});
});
