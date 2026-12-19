// @ts-nocheck
import { describe, it, expect } from 'vitest';
import {
	QUESTIONS,
	planQuestion,
	spanWords,
	canAsk,
	MIN_DAY_HOURS,
	SHORT_RECORD_HOURS,
	MIN_COMPARE_DAYS_HOURS,
	LINE_ABOVE_POINTS,
	MAX_SERIES
} from './questionChains.js';

const col = (id, type, name = `c${id}`) => ({ id, type, name });
const src = (...columns) => ({ nodeId: 'group_1', name: 'hive', columns });
const T = col(1, 'time', 'Date time');
const Y = col(2, 'number', 'Temperature (°C)');
const Y2 = col(3, 'number', 'Humidity (%)');
const G = col(4, 'category', 'Hive');
const DAYS = (d) => ({ spanHours: d * 24, points: d * 144 });

const analyses = (plan) => plan.steps.filter((s) => s.kind === 'analysis').map((s) => s.type);
const plots = (plan) => plan.steps.filter((s) => s.kind === 'plot').map((s) => s.type);

describe('the four questions', () => {
	it('are the plain ones the review asked for, in order', () => {
		expect(QUESTIONS.map((q) => q.label)).toEqual([
			'Is there a daily rhythm?',
			'When does it peak?',
			'Show me the data over time',
			'Compare days or groups'
		]);
	});
	it('need a time column and a number column to be asked at all', () => {
		expect(canAsk(src(T, Y))).toBe(true);
		expect(canAsk(src(Y, Y2))).toBe(false);
		expect(canAsk(src(T, G))).toBe(false);
		expect(canAsk(src())).toBe(false);
	});
});

describe('spanWords', () => {
	it.each([
		[0, 'no time at all'],
		[NaN, 'no time at all'],
		[1, '1 hour'],
		[10.4, '10 hours'],
		[47.6, '48 hours'],
		[48, '2 days'],
		[36 + 48, '3.5 days'],
		[14 * 24, '14 days']
	])('%s h reads "%s"', (h, words) => expect(spanWords(h)).toBe(words));
});

describe('Is there a daily rhythm?', () => {
	it('fits a Cosinor to every number column, with its quick plot', () => {
		const plan = planQuestion('rhythm', src(T, Y, Y2), DAYS(14));
		expect(plan.ok).toBe(true);
		expect(plan.steps).toEqual([
			{ kind: 'analysis', type: 'Cosinor', inputs: { xIN: 1, yIN: [2, 3] }, quickPlot: true }
		]);
		expect(plan.message).not.toMatch(/first look/);
	});
	it('refuses under one whole day, in plain words that say what would work', () => {
		const plan = planQuestion('rhythm', src(T, Y), { spanHours: 10, points: 60 });
		expect(plan.ok).toBe(false);
		expect(plan.message).toMatch(/covers 10 hours/);
		expect(plan.message).toMatch(/at least one whole day/);
		expect(plan.message).toMatch(/Show me the data over time/);
	});
	it('answers from one day, as a first look below 3 days', () => {
		expect(planQuestion('rhythm', src(T, Y), { spanHours: MIN_DAY_HOURS }).ok).toBe(true);
		const short = planQuestion('rhythm', src(T, Y), { spanHours: SHORT_RECORD_HOURS - 1 });
		expect(short.message).toMatch(/first look/);
		const enough = planQuestion('rhythm', src(T, Y), { spanHours: SHORT_RECORD_HOURS });
		expect(enough.message).not.toMatch(/first look/);
	});
	it('takes at most MAX_SERIES number columns', () => {
		const many = Array.from({ length: MAX_SERIES + 3 }, (_, i) => col(10 + i, 'number'));
		const plan = planQuestion('rhythm', src(T, ...many), DAYS(5));
		expect(plan.steps[0].inputs.yIN).toHaveLength(MAX_SERIES);
	});
	it('explains a missing time or number column', () => {
		expect(planQuestion('rhythm', src(Y), DAYS(5)).message).toMatch(/no time column/);
		expect(planQuestion('rhythm', src(T, G), DAYS(5)).message).toMatch(/no number column/);
	});
});

describe('When does it peak?', () => {
	it('makes an average day with its plot and a Cosinor for the peak time', () => {
		const plan = planQuestion('peak', src(T, Y), DAYS(7));
		expect(analyses(plan)).toEqual(['AverageProfile', 'Cosinor']);
		expect(plan.steps.map((s) => s.quickPlot)).toEqual([true, false]);
	});
	it('refuses under one whole day', () => {
		expect(planQuestion('peak', src(T, Y), { spanHours: 20 }).ok).toBe(false);
	});
});

describe('Show me the data over time', () => {
	it('works on any length', () => {
		const plan = planQuestion('overTime', src(T, Y), { spanHours: 3, points: 20 });
		expect(plan.ok).toBe(true);
		expect(plots(plan)).toEqual(['scatterplot']);
		expect(plan.steps[0].line).toBe(false);
	});
	it('draws a line, not dots, for many points', () => {
		const plan = planQuestion('overTime', src(T, Y), {
			spanHours: 50,
			points: LINE_ABOVE_POINTS + 1
		});
		expect(plan.steps[0].line).toBe(true);
	});
	it('adds an actogram from 3 days, for one series', () => {
		expect(plots(planQuestion('overTime', src(T, Y), DAYS(3)))).toEqual([
			'scatterplot',
			'actogram'
		]);
		expect(plots(planQuestion('overTime', src(T, Y, Y2), DAYS(3)))).toEqual(['scatterplot']);
		expect(plots(planQuestion('overTime', src(T, Y), DAYS(2)))).toEqual(['scatterplot']);
	});
	it('plots every number column against the time', () => {
		const plan = planQuestion('overTime', src(T, Y, Y2), DAYS(1));
		expect(plan.steps[0].series).toEqual([
			{ x: { refId: 1 }, y: { refId: 2 }, label: 'Temperature (°C)' },
			{ x: { refId: 1 }, y: { refId: 3 }, label: 'Humidity (%)' }
		]);
	});
});

describe('Compare days or groups', () => {
	it('compares groups with one group column', () => {
		const plan = planQuestion('compare', src(T, Y, G), DAYS(1));
		expect(plan.steps).toEqual([
			{ kind: 'analysis', type: 'GroupComparison', inputs: { xIN: 4, yIN: [2] }, quickPlot: true }
		]);
	});
	it('leaves the choice to the user with two group columns', () => {
		const plan = planQuestion('compare', src(T, Y, G, col(5, 'category')), DAYS(4));
		expect(plan.ok).toBe(false);
		expect(plan.message).toMatch(/Group comparison/);
	});
	it('compares the average days of several series', () => {
		const plan = planQuestion('compare', src(T, Y, Y2), DAYS(4));
		expect(analyses(plan)).toEqual(['AverageProfile']);
		expect(plan.steps[0].inputs.yIN).toEqual([2, 3]);
	});
	it('compares days in an actogram for one series of two days or more', () => {
		expect(
			plots(planQuestion('compare', src(T, Y), { spanHours: MIN_COMPARE_DAYS_HOURS }))
		).toEqual(['actogram']);
	});
	it('says plainly when there is nothing to compare', () => {
		const plan = planQuestion('compare', src(T, Y), { spanHours: 30 });
		expect(plan.ok).toBe(false);
		expect(plan.message).toMatch(/no days or groups to compare/);
	});
});

it('no message uses an em-dash', () => {
	const sources = [src(T, Y), src(T, Y, Y2), src(T, Y, G), src(Y), src(T, G)];
	for (const q of QUESTIONS) {
		for (const s of sources) {
			for (const h of [5, 30, 60, 400]) {
				expect(planQuestion(q.key, s, { spanHours: h, points: 500 }).message).not.toMatch(/—/);
			}
		}
	}
});
