// The threshold-crossing and N-of-M onset rules (onsetUnwrap.js detectMarkers), beside the
// template match. The worked example is the analysis book's (Ch 5, section "Onset and
// offset detection", chapters/ch05-exploratory-visualisation.tex): twelve 10-minute bins,
// a threshold of 10 counts; the threshold rule puts the onset at the start of bin 4, the
// 4-of-6 rule at the start of bin 8, 40 minutes later because of one isolated burst.
import { describe, it, expect } from 'vitest';
import { linearRegression } from '$lib/components/plotbits/helpers/wrangleData';
import {
	detectMarkers,
	matchTemplateMarkers,
	markerAbsoluteTimes,
	unwrapOnsets,
	DETECTION_DEFAULTS
} from './onsetUnwrap.js';

const BOOK_COUNTS = [0, 2, 0, 31, 1, 0, 3, 28, 35, 40, 22, 38];
const BIN = 1 / 6; // ten minutes, in hours

/** The book's table as one actogram row (bin k starts at k * 10 min). */
function bookRow(counts = BOOK_COUNTS) {
	return {
		xByPeriod: { 0: counts.map((_, k) => k * BIN) },
		yByPeriod: { 0: [...counts] }
	};
}

const valueRule = (detection, extra = {}) => ({
	periodHrs: 24,
	binSize: BIN,
	type: 'onset',
	detection,
	thresholdMode: 'value',
	thresholdValue: 10,
	...extra
});

describe('the book worked example (Ch 5, onset detection)', () => {
	it('threshold rule: the onset is at the start of bin 4', () => {
		const { xByPeriod, yByPeriod } = bookRow();
		const { hours, times } = detectMarkers(xByPeriod, yByPeriod, valueRule('threshold'));
		expect(times[0]).toBeCloseTo(3 * BIN, 12);
		expect(hours[0]).toBeCloseTo(3 * BIN, 12);
	});

	it('4-of-6 rule: the onset is at the start of bin 8 (the window cut short by the record end still passes)', () => {
		const { xByPeriod, yByPeriod } = bookRow();
		const { times } = detectMarkers(
			xByPeriod,
			yByPeriod,
			valueRule('nofm', { minActiveBins: 4, windowBins: 6 })
		);
		expect(times[0]).toBeCloseTo(7 * BIN, 12);
	});

	it('the two rules differ by four bins, 40 minutes', () => {
		const { xByPeriod, yByPeriod } = bookRow();
		const a = detectMarkers(xByPeriod, yByPeriod, valueRule('threshold')).times[0];
		const b = detectMarkers(
			xByPeriod,
			yByPeriod,
			valueRule('nofm', { minActiveBins: 4, windowBins: 6 })
		).times[0];
		expect((b - a) * 60).toBeCloseTo(40, 9);
	});

	it('the threshold is exceeded, not met: a bin equal to it is not active', () => {
		const counts = [0, 0, 10, 10, 11, 0];
		const { xByPeriod, yByPeriod } = bookRow(counts);
		expect(detectMarkers(xByPeriod, yByPeriod, valueRule('threshold')).times[0]).toBeCloseTo(
			4 * BIN,
			12
		);
	});

	it('an N-of-M window that runs out before N bins fails', () => {
		// 4-of-6 at bin 9 of 10: only two bins remain, both active.
		const counts = [0, 0, 0, 0, 0, 0, 0, 0, 30, 30];
		const { xByPeriod, yByPeriod } = bookRow(counts);
		const out = detectMarkers(
			xByPeriod,
			yByPeriod,
			valueRule('nofm', { minActiveBins: 4, windowBins: 6 })
		);
		expect(out.times[0]).toBeNaN();
		expect(out.hours[0]).toBeNaN();
	});
});

describe('crossings, offsets and the row stream', () => {
	it('activity already running at the start of the record is not an onset (no crossing seen)', () => {
		const counts = [30, 30, 0, 0, 0, 25, 25];
		const { xByPeriod, yByPeriod } = bookRow(counts);
		expect(detectMarkers(xByPeriod, yByPeriod, valueRule('threshold')).times[0]).toBeCloseTo(
			5 * BIN,
			12
		);
	});

	it('activity carried over from the row before is not an onset; a rise at the row start after a quiet row end is', () => {
		const P = 1; // six 10-minute bins a row
		const x = (r) => [0, 1, 2, 3, 4, 5].map((k) => r * P + k * BIN);
		const xByPeriod = { 0: x(0), 1: x(1) };
		// Row 0 ends active, row 1 carries on, then rests, then rises again.
		const rising = { 0: [0, 0, 0, 0, 30, 30], 1: [30, 0, 0, 0, 30, 30] };
		const out = detectMarkers(xByPeriod, rising, { ...valueRule('threshold'), periodHrs: P });
		expect(out.times[0]).toBeCloseTo(4 * BIN, 12);
		expect(out.times[1]).toBeCloseTo(P + 4 * BIN, 12);
		// Row 0 ends quiet and row 1 starts active: the rise IS at row 1's start.
		const quietEnd = { 0: [0, 30, 30, 0, 0, 0], 1: [30, 30, 0, 0, 0, 0] };
		const out2 = detectMarkers(xByPeriod, quietEnd, { ...valueRule('threshold'), periodHrs: P });
		expect(out2.times[0]).toBeCloseTo(1 * BIN, 12);
		expect(out2.times[1]).toBeCloseTo(P, 12);
		expect(out2.hours[1]).toBeCloseTo(0, 12);
	});

	it('an N-of-M window runs on into the next row', () => {
		const P = 1;
		const x = (r) => [0, 1, 2, 3, 4, 5].map((k) => r * P + k * BIN);
		const xByPeriod = { 0: x(0), 1: x(1) };
		const yByPeriod = { 0: [0, 0, 0, 0, 0, 30], 1: [30, 30, 30, 0, 0, 0] };
		const out = detectMarkers(xByPeriod, yByPeriod, {
			...valueRule('nofm', { minActiveBins: 4, windowBins: 6 }),
			periodHrs: P
		});
		expect(out.times[0]).toBeCloseTo(5 * BIN, 12);
	});

	it('offsets mirror onsets: the first quiet bin after the last activity that persisted', () => {
		// Reading the book's counts backwards turns its onsets into offsets.
		const counts = [...BOOK_COUNTS].reverse(); // [38,22,40,35,28,3,0,1,31,0,2,0]
		const { xByPeriod, yByPeriod } = bookRow(counts);
		const thr = detectMarkers(xByPeriod, yByPeriod, { ...valueRule('threshold'), type: 'offset' });
		// Last active bin with a quiet bin after it: index 8 (31), so the offset is bin 9's start.
		expect(thr.times[0]).toBeCloseTo(9 * BIN, 12);
		const nm = detectMarkers(xByPeriod, yByPeriod, {
			...valueRule('nofm', { minActiveBins: 4, windowBins: 6 }),
			type: 'offset'
		});
		// Index 8's six-bin window, 3..8 (35,28,3,0,1,31), holds 3 active bins: fails; index 4
		// (28) has 0..4 all active (window cut short by the record start): offset at index 5.
		expect(nm.times[0]).toBeCloseTo(5 * BIN, 12);
	});

	it('missing values are neither active nor a quiet bin to cross from', () => {
		const counts = [0, NaN, 30, 30, 0, 30];
		const { xByPeriod, yByPeriod } = bookRow(counts);
		expect(detectMarkers(xByPeriod, yByPeriod, valueRule('threshold')).times[0]).toBeCloseTo(
			5 * BIN,
			12
		);
	});

	it('a null (blank) bin is missing too, not a quiet bin (isNaN(null) is false)', () => {
		const counts = [0, null, 30, 30, 0, 30];
		const { xByPeriod, yByPeriod } = bookRow(counts);
		expect(detectMarkers(xByPeriod, yByPeriod, valueRule('threshold')).times[0]).toBeCloseTo(
			5 * BIN,
			12
		);
	});

	it('a gap left by dropped blank bins is not a quiet bin, and does not join the bins either side', () => {
		// Bins 0 to 11; bins 2 and 3 are dropped (blank). Bin 4 follows the gap, not bin 1.
		const counts = [0, 0, null, null, 30, 30, 0, 30, 30, 30, 30, 0];
		const keep = counts.map((_, k) => k).filter((k) => counts[k] !== null);
		const xByPeriod = { 0: keep.map((k) => k * BIN) };
		const yByPeriod = { 0: keep.map((k) => counts[k]) };
		expect(detectMarkers(xByPeriod, yByPeriod, valueRule('threshold')).times[0]).toBeCloseTo(
			7 * BIN,
			12
		);
		// Offsets: the last fall is bin 10 to 11, so the marker goes on bin 11.
		const off = detectMarkers(xByPeriod, yByPeriod, valueRule('threshold', { type: 'offset' }));
		expect(off.times[0]).toBeCloseTo(11 * BIN, 12);
		// N of M: bins 4 to 7 hold 3 of 4 active, so bin 4 would pass if the gap counted as
		// quiet; it does not, and the first crossing that holds is bin 7 (7 to 10 all active).
		const nofm = detectMarkers(
			xByPeriod,
			yByPeriod,
			valueRule('nofm', { minActiveBins: 3, windowBins: 4 })
		);
		expect(nofm.times[0]).toBeCloseTo(7 * BIN, 12);
	});

	it('rows without data, and rows with nothing above the threshold, have no marker', () => {
		const xByPeriod = { 0: [0, 0.5], 2: [48, 48.5] };
		const yByPeriod = { 0: [0, 30], 2: [0, 0] };
		const out = detectMarkers(xByPeriod, yByPeriod, { ...valueRule('threshold'), binSize: 0.5 });
		expect(out.times).toHaveLength(3);
		expect(out.times[0]).toBeCloseTo(0.5, 12);
		expect(out.times[1]).toBeNaN();
		expect(out.times[2]).toBeNaN();
	});
});

describe('the percentile threshold (the template default) also drives the new rules', () => {
	it('centile mode: active = above the % percentile of the non-zero activity in this row and the next', () => {
		// Non-zero values 2, 31, 1, 3, 28, 35, 40, 22, 38; the 50th percentile (nearest rank,
		// 5th of 9) is 28, so bins above it are 4 (31), 9, 10, 12. The first crossing is bin 4.
		const { xByPeriod, yByPeriod } = bookRow();
		const opts = { periodHrs: 24, binSize: BIN, type: 'onset', centile: 50 };
		expect(
			detectMarkers(xByPeriod, yByPeriod, { ...opts, detection: 'threshold' }).times[0]
		).toBeCloseTo(3 * BIN, 12);
		// 3-of-4: bin 4 has (31,1,0,3) = 1 active; bin 9 has (35,40,22,38) = 3 active: bin 9.
		expect(
			detectMarkers(xByPeriod, yByPeriod, {
				...opts,
				detection: 'nofm',
				minActiveBins: 3,
				windowBins: 4
			}).times[0]
		).toBeCloseTo(8 * BIN, 12);
	});

	it('an all-zero row has no threshold and so no marker', () => {
		const { xByPeriod, yByPeriod } = bookRow([0, 0, 0, 0]);
		const out = detectMarkers(xByPeriod, yByPeriod, {
			periodHrs: 24,
			binSize: BIN,
			type: 'onset',
			centile: 50,
			detection: 'threshold'
		});
		expect(out.times[0]).toBeNaN();
	});
});

describe('detectMarkers dispatch and defaults', () => {
	it('defaults: template matching, 3 h / 3 h, 50%, percentile scoring, 4 of 6 bins', () => {
		expect(DETECTION_DEFAULTS).toEqual({
			detection: 'template',
			templateHrsBefore: 3,
			templateHrsAfter: 3,
			centileThreshold: 50,
			thresholdMode: 'centile',
			thresholdValue: 0,
			minActiveBins: 4,
			windowBins: 6
		});
	});

	it('template is the default and gives exactly matchTemplateMarkers', () => {
		const P = 24;
		const xByPeriod = {};
		const yByPeriod = {};
		for (let t = 0; t < 4 * P; t += 0.25) {
			const r = Math.floor(t / P);
			const active = (t - 20 + 48) % 24 < 10;
			(xByPeriod[r] ||= []).push(t);
			(yByPeriod[r] ||= []).push(active ? 10 : 1);
		}
		const opts = {
			periodHrs: P,
			binSize: 0.25,
			hrsBefore: 3,
			hrsAfter: 3,
			centile: 50,
			type: 'onset'
		};
		expect(detectMarkers(xByPeriod, yByPeriod, opts)).toEqual(
			matchTemplateMarkers(xByPeriod, yByPeriod, opts)
		);
		expect(detectMarkers(xByPeriod, yByPeriod, { ...opts, detection: 'template' })).toEqual(
			matchTemplateMarkers(xByPeriod, yByPeriod, opts)
		);
	});

	it('template matching can score against a count threshold too', () => {
		// 1/10 data with a count threshold of 5: the same onsets as the 50% percentile.
		const P = 24;
		const xByPeriod = {};
		const yByPeriod = {};
		for (let t = 0; t < 3 * P; t += 0.25) {
			const r = Math.floor(t / P);
			(xByPeriod[r] ||= []).push(t);
			(yByPeriod[r] ||= []).push((t - 20 + 48) % 24 < 10 ? 10 : 1);
		}
		const base = { periodHrs: P, binSize: 0.25, hrsBefore: 3, hrsAfter: 3, type: 'onset' };
		const byValue = detectMarkers(xByPeriod, yByPeriod, {
			...base,
			thresholdMode: 'value',
			thresholdValue: 5
		});
		expect(byValue.times.slice(0, 2)).toEqual([20, 44]);
	});

	it('N and M are whole bins, N at least 1 and at most M', () => {
		const { xByPeriod, yByPeriod } = bookRow();
		// N > M behaves as M of M; N = 0 as 1 of M.
		const a = detectMarkers(
			xByPeriod,
			yByPeriod,
			valueRule('nofm', { minActiveBins: 9, windowBins: 3 })
		);
		const b = detectMarkers(
			xByPeriod,
			yByPeriod,
			valueRule('nofm', { minActiveBins: 3, windowBins: 3 })
		);
		expect(a).toEqual(b);
		const c = detectMarkers(
			xByPeriod,
			yByPeriod,
			valueRule('nofm', { minActiveBins: 0, windowBins: 1 })
		);
		expect(c).toEqual(detectMarkers(xByPeriod, yByPeriod, valueRule('threshold')));
	});
});

describe('a free-running record through the new rules', () => {
	it('clean 24.5 h onsets give tau 24.5 by threshold and by N-of-M', () => {
		const P = 24;
		const tau = 24.5;
		const xByPeriod = {};
		const yByPeriod = {};
		for (let t = 0; t < 10 * P; t += 0.25) {
			const r = Math.floor(t / P);
			let active = false;
			for (let k = -1; k < 12; k++) {
				const o = 6 + k * tau;
				if (t >= o && t - o < 10) active = true;
			}
			(xByPeriod[r] ||= []).push(t);
			(yByPeriod[r] ||= []).push(active ? 20 : 0);
		}
		for (const detection of ['threshold', 'nofm']) {
			const { hours, times } = detectMarkers(xByPeriod, yByPeriod, {
				periodHrs: P,
				binSize: 0.25,
				type: 'onset',
				detection,
				centile: 50
			});
			const u = unwrapOnsets(markerAbsoluteTimes(hours, P, times), { periodHrs: P });
			expect(linearRegression(u.xs, u.ys).slope).toBeCloseTo(tau, 6);
		}
	});
});
