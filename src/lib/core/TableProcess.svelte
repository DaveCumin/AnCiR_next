<script module>
	import { appState, appConsts, pushObj, core } from '$lib/core/core.svelte.js';
	import { removeColumnFromPlots, detachColumnSetFromPlot } from '$lib/core/Plot.svelte';
	import { Column, removeColumn } from '$lib/core/Column.svelte';
	import { setSelection } from '$lib/tableProcesses/columnSet.js';
	import { reportUnknownNode } from '$lib/core/unknownNode.js';
	import { memoForget } from '$lib/core/computeMemo.js';
	import { computeHostMounted } from '$lib/core/computeOwners.svelte.js';
	import { recordGraphMutation } from '$lib/core/operations.js';
	import { loadKeepingUnknown } from '$lib/core/unknownFields.js';
	import { parkOutputTwins } from '$lib/core/outputTwins.js';
	let _tableprocessidCounter = 0;

	// Only for a store that has just been emptied (the headless engine's fresh session,
	// mcp/src/engine/session.js): ids then restart at 0 so the same build gives the same ids.
	// Never call it while any table process is still live: it would hand out a held id again.
	export function resetTableProcessIdCounter() {
		_tableprocessidCounter = 0;
	}

	// --- Live Column Set → table-process inputs --------------------------------
	// A Column Set wired to a table-process many-in port (e.g. Split's yIN) is
	// recorded in `tp.args.setRefs = { [port]: [columnSetId] }` (parallel to the
	// port's id array). These helpers materialise the sets' selected columns INTO
	// that id array and keep them in sync — so the node's compute, its column
	// picker, AND its output-column reconcile all see real columns, while the
	// canvas shows a single bundle wire. Ownership is by candidate membership, so
	// user-added (non-candidate) ids on the same port are preserved.

	/** Materialise every Column Set wired to a table-process into its ports. */
	export function syncTPSets(tp) {
		const setRefs = tp?.args?.setRefs;
		if (!setRefs) return;
		for (const port of Object.keys(setRefs)) {
			const { candidates, selected } = setSelection(setRefs[port]);
			const cur = Array.isArray(tp.args[port]) ? tp.args[port] : [];
			// Keep user ids (not owned by any wired set), then append the selection.
			const next = cur.filter((id) => typeof id === 'number' && id >= 0 && !candidates.has(id));
			for (const id of selected) if (!next.includes(id)) next.push(id);
			if (next.length !== cur.length || next.some((id, i) => id !== cur[i])) tp.args[port] = next;
		}
	}

	/** Reconcile every table-process that has a Column Set wired in. Idempotent. */
	export function reconcileAllTPSets() {
		for (const tp of core.tableProcesses ?? []) {
			const refs = tp.args?.setRefs;
			if (refs && Object.values(refs).some((a) => (a ?? []).length > 0)) syncTPSets(tp);
		}
	}

	/**
	 * Detach a Column Set from a table-process: strip the columns it materialised
	 * (its candidate columns as the ownership domain) from every many-in port and
	 * drop it from setRefs. `fallbackCandidates` covers the already-deleted case.
	 */
	export function detachColumnSetFromTP(tp, colsetId, fallbackCandidates = []) {
		const refs = tp?.args?.setRefs;
		if (!refs) return;
		const set = (core.tableProcesses ?? []).find((t) => t.id === colsetId);
		const cands = new Set(
			(set?.args?.colsIN ?? fallbackCandidates).filter((id) => typeof id === 'number' && id >= 0)
		);
		for (const port of Object.keys(refs)) {
			if (!(refs[port] ?? []).includes(colsetId)) continue;
			refs[port] = refs[port].filter((id) => id !== colsetId);
			if (Array.isArray(tp.args[port]))
				tp.args[port] = tp.args[port].filter((id) => !cands.has(id));
		}
	}

	function doDeleteTableProcess(p) {
		appState.AYStext = `Are you sure you want to delete process ${p.name}? This will also delete any output columns created by this process.`;
		appState.AYScallback = function handleAYS(option) {
			if (option === 'Yes') {
				deleteTableProcess(p);
			}
		};
		appState.showAYSModal = true;
	}

	/**
	 * Sweep a single TP's args[*IN] entries, dropping any reference to colID.
	 * Records every touched (processId, argument) pair into `affected`.
	 */
	function _scrubTPInputRefs(tp, colID, affected) {
		Object.keys(tp.args).forEach((argKey) => {
			if (argKey.slice(-2) !== 'IN') return;
			if (Array.isArray(tp.args[argKey])) {
				const before = tp.args[argKey].length;
				tp.args[argKey] = tp.args[argKey].filter((id) => id !== colID);
				if (before !== tp.args[argKey].length) {
					affected.push({ processId: tp.id, processName: tp.name, argument: argKey });
				}
			} else if (tp.args[argKey] === colID) {
				tp.args[argKey] = -1;
				affected.push({ processId: tp.id, processName: tp.name, argument: argKey });
			}
		});
	}

	/**
	 * Delete a table process as ONE undoable step (review ROB-3 / UI-2). Every caller (the
	 * canvas Delete key, the node's delete button, the Data panel, the editor's own delete)
	 * comes through here, so a mistaken delete is always one Ctrl+Z away: the node returns
	 * with its id, args, output columns (same ids, same data) and every downstream reference.
	 */
	export function deleteTableProcess(tableProcess) {
		return recordGraphMutation(() => deleteTableProcessCascade(tableProcess));
	}

	/** The unrecorded cascade itself; the op layer runs it between graph captures. */
	export function deleteTableProcessCascade(tableProcess) {
		if (!tableProcess) {
			return { success: false, message: 'Invalid analysis provided' };
		}

		// Release the compute memo's cached payload. Tied to DELETION, not unmount:
		// a node unmounts on every view switch without being deleted, and surviving
		// that is the entire point of the memo.
		memoForget(tableProcess, 'tableprocess');

		const removedColumns = [];
		const affectedProcesses = [];

		// Step 1: Collect all output columns to remove
		const outputColumnIds = Object.keys(tableProcess.args.out)
			.map((outKey) => tableProcess.args.out[outKey])
			.filter((id) => id >= 0);

		// Step 2: Remove each output column and its dependencies
		outputColumnIds.forEach((colID) => {
			removedColumns.push(colID);

			// Step 2a: Remove from plots that display them
			removeColumnFromPlots(colID);

			// Step 2b: Remove input refs from every TP
			core.tableProcesses.forEach((tp) => _scrubTPInputRefs(tp, colID, affectedProcesses));

			// Step 2c: Drop from any Group that absorbed this column
			core.groups.forEach((g) => {
				if ((g.sourceColumnIds ?? []).includes(colID)) {
					g.sourceColumnIds = g.sourceColumnIds.filter((id) => id !== colID);
					if (Array.isArray(g.allColumnIds)) {
						g.allColumnIds = g.allColumnIds.filter((id) => id !== colID);
					}
				}
			});

			// Step 2d: Break refId dependency chain
			core.data
				.filter((col) => col.refId === colID)
				.forEach((depCol) => {
					depCol.refId = -1;
				});

			// Step 2e+f: Remove from internal column system and core.data
			removeColumn(colID);
			core.data = core.data.filter((c) => c.id !== colID);
		});

		// Step 3: Remove the TP itself from core.tableProcesses.
		core.tableProcesses = core.tableProcesses.filter((tp) => tp.id !== tableProcess.id);

		// Step 4: Clear refTPId on any TP that chained from this one
		core.tableProcesses.forEach((tp) => {
			if (tp.refTPId === tableProcess.id) tp.refTPId = null;
		});

		// Step 4.5: If this was a Column Set, detach it from every consumer it fed —
		// strip its materialised columns/series and drop it from their setRefs — so
		// nothing dangles (and, after a save/reload, it can't be re-bound to a
		// different node reusing this monotonic id). The node is already gone from
		// core.tableProcesses, so pass its candidate columns as the ownership
		// fallback.
		const deletedTpId = tableProcess.id;
		const deletedCandidates = Array.isArray(tableProcess.args?.colsIN)
			? tableProcess.args.colsIN
			: [];
		core.tableProcesses.forEach((tp) => {
			const refs = tp.args?.setRefs;
			if (refs && Object.values(refs).some((a) => (a ?? []).includes(deletedTpId)))
				detachColumnSetFromTP(tp, deletedTpId, deletedCandidates);
		});
		core.plots.forEach((plot) => {
			const refs = plot.setRefs ?? {};
			if (Object.values(refs).some((a) => (a ?? []).includes(deletedTpId)))
				detachColumnSetFromPlot(plot, deletedTpId, deletedCandidates);
		});

		// Drop any per-node note attached to this TP's canvas node.
		delete core.nodeNotes[`tableprocess_${tableProcess.id}`];

		return {
			success: true,
			processId: tableProcess.id,
			processName: tableProcess.name,
			removedOutputColumns: removedColumns.length,
			affectedInputReferences: affectedProcesses.length,
			affectedProcesses: affectedProcesses,
			message: `Analysis "${tableProcess.name}" safely removed. ${removedColumns.length} output column(s) deleted. ${affectedProcesses.length} other process(es) had input references cleaned up.`
		};
	}

	/** `{ key: -1 }` for every output key a node declares in its `out` default, else `{}`. */
	function declaredOutKeys(entry) {
		const declared = entry?.defaults?.get?.('out');
		if (!declared || typeof declared !== 'object') return {};
		return Object.fromEntries(Object.keys(declared).map((k) => [k, -1]));
	}

	export class TableProcess {
		id; //Unique Id
		name = '';
		displayName = $state('');
		args = $state({});
		refTPId = $state(null);
		// Caution messages published by the TP's editor (e.g. GroupComparison's
		// normality/variance warnings). Surfaced on the node as a yellow triangle
		// (expanded) / yellow border (collapsed). Declared as $state so updates are
		// reactive even though the property is assigned after construction.
		warnings = $state([]);

		// eslint-disable-next-line no-unused-vars -- positional: every caller passes (data, null, id), so the slot must stay
		constructor({ ...dataIN }, _parent = null, id = null) {
			if (id === null) {
				this.id = id ?? _tableprocessidCounter;
				_tableprocessidCounter++;
			} else {
				this.id = id;
				_tableprocessidCounter = Math.max(id + 1, _tableprocessidCounter + 1);
			}

			this.name = dataIN.name;
			this.refTPId = dataIN.refTPId ?? null;

			// Honor a persisted/user-edited displayName when present; otherwise fall
			// back to the default from tableProcessMap.
			const tableProcessInfo = appConsts.tableProcessMap.get(this.name);
			this.displayName = dataIN.displayName || tableProcessInfo?.displayName || this.name;

			// A caller may pass only the parameters it cares about (an agent, a script, a test):
			// with no `out`, take the output keys the node declares in its defaults (each minted
			// below), else an empty map that the node's own reconcile fills in. Missing `args`
			// altogether still throws: a saved node without args is corrupt, and a session load
			// relies on that throw to roll back (importJson.safeLoad.test.js). The mutation API
			// already defaults `args` to {}.
			const argsIN = dataIN.args;
			// Saved args brought to the node's current form (legacy option names), before the
			// node reads them: the node's own hook (definition.normaliseArgs), when it has one.
			// A node may hand back saved outputs that duplicate ones it keeps, to be folded into
			// them once the whole session (plots included) has loaded (core/outputTwins.js).
			const twins = tableProcessInfo?.definition?.normaliseArgs?.(argsIN, {
				chained: this.refTPId != null
			});
			if (Array.isArray(twins) && twins.length) parkOutputTwins(this, twins);
			if (!argsIN.out || typeof argsIN.out !== 'object') {
				argsIN.out = declaredOutKeys(tableProcessInfo);
			}

			//If there is a column out ref set (i.e. reading from JSON)
			if (argsIN.out[Object.keys(argsIN.out)[0]] >= 0) {
				this.args = argsIN;
			}
			//If the out refs are not yet defined (i.e. creating new)
			else {
				this.args = argsIN;
				// Outputs go straight to core.data (free-standing TPs).

				// Pre-seed dynamic per-Y output keys for multi-Y table processes
				// (BinnedData, Cosinor, SmoothedData, RhythmicityAnalysis, etc.) so
				// their per-Y output columns get materialised up-front instead of
				// waiting for the component's onMount → useMultiYTP.initYColumns.
				// Without this the workflow graph shows only the X output until the
				// user expands the node.
				const tpEntry = tableProcessInfo;
				const yPrefix = tpEntry?.yOutKeyPrefix;
				const yINs = Array.isArray(this.args.yIN)
					? this.args.yIN
					: this.args.yIN != null && this.args.yIN !== -1
						? [this.args.yIN]
						: [];
				if (yPrefix && yINs.length > 0) {
					for (const yId of yINs) {
						if (yId == null || yId < 0) continue;
						const outKey = yPrefix + yId;
						if (!(outKey in this.args.out)) this.args.out[outKey] = -1;
					}
				}

				// The keys once: Object.keys on the reactive `out` proxy, twice per key, made a node
				// with n per-y outputs O(n^2) to create (seconds for a few thousand y columns).
				for (const key of Object.keys(this.args.out)) {
					const tempCol = new Column({});
					tempCol.name = key + '_' + this.id;
					this.args.out[key] = tempCol.id;
					pushObj(tempCol);
				}

				//--------------------------
				// - now run the process (fire-and-forget: result lands via Svelte reactivity).
				// Not in the app: there the node's mounted instance computes it, once, under the
				// compute runner (core/computeOwners.svelte.js, registerComputeHost).
				if (!computeHostMounted()) this.doProcess();
				//--------------------------
			}
		}

		async doProcess() {
			const entry = appConsts.tableProcessMap.get(this.name);
			if (!entry?.func) {
				// Loudly, not silently: this used to return null with no output at
				// all, which is indistinguishable from an unwired node.
				reportUnknownNode('table process', this.name);
				return null;
			}
			return await entry.func(this.args);
		}

		toJSON() {
			return {
				id: this.id,
				name: this.name,
				displayName: this.displayName,
				args: this.args,
				refTPId: this.refTPId
			};
		}

		/**
		 * Rebuild a saved analysis node (a session load). Its args are kept whole, as they
		 * always were; fields of the node itself this version does not read are kept and saved
		 * again (ROB-22). The constructor copies its argument whole, so the known fields are
		 * picked out here first, or every field would count as read.
		 */
		static fromJSON(json) {
			return loadKeepingUnknown(json, (saved) => {
				const { id, name, displayName, args, refTPId } = saved;
				return new TableProcess({ name, displayName, args, refTPId }, null, id ?? null);
			});
		}
	}
</script>

<script>
	import TableProcessShell from '$lib/core/TableProcessShell.svelte';
	import { untrack } from 'svelte';
	import NodeOwner from '$lib/components/workflow/NodeOwner.svelte';
	let { p = $bindable() } = $props();

	// --- refTPId chaining ---

	// Find the upstream TP that this one chains from.
	const refTP = $derived.by(() => {
		if (p?.refTPId == null) return null;
		for (const tp of core.tableProcesses) if (tp.id === p.refTPId) return tp;
		return null;
	});

	const refTPEntry = $derived.by(() => (refTP ? appConsts.tableProcessMap.get(refTP.name) : null));

	// Sync this TP's xIN/yIN from the upstream TP's outputs whenever they change
	$effect(() => {
		if (!refTP || !refTPEntry) return;
		const xOutKey = refTPEntry.xOutKey;
		const yPrefix = refTPEntry.yOutKeyPrefix ?? '';
		const xId = refTP.args?.out?.[xOutKey] ?? -1;
		const yIds = Object.entries(refTP.args?.out ?? {})
			.filter(([k]) => k.startsWith(yPrefix))
			.map(([, id]) => id)
			.filter((id) => typeof id === 'number' && id >= 0);
		untrack(() => {
			p.args.xIN = xId;
			p.args.yIN = yIds;
		});
	});

	// Chainable TPs: any TP other than self that emits an x output. The user
	// picks one from the dropdown to wire xIN/yIN from.
	const chainablePrecedingTPs = $derived.by(() => {
		if (!p) return [];
		const result = [];
		for (const tp of core.tableProcesses) {
			if (tp.id === p.id) continue;
			const tpEntry = appConsts.tableProcessMap.get(tp.name);
			if (tpEntry?.xOutKey) result.push(tp);
		}
		return result;
	});

	// Show chain selector only for TPs that have xIN/yIN inputs
	const showChainSelector = $derived('xIN' in (p?.args ?? {}));
</script>

{#if p}
	{@const TheTableProcess = appConsts.tableProcessMap.get(p.name)?.component}
	<TableProcessShell {p} onDelete={doDeleteTableProcess}>
		{#if !TheTableProcess}
			<p class="unknown-node">{reportUnknownNode('table process', p.name)}</p>
		{:else}
			{#if showChainSelector && chainablePrecedingTPs.length > 0}
				<div class="chain-selector">
					<label for="chain-{p.id}">Chain from:</label>
					<select
						id="chain-{p.id}"
						value={p.refTPId ?? ''}
						onchange={(e) => {
							const val = e.target.value;
							p.refTPId = val === '' ? null : Number(val);
						}}
					>
						<option value="">(none)</option>
						{#each chainablePrecedingTPs as upstream (upstream.id)}
							<option value={upstream.id}>{upstream.displayName} #{upstream.id}</option>
						{/each}
					</select>
				</div>
			{/if}
			<NodeOwner owner={p}><TheTableProcess bind:p hideInputs={p.refTPId != null} /></NodeOwner>
		{/if}
	</TableProcessShell>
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
	.chain-selector {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		font-size: 0.8rem;
		padding: 0.2rem var(--space-4);
		color: var(--color-text-muted);
	}
	/* The field look is app.css's (UI-11); this compact picker only shrinks the type. */
	.chain-selector select {
		--field-font-size: var(--font-sm);
	}
</style>
