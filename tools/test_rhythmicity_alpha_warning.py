#!/usr/bin/env python3
"""
Rhythmicity Analysis: a significance level outside what the analysis accepts keeps its
fallback (FFT: the tests run at 0.05; Lomb-Scargle: threshold_power and red_level are blank)
and is named in a node warning with the allowed range. The app's side is
RhythmicityAnalysis.svelte rhythmicityAlphaWarning, pinned with the same strings in
src/lib/tableProcesses/RhythmicityAnalysis.lsSignificance.test.js. The R port is checked
through Rscript when it is installed.

    tools/.venv/bin/python -m pytest tools/test_rhythmicity_alpha_warning.py -q
"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import ancir_runtime as rt  # noqa: E402

LS = {'analysis': 'periodogram', 'pgMethod': 'Lomb-Scargle', 'pgBackground': 'white'}
FFT = {'analysis': 'fft', 'fftBackground': 'white'}

# (args, the app's warning) from the JS test.
CASES = [
    ({**LS, 'pgAlpha': 0.05}, ''),
    ({**LS, 'pgAlpha': 0.5}, ''),
    (dict(LS), ''),
    ({**LS, 'pgAlpha': 0.7},
     'Alpha 0.7 is outside (0, 0.5] for Lomb-Scargle, so threshold_power is blank.'),
    ({**LS, 'pgAlpha': 0, 'pgBackground': 'red'},
     'Alpha 0 is outside (0, 0.5] for Lomb-Scargle, so threshold_power and red_level are '
     'blank.'),
    ({**LS, 'pgMethod': 'Chi-squared', 'pgAlpha': 0.7}, ''),
    ({**FFT, 'fftAlpha': 0.05}, ''),
    ({**FFT, 'fftAlpha': 0.9}, ''),
    ({**FFT, 'fftAlpha': 1.5},
     'Alpha 1.5 is outside (0, 1), so the FFT significance tests (fisher_p, red_p) use 0.05.'),
    ({**FFT, 'fftAlpha': 2},
     'Alpha 2 is outside (0, 1), so the FFT significance tests (fisher_p, red_p) use 0.05.'),
]


@pytest.mark.parametrize('args,want', CASES)
def test_python_warning_text(args, want):
    assert rt.rhythmicity_alpha_warning(args) == want


def test_python_node_prints_the_warning_once(capsys):
    t = list(range(96))
    raw = {1: t, 2: [float((i * 7) % 11) for i in t]}
    cols = {1: rt.Column(id=1, name='t', type='number', data=1, raw_data=raw),
            2: rt.Column(id=2, name='y', type='number', data=2, raw_data=raw)}
    args = {'xIN': 1, 'yIN': [2], 'analysis': 'fft', 'fftAlpha': 1.5, 'fftFreqStep': 0,
            'fftBackground': 'white', 'out': {}}
    rt.tp_rhythmicityanalysis(dict(args), cols, raw, {})
    err = capsys.readouterr().err
    assert err.count('WARNING: Rhythmicity Analysis: Alpha 1.5 is outside (0, 1), so the FFT '
                     'significance tests (fisher_p, red_p) use 0.05.') == 1
    rt.tp_rhythmicityanalysis({**args, 'fftAlpha': 0.05}, cols, raw, {})
    assert 'Alpha' not in capsys.readouterr().err


@pytest.mark.skipif(shutil.which('Rscript') is None, reason='Rscript not installed')
def test_r_warning_text():
    def r_value(v):
        return f'"{v}"' if isinstance(v, str) else repr(v)
    calls = []
    for args, _ in CASES:
        lst = ', '.join(f'{k} = {r_value(v)}' for k, v in args.items())
        calls.append(f'rhythmicity_alpha_warning(list({lst}))')
    code = (f'source("{HERE / "ancir_runtime.R"}"); '
            f'cat(jsonlite::toJSON(c({", ".join(calls)})))')
    out = subprocess.run(['Rscript', '-e', code], capture_output=True, text=True, check=True)
    assert json.loads(out.stdout) == [want for _, want in CASES]
