import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { openApp } from './helpers.js';

// How numbers and p-values read on screen (2026-11-30 statistics review, items 1 to 3):
//   1. a formatter stripped zeros from exponents, so p = 4.654e-10 read "4.654e-1";
//   2. p-values were shown as exactly 0 (and the small-sample Rayleigh p WAS 0);
//   3. the Table rounded everything to two decimals, so p read "0.00".
// Each test loads a shipped example (or a 2 x 2 table built from one) the way a user does,
// through the Import dialog, and reads what the canvas shows.

const DEMO_DIR = path.resolve('static/sessions/demos');

async function loadSessionFile(page, file) {
	await openApp(page);
	await page.locator('button.primary-card', { hasText: 'Import data' }).click();
	const [chooser] = await Promise.all([
		page.waitForEvent('filechooser'),
		page.locator('button.dialog-button', { hasText: /Choose File|Change file/ }).click()
	]);
	await chooser.setFiles(file);
	await expect(page.locator('.workflow-node-wrapper').first()).toBeVisible({ timeout: 30000 });
}

/** The canvas node whose text matches `marker`, as one line of text. */
function nodeWith(page, marker) {
	return page.locator('.workflow-node-wrapper', { hasText: marker }).first();
}
const textOf = async (locator) => (await locator.innerText()).replace(/\s+/g, ' ');

/** A p-value shown as zero: "0", "0.0", "0.00", ... standing alone. */
const ZERO_P = /(^|[\s=:])0(\.0+)?($|[\s,.;)])/;

test('2 x 2 table 75/25 vs 30/70: the result sentence keeps its exponent (e-10)', async ({
	page
}, testInfo) => {
	// The shipped chi-square example with its two columns replaced by the reviewer's table.
	const session = JSON.parse(
		fs.readFileSync(path.join(DEMO_DIR, 'demo-workflow-stats-chi-square.json'), 'utf8')
	);
	const tp = session.tableProcesses.find((t) => t.name === 'ChiSquared');
	const rep = (v, n) => Array(n).fill(v);
	session.rawData[tp.args.xIN] = [...rep('A', 100), ...rep('B', 100)];
	session.rawData[tp.args.yIN] = [
		...rep('Yes', 75),
		...rep('No', 25),
		...rep('Yes', 30),
		...rep('No', 70)
	];
	const file = testInfo.outputPath('chi-2x2.json');
	fs.writeFileSync(file, JSON.stringify(session));

	await loadSessionFile(page, file);
	const node = nodeWith(page, /df = 1/);
	// R: chisq.test(matrix(c(75, 30, 25, 70), 2)) gives X-squared = 38.822, p = 4.654e-10.
	await expect
		.poll(() => textOf(node), { timeout: 30000 })
		.toMatch(/χ² = 38\.82[^.]*, df = 1, p = 4\.65e-10\./);
	expect(await textOf(node)).not.toMatch(/p = 4\.65\d*e-1[^0]/);
});

test('"Correlation & relationships": the x2 ~ x5 Holm-adjusted p reads e-26', async ({ page }) => {
	await loadSessionFile(page, path.join(DEMO_DIR, 'demo-workflow-stats-correlation.json'));
	const row = page.locator('table.corr-table tbody tr', { hasText: 'x2 ~ x5' });
	// The example uses Spearman since v85.2 (it was Pearson, where R's p.adjust(method =
	// "holm") gave 5.288e-20). Spearman: p = 6.48e-27, and Holm multiplies the smallest but
	// two of ten p-values by 8, giving 5.19e-26.
	await expect.poll(() => textOf(row), { timeout: 30000 }).toMatch(/6\.48e-27\s+5\.19e-26$/);
	// One p-value format everywhere: no long decimal ("0.000001069") beside scientific.
	const table = page.locator('table.corr-table');
	expect(await textOf(table)).not.toMatch(/0\.00000\d/);
	// The Table node wired to the same results shows p-values, not "0.00".
	const tableNode = nodeWith(page, /tableplot/);
	const cells = () => tableNode.locator('.tp-tr .tp-td').allInnerTexts();
	await expect.poll(cells, { timeout: 30000 }).toContain('6.48e-27');
	expect(await cells()).not.toContain('0.00');
});

test('"Group phase comparison": the Rayleigh p is about 3.7e-5, not 0', async ({ page }) => {
	await loadSessionFile(page, path.join(DEMO_DIR, 'demo-workflow-phase-groups.json'));
	const node = nodeWith(page, /Watson-Williams test/);
	// n = 8, R = 0.974, z = 7.58: Zar (1999) eq. 27.4 gives 3.7e-5. The series used before
	// went negative here and was clamped to 0.
	await expect
		.poll(() => textOf(node), { timeout: 60000 })
		.toMatch(/Rayleigh p-value 3\.7\de-5 · \d(\.\d+)?e-5/);
	const text = await textOf(node);
	expect(text).not.toMatch(/Rayleigh p-value 0 · 0/);
	// The panel table's p column (n, R, z, p, mean angle), per series.
	const pCells = await node.locator('table tbody tr td:nth-child(5)').allInnerTexts();
	expect(pCells.length).toBe(2);
	for (const p of pCells) {
		expect(p.trim()).toMatch(/^\d(\.\d+)?e-5$/);
		expect(p.trim()).not.toMatch(ZERO_P);
	}
	// And the Table wired to those outputs.
	const tableNode = nodeWith(page, /tableplot/);
	await expect
		.poll(async () => (await tableNode.locator('.tp-tr .tp-td').allInnerTexts()).join(' | '), {
			timeout: 30000
		})
		.toMatch(/0\.9737 \| 3\.7\de-5 \| 291\.7 \| 9\.04e-11/);
	expect(await tableNode.locator('.tp-tr .tp-td').allInnerTexts()).not.toContain('0.00');
});

test('"Compare two groups": the Table shows p = 0.000681, not 0.00', async ({ page }) => {
	await loadSessionFile(page, path.join(DEMO_DIR, 'demo-workflow-stats-two-group.json'));
	const tableNode = nodeWith(page, /tableplot/);
	await expect
		.poll(() => tableNode.locator('.tp-tr .tp-td').allInnerTexts(), { timeout: 30000 })
		.toEqual(['-3.523', '0.000681']);
	// The exact value is on hover.
	const title = await tableNode.locator('.tp-tr .tp-td').nth(1).getAttribute('title');
	expect(Number(title)).toBeCloseTo(0.000681, 6);
	expect(title.length).toBeGreaterThan('0.000681'.length);
	// The node says the same thing in its metric row, its stats table and its sentence.
	const node = nodeWith(page, /Welch t-test: t\(/);
	const text = await textOf(node);
	expect(text).toMatch(/p-value 0\.000681 /);
	expect(text).toMatch(/p-value: 0\.000681 /);
	expect(text).toMatch(/, p = 0\.000681 /);
});

test('a p-value that underflows reads "< 1e-300", never 0', async ({ page }) => {
	await loadSessionFile(page, path.join(DEMO_DIR, 'demo-tp-crosscorrelation.json'));
	const xc = nodeWith(page, /Šidák/);
	await expect
		.poll(() => textOf(xc), { timeout: 30000 })
		.toMatch(/the smallest p is < 1e-300 at lag 6, which is p < 1e-300 once corrected/);
	expect(await textOf(xc)).not.toMatch(/p (is|=) 0 /);
});

test('Rhythmicity Analysis: the family-wise peak p reads "< 1e-300", never 0', async ({ page }) => {
	await loadSessionFile(page, path.join(DEMO_DIR, 'demo-tp-rhythmicityanalysis.json'));
	// The metric rows sit under the node's "Details", closed until opened (U35).
	const node = nodeWith(page, /Details \(\d+\)/);
	const details = node.locator('button.metrics-header[aria-expanded="false"]');
	await expect(details).toBeVisible({ timeout: 30000 });
	await details.click();
	await expect
		.poll(() => textOf(node), { timeout: 30000 })
		.toMatch(/Peak p \(family-wise\) < 1e-300 /);
	const text = await textOf(node);
	// The settings panel names the statistic in words (U35), as the card does.
	expect(text).toMatch(/Peak p \(family-wise\): < 1e-300/);
	expect(text).not.toMatch(/Peak p \(family-wise\):? 0/);
});
