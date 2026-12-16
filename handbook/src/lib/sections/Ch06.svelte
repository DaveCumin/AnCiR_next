<script>
	import ChapterExamples from '$lib/components/ChapterExamples.svelte';
	import ChapterSection from '$lib/components/ChapterSection.svelte';
	import HistoricalContext from '$lib/components/HistoricalContext.svelte';
	import AnCiRBox from '$lib/components/AnCiRBox.svelte';
	import DemoLink from '$lib/components/DemoLink.svelte';
	import WarnBox from '$lib/components/WarnBox.svelte';
	import NoteBox from '$lib/components/NoteBox.svelte';
	import Formula from '$lib/components/Formula.svelte';
	import ParamTable from '$lib/components/ParamTable.svelte';
	import FoldedPeriodogramAnim from '$lib/animations/FoldedPeriodogramAnim.svelte';

	const contextEntries = [
		{
			year: '1965',
			text: 'James Enright introduces a periodogram for detecting rhythmicity in locomotor activity data, based on the spread of the period-folded means<sup class="cite"><a href="#ref-23">[23]</a></sup>. It is the direct ancestor of the chi-squared periodogram formalised by Sokolove and Bushell in 1978 (below).'
		},
		{
			year: '1976–1982',
			text: 'Building on earlier least-squares spectral methods, Nicholas Lomb<sup class="cite"><a href="#ref-3">[3]</a></sup> (1976) develops a periodogram for unequally spaced data; Jeffrey Scargle<sup class="cite"><a href="#ref-4">[4]</a></sup> (1982) establishes its statistical behaviour and false-alarm probabilities, giving the modern Lomb-Scargle periodogram.'
		},
		{
			year: '1978',
			text: 'Philip Sokolove<sup class="cite"><a href="#ref-2">[2]</a></sup> and Wayne Bushell refine and popularise the chi-square periodogram with a clear mathematical framework still used today (J. Theor. Biol. 72:131–160).'
		}
	];
	// Share of simulated records whose peak period fell within 1 h of the true 24 h, by record
	// length: the table pinned in src/lib/utils/inputSanityWarnings.shortRecord.test.js.
	const shortHeaders = ['Cycles recorded', '1.5', '2', '2.5', '3', '4', '5', '7', '10'];
	const shortRows = [
		['Lomb-Scargle', '0.11', '0.24', '0.31', '0.55', '0.66', '0.84', '0.93', '1.00'],
		['Chi-squared', '0.25', '0.21', '0.39', '0.55', '0.71', '0.85', '0.94', '1.00'],
		['Enright', '0.05', '0.15', '0.26', '0.45', '0.53', '0.81', '0.94', '1.00']
	];
	const _tex1 = String.raw`Q_P = \frac{N}{k} \cdot \frac{\displaystyle\sum_j (\bar{x}_j - \bar{x})^2}{s^2}`;
	// Significance lines for Lomb-Scargle (src/lib/utils/lombScargleSignificance.js).
	const _texBaluev = String.raw`\mathrm{FAP}(P) = 1 - \bigl(1 - (1 - z)^{(N-3)/2}\bigr)\, e^{-\tau(z)}, \qquad z = \frac{2P}{N - 1}`;
	const _texRed = String.raw`G(f) = \frac{1 - \rho^2}{1 + \rho^2 - 2\rho \cos(2\pi f\,\overline{\Delta t})}, \qquad \text{level}(f) = B(f)\,(-\ln \alpha), \qquad p = e^{-P/B(f)}`;
</script>

<ChapterSection id="ch6" num="Chapter 6" title="Periodograms">
	<HistoricalContext entries={contextEntries} />

	<p class="chapter-intro">
		A <a class="gloss" href="#gloss-periodogram">periodogram</a> provides an objective, quantitative assessment
		of rhythmic structure by estimating the relative contribution of different periodicities to an observed
		time series. The result is a plot of spectral power (a measure of how strongly each period contributes
		to the signal) against period, with significant peaks identifying dominant rhythms.
	</p>

	<h3 class="section-head">Chi-Squared Periodogram (Sokolove-Bushell)</h3>
	<p>
		The <a class="gloss" href="#gloss-chi-squared-periodogram">chi-squared periodogram</a> is the most
		widely used method in chronobiology. For each test period P, data are folded and the χ² statistic
		tests whether bin means differ from the grand mean:
	</p>
	<Formula tex={_tex1} />
	<p>
		Where N is the number of (binned) data points included, k is the number of bins per fold
		(written P in the next section), x̄ⱼ is the mean of bin j, x̄ is the grand mean, and the divisor
		s² is the <strong>population</strong>
		<a class="gloss" href="#gloss-variance">variance</a>
		s² = (1/N)·Σ(xᵢ − x̄)² (divisor N, not N−1). The degrees of freedom depend on the
		<em>bin count</em>, k − 1, not on the length of the record: a longer record raises Q_p for a
		real rhythm but leaves the null distribution where it was. In the classic form N/k is the number
		of
		<em>complete</em> cycles at that trial period, ⌊N/k⌋, and the points after the last complete
		cycle are dropped. Tackenberg and Hughey showed that this truncation makes the periodogram jump
		from one trial period to the next and can pull the period estimate low; keeping every point
		removes the jumps<sup class="cite"><a href="#ref-32">[32]</a></sup>. AnCiR keeps every point:
		each bin mean averages all the cycles that reach that bin, a partial last cycle included, and
		each bin is weighted by the number of points it holds. Q_p is approximately χ²-distributed with
		(k−1)
		<a class="gloss" href="#gloss-degrees-of-freedom">degrees of freedom</a>
		under the
		<a class="gloss" href="#gloss-null-hypothesis">null hypothesis</a> of no rhythmicity. In AnCiR, k
		counts only the bins the data actually occupies: bins the sampling never fills (a bin size below the
		sampling interval, or gaps in the record) carry no information and are excluded from Q_p, its degrees
		of freedom, the significance line, and the p-value alike, so under the null the statistic averages
		about its df at any bin size, which is what keeps the drawn threshold meaningful.
	</p>
	<WarnBox title="Important Limitation">
		<p>
			The χ² periodogram requires <strong>equally spaced data</strong>. For sparse or irregularly
			sampled data (e.g., clinical hormone assays), use the Lomb<sup class="cite"
				><a href="#ref-3">[3]</a></sup
			>-Scargle<sup class="cite"><a href="#ref-4">[4]</a></sup> periodogram instead.
		</p>
	</WarnBox>

	<h4 class="sub-head">Where the &chi;&sup2; actually comes from</h4>
	<p>
		The name is not an analogy. Fold the record at a trial period and average each bin across
		cycles. If there is no rhythm at that period, the folding scrambles the cycles and every bin
		mean should sit near the grand mean, differing only by sampling noise. Each bin mean has
		variance &sigma;&sup2;/K for K cycles, so
	</p>
	<p style="text-align:center">
		<strong
			>Q<sub>p</sub> = &Sigma;<sub>h</sub> (x̄<sub>h</sub> &minus; x̄)&sup2; &divide; (&sigma;&sup2;/K)</strong
		>
	</p>
	<p>
		is a sum of <em>squared standardised deviations</em>, which is exactly what a chi-squared
		statistic is, here with <strong>df = P &minus; 1</strong>
		for P bins per cycle.
	</p>
	<p>
		The animation in <a href="#ch6-one-fold">One Fold, Three Summaries</a> below draws this fold and its
		bin means, next to the Lomb-Scargle and Enright views of the same folded data.
	</p>

	<WarnBox title="Bin count is a user choice that moves the significance bar">
		<p>
			On AnCiR's chi-squared periodogram the red significance line <strong>rises</strong>
			with the trial period. That is because df = P &minus; 1, and more bins per cycle means more degrees
			of freedom, which means a higher bar to clear.
		</p>
		<p>
			So your choice of <strong>bin size</strong> changes the significance threshold, not just the resolution.
			Finer bins buy detail and cost sensitivity. Report the bin size alongside the period range and step;
			a &ldquo;&chi;&sup2; periodogram&rdquo; without them is not reproducible.
		</p>
		<p>
			And going <em>below the sampling interval</em> buys nothing: bins the sampling never fills are empty,
			and empty bins are excluded from the statistic and its degrees of freedom. A 0.25&nbsp;h bin on
			hourly data therefore gives exactly the 1&nbsp;h-bin answer wherever the fold aligns with the sampling
			grid, and in between it makes the effective bin count (and with it the significance bar) jump from
			one trial period to the next. Match the bin size to the sampling interval or larger.
		</p>
	</WarnBox>

	<WarnBox title="Short records make the test very conservative">
		<p>
			Q<sub>p</sub> is compared with a chi-squared distribution, but on a short record it cannot reach
			that distribution's tail, so the test calls fewer records rhythmic than its alpha promises. On white
			noise the nominal 5% test at a 24&nbsp;h period fires in about 2% of 3-day records, 4% of 10-day
			records and 4.5% of 14-day ones, and the correction across the tested periods lowers the overall
			rate further (about 0.2% at 3 days). The same shortfall costs power: it can miss a rhythm that is
			there.
		</p>
		<p>
			So AnCiR warns when a record (or a Moving Analysis window) holds fewer than 7 cycles of the
			longest period tested, the point below which the test runs at under about four fifths of its
			nominal level. The test itself is unchanged. With a short record, use Lomb-Scargle, or record
			for longer.
		</p>
	</WarnBox>

	<h4 class="sub-head" id="ch6-short-records">How many cycles before you can trust the period?</h4>
	<p>
		The warning above is about the chi-squared <em>test</em>. A second, separate question applies to
		every method: how good is the <em>period</em> read from a short record? AnCiR's Periodogram plot,
		the Rhythmicity Analysis node and the Cosinor node (free period) count how many cycles of the reported
		period the record holds, and warn in two steps:
	</p>
	<ul>
		<li>
			<strong>Fewer than 3 cycles:</strong> read the period as
			<em>indicative, not quantitative</em>. If no peak was found, that does not show there is no
			rhythm.
		</li>
		<li>
			<strong>Fewer than 7 cycles:</strong> treat the period as <em>approximate</em>.
		</li>
	</ul>
	<p>
		The 3 and the 7 come from <strong>an in-house simulation</strong> run with AnCiR's own periodograms,
		not from a published study, so treat them as a guide. Each simulated record was a 24 h sine wave plus
		autocorrelated (AR(1)) noise with the same standard deviation as the sine (lag-1 correlation 0.9 at
		30 min sampling, a rough stand-in for the slow wander of real recordings); 150 records per length;
		periods from 12 to 36 h tested. The table gives the share of records whose peak period fell within
		1 h of the true 24 h:
	</p>
	<ParamTable headers={shortHeaders} rows={shortRows} />
	<p>
		Below 3 cycles the period is within an hour of the truth about half the time or less; it takes
		about 7 cycles before more than nine records in ten are. A cleaner signal does better and a
		noisier one worse, which is why these are warnings and not refusals. The underlying reason is
		general: the frequency resolution of a periodogram is about 1/(record length), so a peak at
		period P is about P divided by the number of cycles wide<sup class="cite"
			><a href="#ref-67">[67]</a></sup
		>.
	</p>
	<p>The same nodes also check what was wired into them:</p>
	<ul>
		<li>
			<strong>A time column on y.</strong> The clock times would be analysed as if they were measurements.
			The node warns, names the column, and asks whether you meant to connect it to x; the numbers shown
			are not a result.
		</li>
		<li>
			<strong>Text columns.</strong> There are no numbers to analyse, so the node refuses: it reports
			no peak and says which column to replace.
		</li>
		<li>
			<strong>A peak at the edge of the range searched</strong> (Periodogram plot and Rhythmicity
			Analysis). A peak at the first or last period tested (28 h in a 20 to 28 h range, say) is only
			the highest point
			<em>inside</em> the range; the spectrum may still be rising beyond it. Widen the range.
		</li>
	</ul>

	<WarnBox title="A test for rhythm, not the best estimate of τ">
		<p>
			Use the chi-squared periodogram to ask <em>whether</em> a record is rhythmic. To measure the
			period, prefer Lomb-Scargle. Tackenberg and Hughey found that the classic chi-squared
			periodogram (the truncated form above) can underestimate the period, by an amount that depends
			on the true period and the length of the record, and that even a version keeping every point
			was less accurate than Lomb-Scargle on their simulated records<sup class="cite"
				><a href="#ref-32">[32]</a></sup
			>.
		</p>
		<p>
			AnCiR's chi-squared keeps every point, so it avoids the cause they identified, but Q<sub
				>p</sub
			>
			has a bias of its own when the rhythm is weak: on noise it averages about its df (P &minus; 1),
			which grows with the trial period, so the <strong>largest Q<sub>p</sub></strong> drifts toward
			long periods (and toward twice the true period, when that is in range). AnCiR therefore
			reports as the peak the period whose Q<sub>p</sub> rises
			<strong>furthest above its own threshold</strong>, in the plot, in Rhythmicity Analysis and in
			Moving Analysis alike. In a check of 300 simulated ten-day hourly records holding a 24 h
			cosine (periods 16 to 32 h, 1 h bins), with white noise four times the cosine's amplitude, the
			largest Q<sub>p</sub> fell beyond 25 h in 63% of records, the peak AnCiR reports in 18%, and Lomb-Scargle's
			peak in 9%; with noise twice the amplitude, 10%, 2% and 0%; with noise equal to the amplitude, all
			three found 24 h every time. When no period crosses its threshold the peak is still reported, and
			its family-wise p (at or above alpha) says it is not significant. Read the period from the chi-squared
			periodogram only when its peak clears the significance line clearly.
		</p>
		<p>
			There is also a limit of <strong>resolution</strong>. The chi-squared and Enright periodograms
			fold the binned record at a whole number of bins, so the only periods they can report are
			multiples of the bin size: with 15 min bins, 23.75 h or 24.00 h, never 23.8 h; with 1 h bins,
			23 h or 24 h. A period quoted from them can be no finer than the bin size. Lomb-Scargle has no
			such grid (its only grid is the <strong>Period step</strong> you set).
		</p>
	</WarnBox>

	<h3 class="section-head">Lomb-Scargle Periodogram</h3>
	<p>
		Handles irregularly sampled time series by fitting sinusoidal models at each test frequency,
		correcting for unequal spacing via a time-offset parameter τ, defined at each angular frequency
		ω = 2π/P by tan(2ωτ) = Σ sin(2ωtᵢ) / Σ cos(2ωtᵢ), which makes the cosine and sine terms
		orthogonal over the actual sample times<sup class="cite"
			><a href="#ref-3">[3]</a><a href="#ref-4">[4]</a></sup
		>. Its power is the share of the variance that one fitted sinusoid explains at that period;
		AnCiR normalises it by the sample variance s² = Σ(yᵢ − ȳ)²/(N&minus;1), so the reported power is
		(N&minus;1)/2 &times; R&sup2;, where R&sup2; is the fraction of the variance the sinusoid
		explains. The data's mean is subtracted first rather than fitted. Increasingly used in
		chronobiology for sparse clinical datasets, actigraphy with gaps, and hormone time-course data.
	</p>
	<NoteBox title="How this relates to the FFT">
		<p>
			Lomb-Scargle is, in effect, a <a href="#ch7">cosinor</a> swept across frequencies: at each
			trial period it fits a sinusoid and reports how much of the variance that fit explains. The
			<a href="#ch8">FFT</a> does the same thing, with two restrictions lifted here.
		</p>
		<p>
			First, the FFT can only test frequencies on a <strong>fixed grid</strong> (one, two, three… whole
			cycles across the record); Lomb-Scargle can test any period you name, so you can search 20&ndash;28
			h at whatever step you choose. Second, the FFT relies on even spacing to keep its sine and cosine
			terms independent of each other; Lomb-Scargle restores that independence explicitly, with a small
			time offset computed at each frequency, which is what lets it cope with gaps and irregular timestamps.
		</p>
		<p>
			For evenly spaced, complete data the two give the same answer at the FFT's grid frequencies,
			where the Lomb-Scargle periodogram reduces to the classical periodogram (up to how the power
			is scaled); between those frequencies Lomb-Scargle interpolates the same information. The
			differences in what can be analysed only appear when the sampling is not ideal (which, for
			clinical and field data, is most of the time).
		</p>
	</NoteBox>
	<p>
		Lomb-Scargle is not assumption-free. It fits a <strong>single sinusoid</strong>
		at each frequency, so like <a class="gloss" href="#gloss-cosinor">cosinor</a> it underestimates
		the amplitude of, and can miss, strongly non-sinusoidal (square-wave) rhythms; its noise model
		is Gaussian and homoscedastic, which count data violate (consider a variance-stabilising
		transform); and the textbook false-alarm probability assumes independent trial frequencies, so
		it understates the false-positive rate on a fine period grid. AnCiR's peak p for Lomb-Scargle is
		instead Baluev's (2008)<sup class="cite"><a href="#ref-42">[42]</a></sup> false-alarm probability,
		which allows for the correlated grid and for uneven sampling: an upper bound, slightly conservative,
		on the chance that noise alone puts a peak that high anywhere in the period range. It still assumes
		Gaussian white noise, so for autocorrelated noise a permutation or surrogate test is safer. Irregular
		sampling also imposes a spectral window whose sidelobes can create spurious peaks, so inspect the
		sampling pattern when it is structured (e.g. daytime-only clinical sampling).
	</p>

	<h4 class="sub-head" id="ch6-significance-lines">
		Significance lines: white noise and red noise
	</h4>
	<p>
		A significance line answers one question: how high could this peak be if there were no rhythm?
		The answer depends on what &ldquo;no rhythm&rdquo; is taken to mean, and AnCiR offers two
		meanings for Lomb-Scargle, chosen under <strong>Background</strong>. A new Periodogram series
		and a new Rhythmicity Analysis node start with <strong>Red noise</strong>, because most records
		analysed here are autocorrelated; a plot or node from a session saved before the Background
		setting existed keeps <strong>White noise</strong>, the test it was computed with. Whichever is
		chosen, the peak&rsquo;s p is Baluev&rsquo;s family-wise false-alarm probability against white
		noise; the red-noise curve adds a per-period test beside it.
	</p>
	<p>
		<strong>White noise</strong> means independent samples. The line is drawn at the power whose
		Baluev false-alarm probability<sup class="cite"><a href="#ref-42">[42]</a></sup>
		over the period range equals <strong>Alpha</strong> (0.05 unless you change it): the chance that
		white noise alone puts a peak this high <em>anywhere</em> in the range. It is the inverse of the peak&rsquo;s
		family-wise p, found by bisection on the same formula, so a peak is above the line exactly when its
		p is below alpha. With N samples, z the power as a share of the variance and &tau;(z) Baluev&rsquo;s
		term for the number of independent peaks the range can hold (it grows with the highest frequency searched
		and the spread of the sample times):
	</p>
	<Formula tex={_texBaluev} />
	<p>
		The levels match astropy&rsquo;s <code>false_alarm_level(method="baluev")</code> to nine
		significant figures. The catch is the assumption. Activity, temperature and most physiological
		records are <strong>autocorrelated</strong>: a busy minute is followed by another, so slow
		wandering alone piles power into long periods. Against that kind of noise the white-noise line
		is optimistic, and it will call peaks significant that are not.
	</p>
	<p>
		<strong>Red noise (AR(1))</strong>, the default for a new series or node, means first-order
		autoregressive noise, in which each value remembers the last with a persistence time &tau;.
		AnCiR follows REDFIT<sup class="cite"><a href="#ref-73">[73]</a></sup>, which was built for
		unevenly spaced series. &tau; is estimated from the record itself by Mudelsee&rsquo;s
		least-squares method for uneven spacing<sup class="cite"><a href="#ref-74">[74]</a></sup>, after
		removing a straight-line trend, with REDFIT&rsquo;s bias correction, following the dplR
		translation of REDFIT step by step<sup class="cite"><a href="#ref-75">[75]</a></sup>. For evenly
		spaced data the expected AR(1) spectrum is the textbook G(f) below (lag-one correlation &rho; at
		the mean spacing; the same shape as Torrence and Compo&rsquo;s<sup class="cite"
			><a href="#ref-43">[43]</a></sup
		>). For uneven or gappy data the Lomb-Scargle spectrum of AR(1) noise departs from G(f), which
		REDFIT corrects by simulating about a thousand AR(1) series. AnCiR computes that average, B(f),
		exactly instead, at the record&rsquo;s own sample times, at about the cost of one periodogram.
		The dotted curve on the plot is B(f); the dashed curve is its 1 &minus; alpha level, using the
		chi-squared distribution with 2 degrees of freedom (one untapered periodogram of the whole
		record, as REDFIT with a single segment):
	</p>
	<Formula tex={_texRed} />
	<p>
		REDFIT can also average overlapping segments to narrow the curve; AnCiR does not, because the
		curve must be read against the spectrum on the screen, which is computed from the whole record.
		A peak above the dashed curve stands out from autocorrelated noise <strong
			>at that one period</strong
		>. This is a per-period test, not corrected for the many periods tested: pure red noise crosses
		the curve at about alpha of its periods, so a single tall peak among many is weaker evidence
		than its p suggests. The persistence is estimated from the record with its rhythm in it, so a
		strong rhythm raises &tau; and the curve with it (a conservative bias). When the record shows no
		positive persistence the background falls back to white noise, and with fewer than 10 points
		there is no red-noise curve; the panel says which. Both curves start at the Nyquist period,
		twice the sampling interval. Below it every period is an alias of a longer one (sampled hourly,
		a 1.01 h wave and a 101 h wave take the same value at every sample), so the noise expected there
		is the longer period&rsquo;s, and red noise has most of its power at long periods; REDFIT also
		stops at the Nyquist frequency<sup class="cite"><a href="#ref-75">[75]</a></sup>. The Data tab
		says so when the plot reaches below it.
	</p>
	<p>
		For a test that keeps the record&rsquo;s own autocorrelation without assuming AR(1), use the
		<strong>Surrogate Test</strong> node (see <em>Surrogate Testing</em> below).
	</p>

	<h4 class="sub-head" id="ch6-prewhitening">Two rhythms in one record: prewhitening</h4>
	<p>
		A periodogram reports one peak where two rhythms lie closer in frequency than about one over the
		record length. Refinetti, Cornelissen and Halberg<sup class="cite"><a href="#ref-1">[1]</a></sup
		>
		built 14 days of hourly data from a 24.0 h rhythm and a 24.8 h rhythm with a fifth of its amplitude,
		plus noise (their Table II). Their Fourier, Lomb-Scargle, Enright and linear cosinor analyses each
		report one period near 24.0 h; a <em>recursive</em> Lomb-Scargle periodogram found 24.8 h as well,
		but the paper does not describe it closely enough to repeat.
	</p>
	<p>
		The <strong>Prewhitening</strong> node does the same job with a defined procedure from
		asteroseismology, where stars pulsate at many close frequencies. It is the approach of the
		Period04 package<sup class="cite"><a href="#ref-76">[76]</a></sup>, which combines
		single-frequency scans of the data and of its residuals with a least-squares fit of all
		frequencies together:
	</p>
	<ol>
		<li>
			Compute the Lomb-Scargle periodogram over the period range and take the highest peak, with its
			false-alarm probability (Baluev<sup class="cite"><a href="#ref-42">[42]</a></sup>, as above).
		</li>
		<li>
			Stop if that probability is not below alpha, or the maximum number of components is reached.
		</li>
		<li>
			Otherwise fit a sinusoid there by least squares, with its period free to move off the grid.
			With
			<em>Refit all components</em> on (the default) every component found so far is refitted together,
			all periods free.
		</li>
		<li>
			Subtract the fitted model from the original data and repeat from step 1 on the residuals.
		</li>
	</ol>
	<p>
		The joint refit matters for close periods. Fitted alone, the first sinusoid absorbs part of the
		weak rhythm and lands slightly off 24.0 h, so the residuals hold a distorted remnant. On 50
		simulated Table II series the node found both 24.0 and 24.8 h in all 50 with the joint refit,
		and in none without it: the sequential version reported about 25.4 h and then a spurious third
		period. It reports, per component, the period, amplitude and acrophase, and the power and
		probability of the peak it was found at, plus the fitted model and the residuals, so the
		residual periodogram can be checked by eye.
	</p>
	<WarnBox title="The stopping p is optimistic">
		Each probability treats the residuals as if they were the data. It ignores that the earlier
		components were chosen as the highest peaks and then fitted, and it is not corrected across
		steps. It is a rule for when to stop, not a test of the weak component. Confirm a weak component
		another way: the <strong>Surrogate Test</strong> node (below), a longer record, or a replicate.
	</WarnBox>
	<AnCiRBox
		title="Prewhitening in AnCiR"
		tip="Wire a time column and one or more series, set the period range, and read the components table. Quick-plot shows the data with the fitted model."
	>
		<DemoLink
			session="sessions/demos/demo-tp-prewhitening.json"
			label="Open the Prewhitening example in AnCiR"
		/>
	</AnCiRBox>

	<h3 class="section-head">Enright Periodogram</h3>
	<p>
		The <a class="gloss" href="#gloss-enright-periodogram">Enright periodogram</a><sup class="cite"
			><a href="#ref-23">[23]</a></sup
		>
		folds the series at each trial period into a Buys-Ballot table (rows = cycles, columns = position
		within the cycle), averages each column, and reports Enright's amplitude A<sub>p</sub>, the
		<strong>standard deviation of the column means</strong> about their grand mean:
	</p>
	<p class="formula">
		<strong
			>A<sub>p</sub> = &radic;( &Sigma;<sub>h</sub> (x̄<sub>h</sub> &minus; x̄)&sup2; &divide; P )</strong
		>
	</p>
	<p>
		with P the number of columns and x̄ the mean of the column means (Legendre and Legendre's
		statement of Enright's statistic<sup class="cite"><a href="#ref-31">[31]</a></sup>). A true
		period lines the cycles up, so the column means scatter widely. A<sub>p</sub> is in the units of
		the data, so compare it between trial periods of one recording, not between recordings. It is
		the direct ancestor of the chi-squared periodogram: Sokolove and Bushell's Q<sub>p</sub><sup
			class="cite"><a href="#ref-2">[2]</a></sup
		>
		is built from the same sum of squares, rescaled to a known &chi;&sup2; null distribution. Because
		the two share that sum, an Enright peak and a chi-squared peak at the same period are
		<strong>not independent confirmation</strong> of each other.
	</p>
	<p>
		A<sub>p</sub> has no simple significance threshold, so no line is drawn for it. Each column mean
		also carries noise (with standard error &sigma;/&radic;r for r cycles per column), so A<sub
			>p</sub
		>
		never falls to zero on noise, and it creeps up wherever the columns hold fewer cycles: at long trial
		periods, in short recordings, and at folds that use bins narrower than the sampling interval. Judge
		a peak against its neighbours, and use the chi-squared periodogram when you need a test.
	</p>
	<p>
		In AnCiR a column mean averages only the bins that hold data: an empty bin (a gap, a missing
		value, or a bin narrower than the sampling interval) is missing, not zero, and a partial last
		cycle simply leaves its later columns one row shorter<sup class="cite"
			><a href="#ref-31">[31]</a></sup
		>. Before version 80.1 the method computed a different quantity (an average autocorrelation at
		multiples of the trial period, which could be negative), so Enright values from older sessions
		change when they are recalculated.
	</p>

	<h3 class="section-head" id="ch6-one-fold">One Fold, Three Summaries</h3>
	<p>
		The three periodograms above look like different machines, but they start the same way. At each
		trial period, cut the record into period-long pieces and stack them. Every sample now has a
		<em>phase</em> (its position within the trial cycle) and a value. At the true period the stacked
		cycles line up into a clear profile; at a wrong one they smear into a flat cloud. The methods
		differ only in how they <strong>summarise the folded cloud</strong>:
	</p>
	<ul>
		<li>
			<strong>Lomb-Scargle fits one cosine</strong> to the folded points and asks what share of the variance
			it explains. This is exact, not an analogy: a cosine at the trial period depends on time only through
			phase, so fitting it to the raw series and fitting it to the folded cloud are the same regression,
			with the same coefficients and the same residuals. A cosine needs points spread around the cycle,
			not a full set in every bin, which is why Lomb-Scargle copes with gaps and uneven sampling.
		</li>
		<li>
			<strong>Chi-squared and Enright average each phase bin</strong> and ask how far the bin means
			spread. Bin means can follow any shape. Q<sub>p</sub> turns their spread into a &chi;&sup2;
			test; A<sub>p</sub> reports it in the units of the data. They lean on every bin: they assume evenly
			spaced samples, so that every bin collects a fair share of each cycle, and as bins thin each bin
			mean gets noisier.
		</li>
	</ul>
	<p>
		The animation draws all three from one folded cloud and puts them on one scale, the share of the
		variance each summary explains. Play the sweep and watch every curve collapse where the fold
		smears the cycles and peak where it lines them up. The record is sampled hourly, so the trial
		period steps one hour at a time: the binned methods fold at a whole number of bins, so those are
		the periods they can test, and each plotted point is the value AnCiR reports there. The faint
		phase bins are drawn for all three, but Lomb-Scargle does not use them: its cosine is fitted to
		the points.
	</p>
	<p>
		Then try the <strong>Narrow activity bout</strong> button, which pulls the methods apart. Bin means
		are shape-free and trace the bout. One cosine cannot, so it explains much less of the variance, and
		the part it misses shows up as a second Lomb-Scargle peak at half the period (a harmonic of the daily
		rhythm, not a second rhythm). The bin means find a 12 h peak too, because folding at 12 h overlays
		the two halves of a lopsided day.
	</p>
	<div class="anim-anchor" id="anim-folded-periodogram">
		<FoldedPeriodogramAnim />
	</div>
	<p>
		Two consequences are worth carrying away. A sinusoid is the right summary when the waveform is
		close to one, and its few parameters keep its noise floor low; bin means are the right summary
		when the shape matters, at the price of one free value per bin, which lifts their floor and is
		why Q<sub>p</sub>'s significance line rises with the number of bins. And because chi-squared and
		Enright summarise the <em>same</em> bin means, agreement between them is not independent confirmation;
		agreement between a bin-mean method and Lomb-Scargle says more.
	</p>

	<h3 class="section-head">Interpreting a Periodogram</h3>
	<ul>
		<li>A sharp, high-power peak at ~24 h indicates well-entrained circadian rhythmicity.</li>
		<li>In free-running conditions, the peak shifts to the animal's endogenous τ.</li>
		<li>
			Multiple peaks may indicate <a class="gloss" href="#gloss-harmonic">harmonic</a> structure (at τ/2,
			τ/3) or genuine multi-frequency rhythmicity.
		</li>
		<li>A flat periodogram suggests arrhythmicity, insufficient data, or excessive noise.</li>
	</ul>
	<WarnBox title="Harmonic Artefact">
		<p>
			The chi-squared periodogram may identify a spurious 12 h component in square-wave data
			(Refinetti et al. 2007<sup class="cite"><a href="#ref-1">[1]</a></sup>, Fig. 16). Lomb<sup
				class="cite"><a href="#ref-3">[3]</a></sup
			>-Scargle<sup class="cite"><a href="#ref-4">[4]</a></sup> is not a clean check on it: a
			non-sinusoidal daily waveform also gives Lomb-Scargle a 12 h peak, because one cosine cannot
			follow the shape (try the <em>Narrow activity bout</em> button above). Look at the record folded
			at 24 h instead: one lopsided daily profile means the 12 h peak is a harmonic of the daily rhythm;
			a genuine 12 h rhythm repeats the same profile twice within each day.
		</p>
	</WarnBox>

	<WarnBox title="The significance line and multiple testing">
		<p>
			A periodogram scanning 16–32 h at 15 min bins performs 65 simultaneous χ² tests (one per fold
			length from 64 to 128 bins), so an uncorrected α = 0.05 threshold will be exceeded by chance
			in many pure-noise records. AnCiR's drawn threshold line already applies a <strong
				>Sidak correction</strong
			>
			over the number of <em>distinct fold lengths</em> tested (the per-fold confidence level is
			(1−α)<sup>1/m</sup>), so it does not need a further Bonferroni adjustment; the per-period
			p-values it exports are raw, uncorrected upper-tail values. The count is of folds, not of
			trial periods: a step finer than the bin size revisits the same fold, which is the same test
			and is not counted twice. For a still safer bar, derive the threshold by
			<strong>permuting the series</strong>
			and taking the 95th percentile of the maximum Q_P; this handles both the multiplicity and the correlation
			between neighbouring trial periods. Two further cautions: the χ² null assumes
			<strong>independent observations</strong>, and activity data are strongly autocorrelated,
			which inflates Q_P and makes nominal p-values optimistic; and the
			<strong>bin size sets the degrees of freedom</strong> (k−1), so changing it moves the significance
			line; always report the bin size alongside the p-value.
		</p>
	</WarnBox>

	<AnCiRBox
		title="Running a Periodogram in AnCiR"
		tip="Note the estimated period for use in the next step. Cosinor analysis performs better when you use the measured τ rather than assuming exactly 24 h."
	>
		<ol>
			<li>
				Open the <strong>node palette</strong> (the <strong>+</strong> button, top-right) and, under
				<strong>Plots</strong>, choose <strong>Periodogram</strong>.
			</li>
			<li>
				Wire your <strong>time column</strong> into the <strong>x</strong> input and your
				<strong>data column</strong> into the <strong>y</strong> input.
			</li>
			<li>
				Select the <strong>Method</strong>:
				<ul>
					<li>
						<strong>Chi-squared (Sokolove-Bushell)</strong>: a test of whether regularly sampled
						activity data are rhythmic, with a significance line; most widely used in chronobiology.
						To measure τ, prefer Lomb-Scargle (see the warning above).
					</li>
					<li>
						<strong
							>Lomb<sup class="cite"><a href="#ref-3">[3]</a></sup>-Scargle<sup class="cite"
								><a href="#ref-4">[4]</a></sup
							></strong
						>: use to estimate τ, and for data with irregular timing or gaps.
					</li>
					<li>
						<strong>Enright</strong>: the standard deviation of the period-folded means (A<sub
							>p</sub
						>), in the units of the data; no significance line.
					</li>
				</ul>
			</li>
			<li>
				Set the period range to test under <strong>X-axis</strong>:
				<strong>Min</strong> and <strong>Max</strong> (e.g., 16–32 h for circadian analysis; widen
				for ultradian/infradian) and the <strong>Period step</strong> resolution (default 0.25 h).
				The default method is <strong>Lomb-Scargle</strong>. Chi-squared and Enright fold the binned
				data at a whole number of bins, so they can only test periods that are multiples of the bin
				size: each fold appears once, plotted at the period it actually tests, and a step finer than
				the bin size adds no new points (the plot and Rhythmicity Analysis say so when it is).
			</li>
			<li>
				For <strong>Chi-squared</strong> and <strong>Enright</strong>, set the
				<strong>Bin size (h)</strong>. A new series starts at the median sampling interval of its x
				(one sample per bin); type a value to set your own. A bin narrower than the sampling
				interval leaves bins empty, which both methods treat as missing. For Chi-squared, also set
				the significance level <strong>Alpha</strong> (default 0.05); a significance threshold line
				is then drawn across the plot. For <strong>Lomb-Scargle</strong>, set
				<strong>Alpha</strong> (at most 0.5) and the <strong>Background</strong>: White noise draws
				the flat line where Baluev's false-alarm probability<sup class="cite"
					><a href="#ref-42">[42]</a></sup
				>
				equals alpha, Red noise (AR(1)) the dotted AR(1) background and its dashed 1 &minus; alpha curve
				(<a href="#ch6-significance-lines">Significance lines</a>). A periodogram saved before the
				line existed keeps it hidden until you tick
				<strong>Show</strong> under White-noise line. Enright draws no significance line; judge its peak
				against a permutation threshold if you need a formal test.
			</li>
			<li>
				The dominant <strong>Peak period</strong> and its <strong>Peak power</strong>
				are reported in the node. For Chi-squared the peak is the period that rises furthest above its
				threshold line, and the node adds its family-wise p, marked
				<em>not significant</em> when the peak does not cross the line. For Lomb-Scargle the
				family-wise p is Baluev's false-alarm probability<sup class="cite"
					><a href="#ref-42">[42]</a></sup
				>, marked <em>not significant</em> at alpha or above; with the red-noise background the node
				adds the peak's <strong>Red-noise p (this period only)</strong>.
			</li>
			<li>
				The y axis is titled after the statistic each method computes: <strong
					>Normalised power</strong
				>
				(Lomb-Scargle), <strong>Chi-squared Qp</strong> and
				<strong>Enright amplitude (A_p)</strong>. These are different quantities on different
				scales, so when one plot carries series of different methods the title reads
				<strong>Statistic (mixed methods)</strong>, and their heights are not comparable with each
				other. Type a label under Y-axis to use your own; clear it to go back to the default. A
				periodogram saved before this default existed keeps the title it was saved with.
			</li>
			<li>
				Tick <strong>Log scale</strong> (Y-axis) to draw the power axis on a log scale, which keeps the
				baseline readable under a tall peak. It changes the display only: peaks, thresholds, p-values
				and output ports are the same numbers. The threshold line and reference lines are drawn at their
				values on the log axis; a value at or below zero has no place on it and is left out. The axis
				starts just below the smallest value drawn (unless you set a minimum) and labels its ticks as
				plain numbers (0.01, 1, 100). The FFT plot's Log scale draws its magnitude axis the same way.
			</li>
			<li>
				Hover over the plot to read off the exact period and power at any point. The highest peak in
				the visible range is listed in the plot's <strong>Data</strong> tab as
				<strong>Peak period</strong> and <strong>Peak power</strong> (plus its family-wise p for the chi-squared
				and Lomb-Scargle methods); the node's peak output ports let you wire it into other nodes.
			</li>
		</ol>
		<DemoLink
			session="sessions/demos/demo-periodogram-rhythm.json"
			label="Open the Periodogram example in AnCiR"
		/>
	</AnCiRBox>

	<h3 class="section-head">Correcting for Multiple Comparisons</h3>
	<p>
		The warning above applies whenever you run more than one test. Screen 15,000 transcripts for
		rhythmicity at p &lt; 0.05 and you should expect roughly <strong>750 false positives</strong> before
		any real biology (comparable to the true signal in many tissues). The same problem arises on a smaller
		scale whenever you test several animals, several tissues, or several metrics.
	</p>
	<p>Two different things can be controlled, and choosing between them is the real decision:</p>
	<ul>
		<li>
			The <strong>family-wise error rate (FWER)</strong>: the probability of <em>even one</em> false positive.
			Strict, appropriate when a single wrong claim is costly.
		</li>
		<li>
			The <strong>false discovery rate (FDR)</strong>: the expected <em>proportion</em> of your declared
			discoveries that are false. More permissive, and the right frame for a screen whose output is a
			candidate list you intend to follow up.
		</li>
	</ul>

	<AnCiRBox
		title="FDR Correction node"
		tip="Wire the node's padj output into a Filter to keep only the rows that survive, or plot padj against the raw p-value to see how hard the correction bit."
	>
		<p>
			The <strong>FDR Correction</strong> node (Analysis family) takes a column of p-values in its
			<strong>p-values</strong> input and returns two columns: <strong>padj</strong> (the adjusted
			p-values) and
			<strong>reject</strong> (whether each survives at your chosen α).
		</p>
		<ul>
			<li>
				<strong>Benjamini-Hochberg</strong>: controls FDR under independence or positive dependence.
				The default, and the right choice for almost every omics screen.
			</li>
			<li>
				<strong>Benjamini-Yekutieli</strong>: controls FDR under <em>arbitrary</em> dependence. More conservative;
				use when the tests may be negatively correlated in ways you cannot rule out.
			</li>
			<li>
				<strong>Holm</strong>: controls FWER, step-down. Uniformly more powerful than Bonferroni, so
				there is rarely a reason to prefer Bonferroni to it.
			</li>
			<li>
				<strong>Bonferroni</strong>: controls FWER by multiplying each p-value by <em>n</em>. Simple
				and very conservative.
			</li>
			<li>
				<strong>None</strong>: pass through unchanged, for when correction is applied elsewhere.
			</li>
		</ul>
		<p>
			Set <strong>alpha</strong> (default 0.05) to the threshold you will report against. The
			adjusted values are computed so that comparing <code>padj</code> against α gives the same decisions
			as the classical step-up or step-down procedure.
		</p>
	</AnCiRBox>

	<NoteBox title="Two details worth knowing">
		<p>
			<strong>Failed fits do not tighten the correction.</strong> Non-finite p-values (from a node
			that did not converge) are carried through as NaN and excluded from the count <em>n</em>,
			rather than being silently treated as 1. A model that failed to fit should not make the
			correction harsher for the ones that succeeded.
		</p>
		<p>
			<strong>The implementation is checked against a reference.</strong> All four methods are
			tested to agree with the standard implementations (as in Python's <code>statsmodels</code>) to
			nine decimal places, so results are directly comparable with a scripted pipeline.
		</p>
	</NoteBox>

	<h3 class="section-head">Surrogate Testing: a Null That Respects Your Data</h3>
	<p>
		The significance line on a periodogram, and the p-value from a cosinor, both rest on an
		assumption that circadian data routinely break: that the noise is <strong
			>independent from one sample to the next</strong
		>. It is not. Activity now strongly predicts activity a minute from now, and that
		autocorrelation alone produces broad spectral peaks that look convincingly rhythmic.
	</p>
	<p>
		A <strong>surrogate test</strong> sidesteps the assumption entirely. Instead of trusting a
		formula, it builds the null distribution empirically: generate many artificial series that share
		the nuisance structure of your data but contain <em>no genuine rhythm</em>, compute the same
		statistic on each, and see where your real value falls.
	</p>
	<p>
		Everything depends on what "share the nuisance structure" means, which is what the method choice
		controls.
	</p>

	<AnCiRBox
		title="Surrogate Test node"
		tip="Start with Block bootstrap and a block length of about half the period (12 h for a daily rhythm, the default for a new node). If the result is borderline, try AR(1) red noise as well; a rhythm that survives both is a rhythm worth reporting."
	>
		<p>
			The <strong>Surrogate Test</strong> node (Analysis family) takes time in its
			<strong>x</strong>
			input and values in its <strong>y</strong> input, and returns a <strong>pvalue</strong> and
			the
			<strong>observed</strong> statistic as metrics you can wire onward or store.
		</p>
		<ul>
			<li>
				<strong>Block bootstrap</strong> (default): resample contiguous blocks of the record (the
				moving-block bootstrap<sup class="cite"><a href="#ref-34">[34]</a></sup>). Preserves
				short-range autocorrelation up to the block length while destroying rhythm across blocks.
				Set <strong>Block length (h)</strong> to about half the period: 12 h for a daily rhythm (the default
				for a new node), 6 h for a 12.4 h tidal one. Both ways of getting it wrong cost you. A block of
				one whole cycle keeps every cycle intact, so each surrogate still carries part of the rhythm and
				the test turns very conservative; a short block breaks the record's autocorrelation at every join,
				so slow wandering looks unusual and the test calls too many records rhythmic. On simulated 10-day
				hourly records with autocorrelated noise (lag-one 0.5), 24 h blocks called 2% of rhythmless records
				significant (5% is nominal) and found a weak rhythm 50% of the time, 6 h blocks 9% and 76%, and
				12 h blocks 5% and 68%. A session saved with another block length keeps it until you change it.
			</li>
			<li>
				<strong>AR(1) red noise</strong>: fit a first-order autoregressive model and simulate from
				it. The classic "red noise" null: this asks directly whether your peak beats what
				autocorrelation alone would produce.
			</li>
			<li>
				<strong>Phase</strong> and <strong>AAFT</strong> (amplitude-adjusted Fourier transform)
				surrogates are offered only for the other question the node asks,
				<strong>Coupling between two series</strong>. They randomise the Fourier phases while
				keeping the amplitude spectrum exactly, and the spectrum is where a rhythm lives: every
				surrogate keeps the very peak being tested, so they cannot answer "is there a rhythm" (in
				AnCiR's own simulations they returned p = 1 on every record, rhythmic or not). For coupling
				they are the right null<sup class="cite"><a href="#ref-77">[77]</a></sup>: wire a second
				series to <strong>y2</strong>, and the node randomises the first while keeping the second,
				so each surrogate has the first series' own spectrum and autocorrelation but no link to the
				second, and asks whether the correlation |r| between the two is larger than that. Two series
				that share only a daily rhythm give weak evidence, because two rhythms of one period line up
				by chance often; coupling shows in shared departures from the rhythm. Use AAFT for skewed or
				count data (activity counts), as it keeps the distribution of values too.
			</li>
			<li>
				<strong>Shuffle (not recommended)</strong>: plain random reordering. Destroys
				autocorrelation along with the rhythm, which makes the null far too easy to beat. Included
				for comparison and teaching;
				<strong>not</strong> a defensible primary analysis for a dense record.
			</li>
		</ul>
		<p>
			Set <strong>Surrogates</strong> (default 199) to control resolution: the smallest achievable
			p-value is 1/(n+1), so 199 surrogates bottoms out at 0.005. Set <strong>Seed</strong> for a
			reproducible result. <strong>Min period (h)</strong> and <strong>Max period (h)</strong> (default
			20–28 h) bound the period range searched.
		</p>
		<p>
			The statistic is the largest FFT amplitude in that band, so the record must be evenly sampled.
			The node puts it on its own sampling grid first, fills up to 3 missing samples in a row by
			linear interpolation, and refuses a longer gap with a reason rather than joining the samples
			either side of it.
		</p>
	</AnCiRBox>

	<WarnBox title="Shuffling is the wrong null for a time series">
		<p>
			This is the single most common mistake in surrogate testing. Randomly reordering your data
			destroys the autocorrelation as well as the rhythm, so the resulting null is a white-noise
			null, a much lower bar than your data actually face. Almost any real recording beats it, and
			the resulting p-value is spuriously tiny.
		</p>
		<p>
			Use <strong>Block bootstrap</strong> or <strong>AR(1) red noise</strong> for any densely
			sampled record. Reserve <strong>Shuffle</strong> for genuinely independent observations: one value
			per subject, for instance.
		</p>
	</WarnBox>

	<NoteBox title="Why the p-value is never exactly zero">
		<p>
			The node computes p as <strong>(k + 1) / (m + 1)</strong>, where <em>k</em> is the number of
			surrogates matching or exceeding your observed statistic (a surrogate equal to it up to
			rounding counts as matching) and <em>m</em> is the number of surrogates. Adding one to each count
			includes the observed value in its own reference distribution, which is the standard convention
			for a Monte Carlo test.
		</p>
		<p>
			The practical consequence is that p can never be 0; with 199 surrogates the floor is 0.005.
			This is honest: having beaten 199 random draws is evidence, but it is not evidence of p &lt;
			0.001. If you need a smaller p-value, run more surrogates.
		</p>
	</NoteBox>
	<ChapterExamples chapter="ch6" />
</ChapterSection>
