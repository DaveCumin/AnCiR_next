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
	 * The two questions the node answers (`question`), each with its own nulls.
	 *
	 * 'rhythm' (the default, and every node saved before the option existed): is there a rhythm
	 * in the period band? Block bootstrap, AR(1) red noise or Shuffle. Phase-randomised and AAFT
	 * surrogates keep the amplitude spectrum, rhythm included, so they are not a null for this
	 * question: once they were computed at the series' own length (SPEC-4) every surrogate
	 * reproduced the observed band power and p was 1 on every record, rhythmic or not. Before
	 * that fix they were worse than powerless: the power-of-two padding broke the spectrum and
	 * they called 47 to 58% of white-noise records rhythmic.
	 *
	 * 'coupling' (2026-12-16): are two series on one time axis related beyond what their own
	 * spectra explain? Phase-randomised or AAFT surrogates of the first series (y), the second
	 * (y2) kept as it is, and |Pearson r| at lag 0 as the statistic (Ebisuzaki 1997, J. Climate
	 * 10:2147-2153). Each surrogate keeps the first series' spectrum, so its rhythm and its
	 * autocorrelation, and scrambles only its timing relative to the second: exactly the feature
	 * under test. Two rhythms that keep the same timing are coupled; two that share a period by
	 * chance, at unrelated phases, are not (the plain t-test of r calls them related far too
	 * often, because neither series has independent samples). Analysis book Ch 6, tab:surrogates.
	 */
	// Kept in step with the method select below, which lists them inline so the
	// param-coverage guard can read them.
	export const SURROGATE_NODE_METHODS = ['block', 'ar1', 'shuffle'];
	export const COUPLING_METHODS = ['phase', 'aaft'];
	export const SURROGATE_QUESTIONS = ['rhythm', 'coupling'];

	const displayName = 'Surrogate Test';

	/**
	 * Block length (h) of the block bootstrap. A new node starts at 12 h, half a daily cycle
	 * (decision 2026-12-16, replacing the 6 h of 2026-11-01).
	 *
	 * Two failures bound the choice. A block of one whole cycle (24 h, the default before
	 * 2026-11) always holds a complete cycle, so every bootstrap series is a chain of whole
	 * cycles at random phases, its band power keeps part of the rhythm and the test is very
	 * conservative (size 0.017 to 0.022 with this node's statistic, a third of the power lost).
	 * A short block cuts the record's autocorrelation at every join, so the bootstrap series is
	 * whiter than the record and the test calls slowly wandering noise rhythmic too often: with
	 * 6 h blocks 9.4% and 7.9% of rhythm-free AR(1) records (lag-one 0.5 and 0.8) were
	 * significant at 5% with this node's statistic, 9.6% and 8.8% with the 24 h cosinor F (the
	 * Analysis book's Ch 6 simulation found 7.7% at 0.8, figures/ch06_surrogates.py). 12 h
	 * blocks gave 3.0% to 5.3% with this node's statistic on 10-day hourly records (lag-one 0 to
	 * 0.9), at most 6.5% on 20-day records and 4.9% at 15 min sampling, and 5.0% to 6.9% with
	 * the cosinor F (the AR(1) null itself gave 5.6% to 6.1% there). 18 h blocks held the level
	 * everywhere but gave up a further 6 to 9 points of power, so 12 h is the compromise: most of
	 * the 6 h excess removed for a few points of power. The automatic block length of Politis and
	 * White (2004, Econometric Reviews 23:53-70; corrected Patton, Politis and White 2009), which
	 * targets the variance of a mean, did not hold the level here (7.9% at lag-one 0.5).
	 * Numbers: surrogates.blockPower.test.js
	 * (1000 records x 199 surrogates per cell). The block length is absolute hours (the test band
	 * is set separately), so a non-daily rhythm wants about half its own period (6 h for a
	 * 12.4 h tidal rhythm).
	 */
	export const NEW_NODE_BLOCK_HOURS = 12;
	/** The block length of every Surrogate Test saved before the setting's default changed. */
	export const LEGACY_BLOCK_HOURS = 24;

	const defaults = new Map([
		['xIN', { val: -1 }], // time
		['yIN', { val: -1 }], // values
		// 'rhythm' | 'coupling' (SURROGATE_QUESTIONS). Coupling reads y2IN and the coupling methods.
		['question', { val: 'rhythm' }],
		['y2IN', { val: -1 }], // the second series (coupling only)
		['method', { val: 'block' }],
		['nSurrogates', { val: 199 }],
		['seed', { val: 12345 }],
		// A NEW node's block (every creation path reads these defaults: the palette, the in-app AI
		// edit, the MCP engine and the Worker's draft normalizer). A saved node always stored its
		// own length (6 h for one made between 2026-11-01 and 2026-12-16, kept); one that somehow
		// lacks it computes, and is shown, with the legacy one-cycle block (LEGACY_BLOCK_HOURS: the
		// compute fallback and the mount-time write below).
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

	/**
	 * |Pearson r| between a surrogate of the first series and the second, kept fixed (the
	 * coupling statistic). NaN when either is constant.
	 */
	function absCorrelationWith(other) {
		const n = other.length;
		let mb = 0;
		for (const v of other) mb += v;
		mb /= n;
		let sbb = 0;
		for (const v of other) sbb += (v - mb) * (v - mb);
		return (a) => {
			if (a.length !== n) return NaN;
			let ma = 0;
			for (const v of a) ma += v;
			ma /= n;
			let sab = 0;
			let saa = 0;
			for (let i = 0; i < n; i++) {
				sab += (a[i] - ma) * (other[i] - mb);
				saa += (a[i] - ma) * (a[i] - ma);
			}
			return Math.abs(sab / Math.sqrt(saa * sbb));
		};
	}

	/** Pearson r of two equal-length arrays (signed, for the readout). */
	function correlation(a, b) {
		const n = a.length;
		let ma = 0;
		let mb = 0;
		for (let i = 0; i < n; i++) {
			ma += a[i];
			mb += b[i];
		}
		ma /= n;
		mb /= n;
		let sab = 0;
		let saa = 0;
		let sbb = 0;
		for (let i = 0; i < n; i++) {
			sab += (a[i] - ma) * (b[i] - mb);
			saa += (a[i] - ma) * (a[i] - ma);
			sbb += (b[i] - mb) * (b[i] - mb);
		}
		return sab / Math.sqrt(saa * sbb);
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
		if (argsIN.question === 'coupling') return couplingTest(argsIN, rawTimes, rawValues, refuse);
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

	/** The coupling question: phase or AAFT surrogates of y against y2 kept fixed. */
	function couplingTest(argsIN, rawTimes, rawValues, refuse) {
		const method = argsIN.method ?? 'block';
		if (!COUPLING_METHODS.includes(method)) {
			return refuse(
				`Coupling is tested with phase-randomised or AAFT surrogates, which keep each series' rhythm and scramble only their relative timing; "${method}" surrogates destroy the rhythm itself, so two rhythmic series would look coupled.`
			);
		}
		const y2Id = argsIN.y2IN;
		const y2Col = y2Id == null || y2Id === -1 ? null : getColumnById(y2Id);
		if (!y2Col) return refuse('Wire the second series (y2) to test coupling.');
		const raw2 = y2Col.getData() ?? [];
		if (raw2.length !== rawValues.length || rawValues.length !== rawTimes.length) {
			return refuse(
				`The two series must share the time column and have the same number of rows (${rawValues.length} and ${raw2.length}).`
			);
		}
		// Both series go onto the same uniform grid (regridUniform, as the rhythm question): short
		// runs of missing samples are interpolated, a long gap is refused.
		const g1 = regridUniform(rawTimes, rawValues);
		if (!g1.ok) return refuse(`Cannot put the first series on a regular grid: ${g1.reason}`);
		const g2 = regridUniform(rawTimes, raw2);
		if (!g2.ok) return refuse(`Cannot put the second series on a regular grid: ${g2.reason}`);
		if (g1.y.length !== g2.y.length || g1.t0 !== g2.t0 || g1.dt !== g2.dt) {
			return refuse('The two series cover different times; trim them to the same rows.');
		}
		const res = surrogateTest(g1.y, absCorrelationWith(g2.y), {
			method,
			nSurrogates: Math.max(9, Math.floor(Number(argsIN.nSurrogates) || 199)),
			seed: Number(argsIN.seed) || 12345
		});
		if (!res.valid) return refuse(res.reason);
		writeOut(argsIN.out?.pvalue, [res.pValue]);
		writeOut(argsIN.out?.observed, [res.observed]);
		return [
			{
				pValue: res.pValue,
				observed: res.observed,
				correlation: correlation(g1.y, g2.y),
				nSurrogates: res.nSurrogates,
				advice: surrogateAdvice(method, 'association'),
				reason: '',
				nFilled: (g1.nFilled ?? 0) + (g2.nFilled ?? 0)
			},
			true
		];
	}

	function writeOut(outId, values) {
		writeOutputColumn(outId, values, { processHash: crypto.randomUUID() });
	}

	export const definition = {
		displayName,
		defaults,
		func: surrogatetest,
		columnIdFields: { scalar: ['xIN', 'yIN', 'y2IN'] },
		nodeSpec: {
			id: 'tableprocess.surrogatetest',
			inputs: [
				{ name: 'xIN', kind: 'column', cardinality: 'one' },
				{ name: 'yIN', kind: 'column', cardinality: 'one' },
				{ name: 'y2IN', kind: 'column', cardinality: 'one', display: 'y2' }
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
	// it so the setting shows the length the result came from. A new node carries 12 h already.
	if (p.args.blockLengthHours == null) p.args.blockLengthHours = LEGACY_BLOCK_HOURS;
	// A node saved before the coupling question tested for a rhythm (the compute's reading of a
	// missing question); write it so the select shows it.
	if (p.args.question == null) p.args.question = 'rhythm';

	let mounted = $state(false);
	let result = $state({ pValue: NaN, observed: NaN, nSurrogates: 0, advice: '', reason: '' });

	let xCol = $derived(p.args.xIN >= 0 ? getColumnById(p.args.xIN) : null);
	let yCol = $derived(p.args.yIN >= 0 ? getColumnById(p.args.yIN) : null);
	let y2Col = $derived(p.args.y2IN >= 0 ? getColumnById(p.args.y2IN) : null);
	let coupling = $derived(p.args.question === 'coupling');
	let getHash = $derived.by(
		() =>
			(xCol?.getDataHash ?? '') +
			'|' +
			(yCol?.getDataHash ?? '') +
			'|' +
			(coupling ? (y2Col?.getDataHash ?? '') : '') +
			'|' +
			[
				p.args.question,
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

	// Each question has its own nulls: switching keeps a method only if it belongs to the new
	// question, else takes that question's first (block bootstrap; phase-randomised).
	function setQuestion(q) {
		p.args.question = q;
		const allowed = q === 'coupling' ? COUPLING_METHODS : SURROGATE_NODE_METHODS;
		if (!allowed.includes(p.args.method)) p.args.method = allowed[0];
	}
</script>

<div class="section-row">
	<div class="tableProcess-label"><span>Question</span></div>
	<ControlInput label="Test for">
		<AttributeSelect
			bind:value={p.args.question}
			onChange={(v) => setQuestion(v)}
			options={['rhythm', 'coupling']}
			optionsDisplay={['A rhythm in one series', 'Coupling between two series']}
		/>
	</ControlInput>
</div>

<div class="section-row">
	<div class="tableProcess-label"><span>Input</span></div>
	<ControlInput label="Time (x)" associate={false}>
		<ColumnSelector bind:value={p.args.xIN} onChange={recompute} />
	</ControlInput>
	<ControlInput label={coupling ? 'Series 1 (y)' : 'Values (y)'} associate={false}>
		<ColumnSelector bind:value={p.args.yIN} onChange={recompute} />
	</ControlInput>
	{#if coupling}
		<ControlInput label="Series 2 (y2)" associate={false}>
			<ColumnSelector bind:value={p.args.y2IN} onChange={recompute} />
		</ControlInput>
	{/if}
</div>

<div class="section-row">
	<div class="tableProcess-label"><span>Null model</span></div>
	{#if coupling}
		<ControlInput label="Surrogate">
			<AttributeSelect
				bind:value={p.args.method}
				options={['phase', 'aaft']}
				optionsDisplay={['Phase-randomised', 'AAFT (skewed or count data)']}
			/>
		</ControlInput>
		<p class="tp-hint">
			Series 1 is phase-randomised, series 2 is kept, and the statistic is their correlation |r|.
			Each surrogate keeps series 1's rhythm and autocorrelation and scrambles only its timing
			against series 2. A shared rhythm alone is weak evidence (two rhythms of one period line up by
			chance often); coupling shows in shared departures from the rhythm.
		</p>
	{:else}
		<ControlInput label="Surrogate">
			<AttributeSelect
				bind:value={p.args.method}
				options={['block', 'ar1', 'shuffle']}
				optionsDisplay={['Block bootstrap', 'AR(1) red noise', 'Shuffle (not recommended)']}
			/>
		</ControlInput>
		<p class="tp-hint">
			Phase-randomised and AAFT surrogates keep the power spectrum, so they keep the rhythm being
			tested and cannot answer whether it is there. They test coupling between two series instead.
		</p>
	{/if}
	{#if !coupling && p.args.method === 'block'}
		<ControlInput label="Block length (h)">
			<NumberWithUnits bind:value={p.args.blockLengthHours} min="1" step="1" />
		</ControlInput>
		<p class="tp-hint">
			About half the period works best (12 h for a daily rhythm): the test stays at or below its
			nominal 5% however autocorrelated the record. Shorter blocks cut the autocorrelation at every
			join and call wandering noise rhythmic too often; a block of one whole cycle keeps each cycle
			intact and makes the test very conservative.
		</p>
	{/if}
</div>

{#if result.advice}
	<p class="tp-warn">{result.advice}</p>
{/if}

{#if !coupling}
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
{/if}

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
			p {pEquals(result.pValue)} &nbsp;·&nbsp; {coupling
				? `r = ${fmt(result.correlation, 3)} (|r| tested)`
				: `observed statistic = ${fmt(result.observed, 3)}`}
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
	<p>
		{coupling
			? 'Wire a time column and the two series.'
			: 'Wire a time column and a values column.'}
	</p>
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
