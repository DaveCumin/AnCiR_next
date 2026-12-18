import { expect } from 'vitest';
import * as matchers from '@testing-library/jest-dom/matchers';
expect.extend(matchers);

// happy-dom has no Web Animations API, and a Svelte transition (Modal's open, for one) calls
// element.animate(). Thirteen test files stubbed it themselves; one that did not
// (ImportData.emptyAndRagged) failed whenever its dialog opened with a transition, which
// depended on test order (--sequence.shuffle; test review 2026-12-18). Stubbed here once, the
// same way those files do, so no test depends on having remembered it.
if (typeof Element !== 'undefined') {
	Element.prototype.animate ??= () => ({
		finished: Promise.resolve(),
		cancel() {},
		onfinish: null
	});
}

// The Help menu and the node palette ask whether the handbook is there (a HEAD request for
// /handbook.html, utils/handbookLink.js). Under happy-dom that went to localhost:3000, where
// nothing listens, and filled the run's output with ECONNREFUSED. Answered here as "not
// there"; a test that needs the handbook stubs fetch itself.
if (typeof globalThis.fetch === 'function') {
	const realFetch = globalThis.fetch;
	globalThis.fetch = (input, init) => {
		const url = typeof input === 'string' ? input : (input?.url ?? String(input));
		if (/^\/handbook\.html|^https?:\/\/localhost(:\d+)?\/handbook\.html/.test(url)) {
			return Promise.resolve(new Response(null, { status: 404 }));
		}
		return realFetch(input, init);
	};
}
