#!/usr/bin/env python3
"""
The exported FFT's significance line checked against the APP (tools/parity/plot_extras_app.json,
the 'fftSignif' cases of src/lib/_parity/emitPlotExtras.svelte.test.js): the demo FFT with the
line switched on, flat at Fisher's g threshold (white noise) or the AR(1) confidence curve (red
noise, at 1% and in frequency mode, and on a log magnitude axis with phase shown).

Pinned here:
  - the line: drawn or not, its x and y to 1e-6 of the app's, its colour (an automatic colour
    is the series' own), width and dash;
  - the magnitude axis's ticks (the line counts as data for the range), exactly;
  - the legend's entries: magnitude, then "<series> threshold (<noise>, <level>%)", then phase.

    tools/.venv/bin/python -m pytest tools/test_plot_fft_significance.py -q
"""

from __future__ import annotations

import pytest

from plot_extras_support import cases_of, close_all, render, rgb255, legend_of

CASES = cases_of("fftSignif")


@pytest.fixture(autouse=True)
def _reset():
    yield
    close_all()


def ticks_on(a, axis):
    lo, hi = sorted(a.get_ylim() if axis == "y" else a.get_xlim())
    ax_ = a.yaxis if axis == "y" else a.xaxis
    eps = 1e-9 * abs(hi - lo)
    return [(loc, lab.get_text()) for loc, lab in zip(ax_.get_ticklocs(), ax_.get_ticklabels())
            if lo - eps <= loc <= hi + eps]


def test_there_are_cases():
    assert len(CASES) >= 4


def test_a_line_stored_without_a_style_takes_the_dashed_default():
    from plot_extras_support import CASES as ALL_CASES
    thr = ALL_CASES["fftSignifDefaultStyle"]["expected"]["fft"]["series"][0]["threshold"]
    assert (thr["stroke"], thr["strokeWidth"], thr["draw"]) == ("5, 5", 1.5, True)


@pytest.mark.parametrize("name", CASES)
def test_the_line_is_the_apps(name):
    _fig, ax, case = render(name)
    colours = case["plotJSON"].get("seriesColours") or []
    for i, s in enumerate(case["expected"]["fft"]["series"]):
        thr = s["threshold"]
        line = [ln for ln in ax.get_lines() if ln.get_gid() == f"series-{i}-threshold-line"]
        assert bool(line) == thr["draw"], name
        if not line:
            continue
        ln = line[0]
        assert list(ln.get_xdata()) == pytest.approx(s["x"], rel=1e-9, abs=1e-9)
        assert list(ln.get_ydata()) == pytest.approx(thr["y"], rel=1e-6, abs=1e-9)
        want = thr["colour"] or (colours[i].get("line") if i < len(colours) else None)
        assert rgb255(ln.get_color()) == rgb255(want), name
        assert ln.get_linewidth() == pytest.approx(thr["strokeWidth"] * 0.75)
        # A dashed line carries a dash pattern (test_plot_series_marks pins its lengths).
        assert (ln._dash_pattern[1] is None) == (thr["stroke"] == "solid"), name


@pytest.mark.parametrize("name", CASES)
def test_the_magnitude_axis_keeps_the_apps_ticks(name):
    _fig, ax, case = render(name)
    for pos, axis in (("bottom", "x"), ("left", "y")):
        want = case["expected"]["axes"][pos]
        got = ticks_on(ax, axis)
        assert [lab for _, lab in got] == [t["label"] for t in want["ticks"]], (name, pos)


@pytest.mark.parametrize("name", CASES)
def test_the_legend_names_the_line(name):
    fig, _ax, case = render(name)
    leg = legend_of(fig)
    exp = case["expected"]["legend"]
    assert case["plotJSON"]["plot"]["legend"].get("show")
    assert [t.get_text() for t in leg.get_texts()] == exp["labels"]
    assert any(" threshold (" in lab for lab in exp["labels"])
