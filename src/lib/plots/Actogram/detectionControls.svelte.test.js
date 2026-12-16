// @ts-nocheck
// The onset-rule choice (template match, threshold crossing, N of M bins), the τ 95% CI
// readouts and the CI fan, mounted as the user meets them: a marker rule's block on the
// Overlays tab, a series' own block, and the actogram itself.
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, cleanup, fireEvent } from '@testing-library/svelte';
import { flushSync } from 'svelte';
import { core, appConsts, appState, pushObj } from '$lib/core/core.svelte.js';
import { loadProcesses } from '$test/processRegistry.js';
import { loadPlots } from '$test/plotRegistry.js';
import { Column } from '$lib/core/Column.svelte';
import { Plot } from '$lib/core/Plot.svelte';
import { history } from '$lib/core/opHistory.svelte.js';
import Actogram from './Actogram.svelte';
import { PhaseMarkerClass } from './PhaseMarker.svelte';
import { addRuleRecorded } from './markerRuleActions.js';
import { MarkerRule } from './markerRules.svelte.js';
import {
	TEMPLATE_METHOD_NOTE,
	THRESHOLD_METHOD_NOTE,
	NOFM_METHOD_NOTE,
	COUNT_SCORING_NOTE
} from './markerMethod.js';

Element.prototype.animate ??= () => ({ finished: Promise.resolve(), cancel() {}, onfinish: null });

const REST = join(process.cwd(), 'static', 'sessions', 'demos', 'demo-workflow-rest-activity.json');

function restActogram() {
	const session = JSON.parse(readFileSync(REST, 'utf8'));
	core.data = [];
	core.plots = [];
	core.tableProcesses = [];
	core.groups = [];
	core.storedValues = {};
	core.rawData = new Map(Object.entries(session.rawData ?? {}).map(([k, v]) => [+k, v]));
	for (const cd of session.data ?? []) pushObj(Column.fromJSON(cd));
	const plot = Plot.fromJSON(session.plots.find((p) => p.type === 'actogram'));
	core.plots.push(plot);
	for (const d of plot.plot.data) d.phaseMarkers = [];
	return plot;
}

const ONSET = { type: 'onset', name: 'Onsets' };
const select = (root, label) =>
	[...root.querySelectorAll('label')]
		.find((l) => l.textContent.trim().startsWith(label))
		?.querySelector('select, input');

beforeAll(async () => {
	appConsts.processMap = await loadProcesses();
	appConsts.plotMap = await loadPlots();
});
beforeEach(() => {
	history.clear();
	appState.currentControlTab = 'overlays';
});
afterEach(() => cleanup());

describe('a marker rule: choosing the onset rule', () => {
	it('defaults to template matching, with N (h), M (h) and the percentile', () => {
		const plot = restActogram();
		addRuleRecorded(plot.plot, ONSET);
		const { container } = render(Actogram, { props: { theData: plot.plot, which: 'controls' } });
		const block = container.querySelector('.rule-block');
		expect(select(block, 'Detection').value).toBe('template');
		expect(select(block, 'N (h)').value).toBe('3');
		expect(select(block, 'M (h)').value).toBe('3');
		expect(select(block, '%').value).toBe('50');
		expect(block.querySelector('.method-note').textContent.trim()).toBe(TEMPLATE_METHOD_NOTE);
	});

	it('N of M bins: the rule takes the choice and its bin counts, and the note follows', async () => {
		const plot = restActogram();
		addRuleRecorded(plot.plot, ONSET);
		const rule = plot.plot.markerRules[0];
		const { container } = render(Actogram, { props: { theData: plot.plot, which: 'controls' } });
		const block = () => container.querySelector('.rule-block');
		await fireEvent.change(select(block(), 'Detection'), { target: { value: 'nofm' } });
		flushSync();
		expect(rule.detection).toBe('nofm');
		expect(select(block(), 'N (h)')).toBeUndefined();
		expect(select(block(), 'N (bins)').value).toBe('4');
		expect(select(block(), 'M (bins)').value).toBe('6');
		await fireEvent.change(select(block(), 'N (bins)'), { target: { value: '3' } });
		await fireEvent.change(select(block(), 'M (bins)'), { target: { value: '5.4' } });
		flushSync();
		expect(rule.minActiveBins).toBe(3);
		expect(rule.windowBins).toBe(5);
		expect(block().querySelector('.method-note').textContent).toContain(NOFM_METHOD_NOTE);
		// The rule's instances detect with it.
		const inst = plot.plot.data[0].ruleInstances[0];
		expect(inst.cfg.detection).toBe('nofm');
		expect(inst.markers.some(Number.isFinite)).toBe(true);
	});

	it('threshold crossing against a count', async () => {
		const plot = restActogram();
		addRuleRecorded(plot.plot, ONSET);
		const rule = plot.plot.markerRules[0];
		const { container } = render(Actogram, { props: { theData: plot.plot, which: 'controls' } });
		const block = () => container.querySelector('.rule-block');
		await fireEvent.change(select(block(), 'Detection'), { target: { value: 'threshold' } });
		await fireEvent.change(select(block(), 'Active above'), { target: { value: 'value' } });
		flushSync();
		expect(select(block(), 'Count').value).toBe('0');
		await fireEvent.change(select(block(), 'Count'), { target: { value: '12' } });
		flushSync();
		expect(rule.detection).toBe('threshold');
		expect(rule.thresholdMode).toBe('value');
		expect(rule.thresholdValue).toBe(12);
		const note = block().querySelector('.method-note').textContent;
		expect(note).toContain(THRESHOLD_METHOD_NOTE);
		expect(note).toContain(COUNT_SCORING_NOTE);
		// Saved only because they differ from the defaults; a rule without them reads back
		// as template matching.
		expect(rule.toJSON()).toMatchObject({
			detection: 'threshold',
			thresholdMode: 'value',
			thresholdValue: 12
		});
		expect(new MarkerRule({ id: 'r9' }).toJSON()).not.toHaveProperty('detection');
	});
});

describe('the τ 95% CI', () => {
	it('each series row of a rule shows the interval of the τ it reports', () => {
		const plot = restActogram();
		addRuleRecorded(plot.plot, ONSET);
		const { container } = render(Actogram, { props: { theData: plot.plot, which: 'controls' } });
		const cells = [...container.querySelectorAll('.rule-block [data-stat="tau-ci"] .stat-value')];
		expect(cells).toHaveLength(2);
		const reg = plot.plot.data[0].ruleInstances[0].linearRegression;
		expect(cells[0].textContent.trim()).toBe(`${reg.tauLo.toFixed(2)} to ${reg.tauHi.toFixed(2)}`);
	});

	it("a series' own block reads it under τ, with the SE", () => {
		const plot = restActogram();
		const datum = plot.plot.data[0];
		const block = new PhaseMarkerClass(datum, { type: 'onset' });
		datum.phaseMarkers = [block];
		appState.currentControlTab = 'data';
		const { container } = render(Actogram, { props: { theData: plot.plot, which: 'controls' } });
		const p = container.querySelector('.tau-readout .tau-ci');
		expect(p).not.toBeNull();
		const reg = block.linearRegression;
		expect(p.textContent.replace(/\s+/g, ' ').trim()).toBe(
			`τ 95% CI ${reg.tauLo.toFixed(2)} to ${reg.tauHi.toFixed(2)} h (SE ${reg.tauSE.toFixed(3)})`
		);
	});

	it('the fan is drawn only when asked for, around every copy of the line', () => {
		const plot = restActogram();
		addRuleRecorded(plot.plot, ONSET);
		const rule = plot.plot.markerRules[0];
		plot.parentBox = { id: plot.id, width: 600, height: 500 };
		const { container } = render(Actogram, { props: { theData: plot, which: 'plot' } });
		expect(container.querySelectorAll('path.tau-ci-fan')).toHaveLength(0);
		rule.showTauCI = true;
		flushSync();
		const fans = container.querySelectorAll('path.tau-ci-fan');
		expect(fans.length).toBeGreaterThan(0);
		for (const f of fans) expect(f.getAttribute('d')).toMatch(/^M[\d.-]+ [\d.-]+ L/);
		// A fixed τ has no interval, so no fan.
		rule.lockTau = 'fixed';
		rule.fixedTau = 24;
		flushSync();
		expect(container.querySelectorAll('path.tau-ci-fan')).toHaveLength(0);
	});
});
