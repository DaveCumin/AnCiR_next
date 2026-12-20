// @ts-nocheck
// A graph edit that changes neither a plot nor its box must leave that plot alone.
//
// Efficiency review 2026-12-20, finding 3: the canvas rebuilds its node objects on every
// graph edit, so each EmbeddedPlot got a new `size` object and read `plot` through a new
// node. Its renderBox effect depended on both by identity, so on every edit it tore down
// (renderBox = null, padding floor dropped) and ran again, for every plot on the canvas: one
// Cosinor parameter edit on exemplar 37 redrew 7 unrelated plots (48 axis redraws).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import { flushSync } from 'svelte';
import PlotNodeList from './__fixtures__/PlotNodeList.svelte';
import CountingPlot from './__fixtures__/CountingPlot.svelte';
import { RecordingPlotInner } from './__fixtures__/recordingPlot.svelte.js';
import { appConsts } from '$lib/core/core.svelte.js';
import { fitViewPadding } from '$lib/plots/viewBox.js';

vi.mock('$lib/plots/viewBox.js', async (importOriginal) => ({
	...(await importOriginal()),
	fitViewPadding: vi.fn(() => false)
}));

const makePlot = (id) => ({
	id,
	type: 'counting',
	name: `p${id}`,
	width: 400,
	height: 300,
	plot: new RecordingPlotInner()
});
/** The node list as a graph build makes it: new objects every time, the same plots inside. */
const nodesFor = (plots) => plots.map((p) => ({ id: `plot_${p.id}`, type: 'plot', plotObj: p }));
/** Let the padding fit's timer (setTimeout 0) and anything it schedules run. */
const settle = async () => {
	flushSync();
	await new Promise((r) => setTimeout(r, 20));
	flushSync();
};

describe('a plot preview through a graph edit', () => {
	let plots;
	beforeEach(() => {
		globalThis.fetch = () => Promise.resolve(new Response('{}'));
		appConsts.plotMap.set('counting', { plot: CountingPlot, displayName: 'Counting (test)' });
		fitViewPadding.mockClear();
		plots = [makePlot(1), makePlot(2)];
	});
	afterEach(() => {
		cleanup();
		appConsts.plotMap.delete('counting');
	});

	it('is not handed its box again, re-laid out or re-measured when nothing of its own changed', async () => {
		const { rerender } = render(PlotNodeList, { props: { nodes: nodesFor(plots) } });
		await settle();
		for (const p of plots) {
			expect(p.plot.renderBox).toEqual({ w: 237, h: 138.5 });
			// The padding floor a fit has settled on; the edit must not drop it.
			p.plot.viewPadFloor = { left: 40 };
		}
		await settle();
		const before = plots.map((p) => ({
			box: p.plot.renderBox,
			boxWrites: p.plot.boxWrites.length,
			floorWrites: p.plot.floorWrites.length,
			layouts: p.plot.layouts.length
		}));
		const fitsBefore = fitViewPadding.mock.calls.length;
		expect(fitsBefore).toBeGreaterThan(0);

		// Three edits elsewhere on the graph: each rebuilds the node list.
		for (let n = 0; n < 3; n++) {
			await rerender({ nodes: nodesFor(plots) });
			await settle();
		}

		plots.forEach((p, i) => {
			expect(p.plot.boxWrites.length, 'renderBox assigned again').toBe(before[i].boxWrites);
			expect(p.plot.renderBox, 'the same box object').toBe(before[i].box);
			expect(p.plot.floorWrites.length, 'padding floor dropped').toBe(before[i].floorWrites);
			expect(p.plot.viewPadFloor).toEqual({ left: 40 });
			expect(p.plot.layouts.length, 'plot laid out again').toBe(before[i].layouts);
		});
		expect(fitViewPadding.mock.calls.length, 'padding measured again').toBe(fitsBefore);
	});

	it('still follows a real resize of its node, and only that plot does', async () => {
		const { rerender } = render(PlotNodeList, { props: { nodes: nodesFor(plots) } });
		await settle();
		const otherWrites = plots[1].plot.boxWrites.length;
		const otherLayouts = plots[1].plot.layouts.length;

		await rerender({ nodes: nodesFor(plots), sizes: { plot_1: { w: 400, h: 260 } } });
		await settle();

		expect(plots[0].plot.renderBox).toEqual({ w: 397, h: 258.5 });
		expect(plots[0].plot.layouts.at(-1)).toBe('397x258.5');
		const shown = document.querySelector('.plot-preview-inner').style;
		expect([shown.width, shown.height]).toEqual(['397px', '258.5px']);
		expect(plots[1].plot.boxWrites.length).toBe(otherWrites);
		expect(plots[1].plot.layouts.length).toBe(otherLayouts);

		// A change of one dimension only is a change.
		await rerender({ nodes: nodesFor(plots), sizes: { plot_1: { w: 400, h: 300 } } });
		await settle();
		expect(plots[0].plot.renderBox).toEqual({ w: 397, h: 298.5 });
	});

	// The teardown contract: the box and the padding floor are handed back when the canvas
	// lets go of the plot, so the workspace view does not inherit the node's shape.
	it('hands the box and the padding floor back when the node goes, or the canvas unmounts', async () => {
		const { rerender, unmount } = render(PlotNodeList, { props: { nodes: nodesFor(plots) } });
		await settle();
		for (const p of plots) p.plot.viewPadFloor = { left: 40 };

		await rerender({ nodes: nodesFor([plots[1]]) });
		await settle();
		expect(plots[0].plot.renderBox).toBeNull();
		expect(plots[0].plot.viewPadFloor).toBeNull();
		expect(plots[1].plot.renderBox).toEqual({ w: 237, h: 138.5 });
		expect(plots[1].plot.viewPadFloor).toEqual({ left: 40 });

		unmount();
		expect(plots[1].plot.renderBox).toBeNull();
		expect(plots[1].plot.viewPadFloor).toBeNull();
	});

	it('moves the box to a different plot put in the same node', async () => {
		const { rerender } = render(PlotNodeList, { props: { nodes: nodesFor(plots) } });
		await settle();
		const swapped = makePlot(1);
		await rerender({ nodes: nodesFor([swapped, plots[1]]) });
		await settle();
		expect(plots[0].plot.renderBox).toBeNull();
		expect(swapped.plot.renderBox).toEqual({ w: 237, h: 138.5 });
	});
});
