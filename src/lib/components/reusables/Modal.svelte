<!-- 
Template from svelte offcial
https://svelte.dev/playground/modal?version=5.33.7
 -->
<script>
	import Icon from '$lib/icons/Icon.svelte';

	let {
		showModal = $bindable(),
		onclose = () => {},
		onopen = () => {},
		header,
		children,
		button,
		showCloseButton = true,
		width = '36rem',
		max_height = '75vh',
		// The dialog's accessible name. Without it the dialog is named by the first heading in
		// the header snippet (every modal's <h2>), so a screen reader says "Settings, dialog".
		label = '',
		// A dialog that takes OS files dropped on it (Import data, Load session): called with the
		// dropped FileList. The dialog then shows the drop overlay while a file is dragged over
		// it, and the page-wide drop guard (fileDropGuard.svelte.js) leaves the drop to it.
		onFileDrop = null
	} = $props();
	import { fade } from 'svelte/transition';
	import { canvasFileDrop } from '$lib/core/canvasFileDrop.js';
	import FileDropOverlay from '$lib/components/reusables/FileDropOverlay.svelte';
	import { modalStack, tourCard, pushModal } from '$lib/components/tour/tourCardHost.svelte.js';

	let fileDrag = $state({ active: false, hint: null });

	/** Attachment: the dialog takes dropped files when the caller handles them. */
	function acceptFiles(node) {
		const handle = onFileDrop;
		if (!handle) return;
		const action = canvasFileDrop(node, {
			onActive: (active, hint) => (fileDrag = { active, hint }),
			onDrop: (files) => handle(files)
		});
		return () => {
			action.destroy();
			fileDrag = { active: false, hint: null };
		};
	}

	let dialog = $state();

	const headingId = $props.id();
	let headerEl = $state();

	// Name the dialog after its header's heading (aria-labelledby), unless `label` names it.
	$effect(() => {
		if (!dialog || label) return;
		const heading = headerEl?.querySelector('h1, h2, h3, h4, h5, h6');
		if (!heading) {
			dialog.removeAttribute('aria-labelledby');
			return;
		}
		if (!heading.id) heading.id = `${headingId}-heading`;
		dialog.setAttribute('aria-labelledby', heading.id);
	});

	// While open, this dialog is on the modal stack; the topmost one hosts the tour card,
	// since the page outside a modal dialog is inert (tourCardHost.svelte.js).
	$effect(() => {
		if (showModal) return pushModal(headingId);
	});
	const hostsTourCard = $derived(
		!!tourCard.snippet && modalStack[modalStack.length - 1] === headingId
	);
	// During a tour the dialog opens and closes without the fade: a fading dialog kept its copy
	// of the tour card (and its Next and Back buttons) in the page for the fade's 360 ms while
	// TourOverlay already showed the card again, so the page had two.
	const fadeMs = $derived(tourCard.snippet ? 0 : 360);

	$effect(() => {
		if (showModal && !dialog?.open) {
			dialog?.showModal();
			onopen();
		} else if (!showModal && dialog?.open) {
			close();
		}
	});

	function close() {
		showModal = false;
		dialog.close();
		onclose();
	}
</script>

{#if showModal}
	<div class="backdrop" transition:fade={{ duration: fadeMs }}>
		<!-- The dialog is in the top layer visually but still a DOM descendant of
		     wherever it was mounted, so its clicks, pointer-downs and wheel events would
		     bubble into the host (a canvas that deselects on click, pans on pointerdown
		     and zooms on wheel, unmounting the modal mid-interaction). A modal owns its
		     input; stop them here. -->
		<dialog
			style="width: calc({width} + 2em); max-height: calc({max_height} + 2em)"
			bind:this={dialog}
			aria-label={label || undefined}
			onclose={() => {
				// The browser closed the dialog itself (Escape), so close() never ran and the
				// caller's onclose is still owed (ROB-25). When close() did run it set showModal
				// false before dialog.close(), so this skips it and onclose runs once.
				if (!showModal) return;
				showModal = false;
				onclose();
			}}
			onclick={(e) => {
				e.stopPropagation();
				if (e.target === dialog) {
					close();
				}
			}}
			onpointerdown={(e) => e.stopPropagation()}
			onwheel={(e) => e.stopPropagation()}
			{@attach acceptFiles}
			transition:fade={{ duration: fadeMs }}
		>
			<!-- The close button sits in its own bar above the scrolling body, so a long dialog
			     scrolls BELOW it and never under it (it used to be position: fixed over the
			     content, covering whatever scrolled past). -->
			{#if showCloseButton}
				<div class="modal-topbar">
					<button class="modal-close" aria-label="Close" onclick={() => close()}>
						<Icon name="close" width={16} height={16} className="close" />
					</button>
				</div>
			{/if}

			<div class="modal-body" class:no-topbar={!showCloseButton}>
				<div class="dialog-container">
					{#if header}<div class="modal-header" bind:this={headerEl}>{@render header()}</div>{/if}
					{@render children?.()}
				</div>
			</div>
			<!-- The actions sit in a footer below the scrolling body, so the way forward
			     ("Confirm import", "Download CSV") is always in view, however long the body. -->
			{#if button}
				<div class="modal-footer">{@render button()}</div>
			{/if}
			{#if fileDrag.active}
				<FileDropOverlay hint={fileDrag.hint} />
			{/if}
			{#if hostsTourCard}
				{@render tourCard.snippet()}
			{/if}
		</dialog>
	</div>
{/if}

<style>
	dialog {
		border-radius: var(--radius-lg);
		border: 1px solid var(--color-lightness-85);
		box-shadow: var(--shadow-3);
		/* The body scrolls, not the dialog: the top bar stays put above it. The 1em side
		   padding moved onto the body, so the inline width and max-height add it back (same outer and
		   content widths as before). */
		padding: 0;
		overflow: hidden;
	}
	dialog[open] {
		display: flex;
		flex-direction: column;
	}
	.modal-topbar {
		flex: none;
		display: flex;
		justify-content: flex-end;
		padding: var(--space-3) var(--space-3) 0;
	}
	.modal-body {
		flex: 1 1 auto;
		min-height: 0;
		overflow: auto;
		padding: 0 1em 1em;
	}
	/* Without the bar, the content starts where it always did (1em less the old 5px pull-up). */
	.modal-body.no-topbar {
		padding-top: calc(1em - 5px);
	}
	/* A modal owns its pointer events, whatever its host does with them. The plot
	   toolbar mounts its Save dialog inside a `pointer-events: none` host (so the
	   toolbar strip lets clicks fall through to the canvas), and without this the
	   inherited value made the whole dialog unclickable. */
	dialog,
	.backdrop {
		pointer-events: auto;
	}
	/* The dim-and-blur sits on the dialog's own ::backdrop, in the top layer, so it covers
	   everything outside the dialog whatever its z-index (the "New here?" callout, the
	   canvas chrome). The wrapper div only carries the fade transition. */
	dialog::backdrop {
		background: rgba(255, 255, 255, 0.8);
		backdrop-filter: blur(2px);
	}

	.dialog-container {
		margin: 0 20px 20px;
	}

	.modal-footer {
		flex: none;
		padding: var(--space-3) calc(1em + 20px);
		border-top: 1px solid var(--color-lightness-90);
		background: var(--surface-card);
	}
	/* A footer whose snippet has nothing to offer yet (no file chosen) takes no room. */
	.modal-footer:not(:has(button)) {
		display: none;
	}
	.modal-footer :global(button.dialog-button) {
		margin-top: 0;
	}

	.modal-close {
		appearance: none;
		display: flex;
		justify-content: center;
		align-items: center;
		width: 24px;
		height: 24px;
		padding: 0;
		border: none;
		border-radius: 50%;
		background-color: transparent;
		cursor: pointer;
	}
</style>
