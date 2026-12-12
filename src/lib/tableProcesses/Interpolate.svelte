<script module>
	import { normalizeYInputs, migrateLegacyYIN } from '$lib/tableProcesses/tpArgHelpers.js';
	import { writeOutputColumn } from '$lib/tableProcesses/outputColumns.js';
	import { core } from '$lib/core/core.svelte';
	import { nodeMemo } from '$lib/core/computeMemo.js';
	import { timeOriginMs } from '$lib/utils/phaseReference.js';
	import {
		min as arrayMin,
		max as arrayMax
	} from '$lib/components/plotbits/helpers/wrangleData.js';
	import {
		interpolate,
		knownPoints,
		makeGrid,
		isFiniteNum,
		gridTooLargeWarning
	} from '$lib/utils/interpolate.js';
	import { isInvalidValue } from '$lib/utils/stats.js';

	const displayName = 'Interpolate';
	const defaults = new Map([
		['xIN', { val: -1 }],
		['yIN', { val: [] }],
		['mode', { val: 'fill' }], // 'fill' (keep original x, fill gaps) | 'resample' (new grid)
		['method', { val: 'linear' }], // 'linear' | 'nearest' | 'spline'
		['step', { val: 1 }], // resample grid spacing (x units; hours when x is time)
		['start', { val: null }], // resample grid start (null = min of data)
		['end', { val: null }], // resample grid end (null = max of data)
		['out', { interpx: { val: -1 } }],
		['valid', { val: false }],
		['forcollected', { val: true }],
		['collectedType', { val: 'interpolate' }]
	]);

	export const definition = {
		displayName,
		defaults,
		func: interpolatedata,
		columnIdFields: { scalar: ['xIN'], array: ['yIN'] },
		xOutKey: 'interpx',
		yOutKeyPrefix: 'interpy_',
		nodeSpec: {
			id: 'tableprocess.interpolate',
			inputs: [
				{ name: 'xIN', kind: 'column', cardinality: 'one' },
				{ name: 'yIN', kind: 'column', cardinality: 'many' }
			],
			outputs: [
				{ name: 'interpx', kind: 'column', cardinality: 'one' },
				{ name: 'interpy_*', kind: 'column', cardinality: 'many', dynamicPrefix: 'interpy_' }
			]
		}
	};

	/**
	 * Empty every output column (the x grid and each interpolated y). Stamped with a fresh
	 * process hash: rawData.set alone does not change a column's getDataHash, so without it
	 * getData() kept returning its cached (old) grid and the refusal never reached the plots.
	 */
	function clearOutputs(out, yINs) {
		const ids = [out?.interpx, ...yINs.map((y) => out?.['interpy_' + y])];
		const processHash = crypto.randomUUID();
		for (const id of ids) {
			if (id == null || id === -1) continue;
			const col = getColumnById(id);
			if (col) writeOutputColumn(id, [], { type: col.type, processHash });
		}
	}

	/**
	 * Interpolate each Y over X. Two modes:
	 *  - 'fill': keep the original X points, fill missing/NaN Y by interpolating
	 *    over the finite neighbours (output length = input length).
	 *  - 'resample': build an evenly-spaced X grid (step, optional start/end) and
	 *    interpolate Y onto it.
	 * Returns [{ x, y_results, mode }, valid].
	 */
	export function interpolatedata(argsIN) {
		const xIN = argsIN.xIN;
		const yINs = normalizeYInputs(argsIN.yIN);
		const mode = argsIN.mode === 'resample' ? 'resample' : 'fill';
		const method = ['linear', 'nearest', 'spline'].includes(argsIN.method)
			? argsIN.method
			: 'linear';
		const xOUT = argsIN.out?.interpx;

		const empty = () => ({ x: [], y_results: {}, mode });
		if (xIN == undefined || xIN === -1 || yINs.length === 0) return [empty(), false];

		const xInCol = getColumnById(xIN);
		if (!xInCol) return [empty(), false];

		const isTime = xInCol.type === 'time';
		// Interpolation happens in numeric units: hours-since-start for a time X,
		// otherwise the raw values. The OUTPUT x is converted back for display.
		const xForInterp = isTime ? xInCol.hoursSinceStart : xInCol.getData();
		const xRaw = xInCol.getData();
		// The baseline hoursSinceStart measures from (utils/phaseReference.js timeOriginMs).
		const baseline = isTime ? (timeOriginMs(xInCol) ?? 0) : 0;

		// Query points (in xForInterp units) + the display-x that pairs with them.
		let queryX; // numeric grid used for interpolation
		let outXDisplay; // what the interpx column stores (ms for time, else numeric)
		if (mode === 'resample') {
			const finite = xForInterp.filter(isFiniteNum);
			if (finite.length === 0) return [empty(), false];
			const start = isFiniteNum(argsIN.start) ? argsIN.start : (arrayMin(finite) ?? 0);
			const end = isFiniteNum(argsIN.end) ? argsIN.end : (arrayMax(finite) ?? 0);
			const step = Number(argsIN.step);
			const tooLarge = gridTooLargeWarning(start, end, step, isTime ? ' h' : '');
			if (tooLarge) {
				// Say why there is no output, and clear any earlier result so the outputs do
				// not keep a grid that no longer matches the settings.
				clearOutputs(argsIN.out, yINs);
				return [{ ...empty(), warnings: [tooLarge] }, false];
			}
			queryX = makeGrid(start, end, step);
			if (queryX.length === 0) return [empty(), false];
			outXDisplay = isTime ? queryX.map((h) => baseline + h * 3600000) : queryX.slice();
		} else {
			// fill: keep every original row so the result lines up 1:1 with input X.
			queryX = xForInterp;
			outXDisplay = xRaw.slice();
		}

		const result = { x: outXDisplay, y_results: {}, mode };
		let anyValid = false;
		for (const yId of yINs) {
			if (yId == null || yId === -1) continue;
			const yCol = getColumnById(yId);
			if (!yCol) continue;
			// Need at least one finite (x,y) pair to interpolate from.
			const { xs } = knownPoints(xForInterp, yCol.getData());
			if (xs.length === 0) continue;
			const yData = yCol.getData();
			const vals = interpolate(xForInterp, yData, queryX, method);
			if (mode === 'fill') {
				// A row whose y is present but whose x is missing keeps its own y: it cannot be
				// placed on the x axis (nor used as a known point), but it is not missing data.
				// Same rule as the Python port (tp_interpolate).
				for (let i = 0; i < vals.length; i++) {
					if (isInvalidValue(queryX[i]) && i < yData.length && !isInvalidValue(yData[i])) {
						vals[i] = Number(yData[i]);
					}
				}
			}
			result.y_results[yId] = vals;
			anyValid = true;
		}

		if (anyValid && xOUT != null && xOUT !== -1) {
			const processHash = crypto.randomUUID();
			// outXDisplay is already ms-converted for time inputs, so write it as-is
			// (not via writeXOutput, which would re-convert) and stamp originTime_ms.
			if (
				writeOutputColumn(xOUT, outXDisplay, {
					type: isTime ? 'time' : 'number',
					timeFormat: isTime ? null : undefined,
					processHash
				})
			) {
				getColumnById(xOUT).originTime_ms = isTime ? baseline : null;
			}
			for (const yId of yINs) {
				const yOUT = argsIN.out['interpy_' + yId];
				if (yOUT != null && yOUT !== -1 && result.y_results[yId]) {
					writeOutputColumn(yOUT, result.y_results[yId], { processHash });
				}
			}
		}

		return [result, anyValid];
	}
</script>

<script>
	// @ts-nocheck
	import ColumnSelector from '$lib/components/inputs/ColumnSelector.svelte';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import NumberWithUnits from '$lib/components/inputs/NumberWithUnits.svelte';
	import ColumnComponent from '$lib/core/Column.svelte';
	import { getColumnById } from '$lib/core/Column.svelte';
	import { displayNameById } from '$lib/core/columnLabels.js';
	import { useMultiYTP } from '$lib/tableProcesses/useMultiYTP.svelte.js';
	import { formatDateTime } from '$lib/utils/time/displayTime.js';
	import { onMount, untrack } from 'svelte';

	let { p = $bindable(), hideInputs = false } = $props();

	// Backward compat: single yIN → array.
	migrateLegacyYIN(p.args);

	let result = $state();
	let previewStart = $state(1);
	let mounted = $state(false);

	const { syncYColumns, initYColumns } = useMultiYTP(p, 'interpy_', 'interp_');

	let xIN_col = $derived.by(() => (p.args.xIN >= 0 ? getColumnById(p.args.xIN) : null));

	let getHash = $derived.by(() => {
		let h = '';
		h += xIN_col?.getDataHash ?? '';
		for (const yId of p.args.yIN ?? []) {
			h += (yId >= 0 ? getColumnById(yId)?.getDataHash : '') ?? '';
		}
		h += '|' + p.args.mode + '|' + p.args.method;
		h += '|' + p.args.step + '|' + p.args.start + '|' + p.args.end;
		return h;
	});
	// Backed by the session-lifetime compute memo, so a view switch (which destroys
	// and rebuilds this component) does not recompute unchanged inputs.
	const memo = nodeMemo(p, 'tableprocess');

	// Mirror the panel state into the memo so the next mount can restore it.
	// Guarded on undefined: a fresh instance that has not computed yet must not
	// wipe a cached result another instance is still showing.
	$effect(() => {
		if (result !== undefined) memo.payload = result;
	});
	function restore(cached) {
		result = cached;
		p.warnings = cached?.warnings ?? [];
	}
	// Every mounted instance follows the shared result: with the node expanded on
	// the canvas AND selected in the control panel there are two, and only the
	// first to run the compute effect claims the hash and computes (see
	// computeMemo.js).
	$effect(() => memo.follow(getHash, restore));

	$effect(() => {
		const dataHash = getHash;
		if (!mounted) return;
		if (dataHash !== memo.hash) {
			untrack(() => {
				previewStart = 1;
				[result, p.args.valid] = interpolatedata(p.args);
				p.warnings = result?.warnings ?? [];
			});
			memo.hash = dataHash;
		}
	});

	function recompute() {
		previewStart = 1;
		[result, p.args.valid] = interpolatedata(p.args);
		p.warnings = result?.warnings ?? [];
		memo.hash = getHash;
	}

	function onYSelectionChange() {
		if (syncYColumns()) recompute();
	}

	let ownOutputIds = $derived.by(() =>
		Object.values(p.args.out ?? {}).filter((v) => typeof v === 'number' && v >= 0)
	);
	let yExcludeIds = $derived.by(() => (hideInputs ? [] : [p.args.xIN, ...ownOutputIds]));

	$effect(() => {
		p.args.yIN; // track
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
		const needsCompute = initYColumns();
		if (needsCompute) {
			recompute();
		} else if (!restoredFromMemo) {
			// Reload existing results from rawData if present.
			const xKey = p.args.out.interpx;
			if (xKey >= 0 && core.rawData.has(xKey) && core.rawData.get(xKey).length > 0) {
				const y_results = {};
				for (const yId of p.args.yIN ?? []) {
					const yOutId = p.args.out['interpy_' + yId];
					if (yOutId >= 0 && core.rawData.has(yOutId)) y_results[yId] = core.rawData.get(yOutId);
				}
				result = { x: core.rawData.get(xKey), y_results, mode: p.args.mode };
				p.args.valid = true;
			}
		}
		mounted = true;
	});

	const isTimeX = $derived(xIN_col?.type === 'time');
	function fmt(v, isX) {
		if (v == null || (typeof v === 'number' && !Number.isFinite(v))) return '—';
		if (isX && isTimeX) return formatDateTime(v, undefined, xIN_col);
		const n = Number(v);
		return Number.isFinite(n) ? (Math.round(n * 1000) / 1000).toString() : String(v);
	}

	// Preview table (first rows of interpx + each interpy).
	let previewRows = $derived.by(() => {
		if (!result?.x?.length) return { headers: [], rows: [] };
		const yIds = Object.keys(result.y_results ?? {});
		const headers = ['x', ...yIds.map((id) => displayNameById(Number(id), id))];
		const rows = [];
		for (let i = previewStart - 1; i < Math.min(previewStart - 1 + 8, result.x.length); i++) {
			rows.push([
				fmt(result.x[i], true),
				...yIds.map((id) => fmt(result.y_results[id]?.[i], false))
			]);
		}
		return { headers, rows };
	});
</script>

{#if !hideInputs}
	<div class="section-row">
		<div class="tableProcess-label"><span>Input</span></div>
		<div class="control-input-vertical">
			<ControlInput label="Time (x)" associate={false}>
				<ColumnSelector bind:value={p.args.xIN} />
			</ControlInput>
			<ControlInput label="Values (y)" associate={false}>
				<ColumnSelector bind:value={p.args.yIN} excludeColIds={yExcludeIds} multiple={true} />
			</ControlInput>
		</div>
	</div>
{/if}

<div class="section-row">
	<div class="control-input-vertical">
		<ControlInput label="Mode">
			<select bind:value={p.args.mode} onchange={recompute}>
				<option value="fill">Fill gaps (keep times)</option>
				<option value="resample">Resample (new grid)</option>
			</select>
		</ControlInput>

		<ControlInput label="Method">
			<select bind:value={p.args.method} onchange={recompute}>
				<option value="linear">Linear</option>
				<option value="nearest">Nearest</option>
				<option value="spline">Cubic spline</option>
			</select>
		</ControlInput>

		{#if p.args.mode === 'resample'}
			<div class="control-input-horizontal">
				<ControlInput label="Step">
					<NumberWithUnits step="0.1" bind:value={p.args.step} onInput={recompute} />
				</ControlInput>
			</div>
			<p class="hint">
				Grid spans the data range (min→max of X). Step is in X units{xIN_col?.type === 'time'
					? ' (h)'
					: ''}.
			</p>
		{/if}
		{#each result?.warnings ?? [] as w, wi (wi)}
			<p class="warn">{w}</p>
		{/each}
	</div>
</div>

<div class="div-line"></div>

{#if p.args.valid && result?.x?.length && previewRows.headers.length}
	<div class="section-row">
		<div class="tableProcess-label"><span>Preview ({result.mode})</span></div>
		<table class="interp-preview">
			<thead>
				<tr
					>{#each previewRows.headers as h, i (i)}<th>{h}</th>{/each}</tr
				>
			</thead>
			<tbody>
				{#each previewRows.rows as row, r (r)}
					<tr
						>{#each row as cell, c (c)}<td>{cell}</td>{/each}</tr
					>
				{/each}
			</tbody>
		</table>
	</div>
{/if}

<!-- Output columns (interpx + each interpy) -->
<div class="section-row">
	<div class="tableProcess-label"><span>Output</span></div>
	<div class="control-input-vertical">
		{#if p.args.out?.interpx >= 0}
			{@const xcol = getColumnById(p.args.out.interpx)}
			{#if xcol}<ColumnComponent col={xcol} />{/if}
		{/if}
		{#each p.args.yIN ?? [] as yId (yId)}
			{@const outId = p.args.out?.['interpy_' + yId]}
			{#if outId >= 0}
				{@const ycol = getColumnById(outId)}
				{#if ycol}<ColumnComponent col={ycol} />{/if}
			{/if}
		{/each}
	</div>
</div>

<style>
	.hint {
		font-size: var(--font-sm);
		color: var(--color-text-muted);
		margin: var(--space-1) 0 0;
	}
	.warn {
		font-size: var(--font-xs);
		color: var(--color-warning-text);
		background: var(--color-warning-bg);
		border-radius: var(--radius-sm);
		padding: var(--space-1) var(--space-2);
		margin: var(--space-1) 0 0;
	}
	.interp-preview {
		border-collapse: collapse;
		font-size: var(--font-sm);
	}
	.interp-preview th,
	.interp-preview td {
		border: 1px solid var(--color-lightness-90);
		padding: 1px 6px;
		text-align: right;
		white-space: nowrap;
	}
</style>
