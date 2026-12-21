import { test, expect } from '@playwright/test';
import { readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { expectNoOverflow } from './helpers.js';

// Day start, valid-day rule, days report and method text of the nonparametric rest-activity
// nodes (review 2026-12-02), checked as a user meets them: on the shipped Nonparametric RA
// example (a saved session: first sample, no rule, results unchanged) and on a new node added
// from the palette and wired on the canvas to a recorded time column (Europe/London, crossing
// the start of BST, one day with 10 h of data). Each panel state is screenshotted (E2E_SHOTS,
// default test-results/npcra-days) and checked for overflow at the default (250 px) and the
// narrowest (200 px) panel width. Runs against a dev server (E2E_BASE_URL): it reads the
// session through `window.__core`.

test.use({ viewport: { width: 1500, height: 1000 } });

const SHOTS = process.env.E2E_SHOTS || 'test-results/npcra-days';
mkdirSync(SHOTS, { recursive: true });
const shot = (locator, name) => locator.screenshot({ path: path.join(SHOTS, `${name}.png`) });

const TIME_ID = 938;
const ACT_ID = 939;

/**
 * The CFI example's two input columns replaced by an hourly record from 26 Mar 2024 07:00
 * (Europe/London) for 10 days and 5 h, with 29 Mar holding only 10 h of data. Nothing else.
 */
function fixture() {
	const s = JSON.parse(
		readFileSync('static/sessions/demos/demo-tp-circadianfunctionindex.json', 'utf8')
	);
	const t0 = Date.UTC(2024, 2, 26, 7);
	const t = Array.from({ length: 245 }, (_, i) => t0 + i * 3600000);
	const fmt = new Intl.DateTimeFormat('en-GB', {
		timeZone: 'Europe/London',
		hour: 'numeric',
		hourCycle: 'h23',
		day: 'numeric'
	});
	const y = t.map((ms, i) => {
		const parts = Object.fromEntries(fmt.formatToParts(ms).map((p) => [p.type, p.value]));
		const h = Number(parts.hour);
		if (Number(parts.day) === 29 && h >= 10) return null;
		return (h >= 8 && h < 21 ? 80 : 6) + ((i * 37) % 17) - 8;
	});
	s.rawData = { [TIME_ID]: t, [ACT_ID]: y };
	// The example's own input columns, given the fixed ids this spec wires by (the example's
	// ids change whenever the demos are regenerated: 938/939 became 940/941 in v84.10).
	const { xIN, yIN } = s.tableProcesses[0].args;
	s.data = [
		[xIN, TIME_ID],
		[yIN[0], ACT_ID]
	].map(([from, id]) => ({ ...s.data.find((c) => c.id === from), id, data: id }));
	Object.assign(
		s.data.find((c) => c.id === TIME_ID),
		{
			name: 'time',
			type: 'time',
			timeZone: 'Europe/London'
		}
	);
	s.data.find((c) => c.id === ACT_ID).name = 'activity';
	Object.assign(s, { tableProcesses: [], plots: [], notes: [], nodeNotes: {}, storedValues: [] });
	// This spec wires from loose column nodes it places itself: take the demo's columns out of
	// their data group (the examples group their data since 2026-12).
	s.groups = [];
	s.nodeLayout = { [`data_${TIME_ID}`]: { x: 60, y: 60 }, [`data_${ACT_ID}`]: { x: 60, y: 420 } };
	return JSON.stringify(s);
}

async function loadSession(page, url, body) {
	await page.routeWebSocket(/.*/, () => {}); // no live reload mid-test
	if (body)
		await page.route(`**${url}`, (route) =>
			route.fulfill({ contentType: 'application/json', body })
		);
	await page.goto(`/?loadFromURL=${encodeURIComponent(url)}`);
	await page.waitForFunction(
		() =>
			window.__core && window.__core.data.length >= 2 && !window.__appState.loadingState.isLoading,
		null,
		{ timeout: 60_000 }
	);
	await page.waitForTimeout(1000);
}

/** Drag a wire from one port dot to another, as a user does (pointer down, move, up). */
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
	await page.waitForTimeout(500);
}

const port = (page, nodeId, dir, name) =>
	page.locator(
		`.port-dot[data-node-id="${nodeId}"][data-port-dir="${dir}"]${name ? `[data-port-name="${name}"]` : ''}`
	);

async function openPanel(page, nodeId) {
	await page.locator(`.workflow-node-wrapper[data-node-id="${nodeId}"] .tp-title`).first().click();
	await page.locator('button[aria-label="Open control panel"]').click();
	const panel = page.locator('.control-display');
	await expect(panel.locator('.npcra-results')).toBeVisible();
	return panel;
}

const dayStart = (panel) =>
	panel.locator('.control-input', { hasText: 'Day starts at' }).locator('select');
const numberField = (panel, label) =>
	panel.locator('.control-input', { hasText: label }).locator('input');
const isCell = (panel) => panel.locator('.npcra-results tbody tr').first().locator('td').nth(1);
// IS, IV, RA, M10 and L5 of the first series, as the table shows them.
const resultRow = async (panel) =>
	(await panel.locator('.npcra-results tbody tr').first().innerText()).replace(/\s+/g, ' ').trim();
const method = (panel) => panel.locator('.method-line');

async function setNumber(panel, label, value) {
	const f = numberField(panel, label);
	await f.fill(String(value));
	await f.press('Tab');
}

async function fitsAt(page, panel, name) {
	for (const w of [250, 200]) {
		await page.evaluate((v) => (window.__appState.widthControlPanel = v), w);
		await page.waitForTimeout(300);
		await expectNoOverflow(panel);
		await shot(panel, `${name}-${w}`);
	}
	await page.evaluate(() => (window.__appState.widthControlPanel = 250));
}

test('the shipped Nonparametric RA example keeps its results; days, method text, copy, undo', async ({
	page,
	context
}) => {
	await context.grantPermissions(['clipboard-read', 'clipboard-write']);
	await loadSession(page, '/sessions/demos/demo-tp-nonparametricra.json');
	const panel = await openPanel(page, 'tableprocess_85');
	// Saved before the option: first sample, no rule, and the IS it was saved with.
	await expect(dayStart(panel)).toHaveValue('first');
	await expect(numberField(panel, 'Min valid hours per day')).toHaveValue('0');
	await expect(numberField(panel, 'Warn below this many valid days')).toHaveValue('0');
	await expect(isCell(panel)).toHaveText(/^\s*1\.000/);
	await expect(panel.locator('.days-summary')).toHaveText('Days: 14 kept, none left out.');
	await expect(method(panel)).toContainText('days start at the first sample');
	await expect(method(panel)).toContainText('averaged across the days');
	await fitsAt(page, panel, '1-demo');

	await panel.getByRole('button', { name: 'Copy the method text' }).click();
	await expect(panel.getByRole('button', { name: 'Copy the method text' })).toHaveText('Copied');
	const copied = await page.evaluate(() => navigator.clipboard.readText());
	expect(copied).toBe((await method(panel).innerText()).trim());

	// A warning level above the days kept: still computed, with a warning naming the count, the
	// recommendation and the source; undo puts it back.
	await setNumber(panel, 'Warn below this many valid days', 30);
	await expect(
		panel.locator('.warn', {
			hasText: '14 valid days, fewer than the 30 recommended. Tonon et al.'
		})
	).toBeVisible();
	await expect(isCell(panel)).toHaveText(/^\s*1\.000/);
	await expect(method(panel)).toContainText(
		'at least 2 valid days required and 30 recommended (Tonon et al. 2026)'
	);
	await fitsAt(page, panel, '1b-demo-warn-below-30');
	await page.locator('button[aria-label="Undo"]').click();
	await expect(numberField(panel, 'Warn below this many valid days')).toHaveValue('0');
	await expect(isCell(panel)).toHaveText(/^\s*1\.000/);
});

test('a new node on a recorded time column: midnight, 16 h, 7 days; change, undo, view days', async ({
	page
}) => {
	await loadSession(page, '/e2e-npcra-london.json', fixture());
	await page.locator('.np-trigger').click();
	await page.getByLabel('Search nodes').fill('Nonparametric');
	await page.locator('.np-item', { hasText: 'Nonparametric RA' }).first().click();
	const node = page.locator('.workflow-node-wrapper[data-node-id^="tableprocess_"]');
	await expect(node).toHaveCount(1);
	const nodeId = await node.getAttribute('data-node-id');
	await dragWire(page, port(page, `data_${TIME_ID}`, 'out'), port(page, nodeId, 'in', 'xIN'));
	await dragWire(page, port(page, `data_${ACT_ID}`, 'out'), port(page, nodeId, 'in', 'yIN'));
	await expect
		.poll(() => page.evaluate(() => JSON.stringify(window.__core.tableProcesses[0].args.yIN)))
		.toBe(`[${ACT_ID}]`);
	const panel = await openPanel(page, nodeId);

	await expect(dayStart(panel)).toHaveValue('midnight');
	await expect(numberField(panel, 'Min valid hours per day')).toHaveValue('16');
	await expect(numberField(panel, 'Warn below this many valid days')).toHaveValue('7');
	await expect(panel.locator('.days-summary')).toHaveText(
		'Days: 8 kept, 3 left out: 2 partial (full days only), 1 with less than 16 h of data.'
	);
	await expect(method(panel)).toContainText('days start at midnight (Europe/London)');
	await expect(method(panel)).toContainText(
		'days with at least 16 h of valid data kept (8 of 9 days); at least 2 valid days required and 7 recommended (Tonon et al. 2026)'
	);
	await expect(
		panel.locator('.warn', { hasText: 'Daylight saving began on 31 Mar 2024 in Europe/London' })
	).toBeVisible();
	await expect(isCell(panel)).toHaveText(/^\s*\d\.\d{3}/);
	const atMidnight = await resultRow(panel);
	await panel.locator('details', { hasText: 'Days table' }).locator('summary').click();
	await expect(panel.locator('.days-table').first().locator('tbody tr')).toHaveCount(11);
	await fitsAt(page, panel, '2a-new-node-midnight');
	await shot(page.locator(`.workflow-node-wrapper[data-node-id="${nodeId}"]`), '2a-new-node');

	// Noon: other days, other results.
	await dayStart(panel).selectOption('noon');
	await expect(method(panel)).toContainText('days start at noon (Europe/London)');
	await expect.poll(() => resultRow(panel)).not.toBe(atMidnight);
	await fitsAt(page, panel, '2b-new-node-noon');

	// A set time shows the time field.
	await dayStart(panel).selectOption('clock');
	const timeField = panel.locator('.control-input', { hasText: 'Start time' }).locator('input');
	await timeField.fill('06:30');
	await timeField.press('Tab');
	await expect(method(panel)).toContainText('days start at 06:30 (Europe/London)');
	await fitsAt(page, panel, '2c-new-node-0630');

	// Undo back to midnight, one step at a time.
	await page.locator('button[aria-label="Undo"]').click();
	await page.locator('button[aria-label="Undo"]').click();
	await page.locator('button[aria-label="Undo"]').click();
	await expect(dayStart(panel)).toHaveValue('midnight');
	await expect.poll(() => resultRow(panel)).toBe(atMidnight);

	// View days opens the days as a Table next to the node.
	await panel.getByRole('button', { name: 'View days' }).click();
	await expect
		.poll(() => page.evaluate(() => window.__core.plots.some((p) => p.type === 'tableplot')))
		.toBe(true);
	const table = page.locator('.workflow-node-wrapper[data-node-id^="plot_"]');
	await expect(table).toHaveCount(1);
	await expect(table).toContainText('Nonparametric RA days');
	await page.waitForTimeout(500);
	await page.screenshot({ path: path.join(SHOTS, '2d-view-days.png') });
});

test('rolling NPCRA in Moving Analysis: day settings and method text, at 250 and 200 px', async ({
	page
}) => {
	await loadSession(page, '/sessions/demos/demo-tp-movinganalysis.json');
	await page
		.locator('.workflow-node-wrapper[data-node-id="tableprocess_79"] .tp-title')
		.first()
		.click();
	await page.locator('button[aria-label="Open control panel"]').click();
	const panel = page.locator('.control-display');
	await panel
		.locator('.control-input', { hasText: 'Analysis' })
		.locator('select')
		.first()
		.selectOption('npcra');
	// A saved node: first sample, no rule, and its NPCRA settings shown (they were empty).
	await expect(numberField(panel, 'Epoch')).toHaveValue('1');
	await expect(numberField(panel, 'M window')).toHaveValue('10');
	await expect(dayStart(panel)).toHaveValue('first');
	await expect(method(panel)).toContainText('Rolling nonparametric rest-activity analysis');
	await expect(method(panel)).toContainText('days start at the first sample');
	await fitsAt(page, panel, '3a-rolling-first');
	await dayStart(panel).selectOption('midnight');
	await setNumber(panel, 'Min valid hours per day', 16);
	await expect(method(panel)).toContainText('days with at least 16 h of valid data kept');
	await fitsAt(page, panel, '3b-rolling-midnight');
});
