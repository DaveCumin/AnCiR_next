<script>
	// @ts-nocheck
	// Test fixture: every plot's control panel body, as ControlDisplay mounts it for the selected
	// plot (`<Plot theData={plot.plot} which="controls" />`, inside the edit recorder), for every
	// plot in the session at once. The tab shown is appState.currentControlTab, as in the app.
	import { core, appConsts } from '$lib/core/core.svelte.js';
	import { plotEditScope } from '$lib/plots/plotEditScope.js';
</script>

{#each core.plots as plot (plot)}
	{@const P = appConsts.plotMap.get(plot.type)?.plot ?? null}
	{#if P}
		<div data-plot-controls={plot.type} {@attach plotEditScope(() => plot)}>
			<P theData={plot.plot} which="controls" />
		</div>
	{/if}
{/each}
