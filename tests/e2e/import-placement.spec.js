import { test, expect } from '@playwright/test';
import { openApp, startBlankCanvas, isThirdPartyNoise } from './helpers.js';

// Every new canvas node (an imported table, a palette plot, analysis or transform) is placed
// by one rule (canvasPlacement.js): it never overlaps another node; with nothing in the way it
// lands in the middle of the canvas view, at the current pan and zoom; otherwise it goes to
// the right of the node it follows (a data source: below the one already there), and the view
// pans when no free slot is on screen. See also node-placement.spec.js.

const FLOW_GAP = 80;
const STACK_GAP = 24;

function csv(columns, rows = 48) {
	const head = ['DateTime', ...columns];
	const out = [head.join(',')];
	const t0 = Date.UTC(2024, 0, 1);
	for (let i = 0; i < rows; i++) {
		const t = new Date(t0 + i * 30 * 60000).toISOString().replace('T', ' ').slice(0, 19);
		out.push([t, ...columns.map((_, j) => (i * (j + 3)) % 17)].join(','));
	}
	return Buffer.from(out.join('\n'));
}

const FILES = {
	first: csv(['Activity', 'Light']),
	second: csv(['Temp', 'Steps', 'Wheel']),
	third: csv(['Heart']),
	partA: csv(['Activity']),
	partB: csv(['Activity'])
};
const file = (name) => ({ name: `${name}.csv`, mimeType: 'text/csv', buffer: FILES[name] });

/** Ids of the canvas nodes on screen now. */
function nodeIds(page) {
	return page.evaluate(() =>
		[...document.querySelectorAll('.workflow-node-wrapper')].map((el) => el.dataset.nodeId)
	);
}

/** Run `add`, then return the ids of the nodes it created. */
async function added(page, add, count = 1) {
	const before = await nodeIds(page);
	await add();
	await expect(page.locator('.workflow-node-wrapper')).toHaveCount(before.length + count, {
		timeout: 30000
	});
	// The placement pass (by drawn size) runs a tick after the node renders, and a pan to
	// show the node takes 220 ms.
	await page.waitForTimeout(450);
	return (await nodeIds(page)).filter((id) => !before.includes(id));
}

async function importFiles(page, names, { fromStart = false } = {}) {
	return added(page, async () => {
		if (fromStart) {
			await page.locator('button.primary-card', { hasText: 'Import data' }).click();
		} else {
			// The canvas palette's Import entry.
			await page.getByTestId('palette-trigger').click();
			await page.getByTestId('palette-item-import-file').click();
		}
		await page.locator('#fileInput').setInputFiles(names.map(file));
		await expect(page.locator('#confirmImport')).toBeVisible({ timeout: 30000 });
		await page.locator('#confirmImport').click();
		await expect(page.locator('dialog[open]')).toHaveCount(0, { timeout: 30000 });
	});
}

function pick(page, type) {
	return added(page, async () => {
		await page.getByTestId('palette-trigger').click();
		await page.getByTestId(`palette-item-${type}`).click();
	});
}

/** A canvas node's on-screen box and centre. */
async function nodeBox(page, id) {
	const r = await page.locator(`.workflow-node-wrapper[data-node-id="${id}"]`).boundingBox();
	return { ...r, cx: r.x + r.width / 2, cy: r.y + r.height / 2 };
}

/** The canvas element's box, its centre, and the zoom (screen px per canvas px). */
async function view(page) {
	const r = await page.locator('.canvas-viewport').boundingBox();
	const z = await page.evaluate(
		() =>
			Number(
				/scale\(([\d.]+)\)/.exec(
					document.querySelector('.canvas-viewport > .canvas-inner')?.style.transform ?? ''
				)?.[1]
			) || null
	);
	return { ...r, cx: r.x + r.width / 2, cy: r.y + r.height / 2, z };
}

function fullyVisible(v, b) {
	return (
		b.x >= v.x && b.y >= v.y && b.x + b.width <= v.x + v.width && b.y + b.height <= v.y + v.height
	);
}

/** Drag the empty canvas by (dx, dy) screen px, from near its top right corner. */
async function pan(page, dx, dy) {
	const v = await view(page);
	await page.mouse.move(v.x + v.width - 60, v.y + 60);
	await page.mouse.down();
	await page.mouse.move(v.x + v.width - 60 + dx, v.y + 60 + dy, { steps: 10 });
	await page.mouse.up();
}

/** Ctrl+wheel (a pinch) at the view centre: `ticks` > 0 zooms out, < 0 in. */
async function zoom(page, ticks) {
	const v = await view(page);
	await page.mouse.move(v.cx, v.cy);
	await page.keyboard.down('Control');
	for (let i = 0; i < Math.abs(ticks); i++) {
		await page.mouse.wheel(0, ticks > 0 ? 100 : -100);
		await page.waitForTimeout(40);
	}
	await page.keyboard.up('Control');
	await page.waitForTimeout(200);
}

/** The node is centred on the view (1 px slack). */
function expectCentred(v, b) {
	expect(Math.abs(b.cx - v.cx), `x centre ${b.cx} vs ${v.cx}`).toBeLessThanOrEqual(1);
	expect(Math.abs(b.cy - v.cy), `y centre ${b.cy} vs ${v.cy}`).toBeLessThanOrEqual(1);
}

/** No two of the boxes overlap. */
function expectNoOverlap(boxes) {
	for (let i = 0; i < boxes.length; i++) {
		for (let j = i + 1; j < boxes.length; j++) {
			const [a, b] = [boxes[i], boxes[j]];
			const over =
				a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
			expect(over, `node ${i} over node ${j}`).toBe(false);
		}
	}
}

test.describe('where new nodes land on the canvas', () => {
	test.beforeEach(async ({ page }) => {
		await page.setViewportSize({ width: 1440, height: 900 });
		const errors = [];
		page.on('console', (m) => {
			if (m.type() === 'error' && !isThirdPartyNoise(m)) errors.push(m.text());
		});
		page.on('pageerror', (e) => errors.push(String(e)));
		page.errors = errors;
	});

	test('imports one after another stack below the first, then start a new column', async ({
		page
	}) => {
		await openApp(page);
		const [first] = await importFiles(page, ['first'], { fromStart: true });
		const v = await view(page);
		const firstBox = await nodeBox(page, first);
		expectCentred(v, firstBox);
		const [second] = await importFiles(page, ['second']);
		const [third] = await importFiles(page, ['third']);
		const b2 = await nodeBox(page, second);
		const b3 = await nodeBox(page, third);
		// The second sits under the first, one gap below. Under that there is no room on
		// screen, so the third starts the next column, level with the first.
		expect(Math.abs(b2.x - firstBox.x)).toBeLessThanOrEqual(1);
		expect(Math.abs(b2.y - (firstBox.y + firstBox.height + STACK_GAP))).toBeLessThanOrEqual(1);
		expect(Math.abs(b3.x - (firstBox.x + firstBox.width + FLOW_GAP))).toBeLessThanOrEqual(1);
		expect(Math.abs(b3.y - firstBox.y)).toBeLessThanOrEqual(1);
		// The first import stays where it landed; all three are on screen.
		expect(await nodeBox(page, first)).toEqual(firstBox);
		expectNoOverlap([firstBox, b2, b3]);
		for (const id of [first, second, third]) {
			expect(fullyVisible(v, await nodeBox(page, id)), id).toBe(true);
		}
		expect(page.errors).toEqual([]);
	});

	test('several files imported in one go land below an earlier import', async ({ page }) => {
		await openApp(page);
		const [first] = await importFiles(page, ['first'], { fromStart: true });
		const [both] = await importFiles(page, ['partA', 'partB']);
		const v = await view(page);
		const a = await nodeBox(page, first);
		const b = await nodeBox(page, both);
		expect(Math.abs(b.x - a.x)).toBeLessThanOrEqual(1);
		expect(Math.abs(b.y - (a.y + a.height + STACK_GAP))).toBeLessThanOrEqual(1);
		expect(fullyVisible(v, a) && fullyVisible(v, b)).toBe(true);
		expect(page.errors).toEqual([]);
	});

	test('after a pan and a zoom out, adds start from the new view centre and flow to the right', async ({
		page
	}) => {
		await openApp(page);
		const [first] = await importFiles(page, ['first'], { fromStart: true });
		await pan(page, -500, 300);
		await zoom(page, 3);
		const v = await view(page);
		expect(v.z).toBeLessThan(1);
		// The first table is no longer at the view centre, so the next import takes it exactly.
		expect(fullyVisible(v, await nodeBox(page, first))).toBe(true);
		const [imported] = await importFiles(page, ['second']);
		expectCentred(v, await nodeBox(page, imported));
		// Nothing is selected: the plot goes to the right of the table in the middle.
		const [plot] = await pick(page, 'scatterplot');
		const table = await nodeBox(page, imported);
		const plotBox = await nodeBox(page, plot);
		expect(Math.abs(plotBox.x - (table.x + table.width + FLOW_GAP * v.z))).toBeLessThanOrEqual(1);
		expect(Math.abs(plotBox.y - table.y)).toBeLessThanOrEqual(1);
		// The plot is selected and feeds nothing, so the analysis goes in its column (below it,
		// or in the next column when that is off screen); the transform then follows the
		// analysis, to its right.
		const [analysis] = await pick(page, 'Cosinor');
		const [transform] = await pick(page, 'Add');
		const ids = [first, imported, plot, analysis, transform];
		const boxes = [];
		for (const id of ids) boxes.push(await nodeBox(page, id));
		expectNoOverlap(boxes);
		const now = await view(page);
		const a = boxes[3];
		const t = boxes[4];
		expect(a.x).toBeGreaterThanOrEqual(boxes[2].x - 1);
		expect(t.x).toBeGreaterThanOrEqual(a.x + a.width);
		// The node added last is on screen (the view pans to it when it has to).
		expect(t.x).toBeGreaterThanOrEqual(now.x);
		expect(t.y).toBeGreaterThanOrEqual(now.y);
		expect(t.x + t.width).toBeLessThanOrEqual(now.x + now.width + 0.5);
		expect(t.y + t.height).toBeLessThanOrEqual(now.y + now.height + 0.5);
		expect(page.errors).toEqual([]);
	});

	test('a node added after a source lands to its right, top aligned, whatever its size', async ({
		page
	}) => {
		// Simulate Data (a source with no inputs) then Cosinor, much taller: the second goes
		// to the right of the first, their tops level, so the wire runs left to right.
		await startBlankCanvas(page);
		const v = await view(page);
		const [source] = await pick(page, 'SimulatedData');
		const first = await nodeBox(page, source);
		expectCentred(v, first);
		const [analysis] = await pick(page, 'Cosinor');
		const second = await nodeBox(page, analysis);
		expect(second.height).toBeGreaterThan(first.height);
		expect(Math.abs(second.x - (first.x + first.width + FLOW_GAP))).toBeLessThanOrEqual(1);
		expect(Math.abs(second.y - first.y)).toBeLessThanOrEqual(1);
		// The first stays where it landed.
		expect(await nodeBox(page, source)).toEqual(first);
		expect(page.errors).toEqual([]);
	});

	test('zoomed in, a node taller than the view keeps its header on screen', async ({ page }) => {
		await openApp(page);
		const [table] = await importFiles(page, ['first'], { fromStart: true });
		// Zoomed in far enough that the new Cosinor (wired to the table by itself, U34, so it
		// shows its result sentence with Details closed) is still taller than the view.
		await zoom(page, -8);
		const v = await view(page);
		expect(v.z).toBeGreaterThan(1.5);
		const [analysis] = await pick(page, 'Cosinor');
		const b = await nodeBox(page, analysis);
		const t = await nodeBox(page, table);
		// Taller than the view. It is beside the table, and its top left corner (its header
		// and input dots) is on screen: the view panned to show it.
		expect(b.height).toBeGreaterThan(v.height);
		expect(b.x).toBeGreaterThanOrEqual(t.x + t.width);
		expect(b.x).toBeGreaterThanOrEqual(v.x);
		expect(b.y).toBeGreaterThanOrEqual(v.y);
		expect(b.x + b.width).toBeLessThanOrEqual(v.x + v.width + 0.5);
		expect(b.y + 100).toBeLessThan(v.y + v.height);
		expect(page.errors).toEqual([]);
	});

	test('a paste keeps the copied layout and lands as one block, in the middle of the view when it is free', async ({
		page
	}) => {
		await startBlankCanvas(page);
		const [note] = await pick(page, 'note');
		await pan(page, -450, 0);
		const [plot] = await pick(page, 'scatterplot');
		const a = await nodeBox(page, note);
		const b = await nodeBox(page, plot);
		// Select both by their headers, copy, move the view, paste.
		await page.mouse.click(a.cx, a.y + 7);
		await page.keyboard.down('Shift');
		await page.mouse.click(b.cx, b.y + 7);
		await page.keyboard.up('Shift');
		await page.keyboard.press('ControlOrMeta+c');
		// Far enough that the middle of the view is clear of the two originals.
		await pan(page, -300, 450);
		const pasted = await added(page, () => page.keyboard.press('ControlOrMeta+v'), 2);
		const boxes = await Promise.all(pasted.map((id) => nodeBox(page, id)));
		const [pa, pb] = boxes[0].width === a.width ? boxes : [boxes[1], boxes[0]];
		expect(pb.x - pa.x).toBeCloseTo(b.x - a.x, 0);
		expect(pb.y - pa.y).toBeCloseTo(b.y - a.y, 0);
		const v = await view(page);
		const x0 = Math.min(pa.x, pb.x);
		const x1 = Math.max(pa.x + pa.width, pb.x + pb.width);
		const y0 = Math.min(pa.y, pb.y);
		const y1 = Math.max(pa.y + pa.height, pb.y + pb.height);
		expect(Math.abs((x0 + x1) / 2 - v.cx)).toBeLessThanOrEqual(1);
		expect(Math.abs((y0 + y1) / 2 - v.cy)).toBeLessThanOrEqual(1);
		// Pasted again without moving: the middle is taken now, so the block lands beside
		// it, still in its copied layout, and no node sits on another.
		const again = await added(page, () => page.keyboard.press('ControlOrMeta+v'), 2);
		const all = [];
		for (const id of [note, plot, ...pasted, ...again]) all.push(await nodeBox(page, id));
		expectNoOverlap(all);
		const [qa, qb] = all[4].width === a.width ? [all[4], all[5]] : [all[5], all[4]];
		expect(qb.x - qa.x).toBeCloseTo(b.x - a.x, 0);
		expect(qb.y - qa.y).toBeCloseTo(b.y - a.y, 0);
		expect(page.errors).toEqual([]);
	});

	test('uncombining a composite puts its nodes back where they were, not at the view centre', async ({
		page
	}) => {
		await startBlankCanvas(page);
		const [first] = await pick(page, 'Cosinor');
		await pan(page, -450, 0);
		const [second] = await pick(page, 'Cosinor');
		const a = await nodeBox(page, first);
		const b = await nodeBox(page, second);
		await page.mouse.click(a.cx, a.y + 8);
		await page.keyboard.down('Shift');
		await page.mouse.click(b.cx, b.y + 8);
		await page.keyboard.up('Shift');
		await page.keyboard.press('ControlOrMeta+g');
		await expect(page.locator('.workflow-node-wrapper')).toHaveCount(1);
		await page.keyboard.press('ControlOrMeta+Shift+g');
		await expect(page.locator('.workflow-node-wrapper')).toHaveCount(2);
		await page.waitForTimeout(300);
		for (const [id, was] of [
			[first, a],
			[second, b]
		]) {
			const now = await nodeBox(page, id);
			expect([now.x, now.y], id).toEqual([was.x, was.y]);
		}
		expect(page.errors).toEqual([]);
	});

	test('uncombining never stacks a member on a node added while it was combined', async ({
		page
	}) => {
		await startBlankCanvas(page);
		const [first] = await pick(page, 'Cosinor');
		const [second] = await pick(page, 'Cosinor');
		const a = await nodeBox(page, first);
		const b = await nodeBox(page, second);
		await page.mouse.click(a.cx, a.y + 8);
		await page.keyboard.down('Shift');
		await page.mouse.click(b.cx, b.y + 8);
		await page.keyboard.up('Shift');
		await page.keyboard.press('ControlOrMeta+g');
		await expect(page.locator('.workflow-node-wrapper')).toHaveCount(1);
		// Added beside the small composite box, where the members' own boxes were.
		const [later] = await pick(page, 'Cosinor');
		const composite = await page
			.locator('.workflow-node-wrapper[data-node-id^="composite_"]')
			.getAttribute('data-node-id');
		const c = await nodeBox(page, composite);
		await page.mouse.click(c.cx, c.y + 8);
		await page.keyboard.press('ControlOrMeta+Shift+g');
		await expect(page.locator('.workflow-node-wrapper')).toHaveCount(3);
		await page.waitForTimeout(400);
		const all = [];
		for (const id of [first, second, later]) all.push(await nodeBox(page, id));
		expectNoOverlap(all);
		expect(page.errors).toEqual([]);
	});
});
