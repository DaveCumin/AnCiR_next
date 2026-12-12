#!/usr/bin/env python3
"""
An autocorrelogram reports a period only for a GENUINE peak (correlogram.js
findAutocorrelationPeak since 2026-12-07): the highest point of the first lobe after the first
trough (or, when the correlogram never dips, after its first minimum), a local maximum that the
correlogram comes down from again, above a white-noise band. Before, a
series with no lobe fell back to its largest non-zero-lag correlation, so white noise and a
trend still reported a "period". Since 2026-12-13 the lobe is the first non-negative run that
clears the band (a run inside it is passed over), the band is family-wise and per lag
(z_fw / sqrt(pairs at the lag)), and a correlogram that never dips must also rise from the
lowest correlation at any earlier lag by more than the band (the lags below a min lag count:
parity fixture util-autocorrelation-peak-min-lag-prior). The Python and R ports read the same peak, and the
Rhythmicity Analysis node says "No autocorrelation peak found: no rhythm detected in the
searched lag range (a to b h)." when there is none. The app's side is pinned in
src/lib/utils/correlogram.test.js. Synthetic data only; R through Rscript when installed.

    tools/.venv/bin/python -m pytest tools/test_autocorrelation_no_peak.py -q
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

T = list(range(240))
NOTICE = ('No autocorrelation peak found: no rhythm detected in the searched lag range '
          '(1 to 119 h).')


def lcg_noise(seed=3):
    """The JS test's white noise (Park-Miller generator, Box-Muller)."""
    out = []
    s = seed

    def rand():
        nonlocal s
        s = (s * 16807) % 2147483647
        return s / 2147483647
    for _ in T:
        out.append(math.sqrt(-2 * math.log(rand())) * math.cos(2 * math.pi * rand()))
    return out


SERIES = {
    'white noise': (lcg_noise(), None),
    'trend': ([0.1 * t for t in T], None),
    'rhythm': ([math.cos(2 * math.pi * t / 24) for t in T], 24.0),
}

PEAK_CASES = [
    ('trend dips and stays down', [0, 1, 2, 3], [1, 0.5, -0.2, -0.6], None, None),
    ('only decays', [0, 1, 2, 3, 4], [1, 0.8, 0.6, 0.5, 0.45], None, None),
    ('first minimum starts the lobe', [20, 21, 22, 23, 24, 25, 26],
     [0.4, 0.3, 0.5, 0.7, 0.9, 0.7, 0.5], None, 24),
    ('still rising at the end', [0, 1, 2, 3, 4], [1, 0.2, -0.3, 0.1, 0.4], None, None),
    ('lobe peak', [0, 1, 2, 3, 4, 5], [1, -0.05, 0.02, 0.09, 0.01, -0.04], None, 3),
    ('below the band', [0, 1, 2, 3, 4, 5], [1, -0.05, 0.02, 0.09, 0.01, -0.04], 0.13, None),
    ('no band: the first run is the lobe', [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
     [1, 0.3, -0.4, 0.02, -0.3, 0.2, 0.7, 0.4, -0.1, 0.9], None, 3),
    ('a run inside the band is passed over', [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
     [1, 0.3, -0.4, 0.02, -0.3, 0.2, 0.7, 0.4, -0.1, 0.9], 0.15, 6),
    ('the run above the band is still rising at the end', [0, 1, 2, 3, 4, 5],
     [1, -0.2, 0.01, -0.3, 0.2, 0.5], 0.1, None),
    ('never dips: rises from the minimum by more than the band', [20, 21, 22, 23, 24, 25, 26],
     [0.4, 0.3, 0.5, 0.7, 0.9, 0.7, 0.5], 0.2, 24),
    ('never dips: a wiggle on a slow decay', [20, 21, 22, 23, 24, 25, 26],
     [0.8, 0.76, 0.79, 0.74, 0.7, 0.66, 0.6], 0.2, None),
]


@pytest.mark.parametrize('label,lags,r,bound,want', PEAK_CASES, ids=[c[0] for c in PEAK_CASES])
def test_python_find_peak(label, lags, r, bound, want):
    lag, _ = rt.find_autocorrelation_peak(lags, r, bound)
    if want is None:
        assert math.isnan(lag)
    else:
        assert lag == want


@pytest.mark.parametrize('name', list(SERIES))
def test_python_compute_autocorrelation_peak(name):
    y, want = SERIES[name]
    ac = rt.compute_autocorrelation(T, y)
    # The family-wise white band: z_fw / sqrt(pairs at the lag), m = 119 searched lags.
    z = rt.acf_peak_z(119)
    assert z == pytest.approx(3.3321149733, abs=1e-9)
    assert ac['peakBound'] == pytest.approx([z / math.sqrt(240 - k) for k in range(120)],
                                            abs=1e-15)
    biased = rt.compute_autocorrelation(T, y, None, None, 0, 'biased')
    assert biased['peakBound'] == pytest.approx(
        [z * math.sqrt(240 - k) / 240 for k in range(120)], abs=1e-15)
    assert (math.isnan(biased['peakLag']) if want is None else biased['peakLag'] == want)
    if want is None:
        assert math.isnan(ac['peakLag'])
        assert rt.no_autocorrelation_peak_notice(ac['lags']) == NOTICE
    else:
        assert ac['peakLag'] == want


def rhythmicity(capsys, y):
    raw = {1: list(T), 2: list(y)}
    cols = {1: rt.Column(id=1, name='t', type='number', data=1, raw_data=raw),
            2: rt.Column(id=2, name='y', type='number', data=2, raw_data=raw)}
    capsys.readouterr()
    rt.tp_rhythmicityanalysis({'xIN': 1, 'yIN': [2], 'analysis': 'correlogram', 'out': {}},
                              cols, raw, {})
    prefix = 'WARNING: Rhythmicity Analysis: '
    return [ln[len(prefix):] for ln in capsys.readouterr().err.splitlines()
            if ln.startswith(prefix)]


@pytest.mark.parametrize('name', list(SERIES))
def test_python_rhythmicity_notice(capsys, name):
    y, want = SERIES[name]
    assert rhythmicity(capsys, y) == ([NOTICE] if want is None else [])


@pytest.mark.parametrize('name', list(SERIES))
def test_python_moving_analysis_blank_without_a_peak(name):
    y, want = SERIES[name]
    out = rt.compute_moving_windows(T, [y], [0], 240, ['peak_lag', 'peak_correlation'],
                                    {'analysis': 'correlogram'})
    lag = out[0]['peak_lag'][0]
    if want is None:
        assert lag is None or math.isnan(lag)
    else:
        assert lag == want


@pytest.mark.skipif(shutil.which('Rscript') is None, reason='Rscript not installed')
def test_r_matches(tmp_path):
    def r_vec(v):
        return 'c(' + ', '.join(repr(float(x)) for x in v) + ')'
    peak_calls = ', '.join(
        f'pk({r_vec(lags)}, {r_vec(r)}, {"NULL" if b is None else repr(b)})'
        for _, lags, r, b, _ in PEAK_CASES)
    series_calls = ', '.join(f'ser({r_vec(y)})' for y, _ in SERIES.values())
    code = f'''
source("{HERE / "ancir_runtime.R"}")
pk <- function(l, r, b) {{ p <- find_autocorrelation_peak(l, r, b); if (is.na(p$lag)) NA else p$lag }}
ser <- function(y) {{
  ac <- compute_autocorrelation(0:239, y)
  env <- new.env()
  env$raw_data <- list("1" = as.list(0:239), "2" = as.list(y))
  env$cols <- list("1" = new_column(id = 1, name = "t", type = "number", data = 1),
                   "2" = new_column(id = 2, name = "y", type = "number", data = 2))
  got <- character(0)
  withCallingHandlers(tp_rhythmicityanalysis(list(xIN = 1, yIN = list(2),
    analysis = "correlogram", out = list()), env), warning = function(w) {{
      got <<- c(got, conditionMessage(w)); invokeRestart("muffleWarning")
    }})
  mw <- compute_moving_windows(0:239, list(y), 0, 240, c("peak_lag", "peak_correlation"),
                               list(analysis = "correlogram"))
  list(peak = if (is.na(ac$peakLag)) NA else ac$peakLag,
       notes = I(sub("^Rhythmicity Analysis: ", "", got)),
       moving = mw[[1]]$peak_lag[[1]])
}}
cat(jsonlite::toJSON(list(peaks = list({peak_calls}), series = list({series_calls})),
                     auto_unbox = TRUE, na = "null"))
'''
    script = tmp_path / 'acf_no_peak.R'
    script.write_text(code)
    out = subprocess.run(['Rscript', str(script)], capture_output=True, text=True, check=True)
    got = json.loads(out.stdout)
    assert got['peaks'] == [w for *_, w in PEAK_CASES]
    for res, (_y, want) in zip(got['series'], SERIES.values()):
        assert res['peak'] == want
        assert res['notes'] == ([NOTICE] if want is None else [])
        assert res['moving'] in ((None, 'NaN', 'NA') if want is None else (want,))


if __name__ == '__main__':
    sys.exit(pytest.main([__file__, '-q']))
