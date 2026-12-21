<script>
	import ChapterSection from '$lib/components/ChapterSection.svelte';
	import Recipe from '$lib/components/Recipe.svelte';
	import NoteBox from '$lib/components/NoteBox.svelte';

	// Chapter cross-links are raw HTML, so they carry double quotes. Held as
	// constants rather than inline attributes: an inline single-quoted attribute
	// containing double quotes is rewritten by Prettier into a broken one.
	const CH_11_13 = 'Chapters <a href="#ch11">11</a> and <a href="#ch13">13</a>';
	const CH_5 = 'Chapter <a href="#ch5">5</a>';
	const CH_5_6 = 'Chapters <a href="#ch5">5</a> and <a href="#ch6">6</a>';
	const CH_6_13 = 'Chapters <a href="#ch6">6</a> and <a href="#ch13">13</a>';
	const CH_7 = 'Chapter <a href="#ch7">7</a>';
	const CH_7_12 = 'Chapters <a href="#ch7">7</a> and <a href="#ch12">12</a>';
	const CH_9 = 'Chapter <a href="#ch9">9</a>';
</script>

<ChapterSection id="recipes" num="Recipes" title="Recipes: Common Tasks, Start to Finish">
	<p class="chapter-intro">
		The method chapters explain <em>how</em> each analysis works. This section is the other way
		round: it starts from a <strong>goal</strong> and walks you through the exact node chain that gets
		you there, using a ready-made example session you can open in AnCiR and take apart. Each recipe links
		back to the chapter that explains the reasoning.
	</p>

	<NoteBox title="How to use a recipe">
		<p>
			Click <strong>Open this example in AnCiR</strong> to load the finished workflow on the canvas,
			then follow the steps below against it. Double-click any node to see its settings, and change
			a value to watch every downstream plot update. The numbers quoted under
			<em>What to read off</em> are the values baked into that example session.
		</p>
	</NoteBox>

	<h3 class="section-head">Detecting and describing a rhythm</h3>

	<Recipe
		title="First, is there a rhythm at all?"
		chapters={CH_5_6}
		when="Before you quantify anything. A periodogram always returns a &lsquo;peak period&rsquo;, even for noise, so you need a way to tell a real rhythm from nothing."
		data="A single time column and one activity/value column, several days long."
		steps={[
			'<strong>Import file</strong> (Sources), or open the example, which contains two records with the same average activity: one intact, one arrhythmic (as after SCN ablation).',
			'<strong>Actogram</strong> (Plots) on each: the intact record shows an obvious activity band; the arrhythmic one shows none.',
			'<strong>Periodogram</strong> (Plots) on each. Compare the <strong>peak power</strong>, not just the peak period.'
		]}
		readoff="The arrhythmic periodogram does <em>not</em> go blank. It still reports a peak period, but at low power and with no band in the actogram. The intact record has a tall, significant peak and a clear band."
		pitfall="Never report a peak period without its <strong>power</strong> and a look at the raw actogram. A bare period number is meaningless on its own."
		session="sessions/demos/demo-workflow-arrhythmic.json"
		sessionLabel="Open the arrhythmic negative-control example"
	/>

	<Recipe
		title="Measure a rhythm's period (τ)"
		chapters={CH_5_6}
		when="You want the endogenous period of a rhythm running without a zeitgeber (e.g. an animal in constant darkness), or you simply need τ before fixing it in a cosinor fit."
		data="A time column and an activity column spanning at least 7 cycles, preferably 10&ndash;14."
		steps={[
			'<strong>Actogram</strong> (Plots), double-plotted. A rhythm whose τ differs from 24 h drifts steadily across days instead of sitting vertical (right = τ &gt; 24 h, left = τ &lt; 24 h).',
			'<strong>Periodogram</strong> (Plots) with method <strong>Lomb-Scargle</strong> to estimate τ numerically.',
			'<strong>Rhythmicity Analysis</strong> (Analysis) to output the peak period as a wireable number for a table or downstream comparison.'
		]}
		readoff="The example free-runs at τ ≈ 24.8 h; the periodogram recovers a peak at <strong>24.85 h</strong>. The actogram band visibly leans to the right against the 24 h grid."
		pitfall="Do not read τ from the chi-square (Sokolove-Bushell) periodogram by default. Its classic form can underestimate the period (Tackenberg and Hughey 2021<sup class='cite'><a href='#ref-32'>[32]</a></sup>), and AnCiR's version, which keeps every sample, drifts toward long periods when the rhythm is weak. Use chi-squared to test <em>whether</em> there is a rhythm and Lomb-Scargle to measure it (Chapter 6)."
		session="sessions/demos/demo-workflow-free-running.json"
		sessionLabel="Open the free-running period example"
	/>

	<Recipe
		title="Measure a rhythm's phase (acrophase)"
		chapters={CH_7}
		when="You want the time of day at which a rhythm peaks (the single most reported circadian parameter), with a confidence interval."
		data="A time column and a value column. Sparse or unevenly sampled data are fine; fix the period if you already know it."
		steps={[
			'<strong>Remove Trend</strong> (Filtering, linear) first if there is a slow baseline drift; a trend biases the MESOR and inflates the amplitude.',
			'<strong>Cosinor</strong> (Fitting): keep <strong>Use fixed period</strong> ticked (a new node with a time column as x starts ticked, at 24 h) and enter 24 h (or your measured τ), <strong>N harmonics</strong> = 1, and <strong>CI level</strong> 95% (the last two appear once <strong>Use fixed period</strong> is ticked; without it the node has no p-value or confidence intervals, and says so). With a time column as x a new node reports <strong>Clock time of day</strong>; check <strong>Phase reference</strong> on a session saved earlier.',
			'Read the <strong>acrophase</strong>, <strong>amplitude</strong>, <strong>MESOR</strong> and F-test p-value from the node; overlay the fitted curve on a scatterplot to sanity-check it.'
		]}
		readoff="Acrophase as the time of peak in hours (already in hours, no conversion needed). With a time column as x a new node gives it as clock time of day, shown as a clock reading beside the decimal hours, for example 16:38 (16.63 h); with <strong>Phase reference</strong> set to <strong>Since first sample</strong> (and on any number x) it is hours after the first sample. Amplitude and MESOR with their 95% CIs, plus an F-test p-value for whether a rhythm is present at all."
		pitfall="Always state the <strong>reference time</strong> the acrophase is measured from, which the node names in each label: <strong>clock time, h</strong> or <strong>h after start</strong>. Measured from the first sample, a record starting at 07:00 that peaks at 14:00 reads 7 h, not 14 h; sessions saved before clock time became the default for new nodes still report it that way. Remember the F-test assumes independent residuals, so dense, autocorrelated data make its p-value optimistic. And if you took the period from a periodogram of the same record, the F-test is not corrected for that search: use the fit to describe the rhythm, and the periodogram's family-wise p or a Surrogate Test to show it exists (Chapter 7)."
		session="sessions/demos/demo-tp-cosinor.json"
		sessionLabel="Open the Cosinor example"
	/>

	<Recipe
		title="Is there a rhythm in the population? (population-mean cosinor)"
		chapters={CH_7}
		when="Several individuals were each measured over time, and you want one rhythm for the population they were drawn from, with honest confidence limits. Fit each individual, then combine; do not pool everyone's readings into one fit."
		data="A time column and one value column per individual (at least 3 individuals; more is much better), and a period known in advance."
		steps={[
			'One <strong>Cosinor</strong> node (Fitting) with every individual wired into <strong>y</strong>: tick <strong>Use fixed period</strong>, enter the period, <strong>N harmonics</strong> = 1. Its mesor, amplitude, acrophase and period ports now hold one value per individual.',
			'<strong>Population cosinor</strong> (Analysis): wire those four ports into its <strong>mesor</strong>, <strong>amplitude</strong>, <strong>acrophase</strong> and <strong>period</strong> inputs. Check <strong>Acrophase unit</strong>.',
			'Read the population MESOR, amplitude and acrophase with their limits, and the zero-amplitude F test; a <strong>Table</strong> lays them out for a report.'
		]}
		readoff="In the example (ten simulated individuals, hourly for four days, fixed 24 h): MESOR 10.21 (95% CI 9.49 to 10.93), amplitude 2.85 (2.27 to 3.44), acrophase 14.36 h (13.37 to 15.42), F(2, 8) = 108.5, p = 1.6 × 10<sup>−6</sup>. The population amplitude is a little below the mean of the ten individual amplitudes (2.95) because the individuals do not peak at quite the same time."
		pitfall="Blank limits are a result, not an error: when the test is not significant, zero amplitude is inside the confidence region, so there is no lower amplitude limit and no acrophase limit. The test uses only the differences between individuals, so three or four individuals give it very little power."
		session="sessions/demos/demo-tp-populationcosinor.json"
		sessionLabel="Open the Population cosinor example"
	/>

	<h3 class="section-head">Comparing two groups</h3>

	<Recipe
		title="Do two groups peak at different times? (phase difference)"
		chapters={CH_7_12}
		when="The canonical &lsquo;does the treatment shift the clock?&rsquo; question: comparing acrophases (or onset times) between two groups."
		data="Repeated recordings from several subjects per group (the example uses 8 per group over 4 days)."
		steps={[
			"One <strong>Cosinor</strong> node per group (fixed 24 h). Because a scalar metric port emits one value per Y input, the <strong>acrophase</strong> port becomes that group's whole distribution of per-subject peak times. Keep <strong>Phase reference</strong> on <strong>Clock time of day</strong> (what a new node uses on a time column): measured from each recording's first sample instead, peak times from recordings that start at different clock times are not on a common clock.",
			'Wire both acrophase columns into the <strong>Circular phase plot</strong> (Plots). Each group appears as a coloured cluster on a 24 h clock with its mean-resultant vector.',
			'Wire the same two columns into the <strong>Rayleigh test</strong> (Analysis), with <strong>Also run Watson-Williams test</strong> ticked.'
		]}
		readoff="Rayleigh R and p per group (is each group clustered at all?), and a Watson-Williams F and p for whether they share a mean phase. In the example, group A peaks ≈ 7.4 h and B ≈ 14.2 h; R ≈ 0.97/0.99; Watson-Williams F ≈ 292, p ≈ 9e-11, so the groups differ."
		pitfall="Never compare acrophases with an ordinary t-test: 23:00 and 01:00 are two hours apart on the clock but 22 hours apart to a linear test. Use Watson-Williams (the circular analogue)."
		session="sessions/demos/demo-workflow-phase-groups.json"
		sessionLabel="Open the group phase-comparison example"
	/>

	<Recipe
		title="Is a rhythm parameter different between two groups?"
		chapters={CH_11_13}
		when="You have extracted a scalar per subject (amplitude, MESOR, IS, M10&hellip;) and want to know whether two groups differ on it, with the assumptions behind the test checked for you."
		data="One value per subject in each of two groups (e.g. an amplitude column per group from a Cosinor fit). If the two columns are the same subjects measured twice, this is a paired design: see the pitfall."
		steps={[
			'Produce the per-subject scalar (e.g. <strong>Cosinor</strong> amplitude, or a <strong>Nonparametric RA</strong> metric) for each group.',
			'<strong>Compare groups (stats)</strong> (Analysis) with <strong>Method</strong> on <strong>Auto</strong>: it runs a Welch t-test for two groups (one-way ANOVA with Tukey-Kramer post-hoc for three or more) and names the test it ran. It does not switch test for you: it checks each group for normality (Jarque-Bera) and warns when a group looks non-normal or the variances differ more than fourfold. If it warns, set <strong>Method</strong> to <strong>Mann-Whitney U</strong> (or Kruskal-Wallis for three or more groups).',
			"Add a <strong>Boxplot</strong> (Plots) to show medians, spread and outliers alongside the test. With <strong>Significance bars</strong> set to <strong>Show</strong> it draws a bracket over each pair, labelled with that comparison's p-value (for example p = 0.012, or p &lt; 0.001)."
		]}
		readoff="Which test ran and any assumption warnings, the p-value against your α, the effect size, and (from the boxplot) the direction and size of the difference. A small p says a difference this large would be unlikely if the groups did not differ; the effect size and the boxplot say how large the difference is. A large p does not show the groups are the same."
		pitfall="A p-value alone is not enough. Always pair it with the effect size (the actual difference and its spread) so readers can judge biological, not just statistical, significance. And check the design: if the two columns are the same subjects measured twice (before and after), set <strong>Design</strong> to <strong>Paired (matched rows)</strong> and choose the paired t-test or the Wilcoxon signed-rank test; testing paired data as independent groups can miss a change every subject shows."
		session="sessions/demos/demo-workflow-stats-two-group.json"
		sessionLabel="Open the compare-two-groups example"
	/>

	<Recipe
		title="Characterise a fragmented rest-activity rhythm"
		chapters={CH_9}
		when="Clinical or ageing actigraphy where the rhythm is not a clean sine, and you want robust, shape-free descriptors and a group contrast."
		data="A time column and an activity column per subject, binned to the analysis epoch (e.g. 1 h)."
		steps={[
			"One <strong>Nonparametric RA</strong> node (Analysis) per group. Each metric port (IS, IV, RA, M10, L5) emits that group's distribution.",
			'A <strong>Cosinor</strong> node on the same subjects for the model-based view (amplitude, acrophase); combining non-parametric and model-based is the recommended pairing.',
			'<strong>Compare groups (stats)</strong> (Analysis) on the metric of interest, and an <strong>actogram</strong> of one representative subject per group.'
		]}
		readoff="IS (day-to-day stability, →1), IV (fragmentation, →0 consolidated), RA = (M10&minus;L5)/(M10+L5). The example's consolidated phenotype has IS ≈ 0.98, IV ≈ 0.4, RA ≈ 0.95; the fragmented one IS ≈ 0.45, IV ≈ 1.4, RA ≈ 0.6."
		pitfall="IS and IV are strongly <strong>epoch-dependent</strong>: values at 1-minute and 1-hour epochs are not comparable, so always report the epoch and match it across groups."
		session="sessions/demos/demo-workflow-rest-activity.json"
		sessionLabel="Open the rest-activity profile example"
	/>

	<Recipe
		title="Import GGIR or pyActigraphy output into AnCiR"
		chapters={CH_9}
		when="Your actigraphy began as raw acceleration or a device file and was processed in GGIR (R) or pyActigraphy (Python), and you want the rest-activity measures, plots and group statistics in AnCiR. Raw-acceleration processing (calibration, the activity metric, those tools' non-wear detection) and sleep scoring stay in those tools: AnCiR starts from one activity value per epoch."
		data="A CSV file with one row per epoch: a time column, an activity column, and the tool's invalid-epoch or non-wear flag if it gives one."
		steps={[
			'<strong>From GGIR</strong><sup class="cite"><a href="#ref-69">[69]</a></sup>: part 5 can write its epoch-level time series as CSV files (parameters <code>save_ms5rawlevels = TRUE</code> and <code>save_ms5raw_format = &quot;csv&quot;</code>) into a folder under <code>meta/ms5.outraw</code> in the output directory. The GGIR documentation lists the columns <code>timenum</code> (UTC time in seconds since 1 January 1970), <code>ACC</code> (the metric set by <code>acc.metric</code>, ENMO by default) and <code>invalidepoch</code> (1 for an invalid epoch, such as non-wear). Its pages differ on some defaults and on the spelling of the folder, so check what your version writes.',
			'<strong>From pyActigraphy</strong><sup class="cite"><a href="#ref-70">[70]</a></sup>: read the device file with the matching <code>read_raw_*</code> function; the activity series is the <code>data</code> attribute of the object it returns. The documentation (version 1.2.3) describes no CSV export, so write the series out with pandas (for example <code>to_csv</code>) and check that the file has a date-time column and an activity column.',
			'<strong>Import file</strong> (Sources). For a GGIR <code>timenum</code> column, set the column type to <strong>Time (epoch seconds)</strong> in the preview; for a date-time text column, check the format AnCiR detected. Set the column&rsquo;s <strong>time zone</strong> to where the recording was made, so clock-time onsets read as local time (<a href="#time-zones">Time zones and daylight saving</a>).',
			'Bring in the flag column too, and make the flagged epochs missing, not zero: blank them with <strong>Filter</strong> (Filtering), or find non-wear in AnCiR with <strong>Mark Non-wear</strong>. Then continue with an <strong>Actogram</strong> and <strong>Nonparametric RA</strong>.'
		]}
		readoff="An actogram of the imported column shows each day at the right clock time. If every day is shifted by a whole number of hours, the time zone is wrong."
		pitfall="GGIR imputes invalid epochs by default (its part 2 replaces them with the mean of the valid values at the same time on other days) and keeps a record of which it imputed, and with <code>mask_inactivity</code> switched on, pyActigraphy&rsquo;s <code>data</code> attribute filters the masked (inactive) data out. Know what your file contains, then either exclude the flagged epochs or report the imputation. Report the tool and its version, the preprocessing and the activity metric as separate items (Tonon et al. 2026<sup class='cite'><a href='#ref-68'>[68]</a></sup>; Chapter 13)."
	/>

	<h3 class="section-head">Reading tricky records</h3>

	<Recipe
		title="Detect a free-running (non-24) rhythm in a person"
		chapters={CH_5_6}
		when="Sleep-wake data that drift later (or earlier) every day. It is the human counterpart of the free-running mouse, and a recognised clinical presentation in blind individuals."
		data="A long sleep-wake or activity record (weeks), so the drift can accumulate visibly."
		steps={[
			'<strong>Actogram</strong> (Plots), double-plotted. A 24 h rhythm sits vertical; this one leans as the sleep window walks around the clock.',
			'<strong>Periodogram</strong> (Plots, Lomb-Scargle) to recover τ numerically.'
		]}
		readoff="The example runs at τ ≈ 24.5 h, drifting about half an hour later each day and circling the clock over roughly seven weeks; the periodogram peak sits just above 24 h."
		pitfall="A rhythm that merely looks irregular in clock time may be a perfectly regular non-24 rhythm; the double-plotted actogram is what makes the steady drift obvious."
		session="sessions/demos/demo-workflow-non24-blind.json"
		sessionLabel="Open the non-24 sleep-wake example"
	/>

	<Recipe
		title="Tell masking apart from true entrainment"
		chapters={CH_5}
		when="A schedule shift where the activity appears to follow the new light cycle, but you need to know whether the clock actually moved."
		data="An activity record spanning the shift and the release into constant conditions."
		steps={[
			'<strong>Actogram</strong> (Plots) of both records. While the light cycle runs, a truly entrained animal and a merely masked one look identical.',
			'Compare their behaviour <strong>after release into constant darkness</strong>: the entrained clock keeps the new phase; the masked one snaps back to its original phase.'
		]}
		readoff="Persistence of the new phase in constant conditions is the signature of real entrainment; an immediate snap-back reveals masking (light was suppressing behaviour, not resetting the clock)."
		pitfall="A phase shift observed <em>under</em> a light cycle is not evidence of entrainment. The release into constant conditions is the actual test."
		session="sessions/demos/demo-workflow-masking.json"
		sessionLabel="Open the masking-vs-entrainment example"
	/>

	<Recipe
		title="Avoid the multiple-comparison trap"
		chapters={CH_6_13}
		when="Any time you scan many periods, run many records, or try several preprocessing choices and then report the best-looking result."
		data="This example is twelve records of pure noise, analysed identically."
		steps={[
			'Run the same <strong>periodogram</strong> on all twelve noise records.',
			'Look at where the twelve peak periods land: scattered arbitrarily across the search window. That scatter is the signature of a null result in aggregate.'
		]}
		readoff="Every record reports a peak period, because a periodogram always returns its largest value. Picking the most impressive single spectrum out of many is how noise becomes a &lsquo;finding&rsquo;."
		pitfall="Decide what you are testing <strong>before</strong> you test it. Correct for the number of trial periods: AnCiR's Periodogram already reports a <strong>peak_pvalue</strong> corrected for the periods tested, and across many records wire the per-record p-values into <strong>FDR Correction</strong>. Read this next to the arrhythmic negative control above."
		session="sessions/demos/demo-workflow-noise-peak.json"
		sessionLabel="Open the multiple-comparison-trap example"
	/>
</ChapterSection>
