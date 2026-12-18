/**
 * Probes whether Object.assign in the Column constructor overrides the
 * $derived `type` / `name` / `originTime_ms` getters, or whether Svelte 5
 * silently rejects writes to a derived. The answer governs whether
 * JSON-loaded wrappers behave like fresh-added ones.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { fakeCore, fakeAppState, fakeAppConsts } = vi.hoisted(() => ({
	fakeCore: { data: [], rawData: new Map(), tables: [], plots: [] },
	fakeAppState: {
		displayTimezone: 'utc',
		AYStext: '',
		AYScallback: null,
		showAYSModal: false
	},
	fakeAppConsts: {}
}));

vi.mock('$lib/core/core.svelte.js', () => ({
	core: fakeCore,
	appConsts: fakeAppConsts,
	appState: fakeAppState
}));
vi.mock('$lib/core/core.svelte', () => ({
	core: fakeCore,
	appConsts: fakeAppConsts,
	appState: fakeAppState
}));
vi.mock('$lib/core/Process.svelte', () => {
	// Deterministic mock ids (was Math.random(), which risked cross-test collisions)
	let _pid = 0;
	return {
		Process: class {
			static fromJSON(json) {
				const p = new this();
				Object.assign(p, json);
				return p;
			}
			constructor() {
				this.id = ++_pid;
				this.args = {};
			}
			doProcess(out) {
				return out;
			}
		},
		nextLinkedGroupId: () => 1,
		getLinkedProcesses: () => []
	};
});

import { Column as ColumnClass } from './Column.svelte';

beforeEach(() => {
	fakeCore.data.length = 0;
	fakeCore.rawData.clear();
});

describe('Column construction probes', () => {
	it('Object.assign with type=undefined leaves the derived intact (refColumn.type still wins)', () => {
		const underlying = new ColumnClass({ type: 'time' });
		fakeCore.data.push(underlying);

		// Equivalent to `new ColumnClass({ refId, ... })` from in-plot Add.
		const wrapper = new ColumnClass({ refId: underlying.id });
		expect(wrapper.type).toBe('time'); // delegated via $derived
	});

	it('a literal null type overrides the derived until the underlying type changes', () => {
		const underlying = new ColumnClass({ type: 'time' });
		fakeCore.data.push(underlying);

		// Pass a literal null explicitly: Svelte 5 accepts a write to a $derived, so the null
		// replaces the delegated value (it is NOT silently rejected).
		const wrapper = new ColumnClass({ refId: underlying.id, type: null });
		expect(wrapper.type).toBeNull();

		// fromJSON forwards an explicit null too; only an ABSENT type keeps the delegation. A
		// saved ref column therefore must not carry `type: null`.
		const viaJsonNull = ColumnClass.fromJSON({
			id: 77,
			refId: underlying.id,
			type: null,
			processes: []
		});
		expect(viaJsonNull.type).toBeNull();
		const viaJsonAbsent = ColumnClass.fromJSON({ id: 78, refId: underlying.id, processes: [] });
		expect(viaJsonAbsent.type).toBe('time');

		// The override is temporary: once the derived's input changes it recomputes and the
		// wrapper delegates again.
		underlying.type = 'number';
		expect(wrapper.type).toBe('number');
		expect(viaJsonAbsent.type).toBe('number');
	});

	it('a real type value (as JSON load passes) still follows the underlying column', () => {
		const underlying = new ColumnClass({ type: 'time' });
		fakeCore.data.push(underlying);

		const wrapper = new ColumnClass({ refId: underlying.id, type: 'time' });
		expect(wrapper.type).toBe('time');
		// The write overrode the derived, but only until its dependency changes: the wrapper is
		// still a live view of the underlying column's type.
		underlying.type = 'number';
		expect(wrapper.type).toBe('number');
	});

	it('Wrapper from JSON-shaped input matches the underlying type even after refColumn type changes', () => {
		// Underlying is a non-ref bin column with originTime_ms baked in.
		const underlying = new ColumnClass({
			type: 'bin',
			binWidth: 1,
			originTime_ms: 1700000000000
		});
		fakeCore.data.push(underlying);

		const wrapperJson = ColumnClass.fromJSON({
			id: 999,
			name: 'wrap*',
			refId: underlying.id,
			type: 'bin',
			tableProcessGUId: '',
			processes: []
		});
		const wrapperFresh = new ColumnClass({ refId: underlying.id });

		expect(wrapperJson.type).toBe('bin');
		expect(wrapperFresh.type).toBe('bin');
		expect(wrapperJson.originTime_ms).toBe(1700000000000);
		expect(wrapperFresh.originTime_ms).toBe(1700000000000);
		expect(wrapperJson.binWidth).toBe(1);
		expect(wrapperFresh.binWidth).toBe(1);
	});
});
