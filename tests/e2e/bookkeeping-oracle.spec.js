import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { startBlankCanvas } from './helpers.js';

// The layout half of the bookkeeping oracle (the reactive half is src/test/bookkeepingOracle.svelte.js,
// run per node type by src/lib/_tests/bookkeepingOracle.*.guard.svelte.test.js). After each edit route, what the page shows
// equals a from-scratch measurement of the same DOM:
//   - port positions: every port a node card publishes (groupPortPositions.svelte.js, read by
//     the wires) equals the port dot's centre measured now, relative to its card;
//   - scroll fades: every box with the scrollFade attachment carries exactly the edge flags
//     that scrollEdges() reports now.
// Both are deferred to one batched read per frame (P13), so a missed trigger leaves a stale
// value; this is what would catch it. Needs the dev hooks (window.__core, __modules), so it
// runs against a dev server:
//   E2E_BASE_URL=http://localhost:5173 pnpm test:e2e tests/e2e/bookkeeping-oracle.spec.js

const DEMOS = join(process.cwd(), 'static/sessions/demos');
const SESSIONS = ['demo-workflow-rest-activity.json', 'demo-workflow-nonwear-actigraphy.json'];

async function quiet(page) {
	// Two frames and a macrotask: the batched measure runs, and its writes reach the DOM.
	await page.evaluate(
		() =>
			new Promise((r) =>
				requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 50)))
			)
	);
	await page.waitForTimeout(250);
}

/** Published port y against a fresh measurement, and fade flags against scrollEdges. */
async function staleness(page) {
	return page.evaluate(() => {
		const { getGroupPortY } = window.__modules.groupPortPositions;
		const { scrollEdges } = window.__modules.scrollFade;
		const out = [];
		let ports = 0;
		for (const dot of document.querySelectorAll(
			'.workflow-node-wrapper [data-port-name][data-node-id]'
		)) {
			const nodeId = dot.getAttribute('data-node-id');
			const name = dot.getAttribute('data-port-name');
			const published = getGroupPortY(nodeId, name);
			if (published == null) continue;
			const card = dot.closest('[aria-roledescription="node"]');
			if (!card || dot.getClientRects().length === 0) continue;
			const r = dot.getBoundingClientRect();
			const c = card.getBoundingClientRect();
			const scale = c.height && card.offsetHeight ? c.height / card.offsetHeight : 1;
			const fresh = (r.top + r.height / 2 - c.top) / (scale || 1);
			ports++;
			if (Math.abs(fresh - published) > 0.5)
				out.push(
					`port ${nodeId}.${name}: published ${published.toFixed(2)}, now ${fresh.toFixed(2)}`
				);
		}
		let fades = 0;
		for (const el of document.querySelectorAll('[data-scroll-fade]')) {
			if (el.getClientRects().length === 0) continue;
			fades++;
			const e = scrollEdges(el);
			for (const edge of ['above', 'below', 'left', 'right']) {
				const has = el.hasAttribute(`data-more-${edge}`);
				if (has !== e[edge]) out.push(`fade ${el.className}: ${edge} shown ${has}, now ${e[edge]}`);
			}
		}
		return { out, ports, fades };
	});
}

async function expectFresh(page, route) {
	await quiet(page);
	const s = await staleness(page);
	expect(s.out, `${route} (${s.ports} ports, ${s.fades} fade boxes)`).toEqual([]);
	return s;
}

for (const file of SESSIONS) {
	test(`ports and fades equal a fresh measurement after every edit route: ${file}`, async ({
		page
	}) => {
		test.skip(!process.env.E2E_BASE_URL, 'needs the dev hooks (E2E_BASE_URL=<dev server>)');
		test.setTimeout(180_000);
		await page.setViewportSize({ width: 1440, height: 900 });
		await startBlankCanvas(page);
		const json = JSON.parse(readFileSync(join(DEMOS, file), 'utf8'));
		await page.evaluate((j) => window.__session.load(j), json);
		await expect(page.locator('.workflow-node').first()).toBeVisible({ timeout: 60_000 });
		const first = await expectFresh(page, 'load');
		expect(first.ports).toBeGreaterThan(0);

		// Expand and collapse every output row that has a preview (moves every port below it).
		const toggles = page.locator('.workflow-node-wrapper button[aria-label*="preview" i]');
		const n = Math.min(await toggles.count(), 4);
		test
			.info()
			.annotations.push({ type: 'row toggles', description: String(await toggles.count()) });
		for (let i = 0; i < n; i++) {
			await toggles.nth(i).click();
			await expectFresh(page, `row ${i} expanded`);
			await toggles.nth(i).click();
			await expectFresh(page, `row ${i} collapsed`);
		}

		// A setting edit and a rename on every table process, then undo and redo.
		const tpIds = await page.evaluate(() => window.__core.tableProcesses.map((t) => t.id));
		for (const id of tpIds) {
			const what = await page.evaluate((id) => {
				const tp = window.__core.tableProcesses.find((t) => t.id === id);
				for (const [k, v] of Object.entries(tp.args)) {
					if (/IN$|^out$|Id$|Ids$/.test(k) || typeof v !== 'number') continue;
					window.__mutationService.setFreeTableProcessArg(id, k, v === 0 ? 1 : v + 1);
					return `${tp.name}.${k}`;
				}
				return null;
			}, id);
			if (what) {
				await expectFresh(page, `edit ${what}`);
				await page.evaluate(() => window.__history.undo());
				await expectFresh(page, `edit ${what}, undo`);
				await page.evaluate(() => window.__history.redo());
				await expectFresh(page, `edit ${what}, redo`);
				await page.evaluate(() => window.__history.undo());
			}
			const renamed = await page.evaluate((id) => {
				const tp = window.__core.tableProcesses.find((t) => t.id === id);
				const col = Object.values(tp.args.out ?? {}).find((c) => c != null && c >= 0);
				if (col == null) return false;
				window.__mutationService.renameColumn(col, 'a much longer output name than before');
				return true;
			}, id);
			if (renamed) {
				await expectFresh(page, `rename an output of tableprocess_${id}`);
				await page.evaluate(() => window.__history.undo());
				await expectFresh(page, `rename an output of tableprocess_${id}, undo`);
			}
		}

		// Collapse three nodes (the hover button, clicked as the keyboard would), then undo.
		for (let i = 0; i < 3; i++) {
			const did = await page.evaluate(() => {
				const b = document.querySelector('.workflow-node-wrapper button[aria-label="Collapse"]');
				b?.click();
				return !!b;
			});
			if (!did) break;
			await expectFresh(page, `collapse ${i}`);
		}
		await page.evaluate(() => {
			for (let i = 0; i < 3; i++) window.__history.undo();
		});
		await expectFresh(page, 'collapses undone');

		// Content that grows inside each scroll box (as results arrive) and goes again: the
		// fades follow it. A tall child stands in for the content, so every box is covered.
		const boxes = await page.evaluate(() => {
			let n = 0;
			for (const el of document.querySelectorAll('[data-scroll-fade]')) {
				if (el.getClientRects().length === 0) continue;
				const tall = document.createElement('div');
				tall.className = 'oracle-tall';
				tall.style.cssText = 'height: 2000px; width: 2000px; flex: none;';
				el.appendChild(tall);
				n++;
			}
			return n;
		});
		if (boxes > 0) {
			await expectFresh(page, `content grows in ${boxes} scroll boxes`);
			await page.evaluate(() =>
				document.querySelectorAll('.oracle-tall').forEach((e) => e.remove())
			);
			await expectFresh(page, 'content shrinks again');
		}

		// Reload the same session over itself.
		await page.evaluate((j) => window.__session.load(j), json);
		await expectFresh(page, 'reload');
	});
}
