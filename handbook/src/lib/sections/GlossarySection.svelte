<script>
	import ChapterSection from '$lib/components/ChapterSection.svelte';
</script>

<ChapterSection id="glossary" num="Appendix A" title="Glossary">
	<table class="glossary-table">
		<tbody>
			<tr id="gloss-acrophase"
				><td>Acrophase</td><td
					>The time at which a fitted rhythm reaches its peak (e.g., the warmest point of the day,
					or when activity is highest). AnCiR reports it as a time of peak: clock time of day, or
					hours after the first sample; always say which (Chapter 7).</td
				></tr
			>
			<tr id="gloss-activity-onset"
				><td>Activity onset</td><td
					>The time an animal starts its daily active phase. A clear, easily-marked reference point
					used to track the clock's phase, especially in actograms and phase response curves
					(Chapters 5, 10).</td
				></tr
			>
			<tr id="gloss-actogram"
				><td>Actogram</td><td
					>A chart that stacks a long record one day (or one period) per row, with time of day
					across the page. A steady rhythm shows as a vertical band; a period that is not 24 h shows
					as a band that slants (Chapter 5).</td
				></tr
			>
			<tr id="gloss-amplitude"
				><td>Amplitude</td><td
					>How "tall" a rhythm is: half the distance from the lowest point to the highest. (Some
					authors use the full height instead; be aware of this ambiguity.)</td
				></tr
			>
			<tr id="gloss-ar1"
				><td>AR(1) noise</td><td
					>First-order autoregressive noise: each value is a fraction of the one before it plus a
					new random part, so the series wanders slowly instead of jumping about. The simplest model
					of the "red" noise in real recordings; one of the two kinds of surrogate the Surrogate
					Test node makes (Chapter 6).</td
				></tr
			>
			<tr id="gloss-autocorrelation"
				><td>Autocorrelation</td><td
					>A measure of how similar a signal is to a time-shifted copy of itself. Strong repeating
					patterns show up as peaks at lags equal to the period.</td
				></tr
			>
			<tr id="gloss-bathyphase"
				><td>Bathyphase</td><td
					>The time at which a fitted rhythm reaches its lowest point (its trough): the opposite of
					the acrophase. For a single cosine it is half a period after the acrophase.</td
				></tr
			>
			<tr id="gloss-chi-squared-periodogram"
				><td>Chi-squared (χ²) periodogram</td><td
					>A way to test for a repeating pattern. Tries many candidate periods and asks: does the
					data line up neatly when folded at this period? Best for densely-sampled activity records
					(Chapter 6).</td
				></tr
			>
			<tr id="gloss-circadian-rhythm"
				><td>Circadian rhythm</td><td
					>A body rhythm with a period close to 24 hours, driven by an internal clock.</td
				></tr
			>
			<tr id="gloss-circadian-time"
				><td>Circadian time (CT)</td><td
					>Time measured on the organism's own clock under constant conditions: one free-running
					cycle is divided into 24 "circadian hours" (each τ/24 real hours). By convention CT12 is
					activity onset in a nocturnal animal and CT0 is activity onset in a diurnal one (Chapter
					10). Contrast zeitgeber time (ZT), which is measured from lights-on.</td
				></tr
			>
			<tr id="gloss-circular-statistics"
				><td>Circular statistics</td><td
					>Maths for data that wrap around a circle, such as clock times where 23:59 sits right next
					to 00:00. Ordinary averages and tests go wrong near midnight; circular versions fix this
					(Chapter 12).</td
				></tr
			>
			<tr id="gloss-r-squared"
				><td>Coefficient of determination (R²)</td><td
					>How much of the variation in the data a model explains. Runs from 0 (nothing explained)
					to 1 (perfect fit).</td
				></tr
			>
			<tr id="gloss-confidence-interval"
				><td>Confidence interval (CI)</td><td
					>A range of plausible values for a measurement. A 95% CI means: if you repeated the
					experiment many times, 95% of such intervals would contain the true value.</td
				></tr
			>
			<tr id="gloss-cone-of-influence"
				><td>Cone of influence</td><td
					>The band near each end of a wavelet scalogram, widening with period, where the wavelet
					overlaps the padded edge of the record. Values there are partly padding rather than signal
					and are not to be read (Chapter 8).</td
				></tr
			>
			<tr id="gloss-correlogram"
				><td>Correlogram</td><td
					>A plot showing how similar a signal is to itself at different time shifts. Peaks at 24 h,
					48 h, and so on point to a daily rhythm (Chapter 9).</td
				></tr
			>
			<tr id="gloss-cosinor"
				><td>Cosinor</td><td
					>A method that fits a cosine wave to your data to pull out the average level (MESOR), the
					size of the rhythm (amplitude), and the time of its peak (acrophase) (Chapter 7).</td
				></tr
			>
			<tr id="gloss-degrees-of-freedom"
				><td>Degrees of freedom (df)</td><td
					>Roughly, how much information is left in your data after you've estimated things from it.
					It tells you which reference table to use when judging how unusual a result is.</td
				></tr
			>
			<tr id="gloss-detrending"
				><td>Detrending</td><td
					>Subtracting a slow drift from the data (for example, sensor drift or the animal gaining
					weight) so the rhythm is easier to see (Chapter 4).</td
				></tr
			>
			<tr id="gloss-dft"
				><td>Discrete Fourier Transform (DFT)</td><td
					>A maths tool that breaks a recorded signal into a set of pure waves at different speeds
					(frequencies) (Chapter 8).</td
				></tr
			>
			<tr id="gloss-double-plotted"
				><td>Double-plotted actogram</td><td
					>An actogram in which each row shows two consecutive days side by side, so every day
					appears twice: at the right of one row and at the left of the next. Activity that crosses
					midnight is not cut in two, and a drifting rhythm is easier to follow (Chapter 5).</td
				></tr
			>
			<tr id="gloss-duty-cycle"
				><td>Duty cycle</td><td
					>For an on/off (square-wave) signal, the fraction of each cycle spent in the "on" state.</td
				></tr
			>
			<tr id="gloss-effect-size"
				><td>Effect size</td><td
					>How big a difference or association is, as opposed to how unlikely it would be by chance
					(the p-value). The plainest effect size is the difference itself, in the units you
					measured, with a confidence interval; Cohen's d, η², r and R² are standardised versions
					(Statistical Foundations).</td
				></tr
			>
			<tr id="gloss-enright-periodogram"
				><td>Enright periodogram</td><td
					>A period-finding method (Enright 1965): for each candidate period it folds the series
					into a table (cycles as rows, position in the cycle as columns) and reports A<sub>p</sub>,
					the standard deviation of the column means about their grand mean, in the units of the
					data. It has no significance threshold. The direct ancestor of the chi-squared periodogram
					(Chapter 6).</td
				></tr
			>
			<tr id="gloss-entrainment"
				><td>Entrainment</td><td
					>When a biological rhythm locks on to a daily cue from the environment (most often the
					light/dark cycle).</td
				></tr
			>
			<tr id="gloss-epoch"
				><td>Epoch</td><td
					>One time step of a record: the stretch of time each stored value covers (1 minute, 15
					minutes, 1 hour). Also called the bin or sampling interval. Many measures, IS and IV above
					all, change with the epoch length, so always report it.</td
				></tr
			>
			<tr id="gloss-f-test"
				><td>F-test</td><td
					>A test that compares two sources of variation. In cosinor, it asks: is the rhythm I
					fitted big enough to be real, or could it just be noise?</td
				></tr
			>
			<tr id="gloss-false-alarm-probability"
				><td>False-alarm probability</td><td
					>For a periodogram peak: the chance that a record with no rhythm would give a peak at
					least this tall <em>somewhere</em> in the range of periods searched. AnCiR reports it for the
					Lomb-Scargle peak (Baluev's formula) as the family-wise p (Chapter 6).</td
				></tr
			>
			<tr id="gloss-fdr"
				><td>False discovery rate (FDR)</td><td
					>Among all the results you call significant, the expected share that are false.
					Controlling it (Benjamini-Hochberg) is the usual choice when screening many tests, where a
					few false leads are acceptable (Statistical Foundations).</td
				></tr
			>
			<tr id="gloss-fwer"
				><td>Family-wise error rate (FWER)</td><td
					>The chance of <em>even one</em> false positive across a whole set (family) of tests. Bonferroni,
					Holm and Šidák corrections control it. A "family-wise p" has already been corrected in this
					way.</td
				></tr
			>
			<tr id="gloss-fft"
				><td>Fast Fourier Transform (FFT)</td><td
					>A fast computer algorithm for doing a Fourier Transform. Needs evenly-spaced samples to
					work (Chapter 8).</td
				></tr
			>
			<tr id="gloss-fourier"
				><td>Fourier analysis</td><td
					>The idea that essentially any well-behaved repeating signal can be written as a sum of
					simple waves at different speeds. The basis of most frequency-based methods (Chapter 8).</td
				></tr
			>
			<tr id="gloss-free-running-period"
				><td>Free-running period (τ)</td><td
					>The natural period of the body clock when there are no external time cues (constant
					lighting, no clocks).</td
				></tr
			>
			<tr id="gloss-gam"
				><td>Generalised Additive Model (GAM)</td><td
					>A flexible kind of regression that replaces straight lines with smooth curves. It is
					useful when a rhythm is not a clean cosine shape (Chapter 11).</td
				></tr
			>
			<tr id="gloss-harmonic"
				><td>Harmonic</td><td
					>A multiple of a rhythm's main frequency (e.g., a 12-hour bump on top of a 24-hour
					rhythm). Adding harmonics lets a cosine fit describe non-sinusoidal shapes.</td
				></tr
			>
			<tr id="gloss-infradian"
				><td>Infradian rhythm</td><td
					>A body rhythm with a period longer than 24 hours (e.g., menstrual cycle, seasonal
					rhythm).</td
				></tr
			>
			<tr id="gloss-interpolation"
				><td>Interpolation</td><td
					>Estimating missing values from the points around them, so a broken series becomes
					complete and evenly spaced. Linear draws a straight line across the gap; a spline threads
					a smooth curve (Chapter 4).</td
				></tr
			>
			<tr id="gloss-is"
				><td>IS (Interdaily Stability)</td><td
					>How regular the daily pattern is across several days. 0 means no regularity, 1 means
					every day is identical.</td
				></tr
			>
			<tr id="gloss-iv"
				><td>IV (Intradaily Variability)</td><td
					>How choppy the rhythm is within a single day. 0 is perfectly smooth; the maximum is about
					4, and IV ≈ 2 is the value expected from random noise, so values near or above 2 mean a
					highly fragmented record. Strongly dependent on the epoch length.</td
				></tr
			>
			<tr id="gloss-lasso"
				><td>LASSO / Ridge regression</td><td
					>Regression methods that add a penalty to keep the model from over-fitting when there are
					a lot of possible predictors (common in circadian gene-expression studies) (Chapter 11).</td
				></tr
			>
			<tr id="gloss-ld-dd-ll"
				><td>LD, DD, LL</td><td
					>Shorthand for lighting conditions: a light-dark cycle (LD 12:12 is 12 h light, 12 h
					dark), constant darkness (DD) and constant light (LL). Free-running periods are measured
					in DD or LL, where there is no light cycle to entrain to.</td
				></tr
			>
			<tr id="gloss-loess"
				><td>LOESS</td><td
					>A smoothing method that fits a little curve through each local slice of the data. Handles
					uneven sampling well (Chapter 4).</td
				></tr
			>
			<tr id="gloss-lomb-scargle"
				><td>Lomb-Scargle periodogram</td><td
					>A period-finding method that works on data with gaps or irregular timestamps, with no
					need to fill in missing values first (Chapter 6).</td
				></tr
			>
			<tr id="gloss-m10-l5"
				><td>M10 and L5</td><td
					>From the average day of a rest-activity record: M10 is the mean activity over the most
					active 10 hours in a row, and L5 the mean over the least active 5 hours in a row. Each
					comes with its onset time (Chapter 9).</td
				></tr
			>
			<tr id="gloss-masking"
				><td>Masking</td><td
					>A direct effect of the environment on the measured behaviour that does not go through the
					clock: light suppressing a nocturnal animal's activity, for example. Masking can make an
					animal look entrained when its clock is not (Chapter 5).</td
				></tr
			>
			<tr id="gloss-mean-resultant-length"
				><td>Mean resultant length (R)</td><td
					>How tightly a set of phases cluster on the clock face, from 0 (spread evenly round the
					clock) to 1 (all identical). Each phase is treated as an arrow of length 1 and R is the
					length of the average arrow. Circular variance is 1 − R (Chapter 12).</td
				></tr
			>
			<tr id="gloss-mesor"
				><td>MESOR</td><td
					>The average level of a fitted cosine curve. A "rhythm-adjusted mean" that isn't thrown
					off by uneven sampling across the day.</td
				></tr
			>
			<tr id="gloss-missing-data"
				><td>Missing data</td><td
					>Gaps in a recording (dropped sensors, removed outliers, lost samples). Many methods
					assume an unbroken, evenly spaced series, so gaps must be handled by a gap-tolerant method
					or filled by interpolation (Chapter 4).</td
				></tr
			>
			<tr id="gloss-lmem"
				><td>Mixed-effects model (LMEM)</td><td
					>A regression that handles repeated measures from several subjects at once. One set of
					effects describes the typical person; another captures how each person differs (Chapter
					11).</td
				></tr
			>
			<tr id="gloss-non-wear"
				><td>Non-wear</td><td
					>Time when a wearable device (an activity watch) was not being worn. It usually records
					zeros, which look like deep rest and bias rest-activity measures, so non-wear is found
					(for example, long runs of zero activity) and set to missing before analysis. There is no
					agreed rule, so the rule used must be reported (Chapter 4).</td
				></tr
			>
			<tr id="gloss-npcra"
				><td>NPCRA</td><td
					>Non-parametric circadian rhythm analysis. A group of simple summary metrics (IS, IV, L5,
					M10, RA) most commonly used for activity-watch data (Chapter 9).</td
				></tr
			>
			<tr id="gloss-null-hypothesis"
				><td>Null hypothesis (H₀)</td><td
					>The "nothing is happening" starting assumption (e.g., no rhythm, no difference between
					groups). Rejected when your data would be very unlikely if it were true.</td
				></tr
			>
			<tr id="gloss-nyquist"
				><td>Nyquist-Shannon theorem</td><td
					>You can't reliably detect a rhythm faster than half your sampling rate. To characterise a
					24-hour rhythm, sample <em>well inside</em> every 12 hours (1–3 hourly in practice); faster
					components alias into lower frequencies if you sample too slowly (Chapter 2).</td
				></tr
			>
			<tr id="gloss-p-value"
				><td>p-value</td><td
					>The chance of seeing a result at least as striking as yours if the null hypothesis (no
					effect) were true. Smaller values mean stronger evidence that something is really going
					on.</td
				></tr
			>
			<tr id="gloss-paired-design"
				><td>Paired design</td><td
					>A study in which the same subjects are measured twice (before and after, say), so the two
					sets of values are linked subject by subject. It needs a paired test (paired t-test,
					Wilcoxon signed-rank), which works on the difference within each subject (Statistical
					Foundations).</td
				></tr
			>
			<tr id="gloss-period"
				><td>Period (τ)</td><td>The length of one full cycle of a rhythm (usually in hours).</td
				></tr
			>
			<tr id="gloss-periodogram"
				><td>Periodogram</td><td
					>A chart that shows the strength of a rhythm at each candidate period. A peak marks a
					candidate period, but every periodogram has a tallest peak, even for noise, so read it
					with its family-wise p. To measure the period prefer Lomb-Scargle; the chi-squared
					periodogram is a test for rhythm and can only report multiples of its bin size (Chapter
					6).</td
				></tr
			>
			<tr id="gloss-phase"
				><td>Phase</td><td
					>Where the rhythm is in its cycle at a given moment (often reported as the time of the
					peak).</td
				></tr
			>
			<tr id="gloss-phase-shift"
				><td>Phase shift (ΔΦ)</td><td
					>A change in the timing of a rhythm caused by a stimulus (e.g., a pulse of light, a dose
					of melatonin).</td
				></tr
			>
			<tr id="gloss-population-cosinor"
				><td>Population-mean cosinor</td><td
					>A way to describe the rhythm of a whole population from several individuals who were each
					measured over time. Each individual is fitted with its own cosinor at the same period;
					each amplitude and peak time becomes an arrow; the arrows are averaged. The length of the
					mean arrow is the population amplitude and its direction the population acrophase, tested
					against zero with an F-test on 2 and k − 2 degrees of freedom for k individuals. Fit each,
					then combine; do not pool the readings (Chapter 7; the Population cosinor node).</td
				></tr
			>
			<tr id="gloss-power-spectrum"
				><td>Power spectrum</td><td
					>A plot of how much "energy" a signal carries at each frequency. Peaks mark periodic
					components (Chapter 8).</td
				></tr
			>
			<tr id="gloss-prc"
				><td>PRC</td><td
					>Phase Response Curve. Shows how much a stimulus shifts the clock depending on when in the
					cycle it is given. By convention advances are plotted as positive and delays as negative
					(Chapter 10).</td
				></tr
			>
			<tr id="gloss-ra"
				><td>RA (Relative Amplitude)</td><td
					>(M10 − L5) / (M10 + L5): the contrast between the most active 10 hours and the least
					active 5 hours of the average day, from 0 (no difference) to 1 (no activity at all during
					rest) (Chapter 9).</td
				></tr
			>
			<tr id="gloss-rayleigh"
				><td>Rayleigh test</td><td
					>A circular-statistics test for whether a set of phases (clock times) cluster around a
					particular time or are spread evenly round the clock (Chapter 12).</td
				></tr
			>
			<tr id="gloss-residual"
				><td>Residual</td><td
					>The leftover: what the data look like after you subtract the model's fit. Small,
					random-looking residuals = good fit.</td
				></tr
			>
			<tr id="gloss-rmse"
				><td>RMSE</td><td
					>Root Mean Squared Error. A simple number for how far, on average, the model's predictions
					sit from the actual data: the square root of the summed squared residuals divided by the
					number of points, sqrt(SS/n). The fixed-period cosinor also reports the residual standard
					error, sqrt(SS/(n - p)) with p the number of fitted coefficients (labelled Residual SE),
					which is slightly larger; compare fits by their RMSE.</td
				></tr
			>
			<tr id="gloss-savitzky-golay"
				><td>Savitzky-Golay filter</td><td
					>A smoothing method that fits a small polynomial inside a sliding window. Keeps sharp
					peaks intact better than a plain moving average (Chapter 4).</td
				></tr
			>
			<tr id="gloss-scn"
				><td>SCN</td><td
					>Suprachiasmatic nucleus. The master body clock in mammals, sitting in the base of the
					brain just above the optic chiasm.</td
				></tr
			>
			<tr id="gloss-sem"
				><td>SEM (standard error of the mean)</td><td
					>The standard deviation divided by √n: how precisely the mean has been located, not how
					spread out the data are. It shrinks as subjects are added; the standard deviation does
					not. Always say whether error bars show SD, SEM or a confidence interval.</td
				></tr
			>
			<tr id="gloss-sidak"
				><td>Šidák correction</td><td
					>A correction for running m tests at once: the family-wise p is 1 − (1 − p)<sup>m</sup>,
					the chance that at least one of m independent tests would do this well by chance. AnCiR
					uses it across the periods tested by the chi-squared periodogram (Chapter 6).</td
				></tr
			>
			<tr id="gloss-smoothing"
				><td>Smoothing</td><td
					>Gently averaging away short-term jitter so the underlying rhythm is easier to see
					(Chapter 4).</td
				></tr
			>
			<tr id="gloss-spectral-leakage"
				><td>Spectral leakage</td><td
					>A quirk of Fourier analysis: power from one frequency "bleeds" into the frequencies next
					to it. Reduced by tapering the signal with a window function (Chapter 8).</td
				></tr
			>
			<tr id="gloss-spline"
				><td>Spline</td><td
					>A smooth curve built from low-degree polynomial pieces joined so the result has no kinks.
					Cubic splines are a common way to interpolate smoothly across short gaps (Chapter 4).</td
				></tr
			>
			<tr id="gloss-surrogate"
				><td>Surrogate data</td><td
					>Artificial records built from the real one so that they keep its nuisance structure (the
					autocorrelation) but contain no rhythm. Analysing many of them shows what "no rhythm"
					looks like for this record, which gives a fairer p-value than a formula that assumes
					independent points (Chapter 6).</td
				></tr
			>
			<tr id="gloss-t-test"
				><td>t-test</td><td
					>A standard test for whether two groups have different averages. Not safe for clock times;
					use the Watson-Williams test for phases instead.</td
				></tr
			>
			<tr id="gloss-type-0-type-1"
				><td>Type 0 / Type 1 resetting</td><td
					>Winfree's two kinds of phase response. Type 1 (weak): small shifts and the new phase
					still depends on the old one. Type 0 (strong): the stimulus sends the clock to roughly the
					same phase whatever its starting phase. Told apart on the phase transition curve (new
					phase against old phase), whose average slope is 1 or 0 (Chapter 10).</td
				></tr
			>
			<tr id="gloss-ultradian"
				><td>Ultradian rhythm</td><td
					>A body rhythm with a period shorter than 24 hours (e.g., REM sleep cycles of about 90
					minutes).</td
				></tr
			>
			<tr id="gloss-valid-day"
				><td>Valid day</td><td
					>A day with enough worn, recorded data to be used in an analysis, judged by a rule set
					before the analysis (for example, a minimum number of hours worn). Days below it are left
					out rather than filled in, and the rule and the number of days kept are reported (Chapter
					4).</td
				></tr
			>
			<tr id="gloss-variance"
				><td>Variance</td><td
					>A measure of how spread out the data are around the mean. Many methods (F-test, R², IS,
					IV) are built on variance.</td
				></tr
			>
			<tr id="gloss-watson-williams"
				><td>Watson-Williams test</td><td
					>The circular-statistics equivalent of a t-test (or, with more than two groups, of one-way
					ANOVA): compares the average timing of peaks between groups, without getting confused by
					the midnight wrap-around. Assumes the groups are similarly concentrated (Chapter 12).</td
				></tr
			>
			<tr id="gloss-whittaker-eilers"
				><td>Whittaker-Eilers smoother</td><td
					>A smoother that balances "stay close to the data" against "keep the curve smooth".
					Handles gaps in the data well (Chapter 4).</td
				></tr
			>
			<tr id="gloss-window-function"
				><td>Window function</td><td
					>A shaped envelope (Hann, Hamming, Blackman) that tapers a signal to zero at its ends
					before Fourier analysis, to reduce spectral leakage (Chapter 8).</td
				></tr
			>
			<tr id="gloss-zeitgeber"
				><td>Zeitgeber (ZT)</td><td
					>An environmental time cue (German for "time-giver") that synchronises the body clock. ZT0
					is usually defined as lights-on.</td
				></tr
			>
			<tr id="gloss-zero-padding"
				><td>Zero-padding</td><td
					>Sticking zeros on the end of a time series before running an FFT. Doesn't add new
					information, but spaces the results more finely along the frequency axis (Chapter 8).</td
				></tr
			>
		</tbody>
	</table>
</ChapterSection>
