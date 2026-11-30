<script>
	import { formatP, isPValueLabel } from '$lib/utils/formatNumber.js';
	import {
		core,
		getStoredValue,
		removeStoredValue,
		renameStoredValue
	} from '$lib/core/core.svelte.js';
	import Icon from '$lib/icons/Icon.svelte';

	let editingKey = $state(null);
	let editName = $state('');

	function startEdit(key) {
		editingKey = key;
		editName = key;
	}

	function commitEdit(oldKey) {
		if (editName && editName !== oldKey) {
			renameStoredValue(oldKey, editName);
		}
		editingKey = null;
	}

	function handleKeydown(e, oldKey) {
		if (e.key === 'Enter') commitEdit(oldKey);
		if (e.key === 'Escape') editingKey = null;
	}

	let entries = $derived(Object.entries(core.storedValues));

	// Six significant figures; a stored p-value (named `..._p`, `..._pvalue`) by the app's p
	// rule, so one that underflowed never reads as 0.00000 (utils/formatNumber.js).
	function shownValue(key) {
		const v = getStoredValue(key);
		if (typeof v !== 'number') return v;
		return isPValueLabel(key) && v >= 0 && v <= 1 ? formatP(v) : v.toPrecision(6);
	}
</script>

<div class="heading">
	<p>Stored values</p>
</div>

<div class="stored-list">
	{#if entries.length === 0}
		<p class="empty-hint">
			No stored values yet. Use the 💾 buttons in Cosinor, Fit trend, or Actogram outputs to save
			computed values.
		</p>
	{:else}
		{#each entries as [key, entry] (key)}
			<div class="sv-row">
				{#if editingKey === key}
					<input
						class="sv-name-input"
						bind:value={editName}
						onkeydown={(e) => handleKeydown(e, key)}
					/>
					<span class="sv-value">{shownValue(key)}</span>
					<button class="sv-action sv-action-visible" onclick={() => commitEdit(key)} title="Save"
						>✓</button
					>
				{:else}
					<span class="sv-name" title={entry.source || key}>{key}</span>
					<span class="sv-value">{shownValue(key)}</span>
					<button class="sv-action" onclick={() => startEdit(key)} title="Rename">✏️</button>
					<button class="sv-action" onclick={() => removeStoredValue(key)} title="Delete">
						<Icon name="trash" width={14} height={14} className="menu-icon" />
					</button>
				{/if}
			</div>
		{/each}
	{/if}
</div>

<style>
	.heading {
		position: sticky;
		top: 0;
		width: 100%;
		height: 2rem;
		display: flex;
		flex-direction: row;
		justify-content: space-between;
		align-items: center;
		border-bottom: 1px solid var(--color-lightness-85);
		background-color: var(--surface-card);
		z-index: 999;
	}

	.heading p {
		margin-left: var(--space-5);
		font-weight: 600;
	}

	.stored-list {
		width: 100%;
		margin-top: var(--space-2);
		padding: 0 var(--space-4);
	}

	.empty-hint {
		font-size: var(--font-sm);
		color: var(--color-text-muted);
		padding: var(--space-4);
		line-height: 1.4;
	}

	.sv-row {
		display: flex;
		align-items: center;
		gap: 0.35rem;
		padding: var(--space-2) var(--space-2);
		border-bottom: 1px solid var(--color-lightness-95);
		font-size: var(--font-md);
	}

	.sv-row:hover {
		background: var(--color-lightness-97);
	}

	.sv-name {
		flex: 1;
		font-weight: 600;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.sv-value {
		font-family: monospace;
		font-size: var(--font-sm);
		color: var(--color-text-muted);
		min-width: 60px;
		text-align: right;
	}

	.sv-action {
		background: none;
		border: none;
		cursor: pointer;
		padding: 2px;
		font-size: var(--font-sm);
		line-height: 1;
		opacity: 0;
		pointer-events: none;
		transition: opacity 0.15s ease;
	}

	.sv-row:hover .sv-action,
	.sv-action-visible {
		opacity: 1;
		pointer-events: auto;
	}

	.sv-name-input {
		font-size: var(--font-sm);
		padding: 0.15rem 0.3rem;
		border: 1px solid var(--color-lightness-85);
		border-radius: var(--radius-xs);
		flex: 1;
	}
</style>
