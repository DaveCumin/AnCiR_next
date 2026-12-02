import { describe, it, expect } from 'vitest';
import {
	markNonWear,
	nonWearEpochCounts,
	irregularSteps,
	dayRange,
	dayIndexKeys,
	nonWearPerDay,
	nonWearEpoch,
	nonWearOutKeys
} from './nonwear.js';

// One-minute epochs: t = 0, 1, 2, ... minutes.
const minutesOf = (n, step = 1) => Array.from({ length: n }, (_, i) => i * step);
const rule = (o = {}) => ({
	threshold: 0,
	minRunMinutes: 3,
	spikeMinutes: 0,
	spikeWindowMinutes: 0,
	...o
});
// Indices marked non-wear, as [start, end] runs.
const runsOf = (r) => r.runs.map((x) => [x.start, x.end]);

describe('nonWearEpochCounts', () => {
	it('converts minutes to whole epochs (run up, spike down, window up)', () => {
		expect(
			nonWearEpochCounts({ minRunMinutes: 60, spikeMinutes: 2, spikeWindowMinutes: 30 }, 10)
		).toEqual({ minEpochs: 6, spikeEpochs: 0, windowEpochs: 3 });
		expect(
			nonWearEpochCounts({ minRunMinutes: 65, spikeMinutes: 25, spikeWindowMinutes: 31 }, 10)
		).toEqual({ minEpochs: 7, spikeEpochs: 2, windowEpochs: 4 });
	});
	it('needs at least one epoch for a run', () => {
		expect(nonWearEpochCounts({ minRunMinutes: 0 }, 1).minEpochs).toBe(1);
		expect(nonWearEpochCounts({ minRunMinutes: 30 }, 60).minEpochs).toBe(1);
	});
	it('keeps an exact ratio exact (60 / 10 is 6, not 7)', () => {
		expect(nonWearEpochCounts({ minRunMinutes: 0.3 }, 0.1).minEpochs).toBe(3);
	});
});

describe('markNonWear: run boundaries', () => {
	it('marks a run of exactly the minimum length, and not one epoch less', () => {
		//        0  1  2  3  4  5  6  7  8  9
		const y = [5, 0, 0, 0, 5, 0, 0, 5, 0, 0];
		const r = markNonWear(minutesOf(10), y, rule(), 1);
		expect(runsOf(r)).toEqual([[1, 3]]);
		expect(r.wear).toEqual([1, 0, 0, 0, 1, 1, 1, 1, 1, 1]);
		expect(r.clean).toEqual([5, null, null, null, 5, 0, 0, 5, 0, 0]);
		expect(r.dataEpochs).toBe(10);
		expect(r.nonwearEpochs).toBe(3);
	});

	it('marks runs at the very start and end of the record', () => {
		const y = [0, 0, 0, 7, 0, 0, 0];
		const r = markNonWear(minutesOf(7), y, rule(), 1);
		expect(runsOf(r)).toEqual([
			[0, 2],
			[4, 6]
		]);
	});

	it('counts values at or below the threshold as low, and above it as worn', () => {
		const y = [3, 2, 2, 2, 2.5, 2];
		const r = markNonWear(minutesOf(6), y, rule({ threshold: 2 }), 1);
		expect(runsOf(r)).toEqual([[1, 3]]);
		expect(r.wear).toEqual([1, 0, 0, 0, 1, 1]);
	});
});

describe('markNonWear: spike tolerance', () => {
	//          0  1  2  3  4  5  6  7  8
	const y = [0, 0, 0, 9, 0, 0, 0, 0, 5];
	it('without tolerance a spike splits the run', () => {
		const r = markNonWear(minutesOf(9), y, rule({ minRunMinutes: 6 }), 1);
		expect(runsOf(r)).toEqual([]);
	});
	it('a spike up to the tolerance is bridged and counted inside the run', () => {
		const r = markNonWear(minutesOf(9), y, rule({ minRunMinutes: 6, spikeMinutes: 1 }), 1);
		expect(runsOf(r)).toEqual([[0, 7]]);
		expect(r.wear[3]).toBe(0);
		expect(r.clean[3]).toBe(null);
	});
	it('a spike longer than the tolerance is not bridged', () => {
		const y2 = [0, 0, 0, 9, 9, 0, 0, 0, 0];
		const r = markNonWear(minutesOf(9), y2, rule({ minRunMinutes: 6, spikeMinutes: 1 }), 1);
		expect(runsOf(r)).toEqual([]);
		const r2 = markNonWear(minutesOf(9), y2, rule({ minRunMinutes: 6, spikeMinutes: 2 }), 1);
		expect(runsOf(r2)).toEqual([[0, 8]]);
	});
	it('the window needs enough low time on BOTH sides of the spike', () => {
		// 3 low before, 4 low after: window 3 bridges, window 4 does not.
		const ok = markNonWear(
			minutesOf(9),
			y,
			rule({ minRunMinutes: 6, spikeMinutes: 1, spikeWindowMinutes: 3 }),
			1
		);
		expect(runsOf(ok)).toEqual([[0, 7]]);
		const no = markNonWear(
			minutesOf(9),
			y,
			rule({ minRunMinutes: 6, spikeMinutes: 1, spikeWindowMinutes: 4 }),
			1
		);
		// Not bridged: the 4 low samples after the spike are then too short on their own.
		expect(runsOf(no)).toEqual([]);
	});
	it('a run never starts or ends on a spike', () => {
		const y3 = [9, 0, 0, 0, 9];
		const r = markNonWear(minutesOf(5), y3, rule({ spikeMinutes: 1 }), 1);
		expect(runsOf(r)).toEqual([[1, 3]]);
		expect(r.wear).toEqual([1, 0, 0, 0, 1]);
	});
	it('several spikes chain into one run', () => {
		const y4 = [0, 0, 8, 0, 0, 8, 0, 0];
		const r = markNonWear(minutesOf(8), y4, rule({ minRunMinutes: 8, spikeMinutes: 1 }), 1);
		expect(runsOf(r)).toEqual([[0, 7]]);
	});
});

describe('markNonWear: missing values and gaps', () => {
	it('a missing value breaks a run, stays missing and is not counted', () => {
		const y = [0, 0, null, 0, 0, 0, '', 4];
		const r = markNonWear(minutesOf(8), y, rule(), 1);
		expect(runsOf(r)).toEqual([[3, 5]]);
		expect(r.wear).toEqual([1, 1, null, 0, 0, 0, null, 1]);
		expect(r.clean).toEqual([0, 0, null, null, null, null, null, 4]);
		expect(r.dataEpochs).toBe(6);
		expect(r.nonwearEpochs).toBe(3);
	});
	it('a missing value is never bridged as a spike', () => {
		const y = [0, 0, 0, null, 0, 0, 0];
		const r = markNonWear(minutesOf(7), y, rule({ minRunMinutes: 7, spikeMinutes: 1 }), 1);
		expect(runsOf(r)).toEqual([]);
	});
	it('a time step longer than 1.5 epochs breaks a run (rows absent from the file)', () => {
		const t = [0, 1, 2, 5, 6, 7];
		const y = [0, 0, 0, 0, 0, 0];
		const r = markNonWear(t, y, rule({ minRunMinutes: 4 }), 1);
		expect(runsOf(r)).toEqual([]);
		// a step of exactly 1.5 epochs does not
		const r2 = markNonWear([0, 1, 2, 3.5, 4.5], [0, 0, 0, 0, 0], rule({ minRunMinutes: 5 }), 1);
		expect(runsOf(r2)).toEqual([[0, 4]]);
	});
	it('a row with no time is left as it is and not judged', () => {
		const t = [0, 1, null, 3, 4, 5];
		const y = [0, 0, 0, 0, 0, 0];
		const r = markNonWear(t, y, rule(), 1);
		expect(runsOf(r)).toEqual([[3, 5]]);
		expect(r.clean[2]).toBe(0);
		expect(r.wear[2]).toBe(null);
	});
	it('a backwards time step breaks a run', () => {
		const r = markNonWear([0, 1, 2, 1, 2, 3], [0, 0, 0, 0, 0, 0], rule({ minRunMinutes: 4 }), 1);
		expect(runsOf(r)).toEqual([]);
	});
});

describe('irregular sampling', () => {
	it('uses the median interval as the epoch and counts the odd steps', () => {
		const t = [0, 10, 20, 30, 45, 55, 65];
		expect(nonWearEpoch(t)).toBe(10);
		expect(irregularSteps(t, 10)).toEqual({ irregular: 1, steps: 6 });
		expect(irregularSteps(minutesOf(5, 10), 10)).toEqual({ irregular: 0, steps: 4 });
	});
	it('counts every sample as one epoch for durations', () => {
		// 10-minute epoch; six low samples span 60 minutes of record.
		const t = minutesOf(8, 10);
		const y = [3, 0, 0, 0, 0, 0, 0, 3];
		const r = markNonWear(t, y, rule({ minRunMinutes: 60 }), 10);
		expect(runsOf(r)).toEqual([[1, 6]]);
		const r2 = markNonWear(t, y, rule({ minRunMinutes: 61 }), 10);
		expect(runsOf(r2)).toEqual([]);
	});
});

describe('per day', () => {
	it('counts days of 24 h from the day origin, or from the first time without one', () => {
		expect(dayIndexKeys([3.5, null, 11.9, 12, 35.9, 36], 12 - 24)).toEqual({
			keys: [0, null, 0, 1, 1, 2],
			origin: -12
		});
		expect(dayIndexKeys([5, 28.9999, 29, 53], null)).toEqual({ keys: [0, 0, 1, 2], origin: 5 });
		// An exact boundary reached through floating point lands on its day.
		expect(dayIndexKeys([0, (0.7 + 0.1) * 30], 0).keys).toEqual([0, 1]);
		expect(dayIndexKeys([null, NaN], 0)).toEqual({ keys: [null, null], origin: 0 });
		expect(dayIndexKeys([null], null)).toEqual({ keys: [null], origin: null });
	});
	it('fills every day from first to last, including a day with no rows', () => {
		expect(dayRange([2, null, 2, 4], (d) => d + 1)).toEqual([2, 3, 4]);
		expect(dayRange([null], (d) => d + 1)).toEqual([]);
	});
	it('reports hours of data, worn, non-wear and percent worn', () => {
		// 30-minute epochs, day keys 0,0,0,0,1,1 then a day 2 with only a missing value.
		const days = [0, 1, 2];
		const keys = [0, 0, 0, 0, 1, 1, 2];
		const wear = [1, 0, 0, 1, 1, 1, null];
		const d = nonWearPerDay(days, keys, wear, 30);
		expect(d.dataH).toEqual([2, 1, 0]);
		expect(d.wornH).toEqual([1, 1, 0]);
		expect(d.offH).toEqual([1, 0, 0]);
		expect(d.pctWorn).toEqual([50, 100, null]);
	});
});

describe('output keys', () => {
	it('lists the day column and six columns per y', () => {
		expect(nonWearOutKeys([4, 7])).toEqual([
			'nwday',
			'nwclean_4',
			'nwclean_7',
			'nwwear_4',
			'nwwear_7',
			'nwdata_4',
			'nwdata_7',
			'nwworn_4',
			'nwworn_7',
			'nwoff_4',
			'nwoff_7',
			'nwpct_4',
			'nwpct_7'
		]);
	});
});
