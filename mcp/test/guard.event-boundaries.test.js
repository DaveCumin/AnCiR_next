// Guard: an event (a crossing, a non-wear run, an activity onset or offset) is never made up at
// the edge of the record or of a stretch of blanks. Every node in the registry with an event
// output (a name that says crossing, breach, binary, onset, offset or non-wear) and every plot that
// detects events (its source calls an onset detector) is run here on records that begin or end
// mid-state, with and without blanks before and after; a new one fails 'covers every event
// detector' until it has a case or is excluded with a reason.
//
// The rule: an event needs its "before" observed. A series already above a threshold at its
// first sample has not crossed it there; activity at the first sample after blanks has no
// observed rest before it, so it is no onset; a run of zeros cut by the record's end or by
// blanks is no longer than what was observed.
//
// Generalises 2026-12-03 exemplar findings: Crossing reported a crossing at the first x of a
// series that started out true (x = [0,1,2,3], y = [1,1,-1,1], y > 0 gave [0, 3]).
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appConsts } from '$lib/core/core.svelte.js';
import { detectMarkers, DETECTION_METHODS } from '$lib/plots/Actogram/onsetUnwrap.js';
import { ensureRegistry, runSeries } from './seriesGuardSupport.js';

await ensureRegistry();

const EVENT_OUTPUT = /cross|breach|binary|onset|offset|^nw/i;
const PLOT_EVENT_SOURCE = /matchTemplateMarkers|detectMarkers/;

/** Event-named outputs that are not events found in the data, with why. */
const EXCLUDED = {
	FitFunction: 'onset and offset are fitted parameters of a model, not found in the data',
	NonparametricRA:
		'M10onset and L5onset start the most and least active windows of the folded mean day, which has no record edge'
};

const blanks = (n) => Array(n).fill(null);
const hours = (n, dt = 1) => Array.from({ length: n }, (_, i) => i * dt);

/** Each case: async () => problems. */
const TP_CASES = {
	Crossing: async () => {
		const problems = [];
		// y > 0. Each series with the crossings it holds (as x values).
		const series = {
			'true from its first sample': { y: [1, 1, -1, 1, 1], want: [3] },
			'true after leading blanks': { y: [null, null, 1, 1, -1, 1], want: [5] },
			'false then blanks then true': { y: [-1, -1, null, null, 1, 1], want: [4] },
			'true, blanks, true (one excursion)': { y: [-1, 1, null, 1, 1], want: [1] },
			'false to its last sample, then blanks': { y: [1, -1, -1, null, null], want: [] },
			'true to its last sample, then blanks': { y: [-1, -1, 1, null, null], want: [2] }
		};
		for (const [label, { y, want }] of Object.entries(series)) {
			const r = await runSeries('Crossing', {
				x: hours(y.length),
				ys: [{ name: 'y', values: y }],
				params: { persistence: 0, thresholdIN: [] },
				wire: ({ ys }) => ({
					groups: [[{ target: ys[0], isOperator: '>', source: -1, value: 0 }]]
				})
			});
			const got = (r.outputs.get('crossing')?.data ?? []).map(Number);
			if (JSON.stringify(got) !== JSON.stringify(want))
				problems.push(
					`${label}: crossings at ${JSON.stringify(got)}, want ${JSON.stringify(want)}`
				);
		}
		return problems;
	},
	MarkNonWear: async () => {
		const problems = [];
		// 10-min samples, activity 50, non-wear = 60 min (6 samples) or more at 0.
		const act = (n) => Array(n).fill(50);
		const zero = (n) => Array(n).fill(0);
		const series = {
			'40 min of zeros at the start': [...zero(4), ...act(20)],
			'40 min of zeros at the end': [...act(20), ...zero(4)],
			'blanks, then 40 min of zeros': [...blanks(6), ...zero(4), ...act(20)],
			'40 min of zeros, then blanks': [...act(20), ...zero(4), ...blanks(6)],
			'20 + 20 min of zeros around blanks': [
				...act(10),
				...zero(2),
				...blanks(3),
				...zero(2),
				...act(10)
			]
		};
		for (const [label, y] of Object.entries(series)) {
			const r = await runSeries('MarkNonWear', {
				x: hours(y.length, 1 / 6),
				ys: [{ name: 'y', values: y }],
				params: { threshold: 0, minRunMinutes: 60, spikeMinutes: 0, spikeWindowMinutes: 0 }
			});
			const wear = r.outputs.get('nwwear_#0')?.data ?? [];
			const off = wear.map((w, i) => [w, i]).filter(([w]) => w === 0);
			if (!r.valid) problems.push(`${label}: no result (${r.error})`);
			else if (off.length)
				problems.push(`${label}: rows ${off.map(([, i]) => i)} marked non-wear (no 60-min run)`);
		}
		return problems;
	},
	Threshold: async () => {
		// A per-row state (above or not): blank where the value is blank, nothing at the edges.
		const y = [null, 5, 1, 5, null];
		const s = await runSeries('Threshold', {
			ys: [{ name: 'v', values: y }],
			params: { threshold: 2, comparison: '>' },
			wire: ({ ys }) => ({ xIN: ys[0], yIN: undefined })
		});
		const got = s.outputs.get('binary')?.data ?? [];
		const want = [null, 1, 0, 1, null];
		return got.every((v, i) => (v == null ? want[i] == null : Number(v) === want[i]))
			? []
			: [`binary ${JSON.stringify(got)}, want ${JSON.stringify(want)}`];
	}
};

/**
 * Plots that detect events, each run on its detector with the plot's own inputs: rows of a
 * 24 h actogram, hourly bins, at the 50th centile, under every onset rule (a 3 h before and
 * 3 h after template, the threshold crossing, and 4 of 6 bins).
 */
const PLOT_CASES = {
	Actogram: () => {
		const problems = [];
		const opts = {
			periodHrs: 24,
			binSize: 1,
			hrsBefore: 3,
			hrsAfter: 3,
			centile: 50
		};
		// Rest (1) 0 to 7 h, active (10) 8 to 19 h, rest 20 to 23 h; days of it.
		const day = (h) => (h >= 8 && h < 20 ? 10 : 1);
		/** Rows of the record [from, to) h, with the hours in `gaps` blank (dropped, as Actogram does). */
		const rows = (from, to, gaps = () => false) => {
			const xBy = {};
			const yBy = {};
			for (let t = from; t < to; t++) {
				if (gaps(t)) continue;
				const r = Math.floor(t / 24);
				(xBy[r] ??= []).push(t);
				(yBy[r] ??= []).push(day(t % 24));
			}
			return { xBy, yBy };
		};
		const cases = {
			'a record that starts mid-activity (10 h)': {
				...rows(10, 72),
				type: 'onset',
				noneBefore: 24
			},
			'activity right after 8 h of blanks (onset at 8 h unobserved)': {
				...rows(0, 72, (t) => t < 24 && t >= 2 && t < 10),
				type: 'onset',
				noneBefore: 24
			},
			'a record that ends mid-activity (offset unobserved)': {
				...rows(0, 62),
				type: 'offset',
				noneAfter: 48
			}
		};
		for (const detection of DETECTION_METHODS)
			for (const [name, c] of Object.entries(cases)) {
				const label = `${detection}: ${name}`;
				const { times } = detectMarkers(c.xBy, c.yBy, { ...opts, detection, type: c.type });
				const want = c.type === 'onset' ? 8 : 20;
				times.forEach((t, row) => {
					if (!Number.isFinite(t)) return;
					const early = c.noneBefore !== undefined && t < c.noneBefore;
					const late = c.noneAfter !== undefined && t >= c.noneAfter;
					const off = ((t % 24) + 24) % 24 !== want;
					if (early || late || off)
						problems.push(
							`${label}: row ${row} ${c.type} at ${t} h (the real ones are at ${want} h of a day)`
						);
				});
			}
		return problems;
	}
};

describe('no event is made up at the edge of the record or of blanks', () => {
	it('covers every event detector (checked here or excluded with a reason)', () => {
		const nodes = [];
		for (const [name, entry] of appConsts.tableProcessMap) {
			const outs = entry.nodeSpec?.outputs ?? [];
			const keys = Object.keys(
				entry.defaults?.get?.('out')?.val ?? entry.defaults?.get?.('out') ?? {}
			);
			if ([...outs.map((o) => o.name), ...keys].some((k) => EVENT_OUTPUT.test(k))) nodes.push(name);
		}
		nodes.sort();
		expect(nodes.filter((n) => !TP_CASES[n] && !EXCLUDED[n])).toEqual([]);
		expect(
			[...Object.keys(TP_CASES), ...Object.keys(EXCLUDED)].filter((n) => !nodes.includes(n))
		).toEqual([]);
		const plotsDir = join(import.meta.dirname, '..', '..', 'src', 'lib', 'plots');
		const plots = readdirSync(plotsDir, { withFileTypes: true })
			.filter((d) => d.isDirectory())
			.map((d) => d.name)
			.filter((d) =>
				readdirSync(join(plotsDir, d))
					.filter((f) => f.endsWith('.svelte'))
					.some((f) => PLOT_EVENT_SOURCE.test(readFileSync(join(plotsDir, d, f), 'utf8')))
			)
			.sort();
		expect(plots).toEqual(Object.keys(PLOT_CASES).sort());
	});

	for (const [name, run] of Object.entries(TP_CASES))
		it(name, async () => expect(await run()).toEqual([]));
	for (const [name, run] of Object.entries(PLOT_CASES))
		it(`plot ${name}`, () => expect(run()).toEqual([]));
});
