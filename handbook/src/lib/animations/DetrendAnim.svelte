<script>
	// Detrending animation: a 24 h rhythm riding on a slow trend. The reader
	// picks the trend's shape (a straight line, a curve, or an exponential decay
	// like a luciferase baseline as the substrate runs out) and the way to
	// remove it (a polynomial of degree 1 to 3, an exponential decay with an
	// offset, or a centred moving average of a chosen width). The left panel
	// shows the raw data with the fitted trend; the right panel reveals the
	// residuals (raw − trend) from left to right, over the true rhythm for
	// comparison. The readout gives how much of the rhythm's amplitude survives
	// and how much drift is left behind.
	import { onMount } from 'svelte';
	import {
		C,
		setupCanvas,
		drawAxes,
		drawHGrid,
		seededRNG,
		initPalette,
		canvasSize,
		observeResize,
		seekBar
	} from '$lib/animUtils.js';
	import {
		centredMovingAverage,
		cosinor,
		exponentialTrend,
		polynomialTrend
	} from '$lib/animMath.js';

	let { height = '440px' } = $props();

	const N = 168; // 7 days, hourly
	const TAU = 24;
	const AMP = 0.26;
	const T = Array.from({ length: N }, (_, i) => i);
	const RHYTHM = T.map((i) => AMP * Math.sin(((2 * Math.PI) / TAU) * i - Math.PI / 2));
	const NOISE = (() => {
		const rng = seededRNG(7);
		return T.map(() => (rng() - 0.5) * 0.09);
	})();

	const TRENDS = {
		linear: { label: 'Linear', at: (i) => 0.18 + 0.0026 * i },
		quadratic: { label: 'Curved', at: (i) => 0.18 + 0.0075 * i - 0.000035 * i * i },
		exponential: { label: 'Exponential decay', at: (i) => 0.15 + 0.9 * Math.exp(-i / 36) }
	};
	const METHODS = {
		poly: 'Polynomial',
		exp: 'Exponential',
		ma: 'Moving average'
	};

	let trend = $state('linear');
	let method = $state('poly');
	let degree = $state(1);
	let windowH = $state(24);

	const trueTrend = $derived(T.map(TRENDS[trend].at));
	const raw = $derived(T.map((i) => trueTrend[i] + RHYTHM[i] + NOISE[i]));
	const fit = $derived(
		method === 'poly'
			? polynomialTrend(T, raw, degree)
			: method === 'exp'
				? exponentialTrend(T, raw)
				: centredMovingAverage(raw, windowH)
	);
	const resid = $derived(raw.map((v, i) => v - fit[i]));
	const kept = $derived(cosinor(T, resid, TAU).amplitude / AMP);
	// Drift left behind: the range of the residuals' daily means (a whole day
	// averages the 24 h rhythm away), over the days the residuals cover fully.
	const drift = $derived.by(() => {
		const means = [];
		for (let d = 0; d < N / TAU; d++) {
			const day = resid.slice(d * TAU, (d + 1) * TAU);
			if (day.every(Number.isFinite)) means.push(day.reduce((a, b) => a + b, 0) / TAU);
		}
		return means.length > 1 ? Math.max(...means) - Math.min(...means) : NaN;
	});
	const methodLabel = $derived(
		method === 'poly'
			? `polynomial, degree ${degree}`
			: method === 'exp'
				? 'exponential decay'
				: `moving average, ${windowH} h`
	);

	const RES_ABS = 0.55; // fixed residual scale, so methods compare at a glance

	const TOTAL = N;
	let frame = 0,
		playing = false,
		raf = null,
		lastTime = null,
		accum = 0,
		speed = 0.6;

	let cRaw, cRes, btnPlay, progFill, stepInd;

	function dayLines(ctx, padL, padT, pW, pH) {
		for (let d = 1; d < 7; d++) {
			const x = padL + ((d * 24) / N) * pW;
			ctx.strokeStyle = C.grid;
			ctx.lineWidth = 0.7;
			ctx.setLineDash([3, 2]);
			ctx.beginPath();
			ctx.moveTo(x, padT);
			ctx.lineTo(x, padT + pH);
			ctx.stroke();
			ctx.setLineDash([]);
		}
	}

	// A series as a line, lifting the pen over NaN (a moving average's ends).
	function line(ctx, ys, X, Y, upTo = ys.length - 1) {
		ctx.beginPath();
		let pen = false;
		for (let i = 0; i <= upTo && i < ys.length; i++) {
			if (!Number.isFinite(ys[i])) {
				pen = false;
				continue;
			}
			pen ? ctx.lineTo(X(i), Y(ys[i])) : ctx.moveTo(X(i), Y(ys[i]));
			pen = true;
		}
		ctx.stroke();
	}

	function drawRaw() {
		const ctx = cRaw.getContext('2d');
		const { W, H } = canvasSize(cRaw);
		if (!W || !H) return;
		ctx.clearRect(0, 0, W, H);
		const padL = 40,
			padT = 12,
			pW = W - 52,
			pH = H - 44;
		const all = [...raw, ...fit].filter(Number.isFinite);
		const lo = Math.min(...all) - 0.05,
			hi = Math.max(...all) + 0.05;
		const X = (i) => padL + (i / N) * pW;
		const Y = (v) => padT + pH - ((v - lo) / (hi - lo)) * pH;
		ctx.fillStyle = C.bg;
		ctx.fillRect(padL, padT, pW, pH);
		drawHGrid(ctx, padL, padT, pW, pH, 4);
		dayLines(ctx, padL, padT, pW, pH);
		ctx.strokeStyle = C.data1;
		ctx.lineWidth = 1.7;
		line(ctx, raw, X, Y);
		ctx.strokeStyle = C.gold;
		ctx.lineWidth = 2.4;
		line(ctx, fit, X, Y);
		drawAxes(ctx, padL, padT, pW, pH, 'Hour', 'Signal');
	}

	function drawRes(upTo) {
		const ctx = cRes.getContext('2d');
		const { W, H } = canvasSize(cRes);
		if (!W || !H) return;
		ctx.clearRect(0, 0, W, H);
		const padL = 40,
			padT = 12,
			pW = W - 52,
			pH = H - 44;
		const X = (i) => padL + (i / N) * pW;
		const Y = (v) => padT + pH * 0.5 - (v / RES_ABS) * pH * 0.5;
		ctx.fillStyle = C.bg;
		ctx.fillRect(padL, padT, pW, pH);
		drawHGrid(ctx, padL, padT, pW, pH, 4);
		dayLines(ctx, padL, padT, pW, pH);
		ctx.save();
		ctx.beginPath();
		ctx.rect(padL, padT, pW, pH);
		ctx.clip();
		// zero baseline (where the trend used to be)
		ctx.strokeStyle = C.gold;
		ctx.lineWidth = 1.6;
		ctx.setLineDash([5, 3]);
		ctx.beginPath();
		ctx.moveTo(padL, Y(0));
		ctx.lineTo(padL + pW, Y(0));
		ctx.stroke();
		ctx.setLineDash([]);
		// the true rhythm, for comparison
		ctx.strokeStyle = C.muted;
		ctx.globalAlpha = 0.45;
		ctx.lineWidth = 1.2;
		ctx.setLineDash([2, 3]);
		line(ctx, RHYTHM, X, Y);
		ctx.setLineDash([]);
		ctx.globalAlpha = 1;
		// residuals revealed up to `upTo`
		ctx.strokeStyle = C.green;
		ctx.lineWidth = 1.9;
		line(ctx, resid, X, Y, upTo);
		ctx.restore();
		// sweep marker
		if (upTo < N - 1) {
			ctx.strokeStyle = C.blue;
			ctx.lineWidth = 1;
			ctx.beginPath();
			ctx.moveTo(X(upTo), padT);
			ctx.lineTo(X(upTo), padT + pH);
			ctx.stroke();
		}
		drawAxes(ctx, padL, padT, pW, pH, 'Hour', 'Residual');
	}

	function drawAll(f) {
		if (!cRaw || !cRes) return;
		drawRaw();
		drawRes(f);
		const pct = Math.round((f / TOTAL) * 100);
		// eslint-disable-next-line svelte/no-dom-manipulating -- imperative animation transport; these label/button nodes are written by the rAF loop, not rendered by Svelte
		if (stepInd) stepInd.textContent = `Trend removed: ${pct}%`;
		if (progFill) progFill.style.width = pct + '%';
	}

	// A new trend or method shows its whole result at once.
	function choose(apply) {
		apply();
		stop();
		frame = TOTAL;
		drawAll(frame);
	}

	function resize() {
		[cRaw, cRes].forEach((c) => c && setupCanvas(c));
		drawAll(frame);
	}

	function loop(ts) {
		if (!playing) return;
		if (lastTime === null) lastTime = ts;
		const dt = ts - lastTime;
		lastTime = ts;
		accum += dt * speed * 0.06;
		const steps = Math.floor(accum);
		accum -= steps;
		frame = Math.min(frame + steps, TOTAL);
		drawAll(frame);
		if (frame >= TOTAL) {
			stop();
			return;
		}
		raf = requestAnimationFrame(loop);
	}

	function stop() {
		playing = false;
		cancelAnimationFrame(raf);
		// eslint-disable-next-line svelte/no-dom-manipulating -- imperative animation transport; these label/button nodes are written by the rAF loop, not rendered by Svelte
		if (btnPlay) btnPlay.textContent = '▶ Play';
	}

	function toggle() {
		if (playing) return stop();
		if (frame >= TOTAL) frame = 0;
		playing = true;
		// eslint-disable-next-line svelte/no-dom-manipulating -- imperative animation transport; these label/button nodes are written by the rAF loop, not rendered by Svelte
		btnPlay.textContent = '⏸ Pause';
		lastTime = null;
		raf = requestAnimationFrame(loop);
	}

	function reset() {
		stop();
		frame = 0;
		lastTime = null;
		accum = 0;
		trend = 'linear';
		method = 'poly';
		degree = 1;
		windowH = 24;
		drawAll(0);
	}

	function seek(p) {
		frame = Math.max(0, Math.round(p * TOTAL));
		drawAll(frame);
	}

	onMount(() => {
		initPalette();
		resize();
		const stopResize = observeResize([cRaw, cRes], resize);
		return () => {
			stopResize();
			cancelAnimationFrame(raf);
		};
	});
</script>

<div class="anim-embed" style:--anim-h={height}>
	<div class="viz-row two-col detrend-row">
		<div class="chart-panel">
			<h3>Raw signal + fitted trend</h3>
			<canvas bind:this={cRaw}></canvas>
		</div>
		<div class="chart-panel">
			<h3>Detrended residuals (raw − trend)</h3>
			<canvas bind:this={cRes}></canvas>
		</div>
	</div>

	<div class="legend">
		<div class="legend-item">
			<div class="legend-swatch" style="background: var(--data1, #04050A)"></div>
			Raw data
		</div>
		<div class="legend-item">
			<div class="legend-swatch" style="background: var(--color-warning, #e6a817)"></div>
			Fitted trend ({methodLabel})
		</div>
		<div class="legend-item">
			<div class="legend-swatch" style="background: var(--color-success, #137333)"></div>
			Residuals
		</div>
		<div class="legend-item">
			<div class="legend-swatch true-rhythm"></div>
			True rhythm
		</div>
	</div>

	<div class="anim-readout" aria-live="polite">
		<span
			><span class="anim-lab">24 h amplitude kept</span>
			<span class={kept < 0.85 || kept > 1.15 ? 'anim-bad' : 'anim-good'}
				>{Math.round(kept * 100)}%</span
			></span
		>
		<span
			title="The range of the residuals' daily means: a whole day averages the rhythm away, so what is left is trend"
			><span class="anim-lab">Drift left</span>
			<span class={drift > 0.25 * AMP ? 'anim-bad' : 'anim-good'}
				>{drift.toFixed(3)}, {Math.round((drift / AMP) * 100)}% of the amplitude</span
			></span
		>
	</div>

	<div class="controls">
		<button class="btn" bind:this={btnPlay} onclick={toggle}>&#9654; Play</button>
		<button class="btn secondary" onclick={reset}>&#8634; Reset</button>
		<div class="progress-wrap" use:seekBar={{ onseek: seek }}>
			<div class="progress-fill" bind:this={progFill}></div>
		</div>
		<div class="speed-wrap">
			<span>Speed</span>
			<input
				type="range"
				aria-label="Animation speed"
				min="0.1"
				max="3"
				step="0.1"
				value="0.6"
				oninput={(e) => {
					speed = +e.target.value;
				}}
			/>
		</div>
		<div class="step-indicator" bind:this={stepInd}>Trend removed: 0%</div>
	</div>

	<div class="controls options">
		<div class="anim-group">
			<span class="anim-seg-label">Trend</span>
			<div class="anim-seg" role="group" aria-label="Shape of the trend">
				{#each Object.entries(TRENDS) as [key, t] (key)}
					<button
						class={['btn', 'secondary', trend === key && 'anim-on']}
						aria-pressed={trend === key}
						onclick={() => choose(() => (trend = key))}>{t.label}</button
					>
				{/each}
			</div>
		</div>
		<div class="anim-group">
			<span class="anim-seg-label">Remove with</span>
			<div class="anim-seg" role="group" aria-label="Detrending method">
				{#each Object.entries(METHODS) as [key, label] (key)}
					<button
						class={['btn', 'secondary', method === key && 'anim-on']}
						aria-pressed={method === key}
						onclick={() => choose(() => (method = key))}>{label}</button
					>
				{/each}
			</div>
		</div>
		{#if method === 'poly'}
			<div class="anim-group">
				<span class="anim-seg-label">Degree</span>
				<div class="anim-seg" role="group" aria-label="Polynomial degree">
					{#each [1, 2, 3] as d (d)}
						<button
							class={['btn', 'secondary', degree === d && 'anim-on']}
							aria-pressed={degree === d}
							onclick={() => choose(() => (degree = d))}>{d}</button
						>
					{/each}
				</div>
			</div>
		{:else if method === 'ma'}
			<label class="anim-slider">
				<span>Window</span>
				<input
					type="range"
					aria-label="Moving-average window"
					min="6"
					max="72"
					step="1"
					value={windowH}
					oninput={(e) => choose(() => (windowH = +e.target.value))}
					aria-valuetext={`${windowH} hours`}
				/>
				<span class="anim-val">{windowH} h</span>
			</label>
		{/if}
	</div>
</div>

<style>
	.legend-swatch.true-rhythm {
		background: none;
		height: 0;
		border-top: 2px dotted var(--muted);
	}
	.options {
		column-gap: 18px;
	}
	/* In the handbook (the standalone pages size the rows to the window) the
	   figures keep a working height when the controls wrap, as on a phone. */
	:global(#content) .detrend-row canvas {
		min-height: 150px;
	}
</style>
