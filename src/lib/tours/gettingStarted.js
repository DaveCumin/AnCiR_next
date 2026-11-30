// gettingStarted.js — general, persona-agnostic hands-on walkthrough.
// Loaded on demand by tourRunner (import.meta.glob). Predicates read live app
// state so steps that ask the user to DO something auto-advance when done.
import { core, appState } from '$lib/core/core.svelte.js';
import {
	anyPlotStatus,
	axisHint,
	anyPlotInPortEl,
	sourceOutElForAxis,
	sourceColumnNameForAxis
} from '$lib/core/tourWiring.js';
import { iconHtml } from '$lib/icons/iconRegistry.js';
import { expandSection } from '$lib/components/views/collapsibleSections.svelte.js';

// Inline icon markup for the "Find on canvas" row button. Tour bodies render via
// {@html}, so the <Icon> component can't be used here — `iconHtml` pulls the same
// artwork from the shared icon registry as a string (single source of icons).
const processIconHtml = iconHtml('process');

// --- start screen + import-modal targets -------------------------------------
// The start screen is an overlay above everything (z-index 1100), so while it is up nothing on
// the canvas can be reached or rung. These let the tour walk the user through it and then follow
// the import route through the + menu. (The canvas add-data prompt, shown once the start screen is
// dismissed, opens the same import modal, so a user who clicks that instead still advances.)
const startScreenUp = () => !!document.querySelector('.start-inner');
const startCard = (re) =>
	[...document.querySelectorAll('.start-inner .primary-card')].find((b) =>
		re.test(b.textContent || '')
	) ?? null;

// NOTE on advance predicates: TourOverlay evaluates them inside a Svelte `$effect`, so they only
// re-run when a REACTIVE dependency changes. A predicate that merely queries the DOM is evaluated
// once and then never again, which silently strands the step. Hence `appState.importModalOpen`
// (a reactive mirror) and `core.data.length` below, and a click event for the tab.
const importModal = () => document.querySelector('[data-tour="import-data"]');
const importTab = (label) =>
	[...(importModal()?.querySelectorAll('.tab-btn') ?? [])].find(
		(b) => (b.textContent || '').trim() === label
	) ?? null;
const exampleItem = (re) =>
	[...(importModal()?.querySelectorAll('.example-item') ?? [])].find((b) =>
		re.test(b.textContent || '')
	) ?? null;

// The actogram the user just made (the tour creates one). Falls back to the most
// recent plot so the resize step still works if the type lookup ever changes.
function actogramPlot() {
	const plots = core.plots ?? [];
	return plots.find((p) => p.type === 'actogram') ?? plots[plots.length - 1] ?? null;
}

// The Width (px) / Height (px) row inside the control panel's "Figure" section (the old
// "Dimension" section was merged into it). Labels render as <span class="ci-label"> (the
// ControlInput component). Scoped to the panel so the Settings modal's Figure template, which
// has no pixel size, can never match, and no generic fallback: a ring on some other section
// would send the user to the wrong place, which is worse than no ring.
function figureSizeRowEl() {
	if (typeof document === 'undefined') return null;
	const label = [...document.querySelectorAll('.control-display .ci-label')].find(
		(el) => (el.textContent || '').trim() === 'Width (px)'
	);
	return label?.closest('.control-input-horizontal') ?? null;
}

// Captured when the resize step opens, so we can detect that the user actually
// changed the actogram's size (vs. its starting dimensions).
let resizeBaseline = null;

export const tour = {
	id: 'getting-started',
	name: 'Getting started',
	description: 'A short hands-on tour: load example data, plot an actogram, and style it.',
	estMinutes: 2,
	order: 1,
	steps: [
		{
			target: null,
			title: 'Welcome to AnCiR 👋',
			body: 'AnCiR helps you <strong>import, analyse and visualise</strong> time-series data. Let’s make your first plot together. It only takes a minute.',
			advance: { on: 'next' }
		},
		{
			// Only meaningful when the tour is launched with the start screen still up (e.g. from
			// the Help menu). Launching from the start screen's own tour band dismisses it, so the
			// predicate is already true and the overlay advances past this immediately.
			target: () => startCard(/blank canvas/i),
			placement: 'bottom',
			title: 'Start with a blank canvas',
			body: 'This is the start screen. Click <strong>“Start with a blank canvas”</strong> and we’ll build a session from scratch.',
			// Not part of the visible count when the start screen is already gone (the usual case:
			// launching from its tour band dismisses it). See TourOverlay's `visibleNumber`.
			ghost: () => !startScreenUp(),
			advance: { when: () => !startScreenUp() }
		},
		{
			// Highlight the + button, then follow the menu it opens so the ring lands on the
			// choices once they appear (resolveTarget re-runs after each click — see
			// TourOverlay onPointerUp).
			target: () =>
				document.querySelector('.palette-menu') ?? document.querySelector('.np-trigger'),
			placement: 'left',
			title: 'Add some data',
			body: 'Every session starts with data. Open the <strong>+</strong> menu and choose <strong>“Import file”</strong>. We’ll grab a ready-made example rather than hunting for a file.',
			beforeShow: () => {
				appState.view = 'canvas';
			},
			advance: { when: () => appState.importModalOpen }
		},
		{
			target: () => importTab('Examples'),
			placement: 'bottom',
			title: 'Use a built-in example',
			body: 'You can import your own CSV here, or paste a URL. For now click <strong>Examples</strong>; AnCiR ships with a dataset from every worked example.',
			// The tab exists as soon as the modal is open, which the previous step guaranteed, so the
			// listener binds successfully when this step is shown.
			advance: { event: 'click', target: () => importTab('Examples') }
		},
		{
			target: () => exampleItem(/Free-running period/i),
			placement: 'bottom',
			title: 'Pick a rhythm to plot',
			body: 'Choose <strong>“Free-running period”</strong> under <em>Rhythm &amp; circadian</em>: one clean activity rhythm that drifts a little each day. It makes a clear first actogram.',
			advance: { when: () => core.data.length > 0 }
		},
		{
			// Highlight the + button, then the palette once it opens.
			target: () =>
				document.querySelector('.palette-menu') ?? document.querySelector('.np-trigger'),
			placement: 'left',
			title: 'Add an actogram',
			body: 'Open the <strong>+</strong> menu and pick <strong>“Actogram”</strong>, the classic chronobiology plot. It starts empty; we’ll connect your data to it next.',
			beforeShow: () => {
				appState.view = 'canvas';
			},
			advance: { when: () => core.plots.length > 0 }
		},
		{
			target: null,
			dim: false,
			placement: 'screen-bottom',
			title: 'Connect data: the x axis',
			// The overlay rings the highlighted dots and animates a demo edge (see
			// `wire`). x first; advances as soon as x is wired.
			// The row is named from the data (the example's is "hour", a number of hours, not a
			// date and time), so the text matches what is on the node.
			body: () => {
				const name = sourceColumnNameForAxis('x', null);
				const row = name ? `the <strong>${name}</strong> row` : 'the time row';
				return axisHint(
					`The actogram has an <strong>x</strong> and a <strong>y</strong> input. Drag from the <strong>output dot</strong> at the right end of ${row} of your data node onto the highlighted <strong>x</strong> dot (x takes the times).`,
					name ?? 'the time row',
					'x',
					anyPlotStatus().xOk
				);
			},
			beforeShow: () => {
				appState.view = 'canvas';
			},
			wire: {
				from: () => sourceOutElForAxis('x', null),
				to: () => anyPlotInPortEl('x1')
			},
			advance: { when: () => anyPlotStatus().xOk }
		},
		{
			target: null,
			dim: false,
			placement: 'screen-bottom',
			title: 'Connect data: the y axis',
			body: () => {
				const name = sourceColumnNameForAxis('y', null);
				const row = name ? `the <strong>${name}</strong> row` : 'a values row';
				return axisHint(
					`Now drag from the dot on ${row} onto the <strong>y</strong> dot (the values to plot). The <strong>y</strong> shows a <strong>*</strong> because it can take several columns at once to overlay series.`,
					name ?? 'a values row',
					'y',
					anyPlotStatus().yOk
				);
			},
			beforeShow: () => {
				appState.view = 'canvas';
			},
			wire: {
				from: () => sourceOutElForAxis('y', null),
				to: () => anyPlotInPortEl('ys1')
			},
			advance: { when: () => anyPlotStatus().yOk }
		},
		{
			// Open the Data panel and point at its sections so the user knows where to
			// find everything later.
			target: () =>
				document.querySelector('.display-list') ?? document.querySelector('.view-container'),
			placement: 'right',
			title: 'Find everything here',
			body: `This is the <strong>Data</strong> panel. Everything in your session lives here, grouped into <strong>Data</strong> (your columns and sources), <strong>Nodes</strong> (analysis steps) and <strong>Plots</strong>. Click the ${processIconHtml} button on any row to jump to it on the canvas.`,
			beforeShow: () => {
				appState.showDisplayPanel = true;
				appState.currentTab = 'data';
			},
			advance: { on: 'next' }
		},
		{
			// Switch to the Workspace (plots) view so the user can focus on visuals.
			target: () => document.querySelector('.view-pair') ?? document.querySelector('nav'),
			placement: 'right',
			title: 'The Workspace',
			body: 'Switch to the <strong>Workspace</strong> to focus on your visuals. Drag plots to rearrange them, and resize from the corner handle. Use the two view buttons to flip between the <strong>Workflow</strong> (the wiring) and the <strong>Workspace</strong> (the plots).',
			beforeShow: () => {
				appState.view = 'plots';
				appState.showDisplayPanel = false;
			},
			advance: { on: 'next' }
		},
		{
			// Select the actogram, then have the user open the control panel from the
			// edge button so they learn where it lives. Starts from closed so the
			// "open" button is the target; advances once the panel is open.
			target: () => document.querySelector('.open-control-panel-icon-container'),
			placement: 'left',
			title: 'Open the control panel',
			body: 'With the actogram selected, open the <strong>control panel</strong> from this button on the right edge. It shows the selected plot’s properties.',
			beforeShow: () => {
				appState.view = 'plots';
				appState.showDisplayPanel = false;
				const act = actogramPlot();
				(core.plots ?? []).forEach((p) => (p.selected = p === act));
				appState.currentControlTab = 'properties';
				appState.showControlPanel = false;
			},
			advance: { when: () => appState.showControlPanel === true }
		},
		{
			// Control panel is open now; open its Figure section (collapsed by default), ring
			// the size row and advance once the user actually changes the width or height.
			target: () => figureSizeRowEl(),
			placement: 'left',
			title: 'Style it: resize',
			body: 'The <strong>control panel</strong> shows the actogram’s properties. Its size is under <strong>Figure</strong>, which we have opened for you. Try changing <strong>Width (px)</strong> or <strong>Height (px)</strong> and watch the plot update.',
			beforeShow: () => {
				expandSection('Figure');
				appState.view = 'plots';
				appState.showDisplayPanel = false;
				const act = actogramPlot();
				(core.plots ?? []).forEach((p) => (p.selected = p === act));
				appState.showControlPanel = true;
				appState.currentControlTab = 'properties';
				resizeBaseline = act ? { w: act.width, h: act.height } : null;
			},
			advance: {
				when: () => {
					const act = actogramPlot();
					if (!act || !resizeBaseline) return false;
					return act.width !== resizeBaseline.w || act.height !== resizeBaseline.h;
				}
			}
		},
		{
			// Where the results are and how to keep them, so the tour does not end on a resize.
			target: () => document.querySelector('[data-testid="nav-save-session"]'),
			placement: 'right',
			title: 'Read the result, then save',
			body: 'The plot is your result. An analysis such as <strong>Cosinor</strong> or <strong>Periodogram</strong> shows its numbers on its node and in the control panel’s <strong>Data</strong> tab. To keep a figure, use <strong>Save plot</strong> at the top of the control panel (PNG or SVG). To keep everything (data, wiring and plots), save the session with this button.',
			beforeShow: () => {
				appState.showNavbar = true;
			},
			advance: { on: 'next' }
		},
		{
			target: null,
			title: 'You did it! 🎉',
			body: 'You loaded an example dataset, plotted an actogram, wired it up, resized it, and saw where to save. Double-click any node to edit it, and explore the <strong>+</strong> menu for analyses like <strong>Cosinor</strong> and <strong>Periodogram</strong>. A new node lands to the right of the node you have selected, ready to wire. You can reopen this tour anytime from the <strong>?</strong> menu.',
			advance: { on: 'next' }
		}
	]
};
