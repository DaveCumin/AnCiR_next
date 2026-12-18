# R port: the cosinor with AR(1) errors (fit_cosinor_ar1, TODO A19) against stats::arima.
#
# arima(order = c(1, 0, 0), xreg = cosinor columns, method = "ML") maximises the exact Gaussian
# likelihood (Kalman filter, stationary initial state; missing values as NA) of the same
# model, so the maximised log-likelihoods agree to optimiser tolerance. arima's optim stops
# about 1e-6 short of the maximum in phi and reports SEs from a numerical Hessian; AnCiR
# solves dl/dphi = 0 to machine precision and takes the Hessian by central differences of the
# analytic gradient, so phi agrees to ~1e-6 and the SEs to ~1e-3 relative. See
# tools/test_cosinor_ar1_reference.py (statsmodels SARIMAX and a dense-covariance check of the
# uneven-x likelihood) and src/lib/utils/cosinorAR1.js.
#
#   Rscript tools/test_cosinor_ar1_reference.R
#
# Exit status is 1 if any check fails.

root <- dirname(dirname(normalizePath(sub("^--file=", "",
  grep("^--file=", commandArgs(trailingOnly = FALSE), value = TRUE)[1]))))
if (is.na(root) || !nzchar(root)) root <- getwd()
source(file.path(root, "tools", "ancir_runtime.R"))

n_fail <- 0
check <- function(label, ok) {
  cat(sprintf("%s  %s\n", if (isTRUE(ok)) "PASS" else "FAIL", label))
  if (!isTRUE(ok)) n_fail <<- n_fail + 1
}
rel <- function(a, b) abs(a - b) / max(abs(b), 1e-300)

# Hourly cosinor (MESOR 50, amplitude 10 at 7 h; a 12 h harmonic of 5 when n_h = 2) plus
# stationary AR(1) noise.
ar1_series <- function(seed, n = 240, phi = 0.6, sd = 4, n_h = 1) {
  set.seed(seed)
  t <- 0:(n - 1)
  a <- rnorm(n, 0, sd)
  e <- numeric(n)
  e[1] <- a[1] / sqrt(1 - phi^2)
  for (i in 2:n) e[i] <- phi * e[i - 1] + a[i]
  y <- 50 + 10 * cos(2 * pi * (t - 7) / 24) + e
  if (n_h == 2) y <- y + 5 * cos(2 * pi * (t - 3) / 12)
  list(t = t, y = y)
}
xreg_for <- function(t, n_h) {
  X <- NULL
  for (k in seq_len(n_h)) X <- cbind(X, cos(k * 2 * pi * t / 24), sin(k * 2 * pi * t / 24))
  X
}
# arima from its default start (phi 0) and from phi 0.5, the higher likelihood kept. On the
# near-unit-root series the default start stops at a poorer local maximum (phi 0.99995,
# log-likelihood 2.2 lower than the one AnCiR's grid-and-root search finds).
arima_fit <- function(y, X) {
  fits <- list(
    arima(y, order = c(1, 0, 0), xreg = X, method = "ML",
          optim.control = list(reltol = 1e-14, maxit = 5000)),
    arima(y, order = c(1, 0, 0), xreg = X, method = "ML",
          init = c(0.5, rep(NA, ncol(X) + 1)),
          optim.control = list(reltol = 1e-14, maxit = 5000)))
  fits[[which.max(vapply(fits, function(f) f$loglik, numeric(1)))]]
}

cases <- list(
  list(name = "strong", seed = 1, phi = 0.8),
  list(name = "weak", seed = 2, phi = 0.15),
  list(name = "negative", seed = 3, phi = -0.5),
  list(name = "near-unit-root", seed = 4, phi = 0.97, n = 336),
  list(name = "two-harmonics", seed = 5, phi = 0.6, n_h = 2)
)
for (cs in cases) {
  n_h <- if (is.null(cs[["n_h"]])) 1 else cs[["n_h"]]
  d <- ar1_series(cs$seed, if (is.null(cs[["n"]])) 240 else cs[["n"]], cs$phi, n_h = n_h)
  ours <- fit_cosinor_ar1(d$t, d$y, 24, n_h)
  ref <- arima_fit(d$y, xreg_for(d$t, n_h))
  a <- ours$ar1
  se_ref <- sqrt(diag(ref$var.coef))
  coef_ours <- c(ours$M, unlist(lapply(ours$harmonics, function(h) c(h$beta, h$gamma))))
  check(sprintf("%s: logLik %.9f vs arima %.9f", cs$name, a$logLik, ref$loglik),
        a$logLik >= ref$loglik - 1e-7 && rel(a$logLik, ref$loglik) < 1e-9)
  check(sprintf("%s: AIC", cs$name), rel(a$aic, ref$aic) < 1e-9)
  check(sprintf("%s: phi %.8f vs arima %.8f", cs$name, a$phi, ref$coef[["ar1"]]),
        abs(a$phi - ref$coef[["ar1"]]) < 5e-6)
  check(sprintf("%s: coefficients", cs$name),
        max(abs(coef_ours - unname(ref$coef[-1]))) < 5e-5 * max(1, abs(ours$M)))
  check(sprintf("%s: sigma^2", cs$name), rel(a$sigma2, ref$sigma2) < 1e-5)
  check(sprintf("%s: SE(phi) %.6f vs arima %.6f", cs$name, a$SE_phi, se_ref[1]),
        rel(a$SE_phi, se_ref[1]) < 5e-3)
  check(sprintf("%s: SE(MESOR) %.6f vs arima %.6f", cs$name, ours$SE_M, se_ref[2]),
        rel(ours$SE_M, se_ref[2]) < 5e-3)
}

# Missing values and a gap: the rows dropped from the fit are arima's NA observations.
d <- ar1_series(6, phi = 0.7)
y_na <- d$y
y_na[seq(4, 240, by = 7)] <- NA
y_na[61:80] <- NA
keep <- !is.na(y_na)
ours <- fit_cosinor_ar1(d$t[keep], y_na[keep])
ref <- arima_fit(y_na, xreg_for(d$t, 1))
check("gaps: sampling is 'gaps'", identical(ours$ar1$sampling, "gaps"))
check(sprintf("gaps: logLik %.9f vs arima %.9f", ours$ar1$logLik, ref$loglik),
      rel(ours$ar1$logLik, ref$loglik) < 1e-9)
check("gaps: phi", abs(ours$ar1$phi - ref$coef[["ar1"]]) < 5e-6)
check("gaps: amplitude", rel(ours$harmonics[[1]]$amplitude,
                             sqrt(sum(ref$coef[3:4]^2))) < 1e-5)

# The rhythm p is the likelihood-ratio test against MESOR + AR(1), as two arima fits give it.
d <- ar1_series(8, phi = 0.6)
ours <- fit_cosinor_ar1(d$t, d$y)
lr <- 2 * (arima_fit(d$y, xreg_for(d$t, 1))$loglik - arima(d$y, order = c(1, 0, 0),
  method = "ML", optim.control = list(reltol = 1e-14, maxit = 5000))$loglik)
check(sprintf("likelihood ratio %.6f vs arima %.6f", ours$ar1$LR, lr), rel(ours$ar1$LR, lr) < 1e-6)

if (n_fail > 0) {
  cat(sprintf("\n%d check(s) failed\n", n_fail))
  quit(status = 1)
}
cat("\nAll cosinor AR(1) reference checks passed.\n")
