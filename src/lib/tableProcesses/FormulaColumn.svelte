<script module>
	import { core, getStoredValue } from '$lib/core/core.svelte';
	import { writeOutputColumn } from '$lib/tableProcesses/outputColumns.js';
	import { nodeMemo } from '$lib/core/computeMemo.js';
	import {
		parseFormula,
		evaluateFormula,
		FormulaError,
		FORMULA_FUNCTIONS,
		FORMULA_CONSTANTS,
		FORMULA_DEFAULT_SEED,
		formulaSeed,
		formulaUsesRandom
	} from '$lib/utils/formulaExpression.js';
	import { createSeededRNG } from '$lib/utils/permutationTest.js';

	const displayName = 'Formula Column';
	const defaults = new Map([
		['tokens', { val: [] }],
		// Seed for random(): a fixed default written into the session when the node is made, so
		// a formula that draws gives the same numbers on every recompute, on reload, and in the
		// Python and R exports. Older sessions without it use the same default, and so does a
		// Worker-minted session (the MCP catalogue lists every `seed` as 0, a volatile default,
		// and formulaSeed reads 0 as "use the default").
		['seed', { val: FORMULA_DEFAULT_SEED }],
		['out', { result: { val: -1 } }],
		['valid', { val: false }]
	]);

	// The formula is parsed against a fixed grammar and evaluated by walking the tree
	// (utils/formulaExpression.js). It is never compiled as JavaScript: a session file is
	// untrusted input, and the old `new Function` path ran whatever its tokens said (SEC-1).
	//
	// Returns [result, valid, error]. `error` is a message for the user when the formula is
	// refused or references something that does not exist; it is '' for the quiet "not finished
	// yet" states (no column chosen, empty formula).
	export function formulacolumn(argsIN) {
		const tokens = argsIN.tokens ?? [];

		// Need at least one column token referencing a real column
		const colTokens = tokens.filter((t) => t?.type === 'col' && t.id >= 0);
		if (colTokens.length === 0) return [[], false, ''];

		// Validate all referenced columns exist
		for (const t of colTokens) {
			if (!getColumnById(t.id))
				return [[], false, `A column in the formula (id ${t.id}) no longer exists.`];
		}

		// Validate stored value tokens
		const svTokens = tokens.filter((t) => t?.type === 'stored');
		for (const t of svTokens) {
			if (!Object.prototype.hasOwnProperty.call(core.storedValues, t.key))
				return [[], false, `The stored value "${t.key}" no longer exists.`];
		}

		let ast;
		try {
			ast = parseFormula(tokens);
		} catch (e) {
			return [[], false, e instanceof FormulaError ? e.message : 'The formula could not be read.'];
		}

		// The first column sets the row count; a shorter column reads as missing past its end.
		const firstData = getColumnById(colTokens[0].id).getData();
		if (!firstData || firstData.length === 0) return [[], false, ''];
		const n = firstData.length;

		let result;
		try {
			result = evaluateFormula(
				ast,
				{
					column: (id) => getColumnById(id).getData(),
					stored: (k) => getStoredValue(k),
					// A fresh generator per evaluation: draws restart at row 0 every recompute.
					random: createSeededRNG(formulaSeed(argsIN.seed))
				},
				n
			);
		} catch (e) {
			return [
				[],
				false,
				e instanceof FormulaError ? e.message : 'The formula could not be evaluated.'
			];
		}

		writeOutputColumn(argsIN.out.result, result, {
			type: 'number',
			processHash: crypto.randomUUID()
		});

		return [result, result.length > 0, ''];
	}

	export const definition = {
		displayName,
		defaults,
		func: formulacolumn,
		// FormulaColumn stores column refs inline inside args.tokens ({type:'col', id}),
		// not in a flat scalar/array slot, so the generic registry can't reach them.
		// It handles its own ref updates in-component.
		columnIdFields: {},
		nodeSpec: {
			id: 'tableprocess.formulacolumn',
			inputs: [{ name: 'tokens', display: 'columns', kind: 'column', cardinality: 'many' }],
			outputs: [{ name: 'result', kind: 'column', cardinality: 'one' }]
		}
	};
</script>

<script>
	import ColumnComponent from '$lib/core/Column.svelte';
	import Table from '$lib/components/plotbits/Table.svelte';
	import NumberWithUnits from '$lib/components/inputs/NumberWithUnits.svelte';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import { getColumnById } from '$lib/core/Column.svelte';
	import { displayNameById, displayNameOf } from '$lib/core/columnLabels.js';
	import { onMount, tick, untrack } from 'svelte';

	let { p = $bindable() } = $props();

	// Sessions saved before random() existed have no seed: give them the default the compute
	// already falls back to, so the seed control shows the value in use.
	if (p.args.seed === undefined) p.args.seed = FORMULA_DEFAULT_SEED;

	// Ensure tokens array is always initialised and ends with a text token
	if (!p.args.tokens || p.args.tokens.length === 0) {
		p.args.tokens = [{ type: 'text', value: '' }];
	} else if (p.args.tokens[p.args.tokens.length - 1]?.type !== 'text') {
		p.args.tokens.push({ type: 'text', value: '' });
	}

	// ── Reactivity ───────────────────────────────────────────────────────────
	let allColIds = $derived.by(() =>
		(p.args.tokens ?? []).filter((t) => t.type === 'col' && t.id >= 0).map((t) => t.id)
	);

	let getHash = $derived.by(() => {
		// The stored values the formula reads, and only those: hashing every value in the
		// session called every value's getter (some fit a waveform) on every change to any of
		// them, so a session with thousands of values spent most of its load here (exemplar
		// study 39, 2026-12-04). A renamed value rewrites the tokens, which are hashed below.
		const svHash = (p.args.tokens ?? [])
			.filter((t) => t?.type === 'stored')
			.map((t) => `${t.key}:${getStoredValue(t.key)}`)
			.join(',');
		return (
			allColIds.map((id) => getColumnById(id)?.getDataHash ?? '').join('|') +
			JSON.stringify(p.args.tokens) +
			`|seed:${p.args.seed}|` +
			svHash
		);
	});

	// Backed by the session-lifetime compute memo, so a view switch (which destroys
	// and rebuilds this component) does not recompute unchanged inputs.
	const memo = nodeMemo(p, 'tableprocess');
	let mounted = $state(false);
	// Mirror the panel state into the memo so the next mount can restore it.
	// Guarded on undefined: a fresh instance that has not computed yet must not
	// wipe a cached result another instance is still showing.
	$effect(() => {
		if (result !== undefined) memo.payload = result;
	});
	function restore(cached) {
		result = cached;
	}
	// Every mounted instance follows the shared result: with the node expanded on
	// the canvas AND selected in the control panel there are two, and only the
	// first to run the compute effect claims the hash and computes (see
	// computeMemo.js).
	$effect(() => memo.follow(getHash, restore));

	$effect(() => {
		const h = getHash;
		if (!mounted) return;
		if (memo.hash !== h) {
			untrack(() => {
				doFormula();
			});
			memo.hash = h;
		}
	});

	// Undefined until computed or restored: the memo mirror above skips undefined, so a fresh
	// instance does not overwrite the cached result before onMount restores it.
	let result = $state();
	let formulaError = $state('');

	// The seed control only appears once the formula draws (random()).
	let usesRandom = $derived.by(() => {
		try {
			return formulaUsesRandom(parseFormula(p.args.tokens ?? []));
		} catch {
			return false;
		}
	});
	let previewStart = $state(1);

	function doFormula() {
		previewStart = 1;
		try {
			let message;
			[result, p.args.valid, message] = formulacolumn(p.args);
			formulaError = p.args.valid ? '' : (message ?? '');
		} catch (e) {
			formulaError = e.message;
			p.args.valid = false;
		}

		// Clear the output column whenever the formula is invalid.
		//
		// This used to be a bare `core.rawData.set(outId, [])`, which cleared
		// nothing as far as anyone downstream was concerned: getDataHash does not
		// read rawData, so the hash was unchanged, Column.getData() returned its
		// cached array, and every consumer went on plotting the values from the
		// last formula that worked. Going through the writer stamps a hash, so the
		// clear actually propagates.
		if (!p.args.valid) {
			const outId = p.args.out?.result;
			writeOutputColumn(outId, [], {
				type: getColumnById(outId)?.type ?? 'number',
				processHash: crypto.randomUUID()
			});
		}
	}

	// ── Available columns list ────────────────────────────────────────────────
	// Listed by the name a person reads (displayNameOf: "Binned: x", not `binnedx_12_3`), as the
	// inserted token shows it; typing either finds the column.
	let allColumns = $derived.by(() => {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- dedupe set built and consumed inside this $derived body; never read reactively
		const seen = new Set();
		const cols = [];
		// Map colId → owning Group name (best-effort label).
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- colId to group-name lookup built and consumed inside this $derived body; never read reactively
		const colToGroupName = new Map();
		for (const g of core.groups ?? []) {
			for (const cid of g.sourceColumnIds ?? []) {
				if (!colToGroupName.has(cid)) colToGroupName.set(cid, g.name);
			}
		}
		// Free TPs: include each output column.
		for (const proc of core.tableProcesses ?? []) {
			for (const key of Object.keys(proc.args?.out ?? {})) {
				const id = proc.args.out[key];
				if (id >= 0 && !seen.has(id)) {
					const col = getColumnById(id);
					if (col) {
						seen.add(id);
						cols.push({
							id: col.id,
							name: displayNameOf(col),
							storedName: col.name,
							tableName: proc.displayName || proc.name
						});
					}
				}
			}
		}
		// Standalone columns (in core.data, not yet seen).
		for (const col of core.data ?? []) {
			if (seen.has(col.id)) continue;
			seen.add(col.id);
			cols.push({
				id: col.id,
				name: displayNameOf(col),
				storedName: col.name,
				tableName: colToGroupName.get(col.id) ?? ''
			});
		}
		return cols;
	});

	// ── Autocomplete state ────────────────────────────────────────────────────
	let ac = $state({
		show: false,
		tokenIndex: -1,
		filter: '',
		triggerStart: -1,
		selIdx: 0,
		mode: 'col',
		fixedTop: 0,
		fixedLeft: 0,
		fixedWidth: 0
	});

	/** @type {HTMLElement | null} */
	let formulaEditorWrapEl = $state(null);

	let allStoredValues = $derived(
		Object.entries(core.storedValues).map(([key, entry]) => ({
			key,
			value: getStoredValue(key),
			source: entry.source
		}))
	);

	let filteredColumns = $derived.by(() => {
		if (!ac.show || ac.mode !== 'col') return [];
		if (!ac.filter) return allColumns;
		const f = ac.filter.toLowerCase();
		return allColumns.filter(
			(c) =>
				c.name.toLowerCase().includes(f) ||
				c.storedName.toLowerCase().includes(f) ||
				c.tableName.toLowerCase().includes(f)
		);
	});

	let filteredStoredValues = $derived.by(() => {
		if (!ac.show || ac.mode !== 'stored') return [];
		if (!ac.filter) return allStoredValues;
		const f = ac.filter.toLowerCase();
		return allStoredValues.filter((sv) => sv.key.toLowerCase().includes(f));
	});

	let acItems = $derived(ac.mode === 'col' ? filteredColumns : filteredStoredValues);

	function closeAc() {
		ac = {
			show: false,
			tokenIndex: -1,
			filter: '',
			triggerStart: -1,
			selIdx: 0,
			mode: 'col',
			fixedTop: 0,
			fixedLeft: 0,
			fixedWidth: 0
		};
	}

	function getDropdownPosition() {
		if (!formulaEditorWrapEl) return { fixedTop: 0, fixedLeft: 0, fixedWidth: 0 };
		const rect = formulaEditorWrapEl.getBoundingClientRect();
		return { fixedTop: rect.bottom + 2, fixedLeft: rect.left, fixedWidth: rect.width };
	}

	// The node lives inside the zoom/pan canvas, which has a CSS transform. A
	// `position: fixed` child of a transformed ancestor is positioned relative to
	// that ancestor, not the viewport — so the dropdown landed in the wrong place.
	// Portalling it to <body> restores true viewport-fixed positioning (the
	// getBoundingClientRect coords are already on-screen, so it's zoom-correct).
	function portalToBody(node) {
		document.body.appendChild(node);
		return {
			destroy() {
				if (node.parentNode) node.remove();
			}
		};
	}

	function handleTextInput(e, tokenIndex) {
		// Update the bound token value first, then trigger formula
		doFormula();

		const input = e.target;
		const val = input.value;
		const cursor = input.selectionStart ?? val.length;

		// Walk backward from cursor for $ (column) or # (stored value) — stop at whitespace
		let triggerPos = -1;
		let mode = 'col';
		for (let i = cursor - 1; i >= 0; i--) {
			if (val[i] === '$') {
				triggerPos = i;
				mode = 'col';
				break;
			}
			if (val[i] === '#') {
				triggerPos = i;
				mode = 'stored';
				break;
			}
			if (val[i] === ' ') break;
		}

		if (triggerPos >= 0) {
			const filter = val.slice(triggerPos + 1, cursor);
			const { fixedTop, fixedLeft, fixedWidth } = getDropdownPosition();
			ac = {
				show: true,
				tokenIndex,
				filter,
				triggerStart: triggerPos,
				selIdx: 0,
				mode,
				fixedTop,
				fixedLeft,
				fixedWidth
			};
		} else {
			closeAc();
		}
	}

	function handleTextKeydown(e, tokenIndex) {
		// Backspace at start of empty text token → remove preceding chip
		if (e.key === 'Backspace' && !e.target.value) {
			if (
				tokenIndex > 0 &&
				(p.args.tokens[tokenIndex - 1]?.type === 'col' ||
					p.args.tokens[tokenIndex - 1]?.type === 'stored')
			) {
				e.preventDefault();
				removeToken(tokenIndex - 1);
				// Focus the now-merged token (which has the same index after removal)
				tick().then(() => focusTextToken(tokenIndex - 1));
				return;
			}
		}

		if (!ac.show) return;

		if (e.key === 'ArrowDown') {
			e.preventDefault();
			ac.selIdx = Math.min(ac.selIdx + 1, acItems.length - 1);
		} else if (e.key === 'ArrowUp') {
			e.preventDefault();
			ac.selIdx = Math.max(ac.selIdx - 1, 0);
		} else if (e.key === 'Enter' || e.key === 'Tab') {
			if (acItems.length > 0) {
				e.preventDefault();
				if (ac.mode === 'col') {
					const col = filteredColumns[ac.selIdx];
					if (e.shiftKey || e.altKey) {
						commitColumnAndContinue(col.id, tokenIndex);
					} else {
						commitColumn(col.id, tokenIndex);
					}
				} else {
					const sv = filteredStoredValues[ac.selIdx];
					if (e.shiftKey || e.altKey) {
						commitStoredValueAndContinue(sv.key, tokenIndex);
					} else {
						commitStoredValue(sv.key, tokenIndex);
					}
				}
			} else {
				closeAc();
			}
		} else if (e.key === 'Escape') {
			e.preventDefault();
			closeAc();
		}
	}

	// Insert a column chip, replacing the trigger+filter text in the token
	function commitColumn(colId, tokenIndexOverride) {
		const idx = tokenIndexOverride ?? ac.tokenIndex;
		const token = p.args.tokens[idx];
		if (!token || token.type !== 'text') return;

		const filterEnd = ac.triggerStart + 1 + ac.filter.length;
		const before = token.value.slice(0, ac.triggerStart);
		const after = token.value.slice(filterEnd);

		p.args.tokens.splice(
			idx,
			1,
			{ type: 'text', value: before },
			{ type: 'col', id: colId },
			{ type: 'text', value: after }
		);
		mergeAdjacentTextTokens();
		closeAc();
		doFormula();

		// Focus the text input after the newly inserted chip
		tick().then(() => {
			const newTextIdx = p.args.tokens.findIndex((t, i) => i >= idx + 2 && t.type === 'text');
			if (newTextIdx >= 0) focusTextToken(newTextIdx);
		});
	}

	// Insert a column chip then immediately re-open autocomplete to add another (shift/alt-click)
	/** @param {number} colId @param {number} [tokenIndexOverride] */
	function commitColumnAndContinue(colId, tokenIndexOverride) {
		const idx = tokenIndexOverride ?? ac.tokenIndex;
		const token = p.args.tokens[idx];
		if (!token || token.type !== 'text') return;

		const filterEnd = ac.triggerStart + 1 + ac.filter.length;
		const before = token.value.slice(0, ac.triggerStart);
		const after = token.value.slice(filterEnd);
		// Prepend ', $' to the remaining text so the user can pick the next column immediately
		const separator = ', $';

		p.args.tokens.splice(
			idx,
			1,
			{ type: 'text', value: before },
			{ type: 'col', id: colId },
			{ type: 'text', value: separator + after }
		);
		mergeAdjacentTextTokens();
		doFormula();

		tick().then(() => {
			const newTextIdx = p.args.tokens.findIndex((t, i) => i >= idx + 2 && t.type === 'text');
			if (newTextIdx >= 0) {
				focusTextToken(newTextIdx);
				const { fixedTop, fixedLeft, fixedWidth } = getDropdownPosition();
				// triggerStart = index of '$' inside separator (', $' → position 2)
				ac = {
					show: true,
					tokenIndex: newTextIdx,
					filter: '',
					triggerStart: 2,
					selIdx: 0,
					mode: 'col',
					fixedTop,
					fixedLeft,
					fixedWidth
				};
			}
		});
	}

	// Insert a stored value chip, replacing the trigger+filter text in the token
	function commitStoredValue(key, tokenIndexOverride) {
		const idx = tokenIndexOverride ?? ac.tokenIndex;
		const token = p.args.tokens[idx];
		if (!token || token.type !== 'text') return;

		const filterEnd = ac.triggerStart + 1 + ac.filter.length;
		const before = token.value.slice(0, ac.triggerStart);
		const after = token.value.slice(filterEnd);

		p.args.tokens.splice(
			idx,
			1,
			{ type: 'text', value: before },
			{ type: 'stored', key },
			{ type: 'text', value: after }
		);
		mergeAdjacentTextTokens();
		closeAc();
		doFormula();

		tick().then(() => {
			const newTextIdx = p.args.tokens.findIndex((t, i) => i >= idx + 2 && t.type === 'text');
			if (newTextIdx >= 0) focusTextToken(newTextIdx);
		});
	}

	// Insert a stored value chip then re-open autocomplete for another (shift/alt-click)
	/** @param {string} key @param {number} [tokenIndexOverride] */
	function commitStoredValueAndContinue(key, tokenIndexOverride) {
		const idx = tokenIndexOverride ?? ac.tokenIndex;
		const token = p.args.tokens[idx];
		if (!token || token.type !== 'text') return;

		const filterEnd = ac.triggerStart + 1 + ac.filter.length;
		const before = token.value.slice(0, ac.triggerStart);
		const after = token.value.slice(filterEnd);
		const separator = ', #';

		p.args.tokens.splice(
			idx,
			1,
			{ type: 'text', value: before },
			{ type: 'stored', key },
			{ type: 'text', value: separator + after }
		);
		mergeAdjacentTextTokens();
		doFormula();

		tick().then(() => {
			const newTextIdx = p.args.tokens.findIndex((t, i) => i >= idx + 2 && t.type === 'text');
			if (newTextIdx >= 0) {
				focusTextToken(newTextIdx);
				const { fixedTop, fixedLeft, fixedWidth } = getDropdownPosition();
				ac = {
					show: true,
					tokenIndex: newTextIdx,
					filter: '',
					triggerStart: 2,
					selIdx: 0,
					mode: 'stored',
					fixedTop,
					fixedLeft,
					fixedWidth
				};
			}
		});
	}

	// Map of token index → input element. $state so `bind:this={inputEls[i]}` binds to a
	// reactive property (Svelte clears it when an input unmounts; a plain object warned
	// binding_property_non_reactive).
	let inputEls = $state({});

	function focusTextToken(tokenIndex) {
		inputEls[tokenIndex]?.focus();
	}

	function removeToken(i) {
		p.args.tokens.splice(i, 1);
		mergeAdjacentTextTokens();
		doFormula();
	}

	function mergeAdjacentTextTokens() {
		const tokens = p.args.tokens;
		for (let i = tokens.length - 2; i >= 0; i--) {
			if (tokens[i].type === 'text' && tokens[i + 1].type === 'text') {
				tokens[i].value = (tokens[i].value ?? '') + (tokens[i + 1].value ?? '');
				tokens.splice(i + 1, 1);
			}
		}
		if (tokens.length === 0) {
			tokens.push({ type: 'text', value: '' });
		}
		// Always keep a trailing text token so the cursor can be placed after the last chip
		if (tokens[tokens.length - 1]?.type !== 'text') {
			tokens.push({ type: 'text', value: '' });
		}
	}

	onMount(() => {
		// Put the previous result back before anything else: the compute effect
		// skips when nothing changed, and this state died with the last instance.
		if (memo.has(getHash)) restore(memo.payload);
		const outKey = p.args.out.result;
		if (outKey >= 0 && core.rawData.has(outKey) && core.rawData.get(outKey).length > 0) {
			result = core.rawData.get(outKey);
			p.args.valid = true;
			// The saved outputs only fill the panel until the compute effect runs; they are
			// never trusted as current (the file may predate a fix, or the inputs), so the memo
			// hash is not pinned here and the node recomputes from its inputs once mounted.
		}
		mounted = true;
	});
</script>

<!-- Close autocomplete on outside click -->
<svelte:window
	onclick={(e) => {
		// .ac-dropdown is portalled to <body> (outside .formula-editor-wrap), so exclude
		// it here or selecting an item would close the list before the click registers.
		if (ac.show && !e.target.closest('.formula-editor-wrap') && !e.target.closest('.ac-dropdown'))
			closeAc();
	}}
/>

<div style="display: block;">
	<div class="section-row">
		<div class="tableProcess-label">
			<span>Formula</span>
		</div>
	</div>

	<div class="formula-editor-wrap" bind:this={formulaEditorWrapEl}>
		<!-- Formula editor: inline tokens (text inputs + column/stored value chips) -->
		<div class="formula-editor">
			{#each p.args.tokens as token, i (i)}
				{#if token.type === 'text'}
					<input
						type="text"
						class="formula-text-input"
						aria-label={`Formula text, part ${i + 1}`}
						bind:this={inputEls[i]}
						bind:value={token.value}
						size={Math.max(2, (token.value?.length ?? 0) + 1)}
						oninput={(e) => handleTextInput(e, i)}
						onkeydown={(e) => handleTextKeydown(e, i)}
						onfocus={() => {
							if (ac.show && ac.tokenIndex !== i) closeAc();
						}}
						placeholder={p.args.tokens.length === 1
							? 'e.g.  2 *  ($ for columns, # for values)'
							: ''}
					/>
				{:else if token.type === 'col'}
					<span class="chip">
						{displayNameById(token.id, '(unknown)')}
						<button class="chip-remove" onclick={() => removeToken(i)} title="Remove">×</button>
					</span>
				{:else if token.type === 'stored'}
					<span
						class="chip chip-stored"
						title="Stored value: {core.storedValues[token.key]?.value}"
					>
						{token.key}
						<button class="chip-remove" onclick={() => removeToken(i)} title="Remove">×</button>
					</span>
				{/if}
			{/each}
		</div>

		<!-- Inline autocomplete dropdown -->
		{#if ac.show}
			<div
				class="ac-dropdown"
				role="listbox"
				use:portalToBody
				style="top:{ac.fixedTop}px; left:{ac.fixedLeft}px; width:{ac.fixedWidth}px;"
			>
				{#if ac.mode === 'col'}
					{#if filteredColumns.length === 0}
						<div class="ac-empty">No matching columns</div>
					{:else}
						{#each filteredColumns as col, j (col.id)}
							<div
								class="ac-item"
								class:ac-selected={j === ac.selIdx}
								role="option"
								tabindex="-1"
								aria-selected={j === ac.selIdx}
								title="Click to insert · Shift/Alt+click to insert and add another"
								onmousedown={(e) => {
									e.preventDefault();
									if (e.shiftKey || e.altKey) {
										commitColumnAndContinue(col.id, ac.tokenIndex);
									} else {
										commitColumn(col.id, ac.tokenIndex);
									}
								}}
								onmouseenter={() => (ac.selIdx = j)}
							>
								<span class="ac-col-name">{col.name}</span>
								<span class="ac-table-name">{col.tableName}</span>
							</div>
						{/each}
					{/if}
				{:else if filteredStoredValues.length === 0}
					<div class="ac-empty">No matching stored values</div>
				{:else}
					{#each filteredStoredValues as sv, j (sv.key)}
						<div
							class="ac-item"
							class:ac-selected={j === ac.selIdx}
							role="option"
							tabindex="-1"
							aria-selected={j === ac.selIdx}
							title="Click to insert · Shift/Alt+click to insert and add another"
							onmousedown={(e) => {
								e.preventDefault();
								if (e.shiftKey || e.altKey) {
									commitStoredValueAndContinue(sv.key, ac.tokenIndex);
								} else {
									commitStoredValue(sv.key, ac.tokenIndex);
								}
							}}
							onmouseenter={() => (ac.selIdx = j)}
						>
							<span class="ac-col-name">{sv.key}</span>
							<span class="ac-table-name">= {sv.value}</span>
						</div>
					{/each}
				{/if}
			</div>
		{/if}
	</div>

	<p class="formula-hint">
		Tip: type <kbd>$</kbd> for columns, <kbd>#</kbd> for stored values · Shift/Alt+click (or
		Shift+Enter) to add multiple. Use + - * / % ^ (power), ( ), the constants
		{FORMULA_CONSTANTS.join(', ')} and the functions {FORMULA_FUNCTIONS.join(', ')}, as in
		JavaScript's Math (the Math. prefix is optional). random() is seeded, so it repeats.
	</p>

	{#if usesRandom}
		<div class="seed-row">
			<ControlInput label="random() seed">
				<NumberWithUnits bind:value={p.args.seed} step={1} />
			</ControlInput>
		</div>
	{/if}

	{#if formulaError}
		<p class="formula-error">{formulaError}</p>
	{/if}

	{#if p.args.valid && p.args.out.result == -1}
		{@const totalRows = result?.length ?? 0}
		<p>Preview:</p>
		<Table headers={['Result']} data={[(result ?? []).slice(previewStart - 1, previewStart + 5)]} />
		<p>
			Row <NumberWithUnits
				min={1}
				max={Math.max(1, totalRows - 5)}
				step={1}
				bind:value={previewStart}
			/> to {Math.min(previewStart + 5, totalRows)} of {totalRows}
		</p>
	{:else if p.args.out.result >= 0}
		<details open>
			<summary class="section-details-summary">Output</summary>
			<ColumnComponent col={getColumnById(p.args.out.result)} />
		</details>
	{:else}
		<p>Need to have valid inputs to create columns.</p>
	{/if}
</div>

<style>
	.formula-editor-wrap {
		position: relative;
		width: 100%;
	}

	.formula-editor {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
		padding: 0.35rem 0.4rem;
		border: 1px solid var(--color-lightness-85);
		border-radius: var(--radius-sm);
		background-color: var(--color-lightness-97);
		min-height: 2rem;
		cursor: text;
	}

	.formula-text-input {
		border: none;
		background: transparent;
		font-size: var(--font-md);
		font-family: monospace;
		outline: none;
		padding: 0.1rem 0.1rem;
		min-width: 2ch;
	}

	/* auto-resize: the 'size' attribute drives width */
	.formula-text-input:first-child:last-child {
		flex: 1 1 auto; /* only expand when it's the sole element */
	}

	.chip {
		display: inline-flex;
		align-items: center;
		gap: 0.2rem;
		padding: 0.15rem 0.4rem 0.15rem 0.55rem;
		border-radius: 999px;
		background-color: var(--color-info-bg);
		color: #1a3a5c;
		font-size: var(--font-sm);
		font-weight: 600;
		white-space: nowrap;
		user-select: none;
	}

	.chip-stored {
		background-color: #90d94a66;
		color: #2a5c1a;
	}

	.chip-remove {
		background: none;
		border: none;
		cursor: pointer;
		font-size: var(--font-lg);
		line-height: 1;
		padding: 0;
		color: inherit;
		opacity: 0.6;
	}

	.chip-remove:hover {
		opacity: 1;
	}

	/* ── Autocomplete dropdown ── */
	.ac-dropdown {
		position: fixed;
		min-width: 180px;
		max-height: 180px;
		overflow-y: auto;
		background: var(--color-lightness-97);
		border: 1px solid var(--color-lightness-85);
		border-radius: var(--radius-sm);
		box-shadow: var(--shadow-2);
		z-index: 9999;
	}

	.ac-item {
		display: flex;
		align-items: baseline;
		gap: var(--space-4);
		padding: 0.35rem 0.6rem;
		cursor: pointer;
		font-size: var(--font-md);
	}

	.ac-item:hover,
	.ac-selected {
		background-color: var(--color-lightness-85);
	}

	.ac-col-name {
		font-weight: 600;
	}

	.ac-table-name {
		font-size: var(--font-xs);
		color: var(--color-text-muted);
	}

	.ac-empty {
		padding: 0.4rem 0.6rem;
		font-size: var(--font-md);
		color: var(--color-text-muted);
		font-style: italic;
	}

	/* ── Hints & errors ── */
	.formula-hint {
		font-size: var(--font-xs);
		color: var(--color-text-muted);
		margin: 0.2rem 0 0 0;
	}

	.formula-hint kbd {
		background: var(--color-lightness-85);
		border-radius: var(--radius-xs);
		padding: 0.05rem 0.3rem;
		font-size: var(--font-xs);
		font-family: monospace;
	}

	.seed-row {
		margin-top: var(--space-3);
	}

	.formula-error {
		color: #c0392b;
		font-size: var(--font-sm);
		margin: var(--space-2) 0;
	}
</style>
