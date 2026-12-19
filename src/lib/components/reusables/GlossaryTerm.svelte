<script>
	// @ts-nocheck
	// A word with a plain definition behind it (U35): "average" in a result sentence, or a small
	// "?" beside a metric name. Hover or keyboard focus shows the definition (core/glossary.js)
	// in a popover, with a "More in the handbook" link where the handbook ships.
	//
	// Accessibility: the trigger is a button; its accessible description (aria-describedby) is
	// the definition itself (a hidden element on <body>, so it is not part of the sentence's
	// own text), so a screen reader reads it on focus without opening anything. The
	// popover (role="tooltip") opens on hover and on focus; Escape closes it; Tab from the
	// trigger moves into the handbook link, and Tab or Escape from the link comes back. A click
	// pins it open (touch screens have no hover) until Escape, a second click or focus leaving.
	//
	// The popover lives on <body> with `position: fixed` (as NodeNoteButton's does): on the
	// canvas a node sits inside a pan/zoom transform and overflow-clipped rows, which would
	// scale or cut an inline popover. Its position follows the trigger every frame while open,
	// so it stays put through pans and zooms, at any zoom.
	import { glossaryEntry } from '$lib/core/glossary.js';
	import { HANDBOOK_URL, handbookAvailable } from '$lib/utils/handbookLink.js';

	let { id, label = null, icon = false } = $props();

	const entry = $derived(glossaryEntry(id));
	const uid = $props.id();
	const defId = `${uid}-def`;
	const popId = `${uid}-pop`;
	const showLink = handbookAvailable();
	const handbookHref = $derived(`${HANDBOOK_URL}#${entry?.anchor ?? ''}`);

	let open = $state(false);
	let pinned = $state(false);
	let triggerEl = $state(null);
	let popEl = $state(null);
	let linkEl = $state(null);
	let pos = $state({ left: 0, top: 0 });
	let placed = $state(false);
	let closeTimer = 0;

	// Body-hosted, like NodeNoteButton's popover (see the header comment).
	function portal(node) {
		document.body.appendChild(node);
		return () => node.remove();
	}

	const GAP = 6;
	const MARGIN = 4;
	function place() {
		if (!triggerEl || !popEl) return;
		const r = triggerEl.getBoundingClientRect();
		const w = popEl.offsetWidth;
		const h = popEl.offsetHeight;
		let left = r.left;
		let top = r.bottom + GAP;
		if (top + h > window.innerHeight - MARGIN) top = r.top - h - GAP;
		if (left + w > window.innerWidth - MARGIN) left = window.innerWidth - w - MARGIN;
		left = Math.max(MARGIN, left);
		top = Math.max(MARGIN, top);
		if (left !== pos.left || top !== pos.top) pos = { left, top };
		placed = true;
	}

	// While open, follow the trigger (a canvas pan or zoom moves it without a scroll event).
	$effect(() => {
		if (!open || !popEl) return;
		place();
		let raf = requestAnimationFrame(function loop() {
			place();
			raf = requestAnimationFrame(loop);
		});
		return () => {
			cancelAnimationFrame(raf);
			placed = false;
		};
	});

	$effect(() => () => clearTimeout(closeTimer));

	function show() {
		clearTimeout(closeTimer);
		open = true;
	}
	// Hover opens it, but not while a mouse button is held: the pointer is then dragging a wire,
	// a node or a selection across the canvas, and a popover opened on the way would cover the
	// port the wire is being dropped on.
	function showOnHover(e) {
		if (e.buttons) return;
		show();
	}
	function hideSoon() {
		if (pinned) return;
		clearTimeout(closeTimer);
		// A short grace period, so the pointer can cross the gap into the popover's link.
		closeTimer = setTimeout(() => (open = false), 150);
	}
	function hide() {
		clearTimeout(closeTimer);
		open = false;
		pinned = false;
	}

	function onTriggerKeydown(e) {
		if (e.key === 'Escape' && open) {
			e.preventDefault();
			e.stopPropagation();
			hide();
		} else if (e.key === 'Tab' && !e.shiftKey && open && linkEl) {
			e.preventDefault();
			linkEl.focus();
		}
	}
	// Focus the trigger without opening the popover again (after Escape).
	let quiet = false;
	function focusTriggerQuietly() {
		quiet = true;
		triggerEl?.focus();
		quiet = false;
	}
	// Tab out of the link goes on to whatever follows the trigger on the page (the popover sits
	// at the end of <body>, so the browser's own order would jump there).
	const TABBABLE =
		'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
	function focusAfterTrigger() {
		const all = [...document.querySelectorAll(TABBABLE)].filter(
			(el) => !popEl?.contains(el) && (el === triggerEl || el.getClientRects().length > 0)
		);
		const next = all[all.indexOf(triggerEl) + 1];
		if (next) next.focus();
		else hide();
	}
	function onLinkKeydown(e) {
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			hide();
			focusTriggerQuietly();
		} else if (e.key === 'Tab') {
			e.preventDefault();
			if (e.shiftKey) triggerEl?.focus();
			else focusAfterTrigger();
		}
	}
	// Focus leaving both the trigger and the popover closes it.
	function onFocusOut(e) {
		const next = e.relatedTarget;
		if (next && (triggerEl?.contains(next) || popEl?.contains(next))) return;
		hide();
	}
</script>

{#if entry}
	<button
		bind:this={triggerEl}
		type="button"
		class={['gloss-trigger', icon ? 'gloss-icon hit-target' : 'gloss-term']}
		aria-label={icon ? `What is ${entry.term}?` : undefined}
		aria-describedby={defId}
		aria-expanded={open}
		aria-controls={open ? popId : undefined}
		data-glossary={id}
		onmouseenter={showOnHover}
		onmouseleave={hideSoon}
		onfocus={() => {
			if (!quiet) show();
		}}
		onfocusout={onFocusOut}
		onkeydown={onTriggerKeydown}
		onpointerdown={(e) => e.stopPropagation()}
		onmousedown={(e) => e.stopPropagation()}
		ondblclick={(e) => e.stopPropagation()}
		onclick={(e) => {
			e.stopPropagation();
			if (pinned) hide();
			else {
				pinned = true;
				show();
			}
		}}
		>{#if icon}?{:else}{label ?? entry.term}{/if}</button
	><span {@attach portal} id={defId} hidden>{entry.text}</span>{#if open}
		<div
			{@attach portal}
			bind:this={popEl}
			id={popId}
			class="gloss-pop"
			role="tooltip"
			style:left="{pos.left}px"
			style:top="{pos.top}px"
			style:visibility={placed ? 'visible' : 'hidden'}
			onmouseenter={showOnHover}
			onmouseleave={hideSoon}
			onfocusout={onFocusOut}
			onpointerdown={(e) => e.stopPropagation()}
		>
			<p class="gloss-text"><strong>{entry.term}</strong>: {entry.text}</p>
			{#if showLink}
				<!-- eslint-disable svelte/no-navigation-without-resolve -- handbook.html is a static file shipped in static/, not a SvelteKit route -->
				<a
					href={handbookHref}
					bind:this={linkEl}
					class="gloss-link"
					target="_blank"
					rel="noopener"
					onkeydown={onLinkKeydown}>More in the handbook</a
				>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
			{/if}
		</div>
	{/if}
{/if}

<style>
	.gloss-trigger {
		margin: 0;
		padding: 0;
		border: 0;
		background: none;
		font: inherit;
		color: inherit;
		cursor: help;
	}
	/* A word in a sentence: a dotted underline says there is more behind it. */
	.gloss-term {
		display: inline;
		line-height: inherit;
		text-decoration: underline dotted var(--color-lightness-55);
		text-underline-offset: 2px;
	}
	.gloss-term:hover,
	.gloss-term[aria-expanded='true'] {
		color: var(--color-accent-text);
		text-decoration-color: currentColor;
	}
	/* A small "?" beside a metric name. */
	.gloss-icon {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 12px;
		height: 12px;
		border: 1px solid var(--color-lightness-65);
		border-radius: 50%;
		font-size: 8px;
		font-weight: 700;
		line-height: 1;
		color: var(--color-text-muted);
		box-sizing: border-box;
	}
	.gloss-icon:hover,
	.gloss-icon[aria-expanded='true'] {
		border-color: var(--color-accent-text);
		color: var(--color-accent-text);
	}

	/* On <body>, viewport-fixed: never clipped by a row or scaled by the canvas zoom. Above the
	   navbar and rail (1000s) and the node note popover, below modals (9999). */
	.gloss-pop {
		position: fixed;
		z-index: 1250;
		max-width: 260px;
		padding: var(--space-4) var(--space-5);
		border: 1px solid rgba(0, 0, 0, 0.18);
		border-radius: var(--radius-md);
		background: var(--surface-card);
		box-shadow: var(--shadow-2);
		font-size: var(--font-sm);
		line-height: 1.4;
		color: var(--color-lightness-25);
		box-sizing: border-box;
		white-space: normal;
		text-align: left;
		cursor: default;
	}
	.gloss-text {
		margin: 0;
	}
	.gloss-link {
		display: inline-block;
		margin-top: var(--space-3);
		font-size: var(--font-xs);
		color: var(--color-accent-text);
	}
</style>
