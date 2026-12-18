#!/usr/bin/env python3
"""
End-to-end SESSION parity — Python side.

Loads every session under static/sessions/{demos,classroom}/ (and the parity-only
sessions in tools/parity/sessions/) through
ancir_runtime.py (build columns → run table processes), then compares each
column's final data, by column id, against the JS engine's output
(tools/parity/session_js_results.json, written by the vitest emitter).

Workflow:
    GEN_SESSION_PARITY=1 npx vitest run src/lib/_parity/emitSessionParity.svelte.test.js
    tools/.venv/bin/python tools/test_session_parity.py        # summary + per-column diffs
    tools/.venv/bin/python tools/test_session_parity.py -v     # also list matching columns

This is the whole-session check that the Python port reproduces the JS engine for
real shipped sessions (one per node, plus the classroom lessons).
"""

from __future__ import annotations

import json
import math
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))

import ancir_runtime as rt  # noqa: E402

JS_RESULTS = HERE / "parity" / "session_js_results.json"
# tools/parity/sessions: parity-only sessions no demo covers (per-column time zones).
SESSION_DIRS = [ROOT / "static" / "sessions" / "demos",
                ROOT / "static" / "sessions" / "classroom",
                HERE / "parity" / "sessions"]
# Relative tolerance (absolute below 1). Was 1e-6; every session but the Shapiro-Wilk ones (see
# SESSION_TOLERANCE) agrees to 1e-12 or better (probed 2026-12-18).
TOL = 1e-9


def _is_nan(v):
    return v is None or (isinstance(v, float) and math.isnan(v))


def _num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def compare_column(js_col, py_values, tol=TOL):
    """Return (ok, reason). Category/time columns compare as strings; numeric
    columns within tolerance. None/NaN are equal to each other."""
    a = js_col["values"]
    b = py_values
    if b is None:
        return False, "python produced no data"
    if len(a) != len(b):
        return False, f"length {len(a)} vs {len(b)}"
    ctype = js_col.get("type")
    for i, (x, y) in enumerate(zip(a, b)):
        xm = x is None or (isinstance(x, float) and math.isnan(x))
        ym = y is None or (isinstance(y, float) and math.isnan(y))
        if xm and ym:
            continue
        if xm != ym:
            return False, f"index {i}: {x!r} vs {y!r} (one missing)"
        if ctype in ("category",):
            if str(x) != str(y):
                return False, f"index {i}: {x!r} vs {y!r}"
            continue
        # numeric / time: compare numerically when possible
        nx, ny = _num(x), _num(y)
        if _is_nan(nx) and _is_nan(ny):
            continue
        if nx is None or ny is None:
            # non-numeric (e.g. time ISO strings) — fall back to string equality
            if str(x) != str(y):
                return False, f"index {i}: {x!r} vs {y!r}"
            continue
        if _is_nan(nx) or _is_nan(ny):
            return False, f"index {i}: {x!r} vs {y!r} (one NaN)"
        # Relative, with a 1e-12 floor for values that should be 0 (as tools/test_parity.py).
        # It was tol * max(1, |x|, |y|): ABSOLUTE below 1, so every p-value was compared to
        # 1e-9 absolute and a small p could be wrong in its 4th significant figure and pass.
        # A time column (epoch ms) compares exactly: relative 1e-9 of 1.7e12 ms is 1.7 s, and a
        # port that moved every bin centre by a millisecond passed (mutation check, 2026-12-18).
        if ctype == "time":
            if nx != ny:
                return False, f"index {i}: {nx!r} vs {ny!r} (time, diff {abs(nx - ny):.3e} ms)"
            continue
        if abs(nx - ny) > tol * max(abs(nx), abs(ny)) + ATOL:
            return False, f"index {i}: {nx!r} vs {ny!r} (diff {abs(nx - ny):.3e})"
    return True, ""


def build_columns(session):
    raw = {}
    for k, v in session.get("rawData", {}).items():
        key = int(k) if str(k).lstrip("-").isdigit() else k
        raw[key] = v
    cols = {}
    for c in session.get("data", []):
        cid = c.get("id")
        cols[cid] = rt.Column(
            id=cid, name=c.get("name"), type=c.get("type", "number"),
            data=c.get("data"), raw_data=raw, time_format=c.get("timeFormat"),
            time_zone=c.get("timeZone"),
            bin_width=c.get("binWidth"), origin_time_ms=c.get("originTime_ms"),
            cuts_list=c.get("cutsList"), bin_anchor=c.get("binAnchor"),
            compression=c.get("compression"),
            ref_id=c.get("refId"), columns_index=None, processes=c.get("processes", []),
        )
    for col in cols.values():
        col.columns_index = cols
    return raw, cols


def blank_outputs(session, raw, cols):
    """Empty every analysis output column before the port runs.

    A saved session carries each output's last data, so a port that silently writes nothing
    (an arg it reads under the wrong name, an output it never writes) leaves that snapshot in
    place and the comparison passes. That hid four gaps until 2026-10-17: LongToWide (the port
    read args the node never had), the fit nodes' resid_<yId>, RhythmicityAnalysis's
    rhythmicityx / rhythmicityy_<yId> and GroupComparison's statistic / pvalue / effectSize.
    With the outputs blanked, a column matches only if the port computed it."""
    for tp in session.get("tableProcesses", []):
        for oid in ((tp.get("args") or {}).get("out") or {}).values():
            if isinstance(oid, dict):
                oid = oid.get("val")
            if isinstance(oid, int) and oid in cols and cols[oid].data in raw:
                raw[cols[oid].data] = []


def run_session(session):
    """Returns (columns_index, raw_data, errors[])."""
    raw, cols = build_columns(session)
    blank_outputs(session, raw, cols)
    stored = dict(session.get("storedValues", {}) or {})
    errors = []
    for tp in session.get("tableProcesses", []):
        try:
            rt.run_table_process(tp.get("name"), tp.get("args", {}), cols, raw, stored)
        except Exception as e:  # noqa: BLE001
            errors.append(f"TP {tp.get('name')}: {e}")
    return cols, raw, errors


def iter_sessions():
    for d in SESSION_DIRS:
        if not d.exists():
            continue
        for f in sorted(d.glob("*.json")):
            if f.name == "index.json":
                continue
            yield f.stem, f


# Sessions not compared, because the ports do not draw the app's random numbers (Known Issues
# C10): Random's Python port calls numpy's default_rng, and the noisy Simulate Data in
# learn-hidden-rhythm uses numpy's generator where the app draws from its seeded @stdlib
# minstd stream (utils/simulateSignal.js). Each entry stays until its node is in parity.
NONDETERMINISTIC = {"demo-tp-random", "learn-hidden-rhythm"}

ATOL = 1e-12

# Looser relative tolerance where the ports cannot match the app exactly.
# Each value is the measured residual rounded up one decade, not a guess. The former entries
# (Moving Analysis 1%, Rhythmicity Analysis 2%, Rectangular Wave 5%, Double Logistic 1e-3) were
# stale: all four agree to 1e-13 since the periodogram and optimiser ports were made exact, and
# a 5% allowance would have hidden almost any regression there.
#  - Shapiro-Wilk p-values: the Python port calls scipy.stats.shapiro, whose swilk routine
#    works in single precision, so p differs from the app (double precision Royston AS R94)
#    by up to 4e-8 absolute, and relatively more as p falls (measured 2026-12-18: 2e-4 at
#    p = 2e-4, 1.2e-3 at p = 1.2e-6). Every session with a Normality Test.
SESSION_TOLERANCE = {
    "demo-tp-normalitytest": 1e-2,
    "demo-workflow-stats-eda": 1e-3,
    "demo-workflow-stats-regression": 1e-3,
}

# Columns whose JS BASELINE is itself degenerate (a headless JS limitation, not a port bug),
# keyed by session and CANONICAL column name (the trailing `_<id>` suffix stripped, since demo
# regeneration reassigns ids).
#
# EMPTY since 2026-12-18. Wide To Long's `time` output (JS used to read it back as all-None) now
# reads its epoch ms in JS and matches the port, so the skip was hiding a column that passes.
# (The filterbyothercol `y` skip was removed 2026-07-02 for the same reason.)
SKIP_COLUMNS = {}


# Columns whose JS value is a MONTE CARLO quantity drawn from a PRNG the runtime does not
# reproduce. The port must emit NaN ("not computed") for them; the check REQUIRES that (a port
# that started inventing p-values would fail), and each exclusion is printed.
#
# EMPTY since 2026-10-04: the surrogate test's `pvalue` used to be here, but the ports now
# reproduce the app's seeded @stdlib minstd-shuffle generator bit for bit (SeededRNG /
# seeded_rng), so that column is compared like any other.
MONTE_CARLO_COLUMNS = {}


def _canonical_name(name):
    """Strip a trailing `_<digits>` suffix from a column name so skip keys
    survive demo regeneration (which reassigns the id embedded in the suffix)."""
    m = re.match(r"^(.*)_\d+$", name or "")
    return m.group(1) if m else name


def check_session(sid, path, js_results, verbose=False):
    if sid in NONDETERMINISTIC:
        return {"status": "skip", "reason": "non-deterministic (unseeded RNG)", "diffs": []}
    js = js_results.get(sid)
    # A session with no JS record (a new demo since the emitter last ran) or one whose JS run
    # failed is an error, not a skip: it used to pass silently, so a JS node that threw was
    # never compared at all.
    if js is None:
        return {"status": "error", "reason": "no JS result (re-run the session emitter)",
                "diffs": []}
    if not js.get("ok"):
        return {"status": "error", "reason": f"JS run failed: {js.get('error') or js.get('errors')}",
                "diffs": [], "errors": js.get("errors") or [js.get("error")]}
    if not js.get("columns"):
        return {"status": "error", "reason": "JS recorded no columns", "diffs": []}
    session = json.loads(path.read_text())
    try:
        cols, raw, errors = run_session(session)
    except Exception as e:  # noqa: BLE001
        return {"status": "error", "reason": str(e), "diffs": []}

    tol = SESSION_TOLERANCE.get(sid, TOL)
    skip_names = SKIP_COLUMNS.get(sid, set())
    mc_names = MONTE_CARLO_COLUMNS.get(sid, set())
    diffs = []
    excluded = []
    matched = 0
    for cid_str, js_col in js["columns"].items():
        cid = int(cid_str)
        if _canonical_name(js_col.get("name")) in skip_names:
            continue
        col = cols.get(cid)
        if _canonical_name(js_col.get("name")) in mc_names:
            vals = col.get_data() if col is not None else None
            if vals and all(_is_nan(_num(v)) for v in vals):
                excluded.append(js_col.get("name"))
            else:
                diffs.append((cid, js_col.get("name"),
                              f"Monte Carlo column must be NaN in the port, got {vals!r}"))
            continue
        try:
            py_values = col.get_data() if col is not None else None
        except Exception as e:  # noqa: BLE001
            diffs.append((cid, js_col.get("name"), f"python get_data raised: {e}"))
            continue
        ok, reason = compare_column(js_col, py_values, tol)
        if ok:
            matched += 1
        else:
            diffs.append((cid, js_col.get("name"), reason))

    status = "match" if not diffs and not errors else ("mismatch" if not errors else "tp-error")
    return {"status": status, "matched": matched, "total": len(js["columns"]),
            "errors": errors, "diffs": diffs, "excluded": excluded}


def main(argv):
    verbose = "-v" in argv
    js_results = json.loads(JS_RESULTS.read_text())
    rows = []
    for sid, path in iter_sessions():
        rows.append((sid, check_session(sid, path, js_results, verbose)))

    counts = {}
    for sid, r in rows:
        counts[r["status"]] = counts.get(r["status"], 0) + 1
        mark = {"match": "✓", "mismatch": "✗", "tp-error": "E", "error": "E", "skip": "-"}[r["status"]]
        detail = ""
        if r["status"] in ("mismatch", "tp-error"):
            detail = f"  ({r.get('matched')}/{r.get('total')} cols match)"
        print(f"  {mark} {sid:34} {r['status']}{detail}")
        for e in r.get("errors", []) or []:
            print(f"        ! {e}")
        for cid, name, reason in r.get("diffs", [])[:4]:
            print(f"        Δ col {cid} ({name}): {reason}")
        for name in r.get("excluded", []) or []:
            print(f"        ~ col {name}: Monte Carlo (seeded JS PRNG, not ported); "
                  "port reports NaN as required")

    print("\nsummary:", ", ".join(f"{k}={v}" for k, v in sorted(counts.items())))
    return 0 if counts.get("mismatch", 0) == 0 and counts.get("tp-error", 0) == 0 \
        and counts.get("error", 0) == 0 else 1


# pytest entry point: one test per session, so `pytest tools/` runs the whole-session check too.
# It used to be a script only, wired into no npm script and no test run.
try:
    import pytest

    _SESSIONS = list(iter_sessions())

    @pytest.fixture(scope="module")
    def _js_results():
        if not JS_RESULTS.exists():
            pytest.fail("tools/parity/session_js_results.json is missing; run "
                        "GEN_SESSION_PARITY=1 npx vitest run "
                        "src/lib/_parity/emitSessionParity.svelte.test.js")
        return json.loads(JS_RESULTS.read_text())

    @pytest.mark.parametrize("sid,path", _SESSIONS, ids=[s for s, _ in _SESSIONS])
    def test_session_parity(sid, path, _js_results):
        if sid in NONDETERMINISTIC:
            pytest.skip("Known Issues C10: the port does not draw the app's random numbers")
        r = check_session(sid, path, _js_results)
        assert r["status"] == "match", (
            f"{sid}: {r['status']} {r.get('reason', '')} errors={r.get('errors')} "
            f"diffs={r.get('diffs', [])[:4]}")

    def test_every_session_was_emitted(_js_results):
        """The JS record covers exactly the sessions on disk (no stale or missing ids)."""
        on_disk = {s for s, _ in _SESSIONS}
        assert on_disk - set(_js_results) == set(), "sessions with no JS record"
        assert set(_js_results) - on_disk == set(), "JS records for sessions no longer on disk"

    def test_tolerance_entries_are_real_sessions():
        on_disk = {s for s, _ in _SESSIONS}
        for table in (NONDETERMINISTIC, SESSION_TOLERANCE, SKIP_COLUMNS, MONTE_CARLO_COLUMNS):
            assert set(table) <= on_disk, f"entries for sessions that do not exist: {set(table) - on_disk}"
except ImportError:  # pragma: no cover
    pass


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
