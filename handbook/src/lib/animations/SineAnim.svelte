<script>
	// The four rhythm parameters, drawn one at a time onto the curve of the book's
	// Figure 1.1 (Chronobiological Data Analysis, fig:parameters):
	//
	//   y(t) = M + A cos(2π (t − φ) / τ),  M = 5, A = 3, φ = 8 h, τ = 24 h
	//
	// Steps: the curve, then MESOR, amplitude, acrophase (time of the peak from
	// t = 0) and period, the same values and marks as the printed figure.
	import { onMount } from 'svelte';
	import {
		C,
		setupCanvas,
		initPalette,
		canvasSize,
		observeResize,
		seekBar
	} from '$lib/animUtils.js';

	let { height = '500px' } = $props();

	// The book's values (Figure 1.1).
	const M = 5,
		A = 3,
		PHI = 8,
		TAU = 24;
	const T_MAX = 48,
		Y_MAX = 10;
	const X_TICKS = [0, 8, 16, 24, 32, 40, 48];
	const Y_TICKS = [0, 2, 5, 8, 10];
	const rhythm = (t) => M + A * Math.cos((2 * Math.PI * (t - PHI)) / TAU);

	// Each step's share of the run: [name, start, end].
	const STEPS = [
		['the curve', 0, 0.24],
		['MESOR', 0.24, 0.42],
		['amplitude', 0.42, 0.6],
		['acrophase', 0.6, 0.8],
		['period', 0.8, 1]
	];
	const stepProgress = (t, i) => {
		const [, a, b] = STEPS[i];
		return t <= a ? 0 : Math.min(1, (t - a) / (b - a));
	};

	// Colours come from the handbook's CSS variables, so the canvas and the
	// legend swatches below are always the same colour.
	const COL = {
		curve: '#04050a',
		mesor: '#c8962e',
		amp: '#2b6cb0',
		acro: '#7c3aed',
		period: '#137333'
	};
	function readColours() {
		const s = getComputedStyle(document.documentElement);
		const v = (name, fallback) => s.getPropertyValue(name).trim() || fallback;
		COL.curve = v('--data1', COL.curve);
		COL.mesor = v('--gold', COL.mesor);
		COL.amp = v('--navy', COL.amp);
		COL.acro = v('--purple', COL.acro);
		COL.period = v('--green', COL.period);
	}

	let prog = 0;
	let playing = false;
	let raf = null;
	let lastTime = null;
	let sineSpeed = 0.8;
	const TOTAL_DUR = 5000;

	let canvas;
	let btnPlay;
	let progFill;
	let stepInd;

	function resize() {
		setupCanvas(canvas);
		draw(prog);
	}

	// A line with an arrowhead at one or both ends.
	function arrow(ctx, x0, y0, x1, y1, colour, both = true) {
		const head = (xa, ya, xb, yb) => {
			const ang = Math.atan2(yb - ya, xb - xa);
			ctx.beginPath();
			ctx.moveTo(xb, yb);
			ctx.lineTo(xb - 8 * Math.cos(ang - 0.4), yb - 8 * Math.sin(ang - 0.4));
			ctx.lineTo(xb - 8 * Math.cos(ang + 0.4), yb - 8 * Math.sin(ang + 0.4));
			ctx.closePath();
			ctx.fill();
		};
		ctx.strokeStyle = colour;
		ctx.fillStyle = colour;
		ctx.lineWidth = 2;
		ctx.beginPath();
		ctx.moveTo(x0, y0);
		ctx.lineTo(x1, y1);
		ctx.stroke();
		head(x0, y0, x1, y1);
		if (both) head(x1, y1, x0, y0);
	}

	// Bold label with a halo in the plot's background colour, so it stays legible
	// where it crosses the curve or a guide line.
	function label(ctx, text, x, y, colour, align = 'center') {
		ctx.font = 'bold 11px Inter,sans-serif';
		ctx.textAlign = align;
		ctx.lineJoin = 'round';
		ctx.lineWidth = 4;
		ctx.strokeStyle = C.bg;
		ctx.strokeText(text, x, y);
		ctx.fillStyle = colour;
		ctx.fillText(text, x, y);
	}

	// The longest of `options` that fits in `maxW` drawing units (label font), so
	// a narrow canvas gets a shorter label instead of one that runs into the curve
	// or off the edge.
	function fit(ctx, options, maxW) {
		ctx.font = 'bold 11px Inter,sans-serif';
		return options.find((o) => ctx.measureText(o).width <= maxW) ?? options[options.length - 1];
	}

	function draw(t) {
		const ctx = canvas.getContext('2d');
		const { W, H } = canvasSize(canvas);
		if (!W || !H) return;
		ctx.clearRect(0, 0, W, H);

		const padL = 58,
			padR = 24,
			padT = 22,
			padB = 48;
		const pW = W - padL - padR;
		const pH = H - padT - padB;
		const X = (h) => padL + (h / T_MAX) * pW;
		const Y = (v) => padT + pH * (1 - v / Y_MAX);

		ctx.fillStyle = C.bg;
		ctx.fillRect(padL, padT, pW, pH);

		// grid and ticks
		ctx.strokeStyle = C.grid;
		ctx.lineWidth = 0.7;
		for (const v of Y_TICKS) {
			ctx.beginPath();
			ctx.moveTo(padL, Y(v));
			ctx.lineTo(padL + pW, Y(v));
			ctx.stroke();
		}
		ctx.strokeStyle = C.axis;
		ctx.lineWidth = 1.2;
		ctx.beginPath();
		ctx.moveTo(padL, padT);
		ctx.lineTo(padL, padT + pH);
		ctx.lineTo(padL + pW, padT + pH);
		ctx.stroke();

		ctx.fillStyle = C.muted;
		ctx.font = '10px Inter,sans-serif';
		ctx.textAlign = 'center';
		for (const h of X_TICKS) {
			ctx.fillText(String(h), X(h), padT + pH + 15);
			ctx.beginPath();
			ctx.moveTo(X(h), padT + pH);
			ctx.lineTo(X(h), padT + pH + 4);
			ctx.stroke();
		}
		ctx.fillText('Time (h)', padL + pW / 2, padT + pH + 34);
		ctx.textAlign = 'right';
		for (const v of Y_TICKS) {
			ctx.fillText(String(v), padL - 7, Y(v) + 3.5);
			ctx.beginPath();
			ctx.moveTo(padL - 4, Y(v));
			ctx.lineTo(padL, Y(v));
			ctx.stroke();
		}
		ctx.save();
		ctx.translate(16, padT + pH / 2);
		ctx.rotate(-Math.PI / 2);
		ctx.textAlign = 'center';
		ctx.fillText('Measured value', 0, 0);
		ctx.restore();

		const [pCurve, pMesor, pAmp, pAcro, pPeriod] = STEPS.map((_, i) => stepProgress(t, i));

		// 1. the curve, drawn left to right
		const drawTo = T_MAX * pCurve;
		if (drawTo > 0) {
			ctx.strokeStyle = COL.curve;
			ctx.lineWidth = 2.5;
			ctx.lineJoin = 'round';
			ctx.beginPath();
			const n = Math.max(2, Math.round(pW * pCurve));
			for (let i = 0; i <= n; i++) {
				const h = (i / n) * drawTo;
				i === 0 ? ctx.moveTo(X(h), Y(rhythm(h))) : ctx.lineTo(X(h), Y(rhythm(h)));
			}
			ctx.stroke();
		}

		// 2. MESOR: the midline
		if (pMesor > 0) {
			ctx.globalAlpha = pMesor;
			ctx.strokeStyle = COL.mesor;
			ctx.lineWidth = 2;
			ctx.setLineDash([9, 5]);
			ctx.beginPath();
			ctx.moveTo(X(0), Y(M));
			ctx.lineTo(X(T_MAX), Y(M));
			ctx.stroke();
			ctx.setLineDash([]);
			// right end, above the line: the curve is below the MESOR from t = 38 h
			const mesorText = fit(ctx, [`MESOR  M = ${M}`, `M = ${M}`], X(T_MAX) - 4 - X(39));
			label(ctx, mesorText, X(T_MAX) - 4, Y(M) - 7, COL.mesor, 'right');
			ctx.globalAlpha = 1;
		}

		// 3. Amplitude: midline to peak, at the second peak (as in the book)
		if (pAmp > 0) {
			ctx.globalAlpha = pAmp;
			ctx.strokeStyle = COL.amp;
			ctx.lineWidth = 1;
			ctx.setLineDash([2, 3]);
			ctx.beginPath();
			ctx.moveTo(X(0), Y(M + A));
			ctx.lineTo(X(T_MAX), Y(M + A));
			ctx.stroke();
			ctx.setLineDash([]);
			const xa = X(PHI + TAU);
			arrow(ctx, xa, Y(M), xa, Y(M + A), COL.amp);
			// Above the dotted peak line, where the curve never reaches (beside the
			// arrow's middle, the falling curve ran through the label).
			const room = X(T_MAX) - (xa + 8);
			const ampText = fit(ctx, [`Amplitude  A = ${A}`, `A = ${A}`], room);
			const ampRight = ctx.measureText(ampText).width <= room;
			label(
				ctx,
				ampText,
				ampRight ? xa + 8 : xa - 8,
				Y(M + A) - 6,
				COL.amp,
				ampRight ? 'left' : 'right'
			);
			ctx.globalAlpha = 1;
		}

		// 4. Acrophase: the time of the peak, measured from t = 0
		if (pAcro > 0) {
			ctx.globalAlpha = Math.min(1, pAcro * 2);
			ctx.strokeStyle = COL.acro;
			ctx.lineWidth = 1.4;
			ctx.setLineDash([2, 3]);
			ctx.beginPath();
			ctx.moveTo(X(PHI), Y(0));
			ctx.lineTo(X(PHI), Y(9));
			ctx.stroke();
			ctx.setLineDash([]);
			// the arrow grows from t = 0 to the peak
			const grow = Math.min(1, pAcro * 1.6);
			const xEnd = X(PHI * grow);
			if (grow > 0.02) arrow(ctx, X(0), Y(9), xEnd, Y(9), COL.acro, grow >= 1);
			// the peak itself
			ctx.fillStyle = COL.acro;
			ctx.beginPath();
			ctx.arc(X(PHI), Y(M + A), 4.5, 0, Math.PI * 2);
			ctx.fill();
			if (grow >= 1) {
				label(
					ctx,
					fit(
						ctx,
						[
							`Acrophase  φ = ${PHI} h  (time of the peak, from t = 0)`,
							`Acrophase  φ = ${PHI} h  (peak time)`,
							`φ = ${PHI} h`
						],
						X(T_MAX) - X(0) - 8
					),
					X(0) + 4,
					Y(9) - 8,
					COL.acro,
					'left'
				);
			}
			ctx.globalAlpha = 1;
		}

		// 5. Period: one complete cycle, peak to peak
		if (pPeriod > 0) {
			ctx.globalAlpha = Math.min(1, pPeriod * 2);
			const grow = Math.min(1, pPeriod * 1.6);
			const x1 = X(PHI),
				x2 = X(PHI + TAU * grow);
			ctx.strokeStyle = COL.period;
			ctx.lineWidth = 1;
			ctx.setLineDash([2, 3]);
			ctx.beginPath();
			ctx.moveTo(X(PHI + TAU), Y(0));
			ctx.lineTo(X(PHI + TAU), Y(M + A));
			ctx.stroke();
			ctx.setLineDash([]);
			if (grow > 0.02) arrow(ctx, x1, Y(1), x2, Y(1), COL.period, grow >= 1);
			if (grow >= 1) {
				// Centred over the trough while the plot is tall enough to clear it;
				// on a short plot the label (11 px tall) would touch the trough at
				// t = 20 h, so it moves right, over the rising flank, and shortens.
				const tall = Y(1) - 8 - 11 > Y(M - A) + 2;
				const periodText = tall
					? fit(ctx, [`Period  τ = ${TAU} h`, `τ = ${TAU} h`], x2 - x1 - 8)
					: `τ = ${TAU} h`;
				const periodX = tall ? (x1 + x2) / 2 : X(27);
				label(ctx, periodText, periodX, Y(1) - 8, COL.period);
			}
			ctx.globalAlpha = 1;
		}

		progFill.style.width = t * 100 + '%';
		const step = STEPS.findIndex(([, , b]) => t < b);
		const i = step < 0 ? STEPS.length - 1 : step;
		// eslint-disable-next-line svelte/no-dom-manipulating -- imperative animation transport; these label/button nodes are written by the rAF loop, not rendered by Svelte
		stepInd.textContent = `Step ${i + 1} / ${STEPS.length}: ${STEPS[i][0]}`;
	}

	function animate(ts) {
		if (!playing) return;
		if (lastTime === null) lastTime = ts;
		const dt = ts - lastTime;
		lastTime = ts;
		prog = Math.min(1, prog + (dt / TOTAL_DUR) * sineSpeed);
		draw(prog);
		if (prog >= 1) {
			playing = false;
			// eslint-disable-next-line svelte/no-dom-manipulating -- imperative animation transport; these label/button nodes are written by the rAF loop, not rendered by Svelte
			btnPlay.textContent = '▶ Play';
			return;
		}
		raf = requestAnimationFrame(animate);
	}

	function sineToggle() {
		if (prog >= 1) sineReset();
		playing = !playing;
		// eslint-disable-next-line svelte/no-dom-manipulating -- imperative animation transport; these label/button nodes are written by the rAF loop, not rendered by Svelte
		btnPlay.textContent = playing ? '⏸ Pause' : '▶ Play';
		if (playing) {
			lastTime = null;
			raf = requestAnimationFrame(animate);
		} else cancelAnimationFrame(raf);
	}

	function sineReset() {
		playing = false;
		cancelAnimationFrame(raf);
		prog = 0;
		lastTime = null;
		// eslint-disable-next-line svelte/no-dom-manipulating -- imperative animation transport; these label/button nodes are written by the rAF loop, not rendered by Svelte
		btnPlay.textContent = '▶ Play';
		draw(0);
	}

	function sineSeek(p) {
		prog = p;
		draw(prog);
	}

	onMount(() => {
		initPalette();
		readColours();
		resize();
		const stopResize = observeResize([canvas], resize);
		return () => {
			stopResize();
			cancelAnimationFrame(raf);
		};
	});
</script>

<div class="anim-embed" style:--anim-h={height}>
	<div class="viz-row one-col">
		<div class="chart-panel">
			<h3>The Four Parameters of a Rhythm</h3>
			<p class="sine-eq">
				<i>y</i>(<i>t</i>) = <i>M</i> + <i>A</i> cos(2&pi;(<i>t</i> &minus; <i>&phi;</i>) /
				<i>&tau;</i>), with <i>M</i> = 5, <i>A</i> = 3, <i>&phi;</i> = 8 h, <i>&tau;</i> = 24 h
			</p>
			<canvas bind:this={canvas}></canvas>
		</div>
	</div>

	<div class="legend">
		<div class="legend-item">
			<div class="legend-swatch" style="background: var(--data1); height: 3px;"></div>
			Rhythm
		</div>
		<div class="legend-item">
			<div class="legend-swatch" style="background: var(--gold);"></div>
			MESOR (M)
		</div>
		<div class="legend-item">
			<div class="legend-swatch" style="background: var(--navy);"></div>
			Amplitude (A)
		</div>
		<div class="legend-item">
			<div class="legend-swatch" style="background: var(--purple);"></div>
			Acrophase (&phi;)
		</div>
		<div class="legend-item">
			<div class="legend-swatch" style="background: var(--green);"></div>
			Period (&tau;)
		</div>
	</div>

	<div class="controls">
		<button class="btn" bind:this={btnPlay} onclick={sineToggle}>&#9654; Play</button>
		<button class="btn secondary" onclick={sineReset}>&#8634; Reset</button>
		<div class="progress-wrap" use:seekBar={{ onseek: sineSeek }}>
			<div class="progress-fill" bind:this={progFill}></div>
		</div>
		<div class="speed-wrap">
			<span>Speed</span>
			<input
				type="range"
				aria-label="Animation speed"
				min="0.1"
				max="4"
				step="0.05"
				value="0.8"
				oninput={(e) => {
					sineSpeed = +e.target.value;
				}}
			/>
		</div>
		<div class="step-indicator" bind:this={stepInd}>Step 1 / 5: the curve</div>
	</div>
</div>

<style>
	.sine-eq {
		margin: 0 0 6px;
		text-align: center;
		font-size: 0.82rem;
		color: var(--text);
		font-family: 'Times New Roman', Times, serif;
		flex-shrink: 0;
	}
</style>
