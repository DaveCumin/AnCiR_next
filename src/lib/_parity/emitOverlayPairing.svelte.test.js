/**
 * Python export parity for overlay PAIRING with blanks (TODO C6, from the 2026-10-16 size
 * gates note): paired channels (a vertical band's start/end, a horizontal band's
 * lower/upper) and a ribbon's x/lower/upper are zipped by ROW, and a row with a blank on
 * any side is dropped as a whole. Filtering each column first shifted every later value
 * onto the wrong partner.
 *
 * Each case wires REAL columns (blanks in only one of them, near the start) to an
 * OverlayClass and records the app's geometry. tools/test_plot_overlays.py runs the same
 * columns and overlay JSON through the Python runtime's `_overlay_geometry` and expects the
 * same geometry. The fixture is tools/parity/overlay_pairing_app.json; regenerate with
 *
 *     GEN_OVERLAY_PAIRING=1 pnpm vitest run src/lib/_parity/emitOverlayPairing.svelte.test.js
 *
 * Without the flag this test checks the committed fixture is still what the app draws.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { core } from '$lib/core/core.svelte.js';
import { Column } from '$lib/core/Column.svelte';
import { OverlayClass } from '$lib/components/plotbits/Overlay.svelte';

const ROOT = process.cwd();
const OUT = join(ROOT, 'tools', 'parity', 'overlay_pairing_app.json');
const GENERATE = process.env.GEN_OVERLAY_PAIRING === '1';

/** Each case: the overlay's kind/form and, per channel, the wired column's cells. */
const CASES = [
	{
		name: 'verticalBlankStart',
		kind: 'band',
		form: 'vertical',
		columns: { start: [0, null, 20, 30, 40], end: [5, 15, 25, 35, 45] }
	},
	{
		name: 'verticalBlankEndOnly',
		kind: 'band',
		form: 'vertical',
		columns: { start: [0, 10, 20, 30], end: [5, '', 25, 35] }
	},
	{
		name: 'horizontalBlankUpper',
		kind: 'band',
		form: 'horizontal',
		columns: { lower: [1, 2, 3, 4], upper: ['', 4, 6, 8] }
	},
	{
		name: 'ribbonBlanksInDifferentRows',
		kind: 'band',
		form: 'ribbon',
		columns: { x: [0, 1, 2, 3, 4], lower: [10, null, 12, 13, 14], upper: [20, 21, '', 23, 24] }
	}
];

beforeEach(() => {
	core.data = [];
	core.rawData = new Map();
});

function runCase(c) {
	const data = [];
	const rawData = {};
	const overlay = new OverlayClass({ overlays: [] }, { kind: c.kind, form: c.form });
	for (const [key, cells] of Object.entries(c.columns)) {
		const col = new Column({ type: 'number', data: -1 });
		core.rawData.set(col.id, cells);
		col.data = col.id;
		core.data.push(col);
		overlay.setWire(key, col.id);
		data.push({ id: col.id, name: key, type: 'number', data: col.id });
		rawData[col.id] = cells;
	}
	return {
		name: c.name,
		session: { rawData, data },
		overlay: overlay.toJSON(),
		expected: { geometry: overlay.geometry({}), warning: overlay.warning }
	};
}

describe('Python export overlay pairing: what the app draws', () => {
	it('pairs by row and drops a row with a blank on any side', () => {
		const cases = CASES.map(runCase);
		// Every case keeps at least one pair (a case that drew nothing pins nothing) and the
		// row-aligned channels never warn about a length mismatch.
		for (const c of cases) {
			const g = c.expected.geometry;
			expect((g.segments ?? g.x).length, c.name).toBeGreaterThan(0);
			expect(c.expected.warning, c.name).toBeNull();
		}
		const fixture = { generatedBy: 'src/lib/_parity/emitOverlayPairing.svelte.test.js', cases };
		const text = JSON.stringify(fixture);
		if (GENERATE) {
			writeFileSync(OUT, text, 'utf8');
			// Formatted as the repo's prettier formats it, so `pnpm lint` stays clean.
			execFileSync(join(ROOT, 'node_modules', '.bin', 'prettier'), ['--write', OUT]);
		} else {
			expect(existsSync(OUT), `${OUT} is missing: regenerate it (see the header)`).toBe(true);
			expect(JSON.parse(readFileSync(OUT, 'utf8'))).toEqual(JSON.parse(text));
		}
	});
});
