// @ts-nocheck
// Worker wrappers for the permutation test in chunks (permutationTest.js, "The same test in
// chunks"). Pure data in and out. Two tasks:
//   permutation.plan   everything before the permutation loop: the observed fit and
//                      statistic, and the generator state each chunk of the loop starts from
//                      (or, for a small test, the whole serial test)
//   permutation.chunk  one chunk of the loop: its permutations drawn and refitted
// `fit` names the model being refitted: { kind: 'curve', model, options } is fitCurveModel
// (Cosinor, Fit waveform model, Double logistic: fitPermutationPValue's fit) and
// { kind: 'trend', model, polyDegree } is the trend fit (fitTrend's).
import { fitCurveModel, fitPermutationPlan, fitPermutationPValue } from './fitFunction.js';
import { fitTrendSync } from './trendfit.js';
import {
	permutationObserved,
	permutationChunkStates,
	permutationTest,
	runPermutationChunk
} from './permutationTest.js';
import { registerComputeTask } from '$lib/workers/computeTasks.js';

function fitFnFor(fit) {
	if (fit?.kind === 'curve') return (x, y) => fitCurveModel(x, y, fit.model, fit.options);
	if (fit?.kind === 'trend') return (x, y) => fitTrendSync(x, y, fit.model, fit.polyDegree);
	throw new Error(`permutation task: unknown fit kind "${fit?.kind}"`);
}

/**
 * @param {object} p
 * @param {number[]} p.tt
 * @param {number[]} p.yy
 * @param {object} p.fit
 * @param {number} p.chunkSize  permutations per chunk
 * @param {object} [p.args]  curve fits: the node's permutation args (fitFunction.js permutationArgs)
 * @param {object} [p.test]  trend fits: permutationTest's options (statistic, nPermutations, seed)
 * @param {boolean} [p.whole]  run the serial test here instead of planning chunks (a test too
 *   small to be worth cutting up); the finished result comes back as `done` (curve fits) or
 *   `early` (trend fits), the keys a plan already uses for "nothing left to run"
 */
export function permutationPlan({ tt, yy, fit, chunkSize, args, test, whole }) {
	if (fit?.kind === 'curve') {
		if (whole) return { done: fitPermutationPValue(tt, yy, fit.model, fit.options, args) };
		return fitPermutationPlan(tt, yy, fit.model, fit.options, args, chunkSize);
	}
	if (whole) return { early: permutationTest(tt, yy, fitFnFor(fit), test) };
	const head = permutationObserved(tt, yy, fitFnFor(fit), test);
	if (head.early) return { early: head.early };
	return {
		observedStat: head.observedStat,
		chunks: permutationChunkStates(yy, { ...test, chunkSize })
	};
}

/**
 * @param {object} p
 * @param {object} p.chunk  { statistic, scheme, blockLength, state, count }
 * @returns {{stats: number[], failed: number}}
 */
export function permutationChunk({ tt, yy, fit, chunk }) {
	return runPermutationChunk(tt, yy, fitFnFor(fit), chunk);
}

registerComputeTask('permutation.plan', permutationPlan);
registerComputeTask('permutation.chunk', permutationChunk);
