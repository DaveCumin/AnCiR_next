<script module>
	// @ts-nocheck
	// Cross-correlation — the cross-correlogram of two series.
	//
	// Two single-column inputs (series A = xIN, series B = yIN). For each lag k in
	// [-maxLag, maxLag], r(k) is the correlation between A[t] and B[t+k] on the overlapping
	// segment. Outputs three equal-length array columns (lag, correlation, pvalue) and two metric
	// ports, peakLag and peakR (one value each), the peak under `peakRule`: the largest POSITIVE r
	// by default, so an inverse (anti-phase) relationship is never read as a lead; 'nearest' is
	// Dowse's peak nearest lag 0; 'absolute' the largest |r|. A peak at k > 0 means B follows A by k samples, so A LEADS
	// (B[t] = A[t - 3] peaks at k = +3); k < 0 means B leads. The pvalue column tests the
	// PREWHITENED correlation at each lag (A's AR filter applied to both series), because the
	// raw r of two autocorrelated series is far more variable than an independence test
	// assumes; see utils/crossCorrelation.js. Maths is the pure, numpy-parity-checked
	// utils/crossCorrelation.js. Quick-plot draws the correlogram (lag vs r).
	import { scrollFade } from '$lib/utils/scrollFade.js';
	import { getColumnById } from '$lib/core/Column.svelte';
	import { nodeMemo, restoreOrCompute } from '$lib/core/computeMemo.js';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import AttributeSelect from '$lib/components/inputs/AttributeSelect.svelte';
	import NumberWithUnits from '$lib/components/inputs/NumberWithUnits.svelte';
	import { writeOutputColumn } from '$lib/tableProcesses/outputColumns.js';
	import { fillDefaults } from '$lib/tableProcesses/tpArgHelpers.js';
	import { formatNumber, formatP, pEquals } from '$lib/utils/formatNumber.js';
	import {
		crossCorrelation,
		lagCapNotice,
		AUTO_MAX_LAG_CAP,
		PEAK_RULES
	} from '$lib/utils/crossCorrelation.js';

	const displayName = 'Cross-correlation';
	const OUT_KEYS = ['lag', 'correlation', 'pvalue'];
	// One value each: the peak under `peakRule`. Added December 2026; older sessions get the
	// columns backfilled on mount (syncMetricOutColumns).
	const METRIC_KEYS = ['peakLag', 'peakR'];
	const PEAK_RULE_LABELS = {
		positive: 'Largest positive r',
		nearest: 'Positive peak nearest lag 0 (Dowse)',
		absolute: 'Largest |r| (sign-blind)'
	};

	const defaults = new Map([
		['xIN', { val: -1 }], // series A
		['yIN', { val: -1 }], // series B
		// 0 ⇒ auto (as is a blank from a saved session or the engine): a quarter of the shorter
		// series, up to AUTO_MAX_LAG_CAP (500). A number above 0 is used as given, past the cap too.
		['maxLag', { val: 0 }],
		['method', { val: 'pearson' }], // pearson | spearman
		// positive | nearest | absolute (see findCorrelogramPeak). Sessions saved before the
		// option read 'positive' too: their old peak was the largest |r|, which read an
		// inverse relationship as a lead (MiMB 362 Ch 8), so the change is the fix.
		['peakRule', { val: 'positive' }],
		['out', { ...Object.fromEntries([...OUT_KEYS, ...METRIC_KEYS].map((k) => [k, { val: -1 }])) }],
		['valid', { val: false }]
	]);

	const isRef = (id) => id != null && id !== -1 && getColumnById(id);

	export function crosscorrelation(argsIN) {
		fillDefaults(argsIN, defaults);
		if (!isRef(argsIN.xIN) || !isRef(argsIN.yIN)) return [null, false];

		const a = getColumnById(argsIN.xIN);
		const b = getColumnById(argsIN.yIN);
		const method = argsIN.method === 'spearman' ? 'spearman' : 'pearson';
		const maxLag = Number(argsIN.maxLag) > 0 ? Number(argsIN.maxLag) : undefined;
		const peakRule = PEAK_RULES.includes(argsIN.peakRule) ? argsIN.peakRule : 'positive';

		const res = crossCorrelation(a.getData() ?? [], b.getData() ?? [], {
			maxLag,
			method,
			peakRule
		});
		if (!res.lags.length) {
			blankPeak(argsIN);
			return [null, false];
		}

		const warnings = [];
		// The automatic window stopped at the cap: say so, and how to look further.
		if (res.lagCapped) warnings.push(lagCapNotice());
		// Loop rather than Math.min(...res.n): there is one entry per lag, and an explicit
		// max lag can ask for enough of them to overflow the stack.
		let minN = Infinity;
		for (const v of res.n) if (Number.isFinite(v) && v < minN) minN = v;
		if (Number.isFinite(minN) && minN < 10) {
			warnings.push(
				`The most-shifted lags overlap in only ${minN} points; their correlations are noisy. Reduce the max lag for steadier tails.`
			);
		}

		const result = {
			lag: res.lags,
			correlation: res.r,
			pvalue: res.pvalue,
			pwCorrelation: res.pwR,
			n: res.n,
			peakRule,
			peakLag: res.peakLag,
			peakR: res.peakR,
			minRLag: res.minRLag,
			minR: res.minR,
			arOrder: res.arOrder,
			minP: res.minP,
			minPLag: res.minPLag,
			familywiseP: res.familywiseP,
			nLags: res.nLags,
			maxLagUsed: res.maxLag,
			lagCapped: res.lagCapped,
			aName: a.name ?? String(argsIN.xIN),
			bName: b.name ?? String(argsIN.yIN),
			methodUsed: method,
			warnings
		};
		// Write from the func so doProcess() (MCP engine + demo generator) bakes real columns.
		writeCrossOutputs(argsIN, result);
		return [result, true];
	}

	function writeCrossOutputs(argsIN, result) {
		if (!result?.lag) return;
		const processHash = crypto.randomUUID();
		writeOutputColumn(argsIN.out?.lag, result.lag, { processHash });
		writeOutputColumn(argsIN.out?.correlation, result.correlation, { processHash });
		writeOutputColumn(argsIN.out?.pvalue, result.pvalue, { processHash });
		writeOutputColumn(argsIN.out?.peakLag, [result.peakLag], { processHash });
		writeOutputColumn(argsIN.out?.peakR, [result.peakR], { processHash });
	}

	/** A refused run leaves no stale peak behind: one NaN in each metric port. */
	function blankPeak(argsIN) {
		const processHash = crypto.randomUUID();
		for (const key of METRIC_KEYS) writeOutputColumn(argsIN.out?.[key], [NaN], { processHash });
	}

	export const definition = {
		displayName,
		defaults,
		func: crosscorrelation,
		columnIdFields: { scalar: ['xIN', 'yIN'], array: [] },
		// The output X (lag) is a different quantity from the input series axis, so the raw data
		// must never be overlaid — the Quick-Plot handles this by plotting lag vs correlation only.
		nodeSpec: {
			id: 'tableprocess.crosscorrelation',
			inputs: [
				{ name: 'xIN', kind: 'column', cardinality: 'one' },
				{ name: 'yIN', kind: 'column', cardinality: 'one' }
			],
			outputs: [
				...OUT_KEYS.map((name) => ({ name, kind: 'column', cardinality: 'one' })),
				...METRIC_KEYS.map((name) => ({ name, kind: 'column', cardinality: 'one', metric: true }))
			]
		}
	};

	/**
	 * Which series leads, in words. r(k) correlates A[t] with B[t + k], so a peak at k > 0
	 * means B repeats A k samples LATER: A leads. (This said the opposite until SPEC-1.)
	 *
	 * Only a POSITIVE peak is a lead. A negative r says B is an inverted copy of A (anti-phase),
	 * whatever its lag, so a negative peak (the 'absolute' rule) is described as an inversion,
	 * and when the trough is stronger than the positive peak that is said too (MiMB 362 Ch 8:
	 * the sign-blind peak read two anti-phase reporters as "A leads B by 1 sample", r = -0.92).
	 * @returns {string} '' when there is nothing to say (no peak, or in phase with no stronger trough)
	 */
	export function leadSentence(result) {
		const k = result?.peakLag;
		const r = result?.peakR;
		const a = result?.aName;
		const b = result?.bName;
		const samples = (n) => `${Math.abs(n)} sample${Math.abs(n) === 1 ? '' : 's'}`;
		if (!Number.isFinite(k) || !Number.isFinite(r)) {
			return Number.isFinite(result?.minR)
				? `No lag has a positive correlation: ${b} moves against ${a} (strongest r = ${formatNumber(result.minR)} at lag ${result.minRLag}), so neither leads.`
				: '';
		}
		if (r < 0) {
			const shift = k === 0 ? '' : `, shifted by ${samples(k)}`;
			return `The peak is negative: ${b} is close to an inverted (anti-phase) copy of ${a}${shift}. An inversion is not a lead.`;
		}
		const lead = k === 0 ? '' : `${k > 0 ? a : b} leads ${k > 0 ? b : a} by ${samples(k)}.`;
		const trough =
			Number.isFinite(result?.minR) && -result.minR > r
				? ` The strongest correlation is negative (r = ${formatNumber(result.minR)} at lag ${result.minRLag}): the two are closer to anti-phase (inverted) than to a shifted copy, and a periodic pair's lead is only defined within a period.`
				: '';
		return (lead + trough).trim();
	}

	// Numbers and p-values are formatted by the shared helper (utils/formatNumber.js): 4
	// significant figures, p to 3, scientific below 1e-4, and a p-value never shown as 0.
	export const fmt = formatNumber;
</script>

<script>
	// @ts-nocheck
	import { onMount, untrack } from 'svelte';
	import ColumnSelector from '$lib/components/inputs/ColumnSelector.svelte';
	import { saveStaticDataAsCSV } from '$lib/components/plotbits/helpers/save.svelte.js';
	import { mutationService } from '$lib/core/mutationService.js';
	import { core } from '$lib/core/core.svelte.js';
	import { syncMetricOutColumns } from '$lib/tableProcesses/metricOutputs.js';
	// `hideInputs` is set by TableProcess.svelte when the node is chained from another
	// analysis (its inputs are then wired for it), the same contract as the other nodes.
	let { p = $bindable(), hideInputs = false } = $props();
	let mounted = $state(false);
	// A session saved before the Peak setting gets the default rule (the select would show blank).
	if (p.args.peakRule === undefined) p.args.peakRule = 'positive';

	// The node's own output columns must not be offered as inputs.
	let outIds = $derived(
		Object.values(p.args.out ?? {}).filter((id) => typeof id === 'number' && id >= 0)
	);
	let result = $state({ lag: [], correlation: [], pvalue: [], warnings: [] });

	const getTableData = () => ({
		headers: ['lag', 'correlation', 'prewhitened_correlation', 'pvalue_prewhitened', 'n'],
		rows: (result.lag ?? []).map((_, i) => [
			result.lag[i],
			result.correlation[i],
			result.pwCorrelation?.[i],
			result.pvalue[i],
			result.n?.[i]
		])
	});

	function recompute() {
		const [res, valid] = crosscorrelation(p.args);
		p.args.valid = valid;
		result = res ?? { lag: [], correlation: [], pvalue: [], warnings: [] };
		p.warnings = result.warnings ?? [];
		// Record the result so a remount (a view switch rebuilds this component)
		// can restore it instead of running the analysis again.
		memo.hash = getHash;
		memo.payload = result;
	}

	// Recompute when either input's DATA changes, not just the refs.
	let getHash = $derived.by(() => {
		let h = String(p.args.method) + ':' + String(p.args.maxLag) + ':' + String(p.args.peakRule);
		for (const id of [p.args.xIN, p.args.yIN])
			h += ':' + (id >= 0 ? (getColumnById(id)?.getDataHash ?? '') : '');
		return h;
	});
	function restore(cached) {
		result = cached;
		p.warnings = cached?.warnings ?? [];
	}
	onMount(() => {
		mounted = true;
		// Sessions saved before the peak ports existed: create their columns (onMount, so no
		// active effect owns them; see metricOutputs.js).
		syncMetricOutColumns(p, METRIC_KEYS, (k) => METRIC_KEYS.includes(k));
		// Nothing changed since this node last ran? Put the previous result back
		// rather than recomputing: result lives only in this component, so it
		// was lost when the view switch destroyed the last instance.
		restoreOrCompute(memo, getHash, restore, recompute);
	});
	// Backed by the session-lifetime compute memo, so a view switch (which destroys
	// and rebuilds this component) does not recompute unchanged inputs.
	const memo = nodeMemo(p, 'tableprocess');
	$effect(() => {
		const hash = getHash;
		if (!mounted || hash === memo.hash) return;
		memo.hash = hash;
		queueMicrotask(() => untrack(recompute));
	});
	// Every mounted instance follows the shared result: with the node expanded on
	// the canvas AND selected in the control panel there are two, and only the
	// first to run the effect above computes (see computeMemo.js).
	$effect(() => memo.follow(getHash, restore));

	function openFullTable() {
		const outIds = OUT_KEYS.map((k) => p.args.out?.[k]).filter((id) => id != null && id >= 0);
		if (!outIds.length) return;
		const pos = core.nodeLayout?.[`tableprocess_${p.id}`] ?? { x: 200, y: 200 };
		mutationService.addPlot({
			name: 'Cross-correlation',
			type: 'tableplot',
			x: (pos.x ?? 0) + 360,
			y: pos.y ?? 0,
			width: 420,
			height: Math.min(460, 120 + (result.lag?.length ?? 0) * 22),
			plot: { columnRefs: [...outIds], showCol: outIds.map(() => true) }
		});
	}
</script>

<div class="control-input-vertical">
	{#if !hideInputs}
		<ControlInput label="Series A (x)" associate={false}>
			<ColumnSelector bind:value={p.args.xIN} excludeColIds={outIds} />
		</ControlInput>
		<ControlInput label="Series B (y)" associate={false}>
			<ColumnSelector bind:value={p.args.yIN} excludeColIds={outIds} />
		</ControlInput>
	{/if}
	<ControlInput label="Method">
		<AttributeSelect
			bind:value={p.args.method}
			options={['pearson', 'spearman']}
			optionsDisplay={['Pearson (linear)', 'Spearman (rank / monotonic)']}
		/>
	</ControlInput>
	<ControlInput label="Max lag (0 = auto)">
		<NumberWithUnits bind:value={p.args.maxLag} min="0" step="1" />
	</ControlInput>
	<p class="hint lag-hint">
		Auto: a quarter of the shorter series, up to {AUTO_MAX_LAG_CAP} samples each side.
	</p>
	<ControlInput label="Peak">
		<AttributeSelect
			bind:value={p.args.peakRule}
			options={PEAK_RULES}
			optionsDisplay={PEAK_RULES.map((k) => PEAK_RULE_LABELS[k])}
		/>
	</ControlInput>
	{#if result.lag.length}
		<p class="hint">
			{#if Number.isFinite(result.peakLag)}
				Peak at lag <strong>{result.peakLag}</strong> (r = {fmt(result.peakR)}).
			{:else}
				No positive peak.
			{/if}
			{leadSentence(result)}
			Quick-plot for the correlogram.
		</p>
		<p class="hint">
			p tests the prewhitened correlation at each lag ({result.arOrder > 0
				? `${result.aName}'s AR(${result.arOrder}) filter applied to both series`
				: `${result.aName} looks like white noise, so no filter was needed`}). Each p is for one lag
			and is not corrected for the {result.nLags} lags shown. Over all of them, the smallest p is {formatP(
				result.minP
			)} at lag {result.minPLag}, which is p {pEquals(result.familywiseP)} once corrected for the number
			of lags (Šidák). When both series carry a strong rhythm of the same period these p are still somewhat
			liberal; test the rhythm itself with the Surrogate Test.
		</p>
		<details class="tp-output-panel" open>
			<summary class="tp-output-summary">{result.aName} × {result.bName}</summary>
			<div
				class="d-table-wrap scroll-fade-x"
				{@attach scrollFade({ label: 'Cross-correlation results' })}
			>
				<table class="d-table">
					<thead>
						<tr><th>lag</th><th>r</th><th>r (prewhitened)</th><th>p (prewhitened)</th></tr>
					</thead>
					<tbody>
						{#each result.lag as lg, i (lg)}
							<tr class:peak={lg === result.peakLag}>
								<td class="num">{lg}</td>
								<td class="num">{fmt(result.correlation[i])}</td>
								<td class="num">{fmt(result.pwCorrelation?.[i])}</td>
								<td class="num">{formatP(result.pvalue[i])}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
			<div class="tp-stat-actions">
				<button class="tp-stat-btn" onclick={openFullTable}>Open full table</button>
				<button
					class="tp-stat-btn"
					onclick={() => {
						const { headers, rows } = getTableData();
						saveStaticDataAsCSV('cross_correlation', headers, rows);
					}}>Download CSV</button
				>
			</div>
		</details>
	{/if}
	{#each result.warnings as w, wi (wi)}
		<p class="warn">{w}</p>
	{/each}
</div>

<style>
	.hint {
		font-size: var(--font-xs);
		color: var(--color-text-muted);
		margin: var(--space-2) 0 0;
	}
	/* The note under Max lag belongs to that field: sit it just below the input, inside the
	   column's own gap, rather than midway to the next control. */
	.hint.lag-hint {
		align-self: stretch;
		margin-top: calc(var(--space-1) - var(--space-4));
	}
	.warn {
		font-size: var(--font-xs);
		color: var(--color-warning-text);
		background: var(--color-warning-bg);
		border-radius: var(--radius-sm);
		padding: var(--space-1) var(--space-2);
		margin: var(--space-1) 0 0;
	}
	.tp-output-panel {
		/* The panel sits in a centred flex column (.control-input-vertical); without
		   these it keeps its content width and overflows both edges symmetrically. */
		align-self: stretch;
		min-width: 0;
		box-sizing: border-box;
		margin-top: var(--space-2);
		padding: var(--space-2);
		border: 1px solid var(--color-lightness-85);
		border-radius: var(--radius-sm);
		background: var(--color-lightness-99);
		font-size: var(--font-xs);
		line-height: 1.25;
	}
	.tp-output-panel[open] {
		max-height: 14rem;
		overflow: auto;
		scrollbar-gutter: stable;
	}
	/* In a canvas node's editor panel, which already scrolls (and fades its cut
	   edge), a second scroll box inside it cut its own last line in half. Let the
	   output flow and scroll with the panel instead. */
	:global(.process-editor-panel) .tp-output-panel[open] {
		max-height: none;
		overflow: visible;
		scrollbar-gutter: auto;
	}
	.tp-output-summary {
		cursor: pointer;
		font-weight: 600;
		position: sticky;
		top: 0;
		background: var(--color-lightness-99);
	}
	.d-table {
		width: 100%;
		border-collapse: collapse;
		margin-top: var(--space-1);
	}
	.d-table th {
		text-align: right;
		font-weight: 600;
		color: var(--color-text-muted);
		padding: 0.1rem 0.3rem;
	}
	/* Scrolls sideways in a narrow panel instead of letting the browser wrap
	   numbers one character per line. */
	.d-table-wrap {
		overflow-x: auto;
	}
	.d-table th,
	.d-table td {
		padding: 0.1rem 0.3rem;
		white-space: nowrap;
	}
	.d-table .num {
		text-align: right;
		font-variant-numeric: tabular-nums;
	}
	.d-table tr.peak {
		background: var(--color-hover);
		font-weight: 600;
	}
	.tp-stat-actions {
		display: flex;
		gap: var(--space-2);
		margin-top: var(--space-2);
	}
	.tp-stat-btn {
		font: inherit;
		font-size: var(--font-2xs);
		padding: var(--space-1) var(--space-2);
		border: 1px solid var(--color-lightness-85);
		border-radius: var(--radius-sm);
		background: var(--color-lightness-99);
		color: var(--color-lightness-25);
		cursor: pointer;
	}
	.tp-stat-btn:hover {
		border-color: var(--color-accent);
		background: var(--color-hover);
	}
</style>
