import { describe, it, expect, vi } from 'vitest';
import { canvasFileDrop, fileDragHint, fileDropLabel } from './canvasFileDrop.js';

// What a browser exposes DURING a drag: items with kind + type (MIME), never names or content.
const drag = (...types) => ({
	types: ['Files'],
	items: types.map((type) => ({ kind: 'file', type }))
});

describe('fileDragHint', () => {
	it('JSON files read as a session', () => {
		expect(fileDragHint(drag('application/json'))).toBe('session');
		expect(fileDragHint(drag('application/json', 'application/json'))).toBe('session');
	});

	it('CSV, TSV, text and Excel read as data', () => {
		for (const t of [
			'text/csv',
			'text/plain',
			'text/tab-separated-values',
			'application/vnd.ms-excel',
			'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
		])
			expect(fileDragHint(drag(t))).toBe('data');
	});

	it('data wins a mixed drag, as it wins the drop', () => {
		expect(fileDragHint(drag('application/json', 'text/csv'))).toBe('data');
	});

	it('no MIME type (a .ancir, an .awd) or an unknown one is unknown', () => {
		expect(fileDragHint(drag(''))).toBe('unknown');
		expect(fileDragHint(drag('application/octet-stream'))).toBe('unknown');
		expect(fileDragHint(drag('application/json', ''))).toBe('unknown');
	});

	it('MIME case does not matter', () => {
		expect(fileDragHint(drag('Application/JSON'))).toBe('session');
	});

	it('a drag with Files but no readable items is unknown; one without files is null', () => {
		expect(fileDragHint({ types: ['Files'], items: [] })).toBe('unknown');
		expect(
			fileDragHint({ types: ['text/plain'], items: [{ kind: 'string', type: 'text/plain' }] })
		).toBe(null);
		expect(fileDragHint(null)).toBe(null);
	});
});

describe('fileDropLabel', () => {
	it("names what the drop will do, in the app's own words", () => {
		expect(fileDropLabel('session')).toBe('Drop to load session');
		expect(fileDropLabel('data')).toBe('Drop a data file to import');
		expect(fileDropLabel('unknown')).toBe('Drop a data file or session');
		expect(fileDropLabel(null)).toBe('Drop a data file or session');
	});
});

describe('canvasFileDrop action', () => {
	const fileEvent = (type, dataTransfer) => {
		const e = new Event(type, { bubbles: true, cancelable: true });
		Object.defineProperty(e, 'dataTransfer', { value: dataTransfer });
		return e;
	};

	it('marks its node as a local drop target, passes the hint, and hands over the files', () => {
		const node = document.createElement('div');
		const onActive = vi.fn();
		const onDrop = vi.fn();
		const action = canvasFileDrop(node, { onActive, onDrop });
		expect(node.hasAttribute('data-file-drop-target')).toBe(true);

		node.dispatchEvent(fileEvent('dragenter', drag('application/json')));
		expect(onActive).toHaveBeenLastCalledWith(true, 'session');

		const files = [{ name: 's.json' }];
		const drop = fileEvent('drop', { ...drag('application/json'), files });
		node.dispatchEvent(drop);
		expect(drop.defaultPrevented).toBe(true);
		expect(onActive).toHaveBeenLastCalledWith(false, null);
		expect(onDrop).toHaveBeenCalledWith(files);

		action.destroy();
		expect(node.hasAttribute('data-file-drop-target')).toBe(false);
	});

	it('ignores internal app drags (no Files)', () => {
		const node = document.createElement('div');
		const onActive = vi.fn();
		canvasFileDrop(node, { onActive });
		node.dispatchEvent(fileEvent('dragenter', { types: ['application/x-ancir-drag'], items: [] }));
		expect(onActive).not.toHaveBeenCalled();
	});

	it('a target nested inside another owns the drag and the drop; the outer one stands down', () => {
		const outer = document.body.appendChild(document.createElement('div'));
		const inner = outer.appendChild(document.createElement('div'));
		const outerActive = vi.fn();
		const outerDrop = vi.fn();
		const innerDrop = vi.fn();
		const a = canvasFileDrop(outer, { onActive: outerActive, onDrop: outerDrop });
		const b = canvasFileDrop(inner, { onDrop: innerDrop });

		outer.dispatchEvent(fileEvent('dragenter', drag('text/csv')));
		expect(outerActive).toHaveBeenLastCalledWith(true, 'data');
		inner.dispatchEvent(fileEvent('dragenter', drag('text/csv')));
		expect(outerActive).toHaveBeenLastCalledWith(false, null);

		const files = [{ name: 'a.csv' }];
		inner.dispatchEvent(fileEvent('drop', { ...drag('text/csv'), files }));
		expect(innerDrop).toHaveBeenCalledTimes(1);
		expect(outerDrop).not.toHaveBeenCalled();
		a.destroy();
		b.destroy();
		outer.remove();
	});
});
