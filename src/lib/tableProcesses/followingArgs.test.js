import { describe, it, expect } from 'vitest';
import { applyFollowingArgs } from './followingArgs.js';

// A time column: 3 days of 10-min samples.
const hours = Array.from({ length: 3 * 144 }, (_, i) => i / 6);
const timeCol = { id: 0, type: 'time', hoursSinceStart: hours, getData: () => hours };
const numCol = { id: 1, type: 'number', getData: () => hours.map((h) => h * 2) };
const cols = { 0: timeCol, 1: numCol };
const get = (id) => cols[id];

describe('applyFollowingArgs: a new node made wired takes its settings from its columns', () => {
	it('a following Cosinor on a clock-time x fits the fixed period', () => {
		const args = applyFollowingArgs(
			{ xIN: 0, yIN: [1], fixedPeriodAuto: true, useFixedPeriod: false },
			get
		);
		expect(args.useFixedPeriod).toBe(true);
	});

	it('a following periodogram bin size becomes the sampling interval', () => {
		const args = applyFollowingArgs({ xIN: 0, yIN: [1], pgBinSizeAuto: true, pgBinSize: 1 }, get);
		expect(args.pgBinSize).toBeCloseTo(1 / 6, 10);
	});

	it('settings without a following flag (a creator chose them) stay', () => {
		const args = applyFollowingArgs(
			{ xIN: 0, yIN: [1], fixedPeriodAuto: false, useFixedPeriod: false },
			get
		);
		expect(args.useFixedPeriod).toBe(false);
	});

	it('an unwired node is left as it is', () => {
		const args = { xIN: -1, yIN: [], fixedPeriodAuto: true, useFixedPeriod: false };
		expect(applyFollowingArgs(args, get)).toEqual({
			xIN: -1,
			yIN: [],
			fixedPeriodAuto: true,
			useFixedPeriod: false
		});
	});
});
