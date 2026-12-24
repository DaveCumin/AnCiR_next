import { test, expect } from '@playwright/test';
import { startBlankCanvas } from './helpers.js';

// Two faults in how an analysis computes, walked as a user meets them (import a file, add an
// analysis, change a setting):
//
//  - A superseded compute wrote its output columns. Change a setting twice quickly and, when
//    the first fit finished last, the panel showed the second setting's result while the output
//    columns (and every plot and analysis wired to them) held the first one's.
//  - An analysis created already wired computed twice: once from the TableProcess constructor
//    and once from its mounted component.
//
// Runs against a dev server (E2E_BASE_URL): it reads the dev-only `window.__core`. Every node
// type is covered headlessly by src/lib/_tests/supersededWrites.guard.svelte.test.js.

test.use({ viewport: { width: 1440, height: 900 } });

const HOLD_MS = 2000;
const ROWS = 2000; // above the worker gate's input-length threshold

/** 15-min samples: a time column and `series` number columns with a 24 h rhythm. */
function csv(series) {
	const names = Array.from({ length: series }, (_, k) => `s${k}`);
	const out = [['time', ...names].join(',')];
	for (let i = 0; i < ROWS; i++) {
		const stamp = new Date(Date.UTC(2026, 2, 1) + i * 900_000)
			.toISOString()
			.slice(0, 19)
			.replace('T', ' ');
		const ys = names.map((_, k) =>
			(5 + Math.cos((2 * Math.PI * (i / 4 - k)) / 24) + ((i * 7) % 5) / 10).toFixed(3)
		);
		out.push([stamp, ...ys].join(','));
	}
	return Buffer.from(out.join('\n'));
}

async function importSeries(page, series) {
	await page.routeWebSocket(/.*/, () => {}); // no live reload mid-test
	// Counts the tasks sent to the workers. While `window.__hold` is set, the answer to each
	// task posted is held back HOLD_MS, so a later task can overtake it.
	await page.addInitScript((hold) => {
		window.__tasks = [];
		const held = new Set();
		const Base = window.Worker;
		window.Worker = class extends Base {
			postMessage(msg, ...rest) {
				if (msg?.name) window.__tasks.push(msg.name);
				if (window.__hold && msg?.id != null) held.add(msg.id);
				return super.postMessage(msg, ...rest);
			}
			set onmessage(fn) {
				super.onmessage = (e) =>
					setTimeout(() => fn.call(this, e), held.has(e.data?.id) ? hold : 0);
			}
			get onmessage() {
				return super.onmessage;
			}
		};
	}, HOLD_MS);
	await startBlankCanvas(page);
	await page.getByTestId('palette-trigger').click();
	await page.getByTestId('palette-item-import-file').click();
	await page
		.locator('#fileInput')
		.setInputFiles([{ name: 'wide.csv', mimeType: 'text/csv', buffer: csv(series) }]);
	await expect(page.locator('#confirmImport')).toBeVisible({ timeout: 30_000 });
	await page.locator('#confirmImport').click();
	await expect(page.locator('dialog[open]')).toHaveCount(0, { timeout: 30_000 });
}

/** One output column of the first analysis, by its output key. */
const output = (page, key) =>
	page.evaluate((k) => {
		const tp = window.__core.tableProcesses[0];
		return window.__modules.Column.getColumnById(tp.args.out[k])?.getData() ?? null;
	}, key);

/** The first points of the fitted curve: enough to tell two periods apart. */
const curveHead = async (page) => (await output(page, 'cosinory_1')).slice(0, 5);

async function addCosinor(page) {
	await page
		.getByRole('region', { name: 'What do you want to know?' })
		.getByRole('button', { name: /Is there a daily rhythm\?/ })
		.click();
	await expect.poll(() => output(page, 'period'), { timeout: 30_000 }).toContain(24);
	await page.waitForTimeout(1500);
}

test('a period changed twice quickly: the output columns hold the last one', async ({ page }) => {
	await importSeries(page, 1);
	await addCosinor(page);
	const period = page
		.locator('.workflow-node-wrapper[data-node-id="tableprocess_0"] input[type="number"]')
		.first();
	await expect(period).toHaveValue('24');

	await page.evaluate(() => ((window.__tasks = []), (window.__hold = true)));
	await period.fill('20');
	await expect.poll(() => page.evaluate(() => window.__tasks.length)).toBe(1);
	await page.evaluate(() => (window.__hold = false));
	await period.fill('22');
	await expect.poll(() => output(page, 'period')).toEqual([22]);
	const curve = await curveHead(page);

	await page.waitForTimeout(HOLD_MS + 500); // the 20 h fit has answered by now
	expect(await output(page, 'period')).toEqual([22]);
	expect(await curveHead(page)).toEqual(curve);
});

test('an analysis created already wired fits each series once', async ({ page }) => {
	await importSeries(page, 6);
	await addCosinor(page);
	expect(await page.evaluate(() => window.__tasks)).toEqual(Array(6).fill('cosinor.fitMany'));
	for (const key of ['cosinorx', 'cosinory_1', 'cosinory_6', 'resid_1'])
		expect((await output(page, key)).length, key).toBe(ROWS);
	expect(await output(page, 'period')).toEqual(Array(6).fill(24));
});
