// Where each canvas wire starts and ends (WorkflowEditor.svelte's `allEdges`). Pure, so it can
// be tested without mounting the canvas.

/**
 * Attach end points to the graph's edges.
 *
 * Takes the position maps as VALUES. The caller reads its `defaultPositions` derived once
 * and passes `defaultPositions.positions` in: read inside the per-edge loop, the derived was
 * re-validated twice per edge, which on a 600-edge session cost 17 s of a 56 s load
 * (efficiency review 2026-12-20, finding 2).
 *
 * @param {Array<{fromId:string, toId:string, fromPort:string, toPort:string}>} edges
 * @param {object} ctx
 * @param {Map<string, object>} ctx.nodeById
 * @param {Record<string, {x:number, y:number}>} ctx.stablePositions positions the user or a
 *   saved layout has fixed; an entry here wins.
 * @param {Record<string, {x:number, y:number}>} ctx.defaultPositions the topological layout.
 * @param {(node: object) => number} ctx.nodeWidth
 * @param {(node: object, port: string, direction: 'in'|'out') => number} ctx.portAnchorY
 * @returns {Array<object>} the edges that have both ends placed, each with `from` and `to`
 *   points, and `loopTop` on a node wired to itself.
 */
export function positionEdges(
	edges,
	{ nodeById, stablePositions, defaultPositions, nodeWidth, portAnchorY }
) {
	const out = [];
	for (const edge of edges) {
		const fromPos = stablePositions[edge.fromId] ?? defaultPositions[edge.fromId];
		const toPos = stablePositions[edge.toId] ?? defaultPositions[edge.toId];
		if (!fromPos || !toPos) continue;
		const fromNode = nodeById.get(edge.fromId);
		const toNode = nodeById.get(edge.toId);
		out.push({
			...edge,
			from: {
				x: fromPos.x + nodeWidth(fromNode),
				y: fromPos.y + portAnchorY(fromNode, edge.fromPort, 'out')
			},
			to: {
				x: toPos.x,
				y: toPos.y + portAnchorY(toNode, edge.toPort, 'in')
			},
			// A node wired to itself (a plot metric driving its own overlay) loops over
			// its top edge instead of cutting through it (edgePath.js).
			...(edge.fromId === edge.toId ? { loopTop: fromPos.y } : {})
		});
	}
	return out;
}
