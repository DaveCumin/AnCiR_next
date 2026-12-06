#!/usr/bin/env python3
"""
The FFT fills a run of up to 3 missing samples by linear interpolation (fft.js FFT_GAP_RULE)
and refuses a longer gap; the app says either on the Rhythmicity Analysis node and in the FFT
plot's Data tab. The Python port prints the same texts as node warnings (the Rhythmicity
Analysis node, and the FFT plot export), and the R port the node's. The app's side is pinned
with the same strings in src/lib/tableProcesses/RhythmicityAnalysis.notices.test.js.
Synthetic data only. The R port is checked through Rscript when it is installed.

    tools/.venv/bin/python -m pytest tools/test_fft_gap_notice.py -q
"""

from __future__ import annotations

import json
import math
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import ancir_runtime as rt  # noqa: E402

INTERP3 = ('3 missing samples were filled by linear interpolation on the 0.25 h grid '
           '(longest run 2).')
INTERP1 = ('1 missing sample was filled by linear interpolation on the 0.25 h grid '
           '(longest run 1).')
REFUSED = ('No FFT: the record has a gap of 1 h (4 missing samples at the 0.25 h interval). '
           'The FFT needs evenly spaced samples and fills at most 3 in a row. Use the '
           'Lomb-Scargle periodogram, which handles gaps, or analyse the segments either side '
           'separately.')
SHORT_RED = ('1 missing sample was filled by linear interpolation on the 1 h grid (longest run '
             '1). Only 24 samples: the lag-1 autocorrelation is imprecise (standard error about '
             '0.20).')

FFT_ARGS = {'xIN': 1, 'yIN': [2], 'analysis': 'fft', 'fftFreqStep': 0, 'fftAlpha': 0.05,
            'fftBackground': 'white', 'out': {}}


def series(drop=()):
    """The JS test's record: 10 days at 0.25 h, 24 h and 7 h rhythms, `drop` rows blank."""
    t = [i * 0.25 for i in range(960)]
    y = [math.sin(2 * math.pi * ti / 24) + 0.4 * math.sin(2 * math.pi * ti / 7) +
         0.3 * (((i * 7919) % 13) / 13 - 0.5) for i, ti in enumerate(t)]
    for i in drop:
        y[i] = float('nan')
    return t, y


def short_series():
    """24 hourly samples, row 10 blank (the JS test's red-noise case)."""
    t = list(range(24))
    y = [math.sin(2 * math.pi * ti / 8) + 0.1 * ((ti * 7) % 5) for ti in t]
    y[10] = float('nan')
    return t, y


CASES = [
    ('complete', series(), 'white', []),
    ('three filled', series([100, 101, 500]), 'white', [INTERP3]),
    ('one filled', series([300]), 'white', [INTERP1]),
    ('long gap refused', series([200, 201, 202, 203]), 'white', [REFUSED]),
    ('red notes follow', short_series(), 'red', [SHORT_RED]),
]


def node_warnings(capsys, t, y, background):
    raw = {1: list(t), 2: list(y)}
    cols = {1: rt.Column(id=1, name='t', type='number', data=1, raw_data=raw),
            2: rt.Column(id=2, name='y', type='number', data=2, raw_data=raw)}
    capsys.readouterr()
    rt.tp_rhythmicityanalysis({**FFT_ARGS, 'fftBackground': background}, cols, raw, {})
    prefix = 'WARNING: Rhythmicity Analysis: '
    return [line[len(prefix):] for line in capsys.readouterr().err.splitlines()
            if line.startswith(prefix)]


@pytest.mark.parametrize('label,data,background,want', CASES, ids=[c[0] for c in CASES])
def test_python_rhythmicity_fft_notice(capsys, label, data, background, want):
    t, y = data
    assert node_warnings(capsys, t, y, background) == want


def test_python_fft_plot_export_says_the_gap(capsys):
    from test_plot_overlays import load_demo
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt

    def warnings_for(drop):
        plot, cols = load_demo('demo-fft-rhythm', 'fft')
        y_col = cols[plot['plot']['data'][0]['y']['refId']]
        vals = list(y_col.raw_data[y_col.data])
        for i in drop:
            vals[i] = float('nan')
        y_col.raw_data[y_col.data] = vals
        fig, ax = plt.subplots()
        capsys.readouterr()
        try:
            rt.plot_fft(plot, cols, ax)
        finally:
            plt.close(fig)
        return plot['name'], [line for line in capsys.readouterr().err.splitlines()
                              if line.startswith('WARNING: FFT')]

    name, got = warnings_for([])
    assert got == []
    name, got = warnings_for([50, 51])
    assert got == [f'WARNING: FFT "{name}": 2 missing samples were filled by linear '
                   'interpolation on the 1 h grid (longest run 2).']
    name, got = warnings_for([50, 51, 52, 53])
    assert len(got) == 1 and got[0].startswith(
        f'WARNING: FFT "{name}": No spectrum: the record has a gap of 4 h (4 missing samples '
        'at the 1 h interval).')


@pytest.mark.skipif(shutil.which('Rscript') is None, reason='Rscript not installed')
def test_r_rhythmicity_fft_notice(tmp_path):
    def r_num(v):
        return 'NaN' if isinstance(v, float) and math.isnan(v) else repr(float(v))

    calls = []
    for _, (t, y), background, _ in CASES:
        calls.append(
            f'run(c({", ".join(r_num(v) for v in t)}), c({", ".join(r_num(v) for v in y)}), '
            f'"{background}")')
    code = f'''
source("{HERE / "ancir_runtime.R"}")
run <- function(t, y, background) {{
  env <- new.env()
  env$raw_data <- list("1" = as.list(t), "2" = as.list(y))
  env$cols <- list("1" = new_column(id = 1, name = "t", type = "number", data = 1),
                   "2" = new_column(id = 2, name = "y", type = "number", data = 2))
  got <- character(0)
  withCallingHandlers(tp_rhythmicityanalysis(list(
    xIN = 1, yIN = list(2), analysis = "fft", fftFreqStep = 0, fftAlpha = 0.05,
    fftBackground = background, out = list()), env), warning = function(w) {{
      got <<- c(got, conditionMessage(w)); invokeRestart("muffleWarning")
    }})
  I(sub("^Rhythmicity Analysis: ", "", got))
}}
cat(jsonlite::toJSON(list({", ".join(calls)})))
'''
    script = tmp_path / 'fft_gap_notice.R'
    script.write_text(code)
    out = subprocess.run(['Rscript', str(script)], capture_output=True, text=True, check=True)
    assert json.loads(out.stdout) == [want for *_, want in CASES]
