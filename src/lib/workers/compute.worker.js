// @ts-nocheck
// src/lib/workers/compute.worker.js
// Vite worker entry. Imports the same registry; task modules self-register on import.
import { getComputeTask } from './computeTasks.js';
import { restoreFromTransferable, prepareTransferable } from './workerTransfer.js';

// Side-effect imports: each heavy compute module registers itself on the registry.
// Keep this list synced with the modules that call registerComputeTask().
import '$lib/utils/cosinor.worker-task.js';
import '$lib/utils/smoothing.worker-task.js';
import '$lib/utils/periodogram.worker-task.js';
import '$lib/utils/movinganalysis.worker-task.js';
import '$lib/utils/fitFunction.worker-task.js';
import '$lib/utils/doublelogistic.worker-task.js';
import '$lib/utils/trendfit.worker-task.js';
import '$lib/utils/permutation.worker-task.js';

self.onmessage = (e) => {
	const { id, name, payload } = e.data ?? {};
	if (!id) return;
	let fn;
	try {
		fn = getComputeTask(name);
	} catch (err) {
		// Not registered in this worker: say so, so the pool can run it on the main thread
		// (where it may be registered) rather than reporting it as the task's own error.
		self.postMessage({ id, ok: false, notFound: true, error: String(err?.message ?? err) });
		return;
	}
	try {
		const args = restoreFromTransferable(payload);
		const result = fn(args);
		const transfers = [];
		const out = prepareTransferable(result, transfers);
		self.postMessage({ id, ok: true, result: out }, transfers);
	} catch (err) {
		// The error's NAME travels too: a TypeError here is a bug in the task, not a problem
		// with the user's data, and the node says so (see computeErrorMessage).
		self.postMessage({
			id,
			ok: false,
			error: String(err?.message ?? err),
			errorName: typeof err?.name === 'string' ? err.name : undefined
		});
	}
};

// Tell the pool the script loaded and is listening. An error from a worker that never
// sent a message means it failed to start, and the pool stops using workers.
self.postMessage({ ready: true });
