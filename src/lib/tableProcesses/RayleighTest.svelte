<script module>
	import { scrollFade } from '$lib/utils/scrollFade.js';
	import { normalizeYInputs, migrateLegacyYIN } from '$lib/tableProcesses/tpArgHelpers.js';
	import { writeOutputColumn } from '$lib/tableProcesses/outputColumns.js';
	// @ts-nocheck
	// Circular-statistics tests for phase/angle columns. The Rayleigh test ALWAYS
	// runs — for each Y column it reports the mean resultant length R, Rayleigh's z,
	// and a p-value (test of a preferred direction), one value per Y in yIN order.
	//
	// An OPTIONAL Watson-Williams test (toggle `showWatsonWilliams`, like the
	// boxplot's pairwise comparisons) additionally asks whether the Y columns —
	// treated as groups of angles — share a common mean direction (the circular
	// analogue of one-way ANOVA), reporting a single F statistic and p-value.
	//
	// Ports: R / z / pvalue are the always-on Rayleigh metrics (one per Y). F and
	// ww_pvalue are the optional Watson-Williams metrics (a single value; NaN when
	// the test is off), like Cosinor's mode-specific ports.
	import { getColumnById } from '$lib/core/Column.svelte';
	import { columnNamer, displayNameById, displayNameOf } from '$lib/core/columnLabels.js';
	import { nodeMemo, restoreOrCompute } from '$lib/core/computeMemo.js';
	import {
		rayleighTest,
		circularMean,
		watsonWilliams,
		toRadiansColumn
	} from '$lib/utils/circular.js';
	import { weightedSeriesStats } from '$lib/utils/circularPlot.js';
	import { angleUnitMismatch } from '$lib/utils/angleUnit.js';
	import { newUnitArgs } from '$lib/tableProcesses/unitAuto.svelte.js';
	// A bare `export { x } from './y.js'` re-export does NOT bind `x` in this
	// module's own scope, and pUpperFromF is used internally below (in
	// watsonWilliams's callback) — so import it normally and re-export it.
	import { pUpperFromF } from '$lib/utils/fdist.js';
	// `export { <imported binding> }` is a re-export and assigns nothing; the rule misreads it
	// inside a Svelte module script (the same code lints clean in a plain .js file).
	// eslint-disable-next-line no-import-assign -- re-export of an imported binding, not an assignment
	export { pUpperFromF };

	const displayName = 'Rayleigh test';

	const defaults = new Map([
		['yIN', { val: [] }],
		// Optional: when the Y values were measured. When wired, the test switches
		// to an amplitude-weighted mode (weightedSeriesStats): the time column
		// supplies the angle, the Y value is the weight, and `unit` is ignored.
		['timeIN', { val: -1 }],
		['unit', { val: 'radians' }], // radians | degrees | hours
		['period', { val: 24 }], // full cycle when unit === 'hours'
		// Optional add-on: also run the Watson-Williams equal-mean-direction test
		// across the Y columns (off by default), like the boxplot's pairwise panel.
		['showWatsonWilliams', { val: false }],
		// Scalar-metric output ports. R/z/pvalue/acrophase are the always-on
		// Rayleigh metrics (one value per Y). F/ww_pvalue are the optional
		// Watson-Williams metrics (a single value; NaN when the test is off).
		[
			'out',
			{
				R: { val: -1 },
				z: { val: -1 },
				pvalue: { val: -1 },
				F: { val: -1 },
				ww_pvalue: { val: -1 },
				acrophase: { val: -1 }
			}
		],
		['valid', { val: false }],
		['forcollected', { val: false }],
		['collectedType', { val: 'rayleightest' }]
	]);

	export const definition = {
		displayName,
		defaults,
		func: rayleigh,
		// A NEW node reads its unit from the data until the user picks one
		// (unitAuto.svelte.js). Not a default: a saved session keeps its unit.
		newNodeArgs: newUnitArgs,
		columnIdFields: { scalar: ['timeIN'], array: ['yIN'] },
		nodeSpec: {
			id: 'tableprocess.rayleightest',
			inputs: [
				{ name: 'timeIN', display: 'time', kind: 'column', cardinality: 'one' },
				{ name: 'yIN', kind: 'column', cardinality: 'many' }
			],
			outputs: [
				{ name: 'R', kind: 'column', cardinality: 'one', metric: true },
				{ name: 'z', kind: 'column', cardinality: 'one', metric: true },
				{ name: 'pvalue', kind: 'column', cardinality: 'one', metric: true },
				{ name: 'F', kind: 'column', cardinality: 'one', metric: true },
				{ name: 'ww_pvalue', kind: 'column', cardinality: 'one', metric: true },
				{ name: 'acrophase', kind: 'column', cardinality: 'one', metric: true }
			]
		}
	};

	const METRIC_KEYS = ['R', 'z', 'pvalue', 'F', 'ww_pvalue', 'acrophase'];

	/** Convert a raw column of angles to radians per the chosen unit. */
	function anglesToRadians(data, unit, period) {
		return toRadiansColumn(data, unit, period);
	}

	// True when `timeIN` is wired and resolves to a real column — i.e. the node
	// is in amplitude-weighted (timed) mode. In that mode `yIN` holds VALUES
	// (weights), not event angles, so Watson-Williams (which compares mean
	// DIRECTIONS across groups of angles) is meaningless and must be skipped —
	// mirrors the sibling CircularPhase plot's `hasTimed` WW exclusion.
	function isTimeWired(argsIN) {
		const timeIN = argsIN.timeIN;
		return timeIN != null && timeIN !== -1 && !!getColumnById(timeIN);
	}

	// Rayleigh uniformity: returns { perY: { [yId]: {n,R,z,pValue,meanAngle,meanValue} }, anyValid, yINs }.
	// When `timeIN` resolves to a column, switches to an amplitude-weighted mode:
	// the time column supplies the angle (via weightedSeriesStats), the Y value is
	// the weight, and `unit` is ignored (time is always converted via its own
	// column type). Otherwise falls back to the original unweighted path.
	export function evaluateRayleigh(argsIN) {
		const yINs = normalizeYInputs(argsIN.yIN);
		const unit = argsIN.unit ?? 'radians';
		const period = Number.isFinite(argsIN.period) ? argsIN.period : 24;
		const timeCol = isTimeWired(argsIN) ? getColumnById(argsIN.timeIN) : null;

		const perY = {};
		let anyValid = false;
		for (const yId of yINs) {
			if (yId == null || yId === -1) continue;
			const yCol = getColumnById(yId);
			if (!yCol) continue;

			if (timeCol) {
				const s = weightedSeriesStats(timeCol.getData(), timeCol.type, yCol.getData(), period);
				if (s.n > 0) {
					perY[yId] = {
						n: s.n,
						R: s.R,
						z: s.z,
						pValue: s.pValue,
						meanAngle: s.meanAngle,
						meanValue: s.meanValue
					};
					anyValid = true;
				}
				continue;
			}

			const angles = anglesToRadians(yCol.getData(), unit, period);
			const res = rayleighTest(angles);
			if (res.n > 0) {
				const mean = circularMean(angles);
				const meanValue = Number.isFinite(res.meanAngle)
					? (res.meanAngle / (2 * Math.PI)) * period
					: NaN;
				perY[yId] = { ...res, meanAngle: mean.meanAngle, meanValue };
				anyValid = true;
			}
		}
		return { perY, anyValid, yINs };
	}

	// Smallest n at which the Rayleigh p-value's approximation (Zar 1999, eq. 27.4) is
	// considered dependable. Zar (1999, ch. 27) and Batschelet (1981) both put the
	// usable range at roughly n >= 8-10 and refer smaller samples to published
	// critical values. Below it the node still computes — refusing would be worse,
	// since the mean direction is still informative — but says so.
	const RAYLEIGH_MIN_N = 8;

	/**
	 * Sample-size warnings for the Rayleigh results.
	 *
	 * Two separate things are worth saying, and they are NOT the same warning:
	 *  - a SIGNIFICANT result from very few angles rests on an approximation
	 *    outside its recommended range;
	 *  - a NON-significant result from very few angles is uninformative, because
	 *    the test has almost no power there. Reporting only the first would let a
	 *    user read "p = 0.4, n = 4" as evidence of no rhythm.
	 */
	function rayleighSampleWarnings(perY) {
		const warnings = [];
		const small = Object.entries(perY).filter(
			([, r]) => Number.isFinite(r.n) && r.n > 0 && r.n < RAYLEIGH_MIN_N
		);
		if (!small.length) return warnings;

		// One namer for every series (a namer per series is O(n^2) in the number of series).
		const namer = columnNamer();
		const describe = small
			.map(([yId, r]) => `${displayNameById(Number(yId), yId, namer)} (n = ${r.n})`)
			.join(', ');
		warnings.push(
			`Small sample: ${describe}. The Rayleigh p-value uses an approximation recommended for n ≥ ${RAYLEIGH_MIN_N} (Zar 1999); below that, published critical values are the correct reference.`
		);
		if (small.some(([, r]) => Number.isFinite(r.pValue) && r.pValue >= 0.05)) {
			warnings.push(
				`With fewer than ${RAYLEIGH_MIN_N} angles the test has very little power, so a non-significant result here is NOT evidence that the angles are uniformly distributed; it mostly reflects the sample size.`
			);
		}
		return warnings;
	}

	/**
	 * The unit the node reads cannot be right for these values (clock hours read as radians,
	 * say): one notice naming the likely unit. Nothing is changed; the unit is the user's.
	 */
	function unitWarnings(argsIN) {
		const columns = normalizeYInputs(argsIN.yIN)
			.map((yId) => getColumnById(yId)?.getData())
			.filter(Boolean);
		const mismatch = angleUnitMismatch(columns, argsIN.unit ?? 'radians', argsIN.period ?? 24);
		return mismatch ? [mismatch.message] : [];
	}

	// Watson-Williams: the Y columns are the groups. Returns { ...stats, valid }.
	export function evaluateWatsonWilliams(argsIN) {
		const yINs = normalizeYInputs(argsIN.yIN);
		const unit = argsIN.unit ?? 'radians';
		const period = Number.isFinite(argsIN.period) ? argsIN.period : 24;

		const groups = [];
		const groupNames = [];
		// One namer for every group name, built on first use: a namer indexes every column
		// owner in the session, so one per y made n y columns cost O(n^2).
		let namer = null;
		for (const yId of yINs) {
			if (yId == null || yId === -1) continue;
			const yCol = getColumnById(yId);
			if (!yCol) continue;
			groups.push(anglesToRadians(yCol.getData(), unit, period));
			groupNames.push(displayNameOf(yCol, (namer ??= columnNamer())) || String(yId));
		}

		const result = watsonWilliams(groups, pUpperFromF);
		// Watson-Williams assumes concentrated von Mises groups; its F approximation
		// is unreliable when any GROUP is tiny, independently of the total N.
		const tiny = groups.filter((g) => g.length > 0 && g.length < 5).length;
		result.smallGroups = tiny;
		return { ...result, groupNames };
	}

	function writeMetrics(argsIN, result) {
		const { perY, yINs, ww } = result;
		const processHash = crypto.randomUUID();
		const perYArr = (field) => yINs.map((yId) => perY[yId]?.[field] ?? NaN);
		writeOutputColumn(argsIN.out?.R, perYArr('R'), { processHash });
		writeOutputColumn(argsIN.out?.z, perYArr('z'), { processHash });
		writeOutputColumn(argsIN.out?.pvalue, perYArr('pValue'), { processHash });
		writeOutputColumn(argsIN.out?.acrophase, perYArr('meanValue'), { processHash });
		// Watson-Williams (optional): a single value across all groups; NaN when the
		// test is off or degenerate, so the ports stay numeric + present.
		const wwValid = ww && ww.valid;
		writeOutputColumn(argsIN.out?.F, [wwValid ? ww.F : NaN], { processHash });
		writeOutputColumn(argsIN.out?.ww_pvalue, [wwValid ? ww.pValue : NaN], { processHash });
	}

	export function rayleigh(argsIN) {
		const rayleighRes = evaluateRayleigh(argsIN);
		// Watson-Williams only makes sense on groups of raw event angles — skip it
		// in timed mode, where yIN holds amplitude values, not angles.
		const timed = isTimeWired(argsIN);
		const ww = argsIN.showWatsonWilliams && !timed ? evaluateWatsonWilliams(argsIN) : null;
		// Timed mode reports no p-value (weightedSeriesStats), so the small-sample warnings,
		// which are about the p-value's approximation, do not apply; say why p is blank instead.
		const warnings = timed
			? [
					'Timed mode reports R and the acrophase but no p-value (and no z). The values act as weights, and the weighted Rayleigh p changes when a constant baseline is added to the series, so it is not a valid test. To test for a rhythm, use the Cosinor node.'
				]
			: [...unitWarnings(argsIN), ...rayleighSampleWarnings(rayleighRes.perY ?? {})];
		if (ww?.valid && ww.smallGroups > 0) {
			warnings.push(
				`Watson-Williams: ${ww.smallGroups} group${ww.smallGroups > 1 ? 's have' : ' has'} fewer than 5 angles. The F approximation assumes reasonably sized, concentrated groups, so treat this p-value cautiously.`
			);
		}
		const result = { ...rayleighRes, ww, warnings };
		if (rayleighRes.anyValid) writeMetrics(argsIN, result);
		return [result, rayleighRes.anyValid];
	}
</script>

<script>
	// @ts-nocheck
	import ColumnSelector from '$lib/components/inputs/ColumnSelector.svelte';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import NumberWithUnits from '$lib/components/inputs/NumberWithUnits.svelte';
	import StoreValueButton from '$lib/components/inputs/StoreValueButton.svelte';
	import { storedValueNames } from '$lib/core/storedValueNames.js';
	import { formatP, pEquals, exactNumberText } from '$lib/utils/formatNumber.js';
	import { provideStoredValueOwner } from '$lib/core/storedValueClaims.js';
	import { getColumnById as getColumnByIdLocal } from '$lib/core/Column.svelte';
	import { syncMetricOutColumns } from '$lib/tableProcesses/metricOutputs.js';
	import { useUnitAuto, takeOverUnit } from '$lib/tableProcesses/unitAuto.svelte.js';
	import { onMount, untrack } from 'svelte';

	let { p = $bindable(), hideInputs = false } = $props();
	// Every stored-value button here is one entry per node, however many copies of this
	// node are mounted (canvas + control panel): see storedValueClaims.js.
	provideStoredValueOwner('tp', () => p?.id);

	migrateLegacyYIN(p.args);
	if (typeof p.args.out !== 'object' || p.args.out === null) p.args.out = {};
	if (p.args.timeIN === undefined) p.args.timeIN = -1;
	if (p.args.showWatsonWilliams === undefined) {
		// Migrate the old testType selector: 'watsonwilliams' → optional test ON.
		p.args.showWatsonWilliams = p.args.testType === 'watsonwilliams';
	}
	if (p.args.unit === undefined) p.args.unit = 'radians';
	if (p.args.period === undefined) p.args.period = 24;

	let rayleighData = $state({ perY: {}, anyValid: false, yINs: [], ww: null, warnings: [] });
	let mounted = $state(false);
	// Backed by the session-lifetime compute memo, so a view switch (which destroys
	// and rebuilds this component) does not recompute unchanged inputs.
	const memo = nodeMemo(p, 'tableprocess');

	let yCols = $derived.by(() =>
		(p.args.yIN ?? []).map((id) => getColumnByIdLocal(id)).filter(Boolean)
	);
	let timeCol = $derived.by(() =>
		p.args.timeIN != null && p.args.timeIN !== -1 ? getColumnByIdLocal(p.args.timeIN) : null
	);
	// A new node's unit follows its data until the user picks one (unitAuto.svelte.js).
	useUnitAuto(
		p,
		() => yCols,
		() => !!timeCol
	);
	let outIds = $derived.by(() => {
		const ids = [];
		for (const key of Object.keys(p.args.out ?? {})) {
			if (p.args.out[key] >= 0) ids.push(p.args.out[key]);
		}
		return ids;
	});
	let yExcludeIds = $derived(outIds);
	let getHash = $derived.by(() => {
		let out = '';
		for (const col of yCols) out += col?.getDataHash ?? '';
		out += p.args.timeIN ?? -1;
		out += timeCol?.getDataHash ?? '';
		out += p.args.showWatsonWilliams ? 'ww' : '';
		out += p.args.unit ?? 'radians';
		out += p.args.period ?? 24;
		return out;
	});

	function recompute() {
		[rayleighData, p.args.valid] = rayleigh(p.args);
		// Surfaces on the canvas node too (CompactNode / TableProcessNode read tp.warnings).
		p.warnings = rayleighData?.warnings ?? [];
		// Record the result so a remount (a view switch rebuilds this component)
		// can restore it instead of running the analysis again.
		memo.hash = getHash;
		memo.payload = rayleighData;
	}

	$effect(() => {
		const h = getHash;
		if (!mounted) return;
		if (h !== memo.hash) untrack(() => recompute());
	});
	function restore(cached) {
		rayleighData = cached;
		p.warnings = cached?.warnings ?? [];
	}
	// Every mounted instance follows the shared result: with the node expanded on
	// the canvas AND selected in the control panel there are two, and only the
	// first to run the effect above computes (see computeMemo.js).
	$effect(() => memo.follow(getHash, restore));

	// Backfill + reconcile the fixed metric-key set (R/z/pvalue/F/ww_pvalue). F and
	// ww_pvalue were added when the Watson-Williams test was folded in, so older
	// Rayleigh sessions get those columns backfilled here.
	$effect(() => {
		p.args.yIN;
		if (!mounted) return;
		queueMicrotask(() =>
			untrack(() => {
				syncMetricOutColumns(p, METRIC_KEYS, (k) => METRIC_KEYS.includes(k));
				recompute();
			})
		);
	});

	onMount(() => {
		if (!p.args.out) p.args.out = {};
		syncMetricOutColumns(p, METRIC_KEYS, (k) => METRIC_KEYS.includes(k));
		// Nothing changed since this node last ran? Put the previous result back
		// rather than recomputing: rayleighData lives only in this component, so it
		// was lost when the view switch destroyed the last instance.
		restoreOrCompute(memo, getHash, restore, recompute);
		mounted = true;
	});

	let rows = $derived.by(() => {
		if (!rayleighData?.perY) return [];
		const namer = columnNamer();
		return (p.args.yIN ?? [])
			.filter((yId) => rayleighData.perY[yId])
			.map((yId) => ({
				yId,
				name: displayNameById(Number(yId), String(yId), namer),
				...rayleighData.perY[yId]
			}));
	});
	// Weighted (time-wired) mode ignores `unit` — the time column supplies the
	// angle directly — but always needs `period` to convert clock time to phase.
	let isWeighted = $derived(!!timeCol);
	// Watson-Williams is meaningless in timed mode (yIN holds values, not
	// angles) — rayleigh() already returns ww: null when timed, but guard here
	// too so the panel can distinguish "timed, unavailable" from "not enough
	// columns yet".
	let ww = $derived.by(() =>
		!isWeighted && p.args.showWatsonWilliams && rayleighData?.ww?.valid ? rayleighData.ww : null
	);
	const fmt = (v, dp = 3) => (Number.isFinite(v) ? v.toFixed(dp) : '—');
</script>

<div class="control-input-vertical">
	{#if !hideInputs}
		<ControlInput label="Time (optional)" associate={false}>
			<ColumnSelector bind:value={p.args.timeIN} excludeColIds={yExcludeIds} />
		</ControlInput>
		<!-- With a time wired the y values are weights (activity per sample), not angles. -->
		<ControlInput label={isWeighted ? 'Weights (y)' : 'Angles (y)'} associate={false}>
			<ColumnSelector multiple bind:value={p.args.yIN} excludeColIds={yExcludeIds} />
		</ControlInput>
	{/if}

	<div class="control-input-horizontal">
		{#if !isWeighted}
			<ControlInput label="Unit">
				<!-- Not bind:value: choosing a unit (even the one already shown) also makes it
				     the user's, in the same undo step. -->
				<select
					value={p.args.unit}
					onchange={(e) => {
						const unit = e.currentTarget.value;
						if (p.args.unitAuto) takeOverUnit(p, unit);
						else p.args.unit = unit;
					}}
				>
					<option value="radians">Radians</option>
					<option value="degrees">Degrees</option>
					<option value="hours">Clock hours</option>
				</select>
			</ControlInput>
		{/if}
		{#if isWeighted || p.args.unit === 'hours'}
			<ControlInput label="Period (h)">
				<NumberWithUnits bind:value={p.args.period} min="0.1" step="1" />
			</ControlInput>
		{/if}
	</div>
	{#if p.args.unitAuto && !isWeighted && yCols.length}
		<p class="unit-note">Unit read from the values. Choose another if it is wrong.</p>
	{/if}

	<div class="control-input">
		<label class="ww-toggle">
			<input type="checkbox" bind:checked={p.args.showWatsonWilliams} />
			Also run Watson-Williams test (equal mean direction across columns)
		</label>
	</div>
</div>

{#if rows.length}
	<div class="rayleigh-results">
		<!-- Only the table scrolls sideways (with an edge fade); the notes below wrap. -->
		<div
			class="rayleigh-table scroll-fade-x"
			{@attach scrollFade({ label: 'Rayleigh test results' })}
		>
			<table>
				<thead>
					<tr>
						<th>Series</th>
						<th>n</th>
						<th>R</th>
						<th>z</th>
						<th>p</th>
						<th>Mean angle</th>
						{#if isWeighted}
							<th>Acrophase</th>
						{/if}
					</tr>
				</thead>
				<tbody>
					{#each rows as r (r.yId)}
						<tr>
							<td>{r.name}</td>
							<td>{r.n}</td>
							<td>
								{fmt(r.R)}
								<StoreValueButton
									label="R"
									getter={() => r.R}
									{...storedValueNames('rayleigh_R', r.yId)}
									source="RayleighTest"
								/>
							</td>
							<td>{fmt(r.z, 2)}</td>
							<td>
								<span title={exactNumberText(r.pValue)}>{formatP(r.pValue)}</span>
								<StoreValueButton
									label="p"
									getter={() => r.pValue}
									{...storedValueNames('rayleigh_p', r.yId)}
									source="RayleighTest"
								/>
							</td>
							<td>{fmt(r.meanAngle, 3)}</td>
							{#if isWeighted}
								<td>
									{fmt(r.meanValue, 2)}
									<StoreValueButton
										label="Acrophase"
										getter={() => r.meanValue}
										{...storedValueNames('rayleigh_acrophase', r.yId)}
										source="RayleighTest"
									/>
								</td>
							{/if}
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
		{#each rayleighData.warnings ?? [] as w, wi (wi)}
			<p class="warn">{w}</p>
		{/each}
		<p class="rayleigh-hint">
			R is the mean resultant length (0 = uniform, 1 = perfectly clustered). A small p rejects
			uniformity: the angles have a preferred direction. Wire any port into <em>Compare groups</em>
			or a boxplot.
			{#if isWeighted}
				With a time column wired, each Y value weights its timestamp's angle (amplitude-weighted
				mean direction). <em>Unit</em> is ignored, and <em>Acrophase</em> reports the weighted mean time-of-peak
				in period units.
			{/if}
		</p>
	</div>
{:else if mounted}
	<p class="rayleigh-hint">Select one or more columns of angles.</p>
{/if}

{#if p.args.showWatsonWilliams}
	<details class="ww-panel" open>
		<summary class="ww-summary">Watson-Williams test</summary>
		{#if isWeighted}
			<p class="rayleigh-hint">
				Watson-Williams compares raw-angle columns; it is unavailable when a time is wired.
			</p>
		{:else if ww}
			<!-- Each value carries its store button, as the results table and the fit panels do;
			     a statistic and its button never break apart (or a number at "e-"). -->
			<p class="ww-stats">
				<span class="ww-stat"
					>F({ww.df1}, {ww.df2}) = {fmt(ww.F, 4)}<StoreValueButton
						label="F"
						getter={() => ww.F}
						defaultName="watson_williams_F"
						source="RayleighTest (Watson-Williams)"
					/></span
				>
				<span class="ww-stat"
					>p {pEquals(ww.pValue)}<StoreValueButton
						label="p-value"
						getter={() => ww.pValue}
						defaultName="watson_williams_p"
						source="RayleighTest (Watson-Williams)"
					/></span
				>
			</p>
			<p class="rayleigh-hint" style="opacity:0.8;">
				{ww.k} groups, N = {ww.N}; κ̂ = {fmt(ww.kappa, 3)}, correction β = {fmt(ww.beta, 3)}
			</p>
			<p class="rayleigh-hint">
				Tests whether the groups share a mean direction (needs 2+ columns). Assumes concentrated,
				similarly-dispersed samples (κ̂ ≳ 2); a small p means the mean angles differ.
			</p>
		{:else if mounted}
			<p class="rayleigh-hint">Select two or more columns of angles (one per group).</p>
		{/if}
	</details>
{/if}

<style>
	/* Same treatment as ChiSquared / GroupComparison so a warning reads the same
	   wherever it appears. */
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
	.rayleigh-results {
		margin-top: var(--space-2, 0.5rem);
		width: 100%;
		min-width: 0;
	}
	/* 8 px under the table whether a note or a warning comes first (their own top margins
	   are smaller and collapse into this one). */
	.rayleigh-table {
		overflow-x: auto;
		margin-bottom: var(--space-4);
	}
	.rayleigh-results table {
		border-collapse: collapse;
		font-size: 0.8rem;
		width: 100%;
	}
	.rayleigh-results th,
	.rayleigh-results td {
		border: 1px solid var(--color-lightness-90);
		padding: 0.2rem 0.4rem;
		text-align: right;
		white-space: nowrap;
	}
	.rayleigh-results th:first-child,
	.rayleigh-results td:first-child {
		text-align: left;
	}
	.unit-note {
		font-size: var(--font-xs);
		color: var(--color-text-muted);
		line-height: 1.4;
		margin: 0;
	}
	.ww-toggle {
		display: flex;
		align-items: center;
		gap: var(--space-2, 0.4rem);
		font-size: var(--font-sm);
	}
	.ww-panel {
		margin-top: var(--space-3, 0.6rem);
		font-size: 0.82rem;
	}
	.ww-panel p {
		margin: 0.14rem 0;
	}
	.ww-stats {
		display: flex;
		flex-wrap: wrap;
		column-gap: var(--space-5);
	}
	.ww-stat {
		white-space: nowrap;
	}
	.ww-summary {
		font-weight: 600;
		cursor: pointer;
		font-size: var(--font-sm);
	}
	.rayleigh-hint {
		font-size: var(--font-sm);
		opacity: 0.7;
		margin-top: var(--space-2, 0.5rem);
		line-height: 1.35;
	}
</style>
