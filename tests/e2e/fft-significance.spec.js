import { test, expect } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expectNoOverflow } from './helpers.js';

// The Fourier plot's significance line (utils/fftSignificance.js), as a user meets it on the
// shipped FFT example, loaded as a session saved before the line existed (no thresholdline,
// signifAlpha or background): it reads as white noise, the Data tab says what the test is and
// reports g, m and p; the line is hidden until the Threshold eye is clicked; the Background
// select switches to the AR(1) red-noise curve (one undo step) and the tab then explains that
// test. A series added in the Data tab is NEW and starts with red noise. The panel fits at its
// default width (250 px) and its narrowest (200 px).
// Runs against a dev server (E2E_BASE_URL): it reads state through `window.__core`.
// Screenshots go to E2E_SHOTS (default test-results/fft-significance).

test.use({ viewport: { width: 1500, height: 1000 } });

const SHOTS = process.env.E2E_SHOTS || 'test-results/fft-significance';
mkdirSync(SHOTS, { recursive: true });

const DEMO = 'demo-fft-rhythm.json';
const LEGACY_URL = '/sessions/e2e/legacy-fft-rhythm.json';

/** The example as a session saved before v84.2 stored it: no line, alpha or background. */
function legacyExample() {
	const json = JSON.parse(readFileSync(path.join('static/sessions/demos', DEMO), 'utf8'));
	for (const plot of json.plots)
		for (const d of plot.plot?.data ?? []) {
			delete d.thresholdline;
			delete d.signifAlpha;
			delete d.background;
		}
	return JSON.stringify(json);
}

async function openFftExample(page, width, { legacy = true } = {}) {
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
	const svg = page.locator('svg[id="plot82"]');
	await expect(svg).toBeVisible();
	await svg.click({ position: { x: 5, y: 5 } });
	const open = page.locator('button[aria-label="Open control panel"]');
	if (await open.isVisible()) await open.click();
	await page.getByRole('tab', { name: 'Data' }).click();
	const panel = page.locator('.control-display');
	await expect(panel.getByTestId('fft-significance')).toBeVisible();
	return { panel, svg };
}

const series = (page) => page.evaluate(() => window.__core.plots[0].plot.data[0]);
const pathCount = (svg) => svg.locator('path').count();

for (const width of [250, 200]) {
	test(`FFT example: switch on the line, change the background (${width} px panel)`, async ({
		page
	}) => {
		const { panel, svg } = await openFftExample(page, width);

		// Saved with no background: white noise, as it was computed.
		expect((await series(page)).background).toBe('white');
		// White noise: what the test asks, and its numbers.
		const box = panel.getByTestId('fft-significance');
		await expect(box.getByTestId('fft-fisher')).toHaveText(
			/Largest\s+peak\s+\d+\.\d\d\s+h:\s+g\s+=\s+[\d.]+,\s+m\s+=\s+\d+,\s+p\s+(=|<)\s/
		);
		await expect(box).toContainText('uncorrelated noise');
		await expect(box).toContainText('Surrogate Test node');
		expect((await series(page)).thresholdline.draw).toBe(false);

		// Show the threshold line: one more path on the plot.
		const before = await pathCount(svg);
		await panel.getByRole('button', { name: 'Show threshold', exact: true }).click();
		await expect.poll(() => pathCount(svg)).toBeGreaterThan(before);
		expect((await series(page)).thresholdline.draw).toBe(true);
		await expectNoOverflow(panel);
		await panel.screenshot({ path: path.join(SHOTS, `panel-white-${width}.png`) });

		// Red noise: one undo step, the curve and its explanation.
		const undo = await page.evaluate(() => window.__history.undoStack.length);
		const background = panel.getByLabel('Background');
		await background.focus(); // as a user reaches it: the panel records from focus to change
		await background.selectOption('red');
		await expect(box.getByTestId('fft-red')).toHaveText(
			/Peak\s+\d+\.\d\d\s+h:\s+(above|below)\s+the\s+red-noise\s+line,\s+p\s+(=|<)\s.*\(lag-1\s+[-\d.]+\)/
		);
		await expect(box).toContainText('not corrected for the others');
		expect(await page.evaluate(() => window.__history.undoStack.length)).toBe(undo + 1);
		expect((await series(page)).background).toBe('red');
		await expectNoOverflow(panel);
		await panel.screenshot({ path: path.join(SHOTS, `panel-red-${width}.png`) });
		// Centred, so the panel's sticky tab bar does not cover the top of the box.
		await box.evaluate((el) => el.scrollIntoView({ block: 'center' }));
		await box.screenshot({ path: path.join(SHOTS, `significance-red-${width}.png`) });

		// The legend names the line.
		await page.evaluate(() => (window.__core.plots[0].plot.legend.show = true));
		await expect(svg.getByText(/threshold \(red noise, 5%\)/)).toBeVisible();
		await svg.screenshot({ path: path.join(SHOTS, `plot-red-${width}.png`) });

		// Undo puts the white line back.
		await page.evaluate(() => window.__history.undo());
		await expect.poll(async () => (await series(page)).background).toBe('white');
		await expect(svg.getByText(/threshold \(white noise, 5%\)/)).toBeVisible();
		await svg.screenshot({ path: path.join(SHOTS, `plot-white-${width}.png`) });
	});
}

// A NEW series starts with red noise; the saved one beside it keeps white.
for (const width of [250, 200]) {
	test(`FFT example: a new series tests against red noise (${width} px panel)`, async ({
		page
	}) => {
		// The example as saved before the setting (its shipped copy has stored red noise since
		// the demos were regenerated in v84.3), so its series reads white beside the new one.
		const { panel, svg } = await openFftExample(page, width);
		expect((await series(page)).background).toBe('white');
		await panel.getByRole('button', { name: 'Add a series' }).click();
		await expect.poll(() => page.evaluate(() => window.__core.plots[0].plot.data.length)).toBe(2);
		// Wire the new series to the same columns, as picking them in its selectors does.
		await page.evaluate(() => {
			const [a, b] = window.__core.plots[0].plot.data;
			b.y.refId = a.y.refId;
		});
		await expect
			.poll(() =>
				page.evaluate(() => {
					const d = window.__core.plots[0].plot.data[1];
					return { background: d.background, red: !!d.significance?.red };
				})
			)
			.toEqual({ background: 'red', red: true });
		await expect(panel.getByTestId('fft-red')).toHaveCount(1);
		// The saved series' line is hidden until its eye is clicked (first test); show it.
		await page.evaluate(() => {
			window.__core.plots[0].plot.data[0].thresholdline.draw = true;
			window.__core.plots[0].plot.legend.show = true;
		});
		await expect(svg.getByText(/threshold \(white noise, 5%\)/)).toBeVisible();
		await expect(svg.getByText(/threshold \(red noise, 5%\)/)).toBeVisible();
		await expectNoOverflow(panel);
		await svg.screenshot({ path: path.join(SHOTS, `plot-new-series-${width}.png`) });
	});
}

// Rhythmicity Analysis in FFT mode carries the same choice and reports the same tests. The
// example's node was saved before the setting existed, so it reads as white noise.
for (const width of [250, 200]) {
	test(`Rhythmicity Analysis FFT mode: background and alpha fit a ${width} px panel`, async ({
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
		const analysis = panel.locator('select').filter({ has: page.locator('option[value="fft"]') });
		await analysis.focus();
		await analysis.selectOption('fft');
		const background = panel.getByLabel('Background');
		await expect(background).toHaveValue('white');
		await background.focus();
		await background.selectOption('red');
		await expect(panel).toContainText('Red-noise p (red noise only)');
		await expect(panel.getByRole('spinbutton', { name: 'Alpha' })).toHaveValue('0.05');
		await expect
			.poll(() =>
				page.evaluate(
					() =>
						window.__core.tableProcesses.find((t) => t.name === 'RhythmicityAnalysis').args
							.fftBackground
				)
			)
			.toBe('red');
		await expectNoOverflow(panel);
		await panel.screenshot({ path: path.join(SHOTS, `rhythmicity-fft-${width}.png`) });
	});
}
