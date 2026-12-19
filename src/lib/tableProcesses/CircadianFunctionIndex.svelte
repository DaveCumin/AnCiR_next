<script module>
	import { columnNamer, displayNameById, displayNameOf } from '$lib/core/columnLabels.js';
	import {
		normalizeYInputs,
		migrateLegacyYIN,
		fillDefaults
	} from '$lib/tableProcesses/tpArgHelpers.js';
	import { writeOutputColumn } from '$lib/tableProcesses/outputColumns.js';
	// @ts-nocheck
	// Circadian Function Index (CFI): a single 0–1 summary of rest-activity
	// rhythm robustness, combining the nonparametric variables IS, IV and RA
	// (Ortiz-Tudela et al. 2010, PLoS Comput Biol 6(11):e1000996). Reuses
	// computeNPCRA — the exact IS/IV/RA the Nonparametric RA node reports — then
	// folds them with circadianFunctionIndex(). One CFI value per y input.
	import { computeNPCRA, missingEpochWarning, epochFinerWarning } from '$lib/utils/npcra.js';
	import { circadianFunctionIndex } from '$lib/utils/cosinorAddons.js';
	import {
		NEW_NODE_DAY_ARGS,
		validDaysRefusal,
		fewValidDaysWarning,
		daysDroppedNotice,
		allSeriesRefusedNotice,
		npcraRefuseBelowDays
	} from '$lib/utils/npcraDays.js';
	import { resolveNodeDayStart } from '$lib/tableProcesses/npcraDaySupport.js';
	import { binSeriesLeadOf } from '$lib/core/binColumn.js';

	const displayName = 'Circadian Function Index';

	// Scalar-metric ports (one value per y input, in yIN order): CFI plus the
	// raw IS/IV/RA components so users can inspect what drives it. Wire any port
	// into Compare groups / a boxplot to test across conditions.
	const defaults = new Map([
		['xIN', { val: -1 }],
		['yIN', { val: [] }],
		['epochHours', { val: 1 }],
		['period', { val: 24 }],
		['mWindow', { val: 10 }],
		['lWindow', { val: 5 }],
		// Full days only: cut the record to whole periods from the first sample before IS,
		// IV and RA, as the Nonparametric RA node does (utils/npcra.js, FULL DAYS), so the CFI
		// and the IS/IV/RA beside it rest on the same whole days. OFF here, so a saved session
		// that never stored it keeps the partial last day it was computed with; a NEW node
		// starts with it ON (newNodeArgs below). Decision 2026-11-01.
		['fullDays', { val: false }],
		// Day start and valid-day rule, as the Nonparametric RA node (utils/npcraDays.js): first
		// sample and no rule for a saved session (results as before); a NEW node starts at
		// midnight, 16 h, 7 days (newNodeArgs). Review 2026-12-02.
		['dayStart', { val: 'first' }],
		['dayStartTime', { val: '00:00' }],
		['minValidHours', { val: 0 }],
		['minValidDays', { val: 0 }],
		['out', { CFI: { val: -1 }, IS: { val: -1 }, IV: { val: -1 }, RA: { val: -1 } }],
		['valid', { val: false }],
		['forcollected', { val: true }],
		['collectedType', { val: 'circadianfunctionindex' }],
		['preProcesses', { val: [] }],
		['tableProcesses', { val: [] }]
	]);

	export const definition = {
		displayName,
		defaults,
		// A new node uses whole days only, as nparACT does by default; a loaded one keeps
		// what it stored (or OFF, the behaviour before the option existed).
		// ... and the day start and valid-day rule of utils/npcraDays.js NEW_NODE_DAY_ARGS.
		newNodeArgs: { fullDays: true, ...NEW_NODE_DAY_ARGS },
		func: circadianfunctionindex,
		columnIdFields: { scalar: ['xIN'], array: ['yIN'] },
		nodeSpec: {
			id: 'tableprocess.circadianfunctionindex',
			inputs: [
				{ name: 'xIN', kind: 'column', cardinality: 'one' },
				{ name: 'yIN', kind: 'column', cardinality: 'many' }
			],
			outputs: [
				{ name: 'CFI', kind: 'column', cardinality: 'one', metric: true },
				{ name: 'IS', kind: 'column', cardinality: 'one', metric: true },
				{ name: 'IV', kind: 'column', cardinality: 'one', metric: true },
				{ name: 'RA', kind: 'column', cardinality: 'one', metric: true }
			]
		}
	};

	// The metric out-keys that hold one value per y (see backfill in onMount).
	const METRIC_KEYS = ['CFI', 'IS', 'IV', 'RA'];

	// Resolve x + each y to aligned arrays, run computeNPCRA per y, derive CFI.
	// getColumnById is imported in the instance <script> below; it resolves in
	// this module block at runtime in the compiled output (same as NonparametricRA).
	export function evaluateCFI(argsIN) {
		const xCol = argsIN.xIN >= 0 ? getColumnById(argsIN.xIN) : null;
		const yINs = normalizeYInputs(argsIN.yIN);
		const opts = {
			epochHours: argsIN.epochHours ?? 1,
			period: argsIN.period ?? 24,
			mWindow: argsIN.mWindow ?? 10,
			lWindow: argsIN.lWindow ?? 5,
			fullDays: argsIN.fullDays === true,
			minValidHours: Number(argsIN.minValidHours) || 0,
			minValidDays: Number(argsIN.minValidDays) || 0
		};
		const t = xCol ? (xCol.type === 'time' ? xCol.hoursSinceStart : xCol.getData()) : null;
		// Where days start (null = the first sample): utils/npcraDays.js.
		const dayStart = resolveNodeDayStart(argsIN.dayStart, argsIN.dayStartTime, xCol, opts.period);
		opts.dayOrigin = dayStart.origin;
		// A series of bin centres starts at the start of its first bin (core/binColumn.js).
		opts.binLead = binSeriesLeadOf(xCol, t);

		const perY = {};
		const warnings = [];
		let anyValid = false;
		// One namer for every series label, built on first use: a namer indexes every column
		// owner in the session, so one per y made n y columns cost O(n^2).
		let namer = null;
		if (t && t.length) {
			for (const yId of yINs) {
				const yCol = yId >= 0 ? getColumnById(yId) : null;
				const y = yCol?.getData();
				if (!y || !y.length) continue;
				// minValidDays is a warning threshold: only fewer than 2 kept days are refused
				// (utils/npcraDays.js npcraRefuseBelowDays).
				const res = computeNPCRA(t, y, {
					...opts,
					minValidDays: npcraRefuseBelowDays(opts.minValidHours, opts.minValidDays)
				});
				if (!res) continue;
				const { CFI } = circadianFunctionIndex({ IS: res.IS, IV: res.IV, RA: res.RA });
				perY[yId] = {
					CFI,
					IS: res.IS,
					IV: res.IV,
					RA: res.RA,
					fullDaysKept: res.fullDaysKept,
					droppedEpochs: res.droppedEpochs,
					samplingInterval: res.samplingInterval,
					days: res.days,
					refused: res.refused
				};
				anyValid = true;
				// FIT-8, as NonparametricRA reports it: CFI folds the same IS and IV, so a
				// record with many empty epochs carries the same caveat.
				const name = displayNameOf(yCol, (namer ??= columnNamer())) || `column ${yId}`;
				const w = missingEpochWarning(
					name,
					res.missingEpochFraction,
					opts.epochHours,
					res.samplingInterval
				);
				if (w) warnings.push(w);
				// Fewer than 2 valid days: the results are blank (utils/npcraDays.js).
				const refusal = validDaysRefusal(name, res, opts);
				if (refusal) warnings.push(refusal);
				// Fewer valid days than recommended: computed, with a warning.
				const few = fewValidDaysWarning(name, res, opts);
				if (few) warnings.push(few);
				// Days left out of a computed result (partial, or under the valid-hours rule).
				const dropped = daysDroppedNotice(name, res, opts);
				if (dropped) warnings.push(dropped);
			}
		}
		// An epoch shorter than the sampling interval (same text as NonparametricRA). The
		// interval is the time column's, so it is the same for every series.
		const finer = epochFinerWarning(opts.epochHours, Object.values(perY)[0]?.samplingInterval);
		if (finer) warnings.unshift(finer);
		// Every series refused: one headline first, before each series' own reason.
		const allRefused = allSeriesRefusedNotice(Object.values(perY), opts);
		if (allRefused) warnings.unshift(allRefused);
		// Full days only on a record shorter than one period: there is no whole day to keep
		// (same text as NonparametricRA).
		if (opts.fullDays && Object.values(perY).some((r) => r.fullDaysKept === 0)) {
			warnings.push(
				opts.dayOrigin == null
					? `Full days only: the recording is shorter than one ${opts.period} h cycle, so there is no whole day to keep and every epoch is used.`
					: `Full days only: the recording holds no whole ${opts.period} h day from one day start to the next, so there is no whole day to keep and every epoch is used.`
			);
		}
		if (dayStart.warning) warnings.push(dayStart.warning);
		if (dayStart.dstNote) warnings.push(dayStart.dstNote);
		return { perY, yINs, anyValid, warnings, dayStart };
	}

	function writeCFIOutputs(argsIN, result) {
		const processHash = crypto.randomUUID();
		const { perY, yINs } = result;
		for (const key of METRIC_KEYS) {
			const arr = yINs.map((yId) => perY[yId]?.[key] ?? NaN);
			writeOutputColumn(argsIN.out[key], arr, { processHash });
		}
	}

	export async function circadianfunctionindex(argsIN) {
		const result = evaluateCFI(argsIN);
		if (result.anyValid && argsIN?.out?.CFI !== -1) {
			writeCFIOutputs(argsIN, result);
		}
		return [result, result.anyValid];
	}
</script>

<script>
	// @ts-nocheck
	import ColumnSelector from '$lib/components/inputs/ColumnSelector.svelte';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import NumberWithUnits from '$lib/components/inputs/NumberWithUnits.svelte';
	import StoreValueButton from '$lib/components/inputs/StoreValueButton.svelte';
	import { storedValueNames } from '$lib/core/storedValueNames.js';
	import { provideStoredValueOwner } from '$lib/core/storedValueClaims.js';
	import { getColumnById } from '$lib/core/Column.svelte';
	import { nodeMemo } from '$lib/core/computeMemo.js';
	import { syncMetricOutColumns } from '$lib/tableProcesses/metricOutputs.js';
	import { onMount, untrack } from 'svelte';
	import LoadingSpinner from '$lib/components/LoadingSpinner.svelte';
	import ErrorBox from '$lib/components/reusables/ErrorBox.svelte';
	import { createComputeRunner } from '$lib/core/asyncCompute.js';
	import { clearOutputColumns } from '$lib/tableProcesses/outputColumns.js';
	import { scrollFade } from '$lib/utils/scrollFade.js';
	import NpcraDaySettings from '$lib/components/inputs/NpcraDaySettings.svelte';
	import NpcraDaysReport from '$lib/components/reusables/NpcraDaysReport.svelte';
	import { npcraMethodLine, dayCounts, dayTableRows } from '$lib/utils/npcraDays.js';
	import { appConsts } from '$lib/core/core.svelte';
	import { useNodeResultTables } from '$lib/core/nodeResultTables.svelte.js';
	import {
		showNodeResultTable,
		saveStaticDataAsCSV
	} from '$lib/components/plotbits/helpers/save.svelte.js';
	import { timeOriginMs } from '$lib/utils/phaseReference.js';
	import { columnClock, clockCacheKey } from '$lib/core/columnTimeZone.js';

	let { p = $bindable(), hideInputs = false } = $props();
	// Every stored-value button here is one entry per node, however many copies of this
	// node are mounted (canvas + control panel): see storedValueClaims.js.
	provideStoredValueOwner('tp', () => p?.id);

	migrateLegacyYIN(p.args);
	// fillDefaults stores fullDays explicitly as false when a saved session never had it, so
	// it keeps the partial last day it was computed with.
	fillDefaults(p.args, defaults);

	let cfiData = $state();
	let mounted = $state(false);
	let calculating = $state(false);
	// The message of the last failed compute, shown with a Retry (ROB-11).
	let calcError = $state(null);

	let xIN_col = $derived.by(() => (p.args.xIN >= 0 ? getColumnById(p.args.xIN) : null));
	let getHash = $derived.by(() => {
		let out = '';
		out += xIN_col?.getDataHash;
		for (const yId of p.args.yIN ?? []) {
			const col = yId >= 0 ? getColumnById(yId) : null;
			out += col?.getDataHash ?? '';
		}
		out += p.args.epochHours;
		out += p.args.period;
		out += p.args.mWindow;
		out += p.args.lWindow;
		out += '|' + (p.args.fullDays === true);
		// A day start on the clock moves with the x column's clock zone, so it is an input then.
		out +=
			'|' +
			p.args.dayStart +
			'@' +
			p.args.dayStartTime +
			(p.args.dayStart && p.args.dayStart !== 'first' ? '@' + clockCacheKey(xIN_col) : '');
		out += '|' + p.args.minValidHours + '|' + p.args.minValidDays;
		return out;
	});
	// Backed by the session-lifetime compute memo, so a view switch (which destroys
	// and rebuilds this component) does not recompute unchanged inputs.
	const memo = nodeMemo(p, 'tableprocess');

	// Mirror the panel state into the memo so the next mount can restore it.
	// Guarded on undefined: a fresh instance that has not computed yet must not
	// wipe a cached result another instance is still showing.
	$effect(() => {
		if (cfiData !== undefined) memo.payload = cfiData;
	});
	function restore(cached) {
		cfiData = cached;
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
			memo.hash = getHash;
			p.args._fitHash = memo.hash;
			recalculate();
		}
	});

	// try/finally, error state, success-only memo commit: see core/asyncCompute.js.
	const runner = createComputeRunner({
		memo,
		// Published to the memo by the run itself, so a result still lands when this
		// instance is destroyed mid-compute (computeMemo.js).
		payload: () => cfiData,
		node: p,
		label: 'Circadian function index',
		setBusy: (v) => (calculating = v),
		setError: (m) => (calcError = m)
	});
	function recalculate() {
		runner.run(
			untrack(() => getHash),
			() => untrack(() => circadianfunctionindex(p.args)),
			([data, valid]) => {
				cfiData = data;
				// Surfaces on the canvas node too (CompactNode / TableProcessNode read tp.warnings).
				p.warnings = data?.warnings ?? [];
				p.args.valid = valid;
			},
			() => {
				cfiData = undefined;
				p.warnings = [];
				p.args.valid = false;
				clearOutputColumns(p.args.out);
			}
		);
	}

	let outIds = $derived.by(() => {
		const ids = [];
		for (const key of Object.keys(p.args.out)) {
			if (p.args.out[key] >= 0) ids.push(p.args.out[key]);
		}
		return ids;
	});
	let xExcludeIds = $derived([...(p.args.yIN ?? []), ...outIds]);
	let yExcludeIds = $derived([p.args.xIN, ...outIds]);

	onMount(() => {
		// Metric out-columns are auto-seeded by the TableProcess constructor for a
		// fresh node; syncMetricOutColumns backfills any missing ones (e.g. older
		// sessions) and is idempotent otherwise.
		syncMetricOutColumns(p, METRIC_KEYS, (k) => METRIC_KEYS.includes(k));
		// Put the previous result back rather than recomputing: cfiData lives only
		// in this component, so it was lost when the view switch destroyed the
		// last instance. The compute effect skips while the memo holds this hash.
		const restoredFromMemo = memo.has(getHash);
		if (restoredFromMemo) restore(memo.payload);
		const hasInputs = p.args.xIN >= 0 && (p.args.yIN ?? []).some((id) => id >= 0);
		if (hasInputs && !restoredFromMemo) recalculate();
		mounted = true;
	});

	let rows = $derived.by(() => {
		if (!cfiData?.perY) return [];
		const namer = columnNamer();
		return (p.args.yIN ?? [])
			.filter((yId) => cfiData.perY[yId])
			.map((yId) => ({
				yId,
				name: displayNameById(Number(yId), String(yId), namer),
				...cfiData.perY[yId]
			}));
	});
	// What the full-days cut left out, from the first series (all share the x column).
	let fullDaysNote = $derived.by(() => {
		if (!p.args.fullDays || !rows.length || cfiData?.dayStart?.origin != null) return '';
		const r = rows[0];
		if (!(r.fullDaysKept >= 1)) return '';
		const cycles = `${r.fullDaysKept} whole ${r.fullDaysKept === 1 ? 'cycle' : 'cycles'}`;
		if (!r.droppedEpochs) return `Full days only: ${cycles} used, nothing left out.`;
		const h = Number((r.droppedEpochs * (p.args.epochHours ?? 1)).toFixed(2));
		return `Full days only: ${cycles} used; the last ${h} h are left out.`;
	});
	const fmt = (v, dp = 3) => (Number.isFinite(v) ? v.toFixed(dp) : '—');
	// The ready-to-paste methods sentence (utils/npcraDays.js).
	let methodLine = $derived.by(() => {
		if (!rows.length) return '';
		return npcraMethodLine({
			kind: 'cfi',
			epochHours: p.args.epochHours ?? 1,
			period: p.args.period ?? 24,
			mWindow: p.args.mWindow ?? 10,
			lWindow: p.args.lWindow ?? 5,
			fullDays: p.args.fullDays === true,
			dayStartLabel: cfiData?.dayStart?.label,
			minValidHours: Number(p.args.minValidHours) || 0,
			minValidDays: Number(p.args.minValidDays) || 0,
			counts: rows.map((r) => {
				const c = dayCounts(r.days);
				return { kept: c.kept, considered: c.kept + c.hours, partial: c.partial };
			}),
			version: appConsts.version
		});
	});
	// One row per series and day: what "View days" and "Download days" show.
	function getDaysData() {
		const headers = ['column', 'day', 'start', 'hours', 'valid_hours', 'kept', 'reason'];
		const out = [];
		const ds = cfiData?.dayStart;
		for (const r of rows) {
			for (const d of dayTableRows(r.days, {
				originMs: xIN_col?.type === 'time' ? (ds?.originMs ?? timeOriginMs(xIN_col)) : null,
				clock: xIN_col?.type === 'time' ? (ds?.clock ?? columnClock(xIN_col)) : null,
				minValidHours: Number(p.args.minValidHours) || 0
			})) {
				out.push([r.name, d.day, d.start, d.hours, d.validHours, d.kept ? 'yes' : 'no', d.reason]);
			}
		}
		return { headers, rows: out };
	}
	useNodeResultTables(() => `tableprocess_${p.id}`, {
		days: {
			title: 'Circadian function index days',
			get: () => (rows.length ? getDaysData() : null)
		}
	});
</script>

<div class="control-input-vertical">
	{#if !hideInputs}
		<ControlInput label="Time (x)" associate={false}>
			<ColumnSelector bind:value={p.args.xIN} excludeColIds={xExcludeIds} />
		</ControlInput>
		<ControlInput label="Activity (y)" associate={false}>
			<ColumnSelector multiple bind:value={p.args.yIN} excludeColIds={yExcludeIds} />
		</ControlInput>
	{/if}

	<div class="control-input-horizontal">
		<ControlInput label="Epoch (h)">
			<NumberWithUnits bind:value={p.args.epochHours} min="0.001" step="0.25" />
		</ControlInput>
		<ControlInput label="Period (h)">
			<NumberWithUnits bind:value={p.args.period} min="0.1" step="1" />
		</ControlInput>
	</div>
	<div class="control-input-horizontal">
		<ControlInput label="M window (h)">
			<NumberWithUnits bind:value={p.args.mWindow} min="0.1" step="1" />
		</ControlInput>
		<ControlInput label="L window (h)">
			<NumberWithUnits bind:value={p.args.lWindow} min="0.1" step="1" />
		</ControlInput>
	</div>
	<div class="control-input-horizontal">
		<label
			class="control-input-checkbox"
			title="Cut the record to whole days (from the day start), as nparACT does"
		>
			<input type="checkbox" bind:checked={p.args.fullDays} />
			<span class="ci-label">Full days only</span>
		</label>
	</div>
	<NpcraDaySettings
		bind:dayStart={p.args.dayStart}
		bind:dayStartTime={p.args.dayStartTime}
		bind:minValidHours={p.args.minValidHours}
		bind:minValidDays={p.args.minValidDays}
		xIsTime={xIN_col?.type === 'time'}
	/>
</div>

{#if calculating}
	<LoadingSpinner />
{:else if calcError}
	<ErrorBox title="The analysis failed." message={calcError} onretry={recalculate} />
{:else if rows.length}
	<div class="cfi-results">
		<!-- Only the table scrolls sideways (with an edge fade); the notes below wrap. -->
		<div
			class="cfi-table scroll-fade-x"
			{@attach scrollFade({ label: 'Circadian function index results' })}
		>
			<table>
				<thead>
					<tr>
						<th>Series</th>
						<th>CFI</th>
						<th>IS</th>
						<th>IV</th>
						<th>RA</th>
					</tr>
				</thead>
				<tbody>
					{#each rows as r (r.yId)}
						<tr>
							<td>{r.name}</td>
							<td>
								{fmt(r.CFI)}
								<StoreValueButton
									label="CFI"
									getter={() => r.CFI}
									{...storedValueNames('CFI', r.yId)}
									source="CFI"
								/>
							</td>
							<td>{fmt(r.IS)}</td>
							<td>{fmt(r.IV)}</td>
							<td>{fmt(r.RA)}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
		{#if fullDaysNote}
			<p class="cfi-hint">{fullDaysNote}</p>
		{/if}
		{#each cfiData?.warnings ?? [] as w, wi (wi)}
			<p class="warn">{w}</p>
		{/each}
		<NpcraDaysReport
			series={rows.map((r) => ({ yId: r.yId, name: r.name, days: r.days }))}
			minValidHours={Number(p.args.minValidHours) || 0}
			{methodLine}
			onViewDays={() =>
				showNodeResultTable({
					sourceNodeId: `tableprocess_${p.id}`,
					resultKey: 'days',
					title: 'Circadian function index days',
					get: getDaysData
				})}
			onDownloadDays={() => {
				const { headers, rows: r } = getDaysData();
				saveStaticDataAsCSV('cfi_days', headers, r);
			}}
		/>
		<p class="cfi-hint">
			CFI (0–1) = mean of IS, the IV complement (2 − IV)/2, and RA, each clamped to [0,1]
			(Ortiz-Tudela et al. 2010). Higher = a more robust, well-consolidated rhythm.
		</p>
	</div>
{:else if mounted}
	<p class="cfi-hint">Select a time column and one or more activity columns.</p>
{/if}

<style>
	/* Matches NonparametricRA / ChiSquared / Rayleigh so a warning reads the same wherever it appears. */
	.warn {
		font-size: var(--font-xs);
		color: var(--color-warning-text);
		background: var(--color-warning-bg);
		border-radius: var(--radius-sm);
		padding: var(--space-1) var(--space-2);
		margin: var(--space-1) 0 0;
	}
	/* The panel's .control-component aligns its children to flex-start, so without a width
	   the results shrink-wrapped to the nowrap table and ran past the panel's clip edge,
	   cutting the table, the full-days note, the warnings and the citation. Bounded to the
	   panel, only the table scrolls. */
	.cfi-results {
		margin-top: var(--space-2, 0.5rem);
		width: 100%;
		min-width: 0;
	}
	/* 8 px under the table whether a note or a warning comes first (their own top margins
	   are smaller and collapse into this one). */
	.cfi-table {
		overflow-x: auto;
		margin-bottom: var(--space-4);
	}
	.cfi-results table {
		border-collapse: collapse;
		font-size: 0.8rem;
		width: 100%;
	}
	.cfi-results th,
	.cfi-results td {
		border: 1px solid var(--color-lightness-90);
		padding: 0.2rem 0.4rem;
		text-align: right;
		white-space: nowrap;
	}
	.cfi-results th:first-child,
	.cfi-results td:first-child {
		text-align: left;
	}
	.cfi-hint {
		font-size: var(--font-sm);
		opacity: 0.7;
		margin-top: var(--space-2, 0.5rem);
		line-height: 1.35;
	}
</style>
