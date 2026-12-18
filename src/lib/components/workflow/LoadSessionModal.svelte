<script>
	// @ts-nocheck
	import { tick, untrack } from 'svelte';
	import { dev } from '$app/environment';
	import { base } from '$app/paths';

	import Modal from '$lib/components/reusables/Modal.svelte';
	import LoadingSpinner from '$lib/components/LoadingSpinner.svelte';

	import { appState } from '$lib/core/core.svelte.js';
	import { addNotification } from '$lib/core/notifications.svelte.js';
	import { setSessionLabel } from '$lib/core/saveTarget.svelte.js';
	import { displayName } from '$lib/start/startActions.js';
	import { importJson } from '$lib/components/iconActions/Setting.svelte';
	import {
		confirmReplaceSession,
		sessionShapeProblem,
		NotASessionError
	} from '$lib/core/sessionLoad.svelte.js';
	import { SESSION_FILE_ACCEPT, isSessionFileName } from '$lib/core/sessionFiles.js';
	import {
		importDataUrlDirect,
		handleCanvasFileDrop,
		notifyFileDrop,
		planFileDrop
	} from '$lib/core/dataSourceActions.js';
	import { fetchAppAsset, describeAssetError } from '$lib/start/offline.js';

	let { showModal = $bindable(false), initialSourceMode = 'file' } = $props();

	// Tabbed source picker. 'file' is the default since it's the most common
	// path; switching tabs is one click and the demo index is fetched lazily.
	// Callers can open straight to a given tab (e.g. 'example') via `initialSourceMode`.
	let sourceMode = $state(untrack(() => initialSourceMode));

	// Resolve the opening tab when the modal OPENS, not when it closes. A caller that shares one
	// instance for two jobs sets the mode and opens in the same tick; resolving on close meant the
	// new mode only took effect the NEXT time it was opened, so "Browse examples" opened on Files.
	$effect(() => {
		if (showModal) sourceMode = initialSourceMode;
	});

	let fileInput;
	let sessionUrl = $state('');

	let loading = $state(false);
	let progressDetail = $state('');
	let fileName = $state('');
	let activeExampleUrl = $state(null);
	let loadError = $state('');

	// Example sessions are listed from a manifest fetched at runtime (so the demo
	// files live outside the app bundle, under static/sessions/demos/). The
	// manifest is lazy-loaded the first time the Example tab opens.
	let exampleSessions = $state([]);
	let examplesRequested = $state(false);
	let examplesLoading = $state(false);
	let examplesError = $state('');
	// Palette-style search across the example gallery. Matches the manifest's
	// `keywords` blob (node key + display name + family + description) so users can
	// find a session by the node/function it showcases.
	let exampleSearch = $state('');

	function sessionSearchText(s) {
		return (
			s.keywords ||
			[s.name, s.description, s.family, ...(s.showcases ?? [])]
				.filter(Boolean)
				.join(' ')
				.toLowerCase()
		);
	}

	const filteredSessions = $derived.by(() => {
		const q = exampleSearch.trim().toLowerCase();
		if (!q) return exampleSessions;
		const terms = q.split(/\s+/);
		return exampleSessions.filter((s) => {
			const hay = sessionSearchText(s);
			return terms.every((t) => hay.includes(t));
		});
	});

	const exampleGroups = $derived.by(() => {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local grouping map built and consumed inside this $derived; only the returned entries array is read
		const groups = new Map();
		for (const s of filteredSessions) {
			const family = s.family || 'Examples';
			if (!groups.has(family)) groups.set(family, []);
			groups.get(family).push(s);
		}
		return [...groups.entries()];
	});

	async function ensureExampleIndex() {
		if (examplesRequested) return;
		examplesRequested = true;
		examplesError = '';
		examplesLoading = true;
		try {
			const res = await fetchAppAsset(`${base}/sessions/demos/index.json`);
			const idx = await res.json();
			exampleSessions = Array.isArray(idx?.sessions) ? idx.sessions : [];
		} catch (err) {
			// Bad connection / missing manifest / offline download: fail gracefully (see template).
			examplesError = describeAssetError(err);
			examplesRequested = false; // allow retry on next tab visit
		} finally {
			examplesLoading = false;
		}
	}

	function resolveExampleUrl(url) {
		return /^https?:\/\//.test(url) ? url : `${base}/${url.replace(/^\//, '')}`;
	}

	// Focus the examples search box as soon as it mounts — i.e. when the Examples
	// tab is chosen, or when the async example list finishes loading (or when the
	// modal opens straight to the Examples tab). Deferred one frame so it wins over
	// the native <dialog>'s open-focus.
	function focusOnMount(node) {
		const raf = requestAnimationFrame(() => node.focus());
		return () => cancelAnimationFrame(raf);
	}

	// Fetch when the Examples tab is shown. untrack: ensureExampleIndex reads and
	// resets `examplesRequested`, and tracking that made a failed fetch retrigger this
	// effect at once, retrying in a tight loop that froze the page (no connection, or
	// the offline file, where the failure is immediate). A failure now retries on the
	// next visit to the tab, as intended.
	$effect(() => {
		if (showModal && sourceMode === 'example') untrack(() => ensureExampleIndex());
	});

	// Reset transient state when the modal closes so reopening starts clean.
	$effect(() => {
		if (!showModal) {
			sessionUrl = '';
			loading = false;
			progressDetail = '';
			fileName = '';
			activeExampleUrl = null;
			loadError = '';
			exampleSearch = '';
			if (fileInput) fileInput.value = '';
		}
	});

	async function loadAndImport(jsonData, label) {
		// Refuse what is not a session BEFORE asking to replace the open one: "Replace session?"
		// for a file that cannot replace anything is a pointless (and alarming) question.
		const problem = sessionShapeProblem(jsonData);
		if (problem) {
			loadError = `${new NotASessionError(problem).message} Your open session was not changed.`;
			addNotification(loadError);
			loading = false;
			activeExampleUrl = null;
			return;
		}
		// Ask before replacing open work (ROB-1). Cancelling keeps this modal open where it was.
		if (!(await confirmReplaceSession(label ? `the session "${label}"` : undefined))) {
			loading = false;
			activeExampleUrl = null;
			return;
		}
		if (dev) performance.mark('importSession-start');
		loading = true;
		loadError = '';
		fileName = label;
		progressDetail = 'Starting…';
		appState.loadingState.isLoading = true;
		appState.loadingState.loadingMsg = `Loading session${label ? ` from ${label}` : ''}…`;
		await tick();

		try {
			await importJson(
				jsonData,
				(detail) => {
					progressDetail = detail;
					appState.loadingState.loadingMsg = detail;
				},
				{ label: label ?? '' }
			);
			// What an autosaved copy of it is called (core/saveTarget.svelte.js).
			setSessionLabel(displayName(label));
			showModal = false;
		} catch (err) {
			// importJson either loads the whole session or leaves the open one untouched.
			loadError = `Failed to import session: ${err.message} Your open session was not changed.`;
			addNotification(loadError);
		} finally {
			appState.loadingState.isLoading = false;
			loading = false;
			progressDetail = '';
			activeExampleUrl = null;
			if (dev) {
				performance.mark('importSession-end');
				performance.measure('importSession', 'importSession-start', 'importSession-end');
				const measure = performance.getEntriesByName('importSession').slice(-1)[0];
				if (measure) console.log(`Session import took ${measure.duration.toFixed(2)} ms`);
			}
		}
	}

	function chooseFile() {
		fileInput.click();
	}

	function handleFileChange(event) {
		const file = event.target.files[0];
		if (file) readSessionFile(file);
	}

	/**
	 * Files dropped on this dialog. A session (or several: the first, with a toast naming the
	 * rest) loads here, exactly as if it had been picked with the file button, so a problem shows
	 * in this dialog. Anything else is not this dialog's job: it closes and the drop goes where a
	 * drop on the canvas goes (data files to Import, with the same toast for a mixed drop).
	 */
	function handleDroppedFiles(fileList) {
		if (loading) return;
		const files = [...(fileList ?? [])].filter(Boolean);
		if (files.length === 0) return;
		if (files.every((f) => isSessionFileName(f.name))) {
			const plan = planFileDrop({ sessions: files, data: [] });
			if (plan.notice) notifyFileDrop(plan.notice);
			readSessionFile(plan.session);
			return;
		}
		showModal = false;
		handleCanvasFileDrop(files);
	}

	function readSessionFile(file) {
		const reader = new FileReader();
		reader.onload = (e) => {
			let parsed;
			try {
				parsed = JSON.parse(e.target.result);
			} catch {
				// A session is JSON whatever its extension, so a file that does not parse is not one.
				loadError = `"${file.name}" is not an AnCiR session (it is not JSON). Your open session was not changed.`;
				addNotification(loadError);
				return;
			}
			loadAndImport(parsed, file.name);
		};
		reader.onerror = () => {
			loadError = 'Failed to read file';
			addNotification(loadError);
		};
		reader.readAsText(file);
	}

	async function fetchSessionFromURL() {
		const url = sessionUrl.trim();
		if (!url) return;
		loading = true;
		loadError = '';
		try {
			const response = await fetch(url);
			if (!response.ok) throw new Error(`HTTP ${response.status}`);
			const data = await response.json();
			await loadAndImport(data, url.split('/').pop() || 'url');
		} catch (err) {
			loadError = `Failed to fetch: ${err.message}`;
			addNotification(`Failed to load session from URL.\n\n${err.message}`);
			loading = false;
		}
	}

	async function loadExample(session) {
		const url = resolveExampleUrl(session.url);
		// Dataset examples (raw CSV/text) are imported through the file-import
		// path, not importJson (which expects a full session JSON). Import directly
		// (detect columns/time-format then commit) so a one-click example doesn't
		// stop at a preview/confirm step; ImportData falls back to its modal only if
		// the data needs attention.
		if (session.kind === 'dataset' || /\.(csv|tsv|txt)$/i.test(session.url || '')) {
			showModal = false;
			importDataUrlDirect(url);
			return;
		}
		activeExampleUrl = session.url;
		loading = true;
		loadError = '';
		try {
			const response = await fetchAppAsset(url);
			const data = await response.json();
			await loadAndImport(data, session.name || url.split('/').pop());
		} catch (err) {
			loadError = `Failed to load example: ${err.message}`;
			addNotification(`Failed to load example session.\n\n${err.message}`);
			loading = false;
			activeExampleUrl = null;
		}
	}
</script>

<Modal bind:showModal width="34rem" onFileDrop={handleDroppedFiles}>
	{#snippet header()}
		<div class="heading">
			<h2>Load session</h2>
			<div class="source-tabs" role="tablist">
				<button
					type="button"
					class="tab-btn"
					class:active={sourceMode === 'file'}
					onclick={() => (sourceMode = 'file')}
					disabled={loading}
					role="tab"
					aria-selected={sourceMode === 'file'}
				>
					From file
				</button>
				<button
					type="button"
					class="tab-btn"
					class:active={sourceMode === 'url'}
					onclick={() => (sourceMode = 'url')}
					disabled={loading}
					role="tab"
					aria-selected={sourceMode === 'url'}
				>
					From URL
				</button>
				<button
					type="button"
					class="tab-btn"
					class:active={sourceMode === 'example'}
					onclick={() => (sourceMode = 'example')}
					disabled={loading}
					role="tab"
					aria-selected={sourceMode === 'example'}
				>
					Examples
				</button>
			</div>
		</div>

		<input
			bind:this={fileInput}
			type="file"
			accept={SESSION_FILE_ACCEPT}
			onchange={handleFileChange}
			style="display: none;"
		/>
	{/snippet}

	<div class="import-container">
		{#if sourceMode === 'file'}
			<div class="tab-panel">
				<button class="primary-button" onclick={chooseFile} disabled={loading}>
					Choose session file
				</button>
				<p class="tab-hint">
					Pick a previously saved session file (<code>.json</code> or <code>.ancir</code>). It loads
					as soon as you select it.
				</p>
			</div>
		{:else if sourceMode === 'url'}
			<div class="tab-panel">
				<div class="url-row">
					<input
						class="url-input"
						type="url"
						bind:value={sessionUrl}
						placeholder="https://example.com/session.json"
						disabled={loading}
						onkeydown={(e) => {
							if (e.key === 'Enter') {
								e.preventDefault();
								fetchSessionFromURL();
							}
						}}
					/>
					<button
						class="primary-button"
						onclick={fetchSessionFromURL}
						disabled={loading || !sessionUrl.trim()}
					>
						{loading ? 'Fetching…' : 'Fetch'}
					</button>
				</div>
				<p class="tab-hint">
					Paste a URL to a session file (<code>.json</code> or <code>.ancir</code>); it loads on
					Fetch.
				</p>
			</div>
		{:else}
			<div class="tab-panel example-list">
				{#if examplesLoading}
					<div class="loading-row">
						<LoadingSpinner message="Loading examples…" />
					</div>
				{:else if examplesError || exampleSessions.length === 0}
					<!-- Bad connection, missing manifest, or empty list — fail gracefully. -->
					<p class="tab-hint" data-testid="examples-unavailable">
						{examplesError || "Can't find any examples."}
					</p>
				{:else}
					<input
						class="search-input"
						type="search"
						bind:value={exampleSearch}
						placeholder="Search examples by node or function (e.g. fourier, bin, cosinor)…"
						disabled={loading}
						aria-label="Search example sessions"
						{@attach focusOnMount}
					/>
					{#if filteredSessions.length === 0}
						<p class="tab-hint">No examples match “{exampleSearch}”.</p>
					{/if}
					{#each exampleGroups as [family, sessions] (family)}
						<div class="example-group-label">{family}</div>
						{#each sessions as session (session.id ?? session.url)}
							{@const active = activeExampleUrl === session.url}
							<button
								class="example-item"
								class:active
								title={session.description ?? ''}
								onclick={() => loadExample(session)}
								disabled={loading}
							>
								<span class="example-name">{session.name}</span>
								{#if session.description}
									<span class="example-description">{session.description}</span>
								{/if}
							</button>
						{/each}
					{/each}
				{/if}
			</div>
		{/if}

		{#if loading}
			<div class="status-row">
				<LoadingSpinner
					message={fileName ? `Loading ${fileName}…` : 'Loading session…'}
					detail={progressDetail}
				/>
			</div>
		{/if}

		{#if loadError}
			<p class="tab-hint error">{loadError}</p>
		{/if}
	</div>
</Modal>

<style>
	button {
		background-color: transparent;
		border: none;
		text-align: inherit;
		font: inherit;
		border-radius: 0;
		appearance: none;
		cursor: pointer;
	}

	.heading {
		display: flex;
		flex-direction: column;
	}

	.heading h2 {
		margin: 0 0 0.6em 0;
	}

	.source-tabs {
		display: flex;
		gap: 4px;
		border-bottom: 1px solid var(--color-lightness-85);
	}

	.tab-btn {
		background: transparent;
		border: 0;
		border-bottom: 2px solid transparent;
		padding: 6px 10px;
		cursor: pointer;
		color: var(--color-lightness-35);
		font-size: var(--font-lg);
	}

	.tab-btn:hover:not(:disabled) {
		color: var(--color-lightness-10);
	}

	.tab-btn.active {
		color: var(--color-lightness-10);
		border-bottom-color: var(--color-accent);
		font-weight: 600;
	}

	.tab-btn:disabled {
		cursor: not-allowed;
		opacity: 0.6;
	}

	.import-container {
		margin-top: var(--space-6);
		min-height: 12rem;
	}

	.tab-panel {
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
	}

	.tab-hint {
		color: var(--color-lightness-35);
		font-size: var(--font-md);
		margin: 0;
	}

	.tab-hint.error {
		color: var(--color-error);
	}

	.primary-button {
		background-color: var(--color-lightness-95);
		padding: 8px 12px;
		border-radius: var(--radius-sm);
		font-size: var(--font-lg);
		text-align: center;
		align-self: flex-start;
	}

	.primary-button:hover:not(:disabled) {
		background-color: var(--color-hover);
	}

	.primary-button:disabled {
		cursor: not-allowed;
		opacity: 0.6;
	}

	.url-row {
		display: flex;
		flex-direction: row;
		align-items: center;
		gap: var(--space-4);
	}

	.url-input {
		flex: 1;
		font-size: var(--font-md);
		padding: 0.4rem var(--space-4);
		border: 1px solid var(--color-lightness-85);
		border-radius: 2px;
		background: var(--color-lightness-97);
	}

	.example-list {
		max-height: 50vh;
		overflow-y: auto;
		padding-right: 4px;
	}

	.search-input {
		position: sticky;
		top: 0;
		z-index: 1;
		width: 100%;
		box-sizing: border-box;
		font-size: var(--font-md);
		padding: 0.4rem var(--space-4);
		margin-bottom: 0.2rem;
		border: 1px solid var(--color-lightness-85);
		border-radius: var(--radius-sm);
		background: var(--color-lightness-97);
	}

	.search-input:focus {
		outline: none;
		border-color: var(--color-hover);
	}

	.example-group-label {
		margin-top: 0.6rem;
		padding: 2px 2px 4px;
		font-size: var(--font-xs);
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		color: var(--color-lightness-35);
		border-bottom: 1px solid var(--color-lightness-85);
	}

	.example-group-label:first-child {
		margin-top: 0;
	}

	.example-item {
		display: flex;
		flex-direction: column;
		gap: 2px;
		padding: 8px 10px;
		margin-top: 6px;
		text-align: left;
		border: 1px solid var(--color-lightness-85);
		border-radius: var(--radius-sm);
		background: var(--surface-card);
		font: inherit;
		width: 100%;
	}

	.example-item:hover:not(:disabled) {
		background-color: var(--color-lightness-95);
		border-color: var(--color-hover);
	}

	.example-item.active {
		border-color: var(--color-hover);
		background-color: var(--color-lightness-95);
	}

	.example-item:disabled {
		cursor: progress;
		opacity: 0.6;
	}

	.example-name {
		font-weight: 600;
		font-size: var(--font-lg);
	}

	.example-description {
		font-size: var(--font-sm);
		color: var(--color-lightness-35);
	}

	.loading-row,
	.status-row {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 6px 4px;
	}

	.status-row {
		margin-top: 0.8rem;
	}
</style>
