import { describe, it, expect } from 'vitest';
import {
	MANY_NOTE,
	METRIC_FALLBACK_NOTE,
	metricGlyphTitle,
	portLabel,
	portTooltip,
	portAriaLabel,
	newSlotHint,
	splitTrailingUnit
} from './portLabels.js';

// What a port says about itself: the label on the row, the hover/focus tooltip and the
// accessible name a screen reader announces. One module for all four node cards, so the
// `*` (a port that takes one or more columns) is explained the same way everywhere (UI-20).

const names = { 7: 'Signal' };
const colName = (id) => names[id] ?? null;

describe('portLabel', () => {
	it('display name first, then the port name', () => {
		expect(portLabel({ name: 'ys1', display: 'y' })).toBe('y');
		expect(portLabel({ name: 'xIN' })).toBe('xIN');
	});
	it('a per-column port (col_<id>) shows its column name when there is one', () => {
		expect(portLabel({ name: 'col_7' }, colName)).toBe('Signal');
		expect(portLabel({ name: 'col_8' }, colName)).toBe('col_8');
	});
});

describe('portTooltip', () => {
	it('explains the * on a port that takes one or more columns', () => {
		expect(MANY_NOTE).toBe('The * means it takes one or more columns.');
		expect(portTooltip({ name: 'ys1', display: 'y', dynamic: true }, 'in')).toBe(
			`Input: y*. ${MANY_NOTE}`
		);
		expect(portTooltip({ name: 'out', dynamic: true }, 'out')).toBe(`Output: out*. ${MANY_NOTE}`);
	});
	it('plain inputs and outputs', () => {
		expect(portTooltip({ name: 'x1', display: 'x' }, 'in')).toBe('Input: x');
		expect(portTooltip({ name: 'col_7' }, 'out', { label: 'Signal' })).toBe('Output: Signal');
	});
	it('metric outputs', () => {
		expect(portTooltip({ name: 'm', display: 'R2', metric: true }, 'out')).toBe(
			'Metric output: R2 (one value per series)'
		);
	});
	it('the trailing empty series and line slots say what a drop does', () => {
		expect(portTooltip({ name: 'x3', display: 'x', newSeries: true, series: 3 }, 'in')).toBe(
			'Input: x. Drop a column here to start series 3.'
		);
		expect(
			portTooltip({ name: 'ys3', display: 'y', newSeries: true, series: 3, dynamic: true }, 'in')
		).toBe(`Input: y*. Drop columns here to start series 3. ${MANY_NOTE}`);
		expect(portTooltip({ name: 'ovnew_line', display: 'line', newOverlay: true }, 'in')).toBe(
			'Input: line. Drop a column here to add a line to the plot.'
		);
	});
	it('a compact square has no visible labels, so its tooltip leads with the node', () => {
		expect(portTooltip({ name: 'xIN' }, 'in', { nodeName: 'Cosinor' })).toBe('Cosinor. Input: xIN');
	});
});

describe('portAriaLabel', () => {
	it('node name, direction and port name', () => {
		expect(portAriaLabel('Cosinor', { name: 'amp', display: 'amplitude' }, 'out')).toBe(
			'Cosinor: output port amplitude'
		);
		expect(portAriaLabel('Scatter', { name: 'x1', display: 'x' }, 'in')).toBe(
			'Scatter: input port x'
		);
	});
	it('says what kind of port it is', () => {
		expect(portAriaLabel('Scatter', { name: 'ys1', display: 'y', dynamic: true }, 'in')).toBe(
			'Scatter: input port y, takes one or more columns'
		);
		expect(portAriaLabel('Cosinor', { name: 'm', display: 'R2', metric: true }, 'out')).toBe(
			'Cosinor: metric output port R2, one value per series'
		);
		expect(
			portAriaLabel('Scatter', { name: 'x2', display: 'x', newSeries: true, series: 2 }, 'in')
		).toBe('Scatter: input port x, starts series 2');
		expect(
			portAriaLabel('Scatter', { name: 'ovnew_line', newOverlay: true }, 'in', { label: 'line' })
		).toBe('Scatter: input port line, adds a line');
	});
});

describe('newSlotHint', () => {
	it('the trailing empty series and line slots get a hint; other rows none', () => {
		expect(newSlotHint({ newSeries: true })).toEqual({
			full: '+ Drop a column to add a series',
			short: '+ New series'
		});
		expect(newSlotHint({ newOverlay: true })).toEqual({
			full: '+ Drop a column to add a line',
			short: '+ New line'
		});
		expect(newSlotHint({ name: 'x1' })).toBe(null);
		expect(newSlotHint(undefined)).toBe(null);
	});
});

it('no em-dashes in any of it', () => {
	const all = [
		MANY_NOTE,
		portTooltip({ name: 'a', dynamic: true, newSeries: true, series: 2 }, 'in'),
		portAriaLabel('n', { name: 'a', dynamic: true, metric: true }, 'out'),
		JSON.stringify(newSlotHint({ newSeries: true }))
	].join(' ');
	expect(all).not.toMatch(/—/);
});

describe('portTooltip with a description (core/portDescriptions.js)', () => {
	it('the description follows the port name, before the * note', () => {
		expect(
			portTooltip({ name: 'yIN', dynamic: true }, 'in', { description: 'Number columns.' })
		).toBe(`Input: yIN*. Number columns. ${MANY_NOTE}`);
		expect(portTooltip({ name: 'col_7' }, 'out', { label: 'Signal', description: 'Data.' })).toBe(
			'Output: Signal. Data.'
		);
	});
	it('a metric description replaces the generic per-series note (it says the shape itself)', () => {
		expect(
			portTooltip({ name: 'm', metric: true }, 'out', {
				label: 'F',
				description: 'Watson-Williams F, one value for the node.'
			})
		).toBe('Metric output: F. Watson-Williams F, one value for the node.');
	});
	it('a compact square leads with the node name, then the description', () => {
		expect(
			portTooltip({ name: 'xIN' }, 'in', { nodeName: 'Cosinor', description: 'Time column.' })
		).toBe('Cosinor. Input: xIN. Time column.');
	});
});

describe('a metric port that holds one value for the node (Population cosinor, Categorical tests)', () => {
	// Review 2026-11-30: the Population cosinor's ports were announced as "one value per
	// series" and its # glyph said "one value per y input", though each port is one value for
	// the whole node. The generic note is a fallback for a port with no description only.
	const NODE_LEVEL = 'F of the zero-amplitude test. One value for the node.';
	it('the accessible name leaves the generic note to the description', () => {
		expect(
			portAriaLabel('Population cosinor', { name: 'F', metric: true }, 'out', {
				description: NODE_LEVEL
			})
		).toBe('Population cosinor: metric output port F');
		// No description (nothing else says the shape): the fallback note stays.
		expect(portAriaLabel('Cosinor', { name: 'm', display: 'R2', metric: true }, 'out')).toBe(
			`Cosinor: metric output port R2, ${METRIC_FALLBACK_NOTE}`
		);
		expect(
			portAriaLabel('Cosinor', { name: 'm', metric: true }, 'out', { description: '  ' })
		).toBe(`Cosinor: metric output port m, ${METRIC_FALLBACK_NOTE}`);
	});
	it('the tooltip never adds "per series" to a described port', () => {
		const tip = portTooltip({ name: 'F', metric: true }, 'out', { description: NODE_LEVEL });
		expect(tip).toBe(`Metric output: F. ${NODE_LEVEL}`);
		expect(tip).not.toMatch(/per series|per y input/);
	});
	it('the # glyph names the kind of port, and only falls back to the generic note', () => {
		expect(metricGlyphTitle(NODE_LEVEL)).toBe('Metric output');
		expect(metricGlyphTitle(null)).toBe(`Metric output: ${METRIC_FALLBACK_NOTE}`);
		expect(metricGlyphTitle('')).toBe(`Metric output: ${METRIC_FALLBACK_NOTE}`);
	});
});

describe('splitTrailingUnit', () => {
	it('splits a short trailing unit off the name, keeping the text whole', () => {
		for (const label of [
			'C1 period (x units)',
			'C2 acrophase (h after start)',
			'Acrophase (clock time, h)',
			'Rate (1/x unit)',
			'Period (h)'
		]) {
			const s = splitTrailingUnit(label);
			expect(s).not.toBeNull();
			expect(s.head + s.unit).toBe(label);
			expect(s.unit).toMatch(/^\(.*\)$/);
			expect(s.head).toMatch(/\s$/);
		}
		expect(splitTrailingUnit('C1 period (x units)')).toEqual({
			head: 'C1 period ',
			unit: '(x units)'
		});
	});
	it('leaves names with no unit, a long parenthetical or only a unit alone', () => {
		expect(splitTrailingUnit('C1 amplitude')).toBeNull();
		expect(splitTrailingUnit('Significant (1 = yes, Holm-adjusted)')).toBeNull();
		expect(splitTrailingUnit('(x units)')).toBeNull();
		expect(splitTrailingUnit('Peak (x) of fit')).toBeNull();
		expect(splitTrailingUnit(null)).toBeNull();
		expect(splitTrailingUnit('')).toBeNull();
	});
});
