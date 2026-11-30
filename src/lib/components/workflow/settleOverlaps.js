// @ts-nocheck
// Pushing apart workflow nodes that overlap, for WorkflowEditor's post-import pass.
//
// A saved layout cannot know how tall a node will draw (an expanded data node's value
// preview, an expanded table process's settings), and the automatic layout stacks by
// port rows only, so a session could load with nodes on top of one another. This moves
// each overlapping node DOWN, only as far as it must, so the arrangement is otherwise
// kept: a node that overlaps nothing never moves.

/**
 * @param {{id: string, x: number, y: number, w: number, h: number}[]} boxes nodes to settle
 * @param {{x: number, y: number, w: number, h: number}[]} [frames] group frames: a node
 *   whose top-left lies inside one is a group member and is left where it is (not moved
 *   and not an obstacle), since a group is meant to contain nodes
 * @param {number} [gap] clear space left below a node another one is moved under
 * @returns {Map<string, number>} new y for each node that has to move
 */
export function settleBoxes(boxes, frames = [], gap = 24) {
	const inFrame = (b) =>
		frames.some((f) => b.x >= f.x && b.y >= f.y && b.x < f.x + f.w && b.y < f.y + f.h);
	const free = boxes.filter((b) => !inFrame(b)).map((b) => ({ ...b, y0: b.y }));
	// Top to bottom, so a node is only ever pushed below ones that sit above it, and a
	// push cascades down its column in order.
	free.sort((a, b) => a.y - b.y || a.x - b.x);
	const placed = [];
	const moves = new Map();
	for (const b of free) {
		let moved = true;
		while (moved) {
			moved = false;
			for (const p of placed) {
				const overlapX = Math.min(b.x + b.w, p.x + p.w) - Math.max(b.x, p.x);
				const overlapY = Math.min(b.y + b.h, p.y + p.h) - Math.max(b.y, p.y);
				if (overlapX > 0 && overlapY > 0) {
					b.y = p.y + p.h + gap;
					moved = true;
				}
			}
		}
		placed.push(b);
		if (b.y !== b.y0) moves.set(b.id, b.y);
	}
	return moves;
}

/**
 * A node grew (a plot drew its preview once wired, an analysis listed its results): move
 * out of its way the nodes it now covers and did not cover before. One below it moves down,
 * one to its right moves right, each only as far as it must, and a moved node pushes on what
 * it lands on in turn. Nodes it already overlapped are left where the user put them.
 * @param {{id: string, x: number, y: number, w: number, h: number}[]} boxes every node, at
 *   its size now
 * @param {string} grownId the node that grew
 * @param {{w: number, h: number}} before its size before it grew
 * @param {number} [gap] clear space left between the grown node and a moved one
 * @returns {Map<string, {x: number, y: number}>} new position for each node that has to move
 */
export function nudgeForGrowth(boxes, grownId, before, gap = 24) {
	const moves = new Map();
	const cur = new Map(boxes.map((b) => [b.id, { ...b }]));
	if (!cur.has(grownId)) return moves;
	// Every node as it was before the growth: what overlapped then is left alone, and where
	// a node sat (below, or to the right) decides which way it is pushed.
	const was = new Map(boxes.map((b) => [b.id, { ...b }]));
	was.set(grownId, { ...cur.get(grownId), w: before.w, h: before.h });
	const overlap = (a, b) =>
		a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
	const pushers = [grownId];
	// A push only ever moves a node down or right, so this settles; the cap is a backstop.
	for (let pass = 0, changed = true; changed && pass < boxes.length * boxes.length + 1; pass++) {
		changed = false;
		for (const pid of pushers) {
			const by = cur.get(pid);
			const byWas = was.get(pid);
			for (const b of cur.values()) {
				if (b.id === pid || b.id === grownId) continue;
				const bWas = was.get(b.id);
				if (!overlap(by, b) || overlap(byWas, bWas)) continue;
				if (bWas.y >= byWas.y + byWas.h) b.y = by.y + by.h + gap;
				else if (bWas.x >= byWas.x + byWas.w) b.x = by.x + by.w + gap;
				else continue;
				moves.set(b.id, { x: b.x, y: b.y });
				if (!pushers.includes(b.id)) pushers.push(b.id);
				changed = true;
			}
		}
	}
	return moves;
}
