// @ts-nocheck
// A Formula node reads only the stored values its formula names. Its recompute hash used to
// call EVERY stored value's getter in the session (some fit a waveform each call), on every
// change to any of them: exemplar study 39 spent about 70% of its load there (2026-12-04).
// Work is counted, not timed: the getters of values the formula does not use are never called.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';

const { mockColumns, calls } = vi.hoisted(() => ({
	mockColumns: {},
	calls: { used: 0, other: 0 }
}));
vi.mock('$lib/core/Column.svelte', async () => {
	const actual = await vi.importActual('$lib/core/Column.svelte').catch(() => ({}));
	return { ...actual, getColumnById: (id) => mockColumns[id], default: actual.default };
});

const { core } = await import('$lib/core/core.svelte');
const Node = (await import('./FormulaColumn.svelte')).default;

afterEach(() => {
	cleanup();
	for (const k of Object.keys(mockColumns)) delete mockColumns[k];
	for (const k of Object.keys(core.storedValues)) delete core.storedValues[k];
});

describe('Formula node: stored values in its recompute hash', () => {
	it('calls the getter of a value it uses, never of the other values in the session', async () => {
		mockColumns[1] = {
			id: 1,
			name: 'x',
			type: 'number',
			getData: () => [1, 2, 3],
			getDataHash: '1'
		};
		core.storedValues.used = { getter: () => (calls.used++, 2), source: '' };
		for (let i = 0; i < 200; i++) {
			core.storedValues[`other_${i}`] = { getter: () => (calls.other++, i), source: '' };
		}
		const p = {
			id: 5,
			name: 'FormulaColumn',
			warnings: [],
			args: {
				tokens: [
					{ type: 'col', id: 1 },
					{ type: 'text', value: ' * ' },
					{ type: 'stored', key: 'used' },
					{ type: 'text', value: '' }
				],
				seed: 1,
				out: { result: -1 },
				valid: false
			}
		};
		render(Node, { props: { p, hideInputs: true } });
		await new Promise((r) => setTimeout(r, 20));
		expect(calls.used).toBeGreaterThan(0);
		expect(calls.other).toBe(0);
	});
});
