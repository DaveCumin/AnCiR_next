// A compute memo that survives a component unmount, plus dev-only instrumentation.
//
// THE PROBLEM
//
// Every analysis node computes inside its own component's $effect, guarded by a
// hash of its inputs:
//
//     let lastHash = '';
//     $effect(() => { if (getHash !== lastHash) { recompute(); lastHash = getHash; } });
//
// `lastHash` is a plain `let` in the component, so it dies with the component.
// Switching between the workflow and workspace views is an `{#if}` in
// +page.svelte: it destroys one whole component tree and builds the other, and
// NodeComputeHost mounts a hidden instance of every node that is not shown (so
// collapsing, expanding, hiding or selecting a node also swaps which instance
// computes it). Without a memo that outlives the instance, every such swap would
// start empty and recompute even though not one input changed.
//
// WHY NOT JUST PERSIST THE HASH
//
// Some nodes tried exactly that (`p.args._fitHash`) and had to give it up. Their
// stats panels — Cosinor's MESOR / amplitude / CIs, the fit nodes' R² and RMSE —
// live only in transient component state and are NOT saved with the session. A
// mount that skipped the fit because the persisted hash matched would leave the
// panel blank until something forced a recompute. Cosinor, FitFunction, TrendFit,
// RectangularWave and NonparametricRA all carry a comment saying so.
//
// That rules out seeding from a persisted hash. It does not rule out caching,
// which is what this module does: keep the hash AND the transient payload
// together, in memory, for the life of the session. A remount finds its own
// previous result and rehydrates the panel without recomputing. Nothing new is
// persisted, so a reopened session still computes once — correct, because the
// transient stats genuinely are not in the file.
//
// HOW A NODE USES IT
//
// Replace the declaration and leave the effect alone:
//
//     const memo = nodeMemo(p, 'tableprocess');   // instead of `let lastHash = ''`
//     $effect(() => { if (memo.hash !== getHash) { recompute(); memo.hash = getHash; } });
//
// `memo.hash` reads and writes the cache, so it is already populated on the
// second mount and the effect's own equality check does the skipping. Nodes that
// hold transient display state additionally store it (`memo.payload = data`) and
// restore it on mount.
//
// TWO INSTANCES AT ONCE
//
// The memo is keyed by node, not by component instance, and a node has two live
// instances whenever it is expanded on the canvas AND selected in the control
// panel. The guard above then lets the first instance to run claim the hash, and
// the second sees "already handled" and keeps its old panel. Fixed once, here,
// rather than per node: the payload is observable. Each instance follows it,
//
//     $effect(() => memo.follow(getHash, (cached) => { result = cached; }));
//
// and `apply` runs on every instance whose local state is behind, immediately
// when a payload for that hash is already cached (a remount rehydrating), and
// from a microtask when one is published later (the other instance finishing).
// The compute still runs once per hash; only the result fans out. The payload
// remembers the hash it was computed for, so a follower is never handed the
// previous hash's result while a new compute is in flight.
//
// A node whose compute is deferred (setTimeout, worker) claims the hash in its
// effect before starting; `has(hash)` is false until the result lands, which is
// what keeps a mount in that window from restoring stale data.
//
// A CLAIM OUTLIVES THE INSTANCE THAT MADE IT
//
// The deferred compute runs through createComputeRunner (asyncCompute.js), which
// drives the claim from start to finish through `begin`, `settle` and `release`
// below, whether or not the component that started it is still mounted. Before
// 2026-12-19 the result reached the memo only through an $effect of that component
// (`memo.payload = result`); a panel destroyed mid-compute (collapsed, a view
// switch, a delete and undo) never published, and its claim stayed behind with no
// result: the next instance found the hash "handled", neither computed nor
// restored, and showed placeholder stats until an input changed. Now:
//   - the run publishes the result itself (`settle`), so a waiting instance gets it
//     through `follow`;
//   - a result whose claim has moved on (newer inputs, the node deleted) is dropped;
//   - a failure releases the claim (`release`) and wakes every instance reading
//     `hash` that did not run that hash itself, so one of them computes and shows the
//     failure (the instance that failed is not woken: it would retry forever);
//   - while a run is in flight, it alone publishes for its hash (a new instance's
//     placeholder is not cached as the result), and a second instance asking for the
//     same inputs joins it instead of computing them again.
// A node that defers a synchronous compute to a microtask (to create output columns
// outside its effect) has the same window: it publishes from the microtask with
// `memo.settle(hash, { payload })`, which records nothing if the claim has moved on.
//
// SCOPE AND LIFETIME
//
// In memory only, cleared on session import because node ids are reused across
// sessions and a stale payload would be silently wrong. Keyed by node kind + id
// so table-processes and column-processes cannot collide.

import { untrack } from 'svelte';
import { createSubscriber } from 'svelte/reactivity';

/**
 * One node's entry. `payloadHash` is the hash `payload` was recorded under, so a
 * payload can be told apart from a hash that was merely claimed for a compute
 * still in flight. null until a payload is stored. `landed` counts the results a
 * run has settled into it, so a run can tell whether its inputs were delivered by
 * another instance after it asked.
 * @typedef {{hash: string, payload: any, payloadHash: string|null, landed: number}} Entry
 */
/** @type {Map<string, Entry>} */
const cache = new Map();

/**
 * Live followers per node: the mounted component instances waiting for a
 * payload. Deliberately NOT part of `cache`: memoClear/memoForget drop cached
 * results, but a follower belongs to a component that is still mounted and
 * unsubscribes itself on teardown.
 * @typedef {{hash: string, apply: (payload: any) => void, last: any}} Follower
 * @type {Map<string, Set<Follower>>}
 */
const followers = new Map();

/**
 * The run in flight per node (at most one: a newer run replaces it), keyed like
 * `cache` (or by the handle's local entry when the node is not memoised). Not part
 * of `cache` either: memoForget/memoClear drop results, not runs; a run whose entry
 * went away is dropped when it settles.
 * @typedef {{hash: string, owner: object, promise: Promise<any>, resolve: (r: any) => void}} Flight
 * @type {Map<any, Flight>}
 */
const flights = new Map();

/**
 * Per node, every handle whose `hash` some reaction is reading, with the function
 * that re-runs that reaction. A released claim wakes the ones that did not run it.
 * @type {Map<any, Set<{handle: object, update: () => void}>>}
 */
const watchers = new Map();

/** "This follower has applied nothing yet". Not undefined or null: both are legal payloads. */
const NONE = Symbol('none');

const DEV = import.meta.env?.DEV ?? false;

/**
 * Node identity for the cache. `p` is a TableProcess or Process instance; both
 * number their ids from 1 independently, hence the kind prefix.
 * @returns {string|null} null when the node has no id, which must never share a bucket.
 */
function keyFor(p, kind) {
	if (p == null || p.id == null) return null;
	return `${kind}_${p.id}`;
}

/** @returns {Entry} */
function freshEntry() {
	return { hash: '', payload: null, payloadHash: null, landed: 0 };
}

// Production always memoises. In dev this can be switched off from the console so
// a before/after measurement runs through identical instrumentation, rather than
// comparing two different builds:
//     await __computeMetrics.measure(() => appState.view = 'plots')
let memoEnabled = true;

/**
 * Hand every follower whose hash matches the published payload that payload,
 * from a microtask so `apply` never runs inside whichever effect published it
 * (a node's apply writes its own $state; running it inside another instance's
 * effect would make that effect depend on the reads). Re-checked at delivery:
 * the follower may have unsubscribed, or a newer payload may have superseded it.
 */
function publish(set, read) {
	for (const sub of set) {
		if (sub.hash !== read()?.payloadHash) continue;
		queueMicrotask(() => {
			if (!set.has(sub)) return;
			const e = read();
			if (!e || e.payloadHash !== sub.hash || e.payload === sub.last) return;
			sub.last = e.payload;
			sub.apply(e.payload);
		});
	}
}

/**
 * The per-node handle. `hash` is a drop-in replacement for the component-local
 * `lastHash`: same reads, same writes, but backed by a cache that outlives the
 * component.
 */
export function nodeMemo(p, kind) {
	const key = keyFor(p, kind);
	const label = DEV ? `${kind}:${p?.name ?? p?.displayName ?? '?'}` : '';
	// The unmemoised fallback. Used when the node has no id to key on, and when
	// memoisation is switched off for a measurement — in both cases this is a
	// plain per-instance entry, which is exactly the `let lastHash` it replaces.
	//
	// It must exist. An earlier version returned a constant '' whenever the cache
	// was unavailable, so the node could never record the hash it had just
	// handled: every compute wrote output columns, the input hash changed, and the
	// effect fired again forever. Reading back what was written is what terminates
	// the loop, cache or no cache.
	const local = freshEntry();
	const localFollowers = new Set();
	const usable = () => key != null && memoEnabled;
	/** Where reads come from: the shared entry (may not exist yet) or the local one. */
	const read = () => (usable() ? cache.get(key) : local);
	/**
	 * Where writes go. Always the local entry; also the shared one whenever the
	 * node has a key, memoised or not, so that switching memoisation back on
	 * finds what was written while it was off (the A/B measurement relies on it).
	 */
	const targets = () => {
		if (key == null) return [local];
		let shared = cache.get(key);
		if (!shared) cache.set(key, (shared = freshEntry()));
		return [local, shared];
	};
	const followerSet = () => {
		if (!usable()) return localFollowers;
		let set = followers.get(key);
		if (!set) followers.set(key, (set = new Set()));
		return set;
	};
	/** Where this node's run in flight and watchers are kept (see `flights`). */
	const slot = () => (usable() ? key : local);
	/** The last hash a run of THIS handle's runner was started for (see `release`). */
	let ranHash = null;
	/** Record `v` (computed for the current hash) and hand it to the followers. */
	const record = (v) => {
		for (const e of targets()) {
			e.payload = v;
			e.payloadHash = e.hash;
		}
		publish(followerSet(), read);
	};
	// A reaction reading `hash` re-runs when a claim it may be waiting on is released.
	const subscribe = createSubscriber((update) => {
		const where = slot();
		let set = watchers.get(where);
		if (!set) watchers.set(where, (set = new Set()));
		const w = { handle, update };
		set.add(w);
		return () => {
			set.delete(w);
			if (set.size === 0 && watchers.get(where) === set) watchers.delete(where);
		};
	});
	const handle = {
		get hash() {
			subscribe();
			return read()?.hash ?? '';
		},
		set hash(v) {
			// Count a compute only when this write actually CHANGES the recorded
			// hash. Several nodes mark the hash twice for a single run (the effect
			// claims it before dispatching, the compute function records it on
			// completion), and a second instance of the node re-marking the same hash
			// is not work either. Compare against what is stored, not against what
			// this instance happens to have seen. (Nodes no longer pin the hash on
			// mount to say "the saved outputs are still current": saved outputs are
			// never trusted, see NodeComputeHost.)
			const prev = read()?.hash;
			if (DEV && v !== prev) countCompute(label);
			for (const e of targets()) e.hash = v;
		},
		/**
		 * Transient display state that would otherwise be lost on unmount. With
		 * memoisation off this is per-instance and therefore always undefined on a
		 * fresh mount, so an A/B measurement exercises the real recompute path.
		 */
		get payload() {
			const e = read();
			return e && e.payloadHash != null ? e.payload : undefined;
		},
		set payload(v) {
			// Recorded under the CURRENT hash: nodes set the hash first (in the
			// effect that claims the compute, or just before storing the result).
			// Re-storing the same object under the same hash is not a publication;
			// a follower that has just applied a payload mirrors it straight back.
			const cur = read();
			if (cur && cur.payloadHash === cur.hash && cur.payload === v) return;
			// While a run is in flight for the current hash, only that run publishes for
			// it (`settle`): what an instance mirrors meanwhile is a placeholder or the
			// previous result, not the result for this hash.
			if (cur && flights.get(slot())?.hash === cur.hash) return;
			record(v);
		},
		/** True when a payload computed for exactly `hash` is cached. */
		has(hash) {
			const e = read();
			return !!e && e.hash === hash && e.payloadHash === hash;
		},
		/**
		 * Keep this component instance's local state in step with the shared
		 * payload for `hash`: `apply` runs now if that payload is already cached,
		 * and again (from a microtask) each time a payload for `hash` is
		 * published. Call from a $effect that reads the node's hash and return
		 * the unsubscribe as the effect's teardown; the effect then re-follows
		 * on every hash change.
		 * @returns {() => void} unsubscribe
		 */
		follow(hash, apply) {
			/** @type {Follower} */
			const sub = { hash, apply, last: NONE };
			const set = followerSet();
			set.add(sub);
			const e = read();
			if (e && e.hash === hash && e.payloadHash === hash) {
				sub.last = e.payload;
				untrack(() => apply(e.payload));
			}
			return () => set.delete(sub);
		},

		// --- The claim protocol, driven by createComputeRunner (asyncCompute.js) ---

		/**
		 * A run for `hash` is starting, by `owner` (the runner). Claims the hash and
		 * records the run as in flight, unless another runner already has `hash` in
		 * flight: then that run is returned, to be joined rather than repeated.
		 * @returns {{flight: Flight, joined: boolean, landed: number}}
		 */
		begin(hash, owner) {
			ranHash = hash;
			if (read()?.hash !== hash) handle.hash = hash;
			const landed = read()?.landed ?? 0;
			const current = flights.get(slot());
			if (current && current.hash === hash && current.owner !== owner) {
				return { flight: current, joined: true, landed };
			}
			let resolve;
			const promise = new Promise((r) => (resolve = r));
			const flight = { hash, owner, promise, resolve };
			flights.set(slot(), flight);
			return { flight, joined: false, landed };
		},
		/** The run `flight` is over (whatever its outcome). */
		end(flight) {
			if (flights.get(slot()) === flight) flights.delete(slot());
		},
		/** True when the claim is still for `hash`: its result is still wanted. */
		holds(hash) {
			return (read()?.hash ?? '') === hash;
		},
		/** True when a result for `hash` landed after `begin` returned `landed`. */
		landedSince(hash, landed) {
			const e = read();
			return !!e && e.hash === hash && e.payloadHash === hash && e.landed !== landed;
		},
		/**
		 * The run for `hash` succeeded: record its payload (if it has one) and hand it to
		 * every follower. Nothing happens if the claim has moved on.
		 * @param {string} hash
		 * @param {{payload?: any}} [result] omit for a node that keeps no payload (an
		 *   undefined payload is not recorded, as the nodes' own mirrors skip it)
		 * @returns {boolean} whether it was recorded
		 */
		settle(hash, result) {
			if (!handle.holds(hash)) return false;
			for (const e of targets()) e.landed++;
			// Undefined is "no result to show", which a node never mirrors either.
			if (result && result.payload !== undefined) {
				const cur = read();
				if (!(cur.payloadHash === hash && cur.payload === result.payload)) record(result.payload);
			}
			return true;
		},
		/**
		 * The run for `hash` failed: release the claim (only if it is still for `hash`;
		 * a newer claim stays) so a remount or the same inputs coming back compute
		 * again, and wake every instance reading `hash` whose runner did not run `hash`
		 * itself: one that was waiting for this result recomputes and shows the failure.
		 */
		release(hash) {
			if (!handle.holds(hash)) return;
			handle.hash = '';
			for (const w of [...(watchers.get(slot()) ?? [])]) {
				if (w.handle.ranHash() !== hash) w.update();
			}
		},
		/** The hash this handle's runner last started (internal, for `release`). */
		ranHash() {
			return ranHash;
		}
	};
	return handle;
}

/**
 * The mount-time decision for a node that computes in `onMount` as well as in its
 * $effect: rehydrate the previous result, or do the work.
 *
 * These nodes keep their whole result in transient component state (`result`,
 * `comparisonData`, `rayleighData`), so they could not simply skip a recompute —
 * the panel would come back blank. Handing them back the cached payload is what
 * makes skipping safe.
 *
 * @param memo     the node's handle from nodeMemo()
 * @param hash     the node's current input hash
 * @param restore  called with the cached payload when the work can be skipped
 * @param compute  called to do the work otherwise
 * @returns true if it computed, false if it restored. Mostly for tests.
 */
export function restoreOrCompute(memo, hash, restore, compute) {
	// A payload recorded under this exact hash. A hash that was only claimed (a
	// compute still in flight elsewhere) is not a hit; nor is the previous
	// hash's payload. A node whose result is legitimately null still stores
	// null, and null is a hit.
	if (memo.has(hash)) {
		restore(memo.payload);
		return false;
	}
	compute();
	return true;
}

/** Drop one node's entry (node deleted, or an invalidating rewire). */
export function memoForget(p, kind) {
	const key = keyFor(p, kind);
	if (key == null) return;
	cache.delete(key);
	// A run still in flight for the deleted node is not joined by a later instance (an
	// undo restores the node under the same id); when it lands its claim is gone, so
	// it is dropped.
	flights.delete(key);
}

/** Drop everything. Called on session import; node ids are reused across sessions. */
export function memoClear() {
	cache.clear();
	flights.clear();
}

/** Test seam. */
export function _memoSize() {
	return cache.size;
}

/** Test seam: one node's shared entry (undefined when it has none). */
export function _memoEntry(p, kind) {
	const key = keyFor(p, kind);
	return key == null ? undefined : cache.get(key);
}

/** Test seam: force the A/B switch. */
export function _setMemoEnabled(v) {
	memoEnabled = v;
}

/** Test seam: total computes counted since the last reset. DEV builds only. */
export function _computeCount() {
	return [...computeCounts.values()].reduce((n, c) => n + c, 0);
}

/** Test seam: clear the counter. */
export function _resetComputeCount() {
	computeCounts.clear();
}

// --- Dev-only instrumentation ----------------------------------------------
// `DEV` is a compile-time constant, so every `if (DEV)` block is dead code that
// Rollup strips from the production bundle.

/** @type {Map<string, number>} */
const computeCounts = new Map();
let lastComputeAt = 0;

function countCompute(label) {
	computeCounts.set(label, (computeCounts.get(label) ?? 0) + 1);
	lastComputeAt = performance.now();
}

if (DEV && typeof window !== 'undefined') {
	/**
	 * Time an action and count the recomputes it triggers.
	 *
	 * Counting alone is not enough — most node computes are async (`setTimeout`,
	 * `await`), so the action returns long before the work finishes. This waits
	 * until no new compute has started for `quietMs`, which is what makes the
	 * wall-clock figure mean "until the app went quiet" rather than "until the
	 * function returned".
	 */
	async function measure(action, { quietMs = 400, timeoutMs = 60000 } = {}) {
		computeCounts.clear();
		const t0 = performance.now();
		lastComputeAt = t0;
		await action();
		while (performance.now() - lastComputeAt < quietMs) {
			if (performance.now() - t0 > timeoutMs) break;
			await new Promise((r) => setTimeout(r, 50));
		}
		const rows = [...computeCounts.entries()]
			.map(([node, computes]) => ({ node, computes }))
			.sort((a, b) => b.computes - a.computes);
		const total = rows.reduce((n, r) => n + r.computes, 0);
		// Subtract the trailing quiet period: it is the detector's settling time,
		// not time the app spent working.
		const wallMs = Math.round(Math.max(0, lastComputeAt - t0));
		if (rows.length) console.table(rows);
		return { memo: memoEnabled ? 'ON' : 'OFF', computes: total, wallMs, rows };
	}

	window.__computeMetrics = {
		measure,
		/** Turn memoisation on or off, to measure the same action both ways. */
		memo(on) {
			memoEnabled = !!on;
			return `memo ${memoEnabled ? 'ON' : 'OFF'}`;
		},
		/** Run the same action with memo off, then on, and report both. */
		async compare(action, opts) {
			memoEnabled = false;
			const before = await measure(action, opts);
			memoEnabled = false;
			await measure(action, opts); // return to the starting view, still unmemoised
			memoEnabled = true;
			await measure(action, opts); // warm the cache
			await measure(action, opts); // back again, cache now warm
			const after = await measure(action, opts);
			return { before, after };
		},
		cacheSize: () => cache.size,
		clear: memoClear
	};
}
