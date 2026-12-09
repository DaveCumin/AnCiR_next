<script>
	import { onMount } from 'svelte';

	const STEPS = [
		{
			active: [],
			text: 'Overview: the mammalian TTFL operates across the cytoplasm and nucleus over ~24 hours. Click <em>Next</em> to step through each component.'
		},
		{
			active: ['mol-cb'],
			text: '<strong>Step 1: CLOCK : BMAL1 heterodimer.</strong> In the nucleus, the CLOCK and BMAL1 proteins pair up (heterodimerize) via their PAS domains. This dimer is the positive arm of the clock.'
		},
		{
			active: ['mol-cb', 'mol-ebox'],
			text: '<strong>Step 2: E-box binding &amp; transcription.</strong> The CLOCK:BMAL1 dimer binds E-box enhancer elements (CACGTG) in the promoters of the <em>Per1/2/3</em> and <em>Cry1/2</em> genes, driving their transcription. <em>Per</em> and <em>Cry</em> mRNA accumulates in the cytoplasm.'
		},
		{
			active: ['mol-cb', 'mol-ebox', 'mol-percry'],
			text: '<strong>Step 3: PER &amp; CRY protein synthesis.</strong> The mRNA is translated in the cytoplasm to produce PER and CRY proteins. Protein accumulation is delayed by several hours relative to mRNA; this delay is critical for the ~24 h period.'
		},
		{
			active: ['mol-cb', 'mol-ebox', 'mol-percry', 'mol-tim'],
			text: '<strong>Step 4: CK1&delta;/&epsilon; times PER.</strong> Casein kinase 1&delta;/&epsilon; phosphorylates PER, controlling its stability and the timing of its nuclear entry, a key part of the ~24 h delay. In mammals, light resets the clock not by acting here but via the retina, which acutely <em>induces Per transcription</em> in the SCN.'
		},
		{
			active: ['mol-cb', 'mol-ebox', 'mol-percry', 'mol-tim', 'mol-complex'],
			text: '<strong>Step 5: PER : CRY repressive complex.</strong> PER and CRY proteins associate in the cytoplasm, then translocate together into the nucleus as a repressive complex.'
		},
		{
			active: ['mol-cb', 'mol-ebox', 'mol-percry', 'mol-tim', 'mol-complex', 'mol-inhibit'],
			text: '<strong>Step 6: Negative feedback (inhibition).</strong> Inside the nucleus, the PER:CRY complex directly inhibits CLOCK:BMAL1 transcriptional activity, switching off its own production. As PER and CRY are gradually degraded (after phosphorylation by CK1&delta;/&epsilon;), the inhibition lifts and the cycle begins again.'
		},
		{
			active: [
				'mol-cb',
				'mol-ebox',
				'mol-percry',
				'mol-tim',
				'mol-complex',
				'mol-inhibit',
				'mol-ror'
			],
			text: '<strong>Step 7: Secondary stabilising loop (ROR&alpha; / REV-ERB&alpha;).</strong> CLOCK:BMAL1 also drives expression of <em>Ror</em> and <em>Rev-erb</em> genes. ROR&alpha; activates <em>Bmal1</em> transcription; REV-ERB&alpha; represses it. This interlocking loop sharpens the oscillation and confers robustness.'
		}
	];

	const TOTAL_STEPS = STEPS.length;
	const GROUPS = [
		'mol-cb',
		'mol-ebox',
		'mol-percry',
		'mol-tim',
		'mol-complex',
		'mol-inhibit',
		'mol-ror'
	];

	let step = 0,
		autoPlaying = false,
		autoTimer = null;
	let stepText, stepInd, btnAuto;

	function applyStep(s) {
		step = Math.max(0, Math.min(s, TOTAL_STEPS - 1));
		const current = STEPS[step];
		GROUPS.forEach((id) => {
			const el = document.getElementById(id);
			if (!el) return;
			el.style.opacity = current.active.includes(id) ? '1' : '0.08';
		});
		// eslint-disable-next-line svelte/no-dom-manipulating -- imperative animation transport; these label/button nodes are written by the rAF loop, not rendered by Svelte
		stepText.innerHTML = current.text;
		// eslint-disable-next-line svelte/no-dom-manipulating -- imperative animation transport; these label/button nodes are written by the rAF loop, not rendered by Svelte
		stepInd.textContent = `Step ${step + 1} / ${TOTAL_STEPS}`;
	}

	function molNext() {
		applyStep(step + 1);
	}
	function molPrev() {
		applyStep(step - 1);
	}

	function molReset() {
		molAutoToggle(false);
		applyStep(0);
	}

	function molAutoToggle(forceOff) {
		if (forceOff === false || autoPlaying) {
			autoPlaying = false;
			clearInterval(autoTimer);
			// eslint-disable-next-line svelte/no-dom-manipulating -- imperative animation transport; these label/button nodes are written by the rAF loop, not rendered by Svelte
			btnAuto.textContent = '▶ Auto-advance';
		} else {
			autoPlaying = true;
			// eslint-disable-next-line svelte/no-dom-manipulating -- imperative animation transport; these label/button nodes are written by the rAF loop, not rendered by Svelte
			btnAuto.textContent = '⏸ Pause';
			autoTimer = setInterval(() => {
				if (step >= TOTAL_STEPS - 1) {
					clearInterval(autoTimer);
					autoPlaying = false;
					// eslint-disable-next-line svelte/no-dom-manipulating -- imperative animation transport; these label/button nodes are written by the rAF loop, not rendered by Svelte
					btnAuto.textContent = '▶ Auto-advance';
					return;
				}
				molNext();
			}, 2800);
		}
	}

	onMount(() => {
		applyStep(0);
		return () => {
			clearInterval(autoTimer);
		};
	});
</script>

<div class="anim-embed">
	<div id="mol-wrap">
		<svg id="mol-svg" viewBox="0 0 720 460" xmlns="http://www.w3.org/2000/svg">
			<defs>
				<marker id="ar-green" markerWidth="7" markerHeight="7" refX="6" refY="3" orient="auto"
					><path d="M0,0 L7,3 L0,6 Z" fill="#137333" /></marker
				>
				<marker id="ar-gold" markerWidth="7" markerHeight="7" refX="6" refY="3" orient="auto"
					><path d="M0,0 L7,3 L0,6 Z" fill="#e6a817" /></marker
				>
				<marker id="ar-navy" markerWidth="7" markerHeight="7" refX="6" refY="3" orient="auto"
					><path d="M0,0 L7,3 L0,6 Z" fill="#003b71" /></marker
				>
				<marker id="ar-blue" markerWidth="7" markerHeight="7" refX="6" refY="3" orient="auto"
					><path d="M0,0 L7,3 L0,6 Z" fill="#4a90d9" /></marker
				>
				<marker id="ar-red" markerWidth="7" markerHeight="7" refX="6" refY="3" orient="auto"
					><path d="M0,0 L7,3 L0,6 Z" fill="#c5221f" /></marker
				>
				<marker id="ar-purple" markerWidth="7" markerHeight="7" refX="6" refY="3" orient="auto"
					><path d="M0,0 L7,3 L0,6 Z" fill="#7c3aed" /></marker
				>
				<marker id="ar-gray" markerWidth="7" markerHeight="7" refX="6" refY="3" orient="auto"
					><path d="M0,0 L7,3 L0,6 Z" fill="#6b7280" /></marker
				>
				<marker id="ar-inhibit" markerWidth="6" markerHeight="8" refX="4" refY="4" orient="auto"
					><rect x="3" y="0" width="2" height="8" fill="#c5221f" /></marker
				>
			</defs>

			<!-- Layout: the loop runs anticlockwise. CLOCK:BMAL1 (nucleus) binds the E-box;
			     transcription rises on the right to the mRNA; translation gives PER and CRY;
			     CK1 phosphorylates PER; PER:CRY forms on the left, enters the nucleus and
			     inhibits CLOCK:BMAL1. The ROR/REV-ERB loop sits bottom left, acting on Bmal1.
			     No label crosses a line or a box. -->
			<!-- compartments -->
			<rect x="0" y="280" width="720" height="180" fill="#eaf2fb" opacity="0.7" />
			<line
				x1="0"
				y1="280"
				x2="720"
				y2="280"
				stroke="#4a90d9"
				stroke-width="2"
				stroke-dasharray="10,5"
			/>
			<text
				x="12"
				y="272"
				font-size="11"
				font-weight="bold"
				font-family="Inter,sans-serif"
				fill="#6b7280"
				letter-spacing="0.04em">CYTOPLASM</text
			>
			<text
				x="12"
				y="300"
				font-size="11"
				font-weight="bold"
				font-family="Inter,sans-serif"
				fill="#6b7280"
				letter-spacing="0.04em">NUCLEUS</text
			>

			<!-- STEP 1: CLOCK:BMAL1 heterodimer -->
			<g id="mol-cb" class="mol-group" opacity="0.1">
				<rect x="300" y="330" width="70" height="32" rx="5" fill="#003b71" />
				<text
					x="335"
					y="350.32"
					text-anchor="middle"
					fill="white"
					font-size="12"
					font-weight="bold"
					font-family="Inter,sans-serif">CLOCK</text
				>
				<rect x="380" y="330" width="70" height="32" rx="5" fill="#4a90d9" />
				<text
					x="415"
					y="350.32"
					text-anchor="middle"
					fill="white"
					font-size="12"
					font-weight="bold"
					font-family="Inter,sans-serif">BMAL1</text
				>
				<text
					x="415"
					y="322"
					text-anchor="middle"
					font-size="11"
					font-family="Inter,sans-serif"
					fill="#c8962e">heterodimer</text
				>
			</g>

			<!-- STEP 2: E-box binding and transcription -->
			<g id="mol-ebox" class="mol-group" opacity="0.1">
				<line
					x1="452"
					y1="346"
					x2="486"
					y2="346"
					stroke="#c8962e"
					stroke-width="1.8"
					marker-end="url(#ar-gold)"
				/>
				<text
					x="469"
					y="340"
					text-anchor="middle"
					font-size="10"
					font-family="Inter,sans-serif"
					fill="#c8962e">binds</text
				>
				<rect x="490" y="334" width="60" height="24" rx="5" fill="#c8962e" />
				<text
					x="520"
					y="349.6"
					text-anchor="middle"
					fill="white"
					font-size="10"
					font-weight="bold"
					font-family="Inter,sans-serif">E-BOX</text
				>
				<line
					x1="520"
					y1="332"
					x2="520"
					y2="258"
					stroke="#16a34a"
					stroke-width="1.8"
					stroke-dasharray="5,3"
					marker-end="url(#ar-green)"
				/>
				<text
					x="528"
					y="300"
					text-anchor="start"
					font-size="11"
					font-family="Inter,sans-serif"
					fill="#15803d">transcription</text
				>
				<rect
					x="472"
					y="226"
					width="96"
					height="28"
					rx="4"
					fill="#dcfce7"
					stroke="#16a34a"
					stroke-width="1.2"
				/>
				<text
					x="520"
					y="244"
					text-anchor="middle"
					fill="#15803d"
					font-size="10"
					font-weight="bold"
					font-family="Inter,sans-serif"
					><tspan font-style="italic">Per</tspan> / <tspan font-style="italic">Cry</tspan> mRNA</text
				>
			</g>

			<!-- STEP 3: PER and CRY proteins (translation) -->
			<g id="mol-percry" class="mol-group" opacity="0.1">
				<rect x="400" y="110" width="60" height="28" rx="5" fill="#16a34a" />
				<text
					x="430"
					y="128.32"
					text-anchor="middle"
					fill="white"
					font-size="12"
					font-weight="bold"
					font-family="Inter,sans-serif">PER</text
				>
				<rect x="400" y="160" width="60" height="28" rx="5" fill="#c8962e" />
				<text
					x="430"
					y="178.32"
					text-anchor="middle"
					fill="white"
					font-size="12"
					font-weight="bold"
					font-family="Inter,sans-serif">CRY</text
				>
				<line
					x1="500"
					y1="225"
					x2="464"
					y2="130"
					stroke="#16a34a"
					stroke-width="1.5"
					marker-end="url(#ar-green)"
				/>
				<line
					x1="512"
					y1="225"
					x2="464"
					y2="178"
					stroke="#16a34a"
					stroke-width="1.5"
					marker-end="url(#ar-green)"
				/>
				<text
					x="500"
					y="200"
					text-anchor="start"
					font-size="11"
					font-family="Inter,sans-serif"
					fill="#6b7280">translation</text
				>
			</g>

			<!-- STEP 4: CK1 phosphorylates PER -->
			<g id="mol-tim" class="mol-group" opacity="0.1">
				<rect x="400" y="40" width="60" height="28" rx="5" fill="#7c3aed" />
				<text
					x="430"
					y="57.96"
					text-anchor="middle"
					fill="white"
					font-size="11"
					font-weight="bold"
					font-family="Inter,sans-serif">CK1&#948;/&#949;</text
				>
				<line
					x1="430"
					y1="70"
					x2="430"
					y2="106"
					stroke="#7c3aed"
					stroke-width="1.5"
					stroke-dasharray="4,3"
					marker-end="url(#ar-purple)"
				/>
				<text
					x="440"
					y="92"
					text-anchor="start"
					font-size="11"
					font-family="Inter,sans-serif"
					fill="#7c3aed">phosphorylates PER</text
				>
			</g>

			<!-- STEP 5: PER:CRY complex and nuclear entry -->
			<g id="mol-complex" class="mol-group" opacity="0.1">
				<rect x="250" y="135" width="88" height="30" rx="5" fill="#1a202c" />
				<text
					x="294"
					y="153.96"
					text-anchor="middle"
					fill="white"
					font-size="11"
					font-weight="bold"
					font-family="Inter,sans-serif">PER : CRY</text
				>
				<line
					x1="398"
					y1="124"
					x2="342"
					y2="145"
					stroke="#1a202c"
					stroke-width="1.5"
					marker-end="url(#ar-navy)"
				/>
				<line
					x1="398"
					y1="174"
					x2="342"
					y2="157"
					stroke="#1a202c"
					stroke-width="1.5"
					marker-end="url(#ar-navy)"
				/>
				<line
					x1="294"
					y1="167"
					x2="294"
					y2="284"
					stroke="#1a202c"
					stroke-width="2"
					stroke-dasharray="5,3"
					marker-end="url(#ar-navy)"
				/>
				<text
					x="302"
					y="225"
					text-anchor="start"
					font-size="11"
					font-family="Inter,sans-serif"
					fill="#1a202c">enters the nucleus</text
				>
			</g>

			<!-- STEP 6: negative feedback -->
			<g id="mol-inhibit" class="mol-group" opacity="0.1">
				<path
					d="M 294 289 C 294 310 335 302 335 325"
					stroke="#dc2626"
					stroke-width="2"
					stroke-dasharray="6,3"
					fill="none"
					marker-end="url(#ar-inhibit)"
				/>
				<text
					x="288"
					y="318"
					text-anchor="end"
					font-size="10.5"
					font-weight="bold"
					font-family="Inter,sans-serif"
					fill="#dc2626">inhibits CLOCK:BMAL1</text
				>
			</g>

			<!-- STEP 7: ROR&#945; / REV-ERB&#945; loop on Bmal1 -->
			<g id="mol-ror" class="mol-group" opacity="0.1">
				<text
					x="95"
					y="374"
					text-anchor="middle"
					font-size="11"
					font-family="Inter,sans-serif"
					fill="#6b7280">secondary loop</text
				>
				<rect x="60" y="382" width="70" height="28" rx="5" fill="#0073cf" />
				<text
					x="95"
					y="400.32"
					text-anchor="middle"
					fill="white"
					font-size="12"
					font-weight="bold"
					font-family="Inter,sans-serif">ROR&#945;</text
				>
				<rect x="60" y="420" width="80" height="28" rx="5" fill="#7c3aed" />
				<text
					x="100"
					y="437.78"
					text-anchor="middle"
					fill="white"
					font-size="10.5"
					font-weight="bold"
					font-family="Inter,sans-serif">REV-ERB&#945;</text
				>
				<line
					x1="132"
					y1="396"
					x2="396"
					y2="365"
					stroke="#0073cf"
					stroke-width="1.5"
					marker-end="url(#ar-blue)"
				/>
				<text
					x="205"
					y="379"
					text-anchor="middle"
					font-size="11"
					font-family="Inter,sans-serif"
					fill="#0073cf">activates <tspan font-style="italic">Bmal1</tspan></text
				>
				<line
					x1="142"
					y1="434"
					x2="418"
					y2="366"
					stroke="#7c3aed"
					stroke-width="1.5"
					marker-end="url(#ar-inhibit)"
				/>
				<text
					x="255"
					y="437"
					text-anchor="middle"
					font-size="11"
					font-family="Inter,sans-serif"
					fill="#7c3aed">represses <tspan font-style="italic">Bmal1</tspan></text
				>
			</g>
		</svg>
	</div>

	<div class="mol-step-text" bind:this={stepText}></div>

	<div class="mol-nav">
		<button class="mol-step-btn" onclick={molPrev}>&larr; Prev</button>
		<div class="step-indicator" bind:this={stepInd}>Step 1 / 8</div>
		<button class="mol-step-btn" onclick={molNext}>Next &rarr;</button>
	</div>

	<div class="controls" style="justify-content: center; gap: 0.75rem; margin-top: 0.5rem">
		<button class="btn" bind:this={btnAuto} onclick={() => molAutoToggle()}
			>&#9654; Auto-advance</button
		>
		<button class="btn secondary" onclick={molReset}>&#8634; Reset</button>
	</div>
</div>

<style>
	#mol-wrap {
		position: relative;
		width: 100%;
		max-width: 720px;
		margin: 0 auto;
	}
	#mol-svg {
		width: 100%;
		height: auto;
		display: block;
	}
	:global(.mol-group) {
		transition: opacity 0.6s ease;
	}
</style>
