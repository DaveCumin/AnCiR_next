import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockColumns = {};
vi.mock('$lib/core/core.svelte', () => ({
	core: { rawData: new Map(), tableProcesses: [], storedValues: {} }
}));
vi.mock('$lib/core/Column.svelte', () => ({
	getColumnById: (id) => mockColumns[id],
	Column: class {}
}));
vi.mock('$lib/components/inputs/ColumnSelector.svelte', () => ({ default: {} }));
vi.mock('$lib/components/inputs/AttributeSelect.svelte', () => ({ default: {} }));

import { crossingdata } from './Crossing.svelte';
import { core } from '$lib/core/core.svelte';

beforeEach(() => {
	Object.keys(mockColumns).forEach((k) => delete mockColumns[k]);
	core.rawData.clear();
});

const col = (data) => ({ type: 'number', getData: () => data });
const outCol = () => ({ type: 'number', data: -1 });

/** Build minimal args: one y series (id 1), optional x (id 0), one rule group. */
function args(overrides = {}) {
	mockColumns[90] = outCol();
	mockColumns[91] = outCol();
	mockColumns[92] = outCol();
	return {
		xIN: -1,
		yIN: [1],
		thresholdIN: [],
		groups: [[{ target: 1, isOperator: '<', source: -1, value: 10 }]],
		persistence: 0,
		out: { breach: 90, crossing: 91, count: 92 },
		...overrides
	};
}

describe('crossingdata — validity', () => {
	it('is invalid with no condition groups', () => {
		mockColumns[1] = col([1, 2, 3]);
		expect(crossingdata(args({ groups: [] }))[1]).toBe(false);
	});

	it('is invalid when a condition targets an unwired series', () => {
		mockColumns[1] = col([1, 2, 3]);
		mockColumns[5] = col([1, 2, 3]);
		expect(
			crossingdata(args({ groups: [[{ target: 5, isOperator: '<', source: -1, value: 10 }]] }))[1]
		).toBe(false);
	});

	it('is invalid when referenced series lengths differ', () => {
		mockColumns[1] = col([1, 2, 3]);
		mockColumns[2] = col([1, 2]);
		expect(
			crossingdata(
				args({
					yIN: [1, 2],
					groups: [
						[
							{ target: 1, isOperator: '<', source: -1, value: 10 },
							{ target: 2, isOperator: '<', source: -1, value: 10 }
						]
					]
				})
			)[1]
		).toBe(false);
	});
});

describe('crossingdata — basic crossings and outputs', () => {
	it('reports the sample index of a single crossing when x is unwired', () => {
		mockColumns[1] = col([20, 20, 5, 5, 20]);
		const [res, valid] = crossingdata(args());
		expect(valid).toBe(true);
		expect(res.crossings).toEqual([2]); // first sample satisfying "below 10"
		expect(res.count).toBe(1);
		expect(res.breach).toEqual([0, 0, 1, 1, 0]);
	});

	it('reports the x VALUE at the crossing when x is wired', () => {
		mockColumns[0] = col([100, 200, 300, 400, 500]);
		mockColumns[1] = col([20, 20, 5, 5, 20]);
		const [res] = crossingdata(args({ xIN: 0 }));
		expect(res.crossings).toEqual([300]);
	});

	it('writes breach, crossing and count into the output columns', () => {
		mockColumns[1] = col([20, 5, 20]);
		crossingdata(args());
		expect(core.rawData.get(90)).toEqual([0, 1, 0]);
		expect(core.rawData.get(91)).toEqual([1]);
		expect(core.rawData.get(92)).toEqual([1]);
	});

	it('takes a wired scalar threshold from thresholdIN (length-1 column)', () => {
		mockColumns[1] = col([20, 20, 5, 20]);
		mockColumns[7] = col([10]);
		const [res] = crossingdata(
			args({
				thresholdIN: [7],
				groups: [[{ target: 1, isOperator: '<', source: 7, value: 999 }]]
			})
		);
		expect(res.crossings).toEqual([2]); // used 10 from column 7, not the typed 999
	});
});

describe('crossingdata — rule logic', () => {
	it('OR of two one-sided groups behaves as an outside-band rule', () => {
		mockColumns[1] = col([15, 25, 15, 5, 15]);
		const groups = [
			[{ target: 1, isOperator: '>', source: -1, value: 20 }],
			[{ target: 1, isOperator: '<', source: -1, value: 10 }]
		];
		const [res] = crossingdata(args({ groups }));
		expect(res.breach).toEqual([0, 1, 0, 1, 0]);
		expect(res.count).toBe(2);
	});

	it('AND within a group requires all conditions (compound cross-series rule)', () => {
		mockColumns[1] = col([5, 5, 20, 5]);
		mockColumns[2] = col([100, 30, 30, 30]);
		const groups = [
			[
				{ target: 1, isOperator: '<', source: -1, value: 10 },
				{ target: 2, isOperator: '<', source: -1, value: 50 }
			]
		];
		const [res] = crossingdata(args({ yIN: [1, 2], groups }));
		// i0: y1 ok, y2 fails; i1: both; i2: y1 fails; i3: both
		expect(res.breach).toEqual([0, 1, 0, 1]);
	});

	it('a condition can target x, acting as a gate', () => {
		mockColumns[0] = col([1, 2, 3, 4, 5]);
		mockColumns[1] = col([5, 5, 5, 5, 5]); // always below 10
		const groups = [
			[
				{ target: 1, isOperator: '<', source: -1, value: 10 },
				{ target: 'x', isOperator: '>', source: -1, value: 3 }
			]
		];
		const [res] = crossingdata(args({ xIN: 0, groups }));
		expect(res.breach).toEqual([0, 0, 0, 1, 1]);
		expect(res.crossings).toEqual([4]);
	});
});

describe('crossingdata — persistence', () => {
	it('with x wired, persistence is in x units and the crossing fires at run completion', () => {
		// hourly x; persistence 3 h => 3 consecutive samples
		mockColumns[0] = col([1, 2, 3, 4, 5, 6, 7]);
		mockColumns[1] = col([20, 5, 5, 5, 20, 5, 5]);
		const [res] = crossingdata(args({ xIN: 0, persistence: 3 }));
		expect(res.crossings).toEqual([4]); // run starts at x=2, completes 3rd sample at x=4
		expect(res.count).toBe(1); // second dip (2 samples) never completes
	});

	it('the same persistence in x units needs more samples at finer spacing', () => {
		// 0.5-spaced x; persistence 3 => 6 consecutive samples
		mockColumns[0] = col([0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5]);
		mockColumns[1] = col([20, 5, 5, 5, 5, 5, 20, 5, 5, 5]);
		const [res] = crossingdata(args({ xIN: 0, persistence: 3 }));
		expect(res.crossings).toEqual([]); // longest run is 5 samples < 6 required
	});

	it('with x unwired, persistence is a number of consecutive values', () => {
		mockColumns[1] = col([20, 5, 5, 20, 5, 5, 5]);
		const [res] = crossingdata(args({ persistence: 3 }));
		expect(res.crossings).toEqual([6]);
	});
});

describe('crossingdata — missing data and re-arming', () => {
	it('missing values yield null breach and break a persistence run', () => {
		mockColumns[1] = col([20, 5, null, 5, 5, 20]);
		const [res] = crossingdata(args({ persistence: 2 }));
		expect(res.breach).toEqual([0, 1, null, 1, 1, 0]);
		expect(res.crossings).toEqual([4]); // run before the gap never reached 2
	});

	it('one long excursion is ONE crossing (re-arms only after the rule goes false)', () => {
		mockColumns[1] = col([20, 5, 5, 5, 5, 5, 20]);
		const [res] = crossingdata(args({ persistence: 2 }));
		expect(res.crossings).toEqual([2]);
		expect(res.count).toBe(1);
	});

	it('dip-recover-dip yields two crossings', () => {
		mockColumns[1] = col([20, 5, 5, 20, 5, 5, 20]);
		const [res] = crossingdata(args({ persistence: 2 }));
		expect(res.crossings).toEqual([2, 5]);
		expect(res.count).toBe(2);
	});

	it('a null after a crossing does not re-arm; an explicit false does', () => {
		mockColumns[1] = col([20, 5, 5, null, 5, 5, 20, 5, 5]);
		const [res] = crossingdata(args({ persistence: 2 }));
		// 20 at 0 arms; crossing at 2; null at 3 keeps it disarmed; 5s at 4-5 do not fire;
		// 20 at 6 re-arms; second crossing completes at 8
		expect(res.crossings).toEqual([2, 8]);
	});
});

/**
 * A crossing is the rule BECOMING true, so it needs a false sample first. The node started
 * armed, so a series already true at its first sample reported a crossing there (exemplar
 * study 54: x = [0,1,2,3], y = [1,1,-1,1], y > 0 gave [0, 3]).
 */
describe('crossingdata: no crossing at the start of a series that starts true', () => {
	const above0 = [[{ target: 1, isOperator: '>', source: -1, value: 0 }]];

	it('x = [0,1,2,3], y = [1,1,-1,1], y > 0 crosses at 3 only', () => {
		mockColumns[0] = col([0, 1, 2, 3]);
		mockColumns[1] = col([1, 1, -1, 1]);
		const [res, valid] = crossingdata(args({ xIN: 0, groups: above0 }));
		expect(valid).toBe(true);
		expect(res.crossings).toEqual([3]);
		expect(res.count).toBe(1);
	});

	it('nor after a leading gap: true from the first value seen is not a crossing', () => {
		mockColumns[1] = col([null, 1, 1, -1, 1]);
		const [res] = crossingdata(args({ groups: above0 }));
		expect(res.crossings).toEqual([4]);
	});

	it('a series true throughout has no crossing; a series false then true has one', () => {
		mockColumns[1] = col([1, 2, 3]);
		expect(crossingdata(args({ groups: above0 }))[0].crossings).toEqual([]);
		mockColumns[1] = col([-1, 2, 3]);
		expect(crossingdata(args({ groups: above0 }))[0].crossings).toEqual([1]);
	});

	it('nothing crossing is a valid result: an empty crossing column and a count of 0', () => {
		mockColumns[1] = col([0, 0, 0]);
		const [res, valid] = crossingdata(
			args({ groups: [[{ target: 1, isOperator: '>=', source: -1, value: 5 }]], persistence: 1 })
		);
		expect(valid).toBe(true);
		expect(res.crossings).toEqual([]);
		expect(res.count).toBe(0);
	});
});

/**
 * Review finding FIT-3 (2026-10-03): with a TIME x the persistence was divided by the
 * epoch-ms spacing (3,600,000), so "sustained for 6" rounded to one sample and a 1 h
 * dip fired. The reviewer's exact case (scratchpad/review/fitting/vt/cross.test.js).
 */
describe('crossingdata — time x: persistence in hours (FIT-3)', () => {
	const t0 = Date.UTC(2024, 0, 1);
	const y = [30, 30, 10, 30, 30, 10, 10, 10, 10, 10, 10, 10, 30];
	const timeCol = (hours) => ({
		type: 'time',
		getData: () => hours.map((h) => (h == null ? null : t0 + h * 3600000)),
		hoursSinceStart: hours.map((h) => (h == null ? null : h - hours[0]))
	});
	const rule = { groups: [[{ target: 1, isOperator: '<', source: -1, value: 20 }]] };

	it('time x gives the same single crossing as a numeric hour x', () => {
		const hours = y.map((_, i) => i);
		mockColumns[0] = timeCol(hours);
		mockColumns[10] = col(hours);
		mockColumns[1] = col(y);
		const [rt] = crossingdata(args({ ...rule, xIN: 0, persistence: 6 }));
		const [rn] = crossingdata(args({ ...rule, xIN: 10, persistence: 6 }));
		expect(rn.count).toBe(1);
		expect(rn.crossings).toEqual([10]);
		expect(rt.count).toBe(1); // was 2: the 1 h dip at hour 2 fired
		expect(rt.crossings).toEqual([t0 + 10 * 3600000]);
	});

	it('writes a time x crossing as a time column (epoch ms), a numeric one as numbers', () => {
		const hours = y.map((_, i) => i);
		mockColumns[0] = timeCol(hours);
		mockColumns[1] = col(y);
		crossingdata(args({ ...rule, xIN: 0, persistence: 6 }));
		expect(mockColumns[91].type).toBe('time');
		mockColumns[10] = col(hours);
		crossingdata(args({ ...rule, xIN: 10, persistence: 6 }));
		expect(mockColumns[91].type).toBe('number');
	});

	it('a gap of missing rows breaks a run (FIT-U4): it does not join the samples either side', () => {
		// 3 h below threshold, 10 h of rows absent from the file, 3 h below again: never
		// 6 h of observed below-threshold data, so no crossing.
		const hours = [0, 1, 2, 3, 14, 15, 16, 17];
		const yy = [30, 10, 10, 10, 10, 10, 10, 30];
		mockColumns[0] = timeCol(hours);
		mockColumns[1] = col(yy);
		const [res] = crossingdata(args({ ...rule, xIN: 0, persistence: 6 }));
		expect(res.count).toBe(0);
		// The same rows with no gap do complete 6 h.
		mockColumns[0] = timeCol([0, 1, 2, 3, 4, 5, 6, 7]);
		const [res2] = crossingdata(args({ ...rule, xIN: 0, persistence: 6 }));
		expect(res2.count).toBe(1);
	});
});
