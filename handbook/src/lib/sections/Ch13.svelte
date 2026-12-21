<script>
	import ChapterExamples from '$lib/components/ChapterExamples.svelte';
	import ChapterSection from '$lib/components/ChapterSection.svelte';
	import MethodTable from '$lib/components/MethodTable.svelte';
	import AnCiRBox from '$lib/components/AnCiRBox.svelte';
	import DemoLink from '$lib/components/DemoLink.svelte';
	import WarnBox from '$lib/components/WarnBox.svelte';
	import NoteBox from '$lib/components/NoteBox.svelte';
	import manifest from '$ancir/static/nodes.json';

	// The AnCiR release is stamped into nodes.json by the manifest generator, so
	// the version quoted in the example report follows a version bump automatically.
	const ancirDisplay = manifest.generatedFromVersion ?? 'unknown';
</script>

<ChapterSection id="ch13" num="Chapter 13" title="Best Practices and Reporting">
	<h3 class="section-head">Choosing the Right Method</h3>
	<MethodTable
		headers={['Method', 'Best suited for']}
		rows={[
			[
				'Actogram',
				'Visual inspection, quality control, detecting phase shifts and free-running rhythms'
			],
			[
				'χ² Periodogram',
				'Testing whether dense, equally spaced activity/locomotor data are rhythmic'
			],
			[
				'Lomb-Scargle',
				'Estimating the period; rhythm detection in sparse, irregularly spaced or clinical data'
			],
			[
				'Cosinor (fixed-period)',
				'Parameter estimation (amplitude, phase, MESOR) with CIs; group comparison'
			],
			['Cosinor (free-parameter)', 'Exploratory period estimation when τ is not known in advance'],
			[
				'Population-mean cosinor',
				'One rhythm for a population, from several individuals each measured over time'
			],
			['Mixed-effects cosinor', 'Multi-subject clinical studies with covariates'],
			['GAM (cyclic spline)', 'Non-sinusoidal waveforms; exploratory analysis'],
			['NPCRA (IS, IV)', 'Actigraphy in clinical populations; rhythm fragmentation assessment'],
			['Circular statistics', 'Comparing phase angles between groups']
		]}
	/>
	<p>
		A few rules of thumb turn this table into decisions. On <strong>sampling density</strong>: with
		fewer than roughly 6 samples per 24 h, or clearly irregular timestamps, use Lomb-Scargle. With
		dense, evenly spaced data both work, but for different jobs: use the χ² periodogram to
		<em>test</em> whether the record is rhythmic and Lomb-Scargle to <em>measure</em> the period.
		The χ² periodogram can only report periods that are multiples of its bin size, and its peak
		drifts toward long periods when the rhythm is weak (<a href="#ch6">Chapter 6</a>). On
		<strong>fixed vs. free period</strong>: use fixed-period cosinor when you already know τ (from
		the periodogram, or because the animal is entrained to a 24 h cycle), and free-parameter mode
		only when the period is genuinely unknown. Reach for <strong>NPCRA</strong> or a
		<strong>GAM</strong>
		whenever the waveform is visibly non-sinusoidal, since cosinor will then underestimate the amplitude.
		And always start with an <strong>actogram</strong>: look before you quantify.
	</p>

	<h3 class="section-head">What Each Method Requires of Your Data</h3>
	<p>
		The table above says what each method is <em>for</em>. This one says what each method
		<em>demands</em>, on the two axes that most often disqualify a method outright, after Refinetti,
		Cornélissen &amp; Halberg<sup class="cite"><a href="#ref-1">[1]</a></sup>. A ✗ here is not a
		matter of degree: it means the method cannot answer the question from that kind of data at all,
		however much data you have. To come at the same two axes from the other direction, starting from
		your question rather than from a method, use the <a href="#choosing">method picker</a> in the Choosing
		a Method guide.
	</p>
	<MethodTable
		headers={[
			'Method',
			'Single observations from multiple subjects',
			'Unevenly spaced data',
			'In AnCiR'
		]}
		rows={[
			['Correlogram', '❌', '❌', 'Correlogram (Plots)'],
			['Periodogram (Enright)', '❌', '❌', 'Periodogram (Plots)'],
			['Periodogram (χ², Sokolove-Bushell)', '❌', '❌', 'Periodogram (Plots)'],
			['Periodogram (Lomb-Scargle)', '❌', '✅', 'Periodogram (Plots)'],
			['Fourier analysis', '❌', '❌', 'Fourier analysis (Plots)'],
			['Curve fitting (cosinor)', '✅', '✅', 'Cosinor (Fitting)'],
			[
				'Population-mean cosinor',
				'❌',
				'✅',
				'Cosinor (Fitting), then Population cosinor (Analysis)'
			],
			['Curve fitting (square wave)', '✅', '✅', 'Rectangular Wave (Fitting)'],
			['Curve fitting (double logistic)', '✅', '✅', 'Double Logistic (Fitting)'],
			['ANOVA (generalised additive model, GAM)', '✅', '✅', '<em>not available</em>'],
			[
				'ANOVA (general linear model, GLM)',
				'✅',
				'✅',
				'One-way ANOVA only, with Tukey-Kramer post-hoc tests: Compare groups (stats) (Analysis). No further factors, covariates or repeated-measures ANOVA'
			]
		]}
	/>
	<p>
		Both columns come down to the same thing: <strong
			>does the method consume the timestamps, or only the sequence?</strong
		>
		The correlogram, the Enright and χ² periodograms, and Fourier analysis all work by shifting or folding
		a series against <em>itself</em>. They read position in the sequence, not clock time, so they
		assume every sample is one fixed interval after the last. Gaps and irregular timestamps silently
		violate that assumption rather than raising an error, which is why the second column is ✗ for
		all four. Lomb-Scargle escapes this because it least-squares-fits sinusoids at each trial period
		<em>against the actual timestamps</em>, so uneven spacing is simply part of the design matrix.
		(The population-mean cosinor row is our addition; it is not in the table of Refinetti et al. It
		is ✗ in the first column because it starts from a cosinor fitted to
		<em>each individual's own record</em>, and ✓ in the second because that fit uses the timestamps:
		see <a href="#ch7-population">Chapter 7</a>.)
	</p>
	<p>
		The first column is stricter, and Lomb-Scargle does not escape it. Every periodogram,
		correlogram and Fourier method needs <strong
			>repeated measurements of the same individual</strong
		>, because a period is a within-individual property: it is the interval after which
		<em>that</em>
		oscillator returns to the same phase. One observation per subject carries no such interval, so there
		is nothing for these methods to find. Curve fitting is different in kind: it fits a
		<em>shape</em> to (clock time, value) pairs, and never asks which subject each pair came from. Fifty
		subjects each sampled once, spread across the 24 h cycle, give a cosinor exactly what it needs; a
		rhythm is present if the fitted amplitude differs significantly from zero. That is the whole reason
		cross-sectional and clinical studies are almost always analysed by curve fitting.
	</p>
	<WarnBox title="The assumption you take on with a cross-sectional design">
		<p>
			Fitting one curve across many subjects treats between-subject differences as if they were
			within-subject variation over time. That buys the rhythm estimate at the cost of assuming the
			subjects are <em>exchangeable</em>: same period, same phase, differing only by noise. Where
			that fails (a group spanning chronotypes, shift workers, or ages), the pooled amplitude is
			damped toward zero, because peaks that fall at different clock times average each other out. A
			real rhythm can therefore be missed entirely. Note also what the table does <em>not</em>
			claim: a cross-sectional cosinor can estimate amplitude, phase and MESOR
			<em>at an assumed period</em>, but it cannot estimate the period itself. See
			<a href="#choosing">Choosing a Method</a> for the longitudinal alternative.
		</p>
	</WarnBox>

	<h3 class="section-head">Recommended Analysis Workflow for Actigraphy Data</h3>
	<AnCiRBox
		title="Standard Actigraphy Pipeline in AnCiR"
		tip="On the canvas this whole pipeline is one connected chain of nodes. Each step reads from the previous node's output port, so you can change a parameter early on and watch every downstream plot update."
	>
		<ol>
			<li>
				<strong>Import</strong> your data (time column + activity counts column) via
				<strong>Sources → Import file</strong>.
			</li>
			<li>
				<strong>Inspect visually:</strong> add a <strong>scatterplot</strong> of the raw data and a
				first <strong>actogram</strong> (Plots) to check data quality.
			</li>
			<li>
				<strong>Remove outliers</strong> (Filtering → Remove Outliers) if there are implausible spikes.
			</li>
			<li>
				<strong>Handle the resulting gaps.</strong> Outlier removal leaves holes, and so does a
				device that was taken off. Treat <strong>non-wear as missing data</strong>: mark it (<strong
					>Mark Non-wear</strong
				>) and exclude it under a rule you set in advance. Never interpolate across it, because the
				values filled in would be rest that never happened; excluding invalid periods is preferred
				to routine imputation (Tonon et al. 2026<sup class="cite"><a href="#ref-68">[68]</a></sup>,
				p. 9). Only brief device dropouts (a few missing samples) may be interpolated (Binning →
				Interpolate), and only for a method that needs a complete, evenly spaced series, such as the
				χ² periodogram or the FFT; otherwise use Lomb-Scargle, which handles gaps.
				<strong>Record the fraction of data removed, excluded and interpolated</strong>.
			</li>
			<li>
				<strong>Detrend</strong> (Filtering → Remove Trend, linear) if there is a slow baseline drift.
			</li>
			<li>
				<strong>Bin</strong> if needed (Binning → Bin Data, e.g., 15-minute bins, mean) to reduce noise
				and regularise sampling.
			</li>
			<li>
				<strong>Actogram:</strong> build the main actogram with double-plotting and light-dark shading.
			</li>
			<li>
				<strong>Periodogram:</strong> run a Chi-squared periodogram to test whether the record is rhythmic,
				and a Lomb-Scargle periodogram to estimate τ.
			</li>
			<li>
				<strong>Cosinor:</strong> apply Cosinor (Fitting; fixed period = τ from step 8, or 24 h) to
				extract MESOR, amplitude, and acrophase with 95% confidence intervals. If τ came from step
				8, use this fit to describe the rhythm, not to test for it: its F-test p-value is not
				corrected for the search that chose the period (<a href="#ch7">Chapter 7</a>).
			</li>
			<li>
				<strong>Name</strong> the key results (period, amplitude, acrophase) for reporting. Each is
				already a stored value under a default name; click the pencil icon beside it to give it a
				name you will recognise, and type <code>#</code> in a <strong>Formula Column</strong> to use
				it. For the values of many animals at once, wire the node's output ports into a
				<strong>Table</strong> or <strong>Describe Data</strong> instead.
			</li>
		</ol>
		<DemoLink
			session="sessions/classroom/learn-hidden-rhythm.json"
			label="Open a worked example session in AnCiR"
		/>
	</AnCiRBox>

	<h3 class="section-head">Common Pitfalls</h3>
	<WarnBox title="Common Mistakes to Avoid">
		<ul>
			<li>
				<strong>Analysing raw, unpreprocessed data</strong>: always inspect and preprocess before
				formal analysis.
			</li>
			<li>
				<strong>Assuming τ = exactly 24 h</strong>: always estimate τ from the periodogram; even a
				0.5 h error matters for cosinor acrophase estimates.
			</li>
			<li>
				<strong>χ² periodogram on sparse or irregular data</strong>: use Lomb-Scargle instead.
			</li>
			<li>
				<strong>Linear statistics on circular phase data</strong>: use
				<a class="gloss" href="#gloss-circular-statistics">circular statistics</a> for acrophase comparisons
				between groups.
			</li>
			<li>
				<strong>Insufficient recording duration</strong>: record at least 7 complete cycles for a
				period you can report. AnCiR warns below 7 cycles (approximate) and below 3 (indicative
				only); <a href="#ch6-short-records">Chapter 6</a> gives the simulation these come from.
			</li>
			<li>
				<strong>Harmonics in square-wave data</strong>: a 24 h rhythm that is not a smooth cosine
				can give a 12 h peak, in the chi-squared and the Lomb-Scargle periodogram alike. Look at the
				record folded at 24 h before calling it a second rhythm (<a href="#ch6">Chapter 6</a>).
			</li>
			<li>
				<strong>Time-unspecified group comparisons</strong>: comparing groups at uncontrolled times
				without accounting for circadian variation can reverse effect directions (Refinetti et al.
				2007<sup class="cite"><a href="#ref-1">[1]</a></sup>, Fig. 26).
			</li>
			<li>
				<strong>Ignoring masking</strong>: acute environmental effects can temporarily obscure the
				underlying rhythm.
			</li>
			<li>
				<strong>Pooling every individual's readings into one fit</strong>: readings from one
				individual are not independent subjects. Fit each individual, then combine (the
				<a href="#ch7-population">population-mean cosinor</a>, or a group test on the per-individual
				values).
			</li>
			<li>
				<strong>Testing at a period chosen from the same data</strong>: a cosinor F-test at the
				periodogram's peak period is not corrected for the search. Report the periodogram's
				family-wise p or a surrogate test for rhythmicity.
			</li>
			<li>
				<strong>Treating two measurements of the same subjects as two groups</strong>: use the
				paired design in Compare groups (stats) (<a href="#stats-paired">Statistical Foundations</a
				>).
			</li>
			<li>
				<strong>Reporting a p-value without an effect size</strong>: a dense recording makes trivial
				differences &ldquo;significant&rdquo;. Give the difference in hours or units, with an
				interval (<a href="#stats">Statistical Foundations</a>).
			</li>
			<li>
				<strong>Treating observations as the sample size</strong>: for a group comparison the unit
				is the <em>subject</em>, not the time point. Twelve animals sampled every minute is n = 12,
				not n = 172,800.
			</li>
			<li>
				<strong>Unlabelled error bars</strong>: SD, SEM and 95% CI differ by factors that depend on
				n (SEM = SD/√n; a 95% CI is roughly 2 SEM). State which you plotted.
			</li>
			<li>
				<strong>Using a normality test as an automatic gate</strong>: it has least power at small n
				(where it matters) and rejects trivia at large n (where it does not). Test residuals, and
				decide with a plot.
			</li>
			<li>
				<strong>Skipping multiple-comparison correction</strong>: 60 tests at &alpha; = 0.05 give
				about 3 false positives before any real effect; 15,000 give about 750.
			</li>
			<li>
				<strong>Shuffling as the null for a time series</strong>: it destroys autocorrelation along
				with the rhythm, so almost anything looks significant. Use block or AR(1) surrogates (phase
				surrogates keep the rhythm itself, so they cannot test for one).
			</li>
			<li>
				<strong>Measuring amplitude on smoothed data</strong>: every smoother attenuates amplitude
				by an amount you chose, and makes the fit's p-value too small. Smooth to look; fit to the
				unsmoothed data (binning is fine; report the bin size).
			</li>
			<li>
				<strong>Judging a fit by R&sup2; alone</strong>: R&sup2; says how much variance was
				absorbed, not whether the model is right. The residuals say that.
			</li>
		</ul>
	</WarnBox>

	<h3 class="section-head">Reporting Standards</h3>
	<p>When reporting chronobiological analyses, include:</p>
	<ul>
		<li>
			Data type, recording duration, and the sampling interval (for a wearable, the sampling
			frequency and the epoch length as two items; see Actigraphy below).
		</li>
		<li>
			Preprocessing steps (outlier removal, binning, smoothing) with parameters, and the <strong
				>proportion of data removed or interpolated</strong
			>.
		</li>
		<li>
			Analysis method and <strong>software, with its version</strong> and citation (in AnCiR: Help, About).
		</li>
		<li>
			For a periodogram: the method, the <strong>period range and step</strong>, and for the
			chi-squared and Enright methods the <strong>bin size</strong>.
		</li>
		<li>
			The significance level <strong>α</strong>, and the
			<strong>correction for multiple testing</strong>: across the periods tested (Šidák for the
			chi-squared periodogram, Baluev's false-alarm probability for Lomb-Scargle), across post-hoc
			pairs (Tukey-Kramer, Holm), and across records or variables (Holm, Benjamini-Hochberg), or a
			statement that none was applied.
		</li>
		<li>
			For a permutation or surrogate test: the <strong>scheme</strong> (shuffle, one-period blocks,
			block bootstrap, AR(1)), the <strong>block length</strong> where there is one, the
			<strong>number of permutations or surrogates</strong>, and the <strong>seed</strong>, so the
			result can be reproduced exactly.
		</li>
		<li>Estimated period τ with 95% confidence interval.</li>
		<li>
			Cosinor parameters (MESOR, amplitude, acrophase) with 95% CIs, if applicable, the period they
			were fitted at, whether it was fixed in advance or estimated from the same data, and the phase
			reference (clock time, or hours since the first sample).
		</li>
		<li>Sample size; whether values represent group means or individual estimates.</li>
		<li>
			Statistical tests for group comparisons, named exactly (the test, paired or independent, exact
			or approximate p), with the statistic, degrees of freedom, effect size and p-value.
		</li>
	</ul>
	<p>
		<strong>Actigraphy.</strong> Every processing step of an actigraphy record is a choice that
		changes the numbers, and measures with the same name are not always computed the same way. For
		actigraphy, also report the items below. They follow Tonon et al. 2026<sup class="cite"
			><a href="#ref-68">[68]</a></sup
		>, whose Supplementary File 1 is a fillable standard operating procedure (SOP) template that
		covers each of them.
	</p>
	<ul>
		<li>Device model and firmware version, and where it was worn.</li>
		<li>
			The <strong>sampling frequency</strong> of the raw signal (Hz, for example 50 Hz).
		</li>
		<li>
			The <strong>epoch length</strong>: the time each activity value summarises (for example 60 s).
			It is a separate item from the sampling frequency.
		</li>
		<li>
			The <strong>activity metric</strong> (for example device counts, zero-crossing, ENMO or MAD)
			and, separately, the <strong>preprocessing</strong> of the raw signal, with the software and
			its version (for example GGIR<sup class="cite"><a href="#ref-69">[69]</a></sup> or
			pyActigraphy<sup class="cite"><a href="#ref-70">[70]</a></sup>).
		</li>
		<li>
			<strong>Non-wear</strong>: the detection method, its input signals, the wear-time criteria,
			and how the missing data were handled (in AnCiR, the settings of the
			<strong>Mark Non-wear</strong> node).
		</li>
		<li>
			The <strong>valid-day rule</strong> (minimum wear per day, minimum number of days), and the days
			kept and dropped for each participant.
		</li>
		<li>
			The <strong>day start</strong>: where each 24 h day begins (the first sample, midnight, noon,
			or sleep onset).
		</li>
		<li>
			How the days were <strong>combined</strong>: one averaged 24 h profile (what the
			<strong>Nonparametric RA</strong> node uses), or values for each day that are then averaged (<a
				href="#ch9">Chapter 9</a
			>).
		</li>
		<li>For NPCRA, the epoch and the M10 and L5 window lengths.</li>
		<li>
			For sleep variables, the sleep-scoring algorithm, its implementation and version, and any
			change to its default settings.
		</li>
		<li>The dates, and so the season, of collection.</li>
	</ul>
	<p>
		Report parameters as an estimate with its uncertainty, not a bare number. A complete statement
		might read:
	</p>
	<blockquote class="report-example">
		"Locomotor activity of 24 mice (12 per group) was recorded in constant darkness for 10 days at
		1-minute resolution, binned to 15 minutes (mean; 0.3% of bins interpolated across short gaps)
		and linearly detrended. Each record was tested for rhythmicity with a χ² periodogram (15 min
		bins; trial periods 16 to 32 h, 65 fold lengths; α = 0.05, Šidák-corrected across the fold
		lengths) and with a surrogate test (block bootstrap, 12 h blocks, 999 surrogates, seed 12345,
		band 16 to 32 h). All 24 records were rhythmic by both (family-wise p &lt; 0.001; surrogate p =
		0.001, the smallest attainable with 999 surrogates). The free-running period of each animal was
		then estimated with a Lomb-Scargle periodogram (16 to 32 h, 0.05 h step). Periods were shorter
		in the treated group (mean 23.60 h, 95% CI 23.45 to 23.75) than in controls (23.90 h, 95% CI
		23.75 to 24.05): difference −0.30 h (95% CI −0.50 to −0.10), Welch t = −3.10, df = 22.0, p =
		0.005, Cohen's d = −1.27. A fixed-period cosinor (one harmonic) at each animal's own period gave
		its amplitude; because each period was estimated from the same record, the cosinor F-test
		p-values are not reported. Amplitude did not differ between groups (treated 24.1, control 25.3
		counts per bin; difference −1.2, 95% CI −5.4 to 3.0; Welch t = −0.59, df = 22.0, p = 0.56, d =
		−0.24). The two group comparisons were Holm-corrected (adjusted p = 0.010 and 0.56). Analysed in
		AnCiR (version {ancirDisplay}; doi:10.5281/zenodo.19340642)."
	</blockquote>
	<p>
		Every number in that paragraph is invented for illustration, but they are consistent with each
		other, and the paragraph gives a reader what is needed to repeat the analysis: the bin size, the
		period range and step, α and the corrections, the surrogate scheme with its block length, count
		and seed, and the software version. Note the χ² periodogram is used to test and Lomb-Scargle to
		measure: with 15 min bins a χ² periodogram can only report 23.50, 23.75 or 24.00 h, never 23.6
		h. A <a class="gloss" href="#gloss-p-value">p-value</a> alone is not enough: always pair it with the
		effect size (here, the actual difference in period and amplitude, with its interval) so readers can
		judge biological, not just statistical, significance.
	</p>

	<NoteBox title="How AnCiR shows numbers, and how to report a very small p">
		<p>
			On screen AnCiR rounds for reading: ordinary numbers to 4 significant figures (whole numbers
			stay whole), p-values to 3 significant figures, with scientific notation below 0.0001
			(4.65e-10 means 4.65 × 10<sup>−10</sup>). A p-value is never shown as 0: one too small for the
			computer to store is shown as &lt; 1e-300. The <strong>Table</strong> node has a
			<strong>Number format</strong>
			setting (Significant figures, 4 by default, or Decimal places). None of this changes the numbers
			themselves: output ports, stored values and
			<strong>Download CSV</strong> keep full precision.
		</p>
		<p>
			In a report, never write "p = 0" or "p ≈ 0": a p-value cannot be zero. Write the value (p =
			4.7 × 10<sup>−10</sup>) or a bound (p &lt; 0.001), and remember that a p-value far in the tail
			rests heavily on the test's assumptions (independent, normally distributed errors), so its
			exact size means little.
		</p>
	</NoteBox>

	<NoteBox title="Reporting Acrophase">
		For group comparisons of acrophase, polar plots provide an intuitive summary (amplitude = vector
		length, acrophase = vector angle). The 95% confidence ellipse shows joint uncertainty. For
		population-mean cosinor, individual vectors are plotted with the group mean vector and
		confidence region (Refinetti et al. 2007 <sup class="cite"><a href="#ref-1">[1]</a></sup>, Fig.
		22). In AnCiR the <strong>Population cosinor</strong> node gives the mean vector's amplitude and
		acrophase with their limits as numbers (<a href="#ch7-population">Chapter 7</a>), and the
		<strong>Circular phase plot</strong> draws the individual acrophases; it does not draw the confidence
		ellipse.
	</NoteBox>
	<ChapterExamples chapter="ch13" />
</ChapterSection>

<style>
	.report-example {
		margin: 1rem 0;
		padding: 0.85rem 1.1rem;
		border-left: 4px solid var(--blue, #3e7295);
		background: var(--color-info-bg, #eef4f9);
		border-radius: 0 6px 6px 0;
		font-size: 0.92rem;
		line-height: 1.6;
		color: var(--text, #1a202c);
	}
</style>
