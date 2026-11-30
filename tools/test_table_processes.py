#!/usr/bin/env python3
"""
Deterministic unit tests for the newly ported table processes and the
process-safety behaviour in ancir_runtime.py.

Run directly:
    python3 tools/test_table_processes.py
or with pytest:
    python3 -m pytest tools/test_table_processes.py -q

Expected values are derived from the JS algorithm (cited per test), not from
the Python implementation itself, so the tests are independent verification.
"""

from __future__ import annotations

import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import ancir_runtime as rt  # noqa: E402


def _col(cid, name, values, type_='number'):
    """Build a runtime Column backed by an in-memory raw_data dict."""
    raw = {cid: list(values)}
    return rt.Column(id=cid, name=name, type=type_, data=cid, raw_data=raw)


def approx(a, b, tol=1e-9):
    return abs(a - b) <= tol * max(1.0, abs(a), abs(b))


# ----------------------------------------------------------------------
# StoredValueGroup
# ----------------------------------------------------------------------

def test_storedvaluegroup_buckets_and_outputs():
    # JS storedvaluegroup (StoredValueGroup.svelte:16-69): finite stored values
    # for each group's keys are collected into that group's output column.
    stored = {'a': 1.0, 'b': 2.0, 'c': float('nan'), 'd': 5.0}
    out1 = rt.Column(id=100, name='g1', type='number', data=100, raw_data={})
    out2 = rt.Column(id=101, name='g2', type='number', data=101, raw_data={})
    cols = {100: out1, 101: out2}
    raw_data = {}
    args = {
        'groups': [
            {'id': 'G1', 'name': 'First', 'keys': ['a', 'b', 'c']},   # c is NaN -> dropped
            {'id': 'G2', 'name': 'Second', 'keys': ['d', 'missing']},  # missing key -> skipped
        ],
        'out': {'group_G1': 100, 'group_G2': 101},
    }
    valid = rt.tp_storedvaluegroup(args, cols, raw_data, stored)
    assert valid is True
    assert raw_data[100] == [1.0, 2.0]
    assert raw_data[101] == [5.0]


def test_storedvaluegroup_empty_when_no_finite():
    stored = {'x': float('nan')}
    out = rt.Column(id=200, name='g', type='number', data=200, raw_data={})
    cols = {200: out}
    raw_data = {}
    args = {'groups': [{'id': 'G', 'name': 'G', 'keys': ['x', 'nope']}],
            'out': {'group_G': 200}}
    valid = rt.tp_storedvaluegroup(args, cols, raw_data, stored)
    assert valid is False
    # has_any_out is true (id 200 >= 0) so an empty list is written
    assert raw_data.get(200) == []


# ----------------------------------------------------------------------
# GroupComparison
# ----------------------------------------------------------------------

def test_groupcomparison_welch_ttest():
    # Two groups via a category X column and a numeric Y column.
    # A = [1,2,3,4], B = [2,3,4,5]; mode 'ttest' -> Welch t-test.
    # Hand-derived from welchTTest (GroupComparison.svelte:249-294):
    #   mean A = 2.5, mean B = 3.5, diff = -1.0
    #   var A = var B = 5/3 (sample variance, /(n-1))
    #   a = b = (5/3)/4 = 0.4166666..., se = sqrt(0.8333...) = 0.9128709...
    #   t = diff/se = -1.0954451...
    #   df: num=(a+b)^2=0.6944..., den=2*(a^2/3)=0.11574..., df=6
    x = _col(1, 'grp', ['A', 'A', 'A', 'A', 'B', 'B', 'B', 'B'], type_='category')
    y = _col(2, 'val', [1, 2, 3, 4, 2, 3, 4, 5])
    cols = {1: x, 2: y}
    args = {'xIN': 1, 'yIN': [2], 'method': 'ttest', 'alpha': 0.05}
    result, valid = rt.compute_group_comparison(args, cols)
    assert valid is True
    comp = result['comparisons'][2]
    assert comp['test'] == 'Welch t-test'
    assert approx(comp['difference'], -1.0)
    expected_var = 5.0 / 3.0
    a = expected_var / 4.0
    expected_se = math.sqrt(a + a)
    expected_t = -1.0 / expected_se
    assert approx(comp['t'], expected_t, tol=1e-12)
    assert approx(comp['df'], 6.0, tol=1e-12)
    # p two-sided from F(t^2,1,df): compare against scipy directly
    import scipy.stats as ss
    expected_p = 1 - ss.f.cdf(expected_t ** 2, 1, 6.0)
    assert approx(comp['pValue'], expected_p, tol=1e-12)


def test_groupcomparison_anova_three_groups():
    # 3 groups -> auto resolves to one-way ANOVA (resolveMethod :482-488).
    # Groups: A=[1,2,3] B=[4,5,6] C=[7,8,9]; each n=3, means 2,5,8; grand=5.
    # ssBetween = 3*((2-5)^2+(5-5)^2+(8-5)^2)=3*18=54
    # ssWithin = 3 groups * ((-1)^2+0+1^2)=3*2=6
    # dfBetween=2, dfWithin=6, msBetween=27, msWithin=1, F=27
    x = _col(1, 'grp', ['A', 'A', 'A', 'B', 'B', 'B', 'C', 'C', 'C'],
             type_='category')
    y = _col(2, 'val', [1, 2, 3, 4, 5, 6, 7, 8, 9])
    cols = {1: x, 2: y}
    args = {'xIN': 1, 'yIN': [2], 'method': 'auto'}
    result, valid = rt.compute_group_comparison(args, cols)
    assert valid is True
    comp = result['comparisons'][2]
    assert comp['test'] == 'One-way ANOVA'
    assert approx(comp['ssBetween'], 54.0)
    assert approx(comp['ssWithin'], 6.0)
    assert comp['dfBetween'] == 2 and comp['dfWithin'] == 6
    assert approx(comp['f'], 27.0)
    assert approx(comp['etaSquared'], 54.0 / 60.0)


def test_groupcomparison_mannwhitney_no_ties():
    # mode 'mannwhitney', A=[1,2,3], B=[4,5,6]; ranks 1..6, no ties.
    # rankSumA=1+2+3=6, U1=6-(3*4/2)=0, U2=9-0=9, U=min=0 (mannWhitney :367-405)
    x = _col(1, 'grp', ['A', 'A', 'A', 'B', 'B', 'B'], type_='category')
    y = _col(2, 'val', [1, 2, 3, 4, 5, 6])
    cols = {1: x, 2: y}
    args = {'xIN': 1, 'yIN': [2], 'method': 'mannwhitney'}
    result, valid = rt.compute_group_comparison(args, cols)
    assert valid is True
    comp = result['comparisons'][2]
    assert comp['test'] == 'Mann-Whitney U'
    assert approx(comp['u'], 0.0)



def test_mann_whitney_exact_matches_scipy():
    """STAT-28: the switch is R wilcox.test's default (exact when both n < 50 and no ties, else
    the normal approximation with continuity correction); the p itself is checked against
    scipy.stats.mannwhitneyu with the method that rule picks, and against R's pwilcox."""
    from scipy.stats import mannwhitneyu
    import numpy as np
    rng = np.random.default_rng(28)
    cases = [([1.1, 2.3, 3.2, 4.8, 5.0], [6.1, 7.2, 8.3, 9.4, 10.5, 11.6]),
             ([1, 2, 3], [1, 4, 5]),
             (list(range(1, 10)), [v + 0.5 for v in range(3, 12)]),
             (list(rng.normal(0.8, 1, 8)), list(rng.normal(0, 1, 600))),
             (list(rng.normal(0, 1, 3)), list(rng.normal(0, 1, 40))),
             (list(rng.normal(0.5, 1, 49)), list(rng.normal(0, 1, 49))),
             (list(rng.normal(0.5, 1, 49)), list(rng.normal(0, 1, 50))),
             (list(rng.normal(3, 1, 30)), list(rng.normal(0, 1, 45)))]
    for a, b in cases:
        ga = {'name': 'A', 'values': a, 'n': len(a)}
        gb = {'name': 'B', 'values': b, 'n': len(b)}
        res = rt._gc_mann_whitney_two_groups(ga, gb)
        has_ties = len(set(a + b)) < len(a + b)
        expected = 'exact' if (len(a) < 50 and len(b) < 50 and not has_ties) else 'asymptotic'
        assert res['pMethod'] == expected, (len(a), len(b))
        ref = mannwhitneyu(a, b, method=expected)
        assert math.isclose(res['pValue'], float(ref.pvalue), rel_tol=1e-10), (len(a), len(b))
    # Directly against scipy's exact distribution, deep in the tail.
    from scipy.stats._mannwhitneyu import _MWU
    for u, n1, n2 in [(0, 8, 10000), (100, 8, 600), (7, 2, 9)]:
        d = _MWU(n1, n2)
        ref = min(1.0, 2 * float(d.sf(np.array(max(u, n1 * n2 - u)))))
        assert math.isclose(rt._mw_exact_p(u, n1, n2), ref, rel_tol=1e-10)
    # R 4.x, options(digits = 17): min(1, 2 * pwilcox(u, n1, n2)) (as mannWhitneyExact.test.js).
    for u, n1, n2, ref in [
            (178, 19, 20, 0.74936702357508078),      # the review's 19 v 20 case (R: W = 202)
            (0, 49, 49, 7.8500291929634016e-29),     # 2 / choose(98, 49)
            (574, 49, 49, 4.6942366950547943e-06),
            (1000, 49, 49, 0.15593632404685734),
            (1200, 49, 49, 1.0),
            (60, 8, 49, 0.00099160531428771413),
            (400, 30, 45, 0.0026288021422476329),
            (119, 30, 30, 1.7138933983276715e-07),   # ANOVA example, A v D
            (146, 30, 30, 2.2394677768740553e-06)]:  # ANOVA example, A v C
        assert math.isclose(rt._mw_exact_p(u, n1, n2), ref, rel_tol=1e-12), (u, n1, n2)
        assert math.isclose(rt._mw_exact_p(n1 * n2 - u, n2, n1), ref, rel_tol=1e-12)


# ----------------------------------------------------------------------
# FitFunction
# ----------------------------------------------------------------------

def test_fitfunction_cosinor_fixed_recovers_perfect_cosine():
    # FitFunction model='cosinor', useFixedPeriod, on a perfect single-harmonic
    # cosine sampled at >= 2*nHarmonics+2 points. A fixed-period cosinor is an
    # ordinary linear least-squares fit, so the fitted values must equal y
    # (up to numerical precision). y = 10 + 3*cos(omega*t) + 2*sin(omega*t).
    period = 24.0
    omega = 2 * math.pi / period
    t = [0.0, 3.0, 6.0, 9.0, 12.0, 15.0, 18.0, 21.0]
    y = [10 + 3 * math.cos(omega * ti) + 2 * math.sin(omega * ti) for ti in t]
    xcol = _col(1, 't', t)
    ycol = _col(2, 'y', y)
    out_x = rt.Column(id=10, name='fitx', type='number', data=10, raw_data={})
    out_y = rt.Column(id=11, name='fity', type='number', data=11, raw_data={})
    cols = {1: xcol, 2: ycol, 10: out_x, 11: out_y}
    raw_data = {}
    args = {
        'xIN': 1, 'yIN': [2], 'model': 'cosinor',
        'useFixedPeriod': True, 'fixedPeriod': period, 'nHarmonics': 1,
        'alpha': 0.05,
        'out': {'fitx': 10, 'fity_2': 11},
    }
    valid = rt.tp_fitfunction(args, cols, raw_data, {})
    assert valid is True
    fitted = raw_data[11]
    assert len(fitted) == len(y)
    for f, yy in zip(fitted, y):
        assert approx(f, yy, tol=1e-8), (f, yy)
    # X output equals the input t (no separate outputX column)
    assert raw_data[10] == t


def test_cosinor_failed_fit_with_preprocess_clears_its_curve():
    # Cosinor.svelte evaluateCosinor + writeCosinorOutputs: a series whose fixed fit fails
    # (x only on whole periods, so the sine column is zero and cosinor.js solveLinearSystem
    # refuses the singular normal equations) keeps no curve. The pre-process skips it, the
    # app writes its output column EMPTY (a curve left from an earlier run does not survive),
    # its metrics are NaN, and the x output comes from the series that did fit.
    whole = [0.0, 24.0, 48.0, 72.0, 96.0, 120.0, 144.0, 168.0]
    t = [6.0 * i for i in range(29)]
    a = [20.0 + 0.1 * i if h in whole else None for i, h in enumerate(t)]
    b = [25 + 6 * math.cos(2 * math.pi * (h - 9) / 24) for h in t]
    stale = [1.0, 2.0, 3.0]
    cols = {1: _col(1, 't', t), 2: _col(2, 'a', a), 3: _col(3, 'b', b)}
    raw_data = {20: stale}
    for cid, name in ((10, 'cosinorx'), (20, 'cosinory_2'), (21, 'cosinory_3'), (30, 'mesor')):
        cols[cid] = rt.Column(id=cid, name=name, type='number', data=cid, raw_data=raw_data)
    args = {
        'xIN': 1, 'yIN': [2, 3], 'Ncurves': 1, 'useFixedPeriod': True, 'fixedPeriod': 24,
        'nHarmonics': 1, 'alpha': 0.05,
        'preProcesses': [{'processName': 'Add', 'processArgs': {'value': 1}}],
        'out': {'cosinorx': 10, 'cosinory_2': 20, 'cosinory_3': 21, 'mesor': 30},
    }
    assert rt.fit_cosinor_fixed(whole, [20.0 + i for i in range(8)], 24, 1) is None
    assert rt.tp_cosinor(args, cols, raw_data, {}) is True
    assert raw_data[20] == []
    assert raw_data[10] == t
    assert len(raw_data[21]) == len(t)
    assert all(approx(f, y + 1, tol=1e-9) for f, y in zip(raw_data[21], b))
    assert math.isnan(raw_data[30][0]) and approx(raw_data[30][1], 25, tol=1e-9)


def test_fitfunction_invalid_when_no_y():
    cols = {1: _col(1, 't', [0, 1, 2])}
    valid = rt.tp_fitfunction({'xIN': 1, 'yIN': [], 'model': 'cosinor'},
                              cols, {}, {})
    assert valid is False


# ----------------------------------------------------------------------
# Safety: unsupported processes must fail loudly
# ----------------------------------------------------------------------

def test_unknown_table_process_raises_in_strict_mode():
    assert rt.STRICT_PROCESSES is True
    raised = False
    try:
        rt.run_table_process('NoSuchProcess', {}, {}, {}, {})
    except rt.UnsupportedProcessError:
        raised = True
    assert raised, "unknown table process should raise in strict mode"


def test_unknown_column_process_raises_in_strict_mode():
    raised = False
    try:
        rt.run_column_process('nosuchcolproc', [1, 2, 3], {}, {})
    except rt.UnsupportedProcessError:
        raised = True
    assert raised, "unknown column process should raise in strict mode"


def test_non_strict_mode_records_instead_of_raising():
    prev = rt.STRICT_PROCESSES
    rt.STRICT_PROCESSES = False
    rt.UNSUPPORTED_PROCESSES.clear()
    try:
        out = rt.run_column_process('nosuchcolproc', [1, 2, 3], {}, {})
        assert out == [1, 2, 3]          # passthrough
        ok = rt.run_table_process('NoSuchProcess', {}, {}, {}, {})
        assert ok is False
        assert ('column', 'nosuchcolproc') in rt.UNSUPPORTED_PROCESSES
        assert ('table', 'NoSuchProcess') in rt.UNSUPPORTED_PROCESSES
    finally:
        rt.STRICT_PROCESSES = prev
        rt.UNSUPPORTED_PROCESSES.clear()


def test_known_table_process_resolves_via_displayname():
    # 'Compare groups (stats)' is the GroupComparison displayName.
    assert rt.DISPLAY_TO_TP.get('Compare groups (stats)') == 'groupcomparison'
    assert rt.DISPLAY_TO_TP.get('Fit waveform model') == 'fitfunction'
    assert rt.DISPLAY_TO_TP.get('Fit trend') == 'trendfit'
    # legacy display names (pre-v72.21) still resolve via MANUAL_ALIASES
    assert rt.DISPLAY_TO_TP.get('Fit Function') == 'fitfunction'
    assert rt.DISPLAY_TO_TP.get('Fit Trend Curves') == 'trendfit'
    assert rt.DISPLAY_TO_TP.get('Stored Value Group') == 'storedvaluegroup'


# ----------------------------------------------------------------------
# Input labels written as DATA (`_inputLabels`)
# ----------------------------------------------------------------------
# The app writes an input column's DISPLAY name into Normality test / Describe data
# `variable`, Correlation `var_i`/`var_j` and Logistic regression `term`, and bakes it into
# args as `_inputLabels` (core/columnLabels.js bakeInputLabels). A fit residual reads
# "Residuals: y" in the app while its stored name is `resid_191_15`
# (demo-workflow-stats-regression); the port must write the baked label.

def _label_cols():
    resid = _col(10, 'resid_191_15', [0.3, -0.1, 0.4, -0.5, 0.2, -0.2, 0.1, -0.4, 0.5, -0.1])
    other = _col(11, 'noise', [1.0, 3.0, 2.0, 5.0, 4.0, 6.0, 8.0, 7.0, 9.0, 10.0])
    out = rt.Column(id=20, name='variable_16', type='category', data=20, raw_data={})
    return {10: resid, 11: other, 20: out}


def test_normalitytest_writes_baked_input_labels():
    cols, raw = _label_cols(), {}
    args = {'yIN': [10, 11], 'method': 'shapiro', 'out': {'variable': 20},
            '_inputLabels': {'10': 'Residuals: y', '11': 'noise'}}
    rt.tp_normalitytest(args, cols, raw, {})
    assert raw[20] == ['Residuals: y', 'noise']


def test_describedata_writes_baked_input_labels():
    cols, raw = _label_cols(), {}
    args = {'yIN': [10], 'out': {'variable': 20}, '_inputLabels': {'10': 'Residuals: y'}}
    rt.tp_describedata(args, cols, raw, {})
    assert raw[20] == ['Residuals: y']


def test_correlation_writes_baked_input_labels():
    cols, raw = _label_cols(), {}
    cols[21] = rt.Column(id=21, name='var_j_16', type='category', data=21, raw_data={})
    args = {'yIN': [10, 11], 'method': 'pearson', 'out': {'var_i': 20, 'var_j': 21},
            '_inputLabels': {'10': 'Residuals: y', '11': 'noise'}}
    rt.tp_correlation(args, cols, raw, {})
    assert raw[20] == ['Residuals: y'] and raw[21] == ['noise']


def test_widetolong_writes_baked_input_labels_as_categories():
    # Wide To Long's category cells name each row's value column the way the app shows it.
    cols, raw = _label_cols(), {}
    cols[12] = _col(12, 'time', list(range(10)))
    for cid, name in ((21, 'time_9'), (22, 'value_9')):
        cols[cid] = rt.Column(id=cid, name=name, type='number', data=cid, raw_data={})
    args = {'timeIN': 12, 'valueColIds': [10, 11],
            'out': {'time': 21, 'category': 20, 'value': 22},
            '_inputLabels': {'10': 'Residuals: y', '11': 'noise'}}
    rt.tp_widetolong(args, cols, raw, {})
    assert raw[20] == ['Residuals: y'] * 10 + ['noise'] * 10
    # Without baked labels (a session saved before v82.38): the stored names, as then.
    raw = {}
    rt.tp_widetolong({**args, '_inputLabels': None}, cols, raw, {})
    assert raw[20] == ['resid_191_15'] * 10 + ['noise'] * 10


def test_input_labels_fall_back_to_the_stored_name():
    # A session saved before the app baked labels: the stored name, as the app wrote then.
    cols, raw = _label_cols(), {}
    rt.tp_normalitytest({'yIN': [10], 'out': {'variable': 20}}, cols, raw, {})
    assert raw[20] == ['resid_191_15']
    # An empty or missing entry falls back too; a column with no name reads its id.
    cols[10].name = ''
    assert rt._input_label({'_inputLabels': {'10': ''}}, cols, 10) == '10'


def test_plot_legend_uses_the_exported_display_name():
    col = _col(10, 'resid_191_15', [1.0])
    assert rt._display_name(col) == 'resid_191_15'
    col.label = 'Residuals: y'
    assert rt._display_name(col) == 'Residuals: y'


# ----------------------------------------------------------------------
# Coverage self-check
# ----------------------------------------------------------------------

def test_coverage_check_passes():
    import check_tp_coverage as cov
    js = cov.scan_js()
    impl = cov.runtime_keys()
    # Mirror check_tp_coverage.main(): NOT_APPLICABLE analyses (e.g. ColumnSet,
    # which emits no columns and is resolved away before export) have nothing
    # for the runtime to implement.
    missing = [k for k in {cov.tp_key(f) for f in js}
               if k not in impl and k not in cov.NOT_APPLICABLE]
    assert not missing, f"missing TP implementations: {missing}"


def _run_all():
    tests = [v for k, v in sorted(globals().items())
             if k.startswith('test_') and callable(v)]
    failed = 0
    for t in tests:
        try:
            t()
            print(f"PASS {t.__name__}")
        except Exception as e:  # noqa: BLE001
            failed += 1
            print(f"FAIL {t.__name__}: {e!r}")
    print(f"\n{len(tests) - failed}/{len(tests)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(_run_all())


def test_cosinor_without_ncurves_fits_one_free_curve():
    # Cosinor.svelte defaults: a node with no Ncurves fits one free cosine curve (v82.62; it
    # was 0, which fits nothing). An explicit 0 still fits nothing, as in the app.
    t = [float(h) for h in range(96)]
    y = [10 + 3 * math.cos(2 * math.pi * (h - 6) / 24) for h in t]
    base = {'xIN': 1, 'yIN': [2], 'useFixedPeriod': False, 'minPeriod': 4, 'maxPeriod': 30,
            'out': {'cosinorx': 10, 'period': 30}}

    def run(extra):
        cols = {1: _col(1, 't', t), 2: _col(2, 'y', y)}
        raw_data = {}
        for cid, name in ((10, 'cosinorx'), (30, 'period')):
            cols[cid] = rt.Column(id=cid, name=name, type='number', data=cid, raw_data=raw_data)
        return rt.tp_cosinor({**base, **extra}, cols, raw_data, {}), raw_data

    ok, raw_data = run({})
    assert ok is True
    assert approx(raw_data[30][0], 24, tol=1e-3)
    assert run({'Ncurves': 0})[0] is False


def test_lomb_scargle_familywise_p_matches_astropy_baluev():
    """The Lomb-Scargle peak's family-wise p is Baluev's (2008) false-alarm probability as
    astropy computes it (fap_baluev, normalization 'standard'); the app's power P is
    z (N - 1) / 2. astropy is an optional reference: skipped when it is not installed."""
    import pytest
    np = pytest.importorskip("numpy")
    stats = pytest.importorskip("astropy.timeseries.periodograms.lombscargle._statistics")
    from astropy.timeseries import LombScargle
    rng = np.random.default_rng(7)
    t = np.sort(rng.uniform(0, 200, 180))
    for amp in (0.0, 0.4, 1.0):
        y = amp * np.cos(2 * np.pi * t / 24) + rng.normal(0, 1, t.size)
        res = rt.run_periodogram_calculation({'t': list(t), 'y': list(y), 'method': 'Lomb-Scargle',
                                              'minPeriod': 16, 'maxPeriod': 32, 'stepSize': 0.1})
        i = rt.periodogram_peak_index(res)
        z = float(LombScargle(t, y, fit_mean=False, center_data=True,
                              normalization='standard').power(1 / res['x'][i]))
        ref = float(stats.fap_baluev(z, 1 / 16, t, y, None, 'standard'))
        assert math.isclose(rt.peak_familywise_p(res, i), ref, rel_tol=1e-9)
