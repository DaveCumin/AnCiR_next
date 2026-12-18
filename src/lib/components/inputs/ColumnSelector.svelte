<script>
	import { markPopup } from '$lib/components/reusables/editScopePopup.js';
	import { SvelteSet } from 'svelte/reactivity';
	import { core } from '$lib/core/core.svelte.js';
	import { Column, getColumnById } from '$lib/core/Column.svelte';
	import { columnNamer } from '$lib/core/columnLabels.js';
	import { commitNodeRename } from '$lib/core/nodeNaming.js';
	import { controlLabel, labelledBy } from './controlLabel.js';
	import { nodeOwner } from '$lib/core/nodeOwner.js';
	import { makeCycleCheck } from '$lib/core/wiringCycles.js';

	let {
		onChange = () => {},
		getPlotSiblings = -1,
		excludeColIds = [],
		value = $bindable(),
		multiple = false,
		// Per-option gate: called with a column id, returns a non-empty REASON
		// string to disable that option (shown as a tooltip, and surfaced in the
		// dropdown when the user tries to pick it), or a falsy value to allow it.
		// Use for type constraints, e.g. `(id) => getColumnById(id)?.type === 'time'
		// ? null : 'X must be a time column'`. Default: everything selectable.
		optionDisabled = () => null,
		placeholder = 'Select a column...',
		// Controlled, trigger-less popover mode (used by the canvas port picker):
		// `hideTrigger` drops the trigger button, `open` is externally bindable, and
		// `anchor` ({ x, y } in viewport coords) positions the dropdown.
		open = $bindable(false),
		hideTrigger = false,
		anchor = null,
		// The id of the visible label that names this picker (the trigger is then read as
		// "<label>, <selected column>"). Defaults to the enclosing <ControlInput
		// associate={false}>'s label; Column passes it for the plot series rows.
		labelledby = null,
		// The node this picker feeds (a TableProcess or free process). Defaults to the node
		// whose editor it sits in (core/nodeOwner.js). Its own outputs, and anything computed
		// from them, are left out: wiring them in would make a loop (core/wiringCycles.js).
		owner = undefined
	} = $props();

	const ownerFromEditor = nodeOwner();
	const loops = $derived(makeCycleCheck(owner === undefined ? ownerFromEditor() : owner));
	const excluded = (id) => excludeColIds.includes(id) || loops(id);

	const ownLabel = controlLabel();
	const triggerId = $props.id();

	// Build a tree of nodes from core state. Each node carries a stable `key`
	// (used for expansion tracking and {#each}) so renames don't reset state.
	//   leaf:  { key, label, value }
	//   group: { key, label, options[], proc? }   // proc set when group is a renameable TableProcess
	let options = $derived.by(() => {
		const tree = [];
		// Option text is the column's display name (UI-4): a node output's label ("Period (h)",
		// "Cosinor fit: A1") while it keeps its auto name, else its own name. Values stay ids.
		const shown = columnNamer();
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- de-duplication set rebuilt from scratch on every run of this $derived.by and consumed inside it; never read outside
		const seenIds = new Set();

		if (getPlotSiblings !== -1) {
			const plotGroups = [];
			for (let p = 0; p < core.plots.length; p++) {
				const plot = core.plots[p];
				const plotChildren = [];
				const plotData = plot.plot.data ?? [];
				for (let d = 0; d < plotData.length; d++) {
					Object.keys(plotData[d].toJSON()).forEach((key) => {
						const cell = plotData[d][key];
						if (cell instanceof Column) {
							const colId = cell.id;
							if (!seenIds.has(colId) && !excluded(colId)) {
								seenIds.add(colId);
								plotChildren.push({ key: `c:${colId}`, label: shown(cell), value: colId });
							}
						}
					});
				}
				if (plotChildren.length > 0) {
					plotGroups.push({ key: `plot:${p}`, label: plot.name, options: plotChildren });
				}
			}
			if (plotGroups.length > 0) {
				tree.push({ key: 'plotsiblings', label: 'Plot siblings', options: plotGroups });
			}
		}

		// Canvas Groups (the replacement for tables).
		for (const group of core.groups) {
			const children = [];
			for (const colId of group.sourceColumnIds ?? []) {
				if (excluded(colId)) continue;
				if (seenIds.has(colId)) continue;
				const col = getColumnById(colId);
				if (!col) continue;
				seenIds.add(colId);
				children.push({ key: `c:${colId}`, label: shown(col), value: colId });
			}
			if (children.length > 0) {
				tree.push({ key: `g:${group.id}`, label: group.name, options: children });
			}
		}

		// Free table-processes: one group per TP node (any number of outputs), so
		// its outputs sit under the node's (renameable) name rather than a generic
		// bucket.
		for (const proc of core.tableProcesses) {
			const children = [];
			for (const colId of Object.values(proc.args?.out ?? {})) {
				if (typeof colId !== 'number' || colId < 0) continue;
				if (excluded(colId) || seenIds.has(colId)) continue;
				const col = getColumnById(colId);
				if (!col) continue;
				seenIds.add(colId);
				children.push({ key: `c:${colId}`, label: shown(col), value: colId });
			}
			if (children.length > 0) {
				tree.push({
					key: `tp:${proc.id}`,
					label: proc.displayName || proc.name,
					options: children,
					proc
				});
			}
		}

		// Free (orphan) process nodes: one group per node, holding the producer
		// output columns it feeds (producerNodeId === `process_<id>`).
		for (const proc of core.orphanProcesses ?? []) {
			const procNodeId = `process_${proc.id}`;
			const children = [];
			for (const col of core.data ?? []) {
				if (col.producerNodeId !== procNodeId || col.refId != null || col.data != null) continue;
				if (excluded(col.id) || seenIds.has(col.id)) continue;
				seenIds.add(col.id);
				children.push({ key: `c:${col.id}`, label: shown(col), value: col.id });
			}
			if (children.length > 0) {
				tree.push({
					key: `proc:${proc.id}`,
					label: proc.displayName || proc.name,
					options: children
				});
			}
		}

		// Anything left is a standalone data column (its own data node); list these
		// under a single "Data" heading rather than one group per single column.
		const orphanCols = [];
		for (const col of core.data ?? []) {
			if (excluded(col.id)) continue;
			if (seenIds.has(col.id)) continue;
			seenIds.add(col.id);
			orphanCols.push({ key: `c:${col.id}`, label: shown(col), value: col.id });
		}
		if (orphanCols.length > 0) {
			tree.push({ key: 'orphan', label: 'Data', options: orphanCols });
		}

		return tree;
	});

	function flattenLeaves(nodes) {
		return nodes.flatMap((node) => (node.options ? flattenLeaves(node.options) : [node]));
	}

	function filterNode(node, term) {
		if (!node.options) {
			return node.label.toLowerCase().includes(term) ? node : null;
		}
		const groupMatches = node.label.toLowerCase().includes(term);
		const filteredChildren = node.options.map((c) => filterNode(c, term)).filter(Boolean);
		if (groupMatches || filteredChildren.length > 0) {
			return { ...node, options: groupMatches ? node.options : filteredChildren };
		}
		return null;
	}

	function collectGroupKeys(nodes) {
		const acc = new SvelteSet();
		(function walk(ns) {
			for (const node of ns) {
				if (node.options) {
					acc.add(node.key);
					walk(node.options);
				}
			}
		})(nodes);
		return acc;
	}

	let searchTerm = $state('');
	// Transient message shown when the user clicks a disabled option; cleared on
	// the next valid action / search / close.
	let blockedReason = $state(null);
	let editingKey = $state(null);
	let lastSelectedLeafValue = $state(null);
	let containerEl = $state();
	let triggerEl = $state();
	// Position the dropdown with fixed coordinates so it can escape any
	// ancestor that clips with overflow.
	let dropdownPos = $state({ top: 0, left: 0, width: 0, openUp: false });

	function updateDropdownPos() {
		// Anchor mode (port picker): position at the given viewport point with a
		// default width; clamp so the menu stays on-screen. Otherwise measure the
		// trigger button.
		let r;
		if (hideTrigger && anchor) {
			const w = 240;
			const left = Math.max(4, Math.min(anchor.x, window.innerWidth - w - 8));
			r = { top: anchor.y, bottom: anchor.y, left, width: w };
		} else if (triggerEl) {
			r = triggerEl.getBoundingClientRect();
		} else {
			return;
		}
		const dropdownMaxH = 360;
		const spaceBelow = window.innerHeight - r.bottom;
		const openUp = spaceBelow < Math.min(dropdownMaxH, 200) && r.top > spaceBelow;
		dropdownPos = {
			// Never past the bottom of the window: a trigger pushed below it (a node grew while
			// the menu was open) keeps its menu on screen, opening up from the window's edge.
			top: openUp ? Math.min(r.top, window.innerHeight - 8) : r.bottom,
			left: r.left,
			width: r.width,
			openUp
		};
	}

	// Move the dropdown to <body> so its position:fixed coordinates aren't broken
	// by an ancestor CSS transform. The workflow canvas applies a translate/scale
	// transform for pan/zoom; a fixed element inside a transformed ancestor is
	// positioned relative to that ancestor, which mislocated the menu when a node
	// was edited inline on the canvas.
	function portalToBody(node) {
		document.body.appendChild(node);
		// Still part of the control it opened from, for an edit recorder listening there.
		markPopup(node, containerEl);
		return {
			destroy() {
				if (node.parentNode) node.remove();
			}
		};
	}

	$effect(() => {
		if (!open) return;
		updateDropdownPos();
		const onScrollOrResize = () => updateDropdownPos();
		window.addEventListener('scroll', onScrollOrResize, true);
		window.addEventListener('resize', onScrollOrResize);
		// The trigger can move with no scroll or resize: ticking columns in a node adds rows
		// above it, a neighbour grows, the canvas pans. The menu was left where it opened,
		// drifting away from its field (UX review 2026-12-18, D7). Follow the trigger each
		// frame while open; one rect read per frame, and a write only when it moved.
		// Inside a canvas node, a move of the field WITHIN its node (rows added above it) is
		// handed to the canvas as an `anchormoved` event, which pans by the same amount: the
		// field stays under the pointer and the node grows around it.
		let frame = 0;
		let last = null;
		let lastOffset = null;
		const follow = () => {
			frame = requestAnimationFrame(follow);
			if (hideTrigger || !triggerEl) return;
			const nodeEl = triggerEl.closest('.workflow-node-wrapper');
			if (nodeEl) {
				const n = nodeEl.getBoundingClientRect();
				const t = triggerEl.getBoundingClientRect();
				const offset = { x: t.left - n.left, y: t.top - n.top };
				if (lastOffset && (offset.x !== lastOffset.x || offset.y !== lastOffset.y)) {
					triggerEl.dispatchEvent(
						new CustomEvent('anchormoved', {
							bubbles: true,
							detail: { dx: offset.x - lastOffset.x, dy: offset.y - lastOffset.y }
						})
					);
				}
				lastOffset = offset;
			}
			const r = triggerEl.getBoundingClientRect();
			if (last && r.top === last.top && r.left === last.left && r.width === last.width) return;
			const first = last == null;
			last = { top: r.top, left: r.left, width: r.width };
			if (!first) updateDropdownPos();
		};
		frame = requestAnimationFrame(follow);
		return () => {
			cancelAnimationFrame(frame);
			window.removeEventListener('scroll', onScrollOrResize, true);
			window.removeEventListener('resize', onScrollOrResize);
		};
	});

	// Expansion is a plain $state Set rather than a $derived, so user toggles
	// survive when `options` recomputes (e.g. after a process creates new
	// columns). New groups appear pre-expanded; user collapses persist.
	const expandedGroups = new SvelteSet();
	const _seenGroupKeys = new SvelteSet();
	// Only while open: every closed picker on the canvas building the whole column tree on
	// every change cost O(pickers x columns) per update (exemplar sessions with thousands of
	// columns, 2026-12-04). Groups first seen at the next opening are new then, so they still
	// open expanded.
	$effect(() => {
		if (!open) return;
		for (const key of collectGroupKeys(options)) {
			if (!_seenGroupKeys.has(key)) {
				_seenGroupKeys.add(key);
				expandedGroups.add(key);
			}
		}
	});

	const filteredGroups = $derived.by(() => {
		const term = searchTerm.trim().toLowerCase();
		if (!term) return options;
		return options.map((n) => filterNode(n, term)).filter(Boolean);
	});

	const allLeaves = $derived(flattenLeaves(options));

	const selectedLabel = $derived.by(() => {
		const empty = value === undefined || value === null || value === -1;
		const arr = Array.isArray(value) ? value : empty ? [] : [value];
		if (arr.length === 0) return placeholder;
		if (arr.length === 1) {
			// Every session column not excluded is a leaf labelled with its display name, so
			// the closed trigger needs that one name, not the whole tree. A value that is not
			// a session column (a plot sibling's own column) looks in the tree.
			const col = getColumnById(arr[0]);
			if (col && !excludeColIds.includes(arr[0])) return columnNamer()(col);
			return allLeaves.find((o) => o.value === arr[0])?.label ?? placeholder;
		}
		return `${arr.length} selected`;
	});

	function toggleDropdown(e) {
		// Prevent the click from reaching a wrapping <summary> (which toggles
		// its <details> on click) or other ancestor handlers.
		e?.stopPropagation();
		e?.preventDefault();
		open = !open;
		if (open) searchTerm = '';
	}

	function toggleGroup(key) {
		if (expandedGroups.has(key)) expandedGroups.delete(key);
		else expandedGroups.add(key);
	}

	function handleGroupKeydown(e, key) {
		if (e.key === 'Enter' || e.key === ' ') {
			e.preventDefault();
			toggleGroup(key);
		}
	}

	function asArray(v) {
		if (Array.isArray(v)) return v;
		if (v === undefined || v === null || v === -1) return [];
		return [v];
	}

	function selectLeaf(optValue, e) {
		e.stopPropagation();
		if (e.shiftKey) e.preventDefault();

		// Disabled option: surface the reason instead of selecting.
		const reason = optionDisabled(optValue);
		if (reason) {
			blockedReason = reason;
			return;
		}
		blockedReason = null;

		if (multiple && e.shiftKey) {
			const leavesInView = flattenLeaves(filteredGroups).map((o) => o.value);
			const current = asArray(value);
			const anchor = leavesInView.includes(lastSelectedLeafValue)
				? lastSelectedLeafValue
				: leavesInView.includes(current[0])
					? current[0]
					: null;

			if (anchor != null && leavesInView.includes(optValue)) {
				const a = leavesInView.indexOf(anchor);
				const b = leavesInView.indexOf(optValue);
				const [start, end] = a <= b ? [a, b] : [b, a];
				const range = leavesInView.slice(start, end + 1).filter((v) => !optionDisabled(v));
				value = e.altKey ? [...new Set([...current, ...range])] : range;
				onChange(value);
				lastSelectedLeafValue = optValue;
				return;
			}
		}

		if (e.altKey) {
			// Alt+click toggles in/out of the selection (multi-select).
			const current = asArray(value);
			const next = current.includes(optValue)
				? current.filter((v) => v !== optValue)
				: [...current, optValue];
			value = multiple ? next : next.length === 1 ? next[0] : next;
			onChange(value);
			lastSelectedLeafValue = optValue;
		} else if (multiple) {
			// Multi-select: a plain click toggles this column in/out (checkbox
			// behaviour) and keeps the menu open so several can be ticked in one
			// pass. The Close button (or clicking away) dismisses it.
			const current = asArray(value);
			const next = current.includes(optValue)
				? current.filter((v) => v !== optValue)
				: [...current, optValue];
			value = next;
			onChange(value);
			lastSelectedLeafValue = optValue;
		} else {
			// Single-select: pick this one and close.
			value = optValue;
			onChange(value);
			lastSelectedLeafValue = optValue;
			open = false;
		}
	}

	function selectAllInGroup(node, e) {
		e.stopPropagation();
		e.preventDefault?.();
		// Only ever bulk-select the ENABLED leaves in the group.
		const leafIds = flattenLeaves(node.options ?? [])
			.map((o) => o.value)
			.filter((v) => !optionDisabled(v));
		if (!leafIds.length) return;

		// Group checkbox toggle: if every leaf is already selected, clear them all;
		// otherwise add them all. Keeps the menu open.
		const current = asArray(value);
		const allSelected = leafIds.every((v) => current.includes(v));
		const next = allSelected
			? current.filter((v) => !leafIds.includes(v))
			: [...new Set([...current, ...leafIds])];
		value = multiple ? next : next.length === 1 ? next[0] : next;
		onChange(value);
	}

	function isSelected(optValue) {
		return Array.isArray(value) ? value.includes(optValue) : value === optValue;
	}

	// Tri-state for a group's checkbox: 'all' / 'some' / 'none' of its leaves
	// (recursively) are currently selected.
	function groupSelectionState(node) {
		// Base the tri-state only on ENABLED leaves so a group of all-disabled
		// options doesn't read as "some/all", and the header checkbox reflects what
		// the user can actually toggle.
		const ids = flattenLeaves(node.options ?? [])
			.map((o) => o.value)
			.filter((v) => !optionDisabled(v));
		if (ids.length === 0) return 'none';
		const sel = asArray(value);
		const n = ids.reduce((acc, id) => acc + (sel.includes(id) ? 1 : 0), 0);
		return n === 0 ? 'none' : n === ids.length ? 'all' : 'some';
	}

	function startRename(e, node) {
		e.stopPropagation();
		editingKey = node.key;
	}

	// One renameNode operation (an undo step, an unsaved change); an empty field restores the
	// analysis's default name. Only while this row is being edited: after Escape the input's
	// removal can still blur it, which must not commit what was typed.
	function commitRename(e, node) {
		if (editingKey !== node.key) return;
		editingKey = null;
		if (node.proc) commitNodeRename('tableprocess', node.proc, e.currentTarget.value);
	}

	function cancelRename() {
		editingKey = null;
	}

	function handleRenameKeydown(e, node) {
		if (e.key === 'Enter') {
			e.preventDefault();
			commitRename(e, node);
		} else if (e.key === 'Escape') {
			// Keep Escape from reaching the window handler so it cancels the rename
			// only, not the whole dropdown.
			e.preventDefault();
			e.stopPropagation();
			cancelRename();
		}
	}

	function focusOnMount(el) {
		el.focus();
		el.select();
	}

	/** @type {HTMLDivElement | null} */
	let dropdownEl = $state(null);
	function handleDocClick(e) {
		if (!open) return;
		const inTrigger = containerEl && containerEl.contains(e.target);
		const inDropdown = dropdownEl && dropdownEl.contains(e.target);
		if (!inTrigger && !inDropdown) open = false;
	}

	function handleWindowKeydown(e) {
		if (!open || e.key !== 'Escape') return;
		// While renaming a group, Escape cancels the rename (handled by the input);
		// don't also close the whole dropdown.
		if (editingKey != null) return;
		e.preventDefault();
		open = false;
	}
</script>

<svelte:window onclick={handleDocClick} onkeydown={handleWindowKeydown} />

{#snippet renderNode(node, depth)}
	{#if node.options}
		<div class="group">
			<div
				class="group-header"
				role="button"
				tabindex="0"
				onclick={() => toggleGroup(node.key)}
				onkeydown={(e) => handleGroupKeydown(e, node.key)}
				style="padding-left: {6 + depth * 14}px"
			>
				<span class="chevron">{expandedGroups.has(node.key) ? '−' : '+'}</span>

				{#if multiple}
					{@const gstate = groupSelectionState(node)}
					<span
						class="cs-check"
						class:checked={gstate === 'all'}
						class:indeterminate={gstate === 'some'}
						role="checkbox"
						aria-checked={gstate === 'all' ? 'true' : gstate === 'some' ? 'mixed' : 'false'}
						tabindex="0"
						title="Select/clear all columns in this group"
						onclick={(e) => selectAllInGroup(node, e)}
						onkeydown={(e) => {
							if (e.key === 'Enter' || e.key === ' ') selectAllInGroup(node, e);
						}}>{gstate === 'all' ? '✓' : gstate === 'some' ? '–' : ''}</span
					>
				{/if}

				{#if node.proc && editingKey === node.key}
					<input
						class="rename-input"
						type="text"
						value={node.label}
						{@attach focusOnMount}
						onclick={(e) => e.stopPropagation()}
						onblur={(e) => commitRename(e, node)}
						onkeydown={(e) => handleRenameKeydown(e, node)}
					/>
				{:else if node.proc}
					<span
						class="group-label renameable"
						role="button"
						tabindex="-1"
						title="Double-click to rename"
						ondblclick={(e) => startRename(e, node)}
					>
						{node.label}
					</span>
				{:else}
					<span class="group-label">{node.label}</span>
				{/if}
			</div>

			{#if expandedGroups.has(node.key)}
				<div class="group-options">
					{#each node.options as child (child.key)}
						{@render renderNode(child, depth + 1)}
					{/each}
				</div>
			{/if}
		</div>
	{:else}
		{@const disabledReason = optionDisabled(node.value)}
		<button
			class="option"
			class:selected={isSelected(node.value)}
			class:has-check={multiple}
			class:disabled={!!disabledReason}
			role={multiple ? 'checkbox' : undefined}
			aria-checked={multiple ? (isSelected(node.value) ? 'true' : 'false') : undefined}
			aria-disabled={disabledReason ? 'true' : undefined}
			title={disabledReason || undefined}
			onmousedown={(e) => {
				if (e.shiftKey) e.preventDefault();
			}}
			onclick={(e) => selectLeaf(node.value, e)}
			type="button"
			style="padding-left: {(multiple ? 6 : 20) + depth * 14}px"
		>
			{#if multiple}
				<span class="cs-check" class:checked={isSelected(node.value)}
					>{isSelected(node.value) ? '✓' : ''}</span
				>
			{/if}
			<span class="option-label">{node.label}</span>
		</button>
	{/if}
{/snippet}

{#if !hideTrigger}
	<div class="select-container" bind:this={containerEl}>
		<!-- ui-select: the same field as a native <select> (app.css, UI-11), chevron included;
		     aria-expanded flips the chevron while the list is open. -->
		<button
			bind:this={triggerEl}
			id={triggerId}
			aria-labelledby={labelledBy(labelledby ?? ownLabel?.id, triggerId)}
			class="trigger ui-select"
			title={selectedLabel}
			onclick={toggleDropdown}
			type="button"
			aria-haspopup="listbox"
			aria-expanded={open}
		>
			<span class="trigger-label">{selectedLabel}</span>
		</button>
	</div>
{/if}

{#if open}
	<div
		bind:this={dropdownEl}
		use:portalToBody
		class="dropdown"
		class:open-up={dropdownPos.openUp}
		style="top: {dropdownPos.top}px; left: {dropdownPos.left}px; width: {dropdownPos.width}px;{dropdownPos.openUp
			? ' transform: translateY(-100%);'
			: ''}"
	>
		<div class="search-wrapper">
			<input
				type="text"
				bind:value={searchTerm}
				oninput={() => (blockedReason = null)}
				placeholder="Search columns"
				aria-label="Search columns"
				title={multiple
					? 'Click to tick or untick a column; Shift+click ticks a range'
					: 'Alt+click to pick several columns'}
			/>
		</div>
		{#if blockedReason}
			<div class="cs-blocked" role="alert">{blockedReason}</div>
		{/if}
		<div class="listbox">
			{#each filteredGroups as node (node.key)}
				{@render renderNode(node, 0)}
			{:else}
				<div class="no-results">No matches found</div>
			{/each}
		</div>
		<div class="cs-actions">
			{#if multiple}
				<span class="cs-count">{asArray(value).length} selected</span>
			{/if}
			<button type="button" class="cs-btn" onclick={() => (open = false)}>Close</button>
		</div>
	</div>
{/if}

<style>
	.select-container {
		position: relative;
		width: 100%;
		min-width: 0;
		flex: 1 1 auto;
		box-sizing: border-box;
	}

	/* The field itself (height, border, padding, chevron, hover, disabled) is .ui-select in
	   app.css; only the layout of the label inside it is set here. */
	.trigger {
		width: 100%;
		display: flex;
		align-items: center;
		min-width: 0;
	}

	.trigger-label {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.dropdown {
		position: fixed;
		background: var(--surface-card);
		border: 1px solid var(--color-lightness-85);
		border-top: none;
		z-index: 1000;
		box-shadow: var(--shadow-2);
		max-height: 360px;
		overflow: hidden;
		display: flex;
		flex-direction: column;
		min-width: 20ch;
	}

	.dropdown.open-up {
		border-top: 1px solid var(--color-lightness-85);
		border-bottom: none;
		box-shadow: 0 -4px 8px rgba(0, 0, 0, 0.12);
	}

	.search-wrapper {
		padding: 6px;
		border-bottom: 1px solid var(--color-lightness-90);
		flex-shrink: 0;
	}

	.search-wrapper input {
		width: 100%;
		padding: 4px 6px;
		font-size: var(--font-md);
		box-sizing: border-box;
		border: 1px solid var(--color-lightness-85);
		border-radius: 2px;
	}

	.listbox {
		overflow-y: auto;
		flex: 1 1 auto;
		min-height: 0;
	}

	.group {
		border-bottom: 1px solid var(--color-lightness-95);
	}

	.group-header {
		width: 100%;
		box-sizing: border-box;
		overflow: hidden;
		padding: 6px 8px;
		background: var(--color-lightness-97);
		border: none;
		text-align: left;
		font-weight: 600;
		font-size: var(--font-md);
		cursor: pointer;
		display: flex;
		align-items: center;
		gap: 6px;
		color: var(--color-lightness-35);
	}

	.group-header:hover {
		background: var(--color-lightness-95);
	}

	.group-label {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.group-label.renameable {
		text-decoration: underline;
		text-decoration-color: var(--color-lightness-75);
		text-decoration-style: dotted;
		text-underline-offset: 2px;
	}

	.rename-input {
		flex: 1 1 auto;
		min-width: 4ch;
		padding: 2px 4px;
		font: inherit;
		color: inherit;
		border: 1px solid var(--color-lightness-50);
		border-radius: 2px;
		background: var(--surface-card);
		outline: none;
	}

	.chevron {
		width: 14px;
		display: inline-block;
		text-align: center;
		color: var(--color-text-muted);
		flex-shrink: 0;
	}

	.group-options {
		display: flex;
		flex-direction: column;
	}

	.option {
		padding: 6px 8px;
		text-align: left;
		background: var(--surface-card);
		border: none;
		cursor: pointer;
		color: inherit;
		font-size: var(--font-md);
		user-select: none;
		-webkit-user-select: none;
	}

	.option:hover {
		background: var(--color-lightness-95);
	}

	/* Disabled option: greyed and non-selectable, but still hoverable so its
	   title tooltip explains why, and a click surfaces the reason banner. */
	.option.disabled {
		color: var(--color-text-muted);
		cursor: not-allowed;
		opacity: 0.55;
	}

	.option.disabled .cs-check {
		border-color: var(--color-lightness-80);
		background: var(--color-lightness-95);
	}

	.cs-blocked {
		padding: 5px 8px;
		font-size: var(--font-sm);
		color: var(--color-warning-text, #7a5b00);
		background: var(--color-warning-bg, #fff7e0);
		border-bottom: 1px solid var(--color-lightness-90);
		flex-shrink: 0;
	}

	.option.selected {
		background: var(--color-info-bg);
		color: var(--color-info-text);
	}

	/* Checkbox row layout for multi-select options. */
	.option.has-check {
		display: flex;
		align-items: center;
		gap: 8px;
		width: 100%;
	}

	.option-label {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* Faux checkbox used for both column options and group headers. Kept as a
	   styled span (not an <input>) so it can live inside the option <button>
	   without nesting interactive elements, while looking like the .all-menu
	   checkboxes elsewhere. */
	.cs-check {
		flex: 0 0 auto;
		width: 15px;
		height: 15px;
		box-sizing: border-box;
		border: 1.5px solid var(--color-lightness-55);
		border-radius: var(--radius-xs);
		background: var(--surface-card);
		display: inline-flex;
		align-items: center;
		justify-content: center;
		font-size: 11px;
		line-height: 1;
		color: #fff;
		cursor: pointer;
	}

	.cs-check.checked,
	.cs-check.indeterminate {
		background: var(--color-info-text);
		border-color: var(--color-info-text);
	}

	.group-header .cs-check:hover {
		border-color: var(--color-info-text);
	}

	/* Bottom action bar with the Close button (mirrors .all-menu-actions). */
	.cs-actions {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: 8px;
		padding: 6px 8px;
		border-top: 1px solid var(--color-lightness-90);
		background: var(--color-lightness-97);
		flex-shrink: 0;
	}

	.cs-count {
		margin-right: auto;
		font-size: var(--font-sm, 0.8em);
		color: var(--color-text-muted);
	}

	.cs-btn {
		padding: 3px 12px;
		font-size: var(--font-md);
		border: 1px solid var(--color-lightness-75);
		border-radius: var(--radius-xs);
		background: var(--surface-card);
		cursor: pointer;
		color: inherit;
	}

	.cs-btn:hover {
		background: var(--color-lightness-95);
	}

	.no-results {
		padding: 24px 16px;
		text-align: center;
		color: var(--color-text-muted);
		font-size: var(--font-md);
	}
</style>
