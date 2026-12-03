<script module>
	// @ts-nocheck
	// Normality test — is each wired column drawn from a normal distribution?
	//
	// Many-column yIN → one row per variable: statistic, p-value, n, and a `normal` flag at the
	// chosen alpha. The flag says only whether normality was REJECTED: 1 (p >= alpha) means the
	// data are consistent with a normal distribution at this sample size, never that they are
	// normal (failing to reject is not evidence for the null). The stored key stays `normal` so
	// saved sessions and wires keep working; its label and description say what it means. Three tests (utils/normality.js, scipy-parity-checked):
	//   • Shapiro-Wilk (Royston): the default and most powerful; its p-value is validated for
	//     3 ≤ n ≤ 5000, so above that W is shown with a NaN p-value and a warning.
	//   • D'Agostino-Pearson K² (scipy normaltest) — omnibus skew + kurtosis, needs n ≥ 8.
	//   • Jarque-Bera — the same moment idea, valid down to n ≥ 3 but weaker in small samples.
	// Output is fixed long-form columns so it composes (filter non-normal, feed a table, etc.).
	import { formatNumber, formatP, pEquals } from '$lib/utils/formatNumber.js';
	import { bakeInputLabels } from '$lib/core/columnLabels.js';
	import { scrollFade } from '$lib/utils/scrollFade.js';
	import { getColumnById } from '$lib/core/Column.svelte';
	import { nodeMemo, restoreOrCompute } from '$lib/core/computeMemo.js';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import AttributeSelect from '$lib/components/inputs/AttributeSelect.svelte';
	import NumberWithUnits from '$lib/components/inputs/NumberWithUnits.svelte';
	import { writeOutputColumn } from '$lib/tableProcesses/outputColumns.js';
	import { fillDefaults, normalizeYInputs } from '$lib/tableProcesses/tpArgHelpers.js';
	import { normalityTest, SHAPIRO_MAX_N } from '$lib/utils/normality.js';

	const displayName = 'Normality Test';
	const OUT_KEYS = ['variable', 'statistic', 'pvalue', 'n', 'normal'];

	const defaults = new Map([
		['yIN', { val: [] }],
		['method', { val: 'shapiro' }], // shapiro | dagostino | jarquebera
		['alpha', { val: 0.05 }],
		['out', { ...Object.fromEntries(OUT_KEYS.map((k) => [k, { val: -1 }])) }],
		['valid', { val: false }]
	]);

	export function normalitytest(argsIN) {
		fillDefaults(argsIN, defaults);
		const yIds = normalizeYInputs(argsIN.yIN).filter(
			(id) => id != null && id !== -1 && getColumnById(id)
		);
		if (yIds.length === 0) return [null, false];

		const method =
			argsIN.method === 'jarquebera'
				? 'jarquebera'
				: argsIN.method === 'dagostino'
					? 'dagostino'
					: 'shapiro';
		const alpha = Number(argsIN.alpha) || 0.05;

		const warnings = [];
		// The display names, baked into args for the ports and exported scripts.
		const labels = bakeInputLabels(argsIN, yIds);
		const rows = yIds.map((id, i) => {
			const col = getColumnById(id);
			const { statistic, pvalue, n } = normalityTest(col.getData() ?? [], method);
			// `normal`: 1 = normality not rejected (consistent with normal), 0 = rejected
			// (non-normal), NaN = not evaluable. Not a claim that the data ARE normal.
			const normal = Number.isNaN(pvalue) ? NaN : pvalue >= alpha ? 1 : 0;
			return { variable: labels[i], statistic, pvalue, n, normal };
		});

		const minN = Math.min(...rows.map((r) => r.n).filter(Number.isFinite));
		if (method === 'dagostino' && Number.isFinite(minN) && minN < 20) {
			warnings.push(
				`Small sample: D'Agostino's kurtosis term is unreliable below n ≈ 20 (smallest here is ${minN}). Consider Shapiro-Wilk or treat the p-value cautiously.`
			);
		}
		// Above SHAPIRO_MAX_N the p-value is NaN by design (normality.js): W is still exact,
		// but Royston's p-value approximation is validated only up to n = 5000.
		const tooLarge = (r) => method === 'shapiro' && r.n > SHAPIRO_MAX_N;
		const large = rows.filter(tooLarge);
		if (large.length) {
			warnings.push(
				`No Shapiro-Wilk p-value above n = ${SHAPIRO_MAX_N.toLocaleString('en-US')} ` +
					`(${large.map((r) => `${r.variable}: n = ${r.n.toLocaleString('en-US')}`).join(', ')}). ` +
					`W is shown, but Royston's p-value approximation is only validated up to ` +
					`n = ${SHAPIRO_MAX_N.toLocaleString('en-US')}, and at this size any test flags trivial ` +
					`departures. Use D'Agostino-Pearson, and judge the shape from a Q-Q plot.`
			);
		}
		if (rows.some((r) => Number.isNaN(r.pvalue) && !tooLarge(r))) {
			warnings.push(
				'Some columns could not be tested (too few points, or no variance) and are reported as NaN.'
			);
		}
		const nonNormal = rows.filter((r) => r.normal === 0).map((r) => r.variable);
		if (nonNormal.length) {
			warnings.push(
				`Non-normal at α=${alpha}: ${nonNormal.join(', ')}. Prefer rank / non-parametric methods for ${nonNormal.length === 1 ? 'this variable' : 'these variables'}.`
			);
		}

		// Write outputs from the func so doProcess() (MCP engine + demo generator) bakes real
		// columns; writeOutputColumn no-ops on unwired (-1) keys, so pure-result callers are safe.
		const result = { rows, methodUsed: method, warnings };
		writeNormalityOutputs(argsIN, result);
		return [result, true];
	}

	function writeNormalityOutputs(argsIN, result) {
		if (!result?.rows) return;
		const processHash = crypto.randomUUID();
		const col = (key) => result.rows.map((r) => r[key]);
		writeOutputColumn(argsIN.out?.variable, col('variable'), { processHash, type: 'category' });
		writeOutputColumn(argsIN.out?.statistic, col('statistic'), { processHash });
		writeOutputColumn(argsIN.out?.pvalue, col('pvalue'), { processHash });
		writeOutputColumn(argsIN.out?.n, col('n'), { processHash });
		writeOutputColumn(argsIN.out?.normal, col('normal'), { processHash });
	}

	export const definition = {
		displayName,
		defaults,
		func: normalitytest,
		columnIdFields: { scalar: [], array: ['yIN'] },
		nodeSpec: {
			id: 'tableprocess.normalitytest',
			inputs: [{ name: 'yIN', display: 'columns', kind: 'column', cardinality: 'many' }],
			outputs: OUT_KEYS.map((name) => ({ name, kind: 'column', cardinality: 'one' }))
		}
	};

	const METHOD_LABEL = {
		shapiro: 'Shapiro-Wilk',
		dagostino: "D'Agostino-Pearson",
		jarquebera: 'Jarque-Bera'
	};
	// Numbers and p-values are formatted by the shared helper (utils/formatNumber.js): 4
	// significant figures, p to 3, scientific below 1e-4, and a p-value never shown as 0.
	const fmt = formatNumber;
</script>

<script>
	// @ts-nocheck
	import { onMount, untrack } from 'svelte';
	import ColumnSelector from '$lib/components/inputs/ColumnSelector.svelte';
	import { saveStaticDataAsCSV } from '$lib/components/plotbits/helpers/save.svelte.js';
	import { mutationService } from '$lib/core/mutationService.js';
	import { core } from '$lib/core/core.svelte.js';
	// `hideInputs` is set by TableProcess.svelte when the node is chained from another
	// analysis (its inputs are then wired for it), the same contract as the other nodes.
	let { p = $bindable(), hideInputs = false } = $props();
	let mounted = $state(false);

	// The node's own output columns must not be offered as inputs.
	let outIds = $derived(
		Object.values(p.args.out ?? {}).filter((id) => typeof id === 'number' && id >= 0)
	);
	let result = $state({ rows: [], methodUsed: 'dagostino', warnings: [] });

	const getTableData = () => ({
		headers: OUT_KEYS,
		rows: (result.rows ?? []).map((r) => OUT_KEYS.map((k) => r[k]))
	});

	function recompute() {
		const [res, valid] = normalitytest(p.args);
		p.args.valid = valid;
		result = res ?? { rows: [], methodUsed: p.args.method, warnings: [] };
		p.warnings = result.warnings ?? [];
		// Record the result so a remount (a view switch rebuilds this component)
		// can restore it instead of running the analysis again.
		memo.hash = getHash;
		memo.payload = result;
	}

	// Recompute when input DATA changes (getDataHash), not just when the ref list changes.
	let getHash = $derived.by(() => {
		let h = String(p.args.method) + ':' + String(p.args.alpha);
		for (const id of p.args.yIN ?? [])
			h += ':' + (id >= 0 ? (getColumnById(id)?.getDataHash ?? '') : '');
		return h;
	});
	function restore(cached) {
		result = cached;
		p.warnings = cached?.warnings ?? [];
	}
	onMount(() => {
		mounted = true;
		// Nothing changed since this node last ran? Put the previous result back
		// rather than recomputing: result lives only in this component, so it
		// was lost when the view switch destroyed the last instance.
		restoreOrCompute(memo, getHash, restore, recompute);
	});
	// Backed by the session-lifetime compute memo, so a view switch (which destroys
	// and rebuilds this component) does not recompute unchanged inputs.
	const memo = nodeMemo(p, 'tableprocess');
	$effect(() => {
		const hash = getHash;
		if (!mounted || hash === memo.hash) return;
		memo.hash = hash;
		queueMicrotask(() => untrack(recompute));
	});
	// Every mounted instance follows the shared result: with the node expanded on
	// the canvas AND selected in the control panel there are two, and only the
	// first to run the effect above computes (see computeMemo.js).
	$effect(() => memo.follow(getHash, restore));

	function openFullTable() {
		const outIds = OUT_KEYS.map((k) => p.args.out?.[k]).filter((id) => id != null && id >= 0);
		if (!outIds.length) return;
		const pos = core.nodeLayout?.[`tableprocess_${p.id}`] ?? { x: 200, y: 200 };
		mutationService.addPlot({
			name: 'Normality results',
			type: 'tableplot',
			x: (pos.x ?? 0) + 360,
			y: pos.y ?? 0,
			width: 520,
			height: Math.min(460, 120 + (result.rows?.length ?? 0) * 26),
			plot: { columnRefs: [...outIds], showCol: outIds.map(() => true) }
		});
	}
</script>

<div class="control-input-vertical">
	{#if !hideInputs}
		<ControlInput label="Columns to test" associate={false}>
			<ColumnSelector multiple bind:value={p.args.yIN} excludeColIds={outIds} />
		</ControlInput>
	{/if}
	<ControlInput label="Test">
		<AttributeSelect
			bind:value={p.args.method}
			options={['shapiro', 'dagostino', 'jarquebera']}
			optionsDisplay={[
				'Shapiro-Wilk (3 ≤ n ≤ 5000)',
				"D'Agostino-Pearson (n ≥ 8)",
				'Jarque-Bera (n ≥ 3)'
			]}
		/>
	</ControlInput>
	<ControlInput label="Significance (α)">
		<NumberWithUnits bind:value={p.args.alpha} min="0.0001" max="0.9999" step="0.01" />
	</ControlInput>
	{#if result.rows.length}
		<p class="hint">
			{result.rows.length} variable{result.rows.length === 1 ? '' : 's'}, test:
			<strong>{METHOD_LABEL[result.methodUsed]}</strong>.
		</p>
		<details class="tp-output-panel" open>
			<summary class="tp-output-summary">Results</summary>
			<div
				class="d-table-wrap scroll-fade-x"
				{@attach scrollFade({ label: 'Normality test results' })}
			>
				<table class="d-table">
					<thead>
						<tr
							><th>var</th><th>stat</th><th>p</th><th>n</th><th
								title="Whether normality was rejected at alpha. Not rejected means consistent with a normal distribution, not proven normal."
								>normality</th
							></tr
						>
					</thead>
					<tbody>
						{#each result.rows as row (row.variable)}
							<tr
								title={`${row.variable}: statistic=${fmt(row.statistic)}, p ${pEquals(row.pvalue)}, n=${row.n}`}
							>
								<td class="var"><span class="var-name">{row.variable}</span></td>
								<td class="num">{fmt(row.statistic)}</td>
								<td class="num">{formatP(row.pvalue)}</td>
								<td class="num">{row.n}</td>
								<td class="verdict" class:no={row.normal === 0} class:yes={row.normal === 1}>
									{row.normal === 1 ? 'not rejected' : row.normal === 0 ? 'rejected' : '—'}
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
			<div class="tp-stat-actions">
				<button class="tp-stat-btn" onclick={openFullTable}>Open full table</button>
				<button
					class="tp-stat-btn"
					onclick={() => {
						const { headers, rows } = getTableData();
						saveStaticDataAsCSV('normality_test', headers, rows);
					}}>Download CSV</button
				>
			</div>
		</details>
	{/if}
	{#each result.warnings as w, wi (wi)}
		<p class="warn">{w}</p>
	{/each}
</div>

<style>
	.hint {
		font-size: var(--font-xs);
		color: var(--color-text-muted);
		margin: var(--space-2) 0 0;
	}
	.warn {
		font-size: var(--font-xs);
		color: var(--color-warning-text);
		background: var(--color-warning-bg);
		border-radius: var(--radius-sm);
		padding: var(--space-1) var(--space-2);
		margin: var(--space-1) 0 0;
	}
	.tp-output-panel {
		/* The panel sits in a centred flex column (.control-input-vertical); without
		   these it keeps its content width and overflows both edges symmetrically. */
		align-self: stretch;
		min-width: 0;
		box-sizing: border-box;
		margin-top: var(--space-2);
		padding: var(--space-2);
		border: 1px solid var(--color-lightness-85);
		border-radius: var(--radius-sm);
		background: var(--color-lightness-99);
		font-size: var(--font-xs);
		line-height: 1.25;
	}
	.tp-output-panel[open] {
		max-height: 14rem;
		overflow: auto;
		scrollbar-gutter: stable;
	}
	/* In a canvas node's editor panel, which already scrolls (and fades its cut
	   edge), a second scroll box inside it cut its own last line in half. Let the
	   output flow and scroll with the panel instead. */
	:global(.process-editor-panel) .tp-output-panel[open] {
		max-height: none;
		overflow: visible;
		scrollbar-gutter: auto;
	}
	.tp-output-summary {
		cursor: pointer;
		font-weight: 600;
		position: sticky;
		top: 0;
		background: var(--color-lightness-99);
	}
	.d-table {
		width: 100%;
		border-collapse: collapse;
		margin-top: var(--space-1);
	}
	.d-table th {
		text-align: right;
		font-weight: 600;
		color: var(--color-text-muted);
		padding: 0.1rem 0.3rem;
	}
	.d-table th:first-child {
		text-align: left;
	}
	/* Scrolls sideways in a narrow panel instead of letting the browser wrap
	   numbers one character per line. */
	.d-table-wrap {
		overflow-x: auto;
	}
	.d-table th,
	.d-table td {
		padding: 0.1rem 0.3rem;
		white-space: nowrap;
	}
	.d-table .var {
		text-align: left;
	}
	/* Long names would push every statistic past the fold; clip them (the full
	   name is in the row tooltip and in the full table). A table cell ignores
	   max-width under auto layout, so the clip lives on an inline-block span. */
	.d-table .var-name {
		display: inline-block;
		max-width: 6.5rem;
		overflow: hidden;
		text-overflow: ellipsis;
		vertical-align: bottom;
	}
	.d-table .num {
		text-align: right;
		font-variant-numeric: tabular-nums;
	}
	.d-table .verdict {
		text-align: right;
		font-weight: 600;
	}
	.d-table .verdict.no {
		color: var(--color-warning-text);
	}
	.d-table .verdict.yes {
		color: var(--color-lightness-45);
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
