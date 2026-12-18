// @ts-nocheck
// A Group's source columns as a list a view can key on, and a loaded session's groups made
// consistent, so every `{#each}` over groups or their columns has unique keys BY CONSTRUCTION.
//
// A group's `sourceColumnIds` is saved data and was taken from the file as it stood. A list
// that named one id twice (a column that no longer exists, listed twice, is enough) loaded
// without complaint: the canvas Group node only draws the columns that exist, so nothing
// looked wrong, but the Table's column picker keyed every listed id and stopped rendering
// with Svelte's `each_key_duplicate` ("showing the tableplot plot controls", seen by a user
// with a 347-column session on 2026-12-17). Two groups saved with one id broke the canvas
// the same way. Pure (no Svelte, no core) so the loader, the views and the tests share it.

/** The column ids of a list, each once, first occurrence kept, in order. */
export function uniqueIds(ids) {
	const seen = new Set();
	const out = [];
	for (const id of ids ?? []) {
		if (seen.has(id)) continue;
		seen.add(id);
		out.push(id);
	}
	return out;
}

/**
 * A group's source columns that exist, each once, in order: `[{ id, col }]`. What a view lists
 * (and keys by `id`).
 * @param {{sourceColumnIds?: unknown[]}|null|undefined} group
 * @param {(id: unknown) => object|undefined|null} getColumn
 */
export function liveGroupSources(group, getColumn) {
	const out = [];
	for (const id of uniqueIds(group?.sourceColumnIds)) {
		const col = getColumn(id);
		if (col) out.push({ id, col });
	}
	return out;
}

/**
 * Make loaded groups consistent, in place: every group id unique (a repeat gets the next free
 * `group_<n>`; the first keeps its id, its layout and its note) and every `sourceColumnIds`
 * free of repeats. Returns the `{ from, to }` of each group it renamed.
 * @param {Array<{id: string, sourceColumnIds?: unknown[], allColumnIds?: unknown[]|null}>} groups
 */
export function normaliseLoadedGroups(groups) {
	const renamed = [];
	const taken = new Set();
	let next = 0;
	for (const g of groups ?? []) {
		const m = /^group_(\d+)$/.exec(String(g?.id ?? ''));
		if (m) next = Math.max(next, Number(m[1]));
	}
	for (const g of groups ?? []) {
		if (!g) continue;
		if (taken.has(g.id)) {
			let id;
			do id = `group_${++next}`;
			while (taken.has(id));
			renamed.push({ from: g.id, to: id });
			g.id = id;
		}
		taken.add(g.id);
		if (Array.isArray(g.sourceColumnIds)) {
			const unique = uniqueIds(g.sourceColumnIds);
			if (unique.length !== g.sourceColumnIds.length) g.sourceColumnIds = unique;
		}
		if (Array.isArray(g.allColumnIds)) {
			const unique = uniqueIds(g.allColumnIds);
			if (unique.length !== g.allColumnIds.length) g.allColumnIds = unique;
		}
	}
	return renamed;
}
