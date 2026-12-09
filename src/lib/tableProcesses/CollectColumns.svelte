<script module>
	// @ts-nocheck
	import { core, appConsts } from '$lib/core/core.svelte';
	import { writeOutputColumn } from '$lib/tableProcesses/outputColumns.js';
	import { nodeMemo } from '$lib/core/computeMemo.js';
	import { getColumnById } from '$lib/core/Column.svelte';
	import { min as arrMin, max as arrMax, isInvalidValue } from '$lib/utils/stats.js';

	const displayName = 'Collect Columns';
	const defaults = new Map([
		['colIds', { val: [] }],
		['out', {}],
		['outColIds', { val: [] }],
		['preProcesses', { val: [] }],
		['valid', { val: false }]
	]);

	export function collectcolumns(argsIN) {
		const colIds = argsIN.colIds ?? [];
		if (colIds.length === 0) return [{}, false];

		// Read data for each input column
		const result = {};
		for (const colId of colIds) {
			const col = getColumnById(colId);
			if (!col) return [{}, false];
			result[colId] = [...col.getData()];
		}

		// Apply pre-processes to all columns
		for (const pp of argsIN.preProcesses ?? []) {
			if (!pp.processName) continue;
			const proc = appConsts.processMap.get(pp.processName);
			if (proc?.func) {
				for (const colId of colIds) {
					result[colId] = proc.func(result[colId], pp.processArgs ?? {});
				}
			}
		}

		// Write to output columns
		const hasOut = Object.values(argsIN.out ?? {}).some((v) => Number(v) >= 0);
		if (hasOut) {
			const processHash = crypto.randomUUID();
			for (const colId of colIds) {
				const outColId = argsIN.out['col_' + colId];
				const type = getColumnById(colId)?.type ?? 'number';
				writeOutputColumn(outColId, result[colId], {
					type,
					// For time columns: the collected data is already parsed UNIX ms,
					// so clear timeFormat to prevent getData() from re-parsing.
					timeFormat: type === 'time' ? null : undefined,
					processHash
				});
			}
		}

		// Compute row-wise aggregates
		for (const agg of argsIN.aggregates ?? []) {
			const { method, excludedColIds = [], outColId } = agg;
			if (outColId === undefined || Number(outColId) < 0) continue;

			const includedColIds = colIds.filter((id) => !excludedColIds.includes(id));
			if (includedColIds.length === 0) continue;

			const nRows = result[includedColIds[0]]?.length ?? 0;
			const aggData = [];

			for (let i = 0; i < nRows; i++) {
				// The house rule (review STAT-6): '' and ' ' are missing (isNaN('') is false, so a
				// blank used to concatenate into a sum), a numeric string is a number, and a row
				// with nothing present stays missing rather than becoming a 0.
				const rowVals = includedColIds
					.map((id) => result[id][i])
					.filter((v) => !isInvalidValue(v))
					.map(Number);
				let aggVal;
				if (rowVals.length === 0) {
					aggVal = null;
				} else if (method === 'mean') {
					aggVal = rowVals.reduce((a, b) => a + b, 0) / rowVals.length;
				} else if (method === 'min') {
					aggVal = arrMin(rowVals);
				} else if (method === 'max') {
					aggVal = arrMax(rowVals);
				} else if (method === 'sum') {
					aggVal = rowVals.reduce((a, b) => a + b, 0);
				}
				aggData.push(aggVal);
			}

			writeOutputColumn(outColId, aggData, { processHash: crypto.randomUUID() });
		}

		return [result, colIds.length > 0];
	}

	export const definition = {
		displayName,
		defaults,
		func: collectcolumns,
		columnIdFields: { array: ['colIds', 'outColIds'] },
		nodeSpec: {
			id: 'tableprocess.collectcolumns',
			// Manages its own column picker (reads colIds directly, not via
			// normalizeYInputs), so it opts out of accepting a Column Set bundle.
			inputs: [
				{
					name: 'colIds',
					display: 'columns',
					kind: 'column',
					cardinality: 'many',
					acceptsColumnSet: false
				}
			],
			outputs: [{ name: 'outCols', kind: 'column', cardinality: 'many' }]
		}
	};
</script>

<script>
	// @ts-nocheck
	import ColumnSelector from '$lib/components/inputs/ColumnSelector.svelte';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import ColumnComponent from '$lib/core/Column.svelte';
	import { Column, removeColumn } from '$lib/core/Column.svelte';
	import { pushObj } from '$lib/core/core.svelte.js';
	import { Process } from '$lib/core/Process.svelte';
	import Processcomponent from '$lib/core/Process.svelte';
	import { onMount, untrack } from 'svelte';

	let { p = $bindable() } = $props();

	let collectResult = $state();
	let mounted = $state(false);
	let preProcessProcs = $state([]);

	let sortedProcesses = $derived.by(() => {
		return Array.from(appConsts.processMap.entries()).sort((a, b) => {
			const nameA = a[1].displayName || a[0];
			const nameB = b[1].displayName || b[0];
			return nameA.localeCompare(nameB);
		});
	});

	let selectedColIds = $state(p.args.colIds ?? []);

	let getHash = $derived.by(() => {
		let h = '';
		for (const colId of p.args.colIds ?? []) {
			h += getColumnById(colId)?.getDataHash ?? '';
			const outColId = p.args.out?.['col_' + colId];
			if (outColId >= 0) {
				const col = getColumnById(outColId);
				if (col) {
					h += col.processes
						.map((proc) => `${proc.id}:${proc.name}:${JSON.stringify(proc.args)}`)
						.join('|');
				}
			}
		}
		h += preProcessProcs
			.map((proc) => `${proc?.name ?? ''}:${JSON.stringify(proc?.args ?? {})}`)
			.join('|');
		return h;
	});

	// Backed by the session-lifetime compute memo, so a view switch (which destroys
	// and rebuilds this component) does not recompute unchanged inputs.
	const memo = nodeMemo(p, 'tableprocess');

	// Sync preProcessProcs args back to p.args for session persistence
	// Mirror the panel state into the memo so the next mount can restore it.
	// Guarded on undefined: a fresh instance that has not computed yet must not
	// wipe a cached result another instance is still showing.
	$effect(() => {
		if (collectResult !== undefined) memo.payload = collectResult;
	});
	function restore(cached) {
		collectResult = cached;
	}
	// Every mounted instance follows the shared result: with the node expanded on
	// the canvas AND selected in the control panel there are two, and only the
	// first to run the compute effect claims the hash and computes (see
	// computeMemo.js).
	$effect(() => memo.follow(getHash, restore));

	$effect(() => {
		const snapshots = preProcessProcs.map((proc) => JSON.stringify(proc?.args ?? {}));
		untrack(() => {
			for (let i = 0; i < snapshots.length; i++) {
				if (p.args.preProcesses[i]) {
					p.args.preProcesses[i].processArgs = JSON.parse(snapshots[i]);
				}
			}
		});
	});

	$effect(() => {
		const dataHash = getHash;
		if (!mounted) return;
		if (dataHash !== memo.hash) {
			untrack(() => {
				doCollect();
			});
			memo.hash = dataHash;
		}
	});

	$effect(() => {
		const newIds = selectedColIds;
		if (!mounted) return;
		// Defer reconcile out of the effect: onSelectionChange() creates output columns
		// via `new Column()`, whose $derived fields go inert if created while this effect
		// is the active reaction (Svelte derived_inert). A microtask → root-owned.
		queueMicrotask(() =>
			untrack(() => {
				onSelectionChange(newIds);
			})
		);
	});

	function onSelectionChange(newIds) {
		const newIdSet = new Set(newIds.map(Number));
		const oldIds = p.args.colIds ?? [];
		if (
			newIds.length === oldIds.length &&
			[...newIdSet].every((id) => oldIds.map(Number).includes(id))
		)
			return;
		for (const oldId of oldIds) {
			if (!newIdSet.has(Number(oldId))) {
				const outKey = 'col_' + oldId;
				const outColId = p.args.out[outKey];
				if (outColId !== undefined && outColId >= 0) {
					core.rawData.delete(outColId);
					removeColumn(outColId);
				}
				delete p.args.out[outKey];
			}
		}
		p.args.colIds = [...newIds].map(Number);
		doCollect();
	}

	function addPreProcess() {
		p.args.preProcesses = [...p.args.preProcesses, { processName: '', processArgs: {} }];
		preProcessProcs = [...preProcessProcs, null];
	}

	// Minimal stand-in for a Column so process components that
	// access p.parentCol.id / .type / .removeProcess() don't crash.
	const _dummyParentCol = { id: -1, type: 'number', removeProcess() {} };

	function setPreProcess(idx, processName) {
		if (!processName) {
			p.args.preProcesses[idx] = { processName: '', processArgs: {} };
			preProcessProcs[idx] = null;
		} else {
			const proc = new Process({ name: processName }, _dummyParentCol);
			p.args.preProcesses[idx] = { processName, processArgs: proc.args };
			preProcessProcs[idx] = proc;
		}
		p.args.preProcesses = [...p.args.preProcesses];
		preProcessProcs = [...preProcessProcs];
		doCollect();
	}

	function removePreProcess(idx) {
		p.args.preProcesses = p.args.preProcesses.filter((_, i) => i !== idx);
		preProcessProcs = preProcessProcs.filter((_, i) => i !== idx);
		doCollect();
	}

	function doCollect() {
		// Materialise outputs when this TP is committed (a canvas node in
		// core.tableProcesses) OR has a legacy parent table. Free-standing nodes
		// have no parent, so the old `if (p.parent)` gate produced no outputs; a
		// preview instance (an instance with no id, such as the removed MakeNewColumn modal used to mount) must still be skipped so it
		// doesn't leak orphan columns.
		const canWrite =
			!!p.parent || (p?.id != null && (core.tableProcesses ?? []).some((tp) => tp.id === p.id));
		if (canWrite && (p.args.colIds?.length ?? 0) > 0) {
			for (const colId of p.args.colIds) {
				const outKey = 'col_' + colId;
				if (p.args.out[outKey] === undefined || p.args.out[outKey] === -1) {
					const inCol = getColumnById(colId);
					const tempCol = new Column({});
					tempCol.name = (inCol?.name ?? 'col') + '_' + p.id;
					p.args.out[outKey] = tempCol.id;
					pushObj(tempCol);
					if (p.parent) p.parent.columnRefs = [tempCol.id, ...p.parent.columnRefs];
				}
			}
			p.args.outColIds = p.args.colIds
				.map((colId) => p.args.out['col_' + colId])
				.filter((id) => id !== undefined && id >= 0);
		}

		[collectResult, p.args.valid] = collectcolumns(p.args);
	}

	onMount(() => {
		// Put the previous result back before anything else: the compute effect
		// skips when nothing changed, and this state died with the last instance.
		if (memo.has(getHash)) restore(memo.payload);
		if (!p.args.preProcesses) p.args.preProcesses = [];
		if (!p.args.colIds) p.args.colIds = [];
		if (!p.args.out) p.args.out = {};
		if (!p.args.outColIds) p.args.outColIds = [];

		const firstOutId = Object.values(p.args.out ?? {}).find((v) => typeof v === 'number' && v >= 0);
		if (
			firstOutId !== undefined &&
			core.rawData.has(firstOutId) &&
			core.rawData.get(firstOutId).length > 0
		) {
			collectResult = {};
			for (const colId of p.args.colIds) {
				const outColId = p.args.out['col_' + colId];
				if (outColId >= 0 && core.rawData.has(outColId)) {
					collectResult[colId] = core.rawData.get(outColId);
				}
			}
			p.args.valid = true;
			if (!p.args.outColIds?.length) {
				p.args.outColIds = p.args.colIds
					.map((colId) => p.args.out['col_' + colId])
					.filter((id) => id !== undefined && id >= 0);
			}
			// The saved outputs only fill the panel until the compute effect runs; they are
			// never trusted as current (the file may predate a fix, or the inputs), so the memo
			// hash is not pinned here and the node recomputes from its inputs once mounted.
		}

		preProcessProcs = p.args.preProcesses.map((pp) =>
			pp.processName
				? new Process({ name: pp.processName, args: pp.processArgs, loaded: true }, _dummyParentCol)
				: null
		);
		selectedColIds = [...(p.args.colIds ?? [])];
		mounted = true;
	});
</script>

<!-- Input Section -->
<div class="section-row">
	<div class="tableProcess-label"><span>Input columns</span></div>
	<div class="control-input-vertical">
		<p class="hint">Ctrl/Cmd-click or Shift-click to select multiple columns</p>
		<ColumnSelector multiple={true} bind:value={selectedColIds} />
	</div>
</div>

<!-- Pre-process Section -->
{#if p.args.valid}
	<div class="section-row">
		<div class="tableProcess-label"><span>Pre-process</span></div>
		<div class="control-input-vertical">
			{#each p.args.preProcesses as pp, idx (idx)}
				<div class="tp-block">
					<div class="tp-header">
						<span class="tp-title">Step {idx + 1}</span>
						<button class="btn-remove" onclick={() => removePreProcess(idx)} title="Remove"
							>×</button
						>
					</div>
					<ControlInput label="Process">
						<select value={pp.processName} onchange={(e) => setPreProcess(idx, e.target.value)}>
							<option value="">Select…</option>
							{#each sortedProcesses as [key, value] (key)}
								<option value={key}>{value.displayName || key}</option>
							{/each}
						</select>
					</ControlInput>
					{#if preProcessProcs[idx]}
						<Processcomponent bind:p={() => preProcessProcs[idx], () => {}} />
					{/if}
				</div>
			{/each}
			<button class="btn-add" onclick={addPreProcess}>+ Add pre-process step</button>
		</div>
	</div>
{/if}

<!-- Output / Preview -->
<details open>
	<summary class="section-details-summary">Output</summary>
	<div class="section-row">
		<div class="section-content">
			{#key collectResult}
				{#if p.args.valid && (p.args.outColIds?.length ?? 0) > 0}
					<div class="tableProcess-label"><span>Output</span></div>
					{#each p.args.colIds as colId (colId)}
						{@const outColId = p.args.out['col_' + colId]}
						{#if outColId >= 0}
							<ColumnComponent col={getColumnById(outColId)} />
						{/if}
					{/each}
				{:else if p.args.valid && collectResult}
					<p>Select a table to commit outputs.</p>
				{:else}
					<p>Select columns above to begin.</p>
				{/if}
			{/key}
		</div>
	</div>
</details>

<style>
	.hint {
		font-size: var(--font-xs);
		color: var(--color-text-muted);
		margin: 0 0 var(--space-2) 0;
	}

	.tp-block {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
		border: 1px solid var(--color-lightness-85);
		border-radius: var(--radius-sm);
		padding: var(--space-4) 0.6rem;
		width: 100%;
	}

	.tp-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}

	.tp-title {
		font-size: var(--font-sm);
		font-weight: 600;
	}
</style>
