#!/usr/bin/env python3
"""
The threshold-crossing and N-of-M onset rules (detect_markers / match_run_markers, the ports of
src/lib/plots/Actogram/onsetUnwrap.js detectMarkers / matchRunMarkers) and the standard error
and 95% CI of the line's tau (fit_line, the port of lineFit.js slopeInterval), on the analysis
book's Ch 5 worked examples (chapters/ch05-exploratory-visualisation.tex). The same cases are
pinned in onsetRules.test.js and lineFit.test.js.

    tools/.venv/bin/python -m pytest tools/test_actogram_onset_rules.py -q
"""

from __future__ import annotations

import math

import numpy as np
from scipy import stats

from ancir_runtime import detect_markers, fit_line

BOOK_COUNTS = [0, 2, 0, 31, 1, 0, 3, 28, 35, 40, 22, 38]
BIN = 1 / 6  # ten minutes, in hours


def book_row(counts=BOOK_COUNTS):
    return {0: [k * BIN for k in range(len(counts))]}, {0: list(counts)}


def run(detection, counts=BOOK_COUNTS, **kw):
    xs, ys = book_row(counts)
    opts = dict(detection=detection, threshold_mode='value', threshold_value=10)
    opts.update(kw)
    return detect_markers(xs, ys, 24, BIN, 'onset', **opts)


def test_threshold_rule_puts_the_onset_at_the_start_of_bin_4():
    assert math.isclose(run('threshold')['times'][0], 3 * BIN, abs_tol=1e-12)


def test_four_of_six_rule_puts_the_onset_at_the_start_of_bin_8():
    out = run('nofm', min_active_bins=4, window_bins=6)
    assert math.isclose(out['times'][0], 7 * BIN, abs_tol=1e-12)


def test_the_two_rules_differ_by_40_minutes():
    a = run('threshold')['times'][0]
    b = run('nofm', min_active_bins=4, window_bins=6)['times'][0]
    assert math.isclose((b - a) * 60, 40, abs_tol=1e-9)


def test_a_gap_of_dropped_blank_bins_is_not_a_quiet_bin():
    counts = [0, 0, None, None, 30, 30, 0, 30, 30, 30, 30, 0]
    keep = [k for k, v in enumerate(counts) if v is not None]
    xs, ys = {0: [k * BIN for k in keep]}, {0: [counts[k] for k in keep]}
    opts = dict(threshold_mode='value', threshold_value=10)
    on = detect_markers(xs, ys, 24, BIN, 'onset', detection='threshold', **opts)
    assert math.isclose(on['times'][0], 7 * BIN, abs_tol=1e-12)
    off = detect_markers(xs, ys, 24, BIN, 'offset', detection='threshold', **opts)
    assert math.isclose(off['times'][0], 11 * BIN, abs_tol=1e-12)
    nm = detect_markers(xs, ys, 24, BIN, 'onset', detection='nofm', min_active_bins=3,
                        window_bins=4, **opts)
    assert math.isclose(nm['times'][0], 7 * BIN, abs_tol=1e-12)


def test_a_none_bin_is_missing_not_quiet():
    out = run('threshold', counts=[0, None, 30, 30, 0, 30])
    assert math.isclose(out['times'][0], 5 * BIN, abs_tol=1e-12)


def test_offsets_mirror_onsets():
    rev = list(reversed(BOOK_COUNTS))
    xs, ys = book_row(rev)
    thr = detect_markers(xs, ys, 24, BIN, 'offset', detection='threshold',
                         threshold_mode='value', threshold_value=10)
    assert math.isclose(thr['times'][0], 9 * BIN, abs_tol=1e-12)
    nm = detect_markers(xs, ys, 24, BIN, 'offset', detection='nofm', threshold_mode='value',
                        threshold_value=10, min_active_bins=4, window_bins=6)
    assert math.isclose(nm['times'][0], 5 * BIN, abs_tol=1e-12)


def test_percentile_scoring_drives_the_new_rules_too():
    xs, ys = book_row()
    thr = detect_markers(xs, ys, 24, BIN, 'onset', detection='threshold', centile=50)
    assert math.isclose(thr['times'][0], 3 * BIN, abs_tol=1e-12)
    nm = detect_markers(xs, ys, 24, BIN, 'onset', detection='nofm', centile=50,
                        min_active_bins=3, window_bins=4)
    assert math.isclose(nm['times'][0], 8 * BIN, abs_tol=1e-12)


ONSETS = [18.13, 17.85, 18.55, 19.12, 19.01, 19.51, 20.02, 19.92]


def test_tau_ci_matches_the_book_and_scipy():
    xs = list(range(1, 9))
    ys = [h + 24 * x for h, x in zip(ONSETS, xs)]
    r = fit_line(xs, ys, period_hrs=24)
    ref = stats.linregress(xs, ys)
    t = stats.t.ppf(0.975, 6)
    assert r['tauDf'] == 6
    assert math.isclose(r['tauSE'], ref.stderr, rel_tol=1e-9)
    assert math.isclose(r['tauLo'], ref.slope - t * ref.stderr, rel_tol=1e-9)
    assert math.isclose(r['tauHi'], ref.slope + t * ref.stderr, rel_tol=1e-9)
    assert f"{r['tauLo']:.2f}" == '24.22' and f"{r['tauHi']:.2f}" == '24.41'
    assert math.isclose(r['pivotX'], 4.5)


def test_tau_ci_with_a_fixed_phase_pivots_on_the_anchor():
    xs = np.arange(1, 9)
    ys = np.array(ONSETS) + 24 * xs
    r = fit_line(list(xs), list(ys), theta=18, ref_day=1, period_hrs=24)
    dx = xs - 1
    resid = ys - (42 + r['slope'] * dx)
    se = math.sqrt((resid ** 2).sum() / 7 / (dx * dx).sum())
    assert r['tauDf'] == 7 and r['pivotX'] == 1
    assert math.isclose(r['tauSE'], se, rel_tol=1e-10)


def test_no_interval_for_a_fixed_tau():
    xs = list(range(1, 9))
    ys = [h + 24 * x for h, x in zip(ONSETS, xs)]
    r = fit_line(xs, ys, tau=24.2, period_hrs=24)
    assert r['tauSE'] is None and r['tauLo'] is None and r['tauHi'] is None
