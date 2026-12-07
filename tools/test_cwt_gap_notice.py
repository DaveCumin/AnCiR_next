#!/usr/bin/env python3
"""
The CWT shares the FFT's gap rule (fft.js FFT_GAP_RULE, used through regridUniform by
utils/cwt.js cwtFromSeries): a run of up to 3 missing samples is filled by linear
interpolation and the CWT plot's Data tab says so in the FFT's words; a longer run is refused
with a reason that names the gap and the limit; genuinely uneven sampling is still refused.
The Python port (cwt_from_series, plot_cwt) says the same texts; the app's side is pinned
with the same strings in src/lib/utils/cwt.test.js. There is no CWT in the R port.
Synthetic data only.

    tools/.venv/bin/python -m pytest tools/test_cwt_gap_notice.py -q
"""

from __future__ import annotations

import math
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import ancir_runtime as rt  # noqa: E402

N = 240  # ten days, hourly
T = list(range(N))


def cosine(blank=()):
    y = [math.cos(2 * math.pi * t / 24) for t in T]
    for i in blank:
        y[i] = float('nan')
    return y


def test_two_blank_values_are_filled_with_the_ffts_notice():
    r = rt.cwt_from_series(T, cosine([100, 101]))
    assert r['valid']
    assert r['warnings'] == ['2 missing samples were filled by linear interpolation on the '
                             '1 h grid (longest run 2).']
    assert r['nFilled'] == 2
    assert r['times'] == [float(t) for t in T]
    assert len(r['power'][0]) == N


def test_the_notice_is_the_ffts_word_for_word():
    t, y = T, cosine([7])
    assert rt.cwt_from_series(t, y)['warnings'] == rt.compute_fft(t, y)['warnings']


def test_absent_rows_are_filled_like_blank_values():
    keep = [i for i in T if i not in (100, 101)]
    a = rt.cwt_from_series(keep, [cosine()[i] for i in keep])
    b = rt.cwt_from_series(T, cosine([100, 101]))
    assert a['warnings'] == b['warnings']
    assert len(a['times']) == len(b['times']) == N


def test_a_run_of_four_is_refused_naming_the_gap():
    r = rt.cwt_from_series(T, cosine([10, 120, 121, 122, 123]))
    assert not r['valid']
    assert r['warnings'] == []
    assert r['reason'] == (
        'the record has a gap of 4 h (4 missing samples in a row at the 1 h interval; 5 '
        'missing in all). The CWT needs evenly spaced samples and fills at most 3 in a row. '
        'Analyse the segments either side separately, or bin the data to a coarser interval.')


def test_uneven_sampling_is_still_refused():
    t = [i + (0.05 if i % 2 else 0) for i in T]
    r = rt.cwt_from_series(t, cosine())
    assert not r['valid']
    assert r['reason'] == ('sampling is not uniform (intervals vary by 5.0% of the 1 h step). '
                           'Bin or interpolate first.')


def test_plot_refusal_lines_match_plotrefusal_js():
    reason = rt.cwt_from_series(T, cosine([10, 120, 121, 122, 123]))['reason']
    # Balanced, as plotRefusal.test.js pins for the same message: greedy packing gave
    # 37/38/32 characters, balancing 37/34/36 in the same three lines.
    assert rt.plot_refusal_lines([('', reason)], 40, 'No scalogram') == [
        'No scalogram: the record has a gap of',
        '4 h (4 missing samples in a row at',
        'the 1 h interval; 5 missing in all).']


def test_python_cwt_plot_export_says_the_gap(capsys):
    from test_plot_overlays import load_demo
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt

    def warnings_for(drop):
        plot, cols = load_demo('demo-cwt-period-change', 'cwt')
        y_col = rt._resolve_plot_col(plot['plot']['data'][0]['y'], cols)
        vals = list(y_col.raw_data[y_col.data])
        for i in drop:
            vals[i] = float('nan')
        y_col.raw_data[y_col.data] = vals
        fig, ax = plt.subplots()
        capsys.readouterr()
        try:
            rt.plot_cwt(plot, cols, ax)
        finally:
            plt.close(fig)
        lines = [ln for ln in capsys.readouterr().err.splitlines()
                 if ln.startswith('WARNING: CWT')]
        return plot['name'], lines, ax._ancir_cwt['transform']

    name, got, tr = warnings_for([])
    assert got == [] and tr['valid']
    name, got, tr = warnings_for([50, 51])
    assert tr['valid']
    assert len(got) == 1 and got[0].startswith(
        f'WARNING: CWT "{name}": 2 missing samples were filled by linear interpolation on the ')
    name, got, tr = warnings_for([50, 51, 52, 53])
    assert not tr['valid']
    assert len(got) == 1 and got[0].startswith(
        f'WARNING: CWT "{name}": No scalogram: the record has a gap of ')


if __name__ == '__main__':
    sys.exit(pytest.main([__file__, '-q']))
