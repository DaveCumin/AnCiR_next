// One registry entry per stored value, however many places render its button.
//
// A node's results panel is mounted more than once at a time: the canvas node
// and the control panel each mount the node component (and so each of its
// StoreValueButtons). Before this module every mounted button registered its
// own entry, so opening a Cosinor in the control panel added a second copy of
// every value under a `_2` name (removed again on close, and saved if the panel
// was open at save time). Formulas could pick the copy and lose it when the
// panel closed.
//
// Identity is the IDENTITY KEY `<owner>|<default name>`: the owner is the node
// or plot the button belongs to (provided by the node component through
// `provideStoredValueOwner`), the default name is the button's own default. Every
// button with the same key is a HOLDER of one entry; the entry stays while any
// holder is mounted and reads the first holder's getter. The key is saved with
// the entry, so a reloaded session's snapshot is claimed by exactly its button,
// whatever name the user has since given it.
//
// A button with no owner (rendered outside a node component, e.g. a unit test)
// gets an anonymous key of its own, so it behaves as a sole holder (the
// pre-claims behaviour); anonymous keys are never saved.
//
// THE NODE OWNS THE VALUE (2026-10-17). Buttons come and go while their node lives:
// a node collapsed on the canvas, a view switch, a node that is not the selected one
// in the plots view, a plot whose Data tab is closed (its buttons live only there),
// and the hand-over to the hidden compute instance (NodeComputeHost, 50 ms grace).
// Deleting the value whenever the last button unmounted broke every formula using
// it, and a renamed value came back under its default name. So when the last holder
// of a keyed value goes, the entry is RETAINED while its owner node or plot is still
// in the session: it keeps the last getter (a plot's getter reads the plot model, so
// it stays live; a node's getter reads its destroyed panel, so it is read once and the
// number kept, see lastGetter) plus a snapshot of the value as the fallback, exactly
// the state a saved session restores into. The next button to mount takes it back
// under the same name. Deleting the owner releases the value: at once when the buttons unmount
// after the deletion, and through `sweepStoredValueOwners` (driven by
// storedValueOwnerSweep.svelte.js) when no button was mounted at the time.
//
// A VALUE OF ONE SERIES (2026-10-28). A button whose value describes one input column
// names it as its `subject` (storedValueNames). Removing that series from the node
// unmounts the button for good, and the retained getter read the removed series' last
// results, so formulas kept using a number for data that was gone. The retained getter
// now reads missing (NaN) while the owner no longer uses its subject, and the number
// again once it does (an undo); the name, and every formula using it, are kept.

import { getContext, setContext } from 'svelte';
import { core, uniqueStoredValueName, propagateStoredValueRename } from './core.svelte.js';
import { ensureStoredValueOwnerSweep } from './storedValueOwnerSweep.svelte.js';
import { paramDiffWatcher } from './paramDiffWatcher.svelte.js';

const OWNER_CONTEXT = Symbol('storedValueOwner');

/**
 * Called once at the top of a node / plot component: every StoreValueButton it
 * renders (including inside snippets) registers under this owner. The id is read
 * when each button mounts.
 * @param {'tp'|'plot'} kind
 * @param {() => number|string|null|undefined} getId e.g. `() => p?.id`
 */
export function provideStoredValueOwner(kind, getId) {
	setContext(OWNER_CONTEXT, () => {
		const id = getId();
		return id == null || id === '' ? null : `${kind}:${id}`;
	});
}

/** The owner provided by the enclosing node component, or null. Component init only. */
export function storedValueOwner() {
	const g = getContext(OWNER_CONTEXT);
	return typeof g === 'function' ? (g() ?? null) : null;
}

let anonCounter = 0;
/** The identity key for a button: `<owner>|<base>`, or a fresh anonymous key. */
export function storedValueKey(owner, base) {
	return owner ? `${owner}|${base}` : `anon:${++anonCounter}`;
}

/** Anonymous keys identify one mounted button only; they are never saved. */
export function isPersistentStoredValueKey(key) {
	return typeof key === 'string' && key !== '' && !key.startsWith('anon:');
}

/** key -> Map(token -> { getter, source }); insertion order, first = active. */
const holders = new Map();
/** key -> last known name (verified on every read; renames move the entry). */
const nameCache = new Map();
/** Keys whose entry is held for its owner with no button mounted (see the header). */
const retained = new Set();

/** `tp:7` from `tp:7|cosinor_rmse_y`; null for an anonymous key. */
export function storedValueKeyOwner(key) {
	if (!isPersistentStoredValueKey(key)) return null;
	const i = key.indexOf('|');
	return i > 0 ? key.slice(0, i) : null;
}

/** Whether the node or plot an owner string names is in the session. */
export function storedValueOwnerAlive(owner) {
	const m = /^(tp|plot):(.+)$/.exec(owner ?? '');
	if (!m) return false;
	const list = m[1] === 'tp' ? core.tableProcesses : core.plots;
	return (list ?? []).some((o) => o != null && String(o.id) === m[2]);
}

/**
 * Whether the owner still uses `subject` (an input column id): false only when the owner is
 * found and positively does not (a node's x or y inputs, a plot's series columns); true
 * when it does, when there is no subject, or when the owner cannot tell.
 */
export function storedValueSubjectInUse(owner, subject) {
	if (subject == null || !(Number(subject) >= 0)) return true;
	const id = Number(subject);
	const m = /^(tp|plot):(.+)$/.exec(owner ?? '');
	if (!m) return true;
	if (m[1] === 'tp') {
		const tp = (core.tableProcesses ?? []).find((o) => o != null && String(o.id) === m[2]);
		const args = tp?.args;
		if (!args || args.yIN === undefined) return true;
		const ys = Array.isArray(args.yIN) ? args.yIN : [args.yIN];
		return ys.some((y) => Number(y) === id) || Number(args.xIN) === id;
	}
	const plot = (core.plots ?? []).find((o) => o != null && String(o.id) === m[2]);
	const data = plot?.plot?.data;
	if (!Array.isArray(data)) return true;
	const ids = (c) => [c?.refId, c?.id].filter((v) => v != null).map(Number);
	return data.some((d) => ids(d?.y).includes(id) || ids(d?.x).includes(id));
}

/**
 * What a retained value reads once its last button is gone. A plot's getter reads the plot
 * model, which outlives the button, so it is kept and stays live. A node's getter reads the
 * results its panel computed (`{@const yResult = ...}`, a snippet parameter, the panel's own
 * state): all of it belongs to the block being destroyed (the panel closing, or its results
 * giving way to a spinner while the node recomputes). Called later, such a getter reads
 * deriveds of a destroyed effect, which return their last value and make Svelte warn
 * `derived_inert` once the recompute has changed what they read (exemplar studies 02 and 70,
 * whose saved results show at once on load and are then recomputed, logged 44 and 3). So a
 * node's value is read ONCE here, while its button is being torn down (a teardown may still
 * read the panel), and the entry keeps that number; the node's next panel claims the value
 * back with a live getter. Call during the button's teardown only.
 * @param {string} key
 * @param {Function} getter
 * @param {unknown} fallback the entry's snapshot, for a getter that throws
 */
function lastGetter(key, getter, fallback) {
	if (typeof getter !== 'function' || !storedValueKeyOwner(key)?.startsWith('tp:')) return getter;
	let last;
	try {
		last = getter();
	} catch {
		last = fallback ?? NaN;
	}
	return () => last;
}

/** The getter a retained value reads: missing while its owner no longer uses its subject. */
function retainedGetter(key, getter, subject) {
	if (subject == null || typeof getter !== 'function') return getter;
	const owner = storedValueKeyOwner(key);
	return () => (storedValueSubjectInUse(owner, subject) ? getter() : NaN);
}

function snapshotOf(getter, fallback) {
	try {
		const v = getter?.();
		return typeof v === 'number' ? v : (fallback ?? NaN);
	} catch {
		return fallback ?? NaN;
	}
}

/**
 * The current name of the entry with this identity key, or null. Inside a
 * $derived it depends on that one entry while the cached name is right, and on
 * the whole registry only when it has to search (after a rename).
 */
export function storedValueNameForKey(key) {
	if (!key) return null;
	const cached = nameCache.get(key);
	if (cached != null && core.storedValues[cached]?.key === key) return cached;
	for (const [name, entry] of Object.entries(core.storedValues)) {
		if (entry?.key === key) {
			nameCache.set(key, name);
			return name;
		}
	}
	return null;
}

/**
 * The name of the entry with this identity key, for claiming (component mount, untracked):
 * storedValueNameForKey's answer, without its search of every entry per call. A session
 * with thousands of per-series values mounts thousands of buttons in one go, and each new
 * key searched all entries, once per legacy name too: O(values^2) (exemplar study 56 spent
 * over four minutes here, 2026-12-04). The search is now done once and indexed.
 *
 * The index lives until the current task's microtasks run (a flush mounts its buttons in one
 * synchronous stretch) and only while core.storedValues is the same object; every hit is
 * checked against the entry itself and a failed check searches again; this module's own
 * writes keep it up to date. Keyed entries are otherwise only added by a session load or an
 * undo, never inside a mount burst. Not for a $derived: the index hides from it the entries
 * it would otherwise depend on.
 */
function claimNameForKey(key) {
	if (!key) return null;
	const cached = nameCache.get(key);
	if (cached != null && core.storedValues[cached]?.key === key) return cached;
	let name = keyIndex().get(key);
	if (name != null && core.storedValues[name]?.key !== key) {
		scan = null;
		name = keyIndex().get(key);
	}
	if (name == null) return null;
	nameCache.set(key, name);
	return name;
}

/** { sv, map: key -> first name } over core.storedValues, or null (see claimNameForKey). */
let scan = null;
function keyIndex() {
	const sv = core.storedValues;
	if (scan && scan.sv === sv) return scan.map;
	const map = new Map();
	for (const [name, entry] of Object.entries(sv)) {
		const k = entry?.key;
		if (k && !map.has(k)) map.set(k, name);
	}
	if (scan === null) queueMicrotask(() => (scan = null));
	scan = { sv, map };
	return map;
}

/** After this module wrote `name`'s entry with identity key `key`: keep the index right. */
function indexWrite(name, key) {
	if (!scan) return;
	if (scan.sv !== core.storedValues) scan = null;
	else if (key && !scan.map.has(key)) scan.map.set(key, name);
}

const isStaticLeftover = (e) => !!e && typeof e.getter !== 'function' && !e.ref;
const family = (source) => String(source ?? '').split(/[\s(]/)[0];
const sameSnapshot = (a, b) => typeof a === 'number' && Number.isFinite(a) && a === b;

/**
 * A legacy session (saved before identity keys) saved with the control panel
 * open carries the panel's copy of each value as `<base>_N`: same node family,
 * same value. Once the base snapshot has been claimed, fold those copies into
 * it (formula references follow), so re-saving drops them. A value of the same
 * name from a different node only folds in if its snapshot is identical, which
 * is the case it would also be indistinguishable in.
 */
function absorbLegacyCopies(name, base, claimed) {
	for (let n = 2; `${base}_${n}` in core.storedValues; n++) {
		const dup = `${base}_${n}`;
		if (dup === name) continue;
		const e = core.storedValues[dup];
		if (!isStaticLeftover(e) || e.key) continue;
		if (family(e.source) !== family(claimed.source)) continue;
		if (!sameSnapshot(e.staticValue, claimed.staticValue)) continue;
		delete core.storedValues[dup];
		propagateStoredValueRename(dup, name);
	}
}

/**
 * Register a holder for `key`. Joins the live entry when there is one;
 * otherwise takes over this key's restored snapshot, then a snapshot saved under one
 * of the button's LEGACY default names (`legacyBases`, see below), then (legacy
 * sessions) a keyless snapshot of the default name, and only then creates a new name.
 *
 * Legacy default names (v82.34): a default name that embeds a column name used to
 * embed its internal name (`groupcmp_ttest_p_joined_483_38`, `cosinor_rmse_cosinory_5_7`)
 * and now embeds its display name (`groupcmp_ttest_p_amplitude`), so the identity key
 * changed. A button passes its old default names; an entry saved under
 * `<owner>|<legacy>` (or, older still, a keyless one under a legacy name) is claimed and
 * RE-KEYED to the new key. A value still under the legacy default name it was given (the
 * user never renamed it) also takes the PLAIN name a new value gets (David, 2026-10-25),
 * and every formula using it follows (adoptPlainName). A name the user chose is kept.
 * @returns {string} the entry's name
 */
export function claimStoredValue({
	key,
	base,
	legacyBases = [],
	getter,
	source = '',
	subject = null,
	token
}) {
	let hs = holders.get(key);
	if (!hs) holders.set(key, (hs = new Map()));
	hs.set(token, { getter, source, subject });
	const wasRetained = retained.delete(key);
	const persistent = isPersistentStoredValueKey(key);
	const keyed = (extra = {}) => ({ getter, source, ...(persistent ? { key } : {}), ...extra });

	let existing = claimNameForKey(key);
	if (existing == null && persistent) existing = rekeyLegacyEntry(key, base, legacyBases);
	if (existing != null) {
		const e = core.storedValues[existing];
		// A saved snapshot of this very key, or the entry its node held while no button
		// was mounted: bring it back to life with this button's getter.
		if (typeof e.getter !== 'function' || wasRetained) core.storedValues[existing] = keyed();
		return existing;
	}

	// Legacy snapshot of the default name (keyless: written before identity keys,
	// or by a button without an owner). Never another owner's keyed entry, never
	// a metric-port ref, never a live getter.
	const claimable = (e) => isStaticLeftover(e) && (!persistent || !e.key);
	let name = null;
	let claimedBase = base;
	for (const b of [base, ...legacyBases]) {
		if (claimable(core.storedValues[b])) name = b;
		else if (b in core.storedValues) {
			for (let n = 2; `${b}_${n}` in core.storedValues; n++) {
				if (claimable(core.storedValues[`${b}_${n}`])) {
					name = `${b}_${n}`;
					break;
				}
			}
		}
		if (name != null) {
			claimedBase = b;
			break;
		}
	}
	if (name != null) {
		const claimed = core.storedValues[name];
		core.storedValues[name] = keyed();
		if (persistent) absorbLegacyCopies(name, claimedBase, claimed);
		if (claimedBase !== base && isUnrenamedDefault(name, claimedBase)) {
			name = adoptPlainName(name, base);
		}
		// Names moved and entries went: search afresh next time.
		scan = null;
	} else {
		name = uniqueStoredValueName(base);
		core.storedValues[name] = keyed();
		indexWrite(name, persistent ? key : null);
	}
	nameCache.set(key, name);
	return name;
}

/**
 * Whether `name` is still the default `base` a value was given (or the `<base>_N` a clash
 * made of it), so the user never renamed it.
 */
function isUnrenamedDefault(name, base) {
	if (name === base) return true;
	return name.startsWith(`${base}_`) && /^\d+$/.test(name.slice(base.length + 1));
}

/**
 * Move a value saved under a pre-v82.34 default name to the plain default name `base` (made
 * unique as every new value's name is), rewriting every formula that uses it, and return the
 * new name. The app's own migration, not a user edit: the undo watcher's baseline follows
 * (paramDiffWatcher.followStoredValueRename), so it is never an undo step, and it is not an
 * operation, so it does not mark the session edited, exactly like the load's own migrations
 * (importJson marks the loaded session saved). It can run after the load has finished: a
 * value is claimed when its button first mounts.
 */
function adoptPlainName(name, base) {
	const plain = uniqueStoredValueName(base);
	if (plain === name) return name;
	core.storedValues[plain] = core.storedValues[name];
	delete core.storedValues[name];
	propagateStoredValueRename(name, plain);
	paramDiffWatcher.followStoredValueRename(name, plain);
	return plain;
}

/**
 * An entry saved under `<owner>|<legacy base>` for this key's owner: give it the new key,
 * and the plain name `base` when it still has the legacy default name (adoptPlainName), and
 * return its name; null when there is none. An entry a mounted button still holds under the
 * legacy key is left to that button.
 */
function rekeyLegacyEntry(key, base, legacyBases) {
	const owner = storedValueKeyOwner(key);
	if (!owner) return null;
	for (const lb of legacyBases) {
		if (lb == null || lb === '') continue;
		const oldKey = `${owner}|${lb}`;
		if (oldKey === key || holders.get(oldKey)?.size) continue;
		let name = claimNameForKey(oldKey);
		if (name == null) continue;
		scan = null;
		core.storedValues[name] = { ...core.storedValues[name], key };
		nameCache.delete(oldKey);
		retained.delete(oldKey);
		if (isUnrenamedDefault(name, lb)) name = adoptPlainName(name, base);
		nameCache.set(key, name);
		return name;
	}
	return null;
}

/** The anonymous-key entry has no `key` field; find it by the cached name. */
function nameOf(key) {
	if (isPersistentStoredValueKey(key)) return storedValueNameForKey(key);
	const cached = nameCache.get(key);
	return cached != null && cached in core.storedValues ? cached : null;
}

/** Track a holder's new getter; the entry follows when that holder is the active one. */
export function updateStoredValueClaim(key, token, getter, source = '') {
	const hs = holders.get(key);
	if (!hs || !hs.has(token)) return;
	const prev = hs.get(token);
	hs.set(token, { getter, source, subject: prev.subject });
	const name = nameOf(key);
	if (name == null) return;
	const entry = core.storedValues[name];
	if (entry?.getter === prev.getter || hs.keys().next().value === token) {
		if (entry.getter !== getter || entry.source !== source)
			core.storedValues[name] = { ...entry, getter, source };
	}
}

/** Anonymous holders keep their name locally across a rename (no key to search by). */
export function renameAnonymousClaim(key, newName) {
	if (!isPersistentStoredValueKey(key)) nameCache.set(key, newName);
}

/**
 * Drop a holder. The last one out removes the entry, but only while the entry is
 * still its live getter: a snapshot restored by a session load that happened
 * before this unmount is left alone.
 */
export function releaseStoredValue(key, token) {
	const hs = holders.get(key);
	if (!hs || !hs.has(token)) return;
	const gone = hs.get(token);
	hs.delete(token);
	const name = nameOf(key);
	const entry = name != null ? core.storedValues[name] : null;
	if (hs.size === 0) {
		holders.delete(key);
		if (!entry || entry.getter !== gone.getter) {
			nameCache.delete(key);
			return;
		}
		// The node still exists: it keeps the value (see the header).
		if (storedValueOwnerAlive(storedValueKeyOwner(key))) {
			const last = lastGetter(key, gone.getter, entry.staticValue);
			const kept = retainedGetter(key, last, gone.subject);
			core.storedValues[name] = {
				...entry,
				getter: kept,
				staticValue: snapshotOf(kept, entry.staticValue)
			};
			retained.add(key);
			ensureStoredValueOwnerSweep();
			return;
		}
		nameCache.delete(key);
		delete core.storedValues[name];
		return;
	}
	if (entry && entry.getter === gone.getter) {
		const next = hs.values().next().value;
		core.storedValues[name] = { ...entry, getter: next.getter, source: next.source };
	}
}

/**
 * Release every retained value whose node or plot is no longer in the session. Values a
 * button holds are left alone (their release handles them), and so are snapshots a
 * session load restored: only entries this module retained are swept.
 */
export function sweepStoredValueOwners() {
	for (const key of [...retained]) {
		if (holders.get(key)?.size) {
			retained.delete(key);
			continue;
		}
		if (storedValueOwnerAlive(storedValueKeyOwner(key))) continue;
		retained.delete(key);
		const name = storedValueNameForKey(key);
		nameCache.delete(key);
		if (name != null) delete core.storedValues[name];
	}
}

/** Test helper: how many buttons currently hold `key`. */
export function storedValueHolderCount(key) {
	return holders.get(key)?.size ?? 0;
}

/** Test helper: forget every holder (module state outlives a test's fresh core). */
export function resetStoredValueClaimsForTest() {
	holders.clear();
	nameCache.clear();
	retained.clear();
	scan = null;
}
