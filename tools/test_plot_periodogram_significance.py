#!/usr/bin/env python3
"""
The exported periodogram's significance lines checked against the APP
(tools/parity/plot_extras_app.json, the 'periodogram' cases of
src/lib/_parity/emitPlotExtras.svelte.test.js; lombScargleSignificance.js):

  - periodogramSavedNoLine: the demo's Lomb-Scargle series as saved before the line existed
    (no lsAlpha): no significance line, as the app loads it;
  - periodogramWhiteLine: the white-noise line (Baluev 2008) at alpha 0.01, flat at the power
    whose false-alarm probability over the shown band is 0.01;
  - periodogramRedNoise: the red-noise (REDFIT) 95% curve in a chosen colour and the AR(1)
    background, with a new series' default styles (dashed curve, dotted background), both
    a gap below the Nyquist period (2 h on the hourly demo), where a period is an alias.

Pinned here: each curve's x and y to 1e-6 of the app's (y relative), the line it is drawn with
(colour, width, dash, shown or not), the legend's entries in the app's order, and the power
axis's domain.

    tools/.venv/bin/python -m pytest tools/test_plot_periodogram_significance.py -q
"""

from __future__ import annotations

import pytest

from plot_extras_support import CASES as ALL_CASES, cases_of, close_all, render, rgb255, legend_of

CASES = cases_of("periodogram")


@pytest.fixture(autouse=True)
def _reset():
    yield
    close_all()


def test_the_cases_exist():
    assert set(CASES) >= {"periodogramSavedNoLine", "periodogramWhiteLine",
                          "periodogramRedNoise"}


def _line(ax, gid):
    found = [ln for ln in ax.get_lines() if ln.get_gid() == gid]
    return found[0] if found else None


def _same_curve(ln, x, y):
    # The points drawn: a value the app cannot draw is recorded as null (NaN, a gap there).
    got = [(a, b) for a, b in zip(ln.get_xdata(), ln.get_ydata()) if b == b]
    want = [(a, b) for a, b in zip(x, y) if b is not None]
    assert [a for a, _ in got] == pytest.approx([a for a, _ in want], rel=1e-9, abs=1e-9)
    assert [b for _, b in got] == pytest.approx([b for _, b in want], rel=1e-6, abs=1e-9)


@pytest.mark.parametrize("name", CASES)
def test_each_line_is_the_apps(name):
    _fig, ax, case = render(name)
    for i, s in enumerate(case["expected"]["periodogram"]["series"]):
        thr = _line(ax, f"series-{i}-threshold-line")
        bg = _line(ax, f"series-{i}-background-line")
        assert (thr is not None) == (s["curve"] is not None), (name, i, "significance line")
        assert (bg is not None) == (s["background"] is not None), (name, i, "background")
        if thr is not None:
            _same_curve(thr, s["x"], s["curve"])
            assert rgb255(thr.get_color()) == rgb255(s["thresholdline"]["colour"])
            _same_style(thr, s["thresholdline"])
        if bg is not None:
            _same_curve(bg, s["x"], s["background"])
            assert rgb255(bg.get_color()) == rgb255(s["backgroundline"]["colour"])
            _same_style(bg, s["backgroundline"])


def _same_style(ln, style):
    # The app's width (px, drawn at 0.75 pt each) and dash: matplotlib scales a dash pattern
    # by the width, so the pattern times the width is the app's dasharray.
    assert ln.get_linewidth() == pytest.approx(style["strokeWidth"] * 0.75)
    offset, dashes = ln._unscaled_dash_pattern
    if style["stroke"] == "solid":
        assert dashes is None
    else:
        want = [float(v) for v in style["stroke"].split(",")]
        assert [d * style["strokeWidth"] for d in dashes] == pytest.approx(want)


def test_the_red_case_uses_the_new_series_defaults():
    # Dashed 1 - alpha curve, dotted background, both 1.5 px (strokeStyles.js).
    s = ALL_CASES["periodogramRedNoise"]["expected"]["periodogram"]["series"][0]
    assert (s["thresholdline"]["stroke"], s["thresholdline"]["strokeWidth"]) == ("5, 5", 1.5)
    assert (s["backgroundline"]["stroke"], s["backgroundline"]["strokeWidth"]) == ("2, 2", 1.5)
    # The white case draws the demo's saved style, which is the dashed default since the demos
    # were regenerated in v84.2 (a saved style is kept as stored: see the app-side tests).
    w = ALL_CASES["periodogramWhiteLine"]["expected"]["periodogram"]["series"][0]
    assert (w["thresholdline"]["stroke"], w["thresholdline"]["strokeWidth"]) == ("5, 5", 1.5)


def test_the_white_line_is_flat_and_the_red_curve_is_not():
    exp = {c: render(c)[2]["expected"]["periodogram"]["series"][0]
           for c in ("periodogramWhiteLine", "periodogramRedNoise")}
    white = exp["periodogramWhiteLine"]["curve"]
    assert white and max(white) == min(white)
    assert exp["periodogramWhiteLine"]["kind"] == "white"
    red = [v for v in exp["periodogramRedNoise"]["curve"] if v is not None]
    assert red and max(red) > min(red)
    assert exp["periodogramRedNoise"]["kind"] == "red"


def test_the_red_curves_are_a_gap_below_the_nyquist_period():
    # The demo is hourly, so the Nyquist period is 2 h. The plot computes from 0.01 h; below
    # 2 h every period is an alias of a longer one (1.01 h sampled hourly is 101 h), and the
    # red curve there was the alias's power: 57.9 at 1.01 h, a spike at the left edge. The
    # app records null there and the export draws nothing (lombScargleSignificance.js).
    fig, ax, case = render("periodogramRedNoise")
    s = case["expected"]["periodogram"]["series"][0]
    below = [i for i, p in enumerate(s["x"]) if p < 2]
    assert below, "the case must reach below the Nyquist period"
    assert all(s["curve"][i] is None and s["background"][i] is None for i in below)
    assert all(s["curve"][i] is not None for i, p in enumerate(s["x"]) if p >= 2)
    for gid in ("series-0-threshold-line", "series-0-background-line"):
        ln = _line(ax, gid)
        drawn = [x for x, y in zip(ln.get_xdata(), ln.get_ydata()) if y == y]
        assert min(drawn) >= 2


@pytest.mark.parametrize("name", CASES)
def test_the_legend_lists_the_apps_entries(name):
    fig, _ax, case = render(name)
    leg = legend_of(fig)
    want = case["expected"]["legend"]["labels"]
    got = [t.get_text() for t in leg.get_texts()] if leg is not None else []
    assert got == want


@pytest.mark.parametrize("name", CASES)
def test_the_power_axis_fits_the_lines(name):
    _fig, ax, case = render(name)
    lo, hi = ax.get_ylim()
    want = case["expected"]["periodogram"]["ylims"]
    assert [lo, hi] == pytest.approx(want, rel=1e-6, abs=1e-9)
