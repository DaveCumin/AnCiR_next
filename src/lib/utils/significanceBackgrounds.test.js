import { describe, it, expect } from 'vitest';
import {
	SIGNIFICANCE_BACKGROUNDS,
	NEW_RHYTHMICITY_BACKGROUNDS,
	newSeriesBackground,
	savedSeriesBackground,
	newSpectrumSeriesFields
} from './significanceBackgrounds.js';

describe('significance backgrounds: new red, saved white', () => {
	it('a new series is red unless it was given a valid background', () => {
		expect(SIGNIFICANCE_BACKGROUNDS).toEqual(['white', 'red']);
		expect(newSeriesBackground(undefined)).toBe('red');
		expect(newSeriesBackground('pink')).toBe('red');
		expect(newSeriesBackground('white')).toBe('white');
		expect(newSeriesBackground('red')).toBe('red');
	});

	it('a saved series that stored none (or an unknown one) is white, as computed then', () => {
		expect(savedSeriesBackground(undefined)).toBe('white');
		expect(savedSeriesBackground(null)).toBe('white');
		expect(savedSeriesBackground('pink')).toBe('white');
		expect(savedSeriesBackground('red')).toBe('red');
		expect(savedSeriesBackground('white')).toBe('white');
	});

	it('a new Rhythmicity Analysis node and a new spectrum series built as JSON are red', () => {
		expect(NEW_RHYTHMICITY_BACKGROUNDS).toEqual({ pgBackground: 'red', fftBackground: 'red' });
		expect(newSpectrumSeriesFields('periodogram')).toEqual({ lsAlpha: 0.05, background: 'red' });
		expect(newSpectrumSeriesFields('fft')).toEqual({ background: 'red' });
		expect(newSpectrumSeriesFields('scatterplot')).toEqual({});
	});
});
