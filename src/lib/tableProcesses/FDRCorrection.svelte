<script module>
	// FDR / multiple-comparison correction — takes a column of raw p-values and
	// returns adjusted p-values plus a reject flag.
	//
	// The input shape already exists in the app: metric out-keys hold ONE VALUE PER
	// Y INPUT, so a Cosinor wired to 20 y-columns already emits a `pvalue` column
	// with 20 rows. That column is exactly what this node corrects.
	//
	// To correct several families together as one, collect them into a single
	// column first (CollectColumns); correcting each column separately and calling
	// the result "the" FDR would understate the true multiplicity.
	import { core } from '$lib/core/core.svelte';
	import { writeOutputColumn } from '$lib/tableProcesses/outputColumns.js';
	import { nodeMemo } from '$lib/core/computeMemo.js';
	import { getColumnById } from '$lib/core/Column.svelte';
	import {
		pAdjust,
		PADJUST_METHODS,
		isOutOfRangeP,
		normalisePAdjustMethod
	} from '$lib/utils/pAdjust.js';

	const displayName = 'FDR Correction';

	// Below this the correction is dominated by the family being tiny.
	const SMALL_FAMILY = 5;

	const defaults = new Map([
		['xIN', { val: -1 }], // the column of raw p-values
		['method', { val: 'benjamini-hochberg' }],
		['alpha', { val: 0.05 }],
		['out', { padj: { val: -1 }, reject: { val: -1 } }],
		['valid', { val: false }]
	]);

	/**
	 * Adjust the input column's p-values.
	 *
	 * Missing / non-numeric / out-of-range entries stay MISSING and are excluded from n, so a
	 * test that failed to run never tightens the correction applied to the ones
	 * that did.
	 *
	 * @returns {[{padj:number[], reject:(number|null)[], nTested:number, nSignificant:number}, boolean]}
	 */
	export function fdrcorrection(argsIN) {
		const empty = { padj: [], reject: [], nTested: 0, nSignificant: 0 };
		const xId = argsIN.xIN;
		if (xId == null || xId === -1) return [empty, false];
		const col = getColumnById(xId);
		if (!col) return [empty, false];

		const data = col.getData() ?? [];
		if (data.length === 0) return [empty, false];

		// A legacy or R-style name ("BH", "fdr_by") is the method it names (normaliseArgs does the
		// same to the saved args on load). An unknown name is refused, never read as BH: a session
		// asking for Benjamini-Yekutieli used to get Benjamini-Hochberg without a word.
		const method = normalisePAdjustMethod(argsIN.method ?? 'benjamini-hochberg');
		if (!PADJUST_METHODS.includes(method)) {
			return [
				{
					...empty,
					warnings: [
						`Unknown correction method "${argsIN.method}". Choose one of the methods listed.`
					]
				},
				false
			];
		}
		const alpha = Number.isFinite(Number(argsIN.alpha)) ? Number(argsIN.alpha) : 0.05;

		const padj = pAdjust(data, method);
		const reject = padj.map((p) => (Number.isFinite(p) ? (p < alpha ? 1 : 0) : null));
		const nTested = padj.filter(Number.isFinite).length;
		const nSignificant = reject.filter((r) => r === 1).length;

		writeOut(argsIN.out?.padj, padj, 'number');
		writeOut(argsIN.out?.reject, reject, 'number');

		const warnings = [];
		// With a handful of tests the FDR machinery barely bites, and the user
		// should see the family size rather than assume the column was the family.
		if (nTested > 0 && nTested < SMALL_FAMILY) {
			warnings.push(
				`Only ${nTested} p-value${nTested > 1 ? 's' : ''} in this family. FDR control is an expected-proportion guarantee and means little across so few tests. If these are part of a larger set of comparisons, correct them together (combine the columns first) rather than one column at a time.`
			);
		}
		if (padj.length !== nTested) {
			warnings.push(
				`${padj.length - nTested} of ${padj.length} entries were not usable p-values and were excluded from the correction (they stay blank rather than counting towards n).`
			);
		}
		// Named separately: a value outside [0, 1] usually means the wrong column is wired (a
		// statistic, an effect size), which a blank cell does not.
		const nOutOfRange = data.filter(isOutOfRangeP).length;
		if (nOutOfRange > 0) {
			warnings.push(
				`${nOutOfRange} ${nOutOfRange === 1 ? 'value lies' : 'values lie'} outside [0, 1], so ${nOutOfRange === 1 ? 'it is' : 'they are'} not a p-value and ${nOutOfRange === 1 ? 'was' : 'were'} treated as missing. Check that the input is a p-value column.`
			);
		}

		return [{ padj, reject, nTested, nSignificant, warnings }, nTested > 0];
	}

	function writeOut(outId, values, type) {
		writeOutputColumn(outId, values, { type, processHash: crypto.randomUUID() });
	}

	export const definition = {
		displayName,
		defaults,
		func: fdrcorrection,
		// Saved args in their current form: `method` as PADJUST_METHODS names it, from the legacy
		// and R-style aliases ("BH", "BY", "fdr_bh", "Holm"). Run by the TableProcess constructor
		// (every load and every new node) and by the engine before it checks select values.
		normaliseArgs(args) {
			if (args && 'method' in args) args.method = normalisePAdjustMethod(args.method);
		},
		columnIdFields: { scalar: ['xIN'] },
		nodeSpec: {
			id: 'tableprocess.fdrcorrection',
			inputs: [{ name: 'xIN', display: 'p-values', kind: 'column', cardinality: 'one' }],
			outputs: [
				{ name: 'padj', kind: 'column', cardinality: 'one' },
				{ name: 'reject', kind: 'column', cardinality: 'one' }
			]
		}
	};
</script>

<script>
	import ColumnSelector from '$lib/components/inputs/ColumnSelector.svelte';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import NumberWithUnits from '$lib/components/inputs/NumberWithUnits.svelte';
	import AttributeSelect from '$lib/components/inputs/AttributeSelect.svelte';
	import ColumnComponent from '$lib/core/Column.svelte';
	import { onMount, untrack } from 'svelte';

	let { p = $bindable() } = $props();

	let mounted = $state(false);
	// Undefined until computed or restored: the memo mirror below skips undefined, so a fresh
	// instance does not overwrite the cached result before onMount restores it.
	let summary = $state();
	// Part of the memo payload: a remount restores the panel's warnings with the counts.
	let warnings = $derived(summary?.warnings ?? []);

	let ownOutputIds = $derived(
		[p.args.out?.padj, p.args.out?.reject].filter((id) => id != null && id >= 0)
	);

	// Recompute on the input's DATA changing, not just its id: an upstream edit
	// changes the values while leaving the column id alone.
	let xCol = $derived(p.args.xIN >= 0 ? getColumnById(p.args.xIN) : null);
	let getHash = $derived.by(
		() => (xCol?.getDataHash ?? '') + '|m:' + p.args.method + '|a:' + p.args.alpha
	);
	// Backed by the session-lifetime compute memo, so a view switch (which destroys
	// and rebuilds this component) does not recompute unchanged inputs.
	const memo = nodeMemo(p, 'tableprocess');

	function recompute() {
		const [res, valid] = fdrcorrection(p.args);
		p.args.valid = valid;
		summary = {
			nTested: res.nTested,
			nSignificant: res.nSignificant,
			warnings: res.warnings ?? []
		};
		p.warnings = res.warnings ?? [];
	}

	// Mirror the panel state into the memo so the next mount can restore it.
	// Guarded on undefined: a fresh instance that has not computed yet must not
	// wipe a cached result another instance is still showing.
	$effect(() => {
		if (summary !== undefined) memo.payload = summary;
	});
	function restore(cached) {
		summary = cached;
	}
	// Every mounted instance follows the shared result: with the node expanded on
	// the canvas AND selected in the control panel there are two, and only the
	// first to run the compute effect claims the hash and computes (see
	// computeMemo.js).
	$effect(() => memo.follow(getHash, restore));

	$effect(() => {
		const h = getHash;
		if (!mounted) return;
		if (h !== memo.hash) {
			untrack(() => recompute());
			memo.hash = h;
		}
	});

	onMount(() => {
		// Put the previous result back before anything else: the compute effect
		// skips when nothing changed, and this state died with the last instance.
		const restored = memo.has(getHash);
		if (restored) restore(memo.payload);
		if (!p.args.out) p.args.out = {};
		const baked = p.args.out.padj >= 0 && core.rawData.get(p.args.out.padj)?.length > 0;
		if (restored) {
			// The memo's result is current: the saved outputs must not replace it (they
			// carry no warnings, and the mirror would cache them as this hash's result).
		} else if (baked) {
			p.args.valid = true;
			// The saved outputs only fill the panel until the compute effect runs; they are
			// never trusted as current (the file may predate a fix, or the inputs), so the memo
			// hash is not pinned here and the node recomputes from its inputs once mounted.
			const padj = core.rawData.get(p.args.out.padj) ?? [];
			const rej = core.rawData.get(p.args.out.reject) ?? [];
			summary = {
				nTested: padj.filter(Number.isFinite).length,
				nSignificant: rej.filter((r) => r === 1).length
			};
		} else {
			recompute();
		}
		mounted = true;
	});
</script>

<div class="section-row">
	<div class="tableProcess-label"><span>Input</span></div>
	<ControlInput label="p-values" associate={false}>
		<ColumnSelector bind:value={p.args.xIN} onChange={recompute} excludeColIds={ownOutputIds} />
	</ControlInput>
</div>

<div class="section-row">
	<div class="tableProcess-label"><span>Correction</span></div>
	<ControlInput label="Method">
		<AttributeSelect
			bind:value={p.args.method}
			options={PADJUST_METHODS}
			optionsDisplay={[
				'None (raw p)',
				'Bonferroni (FWER)',
				'Holm (FWER)',
				'Benjamini-Hochberg (FDR)',
				'Benjamini-Yekutieli (FDR, any dependence)'
			]}
		/>
	</ControlInput>
	<ControlInput label="alpha">
		<NumberWithUnits bind:value={p.args.alpha} onInput={recompute} min="0" max="1" step="0.01" />
	</ControlInput>
</div>

{#if p.args.method === 'benjamini-hochberg'}
	<p class="tp-hint">
		Benjamini-Hochberg controls the FDR under independence or positive dependence (PRDS). If your
		tests may be dependent in other ways, use Benjamini-Yekutieli.
	</p>
{/if}

{#if p.args.xIN >= 0 && p.args.valid}
	<p class="tp-hint">
		{summary?.nSignificant ?? 0} of {summary?.nTested ?? 0} significant at alpha = {p.args.alpha}.
	</p>
{/if}

{#if p.args.out?.padj >= 0}
	<details open>
		<summary class="section-details-summary">Adjusted p-values</summary>
		<ColumnComponent col={getColumnById(p.args.out.padj)} />
	</details>
{/if}
{#if p.args.out?.reject >= 0}
	<details>
		<summary class="section-details-summary">Reject (1 / 0)</summary>
		<ColumnComponent col={getColumnById(p.args.out.reject)} />
	</details>
{/if}
{#if !(p.args.xIN >= 0)}
	<p>Select a column of p-values to correct.</p>
{/if}

{#each warnings as w, wi (wi)}
	<p class="warn">{w}</p>
{/each}

<style>
	.tp-hint {
		font-size: var(--font-size-small, 0.8rem);
		color: var(--color-text-muted);
		margin: var(--space-2) 0;
	}
	/* Matches the other analysis nodes. */
	.warn {
		font-size: var(--font-xs);
		color: var(--color-warning-text);
		background: var(--color-warning-bg);
		border-radius: var(--radius-sm);
		padding: var(--space-1) var(--space-2);
		margin: var(--space-1) 0 0;
	}
</style>
