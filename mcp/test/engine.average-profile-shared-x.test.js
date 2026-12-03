// Average Profile with several y on one x writes ONE x column of bin times, so every series
// must be folded from the same origin (study 47, 2026-12-03): the same 24 h cosine peaking at
// 06:00 in two columns, the second blank for its first 9 h, peaked at x 6.5 and 21.5. For every
// phase reference, sampling and delay, each series' profile must peak where the first does.
import { beforeAll, describe, expect, it } from 'vitest';
import { AncirSession, ensureRegistry } from '../src/engine/session.js';

beforeAll(async () => {
	await ensureRegistry();
}, 60000);

const H = 3600000;
const argmax = (a) => a.reduce((bi, v, i) => (v > a[bi] ? i : bi), 0);

describe('Average Profile: series that start later share the x column', () => {
	let k = 0;
	for (const [label, type] of [
		['number x', 'number'],
		['time x', 'time']
	]) {
		for (const ref of ['start', 'clock']) {
			if (type === 'number' && ref === 'clock') continue;
			for (const dt of [0.25, 1]) {
				for (const delay of [0.25, 9, 13.5]) {
					it(`${label}, ${ref}, ${dt} h sampling, second series ${delay} h later`, async () => {
						const s = new AncirSession(`ap-${k++}`);
						const n = Math.round((5 * 24) / dt);
						const h = Array.from({ length: n }, (_, i) => i * dt);
						const cos = h.map((v) => Math.cos((2 * Math.PI * (v - 6)) / 24));
						const late = cos.map((v, i) => (h[i] < delay ? null : v));
						const x =
							type === 'time'
								? { name: 't', type: 'time', values: h.map((v) => Date.UTC(2024, 0, 1) + v * H) }
								: { name: 't', values: h };
						s.importColumns([x, { name: 'a', values: cos }, { name: 'b', values: late }]);
						const r = await s.runTableProcess('AverageProfile', {
							xIN: 't',
							yIN: ['a', 'b'],
							nBins: 24,
							phaseReference: ref
						});
						expect(r.valid, r.error).toBe(true);
						const col = (key) => s.getColumnData(r.outputs.find((o) => o.key === key).columnId);
						const keys = r.outputs.map((o) => o.key).filter((kk) => kk.startsWith('avgprof_'));
						const x0 = col('avgprofx');
						const pa = col(keys[0]);
						const pb = col(keys[1]);
						expect(x0[argmax(pb)]).toBe(x0[argmax(pa)]);
						// The peak is at 06:00 (bin 06:00 to 07:00, centre 6.5).
						expect(x0[argmax(pa)]).toBeCloseTo(6.5, 6);
					});
				}
			}
		}
	}
});
