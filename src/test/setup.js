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
