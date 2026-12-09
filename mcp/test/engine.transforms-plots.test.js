// Column transforms (column processes) and plot creation through the real registry.
import { beforeAll, describe, expect, it } from 'vitest';
import { AncirSession, ensureRegistry, describeCapabilities } from '../src/engine/session.js';

const seq = (n, f) => Array.from({ length: n }, (_, i) => f(i));

beforeAll(async () => {
	await ensureRegistry();
});

describe('capability catalogue includes transforms and plots', () => {
	it('lists column transforms and plot types with inputs', () => {
		const caps = describeCapabilities();
		const tIds = caps.transforms.map((t) => t.id);
		// A stable subset of column processes (the registry adapts to whatever exists).
		expect(tIds).toEqual(expect.arrayContaining(['Add', 'Multiply', 'normalize']));
		const scatter = caps.plots.find((p) => p.id === 'scatterplot');
		expect(scatter.inputs).toEqual(['x', 'y']);
	});
});

describe('a new transform gets the new-node args (definition.newNodeArgs)', () => {
	// The Frequency Filter's saved-session default is the zero-padded transform; a new node
	// mirrors the record (utils/filters.js TRANSFORM LENGTH). The catalogue lists what
	// add_column_process gives, and a filter added headless matches one added in the app.
	it('Frequency Filter: listed and added with the mirrored transform', async () => {
		const ff = describeCapabilities().transforms.find((t) => t.id === 'FrequencyFilter');
		expect(ff.params.length).toBe('mirror');
		const { fftFilter } = await import('$lib/utils/filters.js');
		const y = seq(240, (i) => 3 + Math.cos((2 * Math.PI * i) / 24) + ((i * 7) % 5) / 10);
		const s = new AncirSession('tx-ff');
		s.importColumns([{ name: 'v', values: y }]);
		const res = s.addColumnProcess(0, 'FrequencyFilter', { type: 'low', high: 0.2 });
		const want = fftFilter(y, { type: 'low', high: 0.2, length: 'mirror' });
		res.preview.forEach((v, i) => expect(v).toBeCloseTo(want[i], 9));
		const s2 = new AncirSession('tx-ff-pad');
		s2.importColumns([{ name: 'v', values: y }]);
		const padded = s2.addColumnProcess(0, 'FrequencyFilter', {
			type: 'low',
			high: 0.2,
			length: 'pad'
		});
		const wantPad = fftFilter(y, { type: 'low', high: 0.2, length: 'pad' });
		padded.preview.forEach((v, i) => expect(v).toBeCloseTo(wantPad[i], 9));
		expect(padded.preview).not.toEqual(res.preview);
	});
});

describe('add_column_process (transforms)', () => {
	it('applies Add(5) to a column and runs the chain', () => {
		const s = new AncirSession('tx-add');
		s.importColumns([{ name: 'v', values: seq(10, (i) => i) }]);
		const res = s.addColumnProcess(0, 'Add', { value: 5 });
		expect(res.length).toBe(10);
		expect(res.preview[0]).toBe(5);
		expect(res.preview[3]).toBe(8);
	});

	it('normalizes a column (z-score: mean ~0, finite, recentred)', () => {
		const s = new AncirSession('tx-norm');
		s.importColumns([{ name: 'v', values: seq(10, (i) => i * 3) }]);
		const res = s.addColumnProcess(0, 'normalize', {});
		expect(res.length).toBe(10);
		expect(res.preview.every((v) => Number.isFinite(v))).toBe(true);
		// Standardised data is recentred about its mean → starts below zero here.
		expect(res.preview[0]).toBeLessThan(0);
	});

	it('refuses a transform that does not take time columns, as the canvas does', () => {
		const s = new AncirSession('tx-time');
		s.importColumns([
			{ name: 't', type: 'time', values: ['2024-04-01 12:00', '2024-04-01 13:00'] },
			{ name: 'v', values: [1, 2] }
		]);
		for (const name of ['Multiply', 'normalize', 'OutlierRemoval', 'FrequencyFilter', 'Sub'])
			expect(() => s.addColumnProcess('t', name, {}), name).toThrow(
				/doesn't support time columns yet/
			);
		// Add takes a time column (the value is then a duration).
		expect(s.addColumnProcess('t', 'Add', { value: 1 }).length).toBe(2);
	});

	it('rejects an unknown process name', () => {
		const s = new AncirSession('tx-bad');
		s.importColumns([{ name: 'v', values: [1, 2, 3] }]);
		expect(() => s.addColumnProcess(0, 'Nope', {})).toThrow(/Unknown column process/);
	});
});

describe('add_plot (wired into the session)', () => {
	it('creates a scatterplot and embeds it in the export', () => {
		const s = new AncirSession('plot-scatter');
		s.importColumns([
			{ name: 'x', values: seq(20, (i) => i) },
			{ name: 'y', values: seq(20, (i) => i * 2) }
		]);
		const res = s.addPlot('scatterplot', { x: 0, y: 1 });
		expect(res.type).toBe('scatterplot');

		const exported = s.exportSessionObject();
		expect(exported.plots?.length).toBe(1);
		expect(exported.plots[0].type).toBe('scatterplot');
	});

	it('creates an actogram from time + values columns', () => {
		const s = new AncirSession('plot-acto');
		s.importColumns([
			{ name: 't', type: 'time', values: seq(48, (i) => i) },
			{ name: 'v', values: seq(48, (i) => (i % 24 < 12 ? 80 : 20)) }
		]);
		const res = s.addPlot('actogram', { time: 0, values: 1 });
		expect(res.type).toBe('actogram');
		expect(s.exportSessionObject().plots.length).toBe(1);
	});

	it('rejects an unknown plot type', () => {
		const s = new AncirSession('plot-bad');
		expect(() => s.addPlot('piechart', {})).toThrow(/Unknown plot type/);
	});

	it('rejects a scatterplot with x but no y (incomplete wiring), and adds no plot', () => {
		const s = new AncirSession('plot-partial');
		s.importColumns([{ name: 'x', values: seq(10, (i) => i) }]);
		expect(() => s.addPlot('scatterplot', { x: 0 })).toThrow(/missing required input.*y/i);
		// The half-wired plot must NOT have been committed.
		expect(s.exportSessionObject().plots.length).toBe(0);
	});

	it('rejects an actogram missing its values field', () => {
		const s = new AncirSession('plot-acto-partial');
		s.importColumns([{ name: 't', type: 'time', values: seq(10, (i) => i) }]);
		expect(() => s.addPlot('actogram', { time: 0 })).toThrow(/missing required input.*values/i);
	});

	it('allows the circular-phase plot without its optional time axis', () => {
		const s = new AncirSession('plot-circ');
		s.importColumns([{ name: 'phase', values: seq(20, (i) => (i % 24) * (Math.PI / 12)) }]);
		// `values` provided, `time` omitted — must succeed (time is optional).
		const res = s.addPlot('circularphase', { values: 0 });
		expect(res.type).toBe('circularphase');
		expect(s.exportSessionObject().plots.length).toBe(1);
	});
});
