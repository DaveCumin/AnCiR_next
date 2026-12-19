<script module>
	// @ts-nocheck
	// Mark non-wear: set the stretches of an activity record where the device was most likely
	// not worn (long runs at or below a threshold) to missing, and report how much was marked,
	// per series and per day. The rule and its maths live in utils/nonwear.js (mirrored in the
	// Python and R ports); this node resolves the columns, writes the outputs and explains the
	// result. There is no agreed standard (Tonon et al. 2026), so every part of the rule is a
	// visible setting and the panel gives a method line to report it.
	//
	// Outputs: a shared `nwday` column (the day each per-day row describes) and six columns per
	// y input: the cleaned series (nwclean_), the wear mask (nwwear_), and per day the hours of
	// data (nwdata_), hours worn (nwworn_), hours of non-wear (nwoff_) and percent worn (nwpct_).
	import { getColumnById } from '$lib/core/Column.svelte';
	import { displayNameById, columnNamer } from '$lib/core/columnLabels.js';
	import { clockCacheKey } from '$lib/core/columnTimeZone.js';
	import { writeOutputColumn } from '$lib/tableProcesses/outputColumns.js';
	import { normalizeYInputs } from '$lib/tableProcesses/tpArgHelpers.js';
	import { nodeMemo } from '$lib/core/computeMemo.js';
	import { isInvalidValue } from '$lib/utils/stats.js';
	import { timeOriginMs } from '$lib/utils/phaseReference.js';
	import { resolveNodeDayStart } from '$lib/tableProcesses/npcraDaySupport.js';
	import {
		dayIndexKeys,
		markNonWear,
		nonWearEpoch,
		nonWearEpochCounts,
		irregularSteps,
		dayRange,
		nonWearPerDay,
		NONWEAR_PER_Y_PREFIXES
	} from '$lib/utils/nonwear.js';

	const displayName = 'Mark Non-wear';
	const HOUR_MS = 3600000;
	const DAY_HOURS = 24;
	/** A series with at least this share marked gets a warning (the NPCRA missing-data level). */
	export const NONWEAR_SHARE_WARNING = 10;

	const defaults = new Map([
		['xIN', { val: -1 }],
		['yIN', { val: [] }],
		// A sample at or below this value is "low" (activity counts: 0).
		['threshold', { val: 0 }],
		// A low run must last at least this long to be non-wear (minutes).
		['minRunMinutes', { val: 60 }],
		// Interruptions above the threshold allowed inside a run (minutes; 0 = none).
		['spikeMinutes', { val: 0 }],
		// Each allowed interruption needs this much low time on either side (minutes; 0 = none).
		['spikeWindowMinutes', { val: 0 }],
		// Where each day of the per-day table starts, as in Nonparametric RA (utils/npcraDays.js):
		// 'first' sample, 'midnight', 'noon' or 'clock' (dayStartTime "hh:mm"), read on the x
		// column's clock; days are 24 h of elapsed time. Midnight, so a new node counts the
		// calendar days Nonparametric RA counts for a new node.
		['dayStart', { val: 'midnight' }],
		['dayStartTime', { val: '00:00' }],
		['out', { nwday: { val: -1 } }],
		['valid', { val: false }],
		['forcollected', { val: false }],
		['collectedType', { val: 'marknonwear' }],
		['preProcesses', { val: [] }],
		['tableProcesses', { val: [] }]
	]);

	/** Hours and percents for the panel: one decimal. */
	const fmt1 = (v) => (Number.isFinite(v) ? v.toFixed(1) : '');
	const minutes = (v) => `${+Number(v).toFixed(2)} min`;
	const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

	/**
	 * The rule in words, from the node's settings: used in the summary and the method line.
	 * @param {object} args
	 */
	export function nonWearRuleText(args) {
		const t = Number(args.threshold);
		let s = `runs of at least ${minutes(args.minRunMinutes)} at or below ${t} count as non-wear`;
		const spike = Number(args.spikeMinutes);
		if (spike > 0) {
			s += `; spikes above ${t} of up to ${minutes(spike)} are allowed inside a run`;
			const w = Number(args.spikeWindowMinutes);
			if (w > 0) s += ` when at least ${minutes(w)} at or below ${t} lies on each side`;
		} else {
			s += '; no spikes allowed';
		}
		return s;
	}

	/**
	 * Resolve the columns and apply the rule to each y. Pure apart from reading columns.
	 * @returns {{ valid: boolean, perY: object, yINs: number[], days: number[], dayOut: number[],
	 *   xIsTime: boolean, epoch: number, counts: object, warnings: string[] }}
	 */
	export function evaluateNonWear(argsIN) {
		const yINs = normalizeYInputs(argsIN.yIN).filter((id) => id != null && id >= 0);
		const empty = (warnings = []) => ({
			valid: false,
			perY: {},
			yINs,
			days: [],
			dayOut: [],
			xIsTime: false,
			epoch: NaN,
			counts: null,
			warnings
		});
		const xCol = argsIN.xIN != null && argsIN.xIN >= 0 ? getColumnById(argsIN.xIN) : null;
		if (!xCol || yINs.length === 0) return empty();
		const xIsTime = xCol.type === 'time';
		const xData = xCol.getData() ?? [];
		// Time in minutes: epoch ms for a time column, hours for a number column.
		const tMinutes = Array.from(xData, (v) => {
			if (isInvalidValue(v)) return null;
			const n = Number(v);
			if (!Number.isFinite(n)) return null;
			return xIsTime ? n / 60000 : n * 60;
		});
		const epoch = nonWearEpoch(tMinutes);
		if (!(epoch > 0)) {
			return empty(['The time column needs at least two different times to find the epoch.']);
		}
		const counts = nonWearEpochCounts(argsIN, epoch);
		const warnings = [];

		// Days: 24 h of elapsed time from the day start, read on the x column's clock (a number
		// x: x = 0 h for midnight), exactly as Nonparametric RA counts them (utils/nonwear.js
		// dayIndexKeys). `nwday` holds each day's start: an instant, or a value of x.
		// Absent (a node built outside the panel, e.g. by the MCP engine) = the default, midnight.
		const dayStart = resolveNodeDayStart(
			argsIN.dayStart ?? 'midnight',
			argsIN.dayStartTime ?? '00:00',
			xCol,
			DAY_HOURS
		);
		const originMs = xIsTime ? timeOriginMs(xCol) : null;
		const tHours = Array.from(xData, (v, i) =>
			tMinutes[i] == null ? null : xIsTime ? (Number(v) - originMs) / HOUR_MS : Number(v)
		);
		const { keys: dayKeys, origin } = dayIndexKeys(tHours, dayStart.origin, DAY_HOURS);
		const days = dayRange(dayKeys, (d) => d + 1);
		const dayOut = days.map((k) =>
			xIsTime ? Math.round(originMs + (origin + k * DAY_HOURS) * HOUR_MS) : origin + k * DAY_HOURS
		);

		if (dayStart.warning) warnings.push(dayStart.warning);
		if (dayStart.dstNote) warnings.push(dayStart.dstNote);

		const { irregular, steps } = irregularSteps(tMinutes, epoch);
		if (irregular > 0) {
			warnings.push(
				`The time column is not regular: ${irregular} of ${steps} time steps differ from the median interval (${minutes(epoch)}) by more than 10%. Every sample counts as one epoch of ${minutes(epoch)}, and a step longer than 1.5 epochs breaks a run.`
			);
		}
		const minRun = Number(argsIN.minRunMinutes);
		if (epoch >= minRun) {
			warnings.push(
				`The epoch (${minutes(epoch)}) is as long as the minimum run (${minutes(minRun)}) or longer, so a single sample at or below ${Number(argsIN.threshold)} is marked as non-wear. Use finer data or a longer minimum run.`
			);
		}
		if (Number(argsIN.spikeMinutes) > 0 && counts.spikeEpochs === 0) {
			warnings.push(
				`Spikes of up to ${minutes(argsIN.spikeMinutes)} are shorter than one epoch (${minutes(epoch)}), so no spike is allowed.`
			);
		}

		const perY = {};
		// One namer for every series label, built on first use: a namer indexes every column in
		// the session, so one per y made the node quadratic in its y columns (guard.scaling).
		let namer = null;
		for (const yId of yINs) {
			const yCol = getColumnById(yId);
			if (!yCol) continue;
			const name = displayNameById(yId, String(yId), (namer ??= columnNamer()));
			const y = yCol.getData() ?? [];
			if (y.length !== xData.length) {
				warnings.push(
					`${name} has ${y.length} rows and the time column ${xData.length}, so it was skipped.`
				);
				continue;
			}
			const res = markNonWear(tMinutes, y, argsIN, epoch);
			const daily = nonWearPerDay(days, dayKeys, res.wear, epoch);
			const dataH = (res.dataEpochs * epoch) / 60;
			const offH = (res.nonwearEpochs * epoch) / 60;
			const pct = res.dataEpochs > 0 ? (res.nonwearEpochs / res.dataEpochs) * 100 : null;
			perY[yId] = { name, ...res, daily, dataH, offH, pct, nRuns: res.runs.length };
			if (pct != null && pct >= NONWEAR_SHARE_WARNING) {
				warnings.push(
					`${name}: ${fmt1(pct)}% of the data were marked as non-wear. Check the record in an actogram before analysing it.`
				);
			}
		}
		const valid = Object.keys(perY).length > 0;
		return {
			valid,
			perY,
			yINs,
			days,
			dayOut,
			xIsTime,
			epoch,
			counts,
			warnings,
			dayStartLabel: dayStart.label
		};
	}

	/** Write the shared day column and each y's six columns. */
	function writeNonWearOutputs(argsIN, result) {
		const processHash = crypto.randomUUID();
		writeOutputColumn(argsIN.out?.nwday, result.dayOut, {
			processHash,
			...(result.xIsTime ? { type: 'time', timeFormat: null } : {})
		});
		for (const yId of result.yINs) {
			const r = result.perY[yId];
			if (!r) continue;
			const write = (prefix, data) =>
				writeOutputColumn(argsIN.out?.[prefix + yId], data, { processHash });
			write('nwclean_', r.clean);
			write('nwwear_', r.wear);
			write('nwdata_', r.daily.dataH);
			write('nwworn_', r.daily.wornH);
			write('nwoff_', r.daily.offH);
			write('nwpct_', r.daily.pctWorn);
		}
	}

	export function marknonwear(argsIN) {
		const result = evaluateNonWear(argsIN);
		if (result.valid) writeNonWearOutputs(argsIN, result);
		return [result, result.valid];
	}

	/**
	 * One plain-English line per series for the panel.
	 * @param {object} r a perY entry
	 */
	export function nonWearSummary(r) {
		return `Marked ${fmt1(r.offH)} h of ${fmt1(r.dataH)} h as non-wear (${fmt1(r.pct ?? 0)}%) in ${plural(r.nRuns, 'run', 'runs')}.`;
	}

	/**
	 * A sentence for a Methods section: the rule, the epoch, the missing-data strategy and how
	 * much was marked (over all series).
	 * @param {object} result from evaluateNonWear
	 * @param {object} args the node's args
	 * @param {string} version the AnCiR version
	 */
	export function nonWearMethodLine(result, args, version) {
		const ys = result.yINs.filter((id) => result.perY[id]);
		let dataH = 0;
		let offH = 0;
		let runs = 0;
		for (const id of ys) {
			dataH += result.perY[id].dataH;
			offH += result.perY[id].offH;
			runs += result.perY[id].nRuns;
		}
		const pct = dataH > 0 ? (offH / dataH) * 100 : 0;
		const over = ys.length > 1 ? ` (over ${ys.length} series)` : '';
		return (
			`Non-wear was marked with the Mark Non-wear node of AnCiR (version ${version}): ` +
			`${nonWearRuleText(args)}. ` +
			`The epoch was ${minutes(result.epoch)}, the median sampling interval. ` +
			`Non-wear was set to missing and excluded; existing missing values were left missing and no values were imputed. ` +
			`Of ${fmt1(dataH)} h of data${over}, ${fmt1(offH)} h (${fmt1(pct)}%) were marked as non-wear in ${plural(runs, 'run', 'runs')}. ` +
			`Wear per day was counted on 24 h days; ${result.dayStartLabel ?? 'days start at midnight'}.`
		);
	}

	export const definition = {
		displayName,
		defaults,
		func: marknonwear,
		columnIdFields: { scalar: ['xIN'], array: ['yIN'] },
		// No xOutKey: `nwday` is a per-day axis, not an x for the cleaned series (an xOutKey
		// would make the Quick plot and the MCP schema pair them as a fitted curve).
		yOutKeyPrefix: 'nwclean_',
		nodeSpec: {
			id: 'tableprocess.marknonwear',
			inputs: [
				{ name: 'xIN', kind: 'column', cardinality: 'one' },
				{ name: 'yIN', kind: 'column', cardinality: 'many' }
			],
			outputs: [
				{ name: 'nwday', kind: 'column', cardinality: 'one' },
				...NONWEAR_PER_Y_PREFIXES.map((prefix) => ({
					name: `${prefix}*`,
					kind: 'column',
					cardinality: 'many',
					dynamicPrefix: prefix
				}))
			]
		}
	};
</script>

<script>
	// @ts-nocheck
	import ColumnSelector from '$lib/components/inputs/ColumnSelector.svelte';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import NumberWithUnits from '$lib/components/inputs/NumberWithUnits.svelte';
	import LoadingSpinner from '$lib/components/LoadingSpinner.svelte';
	import ErrorBox from '$lib/components/reusables/ErrorBox.svelte';
	import NpcraDaySettings from '$lib/components/inputs/NpcraDaySettings.svelte';
	import { scrollFade } from '$lib/utils/scrollFade.js';
	import { formatTimeFromUNIX } from '$lib/utils/time/TimeUtils.js';
	import { saveStaticDataAsCSV } from '$lib/components/plotbits/helpers/save.svelte.js';
	import { mutationService } from '$lib/core/mutationService.js';
	import { core, appConsts } from '$lib/core/core.svelte.js';
	import { useMultiYTP } from '$lib/tableProcesses/useMultiYTP.svelte.js';
	import { createComputeRunner } from '$lib/core/asyncCompute.js';
	import { clearOutputColumns } from '$lib/tableProcesses/outputColumns.js';
	import { migrateLegacyYIN, fillDefaults } from '$lib/tableProcesses/tpArgHelpers.js';
	import { onMount, untrack } from 'svelte';

	let { p = $bindable(), hideInputs = false } = $props();

	migrateLegacyYIN(p.args);
	fillDefaults(p.args, defaults);
	if (!p.args.out || typeof p.args.out !== 'object') p.args.out = { nwday: -1 };

	let result = $state();
	let mounted = $state(false);
	let calculating = $state(false);
	let calcError = $state(null);
	let copied = $state(false);

	// Six per-y families. The constructor seeds the first (yOutKeyPrefix); the rest are
	// created here, with reuse-on-replace, so splicing a node upstream keeps downstream wires.
	const NAME_PREFIXES = ['clean_', 'wear_', 'dayhours_', 'dayworn_', 'daynonwear_', 'daypctworn_'];
	const families = NONWEAR_PER_Y_PREFIXES.map((prefix, i) =>
		useMultiYTP(p, prefix, NAME_PREFIXES[i])
	);
	function syncOutputs() {
		let changed = false;
		for (const f of families) if (f.syncYColumns()) changed = true;
		return changed;
	}

	let xCol = $derived(p.args.xIN >= 0 ? getColumnById(p.args.xIN) : null);
	let getHash = $derived.by(() => {
		let h = (xCol?.getDataHash ?? '') + '@' + clockCacheKey(xCol);
		for (const yId of p.args.yIN ?? []) {
			h += ':' + (yId >= 0 ? (getColumnById(yId)?.getDataHash ?? '') : '');
		}
		h +=
			'|' +
			p.args.threshold +
			'|' +
			p.args.minRunMinutes +
			'|' +
			p.args.spikeMinutes +
			'|' +
			p.args.spikeWindowMinutes +
			'|' +
			p.args.dayStart +
			'|' +
			p.args.dayStartTime;
		return h;
	});
	const memo = nodeMemo(p, 'tableprocess');
	$effect(() => {
		if (result !== undefined) memo.payload = result;
	});
	function restore(cached) {
		result = cached;
		p.warnings = cached?.warnings ?? [];
	}
	$effect(() => memo.follow(getHash, restore));

	$effect(() => {
		const h = getHash;
		if (!mounted) return;
		if (memo.hash !== h) untrack(() => recompute());
	});

	// Reconcile per-y outputs when yIN changes, deferred out of the effect so `new Column()`
	// runs with no active reaction (Svelte derived_inert).
	$effect(() => {
		p.args.yIN;
		if (!mounted) return;
		queueMicrotask(() =>
			untrack(() => {
				if (syncOutputs()) recompute();
			})
		);
	});

	const runner = createComputeRunner({
		memo,
		// Published to the memo by the run itself, so a result still lands when this
		// instance is destroyed mid-compute (computeMemo.js).
		payload: () => result,
		node: p,
		label: 'Mark non-wear',
		setBusy: (v) => (calculating = v),
		setError: (m) => (calcError = m)
	});
	function recompute() {
		runner.run(
			untrack(() => getHash),
			() => untrack(() => marknonwear(p.args)),
			([data, valid]) => {
				result = data;
				p.warnings = data?.warnings ?? [];
				p.args.valid = valid;
			},
			() => {
				result = undefined;
				p.warnings = [];
				p.args.valid = false;
				clearOutputColumns(p.args.out);
			}
		);
	}

	let outIds = $derived(
		Object.values(p.args.out ?? {}).filter((id) => typeof id === 'number' && id >= 0)
	);
	let xExcludeIds = $derived([...(p.args.yIN ?? []), ...outIds]);
	let yExcludeIds = $derived([p.args.xIN, ...outIds]);

	onMount(() => {
		let needsCompute = false;
		for (const f of families) if (f.initYColumns()) needsCompute = true;
		const restoredFromMemo = memo.has(getHash);
		if (restoredFromMemo) restore(memo.payload);
		const hasInputs = p.args.xIN >= 0 && (p.args.yIN ?? []).some((id) => id >= 0);
		if (needsCompute || (hasInputs && !restoredFromMemo)) recompute();
		mounted = true;
	});

	let series = $derived(
		result?.valid ? result.yINs.filter((id) => result.perY[id]).map((id) => result.perY[id]) : []
	);
	let ruleText = $derived(nonWearRuleText(p.args));
	let methodLine = $derived(
		result?.valid ? nonWearMethodLine(result, p.args, appConsts.version ?? '') : ''
	);

	/**
	 * When the day starts: the date ("03 Jan 2024"), with the time when a day does not start at
	 * midnight ("03 Jan 2024 12:00"); on a number x the x value it starts at ("24 h").
	 */
	function dayStartText(i) {
		const d = result.dayOut[i];
		if (!result.xIsTime) return `${+Number(d).toFixed(4)} h`;
		const full = formatTimeFromUNIX(d, xCol).slice(0, 17);
		return full.endsWith(' 00:00') ? full.slice(0, 11) : full;
	}
	function dayLabel(i) {
		return dayStartText(i);
	}
	/**
	 * The in-panel table's short form, the date alone ("03 Jan"): the time a day starts is in the
	 * column header (dayHeaderTime) and the full start is the cell's tooltip, so the narrow
	 * table does not scroll sideways.
	 */
	function dayShort(i) {
		return result.xIsTime ? dayLabel(i).slice(0, 6) : dayLabel(i);
	}
	/** "12:00" when the first day does not start at midnight (time x only), else ''. */
	let dayHeaderTime = $derived.by(() => {
		if (!result?.xIsTime || !result.dayOut?.length) return '';
		const full = dayLabel(0);
		return full.length > 11 ? full.slice(12) : '';
	});

	function dayTable(r) {
		const headers = ['day', 'hours of data', 'hours worn', 'hours non-wear', 'percent worn'];
		const rows = result.days.map((_, i) => [
			result.xIsTime ? dayStartText(i) : result.dayOut[i],
			r.daily.dataH[i],
			r.daily.wornH[i],
			r.daily.offH[i],
			r.daily.pctWorn[i]
		]);
		return { headers, rows };
	}

	function openDayTable(yId) {
		const ids = ['nwday', 'nwdata_', 'nwworn_', 'nwoff_', 'nwpct_']
			.map((k) => p.args.out?.[k === 'nwday' ? k : k + yId])
			.filter((id) => id != null && id >= 0);
		if (!ids.length) return;
		const pos = core.nodeLayout?.[`tableprocess_${p.id}`] ?? { x: 200, y: 200 };
		mutationService.addPlot({
			name: `Wear per day: ${result.perY[yId]?.name ?? yId}`,
			type: 'tableplot',
			x: (pos.x ?? 0) + 360,
			y: pos.y ?? 0,
			width: 560,
			height: Math.min(460, 120 + (result.days?.length ?? 0) * 26),
			plot: { columnRefs: [...ids], showCol: ids.map(() => true) }
		});
	}

	async function copyMethod() {
		try {
			await navigator.clipboard?.writeText(methodLine);
			copied = true;
			setTimeout(() => (copied = false), 1500);
		} catch {
			copied = false;
		}
	}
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

	<!-- One setting per row: side by side, the longer labels wrapped and the inputs no longer
	     lined up. -->
	<ControlInput label="Low: at or below">
		<NumberWithUnits bind:value={p.args.threshold} step="1" />
	</ControlInput>
	<ControlInput label="Minimum run (min)">
		<NumberWithUnits bind:value={p.args.minRunMinutes} min="0" step="1" />
	</ControlInput>
	<ControlInput label="Allow spikes up to (min)">
		<NumberWithUnits bind:value={p.args.spikeMinutes} min="0" step="1" />
	</ControlInput>
	<ControlInput label="Low time each side of a spike (min)">
		<NumberWithUnits bind:value={p.args.spikeWindowMinutes} min="0" step="1" />
	</ControlInput>
	<NpcraDaySettings
		bind:dayStart={p.args.dayStart}
		bind:dayStartTime={p.args.dayStartTime}
		xIsTime={xCol?.type === 'time'}
		validDayRule={false}
	/>
	<p class="nw-note">
		There is no agreed standard for detecting non-wear (Tonon et al. 2026). Choose the rule before
		looking at the results, report it (the method line below does), and check that your conclusions
		hold at two or three other settings. Non-wear is set to missing, never filled in.
	</p>
</div>

{#if calculating}
	<LoadingSpinner />
{:else if calcError}
	<ErrorBox title="Marking non-wear failed." message={calcError} onretry={recompute} />
{:else if series.length}
	<div class="nw-results" data-testid="nonwear-results">
		{#each series as r, si (si)}
			<p class="nw-summary" data-testid="nonwear-summary">
				{#if series.length > 1}<strong>{r.name}:</strong>{/if}
				{nonWearSummary(r)}
			</p>
		{/each}
		<p class="nw-hint">
			Rule: {ruleText}. Epoch {+result.epoch.toFixed(2)} min (the median sampling interval){result.xIsTime
				? ''
				: '; x is read as hours'}.
		</p>
		{#each result.warnings ?? [] as w, wi (wi)}
			<p class="warn">{w}</p>
		{/each}

		{#each result.yINs.filter((id) => result.perY[id]) as yId (yId)}
			{@const r = result.perY[yId]}
			<details class="tp-output-panel" open={series.length === 1}>
				<summary class="section-details-summary"
					>Wear per day{series.length > 1 ? `: ${r.name}` : ''}</summary
				>
				<div class="nw-table scroll-fade-x" {@attach scrollFade({ label: 'Wear per day table' })}>
					<table data-testid="nonwear-day-table">
						<thead>
							<tr>
								<th title="When each day starts (24 h days, as in Nonparametric RA)"
									>Day{#if dayHeaderTime}<br />{dayHeaderTime}{/if}</th
								>
								<th title="Hours with a value">Data<br />h</th>
								<th title="Hours worn">Worn<br />h</th>
								<th title="Hours of non-wear">Off<br />h</th>
								<th title="Hours worn as a percent of the hours with data">Worn<br />%</th>
							</tr>
						</thead>
						<tbody>
							{#each result.days as day, i (day)}
								<tr>
									<td title={dayLabel(i)}>{dayShort(i)}</td>
									<td>{fmt1(r.daily.dataH[i])}</td>
									<td>{fmt1(r.daily.wornH[i])}</td>
									<td>{fmt1(r.daily.offH[i])}</td>
									<td>{r.daily.pctWorn[i] == null ? '' : fmt1(r.daily.pctWorn[i])}</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
				<div class="tp-stat-actions">
					<button class="tp-stat-btn" onclick={() => openDayTable(yId)}>Open full table</button>
					<button
						class="tp-stat-btn"
						onclick={() => {
							const { headers, rows } = dayTable(r);
							saveStaticDataAsCSV(`wear_per_day_${r.name}`, headers, rows);
						}}>Download CSV</button
					>
				</div>
			</details>
		{/each}

		<div class="nw-method">
			<span class="nw-method-label">Method line</span>
			<p class="nw-method-text" data-testid="nonwear-method-line">{methodLine}</p>
			<button class="tp-stat-btn" onclick={copyMethod}>{copied ? 'Copied' : 'Copy'}</button>
		</div>
	</div>
{:else if mounted}
	{#each result?.warnings ?? [] as w, wi (wi)}
		<p class="warn">{w}</p>
	{/each}
	<p class="nw-hint">Select a time column and one or more activity columns.</p>
{/if}

<style>
	.warn {
		font-size: var(--font-xs);
		color: var(--color-warning-text);
		background: var(--color-warning-bg);
		border-radius: var(--radius-sm);
		padding: var(--space-1) var(--space-2);
		margin: var(--space-1) 0 0;
	}
	.nw-results {
		margin-top: var(--space-2);
		width: 100%;
		min-width: 0;
	}
	.nw-summary {
		font-size: var(--font-sm);
		margin: var(--space-1) 0 0;
		line-height: 1.35;
	}
	.nw-note,
	.nw-hint {
		font-size: var(--font-xs);
		opacity: 0.75;
		margin: var(--space-2) 0 0;
		line-height: 1.35;
	}
	.nw-table {
		overflow-x: auto;
		max-height: 16rem;
		overflow-y: auto;
	}
	.nw-table table {
		border-collapse: collapse;
		font-size: 0.75rem;
		width: 100%;
	}
	.nw-table th,
	.nw-table td {
		border: 1px solid var(--color-lightness-90);
		padding: 0.15rem 0.3rem;
		text-align: right;
		white-space: nowrap;
	}
	/* Two-line headers keep the five columns inside a 250 px panel. */
	.nw-table th {
		vertical-align: bottom;
		font-weight: 600;
	}
	.nw-table th:first-child,
	.nw-table td:first-child {
		text-align: left;
	}
	.nw-method {
		margin-top: var(--space-3);
	}
	.nw-method-label {
		font-size: var(--font-xs);
		font-weight: 600;
	}
	.nw-method-text {
		font-size: var(--font-xs);
		line-height: 1.35;
		margin: var(--space-1) 0;
		user-select: text;
	}
	.tp-stat-actions {
		display: flex;
		gap: var(--space-2);
		margin-top: var(--space-2);
	}
	.tp-stat-btn {
		font: inherit;
		font-size: var(--font-2xs);
		padding: var(--space-1) var(--space-2);
		border: 1px solid var(--color-lightness-85);
		border-radius: var(--radius-sm);
		background: var(--color-lightness-99);
		color: var(--color-lightness-25);
		cursor: pointer;
	}
	.tp-stat-btn:hover {
		border-color: var(--color-accent);
		background: var(--color-hover);
	}
</style>
