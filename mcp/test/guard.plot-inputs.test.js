// Guard: add_plot's idea of which plot inputs are required comes from the plot definitions,
// and what the docs say about plot inputs matches those definitions, for EVERY plot type.
//
// Generalises 2026-12-03 exemplar findings (studies 39, 56, 66; 57, 60):
//   · add_plot refused a boxplot or Mean ± SEM with no x ("missing required input: x"), which
//     nodes.json documents as optional ("Empty: the whole y column is one box"), because the
//     engine kept its own hand list of optional inputs that named only circularphase;
//   · engine/plotInputs.js said a one-input plot's input is `data`, but the field is `column`.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { AncirSession, ensureRegistry, optionalPlotInputs } from '../src/engine/session.js';
import { appConsts, core } from '$lib/core/core.svelte.js';
import { importJson } from '$lib/components/iconActions/Setting.svelte';
import { PLOT_PORT_DESCRIPTIONS } from '$lib/core/portDescriptions.js';

beforeAll(async () => {
	await ensureRegistry();
}, 120000);

const plots = () =>
	[...appConsts.plotMap.entries()].filter(([, e]) => (e.defaultInputs ?? []).length > 0);

const session = () => {
	const s = new AncirSession('plot-inputs');
	s.importColumns([
		{ name: 'a', values: Array.from({ length: 48 }, (_, i) => i) },
		{ name: 'b', values: Array.from({ length: 48 }, (_, i) => Math.cos((2 * Math.PI * i) / 24)) }
	]);
	return s;
};

describe('every plot: optional inputs come from its definition and match its documentation', () => {
	it('covers the plots that have inputs', () => {
		expect(plots().length).toBeGreaterThan(10);
	});

	it('each optional input is one of the plot\'s fields, and its port text says "Optional"', () => {
		for (const [type, entry] of plots()) {
			const fields = entry.defaultInputs;
			const optional = optionalPlotInputs(entry);
			for (const f of optional) expect(fields, `${type}: optional "${f}"`).toContain(f);
			for (const f of fields) {
				const text = PLOT_PORT_DESCRIPTIONS[type]?.inputs?.[f];
				expect(text, `${type}.${f} has a port description`).toBeTypeOf('string');
				expect(
					/^Optional\b/.test(text),
					`${type}.${f}: the description ${optional.includes(f) ? 'must' : 'must not'} start "Optional" (definition.optionalDataInputs)`
				).toBe(optional.includes(f));
			}
		}
	});

	it('add_plot takes a plot with only its required inputs, and refuses one missing any of them', () => {
		for (const [type, entry] of plots()) {
			const fields = entry.defaultInputs;
			const optional = optionalPlotInputs(entry);
			const required = fields.filter((f) => !optional.includes(f));
			const s = session();
			const inputs = Object.fromEntries(required.map((f, i) => [f, i === 0 ? 'a' : 'b']));
			expect(() => s.addPlot(type, inputs), `${type} with ${required.join(', ')}`).not.toThrow();
			for (const f of required) {
				const without = { ...inputs };
				delete without[f];
				expect(() => s.addPlot(type, without), `${type} without ${f}`).toThrow(
					new RegExp(`missing required input.*${f}`)
				);
			}
		}
	});

	it('boxplot and Mean ± SEM take y alone (one group), and the app reloads it', async () => {
		for (const type of ['boxplot', 'meansem']) {
			const s = session();
			const res = s.addPlot(type, { y: ['b'] });
			expect(res.type).toBe(type);
			const exported = s.exportSessionObject();
			expect(exported.plots.find((p) => p.id === res.plotId)).toBeTruthy();
			await importJson(structuredClone(exported));
			const plot = core.plots.find((p) => p.id === res.plotId);
			expect(plot?.plot?.data?.length, `${type} series after reload`).toBe(1);
			expect(plot.plot.data[0].y?.getData?.()?.length).toBe(48);
		}
	});
});

describe('plotInputs.js documents the real field names', () => {
	const src = readFileSync(
		join(import.meta.dirname, '..', 'src', 'engine', 'plotInputs.js'),
		'utf8'
	);
	const header = src.slice(0, src.indexOf('export function'));

	it('names every one-input plot and its field', () => {
		for (const [type, entry] of plots().filter(([, e]) => e.defaultInputs.length === 1)) {
			expect(header, type).toContain(type);
			expect(header, `${type}'s field`).toContain(`\`${entry.defaultInputs[0]}\``);
		}
	});

	it('a one-input plot takes its field, and the canvas port name `data` as an alias', () => {
		for (const [type, entry] of plots().filter(([, e]) => e.defaultInputs.length === 1)) {
			const s = session();
			const field = entry.defaultInputs[0];
			expect(() => s.addPlot(type, { [field]: ['a', 'b'] }), `${type}.${field}`).not.toThrow();
			expect(() => s.addPlot(type, { data: ['a', 'b'] }), `${type}.data`).not.toThrow();
		}
	});
});
