// @ts-nocheck
// A worker pool whose "workers" run the REAL compute.worker.js message handler on the
// main thread, with every message structured-cloned both ways exactly as postMessage
// would. Tests use it to run the app's above-the-gate path (workers/workerGate.js) end
// to end: the node or plot encodes its payload (workerPool.js), the worker script
// decodes, runs the task and encodes the reply, the pool decodes it.
//
// compute.worker.js talks to a global `self` (onmessage / postMessage). Under the test
// DOM `self` is the window, so the handler is captured once with `self` pointed at a
// private scope, and each call points `self` there again while the handler runs (it
// posts its reply synchronously).
import { setWorkerFactory, _resetWorkerPool } from '$lib/workers/workerPool.js';

const scope = { onmessage: null, postMessage: null };
let handler = null;

async function loadHandler() {
	if (handler) return handler;
	const prev = globalThis.self;
	globalThis.self = scope;
	scope.postMessage = () => {}; // the script's { ready: true } on load
	try {
		await import('$lib/workers/compute.worker.js');
	} finally {
		globalThis.self = prev;
	}
	handler = scope.onmessage;
	if (typeof handler !== 'function') throw new Error('compute.worker.js set no onmessage');
	return handler;
}

/**
 * How the loopback workers behave, set by installLoopbackWorkers:
 *   replyDelay(seq, msg): ms before task number `seq` (0-based, in posting order) answers.
 *     Null answers on the next timer tick. A delay that FALLS with `seq` makes later tasks
 *     answer first, which is how a test proves results are assembled by index and not by
 *     arrival.
 *   failTask(seq, msg): a message to make that task fail with (the task's own error, as a
 *     healthy worker reports a throw), or null to run it.
 */
let behaviour = { replyDelay: null, failTask: null };
let seq = 0;
let inFlight = 0;

/** What the loopback workers saw since the last install. */
export const loopbackStats = {
	/** Task names in the order they were posted. */
	posted: [],
	/** Posting numbers (`seq`) in the order their answers were delivered. */
	answered: [],
	/** The most tasks posted and not yet answered at any moment. */
	maxInFlight: 0
};

class LoopbackWorker {
	constructor() {
		this.onmessage = null;
		this.onerror = null;
		this.sent = 0;
		// The real script announces itself; the pool treats a worker as started once it
		// has sent any message.
		setTimeout(() => this.onmessage?.({ data: { ready: true } }), 0);
	}
	postMessage(msg) {
		this.sent++;
		const mySeq = seq++;
		loopbackStats.posted.push(msg?.name);
		inFlight++;
		loopbackStats.maxInFlight = Math.max(loopbackStats.maxInFlight, inFlight);
		const request = structuredClone(msg);
		const replies = [];
		const failure = behaviour.failTask?.(mySeq, request) ?? null;
		if (failure != null) {
			replies.push({ id: request.id, ok: false, error: String(failure), errorName: 'Error' });
		} else {
			const prev = globalThis.self;
			globalThis.self = scope;
			scope.postMessage = (reply) => replies.push(structuredClone(reply));
			try {
				handler({ data: request });
			} finally {
				globalThis.self = prev;
			}
		}
		const delay = Math.max(0, Number(behaviour.replyDelay?.(mySeq, request) ?? 0) || 0);
		setTimeout(() => {
			inFlight--;
			loopbackStats.answered.push(mySeq);
			for (const reply of replies) this.onmessage?.({ data: reply });
		}, delay);
	}
	terminate() {}
}

/** Every LoopbackWorker made since the last install, so a test can see the worker was used. */
export const loopbackWorkers = [];

/**
 * Route runComputeTask through the real worker script (call in beforeAll/beforeEach).
 * @param {{replyDelay?: Function|null, failTask?: Function|null}} [opts] see `behaviour`
 */
export async function installLoopbackWorkers({ replyDelay = null, failTask = null } = {}) {
	await loadHandler();
	loopbackWorkers.length = 0;
	behaviour = { replyDelay, failTask };
	seq = 0;
	inFlight = 0;
	loopbackStats.posted = [];
	loopbackStats.answered = [];
	loopbackStats.maxInFlight = 0;
	setWorkerFactory(() => {
		const w = new LoopbackWorker();
		loopbackWorkers.push(w);
		return w;
	});
}

/** Number of task messages the loopback workers received since install. */
export function loopbackTaskCount() {
	return loopbackWorkers.reduce((n, w) => n + w.sent, 0);
}

/** Back to the default pool (call in afterAll). */
export function uninstallLoopbackWorkers() {
	behaviour = { replyDelay: null, failTask: null };
	setWorkerFactory(null);
	_resetWorkerPool();
}
