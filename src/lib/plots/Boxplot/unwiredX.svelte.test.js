// A boxplot with y wired and no x draws one box per series, which is a supported layout, not a
// broken one. It read the unwired x (a Column with refId -1) with getData() in eight places,
// and every such read logged "Column ... has a broken reference." on each redraw, so a correct
// plot filled the console with errors (exemplar GUI check, 2026-12-03). Every channel read now
// goes through channelValues, which treats an unwired channel as empty without reading it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Boxplotclass, channelValues } from './Boxplot.svelte';
import { Column } from '$lib/core/Column.svelte';

afterEach(() => vi.restoreAllMocks());

function yOnlyPlot(over = {}) {
	const b = new Boxplotclass(null, null);
	b.data = [
		['A', [1, 2, 3, 4, 5]],
		['B', [4, 5, 6, 7, 8]],
		['C', [7, 8, 9, 10, 11]]
	].map(([label, y]) => ({
		label,
		x: new Column({ refId: -1 }),
		y: { getData: () => y },
		boxPlot: { draw: true, outlierMethod: 'iqr', iqrMultiplier: 1.5, zThreshold: 3 }
	}));
	Object.assign(b, over);
	return b;
}

describe('Boxplot with y only (x not wired)', () => {
	it('channelValues: an unwired column is empty and is not read', () => {
		const col = new Column({ refId: -1 });
		const read = vi.spyOn(col, 'getData');
		expect(channelValues(col)).toEqual([]);
		expect(read).not.toHaveBeenCalled();
		expect(channelValues(null)).toEqual([]);
		expect(channelValues({ getData: () => [1, 2] })).toEqual([1, 2]);
		expect(channelValues({ refId: 3, getData: () => null })).toEqual([]);
	});

	it('computes one group per series without a broken-reference warning', () => {
		const warn = vi.spyOn(console, 'warn');
		const b = yOnlyPlot({ showViolin: true, renderBox: { w: 400, h: 300 } });
		// Every derived value that used to read x.
		expect(b.uniqueXValues).toEqual(['A', 'B', 'C']);
		expect(b.categoryWarnings).toEqual([]);
		expect(b.categoryColoured).toBe(false);
		expect(b.sigTableResult.pairs.length).toBe(3);
		expect(b.violinWarnings).toBeDefined();
		expect(b.ylims[1]).toBeGreaterThanOrEqual(11);
		b.legendObstacles(400, 300);
		const broken = warn.mock.calls.filter((c) => c.join(' ').includes('broken reference'));
		expect(broken).toEqual([]);
	});
});
