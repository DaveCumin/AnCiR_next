// @ts-nocheck
// Bookkeeping oracle, every registered tableprocess type: after each edit route the live graph,
// hidden compute instances and plot axes equal a from-scratch build of the same state.
// The oracle and its rationale: src/test/bookkeepingOracle.svelte.js.
import { describe, it, beforeAll, afterAll } from 'vitest';
import { setupOracle, teardownOracle, runRoutes } from '$test/bookkeepingOracle.svelte.js';
import { TP_SPECS, buildTPSpec } from '$lib/_demos/nodeCatalog.js';

beforeAll(setupOracle, 60_000);
afterAll(teardownOracle);

describe('bookkeeping equals a from-scratch build after every edit route (tableprocess)', () => {
	for (const s of TP_SPECS) {
		it(
			s.name,
			async () => {
				await runRoutes(s.name, () => ({ kind: 'tableprocess', id: buildTPSpec(s).tpId }));
			},
			120_000
		);
	}
});
