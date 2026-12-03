<script module>
	import { core } from '$lib/core/core.svelte';
	import { writeOutputColumn } from '$lib/tableProcesses/outputColumns.js';
	import { nodeMemo } from '$lib/core/computeMemo.js';
	import { quantileType7 } from '$lib/utils/sampleStats.js';
	import { isInvalidValue } from '$lib/utils/stats.js';
	import { isMissingCategory } from '$lib/utils/chisquare.js';
	const displayName = 'Column Function';
	const defaults = new Map([
		['func', { val: 'add' }],
		// percentile to report when func === 'percentile', 0-100 (50 = median)
		['percentile', { val: 50 }],
		['xsIN', { val: [] }],
		['yIN', { val: [] }], //for collected mode: receives input columns from CollectColumns
		['out', { result: { val: -1 } }], //needed to set up the output columns
		['data', { val: [] }], //Need a 'data' to work
		['valid', { val: false }], //needed for the progress step logic
		['forcollected', { val: true }],
		['collectedType', { val: 'columnfunc' }]
	]);

	export function columnfunctions(argsIN) {
		if (argsIN.xsIN == undefined || argsIN.xsIN.length == 0) return [[], false];

		// Guard against stale IDs that no longer exist in core.data (e.g. after a second data replace)
		if (argsIN.xsIN.some((id) => getColumnById(id) == null)) return [[], false];

		const columns = argsIN.xsIN.map((id) => getColumnById(id).getData());
		const n = columns[0].length;

		// Every function reads the row's VALUES: a blank cell (null, NaN, '', undefined: the
		// house rule, isInvalidValue) is left out of its row, and a row with no value is blank.
		// Blanks used to count as 0 (null + 5 = 5, a row of blanks summed to 0) or join as text
		// ('' + 5 = '5'), so a column padded with blanks to a longer one's length gave zeros
		// (guard.blank-ends, 2026-12-03). Percentile always dropped them; now every function does.
		const types = argsIN.xsIN.map((id) => getColumnById(id).type);
		const anyCategory = types.includes('category');
		const rowValues = (j) =>
			columns
				.map((col) => col[j])
				.filter((v) => !isInvalidValue(v))
				.map(Number);
		let result = [];

		switch (argsIN.func) {
			case 'add': {
				if (anyCategory) {
					// Compound labels: the row's labels joined by a space, blank labels left out.
					result = Array.from({ length: n }, (_, j) => {
						const labels = columns
							.map((col) => col[j])
							.filter((v) => !isMissingCategory(v))
							.map(String);
						return labels.length ? labels.join(' ') : null;
					});
				} else {
					result = Array.from({ length: n }, (_, j) => {
						const vals = rowValues(j);
						return vals.length ? vals.reduce((a, b) => a + b, 0) : NaN;
					});
				}
				break;
			}
			case 'average': {
				result = Array.from({ length: n }, (_, j) => {
					const vals = rowValues(j);
					return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : NaN;
				});
				break;
			}
			case 'min': {
				result = Array.from({ length: n }, (_, j) => {
					const vals = rowValues(j);
					return vals.length ? Math.min(...vals) : NaN;
				});
				break;
			}
			case 'max': {
				result = Array.from({ length: n }, (_, j) => {
					const vals = rowValues(j);
					return vals.length ? Math.max(...vals) : NaN;
				});
				break;
			}
			case 'percentile': {
				// Row-wise type-7 percentile across the selected columns (the shared
				// house quantile — R/numpy default — so 50 is exactly the row median).
				// A row with no valid value is NaN.
				const pctRaw = Number(argsIN.percentile ?? 50);
				const q = (Number.isFinite(pctRaw) ? Math.min(100, Math.max(0, pctRaw)) : 50) / 100;
				result = Array.from({ length: n }, (_, j) => quantileType7(rowValues(j), q));
				break;
			}
			case 'sd': {
				// Row-wise sample SD (n - 1) of the row's values; one value gives 0 (as one column
				// always did), none gives NaN.
				result = Array.from({ length: n }, (_, j) => {
					const vals = rowValues(j);
					if (vals.length === 0) return NaN;
					if (vals.length === 1) return 0;
					const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
					const variance = vals.reduce((a, b) => a + (b - mean) ** 2, 0) / (vals.length - 1);
					return Math.sqrt(variance);
				});
				break;
			}
			default:
				return [[], false];
		}

		// The type test used to be inverted (`!== 'string' ? 'category' : 'number'`), so
		// numeric output was tagged 'category'. Every branch returns numbers except "add"
		// with a category column, which joins the labels into strings and stays 'category'.
		// (FormulaColumn, which this once mirrored, now always writes 'number'.)
		writeOutputColumn(argsIN.out.result, result, {
			type: argsIN.func === 'add' && anyCategory ? 'category' : 'number',
			processHash: crypto.randomUUID()
		});

		return [result, result.length > 0];
	}

	export const definition = {
		displayName,
		defaults,
		func: columnfunctions,
		columnIdFields: { array: ['xsIN', 'yIN'] },
		nodeSpec: {
			id: 'tableprocess.columnfunctions',
			inputs: [{ name: 'xsIN', display: 'columns', kind: 'column', cardinality: 'many' }],
			outputs: [{ name: 'result', kind: 'column', cardinality: 'one' }]
		}
	};
</script>

<script>
	import ColumnSelector from '$lib/components/inputs/ColumnSelector.svelte';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import Table from '$lib/components/plotbits/Table.svelte';
	import ColumnComponent from '$lib/core/Column.svelte';
	import NumberWithUnits from '$lib/components/inputs/NumberWithUnits.svelte';
	import { Column, getColumnById } from '$lib/core/Column.svelte';
	import { pushObj } from '$lib/core/core.svelte.js';
	import { onMount, untrack } from 'svelte';

	let { p = $bindable(), hideInputs = false } = $props();

	const funcOptions = [
		{ value: 'add', label: 'Add' },
		// labels only — internal values ('average', 'sd') stay so saved sessions load
		{ value: 'average', label: 'Mean' },
		{ value: 'min', label: 'Min' },
		{ value: 'max', label: 'Max' },
		{ value: 'sd', label: 'Std dev' },
		{ value: 'percentile', label: 'Percentile' }
	];

	// Sessions saved before the percentile function existed have no percentile
	// arg; `=== undefined` (not ??/||) so a saved 0 (the minimum) survives.
	if (p.args.percentile === undefined) p.args.percentile = 50;

	// for reactivity -----------
	let xIN_cols = $derived.by(() => {
		if (!p.args.xsIN) return null;
		else return p.args.xsIN.map((id) => getColumnById(id));
	});
	let getHash = $derived.by(() => {
		let out = '';
		out += xIN_cols.map((c) => c?.getDataHash).join('|');
		// These change the result but were missing from this hash. While the memo
		// was component-local a view switch recomputed anyway and hid it; now that
		// the memo survives a remount, an omission here means an edit is ignored.
		out += '|' + p.args.func;
		out += '|' + (p.args.percentile ?? '');
		return out;
	});
	// Backed by the session-lifetime compute memo, so a view switch (which destroys
	// and rebuilds this component) does not recompute unchanged inputs.
	const memo = nodeMemo(p, 'tableprocess');
	let mounted = $state(false);
	// Mirror the panel state into the memo so the next mount can restore it.
	// Guarded on undefined: a fresh instance that has not computed yet must not
	// wipe a cached result another instance is still showing.
	$effect(() => {
		if (result !== undefined) memo.payload = result;
	});
	function restore(cached) {
		result = cached;
	}
	// Every mounted instance follows the shared result: with the node expanded on
	// the canvas AND selected in the control panel there are two, and only the
	// first to run the compute effect claims the hash and computes (see
	// computeMemo.js).
	$effect(() => memo.follow(getHash, restore));

	$effect(() => {
		const dataHash = getHash;
		if (!mounted) return;
		if (memo.hash !== dataHash) {
			untrack(() => {
				doColumnFunction();
			});
			memo.hash = dataHash;
		}
	});
	//------------

	let result = $state();
	let previewStart = $state(1);

	function doColumnFunction() {
		previewStart = 1;
		[result, p.args.valid] = columnfunctions(p.args);
	}

	// Sync yIN → xsIN when used inside CollectColumns (collected mode)
	$effect(() => {
		p.args.yIN; // track as reactive dependency
		if (!mounted || !hideInputs) return;
		untrack(() => {
			p.args.xsIN = [...(p.args.yIN ?? [])];
		});
	});

	onMount(() => {
		// Put the previous result back before anything else: the compute effect
		// skips when nothing changed, and this state died with the last instance.
		if (memo.has(getHash)) restore(memo.payload);
		if (!p.args.out) p.args.out = {};
		// In collected mode, create the output column here (TableProcess.svelte won't do it)
		if ((p.args.out.result == null || p.args.out.result < 0) && p.parent) {
			const outCol = new Column(null);
			outCol.name = 'colFunc_' + p.id;
			pushObj(outCol);
			p.parent.columnRefs = [outCol.id, ...p.parent.columnRefs];
			p.args.out.result = outCol.id;
		}
		// Seed xsIN from yIN if arriving in collected mode with pre-set yIN
		if (hideInputs && (p.args.yIN ?? []).length > 0) {
			p.args.xsIN = [...p.args.yIN];
		}
		//If data already exists (e.g. imported from JSON), use it instead of regenerating
		const outKey = p.args.out.result;
		if (outKey >= 0 && core.rawData.has(outKey) && core.rawData.get(outKey).length > 0) {
			result = core.rawData.get(outKey);
			p.args.valid = true;
			// The saved outputs only fill the panel until the compute effect runs; they are
			// never trusted as current (the file may predate a fix, or the inputs), so the memo
			// hash is not pinned here and the node recomputes from its inputs once mounted.
		}
		mounted = true;
	});
</script>

<div style="display: block;">
	{#if !hideInputs}
		<div class="section-row">
			<div class="tableProcess-label">
				<span>Input</span>
			</div>
			<!-- The selector lists the chosen columns and removes them; a second list of
			     names with its own remove buttons beside it only repeated it. -->
			<ControlInput label="Columns" associate={false}>
				<ColumnSelector
					value={p.args.xsIN}
					onChange={(val) => {
						p.args.xsIN = val;
						doColumnFunction();
					}}
					multiple={true}
				/>
			</ControlInput>
		</div>
	{/if}

	<div class="section-row">
		<div class="tableProcess-label">
			<span>Calculation</span>
		</div>
		<div class="control-input-horizontal">
			<ControlInput label="Function">
				<select bind:value={p.args.func} onchange={() => doColumnFunction()}>
					{#each funcOptions as opt (opt.value)}
						<option value={opt.value}>{opt.label}</option>
					{/each}
				</select>
			</ControlInput>
			{#if p.args.func === 'percentile'}
				<ControlInput label="Percentile (0–100; 50 = median)">
					<NumberWithUnits bind:value={p.args.percentile} min="0" max="100" step="5" />
				</ControlInput>
			{/if}
		</div>
	</div>

	{#if p.args.valid && p.args.out.result == -1}
		{@const totalRows = result.length}
		<p>Preview:</p>
		<Table headers={['Result']} data={[result.slice(previewStart - 1, previewStart + 5)]} />
		<p>
			Row <NumberWithUnits
				min={1}
				max={Math.max(1, totalRows - 5)}
				step={1}
				bind:value={previewStart}
			/> to {Math.min(previewStart + 5, totalRows)} of {totalRows}
		</p>
	{:else if p.args.out.result >= 0}
		<details open>
			<summary class="section-details-summary">Output</summary>
			<ColumnComponent col={getColumnById(p.args.out.result)} />
		</details>
	{:else}
		<p>Need to have valid inputs to create columns.</p>
	{/if}
</div>
