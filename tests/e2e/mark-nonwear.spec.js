import { test, expect } from '@playwright/test';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expectNoOverflow, openApp } from './helpers.js';

// Mark Non-wear, as a user meets it: import a CSV of 10-minute activity with a 5 h off-wrist
// episode (zeros) and a 30 min quiet spell at night, add the node from the palette (found by a
// search synonym), wire time and activity by dragging, read the summary, the per-day table and
// the method line, change the minimum run and undo and redo it, check the panel fits at 250 and
// 200 px, then save the session and open the saved file again.
//
// Screenshots go to E2E_SHOTS (default test-results/mark-nonwear). Runs against a dev server
// (E2E_BASE_URL): it reads state through `window.__core`.

test.use({ viewport: { width: 1700, height: 1300 } });
test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium: save dialog API');

const SHOTS = process.env.E2E_SHOTS || 'test-results/mark-nonwear';
mkdirSync(SHOTS, { recursive: true });
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `${name}.png`) });

// Seven days from Monday 1 January 2024, every 10 minutes. Activity follows the day (never 0
// on its own); zeros from 09:00 to 14:00 on day 3 (off wrist, 5 h) and from 02:00 to 02:30 on
// day 5 (a 30 min quiet spell, shorter than a 60 min rule).
function activityCsv() {
	const rows = ['DateTime,Activity'];
	const t0 = Date.UTC(2024, 0, 1);
	for (let i = 0; i < 7 * 144; i++) {
		const t = new Date(t0 + i * 600000).toISOString().replace('T', ' ').slice(0, 19);
		const hour = (i % 144) / 6;
		const day = Math.floor(i / 144);
		let v = hour >= 7 && hour < 23 ? 120 + ((i * 37) % 60) : 5 + ((i * 7) % 9);
		if (day === 2 && hour >= 9 && hour < 14) v = 0;
		if (day === 4 && hour >= 2 && hour < 2.5) v = 0;
		rows.push(`${t},${v}`);
	}
	return Buffer.from(rows.join('\n'));
}

/** Replace the save dialog with a recorder (the dialog cannot be driven headless). */
function stubSaveDialog() {
	window.__writes = [];
	window.showSaveFilePicker = async (opts) => {
		const name = opts?.suggestedName ?? 'unnamed.ancir';
		return {
			kind: 'file',
			name,
			queryPermission: async () => 'granted',
			requestPermission: async () => 'granted',
			createWritable: async () => {
				let text = '';
				return {
					write: async (blob) => {
						text = typeof blob === 'string' ? blob : await blob.text();
					},
					close: async () => {
						window.__writes.push({ name, text });
					},
					abort: async () => {}
				};
			}
		};
	};
}

const port = (page, nodeId, name, dir) =>
	page.locator(
		`.port-dot[data-node-id="${nodeId}"][data-port-name="${name}"][data-port-dir="${dir}"]`
	);
const columnPort = (page, colId) =>
	page.locator(`.port-dot[data-port-name="col_${colId}"][data-port-dir="out"]`).first();

/** Drag a wire from one port dot to another, as a mouse user does. */
async function dragWire(page, from, to) {
	await from.scrollIntoViewIfNeeded();
	const a = await from.boundingBox();
	const b = await to.boundingBox();
	await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
	await page.mouse.down();
	await page.mouse.move(a.x + a.width / 2 + 20, a.y + a.height / 2 + 5, { steps: 4 });
	await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
	await page.mouse.up();
}

const nodeArgs = (page, id) =>
	page.evaluate((tpId) => {
		const a = window.__core.tableProcesses.find((t) => t.id === tpId)?.args;
		return a ? JSON.parse(JSON.stringify(a)) : null;
	}, id);

const SUMMARY_60 = 'Marked 5.0 h of 168.0 h as non-wear (3.0%) in 1 run.';
const SUMMARY_30 = 'Marked 5.5 h of 168.0 h as non-wear (3.3%) in 2 runs.';

test('import, add, wire, read the result, edit, undo, redo, save and reopen', async ({ page }) => {
	const errors = [];
	page.on('pageerror', (e) => errors.push(String(e)));
	page.on('console', (m) => {
		if (m.type() === 'error' && !/cloudflareinsights|ERR_FAILED/.test(m.text()))
			errors.push(m.text());
	});
	await page.routeWebSocket(/.*/, () => {}); // no live reload mid-test
	await page.addInitScript(stubSaveDialog);
	await openApp(page);

	// --- import the CSV ---
	await page.locator('button.primary-card', { hasText: 'Import data' }).click();
	await page
		.locator('#fileInput')
		.setInputFiles({ name: 'actigraphy.csv', mimeType: 'text/csv', buffer: activityCsv() });
	await expect(page.locator('#confirmImport')).toBeVisible({ timeout: 30000 });
	await page.locator('#confirmImport').click();
	await expect(page.locator('dialog[open]')).toHaveCount(0, { timeout: 30000 });
	const cols = await page.evaluate(() =>
		Object.fromEntries(window.__core.data.map((c) => [c.name, { id: c.id, type: c.type }]))
	);
	expect(cols.DateTime.type).toBe('time');
	expect(cols.Activity.type).toBe('number');
	await page.waitForTimeout(400);
	await shot(page, '01-imported');

	// --- add from the palette, found by a search synonym ---
	await page.getByTestId('palette-trigger').click();
	await page.keyboard.type('off wrist');
	const tile = page.locator('.np-item', { hasText: 'Mark Non-wear' });
	await expect(tile).toHaveCount(1);
	await shot(page, '02-palette-search');
	await tile.click();
	await expect
		.poll(() =>
			page.evaluate(
				() => window.__core.tableProcesses.filter((t) => t.name === 'MarkNonWear').length
			)
		)
		.toBe(1);
	const tpId = await page.evaluate(
		() => window.__core.tableProcesses.find((t) => t.name === 'MarkNonWear').id
	);
	const node = `tableprocess_${tpId}`;
	const wrapper = page.locator(`.workflow-node-wrapper[data-node-id="${node}"]`);
	await expect(wrapper).toBeVisible();
	await page.waitForTimeout(500);
	await shot(page, '03-node-added');

	// --- one time and one number column leave no choice: it wired itself (U34) ---
	await expect(
		page.locator('.toast', { hasText: 'Added Mark Non-wear and connected it to Activity' })
	).toBeVisible();
	expect(await nodeArgs(page, tpId)).toMatchObject({
		xIN: cols.DateTime.id,
		yIN: [cols.Activity.id]
	});
	// Take the wires off as a user does (Delete on a focused input), to wire it by hand below.
	for (const input of ['xIN', 'yIN']) {
		await port(page, node, input, 'in').focus();
		await page.keyboard.press('Delete');
	}
	await expect.poll(async () => (await nodeArgs(page, tpId)).xIN).toBe(-1);

	// --- an unwired node says what to wire ---
	const label = wrapper.locator('.tp-title').first();
	await label.click();
	const openPanel = page.locator('button[aria-label="Open control panel"]');
	if (await openPanel.isVisible()) await openPanel.click();
	const panel = page.locator('.control-display');
	await expect(panel).toBeVisible();
	await expect(
		panel.getByText('Select a time column and one or more activity columns.')
	).toBeVisible();
	await expect(panel.getByText(/There is no agreed standard for detecting non-wear/)).toBeVisible();

	// --- wire time and activity by dragging ---
	await dragWire(page, columnPort(page, cols.DateTime.id), port(page, node, 'xIN', 'in'));
	await expect.poll(async () => (await nodeArgs(page, tpId)).xIN).toBe(cols.DateTime.id);
	await dragWire(page, columnPort(page, cols.Activity.id), port(page, node, 'yIN', 'in'));
	await expect.poll(async () => (await nodeArgs(page, tpId)).yIN).toEqual([cols.Activity.id]);
	await label.click();

	// --- the summary, the per-day table and the method line ---
	const summary = panel.getByTestId('nonwear-summary');
	await expect(summary).toHaveText(SUMMARY_60);
	await expect(
		panel.getByText(/Rule: runs of at least 60 min at or below 0 count as non-wear/)
	).toBeVisible();
	await expect(panel.getByText(/Epoch 10 min/)).toBeVisible();
	await expect(panel.locator('.warn')).toHaveCount(0);
	const dayRows = panel.getByTestId('nonwear-day-table').locator('tbody tr');
	await expect(dayRows).toHaveCount(7);
	await expect(dayRows.nth(2).locator('td')).toHaveText(['03 Jan', '24.0', '19.0', '5.0', '79.2']);
	await expect(dayRows.nth(4).locator('td')).toHaveText(['05 Jan', '24.0', '24.0', '0.0', '100.0']);
	const method = panel.getByTestId('nonwear-method-line');
	await expect(method).toContainText('version β.');
	await expect(method).toContainText(
		'Of 168.0 h of data, 5.0 h (3.0%) were marked as non-wear in 1 run.'
	);
	// The ports carry the result: 30 blanked samples, wear mask 0 there.
	const out = await page.evaluate((id) => {
		const tp = window.__core.tableProcesses.find((t) => t.id === id);
		const get = (k) => window.__core.data.find((c) => c.id === tp.args.out[k])?.getData?.();
		const y = tp.args.yIN[0];
		return {
			clean: get(`nwclean_${y}`),
			wear: get(`nwwear_${y}`),
			off: get(`nwoff_${y}`),
			days: get('nwday')?.length
		};
	}, tpId);
	expect(out.clean.filter((v) => v == null).length).toBe(30);
	expect(out.wear.filter((v) => v === 0).length).toBe(30);
	expect(out.off).toEqual([0, 0, 5, 0, 0, 0, 0]);
	expect(out.days).toBe(7);
	await shot(page, '04-wired');
	await panel.screenshot({ path: path.join(SHOTS, '04-panel-250.png') });

	// --- the panel fits at its default width and at its narrowest ---
	for (const width of [250, 200]) {
		await page.evaluate((w) => (window.__appState.widthControlPanel = w), width);
		await page.waitForTimeout(300);
		await expectNoOverflow(panel);
		await panel.screenshot({ path: path.join(SHOTS, `05-panel-${width}.png`) });
	}
	await page.evaluate(() => (window.__appState.widthControlPanel = 250));
	await page.waitForTimeout(300);

	// --- Day starts at: noon splits the 09:00 to 14:00 episode at noon (days as in
	// Nonparametric RA), and midnight puts it back ---
	const dayStartSelect = panel
		.locator('.control-input', { hasText: 'Day starts at' })
		.locator('select');
	await expect(dayStartSelect).toHaveValue('midnight');
	await dayStartSelect.selectOption('noon');
	await expect(dayRows).toHaveCount(8);
	await expect(dayRows.nth(0).locator('td').first()).toHaveText('31 Dec');
	await expect(dayRows.nth(2).locator('td')).toHaveText(['02 Jan', '24.0', '21.0', '3.0', '87.5']);
	await expect(dayRows.nth(3).locator('td')).toHaveText(['03 Jan', '24.0', '22.0', '2.0', '91.7']);
	await expect(panel.getByTestId('nonwear-day-table').locator('th').first()).toHaveText('Day12:00');
	await expect(method).toContainText('Wear per day was counted on 24 h days; days start at noon');
	await expect(summary).toHaveText(SUMMARY_60);
	await expectNoOverflow(panel);
	await panel.screenshot({ path: path.join(SHOTS, '05b-panel-noon.png') });
	await dayStartSelect.selectOption('midnight');
	await expect(dayRows).toHaveCount(7);
	await expect(dayRows.nth(2).locator('td')).toHaveText(['03 Jan', '24.0', '19.0', '5.0', '79.2']);

	// --- a shorter minimum run also marks the 30 min quiet spell ---
	const minRun = panel.getByLabel('Minimum run (min)');
	await minRun.fill('30');
	await minRun.press('Tab');
	await expect(summary).toHaveText(SUMMARY_30);
	await shot(page, '06-min-run-30');

	// --- undo the edit, then redo it ---
	await page.locator('.workflow-editor').click({ position: { x: 700, y: 20 } });
	await page.keyboard.press('ControlOrMeta+z');
	await expect.poll(async () => (await nodeArgs(page, tpId)).minRunMinutes).toBe(60);
	await label.click();
	await expect(summary).toHaveText(SUMMARY_60);
	await shot(page, '07-undone');
	await page.locator('.workflow-editor').click({ position: { x: 700, y: 20 } });
	await page.keyboard.press('ControlOrMeta+Shift+z');
	await expect.poll(async () => (await nodeArgs(page, tpId)).minRunMinutes).toBe(30);
	await label.click();
	await expect(summary).toHaveText(SUMMARY_30);
	await shot(page, '08-redone');

	// --- save, then open the saved file in a fresh page ---
	await page.keyboard.press('ControlOrMeta+s');
	await expect.poll(() => page.evaluate(() => window.__writes.length)).toBe(1);
	const [saved] = await page.evaluate(() => window.__writes);
	const dir = mkdtempSync(path.join(tmpdir(), 'nonwear-'));
	try {
		const file = path.join(dir, 'mark-nonwear-e2e.json');
		writeFileSync(file, saved.text, 'utf8');
		const fresh = await page.context().newPage();
		await fresh.routeWebSocket(/.*/, () => {});
		await openApp(fresh);
		await fresh.locator('button.primary-card', { hasText: 'Import data' }).click();
		const [chooser] = await Promise.all([
			fresh.waitForEvent('filechooser'),
			fresh.locator('button.dialog-button', { hasText: /Choose File|Change file/ }).click()
		]);
		await chooser.setFiles(file);
		await fresh.waitForFunction(
			() =>
				window.__core?.tableProcesses?.some((t) => t.name === 'MarkNonWear') &&
				!window.__appState.loadingState.isLoading,
			null,
			{ timeout: 60_000 }
		);
		const args = await nodeArgs(fresh, tpId);
		expect(args.minRunMinutes).toBe(30);
		expect(args.xIN).toBe(cols.DateTime.id);
		expect(args.yIN).toEqual([cols.Activity.id]);
		const reopened = fresh.locator(`.workflow-node-wrapper[data-node-id="${node}"]`);
		await reopened.locator('.tp-title').first().click();
		// The saved session reopens with the control panel as it was left: open.
		const reopenedPanel = fresh.locator('.control-display');
		await expect(reopenedPanel).toBeVisible();
		await expect(reopenedPanel.getByTestId('nonwear-summary')).toHaveText(SUMMARY_30);
		await expect(fresh.getByText('Finalising')).toHaveCount(0);
		await fresh.waitForTimeout(600);
		await expectNoOverflow(reopenedPanel);
		await fresh.screenshot({ path: path.join(SHOTS, '09-reopened.png') });
		await fresh.close();
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
	expect(errors).toEqual([]);
});
