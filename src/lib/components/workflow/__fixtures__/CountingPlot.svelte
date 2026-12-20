<script>
	// @ts-nocheck
	// A plot that lays out to `renderBox` and counts how often it had to: `layouts` goes up
	// once per run of the effect that reads the box, as a real plot's axes re-run.
	let { theData } = $props();

	$effect(() => {
		const box = theData.plot.renderBox;
		theData.plot.layouts.push(box ? `${box.w}x${box.h}` : 'none');
	});
</script>

<svg width={theData.plot.renderBox?.w ?? 0} height={theData.plot.renderBox?.h ?? 0}></svg>
