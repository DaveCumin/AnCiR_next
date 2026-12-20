#!/usr/bin/env python3
"""
Cross-correlation's automatic lag window and its cap (decision of 2026-12-20), Python side:
the same rule, constant and notice as the app's utils/crossCorrelation.js (resolveMaxLag,
AUTO_MAX_LAG_CAP, lagCapNotice; crossCorrelation.test.js pins them there). Auto (max lag 0 or
blank) is a quarter of the shorter series, at least 1 and at most 500 lags each side; an
explicit max lag is used as given, past the cap too. The node prints the notice when the cap
applied. The numbers behind a capped run are compared with the app by the parity fixtures
(util-crosscorrelation-auto-capped, util-crosscorrelation-explicit-above-cap,
tp-crosscorrelation-auto-capped).

    tools/.venv/bin/python -m pytest tools/test_cross_correlation_lag_cap.py -q
"""

from __future__ import annotations

import math
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import ancir_runtime as rt  # noqa: E402

NOTICE = 'Lags limited to ±500 samples for speed. Set Max lag to look further.'


def test_cap_and_notice_match_the_app():
    assert rt.AUTO_MAX_LAG_CAP == 500
    assert rt.lag_cap_notice() == NOTICE


def test_auto_is_a_quarter_up_to_the_cap():
    # quarter = 499, 500, 501
    assert rt.resolve_max_lag(1999, 5000) == (499, True, False)
    assert rt.resolve_max_lag(2000, 5000) == (500, True, False)
    assert rt.resolve_max_lag(2003, 5000) == (500, True, False)
    assert rt.resolve_max_lag(5000, 2004) == (500, True, True)
    assert rt.resolve_max_lag(20000, 20000) == (500, True, True)
    for blank in (0, None, math.nan, -3, math.inf):
        assert rt.resolve_max_lag(4000, 4000, blank) == (500, True, True)


def test_short_series_unchanged():
    assert rt.resolve_max_lag(20, 20) == (5, True, False)
    assert rt.resolve_max_lag(20, 9) == (2, True, False)
    assert rt.resolve_max_lag(3, 3) == (1, True, False)
    assert rt.resolve_max_lag(0, 0) == (1, True, False)


def test_explicit_max_lag_is_not_capped():
    assert rt.resolve_max_lag(4000, 4000, 501) == (501, False, False)
    assert rt.resolve_max_lag(4000, 4000, 1000.9) == (1000, False, False)
    assert rt.resolve_max_lag(4000, 3000, 99999) == (2999, False, False)
    assert rt.resolve_max_lag(20, 20, 4) == (4, False, False)


def _series(n, shift):
    return [(((i - shift) * 7919) % 1013) / 1013 for i in range(n)]


def test_result_reports_the_window():
    res = rt.cross_correlation(_series(2004, 0), _series(2004, 3))
    assert (res['lags'][0], res['lags'][-1], len(res['lags'])) == (-500, 500, 1001)
    assert (res['maxLag'], res['autoLag'], res['lagCapped']) == (500, True, True)
    short = rt.cross_correlation(_series(20, 0), _series(20, 3))
    assert (short['maxLag'], short['autoLag'], short['lagCapped']) == (5, True, False)


def _cols(n):
    raw = {1: _series(n, 0), 2: _series(n, 3)}
    return {1: rt.Column(id=1, name='a', type='number', data=1, raw_data=raw),
            2: rt.Column(id=2, name='b', type='number', data=2, raw_data=raw)}, raw


def test_node_prints_the_notice_only_when_capped(capsys):
    args = {'xIN': 1, 'yIN': 2, 'maxLag': 0, 'method': 'pearson', 'out': {}}
    cols, raw = _cols(2004)
    rt.tp_crosscorrelation(dict(args), cols, raw, {})
    assert f'WARNING: Cross-correlation: {NOTICE}' in capsys.readouterr().err
    # An explicit max lag past the cap: used as given, nothing to say.
    rt.tp_crosscorrelation({**args, 'maxLag': 520}, cols, raw, {})
    assert 'Lags limited' not in capsys.readouterr().err
    # A short series (a quarter within the cap): silent.
    cols, raw = _cols(40)
    rt.tp_crosscorrelation(dict(args), cols, raw, {})
    assert 'Lags limited' not in capsys.readouterr().err
