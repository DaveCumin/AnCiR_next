// @ts-nocheck
// What the autocorrelation says about the times it was given (utils/correlogram.js
// ACF_WARNINGS, C25 2026-12-21) reaches the series' Data tab through dataWarnings: a stray time
// that limited the lags, rows sorted by time. A series with times in order says neither.
import { describe, it, expect, beforeEach } from 'vitest';
import { core } from '$lib/core/core.svelte.js';
import { Column } from '$lib/core/Column.svelte';
import { Correlogramclass } from './Correlogram.svelte';
import { ACF_WARNINGS } from '$lib/utils/correlogram.js';

function mkCol(name, values) {
	const c = new Column({ type: 'number', data: -1 });
	c.customName = name;
	core.rawData.set(c.id, values);
	c.data = c.id;
	core.data.push(c);
	return c.id;
}

// Uneven on purpose (one row missing): the time-pair path, where the lag count is not
// bounded by the sample count.
const T = Array.from({ length: 121 }, (_, i) => i).filter((i) => i !== 50);
const Y = T.map((t) => Math.cos((2 * Math.PI * t) / 24) + 0.3 * Math.sin(t * 1.7));
const wrapper = () => ({ id: 1, type: 'correlogram', name: 'c', width: 400, height: 300 });
const series = (t, y) =>
	Correlogramclass.fromJSON(wrapper(), {
		data: [{ x: { refId: mkCol('t', t) }, y: { refId: mkCol('y', y) } }]
	}).data[0];

beforeEach(() => {
	core.data = [];
	core.rawData = new Map();
});

describe('Correlogram: warnings from the autocorrelation', () => {
	it('times in order: neither warning', () => {
		const d = series(T, Y);
		expect(d.acfData.warnings).toBeUndefined();
		expect(d.dataWarnings.some((w) => Object.values(ACF_WARNINGS).includes(w))).toBe(false);
	});

	it('one stray time: the lags are limited, the rhythm is still read, and the series says so', () => {
		const t = T.slice();
		t[t.length - 1] = 1.6e6; // one row typed about 180 years late
		const d = series(t, Y);
		expect(d.dataWarnings[0]).toBe(ACF_WARNINGS.lagsLimited);
		// The lags stop at the span of the other 119 rows.
		expect(d.acfData.lags.length).toBe(120);
		expect(Math.abs(d.peak.lag - 24)).toBeLessThanOrEqual(1);
	});

	it('rows out of order: sorted, the same correlogram, and the series says so', () => {
		const want = series(T, Y).acfData.correlations;
		const order = T.map((_, i) => i).reverse();
		const d = series(
			order.map((i) => T[i]),
			order.map((i) => Y[i])
		);
		expect(d.dataWarnings).toContain(ACF_WARNINGS.sorted);
		expect(d.acfData.correlations).toEqual(want);
	});
});
