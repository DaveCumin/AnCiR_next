// @ts-nocheck
// Guard: the sessions the companion textbook links to exist, load, and still compute the
// numbers the book quotes.
//
// The book (ANALYSIS_BOOK, LaTeX, not in this repo) prints "Run it in AnCiR" boxes whose URL is
// \ancirlink{<file>} (a gallery demo, static/sessions/demos/) or \ancirbooklink{<file>} (a book
// session, static/sessions/book/, minted by generateBookSessions.svelte.test.js). A printed URL
// cannot be fixed after the fact, so:
//
//   1. CITATIONS (only where the book's sources are on this machine: set ANCIR_BOOK_DIR, or keep
//      the book at ../../ANALYSIS_BOOK from the repo, its place beside the main checkout; skipped
//      cleanly elsewhere, CI and Cloudflare included). Every file the book cites, by macro or as
//      a \texttt{demo-...json} name, exists. Once the book uses \ancirbooklink, every book
//      session must be cited, and the macro must point at sessions/book/.
//   2. NUMBERS (always). Every book session loads through the real importJson into the real
//      views, and the values the book quotes for it are what the app computes after the load.
//      The expected values are the book's, typed here with the place they are quoted; a change
//      that moves one of them breaks a printed sentence, so it fails here first.
//
// WHEN THIS FAILS on a number: do not regenerate to make it pass. Either the app changed what
// it computes (decide whether the change is right; if so the BOOK needs the new number) or the
// session changed. Regenerate the sessions only for a deliberate change:
//     GEN_BOOK=1 npx vitest run src/lib/_demos/generateBookSessions.svelte.test.js
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import { flushSync, tick } from 'svelte';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { core, appConsts, appState, pushObj } from '$lib/core/core.svelte.js';
import { getColumnById } from '$lib/core/Column.svelte';
import { TableProcess } from '$lib/core/TableProcess.svelte';
import { _resetComputeOwners } from '$lib/core/computeOwners.svelte.js';
import { resetSession } from '$lib/core/sessionLoad.svelte.js';
import { importJson } from '$lib/components/iconActions/Setting.svelte';
import { history } from '$lib/core/opHistory.svelte.js';
import { paramDiffWatcher } from '$lib/core/paramDiffWatcher.svelte.js';
import { loadProcesses } from '$test/processRegistry.js';
import { loadPlots } from '$test/plotRegistry.js';
import { loadTableProcesses } from '$test/tableProcessRegistry.js';
import { setWorkerFactory } from '$lib/workers/workerPool.js';
import { columnClock, clockDstChanges } from '$lib/core/columnTimeZone.js';
import { binDstNote } from '$lib/utils/time/dstNotes.js';
import { quantileType7 } from '$lib/utils/sampleStats.js';
import { periodogramCompute } from '$lib/utils/periodogram.worker-task.js';
import AppViews from '$lib/components/views/__fixtures__/AppViews.svelte';

const REPO = process.cwd();
const DEMO_DIR = join(REPO, 'static/sessions/demos');
const BOOK_SESSION_DIR = join(REPO, 'static/sessions/book');
const BOOK_ROOT = process.env.ANCIR_BOOK_DIR ?? join(REPO, '..', '..', 'ANALYSIS_BOOK');
const HAVE_BOOK = existsSync(join(BOOK_ROOT, 'chapters'));

const index = JSON.parse(readFileSync(join(BOOK_SESSION_DIR, 'index.json'), 'utf8'));

// --- 1. citations ------------------------------------------------------------------------------
/** Every .tex file of the book's text. */
function bookTex() {
	const files = [];
	for (const dir of ['chapters', 'appendices', 'frontmatter']) {
		const d = join(BOOK_ROOT, dir);
		if (!existsSync(d)) continue;
		for (const f of readdirSync(d).sort()) {
			if (f.endsWith('.tex') && !f.includes('[conflicted]')) files.push(join(d, f));
		}
	}
	return files;
}

/** `[{ file, line, macro, name }]` for every cited session in the book's text. */
function citations() {
	const out = [];
	const re = /\\(ancirlink|ancirbooklink)\{([^}]+)\}|\\texttt\{(demo-[^}]+?\.json)\}/g;
	for (const path of bookTex()) {
		const lines = readFileSync(path, 'utf8').split('\n');
		lines.forEach((text, i) => {
			if (/^\s*%/.test(text)) return;
			for (const m of text.matchAll(re)) {
				const macro = m[1] ?? 'texttt';
				// \texttt{} escapes the underscore and hyphenation hints; a file name never has them.
				const name = (m[2] ?? m[3]).replace(/\\_/g, '_').replace(/\\-/g, '');
				// A placeholder in prose ("demo-NAME.json"), not a file.
				if (/[A-Z]/.test(name)) continue;
				out.push({ file: path.slice(BOOK_ROOT.length + 1), line: i + 1, macro, name });
			}
		});
	}
	return out;
}

describe.skipIf(!HAVE_BOOK)('the book cites only sessions that exist', () => {
	const cited = HAVE_BOOK ? citations() : [];

	it('finds the book’s citations (guards against the parser going blind)', () => {
		expect(cited.filter((c) => c.macro === 'ancirlink').length).toBeGreaterThan(20);
	}, 60_000);

	it('every cited gallery demo exists', () => {
		const missing = cited
			.filter((c) => c.macro !== 'ancirbooklink')
			.filter((c) => !existsSync(join(DEMO_DIR, c.name)))
			.map((c) => `${c.file}:${c.line} ${c.name}`);
		expect(missing).toEqual([]);
	}, 60_000);

	it('every cited book session exists', () => {
		const missing = cited
			.filter((c) => c.macro === 'ancirbooklink')
			.filter((c) => !existsSync(join(BOOK_SESSION_DIR, c.name)))
			.map((c) => `${c.file}:${c.line} ${c.name}`);
		expect(missing).toEqual([]);
	}, 60_000);

	it('once the book links book sessions, it links every one, through sessions/book/', () => {
		const booklinks = cited.filter((c) => c.macro === 'ancirbooklink');
		if (booklinks.length === 0) return; // the book has not adopted \ancirbooklink yet
		const styles = readFileSync(join(BOOK_ROOT, 'preamble', 'styles.tex'), 'utf8');
		expect(styles).toMatch(/\\newcommand\{\\ancirbooklink\}\[1\]\{[^\n]*\/sessions\/book\/#1\}/);
		const named = new Set(booklinks.map((c) => c.name));
		expect(index.sessions.map((s) => s.file).filter((f) => !named.has(f))).toEqual([]);
	}, 60_000);
});

// --- 2. numbers --------------------------------------------------------------------------------
class ThrowOnPost {
	postMessage() {
		throw new Error('synchronous compute in tests');
	}
	terminate() {}
}

async function settle(rounds = 8) {
	for (let i = 0; i < rounds; i++) {
		flushSync();
		await tick();
		await new Promise((r) => setTimeout(r, 20));
	}
	flushSync();
}

async function load(file) {
	appState.view = 'canvas';
	render(AppViews);
	await settle(2);
	await importJson(JSON.parse(readFileSync(join(BOOK_SESSION_DIR, file), 'utf8')));
	await settle();
}

const node = (displayName) => {
	const n = core.tableProcesses.find((tp) => tp.displayName === displayName);
	if (!n) throw new Error(`no node "${displayName}"`);
	return n;
};
const data = (id) => Array.from(getColumnById(id)?.getData() ?? []);
const first = (id) => data(id)[0];
const colNamed = (name) => {
	const c = core.data.find((cc) => (cc.customName ?? cc.name) === name);
	if (!c) throw new Error(`no column "${name}"`);
	return c;
};
/**
 * The values of the output of the free process `name` (Remove Outliers, Remove Trend, ...) whose
 * args satisfy `match`. A process output's name is the app's, not the generator's, after a load.
 */
const processOutput = (name, match) => {
	const p = core.orphanProcesses.find((pp) => pp.name === name && match(pp.args));
	if (!p) throw new Error(`no ${name} node matching ${match}`);
	return data(core.data.find((c) => c.producerNodeId === `process_${p.id}`).id);
};
const round = (v, dp) => Number(Number(v).toFixed(dp));

/** A table process run headless on loaded columns (for the settings a box asks the reader to try). */
async function run(name, args) {
	const tp = new TableProcess({ name, args }, null);
	pushObj(tp);
	await tp.doProcess();
	return tp;
}

/** The highest local maximum of a periodogram within [lo, hi]: { period, power }. */
function peakIn(res, lo, hi) {
	let best = null;
	for (let i = 1; i < res.x.length - 1; i++) {
		const p = res.x[i];
		if (p < lo || p > hi) continue;
		if (res.y[i] >= res.y[i - 1] && res.y[i] >= res.y[i + 1] && (!best || res.y[i] > best.power)) {
			best = { period: p, power: res.y[i] };
		}
	}
	return best;
}

beforeAll(async () => {
	appConsts.processMap = await loadProcesses();
	appConsts.plotMap = await loadPlots();
	appConsts.tableProcessMap = await loadTableProcesses();
	setWorkerFactory(() => new ThrowOnPost());
	history.init();
});
afterEach(() => {
	cleanup();
	paramDiffWatcher._disposeForTests();
	_resetComputeOwners();
	resetSession();
	appState.canvasSelectedNodeId = null;
	history.clear();
});

describe('book sessions load and compute what the book says', () => {
	it('index.json lists exactly the session files in the folder', () => {
		const files = readdirSync(BOOK_SESSION_DIR)
			.filter((f) => f.endsWith('.json') && f !== 'index.json' && !f.includes('[conflicted]'))
			.sort();
		expect(index.sessions.map((s) => s.file).sort()).toEqual(files);
		expect(index.count).toBe(files.length);
	}, 60_000);

	it('ch03 aliasing: one analysis per record; peaks at 24.0 h, and 24.0 and 28.4 h of equal height', async () => {
		await load('book-ch03-aliasing.json');
		const fine = node('Rhythmicity Analysis: 30 min record');
		const slow = node('Rhythmicity Analysis: 13 h record');
		// "960 rows, 20 days" and "36 rows".
		expect(data(fine.args.xIN)).toHaveLength(960);
		expect(data(slow.args.xIN)).toHaveLength(36);
		// "the 30-minute record peaks at 24.0 h"
		expect(round(first(fine.args.out.stat_peak_period), 1)).toBe(24.0);
		// "the 13-hour record has peaks of equal height near 24.0 and 28.4 h"
		const res = periodogramCompute({
			method: 'Lomb-Scargle',
			xData: data(slow.args.xIN),
			yData: data(slow.args.yIN[0]),
			periodMin: 10,
			periodMax: 40,
			periodSteps: 0.05,
			binSize: 0.25,
			chiSquaredAlpha: 0.05,
			background: 'white'
		});
		const a = peakIn(res, 23, 25);
		const b = peakIn(res, 27, 30);
		expect(round(a.period, 1)).toBe(24.0);
		expect(Math.abs(b.period - 28.4)).toBeLessThanOrEqual(0.1);
		expect(Math.min(a.power, b.power) / Math.max(a.power, b.power)).toBeGreaterThan(0.97);
		// The node reports one of the two.
		const reported = first(slow.args.out.stat_peak_period);
		expect([a.period, b.period]).toContain(reported);
		// "1/|1/24 - 1/13| is 28.4"
		expect(round(1 / Math.abs(1 / 24 - 1 / 13), 1)).toBe(28.4);
	}, 60_000);

	it('ch03 aliasing, the build-it-yourself experiment: 22 h sampling over 44 days gives about 48 values and a wave near 264 h', async () => {
		const sim = (samplingPeriod_hours) =>
			run('SimulatedData', {
				startTime: Date.UTC(2024, 0, 1),
				seed: 1,
				sections: [
					{
						duration_hours: 1056,
						rhythmPeriod_hours: 24,
						rhythmPhase_hours: 0,
						rhythmAmplitude: 100,
						noiseEnabled: true,
						noiseMode: 'multiply',
						noiseAmplitude: 1,
						alphaFraction: 0.5
					}
				],
				samplingPeriod_hours,
				out: { time: -1, values: -1 }
			});
		const ra = async (s) =>
			run('RhythmicityAnalysis', {
				xIN: s.args.out.time,
				yIN: [s.args.out.values],
				analysis: 'periodogram',
				pgMethod: 'Lomb-Scargle',
				periodMin: 100,
				periodMax: 400,
				periodStep: 1,
				pgBinSize: 0.25,
				pgAlpha: 0.05,
				preProcesses: [],
				out: { stat_peak_period: -1, stat_peak_pvalue: -1 }
			});
		const slow = await sim(22);
		expect(Math.abs(data(slow.args.out.values).length - 48)).toBeLessThanOrEqual(1);
		const slowRa = await ra(slow);
		// "a slow wave that repeats about every 264 h (11 days)": 1/|1/22 - 1/24| = 264.
		expect(Math.abs(first(slowRa.args.out.stat_peak_period) - 264)).toBeLessThanOrEqual(15);
		expect(first(slowRa.args.out.stat_peak_pvalue)).toBeLessThan(0.05);
		// "Change the sampling period to 2 h and the 11-day wave disappears."
		const fast = await ra(await sim(2));
		expect(first(fast.args.out.stat_peak_pvalue)).toBeGreaterThan(0.05);
	}, 60_000);

	it('ch04 time zones: the change on 27 Oct 2024 is noted, and rows, days and daily bins start at 23:00 after it', async () => {
		await load('book-ch04-time-zones.json');
		const zoned = colNamed('time (Europe/London)');
		const asWritten = colNamed('time (as written)');
		expect(zoned.timeZone).toBe('Europe/London');
		expect(asWritten.timeZone ?? null).toBeNull();
		// As written: the clock times stay as the file wrote them, so the repeated 01:00 is one time.
		const w = data(asWritten.id);
		expect(new Set(w).size).toBe(w.length - 1);
		// In the zone: read in order, every row is a distinct hour.
		const z = data(zoned.id);
		expect(new Set(z).size).toBe(z.length);
		expect(z.slice(1).every((v, i) => v - z[i] === 3600000)).toBe(true);
		const clock = columnClock(zoned);
		const changes = clockDstChanges(clock, z[0], z[z.length - 1]);
		expect(changes).toHaveLength(1);
		// Actogram rows (24 h of elapsed time) start an hour off local midnight after it.
		const acto = core.plots.find((p) => p.name === 'Actogram: time read in Europe/London');
		expect(acto.plot.dstNote).toMatch(/ended on 27 Oct 2024/);
		expect(acto.plot.dstNote).toMatch(/rows after it start at 23:00 local time/);
		const actoAsWritten = core.plots.find((p) => p.name === 'Actogram: time read as written');
		expect(actoAsWritten.plot.dstNote ?? null).toBeNull();
		// Nonparametric RA days: the same note.
		const npcra = node('Nonparametric RA: days from midnight');
		expect(npcra.warnings.some((t) => /27 Oct 2024/.test(t))).toBe(true);
		// Bin Data: daily bins move by the hour, hourly bins keep their clock times.
		const binNote = (hours) =>
			binDstNote(clock, changes, { firstEdge: z[0], stepHrs: hours, binHrs: hours });
		expect(binNote(24)).toMatch(/bins after it start at 23:00 local time/);
		expect(binNote(1)).toBeNull();
		expect(node('Bin Data: daily (24 h)').args.binSize).toBe(24);
		expect(node('Bin Data: hourly (1 h)').args.binSize).toBe(1);
	}, 60_000);

	it('ch04 preprocessing: on the seven counts the fences are 8 and 20, so IQR removes 250 and the z-score rule keeps it', async () => {
		await load('book-ch04-preprocessing.json');
		const counts = colNamed('count');
		expect(data(counts.id)).toEqual([12, 15, 11, 14, 13, 16, 250]);
		// Box: z-score threshold 3 and IQR multiplier 1.5 are the node's defaults.
		const defaults = appConsts.processMap.get('OutlierRemoval').defaults;
		expect(defaults.get('zThreshold').val).toBe(3);
		expect(defaults.get('iqrMultiplier').val).toBe(1.5);
		const v = data(counts.id);
		const q1 = quantileType7(v, 0.25);
		const q3 = quantileType7(v, 0.75);
		expect([q1 - 1.5 * (q3 - q1), q3 + 1.5 * (q3 - q1)]).toEqual([8, 20]);
		const finite = (a) => a.filter((x) => typeof x === 'number' && Number.isFinite(x));
		const onCounts = (method) => (args) => args.inIN?.[0] === counts.id && args.method === method;
		expect(finite(processOutput('OutlierRemoval', onCounts('zscore')))).toEqual(v);
		expect(finite(processOutput('OutlierRemoval', onCounts('iqr')))).toEqual([
			12, 15, 11, 14, 13, 16
		]);
		// The chain: the three spikes go, the gap is filled, binned to 2 h, smoothed.
		expect(finite(data(colNamed('signal').id))).toHaveLength(237);
		const onResiduals = (args) => args.inIN?.[0] !== counts.id;
		expect(finite(processOutput('OutlierRemoval', onResiduals))).toHaveLength(234);
		expect(finite(data(colNamed('gaps filled').id))).toHaveLength(240);
		expect(finite(data(colNamed('2 h means').id))).toHaveLength(120);
		expect(finite(data(colNamed('smoothed').id)).length).toBeGreaterThan(100);
	}, 60_000);

	it('ch06 surrogates: the node defaults the box states, and the session runs them with 199 surrogates', async () => {
		const d = appConsts.tableProcessMap.get('SurrogateTest').defaults;
		expect(d.get('nSurrogates').val).toBe(199);
		expect(d.get('method').val).toBe('block');
		expect(d.get('blockLengthHours').val).toBe(12);
		expect([d.get('periodMin').val, d.get('periodMax').val]).toEqual([20, 28]);
		await load('book-ch06-surrogates.json');
		const st = node('Surrogate Test');
		expect(st.args).toMatchObject({
			method: 'block',
			nSurrogates: 199,
			blockLengthHours: 12,
			periodMin: 20,
			periodMax: 28
		});
		// With 199 surrogates the smallest p is 1/200 (ch17: "cannot return a p-value below 0.005").
		expect(first(st.args.out.pvalue)).toBeCloseTo(0.005, 10);
	}, 60_000);

	it('ch10 several components: free periods 12.00 and 6.70 h in A, 12.40 and 6.70 h in B; LS peak 24 h', async () => {
		await load('book-ch10-several-components.json');
		const ra = node('Rhythmicity Analysis: Lomb-Scargle, 2 to 30 h');
		expect([ra.args.periodMin, ra.args.periodMax]).toEqual([2, 30]);
		expect(data(ra.args.out.stat_peak_period).map((p) => round(p, 0))).toEqual([24, 24]);
		const fixed = node('Cosinor: fixed 24 h, 2 harmonics');
		expect(fixed.args).toMatchObject({ useFixedPeriod: true, fixedPeriod: 24, nHarmonics: 2 });
		const free = node('Cosinor: free periods, 3 curves');
		expect(free.args).toMatchObject({ useFixedPeriod: false, Ncurves: 3 });
		// Text, step 3: 12.00 h in A, 12.40 h in B, 6.700 h for the ultradian component in both.
		const c2 = data(free.args.out.period_c2);
		const c3 = data(free.args.out.period_c3);
		expect(round(c2[0], 2)).toBe(12.0);
		expect(round(c2[1], 2)).toBe(12.4);
		expect(c3.map((p) => round(p, 2))).toEqual([6.7, 6.7]);
		expect(data(free.args.out.period).map((p) => round(p, 0))).toEqual([24, 24]);
	}, 60_000);

	it('ch14 PRC: R² of 40%, 88% and 89% for one, two and three harmonics; the curve’s delay, advance and crossover', async () => {
		await load('book-ch14-prc.json');
		const cos = node('Cosinor: PRC, fixed 24 h, 2 harmonics');
		expect(cos.args).toMatchObject({ useFixedPeriod: true, fixedPeriod: 24, nHarmonics: 2 });
		expect(data(cos.args.xIN)).toHaveLength(48);
		expect(round(first(cos.args.out.rsquared), 2)).toBe(0.88);
		// "The node's rsquared output lets you compare one, two, and three harmonics."
		const r2 = async (nHarmonics) =>
			first(
				(
					await run('Cosinor', {
						...JSON.parse(JSON.stringify(cos.args)),
						nHarmonics,
						out: { cosinorx: -1, rsquared: -1 }
					})
				).args.out.rsquared
			);
		expect(round(await r2(1), 2)).toBe(0.4);
		expect(round(await r2(3), 2)).toBe(0.89);
		// "maximum delay at CT 14.5 (-1.72 h), maximum advance at CT 21.6 (+1.49 h), crossover CT 18.2"
		const x = data(cos.args.out.cosinorx);
		const y = data(cos.args.out[`cosinory_${cos.args.yIN[0]}`]);
		const iMin = y.indexOf(Math.min(...y));
		const iMax = y.indexOf(Math.max(...y));
		expect(round(x[iMin], 1)).toBe(14.5);
		expect(round(y[iMin], 2)).toBe(-1.72);
		expect(round(x[iMax], 1)).toBe(21.6);
		expect(round(y[iMax], 2)).toBe(1.49);
		const iCross = x.findIndex((v, i) => i > iMin && y[i] >= 0);
		expect(
			round(
				x[iCross - 1] +
					(-y[iCross - 1] / (y[iCross] - y[iCross - 1])) * (x[iCross] - x[iCross - 1]),
				1
			)
		).toBe(18.2);
	}, 60_000);

	it('ch15 DLMO: the Crossing node reports 22:00; the interpolated onset is 21:39', async () => {
		await load('book-ch15-dlmo.json');
		const cr = node('Crossing: melatonin at or above 3 pg/mL');
		expect(first(cr.args.out.crossing)).toBe(22);
		expect(first(cr.args.out.count)).toBe(1);
		// Eq. ch15-dlmo-interp: 21.5 + 0.3 x 0.5 = 21.65 h = 21:39.
		const t = data(cr.args.xIN);
		const y = data(cr.args.yIN[0]);
		const i = y.findIndex((v) => v >= 3);
		const onset = t[i - 1] + ((3 - y[i - 1]) / (y[i] - y[i - 1])) * (t[i] - t[i - 1]);
		expect(round(onset, 2)).toBe(21.65);
		expect(Math.round((onset % 1) * 60)).toBe(39);
	}, 60_000);

	it('ch17 tour: on a red-noise record the independent-noise tests call the peak significant and the AR(1) null does not', async () => {
		await load('book-ch17-tests-disagree.json');
		const y = data(colNamed('record (red noise)').id);
		expect(y).toHaveLength(336);
		const m = y.reduce((s, v) => s + v, 0) / y.length;
		let num = 0;
		let den = 0;
		for (let i = 0; i < y.length; i++) {
			den += (y[i] - m) ** 2;
			if (i > 0) num += (y[i] - m) * (y[i - 1] - m);
		}
		expect(num / den).toBeGreaterThan(0.75);
		const ra = node('Rhythmicity Analysis: white-noise p');
		const peak = first(ra.args.out.stat_peak_period);
		expect(peak).toBeGreaterThan(20);
		expect(peak).toBeLessThan(28);
		expect(first(ra.args.out.stat_peak_pvalue)).toBeLessThan(0.05);
		expect(first(node('Cosinor: fixed 24 h').args.out.pvalue)).toBeLessThan(0.05);
		expect(first(node('Surrogate Test: shuffle').args.out.pvalue)).toBeLessThan(0.05);
		expect(first(node('Surrogate Test: AR(1) red noise').args.out.pvalue)).toBeGreaterThan(0.3);
	}, 60_000);

	it('ch17 reproducible record: cleaning by nodes, seeds set, a sensitivity copy that differs in one setting, the version noted', async () => {
		const json = JSON.parse(
			readFileSync(join(BOOK_SESSION_DIR, 'book-ch17-reproducible-record.json'), 'utf8')
		);
		await load('book-ch17-reproducible-record.json');
		const procs = core.orphanProcesses.map((p) => p.name).sort();
		expect(procs).toEqual(['OutlierRemoval', 'RemoveTrend']);
		const names = core.tableProcesses.map((tp) => tp.name);
		for (const n of ['Interpolate', 'BinnedData', 'Cosinor', 'SurrogateTest']) {
			expect(names).toContain(n);
		}
		const main = node('Cosinor: 60 min bins (permutation seed 2024)');
		const sens = node('Cosinor: 15 min bins (permutation seed 2024)');
		for (const c of [main, sens]) {
			expect(c.args).toMatchObject({ permuteTest: true, permutationSeed: 2024 });
			expect(first(c.args.out.perm_pvalue)).toBeLessThan(0.05);
		}
		expect(node('Surrogate Test: AR(1), seed 12345').args.seed).toBe(12345);
		// The two branches differ in the bin size only.
		const b60 = node('Bin Data: 60 min').args;
		const b15 = node('Bin Data: 15 min').args;
		const strip = ({ binSize, stepSize, out, ...rest }) => rest; // eslint-disable-line no-unused-vars
		expect(strip(b15)).toEqual(strip(b60));
		expect([b60.binSize, b15.binSize]).toEqual([1, 0.25]);
		// The note names the version the session was built with.
		expect(core.notes.some((n) => n.text.includes(`AnCiR ${json.version}`))).toBe(true);
	}, 60_000);
});
