import { describe, it, expect, vi, beforeEach } from 'vitest';

const columns = new Map();
const rawData = new Map();

vi.mock('$lib/core/Column.svelte', () => ({
	getColumnById: (id) => columns.get(Number(id)) ?? null
}));
vi.mock('$lib/core/core.svelte', () => ({
	core: { rawData }
}));

const { fdrcorrection } = await import('./FDRCorrection.svelte');

function mkColumn(id, data) {
	columns.set(id, { id, getData: () => data, name: `col${id}`, getDataHash: String(data) });
	return id;
}

beforeEach(() => {
	columns.clear();
	rawData.clear();
});

const OUT = { padj: 100, reject: 101 };

describe('fdrcorrection', () => {
	it('adjusts p-values by the chosen method', () => {
		mkColumn(1, [0.001, 0.008, 0.039, 0.041, 0.042]);
		const [res, valid] = fdrcorrection({
			xIN: 1,
			method: 'bonferroni',
			alpha: 0.05,
			out: OUT
		});
		expect(valid).toBe(true);
		expect(res.padj[0]).toBeCloseTo(0.005, 9);
		expect(res.padj[1]).toBeCloseTo(0.04, 9);
		expect(res.padj[4]).toBeCloseTo(0.21, 9);
	});

	it('flags rejections at alpha', () => {
		mkColumn(1, [0.001, 0.5, 0.9]);
		const [res] = fdrcorrection({ xIN: 1, method: 'benjamini-hochberg', alpha: 0.05, out: OUT });
		expect(res.reject).toEqual([1, 0, 0]);
		expect(res.nSignificant).toBe(1);
		expect(res.nTested).toBe(3);
	});

	it('writes both output columns into rawData', () => {
		mkColumn(1, [0.01, 0.2]);
		columns.set(100, { id: 100 });
		columns.set(101, { id: 101 });
		fdrcorrection({ xIN: 1, method: 'holm', alpha: 0.05, out: OUT });
		expect(rawData.get(100)).toHaveLength(2);
		expect(rawData.get(101)).toHaveLength(2);
		expect(columns.get(100).type).toBe('number');
	});

	it('keeps missing p-values MISSING and excludes them from n', () => {
		// A test that failed to run must not tighten the correction on the others.
		mkColumn(1, [0.01, null, 0.02]);
		const [res] = fdrcorrection({ xIN: 1, method: 'bonferroni', alpha: 0.05, out: OUT });
		expect(res.nTested).toBe(2);
		expect(res.padj[0]).toBeCloseTo(0.02, 9); // x2, not x3
		expect(res.reject[1]).toBeNull();
	});

	it('BY is more conservative than BH on the same input', () => {
		const p = [0.001, 0.01, 0.02, 0.03, 0.04];
		mkColumn(1, p);
		const bh = fdrcorrection({ xIN: 1, method: 'benjamini-hochberg', alpha: 0.05, out: OUT })[0];
		const by = fdrcorrection({ xIN: 1, method: 'benjamini-yekutieli', alpha: 0.05, out: OUT })[0];
		expect(by.nSignificant).toBeLessThanOrEqual(bh.nSignificant);
		by.padj.forEach((v, i) => expect(v).toBeGreaterThanOrEqual(bh.padj[i] - 1e-12));
	});

	it("'none' leaves the p-values untouched", () => {
		mkColumn(1, [0.01, 0.6]);
		const [res] = fdrcorrection({ xIN: 1, method: 'none', alpha: 0.05, out: OUT });
		expect(res.padj).toEqual([0.01, 0.6]);
	});

	it('refuses an unrecognised method with a notice, never reading it as BH', () => {
		mkColumn(1, [0.01, 0.6]);
		const [res, valid] = fdrcorrection({ xIN: 1, method: 'sidak', alpha: 0.05, out: OUT });
		expect(valid).toBe(false);
		expect(res.padj).toEqual([]);
		expect(res.warnings.join(' ')).toMatch(/Unknown correction method "sidak"/);
	});

	// Sessions saved by older versions store R's names ("BH"); scripts use statsmodels' too.
	it.each([
		['BH', 'benjamini-hochberg'],
		['fdr', 'benjamini-hochberg'],
		['fdr_bh', 'benjamini-hochberg'],
		['BY', 'benjamini-yekutieli'],
		['fdr_by', 'benjamini-yekutieli'],
		['Holm', 'holm'],
		['Bonferroni', 'bonferroni']
	])('reads the alias %s as %s', (alias, canonical) => {
		mkColumn(1, [0.001, 0.01, 0.02, 0.03, 0.04]);
		const [a, va] = fdrcorrection({ xIN: 1, method: alias, alpha: 0.05, out: OUT });
		const [c] = fdrcorrection({ xIN: 1, method: canonical, alpha: 0.05, out: OUT });
		expect(va).toBe(true);
		expect(a.padj).toEqual(c.padj);
	});

	it('normaliseArgs rewrites a saved alias to the name the method list shows', async () => {
		const { definition } = await import('./FDRCorrection.svelte');
		const args = { xIN: 1, method: 'BY', alpha: 0.05 };
		definition.normaliseArgs(args);
		expect(args.method).toBe('benjamini-yekutieli');
		const unknown = { method: 'sidak' };
		definition.normaliseArgs(unknown);
		expect(unknown.method).toBe('sidak');
	});

	it('defaults alpha to 0.05 when it is missing or unusable', () => {
		mkColumn(1, [0.001, 0.9]);
		const [res] = fdrcorrection({ xIN: 1, method: 'none', alpha: 'abc', out: OUT });
		expect(res.reject).toEqual([1, 0]);
	});

	it('is invalid with no input, a missing column, or empty data', () => {
		expect(fdrcorrection({ xIN: -1, out: OUT })[1]).toBe(false);
		expect(fdrcorrection({ xIN: 99, out: OUT })[1]).toBe(false);
		mkColumn(1, []);
		expect(fdrcorrection({ xIN: 1, out: OUT })[1]).toBe(false);
	});

	// STAT-30: a value outside [0, 1] is not a p-value; it is excluded like a missing one and
	// the node says so, rather than clamping it into the family.
	it('excludes out-of-range values from n and warns about them', () => {
		mkColumn(1, [0.01, 1.7, 0.03, -0.1, 0.04]);
		const [res, valid] = fdrcorrection({ xIN: 1, method: 'holm', alpha: 0.05, out: OUT });
		expect(valid).toBe(true);
		expect(res.nTested).toBe(3);
		expect(res.padj[0]).toBeCloseTo(0.03, 12);
		expect(res.padj[1]).toBeNaN();
		expect(res.padj[3]).toBeNaN();
		expect(res.reject[1]).toBeNull();
		expect(res.warnings.some((w) => /2 .*outside \[0, 1\]/.test(w))).toBe(true);
	});

	it('is invalid when nothing in the column is a usable p-value', () => {
		mkColumn(1, [null, '', undefined]);
		const [res, valid] = fdrcorrection({ xIN: 1, method: 'holm', alpha: 0.05, out: OUT });
		expect(valid).toBe(false);
		expect(res.nTested).toBe(0);
	});

	it('does not throw when no output columns are wired yet', () => {
		mkColumn(1, [0.01, 0.2]);
		expect(() => fdrcorrection({ xIN: 1, method: 'holm', alpha: 0.05, out: {} })).not.toThrow();
	});
});
