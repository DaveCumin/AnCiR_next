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
import math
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

# Chi-squared outside (0, 1): the Sidak line is Infinity, 0 or NaN and the peak is the largest
# power (RhythmicityAnalysis.notices.test.js pins the same text for the app).
CHI_MSG = ('Alpha {} is outside (0, 1) for Chi-squared, so threshold is not a significance '
           'level and peak_period is the period of largest power, not of largest power above '
           'threshold.')

# (args, the app's warning) from the JS tests.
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
    ({**LS, 'pgMethod': 'Chi-squared', 'pgAlpha': 0.9999}, ''),
    ({'analysis': 'periodogram', 'pgMethod': 'Chi-squared'}, ''),
    ({**LS, 'pgMethod': 'Chi-squared', 'pgAlpha': 1.5}, CHI_MSG.format('1.5')),
    ({**LS, 'pgMethod': 'Chi-squared', 'pgAlpha': 1}, CHI_MSG.format('1')),
    ({**LS, 'pgMethod': 'Chi-squared', 'pgAlpha': 0}, CHI_MSG.format('0')),
    ({**LS, 'pgMethod': 'Chi-squared', 'pgAlpha': -0.1}, CHI_MSG.format('-0.1')),
    ({**LS, 'pgMethod': 'Enright', 'pgAlpha': 1.5}, ''),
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


CHI_T = [i * 0.25 for i in range(960)]
CHI_Y = [math.sin(2 * math.pi * ti / 24) + ((i * 7919) % 13) / 13 for i, ti in enumerate(CHI_T)]
CHI_ARGS = {'xIN': 1, 'yIN': [2], 'analysis': 'periodogram', 'pgMethod': 'Chi-squared',
            'periodMin': 4, 'periodMax': 30, 'periodStep': 0.25, 'pgBinSize': 0.25,
            'out': {'stat_peak_period': 9, '2_threshold': 10}}
# The threshold the app writes (periodogram.js): Infinity at 0, 0 at 1, NaN outside [0, 1].
CHI_THRESHOLDS = [(0, math.inf), (1, 0.0), (1.5, None), (-0.1, None)]


@pytest.mark.parametrize('alpha,threshold', CHI_THRESHOLDS)
def test_python_chi_squared_node_warns_once_and_keeps_the_app_outputs(capsys, alpha, threshold):
    raw = {1: CHI_T, 2: CHI_Y, 9: [-1], 10: [-1]}
    cols = {i: rt.Column(id=i, name=str(i), type='number', data=i, raw_data=raw)
            for i in (1, 2, 9, 10)}
    # An alpha above 1 crashed the port (a complex Sidak level), 2026-12-07.
    rt.tp_rhythmicityanalysis({**CHI_ARGS, 'pgAlpha': alpha}, cols, raw, {})
    err = capsys.readouterr().err
    assert err.count('WARNING: Rhythmicity Analysis: ' + CHI_MSG.format(
        rt._js_number_to_string(float(alpha)))) == 1
    thr = [v for v in raw[10] if v == v]
    if threshold is None:
        assert thr == []
    else:
        assert thr and all(v == threshold for v in thr)
    # The peak is the largest power, as in the app (periodogramPeakIndex without a line).
    assert raw[9] == [24]
    rt.tp_rhythmicityanalysis({**CHI_ARGS, 'pgAlpha': 0.05}, cols, raw, {})
    assert 'Alpha' not in capsys.readouterr().err
    assert all(math.isfinite(v) and v > 0 for v in raw[10] if v == v)


@pytest.mark.skipif(shutil.which('Rscript') is None, reason='Rscript not installed')
def test_r_chi_squared_node_warns_once_and_keeps_the_app_outputs(tmp_path):
    alphas = ', '.join(repr(float(a)) for a, _ in CHI_THRESHOLDS)
    script = tmp_path / 'chi_alpha.R'
    script.write_text(f'''
source("{HERE / "ancir_runtime.R"}")
t <- (0:959) * 0.25
y <- sin(2 * pi * t / 24) + ((0:959 * 7919) %% 13) / 13
res <- lapply(c({alphas}), function(a) {{
  env <- new.env()
  env$raw_data <- list("1" = as.list(t), "2" = as.list(y), "9" = list(-1), "10" = list(-1))
  env$cols <- list()
  for (k in c("1", "2", "9", "10"))
    env$cols[[k]] <- new_column(id = as.numeric(k), name = k, type = "number",
                                data = as.numeric(k))
  got <- character(0)
  withCallingHandlers(tp_rhythmicityanalysis(list(xIN = 1, yIN = list(2),
    analysis = "periodogram", pgMethod = "Chi-squared", periodMin = 4, periodMax = 30,
    periodStep = 0.25, pgBinSize = 0.25, pgAlpha = a,
    out = list(stat_peak_period = 9, "2_threshold" = 10)), env),
    warning = function(w) {{ got <<- c(got, conditionMessage(w)); invokeRestart("muffleWarning") }})
  thr <- unlist(env$raw_data[["10"]])
  list(warnings = I(got), peak = unlist(env$raw_data[["9"]]),
       thr = I(unique(as.character(thr[!(is.na(thr) & !is.nan(thr))]))))
}})
cat(jsonlite::toJSON(res, auto_unbox = TRUE))
''')
    out = subprocess.run(['Rscript', str(script)], capture_output=True, text=True, check=True)
    got = json.loads(out.stdout)
    for (alpha, threshold), r in zip(CHI_THRESHOLDS, got):
        # Exactly the node warning: no "NaNs produced" from every period's quantile.
        assert r['warnings'] == ['Rhythmicity Analysis: ' + CHI_MSG.format(
            rt._js_number_to_string(float(alpha)))]
        assert r['peak'] == 24
        want = {math.inf: ['Inf'], 0.0: ['0'], None: ['NaN']}[threshold]
        assert r['thr'] == want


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
