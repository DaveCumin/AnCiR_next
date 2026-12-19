import { describe, it, expect } from 'vitest';

// Written as a code point: house style keeps the character itself out of the source.
const EM_DASH = String.fromCharCode(0x2014);
import {
	fitSentence,
	spectrumSentence,
	correlogramSentence,
	npcraSentence,
	nodeResultSummary,
	hasResultSummary,
	unitFromName,
	withUnit,
	clockAbout,
	pText,
	evidenceLevel,
	positiveSwing,
	decimalsFor,
	isDaily,
	CONNECT_TEXT,
	NO_DATA_TEXT,
	SEE_NOTE_TEXT
} from './resultSummary.js';
import { glossaryEntry } from './glossary.js';

const base = {
	period: 24,
	mesor: 18.01,
	amplitude: 4.959,
	acrophase: 15.03,
	p: 1e-40,
	clock: true,
	xUnit: 'h',
	yUnit: '°C'
};

describe('fitSentence', () => {
	it('reads the example sentence for a clear daily temperature rhythm', () => {
		expect(fitSentence(base).text).toBe(
			'Clear daily rhythm: period 24.0 h, peak about 15:00, average 18.0 °C, swing ±5.0 °C; very unlikely without a real rhythm (p < 0.001).'
		);
	});

	it('words each p-value band at its boundaries, never claiming proof', () => {
		const at = (p) => fitSentence({ ...base, p }).text;
		expect(at(0.000999)).toMatch(
			/^Clear daily rhythm: .*very unlikely without a real rhythm \(p < 0\.001\)\.$/
		);
		expect(at(0.001)).toMatch(
			/^Clear daily rhythm: .*; unlikely without a real rhythm \(p = 0\.001\)\.$/
		);
		expect(at(0.0099)).toMatch(/; unlikely without a real rhythm \(p = 0\.0099\)\.$/);
		expect(at(0.01)).toMatch(
			/^A daily rhythm: .*fairly unlikely without a real rhythm \(p = 0\.01\)\.$/
		);
		expect(at(0.031)).toMatch(/fairly unlikely without a real rhythm \(p = 0\.031\)\.$/);
		expect(at(0.0499)).toMatch(/\(p = 0\.0499\)\.$/);
		expect(at(0.05)).toMatch(
			/^No clear rhythm: best fit period .*could turn up without a real rhythm \(p = 0\.05\); that does not rule one out\.$/
		);
		expect(at(0.73)).toMatch(/\(p = 0\.73\); that does not rule one out\.$/);
		expect(at(1)).toMatch(/\(p = 1\)/);
		for (const p of [0, 1e-300, 0.002, 0.02, 0.2, 1]) {
			expect(at(p)).not.toMatch(/prove|chance alone|fluke|due to chance/i);
		}
	});

	it('says no test was run, and how to get one, when there is no usable p-value', () => {
		for (const p of [NaN, null, undefined, Infinity, -0.1, 1.5]) {
			const s = fitSentence({ ...base, p, untested: 'tick "Use fixed period" for a p-value' });
			expect(s.level).toBeNull();
			expect(s.text).toBe(
				'Best fit: period 24.0 h, peak about 15:00, average 18.0 °C, swing ±5.0 °C; not tested against chance (tick "Use fixed period" for a p-value).'
			);
		}
		expect(fitSentence({ ...base, p: NaN }).text).toMatch(/; not tested against chance\.$/);
	});

	it('calls a period daily only between 20 and 28 h, and never on a number x', () => {
		expect(fitSentence({ ...base, period: 20 }).text).toMatch(/^Clear daily rhythm/);
		expect(fitSentence({ ...base, period: 28 }).text).toMatch(/^Clear daily rhythm/);
		expect(fitSentence({ ...base, period: 19.9 }).text).toMatch(/^Clear rhythm: period 19\.9 h/);
		expect(fitSentence({ ...base, period: 12.4, p: 0.02 }).text).toMatch(
			/^A rhythm: period 12\.4 h/
		);
		expect(fitSentence({ ...base, period: 28.1 }).text).toMatch(/^Clear rhythm/);
		const num = fitSentence({ ...base, clock: false, xUnit: 'x units' }).text;
		expect(num).toMatch(
			/^Clear rhythm: period 24\.0 x units, peak about 15\.0 x units after x = 0,/
		);
		expect(isDaily(24, 'x units')).toBe(false);
	});

	it('gives the peak in hours after the start without a clock reference', () => {
		expect(fitSentence({ ...base, clock: false, acrophase: 5.31 }).text).toContain(
			'peak about 5.3 h after the start'
		);
	});

	it('rounds a clock time to the nearest 10 minutes and wraps past midnight', () => {
		expect(clockAbout(15.03)).toBe('15:00');
		expect(clockAbout(15.09)).toBe('15:10');
		expect(clockAbout(23.95)).toBe('00:00');
		expect(clockAbout(24.3)).toBe('00:20');
		expect(clockAbout(0)).toBe('00:00');
		expect(clockAbout(NaN)).toBe('');
	});

	it('reports a negative amplitude as a positive swing peaking half a period later', () => {
		const s = fitSentence({ ...base, amplitude: -5, acrophase: 3 });
		expect(s.text).toContain('peak about 15:00');
		expect(s.text).toContain('swing ±5.0 °C');
		expect(positiveSwing(-2, 20, 24)).toEqual({ amplitude: 2, acrophase: 8 });
		expect(positiveSwing(2, 20, 24)).toEqual({ amplitude: 2, acrophase: 20 });
		expect(positiveSwing(-2, NaN, 24)).toEqual({ amplitude: 2, acrophase: NaN });
	});

	it('leaves out what is missing, and returns null with nothing to say', () => {
		expect(fitSentence({ ...base, mesor: NaN }).text).not.toContain('average');
		expect(fitSentence({ ...base, acrophase: undefined }).text).not.toContain('peak');
		expect(fitSentence({ ...base, amplitude: 0 }).text).not.toContain('peak');
		expect(fitSentence({ ...base, period: Infinity }).text).not.toMatch(/period/);
		expect(fitSentence({ ...base, period: NaN, amplitude: NaN })).toBeNull();
		expect(fitSentence({ period: null, amplitude: undefined })).toBeNull();
	});

	it('takes units from the data, and none when the name has none', () => {
		expect(fitSentence({ ...base, yUnit: '%', mesor: 45.2, amplitude: 12.3 }).text).toContain(
			'average 45%, swing ±12%'
		);
		expect(fitSentence({ ...base, yUnit: 'counts', mesor: 120.4, amplitude: 80.2 }).text).toContain(
			'average 120 counts, swing ±80 counts'
		);
		expect(fitSentence({ ...base, yUnit: null }).text).toContain('average 18.0, swing ±5.0;');
		expect(unitFromName('Temperature (°C)')).toBe('°C');
		expect(unitFromName('Humidity (%)')).toBe('%');
		expect(unitFromName('Activity (counts)')).toBe('counts');
		expect(unitFromName('Temperature')).toBeNull();
		expect(unitFromName('')).toBeNull();
		expect(unitFromName(null)).toBeNull();
		expect(withUnit('5', '%')).toBe('5%');
	});

	it('shows the average and swing to 2 significant figures of the swing', () => {
		expect(decimalsFor(4.959)).toBe(1);
		expect(decimalsFor(0.034)).toBe(3);
		expect(decimalsFor(250)).toBe(0);
		expect(fitSentence({ ...base, yUnit: null, mesor: 0.5123, amplitude: 0.0342 }).text).toContain(
			'average 0.512, swing ±0.034'
		);
		expect(fitSentence({ ...base, yUnit: null, mesor: 1203.4, amplitude: 251 }).text).toContain(
			'average 1203, swing ±251'
		);
	});

	it('marks the glossary words', () => {
		const terms = fitSentence(base)
			.segments.filter((s) => s.term)
			.map((s) => `${s.text}=${s.term}`);
		expect(terms).toEqual([
			'period=period',
			'peak=acrophase',
			'average=mesor',
			'swing=amplitude',
			'p=p-value'
		]);
		for (const s of fitSentence(base).segments)
			if (s.term) expect(glossaryEntry(s.term)).toBeTruthy();
	});

	it('uses no em-dashes', () => {
		expect(fitSentence(base).text).not.toContain(EM_DASH);
	});
});

describe('spectrum, correlogram and NPCRA sentences', () => {
	it('words a periodogram peak, with the red-noise caution', () => {
		expect(spectrumSentence({ period: 24, p: 1e-12 }).text).toBe(
			'Clear daily rhythm: strongest period 24.0 h; very unlikely without a real rhythm (p < 0.001).'
		);
		expect(spectrumSentence({ period: 24, p: 1e-12, pRed: 0.2 }).text).toBe(
			'Clear daily rhythm: strongest period 24.0 h; very unlikely without a real rhythm (p < 0.001); but it does not stand out from slowly drifting (red) noise at that period (p = 0.2).'
		);
		expect(spectrumSentence({ period: 24, p: 1e-12, pRed: 0.01 }).text).not.toContain('red');
		expect(spectrumSentence({ period: 24, p: 0.4, pRed: 0.9 }).text).not.toContain('red');
		expect(
			spectrumSentence({
				period: 24,
				p: NaN,
				untested: 'Enright gives no p-value; Lomb-Scargle does'
			}).text
		).toBe(
			'Strongest rhythm: period 24.0 h; not tested against chance (Enright gives no p-value; Lomb-Scargle does).'
		);
		expect(spectrumSentence({ period: NaN, p: 0.01 })).toBeNull();
	});

	it('words a correlogram peak without a p-value', () => {
		expect(correlogramSentence({ lag: 23.96 }).text).toBe(
			"Repeating pattern: about every 24.0 h (the correlogram's first clear peak); this method gives no p-value."
		);
		expect(correlogramSentence({ lag: NaN })).toBeNull();
	});

	it('words the rest-activity measures', () => {
		expect(
			npcraSentence({ M10onset: 7.98, L5onset: 1.02, IS: 0.623, IV: 0.8, RA: 0.851, clock: true })
				.text
		).toBe(
			'Most active 10 h start about 08:00, least active 5 h start about 01:00; day-to-day regularity (IS) 0.62, fragmentation (IV) 0.80, rest-activity contrast (RA) 0.85.'
		);
		expect(npcraSentence({ IS: NaN, IV: undefined })).toBeNull();
		expect(npcraSentence({ M10onset: 6.5, mWindow: 8, clock: false }).text).toBe(
			'Most active 8 h start about 6.5 h after the start.'
		);
	});
});

describe('nodeResultSummary', () => {
	const ctx = { seriesNames: ['Temperature (°C)'], xType: 'time', hasX: true, hasY: true };
	const cosArgs = { useFixedPeriod: true, phaseReference: 'clock' };
	const cos = {
		period: [24],
		mesor: [18.01],
		amplitude: [4.959],
		acrophase: [15.03],
		pvalue: [0],
		perm_pvalue: [NaN]
	};

	it('says which nodes have a summary', () => {
		expect(hasResultSummary('Cosinor', {})).toBe(true);
		expect(hasResultSummary('NonparametricRA', {})).toBe(true);
		expect(hasResultSummary('FitFunction', {})).toBe(true);
		expect(hasResultSummary('FitFunction', { model: 'rectangular' })).toBe(false);
		expect(hasResultSummary('RhythmicityAnalysis', { analysis: 'periodogram' })).toBe(true);
		expect(hasResultSummary('GroupComparison', {})).toBe(false);
		expect(nodeResultSummary('GroupComparison', {}, {}, ctx)).toBeNull();
	});

	it('reads one series of a Cosinor', () => {
		const s = nodeResultSummary('Cosinor', cosArgs, cos, ctx);
		expect(s.message).toBeNull();
		expect(s.lines).toHaveLength(1);
		expect(s.lines[0].name).toBeNull();
		expect(s.lines[0].text).toBe(
			'Clear daily rhythm: period 24.0 h, peak about 15:00, average 18.0 °C, swing ±5.0 °C; very unlikely without a real rhythm (p < 0.001).'
		);
	});

	it('prefers the permutation p when that test ran', () => {
		const s = nodeResultSummary('Cosinor', cosArgs, { ...cos, perm_pvalue: [0.2] }, ctx);
		expect(s.lines[0].text).toMatch(/^No clear rhythm: .*\(p = 0\.2\)/);
	});

	it('explains a free-period cosinor without a test', () => {
		const s = nodeResultSummary(
			'Cosinor',
			{ useFixedPeriod: false, phaseReference: 'clock' },
			{ ...cos, pvalue: [NaN] },
			ctx
		);
		expect(s.lines[0].text).toMatch(
			/^Best fit: .*; not tested against chance \(tick "Use fixed period" for a p-value\)\.$/
		);
	});

	it('asks for columns when an input is not wired', () => {
		expect(nodeResultSummary('Cosinor', cosArgs, cos, { ...ctx, hasX: false }).message).toBe(
			CONNECT_TEXT
		);
		expect(
			nodeResultSummary('Cosinor', cosArgs, {}, { ...ctx, hasY: false, seriesNames: [] }).message
		).toBe(CONNECT_TEXT);
	});

	it('explains missing values instead of showing dashes', () => {
		const nan = { period: [NaN], mesor: [NaN], amplitude: [NaN], acrophase: [NaN], pvalue: [NaN] };
		expect(nodeResultSummary('Cosinor', cosArgs, nan, ctx).message).toBe(NO_DATA_TEXT);
		expect(nodeResultSummary('Cosinor', cosArgs, {}, ctx).message).toBe(NO_DATA_TEXT);
		expect(nodeResultSummary('Cosinor', cosArgs, nan, { ...ctx, hasWarnings: true }).message).toBe(
			SEE_NOTE_TEXT
		);
	});

	it('gives one line per series, capped at three, then says how many more', () => {
		const names = ['Hive 1 (°C)', 'Hive 2 (°C)', 'Hive 3 (°C)', 'Hive 4 (°C)', 'Hive 5 (°C)'];
		const m = {
			period: [24, 24, NaN, 24, 24],
			mesor: [18, 19, NaN, 20, 21],
			amplitude: [5, 4, NaN, 3, 2],
			acrophase: [15, 14, NaN, 13, 12],
			pvalue: [0, 0.02, NaN, 0, 0]
		};
		const s = nodeResultSummary('Cosinor', cosArgs, m, { ...ctx, seriesNames: names });
		expect(s.lines.map((l) => l.name)).toEqual(['Hive 1 (°C)', 'Hive 2 (°C)', 'Hive 3 (°C)']);
		expect(s.lines[0].text).toMatch(/^Hive 1 \(°C\): Clear daily rhythm/);
		expect(s.lines[1].text).toMatch(/^Hive 2 \(°C\): A daily rhythm/);
		expect(s.lines[2].text).toBe(`Hive 3 (°C): ${NO_DATA_TEXT}`);
		expect(s.more).toBe(2);
	});

	it('words x units for a number x', () => {
		const s = nodeResultSummary('Cosinor', { useFixedPeriod: true }, cos, {
			...ctx,
			xType: 'number'
		});
		expect(s.lines[0].text).toMatch(
			/^Clear rhythm: period 24\.0 x units, peak about 15\.0 x units after x = 0/
		);
	});

	it('reads Rhythmicity stat ports, and says when no peak was found', () => {
		const args = {
			analysis: 'periodogram',
			pgMethod: 'Lomb-Scargle',
			periodMin: 20,
			periodMax: 28
		};
		const s = nodeResultSummary(
			'RhythmicityAnalysis',
			args,
			{ stat_peak_period: [24], stat_peak_pvalue: [0], stat_threshold_power: [0.1] },
			ctx
		);
		expect(s.lines[0].text).toMatch(/^Clear daily rhythm: strongest period 24\.0 h/);
		const none = nodeResultSummary(
			'RhythmicityAnalysis',
			args,
			{ stat_peak_period: [NaN], stat_peak_pvalue: [NaN], stat_threshold_power: [0.1] },
			ctx
		);
		expect(none.lines[0].text).toBe('No clear peak between 20 and 28 h.');
		const fft = nodeResultSummary(
			'RhythmicityAnalysis',
			{ analysis: 'fft' },
			{ stat_peak_period: [23.8], stat_fisher_period: [24], stat_fisher_p: [0.004] },
			ctx
		);
		expect(fft.lines[0].text).toMatch(/^Clear daily rhythm: strongest period 24\.0 h; unlikely/);
		const acf = nodeResultSummary(
			'RhythmicityAnalysis',
			{ analysis: 'correlogram' },
			{ stat_peak_lag: [NaN], stat_peak_correlation: [NaN], stat_rhythmicity_index: [0.1] },
			ctx
		);
		expect(acf.lines[0].text).toBe('No repeating pattern found in the lags checked.');
	});

	it('reads the NPCRA ports', () => {
		const s = nodeResultSummary(
			'NonparametricRA',
			{ phaseReference: 'clock', mWindow: 10, lWindow: 5 },
			{ M10onset: [8], L5onset: [1], IS: [0.6], IV: [0.8], RA: [0.9] },
			ctx
		);
		expect(s.lines[0].text).toMatch(/^Most active 10 h start about 08:00/);
	});
});

describe('helpers', () => {
	it('formats p for the sentence', () => {
		expect(pText(0)).toBe('< 0.001');
		expect(pText(0.0041234)).toBe('= 0.0041');
		expect(pText(0.0499)).toBe('= 0.0499');
		expect(pText(0.00999)).toBe('= 0.00999');
		expect(evidenceLevel(0.009)).toBe('strong');
		expect(evidenceLevel(0.049)).toBe('some');
		expect(evidenceLevel(0.05)).toBe('none');
		expect(evidenceLevel(NaN)).toBeNull();
	});
});
