<script>
	// @ts-nocheck
	// flowtest-style Source group. Absorbs data columns as inline rows with
	// per-row output ports. Children rows are pure visual — the underlying
	// Column lives in core.data, the row just references it by id.
	//
	// Port layout: outputs = [all, col_X1, col_X2, ...]. WorkflowEditor's
	// `getPortAnchorY` consults `groupPortPositions` (which this component
	// populates after layout) so wires anchor at the correct row Y even when
	// the mini-table preview expands a row.
	import { onDestroy, createEventDispatcher } from 'svelte';
	import Editable from '$lib/components/reusables/Editable.svelte';
	import Icon from '$lib/icons/Icon.svelte';
	import { columnTypeMeta } from '$lib/utils/columnTypeIcon.js';
	import TypeSelector from '$lib/components/reusables/TypeSelector.svelte';
	import MiniDataTable from './MiniDataTable.svelte';
	import NodeNoteButton from './NodeNoteButton.svelte';
	import { sniffTimeFormatOnTypeChange } from '$lib/utils/columnType.js';
	import { removeGroup } from '$lib/core/core.svelte.js';
	import { markSessionEdited } from '$lib/core/unsavedChanges.svelte.js';
	import { getColumnById } from '$lib/core/Column.svelte';
	import { liveGroupSources } from '$lib/core/groupSources.js';
	import { commitColumnRename } from '$lib/core/columnLabels.js';
	import { commitNodeRename } from '$lib/core/nodeNaming.js';
	import { tooltip } from '$lib/utils/tooltip.js';
	import { countOp } from '$lib/core/opCounts.js';
	import { readLayoutSoon, cancelLayoutRead } from '$lib/utils/layoutReads.js';
	import { setGroupPortY, clearGroupPortPositions } from './groupPortPositions.svelte.js';
	import { NODE_ROW_CSS_VARS, nodeRowCentreY } from './nodeRows.js';
	import { portTooltip, portAriaLabel } from './portLabels.js';
	import { describeNodePort, portEnv } from '$lib/core/portDescriptions.js';
	import { PORT_KEYS_HELP_ID } from './keyboardWiring.js';
	import { columnWarnings } from '$lib/core/columnWarnings.js';

	let { node, selected = false, isDropTarget = false, spliceTargetPort = null } = $props();

	const dispatch = createEventDispatcher();
	// Unique per card, for the ids of the hidden port descriptions (aria-describedby).
	const uid = $props.id();
	// What each column port carries (portDescriptions.js), after its name in the tooltip.
	const portEnvGroup = portEnv(getColumnById);

	// Row geometry (row height, header height, row centres) comes from nodeRows.js, the same
	// module WorkflowEditor anchors wires with; the CSS reads it through NODE_ROW_CSS_VARS.

	const group = $derived(node.groupObj);
	const sourceColumnIds = $derived(group?.sourceColumnIds ?? []);
	const collapsed = $derived(group?.collapsed === true);
	// The columns that exist, each once (core/groupSources.js): the rows are keyed by id.
	const sourceColumns = $derived(liveGroupSources(group, getColumnById));
	// Warnings about each row's own data (e.g. a time column whose times repeat), by column id.
	const rowWarnings = $derived(
		Object.fromEntries(sourceColumns.map(({ id, col }) => [id, columnWarnings(col).join('\n')]))
	);

	// One renameNode operation on commit (an undo step, an unsaved change); nothing while
	// typing. An empty field restores "Group" (nodeNaming.commitNodeRename).
	function renameGroup(next) {
		commitNodeRename('group', group, next);
	}

	// Ungroup: the columns stay, each as its own data node (nothing is deleted). Undoable.
	function ungroup(e) {
		e.stopPropagation();
		if (group) removeGroup(group.id);
	}

	// Delete: the data itself (the group and its columns). WorkflowEditor asks first.
	function deleteGroup(e) {
		e.stopPropagation();
		dispatch('delete');
	}

	function toggleCollapsed(e) {
		e.stopPropagation();
		if (!group) return;
		group.collapsed = !collapsed;
	}

	function ensureRowState(colId) {
		if (!group) return null;
		if (!group.rowState) group.rowState = {};
		if (!group.rowState[colId]) group.rowState[colId] = { expanded: false };
		return group.rowState[colId];
	}

	function toggleRowExpanded(colId, e) {
		e.stopPropagation();
		const st = ensureRowState(colId);
		if (st) st.expanded = !st.expanded;
	}

	// Column rename: one renameColumn operation on commit (Enter or blur), so it is an undo step
	// and counts as an unsaved change. Nothing is written while typing: the field shows the
	// typed text itself, and Escape then has nothing to revert.
	function renameColumn(col, next) {
		commitColumnRename(col, next);
	}

	// Resize handle (bottom-right) — drag to resize the card. Width affects edge
	// anchor X (WorkflowEditor reads groupObj.width).
	let resizing = $state(null);
	function startResize(e) {
		e.stopPropagation();
		e.preventDefault();
		if (!group) return;
		resizing = {
			startMouse: { x: e.clientX, y: e.clientY },
			startW: group.width,
			startH: group.height
		};
		window.addEventListener('pointermove', onResizeMove);
		window.addEventListener('pointerup', stopResize, { once: true });
	}
	function onResizeMove(e) {
		if (!resizing || !group) return;
		const dx = e.clientX - resizing.startMouse.x;
		const dy = e.clientY - resizing.startMouse.y;
		group.width = Math.max(180, resizing.startW + dx);
		group.height = Math.max(120, resizing.startH + dy);
	}
	function stopResize() {
		// A resized card is not an operation (unsavedChanges.svelte.js, point 3).
		if (resizing && group && (group.width !== resizing.startW || group.height !== resizing.startH))
			markSessionEdited();
		resizing = null;
		window.removeEventListener('pointermove', onResizeMove);
		// The pointerup listener is `once`, so it is already gone on the normal
		// path; this only matters when an unmount ends the drag before release.
		window.removeEventListener('pointerup', stopResize);
	}

	// Drop any dangling drag listeners if this unmounts mid-gesture.
	$effect(() => stopResize);

	// Port-position publishing — measure rendered DOM and emit Y per port.
	let cardEl = $state();
	const rowPortEls = $state({});

	// Each row port's centre in node-local px, measured in the page's batched layout-read
	// pass (utils/layoutReads.js): the card once, every port, then the writes (P13).
	// Row strips start immediately below the header. Each is NODE_ROW_H tall, so the i-th
	// row's port-centre (assuming no rows above are expanded) sits at nodeRowCentreY(i). The
	// DOM-measured Y replaces this whenever a row is drawn, but the formula is the best
	// estimate until then.
	const portReader = {};
	function measurePorts() {
		if (!group) return;
		let cardTop = 0;
		let scale = 1;
		if (cardEl?.isConnected) {
			const cardR = cardEl.getBoundingClientRect();
			const cardH = cardEl.offsetHeight || cardR.height;
			cardTop = cardR.top;
			scale = (cardR.height && cardH ? cardR.height / cardH : 1) || 1;
		}
		const ys = [];
		for (let i = 0; i < sourceColumns.length; i++) {
			const { id } = sourceColumns[i];
			const el = rowPortEls[id];
			let y = nodeRowCentreY(i);
			if (el) {
				countOp('layoutReads');
				if (!cardEl?.isConnected) y = 0;
				else {
					const r = el.getBoundingClientRect();
					y = (r.top + r.height / 2 - cardTop) / scale;
				}
			}
			ys.push([`col_${id}`, y]);
		}
		const gid = group.id;
		return () => {
			for (const [name, y] of ys) setGroupPortY(gid, name, y);
		};
	}
	const publishSoon = () => readLayoutSoon(portReader, measurePorts);

	// Re-publish on any structural change, as one value (re-runs only when it changes).
	const portLayoutKey = $derived(
		[
			group?.id,
			collapsed,
			group?.width,
			group?.height,
			sourceColumns.map((c) => `${c.id}:${group?.rowState?.[c.id]?.expanded ? 'e' : 'c'}`).join(',')
		].join('|')
	);
	$effect(() => {
		void portLayoutKey;
		publishSoon();
	});
	// Anything else that resizes the card moves the rows below it.
	$effect(() => {
		if (!cardEl || typeof ResizeObserver === 'undefined') return;
		const ro = new ResizeObserver(publishSoon);
		ro.observe(cardEl);
		return () => ro.disconnect();
	});

	onDestroy(() => {
		cancelLayoutRead(portReader);
		if (group) clearGroupPortPositions(group.id);
	});

	// Type icon lookup: the shared column-type map (same as TableProcessNode and TypeSelector).
	// Unknown types fall back to the numeric icon.
	const typeMeta = columnTypeMeta;

	// Drag-grip pointerdown → tell the editor an extract gesture started. The
	// editor owns the window-level pointermove + drop math (and the optional
	// ghost preview), then calls back when the user releases outside the card.
	function onGripPointerDown(e, colId) {
		if (e.button !== 0) return;
		e.stopPropagation();
		e.preventDefault();
		dispatch('extractstart', {
			groupId: group.id,
			colId,
			clientX: e.clientX,
			clientY: e.clientY
		});
	}

	// The wire-drag system uses `mousedown` on output ports (matching
	// WorkflowNode.startFromOutput) — keep the same semantic here.
	function onPortMouseDown(e, portName) {
		e.stopPropagation();
		e.preventDefault();
		dispatch('portstart', { nodeId: node.id, port: portName, direction: 'out' });
	}

	// Complete a REVERSE wire drag (started from a consumer's input port).
	function onPortMouseUp(e, portName) {
		e.stopPropagation();
		e.preventDefault();
		dispatch('portend', { nodeId: node.id, port: portName, direction: 'out' });
	}

	function onPortContextMenu(e) {
		// Right-clicking an output port on a Source row is harmless — eat the
		// browser menu so it doesn't appear while the user is wiring.
		e.preventDefault();
		e.stopPropagation();
	}

	// The canvas wrapper kicks off a node-drag on `mousedown`; pointer events
	// have separate listeners so stopping pointerdown alone isn't enough. We
	// stop both flavours on every interactive sub-region inside the card.
	function stopPointer(e) {
		e.stopPropagation();
	}

	// Selector for elements inside the card that own their own click semantics
	// (buttons, inputs, port dots, the resize handle, the row grip). A
	// mousedown that originates inside any of these should NOT also start a
	// group drag.
	const NO_DRAG_SELECTOR =
		'button, input, textarea, .port-dot, .group-resize-handle, .editable-input';

	// Explicit dispatch of a drag-start event so WorkflowEditor doesn't have
	// to rely on plain DOM bubbling to its wrapper's `onmousedown`. We saw
	// the wrapper handler get skipped in practice (likely a Svelte 5 event
	// timing quirk around our child custom-event dispatchers); forwarding the
	// raw MouseEvent via `dispatch` makes the drag start deterministic.
	function onCardMouseDown(e) {
		if (e.button !== 0) return;
		if (e.target?.closest?.(NO_DRAG_SELECTOR)) return;
		// Stop the pointerdown reaching the canvas root (which would start a pan) or double-firing
		// the wrapper's own handler; the explicit dispatch below is the single drag-start path.
		e.stopPropagation();
		dispatch('cardmousedown', e);
	}
</script>

<div
	bind:this={cardEl}
	class="group-card"
	class:selected
	class:drop-target={isDropTarget}
	style="{NODE_ROW_CSS_VARS} width:{group?.width ?? 240}px; min-height:{group?.height ?? 180}px;"
	role="presentation"
	onpointerdown={onCardMouseDown}
>
	<div class="group-header" role="presentation">
		<button
			type="button"
			class="header-collapse"
			aria-expanded={!collapsed}
			title={collapsed ? 'Expand sources' : 'Collapse sources'}
			onmousedown={stopPointer}
			onclick={toggleCollapsed}
		>
			<Icon name={collapsed ? 'caret-right' : 'caret-down'} width={12} height={12} />
		</button>
		<div class="group-title" role="presentation">
			<Editable
				value={group?.name ?? 'Group'}
				placeholder="Group"
				ariaLabel="Rename group"
				title="Double-click to rename"
				onCommit={renameGroup}
			/>
		</div>
		<span class="sources-count" title="Source count">{sourceColumns.length}</span>
		<NodeNoteButton nodeId={node.id} />
		{#if sourceColumnIds.length > 1}
			<button
				class="group-btn hit-target"
				type="button"
				onmousedown={stopPointer}
				onclick={ungroup}
				{@attach tooltip('Ungroup columns (each becomes its own node; nothing is deleted)')}
				aria-label="Ungroup columns"
			>
				<Icon name="split" width={12} height={12} />
			</button>
		{/if}
		<button
			class="group-btn group-close hit-target"
			type="button"
			onmousedown={stopPointer}
			onclick={deleteGroup}
			{@attach tooltip('Delete this data')}
			aria-label="Delete this data">✕</button
		>
	</div>

	{#if !collapsed}
		<div
			class="group-rows"
			onwheel={(e) => {
				if (!e.ctrlKey && !e.metaKey) e.stopPropagation();
			}}
			role="presentation"
		>
			{#each sourceColumns as { id, col } (id)}
				{@const desc = describeNodePort(node, { name: `col_${id}` }, 'out', portEnvGroup)}
				{@const descId = `${uid}-out-${id}`}
				{@const meta = typeMeta(col)}
				{@const expanded = group?.rowState?.[id]?.expanded === true}
				<div class="source-row" class:expanded>
					<div class="row-strip" role="presentation">
						<button
							type="button"
							class="row-grip"
							title="Drag out of group to pop into a standalone Data node"
							aria-label="Drag to extract source"
							onpointerdown={(e) => onGripPointerDown(e, id)}
							onmousedown={stopPointer}
						>
							<span aria-hidden="true">⠿</span>
						</button>
						<button
							type="button"
							class="row-chev hit-target"
							aria-expanded={expanded}
							title={expanded ? 'Hide preview' : 'Show preview'}
							onmousedown={stopPointer}
							onclick={(e) => toggleRowExpanded(id, e)}
						>
							<Icon name={expanded ? 'caret-down' : 'caret-right'} width={12} height={12} />
						</button>
						<span
							class="row-type"
							title="Change type ({meta.label})"
							onpointerdown={stopPointer}
							onmousedown={stopPointer}
							role="presentation"
						>
							<TypeSelector
								bind:value={col.type}
								onChange={(t) => sniffTimeFormatOnTypeChange(col, t)}
							/>
						</span>
						<div
							class="row-name"
							onpointerdown={stopPointer}
							onmousedown={stopPointer}
							role="presentation"
						>
							{#if rowWarnings[id]}
								<span
									class="row-warning"
									role="img"
									data-testid="column-warning"
									aria-label={`Warning: ${rowWarnings[id]}`}
									{@attach tooltip(rowWarnings[id])}>⚠</span
								>
							{/if}
							<Editable
								value={col.name}
								placeholder="column"
								ariaLabel="Rename column"
								title="Double-click to rename"
								onCommit={(v) => renameColumn(col, v)}
							/>
							{#if col.groupLabel}
								<span class="group-label-chip" title="Group label: {col.groupLabel}"
									>{col.groupLabel}</span
								>
							{/if}
						</div>
						<button
							type="button"
							class="port-dot dot-output inline-port row-port"
							class:splice-target={spliceTargetPort === `col_${id}`}
							bind:this={rowPortEls[id]}
							data-node-id={node.id}
							data-port-name={`col_${id}`}
							data-port-dir="out"
							onpointerdown={(e) => e.stopPropagation()}
							onmousedown={(e) => onPortMouseDown(e, `col_${id}`)}
							onmouseup={(e) => onPortMouseUp(e, `col_${id}`)}
							oncontextmenu={onPortContextMenu}
							{@attach tooltip(
								portTooltip({ name: `col_${id}` }, 'out', { label: col.name, description: desc })
							)}
							aria-label={portAriaLabel(
								node.groupObj?.name ?? node.label ?? 'Group',
								{ name: `col_${id}` },
								'out',
								{
									label: col.name
								}
							)}
							aria-describedby={desc ? `${descId} ${PORT_KEYS_HELP_ID}` : PORT_KEYS_HELP_ID}
						></button>
						{#if desc}<span id={descId} hidden>{desc}</span>{/if}
					</div>
					{#if expanded}
						<div class="row-body" onmousedown={stopPointer} role="presentation">
							<MiniDataTable column={col} maxRows={5} />
						</div>
					{/if}
				</div>
			{/each}
			{#if sourceColumns.length === 0}
				<div class="empty-hint">Drag a data column inside to add it.</div>
			{/if}
		</div>
	{/if}

	<div
		class="group-resize-handle"
		onpointerdown={startResize}
		onmousedown={stopPointer}
		title="Drag to resize"
		role="presentation"
	></div>
</div>

<style>
	.group-card {
		position: relative;
		background: var(--surface-card);
		border-radius: var(--radius-md);
		border: var(--node-card-border) solid rgba(0, 0, 0, 0.18);
		box-sizing: border-box;
		font-size: var(--font-sm);
		cursor: grab;
		user-select: none;
		box-shadow: var(--shadow-1);
		transition:
			border-color 0.12s ease,
			box-shadow 0.12s ease;
	}

	.group-card:hover {
		border-color: rgba(0, 0, 0, 0.35);
		box-shadow: var(--shadow-1);
	}

	.group-card.selected {
		border-color: var(--color-accent);
		box-shadow: var(--shadow-1), var(--shadow-focus-soft);
	}

	.group-card.drop-target {
		border: 2px dashed var(--color-success);
		box-shadow: 0 0 0 3px rgba(40, 167, 69, 0.25);
	}

	.group-header {
		display: flex;
		align-items: center;
		gap: 4px;
		padding: 0 8px;
		height: var(--node-header-h);
		background: var(--color-lightness-97);
		border-bottom: 1px solid var(--color-lightness-90);
		border-radius: 6px 6px 0 0;
		font-weight: 600;
		color: var(--color-lightness-25);
		box-sizing: border-box;
		position: relative;
	}

	.header-collapse {
		padding: 0;
		background: transparent;
		border: 0;
		cursor: pointer;
		color: rgba(0, 0, 0, 0.6);
		font-size: var(--font-xs);
		line-height: 1;
	}
	.header-collapse:hover {
		color: rgba(0, 0, 0, 0.9);
	}
	.group-title {
		flex: 1;
		min-width: 0;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.sources-count {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 18px;
		padding: 0 5px;
		height: 16px;
		font-size: var(--font-2xs);
		font-weight: 600;
		background: rgba(255, 255, 255, 0.6);
		border-radius: var(--radius-lg);
		color: rgba(0, 0, 0, 0.6);
	}

	.group-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		background: transparent;
		border: none;
		cursor: pointer;
		color: rgba(0, 0, 0, 0.5);
		font-size: var(--font-sm);
		padding: 0 2px;
		line-height: 1;
	}
	.group-btn:hover {
		color: rgba(0, 0, 0, 0.9);
	}

	.group-rows {
		position: relative;
		display: flex;
		flex-direction: column;
		/* No top padding: the first row starts right under the header, where nodeRows.js
		   puts it (the wire anchor before the first DOM measurement lands). */
		padding: 0 0 2px;
	}

	.empty-hint {
		padding: 8px 10px;
		font-size: var(--font-xs);
		color: rgba(0, 0, 0, 0.55);
		text-align: center;
	}

	/* The rule between rows is an inset shadow, not a border, so it takes no height: rows
	   stay exactly NODE_ROW_H apart. */
	.source-row {
		position: relative;
		box-shadow: inset 0 -1px 0 rgba(0, 0, 0, 0.04);
	}
	.source-row:last-child {
		box-shadow: none;
	}

	.row-strip {
		position: relative;
		display: grid;
		grid-template-columns: 14px 14px 16px minmax(0, 1fr);
		align-items: center;
		gap: 4px;
		height: var(--node-row-h);
		/* No right padding — `.row-port`'s absolute positioning is relative to
		   this padding-edge, and we need that edge to sit at the card's right
		   border so the dot's centre lines up with the wire endpoint
		   (`pos.x + group.width`). The visual buffer between the column name
		   and the port comes from `.row-name { padding-right }` below. */
		padding: 0 0 0 4px;
		font-size: var(--font-xs);
	}

	.row-grip {
		padding: 0;
		font-size: 0.85rem;
		line-height: 1;
		color: rgba(0, 0, 0, 0.5);
		background: transparent;
		border: 0;
		cursor: grab;
		touch-action: none;
		user-select: none;
	}
	.row-grip:active {
		cursor: grabbing;
	}
	.row-grip:hover {
		color: var(--color-accent-text);
	}

	.row-chev {
		padding: 0;
		font-size: 0.7rem;
		background: transparent;
		border: 0;
		cursor: pointer;
		color: rgba(0, 0, 0, 0.5);
	}
	.row-chev:hover {
		color: rgba(0, 0, 0, 0.85);
	}

	.row-type {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		color: rgba(0, 0, 0, 0.55);
	}

	.row-name {
		min-width: 0;
		/* Visual buffer for the absolute-positioned `.row-port` that overlaps
		   the right edge of this column — keeps the column text from running
		   underneath the dot without changing the grid layout. */
		padding-right: 14px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-weight: 500;
		color: rgba(0, 0, 0, 0.8);
	}

	/* A warning about the column's own data (columnWarnings.js); details in the tooltip. */
	.row-warning {
		margin-right: 3px;
		color: #e0a800;
		cursor: help;
		user-select: none;
	}

	.group-label-chip {
		display: inline-block;
		margin-left: 6px;
		padding: 0 5px;
		border-radius: var(--radius-lg);
		font-size: var(--font-2xs);
		font-weight: 600;
		line-height: 1.4;
		color: var(--color-accent-text);
		background: var(--color-accent-soft, #dbeafe);
		vertical-align: middle;
	}

	.row-body {
		padding: 4px 8px 6px 22px;
		background: rgba(0, 0, 0, 0.02);
	}

	.inline-port {
		width: var(--port-dot);
		height: var(--port-dot);
		box-sizing: border-box;
		border-radius: 50%;
		background: var(--surface-card);
		border: 1px solid var(--color-lightness-50);
		cursor: crosshair;
		padding: 0;
		overflow: visible;
	}

	/* Invisible enlarged hit area so wiring doesn't require a pixel-perfect drop: exactly one
	   row tall (24 px, WCAG 2.2 SC 2.5.8), so it meets, and never overlaps, the next row's. */
	.inline-port::before {
		content: '';
		position: absolute;
		inset: calc((var(--node-row-h) - var(--port-dot)) / -2) -16px;
		border-radius: var(--radius-lg);
	}
	.inline-port:hover {
		background: var(--color-accent);
		border-color: var(--color-accent);
	}
	/* Active drop target while dragging a 1-in-1-out process onto this
	   output port. Mirrors the highlight used in WorkflowNode. */
	.inline-port.splice-target {
		background: var(--color-accent);
		border-color: var(--color-accent);
		box-shadow: var(--shadow-focus);
	}
	.row-port {
		/* Centred on the card's outer right edge so wire endpoints land on the dot
		   centre (edge code uses `pos.x + group.width`). */
		position: absolute;
		right: calc(-1 * (var(--node-card-border) + var(--port-dot) / 2));
		top: 50%;
		transform: translateY(-50%);
	}
	.group-resize-handle {
		position: absolute;
		right: 0;
		bottom: 0;
		width: 14px;
		height: 14px;
		cursor: nwse-resize;
		background: linear-gradient(
			135deg,
			transparent 0 6px,
			rgba(0, 0, 0, 0.35) 6px 8px,
			transparent 8px 100%
		);
	}
</style>
