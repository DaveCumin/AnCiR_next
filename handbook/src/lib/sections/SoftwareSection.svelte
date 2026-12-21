<script>
	import ChapterSection from '$lib/components/ChapterSection.svelte';
	import ParamTable from '$lib/components/ParamTable.svelte';
</script>

<ChapterSection id="software" num="Appendix B" title="Software Landscape">
	<p>A range of tools are available for chronobiological analysis:</p>

	<ParamTable
		headers={['Tool', 'Platform', 'Notes']}
		rows={[
			[
				'AnCiR',
				'Web browser (no install)',
				'Free, open-source (Apache-2.0). Actograms, periodograms (χ²/Lomb-Scargle/Enright), cosinor, correlogram, FFT, non-parametric rest-activity metrics, circular statistics (Rayleigh, Watson-Williams), and preprocessing. Does not yet cover PRC construction or mixed-effects/GAM modelling.'
			],
			[
				'ActogramJ',
				'ImageJ plug-in',
				'Free, open-source. Requires Java/ImageJ. Strong actogram tools.'
			],
			['RhythmicAlly', 'R/Shiny (web)', 'Free, open-source. Requires R knowledge.'],
			['BioDare2', 'Web browser', 'Free online service. Strong period analysis tools.'],
			[
				'zeitgebr',
				'R package',
				'Free, open-source (GPL-3). Requires R knowledge. Chi-square, Lomb-Scargle and autocorrelation periodograms.'
			],
			[
				'ClockLab',
				'Desktop (Windows, macOS)',
				'Commercial. Comprehensive actogram and analysis suite.'
			],
			[
				'cosinor2',
				'R package',
				'Free, open-source (GPL-3). Requires R knowledge. Population-mean cosinor and tests of differences between population rhythms.'
			],
			[
				'CircadiPy',
				'Python package',
				'Free, open-source. Requires Python knowledge. Actograms and cosinor fits.'
			]
		]}
	/>
</ChapterSection>
