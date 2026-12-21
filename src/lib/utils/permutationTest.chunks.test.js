// @ts-nocheck
// The permutation test cut into chunks (permutationTest.js, "The same test in chunks") is
// the serial test: the i-th permutation is the same shuffle, every permuted statistic is
// the same number in the same place, failed refits are skipped at the same places, and the
// p-value is the same count. For both schemes, any chunk size, any seed, with the chunks
// run in a scrambled order and their generator states sent through a structured clone, as
// they are on the way to a worker.
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
	permutationTest,
	permutationTestAsync,
	permutationObserved,
	permutationChunkStates,
	runPermutationChunk,
	combinePermutationChunks
} from '$lib/utils/permutationTest.js';
import {
	fitCurveModel,
	fitPermutationPValue,
	fitPermutationPlan,
	fitPermutationChunk,
	fitPermutationFinish,
	permutationArgs
} from '$lib/utils/fitFunction.js';
import { fitTrendSync } from '$lib/utils/trendfit.js';
import { permutationPlan, permutationChunk } from '$lib/utils/permutation.worker-task.js';
import { firstDifference } from '$test/parallelIdentity.js';

afterEach(() => vi.restoreAllMocks());

function wobble(i, k) {
	const v = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453;
	return v - Math.floor(v) - 0.5;
}
function series(n, k = 1) {
	const x = Array.from({ length: n }, (_, i) => i * 0.5);
	const y = x.map((t, i) => 2 + Math.cos((2 * Math.PI * t) / 24) + 0.8 * wobble(i, k));
	return { x, y };
}

/** A scrambled but fixed order of 0..n-1. */
const scrambled = (n) =>
	Array.from({ length: n }, (_, i) => i).sort(
		(a, b) => ((a * 7919 + 3) % 11) - ((b * 7919 + 3) % 11)
	);

/** The chunked test, as the pool runs it: plan, chunks in a scrambled order, combine. */
function chunkedTest(x, y, fitFn, options, chunkSize) {
	const head = permutationObserved(x, y, fitFn, options);
	if (head.early) return head.early;
	const chunks = structuredClone(permutationChunkStates(y, { ...options, chunkSize }));
	const parts = new Array(chunks.length);
	for (const i of scrambled(chunks.length)) {
		parts[i] = runPermutationChunk(x, y, fitFn, {
			statistic: options.statistic,
			scheme: options.scheme,
			blockLength: options.blockLength,
			state: chunks[i].state,
			count: chunks[i].count
		});
	}
	return combinePermutationChunks(parts, { ...options, observedStat: head.observedStat });
}

const linear = (x, y) => fitTrendSync(x, y, 'linear', 2);
const CHUNK_SIZES = [1, 2, 7, 50, 64, 199, 200, 5000];

describe('the chunked permutation test is the serial test', () => {
	it('draws the same shuffle at every position (the permuted series themselves)', () => {
		const { x, y } = series(40);
		for (const scheme of ['shuffle', 'block']) {
			const options = { nPermutations: 120, seed: 987, scheme, blockLength: 6 };
			const serialDraws = [];
			permutationTest(
				x,
				y,
				(xx, yy) => {
					serialDraws.push([...yy]);
					return linear(xx, yy);
				},
				options
			);
			serialDraws.shift(); // the observed fit
			for (const chunkSize of [1, 7, 50, 500]) {
				const chunks = permutationChunkStates(y, { ...options, chunkSize });
				const draws = new Array(120);
				for (const i of scrambled(chunks.length)) {
					let at = chunks[i].start;
					runPermutationChunk(
						x,
						y,
						(xx, yy) => {
							draws[at++] = [...yy];
							return linear(xx, yy);
						},
						{ scheme, blockLength: 6, state: chunks[i].state, count: chunks[i].count }
					);
				}
				expect(firstDifference(serialDraws, draws), `${scheme}, chunks of ${chunkSize}`).toBeNull();
			}
		}
	});

	const OPTION_SETS = [
		['defaults (999, seed 12345, R squared)', {}],
		['rmse', { statistic: 'rmse', nPermutations: 300, seed: 7 }],
		['a string seed', { nPermutations: 200, seed: '424242' }],
		['seed 0, negative and huge seeds', { nPermutations: 64, seed: 0 }],
		['a negative seed', { nPermutations: 64, seed: -17 }],
		['a seed beyond the generator range', { nPermutations: 64, seed: 2 ** 40 + 5 }],
		['a seed that is not a number', { nPermutations: 64, seed: 'abc' }],
		['one permutation', { nPermutations: 1, seed: 3 }],
		['block scheme', { nPermutations: 250, seed: 99, scheme: 'block', blockLength: 12 }],
		[
			'block scheme, ragged last block',
			{ nPermutations: 250, seed: 5, scheme: 'block', blockLength: 7 }
		]
	];
	for (const [label, options] of OPTION_SETS) {
		it(`every statistic and the p-value: ${label}`, () => {
			const { x, y } = series(61);
			const serial = permutationTest(x, y, linear, options);
			expect(serial.error).toBe(false);
			expect(serial.permutedStats.length).toBe(options.nPermutations ?? 999);
			for (const chunkSize of CHUNK_SIZES) {
				const got = chunkedTest(x, y, linear, options, chunkSize);
				expect(firstDifference(serial, got), `${label}, chunks of ${chunkSize}`).toBeNull();
			}
		});
	}

	it('the yielding version (permutationTestAsync) gives the same too', async () => {
		const { x, y } = series(61);
		const options = { nPermutations: 333, seed: 11, statistic: 'rmse' };
		const viaAsync = await permutationTestAsync(x, y, linear, options);
		expect(firstDifference(viaAsync, chunkedTest(x, y, linear, options, 40))).toBeNull();
	});

	it('refits that throw or give no finite statistic are skipped at the same places', () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { x, y } = series(30);
		// Fails by the CONTENT of the permuted series, so the same permutations fail everywhere.
		const flaky = (xx, yy) => {
			if (yy === y) return linear(xx, yy);
			const key = Math.floor(Math.abs(yy[0] * 1000)) % 5;
			if (key === 0) throw new Error('no fit');
			if (key === 1) return { rSquared: NaN, rmse: NaN };
			if (key === 2) return null;
			return linear(xx, yy);
		};
		const options = { nPermutations: 400, seed: 21 };
		const serial = permutationTest(x, y, flaky, options);
		expect(serial.permutedStats.length).toBeLessThan(400);
		expect(serial.permutedStats.length).toBeGreaterThan(100);
		const warnings = console.warn.mock.calls.map((c) => c[0]);
		for (const chunkSize of CHUNK_SIZES) {
			console.warn.mockClear();
			expect(firstDifference(serial, chunkedTest(x, y, flaky, options, chunkSize))).toBeNull();
			// The same one warning, counting the same failures.
			expect(console.warn.mock.calls.map((c) => c[0])).toEqual(warnings);
		}
	});

	it('no test at all: the same early result', () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const { x, y } = series(30);
		const cases = [
			[linear, { scheme: 'block', blockLength: 20 }], // fewer than two blocks
			[linear, { scheme: 'block', blockLength: null }],
			[() => null, {}],
			[
				() => {
					throw new Error('cannot fit');
				},
				{}
			],
			[() => ({ rSquared: NaN }), {}],
			[linear, { statistic: 'unknown' }]
		];
		for (const [fitFn, options] of cases) {
			const serial = permutationTest(x, y, fitFn, options);
			expect(serial.error).toBe(true);
			expect(firstDifference(serial, chunkedTest(x, y, fitFn, options, 50))).toBeNull();
		}
		expect(
			permutationChunkStates(y, { scheme: 'block', blockLength: 20, chunkSize: 5 })
		).toBeNull();
	});

	it('the chunks cover the permutations exactly once, in order', () => {
		const { y } = series(20);
		for (const [nPermutations, chunkSize] of [
			[999, 125],
			[10, 3],
			[10, 10],
			[10, 11],
			[1, 1],
			[0, 5]
		]) {
			const chunks = permutationChunkStates(y, { nPermutations, chunkSize });
			let next = 0;
			for (const c of chunks) {
				expect(c.start).toBe(next);
				expect(c.count).toBeGreaterThan(0);
				next += c.count;
			}
			expect(next).toBe(nPermutations);
		}
	});
});

describe("a fit node's permutation p-value in chunks is fitPermutationPValue", () => {
	/** As workers/pooledPermutation.js runs it, through the worker tasks and a structured clone. */
	function viaTasks(tt, yy, model, options, args, chunkSize) {
		const fit = { kind: 'curve', model, options };
		const plan = structuredClone(
			permutationPlan({ tt, yy, fit, args: permutationArgs(args), chunkSize })
		);
		if (plan.done) return plan.done;
		if (plan.early) return fitPermutationFinish(plan, []);
		const parts = new Array(plan.chunks.length);
		for (const i of scrambled(plan.chunks.length)) {
			const { statistic, scheme, blockLength } = plan.test;
			parts[i] = structuredClone(
				permutationChunk({
					tt,
					yy,
					fit,
					chunk: {
						statistic,
						scheme,
						blockLength,
						state: plan.chunks[i].state,
						count: plan.chunks[i].count
					}
				})
			);
		}
		return fitPermutationFinish(plan, parts);
	}

	const { x: tt, y: yy } = series(96, 4);
	const FIXED = { useFixedPeriod: true, fixedPeriod: 24, nHarmonics: 1, Ncurves: 1, alpha: 0.05 };
	const CASES = [
		['cosinor, fixed period, shuffle', 'cosinor', FIXED, { nPermutations: 199 }],
		[
			'cosinor, fixed period, block',
			'cosinor',
			FIXED,
			{ nPermutations: 199, permutationScheme: 'block' }
		],
		[
			'cosinor, fixed period, rmse, own seed',
			'cosinor',
			FIXED,
			{ nPermutations: 150, permutationStatistic: 'rmse', permutationSeed: 77 }
		],
		['cosinor, automatic count', 'cosinor', FIXED, { autoPermutations: true }],
		[
			'cosinor, free period',
			'cosinor',
			{ useFixedPeriod: false, Ncurves: 1, minPeriod: 18, maxPeriod: 30 },
			{ nPermutations: 30 }
		],
		[
			'double logistic, fixed period',
			'doublelogistic',
			{ periodic: true, fixPeriod: true, fixedPeriod: 24 },
			{ nPermutations: 12 }
		],
		['rectangular wave', 'rectangular', { fixOmega: true, fixedPeriod: 24 }, { nPermutations: 12 }],
		// No test: off, too few points (below), a block test with no room for two blocks.
		['test switched off', 'cosinor', FIXED, { permuteTest: false }],
		[
			'block scheme, period too long for the record',
			'cosinor',
			{ ...FIXED, fixedPeriod: 40 },
			{ nPermutations: 50, permutationScheme: 'block' }
		]
	];
	for (const [label, model, options, argsOver] of CASES) {
		it(label, { timeout: 30_000 }, () => {
			const args = { permuteTest: true, ...argsOver };
			const serial = fitPermutationPValue(tt, yy, model, options, args);
			for (const chunkSize of [1, 13, 50, 5000]) {
				const got = viaTasks(tt, yy, model, options, args, chunkSize);
				expect(firstDifference(serial, got), `${label}, chunks of ${chunkSize}`).toBeNull();
			}
			// The plain three-step form (no task wrapper, no clone) too.
			const plan = fitPermutationPlan(tt, yy, model, options, args, 25);
			const direct = plan.done
				? plan.done
				: fitPermutationFinish(
						plan,
						(plan.chunks ?? []).map((c) =>
							fitPermutationChunk(tt, yy, model, options, { ...plan.test, ...c })
						)
					);
			expect(firstDifference(serial, direct)).toBeNull();
		});
	}

	it('too few points: no test, the same result', () => {
		const args = { permuteTest: true };
		const serial = fitPermutationPValue([0, 1, 2], [1, 2, 3], 'cosinor', FIXED, args);
		expect(
			firstDifference(serial, viaTasks([0, 1, 2], [1, 2, 3], 'cosinor', FIXED, args, 10))
		).toBeNull();
	});

	it('the cases above include real tests, not only refusals', () => {
		const p = fitPermutationPValue(tt, yy, 'cosinor', FIXED, {
			permuteTest: true,
			nPermutations: 199
		});
		expect(p.permutedStats).toHaveLength(199);
		expect(p.pValue).toBeLessThan(0.05);
		expect(fitCurveModel(tt, yy, 'cosinor', FIXED).rSquared).toBe(p.observedStat);
	});
});

describe('the trend permutation test in chunks is the one fitTrend runs', () => {
	it('linear, polynomial and exponential', async () => {
		const { fitTrend } = await import('$lib/utils/trendfit.js');
		const { x, y } = series(80, 6);
		for (const [model, polyDegree] of [
			['linear', 2],
			['polynomial', 3],
			['exponential', 2]
		]) {
			const test = { statistic: 'rSquared', nPermutations: 150, seed: 31 };
			const serial = await fitTrend(x, y, model, polyDegree, {
				permuteTest: true,
				nPermutations: test.nPermutations,
				testStatistic: test.statistic,
				seed: test.seed
			});
			const fit = { kind: 'trend', model, polyDegree };
			const plan = structuredClone(permutationPlan({ tt: x, yy: y, fit, test, chunkSize: 19 }));
			const parts = plan.chunks.map((c) =>
				permutationChunk({ tt: x, yy: y, fit, chunk: { statistic: test.statistic, ...c } })
			);
			const got = combinePermutationChunks(parts, { ...test, observedStat: plan.observedStat });
			expect(got.pValue).toBe(serial.pValue);
			expect(got.significant).toBe(serial.significant);
			expect(firstDifference(serial.permutedStats, got.permutedStats), model).toBeNull();
			expect(got.nPermutations).toBe(serial.permutationNPermutations);
			expect(got.seed).toBe(serial.permutationSeed);
		}
	});
});
