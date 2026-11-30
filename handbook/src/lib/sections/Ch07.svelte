<script>
	import ChapterExamples from '$lib/components/ChapterExamples.svelte';
	import ChapterSection from '$lib/components/ChapterSection.svelte';
	import HistoricalContext from '$lib/components/HistoricalContext.svelte';
	import Formula from '$lib/components/Formula.svelte';
	import ParamTable from '$lib/components/ParamTable.svelte';
	import AnCiRBox from '$lib/components/AnCiRBox.svelte';
	import DemoLink from '$lib/components/DemoLink.svelte';
	import NoteBox from '$lib/components/NoteBox.svelte';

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
			text: 'Cosinor analysis is implemented in cosinor2 (R), CircadiPy (Python), BioDare2 (web), and AnCiR.'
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
		'Best practice: Detrend the data first (Remove Trend column process) if there is a slow baseline drift, then bin or smooth before fitting the cosinor.';
	const _tex1 = String.raw`y(t) = M + \beta\cos\!\left(\frac{2\pi t}{\tau}\right) + \gamma\sin\!\left(\frac{2\pi t}{\tau}\right) + \varepsilon(t)`;
	const _tex2 = String.raw`A = \sqrt{\beta^2 + \gamma^2}, \qquad \phi = \operatorname{atan2}(-\gamma,\ \beta)`;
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
		A rhythm is modelled as a cosine riding on a constant level, M + A·cos(2πt/τ + φ). That form is
		not linear in A and φ, but substituting β = A·cos(φ) and γ = −A·sin(φ) turns it into one that
		is:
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
		at the trough for half of all datasets. With φ defined this way the model is A·cos(2πt/τ + φ), which
		peaks at t<sub>peak</sub> = −φ·τ/2π (mod τ). The classical cosinor convention instead reports φ
		itself, in <strong>negative degrees</strong> from a stated reference time (0°), with 360° = one
		period; the two differ only in sign and units.
		<strong>AnCiR reports every acrophase as the time of peak</strong>, wrapped into [0, τ). The
		node's <strong>Phase reference</strong> says what hour 0 is, and every label names it. A new
		node whose x is a time column uses <strong>Clock time of day</strong>: hours after local
		midnight in the x column's own time zone (the zone set for that column at import or in its
		Properties; a column with no zone reads its times as written), shown as a clock reading beside
		the decimal hours, for example 16:38 (16.63 h). <strong>Since first sample</strong> gives hours
		after the first sample of a time column (after x = 0 for a numeric x, where it is the only
		choice), which is a time of day only when the record starts at midnight. A session saved before
		clock time became the default for new nodes keeps the reference it was saved with. If the record
		crosses a daylight-saving change, the first sample's offset is used for the whole record and the
		node says so; Moving Analysis gives each window the offset in force at its centre. The Cosinor
		node's
		<code>acrophase</code>
		port, its panel, its stats table and Fit waveform model give the same number, and the confidence interval
		is centred on it; Moving Analysis reports each window's peak on the same frame (folded onto the fixed
		period, or onto 24 h for a free period). With more than one harmonic the
		<code>acrophase</code> port is the time of the fitted curve's overall peak (the orthophase) and
		<code>acrophase_h1</code> is harmonic 1's. Whichever convention you report,
		<strong>always state the reference time</strong>, and note that when τ ≠ 24 h the acrophase
		drifts in clock time across the record.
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
		apply; intervals are asymptotic approximations at best.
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

	<h3 class="section-head">Population-Mean Cosinor</h3>
	<p>
		When multiple subjects have been recorded, the <a class="gloss" href="#gloss-population-cosinor"
			>population-mean cosinor</a
		><sup class="cite"><a href="#ref-6">[6]</a></sup> estimates group-level rhythm parameters by
		vector-averaging individual (β, γ) estimates, tested using the modified F-test (Nelson et al.<sup
			class="cite"><a href="#ref-7">[7]</a></sup
		>; Bingham et al.<sup class="cite"><a href="#ref-8">[8]</a></sup>).
	</p>
	<NoteBox title="Population-mean cosinor and AnCiR">
		<p>
			AnCiR does not yet implement the population-mean cosinor as a single test: wiring several <strong
				>Values (y)</strong
			>
			columns (one per subject) into a <strong>Cosinor</strong> node fits each subject
			<em>independently</em>
			and returns a per-subject results table. To obtain a group-level estimate, export that table (via
			a <strong>Table</strong> or <strong>Save session</strong>) and vector-average the individual
			(β, γ) estimates in R (<em>cosinor2</em>) or Python, or plot the individual acrophases on the
			<strong>Circular phase plot</strong>
			and test them with the
			<strong>Rayleigh test</strong> node (Chapter 12).
		</p>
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
						<strong>Use fixed period</strong> (Halberg cosinor): enter the
						<strong>Period (h)</strong>
						(use 24 h, or your estimated τ from the periodogram) and the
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
						<strong>Free period:</strong> leave <strong>Use fixed period</strong> unticked and set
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
