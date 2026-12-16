#!/usr/bin/env python3
"""
The binned periodograms' period-step notice (Analysis book Ch 7 review, 2026-12-16), Python
side: the same text as the app's utils/periodogram.js periodStepNotice (whose tests,
periodogram.stepNotice.test.js, pin the wording), printed by Rhythmicity Analysis, Moving
Analysis and the exported Periodogram plot. Chi-squared and Enright fold at a whole number of
bins, so trial periods closer than one bin are the same fold and a finer step adds nothing.

    tools/.venv/bin/python -m pytest tools/test_period_step_notice.py -q
"""

from __future__ import annotations

import math
import sys
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import ancir_runtime as rt  # noqa: E402

STEP_01_BIN_1 = ('Period step 0.1 h is finer than the bin size (1 h). Chi-squared folds the data '
                 'into a whole number of bins per cycle, so trial periods that round to the same '
                 'number of bins are the same fold: the periodogram has a point only every 1 h '
                 '(one bin), whatever the step. For a finer estimate use Lomb-Scargle.')


def test_text_matches_the_app():
    assert rt.period_step_notice(0.1, 1, 1, 'Chi-squared') == STEP_01_BIN_1
    assert rt.period_step_notice(0.1, 1, 0.25, 'Enright') == (
        'Period step 0.1 h is finer than the bin size (1 h). Enright folds the data into a whole '
        'number of bins per cycle, so trial periods that round to the same number of bins are '
        'the same fold: the periodogram has a point only every 1 h (one bin), whatever the '
        'step. For a finer estimate use a smaller bin size (down to the sampling interval, '
        '0.25 h) or Lomb-Scargle.')
    assert rt.period_step_notice(0.5, 0.1, 1, 'Chi-squared') == (
        'Period step 0.5 h is finer than the bin Chi-squared folds at (1 h, the sampling '
        'interval, as the bin size 0.1 h is finer). Chi-squared folds the data into a whole '
        'number of bins per cycle, so trial periods that round to the same number of bins are '
        'the same fold: the periodogram has a point only every 1 h (one bin), whatever the '
        'step. For a finer estimate use Lomb-Scargle.')
    assert rt.period_step_notice(1, 1, 1, 'Chi-squared') == ''
    assert rt.period_step_notice(0.999, 1, 1, 'Enright') == ''
    assert rt.period_step_notice(0.1, 1, 1, 'Lomb-Scargle') == ''
    assert 'Period step 0.1 is finer than the bin size (1).' in rt.period_step_notice(
        0.1, 1, 1, 'Chi-squared', hours=False)
    for bad in (math.nan, 0, -1, None):
        assert rt.period_step_notice(bad, 1, 1, 'Enright') == ''
        assert rt.period_step_notice(0.1, bad, 1, 'Enright') == ''
    assert rt.period_step_notice(0.1, 1, math.nan, 'Enright').endswith(
        'For a finer estimate use Lomb-Scargle.')


def test_fine_bin_notice_speaks_first():
    t = list(range(240))
    notice = rt.periodogram_bin_notice('Chi-squared', t, 0.1, 240, 28, 0.05)
    assert notice.startswith('Bin size 0.1 h is finer than the sampling interval (1 h).')
    assert 'Period step' not in notice
    assert rt.periodogram_bin_notice('Enright', t, 1, 240, 28, 0.1) == \
        STEP_01_BIN_1.replace('Chi-squared', 'Enright')
    assert rt.periodogram_bin_notice('Lomb-Scargle', t, 1, 240, 28, 0.1) == ''


def _cols(days):
    t = list(range(24 * days))
    raw = {1: t, 2: [10 + 3 * math.cos(2 * math.pi * h / 24) + math.sin(h * 1.3) for h in t]}
    return {1: rt.Column(id=1, name='t', type='number', data=1, raw_data=raw),
            2: rt.Column(id=2, name='y', type='number', data=2, raw_data=raw)}, raw


def test_nodes_and_plot_print_it(capsys):
    cols, raw = _cols(10)
    args = {'xIN': 1, 'yIN': [2], 'analysis': 'periodogram', 'pgMethod': 'Enright',
            'periodMin': 20, 'periodMax': 28, 'periodStep': 0.1, 'pgBinSize': 1, 'out': {}}
    rt.tp_rhythmicityanalysis(dict(args), cols, raw, {})
    err = capsys.readouterr().err
    # A numeric x (not a time column): no unit, as the app.
    assert ('WARNING: Rhythmicity Analysis: '
            + rt.period_step_notice(0.1, 1, 1, 'Enright', hours=False)) in err
    assert 'point only every 1 (one bin)' in err
    rt.tp_rhythmicityanalysis({**args, 'periodStep': 1}, cols, raw, {})
    assert 'Period step' not in capsys.readouterr().err
    rt.tp_movinganalysis({**args, 'windowSize': 120, 'stepSize': 24, 'binLabel': 'start',
                          'out': {}}, cols, raw, {})
    assert capsys.readouterr().err.count('WARNING: Moving Analysis: Period step 0.1') == 1
    plot = {'name': 'P', 'type': 'periodogram',
            'plot': {'periodSteps': 0.25,
                     'data': [{'x': {'refId': 1}, 'y': {'refId': 2}, 'method': 'Chi-squared',
                               'binSize': 1}]}}
    fig, ax = plt.subplots()
    try:
        rt.plot_periodogram(plot, cols, ax)
    finally:
        plt.close(fig)
    assert 'WARNING: Periodogram "P": Period step 0.25 is finer than the bin size (1).' in \
        capsys.readouterr().err
