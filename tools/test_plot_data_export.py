#!/usr/bin/env python3
"""
Plot computed-data export tests (Python side).

For each calculating-plot demo session, build the runtime columns and run the
matching plot-data builder in ancir_runtime.py. Assert the CSV contract:
headers match the app's `getDownloadData()` exactly (Actogram/Periodogram/
FFT/Correlogram .svelte), every row has the right arity, and the derived
numbers are finite and land where the seeded 24 h rhythm says they should.

This is the end-to-end check of the Python export path (including the ported
actogram binning). Numeric JS↔Python parity for the FFT/correlogram compute
functions and for the actogram's rows (several series starting on different
days, a non-UTC display zone, a mid-day start) is checked separately by the
`plotCompute` fixtures in tools/parity/fixtures.json (see test_parity.py).

    tools/.venv/bin/python -m pytest tools/test_plot_data_export.py -q
"""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))

import ancir_runtime as rt  # noqa: E402
from test_session_parity import build_columns  # noqa: E402

DEMOS = ROOT / "static" / "sessions" / "demos"

# demo file -> (plot type, exact headers the JS getDownloadData produces). The periodogram
# and FFT demos draw their significance line since v84.2, so their exports carry it.
CASES = {
    "demo-periodogram-rhythm": (
        # Red noise is the default for a new series since v84.3, so the regenerated demo
        # draws the AR(1) background too.
        "periodogram", ["DataSeries", "Period (hours)", "Normalised power", "Threshold",
                        "AR(1) background"]),
    "demo-fft-rhythm": (
        "fft", ["DataSeries", "Frequency (cycles/hr)", "Period (hours)", "Magnitude",
                "Threshold"]),
    "demo-correlogram-rhythm": (
        "correlogram", ["DataSeries", "Lag (hours)", "Autocorrelation"]),
    "demo-actogram-rhythm": (
        "actogram", ["DataSeries", "Period", "BinStart (hrs)", "BinEnd (hrs)", "Value"]),
}


def _load(sid):
    session = json.loads((DEMOS / f"{sid}.json").read_text())
    _, cols = build_columns(session)
    plot = next(p for p in session["plots"] if p.get("type") == CASES[sid][0])
    return plot, cols


def _finite(v):
    return isinstance(v, (int, float)) and not (isinstance(v, float) and math.isnan(v))


@pytest.mark.parametrize("sid", list(CASES), ids=list(CASES))
def test_headers_and_shape(sid):
    ptype, want_headers = CASES[sid]
    plot, cols = _load(sid)
    headers, rows = rt.PLOT_DATA_BUILDERS[ptype](plot, cols)
    assert headers == want_headers, f"{sid}: headers {headers} != {want_headers}"
    assert rows, f"{sid}: no rows produced"
    for r in rows:
        assert len(r) == len(headers), f"{sid}: row arity {len(r)} != {len(headers)}"
        assert r[0] == 0, f"{sid}: single-series demo should be series 0"


def test_periodogram_peaks_at_24h():
    plot, cols = _load("demo-periodogram-rhythm")
    _, rows = rt.periodogram_download_data(plot, cols)
    peak = max(rows, key=lambda r: r[2])
    assert abs(peak[1] - 24.0) < 1.0, f"periodogram peak at {peak[1]} h, expected ~24"


def test_periodogram_uses_each_series_method_and_bin_size():
    """Method, bin size and alpha live on the SERIES (PeriodogramDataclass), and the range is
    periodlimsIN widened by 25% each side. The export used to read a plot-level method the
    app never stores, so every exported periodogram was Lomb-Scargle on 1 to 48 h."""
    plot, cols = _load("demo-periodogram-rhythm")
    series = plot["plot"]["data"][0]
    series["method"], series["binSize"] = "Enright", 1
    headers, rows = rt.periodogram_download_data(plot, cols)
    assert headers == ["DataSeries", "Period (hours)", "Enright amplitude (A_p)"]
    lo, hi = plot["plot"]["periodlimsIN"]
    span = hi - lo
    periods = [r[1] for r in rows]
    # One point per whole-hour fold inside the buffered range [max(0.01, lo - span/4), hi + span/4],
    # except the 1-column fold, which has no spread to measure.
    assert periods == list(range(2, int(hi + span / 4) + 1))
    assert all(r[2] >= 0 for r in rows), "Enright's A_p is never negative"
    assert max(rows, key=lambda r: r[2])[1] == 24
    series["method"] = "Chi-squared"
    headers, rows = rt.periodogram_download_data(plot, cols)
    assert headers == ["DataSeries", "Period (hours)", "Chi-squared Qp", "Threshold", "P-value"]


def test_periodogram_values_header_names_the_statistic_and_mixed_rows_say_which():
    """v82.9: the values column was always "Power" while the y axis named the statistic
    (v82.8). It now carries the same label; a download mixing methods is headed
    "Statistic (mixed methods)" with a last "Method" column, as Periodogram.getDownloadData."""
    plot, cols = _load("demo-periodogram-rhythm")
    first = plot["plot"]["data"][0]
    first["background"] = "white"  # the white-noise line only: no AR(1) column
    plot["plot"]["data"].append({**json.loads(json.dumps(first)), "method": "Chi-squared"})
    headers, rows = rt.periodogram_download_data(plot, cols)
    assert headers == ["DataSeries", "Period (hours)", "Statistic (mixed methods)",
                       "Threshold", "P-value", "Method"]
    assert {r[-1] for r in rows if r[0] == 0} == {"Lomb-Scargle"}
    assert {r[-1] for r in rows if r[0] == 1} == {"Chi-squared"}
    assert all(len(r) == len(headers) for r in rows)


def test_periodogram_lomb_scargle_line_and_red_background_columns():
    """Periodogram.getDownloadData: a Lomb-Scargle series' DRAWN significance line goes in
    "Threshold" (the white-noise line, or the red-noise level) and its drawn AR(1) background
    in "AR(1) background"; neither column appears while its curve is hidden."""
    plot, cols = _load("demo-periodogram-rhythm")
    series = plot["plot"]["data"][0]
    # A series saved with lsAlpha (current) draws its line: the demo's is from before it.
    series["lsAlpha"] = 0.05
    series["background"] = "white"  # the demo is red since v84.3; start from the white line
    headers, rows = rt.periodogram_download_data(plot, cols)
    assert headers == ["DataSeries", "Period (hours)", "Normalised power", "Threshold"]
    levels = {r[3] for r in rows}
    assert len(levels) == 1 and _finite(next(iter(levels))) and next(iter(levels)) > 0
    series["background"] = "red"
    headers, rows = rt.periodogram_download_data(plot, cols)
    assert headers == ["DataSeries", "Period (hours)", "Normalised power", "Threshold",
                       "AR(1) background"]
    finite = [r for r in rows if _finite(r[3]) and _finite(r[4])]
    assert finite, "no red-noise values"
    for r in finite:
        assert r[3] == pytest.approx(r[4] * -math.log(0.05), rel=1e-12)
    series["backgroundline"] = {"draw": False}
    headers, _ = rt.periodogram_download_data(plot, cols)
    assert headers == ["DataSeries", "Period (hours)", "Normalised power", "Threshold"]
    series["thresholdline"] = {**(series.get("thresholdline") or {}), "draw": False}
    headers, _ = rt.periodogram_download_data(plot, cols)
    assert headers == ["DataSeries", "Period (hours)", "Normalised power"]


LEGACY_VERSION = "β.72.29"


def _legacy_periodogram_session(version, **series_fields):
    """The hourly periodogram demo as a session saved by `version` (None: β.72.29, before
    v81.0) with its one series edited. The demo itself is regenerated by current builds, so
    the legacy shape is made here: the saved version is replaced and `binSizeAuto` (which no
    pre-v81 session carried) is dropped unless a case sets it."""
    session = json.loads((DEMOS / "demo-periodogram-rhythm.json").read_text())
    session["version"] = LEGACY_VERSION if version is None else version
    series = next(p for p in session["plots"] if p["type"] == "periodogram")["plot"]["data"][0]
    series.pop("binSizeAuto", None)
    for k, v in series_fields.items():
        if v is None:
            series.pop(k, None)
        else:
            series[k] = v
    return session


def _migrated_rows(session):
    """migrate_legacy_enright_bins, then the plot's data rows, as the exported script runs."""
    session, n = rt.migrate_legacy_enright_bins(session)
    _, cols = build_columns(session)
    plot = next(p for p in session["plots"] if p["type"] == "periodogram")
    _, rows = rt.periodogram_download_data(plot, cols)
    return n, plot["plot"]["data"][0], rows


@pytest.mark.parametrize("bin_size", [0.25, None], ids=["at-0.25", "no-bin-size"])
def test_legacy_enright_series_migrates_to_the_sampling_interval(bin_size):
    """v81.0: a pre-v81 Enright series at the hidden 0.25 h follows its x (the app's
    enrightBinMigration.js), so on hourly data it folds at whole hours and peaks at 24 h."""
    session = _legacy_periodogram_session(None, method="Enright", binSize=bin_size)
    assert session["version"] == LEGACY_VERSION
    n, series, rows = _migrated_rows(session)
    assert n == 1
    assert series["binSizeAuto"] is True
    assert all(float(r[1]).is_integer() for r in rows), "1 h bins fold at whole hours"
    assert max(rows, key=lambda r: r[2])[1] == 24


# fold_step: the step the spectrum folds at. Chi-squared keeps its 0.25 h bin size but folds a
# bin finer than the (hourly) data at the sampling step (periodogram.js chiSquaredBinSize).
@pytest.mark.parametrize("version,fields,bin_size,fold_step", [
    (None, {"method": "Enright", "binSize": 0.5}, 0.5, 0.5),
    (None, {"method": "Chi-squared", "binSize": 0.25}, 0.25, 1.0),
    ("v81.0", {"method": "Enright", "binSize": 0.25}, 0.25, 0.25),
    ("β.80.0", {"method": "Enright", "binSize": 0.25, "binSizeAuto": False}, 0.25, 0.25),
], ids=["enright-own-bin", "chi-squared", "v81-session", "has-binSizeAuto"])
def test_other_series_keep_their_bin_size(version, fields, bin_size, fold_step):
    n, series, rows = _migrated_rows(_legacy_periodogram_session(version, **fields))
    assert n == 0
    assert "binSizeAuto" not in series or series["binSizeAuto"] is False
    assert series["binSize"] == bin_size
    assert 24 + fold_step in [r[1] for r in rows], f"folds at {fold_step} h steps"


def test_a_session_with_no_version_is_legacy():
    session = _legacy_periodogram_session(None, method="Enright", binSize=0.25)
    del session["version"]
    n, series, _ = _migrated_rows(session)
    assert n == 1 and series["binSizeAuto"] is True


def test_only_periodogram_plots_migrate():
    session = {"version": "β.79.0", "plots": [
        {"type": "actogram", "plot": {"data": [{"method": "Enright", "binSize": 0.25}]}}]}
    migrated, n = rt.migrate_legacy_enright_bins(session)
    assert n == 0 and migrated is session


def test_the_png_renderer_uses_the_migrated_bin_size():
    """plot_periodogram (the exported PNG) computes with the same bin size as the CSV."""
    session, _ = rt.migrate_legacy_enright_bins(
        _legacy_periodogram_session(None, method="Enright", binSize=0.25))
    _, cols = build_columns(session)
    plot = next(p for p in session["plots"] if p["type"] == "periodogram")

    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    fig, ax = plt.subplots()
    try:
        rt.plot_periodogram(plot, cols, ax)
        x, y = list(ax.lines[0].get_xdata()), list(ax.lines[0].get_ydata())
    finally:
        plt.close(fig)
    assert all(float(p).is_integer() for p in x)
    assert x[y.index(max(y))] == 24


def test_a_script_emitted_from_a_legacy_session_migrates_it(tmp_path):
    """tools/ancir_to_python.py run directly on a legacy session file: the emitted script
    migrates the series before plotting, so its plot data peaks at 24 h on whole hours."""
    import csv
    import subprocess
    import ancir_to_python
    src = tmp_path / "legacy.json"
    src.write_text(json.dumps(
        _legacy_periodogram_session(None, method="Enright", binSize=0.25)))
    script = tmp_path / "legacy.py"
    ancir_to_python.emit(src, script)
    subprocess.run([sys.executable, str(script)], check=True, capture_output=True,
                   cwd=tmp_path)
    (data,) = (tmp_path / "legacy_output").glob("*_periodogram_data.csv")
    rows = [(float(r[1]), float(r[2])) for r in list(csv.reader(data.open()))[1:]]
    assert all(p.is_integer() for p, _ in rows)
    assert max(rows, key=lambda r: r[1])[0] == 24


def test_migration_does_not_mutate_its_input():
    session = _legacy_periodogram_session(None, method="Enright", binSize=0.25)
    before = json.dumps(session)
    migrated, n = rt.migrate_legacy_enright_bins(session)
    assert n == 1 and migrated is not session
    assert json.dumps(session) == before


def test_median_sampling_interval_matches_the_app():
    """periodogram.js medianSamplingInterval: sorted usable x, positive gaps, even-count mean."""
    assert rt.median_sampling_interval([0, 1, 2, 3]) == 1
    assert rt.median_sampling_interval([3, None, 0, "", 1, 1, 2.5]) == 1
    assert rt.median_sampling_interval([0, 1, 3, 6]) == 2
    assert rt.median_sampling_interval([0, 0.5, 1.5, 2.0, 4.0]) == 0.75
    assert math.isnan(rt.median_sampling_interval([5, 5]))
    assert math.isnan(rt.median_sampling_interval([]))


def test_correlogram_empty_lag_slot_is_a_blank_cell(monkeypatch, tmp_path):
    """An empty lag slot is NaN (missing, correlogram.js rule 4); the app writes it as a
    blank CSV cell (Correlogram getDownloadData gives null), so the export must too, not
    'nan' and not 0."""
    t = [0.0]
    for i in range(1, 96):
        t.append(t[-1] + (0.25 if i % 2 else 0.75))
    y = [50 + 40 * math.cos(2 * math.pi * h / 24) for h in t]
    acf = rt.compute_autocorrelation(t, y)
    assert math.isnan(acf["correlations"][acf["lags"].index(0.5)])
    monkeypatch.setattr(rt, "correlogram_series_acf", lambda series, cols: acf)
    _, rows = rt.correlogram_download_data({"plot": {"data": [{}]}}, {})
    assert next(r for r in rows if r[1] == 0.5)[2] is None
    assert _finite(next(r for r in rows if r[1] == 0.25)[2])


def test_fft_peaks_near_24h():
    plot, cols = _load("demo-fft-rhythm")
    _, rows = rt.fft_download_data(plot, cols)
    # period column may be '' for the DC bin — skip those
    withper = [r for r in rows if _finite(r[2])]
    peak = max(withper, key=lambda r: r[3])
    assert abs(peak[2] - 24.0) < 3.0, f"FFT peak at {peak[2]} h, expected ~24"


def test_actogram_bins_are_left_edge_and_tiled_by_period():
    plot, cols = _load("demo-actogram-rhythm")
    period_hrs = float(plot["plot"].get("periodHrs", 24) or 24)
    _, rows = rt.actogram_download_data(plot, cols)
    for _, per, x_start, x_end, val in rows:
        assert per >= 1, "periods are numbered from 1"
        assert x_end > x_start, "bin end must exceed bin start"
        assert _finite(val), "bin value must be finite"
        # each bin lives within (or clipped to) its period's window
        assert (per - 1) * period_hrs - 1e-9 <= x_start < per * period_hrs + 1e-9


def _time_actogram(start_time_in=None):
    """A one-series actogram on a TIME x: hourly from 06:00Z on 4 March 2024 for 3 days,
    as a saved plot dict (with `startTimeIN` when given) plus its columns."""
    t0 = 1709532000000  # 2024-03-04T06:00:00Z
    raw = {1: [t0 + i * 3600000 for i in range(72)], 2: [float(i % 24) for i in range(72)]}
    cols = {1: rt.Column(id=1, name="t", type="time", data=1, raw_data=raw),
            2: rt.Column(id=2, name="y", type="number", data=2, raw_data=raw)}
    inner = {"periodHrs": 24, "doublePlot": 2,
             "data": [{"x": {"refId": 1}, "y": {"refId": 2}}]}
    if start_time_in is not None:
        inner["startTimeIN"] = start_time_in
    return {"id": 7, "name": "act", "type": "actogram", "plot": inner}, cols


def test_actogram_export_reads_chosen_start_time(tmp_path):
    """v82.23 saves the user's chosen first-row start as `startTimeIN`; the exported CSV
    and PNG must fold there, not at the automatic midnight. Here the chosen start is 18:00Z
    on 3 March, 6 h before that midnight, so the first bar (06:00Z) sits 12 h into row 1
    instead of 6 h."""
    import csv

    auto_plot, cols = _time_actogram()
    _, auto_rows = rt.actogram_download_data(auto_plot, cols)
    assert auto_rows[0][2] == pytest.approx(6.0)

    chosen = 1709488800000  # 2024-03-03T18:00:00Z
    plot, cols = _time_actogram(chosen)
    written = rt.export_plot_data([plot], cols, tmp_path)
    with open(written[0]) as f:
        rows = list(csv.reader(f))[1:]
    assert float(rows[0][2]) == pytest.approx(12.0)
    # Every bar moves 6 h later on the chosen frame (the rows re-split at the new boundary).
    starts = sorted((int(r[1]) - 1) * 24 + float(r[2]) for r in rows)
    auto_starts = sorted((r[1] - 1) * 24 + r[2] for r in auto_rows)
    assert starts[0] == pytest.approx(auto_starts[0] + 6.0)
    assert starts[-1] == pytest.approx(auto_starts[-1] + 6.0)

    # The PNG draws the same rows: its first bar in the top row starts 12 h in.
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    fig, ax = plt.subplots()
    try:
        rt.plot_actogram(plot, cols, ax)
        n_rows = int(rows[-1][1])
        # Rows run down the plot area in px (Actogram.svelte); the top row's bars stand on
        # its foot, one gap plus one row height down.
        geom = rt.actogram_row_geometry(rt._axes_px(ax)[1], n_rows,
                                        plot["plot"].get("spaceBetween", 2))
        bars = next(c for c in ax.collections if c.get_gid() == "actogram-bars")
        foot = geom["gap"] + geom["height"]
        top = [p.vertices[:, 0].min() for p in bars.get_paths()
               if p.vertices[:, 1].max() == pytest.approx(foot)]
        # A bar rises by its value over the series' range ('overall'), so the series'
        # smallest value draws nothing: the first drawn bar is the first larger one.
        y_min = min(float(r[4]) for r in rows)
        first = min(float(r[2]) for r in rows if r[1] == "1" and float(r[4]) > y_min)
        assert min(top) >= 12.0
        assert min(top) == pytest.approx(first)
    finally:
        plt.close(fig)


if __name__ == "__main__":
    raise SystemExit(pytest.main([__file__, "-q"]))
