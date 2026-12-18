import { describe, it, expect } from 'vitest';

// Written as a code point: house style keeps the character itself out of the source.
const EM_DASH = String.fromCharCode(0x2014);
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { GLOSSARY, glossaryEntry, glossaryIdForMetric } from './glossary.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const GLOSSARY_SECTION = readFileSync(
	join(HERE, '..', '..', '..', 'handbook', 'src', 'lib', 'sections', 'GlossarySection.svelte'),
	'utf8'
);

describe('glossary', () => {
	it('covers the result words the nodes show', () => {
		for (const id of [
			'mesor',
			'amplitude',
			'acrophase',
			'period',
			'p-value',
			'r-squared',
			'confidence-interval'
		]) {
			expect(glossaryEntry(id), id).toBeTruthy();
		}
		expect(glossaryEntry('nope')).toBeNull();
	});

	it.each(Object.entries(GLOSSARY))(
		'%s has short text, a handbook anchor that exists and a source',
		(id, e) => {
			expect(e.term.trim()).not.toBe('');
			expect(e.text.trim()).not.toBe('');
			// One or two sentences.
			expect(e.text.split(/[.!?](\s|$)/).filter((s) => s && s.trim()).length).toBeLessThanOrEqual(
				2
			);
			expect(e.text).not.toContain(EM_DASH);
			expect(e.anchor).toMatch(/^gloss-/);
			expect(GLOSSARY_SECTION).toContain(`id="${e.anchor}"`);
			expect(e.source).toMatch(/handbook/i);
		}
	);

	it('cites Cornelissen 2014 for the cosinor terms and the ASA statement for p', () => {
		for (const id of ['mesor', 'amplitude', 'acrophase']) {
			expect(GLOSSARY[id].source).toContain('Cornelissen 2014');
		}
		expect(GLOSSARY['p-value'].source).toContain('Wasserstein and Lazar 2016');
	});

	it('maps metric rows onto entries', () => {
		expect(glossaryIdForMetric('Cosinor', 'mesor')).toBe('mesor');
		expect(glossaryIdForMetric('Cosinor', 'acrophase_ciLow')).toBe('confidence-interval');
		expect(glossaryIdForMetric('Cosinor', 'pvalue')).toBe('p-value');
		expect(glossaryIdForMetric('Cosinor', 'rsquared')).toBe('r-squared');
		expect(glossaryIdForMetric('Cosinor', 'phase_angle')).toBeNull();
		expect(glossaryIdForMetric('RhythmicityAnalysis', 'stat_peak_pvalue')).toBe('p-value');
		expect(glossaryIdForMetric('RhythmicityAnalysis', 'stat_peak_period')).toBe('period');
		// A rectangular wave's `mesor` is its midline, not a MESOR.
		expect(glossaryIdForMetric('FitFunction', 'mesor', { model: 'rectangular' })).toBeNull();
		expect(glossaryIdForMetric('FitFunction', 'mesor', { model: 'cosinor' })).toBe('mesor');
		expect(glossaryIdForMetric('FitFunction', 'r2', { model: 'rectangular' })).toBe('r-squared');
	});
});
