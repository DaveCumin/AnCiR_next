<script module>
	// @ts-nocheck
	import NumberWithUnits from '$lib/components/inputs/NumberWithUnits.svelte';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import AttributeSelect from '$lib/components/inputs/AttributeSelect.svelte';
	import { fftFilter, FILTER_LENGTHS } from '$lib/utils/filters.js';

	// `length` is the transform length (utils/filters.js TRANSFORM LENGTH). The default here,
	// 'pad', is what a node saved before the option existed means, so saved sessions give the
	// same values; a NEW node gets 'mirror' (definition.newNodeArgs), which leaves less error
	// at the ends of the record than padding on every record tried and, unlike 'exact', does
	// not ring when the record holds a non-whole number of cycles.
	const frequencyfilter_defaults = new Map([
		['type', { val: 'low' }],
		['low', { val: 0.1 }],
		['high', { val: 0.4 }],
		['length', { val: 'pad' }]
	]);

	export const frequencyFilterTypeOptions = ['low', 'high', 'band'];
	export const frequencyFilterTypeDisplay = ['Low-pass', 'High-pass', 'Band-pass'];
	export const frequencyFilterLengthOptions = FILTER_LENGTHS;
	export const frequencyFilterLengthDisplay = [
		'Record + mirror image',
		"Record's own length",
		'Zero-padded to a power of 2'
	];

	// Column-process: transform one column's data → filtered array (same length).
	// Cutoffs are normalized frequency (fraction of Nyquist, 0..1). Assumes the
	// input is uniformly sampled in time.
	export function frequencyfilter(x, args) {
		const type = args.type ?? 'low';
		const low = Number(args.low ?? 0);
		const high = Number(args.high ?? 1);
		return fftFilter(x, { type, low, high, length: args.length ?? 'pad' });
	}

	/**
	 * Empty-passband warning for the node's ⚠ badge (processWarnings.js). The
	 * compute above is UNCHANGED — a band-pass whose low cutoff sits above its
	 * high cutoff keeps no frequencies and emits all zeros — this message just
	 * says so. Args-only (no input data needed), pure, unit-testable.
	 */
	export function frequencyfilterWarnings(args) {
		if ((args.type ?? 'low') !== 'band') return [];
		const low = Number(args.low ?? 0);
		const high = Number(args.high ?? 1);
		if (!(low > high)) return [];
		return [
			`A band-pass keeps the frequencies between its cutoffs, and here the low cutoff (${low}) ` +
				`is above the high cutoff (${high}), so the passband is empty and the output is all ` +
				`zeros. Swap or adjust the cutoffs so the low one is below the high one.`
		];
	}

	export const definition = {
		displayName: 'Frequency Filter',
		func: frequencyfilter,
		defaults: frequencyfilter_defaults,
		// A new node mirrors the record (see the defaults above); a saved one keeps its rule.
		newNodeArgs: { length: 'mirror' },
		// Free-process warnings channel: derived at render time by the node
		// components (processWarnings.js), never stored, so it cannot go stale.
		getWarnings: (p) => frequencyfilterWarnings(p.args ?? {}),
		nodeSpec: {
			id: 'process.frequencyfilter',
			// disallowTypes: a time column is refused: the filter is only meaningful on number
			// columns (core/processInputRules.js). sameType: true: the safe default.
			inputs: [
				{
					name: 'input',
					kind: 'column',
					cardinality: 'one',
					disallowTypes: ['time'],
					sameType: true
				}
			],
			outputs: [{ name: 'output', kind: 'column', cardinality: 'one' }]
		}
	};
</script>

<script>
	// @ts-nocheck
	import ProcessShell from '$lib/core/ProcessShell.svelte';

	let { p = $bindable() } = $props();
</script>

<ProcessShell {p}>
	<ControlInput label="Filter type">
		<AttributeSelect
			bind:value={p.args.type}
			options={frequencyFilterTypeOptions}
			optionsDisplay={frequencyFilterTypeDisplay}
		/>
	</ControlInput>

	{#if p.args.type === 'high' || p.args.type === 'band'}
		<ControlInput label="Low cutoff">
			<NumberWithUnits bind:value={p.args.low} step="0.01" min={0} max={1} />
		</ControlInput>
	{/if}

	{#if p.args.type === 'low' || p.args.type === 'band'}
		<ControlInput label="High cutoff">
			<NumberWithUnits bind:value={p.args.high} step="0.01" min={0} max={1} />
		</ControlInput>
	{/if}

	<ControlInput label="Transform">
		<AttributeSelect
			bind:value={p.args.length}
			options={frequencyFilterLengthOptions}
			optionsDisplay={frequencyFilterLengthDisplay}
		/>
	</ControlInput>

	<div class="info-text" data-testid="frequencyfilter-length-note">
		{#if p.args.length === 'mirror'}
			The record is transformed with its mirror image after it, so the filter sees a signal that
			continues smoothly past both ends. No zeros are added.
		{:else if p.args.length === 'exact'}
			The record is transformed at its own length. No zeros are added, but the transform treats the
			record as repeating, so if its end does not meet its start (a rhythm over a non-whole number
			of cycles) the output rings at both ends.
		{:else}
			The record is zero-padded to the next power of two before the transform (the method of
			sessions saved before this option). The padding pulls the filtered values near the ends of the
			record towards its mean; "Record + mirror image" does not.
		{/if}
	</div>
	<div class="info-text">
		Cutoffs are a fraction of the Nyquist frequency (0 = DC, 1 = fastest resolvable). Assumes evenly
		sampled data. Blanks before the first and after the last value are ignored; a blank in between
		is filled with the mean for the transform and stays blank in the output.
	</div>
</ProcessShell>

<style>
	.info-text {
		font-size: var(--font-sm);
		color: var(--text-secondary, var(--color-text-muted));
		font-style: italic;
		margin-top: var(--space-2);
		word-break: break-word;
	}
</style>
