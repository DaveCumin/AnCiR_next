"""Cosinor with AR(1) errors (ancir_runtime.fit_cosinor_ar1, TODO A19) against references.

The parity fixtures (tp-cosinor-ar1-*) pin the Python and R ports to the JS engine. These
tests check the method itself against independent implementations of the same model:

1. statsmodels SARIMAX(order=(1, 0, 0)) with the cosinor columns as exog: the exact Gaussian
   likelihood by the Kalman filter, initialised at the stationary distribution, with missing
   rows passed as NaN (Durbin and Koopman 2012, Time Series Analysis by State Space Methods,
   2nd ed., Oxford University Press, section 4.10). Evenly spaced x, with and without gaps.
2. A dense multivariate-normal likelihood, Cov(e_i, e_j) = v phi^(|t_i - t_j| / step), maximised
   by scipy, for the continuous-time AR(1) on an unevenly spaced x (Jones 1981), which no
   discrete ARIMA routine fits.

Why agreement is to optimiser tolerance, not to the last digit: SARIMAX maximises all the
parameters jointly with a quasi-Newton optimiser and a numerical gradient, which stops about
1e-6 to 1e-8 short of the maximum in phi; AnCiR concentrates the regression coefficients and
sigma^2 out analytically and solves dl/dphi = 0 to machine precision (cosinorAR1.js). Both
use the stationary initial state, so their likelihoods are the same function; the maximised
log-likelihoods agree to ~1e-9 relative, phi to ~1e-6. The SEs are compared with SARIMAX's
cov_type='approx' (a numerical Hessian of the full likelihood): its default, 'opg', is the
outer product of gradients, a different (and in small samples different-valued) estimator.

R's stats::arima on the same model is checked in tools/test_cosinor_ar1_reference.R.
"""
import math
import os
import sys
import warnings

import numpy as np
import pytest
from scipy import optimize

sys.path.insert(0, os.path.dirname(__file__))
import ancir_runtime as R  # noqa: E402

SARIMAX = pytest.importorskip('statsmodels.tsa.statespace.sarimax').SARIMAX


def series(seed, n=240, phi=0.6, sd=4.0, n_h=1, period=24.0):
    """Hourly cosinor (MESOR 50, amplitude 10 at 7 h; a 12 h harmonic of 5 when n_h = 2) plus
    stationary AR(1) noise."""
    rng = np.random.default_rng(seed)
    t = np.arange(n, dtype=float)
    a = rng.normal(0, sd, n)
    e = np.empty(n)
    e[0] = a[0] / math.sqrt(1 - phi * phi)
    for i in range(1, n):
        e[i] = phi * e[i - 1] + a[i]
    y = 50 + 10 * np.cos(2 * math.pi * (t - 7) / period) + e
    if n_h == 2:
        y += 5 * np.cos(2 * math.pi * (t - 3) / (period / 2))
    return t, y


def design(t, period, n_h):
    w = 2 * math.pi / period
    cols = [np.ones_like(t)]
    for k in range(1, n_h + 1):
        cols += [np.cos(k * w * t), np.sin(k * w * t)]
    return np.column_stack(cols)


def sarimax_fit(y, X):
    """SARIMAX ML, polished with Nelder-Mead then BFGS so it reaches the maximum as closely as
    its numerical gradient allows; SEs from the numerical Hessian (cov_type='approx')."""
    with warnings.catch_warnings():
        warnings.simplefilter('ignore')
        m = SARIMAX(y, exog=X, order=(1, 0, 0), trend='n')
        r = m.fit(disp=False, maxiter=2000)
        r = m.fit(start_params=r.params, disp=False, method='nm', maxiter=20000,
                  xtol=1e-12, ftol=1e-14)
        r = m.fit(start_params=r.params, disp=False, method='bfgs', maxiter=2000, gtol=1e-10)
        se = m.fit(start_params=r.params, disp=False, maxiter=0, cov_type='approx').bse
    return r, se


CASES = [
    ('strong', dict(seed=1, phi=0.8)),
    ('weak', dict(seed=2, phi=0.15)),
    ('negative', dict(seed=3, phi=-0.5)),
    ('near-unit-root', dict(seed=4, phi=0.97, n=336)),
    ('two-harmonics', dict(seed=5, phi=0.6, n_h=2)),
]


@pytest.mark.parametrize('name,kw', CASES, ids=[c[0] for c in CASES])
def test_matches_statsmodels_sarimax(name, kw):
    n_h = kw.get('n_h', 1)
    t, y = series(**kw)
    ours = R.fit_cosinor_ar1(t, y, 24.0, n_h)
    assert 'refusal' not in ours, ours.get('refusal')
    ref, se = sarimax_fit(y, design(t, 24.0, n_h))
    p = 2 * n_h + 1
    a = ours['ar1']
    # Our maximum is the exact one, so SARIMAX can only be at or below it.
    assert a['logLik'] >= ref.llf - 1e-7
    assert a['logLik'] == pytest.approx(ref.llf, rel=1e-9)
    assert a['aic'] == pytest.approx(ref.aic, rel=1e-9)
    assert a['phi'] == pytest.approx(ref.params[p], abs=2e-6)
    assert a['sigma2'] == pytest.approx(ref.params[p + 1], rel=1e-5)
    coef = [ours['M']] + [v for h in ours['harmonics'] for v in (h['beta'], h['gamma'])]
    np.testing.assert_allclose(coef, ref.params[:p], rtol=0, atol=2e-5 * max(1, abs(ours['M'])))
    assert a['SE_phi'] == pytest.approx(se[p], rel=2e-3)
    assert ours['SE_M'] == pytest.approx(se[0], rel=2e-3)


def test_missing_values_and_gaps_match_sarimax_with_nan():
    """Rows dropped from the fit are the Kalman filter's missing observations: the same
    likelihood (Jones 1980)."""
    t, y = series(seed=6, phi=0.7)
    y_nan = y.copy()
    y_nan[3::7] = np.nan
    y_nan[60:80] = np.nan
    keep = np.isfinite(y_nan)
    ours = R.fit_cosinor_ar1(t[keep], y_nan[keep])
    assert ours['ar1']['sampling'] == 'gaps'
    ref, se = sarimax_fit(y_nan, design(t, 24.0, 1))
    a = ours['ar1']
    assert a['logLik'] == pytest.approx(ref.llf, rel=1e-9)
    assert a['phi'] == pytest.approx(ref.params[3], abs=2e-6)
    assert ours['harmonics'][0]['amplitude'] == pytest.approx(
        math.hypot(ref.params[1], ref.params[2]), rel=1e-5)
    assert a['SE_phi'] == pytest.approx(se[3], rel=2e-3)
    assert ours['SE_M'] == pytest.approx(se[0], rel=2e-3)


def dense_profile(t, y, X, step):
    """-l(phi) for the continuous-time AR(1) from the full covariance matrix (independent of the
    Prais-Winsten recursion): GLS by Cholesky, sigma^2 concentrated out."""
    n = len(y)
    lag = np.abs(t[:, None] - t[None, :]) / step

    def negll(phi):
        C = phi ** lag  # correlation matrix
        L = np.linalg.cholesky(C)
        Xw = np.linalg.solve(L, X)
        yw = np.linalg.solve(L, y)
        b, *_ = np.linalg.lstsq(Xw, yw, rcond=None)
        r = yw - Xw @ b
        s2 = r @ r / n
        logdet = 2 * np.sum(np.log(np.diag(L)))
        return 0.5 * (n * math.log(2 * math.pi * s2) + logdet + n), b
    return negll


def test_uneven_x_matches_dense_continuous_time_likelihood():
    rng = np.random.default_rng(7)
    n = 150
    t = np.cumsum(rng.uniform(0.3, 1.7, n))
    # Continuous-time AR(1) noise with correlation 0.5 per hour.
    e = np.empty(n)
    e[0] = rng.normal(0, 4)
    for i in range(1, n):
        r = 0.5 ** (t[i] - t[i - 1])
        e[i] = r * e[i - 1] + rng.normal(0, 4 * math.sqrt(1 - r * r))
    y = 50 + 10 * np.cos(2 * math.pi * (t - 7) / 24) + e
    ours = R.fit_cosinor_ar1(t, y)
    a = ours['ar1']
    assert a['sampling'] == 'uneven'
    negll = dense_profile(t, y, design(t, 24.0, 1), a['step'])
    res = optimize.minimize_scalar(lambda p: negll(p)[0], bounds=(1e-6, 0.9999),
                                   method='bounded', options={'xatol': 1e-12})
    assert a['logLik'] == pytest.approx(-res.fun, rel=1e-10)
    assert a['phi'] == pytest.approx(res.x, abs=1e-5)
    # At our phi the dense likelihood and coefficients are ours to rounding.
    nll, b = negll(a['phi'])
    assert a['logLik'] == pytest.approx(-nll, rel=1e-12)
    np.testing.assert_allclose([ours['M'], ours['harmonics'][0]['beta'],
                                ours['harmonics'][0]['gamma']], b, rtol=1e-9)


def test_likelihood_ratio_p_is_the_nested_sarimax_comparison():
    """The rhythm p is the likelihood-ratio test against MESOR + AR(1), the comparison one
    would make with two SARIMAX fits."""
    t, y = series(seed=8, phi=0.6)
    ours = R.fit_cosinor_ar1(t, y)
    full, _ = sarimax_fit(y, design(t, 24.0, 1))
    null, _ = sarimax_fit(y, np.ones((len(t), 1)))
    lr = 2 * (full.llf - null.llf)
    assert ours['ar1']['LR'] == pytest.approx(lr, rel=1e-6)


def test_refuses_repeated_x_and_a_trend():
    t, y = series(seed=9)
    t2 = t.copy()
    t2[10] = t2[9]
    assert 'same x value' in R.fit_cosinor_ar1(t2, y)['refusal']
    trend = y + 2.0 * t
    assert 'random walk' in R.fit_cosinor_ar1(t, trend)['refusal']


def test_white_noise_gives_the_ordinary_cosinor_coefficients():
    """With phi near 0 the GLS coefficients are close to OLS, and wider limits appear only as
    phi grows."""
    rng = np.random.default_rng(10)
    t = np.arange(240, dtype=float)
    y = 50 + 10 * np.cos(2 * math.pi * (t - 7) / 24) + rng.normal(0, 4, 240)
    ar = R.fit_cosinor_ar1(t, y)
    ols = R.fit_cosinor_fixed(t, y)
    assert abs(ar['ar1']['phi']) < 0.15
    assert ar['harmonics'][0]['amplitude'] == pytest.approx(
        ols['harmonics'][0]['amplitude'], rel=0.02)
    t2, y2 = series(seed=11, phi=0.8)
    ar2 = R.fit_cosinor_ar1(t2, y2)
    ols2 = R.fit_cosinor_fixed(t2, y2)
    assert ar2['harmonics'][0]['SE_A'] > 1.5 * ols2['harmonics'][0]['SE_A']
