// @ts-nocheck
// The canvas's graph-wide deriveds must not be read inside a per-item loop of another derived.
//
// Efficiency review 2026-12-20, finding 2: `allEdges` read `defaultPositions.positions` twice
// per edge inside its `flatMap`. A derived read is not a property read: while a batch is in
// flight each one re-validates the derived's dependencies, so the cost was edges times
// dependencies, 17 s of a 56 s load on a 600-edge session, in one 16 to 19 s freeze. Reading
// it once before the loop took that to 1 s.
//
// A source guard rather than a behaviour test, because the results are identical either way
// and the cost only shows on a session far larger than a unit test mounts. It reads the
// component's script with Svelte's own parser and walks every `$derived` initialiser.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { parse } from 'svelte/compiler';

const HERE = dirname(fileURLToPath(import.meta.url));

/** The deriveds that span the whole graph: reading one costs a walk of its dependencies. */
const GRAPH_WIDE = ['defaultPositions', 'allNodes', 'layoutEdges'];

/** Array methods whose callback runs once per item. */
const PER_ITEM_METHODS = new Set([
	'map',
	'flatMap',
	'filter',
	'forEach',
	'find',
	'findIndex',
	'findLast',
	'some',
	'every',
	'reduce',
	'reduceRight',
	'sort',
	'toSorted'
]);
const LOOP_STATEMENTS = new Set([
	'ForStatement',
	'ForOfStatement',
	'ForInStatement',
	'WhileStatement',
	'DoWhileStatement'
]);

const isDerivedCall = (node) =>
	node?.type === 'CallExpression' &&
	((node.callee.type === 'Identifier' && node.callee.name === '$derived') ||
		(node.callee.type === 'MemberExpression' &&
			node.callee.object.type === 'Identifier' &&
			node.callee.object.name === '$derived'));

const children = (node) =>
	Object.entries(node).flatMap(([key, value]) =>
		key === 'loc' || key === 'start' || key === 'end'
			? []
			: (Array.isArray(value) ? value : [value])
					.filter((v) => v && typeof v.type === 'string')
					.map((v) => [key, v])
	);

/**
 * Reads of `names` that sit inside a per-item loop within `root`.
 * @returns {Array<{name: string, line: number}>}
 */
function loopReads(root, names) {
	const found = [];
	const visit = (node, parent, key, inLoop) => {
		if (
			inLoop &&
			node.type === 'Identifier' &&
			names.includes(node.name) &&
			// `x.allNodes` and `{ allNodes: 1 }` name a property, they do not read the derived.
			!(parent.type === 'MemberExpression' && key === 'property' && !parent.computed) &&
			!(parent.type === 'Property' && key === 'key' && !parent.computed && !parent.shorthand)
		) {
			found.push({ name: node.name, line: node.loc?.start.line });
		}
		const perItemCall =
			node.type === 'CallExpression' &&
			node.callee.type === 'MemberExpression' &&
			!node.callee.computed &&
			PER_ITEM_METHODS.has(node.callee.property.name);
		for (const [childKey, child] of children(node)) {
			const entersLoop =
				// The body of a loop statement (its head, `for (const n of allNodes)`, runs once).
				(LOOP_STATEMENTS.has(node.type) && childKey === 'body') ||
				// The callback of `.map(...)` and friends (the receiver, `allNodes.map`, runs once).
				(perItemCall && childKey === 'arguments' && /Function/.test(child.type));
			visit(child, node, childKey, inLoop || entersLoop);
		}
	};
	visit(root, { type: 'Root' }, 'root', false);
	return found;
}

/** Every `const name = $derived(...)` in a component's script: [name, initialiser]. */
function deriveds(source) {
	const out = [];
	const visit = (node) => {
		if (node.type === 'VariableDeclarator' && isDerivedCall(node.init)) {
			out.push([node.id.name ?? '(pattern)', node.init]);
			return;
		}
		for (const [, child] of children(node)) visit(child);
	};
	visit(parse(source, { modern: true }).instance.content);
	return out;
}

const offenders = (source) =>
	deriveds(source).flatMap(([derivedName, init]) =>
		loopReads(init, GRAPH_WIDE).map((r) => `${derivedName}: ${r.name} (line ${r.line})`)
	);

describe('graph-wide deriveds are read outside per-item loops', () => {
	const wrap = (body) => `<script>\n${body}\n</script>`;

	it('flags the shape that was slow: a read per edge inside a callback', () => {
		const slow = wrap(`
			const defaultPositions = $derived.by(() => ({ positions: {} }));
			const allEdges = $derived.by(() =>
				layoutEdges.flatMap((edge) => {
					const fromPos = stablePositions[edge.fromId] ?? defaultPositions.positions[edge.fromId];
					return fromPos ? [edge] : [];
				})
			);`);
		expect(offenders(slow)).toEqual([expect.stringMatching(/^allEdges: defaultPositions/)]);
	});

	it('flags a read in the body of a for loop', () => {
		const slow = wrap(`
			const frames = $derived.by(() => {
				const out = [];
				for (const id of ids) out.push(allNodes.find((n) => n.id === id));
				return out;
			});`);
		expect(offenders(slow)).toEqual([expect.stringMatching(/^frames: allNodes/)]);
	});

	it('accepts a read hoisted before the loop, and a loop OVER the derived', () => {
		const fast = wrap(`
			const allEdges = $derived.by(() => {
				const dpos = defaultPositions.positions;
				const byId = new Map(allNodes.map((n) => [n.id, n]));
				for (const node of allNodes) byId.get(node.id);
				return layoutEdges.flatMap((edge) => (dpos[edge.fromId] ? [edge] : []));
			});
			const other = $derived({ allNodes: 1, n: thing.allNodes });`);
		expect(offenders(fast)).toEqual([]);
	});

	it('WorkflowEditor.svelte has no such read', () => {
		const source = readFileSync(join(HERE, 'WorkflowEditor.svelte'), 'utf8');
		// The walk found the deriveds it is meant to check.
		const names = deriveds(source).map(([name]) => name);
		expect(names).toEqual(
			expect.arrayContaining(['allEdges', 'expandedComposites', ...GRAPH_WIDE])
		);
		expect(
			offenders(source),
			'read the derived once before the loop and use the local (see allEdges)'
		).toEqual([]);
	});
});
