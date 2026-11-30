import { test, expect } from '@playwright/test';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expectNoOverflow, openApp } from './helpers.js';

// Population cosinor, as a user meets it: add the node from the palette (found by a search
// synonym), wire it by dragging from a multi-series fixed-period Cosinor's metric outputs, read
// the result sentence and values, undo and redo the last wire, check the panel fits at 250 and
// 200 px, then save the session and open the saved file again.
//
// Starts from the shipped Population cosinor example (ten simulated individuals and one Cosinor
// fitting all ten at 24 h), whose own Population cosinor node gives the numbers a freshly wired
// node must reproduce. Screenshots go to E2E_SHOTS (default test-results/population-cosinor).
// Runs against a dev server (E2E_BASE_URL): it reads load state through `window.__core`.

test.use({ viewport: { width: 1700, height: 1500 } });
test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium: save dialog API');

const SHOTS = process.env.E2E_SHOTS || 'test-results/population-cosinor';
mkdirSync(SHOTS, { recursive: true });
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `${name}.png`) });

const DEMO = '/sessions/demos/demo-tp-populationcosinor.json';
const SENTENCE =
	/^Population cosinor, k = 10: MESOR [\d.]+ \(95% CI [\d.]+ to [\d.]+\), amplitude [\d.]+ \(95% joint CI [\d.]+ to [\d.]+\), acrophase [\d.]+ h \(95% joint CI [\d.]+ to [\d.]+ h\); zero-amplitude test F\(2, 8\) = [\d.]+, p = [\d.e-]+\.$/;

/** Replace the save dialog with a recorder (the dialog cannot be driven headless). */
function stubSaveDialog() {
	window.__writes = [];
	window.showSaveFilePicker = async (opts) => {
		const name = opts?.suggestedName ?? 'unnamed.ancir';
		return {
			kind: 'file',
			name,
			queryPermission: async () => 'granted',
			requestPermission: async () => 'granted',
			createWritable: async () => {
				let text = '';
				return {
					write: async (blob) => {
						text = typeof blob === 'string' ? blob : await blob.text();
					},
					close: async () => {
						window.__writes.push({ name, text });
					},
					abort: async () => {}
				};
			}
		};
	};
}

const loaded = (page) =>
	page.waitForFunction(
		() =>
			window.__core &&
			window.__core.tableProcesses?.length &&
			!window.__appState.loadingState.isLoading,
		null,
		{ timeout: 60_000 }
	);

const port = (page, nodeId, name, dir) =>
	page.locator(
		`.port-dot[data-node-id="${nodeId}"][data-port-name="${name}"][data-port-dir="${dir}"]`
	);

/** Drag a wire from one port dot to another, as a mouse user does. */
async function dragWire(page, from, to) {
	await from.scrollIntoViewIfNeeded();
	const a = await from.boundingBox();
	const b = await to.boundingBox();
	await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
	await page.mouse.down();
	await page.mouse.move(a.x + a.width / 2 + 20, a.y + a.height / 2 + 5, { steps: 4 });
	await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
	await page.mouse.up();
}

/** The values a Population cosinor node's ports hold now, by out key. */
const portValues = (page, tpId) =>
	page.evaluate((id) => {
		const tp = window.__core.tableProcesses.find((t) => t.id === id);
		const out = {};
		for (const [key, colId] of Object.entries(tp.args.out)) {
			out[key] = window.__core.data.find((c) => c.id === colId)?.getData?.()?.[0] ?? null;
		}
		return out;
	}, tpId);

test('add from the palette, wire to a Cosinor, read the result, undo, redo, save and reopen', async ({
	page
}) => {
	const errors = [];
	page.on('pageerror', (e) => errors.push(String(e)));
	page.on('console', (m) => {
		if (m.type() === 'error' && !/cloudflareinsights|ERR_FAILED/.test(m.text()))
			errors.push(m.text());
	});
	await page.routeWebSocket(/.*/, () => {}); // no live reload mid-test
	await page.addInitScript(stubSaveDialog);
	await page.goto(`/?loadFromURL=${encodeURIComponent(DEMO)}`);
	await loaded(page);

	const ids = await page.evaluate(() =>
		Object.fromEntries(window.__core.tableProcesses.map((t) => [t.name, t.id]))
	);
	const cosinorNode = `tableprocess_${ids.Cosinor}`;
	const cosinorOut = await page.evaluate(
		(id) => ({ ...window.__core.tableProcesses.find((t) => t.id === id).args.out }),
		ids.Cosinor
	);
	const reference = await portValues(page, ids.PopulationCosinor);
	expect(reference.k).toBe(10);

	// --- add from the palette, found by a search synonym ---
	await page.locator('.np-trigger').click();
	await page.keyboard.type('zero amplitude');
	const tile = page.locator('.np-item', { hasText: 'Population cosinor' });
	await expect(tile).toHaveCount(1);
	await shot(page, '01-palette-search');
	await tile.click();
	await expect
		.poll(() =>
			page.evaluate(
				() => window.__core.tableProcesses.filter((t) => t.name === 'PopulationCosinor').length
			)
		)
		.toBe(2);
	const newId = await page.evaluate(() =>
		Math.max(
			...window.__core.tableProcesses.filter((t) => t.name === 'PopulationCosinor').map((t) => t.id)
		)
	);
	const node = `tableprocess_${newId}`;
	const wrapper = page.locator(`.workflow-node-wrapper[data-node-id="${node}"]`);
	await expect(wrapper).toBeVisible();

	// Move the new node clear of the others (it lands where the user is looking).
	const label = wrapper.locator('.tp-title').first();
	const lb = await label.boundingBox();
	await page.mouse.move(lb.x + lb.width / 2, lb.y + lb.height / 2);
	await page.mouse.down();
	await page.mouse.move(lb.x + 200, lb.y + 300, { steps: 6 });
	await page.mouse.move(1250, 830, { steps: 12 });
	await page.mouse.up();
	await page.waitForTimeout(300);
	await shot(page, '02-node-added');

	// --- an unwired node says what to wire ---
	await label.click();
	await page.locator('button[aria-label="Open control panel"]').click();
	const panel = page.locator('.control-display');
	await expect(panel).toBeVisible();
	await expect(panel.getByText(/Wire an amplitude and an acrophase column/)).toBeVisible();
	await expect(panel.getByTestId('popcosinor-sentence')).toHaveCount(0);

	// --- wire by dragging: MESOR, period, amplitude, then acrophase last ---
	const wire = async (outKey, inName) => {
		await dragWire(
			page,
			port(page, cosinorNode, `col_${cosinorOut[outKey]}`, 'out'),
			port(page, node, inName, 'in')
		);
		await expect
			.poll(() =>
				page.evaluate(
					([id, key]) => window.__core.tableProcesses.find((t) => t.id === id).args[key],
					[newId, inName]
				)
			)
			.toBe(cosinorOut[outKey]);
	};
	await wire('mesor', 'mesorIN');
	await wire('period', 'periodIN');
	await wire('amplitude', 'amplitudeIN');
	// Dragging from the Cosinor selected it; back to the new node, as a user would click.
	await label.click();
	await expect(panel.getByText('Period from the period column')).toHaveCount(0);
	await expect(panel.getByTestId('popcosinor-sentence')).toHaveCount(0);
	await wire('acrophase', 'acrophaseIN');
	await label.click();

	// --- the sentence and the values ---
	const sentence = panel.getByTestId('popcosinor-sentence');
	await expect(sentence).toHaveText(SENTENCE);
	await expect(panel.getByText('Period from the period column: 24 h.')).toBeVisible();
	await expect(panel.locator('.warn')).toHaveCount(0);
	const text = await sentence.innerText();
	// The freshly wired node reproduces the example's own node, port for port.
	await expect.poll(() => portValues(page, newId)).toEqual(reference);
	const values = await portValues(page, newId);
	expect(values.df1).toBe(2);
	expect(values.df2).toBe(8);
	expect(values.pvalue).toBeLessThan(0.001);
	expect(values.amplitude_ciLow).toBeLessThan(values.amplitude);
	expect(values.amplitude_ciHigh).toBeGreaterThan(values.amplitude);
	expect(values.acrophase_ciLow).toBeLessThan(values.acrophase);
	expect(values.acrophase_ciHigh).toBeGreaterThan(values.acrophase);
	// The results: one block per parameter, its estimate and its limits, nothing cut off.
	const params = panel.locator('.params .param');
	await expect(params.locator('dt')).toHaveText(['MESOR', 'Amplitude', 'Acrophase (h)']);
	await expect(params.locator('.limits')).toHaveText([
		/^95% CI [\d.]+ to [\d.]+$/,
		/^95% joint CI [\d.]+ to [\d.]+$/,
		/^95% joint CI [\d.]+ to [\d.]+$/
	]);
	await expect(panel.locator('.stats .stat')).toHaveText([
		/^k = 10$/,
		/^F\(2, 8\) = [\d.]+\s*$/,
		/^p = [\d.e-]+\s*$/
	]);
	await shot(page, '03-wired');
	await panel.screenshot({ path: path.join(SHOTS, '03-panel-250.png') });

	// --- the panel fits at its default width and at its narrowest ---
	for (const width of [250, 200]) {
		await page.evaluate((w) => (window.__appState.widthControlPanel = w), width);
		await page.waitForTimeout(300);
		await expectNoOverflow(panel);
		await panel.screenshot({ path: path.join(SHOTS, `04-panel-${width}.png`) });
	}
	await page.evaluate(() => (window.__appState.widthControlPanel = 250));

	// --- undo the last wire, then redo it ---
	await page.locator('.workflow-editor').click({ position: { x: 700, y: 20 } });
	await page.keyboard.press('ControlOrMeta+z');
	await expect
		.poll(() =>
			page.evaluate(
				(id) => window.__core.tableProcesses.find((t) => t.id === id).args.acrophaseIN,
				newId
			)
		)
		.toBe(-1);
	await wrapper.locator('.tp-title').first().click();
	await expect(panel.getByTestId('popcosinor-sentence')).toHaveCount(0);
	// Not wired: every port is blank again, none keeps the earlier result.
	await expect.poll(async () => (await portValues(page, newId)).F).toBeNaN();
	await shot(page, '05-undone');
	await page.locator('.workflow-editor').click({ position: { x: 700, y: 20 } });
	await page.keyboard.press('ControlOrMeta+Shift+z');
	await expect
		.poll(() =>
			page.evaluate(
				(id) => window.__core.tableProcesses.find((t) => t.id === id).args.acrophaseIN,
				newId
			)
		)
		.toBe(cosinorOut.acrophase);
	await wrapper.locator('.tp-title').first().click();
	await expect(panel.getByTestId('popcosinor-sentence')).toHaveText(text);
	await expect.poll(() => portValues(page, newId)).toEqual(reference);
	await shot(page, '06-redone');

	// --- save, then open the saved file in a fresh page ---
	await page.keyboard.press('ControlOrMeta+s');
	await expect.poll(() => page.evaluate(() => window.__writes.length)).toBe(1);
	const [saved] = await page.evaluate(() => window.__writes);
	const dir = mkdtempSync(path.join(tmpdir(), 'popcosinor-'));
	try {
		const file = path.join(dir, 'population-cosinor-e2e.json');
		writeFileSync(file, saved.text, 'utf8');
		const fresh = await page.context().newPage();
		await fresh.routeWebSocket(/.*/, () => {});
		await openApp(fresh);
		await fresh.locator('button.primary-card', { hasText: 'Import data' }).click();
		const [chooser] = await Promise.all([
			fresh.waitForEvent('filechooser'),
			fresh.locator('button.dialog-button', { hasText: /Choose File|Change file/ }).click()
		]);
		await chooser.setFiles(file);
		await loaded(fresh);
		await expect
			.poll(() =>
				fresh.evaluate(
					() => window.__core.tableProcesses.filter((t) => t.name === 'PopulationCosinor').length
				)
			)
			.toBe(2);
		// Same wiring, same numbers, same sentence.
		const reopenedArgs = await fresh.evaluate((id) => {
			const a = window.__core.tableProcesses.find((t) => t.id === id).args;
			return [a.mesorIN, a.amplitudeIN, a.acrophaseIN, a.periodIN, a.unit];
		}, newId);
		expect(reopenedArgs).toEqual([
			cosinorOut.mesor,
			cosinorOut.amplitude,
			cosinorOut.acrophase,
			cosinorOut.period,
			'hours'
		]);
		const reopenedWrapper = fresh.locator(`.workflow-node-wrapper[data-node-id="${node}"]`);
		await reopenedWrapper.locator('.tp-title').first().click();
		// The saved session reopens with the control panel as it was left: open.
		const reopenedPanel = fresh.locator('.control-display');
		await expect(reopenedPanel).toBeVisible();
		await expect(reopenedPanel.getByTestId('popcosinor-sentence')).toHaveText(text);
		await expect.poll(() => portValues(fresh, newId)).toEqual(reference);
		// The load overlay has gone and the panel has finished sliding in.
		await expect(fresh.getByText('Finalising')).toHaveCount(0);
		await fresh.waitForTimeout(600);
		await expectNoOverflow(reopenedPanel);
		await fresh.screenshot({ path: path.join(SHOTS, '07-reopened.png') });
		await fresh.close();
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
	expect(errors).toEqual([]);
});
