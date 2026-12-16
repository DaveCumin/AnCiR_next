<script>
	// Smoothing and the moving-average gain (book ch04 fig:ch04-gain, ch06
	// sec:ch06-smoothing). Three days of a simulated record sampled every 10
	// minutes, generated as the book's figure script does: a 24 h rhythm
	// (amplitude 10, peak at 14 h), a 4 h ultradian rhythm (amplitude 4) and
	// noise. The moving average is drawn over the raw data. The reader sets the
	// window and chooses a centred or trailing window; the readout gives the gain
	// sin(πw/τ)/(πw/τ) and the cosinor amplitude and acrophase of the smoothed
	// series beside those of the raw data.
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
	import {
		gaussian,
		cosinor,
		maGain,
		centredMovingAverage,
		trailingMovingAverage
	} from '$lib/animMath.js';

	let { height = '640px' } = $props();

	const DT = 1 / 6; // 10 minutes
	const HOURS = 72;
	const TAU = 24;
	const ULTRA = 4;
	const T = Array.from({ length: HOURS / DT }, (_, i) => i * DT);
	const RAW = (() => {
		const rng = seededRNG(20261216);
		return T.map(
			(t) =>
				50 +
				10 * Math.cos((2 * Math.PI * (t - 14)) / TAU) +
				4 * Math.cos((2 * Math.PI * t) / ULTRA) +
				3 * gaussian(rng)
		);
	})();
	const Y_LO = 25,
		Y_HI = 80;
	const W_MIN = 0.5,
		W_MAX = 24;

	let w = $state(3);
	let trailing = $state(false);
	let playing = $state(false);
	let speed = 1;

	const n = $derived(Math.round(w / DT));
	const smooth = $derived(trailing ? trailingMovingAverage(RAW, n) : centredMovingAverage(RAW, n));
	// Raw and smoothed fitted over the same points (where the smooth exists).
	const rawFit = $derived(
		cosinor(
			T,
			RAW.map((v, i) => (Number.isFinite(smooth[i]) ? v : NaN)),
			TAU
		)
	);
	const smFit = $derived(cosinor(T, smooth, TAU));
	const gain24 = $derived(maGain(w, TAU));
	const gain4 = $derived(maGain(w, ULTRA));
	const ratio = $derived(smFit.amplitude / rawFit.amplitude);
	// The acrophase shift, wrapped to (−12, 12] h.
	const shift = $derived.by(() => {
		let d = smFit.acrophase - rawFit.acrophase;
		if (d > TAU / 2) d -= TAU;
		if (d <= -TAU / 2) d += TAU;
		return d;
	});
	const progress = $derived((w - W_MIN) / (W_MAX - W_MIN));
	const fmtH = (h) => `${h.toFixed(1)} h`;
	const pct = (g) => `${Math.round(Math.abs(g) * 100)}%`;

	let cRec = $state(),
		cGain = $state();
	let ready = $state(false);
	let raf = null,
		lastTime = null,
		prog = 0;

	const F = 'Inter,system-ui,sans-serif';

	function axes(ctx, pad, pw, ph) {
		ctx.strokeStyle = C.axis;
		ctx.lineWidth = 1.2;
		ctx.beginPath();
		ctx.moveTo(pad.l, pad.t);
		ctx.lineTo(pad.l, pad.t + ph);
		ctx.lineTo(pad.l + pw, pad.t + ph);
		ctx.stroke();
	}

	// Text on a patch of the plot colour, so lines under it never run through it.
	function label(ctx, text, x, y, align) {
		ctx.textAlign = align;
		const w = ctx.measureText(text).width;
		const left = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
		const fill = ctx.fillStyle;
		ctx.fillStyle = C.bg;
		ctx.globalAlpha = 0.9;
		ctx.fillRect(left - 3, y - 10, w + 6, 13);
		ctx.globalAlpha = 1;
		ctx.fillStyle = fill;
		ctx.fillText(text, x, y);
	}

	function yTitle(ctx, text, pad, ph) {
		ctx.save();
		ctx.translate(11, pad.t + ph / 2);
		ctx.rotate(-Math.PI / 2);
		ctx.textAlign = 'center';
		ctx.fillText(text, 0, 0);
		ctx.restore();
	}

	function drawRecord() {
		const ctx = cRec.getContext('2d');
		const { W, H } = canvasSize(cRec);
		if (!W || !H) return;
		ctx.clearRect(0, 0, W, H);
		const pad = { l: 44, r: 14, t: 12, b: 32 };
		const pw = W - pad.l - pad.r,
			ph = H - pad.t - pad.b;
		const X = (t) => pad.l + (t / HOURS) * pw;
		const Y = (v) => pad.t + ph - ((v - Y_LO) / (Y_HI - Y_LO)) * ph;
		ctx.fillStyle = C.bg;
		ctx.fillRect(pad.l, pad.t, pw, ph);

		ctx.strokeStyle = C.grid;
		ctx.lineWidth = 0.7;
		ctx.fillStyle = C.muted;
		ctx.font = `9px ${F}`;
		ctx.textAlign = 'right';
		for (let v = 30; v <= Y_HI; v += ph >= 140 ? 10 : 20) {
			ctx.beginPath();
			ctx.moveTo(pad.l, Y(v));
			ctx.lineTo(pad.l + pw, Y(v));
			ctx.stroke();
			ctx.fillText(String(v), pad.l - 5, Y(v) + 3);
		}
		ctx.textAlign = 'center';
		for (let h = 0; h <= HOURS; h += 12) ctx.fillText(String(h), X(h), pad.t + ph + 12);
		ctx.fillText('Time (h)', pad.l + pw / 2, pad.t + ph + 26);
		yTitle(ctx, 'Signal', pad, ph);

		// Window sketch: the span averaged for the point at 60 h.
		const tw = 60;
		const x0 = X(trailing ? tw - w : tw - w / 2),
			x1 = X(trailing ? tw : tw + w / 2);
		ctx.fillStyle = C.gold;
		ctx.globalAlpha = 0.14;
		ctx.fillRect(x0, pad.t, x1 - x0, ph);
		ctx.globalAlpha = 1;
		ctx.strokeStyle = C.gold;
		ctx.lineWidth = 1;
		ctx.beginPath();
		ctx.moveTo(X(tw), pad.t);
		ctx.lineTo(X(tw), pad.t + ph);
		ctx.stroke();
		ctx.fillStyle = C.gold;
		ctx.font = `bold 9.5px ${F}`;
		label(ctx, `window ${fmtH(w)}`, (x0 + x1) / 2, pad.t + 11, 'center');

		// Raw data.
		ctx.strokeStyle = C.axis;
		ctx.globalAlpha = 0.8;
		ctx.lineWidth = 0.9;
		ctx.beginPath();
		RAW.forEach((v, i) => (i ? ctx.lineTo(X(T[i]), Y(v)) : ctx.moveTo(X(T[i]), Y(v))));
		ctx.stroke();
		ctx.globalAlpha = 1;

		// The smooth, broken where the window runs off the record.
		ctx.strokeStyle = C.navy;
		ctx.lineWidth = 2.6;
		ctx.lineJoin = 'round';
		ctx.beginPath();
		let pen = false;
		smooth.forEach((v, i) => {
			if (!Number.isFinite(v)) {
				pen = false;
				return;
			}
			pen ? ctx.lineTo(X(T[i]), Y(v)) : ctx.moveTo(X(T[i]), Y(v));
			pen = true;
		});
		ctx.stroke();

		// Fitted peaks: raw (dashed) and smoothed (solid), once per day.
		for (let d = 0; d < 3; d++) {
			for (const [fit, dash, col] of [
				[smFit, [], C.navy],
				[rawFit, [3, 3], C.red]
			]) {
				const x = X(fit.acrophase + d * TAU);
				ctx.strokeStyle = col;
				ctx.lineWidth = 1.4;
				ctx.setLineDash(dash);
				ctx.beginPath();
				ctx.moveTo(x, pad.t + ph - 14);
				ctx.lineTo(x, pad.t + ph);
				ctx.stroke();
			}
		}
		ctx.setLineDash([]);
		axes(ctx, pad, pw, ph);
	}

	function drawGain() {
		const ctx = cGain.getContext('2d');
		const { W, H } = canvasSize(cGain);
		if (!W || !H) return;
		ctx.clearRect(0, 0, W, H);
		const pad = { l: 44, r: 14, t: 10, b: 32 };
		const pw = W - pad.l - pad.r,
			ph = H - pad.t - pad.b;
		const P_LO = 2,
			P_HI = 48;
		const X = (p) => pad.l + ((p - P_LO) / (P_HI - P_LO)) * pw;
		const Y = (g) => pad.t + ph - (g / 1.05) * ph;
		ctx.fillStyle = C.bg;
		ctx.fillRect(pad.l, pad.t, pw, ph);

		ctx.strokeStyle = C.grid;
		ctx.lineWidth = 0.7;
		ctx.fillStyle = C.muted;
		ctx.font = `9px ${F}`;
		ctx.textAlign = 'right';
		for (let g = 0; g <= 1.001; g += 0.5) {
			ctx.beginPath();
			ctx.moveTo(pad.l, Y(g));
			ctx.lineTo(pad.l + pw, Y(g));
			ctx.stroke();
			ctx.fillText(g.toFixed(1), pad.l - 5, Y(g) + 3);
		}
		ctx.textAlign = 'center';
		for (const p of [4, 8, 12, 16, 24, 32, 40, 48]) ctx.fillText(String(p), X(p), pad.t + ph + 12);
		ctx.fillText('Period of the rhythm (h)', pad.l + pw / 2, pad.t + ph + 26);
		yTitle(ctx, 'Kept', pad, ph);

		ctx.strokeStyle = C.navy;
		ctx.lineWidth = 2;
		ctx.beginPath();
		for (let px = 0; px <= pw; px++) {
			const p = P_LO + (px / pw) * (P_HI - P_LO);
			const y = Y(Math.abs(maGain(w, p)));
			px ? ctx.lineTo(pad.l + px, y) : ctx.moveTo(pad.l + px, y);
		}
		ctx.stroke();

		ctx.font = `bold 9.5px ${F}`;
		for (const [p, g, col] of [
			[TAU, gain24, C.gold],
			[ULTRA, gain4, C.red]
		]) {
			ctx.strokeStyle = col;
			ctx.lineWidth = 1;
			ctx.setLineDash([3, 3]);
			ctx.beginPath();
			ctx.moveTo(X(p), pad.t);
			ctx.lineTo(X(p), pad.t + ph);
			ctx.stroke();
			ctx.setLineDash([]);
			ctx.fillStyle = col;
			ctx.beginPath();
			ctx.arc(X(p), Y(Math.abs(g)), 4.5, 0, 2 * Math.PI);
			ctx.fill();
			// Below the dot when the curve is near the top, above it otherwise.
			const yd = Y(Math.abs(g));
			const y = yd < pad.t + 24 ? yd + 18 : yd - 9;
			label(ctx, `${p} h: ${pct(g)}`, X(p) + 8, y, 'left');
		}
		axes(ctx, pad, pw, ph);
	}

	$effect(() => {
		if (!ready) return;
		drawRecord();
		drawGain();
	});

	function resize() {
		setupCanvas(cRec);
		setupCanvas(cGain);
		drawRecord();
		drawGain();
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
		prog = Math.min(1, prog + (dt / 16000) * speed);
		const next = Math.round((W_MIN + prog * (W_MAX - W_MIN)) * 2) / 2;
		if (next !== w) w = next;
		if (prog >= 1) return stop();
		raf = requestAnimationFrame(loop);
	}

	function toggle() {
		if (playing) return stop();
		if (w >= W_MAX) w = W_MIN;
		prog = progress;
		playing = true;
		lastTime = null;
		raf = requestAnimationFrame(loop);
	}

	function reset() {
		stop();
		w = 3;
		trailing = false;
	}

	function seek(p) {
		stop();
		w = Math.round((W_MIN + p * (W_MAX - W_MIN)) * 2) / 2;
	}

	onMount(() => {
		initPalette();
		resize();
		ready = true;
		const stopResize = observeResize([cRec, cGain], resize);
		return () => {
			stopResize();
			cancelAnimationFrame(raf);
		};
	});
</script>

<div class="anim-embed" style:--anim-h={height}>
	<div class="viz-row one-col sm-row">
		<div class="chart-panel">
			<h3>
				Raw data and a {trailing ? 'trailing' : 'centred'} moving average, {fmtH(w)} window
			</h3>
			<canvas bind:this={cRec}></canvas>
		</div>
	</div>
	<div class="viz-row one-col gain-row">
		<div class="chart-panel">
			<h3>Amplitude kept, sin(πw/τ)/(πw/τ), for a {fmtH(w)} window</h3>
			<canvas bind:this={cGain}></canvas>
		</div>
	</div>

	<div class="legend">
		<div class="legend-item">
			<div class="legend-swatch" style:background={C.axis}></div>
			Raw data (24 h + 4 h rhythms + noise)
		</div>
		<div class="legend-item">
			<div class="legend-swatch" style:background={C.navy}></div>
			Moving average
		</div>
		<div class="legend-item">
			<div class="legend-swatch" style:background={C.gold}></div>
			Window
		</div>
		<div class="legend-item">
			<div class="legend-swatch peak raw"></div>
			Fitted 24 h peak: raw
		</div>
		<div class="legend-item">
			<div class="legend-swatch peak sm"></div>
			smoothed
		</div>
	</div>

	<div class="anim-readout" aria-live="polite">
		<span><span class="anim-lab">Gain at 24 h</span> {gain24.toFixed(3)}</span>
		<span><span class="anim-lab">at 4 h</span> {pct(gain4)}</span>
		<span
			><span class="anim-lab">24 h amplitude</span>
			{rawFit.amplitude.toFixed(2)} → {smFit.amplitude.toFixed(2)} ({Math.round(
				ratio * 100
			)}%)</span
		>
		<span
			><span class="anim-lab">Acrophase</span>
			{fmtH(rawFit.acrophase)} → {fmtH(smFit.acrophase)}
			<span class={Math.abs(shift) >= 0.25 ? 'anim-bad' : ''}
				>({shift >= 0 ? '+' : '−'}{Math.abs(shift).toFixed(1)} h)</span
			></span
		>
	</div>

	<div class="controls">
		<button class="btn" onclick={toggle}>{playing ? '⏸ Pause' : '▶ Play'}</button>
		<button class="btn secondary" onclick={reset}>&#8634; Reset</button>
		<div class="progress-wrap" use:seekBar={{ onseek: seek, label: 'Window width' }}>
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
			<span>Window</span>
			<input
				type="range"
				aria-label="Moving-average window"
				min={W_MIN}
				max={W_MAX}
				step="0.5"
				value={w}
				oninput={(e) => {
					stop();
					w = +e.target.value;
				}}
				aria-valuetext={`${w} hours`}
			/>
			<span class="anim-val">{fmtH(w)}</span>
		</label>
		<div class="anim-seg" role="group" aria-label="Window position">
			{#each [[false, 'Centred'], [true, 'Trailing']] as [value, label] (label)}
				<button
					class={['btn', 'secondary', trailing === value && 'anim-on']}
					aria-pressed={trailing === value}
					onclick={() => (trailing = value)}>{label}</button
				>
			{/each}
		</div>
	</div>
</div>

<style>
	.gain-row {
		flex-grow: 0.6;
	}
	/* In the handbook (the standalone pages size the rows to the window) the
	   figures keep a working height when the text and controls wrap. */
	:global(#content) .sm-row canvas {
		min-height: 190px;
	}
	:global(#content) .gain-row canvas {
		min-height: 120px;
	}
	.legend-swatch.peak {
		width: 2px;
		height: 12px;
		border-radius: 0;
	}
	.legend-swatch.raw {
		background: none;
		border-left: 2px dashed var(--color-error, #c5221f);
	}
	.legend-swatch.sm {
		background: var(--navy);
	}
</style>
