<script>
	import ChapterExamples from '$lib/components/ChapterExamples.svelte';
	import ChapterSection from '$lib/components/ChapterSection.svelte';
	import HistoricalContext from '$lib/components/HistoricalContext.svelte';
	import Formula from '$lib/components/Formula.svelte';
	import ParamTable from '$lib/components/ParamTable.svelte';
	import AnCiRBox from '$lib/components/AnCiRBox.svelte';
	import DemoLink from '$lib/components/DemoLink.svelte';
	import NoteBox from '$lib/components/NoteBox.svelte';
	import WarnBox from '$lib/components/WarnBox.svelte';

	const historyEntries = [
		{
			year: '1950s–60s',
			text: 'Franz Halberg (University of Minnesota) develops cosinor analysis as a principled way to estimate rhythm parameters from clinical and physiological data. Halberg had coined the term "circadian" in 1959.'
		},
		{
			year: '1967',
			text: 'Halberg formally describes the cosinor method<sup class="cite"><a href="#ref-5">[5]</a></sup>; it rapidly becomes the standard for quantifying circadian parameters in human studies.'
		},
		{
			year: '1970s–80s',
			text: 'The population-mean cosinor extension is developed, enabling group-level inference across multiple subjects.'
		},
		{
			year: 'Present',
			text: 'Cosinor analysis is implemented in cosinor2 (R), CircadiPy (Python), BioDare2 (web), and AnCiR, which also has a Population cosinor node.'
		}
	];

	const paramHeaders = ['Parameter', 'Meaning', 'Units'];
	const paramRows = [
		['MESOR (M)', 'Rhythm-adjusted mean: the midline of the fitted cosine', 'Same as y'],
		['Amplitude (A)', 'Half the peak-to-trough excursion of the rhythm', 'Same as y'],
		['Acrophase (φ)', 'Time of peak: clock time of day, or hours after the first sample', 'Hours'],
		['Period (τ)', 'Duration of one cycle, fixed or free to vary', 'Hours']
	];

	const ancirTip =
		'Best practice: detrend first (Remove Trend) if there is a slow baseline drift, and fit the cosinor to unsmoothed data. Do not smooth before fitting: a smoother shrinks the amplitude and makes the p-value too small. Binning (Bin Data) is fine; report the bin size.';
	const _tex1 = String.raw`y(t) = M + \beta\cos\!\left(\frac{2\pi t}{\tau}\right) + \gamma\sin\!\left(\frac{2\pi t}{\tau}\right) + \varepsilon(t)`;
	const _tex2 = String.raw`A = \sqrt{\beta^2 + \gamma^2}, \qquad \phi = \operatorname{atan2}(\gamma,\ \beta), \qquad t_{\text{peak}} = \frac{\phi\,\tau}{2\pi}`;
	// The zero-amplitude F test and the standard errors behind the confidence intervals, as
	// fitCosinorFixed computes them (src/lib/utils/cosinor.js).
	const _texF = String.raw`F = \frac{(SS_{\text{total}} - SS_{\text{resid}})\,/\,2h}{SS_{\text{resid}}\,/\,(N - 2h - 1)} \;\sim\; F(2h,\ N - 2h - 1)`;
	const _texSE = String.raw`SE(A)^2 = \frac{\beta^2 v_{\beta} + \gamma^2 v_{\gamma} + 2\beta\gamma\, c_{\beta\gamma}}{A^2}, \qquad SE(\phi)^2 = \frac{\gamma^2 v_{\beta} + \beta^2 v_{\gamma} - 2\beta\gamma\, c_{\beta\gamma}}{A^4}`;
	// Population-mean cosinor, as populationCosinor computes it
	// (src/lib/utils/populationCosinor.js; equation numbers are those of reference 6).
	const _texPop1 = String.raw`\beta_i = A_i\cos\phi_i, \qquad \gamma_i = A_i\sin\phi_i, \qquad \phi_i = \frac{2\pi\, t_{\text{peak},i}}{\tau}`;
	const _texPop2 = String.raw`M^* = \frac{1}{k}\sum_i M_i, \qquad \beta^* = \frac{1}{k}\sum_i \beta_i, \qquad \gamma^* = \frac{1}{k}\sum_i \gamma_i`;
	const _texPop2b = String.raw`A^* = \sqrt{\beta^{*2} + \gamma^{*2}}, \qquad \phi^* = \operatorname{atan2}(\gamma^*,\ \beta^*)`;
	const _texPop3 = String.raw`F = \frac{k(k-2)}{2(k-1)} \cdot \frac{1}{1-r^2} \left[ \frac{\beta^{*2}}{s_\beta^2} - 2r\,\frac{\beta^*\gamma^*}{s_\beta s_\gamma} + \frac{\gamma^{*2}}{s_\gamma^2} \right] \;\sim\; F(2,\ k-2)`;
	const _texPop4 = String.raw`M^* \pm t_{1-\alpha/2}(k-1)\,\frac{s_M}{\sqrt{k}}`;
	const _texPop5 = String.raw`\frac{(\beta-\beta^*)^2}{s_\beta^2} - 2r\,\frac{(\beta-\beta^*)(\gamma-\gamma^*)}{s_\beta s_\gamma} + \frac{(\gamma-\gamma^*)^2}{s_\gamma^2} \;\le\; \frac{2(1-r^2)(k-1)}{k(k-2)}\,F_{1-\alpha}(2,\ k-2)`;
</script>

<ChapterSection id="ch7" num="Chapter 7" title="Cosinor Analysis">
	<HistoricalContext entries={historyEntries} />

	<p class="chapter-intro">
		<a class="gloss" href="#gloss-cosinor">Cosinor</a> analysis is a regression-based method for
		characterising rhythms. Unlike periodograms, which detect <em>whether</em> a rhythm exists,
		cosinor analysis <strong>estimates rhythm parameters</strong>:
		<a class="gloss" href="#gloss-mesor">MESOR</a>,
		<a class="gloss" href="#gloss-amplitude">amplitude</a>, and
		<a class="gloss" href="#gloss-acrophase">acrophase</a>, each with
		<a class="gloss" href="#gloss-confidence-interval">confidence intervals</a>, enabling formal
		comparison between groups or conditions.
	</p>

	<h3 class="section-head">The Cosinor Model</h3>
	<p>
		A rhythm is modelled as a cosine riding on a constant level, M + A·cos(2πt/τ − φ), the same form
		as in <a href="#ch3">Chapter 3</a>. Written this way the curve peaks when 2πt/τ = φ, so φ is the
		time of the peak expressed as an angle. That form is not linear in A and φ, but substituting β =
		A·cos(φ) and γ = A·sin(φ) turns it into one that is:
	</p>

	<Formula tex={_tex1} />

	<p>
		This is linear in β and γ and is fitted by ordinary least squares. The rhythm parameters are
		recovered as:
	</p>

	<Formula tex={_tex2} />

	<p>
		The <strong>two-argument</strong> arctangent (<code>atan2</code>) is essential: plain
		<code>arctan</code>
		cannot separate φ from φ + π and would place the
		<a class="gloss" href="#gloss-acrophase">acrophase</a>
		at the trough for half of all datasets. The peak is at t<sub>peak</sub> = φ·τ/2π (mod τ).
		<strong>AnCiR reports every acrophase as this time of peak</strong>, wrapped into [0, τ), and
		this handbook uses the same convention throughout. The classical cosinor literature<sup
			class="cite"><a href="#ref-6">[6]</a></sup
		>
		writes the model as A·cos(2πt/τ + φ) instead and reports that φ in
		<strong>negative degrees</strong> from a stated reference time (0°), with 360° = one period. It
		is the same peak with the opposite sign: a classical acrophase of −90° on a 24 h period is a
		peak 6 h after the reference time. The node's <strong>Phase reference</strong> says what hour 0
		is, and every label names it. A new node whose x is a time column uses
		<strong>Clock time of day</strong>: hours after local midnight in the x column's own time zone
		(the zone set for that column at import or in its Properties; a column with no zone reads its
		times as written), shown as a clock reading beside the decimal hours, for example 16:38 (16.63
		h). <strong>Since first sample</strong> gives hours after the first sample of a time column
		(after x = 0 for a numeric x, where it is the only choice), which is a time of day only when the
		record starts at midnight. A session saved before clock time became the default for new nodes
		keeps the reference it was saved with. If the record crosses a daylight-saving change, the first
		sample's offset is used for the whole record and the node says so; Moving Analysis gives each
		window the offset in force at its centre. The Cosinor node's
		<code>acrophase</code>
		port, its panel, its stats table and Fit waveform model give the same number, and the confidence interval
		is centred on it; Moving Analysis reports each window's peak on the same frame (folded onto the fixed
		period, or onto 24 h for a free period). With more than one harmonic the
		<code>acrophase</code> port is the time of the fitted curve's overall peak (the orthophase) and
		<code>acrophase_h1</code> is harmonic 1's. Whichever convention you report,
		<strong>always state the reference time</strong>, and note that when τ ≠ 24 h the acrophase
		drifts in clock time across the record.
	</p>
	<p id="ch7-phase-angle">
		The Cosinor node also reports a <strong>phase angle</strong> (the
		<code>phase_angle</code> port): the peak time minus the node's
		<strong>Reference time</strong>, folded to within half a period, positive when the peak comes
		after the reference. The reference is read in the same frame as the acrophase, so its meaning
		follows <strong>Phase reference</strong>. On <strong>Clock time of day</strong> it is a clock
		time: 7 means 07:00, for example lights-on, and the phase angle is the peak's distance from
		lights-on (the phase angle of entrainment). On <strong>Since first sample</strong> it is hours
		from the start of the record. A worked example: a record that starts at 06:00 and peaks 6 h in
		has its acrophase at 12:00. With a reference of 0, the phase angle is
		<strong>12 h in clock time</strong> (measured from midnight) and
		<strong>6 h since first sample</strong> (measured from the 06:00 start). With lights-on at 07:00,
		set the reference to 7 in clock time and the phase angle is 5 h. The hint under the Reference time
		box says which reading is in use.
	</p>

	<ParamTable headers={paramHeaders} rows={paramRows} />

	<h3 class="section-head">Fixed-Period vs. Free-Parameter Mode</h3>
	<p>
		When the period is known (e.g., studying a circadian rhythm in LD conditions), <strong
			>fixed-period (Halberg) cosinor</strong
		>
		is preferred. It gives more robust parameter estimates with confidence intervals and an
		<a class="gloss" href="#gloss-f-test">F-test</a>
		for rhythm significance. When the period is unknown, <strong>free-parameter</strong> mode fits the
		period alongside amplitude and phase.
	</p>
	<p>
		For fixed τ the model is linear in (M, β, γ) and the test of rhythmicity is the joint hypothesis
		H₀: β = γ = 0, an F-test with <strong>2 and N − 3 degrees of freedom</strong> for a single
		harmonic (2h and N − 2h − 1 with h harmonics, every harmonic's pair of coefficients tested
		together). This assumes
		<strong>independent residuals</strong>. Circadian recordings are strongly autocorrelated, so
		p-values are optimistic and confidence intervals too narrow unless the data are binned coarsely
		enough to decorrelate, or an autocorrelation-aware model is used (Chapter 11). In free-period
		mode τ is estimated too, the model is <em>no longer linear</em>, and OLS/F-test theory does not
		apply; AnCiR reports no F-test p-value and no confidence intervals for a free-period fit, and
		says so.
	</p>
	<p>
		The F statistic compares the variation the cosine explains with the variation it leaves behind.
		SS<sub>total</sub> is the sum of squared deviations of y from its mean, SS<sub>resid</sub> the
		sum of squared residuals of the fit, N the number of points and h the number of harmonics<sup
			class="cite"><a href="#ref-6">[6]</a></sup
		>:
	</p>
	<Formula tex={_texF} />
	<p>
		The <strong>confidence intervals</strong> are estimate ± t × SE, with t the 1 − α/2 quantile of
		Student's t on N − 2h − 1 degrees of freedom. The standard error of the MESOR comes straight
		from the least-squares fit. Those of the amplitude and the acrophase are first-order
		(delta-method) approximations from the variances v<sub>β</sub>, v<sub>γ</sub> and covariance c<sub
			>βγ</sub
		> of the two coefficients; SE(φ) is in radians and is multiplied by τ/2π to give hours:
	</p>
	<Formula tex={_texSE} />
	<p>
		Two details of AnCiR's intervals. The lower amplitude limit is never drawn below zero. And the
		acrophase interval is left blank (shown as a dash, with the reason) when the rhythm is not
		significant at the chosen α, or when the interval would be a whole period wide: with no
		detectable rhythm there is no peak time to put limits on<sup class="cite"
			><a href="#ref-6">[6]</a><a href="#ref-8">[8]</a></sup
		>. These are not the classical cosinor's limits, which are read from a confidence ellipse and
		are wider (the Population cosinor below uses the ellipse).
	</p>
	<WarnBox title="A period chosen from the data is not a period known in advance">
		<p>
			The F-test asks whether there is a rhythm <em>at the period you gave it</em>. If that period
			was fixed before you saw the data (24 h under a light-dark cycle), the p-value means what it
			says, subject to the independence caveat above. If you first searched the same record for its
			best period (the periodogram peak, or a free-period fit) and then tested a cosinor at that
			period, the test is no longer fair: the period was picked <em>because</em> it fits best, and
			the F-test's p is not corrected for the search. Use that cosinor to
			<strong>describe</strong> the rhythm (MESOR, amplitude, acrophase), and take the evidence that
			a rhythm <strong>exists</strong> from a test that allows for the search: the periodogram's
			family-wise p, which is corrected for the periods tested, or the
			<strong>Surrogate Test</strong> node (<a href="#ch6">Chapter 6</a>).
		</p>
	</WarnBox>
	<p>
		The Cosinor node also checks what was wired into it. It refuses text columns, warns when a time
		column is wired to y (the clock times would be analysed as if they were measurements), warns
		when a fixed-period record is too short or too sparsely sampled for the model, and, for a free
		period, warns when the record holds fewer than 3 cycles of the fitted period (read the period as
		indicative only) or fewer than 7 (approximate). The basis of the 3 and 7 is given in
		<a href="#ch6-short-records">Chapter 6</a>.
	</p>
	<p>
		A free period also needs a <strong>search range</strong>. Left unbounded, the optimiser can
		lower the residual sum of squares by stretching one cosine across a trend or a non-sinusoidal
		waveform instead of fitting the rhythm; on real activity records this produced "periods" of
		hundreds to thousands of hours. AnCiR therefore fits the free period inside
		<strong>Min period</strong>
		to <strong>Max period</strong>, starts it from the strongest peaks of a least-squares
		periodogram inside that range, and shows a warning on the node if the fitted period ends on
		either limit or the optimiser does not converge. The range is in the units of x: a new node on a
		time column starts at 1 to 30 h (a session saved without a range keeps the earlier 1 to 48 h).
		For a plain number column (an x in days, say) a new node starts from twice the sampling interval
		(the shortest period the sampling can resolve) to the length of the record, and every period and
		phase on the node reads "x units". A period on a limit means one of two things, and the warning
		says which. If the fit is good (R² of at least 0.4) and the record holds at least two and a half
		cycles of the fitted period, the data have a rhythm whose period the limit may be holding: widen
		the range to confirm it. Otherwise the data have no clear rhythm inside the range (a trend, red
		noise or a cycle far outside the range is pulling the fit), and the period on the limit is not
		an estimate. Inside the range the fit is the best single cosine, which on a short, noisy record
		can still be a noise peak; narrow the range around the period you expect when you have one.
	</p>
	<p>
		With <strong>N cosine curves</strong> above 1, periodogram peaks are not enough to start from: a weaker
		component whose period is close to a stronger one (closer than the record can resolve, roughly one
		cycle of difference over the whole record) has no peak of its own. A 14-day record of a 24 h rhythm
		plus a 24.8 h rhythm at one fifth the amplitude is an example; started from peaks alone the fit usually
		returned 24 h plus a spurious period near 21 h. AnCiR therefore also screens every pair of periods
		on a fine grid across the range (each pair's fit with the periods held fixed is a quick linear least-squares
		fit), refines the best few separate pairs, adds any further components one at a time to the best pair,
		and keeps whichever start ends with the lowest residual sum of squares. The search uses no random
		numbers, so the same data always give the same fit, in the app and in the exported Python and R scripts.
		On long records with a wide range the grid is capped at 600 periods, which can be coarser than the
		record's resolution; narrow the range around the components you expect to resolve a close pair there.
	</p>

	<h3 class="section-head" id="ch7-population">Population-Mean Cosinor</h3>
	<p>
		A single cosinor describes one record. When each of several individuals has been measured over
		time, there is a second question: does the <em>population</em> these individuals were drawn from
		have a rhythm at this period, and what are its MESOR, amplitude and acrophase? The
		<a class="gloss" href="#gloss-population-cosinor">population-mean cosinor</a><sup class="cite"
			><a href="#ref-6">[6]</a><a href="#ref-7">[7]</a><a href="#ref-8">[8]</a></sup
		> answers it.
	</p>
	<WarnBox title="Fit each individual, then combine. Do not pool.">
		<p>
			It is tempting to put every individual's readings into one column and fit one cosinor. The
			shape of that fit is not wrong, but its confidence is: readings from the same individual are
			not independent subjects, so the pooled fit counts each reading as if it were a new
			individual. Twelve animals sampled every minute for a day are a sample of 12, not of 17,280.
			The intervals come out far too narrow and the p-value far too small (pseudoreplication<sup
				class="cite"><a href="#ref-66">[66]</a></sup
			>). The population-mean cosinor keeps the <strong>individual as the unit</strong>: it fits
			each individual first and then combines the fitted parameters, so the differences between
			individuals land in the confidence intervals, where they belong.
		</p>
	</WarnBox>
	<p><strong>The steps.</strong></p>
	<ol>
		<li>
			Fit a single cosinor to each of the k individuals <strong>at the same fixed period</strong>
			τ. This gives each individual a MESOR M<sub>i</sub>, an amplitude A<sub>i</sub> and an acrophase.
		</li>
		<li>
			Turn each individual's amplitude and acrophase into a vector (an arrow of length A<sub>i</sub> pointing
			at its peak time on the clock):
		</li>
	</ol>
	<Formula tex={_texPop1} />
	<ol start="3">
		<li>
			Average the MESORs, and average the vectors. The population amplitude A* is the length of the
			mean vector and the population acrophase is its direction (Eq. 20 of Cornélissen<sup
				class="cite"><a href="#ref-6">[6]</a></sup
			>):
		</li>
	</ol>
	<Formula tex={_texPop2} />
	<Formula tex={_texPop2b} />
	<p>
		Because arrows that point in different directions partly cancel, A* is
		<strong>smaller than the average individual amplitude</strong> unless everyone peaks at the same time.
		That is not a fault: it is the amplitude of the population's average curve.
	</p>
	<ol start="4">
		<li>
			Test the population amplitude against zero. With s<sub>β</sub> and s<sub>γ</sub> the standard
			deviations of the individual β<sub>i</sub> and γ<sub>i</sub> (divisor k − 1) and r their
			correlation, the statistic is an F on <strong>2 and k − 2 degrees of freedom</strong>
			(Eq. 24 of Cornélissen<sup class="cite"><a href="#ref-6">[6]</a></sup>; it is Hotelling's
			one-sample T² test for two variables):
		</li>
	</ol>
	<Formula tex={_texPop3} />
	<ol start="5">
		<li>
			The MESOR gets an ordinary t interval on k − 1 degrees of freedom, with s<sub>M</sub> the standard
			deviation of the individual MESORs (Eq. 22):
		</li>
	</ol>
	<Formula tex={_texPop4} />
	<ol start="6">
		<li>
			The amplitude and the acrophase are estimated as a pair, so their uncertainty is a region, not
			two separate ranges: the joint 1 − α <strong>confidence ellipse</strong> of the mean vector, all
			the points (β, γ) that satisfy (Eq. 23):
		</li>
	</ol>
	<Formula tex={_texPop5} />
	<p>
		The limits are read from that ellipse, as Cornélissen describes<sup class="cite"
			><a href="#ref-6">[6]</a></sup
		>. The <strong>amplitude limits</strong> are the distances from zero (the pole, the centre of
		the clock face) to the nearest and the farthest point of the ellipse. The
		<strong>acrophase limits</strong> are the directions of the two straight lines from the pole
		that just touch the ellipse. Both are <em>conservative</em>: the region they mark out is larger
		than the ellipse, so they err on the wide side. AnCiR finds the two touching lines from a closed
		formula and the nearest and farthest points numerically; the working is written out in the
		source file <code>src/lib/utils/populationCosinor.js</code>.
	</p>
	<p>
		<strong>Joint or separate limits.</strong> The node's
		<strong>Amplitude and acrophase limits</strong> setting chooses between two published kinds.
		<em>Joint</em> (the default) is the one just described: limits drawn to the joint ellipse of Eq.
		23, which Cornélissen<sup class="cite"><a href="#ref-6">[6]</a></sup> calls conservative.
		<em>Separate</em> gives one-at-a-time limits for the amplitude and for the acrophase, the closer
		limits Cornélissen refers to Bingham et al.<sup class="cite"><a href="#ref-8">[8]</a></sup>
		for, and the ones the R package cosinor2 reports: the amplitude is A* ± t<sub>1−α/2</sub>(k − 1)
		times the standard error of the mean vector along its own direction, and the acrophase limits
		are the tangents from the pole to a smaller ellipse, with t²<sub>1−α/2</sub>(k − 1)/k in place
		of the right-hand side of Eq. 23 (before the 1 − r² factor). In a simulation run for AnCiR (k =
		6, 10 and 30; 100,000 samples per setting; individuals drawn from a bivariate normal; nominal
		95%), the joint limits covered the true amplitude in 98.1 to 99.4% of samples and the true
		acrophase in 98.6 to 99.2%, never below 95%. The separate acrophase limits covered 94.9 to 95.1%
		once the rhythm was clear, and the separate amplitude limits 93.1 to 98.1%, close to 95% only
		for a strong rhythm. For a clear rhythm the joint amplitude interval was 1.3 to 1.6 times as
		wide. So the joint limits are the safe choice; the separate ones are narrower and match
		cosinor2, with approximate amplitude limits. AnCiR departs from cosinor2 in two ways, so that
		the limits never contradict the test. When the F test is not significant it gives no acrophase
		limits and a lower amplitude limit of 0 (cosinor2 reports acrophase limits and a lower limit
		that can be above zero, which would exclude the zero amplitude the test could not rule out). And
		it shows a lower amplitude limit below zero as 0 (an amplitude cannot be negative, so the
		interval keeps every value it covered).
	</p>
	<p>
		<strong>Why the limits are sometimes blank.</strong> If the ellipse covers the pole, zero amplitude
		is inside the confidence region. Then there is no nearest point to measure a lower amplitude limit
		to, and every direction from the pole passes through the ellipse, so no direction can be ruled out
		and there are no acrophase limits. This happens exactly when the F test is not significant at the
		chosen α. AnCiR then leaves the lower amplitude limit and both acrophase limits blank and says why;
		the upper amplitude limit (the farthest point) is still given.
	</p>
	<p>
		<strong>What it assumes.</strong> The individuals are a random sample of the population you want
		to talk about<sup class="cite"><a href="#ref-6">[6]</a></sup>; every individual was fitted at
		the same period; and at least 3 individuals (the test has k − 2 denominator degrees of freedom).
		The test uses only the variation <em>between</em> individuals. How well each individual's own cosinor
		fitted does not enter it, and each individual counts equally whatever the length of its record. With
		few individuals the test has little power, so a non-significant result is not evidence that there
		is no rhythm.
	</p>

	<AnCiRBox title="Population cosinor in AnCiR">
		<ol>
			<li>
				Add one <strong>Cosinor</strong> node (Fitting). Wire the time column into
				<strong>x</strong> and <strong>every individual's column</strong> into <strong>y</strong>.
				Tick <strong>Use fixed period</strong>, enter the period, and leave
				<strong>N harmonics</strong> at 1. Its <strong>mesor</strong>,
				<strong>amplitude</strong>, <strong>acrophase</strong> and <strong>period</strong> output ports
				now each hold one value per individual.
			</li>
			<li>
				Add a <strong>Population cosinor</strong> node (Analysis) and wire those four ports into its
				<strong>mesor</strong>, <strong>amplitude</strong>, <strong>acrophase</strong> and
				<strong>period</strong> inputs. Amplitude and acrophase are required. Without a MESOR column
				no population MESOR is reported. With the period wired, the node checks that every
				individual was fitted at the same period; without it, set <strong>Period (h)</strong> in the panel.
			</li>
			<li>
				Check <strong>Acrophase unit</strong> (Hours, Radians or Degrees; a new node reads it from
				what is wired) and set <strong>Alpha</strong> (0.05 gives 95% limits). Leave
				<strong>Amplitude and acrophase limits</strong> at Joint (conservative), or choose Separate (narrower)
				for the Bingham et al. limits described above, the ones cosinor2 reports; every label then says
				which kind is shown.
			</li>
			<li>
				Read the result: the number of individuals k, the population MESOR, amplitude and acrophase
				with their limits, and the zero-amplitude test F(2, k − 2) with its p-value. Every number is
				also an output port holding one value for the node, and
				<strong>Open full table</strong> and <strong>Download CSV</strong> give the whole result. The
				acrophase comes back in the unit and reference it went in (clock time of day or hours since the
				first sample, whichever the Cosinor node reports).
			</li>
		</ol>
		<p>
			Nothing is refitted: the node works only from the per-individual results, so any columns with
			one row per individual will do (values typed into <strong>Enter Data</strong>, for example,
			from a published table).
		</p>
		<p><strong>The node's warnings.</strong> It tells you when:</p>
		<ul>
			<li>
				fewer than 3 individuals have every wired value present (nothing is computed and every port
				is blank);
			</li>
			<li>an individual was left out because one of its values is missing (with the count);</li>
			<li>
				the individuals were fitted at different periods (more than 0.1% apart), or the Cosinor node
				the acrophases come from fits a free period, or its fixed period is not the period set here:
				the method assumes one common period, so the results are then not valid;
			</li>
			<li>the acrophase values do not look like the unit chosen;</li>
			<li>
				the confidence region includes zero amplitude, so there is no lower amplitude limit and no
				acrophase limit (with separate limits: the test is not significant, so there are no
				acrophase limits and the lower amplitude limit is shown as 0);
			</li>
			<li>the separate amplitude interval reaches below zero, so its lower limit is shown as 0;</li>
			<li>
				every individual vector lies on one line (every acrophase identical, say), so the test
				cannot be computed;
			</li>
			<li>
				there are fewer than 6 individuals, so the test has little power and the limits are wide.
			</li>
		</ul>
		<DemoLink
			session="sessions/demos/demo-tp-populationcosinor.json"
			label="Open the Population cosinor example in AnCiR"
		/>
	</AnCiRBox>

	<NoteBox title="Worked example: the Population cosinor example session">
		<p>
			The example holds ten simulated individuals, each a noisy 24 h rhythm sampled hourly for four
			days, with its own MESOR, amplitude and peak time. One Cosinor node fits all ten at a fixed 24
			h. The ten fitted amplitudes run from 2.02 to 3.85 (mean 2.95) and the ten peak times from
			12.8 to 15.9 h. (The x column here is a plain count of hours, so the peak times are hours
			after hour 0.)
		</p>
		<p>
			The Population cosinor node, wired to those results, reports k = 10; MESOR 10.21 (95% CI 9.49
			to 10.93); amplitude 2.85 (95% joint CI 2.27 to 3.44); acrophase 14.36 h (95% joint CI 13.37
			to 15.42); zero-amplitude test F(2, 8) = 108.5, p = 1.6 × 10<sup>−6</sup>. The population
			amplitude (2.85) is a little below the mean individual amplitude (2.95) because the ten
			individuals do not peak at quite the same time. A sentence for a report: "The population-mean
			cosinor (k = 10, period 24 h) showed a rhythm (F(2, 8) = 108.5, p &lt; 0.001) with MESOR 10.2
			(95% CI 9.5 to 10.9), amplitude 2.85 (2.27 to 3.44) and acrophase 14.4 h (13.4 to 15.4)." With
			the separate limits the amplitude is 2.85 (95% separate CI 2.44 to 3.27) and the acrophase
			14.36 h (13.65 to 15.11), the same as cosinor2 gives for these ten individuals; MESOR and the
			test do not change.
		</p>
	</NoteBox>

	<NoteBox title="What the Population cosinor node does not do">
		<ul>
			<li>
				<strong>Compare two populations.</strong> Bingham et al.<sup class="cite"
					><a href="#ref-8">[8]</a></sup
				>
				give tests for whether two populations differ in MESOR, amplitude or acrophase; AnCiR does not
				implement them. To compare groups, compare the per-individual values instead: amplitudes or MESORs
				with <strong>Compare groups (stats)</strong>, acrophases with the Watson-Williams test in
				the <strong>Rayleigh test</strong> node (<a href="#ch12">Chapter 12</a>).
			</li>
			<li>
				<strong>Fit a mixed model.</strong> A mixed-effects cosinor treats the individual as a
				random effect and can include covariates and unequal records; it is not available in AnCiR (<a
					href="#ch11">Chapter 11</a
				>).
			</li>
			<li>
				<strong>Weight individuals.</strong> The population estimates are plain averages, so an individual
				with a short or noisy record counts as much as one with a long clean record.
			</li>
			<li>
				<strong>Estimate the period, or handle several harmonics.</strong> It takes one amplitude and
				one acrophase per individual, at one period you supply.
			</li>
		</ul>
	</NoteBox>

	<AnCiRBox title="Cosinor Analysis in AnCiR" tip={ancirTip}>
		<ol>
			<li>
				Open the <strong>node palette</strong> (the <strong>+</strong> button, top-right) and, under
				<strong>Fitting</strong>, choose <strong>Cosinor</strong>.
			</li>
			<li>
				Expand the node and choose your <strong>Time (x)</strong> column and one or more
				<strong>Values (y)</strong> columns. Several value columns are fitted independently in one step.
			</li>
			<li>
				Choose the mode:
				<ul>
					<li>
						<strong>Use fixed period</strong> (Halberg cosinor; a new node with a time column as x
						starts here, at 24 h): enter the
						<strong>Period (h)</strong>
						(use 24 h, or your estimated τ from the periodogram; see the warning above about testing at
						a period chosen from the same data) and the
						<strong>N harmonics</strong>
						(<a class="gloss" href="#gloss-harmonic">harmonics</a>; start with 1). Choose the
						<strong>CI level</strong>
						(the dropdown offers 95% / 99%). This gives MESOR, amplitude, acrophase ± CI, and an F-test
						<a class="gloss" href="#gloss-p-value">p-value</a>. AnCiR can also run an optional
						<strong>permutation test</strong>, which does not assume normal residuals. It does
						assume <strong>exchangeable</strong> observations (under no rhythm, any reordering of
						the values is equally likely), and autocorrelated recordings break that: on red noise
						with no rhythm, shuffling single values gives p &lt; 0.05 about a third of the time, no
						better than the F-test. The Cosinor, Fit waveform model, Rectangular Wave and Double
						Logistic nodes can permute one-period blocks instead (Permute: one-period blocks), which
						keeps the autocorrelation (in simulation its false-positive rate stayed at or below
						about 5% on the same red noise); otherwise test the rhythm with the
						<strong>Surrogate Test</strong> node using block or AR(1) surrogates.
					</li>
					<li>
						<strong>Free period:</strong> untick <strong>Use fixed period</strong> (a new node on a
						number x starts unticked) and set
						<strong>N cosine curves</strong>
						= 1 to fit a single sinusoid with optimised period and phase. N &gt; 1 fits multiple overlapping
						cosines. <strong>Min period</strong> and <strong>Max period</strong> (1 to 30 h for a new
						node on a time x; for a number x, twice the sampling interval to the record length, in x units)
						bound the search; widen them for ultradian or infradian rhythms.
					</li>
				</ul>
			</li>
			<li>
				For a smooth overlay, tick <strong>Specify output x values</strong> and choose
				<strong>Sequence</strong>: the fitted curve is evaluated every <strong>Step</strong> (in
				hours for a time x, in x units otherwise) from the smallest to the largest x. Left empty,
				the step is automatic: the span divided by 500, rounded to a 1, 2 or 5 number (0.1 h for two
				days of hourly data). The largest x is included when it falls on the grid; otherwise the
				sequence stops at the last step before it. Choose <strong>Column</strong> instead to evaluate
				the curve at the values of a column you already have (a Sequence Column, say). The same option
				is on the Rectangular Wave, Double Logistic, Fit waveform model and Fit trend nodes.
			</li>
			<li>
				The node outputs fitted columns plus a results table; read off <strong>MESOR</strong>,
				<strong>amplitude</strong>, <strong>acrophase</strong>, <strong>R²</strong>, and
				<strong>p-value</strong>.
			</li>
			<li>
				<strong>Overlay the fit:</strong> add a <strong>Scatterplot</strong> from the palette, wire the
				raw data as one series (points) and the fitted columns as a second series (line).
			</li>
			<li>
				Every scalar result (period, MESOR, amplitude, acrophase, R², p-value) is also an
				<strong>output port</strong> on the node, one value per y column: wire it straight into
				<strong>Describe Data</strong>, a <strong>Rayleigh test</strong> or a
				<strong>Formula Column</strong>. Each of those numbers is also a
				<strong>stored value</strong>
				already: AnCiR registers it as the fit runs, under a default name such as
				<code>cosinor_amplitude_activity</code>. To use one inside a formula, type <code>#</code> in
				a
				<strong>Formula Column</strong> and pick it from the list. The pencil icon beside a value renames
				it (formulas that use it follow the new name). A stored value belongs to its node: it stays live
				while the node is in the session (collapsed or not) and goes when you delete the node.
			</li>
		</ol>
		<DemoLink
			session="sessions/demos/demo-tp-cosinor.json"
			label="Open the Cosinor example in AnCiR"
		/>
	</AnCiRBox>

	<h3 class="section-head">Beyond the Cosine: Non-Sinusoidal Fits</h3>
	<p>
		A cosine is the right model only when the waveform is roughly sinusoidal. Many activity rhythms
		are not: they switch sharply between active and rest, or rise and fall on different timescales.
		A single cosine then <strong>underestimates the amplitude</strong> and can misplace the peak.
		AnCiR's <strong>Fitting</strong> family offers shape-matched alternatives, all fitted by nonlinear
		least squares and sharing the same permutation significance test, so you can compare their fits on
		the same series.
	</p>
	<AnCiRBox title="Other fitting models in AnCiR">
		<ul>
			<li>
				<strong>Harmonic cosinor</strong>: set <strong>N harmonics</strong> &gt; 1 on the
				<strong>Cosinor</strong> node to bend the sinusoid toward the true shape while keeping cosinor's
				interpretable parameters.
			</li>
			<li>
				<strong>Rectangular Wave</strong> (Fitting): a smooth on/off square wave (a
				hyperbolic-tangent, <code>tanh</code>, approximation) for near-binary active/rest rhythms.
				Its <strong>duty cycle</strong> parameter reports the fraction of each cycle spent active; a sharpness
				parameter controls how square the corners are.
			</li>
			<li>
				<strong>Double Logistic</strong> (Fitting): two back-to-back sigmoids modelling a smooth
				rise to a plateau and a return, giving <em>separate</em> transition times and steepnesses for
				the onset and the offset. Standard in land-surface phenology, and a good fit when circadian on/off
				transitions are gradual and possibly asymmetric.
			</li>
			<li>
				<strong>Fit waveform model</strong> (Fitting): the umbrella node: switch between cosinor, rectangular-wave
				and double-logistic on the same series without rewiring, with a common set of controls.
			</li>
		</ul>
		<p>
			Match the model to the biology: cosinor for smooth, near-sinusoidal rhythms; rectangular wave
			for crisp on/off patterns; double-logistic when onset and offset are gradual. For a summary
			that assumes <em>no</em> functional form at all, use the nonparametric rest-activity measures
			or the average-day profile (<a href="#ch9">Chapter 9</a>).
		</p>
	</AnCiRBox>
	<ChapterExamples chapter="ch7" />
</ChapterSection>

<style>
	:global(.chapter-intro) {
		margin: 1.5rem 0;
		font-size: 1.05rem;
		line-height: 1.6;
	}

	:global(.section-head) {
		margin-top: 2rem;
		margin-bottom: 1rem;
		font-size: 1.2rem;
		font-weight: 600;
	}

	:global(.cite) {
		font-size: 0.9em;
	}

	:global(.cite a) {
		color: inherit;
		text-decoration: none;
	}

	:global(.cite a:hover) {
		text-decoration: underline;
	}
</style>
