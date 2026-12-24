<script module>
	import { normalizeYInputs, migrateLegacyYIN } from '$lib/tableProcesses/tpArgHelpers.js';
	import { writeOutputColumn, writeXOutput } from '$lib/tableProcesses/outputColumns.js';
	import { writeResidual, spawnResidualPlot } from '$lib/tableProcesses/residualSupport.js';
	import { core, appConsts } from '$lib/core/core.svelte';
	import { nodeMemo } from '$lib/core/computeMemo.js';
	import { validPairs } from '$lib/utils/validPairs.js';
	import { isInvalidValue } from '$lib/utils/stats.js';
	import { timeOriginMs } from '$lib/utils/phaseReference.js';
	import { savitzkyWindowUsed, MOVING_ALIGNS } from '$lib/utils/smoothing.js';
	import NumberWithUnits from '$lib/components/inputs/NumberWithUnits.svelte';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import AttributeSelect from '$lib/components/inputs/AttributeSelect.svelte';
	import {
		createTaskLimiter,
		seriesTasks,
		isSuperseded,
		stopIfSuperseded
	} from '$lib/workers/pooledTasks.js';
	import { shouldUseWorkers } from '$lib/workers/workerGate.js';
	// Side-effect: registers 'smoothing.apply' on the main thread so sync fallback works.
	import { smoothingApply } from '$lib/utils/smoothing.worker-task.js';

	const displayName = 'Smooth Data';
	const defaults = new Map([
		['xIN', { val: -1 }],
		['yIN', { val: [] }],
		['smootherType', { val: 'whittaker' }],
		['whittakerLambda', { val: 100 }],
		['whittakerOrder', { val: 2 }],
		['savitzkyWindowSize', { val: 5 }],
		['savitzkyPolyOrder', { val: 2 }],
		['loessBandwidth', { val: 0.3 }],
		['movingAvgWindowSize', { val: 5 }],
		['movingAvgType', { val: 'simple' }],
		// Where the window sits (smoothing.js movingAverage, ALIGN); a saved node without one
		// was centred.
		['movingAvgAlign', { val: 'centred' }],
		['out', { smoothedx: { val: -1 } }],
		['valid', { val: false }],
		['forcollected', { val: true }],
		['collectedType', { val: 'smooth' }],
		['preProcesses', { val: [] }],
		['tableProcesses', { val: [] }]
	]);

	export const definition = {
		displayName,
		defaults,
		func: smootheddata,
		columnIdFields: { scalar: ['xIN'], array: ['yIN'] },
		xOutKey: 'smoothedx',
		yOutKeyPrefix: 'smoothedy_',
		nodeSpec: {
			id: 'tableprocess.smootheddata',
			inputs: [
				{ name: 'xIN', kind: 'column', cardinality: 'one' },
				{ name: 'yIN', kind: 'column', cardinality: 'many' }
			],
			outputs: [
				{ name: 'smoothedx', kind: 'column', cardinality: 'one' },
				{ name: 'smoothedy_*', kind: 'column', cardinality: 'many', dynamicPrefix: 'smoothedy_' },
				{ name: 'resid_*', kind: 'column', cardinality: 'many', dynamicPrefix: 'resid_' }
			]
		}
	};
	/**
	 * @param {object} argsIN  the node args
	 * @param {{isStale?: () => boolean}} [ctx]  from the compute runner: true once this run's
	 *   result is no longer wanted, so its remaining worker tasks are not sent
	 */
	export async function smootheddata(argsIN, ctx = {}) {
		const xIN = argsIN.xIN;
		// Backward compat: accept single number or array
		const yINs = normalizeYInputs(argsIN.yIN);
		const smootherType = argsIN.smootherType;
		const xOUT = argsIN.out.smoothedx;

		if (xIN == undefined || xIN == -1 || yINs.length === 0) {
			return [{ x_out: [], y_results: {} }, false];
		}

		const xInCol = getColumnById(xIN);
		if (!xInCol) return [{ x_out: [], y_results: {} }, false];

		const xData = xInCol.type === 'time' ? xInCol.hoursSinceStart : xInCol.getData();
		const isTimeInput = xInCol.type === 'time';
		// The minimum valid time: the baseline hoursSinceStart measures from (STAT-19).
		// getData()[0] was null after a filter and wrong for unsorted data.
		const originTime_ms = isTimeInput ? timeOriginMs(xInCol) : null;

		const result = { x_out: [], y_results: {}, originTime_ms, warnings: [] };
		// A Savitzky-Golay window is centred, so an even window grows by one point. Say so: the
		// result used one point more than the window asked for (guard.window-width, 2026-12-03).
		if (smootherType === 'savitzky') {
			const asked = Number(argsIN.savitzkyWindowSize ?? 5);
			const used = savitzkyWindowUsed(asked);
			if (used !== asked)
				result.warnings.push(
					`A Savitzky-Golay window must be odd: the window of ${asked} points used ${used}.`
				);
		}
		// ONE x output for every series: the rows where x is valid, in x order (a stable sort,
		// as each series' own). Each smoothed curve is written on it, null on the rows its y is
		// missing. The x output used to be the first series' own rows, so a y with missing
		// values wrote a curve shorter than smoothedx (as Cosinor's was, 2026-11-09), and a
		// first series with gaps cut the others' rows.
		const gridRows = [];
		for (let i = 0; i < (xData ?? []).length; i++) if (!isInvalidValue(xData[i])) gridRows.push(i);
		gridRows.sort((a, b) => Number(xData[a]) - Number(xData[b])); // Number-ok: valid rows only
		result.x_out = gridRows.map((i) => Number(xData[i])); // Number-ok: valid rows only
		/** A series' values (one per valid row, in grid order) spread onto the shared grid. */
		const onGrid = (indices, values) => {
			const at = new Map(indices.map((row, k) => [row, values[k]]));
			return gridRows.map((row) => (at.has(row) ? at.get(row) : null));
		};
		// Retained raw y per column on the shared grid (null where missing) — for residuals.
		const rawByY = {};
		let anyValid = false;

		// Pass 1: every series' sorted rows (reads only), so the series long enough for a
		// worker can all be sent to the pool before any result is awaited (at most one per
		// worker in flight, workers/pooledTasks.js).
		const limiter = createTaskLimiter({ isStale: ctx.isStale });
		const series = [];
		for (const yId of yINs) {
			if (yId == null || yId === -1) continue;
			const yCol = getColumnById(yId);
			if (!yCol) continue;
			const yData = yCol.getData();

			// Missing rows are dropped by the house rule and the rest converted with Number().
			// `d.y != null && !isNaN(d.y)` let ' ' and '' through (as 0) and kept numeric strings as
			// strings, which the moving average then concatenated (ROB-8).
			const { indices, tt, yy } = validPairs(xData, yData);
			const filteredData = tt.map((x, i) => ({ x: Number(x), y: Number(yy[i]), row: indices[i] }));

			if (filteredData.length < 3) continue;

			filteredData.sort((a, b) => a.x - b.x);
			const rows = filteredData.map((d) => d.row);
			const xVals = filteredData.map((d) => d.x);
			const yVals = filteredData.map((d) => d.y);

			const options = {
				whittakerLambda: argsIN.whittakerLambda,
				whittakerOrder: argsIN.whittakerOrder,
				savitzkyWindowSize: argsIN.savitzkyWindowSize,
				savitzkyPolyOrder: argsIN.savitzkyPolyOrder,
				loessBandwidth: argsIN.loessBandwidth,
				movingAvgWindowSize: argsIN.movingAvgWindowSize,
				movingAvgType: argsIN.movingAvgType,
				movingAvgAlign: argsIN.movingAvgAlign ?? 'centred'
			};

			const payload = {
				xs: [xVals],
				ys: [yVals],
				smootherType,
				options
			};
			series.push({
				yId,
				rows,
				yVals,
				payload,
				pooled: shouldUseWorkers({ inputLen: yVals.length })
			});
		}
		const fits = seriesTasks(
			series.map((s) => (s.pooled ? () => limiter.run('smoothing.apply', s.payload) : null))
		);

		// Pass 2: the series in order, each taking its own result by index.
		for (let si = 0; si < series.length; si++) {
			const { yId, rows, yVals, payload, pooled } = series[si];
			let smoothedY;
			try {
				const { results } = pooled ? await fits.take(si) : smoothingApply(payload);
				smoothedY = results[0];
				if (!smoothedY) continue;
			} catch (error) {
				// A superseded run stops here: it is not this series failing.
				if (isSuperseded(error)) throw error;
				console.warn('Smoothing failed for column', yId, ':', error);
				continue;
			}

			result.y_results[yId] = onGrid(rows, smoothedY);
			rawByY[yId] = onGrid(rows, yVals);
			anyValid = true;
		}
		stopIfSuperseded(ctx); // no await from here to the writes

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

		if (anyValid && xOUT != -1) {
			const processHash = crypto.randomUUID();
			writeXOutput(xOUT, result.x_out, {
				originTime_ms: isTimeInput ? originTime_ms : null,
				processHash
			});

			for (const yId of yINs) {
				const yOUT = argsIN.out['smoothedy_' + yId];
				if (yOUT != null && yOUT !== -1 && result.y_results[yId]) {
					writeOutputColumn(yOUT, result.y_results[yId], { processHash });
				}

				// Residual = raw − smoothed at each retained point (the high-frequency component
				// smoothing removed). Aligned to x_out (the smoothed x output), not the raw input.
				const residId = argsIN.out['resid_' + yId];
				if (residId != null && residId !== -1 && result.y_results[yId] && rawByY[yId]) {
					writeResidual(residId, result.y_results[yId], rawByY[yId], result.x_out, processHash);
				}
			}
		}

		return [result, anyValid];
	}
</script>

<script>
	// @ts-nocheck
	import ColumnSelector from '$lib/components/inputs/ColumnSelector.svelte';
	import ColumnComponent from '$lib/core/Column.svelte';
	import Table from '$lib/components/plotbits/Table.svelte';
	import { Column, getColumnById } from '$lib/core/Column.svelte';
	import { displayNameById } from '$lib/core/columnLabels.js';
	import { pushObj } from '$lib/core/core.svelte.js';
	import { useMultiYTP } from '$lib/tableProcesses/useMultiYTP.svelte.js';
	import { onMount, untrack } from 'svelte';
	import ErrorBox from '$lib/components/reusables/ErrorBox.svelte';
	import { createComputeRunner } from '$lib/core/asyncCompute.js';
	import { clearOutputColumns } from '$lib/tableProcesses/outputColumns.js';
	import { formatTimeFromUNIX } from '$lib/utils/time/TimeUtils.js';

	let { p = $bindable(), hideInputs = false } = $props();

	// Backward compat: convert legacy single yIN to array
	migrateLegacyYIN(p.args);
	// A session saved before the Window setting was centred (the select would show blank).
	if (p.args.movingAvgAlign === undefined) p.args.movingAvgAlign = 'centred';

	let smoothedResult = $state();
	let mounted = $state(false);
	let previewStart = $state(1);

	const { syncYColumns, initYColumns } = useMultiYTP(p, 'smoothedy_', 'smooth_');
	const { syncYColumns: syncResidColumns, initYColumns: initResidColumns } = useMultiYTP(
		p,
		'resid_',
		'resid_'
	);

	// Residual diagnostic: scatter raw − smoothed against the smoothed x output for this Y.
	function plotResiduals(yId, yName) {
		spawnResidualPlot(p, {
			xId: p.args.out?.smoothedx,
			residId: p.args.out?.['resid_' + yId],
			label: yName
		});
	}

	// Reactivity
	let xIN_col = $derived.by(() => (p.args.xIN >= 0 ? getColumnById(p.args.xIN) : null));
	let xIsTime = $derived(xIN_col?.type === 'time');

	// Build a hash that tracks input data + all selected Y columns + smoother params
	let getHash = $derived.by(() => {
		let out = '';
		out += xIN_col?.getDataHash;
		for (const yId of p.args.yIN ?? []) {
			const col = yId >= 0 ? getColumnById(yId) : null;
			out += col?.getDataHash ?? '';
		}
		out += p.args.smootherType;
		out += p.args.whittakerLambda;
		out += p.args.whittakerOrder;
		out += p.args.savitzkyWindowSize;
		out += p.args.savitzkyPolyOrder;
		out += p.args.loessBandwidth;
		out += p.args.movingAvgWindowSize;
		out += p.args.movingAvgType;
		// Only when not centred, so a saved node keeps its memo key.
		if ((p.args.movingAvgAlign ?? 'centred') !== 'centred') out += p.args.movingAvgAlign;
		return out;
	});
	// Backed by the session-lifetime compute memo, so a view switch (which destroys
	// and rebuilds this component) does not recompute unchanged inputs.
	const memo = nodeMemo(p, 'tableprocess');
	// The message of the last failed compute, shown with a Retry (ROB-11).
	let calcError = $state(null);

	// Mirror the panel state into the memo so the next mount can restore it.
	// Guarded on undefined: a fresh instance that has not computed yet must not
	// wipe a cached result another instance is still showing.
	$effect(() => {
		if (smoothedResult !== undefined) memo.payload = smoothedResult;
	});
	function restore(cached) {
		smoothedResult = cached;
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
			memo.hash = dataHash; // read before untrack so it's tracked
			untrack(() => getSmoothedData());
		}
	});

	function onYSelectionChange() {
		if (syncYColumns() | syncResidColumns()) getSmoothedData();
	}

	// try/finally, error state, success-only memo commit: see core/asyncCompute.js.
	const runner = createComputeRunner({
		memo,
		// Published to the memo by the run itself, so a result still lands when this
		// instance is destroyed mid-compute (computeMemo.js).
		payload: () => smoothedResult,
		node: p,
		label: 'Smoothing',
		setError: (m) => (calcError = m)
	});
	function getSmoothedData() {
		previewStart = 1;
		runner.run(
			untrack(() => getHash),
			(ctx) => untrack(() => smootheddata(p.args, ctx)),
			([data, valid]) => {
				smoothedResult = data;
				p.args.valid = valid;
				p.warnings = data?.warnings ?? [];
			},
			() => {
				smoothedResult = undefined;
				p.args.valid = false;
				p.warnings = [];
				clearOutputColumns(p.args.out);
			}
		);
	}

	// Exclude own output column IDs from the Y selector
	let yExcludeIds = $derived.by(() => {
		if (hideInputs) return [];
		const ids = [p.args.xIN];
		if (p.args.out.smoothedx >= 0) ids.push(p.args.out.smoothedx);
		for (const key of Object.keys(p.args.out)) {
			if ((key.startsWith('smoothedy_') || key.startsWith('resid_')) && p.args.out[key] >= 0) {
				ids.push(p.args.out[key]);
			}
		}
		return ids;
	});

	// Reconcile output columns when yIN changes externally (e.g. from parent in collected mode)
	$effect(() => {
		void p.args.yIN; // dependency read: re-reconcile when the Y selection changes
		if (!mounted) return;
		queueMicrotask(() => untrack(() => onYSelectionChange()));
	});

	onMount(() => {
		// Put the previous result back before anything else: the compute effect
		// skips when nothing changed, and this state died with the last instance.
		// Whether the cached result came back. The placeholder branch below must not
		// overwrite it: that placeholder holds only the baked output columns, and since
		// the memo already holds this hash the compute effect will not fire to replace it.
		const restoredFromMemo = memo.has(getHash);
		if (restoredFromMemo) restore(memo.payload);
		if (!p.args.out) p.args.out = {};
		// Ensure X output column exists
		if ((p.args.out.smoothedx == null || p.args.out.smoothedx < 0) && p.parent) {
			const xCol = new Column({});
			xCol.name = 'smoothedx_' + p.id;
			pushObj(xCol);
			p.parent.columnRefs = [xCol.id, ...p.parent.columnRefs];
			p.args.out.smoothedx = xCol.id;
		}
		const needsCompute = [initYColumns(), initResidColumns()].some(Boolean);

		if (needsCompute) {
			getSmoothedData();
		} else if (!restoredFromMemo) {
			const xKey = p.args.out.smoothedx;
			if (xKey >= 0 && core.rawData.has(xKey) && core.rawData.get(xKey).length > 0) {
				const y_results = {};
				for (const yId of p.args.yIN ?? []) {
					const outKey = 'smoothedy_' + yId;
					const yOutId = p.args.out[outKey];
					if (yOutId >= 0 && core.rawData.has(yOutId)) {
						y_results[yId] = core.rawData.get(yOutId);
					}
				}
				smoothedResult = { x_out: core.rawData.get(xKey), y_results };
				p.args.valid = true;
				// The saved outputs only fill the panel until the compute effect runs; they are
				// never trusted as current (the file may predate a fix, or the inputs), so the memo
				// hash is not pinned here and the node recomputes from its inputs once mounted.
			}
		}
		mounted = true;
	});
</script>

<!-- Input Section -->
{#if !hideInputs}
	<div class="section-row">
		<div class="tableProcess-label">
			<span>Input</span>
		</div>

		<div class="control-input-vertical">
			<ControlInput label="Time (x)" associate={false}>
				<ColumnSelector bind:value={p.args.xIN} onChange={() => getSmoothedData()} /> <br />
			</ControlInput>
			<div class="control-input-vertical">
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
	</div>
{/if}

<div class="section-row">
	<div class="tableProcess-label">
		<span>Smooth parameters</span>
	</div>

	<div class="control-input-horizontal">
		<ControlInput label="Type">
			<AttributeSelect
				bind:value={p.args.smootherType}
				options={['whittaker', 'moving', 'savitzky', 'loess']}
				optionsDisplay={['Whittaker', 'Moving average', 'Savitzky-Golay', 'LOESS']}
				onChange={() => getSmoothedData()}
			/>
		</ControlInput>
	</div>

	<!-- Type-specific parameters -->
	{#if p.args.smootherType === 'whittaker'}
		<div class="control-input-horizontal">
			<ControlInput label="Lambda (smoothing)">
				<NumberWithUnits
					step="10"
					min={1}
					bind:value={p.args.whittakerLambda}
					onInput={() => getSmoothedData()}
				/>
			</ControlInput>
			<ControlInput label="Order">
				<NumberWithUnits
					step="1"
					min={1}
					bind:value={p.args.whittakerOrder}
					onInput={() => getSmoothedData()}
				/>
			</ControlInput>
		</div>
	{:else if p.args.smootherType === 'savitzky'}
		<div class="control-input-horizontal">
			<ControlInput label="Window size">
				<NumberWithUnits
					step="2"
					min={3}
					bind:value={p.args.savitzkyWindowSize}
					onInput={() => getSmoothedData()}
				/>
			</ControlInput>
			<ControlInput label="Polynomial order">
				<NumberWithUnits
					step="1"
					min={1}
					bind:value={p.args.savitzkyPolyOrder}
					onInput={() => getSmoothedData()}
				/>
			</ControlInput>
		</div>
	{:else if p.args.smootherType === 'loess'}
		<div class="control-input-horizontal">
			<ControlInput label="Bandwidth">
				<NumberWithUnits
					step="0.01"
					min={0.00001}
					max={1.0}
					bind:value={p.args.loessBandwidth}
					onInput={() => getSmoothedData()}
				/>
			</ControlInput>
		</div>
	{:else if p.args.smootherType === 'moving'}
		<div class="control-input-horizontal">
			<ControlInput label="Window size">
				<NumberWithUnits
					step="1"
					min={3}
					bind:value={p.args.movingAvgWindowSize}
					onInput={() => getSmoothedData()}
				/>
			</ControlInput>
			<ControlInput label="Type">
				<AttributeSelect
					bind:value={p.args.movingAvgType}
					options={['simple', 'weighted', 'exponential']}
					optionsDisplay={['Simple', 'Weighted', 'Exponential']}
					onChange={() => getSmoothedData()}
				/>
			</ControlInput>
		</div>
		<!-- Its own row: three selects side by side are unreadable at the narrowest panel. -->
		<ControlInput label="Window">
			<AttributeSelect
				bind:value={p.args.movingAvgAlign}
				options={MOVING_ALIGNS}
				optionsDisplay={['Centred', 'Trailing', 'Forward-reverse']}
				onChange={() => getSmoothedData()}
			/>
		</ControlInput>
		<p class="tp-hint" data-testid="moving-average-hint">
			{#if (p.args.movingAvgAlign ?? 'centred') === 'trailing'}
				Averages the sample and the ones before it (window size in all), so it lags the signal by
				about half the window.
			{:else if p.args.movingAvgAlign === 'forward-reverse'}
				The trailing average run forward, then in reverse, so the lags cancel (zero phase). With
				Simple, a triangle twice the window wide (window 3: 1, 2, 3, 2, 1).
			{:else}
				Averages exactly the window's number of samples, centred. An even window has one more sample
				after the centre than before (as R's filter with sides = 2).
			{/if}
			At the ends of the record the window averages the samples there.
			{#if p.args.movingAvgType === 'weighted'}
				Weighted gives a sample the window size minus its distance (centred window 5: 3, 4, 5, 4,
				3): not a triangle.
			{/if}
		</p>
	{/if}
</div>

{#each smoothedResult?.warnings ?? [] as w, wi (wi)}
	<p class="warn" data-testid="smoothing-warning">{w}</p>
{/each}
{#if calcError}
	<ErrorBox title="The smoothing failed." message={calcError} onretry={getSmoothedData} />
{/if}
{#key smoothedResult}
	{#if p.args.valid && p.args.out.smoothedx != -1}
		{@const xout = getColumnById(p.args.out.smoothedx)}
		<details open>
			<summary class="section-details-summary">Output</summary>
			<div class="section-row">
				<div class="tp-outputs">
					<div class="tp-output-row">
						<span class="tp-output-label">{displayNameById(p.args.xIN, 'x')} (shared)</span>
						<ColumnComponent col={xout} />
					</div>
					{#each p.args.yIN ?? [] as yId (yId)}
						{@const outKey = 'smoothedy_' + yId}
						{@const yOutId = p.args.out[outKey]}
						{#if yOutId >= 0}
							{@const yout = getColumnById(yOutId)}
							{#if yout}
								<div class="tp-output-row">
									<span class="tp-output-label">{displayNameById(Number(yId), yId)}</span>
									<ColumnComponent col={yout} />
									{#if p.args.out?.['resid_' + yId] >= 0}
										<button
											class="resid-btn"
											onclick={() => plotResiduals(yId, displayNameById(Number(yId), yId))}
											title="Scatter the residuals (raw − smoothed) against x to see what smoothing removed"
											>Plot residuals</button
										>
									{/if}
								</div>
							{/if}
						{/if}
					{/each}
				</div>
			</div>
		</details>
	{:else if p.args.valid}
		{@const totalRows = smoothedResult.x_out.length}
		{@const xSlice = smoothedResult.x_out.slice(previewStart - 1, previewStart + 5)}
		{@const yIds = Object.keys(smoothedResult.y_results)}
		<p>Preview:</p>
		<Table
			headers={[
				'smoothed x',
				...yIds.map((id) => 'smoothed y (' + displayNameById(Number(id), id) + ')')
			]}
			data={[
				xIsTime
					? xSlice.map((v) => ({
							isTime: true,
							raw: formatTimeFromUNIX(smoothedResult.originTime_ms + v * 3600000, xIN_col),
							computed: v.toFixed(2)
						}))
					: xSlice.map((x) => x.toFixed(2)),
				...yIds.map((id) =>
					smoothedResult.y_results[id]
						.slice(previewStart - 1, previewStart + 5)
						.map((x) => x.toFixed(2))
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
		<p>Need to have valid inputs to create columns.</p>
	{/if}
{/key}

<style>
	/* Matches AverageProfile / ChiSquared. */
	.warn {
		font-size: var(--font-xs);
		color: var(--color-warning-text);
		background: var(--color-warning-bg);
		border-radius: var(--radius-sm);
		padding: var(--space-1) var(--space-2);
		margin: var(--space-1) 0 0;
	}
	.tp-hint {
		font-size: var(--font-size-small, 0.8rem);
		color: var(--color-text-muted);
		margin: var(--space-2) 0;
	}
	.resid-btn {
		font: inherit;
		font-size: var(--font-2xs);
		padding: var(--space-1) var(--space-2);
		margin-left: var(--space-2);
		border: 1px solid var(--color-lightness-85);
		border-radius: var(--radius-sm);
		background: var(--color-lightness-99);
		color: var(--color-lightness-25);
		cursor: pointer;
	}
	.resid-btn:hover {
		border-color: var(--color-accent);
		background: var(--color-hover);
	}
</style>
