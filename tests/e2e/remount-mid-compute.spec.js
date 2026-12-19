import { test, expect } from '@playwright/test';

// An analysis node collapsed (or hidden by a view switch) while it computes comes back with
// its result, not placeholder stats.
//
// REPORTED 2026-12-19: changing a Cosinor's or a Fit Function's period and collapsing the node
// before the fit landed left its compute claimed by the destroyed panel with no result. The
// next panel neither computed nor restored, so on expanding it showed "Residual SE: NaN"
// (and "R²: NaN") until an input changed. The claim protocol: src/lib/core/computeMemo.js
// ("A claim outlives the instance that made it"); every node type is covered headlessly by
// src/lib/_tests/remountMidCompute.guard.svelte.test.js.
//
// The fits are small, so this spec forces them onto the compute workers (the dev-only worker
// gate) and holds every worker reply back, so the compute is still in flight when the node is
// collapsed. Runs against a dev server (E2E_BASE_URL): it uses the dev-only `window.__core`.

test.use({ viewport: { width: 1400, height: 900 } });

const HOLD_MS = 1500;

async function load(page, demo) {
	// Test hook: while `window.__holdWorkers` is set, every worker reply waits HOLD_MS.
	await page.addInitScript((hold) => {
		const Base = window.Worker;
		const later = (fn, self) => (e) =>
			setTimeout(() => fn.call(self, e), window.__holdWorkers ? hold : 0);
		window.Worker = class extends Base {
			addEventListener(type, fn, opts) {
				return super.addEventListener(type, type === 'message' ? later(fn, this) : fn, opts);
			}
			set onmessage(fn) {
				super.onmessage = later(fn, this);
			}
			get onmessage() {
				return super.onmessage;
			}
		};
	}, HOLD_MS);
	await page.routeWebSocket(/.*/, () => {}); // no live reload mid-test
	await page.goto(`/?loadFromURL=${encodeURIComponent(`/sessions/demos/${demo}.json`)}`);
	await page.waitForFunction(
		() =>
			window.__core &&
			window.__core.tableProcesses.length > 0 &&
			!window.__appState.loadingState.isLoading,
		null,
		{ timeout: 60_000 }
	);
	await page.waitForTimeout(2500);
	// The demo's series are below the worker gate's size threshold: send them to the workers.
	await page.evaluate(() => window.__modules.workerGate._setGateOverride('on'));
}

const CASES = [
	['demo-tp-cosinor', 'Cosinor'],
	['demo-tp-fitfunction', 'FitFunction']
];

for (const [demo, name] of CASES) {
	test(`${name}: collapsed while it computes, it comes back with its stats`, async ({ page }) => {
		await load(page, demo);
		const id = await page.evaluate(
			(n) => `tableprocess_${window.__core.tableProcesses.find((t) => t.name === n).id}`,
			name
		);
		const node = page.locator(`.workflow-node-wrapper[data-node-id="${id}"]`);
		const toggle = async () => {
			await node.hover();
			await node
				.locator('button[aria-label="Expand"], button[aria-label="Collapse"]')
				.first()
				.click();
		};
		await expect(node).toContainText('Residual SE');
		await expect(node).not.toContainText('NaN');

		// Change the period: the fit recomputes, held in flight; collapse the node meanwhile.
		await page.evaluate((nodeId) => {
			window.__holdWorkers = true;
			const tp = window.__core.tableProcesses.find((t) => `tableprocess_${t.id}` === nodeId);
			tp.args.fixedPeriod = (tp.args.fixedPeriod ?? 24) - 1;
		}, id);
		await page.waitForTimeout(200);
		await toggle();
		await expect(node.locator('.process-editor-panel')).toHaveCount(0);
		await page.waitForTimeout(HOLD_MS + 1000);
		await page.evaluate(() => (window.__holdWorkers = false));

		await toggle();
		await expect(node).toContainText('period 23.0');
		await expect(node).toContainText('Residual SE');
		await expect(node).not.toContainText('NaN');
	});
}
