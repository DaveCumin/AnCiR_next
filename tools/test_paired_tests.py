"""The paired tests of the Compare groups node (paired_t_test, wilcoxon_signed_rank) against
scipy, an independent implementation. The JS / Python / R ports are compared with each other by
the parity fixtures (tp-groupcomparison-paired-*); this file checks that what they agree on is
right. Run: tools/.venv/bin/python -m pytest tools/test_paired_tests.py -q
"""
import math
import random
import sys
from pathlib import Path

import pytest
from scipy import stats

sys.path.insert(0, str(Path(__file__).parent))
import ancir_runtime as rt  # noqa: E402

X = [125, 115, 130, 140, 140.5, 115.5, 141, 125.5, 140.25, 135]
Y = [110, 122, 125, 120, 141, 124, 123, 137, 135.5, 145]
X2 = [10, 12, 9, 14, 11, 13, 10, 15, 12, 11, 9, 16]
Y2 = [8, 12, 10, 11, 9, 13, 7, 12, 13, 9, 9, 12]


def _random_pairs(seed, n, ties=False):
    rng = random.Random(seed)
    a = [rng.gauss(50, 10) for _ in range(n)]
    b = [v + rng.gauss(2, 6) for v in a]
    if ties:
        a = [round(v) for v in a]
        b = [round(v) for v in b]
    return a, b


@pytest.mark.parametrize("a,b,alpha", [(X, Y, 0.05), (X, Y, 0.01), (X2, Y2, 0.05),
                                       (*_random_pairs(1, 37), 0.05),
                                       (*_random_pairs(2, 120), 0.1)])
def test_paired_t_matches_scipy_ttest_rel(a, b, alpha):
    got = rt.paired_t_test(a, b, alpha)
    ref = stats.ttest_rel(a, b)
    ci = ref.confidence_interval(1 - alpha)
    assert got['valid'] and got['df'] == ref.df == len(a) - 1
    assert got['t'] == pytest.approx(ref.statistic, rel=1e-12)
    assert got['pValue'] == pytest.approx(ref.pvalue, rel=1e-10)
    assert got['ciLow'] == pytest.approx(ci.low, rel=1e-10)
    assert got['ciHigh'] == pytest.approx(ci.high, rel=1e-10)
    d = [p - q for p, q in zip(a, b)]
    mean_d = sum(d) / len(d)
    sd_d = math.sqrt(sum((v - mean_d) ** 2 for v in d) / (len(d) - 1))
    assert got['dz'] == pytest.approx(mean_d / sd_d, rel=1e-12)


def test_paired_t_drops_incomplete_pairs():
    a = X + [999, None, '']
    b = Y + [None, 5, 7]
    got = rt.paired_t_test(a, b)
    assert (got['nPairs'], got['nDropped']) == (10, 3)
    assert got['t'] == pytest.approx(stats.ttest_rel(X, Y).statistic, rel=1e-12)


@pytest.mark.parametrize("a,b", [(X, Y), _random_pairs(3, 12), _random_pairs(4, 37),
                                 _random_pairs(5, 49)])
def test_wilcoxon_exact_matches_scipy(a, b):
    got = rt.wilcoxon_signed_rank(a, b)
    assert got['pMethod'] == 'exact'
    ref = stats.wilcoxon(a, b, method='exact')
    # scipy reports min(R+, R-); the node reports V = R+ (R's convention).
    assert min(got['v'], got['vMinus']) == pytest.approx(ref.statistic)
    assert got['pValue'] == pytest.approx(ref.pvalue, rel=1e-12)


@pytest.mark.parametrize("a,b", [(X2, Y2), _random_pairs(6, 30, ties=True),
                                 _random_pairs(7, 80), _random_pairs(8, 200, ties=True)])
def test_wilcoxon_normal_approximation_matches_scipy(a, b):
    got = rt.wilcoxon_signed_rank(a, b)
    assert got['pMethod'] == 'asymptotic'
    ref = stats.wilcoxon(a, b, method='approx', correction=True, zero_method='wilcox')
    assert min(got['v'], got['vMinus']) == pytest.approx(ref.statistic)
    assert got['pValue'] == pytest.approx(ref.pvalue, rel=1e-10)
    d = [p - q for p, q in zip(a, b) if p != q]
    assert got['nUsed'] == len(d) and got['nZeros'] == len(a) - len(d)


def test_wilcoxon_switches_at_50_nonzero_differences_as_r_does():
    a49, b49 = _random_pairs(9, 49)
    a50, b50 = _random_pairs(9, 50)
    assert rt.wilcoxon_signed_rank(a49, b49)['pMethod'] == 'exact'
    assert rt.wilcoxon_signed_rank(a50, b50)['pMethod'] == 'asymptotic'


def test_rank_biserial_is_the_simple_difference_formula():
    got = rt.wilcoxon_signed_rank(X2, Y2)
    assert got['rankBiserial'] == pytest.approx((got['v'] - got['vMinus'])
                                                / (got['v'] + got['vMinus']))


def test_format_sig_label_is_the_p_value_not_stars():
    assert rt.format_sig_label(0.0004) == 'p < 0.001'
    assert rt.format_sig_label(0.0125) == 'p = 0.013'   # half up, as JS toPrecision(2)
    assert rt.format_sig_label(0.2149) == 'p = 0.21'
    assert rt.format_sig_label(1.0) == 'p = 1'
    assert rt.format_sig_label(float('nan')) == 'p = n/a'
