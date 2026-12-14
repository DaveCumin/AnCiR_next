"""Prewhitening (ancir_runtime.prewhiten): the Python port on its own, beside the parity fixtures.

The parity fixtures (tp-prewhitening-*) pin the port to the JS engine on four series. These
tests check the method itself on many: Refinetti, Cornelissen and Halberg (2007, Table II)
series, 24.0 h plus 24.8 h at one fifth the amplitude, 14 days hourly, uniform noise of
range 5, and white noise.
"""
import math
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(__file__))
import ancir_runtime as R  # noqa: E402


def table_two(seed):
    rng = np.random.default_rng(seed)
    i = np.arange(1, 337, dtype=float)
    y = (100 + 10 * np.cos(2 * math.pi * i / 24 - math.pi)
         + 2 * np.cos(2 * math.pi * i / 24.8 - math.pi) + 5 * (rng.random(336) - 0.5))
    return list(i), list(y)


def test_recovers_both_periods_in_nearly_every_table_two_series():
    both = 0
    for seed in range(1, 21):
        t, y = table_two(seed)
        r = R.prewhiten(t, y, {'periodStep': 0.05})
        periods = [c['period'] for c in r['components']]
        if (any(abs(p - 24) < 0.1 for p in periods)
                and any(abs(p - 24.8) < 0.4 for p in periods)):
            both += 1
    assert both >= 19


def test_stops_on_white_noise_in_most_series():
    none = 0
    for seed in range(1, 21):
        rng = np.random.default_rng(1000 + seed)
        t = list(range(336))
        y = list(rng.standard_normal(336))
        r = R.prewhiten(t, y)
        if not r['components']:
            none += 1
            assert r['stopReason'] == 'alpha'
            assert r['steps'][0]['fap'] >= 0.05
    assert none >= 17


def test_deterministic_and_max_components():
    t, y = table_two(3)
    a = R.prewhiten(t, y)
    b = R.prewhiten(t, y)
    assert a['theta'] == b['theta']
    one = R.prewhiten(t, y, {'maxComponents': 1})
    assert len(one['components']) == 1 and one['stopReason'] == 'max'


def test_flat_and_short_series():
    t = list(range(50))
    assert R.prewhiten(t, [3.0] * 50)['stopReason'] == 'noPeak'
    assert R.prewhiten([1, 2, 3], [1, 2, 1])['stopReason'] == 'tooFewPoints'


def test_solve_refuses_a_singular_system():
    assert R._pw_solve([[1, 2], [2, 4]], [1, 2]) is None
    x = R._pw_solve([[2, 1], [1, 3]], [3, 5])
    assert abs(x[0] - 0.8) < 1e-12 and abs(x[1] - 1.4) < 1e-12
