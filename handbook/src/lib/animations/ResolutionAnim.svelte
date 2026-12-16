<script>
	// Record length and frequency resolution (book ch03, fig:two-components).
	// One hourly record holding two cosines of equal amplitude, 24.0 h and
	// 24.0 + Δτ h, plus noise. The reader sets the record length T and the
	// separation Δτ; the Lomb-Scargle periodogram of the first T hours shows
	// one merged peak or two. The book's rule: two periods separate once
	// Δτ ≳ τ²/T, drawn as a bracket from 24 h. The same number is (nearly) the
	// beat period of the two cosines, τ₁τ₂/Δτ, so the rule reads "record at
	// least one full beat", which the top panel shows as the dashed envelope.
	import { onMount } from 'svelte';
	import {
		C,
		setupCanvas,
		initPalette,
		canvasSize,
		observeResize,
		seekBar,
		seededRNG
	} from '$lib/animUtils.js';
	import { gaussian, lombScargleR2, findPeaks } from '$lib/animMath.js';

	let { height = '580px' } = $props();

	const TAU = 24;
	const MIN_DAYS = 5;
	const MAX_DAYS = 60;
	const NOISE_SD = 0.6;
	const P_LO = 21;
	const P_HI = 28;
	const P_STEP = 0.01;
	const PERIODS = Array.from(
		{ length: Math.round((P_HI - P_LO) / P_STEP) + 1 },
		(_, i) => P_LO + i * P_STEP
	);
	// One fixed noise sequence, so lengthening the record extends the same data.
	const NOISE = (() => {
		const rng = seededRNG(20261216);
		return Array.from({ length: MAX_DAYS * 24 }, () => NOISE_SD * gaussian(rng));
	})();

	let days = $state(30);
	let sep = $state(0.8);
	let playing = $state(false);
	let speed = 1;

	const tau2 = $derived(TAU + sep);
	const record = $derived.by(() => {
		const n = days * 24;
		const t = Array.from({ length: n }, (_, i) => i);
		const y = t.map(
			(x, i) => Math.cos((2 * Math.PI * x) / TAU) + Math.cos((2 * Math.PI * x) / tau2) + NOISE[i]
		);
		return { t, y };
	});
	const power = $derived(lombScargleR2(record.t, record.y, PERIODS));
	// Peak positions refined between grid points by a parabola through the top three.
	const peaks = $derived(
		findPeaks(power, 0.5).map((i) => {
			const a = power[i - 1],
				b = power[i],
				c = power[i + 1];
			const d = a - 2 * b + c;
			const off = d < 0 ? (0.5 * (a - c)) / d : 0;
			return PERIODS[i] + off * P_STEP;
		})
	);
	const limit = $derived((TAU * TAU) / (days * 24));
	const resolvable = $derived(sep >= limit);
	const beatDays = $derived((TAU * tau2) / sep / 24);
	const progress = $derived((days - MIN_DAYS) / (MAX_DAYS - MIN_DAYS));

	let cRec = $state(),
		cPow = $state();
	let ready = $state(false);
	let raf = null,
		lastTime = null,
		prog = 0;

	const F = 'Inter,system-ui,sans-serif';

	function frame(ctx, W, H, pad) {
		const pw = W - pad.l - pad.r,
			ph = H - pad.t - pad.b;
		ctx.clearRect(0, 0, W, H);
		ctx.fillStyle = C.bg;
		ctx.fillRect(pad.l, pad.t, pw, ph);
		return { pw, ph };
	}

	function axes(ctx, pad, pw, ph) {
		ctx.strokeStyle = C.axis;
		ctx.lineWidth = 1.2;
		ctx.beginPath();
		ctx.moveTo(pad.l, pad.t);
		ctx.lineTo(pad.l, pad.t + ph);
		ctx.lineTo(pad.l + pw, pad.t + ph);
		ctx.stroke();
	}

	function drawRecord() {
		const ctx = cRec.getContext('2d');
		const { W, H } = canvasSize(cRec);
		if (!W || !H) return;
		const pad = { l: 40, r: 14, t: 10, b: 30 };
		const { pw, ph } = frame(ctx, W, H, pad);
		const span = MAX_DAYS * 24;
		const yMax = 2 + 3 * NOISE_SD;
		const X = (h) => pad.l + (h / span) * pw;
		const Y = (v) => pad.t + ph / 2 - (v / yMax) * (ph / 2);
		const end = X(days * 24);

		// Not yet recorded: hatched off.
		ctx.fillStyle = C.surface;
		ctx.globalAlpha = 0.7;
		ctx.fillRect(end, pad.t, pad.l + pw - end, ph);
		ctx.globalAlpha = 1;

		// Grid: every 10 days.
		ctx.strokeStyle = C.grid;
		ctx.lineWidth = 0.7;
		ctx.fillStyle = C.muted;
		ctx.font = `9px ${F}`;
		ctx.textAlign = 'center';
		for (let d = 0; d <= MAX_DAYS; d += 10) {
			const x = X(d * 24);
			if (d > 0) {
				ctx.beginPath();
				ctx.moveTo(x, pad.t);
				ctx.lineTo(x, pad.t + ph);
				ctx.stroke();
			}
			ctx.fillText(String(d), x, pad.t + ph + 12);
		}
		ctx.fillText('Day', pad.l + pw / 2, pad.t + ph + 25);
		ctx.textAlign = 'right';
		ctx.fillText('0', pad.l - 5, Y(0) + 3);
		ctx.fillText('+2', pad.l - 5, Y(2) + 3);
		ctx.fillText('−2', pad.l - 5, Y(-2) + 3);

		// The data recorded so far.
		ctx.strokeStyle = C.data1;
		ctx.globalAlpha = 0.75;
		ctx.lineWidth = 0.8;
		ctx.beginPath();
		record.y.forEach((v, i) => (i ? ctx.lineTo(X(i), Y(v)) : ctx.moveTo(X(i), Y(v))));
		ctx.stroke();
		ctx.globalAlpha = 1;

		// The beat envelope of the two cosines, over the whole span.
		const df = 1 / TAU - 1 / tau2;
		ctx.strokeStyle = C.gold;
		ctx.lineWidth = 1.8;
		ctx.setLineDash([6, 4]);
		for (const sgn of [1, -1]) {
			ctx.beginPath();
			for (let px = 0; px <= pw; px += 2) {
				const h = (px / pw) * span;
				const v = sgn * 2 * Math.abs(Math.cos(Math.PI * df * h));
				px ? ctx.lineTo(pad.l + px, Y(v)) : ctx.moveTo(pad.l + px, Y(v));
			}
			ctx.stroke();
		}
		ctx.setLineDash([]);

		// End of the record.
		ctx.strokeStyle = C.navy;
		ctx.lineWidth = 2;
		ctx.beginPath();
		ctx.moveTo(end, pad.t);
		ctx.lineTo(end, pad.t + ph);
		ctx.stroke();
		ctx.fillStyle = C.navy;
		ctx.font = `bold 10px ${F}`;
		const lbl = `T = ${days} d`;
		const wide = ctx.measureText(lbl).width + 10 < pad.l + pw - end;
		ctx.textAlign = wide ? 'left' : 'right';
		ctx.fillText(lbl, end + (wide ? 5 : -5), pad.t + 12);

		axes(ctx, pad, pw, ph);
	}

	function drawPower() {
		const ctx = cPow.getContext('2d');
		const { W, H } = canvasSize(cPow);
		if (!W || !H) return;
		const pad = { l: 44, r: 14, t: 26, b: 32 };
		const { pw, ph } = frame(ctx, W, H, pad);
		const X = (p) => pad.l + ((p - P_LO) / (P_HI - P_LO)) * pw;
		const Y = (v) => pad.t + ph - v * ph;

		ctx.strokeStyle = C.grid;
		ctx.lineWidth = 0.7;
		ctx.fillStyle = C.muted;
		ctx.font = `9px ${F}`;
		ctx.textAlign = 'right';
		for (let v = 0; v <= 1.001; v += ph >= 110 ? 0.25 : 0.5) {
			ctx.beginPath();
			ctx.moveTo(pad.l, Y(v));
			ctx.lineTo(pad.l + pw, Y(v));
			ctx.stroke();
			ctx.fillText(v.toFixed(2), pad.l - 5, Y(v) + 3);
		}
		ctx.textAlign = 'center';
		for (let p = P_LO; p <= P_HI; p++) ctx.fillText(String(p), X(p), pad.t + ph + 12);
		ctx.fillText('Trial period (h)', pad.l + pw / 2, pad.t + ph + 26);
		ctx.save();
		ctx.translate(11, pad.t + ph / 2);
		ctx.rotate(-Math.PI / 2);
		ctx.fillText('Power (R²)', 0, 0);
		ctx.restore();

		// The two true periods.
		ctx.strokeStyle = C.red;
		ctx.lineWidth = 1.2;
		ctx.setLineDash([4, 3]);
		for (const p of [TAU, tau2]) {
			ctx.beginPath();
			ctx.moveTo(X(p), pad.t);
			ctx.lineTo(X(p), pad.t + ph);
			ctx.stroke();
		}
		ctx.setLineDash([]);

		// The resolution limit: a bracket from 24 h, τ²/T wide.
		const xa = X(TAU),
			xbRaw = X(TAU + limit),
			xb = Math.min(xbRaw, pad.l + pw);
		const yb = pad.t - 12;
		ctx.strokeStyle = C.gold;
		ctx.fillStyle = C.gold;
		ctx.lineWidth = 2;
		ctx.beginPath();
		ctx.moveTo(xa, yb + 6);
		ctx.lineTo(xa, yb);
		ctx.lineTo(xb, yb);
		if (xbRaw <= pad.l + pw) ctx.lineTo(xb, yb + 6);
		ctx.stroke();
		if (xbRaw > pad.l + pw) {
			ctx.beginPath();
			ctx.moveTo(xb, yb);
			ctx.lineTo(xb - 6, yb - 4);
			ctx.lineTo(xb - 6, yb + 4);
			ctx.closePath();
			ctx.fill();
		} else {
			ctx.setLineDash([2, 3]);
			ctx.lineWidth = 1.4;
			ctx.beginPath();
			ctx.moveTo(xb, yb + 6);
			ctx.lineTo(xb, pad.t + ph);
			ctx.stroke();
			ctx.setLineDash([]);
		}
		ctx.font = `bold 10px ${F}`;
		const lbl = `τ²/T = ${limit.toFixed(2)} h`;
		const lw = ctx.measureText(lbl).width;
		// Beside the bracket when it fits on the right, otherwise on its left.
		if (xb + 6 + lw <= pad.l + pw) {
			ctx.textAlign = 'left';
			ctx.fillText(lbl, xb + 6, yb + 4);
		} else {
			ctx.textAlign = 'right';
			ctx.fillText(lbl, xa - 6, yb + 4);
		}

		// The periodogram.
		ctx.strokeStyle = C.navy;
		ctx.lineWidth = 2;
		ctx.lineJoin = 'round';
		ctx.beginPath();
		PERIODS.forEach((p, i) => (i ? ctx.lineTo(X(p), Y(power[i])) : ctx.moveTo(X(p), Y(power[i]))));
		ctx.stroke();

		// Its peaks, labelled.
		ctx.font = `bold 9.5px ${F}`;
		ctx.textAlign = 'center';
		for (const p of peaks) {
			const i = Math.round((p - P_LO) / P_STEP);
			const y = Y(power[Math.max(0, Math.min(PERIODS.length - 1, i))]);
			ctx.fillStyle = C.navy;
			ctx.beginPath();
			ctx.moveTo(X(p), y - 3);
			ctx.lineTo(X(p) - 4, y - 10);
			ctx.lineTo(X(p) + 4, y - 10);
			ctx.closePath();
			ctx.fill();
			// On a patch of the plot colour, so a true-period line under it never runs through it.
			const txt = p.toFixed(1);
			const tw = ctx.measureText(txt).width;
			ctx.fillStyle = C.bg;
			ctx.fillRect(X(p) - tw / 2 - 2, y - 23, tw + 4, 12);
			ctx.fillStyle = C.navy;
			ctx.fillText(txt, X(p), y - 13);
		}

		axes(ctx, pad, pw, ph);
	}

	// Redraw whenever the data or the reader's settings change.
	$effect(() => {
		if (!ready) return;
		drawRecord();
		drawPower();
	});

	function resize() {
		setupCanvas(cRec);
		setupCanvas(cPow);
		drawRecord();
		drawPower();
	}

	function stop() {
		playing = false;
		cancelAnimationFrame(raf);
	}

	function loop(ts) {
		if (!playing) return;
		if (lastTime === null) lastTime = ts;
		const dt = Math.min(100, ts - lastTime);
		lastTime = ts;
		prog = Math.min(1, prog + (dt / 14000) * speed);
		const d = Math.round(MIN_DAYS + prog * (MAX_DAYS - MIN_DAYS));
		if (d !== days) days = d;
		if (prog >= 1) return stop();
		raf = requestAnimationFrame(loop);
	}

	function toggle() {
		if (playing) return stop();
		if (days >= MAX_DAYS) days = MIN_DAYS;
		prog = progress;
		playing = true;
		lastTime = null;
		raf = requestAnimationFrame(loop);
	}

	function reset() {
		stop();
		days = 30;
		sep = 0.8;
	}

	function seek(p) {
		stop();
		days = Math.round(MIN_DAYS + p * (MAX_DAYS - MIN_DAYS));
	}

	onMount(() => {
		initPalette();
		resize();
		ready = true;
		const stopResize = observeResize([cRec, cPow], resize);
		return () => {
			stopResize();
			cancelAnimationFrame(raf);
		};
	});
</script>

<div class="anim-embed" style:--anim-h={height}>
	<div class="viz-row one-col rec-row">
		<div class="chart-panel">
			<h3>One record holding two rhythms, {TAU.toFixed(1)} h and {tau2.toFixed(1)} h</h3>
			<canvas bind:this={cRec}></canvas>
		</div>
	</div>
	<div class="viz-row one-col pow-row">
		<div class="chart-panel">
			<h3>Lomb-Scargle periodogram of the first {days} days</h3>
			<canvas bind:this={cPow}></canvas>
		</div>
	</div>

	<div class="legend">
		<div class="legend-item">
			<div class="legend-swatch" style:background={C.data1}></div>
			Hourly data (two cosines + noise)
		</div>
		<div class="legend-item">
			<div class="legend-swatch dash gold"></div>
			Beat envelope
		</div>
		<div class="legend-item">
			<div class="legend-swatch" style:background={C.navy}></div>
			Periodogram
		</div>
		<div class="legend-item">
			<div class="legend-swatch dash red"></div>
			True periods
		</div>
		<div class="legend-item">
			<div class="legend-swatch" style:background={C.gold}></div>
			Resolution limit τ²/T
		</div>
	</div>

	<div class="anim-readout" aria-live="polite">
		<span><span class="anim-lab">Record</span> T = {days} d ({days * 24} h)</span>
		<span><span class="anim-lab">Separation</span> Δτ = {sep.toFixed(1)} h</span>
		<span><span class="anim-lab">Limit</span> τ²/T = {limit.toFixed(2)} h</span>
		<span><span class="anim-lab">One beat</span> {beatDays.toFixed(0)} d</span>
		<span>
			<span class="anim-lab">Periodogram</span>
			{#if peaks.length === 2}
				<span class="anim-good">two peaks</span>, {peaks[0].toFixed(1)} and {peaks[1].toFixed(1)} h
			{:else if peaks.length === 1}
				<span class="anim-bad">one peak</span>, {peaks[0].toFixed(1)} h
			{:else}
				{peaks.length} peaks
			{/if}
		</span>
		<span>
			{#if resolvable}
				<span class="anim-good">Δτ ≥ τ²/T: long enough</span>
			{:else}
				<span class="anim-bad">Δτ &lt; τ²/T: too short</span>
			{/if}
		</span>
	</div>

	<div class="controls">
		<button class="btn" onclick={toggle}>{playing ? '⏸ Pause' : '▶ Play'}</button>
		<button class="btn secondary" onclick={reset}>&#8634; Reset</button>
		<div class="progress-wrap" use:seekBar={{ onseek: seek, label: 'Record length' }}>
			<div class="progress-fill" style:width={progress * 100 + '%'}></div>
		</div>
		<div class="speed-wrap">
			<span>Speed</span>
			<input
				type="range"
				aria-label="Animation speed"
				min="0.2"
				max="4"
				step="0.1"
				value="1"
				oninput={(e) => {
					speed = +e.target.value;
				}}
			/>
		</div>
	</div>
	<div class="controls">
		<label class="anim-slider">
			<span>Record length</span>
			<input
				type="range"
				aria-label="Record length"
				min={MIN_DAYS}
				max={MAX_DAYS}
				step="1"
				value={days}
				oninput={(e) => {
					stop();
					days = +e.target.value;
				}}
				aria-valuetext={`${days} days`}
			/>
			<span class="anim-val">{days} d</span>
		</label>
		<label class="anim-slider">
			<span>Second period</span>
			<input
				type="range"
				aria-label="Second period"
				min="0.2"
				max="3"
				step="0.1"
				value={sep}
				oninput={(e) => {
					sep = +e.target.value;
				}}
				aria-valuetext={`${tau2.toFixed(1)} hours, ${sep.toFixed(1)} hours from 24`}
			/>
			<span class="anim-val">{tau2.toFixed(1)} h</span>
		</label>
	</div>
</div>

<style>
	/* The record is a strip; the periodogram gets the height. */
	.rec-row {
		flex-grow: 0.7;
	}
	/* In the handbook (the standalone pages size the rows to the window) the
	   figures keep a working height when the text and controls wrap. */
	:global(#content) .rec-row canvas {
		min-height: 120px;
	}
	:global(#content) .pow-row canvas {
		min-height: 190px;
	}
	.legend-swatch.dash {
		background: none;
		height: 0;
	}
	.legend-swatch.gold {
		border-top: 2px dashed var(--color-warning, #e6a817);
	}
	.legend-swatch.red {
		border-top: 2px dashed var(--color-error, #c5221f);
	}
</style>
