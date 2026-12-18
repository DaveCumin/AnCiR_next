/**
 * Which parameter VALUES the parity fixtures actually exercise.
 *
 * A parity fixture proves an analysis agrees across languages **on the inputs that
 * fixture happens to use**, which is not the same as the analysis being right.
 *
 * That distinction cost real correctness. Cosinor had two fixtures and BOTH pinned
 * `useFixedPeriod: true` — the linear least-squares path, which cannot really go
 * wrong. The FREE-period path, the only analysis in the engine that needs a
 * nonlinear optimiser, had never been checked in any language. When a fixture was
 * finally written for it the Python port turned out to be badly broken: amplitude
 * 3.3 against a true 38, R² 0.09, on a clean 23.7 h rhythm JS recovered correctly.
 *
 * Nothing pointed at that hole beforehand. This module is the thing that would
 * have: for every analysis, which values of its enumerable parameters appear in
 * ANY fixture, and which never do.
 *
 * Scope is deliberately the ENUMERABLE parameters — booleans and select options.
 * Those are branches: each value is a different code path. Continuous parameters
 * (alpha, nPermutations, a period in hours) are not branches and listing them
 * would bury the signal.
 *
 * A parameter ABSENT from a fixture's args still exercises that parameter's
 * DEFAULT, because the runtime falls back to it. Counting absence as "nothing
 * covered" would report every default as a gap and make the report useless.
 */

/**
 * Enum options for a select, keyed by the arg it binds.
 *
 * `options` may be an inline literal (`options={['a','b']}`) or an imported
 * constant (`options={PADJUST_METHODS}`); the constant form must be FOLLOWED, not
 * skipped. That exact hole is why FDRCorrection and SurrogateTest shipped with no
 * MCP param notes — a guard that ignores what it cannot read reports good coverage
 * precisely where it has none.
 *
 * @param resolveIdent (name) => string[]|null, to look up an imported constant
 */
export function selectOptions(source, resolveIdent) {
	const out = {};
	for (const el of source.matchAll(/<AttributeSelect\b[\s\S]*?\/>/g)) {
		const block = el[0];
		const bind = /bind:value=\{([^}]*)\}/.exec(block);
		const param = bind && /\bargs\.([A-Za-z0-9_]+)/.exec(bind[1])?.[1];
		if (!param) continue;
		const literal = /options=\{?\[([^\]]*)\]/.exec(block);
		if (literal) {
			out[param] = [...literal[1].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]);
			continue;
		}
		const ident = /options=\{([A-Za-z0-9_$]+)\}/.exec(block);
		if (!ident) continue;
		// A constant in the component's own module script, else one it imports.
		const local = new RegExp(`(?:export\\s+)?const\\s+${ident[1]}\\s*=\\s*\\[([^\\]]*)\\]`).exec(
			source
		);
		const resolved = local
			? [...local[1].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1])
			: (resolveIdent?.(ident[1], source) ?? null);
		out[param] = resolved?.length ? resolved : { unresolved: ident[1] };
	}
	// Plain `<select bind:value={p.args.x}>` with `<option value=...>` children. Reading only
	// <AttributeSelect> skipped these, so twenty table processes (Interpolate's mode and method,
	// GroupComparison's design, BinnedData's aggregate, every permutation scheme, ...) reported
	// full coverage for parameters the guard never looked at.
	for (const el of source.matchAll(/<select\b[\s\S]*?<\/select>/g)) {
		const block = el[0];
		const head = block.slice(0, block.indexOf('<option') >>> 0);
		const bind = /bind:value=\{([^}]*)\}/.exec(head);
		const param = bind && /\bargs\.([A-Za-z0-9_]+)/.exec(bind[1])?.[1];
		if (!param || out[param]) continue;
		// A column picker (`sortOnId`, `xIN`) lists the session's columns: not an enumeration.
		if (/(Id|IN)$/.test(param)) continue;
		const values = [];
		for (const m of block.matchAll(/<option\s+value=(?:"([^"]*)"|'([^']*)'|\{([^}]*)\})/g)) {
			if (m[1] !== undefined || m[2] !== undefined) values.push(m[1] ?? m[2]);
			else {
				const lit = literalValue(m[3]);
				if (lit !== undefined) values.push(lit);
			}
		}
		const each = /\{#each\s+([A-Za-z0-9_$]+)\s+as\s+\w+\s*\(\s*\w+\.(\w+)\s*\)/.exec(block);
		if (each) {
			const listed = objectListValues(each[1], each[2], source, resolveIdent);
			if (listed) values.push(...listed);
			else {
				out[param] = { unresolved: each[1] };
				continue;
			}
		}
		if (values.length) out[param] = values;
	}
	return out;
}

/** A Svelte attribute expression that is a plain literal (`0.05`, `'a'`, `-1`), else undefined. */
function literalValue(expr) {
	const e = expr.trim();
	if (/^-?\d+(\.\d+)?(e-?\d+)?$/i.test(e)) return Number(e);
	const q = /^(['"])(.*)\1$/.exec(e);
	if (q) return q[2];
	if (e === 'true' || e === 'false') return e === 'true';
	return undefined;
}

/**
 * The `field` of every entry of `const IDENT = [{ field: 'a', ... }, ...]`, looked up in
 * `source` and then in the module it imports IDENT from; null when it cannot be read.
 */
function objectListValues(ident, field, source, resolveIdent) {
	const read = (text) => {
		const m = new RegExp(`(?:const|let)\\s+${ident}\\s*=\\s*\\[([\\s\\S]*?)\\n\\s*\\];?`).exec(
			text
		);
		if (!m) return null;
		const vals = [...m[1].matchAll(new RegExp(`\\b${field}\\s*:\\s*(['"])([^'"]*)\\1`, 'g'))].map(
			(x) => x[2]
		);
		return vals.length ? vals : null;
	};
	return read(source) ?? resolveIdent?.objectList?.(ident, source, read) ?? null;
}

/** Resolve `export const NAME = ['a','b']` from a $lib module imported by `source`. */
export function makeIdentResolver(readLibFile) {
	const moduleOf = (ident, source) => {
		const im = new RegExp(
			`import\\s*\\{[^}]*\\b${ident}\\b[^}]*\\}\\s*from\\s*['"]([^'"]+)['"]`
		).exec(source);
		if (!im || !im[1].startsWith('$lib/')) return null;
		return readLibFile(im[1].slice('$lib/'.length));
	};
	const resolve = (ident, source) => {
		const mod = moduleOf(ident, source);
		if (!mod) return null;
		const cm = new RegExp(`export\\s+const\\s+${ident}\\s*=\\s*\\[([^\\]]*)\\]`).exec(mod);
		return cm ? [...cm[1].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]) : null;
	};
	// An imported list of objects (`{#each WAVEFORMS as w (w.id)}`): `read` pulls the field.
	resolve.objectList = (ident, source, read) => {
		const mod = moduleOf(ident, source);
		return mod ? read(mod.replace(/export\s+const/g, 'const')) : null;
	};
	return resolve;
}

/**
 * Values each analysis's fixtures actually pass.
 * @returns {Map<string, Map<string, Set<any>>>} jsName -> param -> values seen
 */
export function valuesUsedByFixtures(fixtures) {
	const used = new Map();
	for (const fx of fixtures) {
		const name = fx.jsName;
		if (!name) continue;
		if (!used.has(name)) {
			const m = new Map();
			m.fixtureCount = 0;
			used.set(name, m);
		}
		const perParam = used.get(name);
		perParam.fixtureCount++;
		for (const [k, v] of Object.entries(fx.args ?? {})) {
			if (v === null || typeof v === 'object') continue;
			if (!perParam.has(k)) {
				const s = new Set();
				s.setBy = 0;
				perParam.set(k, s);
			}
			perParam.get(k).add(v);
			perParam.get(k).setBy++;
		}
	}
	return used;
}

/**
 * Enumerable values of `node` that no fixture reaches.
 *
 * @param node    manifest entry (static/nodes.json), for the declared params + defaults
 * @param options selectOptions() for that node's component
 * @param used    param -> Set of values this node's fixtures pass
 */
export function uncoveredValues(node, options, used) {
	const gaps = [];
	for (const p of node.params ?? []) {
		const explicit = used?.get(p.name);
		const seen = new Set(explicit ?? []);
		// Omitting a param runs it at the value a saved session without it is read with: the
		// manifest's `savedDefault` where a NEW node starts differently (newNodeArgs), else the
		// default. The fixtures call the analyses directly, as a saved session does, so an omitted
		// param never reaches a new node's value. Any fixture that omits it reaches that value,
		// even when others set it (this used to count the default only when NO fixture set the
		// param, so one `design: 'paired'` fixture hid every independent-groups one).
		const omittedBySome = !explicit || (explicit.setBy ?? 0) < (used?.fixtureCount ?? Infinity);
		const omitted = p.savedDefault !== undefined ? p.savedDefault : p.default;
		if (omittedBySome && omitted !== undefined) seen.add(omitted);

		const opt = options[p.name];
		let domain = null;
		if (typeof p.default === 'boolean') domain = [true, false];
		else if (Array.isArray(opt)) domain = opt;
		else if (opt && opt.unresolved) {
			gaps.push({ param: p.name, unresolvedOptions: opt.unresolved });
			continue;
		}
		if (!domain) continue; // continuous parameter — not a branch

		const missing = domain.filter((v) => !seen.has(v));
		if (missing.length) gaps.push({ param: p.name, missing });
	}
	return gaps;
}

/**
 * Enumerable parameter values no fixture reaches, as at 2026-07-28.
 *
 * A ratchet, in the same spirit as PYTHON_GAPS in runtimeCoverage.js: this list may
 * SHRINK but never GROW. Adding a parameter or an option without a fixture that
 * reaches it is then a deliberate, visible decision rather than a silent hole.
 *
 * The entries are not equally serious. `FitFunction.model` never reaching
 * `doublelogistic` or `rectangular`, and `RhythmicityAnalysis` never reaching the
 * `fft` or `correlogram` analyses or the Chi-squared and Enright periodograms, are
 * whole analyses that three languages claim to agree on and nothing has ever
 * compared. The optimiser-based ones (FitFunction, DoubleLogistic, RectangularWave)
 * are the same failure class as the cosinor bug above and should go first.
 */
export const PARAM_COVERAGE_GAPS = {
	// TrendFit's permutation p exists only in its panel (the headless node and its ports never
	// run the test), so no port can be compared. The other fit nodes' permutation tests are
	// ported exactly (2026-10-26) and reached by the *-perm-* fixtures.
	TrendFit: { permuteTest: [true], autoPermutations: [true], permutationStatistic: ['rmse'] }
};
