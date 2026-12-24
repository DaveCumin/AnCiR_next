<script module>
	import { normalizeYInputs, migrateLegacyYIN } from '$lib/tableProcesses/tpArgHelpers.js';
	import { writeOutputColumn } from '$lib/tableProcesses/outputColumns.js';
	// @ts-nocheck
	import { core, appConsts } from '$lib/core/core.svelte';
	import { nodeMemo } from '$lib/core/computeMemo.js';
	import NumberWithUnits from '$lib/components/inputs/NumberWithUnits.svelte';
	import { newBinSizeArgs } from '$lib/tableProcesses/binSizeAuto.svelte.js';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import ControlGroup from '$lib/components/inputs/ControlGroup.svelte';
	import AttributeSelect from '$lib/components/inputs/AttributeSelect.svelte';
	import { computeFFT, fftPeak } from '$lib/utils/fft.js';
	import { fftSignificance } from '$lib/utils/fftSignificance.js';
	import { NEW_RHYTHMICITY_BACKGROUNDS } from '$lib/utils/significanceBackgrounds.js';
	import { periodogramPeakIndex, peakFamilywiseP } from '$lib/utils/periodogramPeak.js';
	import {
		baluevFalseAlarmLevel,
		lsRedNoiseLevel,
		lsRedNoiseNyquistNote,
		lsRedNoisePValue,
		LS_ALPHA_MAX
	} from '$lib/utils/lombScargleSignificance.js';
	import {
		computeAutocorrelation,
		findAutocorrelationPeak,
		noAutocorrelationPeakNotice
	} from '$lib/utils/correlogram.js';
	import { chiSquaredShortRecordWarning, recordLength } from '$lib/utils/chiSquaredShortRecord.js';
	import {
		inputKindProblems,
		columnKind,
		emptyInputProblem,
		shortRecordWarning,
		peakAtRangeEdgeWarning,
		periodRangeTested,
		shortRecordLevel,
		cyclesInRecord
	} from '$lib/utils/inputSanityWarnings.js';
	import { displayNameOf } from '$lib/core/columnLabels.js';
	import { runComputeTask } from '$lib/workers/workerPool.js';
	import { createTaskLimiter, seriesTasks, stopIfSuperseded } from '$lib/workers/pooledTasks.js';
	import { shouldUseWorkers } from '$lib/workers/workerGate.js';
	// Side-effect: registers 'periodogram.compute' on the main thread so sync fallback works.
	import { periodogramCompute } from '$lib/utils/periodogram.worker-task.js';
	import { periodogramDataNotices } from '$lib/utils/periodogram.js';

	const displayName = 'Rhythmicity Analysis';

	const defaults = new Map([
		['xIN', { val: -1 }],
		['yIN', { val: [] }],
		// 'periodogram' | 'fft' | 'correlogram'
		['analysis', { val: 'periodogram' }],
		// periodogram params
		['pgMethod', { val: 'Lomb-Scargle' }],
		['periodMin', { val: 20 }],
		['periodMax', { val: 28 }],
		['periodStep', { val: 0.1 }],
		['pgBinSize', { val: 0.25 }],
		['pgAlpha', { val: 0.05 }],
		// Lomb-Scargle significance (utils/lombScargleSignificance.js): 'white' reports Baluev's
		// threshold power at pgAlpha; 'red' adds REDFIT's AR(1) background, its 1 - pgAlpha
		// curve and the peak's per-period red-noise p. 'white' here is what a SAVED node that
		// never stored it is read with (it was computed so); a NEW node starts 'red'
		// (newNodeArgs below).
		['pgBackground', { val: 'white' }],
		// fft params
		['fftFreqStep', { val: 0 }],
		// FFT significance (utils/fftSignificance.js): Fisher's g against white noise always;
		// 'red' adds the AR(1) background's per-frequency p. Alpha sets the level of both.
		// 'white' for a saved node that never stored it; a NEW node starts 'red' (newNodeArgs).
		['fftBackground', { val: 'white' }],
		['fftAlpha', { val: 0.05 }],
		// correlogram params
		['corrMinLag', { val: 0 }],
		['corrMaxLag', { val: 0 }],
		// Correlogram normalisation (utils/correlogram.js ACF_NORMALIZATIONS): false divides each
		// lag by its own pair count (N - k, AnCiR's default), true is the standard biased ACF (/N),
		// as R acf and MATLAB autocorr report.
		['corrBiased', { val: false }],
		// outputs & misc
		['out', {}],
		['valid', { val: false }],
		['forcollected', { val: true }],
		['collectedType', { val: 'rhythmicity' }],
		['preProcesses', { val: [] }],
		['tableProcesses', { val: [] }]
	]);

	export const definition = {
		displayName,
		// The args that add or remove output ports: an edit of one is recorded with the port
		// reconcile it sets off as ONE undo step (mutationService.setFreeTableProcessArg).
		// The args getOutputKeys and getStatKeys read.
		outputShapingArgs: ['analysis', 'pgMethod', 'pgBackground'],
		defaults,
		func: rhythmicityanalysis,
		// A NEW node's periodogram bin size follows its x (binSizeAuto.svelte.js), and it tests
		// against red noise (AR(1)) for both Lomb-Scargle and the FFT, as the Periodogram and
		// FFT plots' new series do. Not in `defaults`, so a loaded node keeps its stored
		// pgBinSize (or 0.25 h) and its stored backgrounds (or white noise).
		newNodeArgs: (explicit) => ({ ...newBinSizeArgs(explicit), ...NEW_RHYTHMICITY_BACKGROUNDS }),
		columnIdFields: { scalar: ['xIN'], array: ['yIN'] },
		// NB: these two keys exist ONLY in collected / L2W mode (see syncOutputColumns). A
		// standalone node emits per-Y `<yId>_<key>` columns instead, so anything resolving an
		// output by these names must handle their absence — the Quick-Plot used to assume they
		// were always there, find nothing, and silently plot the raw input instead.
		xOutKey: 'rhythmicityx',
		yOutKeyPrefix: 'rhythmicityy_',
		normaliseArgs: foldCollectedOutputs,
		// The output X is a period / lag axis, not the input's time axis, so raw data must never
		// share a plot with it. Exposed here (rather than re-derived by consumers) so the
		// mode → axis-pair mapping has exactly one home; Quick-Plot reads it off the registry.
		getPrimaryKeys,
		nodeSpec: {
			id: 'tableprocess.rhythmicityanalysis',
			inputs: [
				{ name: 'xIN', kind: 'column', cardinality: 'one' },
				{ name: 'yIN', kind: 'column', cardinality: 'many' }
			],
			outputs: [
				{ name: 'rhythmicityx', kind: 'column', cardinality: 'one' },
				{
					name: 'rhythmicityy_*',
					kind: 'column',
					cardinality: 'many',
					dynamicPrefix: 'rhythmicityy_'
				},
				// A standalone node's arrays: one `<yId>_<key>` per wired y and output key
				// (getOutputKeys). A placeholder name, like Moving window's: no fixed prefix.
				{ name: '<colId>_<key>', kind: 'column', cardinality: 'many' },
				// Scalar-metric ports (one value per y input): the current analysis's
				// stat keys (getStatKeys) prefixed with `stat_`, e.g. stat_peak_period.
				{
					name: 'stat_*',
					kind: 'column',
					cardinality: 'many',
					dynamicPrefix: 'stat_',
					metric: true
				}
			]
		}
	};

	/**
	 * In collected / L2W mode the chain wants one shared X column + one Y per
	 * input, like Cosinor. These keys pick which output array becomes that
	 * X/Y pair for each analysis.
	 */
	/**
	 * Saved args of a standalone node that carry the collected-mode `rhythmicityy_<y>` output
	 * (engines before v84.1 added it to a caller's `out` seed: exemplar studies 06, 10, 11, 19,
	 * 28). It holds the same array as the standalone `<y>_<primary>` (the power of a periodogram,
	 * the correlation of a correlogram):
	 *   · with no `<y>_<primary>` saved (a seed of the stats only, studies 11 and 19), the key is
	 *     renamed to it, so the column and every wire to it stay;
	 *   · with one saved, it is a duplicate: the key leaves `out` and the pair is returned as a
	 *     twin, so the load hands its wires to the kept column once the plots exist
	 *     (core/outputTwins.js), instead of the node's reconcile deleting it under them.
	 * Run by the TableProcess constructor. A chained (collected) node keeps its keys.
	 * @returns {{dropId:number, keepKey:string}[]}
	 */
	function foldCollectedOutputs(args, { chained = false } = {}) {
		const out = args?.out;
		const primary = getPrimaryKeys(args ?? {}).y;
		if (chained || !out || typeof out !== 'object' || !primary) return [];
		const twins = [];
		for (const key of Object.keys(out)) {
			const m = /^rhythmicityy_(\d+)$/.exec(key);
			const id = out[key];
			if (!m || typeof id !== 'number' || id < 0) continue;
			const keepKey = `${m[1]}_${primary}`;
			delete out[key];
			if (typeof out[keepKey] === 'number' && out[keepKey] >= 0)
				twins.push({ dropId: id, keepKey });
			else out[keepKey] = id;
		}
		return twins;
	}

	export function getPrimaryKeys(args) {
		if (args.analysis === 'periodogram') return { x: 'period', y: 'power' };
		if (args.analysis === 'fft') return { x: 'period', y: 'magnitude' };
		if (args.analysis === 'correlogram') return { x: 'lag', y: 'correlation' };
		return { x: null, y: null };
	}

	/** A Lomb-Scargle periodogram tested against red (AR(1)) noise. */
	function lsRedNoise(args) {
		return (
			args.analysis === 'periodogram' &&
			(args.pgMethod ?? 'Lomb-Scargle') === 'Lomb-Scargle' &&
			args.pgBackground === 'red'
		);
	}

	/**
	 * The node warning for a significance level outside what the analysis accepts, '' when it
	 * is in range (or not set, which is the default). The fallback is unchanged; this says it
	 * happened, naming the value and the range:
	 *  - FFT: alpha in (0, 1) (fftSignificance.js); outside it the tests run at 0.05.
	 *  - Lomb-Scargle: alpha in (0, LS_ALPHA_MAX] (lombScargleSignificance.js); outside it the
	 *    white-noise threshold (and the red-noise level) has no value and is left blank.
	 *  - Chi-squared: alpha in (0, 1) (periodogram.js, the Sidak line at (1 - alpha)^(1/M));
	 *    outside it `threshold` is Infinity, 0 or NaN, none a significance level, and the peak
	 *    is the largest power instead of the largest power above the line (periodogramPeakIndex).
	 * Mirrored by tools/ancir_runtime.py rhythmicity_alpha_warning and the R port.
	 */
	export function rhythmicityAlphaWarning(args) {
		if (args.analysis === 'fft') {
			const raw = args.fftAlpha;
			if (raw == null) return '';
			const a = Number(raw);
			if (a > 0 && a < 1) return '';
			return `Alpha ${raw} is outside (0, 1), so the FFT significance tests (fisher_p, red_p) use 0.05.`;
		}
		if (args.analysis === 'periodogram' && (args.pgMethod ?? 'Lomb-Scargle') === 'Lomb-Scargle') {
			const raw = args.pgAlpha;
			if (raw == null) return '';
			const a = Number(raw);
			if (a > 0 && a <= LS_ALPHA_MAX) return '';
			const blank = lsRedNoise(args) ? 'threshold_power and red_level are' : 'threshold_power is';
			return `Alpha ${raw} is outside (0, ${LS_ALPHA_MAX}] for Lomb-Scargle, so ${blank} blank.`;
		}
		if (args.analysis === 'periodogram' && args.pgMethod === 'Chi-squared') {
			const raw = args.pgAlpha;
			if (raw == null) return '';
			const a = Number(raw);
			if (a > 0 && a < 1) return '';
			return (
				`Alpha ${raw} is outside (0, 1) for Chi-squared, so threshold is not a significance ` +
				'level and peak_period is the period of largest power, not of largest power above threshold.'
			);
		}
		return '';
	}

	/**
	 * Per-Y output array-columns produced by the current analysis.
	 * Names are suffixed onto each Y id to form the output-map key.
	 */
	export function getOutputKeys(args) {
		if (args.analysis === 'periodogram') {
			const keys = ['period', 'power'];
			if (args.pgMethod === 'Chi-squared') keys.push('threshold');
			// The AR(1) background expected at each period and its 1 - alpha curve.
			if (lsRedNoise(args)) keys.push('red_background', 'red_level');
			return keys;
		}
		if (args.analysis === 'fft') return ['frequency', 'period', 'magnitude', 'phase'];
		if (args.analysis === 'correlogram') return ['lag', 'correlation'];
		return [];
	}

	/**
	 * Scalar stats computed per Y by the current analysis. Each is shown in the
	 * editor panel AND exposed as a `stat_<key>` metric output port (one value
	 * per y input, in yIN order) in standalone mode.
	 */
	export function getStatKeys(args) {
		if (args.analysis === 'periodogram') {
			// peak_pvalue: the peak's family-wise p (peakFamilywiseP), the same number the
			// Periodogram plot's port reports. Chi-squared: at or above alpha the peak does not
			// cross the threshold line (SPEC-9). Lomb-Scargle (the default method): Baluev's
			// (2008) false-alarm probability over the period range. Enright has no analytic p.
			// Lomb-Scargle also reports threshold_power, the power whose false-alarm probability
			// is pgAlpha (the plot's white-noise line), and with the red-noise background the
			// persistence (red_tau, in the units of x; red_lag1 at the mean spacing) and the
			// peak's per-period red-noise p (red_p).
			const method = args.pgMethod ?? 'Lomb-Scargle';
			if (method === 'Enright') return ['peak_period', 'peak_power'];
			if (method !== 'Lomb-Scargle') return ['peak_period', 'peak_power', 'peak_pvalue'];
			return [
				'peak_period',
				'peak_power',
				'peak_pvalue',
				'threshold_power',
				...(lsRedNoise(args) ? ['red_tau', 'red_lag1', 'red_p'] : [])
			];
		}
		// fisher_*: Fisher's g over all the record's Fourier frequencies (family-wise p);
		// red_*: the AR(1) background (NaN unless fftBackground is 'red'). Static, so the
		// background is not an output-shaping arg.
		if (args.analysis === 'fft')
			return [
				'peak_period',
				'peak_frequency',
				'peak_magnitude',
				'fisher_period',
				'fisher_g',
				'fisher_m',
				'fisher_p',
				'red_lag1',
				'red_p'
			];
		// rhythmicity_index: Dowse's RI (utils/correlogram.js rhythmicityIndex).
		if (args.analysis === 'correlogram')
			return ['peak_lag', 'peak_correlation', 'rhythmicity_index'];
		return [];
	}

	/**
	 * The short-record warning under a periodogram's peak (utils/inputSanityWarnings.js): the
	 * record holds fewer than 3 (indicative) or 7 (approximate) cycles of the peak period.
	 * Chi-squared already warns from 3 to 7 cycles (chiSquaredShortRecordWarning), so only the
	 * under-3-cycles step is added to it. The Periodogram plot applies the same rule.
	 */
	export function periodogramShortRecordNote({ length, peakPeriod, method, hours, hasP }) {
		if (
			method === 'Chi-squared' &&
			shortRecordLevel(cyclesInRecord(length, peakPeriod)) !== 'indicative'
		)
			return '';
		return shortRecordWarning({ length, period: peakPeriod, hours, hasP });
	}

	const NO_KIND_PROBLEM = Object.freeze({ refusal: '', warnings: [], short: '' });

	// `run` sends a worker task: the pool directly, or the node run's limiter (rhythmicityanalysis).
	async function runAnalysis(
		tt,
		yy,
		args,
		{ hours = true, flat = false, run = runComputeTask } = {}
	) {
		const outputs = {};
		const stats = {};
		for (const k of getOutputKeys(args)) outputs[k] = [];
		for (const k of getStatKeys(args)) stats[k] = NaN;

		if (tt.length < 3) return { outputs, stats };

		if (args.analysis === 'periodogram') {
			const params = {
				method: args.pgMethod ?? 'Lomb-Scargle',
				xData: tt,
				yData: yy,
				periodMin: args.periodMin,
				periodMax: args.periodMax,
				periodSteps: args.periodStep,
				binSize: args.pgBinSize ?? 0.25,
				chiSquaredAlpha: args.pgAlpha ?? 0.05,
				// Lomb-Scargle only: 'red' adds the AR(1) background (res.redNoise, res.ar1).
				background: lsRedNoise(args) ? 'red' : 'white'
			};
			const res = shouldUseWorkers({ inputLen: tt.length })
				? await run('periodogram.compute', params)
				: periodogramCompute(params);
			outputs.period = res.x ?? [];
			outputs.power = res.y ?? [];
			// A short record makes the chi-squared test very conservative (decision 2026-11-01:
			// the test is kept, the user is told; utils/chiSquaredShortRecord.js).
			const shortChi =
				args.pgMethod === 'Chi-squared'
					? chiSquaredShortRecordWarning({
							length: recordLength(tt),
							periodMax: args.periodMax,
							hours
						})
					: '';
			if (args.pgMethod === 'Chi-squared') outputs.threshold = res.threshold ?? [];
			const alpha = Number(args.pgAlpha ?? 0.05);
			const red = lsRedNoise(args);
			if (red) {
				outputs.red_background = res.redNoise ?? [];
				outputs.red_level = lsRedNoiseLevel(res.redNoise ?? [], alpha);
			}
			// The white-noise threshold power over every period tested (the band peak_pvalue is
			// over), and the persistence the red-noise background was built from.
			if ('threshold_power' in stats) {
				let pMin = Infinity;
				for (const v of res.x ?? []) if (v > 0 && v < pMin) pMin = v;
				stats.threshold_power = Number.isFinite(pMin)
					? baluevFalseAlarmLevel(alpha, res.nObs, res.timeVar, 1 / pMin)
					: NaN;
			}
			if (red && res.ar1) {
				stats.red_tau = res.ar1.tau;
				stats.red_lag1 = res.ar1.rho;
			}
			// The largest Qp - threshold for Chi-squared, the largest power otherwise (SPEC-9). No
			// positive power anywhere (flat or all-zero data) is no rhythm: NaN, not the first
			// trial period (ROB-13; MovingAnalysis used to report 18 h on off-wrist windows).
			const bestIdx = res.y?.length ? periodogramPeakIndex(res) : -1;
			// A bin finer than the data support, a strong trend under Chi-squared, a capped
			// Lomb-Scargle grid (utils/periodogram.js periodogramDataNotices).
			const notice = [
				shortChi,
				...periodogramDataNotices({
					method: params.method,
					times: tt,
					values: yy,
					binSize: params.binSize,
					periodStep: args.periodStep,
					length: recordLength(tt),
					period: bestIdx >= 0 ? res.x[bestIdx] : args.periodMax,
					hours,
					lsOversampling: res.lsOversampling,
					trend: !flat
				}),
				// Why the red-noise background is white or missing (lsAr1Persistence).
				red ? (res.ar1?.note ?? '') : '',
				// The red-noise outputs are blank below the Nyquist period (aliases there).
				red ? lsRedNoiseNyquistNote(res.redNoiseFromPeriod, args.periodMin, { hours }) : ''
			]
				.filter(Boolean)
				.join(' ');
			if (!res.y?.length) return { outputs, stats, notice };
			if (bestIdx < 0) {
				// No peak on a record under 3 cycles of the longest period tested is not "no rhythm".
				const shortNote = flat
					? ''
					: shortRecordWarning({
							length: recordLength(tt),
							period: args.periodMax,
							hours,
							noPeak: true
						});
				return { outputs, stats, notice, shortNote };
			}
			stats.peak_period = res.x[bestIdx];
			stats.peak_power = res.y[bestIdx];
			if ('peak_pvalue' in stats) stats.peak_pvalue = peakFamilywiseP(res, bestIdx);
			if ('red_p' in stats) stats.red_p = lsRedNoisePValue(res.y[bestIdx], res.redNoise?.[bestIdx]);
			return {
				outputs,
				stats,
				notice,
				shortNote: periodogramShortRecordNote({
					length: recordLength(tt),
					peakPeriod: stats.peak_period,
					method: args.pgMethod ?? 'Lomb-Scargle',
					hours,
					hasP: Number.isFinite(stats.peak_pvalue)
				}),
				// A peak at the first or last period tested may only be the edge of a rise.
				edgeNote: peakAtRangeEdgeWarning({
					period: stats.peak_period,
					...periodRangeTested(res.x),
					hours
				})
			};
		}

		if (args.analysis === 'fft') {
			const step = args.fftFreqStep > 0 ? args.fftFreqStep : null;
			const r = computeFFT(tt, yy, step);
			outputs.frequency = r.frequencies ?? [];
			outputs.period = (r.frequencies ?? []).map((f) => (f !== 0 ? 1 / f : NaN));
			outputs.magnitude = r.magnitudes ?? [];
			outputs.phase = r.phases ?? [];
			// computeFFT works on the series' own grid: it reports a refused gap (reason) or
			// interpolated samples (warnings) instead of joining samples across a gap.
			const notice = r.reason ? `No FFT: ${r.reason}` : (r.warnings ?? []).join(' ');
			if (!r.frequencies?.length) return { outputs, stats, notice };
			// Refined between bins (fftPeak), as the FFT plot reports it.
			const pk = fftPeak(r);
			// null for flat data (no rhythm, ROB-13): leave the stats NaN.
			if (!pk) return { outputs, stats, notice };
			stats.peak_frequency = pk.frequency;
			stats.peak_period = pk.frequency !== 0 ? pk.period : NaN;
			stats.peak_magnitude = pk.magnitude;
			// Significance of the largest peak, as the FFT plot reports it over all frequencies.
			const sig = fftSignificance(r, {
				alpha: Number(args.fftAlpha),
				background: args.fftBackground
			});
			if (!sig.ok) return { outputs, stats, notice };
			stats.fisher_period = sig.fisher.period;
			stats.fisher_g = sig.fisher.g;
			stats.fisher_m = sig.m;
			stats.fisher_p = sig.fisher.p;
			if (sig.red) {
				stats.red_lag1 = sig.red.lag1;
				stats.red_p = sig.red.p;
			}
			// The interpolation note is already in `notice`; add the red-noise notes.
			const extra = sig.notes.filter((n) => !/linear interpolation/.test(n));
			return { outputs, stats, notice: [notice, ...extra].filter(Boolean).join(' ') };
		}

		if (args.analysis === 'correlogram') {
			const minLag = args.corrMinLag > 0 ? args.corrMinLag : 0;
			const maxLag = args.corrMaxLag > 0 ? args.corrMaxLag : null;
			const r = computeAutocorrelation(tt, yy, null, maxLag, minLag, {
				normalization: args.corrBiased ? 'biased' : 'pairs'
			});
			outputs.lag = r.lags ?? [];
			outputs.correlation = r.correlations ?? [];
			// What computeAutocorrelation says about the times (ACF_WARNINGS: a stray time that
			// limited the lags, rows sorted, rows left out), shown under the series as a notice.
			const said = (r.warnings ?? []).join(' ');
			if (!r.lags?.length) return said ? { outputs, stats, notice: said } : { outputs, stats };
			// Dowse's RI, the third positive-lobe peak counting lag 0 (blank without a third lobe,
			// or when a min lag cuts off lag 0). Read whether or not a first peak clears the band:
			// Dowse judges the RI itself against 2 / sqrt(N).
			stats.rhythmicity_index = r.rhythmicityIndex;
			// Dominant period, not lag 0 and not the largest |r|, and only a genuine peak above
			// the family-wise white-noise band (computeAutocorrelation's peakBound). No peak leaves
			// peak_lag / peak_correlation blank and says so.
			const peak = findAutocorrelationPeak(
				r.lags,
				r.correlations,
				r.peakBound,
				r.priorCorrelations
			);
			if (!peak) {
				const notice = [said, noAutocorrelationPeakNotice(r.lags)].filter(Boolean).join(' ');
				return { outputs, stats, notice };
			}
			stats.peak_lag = peak.lag;
			stats.peak_correlation = peak.correlation;
			return said ? { outputs, stats, notice: said } : { outputs, stats };
		}

		return { outputs, stats };
	}

	/**
	 * @param {object} argsIN  the node args
	 * @param {{isStale?: () => boolean}} [ctx]  from the compute runner: true once this run's
	 *   result is no longer wanted, so its remaining worker tasks are not sent
	 */
	export async function rhythmicityanalysis(argsIN, ctx = {}) {
		const xIN = argsIN.xIN;
		const yINs = normalizeYInputs(argsIN.yIN);

		const empty = { y_results: {}, outputKeys: [], statKeys: [] };

		if (xIN == null || xIN === -1 || !getColumnById(xIN) || yINs.length === 0) {
			return [empty, false];
		}

		const tCol = getColumnById(xIN);
		const tAll = tCol.type === 'time' ? tCol.hoursSinceStart : tCol.getData();

		const outputKeys = getOutputKeys(argsIN);
		const statKeys = getStatKeys(argsIN);
		const y_results = {};
		// Why a wired y has NO result (a text column, no rows with numbers): shown on the node
		// instead of a blank Output section. Keyed by y id; each value is a list of sentences.
		const y_notes = {};
		let anyValid = false;

		// Pass 1: every series' rows and input checks (reads only), so the periodograms long
		// enough for a worker can all be sent to the pool before any result is awaited (at
		// most one per worker in flight, workers/pooledTasks.js). Only the periodogram runs
		// in a worker; the other analyses are computed here, in turn, in pass 2.
		const limiter = createTaskLimiter({ isStale: ctx.isStale });
		const series = [];
		for (const yId of yINs) {
			if (yId == null || yId === -1) continue;
			const yCol = getColumnById(yId);
			if (!yCol) continue;
			// The wrong KIND of column (utils/inputSanityWarnings.js): text is refused before
			// anything is computed; a time column on y is computed as before, with a warning.
			// The names are looked up only when there is something to say: a display name costs
			// a pass over the session, and a node with many y columns must stay linear in them
			// (mcp/test/guard.scaling.test.js).
			const suspect = columnKind(tCol) === 'text' || ['text', 'time'].includes(columnKind(yCol));
			const kind = suspect
				? inputKindProblems({
						x: { type: tCol.type, name: displayNameOf(tCol) },
						y: { type: yCol.type, name: displayNameOf(yCol) }
					})
				: NO_KIND_PROBLEM;
			if (kind.refusal) {
				series.push({ yId, note: [kind.refusal] });
				continue;
			}
			const yData = yCol.getData();

			const tt = [];
			const yy = [];
			for (let i = 0; i < tAll.length; i++) {
				const ti = tAll[i];
				const yi = yData[i];
				if (ti == null || yi == null || isNaN(ti) || isNaN(yi)) continue;
				tt.push(ti);
				yy.push(yi);
			}
			let empty = emptyInputProblem({ x: tt, y: yy });
			// Only a flat y is named in its sentence.
			if (empty.kind === 'flat')
				empty = emptyInputProblem({ x: tt, y: yy, yName: displayNameOf(yCol) });
			if (tt.length < 3) {
				series.push({ yId, note: [...kind.warnings, empty.text] });
				continue;
			}
			series.push({
				yId,
				tt,
				yy,
				kind,
				empty,
				pooled: argsIN.analysis === 'periodogram' && shouldUseWorkers({ inputLen: tt.length })
			});
		}
		const analyse = (s, run) =>
			runAnalysis(s.tt, s.yy, argsIN, {
				hours: tCol.type === 'time',
				flat: s.empty.kind === 'flat',
				...(run ? { run } : {})
			});
		const pooledRuns = seriesTasks(
			series.map((s) => (s.pooled ? () => analyse(s, limiter.run) : null))
		);

		// Pass 2: the series in order, each taking its own result by index.
		for (let si = 0; si < series.length; si++) {
			const s = series[si];
			const { yId, kind, empty } = s;
			if (s.note) {
				y_notes[yId] = s.note;
				continue;
			}

			const { outputs, stats, notice, shortNote, edgeNote } = s.pooled
				? await pooledRuns.take(si)
				: await analyse(s, null);
			// `warnings`: the input-kind warning, a flat y, the short-record note and the
			// peak-at-the-edge note, in that order. A time column on y makes the peak meaningless, so its record length is not
			// discussed.
			const warnings = [...kind.warnings];
			if (empty.kind === 'flat') warnings.push(empty.text);
			if (shortNote && kind.warnings.length === 0) warnings.push(shortNote);
			if (edgeNote && kind.warnings.length === 0) warnings.push(edgeNote);
			y_results[yId] = { outputs, stats, notice: notice ?? '', warnings };
			if (outputKeys.some((k) => (outputs[k]?.length ?? 0) > 0)) anyValid = true;
		}
		stopIfSuperseded(ctx); // no await from here to the writes

		// Apply pre-processes to each output array before writing
		for (const pp of argsIN.preProcesses ?? []) {
			if (!pp.processName) continue;
			const proc = appConsts.processMap.get(pp.processName);
			if (!proc?.func) continue;
			for (const yId of yINs) {
				const ys = y_results[yId];
				if (!ys) continue;
				for (const k of outputKeys) {
					if (Array.isArray(ys.outputs[k])) {
						ys.outputs[k] = proc.func(ys.outputs[k], pp.processArgs ?? {});
					}
				}
			}
		}

		if (anyValid) {
			const processHash = crypto.randomUUID();

			// Standalone-mode per-Y per-key writes (one column per array)
			for (const yId of yINs) {
				const ys = y_results[yId];
				if (!ys) continue;
				for (const k of outputKeys) {
					writeOutputColumn(argsIN.out?.[`${yId}_${k}`], ys.outputs[k] ?? [], { processHash });
				}
			}

			// Scalar-metric ports: one value per y input, in yIN order. Values match
			// the stats shown in the editor panel (peak period, peak power, …).
			for (const k of statKeys) {
				writeOutputColumn(
					argsIN.out?.[`stat_${k}`],
					yINs.map((yId) => y_results[yId]?.stats?.[k] ?? NaN),
					{ processHash }
				);
			}

			// Collected-mode shared X + per-Y primary Y (used inside CollectColumns / LongToWide)
			const primary = getPrimaryKeys(argsIN);
			const sharedXId = argsIN.out?.rhythmicityx;
			const hasSharedX = sharedXId != null && sharedXId !== -1;
			if (hasSharedX && primary.x) {
				// Grab the X array from the first Y that produced output
				let xData = [];
				for (const yId of yINs) {
					const ys = y_results[yId];
					const arr = ys?.outputs?.[primary.x];
					if (Array.isArray(arr) && arr.length > 0) {
						xData = arr;
						break;
					}
				}
				writeOutputColumn(sharedXId, xData, { processHash });
			}
			if (primary.y) {
				for (const yId of yINs) {
					const ys = y_results[yId];
					if (!ys) continue;
					writeOutputColumn(argsIN.out?.[`rhythmicityy_${yId}`], ys.outputs[primary.y] ?? [], {
						processHash
					});
				}
			}
		}

		// Everything the node says about its inputs and results, for the badge on the canvas
		// node (tp.warnings): each y's notice (a short chi-squared record, an FFT gap), its
		// warnings, and why a y has no result. Named by y when there are several.
		const warnings = [];
		const alphaNote = rhythmicityAlphaWarning(argsIN);
		if (alphaNote) warnings.push(alphaNote);
		for (const yId of yINs) {
			const lines = [
				...(y_results[yId]?.notice ? [y_results[yId].notice] : []),
				...(y_results[yId]?.warnings ?? []),
				...(y_notes[yId] ?? []).map((n) => `No result: ${n}`)
			];
			if (lines.length === 0) continue;
			const name = yINs.length > 1 ? `${displayNameOf(getColumnById(yId)) || yId}: ` : '';
			for (const line of lines) warnings.push(name + line);
		}

		return [{ y_results, y_notes, outputKeys, statKeys, warnings }, anyValid];
	}
</script>

<script>
	// @ts-nocheck
	import { formatP, isPValueLabel } from '$lib/utils/formatNumber.js';
	import ColumnSelector from '$lib/components/inputs/ColumnSelector.svelte';
	import ColumnComponent from '$lib/core/Column.svelte';
	import StoreValueButton from '$lib/components/inputs/StoreValueButton.svelte';
	import { storedValueNames } from '$lib/core/storedValueNames.js';
	import { provideStoredValueOwner } from '$lib/core/storedValueClaims.js';
	import { Column, getColumnById, removeColumn } from '$lib/core/Column.svelte';
	import { displayNameById } from '$lib/core/columnLabels.js';
	import { outputLabel } from '$lib/core/outputLabels.js';
	import { pushObj } from '$lib/core/core.svelte.js';
	import { onMount, untrack } from 'svelte';
	import { useBinSizeAuto, stopFollowingSampling } from '$lib/tableProcesses/binSizeAuto.svelte.js';
	import { periodInputProps, periodUnitForColumn } from '$lib/utils/periodUnits.js';
	import {
		showNodeResultTable,
		saveStaticDataAsCSV
	} from '$lib/components/plotbits/helpers/save.svelte.js';
	import { useNodeResultTables } from '$lib/core/nodeResultTables.svelte.js';
	import LoadingSpinner from '$lib/components/LoadingSpinner.svelte';
	import ErrorBox from '$lib/components/reusables/ErrorBox.svelte';
	import { createComputeRunner } from '$lib/core/asyncCompute.js';
	import { clearOutputColumns } from '$lib/tableProcesses/outputColumns.js';

	let { p = $bindable(), hideInputs = false } = $props();
	// Every stored-value button here is one entry per node, however many copies of this
	// node are mounted (canvas + control panel): see storedValueClaims.js.
	provideStoredValueOwner('tp', () => p?.id);

	// Backward compat: ensure yIN is always an array
	migrateLegacyYIN(p.args);
	// A node saved before the FFT significance settings existed: the defaults the compute
	// already uses for them, so the controls show them (the results do not change).
	if (p.args.fftBackground === undefined) p.args.fftBackground = 'white';
	if (p.args.fftAlpha === undefined) p.args.fftAlpha = 0.05;
	// The same for the Lomb-Scargle background (white noise, what the compute assumes).
	if (p.args.pgBackground === undefined) p.args.pgBackground = 'white';
	if (typeof p.args.out !== 'object' || p.args.out === null) {
		p.args.out = {};
	}

	let result = $state();
	let mounted = $state(false);
	let calculating = $state(false);
	// The message of the last failed compute, shown on the node with a Retry (ROB-11).
	let calcError = $state(null);

	let xIN_col = $derived.by(() => (p.args.xIN >= 0 ? getColumnById(p.args.xIN) : null));
	useBinSizeAuto(p, () => xIN_col);
	// The controls are in the units of x: hours for a time column, its own numbers otherwise.
	let xUnit = $derived(periodUnitForColumn(xIN_col));
	let perXUnit = $derived(xUnit === 'h' ? 'cycles/h' : 'cycles per x unit');

	let currentOutputKeys = $derived.by(() => getOutputKeys(p.args));

	// The words for an output or statistic key ("Peak period (h)" for `peak_period`, in x units
	// on a number x), as the node's card names its ports (core/outputLabels.js). Display only:
	// stored values, the stats table and CSV downloads keep the keys (U35).
	const keyLabel = (k) =>
		outputLabel('RhythmicityAnalysis', `stat_${k}`, {
			args: p.args,
			colType: (id) => getColumnById(id)?.type ?? null
		}) ?? k;
	let currentStatKeys = $derived.by(() => getStatKeys(p.args));

	let getHash = $derived.by(() => {
		let out = '';
		out += xIN_col?.getDataHash ?? '';
		for (const yId of p.args.yIN ?? []) {
			const col = yId >= 0 ? getColumnById(yId) : null;
			out += col?.getDataHash ?? '';
		}
		out +=
			p.args.analysis +
			'|' +
			p.args.pgMethod +
			'|' +
			p.args.periodMin +
			'|' +
			p.args.periodMax +
			'|' +
			p.args.periodStep +
			'|' +
			p.args.pgBinSize +
			'|' +
			p.args.pgAlpha +
			'|' +
			p.args.pgBackground +
			'|' +
			p.args.fftFreqStep +
			'|' +
			p.args.fftBackground +
			'|' +
			p.args.fftAlpha +
			'|' +
			p.args.corrMinLag +
			'|' +
			p.args.corrMaxLag +
			'|' +
			p.args.corrBiased +
			'|' +
			p.args.useFixedPeriod +
			'|' +
			p.args.fixedPeriod +
			'|' +
			p.args.nHarmonics +
			'|' +
			p.args.Ncurves +
			'|' +
			p.args.alpha +
			'|' +
			currentOutputKeys.join(',');
		return out;
	});
	// Backed by the session-lifetime compute memo, so a view switch (which destroys
	// and rebuilds this component) does not recompute unchanged inputs.
	const memo = nodeMemo(p, 'tableprocess');

	// Mirror the panel state into the memo so the next mount can restore it.
	// Guarded on undefined: a fresh instance that has not computed yet must not
	// wipe a cached result another instance is still showing.
	$effect(() => {
		if (result !== undefined) memo.payload = result;
	});
	function restore(cached) {
		result = cached;
		// The memo carries the warnings the compute produced; the badge on the canvas node
		// must come back with the panel (the compute effect will not fire to re-set it).
		p.warnings = cached?.warnings ?? [];
	}
	// Every mounted instance follows the shared result: with the node expanded on
	// the canvas AND selected in the control panel there are two, and only the
	// first to run the compute effect claims the hash and computes (see
	// computeMemo.js).
	$effect(() => memo.follow(getHash, restore));

	$effect(() => {
		const h = getHash;
		if (!mounted) return;
		if (memo.hash !== h) {
			untrack(() => recompute());
		}
	});

	// Reconcile output columns whenever yIN or output/stat-key set changes
	$effect(() => {
		void p.args.yIN; // dependency reads: re-reconcile when the Y selection,
		void currentOutputKeys; // the output-key set
		void currentStatKeys; // or the stat-key set changes
		if (!mounted) return;
		// Defer reconcile out of the effect: syncOutputColumns() calls `new Column()`,
		// whose $derived fields go inert if created while this effect is the active
		// reaction (Svelte derived_inert). A microtask has no active effect → root-owned.
		queueMicrotask(() =>
			untrack(() => {
				if (syncOutputColumns()) recompute();
			})
		);
	});

	// try/finally, error state and success-only memo commit: see core/asyncCompute.js.
	const runner = createComputeRunner({
		memo,
		// Published to the memo by the run itself, so a result still lands when this
		// instance is destroyed mid-compute (computeMemo.js).
		payload: () => result,
		node: p,
		label: 'Rhythmicity analysis',
		setBusy: (v) => (calculating = v),
		setError: (m) => (calcError = m)
	});
	function recompute() {
		const hash = untrack(() => getHash);
		runner.run(
			hash,
			(ctx) => untrack(() => rhythmicityanalysis(p.args, ctx)),
			([data, valid]) => {
				result = data;
				// On the canvas node too (CompactNode / TableProcessNode read tp.warnings):
				// derived from THIS compute, never saved, so it cannot go stale.
				p.warnings = data?.warnings ?? [];
				p.args.valid = valid;
			},
			() => {
				// Nothing stale may survive a failure: not the panel, not the output columns.
				result = undefined;
				p.warnings = [];
				p.args.valid = false;
				clearOutputColumns(p.args.out);
			}
		);
	}

	/**
	 * Reconcile `p.args.out` to match the current mode.
	 *  - Standalone (hideInputs=false): one column per (yId × output key)
	 *  - Collected  (hideInputs=true):  one shared X column + one Y per input,
	 *    mirroring Cosinor so CollectColumns / LongToWide chains stay simple.
	 */
	function syncOutputColumns() {
		// Free table-process nodes (the dataflow model) have no `parent`; reconcile
		// output columns in core.data directly so changing the analysis/mode updates
		// the node's ports. Only touch `parent.columnRefs` when a parent exists.
		const activeIds = [...new Set((p.args.yIN ?? []).map(Number).filter((id) => id >= 0))];
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local desired-key set inside syncOutputColumns(); never read reactively
		const desired = new Set();
		if (hideInputs) {
			if (activeIds.length > 0) desired.add('rhythmicityx');
			for (const yId of activeIds) desired.add(`rhythmicityy_${yId}`);
		} else {
			for (const yId of activeIds) {
				for (const k of currentOutputKeys) desired.add(`${yId}_${k}`);
			}
			// Scalar-metric ports: one `stat_<key>` column per stat of the current
			// analysis (one value per y input), standalone mode only.
			if (activeIds.length > 0) {
				for (const k of currentStatKeys) desired.add(`stat_${k}`);
			}
		}

		let changed = false;

		// Map a per-Y output key to its reuse group + Y id. `rhythmicityx` and any
		// non-per-Y key returns null (not reusable). This lets us transfer an output
		// column from a removed Y to a newly-added Y of the SAME group, keeping the
		// column id stable across an in-place Y swap (e.g. a node spliced upstream)
		// so downstream consumers stay connected instead of orphaned.
		// The collected-mode `rhythmicityy_<y>` holds the same array as the standalone
		// `<y>_<primary>` (the power of a periodogram, the correlation of a correlogram), so the
		// two are one group: a session saved in the other mode keeps that column (and every wire
		// to it) instead of losing it. Sessions built by engines before v84.1 carried a
		// `rhythmicityy_<y>` beside standalone outputs (exemplar studies 06, 10, 11, 19, 28).
		const primaryY = getPrimaryKeys(p.args).y;
		const keyGroup = (key) => {
			const ry = key.match(/^rhythmicityy_(\d+)$/);
			if (ry) return { group: primaryY ?? 'rhythmicityy', yId: Number(ry[1]) };
			const m = key.match(/^(\d+)_(.+)$/);
			if (m) return { group: m[2] === primaryY ? primaryY : m[2], yId: Number(m[1]) };
			return null;
		};

		const staleKeys = Object.keys(p.args.out ?? {}).filter(
			(k) => !desired.has(k) && Number(p.args.out[k]) >= 0
		);
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local stale-key pool inside syncOutputColumns(); never read reactively
		const staleByGroup = new Map();
		for (const k of staleKeys) {
			const g = keyGroup(k);
			if (!g) continue;
			if (!staleByGroup.has(g.group)) staleByGroup.set(g.group, []);
			staleByGroup.get(g.group).push(k);
		}

		// Transfer stale columns to missing desired keys of the same group.
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local bookkeeping of reused keys inside syncOutputColumns(); never read reactively
		const reusedStale = new Set();
		for (const key of desired) {
			if (Number(p.args.out[key]) >= 0) continue;
			const g = keyGroup(key);
			if (!g) continue;
			const pool = staleByGroup.get(g.group);
			if (pool && pool.length) {
				// The same input's column first (a saved `rhythmicityy_<y>` becomes `<y>_power`),
				// else any (an input swapped in place keeps the outgoing input's column).
				const same = pool.findIndex((k) => keyGroup(k)?.yId === g.yId);
				const oldKey = pool.splice(same >= 0 ? same : 0, 1)[0];
				const colId = p.args.out[oldKey];
				delete p.args.out[oldKey];
				reusedStale.add(oldKey);
				p.args.out[key] = colId;
				const srcName = getColumnById(g.yId)?.name ?? String(g.yId); // stored name, not display: seeds the output column name
				const col = getColumnById(colId);
				if (col) {
					col.name = key.startsWith('rhythmicityy_')
						? `rhythmicityy_${srcName}`
						: `${srcName}_${key.slice(String(g.yId).length + 1)}`;
				}
				changed = true;
			}
		}

		// Remove stale output keys that weren't reused (incl. other-mode leftovers).
		for (const key of staleKeys) {
			if (reusedStale.has(key)) continue;
			const colId = p.args.out[key];
			if (colId != null && colId >= 0) {
				core.rawData.delete(colId);
				removeColumn(colId);
				if (p.parent) {
					p.parent.columnRefs = p.parent.columnRefs.filter((id) => id !== colId);
				}
			}
			delete p.args.out[key];
			changed = true;
		}

		// Add missing output columns
		if (hideInputs) {
			if (
				activeIds.length > 0 &&
				(p.args.out.rhythmicityx == null || p.args.out.rhythmicityx === -1)
			) {
				const col = new Column({});
				col.name = `rhythmicityx_${p.id ?? ''}`;
				pushObj(col);
				if (p.parent) p.parent.columnRefs = [col.id, ...p.parent.columnRefs];
				p.args.out.rhythmicityx = col.id;
				changed = true;
			}
			for (const yId of activeIds) {
				const srcName = getColumnById(yId)?.name ?? String(yId); // stored name, not display: seeds the output column name
				const key = `rhythmicityy_${yId}`;
				if (p.args.out[key] == null || p.args.out[key] === -1) {
					const col = new Column({});
					col.name = `rhythmicityy_${srcName}`;
					pushObj(col);
					if (p.parent) p.parent.columnRefs = [col.id, ...p.parent.columnRefs];
					p.args.out[key] = col.id;
					changed = true;
				}
			}
		} else {
			for (const yId of activeIds) {
				const srcName = getColumnById(yId)?.name ?? String(yId); // stored name, not display: seeds the output column name
				for (const k of currentOutputKeys) {
					const key = `${yId}_${k}`;
					if (p.args.out[key] == null || p.args.out[key] === -1) {
						const col = new Column({});
						col.name = `${srcName}_${k}`;
						pushObj(col);
						if (p.parent) p.parent.columnRefs = [col.id, ...p.parent.columnRefs];
						p.args.out[key] = col.id;
						changed = true;
					}
				}
			}
			if (activeIds.length > 0) {
				for (const k of currentStatKeys) {
					const key = `stat_${k}`;
					if (p.args.out[key] == null || p.args.out[key] === -1) {
						const col = new Column({});
						// Constructor naming convention for metric out-columns.
						col.name = `${k}_${p.id}`;
						pushObj(col);
						if (p.parent) p.parent.columnRefs = [col.id, ...p.parent.columnRefs];
						p.args.out[key] = col.id;
						changed = true;
					}
				}
			}
		}

		return changed;
	}

	let ownOutIds = $derived.by(() =>
		Object.values(p.args.out ?? {}).filter((v) => typeof v === 'number' && v >= 0)
	);

	let yExcludeIds = $derived.by(() => {
		if (hideInputs) return [];
		const ids = [p.args.xIN, ...ownOutIds];
		return ids.filter((id) => id >= 0);
	});

	onMount(() => {
		// Put the previous result back before anything else: the compute effect
		// skips when nothing changed, and this state died with the last instance.
		// Whether the cached result came back. The placeholder branch below must not
		// overwrite it: that placeholder is rebuilt from the baked output columns alone
		// and carries none of the derived stats, and since the memo already holds this
		// hash the compute effect will not fire to replace it — so the panel would stay
		// stat-less until an input changed.
		const restoredFromMemo = memo.has(getHash);
		if (restoredFromMemo) restore(memo.payload);
		if (!p.args.out) p.args.out = {};
		const needsCompute = syncOutputColumns();
		if (needsCompute) {
			recompute();
		} else if (!restoredFromMemo) {
			// Try to load existing data from rawData (mode-aware)
			const y_results = {};
			let loadedAny = false;
			const primary = getPrimaryKeys(p.args);
			const sharedX =
				hideInputs && p.args.out.rhythmicityx >= 0 && core.rawData.has(p.args.out.rhythmicityx)
					? core.rawData.get(p.args.out.rhythmicityx)
					: null;
			for (const yId of p.args.yIN ?? []) {
				const outputs = {};
				if (hideInputs) {
					const yOutId = p.args.out[`rhythmicityy_${yId}`];
					if (yOutId >= 0 && core.rawData.has(yOutId) && primary.y) {
						outputs[primary.y] = core.rawData.get(yOutId);
						if (sharedX && primary.x) outputs[primary.x] = sharedX;
						loadedAny = true;
					}
				} else {
					for (const k of currentOutputKeys) {
						const outId = p.args.out[`${yId}_${k}`];
						if (outId >= 0 && core.rawData.has(outId)) {
							outputs[k] = core.rawData.get(outId);
							loadedAny = true;
						}
					}
				}
				y_results[yId] = { outputs, stats: {} };
			}
			if (loadedAny) {
				result = { y_results, outputKeys: currentOutputKeys, statKeys: currentStatKeys };
				p.args.valid = true;
				// Always recompute after a load: the rehydrated y_results hold only the
				// output columns, not the transient stats scalars (stats: {}), so the
				// stats panel would otherwise stay blank until a param change forced it.
				recompute();
			} else {
				recompute();
			}
		}
		mounted = true;
	});

	// The wired y inputs that produced no result, with why (rhythmicityanalysis y_notes).
	let noResultNotes = $derived.by(() =>
		(p.args.yIN ?? [])
			.filter((yId) => (result?.y_notes?.[yId]?.length ?? 0) > 0)
			.map((yId) => ({
				yId,
				name: displayNameById(Number(yId), String(yId)),
				notes: result.y_notes[yId]
			}))
	);

	// A p-value (peak_pvalue) uses the app's p rule and never shows as 0; other statistics
	// keep three decimals (utils/formatNumber.js).
	function formatStat(v, key) {
		if (v == null || !Number.isFinite(v)) return '—';
		if (isPValueLabel(key)) return formatP(v);
		const a = Math.abs(v);
		if (a !== 0 && (a < 0.01 || a >= 1e4)) return v.toExponential(3);
		return v.toFixed(3);
	}

	function getStatsData() {
		const headers = ['column', ...currentStatKeys];
		const rows = [];
		for (const yId of p.args.yIN ?? []) {
			const name = displayNameById(Number(yId), String(yId));
			const ys = result?.y_results?.[yId];
			const row = [name];
			for (const k of currentStatKeys) {
				const v = ys?.stats?.[k];
				row.push(Number.isFinite(v) ? v : null);
			}
			rows.push(row);
		}
		return { headers, rows };
	}

	// Publish this node's result tables live, for the Tables that "View stats" (and "View
	// permutations") open; see core/nodeResultTables.
	useNodeResultTables(() => `tableprocess_${p.id}`, {
		// No rows until the analysis has run (the getter lists every y with empty stats).
		stats: { title: 'Rhythmicity stats', get: () => (result ? getStatsData() : null) }
	});
</script>

<!-- Input Section -->
{#if !hideInputs}
	<div class="section-row">
		<div class="tableProcess-label"><span>Input</span></div>
		<div class="control-input-vertical">
			<ControlInput label="Time (x)" associate={false}>
				<ColumnSelector bind:value={p.args.xIN} />
			</ControlInput>
			<ControlInput label="Values (y)" associate={false}>
				<ColumnSelector bind:value={p.args.yIN} excludeColIds={yExcludeIds} multiple={true} />
			</ControlInput>
		</div>
	</div>
{/if}

<!-- Analysis Parameters -->
<div class="section-row">
	<div class="tableProcess-label"><span>Analysis</span></div>
	<div class="control-input-horizontal">
		<ControlInput label="Analysis">
			<AttributeSelect
				bind:value={p.args.analysis}
				options={['periodogram', 'fft', 'correlogram']}
				optionsDisplay={['Periodogram', 'FFT', 'Correlogram']}
			/>
		</ControlInput>
	</div>

	{#if p.args.analysis === 'periodogram'}
		<div class="control-input-horizontal">
			<ControlInput label="Method">
				<AttributeSelect
					bind:value={p.args.pgMethod}
					options={['Lomb-Scargle', 'Chi-squared', 'Enright']}
					optionsDisplay={['Lomb-Scargle', 'Chi-squared', 'Enright']}
				/>
			</ControlInput>
		</div>
		<div class="control-input-horizontal">
			<ControlGroup label={`Period range (${xUnit})`}>
				<ControlInput label="Min">
					<NumberWithUnits bind:value={p.args.periodMin} min="0.01" step="0.5" />
				</ControlInput>
				<ControlInput label="Max">
					<NumberWithUnits bind:value={p.args.periodMax} min="0.01" step="0.5" />
				</ControlInput>
				<ControlInput label="Step">
					<NumberWithUnits bind:value={p.args.periodStep} min="0.001" step="0.01" />
				</ControlInput>
			</ControlGroup>
		</div>
		{#if p.args.pgMethod === 'Chi-squared' || p.args.pgMethod === 'Enright'}
			<div class="control-input-horizontal">
				<ControlInput label={`Bin size (${xUnit})`}>
					<NumberWithUnits
						bind:value={p.args.pgBinSize}
						onInput={() => stopFollowingSampling(p.args)}
						{...periodInputProps(p.args.pgBinSize)}
					/>
				</ControlInput>
				{#if p.args.pgMethod === 'Chi-squared'}
					<ControlInput label="α (significance)">
						<NumberWithUnits bind:value={p.args.pgAlpha} min="0.0001" max="0.9999" step="0.01" />
					</ControlInput>
				{/if}
			</div>
			{#if p.args.pgMethod === 'Chi-squared' && rhythmicityAlphaWarning(p.args)}
				<p class="pg-note" data-testid="rhythmicity-alpha-warning">
					⚠ {rhythmicityAlphaWarning(p.args)}
				</p>
			{/if}
			{#if p.args.pgBinSizeAuto}
				<p class="pg-note">Bin size follows the median sampling interval.</p>
			{/if}
			{#if p.args.pgMethod === 'Enright'}
				<p class="pg-note">
					Power is Enright's amplitude A<sub>p</sub>, the standard deviation of the period-folded
					column means, in the units of y. There is no significance threshold.
				</p>
			{/if}
		{/if}
		{#if (p.args.pgMethod ?? 'Lomb-Scargle') === 'Lomb-Scargle'}
			<!-- One row each: side by side, "Red noise (AR(1))" was cut short at 200 px. -->
			<div class="control-input-horizontal">
				<ControlInput label="Background">
					<AttributeSelect
						bind:value={p.args.pgBackground}
						options={['white', 'red']}
						optionsDisplay={['White noise', 'Red noise (AR(1))']}
					/>
				</ControlInput>
			</div>
			<div class="control-input-horizontal">
				<ControlInput label="α (significance)">
					<NumberWithUnits
						bind:value={p.args.pgAlpha}
						min="0.0001"
						max={LS_ALPHA_MAX}
						step="0.01"
					/>
				</ControlInput>
			</div>
			{#if rhythmicityAlphaWarning(p.args)}
				<p class="pg-note" data-testid="rhythmicity-alpha-warning">
					⚠ {rhythmicityAlphaWarning(p.args)}
				</p>
			{/if}
			<p class="pg-note" data-testid="rhythmicity-significance-note">
				{#if p.args.pgBackground === 'red'}
					Red-noise p: the peak against red (AR(1)) noise with the record's own persistence (the
					red-noise persistence tau), at that one period only (REDFIT, Schulz and Mudelsee 2002), so
					it is not corrected for the many periods tested. The red-noise level is the 1 - α curve,
					the AR(1) red-noise background the power that noise gives on average at these sample
					times. Peak p (family-wise) still tests against white noise.
				{:else}
					White-noise threshold power: the power that uncorrelated (white) noise exceeds anywhere in
					the period range with probability α (Baluev 2008); the peak stands out from white noise
					when Peak p (family-wise) is below α. Activity records are autocorrelated, so this is
					optimistic: the Red noise background (the default for a new node) allows for that, and the
					Surrogate Test node gives a resampling test.
				{/if}
			</p>
		{/if}
	{:else if p.args.analysis === 'fft'}
		<div class="control-input-horizontal">
			<ControlInput label={`Frequency step (${perXUnit}; 0 = auto)`}>
				<NumberWithUnits bind:value={p.args.fftFreqStep} min="0" step="0.001" />
			</ControlInput>
		</div>
		<!-- One row each: side by side, the select cut "Red noise (AR(1))" in a 200 px panel. -->
		<div class="control-input-horizontal">
			<ControlInput label="Background">
				<AttributeSelect
					bind:value={p.args.fftBackground}
					options={['white', 'red']}
					optionsDisplay={['White noise', 'Red noise (AR(1))']}
				/>
			</ControlInput>
		</div>
		<div class="control-input-horizontal">
			<ControlInput label="Alpha">
				<NumberWithUnits bind:value={p.args.fftAlpha} min="0.0001" max="0.9999" step="0.01" />
			</ControlInput>
		</div>
		{#if rhythmicityAlphaWarning(p.args)}
			<p class="pg-note" data-testid="rhythmicity-alpha-warning">
				⚠ {rhythmicityAlphaWarning(p.args)}
			</p>
		{/if}
		<p class="pg-note">
			Fisher p (all frequencies) tests whether the largest peak stands out from uncorrelated (white)
			noise, all the record's Fourier frequencies considered (Fisher's g). Red-noise p (red noise
			only) tests that peak against noise in which each value follows on from the last (AR(1)), at
			its frequency only. Activity records are autocorrelated, so the white-noise test is
			optimistic; the Surrogate Test node gives a resampling test.
		</p>
		<p class="pg-note" data-testid="fft-nyquist-note">
			{#if p.args.fftFreqStep > 0}
				A finer frequency step samples the spectrum between its bins, so the curve stops below the
				Nyquist frequency.
			{:else}
				With an even number of samples the last row is the Nyquist term (a period of two samples, at
				amplitude |X|/N). It is never the peak and is not part of Fisher's g.
			{/if}
		</p>
	{:else if p.args.analysis === 'correlogram'}
		<div class="control-input-horizontal">
			<ControlInput label={`Min lag (${xUnit})`}>
				<NumberWithUnits bind:value={p.args.corrMinLag} min="0" step="1" />
			</ControlInput>
		</div>
		<div class="control-input-horizontal">
			<ControlInput label={`Max lag (${xUnit}; 0 = half range)`}>
				<NumberWithUnits bind:value={p.args.corrMaxLag} min="0" step="1" />
			</ControlInput>
		</div>
		<div class="control-input-horizontal">
			<ControlInput label="Standard ACF (÷N, as R acf / MATLAB autocorr)">
				<input type="checkbox" bind:checked={p.args.corrBiased} />
			</ControlInput>
		</div>
		<p class="pg-note" data-testid="rhythmicity-index-note">
			Peak correlation (r) is the first peak after lag 0. The rhythmicity index (RI) is Dowse's: the
			third peak counting lag 0 as the first, each peak the top of a run of positive r. A peak that
			stays below zero is not counted, so the next positive run is taken instead. Dowse calls a
			record with RI below 2/√N arrhythmic (N the samples; the correlogram's white-noise line).
			{#if p.args.corrMinLag > 0}
				It needs the correlogram from lag 0, so it is blank with a min lag.
			{/if}
		</p>
	{/if}
</div>

<!-- Output / Stats -->
<details open>
	<summary class="section-details-summary">Output</summary>
	<div class="section-row">
		<div class="section-content">
			{#if calculating}
				<LoadingSpinner message="Running analysis…" />
			{:else if calcError}
				<ErrorBox title="The analysis failed." message={calcError} onretry={recompute} />
			{:else if p.args.valid && (p.args.yIN ?? []).length > 0}
				{@const primary = getPrimaryKeys(p.args)}
				<div class="tp-outputs">
					{#if hideInputs && p.args.out.rhythmicityx >= 0}
						{@const xOut = getColumnById(p.args.out.rhythmicityx)}
						{#if xOut}
							<div class="tp-output-row">
								<span class="tp-output-label">{keyLabel(primary.x)} (shared)</span>
								<ColumnComponent col={xOut} />
							</div>
						{/if}
					{/if}
					{#each p.args.yIN ?? [] as yId (yId)}
						{@const srcName = displayNameById(Number(yId), yId)}
						{@const yResult = result?.y_results?.[yId]}
						<div class="tp-output-block">
							<p><strong>{srcName}</strong></p>
							{#if hideInputs}
								{@const yOutId = p.args.out[`rhythmicityy_${yId}`]}
								{#if yOutId >= 0}
									{@const yOutCol = getColumnById(yOutId)}
									{#if yOutCol}
										<div class="tp-output-row">
											<span class="tp-output-label">{keyLabel(primary.y)}</span>
											<ColumnComponent col={yOutCol} />
										</div>
									{/if}
								{/if}
							{:else}
								{#each currentOutputKeys as k (k)}
									{@const outId = p.args.out[`${yId}_${k}`]}
									{#if outId >= 0}
										{@const col = getColumnById(outId)}
										{#if col}
											<div class="tp-output-row">
												<span class="tp-output-label">{keyLabel(k)}</span>
												<ColumnComponent {col} />
											</div>
										{/if}
									{/if}
								{/each}
							{/if}
							{#if yResult?.stats}
								<div class="tp-stats">
									{#each currentStatKeys as k (k)}
										<p>
											{keyLabel(k)}: {formatStat(yResult.stats[k], k)}
											{#if Number.isFinite(yResult.stats[k])}
												<StoreValueButton
													label={k}
													getter={() => result?.y_results?.[yId]?.stats?.[k]}
													{...storedValueNames(`${p.args.analysis}_${k}`, yId)}
													source="Rhythmicity ({p.args.analysis})"
												/>
											{/if}
										</p>
									{/each}
								</div>
							{/if}
							{#if yResult?.notice}
								<p class="tp-notice">{yResult.notice}</p>
							{/if}
							{#each yResult?.warnings ?? [] as warning, wi (wi)}
								<p class="tp-notice" data-testid="rhythmicity-warning">{warning}</p>
							{/each}
							{#each result?.y_notes?.[yId] ?? [] as note, ni (ni)}
								<p class="tp-notice" data-testid="rhythmicity-no-result">No result: {note}</p>
							{/each}
						</div>
					{/each}
				</div>
			{:else if noResultNotes.length > 0}
				<!-- Nothing could be computed, and the node says why (a text column, no rows with
				     numbers) instead of asking for columns that are already wired. -->
				{#each noResultNotes as n (n.yId)}
					<div class="tp-output-block">
						<p><strong>{n.name}</strong></p>
						{#each n.notes as note, ni (ni)}
							<p class="tp-notice" data-testid="rhythmicity-no-result">No result: {note}</p>
						{/each}
					</div>
				{/each}
			{:else}
				<p>Select X and Y columns to run the analysis.</p>
			{/if}
		</div>
	</div>
</details>

{#if !calculating && p.args.valid && currentStatKeys.length > 0}
	<div class="tp-stat-actions">
		<button
			class="tp-stat-btn"
			onclick={() =>
				showNodeResultTable({
					sourceNodeId: `tableprocess_${p.id}`,
					resultKey: 'stats',
					title: 'Rhythmicity stats',
					get: getStatsData
				})}>View stats</button
		>
		<button
			class="tp-stat-btn"
			onclick={() => {
				const { headers, rows } = getStatsData();
				saveStaticDataAsCSV('rhythmicity_stats', headers, rows);
			}}>Download stats</button
		>
	</div>
{/if}

<style>
	.pg-note {
		font-size: var(--font-xs);
		color: var(--color-text-muted);
		line-height: 1.4;
		margin: 0 0 var(--space-3) 0;
	}
	.tp-output-block {
		margin-bottom: var(--space-4);
		padding-bottom: var(--space-2);
		border-bottom: 1px solid var(--color-lightness-95);
	}
	.tp-notice {
		font-size: var(--font-xs);
		color: var(--color-warning-text);
		background: var(--color-warning-bg);
		border-radius: var(--radius-sm);
		padding: var(--space-1) var(--space-2);
		margin: var(--space-1) 0 0;
		line-height: 1.4;
		overflow-wrap: anywhere;
	}
	.tp-stats {
		margin-top: var(--space-2);
		padding-left: var(--space-2);
	}
	.tp-stats p {
		margin: 0.15rem 0;
	}
	.tp-stat-actions {
		display: flex;
		gap: 0.4rem;
		margin-top: 0.3rem;
	}
	.tp-stat-btn {
		font-size: var(--font-xs);
		padding: var(--space-2) var(--space-4);
		border: 1px solid var(--color-lightness-75);
		border-radius: var(--radius-xs);
		background: none;
		cursor: pointer;
		color: var(--color-lightness-35);
	}
	.tp-stat-btn:hover {
		background: var(--color-lightness-95);
		border-color: var(--color-lightness-55);
	}
</style>
