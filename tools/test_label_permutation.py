#!/usr/bin/env python3
"""
Group Comparison's permutation of subject labels (utils/labelPermutation.js), Python side.

The exact branch is checked against an independent implementation,
scipy.stats.permutation_test (permutation_type='independent', every labelling), so the port is
not only equal to the app (tools/parity/fixtures.json, tp-groupcomparison-permutation-*) but
also right. The Monte Carlo branch draws the app's own seeded shuffles, which the parity
fixtures pin; here it is checked to land near the exact p.

    tools/.venv/bin/python -m pytest tools/test_label_permutation.py -q
"""

from __future__ import annotations

import math
import sys
from pathlib import Path

import numpy as np
from scipy import stats

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import ancir_runtime as rt  # noqa: E402

A = [5.1, 4.8, 5.6, 6.0, 5.3]
B = [4.9, 4.6, 4.4, 5.0, 4.7]


def _scipy_exact_two(a, b):
    res = stats.permutation_test(
        (a, b), lambda x, y: abs(np.mean(x) - np.mean(y)), permutation_type='independent',
        alternative='greater', n_resamples=math.inf)
    return res.pvalue


def _scipy_exact_k(groups):
    res = stats.permutation_test(
        tuple(groups), lambda *g: stats.f_oneway(*g).statistic,
        permutation_type='independent', alternative='greater', n_resamples=math.inf)
    return res.pvalue


def test_two_groups_exact_matches_scipy():
    r = rt.label_permutation_test([A, B])
    assert r['valid'] and r['exact']
    assert r['nLabellings'] == 252
    assert math.isclose(r['statistic'], np.mean(A) - np.mean(B), rel_tol=1e-12)
    assert math.isclose(r['pValue'], _scipy_exact_two(A, B), rel_tol=1e-12)


def test_book_example_three_and_three():
    # Analysis book Ch 6 sec:permutation: 20 labellings, the smallest p is 2/20 = 0.1.
    r = rt.label_permutation_test([[5.1, 4.8, 5.6], [4.9, 4.6, 4.4]])
    assert r['nLabellings'] == 20
    assert math.isclose(r['minP'], 0.1)
    assert math.isclose(r['pValue'], _scipy_exact_two([5.1, 4.8, 5.6], [4.9, 4.6, 4.4]))


def test_three_groups_exact_matches_scipy():
    g = [[1.2, 2.1, 1.7], [2.4, 3.0, 2.2], [3.9, 3.1, 3.6]]
    r = rt.label_permutation_test(g)
    assert r['exact'] and r['nLabellings'] == 1680
    assert math.isclose(r['statistic'], stats.f_oneway(*g).statistic, rel_tol=1e-9)
    assert math.isclose(r['pValue'], _scipy_exact_k(g), rel_tol=1e-12)


def test_unequal_sizes_min_p():
    assert math.isclose(rt.min_attainable_p([2, 4]), 1 / 15)
    assert math.isclose(rt.min_attainable_p([3, 3, 3]), 6 / 1680)


def test_monte_carlo_near_exact():
    rng = np.random.default_rng(11)
    a = list(rng.normal(0.6, 1, 9))
    b = list(rng.normal(0.0, 1, 9))
    exact = rt.label_permutation_test([a, b], n_permutations=1e6)
    mc = rt.label_permutation_test([a, b], n_permutations=4999, seed=3)
    assert exact['exact'] and not mc['exact']
    assert abs(mc['pValue'] - exact['pValue']) < 0.02
    assert mc == rt.label_permutation_test([a, b], n_permutations=4999, seed=3)


def test_refusals():
    assert not rt.label_permutation_test([[1, 2]])['valid']
    assert not rt.label_permutation_test([[1, 2], []])['valid']
    assert not rt.label_permutation_test([[1, float('nan')], [2, 3]])['valid']
