// @ts-nocheck
/**
 * A chi-squared alpha outside (0, 1) is said in the Periodogram's Data tab, as a Lomb-Scargle
 * one is (U27). Outside that range the Sidak line (1 - alpha)^(1/M) is Infinity, 0 or NaN, so
 * it is no significance level, and periodogramPeakIndex falls back to the largest power.
 * The Rhythmicity Analysis node says the same (RhythmicityAnalysis.notices.test.js).
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import { flushSync, tick } from 'svelte';
import { core, appConsts, appState } from '$lib/core/core.svelte.js';
import { Plot } from '$lib/core/Plot.svelte';
import { Column } from '$lib/core/Column.svelte';
import { history } from '$lib/core/opHistory.svelte.js';
import { initUnsavedChanges } from '$lib/core/unsavedChanges.svelte.js';
import { loadPlots } from '$test/plotRegistry.js';
import ControlDisplay from '$lib/components/views/ControlDisplay.svelte';
import { runPeriodogramCalculation } from '$lib/utils/periodogram.js';
import { periodogramPeakIndex } from '$lib/utils/periodogramPeak.js';

const N = 480;
const TIMES = Array.from({ length: N }, (_, i) => i);
// A 24 h rhythm plus a weaker 7 h one in AR(1) noise (Park-Miller driven, so fixed).
function series() {
	let x = 4242;
	let prev = 0;
	return TIMES.map((i) => {
		x = (16807 * x) % 2147483647;
		prev = 0.6 * prev + (x / 2147483647 - 0.5);
		return prev + 0.4 * Math.sin((2 * Math.PI * i) / 24) + 0.2 * Math.sin((2 * Math.PI * i) / 7);
	});
}
function mkCol(values) {
	const c = new Column({ type: 'number', data: -1 });
	core.rawData.set(c.id, values);
	c.data = c.id;
	core.data.push(c);
	return c.id;
}
function chiPeriodogram(alpha) {
	const plot = new Plot({ type: 'periodogram', name: 'pg', width: 500, height: 300, plot: {} });
	plot.plot.periodlimsIN = [2.5, 30];
	plot.plot.addData({ x: { refId: mkCol(TIMES) }, y: { refId: mkCol(series()) } });
	core.plots.push(plot);
	const p = core.plots[core.plots.length - 1];
	const d = p.plot.data[0];
	d.method = 'Chi-squared';
	d.chiSquaredAlpha = alpha;
	return p;
}
const compute = (alpha) =>
	runPeriodogramCalculation({
		method: 'Chi-squared',
		xData: TIMES,
		yData: series(),
		binSize: 1,
		chiSquaredAlpha: alpha,
		periodMin: 2.5,
		periodMax: 30,
		periodSteps: 0.25
	});
async function settle() {
	await Promise.resolve();
	await new Promise((r) => setTimeout(r, 0));
	flushSync();
	await tick();
}

beforeAll(async () => {
	appConsts.plotMap = await loadPlots();
	history.init();
	initUnsavedChanges();
});
beforeEach(() => {
	core.data = [];
	core.plots = [];
	core.rawData = new Map();
	history.clear();
});
afterEach(() => cleanup());

describe('Periodogram chi-squared alpha out of range', () => {
	it('the line is no significance level and the peak falls back to the largest power', () => {
		const ok = compute(0.05);
		const okFinite = ok.threshold.filter(Number.isFinite);
		expect(okFinite.length).toBeGreaterThan(0);
		expect(okFinite.every((v) => v > 0)).toBe(true);
		const largest = (r) => r.y.indexOf(Math.max(...r.y.filter(Number.isFinite)));
		for (const a of [0, 1, 1.5, -0.1]) {
			const r = compute(a);
			const thr = r.threshold.filter((v) => v != null && !Number.isNaN(v));
			// Infinity (alpha 0), 0 (alpha 1) or NaN (outside [0, 1]): never a positive finite level.
			expect(thr.every((v) => !Number.isFinite(v) || v === 0)).toBe(true);
			expect(periodogramPeakIndex(r)).toBe(largest(r));
		}
	});

	it('the Data tab warns, and stops warning once alpha is back in range', async () => {
		for (const [alpha, warned] of [
			[0.05, false],
			[0.9999, false],
			[0, true],
			[1, true],
			[1.5, true],
			[-0.1, true]
		]) {
			const plot = chiPeriodogram(alpha);
			plot.selected = true;
			appState.view = 'plots';
			appState.currentControlTab = 'data';
			const { container } = render(ControlDisplay);
			await settle();
			const box = container.querySelector('[data-testid="periodogram-alpha-range"]');
			expect(Boolean(box), `alpha ${alpha}`).toBe(warned);
			if (warned) {
				const text = box.textContent.replace(/\s+/g, ' ');
				expect(text).toMatch(/Alpha must be above 0 and below 1/);
				expect(text).toMatch(/period of largest power/);
				expect(text).not.toMatch(/—/);
			}
			cleanup();
			core.plots = [];
		}
	});
});
