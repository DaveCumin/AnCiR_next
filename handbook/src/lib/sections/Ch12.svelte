<script>
	import ChapterExamples from '$lib/components/ChapterExamples.svelte';
	import ChapterSection from '$lib/components/ChapterSection.svelte';
	import HistoricalContext from '$lib/components/HistoricalContext.svelte';
	import Formula from '$lib/components/Formula.svelte';
	import AnCiRBox from '$lib/components/AnCiRBox.svelte';
	import DemoLink from '$lib/components/DemoLink.svelte';
	// Rayleigh p and Watson-Williams F as src/lib/utils/circular.js computes them.
	const _texRayleigh = String.raw`z = nR^2, \qquad p = \exp\!\left(\sqrt{1 + 4n + 4\,(n^2 - R_n^2)} - (1 + 2n)\right), \qquad R_n = nR`;
	const _texWW = String.raw`F = K\,\frac{(N - k)\left(\sum_j R_j - R\right)}{(k - 1)\left(N - \sum_j R_j\right)} \;\sim\; F(k - 1,\ N - k), \qquad K = 1 + \frac{3}{8\hat\kappa}`;
	const _tex1 = String.raw`\bar{C} = \tfrac{1}{n}\sum_i \cos\theta_i,\quad \bar{S} = \tfrac{1}{n}\sum_i \sin\theta_i,\quad \bar{\theta} = \operatorname{arctan2}(\bar{S},\bar{C}),\quad R = \sqrt{\bar{C}^2+\bar{S}^2}`;
</script>

<ChapterSection id="ch12" num="Chapter 12" title="Circular Statistics">
	<HistoricalContext
		entries={[
			{
				year: '1953',
				text: 'R.A. Fisher publishes foundational work on the statistics of directional data ("Dispersion on a sphere").<sup class="cite"><a href="#ref-30">[30]</a></sup>'
			},
			{
				year: '1993–2000',
				text: 'The modern reference texts appear: N.I. Fisher\'s <em>Statistical Analysis of Circular Data</em> (1993)<sup class="cite"><a href="#ref-13">[13]</a></sup> and Mardia &amp; Jupp\'s <em>Directional Statistics</em> (2000)<sup class="cite"><a href="#ref-12">[12]</a></sup>, both still standard.'
			},
			{
				year: '1990s–present',
				text: 'Circular statistics are increasingly applied in chronobiology for acrophase distributions, activity onset times, and sleep timing data. R packages <em>circular</em> and <em>CircStats</em> implement these methods.'
			}
		]}
	/>

	<p class="chapter-intro">
		Phase angles (<a class="gloss" href="#gloss-acrophase">acrophases</a>, activity onset times,
		peak cortisol times) are <strong>circular variables</strong> that wrap around at 360° or 24
		hours. Standard linear statistics (mean, SD, <a class="gloss" href="#gloss-t-test">t-test</a>)
		are inappropriate and give misleading results for circular data.
		<a class="gloss" href="#gloss-circular-statistics">Circular statistics</a> provide the correct framework.
	</p>

	<h3 class="section-head">Descriptive Circular Statistics</h3>
	<p>
		First convert each clock time t<sub>i</sub> (hours) to an angle:
		<strong>θ<sub>i</sub> = 2π t<sub>i</sub> / 24</strong>
		radians (or 360° t<sub>i</sub>/24), measuring from 00:00 as 0°. If the rhythm's period is not 24
		h, divide by τ instead. The trick is then to treat each phase as an arrow of length 1 pointing
		in its direction on the clock face, and average the arrows rather than the numbers. In the
		formula below, C̄ and S̄ are the average of the cosines and of the sines of all the phase angles;
		together they are the x and y coordinates of the average arrow. Its direction, recovered with
		<code>arctan2</code>
		(the two-argument arctangent, which keeps track of the correct quadrant), is the
		<strong>mean phase</strong>
		θ̄; its length R is the
		<a class="gloss" href="#gloss-mean-resultant-length"><strong>mean resultant length</strong></a>.
	</p>
	<Formula tex={_tex1} />
	<p>
		R measures how tightly the phases cluster: R = 1 means every phase is identical (arrows all
		point the same way and reinforce), while R = 0 means they are spread evenly around the clock
		(arrows cancel out). <strong>Circular variance</strong> = 1 − R is the mirror image: 0 for
		perfectly clustered, 1 for perfectly scattered. The
		<strong>circular standard deviation</strong>, √(−2 ln R), expresses the same spread in angular
		units (radians, or hours after scaling by τ/2π); for tightly clustered data it is close to the
		ordinary SD of the unwrapped times<sup class="cite"><a href="#ref-13">[13]</a></sup>.
	</p>
	<p>
		<strong>Worked example.</strong> Five subjects have peak (acrophase) times of 23:30, 00:15, 23:45,
		00:30 and 00:00. A naïve arithmetic mean of the clock numbers (23.5, 0.25, 23.75, 0.5, 0) gives 48/5
		= 9.6 h, that is 09:36, mid-morning, which is badly wrong: it does not know 23:59 is next to 00:00.
		Averaging them as arrows instead gives a circular mean of 00:00 with a large R (≈ 0.996), correctly
		capturing that all five peak around midnight.
	</p>

	<h3 class="section-head">Tests for Circular Data</h3>
	<p>Which test you need depends on the question you are asking:</p>
	<ul>
		<li>
			<a class="gloss" href="#gloss-rayleigh"><strong>Rayleigh test</strong></a>:
			<em>Is there a preferred phase at all?</em> The null hypothesis is that the phases are spread
			uniformly around the clock; a significant result (large R for the sample size n) means the
			group clusters at some time. The statistic is Rayleigh's z = nR²; for large n the p-value is
			approximately e<sup>−z</sup>. For any n AnCiR uses the approximation given by Zar<sup
				class="cite"><a href="#ref-65">[65]</a></sup
			>
			(formula below), which always lies between 0 and 1 and tends to e<sup>−z</sup> as n grows. It
			is close for n of about 10 or more. For a very tight cluster in a smaller sample it is
			<strong>conservative</strong>: it gives a p that is too large, so a tiny Rayleigh p from a
			handful of animals is, if anything, understated (in AnCiR's own simulation check, n = 8 with R
			= 0.974 gives 3.7 × 10<sup>−5</sup> where simulated uniform samples give about 1.6 × 10<sup
				>−6</sup
			>). The series correction of Wilkie<sup class="cite"><a href="#ref-41">[41]</a></sup>, which
			R's <em>circular</em> package uses, is not used because it goes below zero in exactly that situation.
			Use the test for a single group, e.g. "do these animals reliably peak at a particular time?" It
			assumes a single cluster: two clusters 12 h apart (a bimodal distribution) cancel out and look uniform
			to it.
		</li>
		<li>
			<a class="gloss" href="#gloss-watson-williams"><strong>Watson-Williams test</strong></a>:
			<em>Do two (or more) groups peak at different times?</em> The circular analogue of the
			two-sample
			<a class="gloss" href="#gloss-t-test">t-test</a> (and, with more than two groups, of one-way
			ANOVA)<sup class="cite"><a href="#ref-38">[38]</a></sup>; its null hypothesis is that all
			groups share the same mean phase. Use it to compare, say, treatment vs. control acrophases. It
			assumes the samples are von Mises distributed with a <strong>common concentration κ</strong>
			(the circular analogue of equal variances) and are reasonably clustered (<strong
				>R̄ ≳ 0.7 in each group</strong
			>). Unequal concentration is the commonest violation, since treated groups are often more
			dispersed than controls; check R̄ in both groups first, and fall back to Watson's U² if they
			differ. The statistic is the F below.
		</li>
		<li>
			<strong>Watson U² test</strong>: <em>Do two groups differ in any way</em> (mean phase or
			spread)? A non-parametric test of whether two samples come from the same circular
			distribution. Prefer it to Watson-Williams when the data are scattered or clearly
			non-symmetric, where the Watson-Williams assumptions fail. It is not implemented in AnCiR; R's
			<em>circular</em> package provides it.
		</li>
	</ul>

	<p>
		The two formulas, as AnCiR computes them. For the Rayleigh test, n is the number of phases and R
		their mean resultant length:
	</p>
	<Formula tex={_texRayleigh} />
	<p>
		For the Watson-Williams test<sup class="cite"
			><a href="#ref-38">[38]</a><a href="#ref-12">[12]</a><a href="#ref-65">[65]</a></sup
		>
		with k groups and N phases in all: R<sub>j</sub> is the <em>resultant length</em> of group j
		(its number of phases times its mean resultant length), R is the resultant length of all N
		phases taken as one sample, and κ̂ is the concentration estimated from ΣR<sub>j</sub>/N. If the
		groups share a mean phase, pooling them loses nothing and ΣR<sub>j</sub> − R is small; the more their
		mean phases differ, the more the pooled arrows cancel and the larger F becomes. K is a correction
		factor close to 1 for well clustered data:
	</p>
	<Formula tex={_texWW} />

	<AnCiRBox
		title="Circular Statistics in AnCiR"
		tip="Never use a standard unpaired t-test to compare acrophase times between groups. Use the Watson-Williams test (the circular analogue of the t-test). A 23:00 acrophase and a 01:00 acrophase are only 2 hours apart circularly, but would appear 22 hours apart to a linear test."
	>
		<p>
			AnCiR has a dedicated circular-statistics stack. Add these nodes from the <strong
				>node palette</strong
			>
			(the <strong>+</strong> button, top-right):
		</p>
		<ol>
			<li>
				Fit a <strong>Cosinor</strong> node (Fitting family) per group to obtain each subject's
				<strong>acrophase</strong>; the acrophase output port carries one value per subject.
			</li>
			<li>
				Wire those acrophase columns into the <strong>Rayleigh test</strong> node (Analysis family).
				Set <strong>Unit</strong> to <strong>Clock hours</strong> and the
				<strong>Period (h)</strong>
				to 24 h. It reports the mean resultant length <strong>R</strong>, <strong>z</strong>, and
				the Rayleigh
				<strong>p-value</strong>
				per column (is there a preferred phase at all?), and (with
				<strong>Also run Watson-Williams test</strong>
				ticked) an <strong>F</strong> and p-value for whether the groups share the same mean phase.
			</li>
			<li>
				For a visual summary, wire the same acrophase columns into the <strong
					>Circular phase plot</strong
				> (Plots family): each group appears as a coloured cluster on a 24-hour clock with its mean-resultant
				vector, with optional rose wedges and the Watson-Williams test overlaid.
			</li>
		</ol>
		<DemoLink
			session="sessions/demos/demo-workflow-phase-groups.json"
			label="Open the phase-groups example in AnCiR"
		/>
	</AnCiRBox>
	<ChapterExamples chapter="ch12" />
</ChapterSection>
