<script>
	// @ts-nocheck
	// Renders type-specific editor controls for the canvas node currently
	// selected via appState.canvasSelectedNodeId. Mirrors the inline expanded
	// editor for processes/tableprocesses (same component, same target object,
	// so reactivity keeps both views in sync) and exposes lightweight editors
	// for data / group / note nodes that don't otherwise have a side panel.
	import { displayNameOf } from '$lib/core/columnLabels.js';
	import {
		core,
		appState,
		appConsts,
		getProcessNodeGraph,
		extractColumnFromAnyGroup,
		removeComposite
	} from '$lib/core/core.svelte.js';
	import { getColumnById } from '$lib/core/Column.svelte';
	import { uniqueIds } from '$lib/core/groupSources.js';
	import { computeInterface } from '$lib/core/composite.js';
	import { getNodeName, setNodeName, isNodeNameEditable } from '$lib/core/nodeNaming.js';
	import Editable from '$lib/components/reusables/Editable.svelte';
	import ColumnSelector from '$lib/components/inputs/ColumnSelector.svelte';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import { mutationService } from '$lib/core/mutationService.js';
	import { processInputRefusal } from '$lib/core/processInputRules.js';
	import { addNotification } from '$lib/core/notifications.svelte.js';
	import { computeOwner, computeKey } from '$lib/core/computeOwners.svelte.js';
	import ErrorBoundary from '$lib/components/reusables/ErrorBoundary.svelte';
	import { unknownAnalysisText } from '$lib/core/unknownNode.js';
	import NodeOwner from '$lib/components/workflow/NodeOwner.svelte';
	import ResultSummary from '$lib/components/workflow/ResultSummary.svelte';
	import { hasResultSummary } from '$lib/core/resultSummary.js';

	// Prefix for the ids that tie a visible label to its picker.
	const uid = $props.id();

	// The current input column ids of a free process node (inIN is a list).
	function processInputIds(proc) {
		const raw = proc?.args?.inIN;
		if (Array.isArray(raw)) return raw.filter((id) => typeof id === 'number' && id >= 0);
		return typeof raw === 'number' && raw >= 0 ? [raw] : [];
	}

	// Reconcile a free process node's inputs to `nextIds` (from the ColumnSelect):
	// set inIN, add a producer column for each new input, remove producers for
	// dropped inputs. Batched so it's one undo. Mirrors WorkflowEditor wiring.
	function setProcessInputs(proc, nextIds) {
		const procNodeId = `process_${proc.id}`;
		const cur = processInputIds(proc);
		// Each newly picked column obeys the process's declared input rules, the same as
		// drawing a wire (core/processInputRules.js): refused ones are dropped, with a note.
		const picked = (nextIds ?? []).filter((id) => typeof id === 'number' && id >= 0);
		const accepted = picked.filter((id) => cur.includes(id));
		const next = picked.filter((id) => {
			if (cur.includes(id)) return true;
			const refusal = processInputRefusal(proc, id, accepted);
			if (refusal) {
				addNotification(refusal);
				return false;
			}
			accepted.push(id);
			return true;
		});
		if (next.length === cur.length && next.every((id, i) => id === cur[i])) return;
		const ops = [{ kind: 'setOrphanProcessArg', processId: proc.id, key: 'inIN', value: next }];
		for (const colId of next) {
			if (cur.includes(colId)) continue;
			const port = `out_${colId}`;
			const exists = core.data.some(
				(c) => c.producerNodeId === procNodeId && (c.producerPort || '') === port
			);
			if (!exists) {
				ops.push({
					kind: 'addColumn',
					columnData: {
						type: getColumnById(colId)?.type ?? 'number',
						producerNodeId: procNodeId,
						producerPort: port,
						producerArtifactKind: 'column'
					}
				});
			}
		}
		for (const colId of cur) {
			if (next.includes(colId)) continue;
			const pc = core.data.find(
				(c) => c.producerNodeId === procNodeId && (c.producerPort || '') === `out_${colId}`
			);
			if (pc) ops.push({ kind: 'removeColumn', id: pc.id });
		}
		mutationService.atomicBatch(ops);
	}

	// Friendly label for a composite member node id (members may be hidden, so
	// resolve from core rather than the rendered graph).
	function memberLabel(id) {
		if (id?.startsWith('tableprocess_')) {
			const tp = core.tableProcesses.find((t) => `tableprocess_${t.id}` === id);
			return tp?.displayName || tp?.name || id;
		}
		if (id?.startsWith('composite_')) {
			return core.composites.find((c) => c.id === id)?.name || id;
		}
		if (id?.startsWith('process_')) {
			const pid = Number(id.slice('process_'.length));
			for (const col of core.data) {
				const p = (col.processes ?? []).find((x) => x.id === pid);
				if (p) return p.displayName || p.name || id;
			}
			const op = (core.orphanProcesses ?? []).find((x) => x.id === pid);
			if (op) return op.displayName || op.name || id;
		}
		return id;
	}

	// Remove a member from a composite; recompute its interface, or dissolve the
	// composite entirely if nothing is left.
	function removeMember(comp, mid) {
		comp.memberIds = comp.memberIds.filter((id) => id !== mid);
		if (comp.memberIds.length === 0) {
			removeComposite(comp.id);
			appState.canvasSelectedNodeId = null;
			return;
		}
		comp.interface = computeInterface(
			new Set(comp.memberIds),
			getProcessNodeGraph().rawConnections ?? []
		);
	}

	// Pull the live node object out of the cached graph so processObj/tpObj/
	// groupObj/noteObj are spread onto the result (see getCachedProcessNodeGraph).
	const node = $derived.by(() => {
		const id = appState.canvasSelectedNodeId;
		if (!id) return null;
		const graph = getProcessNodeGraph();
		return graph.nodes?.find((n) => n.id === id) ?? null;
	});

	// Shared note textarea — same key (canvas node id) the per-node N-button uses,
	// so edits here and there stay in sync.
	const noteText = $derived(node ? (core.nodeNotes[node.id] ?? '') : '');
	function setNoteText(next) {
		if (!node) return;
		const trimmed = (next ?? '').trim();
		if (trimmed === '') {
			delete core.nodeNotes[node.id];
		} else {
			core.nodeNotes[node.id] = next;
		}
	}
</script>

{#if appState.canvasMultiSelectedCount > 1}
	<div class="control-banner">
		<div class="control-banner-title">
			<p class="node-title">{appState.canvasMultiSelectedCount} nodes selected</p>
		</div>
	</div>
	<p class="multi-hint">
		Drag any selected node to move them as a group. Delete / Backspace removes them all. Cmd / Ctrl
		+ C copies; Cmd / Ctrl + V pastes.
	</p>
{:else if node}
	<div class="control-banner">
		<div class="control-banner-title">
			{#if isNodeNameEditable(node)}
				<p class="node-title">
					<Editable
						value={getNodeName(node)}
						placeholder="name"
						ariaLabel="Rename node"
						title="Double-click to rename"
						onCommit={(v) => setNodeName(node, v, { commit: true })}
					/>
				</p>
			{:else}
				<p class="node-title">{node.label}</p>
			{/if}
		</div>
	</div>

	{#if node.type === 'process' && node.processObj}
		{@const PComp = appConsts.processMap.get(node.processName)?.component}
		{@const proc = node.processObj}
		{@const inIN = processInputIds(proc)}
		{@const producerCols = core.data.filter((c) => c.producerNodeId === `process_${proc.id}`)}
		<!-- Computed-node editor: pick input column(s) via ColumnSelect, edit the
		     operation's settings, and see its output columns. -->
		<div class="control-component">
			<div class="control-input vertical">
				<!-- Not a wrapping <label> (it would hijack the picker's clicks): the picker
				     is named by this span instead. -->
				<span class="ci-label" id="{uid}-inputs">Input column{inIN.length === 1 ? '' : 's'}</span>
				<ColumnSelector
					labelledby="{uid}-inputs"
					multiple
					value={inIN}
					owner={proc}
					placeholder="Add input column…"
					onChange={(v) => setProcessInputs(proc, v)}
				/>
			</div>
		</div>
		{#if PComp}
			<!-- The node's visible computing instance: stands down NodeComputeHost's hidden one. -->
			<div class="control-component" {@attach computeOwner(computeKey('process', proc.id))}>
				<ErrorBoundary
					context={`showing the "${node.label ?? node.processName}" settings`}
					title="This node's settings couldn't be shown."
				>
					<!-- Function binding (no-op setter): declares the ownership chain for the node's
					     own bind:value={p.args...}; p is mutated in place, never reassigned. -->
					<NodeOwner owner={proc}><PComp bind:p={() => proc, () => {}} /></NodeOwner>
				</ErrorBoundary>
			</div>
		{:else}
			<div class="control-component muted">No editor registered for "{node.processName}".</div>
		{/if}
		<div class="control-component">
			<div class="control-input vertical">
				<p>Output{producerCols.length === 1 ? '' : 's'} ({producerCols.length})</p>
				{#if producerCols.length === 0}
					<span class="muted">Pick an input column above to create an output.</span>
				{:else}
					<ul class="source-list">
						{#each producerCols as pc (pc.id)}
							<li><span class="source-name">{pc.name}</span></li>
						{/each}
					</ul>
				{/if}
			</div>
		</div>
	{:else if node.type === 'tableprocess' && node.tpObj}
		{@const TPComp = appConsts.tableProcessMap.get(node.tpName)?.component}
		{#if TPComp && hasResultSummary(node.tpObj.name, node.tpObj.args)}
			<!-- The result in words, as on the node's card (U35). -->
			<div class="control-component">
				<ResultSummary {node} variant="panel" />
			</div>
		{/if}
		{#if TPComp}
			<div
				class="control-component"
				{@attach computeOwner(computeKey('tableprocess', node.tpObj.id))}
			>
				<!-- Contained (ROB-12): a node that throws while rendering shows why here, and
				     the rest of the panel and the canvas keep working. -->
				<ErrorBoundary
					context={`showing the "${node.label ?? node.tpName}" analysis`}
					title="This analysis couldn't be shown."
				>
					<NodeOwner owner={node.tpObj}><TPComp bind:p={() => node.tpObj, () => {}} /></NodeOwner>
				</ErrorBoundary>
			</div>
		{:else}
			<!-- ROB-U6: an analysis this build does not have. -->
			<p class="control-component unknown-node" role="note">{unknownAnalysisText(node.tpName)}</p>
		{/if}
	{:else if node.type === 'data' && node.refId != null}
		{@const col = getColumnById(node.refId)}
		{#if col}
			<div class="control-component">
				<ControlInput label="Rows">
					<span class="muted">{col.getData?.()?.length ?? 0}</span>
				</ControlInput>
				{#if col.timeFormat}
					<ControlInput label="Time format">
						<span class="muted">{col.timeFormat}</span>
					</ControlInput>
				{/if}
			</div>
		{/if}
	{:else if node.type === 'group' && node.groupObj}
		{@const g = node.groupObj}
		<div class="control-component">
			<div class="control-input vertical">
				<p>Source columns ({(g.sourceColumnIds ?? []).length})</p>
				{#if (g.sourceColumnIds ?? []).length === 0}
					<span class="muted">Drag a data node onto the group to add a source.</span>
				{:else}
					<ul class="source-list">
						{#each uniqueIds(g.sourceColumnIds) as colId (colId)}
							{@const col = getColumnById(colId)}
							<li>
								<span class="source-name">{displayNameOf(col) || `col ${colId}`}</span>
								<button
									type="button"
									class="btn-remove"
									title="Extract from group"
									onclick={() => extractColumnFromAnyGroup(colId)}
								>
									✕
								</button>
							</li>
						{/each}
					</ul>
				{/if}
			</div>
		</div>
	{:else if node.type === 'composite' && node.compositeObj}
		{@const comp = node.compositeObj}
		<div class="control-component">
			<div class="control-input vertical">
				<p>Nodes inside ({(comp.memberIds ?? []).length})</p>
				{#if (comp.memberIds ?? []).length === 0}
					<span class="muted">Empty composite.</span>
				{:else}
					<ul class="source-list">
						{#each comp.memberIds as mid (mid)}
							<li>
								<span class="source-name">{memberLabel(mid)}</span>
								<button
									type="button"
									class="btn-remove"
									title="Remove from composite"
									onclick={() => removeMember(comp, mid)}
								>
									✕
								</button>
							</li>
						{/each}
					</ul>
				{/if}
			</div>
		</div>
	{:else if node.type === 'note' && node.noteObj}
		<div class="control-component">
			<label class="control-input vertical">
				<span class="ci-label">Note text</span>
				<textarea
					class="note-textarea"
					rows="6"
					value={node.noteObj.text ?? ''}
					oninput={(e) => (node.noteObj.text = e.currentTarget.value)}
					placeholder="Write a note"
				></textarea>
			</label>
		</div>
	{/if}

	<div class="control-component">
		<label class="control-input vertical">
			<span class="ci-label">Node note</span>
			<textarea
				class="node-note-textarea"
				rows="4"
				value={noteText}
				oninput={(e) => setNoteText(e.currentTarget.value)}
				placeholder="Add context, reminders, or interpretation notes"
			></textarea>
		</label>
	</div>
{/if}

<style>
	.unknown-node {
		font-size: var(--font-xs);
		color: var(--color-warning-text);
		background: var(--color-warning-bg);
		border-radius: var(--radius-sm);
		padding: var(--space-2);
		margin: 0;
	}
	.control-banner {
		padding: var(--space-3) 0 var(--space-2);
		border-bottom: 1px solid var(--color-lightness-90);
		margin-bottom: var(--space-3);
	}
	.control-banner-title {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}
	.node-title {
		font-weight: 600;
		display: flex;
		align-items: center;
		gap: var(--space-3);
	}
	.control-component {
		padding: var(--space-3) 0;
		border-bottom: 1px solid var(--color-lightness-95);
	}
	.control-component:last-child {
		border-bottom: none;
	}
	.control-component.muted {
		color: var(--color-text-muted);
		font-size: 0.85rem;
	}
	.control-input {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-4);
		padding: var(--space-2) 0;
	}
	.control-input.vertical {
		flex-direction: column;
		align-items: stretch;
	}
	.control-input p,
	.control-input > .ci-label {
		font-size: 0.85rem;
		font-weight: 600;
		/* Was opacity 0.8 over the panel's text colour: about 4:1 on white, under WCAG AA's
		   4.5:1. The muted text token reads the same and passes (5.7:1). */
		color: var(--color-text-muted);
		margin: 0;
	}
	.muted {
		color: var(--color-text-muted);
		font-size: 0.85rem;
	}
	.multi-hint {
		color: var(--color-text-muted);
		font-size: 0.85rem;
		line-height: 1.35;
		margin: 0 0 var(--space-4);
	}
	.source-list {
		list-style: none;
		padding: 0;
		margin: var(--space-2) 0 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}
	.source-list li {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		padding: var(--space-2) var(--space-3);
		border: 1px solid rgba(0, 0, 0, 0.08);
		border-radius: 0.25rem;
		background: rgba(0, 0, 0, 0.02);
	}
	.source-name {
		font-size: 0.85rem;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		flex: 1;
	}
	.note-textarea,
	.node-note-textarea {
		width: 100%;
		min-height: 64px;
		resize: vertical;
		padding: var(--space-2) var(--space-3);
		font-family: inherit;
		font-size: 0.85rem;
		line-height: 1.3;
		border: 1px solid rgba(0, 0, 0, 0.18);
		border-radius: 0.25rem;
		box-sizing: border-box;
		outline: none;
	}
	.note-textarea:focus,
	.node-note-textarea:focus {
		border-color: var(--color-accent);
	}
</style>
