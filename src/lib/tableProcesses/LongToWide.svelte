<script module>
	// @ts-nocheck
	import { core, appConsts } from '$lib/core/core.svelte';
	import { writeOutputColumn } from '$lib/tableProcesses/outputColumns.js';
	import { nodeMemo } from '$lib/core/computeMemo.js';
	import { isInvalidValue } from '$lib/utils/stats.js';
	import { isMissingCategory } from '$lib/utils/chisquare.js';
	import { displayNameById } from '$lib/core/columnLabels.js';

	const displayName = 'Long To Wide';

	/**
	 * The missing-cell rule for a column of this type. A category column holds labels, so the
	 * numeric half of the house rule (isNaN('Light') is true) would drop every one of them:
	 * there only null, blank or whitespace-only text and NaN are missing (isMissingCategory).
	 * Every other column uses the house rule, isInvalidValue.
	 */
	function missingRule(type) {
		return type === 'category' ? isMissingCategory : isInvalidValue;
	}

	/**
	 * The categories in order of first appearance, missing labels left out. A category is a
	 * label whatever its column's type, so the label rule (isMissingCategory: null, blank or
	 * whitespace-only, NaN) applies. Shared by the compute and the component's output-column
	 * reconcile, so the two agree on which value_<category> columns exist.
	 */
	export function longToWideCategories(categoryData) {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- dedupe set, local to this function; never read reactively
		const seen = new Set();
		const categories = [];
		for (const c of categoryData ?? []) {
			if (isMissingCategory(c) || seen.has(c)) continue;
			seen.add(c);
			categories.push(c);
		}
		return categories;
	}
	/**
	 * Follow Wide To Long's category rename (v82.38). Wide To Long writes each value column's
	 * DISPLAY name into its category cells ("Binned: temperature"); before, it wrote the stored
	 * name (`binned_412_7`). This node keys its outputs by category value, so in a session saved
	 * before then whose category input is a Wide To Long `category` output, a renamed category
	 * would lose its `value_<category>` column (the component deleted it, and every wire to it,
	 * and made a new one; the headless run wrote nothing). For each value column of that Wide To
	 * Long whose stored and display names differ, the key (and `categories` entry) moves from
	 * the stored name to the display name when the display name is a current category, the
	 * stored name is not, and the display name has no column of its own yet. Mutates argsIN.
	 * @param {Record<string, any>} argsIN  this node's args
	 * @param {string[]} categories  the current categories (longToWideCategories)
	 * @returns {boolean} whether any key moved
	 */
	export function followWideToLongRenames(argsIN, categories) {
		const out = argsIN?.out;
		if (!out) return false;
		const categoryIN = Number(argsIN.categoryIN);
		const producer = (core.tableProcesses ?? []).find(
			(tp) => tp?.name === 'WideToLong' && Number(tp.args?.out?.category) === categoryIN
		);
		if (!producer || !(categoryIN >= 0)) return false;
		const current = new Set(categories);
		let moved = false;
		for (const id of producer.args.valueColIds ?? []) {
			const stored = getColumnById(Number(id))?.name; // stored name, not display
			const label = displayNameById(id, '');
			if (!stored || !label || stored === label) continue;
			if (!current.has(label) || current.has(stored)) continue;
			const colId = out['value_' + stored];
			if (!(colId >= 0) || out['value_' + label] >= 0) continue;
			out['value_' + label] = colId;
			delete out['value_' + stored];
			if (Array.isArray(argsIN.categories)) {
				argsIN.categories = argsIN.categories.map((c) => (c === stored ? label : c));
			}
			moved = true;
		}
		return moved;
	}

	const defaults = new Map([
		['categoryIN', { val: -1 }],
		['timeIN', { val: -1 }],
		['valueIN', { val: -1 }],
		['categories', { val: [] }],
		['preProcesses', { val: [] }],
		['out', { time: { val: -1 } }],
		['valid', { val: false }]
	]);

	export function evaluateLongToWide(argsIN) {
		const categoryIN = argsIN.categoryIN;
		const timeIN = argsIN.timeIN;
		const valueIN = argsIN.valueIN;

		if (
			categoryIN == undefined ||
			timeIN == undefined ||
			valueIN == undefined ||
			categoryIN == -1 ||
			timeIN == -1 ||
			valueIN == -1
		) {
			return [{}, false];
		}

		const categoryData = getColumnById(categoryIN).getData();
		const timeData = getColumnById(timeIN).getData();
		const valueData = getColumnById(valueIN).getData();
		// A row whose time is missing has nowhere to go in the wide table: it used to become a
		// row of its own, keyed null and sorted as time 0. It is dropped (house rule).
		const timeMissing = missingRule(getColumnById(timeIN).type);

		// Get the raw (unparsed) time strings from the input column for output column storage.
		// getData() on a 'time' column converts strings → UNIX ms; if we store those UNIX ms
		// back into a 'time' typed output column, getData() would try to re-parse them → NaN.
		// Accessing rawData directly gives us the original strings to store instead.
		const inputTimeCol = getColumnById(timeIN);
		const canUseRawStrings =
			inputTimeCol.type === 'time' &&
			!inputTimeCol.isReferencial() &&
			inputTimeCol.processes.length === 0 &&
			inputTimeCol.compression !== 'awd';
		const rawTimeInput = canUseRawStrings ? (core.rawData.get(inputTimeCol.data) ?? []) : null;

		// Build union of all time values (deduplicated, sorted by UNIX ms)
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- dedupe set for the time union, local to this function; never read reactively
		const seenTimes = new Set();
		const unionEntries = []; // { unix: UNIX ms, raw: original string or UNIX ms }
		for (let i = 0; i < timeData.length; i++) {
			const t = timeData[i];
			if (timeMissing(t)) continue;
			if (!seenTimes.has(t)) {
				seenTimes.add(t);
				unionEntries.push({ unix: t, raw: rawTimeInput != null ? rawTimeInput[i] : t });
			}
		}
		unionEntries.sort((a, b) => a.unix - b.unix);

		const unionTimes = unionEntries.map((e) => e.unix);
		const unionTimesForStorage = unionEntries.map((e) => e.raw);

		// Unique categories in order of first appearance; missing labels (sparse CSV) skipped.
		const categories = longToWideCategories(categoryData);

		// Build a map: category -> (time -> value). A repeated (category, time) keeps the LAST
		// row's value.
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- category to time-value lookup built and consumed inside this function; never read reactively
		const catTimeMap = new Map();
		for (const cat of categories) catTimeMap.set(cat, new Map());
		for (let i = 0; i < categoryData.length; i++) {
			if (timeMissing(timeData[i])) continue;
			catTimeMap.get(categoryData[i])?.set(timeData[i], valueData[i]);
		}

		// Build result object
		const result = { time: unionTimes };
		for (const cat of categories) {
			const vals = unionTimes.map((t) => {
				const v = catTimeMap.get(cat).get(t);
				return v !== undefined ? v : NaN;
			});
			result['value_' + cat] = vals;
		}

		return [
			{
				result,
				categories,
				unionTimes,
				unionTimesForStorage,
				rawTimeInput,
				timeIN,
				valueIN
			},
			unionTimes.length > 0
		];
	}

	function writeLongToWideOutputs(argsIN, evalData) {
		if (!evalData?.result) return;
		if (argsIN.out.time === -1) return;

		const { result, categories, unionTimesForStorage, rawTimeInput, timeIN, valueIN } = evalData;

		// Apply pre-processes (in order) to each category's values before writing
		for (const pp of argsIN.preProcesses ?? []) {
			if (!pp.processName) continue;
			const proc = appConsts.processMap.get(pp.processName);
			if (proc?.func) {
				for (const cat of categories) {
					result['value_' + cat] = proc.func(result['value_' + cat], pp.processArgs ?? {});
				}
			}
		}

		const timeColId = argsIN.out.time;
		// Store raw strings when available so that getData() (which re-parses via getUNIXDate)
		// produces correct UNIX ms. When raw strings are unavailable, store UNIX ms directly
		// and clear timeFormat so getUNIXDate short-circuits and returns them unchanged.
		const processHash = crypto.randomUUID();
		const timeInCol = getColumnById(timeIN);
		// Three cases, preserved exactly: adopt the source format when raw strings
		// were kept, blank it when only ms are stored (so getUNIXDate passes them
		// straight through), and otherwise leave whatever the column had.
		let timeFormat;
		if (rawTimeInput != null && timeInCol.timeFormat) timeFormat = timeInCol.timeFormat;
		else if (rawTimeInput == null) timeFormat = '';
		writeOutputColumn(timeColId, unionTimesForStorage, {
			type: timeInCol.type,
			timeFormat,
			processHash
		});

		const valueType = getColumnById(valueIN).type;
		for (const cat of categories) {
			writeOutputColumn(argsIN.out['value_' + cat], result['value_' + cat], {
				type: valueType,
				processHash
			});
		}
	}

	export function longtowide(argsIN) {
		const [evalData, valid] = evaluateLongToWide(argsIN);
		if (evalData?.categories) followWideToLongRenames(argsIN, evalData.categories);
		if (valid && evalData) writeLongToWideOutputs(argsIN, evalData);
		return [evalData?.result ?? {}, valid];
	}

	export const definition = {
		displayName,
		defaults,
		func: longtowide,
		columnIdFields: { scalar: ['categoryIN', 'timeIN', 'valueIN'] },
		nodeSpec: {
			id: 'tableprocess.longtowide',
			inputs: [
				{ name: 'categoryIN', display: 'category', kind: 'column', cardinality: 'one' },
				{ name: 'timeIN', display: 'time', kind: 'column', cardinality: 'one' },
				{ name: 'valueIN', display: 'value', kind: 'column', cardinality: 'one' }
			],
			outputs: [
				{ name: 'time', kind: 'column', cardinality: 'one' },
				{ name: 'value_*', kind: 'column', cardinality: 'many', dynamicPrefix: 'value_' }
			]
		}
	};
</script>

<script>
	// @ts-nocheck
	import ColumnSelector from '$lib/components/inputs/ColumnSelector.svelte';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import ColumnComponent from '$lib/core/Column.svelte';
	import Table from '$lib/components/plotbits/Table.svelte';
	import NumberWithUnits from '$lib/components/inputs/NumberWithUnits.svelte';
	import { Column, getColumnById, removeColumn } from '$lib/core/Column.svelte';
	import { formatTimeFromUNIX } from '$lib/utils/time/TimeUtils.js';
	import { pushObj } from '$lib/core/core.svelte.js';
	import { Process } from '$lib/core/Process.svelte';
	import Processcomponent from '$lib/core/Process.svelte';
	import { onMount, untrack } from 'svelte';
	let { p = $bindable() } = $props();

	// Sessions saved without `categories` (e.g. the demo, whose args omit it) load
	// with it undefined; the TableProcess constructor doesn't merge defaults. Keep
	// it an array so every `for (const cat of p.args.categories)` is safe.
	if (!Array.isArray(p.args.categories)) p.args.categories = [];

	let longToWideResult = $state();
	let mounted = $state(false);
	let previewStart = $state(1);
	let errorMessage = $state('');

	// Local state bound to selectors
	let categoryIN_local = $state(p.args.categoryIN);
	let timeIN_local = $state(p.args.timeIN);
	let valueIN_local = $state(p.args.valueIN);

	// Process instances for pre-process UI
	let preProcessProcs = $state([]);

	let sortedProcesses = $derived.by(() => {
		return Array.from(appConsts.processMap.entries()).sort((a, b) => {
			const nameA = a[1].displayName || a[0];
			const nameB = b[1].displayName || b[0];
			return nameA.localeCompare(nameB);
		});
	});

	let categoryIN_col = $derived.by(() =>
		p.args.categoryIN >= 0 ? getColumnById(p.args.categoryIN) : null
	);
	let timeIN_col = $derived.by(() => (p.args.timeIN >= 0 ? getColumnById(p.args.timeIN) : null));
	let timeIsTime = $derived(timeIN_col?.type === 'time');
	let valueIN_col = $derived.by(() => (p.args.valueIN >= 0 ? getColumnById(p.args.valueIN) : null));

	let getHash = $derived.by(() => {
		let h = '';
		h += categoryIN_col?.getDataHash ?? '';
		h += timeIN_col?.getDataHash ?? '';
		h += valueIN_col?.getDataHash ?? '';
		// Track processes on output value columns
		for (const cat of p.args.categories ?? []) {
			const colId = p.args.out?.['value_' + cat];
			if (colId >= 0) {
				const col = getColumnById(colId);
				if (col) {
					h += col.processes
						.map((proc) => `${proc.id}:${proc.name}:${JSON.stringify(proc.args)}`)
						.join('|');
				}
			}
		}
		// Track preProcess changes
		h += preProcessProcs
			.map((proc) => `${proc?.name ?? ''}:${JSON.stringify(proc?.args ?? {})}`)
			.join('|');
		return h;
	});
	// Backed by the session-lifetime compute memo, so a view switch (which destroys
	// and rebuilds this component) does not recompute unchanged inputs.
	const memo = nodeMemo(p, 'tableprocess');

	// Sync preProcess args back to p.args for session persistence
	// Mirror the panel state into the memo so the next mount can restore it.
	// Guarded on undefined: a fresh instance that has not computed yet must not
	// wipe a cached result another instance is still showing.
	$effect(() => {
		if (longToWideResult !== undefined) memo.payload = longToWideResult;
	});
	function restore(cached) {
		longToWideResult = cached;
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
			// Defer reconcile out of the effect: doLongToWide() creates per-category output
			// columns via `new Column()`, whose $derived fields go inert if created while
			// this effect is the active reaction (Svelte derived_inert). A microtask has no
			// active effect → root-owned. memo.hash is set synchronously so the guard still
			// coalesces rapid re-runs.
			queueMicrotask(() =>
				untrack(() => {
					doLongToWide();
					// Published here, not only by the mirror effect above: this instance may
					// have been destroyed before the microtask ran (collapsed, a view switch),
					// and the next one waits on this claim (computeMemo.js). Dropped if the
					// claim has moved on.
					memo.settle(dataHash, { payload: longToWideResult });
				})
			);
			memo.hash = dataHash;
		}
	});

	// ─── Input validation ──────────────────────────────────────────────────────

	function validateInput(newVal, excludeField) {
		const id = Number(newVal);
		if (id < 0) return null;
		const outputIds = new Set(
			Object.values(p.args.out)
				.map(Number)
				.filter((v) => v >= 0)
		);
		if (outputIds.has(id))
			return 'That column is an output of this transform and cannot be used as an input.';
		const inputs = { category: p.args.categoryIN, time: p.args.timeIN, value: p.args.valueIN };
		for (const [field, val] of Object.entries(inputs)) {
			if (field !== excludeField && Number(val) >= 0 && Number(val) === id) {
				return `That column is already used as the ${field} input.`;
			}
		}
		return null;
	}

	function onCategoryChange() {
		const err = validateInput(categoryIN_local, 'category');
		if (err) {
			errorMessage = err;
			categoryIN_local = p.args.categoryIN;
			return;
		}
		errorMessage = '';
		p.args.categoryIN = categoryIN_local;
		doLongToWide();
	}

	function onTimeChange() {
		const err = validateInput(timeIN_local, 'time');
		if (err) {
			errorMessage = err;
			timeIN_local = p.args.timeIN;
			return;
		}
		errorMessage = '';
		p.args.timeIN = timeIN_local;
		doLongToWide();
	}

	function onValueChange() {
		const err = validateInput(valueIN_local, 'value');
		if (err) {
			errorMessage = err;
			valueIN_local = p.args.valueIN;
			return;
		}
		errorMessage = '';
		p.args.valueIN = valueIN_local;
		doLongToWide();
	}

	// ─── Pre-process management ────────────────────────────────────────────────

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
		doLongToWide();
	}

	function removePreProcess(idx) {
		p.args.preProcesses = p.args.preProcesses.filter((_, i) => i !== idx);
		preProcessProcs = preProcessProcs.filter((_, i) => i !== idx);
		doLongToWide();
	}

	// ─── Main reshape ──────────────────────────────────────────────────────────

	function doLongToWide() {
		previewStart = 1;
		if (p.args.categoryIN >= 0 && p.args.timeIN >= 0 && p.args.valueIN >= 0) {
			const categories = longToWideCategories(getColumnById(p.args.categoryIN).getData());
			// A category Wide To Long renamed keeps its column (and its wires), before the
			// removal below would delete it as gone.
			followWideToLongRenames(p.args, categories);

			// Remove output columns for categories that no longer exist
			const newCatSet = new Set(categories);
			for (const oldCat of p.args.categories) {
				if (!newCatSet.has(oldCat)) {
					const outKey = 'value_' + oldCat;
					const colId = p.args.out[outKey];
					if (colId !== undefined && colId >= 0) removeColumn(colId);
					delete p.args.out[outKey];
				}
			}

			p.args.categories = categories;

			// Add output columns for new categories. Materialise them for a
			// free-standing committed node (in core.tableProcesses) or a legacy
			// parent table; the old `&& p.parent` gate produced no wide columns on
			// the parentless dataflow node. `out.time >= 0` confirms the constructor
			// already ran (skips an uncommitted preview instance with no id).
			const committed =
				p.args.out.time >= 0 &&
				(!!p.parent || (p?.id != null && (core.tableProcesses ?? []).some((tp) => tp.id === p.id)));
			for (const cat of categories) {
				const outKey = 'value_' + cat;
				if (p.args.out[outKey] === undefined || p.args.out[outKey] === -1) {
					if (committed) {
						const tempCol = new Column({});
						tempCol.name = outKey + '_' + p.id;
						p.args.out[outKey] = tempCol.id;
						pushObj(tempCol);
						if (p.parent) p.parent.columnRefs = [tempCol.id, ...p.parent.columnRefs];
					} else {
						p.args.out[outKey] = p.args.out[outKey] ?? -1;
					}
				}
			}

			p.args.valueColIds = categories
				.map((cat) => p.args.out['value_' + cat])
				.filter((id) => id !== undefined && id >= 0);
		}

		[longToWideResult, p.args.valid] = longtowide(p.args);
	}

	onMount(() => {
		// Put the previous result back before anything else: the compute effect
		// skips when nothing changed, and this state died with the last instance.
		if (memo.has(getHash)) restore(memo.payload);
		// Migrate: remove any null/empty-string phantom categories persisted from old sessions
		if (Array.isArray(p.args.categories)) {
			const nullCats = p.args.categories.filter((c) => isMissingCategory(c));
			for (const nullCat of nullCats) {
				const outKey = 'value_' + nullCat; // 'value_null' or 'value_'
				const colId = p.args.out?.[outKey];
				if (colId !== undefined && colId >= 0) {
					core.rawData.delete(colId);
					removeColumn(colId);
				}
				if (p.args.out) delete p.args.out[outKey];
			}
			p.args.categories = p.args.categories.filter((c) => !isMissingCategory(c));
		}

		// Backfill preProcesses for old sessions
		if (p.args.preProcesses === undefined) {
			p.args.preProcesses = p.args.applyToAll?.processName ? [p.args.applyToAll] : [];
		}

		// Restore preProcess instances
		preProcessProcs = p.args.preProcesses.map((pp) =>
			pp.processName
				? new Process({ name: pp.processName, args: pp.processArgs, loaded: true }, _dummyParentCol)
				: null
		);

		// Sync local selector state
		categoryIN_local = p.args.categoryIN;
		timeIN_local = p.args.timeIN;
		valueIN_local = p.args.valueIN;

		// If saved column data exists, use it immediately
		const timeKey = p.args.out.time;
		if (timeKey >= 0 && core.rawData.has(timeKey) && core.rawData.get(timeKey).length > 0) {
			const time = core.rawData.get(timeKey);
			longToWideResult = { time };
			for (const cat of p.args.categories) {
				const outColId = p.args.out['value_' + cat];
				if (outColId >= 0 && core.rawData.has(outColId)) {
					longToWideResult['value_' + cat] = core.rawData.get(outColId);
				}
			}
			p.args.valid = true;
			if (!p.args.valueColIds) {
				p.args.valueColIds = p.args.categories
					.map((cat) => p.args.out['value_' + cat])
					.filter((id) => id !== undefined && id >= 0);
			}
			// The saved outputs only fill the panel until the compute effect runs; they are
			// never trusted as current (the file may predate a fix, or the inputs), so the memo
			// hash is not pinned here and the node recomputes from its inputs once mounted.
		}

		mounted = true;
	});
</script>

<!-- Input Section -->
<div class="section-row">
	<div class="tableProcess-label"><span>Input</span></div>
	<div class="control-input-vertical">
		<ControlInput label="Category column" associate={false}>
			<ColumnSelector bind:value={categoryIN_local} onChange={onCategoryChange} />
		</ControlInput>
		<ControlInput label="Time column" associate={false}>
			<ColumnSelector
				bind:value={timeIN_local}
				excludeColIds={[p.args.categoryIN]}
				onChange={onTimeChange}
			/>
		</ControlInput>
		<ControlInput label="Value column" associate={false}>
			<ColumnSelector
				bind:value={valueIN_local}
				excludeColIds={[p.args.categoryIN, p.args.timeIN]}
				onChange={onValueChange}
			/>
		</ControlInput>
		{#if errorMessage}
			<p class="error-message">{errorMessage}</p>
		{/if}
	</div>
</div>

<!-- Output / Preview -->
<details open>
	<summary class="section-details-summary">Output</summary>
	<div class="section-row">
		<div class="section-content">
			{#key longToWideResult}
				{#if p.args.valid && p.args.out.time >= 0}
					<div class="tableProcess-label"><span>Output</span></div>
					<ColumnComponent col={getColumnById(p.args.out.time)} />
					{#each p.args.categories as cat (cat)}
						{#if p.args.out['value_' + cat] >= 0}
							<ColumnComponent col={getColumnById(p.args.out['value_' + cat])} />
						{/if}
					{/each}
				{:else if p.args.valid && longToWideResult?.time?.length}
					{@const totalRows = longToWideResult.time.length}
					<Table
						headers={['time', ...p.args.categories]}
						data={[
							timeIsTime
								? longToWideResult.time.slice(previewStart - 1, previewStart + 5).map((t) => ({
										isTime: true,
										raw: formatTimeFromUNIX(t, getColumnById(p.args.timeIN)),
										computed: ((t - longToWideResult.time[0]) / 3600000).toFixed(2)
									}))
								: longToWideResult.time.slice(previewStart - 1, previewStart + 5),
							...p.args.categories.map((cat) =>
								longToWideResult['value_' + cat].slice(previewStart - 1, previewStart + 5)
							)
						]}
					/>
					<p>
						Row <NumberWithUnits
							min={1}
							max={Math.max(1, totalRows - 5)}
							step={1}
							bind:value={previewStart}
						/> to {Math.min(previewStart + 5, totalRows)} of {totalRows}
					</p>
				{:else}
					<p>Select valid input columns to see preview.</p>
				{/if}
			{/key}
		</div>
	</div>
</details>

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

<style>
	.error-message {
		color: #c0392b;
		font-size: var(--font-sm);
		margin: var(--space-2) 0;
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
