// @ts-nocheck
// UX review 2026-12-18 D7: the open column menu drifted away from its field as the node grew
// (each ticked column adds rows above the field). While open, the menu follows its field, and
// inside a canvas node a move of the field within its node is handed to the canvas
// (`anchormoved`), which pans to keep the field where it was.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import { flushSync } from 'svelte';
import ColumnSelector from './ColumnSelector.svelte';

const rect = (top, left = 100, h = 24, w = 200) => ({
	top,
	left,
	bottom: top + h,
	right: left + w,
	width: w,
	height: h,
	x: left,
	y: top
});

afterEach(() => {
	cleanup();
	vi.useRealTimers();
	document.body.innerHTML = '';
});

describe('ColumnSelector menu follows its field', () => {
	it('re-anchors when the field moves, and reports a move within its node', () => {
		vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
		const node = document.createElement('div');
		node.className = 'workflow-node-wrapper';
		document.body.appendChild(node);
		const moves = [];
		node.addEventListener('anchormoved', (e) => moves.push(e.detail));
		let nodeTop = 100;
		let fieldTop = 200;
		node.getBoundingClientRect = () => rect(nodeTop, 80, 400, 260);

		render(ColumnSelector, { target: node, props: { multiple: true, value: [] } });
		const trigger = node.querySelector('.select-container').firstElementChild;
		trigger.getBoundingClientRect = () => rect(fieldTop);
		trigger.click();
		flushSync();
		vi.advanceTimersToNextFrame();
		const menu = () => document.querySelector('body > .dropdown');
		expect(menu().style.top).toBe('224px');

		// Rows added above the field inside the node: it moves down 60 px in the node.
		fieldTop = 260;
		vi.advanceTimersToNextFrame();
		flushSync();
		expect(moves).toEqual([{ dx: 0, dy: 60 }]);
		expect(menu().style.top).toBe('284px');

		// The whole node moves (a pan): the menu follows, nothing is reported.
		nodeTop = 140;
		fieldTop = 300;
		vi.advanceTimersToNextFrame();
		flushSync();
		expect(moves).toHaveLength(1);
		expect(menu().style.top).toBe('324px');
	});
});
