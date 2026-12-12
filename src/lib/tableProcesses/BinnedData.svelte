<script module>
	import { normalizeYInputs, migrateLegacyYIN } from '$lib/tableProcesses/tpArgHelpers.js';
	import { writeOutputColumn } from '$lib/tableProcesses/outputColumns.js';
	import { core, appConsts } from '$lib/core/core.svelte';
	import { nodeMemo } from '$lib/core/computeMemo.js';
	import NumberWithUnits from '$lib/components/inputs/NumberWithUnits.svelte';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import { max as arrayMax } from '$lib/components/plotbits/helpers/wrangleData.js';
	import { timeOriginMs } from '$lib/utils/phaseReference.js';
	import { isInvalidValue } from '$lib/utils/stats.js';
	import { BIN_ANCHOR_CENTRE, binHalfWidth } from '$lib/core/binColumn.js';
	const displayName = 'Bin Data';
	const defaults = new Map([
		['xIN', { val: -1 }],
		['yIN', { val: [] }],
		['binMode', { val: 'uniform' }], // 'uniform' | 'cuts'
		['binSize', { val: 0.25 }],
		['binStart', { val: 0 }],
		['stepSize', { val: 0.25 }], //null = use binSize as step
		['diffStep', { val: false }],
		['cuts', { val: [] }], // sorted ascending; only used when binMode === 'cuts'
		['aggFunction', { val: 'mean' }], // mean | median | min | max | stddev | count
		['out', { binnedx: { val: -1 } }],
		['valid', { val: false }],
		['forcollected', { val: true }],
		['collectedType', { val: 'bin' }],
		['preProcesses', { val: [] }],
		['tableProcesses', { val: [] }]
	]);

	export const definition = {
		displayName,
		defaults,
		func: binneddata,
		columnIdFields: { scalar: ['xIN'], array: ['yIN'] },
		xOutKey: 'binnedx',
		yOutKeyPrefix: 'binnedy_',
		nodeSpec: {
			id: 'tableprocess.binneddata',
			inputs: [
				{ name: 'xIN', kind: 'column', cardinality: 'one' },
				{ name: 'yIN', kind: 'column', cardinality: 'many' }
			],
			outputs: [
				{ name: 'binnedx', kind: 'column', cardinality: 'one' },
				{ name: 'binnedy_*', kind: 'column', cardinality: 'many', dynamicPrefix: 'binnedy_' }
			]
		}
	};

	/**
	 * @typedef {{bins: number[], binEnds: number[], y_results: Record<string, number[]>, droppedCount: number}} BinnedDataResult
	 */

	/**
	 * Bring saved args up to the current shape, in place. Idempotent. Run by the
	 * compute itself (so the headless path sees the same args as the panel) and by
	 * the component at init (so its bindings see them before the first compute).
	 * @param {any} args
	 */
	export function migrateBinnedArgs(args) {
		// Legacy single yIN number -> array
		migrateLegacyYIN(args);
		if (!args.out) args.out = {};
		// Old single 'binnedy' output key -> per-Y 'binnedy_{yId}'
		if (args.out.binnedy != null) {
			if (args.out.binnedy >= 0 && Array.isArray(args.yIN) && args.yIN.length > 0) {
				args.out['binnedy_' + args.yIN[0]] = args.out.binnedy;
			}
			delete args.out.binnedy;
		}
		if (args.diffStep === undefined) args.diffStep = false;
		// binMode and cuts were added 2026-05-07
		if (args.binMode === undefined) args.binMode = 'uniform';
		if (!Array.isArray(args.cuts)) args.cuts = [];
	}

	/**
	 * The step between consecutive bin starts: `stepSize` when "Different step
	 * size" is ticked and it is a usable positive number, otherwise the bin size
	 * (non-overlapping bins). The Python and R ports apply the same rule.
	 * @param {any} args
	 */
	export function effectiveStep(args) {
		return args.diffStep && Number(args.stepSize) > 0 ? Number(args.stepSize) : args.binSize;
	}

	/**
	 * Everything the binned output depends on, as a string. Inputs by data hash;
	 * parameters as a JSON array, so no two parameter sets can collide (this used
	 * to ADD binSize + binStart + stepSize, so 4,0,1 and 3,1,1 hashed alike).
	 * @param {any} args
	 * @param {(id: number) => any} [getCol]
	 */
	export function binnedDataHash(args, getCol = getColumnById) {
		const xCol = args.xIN >= 0 ? getCol(args.xIN) : null;
		const yHashes = normalizeYInputs(args.yIN).map((yId) => {
			const col = yId >= 0 ? getCol(yId) : null;
			return col?.getDataHash ?? '';
		});
		return JSON.stringify([
			xCol?.getDataHash ?? '',
			yHashes,
			args.binMode ?? 'uniform',
			args.binSize,
			args.binStart,
			args.stepSize ?? null,
			!!args.diffStep,
			args.aggFunction ?? 'mean',
			args.cuts ?? []
		]);
	}

	/**
	 * The one compute, shared by the headless path (`definition.func`, used by
	 * op-created nodes, the MCP engine, the demo generator and the parity emitter)
	 * and the mounted panel. Every option is read from `argsIN`, so the two paths
	 * cannot be handed different settings.
	 * @param {any} argsIN
	 * @returns {[BinnedDataResult, boolean]}
	 */
	export function binneddata(argsIN) {
		migrateBinnedArgs(argsIN);
		const xIN = argsIN.xIN;
		const yINs = normalizeYInputs(argsIN.yIN);
		const binMode = argsIN.binMode === 'cuts' ? 'cuts' : 'uniform';
		const binSize = argsIN.binSize;
		const binStart = argsIN.binStart;
		const stepSize = effectiveStep(argsIN);
		const aggFunction = argsIN.aggFunction || 'mean';
		const xOUT = argsIN.out.binnedx;
		// Sort + dedupe cuts at the TP boundary so the helper sees a clean ascending array
		/** @type {number[]} */
		const rawCuts = Array.isArray(argsIN.cuts) ? argsIN.cuts : [];
		// A missing edge (null or blank, as a hand-edited session or an MCP call can carry) is
		// dropped, not read as an edge at 0: the global `isFinite(null)` is true.
		const cuts = [
			...new Set(
				rawCuts
					.filter((/** @type {any} */ c) => !isInvalidValue(c))
					.map(Number)
					.filter((c) => Number.isFinite(c))
			)
		].sort((a, b) => a - b);

		/** @returns {BinnedDataResult} */
		const empty = () => ({ bins: [], binEnds: [], y_results: {}, droppedCount: 0 });

		if (xIN == undefined || xIN == -1 || yINs.length === 0) {
			return [empty(), false];
		}

		/** @type {any} */
		const xInCol = getColumnById(xIN);
		if (!xInCol) return [empty(), false];

		// Custom cuts not allowed for time-typed X (deferred to a future version)
		if (binMode === 'cuts' && xInCol.type === 'time') {
			return [empty(), false];
		}

		if (binMode === 'uniform') {
			if (binSize == undefined || binStart == undefined || binSize <= 0) {
				return [empty(), false];
			}
		} else {
			// cuts mode: need at least 2 valid edges, strictly ascending after dedupe
			if (cuts.length < 2) {
				return [empty(), false];
			}
		}

		const xData = xInCol.type === 'time' ? xInCol.hoursSinceStart : xInCol.getData();

		const cutsArg = /** @type {any} */ (binMode === 'cuts' ? cuts : null);
		/** @type {BinnedDataResult} */
		const result = { bins: [], binEnds: [], y_results: {}, droppedCount: 0 };
		let anyValid = false;

		for (const yId of yINs) {
			if (yId == null || yId === -1) continue;
			const yCol = getColumnById(yId);
			if (!yCol) continue;
			const yData = yCol.getData();

			const theBinnedData = binData(
				xData,
				yData,
				binSize,
				binStart,
				stepSize,
				aggFunction,
				cutsArg
			);

			if (theBinnedData.bins.length > 0) {
				// Use first valid Y's bins as the shared x output
				// The shared x is the LONGEST y's bins. Uniform bins start at binStart for every
				// y, so each y's bins are a prefix of the longest; a y that ends sooner (a column
				// blank on later rows, as Join Data's A-only columns are) used to set the x when it
				// came first, and every later bin of the other columns had no x and was lost.
				if (theBinnedData.bins.length > result.bins.length) {
					result.bins = theBinnedData.bins;
					result.binEnds = theBinnedData.binEnds;
				}
				result.y_results[yId] = theBinnedData.y_out;
				result.droppedCount += theBinnedData.droppedCount ?? 0;
				anyValid = true;
			}
		}
		// Pad every y to the shared x with NaN, what binData gives an empty bin.
		for (const yId of Object.keys(result.y_results)) {
			const ys = result.y_results[yId];
			if (ys.length < result.bins.length) {
				result.y_results[yId] = ys.concat(new Array(result.bins.length - ys.length).fill(NaN));
			}
		}

		// Apply pre-processes to y results before writing
		for (const pp of argsIN.preProcesses ?? []) {
			if (!pp.processName) continue;
			const proc = appConsts.processMap.get(pp.processName);
			if (proc?.func) {
				for (const yId of yINs) {
					if (result.y_results[yId]) {
						result.y_results[yId] = proc.func(result.y_results[yId], pp.processArgs ?? {});
					}
				}
			}
		}

		if (anyValid && xOUT !== -1) {
			const processHash = crypto.randomUUID();

			/** @type {any} */
			const xOutCol = getColumnById(xOUT);
			xOutCol.data = xOUT;
			if (binMode === 'cuts') {
				xOutCol.binWidth = null;
				xOutCol.binStep = null;
				xOutCol.cutsList = cuts.slice();
			} else {
				xOutCol.binWidth = binSize;
				xOutCol.binStep = stepSize;
				xOutCol.cutsList = null;
			}
			xOutCol.aggFunction = aggFunction;
			// The x output is each bin's CENTRE, start + width / 2, for both x types
			// (core/binColumn.js): a 'bin' column stores the starts and reads as centres (with
			// custom edges, the midpoint of each pair of edges); a time column stores the
			// centres and says so with binAnchor. It used to hold bin STARTS for a time x, so
			// a rhythm binned on a time x read half a bin early.
			if (xInCol.type === 'time') {
				xOutCol.binAnchor = BIN_ANCHOR_CENTRE;
				// Anchor to the baseline hoursSinceStart uses for computing bins (the minimum
				// time; for an x that is itself a column of bin centres, the start of its first
				// bin); xRawData[0] would drift if data isn't sorted or the first row was
				// filtered to null.
				const baseline = timeOriginMs(xInCol);
				const origin = baseline ?? 0;
				const half = binSize / 2;
				// Store ms timestamps so the column reads as real time data.
				writeOutputColumn(
					xOUT,
					result.bins.map((h) => origin + (h + half) * 3600000),
					{
						type: 'time',
						timeFormat: null,
						// Left untouched when there is no baseline, as before.
						originTime_ms: baseline ?? undefined,
						processHash
					}
				);
			} else {
				xOutCol.binAnchor = null;
				writeOutputColumn(xOUT, result.bins, {
					type: 'bin',
					originTime_ms: null,
					processHash
				});
			}

			for (const yId of yINs) {
				const yOUT = argsIN.out['binnedy_' + yId];
				if (yOUT != null && yOUT !== -1 && result.y_results[yId]) {
					writeOutputColumn(yOUT, result.y_results[yId], { processHash });
				}
			}
		}

		return [result, anyValid];
	}
</script>

<script>
	import ColumnSelector from '$lib/components/inputs/ColumnSelector.svelte';
	import { binData } from '$lib/components/plotbits/helpers/wrangleData.js';
	import ColumnComponent from '$lib/core/Column.svelte';
	import Table from '$lib/components/plotbits/Table.svelte';
	import { Column, getColumnById } from '$lib/core/Column.svelte';
	import { displayNameById } from '$lib/core/columnLabels.js';
	import { pushObj } from '$lib/core/core.svelte.js';
	import { useMultiYTP } from '$lib/tableProcesses/useMultiYTP.svelte.js';
	import { onMount, untrack } from 'svelte';
	import { formatDateTime } from '$lib/utils/time/displayTime.js';
	import {
		columnClock,
		clockDstChanges,
		formatClockInput,
		parseClockInput
	} from '$lib/core/columnTimeZone.js';
	import { binDstNote } from '$lib/utils/time/dstNotes.js';
	import { zoneLabel } from '$lib/utils/time/zones.js';

	let { p = $bindable(), hideInputs = false } = $props();
	const uid = $props.id();

	// --- Backward compat --- (the compute runs this too, for the headless path)
	migrateBinnedArgs(p.args);

	// Local text mirror for the cut-edges input. Source of truth is p.args.cuts;
	// we re-serialise from the parsed array so the input survives session reload
	// even if the user typed something exotic ("0,1, , 5").
	let cutsText = $state(p.args.cuts.length > 0 ? p.args.cuts.join(', ') : '');

	function parseCutsText(/** @type {string} */ text) {
		const parts = text.split(/[,\s]+/).filter(Boolean);
		const nums = parts.map(parseFloat).filter((n) => !isNaN(n));
		return [...new Set(nums)].sort((a, b) => a - b);
	}

	function handleCutsInput(/** @type {Event} */ e) {
		const target = /** @type {HTMLInputElement} */ (e.target);
		cutsText = target.value;
		p.args.cuts = parseCutsText(cutsText);
		getBinnedData();
	}

	let binnedData = $state();
	let previewStart = $state(1);
	let mounted = $state(false);

	const { syncYColumns, initYColumns } = useMultiYTP(p, 'binnedy_', 'bin_');

	// Reactivity — mirrors original pattern
	let xIN_col = $derived.by(() => (p.args.xIN >= 0 ? getColumnById(p.args.xIN) : null));
	let xIsTime = $derived(xIN_col?.type === 'time');
	// Zero-point (ms) for binStart when x is time: the baseline that hoursSinceStart uses
	// (utils/phaseReference.js timeOriginMs), not getData()[0].
	let xStartTime_ms = $derived(xIsTime ? timeOriginMs(xIN_col) : null);

	// The bin start is a CLOCK time of the x column (per-column time zone, phase 2): shown and
	// typed in that column's zone (as written for zone-less text), never "Show times in", so
	// "bins start at local midnight" means the column's midnight (plan section 3.5).
	let binStartDatetimeStr = $derived(
		xIsTime && xStartTime_ms != null
			? formatClockInput(xStartTime_ms + p.args.binStart * 3600000, xIN_col)
			: ''
	);
	let binStartZone = $derived(xIsTime ? zoneLabel(columnClock(xIN_col).named) : '');
	// Daylight saving inside the record moves the bin edges against the local clock (plan 3.5):
	// said, not changed (bins stay elapsed time).
	let dstNote = $derived.by(() => {
		if (!xIsTime || xStartTime_ms == null || (p.args.binMode ?? 'uniform') !== 'uniform') {
			return null;
		}
		const clock = columnClock(xIN_col);
		const max = arrayMax(xIN_col?.getData() ?? []);
		return binDstNote(clock, clockDstChanges(clock, xStartTime_ms, max), {
			firstEdge: xStartTime_ms + Number(p.args.binStart) * 3600000,
			stepHrs: Number(effectiveStep(p.args)),
			binHrs: Number(p.args.binSize)
		});
	});

	function handleBinStartDatetime(e) {
		const ms = parseClockInput(e.target.value, xIN_col);
		if (!isNaN(ms) && xStartTime_ms != null) {
			p.args.binStart = (ms - xStartTime_ms) / 3600000;
			getBinnedData();
		}
	}

	// Reset binStart to 0 when x column switches between time and non-time,
	// so the hours offset is always relative to the new column's reference point.
	let prevXIsTime = false;
	// Mirror the panel state into the memo so the next mount can restore it.
	// Guarded on undefined: a fresh instance that has not computed yet must not
	// wipe a cached result another instance is still showing.
	$effect(() => {
		if (binnedData !== undefined) memo.payload = binnedData;
	});
	function restore(cached) {
		binnedData = cached;
	}
	// Every mounted instance follows the shared result: with the node expanded on
	// the canvas AND selected in the control panel there are two, and only the
	// first to run the compute effect claims the hash and computes (see
	// computeMemo.js).
	$effect(() => memo.follow(getHash, restore));

	$effect(() => {
		const nowIsTime = xIsTime;
		if (nowIsTime !== prevXIsTime) {
			prevXIsTime = nowIsTime;
			untrack(() => {
				p.args.binStart = 0;
				if (mounted) getBinnedData();
			});
		}
	});

	// Everything that changes the result must be in here: the memo survives a
	// remount, so an omission means an edit is ignored.
	let getHash = $derived(binnedDataHash(p.args));
	// Backed by the session-lifetime compute memo, so a view switch (which destroys
	// and rebuilds this component) does not recompute unchanged inputs.
	const memo = nodeMemo(p, 'tableprocess');

	// Single data effect — mirrors original pattern
	// Only recomputes when data or params change; does NOT create/remove columns
	$effect(() => {
		const dataHash = getHash;
		if (!mounted) return;
		if (dataHash !== memo.hash) {
			untrack(() => {
				previewStart = 1;
				[binnedData, p.args.valid] = binneddata(p.args);
			});
			memo.hash = dataHash;
		}
	});

	function onYSelectionChange() {
		if (syncYColumns()) getBinnedData();
	}

	// What the preview needs to centre a number-x bin: the bin size, or the sorted custom edges.
	let previewBinShape = $derived(
		p.args.binMode === 'cuts'
			? {
					cutsList: (p.args.cuts ?? [])
						.filter((/** @type {any} */ c) => !isInvalidValue(c))
						.map(Number)
						.sort((/** @type {number} */ a, /** @type {number} */ b) => a - b)
				}
			: { binWidth: p.args.binSize }
	);

	function getBinnedData() {
		previewStart = 1;
		[binnedData, p.args.valid] = binneddata(p.args);
		memo.hash = getHash;
	}

	// Own output column IDs — selecting any of these as an input creates a
	// self-referential compute loop (compute writes the column's
	// tableProcessGUId, which feeds back into getHash and refires the effect).
	let ownOutputIds = $derived.by(() => {
		const ids = [];
		for (const key of Object.keys(p.args.out)) {
			if (p.args.out[key] >= 0) ids.push(p.args.out[key]);
		}
		return ids;
	});

	// Exclude own output column IDs from the Y selector
	let yExcludeIds = $derived.by(() => {
		if (hideInputs) return [];
		return [p.args.xIN, ...ownOutputIds];
	});

	// Reconcile output columns when yIN changes externally (e.g. from parent in collected mode)
	$effect(() => {
		p.args.yIN; // read to track as reactive dependency
		if (!mounted) return;
		queueMicrotask(() => untrack(() => onYSelectionChange()));
	});

	onMount(() => {
		// Put the previous result back before anything else: the compute effect
		// skips when nothing changed, and this state died with the last instance.
		// Whether the cached result came back. The placeholder branch below must not
		// overwrite it: that placeholder is rebuilt from the baked output columns alone
		// and carries none of the derived stats, and since the memo already holds this
		// hash the compute effect will not fire to replace it — so the panel would stay
		// stat-less until an input changed.
		const restoredFromMemo = memo.has(getHash);
		if (restoredFromMemo) restore(memo.payload);
		if (!p.args.out) p.args.out = {};
		// Ensure X output column exists (created by TableProcess.svelte in standalone;
		// must be created here in collected mode)
		if ((p.args.out.binnedx == null || p.args.out.binnedx < 0) && p.parent) {
			const xCol = new Column({});
			xCol.name = 'binnedx_' + p.id;
			pushObj(xCol);
			p.parent.columnRefs = [xCol.id, ...p.parent.columnRefs];
			p.args.out.binnedx = xCol.id;
		}
		// Create output columns for any Y inputs that don't have them yet
		let needsCompute = initYColumns();

		if (needsCompute) {
			getBinnedData();
		} else if (!restoredFromMemo) {
			const xKey = p.args.out.binnedx;
			if (xKey >= 0 && core.rawData.has(xKey) && core.rawData.get(xKey).length > 0) {
				// Check if any input columns have been replaced since session was saved
				const inputsAreStale =
					(p.args.xIN >= 0 && (getColumnById(p.args.xIN)?.rawDataVersion ?? 0) > 0) ||
					(p.args.yIN ?? []).some((id) => (getColumnById(id)?.rawDataVersion ?? 0) > 0);
				if (!inputsAreStale) {
					const y_results = {};
					for (const yId of p.args.yIN ?? []) {
						const outKey = 'binnedy_' + yId;
						const yOutId = p.args.out[outKey];
						if (yOutId >= 0 && core.rawData.has(yOutId)) {
							y_results[yId] = core.rawData.get(yOutId);
						}
					}
					binnedData = { bins: core.rawData.get(xKey), y_results };
					p.args.valid = true;
				}
				// Note: memo.hash is NOT set here, so $effect will always fire after mount
				// and recompute from current inputs regardless of staleness
			}
		}
		mounted = true;
	});
</script>

<!-- Input Section -->
{#if !hideInputs}
	<div class="section-row">
		<div class="tableProcess-label"><span>Input</span></div>
		<div class="control-input-vertical">
			<ControlInput label="Time (x)" associate={false}>
				<ColumnSelector
					bind:value={p.args.xIN}
					onChange={getBinnedData}
					excludeColIds={ownOutputIds}
				/>
			</ControlInput>
			<ControlInput label="Values (y)" associate={false}>
				<ColumnSelector
					bind:value={p.args.yIN}
					excludeColIds={yExcludeIds}
					multiple={true}
					onChange={onYSelectionChange}
				/>
			</ControlInput>
		</div>
	</div>
{/if}

<!-- Bin Parameters -->
<div class="section-row">
	<div class="tableProcess-label"><span>Bin parameters</span></div>

	<div class="control-input-horizontal">
		<ControlInput label="Bin mode">
			<select
				bind:value={p.args.binMode}
				onchange={getBinnedData}
				disabled={xIsTime}
				title={xIsTime ? 'Custom edges not supported for time-typed X (v1)' : ''}
			>
				<option value="uniform">Uniform</option>
				<option value="cuts">Custom edges</option>
			</select>
		</ControlInput>
	</div>

	{#if p.args.binMode === 'cuts' && !xIsTime}
		<div class="control-input-horizontal">
			<ControlInput label="Cut edges (comma- or space-separated)">
				<input
					type="text"
					value={cutsText}
					oninput={handleCutsInput}
					placeholder="e.g. 0, 1, 2.5, 5, 10"
				/>
				<p class="cuts-summary">
					{#if p.args.cuts.length >= 2}
						{p.args.cuts.length} edges → {p.args.cuts.length - 1} bins
					{:else}
						Enter at least 2 distinct numeric edges
					{/if}
				</p>
			</ControlInput>
		</div>
		<div class="control-input-horizontal">
			<ControlInput label="Function">
				<select bind:value={p.args.aggFunction} onchange={getBinnedData}>
					<option value="count">Count</option>
					<option value="mean">Mean</option>
					<option value="median">Median</option>
					<option value="min">Min</option>
					<option value="max">Max</option>
					<option value="stddev">Std dev</option>
				</select>
			</ControlInput>
		</div>
	{:else}
		<div class="control-input-horizontal">
			<ControlInput label="Bin size (h)">
				<NumberWithUnits
					bind:value={p.args.binSize}
					onInput={getBinnedData}
					min="0.01"
					step="0.01"
				/>
			</ControlInput>
			{#if !xIsTime}
				<ControlInput label="Bin start (h)">
					<NumberWithUnits bind:value={p.args.binStart} onInput={getBinnedData} />
				</ControlInput>
			{/if}
		</div>
		{#if xIsTime}
			<!-- Its own row: a date and time with seconds does not fit half the panel, and the
			     field cut it to "05/04/20". -->
			<ControlInput label="Bin start ({binStartZone})" class="bin-start-time">
				<input
					type="datetime-local"
					step="1"
					value={binStartDatetimeStr}
					onchange={handleBinStartDatetime}
				/>
			</ControlInput>
		{/if}

		<p id="{uid}-diff-step">Different step size</p>
		<input
			type="checkbox"
			aria-labelledby="{uid}-diff-step"
			bind:checked={p.args.diffStep}
			onchange={() => {
				p.args.stepSize = p.args.diffStep ? p.args.binSize : null;
				getBinnedData();
			}}
		/>

		<div class="control-input-horizontal">
			{#if p.args.diffStep}
				<ControlInput label="Step size (h)">
					<NumberWithUnits
						bind:value={p.args.stepSize}
						onInput={getBinnedData}
						min="0.01"
						step="0.01"
					/>
				</ControlInput>
			{/if}
			<ControlInput label="Function">
				<select bind:value={p.args.aggFunction} onchange={getBinnedData}>
					<option value="count">Count</option>
					<option value="mean">Mean</option>
					<option value="median">Median</option>
					<option value="min">Min</option>
					<option value="max">Max</option>
					<option value="stddev">Std dev</option>
				</select>
			</ControlInput>
		</div>
	{/if}

	{#if dstNote}
		<p class="dst-note" data-testid="bin-dst-note">{dstNote}</p>
	{/if}
	{#if binnedData?.droppedCount > 0}
		<div class="data-warning">
			<p>
				⚠ {binnedData.droppedCount} value{binnedData.droppedCount === 1 ? '' : 's'} dropped (outside bin
				range)
			</p>
		</div>
	{/if}
</div>

<!-- Output / Preview -->
<details open>
	<summary class="section-details-summary">Output</summary>
	<div class="section-row">
		<div class="section-content">
			{#key binnedData}
				{#if p.args.valid && p.args.out.binnedx != -1}
					{@const xout = getColumnById(p.args.out.binnedx)}
					<div class="tableProcess-label"><span>Output</span></div>
					<div class="tp-outputs">
						<div class="tp-output-row">
							<span class="tp-output-label">{displayNameById(p.args.xIN, 'x')} (shared)</span>
							<ColumnComponent col={xout} />
						</div>
						{#each p.args.yIN ?? [] as yId (yId)}
							{@const outKey = 'binnedy_' + yId}
							{@const yOutId = p.args.out[outKey]}
							{#if yOutId >= 0}
								{@const yout = getColumnById(yOutId)}
								{#if yout}
									<div class="tp-output-row">
										<span class="tp-output-label">{displayNameById(Number(yId), yId)}</span>
										<ColumnComponent col={yout} />
									</div>
								{/if}
							{/if}
						{/each}
					</div>
				{:else if p.args.valid && binnedData?.bins?.length}
					{@const totalRows = binnedData.bins.length}
					{@const yIds = Object.keys(binnedData.y_results)}
					<p>
						Preview ({p.args.aggFunction}{p.args.diffStep
							? `, step=${effectiveStep(p.args)}`
							: ''}):
					</p>
					<Table
						headers={[
							'binned x (centre)',
							...yIds.map((id) => 'binned y (' + displayNameById(Number(id), id) + ')')
						]}
						data={[
							binnedData.bins.slice(previewStart - 1, previewStart + 5).map((x) => {
								if (xIsTime && xStartTime_ms != null) {
									const half = p.args.binSize / 2;
									const centerMs = xStartTime_ms + (x + half) * 3600000;
									return {
										raw: formatDateTime(centerMs, undefined, xIN_col),
										computed: `±${half.toFixed(2)}`,
										isTime: true
									};
								}
								// Half of the bin size, or with custom edges half of this bin's own width.
								const half = binHalfWidth(x, previewBinShape);
								return {
									raw: (x + half).toFixed(4),
									computed: `±${half.toFixed(2)}`,
									isTime: true
								};
							}),
							...yIds.map((id) =>
								binnedData.y_results[id]
									.slice(previewStart - 1, previewStart + 5)
									.map((y) => y.toFixed(4))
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
					<p>Select valid input columns and parameters to see preview.</p>
				{/if}
			{/key}
		</div>
	</div>
</details>

<style>
	:global(.bin-start-time) input {
		width: 100%;
		box-sizing: border-box;
	}
	.cuts-summary {
		font-size: 0.85em;
		color: var(--color-text-muted);
		margin: 0.2rem 0 0;
	}
	.dst-note {
		font-size: var(--font-xs);
		color: var(--color-text-muted);
		margin: var(--space-2) 0 0;
	}
	.data-warning {
		margin-top: 0.4rem;
		padding: 0.45rem 0.6rem;
		border-radius: 0.375rem;
		background: color-mix(in srgb, #f5c76a 18%, white);
		border: 1px solid color-mix(in srgb, #d89c1b 35%, white);
	}
	.data-warning p {
		margin: 0.15rem 0;
		font-size: 0.92em;
	}
</style>
