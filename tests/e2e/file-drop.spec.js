import { test, expect } from '@playwright/test';
import { readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openApp, startBlankCanvas, loadSampleData } from './helpers.js';

// Dropping files from the OS (U29). A file dropped ANYWHERE opens the same way: a session loads
// (asking first when it would replace work), data files open the Import dialog. Before this, the
// data panel, the control panel, the side rail and the two dialogs ignored a drop, and a real
// browser then opened the file in place of the app. While a file is dragged the overlay says
// what the drop will do: "Drop to load session" for a session, "Drop a data file to import" for
// data, "Drop a data file or session" when the browser cannot tell (a .ancir has no MIME type).
//
// Playwright cannot drag a real OS file, so the spec dispatches real DragEvents carrying a
// DataTransfer of real Files at the element under a point (document.elementFromPoint), which is
// the element a browser would hit. Runs against a build or a dev server; UI-only assertions.
// Screenshots of the overlay go to E2E_SHOTS (default test-results/file-drop).

test.use({ viewport: { width: 1400, height: 900 } });

const SHOTS = process.env.E2E_SHOTS || 'test-results/file-drop';
mkdirSync(SHOTS, { recursive: true });

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SESSION_TEXT = readFileSync(
	path.join(ROOT, 'static/sessions/demos/demo-actogram-rhythm.json'),
	'utf8'
);
const CSV_TEXT = 'time,value\n2024-01-01 00:00,1\n2024-01-01 01:00,2\n2024-01-01 02:00,3\n';

const SESSION = { name: 'actogram.json', type: 'application/json', content: SESSION_TEXT };
const ANCIR = { name: 'actogram.ancir', type: '', content: SESSION_TEXT };
const CSV = { name: 'counts.csv', type: 'text/csv', content: CSV_TEXT };

/** Dispatch dragenter + dragover (and, unless `hold`, drop) at the element under (x, y). */
async function dropAt(page, [x, y], files, { hold = false } = {}) {
	await page.evaluate(
		async ({ x, y, files, hold }) => {
			const dt = new DataTransfer();
			for (const f of files) dt.items.add(new File([f.content], f.name, { type: f.type }));
			const el = document.elementFromPoint(x, y);
			if (!el) throw new Error(`nothing at ${x},${y} in ${innerWidth}x${innerHeight}`);
			const init = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y };
			el.dispatchEvent(new DragEvent('dragenter', init));
			el.dispatchEvent(new DragEvent('dragover', init));
			if (hold) return;
			await new Promise((r) => setTimeout(r, 50));
			el.dispatchEvent(new DragEvent('drop', init));
		},
		{ x, y, files, hold }
	);
}

const center = async (locator) => {
	await expect(locator).toBeVisible();
	// Side panels slide in from the edge: wait until the box is wholly on screen.
	const vw = locator.page().viewportSize().width;
	let b = null;
	await expect
		.poll(async () => {
			b = await locator.boundingBox();
			return !!b && b.x >= 0 && b.x + b.width <= vw + 0.5;
		})
		.toBe(true);
	// A side panel can be taller than the viewport: stay inside what is on screen.
	return [b.x + b.width / 2, Math.min(b.y + b.height / 2, 450)];
};
const importHeading = (page) => page.getByRole('heading', { name: 'Import data', exact: true });

/** The session (actogram demo: 4 nodes) is open: shown on the workflow canvas. */
async function expectSessionLoaded(page) {
	await expect(page.locator('.loading-container')).toHaveCount(0, { timeout: 30_000 });
	await page.getByRole('button', { name: 'Workflow view' }).click();
	await expect(page.locator('.workflow-node').first()).toBeVisible({ timeout: 30_000 });
	await expect(importHeading(page)).toHaveCount(0);
	await expect(page.getByRole('heading', { name: 'Load session', exact: true })).toHaveCount(0);
}

// Each target: how to get there, and the point to drop on.
const TARGETS = {
	canvas: { setup: startBlankCanvas, point: async () => [700, 700] },
	'empty-state prompt': {
		setup: startBlankCanvas,
		point: (page) => center(page.locator('.add-data-cta'))
	},
	workspace: {
		setup: async (page) => {
			await startBlankCanvas(page);
			await page.getByRole('button', { name: 'Workspace view' }).click();
		},
		point: async () => [700, 700]
	},
	'data panel': {
		setup: async (page) => {
			await startBlankCanvas(page);
			await page.getByRole('button', { name: 'Data panel' }).click();
		},
		point: (page) => center(page.getByRole('complementary', { name: 'Data panel' }))
	},
	'control panel': {
		setup: async (page) => {
			await startBlankCanvas(page);
			await page.getByRole('button', { name: 'Open control panel' }).click();
		},
		point: (page) => center(page.getByRole('complementary', { name: 'Control panel' }))
	},
	'side rail': { setup: startBlankCanvas, point: async () => [28, 600] },
	'start screen': { setup: openApp, point: async () => [700, 450] },
	'Import dialog': {
		setup: async (page) => {
			await startBlankCanvas(page);
			await dropAt(page, [700, 700], [CSV]);
			await expect(importHeading(page)).toBeVisible();
		},
		point: (page) => center(page.locator('dialog[open]'))
	},
	'Load session dialog': {
		setup: async (page) => {
			await startBlankCanvas(page);
			await page.getByRole('button', { name: 'Load a session' }).click();
			await expect(page.getByRole('heading', { name: 'Load session', exact: true })).toBeVisible();
		},
		point: (page) => center(page.locator('dialog[open]'))
	}
};

for (const [name, target] of Object.entries(TARGETS)) {
	test.describe(`drop on the ${name}`, () => {
		test('a session loads', async ({ page }) => {
			await target.setup(page);
			await dropAt(page, await target.point(page), [SESSION]);
			await expectSessionLoaded(page);
		});

		test('a .ancir session (no MIME type) loads', async ({ page }) => {
			await target.setup(page);
			await dropAt(page, await target.point(page), [ANCIR]);
			await expectSessionLoaded(page);
		});

		test('a CSV opens the Import dialog with it', async ({ page }) => {
			await target.setup(page);
			await dropAt(page, await target.point(page), [CSV]);
			await expect(importHeading(page)).toBeVisible();
			await expect(page.locator('dialog[open]').getByText('counts.csv')).toBeVisible();
		});
	});
}

test.describe('the drag overlay says what the drop will do', () => {
	const CASES = [
		['session', [SESSION], 'Drop to load session'],
		['csv', [CSV], 'Drop a data file to import'],
		['ancir', [ANCIR], 'Drop a data file or session'],
		['mixed', [SESSION, CSV], 'Drop a data file to import']
	];
	for (const [label, files, text] of CASES) {
		test(`on the canvas: ${label}`, async ({ page }) => {
			await startBlankCanvas(page);
			// The start-up spinner fades out over the canvas; let it go before the screenshot.
			await expect(page.locator('.loading-container')).toHaveCount(0);
			await dropAt(page, [700, 700], files, { hold: true });
			const overlay = page.getByTestId('file-drop-overlay');
			await expect(overlay).toHaveText(text);
			// It covers the page, the side panels included.
			const box = await overlay.boundingBox();
			expect(box.x).toBeLessThanOrEqual(0);
			expect(box.width).toBeGreaterThanOrEqual(1399);
			await page.screenshot({ path: path.join(SHOTS, `overlay-canvas-${label}.png`) });
		});
	}

	test('on the start screen, the card for what is dragged is armed', async ({ page }) => {
		await openApp(page);
		const load = page.locator('button.primary-card', { hasText: 'Load session' });
		const imp = page.locator('button.primary-card', { hasText: 'Import data' });
		await dropAt(page, [700, 450], [SESSION], { hold: true });
		await expect(load).toHaveClass(/armed/);
		await expect(load).toContainText('Drop to load session');
		await expect(imp).not.toHaveClass(/armed/);
		// The page-wide overlay stays out of the way: the start screen shows its own feedback.
		await expect(page.getByTestId('file-drop-overlay')).toHaveCount(0);
		await page.screenshot({ path: path.join(SHOTS, 'overlay-start-session.png') });
	});

	test('in a dialog that takes files, the overlay is inside it', async ({ page }) => {
		await startBlankCanvas(page);
		await expect(page.locator('.loading-container')).toHaveCount(0);
		await page.getByRole('button', { name: 'Load a session' }).click();
		const dialog = page.locator('dialog[open]');
		await expect(dialog).toHaveCSS('opacity', '1'); // faded in
		await dropAt(page, await center(dialog), [SESSION], { hold: true });
		await expect(dialog.getByTestId('file-drop-overlay')).toHaveText('Drop to load session');
		await page.screenshot({ path: path.join(SHOTS, 'overlay-load-dialog-session.png') });
	});
});

test.describe('drops that cannot all be opened say so', () => {
	test('a session with a data file: the data is imported, the session is named', async ({
		page
	}) => {
		await startBlankCanvas(page);
		await dropAt(page, [700, 700], [SESSION, CSV]);
		await expect(importHeading(page)).toBeVisible();
		await expect(
			page.locator('.toast', { hasText: "A session and data files can't be opened in one drop" })
		).toContainText('"actogram.json" was not opened');
	});

	test('two sessions: the first loads, the second is named', async ({ page }) => {
		await startBlankCanvas(page);
		await dropAt(page, [700, 700], [SESSION, { ...SESSION, name: 'second.json' }]);
		await expect(page.locator('.toast', { hasText: 'Only one session' })).toContainText(
			'"second.json" was not opened'
		);
		await expectSessionLoaded(page);
	});

	test('a session found by its content (a .txt) loads without an Import dialog flashing up', async ({
		page
	}) => {
		await startBlankCanvas(page);
		await page.evaluate(() => {
			window.__sawImport = false;
			new MutationObserver(() => {
				if (document.querySelector('dialog[open] [data-tour="import-data"]'))
					window.__sawImport = true;
			}).observe(document.body, { subtree: true, childList: true, attributes: true });
		});
		await dropAt(
			page,
			[700, 700],
			[{ name: 'actogram.txt', type: 'text/plain', content: SESSION_TEXT }]
		);
		await expectSessionLoaded(page);
		expect(await page.evaluate(() => window.__sawImport)).toBe(false);
	});
});

test('a session dropped over open work asks first, naming it as a session', async ({ page }) => {
	await loadSampleData(page);
	await dropAt(page, [700, 700], [ANCIR]);
	const ask = page.locator('dialog[open]', { hasText: 'Unsaved changes will be discarded' });
	await expect(ask).toContainText('Open the session "actogram.ancir"?');
	await ask.getByRole('button', { name: 'Cancel' }).click();
	await expect(page.locator('dialog[open]')).toHaveCount(0);
});
