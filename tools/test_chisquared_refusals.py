#!/usr/bin/env python3
"""
Categorical tests (tp_chisquared): every refusal blanks every output port (one NaN each), as
ChiSquared.svelte clearChiOutputs does, so no port keeps the number of an earlier run.
Mirrors the "every refusal blanks every output port" block of ChiSquared.test.js. Synthetic
data only.

    tools/.venv/bin/python -m pytest tools/test_chisquared_refusals.py -q
"""

from __future__ import annotations

import math
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ancir_runtime as rt  # noqa: E402

OUT = {'statistic': 901, 'pvalue': 902, 'df': 903, 'effectSize': 904, 'ciLow': 905,
       'ciHigh': 906}
DATA = {
    1: ['A', 'A', 'B', 'B', 'A', 'B', 'A', 'B', 'A', 'B'],
    2: ['win', 'lose', 'win', 'lose', 'win', 'win', 'lose', 'lose', 'win', 'lose'],
    80: ['A'] * 10,
    81: ['x', 'y', 'z', 'x', 'y', 'z', 'x', 'y', 'z', 'x'],
    82: [10, -3, 12],
    83: ['red', 'red'],
    84: [10, 2.5, 12],
}
GOOD = {'testType': 'independence', 'dataFormat': 'paired', 'xIN': 1, 'yIN': 2}


def _session():
    raw = {k: list(v) for k, v in DATA.items()}
    cols = {k: rt.Column(id=k, name=f'c{k}', type='category', data=k, raw_data=raw)
            for k in DATA}
    for k in OUT.values():
        raw[k] = [-1]
        cols[k] = rt.Column(id=k, name=f'out{k}', type='number', data=k, raw_data=raw)
    return cols, raw


@pytest.mark.parametrize('refused', [
    {'testType': 'independence', 'dataFormat': 'paired', 'xIN': 80, 'yIN': 2},
    {'testType': 'independence', 'dataFormat': 'groups', 'xIN': 1, 'yIN': 2},
    {'testType': 'fisher', 'dataFormat': 'paired', 'xIN': 1, 'yIN': 81},
    {'testType': 'goodness', 'xIN': 82, 'gofInput': 'counts'},
    {'testType': 'goodness', 'xIN': 84},
    {'testType': 'goodness', 'xIN': 1, 'gofInput': 'counts'},
    {'testType': 'goodness', 'xIN': 83},
], ids=['too-few-categories', 'format', 'fisher-not-2x2', 'negative-count',
        'fractional-count', 'text-count', 'gof-one-category'])
def test_every_refusal_blanks_every_port(refused):
    cols, raw = _session()
    # A test that works first, so the ports hold numbers.
    assert rt.tp_chisquared({**GOOD, 'out': OUT}, cols, raw, {}) is True
    assert math.isfinite(raw[OUT['pvalue']][0]) and math.isfinite(raw[OUT['statistic']][0])
    assert rt.tp_chisquared({**refused, 'out': OUT}, cols, raw, {}) is True
    for key, out_id in OUT.items():
        assert len(raw[out_id]) == 1 and math.isnan(raw[out_id][0]), key


def test_a_computed_test_still_writes_its_numbers():
    cols, raw = _session()
    rt.tp_chisquared({**GOOD, 'testType': 'fisher', 'out': OUT}, cols, raw, {})
    assert math.isfinite(raw[OUT['pvalue']][0]) and math.isfinite(raw[OUT['effectSize']][0])
    assert math.isfinite(raw[OUT['ciLow']][0]) and math.isnan(raw[OUT['statistic']][0])
