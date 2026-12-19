import { test, expect } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expectNoOverflow } from './helpers.js';

// The Periodogram's Lomb-Scargle significance (utils/lombScargleSignificance.js), as a user
// meets it on the shipped periodogram example, loaded as a session saved before the
// significance settings existed (no lsAlpha or background): it reads as white noise, the Data
// tab says what the white-noise line tests (Baluev 2008) and points to the Surrogate Test node;
// the line is hidden until its Show eye is clicked; Alpha moves it; the Background select
// switches to REDFIT's red-noise curve and dotted AR(1) background (one undo step), the tab
// then explains the per-period test and gives the peak's red-noise p, and the legend names
// both curves. A series added in the Data tab is NEW and starts with red noise, beside the
// saved series, which keeps white. The panel fits at its default width (250 px) and its
// narrowest (200 px).
// Runs against a dev server (E2E_BASE_URL): it reads state through `window.__core`.
// Screenshots go to E2E_SHOTS (default test-results/periodogram-significance).

test.use({ viewport: { width: 1500, height: 1000 } });

const SHOTS = process.env.E2E_SHOTS || 'test-results/periodogram-significance';
mkdirSync(SHOTS, { recursive: true });

const DEMO = 'demo-periodogram-rhythm.json';
const LEGACY_URL = '/sessions/e2e/legacy-periodogram-rhythm.json';

/** The example as a session saved before v84.2 stored it: no lsAlpha, background or style. */
function legacyExample() {
	const json = JSON.parse(readFileSync(path.join('static/sessions/demos', DEMO), 'utf8'));
	for (const plot of json.plots)
		for (const d of plot.plot?.data ?? []) {
			delete d.lsAlpha;
			delete d.background;
			delete d.backgroundline;
		}
	return JSON.stringify(json);
}

async function openExample(page, width, { legacy = true } = {}) {
	await page.routeWebSocket(/.*/, () => {}); // no live reload mid-test
	await page.route(`**${LEGACY_URL}`, (route) =>
		route.fulfill({ contentType: 'application/json', body: legacyExample() })
	);
	const url = legacy ? LEGACY_URL : `/sessions/demos/${DEMO}`;
	await page.goto(`/?loadFromURL=${encodeURIComponent(url)}`);
	await page.waitForFunction(
		() => window.__core?.plots?.length && !window.__appState.loadingState.isLoading,
		null,
		{ timeout: 60_000 }
	);
	await page.evaluate((w) => (window.__appState.widthControlPanel = w), width);
	await page.getByTestId('nav-workspace-view').click();
	const svg = page.locator('svg[id="plot80"]');
	await expect(svg).toBeVisible();
	await svg.click({ position: { x: 5, y: 5 } });
	const open = page.locator('button[aria-label="Open control panel"]');
	if (await open.isVisible()) await open.click();
	await page.getByRole('tab', { name: 'Data' }).click();
	const panel = page.locator('.control-display');
	await expect(panel.getByTestId('periodogram-significance-note')).toBeVisible();
	return { panel, svg };
}

// A series' fields, read in the page (the class's $state fields do not serialise).
const series = (page) =>
	page.evaluate(() => {
		const d = window.__core.plots[0].plot.data[0];
		return { background: d.background, lsAlpha: d.lsAlpha, lineShown: d.thresholdline.draw };
	});
const pathCount = (svg) => svg.locator('path').count();

for (const width of [250, 200]) {
	test(`Periodogram example: white-noise line, alpha, red noise (${width} px panel)`, async ({
		page
	}) => {
		const { panel, svg } = await openExample(page, width);
		const note = panel.getByTestId('periodogram-significance-note');

		// Saved with no background: white noise, as it was computed.
		expect((await series(page)).background).toBe('white');
		await expect(panel.getByTestId('periodogram-background')).toHaveValue('white');
		// White noise: what the line tests, the caveat and the resampling alternative.
		await expect(note).toContainText('uncorrelated (white) noise');
		await expect(note).toContainText('Baluev 2008');
		await expect(note).toContainText('this line is optimistic');
		await expect(note).toContainText('Surrogate Test node');
		expect((await series(page)).lineShown).toBe(false);
		await expect(panel.getByText(/Peak p \(family-wise\)/)).toBeVisible();

		// Show the white-noise line: one more path on the plot, flat at the Baluev level.
		const before = await pathCount(svg);
		await panel.getByRole('button', { name: 'Show white-noise line', exact: true }).click();
		await expect.poll(() => pathCount(svg)).toBeGreaterThan(before);
		const level = () => page.evaluate(() => window.__core.plots[0].plot.data[0].significance.level);
		const at5 = await level();
		expect(at5).toBeGreaterThan(0);

		// A smaller alpha raises the line.
		const alpha = panel.getByRole('spinbutton', { name: 'Alpha' });
		await alpha.fill('0.01');
		await alpha.press('Tab');
		await expect.poll(level).toBeGreaterThan(at5);
		await expectNoOverflow(panel);
		await panel.screenshot({ path: path.join(SHOTS, `panel-white-${width}.png`) });
		await page.evaluate(() => (window.__core.plots[0].plot.legend.show = true));
		await expect(svg.getByText(/white-noise threshold/)).toBeVisible();
		await svg.screenshot({ path: path.join(SHOTS, `plot-white-${width}.png`) });

		// Red noise: one undo step, the curves, their explanation and the peak's red-noise p.
		const undo = await page.evaluate(() => window.__history.undoStack.length);
		const background = panel.getByTestId('periodogram-background');
		await expect(background).toHaveValue('white');
		await background.focus(); // as a user reaches it: the panel records from focus to change
		await background.selectOption('red');
		await expect(panel.getByTestId('periodogram-red-p')).toHaveText(
			/Red-noise p \(this period only\): (<\s*)?[\d.e-]+\s+\((above|not significant: below) the red-noise curve\)/
		);
		await expect(note).toContainText('per-period test, not corrected for the many periods');
		await expect(note).toContainText(/tau [\d.]+ h/);
		expect(await page.evaluate(() => window.__history.undoStack.length)).toBe(undo + 1);
		expect((await series(page)).background).toBe('red');
		await expect(svg.getByText(/red noise 99% \(per period\)/)).toBeVisible();
		await expect(svg.getByText(/AR\(1\) background/)).toBeVisible();
		await expectNoOverflow(panel);
		await panel.screenshot({ path: path.join(SHOTS, `panel-red-${width}.png`) });
		// The settings and their explanation, centred so the sticky tab bar does not cover them.
		await background.evaluate((el) => el.scrollIntoView({ block: 'center' }));
		await panel.screenshot({ path: path.join(SHOTS, `controls-red-${width}.png`) });
		await svg.screenshot({ path: path.join(SHOTS, `plot-red-${width}.png`) });

		// Undo puts the white line back.
		await page.evaluate(() => window.__history.undo());
		await expect.poll(async () => (await series(page)).background).toBe('white');
		// (The legend was switched on outside the history, so the undo restored it off.)
		await page.evaluate(() => (window.__core.plots[0].plot.legend.show = true));
		await expect(svg.getByText(/white-noise threshold/)).toBeVisible();
		await expect(svg.getByText(/AR\(1\) background/)).toHaveCount(0);
	});
}

// A NEW series starts with red noise; the saved one beside it keeps white.
for (const width of [250, 200]) {
	test(`Periodogram example: a new series tests against red noise (${width} px panel)`, async ({
		page
	}) => {
		// The example as saved before the setting (its shipped copy has stored red noise since the
		// demos were regenerated in v84.3), so its series reads white beside the new one.
		const { panel, svg } = await openExample(page, width);
		expect((await series(page)).background).toBe('white');
		// The user sets the period axis to start at 1 h, below the 2 h Nyquist period of these
		// hourly samples. (The automatic range never goes below the Nyquist period since v84.6,
		// so without this the axis starts at 2 h and there is nothing below it to explain.)
		await page.evaluate(() => (window.__core.plots[0].plot.periodlimsIN = [1, 30]));
		await panel.getByRole('button', { name: 'Add a series' }).click();
		await expect.poll(() => page.evaluate(() => window.__core.plots[0].plot.data.length)).toBe(2);
		// Wire the new series to the same columns, as picking them in its selectors does.
		await page.evaluate(() => {
			const [a, b] = window.__core.plots[0].plot.data;
			b.y.refId = a.y.refId;
		});
		const added = () =>
			page.evaluate(() => {
				const d = window.__core.plots[0].plot.data[1];
				return { background: d.background, curve: !!d.significanceCurve, bg: !!d.backgroundCurve };
			});
		await expect.poll(added).toEqual({ background: 'red', curve: true, bg: true });
		// The display starts at 1 h (set above). Below the 2 h Nyquist period the red curve was
		// the alias of a long period (57.9 at 1.01 h, the alias of 101 h): it is now a gap, the
		// curve starts at 2 h with no spike, and the Data tab says why.
		const curve = await page.evaluate(() => {
			const d = window.__core.plots[0].plot.data[1];
			return d.periodData.x.map((p, i) => [p, d.significanceCurve[i]]);
		});
		// Periods below 2 h are computed (else the gap check below checks nothing).
		expect(curve.filter(([p]) => p < 2).length).toBeGreaterThan(0);
		for (const [p, v] of curve) {
			if (p < 2) expect(v ?? NaN).toBeNaN();
			else if (p <= 30) expect(v).toBeLessThan(10);
		}
		await expect(panel.getByTestId('periodogram-red-noise-nyquist-note')).toContainText(
			'twice the sampling interval (the Nyquist period)'
		);
		const selects = panel.getByTestId('periodogram-background');
		await expect(selects).toHaveCount(2);
		await expect(selects.nth(0)).toHaveValue('white');
		await expect(selects.nth(1)).toHaveValue('red');
		await expect(panel.getByTestId('periodogram-red-p')).toHaveCount(1);
		// The saved series' line is hidden until its eye is clicked (first test); show it.
		await page.evaluate(() => {
			window.__core.plots[0].plot.data[0].thresholdline.draw = true;
			window.__core.plots[0].plot.legend.show = true;
		});
		await expect(svg.getByText(/white-noise threshold/)).toBeVisible();
		await expect(svg.getByText(/red noise 95% \(per period\)/)).toBeVisible();
		await expect(svg.getByText(/AR\(1\) background/)).toBeVisible();
		await expectNoOverflow(panel);
		await svg.screenshot({ path: path.join(SHOTS, `plot-new-series-${width}.png`) });
	});
}

// Rhythmicity Analysis carries the same choice and reports the threshold power. The example's
// node was saved before the setting existed, so it reads as white noise.
for (const width of [250, 200]) {
	test(`Rhythmicity Analysis: Lomb-Scargle background and alpha fit a ${width} px panel`, async ({
		page
	}) => {
		await page.routeWebSocket(/.*/, () => {});
		await page.goto(
			`/?loadFromURL=${encodeURIComponent('/sessions/demos/demo-tp-rhythmicityanalysis.json')}`
		);
		await page.waitForFunction(
			() => window.__core?.tableProcesses?.length && !window.__appState.loadingState.isLoading,
			null,
			{ timeout: 60_000 }
		);
		await page.evaluate((w) => (window.__appState.widthControlPanel = w), width);
		await page
			.locator('.workflow-node-wrapper[data-node-id="tableprocess_84"] .tp-title')
			.first()
			.click();
		await page.locator('button[aria-label="Open control panel"]').click();
		const panel = page.locator('.control-display');
		await expect(panel).toBeVisible();
		await expect(panel.getByTestId('rhythmicity-significance-note')).toContainText(
			'White-noise threshold power'
		);
		await expect(panel).toContainText(/White-noise threshold power: [\d.]+/);
		const background = panel.getByLabel('Background');
		await expect(background).toHaveValue('white');
		await background.focus();
		await background.selectOption('red');
		await expect(panel.getByTestId('rhythmicity-significance-note')).toContainText(
			'at that one period only'
		);
		await expect(panel).toContainText(/Red-noise persistence tau \((h|x units)\): [\d.]+/);
		await expect
			.poll(() =>
				page.evaluate(
					() =>
						window.__core.tableProcesses.find((t) => t.name === 'RhythmicityAnalysis').args
							.pgBackground
				)
			)
			.toBe('red');
		await expectNoOverflow(panel);
		await panel.screenshot({ path: path.join(SHOTS, `rhythmicity-ls-${width}.png`) });
	});
}
