// When a column's "Label" field shows in the Data panel (UX review 2026-12-18, U41): behind
// "Add group label" unless the column has a label, so an existing label is never hidden.
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/svelte';
import { core } from '$lib/core/core.svelte.js';
import ColumnView, { Column } from '$lib/core/Column.svelte';
import { hasGroupLabel, showGroupLabelField, groupLabelAffordance } from './groupLabelField.js';

afterEach(() => {
	cleanup();
	core.data = [];
	core.rawData = new Map();
});

describe('the rule', () => {
	it('a column with a label shows its field, asked for or not', () => {
		expect(showGroupLabelField('control', false)).toBe(true);
		expect(showGroupLabelField('control', true)).toBe(true);
		expect(hasGroupLabel('control')).toBe(true);
	});
	it('a column with no label shows the field only once it is asked for', () => {
		for (const none of [null, undefined, '', '   ']) {
			expect(hasGroupLabel(none)).toBe(false);
			expect(showGroupLabelField(none, false)).toBe(false);
			expect(showGroupLabelField(none, true)).toBe(true);
		}
	});
});

function column(name, groupLabel = null) {
	const c = new Column({ type: 'number', data: -1, name });
	core.rawData.set(c.id, [1, 2, 3]);
	c.data = c.id;
	c.groupLabel = groupLabel;
	core.data.push(c);
	return core.data.at(-1);
}

describe('what a row carries', () => {
	it('nothing while collapsed and unlabelled, a button once expanded, the field when asked', () => {
		expect(groupLabelAffordance(null)).toBe('none');
		expect(groupLabelAffordance(null, { expanded: true })).toBe('button');
		expect(groupLabelAffordance(null, { expanded: true, opened: true })).toBe('field');
		expect(groupLabelAffordance(null, { opened: true })).toBe('field');
	});
	it('a label is shown whatever the row is doing', () => {
		expect(groupLabelAffordance('treated')).toBe('field');
		expect(groupLabelAffordance('treated', { expanded: true })).toBe('field');
	});
});

describe('in the Data panel', () => {
	it('a column without a label carries nothing until its row is opened, then a button', async () => {
		const col = column('activity');
		render(ColumnView, { props: { col } });
		expect(screen.queryByTestId('column-group-label')).toBeNull();
		expect(screen.queryByRole('button', { name: 'Add group label' })).toBeNull();
		await fireEvent.click(screen.getByTitle('Show preview'));
		const add = screen.getByRole('button', { name: 'Add group label' });
		await fireEvent.click(add);
		const field = screen.getByTestId('column-group-label');
		expect(field).toBe(document.activeElement);
		expect(screen.queryByRole('button', { name: 'Add group label' })).toBeNull();
		await fireEvent.input(field, { target: { value: 'control' } });
		expect(col.groupLabel).toBe('control');
		// Cleared again while typing: the field stays, so the user can retype.
		await fireEvent.input(field, { target: { value: '' } });
		expect(col.groupLabel).toBeNull();
		expect(screen.getByTestId('column-group-label')).toBeTruthy();
	});
	it('a column that has a label shows it', () => {
		const col = column('activity', 'treated');
		render(ColumnView, { props: { col } });
		expect(screen.getByTestId('column-group-label').value).toBe('treated');
		expect(screen.queryByRole('button', { name: 'Add group label' })).toBeNull();
	});
});
