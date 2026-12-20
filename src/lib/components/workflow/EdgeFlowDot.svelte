<svelte:options namespace="svg" />

<script>
	// @ts-nocheck
	// The dot that travels a canvas wire once, when the wire is first drawn (WorkflowEdges).
	//
	// Its own component so that two things hold for the life of one wire:
	//  - the start delay is chosen ONCE. Chosen in the parent's template, the random delay was
	//    re-rolled whenever the wire's path changed (dragging a node), which re-timed an
	//    animation that had already played;
	//  - the dot LEAVES the page when it has finished. Left in place (invisible, held by
	//    `forwards`), every finished dot stayed a filtered, animated element for the browser to
	//    carry: 842 of them on a large session (efficiency review 2026-12-20, finding 1).
	import { untrack } from 'svelte';
	import { flowDotDelay } from './flowDot.js';

	let { d, index } = $props();

	const delay = untrack(() => flowDotDelay(index));
	let done = $state(false);
</script>

{#if !done}
	<circle
		class="edge-flow-dot"
		r="4"
		style:offset-path={`path('${d}')`}
		style:animation-delay={`${delay}s`}
		onanimationend={() => (done = true)}
	/>
{/if}

<style>
	.edge-flow-dot {
		fill: var(--color-accent);
		filter: drop-shadow(0 0 4px var(--color-accent));
		stroke: none;
		opacity: 0;
		/* The duration is FLOW_DOT_DURATION_S (flowDot.js). Plays once; the dot is removed
		   on animationend, and `forwards` keeps it invisible until then. */
		animation: flowDot 1.5s linear forwards;
	}

	@keyframes flowDot {
		0% {
			offset-distance: 0%;
			opacity: 0;
		}
		5% {
			offset-distance: 5%;
			opacity: 1;
		}
		95% {
			opacity: 1;
		}
		100% {
			offset-distance: 100%;
			opacity: 0;
		}
	}
</style>
