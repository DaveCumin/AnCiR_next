<script>
	// Test fixture: the shape of a node's results panel (Cosinor.svelte and the other fit
	// nodes). The result is the panel's own state; the results block reads it through a
	// {@const}, a derived owned by that block, and a value button stores a number from it.
	// While the node recomputes a spinner takes the block's place, destroying the block and
	// its button; the recompute then rewrites the state the {@const} read.
	import StoreValueButton from '$lib/components/inputs/StoreValueButton.svelte';
	import { provideStoredValueOwner } from '$lib/core/storedValueClaims.js';

	let { p } = $props();
	provideStoredValueOwner('tp', () => p?.id);

	let calculating = $state(false);
	let result = $state({ R: 0.5 });

	/** The recompute starts: the spinner replaces the results. */
	export function startCompute() {
		calculating = true;
	}
	/** The recompute's result lands (the spinner is still up). */
	export function land(R) {
		result = { R };
	}
	/** The spinner goes and the results show again. */
	export function finish() {
		calculating = false;
	}
</script>

{#if calculating}
	<p>Computing…</p>
{:else}
	{@const r = result}
	<p>
		R = {r.R}
		<StoreValueButton label="R" getter={() => r?.R} defaultName="fixture_R" source="Fixture" />
	</p>
{/if}
