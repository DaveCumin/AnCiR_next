<script module>
	// Surrogate significance test — is the rhythm in this series stronger than a
	// null that KEEPS its nuisance structure?
	//
	// The point of this node over the permutation test already built into the fit
	// nodes: plain shuffling destroys autocorrelation, and real time series are
	// autocorrelated whether or not they are rhythmic, so a shuffle null is far too
	// easy to beat. These surrogates preserve the structure and randomise only the
	// part under test. See utils/surrogates.js for which null answers which
	// question — the pairing matters, and the node surfaces a warning when it is
	// wrong (surrogateAdvice).
	import { writeOutputColumn } from '$lib/tableProcesses/outputColumns.js';
	import { nodeMemo, restoreOrCompute } from '$lib/core/computeMemo.js';
	import { getColumnById } from '$lib/core/Column.svelte';
	import { surrogateTest, surrogateAdvice } from '$lib/utils/surrogates.js';
	import { computeFFT, regridUniform } from '$lib/utils/fft.js';

	/**
	 * The nulls this node offers. Its statistic asks "is there a rhythm in this band", and
	 * phase-randomised and AAFT surrogates keep the amplitude spectrum, rhythm included, so
	 * they are not a null for that question: once they were computed at the series' own
	 * length (SPEC-4) every surrogate reproduced the observed band power and p was 1 on
	 * every record, rhythmic or not. Before that fix they were worse than powerless: the
	 * power-of-two padding broke the spectrum and they called 47 to 58% of white-noise
	 * records rhythmic. They remain in utils/surrogates.js for association questions.
	 */
	// Kept in step with the method select below, which lists them inline so the
	// param-coverage guard can read them.
	export const SURROGATE_NODE_METHODS = ['block', 'ar1', 'shuffle'];

	const displayName = 'Surrogate Test';

	/**
	 * Block length (h) of the block bootstrap. A new node starts at 6 h, a quarter of a daily
	 * cycle (decision 2026-11-01): a 24 h block always holds one whole cycle, so every bootstrap
	 * series is a chain of complete cycles at random phases, its band power keeps part of the
	 * rhythm and the null is pushed up. On 10-day hourly AR(1) records (phi 0.5) with a 24 h
	 * cosine (surrogates.blockPower.test.js, 400 records x 199 surrogates): size 0.005 with
	 * 24 h blocks against 0.043 with 6 h blocks, power at amplitude 0.6 0.49 against 0.78.
	 * The block length is absolute hours (the test band is set separately), so a non-daily
	 * rhythm wants about a quarter of its own period (3 h for a 12.4 h tidal rhythm).
	 */
	export const NEW_NODE_BLOCK_HOURS = 6;
	/** The block length of every Surrogate Test saved before the setting's default changed. */
	export const LEGACY_BLOCK_HOURS = 24;

	const defaults = new Map([
		['xIN', { val: -1 }], // time
		['yIN', { val: -1 }], // values
		['method', { val: 'block' }],
		['nSurrogates', { val: 199 }],
		['seed', { val: 12345 }],
		// A NEW node's block (every creation path reads these defaults: the palette, the in-app AI
		// edit, the MCP engine and the Worker's draft normalizer). A saved node always stored its
		// own length; one that somehow lacks it computes, and is shown, with the legacy one-cycle
		// block (LEGACY_BLOCK_HOURS: the compute fallback and the mount-time write below).
		['blockLengthHours', { val: NEW_NODE_BLOCK_HOURS }],
		['periodMin', { val: 20 }],
		['periodMax', { val: 28 }],
		['out', { pvalue: { val: -1 }, observed: { val: -1 } }],
		['valid', { val: false }]
	]);

	/**
	 * Peak spectral power inside the target period band.
	 *
	 * Band-limited on purpose. A global spectral maximum is the wrong statistic
	 * against a red-noise null: an AR(1) fitted to a smooth rhythm has alpha near
	 * 1 and piles power at the LOWEST frequencies, so a global max compares a 24 h
	 * peak against a 200 h one and the test loses all power.
	 */
	function bandPowerStatistic(times, periodMin, periodMax) {
		return (y) => {
			const { frequencies, magnitudes, nyquistIndex } = computeFFT(times, y);
			let best = 0;
			// Below Nyquist, as the FFT peak (fft.js, THE NYQUIST TERM).
			const n = nyquistIndex >= 0 ? nyquistIndex : frequencies.length;
			for (let i = 0; i < n; i++) {
				const period = 1 / frequencies[i];
				if (period >= periodMin && period <= periodMax && magnitudes[i] > best) {
					best = magnitudes[i];
				}
			}
			return best;
		};
	}

	/** @returns {[{pValue:number, observed:number, nSurrogates:number, advice:string, reason:string}, boolean]} */
	export function surrogatetest(argsIN) {
		const empty = { pValue: NaN, observed: NaN, nSurrogates: 0, advice: '', reason: 'no input' };
		const xId = argsIN.xIN;
		const yId = argsIN.yIN;
		if (xId == null || xId === -1 || yId == null || yId === -1) return [empty, false];
		const xCol = getColumnById(xId);
		const yCol = getColumnById(yId);
		if (!xCol || !yCol) return [empty, false];

		// A `time` column's raw data is epoch MILLISECONDS. Reading it raw would
		// make dt 1.8e6, so `blockLengthHours` would round to a ONE-SAMPLE block —
		// i.e. a plain shuffle, the anti-conservative null this node exists to
		// avoid — and the period band would match nothing. Same idiom as Cosinor /
		// BinnedData / AverageProfile.
		const rawTimes = (xCol.type === 'time' ? xCol.hoursSinceStart : xCol.getData()) ?? [];
		const rawValues = yCol.getData() ?? [];
		if (rawTimes.length < 8 || rawValues.length < 8) {
			return [{ ...empty, reason: 'need at least 8 samples' }, false];
		}

		// A refusal clears the metric ports, so a downstream node never reads the result of
		// an earlier run as if it belonged to the current inputs.
		const refuse = (reason) => {
			writeOut(argsIN.out?.pvalue, [NaN]);
			writeOut(argsIN.out?.observed, [NaN]);
			return [{ ...empty, reason }, false];
		};

		const method = argsIN.method ?? 'block';
		if (!SURROGATE_NODE_METHODS.includes(method)) {
			// A saved session may still name one; refuse with the reason rather than run it.
			return refuse(
				`This node tests for a rhythm, which "${method}" surrogates cannot do: ` +
					surrogateAdvice(method, 'rhythmicity')
			);
		}

		// The statistic is an FFT, so the series goes onto its own uniform grid first
		// (regridUniform, the rule every FFT caller shares): up to 3 missing samples in a row
		// are interpolated, a longer gap is refused with a reason. The surrogates are drawn
		// from the gridded series, so every surrogate and the observed series share one time
		// axis. Joining the two sides of a gap (the old behaviour) shifted the 24 h peak to 31 h.
		const g = regridUniform(rawTimes, rawValues);
		if (!g.ok) return refuse(`Cannot run the FFT statistic: ${g.reason}`);
		const values = g.y;
		const times = values.map((_, i) => g.t0 + i * g.dt);

		// Block length is given in HOURS but the bootstrap works in SAMPLES: the units trap
		// that silently makes a "24 h" block one sample long. The step is the grid step.
		const dt = g.dt;
		const blockSamples =
			Number.isFinite(dt) && dt > 0
				? Math.max(1, Math.round((Number(argsIN.blockLengthHours) || LEGACY_BLOCK_HOURS) / dt))
				: 24;

		const periodMin = Number(argsIN.periodMin) || 20;
		const periodMax = Number(argsIN.periodMax) || 28;

		const res = surrogateTest(values, bandPowerStatistic(times, periodMin, periodMax), {
			method,
			nSurrogates: Math.max(9, Math.floor(Number(argsIN.nSurrogates) || 199)),
			seed: Number(argsIN.seed) || 12345,
			blockLength: blockSamples
		});

		const advice = surrogateAdvice(method, 'rhythmicity');

		writeOut(argsIN.out?.pvalue, [res.pValue]);
		writeOut(argsIN.out?.observed, [res.observed]);

		return [
			{
				pValue: res.pValue,
				observed: res.observed,
				nSurrogates: res.nSurrogates,
				advice,
				reason: res.reason,
				nFilled: g.nFilled
			},
			res.valid
		];
	}

	function writeOut(outId, values) {
		writeOutputColumn(outId, values, { processHash: crypto.randomUUID() });
	}

	export const definition = {
		displayName,
		defaults,
		func: surrogatetest,
		columnIdFields: { scalar: ['xIN', 'yIN'] },
		nodeSpec: {
			id: 'tableprocess.surrogatetest',
			inputs: [
				{ name: 'xIN', kind: 'column', cardinality: 'one' },
				{ name: 'yIN', kind: 'column', cardinality: 'one' }
			],
			outputs: [
				{ name: 'pvalue', kind: 'column', cardinality: 'one', metric: true },
				{ name: 'observed', kind: 'column', cardinality: 'one', metric: true }
			]
		}
	};
</script>

<script>
	import { formatP, pEquals } from '$lib/utils/formatNumber.js';
	import ColumnSelector from '$lib/components/inputs/ColumnSelector.svelte';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import NumberWithUnits from '$lib/components/inputs/NumberWithUnits.svelte';
	import AttributeSelect from '$lib/components/inputs/AttributeSelect.svelte';
	import { onMount, untrack } from 'svelte';

	let { p = $bindable() } = $props();
	// A node saved without a block length computed with one cycle (the compute fallback); write
	// it so the setting shows the length the result came from. A new node carries 6 h already.
	if (p.args.blockLengthHours == null) p.args.blockLengthHours = LEGACY_BLOCK_HOURS;

	let mounted = $state(false);
	let result = $state({ pValue: NaN, observed: NaN, nSurrogates: 0, advice: '', reason: '' });

	let xCol = $derived(p.args.xIN >= 0 ? getColumnById(p.args.xIN) : null);
	let yCol = $derived(p.args.yIN >= 0 ? getColumnById(p.args.yIN) : null);
	let getHash = $derived.by(
		() =>
			(xCol?.getDataHash ?? '') +
			'|' +
			(yCol?.getDataHash ?? '') +
			'|' +
			[
				p.args.method,
				p.args.nSurrogates,
				p.args.seed,
				p.args.blockLengthHours,
				p.args.periodMin,
				p.args.periodMax
			].join(':')
	);
	// Backed by the session-lifetime compute memo, so a view switch (which destroys
	// and rebuilds this component) does not recompute unchanged inputs.
	const memo = nodeMemo(p, 'tableprocess');

	function recompute() {
		const [res, valid] = surrogatetest(p.args);
		p.args.valid = valid;
		result = res;
		// Record the result so a remount (a view switch rebuilds this component)
		// can restore it instead of running the analysis again.
		memo.hash = getHash;
		memo.payload = result;
	}

	$effect(() => {
		const h = getHash;
		if (!mounted) return;
		if (h !== memo.hash) {
			untrack(() => recompute());
			memo.hash = h;
		}
	});
	function restore(cached) {
		result = cached;
	}
	// Every mounted instance follows the shared result: with the node expanded on
	// the canvas AND selected in the control panel there are two, and only the
	// first to run the effect above computes (see computeMemo.js).
	$effect(() => memo.follow(getHash, restore));

	onMount(() => {
		if (!p.args.out) p.args.out = {};
		// Nothing changed since this node last ran? Put the previous result back
		// rather than recomputing: result lives only in this component, so it
		// was lost when the view switch destroyed the last instance.
		restoreOrCompute(memo, getHash, restore, recompute);
		mounted = true;
	});

	const fmt = (v, dp = 4) => (Number.isFinite(v) ? Number(v).toFixed(dp) : '—');
</script>

<div class="section-row">
	<div class="tableProcess-label"><span>Input</span></div>
	<ControlInput label="Time (x)" associate={false}>
		<ColumnSelector bind:value={p.args.xIN} onChange={recompute} />
	</ControlInput>
	<ControlInput label="Values (y)" associate={false}>
		<ColumnSelector bind:value={p.args.yIN} onChange={recompute} />
	</ControlInput>
</div>

<div class="section-row">
	<div class="tableProcess-label"><span>Null model</span></div>
	<ControlInput label="Surrogate">
		<AttributeSelect
			bind:value={p.args.method}
			options={['block', 'ar1', 'shuffle']}
			optionsDisplay={['Block bootstrap', 'AR(1) red noise', 'Shuffle (not recommended)']}
		/>
	</ControlInput>
	<p class="tp-hint">
		Phase-randomised and AAFT surrogates are not offered: they keep the power spectrum, so they keep
		the rhythm being tested and cannot answer whether it is there.
	</p>
	{#if p.args.method === 'block'}
		<ControlInput label="Block length (h)">
			<NumberWithUnits bind:value={p.args.blockLengthHours} min="1" step="1" />
		</ControlInput>
		<p class="tp-hint">
			About a quarter of the period works best (6 h for a daily rhythm): the test stays near its
			nominal 5% with the most power. A block of one whole cycle keeps each cycle intact and makes
			the test very conservative.
		</p>
	{/if}
</div>

{#if result.advice}
	<p class="tp-warn">{result.advice}</p>
{/if}

<div class="section-row">
	<div class="tableProcess-label"><span>Band</span></div>
	<div class="control-input-horizontal">
		<ControlInput label="Min period (h)">
			<NumberWithUnits bind:value={p.args.periodMin} min="0.1" step="1" />
		</ControlInput>
		<ControlInput label="Max period (h)">
			<NumberWithUnits bind:value={p.args.periodMax} min="0.1" step="1" />
		</ControlInput>
	</div>
</div>

<div class="section-row">
	<div class="tableProcess-label"><span>Resampling</span></div>
	<div class="control-input-horizontal">
		<ControlInput label="Surrogates">
			<NumberWithUnits bind:value={p.args.nSurrogates} min="9" step="100" />
		</ControlInput>
		<ControlInput label="Seed">
			<NumberWithUnits bind:value={p.args.seed} step="1" />
		</ControlInput>
	</div>
</div>

{#if p.args.valid}
	<details open>
		<summary class="section-details-summary">Result</summary>
		<p class="tp-result">
			p {pEquals(result.pValue)} &nbsp;·&nbsp; observed statistic = {fmt(result.observed, 3)}
			&nbsp;·&nbsp; {result.nSurrogates} surrogates
		</p>
		{#if result.nFilled > 0}
			<p class="tp-hint">
				{result.nFilled} missing sample{result.nFilled > 1 ? 's were' : ' was'} filled by linear interpolation
				before the test.
			</p>
		{/if}
		<p class="tp-hint">
			The smallest p this can report is 1/({result.nSurrogates} + 1) = {formatP(
				1 / (result.nSurrogates + 1)
			)}; raise the surrogate count for a finer resolution.
		</p>
	</details>
{:else if result.reason}
	<p class="tp-hint">{result.reason}</p>
{:else}
	<p>Wire a time column and a values column.</p>
{/if}

<style>
	.tp-hint,
	.tp-result {
		font-size: var(--font-size-small, 0.8rem);
		color: var(--color-text-muted);
		margin: var(--space-2) 0;
	}
	.tp-result {
		color: var(--text-color, inherit);
		font-variant-numeric: tabular-nums;
	}
	.tp-warn {
		font-size: var(--font-size-small, 0.8rem);
		background: var(--warn-bg, #fff6e0);
		border-left: 3px solid var(--warn-border, #e0a800);
		padding: var(--space-2);
		margin: var(--space-2) 0;
	}
</style>
