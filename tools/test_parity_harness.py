#!/usr/bin/env python3
"""
Checks on the parity HARNESS itself, so that a fixture cannot pass by comparing nothing.

test_parity.py (and test_parity.R) compare what each fixture names. Every way that list can be
empty, misspelt or out of date is a fixture that passes whatever the ports do. Past instances:

  - The R leg read `outputs` on tableProcessResult records, which keep `result`: it compared
    nothing on every such fixture (2026-10-09).
  - The emitter and test_parity.py checked compareArrays OR compareFields OR compareScalars,
    never two of them, so five autocorrelation fixtures that exist to pin the peak (peakLag,
    peakCorrelation, rhythmicityIndex) compared only their arrays (found 2026-12-18).
  - R compared text scalars (a util's `warning`) as numbers: NA equals NA, so any text passed.

Run with the rest: tools/.venv/bin/python -m pytest tools -q
"""

from __future__ import annotations

import hashlib
import json
import math
import re
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
PARITY_DIR = HERE / "parity"
FIXTURES_TEXT = (PARITY_DIR / "fixtures.json").read_text(encoding="utf-8")
FIXTURES = json.loads(FIXTURES_TEXT)
JS_PATH = PARITY_DIR / "js_results.json"

# The compare list each kind must declare (a kind compared as a whole tree needs none).
COMPARE_KEYS = {
    "tableProcess": ("compareOutputs",),
    "columnProcess": (),  # always compares its one `value` array
    "tableProcessResult": ("compareFields",),
    "timeColumn": ("compareArrays",),
    "pureUtil": ("compareArrays", "compareFields", "compareScalars"),
}
TREE_PLOT_FNS = {"actogramDownloadData", "correlogramDownloadData", "correlogramBands",
                 "histogramDownloadData"}


@pytest.fixture(scope="module")
def js():
    if not JS_PATH.exists():
        pytest.fail("tools/parity/js_results.json is missing; run "
                    "GEN_PARITY=1 npx vitest run src/lib/_parity/emitParity.svelte.test.js")
    return json.loads(JS_PATH.read_text())


def _declared(fx):
    keys = []
    for k in ("compareOutputs", "compareArrays", "compareFields", "compareScalars"):
        keys += fx.get(k, [])
    return keys


def test_fixture_ids_are_unique():
    ids = [f["id"] for f in FIXTURES["fixtures"]]
    dupes = sorted({i for i in ids if ids.count(i) > 1})
    assert not dupes, f"duplicate fixture ids (the later silently replaces the earlier): {dupes}"


def test_default_tolerance_is_strict():
    """The shared default. It was 1e-6 in Python while R used 1e-9; 1e-9 is what both pass."""
    assert FIXTURES["tolerance"] <= 1e-9


def test_every_fixture_declares_what_it_compares():
    empty = []
    for fx in FIXTURES["fixtures"]:
        kind = fx["kind"]
        if kind == "plotCompute" and fx.get("jsFn") in TREE_PLOT_FNS:
            continue
        need = COMPARE_KEYS.get(kind, ("compareArrays",) if kind == "plotCompute" else ())
        if need and not any(fx.get(k) for k in need):
            empty.append(fx["id"])
    assert not empty, f"fixtures that name nothing to compare: {empty}"


def test_js_results_are_from_this_fixtures_json(js):
    meta = js.get("__meta") or {}
    sha = hashlib.sha256(FIXTURES_TEXT.encode("utf-8")).hexdigest()
    assert meta.get("fixturesSha256") == sha, (
        "js_results.json was emitted from a different fixtures.json: re-run "
        "GEN_PARITY=1 npx vitest run src/lib/_parity/emitParity.svelte.test.js")
    ids = {f["id"] for f in FIXTURES["fixtures"]}
    recorded = set(js) - {"__meta"}
    assert ids == recorded, (f"missing: {sorted(ids - recorded)[:5]}, "
                             f"stale: {sorted(recorded - ids)[:5]}")


def test_every_declared_compare_key_was_recorded(js):
    """A key the JS record lacks compares None with None (Python) or is never looked at (R)."""
    missing = []
    for fx in FIXTURES["fixtures"]:
        rec = js.get(fx["id"]) or {}
        have = rec.get("result") if fx["kind"] == "tableProcessResult" else rec.get("outputs")
        for k in _declared(fx):
            if not isinstance(have, dict) or k not in have:
                missing.append(f"{fx['id']}.{k}")
    assert not missing, f"declared but not recorded by the emitter: {missing[:10]}"


def _has_value(v):
    if v is None:
        return False
    if isinstance(v, float) and math.isnan(v):
        return False
    if isinstance(v, str):
        return bool(v.strip())
    if isinstance(v, list):
        return any(_has_value(x) for x in v)
    if isinstance(v, dict):
        return any(_has_value(x) for x in v.values())
    return True


def test_an_all_blank_record_is_a_deliberate_refusal(js):
    """A fixture whose every compared value is blank checks only that the ports write nothing.
    That is a real check for a refusal, so it must say so (`recordValid` pins the refusal, or an
    `expectBlank` reason); otherwise it is a fixture whose input never reached the code under test."""
    silent = []
    for fx in FIXTURES["fixtures"]:
        rec = js.get(fx["id"]) or {}
        have = rec.get("result") if fx["kind"] == "tableProcessResult" else rec.get("outputs")
        keys = _declared(fx) or list((have or {}).keys())
        if any(_has_value((have or {}).get(k)) for k in keys):
            continue
        if fx.get("recordValid") or fx.get("expectBlank"):
            continue
        silent.append(fx["id"])
    assert not silent, f"fixtures that compare only blanks without saying why: {silent}"


def test_loosened_tolerances_are_explained():
    """A tolerance looser than 1e-7 is a claim about how far the languages can be apart. It must
    carry its reason (toleranceWhy / rToleranceWhy, or a note or _comment that discusses it)."""
    bare = []
    for fx in FIXTURES["fixtures"]:
        for key, why in (("tolerance", "toleranceWhy"), ("rTolerance", "rToleranceWhy")):
            t = fx.get(key)
            if t is None or t <= 1e-7:
                continue
            if fx.get(why) or fx.get("toleranceWhy"):
                continue
            text = " ".join(str(fx.get(k, "")) for k in ("note", "_comment"))
            if "toleran" not in text.lower():
                bare.append(f"{fx['id']}.{key}={t}")
    assert not bare, f"loosened tolerances with no stated reason: {bare}"


def test_known_divergences_name_a_port_bug():
    """A known divergence is either a reproduced PORT BUG, or an OPEN DECISION that names the
    vault's Known Issues item it waits on (e.g. "OPEN DECISION (C20, ...)"): a case where the
    app itself may be the one that is wrong, so neither side is changed until it is decided."""
    for fx in FIXTURES["fixtures"]:
        for leg, why in (fx.get("knownDivergence") or {}).items():
            assert leg in ("python", "r"), f"{fx['id']}: knownDivergence leg {leg!r}"
            decision = re.match(r"OPEN DECISION \([A-Z]+[0-9]+\b", why)
            assert "PORT BUG" in why or decision, \
                f"{fx['id']}: knownDivergence.{leg} must describe the bug or name the open decision"


def test_absolute_tolerances_are_explained():
    """`absTolerance` widens the comparison's absolute floor (1e-12): it must say why."""
    bare = [fx["id"] for fx in FIXTURES["fixtures"]
            if "absTolerance" in fx and not fx.get("absToleranceWhy")]
    assert not bare, f"absTolerance with no absToleranceWhy: {bare}"


def test_the_comparison_is_relative_below_one():
    """nums_match is relative with a 1e-12 floor. It used to be tol * max(1, |x|, |y|), absolute
    below 1, so a p-value of 1e-3 wrong in its 7th significant figure passed (a mutation of the
    Python Rayleigh p by 1e-8 relative survived, 2026-12-18)."""
    import test_parity as tp

    tp._ATOL[0] = tp.ATOL_DEFAULT
    assert tp.nums_match(1e-3, 1e-3 * (1 + 1e-10), 1e-9)
    # 1e-10 apart: inside the old absolute 1e-9, outside relative 1e-9 plus the 1e-12 floor.
    assert not tp.nums_match(1e-3, 1e-3 * (1 + 1e-7), 1e-9)
    assert tp.nums_match(0.0, 1e-13, 1e-9)
    assert not tp.nums_match(0.0, 1e-10, 1e-9)
    assert tp.nums_match(1e6, 1e6 + 1e-4, 1e-9)


def test_time_outputs_are_recorded(js):
    """The emitter lists time-column outputs (`timeOutputs`), which compare exactly: relative 1e-9
    of 1.7e12 ms is 1.7 s, and a port shifting every bin centre by 1 ms passed. Some fixture must
    carry the list, or the exact comparison has silently stopped applying."""
    timed = [k for k, v in js.items() if isinstance(v, dict) and v.get("timeOutputs")]
    assert len(timed) >= 20, f"only {len(timed)} records list timeOutputs"
    for k in timed:
        for key in js[k]["timeOutputs"]:
            assert key in js[k]["outputs"], f"{k}: timeOutputs names {key}, not recorded"
