import { test, expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { openApp, expectNoOverflow, isThirdPartyNoise } from './helpers.js';

// The two review cases of 2026-11-30 (statistics-student persona), from a user's own CSV:
//   item 4: before / after columns of the same subjects wired into Compare groups ran a Welch
//           t-test with no hint, and no paired test existed (nor did "paired" find any node);
//   item 8: tidy treatment / outcome columns in a new Categorical tests node gave
//           chi-squared = 400, df = 3, Cramer's V = 1, on the panel and on the ports.
// Runs against a dev server (E2E_BASE_URL): it wires through `window.__core`.
// Panel screenshots go to E2E_SHOTS (default test-results/stats-review).

test.use({ viewport: { width: 1500, height: 1000 } });

const SHOTS = process.env.E2E_SHOTS || 'test-results/stats-review';
mkdirSync(SHOTS, { recursive: true });

// 12 subjects measured twice; subjects 3, 5 and 12 have one value missing.
const BEFORE = [60.9, 45.4, '', 55.1, 48.2, 51.7, 39.9, 62.3, 44.0, 57.5, 50.1, ''];
const AFTER = [64.8, 47.0, 58.9, 55.2, '', 58.3, 45.1, 66.0, 49.9, 60.2, 57.7, 52.0];
const PAIRED_CSV = Buffer.from(
	['id,before,after', ...BEFORE.map((b, i) => `${i + 1},${b},${AFTER[i]}`)].join('\n')
);
// 200 subjects, one row each: 75/25 on treatment A, 30/70 on B.
const TIDY_CSV = Buffer.from(
	[
		'trt,out',
		...Array(75).fill('A,yes'),
		...Array(25).fill('A,no'),
		...Array(30).fill('B,yes'),
		...Array(70).fill('B,no')
	].join('\n')
);

function watchErrors(page) {
	const errors = [];
	page.on('console', (m) => {
		if (m.type() === 'error' && !isThirdPartyNoise(m)) errors.push(m.text());
	});
	page.on('pageerror', (e) => errors.push(String(e)));
	return errors;
}

async function importCsv(page, name, buffer) {
	await page.routeWebSocket(/.*/, () => {}); // no live reload mid-test
	await openApp(page);
	await page.locator('button.primary-card', { hasText: 'Import data' }).click();
	await page.locator('#fileInput').setInputFiles({ name, mimeType: 'text/csv', buffer });
	await expect(page.locator('#confirmImport')).toBeVisible({ timeout: 30000 });
	await page.locator('#confirmImport').click();
	await expect(page.locator('dialog[open]')).toHaveCount(0, { timeout: 30000 });
	await expect(page.locator('.workflow-node-wrapper').first()).toBeVisible({ timeout: 30000 });
}

/** Add a node from the palette, wire it (dev hook), and open it in the control panel. */
async function addAndOpen(page, type, wire) {
	await page.getByTestId('palette-trigger').click();
	await page.getByTestId(`palette-item-${type}`).click();
	await page.waitForFunction(
		(t) => window.__core?.tableProcesses?.some((tp) => tp.name === t),
		type
	);
	const id = await page.evaluate(
		([t, w]) => {
			const tp = window.__core.tableProcesses.findLast((p) => p.name === t);
			const col = (name) => window.__core.data.find((c) => c.name === name).id;
			for (const [key, names] of Object.entries(w))
				tp.args[key] = Array.isArray(names) ? names.map(col) : col(names);
			return tp.id;
		},
		[type, wire]
	);
	await page.locator(`.workflow-node-wrapper[data-node-id="tableprocess_${id}"] .tp-title`).click();
	await page.locator('button[aria-label="Open control panel"]').click();
	const panel = page.locator('.control-display');
	await expect(panel).toBeVisible();
	return { id, panel };
}
const ports = (page, id) =>
	page.evaluate((tpId) => {
		const tp = window.__core.tableProcesses.find((p) => p.id === tpId);
		const out = {};
		for (const [k, colId] of Object.entries(tp.args.out))
			out[k] = window.__core.data.find((c) => c.id === colId)?.getData?.()?.[0] ?? null;
		return out;
	}, id);
const textOf = async (locator) => (await locator.innerText()).replace(/\s+/g, ' ');
async function fits(page, panel, name) {
	for (const width of [250, 200]) {
		await page.evaluate((w) => (window.__appState.widthControlPanel = w), width);
		await page.waitForTimeout(300);
		await expectNoOverflow(panel);
		await panel.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`) });
	}
}

test('the palette finds Compare groups for "paired", "t test", "wilcoxon signed", "before after"', async ({
	page
}) => {
	await importCsv(page, 'paired.csv', PAIRED_CSV);
	await page.getByTestId('palette-trigger').click();
	for (const query of ['paired', 't test', 'wilcoxon signed', 'before after']) {
		await page.locator('.palette-search').fill(query);
		await expect(page.getByTestId('palette-item-GroupComparison'), query).toBeVisible();
	}
});

test('before / after columns: the hint, then the paired t-test and Wilcoxon signed-rank match R', async ({
	page
}) => {
	const errors = watchErrors(page);
	await importCsv(page, 'paired.csv', PAIRED_CSV);
	const { id, panel } = await addAndOpen(page, 'GroupComparison', { yIN: ['before', 'after'] });

	// Independent by default: the Welch test, with the hint that the rows may be paired.
	await expect(panel.getByTestId('paired-hint')).toHaveText(
		'These two columns have the same number of rows. If each row is the same subject measured twice, choose Paired.'
	);
	await expect(panel).toContainText('Welch t-test (unequal variances), two-sided');
	await expect(panel).toContainText("Cohen's d (pooled SD) =");
	await fits(page, panel, 'compare-independent-hint');

	// Paired t-test. R: t.test(before, after, paired = TRUE)
	//   t = -5.11102788912, df = 8, p-value = 0.00091727994817,
	//   mean difference -4.14444444444, 95% CI -6.0143434617 to -2.27454542719
	await panel
		.locator('select')
		.filter({ has: page.locator('option[value="paired"]') })
		.selectOption('paired');
	await expect(panel).toContainText('Paired t-test: t(8) = -5.1110');
	let text = await textOf(panel);
	expect(text).toMatch(/p = 0\.0009173/);
	expect(text).toContain('Mean difference (before - after) = -4.1444 (95% CI -6.0143 to -2.2745)');
	expect(text).toContain("Cohen's d_z (mean difference / SD of the differences) = -1.7037");
	expect(text).toContain('n = 9 complete pairs (3 rows left out for a missing value)');
	await expect(panel.getByTestId('paired-hint')).toHaveCount(0);
	let out = await ports(page, id);
	expect(out.statistic).toBeCloseTo(-5.11102788912, 9);
	expect(out.pvalue).toBeCloseTo(0.00091727994817, 12);
	expect(out.effectSize).toBeCloseTo(-1.70367596304, 9);
	await fits(page, panel, 'compare-paired-t');

	// Wilcoxon signed-rank. R: wilcox.test(before, after, paired = TRUE): V = 0, p = 0.00390625
	await panel
		.locator('select')
		.filter({ has: page.locator('option[value="wilcoxon"]') })
		.selectOption('wilcoxon');
	await expect(panel).toContainText('Wilcoxon signed-rank: V = 0');
	text = await textOf(panel);
	expect(text).toMatch(/p = 0\.003906/);
	expect(text).toContain('Wilcoxon signed-rank, two-sided, exact p; no zero differences, no ties');
	expect(text).toContain('matched-pairs rank-biserial r = -1.0000');
	out = await ports(page, id);
	expect(out).toMatchObject({ statistic: 0, pvalue: 0.00390625, effectSize: -1 });
	await fits(page, panel, 'compare-paired-wilcoxon');

	// One undo gives back the paired t-test (a setting like any other).
	await page.keyboard.press('ControlOrMeta+z');
	await expect(panel).toContainText('Paired t-test: t(8)');
	expect(errors).toEqual([]);
});

test('tidy treatment / outcome columns: a new Categorical tests node reads one row per subject', async ({
	page
}) => {
	const errors = watchErrors(page);
	await importCsv(page, 'tidy.csv', TIDY_CSV);
	const { id, panel } = await addAndOpen(page, 'ChiSquared', { xIN: 'trt', yIN: 'out' });

	// R: chisq.test(table(trt, out)): X-squared = 38.8170426065, df = 1, p = 4.65446347877e-10
	//    sqrt(chisq.test(..., correct = FALSE)$statistic / 200) = 0.45056355689 (from 40.6015)
	await expect(panel).toContainText("χ² = 38.82 (with Yates' continuity correction), df = 1");
	const text = await textOf(panel);
	expect(text).toMatch(/p = 4\.65e-10/);
	expect(text).toMatch(/Cramér's V \(= \|φ\|\) = 0\.4506/);
	expect(text).toContain("Cramér's V and φ are computed from the uncorrected χ² = 40.6");
	await expect(panel.getByTestId('format-auto-note')).toBeVisible();
	const options = await panel.locator('option').allInnerTexts();
	expect(options).toEqual(
		expect.arrayContaining([
			'Two variables, one row per subject',
			'Two columns, one per group',
			'Independence (2 variables)'
		])
	);
	expect(options.join(' ')).not.toMatch(/[Pp]aired/);
	let out = await ports(page, id);
	expect(out.statistic).toBeCloseTo(38.8170426065, 8);
	expect(out.df).toBe(1);
	expect(out.effectSize).toBeCloseTo(0.45056355689, 9);
	await fits(page, panel, 'categorical-tidy');

	// One column per group on these columns: refused, and the ports are blank (never 400).
	await panel
		.locator('select')
		.filter({ has: page.locator('option[value="groups"]') })
		.selectOption('groups');
	await expect(panel).toContainText('share no values');
	await expect(panel).not.toContainText('χ² =');
	out = await ports(page, id);
	for (const key of ['statistic', 'pvalue', 'df', 'effectSize'])
		expect(out[key] == null || Number.isNaN(out[key]), key).toBe(true);
	await expect(panel.getByTestId('format-auto-note')).toHaveCount(0);
	await fits(page, panel, 'categorical-groups-refused');

	// One undo gives back the format the node read, and its result.
	await page.keyboard.press('ControlOrMeta+z');
	await expect(panel).toContainText('χ² = 38.82');
	expect(errors).toEqual([]);
});
