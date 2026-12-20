<script>
	// @ts-nocheck
	// The part of the canvas that hosts plot previews, as WorkflowEditor.svelte writes it: an
	// each block over the node list, with each plot's size read from a map and defaulted in a
	// FRESH object. Every graph edit hands this a new array of new node objects.
	import EmbeddedPlot from '../EmbeddedPlot.svelte';

	let { nodes, sizes = {} } = $props();
</script>

{#each nodes as node (node.id)}
	{@const pSize = sizes[node.id] ?? { w: 240, h: 140 }}
	<EmbeddedPlot plot={node.plotObj} size={pSize} />
{/each}
