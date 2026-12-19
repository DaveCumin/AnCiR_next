<script module>
	import NumberWithUnits from '$lib/components/inputs/NumberWithUnits.svelte';

	import ColumnSelector from '$lib/components/inputs/ColumnSelector.svelte';
	import { getColumnById } from '$lib/core/Column.svelte';
	import { isInvalidValue } from '$lib/utils/stats.js';

	function compareValues(value, operator, target) {
		switch (operator) {
			case '==':
				return value == target;
			case '!=':
				return value != target;
			case '>':
				return value > target;
			case '<':
				return value < target;
			case '>=':
				return value >= target;
			case '<=':
				return value <= target;
			case 'includes':
				return value?.includes?.(target) || false;
			case 'notincludes':
				return !value?.includes?.(target) || false;
			default:
				return false;
		}
	}

	// A number or time by-cell as the conditions compare it. A missing cell (isInvalidValue:
	// null, undefined, '' or whitespace, NaN, non-numeric text) is NaN, so every comparison is
	// false except '!=' (true), as in pandas, IEEE NaN and Excel AutoFilter. Plain Number(cell)
	// read a blank as 0, so 'by < 5' kept a row with no by value (C20, decided 2026-12-19).
	// The Python and R ports (_filter_by_number / .filter_by_number) use the same rule.
	function byCellValue(v) {
		return isInvalidValue(v) ? NaN : Number(v);
	}

	export function filterbyothercol(x, args) {
		const { conditions } = args;

		// If no conditions or invalid, return original array
		if (!conditions || conditions.length === 0) return x;

		// Initialize result mask (false for all elements initially for OR logic)
		let resultMask = new Array(x.length).fill(true);

		// Process each condition
		for (const { byColId, isOperator, byColValue } of conditions) {
			if (byColId == -1) continue; // Skip invalid column Ids

			const byCol = getColumnById(byColId);
			if (!byCol) continue; // Skip if column not found

			let byColData = [];
			//if the id is the same one, use the x data
			if (byColId === args.parentColId) {
				byColData = x;
				//else get the data fromt he column
			} else {
				byColData = byCol.getData();
			}
			if (!byColData || byColData.length === 0) continue;

			const byColType = byCol.type;

			if (byColType === 'category') {
				for (let i = 0; i < byColData.length; i++) {
					resultMask[i] = resultMask[i] && compareValues(byColData[i], isOperator, byColValue);
				}
			} else {
				const target = Number(byColValue);
				for (let i = 0; i < byColData.length; i++) {
					resultMask[i] =
						resultMask[i] && compareValues(byCellValue(byColData[i]), isOperator, target);
				}
			}
		}

		// Apply mask to filter x
		const out = x.map((val, i) => (resultMask[i] ? val : null));
		return out;
	}
	const filterbyothercol_defaults = new Map([
		[
			'conditions',
			{
				val: [{ byColId: -1, isOperator: '==', byColValue: 0, parentColId: -1 }]
			}
		]
	]);

	export const definition = {
		displayName: 'Filter',
		func: filterbyothercol,
		defaults: filterbyothercol_defaults,
		nodeSpec: {
			id: 'process.filter',
			// sameType: false: the conditions test OTHER columns, so each input (time, number, any
			// type) just keeps or blanks its rows and keeps its own type (core/processInputRules.js).
			inputs: [{ name: 'input', kind: 'column', cardinality: 'one', sameType: false }],
			outputs: [{ name: 'output', kind: 'column', cardinality: 'one' }]
		}
	};
</script>

<script>
	import DateTimeHrs from '$lib/components/inputs/DateTimeHrs.svelte';
	import ProcessShell from '$lib/core/ProcessShell.svelte';

	let { p = $bindable() } = $props();
	// Expose the input column id to the module-script filter func. Works for free
	// dataflow nodes (input via inIN) and legacy inline processes (parentCol).
	$effect(() => {
		p.args.parentColId = p.inputCol?.id ?? -1;
	});

	// Add a new condition
	function addCondition() {
		p.args.conditions = [...p.args.conditions, { byColId: -1, isOperator: '==', byColValue: 0 }];
	}

	// Remove a condition by index
	function removeCondition(index) {
		p.args.conditions = p.args.conditions.filter((_, i) => i !== index);
	}
</script>

<ProcessShell {p} title="Filter conditions">
	{#each p.args.conditions as condition, index (index)}
		<div class="conditions">
			<div class="second-level-condition">
				<ColumnSelector bind:value={condition.byColId} />
				<div class="operator-input">
					{#if getColumnById(condition.byColId)?.type === 'category'}
						<select bind:value={condition.isOperator} aria-label="Condition">
							<option value="==">equals</option>
							<option value="!=">not equals</option>
							<option value="includes">includes</option>
							<option value="notincludes">does not include</option>
						</select>
					{:else}
						<select bind:value={condition.isOperator} aria-label="Condition">
							<option value="==">=</option>
							<option value="!=">!=</option>
							<option value=">">&gt;</option>
							<option value="<">&lt;</option>
							<option value=">=">≥</option>
							<option value="<=">≤</option>
						</select>
					{/if}
				</div>
			</div>

			<div class="second-level-condition">
				{#if getColumnById(condition.byColId)?.type === 'category'}
					<input type="text" bind:value={condition.byColValue} aria-label="Value" />
				{:else if getColumnById(condition.byColId)?.type === 'time'}
					<!--TODO: bind a value here so it always shows in ui. The value needs
					    formatting as new Date(condition.byColValue).toISOString().slice(0, 16),
					    falling back to '' when byColValue is empty.-->
					<DateTimeHrs bind:value={condition.byColValue} frame={getColumnById(condition.byColId)} />
				{:else}
					<NumberWithUnits bind:value={condition.byColValue} step="0.01" ariaLabel="Value" />
				{/if}
			</div>
			{#if p.args.conditions.length > 1}
				<button onclick={() => removeCondition(index)} disabled={p.args.conditions.length <= 1}>
					Remove
				</button>
			{/if}
			{#if p.args.conditions.length > 1 && index < p.args.conditions.length - 1}
				<p>and</p>
			{/if}
		</div>
	{/each}
	<button class="btn-add" onclick={addCondition}>+ Add condition</button>
</ProcessShell>

<style>
	.conditions {
		width: 100%;
		min-width: 0;

		display: flex;
		flex-direction: column;
		flex: 1 1 0;

		margin: 0;
		padding: 0;
	}
	.second-level-condition {
		width: 100%;
		display: flex;
		flex: 1 1 0;
		flex-direction: row;
		align-items: center;
		justify-content: space-between;

		margin: 0;
		padding: 0;
		gap: 0.2rem;

		font-size: var(--font-sm);
		color: var(--color-lightness-35);

		margin-bottom: var(--space-2);
	}
	.operator-input {
		width: 4rem;
	}
</style>
