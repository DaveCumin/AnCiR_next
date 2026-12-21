<script>
	import ChapterExamples from '$lib/components/ChapterExamples.svelte';
	import ChapterSection from '$lib/components/ChapterSection.svelte';
	import HistoricalContext from '$lib/components/HistoricalContext.svelte';
	import AnCiRBox from '$lib/components/AnCiRBox.svelte';
	import DemoLink from '$lib/components/DemoLink.svelte';
	import Formula from '$lib/components/Formula.svelte';
	import MethodTable from '$lib/components/MethodTable.svelte';
	import DetrendAnim from '$lib/animations/DetrendAnim.svelte';
	import BinningAnim from '$lib/animations/BinningAnim.svelte';
	import SmoothingAnim from '$lib/animations/SmoothingAnim.svelte';
	import InterpolationAnim from '$lib/animations/InterpolationAnim.svelte';

	const contextEntries = [
		{
			year: 'Pre-digital era',
			text: 'Preprocessing was performed manually: researchers visually inspected paper records, hand-marked artefacts, and calculated summary statistics by hand.'
		},
		{
			year: '1980s–90s',
			text: 'Digital data enabled automated preprocessing but also introduced new artefacts (recording dropouts, sensor drift) requiring new approaches.'
		}
	];

	const methodRows = [
		{
			cells: [
				'<strong>Moving average</strong>',
				'Replaces each point with the mean of its neighbours in a sliding window. Simplest option; blurs sharp peaks. Weighted and exponential variants give recent points more weight',
				'Window size; type (simple/weighted/exponential)'
			]
		},
		{
			cells: [
				'<strong>Savitzky-Golay</strong>',
				'Fits a low-degree polynomial to each window instead of a flat average, so peak height and shape are preserved much better',
				'Window size; polynomial degree'
			]
		},
		{
			cells: [
				'<strong>LOESS</strong>',
				'Locally weighted regression: fits a little tilted line/curve through each local slice, weighting nearby points most. Very flexible and copes with irregular sampling',
				'Bandwidth (fraction of data used per local fit)'
			]
		},
		{
			cells: [
				'<strong>Whittaker-Eilers</strong>',
				'Fits one smooth curve to the whole series by minimising a penalty that balances staying close to the data against staying smooth. Fast, handles gaps, and is a good default for uniformly sampled biological data',
				'λ (smoothness penalty); order (default 2)'
			]
		}
	];

	const methodHeaders = ['Method', 'Description', 'Key parameter'];
	const _tex1 = String.raw`\text{Flag if } |y_i - \bar{y}| > k\,\text{SD}(y),\ k\approx 3; \qquad \text{robust: } |y_i - \text{median}(y)| > k\cdot 1.4826\cdot\text{MAD}(y)`;
	const _tex4 = String.raw`\hat{y}[i] = \frac{1}{2k+1}\sum_{j=-k}^{k} y[i+j] \qquad \text{(simple moving average, window } 2k{+}1)`;
	const _tex5 = String.raw`y(x) = y_0 + (y_1 - y_0)\,\frac{x - x_0}{x_1 - x_0}, \qquad x_0 \le x \le x_1 \;\;\text{(linear interpolation)}`;
	const _tex2 = String.raw`\bar{y}_{\text{bin}}[i] = \text{mean}\bigl(y[iw : (i{+}1)w]\bigr)`;
	const _tex3 = String.raw`r(t) = y(t) - \hat{f}(t), \qquad \hat{f}(t) = a + b\,t \;\;\text{(linear trend)}`;
</script>

<ChapterSection id="ch4" num="Chapter 4" title="Preprocessing">
	<HistoricalContext entries={contextEntries} />

	<p class="chapter-intro">
		Preprocessing (the steps taken before formal analysis) can dramatically affect results. The goal
		is to improve signal quality without introducing bias. Document every preprocessing decision:
		choices made here can strongly influence downstream results.
	</p>

	<h3 class="section-head">Outlier Removal</h3>
	<p>
		Common approaches include threshold-based flagging (values more than k·SD from the mean,
		typically k = 3) or the more robust median absolute deviation (MAD) method.
	</p>
	<Formula tex={_tex1} />
	<p>
		The mean/SD rule is <strong>not robust</strong>: a few extreme points inflate both the mean and
		the SD and can hide themselves (masking), which is why the MAD version is preferred. Note also
		that on a strongly rhythmic series a 3·SD rule flags almost nothing (a pure sinusoid peaks at
		only 1.41 SD above its mean), while on a smoothed series it can clip real daily peaks.
		<strong>Apply outlier rules to the residuals after removing the rhythm and trend</strong>, not
		to the raw trace. Missing data created by outlier removal can propagate through analyses. For
		spectral methods, methods designed to work with missing data points (e.g.,
		<a class="gloss" href="#gloss-lomb-scargle">Lomb-Scargle</a>) are preferable to simple deletion
		or interpolation.
	</p>

	<AnCiRBox title="Removing Outliers in AnCiR">
		<ol>
			<li>
				Open the <strong>node palette</strong> (the <strong>+</strong> button, top-right) and, under
				<strong>Filtering</strong>, choose <strong>Remove Outliers</strong>.
			</li>
			<li>
				Wire the column you want to clean into the node's input port (drag from the data node's
				output port to the Remove Outliers input).
			</li>
			<li>
				Double-click the node to open its settings and choose the <strong>Method</strong>:
				<strong>Z-score</strong> (the default; set the <strong>Z-score threshold</strong>, default
				3), <strong>IQR</strong> (set the <strong>IQR multiplier</strong>, default 1.5), or one of
				the median rules <strong>MAD</strong>, <strong>Sn</strong> and <strong>Qn</strong> (set the
				<strong>Threshold (k)</strong>, default 2.5). The IQR and median rules are the robust ones:
				the outliers themselves barely move the quartiles, the median or these scales. The median
				rules flag a value more than k scales from the median, the scale being the scaled MAD
				(1.4826·MAD) or Rousseeuw and Croux's Sn or Qn. When more than half the values are identical
				(a mostly-zero activity record) the MAD is 0, nothing is removed, and the node warns. The
				line under the threshold shows the centre and scale the rule used.
			</li>
			<li>
				Detected outliers are set to missing (the column keeps its length, so rows still line up
				with the time column) and listed under <strong>Removed values</strong> in the node. The cleaned
				column is available on the node's output port to feed downstream steps.
			</li>
			<li>The original data is untouched; delete the node to restore it.</li>
		</ol>
		<DemoLink
			session="sessions/demos/demo-process-outlierremoval.json"
			label="Open the Remove Outliers example in AnCiR"
		/>
	</AnCiRBox>

	<h3 class="section-head">Missing Data and Interpolation</h3>
	<p>
		Real recordings are rarely complete. Sensors drop out, subjects remove wearables, samples are
		lost, and removing outliers (above) deliberately leaves holes. These <a
			class="gloss"
			href="#gloss-missing-data">gaps</a
		>
		matter because many analyses assume an unbroken, regularly spaced series. The
		<a class="gloss" href="#gloss-fft">FFT</a>
		and the <a class="gloss" href="#gloss-chi-squared-periodogram">χ² periodogram</a> break down when
		samples are missing; a moving average over a gap silently averages the wrong span; and even methods
		that tolerate gaps lose statistical power as more data go missing.
	</p>

	<p>
		There are two broad responses. The first is to <strong>use methods that tolerate gaps</strong>
		rather than fill them: the <a class="gloss" href="#gloss-lomb-scargle">Lomb-Scargle</a>
		periodogram<sup class="cite"><a href="#ref-3">[3]</a></sup> and
		<a class="gloss" href="#gloss-cosinor">cosinor</a> regression both work directly on irregular or incomplete
		data, without inventing values. This is usually the safest choice.
	</p>

	<p>
		The second is <strong><a class="gloss" href="#gloss-interpolation">interpolation</a></strong>:
		estimating the missing values from the points around them so downstream tools receive a
		complete, evenly spaced series. The simplest scheme, <strong>linear</strong> interpolation, just draws
		a straight line between the two known points that bracket the gap:
	</p>
	<Formula tex={_tex5} />
	<p>
		<strong>Nearest-neighbour</strong> interpolation copies the closest known value (useful for
		categorical or state data), while a
		<strong>cubic <a class="gloss" href="#gloss-spline">spline</a></strong><sup class="cite"
			><a href="#ref-22">[22]</a></sup
		> threads a smooth curve through the points, giving a more natural shape across short gaps.
	</p>

	<p>
		The animation below widens the gap from a few hours to more than a day. For a short gap the
		straight-line estimate hugs the true rhythm and the error stays tiny; as the gap grows past the
		rhythm's own period the chord cuts straight across real peaks and troughs, and the largest error
		(marked in red) balloons. This is why interpolation is safe across small gaps but not large
		ones.
	</p>

	<div class="anim-anchor" id="anim-interpolation">
		<InterpolationAnim />
	</div>

	<p>
		<strong>Caution:</strong> interpolation invents data. Across a gap much shorter than the rhythm
		it is harmless, but filling a gap comparable to or longer than the period fabricates a rhythm
		that was never observed and biases spectra and amplitude estimates. As a rule, only interpolate
		across gaps that are short relative to the period of interest<sup class="cite"
			><a href="#ref-1">[1]</a></sup
		>; for longer gaps, prefer a gap-tolerant method and report the missing fraction.
	</p>

	<AnCiRBox
		title="Interpolating Missing Data in AnCiR"
		tip="Prefer gap-tolerant analyses (Lomb-Scargle periodogram, cosinor) for data with large gaps; use interpolation mainly to satisfy tools that need an evenly spaced series, such as the FFT."
	>
		<ol>
			<li>
				From the <strong>node palette</strong> (the <strong>+</strong> button, top-right), under
				<strong>Binning</strong>, choose <strong>Interpolate</strong>, and wire your
				<strong>time</strong>
				column into its <strong>x</strong> input and the column with gaps into its
				<strong>y</strong> input.
			</li>
			<li>
				Choose the <strong>Method</strong>: <strong>Linear</strong> (the safe default),
				<strong>Nearest</strong>
				(for state/categorical data), or <strong>Cubic spline</strong> (smoothest across short gaps).
			</li>
			<li>
				Set the <strong>Mode</strong>. The default <strong>Fill gaps (keep times)</strong> fills
				holes but keeps the original irregular timestamps. To get an <em>evenly spaced</em> series
				ready for an FFT or actogram, choose <strong>Resample (new grid)</strong> and set the
				<strong>Step</strong>.
			</li>
			<li>
				Compare the filled series against the raw data before relying on it, and note how much was
				interpolated.
			</li>
		</ol>
	</AnCiRBox>

	<h3 class="section-head" id="ch4-non-wear">Non-wear in Activity Records</h3>
	<p>
		An activity watch that is taken off (to shower, to charge, or forgotten on a table) keeps
		recording, and what it records is a run of zeros. Those zeros are not rest, but every
		rest-activity measure reads them as rest. Off-wrist time at night lowers L5 and pushes the
		relative amplitude (RA) up; off-wrist time in the day lowers M10 and pulls RA down; and either
		makes the affected days look unlike the others, which lowers interdaily stability (IS) and can
		change intradaily variability (IV) (<a class="gloss" href="#gloss-npcra">NPCRA</a>, Chapter 9).
		<a class="gloss" href="#gloss-non-wear">Non-wear</a> therefore has to be found and set to
		<a class="gloss" href="#gloss-missing-data">missing</a> before the analysis.
	</p>
	<p>
		There is no agreed way to do this: a recent review of actigraphy processing found "no documented
		consensus" on defining or accepting non-wear<sup class="cite"><a href="#ref-68">[68]</a></sup>.
		Count-based rules look for long runs of zero (or very low) activity. One widely cited rule
		treats 90 minutes of zero counts as non-wear, allowing up to 2 minutes of nonzero counts when 30
		minutes of zeros lie before or after them<sup class="cite"><a href="#ref-71">[71]</a></sup>. It
		was checked against a 24 h stay in a room calorimeter (49 adults and 76 young people), and it is
		one choice among several. Whatever rule you choose, the same review asks for four things: report
		the method and the signal it used, the wear-time criteria, and how the missing data were
		handled; exclude invalid periods rather than routinely imputing them; and use a sensitivity
		analysis to see whether the choice changes the result<sup class="cite"
			><a href="#ref-68">[68]</a></sup
		>.
	</p>
	<p>
		Non-wear is the case where interpolation (above) is the wrong tool: hours of invented activity
		are worse than hours of missing activity. Leave the gap, and decide in advance how much wear a
		day needs before it is used at all (a
		<a class="gloss" href="#gloss-valid-day">valid day</a>, for example a minimum number of hours
		worn).
	</p>

	<AnCiRBox
		title="Marking Non-wear in AnCiR"
		tip="Choose the rule before you look at the results, and report it. Re-run with two or three other minimum run lengths (for example 30, 60 and 90 min) and check that your conclusions hold."
	>
		<ol>
			<li>
				From the <strong>node palette</strong>, under <strong>Filtering</strong>, choose
				<strong>Mark Non-wear</strong>. Wire your <strong>time</strong> column into its
				<strong>x</strong> input and one or more activity columns into its <strong>y</strong> input.
			</li>
			<li>
				Set the rule. <strong>Low: at or below</strong> is the activity level that counts as no
				movement (0 for counts). <strong>Minimum run</strong> is how long, in minutes, a low stretch
				must last to be non-wear. <strong>Allow spikes up to</strong> lets short bursts above the
				threshold sit inside a run (0 allows none), and
				<strong>Low time each side of a spike</strong>
				asks for that many minutes of low values before and after each burst. Minutes are converted to
				samples using the epoch (the median sampling interval), so a 60 min run is 6 samples of 10-minute
				data. None of the starting values is a standard.
			</li>
			<li>
				Read the panel: how many hours were marked, in how many runs, and a table of hours of data,
				hours worn and percent worn per day. <strong>Day starts at</strong> sets where each day of that
				table begins (midnight by default, or noon, a set time or the first sample); days are counted
				exactly as the Nonparametric RA node counts them (Chapter 9, Non-Parametric Rest-Activity Metrics),
				so the two agree on which day an hour belongs to. A missing value or a gap in time breaks a run,
				existing missing values stay missing, and nothing is filled in.
			</li>
			<li>
				Wire the <strong>without non-wear</strong> output (and the original time column) into
				Nonparametric RA or any other analysis. Copy the <strong>method line</strong> into your Methods
				section: it states the rule, the epoch and how much was marked.
			</li>
		</ol>
		<DemoLink
			session="sessions/demos/demo-workflow-nonwear-actigraphy.json"
			label="Open the non-wear in actigraphy example in AnCiR"
		/>
	</AnCiRBox>

	<h3 class="section-head">Binning</h3>
	<p>
		High-resolution data are aggregated into coarser intervals. A bin width of τ/48 to τ/96 (15–30
		min for a 24-hour rhythm) is generally appropriate.
	</p>
	<Formula tex={_tex2} />
	<p>
		The mean is the default. Bin Data can instead take the median, minimum, maximum, standard
		deviation or count of the samples in each bin.
	</p>
	<p>
		Bin width is not only a noise/resolution trade-off. It sets the number of bins per cycle, k =
		τ/w, which in turn sets the <strong
			>degrees of freedom (k−1) of the <a class="gloss" href="#gloss-chi-squared-periodogram"
				>χ² periodogram</a
			></strong
		> and the height of its significance line (Chapter 6): the same recording binned at 1 h and at 15
		min yields different Q_P values and different thresholds. Coarser bins also reduce serial correlation,
		bringing the data closer to the independence the χ² test assumes. Always report the bin width alongside
		any periodogram result.
	</p>

	<p>
		The animation shows one simulated day of one-minute activity counts with the bin means drawn on
		top. Narrow bins remove the scatter between single minutes; wide bins start to flatten the
		activity bouts as well, which are about three hours apart here.
	</p>

	<div class="anim-anchor" id="anim-binning">
		<BinningAnim height="500px" />
	</div>

	<AnCiRBox title="Binning Data in AnCiR">
		<ol>
			<li>
				From the <strong>node palette</strong>, under <strong>Binning</strong>, choose
				<strong>Bin Data</strong>.
			</li>
			<li>
				Expand the node and pick your <strong>Time (x)</strong> column and one or more
				<strong>Values (y)</strong> columns. Several value columns can be binned in one step.
			</li>
			<li>
				Set the <strong>Bin size (h)</strong> (e.g., 1 h) and <strong>Bin start</strong> offset.
			</li>
			<li>
				Choose the <strong>Function</strong>: <strong>Mean</strong> (the default, for continuous
				measurements), <strong>Median</strong>, <strong>Min</strong>, <strong>Max</strong>,
				<strong>Std dev</strong>, or <strong>Count</strong>. Note that <strong>Count</strong> is the
				number of samples that fell in each bin; it ignores their values. There is no Sum: for a
				total per bin (wheel revolutions per hour, say) bin with <strong>Mean</strong> and multiply
				by the samples per bin, for example in a <strong>Formula Column</strong>.
			</li>
			<li>
				Tick <strong>Different step size</strong> and set a smaller <strong>Step size (h)</strong> for
				a sliding-window (overlapping) average.
			</li>
			<li>
				The node outputs new binned x and y columns to wire into plots or further processes. The
				binned x is each bin&rsquo;s <strong>centre</strong>, its start plus half the bin size,
				whether x is a time or a number; an actogram still draws each bin&rsquo;s bar from the
				bin&rsquo;s start to its end. The binned series starts at the start of its first bin, so
				&ldquo;hours since the first sample&rdquo; means the same for the binned series as for the
				raw one when the bins begin at the first sample.
			</li>
		</ol>
		<DemoLink
			session="sessions/demos/demo-tp-binneddata.json"
			label="Open the Bin Data example in AnCiR"
		/>
	</AnCiRBox>

	<h3 class="section-head">Joining Two Datasets on One Clock</h3>
	<p>
		Two recordings made with different loggers rarely share a clock or a sampling rate: a hive
		sensor every 15 min, a weather station every hour. AnCiR pairs columns by <strong
			>row position</strong
		> (a correlation or a scatterplot reads row i of one column against row i of the other), so two such
		columns side by side are silently misaligned: 3,960 hourly rows laid against 15 min rows end after
		41 days instead of 165. Put both on one time axis first, then bin them onto a common grid so each
		row is one interval of both series.
	</p>

	<AnCiRBox title="Joining Data in AnCiR">
		<ol>
			<li>
				From the <strong>node palette</strong>, under <strong>Transform</strong>, choose
				<strong>Join Data</strong>, and wire each dataset's time column and value columns into the
				node's <strong>time A</strong> / <strong>values A</strong> and <strong>time B</strong> /
				<strong>values B</strong> ports (or pick them under <strong>Dataset A</strong> and
				<strong>Dataset B</strong> in its settings).
			</li>
			<li>
				Every row of both datasets lands on one time column, sorted by time. Nothing is matched or
				merged: rows that share a time stay separate rows. Columns with the same name (case and
				spacing ignored) are taken as the same measurement and share one column; change that per
				column under <strong>Which column does each B column go into?</strong>, where
				<strong>Its own column</strong> keeps a B column apart.
			</li>
			<li>
				If the two loggers ran in different time zones, give each time column its zone (at import or
				in the column's Properties): the times then line up by themselves, across a daylight-saving
				change too. <strong>Shift B's clock by (h)</strong> is for a logger whose clock was simply
				off. Both time inputs must be real times, or both numbers counting from the same origin;
				with numbers the setting reads <strong>Shift B's x by (x units)</strong>. The joined time
				takes A's time zone, which the summary names; a shift set between columns in different zones
				is warned about, since the zones already account for the difference (see
				<a href="#time-zones">Time zones and daylight saving</a>).
			</li>
			<li>
				When A and B rarely share a time, the node offers <strong>+ Add Bin Data</strong>: one click
				adds a <strong>Bin Data</strong> node, wired to the joined time and every joined column, with
				the bin size set to the coarser of the two sampling intervals. It gives one row per interval with
				both series in it, and you can change its settings like any other Bin Data node.
			</li>
		</ol>
		<DemoLink
			session="sessions/demos/demo-tp-joindata.json"
			label="Open the Join Data example in AnCiR"
		/>
	</AnCiRBox>

	<p>
		Join Data also <strong>stacks</strong> results that are not on a time axis. Leave both time
		inputs unwired and it puts A's rows first, then B's rows, each in their original order, with no
		sorting and no time column. Same-named columns still share one column, and the
		<strong>Source</strong> column (on by default when stacking) says which dataset each row came
		from. For example, stack the per-animal Cosinor amplitudes of two groups, then wire the joined
		amplitude and Source into <strong>Compare groups (stats)</strong> (or a boxplot) to compare the groups.
		Wiring a time for only one dataset is refused: wire a time for both datasets, or for neither.
	</p>

	<p>
		Once two series share a clock, plotting one against the other often draws a loop (a hive lagging
		the air it sits in, for example). Colour the points by the hour of day to see which way the loop
		runs; see <a href="#colour-by">Colour by and Size by</a>.
	</p>

	<h3 class="section-head">Smoothing</h3>
	<p>
		Measurements always carry <strong>noise</strong>: fast, point-to-point jitter from the sensor
		and the environment that has nothing to do with the underlying biology.
		<a class="gloss" href="#gloss-smoothing">Smoothing</a>
		averages each point together with its neighbours so this jitter cancels out and the slower rhythm
		underneath becomes visible. It is the opposite end of the scale from
		<a href="#gloss-detrending" class="gloss">detrending</a>: detrending strips away a very slow
		drift, smoothing strips away very fast noise, and the rhythm you care about sits in between.
	</p>

	<p>
		The simplest smoother, the <strong>moving average</strong>, just replaces each point with the
		mean of a window of neighbouring points:
	</p>
	<Formula tex={_tex4} />
	<p>
		For example, smoothing <code>[50, 70, 60, 80, 55]</code> with a width-3 window gives the
		interior values <code>[(50+70+60)/3, (70+60+80)/3, (60+80+55)/3] = [60, 70, 65]</code>. The
		spikes are pulled towards their neighbours. A wider window removes more noise but also flattens
		real peaks, so there is always a trade-off between smoothness and fidelity.
	</p>

	<p>AnCiR offers four smoothers, from the crude to the sophisticated:</p>
	<MethodTable headers={methodHeaders} rows={methodRows.map((r) => r.cells)} />

	<p>
		<strong>Which to choose?</strong> Use a <strong>moving average</strong> for a quick look;
		<strong>Savitzky-Golay</strong><sup class="cite"><a href="#ref-19">[19]</a></sup> when peak
		height and shape matter (hormone pulses, sharp activity onsets); <strong>LOESS</strong><sup
			class="cite"><a href="#ref-21">[21]</a></sup
		>
		for irregularly sampled data; and <strong>Whittaker-Eilers</strong><sup class="cite"
			><a href="#ref-20">[20]</a></sup
		>
		as a robust default that tolerates gaps. For Whittaker-Eilers the key control is
		<strong>λ</strong>: larger λ gives a smoother curve. Values of 10–1000 span most cases; start
		around 100 and increase if noise remains or decrease if real structure is being flattened. As a
		rule of thumb, keep the effective window near 1–2 bin widths so the daily rhythm is preserved.
	</p>

	<p>
		<strong>Caution:</strong> smoothing is not free. Over-smoothing suppresses genuine short-period (ultradian)
		rhythms and reduces the apparent amplitude of the rhythm you are measuring. Always compare the smoothed
		trace against the raw data before trusting it, and never smooth more than the analysis requires.
	</p>

	<p>
		The cost can be calculated. A moving average of width w keeps a fraction sin(πw/τ)/(πw/τ) of the
		amplitude of a rhythm of period τ: a 3 h window keeps 97% of a 24 h rhythm, a 12 h window 64%,
		and a window as wide as the period removes it. Faster rhythms lose far more. A <strong
			>centred</strong
		>
		window leaves the timing alone; a
		<strong>trailing</strong> window (one that averages only past values) delays every feature by half
		its width. The animation fits a cosinor to the raw and the smoothed series so you can watch both numbers
		move.
	</p>

	<div class="anim-anchor" id="anim-smoothing">
		<SmoothingAnim height="640px" />
	</div>

	<AnCiRBox title="Smoothing Data in AnCiR">
		<ol>
			<li>
				From the <strong>node palette</strong>, under <strong>Smoothing</strong>, choose
				<strong>Smooth Data</strong>.
			</li>
			<li>
				Expand the node and select the <strong>Time (x)</strong> column and one or more
				<strong>Values (y)</strong> columns. Several value columns can be smoothed in one step.
			</li>
			<li>
				Choose a <strong>Type</strong> (moving average, LOESS, Savitzky-Golay, or Whittaker-Eilers)
				and set its parameters. <em>Whittaker-Eilers with Lambda = 100</em> works well for most circadian
				recordings.
			</li>
			<li>The node outputs smoothed x and y columns.</li>
			<li>Wire these smoothed columns into your Actogram or Periodogram.</li>
		</ol>
		<DemoLink
			session="sessions/demos/demo-tp-smootheddata.json"
			label="Open the Smooth Data example in AnCiR"
		/>
	</AnCiRBox>

	<h3 class="section-head">Removing Trend (Detrending)</h3>
	<p>
		Many biological recordings carry a slow, non-rhythmic <a class="gloss" href="#gloss-detrending"
			>drift</a
		> on top of the rhythm of interest: an animal steadily gaining weight, a sensor baseline wandering
		with room temperature, electrode impedance changing over days, or masking by spontaneous activity.
		This low-frequency component is usually a nuisance rather than the signal you want to characterise.
	</p>

	<p>
		A trend distorts the very analyses that follow. In <a class="gloss" href="#gloss-cosinor"
			>cosinor</a
		>
		fitting it biases the estimated <a class="gloss" href="#gloss-mesor">MESOR</a> and can inflate
		the apparent <a class="gloss" href="#gloss-amplitude">amplitude</a>, because part of the
		straight-line drift is absorbed into the fitted cosine. In spectral methods (<a
			class="gloss"
			href="#gloss-periodogram">periodograms</a
		>
		and the <a class="gloss" href="#gloss-fft">FFT</a>) a drift adds strong power at very low
		frequencies that can leak into the circadian band and produce spurious long-period peaks.
		Removing the trend first keeps these estimates honest; it is
		<strong>recommended before cosinor analysis and periodogram computation</strong> whenever a trend
		is visible.
	</p>

	<p>
		Detrending fits a smooth model of the baseline (most often a straight line by ordinary least
		squares) and subtracts it, leaving the <a class="gloss" href="#gloss-residual">residuals</a>:
		the rhythm centred on a flat baseline.<sup class="cite"><a href="#ref-1">[1]</a></sup>
	</p>

	<Formula tex={_tex3} />

	<p>
		The animation below removes a trend from a seven-day recording and reveals the residuals. Choose
		the shape of the trend (a straight line, a curve, or an exponential decay like a luciferase
		baseline as the substrate runs out) and the way to remove it (a polynomial, an exponential
		decay, or a moving average). The readout shows how much of the rhythm's amplitude survives and
		how much drift is left: a straight line leaves a curved trend behind, and a moving average
		narrower than the period takes part of the rhythm with it.
	</p>

	<div class="anim-anchor" id="anim-detrend">
		<DetrendAnim />
	</div>

	<p>
		Match the model to the drift. A <strong>linear</strong> fit handles steady drift and is the safe
		default; a low-degree <strong>polynomial</strong> follows gentle curvature;
		<strong>exponential</strong>
		or <strong>logarithmic</strong> models suit saturating baselines. A luciferase or fluorescence
		baseline that decays onto a floor above zero wants <strong>exponential + offset</strong>, c +
		a·e<sup>b·t</sup>, fitted by nonlinear least squares: the plain exponential assumes the baseline
		decays all the way to zero. Resist over-fitting: a high-degree polynomial can soak up genuine
		low-frequency rhythm along with the drift, flattening real biology. When in doubt, choose the
		simplest model that visibly removes the baseline, and always inspect the residuals before
		trusting them.
	</p>

	<AnCiRBox title="Detrending in AnCiR">
		<ol>
			<li>
				From the <strong>node palette</strong>, under <strong>Filtering</strong>, choose
				<strong>Remove Trend</strong>, and wire the column you want to detrend into it. In its
				settings pick the time column as the x axis; otherwise the trend is fitted against row
				number, which is only equivalent when the sampling is perfectly regular.
			</li>
			<li>
				Expand the node and choose the <strong>Model</strong>: <strong>Linear</strong> is sufficient
				for most recordings; <strong>Polynomial</strong> (with configurable degree),
				<strong>Exponential</strong>, and <strong>Logarithmic</strong> are available for more complex
				drifts.
			</li>
			<li>
				The output column holds the <a class="gloss" href="#gloss-residual">residuals</a> (original
				− fitted trend). The fitted <a class="gloss" href="#gloss-r-squared">R²</a> and
				<a class="gloss" href="#gloss-rmse">RMSE</a> are shown in the node. A row with no x value (or
				no value of its own) is left out of the fit and is blank in the output, so the column holds only
				detrended values.
			</li>
			<li>The original data is always preserved; delete the node to restore it.</li>
		</ol>
		<DemoLink
			session="sessions/demos/demo-process-removetrend.json"
			label="Open the Remove Trend example in AnCiR"
		/>
	</AnCiRBox>
	<ChapterExamples chapter="ch4" />
</ChapterSection>
