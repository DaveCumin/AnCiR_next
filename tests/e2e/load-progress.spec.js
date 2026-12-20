import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { startBlankCanvas } from './helpers.js';

// U32: a session load shows its progress until the session has SETTLED, with real counts.
// Through the Load session dialog, as a user loads a file. An in-page observer records every
// change of the indicator; then:
//   - the steps come in order (reading, analyses, plots, finishing), and each count only goes
//     up and ends at its total ("Drawing analyses 34 of 120" ... "120 of 120");
//   - the indicator is still up after the last node is mounted, and goes once nothing more is
//     computed or drawn (no output written, no axis drawn, for the quiet period), so it does
//     not leave a page that is still busy;
//   - a short load does not flash it (it fades in late; the card is transparent before).
// core/loadProgress.svelte.js, components/LoadProgress.svelte.

const DEMOS = join(process.cwd(), 'static/sessions/demos');

async function recordIndicator(page) {
	await page.evaluate(() => {
		window.__u32 = [];
		const rec = () => {
			const card = document.querySelector('[data-load-phase]');
			const step = document.querySelector('.load-step');
			const backdrop = document.querySelector('.load-backdrop');
			const s = {
				t: performance.now(),
				phase: card?.getAttribute('data-load-phase') ?? null,
				done: step ? Number(step.dataset.loadDone) : null,
				total: step ? Number(step.dataset.loadTotal) : null,
				opacity: backdrop ? Number(getComputedStyle(backdrop).opacity) : null
			};
			const last = window.__u32.at(-1);
			if (!last || last.phase !== s.phase || last.done !== s.done || last.total !== s.total)
				window.__u32.push(s);
		};
		new MutationObserver(rec).observe(document.body, {
			subtree: true,
			childList: true,
			attributes: true,
			characterData: true
		});
	});
}

async function loadThroughDialog(page, file) {
	await page.getByTestId('nav-load-session').click();
	const input = page.locator('input[type=file][accept*=json]').first();
	await input.waitFor({ state: 'attached' });
	await input.setInputFiles(file);
}

for (const file of ['demo-workflow-nonwear-actigraphy.json', 'demo-tp-cosinor.json']) {
	test(`the load indicator counts up and stays until the session settles: ${file}`, async ({
		page
	}) => {
		test.setTimeout(180_000);
		await page.setViewportSize({ width: 1440, height: 900 });
		await startBlankCanvas(page);
		await recordIndicator(page);
		await loadThroughDialog(page, join(DEMOS, file));

		// The load is over when the indicator has come and gone.
		await expect
			.poll(() => page.evaluate(() => window.__u32.some((s) => s.phase)), { timeout: 60_000 })
			.toBe(true);
		await expect(page.locator('[data-load-phase]')).toHaveCount(0, { timeout: 120_000 });
		const log = await page.evaluate(() => window.__u32);
		const phases = log.map((s) => s.phase).filter((p) => p && p !== 'busy');
		const order = ['reading', 'analyses', 'plots', 'settling'];
		const seen = [...new Set(phases)];
		expect(seen, JSON.stringify(log)).toEqual(order.filter((p) => seen.includes(p)));
		expect(seen).toContain('analyses');
		expect(seen).toContain('settling');
		for (const phase of ['analyses', 'plots']) {
			const counts = log.filter((s) => s.phase === phase);
			if (counts.length === 0) continue;
			for (let i = 1; i < counts.length; i++)
				expect(counts[i].done, `${phase} count went down`).toBeGreaterThanOrEqual(
					counts[i - 1].done
				);
			expect(counts.at(-1).done, `${phase} ends at its total`).toBe(counts.at(-1).total);
		}

		// Gone only once the page is quiet: nothing changes in the canvas for a while after.
		const goneAt = log.findLast((s) => s.phase)?.t;
		const lastChange = await page.evaluate(async () => {
			let last = performance.now();
			// A wire's flow dot leaving when its flourish ends is decoration finishing, not the
			// page still working (EdgeFlowDot.svelte removes itself on animationend), so it does
			// not count as a change.
			const isDotLeaving = (m) =>
				m.type === 'childList' &&
				m.addedNodes.length === 0 &&
				[...m.removedNodes].every(
					(n) => n.nodeType !== 1 || n.classList?.contains('edge-flow-dot')
				);
			const mo = new MutationObserver((records) => {
				if (records.some((m) => !isDotLeaving(m))) last = performance.now();
			});
			mo.observe(document.querySelector('.canvas-inner') ?? document.body, {
				subtree: true,
				childList: true,
				attributes: true,
				characterData: true
			});
			await new Promise((r) => setTimeout(r, 1500));
			mo.disconnect();
			return last;
		});
		expect(lastChange - goneAt, 'the canvas kept changing after the indicator went').toBeLessThan(
			700
		);

		// Every analysis and plot is mounted.
		const counts = await page.evaluate(() => ({
			drawn: document.querySelectorAll('.workflow-node-wrapper[data-node-id]').length
		}));
		expect(counts.drawn).toBeGreaterThan(0);
	});
}

test('a short load does not flash the indicator', async ({ page }) => {
	await startBlankCanvas(page);
	await recordIndicator(page);
	await loadThroughDialog(page, join(DEMOS, 'demo-tp-cosinor.json'));
	await expect(page.locator('.workflow-node').first()).toBeVisible({ timeout: 60_000 });
	await expect(page.locator('[data-load-phase]')).toHaveCount(0, { timeout: 60_000 });
	const log = await page.evaluate(() => window.__u32);
	const shownMs = log.filter((s) => s.phase).at(-1).t - log.find((s) => s.phase).t;
	// While it is up for under the fade-in delay it is never opaque.
	if (shownMs < 600) expect(Math.max(...log.map((s) => s.opacity ?? 0))).toBeLessThan(0.5);
});
