import { test, expect } from '@playwright/test';
import { openApp, isThirdPartyNoise } from './helpers.js';

// Where a new node lands (canvasPlacement.js), as a user meets it: after an import, a node
// from the + menu used to land on the data node (the view centre, 24 px off), covering its
// output dots, so the first wire of the Getting started tour could not be drawn (review
// 2026-11-30). Now a new node never overlaps another, goes to the right of the node it
// follows, and stays on screen. Also here: the tour runs end to end with real drags, an
// example fits the window when it opens, and the "New here?" callout never stays over a node.

const SIZES = [
	{ width: 1440, height: 900 },
	{ width: 1280, height: 720 }
];

function csv(rows = 600) {
	const out = ['Time,Activity'];
	const t0 = Date.UTC(2024, 2, 4, 8);
	for (let i = 0; i < rows; i++) {
		const t = new Date(t0 + i * 10 * 60000).toISOString().replace('T', ' ').slice(0, 19);
		out.push(`${t},${Math.round(20 + 15 * Math.sin((i / 144) * 2 * Math.PI))}`);
	}
	return Buffer.from(out.join('\n'));
}

/** Every canvas node's on-screen box. */
function nodeBoxes(page) {
	return page.evaluate(() =>
		[...document.querySelectorAll('.workflow-node-wrapper')].map((el) => {
			const r = el.getBoundingClientRect();
			return { id: el.dataset.nodeId, x: r.x, y: r.y, w: r.width, h: r.height };
		})
	);
}

/** Pairs of nodes whose boxes overlap (empty when the canvas is clean). */
function overlapping(boxes) {
	const out = [];
	for (let i = 0; i < boxes.length; i++) {
		for (let j = i + 1; j < boxes.length; j++) {
			const [a, b] = [boxes[i], boxes[j]];
			if (a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y) {
				out.push(`${a.id} over ${b.id}`);
			}
		}
	}
	return out;
}

/**
 * The output dots of `nodeId` that are on screen, each with whether a press at its centre
 * lands on it (elementFromPoint): a dot under another node is not wirable.
 */
function outputDots(page, nodeId) {
	return page.evaluate((id) => {
		const dots = [
			...document.querySelectorAll(`[data-port-dir="out"][data-node-id="${CSS.escape(id)}"]`)
		];
		return dots.map((d) => {
			const r = d.getBoundingClientRect();
			const cx = r.x + r.width / 2;
			const cy = r.y + r.height / 2;
			const hit = document.elementFromPoint(cx, cy);
			return { port: d.dataset.portName, cx, cy, hit: !!hit && (hit === d || d.contains(hit)) };
		});
	}, nodeId);
}

async function waitForNodes(page, count) {
	await expect(page.locator('.workflow-node-wrapper')).toHaveCount(count, { timeout: 30000 });
	// Placement runs a tick after the node renders; a pan to reveal it takes 220 ms.
	await page.waitForTimeout(450);
}

async function importCsv(page) {
	await page.locator('button.primary-card', { hasText: 'Import data' }).click();
	await page
		.locator('#fileInput')
		.setInputFiles({ name: 'my_mouse.csv', mimeType: 'text/csv', buffer: csv() });
	await page.locator('#confirmImport').click({ timeout: 30000 });
	await expect(page.locator('dialog[open]')).toHaveCount(0, { timeout: 30000 });
	await waitForNodes(page, 1);
}

async function pick(page, type) {
	const before = await page.locator('.workflow-node-wrapper').count();
	await page.getByTestId('palette-trigger').click();
	await page.getByTestId(`palette-item-${type}`).click();
	await waitForNodes(page, before + 1);
}

/** The canvas element's on-screen box. */
const canvasBox = (page) => page.locator('.canvas-viewport').boundingBox();

/** Drag with the mouse from one point to another, as a user wires or moves things. */
async function drag(page, from, to) {
	await page.mouse.move(from.x, from.y);
	await page.mouse.down();
	await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 8 });
	await page.mouse.move(to.x, to.y, { steps: 8 });
	await page.mouse.up();
}

async function centreOf(locator) {
	const r = await locator.boundingBox();
	return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}

test.beforeEach(async ({ page }) => {
	await page.routeWebSocket(/.*/, () => {}); // no live reload mid-test
	const errors = [];
	page.on('console', (m) => {
		if (m.type() === 'error' && !isThirdPartyNoise(m)) errors.push(m.text());
	});
	page.on('pageerror', (e) => errors.push(String(e)));
	page.errors = errors;
});

for (const size of SIZES) {
	test.describe(`at ${size.width}x${size.height}`, () => {
		test.beforeEach(async ({ page }) => {
			await page.setViewportSize(size);
		});

		test('six different nodes added after an import never overlap, and the data dots stay wirable', async ({
			page
		}) => {
			await openApp(page);
			await importCsv(page);
			const [data] = await nodeBoxes(page);
			const types = ['actogram', 'Cosinor', 'scatterplot', 'BinnedData', 'Add', 'note'];
			for (const type of types) {
				const had = (await nodeBoxes(page)).map((b) => b.id);
				await pick(page, type);
				const boxes = await nodeBoxes(page);
				expect(overlapping(boxes), `after adding ${type}`).toEqual([]);
				// The node just added is on screen: its top left corner, and so its header.
				const view = await canvasBox(page);
				const mine = boxes.find((b) => !had.includes(b.id));
				expect(mine.x, `${type} left edge on screen`).toBeGreaterThanOrEqual(view.x);
				expect(mine.y, `${type} top edge on screen`).toBeGreaterThanOrEqual(view.y);
				expect(mine.x + mine.w, `${type} right edge on screen`).toBeLessThanOrEqual(
					view.x + view.width + 0.5
				);
				expect(mine.y + 100, `${type} header on screen`).toBeLessThanOrEqual(view.y + view.height);
			}
			// The first add went to the right of the data node, top aligned: the wire will run
			// left to right. (Read before any pan: compare with the data node as it is now.)
			const boxes = await nodeBoxes(page);
			const dataNow = boxes.find((b) => b.id === data.id);
			const actogram = boxes.find((b) => b.id.startsWith('plot_'));
			expect(actogram.x).toBeGreaterThan(dataNow.x + dataNow.w);
			expect(Math.abs(actogram.y - dataNow.y)).toBeLessThanOrEqual(1);
			// Both output dots of the data node can be pressed when they are on screen. At
			// 1280x720 the later adds pan the view right (the next free slot is off screen), so
			// the data node may have scrolled out at the left: its dots are then under the rail,
			// which is not what this checks. No node covers them either way (overlapping, above).
			const view = await canvasBox(page);
			const dots = (await outputDots(page, data.id)).filter(
				(d) =>
					d.cx > view.x &&
					d.cx < view.x + view.width &&
					d.cy > view.y &&
					d.cy < view.y + view.height
			);
			if (dataNow.y > view.y && dataNow.x + dataNow.w > view.x) {
				expect(dots.length).toBeGreaterThanOrEqual(2);
			}
			expect(dots.filter((d) => !d.hit)).toEqual([]);
			expect(page.errors).toEqual([]);
		});

		test('the first node after an import can be wired by dragging, and the wire runs left to right', async ({
			page
		}) => {
			await openApp(page);
			await importCsv(page);
			await pick(page, 'actogram');
			const [data] = (await nodeBoxes(page)).filter((b) => b.id.startsWith('group_'));
			const dots = await outputDots(page, data.id);
			expect(dots.length).toBe(2);
			expect(dots.every((d) => d.hit)).toBe(true);
			const x = page.locator('[data-port-dir="in"][data-port-name="x1"]');
			const y = page.locator('[data-port-dir="in"][data-port-name="ys1"]');
			await drag(page, { x: dots[0].cx, y: dots[0].cy }, await centreOf(x));
			await drag(page, { x: dots[1].cx, y: dots[1].cy }, await centreOf(y));
			const wired = await page.evaluate(() => {
				const d = window.__core.plots[0].plot.data[0];
				return { x: d.x.refId, y: d.y.refId };
			});
			expect(wired.x).toBeGreaterThanOrEqual(0);
			expect(wired.y).toBeGreaterThanOrEqual(0);
			// The source dot is left of the target dot: the wire is drawn left to right.
			expect(dots[0].cx).toBeLessThan((await centreOf(x)).x);
			await page.waitForTimeout(600);
			expect(overlapping(await nodeBoxes(page))).toEqual([]);
			expect(page.errors).toEqual([]);
		});

		test('undo and redo of adds put every node back exactly, one step per add', async ({
			page
		}) => {
			await openApp(page);
			await importCsv(page);
			await pick(page, 'actogram');
			await pick(page, 'Cosinor');
			await pick(page, 'scatterplot');
			const pos = (boxes) => boxes.map((b) => [b.id, Math.round(b.x), Math.round(b.y)]);
			const three = pos(await nodeBoxes(page));
			await page.getByTestId('nav-undo').click();
			await waitForNodes(page, 3);
			const two = pos(await nodeBoxes(page));
			// The nodes that stay do not move when the add is undone.
			expect(two).toEqual(three.filter(([id]) => two.some(([kept]) => kept === id)));
			await page.getByTestId('nav-undo').click();
			await waitForNodes(page, 2);
			await page.getByTestId('nav-redo').click();
			await waitForNodes(page, 3);
			expect(pos(await nodeBoxes(page))).toEqual(two);
			await page.getByTestId('nav-redo').click();
			await waitForNodes(page, 4);
			expect(pos(await nodeBoxes(page))).toEqual(three);
			// Nothing else was recorded by the placement: two undos take both adds away again.
			await page.getByTestId('nav-undo').click();
			await page.getByTestId('nav-undo').click();
			await waitForNodes(page, 2);
			expect(page.errors).toEqual([]);
		});

		test('a plot that grows once it is wired moves the node below it out of the way', async ({
			page
		}) => {
			await openApp(page);
			await importCsv(page);
			await pick(page, 'actogram');
			// The file's one time and one number column leave no choice, so the actogram wired
			// itself (U34). Take those wires off, as a user does (Delete on a focused input), so
			// it starts small and grows when it is wired by hand below.
			for (const input of ['x1', 'ys1']) {
				await page.locator(`[data-port-dir="in"][data-port-name="${input}"]`).focus();
				await page.keyboard.press('Delete');
			}
			await expect(page.locator('path.edge-line:not(.reference)')).toHaveCount(0);
			await page.waitForTimeout(600);
			// Select the data node again, so the next node also follows it: it takes the next
			// free slot in the same column, below the actogram.
			const data = (await nodeBoxes(page)).find((b) => b.id.startsWith('group_'));
			await page.mouse.click(data.x + 90, data.y + 12);
			await pick(page, 'Add');
			let boxes = await nodeBoxes(page);
			const actogram = boxes.find((b) => b.id.startsWith('plot_'));
			const below = boxes.find((b) => b.id.startsWith('process_'));
			expect(Math.abs(below.x - actogram.x)).toBeLessThanOrEqual(1);
			expect(below.y).toBeGreaterThan(actogram.y + actogram.h);
			const dots = await outputDots(page, data.id);
			await drag(
				page,
				{ x: dots[0].cx, y: dots[0].cy },
				await centreOf(page.locator('[data-port-dir="in"][data-port-name="x1"]'))
			);
			await drag(
				page,
				{ x: dots[1].cx, y: dots[1].cy },
				await centreOf(page.locator('[data-port-dir="in"][data-port-name="ys1"]'))
			);
			await page.waitForTimeout(1200);
			boxes = await nodeBoxes(page);
			const grown = boxes.find((b) => b.id.startsWith('plot_'));
			expect(grown.h).toBeGreaterThan(actogram.h);
			expect(overlapping(boxes)).toEqual([]);
			expect(page.errors).toEqual([]);
		});

		test('the Getting started tour runs end to end with real drags', async ({ page }) => {
			await openApp(page);
			await page.locator('.tour-cta').click();
			await page.getByTestId('tour-item-getting-started').click();
			const title = page.locator('.tour-title');
			const next = page.getByTestId('tour-next');
			await expect(title).toHaveText(/Welcome/);
			await next.click();
			await expect(title).toHaveText('Add some data');
			await page.getByTestId('palette-trigger').click();
			await page.getByTestId('palette-item-import-file').click();
			await expect(title).toHaveText('Use a built-in example');
			await page.locator('.tab-btn', { hasText: /^\s*Examples\s*$/ }).click();
			await expect(title).toHaveText('Pick a rhythm to plot');
			await page.locator('.example-item', { hasText: /Free-running period/i }).click();
			await expect(title).toHaveText('Add an actogram', { timeout: 30000 });
			await page.getByTestId('palette-trigger').click();
			await page.getByTestId('palette-item-actogram').click();
			await expect(title).toHaveText('Connect data: the x axis');
			await waitForNodes(page, 2);
			await page.waitForTimeout(900); // the card glides to its place

			// The step names the row as it is on the node, and both dots can be pressed.
			await expect(page.locator('.tour-body')).toContainText('hour row');
			await expect(page.locator('.tour-body')).not.toContainText('time column');
			const boxes = await nodeBoxes(page);
			expect(overlapping(boxes)).toEqual([]);
			const data = boxes.find((b) => b.id.startsWith('group_'));
			const plot = boxes.find((b) => b.id.startsWith('plot_'));
			const dots = await outputDots(page, data.id);
			expect(dots.length).toBe(2);
			expect(dots.every((d) => d.hit)).toBe(true);
			const xDot = page.locator('[data-port-dir="in"][data-port-name="x1"]');
			const yDot = page.locator('[data-port-dir="in"][data-port-name="ys1"]');
			const hits = (loc) =>
				loc.evaluate((d) => {
					const r = d.getBoundingClientRect();
					const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
					return !!hit && (hit === d || d.contains(hit));
				});
			expect(await hits(xDot)).toBe(true);
			// The card covers neither node, so neither dot nor the path between them.
			const card = await page.locator('.tour-tooltip').boundingBox();
			for (const b of [data, plot]) {
				const clear =
					card.x >= b.x + b.w ||
					card.x + card.width <= b.x ||
					card.y >= b.y + b.h ||
					card.y + card.height <= b.y;
				expect(clear, `tour card clear of ${b.id}`).toBe(true);
			}
			// The rings the tour draws sit on the real dots.
			const rings = await page.evaluate(() =>
				[...document.querySelectorAll('.tour-wire-ring')].map((c) => ({
					cx: Number(c.getAttribute('cx')),
					cy: Number(c.getAttribute('cy'))
				}))
			);
			expect(rings.length).toBe(2);
			expect(Math.abs(rings[0].cx - dots[0].cx)).toBeLessThanOrEqual(1);
			expect(Math.abs(rings[0].cy - dots[0].cy)).toBeLessThanOrEqual(1);

			await drag(page, { x: dots[0].cx, y: dots[0].cy }, await centreOf(xDot));
			await expect(title).toHaveText('Connect data: the y axis');
			await expect(page.locator('.tour-body')).toContainText('activity row');
			const dots2 = await outputDots(page, data.id);
			await drag(page, { x: dots2[1].cx, y: dots2[1].cy }, await centreOf(yDot));
			await expect(title).toHaveText('Find everything here');
			await next.click();
			await expect(title).toHaveText('The Workspace');
			await next.click();
			await expect(title).toHaveText('Open the control panel');
			await page.locator('.open-control-panel-icon-container').click();
			await expect(title).toHaveText('Style it: resize');
			const width = page
				.locator('.control-display .control-input-horizontal', { hasText: 'Width (px)' })
				.locator('input')
				.first();
			await width.fill('520');
			await width.press('Enter');
			await expect(title).toHaveText('Read the result, then save');
			await expect(page.locator('.tour-ring')).toBeVisible();
			await next.click();
			await expect(title).toHaveText(/You did it/);
			await next.click();
			await expect(page.locator('.tour-tooltip')).toHaveCount(0);
			// The tour is over and the "New here?" callout is not left on the screen.
			await page.waitForTimeout(800);
			await expect(page.getByTestId('help-callout')).toHaveCount(0);
			expect(page.errors).toEqual([]);
		});
	});
}

test.describe('opening an example', () => {
	// Since U38 (2026-12) an example opens READABLE, not fitted whole: at 0.8 zoom or more, on
	// the start of the workflow (opening-zoom.spec.js). This one used to be fitted into the
	// window; now its data source and first nodes are in view and the rest is a pan away.
	test('at 1280x720 the workflow opens readable on its start, clear of the "New here?" callout', async ({
		page
	}) => {
		await page.setViewportSize({ width: 1280, height: 720 });
		await openApp(page);
		await page
			.locator('.start-inner button.example-open', { hasText: /Free-running period/i })
			.first()
			.click();
		await expect(page.locator('[aria-labelledby="start-heading"]')).toHaveCount(0, {
			timeout: 30000
		});
		await expect(page.locator('.workflow-node-wrapper').first()).toBeVisible({ timeout: 30000 });
		// Nodes arrive over several frames; the view follows the settle pass.
		const inView = (b, view) =>
			b.x >= view.x &&
			b.y >= view.y &&
			b.x + b.w <= view.x + view.width &&
			b.y + b.h <= view.y + view.height;
		await expect
			.poll(
				async () => {
					const view = await canvasBox(page);
					const boxes = await nodeBoxes(page);
					const source = boxes.find((b) => /^group_/.test(b.id));
					return boxes.length > 3 && !!source && inView(source, view);
				},
				{ timeout: 20000 }
			)
			.toBe(true);
		const zoom = await page
			.locator('.canvas-viewport > .canvas-inner')
			.evaluate((el) => +(/scale\(([\d.]+)\)/.exec(el.style.transform)?.[1] ?? 1));
		expect(zoom).toBeGreaterThanOrEqual(0.8);
		const boxes = await nodeBoxes(page);
		expect(overlapping(boxes)).toEqual([]);
		// A first-time user gets the callout; it covers no node.
		const callout = page.getByTestId('help-callout');
		await expect(callout).toBeVisible();
		const c = await callout.boundingBox();
		const covered = boxes.filter(
			(b) => b.x < c.x + c.width && b.x + b.w > c.x && b.y < c.y + c.height && b.y + b.h > c.y
		);
		expect(covered.map((b) => b.id)).toEqual([]);
		// A press on the canvas (the user starts working) hides it for good.
		const view = await canvasBox(page);
		await page.mouse.click(view.x + view.width - 200, view.y + 8);
		await expect(callout).toHaveCount(0);
		expect(page.errors).toEqual([]);
	});

	test('a session saved with its own pan or zoom opens as saved, not refitted', async ({
		page
	}) => {
		await page.setViewportSize({ width: 1280, height: 720 });
		const res = await page.request.get('/sessions/demos/demo-workflow-free-running.json');
		const session = await res.json();
		session.appState.workflowViewport = { x: -120, y: -200, z: 1 };
		const url = '/__e2e__/own-viewport.json';
		await page.route(`**${url}`, (route) =>
			route.fulfill({ contentType: 'application/json', body: JSON.stringify(session) })
		);
		await page.goto(`/?loadFromURL=${encodeURIComponent(url)}`);
		await expect(page.locator('.workflow-node-wrapper').first()).toBeVisible({ timeout: 30000 });
		await page.waitForTimeout(2500);
		const transform = await page
			.locator('.canvas-viewport > .canvas-inner')
			.evaluate((el) => el.style.transform);
		expect(transform).toContain('translate(-120px, -200px) scale(1)');
	});
});
