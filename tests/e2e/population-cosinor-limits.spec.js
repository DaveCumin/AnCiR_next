import { test, expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expectNoOverflow } from './helpers.js';

// The Population cosinor's "Amplitude and acrophase limits" setting, as a user meets it: open
// the shipped Population cosinor example, open the node's panel, switch the limits from Joint
// to Separate, read the narrower limits and the relabelled results and sentence, check the
// panel fits at 250 and 200 px in both modes, then undo with the keyboard and see the joint
// limits come back. The separate values are the ones R cosinor2 0.2.1 gives for the example's
// ten individuals (amplitude 2.435 to 3.273, acrophase 13.65 to 15.11 h; see the handbook's
// Chapter 7 worked example).
// Screenshots go to E2E_SHOTS (default test-results/population-cosinor-limits).
// Runs against a dev server (E2E_BASE_URL): it reads load state through `window.__core`.

test.use({ viewport: { width: 1500, height: 1000 } });

const SHOTS = process.env.E2E_SHOTS || 'test-results/population-cosinor-limits';
mkdirSync(SHOTS, { recursive: true });

const DEMO = '/sessions/demos/demo-tp-populationcosinor.json';

/** The values the Population cosinor node's ports hold now, by out key. */
const portValues = (page) =>
	page.evaluate(() => {
		const tp = window.__core.tableProcesses.find((t) => t.name === 'PopulationCosinor');
		const out = {};
		for (const [key, colId] of Object.entries(tp.args.out)) {
			out[key] = window.__core.data.find((c) => c.id === colId)?.getData?.()?.[0] ?? null;
		}
		return out;
	});
const limitsArg = (page) =>
	page.evaluate(
		() => window.__core.tableProcesses.find((t) => t.name === 'PopulationCosinor').args.limits
	);

test('switch to separate limits, read the narrower relabelled limits, undo restores joint', async ({
	page
}) => {
	const errors = [];
	page.on('pageerror', (e) => errors.push(String(e)));
	page.on('console', (m) => {
		if (m.type() === 'error' && !/cloudflareinsights|ERR_FAILED/.test(m.text()))
			errors.push(m.text());
	});
	await page.routeWebSocket(/.*/, () => {}); // no live reload mid-test
	await page.goto(`/?loadFromURL=${encodeURIComponent(DEMO)}`);
	await page.waitForFunction(
		() =>
			window.__core &&
			window.__core.tableProcesses?.length &&
			!window.__appState.loadingState.isLoading,
		null,
		{ timeout: 60_000 }
	);
	const tpId = await page.evaluate(
		() => window.__core.tableProcesses.find((t) => t.name === 'PopulationCosinor').id
	);
	// A session saved before the setting existed reads as joint.
	expect(await limitsArg(page)).toBe('joint');
	await expect.poll(async () => (await portValues(page)).amplitude_ciLow).toBeGreaterThan(0);
	const joint = await portValues(page);
	expect(joint.amplitude_ciLow).toBeCloseTo(2.27, 2);
	expect(joint.amplitude_ciHigh).toBeCloseTo(3.444, 3);

	const wrapper = page.locator(`.workflow-node-wrapper[data-node-id="tableprocess_${tpId}"]`);
	await wrapper.locator('.tp-title').first().click();
	await page.locator('button[aria-label="Open control panel"]').click();
	const panel = page.locator('.control-display');
	await expect(panel).toBeVisible();

	const select = panel.getByRole('combobox', { name: 'Amplitude and acrophase limits' });
	await expect(select).toHaveValue('joint');
	await expect(select).toHaveAttribute('title', /^Joint: .*Wider and conservative/);
	const limits = panel.locator('.params .param .limits');
	const sentence = panel.getByTestId('popcosinor-sentence');
	await expect(limits).toHaveText([
		/^95% CI 9\.492 to 10\.93$/,
		/^95% joint CI 2\.27 to 3\.444$/,
		/^95% joint CI 13\.37 to 15\.42$/
	]);
	await expect(sentence).toContainText('amplitude 2.854 (95% joint CI 2.27 to 3.444)');
	await panel.screenshot({ path: path.join(SHOTS, '01-joint-panel-250.png') });

	// --- switch to separate ---
	await select.selectOption('separate');
	await expect.poll(() => limitsArg(page)).toBe('separate');
	await expect(limits).toHaveText([
		/^95% CI 9\.492 to 10\.93$/,
		/^95% separate CI 2\.435 to 3\.273$/,
		/^95% separate CI 13\.65 to 15\.11$/
	]);
	await expect(sentence).toContainText('amplitude 2.854 (95% separate CI 2.435 to 3.273)');
	await expect(sentence).toContainText('acrophase 14.36 h (95% separate CI 13.65 to 15.11 h)');
	await expect(panel.getByText(/The amplitude and acrophase limits are separate/)).toBeVisible();
	await expect(panel.locator('.warn')).toHaveCount(0);
	const sep = await portValues(page);
	expect(sep.amplitude_ciLow).toBeGreaterThan(joint.amplitude_ciLow);
	expect(sep.amplitude_ciHigh).toBeLessThan(joint.amplitude_ciHigh);
	expect(sep.acrophase_ciLow).toBeGreaterThan(joint.acrophase_ciLow);
	expect(sep.acrophase_ciHigh).toBeLessThan(joint.acrophase_ciHigh);
	// Same MESOR interval and the same test.
	expect(sep.mesor_ciLow).toBe(joint.mesor_ciLow);
	expect(sep.F).toBe(joint.F);
	await page.screenshot({ path: path.join(SHOTS, '02-separate.png') });

	// --- the panel fits at its default width and at its narrowest ---
	for (const width of [250, 200]) {
		await page.evaluate((w) => (window.__appState.widthControlPanel = w), width);
		await page.waitForTimeout(300);
		await expectNoOverflow(panel);
		await panel.screenshot({ path: path.join(SHOTS, `03-separate-panel-${width}.png`) });
	}
	await page.evaluate(() => (window.__appState.widthControlPanel = 250));

	// --- undo with the keyboard ---
	await page.locator('.workflow-editor').click({ position: { x: 700, y: 20 } });
	await page.keyboard.press('ControlOrMeta+z');
	await expect.poll(() => limitsArg(page)).toBe('joint');
	// Clicking the canvas cleared the selection; back to the node, as a user would click.
	await wrapper.locator('.tp-title').first().click();
	await expect(select).toHaveValue('joint');
	await expect(limits).toHaveText([
		/^95% CI 9\.492 to 10\.93$/,
		/^95% joint CI 2\.27 to 3\.444$/,
		/^95% joint CI 13\.37 to 15\.42$/
	]);
	await expect.poll(() => portValues(page)).toEqual(joint);
	for (const width of [200]) {
		await page.evaluate((w) => (window.__appState.widthControlPanel = w), width);
		await page.waitForTimeout(300);
		await expectNoOverflow(panel);
		await panel.screenshot({ path: path.join(SHOTS, `04-undone-joint-panel-${width}.png`) });
	}
	expect(errors).toEqual([]);
});
