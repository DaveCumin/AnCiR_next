<script module>
	import { normalizeYInputs, migrateLegacyYIN } from '$lib/tableProcesses/tpArgHelpers.js';
	import { writeOutputColumn } from '$lib/tableProcesses/outputColumns.js';
	// @ts-nocheck
	// Average daily profile: fold each activity series onto a single period and
	// report the per-phase-bin mean (± SEM). The "average day" view. Shares the
	// fold used inside NonparametricRA, exposed as a standalone node so it can be
	// run without a full NPCRA pass and its profile wired into plots/comparisons.
	import { nodeMemo } from '$lib/core/computeMemo.js';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import NumberWithUnits from '$lib/components/inputs/NumberWithUnits.svelte';
	import { averageDailyProfile, firstValidTime } from '$lib/utils/averageProfile.js';
	import { binSeriesLead } from '$lib/core/binColumn.js';
	import { relabelFoldedProfile, PHASE_REFERENCE_START } from '$lib/utils/phaseReference.js';
	import { resolveNodePhaseReference } from '$lib/tableProcesses/phaseReferenceSupport.js';
	import { withNewPhaseReference } from '$lib/tableProcesses/phaseReferenceAuto.svelte.js';
	import { clockCacheKey } from '$lib/core/columnTimeZone.js';

	const displayName = 'Average Profile';

	// Outputs: a shared X (bin centres) + one profile column per Y (avgprof_<id>)
	// + one SEM column per Y (avgprofsem_<id>).
	const defaults = new Map([
		['xIN', { val: -1 }],
		['yIN', { val: [] }],
		['period', { val: 24 }],
		['nBins', { val: 24 }],
		// What the profile's time axis means: 'start' = hours after the first sample
		// (the default, and what saved sessions report), 'clock' = hours after local
		// midnight in the x column's clock zone, wrapped to the period. Only relabels and
		// reorders the bins; no value changes. Review FIT-9.
		['phaseReference', { val: PHASE_REFERENCE_START }],
		[
			'out',
			{
				avgprofx: { val: -1 }
			}
		],
		['valid', { val: false }],
		['forcollected', { val: true }],
		['collectedType', { val: 'averageprofile' }],
		['preProcesses', { val: [] }],
		['tableProcesses', { val: [] }]
	]);

	export const definition = {
		displayName,
		defaults,
		// A new node's phase reference follows its x: clock time on a time column
		// (phaseReferenceAuto.svelte.js). A loaded node keeps what it stored.
		newNodeArgs: withNewPhaseReference(),
		func: averageProfile,
		columnIdFields: { scalar: ['xIN'], array: ['yIN'] },
		xOutKey: 'avgprofx',
		yOutKeyPrefix: 'avgprof_',
		nodeSpec: {
			id: 'tableprocess.averageprofile',
			inputs: [
				{ name: 'xIN', kind: 'column', cardinality: 'one' },
				{ name: 'yIN', kind: 'column', cardinality: 'many' }
			],
			outputs: [
				{ name: 'avgprofx', kind: 'column', cardinality: 'one' },
				{ name: 'avgprof_*', kind: 'column', cardinality: 'many', dynamicPrefix: 'avgprof_' },
				{ name: 'avgprofsem_*', kind: 'column', cardinality: 'many', dynamicPrefix: 'avgprofsem_' }
			]
		}
	};

	// Resolve x + each y to aligned numeric arrays, then fold each y.
	// Returns { perY: { [yId]: {profile, sem, n, nSamples} }, binCentres, anyValid, yINs }.
	// n is DAYS per bin (the SEM is across days, FIT-12); nSamples the rows per bin.
	export function evaluateAverageProfile(argsIN) {
		const xCol = argsIN.xIN >= 0 ? getColumnById(argsIN.xIN) : null;
		const yINs = normalizeYInputs(argsIN.yIN);
		const opts = {
			period: argsIN.period ?? 24,
			nBins: argsIN.nBins ?? 24
		};
		const t = xCol ? (xCol.type === 'time' ? xCol.hoursSinceStart : xCol.getData()) : null;

		const perY = {};
		let binCentres = null;
		let anyValid = false;
		// Clock time (FIT-9): each bin time is hours after the fold origin (t0, the record's
		// first time), so clock time adds t0 plus the origin's clock hour, wraps to the period
		// and reorders the bins (profile, SEM and counts together).
		const phaseRef = resolveNodePhaseReference(argsIN, xCol);
		if (t && t.length) {
			// One fold origin for every series: the start of the record, the first (earliest)
			// valid time of the x column, the baseline "h after start" means everywhere
			// (utils/phaseReference.js). The node writes ONE x column of bin times, so a series
			// folded from its own (later) first sample was rotated against it (study 47,
			// 2026-12-03), and folding from the earliest series' first sample made a series'
			// profile change with the OTHER series wired beside it (guard.multi-input-independence).
			const ys = yINs.map((yId) => (yId >= 0 ? getColumnById(yId)?.getData() : null));
			// (A series of bin centres starts at the start of its first bin: core/binColumn.js.)
			const firstT = firstValidTime(t, t);
			const origin = firstT - binSeriesLead(xCol, firstT);
			for (let i = 0; i < yINs.length; i++) {
				const yId = yINs[i];
				const y = ys[i];
				if (!y || !y.length) continue;
				const res = averageDailyProfile(t, y, {
					...opts,
					...(Number.isFinite(origin) ? { origin } : {})
				});
				if (res && res.binCentres.length) {
					if (phaseRef.clock && Number.isFinite(res.t0)) {
						const ref = { clock: true, offsetHours: phaseRef.offsetHours + res.t0 };
						const r = relabelFoldedProfile(
							res.binCentres,
							[res.profile, res.sem, res.n, res.nSamples],
							ref,
							opts.period
						);
						res.binCentres = r.binTimes;
						[res.profile, res.sem, res.n, res.nSamples] = r.series;
					}
					perY[yId] = res;
					if (!binCentres) binCentres = res.binCentres;
					if (res.n.some((c) => c > 0)) anyValid = true;
				}
			}
		}
		return {
			perY,
			binCentres,
			anyValid,
			yINs,
			phaseRef,
			warnings: phaseRef.warning ? [phaseRef.warning] : []
		};
	}

	// Write the shared bin-centre X + per-Y profile + per-Y SEM columns.
	function writeAverageProfileOutputs(argsIN, result) {
		const processHash = crypto.randomUUID();
		const { perY, binCentres, yINs } = result;

		if (binCentres) {
			writeOutputColumn(argsIN.out.avgprofx, binCentres, { processHash });
		}
		for (const yId of yINs) {
			const res = perY[yId];
			if (!res) continue;
			const yOUT = argsIN.out['avgprof_' + yId];
			if (yOUT != null && yOUT !== -1) writeOutputColumn(yOUT, res.profile, { processHash });
			const semOUT = argsIN.out['avgprofsem_' + yId];
			if (semOUT != null && semOUT !== -1) writeOutputColumn(semOUT, res.sem, { processHash });
		}
	}

	export function averageProfile(argsIN) {
		const result = evaluateAverageProfile(argsIN);
		if (result.anyValid && argsIN?.out?.avgprofx !== -1) {
			writeAverageProfileOutputs(argsIN, result);
		}
		return [result, result.anyValid];
	}
</script>

<script>
	// @ts-nocheck
	import { scrollFade } from '$lib/utils/scrollFade.js';
	import ColumnSelector from '$lib/components/inputs/ColumnSelector.svelte';
	import { Column, getColumnById } from '$lib/core/Column.svelte';
	import { displayNameById } from '$lib/core/columnLabels.js';
	import { pushObj } from '$lib/core/core.svelte.js';
	import { useMultiYTP } from '$lib/tableProcesses/useMultiYTP.svelte.js';
	import { onMount, untrack } from 'svelte';
	import LoadingSpinner from '$lib/components/LoadingSpinner.svelte';
	import ErrorBox from '$lib/components/reusables/ErrorBox.svelte';
	import { createComputeRunner } from '$lib/core/asyncCompute.js';
	import { clearOutputColumns } from '$lib/tableProcesses/outputColumns.js';
	import PhaseReferenceSelect from '$lib/components/inputs/PhaseReferenceSelect.svelte';
	import { usePhaseReferenceAuto } from '$lib/tableProcesses/phaseReferenceAuto.svelte.js';

	let { p = $bindable(), hideInputs = false } = $props();

	// Backward compat: single yIN → array.
	migrateLegacyYIN(p.args);
	if (p.args.period === undefined) p.args.period = 24;
	if (p.args.nBins === undefined) p.args.nBins = 24;

	let profData = $state();
	let mounted = $state(false);
	let calculating = $state(false);
	// The message of the last failed compute, shown with a Retry (ROB-11).
	let calcError = $state(null);

	// Two per-Y output families: the profile (avgprof_) and its SEM (avgprofsem_).
	// The TableProcess constructor auto-seeds the avgprof_ family from
	// yOutKeyPrefix; the SEM family is managed entirely here.
	const profileY = useMultiYTP(p, 'avgprof_', 'avgprof_');
	const semY = useMultiYTP(p, 'avgprofsem_', 'avgprofsem_');

	function syncOutputs() {
		let changed = profileY.syncYColumns();
		if (semY.syncYColumns()) changed = true;
		return changed;
	}

	let xIN_col = $derived.by(() => (p.args.xIN >= 0 ? getColumnById(p.args.xIN) : null));
	// A new node reports clock time on a time x until the user picks a reference.
	usePhaseReferenceAuto(p, () => xIN_col);
	let getHash = $derived.by(() => {
		let out = '';
		out += xIN_col?.getDataHash;
		for (const yId of p.args.yIN ?? []) {
			const col = yId >= 0 ? getColumnById(yId) : null;
			out += col?.getDataHash ?? '';
		}
		out += p.args.period;
		out += p.args.nBins;
		// Clock-time phases move with the x column's clock zone, so it is an input then.
		out +=
			'|' +
			p.args.phaseReference +
			(p.args.phaseReference === 'clock' ? '@' + clockCacheKey(xIN_col) : '');
		return out;
	});
	// Backed by the session-lifetime compute memo, so a view switch (which destroys
	// and rebuilds this component) does not recompute unchanged inputs.
	const memo = nodeMemo(p, 'tableprocess');

	// Mirror the panel state into the memo so the next mount can restore it.
	// Guarded on undefined: a fresh instance that has not computed yet must not
	// wipe a cached result another instance is still showing.
	$effect(() => {
		if (profData !== undefined) memo.payload = profData;
	});
	function restore(cached) {
		profData = cached;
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

	// Reconcile per-Y output columns when yIN changes — deferred out of the effect
	// so `new Column()` runs with no active reaction (Svelte derived_inert).
	$effect(() => {
		p.args.yIN;
		if (!mounted) return;
		queueMicrotask(() =>
			untrack(() => {
				if (syncOutputs()) recalculate();
			})
		);
	});

	// try/finally, error state, success-only memo commit: see core/asyncCompute.js.
	const runner = createComputeRunner({
		memo,
		// Published to the memo by the run itself, so a result still lands when this
		// instance is destroyed mid-compute (computeMemo.js).
		payload: () => profData,
		node: p,
		label: 'Average profile',
		setBusy: (v) => (calculating = v),
		setError: (m) => (calcError = m)
	});
	function recalculate() {
		runner.run(
			untrack(() => getHash),
			() => untrack(() => averageProfile(p.args)),
			([data, valid]) => {
				profData = data;
				p.args.valid = valid;
				p.warnings = data?.warnings ?? [];
			},
			() => {
				profData = undefined;
				p.args.valid = false;
				p.warnings = [];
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
		let needsCompute = false;
		if (p.args.out.avgprofx == null || p.args.out.avgprofx < 0) {
			if (p.parent) {
				const xCol = new Column({});
				xCol.name = 'avgprofx_' + p.id;
				pushObj(xCol);
				p.parent.columnRefs = [xCol.id, ...p.parent.columnRefs];
				p.args.out.avgprofx = xCol.id;
				needsCompute = true;
			}
		}
		if (profileY.initYColumns()) needsCompute = true;
		if (semY.initYColumns()) needsCompute = true;
		// Put the previous result back rather than recomputing: profData lives only
		// in this component, so it was lost when the view switch destroyed the
		// last instance. The compute effect skips while the memo holds this hash.
		const restoredFromMemo = memo.has(getHash);
		if (restoredFromMemo) restore(memo.payload);
		const hasInputs = p.args.xIN >= 0 && (p.args.yIN ?? []).some((id) => id >= 0);
		if (needsCompute || (hasInputs && !restoredFromMemo)) recalculate();
		mounted = true;
	});

	// Per-Y summary rows for the results table.
	let rows = $derived.by(() => {
		if (!profData?.perY) return [];
		return (p.args.yIN ?? [])
			.filter((yId) => profData.perY[yId])
			.map((yId) => {
				const res = profData.perY[yId];
				const nTotal = res.nSamples.reduce((a, b) => a + b, 0);
				const filled = res.n.filter((c) => c > 0).length;
				// Days per filled bin: the n behind each bin's SEM (FIT-12).
				const dayCounts = res.n.filter((c) => c > 0);
				const dMin = dayCounts.length ? Math.min(...dayCounts) : 0;
				const dMax = dayCounts.length ? Math.max(...dayCounts) : 0;
				return {
					yId,
					name: displayNameById(Number(yId), String(yId)),
					nTotal,
					days: dMin === dMax ? String(dMax) : `${dMin} to ${dMax}`,
					filled,
					nBins: res.profile.length
				};
			});
	});
</script>

<div class="control-input-vertical">
	{#if !hideInputs}
		<ControlInput label="Time (x)" associate={false}>
			<ColumnSelector bind:value={p.args.xIN} excludeColIds={xExcludeIds} />
		</ControlInput>
		<ControlInput label="Values (y)" associate={false}>
			<ColumnSelector multiple bind:value={p.args.yIN} excludeColIds={yExcludeIds} />
		</ControlInput>
	{/if}

	<div class="control-input-horizontal">
		<ControlInput label="Period (h)">
			<NumberWithUnits bind:value={p.args.period} min="0.1" step="1" />
		</ControlInput>
		<ControlInput label="Bins">
			<NumberWithUnits bind:value={p.args.nBins} min="1" step="1" />
		</ControlInput>
	</div>
	<div class="control-input-horizontal">
		<PhaseReferenceSelect
			bind:value={p.args.phaseReference}
			owner={p}
			xIsTime={xIN_col?.type === 'time'}
			xCol={xIN_col}
			numericOrigin="the first sample"
		/>
	</div>
</div>

{#if calculating}
	<LoadingSpinner />
{:else if calcError}
	<ErrorBox title="The analysis failed." message={calcError} onretry={recalculate} />
{:else if rows.length}
	<div class="avgprof-results">
		<!-- Only the table scrolls sideways (with an edge fade); the notes below wrap. -->
		<div
			class="avgprof-table scroll-fade-x"
			{@attach scrollFade({ label: 'Average profile table' })}
		>
			<table>
				<thead>
					<tr>
						<th>Series</th>
						<th>Points</th>
						<th title="Days contributing to each bin: the n of its SEM">Days per bin</th>
						<th>Bins filled</th>
					</tr>
				</thead>
				<tbody>
					{#each rows as r (r.yId)}
						<tr>
							<td>{r.name}</td>
							<td>{r.nTotal}</td>
							<td>{r.days}</td>
							<td>{r.filled} / {r.nBins}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
		{#each profData?.warnings ?? [] as w, wi (wi)}
			<p class="warn">{w}</p>
		{/each}
		<p class="avgprof-hint">
			Each series is folded onto one period and averaged per phase bin; bin times are {profData
				?.phaseRef?.clock
				? 'clock time of day'
				: 'hours after the first sample'}. Each day's samples in a bin are averaged first, so the
			profile is the mean of the day means and the SEM output is the error across days (n = days).
			Wire <em>avgprofx</em> vs a profile output into a plot for the average-day waveform.
		</p>
	</div>
{:else if mounted}
	<p class="avgprof-hint">Select a time column and one or more value columns.</p>
{/if}

<style>
	/* Matches ChiSquared / Rayleigh / NPCRA. */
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
	   cutting the warnings and explanation. Bounded to the panel, only the table scrolls. */
	.avgprof-results {
		margin-top: var(--space-2, 0.5rem);
		width: 100%;
		min-width: 0;
	}
	/* 8 px under the table whether a note or a warning comes first (their own top margins
	   are smaller and collapse into this one). */
	.avgprof-table {
		overflow-x: auto;
		margin-bottom: var(--space-4);
	}
	.avgprof-results table {
		border-collapse: collapse;
		font-size: 0.8rem;
		width: 100%;
	}
	.avgprof-results th,
	.avgprof-results td {
		border: 1px solid var(--color-lightness-90);
		padding: 0.2rem 0.4rem;
		text-align: right;
		white-space: nowrap;
	}
	.avgprof-results th:first-child,
	.avgprof-results td:first-child {
		text-align: left;
	}
	.avgprof-hint {
		font-size: var(--font-sm);
		opacity: 0.7;
		margin-top: var(--space-2, 0.5rem);
		line-height: 1.35;
	}
</style>
