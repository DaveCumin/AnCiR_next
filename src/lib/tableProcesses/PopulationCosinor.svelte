<script module>
	// @ts-nocheck
	// Population cosinor: one rhythm for a population, from one cosinor per individual.
	//
	// The node does NOT refit anything. It is wired to columns holding ONE ROW PER INDIVIDUAL:
	// usually the mesor / amplitude / acrophase (and period) ports of a Cosinor node that fits
	// several y columns at one fixed period, but any columns of that shape work (an imported
	// table of per-animal results, say). It converts each amplitude and acrophase to a vector,
	// averages the vectors, and tests zero population amplitude with the bivariate F test
	// (Bingham et al. 1982; Cornelissen 2014). All the maths, its derivation and the references
	// are in utils/populationCosinor.js.
	//
	// Every output is ONE value for the node. The acrophase comes back in the unit and
	// reference it went in (hours on the period, clock or since-start; radians; degrees).
	import { core } from '$lib/core/core.svelte.js';
	import { getColumnById } from '$lib/core/Column.svelte';
	import { nodeMemo, restoreOrCompute } from '$lib/core/computeMemo.js';
	import { metricIsClockTime } from '$lib/core/metricDisplay.js';
	import { formatNumber, pEquals, exactNumberText } from '$lib/utils/formatNumber.js';
	import { clockHHMM } from '$lib/utils/clockTimeFormat.js';
	import { wrapToPeriod } from '$lib/utils/cosinorAddons.js';
	import { angleUnitMismatch, inferAngleUnit } from '$lib/utils/angleUnit.js';
	import { populationCosinor, POPULATION_COSINOR_MIN_K } from '$lib/utils/populationCosinor.js';
	import { writeOutputColumn } from '$lib/tableProcesses/outputColumns.js';
	import { fillDefaults } from '$lib/tableProcesses/tpArgHelpers.js';
	import { newUnitArgs } from '$lib/tableProcesses/unitAuto.svelte.js';

	const displayName = 'Population cosinor';

	// One value each. `*_ciLow` / `*_ciHigh` are the limits at 1 - alpha.
	const OUT_KEYS = [
		'k',
		'mesor',
		'mesor_ciLow',
		'mesor_ciHigh',
		'amplitude',
		'amplitude_ciLow',
		'amplitude_ciHigh',
		'acrophase',
		'acrophase_ciLow',
		'acrophase_ciHigh',
		'F',
		'df1',
		'df2',
		'pvalue'
	];

	/** Below this many individuals the node says how little the test can show. */
	export const SMALL_K = 6;

	const defaults = new Map([
		// One row per individual in each. MESOR and period are optional.
		['mesorIN', { val: -1 }],
		['amplitudeIN', { val: -1 }],
		['acrophaseIN', { val: -1 }],
		['periodIN', { val: -1 }],
		// The unit of the acrophases: hours | radians | degrees. A new node reads it from what is
		// wired (newNodeArgs below) until the user picks one.
		['unit', { val: 'hours' }],
		// The cycle length for an hours acrophase, used when no period column is wired.
		['period', { val: 24 }],
		['alpha', { val: 0.05 }],
		// Which amplitude and acrophase limits: 'joint' (the joint confidence ellipse, Cornelissen
		// 2014 Eq. 23; conservative) or 'separate' (one at a time, Bingham et al. 1982, as R
		// cosinor2). Saved sessions without it read as joint. Changes values, not ports.
		['limits', { val: 'joint' }],
		['out', { ...Object.fromEntries(OUT_KEYS.map((key) => [key, { val: -1 }])) }],
		['valid', { val: false }]
	]);

	const wired = (id) => (id != null && Number(id) >= 0 ? getColumnById(Number(id)) : null);

	/**
	 * The table process (and its out-key) that writes column `colId`, or null for a column no
	 * node produces (imported or typed-in data).
	 * @param {number} colId
	 * @returns {{tp: object, key: string}|null}
	 */
	export function producerOfColumn(colId) {
		if (!(Number(colId) >= 0)) return null;
		for (const tp of core.tableProcesses ?? []) {
			for (const [key, id] of Object.entries(tp.args?.out ?? {})) {
				if (id === colId) return { tp, key };
			}
		}
		return null;
	}

	/** True when the wired acrophases are clock times of day (their node reports them so). */
	export function acrophaseIsClockTime(argsIN) {
		if (argsIN?.unit !== 'hours') return false;
		const from = producerOfColumn(argsIN?.acrophaseIN);
		return !!from && metricIsClockTime(from.tp.name, from.key, from.tp.args);
	}

	const UNIT_SUFFIX = { hours: ' h', radians: ' rad', degrees: '°' };
	const fmt = formatNumber;
	const percent = (alpha) => `${formatNumber((1 - alpha) * 100)}%`;

	/** The word that names the kind of amplitude and acrophase limits in every label. */
	export const limitsWord = (limits) => (limits === 'separate' ? 'separate' : 'joint');

	/** The Limits select's tooltip: which is wider, and why. */
	export const LIMITS_TOOLTIP =
		'Joint: one confidence region for amplitude and acrophase together (the joint ellipse, Cornelissen 2014). Wider and conservative (about 99% actual coverage at 95% in an AnCiR simulation), and it always agrees with the zero-amplitude F test. Separate: limits for amplitude and for acrophase one at a time (Bingham et al. 1982, as R cosinor2 computes them). Narrower: the acrophase limits are close to exact, the amplitude limits approximate.';

	/** One acrophase value as text: "14:35" for clock time, else the number. */
	function phaseText(value, res, clock) {
		if (!Number.isFinite(value)) return '';
		if (clock) return clockHHMM(wrapToPeriod(value, res.periodUsed));
		return fmt(value);
	}

	/**
	 * The result in one sentence, for the panel and a methods section.
	 * @param {object} res  a populationCosinor() result with `ok` true
	 * @param {{clock?: boolean}} [opts]  clock: show an hours acrophase as HH:MM
	 * @returns {string}
	 */
	export function populationCosinorSentence(res, { clock = false } = {}) {
		if (!res?.ok) return '';
		const level = percent(res.alpha);
		// The MESOR's t interval is the same in both modes; the amplitude and acrophase limits
		// say which kind they are.
		const kind = `${level} ${limitsWord(res.limits)} CI`;
		const interval = ([lo, hi], text, unit, label) =>
			Number.isFinite(lo) && Number.isFinite(hi)
				? ` (${label} ${text(lo)} to ${text(hi)}${unit})`
				: '';
		const parts = [];
		if (res.hasMesor)
			parts.push(`MESOR ${fmt(res.mesor)}${interval(res.mesorCI, fmt, '', `${level} CI`)}`);

		let amp = `amplitude ${fmt(res.amplitude)}`;
		if (Number.isFinite(res.amplitudeCI[0])) amp += interval(res.amplitudeCI, fmt, '', kind);
		else if (Number.isFinite(res.amplitudeCI[1]))
			amp += ` (${kind}: no lower limit, upper limit ${fmt(res.amplitudeCI[1])})`;
		parts.push(amp);

		const unit = clock ? '' : UNIT_SUFFIX[res.unit];
		if (Number.isFinite(res.acrophase)) {
			const text = (v) => phaseText(v, res, clock);
			let acro = `acrophase ${text(res.acrophase)}${unit}`;
			if (Number.isFinite(res.acrophaseCI[0])) acro += interval(res.acrophaseCI, text, unit, kind);
			else if (res.coversPole) acro += ` (no ${kind})`;
			parts.push(acro);
		}

		const test = Number.isFinite(res.F)
			? `zero-amplitude test F(${res.df1}, ${res.df2}) = ${fmt(res.F)}, p ${pEquals(res.pValue)}`
			: 'zero-amplitude test not computed';
		return `Population cosinor, k = ${res.k}: ${parts.join(', ')}; ${test}.`;
	}

	/** The warnings for a result, in the order they matter. */
	function populationCosinorWarnings(argsIN, res, acrCol) {
		const warnings = [];
		const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
		if (res.reason === 'tooFew') {
			warnings.push(
				`Not computed: the population cosinor needs at least ${POPULATION_COSINOR_MIN_K} individuals with every wired value present, and ${res.k} of ${plural(res.nRows, 'row')} ${res.k === 1 ? 'is' : 'are'} complete. Each row is one individual.`
			);
			return warnings;
		}
		const mismatch = angleUnitMismatch([acrCol?.getData?.() ?? []], res.unit, res.periodUsed);
		if (mismatch) warnings.push(mismatch.message);
		if (res.nDropped > 0) {
			warnings.push(
				`${plural(res.nDropped, 'individual')} of ${res.nRows} left out because a wired value is missing. k = ${res.k} individuals are used.`
			);
		}
		if (res.periodsDiffer) {
			warnings.push(
				`The individuals were fitted at different periods (${fmt(res.periodMin)} to ${fmt(res.periodMax)}). The population cosinor assumes one common period, so these results are not valid: fit every individual at the same fixed period (Cosinor: tick "Use fixed period").`
			);
		} else if (!wired(argsIN.periodIN)) {
			// No period column: say what the upstream Cosinor did, when there is one to ask.
			const from = producerOfColumn(argsIN.acrophaseIN);
			if (from?.tp?.name === 'Cosinor') {
				const a = from.tp.args ?? {};
				if (!a.useFixedPeriod) {
					warnings.push(
						'The Cosinor node these acrophases come from fits a free period for each individual. The population cosinor assumes one common period: tick "Use fixed period" in that Cosinor node.'
					);
				} else if (
					res.unit === 'hours' &&
					Number.isFinite(Number(a.fixedPeriod)) &&
					Math.abs(Number(a.fixedPeriod) - res.periodUsed) > 1e-9
				) {
					warnings.push(
						`The Cosinor node these acrophases come from uses a fixed period of ${fmt(Number(a.fixedPeriod))}, but the period here is ${fmt(res.periodUsed)}. Set the same period here, or wire the Cosinor's period output to "Period".`
					);
				}
			}
		}
		if (res.singular) {
			warnings.push(
				'The zero-amplitude test and the amplitude and acrophase limits cannot be computed: the individual vectors all lie on one line (for example, every acrophase is the same), so their spread has no area.'
			);
		} else if (res.coversPole && res.limits === 'separate') {
			warnings.push(
				`The zero-amplitude test is not significant at alpha = ${fmt(res.alpha)} (p ${pEquals(res.pValue)}), so there are no acrophase limits: a population rhythm at this period is not shown. (R cosinor2 still reports acrophase limits here; AnCiR leaves them blank so the limits never contradict the test.)`
			);
		} else if (res.coversPole) {
			warnings.push(
				`The ${percent(res.alpha)} confidence region includes zero amplitude (p ${pEquals(res.pValue)}), so there is no lower amplitude limit and no acrophase limit: a population rhythm at this period is not shown.`
			);
		}
		if (res.amplitudeLowerTruncated) {
			warnings.push(
				'The separate amplitude interval reaches below zero, so its lower limit is shown as 0 (an amplitude cannot be negative; R cosinor2 reports the negative number).'
			);
		}
		if (res.amplitudeLowerZeroByTest) {
			warnings.push(
				'The lower amplitude limit is shown as 0 because the zero-amplitude test is not significant: a positive lower limit would contradict the test (R cosinor2 reports the positive value).'
			);
		}
		if (res.k < SMALL_K) {
			warnings.push(
				`Only ${res.k} individuals: the test has ${plural(res.df2, 'denominator degree')} of freedom, so it has little power and the confidence limits are wide. A non-significant result here is not evidence of no rhythm.`
			);
		}
		return warnings;
	}

	function writePopulationOutputs(argsIN, res) {
		const processHash = crypto.randomUUID();
		const ok = !!res?.ok;
		const value = {
			k: res?.k ?? NaN,
			mesor: ok ? res.mesor : NaN,
			mesor_ciLow: ok ? res.mesorCI[0] : NaN,
			mesor_ciHigh: ok ? res.mesorCI[1] : NaN,
			amplitude: ok ? res.amplitude : NaN,
			amplitude_ciLow: ok ? res.amplitudeCI[0] : NaN,
			amplitude_ciHigh: ok ? res.amplitudeCI[1] : NaN,
			acrophase: ok ? res.acrophase : NaN,
			acrophase_ciLow: ok ? res.acrophaseCI[0] : NaN,
			acrophase_ciHigh: ok ? res.acrophaseCI[1] : NaN,
			F: ok ? res.F : NaN,
			df1: ok && Number.isFinite(res.F) ? res.df1 : NaN,
			df2: ok && Number.isFinite(res.F) ? res.df2 : NaN,
			pvalue: ok ? res.pValue : NaN
		};
		// A refusal blanks every port (one NaN each), so none keeps an earlier run's number.
		for (const key of OUT_KEYS) writeOutputColumn(argsIN.out?.[key], [value[key]], { processHash });
	}

	export function populationcosinor(argsIN) {
		fillDefaults(argsIN, defaults);
		const ampCol = wired(argsIN.amplitudeIN);
		const acrCol = wired(argsIN.acrophaseIN);
		if (!ampCol || !acrCol) {
			writePopulationOutputs(argsIN, null);
			return [null, false];
		}
		const mesCol = wired(argsIN.mesorIN);
		const perCol = wired(argsIN.periodIN);
		const res = populationCosinor(
			{
				mesor: mesCol ? mesCol.getData() : null,
				amplitude: ampCol.getData() ?? [],
				acrophase: acrCol.getData() ?? [],
				period: perCol ? perCol.getData() : null
			},
			{
				unit: argsIN.unit,
				period: Number(argsIN.period),
				alpha: Number(argsIN.alpha),
				limits: argsIN.limits
			}
		);
		const result = {
			...res,
			periodFromColumn: !!perCol,
			warnings: populationCosinorWarnings(argsIN, res, acrCol)
		};
		writePopulationOutputs(argsIN, res);
		return [result, res.ok];
	}

	export const definition = {
		displayName,
		defaults,
		func: populationcosinor,
		// A NEW node reads the unit of its acrophases from what is wired until the user picks
		// one (see the unit effect below). Not a default: a saved session keeps its unit.
		newNodeArgs: newUnitArgs,
		columnIdFields: { scalar: ['mesorIN', 'amplitudeIN', 'acrophaseIN', 'periodIN'], array: [] },
		nodeSpec: {
			id: 'tableprocess.populationcosinor',
			inputs: [
				{ name: 'mesorIN', display: 'mesor', kind: 'column', cardinality: 'one' },
				{ name: 'amplitudeIN', display: 'amplitude', kind: 'column', cardinality: 'one' },
				{ name: 'acrophaseIN', display: 'acrophase', kind: 'column', cardinality: 'one' },
				{ name: 'periodIN', display: 'period', kind: 'column', cardinality: 'one' }
			],
			outputs: OUT_KEYS.map((name) => ({
				name,
				kind: 'column',
				cardinality: 'one',
				metric: true
			}))
		}
	};
</script>

<script>
	// @ts-nocheck
	import { onMount, untrack } from 'svelte';
	import ColumnSelector from '$lib/components/inputs/ColumnSelector.svelte';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import NumberWithUnits from '$lib/components/inputs/NumberWithUnits.svelte';
	import StoreValueButton from '$lib/components/inputs/StoreValueButton.svelte';
	import { provideStoredValueOwner } from '$lib/core/storedValueClaims.js';
	import { paramDiffWatcher } from '$lib/core/paramDiffWatcher.svelte.js';
	import { takeOverUnit } from '$lib/tableProcesses/unitAuto.svelte.js';
	import { saveStaticDataAsCSV } from '$lib/components/plotbits/helpers/save.svelte.js';
	import { mutationService } from '$lib/core/mutationService.js';

	// `hideInputs` is set by TableProcess.svelte when the node is chained from another
	// analysis (its inputs are then wired for it), the same contract as the other nodes.
	let { p = $bindable(), hideInputs = false } = $props();
	// One stored value per node however many copies of it are mounted (storedValueClaims.js).
	provideStoredValueOwner('tp', () => p?.id);
	fillDefaults(p.args, defaults);

	let mounted = $state(false);
	let result = $state(null);
	// Backed by the session-lifetime compute memo, so a view switch (which destroys and
	// rebuilds this component) does not recompute unchanged inputs.
	const memo = nodeMemo(p, 'tableprocess');

	const INPUT_KEYS = ['mesorIN', 'amplitudeIN', 'acrophaseIN', 'periodIN'];
	// The node's own output columns must not be offered as inputs.
	let outIds = $derived(
		Object.values(p.args.out ?? {}).filter((id) => typeof id === 'number' && id >= 0)
	);
	let acrCol = $derived(p.args.acrophaseIN >= 0 ? getColumnById(p.args.acrophaseIN) : null);
	let periodWired = $derived(p.args.periodIN >= 0 && !!getColumnById(p.args.periodIN));
	// Where the acrophases come from decides how they read: a Cosinor reporting clock time of
	// day gives HH:MM here too.
	let upstream = $derived(producerOfColumn(p.args.acrophaseIN));
	let clock = $derived(
		p.args.unit === 'hours' &&
			!!upstream &&
			metricIsClockTime(upstream.tp.name, upstream.key, upstream.tp.args)
	);

	// A new node's unit follows what is wired until the user picks one. Acrophases written by
	// an AnCiR node are hours (Cosinor, the waveform fits, Rayleigh); anything else is read from
	// the values' range (utils/angleUnit.js). Re-runs when the wiring or the data change, not
	// when the unit itself changes, so undoing the automatic write does not re-trigger it.
	$effect(() => {
		if (!p.args.unitAuto) return;
		const col = acrCol;
		if (!col) return;
		void col.getDataHash;
		const fromNode = !!upstream;
		void p.args.period;
		untrack(() => {
			const unit = fromNode ? 'hours' : inferAngleUnit([col.getData?.() ?? []], p.args.period);
			if (!unit || unit === p.args.unit) return;
			p.args.unit = unit;
			// The node's own write, not an edit: no undo step of its own (unitAuto.svelte.js).
			paramDiffWatcher.followOwnWrite(p.id, 'unit');
		});
	});

	// Recompute when input DATA changes (getDataHash), not just when the wiring does. The
	// upstream node's phase reference and period are read for the warnings and the display.
	let getHash = $derived.by(() => {
		let h = `${p.args.unit}:${p.args.period}:${p.args.alpha}:${p.args.limits}`;
		for (const key of INPUT_KEYS) {
			const id = p.args[key];
			h += `:${id}:${id >= 0 ? (getColumnById(id)?.getDataHash ?? '') : ''}`;
		}
		const a = upstream?.tp?.args;
		h += `:${upstream?.tp?.name ?? ''}:${a?.useFixedPeriod ?? ''}:${a?.fixedPeriod ?? ''}:${a?.phaseReference ?? ''}`;
		return h;
	});

	function recompute() {
		const [res, valid] = populationcosinor(p.args);
		p.args.valid = valid;
		result = res;
		// Surfaces on the canvas node too (CompactNode / TableProcessNode read tp.warnings).
		p.warnings = res?.warnings ?? [];
		memo.hash = getHash;
		memo.payload = res;
	}
	function restore(cached) {
		result = cached;
		p.warnings = cached?.warnings ?? [];
	}
	onMount(() => {
		mounted = true;
		restoreOrCompute(memo, getHash, restore, recompute);
	});
	$effect(() => {
		const hash = getHash;
		if (!mounted || hash === memo.hash) return;
		memo.hash = hash;
		queueMicrotask(() => untrack(recompute));
	});
	// Every mounted instance follows the shared result: with the node expanded on the canvas
	// AND selected in the control panel there are two, and only the first to run the effect
	// above computes (see computeMemo.js).
	$effect(() => memo.follow(getHash, restore));

	let ok = $derived(!!result?.ok);
	let sentence = $derived(ok ? populationCosinorSentence(result, { clock }) : '');
	let level = $derived(percent(result?.alpha ?? p.args.alpha ?? 0.05));
	let kindWord = $derived(limitsWord(result?.limits ?? p.args.limits));
	let unitText = $derived(
		p.args.unit === 'hours' ? 'h' : p.args.unit === 'degrees' ? 'degrees' : 'rad'
	);

	// The three parameter rows of the results table: estimate and limits, with the names their
	// stored values take.
	let rows = $derived.by(() => {
		if (!ok) return [];
		const list = [];
		// `ciLabel` names the kind of interval: the MESOR's t interval is the same in both modes.
		if (result.hasMesor) {
			list.push({
				key: 'mesor',
				label: 'MESOR',
				value: result.mesor,
				ci: result.mesorCI,
				ciLabel: `${level} CI`
			});
		}
		list.push({
			key: 'amplitude',
			label: 'Amplitude',
			value: result.amplitude,
			ci: result.amplitudeCI,
			ciLabel: `${level} ${kindWord} CI`
		});
		list.push({
			key: 'acrophase',
			label: `Acrophase (${unitText})`,
			value: result.acrophase,
			ci: result.acrophaseCI,
			ciLabel: `${level} ${kindWord} CI`,
			phase: true
		});
		return list;
	});
	// A clock-time acrophase shows HH:MM, with the decimal hours a port carries on hover.
	const cell = (row, v) =>
		row.phase && clock && Number.isFinite(v)
			? clockHHMM(wrapToPeriod(v, result.periodUsed))
			: fmt(v);

	const getTableData = () => ({
		headers: OUT_KEYS,
		rows: [OUT_KEYS.map((key) => getColumnById(p.args.out?.[key])?.getData?.()?.[0] ?? NaN)]
	});

	function openFullTable() {
		const ids = OUT_KEYS.map((k) => p.args.out?.[k]).filter((id) => id != null && id >= 0);
		if (!ids.length) return;
		const pos = core.nodeLayout?.[`tableprocess_${p.id}`] ?? { x: 200, y: 200 };
		mutationService.addPlot({
			name: 'Population cosinor results',
			type: 'tableplot',
			x: (pos.x ?? 0) + 360,
			y: pos.y ?? 0,
			width: 520,
			height: 160,
			plot: { columnRefs: [...ids], showCol: ids.map(() => true) }
		});
	}
</script>

<div class="control-input-vertical">
	{#if !hideInputs}
		<ControlInput label="MESOR (optional)" associate={false}>
			<ColumnSelector bind:value={p.args.mesorIN} excludeColIds={outIds} />
		</ControlInput>
		<ControlInput label="Amplitude" associate={false}>
			<ColumnSelector bind:value={p.args.amplitudeIN} excludeColIds={outIds} />
		</ControlInput>
		<ControlInput label="Acrophase" associate={false}>
			<ColumnSelector bind:value={p.args.acrophaseIN} excludeColIds={outIds} />
		</ControlInput>
		<ControlInput label="Period (optional)" associate={false}>
			<ColumnSelector bind:value={p.args.periodIN} excludeColIds={outIds} />
		</ControlInput>
		<p class="hint">One row per individual in each column.</p>
	{/if}

	<ControlInput label="Acrophase unit">
		<!-- Not bind:value: choosing a unit (even the one already shown) also makes it the
		     user's, in the same undo step (unitAuto.svelte.js). -->
		<select
			value={p.args.unit}
			onchange={(e) => {
				const unit = e.currentTarget.value;
				if (p.args.unitAuto) takeOverUnit(p, unit);
				else p.args.unit = unit;
			}}
		>
			<option value="hours">Hours</option>
			<option value="radians">Radians</option>
			<option value="degrees">Degrees</option>
		</select>
	</ControlInput>
	<div class="control-input-horizontal">
		{#if p.args.unit === 'hours' && !periodWired}
			<ControlInput label="Period (h)">
				<NumberWithUnits bind:value={p.args.period} min="0.1" step="1" />
			</ControlInput>
		{/if}
		<ControlInput label="Alpha">
			<NumberWithUnits bind:value={p.args.alpha} min="0.0001" max="0.9999" step="0.01" />
		</ControlInput>
	</div>
	<ControlInput label="Amplitude and acrophase limits">
		<select
			value={p.args.limits}
			onchange={(e) => (p.args.limits = e.currentTarget.value)}
			title={LIMITS_TOOLTIP}
			data-testid="popcosinor-limits"
		>
			<option value="joint">Joint (conservative)</option>
			<option value="separate">Separate (narrower)</option>
		</select>
	</ControlInput>
	{#if p.args.unitAuto && acrCol}
		<p class="hint">
			Unit read from {upstream ? 'the node the acrophases come from' : 'the values'}. Choose another
			if it is wrong.
		</p>
	{/if}
	{#if p.args.unit === 'hours' && periodWired && ok}
		<p class="hint">Period from the period column: {fmt(result.periodUsed)} h.</p>
	{/if}

	{#if ok}
		<p class="sentence" data-testid="popcosinor-sentence">{sentence}</p>
		<details class="tp-output-panel" open>
			<summary class="tp-output-summary">Results</summary>
			<!-- One block per parameter: the estimate with its store button, then its limits on a
			     line of their own, so nothing is cut off or scrolls at 200 px. -->
			<dl class="params">
				{#each rows as row (row.key)}
					<div class="param" data-param={row.key}>
						<dt>{row.label}</dt>
						<dd class="estimate">
							<span title={exactNumberText(row.value)}>{cell(row, row.value)}</span
							><StoreValueButton
								label={row.label}
								getter={() => row.value}
								defaultName={`popcosinor_${row.key}`}
								source="PopulationCosinor"
							/>
						</dd>
						<dd class="limits">
							{#if Number.isFinite(row.ci[0]) && Number.isFinite(row.ci[1])}
								{row.ciLabel}
								<!-- The range wraps as one piece, never between its two numbers. -->
								<span class="range"
									><span title={exactNumberText(row.ci[0])}>{cell(row, row.ci[0])}</span> to
									<span title={exactNumberText(row.ci[1])}>{cell(row, row.ci[1])}</span></span
								>
							{:else if Number.isFinite(row.ci[1])}
								{row.ciLabel}: no lower limit, upper limit
								<span title={exactNumberText(row.ci[1])}>{cell(row, row.ci[1])}</span>
							{:else}
								no {row.ciLabel}
							{/if}
						</dd>
					</div>
				{/each}
			</dl>
			<p class="stats">
				<span class="stat">k = {result.k}</span>
				{#if Number.isFinite(result.F)}
					<span class="stat"
						>F({result.df1}, {result.df2}) =
						<span title={exactNumberText(result.F)}>{fmt(result.F)}</span><StoreValueButton
							label="F"
							getter={() => result.F}
							defaultName="popcosinor_F"
							source="PopulationCosinor"
						/></span
					>
					<span class="stat"
						>p <span title={exactNumberText(result.pValue)}>{pEquals(result.pValue)}</span
						><StoreValueButton
							label="p-value"
							getter={() => result.pValue}
							defaultName="popcosinor_p"
							source="PopulationCosinor"
						/></span
					>
				{/if}
			</p>
			<div class="tp-stat-actions">
				<button class="tp-stat-btn" onclick={openFullTable}>Open full table</button>
				<button
					class="tp-stat-btn"
					onclick={() => {
						const { headers, rows: csvRows } = getTableData();
						saveStaticDataAsCSV('population_cosinor', headers, csvRows);
					}}>Download CSV</button
				>
			</div>
		</details>
	{:else if mounted && !(p.args.amplitudeIN >= 0 && p.args.acrophaseIN >= 0)}
		<p class="hint">
			Wire an amplitude and an acrophase column with one row per individual, for example the
			amplitude and acrophase outputs of a Cosinor node that fits several columns at one fixed
			period.
		</p>
	{/if}
	{#each result?.warnings ?? [] as w, wi (wi)}
		<p class="warn">{w}</p>
	{/each}
	{#if ok}
		<p class="hint">
			The test asks whether the individuals' rhythms agree in timing well enough to give a
			population amplitude above zero. It uses only the variation between individuals: how well each
			individual's own cosinor fitted does not enter it. It assumes every individual was fitted at
			the same period{periodWired ? '' : ' (wire a period column to check this)'}.
			{#if !result.hasMesor}
				No MESOR column is wired, so no population MESOR is reported.
			{/if}
			{#if result.limits === 'separate'}
				The amplitude and acrophase limits are separate (one at a time; Bingham et al. 1982, as R
				cosinor2): narrower than the joint limits, with approximate amplitude limits. Unlike
				cosinor2, AnCiR gives no acrophase limits and a lower amplitude limit of 0 when the test is
				not significant, and shows a negative lower amplitude limit as 0.
			{:else}
				The amplitude and acrophase limits are the conservative ones from the joint confidence
				region of the mean vector (Cornelissen 2014).
			{/if}
		</p>
	{/if}
</div>

<style>
	/* The panel is a centred flex column: without the stretch a short line sits in the middle. */
	.hint,
	.sentence,
	.warn {
		align-self: stretch;
	}
	.hint {
		font-size: var(--font-xs);
		color: var(--color-text-muted);
		line-height: 1.4;
		margin: var(--space-2) 0 0;
	}
	.sentence {
		font-size: var(--font-sm);
		line-height: 1.4;
		margin: var(--space-2) 0 0;
		overflow-wrap: anywhere;
	}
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
	.tp-output-summary {
		cursor: pointer;
		font-weight: 600;
	}
	.params {
		margin: var(--space-1) 0 0;
	}
	.param {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		align-items: baseline;
		column-gap: var(--space-2);
		padding: var(--space-1) 0;
		border-top: 1px solid var(--color-lightness-90);
	}
	.param dt {
		font-weight: 600;
	}
	.param dd {
		margin: 0;
		font-variant-numeric: tabular-nums;
	}
	/* A number and its store button stay together. */
	.param .estimate {
		white-space: nowrap;
	}
	.param .limits {
		flex-basis: 100%;
		color: var(--color-text-muted);
	}
	.param .limits .range {
		white-space: nowrap;
	}
	.stats {
		display: flex;
		flex-wrap: wrap;
		column-gap: var(--space-5);
		margin: var(--space-2) 0 0;
	}
	/* A statistic and its store button never break apart (or a number at "e-"). */
	.stat {
		white-space: nowrap;
	}
	.tp-stat-actions {
		display: flex;
		flex-wrap: wrap;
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
