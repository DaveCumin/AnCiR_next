// @ts-nocheck
// ROB-12: the only <svelte:boundary> was EmbeddedPlot's single-plot branch, so one node,
// workspace card, facet panel or hidden compute instance that threw while rendering unmounted
// everything above it. ErrorBoundary is the per-piece containment now used for each of those.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, fireEvent, within } from '@testing-library/svelte';
import { tick } from 'svelte';
import BoundaryHarness from './__fixtures__/BoundaryHarness.svelte';
import { notifications } from '$lib/core/notifications.svelte.js';

// errorReporter.js shows a given error once per 30 s (a module-level map with no reset), and
// both tests throw the same "A broke". Each test runs 10 minutes after the last on the
// reporter's clock, so the toast check does not depend on test order (it failed under
// --sequence.shuffle; test review 2026-12-18).
const realNow = Date.now.bind(Date);
let clockOffset = 0;
beforeEach(() => {
	clockOffset += 600_000;
	vi.spyOn(Date, 'now').mockImplementation(() => realNow() + clockOffset);
	notifications.list.length = 0;
	vi.spyOn(console, 'error').mockImplementation(() => {});
	globalThis.fetch = () => Promise.resolve(new Response('{}'));
});
afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe('ErrorBoundary', () => {
	it('contains a failing piece: it shows why, its sibling still renders, one toast says contained', () => {
		const a = { fail: true };
		const b = { fail: false };
		const { container, getByTestId, queryByTestId } = render(BoundaryHarness, { props: { a, b } });

		// Within the harness: the toast's own announcement fills the app's alert live region
		// (utils/announce.js), which lives on <body>.
		const box = within(container).getByRole('alert');
		expect(box.textContent).toMatch(/A couldn't be drawn/);
		expect(box.textContent).toMatch(/A broke/);
		expect(queryByTestId('A')).toBeNull();
		expect(getByTestId('B').textContent).toBe('B ok');

		const toast = notifications.list.find((n) => n.type === 'error');
		expect(toast.message).toMatch(/while drawing A/);
		expect(toast.message).toMatch(/It was contained/);
	});

	it('Try again re-mounts the content, which recovers once the cause is gone', async () => {
		const a = { fail: true };
		const { container, getByRole, getByTestId } = render(BoundaryHarness, {
			props: { a, b: { fail: false } }
		});
		a.fail = false;
		await fireEvent.click(getByRole('button', { name: 'Try again' }));
		await tick();
		expect(within(container).queryByRole('alert')).toBeNull();
		expect(getByTestId('A').textContent).toBe('A ok');
	});
});
