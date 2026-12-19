<script>
	// @ts-nocheck
	// The plain-language result sentence of a rhythm node (U35), on its canvas card and at the
	// top of its settings in the control panel. The words come from core/resultSummary.js; the
	// values are the node's own metric outputs (one per y series, in yIN order), so the
	// sentence always says what the rows under "Details" say. Glossary words (core/glossary.js)
	// carry a definition popover. Display only.
	import { getColumnById } from '$lib/core/Column.svelte';
	import { columnNamer } from '$lib/core/columnLabels.js';
	import { normalizeYInputs } from '$lib/tableProcesses/tpArgHelpers.js';
	import { nodeResultSummary } from '$lib/core/resultSummary.js';
	import GlossaryTerm from '$lib/components/reusables/GlossaryTerm.svelte';

	let { node, hasWarnings = false, variant = 'card' } = $props();

	const tp = $derived(node?.tpObj);
	const namer = $derived(columnNamer());
	const yIds = $derived(normalizeYInputs(tp?.args?.yIN));
	const xCol = $derived(tp?.args?.xIN >= 0 ? getColumnById(tp.args.xIN) : null);
	const seriesNames = $derived(
		yIds.map((id, i) => {
			const c = getColumnById(id);
			return c ? namer(c) : `y${i + 1}`;
		})
	);
	// Metric values by out-key, read off the node's metric output columns.
	const metrics = $derived.by(() => {
		const m = {};
		for (const { key, colId, metric } of node?.outputColumns ?? []) {
			if (metric !== true) continue;
			const col = getColumnById(colId);
			m[key] = typeof col?.getData === 'function' ? (col.getData() ?? []) : [];
		}
		return m;
	});
	const summary = $derived(
		nodeResultSummary(tp?.name, tp?.args, metrics, {
			seriesNames,
			xType: xCol?.type ?? null,
			hasX: !!xCol,
			hasY: yIds.some((id) => !!getColumnById(id)),
			hasWarnings
		})
	);
</script>

{#snippet sentence(segments)}
	{#each segments as s, i (i)}
		{#if s.term}<GlossaryTerm id={s.term} label={s.text} />{:else if s.lead}<strong class="lead"
				>{s.text}</strong
			>{:else}{s.text}{/if}
	{/each}
{/snippet}

{#if summary}
	<div
		class={['result-summary', variant]}
		data-testid="result-summary"
		role="group"
		aria-label="Result in words"
	>
		{#if summary.message}
			<p class="line muted">{summary.message}</p>
		{:else}
			{#each summary.lines as line, li (li)}
				<p class="line">
					{#if line.name}<span class="series">{line.name}:</span>{/if}{@render sentence(
						line.segments
					)}
				</p>
			{/each}
			{#if summary.more > 0}
				<p class="line muted">and {summary.more} more (see Details)</p>
			{/if}
		{/if}
	</div>
{/if}

<style>
	.result-summary {
		font-size: var(--font-xs);
		line-height: 1.4;
		color: var(--color-lightness-25);
		white-space: normal;
		overflow-wrap: anywhere;
		cursor: default;
		user-select: text;
	}
	.result-summary.card {
		padding: var(--space-3) var(--space-4);
		background: var(--surface-muted);
		border-bottom: 1px solid var(--divider-soft);
	}
	.result-summary.panel {
		font-size: var(--font-sm);
		padding: var(--space-3) var(--space-4);
		background: var(--surface-muted);
		border: 1px solid var(--divider-soft);
		border-radius: var(--radius-sm);
	}
	.line {
		margin: 0;
	}
	.line + .line {
		margin-top: var(--space-2);
	}
	.lead,
	.series {
		font-weight: 600;
	}
	.muted {
		color: var(--color-text-muted);
	}
</style>
