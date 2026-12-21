<script>
	import ChapterSection from '$lib/components/ChapterSection.svelte';
	import MethodTable from '$lib/components/MethodTable.svelte';
</script>

<ChapterSection id="comparison" num="Appendix C" title="Tool Comparison">
	<MethodTable
		headers={['Feature', 'AnCiR', 'ActogramJ', 'RhythmicAlly', 'BioDare2']}
		rows={[
			['Browser-based (no install)', '✅', '❌', '–', '✅'],
			['No programming required', '✅', '✅', '✅', '✅'],
			['CSV/Excel import', '✅', '–', '–', '–'],
			['Actograms', '✅', '✅', '✅', '❌'],
			['Chi-squared periodogram', '✅', '✅', '✅', '–'],
			['Lomb-Scargle periodogram', '✅', '✅', '✅', '✅'],
			['Cosinor analysis', '✅', '❌', '–', '–'],
			['Correlogram / NPCRA', '✅', '❌', '–', '❌'],
			['Preprocessing pipeline', '✅', 'Partial', '–', 'Partial'],
			['Mixed-effects models / GAMs', '❌', '❌', '❌', '❌'],
			['Circular statistics', '✅', '❌', 'Partial', '❌'],
			['Open source', '✅', '✅', '✅', '✅']
		]}
	/>
	<p>
		Entries for the other tools were checked in December 2026 against each tool&rsquo;s own site,
		code repository or paper. A ❌ means the feature is not listed there. A dash (–) means the entry
		could not be verified from those sources, so no claim is made.
	</p>
</ChapterSection>
