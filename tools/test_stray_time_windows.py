#!/usr/bin/env python3
"""
One time far from the rest does not decide how long the double-logistic fit runs or how many
windows Moving Analysis lists (C27 and C28, 2026-12-25), as in the app
(src/lib/utils/doublelogistic.js, movinganalysis.js, strayTime.js and their tests).

A year mistyped as 2206 in a day of 1-min data made the periodic double logistic sum 66,000
cycles at each of 1,440 samples (the fit did not return) and gave Moving Analysis 132,946
windows, nearly all blank. Now the sums visit the tiles near each sample, with the same
result as summing them all, and the windows without data in a gap of more than
MOVING_MAX_BLANK_WINDOWS of them are left out and counted. The nodes say so. The numbers
against the app are the parity fixtures tp-doublelogistic-stray-time (and -flat-edges),
util-movingwindows-stray-time and tp-movinganalysis-stray-time. Synthetic data only.

    tools/.venv/bin/python -m pytest tools/test_stray_time_windows.py -q
"""

from __future__ import annotations

import math
import sys
import time
from pathlib import Path

import numpy as np
import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import ancir_runtime as rt  # noqa: E402

FIT = ('One or more times are far from the rest, so the fit covers a mostly empty record and may '
       'mean little. Check the time column for a mistyped value.')
WINDOWS = ('One or more times are far from the rest, so many of the windows hold no data. Check '
           'the time column for a mistyped value.')
YEAR_2206 = 1595424.0


def day(far=None):
    t = [i / 60 for i in range(1440)]
    x = [50 + 40 * math.cos(2 * math.pi * (h - 8) / 24) + (i * 7919) % 13
         for i, h in enumerate(t)]
    if far is not None:
        t[-1] = far
    return t, x


def timed(limit, fn):
    t0 = time.perf_counter()
    out = fn()
    assert time.perf_counter() - t0 < limit
    return out


def left_out_text(n):
    return (f'One or more times are far from the rest, so {n} windows that hold no data, in the '
            'empty stretch between them, were left out of the output. Check the time column for '
            'a mistyped value.')


def test_constants_are_the_apps():
    assert (rt.DL_SATURATED, rt.DL_TAIL, rt.DL_MAX_TILES, rt.DL_TILE_BLOCKS, rt.DL_FAR) == (
        40, 1e-13, 5000, 500, 50)
    assert rt.MOVING_MAX_BLANK_WINDOWS == 50000
    assert (rt.STRAY_TIME_MAX_SHARE, rt.STRAY_TIME_SPAN_RATIO) == (0.05, 100)
    assert (rt.STRAY_TIME_FIT_WARNING, rt.STRAY_TIME_WINDOWS_WARNING) == (FIT, WINDOWS)


@pytest.mark.parametrize('far', [366 * 24.0, YEAR_2206, 1e12, -YEAR_2206])
def test_the_fit_returns_and_is_the_fit_of_the_day(far):
    clean = rt.fit_double_logistic(*day(), {'periodic': True})
    res = timed(30, lambda: rt.fit_double_logistic(*day(far), {'periodic': True}))
    assert res['rSquared'] > 0.98
    assert abs(res['parameters']['T'] - clean['parameters']['T']) < 0.2


@pytest.mark.parametrize('k1,k2', [(0.05, 0.7), (0.3, 0.03), (2, 60), (400, 0.05), (-0.2, 0.5)])
def test_leaving_tiles_out_changes_no_bit(k1, k2):
    """Against summing every tile of the range, over 500 cycles."""
    ta = np.arange(0, 12000, 7.3)
    m = [-3.0, 7.0, k1, 6.0, k2, 17.0, 24.0]
    jr = rt._dl_jrange(ta.tolist(), m[3], m[5], m[6])
    every = np.full(ta.size, m[0])
    for j in range(jr[0], jr[1] + 1):
        every += m[1] * (rt._np_sig_js(k1 * (ta - 6.0 - j * 24.0))
                         - rt._np_sig_js(k2 * (ta - 17.0 - j * 24.0)))
    assert np.array_equal(rt._dl_eval_tiles(ta, m, jr), every)


def test_windows_with_no_data_in_a_huge_gap_are_left_out():
    t, _ = day(YEAR_2206)
    starts, left_out = timed(5, lambda: rt.moving_window_plan(t, 6, 1))
    assert 24 <= len(starts) < 40 and left_out > rt.MOVING_MAX_BLANK_WINDOWS
    assert rt.stray_window_warning(t, left_out) == left_out_text(left_out)
    assert all(any(s <= h < s + 6 for h in t) for s in starts)
    # The number listed does not depend on the distance; an absurd time returns too.
    assert len(rt.moving_window_plan(day(YEAR_2206 * 1000)[0], 6, 1)[0]) < 40
    assert len(rt.moving_window_plan(day(1e300)[0], 6, 1)[0]) < 40


def test_an_ordinary_gap_keeps_every_window():
    two = [i / 4 for i in range(96)] + [5 * 8766 + i / 4 for i in range(96)]
    starts, left_out = rt.moving_window_plan(two, 6, 1)
    assert left_out == 0
    assert starts == [float(i) for i in range(5 * 8766 + 24 - 6 + 1)]
    assert rt.stray_window_warning(two, 0) is None
    near = day(366 * 24.0)[0]
    assert rt.moving_window_plan(near, 6, 1)[1] == 0
    assert rt.stray_window_warning(near, 0) == WINDOWS


def _columns(far):
    t, x = day(far)
    raw = {1: t, 2: x}
    cols = {i: rt.Column(id=i, name=n, type='number', data=i, raw_data=raw)
            for i, n in ((1, 't'), (2, 'y'))}
    return cols, raw


@pytest.mark.parametrize('far,said', [(None, False), (YEAR_2206, True)])
def test_the_nodes_say_so(far, said, capsys):
    out = {'out': {}}
    cols, raw = _columns(far)
    rt.tp_doublelogistic({'xIN': 1, 'yIN': [2], **out}, cols, raw, {})
    assert (f'WARNING: Double Logistic: {FIT}' in capsys.readouterr().err) is said
    rt.tp_fitfunction({'xIN': 1, 'yIN': [2], 'model': 'doublelogistic', **out}, cols, raw, {})
    assert (f'WARNING: Fit Function: {FIT}' in capsys.readouterr().err) is said
    rt.tp_movinganalysis({'xIN': 1, 'yIN': [2], 'windowSize': 6, 'stepSize': 1,
                          'analysis': 'summary', **out}, cols, raw, {})
    err = capsys.readouterr().err
    n = rt.moving_window_plan(day(far)[0], 6, 1)[1]
    assert (f'WARNING: Moving Analysis: {left_out_text(n)}' in err) is said
