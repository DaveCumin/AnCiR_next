// The standalone presentation pages built into <build>/animations/ by
// scripts/build-animations.mjs, one page per entry, plus an index.
//
// Each entry mounts the SAME component the handbook chapter mounts, with the
// same props the chapter passes, so a standalone page cannot drift from the
// handbook: there is no second copy of any animation's code. `props` mirror
// the chapter's usage (the height is the handbook's; the standalone shell
// measures the handbook layout at that height, then lets the graphic fill the
// window while keeping those proportions).
//
// Every component in src/lib/animations/ must either appear here or be listed
// in NOT_ANIMATIONS; the build fails otherwise, so a new animation cannot
// silently miss its presentation page.
//
// STABLE LINKS. The book (Chronobiological Data Analysis) prints
// https://ancir.pages.dev/animations/<slug>.html for these pages, so a slug is
// a published URL: never rename or remove one. published-slugs.json pins every
// slug ever published; the build and the root test suite
// (src/lib/_demos/handbookAnimationLinks.test.js) fail if one goes missing.
// An embedded animation also has an in-page anchor, handbook.html#anim-<slug>,
// from the wrapper <div class="anim-anchor" id="anim-<slug>"> around it in its
// section file.
//
// Fields:
//   slug       the page name and anchor suffix (published; see above)
//   component  the file in src/lib/animations/
//   props      the props the handbook chapter passes (the test checks they match)
//   title, blurb  shown on the page and on animations/index.html
//   where      the place in the HANDBOOK (its own chapter numbers)
//   embedded   true if a handbook section shows it (and so has #anim-<slug>)
//   book       where the BOOK uses it, by the book's LaTeX labels rather than
//              chapter or figure numbers (which move between editions):
//              [{ chapter: 'ch:<label>', places: ['fig:...', 'sec:...'] }]

export const ANIMATIONS = [
	{
		slug: 'sine',
		component: 'SineAnim',
		props: { height: '500px' },
		title: 'The four parameters of a rhythm',
		where: 'Chapter 1: Introduction',
		blurb:
			"MESOR, amplitude, acrophase and period, drawn one at a time onto y = M + A cos(2π(t − φ)/τ) with the book's values (M = 5, A = 3, φ = 8 h, τ = 24 h).",
		embedded: true,
		book: [{ chapter: 'ch:introduction', places: ['fig:parameters', 'sec:four-parameters'] }]
	},
	{
		slug: 'molecular',
		component: 'MolecularAnim',
		props: {},
		title: 'The molecular clock',
		where: 'Chapter 1: Introduction',
		blurb: 'The mammalian transcription-translation feedback loop, step by step.',
		embedded: true,
		book: [
			{ chapter: 'ch:introduction', places: [] },
			{ chapter: 'ch:molecular-clock', places: ['sec:ttfl', 'fig:ch02-ttfl'] }
		]
	},
	{
		slug: 'nyquist',
		component: 'NyquistAnim',
		props: { height: '600px' },
		title: 'Sampling and aliasing (Nyquist)',
		where: 'Chapter 2: Data Collection',
		blurb:
			'A 24 h rhythm sampled ever more sparsely, and the false period that appears. A start-phase control shows that sampling every 12 h catches the peaks or only the zero crossings, depending on when sampling begins.',
		embedded: true,
		book: [
			{
				chapter: 'ch:data-collection',
				places: ['sec:aliasing', 'fig:aliasing', 'fig:alias-periodogram', 'fig:nyquist-phase']
			}
		]
	},
	{
		slug: 'resolution',
		component: 'ResolutionAnim',
		props: { height: '580px' },
		title: 'Record length and resolution',
		where: 'Chapter 2: Data Collection',
		blurb:
			'Two rhythms, 24.0 h and 24.8 h, in one record: lengthen the record or move the second period and watch the periodogram split one merged peak into two once the separation passes τ²/T.',
		embedded: true,
		book: [{ chapter: 'ch:data-collection', places: ['sec:duration', 'fig:two-components'] }]
	},
	{
		slug: 'interpolation',
		component: 'InterpolationAnim',
		props: {},
		title: 'Interpolating across gaps',
		where: 'Chapter 4: Preprocessing',
		blurb: 'Linear interpolation error grows with the length of the gap.',
		embedded: true,
		book: [{ chapter: 'ch:preprocessing', places: ['sec:missing-data'] }]
	},
	{
		slug: 'detrend',
		component: 'DetrendAnim',
		props: {},
		title: 'Detrending',
		where: 'Chapter 4: Preprocessing',
		blurb:
			'Linear, quadratic and exponential (luciferase-like) trends, removed by a polynomial, an exponential fit or a moving average, with the share of the rhythm each method keeps.',
		embedded: true,
		book: [{ chapter: 'ch:preprocessing', places: ['sec:detrending'] }]
	},
	{
		slug: 'binning',
		component: 'BinningAnim',
		props: { height: '500px' },
		title: 'Binning',
		where: 'Chapter 4: Preprocessing',
		blurb:
			'One day of one-minute activity counts with the bin means drawn on top: widen the bins and watch the scatter go, then the bouts.',
		embedded: true,
		book: [{ chapter: 'ch:preprocessing', places: ['sec:binning', 'fig:ch04-binning'] }]
	},
	{
		slug: 'smoothing',
		component: 'SmoothingAnim',
		props: { height: '640px' },
		title: 'Smoothing and the moving-average gain',
		where: 'Chapter 4: Preprocessing',
		blurb:
			'A noisy record with its moving average on top. Change the window, centred or trailing, and read the amplitude kept, sin(πw/τ)/(πw/τ), and the cosinor amplitude and acrophase of the smoothed series.',
		embedded: true,
		book: [
			{ chapter: 'ch:preprocessing', places: ['sec:smoothing', 'fig:ch04-gain'] },
			{ chapter: 'ch:stats', places: ['sec:ch06-smoothing'] }
		]
	},
	{
		slug: 'actogram',
		component: 'ActogramAnim',
		props: { height: '400px' },
		title: 'Building a double-plotted actogram',
		where: 'Chapter 5: Actograms',
		blurb: 'A 7-day recording cut into days and stacked, with a drifting free-running onset.',
		embedded: true,
		book: [{ chapter: 'ch:exploratory', places: ['sec:actogram', 'fig:actogram'] }]
	},
	{
		slug: 'folded-periodogram',
		component: 'FoldedPeriodogramAnim',
		props: {},
		title: 'One fold, three periodograms',
		where: 'Chapter 6: Periodograms',
		blurb:
			'Fold the record at each trial period, then summarise the folded cloud by one cosine (Lomb-Scargle) or by bin means (chi-squared, Enright).',
		embedded: true,
		book: [
			{
				chapter: 'ch:periodicity',
				places: [
					'sec:enright',
					'sec:sokolove-bushell',
					'sec:lomb-scargle',
					'sec:periodogram-comparison',
					'fig:periodogram-compare'
				]
			}
		]
	},
	{
		slug: 'folding',
		component: 'FoldingPeriodogramAnim',
		props: {},
		title: 'Folding periodogram (Enright and chi-squared)',
		where: 'Standalone extra (earlier Chapter 6 figure)',
		blurb: 'Fold, bin, compute the statistic, then sweep the trial period.',
		embedded: false,
		book: [{ chapter: 'ch:periodicity', places: ['sec:enright-hand'] }]
	},
	{
		slug: 'periodogram',
		component: 'PeriodogramAnim',
		props: { height: '600px' },
		title: 'Least-squares periodogram',
		where: 'Standalone extra (earlier Chapter 6 figure)',
		blurb: 'A test sine swept across trial periods; the fit quality traces the periodogram.',
		embedded: false,
		book: [
			{ chapter: 'ch:periodicity', places: ['sec:lomb-scargle'] },
			{ chapter: 'ch:fourier', places: ['sec:dft-vs-ls'] }
		]
	},
	{
		slug: 'fft',
		component: 'FftAnim',
		props: {},
		title: 'Discrete Fourier transform',
		where: 'Chapter 8: Fourier Analysis',
		blurb:
			'Test frequencies compared against a 24 h + 12 h signal, building the magnitude spectrum.',
		embedded: true,
		book: [{ chapter: 'ch:fourier', places: ['fig:fourier-spectrum'] }]
	},
	{
		slug: 'wavelet',
		component: 'WaveletAnim',
		props: { height: '560px' },
		title: 'Continuous wavelet transform',
		where: 'Chapter 8: Fourier Analysis',
		blurb: 'A wavelet slid along the signal at each scale, building the scalogram.',
		embedded: true,
		book: [{ chapter: 'ch:longitudinal', places: ['sec:wavelet', 'fig:ch14-cwt'] }]
	},
	{
		slug: 'correlogram',
		component: 'CorrelogramAnim',
		props: {},
		title: 'Autocorrelation (correlogram)',
		where: 'Chapter 9: Correlograms',
		blurb: 'The signal compared with a lagged copy of itself, lag by lag.',
		embedded: true,
		book: [{ chapter: 'ch:correlation', places: ['sec:reading-correlogram', 'fig:correlogram'] }]
	},
	{
		slug: 'prc',
		component: 'PRCAnim',
		props: { height: '520px' },
		title: 'Constructing a phase response curve',
		where: 'Chapter 10: Phase Response Curves',
		blurb: 'Light pulses at different circadian times, and the phase shifts they cause.',
		embedded: true,
		book: [
			{ chapter: 'ch:molecular-clock', places: ['sec:ch02-prc', 'fig:ch02-prc'] },
			{ chapter: 'ch:longitudinal', places: ['sec:prc', 'fig:ch15-prc'] },
			{ chapter: 'ch:chronopharmacology', places: ['sec:ch15-prc-applied'] }
		]
	},
	{
		slug: 'chi-squared',
		component: 'ChiSquaredAnim',
		props: { stage: 'test' },
		title: 'The chi-squared test',
		where: 'Statistical Foundations',
		blurb: 'Observed against expected counts, and the statistic that measures the gap.',
		embedded: true,
		book: [{ chapter: 'ch:stats', places: ['sec:comparing-groups'] }]
	},
	{
		slug: 'permutation',
		component: 'PermutationAnim',
		props: { height: '520px' },
		title: 'Permutation test',
		where: 'Statistical Foundations',
		blurb:
			'Shuffling the values between the two groups at random (each keeps the colour of its own group) to build the null distribution.',
		embedded: true,
		book: [{ chapter: 'ch:stats', places: ['sec:permutation', 'sec:surrogates'] }]
	},
	{
		slug: 'fdr',
		component: 'FDRAnim',
		props: { height: '500px' },
		title: 'False discovery rate (Benjamini-Hochberg)',
		where: 'Statistical Foundations',
		blurb: 'Sort the p-values, compare each with its rank threshold, and cut.',
		embedded: true,
		book: [
			{ chapter: 'ch:stats', places: ['sec:multiple-testing'] },
			{ chapter: 'ch:periodicity', places: ['sec:omics-fdr'] }
		]
	},
	{
		slug: 'sound',
		component: 'SoundSpectrumAnim',
		props: {},
		title: 'Sound spectrum and spectrogram',
		where: 'Standalone extra (not in a chapter)',
		blurb:
			'Three tones as a waveform, an FFT bar graph and a spectrogram (listen with the sound button; it starts muted), or your microphone live.',
		embedded: false,
		book: [{ chapter: 'ch:fourier', places: [] }]
	}
];

// Components in src/lib/animations/ that deliberately get no standalone page.
export const NOT_ANIMATIONS = {
	WiringDiagram: 'a static SVG diagram of AnCiR node wiring (Quick Start), not an animation'
};

// The book chapters named in `book` above, by LaTeX label, with the chapter
// titles shown on animations/index.html. Titles, not numbers: the book's
// chapter numbers change between editions, its labels and titles rarely do.
export const BOOK_CHAPTERS = {
	'ch:introduction': 'Introduction to Chronobiology',
	'ch:molecular-clock': 'The Molecular and Physiological Clock',
	'ch:data-collection': 'Data Collection and Experimental Design',
	'ch:preprocessing': 'Importing, Managing, and Preprocessing Data',
	'ch:exploratory': 'Exploratory Data Analysis and Visualisation',
	'ch:stats': 'Statistical Foundations',
	'ch:periodicity': 'Periodicity Detection',
	'ch:fourier': 'Frequency-Domain and Fourier Analysis',
	'ch:correlation': 'Correlation and Autocorrelation',
	'ch:longitudinal': 'Longitudinal, Moving-Window, and Dynamic Analysis',
	'ch:chronopharmacology': 'Chronopharmacology, Clinical Applications, and Interventions'
};
