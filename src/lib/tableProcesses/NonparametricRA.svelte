<script module>
	import { columnNamer, displayNameById } from '$lib/core/columnLabels.js';
	import { scrollFade } from '$lib/utils/scrollFade.js';
	import { normalizeYInputs, migrateLegacyYIN } from '$lib/tableProcesses/tpArgHelpers.js';
	import { writeOutputColumn } from '$lib/tableProcesses/outputColumns.js';
	// @ts-nocheck
	// Nonparametric Circadian Rhythm Analysis (NPCRA): IS, IV, RA, M10, L5 and
	// their onsets, computed on activity folded onto an average 24 h profile.
	// Robust to the highly non-sinusoidal rest-activity rhythm where cosinor is
	// insensitive (Van Someren et al. 1999, Chronobiol Int 16(4):505-518).
	import { nodeMemo } from '$lib/core/computeMemo.js';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import NumberWithUnits from '$lib/components/inputs/NumberWithUnits.svelte';
	import { computeNPCRA, missingEpochWarning, epochFinerWarning } from '$lib/utils/npcra.js';
	import {
		applyPhaseReference,
		relabelFoldedProfile,
		PHASE_REFERENCE_START
	} from '$lib/utils/phaseReference.js';
	import { resolveNodePhaseReference } from '$lib/tableProcesses/phaseReferenceSupport.js';
	import { withNewPhaseReference } from '$lib/tableProcesses/phaseReferenceAuto.svelte.js';
	import { clockCacheKey } from '$lib/core/columnTimeZone.js';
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

	const displayName = 'Nonparametric RA';

	// Scalar-metric ports (one value per y input) + the average-day profile curve
	// (npcrax shared X, npcray_<id> per Y) — same "stored values as ports" pattern
	// as Cosinor, so IS/IV/RA wire straight into Compare groups / Boxplot.
	const defaults = new Map([
		['xIN', { val: -1 }],
		['yIN', { val: [] }],
		['epochHours', { val: 1 }],
		['period', { val: 24 }],
		['mWindow', { val: 10 }],
		['lWindow', { val: 5 }],
		// Full days only: cut the record to whole periods from the first sample before IS,
		// IV, RA, M10 and L5, as nparACT's fulldays = TRUE (utils/npcra.js, FULL DAYS). OFF
		// here, so a saved session that never stored it keeps the partial last day it was
		// computed with; a NEW node starts with it ON (newNodeArgs below). Decision 2026-11-01.
		['fullDays', { val: false }],
		// What hour 0 means for M10onset / L5onset and the average-day time axis:
		// 'start' = hours after the first sample (the default, and what saved sessions
		// report), 'clock' = hours after local midnight in the x column's clock zone, wrapped
		// to the period. Only relabels: IS, IV, RA, M10 and L5 never change. Review FIT-9.
		['phaseReference', { val: PHASE_REFERENCE_START }],
		// Where a day starts (utils/npcraDays.js): 'first' sample (what saved sessions computed),
		// 'midnight', 'noon' or 'clock' (dayStartTime, "hh:mm"); and the valid-day rule: days with
		// fewer than minValidHours of data are left out; fewer than minValidDays kept days give a
		// warning (a recommendation threshold, results still computed) and fewer than 2 leave the
		// results blank (0 = off; npcraRefuseBelowDays). Saved sessions: first sample, no rule, results as
		// before; a NEW node starts at midnight, 16 h, 7 days (newNodeArgs). Review 2026-12-02.
		['dayStart', { val: 'first' }],
		['dayStartTime', { val: '00:00' }],
		['minValidHours', { val: 0 }],
		['minValidDays', { val: 0 }],
		[
			'out',
			{
				npcrax: { val: -1 },
				IS: { val: -1 },
				IV: { val: -1 },
				RA: { val: -1 },
				M10: { val: -1 },
				L5: { val: -1 },
				M10onset: { val: -1 },
				L5onset: { val: -1 }
			}
		],
		['valid', { val: false }],
		['forcollected', { val: true }],
		['collectedType', { val: 'npcra' }],
		['preProcesses', { val: [] }],
		['tableProcesses', { val: [] }]
	]);

	export const definition = {
		displayName,
		defaults,
		// A new node uses whole days only, as nparACT does by default; a loaded one keeps
		// what it stored (or OFF, the behaviour before the option existed).
		// ... and its phase reference: clock time on a time column (phaseReferenceAuto.svelte.js).
		// ... and the day start and valid-day rule of utils/npcraDays.js NEW_NODE_DAY_ARGS.
		newNodeArgs: withNewPhaseReference({ fullDays: true, ...NEW_NODE_DAY_ARGS }),
		func: nonparametricRA,
		columnIdFields: { scalar: ['xIN'], array: ['yIN'] },
		xOutKey: 'npcrax',
		yOutKeyPrefix: 'npcray_',
		nodeSpec: {
			id: 'tableprocess.nonparametricra',
			inputs: [
				{ name: 'xIN', kind: 'column', cardinality: 'one' },
				{ name: 'yIN', kind: 'column', cardinality: 'many' }
			],
			outputs: [
				{ name: 'npcrax', kind: 'column', cardinality: 'one' },
				{ name: 'npcray_*', kind: 'column', cardinality: 'many', dynamicPrefix: 'npcray_' },
				{ name: 'IS', kind: 'column', cardinality: 'one', metric: true },
				{ name: 'IV', kind: 'column', cardinality: 'one', metric: true },
				{ name: 'RA', kind: 'column', cardinality: 'one', metric: true },
				{ name: 'M10', kind: 'column', cardinality: 'one', metric: true },
				{ name: 'L5', kind: 'column', cardinality: 'one', metric: true },
				{ name: 'M10onset', kind: 'column', cardinality: 'one', metric: true },
				{ name: 'L5onset', kind: 'column', cardinality: 'one', metric: true }
			]
		}
	};

	const SCALAR_KEYS = ['IS', 'IV', 'RA', 'M10', 'L5', 'M10onset', 'L5onset'];

	// Resolve x + each y to aligned numeric arrays, then run computeNPCRA per y.
	// Returns { perY: { [yId]: result }, binCentres, anyValid }.
	// NB: getColumnById is imported in the instance <script> below; it resolves in
	// this module block at runtime in the compiled output (same as Cosinor.svelte).
	export function evaluateNPCRA(argsIN) {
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
		let binCentres = null;
		let anyValid = false;
		// Clock time (FIT-9) only relabels the phase outputs: each onset and bin time is
		// measured from its series' first sample (t0, which is hour 0 of a time column),
		// so clock time adds t0 plus the origin's clock hour and wraps to the period.
		const phaseRef = resolveNodePhaseReference(argsIN, xCol);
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
				if (res) {
					// Onsets and bin times are hours after res.phaseOrigin (the first sample, or a day
					// start): clock time adds it plus the origin's clock hour; "since first sample"
					// re-measures them from the first sample when a day start moved bin 0.
					const shift = res.phaseOrigin - res.t0;
					const ref = phaseRef.clock
						? { clock: true, offsetHours: phaseRef.offsetHours + res.phaseOrigin }
						: shift !== 0
							? { clock: true, offsetHours: shift }
							: null;
					if (ref) {
						res.M10onset = applyPhaseReference(res.M10onset, ref, opts.period);
						res.L5onset = applyPhaseReference(res.L5onset, ref, opts.period);
						const r = relabelFoldedProfile(res.binCentres, [res.profile], ref, opts.period);
						res.binCentres = r.binTimes;
						res.profile = r.series[0];
					}
					perY[yId] = res;
					if (!binCentres) binCentres = res.binCentres;
					anyValid = true;
				}
			}
		}
		const warnings = npcraSampleWarnings(t, perY, opts);
		if (phaseRef.warning) warnings.push(phaseRef.warning);
		if (dayStart.warning) warnings.push(dayStart.warning);
		if (dayStart.dstNote) warnings.push(dayStart.dstNote);
		return { perY, binCentres, anyValid, yINs, phaseRef, dayStart, warnings };
	}

	// IS and IV are DAY-based statistics, so the sample size that matters is the
	// number of cycles recorded, not the number of rows. A week is the usual
	// minimum quoted for a stable interdaily stability estimate (Van Someren et
	// al. 1999; Witting et al. 1990 use 7+ days), because IS is essentially a
	// between-day ANOVA and a handful of days leaves it very noisy.
	const NPCRA_MIN_DAYS = 7;
	// IV is a lag-1 difference over epochs; too few epochs per cycle and it is
	// dominated by the binning rather than the behaviour.
	const NPCRA_MIN_EPOCHS_PER_CYCLE = 8;

	function npcraSampleWarnings(t, perY, opts) {
		const warnings = [];
		if (!t || !t.length || !Object.keys(perY).length) return warnings;

		const finite = t.filter((v) => v != null && Number.isFinite(Number(v))).map(Number);
		if (finite.length < 2) return warnings;
		// Loop rather than Math.max(...finite): a spread of a long series overflows the stack.
		let lo = Infinity;
		let hi = -Infinity;
		for (const v of finite) {
			if (v < lo) lo = v;
			if (v > hi) hi = v;
		}
		// The record covers its last sample's interval too: 168 hourly samples are 7 days of
		// data, not the 6.96 between the first and last sample time (which warned "7.0 cycles
		// ... very noisy below ~7 days").
		const samplingInterval = Object.values(perY)[0].samplingInterval;
		const spanHours = hi - lo + (samplingInterval > 0 ? samplingInterval : 0);
		const period = opts.period || 24;
		const days = spanHours / period;

		if (days < NPCRA_MIN_DAYS) {
			warnings.push(
				`Short recording: ${days.toFixed(1)} cycles of data (about ${days.toFixed(1)} days at a ${period} h period). Interdaily stability is a between-day statistic and is very noisy below ~${NPCRA_MIN_DAYS} days; IS and RA here should be read as indicative, not quantitative.`
			);
		}

		// An epoch shorter than the sampling interval: the result is no finer than the data.
		// The interval is the time column's, so it is the same for every series.
		const finer = epochFinerWarning(opts.epochHours, samplingInterval);
		if (finer) warnings.push(finer);

		const epochsPerCycle = period / (opts.epochHours || 1);
		if (epochsPerCycle < NPCRA_MIN_EPOCHS_PER_CYCLE) {
			warnings.push(
				`Coarse epochs: only ${epochsPerCycle.toFixed(1)} bins per ${period} h cycle at a ${opts.epochHours} h epoch. Intradaily variability measures hour-to-hour fragmentation, so with this few bins it mostly reflects the binning rather than the behaviour, so shorten the epoch if the data allow.`
			);
		}

		// Full days only on a record shorter than one period: there is no whole day to keep.
		if (opts.fullDays && Object.values(perY).some((r) => r.fullDaysKept === 0)) {
			warnings.push(
				opts.dayOrigin == null
					? `Full days only: the recording is shorter than one ${period} h cycle, so there is no whole day to keep and every epoch is used.`
					: `Full days only: the recording holds no whole ${period} h day from one day start to the next, so there is no whole day to keep and every epoch is used.`
			);
		}

		// FIT-8: many empty epochs thin the record IS and IV rest on (IV is now divided by
		// the valid successive pairs, so it is not biased, but it is noisier).
		// One namer for every series, built on first use: a namer indexes every column owner in
		// the session, so one per y made n y columns cost O(n^2).
		let namer = null;
		for (const [yId, res] of Object.entries(perY)) {
			const name = displayNameById(Number(yId), `column ${yId}`, (namer ??= columnNamer()));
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

		// Every series refused: one headline first, before each series' own reason.
		const allRefused = allSeriesRefusedNotice(Object.values(perY), opts);
		if (allRefused) warnings.unshift(allRefused);

		// L5/M10 windows cannot both be estimated if they do not fit in the cycle.
		if ((opts.mWindow ?? 10) + (opts.lWindow ?? 5) > period) {
			warnings.push(
				`The M (${opts.mWindow} h) and L (${opts.lWindow} h) windows together exceed the ${period} h period, so they necessarily overlap and RA is not interpretable as a peak-to-trough contrast.`
			);
		}
		return warnings;
	}

	// Write the profile curve + scalar-metric columns for a committed TP.
	function writeNPCRAOutputs(argsIN, result) {
		const processHash = crypto.randomUUID();
		const { perY, binCentres, yINs } = result;

		if (binCentres) {
			writeOutputColumn(argsIN.out.npcrax, binCentres, { processHash });
		}

		for (const yId of yINs) {
			const yOUT = argsIN.out['npcray_' + yId];
			const res = perY[yId];
			if (yOUT != null && yOUT !== -1 && res) {
				writeOutputColumn(yOUT, res.profile, { processHash });
			}
		}

		// Scalar ports: one value per y input, in yIN order.
		for (const key of SCALAR_KEYS) {
			const arr = yINs.map((yId) => perY[yId]?.[key] ?? NaN);
			writeOutputColumn(argsIN.out[key], arr, { processHash });
		}
	}

	export async function nonparametricRA(argsIN) {
		const result = evaluateNPCRA(argsIN);
		if (result.anyValid && argsIN?.out?.npcrax !== -1) {
			writeNPCRAOutputs(argsIN, result);
		}
		return [result, result.anyValid];
	}
</script>

<script>
	// @ts-nocheck
	import ColumnSelector from '$lib/components/inputs/ColumnSelector.svelte';
	import StoreValueButton from '$lib/components/inputs/StoreValueButton.svelte';
	import { storedValueNames } from '$lib/core/storedValueNames.js';
	import { provideStoredValueOwner } from '$lib/core/storedValueClaims.js';
	import { Column, getColumnById } from '$lib/core/Column.svelte';
	import { pushObj } from '$lib/core/core.svelte.js';
	import { useMultiYTP } from '$lib/tableProcesses/useMultiYTP.svelte.js';
	import { onMount, untrack } from 'svelte';
	import LoadingSpinner from '$lib/components/LoadingSpinner.svelte';
	import ErrorBox from '$lib/components/reusables/ErrorBox.svelte';
	import { createComputeRunner } from '$lib/core/asyncCompute.js';
	import { clearOutputColumns } from '$lib/tableProcesses/outputColumns.js';
	import PhaseReferenceSelect from '$lib/components/inputs/PhaseReferenceSelect.svelte';
	import { formatClockHours } from '$lib/utils/clockTimeFormat.js';
	import { timeOriginMs } from '$lib/utils/phaseReference.js';
	import { columnClock } from '$lib/core/columnTimeZone.js';
	import { usePhaseReferenceAuto } from '$lib/tableProcesses/phaseReferenceAuto.svelte.js';
	import NpcraDaySettings from '$lib/components/inputs/NpcraDaySettings.svelte';
	import NpcraDaysReport from '$lib/components/reusables/NpcraDaysReport.svelte';
	import { npcraMethodLine, dayCounts, dayTableRows } from '$lib/utils/npcraDays.js';
	import { appConsts } from '$lib/core/core.svelte';
	import { useNodeResultTables } from '$lib/core/nodeResultTables.svelte.js';
	import {
		showNodeResultTable,
		saveStaticDataAsCSV
	} from '$lib/components/plotbits/helpers/save.svelte.js';

	let { p = $bindable(), hideInputs = false } = $props();
	// Every stored-value button here is one entry per node, however many copies of this
	// node are mounted (canvas + control panel): see storedValueClaims.js.
	provideStoredValueOwner('tp', () => p?.id);

	// Backward compat: single yIN → array.
	migrateLegacyYIN(p.args);
	// Defaults for fields absent in older sessions.
	if (p.args.epochHours === undefined) p.args.epochHours = 1;
	if (p.args.period === undefined) p.args.period = 24;
	if (p.args.mWindow === undefined) p.args.mWindow = 10;
	if (p.args.lWindow === undefined) p.args.lWindow = 5;
	// Stored explicitly: a session saved before the option keeps the partial last day.
	if (p.args.fullDays === undefined) p.args.fullDays = false;
	// Stored explicitly too: a session saved before the day start and valid-day rule keeps days
	// from the first sample and every day (utils/npcraDays.js).
	if (p.args.dayStart === undefined) p.args.dayStart = 'first';
	if (p.args.dayStartTime === undefined) p.args.dayStartTime = '00:00';
	if (p.args.minValidHours === undefined) p.args.minValidHours = 0;
	if (p.args.minValidDays === undefined) p.args.minValidDays = 0;

	let npcraData = $state();
	let mounted = $state(false);
	let calculating = $state(false);
	// The message of the last failed compute, shown with a Retry (ROB-11).
	let calcError = $state(null);

	const { syncYColumns, initYColumns } = useMultiYTP(p, 'npcray_', 'npcra_');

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
		if (npcraData !== undefined) memo.payload = npcraData;
	});
	function restore(cached) {
		npcraData = cached;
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

	// Reconcile per-Y profile columns when yIN changes.
	$effect(() => {
		p.args.yIN;
		if (!mounted) return;
		// Defer reconcile out of the effect: syncYColumns() calls `new Column()`, whose
		// $derived fields go inert if created while this effect is the active reaction
		// (Svelte derived_inert). A microtask runs with no active effect → root-owned.
		queueMicrotask(() =>
			untrack(() => {
				if (syncYColumns()) recalculate();
			})
		);
	});

	// try/finally, error state, success-only memo commit: see core/asyncCompute.js.
	const runner = createComputeRunner({
		memo,
		// Published to the memo by the run itself, so a result still lands when this
		// instance is destroyed mid-compute (computeMemo.js).
		payload: () => npcraData,
		node: p,
		label: 'Nonparametric rhythm analysis',
		setBusy: (v) => (calculating = v),
		setError: (m) => (calcError = m)
	});
	function recalculate() {
		runner.run(
			untrack(() => getHash),
			() => untrack(() => nonparametricRA(p.args)),
			([data, valid]) => {
				npcraData = data;
				// Surfaces on the canvas node too (CompactNode / TableProcessNode read tp.warnings).
				p.warnings = data?.warnings ?? [];
				p.args.valid = valid;
			},
			() => {
				npcraData = undefined;
				p.warnings = [];
				p.args.valid = false;
				clearOutputColumns(p.args.out);
			}
		);
	}

	// Own output columns — never selectable as an input on either axis.
	let outIds = $derived.by(() => {
		const ids = [];
		for (const key of Object.keys(p.args.out)) {
			if (p.args.out[key] >= 0) ids.push(p.args.out[key]);
		}
		return ids;
	});
	// x must not offer the y columns or the outputs (but must still show itself).
	let xExcludeIds = $derived([...(p.args.yIN ?? []), ...outIds]);
	// y must not offer the x column or the outputs.
	let yExcludeIds = $derived([p.args.xIN, ...outIds]);

	onMount(() => {
		// Put the previous result back before anything else: the compute effect
		// skips when nothing changed, and this state died with the last instance.
		if (memo.has(getHash)) restore(memo.payload);
		let needsCompute = false;
		if (p.args.out.npcrax == null || p.args.out.npcrax < 0) {
			if (p.parent) {
				const xCol = new Column({});
				xCol.name = 'npcrax_' + p.id;
				pushObj(xCol);
				p.parent.columnRefs = [xCol.id, ...p.parent.columnRefs];
				p.args.out.npcrax = xCol.id;
				needsCompute = true;
			}
		}
		if (initYColumns()) needsCompute = true;
		// Always compute on mount when inputs are present: this component also
		// mounts a fresh instance in the control panel (CanvasNodeControls), which
		// has its own `npcraData` state. NPCRA is O(n) and synchronous, so simply
		// recomputing is cheaper and simpler than Cosinor-style rehydration.
		const hasInputs = p.args.xIN >= 0 && (p.args.yIN ?? []).some((id) => id >= 0);
		if (needsCompute || hasInputs) recalculate();
		mounted = true;
	});

	// Per-Y metrics for the results table (read straight off the computed result).
	let rows = $derived.by(() => {
		if (!npcraData?.perY) return [];
		const namer = columnNamer();
		return (p.args.yIN ?? [])
			.filter((yId) => npcraData.perY[yId])
			.map((yId) => ({
				yId,
				name: displayNameById(Number(yId), String(yId), namer),
				...npcraData.perY[yId]
			}));
	});
	// What the full-days cut left out, from the first series (all share the x column). With a
	// day start or a valid-day rule the days report below says it, per day.
	let fullDaysNote = $derived.by(() => {
		if (!p.args.fullDays || !rows.length || npcraData?.dayStart?.origin != null) return '';
		const r = rows[0];
		if (!(r.fullDaysKept >= 1)) return '';
		const cycles = `${r.fullDaysKept} whole ${r.fullDaysKept === 1 ? 'cycle' : 'cycles'}`;
		if (!r.droppedEpochs) return `Full days only: ${cycles} used, nothing left out.`;
		const h = Number((r.droppedEpochs * (p.args.epochHours ?? 1)).toFixed(2));
		return `Full days only: ${cycles} used; the last ${h} h are left out.`;
	});
	// The ready-to-paste methods sentence (utils/npcraDays.js).
	let methodLine = $derived.by(() => {
		if (!rows.length) return '';
		return npcraMethodLine({
			kind: 'npcra',
			epochHours: p.args.epochHours ?? 1,
			period: p.args.period ?? 24,
			mWindow: p.args.mWindow ?? 10,
			lWindow: p.args.lWindow ?? 5,
			fullDays: p.args.fullDays === true,
			dayStartLabel: npcraData?.dayStart?.label,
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
		const ds = npcraData?.dayStart;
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
		days: { title: 'Nonparametric RA days', get: () => (rows.length ? getDaysData() : null) }
	});
	const fmt = (v, dp = 3) => (Number.isFinite(v) ? v.toFixed(dp) : '—');
	// Onsets are hours after the first sample unless the node reports clock time (FIT-9).
	let onsetUnit = $derived(npcraData?.phaseRef?.clock ? 'clock time' : 'h after start');
	// An onset as the table prints it: clock time reads as a clock does, beside the decimal
	// hours the port carries ("12:00 (12.0 h)"); otherwise "4.0".
	const onsetText = (v) =>
		npcraData?.phaseRef?.clock ? formatClockHours(v, { dp: 1, empty: '—' }) : fmt(v, 1);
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
	<div class="npcra-results">
		<!-- Only the table scrolls sideways (with an edge fade); the notes below wrap. -->
		<div
			class="npcra-table scroll-fade-x"
			{@attach scrollFade({ label: 'Nonparametric rhythm results' })}
		>
			<table>
				<thead>
					<tr>
						<th>Series</th>
						<th>IS</th>
						<th>IV</th>
						<th>RA</th>
						<th>M{p.args.mWindow}</th>
						<th>L{p.args.lWindow}</th>
						<th>M{p.args.mWindow} onset ({onsetUnit})</th>
						<th>L{p.args.lWindow} onset ({onsetUnit})</th>
					</tr>
				</thead>
				<tbody>
					{#each rows as r (r.yId)}
						<tr>
							<td>{r.name}</td>
							<td>
								{fmt(r.IS)}
								<StoreValueButton
									label="IS"
									getter={() => r.IS}
									{...storedValueNames('IS', r.yId)}
									source="NPCRA"
								/>
							</td>
							<td>
								{fmt(r.IV)}
								<StoreValueButton
									label="IV"
									getter={() => r.IV}
									{...storedValueNames('IV', r.yId)}
									source="NPCRA"
								/>
							</td>
							<td>
								{fmt(r.RA)}
								<StoreValueButton
									label="RA"
									getter={() => r.RA}
									{...storedValueNames('RA', r.yId)}
									source="NPCRA"
								/>
							</td>
							<td>{fmt(r.M10, 2)}</td>
							<td>{fmt(r.L5, 2)}</td>
							<td>{onsetText(r.M10onset)}</td>
							<td>{onsetText(r.L5onset)}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
		{#if fullDaysNote}
			<p class="npcra-hint">{fullDaysNote}</p>
		{/if}
		{#each npcraData?.warnings ?? [] as w, wi (wi)}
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
					title: 'Nonparametric RA days',
					get: getDaysData
				})}
			onDownloadDays={() => {
				const { headers, rows: r } = getDaysData();
				saveStaticDataAsCSV('npcra_days', headers, r);
			}}
		/>
		<p class="npcra-hint">
			IS = coupling to the day (0–1), IV = fragmentation (~0 rhythmic, ~2 noise), RA = relative
			amplitude. Wire any output port into <em>Compare groups</em> or a boxplot to test across conditions.
		</p>
	</div>
{:else if mounted}
	<p class="npcra-hint">Select a time column and one or more activity columns.</p>
{/if}

<style>
	/* Matches ChiSquared / Rayleigh so a warning reads the same wherever it appears. */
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
	   cutting the notes, warnings and explanation. Bounded to the panel, only the table
	   scrolls. */
	.npcra-results {
		margin-top: var(--space-2, 0.5rem);
		width: 100%;
		min-width: 0;
	}
	/* 8 px under the table whether a note or a warning comes first (their own top margins
	   are smaller and collapse into this one). */
	.npcra-table {
		overflow-x: auto;
		margin-bottom: var(--space-4);
	}
	.npcra-results table {
		border-collapse: collapse;
		font-size: 0.8rem;
		width: 100%;
	}
	.npcra-results th,
	.npcra-results td {
		border: 1px solid var(--color-lightness-90);
		padding: 0.2rem 0.4rem;
		text-align: right;
		white-space: nowrap;
	}
	.npcra-results th:first-child,
	.npcra-results td:first-child {
		text-align: left;
	}
	.npcra-hint {
		font-size: var(--font-sm);
		opacity: 0.7;
		margin-top: var(--space-2, 0.5rem);
		line-height: 1.35;
	}
</style>
