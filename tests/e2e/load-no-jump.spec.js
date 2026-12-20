import { test, expect } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openApp, startBlankCanvas } from './helpers.js';

// A loaded session is first seen where it stays. Opening an example used to show it as it
// mounted (at 100% in the top left corner, wires before nodes, analyses growing as their
// results came in), and 350 ms after the last node the view jumped to the fit: every node
// moved and changed size on screen. Now the canvas mounts and arranges the session out of
// sight (WorkflowEditor's `arranging`, arrangeGate.js) and the start screen stays up until it
// is ready (startVisibility.js), so the first frame that shows the session is the final one.
//
// Each test loads a session the way a user does and samples every animation frame, from
// before the click until the load is over and the page has been quiet for a while. From the
// first frame that shows the session's nodes, in every later frame: the same nodes are drawn,
// no node and no plot box has moved or changed size by more than a pixel, the view (pan and
// zoom) is the same, and every wire runs where it ran. Wire flow dots travel and go; they are
// decoration and are not sampled.

const DEMOS = join(process.cwd(), 'static/sessions/demos');
const TOLERANCE_PX = 1;

/** Runs in the page: sample what the user sees on every animation frame. */
function startSampling() {
	const rec = { frames: [], stop: false, t0: performance.now() };
	window.__noJump = rec;
	const box = (el) => {
		const r = el.getBoundingClientRect();
		return [r.x, r.y, r.width, r.height];
	};
	const sample = () => {
		const inner = document.querySelector('.canvas-inner');
		const shown = !!inner && getComputedStyle(inner).visibility === 'visible';
		const nodes = {};
		const plots = {};
		if (shown) {
			for (const el of inner.querySelectorAll('.workflow-node-wrapper[data-node-id]')) {
				const id = el.dataset.nodeId;
				nodes[id] = box(el);
				const panel = el.querySelector('.plot-preview-panel');
				if (panel) plots[id] = box(panel);
			}
		}
		return {
			t: performance.now() - rec.t0,
			start: !!document.querySelector('[aria-labelledby="start-heading"]'),
			loading: !!document.querySelector('[data-load-phase]'),
			view: shown ? inner.style.transform : null,
			nodes,
			plots,
			wires: shown
				? [...inner.querySelectorAll('.canvas-edges path.edge-line')].map((p) =>
						p.getAttribute('d')
					)
				: []
		};
	};
	const loop = () => {
		if (rec.stop) return;
		rec.frames.push(sample());
		requestAnimationFrame(loop);
	};
	requestAnimationFrame(loop);
}

/** Wait for the load to end and the page to stay as it is, then return the frames. */
async function framesOnceLoaded(page) {
	await expect
		.poll(
			() =>
				page.evaluate(() => {
					const f = window.__noJump.frames.at(-1);
					return !!f && !f.loading && Object.keys(f.nodes).length > 0;
				}),
			{ timeout: 60_000 }
		)
		.toBe(true);
	// Long enough for anything late: the old fit came 350 ms after the last node, a slow
	// analysis lists its results when its worker answers.
	await page.waitForTimeout(1500);
	return page.evaluate(() => {
		window.__noJump.stop = true;
		return window.__noJump.frames;
	});
}

/** Every way the frames after the first one that shows the session differ from it. */
function movesAfterFirstSight(frames) {
	const first = frames.findIndex((f) => Object.keys(f.nodes).length > 0);
	expect(first, 'the session was never shown').toBeGreaterThanOrEqual(0);
	const seen = frames[first];
	const at = (f) => `${Math.round(f.t - seen.t)} ms after first sight`;
	// Each thing that moved is reported once, at its first move.
	const moves = [];
	const told = new Set();
	const tell = (key, text) => {
		if (told.has(key)) return;
		told.add(key);
		moves.push(text);
	};
	const compareBoxes = (what, was, now, f) => {
		for (const id of Object.keys({ ...was, ...now })) {
			if (!was[id] || !now[id]) {
				tell(`${what} ${id} set`, `${what} ${id} ${now[id] ? 'appeared' : 'went'} ${at(f)}`);
				continue;
			}
			const d = now[id].map((v, i) => v - was[id][i]);
			if (d.some((v) => Math.abs(v) > TOLERANCE_PX))
				tell(
					`${what} ${id}`,
					`${what} ${id} moved by x ${d[0].toFixed(1)}, y ${d[1].toFixed(1)}, ` +
						`width ${d[2].toFixed(1)}, height ${d[3].toFixed(1)} px ${at(f)}`
				);
		}
	};
	let view = seen.view;
	for (const f of frames.slice(first + 1)) {
		if (f.view !== view) {
			moves.push(`the view went from ${view} to ${f.view} ${at(f)}`);
			view = f.view;
		}
		compareBoxes('node', seen.nodes, f.nodes, f);
		compareBoxes('plot', seen.plots, f.plots, f);
		if (f.wires.join('|') !== seen.wires.join('|')) tell('wires', `the wires re-routed ${at(f)}`);
	}
	return { first, seen, moves };
}

/** Start screen examples (the curated shelf), by the name on their row. */
const EXAMPLES = [
	// One analysis, two plots, a note.
	'Crossing',
	// Three analyses that list results (their cards grow), three plots, taller than the window.
	'Non-wear in actigraphy',
	// Six plots.
	'Anscombe',
	// Four notes, five groups, six plots.
	'Joining and stacking datasets'
];
const WINDOWS = [
	{ width: 1440, height: 900 },
	{ width: 1024, height: 700 }
];

for (const size of WINDOWS) {
	for (const name of EXAMPLES) {
		test(`an example opens where it stays: ${name} at ${size.width} x ${size.height}`, async ({
			page
		}) => {
			await page.setViewportSize(size);
			await openApp(page);
			// The example list arrives after the start screen does, so wait for it before asking
			// whether this example is in the short list or behind "Show all".
			await page.locator('button.example-open').first().waitFor();
			const row = page.locator('button.example-open', { hasText: name }).first();
			if ((await row.count()) === 0)
				await page.locator('button.browse-link', { hasText: 'Show all' }).click();
			await row.scrollIntoViewIfNeeded();
			await page.evaluate(startSampling);
			await row.click();
			const frames = await framesOnceLoaded(page);

			const { first, seen, moves } = movesAfterFirstSight(frames);
			expect(moves, moves.join('\n')).toEqual([]);
			// The start screen gives way to the session itself: never to a blank canvas, and
			// never while the session is still out of sight.
			const clicked = frames.findIndex((f) => !f.start || Object.keys(f.nodes).length > 0);
			expect(clicked, 'the start screen went before the session was shown').toBe(first);
			expect(seen.start, 'the start screen was still up over the session').toBe(false);
			// Fitted to the window: no node is off its top or left edge (a session too tall
			// for the smallest fitted zoom runs off the bottom, shown from its top).
			expect(Object.keys(seen.nodes).length).toBeGreaterThan(3);
			for (const [id, [x, y]] of Object.entries(seen.nodes)) {
				expect(x, `${id} left`).toBeGreaterThanOrEqual(0);
				expect(y, `${id} top`).toBeGreaterThanOrEqual(0);
				expect(x, `${id} left`).toBeLessThan(size.width);
			}
		});
	}
}

async function loadThroughDialog(page, file) {
	await page.getByTestId('nav-load-session').click();
	const input = page.locator('input[type=file][accept*=json]').first();
	await input.waitFor({ state: 'attached' });
	await page.evaluate(startSampling);
	await input.setInputFiles(file);
}

test('a session file opened from the blank canvas is first seen where it stays', async ({
	page
}) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	await startBlankCanvas(page);
	await loadThroughDialog(page, join(DEMOS, 'demo-tp-cosinor.json'));
	const frames = await framesOnceLoaded(page);
	const { moves } = movesAfterFirstSight(frames);
	expect(moves, moves.join('\n')).toEqual([]);
	// The start screen was dismissed: the load does not bring it back.
	expect(frames.some((f) => f.start)).toBe(false);
});

test('a session saved with its own view and positions reopens exactly there, without moving', async ({
	page
}, testInfo) => {
	// A user's session: the view panned and zoomed, and one node dragged somewhere else.
	const session = JSON.parse(readFileSync(join(DEMOS, 'demo-tp-cosinor.json'), 'utf8'));
	const view = { x: -140, y: 60, z: 0.8 };
	session.appState = { ...session.appState, workflowViewport: view };
	const movedId = Object.keys(session.nodeLayout).find((id) => id.startsWith('plot_'));
	const savedAt = { x: 1310, y: 470 };
	Object.assign(session.nodeLayout[movedId], savedAt);
	const file = testInfo.outputPath('saved-view.json');
	writeFileSync(file, JSON.stringify(session));

	await page.setViewportSize({ width: 1440, height: 900 });
	await startBlankCanvas(page);
	await loadThroughDialog(page, file);
	const frames = await framesOnceLoaded(page);
	const { seen, moves } = movesAfterFirstSight(frames);
	expect(moves, moves.join('\n')).toEqual([]);
	expect(seen.view).toBe(`translate(${view.x}px, ${view.y}px) scale(${view.z})`);
	// Where it was saved: canvas coordinates through the saved view.
	const canvas = await page.locator('.canvas-viewport').boundingBox();
	const [x, y] = seen.nodes[movedId];
	expect(x - canvas.x).toBeCloseTo(savedAt.x * view.z + view.x, 0);
	expect(y - canvas.y).toBeCloseTo(savedAt.y * view.z + view.y, 0);
});

test('loading over an open session swaps one arranged session for the next', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	await startBlankCanvas(page);
	await loadThroughDialog(page, join(DEMOS, 'demo-tp-cosinor.json'));
	const firstLoad = await framesOnceLoaded(page);
	const firstIds = Object.keys(firstLoad.at(-1).nodes);

	await loadThroughDialog(page, join(DEMOS, 'demo-workflow-nonwear-actigraphy.json'));
	await page.getByRole('button', { name: 'Replace session' }).click();
	// The second session's nodes, not the first's.
	await expect
		.poll(() =>
			page.evaluate((ids) => {
				const f = window.__noJump.frames.at(-1);
				const now = Object.keys(f?.nodes ?? {});
				return !f.loading && now.length > 0 && !now.some((id) => ids.includes(id));
			}, firstIds)
		)
		.toBe(true);
	const frames = await framesOnceLoaded(page);
	// From the first frame that shows the second session.
	const from = frames.findIndex((f) => {
		const ids = Object.keys(f.nodes);
		return ids.length > 0 && !ids.some((id) => firstIds.includes(id));
	});
	const { moves } = movesAfterFirstSight(frames.slice(from));
	expect(moves, moves.join('\n')).toEqual([]);
	// Nothing of the first session (its wires included) is drawn with none of its nodes, and
	// the start screen never shows in between.
	for (const f of frames.slice(0, from)) {
		if (Object.keys(f.nodes).length === 0) expect(f.wires, 'wires without nodes').toEqual([]);
		expect(f.start, 'the start screen showed between two sessions').toBe(false);
	}
});

// The workspace (plots) view. A note saved on top of a plot is given a lane above the plots
// when the session loads (UI-7, notePlacement.js). That used to happen once the load had
// settled, half a second after the plots were on show: every plot moved down.
test('a session that opens in the workspace view shows its plots and notes where they stay', async ({
	page
}, testInfo) => {
	const session = JSON.parse(
		readFileSync(join(DEMOS, 'demo-workflow-nonwear-actigraphy.json'), 'utf8')
	);
	session.appState = { ...session.appState, view: 'workspace' };
	// The note covers the first plot, as a session saved before notes kept clear could.
	session.notes[0].x = session.plots[0].x + 20;
	session.notes[0].y = session.plots[0].y + 20;
	const file = testInfo.outputPath('workspace-note-on-plot.json');
	writeFileSync(file, JSON.stringify(session));

	await page.setViewportSize({ width: 1440, height: 900 });
	await startBlankCanvas(page);
	await page.getByTestId('nav-load-session').click();
	const input = page.locator('input[type=file][accept*=json]').first();
	await input.waitFor({ state: 'attached' });
	await page.evaluate(() => {
		const rec = { frames: [], stop: false, t0: performance.now() };
		window.__noJump = rec;
		const loop = () => {
			if (rec.stop) return;
			// The workspace's own canvas (the workflow canvas has node wrappers instead).
			const inner = document.querySelector('.canvas-inner');
			const shown =
				!!inner &&
				getComputedStyle(inner).visibility === 'visible' &&
				!inner.querySelector('.workflow-node-wrapper');
			const cards = shown
				? [...inner.children]
						.filter((c) => c.matches('.note-card, .draggable'))
						.map((c) => {
							const r = c.getBoundingClientRect();
							return [r.x, r.y, r.width, r.height];
						})
				: [];
			rec.frames.push({
				t: performance.now() - rec.t0,
				loading: !!document.querySelector('[data-load-phase]'),
				cards
			});
			requestAnimationFrame(loop);
		};
		requestAnimationFrame(loop);
	});
	await input.setInputFiles(file);
	await expect
		.poll(
			() =>
				page.evaluate(() => {
					const f = window.__noJump.frames.at(-1);
					return !!f && !f.loading && f.cards.length > 0;
				}),
			{ timeout: 60_000 }
		)
		.toBe(true);
	await page.waitForTimeout(1500);
	const frames = await page.evaluate(() => {
		window.__noJump.stop = true;
		return window.__noJump.frames;
	});
	const first = frames.findIndex((f) => f.cards.length > 0);
	const seen = frames[first];
	// One note and three plots, all there in the first frame that shows any.
	expect(seen.cards).toHaveLength(4);
	const moves = [];
	for (const f of frames.slice(first + 1)) {
		const moved =
			f.cards.length !== seen.cards.length ||
			f.cards.some((c, i) => c.some((v, k) => Math.abs(v - seen.cards[i][k]) > TOLERANCE_PX));
		if (moved) {
			moves.push(
				`${Math.round(f.t - seen.t)} ms after first sight: ${JSON.stringify(seen.cards.map((c) => c.map(Math.round)))} became ${JSON.stringify(f.cards.map((c) => c.map(Math.round)))}`
			);
			break;
		}
	}
	expect(moves, moves.join('\n')).toEqual([]);
	// And the note is clear of the plots (it was moved before anything was shown).
	const [note, ...plots] = seen.cards;
	for (const p of plots) {
		const apart =
			note[0] + note[2] <= p[0] ||
			p[0] + p[2] <= note[0] ||
			note[1] + note[3] <= p[1] ||
			p[1] + p[3] <= note[1];
		expect(apart, 'the note covers a plot').toBe(true);
	}
});
