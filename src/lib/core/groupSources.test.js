import { describe, it, expect } from 'vitest';
import { uniqueIds, liveGroupSources, normaliseLoadedGroups } from './groupSources.js';

describe('groupSources', () => {
	it('uniqueIds keeps the first of each id, in order', () => {
		expect(uniqueIds([3, 1, 3, 2, 1])).toEqual([3, 1, 2]);
		expect(uniqueIds(undefined)).toEqual([]);
		// 5 and "5" are different keys to Svelte, so both stay.
		expect(uniqueIds([5, '5', 5])).toEqual([5, '5']);
	});

	it('liveGroupSources lists the columns that exist, each once', () => {
		const cols = new Map([
			[1, { id: 1 }],
			[2, { id: 2 }]
		]);
		const group = { sourceColumnIds: [2, 99, 1, 2, 99, -1] };
		expect(liveGroupSources(group, (id) => cols.get(id))).toEqual([
			{ id: 2, col: { id: 2 } },
			{ id: 1, col: { id: 1 } }
		]);
		expect(liveGroupSources(null, () => null)).toEqual([]);
	});

	it('normaliseLoadedGroups gives a repeated id the next free one and drops repeated sources', () => {
		const groups = [
			{ id: 'group_1', sourceColumnIds: [1, 1, 2] },
			{ id: 'group_3', sourceColumnIds: [4] },
			{ id: 'group_1', sourceColumnIds: [5], allColumnIds: [5, 5] },
			{ id: 'group_legacy_2', sourceColumnIds: [] },
			{ id: 'group_legacy_2', sourceColumnIds: [] }
		];
		const renamed = normaliseLoadedGroups(groups);
		expect(groups.map((g) => g.id)).toEqual([
			'group_1',
			'group_3',
			'group_4',
			'group_legacy_2',
			'group_5'
		]);
		expect(renamed).toEqual([
			{ from: 'group_1', to: 'group_4' },
			{ from: 'group_legacy_2', to: 'group_5' }
		]);
		expect(groups[0].sourceColumnIds).toEqual([1, 2]);
		expect(groups[2].allColumnIds).toEqual([5]);
	});

	it('leaves a consistent list alone (same array)', () => {
		const src = [1, 2];
		const groups = [{ id: 'group_1', sourceColumnIds: src }];
		expect(normaliseLoadedGroups(groups)).toEqual([]);
		expect(groups[0].sourceColumnIds).toBe(src);
	});
});
