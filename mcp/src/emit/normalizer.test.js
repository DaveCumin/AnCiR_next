// node --test src/emit/normalizer.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSession } from './normalizer.js';
import { SCHEMA, PLOTS } from './schema.js';

const findTP = (s, name) => s.tableProcesses.find((t) => t.name === name);
const colById = (s, id) => s.data.find((c) => c.id === id);

test('import columns → data + baked rawData', () => {
	const { session, errors } = normalizeSession({
		columns: [
			{ name: 'time', type: 'time', values: [0, 1, 2] },
			{ name: 'values', values: [10, 20, 30] }
		]
	});
	assert.equal(errors.length, 0);
	assert.equal(session.data.length, 2);
	const t = session.data.find((c) => c.name === 'time');
	assert.equal(t.type, 'time');
	assert.deepEqual(session.rawData[t.id], [0, 1, 2]); // inputs are baked
	assert.equal(session.data.find((c) => c.name === 'values').data, 1);
});

// STAT-U4: a number column drafted as numeric strings was baked as text, which the app's
// Correlation summed by concatenation (r 0.99999999 for data whose r is 0.93).
test('number columns bake numeric strings as numbers; blank cells as null', () => {
	const { session, errors } = normalizeSession({
		columns: [
			{ name: 'a', values: ['1', '2.5', ' 3 ', '', '  ', null, 4] },
			{ name: 'g', type: 'category', values: ['1', '2', '3', '4', '5', '6', '7'] }
		]
	});
	assert.equal(errors.length, 0, errors.join('; '));
	const id = (n) => session.data.find((c) => c.name === n).id;
	assert.deepEqual(session.rawData[id('a')], [1, 2.5, 3, null, null, null, 4]);
	// Only number columns: a category column's text is its value.
	assert.deepEqual(session.rawData[id('g')], ['1', '2', '3', '4', '5', '6', '7']);
});

test('Cosinor by NAME resolves refs, pre-allocates out, leaves outputs empty', () => {
	const { session, errors } = normalizeSession({
		columns: [
			{ name: 'time', type: 'time', values: [0, 1, 2, 3] },
			{ name: 'y0', values: [1, 2, 1, 2] }
		],
		analyses: [{ name: 'Cosinor', args: { xIN: 'time', yIN: ['y0'], fixedPeriod: 24 } }]
	});
	assert.equal(errors.length, 0, errors.join('; '));
	const cos = findTP(session, 'Cosinor');
	// names resolved to ids
	assert.equal(cos.args.xIN, 0);
	assert.deepEqual(cos.args.yIN, [1]);
	// default params filled
	assert.equal(cos.args.useFixedPeriod, true);
	assert.equal(cos.args.nHarmonics, 1);
	// out pre-allocated: cosinorx (fixed, always present) + 8 metrics + one per-Y curve
	const keys = Object.keys(cos.args.out);
	assert.ok(keys.includes('period') && keys.includes('rsquared'));
	assert.ok(keys.includes('cosinory_1'), `expected cosinory_1 in ${keys}`);
	assert.ok(keys.includes('cosinorx'), 'cosinorx is a fixed output, always allocated');
	// every out id is a real column whose rawData is EMPTY (GUI computes it)
	for (const id of Object.values(cos.args.out)) {
		assert.ok(colById(session, id), `out column ${id} exists in data[]`);
		assert.deepEqual(session.rawData[id], []);
	}
});

test('yIN scalar is coerced to an array', () => {
	const { session } = normalizeSession({
		columns: [
			{ name: 't', values: [0, 1] },
			{ name: 'y', values: [1, 2] }
		],
		analyses: [{ name: 'Cosinor', args: { xIN: 't', yIN: 'y' } }]
	});
	assert.deepEqual(findTP(session, 'Cosinor').args.yIN, [1]);
});

test('nested params/inputs wrapper is flattened', () => {
	const { session, errors } = normalizeSession({
		columns: [
			{ name: 't', values: [0] },
			{ name: 'y', values: [1] }
		],
		analyses: [
			{ name: 'Cosinor', args: { inputs: { xIN: 't', yIN: ['y'] }, params: { fixedPeriod: 12 } } }
		]
	});
	assert.equal(errors.length, 0, errors.join('; '));
	const cos = findTP(session, 'Cosinor');
	assert.equal(cos.args.xIN, 0);
	assert.equal(cos.args.fixedPeriod, 12);
	assert.ok(!('inputs' in cos.args) && !('params' in cos.args));
});

test('per-Y output allocates one curve column per Y', () => {
	const { session } = normalizeSession({
		columns: [
			{ name: 't', values: [0, 1] },
			{ name: 'a', values: [1, 2] },
			{ name: 'b', values: [3, 4] }
		],
		analyses: [{ name: 'BinnedData', args: { xIN: 't', yIN: ['a', 'b'] } }]
	});
	const bin = findTP(session, 'BinnedData');
	assert.ok('binnedy_1' in bin.args.out && 'binnedy_2' in bin.args.out);
	assert.ok('binnedx' in bin.args.out);
});

test('SimulatedData BAKES its outputs so a downstream analysis has populated inputs', () => {
	const { session, errors } = normalizeSession({
		analyses: [
			{
				name: 'SimulatedData',
				args: {
					samplingPeriod_hours: 1,
					sections: [
						{
							duration_hours: 48,
							rhythmPeriod_hours: 24,
							rhythmPhase_hours: 0,
							rhythmAmplitude: 100,
							noiseEnabled: false,
							noiseMode: 'multiply',
							noiseAmplitude: 1
						}
					]
				}
			}
		]
	});
	assert.equal(errors.length, 0, errors.join('; '));
	const sim = findTP(session, 'SimulatedData');
	// 48h at 1h steps → 48 samples in BOTH outputs (not empty)
	assert.equal(session.rawData[sim.args.out.time].length, 48);
	assert.equal(session.rawData[sim.args.out.values].length, 48);
	// the time column carries type + format, or it renders as a raw number
	const timeCol = colById(session, sim.args.out.time);
	assert.equal(timeCol.type, 'time');
	assert.equal(timeCol.timeFormat, 'YYYY-MM-DD[T]HH:mm:ss.SSS[Z]');
	assert.match(session.rawData[sim.args.out.time][0], /^\d{4}-\d{2}-\d{2}T/);
});

test('SimulatedData is deterministic: same seed → same values', () => {
	const draft = (seed) => ({
		analyses: [{ name: 'SimulatedData', args: { seed, samplingPeriod_hours: 1 } }]
	});
	const a = normalizeSession(draft(7));
	const b = normalizeSession(draft(7));
	const c = normalizeSession(draft(8));
	const valsOf = (r) => r.session.rawData[findTP(r.session, 'SimulatedData').args.out.values];
	assert.deepEqual(valsOf(a), valsOf(b), 'same seed reproduces');
	assert.notDeepEqual(valsOf(a), valsOf(c), 'different seed diverges');
});

// A 'suffix' node (RhythmicityAnalysis) keys its per-Y outputs `${yid}_${suffix}` — the id
// LEADS, where every other node's trails. The name-mapping rule only knew about trailing ids,
// so these columns kept their id-keyed names and nothing could refer to them: the model writes
// NAMES and cannot know an id. It's also what the live app calls the column, so a built session
// and a hand-made one now agree.
test('suffix-node outputs are named after the Y column, so the model can plot them', () => {
	const { session, errors, warnings } = normalizeSession({
		columns: [
			{ name: 'time', type: 'time', values: [0, 1, 2, 3] },
			{ name: 'activity', values: [1, 2, 3, 4] }
		],
		analyses: [
			{
				name: 'RhythmicityAnalysis',
				args: { xIN: 'time', yIN: ['activity'], analysis: 'periodogram', pgMethod: 'Lomb-Scargle' }
			}
		],
		// Exactly what the catalogue now tells a model to write: the already-computed period/power
		// go on a SCATTERPLOT (a periodogram plot would recompute the spectrum — see the retype
		// tests). This test is about the OUTPUT NAMES resolving, so it uses the correct plot.
		plots: [{ type: 'scatterplot', series: [{ x: 'activity_period', y: 'activity_power' }] }]
	});
	assert.deepEqual(errors, []);
	assert.deepEqual(warnings, []);

	const tp = findTP(session, 'RhythmicityAnalysis');
	// The KEYS stay id-based — that's the node's own contract, and not the model's business.
	assert.deepEqual(Object.keys(tp.args.out), ['1_period', '1_power']);
	// The NAMES are what the model was told to use.
	const named = session.data.map((c) => c.name);
	assert.ok(named.includes('activity_period'), `expected activity_period in ${named}`);
	assert.ok(named.includes('activity_power'), `expected activity_power in ${named}`);

	// And the plot actually wired to them, rather than being dropped as unresolvable.
	const [series] = session.plots[0].plot.data;
	assert.equal(series.x.refId, tp.args.out['1_period']);
	assert.equal(series.y.refId, tp.args.out['1_power']);
});

// The catalogue is GENERATED and TRACKED, and `npm run build` regenerates it — so it has to be
// a pure function of the registry. It wasn't: SimulatedData/Random seed from entropy and
// SimulatedData/SequenceColumn default to the current clock, so every build rewrote the file
// with a new seed and timestamp. Tracked churn hides real changes and makes two developers
// conflict over noise.
// Split keys its per-Y outputs `${yid}_${segment}` — so with yIN [1] and two segments the keys
// are `1_1` and `1_2`. BOTH naming rules match `1_1`: read as `${prefix}${yid}` it becomes
// `1_values`, read as `${yid}_${suffix}` it becomes `values_1`. The trailing rule used to win,
// so one Split produced `1_values` AND `values_2` — two conventions from one node, neither of
// them guessable. A model asked to "split the data and plot each part" invented `values_0` /
// `values_1` and every downstream analysis was dropped.
test('Split names every segment the same way, and the way a model would guess', () => {
	const { session, errors } = normalizeSession({
		columns: [
			{ name: 'time', type: 'time', values: [0, 1, 2, 3] },
			{ name: 'values', values: [1, 2, 3, 4] }
		],
		analyses: [{ name: 'Split', args: { xIN: 'time', yIN: ['values'], splitTimes: [2] } }]
	});
	assert.deepEqual(errors, []);

	const tp = findTP(session, 'Split');
	// One segment per split point, plus the tail — keyed by id, as the node does internally.
	assert.deepEqual(Object.keys(tp.args.out), ['1_1', '1_2']);

	// ...but NAMED consistently after the Y column, so `values_1` and `values_2` are referable.
	const named = Object.values(tp.args.out).map((id) => colById(session, id).name);
	assert.deepEqual(named, ['values_1', 'values_2']);
});

// The units trap that made a user's periodograms blank: on a time axis the model gives split
// points as HOURS from the start (it reads "14 days" and emits 336), but the Split node compares
// against absolute epoch-ms. 336 ms lands on the first sample, so one segment is empty and every
// analysis downstream plots nothing. The normalizer bridges it using the baked time column.
test('Split on a TIME axis converts hours-from-start to absolute time', () => {
	const times = Array.from({ length: 49 }, (_, i) => i * 3600000); // epoch-ms, 0..48h hourly
	const { session, errors } = normalizeSession({
		columns: [
			{ name: 'time', type: 'time', values: times },
			{ name: 'values', values: times.map((_, i) => i) }
		],
		analyses: [{ name: 'Split', args: { xIN: 'time', yIN: ['values'], splitTimes: [24] } }]
	});
	assert.deepEqual(errors, []);
	// 24 HOURS from start (0) → the real 24 h boundary in ms, not the literal 24.
	assert.deepEqual(findTP(session, 'Split').args.splitTimes, [24 * 3600000]);
});

test('Split conversion honours a non-zero start time', () => {
	const start = Date.parse('2020-06-01T00:00:00.000Z');
	const times = Array.from({ length: 49 }, (_, i) => new Date(start + i * 3600000).toISOString());
	const { session } = normalizeSession({
		columns: [
			{ name: 'time', type: 'time', values: times },
			{ name: 'values', values: times.map((_, i) => i) }
		],
		analyses: [{ name: 'Split', args: { xIN: 'time', yIN: ['values'], splitTimes: [12] } }]
	});
	assert.deepEqual(findTP(session, 'Split').args.splitTimes, [start + 12 * 3600000]);
});

// "Compare X before vs after 21 Aug" — a CALENDAR question, not an offset. A STRING boundary is an
// absolute ISO date, converted by Date.parse (dataless — no recording start needed), distinct from a
// NUMBER boundary which stays hours-from-start. String-vs-number is unambiguous, so both conventions
// live in the one `splitTimes` array without a heuristic.
test('Split accepts an absolute ISO-date boundary, converting it via Date.parse (not hours)', () => {
	const start = Date.parse('2024-08-18T00:00:00.000Z');
	const times = Array.from({ length: 8 }, (_, i) => new Date(start + i * 86400000).toISOString());
	const { session, errors } = normalizeSession({
		columns: [
			{ name: 'time', type: 'time', values: times },
			{ name: 'values', values: times.map((_, i) => i) }
		],
		analyses: [
			{ name: 'Split', args: { xIN: 'time', yIN: ['values'], splitTimes: ['2024-08-21'] } }
		]
	});
	assert.deepEqual(errors, []);
	// The literal parsed date, NOT start + 2024*3600000 (which is what the hours path would produce).
	assert.deepEqual(findTP(session, 'Split').args.splitTimes, [Date.parse('2024-08-21')]);
});

test('Split warns and declines an absolute date on a non-time (relative) column', () => {
	const { warnings } = normalizeSession({
		columns: [
			{ name: 'hour', type: 'number', values: Array.from({ length: 48 }, (_, i) => i) },
			{ name: 'values', values: Array.from({ length: 48 }, (_, i) => i) }
		],
		analyses: [
			{ name: 'Split', args: { xIN: 'hour', yIN: ['values'], splitTimes: ['2024-08-21'] } }
		]
	});
	assert.ok(
		warnings.some((w) => /date/i.test(w) && /time column/i.test(w)),
		`expected a "date on a non-time column" warning, got: ${JSON.stringify(warnings)}`
	);
});

// The "1111111000" bug: a model asked to compare "7 of 10 vs 2 of 25 deaths" squeezed each group's
// per-subject 0/1 outcomes into ONE concatenated number, so every group column was length 1 and the
// ChiSquared ran on a degenerate single row. The prompt now steers away from this; the normalizer
// warns if it still happens.
test('ChiSquared warns when a group column has a single (concatenated) value', () => {
	const { warnings } = normalizeSession({
		columns: [
			{ name: 'groupA', values: [1111111000] }, // "7 of 10" concatenated — WRONG
			{ name: 'groupB', values: [1, 1, 0, 0, 0] } // a legitimate small group
		],
		analyses: [{ name: 'ChiSquared', args: { xIN: 'groupA', yIN: 'groupB' } }]
	});
	assert.ok(
		warnings.some(
			(w) => /ChiSquared/.test(w) && /one value|ONE value/i.test(w) && /groupA/.test(w)
		),
		`expected a single-value ChiSquared warning naming groupA, got: ${JSON.stringify(warnings)}`
	);
});

test('ChiSquared does NOT warn when both groups are proper per-subject outcome columns', () => {
	const { warnings } = normalizeSession({
		columns: [
			{ name: 'groupA', values: [1, 1, 1, 1, 1, 1, 1, 0, 0, 0] }, // 7 of 10
			{
				name: 'groupB',
				values: [1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
			} // 2 of 25
		],
		analyses: [{ name: 'ChiSquared', args: { xIN: 'groupA', yIN: 'groupB' } }]
	});
	assert.ok(
		!warnings.some((w) => /ChiSquared/.test(w)),
		`unexpected ChiSquared warning: ${JSON.stringify(warnings)}`
	);
});

test('Split rejects a yearless date, asking for a full one', () => {
	const start = Date.parse('2024-08-18T00:00:00.000Z');
	const times = Array.from({ length: 8 }, (_, i) => new Date(start + i * 86400000).toISOString());
	const { warnings } = normalizeSession({
		columns: [
			{ name: 'time', type: 'time', values: times },
			{ name: 'values', values: times.map((_, i) => i) }
		],
		analyses: [{ name: 'Split', args: { xIN: 'time', yIN: ['values'], splitTimes: ['21 Aug'] } }]
	});
	assert.ok(
		warnings.some((w) => /year/i.test(w)),
		`expected a "needs a year" warning, got: ${JSON.stringify(warnings)}`
	);
});

test('Split on a NUMERIC axis leaves splitTimes in the column’s own units', () => {
	const { session } = normalizeSession({
		columns: [
			{ name: 'x', values: [0, 1, 2, 3, 4] },
			{ name: 'y', values: [0, 1, 2, 3, 4] }
		],
		analyses: [{ name: 'Split', args: { xIN: 'x', yIN: ['y'], splitTimes: [2] } }]
	});
	assert.deepEqual(findTP(session, 'Split').args.splitTimes, [2]);
});

test('Split warns when a converted split falls outside the recording', () => {
	const times = Array.from({ length: 25 }, (_, i) => i * 3600000); // only 24 h of data
	const { warnings } = normalizeSession({
		columns: [
			{ name: 'time', type: 'time', values: times },
			{ name: 'v', values: times }
		],
		analyses: [{ name: 'Split', args: { xIN: 'time', yIN: ['v'], splitTimes: [999] } }] // 999 h ≫ 24 h
	});
	assert.ok(
		warnings.some((w) => /outside the recording/.test(w)),
		warnings.join('; ')
	);
});

test('a Split segment can be fed straight into another analysis, by name', () => {
	// The whole point: "split the data, then run a periodogram on each part". Time is epoch-ms
	// (hourly), and the split is 2 HOURS in — a real point inside the recording, so it converts
	// cleanly and raises no warning.
	const hourly = [0, 3600000, 7200000, 10800000];
	const { session, errors, warnings } = normalizeSession({
		columns: [
			{ name: 'time', type: 'time', values: hourly },
			{ name: 'values', values: [1, 2, 3, 4] }
		],
		analyses: [
			{ name: 'Split', args: { xIN: 'time', yIN: ['values'], splitTimes: [2] } },
			{
				name: 'RhythmicityAnalysis',
				args: { xIN: 'time', yIN: ['values_2'], analysis: 'periodogram', pgMethod: 'Lomb-Scargle' }
			}
		],
		plots: [
			{ type: 'periodogram', series: [{ time: 'values_2_period', values: 'values_2_power' }] }
		]
	});
	assert.deepEqual(errors, []);
	// The Split segment resolved as a named input and the analysis wired up.
	assert.ok(
		session.tableProcesses.some((t) => t.name === 'RhythmicityAnalysis'),
		'the analysis reading values_2 is present'
	);
	assert.ok(session.plots[0].plot.data[0].x.refId >= 0, 'the plot is wired, not dropped');
	// …and because those are already-computed period/power, the periodogram plot is corrected to
	// a scatterplot (see the dedicated retype tests below).
	assert.equal(session.plots[0].type, 'scatterplot');
	assert.ok(warnings.some((w) => /scatterplot/.test(w)));
});

test('a periodogram plot fed RhythmicityAnalysis period/power becomes a scatterplot', () => {
	// The reported bug: the computed period+power were wired into a periodogram PLOT, which
	// then ran a periodogram OF the spectrum — a curve peaking at ~6 h for a 20–28 h analysis.
	// Those outputs are already the spectrum; showing them is a scatterplot of period vs power.
	const { session, errors, warnings } = normalizeSession({
		analyses: [
			{
				name: 'SimulatedData',
				args: { seed: 1, samplingPeriod_hours: 0.5, sections: [{ duration_hours: 480 }] }
			},
			{
				name: 'RhythmicityAnalysis',
				args: { xIN: 'time', yIN: ['values'], analysis: 'periodogram' }
			}
		],
		plots: [
			{
				type: 'periodogram',
				name: 'PG',
				series: [{ time: 'values_period', values: 'values_power' }]
			}
		]
	});
	assert.deepEqual(errors, []);
	const plot = session.plots[0];
	assert.equal(plot.type, 'scatterplot', 'retyped from periodogram');
	// The series survives intact — period on x, power on y.
	assert.ok(plot.plot.data[0].x.refId >= 0 && plot.plot.data[0].y.refId >= 0);
	assert.ok(
		warnings.some((w) => /scatterplot of period vs power/.test(w)),
		warnings.join('; ')
	);
});

test('a periodogram plot fed RAW time-series is left alone', () => {
	// The legitimate use: a periodogram plot computes the spectrum from raw (time, values). Its
	// inputs are NOT RhythmicityAnalysis outputs, so it must stay a periodogram.
	const { session, warnings } = normalizeSession({
		analyses: [
			{
				name: 'SimulatedData',
				args: { seed: 1, samplingPeriod_hours: 0.5, sections: [{ duration_hours: 240 }] }
			}
		],
		plots: [{ type: 'periodogram', series: [{ time: 'time', values: 'values' }] }]
	});
	assert.equal(session.plots[0].type, 'periodogram', 'a raw-data periodogram is untouched');
	assert.equal(warnings.filter((w) => /scatterplot/.test(w)).length, 0);
});

test('a drafted spectrum series and Rhythmicity Analysis are NEW: red-noise background', () => {
	// As one added in the app (significanceBackgrounds.js): stored, so the ports reproduce it.
	// A periodogram series also stores its alpha, or its stored threshold style would load as
	// one saved before the line existed (hidden).
	const { session, errors } = normalizeSession({
		columns: [
			{ name: 't', values: Array.from({ length: 96 }, (_, i) => i) },
			{ name: 'v', values: Array.from({ length: 96 }, (_, i) => Math.sin((2 * Math.PI * i) / 24)) }
		],
		analyses: [
			{ name: 'RhythmicityAnalysis', args: { xIN: 't', yIN: ['v'] } },
			{ name: 'RhythmicityAnalysis', args: { xIN: 't', yIN: ['v'], pgBackground: 'white' } }
		],
		plots: [
			{ type: 'periodogram', series: [{ time: 't', values: 'v' }] },
			{ type: 'fft', series: [{ time: 't', values: 'v' }] },
			{ type: 'scatterplot', series: [{ x: 't', y: 'v' }] }
		]
	});
	assert.deepEqual(errors, []);
	const [fresh, named] = session.tableProcesses.filter((t) => t.name === 'RhythmicityAnalysis');
	assert.equal(fresh.args.pgBackground, 'red');
	assert.equal(fresh.args.fftBackground, 'red');
	assert.equal(named.args.pgBackground, 'white', 'a named background is kept');
	assert.equal(named.args.fftBackground, 'red');
	const [pg, fft, sc] = session.plots.map((p) => p.plot.data[0]);
	assert.equal(pg.background, 'red');
	assert.equal(pg.lsAlpha, 0.05);
	assert.equal(fft.background, 'red');
	assert.equal('background' in sc, false, 'only spectrum plots carry a background');
});

test('the generated catalogue holds no entropy or wall-clock values', async () => {
	const generated = (await import('./session-schema.generated.json', { with: { type: 'json' } }))
		.default;

	const volatile = [];
	const walk = (value, path) => {
		if (Array.isArray(value)) return value.forEach((v, i) => walk(v, `${path}[${i}]`));
		if (value && typeof value === 'object') {
			return Object.entries(value).forEach(([k, v]) => walk(v, `${path}.${k}`));
		}
		// A real timestamp is ~1.7e12; a real seed is a big random int. The placeholders are 0.
		const key = path.split('.').pop();
		if (/^(seed|startTime|endTime)/.test(key) && typeof value === 'number' && value !== 0) {
			volatile.push(`${path} = ${value}`);
		}
	};
	for (const [name, node] of Object.entries(generated.nodes)) walk(node.params ?? {}, name);

	assert.deepEqual(volatile, [], 'regenerating would churn these fields on every build');
});

test('the session version is registry-derived, not a hand-kept literal', async () => {
	const { session } = normalizeSession({
		analyses: [{ name: 'SimulatedData', args: { seed: 1 } }]
	});
	const generated = (await import('./session-schema.generated.json', { with: { type: 'json' } }))
		.default;

	// It must be the version the CATALOGUE was generated from — the same read, carried across
	// the boundary in a plain file rather than by importing core.svelte.js (which would drag the
	// app into a Worker bundle). Hand-maintaining it let it fall two versions behind the app.
	assert.equal(session.version, generated.generatedFromVersion);
	// A real version, not the 'unknown' fallback: shipping sessions stamped "unknown" would make
	// them untraceable, and it means someone committed a catalogue generated without a registry.
	assert.notEqual(session.version, 'unknown');
	assert.match(session.version, /^β\./);
});

test('provenance is opt-in, injected, and keeps the normalizer pure', () => {
	const draft = { analyses: [{ name: 'SimulatedData', args: { seed: 1 } }] };

	// A human-built session must not be labelled as AI-built, so no caller ⇒ no key at all
	// (`'generatedBy' in session` is false, not `generatedBy: null`).
	const plain = normalizeSession(draft);
	assert.equal('generatedBy' in plain.session, false);

	// Stamped verbatim when given — the normalizer never mints an id or reads the clock, which
	// is what keeps "same draft ⇒ same session" true.
	const fp = { source: 'ancir-nl', route: 'mcp', sessionId: 'abc', generatedAt: 'T' };
	const a = normalizeSession(draft, { provenance: fp });
	const b = normalizeSession(draft, { provenance: fp });
	assert.deepEqual(a.session.generatedBy, fp);
	assert.deepEqual(a.session, b.session, 'still deterministic with provenance');

	// Provenance is the ONLY difference it makes: strip it and the sessions are identical.
	delete a.session.generatedBy;
	assert.deepEqual(a.session, plain.session);
});

test('SequenceColumn time mode emits a time-typed, formatted column', () => {
	const { session } = normalizeSession({
		analyses: [
			{
				name: 'SequenceColumn',
				args: {
					seqType: 'time',
					startTime: Date.parse('2024-01-01T00:00:00.000Z'),
					stepHours: 1,
					count: 5
				}
			}
		]
	});
	const seq = findTP(session, 'SequenceColumn');
	const col = colById(session, seq.args.out.result);
	assert.equal(col.type, 'time');
	assert.equal(col.timeFormat, 'YYYY-MM-DD[T]HH:mm:ss.SSS[Z]');
	assert.equal(session.rawData[seq.args.out.result].length, 5);
});

test('generator with a generate() bakes its outputs (SequenceColumn)', () => {
	const { session } = normalizeSession({
		analyses: [{ name: 'SequenceColumn', args: { start: 0, step: 2, count: 5 } }]
	});
	const seq = findTP(session, 'SequenceColumn');
	assert.deepEqual(session.rawData[seq.args.out.result], [0, 2, 4, 6, 8]);
});

test('SequenceColumn output is usable as a NAMED input to an analysis, with baked data', () => {
	const { session, errors } = normalizeSession({
		analyses: [
			{ name: 'SequenceColumn', args: { start: 0, step: 1, count: 4 } },
			// reference the generator output by its key name "result"
			{ name: 'BinnedData', args: { xIN: 'result', yIN: ['result'] } }
		]
	});
	assert.equal(errors.length, 0, errors.join('; '));
	const bin = findTP(session, 'BinnedData');
	const seq = findTP(session, 'SequenceColumn');
	assert.equal(bin.args.xIN, seq.args.out.result); // resolved to the baked generator column
	assert.deepEqual(session.rawData[seq.args.out.result], [0, 1, 2, 3]);
});

test('unresolved column ref drops the analysis with an error', () => {
	const { session, errors } = normalizeSession({
		columns: [{ name: 't', values: [0] }],
		analyses: [{ name: 'Cosinor', args: { xIN: 't', yIN: ['does_not_exist'] } }]
	});
	assert.equal(session.tableProcesses.length, 0);
	assert.match(errors.join(' '), /does_not_exist/);
});

test('semantic validation drops a bad SimulatedData (invalid startTime)', () => {
	const { session, errors } = normalizeSession({
		analyses: [{ name: 'SimulatedData', args: { startTime: 'not-a-date' } }]
	});
	assert.equal(session.tableProcesses.length, 0);
	assert.match(errors.join(' '), /startTime/);
});

test('unknown analysis is reported, not emitted', () => {
	const { session, errors } = normalizeSession({
		analyses: [{ name: 'NoSuchNode', args: {} }]
	});
	assert.equal(session.tableProcesses.length, 0);
	assert.match(errors.join(' '), /Unknown analysis/);
});

test('a scalar yIN hallucinated onto a node does not crash the normalizer', () => {
	// A node that does not DECLARE yIN never coerces it, so a model that adds a bare `yIN` to a
	// generator left a raw string where output-column naming did `.map`. That TypeError was
	// uncaught and took the whole /build down — the browser only saw "Failed to fetch".
	for (const args of [
		{ N: 10, yIN: 'foo' },
		{ N: 10, yIN: 3 }
	]) {
		assert.doesNotThrow(() => normalizeSession({ analyses: [{ name: 'Random', args }] }));
		const { session } = normalizeSession({ analyses: [{ name: 'Random', args }] });
		assert.equal(session.tableProcesses.length, 1, 'the node still builds');
	}
});

test('schema is registry-derived: broad node coverage + Cosinor keeps its fixed cosinorx', () => {
	// Regression guard for the bug this whole exercise found: a hand-authored schema
	// missed Cosinor's fixed `cosinorx` output; the registry-derived one must carry it.
	assert.ok(Object.keys(SCHEMA).length >= 20, 'expected the full registry, not a hand-picked few');
	const cosOut = SCHEMA.Cosinor.out({ yIN: [7] }).map((o) => o.key);
	assert.ok(cosOut.includes('cosinorx'), `Cosinor fixed outputs must include cosinorx: ${cosOut}`);
	assert.ok(cosOut.includes('cosinory_7'), 'per-Y curve key derives from the y id');
	// BinnedData params come from the registry (the hand-authored ones were wrong).
	assert.ok('binMode' in SCHEMA.BinnedData.params, 'registry params, not guessed names');
});

test('suffix node (RhythmicityAnalysis) pre-allocates `${yid}_${suffix}` keys per method', () => {
	const draft = (args) => ({
		columns: [
			{ name: 't', values: [0, 1, 2] },
			{ name: 'y', values: [1, 2, 3] }
		],
		analyses: [{ name: 'RhythmicityAnalysis', args: { xIN: 't', yIN: ['y'], ...args } }]
	});
	// default periodogram (Lomb-Scargle) → period + power for y (column id 1)
	const pg = normalizeSession(draft({}));
	const pgKeys = Object.keys(pg.session.tableProcesses[0].args.out);
	assert.deepEqual(pgKeys.sort(), ['1_period', '1_power']);
	assert.equal(pg.warnings.length, 0, 'a baked combo must not warn');
	// NOT the collected-mode prefix — that would be the wrong key and silently break compute
	assert.ok(!pgKeys.some((k) => k.startsWith('rhythmicityy_')));

	// Chi-squared adds a `threshold` output — baked from the node's own helper
	const chi = normalizeSession(draft({ pgMethod: 'Chi-squared' }));
	assert.ok(Object.keys(chi.session.tableProcesses[0].args.out).includes('1_threshold'));

	// fft has an entirely different key set
	const fft = normalizeSession(draft({ analysis: 'fft' }));
	assert.deepEqual(Object.keys(fft.session.tableProcesses[0].args.out).sort(), [
		'1_frequency',
		'1_magnitude',
		'1_period',
		'1_phase'
	]);
});

test('un-baked discriminator combo warns instead of emitting wrong keys', () => {
	const { warnings } = normalizeSession({
		columns: [
			{ name: 't', values: [0, 1] },
			{ name: 'y', values: [1, 2] }
		],
		analyses: [
			{ name: 'RhythmicityAnalysis', args: { xIN: 't', yIN: ['y'], analysis: 'not-a-method' } }
		]
	});
	assert.match(warnings.join(' '), /no baked output keys/);
});

test('computed-output node (Split) pre-allocates one column per y × segment', () => {
	const { session, warnings, errors } = normalizeSession({
		columns: [
			{ name: 't', values: [0, 1, 2] },
			{ name: 'y', values: [1, 2, 3] }
		],
		analyses: [{ name: 'Split', args: { xIN: 't', yIN: ['y'], splitTimes: [1] } }]
	});
	assert.equal(errors.length, 0, errors.join('; '));
	assert.equal(warnings.length, 0, 'args-derived keys need no warning');
	const split = findTP(session, 'Split');
	// 1 split point → 2 segments for y (column id 1)
	assert.deepEqual(Object.keys(split.args.out).sort(), ['1_1', '1_2']);
	for (const id of Object.values(split.args.out)) assert.ok(colById(session, id));
});

test('MovingAnalysis pre-allocates movex + per-(y,stat) columns', () => {
	const { session, warnings } = normalizeSession({
		columns: [
			{ name: 't', values: [0, 1] },
			{ name: 'y', values: [1, 2] }
		],
		analyses: [{ name: 'MovingAnalysis', args: { xIN: 't', yIN: ['y'], analysis: 'periodogram' } }]
	});
	const ma = findTP(session, 'MovingAnalysis');
	// movex is the node's own fixed output; the stats are computed per y (column id 1), with a
	// peak p-value for the default Lomb-Scargle method (its Baluev FAP, v82.64).
	assert.deepEqual(Object.keys(ma.args.out).sort(), [
		'1_peak_period',
		'1_peak_power',
		'1_peak_pvalue',
		'movex'
	]);
	assert.equal(warnings.length, 0);
});

test('LongToWide reads its categories from the baked category column', () => {
	const { session, warnings } = normalizeSession({
		columns: [
			{ name: 'time', values: [0, 1, 2, 3] },
			{ name: 'group', type: 'category', values: ['ctrl', 'ko', 'ctrl', 'wt'] },
			{ name: 'val', values: [1, 2, 3, 4] }
		],
		analyses: [
			{ name: 'LongToWide', args: { timeIN: 'time', categoryIN: 'group', valueIN: 'val' } }
		]
	});
	const l2w = findTP(session, 'LongToWide');
	// `time` is its fixed output; one value_<category> per distinct group, de-duplicated
	assert.deepEqual(Object.keys(l2w.args.out).sort(), [
		'time',
		'value_ctrl',
		'value_ko',
		'value_wt'
	]);
	assert.equal(warnings.length, 0);
});

test('LongToWide warns (rather than guesses) when categories are not yet knowable', () => {
	// categoryIN wired to an ANALYSIS output → empty at emit time, so the categories in it
	// cannot be enumerated. Warn instead of inventing keys.
	const { warnings } = normalizeSession({
		columns: [
			{ name: 't', values: [0, 1] },
			{ name: 'y', values: [1, 2] }
		],
		analyses: [
			{ name: 'Cosinor', args: { xIN: 't', yIN: ['y'] } },
			{ name: 'LongToWide', args: { timeIN: 't', categoryIN: 'period', valueIN: 'y' } }
		]
	});
	assert.match(warnings.join(' '), /no data at emit time/);
});

test('plot emits refId series in the inner `plot.data`, not flat column ids', () => {
	const { session, errors } = normalizeSession({
		columns: [
			{ name: 'hour', values: [0, 1] },
			{ name: 'signal', values: [5, 6] }
		],
		plots: [{ type: 'scatterplot', inputs: { x: 'hour', y: 'signal' } }]
	});
	assert.equal(errors.length, 0, errors.join('; '));
	const p = session.plots[0];
	assert.equal(p.type, 'scatterplot');
	// the shape the GUI actually reads: plot.data[] with {refId} wrappers
	const s = p.plot.data[0];
	assert.deepEqual(s.x, { refId: 0 });
	assert.deepEqual(s.y, { refId: 1 });
	// …and the style slots MUST be present: the plot classes do an unguarded
	// LineClass.fromJSON(json.line) → json.colour, so an absent slot throws and
	// importJson silently skips the whole plot. Empty objects → class defaults.
	assert.ok(s.line.colour, 'line slot carries an explicit colour (palette fallback would crash)');
	assert.ok(s.points.colour, 'points slot carries an explicit colour');
	assert.ok(p.width > 0 && p.height > 0, 'carries a renderable box');
});

test('a requested series colour reaches a plot that reads a TOP-LEVEL colour (actogram)', () => {
	// "plot the binned profile in a pink actogram" produced a NAVY actogram: the colour was
	// written into the line/points slots, but the actogram reads `series.colour` directly, so it
	// never saw it and fell back to the palette. The colour must be emitted at the top level too.
	const { session, errors } = normalizeSession({
		columns: [
			{ name: 'binnedx', type: 'time', values: [0, 3600000] },
			{ name: 'act', values: [1, 2] }
		],
		plots: [{ type: 'actogram', series: [{ time: 'binnedx', values: 'act', colour: 'pink' }] }]
	});
	assert.deepEqual(errors, []);
	const s = session.plots[0].plot.data[0];
	assert.equal(s.colour, 'pink', 'the actogram reads this; it must carry the requested colour');
	// Still in the slots too, so line/points plots are unaffected.
	assert.equal(s.line.colour, 'pink');
});

test('a requested colour also reaches a plot that reads its OWN slot (boxplot)', () => {
	// The boxplot reads `series.boxPlot.{colour,fillColour}`, not the top-level colour, so the
	// style union has to carry a boxPlot slot or an AI "red boxplot" comes out palette-coloured.
	const { session, errors } = normalizeSession({
		columns: [
			{ name: 'g', values: [1, 1, 2, 2] },
			{ name: 'v', values: [3, 4, 5, 6] }
		],
		plots: [{ type: 'boxplot', series: [{ x: 'g', y: 'v', colour: 'red' }] }]
	});
	assert.deepEqual(errors, []);
	const s = session.plots[0].plot.data[0];
	assert.equal(s.boxPlot.colour, 'red', 'the box outline carries the requested colour');
	assert.equal(s.boxPlot.fillColour, 'red', 'and so does the fill');
});

test('a boxplot shows significance bars by default ("show the differences")', () => {
	// A boxplot exists to compare groups. The class defaults sig bars OFF and the minimal inner
	// never set them, so an AI "boxplot showing the differences" came out with none — the user
	// had to tick it by hand. Now it's on by default (matching Quick-Plot's GroupComparison).
	const { session } = normalizeSession({
		columns: [
			{ name: 'a', values: [1, 2, 3] },
			{ name: 'b', values: [4, 5, 6] }
		],
		plots: [
			{
				type: 'boxplot',
				series: [
					{ y: 'a', label: 'A' },
					{ y: 'b', label: 'B' }
				]
			}
		]
	});
	assert.equal(session.plots[0].plot.showSigBars, true);
});

test('a boxplot can opt OUT of significance bars', () => {
	const { session } = normalizeSession({
		columns: [{ name: 'a', values: [1, 2, 3] }],
		plots: [{ type: 'boxplot', showSigBars: false, series: [{ y: 'a', label: 'A' }] }]
	});
	assert.equal(session.plots[0].plot.showSigBars, false);
});

test('a boxplot group is ONE y-only series per column — no fabricated x/category', () => {
	// The reported mess: asked for three groups, the model built SIX Random nodes — three real
	// ones and three constant columns (Random multiply:0) to fake an x category per box, wired
	// into the boxplot's x. A group that is its own column needs only `y`; a series with no x is
	// drawn as one box, so three columns → three boxes, and no extra nodes.
	const { session, errors } = normalizeSession({
		analyses: [
			{
				name: 'Random',
				args: { N: 20, distribution: 'gaussian', offset: 0, multiply: 1, seed: 1 }
			},
			{
				name: 'Random',
				args: { N: 20, distribution: 'gaussian', offset: 0, multiply: 1, seed: 2 }
			},
			{ name: 'Random', args: { N: 20, distribution: 'gaussian', offset: 3, multiply: 1, seed: 3 } }
		],
		plots: [
			{
				type: 'boxplot',
				series: [
					{ y: 'result', label: 'A' },
					{ y: 'result_1', label: 'B' },
					{ y: 'result_2', label: 'C' }
				]
			}
		]
	});
	assert.deepEqual(errors, []);
	assert.equal(session.tableProcesses.length, 3, 'exactly three groups, none fabricated');
	const boxes = session.plots[0].plot.data;
	assert.equal(boxes.length, 3, 'one box per group');
	// Each series has a y and NO x — that is what draws one box per column.
	for (const b of boxes) {
		assert.ok(b.y?.refId >= 0, 'the group values are on y');
		assert.equal(b.x, undefined, 'no x/category column was invented');
	}
});

test('an omitted colour still defaults, and only the asked-for series is coloured', () => {
	const { session } = normalizeSession({
		columns: [
			{ name: 't', type: 'time', values: [0, 3600000] },
			{ name: 'a', values: [1, 2] }
		],
		plots: [{ type: 'actogram', series: [{ time: 't', values: 'a' }] }]
	});
	// No colour asked ⇒ a real default, never undefined (the actogram would palette-fallback).
	assert.ok(session.plots[0].plot.data[0].colour, 'a default colour is always present');
});

test('a plot carries MULTIPLE series, so raw data + fitted curve share one plot', () => {
	// The canonical Cosinor viz (matches AnCiR's own Quick-Plot): raw points + fit line.
	const { session, errors } = normalizeSession({
		columns: [
			{ name: 'hour', values: [0, 1] },
			{ name: 'signal', values: [5, 6] }
		],
		analyses: [{ name: 'Cosinor', args: { xIN: 'hour', yIN: ['signal'], fixedPeriod: 24 } }],
		plots: [
			{
				type: 'scatterplot',
				name: 'Cosinor: data + fit',
				series: [
					{ x: 'hour', y: 'signal', label: 'signal', kind: 'points' },
					{ x: 'cosinorx', y: 'cosinory_signal', label: 'signal fit', kind: 'line' }
				]
			}
		]
	});
	assert.equal(errors.length, 0, errors.join('; '));
	const data = session.plots[0].plot.data;
	assert.equal(data.length, 2, 'both series are emitted');

	const cos = findTP(session, 'Cosinor');
	// raw series: the analysis's OWN inputs, drawn as points
	assert.deepEqual(data[0].x, { refId: 0 });
	assert.deepEqual(data[0].y, { refId: 1 });
	assert.equal(data[0].points.draw, true);
	assert.equal(data[0].line.draw, false);
	assert.equal(data[0].label, 'signal');
	// fit series: the fit's x paired with the fit's y — NOT the fitted x against the raw y.
	// NB the out KEY is keyed by the y column's ID (`cosinory_1`) while the output COLUMN is
	// named after it (`cosinory_signal`) — the draft refers to the friendly name.
	assert.deepEqual(data[1].x, { refId: cos.args.out.cosinorx });
	assert.deepEqual(data[1].y, { refId: cos.args.out.cosinory_1 });
	assert.equal(colById(session, cos.args.out.cosinory_1).name, 'cosinory_signal');
	assert.equal(data[1].line.draw, true);
	assert.equal(data[1].points.draw, false);
	// and they're visually distinguishable
	assert.notEqual(data[0].points.colour, data[1].line.colour);
});

test('single-series `inputs` shorthand still works', () => {
	const { session, errors } = normalizeSession({
		columns: [
			{ name: 'hour', values: [0, 1] },
			{ name: 'signal', values: [5, 6] }
		],
		plots: [{ type: 'scatterplot', inputs: { x: 'hour', y: 'signal' } }]
	});
	assert.equal(errors.length, 0, errors.join('; '));
	assert.equal(session.plots[0].plot.data.length, 1);
	assert.deepEqual(session.plots[0].plot.data[0].x, { refId: 0 });
});

test('an unresolved ref in ANY series drops the plot rather than emitting half of it', () => {
	const { session, errors } = normalizeSession({
		columns: [
			{ name: 'hour', values: [0, 1] },
			{ name: 'signal', values: [5, 6] }
		],
		plots: [
			{
				type: 'scatterplot',
				series: [
					{ x: 'hour', y: 'signal' },
					{ x: 'hour', y: 'not_a_column' }
				]
			}
		]
	});
	assert.equal(session.plots.length, 0);
	assert.match(errors.join(' '), /not_a_column/);
});

test('schema exposes each fit node’s x/y pairing (registry-derived)', () => {
	// This is what the prompt teaches the model, so it must come from the registry.
	assert.deepEqual(SCHEMA.Cosinor.fitOut, { x: 'cosinorx', yPrefix: 'cosinory_' });
	assert.deepEqual(SCHEMA.FitFunction.fitOut, { x: 'fitx', yPrefix: 'fity_' });
	assert.equal(SCHEMA.GroupComparison.fitOut, null, 'non-fit nodes have none');
});

test('a time/values plot is READ by port name but STORED as x/y', () => {
	// The two vocabularies that broke the actogram. `time`/`values` are the PORT names the
	// registry advertises and the prompt teaches; the plot classes persist every series as
	// generic x/y and their fromJSON reads nothing else. This test previously asserted
	// `pg.time`, which locked the bug in: AnCiR loaded such a plot with refId -1 on every
	// input and then threw "undefined (reading 'left')" from the actogram's LightBand.
	const { session, errors } = normalizeSession({
		columns: [
			{ name: 't', values: [0, 1] },
			{ name: 'v', values: [5, 6] }
		],
		plots: [
			{ type: 'periodogram', inputs: { time: 't', values: 'v' } },
			{ type: 'histogram', inputs: { column: 'v' } }
		]
	});
	assert.equal(errors.length, 0, errors.join('; '));
	const pg = session.plots[0].plot.data[0];
	assert.deepEqual(pg.x, { refId: 0 }, 'the `time` port is stored as x');
	assert.deepEqual(pg.y, { refId: 1 }, 'the `values` port is stored as y');
	assert.equal(pg.time, undefined, 'port names must not be persisted — fromJSON ignores them');
	assert.equal(pg.values, undefined);
	// Periodogram reads line + thresholdline + points unguarded — all must be present
	for (const slot of ['line', 'thresholdline', 'points']) assert.ok(pg[slot]?.colour, slot);
	// histogram's single input keeps its own name: the class reads json.column.
	assert.deepEqual(session.plots[1].plot.data[0].column, { refId: 1 });
	// staggered so they don't stack
	assert.notDeepEqual(
		[session.plots[0].x, session.plots[0].y],
		[session.plots[1].x, session.plots[1].y]
	);
});

test('tableplot uses columnRefs/showCol, not x/y series', () => {
	const { session } = normalizeSession({
		columns: [
			{ name: 'a', values: [1] },
			{ name: 'b', values: [2] }
		],
		plots: [{ type: 'tableplot', inputs: ['a', 'b'] }]
	});
	assert.deepEqual(session.plots[0].plot, { columnRefs: [0, 1], showCol: [true, true] });
});

test('an actogram wired by port name loads WIRED (the reported bug)', () => {
	// The exact prompt: "bin it into 1 h bins and plot the binned profile in an actogram".
	// The model got it right (time/values are the actogram's real port names), but the emitted
	// series used those names as storage keys, ActogramDataclass.fromJSON read json.x/json.y,
	// found nothing, and defaulted both to refId -1. The user got an unwired actogram that
	// crashed the canvas. Every input must resolve to a REAL column id.
	const { session, errors } = normalizeSession({
		columns: [
			{ name: 'binnedx', values: [0, 1] },
			{ name: 'binnedy_values', values: [5, 6] }
		],
		plots: [
			{
				type: 'actogram',
				name: 'Binned profile',
				series: [{ time: 'binnedx', values: 'binnedy_values' }]
			}
		]
	});
	assert.equal(errors.length, 0, errors.join('; '));
	const s = session.plots[0].plot.data[0];
	assert.deepEqual(s.x, { refId: 0 });
	assert.deepEqual(s.y, { refId: 1 });
	assert.ok(s.x.refId >= 0 && s.y.refId >= 0, 'never the -1 that made the plot unwired');
});

test('a time/values plot also accepts the generic x/y vocabulary', () => {
	// The prompt's worked example is a scatterplot, so a model may reach for x/y on an actogram.
	// It means the same thing; refusing it would cost the user a plot for no reason.
	const { session, errors } = normalizeSession({
		columns: [
			{ name: 'hour', values: [0, 1] },
			{ name: 'act', values: [5, 6] }
		],
		plots: [{ type: 'actogram', inputs: { x: 'hour', y: 'act' } }]
	});
	assert.equal(errors.length, 0, errors.join('; '));
	assert.equal(session.plots.length, 1, 'the plot survives instead of being silently dropped');
	const s = session.plots[0].plot.data[0];
	assert.deepEqual(s.x, { refId: 0 });
	assert.deepEqual(s.y, { refId: 1 });
});

test('the port name wins when a spec carries both vocabularies', () => {
	const { session, errors } = normalizeSession({
		columns: [
			{ name: 'hour', values: [0, 1] },
			{ name: 'act', values: [5, 6] }
		],
		plots: [
			{ type: 'periodogram', series: [{ time: 'hour', values: 'act', label: 'act' }] },
			{ type: 'actogram', series: [{ time: 'hour', values: 'act', x: 'act', y: 'hour' }] }
		]
	});
	assert.equal(errors.length, 0, errors.join('; '));
	assert.deepEqual(session.plots[0].plot.data[0].x, { refId: 0 });
	assert.equal(session.plots[0].plot.data[0].label, 'act');
	assert.deepEqual(session.plots[1].plot.data[0].x, { refId: 0 }, 'time won over x');
	assert.deepEqual(session.plots[1].plot.data[0].y, { refId: 1 });
});

test('plots whose ports really are x/y, and histogram, are unaffected', () => {
	const scatter = normalizeSession({
		columns: [
			{ name: 'a', values: [1] },
			{ name: 'b', values: [2] }
		],
		plots: [{ type: 'scatterplot', inputs: { x: 'a', y: 'b' } }]
	});
	assert.equal(scatter.errors.length, 0, scatter.errors.join('; '));
	assert.deepEqual(scatter.session.plots[0].plot.data[0].x, { refId: 0 });
	assert.deepEqual(scatter.session.plots[0].plot.data[0].y, { refId: 1 });

	// histogram has ONE input, stored under its own name — it must not become `x`.
	const hist = normalizeSession({
		columns: [{ name: 'a', values: [1] }],
		plots: [{ type: 'histogram', inputs: { column: 'a' } }]
	});
	assert.equal(hist.errors.length, 0, hist.errors.join('; '));
	assert.deepEqual(hist.session.plots[0].plot.data[0].column, { refId: 0 });
	assert.equal(hist.session.plots[0].plot.data[0].x, undefined);
});

test('an unresolvable ref reports the PORT name the author used, not the storage name', () => {
	const { session, errors } = normalizeSession({
		columns: [{ name: 'hour', values: [0, 1] }],
		plots: [{ type: 'actogram', inputs: { time: 'hour', values: 'nope' } }]
	});
	assert.equal(session.plots.length, 0);
	assert.match(errors.join(' '), /actogram\.values: no column named "nope"/);
});

test('unknown plot type and unresolved plot refs are reported, not emitted', () => {
	const bogusType = normalizeSession({ plots: [{ type: 'nope', inputs: {} }] });
	assert.equal(bogusType.session.plots.length, 0);
	assert.match(bogusType.errors.join(' '), /Unknown plot type/);

	const badRef = normalizeSession({
		columns: [{ name: 'a', values: [1] }],
		plots: [{ type: 'scatterplot', inputs: { x: 'a', y: 'missing' } }]
	});
	assert.equal(badRef.session.plots.length, 0);
	assert.match(badRef.errors.join(' '), /missing/);
});

test('a dataview draft is refused, not built as a Table (Data View was removed in v82.0)', () => {
	const { session, errors } = normalizeSession({
		columns: [{ name: 'a', values: [1, 2] }],
		plots: [{ type: 'dataview', inputs: ['a'] }]
	});
	assert.equal(session.plots.length, 0);
	const msg = errors.join(' ');
	assert.match(msg, /Unknown plot type "dataview"/);
	assert.match(msg, /Data View was removed/);
	assert.match(msg, /"tableplot"/);
	// The valid types are listed, and dataview is not one of them.
	assert.match(msg, /Available: .*scatterplot/);
	assert.doesNotMatch(msg.split('Available:')[1], /dataview/);
});

test('session skeleton has every slice the GUI importJson expects', () => {
	const { session } = normalizeSession({ columns: [{ name: 'x', values: [1] }] });
	for (const k of [
		'rawData',
		'data',
		'plots',
		'tableProcesses',
		'storedValues',
		'chainRefs',
		'nodeNotes',
		'notes',
		'groups',
		'composites',
		'orphanProcesses',
		'nodeLayout',
		'version'
	]) {
		assert.ok(k in session, `missing slice ${k}`);
	}
	assert.ok(!('appState' in session)); // omitted on purpose → GUI keeps defaults
});

// A model asked for 100 phases emitted them as ONE run-together blob:
// values: ["00.20.40.60000000000000010.8…"]. That IS an array, which was the only thing checked,
// so a 400-character string landed in a column typed "number" and got plotted. Valid wiring,
// zero errors, total nonsense — the worst shape a failure can take.
test('a column of run-together numbers is rejected, not plotted', () => {
	// The real blob: 50 values from 0 to 9.8, run together, float artefacts and all.
	const blob = Array.from({ length: 50 }, (_, i) => i * 0.2).join('');
	const { session, errors } = normalizeSession({
		columns: [{ name: 'phase', type: 'number', values: [blob] }]
	});
	assert.equal(session.data.length, 0, 'garbage must not become a column');
	// Summarised, not echoed: a 400-character blob in an error message helps nobody.
	assert.match(errors[0], new RegExp(`values\\[0\\] is a ${blob.length}-character string`));
	assert.ok(errors[0].length < 500, 'the error must not BE the blob');
	// The message has to teach the fix: hand-typing is the cause, generators are the cure. It
	// reaches the MODEL via the repair round, which is what makes this self-correcting.
	assert.match(errors[0], /Random, SequenceColumn or SimulatedData/);
});

test('legitimate literal data still passes, blanks and all', () => {
	// The rejection must not cost a user who pasted real readings. Blanks are missing data.
	const { session, errors } = normalizeSession({
		columns: [
			{ name: 't', type: 'number', values: [0, 6, 12, null, 24] },
			{
				name: 'iso',
				type: 'time',
				values: ['2026-07-17T00:00:00.000Z', '2026-07-17T01:00:00.000Z']
			},
			{ name: 'label', type: 'category', values: ['wt', 'ko'] }
		]
	});
	assert.deepEqual(errors, []);
	assert.deepEqual(
		session.data.map((c) => c.name),
		['t', 'iso', 'label']
	);
	assert.deepEqual(session.rawData[0], [0, 6, 12, null, 24]);
});

test('a non-number in a number column names the offending index', () => {
	const { errors } = normalizeSession({
		columns: [{ name: 'v', type: 'number', values: [1, 2, 'about three', 4] }]
	});
	assert.match(errors[0], /values\[2\] is "about three", not a number/);
});

// Names are the ONLY way a draft refers to a column, so a duplicate name doesn't just look
// untidy — it makes a column unreachable. Two Random nodes both produce `result`, the name index
// kept the first, and the second's column sat in the session with nothing able to point at it.
// Every "50 here, 50 there" request was unbuildable however good the draft.
test('same-named outputs are uniquified so every column stays referenceable', () => {
	const { session, errors } = normalizeSession({
		analyses: [
			{
				name: 'Random',
				args: { N: 5, distribution: 'gaussian', offset: 0, multiply: 0.5, seed: 1 }
			},
			{
				name: 'Random',
				args: { N: 5, distribution: 'gaussian', offset: 5, multiply: 0.5, seed: 2 }
			},
			{ name: 'Random', args: { N: 5, distribution: 'gaussian', offset: 1, multiply: 0, seed: 3 } }
		],
		plots: [
			{
				type: 'circularphase',
				series: [
					{ time: 'result', values: 'result_2' },
					{ time: 'result_1', values: 'result_2' }
				]
			}
		]
	});
	assert.deepEqual(errors, [], 'the second and third Random must be nameable');
	assert.deepEqual(
		session.data.map((c) => c.name),
		['result', 'result_1', 'result_2']
	);
	// Each series points at a DIFFERENT phase column, sharing the constant one.
	const series = session.plots[0].plot.data;
	assert.deepEqual(
		series.map((s) => s.x.refId),
		[0, 1]
	);
	assert.deepEqual(
		series.map((s) => s.y.refId),
		[2, 2]
	);
});

test('uniquified generator columns still carry their own baked data', () => {
	// The names being distinct is worthless if they share values.
	const { session } = normalizeSession({
		analyses: [
			{
				name: 'Random',
				args: { N: 40, distribution: 'gaussian', offset: 0, multiply: 0.5, seed: 1 }
			},
			{
				name: 'Random',
				args: { N: 40, distribution: 'gaussian', offset: 5, multiply: 0.5, seed: 2 }
			}
		]
	});
	const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
	assert.ok(Math.abs(mean(session.rawData[0]) - 0) < 0.3, 'first is centred on 0');
	assert.ok(Math.abs(mean(session.rawData[1]) - 5) < 0.3, 'second is centred on 5');
});

test('a gaussian with multiply:0 is the way to make a constant column', () => {
	// The only route to a column of 1s: SequenceColumn's step:0 yields nothing. USAGE_NOTES
	// promises this, so it has to be true.
	const { session } = normalizeSession({
		analyses: [
			{ name: 'Random', args: { N: 6, distribution: 'gaussian', offset: 1, multiply: 0, seed: 1 } }
		]
	});
	assert.deepEqual(session.rawData[0], [1, 1, 1, 1, 1, 1]);
});

// SEC-1: FormulaColumn tokens are parsed against the app's fixed grammar here too, so a session
// minted by the Worker can never carry a JavaScript payload into the GUI.
test('FormulaColumn: a malicious text token is refused, not passed through', () => {
	const { session, errors } = normalizeSession({
		columns: [{ name: 'a', values: [1, 2, 3] }],
		analyses: [
			{
				name: 'FormulaColumn',
				args: {
					tokens: [
						{ type: 'col', id: 'a' },
						{ type: 'text', value: '" + ((window.__pwned=1), 0) + "' }
					]
				}
			}
		]
	});
	assert.equal(findTP(session, 'FormulaColumn'), undefined);
	assert.equal(errors.length, 1);
	assert.match(errors[0], /^FormulaColumn: .*Unexpected character/);
	assert.ok(!JSON.stringify(session).includes('__pwned'));
});

test('FormulaColumn: a valid formula keeps its tokens, column refs resolve by name', () => {
	const { session, errors } = normalizeSession({
		columns: [
			{ name: 'a', values: [1, 2, 3] },
			{ name: 'b', values: [4, 5, 6] }
		],
		analyses: [
			{
				name: 'FormulaColumn',
				args: {
					tokens: [
						{ type: 'text', value: 'log(' },
						{ type: 'col', id: 'a' },
						{ type: 'text', value: ') ^ 2 + ' },
						{ type: 'col', id: 'b' }
					]
				}
			}
		]
	});
	assert.deepEqual(errors, []);
	const tp = findTP(session, 'FormulaColumn');
	const ida = session.data.find((c) => c.name === 'a').id;
	const idb = session.data.find((c) => c.name === 'b').id;
	assert.deepEqual(tp.args.tokens, [
		{ type: 'text', value: 'log(' },
		{ type: 'col', id: ida },
		{ type: 'text', value: ') ^ 2 + ' },
		{ type: 'col', id: idb }
	]);
	assert.ok(tp.args.out.result >= 0);
});

test('FormulaColumn: an unresolvable column token or a bad token shape is refused', () => {
	for (const tokens of [
		[{ type: 'col', id: 'nope' }],
		[{ type: 'script', value: 'alert(1)' }],
		'a + b'
	]) {
		const { session, errors } = normalizeSession({
			columns: [{ name: 'a', values: [1, 2, 3] }],
			analyses: [{ name: 'FormulaColumn', args: { tokens } }]
		});
		assert.equal(findTP(session, 'FormulaColumn'), undefined, JSON.stringify(tokens));
		assert.equal(errors.length, 1, JSON.stringify(tokens));
		assert.match(errors[0], /^FormulaColumn: /);
	}
});

// The allow-list is the whole JS Math object (functions and constants), and nothing else.
test('FormulaColumn: every JS Math function and constant is accepted, bare or with Math.', () => {
	for (const value of [
		'atan2(',
		'Math.atan2(',
		'hypot(1, 2, ',
		'imul(3, ',
		'clz32(',
		'fround(',
		'cbrt(',
		'sign(',
		'trunc(',
		'Math.log1p(',
		'log2(',
		'expm1(',
		'acosh(',
		'tanh('
	]) {
		const twoArgs = /atan2|imul/.test(value) && !value.includes(',');
		const { session, errors } = normalizeSession({
			columns: [{ name: 'a', values: [1, 2, 3] }],
			analyses: [
				{
					name: 'FormulaColumn',
					args: {
						seed: 7,
						tokens: [
							{ type: 'text', value },
							{ type: 'col', id: 'a' },
							{
								type: 'text',
								value: `${twoArgs ? ', 1' : ''}) + PI + Math.LN2 + SQRT1_2 + Math.LOG10E + e + random() + Math.random()`
							}
						]
					}
				}
			]
		});
		assert.deepEqual(errors, [], value);
		assert.equal(findTP(session, 'FormulaColumn').args.seed, 7, value);
	}
});

test('FormulaColumn: escape routes stay refused (constructor, __proto__, Math["sin"], this, globalThis)', () => {
	for (const value of [
		' + Math.constructor',
		' + constructor',
		' + __proto__',
		' + Math["sin"](1)',
		' + this',
		' + globalThis',
		' + Math.constructor("return 1")()',
		' + toString()',
		' + Math.random'
	]) {
		const { session, errors } = normalizeSession({
			columns: [{ name: 'a', values: [1, 2, 3] }],
			analyses: [
				{
					name: 'FormulaColumn',
					args: {
						tokens: [
							{ type: 'col', id: 'a' },
							{ type: 'text', value }
						]
					}
				}
			]
		});
		assert.equal(findTP(session, 'FormulaColumn'), undefined, value);
		assert.equal(errors.length, 1, value);
		assert.match(errors[0], /^FormulaColumn: /, value);
	}
});

// ---- plot overlays (overlays plan 2026-10-15, step 2) ----
// A draft plot may carry `overlays` exactly as add_plot takes them. They are validated against
// the generated schema's per-plot table (plots[type].overlays), normalised by the app's own
// pure overlay spec, columns resolved by NAME, and emitted as the overlay JSON the GUI loads.
// An invalid overlay is dropped with an error; the plot always survives it.

const OVERLAY_COLUMNS = [
	{ name: 'time', values: [0, 1, 2, 3, 4, 5] },
	{ name: 'values', values: [1, 3, 1, 3, 1, 3] },
	{ name: 'crossing', values: [2, 4] }
];

test('plots[].overlays: valid overlays are emitted as overlay JSON, columns by name', () => {
	const { session, errors } = normalizeSession({
		columns: OVERLAY_COLUMNS,
		plots: [
			{
				type: 'periodogram',
				inputs: { time: 'time', values: 'values' },
				overlays: [
					{ kind: 'line', channels: { at: 24 }, label: '24 h' },
					{ kind: 'band', form: 'vertical', channels: { start: 20, end: 28 } },
					{ kind: 'line', form: 'vertical', channels: { at: 'crossing' } }
				]
			}
		]
	});
	assert.deepEqual(errors, []);
	const crossing = session.data.find((c) => c.name === 'crossing').id;
	assert.deepEqual(session.plots[0].plot.overlays, [
		{
			kind: 'line',
			form: 'vertical',
			label: '24 h',
			channels: { at: { columns: [], typed: [24] } }
		},
		{
			kind: 'band',
			form: 'vertical',
			channels: { start: { columns: [], typed: [20] }, end: { columns: [], typed: [28] } }
		},
		{
			kind: 'line',
			form: 'vertical',
			channels: { at: { columns: [{ refId: crossing }], typed: [] } }
		}
	]);
});

test('plots[].overlays: a form the plot does not allow drops THAT overlay with an error, and keeps the plot', () => {
	const { session, errors } = normalizeSession({
		columns: OVERLAY_COLUMNS,
		plots: [
			{
				type: 'correlogram',
				inputs: { time: 'time', values: 'values' },
				overlays: [
					{
						kind: 'band',
						form: 'ribbon',
						channels: { x: 'time', lower: 'values', upper: 'values' }
					},
					{ kind: 'line', form: 'horizontal', channels: { at: 0.5 } }
				]
			}
		]
	});
	assert.equal(session.plots.length, 1, 'the plot survives');
	assert.equal(session.plots[0].plot.data.length, 1);
	assert.deepEqual(
		session.plots[0].plot.overlays.map((o) => [o.kind, o.form]),
		[['line', 'horizontal']]
	);
	assert.equal(errors.length, 1);
	assert.equal(
		errors[0],
		'Plot "correlogram": overlays[0].form for a band on a correlogram must be one of vertical | horizontal (got "ribbon"). Overlay dropped.'
	);
});

test('plots[].overlays: a boxplot line with no form is horizontal; a vertical one is dropped with an error', () => {
	const { session, errors } = normalizeSession({
		columns: [
			{ name: 'group', values: [1, 1, 2, 2] },
			{ name: 'score', values: [1, 2, 3, 4] }
		],
		plots: [
			{
				type: 'boxplot',
				inputs: { x: 'group', y: 'score' },
				overlays: [
					{ kind: 'line', channels: { at: 2.5 }, label: 'threshold' },
					{ kind: 'line', form: 'vertical', channels: { at: 1 } },
					{ kind: 'band', channels: { lower: 1, upper: 2 } }
				]
			}
		]
	});
	assert.equal(session.plots.length, 1, 'the plot survives');
	assert.deepEqual(
		session.plots[0].plot.overlays.map((o) => [o.kind, o.form]),
		[
			['line', 'horizontal'],
			['band', 'horizontal']
		]
	);
	assert.deepEqual(errors, [
		'Plot "boxplot": overlays[1].form for a line on a boxplot must be one of horizontal (got "vertical"). Overlay dropped.'
	]);
});

test('plots[].overlays: an unknown column name drops the overlay with an error naming it', () => {
	const { session, errors } = normalizeSession({
		columns: OVERLAY_COLUMNS,
		plots: [
			{
				type: 'scatterplot',
				inputs: { x: 'time', y: 'values' },
				overlays: [{ kind: 'line', channels: { at: 'nope' } }]
			}
		]
	});
	assert.equal(session.plots.length, 1);
	assert.deepEqual(session.plots[0].plot.overlays, []);
	assert.equal(errors.length, 1);
	assert.match(errors[0], /^Plot "scatterplot": overlays\[0\]: no column named "nope"/);
});

test('plots[].overlays on a plot without overlays: one error, plot kept, no overlays key', () => {
	const { session, errors } = normalizeSession({
		columns: OVERLAY_COLUMNS,
		plots: [
			{
				type: 'actogram',
				inputs: { time: 'time', values: 'values' },
				overlays: [{ kind: 'line', channels: { at: 3 } }]
			}
		]
	});
	assert.equal(session.plots.length, 1);
	assert.equal('overlays' in session.plots[0].plot, false);
	assert.equal(errors.length, 1);
	assert.match(
		errors[0],
		/^Plot "actogram" does not support overlays\. Plots that do: .*periodogram/
	);
});

test('plots[].overlays: the allowed forms come from the generated schema, not a list kept here', () => {
	// A schema whose periodogram allows horizontal lines only refuses the vertical one.
	const plots = {
		...PLOTS,
		periodogram: {
			...PLOTS.periodogram,
			overlays: { line: { horizontal: [{ key: 'at', axis: 'y', dynamic: false }] } }
		}
	};
	const { session, errors } = normalizeSession(
		{
			columns: OVERLAY_COLUMNS,
			plots: [
				{
					type: 'periodogram',
					inputs: { time: 'time', values: 'values' },
					overlays: [
						{ kind: 'line', form: 'vertical', channels: { at: 24 } },
						{ kind: 'line', channels: { at: 2 } }
					]
				}
			]
		},
		{ plots }
	);
	assert.deepEqual(
		session.plots[0].plot.overlays.map((o) => o.form),
		['horizontal']
	);
	assert.equal(errors.length, 1);
	assert.match(errors[0], /must be one of horizontal \(got "vertical"\)/);
});

// A new free-period fit starts where one added from the palette does (the app's
// autoPeriodRange): 1 to 30 h on a TIME x (v82.30), the Nyquist period to the record span on a
// NUMBER x; a range the model names is kept. Pinned against the app's own function on an app
// Column by mcp/test/engine.defaults.test.js.
test('free-period fits: 1..30 h on a time x, Nyquist..span on a number x, unless a range is named', () => {
	const times = Array.from({ length: 49 }, (_, i) => i * 3600000);
	const columns = [
		{ name: 'time', type: 'time', values: times },
		// Days: sampled hourly (1/24), so Nyquist 2/24 (0.0834 rounded up) to a span of 2.
		{ name: 'n', values: times.map((_, i) => i / 24) },
		{ name: 'values', values: times.map((_, i) => Math.cos(i / 4)) }
	];
	const fits = ['Cosinor', 'RectangularWave', 'DoubleLogistic', 'FitFunction'];
	const { session, errors } = normalizeSession({
		columns,
		analyses: [
			...fits.map((name) => ({ name, args: { xIN: 'time', yIN: ['values'] } })),
			{ name: 'Cosinor', args: { xIN: 'time', yIN: ['values'], minPeriod: 2, maxPeriod: 40 } },
			{ name: 'Cosinor', args: { xIN: 'time', yIN: ['values'], maxPeriod: 40 } },
			{ name: 'Cosinor', args: { xIN: 'n', yIN: ['values'] } }
		]
	});
	assert.deepEqual(errors, []);
	const tps = session.tableProcesses;
	for (const name of fits) {
		const tp = tps.find((t) => t.name === name);
		assert.deepEqual([tp.args.minPeriod, tp.args.maxPeriod], [1, 30], name);
	}
	const cos = tps.filter((t) => t.name === 'Cosinor');
	assert.deepEqual([cos[1].args.minPeriod, cos[1].args.maxPeriod], [2, 40]);
	assert.deepEqual([cos[2].args.minPeriod, cos[2].args.maxPeriod], [1, 40]);
	assert.deepEqual([cos[3].args.minPeriod, cos[3].args.maxPeriod], [0.0834, 2]);
});

test('JoinData: the time inputs are optional; a draft without them stacks (no jointime)', () => {
	const { session, errors } = normalizeSession({
		columns: [
			{ name: 'amp1', values: [3, 2.5] },
			{ name: 'amp2', values: [1, 1.5, 2] }
		],
		analyses: [
			{
				name: 'JoinData',
				args: { aValuesIN: ['amp1'], bValuesIN: ['amp2'] }
			}
		]
	});
	assert.equal(errors.length, 0, errors.join('; '));
	const join = findTP(session, 'JoinData');
	assert.equal(join.args.sourceColumn, null);
	assert.deepEqual(Object.keys(join.args.out).sort(), ['joined_0', 'joined_1', 'source']);
});

// ---- time columns: text format and zone (per-column time zone, plan section 5e) ----------

test('a time column of ISO text gets the format the app reads it with; epoch ms get none', () => {
	const { session, errors } = normalizeSession({
		columns: [
			{ name: 'iso', type: 'time', values: ['2024-04-01T12:00:00', null, '2024-04-01T13:00:00'] },
			{ name: 'ms', type: 'time', values: ['2024-04-01T12:00:00.000Z'] },
			{ name: 'off', type: 'time', values: ['2024-04-01 12:00+1300'] },
			{ name: 'two', type: 'time', values: ['2024-04-01 12:00', '2024-04-01 12:00:30'] },
			{ name: 'epoch', type: 'time', values: [0, '3600000'] }
		]
	});
	assert.deepEqual(errors, []);
	const fmt = Object.fromEntries(session.data.map((c) => [c.name, c.timeFormat]));
	assert.deepEqual(fmt, {
		iso: 'YYYY-MM-DD[T]HH:mm:ss',
		ms: 'YYYY-MM-DD[T]HH:mm:ss.SSSZ',
		off: 'YYYY-MM-DD HH:mmZZ',
		two: ['YYYY-MM-DD HH:mm', 'YYYY-MM-DD HH:mm:ss'],
		epoch: undefined
	});
	assert.ok(!('timeFormat' in session.data[4]));
});

test('time_zone is stored as the app stores it: canonical, and absent for utc', () => {
	const { session, errors } = normalizeSession({
		columns: [
			{ name: 'nz', type: 'time', values: ['2024-04-01 12:00'], time_zone: 'Pacific/Auckland' },
			{ name: 'fixed', type: 'time', values: ['2024-04-01 12:00'], time_zone: '+0530' },
			{ name: 'utc', type: 'time', values: ['2024-04-01 12:00'], time_zone: 'UTC' },
			{ name: 'alias', type: 'time', values: [0], timeZone: 'Europe/London' },
			{ name: 'none', type: 'time', values: [0] }
		]
	});
	assert.deepEqual(errors, []);
	const zone = Object.fromEntries(session.data.map((c) => [c.name, c.timeZone]));
	assert.deepEqual(zone, {
		nz: 'Pacific/Auckland',
		fixed: '+05:30',
		utc: undefined,
		alias: 'Europe/London',
		none: undefined
	});
	assert.ok(!('timeZone' in session.data[2]));
	assert.ok(!('timeZone' in session.data[4]));
});

test('a bad zone or unreadable times skip the column with a clear error', () => {
	const { session, errors } = normalizeSession({
		columns: [
			{ name: 'a', type: 'time', values: ['2024-04-01 12:00'], time_zone: 'NZST' },
			{ name: 'b', values: [1, 2], time_zone: 'Pacific/Auckland' },
			{ name: 'c', type: 'time', values: ['1 April 2024 12:00'] },
			{ name: 'd', type: 'time', values: [0, '2024-04-01 12:00'] },
			{ name: 'e', type: 'time', values: ['2024-04-01 12:00', '2024-04-01 12:00Z'] },
			{ name: 'f', type: 'time', values: ['2024-04-01T12:00:00.5'] }
		]
	});
	assert.deepEqual(session.data, []);
	assert.equal(errors.length, 6);
	assert.match(errors[0], /^Column "a": time_zone "NZST" is not a time zone\. Use an IANA name/);
	assert.match(errors[1], /^Column "b": time_zone is only for a time column/);
	assert.match(
		errors[2],
		/^Column "c" is type "time" but values\[0\] is "1 April 2024 12:00"\. Write times as ISO 8601/
	);
	assert.match(errors[3], /^Column "d" mixes epoch numbers and text times/);
	assert.match(errors[4], /^Column "e" has some times with an offset/);
	assert.match(errors[5], /^Column "f" is type "time" but values\[0\]/);
	for (const e of errors) assert.match(e, /Skipped\.$/);
});

// A column-valued PARAM (a fit's outputX, Sort's sortOnId) takes a NAME like xIN / yIN
// (src/lib/core/columnRefParams.js). Before, the name reached the session as a string the node
// ignores, so the curve was silently evaluated at the input x.
test('outputX and sortOnId resolve from a column name; an unknown name is refused', () => {
	const columns = [
		{ name: 'time_h', values: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
		{ name: 'signal', values: [1, 2, 3, 4, 5, 4, 3, 2, 1, 2, 3, 4] },
		{ name: 'grid', values: [0, 6, 12] }
	];
	const { session, errors } = normalizeSession({
		columns,
		analyses: [
			{ name: 'Cosinor', args: { xIN: 'time_h', yIN: ['signal'], outputX: 'grid' } },
			{ name: 'FitFunction', args: { xIN: 'time_h', yIN: ['signal'], outputX: 'time_h' } },
			{ name: 'Sort', args: { yIN: ['time_h', 'signal'], sortOnId: 'signal' } },
			{ name: 'TrendFit', args: { xIN: 'time_h', yIN: ['signal'], outputX: -1 } }
		]
	});
	assert.deepEqual(errors, []);
	const id = (n) => session.data.find((c) => c.name === n).id;
	assert.equal(findTP(session, 'Cosinor').args.outputX, id('grid'));
	assert.equal(findTP(session, 'FitFunction').args.outputX, id('time_h'));
	assert.equal(findTP(session, 'Sort').args.sortOnId, id('signal'));
	assert.equal(findTP(session, 'TrendFit').args.outputX, -1);

	const bad = normalizeSession({
		columns,
		analyses: [{ name: 'Cosinor', args: { xIN: 'time_h', yIN: ['signal'], outputX: 'nope' } }]
	});
	assert.equal(findTP(bad.session, 'Cosinor'), undefined);
	assert.match(
		bad.errors[0],
		/Cosinor\.outputX: no column named "nope"\. Available: time_h, signal, grid/
	);
});

// A Rayleigh test drafted with no `unit` used to take the default, radians, whatever the
// values were: clock hours read as radians, a weak R and no warning. The draft now gets the
// unit the values are in, by the app's own rule (utils/angleUnit.js); a stated unit is kept.
const CLOCK_HOURS = Array.from({ length: 24 }, (_, i) => 10.87 + (i * (16.98 - 10.87)) / 23);
const rayleighDraft = (values, args = {}, extra = []) =>
	normalizeSession({
		columns: [{ name: 'phase', values }, ...extra],
		analyses: [{ name: 'RayleighTest', args: { yIN: ['phase'], ...args } }]
	});

test('Rayleigh test: an omitted unit is read from the values', () => {
	for (const [values, unit] of [
		[CLOCK_HOURS, 'hours'],
		[[0.1, 1.2, 3.1, 6.2, 2.2], 'radians'],
		[[-3.1, -1, 0.5, 3.1], 'radians'],
		[[-11, -3, 4, 11.5], 'hours'],
		[[10, 95, 180, 270, 359], 'degrees'],
		[[-170, -20, 40, 175], 'degrees'],
		[[400, 900, 1300], 'radians']
	]) {
		const { session, errors } = rayleighDraft(values);
		assert.equal(errors.length, 0, errors.join('; '));
		assert.equal(findTP(session, 'RayleighTest').args.unit, unit, JSON.stringify(values));
	}
	// The period the hours run over is the draft's.
	const long = rayleighDraft([2, 9, 17, 26, 27.5], { period: 28 });
	assert.equal(findTP(long.session, 'RayleighTest').args.unit, 'hours');
});

test('Rayleigh test: a stated unit is kept, and a timed test infers nothing', () => {
	for (const unit of ['radians', 'degrees', 'hours']) {
		const { session } = rayleighDraft(CLOCK_HOURS, { unit });
		assert.equal(findTP(session, 'RayleighTest').args.unit, unit);
	}
	// With a time wired the values are weights (counts), not angles: the default stands.
	const timed = rayleighDraft(CLOCK_HOURS, { timeIN: 'time' }, [
		{ name: 'time', type: 'time', values: CLOCK_HOURS.map((_, i) => i * 3600000) }
	]);
	assert.equal(timed.errors.length, 0, timed.errors.join('; '));
	assert.equal(findTP(timed.session, 'RayleighTest').args.unit, 'radians');
});

// Decision 2026-12-21: a drafted Correlation is a NEW node: Spearman, no normality pre-test.
// The retired 'auto' is only for sessions saved with it, so a draft never carries it.
test('a drafted Correlation is Spearman; the retired "auto" is replaced, with a warning', () => {
	const columns = [
		{ name: 'a', values: [1, 2, 3, 4, 5] },
		{ name: 'b', values: [2, 1, 4, 3, 5] }
	];
	assert.equal(SCHEMA.Correlation.params.method, 'spearman');
	const draft = (args) =>
		normalizeSession({
			columns,
			analyses: [{ name: 'Correlation', args: { yIN: ['a', 'b'], ...args } }]
		});

	const omitted = draft({});
	assert.deepEqual(omitted.errors, []);
	assert.equal(findTP(omitted.session, 'Correlation').args.method, 'spearman');
	assert.ok(!omitted.warnings.some((w) => /Correlation/.test(w)));

	const auto = draft({ method: 'auto' });
	assert.equal(findTP(auto.session, 'Correlation').args.method, 'spearman');
	assert.ok(auto.warnings.some((w) => /method "auto" is retired/.test(w)));

	assert.equal(findTP(draft({ method: 'pearson' }).session, 'Correlation').args.method, 'pearson');
});
