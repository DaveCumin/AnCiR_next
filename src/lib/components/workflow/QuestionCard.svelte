<script>
	// @ts-nocheck
	// "What do you want to know?" (UX review 2026-12-18, U34): a small card in the canvas's top
	// left corner, shown while the session holds data but nothing made from it yet (after an
	// import, or on opening such a session). Four plain questions, each answered by the
	// canonical chain of nodes wired to the user's columns (questionChains.js, made by
	// autoWireSpawn.answerQuestion through `onask`). It covers a corner only: the canvas stays
	// usable around it. Closing it keeps it closed in this browser (questionCardPrefs).
	import { onMount } from 'svelte';
	import Icon from '$lib/icons/Icon.svelte';
	import { announce } from '$lib/utils/announce.js';
	import { QUESTIONS } from './questionChains.js';
	import { dismissQuestionCard } from './questionCardPrefs.svelte.js';

	/**
	 * sources: data sources that can be asked about (each has a time and a number column).
	 * onask(key, source): makes the chain; returns { ok, message }.
	 */
	let { sources = [], onask } = $props();

	const uid = $props.id();

	// A sentence under each question, saying what it will make.
	const HINTS = {
		rhythm: 'Fits a daily curve and tests it',
		peak: 'Finds the time of day it is highest',
		overTime: 'Plots every value against time',
		compare: 'Lines up days, or groups, side by side'
	};

	// The data the questions are about: the newest source unless the user picks another.
	let picked = $state(null);
	const source = $derived(
		sources.find((s) => s.nodeId === picked) ?? sources[sources.length - 1] ?? null
	);
	// A question that could not be answered says why, here, for as long as the card is about the
	// same data (a different source, picked or newly imported, starts with no message).
	let failure = $state(null);
	const message = $derived(failure && failure.nodeId === source?.nodeId ? failure.text : '');

	onMount(() => {
		announce('What do you want to know? Four questions about your data are on the canvas.');
	});

	function ask(key) {
		if (!source) return;
		const result = onask?.(key, source);
		failure = result && !result.ok ? { nodeId: source.nodeId, text: result.message } : null;
		// Read out too: the line appears in the card, away from the button that was pressed.
		if (failure) announce(failure.text);
	}
</script>

<section class="question-card" aria-labelledby="{uid}-title" data-testid="question-card">
	<div class="qc-head">
		<h2 id="{uid}-title" class="qc-title">What do you want to know?</h2>
		<button
			type="button"
			class="icon qc-close"
			aria-label="Close these questions (they will not show again)"
			title="Close. To see these again: Help, then Show the starter questions."
			onclick={dismissQuestionCard}
		>
			<Icon name="close" width={12} height={12} />
		</button>
	</div>
	{#if sources.length > 1}
		<label class="qc-about">
			<span>About</span>
			<select value={source?.nodeId} onchange={(e) => (picked = e.currentTarget.value)}>
				{#each sources as s (s.nodeId)}
					<option value={s.nodeId}>{s.name}</option>
				{/each}
			</select>
		</label>
	{:else if source}
		<p class="qc-about">About <strong>{source.name}</strong></p>
	{/if}
	<ul class="qc-list">
		{#each QUESTIONS as q (q.key)}
			<li>
				<button type="button" class="qc-question" onclick={() => ask(q.key)}>
					<span class="qc-q">{q.label}</span>
					<span class="qc-hint">{HINTS[q.key]}</span>
				</button>
			</li>
		{/each}
	</ul>
	{#if message}
		<p class="qc-message" data-testid="question-card-message">{message}</p>
	{/if}
</section>

<style>
	.question-card {
		position: absolute;
		top: var(--space-6);
		left: var(--space-6);
		z-index: 24;
		width: 272px;
		max-width: calc(100% - 2 * var(--space-6));
		padding: var(--space-5) var(--space-5) var(--space-4);
		background: var(--surface-card);
		border: 1px solid var(--divider);
		border-radius: var(--radius-lg);
		box-shadow: var(--shadow-2);
		box-sizing: border-box;
	}
	.qc-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: var(--space-4);
	}
	.qc-title {
		margin: 0;
		font-size: var(--font-lg);
		font-weight: 600;
		line-height: 1.3;
		color: var(--color-lightness-20);
	}
	.qc-close {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex: none;
		width: var(--hit-target-min);
		height: var(--hit-target-min);
		margin: calc(-1 * var(--space-2)) calc(-1 * var(--space-2)) 0 0;
		padding: 0;
		border: none;
		border-radius: var(--radius-sm);
		background: none;
		color: var(--color-text-muted);
		cursor: pointer;
	}
	.qc-close:hover {
		background: var(--color-lightness-95);
		color: var(--color-lightness-25);
	}
	.qc-about {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		margin: var(--space-2) 0 var(--space-4);
		font-size: var(--font-sm);
		color: var(--color-text-muted);
		overflow-wrap: anywhere;
	}
	.qc-about select {
		flex: 1;
		min-width: 0;
		font-size: var(--font-sm);
		color: var(--color-lightness-25);
	}
	.qc-about strong {
		font-weight: 600;
		color: var(--color-lightness-25);
	}
	.qc-list {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.qc-question {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: var(--space-1);
		width: 100%;
		padding: var(--space-3) var(--space-4);
		border: 1px solid var(--color-lightness-88);
		border-radius: var(--radius-md);
		background: var(--surface-card);
		text-align: left;
		cursor: pointer;
	}
	.qc-question:hover {
		border-color: var(--color-accent);
		background: var(--color-info-bg);
	}
	.qc-q {
		font-size: var(--font-md);
		font-weight: 600;
		color: var(--color-accent-text);
	}
	.qc-hint {
		font-size: var(--font-sm);
		color: var(--color-text-muted);
	}
	.qc-message {
		margin: var(--space-4) 0 0;
		padding: var(--space-3) var(--space-4);
		font-size: var(--font-sm);
		line-height: 1.4;
		color: var(--color-warning-text);
		background: var(--color-warning-bg);
		border-radius: var(--radius-sm);
	}
</style>
