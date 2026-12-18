#!/usr/bin/env python3
"""
How tight can each parity fixture's tolerance be?

For every fixture this finds the smallest tolerance on a decade ladder (0, 1e-15 ... 1e-3) at
which the Python leg passes, and (with --r) the R leg too, then lists every fixture whose
declared tolerance is looser than it needs to be by more than a factor of 10, and every one
that fails at its declared tolerance.

A loosened tolerance is a claim ("this is as close as the two languages can get, because ...").
The claim goes stale when the port improves, and a stale loose tolerance hides the next drift.
Run this after porting work and tighten what it reports.

    GEN_PARITY=1 npx vitest run src/lib/_parity/emitParity.svelte.test.js
    tools/.venv/bin/python tools/parity/probe_tolerances.py [--r] [--json out.json]

The R leg is probed by running tools/test_parity.R once per ladder value with
PARITY_TOL_FORCE set (about 40 s each), so --r takes several minutes.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
TOOLS = HERE.parent
sys.path.insert(0, str(TOOLS))

import test_parity as tp  # noqa: E402

LADDER = [0.0] + [10.0 ** e for e in range(-15, -2)]


def _declared(fx, leg):
    if leg == "r" and "rTolerance" in fx:
        return fx["rTolerance"]
    return fx.get("tolerance", tp.TOL)


def probe_python():
    js = tp._load_js_results()
    need = {}
    for fx in tp.FIXTURES["fixtures"]:
        need[fx["id"]] = None
        for tol in LADDER:
            try:
                tp._check_fixture({**fx, "tolerance": tol}, js)
            except AssertionError:
                continue
            need[fx["id"]] = tol
            break
    return need


def probe_r():
    need = {}
    for tol in reversed(LADDER):  # loosest first: a fixture failing there fails everywhere
        env = {**os.environ, "PARITY_TOL_FORCE": repr(tol)}
        out = subprocess.run(["Rscript", str(TOOLS / "test_parity.R")], env=env,
                             capture_output=True, text=True).stdout
        for m in re.finditer(r"^PASS\s+(\S+)", out, re.M):
            need[m.group(1)] = tol
    return need


def report(need, leg):
    loose, failing = [], []
    for fx in tp.FIXTURES["fixtures"]:
        if leg == "r" and "rFunc" not in fx:
            continue
        got, declared = need.get(fx["id"]), _declared(fx, leg)
        if got is None or got > declared:
            failing.append((fx["id"], declared, got))
        elif declared > 10 * max(got, 1e-15):
            loose.append((fx["id"], declared, got))
    print(f"\n== {leg}: {len(loose)} fixtures looser than needed by more than 10x")
    for i, d, g in loose:
        print(f"  {i}: declared {d:g}, passes at {g:g}")
    print(f"== {leg}: {len(failing)} fixtures failing at their declared tolerance")
    for i, d, g in failing:
        print(f"  {i}: declared {d:g}, needs {g}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--r", action="store_true", help="probe the R leg too (slow)")
    ap.add_argument("--json", help="write the per-fixture minimum tolerances here")
    a = ap.parse_args()
    res = {"python": probe_python()}
    report(res["python"], "python")
    if a.r:
        res["r"] = probe_r()
        report(res["r"], "r")
    if a.json:
        Path(a.json).write_text(json.dumps(res, indent=1))


if __name__ == "__main__":
    main()
