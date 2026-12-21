<script>
	import ChapterSection from '$lib/components/ChapterSection.svelte';
	import AnCiRBox from '$lib/components/AnCiRBox.svelte';
	import NoteBox from '$lib/components/NoteBox.svelte';
	import WarnBox from '$lib/components/WarnBox.svelte';
	import Formula from '$lib/components/Formula.svelte';
	import PermutationAnim from '$lib/animations/PermutationAnim.svelte';
	import FDRAnim from '$lib/animations/FDRAnim.svelte';
	import ChiSquaredAnim from '$lib/animations/ChiSquaredAnim.svelte';

	// Formulas as the Compare groups (stats) and FDR Correction nodes compute them
	// (src/lib/tableProcesses/GroupComparison.svelte, utils/pairedTests.js, utils/pAdjust.js).
	const _texWelch = String.raw`t = \frac{\bar{x}_1 - \bar{x}_2}{\sqrt{\dfrac{s_1^2}{n_1} + \dfrac{s_2^2}{n_2}}}, \qquad \text{df} = \frac{\left(\dfrac{s_1^2}{n_1} + \dfrac{s_2^2}{n_2}\right)^{2}}{\dfrac{(s_1^2/n_1)^2}{n_1 - 1} + \dfrac{(s_2^2/n_2)^2}{n_2 - 1}}`;
	const _texMW = String.raw`U_1 = R_1 - \frac{n_1(n_1 + 1)}{2}, \qquad U = \min(U_1,\ n_1 n_2 - U_1)`;
	const _texPaired = String.raw`d_i = x_i - y_i, \qquad t = \frac{\bar{d}}{s_d / \sqrt{n}} \quad \text{on } n - 1 \text{ df}`;
	const _texEffect = String.raw`d = \frac{\bar{x}_1 - \bar{x}_2}{s_{\text{pooled}}}, \quad d_z = \frac{\bar{d}}{s_d}, \quad \eta^2 = \frac{SS_{\text{between}}}{SS_{\text{total}}}, \quad r = \frac{|z|}{\sqrt{n}}, \quad \varepsilon^2 = \frac{H}{n - 1}`;
	const _texHolm = String.raw`\tilde{p}^{\,\text{Holm}}_{(i)} = \max_{j \le i}\, \min\!\big(1,\ (m - j + 1)\, p_{(j)}\big)`;
	const _texBH = String.raw`\tilde{p}^{\,\text{BH}}_{(i)} = \min_{j \ge i}\, \min\!\Big(1,\ \frac{m}{j}\, p_{(j)}\Big)`;
</script>

<ChapterSection id="stats" num="Foundations" title="Statistical Foundations">
	<p class="chapter-intro">
		The method chapters assume a working knowledge of ordinary statistics. This section supplies it,
		in the order you actually need it: describe your data, compare groups, look for association, and
		then deal honestly with the fact that you have run more than one test. Every part names the
		AnCiR node that does the job.
	</p>

	<NoteBox title="Why a statistics section in a chronobiology handbook">
		<p>
			Because the circadian methods sit <em>on top</em> of these. A cosinor is a regression; a periodogram
			peak needs a significance threshold; comparing acrophases between groups is a two-sample test on
			circular data. If the foundations are shaky the rhythm analysis inherits the problem, and the failure
			is usually invisible.
		</p>
	</NoteBox>

	<!-- ─────────────────────────────────────────────────────────────────── -->
	<h3 class="section-head">1. Describing Data and Distributions</h3>

	<p>
		Before any test, look at the distribution. The summary you report and the test you are entitled
		to use both follow from its shape.
	</p>

	<AnCiRBox title="Describe Data, Histogram, Boxplot">
		<p>
			<strong>Describe Data</strong> (Analysis) returns the standard battery for each variable:
			<strong>n</strong>, <strong>mean</strong>,
			<strong>median</strong>, <strong>sd</strong>, <strong>sem</strong>, the 95% confidence
			interval of the mean (<strong>ciLow</strong>, <strong>ciHigh</strong>), <strong>min</strong>,
			<strong>max</strong>, <strong>range</strong>, <strong>q1</strong>,
			<strong>q3</strong>, <strong>iqr</strong>, <strong>skewness</strong> and
			<strong>kurtosis</strong> (reported as <em>excess</em> kurtosis, so a normal distribution scores
			0).
		</p>
		<p>
			Pair it with a <strong>Histogram</strong> and a <strong>Boxplot</strong>
			(Plots). The numbers tell you the centre and spread; the plots tell you whether those numbers mean
			anything. A bimodal distribution has a mean, and the mean describes nobody.
		</p>
	</AnCiRBox>

	<p>
		Two of the outputs are worth reading properly. <strong>Skewness</strong> is asymmetry: positive
		means a long right tail, which is the normal state of affairs for activity counts, where most
		epochs are low and a few are very high. <strong>Kurtosis</strong> is tail weight relative to a normal
		distribution: high values mean outliers are more common than a normal curve predicts. Both are diagnostic,
		not decorative: they tell you in advance which tests are going to misbehave.
	</p>

	<h4 class="sub-head">Testing normality, and when it actually matters</h4>

	<AnCiRBox title="Normality Test">
		<p>
			The <strong>Normality Test</strong> node offers three methods, returning a
			<strong>statistic</strong>, a <strong>pvalue</strong>, <strong>n</strong>, and a
			<strong>normal</strong> flag:
		</p>
		<ul>
			<li>
				<strong>Shapiro-Wilk</strong><sup class="cite"><a href="#ref-62">[62]</a></sup> (default):
				the most powerful general test for small to moderate samples. AnCiR implements Royston's AS
				R94 algorithm<sup class="cite"><a href="#ref-63">[63]</a></sup>, whose p-value is validated
				for 3 &le; n &le; 5000. Above 5000 the node shows W with no p-value and suggests
				D'Agostino-Pearson (R's
				<code>shapiro.test</code> refuses such samples for the same reason).
			</li>
			<li>
				<strong>D'Agostino-Pearson K&sup2;</strong>: combines skewness and kurtosis into an omnibus
				test. Matches SciPy's <code>normaltest</code>.
			</li>
			<li>
				<strong>Jarque-Bera</strong>: also skewness/kurtosis based; common in econometrics, and best
				suited to large samples.
			</li>
		</ul>
	</AnCiRBox>

	<WarnBox title="Normality of what, and does it even matter?">
		<p>Two corrections that between them prevent most misuse of these tests.</p>
		<p>
			<strong>The assumption is about residuals, not raw data.</strong> A t-test does not require
			your measurements to be normal; it requires the
			<em>errors</em> to be. Testing the raw pooled data mixes the group difference into the
			distribution and can flag non-normality that is really just two separated groups. For a
			regression or cosinor, run the test on the
			<strong>resid_*</strong> output that the fit nodes already emit.
		</p>
		<p>
			<strong>The test's usefulness runs backwards with sample size.</strong> At n = 20, when normality
			genuinely matters, the test has little power to detect a departure. At n = 5000, when the Central
			Limit Theorem has made the mean approximately normal regardless, the test will reject on a trivially
			small deviation. So it is least informative exactly where you most want an answer. Use it as one
			input alongside a histogram and a Q-Q-style look at the residuals, never as an automatic gate.
		</p>
	</WarnBox>

	<!-- ─────────────────────────────────────────────────────────────────── -->
	<h3 class="section-head">2. Comparing Groups</h3>

	<AnCiRBox title="Compare groups (stats)">
		<p>
			The <strong>Compare groups (stats)</strong> node returns a <strong>statistic</strong>
			and a <strong>pvalue</strong> as metrics you can wire onward, with optional post-hoc tests.
			First set <strong>Design</strong>: <strong>Independent groups</strong> (different subjects in
			each group) or <strong>Paired (matched rows)</strong> (the same subjects measured twice; see
			<a href="#stats-paired">Paired designs</a> below). Methods for independent groups:
		</p>
		<ul>
			<li>
				<strong>Auto</strong> (default): two groups: Welch t-test; three or more: ANOVA. Auto does not
				switch to a rank-based test for you. It checks each group for normality (Jarque-Bera) and warns
				when a group looks non-normal, or when the group variances differ by more than fourfold; on a
				warning, choose Mann-Whitney U or Kruskal-Wallis yourself.
			</li>
			<li>
				<strong>Welch t-test</strong><sup class="cite"><a href="#ref-45">[45]</a></sup>: two groups.
				Does <em>not</em> assume equal variances, which is why it is the sensible default rather than
				the classical Student version.
			</li>
			<li>
				<strong>Mann-Whitney U</strong><sup class="cite"><a href="#ref-46">[46]</a></sup>: two
				groups, rank based. The p-value is exact when both groups have fewer than 50 values and
				there are no ties (the rule R's <code>wilcox.test</code> uses by default); otherwise it is the
				normal approximation with a tie and a continuity correction. The node says which was used.
			</li>
			<li>
				<strong>ANOVA</strong>: three or more groups, with a Tukey-Kramer post-hoc<sup class="cite"
					><a href="#ref-48">[48]</a><a href="#ref-49">[49]</a></sup
				>: each pair's p-value and simultaneous confidence interval come from the studentized range,
				so they already allow for all the pairs being compared.
			</li>
			<li>
				<strong>Kruskal-Wallis</strong><sup class="cite"><a href="#ref-47">[47]</a></sup>: three or
				more, rank based, with Holm-adjusted<sup class="cite"><a href="#ref-52">[52]</a></sup>
				pairwise Mann-Whitney tests as the post-hoc.
			</li>
			<li>
				<strong>Permutation of subject labels</strong>: two or more groups. Each subject keeps its
				value and only the group labels are reassigned, so the test assumes nothing about the
				distribution, only that subjects are exchangeable under the null. Two groups compare the
				difference in means (two-sided); three or more, the one-way F, with Holm-adjusted pairwise
				permutation tests as the post-hoc. When there are no more ways of assigning the labels than
				<strong>Permutations</strong> (default 9,999) every one is tried and p is exact; otherwise
				that many are drawn from the <strong>Seed</strong> and p = (b + 1)/(m + 1)<sup class="cite"
					><a href="#ref-61">[61]</a></sup
				>. With very small groups the test cannot reach significance at all: two groups of three
				have only 20 labellings, so no p below 0.1 exists, and the node warns when the smallest
				attainable p is above alpha.
			</li>
		</ul>
		<p>
			Alongside the p-value the node reports an <strong>effectSize</strong> and names it: Cohen's d
			for the Welch t-test<sup class="cite"><a href="#ref-56">[56]</a></sup>, &eta;&sup2; for ANOVA,
			r for Mann-Whitney, &epsilon;&sup2; for Kruskal-Wallis, Cohen's d<sub>z</sub> for the paired
			t-test and the rank-biserial correlation for the Wilcoxon signed-rank test<sup class="cite"
				><a href="#ref-57">[57]</a></sup
			>. That is the number to quote next to the p-value. These measures are on different scales and
			cannot be compared with each other. Each result also carries a <strong>method line</strong>
			that states exactly what was computed (the test, two-sided, exact or approximate).
		</p>
		<p>
			For a categorical outcome (counts of rhythmic versus arrhythmic animals, say), use the <strong
				>Categorical tests</strong
			>
			node instead, with
			<strong>Independence</strong> (a contingency table),
			<strong>Goodness-of-fit</strong> (observed against expected proportions) or
			<strong>Fisher's exact test</strong><sup class="cite"><a href="#ref-58">[58]</a></sup> (a
			2&times;2 table with small counts, where the &chi;&sup2; approximation is poor). For a
			2&times;2 independence test the node applies
			<strong>Yates' continuity correction</strong><sup class="cite"><a href="#ref-59">[59]</a></sup
			>
			by default and says so in its result; untick <strong>Yates' correction (2&times;2)</strong>
			for the uncorrected statistic. The effect size is Cram&eacute;r's V<sup class="cite"
				><a href="#ref-60">[60]</a></sup
			> (independence, always from the uncorrected &chi;&sup2;), Cohen's w (goodness-of-fit) or the odds
			ratio with an exact confidence interval (Fisher).
		</p>
	</AnCiRBox>

	<h4 class="sub-head" id="stats-paired">Paired designs: the same subjects measured twice</h4>
	<p>
		When each subject gives two measurements (before and after a treatment, left and right, light
		phase and dark phase), the two columns are not independent samples: a subject who is high in one
		is usually high in the other. A test for independent groups ignores that link, so it can miss a
		change that every subject shows. The paired tests work on the
		<strong>difference within each subject</strong> instead.
	</p>
	<AnCiRBox title="Paired design in Compare groups (stats)">
		<ol>
			<li>
				Put the two measurements in two columns with <strong>row 1 of each the same subject</strong
				>, and wire exactly those two columns into <strong>y</strong> (no group column).
			</li>
			<li>
				Set <strong>Design</strong> to <strong>Paired (matched rows)</strong>, then choose the
				<strong>Method</strong>:
				<ul>
					<li>
						<strong>Paired t-test</strong><sup class="cite"><a href="#ref-50">[50]</a></sup>: a
						one-sample t-test on the differences (first column minus second). It assumes the
						<em>differences</em> are roughly normal, not the two columns themselves.
					</li>
					<li>
						<strong>Wilcoxon signed-rank</strong><sup class="cite"><a href="#ref-51">[51]</a></sup>:
						rank based. Zero differences are dropped, the sizes of the rest are ranked, and V is the
						sum of the ranks of the positive differences. The p-value is exact with fewer than 50
						non-zero differences and no ties or zeros; otherwise it is a normal approximation.
					</li>
				</ul>
			</li>
			<li>
				Read the p-value and the effect size, and for the paired t-test the mean difference with its
				confidence interval. Only rows where both columns have a value are used; the node reports
				how many pairs it used and how many rows it left out.
			</li>
		</ol>
		<p>
			The node does not choose between the two paired tests for you, and it never switches on the
			result of a normality test. When two columns of equal length are compared as independent
			groups with no group column, it reminds you that the rows may be paired.
		</p>
	</AnCiRBox>

	<NoteBox title="The formulas behind these tests">
		<p>
			<strong>Welch t-test</strong><sup class="cite"><a href="#ref-45">[45]</a></sup>, with x̄ the
			group means, s² the sample variances and n the group sizes. The degrees of freedom are usually
			not a whole number:
		</p>
		<Formula tex={_texWelch} />
		<p>
			<strong>Mann-Whitney U</strong><sup class="cite"><a href="#ref-46">[46]</a></sup>. Rank all
			the values together (ties share their average rank); R<sub>1</sub> is the sum of the ranks in group
			1. AnCiR reports the smaller of the two U values:
		</p>
		<Formula tex={_texMW} />
		<p>
			<strong>Paired t-test</strong><sup class="cite"><a href="#ref-50">[50]</a></sup>, with d̄ the
			mean and s<sub>d</sub> the standard deviation of the n within-subject differences:
		</p>
		<Formula tex={_texPaired} />
		<p>
			<strong>Effect sizes.</strong> s<sub>pooled</sub> is the pooled standard deviation of the two
			groups, z is the Mann-Whitney normal-approximation statistic, H is the Kruskal-Wallis
			statistic and n is the total number of values. The rank-biserial correlation for the Wilcoxon
			test is (R<sub>+</sub> &minus; R<sub>&minus;</sub>) / (R<sub>+</sub> + R<sub>&minus;</sub>),
			the difference between the rank sums of the positive and the negative differences as a share
			of their total, from &minus;1 to 1<sup class="cite"><a href="#ref-57">[57]</a></sup>.
		</p>
		<Formula tex={_texEffect} />
	</NoteBox>

	<p>
		The chi-squared test is worth understanding mechanically, because the same machinery reappears
		inside the periodogram. It asks a single question: how far are the <strong>observed</strong> counts
		from what the null predicts, measured in units of what the null expects? For each category it takes
		the gap, squares it (so overs and unders both count), and divides by the expected value (so a gap
		of 5 matters more when only 10 were expected than when 100 were). Add those up and you have &chi;&sup2;.
	</p>
	<WarnBox title="Two layouts, and only one of them matches by row">
		<p>
			Categorical data reaches you in two shapes that look similar and behave completely
			differently. In the <strong>two variables, one row per subject</strong> layout every row is
			one subject with both variables recorded (this animal was treated
			<em>and</em> it responded), so the two columns are the same length and correspond row by row.
			In the <strong>two columns, one per group</strong>
			layout each column is a separate sample holding only its own outcomes, and the columns are usually
			different lengths: &ldquo;7 of 10 treated animals responded versus 2 of 25 controls&rdquo; is a
			column of 10 and a column of 25, with no meaningful pairing between the third treated animal and
			the third control.
		</p>
		<p>
			Handing independent groups to a procedure that expects one row per subject does not produce a
			slightly wrong answer; it produces an answer about nothing. The rows are matched arbitrarily,
			everything past the shorter column is thrown away, and the table that results describes no
			real comparison. On the 7-of-10 versus 2-of-25 example (each column listed responders first)
			it keeps just 10 of the 35 observations and reports p&nbsp;=&nbsp;0.86, no association. The
			correct chi-squared test on all 35 gives &chi;&sup2;&nbsp;=&nbsp;11.31, p&nbsp;=&nbsp;0.00077
			with the node's default Yates continuity correction (&chi;&sup2;&nbsp;=&nbsp;14.37,
			p&nbsp;=&nbsp;0.00015 without it), with Cram&eacute;r&rsquo;s V&nbsp;=&nbsp;0.64, a strong
			association. One expected count here is below 5
			(10&nbsp;&times;&nbsp;9&nbsp;/&nbsp;35&nbsp;=&nbsp;2.6), so Fisher&rsquo;s exact test is the
			better choice; it gives p&nbsp;=&nbsp;0.00053. Whichever of the three you report, a real
			effect vanishes silently under the wrong layout.
		</p>
		<p>
			So state the layout rather than assuming it. AnCiR&rsquo;s Categorical tests node has an <strong
				>Input format</strong
			>
			control for exactly this, with the options <em>Two variables, one row per subject</em> and
			<em>Two columns, one per group</em>. A new node reads the layout from the columns: the same
			number of rows and no value in common (a treatment column and an outcome column) means one row
			per subject; anything else is read as one column per group. Check it, and choose the other if
			it is wrong; a saved session keeps the format it was saved with. The node warns when the two
			columns differ markedly in length under the one-row-per-subject layout, and it refuses to test
			two columns that share no values as groups, because that table compares each group on
			different outcomes. (Neither layout is a <em>paired</em> categorical test in the statistician&rsquo;s
			sense, which is McNemar&rsquo;s test for the same subjects classified twice; AnCiR does not have
			one.)
		</p>
	</WarnBox>

	<div class="anim-anchor" id="anim-chi-squared">
		<ChiSquaredAnim stage="test" />
	</div>
	<NoteBox title="The p-value is an area, not a number you look up">
		<p>
			The right-hand panel is the &chi;&sup2; distribution: the range of totals you would get if
			nothing were going on. As each category's contribution is added, the red line marching
			rightwards is your statistic, and the shaded region beyond it is the probability of landing
			that far out by chance. That shaded area <em>is</em> the p-value.
		</p>
		<p>
			Note the <strong>degrees of freedom</strong>: three categories give df = 2, because once you
			know the total and two of the counts, the third is fixed. The shape of the reference curve
			depends on df, which is why the same statistic means different things in different tests, a
			point that matters a great deal in <a href="#ch6">Chapter 6</a>.
		</p>
	</NoteBox>

	<h4 class="sub-head">Report an effect size, not just a p-value</h4>

	<p>
		A p-value answers one narrow question: how surprising is this result if nothing is going on? It
		says nothing about <em>how big</em> the effect is, and with a large enough sample any trivial difference
		becomes &ldquo;significant&rdquo;. This bites unusually hard in chronobiology, where a recording can
		contain tens of thousands of time points but only a handful of animals.
	</p>
	<p>
		Report the difference itself, in the units you measured, with a confidence interval: <em
			>&ldquo;acrophase differed by 1.2 h (95% CI 0.3&ndash;2.1)&rdquo;</em
		>
		tells a reader everything the p-value does and much that it does not.
	</p>

	<NoteBox title="SEM and CI are not the same thing, and error bars must be labelled">
		<p>
			The <strong>standard deviation</strong> describes how spread out your
			<em>data</em> are. The <strong>standard error of the mean</strong>
			(SEM = SD/&radic;n) describes how precisely you have located the
			<em>mean</em>. SEM is always smaller, and gets smaller as you add subjects. That is why error
			bars drawn as SEM look reassuringly tight while saying nothing about the variability of the
			underlying biology.
		</p>
		<p>
			A <strong>95% confidence interval</strong> is roughly the mean &plusmn; 2 SEM, and is the more
			honest default because it is directly interpretable. The <strong>Mean ± SEM</strong> plot draws
			mean &plusmn; SEM; state in the caption which you have plotted. An unlabelled error bar is uninterpretable,
			and the difference between SD and SEM bars can be a factor of five.
		</p>
	</NoteBox>

	<!-- ─────────────────────────────────────────────────────────────────── -->
	<h3 class="section-head">3. Association and Regression</h3>

	<AnCiRBox title="Correlation, pairs plot, Fit trend, Logistic regression">
		<ul>
			<li>
				<strong>Correlation</strong> (Analysis) returns <strong>r</strong> with its 95% interval (<strong
					>ciLow</strong
				>, <strong>ciHigh</strong>), <strong>pvalue</strong>,
				<strong>n</strong> and, because every pair is a separate test, a Holm-adjusted
				<strong>padj</strong> for each variable pair. Its <strong>Method</strong> is Spearman (what a
				new node starts on) or Pearson; you choose, and no normality check chooses for you. A session
				saved with the earlier Auto method keeps its numbers and asks you to pick one.
			</li>
			<li>
				<strong>Pairs plot</strong> and <strong>Correlation heatmap</strong> (Plots) show all pairs at
				once: the fastest way to spot a relationship that is driven entirely by one outlier.
			</li>
			<li>
				<strong>Fit trend</strong> (Fitting) fits linear, polynomial, exponential, exponential +
				offset or logarithmic models and returns <strong>trendy_*</strong>,
				<strong>r2</strong>, <strong>rmse</strong>, coefficients, and crucially
				<strong>resid_*</strong>.
			</li>
			<li>
				<strong>Logistic regression</strong> (Analysis) for a binary outcome, returning coefficients
				with <strong>se</strong>, <strong>z</strong>,
				<strong>pvalue</strong>, <strong>oddsRatio</strong> and its confidence interval.
			</li>
		</ul>
	</AnCiRBox>

	<h4 class="sub-head">Pearson or Spearman?</h4>
	<p>
		<strong>Pearson</strong> measures <em>linear</em> association and uses the values themselves.
		<strong>Spearman</strong>
		is Pearson computed on the
		<em>ranks</em>, so it measures any monotonic relationship and is far less disturbed by outliers
		or skew. Prefer Spearman when the data are skewed (activity counts), when the relationship looks
		curved but consistently increasing, or when a single extreme point is doing the work. The
		Correlation node starts on Spearman for that reason: it is the safer choice when you have not
		yet looked at the data. Choose Pearson when a plot shows a straight-line relationship without
		outliers. Decide from the plot and the question, not from a normality test of the columns:
		Pearson's r does not need normal columns to describe a linear association, and a preliminary
		test on the same data is a poor guide (see the box on normality above).
	</p>

	<WarnBox title="Always plot before you trust a correlation coefficient">
		<p>
			Anscombe's quartet is the classic demonstration: four datasets with identical means,
			variances, correlation and regression line, which look nothing alike when plotted. One is
			linear, one is curved, one is a perfect line with a single outlier, and one is a vertical
			stack plus one point. Only the plot distinguishes them.
		</p>
		<p>
			In this field there is a second trap on top of that: two rhythmic series are almost always
			&ldquo;significantly correlated&rdquo; simply because both follow time of day, and consecutive
			samples are not independent so the p-value is computed from far more effective observations
			than exist. See
			<a href="#ch9">Chapter 9</a>.
		</p>
	</WarnBox>

	<NoteBox title="Residuals are where a fit is judged">
		<p>
			R&sup2; tells you how much variance the model absorbed; it does not tell you whether the model
			is right. The residuals do. Plot <strong>resid_*</strong>
			against the fitted values and against time, and look for three things:
			<strong>curvature</strong> (the model shape is wrong), a
			<strong>funnel</strong> (variance grows with the mean; consider a log transform), and
			<strong>structure in time</strong> (autocorrelation, which means the standard errors are too small).
		</p>
		<p>
			Every fitting node in AnCiR emits residuals for exactly this purpose. In circadian data the
			third pattern is the norm rather than the exception, and it is the reason so many published
			p-values in this field are optimistic.
		</p>
	</NoteBox>

	<!-- ─────────────────────────────────────────────────────────────────── -->
	<h3 class="section-head">4. Multiple Comparisons and What a Null Preserves</h3>

	<h4 class="sub-head">What a p-value actually is</h4>
	<p>
		A p-value is the probability of seeing a result at least as extreme as yours
		<em>if the null hypothesis were true</em>. The cleanest way to see this is to build the null
		yourself, which is exactly what a <strong>permutation test</strong> does: if the group labels were
		meaningless, then reshuffling them should give differences like the one you observed. Do that a few
		hundred times and you have the null distribution, drawn from your own data, assuming nothing about
		normality.
	</p>
	<p>
		It is not assumption-free, though. Shuffling is only fair if the observations are
		<strong>exchangeable</strong> under the null: every reordering must be as likely as the one you
		observed. Independent subjects meet that. Consecutive samples of one recording usually do not,
		because neighbouring values are correlated, and shuffling them single-file makes p too small (<a
			href="#ch7">Chapter 7</a
		> shows by how much, and what to use instead).
	</p>
	<p>
		In the animation the labels are shuffled repeatedly and the difference in means recomputed each
		time. The histogram is the null. The p-value is simply the fraction of that histogram lying at
		least as far from zero as the red observed line.
	</p>
	<div class="anim-anchor" id="anim-permutation">
		<PermutationAnim height="520px" />
	</div>

	<NoteBox title="Reading it">
		<p>
			Notice that the null is centred on zero. That is unsurprising, since randomly assigned labels
			should show no systematic difference. Notice also that it has real width: differences of two
			or three units happen readily by chance with this sample size. That width <em>is</em> the sampling
			variability, and it is what a p-value compares against.
		</p>
		<p>
			The p-value never reaches zero. With <em>m</em> shuffles of which <em>k</em> are at least as
			extreme as the observed result, p = (k + 1)/(m + 1), so the smallest attainable value is
			1/(m+1): the observed result is counted in its own reference set<sup class="cite"
				><a href="#ref-61">[61]</a></sup
			>. Beating 400 shuffles is evidence; it is not evidence of p &lt; 0.001.
		</p>
	</NoteBox>

	<h4 class="sub-head">What a surrogate null preserves</h4>
	<p>
		Shuffling destroys everything except the values themselves. That is right for independent
		observations, and quite wrong for a time series. Break the autocorrelation and the null becomes
		far too easy to beat, so almost any recording looks significant.
	</p>
	<p>
		<strong>Surrogate</strong> methods fix this by generating artificial series that keep the
		nuisance structure while destroying the rhythm. The choice of method is a choice about
		<em>what to preserve</em>: block resampling keeps short-range autocorrelation, AR(1) keeps the
		red-noise character, phase randomisation keeps the entire autocorrelation function, and AAFT
		keeps that plus the distribution of values. Keeping the whole autocorrelation function keeps any
		rhythm too, so phase and AAFT surrogates suit questions about coupling between series, not
		whether a rhythm is present. This is the subject of
		<a href="#ch6">Chapter 6</a>, where the <strong>Surrogate Test</strong> node (which offers the block
		bootstrap and AR(1) methods) is described in full.
	</p>

	<h4 class="sub-head">Correcting for many tests</h4>
	<p>
		Run 60 tests at &alpha; = 0.05 and you should expect three false positives before any real
		effect exists. Run 15,000 in a transcriptomic screen and you expect 750. Correction is not
		optional bookkeeping; without it a screen's output is mostly noise.
	</p>
	<p>
		The animation shows how <strong>Benjamini-Hochberg</strong><sup class="cite"
			><a href="#ref-53">[53]</a></sup
		>
		works. Sort the p-values from smallest to largest, draw the sloping line
		<em>i</em>/<em>m</em> &times; &alpha;, find the largest rank whose p-value still falls below
		that line, and reject everything up to it. Compare it with the flat Bonferroni line far below:
		BH rejects considerably more, because it controls the <em>proportion</em> of false discoveries rather
		than the probability of any at all.
	</p>
	<div class="anim-anchor" id="anim-fdr">
		<FDRAnim height="500px" />
	</div>

	<AnCiRBox title="FDR Correction">
		<p>
			Wire a column of p-values into the <strong>FDR Correction</strong> node and it returns
			<strong>padj</strong>
			and <strong>reject</strong>. Choose the method by what you need to control:
		</p>
		<ul>
			<li>
				<strong>Benjamini-Hochberg</strong>: controls the false discovery rate, the expected
				<em>proportion</em> of your discoveries that are false. The right default for a screen.
			</li>
			<li>
				<strong>Benjamini-Yekutieli</strong><sup class="cite"><a href="#ref-54">[54]</a></sup>: the
				same, valid under arbitrary dependence between tests; more conservative.
			</li>
			<li>
				<strong>Holm</strong><sup class="cite"><a href="#ref-52">[52]</a></sup>: controls the
				family-wise error rate, the probability of
				<em>even one</em> false positive. Uniformly more powerful than Bonferroni, so prefer it.
			</li>
			<li><strong>Bonferroni</strong>: the same goal, simplest and strictest.</li>
		</ul>
		<p>
			All four are tested to agree with the standard implementations (as in Python's <code
				>statsmodels</code
			>) to nine decimal places.
		</p>
		<p>
			The node returns <strong>adjusted p-values</strong>: compare each with your &alpha; directly.
			With the m p-values sorted so that p<sub>(1)</sub> is the smallest, Holm and Benjamini-Hochberg
			adjust the i-th as below (Bonferroni is simply m&nbsp;&times;&nbsp;p, capped at 1). The max and
			min keep the adjusted values in the same order as the raw ones.
		</p>
		<Formula tex={_texHolm} />
		<Formula tex={_texBH} />
	</AnCiRBox>
	<p>
		A different correction appears on the periodogram. There the tests are the m trial periods of
		one record, and AnCiR uses the <strong>&Scaron;id&aacute;k</strong> correction<sup class="cite"
			><a href="#ref-55">[55]</a></sup
		>: the family-wise p is 1&nbsp;&minus;&nbsp;(1&nbsp;&minus;&nbsp;p)<sup>m</sup>, which is exact
		when the m tests are independent and close to Bonferroni's m&nbsp;&times;&nbsp;p when p is small
		(<a href="#ch6">Chapter 6</a>).
	</p>

	<!-- ─────────────────────────────────────────────────────────────────── -->
	<h3 class="section-head">5. Smoothing and Uncertainty</h3>

	<AnCiRBox title="Smooth Data">
		<p>
			The <strong>Smooth Data</strong> node offers <strong>Whittaker-Eilers</strong>
			(default, &lambda; controls stiffness), <strong>LOESS</strong> (local regression, bandwidth
			controls span), <strong>Savitzky-Golay</strong>
			(polynomial in a sliding window, preserves peak height well) and a
			<strong>moving average</strong>. It emits <strong>smoothedy_*</strong> and
			<strong>resid_*</strong>.
		</p>
	</AnCiRBox>

	<WarnBox title="Smooth to look; measure on the unsmoothed data">
		<p>
			Every smoother reduces variance by borrowing from neighbouring points, and in doing so it <strong
				>attenuates amplitude</strong
			>
			and can
			<strong>shift phase</strong>. Measure an amplitude from a smoothed series and it will be too
			small, by an amount that depends entirely on a setting you chose.
		</p>
		<p>
			The failure has a characteristic signature: turn the smoothing up and the curve looks better
			and better while the estimate drifts further from the truth. If smoothing changes your
			conclusion, the conclusion was not there. Use smoothing for display and for onset detection;
			fit models to the unsmoothed data.
		</p>
		<p>
			Smoothing also damages the <strong>test</strong>, not only the estimate. A smoother keeps the
			number of points but makes each one share data with its neighbours, so the residuals of a fit
			to smoothed data are strongly correlated. The cosinor F-test and its confidence intervals
			assume independent residuals; with correlated residuals the intervals come out too narrow<sup
				class="cite"><a href="#ref-6">[6]</a></sup
			>
			and the p-value too small. In the extreme, a moving sum or average of pure random noise produces
			smooth waves that look like cycles (the Slutsky-Yule effect<sup class="cite"
				><a href="#ref-64">[64]</a></sup
			>).
		</p>
		<p>
			<strong>Binning is not smoothing.</strong> Averaging into non-overlapping bins (the
			<strong>Bin Data</strong> node) reduces the number of points, so the test is told honestly how
			much data it has, and averaging is a remedy Corn&eacute;lissen gives for correlated residuals<sup
				class="cite"><a href="#ref-6">[6]</a></sup
			>. A bin of width w does shrink a cosine of period &tau; by the factor
			sin(&pi;w/&tau;)&nbsp;/&nbsp;(&pi;w/&tau;), which is 0.997 for 1&nbsp;h bins and 0.90 for
			6&nbsp;h bins on a 24&nbsp;h rhythm, so keep the bins short against the period and report the
			bin size (<a href="#ch7">Chapter 7</a>).
		</p>
	</WarnBox>

	<p>
		The bandwidth or &lambda; is a bias-variance dial. Too little smoothing and you are fitting
		noise; too much and you have flattened the signal. The residuals decide it: a well-chosen
		smoother leaves residuals that look like noise, while an over-smoothed one leaves obvious
		structure behind: the signal it failed to capture.
	</p>

	<NoteBox title="Where the statistics chapters continue">
		<p>
			Group comparison of <em>phases</em> needs circular statistics, because 23:00 and 01:00 are two
			hours apart, not twenty-two (<a href="#ch12">Chapter 12</a>). Models with repeated measures
			per subject, and residual autocorrelation, are in
			<a href="#ch11">Chapter 11</a>. Significance for periodogram peaks, and the Surrogate Test
			node, are in <a href="#ch6">Chapter 6</a>.
		</p>
	</NoteBox>
</ChapterSection>
