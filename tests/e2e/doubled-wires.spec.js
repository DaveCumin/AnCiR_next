import { test, expect } from '@playwright/test';
import path from 'node:path';
import { openApp } from './helpers.js';

// "Doubled" wires (2026-12-25). In "Temperature logger: is there a daily cycle?" the time and
// temperature columns each seemed to have two wires into the Rhythmicity Analysis node. There was
// one connection each; the second wire was on its way to the periodogram plot, and went behind
// the analysis exactly at the input port the first one ends on. The examples below had that
// layout (the data, the first analysis and the first plot in one row, a second plot of the same
// columns under it), so their analysis column now starts lower (nodeDemoBuilders addCaptionNote,
// `analysisDrop`).
//
// That no example draws two wires for ONE connection is checked for every shipped session in
// src/lib/_demos/demoNodeWarnings.suite.js (checkWires).
const EXAMPLES = [
	'demo-workflow-temperature-logger.json',
	'demo-workflow-free-running.json',
	'demo-workflow-circatidal.json',
	'demo-workflow-crepuscular.json',
	'demo-workflow-non24-blind.json',
	'demo-workflow-split-rhythm.json'
];
// A port dot is 12 px across: closer than this, a passing wire reads as ending at the port.
const CLEAR = 24;

/**
 * Runs in the page. Wires that pass behind a node they are not connected to, within `clear`
 * canvas px of one of its WIRED input ports.
 */
function wiresIntoOthersPorts(clear) {
	const inner = document.querySelector('.canvas-inner');
	const scale = new DOMMatrix(getComputedStyle(inner).transform).a || 1;
	const wires = [...document.querySelectorAll('.canvas-edges .edge-hit')].map((el) => {
		const [from, fromPort, to, toPort] = el.dataset.edgeKey.split('|');
		const m = el.getScreenCTM();
		const points = [];
		for (let s = 0; s <= el.getTotalLength(); s += 2)
			points.push(el.getPointAtLength(s).matrixTransform(m));
		return { from, to, toPort, name: `${from}|${fromPort} to ${to}|${toPort}`, points };
	});
	const wired = new Set(wires.map((w) => `${w.to}|${w.toPort}`));
	const out = [];
	for (const dot of document.querySelectorAll('.port-dot[data-port-dir="in"]')) {
		const { nodeId, portName } = dot.dataset;
		if (!wired.has(`${nodeId}|${portName}`)) continue;
		const r = dot.getBoundingClientRect();
		const x = r.left + r.width / 2;
		const y = r.top + r.height / 2;
		for (const w of wires) {
			if (w.from === nodeId || w.to === nodeId) continue;
			const near = Math.min(...w.points.map((p) => Math.hypot(p.x - x, p.y - y))) / scale;
			if (near < clear)
				out.push(`${w.name} passes ${near.toFixed(0)} px from ${nodeId}|${portName}`);
		}
	}
	return { count: wires.length, out };
}

for (const file of EXAMPLES) {
	test(`${file}: no wire runs into an input port it does not end on`, async ({ page }) => {
		await page.setViewportSize({ width: 1440, height: 900 });
		await openApp(page);
		await page.locator('button.primary-card', { hasText: 'Import data' }).click();
		const [chooser] = await Promise.all([
			page.waitForEvent('filechooser'),
			page.locator('button.dialog-button', { hasText: /Choose File|Change file/ }).click()
		]);
		await chooser.setFiles(path.resolve('static/sessions/demos', file));
		await expect(page.locator('.workflow-node-wrapper').first()).toBeVisible({ timeout: 60_000 });
		await expect(page.locator('[data-load-phase]')).toHaveCount(0, { timeout: 60_000 });
		// The result sentence sets how far down its card the analysis' ports sit.
		await expect
			.poll(async () => (await page.evaluate(wiresIntoOthersPorts, CLEAR)).count)
			.toBeGreaterThan(4);
		await expect
			.poll(async () => (await page.evaluate(wiresIntoOthersPorts, CLEAR)).out, { timeout: 10_000 })
			.toEqual([]);
	});
}
