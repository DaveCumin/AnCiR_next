// @ts-nocheck
// Bookkeeping oracle, every registered plot type: after each edit route the live graph,
// hidden compute instances and plot axes equal a from-scratch build of the same state.
// The oracle and its rationale: src/test/bookkeepingOracle.svelte.js.
import { describe, it, beforeAll, afterAll } from 'vitest';
import { setupOracle, teardownOracle, runRoutes } from '$test/bookkeepingOracle.svelte.js';
import { PLOT_SPECS, buildPlotSpec } from '$lib/_demos/nodeCatalog.js';

beforeAll(setupOracle, 60_000);
afterAll(teardownOracle);

describe('bookkeeping equals a from-scratch build after every edit route (plot)', () => {
	for (const s of PLOT_SPECS) {
		it(
			s.type,
			async () => {
				await runRoutes(s.type, () => ({ kind: 'plot', id: buildPlotSpec(s).plotId }));
			},
			120_000
		);
	}
});
