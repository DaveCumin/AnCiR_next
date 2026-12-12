<script>
	// @ts-nocheck
	import { formatCellNumber, isPValueLabel } from '$lib/utils/formatNumber.js';
	import { core } from '$lib/core/core.svelte.js';
	import { binHalfWidth } from '$lib/core/binColumn.js';
	import { timeCellText } from '$lib/utils/time/TimeUtils.js';
	import { formatDateTime } from '$lib/utils/time/displayTime.js';
	import { columnDisplayName } from '$lib/core/columnLabels.js';

	let { column, maxRows = 5 } = $props();

	// Header text: a node output's display label while the column keeps its auto name (UI-4).
	const headerName = $derived(column ? columnDisplayName(column) : '');

	const MAX_CELL = 14;
	const DP = 2; // decimal places (the tableplot uses its own; 2 is a sane preview default)

	// Time / bin columns get the same two-part formatting as the tableplot:
	//   time → readable time + hours-since-start; bin → midpoint ± half-width.
	// AWD columns are included: they store a compressed {start, step} descriptor
	// rather than a raw array, so `timeArr` below falls back to getData() (UNIX
	// ms). Excluding them made an imported AWD DateTime render as epoch numbers.
	const isTime = $derived(column?.type === 'time' && !column?.isReferencial?.());
	const isBin = $derived(column?.type === 'bin');

	// Raw stored series (used for the time/bin formatting, mirroring the tableplot).
	const rawArr = $derived(isTime || isBin ? core.rawData.get(column?.data) : null);
	const data = $derived(typeof column?.getData === 'function' ? column.getData() : []);
	// Time source: the raw stored series for source columns, else getData() (UNIX
	// ms) so producer/derived time columns (which carry no rawData) still render as
	// dates rather than raw numbers.
	const timeArr = $derived(
		isTime ? (Array.isArray(rawArr) ? rawArr : Array.isArray(data) ? data : null) : null
	);
	const total = $derived(
		isTime && Array.isArray(timeArr)
			? timeArr.length
			: isBin && Array.isArray(rawArr)
				? rawArr.length
				: (data?.length ?? 0)
	);
	const previewN = $derived(Math.min(maxRows, total));

	function formatNumber(v) {
		if (v == null) return '—';
		if (typeof v === 'number') {
			if (!Number.isFinite(v)) return String(v);
			// The app's shared rule; a p-value column (by name or label) never shows 0.
			return formatCellNumber(v, {
				label: [column?.name, headerName].find(isPValueLabel)
			});
		}
		const s = String(v);
		return s.length <= MAX_CELL ? s : s.slice(0, MAX_CELL - 1) + '…';
	}

	function cellAt(i) {
		// Bin: midpoint with ± half-width.
		if (isBin && Array.isArray(rawArr)) {
			const x = rawArr[i];
			if (!Number.isFinite(x)) return { raw: '-', computed: '-', isTime: true };
			// Centre = start + half the bin WIDTH, as Column.getData reports it (with custom
			// edges, half of this bin's own width; core/binColumn.js). The step only spaces
			// the starts: with a step smaller than the width the windows overlap.
			const half = binHalfWidth(x, column);
			const rangeStr = `±${half.toFixed(2)}`;
			if (column.originTime_ms != null) {
				const centerMs = column.originTime_ms + (x + half) * 3600000;
				return {
					raw: Number.isFinite(centerMs) ? formatDateTime(centerMs, undefined, column) : '-',
					computed: rangeStr,
					isTime: true,
					unit: 'h'
				};
			}
			return { raw: (x + half).toFixed(DP), computed: rangeStr, isTime: true, unit: 'h' };
		}
		// Time: readable time with hours-since-start underneath.
		if (isTime && Array.isArray(timeArr)) {
			// The parsed value decides: a raw number is only epoch ms when the column
			// parses it as such, and a missing value shows as '-', never 1 Jan 1970.
			const raw = timeCellText(timeArr[i], data?.[i], column);
			if (raw === '-') return { raw, computed: '-', isTime: true };
			const hours = column.hoursSinceStart?.[i];
			if (!Number.isFinite(hours)) return { raw, computed: '-', isTime: true };
			return { raw, computed: hours.toFixed(DP), isTime: true, unit: 'h' };
		}
		return formatNumber(data?.[i]);
	}
</script>

<!-- An ARIA table needs rows of cells (axe aria-required-children): the header, every value
     and the footer are rows, each holding one cell. The cell carries the row's layout. -->
<div class="mini-table" role="table" aria-label={`Preview of ${headerName}`}>
	<div class="mini-header" role="row">
		<span role="columnheader">{column?.name != null ? headerName : '(unnamed)'}</span>
	</div>
	<div class="mini-rows" role="rowgroup">
		{#each { length: previewN }, i (i)}
			{@const cell = cellAt(i)}
			<div class="mini-row" role="row">
				<div class="mini-cell" role="cell">
					{#if cell && cell.isTime}
						<span class="mt-raw">{cell.raw}</span>
						{#if String(cell.computed) !== String(cell.raw)}
							<span class="mt-computed">{cell.computed}{cell.unit ? ' ' + cell.unit : ''}</span>
						{/if}
					{:else}
						{cell}
					{/if}
				</div>
			</div>
		{/each}
		{#if total === 0}
			<div class="mini-row empty" role="row"><span role="cell">no data</span></div>
		{/if}
	</div>
	{#if total > 0}
		<div class="mini-footer" role="row"><span role="cell">{total} rows total</span></div>
	{/if}
</div>

<style>
	.mini-table {
		font-family: var(--font-mono, ui-monospace, SF Mono, monospace);
		font-size: 0.7rem;
		background: var(--color-lightness-95);
		border: 1px solid var(--color-lightness-85);
		border-radius: 0.2rem;
		padding: var(--space-2) var(--space-3);
		min-width: 70px;
	}
	.mini-header {
		font-weight: 600;
		padding-bottom: var(--space-2);
		margin-bottom: var(--space-2);
		border-bottom: 1px solid var(--color-lightness-85);
		color: var(--color-lightness-25);
	}
	.mini-rows {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}
	.mini-row {
		padding: var(--space-1) 0;
		color: var(--color-lightness-35);
	}
	.mini-cell {
		display: flex;
		flex-direction: column;
	}
	.mt-computed {
		font-size: 0.85em;
		color: var(--color-text-muted);
		line-height: 1.1;
	}
	.mini-row.empty {
		font-style: italic;
		color: var(--color-text-muted);
	}
	.mini-footer {
		font-size: 0.65rem;
		color: var(--color-text-muted);
		margin-top: var(--space-2);
		padding-top: var(--space-2);
		border-top: 1px dashed var(--color-lightness-85);
	}
</style>
