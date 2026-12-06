// @ts-nocheck
// The double-logistic fit gives the same answer in every JavaScript engine.
//
// Study 53 (Evans 2015, 2026-12-04): a session built by the headless engine (Node 24) and
// recomputed in the app (Chrome 147) differed in 64 moving double-logistic columns. Same
// code, same data: the engines' Math.exp and Math.log differ in the last bit for some
// arguments, and the Levenberg-Marquardt stopping rule turned that bit into a different
// reported fit in flat windows. The fit now uses utils/portableMath.js (fdlibm exp and log,
// the same bits everywhere). Here "another engine" is simulated by moving Math.exp and
// Math.log one unit in the last place for about one argument in four.
import { describe, it, expect, afterEach } from 'vitest';
import { fitDoubleLogistic } from './doublelogistic.js';

const nativeExp = Math.exp;
const nativeLog = Math.log;
const f64 = new Float64Array(1);
const u32 = new Uint32Array(f64.buffer);
function nudge(v, arg) {
	if (!Number.isFinite(v) || v === 0 || Number.isInteger(v)) return v;
	f64[0] = arg;
	if (((u32[0] ^ u32[1]) & 3) !== 0) return v;
	f64[0] = v;
	u32[0] = (u32[0] + 1) >>> 0;
	if (u32[0] === 0) u32[1] = (u32[1] + 1) >>> 0;
	return f64[0];
}
function otherEngine() {
	Math.exp = (a) => nudge(nativeExp(a), a);
	Math.log = (a) => nudge(nativeLog(a), a);
}
function ownEngine() {
	Math.exp = nativeExp;
	Math.log = nativeLog;
}
afterEach(ownEngine);

// Mouse m360, protocol day 101 (one 24 h window of 10-min wheel counts) from the study 53
// exemplar. Short bursts on a zero floor: the fit's optimum is flat, and before the fix the
// simulated engine moved the mesor from -90.6 to -78.7 and the offset by 1.6 h.
const T = Array.from({ length: 144 }, (_, i) => Number((2424 + i / 6).toFixed(4)));
// prettier-ignore
const Y = [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,180,367,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,186,528,498,401,319,179,201,511,362,408,352,482,207,0,257,423,236,0,0,0,0,0,0,0,0,0,0,412,303,360,199,0,0,0,0,0,0,0,92,73,555,151,485,99,457,299,208,329,40,50,0,0,0,7,0,0,237,103,73,6,0,0,0,0,0,0,28,417,396,54,104,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0];

const FITS = {
	'periodic, fixed period (Moving Analysis, study 53)': {
		periodic: true,
		fixPeriod: true,
		fixedPeriod: 24
	},
	'periodic, free period': { periodic: true },
	'not periodic': { periodic: false }
};

describe('fitDoubleLogistic does not depend on the engine Math.exp / Math.log', () => {
	it('the simulated engine really differs', () => {
		const xs = Array.from({ length: 400 }, (_, i) => -20 + i * 0.1003);
		const own = xs.map(Math.exp);
		otherEngine();
		const other = xs.map(Math.exp);
		ownEngine();
		expect(own.filter((v, i) => v !== other[i]).length).toBeGreaterThan(50);
	});

	for (const [label, opts] of Object.entries(FITS)) {
		it(label, () => {
			ownEngine();
			const a = fitDoubleLogistic(T, Y, opts);
			otherEngine();
			const b = fitDoubleLogistic(T, Y, opts);
			ownEngine();
			expect(a).not.toBeNull();
			expect(b.parameters).toEqual(a.parameters);
			expect(b.rSquared).toBe(a.rSquared);
			expect(b.rmse).toBe(a.rmse);
		});
	}
});
