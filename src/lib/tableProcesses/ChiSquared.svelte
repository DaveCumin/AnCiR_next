<script module>
	// @ts-nocheck
	// Chi-squared test — goodness-of-fit or test of independence.
	//
	// Three modes (testType):
	//   • independence: two categorical columns (xIN = rows, yIN = columns). Cross-tabulated into
	//     a contingency table, then Pearson's χ² tests whether the two variables are associated.
	//     Yates' continuity correction is applied to 2×2 tables (matching scipy's default).
	//   • goodness: one column (xIN). A categorical column is tabulated into category counts and
	//     tested against a uniform expectation ("are the categories equally frequent?"); a numeric
	//     column is read directly as observed counts.
	//   • fisher: Fisher's EXACT test on a 2x2 table (xIN = rows, yIN = columns). Same question as
	//     independence, but exact at any sample size rather than relying on a large-sample
	//     approximation — which is what the independence mode's own "expected count below 5"
	//     warning has always been pointing at. Reports a p-value and the sample odds ratio; df is
	//     NaN because an exact test has no degrees of freedom.
	//
	// Fisher's lives here rather than in its own node because it answers the SAME question as the
	// independence mode and you pick between them on sample size — the same reason Watson-Williams
	// sits inside the Rayleigh node.
	// Outputs three metric columns (statistic, pvalue, df). Maths is the pure, scipy-parity-checked
	// utils/chisquare.js. The contingency / observed-vs-expected table is shown in-node.
	import { scrollFade } from '$lib/utils/scrollFade.js';
	import { getColumnById } from '$lib/core/Column.svelte';
	import { nodeMemo, restoreOrCompute } from '$lib/core/computeMemo.js';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import AttributeSelect from '$lib/components/inputs/AttributeSelect.svelte';
	import { writeOutputColumn } from '$lib/tableProcesses/outputColumns.js';
	import { fillDefaults } from '$lib/tableProcesses/tpArgHelpers.js';
	import {
		chiSquareGoodnessOfFit,
		chiSquareIndependence,
		contingencyTable,
		isMissingCategory,
		cohensW,
		effectSizeLabel,
		cohensWLabel,
		groupsToTable,
		disjointCategories
	} from '$lib/utils/chisquare.js';
	import { newDataFormatArgs } from '$lib/tableProcesses/dataFormatAuto.svelte.js';
	import { formatNumber, pEquals } from '$lib/utils/formatNumber.js';
	import { fisherExact } from '$lib/utils/fisherExact.js';

	// User-facing name only. The registry key is the FILENAME (ChiSquared), and
	// saved sessions store that key in `name`, so the file is deliberately NOT
	// renamed — doing so would fail to load every existing session. The node now
	// runs three tests (chi-squared independence, goodness-of-fit and Fisher's
	// exact), so "Chi-squared test" undersold it.
	const displayName = 'Categorical tests';

	const defaults = new Map([
		['testType', { val: 'independence' }], // independence | goodness | fisher
		['xIN', { val: -1 }], // rows (independence) / the tested column (goodness)
		['yIN', { val: -1 }], // columns (independence only)
		// How the two wired columns should be READ. This is orthogonal to testType
		// and it changes the answer completely:
		//   'paired' — "Two variables, one row per subject" (the classic tidy layout).
		//              Columns are the same length and are cross-tabulated row by row.
		//   'groups' — "Two columns, one per group": two INDEPENDENT samples, each
		//              column holding that group's own outcomes. Usually different
		//              lengths ("7 of 10 vs 2 of 25").
		// The stored values are kept ('paired' is NOT a paired test such as McNemar's;
		// only the label changed, 2026-11-30), so saved sessions and the MCP still load.
		// THE STORED DEFAULT IS 'groups': it is what a session saved before this param
		// existed gets (fillDefaults), and it uses all the data whatever the lengths. A
		// NEW node instead reads the layout from its columns (dataFormatAuto, from
		// newNodeArgs: the same number of rows and no value in common means one row per
		// subject), because groups on tidy data gives chi-squared = n x (k - 1), nonsense.
		// When groups is set on such columns anyway, the test is refused (see below).
		['dataFormat', { val: 'groups' }],
		['correction', { val: true }], // Yates' correction for 2×2 independence
		['alternative', { val: 'two-sided' }], // Fisher only: two-sided | less | greater
		// Goodness-of-fit only: read the column as observed counts, as categories to tally,
		// or infer it ('auto': all-numeric means counts). STAT-13.
		['gofInput', { val: 'auto' }],
		// effectSize: Cramer's V (independence), Cohen's w (goodness-of-fit), or the
		// odds ratio (Fisher). One port, because only one is ever meaningful at a time.
		[
			'out',
			{
				statistic: { val: -1 },
				pvalue: { val: -1 },
				df: { val: -1 },
				effectSize: { val: -1 },
				// Fisher only: the exact confidence interval for the odds ratio.
				// NaN in the two chi-squared modes, which have no interval.
				ciLow: { val: -1 },
				ciHigh: { val: -1 }
			}
		],
		// oddsRatio is Fisher-only and stays NaN in the two chi-squared modes.
		['valid', { val: false }]
	]);

	const isRef = (id) => id != null && id !== -1 && getColumnById(id);
	const isNumericCell = (v) => typeof v !== 'boolean' && Number.isFinite(Number(v));

	// How goodness-of-fit reads its column (STAT-13): infer, or force counts / categories.
	const GOF_INPUTS = ['auto', 'counts', 'categories'];

	/**
	 * Why a list of present cells cannot be observed counts, or null when it can. A chi-square
	 * goodness-of-fit test compares observed FREQUENCIES with expected ones (Agresti 2013,
	 * Categorical Data Analysis, 3rd ed., Sect. 1.5), so every count must be a non-negative
	 * whole number; a measurement column read as counts gives a meaningless p-value.
	 */
	function countsProblem(present) {
		const notNumber = present.find((v) => !isNumericCell(v));
		if (notNumber !== undefined)
			return `Counts must be numbers, but the column holds "${notNumber}". Set "Read the column as" to Categories to tally its values instead.`;
		const negative = present.map(Number).find((v) => v < 0);
		if (negative !== undefined)
			return `Counts cannot be negative (found ${negative}). Goodness-of-fit needs observed frequencies; if this column is a measurement, it is not a count.`;
		const fractional = present.map(Number).find((v) => !Number.isInteger(v));
		if (fractional !== undefined)
			return `Counts must be whole numbers (found ${fractional}). Goodness-of-fit needs observed frequencies, not means, rates or proportions.`;
		return null;
	}

	// The labels of the two input formats, as the control shows them. The stored values stay
	// 'paired' and 'groups'.
	export const FORMAT_LABELS = {
		paired: 'Two variables, one row per subject',
		groups: 'Two columns, one per group'
	};

	/**
	 * Why two columns read as one column per GROUP cannot be tested, or null. When each column
	 * holds at least two distinct values and no value appears in both (utils/chisquare.js
	 * disjointCategories), the columns are two VARIABLES of the same subjects, the groups table
	 * is block-diagonal and its chi-squared is n x (k - 1) whatever the data. The test is
	 * refused with this message and the ports are blanked, never left carrying that number.
	 */
	function pairedLookingGroups(a, b) {
		const split = disjointCategories(a, b);
		if (!split) return null;
		const list = (values) =>
			values
				.slice(0, 4)
				.map((v) => `"${v}"`)
				.join(', ');
		return `Read as "${FORMAT_LABELS.groups}", the two columns share no values (${list(split.a)} vs ${list(split.b)}), so each group would be compared on different outcomes and no test is possible. If each row is one subject with both variables recorded, set Input format to "${FORMAT_LABELS.paired}".`;
	}

	/**
	 * Turn the two wired columns into a contingency table, honouring dataFormat.
	 *
	 * Also returns any format warnings. The one that matters: in 'paired' mode the
	 * columns pair BY INDEX, so two columns of very different lengths are almost
	 * always independent groups wired into the paired reading — which silently
	 * truncates to the shorter column and cross-tabulates unrelated rows.
	 */
	function buildTable(argsIN) {
		const rowVar = getColumnById(argsIN.xIN);
		const colVar = getColumnById(argsIN.yIN);
		const a = rowVar?.getData() ?? [];
		const b = colVar?.getData() ?? [];
		const warnings = [];

		if (argsIN.dataFormat === 'groups') {
			const built = groupsToTable([a, b], [rowVar?.name ?? 'Group 1', colVar?.name ?? 'Group 2']);
			const hint = pairedLookingGroups(a, b);
			if (hint) warnings.push(hint);
			return { ...built, warnings, format: 'groups', pairedHint: hint };
		}

		const built = contingencyTable(a, b);
		// Length mismatch is the tell-tale of the wrong format being chosen.
		const nA = a.filter((v) => !isMissingCategory(v)).length;
		const nB = b.filter((v) => !isMissingCategory(v)).length;
		if (nA > 0 && nB > 0 && Math.abs(nA - nB) > 0.1 * Math.max(nA, nB)) {
			warnings.push(
				`"${FORMAT_LABELS.paired}" cross-tabulates the two columns row by row, but they have very different lengths (${nA} vs ${nB}), so the rows cannot be the same subjects: the extra rows are discarded and the matching is arbitrary. If these are two INDEPENDENT groups (e.g. 7 of 10 vs 2 of 25), set Input format to "${FORMAT_LABELS.groups}".`
			);
		}
		return { ...built, warnings, format: 'paired' };
	}

	export function chisquared(argsIN) {
		fillDefaults(argsIN, defaults);
		const testType = ['goodness', 'fisher'].includes(argsIN.testType)
			? argsIN.testType
			: 'independence';
		const warnings = [];

		if (testType === 'fisher') {
			if (!isRef(argsIN.xIN) || !isRef(argsIN.yIN)) return [null, false];
			const builtF = buildTable(argsIN);
			warnings.push(...builtF.warnings);
			const fx =
				builtF.table.length === 2 && builtF.table[0]?.length === 2
					? {
							...fisherExact(builtF.table, argsIN.alternative ?? 'two-sided'),
							table: builtF.table,
							rowLabels: builtF.rowLabels,
							colLabels: builtF.colLabels,
							n: builtF.table.flat().reduce((x, y) => x + y, 0)
						}
					: {
							valid: false,
							// Say what the chosen input format needs: in groups format the two
							// columns are the 2 groups and their OUTCOMES must take 2 values.
							reason:
								builtF.pairedHint ??
								(builtF.format === 'groups'
									? `Fisher's exact test needs a 2x2 table: with "${FORMAT_LABELS.groups}", the two groups' outcomes must take exactly 2 distinct values between them (found ${builtF.colLabels.length}: ${builtF.colLabels
											.slice(0, 6)
											.map((v) => `"${v}"`)
											.join(', ')}).`
									: `Fisher's exact test needs a 2x2 table: exactly 2 categories in each variable (found ${builtF.rowLabels.length} and ${builtF.colLabels.length}).`),
							table: builtF.table,
							rowLabels: builtF.rowLabels,
							colLabels: builtF.colLabels,
							n: 0,
							pvalue: NaN,
							oddsRatio: NaN,
							alternative: argsIN.alternative ?? 'two-sided'
						};
			if (!fx.valid) {
				// Every refusal blanks the ports, so none keeps a number from an earlier run.
				clearChiOutputs(argsIN);
				return [
					{
						testType,
						// The reason first; the format warnings (the paired-looking hint is often the
						// reason itself) after it, once.
						warnings: [fx.reason, ...warnings.filter((w) => w !== fx.reason)],
						rowLabels: fx.rowLabels,
						colLabels: fx.colLabels,
						table: fx.table,
						statistic: NaN,
						pvalue: NaN,
						df: NaN,
						oddsRatio: NaN
					},
					true
				];
			}
			if (fx.n < 2) warnings.push('Too few complete pairs to test.');
			const result = {
				testType,
				rowLabels: fx.rowLabels,
				colLabels: fx.colLabels,
				table: fx.table,
				n: fx.n,
				// An exact test has no test statistic and no degrees of freedom; the
				// odds ratio is the effect size that goes with it.
				statistic: NaN,
				pvalue: fx.pvalue,
				df: NaN,
				oddsRatio: fx.oddsRatio,
				conditionalOddsRatio: fx.conditionalOddsRatio,
				oddsRatioCI: fx.oddsRatioCI,
				// The conditional MLE is the headline effect size: it is what R's
				// fisher.test reports and it is the estimate the CI belongs to.
				effectSize: fx.conditionalOddsRatio,
				effectSizeName: 'odds ratio (conditional MLE)',
				alternative: fx.alternative,
				warnings
			};
			writeChiOutputs(argsIN, result);
			return [result, true];
		}

		if (testType === 'independence') {
			if (!isRef(argsIN.xIN) || !isRef(argsIN.yIN)) return [null, false];
			const built = buildTable(argsIN);
			const { rowLabels, colLabels, table } = built;
			warnings.push(...built.warnings);
			if (built.pairedHint) {
				// One column per group, but the columns are two variables of the same subjects:
				// the table is block-diagonal and its chi-squared (n x (k - 1)) means nothing.
				// Refuse, and blank the ports so no downstream node reads that number.
				clearChiOutputs(argsIN);
				return [
					{
						testType,
						formatRefused: true,
						warnings,
						rowLabels,
						colLabels,
						table: [],
						statistic: NaN,
						pvalue: NaN,
						df: NaN
					},
					true
				];
			}
			if (rowLabels.length < 2 || colLabels.length < 2) {
				clearChiOutputs(argsIN);
				return [
					{
						testType,
						warnings: ['Independence needs at least two categories in each variable.'],
						rowLabels,
						colLabels,
						table: [],
						statistic: NaN,
						pvalue: NaN,
						df: NaN
					},
					true
				];
			}
			const res = chiSquareIndependence(table, !!argsIN.correction);
			// Expected-count assumption check (Cochran's rule).
			const small = res.expected.flat().filter((e) => e < 5).length;
			if (small)
				warnings.push(
					`${small} of ${res.expected.flat().length} expected counts are below 5; the χ² approximation is unreliable (consider Fisher's exact test).`
				);
			{
				const is2x2 = rowLabels.length === 2 && colLabels.length === 2;
				const result = {
					testType,
					rowLabels,
					colLabels,
					table,
					expected: res.expected,
					statistic: res.statistic,
					// Whether `statistic` carries Yates' continuity correction (2x2, switch on),
					// and Pearson's chi-squared without it, which Cramer's V is computed from.
					yatesApplied: res.yatesApplied,
					uncorrectedStatistic: res.uncorrectedStatistic,
					pvalue: res.pvalue,
					df: res.df,
					// Cramer's V on any table. phi is reported additionally on a 2x2,
					// where it carries a SIGN that V cannot (V is a square root).
					effectSize: res.cramersV,
					effectSizeName: is2x2 ? "Cramér's V (= |φ|)" : "Cramér's V",
					phi: res.phi,
					effectSizeLabel: effectSizeLabel(res.cramersV),
					n: res.n,
					warnings
				};
				writeChiOutputs(argsIN, result); // write from the func so doProcess() bakes real columns
				return [result, true];
			}
		}

		// goodness-of-fit
		if (!isRef(argsIN.xIN)) return [null, false];
		const col = getColumnById(argsIN.xIN);
		const raw = col.getData() ?? [];
		let labels;
		let observed;
		// STAT-13: how the column is read is an explicit choice. 'auto' (the default, and what
		// sessions saved before the choice existed get) reads an all-numeric column as counts
		// and anything else as categories; 'counts' and 'categories' force one reading.
		// Missing cells (null, blank, NaN) are dropped BEFORE any of this: Number(null) and
		// Number('') are 0, which would add phantom zero-count bins, and a NaN used to make a
		// count column read as categories (each count tallied as a label).
		const gofInput = GOF_INPUTS.includes(argsIN.gofInput) ? argsIN.gofInput : 'auto';
		const present = raw.filter((v) => !isMissingCategory(v));
		const readAsCounts =
			gofInput === 'counts' ||
			(gofInput === 'auto' && present.length > 0 && present.every((v) => isNumericCell(v)));
		if (readAsCounts) {
			const problem = countsProblem(present);
			if (problem) {
				clearChiOutputs(argsIN);
				return [
					{
						testType,
						warnings: [problem],
						labels: [],
						observed: [],
						statistic: NaN,
						pvalue: NaN,
						df: NaN
					},
					true
				];
			}
			observed = present.map(Number);
			labels = observed.map((_, i) => `bin ${i + 1}`);
		} else {
			// eslint-disable-next-line svelte/prefer-svelte-reactivity -- category tally built and drained into labels/observed inside this function; never read reactively
			const counts = new Map();
			for (const v of raw) {
				if (isMissingCategory(v)) continue; // NaN is missing, not a category
				const k = String(v);
				counts.set(k, (counts.get(k) ?? 0) + 1);
			}
			labels = [...counts.keys()];
			observed = [...counts.values()];
		}
		if (observed.length < 2) {
			clearChiOutputs(argsIN);
			return [
				{
					testType,
					warnings: ['Goodness-of-fit needs at least two categories / counts.'],
					labels,
					observed,
					statistic: NaN,
					pvalue: NaN,
					df: NaN
				},
				true
			];
		}
		const res = chiSquareGoodnessOfFit(observed, null);
		const expected = observed.map(() => observed.reduce((s, v) => s + v, 0) / observed.length);
		if (expected.some((e) => e < 5))
			warnings.push(
				'Some expected counts are below 5; the χ² approximation is unreliable at these counts.'
			);
		const nTotal = observed.reduce((a, b) => a + b, 0);
		const w = cohensW(res.statistic, nTotal);
		const result = {
			testType,
			labels,
			observed,
			expected,
			statistic: res.statistic,
			pvalue: res.pvalue,
			df: res.df,
			effectSize: w,
			effectSizeName: "Cohen's w",
			effectSizeLabel: cohensWLabel(w),
			n: nTotal,
			warnings
		};
		writeChiOutputs(argsIN, result); // write from the func so doProcess() bakes real columns
		return [result, true];
	}

	function writeChiOutputs(argsIN, result) {
		// Gate on the P-VALUE, not the statistic: Fisher's exact has no test
		// statistic (statistic is NaN by design), so gating on it would silently
		// write nothing for that whole mode.
		if (!result) return;
		// No p-value (for example an empty table) is no result: blank the ports rather than
		// leave an earlier run's numbers on them.
		if (Number.isNaN(result.pvalue)) return clearChiOutputs(argsIN);
		const processHash = crypto.randomUUID();
		writeOutputColumn(argsIN.out?.statistic, [result.statistic], { processHash });
		writeOutputColumn(argsIN.out?.pvalue, [result.pvalue], { processHash });
		writeOutputColumn(argsIN.out?.df, [result.df], { processHash });
		writeOutputColumn(argsIN.out?.effectSize, [result.effectSize ?? NaN], { processHash });
		writeOutputColumn(argsIN.out?.ciLow, [result.oddsRatioCI?.[0] ?? NaN], { processHash });
		writeOutputColumn(argsIN.out?.ciHigh, [result.oddsRatioCI?.[1] ?? NaN], { processHash });
	}

	/**
	 * Blank every metric port (one NaN each). Called on EVERY refusal (the input format, too
	 * few categories, counts that are not counts, a table Fisher's test cannot take), so a
	 * port never keeps a number from an earlier run or from the wrong reading. The Python and
	 * R ports do the same.
	 */
	function clearChiOutputs(argsIN) {
		const processHash = crypto.randomUUID();
		for (const key of ['statistic', 'pvalue', 'df', 'effectSize', 'ciLow', 'ciHigh'])
			writeOutputColumn(argsIN.out?.[key], [NaN], { processHash });
	}

	export const definition = {
		displayName,
		defaults,
		func: chisquared,
		// A NEW node reads its input format from the data until the user picks one
		// (dataFormatAuto.svelte.js). Not a default: a saved session keeps its format.
		newNodeArgs: newDataFormatArgs,
		columnIdFields: { scalar: ['xIN', 'yIN'], array: [] },
		nodeSpec: {
			id: 'tableprocess.chisquared',
			inputs: [
				{ name: 'xIN', kind: 'column', cardinality: 'one' },
				{ name: 'yIN', kind: 'column', cardinality: 'one' }
			],
			outputs: [
				{ name: 'statistic', kind: 'column', cardinality: 'one', metric: true },
				{ name: 'pvalue', kind: 'column', cardinality: 'one', metric: true },
				{ name: 'df', kind: 'column', cardinality: 'one', metric: true },
				{ name: 'effectSize', kind: 'column', cardinality: 'one', metric: true },
				{ name: 'ciLow', kind: 'column', cardinality: 'one', metric: true },
				{ name: 'ciHigh', kind: 'column', cardinality: 'one', metric: true }
			]
		}
	};

	// Numbers and p-values are formatted by the shared helper (utils/formatNumber.js): 4
	// significant figures, p to 3, scientific below 1e-4, and a p-value never shown as 0.
	const fmt = formatNumber;
</script>

<script>
	// @ts-nocheck
	import { onMount, untrack } from 'svelte';
	import ColumnSelector from '$lib/components/inputs/ColumnSelector.svelte';
	import {
		useDataFormatAuto,
		takeOverDataFormat
	} from '$lib/tableProcesses/dataFormatAuto.svelte.js';
	// `hideInputs` is set by TableProcess.svelte when the node is chained from another
	// analysis (its inputs are then wired for it), the same contract as the other nodes.
	let { p = $bindable(), hideInputs = false } = $props();
	let mounted = $state(false);

	// The node's own output columns must not be offered as inputs.
	let outIds = $derived(
		Object.values(p.args.out ?? {}).filter((id) => typeof id === 'number' && id >= 0)
	);
	let result = $state({ statistic: NaN, pvalue: NaN, df: NaN, warnings: [] });
	// A new node's input format follows its data until the user picks one
	// (dataFormatAuto.svelte.js).
	useDataFormatAuto(p, () => [
		p.args.xIN >= 0 ? getColumnById(p.args.xIN) : null,
		p.args.yIN >= 0 ? getColumnById(p.args.yIN) : null
	]);

	function recompute() {
		const [res, valid] = chisquared(p.args);
		p.args.valid = valid;
		result = res ?? { statistic: NaN, pvalue: NaN, df: NaN, warnings: [] };
		p.warnings = result.warnings ?? [];
		// Record the result so a remount (a view switch rebuilds this component)
		// can restore it instead of running the analysis again.
		memo.hash = getHash;
		memo.payload = result;
	}

	let getHash = $derived.by(() => {
		let h =
			String(p.args.testType) +
			':' +
			String(p.args.correction) +
			':' +
			String(p.args.alternative) +
			':' +
			String(p.args.dataFormat) +
			':' +
			String(p.args.gofInput);
		for (const id of [p.args.xIN, p.args.yIN])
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
</script>

<div class="control-input-vertical">
	{#if !hideInputs}
		<!-- The two ports read differently per test and input format, so the
		     labels follow the choices below rather than the raw port names. -->
		<ControlInput
			label={p.args.testType === 'goodness'
				? 'Column to test'
				: p.args.dataFormat === 'groups'
					? 'Group 1'
					: 'Variable 1 (rows)'}
			associate={false}
		>
			<ColumnSelector bind:value={p.args.xIN} excludeColIds={outIds} />
		</ControlInput>
		{#if p.args.testType !== 'goodness'}
			<ControlInput
				label={p.args.dataFormat === 'groups' ? 'Group 2' : 'Variable 2 (columns)'}
				associate={false}
			>
				<ColumnSelector bind:value={p.args.yIN} excludeColIds={outIds} />
			</ControlInput>
		{/if}
	{/if}
	<ControlInput label="Test">
		<AttributeSelect
			bind:value={p.args.testType}
			options={['independence', 'goodness', 'fisher']}
			optionsDisplay={[
				'Independence (2 variables)',
				'Goodness-of-fit (vs uniform)',
				"Fisher's exact (2x2, small samples)"
			]}
		/>
	</ControlInput>
	{#if p.args.testType === 'goodness'}
		<ControlInput label="Read the column as">
			<AttributeSelect
				bind:value={p.args.gofInput}
				options={['auto', 'counts', 'categories']}
				optionsDisplay={[
					'Automatic (numbers are counts)',
					'Counts (one per category)',
					'Categories (tally the values)'
				]}
			/>
		</ControlInput>
	{:else}
		<ControlInput label="Input format">
			<!-- Not bind:value: choosing a format (even the one already shown) also makes it the
			     user's, in the same undo step (dataFormatAuto.svelte.js). -->
			<select
				value={p.args.dataFormat}
				onchange={(e) => {
					const format = e.currentTarget.value;
					if (p.args.dataFormatAuto) takeOverDataFormat(p, format);
					else p.args.dataFormat = format;
				}}
			>
				<option value="paired">{FORMAT_LABELS.paired}</option>
				<option value="groups">{FORMAT_LABELS.groups}</option>
			</select>
		</ControlInput>
		{#if p.args.dataFormat === 'groups'}
			<p class="hint">
				Each column is one group's own outcomes; the columns may be different lengths (e.g. 7 of 10
				vs 2 of 25).
			</p>
		{:else}
			<p class="hint">
				Each row is one subject with both variables recorded; the columns are matched by row and
				must be the same length.
			</p>
		{/if}
		{#if p.args.dataFormatAuto && p.args.xIN >= 0 && p.args.yIN >= 0}
			<p class="hint" data-testid="format-auto-note">
				Input format read from the columns. Choose the other if it is wrong.
			</p>
		{/if}
	{/if}
	{#if p.args.testType === 'independence'}
		<ControlInput label="Yates' correction (2×2)">
			<input type="checkbox" bind:checked={p.args.correction} />
		</ControlInput>
	{:else if p.args.testType === 'fisher'}
		<ControlInput label="Alternative">
			<AttributeSelect
				bind:value={p.args.alternative}
				options={['two-sided', 'less', 'greater']}
				optionsDisplay={['Two-sided', 'One-sided (less)', 'One-sided (greater)']}
			/>
		</ControlInput>
	{/if}
	{#if Number.isFinite(result.pvalue)}
		{#if result.testType === 'fisher'}
			<p class="hint">
				p <strong>{pEquals(result.pvalue)}</strong> ({result.alternative}), n = {result.n}.
				<br />
				<span class="muted"
					>An exact test enumerates the distribution rather than referring a statistic to one, so
					there is no test statistic and no degrees of freedom; the statistic and df ports stay
					empty in this mode.</span
				>
				<br />
				Odds ratio =
				<strong
					>{result.conditionalOddsRatio === Infinity
						? '∞'
						: fmt(result.conditionalOddsRatio)}</strong
				>
				{#if result.oddsRatioCI}
					({result.alternative === 'two-sided' ? '' : 'one-sided '}95% CI {result.oddsRatioCI[0] ===
					0
						? '0'
						: fmt(result.oddsRatioCI[0])} to {result.oddsRatioCI[1] === Infinity
						? '∞'
						: fmt(result.oddsRatioCI[1])})
				{/if}
				<br />
				<span class="muted"
					>conditional MLE; the sample odds ratio ad/bc is {result.oddsRatio === Infinity
						? '∞'
						: fmt(result.oddsRatio)}</span
				>
			</p>
		{:else}
			<p class="hint">
				χ² = <strong>{fmt(result.statistic)}</strong>{result.yatesApplied
					? " (with Yates' continuity correction)"
					: ''}, df = {result.df}, p
				<strong>{pEquals(result.pvalue)}</strong>.
				{#if Number.isFinite(result.effectSize)}
					<br />
					{result.effectSizeName} = <strong>{fmt(result.effectSize)}</strong>
					{#if result.effectSizeLabel}({result.effectSizeLabel}){/if}{#if Number.isFinite(result.phi)},
						φ =
						<strong>{fmt(result.phi)}</strong>{/if}, n = {result.n}.
					{#if result.yatesApplied}
						<br />
						<span class="muted"
							>Cramér's V and φ are computed from the uncorrected χ² = {fmt(
								result.uncorrectedStatistic
							)} (the continuity correction adjusts the p-value, not the strength of association).</span
						>
					{/if}
				{/if}
			</p>
		{/if}
		{#if (result.testType === 'independence' || result.testType === 'fisher') && result.table?.length}
			<details class="tp-output-panel" open>
				<summary class="tp-output-summary">Contingency table</summary>
				<div
					class="d-table-wrap scroll-fade-x"
					{@attach scrollFade({ label: 'Chi-square results' })}
				>
					<table class="d-table">
						<thead>
							<tr
								><th></th>{#each result.colLabels as c (c)}<th>{c}</th>{/each}</tr
							>
						</thead>
						<tbody>
							{#each result.table as row, r (result.rowLabels[r])}
								<tr>
									<td class="rowlab">{result.rowLabels[r]}</td>
									<!-- Key on the COLUMN INDEX, not the cell value: two equal counts in
								     one row (very common — a table with two zeros) produced the same
								     key and crashed the render with each_key_duplicate. -->
									{#each row as cell, c (c)}<td class="num">{cell}</td>{/each}
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			</details>
		{:else if result.testType === 'goodness' && result.observed?.length}
			<details class="tp-output-panel" open>
				<summary class="tp-output-summary">Observed vs expected</summary>
				<div
					class="d-table-wrap scroll-fade-x"
					{@attach scrollFade({ label: 'Chi-square results' })}
				>
					<table class="d-table">
						<thead>
							<tr><th>category</th><th>obs</th><th>exp</th></tr>
						</thead>
						<tbody>
							{#each result.observed as o, i (result.labels[i])}
								<tr>
									<td class="rowlab">{result.labels[i]}</td>
									<td class="num">{o}</td>
									<td class="num">{fmt(result.expected?.[i])}</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			</details>
		{/if}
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
	.d-table .rowlab {
		text-align: left;
		font-weight: 600;
		white-space: nowrap;
	}
	.d-table .num {
		text-align: right;
		font-variant-numeric: tabular-nums;
	}
</style>
