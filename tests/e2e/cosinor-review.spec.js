import { test, expect } from '@playwright/test';
import { readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { expectNoOverflow } from './helpers.js';

// The Cosinor and Nonparametric RA cases of the 2026-11-30 review (biology undergraduate
// persona, Top 10 items 4, 5, 7 and 8), each met as a student meets it: a record imported
// with a time column, a node added from the palette and wired on the canvas.
//
//   item 5  x and y swapped gave "Amplitude: 49091255.99" with no comment
//   item 4  a free-period fit on 1.5 days gave a period with no warning
//   item 7  acrophase and M10 / L5 onsets read like clock time and were not
//   item 8  "p-value –" with no reason, three duplicate H1 rows, an empty state that asked
//           for "valid inputs"
//
// The node card and the panel are screenshotted (E2E_SHOTS, default
// test-results/cosinor-review) and checked for overflow. Runs against a dev server
// (E2E_BASE_URL): it reads the session through `window.__core`.

test.use({ viewport: { width: 1500, height: 1000 } });

const SHOTS = process.env.E2E_SHOTS || 'test-results/cosinor-review';
mkdirSync(SHOTS, { recursive: true });
const shot = (locator, name) => locator.screenshot({ path: path.join(SHOTS, `${name}.png`) });

const TIME_ID = 696;
const ACT_ID = 697;
const GROUP_ID = 9001;

const pad = (n) => String(n).padStart(2, '0');
/** "2024-03-04 08:00:00" + `min` minutes, as the import writes a zone-less time column. */
function stamp(min) {
	const d = new Date(Date.UTC(2024, 2, 4, 8, 0, 0) + min * 60000);
	return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:00`;
}

/**
 * A record as a student has it after import: a time column from 08:00 on 4 March (10 min
 * samples, `days` long), an activity column that peaks at about 14:00 on a 24.5 h rhythm, and
 * a text column. No analysis, no plot.
 */
function fixture(days) {
	const s = JSON.parse(readFileSync('static/sessions/demos/demo-tp-cosinor.json', 'utf8'));
	const n = Math.round(days * 144);
	const mins = Array.from({ length: n }, (_, i) => i * 10);
	const act = mins.map((m) => {
		const h = m / 60;
		return Math.round(
			Math.max(0, 40 + 38 * Math.cos((2 * Math.PI * (h - 6)) / 24.5) + ((m * 7919) % 17) - 8)
		);
	});
	const x = s.data.find((c) => c.id === TIME_ID);
	const y = s.data.find((c) => c.id === ACT_ID);
	Object.assign(x, { name: 'Time', type: 'time', timeFormat: 'YYYY-MM-DD HH:mm:ss' });
	Object.assign(y, { name: 'Activity', type: 'number' });
	for (const c of [x, y]) Object.assign(c, { producerNodeId: null, producerPort: null });
	const group = { ...y, id: GROUP_ID, data: GROUP_ID, name: 'Group', type: 'category' };
	s.data = [x, y, group];
	s.rawData = {
		[TIME_ID]: mins.map(stamp),
		[ACT_ID]: act,
		[GROUP_ID]: mins.map((_, i) => (i % 2 ? 'control' : 'treated'))
	};
	Object.assign(s, { tableProcesses: [], plots: [], notes: [], nodeNotes: {}, storedValues: [] });
	// This spec wires from loose column nodes it places itself: take the demo's columns out of
	// their data group (the examples group their data since 2026-12).
	s.groups = [];
	s.nodeLayout = {
		[`data_${TIME_ID}`]: { x: 60, y: 60 },
		[`data_${ACT_ID}`]: { x: 60, y: 300 },
		[`data_${GROUP_ID}`]: { x: 60, y: 540 }
	};
	return JSON.stringify(s);
}

async function loadSession(page, days) {
	await page.routeWebSocket(/.*/, () => {}); // no live reload mid-test
	const url = `/__e2e__/cosinor-review-${days}.json`;
	await page.route(`**${url}`, (route) =>
		route.fulfill({ contentType: 'application/json', body: fixture(days) })
	);
	await page.goto(`/?loadFromURL=${encodeURIComponent(url)}`);
	await page.waitForFunction(
		() =>
			window.__core && window.__core.data.length >= 3 && !window.__appState.loadingState.isLoading,
		null,
		{ timeout: 60_000 }
	);
	await page.waitForTimeout(1000);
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
	await page.waitForTimeout(500);
}
const port = (page, nodeId, dir, name) =>
	page.locator(
		`.port-dot[data-node-id="${nodeId}"][data-port-dir="${dir}"]${name ? `[data-port-name="${name}"]` : ''}`
	);

/**
 * Add a node from the palette; returns its node id and card. Nothing is wired yet: this record
 * has one time and one number column, so the new node connects itself (U34 auto-wiring); the
 * spec takes those wires off as a user would (Delete on a focused input port) and wires by hand.
 */
async function addNode(page, name) {
	await page.locator('.np-trigger').click();
	await page.getByLabel('Search nodes').fill(name);
	await page.locator('.np-item', { hasText: name }).first().click();
	const node = page.locator('.workflow-node-wrapper[data-node-id^="tableprocess_"]');
	await expect(node).toHaveCount(1);
	// Clear of the data nodes, so their output dots can be dragged from.
	const nodeId = await node.getAttribute('data-node-id');
	await page.evaluate((id) => {
		window.__core.nodeLayout = { ...window.__core.nodeLayout, [id]: { x: 520, y: 40 } };
	}, nodeId);
	await page.waitForTimeout(400);
	for (const input of ['xIN', 'yIN']) {
		await port(page, nodeId, 'in', input).focus();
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
	return { nodeId, node };
}
/** Wire the record to the node's x and y as a user does, dot to dot. */
async function wire(page, nodeId, xId, yId) {
	await dragWire(page, port(page, `data_${xId}`, 'out'), port(page, nodeId, 'in', 'xIN'));
	await dragWire(page, port(page, `data_${yId}`, 'out'), port(page, nodeId, 'in', 'yIN'));
	await expect
		.poll(() => page.evaluate(() => JSON.stringify(window.__core.tableProcesses[0].args.yIN)))
		.toBe(`[${yId}]`);
	expect(await page.evaluate(() => window.__core.tableProcesses[0].args.xIN)).toBe(xId);
}
async function openPanel(page, nodeId) {
	await page.locator(`.workflow-node-wrapper[data-node-id="${nodeId}"] .tp-title`).first().click();
	const open = page.locator('button[aria-label="Open control panel"]');
	if (await open.count()) await open.click();
	const panel = page.locator('.control-display');
	await expect(panel).toBeVisible();
	return panel;
}
const args = (page) => page.evaluate(() => ({ ...window.__core.tableProcesses[0].args }));

/**
 * The card's metric rows: [{ name, value, title, rowH, nameCut, valueOut }]. A rhythm node's
 * metric rows sit under "Details", closed until opened (U35): a closed one is opened, so the
 * rows are there on the next poll.
 */
const metricRows = (node) =>
	node.evaluate((el) => {
		el.querySelector('button.metrics-header[aria-expanded="false"]')?.click();
		const card = el.querySelector('.tp-card') ?? el;
		const right = card.getBoundingClientRect().right;
		return [...el.querySelectorAll('.metric-row')].map((row) => {
			const name = row.querySelector('.row-name .editable-span') ?? row.querySelector('.row-name');
			const value = row.querySelector('.metric-value');
			const dot = row.querySelector('.port-dot').getBoundingClientRect();
			const v = value.getBoundingClientRect();
			return {
				name: name.textContent.trim(),
				value: value.textContent.replace(/\s+/g, ' ').trim(),
				title: value.getAttribute('title') ?? '',
				rowH: row.querySelector('.metric-strip').getBoundingClientRect().height,
				nameCut:
					name.scrollWidth > name.clientWidth + 1 || name.scrollHeight > name.clientHeight + 1,
				// The value must end before the port dot and inside the card.
				valueOut: v.right > dot.left + 0.5 || v.right > right + 0.5,
				valueOverName: v.left < (name.getBoundingClientRect().right ?? 0) - 0.5 && v.width > 0
			};
		});
	});
const row = (rows, name) => rows.find((r) => r.name === name);
/** No metric row on the card is cut, overlapped or pushed out of the card. */
function expectRowsFit(rows) {
	// On a card of the default width a name whose first words alone fill a line ("Acrophase CI
	// high ...", "M10 (most active 10 h mean)") is shortened with "…" once its row has a value,
	// whatever the reference (as before this change; the full name is in the hover title).
	// Every other name must fit, the phase rows with their reference among them.
	const known = (name) => /^Acrophase CI (low|high) \(/.test(name) || /^M\d+ \(most/.test(name);
	expect(rows.filter((r) => r.nameCut && !known(r.name)).map((r) => r.name)).toEqual([]);
	expect(rows.filter((r) => r.valueOut).map((r) => `${r.name}: ${r.value}`)).toEqual([]);
	for (const r of rows) expect(r.rowH, r.name).toBe(24);
}
// A clock row reads as a clock does, once (U35); its hover text adds the decimal hours the
// port carries: "15:01 (15.03 h)".
const CLOCK = /^\d\d:\d\d$/;
const CLOCK_TITLE = /^(\d\d):(\d\d) \((\d+\.\d\d) h\)$/;

test('item 7 and 8: a new Cosinor on a time column reports clock time and explains its dashes', async ({
	page
}) => {
	await loadSession(page, 14);
	const { nodeId, node } = await addNode(page, 'Cosinor');
	let panel = await openPanel(page, nodeId);
	// Item 8: the empty state says what to connect.
	await expect(panel).toContainText(
		'Nothing to fit yet. Connect a time column to x and the values to fit (one or more number columns) to y.'
	);
	await expect(panel).not.toContainText('Need to have valid inputs');
	await shot(panel, '1-cosinor-empty-panel');

	await wire(page, nodeId, TIME_ID, ACT_ID);
	await expect.poll(async () => (await args(page)).phaseReference).toBe('clock');
	// UX review 2026-12-18 U36: a new Cosinor on a time x fits a fixed 24 h period, so the
	// p-value and the intervals are there without finding "Use fixed period".
	expect(await args(page)).toMatchObject({
		phaseReferenceAuto: true,
		useFixedPeriod: true,
		fixedPeriod: 24,
		fixedPeriodAuto: true
	});
	// The result in words sits on top; the rows are under Details (U35).
	await expect(node.getByTestId('result-summary')).toContainText(/daily rhythm: period 24\.0 h/);
	await expect
		.poll(async () => row(await metricRows(node), 'Acrophase (clock time, h)')?.value ?? '')
		.toMatch(CLOCK);
	await expect.poll(async () => row(await metricRows(node), 'p-value')?.value ?? '–').not.toBe('–');

	const fixed = await metricRows(node);
	// Item 7: the reference is in the row's label, and the value reads as a clock does.
	const acro = row(fixed, 'Acrophase (clock time, h)');
	const [, hh, mm, dec] = CLOCK_TITLE.exec(acro.title);
	expect(acro.value).toBe(`${hh}:${mm}`);
	expect(Math.abs(Number(hh) + Number(mm) / 60 - Number(dec))).toBeLessThan(0.02);
	expect(row(fixed, 'Bathyphase (clock time, h)').value).toMatch(CLOCK);
	expect(row(fixed, 'Acrophase CI low (clock time, h)').value).toMatch(CLOCK);
	await expect(node).not.toContainText('need a fixed period');
	expectRowsFit(fixed);
	await shot(node, '2-cosinor-fixed-node');

	panel = await openPanel(page, nodeId);
	await expect(panel).toContainText(
		/H1 Acrophase \(time of peak, clock time\): \d\d:\d\d \(\d+\.\d\d h\)/
	);
	await expect(panel).toContainText(/\[CI: \d\d:\d\d to \d\d:\d\d\]/);
	await expect(panel).not.toContainText('No p-value or confidence intervals');
	await expectNoOverflow(panel);
	await shot(panel, '2-cosinor-fixed-panel');

	// Unticking "Use fixed period" is the user's choice, and the free fit explains its dashes.
	await panel.getByRole('checkbox', { name: 'Use fixed period' }).uncheck();
	await expect.poll(async () => row(await metricRows(node), 'p-value')?.value ?? '').toBe('–');
	expect(await args(page)).toMatchObject({ useFixedPeriod: false, fixedPeriodAuto: false });
	const rows = await metricRows(node);
	// The free fit finds the rhythm's own period: it peaks around 14:00 on the clock (6 h after
	// the 08:00 start). (The fixed 24 h fit above puts it later, at the 24 h phase.)
	const freeAcro = CLOCK_TITLE.exec(row(rows, 'Acrophase (clock time, h)').title);
	expect(Number(freeAcro[3])).toBeGreaterThan(11);
	expect(Number(freeAcro[3])).toBeLessThan(17);
	// Item 8: the three H1 rows only repeat the rows above with one curve; they are left out.
	expect(rows.map((r) => r.name).filter((n) => n.startsWith('H1 '))).toEqual([]);
	await expect(node).toContainText('Details (13)');
	// The sentence says no test was run, and how to get one (U35).
	await expect(node.getByTestId('result-summary')).toContainText(
		'not tested against chance (tick "Use fixed period" for a p-value)'
	);
	// ... and each dash has its reason on the card.
	for (const name of ['p-value', 'Permutation p-value', 'Amplitude CI low'])
		expect(row(rows, name).value, name).toBe('–');
	await expect(node).toContainText(
		'The p-value and CI rows show "–" because they need a fixed period: tick "Use fixed period".'
	);
	await expect(node).toContainText(
		'Permutation p-value shows "–" until you tick "Test significance (model vs chance)".'
	);
	await shot(node, '1-cosinor-free-node');
	expectRowsFit(rows);
	await expect(panel).toContainText(
		/Acrophase \(time of peak, clock time\): \d\d:\d\d \(\d+\.\d\d h\)/
	);
	await expect(panel).toContainText(
		'No p-value or confidence intervals: these need a fixed period.'
	);
	await expect(panel).toContainText('Phases are hours after midnight');
	await expectNoOverflow(panel);
	await shot(panel, '1-cosinor-free-panel');

	// Ticking it again brings the p-value and the intervals back, and the notes go.
	await panel.getByRole('checkbox', { name: 'Use fixed period' }).check();
	await expect.poll(async () => row(await metricRows(node), 'p-value')?.value ?? '–').not.toBe('–');
	await expect(node).not.toContainText('need a fixed period');
	await expect(panel).not.toContainText('No p-value or confidence intervals');

	// Choosing "Since first sample" is the user's: the label says so, the clock reading goes.
	await panel.locator('select', { hasText: 'Clock time of day' }).selectOption('start');
	await expect
		.poll(async () => row(await metricRows(node), 'Acrophase (h after start)')?.value ?? '')
		.toMatch(/^\d+(\.\d+)?$/);
	expect(await args(page)).toMatchObject({ phaseReference: 'start', phaseReferenceAuto: false });
	await expect(panel).toContainText(/H1 Acrophase \(time of peak, h after start\): \d+\.\d\d h/);
	expectRowsFit(await metricRows(node));
	await shot(node, '3-cosinor-start-node');
});

test('item 5: x and y swapped names the column and the fix', async ({ page }) => {
	await loadSession(page, 14);
	const { nodeId, node } = await addNode(page, 'Cosinor');
	await wire(page, nodeId, ACT_ID, TIME_ID);
	const panel = await openPanel(page, nodeId);
	const warning =
		'Time is a time column. Did you mean to connect it to x? Activity looks like the measurements: connect it to y.';
	await expect(panel.locator('.warn').first()).toContainText(warning);
	// Above the numbers it makes meaningless, not under them.
	const order = await panel.evaluate((el) => {
		const warn = el.querySelector('.warn').getBoundingClientRect().top;
		const out = [...el.querySelectorAll('summary')].find((s) => s.textContent.trim() === 'Output');
		return warn < out.getBoundingClientRect().top;
	});
	expect(order).toBe(true);
	// And on the card: the warning badge carries it.
	expect(await page.evaluate(() => window.__core.tableProcesses[0].warnings?.[0] ?? '')).toContain(
		warning
	);
	// A number x: phases stay in x units, no clock time.
	expect((await args(page)).phaseReference).toBe('start');
	await expectNoOverflow(panel);
	await shot(panel, '4-swapped-panel');
	await shot(node, '4-swapped-node');
});

test('item 5: a text column gives a reason and no numbers', async ({ page }) => {
	await loadSession(page, 14);
	const { nodeId, node } = await addNode(page, 'Cosinor');
	await wire(page, nodeId, TIME_ID, GROUP_ID);
	const panel = await openPanel(page, nodeId);
	await expect(panel.locator('.warn')).toHaveText([
		'Group is a text column, so there are no numbers to analyse. Connect a number column to y.'
	]);
	await expect(panel).toContainText('No cosinor could be fitted to these columns.');
	await expect(panel).not.toContainText('Amplitude:');
	await expectNoOverflow(panel);
	await shot(panel, '5-text-panel');
	await shot(node, '5-text-node');
});

test('item 4: a free period found on 1.5 days is marked as indicative', async ({ page }) => {
	await loadSession(page, 1.5);
	const { nodeId, node } = await addNode(page, 'Cosinor');
	await wire(page, nodeId, TIME_ID, ACT_ID);
	const panel = await openPanel(page, nodeId);
	// A new node on a time x fits a fixed 24 h period (U36); this is about the free fit.
	await panel.getByRole('checkbox', { name: 'Use fixed period' }).uncheck();
	const warn = panel.locator('.warn', { hasText: 'Short recording' });
	await expect(warn).toHaveCount(1);
	await expect(warn).toContainText(
		/^Short recording: 1\.5 days of data is only 1\.\d cycles of the fitted period \(2\d(\.\d)? h\)\. With fewer than 3 cycles the period should be read as indicative, not quantitative\./
	);
	// The period is still reported: the warning changes no number.
	await expect(panel).toContainText(/Period: 2\d\.\d\d\s+h/);
	await expectNoOverflow(panel);
	await shot(panel, '6-short-panel');
	await shot(node, '6-short-node');
});

test('item 7: a new Nonparametric RA on a time column gives its onsets as clock time', async ({
	page
}) => {
	await loadSession(page, 14);
	const { nodeId, node } = await addNode(page, 'Nonparametric RA');
	await wire(page, nodeId, TIME_ID, ACT_ID);
	await expect.poll(async () => (await args(page)).phaseReference).toBe('clock');
	await expect
		.poll(async () => row(await metricRows(node), 'M10 onset (clock time, h)')?.value ?? '')
		.toMatch(CLOCK);
	const rows = await metricRows(node);
	expect(row(rows, 'L5 onset (clock time, h)').value).toMatch(CLOCK);
	await shot(node, '7-npcra-node');
	expectRowsFit(rows);
	const panel = await openPanel(page, nodeId);
	// The first results table: the panel also lists the days used, in a second one.
	await expect(panel.locator('.npcra-results thead').first()).toContainText(
		'M10 onset (clock time)'
	);
	await expect(panel.locator('.npcra-results tbody tr').first()).toContainText(
		/\d\d:\d\d \(\d+\.\d h\)/
	);
	await expectNoOverflow(panel);
	await shot(panel, '7-npcra-panel');
});
