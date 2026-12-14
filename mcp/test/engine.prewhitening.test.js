// Prewhitening through the headless engine, as an MCP caller meets it: the ports follow
// maxComponents (paramOutKeys), the per-y model and residual families are seeded, and the
// Refinetti et al. (2007) Table II series gives 24.0 and 24.8 h.
import { beforeAll, describe, expect, it } from 'vitest';
import { AncirSession, ensureRegistry } from '../src/engine/session.js';

beforeAll(async () => {
	await ensureRegistry();
}, 120000);

const out = (res, key) => res.outputs.find((o) => o.key === key);

function tableTwo() {
	let a = 20071;
	const rng = () => {
		a |= 0;
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	const t = Array.from({ length: 336 }, (_, k) => k + 1);
	const y = t.map(
		(i) =>
			100 +
			10 * Math.cos((2 * Math.PI * i) / 24 - Math.PI) +
			2 * Math.cos((2 * Math.PI * i) / 24.8 - Math.PI) +
			5 * (rng() - 0.5)
	);
	return { t, y };
}

describe('Prewhitening in the engine', () => {
	it('two components, one port set per component asked for, model and residuals', async () => {
		const s = new AncirSession('prewhitening');
		const { t, y } = tableTwo();
		s.importColumns([
			{ name: 'hour', values: t },
			{ name: 'y', values: y }
		]);
		const res = await s.runTableProcess('Prewhitening', {
			xIN: 'hour',
			yIN: ['y'],
			maxComponents: 2
		});
		expect(res.valid).toBe(true);
		const keys = res.outputs.map((o) => o.key);
		expect(keys).toEqual(expect.arrayContaining(['n_components', 'mesor', 'period_c1', 'fap_c2']));
		expect(keys).not.toContain('period_c3');
		expect(keys.some((k) => k.startsWith('prewhitenfit_'))).toBe(true);
		expect(keys.some((k) => k.startsWith('resid_'))).toBe(true);
		expect(out(res, 'n_components').preview).toEqual([2]);
		expect(out(res, 'period_c1').preview[0]).toBeCloseTo(24, 1);
		expect(Math.abs(out(res, 'period_c2').preview[0] - 24.8)).toBeLessThan(0.3);
		// And the export keeps the ports.
		const tp = s.exportSessionObject().tableProcesses.find((x) => x.id === res.tableProcessId);
		expect(tp.args.out.period_c2).toBe(out(res, 'period_c2').columnId);
	});
});
