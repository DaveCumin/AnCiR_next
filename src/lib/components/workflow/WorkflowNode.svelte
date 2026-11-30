<script>
	// @ts-nocheck
	import { createEventDispatcher } from 'svelte';
	import MiniDataTable from './MiniDataTable.svelte';
	import Editable from '$lib/components/reusables/Editable.svelte';
	import TypeSelector from '$lib/components/reusables/TypeSelector.svelte';
	import NodeNoteButton from './NodeNoteButton.svelte';
	import { getColumnById } from '$lib/core/Column.svelte';
	import { displayNameById, displayNameOf } from '$lib/core/columnLabels.js';
	import { getNodeName, setNodeName, isNodeNameEditable } from '$lib/core/nodeNaming.js';
	import { tooltip } from '$lib/utils/tooltip.js';
	import { sniffTimeFormatOnTypeChange } from '$lib/utils/columnType.js';
	import { core } from '$lib/core/core.svelte.js';
	import { markSessionEdited } from '$lib/core/unsavedChanges.svelte.js';
	import { plotNodeSlots } from '$lib/core/ProcessNode.svelte.js';
	import ErrorBoundary from '$lib/components/reusables/ErrorBoundary.svelte';
	import { NODE_ROW_H as PORT_H, NODE_ROW_CSS_VARS } from './nodeRows.js';
	import { portTooltip, portAriaLabel, newSlotHint, portLabel } from './portLabels.js';
	import { PORT_KEYS_HELP_ID, NODE_KEYS_HELP_ID } from './keyboardWiring.js';
	import { describeNodePort, portEnv } from '$lib/core/portDescriptions.js';
	import { columnWarnings } from '$lib/core/columnWarnings.js';
	let {
		node,
		selected = false,
		expanded = false,
		isDropTarget = false,
		spliceTargetPort = null,
		width = null
	} = $props();
	const dispatch = createEventDispatcher();
	// Unique per card, for the ids of the hidden port descriptions (aria-describedby).
	const uid = $props.id();

	// Note flag: keeps the left-side note button visible whenever a note exists.
	const hasNote = $derived(!!core.nodeNotes[node.id]?.trim());

	// A data node's warnings about its column's own data (e.g. repeated times).
	const dataWarning = $derived(
		node.type === 'data' && node.refId != null
			? columnWarnings(getColumnById(node.refId)).join('\n')
			: ''
	);

	// When the user picks "time" and no format is set yet, sniff one from the
	// first few raw rows (shared with the control panel and the other nodes).
	function onColumnTypeChange(newType) {
		const col = node.refId != null ? getColumnById(node.refId) : null;
		sniffTimeFormatOnTypeChange(col, newType);
	}

	// Port rows are PORT_H (nodeRows.js NODE_ROW_H) apart; the same module anchors the wires in
	// WorkflowEditor and feeds the CSS below through NODE_ROW_CSS_VARS on the card root.

	// Plot nodes always have a preview panel below, so apply the expanded border style
	let hasPanel = $derived(node.type === 'plot' || expanded);

	let inputPorts = $derived(node.ports?.inputs ?? []);
	let outputPorts = $derived(node.ports?.outputs ?? []);
	let portRows = $derived(Math.max(inputPorts.length, outputPorts.length));

	// Input and output labels of one slot share a line. Inputs (short port names)
	// keep up to half the width; the output label takes whatever the input label
	// beside it leaves, so a long output such as "Peak period (h)" is not cut at
	// a fixed width while the row has room for it. Keyed by slot index.
	let inRowWidths = $state({});
	const LABEL_GAP = 8; // px between an input label and the output label beside it
	function outRowMaxWidth(slot) {
		return `max-width:calc(100% - ${(inRowWidths[slot] ?? 0) + LABEL_GAP}px);`;
	}

	// Plot nodes whose inputs carry series metadata (axis/series) or overlay
	// metadata (`overlay: { id, name }`, one group per reference line / band)
	// render grouped under "Series N" / overlay-name headers with friendly
	// labels. plotNodeSlots() is the single source of truth for slot order on
	// BOTH sides (inputs + outputs, so each passthrough output sits beside its
	// own series) — WorkflowEditor's edge anchor uses the same helper so wires
	// stay attached.
	let isPlotGrouped = $derived(
		node.type === 'plot' && inputPorts.some((p) => p?.axis || p?.overlay)
	);
	let groupedSlots = $derived(
		isPlotGrouped
			? plotNodeSlots(inputPorts, outputPorts)
			: { inputRows: [], outputRows: [], totalSlots: 0 }
	);

	// Ports name themselves for tooltips and screen readers (portLabels.js).
	let nodeName = $derived(getNodeName(node) || node.label || '');
	const colName = (id) => displayNameById(id);
	// What each port expects or produces (portDescriptions.js): the tooltip's second sentence
	// and, through a hidden element, the port's accessible description.
	const env = portEnv(getColumnById);
	const describe = (port, dir) => describeNodePort(node, port, dir, env);
	const describedBy = (id, text) => (text ? `${id} ${PORT_KEYS_HELP_ID}` : PORT_KEYS_HELP_ID);
	// The trailing empty slot's header (the "Series N+1" pair, the "Line" drop port) reads as
	// a hint for what a drop there does, not as one more series: keyed by its header's slot.
	function headerHint(slot) {
		const first = groupedSlots.inputRows.find((r) => r.kind === 'port' && r.slot === slot + 1);
		return newSlotHint(first?.port);
	}

	function startFromOutput(e, portName) {
		e.stopPropagation();
		e.preventDefault();
		dispatch('portstart', { nodeId: node.id, port: portName, direction: 'out' });
	}

	function endAtInput(e, portName) {
		e.stopPropagation();
		e.preventDefault();
		dispatch('portend', { nodeId: node.id, port: portName, direction: 'in' });
	}

	function disconnectInput(e, portName) {
		e.stopPropagation();
		// Shift+click disconnects. Right-click opens the column picker instead of
		// disconnecting (see openInputPicker). A plain left-press starts a REVERSE
		// wire drag (input → output).
		if (!e.shiftKey) {
			if (e.button === 0) {
				e.preventDefault();
				dispatch('portstart', { nodeId: node.id, port: portName, direction: 'in' });
			}
			return;
		}
		e.preventDefault();
		dispatch('portdisconnect', { nodeId: node.id, port: portName, direction: 'in' });
	}

	// Complete a reverse drag on an output dot (mirror of endAtInput).
	function endAtOutput(e, portName) {
		e.stopPropagation();
		e.preventDefault();
		dispatch('portend', { nodeId: node.id, port: portName, direction: 'out' });
	}
	// Right-click an input port → ask the editor to open a column picker to add a
	// connection to this input.
	function openInputPicker(e, portName) {
		e.preventDefault();
		e.stopPropagation();
		dispatch('portpick', { nodeId: node.id, port: portName, x: e.clientX, y: e.clientY });
	}
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div
	class="workflow-node"
	class:selected
	class:expanded={hasPanel}
	class:drop-target={isDropTarget}
	style="{NODE_ROW_CSS_VARS}{width != null ? ` width:${width}px;` : ''}"
	role="group"
	aria-roledescription="node"
	tabindex="0"
	aria-label={nodeName}
	aria-describedby={NODE_KEYS_HELP_ID}
>
	<div class="node-header">
		<!-- Note button on the LEFT (status side), so it doesn't shift when the
		     collapse/delete buttons reveal on the right. Shown when a note exists,
		     or on hover/selection. -->
		<div
			class="note-slot"
			class:has-note={hasNote}
			class:sel={selected}
			onpointerdown={(e) => e.stopPropagation()}
			role="presentation"
		>
			<NodeNoteButton nodeId={node.id} />
		</div>
		{#if node.type === 'data' && node.refId != null}
			{@const liveCol = getColumnById(node.refId)}
			{#if liveCol}
				<div class="node-type" role="presentation" onpointerdown={(e) => e.stopPropagation()}>
					<TypeSelector bind:value={liveCol.type} onChange={onColumnTypeChange} />
				</div>
			{/if}
			{#if dataWarning}
				<span
					class="node-warning-badge"
					role="img"
					data-testid="column-warning"
					aria-label={`Warning: ${dataWarning}`}
					{@attach tooltip(dataWarning)}>⚠</span
				>
			{/if}
			<div class="node-label">
				<Editable
					value={getNodeName(node)}
					placeholder="column name"
					ariaLabel="Rename column"
					title="Double-click to rename"
					onCommit={(v) => setNodeName(node, v, { commit: true })}
				/>
			</div>
		{:else if isNodeNameEditable(node)}
			<div class="node-label">
				<Editable
					value={getNodeName(node)}
					placeholder="name"
					ariaLabel="Rename node"
					title="Double-click to rename"
					onCommit={(v) => setNodeName(node, v, { commit: true })}
				/>
			</div>
		{:else}
			<!-- title: the full name stays reachable once the label ellipsizes. -->
			<div class="node-label" title={node.label}>{node.label}</div>
		{/if}
		{#if isDropTarget}
			<span class="drop-badge" title="Drop to replace all references">↓ replace</span>
		{/if}
		<!-- Note · collapse · delete live in the shared action cluster pinned to the
		     header's top-right by WorkflowEditor (NodeActions), not per-node. -->
	</div>

	{#if isPlotGrouped}
		<div class="node-ports grouped" style="height:{groupedSlots.totalSlots * PORT_H}px;">
			{#each groupedSlots.inputRows as row, i (`r_${i}`)}
				{#if row.kind === 'header'}
					{@const hint = headerHint(row.slot)}
					{#if hint}
						<div class="series-header new-slot" style="top:{row.slot * PORT_H}px;">
							<span class="hint-full">{hint.full}</span><span class="hint-short">{hint.short}</span>
						</div>
					{:else}
						<div class="series-header" style="top:{row.slot * PORT_H}px;">
							{row.label}
						</div>
					{/if}
				{:else}
					{@const desc = describe(row.port, 'in')}
					{@const descId = `${uid}-in-${i}`}
					<div
						class="port-row input"
						style="top:{row.slot * PORT_H}px;"
						bind:offsetWidth={inRowWidths[row.slot]}
					>
						<div
							class="port-dot dot-input"
							data-node-id={node.id}
							data-port-name={row.port.name}
							data-port-dir="in"
							{@attach tooltip(portTooltip(row.port, 'in', { description: desc }))}
							aria-label={portAriaLabel(nodeName, row.port, 'in')}
							aria-describedby={describedBy(descId, desc)}
							onpointerdown={(e) => e.stopPropagation()}
							onmousedown={(e) => disconnectInput(e, row.port.name)}
							onmouseup={(e) => endAtInput(e, row.port.name)}
							oncontextmenu={(e) => openInputPicker(e, row.port.name)}
							role="button"
							tabindex="0"
						></div>
						{#if desc}<span id={descId} hidden>{desc}</span>{/if}
						<span class="port-label"
							>{row.port.display ?? row.port.name}{#if row.port.dynamic}<span class="dyn-star"
									>*</span
								>{/if}</span
						>
					</div>
				{/if}
			{/each}
			<!-- Output ports (passthrough columns + plot metrics) on the right, slot-
			     aligned with their series (metrics after all series). -->
			{#each groupedSlots.outputRows as { slot, port }, i (`out_${port.name}`)}
				{@const desc = describe(port, 'out')}
				{@const descId = `${uid}-gout-${i}`}
				<div class="port-row output" style="top:{slot * PORT_H}px;{outRowMaxWidth(slot)}">
					<div
						class="port-dot dot-output"
						class:metric-port={port.metric === true}
						class:splice-target={spliceTargetPort === port.name}
						data-node-id={node.id}
						data-port-name={port.name}
						data-port-dir="out"
						{@attach tooltip(
							portTooltip(port, 'out', { label: portLabel(port, colName), description: desc })
						)}
						aria-label={portAriaLabel(nodeName, port, 'out', {
							label: portLabel(port, colName),
							description: desc
						})}
						aria-describedby={describedBy(descId, desc)}
						onpointerdown={(e) => e.stopPropagation()}
						onmousedown={(e) => startFromOutput(e, port.name)}
						onmouseup={(e) => endAtOutput(e, port.name)}
						role="button"
						tabindex="0"
					></div>
					{#if desc}<span id={descId} hidden>{desc}</span>{/if}
					<span class="port-label out-label" class:metric-label={port.metric === true}
						>{port.metric ? '# ' : ''}{port.display ?? port.name}</span
					>
				</div>
			{/each}
		</div>
	{:else if portRows > 0}
		<div class="node-ports" style="height:{portRows * PORT_H}px;">
			{#each inputPorts as port, i (`in_${port.name}_${i}`)}
				{@const desc = describe(port, 'in')}
				{@const descId = `${uid}-in-${i}`}
				<div class="port-row input" style="top:{i * PORT_H}px;" bind:offsetWidth={inRowWidths[i]}>
					<div
						class="port-dot dot-input"
						data-node-id={node.id}
						data-port-name={port.name}
						data-port-dir="in"
						{@attach tooltip(portTooltip(port, 'in', { description: desc }))}
						aria-label={portAriaLabel(nodeName, port, 'in')}
						aria-describedby={describedBy(descId, desc)}
						onpointerdown={(e) => e.stopPropagation()}
						onmousedown={(e) => disconnectInput(e, port.name)}
						onmouseup={(e) => endAtInput(e, port.name)}
						oncontextmenu={(e) => openInputPicker(e, port.name)}
						role="button"
						tabindex="0"
					></div>
					{#if desc}<span id={descId} hidden>{desc}</span>{/if}
					<span class="port-label">{port.display ?? port.name}{port.dynamic ? '*' : ''}</span>
				</div>
			{/each}
			{#each outputPorts as port, i (`out_${port.name}_${i}`)}
				{@const desc = describe(port, 'out')}
				{@const descId = `${uid}-out-${i}`}
				<div class="port-row output" style="top:{i * PORT_H}px;{outRowMaxWidth(i)}">
					<div
						class="port-dot dot-output"
						class:metric-port={port.metric === true}
						class:splice-target={spliceTargetPort === port.name}
						data-node-id={node.id}
						data-port-name={port.name}
						data-port-dir="out"
						{@attach tooltip(
							portTooltip(port, 'out', { label: portLabel(port, colName), description: desc })
						)}
						aria-label={portAriaLabel(nodeName, port, 'out', {
							label: portLabel(port, colName),
							description: desc
						})}
						aria-describedby={describedBy(descId, desc)}
						onpointerdown={(e) => e.stopPropagation()}
						onmousedown={(e) => startFromOutput(e, port.name)}
						onmouseup={(e) => endAtOutput(e, port.name)}
						role="button"
						tabindex="0"
					></div>
					{#if desc}<span id={descId} hidden>{desc}</span>{/if}
					<span class="port-label" class:metric-label={port.metric === true}
						>{port.metric ? '# ' : ''}{port.display ?? port.name}{port.dynamic ? '*' : ''}</span
					>
				</div>
			{/each}
		</div>
	{/if}

	{#if node.sublabel}
		<div class="node-sublabel">{node.sublabel}</div>
	{/if}

	{#if node.type === 'data' && node.refId != null}
		{@const col = getColumnById(node.refId)}
		{#if col}
			<!-- Contained (ROB-12): a column whose preview throws shows why in this node
			     rather than unmounting the canvas. -->
			<ErrorBoundary
				context={`previewing the column "${displayNameOf(col)}"`}
				title="This preview couldn't be shown."
			>
				<div class="node-body-padded"><MiniDataTable column={col} maxRows={5} /></div>
			</ErrorBoundary>
		{/if}
	{/if}

	{#if node.type === 'note' && node.noteObj}
		<div
			class="note-body"
			style="height:{node.noteObj.height ?? 120}px;"
			onpointerdown={(e) => e.stopPropagation()}
			role="presentation"
		>
			<textarea
				class="note-textarea"
				aria-label="Note"
				value={node.noteObj.text ?? ''}
				placeholder="Write a note"
				oninput={(e) => {
					node.noteObj.text = e.currentTarget.value;
					markSessionEdited();
				}}
			></textarea>
		</div>
		<!-- Plot-style resize: drag the corner; the node grows in place (no move).
		     WorkflowEditor handles the drag via on:resizestart. -->
		<div
			class="note-resize-handle"
			role="presentation"
			title="Drag to resize"
			onpointerdown={(e) => {
				e.stopPropagation();
				dispatch('resizestart', e);
			}}
		></div>
	{/if}
</div>

<style>
	.workflow-node {
		width: 160px;
		position: relative;
		border-radius: var(--radius-md);
		border: var(--node-card-border) solid rgba(0, 0, 0, 0.18);
		background: var(--surface-card);
		cursor: grab;
		user-select: none;
		box-sizing: border-box;
		font-size: var(--font-sm);
		box-shadow: var(--shadow-1);
		transition:
			border-color 0.12s ease,
			box-shadow 0.12s ease,
			transform 0.12s ease;
	}

	.workflow-node:hover {
		border-color: rgba(0, 0, 0, 0.35);
		box-shadow: var(--shadow-1);
	}

	.workflow-node.selected {
		border-color: var(--color-accent);
		box-shadow: var(--shadow-1), var(--shadow-focus-soft);
	}

	.workflow-node.expanded {
		border-bottom-left-radius: 0;
		border-bottom-right-radius: 0;
		border-bottom-color: transparent;
	}

	.workflow-node.drop-target {
		border: 2px dashed var(--color-success);
		box-shadow: 0 0 0 3px rgba(40, 167, 69, 0.25);
	}

	.node-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 4px;
		padding: 0 10px;
		/* While the editor's action cluster (NodeActions) overlays this header's right end,
		   it sets --node-actions-reserve on the node wrapper: the title then ellipsizes a
		   fixed gap before the icons rather than running under them. */
		padding-right: max(10px, var(--node-actions-reserve, 0px));
		height: var(--node-header-h); /* its bottom rule included, see nodeRows.js */
		box-sizing: border-box;
		background: var(--color-lightness-97);
		border-bottom: 1px solid var(--color-lightness-90);
		border-radius: 6px 6px 0 0;
		font-weight: 600;
		color: var(--color-lightness-25);
	}

	.node-label {
		flex: 1;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	/* Left-side note button, always visible so the label never shifts. It reads as
	   a faint note icon until a note exists (then NodeNoteButton turns it green). */
	.note-slot {
		flex-shrink: 0;
		display: flex;
	}

	/* Same badge as an analysis node's warnings (TableProcessNode). */
	.node-warning-badge {
		flex-shrink: 0;
		font-size: var(--font-md);
		line-height: 1;
		color: #e0a800;
		cursor: help;
		user-select: none;
	}

	.node-type {
		display: flex;
		align-items: center;
		flex-shrink: 0;
	}
	/* The note button and the type button are 24 px pointer targets (app.css .hit-target,
	   button.icon); at the header's 4 px gap their centres were 21 px apart, so the type
	   button's target covered the note button's (WCAG 2.5.8, tests/e2e/hit-targets.spec.js).
	   3 px more keeps the two targets apart. */
	.note-slot + .node-type {
		margin-left: 3px;
	}

	.drop-badge {
		font-size: 9px;
		font-weight: 700;
		color: var(--color-success);
		flex-shrink: 0;
		white-space: nowrap;
	}

	.node-ports {
		position: relative;
	}

	/* Faint "Series N" caption grouping each (x, y) pair on plot nodes. Occupies
	   one row slot so it lines up with the absolute port rows below it. */
	.series-header {
		position: absolute;
		left: 0;
		right: 0;
		height: var(--node-row-h);
		box-sizing: border-box;
		display: flex;
		align-items: center;
		padding-left: 10px;
		font-size: 9.5px;
		font-weight: 700;
		letter-spacing: 0.04em;
		text-transform: uppercase;
		color: var(--color-text-muted);
		pointer-events: none;
		border-top: 1px solid var(--color-lightness-90);
	}
	/* The trailing empty slot's header, as a hint: sentence case, regular weight, muted, so
	   it reads as an instruction rather than as one more series (UI-20). The full hint where the node
	   is wide enough, a short one where it is not, an ellipsis as the last resort. */
	.node-ports.grouped {
		container-type: inline-size;
	}
	.series-header.new-slot {
		padding-right: 10px;
		font-size: var(--font-xs);
		font-weight: 400;
		letter-spacing: 0;
		text-transform: none;
		/* Dimmer than the port labels (lightness-40) yet 4.7:1 on the card (WCAG AA). */
		color: var(--color-lightness-45);
		white-space: nowrap;
	}
	.new-slot span {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.hint-short {
		display: none;
	}
	@container (max-width: 190px) {
		.hint-full {
			display: none;
		}
		.hint-short {
			display: inline;
		}
	}
	/* "*" marks a dynamic port that accepts one or more columns. Plain text colour
	   (not accent) so it reads as a footnote marker, not a link. */
	.dyn-star {
		margin-left: 1px;
		color: inherit;
		font-weight: 700;
	}

	.port-row {
		position: absolute;
		display: flex;
		align-items: center;
		height: var(--node-row-h);
		box-sizing: border-box; /* max-width includes the dot padding */
		font-size: var(--font-xs);
		color: var(--color-lightness-40);
		pointer-events: none; /* let only the dot capture clicks */
	}

	.port-row.input {
		left: 0;
		max-width: 50%;
		padding-left: 14px;
		flex-direction: row;
	}

	.port-row.output {
		right: 0;
		padding-right: 14px;
		flex-direction: row-reverse;
	}

	.port-dot {
		position: relative;
		width: var(--port-dot);
		height: var(--port-dot);
		box-sizing: border-box;
		border-radius: 50%;
		background: var(--surface-card);
		border: 1px solid var(--color-lightness-50);
		cursor: crosshair;
		flex-shrink: 0;
		padding: 0;
		overflow: visible;
		pointer-events: auto;
	}

	/* Invisible enlarged hit area so the user doesn't have to land exactly on the
	   dot to start or finish a wire: exactly one row tall (24 px, WCAG 2.2 SC 2.5.8),
	   so it meets, and never overlaps, the neighbouring row's. Wider than tall. */
	.port-dot::before {
		content: '';
		position: absolute;
		inset: calc((var(--node-row-h) - var(--port-dot)) / -2) -16px;
		border-radius: var(--radius-lg);
	}

	/* Centred on the card's outer edge, where WorkflowEditor ends the wires: shift the dot
	   past the row's 14 px inset and the card border, then back by half its own width. */
	.port-dot.dot-input {
		transform: translateX(calc(-1 * (14px + var(--node-card-border) + var(--port-dot) / 2)));
	}
	.port-dot.dot-output {
		transform: translateX(calc(14px + var(--node-card-border) + var(--port-dot) / 2));
	}

	.port-dot:hover {
		background: var(--color-accent);
		border-color: var(--color-accent);
	}

	/* Active drop target while dragging an orphan / 1-in-1-out process onto
	   this output port. Slightly larger ring + accent fill mirrors the wire
	   splice-target highlight in WorkflowEdges. */
	.port-dot.splice-target {
		background: var(--color-accent);
		border-color: var(--color-accent);
		box-shadow: var(--shadow-focus);
	}
	/* Metric port dot: "target" ring + centre point (mirrors TableProcessNode). */
	.metric-port::after {
		content: '';
		position: absolute;
		left: 50%;
		top: 50%;
		width: 5px;
		height: 5px;
		border-radius: 50%;
		background: var(--color-lightness-50);
		transform: translate(-50%, -50%);
		pointer-events: none;
	}
	.metric-port:hover::after,
	.metric-port.splice-target::after {
		background: var(--surface-card);
	}
	.metric-label {
		color: var(--color-lightness-40);
	}

	/* Width comes from the row (see outRowMaxWidth); the label shrinks into it
	   and ellipsizes only when the row itself is out of room. The port dot's
	   tooltip always carries the full name. */
	.port-label {
		padding: 0 4px;
		pointer-events: none;
		white-space: nowrap;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.node-sublabel {
		font-size: var(--font-2xs);
		color: #555;
		background-color: rgba(0, 0, 0, 0.04);
		border-radius: var(--radius-xs);
		padding: 1px 4px;
		display: inline-block;
		margin: 6px 10px 2px;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		max-width: calc(100% - 20px);
	}

	.node-body-padded {
		padding: 6px 10px 8px;
	}

	.note-body {
		padding: 6px 10px 8px;
		background: #fffde7;
		box-sizing: border-box;
	}

	.note-textarea {
		width: 100%;
		height: 100%;
		/* Sized by the node (drag the corner handle); no native textarea grip. */
		resize: none;
		border: 1px solid rgba(0, 0, 0, 0.15);
		border-radius: var(--radius-xs);
		padding: 4px 6px;
		font-family: inherit;
		font-size: var(--font-xs);
		line-height: 1.4;
		background: #fffef6;
		outline: none;
		box-sizing: border-box;
	}

	.note-textarea:focus {
		border-color: var(--color-accent);
	}

	/* Bottom-right resize grip, mirroring the plot resize handle. */
	.note-resize-handle {
		position: absolute;
		right: 0;
		bottom: 0;
		width: 14px;
		height: 14px;
		cursor: nwse-resize;
		background: linear-gradient(
			135deg,
			transparent 0 50%,
			var(--color-lightness-60) 50% 60%,
			transparent 60% 70%,
			var(--color-lightness-60) 70% 80%,
			transparent 80%
		);
		border-bottom-right-radius: 6px;
	}
</style>
