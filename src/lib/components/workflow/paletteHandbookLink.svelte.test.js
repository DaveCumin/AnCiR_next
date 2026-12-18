// @ts-nocheck
// The palette's "Not sure which to use? Choosing a method" link (UX review 2026-12-18, U37):
// shown when the build ships the handbook, pointing at its method guide; absent otherwise.
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { render, fireEvent, cleanup } from '@testing-library/svelte';
import NodePalette from './NodePalette.svelte';
import { appConsts } from '$lib/core/core.svelte.js';
import { loadProcesses } from '$test/processRegistry.js';
import { loadPlots } from '$test/plotRegistry.js';
import { loadTableProcesses } from '$test/tableProcessRegistry.js';

beforeAll(async () => {
	appConsts.processMap = await loadProcesses();
	appConsts.tableProcessMap = await loadTableProcesses();
	appConsts.plotMap = await loadPlots();
});

async function openPalette() {
	const view = render(NodePalette, { props: {} });
	await fireEvent.click(view.getByTestId('palette-trigger'));
	return view;
}

describe('the palette links the handbook method guide', () => {
	afterEach(() => {
		cleanup();
		vi.unstubAllEnvs();
	});

	it('shown, opening the guide in a new tab, when the build ships the handbook', async () => {
		vi.stubEnv('VITE_HANDBOOK_SHIPPED', 'true');
		const { getByRole } = await openPalette();
		const link = getByRole('link', { name: 'Choosing a method' });
		expect(link.getAttribute('href')).toBe('/handbook.html#choosing');
		expect(link.getAttribute('target')).toBe('_blank');
	});

	it('absent when there is no handbook', async () => {
		vi.stubEnv('VITE_HANDBOOK_SHIPPED', '');
		const { queryByRole, getByTestId } = await openPalette();
		expect(getByTestId('palette-common-Cosinor')).toBeTruthy();
		expect(queryByRole('link', { name: 'Choosing a method' })).toBeNull();
	});
});
