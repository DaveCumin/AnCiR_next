// @ts-nocheck
// The renameStoredValue OP keeps every reference to the value pointing at it, both ways.
//
// storedValueRefs.test.js pins the core helper (renameStoredValue); this is the op the
// mutation service and undo/redo apply. Mutation check (test review 2026-12-18): deleting the
// op's propagateStoredValueRename call failed no test, so an undone rename would have left
// every formula, Enter Data cell and value group reading a name that no longer exists.
import { describe, it, expect, beforeEach } from 'vitest';
import { core } from './core.svelte.js';
import { applyOp } from './operations.js';
import { mutationService as M } from './mutationService.js';

function nodes() {
	core.tableProcesses.push(
		{
			id: 20,
			name: 'formulacolumn',
			args: {
				tokens: [
					{ type: 'column', id: 1 },
					{ type: 'stored', key: 'tau' },
					{ type: 'stored', key: 'other' }
				],
				out: {}
			}
		},
		{ id: 21, name: 'blankcolumn', args: { storedValueRefs: { 0: 'tau', 1: 'other' }, out: {} } },
		{
			id: 22,
			name: 'storedvaluegroup',
			args: { groups: [{ id: 'g1', name: 'G', keys: ['tau', 'other'] }], out: {} }
		}
	);
}

const refs = () => ({
	formula: core.tableProcesses[0].args.tokens.filter((t) => t.type === 'stored').map((t) => t.key),
	blank: { ...core.tableProcesses[1].args.storedValueRefs },
	group: [...core.tableProcesses[2].args.groups[0].keys]
});

beforeEach(() => {
	core.tableProcesses.length = 0;
	for (const k of Object.keys(core.storedValues)) delete core.storedValues[k];
	core.storedValues.tau = { source: 'manual', value: 24.2 };
	core.storedValues.other = { source: 'manual', value: 1 };
	nodes();
});

describe('renameStoredValue op', () => {
	it('renames every reference, and its inverse renames them back', () => {
		const inv = applyOp({ kind: 'renameStoredValue', oldName: 'tau', newName: 'period' });
		expect(Object.keys(core.storedValues).sort()).toEqual(['other', 'period']);
		expect(refs()).toEqual({
			formula: ['period', 'other'],
			blank: { 0: 'period', 1: 'other' },
			group: ['period', 'other']
		});

		applyOp(inv);
		expect(Object.keys(core.storedValues).sort()).toEqual(['other', 'tau']);
		expect(refs()).toEqual({
			formula: ['tau', 'other'],
			blank: { 0: 'tau', 1: 'other' },
			group: ['tau', 'other']
		});
	});

	it('through the mutation service as well', () => {
		M.renameStoredValue('other', 'baseline');
		expect(refs()).toEqual({
			formula: ['tau', 'baseline'],
			blank: { 0: 'tau', 1: 'baseline' },
			group: ['tau', 'baseline']
		});
	});

	it('refuses to rename onto an existing name and leaves every reference alone', () => {
		expect(applyOp({ kind: 'renameStoredValue', oldName: 'tau', newName: 'other' })).toBeNull();
		expect(refs().formula).toEqual(['tau', 'other']);
		expect(core.storedValues.tau.value).toBe(24.2);
	});
});
