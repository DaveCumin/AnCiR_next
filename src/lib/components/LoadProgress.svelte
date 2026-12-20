<script>
	// @ts-nocheck
	// The page's busy indicator. A session load (core/loadProgress.svelte.js) shows its step
	// and real counts until the session has settled; anything else that sets
	// appState.loadingState (the start-up, a URL import) shows its message.
	//
	// Motion is compositor-only (transform and opacity), so the bar's sheen and the spinner
	// keep moving while the main thread is busy mounting nodes or computing: a stalled bar
	// reads as a crash (U32). The fill moves by `transform: scaleX`, never by width. The whole
	// card fades in after 700 ms (a CSS animation delay, so no timer runs either), so a
	// load that finishes in under a second never flashes it; a load whose session is drawn
	// before then restarts that delay for the settling step. It goes the moment the load settles
	// (no fade out: a fading card would briefly show the wrong text, and block clicks).
	import { appState } from '$lib/core/core.svelte.js';
	import { loadProgress } from '$lib/core/loadProgress.svelte.js';

	const session = $derived(loadProgress.active);
	// Everything is drawn; only computes are still running (in the workers, off the main
	// thread). The page is usable, so the card steps aside to the bottom and lets clicks
	// through rather than holding the user up while a long analysis finishes.
	const settling = $derived(session && loadProgress.phase === 'settling');
	const shown = $derived(session || appState.loadingState.isLoading);

	// The steps, in order, each with its share of the bar.
	const PHASES = [
		{ key: 'reading', label: 'Reading', from: 0, to: 0.15 },
		{ key: 'analyses', label: 'Analyses', from: 0.15, to: 0.6 },
		{ key: 'plots', label: 'Plots', from: 0.6, to: 0.9 },
		{ key: 'settling', label: 'Finishing', from: 0.9, to: 0.97 }
	];
	const phaseIndex = $derived(
		Math.max(
			0,
			PHASES.findIndex((p) => p.key === loadProgress.phase)
		)
	);
	const counted = $derived(
		(loadProgress.phase === 'analyses' || loadProgress.phase === 'plots') && loadProgress.total > 0
	);

	// Never moves backwards within a load (the phases only move forward and each count is
	// monotone; this also covers a step whose count restarts).
	let shownFraction = $state(0);
	const fraction = $derived.by(() => {
		const p = PHASES[phaseIndex];
		const inPhase = counted ? loadProgress.done / loadProgress.total : 0.5;
		return p.from + (p.to - p.from) * Math.min(1, Math.max(0, inPhase));
	});
	$effect(() => {
		if (!session) {
			shownFraction = 0;
			return;
		}
		if (fraction > shownFraction) shownFraction = fraction;
	});

	const heading = $derived(
		session
			? loadProgress.label
				? `Opening ${loadProgress.label}`
				: 'Opening session'
			: appState.loadingState.loadingMsg || 'Loading…'
	);
	const step = $derived.by(() => {
		if (!session) return '';
		const { phase, done, total, detail } = loadProgress;
		if (phase === 'analyses') return `Drawing analyses ${done} of ${total}`;
		if (phase === 'plots') return `Rendering plots ${done} of ${total}`;
		if (phase === 'settling')
			return loadProgress.running > 0
				? `Finishing calculations (${loadProgress.running} running)…`
				: 'Finishing calculations…';
		return detail || 'Reading the file…';
	});
</script>

{#if shown}
	<div
		class="load-backdrop"
		class:session
		class:settling
		class:unseen={settling && loadProgress.settlingUnseen}
	>
		<div
			class="load-card"
			role="status"
			aria-live="polite"
			aria-busy="true"
			data-load-phase={session ? loadProgress.phase : 'busy'}
		>
			<div class="load-head">
				<svg class="load-spinner" viewBox="0 0 24 24" aria-hidden="true">
					<circle cx="12" cy="12" r="9" class="track" />
					<path d="M12 3a9 9 0 0 1 9 9" class="arc" />
				</svg>
				<p class="load-title" title={heading}>{heading}</p>
			</div>
			{#if session}
				<p
					class="load-step"
					data-load-done={loadProgress.done}
					data-load-total={loadProgress.total}
				>
					{step}
				</p>
				<div
					class="load-bar"
					role="progressbar"
					aria-label="Session loading progress"
					aria-valuemin="0"
					aria-valuemax="100"
					aria-valuenow={Math.round(shownFraction * 100)}
				>
					<div class="load-bar-fill" style:transform="scaleX({shownFraction})"></div>
					<div class="load-bar-sheen"></div>
				</div>
				<ol class="load-phases" aria-hidden="true">
					{#each PHASES as p, i (p.key)}
						<li class:done={i < phaseIndex} class:current={i === phaseIndex}>{p.label}</li>
					{/each}
				</ol>
			{/if}
		</div>
	</div>
{/if}

<style>
	.load-backdrop {
		position: fixed;
		inset: 0;
		z-index: 9999;
		display: flex;
		align-items: center;
		justify-content: center;
		background: rgba(247, 248, 250, 0.72);
		/* Not shown for loads under a second: the card (and its dimming) fades in late. */
		animation: load-appear 240ms ease-out 700ms both;
		pointer-events: auto;
	}
	/* While the canvas mounts the session (out of sight until it is arranged), dim lightly. */
	.load-backdrop.session {
		background: rgba(247, 248, 250, 0.55);
	}
	.load-backdrop.settling {
		background: transparent;
		align-items: flex-end;
		padding-bottom: var(--space-7);
		pointer-events: none;
	}
	/* The session was drawn before the card had faded in: the card waits its delay again from
	   here (a different animation name restarts it), and shows only if computes still run. */
	.load-backdrop.settling.unseen {
		animation-name: load-appear-late;
	}
	.load-backdrop.settling .load-card {
		pointer-events: auto;
	}

	.load-card {
		width: min(360px, calc(100vw - 2 * var(--space-7)));
		box-sizing: border-box;
		padding: var(--space-6) var(--space-6) var(--space-5);
		background: var(--surface-card);
		border: 1px solid var(--color-lightness-85);
		border-radius: var(--radius-lg);
		box-shadow: var(--shadow-3);
		font-family: var(--font-sans);
		color: var(--color-lightness-15);
	}

	.load-head {
		display: flex;
		align-items: center;
		gap: var(--space-4);
		min-width: 0;
	}
	.load-title {
		margin: 0;
		font-size: var(--font-body);
		font-weight: 600;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		min-width: 0;
	}

	.load-spinner {
		flex: none;
		width: 20px;
		height: 20px;
		animation: load-spin 0.9s linear infinite;
		will-change: transform;
	}
	.load-spinner .track {
		fill: none;
		stroke: var(--color-lightness-85);
		stroke-width: 2.5;
	}
	.load-spinner .arc {
		fill: none;
		stroke: var(--color-accent-fill);
		stroke-width: 2.5;
		stroke-linecap: round;
	}

	.load-step {
		margin: var(--space-5) 0 var(--space-3);
		font-size: var(--font-lg);
		color: var(--color-text-muted);
		font-variant-numeric: tabular-nums;
		min-height: 1.3em;
	}

	.load-bar {
		position: relative;
		height: 6px;
		border-radius: 3px;
		overflow: hidden;
		background: var(--color-lightness-92);
	}
	.load-bar-fill {
		position: absolute;
		inset: 0;
		background: var(--color-accent-fill);
		transform-origin: left center;
		transition: transform 300ms ease-out;
		will-change: transform;
	}
	/* Keeps moving whatever the main thread is doing: a transform animation runs on the
	   compositor. */
	.load-bar-sheen {
		position: absolute;
		inset: 0;
		background: linear-gradient(
			90deg,
			transparent 0%,
			rgba(255, 255, 255, 0.55) 50%,
			transparent 100%
		);
		transform: translateX(-100%);
		animation: load-sheen 1.4s ease-in-out infinite;
		will-change: transform;
	}

	.load-phases {
		display: flex;
		justify-content: space-between;
		gap: var(--space-2);
		margin: var(--space-4) 0 0;
		padding: 0;
		list-style: none;
		font-size: var(--font-xs);
		color: var(--color-lightness-55);
	}
	.load-phases li.done {
		color: var(--color-text-muted);
	}
	.load-phases li.current {
		color: var(--color-accent-text);
		font-weight: 600;
	}

	@keyframes load-appear {
		from {
			opacity: 0;
		}
		to {
			opacity: 1;
		}
	}
	@keyframes load-appear-late {
		from {
			opacity: 0;
		}
		to {
			opacity: 1;
		}
	}
	@keyframes load-spin {
		to {
			transform: rotate(360deg);
		}
	}
	@keyframes load-sheen {
		to {
			transform: translateX(100%);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.load-spinner,
		.load-bar-sheen {
			animation-duration: 3s;
		}
		.load-bar-fill {
			transition: none;
		}
	}
</style>
