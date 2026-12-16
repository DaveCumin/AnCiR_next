<script>
	import { onMount } from 'svelte';
	import {
		C,
		setupCanvas,
		drawAxes,
		drawHGrid,
		initPalette,
		canvasSize,
		observeResize
	} from '$lib/animUtils.js';
	import { aliasCurve } from '$lib/animMath.js';

	let { height = '500px' } = $props();

	const DURATION = 96; // hours displayed
	const TRUE_PERIOD = 24;
	const NYQUIST_LIMIT = 12; // half the true period
	const MIN_IV = 2;
	const MAX_IV = 28;
	// Fraction along slider where Nyquist limit falls: (12-2)/(28-2)
	const NYQUIST_PCT = (((NYQUIST_LIMIT - MIN_IV) / (MAX_IV - MIN_IV)) * 100).toFixed(2);

	let sampleInterval = $state(4);
	// When the first sample is taken. At exactly two samples per cycle (Ts =
	// 12 h) this alone decides whether the samples catch the peaks or only the
	// zero crossings (book fig:nyquist-phase).
	let startPhase = $state(0);
	let playing = false;
	let raf = null;
	let lastTime = null;
	let sweepSpeed = 1;
	let prog = (4 - MIN_IV) / (MAX_IV - MIN_IV);

	let cTop, cBot, btnPlay;

	// A cosine, as in the book (y = cos(2πt/24) peaks at t = 0), so sampling at
	// exactly the Nyquist interval catches peak, trough, peak... rather than only
	// zero crossings.
	function trueSignal(t) {
		return Math.cos((2 * Math.PI * t) / TRUE_PERIOD);
	}

	function getSamples(T_s) {
		const pts = [];
		for (let t = startPhase; t <= DURATION + 1e-6; t += T_s) {
			pts.push({ t, y: trueSignal(t) });
		}
		return pts;
	}

	// A right-aligned status label on a background patch, so the curve passing
	// under the top-right corner never runs through the text. Uses the current
	// fillStyle for the text.
	function badge(ctx, text, x, y) {
		ctx.font = 'bold 9.5px Inter,sans-serif';
		ctx.textAlign = 'right';
		const w = ctx.measureText(text).width;
		const colour = ctx.fillStyle;
		ctx.fillStyle = C.bg;
		ctx.globalAlpha = 0.9;
		ctx.fillRect(x - w - 4, y - 10, w + 8, 14);
		ctx.globalAlpha = 1;
		ctx.fillStyle = colour;
		ctx.fillText(text, x, y);
	}

	function drawCanvas(canvas, T_s, isTop) {
		const ctx = canvas.getContext('2d');
		const { W, H } = canvasSize(canvas);
		if (!W || !H) return;
		ctx.clearRect(0, 0, W, H);

		const padL = 44,
			padR = 14,
			padT = 22,
			padB = 34;
		const pW = W - padL - padR;
		const pH = H - padT - padB;

		ctx.fillStyle = C.bg;
		ctx.fillRect(padL, padT, pW, pH);
		drawHGrid(ctx, padL, padT, pW, pH, 4);
		drawAxes(ctx, padL, padT, pW, pH, 'Time (h)', '');

		// X labels every 24 h + faint day markers
		ctx.fillStyle = C.muted;
		ctx.font = '9px Inter,sans-serif';
		ctx.textAlign = 'center';
		for (let h = 0; h <= DURATION; h += 24) {
			const x = padL + (h / DURATION) * pW;
			ctx.fillText(h, x, padT + pH + 13);
			if (h > 0) {
				ctx.save();
				ctx.strokeStyle = C.grid;
				ctx.lineWidth = 0.7;
				ctx.setLineDash([3, 3]);
				ctx.beginPath();
				ctx.moveTo(x, padT);
				ctx.lineTo(x, padT + pH);
				ctx.stroke();
				ctx.setLineDash([]);
				ctx.restore();
			}
		}

		// Y labels
		ctx.textAlign = 'right';
		ctx.fillText('+1', padL - 4, padT + 5);
		ctx.fillText('0', padL - 4, padT + pH / 2 + 4);
		ctx.fillText('−1', padL - 4, padT + pH - 1);

		const toX = (t) => padL + (t / DURATION) * pW;
		const toY = (y) => padT + pH / 2 - y * (pH / 2 - 5);
		const samples = getSamples(T_s);

		if (isTop) {
			// ── True signal ──
			ctx.strokeStyle = C.data1;
			ctx.lineWidth = 2;
			ctx.lineJoin = 'round';
			ctx.beginPath();
			for (let i = 0; i <= pW; i++) {
				const t = (i / pW) * DURATION;
				i === 0
					? ctx.moveTo(padL + i, toY(trueSignal(t)))
					: ctx.lineTo(padL + i, toY(trueSignal(t)));
			}
			ctx.stroke();

			// Vertical sample lines (faint)
			ctx.strokeStyle = C.gold + '44';
			ctx.lineWidth = 1;
			samples.forEach(({ t }) => {
				ctx.beginPath();
				ctx.moveTo(toX(t), padT);
				ctx.lineTo(toX(t), padT + pH);
				ctx.stroke();
			});

			// Sample dots
			samples.forEach(({ t, y }) => {
				ctx.beginPath();
				ctx.arc(toX(t), toY(y), 4.5, 0, Math.PI * 2);
				ctx.fillStyle = C.gold;
				ctx.fill();
				ctx.strokeStyle = '#fff';
				ctx.lineWidth = 1.2;
				ctx.stroke();
			});

			// Nyquist status badge (top-right of plot)
			const ok = T_s < NYQUIST_LIMIT;
			ctx.fillStyle = ok ? C.green : C.red;
			badge(
				ctx,
				ok ? '✓ Nyquist satisfied (Ts < 12 h)' : '✗ Below Nyquist (Ts \u2265 12 h)',
				padL + pW - 5,
				padT + 13
			);
		} else {
			// ── Faint true reference ──
			ctx.save();
			ctx.globalAlpha = 0.18;
			ctx.strokeStyle = C.data1;
			ctx.lineWidth = 1.5;
			ctx.setLineDash([5, 4]);
			ctx.beginPath();
			for (let i = 0; i <= pW; i++) {
				const t = (i / pW) * DURATION;
				i === 0
					? ctx.moveTo(padL + i, toY(trueSignal(t)))
					: ctx.lineTo(padL + i, toY(trueSignal(t)));
			}
			ctx.stroke();
			ctx.restore();

			// ── Linear-interpolation reconstruction ──
			if (samples.length > 1) {
				ctx.strokeStyle = C.data2;
				ctx.lineWidth = 2.5;
				ctx.lineJoin = 'round';
				ctx.beginPath();
				samples.forEach(({ t, y }, i) => {
					i === 0 ? ctx.moveTo(toX(t), toY(y)) : ctx.lineTo(toX(t), toY(y));
				});
				ctx.stroke();
			}

			// ── Apparent (aliased) cosine, red dashed, at or past the Nyquist interval ──
			// The slowest cosine through every sample (animMath.js aliasCurve).
			const alias = aliasCurve(T_s, startPhase, TRUE_PERIOD);
			if (alias !== null) {
				ctx.strokeStyle = C.red;
				ctx.lineWidth = 2;
				ctx.setLineDash([6, 4]);
				ctx.beginPath();
				for (let i = 0; i <= pW; i++) {
					const t = (i / pW) * DURATION;
					const y = alias.at(t);
					i === 0 ? ctx.moveTo(padL + i, toY(y)) : ctx.lineTo(padL + i, toY(y));
				}
				ctx.stroke();
				ctx.setLineDash([]);

				ctx.fillStyle = C.red;
				const atLimit = Math.abs(T_s - NYQUIST_LIMIT) < 1e-9;
				badge(
					ctx,
					atLimit
						? `Two samples per cycle: ${Math.round(alias.amplitude * 100)}% of the amplitude seen`
						: alias.amplitude === 0
							? 'Apparent rhythm: none (every sample at the same phase)'
							: `Apparent period \u2248 ${(1 / alias.frequency).toFixed(1)} h`,
					padL + pW - 5,
					padT + 13
				);
			} else {
				ctx.fillStyle = C.green;
				badge(ctx, 'Faithful reconstruction', padL + pW - 5, padT + 13);
			}

			// Dots on reconstruction canvas
			samples.forEach(({ t, y }) => {
				ctx.setLineDash([]);
				ctx.beginPath();
				ctx.arc(toX(t), toY(y), 4.5, 0, Math.PI * 2);
				ctx.fillStyle = C.gold;
				ctx.fill();
				ctx.strokeStyle = '#fff';
				ctx.lineWidth = 1.2;
				ctx.stroke();
			});
		}
	}

	function drawAll() {
		if (cTop) drawCanvas(cTop, sampleInterval, true);
		if (cBot) drawCanvas(cBot, sampleInterval, false);
	}

	function resize() {
		if (cTop) setupCanvas(cTop);
		if (cBot) setupCanvas(cBot);
		drawAll();
	}

	function loop(ts) {
		if (!playing) return;
		if (lastTime === null) lastTime = ts;
		const dt = ts - lastTime;
		lastTime = ts;
		prog = Math.min(1, prog + (dt / 12000) * sweepSpeed);
		sampleInterval = MIN_IV + prog * (MAX_IV - MIN_IV);
		drawAll();
		if (prog >= 1) {
			playing = false;
			// eslint-disable-next-line svelte/no-dom-manipulating -- imperative animation transport; these label/button nodes are written by the rAF loop, not rendered by Svelte
			btnPlay.textContent = '▶ Play';
			return;
		}
		raf = requestAnimationFrame(loop);
	}

	function nyquistToggle() {
		if (prog >= 1) nyquistReset();
		playing = !playing;
		// eslint-disable-next-line svelte/no-dom-manipulating -- imperative animation transport; these label/button nodes are written by the rAF loop, not rendered by Svelte
		btnPlay.textContent = playing ? '⏸ Pause' : '▶ Play';
		if (playing) {
			lastTime = null;
			raf = requestAnimationFrame(loop);
		} else cancelAnimationFrame(raf);
	}

	function nyquistReset() {
		playing = false;
		cancelAnimationFrame(raf);
		prog = (4 - MIN_IV) / (MAX_IV - MIN_IV);
		sampleInterval = 4;
		startPhase = 0;
		lastTime = null;
		// eslint-disable-next-line svelte/no-dom-manipulating -- imperative animation transport; these label/button nodes are written by the rAF loop, not rendered by Svelte
		btnPlay.textContent = '▶ Play';
		drawAll();
	}

	function phaseInput(e) {
		startPhase = +e.target.value;
		drawAll();
	}

	// The book's two cases: Ts = 12 h starting at a peak, or 6 h later.
	function preset(t0) {
		if (playing) {
			playing = false;
			cancelAnimationFrame(raf);
			// eslint-disable-next-line svelte/no-dom-manipulating -- imperative animation transport; these label/button nodes are written by the rAF loop, not rendered by Svelte
			btnPlay.textContent = '▶ Play';
		}
		sampleInterval = NYQUIST_LIMIT;
		prog = (NYQUIST_LIMIT - MIN_IV) / (MAX_IV - MIN_IV);
		startPhase = t0;
		drawAll();
	}

	function sliderInput(e) {
		if (playing) {
			playing = false;
			cancelAnimationFrame(raf);
			// eslint-disable-next-line svelte/no-dom-manipulating -- imperative animation transport; these label/button nodes are written by the rAF loop, not rendered by Svelte
			btnPlay.textContent = '▶ Play';
		}
		sampleInterval = +e.target.value;
		prog = (sampleInterval - MIN_IV) / (MAX_IV - MIN_IV);
		drawAll();
	}

	onMount(() => {
		initPalette();
		resize();
		const stopResize = observeResize([cTop, cBot], resize);
		return () => {
			stopResize();
			cancelAnimationFrame(raf);
		};
	});
</script>

<div class="anim-embed" style:--anim-h={height}>
	<div class="viz-row one-col nyq-row">
		<div class="chart-panel">
			<h3>
				True 24 h Rhythm, Sampled Every {sampleInterval.toFixed(1)} h from t = {startPhase.toFixed(
					1
				)} h
			</h3>
			<canvas bind:this={cTop}></canvas>
		</div>
	</div>

	<div class="viz-row one-col nyq-row">
		<div class="chart-panel">
			<h3>Reconstruction from Samples Only</h3>
			<canvas bind:this={cBot}></canvas>
		</div>
	</div>

	<div class="legend">
		<div class="legend-item">
			<div class="legend-swatch" style="background: #04050A"></div>
			True 24 h signal
		</div>
		<div class="legend-item">
			<div class="legend-swatch" style="background: #BE796B"></div>
			Sample points / reconstruction
		</div>
		<div class="legend-item">
			<div class="legend-swatch" style="background: var(--red)"></div>
			Aliased apparent signal
		</div>
	</div>

	<div class="controls">
		<button class="btn" bind:this={btnPlay} onclick={nyquistToggle}>&#9654; Play</button>
		<button class="btn secondary" onclick={nyquistReset}>&#8634; Reset</button>

		<div class="speed-wrap" style="flex: 1; min-width: 100px">
			<span>T<sub>s</sub></span>
			<input
				type="range"
				aria-label="Ts, sampling interval"
				aria-valuetext={`${sampleInterval.toFixed(1)} h`}
				min={MIN_IV}
				max={MAX_IV}
				step="0.5"
				value={sampleInterval}
				oninput={sliderInput}
				style="width: 0; flex: 1 1 0; background: linear-gradient(to right, var(--green-lt) 0%, var(--green-lt) {NYQUIST_PCT}%, var(--red-lt) {NYQUIST_PCT}%, var(--red-lt) 100%)"
			/>
			<span>{sampleInterval.toFixed(1)} h</span>
		</div>

		<div
			class="step-indicator"
			style={sampleInterval < NYQUIST_LIMIT
				? 'color: var(--green); font-weight: 700'
				: 'color: var(--red); font-weight: 700'}
		>
			{sampleInterval < NYQUIST_LIMIT ? '✓ Nyquist OK' : '✗ Aliasing'}
		</div>
	</div>

	<div class="controls">
		<label class="anim-slider">
			<span>First sample at</span>
			<input
				type="range"
				aria-label="First sample at"
				min="0"
				max="12"
				step="0.5"
				value={startPhase}
				oninput={phaseInput}
				aria-valuetext={`${startPhase.toFixed(1)} h`}
			/>
			<span class="anim-val">{startPhase.toFixed(1)} h</span>
		</label>
		<div class="anim-group">
			<span class="anim-seg-label">Every 12 h, starting</span>
			<div class="anim-seg" role="group" aria-label="Sample every 12 hours, starting">
				<button
					class={[
						'btn',
						'secondary',
						sampleInterval === NYQUIST_LIMIT && startPhase === 0 && 'anim-on'
					]}
					aria-pressed={sampleInterval === NYQUIST_LIMIT && startPhase === 0}
					onclick={() => preset(0)}>at the peak</button
				>
				<button
					class={[
						'btn',
						'secondary',
						sampleInterval === NYQUIST_LIMIT && startPhase === 6 && 'anim-on'
					]}
					aria-pressed={sampleInterval === NYQUIST_LIMIT && startPhase === 6}
					onclick={() => preset(6)}>6 h later</button
				>
			</div>
		</div>
	</div>
</div>

<style>
	/* In the handbook (the standalone pages size the rows to the window) the
	   figures keep a working height when the controls wrap, as on a phone. */
	:global(#content) .nyq-row canvas {
		min-height: 140px;
	}
</style>
