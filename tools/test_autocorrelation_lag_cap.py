#!/usr/bin/env python3
"""
The lag count of compute_autocorrelation is bounded, and its times are put in order (C25,
2026-12-21), as in the app (utils/correlogram.js ACF_MAX_LAGS_PER_SAMPLE, ACF_WARNINGS;
src/lib/utils/correlogram.lagCap.test.js).

The count was (max lag or span) over the median step, with nothing to bound it on unevenly
spaced data: one time far from the rest (a mistyped year in one row) asked for tens of
millions of lags, and an infinite time or a span that overflows for infinitely many, so the
call did not return. Rows out of time order gave a result that depended on the row order.
Now: at most 1000 lags per valid sample, the lags stopping at the furthest pair of samples
inside the cap; rows with a non-finite time left out; rows sorted by time first; each said in
the result's 'warnings' and by the Rhythmicity Analysis and Moving Analysis nodes. The numbers
against the app are the parity fixtures plot-correlogram-lag-cap and
plot-correlogram-unsorted. Synthetic data only.

    tools/.venv/bin/python -m pytest tools/test_autocorrelation_lag_cap.py -q
"""

from __future__ import annotations

import math
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import ancir_runtime as rt  # noqa: E402

LIMITED = ('One or more times are far from the rest, so the lags were limited. '
           'Check the time column for a mistyped value.')
SORTED = 'The times were not in order, so the rows were sorted by time first.'
NON_FINITE = 'Rows whose time is not a finite number were left out.'

# 2206-01-01 16:40 typed for 2024-01-01 16:40, in hours since the first sample.
STRAY = 1595392.0 + 2.0 / 3.0


def minute_series(n):
    t = [i / 60 for i in range(n)]
    y = [50 + 40 * math.sin(2 * math.pi * i / 120) + ((i * 7919) % 13) for i in range(n)]
    return t, y


def timed(limit, fn):
    t0 = time.perf_counter()
    out = fn()
    assert time.perf_counter() - t0 < limit
    return out


def test_constants_are_the_apps():
    assert rt.ACF_MAX_LAGS_PER_SAMPLE == 1000
    assert rt.ACF_WARNINGS == {'lagsLimited': LIMITED, 'sorted': SORTED,
                               'nonFinite': NON_FINITE}


def test_one_stray_time_returns_limited_and_says_so():
    t, y = minute_series(600)
    t[-1] = STRAY
    r = timed(20, lambda: rt.compute_autocorrelation(t, y))
    assert r['warnings'] == [LIMITED]
    # The lags stop at the furthest pair inside the cap: the span of the other 599 rows.
    assert len(r['lags']) == 599
    assert abs(r['lags'][-1] - 598 / 60) < 1e-9
    assert abs(r['peakLag'] - 2) < 0.1


def test_the_cap_is_exact():
    y = [1, 5, 2, 7, 3]
    inside = rt.compute_autocorrelation([0, 1, 2, 4, 5000], y, 1, 5000)
    assert 'warnings' not in inside and len(inside['lags']) == 5001
    far = rt.compute_autocorrelation([0, 1, 2, 4, 6000], y, 1, 6000)
    assert far['warnings'] == [LIMITED]
    assert far['lags'] == [0, 1, 2, 3, 4] and far['counts'] == [5, 2, 2, 1, 1]


def test_always_returns():
    y5 = [1, 2, 4, 3, 7]
    s = timed(5, lambda: rt.compute_autocorrelation([-1e308, 0, 1, 3, 1e308], y5, 1))
    assert s['warnings'] == [LIMITED] and s['lags'] == [0, 1, 2, 3]
    timed(5, lambda: rt.compute_autocorrelation([-1e308, 0, 1, 3, 1e308], y5))
    r = timed(5, lambda: rt.compute_autocorrelation([0, 1e-300, 2e-300, 1], [1, 2, 4, 3]))
    assert r['warnings'] == [LIMITED] and r['lags'] == [0, 1e-300, 2e-300]
    for bin_size in (None, 1, 1e-200, 1e200):
        for max_lag in (None, 100, 1e300, math.inf):
            for t in ([-1e308, 0, 1, 3, 1e308], [0, 1, 3, 4, 1e15], [0, 1, 3, 4, math.inf]):
                out = timed(5, lambda: rt.compute_autocorrelation(t, y5, bin_size, max_lag))
                assert len(out['lags']) <= rt.ACF_MAX_LAGS_PER_SAMPLE * 5 + 1


def test_infinite_times_are_left_out():
    clean = rt.compute_autocorrelation([0, 1, 3, 4, 9], [1, 2, 4, 3, 7])
    for bad in (math.inf, -math.inf):
        r = rt.compute_autocorrelation([0, 1, bad, 3, 4, 9], [1, 2, 9, 4, 3, 7])
        assert r['warnings'] == [NON_FINITE]
        assert r['lags'] == clean['lags'] and r['correlations'] == clean['correlations']
        assert r['n'] == 5
    none = rt.compute_autocorrelation([math.inf, 1, -math.inf], [1, 2, 3])
    assert none['lags'] == [] and none['warnings'] == [NON_FINITE]


def test_row_order_does_not_matter():
    t = [0, 1, 1.5, 3, 4, 6, 6.5, 8, 9.5, 10, 12, 13.5, 15]
    y = [3, 1, 4, 1, 5, 9, 2, 6, 5, 3, 5, 8, 9]
    in_order = rt.compute_autocorrelation(t, y, 1, None, 0)
    assert 'warnings' not in in_order
    order = [7, 2, 11, 0, 9, 4, 12, 1, 6, 3, 10, 5, 8]
    r = rt.compute_autocorrelation([t[i] for i in order], [y[i] for i in order], 1, None, 0)
    assert r['warnings'] == [SORTED]
    assert r['lags'] == in_order['lags'] and r['counts'] == in_order['counts']
    # nan != nan: compare the empty slots by position, the rest exactly.
    assert len(r['correlations']) == len(in_order['correlations'])
    for a, b in zip(r['correlations'], in_order['correlations']):
        assert (math.isnan(a) and math.isnan(b)) or a == b


def node_warnings(capsys, node, run):
    capsys.readouterr()
    run()
    prefix = f'WARNING: {node}: '
    return [ln[len(prefix):] for ln in capsys.readouterr().err.splitlines()
            if ln.startswith(prefix)]


def test_rhythmicity_analysis_says_it(capsys):
    t, y = minute_series(300)
    t[-1] = STRAY
    raw = {1: t, 2: y}
    cols = {1: rt.Column(id=1, name='t', type='number', data=1, raw_data=raw),
            2: rt.Column(id=2, name='y', type='number', data=2, raw_data=raw)}
    said = node_warnings(capsys, 'Rhythmicity Analysis', lambda: rt.tp_rhythmicityanalysis(
        {'xIN': 1, 'yIN': [2], 'analysis': 'correlogram', 'out': {}}, cols, raw, {}))
    assert said == [LIMITED]


def test_moving_analysis_counts_the_windows(capsys):
    # One window of 12 samples in two bursts 2,000 h apart, the step 0.01 h: span / dt is
    # 200,000, over 1000 per sample.
    t = [i * 0.01 for i in range(6)] + [2000 + i * 0.01 for i in range(6)]
    y = [3, 1, 4, 1, 5, 9, 2, 6, 5, 3, 5, 8]
    said = node_warnings(capsys, 'Moving Analysis', lambda: rt.compute_moving_windows(
        t, [y], [0], 2000.06, ['peak_lag'], {'analysis': 'correlogram'}))
    assert said == [f'1 of 1 window: {LIMITED}']
    order = [5, 0, 3, 1, 4, 2]
    said = node_warnings(capsys, 'Moving Analysis', lambda: rt.compute_moving_windows(
        [t[i] for i in order], [[y[i] for i in order]], [0], 0.06, ['peak_lag'],
        {'analysis': 'correlogram'}, labels=['Activity']))
    assert said == [f'1 of 1 window for Activity: {SORTED}']
