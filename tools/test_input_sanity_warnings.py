#!/usr/bin/env python3
"""
Input sanity warnings (review 2026-11-30), Python side: the same texts as the app's
utils/inputSanityWarnings.js (whose tests pin the wording), printed by Rhythmicity Analysis
and the exported Periodogram plot. Synthetic data only.

    tools/.venv/bin/python -m pytest tools/test_input_sanity_warnings.py -q
"""

from __future__ import annotations

import math
import sys
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import ancir_runtime as rt  # noqa: E402


class _Col:
    def __init__(self, type_, name):
        self.type, self.name, self.label = type_, name, None


def test_short_record_text_matches_the_app():
    assert rt.cycles_in_record(36, 24) == 1.5
    assert math.isnan(rt.cycles_in_record(0, 24))
    assert [rt.short_record_level(c) for c in (1.5, 2.94, 2.96, 6.94, 6.97, 7, math.nan)] == \
        ['indicative', 'indicative', 'approximate', 'approximate', '', '', '']
    assert rt.short_record_warning(36, 27.76, has_p=True) == (
        'Short recording: 1.5 days of data is only 1.3 cycles of the peak period (27.8 h). With '
        'fewer than 3 cycles the period should be read as indicative, not quantitative, and a '
        'small p-value does not make it accurate. Record at least 7 cycles for a period you can '
        'report.')
    assert rt.short_record_warning(120, 24.5, has_p=True) == (
        'Short recording: 5 days of data is 4.9 cycles of the peak period (24.5 h). Treat the '
        'period as approximate: estimates settle at about 7 cycles or more.')
    assert rt.short_record_warning(50, 20, hours=False) == (
        'Short recording: this record holds only 2.5 cycles of the peak period (20). With fewer '
        'than 3 cycles the period should be read as indicative, not quantitative. Record at '
        'least 7 cycles for a period you can report.')
    assert rt.short_record_warning(36, 30, no_peak=True) == (
        'Short recording: 1.5 days of data is only 1.2 cycles of the longest period tested '
        '(30 h). With fewer than 3 cycles, finding no peak does not show there is no rhythm. '
        'Record at least 7 cycles for a period you can report.')
    assert rt.short_record_warning(120, 30, no_peak=True) == ''
    assert rt.short_record_warning(168, 24) == ''
    assert rt.short_record_warning(24, 24, period_label='fitted period').startswith(
        'Short recording: 1 day of data is only 1 cycle of the fitted period (24 h).')
    assert rt.periodogram_short_record_note(120, 24, 'Chi-squared') == ''
    assert rt.periodogram_short_record_note(48, 24, 'Chi-squared').startswith('Short recording')
    assert rt.periodogram_short_record_note(120, 24, 'Enright').startswith('Short recording')


def test_range_edge_text_matches_the_app():
    assert rt.peak_at_range_edge_warning(28, 20, 28) == (
        'The peak (28 h) is at the edge of the period range searched (20 to 28 h), so the true '
        'peak may lie outside it. Widen the range.')
    assert rt.peak_at_range_edge_warning(1.25, 1.25, 30, hours=False) == (
        'The peak (1.25) is at the edge of the period range searched (1.25 to 30), so the true '
        'peak may lie outside it. Widen the range.')
    assert rt.peak_at_range_edge_warning(24, 20, 28) == ''
    assert rt.peak_at_range_edge_warning(27.9, 20, 28) == ''
    assert rt.peak_at_range_edge_warning(24, 24, 24) == ''
    assert rt.peak_at_range_edge_warning(math.nan, 20, 28) == ''
    assert rt.peak_at_range_edge_warning(28, None, 28) == ''
    assert rt.period_range_tested([20, 20.5, math.nan, 28]) == (20, 28)
    assert rt.period_range_tested([20, 24, 28, 32], [1, 2]) == (24, 28)
    assert all(math.isnan(v) for v in rt.period_range_tested([]))


def test_input_kind_text_matches_the_app():
    time, num = _Col('time', 'Time'), _Col('number', 'Activity')
    assert rt.input_kind_problems(time, num) == {'refusal': '', 'warnings': [], 'short': ''}
    swapped = rt.input_kind_problems(num, time)
    assert swapped['refusal'] == ''
    assert swapped['short'] == 'Time is a time column. Did you mean to connect it to x?'
    assert swapped['warnings'] == [
        'Time is a time column. Did you mean to connect it to x? Activity looks like the '
        'measurements: connect it to y. As wired, the clock times are being analysed as if '
        'they were measurements, so the numbers here are not a result.']
    assert rt.input_kind_problems(_Col('time', 'Start'), _Col('time', 'End'))['warnings'] == [
        'End is a time column. Did you mean to connect it to x? y needs the measurements (a '
        'number column). As wired, the clock times are being analysed as if they were '
        'measurements, so the numbers here are not a result.']
    assert rt.input_kind_problems(_Col('category', 'animal'), _Col('category', 'group'))[
        'refusal'] == ('animal and group are text columns, so there are no numbers to analyse. '
                       'Connect a time column to x and a number column to y.')
    assert rt.input_kind_problems(time, _Col('category', 'group'))['refusal'] == (
        'group is a text column, so there are no numbers to analyse. Connect a number column '
        'to y.')
    assert rt.input_kind_problems(_Col('category', 'animal'), num)['refusal'] == (
        'animal is a text column, so it cannot be the time axis. Connect a time column (or a '
        'number column) to x.')


def _cols(days, x_type='number', y_type='number'):
    t = list(range(int(24 * days)))
    raw = {1: t, 2: [10 + 3 * math.cos(2 * math.pi * h / 24) + math.sin(h * 1.3) for h in t]}
    return {1: rt.Column(id=1, name='t', type=x_type, data=1, raw_data=raw),
            2: rt.Column(id=2, name='y', type=y_type, data=2, raw_data=raw)}, raw


ARGS = {'xIN': 1, 'yIN': [2], 'analysis': 'periodogram', 'pgMethod': 'Lomb-Scargle',
        'periodMin': 20, 'periodMax': 28, 'periodStep': 0.5, 'pgBinSize': 1, 'out': {}}


def test_rhythmicity_analysis_prints_them(capsys):
    cols, raw = _cols(2)
    rt.tp_rhythmicityanalysis(dict(ARGS), cols, raw, {})
    err = capsys.readouterr().err
    assert 'WARNING: Rhythmicity Analysis: Short recording: this record holds only' in err
    assert 'indicative, not quantitative, and a small p-value' in err

    cols, raw = _cols(5)
    rt.tp_rhythmicityanalysis(dict(ARGS), cols, raw, {})
    assert 'Treat the period as approximate' in capsys.readouterr().err
    rt.tp_rhythmicityanalysis({**ARGS, 'pgMethod': 'Chi-squared'}, cols, raw, {})
    err = capsys.readouterr().err
    assert 'chi-squared test is very conservative' in err and 'Short recording' not in err

    cols, raw = _cols(10)
    rt.tp_rhythmicityanalysis(dict(ARGS), cols, raw, {})
    assert 'Short recording' not in capsys.readouterr().err

    # A text y: refused, nothing computed for it.
    raw = {1: list(range(6)), 2: ['a', 'a', 'b', 'b', 'a', 'b']}
    cols = {1: rt.Column(id=1, name='animal', type='category', data=1, raw_data=raw),
            2: rt.Column(id=2, name='group', type='category', data=2, raw_data=raw)}
    assert rt.tp_rhythmicityanalysis(dict(ARGS), cols, raw, {}) is False
    assert ('WARNING: Rhythmicity Analysis: No result: animal and group are text columns, so '
            'there are no numbers to analyse.') in capsys.readouterr().err


def test_rhythmicity_analysis_prints_the_range_edge_note(capsys):
    cols, raw = _cols(10)
    rt.tp_rhythmicityanalysis({**ARGS, 'periodMin': 25, 'periodMax': 30}, cols, raw, {})
    assert ('WARNING: Rhythmicity Analysis: The peak (25) is at the edge of the period range '
            'searched (25 to 30), so the true peak may lie outside it. Widen the range.') in \
        capsys.readouterr().err
    rt.tp_rhythmicityanalysis(dict(ARGS), cols, raw, {})
    assert 'edge of the period range' not in capsys.readouterr().err


def test_periodogram_plot_prints_them(capsys):
    def draw(cols, method='Lomb-Scargle'):
        plot = {'name': 'P', 'type': 'periodogram',
                'plot': {'data': [{'x': {'refId': 1}, 'y': {'refId': 2}, 'method': method,
                                   'binSize': 1}]}}
        fig, ax = plt.subplots()
        try:
            rt.plot_periodogram(plot, cols, ax)
        finally:
            plt.close(fig)
        return capsys.readouterr().err

    cols, _ = _cols(1.5)
    assert 'WARNING: Periodogram "P": Short recording: this record holds only' in draw(cols)
    cols, _ = _cols(14)
    err = draw(cols)
    assert 'Short recording' not in err and 'edge of the period range' not in err
    raw = {1: list(range(6)), 2: ['a', 'a', 'b', 'b', 'a', 'b']}
    cols = {1: rt.Column(id=1, name='animal', type='category', data=1, raw_data=raw),
            2: rt.Column(id=2, name='group', type='category', data=2, raw_data=raw)}
    assert ('WARNING: Periodogram "P": No periodogram: animal and group are text columns') in \
        draw(cols)


def test_npcra_valid_day_texts_match_the_app():
    # utils/npcraDays.js validDaysRefusal / fewValidDaysWarning (npcra.days.test.js pins the
    # same strings): minValidDays is a warning level; only fewer than 2 kept days refuse.
    assert rt.npcra_refuse_below_days(16, 7) == 2
    assert rt.npcra_refuse_below_days(0, 7) == 2
    assert rt.npcra_refuse_below_days(0, 0) == 0
    assert rt.valid_days_refusal('act', {'refused': True, 'daysKept': 1}, 13, 7) == (
        '"act": 1 valid day with at least 13 h of data, so IS, IV, RA, M10 and L5 are left '
        'blank. At least 2 are needed: with one day the average day is that day, so IS is 1 '
        'whatever the data. Lower "Min valid hours per day", or use a longer recording.')
    assert rt.few_valid_days_warning('act', {'refused': False, 'daysKept': 2}, 13, 3) == (
        '"act": 2 valid days with at least 13 h of data, fewer than the 3 recommended. Tonon et '
        'al. (2026, p.4) recommend at least 7 consecutive full days, and IS and IV may need '
        'longer records. The results are computed; report the number of days with them.')
    assert rt.few_valid_days_warning('act', {'refused': False, 'daysKept': 2}, 13, 2) is None
    assert rt.few_valid_days_warning('act', {'refused': True, 'daysKept': 1}, 13, 7) is None
