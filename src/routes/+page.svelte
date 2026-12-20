<script>
	// @ts-nocheck
	import '../app.css';
	import { installErrorReporter } from '$lib/core/errorReporter.js';
	import Navbar from '$lib/components/Navbar.svelte';
	import DisplayPanel from '$lib/components/DisplayPanel.svelte';
	import ControlPanel from '$lib/components/ControlPanel.svelte';
	import PlotDisplay from '$lib/components/views/PlotDisplay.svelte';

	import AreYouSure from '$lib/components/views/modals/AreYouSure.svelte';
	import TourOverlay from '$lib/components/tour/TourOverlay.svelte';
	import TourPicker from '$lib/components/tour/TourPicker.svelte';
	import { toggleLessons } from '$lib/core/tourRunner.svelte.js';
	import ImportData, {
		loadFromURL,
		openImportModal,
		openImportModalWithFiles,
		openImportModalWithUrl,
		importDatasetUrl
	} from '$lib/components/views/modals/ImportData.svelte';
	import Notifications from '$lib/components/reusables/Notifications.svelte';
	import { addNotification } from '$lib/core/notifications.svelte.js';
	import { registerDataSourceActions } from '$lib/core/dataSourceActions.js';
	import { importJson, exportJson } from '$lib/components/iconActions/Setting.svelte';
	import {
		confirmReplaceSession,
		isSessionJson,
		resetSession
	} from '$lib/core/sessionLoad.svelte.js';
	import { startNewSession } from '$lib/core/newSession.svelte.js';
	import { offerCrashRecovery } from '$lib/core/crashRecovery.js';
	import { initUnsavedChanges, installUnloadGuard } from '$lib/core/unsavedChanges.svelte.js';
	import {
		initAutosave,
		hideAutosaveOffer,
		adoptAutosaveSlot,
		discardAutosave
	} from '$lib/core/autosave.svelte.js';
	import { saveTarget } from '$lib/core/saveTarget.svelte.js';

	import { loadProcesses } from '$lib/processes/processMap.js';
	import { loadPlots } from '$lib/plots/plotMap.js';
	import { loadTableProcesses } from '$lib/tableProcesses/tableProcessMap.js';
	import { onMount, untrack } from 'svelte';

	import { dev } from '$app/environment';
	import { replaceState } from '$app/navigation';

	import {
		core,
		pushObj,
		appConsts,
		appState,
		snapToGrid,
		createGroup,
		absorbColumnIntoGroup,
		createOrphanProcess,
		outputCoreAsJson
	} from '$lib/core/core.svelte';
	import { Column } from '$lib/core/Column.svelte';
	import { Plot, selectAllPlots, reconcileAllPlotSets } from '$lib/core/Plot.svelte';
	import { selectedColumnIds } from '$lib/tableProcesses/columnSet.js';
	import { TableProcess, reconcileAllTPSets } from '$lib/core/TableProcess.svelte';
	import { reconcileChainRefs } from '$lib/core/chainRefs.js';

	import LoadProgress from '$lib/components/LoadProgress.svelte';
	import {
		loadProgress,
		sessionLoadSettling,
		sessionLoadHidden
	} from '$lib/core/loadProgress.svelte.js';
	import { history } from '$lib/core/opHistory.svelte.js';
	import { mutationService } from '$lib/core/mutationService.js';
	import { paramDiffWatcher } from '$lib/core/paramDiffWatcher.svelte.js';

	import WorkflowEditor from '$lib/components/workflow/WorkflowEditor.svelte';
	import NodeComputeHost from '$lib/components/views/NodeComputeHost.svelte';
	import { pinAllSeriesAppearance } from '$lib/plots/appearanceIdentity.js';
	import { pinAllCategoryColours } from '$lib/plots/seriesColour.js';
	import StartScreen from '$lib/components/views/StartScreen.svelte';
	import FileDropOverlay from '$lib/components/reusables/FileDropOverlay.svelte';
	import { fileDrag, installFileDropGuard } from '$lib/core/fileDropGuard.svelte.js';
	import { startOverlayState } from '$lib/start/startVisibility.js';
	import { queueHelpHint } from '$lib/core/helpHint.svelte.js';
	import { wasNewAtSessionStart } from '$lib/utils/firstRun.js';
	import { isEditableTarget, isTextEntryTarget } from '$lib/utils/editableTarget.js';
	// Dev-only window.__modules (published in the DEV block below); last, so it adds no
	// module-evaluation order of its own.
	import { devModules } from '$lib/core/devModules.js';

	// --- start screen -------------------------------------------------------
	// Shown only when there is nothing to resume: an empty session, no deep-linked load in
	// flight, and the user hasn't dismissed it. A user with a session open goes straight to
	// their work (the brief's "consider skipping it entirely"); Navbar's "New session" clears
	// core, which brings this back on its own.
	let deepLinkPending = $state(false);
	const pageTitle = $derived(
		`${saveTarget.fileName ? `${saveTarget.fileName} - ` : ''}AnCiR ${appConsts.version}: ` +
			'Circadian Rhythm and Time-Series Data Analysis'
	);
	let startDismissed = $state(false);
	const sessionIsEmpty = $derived(
		core.data.length === 0 && core.plots.length === 0 && core.tableProcesses.length === 0
	);
	// The start screen can also be SUMMONED from Help → "Welcome screen" at any time,
	// including over a non-empty session. This flag is the note's "summoned-over-work"
	// case: purely informational — dismissing it returns to the work untouched, and it
	// never clears anything by itself.
	let welcomeSummoned = $state(false);

	// A load that began on an empty session (from the start screen, or from the blank canvas
	// behind it) and has not shown its session yet: the start screen it was started from stays
	// up until the canvas has arranged the session (loadProgress.svelte.js, sessionLoadHidden).
	const loadingFromEmpty = $derived(loadProgress.fromEmpty && sessionLoadHidden());
	// The start screen and the add-data prompt (UI-9) never show together; see startVisibility.js.
	const overlay = $derived(
		startOverlayState({
			sessionIsEmpty,
			startDismissed,
			deepLinkPending,
			welcomeSummoned,
			loadingFromEmpty
		})
	);
	const showStartScreen = $derived(overlay.showStartScreen);

	/**
	 * "New session" (Navbar button, Cmd/Ctrl+Alt+N): asks when there is unsaved work, empties the
	 * session, then shows the start screen even if it was dismissed earlier in this session (the
	 * re-arm effect below only clears the dismissal once the session holds data, plots or
	 * analyses, which a session of notes and groups alone never does).
	 */
	function newSession() {
		return startNewSession({
			onReset: () => {
				startDismissed = false;
				welcomeSummoned = false;
			}
		});
	}
	// Re-arm the start screen whenever the session goes back to empty (e.g. "New session"), so
	// dismissing it once doesn't hide it forever.
	// Claim a stable colour/shape/dash for every wired column, ONCE each.
	//
	// Resolution itself happens at read time (appearanceIdentity.js), which is what
	// makes it independent of when a column is wired. Recording the level-3 fallback
	// cannot happen there: writing to core from a getter a template reached is
	// state_unsafe_mutation. So it happens here, in the one component that is always
	// mounted — the same reasoning as NodeComputeHost above. Idempotent, so this
	// settles rather than thrashing.
	$effect(() => {
		pinAllSeriesAppearance(core.plots);
	});
	// The same for the categories a plot colours by (Colour by, Category mode): each label
	// pins the colour it is drawn in, so a box plot of the same column draws it alike.
	$effect(() => {
		pinAllCategoryColours(core.plots);
	});

	$effect(() => {
		// Not while such a load is still out of sight: a load started from the blank canvas
		// (start screen dismissed) would bring the start screen back over it until it showed.
		if (!sessionIsEmpty && !loadingFromEmpty) startDismissed = false;
	});

	// First-run help hint: when the start screen closes for a NEW user — their first
	// real action, whether dismissing it or loading an example/session from it — draw
	// attention to the ? Help button (Navbar renders the halo + callout; helpHint.svelte.js
	// owns the ~500ms delay and the new-user gate). A deep-linked load suppresses the
	// start screen without any user action, so that transition doesn't count.
	// Judge freshness NOW, before the user's first action can write evidence (opening
	// an example records a recent, which would make a new user look like a returning
	// one by the time the start screen closes).
	wasNewAtSessionStart();
	let prevShowStart = null;
	$effect(() => {
		const now = showStartScreen;
		if (prevShowStart === true && !now && !deepLinkPending) queueHelpHint();
		prevShowStart = now;
	});

	// On a fresh page load, start both canvases at their default zoom + position
	// rather than restoring the last session's viewport. Both viewports live in
	// appState (module state), so they persist while switching between the workflow
	// and workspace views within a session, ride the session save/load, and reset
	// here once per page load. A loaded session overrides these via loadAppState +
	// the viewportEpoch bump. Node-layout positions are stored separately and left
	// untouched.
	appState.canvasOffset = { x: 0, y: 0 };
	appState.canvasScale = 1;
	appState.workflowViewport = { x: 0, y: 0, z: 1 };

	// Initialize history watching (must be in component context)
	history.init();
	paramDiffWatcher.init();
	// Count changes since the last save or load, for the close-tab guard (ROB-5).
	initUnsavedChanges();

	// Dev-only: expose the history manager (and the core + mutation service) on
	// window so the undo/redo stacks and live graph can be inspected/driven from
	// the browser console, e.g.
	//   __history.undoStack.map((e) => e.forward.kind)   // list recorded ops
	//   __history.redoStack.map((e) => e.forward.kind)
	//   __history.undoCount / __history.redoCount
	//   __mutationService.setPlotProperty(id, 'name', 'x')  // drive a real op
	//   __core.plots / __core.data                          // inspect state
	//   __appConsts.plotMap / __appConsts.tableProcessMap   // the loaded node registries
	//   await __session.load(JSON.parse(__session.save()))  // save and reload the session
	//   __modules.facetPanels.panelsFor(__core.plots[0])    // app's own modules (devModules.js)
	// Stripped from production builds by the import.meta.env.DEV guard.
	if (import.meta.env.DEV && typeof window !== 'undefined') {
		window.__history = history;
		window.__core = core;
		window.__appConsts = appConsts;
		window.__session = { save: outputCoreAsJson, load: importJson };
		window.__mutationService = mutationService;
		window.__appState = appState;
		window.__modules = devModules;
	}

	// Facets are VIEWS (core/facetPanels.svelte.js): a generator's panels are derived on read
	// and projected by the panel hosts that render them, so nothing here reconciles them.

	// Keep plots that have a Column Set wired in synced with the set's live
	// selection. Track each wired plot's setRefs and, for every referenced Column
	// Set, its selected column ids (which fold in the set's rule + candidate
	// columns + those columns' names/labels). Reconciliation runs untracked and is
	// idempotent, so it settles without re-triggering itself.
	$effect(() => {
		for (const p of core.plots) {
			const refs = p.setRefs ?? {};
			for (const ch of Object.keys(refs)) {
				for (const id of refs[ch] ?? []) {
					void id;
					const set = core.tableProcesses.find((tp) => tp.id === id);
					if (set) for (const c of selectedColumnIds(set.args)) void c;
				}
			}
		}
		void core.plots.length;
		void core.tableProcesses.length;
		untrack(() => reconcileAllPlotSets());
	});

	// NOTE: plot metric OUTPUT columns (Periodogram/FFT/Correlogram peak stats →
	// col_<id> ports) are written by each plot COMPONENT's own metric effect
	// (see usePlotMetricOutputs in plots/plotMetricOutputs.js), NOT reconciled
	// globally here. A global effect would have to READ the stats to track them,
	// and Correlogram/FFT stats sit behind synchronous full-series $deriveds —
	// eagerly evaluating those outside the component (e.g. mid-way through
	// seeding a session) froze the main thread on the slow autocorrelation path.
	// The components already compute these values to render, so writing there
	// costs nothing extra and runs on complete data.

	// Chained wires (plot passthrough → consumer): keep core.chainRefs and the
	// chained consumers consistent — follow the via-plot's input rewires, drop
	// entries broken on the consumer side or whose endpoints are gone. Tracks
	// only refIds (cheap), never plot stats (see the note above).
	$effect(() => {
		for (const entry of core.chainRefs) {
			const via = core.plots.find((p) => p.id === entry.viaPlotId);
			for (const dp of via?.plot?.data ?? []) {
				void dp?.x?.refId;
				void dp?.y?.refId;
			}
			void (via?.plot?.columnRefs ?? []).length;
			const consumerTP = core.tableProcesses.find((t) => `tableprocess_${t.id}` === entry.toId);
			void JSON.stringify(consumerTP?.args?.[entry.toPort] ?? null);
			const consumerPlot = core.plots.find((p) => `plot_${p.id}` === entry.toId);
			for (const dp of consumerPlot?.plot?.data ?? []) {
				void dp?.x?.refId;
				void dp?.y?.refId;
			}
			void (consumerPlot?.plot?.columnRefs ?? []).length;
		}
		void core.chainRefs.length;
		void core.plots.length;
		void core.tableProcesses.length;
		queueMicrotask(() => untrack(() => reconcileChainRefs()));
	});

	// Same for table-processes: a Column Set wired into a TP many-in port (e.g.
	// Split's yIN) is materialised into that port's real id array and kept in sync
	// with the set's live selection. Track each consumer's setRefs and the wired
	// sets' selections; reconcile untracked + idempotently.
	$effect(() => {
		for (const tp of core.tableProcesses) {
			const refs = tp.args?.setRefs ?? {};
			for (const port of Object.keys(refs)) {
				for (const id of refs[port] ?? []) {
					void id;
					const set = core.tableProcesses.find((t) => t.id === id);
					if (set) for (const c of selectedColumnIds(set.args)) void c;
				}
			}
		}
		void core.tableProcesses.length;
		untrack(() => reconcileAllTPSets());
	});

	// Single ImportData modal instance for the whole app (mounted below). Its
	// open/close state lives in module scope, so empty-state prompts, the node
	// palette, and canvas file-drop open it through the dataSourceActions registry
	// rather than mounting their own copy.
	//
	// A dropped .json or .ancir is not necessarily a session (review ROB-1): JSON that is not session-shaped
	// goes to the Import modal, whose sniffer explains what it is, instead of being loaded over the
	// open work. A real session asks before replacing a non-empty one, and importJson either loads
	// it completely or leaves the open session exactly as it was.
	function loadSessionFromFile(file) {
		const reader = new FileReader();
		reader.onload = async (e) => {
			let parsed;
			try {
				parsed = JSON.parse(e.target.result);
			} catch {
				// A session is JSON whatever its extension (.json or .ancir).
				addNotification(
					`"${file.name}" is not an AnCiR session (it is not JSON). Your open session was not changed.`
				);
				return;
			}
			if (!isSessionJson(parsed)) {
				openImportModalWithFiles([file]);
				return;
			}
			if (!(await confirmReplaceSession(`the session "${file.name}"`))) return;
			appState.loadingState.isLoading = true;
			appState.loadingState.loadingMsg = `Loading session from ${file.name}…`;
			try {
				await importJson(parsed, (msg) => (appState.loadingState.loadingMsg = msg), {
					label: file.name
				});
			} catch (err) {
				addNotification(
					`Could not load "${file.name}": ${err?.message ?? err}\n\n` +
						'Your open session was not changed.'
				);
			} finally {
				appState.loadingState.isLoading = false;
				appState.loadingState.loadingMsg = '';
			}
		};
		reader.onerror = () => addNotification('Failed to read dropped file.');
		reader.readAsText(file);
	}
	registerDataSourceActions({
		openImport: openImportModal,
		openImportFiles: openImportModalWithFiles,
		openImportUrl: openImportModalWithUrl,
		importDataUrlDirect: importDatasetUrl,
		loadSessionFile: loadSessionFromFile
	});

	// const timesToTest = ['2025/10/01', '2025/12/01', '2025/13/01'];
	// console.log('times to test: ', timesToTest);
	// console.log('d3 guess: ', guessFormatD3(timesToTest));
	// console.log('guess: ', guessFormat(timesToTest[0]));
	// import { timeParse, utcParse } from 'd3-time-format';
	// console.log(
	// 	'parse: ',
	// 	timeParse('%Y/%m/%d')(timesToTest[0]),
	// 	timeParse('%Y/%m/%d')(timesToTest[1]),
	// 	timeParse('%Y/%m/%d')(timesToTest[2])
	// );

	// const timesToTest2 = [
	// 	'2025-04-06T02:45:29.833Z',
	// 	'2025-04-06T04:45:29.833Z',
	// 	'2025-04-06T06:45:29.833Z'
	// ];
	// console.log('times to test: ', timesToTest2);
	// console.log('d3 guess: ', guessFormatD3(timesToTest2));
	// console.log('guess: ', guessFormat(timesToTest2[0]));

	// console.log(
	// 	'parse: ',
	// 	timeParse('%Y-%m-%dT%H:%M:%S.%LZ')(timesToTest2[0]),
	// 	timeParse('%Y-%m-%dT%H:%M:%S.%LZ')(timesToTest2[1]),
	// 	timeParse('%Y-%m-%dT%H:%M:%S.%LZ')(timesToTest2[2])
	// );
	// console.log(
	// 	'parse: ',
	// 	Number(timeParse('%Y-%m-%dT%H:%M:%S.%LZ')(timesToTest2[0])),
	// 	Number(timeParse('%Y-%m-%dT%H:%M:%S.%LZ')(timesToTest2[1])),
	// 	Number(timeParse('%Y-%m-%dT%H:%M:%S.%LZ')(timesToTest2[2]))
	// );
	// console.log(
	// 	'parse utc: ',
	// 	Number(utcParse('%Y-%m-%dT%H:%M:%S.%LZ')(timesToTest2[0])),
	// 	Number(utcParse('%Y-%m-%dT%H:%M:%S.%LZ')(timesToTest2[1])),
	// 	Number(utcParse('%Y-%m-%dT%H:%M:%S.%LZ')(timesToTest2[2]))
	// );

	//------------------------------------
	const N = 2_000;
	//------------------------------------

	// Synchronous on purpose: Svelte only calls a cleanup that onMount RETURNS, and an async
	// callback returns a promise, so the listeners below were never removed. The awaited
	// startup work runs in startApp() instead.
	onMount(() => {
		// First thing, before any of the loading below can throw: a crash during startup is
		// exactly the one a user can't report, because the app never appears.
		installErrorReporter();
		if (dev) {
			console.log('moutning app in dev mode');
			performance.mark('load-start');
		}

		//add event listeners (safe before the maps load: onKeyDown ignores keys while loading)
		const updateWidth = () => {
			appState.windowWidth = window.innerWidth;
			appState.windowHeight = window.innerHeight;
		};
		window.addEventListener('resize', updateWidth);

		// Named rather than inline so the cleanup below can actually remove it.
		const onKeyDown = (event) => {
			const ISMAC =
				navigator.platform.toUpperCase().indexOf('MAC') >= 0 ||
				navigator.userAgent.toUpperCase().indexOf('MAC') >= 0;
			const MODIFIER = ISMAC ? event.metaKey : event.ctrlKey;
			// Alt (Option on a Mac), but not AltGr: on Windows AltGr reports ctrlKey + altKey, so
			// without this a Polish keyboard typing "ń" (AltGr+N) would read as Ctrl+Alt+N.
			const ALT = event.altKey && !event.getModifierState?.('AltGraph');

			// When the user is typing in a text field, let the browser handle
			// shortcuts like Cmd/Ctrl+A natively (select the field's text) rather
			// than running app-level shortcuts (e.g. select-all-plots).
			const el = event.target;
			const editableFocused = isEditableTarget(el);
			// Narrower than editableFocused: a field with its own native text undo. A focused
			// select, checkbox or slider has none, so Cmd/Ctrl+Z there still undoes the app
			// edit the control just made (ROB-31).
			const textFocused = isTextEntryTarget(el);

			// No shortcuts while loading, except once a session load has stepped aside for its
			// computes (U32): the canvas takes edits then, so undo, save and the rest must too.
			if (!appState.loadingState.isLoading || sessionLoadSettling()) {
				// UNDO / REDO: inside a text field these belong to the field's own text undo.
				if (MODIFIER && !event.shiftKey && event.key.toLowerCase() === 'z' && !textFocused) {
					event.preventDefault();
					history.undo();
				}
				if (MODIFIER && event.shiftKey && event.key.toLowerCase() === 'z' && !textFocused) {
					event.preventDefault();
					history.redo();
				}

				// The next three are developer tools, compiled out of production builds (ROB-21):
				// the last one navigates away from the open session without asking.
				// Print out info - DEBUGGING
				if (dev && MODIFIER && event.shiftKey && event.key.toLowerCase() === 'i') {
					event.preventDefault();
					console.log($state.snapshot(core));
					console.log($state.snapshot(appState));
					console.log($state.snapshot(appConsts));
				}
				// Create sample data quickly - FOR TESTING
				if (dev && MODIFIER && event.shiftKey && event.key.toLowerCase() === 'x') {
					event.preventDefault();
					refresh();
				}

				//load the test json
				if (dev && MODIFIER && event.shiftKey && event.key.toLowerCase() === 'a') {
					const test = new URL(window.location.href);
					window.location.href =
						test.href +
						'?loadFromURL=https://raw.githubusercontent.com/DaveCumin/AnCiR_next/refs/heads/main/test/testJSON.json';
				}

				// CHANGE SCALE - ZOOM IN
				if (MODIFIER && event.shiftKey && event.key.toLowerCase() === 'p') {
					appState.canvasScale = Math.min(appState.canvasScale + 0.1, 4);
				}
				// CHANGE SCALE - ZOOM OUT
				if (MODIFIER && event.shiftKey && event.key.toLowerCase() === 'o') {
					appState.canvasScale = Math.max(appState.canvasScale - 0.1, 0.15);
				}
				// SELECT ALL PLOTS — but if a text field is focused, let the browser
				// select the field's text instead.
				if (MODIFIER && event.key.toLowerCase() === 'a' && !editableFocused) {
					event.preventDefault();
					selectAllPlots();
				}
				// NOTE: Cmd/Ctrl+Shift+X used to ALSO toggle `appState.showWorkflow`, the legacy
				// fullscreen workflow modal. Once the sample-data shortcut moved here from
				// Cmd+Shift+S (v73.1) both handlers fired on one keypress, so seeding the demo
				// also mounted a SECOND WorkflowEditor on top of the canvas view's one. Two
				// editors both own core.nodeLayout, and their adopt/mirror effects re-trigger
				// each other until Svelte aborts with effect_update_depth_exceeded, which is
				// exactly the "demo data doesn't work" crash. The toggle is redundant (the
				// canvas view IS the workflow editor), so it is gone rather than rebound.
				// ADMIN: reveal/hide the classroom lessons in the tour picker. Dev only, like the
				// developer tools above: the lessons are hidden while they are reworked.
				if (dev && MODIFIER && event.shiftKey && event.code === 'Space' && !editableFocused) {
					event.preventDefault();
					toggleLessons();
				}
				// NEW SESSION: Cmd/Ctrl+Alt+N (Option on a Mac). Cmd/Ctrl+N and Cmd/Ctrl+Shift+N are
				// the browser's new window and private window, which a page cannot take. Matched on
				// event.code because Option+N on a Mac is a dead key (event.key is "Dead"). Not in a
				// text field, so no character typed with these modifiers can start it.
				if (MODIFIER && ALT && event.code === 'KeyN' && !editableFocused) {
					event.preventDefault();
					newSession();
				}
				// SAVE / SAVE AS: Cmd/Ctrl+S and Cmd/Ctrl+Shift+S, the same saves as the toolbar's
				// buttons (core/sessionSave.svelte.js). Taken in text fields too, where the
				// browser's own "save this web page" is never what is meant. Not with Alt, so a
				// keyboard layout typing a character with AltGr+S keeps it.
				if (MODIFIER && !ALT && event.key.toLowerCase() === 's') {
					event.preventDefault();
					if (!event.repeat) exportJson({ saveAs: event.shiftKey });
				}
			}
		};
		document.addEventListener('keydown', onKeyDown);

		// Ask before the tab closes or reloads with unsaved work (ROB-5). Autosave keeps a copy
		// where it can, but it is off in ephemeral mode and by choice, and a copy in the browser
		// is not a file, so the prompt stays.
		const removeUnloadGuard = installUnloadGuard(window);

		// A file dropped anywhere on the page opens it (fileDropGuard.svelte.js), and the browser
		// never opens it in place of the app. Not while a session is loading or a confirm dialog
		// is waiting for its answer: a second load must not start under the first.
		const removeFileDropGuard = installFileDropGuard(window, {
			canDrop: () => !appState.loadingState.isLoading && !appState.showAYSModal
		});

		startApp();

		//remove the listeners on close
		return () => {
			window.removeEventListener('resize', updateWidth);
			// Was `removeEventListener('keydown')` with no handler: that throws a
			// TypeError (two arguments are required), so it removed nothing AND
			// aborted the rest of this cleanup.
			document.removeEventListener('keydown', onKeyDown);
			removeUnloadGuard();
			removeFileDropGuard();
		};
	});

	/** The awaited part of startup: load the node maps, then offer crash recovery or a deep link. */
	async function startApp() {
		// Autosave (core/autosave.svelte.js): lists the copies left by closed tabs for the start
		// screen straight away, while the node maps load.
		void initAutosave();
		//load the maps
		appState.loadingState.loadingMsg = 'Loading maths ...';
		appConsts.processMap = await loadProcesses();
		appState.loadingState.loadingMsg = 'Loading plots ...';
		appConsts.plotMap = await loadPlots();
		appState.loadingState.loadingMsg = 'Loading more maths ...';
		appConsts.tableProcessMap = await loadTableProcesses();

		appState.loadingState.isLoading = false;

		// A crash in this tab kept a copy of the session (errorReporter.js): offer it back now,
		// which is what reloading after a crash is for (ROB-5).
		offerCrashRecovery({
			restore: async (session) => {
				appState.loadingState.isLoading = true;
				appState.loadingState.loadingMsg = 'Restoring the session from before the error…';
				try {
					await importJson(session, (msg) => (appState.loadingState.loadingMsg = msg));
				} finally {
					appState.loadingState.isLoading = false;
					appState.loadingState.loadingMsg = '';
				}
			},
			confirmReplace: confirmReplaceSession,
			// The crash copy and this tab's autosaved copy are the same session: offer it once.
			onOffered: (snap) => hideAutosaveOffer(snap?.autosaveSlot),
			onRestored: (snap) => void adoptAutosaveSlot(snap?.autosaveSlot),
			onDiscarded: (snap) => void discardAutosave(snap?.autosaveSlot)
		});

		//Check for query url
		// Get query string from URL - for fetching external data
		const urlParams = new URLSearchParams(window.location.search);
		const query = urlParams.get('loadFromURL') || 'No query parameter found';

		if (query != 'No query parameter found') {
			// A deep-linked session is on its way: suppress the start screen so it can't flash
			// before the session lands.
			deepLinkPending = true;
			// Clear once the load settles either way — a FAILED deep link must fall back to the
			// start screen rather than leaving the user on a blank canvas. loadFromURL asks
			// before replacing anything open (on a fresh page load nothing is, so it passes).
			loadFromURL(query).finally(() => (deepLinkPending = false));
			// SvelteKit's own replaceState, so the entry keeps the router's history bookkeeping
			// (the bare window.history call wipes it and warns in dev). The router has started
			// by now: the awaited loaders above run long after hydration finishes.
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- this only strips the query string from the page already open; under the hash router resolve() builds a "#/..." route path, which cannot express "this file's own path, minus the query".
			replaceState(window.location.pathname, {});
		}

		if (dev) {
			performance.mark('load-end');
			const m = performance.measure('loading time', 'load-start', 'load-end');
			console.log('[loading time load', m.duration.toFixed(1), 'ms');
		}
	}

	// async function loadTestJson() {
	// 	// const jsonData = JSON.parse(`${testJson}`);
	// 	const jsonData = JSON.parse(`${testJsonDC}`);
	// 	appState.loadingState.isLoading = true;
	// 	appState.loadingState.loadingMsg = 'Loading test data...';
	// 	await new Promise((resolve) => setTimeout(resolve, 10));
	// 	await importJson(jsonData, (msg) => {
	// 		appState.loadingState.loadingMsg = msg;
	// 	});
	// 	appState.loadingState.isLoading = false;
	// }

	function addData(dataIN, type, name, provenance) {
		let newDataEntry;
		if (dataIN != null) {
			newDataEntry = new Column({ type, data: -1, name, provenance });
			core.rawData.set(newDataEntry.id, dataIN);
			newDataEntry.data = newDataEntry.id;

			if (type == 'time') {
				newDataEntry.timeFormat = '';
			}
			core.data.push(newDataEntry);
		} else {
			core.rawData.push([
				Math.round(10 * Math.random()),
				Math.round(10 * Math.random()),
				Math.round(10 * Math.random()),
				Math.round(10 * Math.random())
			]);
			newDataEntry = new Column({
				type,
				data: core.rawData.length - 1,
				name,
				provenance
			});
			if (type == 'time') {
				newDataEntry.timeFormat = 1;
			}
			core.data.push(newDataEntry);
		}
		return newDataEntry.id;
	}

	function makeArray(N, from, step) {
		let out = [];
		for (let i = 0; i < N; i++) {
			out.push(from + i * step);
		}
		return out;
	}
	function makeRhythmic(N, period, low = 10, high = 100) {
		let out = [];
		for (let i = 0; i < N; i++) {
			const mult = i % period < period / 2 ? low : high;
			out.push(Math.round(Math.random() * mult));
		}
		return out;
	}

	function makeDateTimeArray(N, from = new Date(), step_hrs = 1) {
		let out = [];
		for (let i = 0; i < N; i++) {
			out.push(new Date(Number(from) + i * step_hrs * 3600000)); //step_hrs is in hours, so convert to milliseconds
		}
		//now convert to timestamps
		//out = out.map((d) => d.getTime()); // this makes the UNIX timestamps
		out = out.map((d) => d.toISOString()); // this makes the ISO strings
		return out;
	}

	async function refresh() {
		// This replaces the open session with sample data, so it asks first like every other load
		// (ROB-1), and keeps undo off while it builds and clears it after (ROB-2): the previous
		// session's ops cannot apply to the new one.
		if (!(await confirmReplaceSession('a new sample-data session'))) return;
		history.beginLoad();
		try {
			await buildSampleSession();
			await new Promise((resolve) => setTimeout(resolve, 0));
			paramDiffWatcher.rebaseSnapshot();
			history.clear();
		} finally {
			history.endLoad();
		}
	}

	async function buildSampleSession() {
		// Clear everything: the same reset a session load uses (resetSession), so the sample
		// session starts with no previous columns, nodes, colour claims (which would push its
		// plots further down the palette on every run) or AI provenance (which would stamp
		// hand-made data as AI-built).
		resetSession();
		await new Promise((resolve) => setTimeout(resolve, 10));

		//Show the loading message
		appState.loadingState.isLoading = true;
		appState.loadingState.loadingMsg = 'Making data...';
		await new Promise((resolve) => setTimeout(resolve, 10));

		//simulate importing data
		let d0id = addData(makeArray(N, 5, 0.15), 'number', 'the time', 'just made this up');

		let d1id = addData(makeRhythmic(N, 24 / 0.15), 'number', 'val1', 'imported from thin air');
		// Dataflow model: demonstrate operations as free nodes producing derived
		// columns (the new model), rather than legacy inline col.addProcess(). One
		// Add node fed by val1 → a "val1 → Add" derived column the user can edit and
		// wire further. (No migration-on-load needed for the demo this way.)
		{
			const addNode = createOrphanProcess('Add', { value: 0, inIN: [d1id] });
			if (addNode) {
				core.data.push(
					new Column({
						type: 'number',
						producerNodeId: `process_${addNode.id}`,
						producerPort: `out_${d1id}`,
						producerArtifactKind: 'column'
					})
				);
			}
		}

		let d2id = addData(['a', 'b', 'b', 'c'], 'category', 'mycat', 'imported from Egypt');

		let testawd = new Column({
			type: 'number',
			data: -1,
			compression: 'awd',
			name: 'AWD',
			provenance: 'another manufactured column'
		});
		testawd.data = testawd.id;
		core.data.push(testawd);
		core.rawData.set(testawd.id, { start: 10, step: 1, length: N });

		let testref = new Column({
			type: 'number',
			data: -1,
			name: 'more',
			provenance: 'testing'
		});
		testref.data = testref.id;
		core.data.push(testref);
		core.rawData.set(testref.id, makeRhythmic(N, 22 / 0.15));

		let testrefref = new Column({
			type: 'number',
			data: core.rawData.length - 1,
			compression: 'awd',
			name: 'steps',
			provenance: 'some data'
		});
		testrefref.data = testrefref.id;
		core.data.push(testrefref);
		core.rawData.set(testrefref.id, { start: 5, step: 12, length: N });

		let testtimestring = addData(
			makeDateTimeArray(N, new Date(), 0.15),
			'time',
			'REALTIME',
			'Just made up'
		);
		// dayjs token syntax: literals in [], `Z` is the offset token so it
		// must be escaped to be matched literally as the trailing "Z" of an
		// ISO-8601 UTC timestamp like "2026-04-30T05:38:03.894Z".
		core.data[core.data.length - 1].timeFormat = 'YYYY-MM-DD[T]HH:mm:ss.SSS[Z]';

		appState.loadingState.loadingMsg = 'Putting data into tables...';
		await new Promise((resolve) => setTimeout(resolve, 10));

		const g1 = createGroup({ name: 'my first table' });
		for (const cid of [testtimestring, testawd.id, testref.id, testrefref.id]) {
			absorbColumnIntoGroup(cid, g1);
		}
		const g2 = createGroup({ name: 'table too' });
		for (const cid of [d1id, d0id, d2id]) {
			absorbColumnIntoGroup(cid, g2);
		}

		appState.loadingState.loadingMsg = 'Putting binned data...';
		await new Promise((resolve) => setTimeout(resolve, 10));
		const binTP = new TableProcess(
			{
				name: 'BinnedData',
				args: {
					xIN: d0id,
					yIN: [d1id],
					binSize: 2,
					binStart: 0,
					stepSize: 2,
					aggFunction: 'mean',
					out: { binnedx: -1 }
				}
			},
			null
		);
		core.tableProcesses.push(binTP);

		// Series-2 columns for the plots below = BinnedData's outputs. Capture the
		// ids explicitly: analysis plots append metric output columns
		// (peak_period, …) to core.data between steps, so `core.data[length-1/-2]`
		// would drift onto those metrics instead of the binned pair.
		const secondX = binTP.args.out.binnedx;
		const secondY = binTP.args.out['binnedy_' + d1id];

		appState.loadingState.loadingMsg = 'Making scatterplot...';
		await new Promise((resolve) => setTimeout(resolve, 10));

		//Scatter plot
		pushObj(new Plot({ name: 'A Scatterplot', type: 'scatterplot' }));

		core.plots[0].plot.addData({
			x: { refId: core.data[0].id },
			y: { refId: core.data[1].id }
		});
		core.plots[0].plot.addData({
			x: { refId: secondX },
			y: { refId: secondY }
		});
		core.plots[core.plots.length - 1].x = 15;
		core.plots[core.plots.length - 1].y = 15;

		appState.loadingState.loadingMsg = 'Making actogram...';
		await new Promise((resolve) => setTimeout(resolve, 10));

		// //Actogram
		pushObj(new Plot({ name: 'An Actogram', type: 'actogram' }));
		core.plots[core.plots.length - 1].height = snapToGrid(700);
		core.plots[core.plots.length - 1].plot.addData({
			x: { refId: core.data[0].id },
			y: { refId: core.data[1].id }
		});
		core.plots[core.plots.length - 1].plot.addData({
			x: { refId: secondX },
			y: { refId: secondY }
		});
		core.plots[core.plots.length - 1].plot.data[1].colour = '#bf796b91';
		core.plots[core.plots.length - 1].x = snapToGrid(15);
		core.plots[core.plots.length - 1].y = snapToGrid(335);

		appState.loadingState.loadingMsg = 'Making periodogram...';
		await new Promise((resolve) => setTimeout(resolve, 10));

		//Periodogram
		pushObj(new Plot({ name: 'A Periodogram', type: 'periodogram' }));
		core.plots[core.plots.length - 1].plot.addData({
			x: { refId: core.data[0].id },
			y: { refId: core.data[1].id }
		});
		core.plots[core.plots.length - 1].plot.addData({
			x: { refId: secondX },
			y: { refId: secondY }
		});
		core.plots[core.plots.length - 1].x = snapToGrid(555);
		core.plots[core.plots.length - 1].y = snapToGrid(15);
		core.plots[core.plots.length - 1].width = snapToGrid(510);

		appState.loadingState.loadingMsg = 'Making table...';
		await new Promise((resolve) => setTimeout(resolve, 10));

		//Table
		core.plots.push(new Plot({ name: 'a table', type: 'tableplot' }));
		core.plots[core.plots.length - 1].x = snapToGrid(555);
		core.plots[core.plots.length - 1].y = snapToGrid(330);
		core.plots[core.plots.length - 1].plot.columnRefs = [
			core.data[0].id,
			core.data[1].id,
			secondX,
			secondY
		];
		core.plots[core.plots.length - 1].plot.showCol = [true, true, true, true];

		appState.loadingState.loadingMsg = 'Making correlogram...';
		await new Promise((resolve) => setTimeout(resolve, 10));

		//Correlogram
		pushObj(new Plot({ name: 'An Autocorrelogram', type: 'correlogram' }));
		core.plots[core.plots.length - 1].plot.addData({
			x: { refId: core.data[0].id },
			y: { refId: core.data[1].id }
		});
		core.plots[core.plots.length - 1].plot.addData({
			x: { refId: secondX },
			y: { refId: secondY }
		});
		core.plots[core.plots.length - 1].x = snapToGrid(555);
		core.plots[core.plots.length - 1].y = snapToGrid(645);
		core.plots[core.plots.length - 1].width = snapToGrid(510);

		appState.loadingState.loadingMsg = 'Making Fourier analysis...';
		await new Promise((resolve) => setTimeout(resolve, 10));

		// FFT
		pushObj(new Plot({ name: 'A Fourier Analysis', type: 'fft' }));
		core.plots[core.plots.length - 1].plot.addData({
			x: { refId: core.data[0].id },
			y: { refId: core.data[1].id }
		});
		core.plots[core.plots.length - 1].plot.addData({
			x: { refId: secondX },
			y: { refId: secondY }
		});
		core.plots[core.plots.length - 1].x = snapToGrid(555);
		core.plots[core.plots.length - 1].y = snapToGrid(960);
		core.plots[core.plots.length - 1].width = snapToGrid(510);

		core.plots[0].plot.data[1].y.refId = secondY;

		appState.loadingState.isLoading = false;

		// Auto-tidy the freshly-seeded nodes (WorkflowEditor watches this counter
		// and re-runs the layered layout once they've rendered + been measured).
		appState.tidyLayoutRequest = (appState.tidyLayoutRequest ?? 0) + 1;
	}

	// TODO: Key Handling accessibility, e.g. ctrl+i == import
</script>

<svelte:head>
	<!-- Keep this in step with the static <title> in src/app.html: once the bundle
	     boots this replaces it, so it must stay descriptive (and not shrink back to
	     the bare product name) for JS-rendering crawlers. -->
	<!-- Once the session is saved to a file through the save dialog, the tab is named after
	     the file, as a desktop program names its window. -->
	<title>{pageTitle}</title>
</svelte:head>

{#if !appState.loadingState.isLoading || core.data.length > 0}
	{#if appState.showNavbar}
		<Navbar onShowWelcome={() => (welcomeSummoned = true)} onNewSession={newSession} />
	{/if}

	<DisplayPanel />

	<!-- The workspace always renders; the start screen floats over it as an overlay. On an empty
	     session that means the backdrop is a blank canvas, so dismissing the overlay leaves the
	     user somewhere coherent rather than swapping one whole view for another. -->
	<!-- The canvas or the workspace is the page's main landmark, under the page's one heading
	     (visually hidden: the app shows its name in the tab title and the start screen). -->
	<!-- Inert while a loaded session's nodes are still being mounted (U32): keys pressed there
	     would edit a half-drawn session whose load has not finished its bookkeeping. -->
	<main aria-labelledby="app-heading" inert={loadProgress.revealing}>
		<h1 id="app-heading" class="sr-only">
			AnCiR: {appState.view === 'canvas' ? 'workflow canvas' : 'plot workspace'}
		</h1>
		{#if appState.view === 'canvas'}
			<WorkflowEditor inline={true} addDataPrompt={overlay.offerAddData} />
		{:else}
			<PlotDisplay addDataPrompt={overlay.offerAddData} />
		{/if}
	</main>
	<!-- Every node that is not shown anywhere (collapsed on the canvas, inside a collapsed
	     composite, a plot hidden from the workspace, an unselected node in the plots view)
	     still computes: this host mounts a hidden instance of its component, and stands it
	     down whenever a visible instance is mounted. Outside the view branch on purpose, so
	     a view switch never leaves a gap. See NodeComputeHost for the full rationale. -->
	<NodeComputeHost />

	{#if showStartScreen || welcomeSummoned}
		<StartScreen
			summoned={welcomeSummoned && !showStartScreen}
			onDismiss={() => {
				startDismissed = true;
				welcomeSummoned = false;
			}}
		/>
	{/if}

	<ControlPanel />

	{#if fileDrag.active}
		<FileDropOverlay hint={fileDrag.hint} fixed />
	{/if}
{/if}

<AreYouSure
	bind:showModal={appState.showAYSModal}
	text={appState.AYStext}
	callback={appState.AYScallback}
	options={appState.AYSoptions}
/>
<ImportData />
<TourPicker />
<TourOverlay />
<Notifications />
<!-- Busy indicator: a session load's progress until it settles (U32), or a start-up step. -->
<LoadProgress />

<style>
	:global(body) {
		font-family: system-ui, sans-serif;
		font-size: var(--font-lg);
	}

	:global(button) {
		font-family: system-ui, sans-serif;
		font-size: var(--font-lg);
	}

	:global(button.icon) {
		background-color: transparent;
		border: none;
		margin: 0;
		padding: 0;
		text-align: inherit;
		font: inherit;
		border-radius: 0;
		appearance: none;
		display: flex;
		justify-content: center;
		align-items: center;
	}

	/* :global(input:focus) {
		background-color: blue;
	} */

	/* resizer style */
	:global(.resizer) {
		cursor: col-resize;
		width: 4px;
		height: 100%;
		position: absolute;
		top: 0;
		right: 0;
		background-color: transparent;
	}

	/* TODO: scroll down, resizer not working */

	/* dialog button style */
	:global(.dialog-button-container) {
		display: flex;
		justify-content: flex-end;
		gap: 0.5em;
	}

	:global(button.dialog-button) {
		margin-top: 10px;
		background-color: var(--color-lightness-95);
		border: transparent;
		border-radius: var(--radius-sm);
		padding: 10px;
		padding-right: 12px;

		font-size: var(--font-lg);
		text-align: center;

		cursor: pointer;
	}

	:global(button.dialog-button:hover) {
		background-color: var(--color-hover);
	}

	/* The dialog's main action: filled, white label (--color-accent-fill is 5.28:1 under white). */
	:global(button.dialog-button.primary) {
		background-color: var(--color-accent-fill);
		color: white;
	}

	:global(button.dialog-button.primary:hover) {
		background-color: color-mix(in srgb, var(--color-accent-fill) 88%, black);
	}

	/* space filler */
	:global(.div-line) {
		height: 1px;
		width: 100%;
		background-color: var(--color-lightness-85);
		margin-top: var(--space-6);
		margin-bottom: var(--space-4);
	}

	:global(.div-block) {
		height: 150px;
		width: 100%;
		background-color: transparent;
	}

	/* dropdown */
	:global(.dropdown-action button) {
		display: flex;
		margin: 0.6em;

		font-size: var(--font-lg);
		font: inherit;
		text-align: inherit;

		background-color: transparent;
		border: none;
		border-radius: 0;
		appearance: none;

		cursor: pointer;
	}

	:global(.dropdown-action:hover) {
		background-color: var(--color-lightness-95);
	}

	:global(.dropdown-item) {
		position: relative;
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 0.6em;
		cursor: pointer;
		border: none;
		background: transparent;
		text-align: left;
		font: inherit;
	}

	:global(.dropdown-item:hover) {
		background-color: var(--color-lightness-95);
	}

	:global(.dropdown-item.has-submenu::after) {
		content: '▶';
		font-size: 0.8em;
		color: var(--color-lightness-35);
	}

	:global(.submenu) {
		position: fixed;
		min-width: 150px;
		background-color: var(--surface-card);
		border-radius: var(--radius-sm);
		border: 1px solid var(--color-lightness-85);
		box-shadow:
			0 4px 8px 0 rgba(0, 0, 0, 0.2),
			0 6px 10px 0 rgba(0, 0, 0, 0.1);
		z-index: 1001; /* Above dialog */
	}

	:global(.submenu-item) {
		display: block;
		padding: 0.6em;
		cursor: pointer;
		border: none;
		background: transparent;
		text-align: left;
		font: inherit;
		width: 100%;
		font-size: var(--font-lg);
	}

	:global(.submenu-item:hover) {
		background-color: var(--color-lightness-95);
	}

	/* display collapsible */
	:global(details) {
		margin: var(--space-2) var(--space-4);
		padding: 0;
	}

	:global(summary) {
		list-style: none;

		display: flex;
		flex-direction: row;
		align-items: center;
		justify-content: space-between;

		margin: 0;
		padding: 0;
	}

	:global(summary p) {
		margin: 0;
		padding: 0;
	}

	:global(summary button) {
		margin: 0;
		padding: 0;
	}

	:global(.clps-title) {
		display: flex;
		flex-direction: row;
		align-items: center;
		justify-content: flex-start;

		gap: var(--space-4);
	}

	:global(.clps-title-button) {
		display: flex;
		flex-direction: row;
		align-items: center;
		justify-content: flex-start;

		margin-left: var(--space-4);
		gap: var(--space-2);
	}

	:global(.clps-icon-container) {
		display: flex;
		align-items: center;
		justify-content: center;

		padding: var(--space-4) var(--space-4);
		padding-left: var(--space-6);
	}

	:global(.clps-icon) {
		display: flex;
		flex-direction: row;
		align-items: center;
		justify-content: center;

		width: 100%;
		padding: var(--space-4) 0;

		background-color: var(--surface-card);
		border-radius: var(--radius-sm);
		border: solid 1px var(--color-lightness-85);

		border-color: none;
		appearance: none;
	}

	:global(.clps-icon p) {
		margin: 0 0 0 0.2rem;
		padding: 0;
		color: var(--color-lightness-35);
	}

	:global(.clps-icon:hover) {
		background-color: var(--color-lightness-98);
		cursor: pointer;
	}

	:global(.second-clps) {
		width: 100%;
		padding: 0 0 0 var(--space-2);
	}

	/* plot control */
	:global(.control-banner) {
		position: sticky;
		top: 0;

		width: 100%;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;

		font-weight: 600;
		background-color: var(--surface-card);
		z-index: 99;
	}

	:global(.control-banner-title) {
		width: 100%;
		display: flex;
		flex: 1 1 0;
		flex-direction: row;
		align-items: center;
		justify-content: space-between;
	}

	:global(.control-banner-icons) {
		display: flex;
		flex-direction: row;
		align-items: center;
		justify-content: flex-end;
		/* Save (16 px) and delete (20 px) 24 px apart, so their pointer targets do not overlap. */
		gap: var(--space-3);

		margin: 0;
		padding: 0;
	}

	/* The strip is a size container so its tabs can respond to the panel width (200 to 500 px,
	   ControlPanel.svelte). Inline axis only, so its height still comes from the tabs. The tabs
	   wrap onto a second row only when even the compact size below cannot fit them; nothing
	   is ever clipped or left behind a hidden horizontal scroll. */
	:global(.control-tab) {
		container-type: inline-size;
		width: 100%;
		display: flex;
		flex-direction: row;
		flex-wrap: wrap;
		align-items: center;
		justify-content: flex-start;
		gap: 0 0.4rem;
	}

	/* Canonical tab treatment (see .tab-strip in app.css): active = accent underline,
	   so the control panel reads as the same control as the modal source tabs. */
	:global(.control-tab button) {
		display: inline-flex;
		flex-direction: column;
		align-items: center;
		font-size: var(--font-lg);
		margin: 0;
		padding: var(--space-3) var(--space-4);
		color: var(--color-text-muted);
		background-color: transparent;
		border: none;
		border-bottom: 2px solid transparent;
		appearance: none;
		white-space: nowrap; /* Prevent text wrapping within buttons */
		transition:
			color 0.15s ease,
			border-color 0.15s ease;
	}

	/* Reserve each tab's bold width up front (a hidden, zero-height bold copy of its label),
	   so selecting a tab never widens it and never nudges its neighbours. The second
	   declaration empties the copy for assistive tech where alt text for content is supported. */
	:global(.control-tab button::after) {
		content: attr(data-label);
		content: attr(data-label) / '';
		height: 0;
		overflow: hidden;
		visibility: hidden;
		font-weight: 600;
		user-select: none;
		pointer-events: none;
	}

	/* Below the width the full-size Actogram tabs need (Properties, Data, Annotations at
	   14 px bold with 8 px side padding), step down to the compact size so they stay on one
	   row at the default 250 px panel. */
	@container (max-width: 245px) {
		:global(.control-tab button) {
			font-size: var(--font-md);
			padding-inline: var(--space-2);
		}
	}

	:global(.control-tab button.active) {
		color: var(--color-lightness-25);
		border-bottom-color: var(--color-accent);
		font-weight: 600;
	}

	:global(.control-tab button:hover) {
		color: var(--color-lightness-25);
	}

	/* The Data tab's "Series +" row (DataAddHeader.svelte). In normal flow: it was once
	   position: fixed against the viewport, which only lined up under a one-line panel
	   header and covered tab labels and header icons otherwise. */
	:global(.control-data-add) {
		flex: 0 0 auto;
		margin: var(--space-2) 0;
	}

	:global(.control-component) {
		display: flex;
		flex-direction: column;
		align-items: flex-start;

		width: 100%;
		/* margin-bottom: var(--space-4); */
	}

	/* align-items: flex-start above sizes each child to its content, and content can be
	   wider than the 200 to 500 px panel: a column row (Column.svelte: a nowrap name and a
	   "Label" field), a column picker, a formula editor. An analysis's Output <details> or
	   .section-row then ran past the panel's clip edge, cutting the summary's chevron and
	   the Label fields. Capped at the panel width, names ellipsise and fields shrink; a
	   child that already fits is unchanged (this only ever narrows). The global details
	   rule indents a details by var(--space-4); its cap ends it at the same right edge as
	   everything else in the panel (the Node note box), not one margin short. */
	:global(.control-component > *) {
		max-width: 100%;
	}
	:global(.control-component > details) {
		max-width: calc(100% - var(--space-4));
	}
	:global(.control-component > .section-row) {
		box-sizing: border-box;
	}

	:global(.control-component-title) {
		width: 100%;
		display: flex;
		flex-direction: row;
		align-items: center;
		justify-content: space-between;

		/* font-weight: 600; */
	}

	/* Collapsible sections. The attribute is written by the delegated action in
	   views/collapsibleSections.svelte.js; everything visual is here, next to the rest of the
	   control-panel styling, so a section anywhere in the app collapses the same way. */
	:global(.control-component-title[data-collapsible='true']) {
		cursor: pointer;
		user-select: none;
	}

	/* The marker goes before the section NAME rather than at the end of the row: titles often
	   carry their own buttons on the right, and a caret after those reads as belonging to them.

	   It is the SAME caret the rest of the app collapses with (icons/caret-down.svg, used by
	   Column.svelte's row chevrons at 12px), drawn as a mask so it takes the muted text colour
	   and can rotate. A text glyph was tried first and read as a dot at this size. */
	:global(.control-component-title[data-collapsible='true'] > p::before) {
		content: '';
		display: inline-block;
		width: 12px;
		height: 12px;
		margin-right: var(--space-3);
		vertical-align: -1px;
		background-color: var(--color-text-muted);
		-webkit-mask: var(--caret-down-mask) center / contain no-repeat;
		mask: var(--caret-down-mask) center / contain no-repeat;
		transition: transform 0.12s ease;
	}

	/* Collapsed points right, matching caret-right without a second asset. */
	:global(.control-component[data-collapsed='true'] > .control-component-title > p::before) {
		transform: rotate(-90deg);
	}

	/* Hide everything in the section EXCEPT its title. */
	:global(.control-component[data-collapsed='true'] > *:not(.control-component-title)) {
		display: none;
	}

	:global(.control-component-title button) {
		margin: 0;
		margin-left: var(--space-4);
		padding: 0;
	}

	:global(.control-component-title-colour) {
		display: flex;
		flex-direction: row;
		align-items: center;
		justify-content: flex-start;

		gap: var(--space-4);
	}

	:global(.control-component-title-icons) {
		display: flex;
		flex-direction: row;
		align-items: center;
		justify-content: flex-end;
	}

	:global(.control-input-vertical) {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		width: 100%;
		gap: var(--space-4);
		margin-bottom: var(--space-4);
	}

	:global(.control-input-horizontal) {
		display: flex;
		flex-direction: row;
		align-items: center;
		justify-content: center;
		width: 100%;
		gap: var(--space-4);
		margin-bottom: var(--space-4);
	}

	:global(.control-input-square) {
		width: 100%;
		display: grid;
		grid-template-columns: repeat(2, 1fr);
		gap: var(--space-4);

		margin-bottom: var(--space-4);
	}

	:global(.control-input-color) {
		display: flex;
		flex-direction: row;
		align-items: center;
		justify-content: space-between;

		width: 100%;
		gap: var(--space-4);
	}

	:global(.control-input-color button) {
		margin: 0;
		padding: 0;
	}

	:global(.control-input) {
		display: flex;
		flex: 1 1 0;
		flex-direction: column;
		width: 100%;
		min-width: 0;
	}

	/* A colour swatch's column: as wide as its label (or the swatch), not a share of the row,
	   so the controls beside it keep the space. Its label never wraps: the panel breaks words
	   anywhere (ControlPanel's overflow-wrap), so a column narrower than its label read
	   "Stro / ke". A swatch that should line up with a two-column row is a plain
	   .control-input instead. */
	:global(.control-input.control-input-swatch) {
		flex: 0 0 auto;
		width: auto;
	}

	:global(.control-input-swatch > p),
	:global(.control-input-swatch > .ci-label) {
		white-space: nowrap;
	}

	:global(.control-input-checkbox) {
		display: flex;
		flex: 1 1 0;
		flex-direction: row;
		align-items: center;
		text-align: center;
		width: 100%;
		min-width: 0;

		margin: 0;
	}

	:global(.control-input p),
	:global(.control-input > .ci-label) {
		font-size: var(--font-sm);
		text-align: left;
		color: var(--color-lightness-35);
		margin: 0 0 4px 0;
	}

	/* border-box: full width INCLUDING padding and border. Content-box made every notice
	   18 px wider than its column, so its right edge ran past a node card and was cut. */
	:global(.data-warning) {
		box-sizing: border-box;
		width: 100%;
		padding: 6px 8px;
		margin-bottom: var(--space-4);
		background: #fff8e1;
		border: 1px solid #f9a825;
		border-radius: var(--radius-sm);
	}

	:global(.data-warning p) {
		font-size: var(--font-xs);
		color: #795548;
		margin: 2px 0;
		line-height: 1.4;
	}

	:global(.control-input-checkbox p),
	:global(.control-input-checkbox > .ci-label) {
		font-size: var(--font-sm);
		text-align: left;
		color: var(--color-lightness-35);
		margin: 0 0 0 0.2rem;
	}

	/* A panel field fills its column. A select's look (height, border, chevron, padding,
	   disabled) is the shared field rule in app.css (UI-11); a text or number input here
	   reads the same field tokens so the two line up in one panel. */
	:global(.control-input select) {
		width: 100%;
	}

	:global(.control-input input) {
		width: 100%;
		/* Form controls do not inherit type by default. */
		font-family: inherit;
		color: inherit;

		height: var(--field-height);
		box-sizing: border-box;

		font-size: var(--field-font-size);
		font-weight: var(--field-font-weight);
		padding: 0.2rem var(--field-padding-x);
		background-color: var(--field-bg);
		border: solid 1px var(--field-border-color);
		border-radius: var(--field-radius);
		transition: border-color 0.2s;
	}

	:global(.control-input input:hover) {
		border-color: var(--field-border-color-hover);
	}

	:global(.control-color) {
		display: flex;
		align-items: baseline;
		justify-content: baseline;

		box-sizing: border-box;
		border: solid 1px transparent;

		margin-top: 1.2rem;
	}

	:global(button.control-block-add) {
		width: 100%;

		border: solid 1px var(--color-lightness-85);
		background-color: var(--color-lightness-97);
		border-radius: var(--radius-sm);

		padding: var(--space-4) 0;

		cursor: pointer;
	}

	:global(button.control-block-add:hover) {
		border: solid 1px var(--color-lightness-90);
		background-color: var(--color-lightness-90);
	}

	/* plot control (data) */
	:global(.control-data-container) {
		display: flex;
		flex: 1 1 0;
		flex-direction: column;

		width: 100%;
		min-width: 0;

		margin: 0;
		gap: var(--space-2);
	}

	:global(.control-data) {
		display: flex;
		flex: 1 1 0;
		flex-direction: column;
		width: 100%;
		min-width: 0;
	}

	:global(.control-data-title) {
		display: flex;
		flex: 1 1 0;
		flex-direction: row;
		align-items: center;
		justify-content: flex-start;

		width: 100%;
		min-width: 0;

		margin: 0;
		padding: 0;

		gap: var(--space-4);
	}

	:global(.control-data-title p) {
		margin: 0;
		padding: 0;
	}

	:global(.with-icon) {
		justify-content: space-between;
	}

	/* process */
	:global(.process) {
		width: 100%;
		flex: 1 1 0;
		margin: 0;
	}

	:global(.process-title) {
		width: 100%;
		display: flex;
		flex-direction: row;
		align-items: center;
		justify-content: space-between;

		margin: 0;
		padding: 0;

		font-weight: 600;
	}

	:global(.process-title button) {
		margin: 0;
		padding: 0;
	}

	/* table process outputs */
	:global(.tp-outputs) {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
		margin-top: var(--space-2);
	}

	:global(.tp-output-row) {
		display: flex;
		flex-direction: column;
		gap: 0.15rem;
		padding-left: var(--space-4);
	}

	:global(.tp-output-label) {
		font-size: var(--font-xs);
		color: var(--color-text-muted);
		font-style: italic;
	}

	:global(input[type='checkbox']) {
		width: 1rem;
		height: 1rem;
		accent-color: var(--color-lightness-97);
		cursor: pointer;
	}

	:global(.column-indicator) {
		position: absolute;
		top: 0;
		left: 0;
		bottom: 0;

		width: 4px;
		height: 100%;
		background-color: var(--color-lightness-90);

		border-radius: var(--radius-sm);
	}

	:global(.tooltip) {
		position: fixed;
		background-color: rgba(0, 0, 0, 0.75);
		color: white;
		padding: 0.4rem 0.6rem;
		border-radius: var(--radius-md);
		pointer-events: none;
		font-size: 0.78rem;
		line-height: 1.4;
		z-index: 9999;
		/* One line for a short tip; a long one wraps at a readable measure instead of
		   running across the screen. */
		width: max-content;
		max-width: min(22rem, calc(100vw - 16px));
		white-space: normal;
		overflow-wrap: break-word;
		backdrop-filter: blur(4px);
	}

	:global(.tableProcess-container) {
		display: flex;
		flex-direction: column;

		border: 0.1rem solid var(--color-lightness-85);
		padding: 0 var(--space-2) 0 0.4rem;
		margin-left: -var(--space-2);
		margin-right: var(--space-4);
		border-radius: 0.25rem;
		overflow: hidden;
		box-sizing: border-box;
	}

	:global(.section-row) {
		display: flex;
		flex-direction: column;
		align-items: stretch;
		gap: var(--space-2);
		padding-left: var(--space-2);
		margin-top: var(--space-4);
	}
	:global(.tableProcess-label) {
		display: flex;
		align-items: center;
		margin-bottom: 0rem;
		margin-left: -var(--space-2);
		background: var(--surface-card);
		padding: var(--space-2);
	}

	:global(.tableProcess-label span) {
		color: #555;
	}
</style>
