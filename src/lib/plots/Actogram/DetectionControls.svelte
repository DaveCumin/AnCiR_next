<script>
	// @ts-nocheck
	// The onset/offset DETECTION settings of a marker block: which rule finds the marker on
	// each row (template match, threshold crossing, N of M bins; onsetUnwrap.js
	// detectMarkers) and how a bin is scored active (above a percentile of the row's
	// activity, or above a count). One component for the three places a block is set up, so
	// they cannot drift apart: a marker rule (MarkerRuleBlock.svelte), a series' own block
	// and a rule instance (PhaseMarker.svelte).
	//
	// `source` is what the values are read from (a MarkerRule, or a block's `cfg`); `commit`
	// receives a patch of the changed settings and writes it the way its caller writes (a
	// rule's one-undo-step op, a plain assignment, or a detach-then-edit). Numbers commit on
	// `change`, not on every keystroke.
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import { methodNote } from './markerMethod.js';

	let { source, commit } = $props();

	const detection = $derived(source.detection ?? 'template');
	const mode = $derived(source.thresholdMode ?? 'centile');

	/** A committed number, or undefined (and the field reset) when it is not one. */
	function setNumber(key, e, { min = 0, max = Infinity, integer = false } = {}) {
		const raw = e.currentTarget.value;
		let n = integer ? parseInt(raw, 10) : parseFloat(raw);
		if (!Number.isFinite(n)) {
			e.currentTarget.value = source[key] ?? '';
			return;
		}
		n = Math.min(max, Math.max(min, n));
		e.currentTarget.value = String(n);
		if (n !== source[key]) commit({ [key]: n });
	}
</script>

<div class="detection-controls">
	<ControlInput label="Detection">
		<select
			class="detection-select"
			value={detection}
			onchange={(e) => commit({ detection: e.currentTarget.value })}
		>
			<option value="template">Template match</option>
			<option value="threshold">Threshold crossing</option>
			<option value="nofm">N of M bins</option>
		</select>
	</ControlInput>

	{#if detection === 'template'}
		<div class="control-input-horizontal">
			<ControlInput label="N (h)">
				<input
					type="number"
					class="rule-num"
					min="0"
					max="100"
					value={source.templateHrsBefore}
					onchange={(e) => setNumber('templateHrsBefore', e, { max: 100 })}
				/>
			</ControlInput>
			<ControlInput label="M (h)">
				<input
					type="number"
					class="rule-num"
					min="0"
					max="100"
					value={source.templateHrsAfter}
					onchange={(e) => setNumber('templateHrsAfter', e, { max: 100 })}
				/>
			</ControlInput>
		</div>
	{:else if detection === 'nofm'}
		<div class="control-input-horizontal">
			<ControlInput label="N (bins)">
				<input
					type="number"
					class="rule-num"
					min="1"
					step="1"
					value={source.minActiveBins}
					onchange={(e) => setNumber('minActiveBins', e, { min: 1, integer: true })}
				/>
			</ControlInput>
			<ControlInput label="M (bins)">
				<input
					type="number"
					class="rule-num"
					min="1"
					step="1"
					value={source.windowBins}
					onchange={(e) => setNumber('windowBins', e, { min: 1, integer: true })}
				/>
			</ControlInput>
		</div>
	{/if}

	<div class="control-input-horizontal">
		<ControlInput label="Active above">
			<select
				class="threshold-mode"
				value={mode}
				onchange={(e) => commit({ thresholdMode: e.currentTarget.value })}
			>
				<option value="centile">Percentile</option>
				<option value="value">Count</option>
			</select>
		</ControlInput>
		{#if mode === 'value'}
			<ControlInput label="Count">
				<input
					type="number"
					class="rule-num"
					step="any"
					value={source.thresholdValue}
					onchange={(e) => setNumber('thresholdValue', e, { min: -Infinity })}
				/>
			</ControlInput>
		{:else}
			<ControlInput label="%">
				<input
					type="number"
					class="rule-num"
					min="0"
					max="100"
					value={source.centileThreshold}
					onchange={(e) => setNumber('centileThreshold', e, { max: 100 })}
				/>
			</ControlInput>
		{/if}
	</div>
	<p class="method-note">{methodNote(detection, mode)}</p>
</div>

<style>
	.detection-controls {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		width: 100%;
		margin-bottom: var(--space-2);
	}
	.detection-select,
	.threshold-mode {
		max-width: 100%;
	}
	/* The same look as the notes and number fields around it (MarkerRuleBlock's .rule-note,
	   PhaseMarker's .lock-hint and .rule-num), which are scoped to those components. */
	.rule-num {
		width: 100%;
		min-width: 0;
		box-sizing: border-box;
	}
	.method-note {
		margin: 0;
		font-size: var(--font-xs);
		color: var(--color-lightness-45);
	}
</style>
