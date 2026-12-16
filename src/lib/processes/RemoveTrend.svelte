<script module>
	// @ts-nocheck
	import { displayNameOf } from '$lib/core/columnLabels.js';
	import { getColumnById } from '$lib/core/Column.svelte';
	// The trend maths lives in ONE place: $lib/utils/trendfit.js. RemoveTrend used
	// to carry a verbatim copy, which meant fixes landed in only one of them (the
	// v72.20 string-coercion fix for R² never reached this copy). fitTrendSync is
	// the synchronous entry point — the async `fitTrend` exists only for the
	// optional permutation test, which RemoveTrend does not use.
	import { fitTrendSync } from '$lib/utils/trendfit.js';
	// Domain checks shared with the fit nodes (TrendFit et al). House rule:
	// REFUSE-and-pass-through — a fit outside its model's domain must not
	// silently emit an all-NaN column under the user's column name.
	import {
		checkTrendFitDomain,
		checkTrendFitResult,
		shouldRefuse,
		issueMessages
	} from '$lib/utils/fitDomain.js';
	import { dataEnteringProcess } from '$lib/core/processInput.js';
	import { validPairs } from '$lib/utils/validPairs.js';
	import { isInvalidValue } from '$lib/utils/stats.js';
	import { movingWindowSides } from '$lib/utils/smoothing.js';

	const removetrend_defaults = new Map([
		['xColId', { val: -1 }],
		['model', { val: 'linear' }],
		['polyDegree', { val: 2 }],
		['slidingWindow', { val: false }],
		['windowSize', { val: 10 }]
	]);

	// A centred window of exactly windowSize samples, placed as Smooth Data's moving average
	// (utils/smoothing.js movingWindowSides: an even window has one more sample after the
	// centre than before), cut at the record's ends. It used to take floor(w / 2) each side, so
	// an even window held w + 1 samples (2026-12-03).
	function slidingStandardisation(data, windowSize) {
		const { before, after } = movingWindowSides(windowSize);
		return data.map((_, i) => {
			const start = Math.max(0, i - before);
			const end = Math.min(data.length - 1, i + after);
			let sum = 0,
				sumSq = 0;
			const count = end - start + 1;
			for (let j = start; j <= end; j++) {
				sum += data[j];
				sumSq += data[j] * data[j];
			}
			const mean = sum / count;
			const std = Math.sqrt(sumSq / count - mean * mean) || 1;
			return (data[i] - mean) / std;
		});
	}

	// The (t, y) pairs the fit actually sees: x-axis values (wired column, or the
	// row index) paired with the input data, filtered to rows where both are
	// usable. ONE copy, used by removetrend, the domain check, and the editor's
	// stats display, so all three always agree about which points exist.
	function trendPairs(x, args) {
		const xColId = args.xColId;
		const xCol = xColId != -1 ? getColumnById(xColId) : null;
		// With no x column the x is the row number, counted from the column's first value:
		// blank cells before it are not rows of the record, so a column padded with blanks at
		// its start (a shorter series in a longer table) is fitted as it is without them
		// (guard.blank-ends; a logarithmic trend used to fit a padded column and refuse the same
		// column unpadded).
		const first = xCol
			? 0
			: Math.max(
					0,
					x.findIndex((v) => !isInvalidValue(v))
				);
		const t = xCol
			? xCol.type === 'time'
				? xCol.hoursSinceStart
				: xCol.getData()
			: x.map((_, i) => i - first);

		// The house rule on BOTH sides (validPairs): `!isNaN(v)` on the X side kept a null X
		// (isNaN(null) is false), which was then fitted at x = 0 (STAT-4). Numbers out, so a
		// numeric-string cell is fitted as its value.
		const { indices, tt, yy } = validPairs(t, x);
		return { validIndices: indices, tt: tt.map(Number), yy: yy.map(Number) };
	}

	/**
	 * Domain issues for this process's fit, given the data entering it. Pure
	 * (data in → issue objects out) so it is unit-testable without a session.
	 * The domain checks are REFUSE-tier: when any fires, removetrend passes
	 * the input through unchanged instead of detrending. A fit that ran can add
	 * a WARN-tier issue (checkTrendFitResult: the exponential + offset model
	 * reduced to a straight line), which detrends as usual.
	 */
	export function removetrendIssues(x, args) {
		const { validIndices, tt, yy } = trendPairs(x, args);
		if (validIndices.length < 2) return [];
		const xCol = args.xColId != -1 ? getColumnById(args.xColId) : null;
		const labels = {
			xLabel: displayNameOf(xCol) || 'the row index',
			yLabel: 'the input column'
		};
		const issues = checkTrendFitDomain(tt, yy, args.model, args.polyDegree, labels);
		if (shouldRefuse(issues) || args.model !== 'exponentialOffset') return issues;
		const fitIssue = checkTrendFitResult(
			fitTrendSync(tt, yy, args.model, args.polyDegree),
			args.model,
			labels,
			tt
		);
		return fitIssue ? [...issues, fitIssue] : issues;
	}

	export function removetrend(x, args) {
		const { validIndices, tt, yy } = trendPairs(x, args);

		if (validIndices.length < 2) return [...x];

		// REFUSE-and-pass-through (fitDomain): a logarithmic model over x <= 0 (or
		// exponential over y <= 0, an underdetermined polynomial, fewer than 4 points
		// for the exponential + offset, a constant x)
		// used to write an ALL-NaN output column with no explanation. The fit
		// cannot mean anything, so the data passes through UNCHANGED and the node
		// surfaces the reason (removetrendIssues → definition.getWarnings).
		if (shouldRefuse(checkTrendFitDomain(tt, yy, args.model, args.polyDegree))) {
			return [...x];
		}

		const fittedData = fitTrendSync(tt, yy, args.model, args.polyDegree);
		let detrended = yy.map((yi, k) => yi - fittedData.fitted[k]);

		if (args.slidingWindow && args.windowSize > 1) {
			detrended = slidingStandardisation(detrended, args.windowSize);
		}

		// A row the fit did not see (a blank x or a blank y) is blank in the output. Keeping
		// its raw value mixed un-detrended values into a detrended column (2026-11-21).
		const out = new Array(x.length).fill(null);
		for (let k = 0; k < validIndices.length; k++) out[validIndices[k]] = detrended[k];
		return out;
	}

	export const definition = {
		displayName: 'Remove Trend',
		func: removetrend,
		defaults: removetrend_defaults,
		// Optional warnings hook for column-process nodes: called at RENDER time
		// (TableProcessNode / CompactNode, via processNodeWarnings) with the live
		// Process, returning message strings for the node's ⚠ badge. Derived from
		// the same inputs the compute reads — never stored, so it cannot go stale.
		getWarnings: (p) => {
			const inData = dataEnteringProcess(p);
			if (!inData) return [];
			return issueMessages(removetrendIssues(inData, p.args));
		},
		nodeSpec: {
			id: 'process.removetrend',
			// sameType: true: the trend is fitted in the inputs' units against one shared x column
			// (core/processInputRules.js).
			inputs: [{ name: 'input', kind: 'column', cardinality: 'one', sameType: true }],
			outputs: [{ name: 'output', kind: 'column', cardinality: 'one' }]
		}
	};
</script>

<script>
	// @ts-nocheck
	import ColumnSelector from '$lib/components/inputs/ColumnSelector.svelte';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import NumberWithUnits from '$lib/components/inputs/NumberWithUnits.svelte';
	import AttributeSelect from '$lib/components/inputs/AttributeSelect.svelte';
	import ProcessShell from '$lib/core/ProcessShell.svelte';
	import { formatNumber } from '$lib/utils/formatNumber.js';

	let { p = $bindable() } = $props();

	// The data entering this process (input column for free nodes, reconstructed
	// pipeline state for inline ones) — shared with definition.getWarnings via
	// core/processInput.js, so the stats and the warnings see identical data.
	let enteringData = $derived.by(() => dataEnteringProcess(p));

	// Domain refusals (and fit warnings) for the CURRENT model over the current
	// data. When a refusal is present the process passes data through unchanged,
	// so the stats display below is suppressed in favour of the explanation; a
	// warning (the exponential + offset fit reduced to a line) keeps the stats.
	let issues = $derived.by(() => (enteringData ? removetrendIssues(enteringData, p.args) : []));
	let domainIssues = $derived(issueMessages(issues));

	// Reactively compute trend fit stats for display
	let trendStats = $derived.by(() => {
		if (!enteringData || shouldRefuse(issues)) return null;
		// The same rows the detrend itself fits (trendPairs): this display carried its own copy of
		// the filter, with the same missing-X-as-0 defect (STAT-4).
		const { tt, yy } = trendPairs(enteringData, p.args);
		if (tt.length < 2) return null;

		try {
			return fitTrendSync(tt, yy, p.args.model, p.args.polyDegree);
		} catch {
			return null;
		}
	});
</script>

<ProcessShell {p}>
	<!-- X column for trend fitting -->
	<ControlInput label="X axis" associate={false}>
		<ColumnSelector bind:value={p.args.xColId} />
	</ControlInput>

	<!-- Trend model -->
	<ControlInput label="Model">
		<AttributeSelect
			bind:value={p.args.model}
			label=""
			options={['linear', 'exponential', 'exponentialOffset', 'logarithmic', 'polynomial']}
			optionsDisplay={[
				'Linear',
				'Exponential',
				'Exponential + offset',
				'Logarithmic',
				'Polynomial'
			]}
		/>
	</ControlInput>

	{#if p.args.model === 'polynomial'}
		<ControlInput label="Degree">
			<NumberWithUnits bind:value={p.args.polyDegree} min={1} step={1} />
		</ControlInput>
	{/if}

	<!-- Sliding-window standardisation -->
	<div class="control-input">
		<label>
			<input type="checkbox" bind:checked={p.args.slidingWindow} />
			Sliding-window standardisation
		</label>
	</div>

	{#if p.args.slidingWindow}
		<ControlInput label="Window size">
			<NumberWithUnits bind:value={p.args.windowSize} min={3} step={1} />
		</ControlInput>
	{/if}

	<!-- Domain refusals: the fit was not computed and the data passed through
	     unchanged. Shown here as well as on the node badge, because the badge is
	     a tooltip and the reason has to be readable without hovering. Same
	     markup as TrendFit / Cosinor / ChiSquared. -->
	{#each domainIssues as w, wi (wi)}
		<p class="warn">{w}</p>
	{/each}

	<!-- Trend fit stats -->
	{#if trendStats}
		<div class="info-text">
			<span class="stat-label">Trend:</span>
			{#if p.args.model === 'linear'}
				{trendStats.parameters?.slope?.toFixed(3)}·x + {trendStats.parameters?.intercept?.toFixed(
					3
				)}
			{:else if p.args.model === 'exponential'}
				{trendStats.parameters?.a?.toFixed(3)}·e^({trendStats.parameters?.b?.toFixed(3)}·x)
			{:else if p.args.model === 'exponentialOffset'}
				{#if trendStats.parameters?.reducedToLine}
					line {trendStats.parameters?.slope?.toFixed(3)}·x + {trendStats.parameters?.intercept?.toFixed(
						3
					)}
				{:else}
					{formatNumber(trendStats.parameters?.c)} + {formatNumber(
						trendStats.parameters?.a
					)}·e^({formatNumber(trendStats.parameters?.b)}·x)
				{/if}
			{:else if p.args.model === 'logarithmic'}
				{trendStats.parameters?.a?.toFixed(3)} + {trendStats.parameters?.b?.toFixed(3)}·ln(x)
			{:else if p.args.model === 'polynomial'}
				poly deg {p.args.polyDegree}
			{/if}
			&ensp;R²={trendStats.rSquared?.toFixed(3)}&ensp;RMSE={trendStats.rmse?.toFixed(3)}
		</div>
	{/if}
</ProcessShell>

<style>
	/* Matches TrendFit / ChiSquared / Rayleigh / Cosinor. */
	.warn {
		font-size: var(--font-xs);
		color: var(--color-warning-text);
		background: var(--color-warning-bg);
		border-radius: var(--radius-sm);
		padding: var(--space-1) var(--space-2);
		margin: var(--space-1) 0 0;
	}
	.info-text {
		font-size: var(--font-sm);
		color: var(--text-secondary, var(--color-text-muted));
		font-style: italic;
		margin-top: var(--space-2);
		word-break: break-word;
	}
	.stat-label {
		font-weight: 600;
		font-style: normal;
		margin-right: var(--space-2);
	}
</style>
