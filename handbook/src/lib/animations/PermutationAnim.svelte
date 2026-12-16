<script>
	import { onMount } from 'svelte';
	import {
		C,
		setupCanvas,
		seededRNG,
		initPalette,
		canvasSize,
		observeResize,
		seekBar
	} from '$lib/animUtils.js';

	let { height = '520px' } = $props();

	// ── two groups, fixed so the animation is reproducible ────────────────────
	const rng = seededRNG(17);
	function gauss() {
		let u = 0,
			v = 0;
		while (!u) u = rng();
		while (!v) v = rng();
		return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
	}
	const NA = 12,
		NB = 12;
	const A = Array.from({ length: NA }, () => 52 + gauss() * 6);
	const B = Array.from({ length: NB }, () => 44 + gauss() * 6);
	const ALL = [...A, ...B];
	const N = ALL.length;

	const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
	const OBS = mean(A) - mean(B); // the observed difference

	// ── the permutation null: shuffle labels, recompute the difference ────────
	const NPERM = 400;
	const prng = seededRNG(29);
	const NULLS = [];
	const ASSIGN = []; // remember each shuffle so we can show it
	{
		const idx = [...Array(N).keys()];
		for (let p = 0; p < NPERM; p++) {
			for (let i = N - 1; i > 0; i--) {
				const j = Math.floor(prng() * (i + 1));
				[idx[i], idx[j]] = [idx[j], idx[i]];
			}
			const inA = new Set(idx.slice(0, NA));
			const a = [],
				b = [];
			ALL.forEach((v, i) => (inA.has(i) ? a : b).push(v));
			NULLS.push(mean(a) - mean(b));
			ASSIGN.push(new Set(inA));
		}
	}
	// two-sided p, with the observed value included in its own reference set
	const pAt = (k) => {
		const seen = NULLS.slice(0, k);
		const extreme = seen.filter((d) => Math.abs(d) >= Math.abs(OBS)).length;
		return (extreme + 1) / (seen.length + 1);
	};

	const LO = Math.min(...NULLS, -Math.abs(OBS)) - 1;
	const HI = Math.max(...NULLS, Math.abs(OBS)) + 1;
	const NBIN = 40;
	const binOf = (d) => Math.min(NBIN - 1, Math.max(0, Math.floor(((d - LO) / (HI - LO)) * NBIN)));

	// Playback position in shuffles: shuffle j runs from j − 1 to j. In the
	// first MOVE of it the values that change group travel to their new row
	// (keeping their own group's colour); then its difference joins the null.
	// The first shuffles are slow enough to follow, later ones fly by.
	const TOTAL = NPERM;
	const MOVE = 0.6;
	const ORIGINAL = new Set([...Array(NA).keys()]);
	const shuffleMs = (j) => (j < 4 ? 1800 : j < 12 ? 650 : j < 30 ? 160 : 20);
	const assignAt = (j) => (j <= 0 ? ORIGINAL : ASSIGN[Math.min(j, NPERM) - 1]);
	const ease = (x) => (x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2);
	// How many of group A's values sit in shuffled B (as many of B's sit in A).
	const swapped = (inA) => NA - [...ORIGINAL].filter((i) => inA.has(i)).length;

	/** The state shown at playback position `pos`. */
	function stateAt(pos) {
		if (pos >= TOTAL) return { counted: TOTAL, from: assignAt(TOTAL), to: assignAt(TOTAL), t: 1 };
		const done = Math.floor(pos),
			frac = pos - done;
		const t = ease(Math.min(1, frac / MOVE));
		return {
			counted: done + (frac >= MOVE ? 1 : 0),
			from: assignAt(done),
			to: assignAt(done + 1),
			t: frac === 0 ? 0 : t
		};
	}

	let frame = 0,
		playing = false,
		raf = null,
		lastTime = null,
		speed = 1;
	let cTop, cBot, btnPlay, progFill, stepInd;
	const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

	function resize() {
		if (cTop) setupCanvas(cTop);
		if (cBot) setupCanvas(cBot);
		draw(frame);
	}

	function draw(f) {
		const pos = clamp(f, 0, TOTAL);
		const st = stateAt(pos);
		const k = st.counted;
		drawGroups(st);
		drawNull(k);
		if (progFill) progFill.style.width = (pos / TOTAL) * 100 + '%';
		if (stepInd) {
			// eslint-disable-next-line svelte/no-dom-manipulating -- imperative animation transport; these label/button nodes are written by the rAF loop, not rendered by Svelte
			stepInd.textContent =
				k === 0
					? `Observed difference = ${OBS.toFixed(2)}`
					: `${k} shuffles · p = ${pAt(k).toFixed(3)}`;
		}
	}

	// top: the data in the rows of the current shuffle, each value coloured by
	// the group it was measured in, so a shuffle visibly swaps values between rows
	function drawGroups({ counted, from, to, t }) {
		const ctx = cTop.getContext('2d');
		const { W, H } = canvasSize(cTop);
		if (!W || !H) return;
		ctx.clearRect(0, 0, W, H);
		const L = 74, // room for the 'shuffled A' row label
			R = 16,
			T = 26,
			B = 30;
		const pw = W - L - R,
			ph = H - T - B;
		const F = 'Inter,system-ui,sans-serif';
		const vmin = Math.min(...ALL) - 3,
			vmax = Math.max(...ALL) + 3;
		const X = (v) => L + ((v - vmin) / (vmax - vmin)) * pw;

		const shuffling = counted > 0 || t > 0;
		const rowA = T + ph * 0.3,
			rowB = T + ph * 0.72;

		ctx.fillStyle = C.muted;
		ctx.font = '11px ' + F;
		ctx.textAlign = 'right';
		ctx.fillText(shuffling ? 'shuffled A' : 'group A', L - 8, rowA + 4);
		ctx.fillText(shuffling ? 'shuffled B' : 'group B', L - 8, rowB + 4);
		ctx.strokeStyle = C.grid;
		ctx.lineWidth = 1;
		for (const row of [rowA, rowB]) {
			ctx.beginPath();
			ctx.moveTo(L, row);
			ctx.lineTo(L + pw, row);
			ctx.stroke();
		}

		// The settled assignment: the one whose difference is shown.
		const shown = t >= 1 ? to : from;
		const a = [],
			b = [];
		ALL.forEach((v, i) => (shown.has(i) ? a : b).push(v));

		// group means of the settled assignment
		[
			[a, rowA],
			[b, rowB]
		].forEach(([g, row]) => {
			if (!g.length) return;
			const m = mean(g);
			ctx.strokeStyle = C.text;
			ctx.lineWidth = 2.5;
			ctx.beginPath();
			ctx.moveTo(X(m), row - 15);
			ctx.lineTo(X(m), row + 15);
			ctx.stroke();
		});

		// Values: moving ones travel between the rows along a gentle arc.
		ALL.forEach((v, i) => {
			const y0 = from.has(i) ? rowA : rowB,
				y1 = to.has(i) ? rowA : rowB;
			const moving = y0 !== y1 && t > 0 && t < 1;
			const y = y0 + (y1 - y0) * t;
			const x = X(v) + (moving ? Math.sin(Math.PI * t) * 10 : 0);
			ctx.beginPath();
			ctx.arc(x, y, moving ? 5.2 : 4.4, 0, 2 * Math.PI);
			ctx.fillStyle = i < NA ? C.navy : C.data2;
			ctx.globalAlpha = 0.9;
			ctx.fill();
			ctx.globalAlpha = 1;
			ctx.strokeStyle = C.surface;
			ctx.lineWidth = 1;
			ctx.stroke();
		});

		ctx.fillStyle = C.text;
		ctx.font = 'bold 11px ' + F;
		ctx.textAlign = 'center';
		// The caption describes the shuffle in progress (its destination).
		const cur = t > 0 ? to : from;
		const ca = [],
			cb = [];
		ALL.forEach((v, i) => (cur.has(i) ? ca : cb).push(v));
		const d = mean(ca) - mean(cb);
		ctx.fillText(
			shuffling
				? `labels swapped: ${swapped(cur)} of ${NA}  ·  difference for this shuffle = ${d.toFixed(2)}`
				: `observed difference = ${OBS.toFixed(2)}`,
			L + pw / 2,
			T - 10
		);
		ctx.fillStyle = C.muted;
		ctx.font = '10px ' + F;
		ctx.fillText('measured value', L + pw / 2, T + ph + 20);
	}

	// bottom: the null distribution building, with the observed value marked
	function drawNull(k) {
		const ctx = cBot.getContext('2d');
		const { W, H } = canvasSize(cBot);
		if (!W || !H) return;
		ctx.clearRect(0, 0, W, H);
		const L = 60,
			R = 16,
			T = 20,
			B = 34;
		const pw = W - L - R,
			ph = H - T - B;
		const F = 'Inter,system-ui,sans-serif';
		const X = (d) => L + ((d - LO) / (HI - LO)) * pw;

		ctx.fillStyle = C.bg;
		ctx.fillRect(L, T, pw, ph);

		const counts = new Array(NBIN).fill(0);
		for (let i = 0; i < k; i++) counts[binOf(NULLS[i])]++;
		const cmax = Math.max(4, ...counts);
		const bw = pw / NBIN;

		counts.forEach((c, i) => {
			if (!c) return;
			const centre = LO + ((i + 0.5) / NBIN) * (HI - LO);
			const isExtreme = Math.abs(centre) >= Math.abs(OBS);
			const h = (c / cmax) * ph * 0.92;
			ctx.fillStyle = isExtreme ? C.gold : C.blue;
			ctx.fillRect(L + i * bw + 0.5, T + ph - h, bw - 1, h);
		});

		// the observed difference, and its mirror (two-sided)
		[OBS, -OBS].forEach((v, i) => {
			ctx.strokeStyle = C.red;
			ctx.lineWidth = i ? 1.2 : 2.2;
			ctx.setLineDash(i ? [4, 3] : []);
			ctx.beginPath();
			ctx.moveTo(X(v), T);
			ctx.lineTo(X(v), T + ph);
			ctx.stroke();
			ctx.setLineDash([]);
		});
		ctx.fillStyle = C.red;
		ctx.font = 'bold 10px ' + F;
		ctx.textAlign = 'left';
		ctx.fillText('observed', X(OBS) + 5, T + 12);

		ctx.strokeStyle = C.border;
		ctx.lineWidth = 1;
		ctx.strokeRect(L, T, pw, ph);
		ctx.fillStyle = C.muted;
		ctx.font = '10px ' + F;
		ctx.textAlign = 'center';
		for (let d = Math.ceil(LO / 4) * 4; d <= HI; d += 4)
			ctx.fillText(d.toFixed(0), X(d), T + ph + 15);
		ctx.fillText('difference in means if the labels meant nothing', L + pw / 2, T + ph + 30);
		ctx.textAlign = 'right';
		ctx.fillText('count', L - 8, T + 10);
	}

	function loop(ts) {
		if (!playing) return;
		if (lastTime === null) lastTime = ts;
		const dt = ts - lastTime;
		lastTime = ts;
		// Advance through the shuffles at each one's own pace (capped dt, so a
		// background tab does not jump ahead).
		let budget = Math.min(100, dt) * speed;
		while (budget > 0 && frame < TOTAL) {
			const j = Math.floor(frame);
			const left = (j + 1 - frame) * shuffleMs(j);
			if (budget < left) {
				frame += budget / shuffleMs(j);
				budget = 0;
			} else {
				frame = j + 1;
				budget -= left;
			}
		}
		frame = Math.min(frame, TOTAL);
		draw(frame);
		if (frame >= TOTAL) {
			playing = false;
			// eslint-disable-next-line svelte/no-dom-manipulating -- imperative animation transport; these label/button nodes are written by the rAF loop, not rendered by Svelte
			btnPlay.textContent = '▶ Play';
			return;
		}
		raf = requestAnimationFrame(loop);
	}
	function toggle() {
		if (frame >= TOTAL) reset();
		playing = !playing;
		// eslint-disable-next-line svelte/no-dom-manipulating -- imperative animation transport; these label/button nodes are written by the rAF loop, not rendered by Svelte
		btnPlay.textContent = playing ? '⏸ Pause' : '▶ Play';
		if (playing) {
			lastTime = null;
			raf = requestAnimationFrame(loop);
		} else cancelAnimationFrame(raf);
	}
	function reset() {
		playing = false;
		cancelAnimationFrame(raf);
		frame = 0;
		lastTime = null;
		// eslint-disable-next-line svelte/no-dom-manipulating -- imperative animation transport; these label/button nodes are written by the rAF loop, not rendered by Svelte
		btnPlay.textContent = '▶ Play';
		draw(0);
	}
	function seek(p) {
		frame = Math.round(p * TOTAL);
		draw(frame);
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
	<div class="viz-row one-col">
		<div class="chart-panel">
			<h3>The data, shuffled between the groups at random</h3>
			<canvas bind:this={cTop}></canvas>
		</div>
	</div>
	<div class="viz-row one-col">
		<div class="chart-panel">
			<h3>The null distribution, built one shuffle at a time</h3>
			<canvas bind:this={cBot}></canvas>
		</div>
	</div>

	<div class="legend">
		<div class="legend-item">
			<div class="legend-dot" style="background: var(--navy)"></div>
			Value measured in group A
		</div>
		<div class="legend-item">
			<div class="legend-dot" style="background: var(--data2)"></div>
			Value measured in group B
		</div>
		<div class="legend-item">
			<div class="legend-swatch" style="background: var(--blue)"></div>
			Shuffles less extreme
		</div>
		<div class="legend-item">
			<div class="legend-swatch" style="background: var(--gold)"></div>
			Shuffles at least as extreme
		</div>
		<div class="legend-item">
			<div class="legend-swatch" style="background: var(--red)"></div>
			Observed difference
		</div>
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
				min="0.2"
				max="4"
				step="0.1"
				value="1"
				oninput={(e) => {
					speed = +e.target.value;
				}}
			/>
		</div>
		<div class="step-indicator" bind:this={stepInd}>Ready</div>
	</div>
</div>

<style>
	.legend-dot {
		width: 9px;
		height: 9px;
		border-radius: 50%;
		flex-shrink: 0;
	}
</style>
