<script>
	// @ts-nocheck
	// One compute target of NodeComputeHost: mounts the node's hidden compute-only instance
	// while nothing visible claims it (after the grace period), and stands it down AT ONCE
	// when something does. One per target, so a claim re-runs only its own target's test
	// (P11): the host used to re-walk the whole session and re-test every target on each claim
	// (9,539 walks in one load of exemplar 37).
	import { appConsts } from '$lib/core/core.svelte.js';
	import { hasComputeOwner } from '$lib/core/computeOwners.svelte.js';
	import { countOp } from '$lib/core/opCounts.js';
	import { loadProgress } from '$lib/core/loadProgress.svelte.js';
	import ErrorBoundary from '$lib/components/reusables/ErrorBoundary.svelte';
	import NodeOwner from '$lib/components/workflow/NodeOwner.svelte';

	let { target: t, graceMs } = $props();

	// The host hands every slot a new target object whenever it re-walks the session; the
	// key is the same string, so through this derived the claim test below does not re-run.
	const key = $derived(t.key);
	const claimed = $derived.by(() => {
		countOp('unclaimed');
		return hasComputeOwner(key);
	});
	// While the canvas is still mounting a loaded session's cards a batch at a time, a node
	// not mounted YET is not unclaimed: hidden instances wait until the reveal is done.
	const waiting = $derived(claimed || loadProgress.revealing);

	// Unclaimed for the whole grace period. A short gap (a panel remounting) mounts nothing:
	// whichever instance mounts next picks up the node memo.
	let settled = $state(false);
	$effect(() => {
		if (waiting) {
			settled = false;
			return;
		}
		const timer = setTimeout(() => (settled = true), graceMs);
		return () => clearTimeout(timer);
	});

	const Comp = $derived.by(() => {
		if (t.kind === 'tableprocess') return appConsts.tableProcessMap.get(t.name)?.component;
		if (t.kind === 'process') return appConsts.processMap.get(t.name)?.component;
		return appConsts.plotMap.get(t.name)?.plot;
	});
</script>

{#if !claimed && settled && Comp}
	<div data-compute-key={t.key}>
		<!-- One boundary per hidden instance. Without it, ONE node that throws here unmounts
		     the host and with it the compute of every other node nobody is looking at
		     (ROB-12). The error box itself is off screen; reportError's toast is what the
		     user sees. -->
		<ErrorBoundary
			source="background"
			context={`calculating "${t.obj?.displayName ?? t.obj?.name ?? t.name}"`}
		>
			{#if t.kind === 'plot'}
				<Comp theData={t.obj} which="compute" />
			{:else}
				<!-- Function binding (no-op setter): see CanvasNodeControls. -->
				<NodeOwner owner={t.obj}><Comp bind:p={() => t.obj, () => {}} /></NodeOwner>
			{/if}
		</ErrorBoundary>
	</div>
{/if}
