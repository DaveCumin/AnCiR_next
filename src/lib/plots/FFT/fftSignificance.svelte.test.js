// @ts-nocheck
/**
 * The FFT plot's significance line (utils/fftSignificance.js) as the app holds and shows it:
 *  - a NEW series draws the line against red noise (AR(1), alpha 0.05) and stores it; a series
 *    saved with no background loads as white noise (Fisher's g), as it was computed; a series
 *    from a session saved before the line existed loads with it hidden, so a finished figure is
 *    unchanged;
 *  - background, alpha and the line's style survive save and reload;
 *  - the saved "Auto" frequency step (null) survives a reload (it came back as 0.0001);
 *  - switching the background in the Data tab is ONE undo step that undoes exactly, and the
 *    tab says what each line tests.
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
import FFT from './FFT.svelte';

const N = 240;
// A 24 h rhythm in AR(1) noise (Park-Miller driven, so the data are fixed).
function series() {
	let x = 4242;
	let prev = 0;
	return Array.from({ length: N }, (_, i) => {
		x = (16807 * x) % 2147483647;
		prev = 0.6 * prev + (x / 2147483647 - 0.5);
		return prev + 0.25 * Math.sin((2 * Math.PI * i) / 24);
	});
}

function mkCol(values) {
	const c = new Column({ type: 'number', data: -1 });
	core.rawData.set(c.id, values);
	c.data = c.id;
	core.data.push(c);
	return c.id;
}

function newFft() {
	const plot = new Plot({ type: 'fft', name: 'fft', width: 500, height: 300, plot: {} });
	plot.plot.addData({
		x: { refId: mkCol(Array.from({ length: N }, (_, i) => i)) },
		y: { refId: mkCol(series()) }
	});
	core.plots.push(plot);
	return core.plots[core.plots.length - 1];
}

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

describe('FFT significance line: new and saved series', () => {
	it('a new series draws a red-noise line at 5%, and stores it', () => {
		const plot = newFft();
		const d = plot.plot.data[0];
		expect(d.thresholdline.draw).toBe(true);
		expect(d.background).toBe('red');
		expect(d.significance.ok).toBe(true);
		expect(d.significance.red).not.toBeNull();
		// Fisher's g is reported whichever background is chosen.
		expect(Number.isFinite(d.significance.fisher.p)).toBe(true);
		const saved = JSON.parse(JSON.stringify(plot));
		expect(saved.plot.data[0].background).toBe('red');
		expect(Plot.fromJSON(saved).plot.data[0].background).toBe('red');
	});

	it('a series saved with no background loads as white noise, as it was computed', () => {
		const saved = JSON.parse(JSON.stringify(newFft()));
		delete saved.plot.data[0].background;
		const back = Plot.fromJSON(saved).plot.data[0];
		expect(back.background).toBe('white');
		expect(back.thresholdline.draw).toBe(true);
		expect(back.significance.red).toBeNull();
		saved.plot.data[0].background = 'pink';
		expect(Plot.fromJSON(saved).plot.data[0].background).toBe('white');
	});

	it('a new series switched to white noise draws a white-noise line at 5%', () => {
		const d = newFft().plot.data[0];
		d.background = 'white';
		expect(d.thresholdline.draw).toBe(true);
		expect(d.background).toBe('white');
		expect(d.signifAlpha).toBe(0.05);
		expect(d.significance.ok).toBe(true);
		expect(d.significance.line).toHaveLength(d.fftData.frequencies.length);
		// Dashed and thin, in the series' colour, so it is not read as a second spectrum.
		expect(d.thresholdline.stroke).toBe('5, 5');
		expect(d.thresholdline.strokeWidth).toBe(1.5);
		expect(d.thresholdline.colour).toBe(d.line.colour);
	});

	it('a saved line style is kept exactly (a solid line saved before the dashed default)', () => {
		const plot = newFft();
		const saved = JSON.parse(JSON.stringify(plot));
		saved.plot.data[0].thresholdline = {
			...saved.plot.data[0].thresholdline,
			stroke: 'solid',
			strokeWidth: 3
		};
		const back = Plot.fromJSON(saved).plot.data[0];
		expect(back.thresholdline.stroke).toBe('solid');
		expect(back.thresholdline.strokeWidth).toBe(3);
		// A legacy series without the field: hidden, with the new style for when it is shown.
		delete saved.plot.data[0].thresholdline;
		const legacy = Plot.fromJSON(saved).plot.data[0];
		expect(legacy.thresholdline.draw).toBe(false);
		expect(legacy.thresholdline.stroke).toBe('5, 5');
	});

	it('a series saved before the line existed loads with it hidden', () => {
		const plot = newFft();
		const saved = JSON.parse(JSON.stringify(plot));
		const s = saved.plot.data[0];
		delete s.thresholdline;
		delete s.signifAlpha;
		delete s.background;
		const back = Plot.fromJSON(saved).plot.data[0];
		expect(back.thresholdline.draw).toBe(false);
		expect(back.background).toBe('white');
		expect(back.signifAlpha).toBe(0.05);
		// The test still runs (the Data tab and the output ports report it).
		expect(back.significance.ok).toBe(true);
	});

	it('background, alpha, line style and an Auto frequency step survive save and reload', () => {
		const plot = newFft();
		const d = plot.plot.data[0];
		d.background = 'red';
		d.signifAlpha = 0.01;
		d.thresholdline.colour = '#cc3300';
		d.thresholdline.stroke = '5, 2';
		d.thresholdline.strokeWidth = 2.5;
		d.freqStep = null;
		const back = Plot.fromJSON(JSON.parse(JSON.stringify(plot))).plot.data[0];
		expect(back.background).toBe('red');
		expect(back.signifAlpha).toBe(0.01);
		expect(back.thresholdline.colour).toBe('#cc3300');
		expect(back.thresholdline.stroke).toBe('5, 2');
		expect(back.thresholdline.strokeWidth).toBe(2.5);
		expect(back.thresholdline.draw).toBe(true);
		expect(back.freqStep).toBeNull();
		expect(back.fftData.nTransform).toBe(N);
	});

	it('the drawn line widens the magnitude axis to fit, and only while drawn', () => {
		const inner = newFft().plot;
		const d = inner.data[0];
		d.background = 'red';
		d.signifAlpha = 0.0001;
		const top = Math.max(...d.significance.line);
		expect(top).toBeGreaterThan(Math.max(...d.fftData.magnitudes) * 1.5);
		expect(inner.ylims[1]).toBeGreaterThanOrEqual(top);
		d.thresholdline.draw = false;
		expect(inner.ylims[1]).toBeLessThan(top);
	});

	it('renders one more path while the line is drawn', async () => {
		const plot = newFft();
		const count = () => {
			const { container } = render(FFT, { props: { theData: plot, which: 'plot' } });
			const n = container.querySelectorAll('path').length;
			cleanup();
			return n;
		};
		const on = count();
		plot.plot.data[0].thresholdline.draw = false;
		await settle();
		expect(count()).toBeLessThan(on);
	});
});

describe('FFT significance in the Data tab', () => {
	async function panel(background) {
		const plot = newFft();
		if (background) plot.plot.data[0].background = background;
		plot.selected = true;
		appState.view = 'plots';
		appState.currentControlTab = 'data';
		const r = render(ControlDisplay);
		await settle();
		return { plot, container: r.container };
	}

	it("a new series shows the red-noise result beside Fisher's g", async () => {
		const { plot, container } = await panel();
		expect(plot.plot.data[0].background).toBe('red');
		const text = container
			.querySelector('[data-testid="fft-significance"]')
			.textContent.replace(/\s+/g, ' ');
		expect(text).toMatch(/Largest peak 24\.00 h: g = [\d.]+, m = 119, p/);
		expect(text).toMatch(/red-noise line, p = [\d.]+ \(lag-1 0\.7\)/);
		expect(text).not.toMatch(/the Red noise background allows for that/);
		expect(text).not.toMatch(/—/);
	});

	it('says what the white line tests and reports g, m and p', async () => {
		const { container } = await panel('white');
		const box = container.querySelector('[data-testid="fft-significance"]');
		expect(box).not.toBeNull();
		const text = box.textContent.replace(/\s+/g, ' ');
		expect(text).toMatch(/Largest peak 24\.00 h: g = [\d.]+, m = 119, p/);
		expect(text).toMatch(/uncorrelated noise/);
		expect(text).toMatch(/All 119 Fourier frequencies/);
		expect(text).toMatch(/the Red noise background allows for that/);
		expect(text).toMatch(/Surrogate Test node/);
		expect(text).not.toMatch(/—/);
	});

	it('switching to red noise is one undo step, and the tab explains the line', async () => {
		const { plot, container } = await panel('white');
		const select = [...container.querySelectorAll('[data-testid="fft-significance"] select')][0];
		const before = JSON.stringify(plot);
		select.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
		select.focus();
		select.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
		select.value = 'red';
		for (const o of select.options) o.selected = o.value === 'red';
		select.dispatchEvent(new Event('input', { bubbles: true }));
		select.dispatchEvent(new Event('change', { bubbles: true }));
		select.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
		select.dispatchEvent(new MouseEvent('click', { bubbles: true }));
		await settle();
		expect(plot.plot.data[0].background).toBe('red');
		expect(history.undoCount).toBe(1);
		const text = container
			.querySelector('[data-testid="fft-significance"]')
			.textContent.replace(/\s+/g, ' ');
		expect(text).toMatch(/above the red-noise line, p = [\d.]+ \(lag-1 0\.7\)/);
		expect(text).toMatch(/this frequency only, not corrected for the others/);
		history.undo();
		await settle();
		expect(JSON.stringify(core.plots[0])).toBe(before);
		expect(core.plots[0].plot.data[0].background).toBe('white');
	});
});
