<script module>
	// @ts-nocheck
	// Correlation — every pairwise correlation among the wired columns, in tidy long form.
	//
	// Inputs: yIN (many columns, no x). Output: one ROW per unique pair (upper triangle,
	// diagonal excluded) — var_i, var_j, r, pvalue, n — as five fixed output columns of equal
	// length. Long form (not a wide matrix) so it composes: sort by |r|, filter r>0.7, feed a
	// table / FDR node / the correlation-heatmap plot.
	//
	// ONE method is chosen for the whole matrix so the cells are comparable. `auto` picks
	// Spearman if ANY input fails a Jarque-Bera normality check, else Pearson — the same
	// assumption-aware auto-selection GroupComparison uses. Maths lives in utils/correlation.js
	// (pure, Python-parity-checked); this file is wiring + the warnings surface.
	import { getColumnById } from '$lib/core/Column.svelte';
	import { bakeInputLabels } from '$lib/core/columnLabels.js';
	import { nodeMemo, restoreOrCompute } from '$lib/core/computeMemo.js';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import AttributeSelect from '$lib/components/inputs/AttributeSelect.svelte';
	import NumberWithUnits from '$lib/components/inputs/NumberWithUnits.svelte';
	import { writeOutputColumn } from '$lib/tableProcesses/outputColumns.js';
	import { fillDefaults, normalizeYInputs } from '$lib/tableProcesses/tpArgHelpers.js';
	import { correlationMatrix } from '$lib/utils/correlation.js';
	import { jarqueBeraNormality } from '$lib/tableProcesses/GroupComparison.svelte';
	import { formatNumber, formatP, pEquals } from '$lib/utils/formatNumber.js';
	import { pAdjust } from '$lib/utils/pAdjust.js';

	const displayName = 'Correlation';

	const OUT_KEYS = ['var_i', 'var_j', 'r', 'pvalue', 'padj', 'n', 'ciLow', 'ciHigh', 'significant'];

	const defaults = new Map([
		['yIN', { val: [] }],
		['method', { val: 'auto' }], // auto | pearson | spearman
		['alpha', { val: 0.05 }],
		[
			'out',
			{
				var_i: { val: -1 },
				var_j: { val: -1 },
				r: { val: -1 },
				pvalue: { val: -1 },
				// Holm (1979) adjusted p across every pair in the matrix. A k-column matrix
				// runs k(k-1)/2 tests, so the raw p alone overstates significance.
				padj: { val: -1 },
				n: { val: -1 },
				// Fisher z interval for r. Asymmetric about r by construction, which
				// is correct: r is bounded, so a symmetric interval would run past 1.
				ciLow: { val: -1 },
				ciHigh: { val: -1 },
				// 1/0 per pair: Holm-adjusted p < `alpha`. Matches FDRCorrection's
				// `reject` and NormalityTest's `normal`.
				significant: { val: -1 }
			}
		],
		['valid', { val: false }]
	]);

	/** Auto-select one method for the whole matrix, and gather the assumption warnings. */
	function chooseMethod(requested, columns, names) {
		const warnings = [];
		let method =
			requested === 'spearman' ? 'spearman' : requested === 'pearson' ? 'pearson' : 'pearson';

		if (requested === 'auto') {
			const nonNormal = [];
			for (let k = 0; k < columns.length; k++) {
				const jb = jarqueBeraNormality(columns[k]);
				if (jb.evaluable && jb.normal === false) nonNormal.push(names[k]);
			}
			if (nonNormal.length) {
				method = 'spearman';
				warnings.push(
					`Auto-selected Spearman: ${nonNormal.join(', ')} ${nonNormal.length === 1 ? 'is' : 'are'} non-normal by Jarque-Bera, so a rank correlation is safer than Pearson.`
				);
			}
		}
		return { method, warnings };
	}

	export function correlation(argsIN) {
		fillDefaults(argsIN, defaults);
		const yIds = normalizeYInputs(argsIN.yIN).filter(
			(id) => id != null && id !== -1 && getColumnById(id)
		);
		if (yIds.length < 2) return [null, false];

		const columns = yIds.map((id) => getColumnById(id).getData() ?? []);
		// The display names, baked into args for the ports and exported scripts.
		const names = bakeInputLabels(argsIN, yIds);

		const { method, warnings } = chooseMethod(argsIN.method ?? 'auto', columns, names);
		const alpha = Number.isFinite(Number(argsIN.alpha)) ? Number(argsIN.alpha) : 0.05;
		const raw = correlationMatrix(columns, names, method);
		// Holm (1979) step-down over the whole matrix, as R p.adjust(method = 'holm'). It controls
		// the family-wise error under any dependence, which matters here: the pairs share columns.
		// Uncomputable pairs (NaN p) stay NaN and do not count towards the family size.
		const padj = pAdjust(
			raw.map((row) => row.pvalue),
			'holm'
		);
		const rows = raw.map((row, i) => ({
			...row,
			padj: padj[i],
			significant: Number.isFinite(padj[i]) ? (padj[i] < alpha ? 1 : 0) : null
		}));

		// Aggregate, deduplicated result-quality warnings.
		const minN = Math.min(...rows.map((row) => row.n));
		if (Number.isFinite(minN) && minN < 10) {
			warnings.push(
				method === 'spearman'
					? `Small sample: at least one pair has only n = ${minN} usable points. Without ties the Spearman p is exact there (every ranking counted), but the power to detect a correlation is low.`
					: `Small sample: at least one pair has only n = ${minN} usable points; p-values are unreliable below ~10.`
			);
		}
		if (method === 'spearman' && rows.some((row) => row.tiesX || row.tiesY)) {
			warnings.push(
				'Tied values are present; the Spearman p-value is then the t approximation (the exact p needs untied data), which is approximate when there are many ties.'
			);
		}
		if (rows.some((row) => Number.isNaN(row.r))) {
			warnings.push(
				'Some pairs could not be computed (a column with no variance, or too few overlapping points) and are reported as NaN.'
			);
		}

		// Write outputs from the func so doProcess() (MCP engine + demo generator) bakes real
		// columns; writeOutputColumn no-ops on unwired (-1) keys, so pure-result callers are safe.
		const result = { rows, methodUsed: method, warnings };
		writeCorrelationOutputs(argsIN, result);
		return [result, true];
	}

	function writeCorrelationOutputs(argsIN, result) {
		if (!result?.rows) return;
		const processHash = crypto.randomUUID();
		const col = (key) => result.rows.map((row) => row[key]);
		writeOutputColumn(argsIN.out?.var_i, col('var_i'), { processHash, type: 'category' });
		writeOutputColumn(argsIN.out?.var_j, col('var_j'), { processHash, type: 'category' });
		writeOutputColumn(argsIN.out?.r, col('r'), { processHash });
		writeOutputColumn(argsIN.out?.pvalue, col('pvalue'), { processHash });
		writeOutputColumn(argsIN.out?.padj, col('padj'), { processHash });
		writeOutputColumn(argsIN.out?.n, col('n'), { processHash });
		writeOutputColumn(argsIN.out?.ciLow, col('ciLow'), { processHash });
		writeOutputColumn(argsIN.out?.ciHigh, col('ciHigh'), { processHash });
		writeOutputColumn(argsIN.out?.significant, col('significant'), { processHash });
	}

	export const definition = {
		displayName,
		defaults,
		func: correlation,
		columnIdFields: { scalar: [], array: ['yIN'] },
		nodeSpec: {
			id: 'tableprocess.correlation',
			inputs: [{ name: 'yIN', display: 'columns', kind: 'column', cardinality: 'many' }],
			outputs: OUT_KEYS.map((name) => ({ name, kind: 'column', cardinality: 'one' }))
		}
	};
</script>

<script>
	// @ts-nocheck
	import { scrollFade } from '$lib/utils/scrollFade.js';
	import { onMount, untrack } from 'svelte';
	import { saveStaticDataAsCSV } from '$lib/components/plotbits/helpers/save.svelte.js';
	import { mutationService } from '$lib/core/mutationService.js';
	import { core } from '$lib/core/core.svelte.js';
	let { p = $bindable() } = $props();
	let mounted = $state(false);
	let result = $state({ rows: [], methodUsed: 'pearson', warnings: [] });

	// "Open full table" — create a tableplot WIRED to the node's real output columns, not a
	// static snapshot. The old static-table spawner made a frozen viewer at a fixed (80,80)
	// with no edge to this node; a tableplot on the output columns is live (reflects
	// re-computation) AND connected — the graph draws real edges from the output ports to it
	// (ProcessNode gathers a tableplot's columnRefs). Placed downstream of this node.
	function openFullTable() {
		const outIds = OUT_KEYS.map((k) => p.args.out?.[k]).filter((id) => id != null && id >= 0);
		if (!outIds.length) return;
		const pos = core.nodeLayout?.[`tableprocess_${p.id}`] ?? { x: 200, y: 200 };
		mutationService.addPlot({
			name: 'Correlation table',
			type: 'tableplot',
			x: (pos.x ?? 0) + 360,
			y: pos.y ?? 0,
			width: 460,
			height: Math.min(460, 120 + (result.rows?.length ?? 0) * 26),
			plot: { columnRefs: [...outIds], showCol: outIds.map(() => true) }
		});
	}

	// In-node results, mirroring the other analysis nodes (GroupComparison etc.): show the
	// matrix so the numbers are readable without wiring a plot, plus the shared Open-full-table
	// / Download-CSV actions. The output PORTS still carry the same data for downstream wiring.
	const HEADERS = ['var_i', 'var_j', 'r', 'pvalue', 'padj', 'n'];
	// Numbers and p-values are formatted by the shared helper (utils/formatNumber.js): 4
	// significant figures, p to 3, scientific below 1e-4, and a p-value never shown as 0.
	const fmt = formatNumber;
	// getStaticData() rebuilds full-precision rows for the table/CSV helpers.
	const getTableData = () => ({
		headers: HEADERS,
		rows: (result.rows ?? []).map((row) => [
			row.var_i,
			row.var_j,
			row.r,
			row.pvalue,
			row.padj,
			row.n
		])
	});
	// Preview is sorted by |r| descending — the strongest relationships first.
	let previewRows = $derived(
		[...(result.rows ?? [])].sort((a, b) => (Math.abs(b.r) || 0) - (Math.abs(a.r) || 0)).slice(0, 8)
	);

	function recompute() {
		const [res, valid] = correlation(p.args);
		p.args.valid = valid;
		result = res ?? { rows: [], methodUsed: p.args.method, warnings: [] };
		p.warnings = result.warnings ?? [];
		// Record the result so a remount (a view switch rebuilds this component)
		// can restore it instead of running the analysis again.
		memo.hash = getHash;
		memo.payload = result;
	}

	// Track the DATA of every wired column, not just its id. Editing an upstream value changes
	// the column's `getDataHash` but not `yIN`, so an effect over `yIN` alone never re-fires —
	// that was the bug. Same pattern as Cosinor / GroupComparison.
	let getHash = $derived.by(() => {
		let out = String(p.args.method);
		for (const yId of p.args.yIN ?? []) {
			const col = yId >= 0 ? getColumnById(yId) : null;
			out += ':' + (col?.getDataHash ?? '');
		}
		// These change the result but were missing from this hash. While the memo
		// was component-local a view switch recomputed anyway and hid it; now that
		// the memo survives a remount, an omission here means an edit is ignored.
		out += '|' + p.args.alpha;
		return out;
	});

	onMount(() => {
		mounted = true;
		// Nothing changed since this node last ran? Put the previous result back
		// rather than recomputing: result lives only in this component, so it
		// was lost when the view switch destroyed the last instance.
		restoreOrCompute(
			memo,
			getHash,
			(cached) => {
				result = cached;
				p.warnings = cached?.warnings ?? [];
			},
			recompute
		);
	});

	// Backed by the session-lifetime compute memo, so a view switch (which destroys
	// and rebuilds this component) does not recompute unchanged inputs.
	const memo = nodeMemo(p, 'tableprocess');
	$effect(() => {
		const hash = getHash;
		if (!mounted) return;
		if (hash === memo.hash) return;
		memo.hash = hash;
		queueMicrotask(() => untrack(() => recompute()));
	});
</script>

<div class="control-input-vertical">
	<ControlInput label="Method">
		<AttributeSelect
			bind:value={p.args.method}
			options={['auto', 'pearson', 'spearman']}
			optionsDisplay={['Auto (normality-based)', 'Pearson (linear)', 'Spearman (rank / monotonic)']}
		/>
	</ControlInput>
	<ControlInput label="alpha">
		<NumberWithUnits bind:value={p.args.alpha} onInput={recompute} min="0" max="1" step="0.01" />
	</ControlInput>
	{#if result.rows.length}
		<p class="hint">
			{result.rows.length} pair{result.rows.length === 1 ? '' : 's'}, method:
			<strong>{result.methodUsed}</strong>. Quick-plot for the heatmap.
		</p>
		<details class="tp-output-panel" open>
			<summary class="tp-output-summary">Correlations</summary>
			<!-- Only the table scrolls sideways (with an edge fade), as in the CFI / NPCRA panels.
			     The pair name keeps a readable width and ellipsises; the row's title has it all. -->
			<div
				class="corr-table-wrap scroll-fade-x"
				{@attach scrollFade({ label: 'Correlation table' })}
			>
				<table class="corr-table">
					<thead>
						<tr><th>Pair</th><th>r</th><th>p</th><th title="Holm-adjusted p">p adj</th></tr>
					</thead>
					<tbody>
						{#each previewRows as row (row.var_i + '\u0000' + row.var_j)}
							<tr
								title={`${row.var_i} ~ ${row.var_j}: r=${fmt(row.r)}, p ${pEquals(row.pvalue)}, Holm-adjusted p ${pEquals(row.padj)}, n=${row.n}`}
							>
								<td class="pair"><span class="pair-name">{row.var_i} ~ {row.var_j}</span></td>
								<td class="num">{fmt(row.r)}</td>
								<td class="num">{formatP(row.pvalue)}</td>
								<td class="num">{formatP(row.padj)}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
			{#if result.rows.length > previewRows.length}
				<p class="more">+{result.rows.length - previewRows.length} more; open the full table.</p>
			{/if}
			<div class="tp-stat-actions">
				<button class="tp-stat-btn" onclick={openFullTable}>Open full table</button>
				<button
					class="tp-stat-btn"
					onclick={() => {
						const { headers, rows } = getTableData();
						saveStaticDataAsCSV('correlation_matrix', headers, rows);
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
	/* Mirrors GroupComparison's tp-output-panel so the analysis nodes read consistently. */
	.tp-output-panel {
		/* Bounded to the panel, as NormalityTest's: otherwise it keeps its content width and
		   the table's scroll box never gets narrower than the table. */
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
		overflow-y: auto;
		overflow-x: hidden;
		scrollbar-gutter: stable;
	}
	.tp-output-summary {
		cursor: pointer;
		font-weight: 600;
		position: sticky;
		top: 0;
		background: var(--color-lightness-99);
		padding: 0.1rem 0;
	}
	/* The pair is the column that matters: table-layout:fixed with fixed numeric columns gave
	   it what was left, which in the panel was one letter ("C...") and broke the header into
	   "P / ai / r". Now the pair keeps 5rem, about 13 characters (ellipsis past that, full
	   name on hover, so r and p still show beside it),
	   headers and numbers never wrap, and a table wider than the panel scrolls sideways. */
	.corr-table-wrap {
		overflow-x: auto;
		margin-top: var(--space-1);
	}
	.corr-table {
		width: 100%;
		border-collapse: collapse;
	}
	.corr-table th {
		white-space: nowrap;
		text-align: right;
		font-weight: 600;
		color: var(--color-text-muted);
		padding: 0.1rem 0.3rem;
	}
	.corr-table th:first-child {
		text-align: left;
	}
	.corr-table td {
		padding: 0.1rem 0.3rem;
	}
	.corr-table .pair {
		text-align: left;
		min-width: 5rem;
	}
	.corr-table .pair-name {
		display: block;
		max-width: 5rem;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.corr-table .num {
		text-align: right;
		font-variant-numeric: tabular-nums;
	}
	.more {
		color: var(--color-text-muted);
		margin: var(--space-1) 0 0;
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
