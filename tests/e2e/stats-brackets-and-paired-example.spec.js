import { test, expect } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { openApp, expectNoOverflow, isThirdPartyNoise } from './helpers.js';

// David's three decisions of 2026-11-30, as a user meets them, each starting from the start
// screen's examples:
//   1. Boxplot significance brackets: p-value (default) or stars with a key on the figure,
//      one undo step, in the saved figure and in the SVG export.
//   2. Mann-Whitney's exact p follows R's wilcox.test (both groups under 50 values, no ties):
//      the two-group example's 45 v 45 switched to Mann-Whitney says "exact p" and the rule.
//   3. The "Before and after (paired)" example opens with its paired t-test, the unpaired
//      test beside it, the scatter, the table and the note.
// Runs against a dev server (E2E_BASE_URL): it reads the session through `window.__core`.
// Screenshots go to E2E_SHOTS (default test-results/stats-r2).

test.use({ viewport: { width: 1500, height: 1000 } });

const SHOTS = process.env.E2E_SHOTS || 'test-results/stats-r2';
mkdirSync(SHOTS, { recursive: true });
const shotPath = (name) => path.join(SHOTS, `${name}.png`);

function watchErrors(page) {
	const errors = [];
	page.on('console', (m) => {
		if (m.type() === 'error' && !isThirdPartyNoise(m)) errors.push(m.text());
	});
	page.on('pageerror', (e) => errors.push(String(e)));
	return errors;
}

/** Find an example on the start screen by searching for it, and open it. */
async function openExample(page, search, name) {
	await page.routeWebSocket(/.*/, () => {}); // no live reload mid-test
	await openApp(page);
	await page.getByRole('searchbox').first().fill(search);
	const row = page.locator('.example-open', { hasText: name });
	await expect(row).toHaveCount(1);
	await row.click();
	await expect(page.locator('[aria-labelledby="start-heading"]')).toHaveCount(0, {
		timeout: 60_000
	});
	await page.waitForFunction(
		() =>
			window.__core && window.__core.plots.length > 0 && !window.__appState.loadingState.isLoading,
		null,
		{ timeout: 60_000 }
	);
	await page.waitForTimeout(800);
}

/** Workspace view: select the plot of this type and open its control panel. */
async function openPlotControls(page, type) {
	await page.click('[data-testid=nav-workspace-view]');
	await page.waitForTimeout(1500);
	const id = await page.evaluate((t) => window.__core.plots.find((q) => q.type === t).id, type);
	await page.locator(`svg[id="plot${id}"]`).click({ position: { x: 5, y: 5 } });
	await page.waitForTimeout(400);
	const panel = page.locator('.control-display');
	if (!(await page.locator('text=Properties').first().isVisible())) {
		await page.locator('button[aria-label="Open control panel"]').click();
	}
	await expect(panel).toBeVisible();
	await page.waitForTimeout(600);
	return { id, panel, svg: page.locator(`svg[id="plot${id}"]`) };
}

/** What the plot's own SVG (the thing an export serialises) shows for its brackets. */
const drawn = (svg) =>
	svg.evaluate((el) => {
		const box = (n) => {
			const r = n.getBoundingClientRect();
			return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
		};
		const overlaps = (a, b) =>
			a.left < b.right - 0.5 &&
			b.left < a.right - 0.5 &&
			a.top < b.bottom - 0.5 &&
			b.top < a.bottom - 0.5;
		const key = [...el.querySelectorAll('g.sig-key > text')];
		const keyBoxes = key.map(box);
		// Everything else that is drawn: the axes (ticks, titles), the legend, marks, labels.
		const others = [...el.querySelectorAll('text, line, rect, circle, path, polygon')].filter(
			(n) => !n.closest('g.sig-key') && n.getBoundingClientRect().width > 0
		);
		return {
			labels: [...el.querySelectorAll(':scope > text')].map((t) => t.textContent.trim()),
			key: key.map((t) => t.textContent.trim()),
			keyInside: keyBoxes.every(
				(k) =>
					k.left >= box(el).left - 0.5 &&
					k.right <= box(el).right + 0.5 &&
					k.top >= box(el).top - 0.5 &&
					k.bottom <= box(el).bottom + 0.5
			),
			keyOverlaps: others
				.filter((n) => keyBoxes.some((k) => overlaps(k, box(n))))
				.map((n) => `${n.tagName}:${(n.textContent || '').trim().slice(0, 20)}`),
			axisBottom: Math.max(
				...[...el.querySelectorAll('g.axis-bottom, g.axis-bottom *')].map(
					(n) => n.getBoundingClientRect().bottom
				)
			),
			keyTop: keyBoxes.length ? Math.min(...keyBoxes.map((k) => k.top)) : null
		};
	});

test('boxplot brackets: p-value by default, stars with a key on the figure, one undo step', async ({
	page
}) => {
	const errors = watchErrors(page);
	await openExample(page, 'anova', 'Compare several groups (ANOVA)');
	const { id, panel, svg } = await openPlotControls(page, 'boxplot');
	const inner = (expr) =>
		page.evaluate(
			([pid, e]) => {
				const p = window.__core.plots.find((q) => q.id === pid).plot;
				return new Function('p', `return ${e}`)(p);
			},
			[id, expr]
		);

	// Default: the adjusted p on each bracket, no key, nothing reserved.
	expect(await inner('p.sigLabelMode')).toBe('pvalue');
	const before = await drawn(svg);
	expect(before.labels.length).toBeGreaterThan(0);
	for (const l of before.labels) expect(l).toMatch(/^p (= \d|< 0\.001$)/);
	expect(before.key).toEqual([]);
	const plotHeightBefore = await inner('p.plotheight');
	await svg.screenshot({ path: shotPath('01-brackets-pvalue') });

	// The setting sits with the other bar settings, fits the panel, and offers the two labels.
	const select = panel.getByTestId('sig-label-mode');
	await select.scrollIntoViewIfNeeded();
	await expect(select).toBeVisible();
	expect(await select.locator('option').allTextContents()).toEqual([
		'p-value',
		'Stars (with a key)'
	]);
	await expectNoOverflow(panel);

	// Stars: one undo step.
	const steps = () => page.evaluate(() => window.__history.undoStack.length);
	const stepsBefore = await steps();
	await select.focus(); // as a user reaches it: the panel records a gesture from focus to change
	await select.selectOption('stars');
	await page.waitForTimeout(700);
	expect(await steps()).toBe(stepsBefore + 1);
	expect(await inner('p.sigLabelMode')).toBe('stars');
	expect(await inner('p.toJSON().sigLabelMode')).toBe('stars');
	const stars = await drawn(svg);
	expect(stars.labels.length).toBe(before.labels.length);
	for (const l of stars.labels) expect(l).toMatch(/^\*{1,3}$/);
	expect(stars.key).toEqual(['* p < 0.05,  ** p < 0.01,  *** p < 0.001']);
	// The key is on the figure (inside its SVG, so in every export), below the x axis and its
	// title, and touches nothing else that is drawn; the plot area gave up the room for it.
	expect(stars.keyInside).toBe(true);
	expect(stars.keyOverlaps).toEqual([]);
	expect(stars.keyTop).toBeGreaterThanOrEqual(stars.axisBottom - 0.5);
	expect(await inner('p.plotheight')).toBe(plotHeightBefore - (await inner('p.sigKey.height')));
	await expectNoOverflow(panel);
	await svg.screenshot({ path: shotPath('02-brackets-stars') });
	await panel.screenshot({ path: shotPath('03-panel-bracket-labels') });

	// With the non-significant pairs shown, they read "ns" and the key says what that means.
	await page.evaluate((pid) => {
		window.__core.plots.find((q) => q.id === pid).plot.showNs = true;
	}, id);
	await page.waitForTimeout(600);
	const withNs = await drawn(svg);
	expect(withNs.labels).toContain('ns');
	expect(withNs.key).toEqual(['* p < 0.05,  ** p < 0.01,  *** p < 0.001,  ns p ≥ 0.05']);
	expect(withNs.keyInside).toBe(true);
	expect(withNs.keyOverlaps).toEqual([]);
	await svg.screenshot({ path: shotPath('04-brackets-stars-with-ns') });
	await page.evaluate((pid) => {
		window.__core.plots.find((q) => q.id === pid).plot.showNs = false;
	}, id);
	await page.waitForTimeout(400);

	// The SVG export carries the stars and their key.
	await page.locator('button[aria-label="Save plot"]').first().click();
	const dialog = page.locator('.save-dialog');
	await expect(dialog).toBeVisible();
	await dialog.locator('input[name="save-format"][value="svg"]').check({ force: true });
	await page.waitForTimeout(500);
	await dialog.screenshot({ path: shotPath('04b-export-dialog-stars') });
	const [download] = await Promise.all([
		page.waitForEvent('download'),
		page.getByRole('button', { name: 'Save SVG' }).click()
	]);
	const file = readFileSync(await download.path(), 'utf8');
	expect(file).toContain('* p &lt; 0.05,  ** p &lt; 0.01,  *** p &lt; 0.001');
	expect(file).toMatch(/<g class="sig-key[ "]/);
	expect(file).toMatch(/>\s*\*\*\*\s*<\/text>/);
	await expect(dialog).toHaveCount(0);

	// Undo gives the p-values back in one step; redo the stars.
	await page.locator(`svg[id="plot${id}"]`).click({ position: { x: 5, y: 5 } });
	await page.keyboard.press('ControlOrMeta+z');
	await page.waitForTimeout(600);
	expect(await inner('p.sigLabelMode')).toBe('pvalue');
	const undone = await drawn(svg);
	expect(undone.labels).toEqual(before.labels);
	expect(undone.key).toEqual([]);
	expect(await inner('p.plotheight')).toBe(plotHeightBefore);
	await page.keyboard.press('ControlOrMeta+Shift+z');
	await page.waitForTimeout(600);
	expect(await inner('p.sigLabelMode')).toBe('stars');
	expect((await drawn(svg)).key.length).toBe(1);

	// On the canvas the plot's node draws the same labels and key, inside the node.
	await page.click('[data-testid=nav-workflow-view]');
	await page.waitForTimeout(1500);
	const node = page.locator(`.workflow-node-wrapper[data-node-id="plot_${id}"]`);
	await node.scrollIntoViewIfNeeded();
	const nodeSvg = node.locator('svg[id^="plot"]').first();
	const inNode = await drawn(nodeSvg);
	expect(inNode.key.join(',  ')).toBe('* p < 0.05,  ** p < 0.01,  *** p < 0.001');
	expect(inNode.keyInside).toBe(true);
	expect(inNode.keyOverlaps).toEqual([]);
	await node.screenshot({ path: shotPath('05-canvas-node-stars') });

	expect(errors).toEqual([]);
});

test('Mann-Whitney on 45 v 45 without ties is exact, and the method line states the rule', async ({
	page
}) => {
	const errors = watchErrors(page);
	await openExample(page, 'compare two groups', 'Compare two groups');
	const tp = await page.evaluate(() => {
		const t = window.__core.tableProcesses.find((p) => p.name === 'GroupComparison');
		return { id: t.id, p: t.args.out.pvalue };
	});
	await page
		.locator(`.workflow-node-wrapper[data-node-id="tableprocess_${tp.id}"] .tp-title`)
		.click();
	await page.locator('button[aria-label="Open control panel"]').click();
	const panel = page.locator('.control-display');
	await expect(panel).toBeVisible();
	await panel
		.locator('select', { has: page.locator('option[value="mannwhitney"]') })
		.selectOption('mannwhitney');
	const line = panel.getByTestId('method-line');
	await expect(line).toHaveText(
		'Mann-Whitney U, two-sided, exact p (both groups have fewer than 50 values and there are no ties); U is the smaller of U1 and U2'
	);
	await expect(panel).toContainText('(exact)');
	// R: d <- read.csv("static/sessions/demos/compare-two-groups.csv");
	//    wilcox.test(response ~ group, d): W = 583, p-value = 0.00043428186516584637 (exact)
	await expect
		.poll(() =>
			page.evaluate((colId) => {
				const c = window.__core.data.find((d) => d.id === colId);
				return c?.getData?.()?.[0];
			}, tp.p)
		)
		.toBeCloseTo(0.00043428186516584637, 14);
	await expectNoOverflow(panel);
	await panel.screenshot({ path: shotPath('06-mann-whitney-exact-45v45') });
	expect(errors).toEqual([]);
});

test('the "Before and after (paired)" example opens from the start screen', async ({ page }) => {
	const errors = watchErrors(page);
	await page.routeWebSocket(/.*/, () => {});
	await openApp(page);
	await page.getByRole('searchbox').first().fill('paired');
	const row = page.locator('.example-open', { hasText: 'Before and after (paired)' });
	await expect(row).toHaveCount(1);
	// Listed under General statistics, with its own thumbnail (not the fallback sine).
	const column = page.locator('.example-column', { has: row });
	await expect(column.locator('.example-group')).toHaveText('General statistics');
	await expect(row.locator('.example-sub')).toHaveText(
		'The same subjects measured twice: before and after.'
	);
	expect(await row.locator('.thumb svg line').count()).toBe(9);
	await page
		.locator('.start-screen, [aria-labelledby="start-heading"]')
		.first()
		.screenshot({
			path: shotPath('07-start-screen-paired-search')
		});
	await row.click();
	await expect(page.locator('[aria-labelledby="start-heading"]')).toHaveCount(0, {
		timeout: 60_000
	});
	await page.waitForFunction(
		() => window.__core?.tableProcesses?.length === 2 && !window.__appState.loadingState.isLoading,
		null,
		{ timeout: 60_000 }
	);
	await page.waitForTimeout(1500);

	// The two tests, on the same two columns, and what each concluded.
	const state = await page.evaluate(() => {
		const val = (id) => window.__core.data.find((c) => c.id === id)?.getData?.()?.[0];
		return {
			tps: window.__core.tableProcesses.map((t) => ({
				name: t.displayName,
				design: t.args.design,
				statistic: val(t.args.out.statistic),
				p: val(t.args.out.pvalue),
				effect: val(t.args.out.effectSize),
				warnings: [...(t.warnings ?? [])]
			})),
			plots: window.__core.plots.map((p) => ({ type: p.type, name: p.name })),
			notes: window.__core.notes.map((n) => n.text)
		};
	});
	expect(state.tps.map((t) => [t.name, t.design])).toEqual([
		['Paired t-test (the right test)', 'paired'],
		['Unpaired test (wrong for this design)', 'independent']
	]);
	// R: d <- read.csv("static/sessions/demos/before-and-after-paired.csv")
	//    t.test(d$before, d$after, paired = TRUE): t = 4.6138103, df = 19, p = 0.0001894493
	//    t.test(d$before, d$after):                t = 1.4258592, df = 37.367, p = 0.1622102
	expect(state.tps[0].statistic).toBeCloseTo(4.6138103, 6);
	expect(state.tps[0].p).toBeCloseTo(0.0001894493, 9);
	expect(state.tps[1].statistic).toBeCloseTo(1.4258592, 6);
	expect(state.tps[1].p).toBeCloseTo(0.1622102, 6);
	expect(state.tps.flatMap((t) => t.warnings)).toEqual([]);
	expect(state.plots).toEqual([
		{ type: 'scatterplot', name: 'After against before, one point per person' },
		{ type: 'tableplot', name: 'Paired and unpaired p-values' }
	]);
	expect(state.notes.length).toBe(1);
	expect(state.notes[0]).toMatch(/^WORKFLOW: before and after \(paired\)\./);
	expect(state.notes[0]).toContain('Wilcoxon signed-rank');
	expect(state.notes[0]).not.toContain('—'); // no em-dash

	// On the canvas: the note, both test nodes and both plots are there to read.
	await expect(page.locator('.workflow-node-wrapper').first()).toBeVisible();
	await page.screenshot({ path: shotPath('08-paired-example-canvas') });

	// The paired node's panel: the paired t-test, its method line and the pairs it used.
	const pairedId = await page.evaluate(
		() => window.__core.tableProcesses.find((t) => t.args.design === 'paired').id
	);
	await page
		.locator(`.workflow-node-wrapper[data-node-id="tableprocess_${pairedId}"] .tp-title`)
		.click();
	await page.locator('button[aria-label="Open control panel"]').click();
	const panel = page.locator('.control-display');
	await expect(panel).toBeVisible();
	await expect(panel.getByTestId('method-line')).toHaveText(
		'Paired t-test, two-sided, on the row differences'
	);
	await expect(panel).toContainText('n = 20 complete pairs');
	await expectNoOverflow(panel);
	await panel.screenshot({ path: shotPath('09-paired-example-panel') });

	// The workspace: the scatter (one point per person) and the table of the two p-values.
	await page.click('[data-testid=nav-workspace-view]');
	await page.waitForTimeout(1800);
	const scatterId = await page.evaluate(
		() => window.__core.plots.find((p) => p.type === 'scatterplot').id
	);
	const scatter = page.locator(`svg[id="plot${scatterId}"]`);
	// One mark per person: the points layer draws all 20 as sub-paths of one path.
	const pointCount = await scatter.evaluate((el) =>
		Math.max(
			0,
			...[...el.querySelectorAll('path')]
				.filter((n) => !n.closest('[class*="axis-"]'))
				.map((n) => (n.getAttribute('d')?.match(/M/g) ?? []).length)
		)
	);
	expect(pointCount).toBe(20);
	await page.screenshot({ path: shotPath('10-paired-example-workspace') });
	expect(errors).toEqual([]);
});
