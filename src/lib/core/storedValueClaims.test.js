// Stored-value identity: one entry per <owner>|<default name>, however many
// buttons hold it (the canvas node and the control panel both mount the node).
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('$lib/core/Column.svelte', () => ({ Column: vi.fn(), getColumnById: vi.fn() }));
vi.mock('$lib/core/Plot.svelte', () => ({ Plot: vi.fn() }));

import { core, getStoredValue, renameStoredValue, outputCoreAsJson } from '$lib/core/core.svelte';
import {
	claimStoredValue,
	releaseStoredValue,
	updateStoredValueClaim,
	storedValueKey,
	storedValueNameForKey,
	storedValueHolderCount,
	resetStoredValueClaimsForTest,
	sweepStoredValueOwners
} from './storedValueClaims.js';

beforeEach(() => {
	resetStoredValueClaimsForTest();
	for (const k of Object.keys(core.storedValues)) delete core.storedValues[k];
	core.tableProcesses.length = 0;
	core.plots.length = 0;
});

const KEY = 'tp:2|cosinor_rmse_y';

describe('claimStoredValue', () => {
	it('two holders of one key share ONE entry', () => {
		const a = {};
		const b = {};
		const n1 = claimStoredValue({ key: KEY, base: 'cosinor_rmse_y', getter: () => 1, token: a });
		const n2 = claimStoredValue({ key: KEY, base: 'cosinor_rmse_y', getter: () => 1, token: b });
		expect(n1).toBe('cosinor_rmse_y');
		expect(n2).toBe('cosinor_rmse_y');
		expect(Object.keys(core.storedValues)).toEqual(['cosinor_rmse_y']);
		expect(storedValueHolderCount(KEY)).toBe(2);
	});

	it('different owners with the same default name still get distinct names', () => {
		claimStoredValue({ key: 'tp:1|v', base: 'v', getter: () => 1, token: {} });
		const n = claimStoredValue({ key: 'tp:2|v', base: 'v', getter: () => 2, token: {} });
		expect(n).toBe('v_2');
		expect(getStoredValue('v')).toBe(1);
		expect(getStoredValue('v_2')).toBe(2);
	});

	it('the entry outlives the first holder and switches to the remaining getter', () => {
		const a = {};
		const b = {};
		claimStoredValue({ key: KEY, base: 'x', getter: () => 1, token: a });
		claimStoredValue({ key: KEY, base: 'x', getter: () => 2, token: b });
		expect(getStoredValue('x')).toBe(1);
		releaseStoredValue(KEY, a);
		expect(getStoredValue('x')).toBe(2);
		releaseStoredValue(KEY, b);
		expect('x' in core.storedValues).toBe(false);
	});

	it('a rename by one holder is the name every holder sees', () => {
		const a = {};
		const b = {};
		claimStoredValue({ key: KEY, base: 'x', getter: () => 1, token: a });
		claimStoredValue({ key: KEY, base: 'x', getter: () => 1, token: b });
		renameStoredValue('x', 'my_rmse');
		expect(storedValueNameForKey(KEY)).toBe('my_rmse');
		releaseStoredValue(KEY, a);
		releaseStoredValue(KEY, b);
		expect(core.storedValues).toEqual({});
	});

	it('updates follow the active holder only', () => {
		const a = {};
		const b = {};
		claimStoredValue({ key: KEY, base: 'x', getter: () => 1, token: a });
		claimStoredValue({ key: KEY, base: 'x', getter: () => 2, token: b });
		updateStoredValueClaim(KEY, b, () => 3);
		expect(getStoredValue('x')).toBe(1);
		updateStoredValueClaim(KEY, a, () => 4);
		expect(getStoredValue('x')).toBe(4);
	});

	it('anonymous keys (no owner) behave as sole holders, as before', () => {
		const k1 = storedValueKey(null, 'v');
		const k2 = storedValueKey(null, 'v');
		expect(k1).not.toBe(k2);
		claimStoredValue({ key: k1, base: 'v', getter: () => 1, token: {} });
		expect(claimStoredValue({ key: k2, base: 'v', getter: () => 2, token: {} })).toBe('v_2');
		expect(core.storedValues.v.key).toBeUndefined();
	});

	it('the identity key is saved; anonymous keys are not', () => {
		claimStoredValue({ key: KEY, base: 'x', getter: () => 1, token: {} });
		claimStoredValue({ key: storedValueKey(null, 'y'), base: 'y', getter: () => 2, token: {} });
		const out = JSON.parse(outputCoreAsJson());
		expect(out.storedValues.x).toEqual({ source: '', key: KEY, staticValue: 1 });
		expect(out.storedValues.y).toEqual({ source: '', staticValue: 2 });
	});
});

describe('loading saved sessions', () => {
	it('a keyed snapshot is claimed by its key, even under a renamed name', () => {
		core.storedValues.my_name = { source: 'Cosinor', key: KEY, staticValue: 5 };
		const n = claimStoredValue({ key: KEY, base: 'cosinor_rmse_y', getter: () => 6, token: {} });
		expect(n).toBe('my_name');
		expect(getStoredValue('my_name')).toBe(6);
		expect(Object.keys(core.storedValues)).toEqual(['my_name']);
	});

	it("another owner's keyed snapshot of the same name is never taken over", () => {
		core.storedValues.v = { source: 'Cosinor', key: 'tp:9|v', staticValue: 5 };
		const n = claimStoredValue({ key: 'tp:2|v', base: 'v', getter: () => 6, token: {} });
		expect(n).toBe('v_2');
		expect(core.storedValues.v.staticValue).toBe(5);
	});

	it('a legacy (keyless) snapshot is claimed by the default name', () => {
		core.storedValues.v = { source: 'Cosinor', staticValue: 5 };
		expect(claimStoredValue({ key: KEY, base: 'v', getter: () => 6, token: {} })).toBe('v');
		expect(core.storedValues.v.key).toBe(KEY);
	});

	it('legacy panel copies (<base>_N, same family, same value) fold into the claimed value', () => {
		core.storedValues.v = { source: 'Cosinor', staticValue: 5 };
		core.storedValues.v_2 = { source: 'Cosinor (fixed)', staticValue: 5 };
		core.storedValues.v_3 = { source: 'Cosinor', staticValue: 7 }; // a different value: kept
		core.tableProcesses.push({
			id: 4,
			name: 'FormulaColumn',
			args: { tokens: [{ type: 'stored', key: 'v_2' }] }
		});
		claimStoredValue({ key: KEY, base: 'v', getter: () => 5, token: {} });
		expect(Object.keys(core.storedValues).sort()).toEqual(['v', 'v_3']);
		expect(core.tableProcesses[0].args.tokens[0].key).toBe('v');
	});

	// v82.34: default names read the input's DISPLAY name (`groupcmp_ttest_p_amplitude`), where
	// they used to embed its internal name (`groupcmp_ttest_p_joined_483_38`). A session saved
	// before keeps its value: the button names its old default as a legacy name, the saved entry
	// is claimed and RE-KEYED under the new identity. A value still under its old default name
	// takes the plain name, and the formulas using it follow (David, 2026-10-25).
	it('a snapshot saved under a legacy default name is re-keyed and takes the plain name', () => {
		const old = 'tp:2|groupcmp_ttest_p_joined_483_38';
		const now = 'tp:2|groupcmp_ttest_p_amplitude';
		core.storedValues.groupcmp_ttest_p_joined_483_38 = {
			source: 'GroupComparison',
			key: old,
			staticValue: 0.01
		};
		core.tableProcesses.push({
			id: 4,
			name: 'FormulaColumn',
			args: { tokens: [{ type: 'stored', key: 'groupcmp_ttest_p_joined_483_38' }] }
		});
		const n = claimStoredValue({
			key: now,
			base: 'groupcmp_ttest_p_amplitude',
			legacyBases: ['groupcmp_ttest_p_joined_483_38'],
			getter: () => 0.02,
			token: {}
		});
		expect(n).toBe('groupcmp_ttest_p_amplitude');
		expect(Object.keys(core.storedValues)).toEqual(['groupcmp_ttest_p_amplitude']);
		expect(core.storedValues[n].key).toBe(now);
		expect(getStoredValue(n)).toBe(0.02);
		expect(storedValueNameForKey(now)).toBe(n);
		expect(core.tableProcesses[0].args.tokens[0].key).toBe(n);
	});

	it('the plain name never duplicates one already taken', () => {
		core.storedValues.trend_r2_amplitude = {
			source: 'TrendFit',
			key: 'tp:9|trend_r2_amplitude',
			staticValue: 1
		};
		core.storedValues.trend_r2_joined_4_2 = {
			source: 'TrendFit',
			key: 'tp:2|trend_r2_joined_4_2',
			staticValue: 2
		};
		core.tableProcesses.push({
			id: 4,
			name: 'StoredValueGroup',
			args: { groups: [{ keys: ['trend_r2_joined_4_2', 'trend_r2_amplitude'] }] }
		});
		const n = claimStoredValue({
			key: 'tp:2|trend_r2_amplitude',
			base: 'trend_r2_amplitude',
			legacyBases: ['trend_r2_joined_4_2'],
			getter: () => 3,
			token: {}
		});
		expect(n).toBe('trend_r2_amplitude_2');
		expect(core.storedValues.trend_r2_amplitude.staticValue).toBe(1);
		expect(core.tableProcesses[0].args.groups[0].keys).toEqual([
			'trend_r2_amplitude_2',
			'trend_r2_amplitude'
		]);
	});

	it('a legacy value deduplicated as <old>_N takes the plain name too', () => {
		core.storedValues.v_old = { source: 'X', key: 'tp:9|v_old', staticValue: 1 };
		core.storedValues.v_old_2 = { source: 'X', key: 'tp:2|v_old', staticValue: 2 };
		const n = claimStoredValue({
			key: 'tp:2|v_new',
			base: 'v_new',
			legacyBases: ['v_old'],
			getter: () => 2,
			token: {}
		});
		expect(n).toBe('v_new');
		expect('v_old_2' in core.storedValues).toBe(false);
		expect(core.storedValues.v_old.key).toBe('tp:9|v_old');
	});

	it('a renamed legacy snapshot keeps the name the user gave it', () => {
		core.storedValues.p_amp = { source: 'Cosinor', key: 'tp:2|cosinor_rmse_A 1', staticValue: 3 };
		const n = claimStoredValue({
			key: 'tp:2|cosinor_rmse_A_1',
			base: 'cosinor_rmse_A_1',
			legacyBases: ['cosinor_rmse_A 1'],
			getter: () => 4,
			token: {}
		});
		expect(n).toBe('p_amp');
		expect(core.storedValues.p_amp.key).toBe('tp:2|cosinor_rmse_A_1');
	});

	it('a keyless legacy snapshot is claimed by a legacy default name too', () => {
		core.storedValues['cosinor_rmse_A 1'] = { source: 'Cosinor', staticValue: 3 };
		const n = claimStoredValue({
			key: 'tp:2|cosinor_rmse_A_1',
			base: 'cosinor_rmse_A_1',
			legacyBases: ['cosinor_rmse_A 1'],
			getter: () => 4,
			token: {}
		});
		expect(n).toBe('cosinor_rmse_A_1');
		expect('cosinor_rmse_A 1' in core.storedValues).toBe(false);
		expect(core.storedValues[n].key).toBe('tp:2|cosinor_rmse_A_1');
	});

	it("a legacy name never takes another owner's entry", () => {
		core.storedValues.v = { source: 'Cosinor', key: 'tp:9|v_old', staticValue: 5 };
		const n = claimStoredValue({
			key: 'tp:2|v_new',
			base: 'v_new',
			legacyBases: ['v_old'],
			getter: () => 6,
			token: {}
		});
		expect(n).toBe('v_new');
		expect(core.storedValues.v.key).toBe('tp:9|v_old');
	});

	it('a holder unmounting AFTER a session load leaves the restored snapshot alone', () => {
		const a = {};
		claimStoredValue({ key: KEY, base: 'x', getter: () => 1, token: a });
		// importJson: reset + restore the saved snapshot under the same name/key.
		delete core.storedValues.x;
		core.storedValues.x = { source: '', key: KEY, staticValue: 1 };
		releaseStoredValue(KEY, a);
		expect(core.storedValues.x).toEqual({ source: '', key: KEY, staticValue: 1 });
	});
});

// REPORTED 2026-10-17: selecting a Double Logistic node (or switching view, or collapsing it)
// unmounted every one of its buttons, which deleted its stored values and broke every formula
// using them. The value belongs to the NODE: it stays while the node exists, whether or not a
// button is on screen, and goes when the node is deleted.
describe('the node owns its stored values', () => {
	it('every button unmounting keeps the value while the node exists', () => {
		core.tableProcesses.push({ id: 2, name: 'Cosinor', args: {} });
		const a = {};
		let v = 1.5;
		claimStoredValue({ key: KEY, base: 'x', getter: () => v, token: a });
		renameStoredValue('x', 'my_rmse');
		releaseStoredValue(KEY, a);
		expect(Object.keys(core.storedValues)).toEqual(['my_rmse']);
		expect(getStoredValue('my_rmse')).toBe(1.5);
		// The saved copy carries the value and the key, so a reload claims it as before.
		const out = JSON.parse(outputCoreAsJson());
		expect(out.storedValues.my_rmse).toEqual({ source: '', key: KEY, staticValue: 1.5 });
		v = 2;
		// A button mounting again takes the same entry (name kept) with its own getter.
		const n = claimStoredValue({ key: KEY, base: 'x', getter: () => 7, token: {} });
		expect(n).toBe('my_rmse');
		expect(getStoredValue('my_rmse')).toBe(7);
		expect(Object.keys(core.storedValues)).toEqual(['my_rmse']);
	});

	it('a plot owns its values the same way', () => {
		core.plots.push({ id: 5 });
		const a = {};
		claimStoredValue({ key: 'plot:5|peak', base: 'peak', getter: () => 24.1, token: a });
		releaseStoredValue('plot:5|peak', a);
		expect(getStoredValue('peak')).toBe(24.1);
	});

	it('deleting the node releases its values, held or not', () => {
		core.tableProcesses.push({ id: 2, name: 'Cosinor', args: {} });
		const a = {};
		claimStoredValue({ key: KEY, base: 'x', getter: () => 1, token: a });
		claimStoredValue({ key: 'tp:3|y', base: 'y', getter: () => 2, token: {} });
		core.tableProcesses.push({ id: 3, name: 'Cosinor', args: {} });
		releaseStoredValue(KEY, a);
		expect(Object.keys(core.storedValues).sort()).toEqual(['x', 'y']);
		core.tableProcesses.splice(0, 1); // node 2 deleted while none of its buttons is mounted
		sweepStoredValueOwners();
		expect(Object.keys(core.storedValues)).toEqual(['y']);
	});

	it('a button unmounting after its node was deleted removes the value at once', () => {
		const a = {};
		claimStoredValue({ key: KEY, base: 'x', getter: () => 1, token: a });
		// node 2 is not in core: it was deleted, and its component unmounts after
		releaseStoredValue(KEY, a);
		expect(core.storedValues).toEqual({});
	});

	it('a snapshot restored by a session load is not swept while its node exists', () => {
		core.tableProcesses.push({ id: 2, name: 'Cosinor', args: {} });
		core.storedValues.x = { source: '', key: KEY, staticValue: 3 };
		sweepStoredValueOwners();
		expect(getStoredValue('x')).toBe(3);
	});
});

// REPORTED (v82.25 follow-up): a value describing one series kept its last number after the
// series was removed from its node, because the retained getter read the removed series'
// results. A value whose button names its SUBJECT (the input column, storedValueNames) reads
// missing while its node no longer uses that column, and its own number again once it does
// (undo), so formulas using it show missing instead of a number for data that is gone.
describe('a value whose series is removed reads missing', () => {
	it('a node input removed: missing, with the name kept; re-added (undo): the number again', () => {
		core.tableProcesses.push({ id: 2, name: 'NonparametricRA', args: { xIN: 0, yIN: [5, 6] } });
		const tp = core.tableProcesses[0];
		const a = {};
		claimStoredValue({ key: 'tp:2|IS_b', base: 'IS_b', getter: () => 0.9, subject: 6, token: a });
		renameStoredValue('IS_b', 'my_is');
		tp.args.yIN = [5]; // the series is removed, then its button unmounts
		releaseStoredValue('tp:2|IS_b', a);
		expect(Object.keys(core.storedValues)).toEqual(['my_is']);
		expect(getStoredValue('my_is')).toBeNaN();
		const out = JSON.parse(outputCoreAsJson());
		expect(out.storedValues.my_is.staticValue).toBeNull();
		tp.args.yIN = [5, 6]; // undo
		expect(getStoredValue('my_is')).toBe(0.9);
		const n = claimStoredValue({
			key: 'tp:2|IS_b',
			base: 'IS_b',
			getter: () => 0.8,
			subject: 6,
			token: {}
		});
		expect(n).toBe('my_is');
		expect(getStoredValue('my_is')).toBe(0.8);
	});

	it('a plot series removed reads missing too', () => {
		core.plots.push({ id: 5, plot: { data: [{ y: { refId: 11 } }, { y: { refId: 12 } }] } });
		const plot = core.plots[0];
		const a = {};
		claimStoredValue({
			key: 'plot:5|peak_b',
			base: 'peak_b',
			getter: () => 24.1,
			subject: 12,
			token: a
		});
		plot.plot.data.splice(1, 1);
		releaseStoredValue('plot:5|peak_b', a);
		expect(getStoredValue('peak_b')).toBeNaN();
	});

	it('a button unmounting while its series is still used (a collapsed node) keeps the number', () => {
		core.tableProcesses.push({ id: 2, name: 'Cosinor', args: { yIN: [6] } });
		const a = {};
		claimStoredValue({ key: KEY, base: 'x', getter: () => 1.5, subject: 6, token: a });
		releaseStoredValue(KEY, a);
		expect(getStoredValue('x')).toBe(1.5);
	});
});

describe('every component that renders a StoreValueButton names its owner', () => {
	it('calls provideStoredValueOwner (otherwise each mounted copy registers its own value)', async () => {
		const { readFileSync, readdirSync, statSync } = await import('node:fs');
		const { join } = await import('node:path');
		const walk = (dir) =>
			readdirSync(dir).flatMap((f) => {
				const p = join(dir, f);
				return statSync(p).isDirectory() ? walk(p) : p.endsWith('.svelte') ? [p] : [];
			});
		const users = walk('src/lib').filter(
			(f) => !f.includes('conflicted') && /<StoreValueButton\b/.test(readFileSync(f, 'utf8'))
		);
		expect(users.length).toBeGreaterThanOrEqual(13);
		const missing = users.filter(
			(f) => !/provideStoredValueOwner\(\s*'(tp|plot)'/.test(readFileSync(f, 'utf8'))
		);
		expect(missing).toEqual([]);
	});
});

// Exemplar study 56 (2026-12-04) mounts thousands of per-series value buttons at load, and
// each new key searched every entry (once more per legacy name): O(values^2), over four
// minutes of its load. Work is counted, not timed: entries enumerated off the registry.
describe('claiming many values is linear in their number', () => {
	it('2000 new keys, each with two legacy names, enumerate O(n) entries', () => {
		const realEntries = Object.entries;
		let enumerated = 0;
		const spy = vi.spyOn(Object, 'entries').mockImplementation((o) => {
			const out = realEntries(o);
			if (o === core.storedValues) enumerated += out.length;
			return out;
		});
		const n = 2000;
		try {
			for (let i = 0; i < n; i++) {
				const base = `cosinor_amplitude_s${i}`;
				const name = claimStoredValue({
					key: `tp:3|${base}`,
					base,
					legacyBases: [`cosinor_amplitude_cosinory_${i}_3`, `old_${i}`],
					getter: () => i,
					token: {}
				});
				expect(name).toBe(base);
			}
		} finally {
			spy.mockRestore();
		}
		// A search of every entry per claim enumerated about 3 n^2 / 2 = 6,000,000.
		expect(enumerated).toBeLessThanOrEqual(n);
		expect(Object.keys(core.storedValues)).toHaveLength(n);
	});

	it('a renamed value is still claimed by its key (the index re-checks its hits)', async () => {
		for (let i = 0; i < 5; i++) {
			claimStoredValue({ key: `tp:3|v${i}`, base: `v${i}`, getter: () => i, token: {} });
		}
		const keep = {};
		claimStoredValue({ key: 'tp:3|v2', base: 'v2', getter: () => 2, token: keep });
		renameStoredValue('v2', 'my_value');
		// Same task: the index still says v2.
		expect(claimStoredValue({ key: 'tp:3|v2', base: 'v2', getter: () => 2, token: {} })).toBe(
			'my_value'
		);
		await Promise.resolve();
		expect(claimStoredValue({ key: 'tp:3|v2', base: 'v2', getter: () => 2, token: {} })).toBe(
			'my_value'
		);
		expect(Object.keys(core.storedValues)).toHaveLength(5);
	});
});
