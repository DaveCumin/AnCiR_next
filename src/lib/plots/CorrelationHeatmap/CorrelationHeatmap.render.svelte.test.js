// @ts-nocheck
/**
 * Correlation heatmap: what the figure draws (test review 2026-12-18). The plot had no test
 * of its own: the registry guards build, save and restyle it, and correlationGrid.test.js
 * pins the maths, but nothing checked that the drawn matrix is the matrix (cell count,
 * values, symmetric colours, the tooltip p, the method switch, the empty state, the
 * downloaded table).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import { flushSync } from 'svelte';
import { core } from '$lib/core/core.svelte.js';
import { Column } from '$lib/core/Column.svelte';
import CorrelationHeatmap, { CorrelationHeatmapClass } from './CorrelationHeatmap.svelte';

function mkCol(name, values) {
	const c = new Column({ type: 'number', data: -1 });
	c.customName = name;
	core.rawData.set(c.id, values);
	c.data = c.id;
	core.data.push(c);
	return c.id;
}

const X = [1, 2, 3, 4, 5, 6, 7, 8];

/** A heatmap of the given columns on a 400 x 400 figure. */
function mkHeatmap(cols) {
	const wrapper = { id: 7, type: 'correlationheatmap', name: 'h', width: 400, height: 400 };
	const p = new CorrelationHeatmapClass(wrapper, null);
	for (const [name, values] of cols) p.addData({ column: { refId: mkCol(name, values) } });
	wrapper.plot = p;
	return { wrapper, p };
}

const draw = (wrapper) =>
	render(CorrelationHeatmap, { props: { theData: wrapper, which: 'plot' } }).container;
const cellTexts = (svg) =>
	[...svg.querySelectorAll('g > text[text-anchor="middle"]')].map((t) => t.textContent.trim());

beforeEach(() => {
	core.data = [];
	core.rawData = new Map();
});
afterEach(() => cleanup());

describe('CorrelationHeatmap draws the correlation matrix', () => {
	const three = [
		['up', X],
		['down', X.map((v) => 10 - v)],
		['wiggle', [2, 1, 4, 3, 6, 5, 8, 7]]
	];

	it('one cell per pair, the values printed, the labels on both axes', () => {
		const { wrapper } = mkHeatmap(three);
		const svg = draw(wrapper);
		expect(svg.querySelectorAll('rect title')).toHaveLength(9);
		const texts = cellTexts(svg);
		// Row-major: up/up, up/down, up/wiggle, down/up, ...
		expect(texts.slice(0, 2)).toEqual(['1.00', '-1.00']);
		expect(texts[4]).toBe('1.00'); // the diagonal
		expect(texts[8]).toBe('1.00');
		// up and down are exactly opposite, so each correlates with wiggle equally and oppositely.
		expect(Number(texts[2])).toBeCloseTo(-Number(texts[5]), 10);
		const labels = [...svg.querySelectorAll('text[font-size="11"]')].map((t) => t.textContent);
		expect(labels.filter((l) => l === 'wiggle')).toHaveLength(2);
	});

	it('is symmetric: cell (i, j) and (j, i) have the same colour and value', () => {
		const { wrapper } = mkHeatmap(three);
		const rects = [...draw(wrapper).querySelectorAll('rect')].filter((r) =>
			r.querySelector('title')
		);
		const fill = (i, j) => rects[i * 3 + j].getAttribute('fill');
		expect(fill(0, 2)).toBe(fill(2, 0));
		expect(fill(1, 2)).toBe(fill(2, 1));
		// r = +1 and r = -1 sit at opposite ends of the diverging map.
		expect(fill(0, 0)).not.toBe(fill(0, 1));
	});

	it('the tooltip gives r and the p of an off-diagonal pair, and no p on the diagonal', () => {
		const { wrapper } = mkHeatmap(three);
		const titles = [...draw(wrapper).querySelectorAll('rect title')].map((t) =>
			t.textContent.replace(/\s+/g, ' ').trim()
		);
		expect(titles[0]).toBe('up ~ up: r=1.00');
		expect(titles[1]).toMatch(/^up ~ down: r=-1\.00, p [=<]/);
	});

	it('Spearman ranks: a monotone but curved pair is r = 1 by rank, below 1 by Pearson', () => {
		const { wrapper, p } = mkHeatmap([
			['x', X],
			['x cubed', X.map((v) => v ** 3)]
		]);
		expect(p.matrix.r[0][1]).toBeLessThan(0.99);
		p.method = 'spearman';
		flushSync();
		expect(p.matrix.r[0][1]).toBeCloseTo(1, 12);
		expect(cellTexts(draw(wrapper))[1]).toBe('1.00');
	});

	it('hides the printed values when asked, keeping the cells', () => {
		const { wrapper, p } = mkHeatmap(three);
		p.showValues = false;
		const svg = draw(wrapper);
		expect(cellTexts(svg)).toEqual([]);
		expect(svg.querySelectorAll('rect title')).toHaveLength(9);
	});

	it('with fewer than two columns it asks for more instead of drawing a matrix', () => {
		const { wrapper } = mkHeatmap([['only', X]]);
		const svg = draw(wrapper);
		expect(svg.textContent).toMatch(/Wire two or more columns/);
		expect(svg.querySelectorAll('rect title')).toHaveLength(0);
	});

	it('a constant column has no correlation: blank cells, not a number', () => {
		const { wrapper, p } = mkHeatmap([
			['x', X],
			['flat', X.map(() => 5)]
		]);
		expect(Number.isFinite(p.matrix.r[0][1])).toBe(false);
		const rects = [...draw(wrapper).querySelectorAll('rect')].filter((r) =>
			r.querySelector('title')
		);
		expect(rects[1].getAttribute('fill')).toBe('transparent');
	});

	it('downloads the matrix with the column names as both header and row labels', () => {
		const { p } = mkHeatmap(three);
		const { headers, rows } = p.getDownloadData();
		expect(headers).toEqual(['', 'up', 'down', 'wiggle']);
		expect(rows.map((r) => r[0])).toEqual(['up', 'down', 'wiggle']);
		expect(rows[0][1]).toBe(1);
		expect(rows[0][2]).toBeCloseTo(-1, 12);
	});
});
