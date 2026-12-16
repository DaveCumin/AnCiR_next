<script>
	// Binning (book ch04, fig:ch04-binning). One simulated day of one-minute
	// activity counts, generated as the book's figure script does
	// (figures/ch04_preprocessing_figs.py): rest from 23:00 to 07:00, a burst
	// from 07:00 to 09:00, and bouts about three hours apart for the rest of the
	// day, as Poisson counts. The reader widens the bins; each step is the mean
	// of the counts in one bin. Narrow bins remove the minute-to-minute scatter,
	// wide bins start to remove the bouts too.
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
	import { poisson, binMeans, sd, maGain } from '$lib/animMath.js';

	let { height = '500px' } = $props();

	// Bin widths in minutes, each a whole fraction of a day so the bins tile it.
	const WIDTHS = [1, 2, 5, 10, 15, 20, 30, 60, 90, 120, 180, 240];
	const BOUT_H = 3;
	const COUNTS = (() => {
		const rng = seededRNG(20261216);
		return Array.from({ length: 1440 }, (_, m) => {
			const h = m / 60;
			const active = h >= 7 && h < 23;
			let rate = active ? 12 + 6 * Math.cos((2 * Math.PI * (h - 9)) / BOUT_H) : 0.6;
			if (h >= 7 && h < 9) rate += 10;
			return poisson(rng, rate);
		});
	})();
	const Y_MAX = 45;
	// The scatter is measured between 11:00 and 21:00, away from the burst and the rest.
	const inWindow = (startMin, w) => startMin >= 660 && startMin + w <= 1260;
	const RAW_SD = sd(COUNTS.slice(660, 1260));

	let idx = $state(4); // 15 min, the book's first width
	let playing = $state(false);
	let speed = 1;

	const width = $derived(WIDTHS[idx]);
	const means = $derived(binMeans(COUNTS, width));
	const binSd = $derived(sd(means.filter((_, i) => inWindow(i * width, width))));
	const boutKept = $derived(Math.max(0, maGain(width / 60, BOUT_H)));
	const progress = $derived(idx / (WIDTHS.length - 1));
	const fmtW = (w) => (w < 60 ? `${w} min` : `${w / 60} h`);

	let cDay = $state();
	let ready = $state(false);
	let raf = null,
		lastTime = null,
		hold = 0;

	const F = 'Inter,system-ui,sans-serif';

	function draw() {
		const ctx = cDay.getContext('2d');
		const { W, H } = canvasSize(cDay);
		if (!W || !H) return;
		ctx.clearRect(0, 0, W, H);
		const pad = { l: 44, r: 14, t: 12, b: 34 };
		const pw = W - pad.l - pad.r,
			ph = H - pad.t - pad.b;
		const X = (h) => pad.l + (h / 24) * pw;
		const Y = (v) => pad.t + ph - (v / Y_MAX) * ph;

		ctx.fillStyle = C.bg;
		ctx.fillRect(pad.l, pad.t, pw, ph);
		// Rest: before 07:00 and after 23:00.
		ctx.fillStyle = C.grid;
		ctx.globalAlpha = 0.6;
		ctx.fillRect(X(0), pad.t, X(7) - X(0), ph);
		ctx.fillRect(X(23), pad.t, X(24) - X(23), ph);
		ctx.globalAlpha = 1;
		ctx.fillStyle = C.muted;
		ctx.font = `italic 9.5px ${F}`;
		ctx.textAlign = 'center';
		ctx.fillText('rest', (X(0) + X(7)) / 2, pad.t + 14);

		ctx.strokeStyle = C.grid;
		ctx.lineWidth = 0.7;
		ctx.font = `9px ${F}`;
		ctx.textAlign = 'right';
		for (let v = 0; v <= Y_MAX; v += ph >= 140 ? 10 : 20) {
			ctx.beginPath();
			ctx.moveTo(pad.l, Y(v));
			ctx.lineTo(pad.l + pw, Y(v));
			ctx.stroke();
			ctx.fillText(String(v), pad.l - 5, Y(v) + 3);
		}
		ctx.textAlign = 'center';
		for (let h = 0; h <= 24; h += 3) ctx.fillText(String(h), X(h), pad.t + ph + 12);
		ctx.fillText('Clock time (h)', pad.l + pw / 2, pad.t + ph + 27);
		ctx.save();
		ctx.translate(11, pad.t + ph / 2);
		ctx.rotate(-Math.PI / 2);
		ctx.fillText('Counts / min', 0, 0);
		ctx.restore();

		// The one-minute counts.
		ctx.strokeStyle = C.axis;
		ctx.globalAlpha = 0.6;
		ctx.lineWidth = 0.8;
		ctx.beginPath();
		COUNTS.forEach((v, m) => (m ? ctx.lineTo(X(m / 60), Y(v)) : ctx.moveTo(X(0), Y(v))));
		ctx.stroke();
		ctx.globalAlpha = 1;

		// The bin means, as steps (one flat segment per bin, joined by risers).
		if (width > 1) {
			ctx.strokeStyle = C.navy;
			ctx.lineWidth = 2.4;
			ctx.lineJoin = 'miter';
			ctx.beginPath();
			means.forEach((v, i) => {
				const x0 = X((i * width) / 60),
					x1 = X(Math.min(24, ((i + 1) * width) / 60));
				i ? ctx.lineTo(x0, Y(v)) : ctx.moveTo(x0, Y(v));
				ctx.lineTo(x1, Y(v));
			});
			ctx.stroke();
		}

		ctx.strokeStyle = C.axis;
		ctx.lineWidth = 1.2;
		ctx.beginPath();
		ctx.moveTo(pad.l, pad.t);
		ctx.lineTo(pad.l, pad.t + ph);
		ctx.lineTo(pad.l + pw, pad.t + ph);
		ctx.stroke();
	}

	$effect(() => {
		if (!ready) return;
		void means;
		draw();
	});

	function resize() {
		setupCanvas(cDay);
		draw();
	}

	function stop() {
		playing = false;
		cancelAnimationFrame(raf);
	}

	// Hold each width for about 1.4 s at speed 1, then widen.
	function loop(ts) {
		if (!playing) return;
		if (lastTime === null) lastTime = ts;
		hold += Math.min(100, ts - lastTime) * speed;
		lastTime = ts;
		if (hold >= 1400) {
			hold = 0;
			if (idx >= WIDTHS.length - 1) return stop();
			idx++;
		}
		raf = requestAnimationFrame(loop);
	}

	function toggle() {
		if (playing) return stop();
		if (idx >= WIDTHS.length - 1) idx = 0;
		playing = true;
		lastTime = null;
		hold = 0;
		raf = requestAnimationFrame(loop);
	}

	function reset() {
		stop();
		idx = 4;
	}

	function seek(p) {
		stop();
		idx = Math.round(p * (WIDTHS.length - 1));
	}

	onMount(() => {
		initPalette();
		resize();
		ready = true;
		const stopResize = observeResize([cDay], resize);
		return () => {
			stopResize();
			cancelAnimationFrame(raf);
		};
	});
</script>

<div class="anim-embed" style:--anim-h={height}>
	<div class="viz-row one-col bin-row">
		<div class="chart-panel">
			<h3>One day of one-minute activity counts, in {fmtW(width)} bins</h3>
			<canvas bind:this={cDay}></canvas>
		</div>
	</div>

	<div class="legend">
		<div class="legend-item">
			<div class="legend-swatch" style:background={C.axis}></div>
			One-minute counts
		</div>
		<div class="legend-item">
			<div class="legend-swatch" style:background={C.navy}></div>
			Bin means
		</div>
		<div class="legend-item">
			<div class="legend-swatch rest"></div>
			Rest (23:00 to 07:00)
		</div>
	</div>

	<div class="anim-readout" aria-live="polite">
		<span><span class="anim-lab">Bin width</span> {fmtW(width)}</span>
		<span><span class="anim-lab">Values per day</span> 1440 → {means.length}</span>
		<span
			><span class="anim-lab">Spread (SD, 11:00 to 21:00)</span>
			{RAW_SD.toFixed(1)} → {width > 1 ? binSd.toFixed(1) : RAW_SD.toFixed(1)}</span
		>
		<span
			><span class="anim-lab">3 h bouts kept</span> ≈
			<span class={boutKept > 0.8 ? 'anim-good' : boutKept < 0.5 ? 'anim-bad' : ''}
				>{Math.round(boutKept * 100)}%</span
			></span
		>
	</div>

	<div class="controls">
		<button class="btn" onclick={toggle}>{playing ? '⏸ Pause' : '▶ Play'}</button>
		<button class="btn secondary" onclick={reset}>&#8634; Reset</button>
		<div class="progress-wrap" use:seekBar={{ onseek: seek, label: 'Bin width' }}>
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
			<span>Bin width</span>
			<input
				type="range"
				aria-label="Bin width"
				min="0"
				max={WIDTHS.length - 1}
				step="1"
				value={idx}
				oninput={(e) => {
					stop();
					idx = +e.target.value;
				}}
				aria-valuetext={fmtW(width)}
			/>
			<span class="anim-val">{fmtW(width)}</span>
		</label>
	</div>
</div>

<style>
	/* In the handbook (the standalone pages size the rows to the window) the
	   figure keeps a working height when the text and controls wrap. */
	:global(#content) .bin-row canvas {
		min-height: 200px;
	}
	.legend-swatch.rest {
		background: var(--grid);
		height: 10px;
	}
</style>
