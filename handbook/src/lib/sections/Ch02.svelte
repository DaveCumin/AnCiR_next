<script>
	import ChapterExamples from '$lib/components/ChapterExamples.svelte';
	import ChapterSection from '$lib/components/ChapterSection.svelte';
	import HistoricalContext from '$lib/components/HistoricalContext.svelte';
	import WarnBox from '$lib/components/WarnBox.svelte';
	import AnCiRBox from '$lib/components/AnCiRBox.svelte';
	import DemoLink from '$lib/components/DemoLink.svelte';
	import NyquistAnim from '../animations/NyquistAnim.svelte';
	import ResolutionAnim from '../animations/ResolutionAnim.svelte';
</script>

<ChapterSection id="ch2" num="Chapter 2" title="Data Collection">
	<HistoricalContext
		entries={[
			{
				year: 1926,
				text: 'Maynard Johnson pioneers quantitative locomotor activity recording in rodents, publishing one of the first recognisably modern actograms of wild mice.<sup class="cite"><a href="#ref-24">[24]</a></sup>'
			},
			{
				year: '1930s–60s',
				text: 'The Esterline-Angus event recorder enables continuous paper-tape recordings of animal activity.'
			},
			{
				year: '1980s–90s',
				text: 'Wrist actigraphy devices emerge for human circadian research.'
			},
			{
				year: '2000s–present',
				text: 'Miniaturised wearables and smartphone-based sensing dramatically expand scale and ecological validity.'
			}
		]}
	/>

	<h3 class="section-head">Types of Chronobiological Data</h3>
	<ul>
		<li>
			<strong>Locomotor activity</strong>: running wheel counts, accelerometry, infrared beam
			breaks.
		</li>
		<li>
			<strong>Sleep-wake state</strong>: polysomnography (PSG), actigraphy, video scoring.
		</li>
		<li>
			<strong>Physiological signals</strong>: core body temperature (CBT), heart rate, blood
			pressure.
		</li>
		<li>
			<strong>Hormonal markers</strong>: cortisol, melatonin, insulin, growth hormone at multiple
			time points.
		</li>
		<li>
			<strong>Gene/protein expression</strong>: qPCR, RNA-seq, proteomics time-courses.
		</li>
	</ul>

	<h3 class="section-head">Sampling Considerations</h3>
	<p>
		The <a class="gloss" href="#gloss-nyquist"><strong>Nyquist-Shannon sampling theorem</strong></a
		><sup class="cite"><a href="#ref-15">[15]</a>,<a href="#ref-16">[16]</a></sup>
		(the rule that to detect a rhythm, you need to sample more than twice as often as it repeats) states
		that to represent a rhythm of period τ, the sampling interval must be
		<strong>strictly less than τ/2</strong>. Sampling at exactly τ/2 is the failure case: depending
		on phase, a sinusoid sampled twice per cycle can appear to have zero amplitude. Nyquist is a
		noiseless, infinite-record limit and is a <strong>floor, not a target</strong>: to estimate
		amplitude and phase reliably from a real, noisy, finite record, aim for at least 8–12 samples
		per cycle. Equally important, components <em>faster</em> than half the sampling rate do not
		vanish. They <strong>alias</strong> into lower frequencies and can masquerade as circadian
		signal, so sample fast enough to cover the ultradian components too, or filter before
		down-sampling. For circadian rhythms, 1–4 hourly sampling is standard for hormone assays. A
		wearable accelerometer samples much faster (typically 10 to 100 Hz) and summarises the signal
		into one activity value per
		<strong>epoch</strong> (for example 30 s or 60 s); the sampling frequency and the epoch length
		are two different settings, and both should be reported (Tonon et al. 2026<sup class="cite"
			><a href="#ref-68">[68]</a></sup
		>, pp. 5-6).
	</p>

	<div class="anim-anchor" id="anim-nyquist">
		<NyquistAnim height="600px" />
	</div>

	<p>
		Use the <strong>First sample at</strong> control with T<sub>s</sub> = 12 h to see the failure case:
		starting at a peak, the samples alternate between the peak and the trough and keep the full amplitude;
		starting 6 h later, every sample lands on a zero crossing and the record looks flat. The two records
		differ only in when sampling began.
	</p>

	<p>
		Sampling rate is not the only limit. How finely a periodogram can tell two nearby periods apart
		is set by the <strong>length of the record</strong>, T: two periods near τ separate only once
		their difference is at least about τ²/T. To separate 24.0 h from 24.8 h takes about 24²/0.8 =
		720 h, 30 days. The same number is the time the two rhythms take to drift a whole cycle apart
		(their beat), so a record shorter than one beat cannot show two peaks, however often it is
		sampled.
	</p>

	<div class="anim-anchor" id="anim-resolution">
		<ResolutionAnim height="580px" />
	</div>

	<WarnBox title="Sparse Sampling">
		<p>
			With fewer than ~6 samples per 24-hour cycle, or clearly irregular timestamps, the <a
				class="gloss"
				href="#gloss-chi-squared-periodogram">χ² periodogram</a
			>
			and <a class="gloss" href="#gloss-fft">FFT</a> become unusable. The
			<a class="gloss" href="#gloss-lomb-scargle">Lomb-Scargle periodogram</a> and
			<a class="gloss" href="#gloss-cosinor">cosinor</a>
			regression tolerate irregular and incomplete sampling, but neither
			<em>rescues genuinely sparse data</em>: no method recovers information that was never sampled.
			With sparse data, fixed-period cosinor (assuming τ = 24 h) can still estimate amplitude and
			acrophase, but period estimation should not be attempted. For reliable period estimation, aim
			for at least
			<strong>7 complete cycles, preferably 10–14</strong>; six-day records can give χ² periodogram
			errors up to 0.5 h.
		</p>
	</WarnBox>

	<h3 class="section-head">File Formats</h3>
	<p>
		AnCiR accepts <strong>CSV</strong>, <strong>Excel (.xlsx)</strong> and
		<strong>AWD</strong> actigraphy files. The minimum requirement is a timestamp column and one or more
		data columns. Timestamps can be provided as absolute datetime, elapsed time in hours/minutes, or Zeitgeber
		Time (ZT) / Circadian Time (CT).
	</p>
	<p>
		AnCiR works on activity values that are already one per epoch; it does not read raw acceleration
		files. Turning raw acceleration into epoch values involves two separate choices:
		<strong>preprocessing</strong> (calibration, combining the three axes, removing gravity) and the
		<strong>activity metric</strong> computed on each epoch (for example counts, zero-crossing, ENMO
		or MAD). Different metrics give different values from the same recording, so report both
		choices, and the software and version that made them (Tonon et al. 2026<sup class="cite"
			><a href="#ref-68">[68]</a></sup
		>, pp. 4-6). Open tools such as GGIR<sup class="cite"><a href="#ref-69">[69]</a></sup> and
		pyActigraphy<sup class="cite"><a href="#ref-70">[70]</a></sup> do this step; see the recipe
		<a href="#recipes">Import GGIR or pyActigraphy output into AnCiR</a>.
	</p>

	<AnCiRBox title="Importing Data into AnCiR">
		<ol>
			<li>
				Go to <strong>ancir.pages.dev</strong> (no installation needed). A new session opens on the
				<strong>Start a session</strong> screen; <strong>Import data</strong> there goes straight to
				step 4. Otherwise close it to reach the <strong>workflow canvas</strong>, where every step
				of an analysis is a node you wire together.
			</li>
			<li>
				Open the <strong>node palette</strong>: click the <strong>+</strong> button (tooltip
				<em>Add to canvas</em>) at the top-right of the canvas. On an empty canvas you can instead
				click <strong>Click here to add data</strong> and choose <strong>Import a file</strong>.
			</li>
			<li>
				Under <strong>Sources</strong>, choose <strong>Import file</strong> (you can also
				drag-and-drop a <strong>CSV</strong>, <strong>Excel (.xlsx)</strong>
				or <strong>AWD</strong> file straight onto the canvas).
			</li>
			<li>
				In the import dialog, confirm <strong>Has header row</strong>, optionally pick a
				<strong>Sort by</strong>
				column, and tick the columns to bring in. For very large files you can tick
				<strong>Bin data to</strong> at import to down-sample as you load.
			</li>
			<li>
				Each time column has a <strong>time zone</strong> picker beside its format: where the clock
				was. Leave it <strong>As written</strong> if you are not sure; see
				<a href="#time-zones">Time zones and daylight saving</a>.
			</li>
			<li>
				For an <strong>AWD</strong> file the times are built from the start date and start time in
				the file's header. The start time is read in 24-hour form (16:22 or 16:22:05) or 12-hour
				form with AM or PM (09:38:00 AM). If the start date or time cannot be read, the preview
				shows <strong>Check the start of this recording</strong> and says what was assumed, so a recording
				is never silently started at midnight.
			</li>
			<li>
				Click <strong>Confirm import</strong>. Your data appears as a <strong>data node</strong>
				on the canvas, with each column available as an output port to feed into plots and processes.
			</li>
			<li>
				Check that your <strong>time column</strong> was read correctly; times are handled in hours-since-start
				internally, so you don't need to convert them.
			</li>
			<li>
				To explore without your own data, pick one of the <strong>Example sessions</strong> on the
				start screen, use the <strong>Load a session</strong> icon on the left toolbar →
				<strong>Examples</strong>, or open a ready-made example with the button below.
			</li>
		</ol>
		<DemoLink
			session="sessions/classroom/learn-hidden-rhythm.json"
			label="Open a ready-made example session in AnCiR"
		/>
	</AnCiRBox>
	<ChapterExamples chapter="ch2" />
</ChapterSection>
