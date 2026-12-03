// Crossing through the headless engine, as a script meets it (exemplar studies 53 and 54,
// 2026-12-03): a rule that never fires keeps its `crossing` output (empty, count 0) instead of
// the output vanishing, and a series that starts true has no crossing at its first sample.
import { beforeAll, describe, expect, it } from 'vitest';
import { AncirSession, ensureRegistry } from '../src/engine/session.js';

beforeAll(async () => {
	await ensureRegistry();
}, 120000);

const keys = (res) => res.outputs.map((o) => o.key).sort();
const idOf = (imported, name) => (imported.columns ?? imported).find((c) => c.name === name).id;
const out = (res, key) => res.outputs.find((o) => o.key === key);

describe('Crossing in the engine', () => {
	it('nothing fires: valid, with an empty crossing output and a count of 0', async () => {
		const s = new AncirSession('crossing-none');
		const imp = s.importColumns([
			{ name: 'x', values: [1, 2, 3] },
			{ name: 'y', values: [0, 0, 0] }
		]);
		const res = await s.runTableProcess('Crossing', {
			xIN: 'x',
			yIN: ['y'],
			groups: [[{ target: idOf(imp, 'y'), isOperator: '>=', source: -1, value: 5 }]],
			persistence: 1
		});
		expect(res.valid).toBe(true);
		expect(keys(res)).toEqual(['breach', 'count', 'crossing']);
		expect(out(res, 'crossing').length).toBe(0);
		expect(out(res, 'count').preview).toEqual([0]);
		// And it survives the export.
		const tp = s.exportSessionObject().tableProcesses.find((t) => t.id === res.tableProcessId);
		expect(tp.args.out.crossing).toBe(out(res, 'crossing').columnId);
	});

	it('x = [0,1,2,3], y = [1,1,-1,1], y > 0: one crossing, at 3', async () => {
		const s = new AncirSession('crossing-start');
		const imp = s.importColumns([
			{ name: 'x', values: [0, 1, 2, 3] },
			{ name: 'y', values: [1, 1, -1, 1] }
		]);
		const res = await s.runTableProcess('Crossing', {
			xIN: 'x',
			yIN: ['y'],
			groups: [[{ target: idOf(imp, 'y'), isOperator: '>', source: -1, value: 0 }]]
		});
		expect(res.valid).toBe(true);
		expect(out(res, 'crossing').preview).toEqual([3]);
		expect(out(res, 'count').preview).toEqual([1]);
	});
});
