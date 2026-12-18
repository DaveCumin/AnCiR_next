// @ts-nocheck
/**
 * Every control in every plot type's control panel is ONE undo step that undoes exactly.
 *
 * REPORTED (vault TODO "Follow-ups from v82.11 to v82.12"; reproduced 2026-10-17 in headless
 * Chromium on demo-scatter-rhythm): typing a Y min, a shift+wheel zoom and a multi-select
 * width edit all changed the plot, and Cmd+Z did nothing. A probe of the whole registry found
 * the same for almost every panel control (padding, series styles, log scales, method
 * settings): only the axis controls (v82.12) were recorded.
 *
 * The panel now records each finished gesture through plots/plotEditScope.js. This drives the
 * REAL panel (ControlDisplay, with the plot selected) for every plot type and every tab, and
 * for each enabled input, select and text box: performs the gesture a user would (press,
 * focus, type or pick, commit), then checks that the plot changed by exactly ONE undo step,
 * that the session counts as edited, that undo gives back the plot's JSON exactly and that
 * redo gives back the edit. A typed edit is also cancelled with Escape: the plot comes back
 * and nothing is recorded.
 *
 * EXCLUSIONS is the list of controls that do not meet this, each with its reason. It only
 * shrinks (the guard below fails on a stale entry as well as on a new failure).
 */
import { describe, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import { flushSync, tick } from 'svelte';
import { core, appConsts, appState } from '$lib/core/core.svelte.js';
import { Plot } from '$lib/core/Plot.svelte';
import { Column } from '$lib/core/Column.svelte';
import { history } from '$lib/core/opHistory.svelte.js';
import { clearProcessNodeGraphCache } from '$lib/core/ProcessNode.svelte.js';
import {
	initUnsavedChanges,
	markSessionSaved,
	hasUnsavedChanges
} from '$lib/core/unsavedChanges.svelte.js';
import { loadPlots } from '$test/plotRegistry.js';
import { trackedTests } from '$test/trackedTests.js';
import ControlDisplay from '$lib/components/views/ControlDisplay.svelte';

const PLOTS = await loadPlots();
const PLOT_TYPES = [...PLOTS.keys()];

// `<type> | <tab> | <control>` -> why it is not (yet) one exact undo step.
const EXCLUSIONS = {};

// Controls whose gesture here changes nothing saved, each with the reason. A NEW one fails:
// that is how this test found the actogram's "Space Between", which was edited but never
// saved (fixed: now in toJSON).
const NO_SAVED_CHANGE = {
	'tableplot | properties and data | Columns':
		'the radio of the source already shown; choosing it again changes nothing'
};

beforeAll(() => {
	// happy-dom does not match `:checked` on an <option>, which is how Svelte's bind:value
	// reads a <select>; answer it from selectedOptions, as a browser does.
	const qs = HTMLSelectElement.prototype.querySelector;
	HTMLSelectElement.prototype.querySelector = function (sel) {
		return sel === ':checked' ? (this.selectedOptions?.[0] ?? null) : qs.call(this, sel);
	};
	appConsts.plotMap = PLOTS;
	history.init();
	initUnsavedChanges();
});
function resetSession() {
	core.data = [];
	core.plots = [];
	core.rawData = new Map();
	core.tableProcesses = [];
	core.seriesAppearance = {};
	appState.view = 'plots';
	appState.gridSize = 15;
	history.clear();
	clearProcessNodeGraphCache();
}
// A timed-out audit keeps mounting panels after Vitest moves on, which empties the next type's
// panel: wait for it (trackedTests.js), so a slow type only fails itself. The same ceiling as
// the longest test below.
const { it, settled } = trackedTests();
beforeEach(resetSession);
afterEach(async () => {
	await settled();
	cleanup();
}, 240000);

const N = 48;
function mkCol(name, values) {
	const c = new Column({ type: 'number', data: -1 });
	c.customName = name;
	core.rawData.set(c.id, values);
	c.data = c.id;
	core.data.push(c);
	return c.id;
}

/** A selected plot of `type` with one wired series, in the session. */
function sessionPlot(type) {
	const t = mkCol(
		't',
		Array.from({ length: N }, (_, i) => i)
	);
	const v = mkCol(
		'v',
		Array.from({ length: N }, (_, i) => 50 + 30 * Math.cos((2 * Math.PI * i) / 24))
	);
	const entry = appConsts.plotMap.get(type);
	const inputs = entry.defaultInputs ?? [];
	const inner =
		type === 'tableplot'
			? { columnRefs: [t, v] }
			: inputs.length === 1 && inputs[0] === 'column'
				? { data: [{ column: { refId: v } }] }
				: { data: [{ x: { refId: t }, y: { refId: v } }] };
	const plot = new Plot({ type, name: type, width: 500, height: 300, plot: inner });
	plot.selected = true;
	core.plots.push(plot);
	return core.plots[core.plots.length - 1];
}

/** The plot's JSON, minus what the panel never edits and a selection flag. */
const live = (id) => core.plots.find((p) => p.id === id);
const json = (id) => JSON.stringify(live(id));

async function settle() {
	await Promise.resolve();
	await new Promise((r) => setTimeout(r, 0));
	flushSync();
	await tick();
}

const panelControls = (root) =>
	[
		...root.querySelectorAll(
			'[role="tabpanel"] input, [role="tabpanel"] select, [role="tabpanel"] textarea'
		)
	].filter((el) => !el.disabled && el.type !== 'hidden' && el.type !== 'file');

function labelOf(el) {
	const aria = el.getAttribute('aria-label');
	if (aria) return aria;
	const lab = el.closest('label');
	const ci = lab?.querySelector('.ci-label')?.textContent?.trim();
	if (ci) return ci;
	const text = lab?.textContent?.replace(/\s+/g, ' ').trim();
	if (text) return text.slice(0, 50);
	const p = el.closest('.control-input')?.querySelector('p')?.textContent?.trim();
	if (p) return p;
	return `${el.tagName.toLowerCase()}:${el.type}`;
}

/** Keys for each control, numbered when a label repeats within a tab. */
function controlKeys(type, tab, els) {
	const seen = {};
	return els.map((el) => {
		const base = `${type} | ${tab} | ${labelOf(el)}`;
		seen[base] = (seen[base] ?? 0) + 1;
		return seen[base] > 1 ? `${base} #${seen[base]}` : base;
	});
}

const fire = (el, type, Ctor = Event, init = {}) =>
	el.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, ...init }));
const TYPED = new Set(['text', 'number', 'search', '']);
const isTyped = (el) =>
	el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && TYPED.has(el.getAttribute('type') ?? ''));

/** A new value for a control, or null when it has no other value to take. */
function nextValue(el) {
	if (el.tagName === 'SELECT') {
		const next = [...el.options].find((o) => !o.disabled && o.value !== el.value);
		return next ? next.value : null;
	}
	if (el.type === 'color') return el.value === '#123456' ? '#654321' : '#123456';
	// A valid date or time, a day or an hour on: "<value>x" is no date, and the box drops it.
	if (el.type === 'date') {
		const d = new Date(`${el.value || '2000-01-01'}T00:00:00Z`);
		d.setUTCDate(d.getUTCDate() + 1);
		return d.toISOString().slice(0, 10);
	}
	if (el.type === 'time') {
		const [h = 0, m = 0] = (el.value || '00:00').split(':').map(Number);
		return `${String((h + 1) % 24).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
	}
	if (el.type === 'number' || el.type === 'range') {
		const cur = Number(el.value);
		const step = Number(el.step) > 0 ? Number(el.step) : 1;
		let next = Number.isFinite(cur) ? cur + 2 * step : 3;
		if (el.max !== '' && Number(el.max) < next) next = Number.isFinite(cur) ? cur - step : 0;
		return String(next);
	}
	return `${el.value ?? ''}x`;
}

/** What a user does to change `el`: press, focus, then pick, toggle or type and commit. */
async function userEdit(el) {
	fire(el, 'pointerdown', PointerEvent);
	el.focus();
	fire(el, 'focusin', FocusEvent);
	if (el.type === 'checkbox' || el.type === 'radio') {
		fire(el, 'pointerup', PointerEvent);
		el.click();
	} else if (isTyped(el)) {
		fire(el, 'pointerup', PointerEvent);
		fire(el, 'click', MouseEvent);
		const target = nextValue(el);
		for (let i = 1; i <= target.length; i++) {
			fire(el, 'keydown', KeyboardEvent, { key: target[i - 1] });
			el.value = target.slice(0, i);
			fire(el, 'input', InputEvent);
		}
		fire(el, 'keydown', KeyboardEvent, { key: 'Enter' });
		fire(el, 'change');
		el.blur();
		fire(el, 'focusout', FocusEvent);
	} else {
		const v = nextValue(el);
		if (v == null) return false;
		el.value = v;
		// A select bound with bind:value reads the :checked option, so pick it as a user does.
		if (el.tagName === 'SELECT') for (const o of el.options) o.selected = o.value === v;
		fire(el, 'input', InputEvent);
		fire(el, 'change');
		fire(el, 'pointerup', PointerEvent);
		fire(el, 'click', MouseEvent);
	}
	await settle();
	return true;
}

/** Type into `el` without committing, then press Escape. */
async function typeThenEscape(el) {
	fire(el, 'pointerdown', PointerEvent);
	el.focus();
	fire(el, 'focusin', FocusEvent);
	fire(el, 'pointerup', PointerEvent);
	fire(el, 'click', MouseEvent);
	const target = nextValue(el);
	for (let i = 1; i <= target.length; i++) {
		fire(el, 'keydown', KeyboardEvent, { key: target[i - 1] });
		el.value = target.slice(0, i);
		fire(el, 'input', InputEvent);
	}
	fire(el, 'keydown', KeyboardEvent, { key: 'Escape' });
	el.blur();
	fire(el, 'focusout', FocusEvent);
	await settle();
}

async function mountPanel(type, tab, prepare = null) {
	resetSession();
	cleanup();
	const plot = sessionPlot(type);
	prepare?.(plot);
	appState.currentControlTab = tab;
	const r = render(ControlDisplay);
	await settle();
	return { plot, container: r.container };
}

/** Run every control of every tab of `type`; returns { key: outcome }. */
async function auditType(type, prepare = null) {
	const out = {};
	const headers = appConsts.plotMap.get(type).controlHeaders ?? ['Properties'];
	for (const header of headers) {
		const tab = header.toLowerCase();
		const first = await mountPanel(type, tab, prepare);
		const keys = controlKeys(type, tab, panelControls(first.container));
		for (let i = 0; i < keys.length; i++) {
			const key = keys[i];
			const { plot, container } = await mountPanel(type, tab, prepare);
			const el = panelControls(container)[i];
			if (!el) {
				out[key] = 'gone';
				continue;
			}
			const id = plot.id;
			history.clear();
			markSessionSaved();
			const before = json(id);
			if (!(await userEdit(el))) {
				out[key] = 'no other value';
				continue;
			}
			const after = json(id);
			if (after === before) {
				out[key] = history.undoCount ? 'step without a change' : 'no change';
				continue;
			}
			if (history.undoCount !== 1) {
				out[key] = history.undoCount === 0 ? 'NOT RECORDED' : `${history.undoCount} steps`;
				continue;
			}
			if (!hasUnsavedChanges()) {
				out[key] = 'not an unsaved change';
				continue;
			}
			history.undo();
			await settle();
			if (json(id) !== before) {
				out[key] = 'UNDO DIFFERS';
				continue;
			}
			history.redo();
			await settle();
			out[key] = json(id) === after ? 'ok' : 'REDO DIFFERS';
			if (out[key] !== 'ok' || !isTyped(el)) continue;

			// Escape cancels a typed edit.
			const again = await mountPanel(type, tab, prepare);
			const box = panelControls(again.container)[i];
			history.clear();
			const start = json(again.plot.id);
			await typeThenEscape(box);
			if (json(again.plot.id) !== start || history.undoCount !== 0)
				out[key] = 'ESCAPE KEPT THE EDIT';
		}
	}
	return out;
}

const RESULTS = {};
// { shuffle: false }: the last tests read what the per-type tests above recorded, so this
// block must run in file order (it failed under --sequence.shuffle; test review 2026-12-18).
describe('every plot control panel edit is one exact undo step', { shuffle: false }, () => {
	it.each(PLOT_TYPES)(
		'%s',
		async (type) => {
			const results = await auditType(type);
			RESULTS[type] = results;
			const failures = Object.fromEntries(
				Object.entries(results).filter(
					([k, v]) => v !== 'ok' && !(k in EXCLUSIONS) && !(k in NO_SAVED_CHANGE)
				)
			);
			expect(failures).toEqual({});
		},
		120000
	);

	// The Table's number format (2026-11-30): a mode and ONE number box whose label and target
	// follow the mode (significant figures, or decimal places). The audit above only meets the
	// default mode, so both are checked here by name: each is one exact undo step.
	it.each([
		['significant', 'Significant figures'],
		['fixed', 'Decimal places']
	])(
		'tableplot number format in %s mode (the mode select and its number box)',
		async (mode, boxLabel) => {
			const results = await auditType('tableplot', (plot) => (plot.plot.numberFormat = mode));
			const failures = Object.fromEntries(
				Object.entries(results).filter(
					([k, v]) => v !== 'ok' && !(k in EXCLUSIONS) && !(k in NO_SAVED_CHANGE)
				)
			);
			expect(failures).toEqual({});
			// Not vacuous: the two controls were found and recorded, and only this mode's box.
			const keys = Object.keys(results);
			const other = boxLabel === 'Decimal places' ? 'Significant figures' : 'Decimal places';
			expect(keys.filter((k) => k.endsWith('| Number format'))).toHaveLength(1);
			expect(keys.filter((k) => k.endsWith(`| ${boxLabel}`))).toHaveLength(1);
			expect(keys.filter((k) => k.endsWith(`| ${other}`))).toHaveLength(0);
			expect(results[keys.find((k) => k.endsWith(`| ${boxLabel}`))]).toBe('ok');
			expect(results[keys.find((k) => k.endsWith('| Number format'))]).toBe('ok');
		},
		240000
	);

	// Colour by (colour-by plan 2026-10-20, phase 1b): its controls only show once it is on and
	// wired, so audit a Scatterplot in that state too. Every control there (the switch, the
	// column, how it is read, the colours, the range, the colour bar's settings) must be one
	// exact undo step like the rest.
	it('scatterplot with Colour by on (its own controls and the colour bar)', async () => {
		const prepare = (plot) => {
			const c = mkCol(
				'c',
				Array.from({ length: N }, (_, i) => i % 7)
			);
			const d = plot.plot.data[0];
			// The line drawn too, so "Colour the line too" (phase 1c) is audited.
			d.line.draw = true;
			d.enableColourBy();
			d.colourBy.refId = c;
		};
		const results = await auditType('scatterplot', prepare);
		const failures = Object.fromEntries(
			Object.entries(results).filter(
				([k, v]) => v !== 'ok' && !(k in EXCLUSIONS) && !(k in NO_SAVED_CHANGE)
			)
		);
		expect(failures).toEqual({});
		// Not vacuous: the colour-by controls were found and recorded.
		const keys = Object.keys(results).join('\n');
		for (const want of [
			'Colour points by a column',
			'Read as',
			'Colours',
			'Bar width',
			'Colour the line by the same column'
		])
			expect(keys).toContain(want);
	}, 240000);

	// Colour by in Category mode (v1.1): the panel drops the colour map and the range (each
	// category has its session colour) and the key is a list; what is left is audited the same.
	it('scatterplot with Colour by on a category column (Category mode)', async () => {
		const prepare = (plot) => {
			const c = mkCol(
				'c',
				Array.from({ length: N }, (_, i) => `g${i % 5}`)
			);
			const col = core.data.find((k) => k.id === c);
			col.type = 'category';
			const d = plot.plot.data[0];
			d.line.draw = true;
			d.enableColourBy();
			d.colourBy.refId = c;
		};
		const results = await auditType('scatterplot', prepare);
		const failures = Object.fromEntries(
			Object.entries(results).filter(
				([k, v]) => v !== 'ok' && !(k in EXCLUSIONS) && !(k in NO_SAVED_CHANGE)
			)
		);
		expect(failures).toEqual({});
		const keys = Object.keys(results).join('\n');
		for (const want of [
			'Colour points by a column',
			'Read as',
			'Colour the line by the same column'
		])
			expect(keys).toContain(want);
		// No colour map and no bar width for categories.
		expect(keys).not.toContain('Colours');
		expect(keys).not.toContain('Bar width');
	}, 240000);

	// Colour by on the phase 2 hosts (Q-Q, Mean +/- SEM, Circular phase): the same shared
	// panel and colour bar, audited on each, since each host wires them in itself.
	for (const [type, extra] of [
		['qqplot', []],
		// The connecting line drawn, so "Colour the line too" is audited here as well.
		['meansem', ['Colour the line by the same column']],
		['circularphase', []]
	]) {
		it(`${type} with Colour by on (its own controls and the colour bar)`, async () => {
			const prepare = (plot) => {
				const c = mkCol(
					'c',
					Array.from({ length: N }, (_, i) => i % 7)
				);
				const d = plot.plot.data[0];
				if (d.line) d.line.draw = true;
				d.enableColourBy();
				d.colourBy.refId = c;
			};
			const results = await auditType(type, prepare);
			const failures = Object.fromEntries(
				Object.entries(results).filter(
					([k, v]) => v !== 'ok' && !(k in EXCLUSIONS) && !(k in NO_SAVED_CHANGE)
				)
			);
			expect(failures).toEqual({});
			const keys = Object.keys(results).join('\n');
			for (const want of ['Colour points by a column', 'Read as', 'Colours', 'Bar width', ...extra])
				expect(keys, type).toContain(want);
		}, 240000);
	}

	// Size by (colour-by plan 2026-10-20, phase 3) on every host, with Colour by on too so the
	// two panels and the two keys are audited side by side: the switch, the column, how it is
	// read, the smallest and largest point, the range, and the size key's settings.
	for (const type of ['scatterplot', 'qqplot', 'meansem', 'circularphase']) {
		it(`${type} with Size by on (its own controls and the size key)`, async () => {
			const prepare = (plot) => {
				const c = mkCol(
					'c',
					Array.from({ length: N }, (_, i) => i % 7)
				);
				const s = mkCol(
					's',
					Array.from({ length: N }, (_, i) => (i * 5) % 11)
				);
				const d = plot.plot.data[0];
				d.enableColourBy();
				d.colourBy.refId = c;
				d.enableSizeBy();
				d.sizeBy.refId = s;
			};
			const results = await auditType(type, prepare);
			const failures = Object.fromEntries(
				Object.entries(results).filter(
					([k, v]) => v !== 'ok' && !(k in EXCLUSIONS) && !(k in NO_SAVED_CHANGE)
				)
			);
			expect(failures).toEqual({});
			const keys = Object.keys(results).join('\n');
			for (const want of [
				'Size points by a column',
				'Size read as',
				'Smallest',
				'Largest',
				'Size from',
				'Size to'
			])
				expect(keys, type).toContain(want);
			// The size key's own font size: a third "Font size" after the legend's and the
			// colour bar's.
			expect(keys, type).toMatch(/properties \| Font size #3/);
		}, 240000);
	}

	// The actogram's light-band controls only show once a band exists, so audit it with bands:
	// the bar's Height (saved since 2026-10-21; before, the edit changed nothing saved and so
	// was never recorded), each band's colour and its share of the period.
	it('actogram with light bands (Height, each band colour and share)', async () => {
		const prepare = (plot) => {
			plot.plot.lightBands.addBand({ col: '#000000', pc: 50 });
			plot.plot.lightBands.addBand({ col: '#ffffff', pc: 50 });
		};
		const results = await auditType('actogram', prepare);
		const failures = Object.fromEntries(
			Object.entries(results).filter(
				([k, v]) => v !== 'ok' && !(k in EXCLUSIONS) && !(k in NO_SAVED_CHANGE)
			)
		);
		expect(failures).toEqual({});
		const height = Object.entries(results).filter(([k]) => / \| Height$/.test(k));
		expect(height.map(([, v]) => v)).toContain('ok');
	}, 240000);

	it('records something for every plot type (guards a harness that edits nothing)', () => {
		for (const type of PLOT_TYPES) {
			const ok = Object.values(RESULTS[type] ?? {}).filter((v) => v === 'ok').length;
			expect(ok, type).toBeGreaterThanOrEqual(3);
		}
	});

	// The Boxplot's per-series box fill opacity (saved on every series, drawn since v82.49) and
	// its significance method (one shared list, plots/Boxplot/sigMethods.js) are audited above
	// like every control; this pins that they were found, so a relabel cannot drop them silently.
	it('boxplot: Fill opacity and the significance Method are audited and one undo step', () => {
		const box = RESULTS.boxplot ?? {};
		const find = (want) => Object.entries(box).filter(([k]) => k.includes(want));
		expect(find('| data | Fill opacity').map(([, v]) => v)).toEqual(['ok']);
		expect(find('| properties | Method').map(([, v]) => v)).toEqual(['ok']);
	});

	// The controls under "Significance bars" only show once the bars are on, so audit the
	// Boxplot again with them on: the bracket labels (p-value or stars, 2026-11-30), Show ns
	// and the bars' look are each one exact undo step.
	it('boxplot with significance bars on (Bracket labels, Show ns, the bar settings)', async () => {
		const results = await auditType('boxplot', (plot) => {
			plot.plot.showSigBars = true;
		});
		const failures = Object.fromEntries(
			Object.entries(results).filter(
				([k, v]) => v !== 'ok' && !(k in EXCLUSIONS) && !(k in NO_SAVED_CHANGE)
			)
		);
		expect(failures).toEqual({});
		const find = (want) => Object.entries(results).filter(([k]) => k.includes(want));
		expect(find('| properties | Bracket labels').map(([, v]) => v)).toEqual(['ok']);
		expect(find('| properties | Show ns').map(([, v]) => v)).toEqual(['ok']);
		expect(find('| properties | Spread').map(([, v]) => v)).toEqual(['ok']);
	}, 240000);

	it('EXCLUSIONS and NO_SAVED_CHANGE only shrink: every entry still applies', () => {
		const result = (k) => RESULTS[k.split(' | ')[0]]?.[k];
		const stale = [
			...Object.keys(EXCLUSIONS).filter((k) => [undefined, 'ok', 'no change'].includes(result(k))),
			...Object.keys(NO_SAVED_CHANGE).filter((k) => result(k) !== 'no change')
		];
		expect(stale).toEqual([]);
	});
});
