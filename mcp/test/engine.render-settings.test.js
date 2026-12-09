// render_plot draws what the GUI draws (MiMB 362 Ch 2, 17, 38):
//   - series and columns carry the GUI's DISPLAY names ("Cosinor fit: signal"), not the
//     internal output names (`cosinory_2_0`);
//   - a plot can be drawn with settings (a biased correlogram, a periodogram range), and a
//     plot already in the session is drawn with the settings it was saved with;
//   - a periodogram's default range follows the session's analysis and the Nyquist period, as
//     a new plot's does in the app.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The browser rasteriser is out of scope here: capture the payload it would draw.
const rendered = [];
vi.mock('../src/engine/renderPlot.js', () => ({
	renderPlot: async (payload) => {
		rendered.push(payload);
		return { png: 'x.png', svg: 'x.svg' };
	}
}));

import { AncirSession, ensureRegistry } from '../src/engine/session.js';
import { core } from '$lib/core/core.svelte.js';
import { displayNameOf } from '$lib/core/columnLabels.js';
import { Plot } from '$lib/core/Plot.svelte';

const seq = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const DT = 2;
const T = seq(72, (i) => i * DT);
const Y = seq(72, (i) => 10 + 5 * Math.cos((2 * Math.PI * i * DT) / 24));

beforeAll(async () => {
	await ensureRegistry();
});
beforeEach(() => {
	rendered.length = 0;
});

function session() {
	const s = new AncirSession('render-settings');
	s.importColumns([
		{ name: 'time_h', values: T },
		{ name: 'signal', values: Y }
	]);
	return s;
}
const idOf = (s, name) => s.listColumns().find((c) => c.name === name).id;

describe('render_plot names columns as the GUI does', () => {
	it('labels an analysis output with its display name, not its internal name', async () => {
		const s = session();
		const res = await s.runTableProcess('Cosinor', {
			xIN: idOf(s, 'time_h'),
			yIN: [idOf(s, 'signal')],
			useFixedPeriod: true,
			fixedPeriod: 24
		});
		const fit = res.outputs.find((o) => /^cosinory_/.test(o.key)).columnId;
		const raw = core.data.find((c) => c.id === fit).name;
		expect(raw).toMatch(/^cosinory_/);
		await s.renderPlotToFiles(
			'scatterplot',
			{ x: 'time_h', y: [idOf(s, 'signal'), fit] },
			{ outBase: '/tmp/x' }
		);
		const names = rendered[0].columns.map((c) => c.name);
		expect(names).not.toContain(raw);
		expect(names).toContain(displayNameOf(core.data.find((c) => c.id === fit)));
		expect(names.some((n) => /Cosinor fit/i.test(n))).toBe(true);
	});

	it('add_plot saves no wrapper name, so the GUI labels the series itself', async () => {
		const s = session();
		const res = await s.runTableProcess('Cosinor', {
			xIN: idOf(s, 'time_h'),
			yIN: [idOf(s, 'signal')],
			useFixedPeriod: true,
			fixedPeriod: 24
		});
		const fit = res.outputs.find((o) => /^cosinory_/.test(o.key)).columnId;
		const { plotId } = s.addPlot('scatterplot', { x: 'time_h', y: [fit] });
		const saved = s.exportSessionObject().plots.find((p) => p.id === plotId);
		expect(saved.plot.data[0].y.customName).toBeUndefined();
	});
});

describe('render_plot settings', () => {
	it('passes settings to the plot', async () => {
		const s = session();
		await s.renderPlotToFiles(
			'periodogram',
			{ time: 'time_h', values: ['signal'] },
			{ outBase: '/tmp/x', settings: { periodlimsIN: [10, 50] } }
		);
		expect(rendered[0].plot.settings.periodlimsIN).toEqual([10, 50]);
	});

	it("a periodogram's default range is the analysis range, never below Nyquist", async () => {
		const s = session();
		await s.renderPlotToFiles(
			'periodogram',
			{ time: 'time_h', values: ['signal'] },
			{ outBase: '/tmp/x' }
		);
		expect(rendered[0].plot.settings.periodlimsIN).toEqual([2 * DT, 30]);
		await s.runTableProcess('RhythmicityAnalysis', {
			xIN: idOf(s, 'time_h'),
			yIN: [idOf(s, 'signal')],
			analysis: 'periodogram',
			periodMin: 10,
			periodMax: 50
		});
		await s.renderPlotToFiles(
			'periodogram',
			{ time: 'time_h', values: ['signal'] },
			{ outBase: '/tmp/x' }
		);
		expect(rendered[1].plot.settings.periodlimsIN).toEqual([10, 50]);
	});

	it('draws a session plot with its saved settings, and overrides on top', async () => {
		const s = session();
		const { plotId } = s.addPlot('correlogram', { time: 'time_h', values: ['signal'] });
		const plot = core.plots.find((p) => p.id === plotId);
		plot.plot.data[0].biased = !plot.plot.data[0].biased;
		const biased = plot.plot.data[0].biased;
		await s.renderPlotToFiles(null, null, { outBase: '/tmp/x', plotId });
		const sent = rendered[0].plot;
		expect(sent.type).toBe('correlogram');
		expect(sent.json.plot.data[0].biased).toBe(biased);
		// Every column the plot reads is sent, under its own id, with its display name.
		const ids = rendered[0].columns.map((c) => c.id);
		expect(ids).toContain(idOf(s, 'signal'));
		await s.renderPlotToFiles(null, null, {
			outBase: '/tmp/x',
			plotId,
			settings: { ylimsIN: [-1, 1] }
		});
		expect(rendered[1].plot.settings).toEqual({ ylimsIN: [-1, 1] });
	});

	// MiMB 362 Ch 38 (repro_periodogram_plotid_range.mjs): a session periodogram whose range is
	// automatic from its Rhythmicity Analysis (10 to 50 h) rendered by plotId at 2 to 30 h,
	// because the render page rebuilds the saved plot with no analyses and worked the automatic
	// ends out again. The page is played here: the payload JSON rebuilt with no analyses.
	it('draws a session periodogram at the automatic range the session gives it', async () => {
		const s = session();
		await s.runTableProcess('RhythmicityAnalysis', {
			xIN: idOf(s, 'time_h'),
			yIN: [idOf(s, 'signal')],
			analysis: 'periodogram',
			periodMin: 10,
			periodMax: 50
		});
		const { plotId } = s.addPlot('periodogram', { time: 'time_h', values: ['signal'] });
		const live = core.plots.find((p) => p.id === plotId).plot;
		expect(live.periodlimsIN).toEqual([null, null]); // automatic in the session...
		expect(live.periodlims).toEqual([10, 50]); // ...at the analysis range

		await s.renderPlotToFiles(null, null, { outBase: '/tmp/x', plotId });
		await s.renderPlotToFiles(
			'periodogram',
			{ time: 'time_h', values: ['signal'] },
			{ outBase: '/tmp/x' }
		);
		const [byId, byInputs] = rendered;
		expect(byInputs.plot.settings.periodlimsIN).toEqual([10, 50]);

		const saved = core.tableProcesses;
		core.tableProcesses = []; // the render page holds the columns, not the analyses
		try {
			const drawn = Plot.fromJSON(byId.plot.json).plot;
			expect(drawn.periodlims).toEqual([10, 50]);
		} finally {
			core.tableProcesses = saved;
		}
		// The session's own plot is untouched: still automatic.
		expect(live.periodlimsIN).toEqual([null, null]);
	});

	it('keeps a periodogram end the user set when drawing by plotId', async () => {
		const s = session();
		await s.runTableProcess('RhythmicityAnalysis', {
			xIN: idOf(s, 'time_h'),
			yIN: [idOf(s, 'signal')],
			analysis: 'periodogram',
			periodMin: 10,
			periodMax: 50
		});
		const { plotId } = s.addPlot('periodogram', { time: 'time_h', values: ['signal'] });
		core.plots.find((p) => p.id === plotId).plot.periodlimsIN = [16, null];
		await s.renderPlotToFiles(null, null, { outBase: '/tmp/x', plotId });
		const saved = core.tableProcesses;
		core.tableProcesses = [];
		try {
			expect(Plot.fromJSON(rendered[0].plot.json).plot.periodlims).toEqual([16, 50]);
		} finally {
			core.tableProcesses = saved;
		}
	});

	it('refuses an unknown plot id with the ids there are', async () => {
		const s = session();
		await expect(
			s.renderPlotToFiles(null, null, { outBase: '/tmp/x', plotId: 999 })
		).rejects.toThrow(/No plot with id 999/);
	});
});
