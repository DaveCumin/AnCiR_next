<script>
	// @ts-nocheck
	// Side-by-side TableProcess node. Input ports (xIN/yIN/…) sit on the left;
	// the TP's output columns render as inline rows on the right (flowtest
	// Group-style) — each with an editable name, an expandable MiniDataTable
	// preview, and a `col_<colId>` output port on the card's right edge. An
	// `all` port in the header fans out to every (or a chosen subset of) output
	// column. There is no separate data_<colId> node for TP outputs any more.
	//
	// Port-Y publishing mirrors GroupNode: we measure rendered DOM and publish
	// each port's node-local centre Y via groupPortPositions (a node-id-keyed
	// store, not Group-specific) so WorkflowEditor.getPortAnchorY anchors wires
	// on the right row even when a preview expands it.
	import { formatCellNumber } from '$lib/utils/formatNumber.js';
	import { onDestroy, createEventDispatcher } from 'svelte';
	import Editable from '$lib/components/reusables/Editable.svelte';
	import Icon from '$lib/icons/Icon.svelte';
	import { columnTypeMeta } from '$lib/utils/columnTypeIcon.js';
	import TypeSelector from '$lib/components/reusables/TypeSelector.svelte';
	import MiniDataTable from './MiniDataTable.svelte';
	import MetricTagButton from './MetricTagButton.svelte';
	import { getColumnById } from '$lib/core/Column.svelte';
	import { columnNamer, commitColumnRename } from '$lib/core/columnLabels.js';
	import { sniffTimeFormatOnTypeChange } from '$lib/utils/columnType.js';
	import { core, appConsts, appState } from '$lib/core/core.svelte.js';
	import { isUnknownAnalysis, unknownAnalysisText } from '$lib/core/unknownNode.js';
	import { getNodeName, setNodeName } from '$lib/core/nodeNaming.js';
	import { processNodeWarnings } from '$lib/core/processWarnings.js';
	import { normalizeYInputs } from '$lib/tableProcesses/tpArgHelpers.js';
	import NodeNoteButton from './NodeNoteButton.svelte';
	import ErrorBoundary from '$lib/components/reusables/ErrorBoundary.svelte';
	import { tooltip } from '$lib/utils/tooltip.js';
	import { countOp } from '$lib/core/opCounts.js';
	import { readLayoutSoon, cancelLayoutRead } from '$lib/utils/layoutReads.js';
	import { setGroupPortY, clearGroupPortPositions } from './groupPortPositions.svelte.js';
	import { NODE_ROW_CSS_VARS, nodeRowCentreY } from './nodeRows.js';
	import {
		portTooltip,
		portAriaLabel,
		portLabel,
		metricGlyphTitle,
		splitTrailingUnit
	} from './portLabels.js';
	import { PORT_KEYS_HELP_ID, NODE_KEYS_HELP_ID } from './keyboardWiring.js';
	import { describeNodePort, portEnv } from '$lib/core/portDescriptions.js';
	import {
		metricRowHidden,
		metricEmptyReason,
		metricEmptyNotes,
		metricIsClockTime
	} from '$lib/core/metricDisplay.js';
	import { clockHHMM, formatClockHours } from '$lib/utils/clockTimeFormat.js';
	import { hasResultSummary } from '$lib/core/resultSummary.js';
	import { glossaryIdForMetric } from '$lib/core/glossary.js';
	import ResultSummary from './ResultSummary.svelte';
	import GlossaryTerm from '$lib/components/reusables/GlossaryTerm.svelte';

	let {
		node,
		selected = false,
		expanded = false,
		spliceTargetPort = null,
		width = null,
		// { [outputPortName]: true } for ports (col_<id>) that currently have an
		// edge. Wired metric rows stay rendered when the Metrics section is
		// collapsed so their edges keep a real port anchor.
		wiredOutPorts = null
	} = $props();

	const dispatch = createEventDispatcher();
	// Unique per card, for the ids of the hidden port descriptions (aria-describedby).
	const uid = $props.id();

	// Row geometry (row height, header height, row centres) comes from nodeRows.js, the same
	// module WorkflowEditor anchors wires with; the CSS reads it through NODE_ROW_CSS_VARS.

	const tp = $derived(node.tpObj);
	// Warnings published by the TP's editor (e.g. GroupComparison's normality /
	// variance cautions), PLUS — for column-process nodes, which render through
	// this component too — warnings derived at render time from the process
	// definition's getWarnings hook (e.g. RemoveTrend's fit-domain refusals).
	// Shown as a yellow triangle next to the label.
	// An analysis this build does not have (ROB-U6) keeps its saved outputs but cannot run:
	// the card says so in its body and through the badge, instead of passing for a working node.
	const unknownText = $derived(
		node.type === 'tableprocess' && tp && isUnknownAnalysis(tp.name, appConsts.tableProcessMap)
			? unknownAnalysisText(tp.name)
			: null
	);
	const warnings = $derived([
		...(unknownText ? [unknownText] : []),
		...(Array.isArray(tp?.warnings) ? tp.warnings : []),
		...processNodeWarnings(node.processObj)
	]);
	const hasWarning = $derived(warnings.length > 0);
	const warningText = $derived(warnings.join('\n'));
	// Note flag: keeps the left-side note button visible whenever a note exists.
	const hasNote = $derived(!!core.nodeNotes[node.id]?.trim());
	const inputPorts = $derived(node.ports?.inputs ?? []);
	// What each port expects or produces (portDescriptions.js): the tooltip's second sentence
	// and, through a hidden element, the port's accessible description.
	const env = portEnv(getColumnById);
	const describeIn = (port) => describeNodePort(node, port, 'in', env);
	const describeOut = (port, key) => describeNodePort(node, port, 'out', { ...env, key });
	const describedBy = (id, text) => (text ? `${id} ${PORT_KEYS_HELP_ID}` : PORT_KEYS_HELP_ID);
	// [{ key, colId }] from ProcessNode meta, resolved to live Column instances.
	// Each entry's `port` is the output dot's port name (TP: col_<colId>; free
	// process: the producer column's producerPort, e.g. out_<inputColId>). Falls
	// back to col_<colId> for older callers.
	// `shown` is the row's display name (UI-4): the node's label ("Cosinor fit: A1", "R²") while
	// the column keeps its auto name, the user's name once renamed. Display only.
	const namer = $derived(columnNamer());
	const outputColumns = $derived(
		(node.outputColumns ?? [])
			.map(({ key, colId, port, metric }) => {
				const col = getColumnById(colId);
				return {
					key,
					colId,
					port: port ?? `col_${colId}`,
					metric: metric === true,
					col,
					shown: col ? namer(col) : ''
				};
			})
			.filter((entry) => !!entry.col)
	);

	// Scalar-metric outputs (one value per y input) render in their own Metrics
	// section below the series rows; everything else is an ordinary series row.
	const seriesColumns = $derived(outputColumns.filter((c) => !c.metric));
	// A metric row that only repeats another under the node's settings (core/metricDisplay.js:
	// Cosinor's H1 rows with one curve) is left out, unless a wire is attached to it. Its port
	// and column stay, so saved wiring keeps working.
	const metricColumns = $derived(
		outputColumns.filter(
			(c) =>
				c.metric &&
				(wiredOutPorts?.[c.port] === true || !metricRowHidden(tp?.name, c.key, tp?.args))
		)
	);

	// A rhythm node opens with its result in words (ResultSummary, U35); its metric rows then
	// sit under "Details", closed until opened. Other nodes keep a "Metrics" section, open.
	const showsSummary = $derived(
		node.type === 'tableprocess' && !unknownText && hasResultSummary(tp?.name, tp?.args)
	);
	// Open or closed, per node, saved with the session (appState.nodeDetailsOpen). Wired
	// metric rows stay rendered when closed so edges keep a real anchor.
	const metricsOpen = $derived(appState.nodeDetailsOpen?.[node.id] ?? !showsSummary);
	function toggleMetrics() {
		appState.nodeDetailsOpen = { ...(appState.nodeDetailsOpen ?? {}), [node.id]: !metricsOpen };
	}
	const metricsTitle = $derived(showsSummary ? 'Details' : 'Metrics');
	const visibleMetricColumns = $derived(
		metricsOpen ? metricColumns : metricColumns.filter((c) => wiredOutPorts?.[c.port] === true)
	);

	// Per-series labels for the metric breakdown. Metric columns carry one value
	// per y input, in yIN order (the engine contract), so labels follow yIN.
	const yInputIds = $derived(normalizeYInputs(tp?.args?.yIN));
	const seriesLabels = $derived(
		yInputIds.map((id, i) => {
			const c = getColumnById(id);
			return c ? namer(c) : `y${i + 1}`;
		})
	);

	// One metric value, by the app's shared rule (utils/formatNumber.js): a p-value metric
	// (named by its output key, e.g. `pvalue`, `stat_peak_pvalue`) to 3 significant figures
	// and never "0"; anything else to 4, with integers whole.
	function formatMetricValue(v, key) {
		if (typeof v !== 'number' || !Number.isFinite(v)) return '–';
		return formatCellNumber(v, { label: key });
	}

	// A phase reported as clock time of day reads as a clock does, beside the decimal hours
	// the port carries: "16:38 (16.63 h)".
	const isClockRow = (key) => metricIsClockTime(tp?.name, key, tp?.args);
	function formatRowValue(key, v) {
		return isClockRow(key) && Number.isFinite(v) ? formatClockHours(v) : formatMetricValue(v, key);
	}

	/** Inline summary next to the metric name: value, `a · b`, or `×N`. */
	function metricSummary(key, values) {
		if (!values.length) return '–';
		if (values.length === 1) return formatRowValue(key, values[0]);
		if (values.length === 2) {
			// Two clock times: HH:MM only, so the pair still fits the row (the tooltip and the
			// per-series rows give the decimal hours).
			const short = (v) =>
				isClockRow(key) && Number.isFinite(v) ? clockHHMM(v) : formatMetricValue(v, key);
			return values.map(short).join(' · ');
		}
		return `×${values.length}`;
	}

	/** The row's hover text: every value, or why the row has none under these settings. */
	function metricValueTitle(key, values) {
		const anyValue = values.some((v) => typeof v === 'number' && Number.isFinite(v));
		const reason = anyValue ? null : metricEmptyReason(tp?.name, key, tp?.args);
		return reason ? `No value: ${reason}` : values.map((v) => formatRowValue(key, v)).join(', ');
	}

	// One line per reason for the dashes among the rows shown (e.g. a free-period cosinor has
	// no p-value), under the metric rows. Not when no metric has any value (nothing wired, text
	// columns wired, an empty record): a setting is not why, and the node's own warning at the
	// top of the card says what is. A notice that leaves the values standing (a daylight-saving
	// note, say) keeps the line. (UX review 2026-12-18, D4.)
	const anyMetricValue = $derived(
		visibleMetricColumns.some(({ col }) =>
			(typeof col?.getData === 'function' ? (col.getData() ?? []) : []).some(
				(v) => typeof v === 'number' && Number.isFinite(v)
			)
		)
	);
	const emptyNotes = $derived(
		!anyMetricValue
			? []
			: metricEmptyNotes(
					tp?.name,
					visibleMetricColumns.map((c) => c.key),
					tp?.args
				)
	);

	/** Breakdown row label: the series name when counts line up, else an index. */
	function breakdownLabel(values, i) {
		return values.length === seriesLabels.length ? seriesLabels[i] : `#${i + 1}`;
	}

	/** Default stored-value name for one metric cell, e.g. "peak_period_temp". */
	function tagDefaultName(key, values, i) {
		const base = key.replace(/^stat_/, '');
		const label = values.length === seriesLabels.length ? seriesLabels[i] : '';
		return label ? `${base}_${label}` : base;
	}

	// Bundle output ports (e.g. a Column Set's `set` port): declared on the
	// nodeSpec with a non-`column` artifact kind. They carry a set of columns down
	// one wire, so they render as a single labelled output dot with no data column
	// or preview.
	const bundleOutputs = $derived(
		(node.ports?.outputs ?? []).filter((p) => p.artifactKind && p.artifactKind !== 'column')
	);

	// Per-output-column row expansion (ephemeral UI state, keyed by colId).
	let rowExpanded = $state({});

	// Output-column rename: one renameColumn operation on commit (Enter or blur), so it is an
	// undo step and counts as an unsaved change; nothing is written while typing. An empty field
	// restores the auto name. Typing the output's display label back (or committing it
	// unchanged) restores the seeded auto name instead of storing the label as a typed name, so
	// the label keeps following its inputs ("Cosinor fit: A1" becomes "Cosinor fit: B1" when A1
	// is renamed). Any other text is the user's name and wins (columnLabels.renameTarget).
	function renameOutput(col, next) {
		commitColumnRename(col, next, namer);
	}

	function toggleRowExpanded(colId, e) {
		e.stopPropagation();
		rowExpanded[colId] = !rowExpanded[colId];
	}

	// --- Port-position publishing ---
	let cardEl = $state();
	const inPortEls = $state({});
	const rowPortEls = $state({});
	const bundlePortEls = $state({});

	// Each port's centre in node-local px, measured in the page's batched layout-read pass
	// (utils/layoutReads.js): the card once, then every port, then the writes. It used to
	// measure the card again for every port, after a tick of its own per node, so a session
	// load laid the page out once per port (9,314 times in one load of exemplar 37, P13).
	const portReader = {};
	function measurePorts() {
		if (!node) return;
		let cardTop = 0;
		let scale = 1;
		if (cardEl?.isConnected) {
			const cardR = cardEl.getBoundingClientRect();
			const cardH = cardEl.offsetHeight || cardR.height;
			cardTop = cardR.top;
			scale = (cardR.height && cardH ? cardR.height / cardH : 1) || 1;
		}
		const at = (el) => {
			countOp('layoutReads');
			if (!cardEl?.isConnected) return 0;
			const r = el.getBoundingClientRect();
			return (r.top + r.height / 2 - cardTop) / scale;
		};
		const ys = [];
		for (let i = 0; i < inputPorts.length; i++) {
			const name = inputPorts[i].name;
			const el = inPortEls[name];
			ys.push([name, el ? at(el) : nodeRowCentreY(i)]);
		}
		for (let i = 0; i < outputColumns.length; i++) {
			const { colId, port } = outputColumns[i];
			const el = rowPortEls[colId];
			ys.push([port, el ? at(el) : nodeRowCentreY(i)]);
		}
		for (let i = 0; i < bundleOutputs.length; i++) {
			const name = bundleOutputs[i].name;
			const el = bundlePortEls[name];
			ys.push([name, el ? at(el) : nodeRowCentreY(outputColumns.length + i)]);
		}
		const id = node.id;
		return () => {
			for (const [name, y] of ys) setGroupPortY(id, name, y);
		};
	}
	const publishSoon = () => readLayoutSoon(portReader, measurePorts);

	// What moves the ports, as one value: the effect re-publishes when it changes, not when
	// the derived lists are merely rebuilt with the same content.
	const portLayoutKey = $derived(
		[
			node?.id,
			inputPorts.map((p) => p.name).join(','),
			outputColumns
				.map((c) => `${c.colId}:${c.port}:${rowExpanded[c.colId] ? 'e' : 'c'}`)
				.join(','),
			bundleOutputs.map((b) => b.name).join(','),
			metricsOpen,
			visibleMetricColumns.length,
			showsSummary
		].join('|')
	);
	$effect(() => {
		void portLayoutKey;
		publishSoon();
	});
	// Anything else that resizes the card (a name wrapping to two lines, a result arriving)
	// moves the ports below it.
	$effect(() => {
		if (!cardEl || typeof ResizeObserver === 'undefined') return;
		const ro = new ResizeObserver(publishSoon);
		ro.observe(cardEl);
		return () => ro.disconnect();
	});

	onDestroy(() => {
		cancelLayoutRead(portReader);
		if (node) clearGroupPortPositions(node.id);
	});

	// The result sentence changes height as results arrive (one line, then three): the rows
	// below it move, so their port positions are published again.
	function watchHeight(el) {
		if (typeof ResizeObserver === 'undefined') return;
		const ro = new ResizeObserver(publishSoon);
		ro.observe(el);
		return () => ro.disconnect();
	}

	// Read-only type icon: the shared column-type map (same as GroupNode and TypeSelector).
	const typeMeta = columnTypeMeta;

	// --- Wire events (match WorkflowNode/GroupNode semantics) ---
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
	function onPortContextMenu(e) {
		e.preventDefault();
		e.stopPropagation();
	}

	function stopPointer(e) {
		e.stopPropagation();
	}

	const NO_DRAG_SELECTOR = 'button, input, textarea, .port-dot, .editable-input';

	function onCardMouseDown(e) {
		if (e.button !== 0) return;
		if (e.target?.closest?.(NO_DRAG_SELECTOR)) return;
		// Stop the pointerdown reaching the canvas root (pan) or double-firing the wrapper; the
		// explicit dispatch is the single drag-start path.
		e.stopPropagation();
		dispatch('cardmousedown', e);
	}
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div
	bind:this={cardEl}
	class="tp-card"
	class:selected
	class:expanded
	style="{NODE_ROW_CSS_VARS}{width != null ? ` width:${width}px;` : ''}"
	onpointerdown={onCardMouseDown}
	role="group"
	aria-roledescription="node"
	tabindex="0"
	aria-label={getNodeName(node)}
	aria-describedby={NODE_KEYS_HELP_ID}
>
	<div class="tp-header">
		{#if hasWarning}
			<span
				class="node-warning-badge"
				role="img"
				aria-label={`Warning: ${warningText}`}
				{@attach tooltip(warningText)}>⚠</span
			>
		{/if}
		<!-- Note button sits on the LEFT with the warning (status indicators), so it
		     doesn't shift when the collapse/delete buttons reveal on the right. Shown
		     when a note exists, or on hover/selection. -->
		<div class="note-slot" class:has-note={hasNote} class:sel={selected} role="presentation">
			<NodeNoteButton nodeId={node.id} />
		</div>
		<!-- No stopPropagation here: the header is the natural drag handle, and
		     onCardMouseDown's NO_DRAG_SELECTOR already excludes the buttons and the
		     rename input. Dragging is lazy-captured past 3px, so a plain click still
		     reaches Editable and renames. -->
		<div class="tp-title" role="presentation">
			<Editable
				value={getNodeName(node)}
				placeholder="Process"
				ariaLabel="Rename analysis"
				title="Double-click to rename"
				onCommit={(v) => setNodeName(node, v, { commit: true })}
			/>
		</div>
		<!-- Note · collapse · delete live in the shared action cluster pinned to the
		     header's top-right by WorkflowEditor (NodeActions), not per-node. -->
	</div>

	{#if node.sublabel}
		<div class="tp-sublabel">{node.sublabel}</div>
	{/if}

	<!-- Contained (ROB-12): a body that throws while rendering (an output column it cannot
	     preview, a port it cannot lay out) shows why in this card, under a header that can
	     still be renamed, moved and deleted, instead of unmounting the whole canvas. -->
	<ErrorBoundary
		context={`drawing the "${getNodeName(node)}" node`}
		title="This node couldn't be drawn."
	>
		{#if showsSummary}
			<div {@attach watchHeight}>
				<ResultSummary {node} hasWarnings={hasWarning} />
			</div>
		{/if}
		{#if hasWarning}
			<!-- The node's own warnings, in words at the top of the card: the badge alone hid the
			     real reason for a card full of dashes (UX review 2026-12-18, D4). -->
			<ul class="tp-warnings" role="status">
				{#each warnings as w, wi (wi)}
					<li>{w}</li>
				{/each}
			</ul>
		{/if}
		<div class="tp-body">
			<div class="tp-inputs" role="presentation">
				{#each inputPorts as port, i (port.name)}
					{@const desc = describeIn(port)}
					{@const descId = `${uid}-in-${i}`}
					<div class="in-row">
						<button
							type="button"
							class="port-dot dot-input inline-port in-port"
							bind:this={inPortEls[port.name]}
							data-node-id={node.id}
							data-port-name={port.name}
							data-port-dir="in"
							{@attach tooltip(
								portTooltip(port, 'in', { label: portLabel(port), description: desc })
							)}
							onpointerdown={(e) => e.stopPropagation()}
							onmousedown={(e) => disconnectInput(e, port.name)}
							onmouseup={(e) => endAtInput(e, port.name)}
							oncontextmenu={(e) => openInputPicker(e, port.name)}
							aria-label={portAriaLabel(getNodeName(node), port, 'in', { label: portLabel(port) })}
							aria-describedby={describedBy(descId, desc)}
						></button>
						{#if desc}<span id={descId} hidden>{desc}</span>{/if}
						<span class="in-label">{portLabel(port)}{port.dynamic ? '*' : ''}</span>
					</div>
				{/each}
			</div>

			<div
				class="tp-outputs"
				onwheel={(e) => {
					if (!e.ctrlKey && !e.metaKey) e.stopPropagation();
				}}
				role="presentation"
			>
				{#each seriesColumns as { key, colId, col, port, shown } (colId)}
					{@const meta = typeMeta(col)}
					{@const desc = describeOut({ name: port }, key)}
					{@const descId = `${uid}-out-${colId}`}
					{@const isOpen = rowExpanded[colId] === true}
					<div class="out-row" class:expanded={isOpen}>
						<div class="row-strip">
							<button
								type="button"
								class="row-chev hit-target"
								aria-expanded={isOpen}
								title={isOpen ? 'Hide preview' : 'Show preview'}
								onmousedown={stopPointer}
								onclick={(e) => toggleRowExpanded(colId, e)}
							>
								<Icon name={isOpen ? 'caret-down' : 'caret-right'} width={12} height={12} />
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
								<Editable
									value={shown}
									placeholder="column"
									ariaLabel="Rename output column"
									title="Double-click to rename"
									onCommit={(v) => renameOutput(col, v)}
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
								class:splice-target={spliceTargetPort === port}
								bind:this={rowPortEls[colId]}
								data-node-id={node.id}
								data-port-name={port}
								data-port-dir="out"
								onpointerdown={(e) => e.stopPropagation()}
								onmousedown={(e) => startFromOutput(e, port)}
								onmouseup={(e) => endAtOutput(e, port)}
								oncontextmenu={onPortContextMenu}
								onclick={(e) => e.stopPropagation()}
								{@attach tooltip(
									portTooltip({ name: port }, 'out', { label: shown, description: desc })
								)}
								aria-label={portAriaLabel(getNodeName(node), { name: port }, 'out', {
									label: shown
								})}
								aria-describedby={describedBy(descId, desc)}
							></button>
							{#if desc}<span id={descId} hidden>{desc}</span>{/if}
						</div>
						{#if isOpen}
							<div class="row-body" onmousedown={stopPointer} role="presentation">
								<MiniDataTable column={col} maxRows={5} />
							</div>
						{/if}
					</div>
				{/each}
				{#if metricColumns.length > 0}
					<div class="metrics-section">
						<button
							type="button"
							class="metrics-header"
							aria-expanded={metricsOpen}
							title={metricsOpen
								? `Hide the ${metricsTitle.toLowerCase()}`
								: `Show the ${metricsTitle.toLowerCase()}`}
							onmousedown={stopPointer}
							onclick={(e) => {
								e.stopPropagation();
								toggleMetrics();
							}}
						>
							<Icon name={metricsOpen ? 'caret-down' : 'caret-right'} width={11} height={11} />
							<span class="metrics-title">{metricsTitle} ({metricColumns.length})</span>
							<span class="metrics-rule"></span>
						</button>
						{#each visibleMetricColumns as { key, colId, col, port, shown } (colId)}
							{@const values = typeof col?.getData === 'function' ? (col.getData() ?? []) : []}
							{@const isOpen = rowExpanded[colId] === true}
							{@const desc = describeOut({ name: port, metric: true }, key)}
							{@const descId = `${uid}-out-${colId}`}
							{@const glossId = glossaryIdForMetric(tp?.name, key, tp?.args)}
							<div class="out-row metric-row" class:expanded={isOpen}>
								<div class="row-strip metric-strip">
									<button
										type="button"
										class="row-chev hit-target"
										aria-expanded={isOpen}
										title={isOpen ? 'Hide the values' : 'Show the values'}
										onmousedown={stopPointer}
										onclick={(e) => toggleRowExpanded(colId, e)}
									>
										<Icon name={isOpen ? 'caret-down' : 'caret-right'} width={12} height={12} />
									</button>
									{#if glossId}
										<!-- A metric with a plain definition (U35): its "?" takes the "#" glyph's
										     place, so the name keeps its full width. -->
										<span class="metric-glyph"><GlossaryTerm id={glossId} icon /></span>
									{:else}
										<span class="metric-glyph" title={metricGlyphTitle(desc)}>#</span>
									{/if}
									<div
										class="row-name"
										onpointerdown={stopPointer}
										onmousedown={stopPointer}
										role="presentation"
									>
										<Editable
											value={shown}
											placeholder="metric"
											ariaLabel="Rename metric column"
											title="Double-click to rename"
											onCommit={(v) => renameOutput(col, v)}
											display={metricName}
										/>
									</div>
									{#if values.length === 1 && isClockRow(key) && clockHHMM(values[0])}
										<!-- One clock time reads as a clock does, once (U35): the decimal hours the
										     port carries are in the hover text, "16:38 (16.63 h)", and the
										     row's breakdown. -->
										<span class="metric-value" title={metricValueTitle(key, values)}>
											{clockHHMM(values[0])}
										</span>
									{:else}
										<span class="metric-value" title={metricValueTitle(key, values)}>
											{metricSummary(key, values)}
										</span>
									{/if}
									<button
										type="button"
										class="port-dot dot-output inline-port row-port metric-port"
										class:splice-target={spliceTargetPort === port}
										bind:this={rowPortEls[colId]}
										data-node-id={node.id}
										data-port-name={port}
										data-port-dir="out"
										onpointerdown={(e) => e.stopPropagation()}
										onmousedown={(e) => startFromOutput(e, port)}
										onmouseup={(e) => endAtOutput(e, port)}
										oncontextmenu={onPortContextMenu}
										onclick={(e) => e.stopPropagation()}
										{@attach tooltip(
											portTooltip({ name: port, metric: true }, 'out', {
												label: shown,
												description: desc
											})
										)}
										aria-label={portAriaLabel(
											getNodeName(node),
											{ name: port, metric: true },
											'out',
											{
												label: shown,
												description: desc
											}
										)}
										aria-describedby={describedBy(descId, desc)}
									></button>
									{#if desc}<span id={descId} hidden>{desc}</span>{/if}
								</div>
								{#if isOpen}
									<div
										class="row-body metric-breakdown"
										onmousedown={stopPointer}
										role="presentation"
									>
										{#each values as v, i (i)}
											{@const byY = values.length === seriesLabels.length}
											<div class="metric-bd-row">
												<span class="bd-label">{breakdownLabel(values, i)}</span>
												<span class="bd-value">{formatRowValue(key, v)}</span>
												<MetricTagButton
													{tp}
													outKey={key}
													defaultName={tagDefaultName(key, values, i)}
													yId={byY ? yInputIds[i] : null}
													index={byY ? null : i}
													source={node.label}
												/>
											</div>
										{/each}
										{#if values.length === 0}
											<div class="metric-bd-row bd-empty">no values yet</div>
										{/if}
									</div>
								{/if}
							</div>
						{/each}
						{#if metricsOpen}
							{#each emptyNotes as note, ni (ni)}
								<div class="metrics-note">{note}</div>
							{/each}
						{/if}
						{#if !metricsOpen && visibleMetricColumns.length > 0 && visibleMetricColumns.length < metricColumns.length}
							<div class="metrics-collapsed-hint">
								{metricColumns.length - visibleMetricColumns.length} hidden
							</div>
						{/if}
					</div>
				{/if}
				{#each bundleOutputs as bport, i (bport.name)}
					{@const desc = describeOut(bport, bport.name)}
					{@const descId = `${uid}-bundle-${i}`}
					<div class="out-row bundle-row">
						<div class="row-strip">
							<span class="bundle-label" title="Column set output; connects to a many-in port">
								<Icon name="column-set" width={13} height={13} />
								<span>{bport.display ?? bport.name}</span>
							</span>
							<button
								type="button"
								class="port-dot dot-output inline-port row-port"
								class:splice-target={spliceTargetPort === bport.name}
								bind:this={bundlePortEls[bport.name]}
								data-node-id={node.id}
								data-port-name={bport.name}
								data-port-dir="out"
								onpointerdown={(e) => e.stopPropagation()}
								onmousedown={(e) => startFromOutput(e, bport.name)}
								onmouseup={(e) => endAtOutput(e, bport.name)}
								oncontextmenu={onPortContextMenu}
								onclick={(e) => e.stopPropagation()}
								{@attach tooltip(
									portTooltip(bport, 'out', {
										label: `${bport.display ?? bport.name} (column set)`,
										description: desc
									})
								)}
								aria-label={`${getNodeName(node)}: column set output port ${bport.display ?? bport.name}, connects to a many-in input port`}
								aria-describedby={describedBy(descId, desc)}
							></button>
							{#if desc}<span id={descId} hidden>{desc}</span>{/if}
						</div>
					</div>
				{/each}
				{#if outputColumns.length === 0 && bundleOutputs.length === 0}
					<!-- A process a column owns (a Table plot cell edit adds one) has no output
					     column of its own: it changes that column, which its consumers keep reading. -->
					{#if node.processObj?.parentCol}
						<div class="empty-hint">Changes its input column in place.</div>
					{:else}
						<div class="empty-hint">No output columns yet.</div>
					{/if}
				{/if}
			</div>
		</div>
	</ErrorBoundary>

	<!-- A metric name whose unit, when it wraps, moves to the second line whole (portLabels.js
	     splitTrailingUnit): "C1 period" over "(x units)", never "C1 period (x" over "units)". -->
	{#snippet metricName(text)}
		{@const parts = splitTrailingUnit(text)}
		{#if parts}{parts.head}<span class="metric-unit">{parts.unit}</span>{:else}{text}{/if}
	{/snippet}

	<!-- Below the rows, so the port rows (and the wires anchored on them) do not move. -->
	{#if unknownText}
		<p class="tp-unknown" role="note">{unknownText}</p>
	{/if}
</div>

<style>
	.tp-card {
		position: relative;
		width: 230px;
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
	.tp-card:hover {
		border-color: rgba(0, 0, 0, 0.35);
		box-shadow: var(--shadow-1);
	}
	.tp-card.selected {
		border-color: var(--color-accent);
		box-shadow: var(--shadow-1), var(--shadow-focus-soft);
	}
	.tp-card.expanded {
		border-bottom-left-radius: 0;
		border-bottom-right-radius: 0;
		border-bottom-color: transparent;
	}

	.tp-unknown {
		margin: 0;
		padding: var(--space-2) var(--space-3);
		border-top: 1px solid var(--color-warning);
		border-radius: 0 0 var(--radius-md) var(--radius-md);
		background: var(--color-warning-bg);
		color: var(--color-warning-text);
		font-size: var(--font-xs);
		line-height: 1.35;
		white-space: normal;
	}

	.tp-header {
		display: flex;
		align-items: center;
		gap: 4px;
		padding: 0 8px;
		/* While the editor's action cluster (NodeActions) overlays this header's right end,
		   it sets --node-actions-reserve on the node wrapper: the title then ellipsizes a
		   fixed gap before the icons rather than running under them. */
		padding-right: max(8px, var(--node-actions-reserve, 0px));
		height: var(--node-header-h);
		background: var(--color-lightness-97);
		border-bottom: 1px solid var(--color-lightness-90);
		border-radius: 6px 6px 0 0;
		font-weight: 600;
		color: var(--color-lightness-25);
		box-sizing: border-box;
		position: relative;
	}
	.tp-title {
		flex: 1;
		min-width: 0;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	/* Yellow caution triangle shown next to the label when the analysis has
	   warnings (e.g. non-normal data under a parametric test). */
	.node-warning-badge {
		flex-shrink: 0;
		font-size: var(--font-md);
		line-height: 1;
		color: #e0a800;
		cursor: help;
		user-select: none;
	}
	/* Left-side note button, always visible so the label never shifts. It reads as
	   a faint note icon until a note exists (then NodeNoteButton turns it green). */
	.note-slot {
		flex-shrink: 0;
		display: flex;
	}
	.tp-sublabel {
		font-size: var(--font-2xs);
		color: #555;
		background-color: rgba(0, 0, 0, 0.04);
		border-radius: var(--radius-xs);
		padding: 1px 4px;
		margin: 4px 8px 0;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.tp-body {
		display: grid;
		/* minmax(0, 1fr): without the 0, the outputs column's implicit
		   min-width:auto lets wide row content (e.g. a long tag chip in a metric
		   breakdown) blow the column out past the fixed-width card instead of
		   shrinking/ellipsizing. */
		grid-template-columns: minmax(44px, auto) minmax(0, 1fr);
		align-items: start;
		/* No top padding: the first row starts right under the header, where nodeRows.js
		   puts it (the wire anchor before the first DOM measurement lands). */
		padding: 0 0 2px;
	}

	.tp-inputs {
		display: flex;
		flex-direction: column;
		border-right: 1px solid rgba(0, 0, 0, 0.06);
	}
	.in-row {
		position: relative;
		display: flex;
		align-items: center;
		gap: 4px;
		height: var(--node-row-h);
		padding-left: 4px;
	}
	.in-label {
		font-size: var(--font-xs);
		color: var(--color-lightness-40);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		margin-left: var(--space-4);
	}
	/* Centred on the card's outer edge, where WorkflowEditor ends the wires. */
	.in-port {
		position: absolute;
		left: calc(-1 * (var(--node-card-border) + var(--port-dot) / 2));
		top: 50%;
		transform: translateY(-50%);
	}

	.tp-outputs {
		position: relative;
		display: flex;
		flex-direction: column;
	}
	/* The rule between rows is an inset shadow, not a border, so it takes no height: rows
	   stay exactly NODE_ROW_H apart, level with the input rows beside them. */
	.out-row {
		position: relative;
		box-shadow: inset 0 -1px 0 rgba(0, 0, 0, 0.04);
	}
	.out-row:last-child {
		box-shadow: none;
	}
	.row-strip {
		position: relative;
		display: grid;
		grid-template-columns: 14px 16px minmax(0, 1fr);
		align-items: center;
		gap: 4px;
		height: var(--node-row-h);
		padding: 0 0 0 4px;
		font-size: var(--font-xs);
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
		padding-right: 14px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-weight: 500;
		color: rgba(0, 0, 0, 0.8);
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
		padding: 4px 8px 6px 18px;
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
	.inline-port.splice-target {
		background: var(--color-accent);
		border-color: var(--color-accent);
		box-shadow: var(--shadow-focus);
	}
	.row-port {
		position: absolute;
		right: calc(-1 * (var(--node-card-border) + var(--port-dot) / 2));
		top: 50%;
		transform: translateY(-50%);
	}
	.empty-hint {
		padding: 6px 8px;
		font-size: var(--font-xs);
		color: rgba(0, 0, 0, 0.55);
		text-align: center;
	}

	/* --- Metrics section (scalar-metric output ports) --- */
	.metrics-section {
		display: flex;
		flex-direction: column;
		border-top: 1px solid rgba(0, 0, 0, 0.06);
	}
	.metrics-header {
		display: flex;
		align-items: center;
		gap: 4px;
		height: 18px;
		padding: 0 8px 0 4px;
		border: 0;
		background: transparent;
		cursor: pointer;
		color: var(--color-text-muted);
	}
	.metrics-header:hover {
		color: var(--color-lightness-25);
	}
	.metrics-title {
		font-size: var(--font-2xs);
		font-weight: 600;
		letter-spacing: 0.02em;
		white-space: nowrap;
	}
	.metrics-rule {
		flex: 1;
		border-top: 1px solid rgba(0, 0, 0, 0.06);
	}
	/* Metric rows are denser: no TypeSelector (metrics are always numbers), a
	   right-aligned live value instead. */
	.metric-strip {
		grid-template-columns: 14px 12px minmax(0, 1fr) auto;
		padding-right: 12px;
	}

	/* The strip's own right padding already clears the port dot, so the series
	   rows' 14px name padding would only steal width from the metric name. */
	.metric-strip .row-name {
		padding-right: 0;
	}
	/* A long metric name ("Peak period (x units)", "Acrophase CI high (x units)") wraps onto a
	   second line inside the 24 px row instead of being cut after a dozen characters: two lines
	   at an 11 px line height fit the row with the glyphs' descenders inside the span. Past two lines it ellipsizes, and the full
	   name is in the hover title (Editable measures the clamp). */
	.metric-strip .row-name :global(.editable-span) {
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		white-space: normal;
		overflow-wrap: anywhere;
		line-height: 11px;
		font-size: var(--font-2xs);
		min-height: 0;
	}
	.metric-unit {
		white-space: nowrap;
	}
	.metric-glyph {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		font-size: var(--font-2xs);
		font-weight: 700;
		color: rgba(0, 0, 0, 0.55);
		user-select: none;
	}
	.metric-value {
		font-family: var(--font-mono, ui-monospace, SF Mono, monospace);
		font-size: var(--font-2xs);
		color: var(--color-lightness-35);
		white-space: nowrap;
		text-align: right;
	}
	/* Metric port dot: a "target" (ring + centre point) so wireable metrics read
	   differently from series dots while acting identically. */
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
	.metric-breakdown {
		display: flex;
		flex-direction: column;
		gap: 1px;
		font-size: var(--font-2xs);
	}
	/* Shrink priority when the row is tight: label ellipsizes first, then the
	   tag chip (down to a clickable stub); the VALUE never shrinks. overflow:
	   hidden is the last-resort clip so nothing escapes the card. */
	.metric-bd-row {
		display: flex;
		align-items: center;
		gap: 6px;
		min-height: 16px;
		overflow: hidden;
	}
	.bd-label {
		flex: 1 1 auto;
		min-width: 20px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		color: var(--color-lightness-40);
	}
	.bd-value {
		flex-shrink: 0;
		font-family: var(--font-mono, ui-monospace, SF Mono, monospace);
		color: var(--color-lightness-25);
		white-space: nowrap;
	}
	.bd-empty {
		font-style: italic;
		color: var(--color-text-muted);
	}
	.metrics-collapsed-hint {
		padding: 0 8px 4px 22px;
		font-size: var(--font-2xs);
		color: var(--color-text-muted);
	}
	/* Why some rows show a dash (core/metricDisplay.js). Wraps inside the card. */
	.tp-warnings {
		margin: 0;
		padding: var(--space-3) var(--space-4) var(--space-3) var(--space-5);
		list-style: none;
		font-size: var(--font-xs);
		line-height: 1.35;
		color: var(--color-warning-text);
		background: var(--color-warning-bg);
		border-bottom: 1px solid var(--color-warning);
		white-space: normal;
		overflow-wrap: anywhere;
	}
	.tp-warnings li + li {
		margin-top: var(--space-2);
	}

	.metrics-note {
		padding: 2px 8px 4px 22px;
		font-size: var(--font-2xs);
		line-height: 1.3;
		color: var(--color-text-muted);
		white-space: normal;
		overflow-wrap: anywhere;
	}

	/* Bundle output row (Column Set `set` port): a labelled output dot, no data
	   column / type / preview. */
	.bundle-label {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		flex: 1 1 auto;
		padding-left: 4px;
		font-size: var(--font-xs);
		font-weight: 600;
		color: var(--color-accent-text);
	}
</style>
