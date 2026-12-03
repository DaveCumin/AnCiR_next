// Names that tell a node's inputs apart. A column's name is a label, not a key: two inputs of
// one node often share one (every Cosinor acrophase output is "Acrophase", two files both have
// "activity"), and a node that showed or keyed them by name merged them. The first keeps its
// name and each later one gets " (2)", " (3)", ... in input order, the way Group Comparison
// names its groups (exemplar study 56, 2026-12-03).

/**
 * The names, with every repeat made distinct: ['a', 'a', 'b'] gives ['a', 'a (2)', 'b']. A
 * suffixed name never collides with another input's own name (['a', 'a', 'a (2)'] gives
 * ['a', 'a (3)', 'a (2)']). Distinct names are returned unchanged.
 * @param {string[]} names
 * @returns {string[]}
 */
export function uniqueNames(names) {
	const taken = new Set(names);
	if (taken.size === names.length) return [...names];
	const used = new Set();
	return names.map((name) => {
		if (!used.has(name)) {
			used.add(name);
			return name;
		}
		let k = 2;
		while (taken.has(`${name} (${k})`) || used.has(`${name} (${k})`)) k++;
		const out = `${name} (${k})`;
		used.add(out);
		return out;
	});
}
