#!/usr/bin/env python3
"""
JS↔Python parity tests.

For every fixture in tools/parity/fixtures.json this runs the analysis through
ancir_runtime.py and asserts the result matches the JS engine's output
(tools/parity/js_results.json) within tolerance — the cross-language check that
the Python port has NOT drifted from the JS source of truth.

The JS emitter also writes the (possibly seeded-generated) INPUT data into
js_results.json, so this side analyses the identical numbers.

Workflow:
    GEN_PARITY=1 npx vitest run src/lib/_parity/emitParity.svelte.test.js
    tools/.venv/bin/python -m pytest tools/test_parity.py -q
    # or: tools/.venv/bin/python tools/test_parity.py   (plain PASS/FAIL list)

Add a case by appending to fixtures.json and re-running the emitter.
"""

from __future__ import annotations

import json
import math
import os
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import ancir_runtime as rt  # noqa: E402

PARITY_DIR = HERE / "parity"
FIXTURES = json.loads((PARITY_DIR / "fixtures.json").read_text())
TOL = FIXTURES.get("tolerance", 1e-9)
# PARITY_TOL_FORCE=<x> runs EVERY fixture at tolerance x, ignoring its own: a probe for how
# tight each fixture can be (tools/parity/probe_tolerances.py), never for a normal run.
TOL_FORCE = os.environ.get("PARITY_TOL_FORCE")
# The absolute floor of the comparison (see nums_match): 1e-12, or the fixture's own
# `absTolerance` (outputs whose scale is set by another quantity, such as residuals), and 0 when
# the fixture's tolerance is 0 (an exactness claim). Set per fixture by _check_fixture.
ATOL_DEFAULT = 1e-12
_ATOL = [ATOL_DEFAULT]


# --- helpers ----------------------------------------------------------------

def _is_nan(v):
    return v is None or (isinstance(v, float) and math.isnan(v))


def _decode_inf(v):
    """The emitter writes +-Infinity as the strings "Infinity" / "-Infinity" (JSON has no
    infinity, and a bare null would read as NaN). Turn them back into floats."""
    if isinstance(v, str) and v in ("Infinity", "-Infinity"):
        return math.inf if v == "Infinity" else -math.inf
    if isinstance(v, list):
        return [_decode_inf(x) for x in v]
    if isinstance(v, dict):
        return {k: _decode_inf(x) for k, x in v.items()}
    return v


_JS_RESULTS = None


def _load_js_results():
    """Read js_results.json once per run. It is large, and reading it again for each of several
    hundred fixtures took most of this file's three minutes."""
    global _JS_RESULTS
    if _JS_RESULTS is None:
        _JS_RESULTS = _decode_inf(json.loads((PARITY_DIR / "js_results.json").read_text()))
    return _JS_RESULTS


def _missing_cell(v):
    """None or blank text: both the app's missing value (stats.js isInvalidValue)."""
    return v is None or (isinstance(v, str) and v.strip() == '')


def nums_match(x, y, tol):
    # Blank text and None are one missing value. A port reads a number column's blank text as
    # None, as the app does when it loads a session (core/numericTextMigration.js), while a JS
    # kernel run on raw fixture input echoes the '' it was given (Interpolate's x).
    if _missing_cell(x) and _missing_cell(y):
        return True
    # A category output (Correlation's var_i / var_j) compares as text.
    if isinstance(x, str) or isinstance(y, str):
        return str(x) == str(y)
    if _is_nan(x) and _is_nan(y):
        return True
    if _is_nan(x) or _is_nan(y):
        return False
    if math.isinf(x) or math.isinf(y):
        return x == y
    # Relative, plus a small absolute floor for values that should be 0 (rounding noise of
    # order 1e-16 differs between languages). It used to be tol * max(1, |x|, |y|), which is
    # ABSOLUTE below 1: every p-value, correlation and proportion was compared to 1e-9 absolute,
    # so a p of 1e-4 could be wrong in its 5th significant figure and pass.
    return abs(x - y) <= tol * max(abs(x), abs(y)) + _ATOL[0]


def arrays_match(a, b, tol):
    if a is None or b is None or len(a) != len(b):
        return False, f"length {None if a is None else len(a)} vs {None if b is None else len(b)}"
    for i, (x, y) in enumerate(zip(a, b)):
        if not nums_match(x, y, tol):
            return False, f"index {i}: {x!r} vs {y!r}"
    return True, ""


def resolve_tokens(value, id_map):
    if isinstance(value, str) and value.startswith("@"):
        ref = value[1:]
        if ref not in id_map:
            raise KeyError(f"unknown input ref @{ref}")
        return id_map[ref]
    if isinstance(value, list):
        return [resolve_tokens(v, id_map) for v in value]
    if isinstance(value, dict):
        # A KEY may name an input too (Join Data's `pairing: {"@b": -1}`), as its column id.
        return {(str(id_map[k[1:]]) if k.startswith("@") and k[1:] in id_map else k):
                resolve_tokens(v, id_map) for k, v in value.items()}
    return value


# --- build runtime columns from the emitter's INPUT data --------------------

def _build_cols(js):
    """js['inputs'] is { ref: { type, values } } (written by the JS emitter)."""
    raw_data, cols, id_map = {}, {}, {}
    next_id = 1
    for ref, spec in js["inputs"].items():
        cid = next_id
        next_id += 1
        id_map[ref] = cid
        raw_data[cid] = list(spec["values"])
        cols[cid] = rt.Column(id=cid, name=spec.get("name", ref),
                              type=spec.get("type", "number"), data=cid, raw_data=raw_data,
                              time_zone=spec.get("timeZone"))
    return raw_data, cols, id_map, next_id


# --- runners ----------------------------------------------------------------

def run_column_process(fx, js):
    # `columns` fixtures: other columns the process reads by id (Remove Trend's x column),
    # recorded by the emitter as `inputs` and named in args as "@ref".
    cols, args = {}, fx.get("args", {})
    if js.get("inputs"):
        _raw, cols, id_map, _next = _build_cols(js)
        args = resolve_tokens(args, id_map)
    out = rt.run_column_process(fx["pyFunc"], list(js["input"]), args, cols)
    return {"value": list(out)}


def run_table_process(fx, js):
    raw_data, cols, id_map, next_id = _build_cols(js)
    args = resolve_tokens(fx["args"], id_map)

    # The JS engine auto-allocates outputs; the Python runtime reads ids from
    # args['out']. Register BOTH a static key (e.g. 'cosinorx') and the per-y
    # dynamic key (e.g. 'cosinory_<yid>'); the TP writes whichever it looks up.
    y_ids = args.get("yIN", [])
    if not isinstance(y_ids, list):
        y_ids = [y_ids]
    out_ids = {}
    args.setdefault("out", {})
    for k in fx.get("compareOutputs", []):
        static_id, dyn_id = 1000 + next_id, 2000 + next_id
        next_id += 1
        # A key naming an input (`joined_@temp`) is that input's per-input out key.
        # `@{ref}` delimits a ref followed by more key text (`@{y}_period`).
        args["out"][re.sub(r"@\{(\w+)\}|@(\w+)",
                           lambda m: str(id_map[m.group(1) or m.group(2)]), k)] = static_id
        for yid in y_ids:
            args["out"][f"{k}_{yid}"] = dyn_id
            # Split names its outputs the other way round, "<yId>_<segment>"
            # (Split.svelte:103), so register that form too or it is untestable.
            args["out"][f"{yid}_{k}"] = dyn_id
        for oid, nm in ((static_id, k), (dyn_id, f"{k}_dyn")):
            cols[oid] = rt.Column(id=oid, name=nm, type="number", data=oid, raw_data=raw_data)
        out_ids[k] = (static_id, dyn_id)

    # Every other out key the fixture lists as -1 gets a column too, as the JS TableProcess
    # allocates one for each: a node that writes only with its x output wired (Cosinor,
    # FitFunction, RectangularWave, DoubleLogistic, TrendFit) must see it wired here as well.
    for k, v in list(args["out"].items()):
        if v == -1:
            oid = 3000 + next_id
            next_id += 1
            args["out"][k] = oid
            cols[oid] = rt.Column(id=oid, name=k, type="number", data=oid, raw_data=raw_data)

    fn = getattr(rt, f"tp_{fx['pyFunc']}", None)
    if fn is None:
        raise AssertionError(f"no Python tp_{fx['pyFunc']} in ancir_runtime")
    # `storedValues` ({key: value}) arrive in the saved-session entry shape, as the app saves
    # them, so the port's own unwrapping is exercised too.
    stored = {k: {"staticValue": v} for k, v in (fx.get("storedValues") or {}).items()}
    valid = fn(args, cols, raw_data, stored)
    if "valid" in js:
        # A `recordValid` fixture pins the node's validity itself (a refusal, typically).
        assert bool(valid) == js["valid"], \
            f"{fx['id']}: Python tp_{fx['pyFunc']} valid={bool(valid)}, JS valid={js['valid']}"
    else:
        assert valid, f"{fx['id']}: Python tp_{fx['pyFunc']} returned invalid"

    # Compare what the column READS (getData on the JS side), not what it stores: a 'bin'
    # column stores bin starts and reads bin centres.
    outputs = {}
    for k, (static_id, dyn_id) in out_ids.items():
        oid = dyn_id if raw_data.get(dyn_id) else static_id
        outputs[k] = cols[oid].get_data() if raw_data.get(oid) is not None else None
        # A refused node writes nothing; the JS output column then reads back empty.
        # So does a valid node that wrote nothing for this key (e.g. a non-binary outcome).
        if outputs[k] is None and (js.get("valid") is False or js["outputs"].get(k) == []):
            outputs[k] = []
    return outputs


def run_plot_compute(fx, js):
    """Call a plot-compute function (compute_fft / compute_autocorrelation) with
    the SAME seeded inputs the JS emitter used, and return the arrays to compare.
    Inputs come straight from js['inputs'] — no Column build needed."""
    fn = getattr(rt, fx["pyFunc"], None)
    if fn is None:
        raise AssertionError(f"no Python {fx['pyFunc']} in ancir_runtime")
    t = js["inputs"][fx["xRef"]]["values"]
    y = js["inputs"][fx["yRef"]]["values"]
    res = fn(t, y, *fx.get("extraArgs", []))
    return {k: res.get(k) for k in fx.get("compareArrays", [])}


def run_actogram_download(fx, js):
    """The actogram's plot-data rows through the Python EXPORT path: real Columns built from
    the arrays the JS emitter recorded, a plot dict shaped like the saved session's, and
    the same builder `export_plot_data` calls, in the recorded display zone."""
    fn = getattr(rt, fx["pyFunc"], None)
    if fn is None:
        raise AssertionError(f"no Python {fx['pyFunc']} in ancir_runtime")
    inp = js["inputs"]
    raw_data, cols, data = {}, {}, []

    def new_col(name, values, ctype, bin_width=None, origin_time_ms=None):
        cid = len(cols) + 1
        raw_data[cid] = None if values is None else list(values)
        col = rt.Column(id=cid, name=name, type=ctype, data=cid, raw_data=raw_data,
                        bin_width=bin_width)
        # An imported bin column's origin, as the session JSON carries it.
        col.origin_time_ms = origin_time_ms
        cols[cid] = col
        return cid

    for i, s in enumerate(inp["series"]):
        x_id = new_col(f"x{i}", s["x"], s["xType"], s.get("binWidth"), s.get("originTime_ms"))
        y_id = new_col(f"y{i}", s["y"], "number")
        binned = inp.get("binned")
        if binned:
            # The actogram plots a BinnedData node's outputs: run the port's own node, so
            # the columns carry whatever metadata IT writes.
            bx, by = new_col(f"bx{i}", None, "number"), new_col(f"by{i}", None, "number")
            args = {**binned, "xIN": x_id, "yIN": [y_id],
                    "out": {"binnedx": bx, f"binnedy_{y_id}": by}}
            assert rt.tp_binneddata(args, cols, raw_data, {}), f"{fx['id']}: BinnedData failed"
            x_id, y_id = bx, by
        data.append({"x": {"refId": x_id}, "y": {"refId": y_id}})
    plot = {"type": "actogram", "plot": {"periodHrs": inp["periodHrs"], "data": data}}
    # The user's chosen first-row start (Actogram `startTimeIN`, saved since v82.23).
    if inp.get("startTimeIN") is not None:
        plot["plot"]["startTimeIN"] = inp["startTimeIN"]
    headers, rows = fn(plot, cols, zone=inp.get("zone", "utc"))
    return {"headers": headers, "rows": rows}


def run_correlogram_download(fx, js):
    """The correlogram's plot-data rows through the Python EXPORT path: real Columns built
    from the arrays the JS emitter recorded (a bin column with its binWidth), optionally run
    through the port's own BinnedData node, a plot dict shaped like the saved session's
    (maxLag / minLag on each series), and the builder `export_plot_data` calls."""
    fn = getattr(rt, fx["pyFunc"], None)
    if fn is None:
        raise AssertionError(f"no Python {fx['pyFunc']} in ancir_runtime")
    inp = js["inputs"]
    raw_data, cols, data = {}, {}, []

    def new_col(name, values, ctype, bin_width=None, origin_time_ms=None):
        cid = len(cols) + 1
        raw_data[cid] = None if values is None else list(values)
        col = rt.Column(id=cid, name=name, type=ctype, data=cid, raw_data=raw_data,
                        bin_width=bin_width)
        col.origin_time_ms = origin_time_ms
        cols[cid] = col
        return cid

    for i, s in enumerate(inp["series"]):
        x_id = new_col(f"x{i}", s["x"], s["xType"], s.get("binWidth"), s.get("originTime_ms"))
        y_id = new_col(f"y{i}", s["y"], "number")
        binned = inp.get("binned")
        if binned:
            bx, by = new_col(f"bx{i}", None, "number"), new_col(f"by{i}", None, "number")
            args = {**binned, "xIN": x_id, "yIN": [y_id],
                    "out": {"binnedx": bx, f"binnedy_{y_id}": by}}
            assert rt.tp_binneddata(args, cols, raw_data, {}), f"{fx['id']}: BinnedData failed"
            x_id, y_id = bx, by
        series = {"x": {"refId": x_id}, "y": {"refId": y_id},
                  "maxLag": s.get("maxLag"), "minLag": s.get("minLag", 0)}
        # The saved band fields, when the fixture gives them (correlogramBands).
        for k in ("bandMethod", "showConfidenceBounds", "confidenceLevel"):
            if k in s:
                series[k] = s[k]
        data.append(series)
    out = fn({"type": "correlogram", "plot": {"data": data}}, cols)
    if fx.get("jsFn") == "correlogramBands":
        return {"bands": out}
    headers, rows = out
    return {"headers": headers, "rows": rows}


def run_histogram_download(fx, js):
    """The histogram's plot-data rows through the Python EXPORT path (the builder
    export_plot_data calls), on Columns holding the values the JS emitter recorded."""
    fn = getattr(rt, fx["pyFunc"], None)
    if fn is None:
        raise AssertionError(f"no Python {fx['pyFunc']} in ancir_runtime")
    raw_data, cols, data = {}, {}, []
    for i, s in enumerate(js["inputs"]["series"]):
        cid = i + 1
        raw_data[cid] = list(s["values"])
        cols[cid] = rt.Column(id=cid, name=f"h{i}", type="number", data=cid, raw_data=raw_data)
        data.append({"column": {"refId": cid}, **s.get("settings", {})})
    headers, rows = fn({"type": "histogram", "plot": {"data": data}}, cols)
    return {"headers": headers, "rows": rows}


def run_pure_util(fx, js):
    """Call a pure numeric util (dispatched by name via getattr) with the SAME
    input arrays the JS emitter used, plus any extra positional pyArgs. Returns
    the raw result (dict of arrays, list of dicts, or dict of scalars)."""
    fn = getattr(rt, fx["pyFunc"], None)
    if fn is None:
        raise AssertionError(f"no Python {fx['pyFunc']} in ancir_runtime")
    arg_refs = fx.get("argRefs") or [fx.get("valuesRef")]
    pos = [js["inputs"][r]["values"] for r in arg_refs]
    return fn(*pos, *fx.get("pyArgs", []))


def run_time_column(fx, js):
    """Build one time column exactly as the JS emitter did and read it back.

    No analysis in between: this checks the parser and the hours-since-start
    baseline on their own. It matters because the three languages do not share an
    approach here — JS parses strictly against the stored `timeFormat`, Python
    ignores that format (a Luxon format string is not valid Python) and lets
    pandas auto-detect, and R tries a short list of formats. Agreement between
    three different parsers is an assumption until something checks it.
    """
    spec = js["column"]
    raw_data = {}
    # AWD columns store {start, step, length}; the expansion is under test, so the
    # raw payload goes in untouched rather than being pre-expanded here.
    raw_data[1] = spec["awd"] if spec.get("awd") is not None else list(spec["values"])
    col = rt.Column(id=1, name=fx["id"], type=spec.get("type", "time"), data=1,
                    raw_data=raw_data, time_format=spec.get("timeFormat"),
                    compression=spec.get("compression"))
    out = {}
    for k in fx.get("compareArrays", []):
        out[k] = list(col.hours_since_start if k == "hoursSinceStart" else col.get_data())
    return out


def _zone_col(cid, spec, name, raw):
    raw[cid] = spec["awd"] if spec.get("awd") is not None else list(spec["values"])
    return rt.Column(id=cid, name=name, type=spec.get("type", "time"), data=cid, raw_data=raw,
                     time_format=spec.get("timeFormat"), compression=spec.get("compression"),
                     time_zone=spec.get("timeZone"))


def run_clock_zone(fx, js):
    """Per-column time zone (the `clockZone` kind): rebuild the zoned column (and B) as the
    JS emitter did, with the session's legacy zone and "Show times in", and read back what
    every clock-time consumer of the port reads from it. Mirrors runClockZone in
    emitParity.svelte.test.js key for key."""
    inp = js["inputs"]
    prev = (rt.DISPLAY_TIMEZONE, rt.SHOW_TIMES_IN)
    rt.set_display_timezone(inp.get("legacyZone") or "utc")
    rt.set_show_times_in(inp.get("showTimesIn") or "column")
    try:
        raw = {}
        a = _zone_col(1, inp["column"], "a", raw)
        b = _zone_col(2, inp["columnB"], "b", raw)
        raw[3] = list(inp["y"])
        y = rt.Column(id=3, name="y", type="number", data=3, raw_data=raw)
        ref = rt.Column(id=4, name="ref", type="time", ref_id=1, raw_data=raw)
        binx = rt.Column(id=10, name="binnedx", type="number", data=10, raw_data=raw)
        biny = rt.Column(id=11, name="binnedy", type="number", data=11, raw_data=raw)
        raw[5] = [1] * len(b.get_data())
        y_b = rt.Column(id=5, name="yB", type="number", data=5, raw_data=raw)
        cols = {1: a, 2: b, 3: y, 4: ref, 5: y_b, 10: binx, 11: biny}
        for c in cols.values():
            c.columns_index = cols
        bin_args = {**inp["bin"], "xIN": 1, "yIN": [3], "out": {"binnedx": 10, "binnedy_3": 11}}
        rt.run_table_process("BinnedData", bin_args, cols, raw, {})

        data = a.get_data()
        counts = a.wall_clock_counts or {}
        finite = [v for v in data if isinstance(v, (int, float)) and math.isfinite(v)]
        lo, hi = (min(finite), max(finite)) if finite else (math.nan, math.nan)
        clock = rt.column_clock(a)
        changes = rt.clock_dst_changes(clock, lo, hi)
        ref_p = rt.node_phase_reference({"phaseReference": "clock"}, a)
        ref_w = rt.node_phase_reference({"phaseReference": "clock"}, a, per_window=True)

        series = [{"x": {"refId": 1}, "y": {"refId": 3}}]
        if inp.get("actogramWithB"):
            series.append({"x": {"refId": 2}, "y": {"refId": 5}})
        plot = {"type": "actogram", "name": fx["id"], "plot": {"periodHrs": 24, "data": series}}
        # The user's chosen first-row start (Actogram `startTimeIN`), when the fixture has one.
        if inp.get("startTimeIN") is not None:
            plot["plot"]["startTimeIN"] = inp["startTimeIN"]
        info = rt.actogram_dst_info(plot, cols)
        zone = info["clock"]["zone"]
        _, start, ndays = rt._actogram_series(plot, cols)
        labels = [rt.actogram_row_label_text(d, "date", start, 24, "DD MMM HH:mm", zone)
                  for d in range(min(ndays, 20))]
        scatter = rt.scatter_zone_note({"type": "scatterplot", "name": f"{fx['id']}-scatter",
                                        "plot": {"data": series}}, cols)
        join = rt.join_zone_notes(rt.column_clock(a), rt.column_clock(b), 0)
        joined = rt.join_zone_notes(rt.column_clock(a), rt.column_clock(b), 13)
        circ_zone = "utc" if clock["legacy"] else clock["zone"]
        shown = rt.shown_zone(a)
        ticks = rt.zone_aligned_ticks(lo, hi, 5, shown) if math.isfinite(lo) else []
        return {
            "data": data,
            "hoursSinceStart": a.hours_since_start,
            "counts": {k: counts.get(k, 0)
                       for k in ("repeated", "secondPass", "unordered", "skipped")},
            "countWarnings": rt.dst_count_warnings(a.wall_clock_counts),
            "clock": clock,
            "changes": changes,
            "phase": {"clock": ref_p["clock"], "offsetHours": ref_p["offsetHours"],
                      "warning": ref_p.get("warning") or "", "zone": ref_p.get("zone") or "",
                      "perWindowZone": ref_p.get("perWindowZone") or "",
                      "originMs": ref_p.get("originMs")},
            "phaseWindow": {"warning": ref_w.get("warning") or "",
                            "perWindowZone": ref_w.get("perWindowZone") or "",
                            "offsets": rt.window_clock_offsets(ref_w, inp["centresHrs"]) or []},
            "binNotes": {"daily": rt.bin_dst_note(clock, changes, start, 24, 24) or "",
                         "hourly": rt.bin_dst_note(clock, changes, start, 1, 1) or ""},
            "circularHours": rt.column_to_phase_hours(data, "time", circ_zone),
            "join": {"summary": join["summary"], "warning": join["warning"] or ""},
            "joinShifted": {"summary": joined["summary"], "warning": joined["warning"] or ""},
            "refClock": rt.column_clock(ref),
            "binClock": rt.column_clock(binx),
            "binX": binx.get_data(),
            "actogram": {"clockZone": zone, "clockZonesDiffer": info["clockZonesDiffer"],
                         "startTime": info["startTime"], "dstNote": info["dstNote"] or "",
                         "rowLabels": labels},
            "plots": {
                "actogramRows": [list(r) for r in rt.actogram_download_data(plot, cols)[1]],
                "hourOfDay": rt.encoding_values("hourOfDay", data, "time", None, clock["zone"])[0],
                "dayOfYear": rt.encoding_values("dayOfYear", data, "time", None, clock["zone"])[0],
                "hourTitle": rt.colour_bar_title("hourOfDay", zone=clock["named"]),
                "dayTitle": rt.colour_bar_title("dayOfYear", zone=clock["named"]),
                "labels": [rt.dayjs_format(v, "YYYY-MM-DD HH:mm Z", shown)
                           if isinstance(v, (int, float)) and math.isfinite(v) else ""
                           for v in data[:6]],
                "axisTicks": ticks,
                "axisLabels": [rt.time_tick_label(t, shown) for t in ticks],
                "actogramZoneNote": info["zoneNote"] or "",
                "axisZonesDiffer": scatter["differ"],
                "axisZoneNote": scatter["note"] or "",
            },
        }
    finally:
        rt.set_display_timezone(prev[0])
        rt.set_show_times_in(prev[1])


def run_actogram_markers(fx, js):
    """Rebuild the fixture's actogram from the plain arrays the JS emitter recorded and
    compute every rule on every series, with all intermediates."""
    fn = getattr(rt, fx["pyFunc"], None)
    if fn is None:
        raise AssertionError(f"no Python {fx['pyFunc']} in ancir_runtime")
    inp = js["inputs"]
    return fn(inp["inner"], inp["series"], inp.get("zone", "utc"))


def run_session_migration(fx, js):
    """The legacy Enright bin-size migration through the Python port: the same session JSON
    (series as saved, under the recorded version), migrate_legacy_enright_bins, then per
    series the bin size it computes with (periodogram_series_bin_size over its whole x) and
    the peak period over periodlimsIN, on the arrays the JS emitter recorded."""
    inp = js["inputs"]
    session = {"version": inp["version"], "plots": [{
        "type": "periodogram",
        "plot": {"data": [dict(s["saved"]) for s in inp["series"]]}}]}
    migrated_session, migrated = rt.migrate_legacy_enright_bins(session)
    lo, hi = inp["periodlimsIN"]
    out = []
    for saved, s in zip(migrated_session["plots"][0]["plot"]["data"], inp["series"]):
        dt = rt.periodogram_series_bin_size(saved, s["x"])
        res = rt.run_periodogram_calculation({
            "t": s["x"], "y": s["y"], "method": saved.get("method") or "Lomb-Scargle",
            "minPeriod": lo, "maxPeriod": hi, "stepSize": inp["periodSteps"], "dt": dt})
        ys = res["y"]
        out.append({"binSizeAuto": saved.get("binSizeAuto") is True, "binSize": dt,
                    "peakPeriod": res["x"][ys.index(max(ys))]})
    return {"migrated": migrated, "series": out}


def _deep_diff(py, want, tol, path="$"):
    """First difference between a port's nested result and the JS record, or None. Every
    key the JS recorded must be present and equal (numbers within tol, NaN == null)."""
    if isinstance(want, dict):
        if not isinstance(py, dict):
            return f"{path}: expected an object, got {py!r}"
        for k, w in want.items():
            d = _deep_diff(py.get(k), w, tol, f"{path}.{k}")
            if d:
                return d
        return None
    if isinstance(want, list):
        if not isinstance(py, list) or len(py) != len(want):
            return f"{path}: length {None if not isinstance(py, list) else len(py)} vs {len(want)}"
        for i, (p, w) in enumerate(zip(py, want)):
            d = _deep_diff(p, w, tol, f"{path}[{i}]")
            if d:
                return d
        return None
    if isinstance(want, (bool, str)) or isinstance(py, (bool, str)):
        return None if py == want else f"{path}: {py!r} vs {want!r}"
    if isinstance(py, dict):
        return f"{path}: got an object, expected {want!r}"
    return None if nums_match(py, want, tol) else f"{path}: {py!r} vs {want!r}"


def run_table_process_result(fx, js):
    raw_data, cols, id_map, _ = _build_cols(js)
    args = resolve_tokens(fx["args"], id_map)
    result, valid = rt.compute_group_comparison(args, cols)
    # `allowInvalid` fixtures pin a refusal (a non-computable statistic); they compare the
    # comparison's own `valid` field instead.
    if not fx.get("allowInvalid"):
        assert valid, f"{fx['id']}: compute_group_comparison returned invalid"
    comps = result["comparisons"]
    key = next((k for k in comps if k != "multiY"), next(iter(comps)))
    comp = comps[key]
    return {f: comp.get(f) for f in fx.get("compareFields", [])}


# --- the parity check -------------------------------------------------------

def _check_fixture(fx, js_results):
    js = js_results.get(fx["id"])
    assert js is not None, f"{fx['id']}: missing from js_results.json (re-run the emitter)"
    tol = float(TOL_FORCE) if TOL_FORCE else fx.get("tolerance", TOL)
    _ATOL[0] = fx.get("absTolerance", 0.0 if tol == 0 else ATOL_DEFAULT)

    if fx["kind"] == "columnProcess":
        py = run_column_process(fx, js)
        ok, why = arrays_match(py["value"], js["outputs"]["value"], tol)
        assert ok, f"{fx['id']} output 'value' differs: {why}"

    elif fx["kind"] == "plotCompute" and fx.get("jsFn") == "actogramDownloadData":
        py = run_actogram_download(fx, js)
        diff = _deep_diff(py, js["outputs"], tol)
        assert diff is None, f"{fx['id']} differs at {diff}"

    elif fx["kind"] == "plotCompute" and fx.get("jsFn") in ("correlogramDownloadData",
                                                             "correlogramBands"):
        py = run_correlogram_download(fx, js)
        diff = _deep_diff(py, js["outputs"], tol)
        assert diff is None, f"{fx['id']} differs at {diff}"

    elif fx["kind"] == "plotCompute" and fx.get("jsFn") == "histogramDownloadData":
        py = run_histogram_download(fx, js)
        diff = _deep_diff(py, js["outputs"], tol)
        assert diff is None, f"{fx['id']} differs at {diff}"

    elif fx["kind"] == "plotCompute":
        py = run_plot_compute(fx, js)
        for key in fx.get("compareArrays", []):
            ok, why = arrays_match(py.get(key), js["outputs"].get(key), tol)
            assert ok, f"{fx['id']} array '{key}' differs: {why}"

    elif fx["kind"] == "clockZone":
        py = run_clock_zone(fx, js)
        diff = _deep_diff(py, js["outputs"], tol)
        assert diff is None, f"{fx['id']} differs at {diff}"

    elif fx["kind"] == "timeColumn":
        py = run_time_column(fx, js)
        for key in fx.get("compareArrays", []):
            ok, why = arrays_match(py.get(key), js["outputs"].get(key), tol)
            assert ok, f"{fx['id']} array '{key}' differs: {why}"

    elif fx["kind"] == "pureUtil":
        res = run_pure_util(fx, js)
        # Every compare list is checked, not only the first. An `elif` chain here (and in the
        # emitter) once skipped compareScalars whenever compareArrays was present, so five
        # autocorrelation fixtures never compared the peak they exist to pin.
        for key in fx.get("compareArrays", []):
            ok, why = arrays_match(res.get(key), js["outputs"].get(key), tol)
            assert ok, f"{fx['id']} array '{key}' differs: {why}"
        if "compareFields" in fx:
            for f in fx["compareFields"]:
                py_arr = [row.get(f) if isinstance(row, dict) else None for row in res]
                js_arr = js["outputs"].get(f)
                assert js_arr is not None and len(py_arr) == len(js_arr), (
                    f"{fx['id']} field '{f}' length {len(py_arr)} vs "
                    f"{None if js_arr is None else len(js_arr)}")
                for i, (pv, jv) in enumerate(zip(py_arr, js_arr)):
                    if isinstance(jv, str) or isinstance(pv, str):
                        assert pv == jv, f"{fx['id']} field '{f}' index {i}: {pv!r} vs {jv!r}"
                    else:
                        assert nums_match(pv, jv, tol), \
                            f"{fx['id']} field '{f}' index {i}: {pv!r} vs {jv!r}"
        for key in fx.get("compareScalars", []):
            assert key in js["outputs"], f"{fx['id']}: JS recorded no scalar '{key}'"
            pv, jv = res.get(key), js["outputs"].get(key)
            if isinstance(jv, str) or isinstance(pv, str):
                assert pv == jv, f"{fx['id']} scalar '{key}' differs: {pv!r} vs {jv!r}"
            else:
                assert nums_match(pv, jv, tol), \
                    f"{fx['id']} scalar '{key}' differs: {pv!r} vs {jv!r}"

    elif fx["kind"] == "sessionMigration":
        py = run_session_migration(fx, js)
        diff = _deep_diff(py, js["outputs"], tol)
        assert diff is None, f"{fx['id']} differs at {diff}"

    elif fx["kind"] == "actogramMarkers":
        py = run_actogram_markers(fx, js)
        diff = _deep_diff(py, js["outputs"], tol)
        assert diff is None, f"{fx['id']} differs at {diff}"

    elif fx["kind"] == "tableProcessResult":
        py = run_table_process_result(fx, js)
        js_res = js["result"]
        for f in fx.get("compareFields", []):
            # A field the JS result does not carry would compare None with None and pass.
            assert f in js_res, f"{fx['id']}: JS recorded no field '{f}' (re-run the emitter)"
            pv, jv = py.get(f), js_res.get(f)
            if isinstance(jv, (list, dict)):
                # A nested field (GroupComparison's postHoc rows) compares element by element.
                diff = _deep_diff(pv, jv, tol, f)
                assert diff is None, f"{fx['id']} field differs at {diff}"
            elif isinstance(jv, str) or isinstance(pv, str):
                assert pv == jv, f"{fx['id']} field '{f}' differs: {pv!r} vs {jv!r}"
            else:
                assert nums_match(pv, jv, tol), f"{fx['id']} field '{f}' differs: {pv!r} vs {jv!r}"

    else:  # tableProcess (column outputs)
        py = run_table_process(fx, js)
        # A hostile-payload fixture names the file its payload would create if the port
        # executed it (SEC-2). Its absence after the run is the proof that nothing ran.
        if fx.get("mustNotCreate"):
            assert not Path(fx["mustNotCreate"]).exists(), \
                f"{fx['id']}: the payload RAN (it created {fx['mustNotCreate']})"
        time_keys = set(js.get("timeOutputs", []))
        for key in fx.get("compareOutputs", list(js["outputs"].keys())):
            # A time output (epoch ms) compares exactly: relative 1e-9 of 1.7e12 ms is 1.7 s.
            if key in time_keys:
                _ATOL[0] = 0.0
            ok, why = arrays_match(py.get(key), js["outputs"].get(key), 0 if key in time_keys else tol)
            _ATOL[0] = fx.get("absTolerance", 0.0 if tol == 0 else ATOL_DEFAULT)
            assert ok, f"{fx['id']} output '{key}' differs: {why}"


# pytest entry point (one test per fixture) ----------------------------------
try:
    import pytest

    def _param(fx):
        # `knownDivergence.python`: a reproduced port bug, recorded rather than fixed here. It is
        # a STRICT xfail, so the fixture fails the run as soon as the port is fixed and the entry
        # must then be removed.
        why = (fx.get("knownDivergence") or {}).get("python")
        marks = [pytest.mark.xfail(strict=True, reason=why)] if why else []
        return pytest.param(fx, marks=marks, id=fx["id"])

    @pytest.mark.parametrize("fx", [_param(f) for f in FIXTURES["fixtures"]])
    def test_parity(fx):
        js_results = _load_js_results()
        _check_fixture(fx, js_results)
except ImportError:  # pragma: no cover
    pass


def _run_all():
    js_results = _load_js_results()
    failed = 0
    for fx in FIXTURES["fixtures"]:
        known = (fx.get("knownDivergence") or {}).get("python")
        try:
            _check_fixture(fx, js_results)
            if known:
                failed += 1
                print(f"FAIL {fx['id']}: passes now; remove its knownDivergence.python")
            else:
                print(f"PASS {fx['id']}")
        except AssertionError as e:
            if known:
                print(f"KNOWN {fx['id']}: {known}")
            else:
                failed += 1
                print(f"FAIL {e}")
    total = len(FIXTURES["fixtures"])
    print(f"\n{total - failed}/{total} fixtures match JS")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(_run_all())
