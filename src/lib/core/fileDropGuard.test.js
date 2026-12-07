import { describe, it, expect, vi, afterEach } from 'vitest';
import { fileDrag, installFileDropGuard } from './fileDropGuard.svelte.js';

// The page-wide guard: a file dropped where no local target takes it is routed (never left to
// the browser, which would open the file in place of the app), and the overlay state follows
// the drag.
const fileEvent = (type, dataTransfer, init = {}) => {
	const e = new Event(type, { bubbles: true, cancelable: true });
	Object.defineProperty(e, 'dataTransfer', { value: dataTransfer });
	if ('relatedTarget' in init)
		Object.defineProperty(e, 'relatedTarget', { value: init.relatedTarget });
	return e;
};
const drag = (type, files = []) => ({
	types: ['Files'],
	items: [{ kind: 'file', type }],
	files,
	dropEffect: 'none'
});

let cleanup = null;
afterEach(() => {
	cleanup?.();
	cleanup = null;
	document.body.innerHTML = '';
});

describe('installFileDropGuard', () => {
	it('shows the overlay with the hint while a file is dragged, and routes the drop', () => {
		const onDrop = vi.fn();
		cleanup = installFileDropGuard(window, { onDrop });
		const panel = document.body.appendChild(document.createElement('aside'));

		panel.dispatchEvent(
			fileEvent('dragenter', drag('application/json'), { relatedTarget: document.body })
		);
		expect(fileDrag).toEqual({ active: true, hint: 'session' });

		const over = fileEvent('dragover', drag('application/json'));
		panel.dispatchEvent(over);
		expect(over.defaultPrevented).toBe(true); // the browser must not take the drop

		const files = [{ name: 's.json' }];
		const drop = fileEvent('drop', drag('application/json', files));
		panel.dispatchEvent(drop);
		expect(drop.defaultPrevented).toBe(true);
		expect(onDrop).toHaveBeenCalledWith(files);
		expect(fileDrag).toEqual({ active: false, hint: null });
	});

	it('stands aside over a local target, and leaves a drop it took alone', () => {
		const onDrop = vi.fn();
		cleanup = installFileDropGuard(window, { onDrop });
		const local = document.body.appendChild(document.createElement('div'));
		local.setAttribute('data-file-drop-target', '');
		local.addEventListener('drop', (e) => e.preventDefault()); // as canvasFileDrop does

		local.dispatchEvent(fileEvent('dragenter', drag('text/csv'), { relatedTarget: document.body }));
		expect(fileDrag.active).toBe(false);

		local.dispatchEvent(fileEvent('drop', drag('text/csv', [{ name: 'a.csv' }])));
		expect(onDrop).not.toHaveBeenCalled();
	});

	it('swallows the drop without routing it while canDrop says no', () => {
		const onDrop = vi.fn();
		cleanup = installFileDropGuard(window, { onDrop, canDrop: () => false });
		document.body.dispatchEvent(fileEvent('dragenter', drag('text/csv'), { relatedTarget: null }));
		expect(fileDrag.active).toBe(false);
		const drop = fileEvent('drop', drag('text/csv', [{ name: 'a.csv' }]));
		document.body.dispatchEvent(drop);
		expect(drop.defaultPrevented).toBe(true);
		expect(onDrop).not.toHaveBeenCalled();
	});

	it('clears the overlay when the drag leaves the window', () => {
		cleanup = installFileDropGuard(window, { onDrop: vi.fn() });
		document.body.dispatchEvent(fileEvent('dragenter', drag('text/csv'), { relatedTarget: null }));
		expect(fileDrag.active).toBe(true);
		document.body.dispatchEvent(fileEvent('dragleave', drag('text/csv'), { relatedTarget: null }));
		expect(fileDrag.active).toBe(false);
	});

	it('ignores internal app drags', () => {
		const onDrop = vi.fn();
		cleanup = installFileDropGuard(window, { onDrop });
		const internal = { types: ['application/x-ancir-drag'], items: [], files: [] };
		document.body.dispatchEvent(fileEvent('dragenter', internal));
		const drop = fileEvent('drop', internal);
		document.body.dispatchEvent(drop);
		expect(fileDrag.active).toBe(false);
		expect(drop.defaultPrevented).toBe(false);
		expect(onDrop).not.toHaveBeenCalled();
	});
});
