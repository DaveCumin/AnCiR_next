<script module>
	// @ts-nocheck
	// Prewhitening: iterative Lomb-Scargle with sinusoid subtraction, for a weak rhythm beside a
	// strong one (utils/prewhitening.js has the method, its sources and its caveats). One set of
	// component metrics per y input, plus the fitted multi-component model and the residuals.
	import { columnNamer, displayNameOf } from '$lib/core/columnLabels.js';
	import {
		normalizeYInputs,
		migrateLegacyYIN,
		fillDefaults
	} from '$lib/tableProcesses/tpArgHelpers.js';
	import { writeOutputColumn } from '$lib/tableProcesses/outputColumns.js';
	import { writeResidual } from '$lib/tableProcesses/residualSupport.js';
	import { isInvalidValue } from '$lib/utils/stats.js';
	import {
		prewhiten,
		PREWHITEN_DEFAULTS,
		PREWHITEN_MAX_COMPONENTS
	} from '$lib/utils/prewhitening.js';
	import { applyPhaseReference, PHASE_REFERENCE_START } from '$lib/utils/phaseReference.js';
	import { resolveNodePhaseReference } from '$lib/tableProcesses/phaseReferenceSupport.js';
	import { withNewPhaseReference } from '$lib/tableProcesses/phaseReferenceAuto.svelte.js';
	import { LS_ALPHA_MAX } from '$lib/utils/lombScargleSignificance.js';

	const displayName = 'Prewhitening';

	const defaults = new Map([
		['xIN', { val: -1 }],
		['yIN', { val: [] }],
		// The period range searched at every step, and the requested grid step (x units: hours
		// for a time x). Lomb-Scargle adds grid points where the step is too coarse for the
		// record (periodogram.js lombScargleGrid), as the Rhythmicity Analysis node does.
		['periodMin', { val: PREWHITEN_DEFAULTS.periodMin }],
		['periodMax', { val: PREWHITEN_DEFAULTS.periodMax }],
		['periodStep', { val: PREWHITEN_DEFAULTS.periodStep }],
		// At most this many components (1 to PREWHITEN_MAX_COMPONENTS); each has its own ports.
		['maxComponents', { val: PREWHITEN_DEFAULTS.maxComponents }],
		// Stop when the residual peak's false-alarm probability is not below alpha.
		['alpha', { val: PREWHITEN_DEFAULTS.alpha }],
		// Refit every component found so far, all periods free, at each step (Period04's
		// simultaneous least-squares fit), or keep each as first fitted.
		['refitAll', { val: PREWHITEN_DEFAULTS.refitAll }],
		// What hour 0 means for the acrophases: see utils/phaseReference.js.
		['phaseReference', { val: PHASE_REFERENCE_START }],
		[
			'out',
			{
				// Scalar metrics, one value per y input. The per-component ports
				// (period_c<k>, ...) follow maxComponents (prewhiteningComponentKeys).
				n_components: { val: -1 },
				mesor: { val: -1 }
			}
		],
		['valid', { val: false }],
		['forcollected', { val: true }],
		['collectedType', { val: 'prewhitening' }],
		['preProcesses', { val: [] }],
		['tableProcesses', { val: [] }]
	]);

	/** The metrics each component has, on ports `<metric>_c<k>`. */
	export const COMPONENT_METRICS = ['period', 'amplitude', 'acrophase', 'power', 'fap'];
	const COMPONENT_KEY_RE = /^(period|amplitude|acrophase|power|fap)_c\d+$/;
	/** The metric keys that do not depend on maxComponents. */
	export const FIXED_METRIC_KEYS = ['n_components', 'mesor'];

	/** True for a per-component metric out-key (`period_c2`, ...). */
	export function isPrewhiteningComponentKey(key) {
		return COMPONENT_KEY_RE.test(key);
	}

	/** The number of components the node looks for: maxComponents, clamped to 1..10. */
	export function prewhiteningComponentCount(args) {
		const n = Math.trunc(Number(args?.maxComponents));
		if (!Number.isFinite(n)) return PREWHITEN_DEFAULTS.maxComponents;
		return Math.max(1, Math.min(PREWHITEN_MAX_COMPONENTS, n));
	}

	/**
	 * The per-component metric out-keys for these args, component by component.
	 * @param {object} args
	 * @returns {string[]}
	 */
	export function prewhiteningComponentKeys(args) {
		const keys = [];
		for (let k = 1; k <= prewhiteningComponentCount(args); k++) {
			for (const m of COMPONENT_METRICS) keys.push(`${m}_c${k}`);
		}
		return keys;
	}

	export const definition = {
		displayName,
		defaults,
		// Param-dependent metric ports (seeded by the MCP engine, reconciled by the component).
		paramOutKeys: prewhiteningComponentKeys,
		// The arg that adds or removes those ports: one undo step with its reconcile.
		outputShapingArgs: ['maxComponents'],
		// A new node on a time x reports its acrophases as clock time (phaseReferenceAuto).
		newNodeArgs: withNewPhaseReference(),
		func: prewhitening,
		columnIdFields: { scalar: ['xIN'], array: ['yIN'] },
		yOutKeyPrefix: 'prewhitenfit_',
		nodeSpec: {
			id: 'tableprocess.prewhitening',
			inputs: [
				{ name: 'xIN', kind: 'column', cardinality: 'one' },
				{ name: 'yIN', kind: 'column', cardinality: 'many' }
			],
			outputs: [
				{
					name: 'prewhitenfit_*',
					kind: 'column',
					cardinality: 'many',
					dynamicPrefix: 'prewhitenfit_'
				},
				{ name: 'resid_*', kind: 'column', cardinality: 'many', dynamicPrefix: 'resid_' },
				{ name: 'n_components', kind: 'column', cardinality: 'one', metric: true },
				{ name: 'mesor', kind: 'column', cardinality: 'one', metric: true },
				...COMPONENT_METRICS.map((m) => ({
					name: `${m}_c*`,
					kind: 'column',
					cardinality: 'many',
					dynamicPrefix: `${m}_c`,
					metric: true
				}))
			]
		}
	};

	/**
	 * The node's warning for alpha outside (0, LS_ALPHA_MAX], or ''. Lomb-Scargle's Baluev
	 * false-alarm probability is only inverted up to that level elsewhere in the app, and a
	 * stopping level above it would keep noise.
	 */
	export function prewhiteningAlphaWarning(args) {
		const a = Number(args?.alpha);
		if (args?.alpha == null || (a > 0 && a <= LS_ALPHA_MAX)) return '';
		return `Alpha ${args.alpha} is outside (0, ${LS_ALPHA_MAX}], so the search uses 0.05.`;
	}

	/** The stop reason in words. */
	export function stopSentence(r, unit = ' h') {
		if (!r) return '';
		if (r.stopReason === 'alpha') {
			const s = r.steps[r.steps.length - 1];
			return `Stopped: the next residual peak (${Number(s.gridPeriod.toFixed(2))}${unit}, p = ${formatP(s.fap)}) is not below alpha.`;
		}
		if (r.stopReason === 'max') return 'Stopped: the maximum number of components was reached.';
		if (r.stopReason === 'noPeak') return 'Stopped: the residuals have no periodogram peak.';
		return 'Stopped: too few points for another component.';
	}

	function formatP(p) {
		if (!Number.isFinite(p)) return 'n/a';
		return p < 0.001 ? p.toExponential(1) : p.toFixed(3);
	}

	export function evaluatePrewhitening(argsIN) {
		const xCol = argsIN.xIN >= 0 ? getColumnById(argsIN.xIN) : null;
		const yINs = normalizeYInputs(argsIN.yIN);
		const warnings = [];
		const alphaWarning = prewhiteningAlphaWarning(argsIN);
		if (alphaWarning) warnings.push(alphaWarning);
		const opts = {
			periodMin: Number(argsIN.periodMin ?? PREWHITEN_DEFAULTS.periodMin),
			periodMax: Number(argsIN.periodMax ?? PREWHITEN_DEFAULTS.periodMax),
			periodStep: Number(argsIN.periodStep ?? PREWHITEN_DEFAULTS.periodStep),
			maxComponents: prewhiteningComponentCount(argsIN),
			alpha: alphaWarning
				? PREWHITEN_DEFAULTS.alpha
				: Number(argsIN.alpha ?? PREWHITEN_DEFAULTS.alpha),
			refitAll: argsIN.refitAll !== false
		};
		const perY = {};
		let anyValid = false;
		const t = xCol ? (xCol.type === 'time' ? xCol.hoursSinceStart : xCol.getData()) : null;
		const phaseRef = resolveNodePhaseReference(argsIN, xCol);
		if (phaseRef.warning) warnings.push(phaseRef.warning);
		const rangeOk =
			opts.periodMin > 0 &&
			opts.periodMax > opts.periodMin &&
			opts.periodStep > 0 &&
			Number.isFinite(opts.periodMax);
		if (!rangeOk && t) {
			warnings.push(
				'The period range needs 0 < minimum < maximum and a positive step; nothing was computed.'
			);
		}
		let namer = null;
		if (t && t.length && rangeOk) {
			for (const yId of yINs) {
				const yCol = yId >= 0 ? getColumnById(yId) : null;
				const y = yCol?.getData();
				if (!y || !y.length) continue;
				const r = prewhiten(t, y, opts);
				const name = displayNameOf(yCol, (namer ??= columnNamer())) || `column ${yId}`;
				if (r.nObs < 5) {
					warnings.push(`${name}: fewer than 5 rows with both x and y; nothing was fitted.`);
					continue;
				}
				const components = r.components.map((c) => ({
					...c,
					acrophase: applyPhaseReference(c.acrophase, phaseRef, c.period)
				}));
				// The model at every input x from the first row with data to the last (through gaps,
				// so the curve is drawn across them), NaN where x is missing and on the blank rows
				// before the first value and after the last, so the column pairs row by row with the
				// input and a series shorter than its clock gets no curve past its own data.
				let first = -1;
				let last = -1;
				for (let i = 0; i < t.length; i++) {
					if (isInvalidValue(t[i]) || isInvalidValue(y[i])) continue;
					if (first < 0) first = i;
					last = i;
				}
				const blankAt = (v, i) => i < first || i > last || isInvalidValue(v);
				const fitted = Array.from(t, (v, i) => (blankAt(v, i) ? NaN : r.model(Number(v)))); // Number-ok: checked on the left
				perY[yId] = { ...r, components, fitted, y };
				anyValid = true;
			}
		}
		return { perY, yINs, anyValid, warnings, phaseRef, t, opts };
	}

	function writePrewhiteningOutputs(argsIN, result) {
		const processHash = crypto.randomUUID();
		const { perY, yINs, t } = result;
		const out = argsIN.out ?? {};
		const val = (yId, fn) => {
			const r = perY[yId];
			return r ? fn(r) : NaN;
		};
		writeOutputColumn(
			out.n_components,
			yINs.map((yId) => val(yId, (r) => r.components.length)),
			{ processHash }
		);
		writeOutputColumn(
			out.mesor,
			yINs.map((yId) => val(yId, (r) => r.mesor)),
			{ processHash }
		);
		for (let k = 1; k <= prewhiteningComponentCount(argsIN); k++) {
			for (const m of COMPONENT_METRICS) {
				const arr = yINs.map((yId) => val(yId, (r) => r.components[k - 1]?.[m] ?? NaN));
				writeOutputColumn(out[`${m}_c${k}`], arr, { processHash });
			}
		}
		for (const yId of yINs) {
			const r = perY[yId];
			writeOutputColumn(out['prewhitenfit_' + yId], r ? r.fitted : [], { processHash });
			if (r) writeResidual(out['resid_' + yId], r.fitted, r.y, t, processHash);
			else writeOutputColumn(out['resid_' + yId], [], { processHash });
		}
	}

	export async function prewhitening(argsIN) {
		const result = evaluatePrewhitening(argsIN);
		if (result.anyValid) writePrewhiteningOutputs(argsIN, result);
		return [result, result.anyValid];
	}
</script>

<script>
	// @ts-nocheck
	import ColumnSelector from '$lib/components/inputs/ColumnSelector.svelte';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import NumberWithUnits from '$lib/components/inputs/NumberWithUnits.svelte';
	import PhaseReferenceSelect from '$lib/components/inputs/PhaseReferenceSelect.svelte';
	import { provideStoredValueOwner } from '$lib/core/storedValueClaims.js';
	import { getColumnById } from '$lib/core/Column.svelte';
	import { nodeMemo } from '$lib/core/computeMemo.js';
	import { syncMetricOutColumns } from '$lib/tableProcesses/metricOutputs.js';
	import { useMultiYTP } from '$lib/tableProcesses/useMultiYTP.svelte.js';
	import { usePhaseReferenceAuto } from '$lib/tableProcesses/phaseReferenceAuto.svelte.js';
	import { onMount, untrack } from 'svelte';
	import LoadingSpinner from '$lib/components/LoadingSpinner.svelte';
	import ErrorBox from '$lib/components/reusables/ErrorBox.svelte';
	import { createComputeRunner } from '$lib/core/asyncCompute.js';
	import { clearOutputColumns } from '$lib/tableProcesses/outputColumns.js';
	import { scrollFade } from '$lib/utils/scrollFade.js';
	import { useNodeResultTables } from '$lib/core/nodeResultTables.svelte.js';
	import {
		showNodeResultTable,
		saveStaticDataAsCSV
	} from '$lib/components/plotbits/helpers/save.svelte.js';
	import { clockCacheKey } from '$lib/core/columnTimeZone.js';
	import { clockHHMM } from '$lib/utils/clockTimeFormat.js';
	import { displayNameById } from '$lib/core/columnLabels.js';

	let { p = $bindable(), hideInputs = false } = $props();
	provideStoredValueOwner('tp', () => p?.id);

	migrateLegacyYIN(p.args);
	fillDefaults(p.args, defaults);

	let pwData = $state();
	let mounted = $state(false);
	let calculating = $state(false);
	let calcError = $state(null);

	const { syncYColumns, initYColumns } = useMultiYTP(p, 'prewhitenfit_', 'prewhitened_');
	const { syncYColumns: syncResidColumns, initYColumns: initResidColumns } = useMultiYTP(
		p,
		'resid_',
		'resid_'
	);

	let xIN_col = $derived.by(() => (p.args.xIN >= 0 ? getColumnById(p.args.xIN) : null));
	usePhaseReferenceAuto(p, () => xIN_col);

	let getHash = $derived.by(() => {
		let out = '';
		out += xIN_col?.getDataHash;
		for (const yId of p.args.yIN ?? []) {
			const col = yId >= 0 ? getColumnById(yId) : null;
			out += ':' + (col?.getDataHash ?? '');
		}
		out += '|' + p.args.periodMin + '|' + p.args.periodMax + '|' + p.args.periodStep;
		out += '|' + p.args.maxComponents + '|' + p.args.alpha + '|' + (p.args.refitAll !== false);
		out +=
			'|' +
			p.args.phaseReference +
			(p.args.phaseReference === 'clock' ? '@' + clockCacheKey(xIN_col) : '');
		return out;
	});

	const memo = nodeMemo(p, 'tableprocess');
	$effect(() => {
		if (pwData !== undefined) memo.payload = pwData;
	});
	function restore(cached) {
		pwData = cached;
	}
	$effect(() => memo.follow(getHash, restore));

	$effect(() => {
		const dataHash = getHash;
		if (!mounted) return;
		if (memo.hash !== dataHash) {
			memo.hash = dataHash;
			untrack(() => recalculate());
		}
	});

	// Reconcile the per-y fitted and residual columns when the y inputs change. Deferred out
	// of the effect: new Column() under an active reaction goes inert (derived_inert).
	$effect(() => {
		p.args.yIN;
		if (!mounted) return;
		queueMicrotask(() =>
			untrack(() => {
				if (syncYColumns() | syncResidColumns()) recalculate();
			})
		);
	});

	function syncPrewhiteningMetricColumns() {
		return syncMetricOutColumns(
			p,
			[...FIXED_METRIC_KEYS, ...prewhiteningComponentKeys(p.args)],
			(k) => FIXED_METRIC_KEYS.includes(k) || isPrewhiteningComponentKey(k)
		);
	}

	// The per-component ports follow maxComponents (deferred for the same reason).
	$effect(() => {
		void p.args.maxComponents;
		if (!mounted) return;
		// A half-typed count keeps the ports and their wires until it is a number again.
		if (!(Number(p.args.maxComponents) >= 1)) return;
		queueMicrotask(() =>
			untrack(() => {
				if (syncPrewhiteningMetricColumns()) recalculate();
			})
		);
	});

	const runner = createComputeRunner({
		memo,
		// Published to the memo by the run itself, so a result still lands when this
		// instance is destroyed mid-compute (computeMemo.js).
		payload: () => pwData,
		node: p,
		label: 'Prewhitening',
		setBusy: (v) => (calculating = v),
		setError: (m) => (calcError = m)
	});
	function recalculate() {
		runner.run(
			untrack(() => getHash),
			() => untrack(() => prewhitening(p.args)),
			([data, valid]) => {
				pwData = data;
				p.warnings = data?.warnings ?? [];
				p.args.valid = valid;
			},
			() => {
				pwData = undefined;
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
		let needsCompute = false;
		if (syncPrewhiteningMetricColumns()) needsCompute = true;
		if (initYColumns()) needsCompute = true;
		if (initResidColumns()) needsCompute = true;
		const restoredFromMemo = memo.has(getHash);
		if (restoredFromMemo && !needsCompute) restore(memo.payload);
		const hasInputs = p.args.xIN >= 0 && (p.args.yIN ?? []).some((id) => id >= 0);
		if (hasInputs && (needsCompute || !restoredFromMemo)) recalculate();
		mounted = true;
	});

	const xIsTime = $derived(xIN_col?.type === 'time');
	const unit = $derived(xIsTime ? ' h' : '');
	const clock = $derived(!!pwData?.phaseRef?.clock);
	const fmt = (v, dp = 3) => (Number.isFinite(v) ? Number(v.toFixed(dp)).toString() : '–');
	const fmtP = (v) => (Number.isFinite(v) ? (v < 0.001 ? v.toExponential(1) : v.toFixed(3)) : '–');

	let series = $derived.by(() => {
		if (!pwData?.perY) return [];
		const namer = columnNamer();
		return (p.args.yIN ?? [])
			.filter((yId) => pwData.perY[yId])
			.map((yId) => ({
				yId,
				name: displayNameById(Number(yId), String(yId), namer),
				...pwData.perY[yId]
			}));
	});

	function getComponentsTable() {
		const headers = [
			'column',
			'component',
			'period',
			'amplitude',
			'acrophase',
			'power',
			'fap',
			'mesor'
		];
		const rows = [];
		for (const s of series) {
			s.components.forEach((c, i) =>
				rows.push([s.name, i + 1, c.period, c.amplitude, c.acrophase, c.power, c.fap, s.mesor])
			);
		}
		return { headers, rows };
	}
	useNodeResultTables(() => `tableprocess_${p.id}`, {
		components: {
			title: 'Prewhitening components',
			get: () => (series.length ? getComponentsTable() : null)
		}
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
		<ControlInput label={`Min period${unit ? ' (h)' : ''}`}>
			<NumberWithUnits bind:value={p.args.periodMin} min="0.001" step="1" />
		</ControlInput>
		<ControlInput label={`Max period${unit ? ' (h)' : ''}`}>
			<NumberWithUnits bind:value={p.args.periodMax} min="0.001" step="1" />
		</ControlInput>
	</div>
	<ControlInput label={`Period step${unit ? ' (h)' : ''}`}>
		<NumberWithUnits bind:value={p.args.periodStep} min="0.0001" step="0.01" />
	</ControlInput>
	<div class="control-input-horizontal">
		<ControlInput label="Max components">
			<NumberWithUnits bind:value={p.args.maxComponents} min="1" max="10" step="1" />
		</ControlInput>
		<ControlInput label="Alpha">
			<NumberWithUnits bind:value={p.args.alpha} min="0.0001" max="0.5" step="0.01" />
		</ControlInput>
	</div>
	<div class="control-input-horizontal">
		<label
			class="control-input-checkbox"
			title="At each step, refit every component found so far together, all periods free"
		>
			<input type="checkbox" bind:checked={p.args.refitAll} />
			<span class="ci-label">Refit all components</span>
		</label>
	</div>
	<div class="control-input-horizontal">
		<PhaseReferenceSelect bind:value={p.args.phaseReference} owner={p} {xIsTime} xCol={xIN_col} />
	</div>
</div>

{#if calculating}
	<LoadingSpinner />
{:else if calcError}
	<ErrorBox title="The analysis failed." message={calcError} onretry={recalculate} />
{:else if series.length}
	<div class="pw-results">
		{#each series as s (s.yId)}
			<p class="pw-series">
				{s.name}: {s.components.length} component{s.components.length === 1 ? '' : 's'}
			</p>
			{#if s.components.length}
				<div
					class="pw-table scroll-fade-x"
					{@attach scrollFade({ label: `Prewhitening components of ${s.name}` })}
				>
					<table>
						<thead>
							<tr>
								<th>#</th>
								<th>Period{unit}</th>
								<th>Amplitude</th>
								<th>Acrophase{unit}</th>
								<th>Power</th>
								<th>p at discovery</th>
							</tr>
						</thead>
						<tbody>
							{#each s.components as c, i (i)}
								<tr>
									<td>{i + 1}</td>
									<td>{fmt(c.period)}</td>
									<td>{fmt(c.amplitude)}</td>
									<td>
										{fmt(c.acrophase, 2)}{#if clock && Number.isFinite(c.acrophase)}
											({clockHHMM(c.acrophase)}){/if}
									</td>
									<td>{fmt(c.power, 1)}</td>
									<td>{fmtP(c.fap)}</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			{/if}
			<p class="pw-hint">{stopSentence(s, unit)}</p>
		{/each}
		{#each pwData?.warnings ?? [] as w, wi (wi)}
			<p class="warn">{w}</p>
		{/each}
		<div class="pw-actions">
			<button
				type="button"
				class="tp-stat-btn"
				onclick={() =>
					showNodeResultTable({
						sourceNodeId: `tableprocess_${p.id}`,
						resultKey: 'components',
						title: 'Prewhitening components',
						get: getComponentsTable
					})}>Open full table</button
			>
			<button
				type="button"
				class="tp-stat-btn"
				onclick={() => {
					const { headers, rows } = getComponentsTable();
					saveStaticDataAsCSV('prewhitening_components', headers, rows);
				}}>Download CSV</button
			>
		</div>
		<p class="pw-hint">
			Each p is the false-alarm probability of a residual peak (Baluev 2008), computed as if the
			earlier components had not been chosen and fitted, so it is optimistic for every component
			after the first. Confirm a weak component with the Surrogate Test node or more data.
		</p>
	</div>
{:else if mounted}
	{#each pwData?.warnings ?? [] as w, wi (wi)}
		<p class="warn">{w}</p>
	{/each}
	<p class="pw-hint">Select a time column and one or more value columns.</p>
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
	.pw-results {
		margin-top: var(--space-2, 0.5rem);
		width: 100%;
		min-width: 0;
	}
	.pw-series {
		font-size: var(--font-sm);
		font-weight: 600;
		margin: var(--space-2) 0 var(--space-1);
	}
	.pw-table {
		overflow-x: auto;
	}
	.pw-results table {
		border-collapse: collapse;
		font-size: var(--font-xs);
		width: 100%;
	}
	.pw-results th,
	.pw-results td {
		border: 1px solid var(--color-lightness-90);
		padding: 0.2rem 0.4rem;
		text-align: right;
		white-space: nowrap;
		font-variant-numeric: tabular-nums;
	}
	.pw-results th:first-child,
	.pw-results td:first-child {
		text-align: left;
	}
	.pw-actions {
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
	.pw-hint {
		font-size: var(--font-xs);
		opacity: 0.7;
		margin-top: var(--space-2, 0.5rem);
		line-height: 1.35;
	}
</style>
