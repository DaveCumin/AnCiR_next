<script>
	// Names the node whose editor `children` renders, for the column pickers inside it
	// (core/nodeOwner.js): they leave out the node's own outputs and anything computed from
	// them, so no node can be wired into itself.
	import { setNodeOwner } from '$lib/core/nodeOwner.js';

	let { owner, children } = $props();

	setNodeOwner(() => owner);
</script>

{@render children?.()}
