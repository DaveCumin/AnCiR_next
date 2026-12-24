# AnCiR runtime — R port.
#
# The third implementation of the AnCiR engine, beside the JavaScript one the app runs and
# the Python port in ancir_runtime.py. Two jobs:
#
#   1. It is embedded into the R script that "export session as R" produces, so a session
#      can be re-run outside the browser.
#   2. It is the R leg of the parity harness (tools/test_parity.R), which checks it against
#      the SAME fixtures and the SAME recorded JS outputs the Python leg uses.
#
# DEPENDENCIES: base R only. Deliberate.
#
# This file is embedded in a script handed to end users, so every package they would have to
# install is friction on the feature. Everything here is base R (`stats` included), which
# also removed the one dependency the scope expected to need: minpack.lm for nonlinear least
# squares. `optim(method = "L-BFGS-B")` with an ANALYTIC gradient matches scipy's
# trust-region least_squares to ~1e-8 on the free-period cosinor (measured; the same fit with
# optim's default numerical gradient is only good to ~1e-2, so the analytic Jacobian is doing
# the work, not the optimiser choice).
#
# jsonlite is used ONLY by tools/test_parity.R, never here.
#
# CONVENTIONS THAT MUST MATCH, and are easy to get wrong:
#   - describe_stats skewness/kurtosis are the BIAS-CORRECTED sample forms (scipy
#     bias = FALSE), kurtosis EXCESS (Fisher).
#   - jarque_bera and d_agostino use the BIASED (population) moments instead. Reusing the
#     bias-corrected ones there is the obvious mistake and shifts the statistic visibly on
#     small samples.
#   - quantiles use type 7, which is both R's default and numpy's "linear" method.
#   - sd() is already ddof = 1; numpy defaults to ddof = 0, so the Python side asks for
#     ddof=1 explicitly and R needs no adjustment.

# ---------------------------------------------------------------------------
# Coercion
# ---------------------------------------------------------------------------

# Drop everything that is not a finite number, mirroring _clean_numeric: the JS treats null,
# "" and non-numeric strings as absent rather than as an error. Logicals are excluded too —
# the Python side rejects bools explicitly, and R would otherwise coerce TRUE to 1.
clean_numeric <- function(values) {
  if (is.null(values)) return(numeric(0))
  out <- vapply(values, function(x) {
    if (is.null(x) || length(x) != 1 || is.logical(x)) return(NA_real_)
    if (is.character(x) && !nzchar(x)) return(NA_real_)
    v <- suppressWarnings(as.numeric(x))
    if (length(v) != 1 || is.na(v)) NA_real_ else v
  }, numeric(1), USE.NAMES = FALSE)
  out[is.finite(out)]
}

# Biased (population) central moments, shared by the normality tests.
.moments <- function(x) {
  n <- length(x); m <- mean(x)
  list(n = n,
       m2 = sum((x - m)^2) / n,
       m3 = sum((x - m)^3) / n,
       m4 = sum((x - m)^4) / n)
}

# ---------------------------------------------------------------------------
# Descriptive statistics
# ---------------------------------------------------------------------------

# scipy.stats.skew(bias = FALSE) — the G1 sample skewness.
skewness_unbiased <- function(x) {
  n <- length(x)
  if (n < 3) return(NA_real_)
  mo <- .moments(x)
  if (mo$m2 == 0) return(NA_real_)
  sqrt(n * (n - 1)) / (n - 2) * (mo$m3 / mo$m2^1.5)
}

# scipy.stats.kurtosis(bias = FALSE, fisher = TRUE) — the G2 sample EXCESS kurtosis.
kurtosis_unbiased <- function(x) {
  n <- length(x)
  if (n < 4) return(NA_real_)
  mo <- .moments(x)
  if (mo$m2 == 0) return(NA_real_)
  g2 <- mo$m4 / mo$m2^2 - 3
  ((n + 1) * g2 + 6) * (n - 1) / ((n - 2) * (n - 3))
}

describe_stats <- function(values) {
  x <- clean_numeric(values)
  n <- length(x)
  keys <- c("n", "mean", "median", "sd", "sem", "ciLow", "ciHigh", "min", "max", "range",
            "q1", "q3", "iqr", "skewness", "kurtosis")
  if (n == 0) return(setNames(as.list(rep(NA_real_, length(keys))), keys))
  q1 <- unname(quantile(x, 0.25, type = 7))
  q3 <- unname(quantile(x, 0.75, type = 7))
  # SEM and the t-based 95% CI of the mean (Student 1908), as t.test(x)$conf.int (STAT-36).
  sem <- if (n > 1) sd(x) / sqrt(n) else NA_real_
  half <- if (n > 1) qt(0.975, n - 1) * sem else NA_real_
  list(n = n, mean = mean(x), median = median(x),
       sd = if (n > 1) sd(x) else NA_real_,
       sem = sem, ciLow = mean(x) - half, ciHigh = mean(x) + half,
       min = min(x), max = max(x), range = max(x) - min(x),
       q1 = q1, q3 = q3, iqr = q3 - q1,
       skewness = skewness_unbiased(x), kurtosis = kurtosis_unbiased(x))
}

# ---------------------------------------------------------------------------
# Normality tests
# ---------------------------------------------------------------------------

jarque_bera <- function(values) {
  x <- clean_numeric(values)
  n <- length(x)
  if (n < 3 || length(unique(x)) < 2) {
    return(list(statistic = NA_real_, pvalue = NA_real_, n = n))
  }
  mo <- .moments(x)
  s <- mo$m3 / mo$m2^1.5
  k <- mo$m4 / mo$m2^2 - 3
  stat <- n / 6 * (s^2 + k^2 / 4)
  list(statistic = stat, pvalue = pchisq(stat, df = 2, lower.tail = FALSE), n = n)
}

# scipy.stats.skewtest — the Z transform of sqrt(b1) (D'Agostino 1970).
.skewtest_z <- function(x) {
  n <- length(x); mo <- .moments(x)
  b1 <- mo$m3 / mo$m2^1.5
  y <- b1 * sqrt((n + 1) * (n + 3) / (6 * (n - 2)))
  beta2 <- 3 * (n^2 + 27 * n - 70) * (n + 1) * (n + 3) /
    ((n - 2) * (n + 5) * (n + 7) * (n + 9))
  w2 <- -1 + sqrt(2 * (beta2 - 1))
  delta <- 1 / sqrt(0.5 * log(w2))
  alpha <- sqrt(2 / (w2 - 1))
  if (y == 0) y <- 1                      # scipy substitutes 1 to keep the log finite
  delta * log(y / alpha + sqrt((y / alpha)^2 + 1))
}

# scipy.stats.kurtosistest — the Z transform of b2 (Anscombe & Glynn 1983).
.kurtosistest_z <- function(x) {
  n <- length(x); mo <- .moments(x)
  b2 <- mo$m4 / mo$m2^2
  e <- 3 * (n - 1) / (n + 1)
  varb2 <- 24 * n * (n - 2) * (n - 3) / ((n + 1)^2 * (n + 3) * (n + 5))
  xx <- (b2 - e) / sqrt(varb2)
  sqrtbeta1 <- 6 * (n * n - 5 * n + 2) / ((n + 7) * (n + 9)) *
    sqrt(6 * (n + 3) * (n + 5) / (n * (n - 2) * (n - 3)))
  a <- 6 + 8 / sqrtbeta1 * (2 / sqrtbeta1 + sqrt(1 + 4 / sqrtbeta1^2))
  term1 <- 1 - 2 / (9 * a)
  denom <- 1 + xx * sqrt(2 / (a - 4))
  term2 <- sign(denom) * ((1 - 2 / a) / abs(denom))^(1 / 3)
  (term1 - term2) / sqrt(2 / (9 * a))
}

# scipy.stats.normaltest — D'Agostino-Pearson K² = Zskew² + Zkurt².
d_agostino <- function(values) {
  x <- clean_numeric(values)
  n <- length(x)
  if (n < 8 || length(unique(x)) < 2) {
    return(list(statistic = NA_real_, pvalue = NA_real_, n = n))
  }
  k2 <- .skewtest_z(x)^2 + .kurtosistest_z(x)^2
  list(statistic = k2, pvalue = pchisq(k2, df = 2, lower.tail = FALSE), n = n)
}

# Shapiro-Wilk. Base R's shapiro.test is Royston's AS R94, the same algorithm the JS port
# and scipy implement, so this is a genuine third opinion rather than a re-derivation.
# R caps n at 5000, matching the useful range of the approximation.
# utils/normality.js SHAPIRO_MAX_N: Royston's p-value approximation is validated for
# 3 <= n <= 5000 (Royston 1995, Remark AS R94, Applied Statistics 44: 547-551), which is why
# shapiro.test (and its C routine) refuse n > 5000. Above it W is still computed (the Royston
# weights below, as in normality.js) and the p-value is NA, as in the app and the Python port.
SHAPIRO_MAX_N <- 5000

# W from the Royston (AS R94) weights for any n > 5: normality.js shapiroWilk, step for step.
.shapiro_w <- function(x) {
  x <- sort(x)
  n <- length(x)
  poly <- function(c, v) sum(c * v^(seq_along(c) - 1))
  m <- qnorm((seq_len(n) - 0.375) / (n + 0.25))
  ssm <- sum(m^2)
  rsn <- 1 / sqrt(n)
  a_n <- m[n] / sqrt(ssm) + poly(c(0, 0.221157, -0.147981, -2.07119, 4.434685, -2.706056), rsn)
  a_n1 <- m[n - 1] / sqrt(ssm) +
    poly(c(0, 0.042981, -0.293762, -1.752461, 5.682633, -3.582633), rsn)
  fac <- sqrt((ssm - 2 * m[n]^2 - 2 * m[n - 1]^2) / (1 - 2 * a_n^2 - 2 * a_n1^2))
  a <- m / fac
  a[c(1, 2, n - 1, n)] <- c(-a_n, -a_n1, a_n1, a_n)
  w <- sum(a * x)^2 / sum((x - mean(x))^2)
  min(w, 1)
}

shapiro_wilk <- function(values) {
  x <- clean_numeric(values)
  n <- length(x)
  if (n < 3 || length(unique(x)) < 2) {
    return(list(statistic = NA_real_, pvalue = NA_real_, n = n))
  }
  if (n > SHAPIRO_MAX_N) return(list(statistic = .shapiro_w(x), pvalue = NA_real_, n = n))
  res <- tryCatch(shapiro.test(x), error = function(e) NULL)
  if (is.null(res)) return(list(statistic = NA_real_, pvalue = NA_real_, n = n))
  list(statistic = unname(res$statistic), pvalue = unname(res$p.value), n = n)
}

# ---------------------------------------------------------------------------
# Q-Q plot maths (utils/qq.js)
# ---------------------------------------------------------------------------

# Blom positions, (i - 3/8)/(n + 1/4), computed EXPLICITLY. R's own ppoints() is
# deliberately NOT used: it switches its constant by n (a = 3/8 only for n <= 10,
# then a = 1/2), whereas utils/qq.js uses Blom for ALL n — the house convention
# shared with the Shapiro-Wilk m-values. qnorm is R's genuine inverse normal, a
# third opinion against JS's Acklam approximation and scipy's ndtri.
.blom_positions <- function(n) (seq_len(n) - 0.375) / (n + 0.25)

# Mirror of utils/qq.js qqPoints, same flattened shape the emitter records:
# theoretical / sample arrays, linePar = c(slope, intercept) of the quartile
# reference line (R's qqline construction, but pinned to type-7 quantiles to
# match the JS and numpy — quantile()'s own default), and the pointwise
# car::qqPlot envelope SE_i = (slope / dnorm(z_i)) * sqrt(p_i (1 - p_i) / n).
qq_points <- function(values, confidence = 0.95) {
  x <- sort(clean_numeric(values))
  n <- length(x)
  if (n < 3) {
    return(list(theoretical = numeric(0), sample = numeric(0),
                linePar = c(NA_real_, NA_real_),
                bandLo = numeric(0), bandHi = numeric(0)))
  }
  positions <- .blom_positions(n)
  theoretical <- qnorm(positions)
  z_q <- qnorm(c(0.25, 0.75))
  s_q <- unname(quantile(x, c(0.25, 0.75), type = 7))
  slope <- (s_q[2] - s_q[1]) / (z_q[2] - z_q[1])
  intercept <- s_q[1] - slope * z_q[1]
  z_crit <- qnorm(1 - (1 - confidence) / 2)
  fit <- intercept + slope * theoretical
  se <- (slope / dnorm(theoretical)) * sqrt(positions * (1 - positions) / n)
  list(theoretical = theoretical, sample = x,
       linePar = c(slope, intercept),
       bandLo = fit - z_crit * se, bandHi = fit + z_crit * se)
}

# The probability-plot correlation r the Q-Q panel displays (and its qq_r metric
# column): Pearson r of the sorted sample against qnorm at the SAME Blom
# positions the plot draws. Undefined cases (n < 3, constant data) return NA,
# matching the JS null.
qq_correlation <- function(values) {
  x <- sort(clean_numeric(values))
  n <- length(x)
  if (n < 3 || length(unique(x)) < 2) return(list(r = NA_real_, n = n))
  theoretical <- qnorm(.blom_positions(n))
  list(r = cor(theoretical, x), n = n)
}

# ---------------------------------------------------------------------------
# Correlation
# ---------------------------------------------------------------------------

# Pairwise-complete rows, mirroring _corr_valid_pairs.
.corr_pairs <- function(x, y) {
  n <- min(length(x), length(y))
  xs <- suppressWarnings(as.numeric(unlist(x)[seq_len(n)]))
  ys <- suppressWarnings(as.numeric(unlist(y)[seq_len(n)]))
  ok <- is.finite(xs) & is.finite(ys)
  list(x = xs[ok], y = ys[ok])
}

# The JS contract is NaN-never-throws: too few pairs or a constant column gives NaN r and p
# rather than an error, so the guards come before cor.test.
correlate <- function(x, y, method = "pearson") {
  p <- .corr_pairs(x, y)
  n <- length(p$x)
  if (n < 3 || length(unique(p$x)) < 2 || length(unique(p$y)) < 2) {
    r <- suppressWarnings(
      if (method == "spearman") cor(rank(p$x), rank(p$y)) else cor(p$x, p$y)
    )
    return(list(r = if (length(r) == 1 && is.finite(r)) r else NA_real_,
                pvalue = NA_real_, n = n))
  }
  # exact for n <= 9 (STAT-28): the app (utils/correlation.js spearmanPValue) takes Spearman's
  # p from the exact permutation distribution there, as cor.test's AS 89 exact branch does
  # (with ties cor.test drops to the t approximation itself). Above 9 the app keeps scipy's t
  # approximation rather than AS 89's Edgeworth series, which cor.test's default would use up
  # to n = 1290 and which clamps far-tail p to 0. Pearson ignores the flag.
  res <- suppressWarnings(cor.test(p$x, p$y, exact = n <= 9,
                                   method = if (method == "spearman") "spearman" else "pearson"))
  list(r = unname(res$estimate), pvalue = unname(res$p.value), n = n)
}

# ---------------------------------------------------------------------------
# Multiple comparisons
# ---------------------------------------------------------------------------

# Non-finite entries and values outside [0, 1] are EXCLUDED from n and returned as NA, as
# p.adjust does for NA: a test that failed to run must not tighten the correction applied to
# the ones that did, and a value that cannot be a p-value is not clamped in.
# A correction method's canonical name from a legacy / R / statsmodels alias ("BH", "fdr_by"),
# or the value unchanged when unknown. Mirrors normalisePAdjustMethod in src/lib/utils/pAdjust.js.
normalise_p_adjust_method <- function(method) {
  if (!is.character(method) || length(method) != 1) return(method)
  aliases <- c("none" = "none", "bonferroni" = "bonferroni", "holm" = "holm",
               "holmbonferroni" = "holm", "benjaminihochberg" = "benjamini-hochberg",
               "bh" = "benjamini-hochberg", "fdr" = "benjamini-hochberg",
               "fdrbh" = "benjamini-hochberg", "benjaminiyekutieli" = "benjamini-yekutieli",
               "by" = "benjamini-yekutieli", "fdrby" = "benjamini-yekutieli")
  key <- gsub("[[:space:]_-]+", "", tolower(method))
  if (key %in% names(aliases)) unname(aliases[[key]]) else method
}

p_adjust <- function(pvalues, method = "benjamini-hochberg") {
  method <- normalise_p_adjust_method(method)
  name_map <- c("bonferroni" = "bonferroni", "holm" = "holm",
                "benjamini-hochberg" = "BH", "benjamini-yekutieli" = "BY")
  out <- rep(NA_real_, length(pvalues))
  keep_i <- integer(0); keep_v <- numeric(0)
  for (i in seq_along(pvalues)) {
    raw <- pvalues[[i]]
    if (is.null(raw) || length(raw) != 1 || is.logical(raw)) next
    if (is.character(raw) && !nzchar(raw)) next
    v <- suppressWarnings(as.numeric(raw))
    if (length(v) != 1 || !is.finite(v) || v < 0 || v > 1) next
    keep_i <- c(keep_i, i); keep_v <- c(keep_v, v)
  }
  if (!length(keep_i)) return(list(adjusted = out))
  if (identical(method, "none")) {
    out[keep_i] <- keep_v
    return(list(adjusted = out))
  }
  m <- name_map[[method]]
  if (is.null(m) || is.na(m)) stop(sprintf("p_adjust: unknown method '%s'", method))
  out[keep_i] <- p.adjust(keep_v, method = m)
  list(adjusted = out)
}

# ---------------------------------------------------------------------------
# Curve fitting
# ---------------------------------------------------------------------------

# Residual vector for the free-period multi-cosine model. Parameter layout matches the
# Python exactly — [B0, w0, o0, ..., O] with w a FREQUENCY, not a period. The frequency
# parameterisation is what makes the problem well conditioned; fitting period directly lets
# period and phase trade off against each other and the search wanders.
.cos_resid <- function(p, t, x) {
  m <- (length(p) - 1) %/% 3
  y <- rep(p[length(p)], length(t))
  for (i in seq_len(m)) {
    y <- y + p[3 * (i - 1) + 1] * cos(2 * pi * p[3 * (i - 1) + 2] * t + p[3 * (i - 1) + 3])
  }
  y - x
}

# Analytic Jacobian. Supplying this is what buys the ~1e-8 agreement with scipy; with
# optim's default finite differences the same fit is only good to ~1e-2.
.cos_jac <- function(p, t) {
  m <- (length(p) - 1) %/% 3
  jm <- matrix(0, nrow = length(t), ncol = length(p))
  for (i in seq_len(m)) {
    b <- p[3 * (i - 1) + 1]; w <- p[3 * (i - 1) + 2]; o <- p[3 * (i - 1) + 3]
    th <- 2 * pi * w * t + o
    jm[, 3 * (i - 1) + 1] <- cos(th)
    jm[, 3 * (i - 1) + 2] <- -b * 2 * pi * t * sin(th)
    jm[, 3 * (i - 1) + 3] <- -b * sin(th)
  }
  jm[, length(p)] <- 1
  jm
}

# Free-period cosinor: bounded period range, periodogram-seeded starts. Mirrors
# src/lib/utils/cosinor.js (FREE_PERIOD_DEFAULTS, resolvePeriodRange, scanPeriodogram,
# buildStarts) and the Python fit_cosine_curves. Without a bound the fit followed trends out
# to its internal frequency clamp on real activity data, silently.
FREE_PERIOD_DEFAULTS <- list(minPeriod = 1, maxPeriod = 48)
.SCAN_OVERSAMPLE <- 4; .SCAN_MIN_FREQS <- 64; .SCAN_MAX_FREQS <- 5000
.SCAN_MAX_POINTS <- 10000; .SCAN_PEAKS <- 3; .BOUND_RTOL <- 1e-6
# Global search for N >= 2 (cosinor.js "Global search for N >= 2"): grid cap, screened starts
# refined, suppression radius (grid steps), and the relative RSS margin a later start must
# beat (ties go to the earlier start in every port).
.SCREEN_MAX_FREQS <- 600; .SCREEN_STARTS <- 3; .SCREEN_SUPPRESS <- 2; .START_TIE_RTOL <- 1e-9

# [min, max] period the free fit may use (t units). Missing ends fall back to the Nyquist
# period (2 x median spacing) and the record span; the short end is never below Nyquist.
resolve_period_range <- function(t, min_period = NULL, max_period = NULL) {
  ts <- sort(as.numeric(t)[is.finite(as.numeric(t))])
  if (length(ts) < 2) return(NULL)
  span <- ts[length(ts)] - ts[1]
  d <- diff(ts); d <- d[d > 0]
  if (!(span > 0) || !length(d)) return(NULL)
  nyq <- 2 * stats::median(d)
  umin <- suppressWarnings(as.numeric(if (is.null(min_period)) NA else min_period))
  umax <- suppressWarnings(as.numeric(if (is.null(max_period)) NA else max_period))
  lo <- if (is.finite(umin) && umin > 0) max(umin, nyq) else nyq
  hi <- if (is.finite(umax) && umax > 0) umax else span
  if (!(hi > lo)) return(NULL)
  list(minPeriod = lo, maxPeriod = hi, nyquist = nyq, span = span)
}

# Floating-mean least-squares periodogram on a uniform frequency grid; returns up to
# n_peaks local maxima (range ends included), strongest first, in cycles per t unit.
# Finite (t, x) pairs for a scan; records longer than .SCAN_MAX_POINTS averaged into bins no
# wider than min_period / 8 (scans only: the fit uses every point). NULL when < 3 points or
# no span. Mirrors cosinor.js scanSeries.
.scan_series <- function(t, x, min_period) {
  ok <- is.finite(t) & is.finite(x)
  t <- as.numeric(t)[ok]; x <- as.numeric(x)[ok]
  if (length(t) < 3) return(NULL)
  t_min <- min(t); span <- max(t) - t_min
  if (!(span > 0)) return(NULL)
  if (length(t) > .SCAN_MAX_POINTS) {
    w <- min(span / .SCAN_MAX_POINTS, min_period / 8)
    nb <- floor(span / w) + 1
    b <- pmin(nb - 1, floor((t - t_min) / w)) + 1
    cnt <- tabulate(b, nb)
    st <- rowsum(t, b, reorder = TRUE); sx <- rowsum(x, b, reorder = TRUE)
    keep <- cnt[cnt > 0]
    t <- as.vector(st) / keep; x <- as.vector(sx) / keep
  }
  list(t = t, x = x, t_min = t_min, span = span)
}

scan_periodogram <- function(t, x, min_period, max_period, n_peaks = .SCAN_PEAKS) {
  ser <- .scan_series(t, x, min_period)
  if (is.null(ser)) return(numeric(0))
  t <- ser$t; x <- ser$x; t_min <- ser$t_min; span <- ser$span
  n <- length(t); y <- x - mean(x); tau <- t - t_min
  f_lo <- 1 / max_period; f_hi <- 1 / min_period
  nf <- min(.SCAN_MAX_FREQS,
            max(.SCAN_MIN_FREQS, ceiling(.SCAN_OVERSAMPLE * span * (f_hi - f_lo)) + 1))
  freqs <- f_lo + (f_hi - f_lo) * (0:(nf - 1)) / (nf - 1)
  power <- numeric(nf)
  for (k in seq_len(nf)) {
    th <- 2 * pi * freqs[k] * tau
    cc <- cos(th); ss <- sin(th)
    C <- sum(cc) / n; S <- sum(ss) / n
    CC <- sum(cc * cc) / n - C * C; SS <- sum(ss * ss) / n - S * S
    CS <- sum(cc * ss) / n - C * S
    YC <- sum(y * cc) / n; YS <- sum(y * ss) / n
    D <- CC * SS - CS * CS
    power[k] <- if (D > 1e-12) (SS * YC^2 + CC * YS^2 - 2 * CS * YC * YS) / D else 0
  }
  left <- c(-Inf, power[-nf]); right <- c(power[-1], -Inf)
  pk <- which(power >= left & power > right)
  pk <- pk[order(-power[pk], pk)]
  freqs[utils::head(pk, n_peaks)]
}

# Global-search starting frequency sets (cycles per t unit) for an N-cosine fit, N >= 2.
# Mirrors cosinor.js screenStarts (its "Global search for N >= 2" comment): a grid of nf
# frequencies over [1/max_period, 1/min_period] (step 1/(4 span), nf in [.SCAN_MIN_FREQS,
# .SCREEN_MAX_FREQS]); every pair's explained variance from per-frequency sums by the
# product-to-sum identities (2x2 Schur blocks); the .SCREEN_STARTS best pairs at least
# .SCREEN_SUPPRESS steps apart; for N >= 3 a greedy extension; sets within
# min(.SCREEN_SUPPRESS steps, 1/(2 span)) of a seed set (sorted, every component) dropped.
.screen_starts <- function(t, x, n_curves, min_period, max_period, seeds = list()) {
  ser <- .scan_series(t, x, min_period)
  if (is.null(ser)) return(list())
  n <- length(ser$t); y <- ser$x - mean(ser$x); tau <- ser$t - ser$t_min; span <- ser$span
  f_lo <- 1 / max_period; f_hi <- 1 / min_period
  nf <- min(.SCREEN_MAX_FREQS,
            max(.SCAN_MIN_FREQS, ceiling(.SCAN_OVERSAMPLE * span * (f_hi - f_lo)) + 1))
  if (nf < n_curves) return(list())
  df <- (f_hi - f_lo) / (nf - 1)
  sums <- function(freqs, with_y = FALSE) {
    out <- matrix(0, length(freqs), 4)
    chunk <- max(1, floor(2e6 / max(n, 1)))
    for (a in seq(1, length(freqs), by = chunk)) {
      ii <- a:min(length(freqs), a + chunk - 1)
      arg <- 2 * pi * outer(freqs[ii], tau)
      cm <- cos(arg); sm <- sin(arg)
      out[ii, 1] <- rowSums(cm); out[ii, 2] <- rowSums(sm)
      if (with_y) { out[ii, 3] <- as.vector(cm %*% y); out[ii, 4] <- as.vector(sm %*% y) }
    }
    out / n
  }
  g <- sums(f_lo + (0:(nf - 1)) * df, TRUE)
  cc <- g[, 1]; s_ <- g[, 2]; yc <- g[, 3]; ys <- g[, 4]
  dd <- sums((0:(nf - 1)) * df); dc <- dd[, 1]; ds <- dd[, 2]
  pp <- sums(2 * f_lo + (0:(2 * nf - 2)) * df); pc <- pp[, 1]; ps <- pp[, 2]
  # 1-based vectors: frequency k (0-based) is element k + 1; dc/ds index m = |i - j| -> m + 1;
  # pc/ps index q = i + j -> q + 1.
  k0 <- 0:(nf - 1)
  A <- 0.5 * (dc[1] + pc[2 * k0 + 1]) - cc * cc
  Bc <- 0.5 * ps[2 * k0 + 1] - cc * s_
  D <- 0.5 * (dc[1] - pc[2 * k0 + 1]) - s_ * s_
  E <- matrix(-Inf, nf, nf)
  for (i in 0:(nf - 2)) {
    I <- i + 1
    a <- A[I]; b <- Bc[I]; d <- D[I]
    det_a <- a * d - b * b
    if (!(det_a > 1e-12)) next
    u0 <- (d * yc[I] - b * ys[I]) / det_a
    u1 <- (a * ys[I] - b * yc[I]) / det_a
    p1 <- yc[I] * u0 + ys[I] * u1
    j <- (i + 1):(nf - 1); J <- j + 1
    q <- i + j + 1; m <- j - i + 1
    b00 <- 0.5 * (dc[m] + pc[q]) - cc[I] * cc[J]
    b01 <- 0.5 * (ps[q] + ds[m]) - cc[I] * s_[J]
    b10 <- 0.5 * (ps[q] - ds[m]) - cc[J] * s_[I]
    b11 <- 0.5 * (dc[m] - pc[q]) - s_[I] * s_[J]
    w00 <- (d * b00 - b * b10) / det_a
    w01 <- (d * b01 - b * b11) / det_a
    w10 <- (a * b10 - b * b00) / det_a
    w11 <- (a * b11 - b * b01) / det_a
    s00 <- A[J] - (b00 * w00 + b10 * w10)
    s01 <- Bc[J] - (b00 * w01 + b10 * w11)
    s11 <- D[J] - (b01 * w01 + b11 * w11)
    det_s <- s00 * s11 - s01 * s01
    r0 <- yc[J] - (b00 * u0 + b10 * u1)
    r1 <- ys[J] - (b01 * u0 + b11 * u1)
    e <- p1 + (s11 * r0 * r0 - 2 * s01 * r0 * r1 + s00 * r1 * r1) / det_s
    ok <- !is.na(det_s) & det_s > 1e-12 & is.finite(e)
    E[I, J] <- ifelse(ok, e, -Inf)
  }
  # Distinct starts: the best pair, first in (i, j) order on ties (row-major, as in the JS
  # scan), then the box of .SCREEN_SUPPRESS steps around it is excluded.
  chosen <- list()
  work <- t(E)  # column-major which.max over t(E) = row-major over E
  while (length(chosen) < .SCREEN_STARTS) {
    flat <- which.max(work)
    if (!length(flat) || !(work[flat] > -Inf)) break
    bj <- (flat - 1) %% nf; bi <- (flat - 1) %/% nf
    chosen[[length(chosen) + 1]] <- c(bi, bj)
    r <- .SCREEN_SUPPRESS
    work[max(0, bj - r):min(nf - 1, bj + r) + 1, max(0, bi - r):min(nf - 1, bi + r) + 1] <- -Inf
  }
  cs <- function(i, j) {  # cov(cos_i, sin_j), 0-based
    dsv <- if (i >= j) ds[i - j + 1] else -ds[j - i + 1]
    0.5 * (ps[i + j + 1] - dsv) - cc[i + 1] * s_[j + 1]
  }
  set_explained <- function(idx) {
    kk <- length(idx)
    M <- matrix(0, 2 * kk, 2 * kk); v <- numeric(2 * kk)
    for (p_ in seq_len(kk)) {
      i <- idx[p_]
      v[2 * p_ - 1] <- yc[i + 1]; v[2 * p_] <- ys[i + 1]
      for (q_ in seq_len(kk)) {
        j <- idx[q_]; m <- abs(i - j) + 1
        M[2 * p_ - 1, 2 * q_ - 1] <- 0.5 * (dc[m] + pc[i + j + 1]) - cc[i + 1] * cc[j + 1]
        M[2 * p_ - 1, 2 * q_] <- cs(i, j)
        M[2 * p_, 2 * q_ - 1] <- cs(j, i)
        M[2 * p_, 2 * q_] <- 0.5 * (dc[m] - pc[i + j + 1]) - s_[i + 1] * s_[j + 1]
      }
    }
    sol <- tryCatch(.solve_linear_js(M, v), error = function(e) NULL)
    if (is.null(sol)) return(NULL)
    e <- sum(v * sol)
    if (is.finite(e)) e else NULL
  }
  tol <- min(.SCREEN_SUPPRESS * df, 0.5 / span) * (1 + 1e-9)
  seed_sets <- lapply(seeds, sort)
  out <- list()
  for (pair in chosen) {
    idx <- pair
    while (length(idx) < n_curves) {
      best_m <- -1; best_e <- -Inf
      for (mm in 0:(nf - 1)) {
        if (mm %in% idx) next
        e <- set_explained(c(idx, mm))
        if (!is.null(e) && e > best_e) { best_e <- e; best_m <- mm }
      }
      if (best_m < 0) break
      idx <- c(idx, best_m)
    }
    if (length(idx) < n_curves) next
    ws <- f_lo + idx * df
    srt <- sort(ws)
    rep_ <- any(vapply(seed_sets, function(sd) all(abs(sd - srt) <= tol), logical(1)))
    if (!rep_) out[[length(out) + 1]] <- ws
  }
  out
}

# Components of a start vector by amplitude, largest first (ties to the lower frequency).
# Mirrors cosinor.js orderByAmplitude.
.order_by_amplitude <- function(p0, n_curves) {
  comps <- lapply(seq_len(n_curves), function(i) p0[(3 * i - 2):(3 * i)])
  amp <- vapply(comps, function(cp) cp[1], numeric(1))
  fr <- vapply(comps, function(cp) cp[2], numeric(1))
  o <- order(-amp, fr)
  c(unlist(comps[o]), p0[3 * n_curves + 1])
}

# OLS amplitude/phase/offset at fixed frequencies: a cos + b sin = B cos(2 pi w t + o).
.cos_linear_init <- function(t, x, fs) {
  X <- matrix(1, nrow = length(t), ncol = 1)
  for (w in fs) X <- cbind(X, cos(2 * pi * w * t), sin(2 * pi * w * t))
  coef <- tryCatch(solve(crossprod(X), crossprod(X, x)), error = function(e) NULL)
  p0 <- c()
  for (j in seq_along(fs)) {
    if (is.null(coef)) { p0 <- c(p0, 0, fs[j], 0); next }
    a <- coef[2 * j]; b <- coef[2 * j + 1]
    p0 <- c(p0, sqrt(a^2 + b^2), fs[j], atan2(-b, a))
  }
  c(p0, if (is.null(coef)) mean(x) else coef[1])
}

# Bounded Gauss-Newton refinement with step halving; parameters on a bound whose step
# points outward are held fixed for that step.
.gn_polish <- function(p, t, x, lb, ub, iters = 100) {
  cost <- function(q) sum(.cos_resid(q, t, x)^2)
  cur <- cost(p)
  for (it in seq_len(iters)) {
    r <- .cos_resid(p, t, x); J <- .cos_jac(p, t)
    g <- as.vector(crossprod(J, r))
    free <- !((p <= lb & g > 0) | (p >= ub & g < 0))
    JtJ <- crossprod(J[, free, drop = FALSE])
    step <- tryCatch(solve(JtJ, g[free]), error = function(e) NULL)
    if (is.null(step)) break
    accepted <- FALSE; h <- 1
    for (k in 1:30) {
      q <- p; q[free] <- p[free] - h * step
      q <- pmin(ub, pmax(lb, q))
      cq <- cost(q)
      if (cq < cur) { accepted <- TRUE; break }
      h <- h / 2
    }
    if (!accepted) break
    rel <- (cur - cq) / (cur + 1e-10)
    p <- q; cur <- cq
    if (rel < 1e-15) break
  }
  p
}

# Multi-start free-period cosine fit from the same starts as the JS and Python: the
# periodogram-peak starts, then (n_curves >= 2, global_search TRUE) the global-search starts
# of .screen_starts. Each start is refined and polished; the lowest RSS wins, and a later
# start must beat it by .START_TIE_RTOL. Amplitude and phase are SOLVED for at each seed
# frequency: a phase-0 seed can be anti-correlated with the data, and an optimiser then
# shrinks the AMPLITUDE toward zero rather than rotating the phase (the Python port once
# returned amplitude 3.3 against a true 38 that way).
fit_cosine_curves <- function(t, x, n_curves = 1, min_period = NULL, max_period = NULL,
                              global_search = TRUE) {
  ok <- is.finite(t) & is.finite(x)
  t <- as.numeric(t)[ok]; x <- as.numeric(x)[ok]
  if (length(t) < 4 * n_curves) return(NULL)
  rng <- resolve_period_range(t, min_period, max_period)
  if (is.null(rng)) return(NULL)
  f_lo <- 1 / rng$maxPeriod; f_hi <- 1 / rng$minPeriod
  clampf <- function(w) min(f_hi, max(f_lo, w))

  cost <- function(p) 0.5 * sum(.cos_resid(p, t, x)^2)
  grad <- function(p) as.vector(crossprod(.cos_jac(p, t), .cos_resid(p, t, x)))

  peaks <- scan_periodogram(t, x, rng$minPeriod, rng$maxPeriod, max(.SCAN_PEAKS, n_curves))
  top <- if (length(peaks)) peaks else clampf(1 / 24)
  sets <- if (n_curves == 1) {
    lapply(top, function(w) w)
  } else {
    list(vapply(seq_len(n_curves), function(i)
           if (i <= length(top)) top[i] else clampf(top[1] * i), numeric(1)),
         vapply(seq_len(n_curves), function(i) clampf(top[1] * i), numeric(1)))
  }
  lb <- c(rep(c(-Inf, f_lo, -Inf), n_curves), -Inf)
  ub <- c(rep(c(Inf, f_hi, Inf), n_curves), Inf)
  p0s <- lapply(sets, function(fs) .cos_linear_init(t, x, fs))
  if (n_curves >= 2 && isTRUE(global_search)) {
    for (fs in .screen_starts(t, x, n_curves, rng$minPeriod, rng$maxPeriod, sets)) {
      p0s[[length(p0s) + 1]] <- .order_by_amplitude(.cos_linear_init(t, x, fs), n_curves)
    }
  }
  best <- NULL; best_p <- NULL; best_rss <- Inf
  for (p0 in p0s) {
    fit <- tryCatch(
      optim(p0, cost, grad, method = "L-BFGS-B", lower = lb, upper = ub,
            control = list(factr = 1, pgtol = 0, maxit = 5000)),
      error = function(e) NULL)
    if (is.null(fit)) next
    # L-BFGS-B stops ~1e-6 short of the least-squares optimum on this badly scaled problem
    # (the frequency gradient is ~t times the others); a bounded Gauss-Newton polish from
    # its answer reaches the optimum the JS (LM) and Python (TRF) find, to ~1e-9. Starts are
    # compared AFTER the polish, as the JS and Python compare converged fits.
    pp <- .gn_polish(fit$par, t, x, lb, ub)
    rss_p <- sum(.cos_resid(pp, t, x)^2)
    if (!is.finite(rss_p)) next
    if (is.null(best) || rss_p < best_rss * (1 - .START_TIE_RTOL)) {
      best <- fit; best_p <- pp; best_rss <- rss_p
    }
  }
  if (is.null(best)) return(NULL)
  p <- best_p
  # Canonical form: B >= 0, phase in (-pi, pi] (B cos(th) = -B cos(th + pi)).
  for (i in seq_len(n_curves)) {
    ib <- 3 * (i - 1) + 1
    if (p[ib] < 0) { p[ib] <- -p[ib]; p[ib + 2] <- p[ib + 2] + pi }
    ph <- p[ib + 2] %% (2 * pi)
    if (ph > pi) ph <- ph - 2 * pi
    p[ib + 2] <- ph
  }
  pred <- .cos_resid(p, t, x) + x
  rss <- sum((x - pred)^2)
  ss_tot <- sum((x - mean(x))^2)
  cosines <- lapply(seq_len(n_curves), function(i) {
    list(amplitude = p[3 * (i - 1) + 1],
         frequency = p[3 * (i - 1) + 2],
         phase = p[3 * (i - 1) + 3])
  })
  at_bound <- vapply(seq_len(n_curves), function(i) {
    w <- p[3 * (i - 1) + 2]
    if (abs(w - f_lo) <= .BOUND_RTOL * f_lo) "max"
    else if (abs(w - f_hi) <= .BOUND_RTOL * f_hi) "min" else NA_character_
  }, character(1))
  list(parameters = list(A = 0, cosines = cosines, O = p[length(p)]),
       fitted = pred, residuals = x - pred,
       rmse = sqrt(rss / length(t)),
       rSquared = if (ss_tot > 0) 1 - rss / ss_tot else 0,
       rss = rss,
       diagnostics = list(converged = best$convergence == 0, atBound = at_bound,
                          periodRange = c(rng$minPeriod, rng$maxPeriod)))
}

# ---------------------------------------------------------------------------
# Parity entry point
# ---------------------------------------------------------------------------

# ---------------------------------------------------------------------------
# Table processes
# ---------------------------------------------------------------------------
#
# Each takes (args, env) and returns TRUE if it wrote anything. `env` carries `cols` and
# `raw_data` so writes are visible to later analyses, mirroring the Python port where
# raw_data is a shared dict.

tp_threshold <- function(args, env) {
  x_in <- if (is.null(args$xIN)) -1 else args$xIN
  key <- as.character(x_in)
  if (x_in == -1 || is.null(env$cols[[key]])) return(FALSE)
  d <- unlist(col_data(env$cols[[key]], env$cols, env$raw_data), use.names = FALSE)
  th <- as.numeric(if (is.null(args$threshold)) 0 else args$threshold)
  comp <- if (is.null(args$comparison)) ">=" else args$comparison
  cmp <- switch(comp,
                ">"  = function(v) v > th,
                "<"  = function(v) v < th,
                "<=" = function(v) v <= th,
                function(v) v >= th)      # ">=" and any unknown value
  out <- vapply(d, function(v) {
    n <- suppressWarnings(as.numeric(v))
    if (length(n) != 1 || is.na(n)) NA_real_ else as.numeric(cmp(n))
  }, numeric(1), USE.NAMES = FALSE)
  set_col(env, env$cols, out_id(args, "binary"), out, type = "number")
  length(out) > 0
}

# The fit nodes' resid_<yId> column (residualSupport.js writeResidual / FitFunction's
# residualColumn; Python: _fit_residuals): the fitted model evaluated at EVERY input x (in the
# fit's hour frame), then observed - predicted, full input length, NaN wherever y or x is
# missing or the prediction is not finite. Only the valid x are handed to `evaluate`: the app
# evaluates the missing ones too, but discards them, and the periodic double logistic's tile
# range is taken over the valid x either way (stats.js min/max skip missing values).
.fit_residuals <- function(evaluate, x_full, y_full) {
  xl <- as.list(x_full); yl <- as.list(y_full)
  ok <- which(!vapply(xl, .js_invalid, logical(1)))
  pred <- rep(NaN, length(xl))
  if (length(ok)) {
    pred[ok] <- suppressWarnings(as.numeric(unlist(
      evaluate(vapply(xl[ok], .js_number, numeric(1))), use.names = FALSE)))
  }
  vapply(seq_along(yl), function(i) {
    if (i > length(xl) || .js_invalid(yl[[i]]) || .js_invalid(xl[[i]]) ||
        !is.finite(pred[i])) return(NaN)
    .js_number(yl[[i]]) - pred[i]
  }, numeric(1))
}

# TrendFit.svelte getCoefKeys / coefValueForKey: the coefficient ports of the chosen model.
.trend_coef_keys <- function(args) {
  model <- if (is.null(args$model)) "linear" else args$model
  if (identical(model, "linear")) return(c("coef_slope", "coef_intercept"))
  if (model %in% c("exponential", "logarithmic")) return(c("coef_a", "coef_b"))
  if (identical(model, "exponentialOffset")) return(c("coef_a", "coef_b", "coef_c"))
  if (identical(model, "polynomial")) {
    d <- args$polyDegree
    deg <- if (is.numeric(d) && length(d) == 1 && is.finite(d)) d else 2
    return(paste0("coef_c", 0:deg))
  }
  character(0)
}
.trend_coef_value <- function(key, model, parameters) {
  if (is.null(parameters)) return(NaN)
  v <- if (identical(model, "linear")) {
    if (key == "coef_slope") parameters$slope else parameters$intercept
  } else if (model %in% c("exponential", "logarithmic")) {
    if (key == "coef_a") parameters$a else parameters$b
  } else if (identical(model, "exponentialOffset")) {
    parameters[[substring(key, nchar("coef_") + 1)]]
  } else if (identical(model, "polynomial")) {
    i <- as.integer(substring(key, nchar("coef_c") + 1)) + 1
    if (i <= length(parameters$coeffs)) parameters$coeffs[[i]] else NULL
  } else NULL
  if (is.null(v)) NaN else as.numeric(v)
}
# TrendFit.svelte writeTrendMetricOutputs: r2, rmse and the model's coefficients, one value
# per y input in yIN order, NaN for a y with no fit.
.write_trend_metrics <- function(args, env, y_ins, fits) {
  model <- if (is.null(args$model)) "linear" else args$model
  pick <- function(f) vapply(y_ins, function(y) {
    r <- fits[[as.character(y)]]
    v <- if (is.null(r)) NULL else f(r)
    if (is.null(v)) NaN else as.numeric(v)
  }, numeric(1))
  set_col(env, env$cols, out_id(args, "r2"), pick(function(r) r$rSquared), type = "number")
  set_col(env, env$cols, out_id(args, "rmse"), pick(function(r) r$rmse), type = "number")
  for (k in .trend_coef_keys(args))
    set_col(env, env$cols, out_id(args, k),
            vapply(y_ins, function(y) .trend_coef_value(k, model,
                                                        fits[[as.character(y)]]$parameters),
                   numeric(1)), type = "number")
}

# Port of TrendFit.svelte trendfit (see the Python port). Each y is fitted on its own valid
# (x, y) pairs; every curve is evaluated on ONE x shared by all series (TrendFit.svelte
# curveX): the output x when set, else the rows where x is valid (a curve at its own series'
# valid rows made a y with gaps shorter than the x output, 2026-11-09). The curve then goes
# through the node's preProcesses. The x, the curves, the residuals and the metric ports are
# written only with the x output wired. When every y is refused (fitDomain.js) the app CLEARS
# the outputs (x, curves and residuals empty, every metric NaN), and so does this port.
tp_trendfit <- function(args, env) {
  x_in <- if (is.null(args$xIN)) -1 else args$xIN
  y_ins <- id_list(args$yIN)
  if (x_in == -1 || is.null(env$cols[[as.character(x_in)]]) || !length(y_ins)) return(FALSE)
  model <- if (is.null(args$model)) "linear" else args$model
  deg <- as.integer(if (is.null(args$polyDegree)) 2 else args$polyDegree)
  x_col <- env$cols[[as.character(x_in)]]
  t <- t_for_col(x_col, env$cols, env$raw_data)
  # Output grid in the fit's hour frame, origin = the input's minimum time (STAT-19).
  # Column or sequence output x (resolve_output_x, outputXSequence.js).
  frm <- resolve_output_x(x_col, args, env$cols, env$raw_data)
  output_x <- frm$out
  curve_x <- if (!is.null(output_x)) output_x else
    vapply(Filter(function(v) !.js_invalid(v), as.list(t)), .js_number, numeric(1))
  results <- list(); any_valid <- FALSE; any_refused <- FALSE
  for (y_id in y_ins) {
    yk <- as.character(y_id)
    if (is.null(env$cols[[yk]])) next
    y <- col_data(env$cols[[yk]], env$cols, env$raw_data)
    pr <- .pgram_pairs(t, y)
    if (!length(pr$t)) next
    tt <- pr$t; yv <- pr$y
    refused <- (identical(model, "logarithmic") && any(tt <= 0)) ||
               (identical(model, "exponential") && any(yv <= 0)) ||
               (identical(model, "polynomial") && length(tt) <= deg) ||
               (identical(model, "exponentialOffset") && length(tt) < 4) ||
               (length(tt) >= 2 && all(tt == tt[1]))
    if (refused) { any_refused <- TRUE; next }
    res <- fit_trend(tt, yv, model, deg)
    if (is.null(res)) next
    results[[yk]] <- list(
      fit = res, x = curve_x,
      y_out = evaluate_trend_at_points(res$parameters, model, curve_x),
      y = y)
    if (length(res$fitted)) any_valid <- TRUE
  }
  for (yk in names(results))
    results[[yk]]$y_out <- apply_output_pre_processes(results[[yk]]$y_out, args, env)
  fits <- lapply(results, function(r) r$fit)
  x_out <- out_id(args, "trendx")
  if (any_valid && x_out != -1) {
    xs <- results[[.js_first_key(names(results))]]$x
    if (!is.null(frm$origin)) set_col(env, env$cols, x_out, frm$origin + xs * 3600000,
                                      type = "time")
    else set_col(env, env$cols, x_out, xs, type = "number")
    for (y_id in y_ins) {
      r <- results[[as.character(y_id)]]
      if (is.null(r)) next
      y_out <- out_id(args, paste0("trendy_", y_id))
      if (y_out == -1) y_out <- out_id(args, "trendy")
      set_col(env, env$cols, y_out, r$y_out, type = "number")
      # Residuals: the trend evaluated at every input x.
      rid <- out_id(args, paste0("resid_", y_id))
      if (rid != -1) {
        prm <- r$fit$parameters
        set_col(env, env$cols, rid,
                .fit_residuals(function(p) evaluate_trend_at_points(prm, model, p), t, r$y),
                type = "number")
      }
    }
    .write_trend_metrics(args, env, y_ins, fits)
  }
  if (!any_valid && any_refused) {
    # A refused fit must not leave a previous model's numbers in the ports: the app blanks
    # them (metrics NaN, x / curves / residuals empty) and says why.
    .write_trend_metrics(args, env, y_ins, list())
    set_col(env, env$cols, x_out, numeric(0), type = "number")
    for (y_id in y_ins) {
      set_col(env, env$cols, out_id(args, paste0("trendy_", y_id)), numeric(0), type = "number")
      set_col(env, env$cols, out_id(args, paste0("resid_", y_id)), numeric(0), type = "number")
    }
  }
  any_valid
}

# Port of SmoothedData.svelte smootheddata, matching the Python port: per y, rows kept by the
# house rule on x and y, converted with Number(), fewer than 3 skipped, stably sorted by x.
# The x output is ONE grid shared by every series (SmoothedData.svelte gridRows): the rows
# where x is valid, stably sorted by x (a time input written back as epoch ms from the first
# time). Each smoothed curve and its residual (raw - smoothed) are placed on it, NA on the
# rows its y is missing.
tp_smootheddata <- function(args, env) {
  x_in <- if (is.null(args$xIN)) -1 else args$xIN
  y_ins <- id_list(args$yIN)
  if (x_in == -1 || is.null(env$cols[[as.character(x_in)]]) || !length(y_ins)) return(FALSE)
  x_col <- env$cols[[as.character(x_in)]]
  is_time <- identical(x_col$type, "time")
  x_data <- if (is_time) col_hours(x_col, env$cols, env$raw_data)
            else col_data(x_col, env$cols, env$raw_data)
  origin_ms <- if (is_time) {
    o <- time_origin_ms(x_col, env$cols, env$raw_data)
    if (is.null(o)) NA_real_ else o
  } else NA_real_
  # The shared grid: row indices where x is valid, stably sorted by x.
  xl <- as.list(x_data)
  grid_rows <- which(vapply(xl, function(v) !.js_invalid(v), logical(1)))
  grid_x <- vapply(xl[grid_rows], .js_number, numeric(1))
  go <- order(grid_x, method = "radix")
  grid_rows <- grid_rows[go]
  x_out <- grid_x[go]
  on_grid <- function(rows, values) {
    out <- rep(NA_real_, length(grid_rows))
    out[match(rows, grid_rows)] <- values
    out
  }
  y_res <- list(); raw_by <- list(); any_valid <- FALSE
  for (y_id in y_ins) {
    yk <- as.character(y_id)
    if (is.null(env$cols[[yk]])) next
    y_data <- col_data(env$cols[[yk]], env$cols, env$raw_data)
    yl <- as.list(y_data)
    n <- min(length(xl), length(yl))
    keep <- which(vapply(seq_len(n), function(i)
      !.js_invalid(xl[[i]]) && !.js_invalid(yl[[i]]), logical(1)))
    if (length(keep) < 3) next
    xs <- vapply(xl[keep], .js_number, numeric(1))
    ys <- vapply(yl[keep], .js_number, numeric(1))
    o <- order(xs, method = "radix")
    xs <- xs[o]; ys <- ys[o]; rows <- keep[o]
    sy <- tryCatch(smooth_arrays(xs, ys, args$smootherType, args)$y, error = function(e) NULL)
    if (is.null(sy)) next
    y_res[[yk]] <- on_grid(rows, sy); raw_by[[yk]] <- on_grid(rows, ys)
    any_valid <- TRUE
  }
  for (pp in args$preProcesses) {
    nm <- pp$processName
    if (is.null(nm) || !nzchar(nm)) next  # the app skips an empty slot too
    for (yk in names(y_res)) {
      y_res[[yk]] <- run_column_process(tolower(gsub(" ", "", nm)), y_res[[yk]],
                                        if (is.null(pp$processArgs)) list() else pp$processArgs,
                                        env$cols, env$raw_data)
    }
  }
  xo <- out_id(args, "smoothedx")
  if (any_valid && xo != -1) {
    if (is_time && is.finite(origin_ms)) {
      set_col(env, env$cols, xo, origin_ms + x_out * 3600000, type = "time")
    } else {
      set_col(env, env$cols, xo, x_out, type = "number")
    }
    for (yk in names(y_res)) {
      set_col(env, env$cols, out_id(args, paste0("smoothedy_", yk)), y_res[[yk]],
              type = "number")
      rid <- out_id(args, paste0("resid_", yk))
      if (rid != -1) {
        p <- y_res[[yk]]
        r <- ifelse(is.finite(p) & is.finite(raw_by[[yk]]), raw_by[[yk]] - p, NaN)
        set_col(env, env$cols, rid, r, type = "number")
      }
    }
  }
  any_valid
}

tp_describedata <- function(args, env) {
  y_ins <- id_list(args$yIN)
  if (!length(y_ins)) return(FALSE)
  keys <- c("n", "mean", "median", "sd", "sem", "ciLow", "ciHigh", "min", "max", "range",
            "q1", "q3", "iqr", "skewness", "kurtosis")
  rows <- setNames(vector("list", length(keys) + 1), c("variable", keys))
  for (k in names(rows)) rows[[k]] <- c()
  for (y_id in y_ins) {
    yk <- as.character(y_id)
    if (is.null(env$cols[[yk]])) next
    st <- describe_stats(col_data(env$cols[[yk]], env$cols, env$raw_data))
    rows$variable <- c(rows$variable, input_label(args, env, y_id))
    for (k in keys) rows[[k]] <- c(rows[[k]], st[[k]])
  }
  .write_result_rows(args, env, rows)
}

tp_normalitytest <- function(args, env) {
  y_ins <- id_list(args$yIN)
  if (!length(y_ins)) return(FALSE)
  method <- if (is.null(args$method)) "shapiro" else args$method
  alpha <- as.numeric(if (is.null(args$alpha)) 0.05 else args$alpha)
  fn <- switch(method, dagostino = d_agostino, jarquebera = jarque_bera, shapiro_wilk)
  rows <- list(variable = c(), statistic = c(), pvalue = c(), n = c(), normal = c())
  for (y_id in y_ins) {
    yk <- as.character(y_id)
    if (is.null(env$cols[[yk]])) next
    res <- fn(col_data(env$cols[[yk]], env$cols, env$raw_data))
    rows$variable <- c(rows$variable, input_label(args, env, y_id))
    rows$statistic <- c(rows$statistic, res$statistic)
    rows$pvalue <- c(rows$pvalue, res$pvalue)
    rows$n <- c(rows$n, res$n)
    # A NaN p (the test could not run) is NOT evidence of normality, so it stays NA
    # rather than collapsing to 0/1.
    rows$normal <- c(rows$normal,
                     if (is.na(res$pvalue)) NA_real_ else as.numeric(res$pvalue > alpha))
  }
  .write_result_rows(args, env, rows)
}

# Write a result TABLE: `rows` is a named list of equal-length vectors, one column each.
.write_result_rows <- function(args, env, rows) {
  wrote <- FALSE
  for (k in names(rows)) {
    oid <- out_id(args, k)
    if (oid == -1) next
    v <- rows[[k]]
    set_col(env, env$cols, oid, v,
            type = if (is.character(v)) "category" else "number")
    wrote <- TRUE
  }
  wrote
}

# ---------------------------------------------------------------------------
# Column processes
# ---------------------------------------------------------------------------
#
# Ported before most analyses on purpose: a column carrying ANY transform hits the strict
# dispatcher, so without these the R runtime refuses most real sessions regardless of how
# many analyses it implements.

# Add.svelte / Multiply.svelte: missing in (house rule) -> NA out; numeric text is its value.
# value = Number(args.value), so an absent value is NaN, as in the JS.
cp_add <- function(x, args, cols, raw_data) {
  v <- if (is.null(args$value)) NaN else .js_number(args$value)
  vapply(as.list(x), function(xi) if (.js_invalid(xi)) NA_real_ else .js_number(xi) + v,
         numeric(1), USE.NAMES = FALSE)
}

cp_multiply <- function(x, args, cols, raw_data) {
  v <- if (is.null(args$value)) NaN else .js_number(args$value)
  vapply(as.list(x), function(xi) if (.js_invalid(xi)) NA_real_ else .js_number(xi) * v,
         numeric(1), USE.NAMES = FALSE)
}

# "Substitute", not "subtract" — the JS registry key `Sub` is find-and-replace. Guessing
# subtraction here would silently corrupt every column that used it.
# Sub.svelte asNumber / subMatches (matching the Python port): a missing cell (NULL or NA)
# matches only a missing find; numeric compare when both sides are numbers or non-blank
# numeric strings; otherwise String() equality (TRUE does not match 1, "" does not match 0).
.sub_as_number <- function(v) {
  if (is.logical(v)) return(NULL)
  if (is.numeric(v)) return(as.numeric(v))
  if (is.character(v) && nzchar(.js_trim(v)) && !is.nan(.js_number(v))) return(.js_number(v))
  NULL
}
sub_matches <- function(v, find) {
  miss <- function(z) is.null(z) || length(z) != 1 || (is.atomic(z) && is.na(z) && !is.nan(z))
  if (miss(find)) return(miss(v))
  if (miss(v)) return(FALSE)
  a <- .sub_as_number(v); b <- .sub_as_number(find)
  if (!is.null(a) && !is.null(b)) return(isTRUE(a == b))
  str <- function(z) if (is.logical(z)) (if (z) "true" else "false") else js_string(z)
  identical(str(v), str(find))
}
cp_substitute <- function(x, args, cols, raw_data) {
  find <- args$find; replace <- args$replace
  out <- lapply(as.list(x), function(xi) if (sub_matches(xi, find)) replace else xi)
  if (all(vapply(out, function(v) is.null(v) || (length(v) == 1 && (is.numeric(v) ||
      (is.logical(v) && is.na(v)))), logical(1))))
    vapply(out, function(v) if (is.null(v)) NA_real_ else as.numeric(v), numeric(1))
  else out
}

# Normalize.svelte, key 'normalize' (matching the Python port): present values by the house rule; missing
# cells stay missing, also in the degenerate cases (zero SD/range/MAD/magnitude: every present
# value 0, or customMin for min-max). Type from normalizationType (default z-score).
cp_normalize <- function(x, args, cols, raw_data) {
  typ <- if (!is.null(args$normalizationType) && nzchar(args$normalizationType))
    args$normalizationType else if (!is.null(args$method)) args$method else "z-score"
  # JS numArg: the default only when absent, blank or not finite; a 0 is kept (STAT-21)
  num_or <- function(v, d) {
    n <- if (is.null(v) || identical(v, "")) NaN else .js_number(v)
    if (is.finite(n)) n else d
  }
  cmin <- num_or(args$customMin, 0); cmax <- num_or(args$customMax, 1)
  xl <- as.list(x)
  ok <- !vapply(xl, .js_invalid, logical(1))
  arr <- vapply(xl, function(v) if (.js_invalid(v)) NA_real_ else .js_number(v), numeric(1))
  if (!any(ok)) return(arr)
  sub <- arr[ok]
  med <- function(a) { a <- sort(a); n <- length(a)
    if (n %% 2 == 0) (a[n / 2] + a[n / 2 + 1]) / 2 else a[(n + 1) / 2] }
  out_sub <- switch(typ,
    "z-score" = {
      m <- mean(sub); s <- sqrt(sum((sub - m)^2) / length(sub))
      if (s == 0) rep(0, length(sub)) else (sub - m) / s
    },
    "min-max" = {
      lo <- min(sub); rng <- max(sub) - lo
      if (rng == 0) rep(cmin, length(sub)) else ((sub - lo) / rng) * (cmax - cmin) + cmin
    },
    "robust" = {
      md <- med(sub); mad <- med(abs(sub - md))
      if (mad == 0) rep(0, length(sub)) else (sub - md) / mad
    },
    "unit-vector" = {
      nrm <- sqrt(sum(sub * sub))
      if (nrm == 0) rep(0, length(sub)) else sub / nrm
    },
    sub)
  arr[ok] <- out_sub
  arr
}

cp_removetrend <- function(x, args, cols, raw_data) {
  x_col_id <- if (is.null(args$xColId)) -1 else args$xColId
  x_col <- if (x_col_id != -1) cols[[as.character(x_col_id)]] else NULL
  # No x column: the row number, counted from the column's first value (RemoveTrend.svelte
  # trendPairs): blank cells before it are not rows of the record.
  first <- Position(function(v) !.js_invalid(v), as.list(x), nomatch = 1)
  t <- if (!is.null(x_col)) t_for_col(x_col, cols, raw_data) else seq_along(x) - first
  xl <- as.list(x); tl <- as.list(t)
  n <- min(length(xl), length(tl))
  # The house rule on BOTH sides (validPairs), then Number().
  ok <- vapply(seq_along(xl), function(i)
    i <= n && !.js_invalid(tl[[i]]) && !.js_invalid(xl[[i]]), logical(1))
  y <- vapply(xl, function(v) if (.js_invalid(v)) NA_real_ else .js_number(v), numeric(1))
  t <- vapply(seq_along(xl), function(i)
    if (i <= n && !.js_invalid(tl[[i]])) .js_number(tl[[i]]) else NA_real_, numeric(1))
  if (sum(ok) < 2) return(y)
  model <- if (is.null(args$model)) "linear" else args$model
  deg <- as.integer(if (is.null(args$polyDegree)) 2 else args$polyDegree)
  tt <- t[ok]; yy <- y[ok]
  # Refuse-and-pass-through (mirrors utils/fitDomain.js checkTrendFitDomain +
  # shouldRefuse in RemoveTrend.svelte): a fit outside its model's domain must
  # not silently emit an all-NaN column, so the input passes through unchanged.
  refused <- (identical(model, "logarithmic") && any(tt <= 0)) ||
             (identical(model, "exponential") && any(yy <= 0)) ||
             (identical(model, "polynomial") && length(tt) <= deg) ||
             (identical(model, "exponentialOffset") && length(tt) < 4) ||
             (length(tt) >= 2 && all(tt == tt[1]))
  if (refused) return(y)
  fit <- fit_trend(tt, yy, model, deg)
  if (is.null(fit)) return(y)
  det <- yy - fit$fitted
  ws <- args$windowSize
  if (isTRUE(args$slidingWindow) && is.numeric(ws) && length(ws) == 1 && is.finite(ws) &&
      ws > 1) {
    # RemoveTrend.svelte slidingStandardisation: one-pass sqrt(E[x^2] - mean^2), and a zero
    # or NaN spread becomes 1.
    # Exactly ws samples: floor((w - 1) / 2) before, floor(w / 2) after (movingWindowSides).
    w_int <- floor(ws); before <- floor((w_int - 1) / 2); after <- floor(w_int / 2)
    nd <- length(det)
    det <- vapply(seq_len(nd), function(i) {
      w <- det[max(1, i - before):min(nd, i + after)]
      m <- mean(w)
      v <- sum(w * w) / length(w) - m * m
      sd <- if (is.finite(v) && v > 0) sqrt(v) else 0
      (det[i] - m) / (if (sd == 0) 1 else sd)
    }, numeric(1))
  }
  # A row the fit did not see (a blank x or a blank y) is blank in the output, never its raw
  # value mixed into a detrended column (RemoveTrend.svelte, 2026-11-21).
  out <- rep(NA_real_, length(y))
  out[ok] <- det
  out
}

# ---------------------------------------------------------------------------
# Binning
# ---------------------------------------------------------------------------

# The app's per-bin aggregates (binData's aggFunctions) over ys[start + 1 .. end] of the
# x-sorted values (start/end are the app's 0-based half-open indices). An unknown name is
# the mean, as in the app.
bin_agg <- function(agg_func, ys, start, end) {
  k <- end - start
  if (identical(agg_func, "count")) return(k)
  sl <- if (k > 0) ys[(start + 1):end] else numeric(0)
  if (agg_func %in% c("min", "max")) {
    if (!k) return(NA_real_)  # the app's null for an empty bin
    return(if (identical(agg_func, "min")) min(sl) else max(sl))
  }
  if (identical(agg_func, "median")) {
    if (!k) return(NA_real_)
    sl <- sort(sl); mid <- k %/% 2
    return(if (k %% 2 == 0) (sl[mid] + sl[mid + 1]) / 2 else sl[mid + 1])
  }
  if (identical(agg_func, "stddev")) {
    if (k < 2) return(NA_real_)  # sample SD undefined below two points, as sd() gives NA
    m <- bin_agg("mean", ys, start, end)
    ss <- 0
    for (v in sl) ss <- ss + (v - m) * (v - m)
    return(sqrt(ss / (k - 1)))  # SAMPLE standard deviation, as the app
  }
  if (!k) return(NA_real_)
  tot <- 0
  for (v in sl) tot <- tot + v  # a plain left-to-right sum, as the app's loop
  tot / k
}

# Port of plotbits/helpers/wrangleData.js::binData, both modes; returns list(bins, bin_ends,
# y_out, dropped_count) like the app's {bins, binEnds, y_out, droppedCount}.
#
# Pairs with a missing or non-finite x or y are dropped, as the app now does (it used to
# filter with the global isFinite, which reads a null as 0 and binned it; never copied here;
# fixtures tp-binneddata-missing-*), then sorted by x (stable, as the app). Membership uses the app's 1e-10 edge tolerance: a value within 1e-10 BELOW an
# edge belongs to the next bin.
#
# Uniform mode (cuts NULL or fewer than two edges): bins [start, start + bin_size) at
# start = bin_start + i * step (step = step_size when positive, else bin_size). The loop
# pushes a bin and THEN checks the end condition, so there is always one bin at or past the
# last datum, matching the app rather than the more obvious pre-check.
#
# Cuts mode (`cuts`, strictly ascending; the caller sorts and dedupes): one bin per pair of
# consecutive edges, each [a, b) except the LAST, which is [a, b]. Values outside the edges
# are dropped. Cuts that are not strictly ascending give no bins, as in the app.
bin_data <- function(x_values, y_values, bin_size, bin_start = 0, step_size = NULL,
                     agg_func = "mean", cuts = NULL) {
  empty <- list(bins = numeric(0), bin_ends = numeric(0), y_out = numeric(0),
                dropped_count = 0)
  use_cuts <- !is.null(cuts) && length(cuts) >= 2
  xa <- suppressWarnings(as.numeric(unlist(x_values, use.names = FALSE)))
  if (!length(xa)) return(empty)
  if (use_cuts) {
    if (any(!(diff(cuts) > 0))) return(empty)
  } else {
    step <- if (!is.null(step_size) && isTRUE(step_size > 0)) step_size else bin_size
    if (is.null(step) || !isTRUE(step > 0) || !is.finite(step)) return(empty)
  }
  ya <- suppressWarnings(as.numeric(unlist(y_values, use.names = FALSE)))
  length(ya) <- length(xa)
  ok <- is.finite(xa) & is.finite(ya)
  xa <- xa[ok]; ya <- ya[ok]
  n <- length(xa)
  if (!n) return(empty)
  o <- order(xa, method = "radix")  # stable
  xs <- xa[o]; ys <- ya[o]
  eps <- 1e-10

  if (use_cuts) {
    num_bins <- length(cuts) - 1
    y_out <- numeric(num_bins)
    dropped <- 0
    pointer <- 0  # 0-based count of consumed points, as the app's index
    while (pointer < n && xs[pointer + 1] < cuts[1] - eps) {
      pointer <- pointer + 1; dropped <- dropped + 1
    }
    for (i in seq_len(num_bins)) {
      s0 <- pointer; e0 <- s0
      if (i == num_bins) {
        while (e0 < n && xs[e0 + 1] <= cuts[i + 1] + eps) e0 <- e0 + 1
      } else {
        while (e0 < n && xs[e0 + 1] < cuts[i + 1] - eps) e0 <- e0 + 1
      }
      y_out[i] <- bin_agg(agg_func, ys, s0, e0)
      pointer <- e0
    }
    dropped <- dropped + n - pointer
    return(list(bins = cuts[-length(cuts)], bin_ends = cuts[-1], y_out = y_out,
                dropped_count = dropped))
  }

  bins <- c(); bin_ends <- c(); y_out <- c()
  dropped <- 0; current <- bin_start; bin_index <- 0; pointer <- 0
  while (pointer < n && xs[pointer + 1] < current - eps) {
    pointer <- pointer + 1; dropped <- dropped + 1
  }
  repeat {
    b_end <- current + bin_size
    bins <- c(bins, current); bin_ends <- c(bin_ends, b_end)
    while (pointer < n && xs[pointer + 1] < current - eps) pointer <- pointer + 1
    s0 <- pointer; e0 <- s0
    while (e0 < n && xs[e0 + 1] < b_end - eps) e0 <- e0 + 1
    y_out <- c(y_out, bin_agg(agg_func, ys, s0, e0))
    if (current >= xs[n]) break
    bin_index <- bin_index + 1
    # From bin_start each time, not by accumulation, so the edges do not drift.
    current <- bin_start + bin_index * step
  }
  list(bins = bins, bin_ends = bin_ends, y_out = y_out, dropped_count = dropped)
}

# BinnedData's cuts at the node boundary: the finite edges, deduplicated and sorted.
binned_cuts <- function(raw) {
  v <- suppressWarnings(as.numeric(unlist(raw, use.names = FALSE)))
  sort(unique(v[is.finite(v)]))
}

# Port of BinnedData.svelte `binneddata(args)`: uniform bins (binSize / binStart /
# effectiveStep) or custom edges (binMode "cuts"). Returns the node's validity; like the app
# it writes NOTHING when invalid.
tp_binneddata <- function(args, env) {
  x_in <- if (is.null(args$xIN)) -1 else args$xIN
  y_ins <- id_list(args$yIN)
  if (x_in == -1 || is.null(env$cols[[as.character(x_in)]]) || !length(y_ins)) return(FALSE)
  bin_mode <- if (identical(args$binMode, "cuts")) "cuts" else "uniform"
  bin_size <- if (is.null(args$binSize)) 1 else suppressWarnings(as.numeric(args$binSize))
  bin_start <- if (is.null(args$binStart)) 0 else suppressWarnings(as.numeric(args$binStart))
  # As the app's effectiveStep(args): stepSize (saved with a 0.25 default) is the step only
  # when diffStep is ticked and it is a usable positive number, otherwise binSize.
  step_arg <- if (is.null(args$stepSize)) NA_real_
              else suppressWarnings(as.numeric(args$stepSize))
  step <- if (isTRUE(args$diffStep) && isTRUE(step_arg > 0)) step_arg else bin_size
  agg <- if (is.null(args$aggFunction)) "mean" else args$aggFunction
  cuts <- binned_cuts(args$cuts)
  x_col <- env$cols[[as.character(x_in)]]
  if (identical(bin_mode, "cuts")) {
    # The app refuses custom edges on a time x and needs at least two distinct edges.
    if (identical(x_col$type, "time") || length(cuts) < 2) return(FALSE)
  } else if (!length(bin_size) || !length(bin_start) || !isTRUE(bin_size > 0)) {
    return(FALSE)
  }
  if (identical(bin_mode, "uniform") && identical(x_col$type, "time")) {
    # BinnedData.svelte dstNote: daylight saving inside the record moves the bin edges against
    # the local clock (bins stay elapsed time); the app says so on the node.
    xt <- suppressWarnings(as.numeric(unlist(col_data(x_col, env$cols, env$raw_data),
                                             use.names = FALSE)))
    xt <- xt[is.finite(xt)]
    if (length(xt)) {
      clock <- column_clock(x_col, env$cols, env$raw_data)
      node_warning("Bin Data", bin_dst_note(clock, clock_dst_changes(clock, min(xt), max(xt)),
                                            min(xt) + bin_start * 3600000, step, bin_size))
    }
  }
  x_data <- t_for_col(x_col, env$cols, env$raw_data)
  cuts_arg <- if (identical(bin_mode, "cuts")) cuts else NULL
  bins_x <- NULL; y_results <- list()
  for (y_id in y_ins) {
    yk <- as.character(y_id)
    if (is.null(env$cols[[yk]])) next
    b <- bin_data(x_data, col_data(env$cols[[yk]], env$cols, env$raw_data),
                  bin_size, bin_start, step, agg, cuts_arg)
    if (length(b$bins)) {
      # The shared x is the LONGEST y's bins (each y's uniform bins are a prefix of it).
      if (is.null(bins_x) || length(b$bins) > length(bins_x)) bins_x <- b$bins
      y_results[[yk]] <- b$y_out
    }
  }
  if (is.null(bins_x)) return(FALSE)
  for (yk in names(y_results)) {  # pad to the shared x with NaN (an empty bin)
    n_pad <- length(bins_x) - length(y_results[[yk]])
    if (n_pad > 0) y_results[[yk]] <- c(y_results[[yk]], rep(NaN, n_pad))
  }
  # preProcesses on each padded binned y (BinnedData.svelte, before writing); the bins (x)
  # are not processed.
  for (yk in names(y_results))
    y_results[[yk]] <- apply_output_pre_processes(y_results[[yk]], args, env)
  x_out <- out_id(args, "binnedx")
  if (x_out == -1) return(TRUE)  # valid, but the app writes nothing without an x output
  # As BinnedData.svelte writes it: the x output is each bin's CENTRE, start + width / 2, for
  # both x types (core/binColumn.js). A time input gives a time column of epoch ms holding
  # the centres (origin + (start + binSize / 2) hours, origin = the input's earliest sample,
  # the baseline hoursSinceStart used), marked bin_anchor "centre"; anything else gives a
  # 'bin' column, which stores the starts and whose col_data adds half the bin width.
  # Uniform bins carry bin_width = binSize; cut bins carry the edge list (cuts_list) and the
  # app's null binWidth, and read as the midpoint of each pair of edges.
  key <- as.character(x_out)
  if (identical(x_col$type, "time")) {
    xs <- suppressWarnings(as.numeric(unlist(col_data(x_col, env$cols, env$raw_data),
                                             use.names = FALSE)))
    origin <- if (any(is.finite(xs)))
      min(xs[is.finite(xs)]) - time_bin_lead_hours(x_col, env$cols) * 3600000 else 0
    set_col(env, env$cols, x_out, origin + (bins_x + bin_size / 2) * 3600000, type = "time")
    if (!is.null(env$cols[[key]])) {
      env$cols[[key]]["time_format"] <- list(NULL)
      env$cols[[key]]$bin_anchor <- BIN_ANCHOR_CENTRE
    }
  } else {
    set_col(env, env$cols, x_out, bins_x, type = "bin")
    if (!is.null(env$cols[[key]])) env$cols[[key]]["bin_anchor"] <- list(NULL)
  }
  if (!is.null(env$cols[[key]])) {
    if (identical(bin_mode, "cuts")) {
      env$cols[[key]]["bin_width"] <- list(NULL)
      env$cols[[key]]$cuts_list <- cuts
    } else {
      env$cols[[key]]$bin_width <- bin_size
      env$cols[[key]]["cuts_list"] <- list(NULL)
    }
  }
  for (yk in names(y_results)) {
    y_out <- out_id(args, paste0("binnedy_", yk))
    if (y_out == -1) y_out <- out_id(args, "binnedy")
    set_col(env, env$cols, y_out, y_results[[yk]], type = "number")
  }
  TRUE
}

# ---------------------------------------------------------------------------
# Cosinor (Halberg fixed-period)
# ---------------------------------------------------------------------------

# Fixed-period cosinor is LINEAR in its parameters: regress on cos/sin of each harmonic and
# solve by least squares. No optimiser, and no risk of landing in a different basin from the
# other ports — unlike the free-period fit, which is why that one needed the analytic
# Jacobian treatment.
# FIT-7, cosinor.js acrophaseCIDetermined: an acrophase CI only when the zero-amplitude test
# (the model's and the harmonic's own) is significant and 2 * t * SE is narrower than the
# harmonic's period. Bingham, Arbogast, Guillaume, Lee and Halberg (1982), Chronobiologia
# 9:397-439; Cornelissen (2014), Theor Biol Med Model 11:16.
acrophase_ci_determined <- function(p_overall, p_harmonic, alpha, tcrit, se, period) {
  if (!isTRUE(p_overall < alpha) || !isTRUE(p_harmonic < alpha)) return(FALSE)
  isTRUE(2 * tcrit * se < period)
}

fit_cosinor_fixed <- function(t, y, period = 24, n_harmonics = 1, alpha = 0.05) {
  t <- suppressWarnings(as.numeric(unlist(t, use.names = FALSE)))
  y <- suppressWarnings(as.numeric(unlist(y, use.names = FALSE)))
  ok <- is.finite(t) & is.finite(y)
  t <- t[ok]; y <- y[ok]
  n <- length(t)
  if (n < 2 * n_harmonics + 2) return(NULL)
  omega <- 2 * pi / period
  X <- matrix(1, nrow = n, ncol = 1)
  for (k in seq_len(n_harmonics)) X <- cbind(X, cos(k * omega * t), sin(k * omega * t))
  beta <- tryCatch(qr.solve(X, y), error = function(e) NULL)
  if (is.null(beta)) return(NULL)
  fitted <- as.vector(X %*% beta)
  resid <- y - fitted
  p <- ncol(X)
  df_resid <- n - p
  if (df_resid <= 0) return(NULL)
  rss <- sum(resid^2)
  mse <- rss / df_resid
  # sqrt(MSE), i.e. over the residual DF — matching cosinor.js. Dividing by n instead gives
  # a ~0.9% low RMSE on a 168-point window, which went unnoticed in the Python port until a
  # fixture finally compared rmse.
  rmse <- sqrt(mse)
  # sqrt(SSres / n): the RMSE every other fit reports (the `rmse_n` port; cosinor.js RMSE_n).
  rmse_n <- sqrt(rss / n)
  ss_tot <- sum((y - mean(y))^2)
  r2 <- if (ss_tot > 0) 1 - rss / ss_tot else 0
  cov <- tryCatch(mse * solve(crossprod(X)), error = function(e) matrix(0, p, p))
  M <- beta[1]
  se_m <- sqrt(max(cov[1, 1], 0))
  tcrit <- qt(1 - alpha / 2, df_resid)
  df1 <- p - 1
  f_stat <- if (rss > 0) ((ss_tot - rss) / df1) / (rss / df_resid) else Inf
  # Upper tail at max(0, F): a rounding-negative F gives p = 1 (cosinor.js pUpperFromF).
  pf_val <- if (is.finite(f_stat)) pf(max(0, f_stat), df1, df_resid, lower.tail = FALSE)
            else if (identical(f_stat, Inf)) 0 else NA_real_
  harmonics <- list()
  for (k in seq_len(n_harmonics)) {
    ib <- 1 + 2 * (k - 1) + 1
    ig <- ib + 1
    b <- beta[ib]; g <- beta[ig]
    amp <- sqrt(b^2 + g^2)
    phi <- atan2(-g, b)                      # JS: atan2(-gamma, beta)
    acro <- (-phi / (k * omega)) %% (period / k)  # time of peak (the one convention)
    var_b <- max(cov[ib, ib], 0); var_g <- max(cov[ig, ig], 0); cov_bg <- cov[ib, ig]
    se_a <- if (amp > 0) sqrt(max((b^2 * var_b + g^2 * var_g + 2 * b * g * cov_bg) / amp^2, 0)) else 0
    den <- b^2 + g^2
    se_phi <- if (den > 0) sqrt(max((g^2 * var_b + b^2 * var_g - 2 * b * g * cov_bg) / den^2, 0)) else 0
    se_acro <- se_phi / (k * omega)
    # This harmonic's own zero-amplitude test (beta_k = gamma_k = 0): the Wald F
    # b' V^-1 b / 2 on (2, df_resid); with one harmonic it is pF (cosinor.js).
    det_v <- var_b * var_g - cov_bg^2
    f_k <- if (det_v > 0) (b^2 * var_g - 2 * b * g * cov_bg + g^2 * var_b) / det_v / 2 else NaN
    pf_k <- if (is.finite(f_k)) pf(max(0, f_k), 2, df_resid, lower.tail = FALSE) else NaN
    # FIT-7: no acrophase CI when the rhythm is not detectable or the interval spans a full
    # cycle (Bingham et al. 1982; Cornelissen 2014). cosinor.js acrophaseCIDetermined.
    ci_acro <- if (acrophase_ci_determined(pf_val, pf_k, alpha, tcrit, se_acro, period / k))
      c(acro - tcrit * se_acro, acro + tcrit * se_acro) else c(NaN, NaN)
    harmonics[[k]] <- list(k = k, beta = b, gamma = g, amplitude = amp,
                           acrophase_hrs = acro, phi_rad = phi,
                           SE_A = se_a, SE_acrophase_hrs = se_acro,
                           CI_A = c(max(0, amp - tcrit * se_a), amp + tcrit * se_a),
                           CI_acrophase = ci_acro, pF = pf_k)
  }
  list(M = M, SE_M = se_m, CI_M = c(M - tcrit * se_m, M + tcrit * se_m),
       harmonics = harmonics, F_stat = f_stat, df = c(df1, df_resid), pF = pf_val,
       R2 = r2, RMSE = rmse, RMSE_n = rmse_n, fitted = fitted, n = n,
       period = period, nHarmonics = n_harmonics, alpha = alpha)
}

# ---------------------------------------------------------------------------
# Fixed-period cosinor with AR(1) errors by exact maximum likelihood (TODO A19). Mirrors
# src/lib/utils/cosinorAR1.js step for step; see its header for the model, the search and the
# references (Beach and MacKinnon 1978, Econometrica 46:51-58; Jones 1980, Technometrics
# 22:389-395; Jones 1981, in Applied Time Series Analysis II, 651-682; Pawitan 2001).
# tools/test_cosinor_ar1_reference.R checks it against stats::arima.
# ---------------------------------------------------------------------------
AR1_GRID_U <- 6
AR1_GRID_POINTS <- 121
AR1_STEP_RTOL <- 1e-6
.AR1_BISECT_MAX <- 200
.AR1_ROOT_TIE_RTOL <- 1e-12

# Math.round, vectorised: halves round up.
.ar1_round <- function(v) floor(v + 0.5)

# cosinorAR1.js ar1Sampling: stable sort order, steps in units of the smallest step (whole
# numbers on a regular grid, with or without gaps), and a refusal on repeated x.
ar1_sampling <- function(t) {
  n <- length(t)
  ord <- order(t, seq_len(n), method = "radix")
  steps <- diff(t[ord])
  step <- if (length(steps)) min(steps) else Inf
  if (!isTRUE(step > 0)) {
    return(list(order = ord, k = numeric(0), step = NaN, sampling = "uneven",
                refusal = paste0("Two or more rows share the same x value, and an AR(1) error ",
                                 "model needs one value per time point. Average or bin the ",
                                 "repeated times first (Bin Data), then fit.")))
  }
  ratio <- steps / step
  whole <- .ar1_round(ratio)
  regular <- all(abs(ratio - whole) <= AR1_STEP_RTOL * whole)
  gaps <- any(whole > 1)
  k <- c(NaN, if (regular) whole else ratio)
  list(order = ord, k = k, step = step,
       sampling = if (regular) (if (gaps) "gaps" else "regular") else "uneven", refusal = NULL)
}

# cosinorAR1.js ar1Profile: concentrated log-likelihood, its derivative in phi, and the GLS fit
# at one phi (X, y in sorted order). NULL when the transformed design is singular.
# cosinorAR1.js ar1Weights: rho_i (i >= 1), w_i, drho_i (i >= 1) and d log w_i / d phi.
.ar1_weights <- function(phi, k) {
  q <- 1 - phi * phi
  kk <- k[-1]
  rho <- suppressWarnings(phi^kk)
  drho <- suppressWarnings(kk * phi^(kk - 1))
  cc <- 1 - rho * rho
  list(w = suppressWarnings(c(sqrt(q), sqrt(q / cc))), rho = rho, drho = drho,
       dlogw = c(-phi / q, -phi / q + (rho * drho) / cc))
}

# cosinorAR1.js ar1Gradient: the sigma^2-concentrated log-likelihood's gradient in
# (coefficients, phi) at any coefficients and phi.
.ar1_gradient <- function(coef, phi, X, y, k) {
  n <- nrow(X); p <- ncol(X)
  wt <- .ar1_weights(phi, k)
  w <- wt$w; rho <- wt$rho; drho <- wt$drho; dlogw <- wt$dlogw
  r <- as.vector(y - X %*% coef)
  innov <- r
  if (n > 1) innov[-1] <- r[-1] - rho * r[-n]
  rt <- w * innov
  drt <- w * dlogw * innov
  if (n > 1) drt[-1] <- drt[-1] - w[-1] * drho * r[-n]
  Z <- X
  if (n > 1) Z[-1, ] <- X[-1, , drop = FALSE] - rho * X[-n, , drop = FALSE]
  Z <- Z * w
  S <- sum(rt * rt)
  c(vapply(seq_len(p), function(a) n * sum(rt * Z[, a]) / S, numeric(1)),
    (-n / 2) * sum(2 * rt * drt) / S + sum(dlogw))
}

# cosinorAR1.js ar1Covariance: the inverse observed information of (coefficients, phi), by
# central differences of the analytic gradient, scaled to a unit diagonal to invert. NULL when
# it is not invertible.
.ar1_covariance <- function(coef, phi, gls_var, X, y, k) {
  p <- length(coef); m <- p + 1
  steps <- c(ifelse(gls_var > 0, 1e-4 * sqrt(pmax(gls_var, 0)), 0), min(1e-4, (1 - abs(phi)) / 4))
  if (!all(steps > 0)) return(NULL)
  H <- matrix(0, m, m)
  for (j in seq_len(m)) {
    up <- c(coef, phi); down <- c(coef, phi)
    up[j] <- up[j] + steps[j]; down[j] <- down[j] - steps[j]
    gu <- .ar1_gradient(up[1:p], up[m], X, y, k)
    gd <- .ar1_gradient(down[1:p], down[m], X, y, k)
    H[, j] <- (gu - gd) / (2 * steps[j])
  }
  info <- -diag(H)
  if (!all(is.finite(info) & info > 0)) return(NULL)
  d <- sqrt(info)
  R <- -(H + t(H)) / 2 / outer(d, d)
  V <- matrix(0, m, m)
  for (col in seq_len(m)) {
    e <- numeric(m); e[col] <- 1
    sol <- tryCatch(.solve_linear_js(R, e), error = function(err) NULL)
    if (is.null(sol)) return(NULL)
    V[, col] <- sol / (d * d[col])
  }
  if (!all(is.finite(diag(V)) & diag(V) > 0)) return(NULL)
  V
}

.ar1_profile <- function(phi, X, y, k) {
  n <- nrow(X); p <- ncol(X)
  wt <- .ar1_weights(phi, k)
  w <- wt$w; rho <- wt$rho; drho <- wt$drho; dlogw <- wt$dlogw
  Z <- X
  if (n > 1) Z[-1, ] <- X[-1, , drop = FALSE] - rho * X[-n, , drop = FALSE]
  Z <- Z * w
  zy <- y
  if (n > 1) zy[-1] <- y[-1] - rho * y[-n]
  zy <- zy * w
  ZtZ <- crossprod(Z)
  coef <- tryCatch(.solve_linear_js(ZtZ, as.vector(crossprod(Z, zy))), error = function(e) NULL)
  if (is.null(coef)) return(NULL)
  r <- as.vector(y - X %*% coef)
  innov <- r
  if (n > 1) innov[-1] <- r[-1] - rho * r[-n]
  rt <- w * innov
  drt <- w * dlogw * innov
  if (n > 1) drt[-1] <- drt[-1] - w[-1] * drho * r[-n]
  S <- sum(rt * rt)
  if (!isTRUE(S > 0)) return(NULL)
  dS <- sum(2 * rt * drt)
  list(phi = phi, coef = coef, ZtZ = ZtZ, S = S,
       ll = (-n / 2) * (log(2 * pi * S / n) + 1) + sum(log(w)),
       score = (-n / 2) * dS / S + sum(dlogw))
}

# cosinorAR1.js ar1MaximiseProfile: dl/dphi on the tanh grid, every + to - sign change
# bisected, the highest root wins; `boundary` "upper"/"lower" when a grid end beats it.
ar1_maximise_profile <- function(X, y, k, uneven) {
  u_lo <- if (uneven) 0 else -AR1_GRID_U
  G <- if (uneven) (AR1_GRID_POINTS + 1) / 2 else AR1_GRID_POINTS
  grid <- lapply(0:(G - 1), function(j)
    .ar1_profile(tanh(u_lo + (j * (AR1_GRID_U - u_lo)) / (G - 1)), X, y, k))
  ok <- vapply(grid, function(g) !is.null(g) && is.finite(g$ll) && is.finite(g$score), logical(1))
  if (!all(ok)) return(NULL)
  best <- NULL
  for (j in seq_len(G - 1)) {
    if (!(grid[[j]]$score > 0 && grid[[j + 1]]$score <= 0)) next
    lo <- grid[[j]]$phi; hi <- grid[[j + 1]]$phi
    for (it in seq_len(.AR1_BISECT_MAX)) {
      mid <- 0.5 * (lo + hi)
      if (mid <= lo || mid >= hi) break
      pr <- .ar1_profile(mid, X, y, k)
      if (is.null(pr) || !is.finite(pr$score)) break
      if (pr$score > 0) lo <- mid else hi <- mid
    }
    root <- .ar1_profile(0.5 * (lo + hi), X, y, k)
    if (is.null(root) || !is.finite(root$ll)) next
    if (is.null(best) || root$ll > best$ll + .AR1_ROOT_TIE_RTOL * abs(best$ll)) best <- root
  }
  first <- grid[[1]]; last <- grid[[G]]
  end_best <- if (last$ll >= first$ll) c(last, list(boundary = "upper")) else
    c(first, list(boundary = "lower"))
  if (is.null(best) || end_best$ll > best$ll + .AR1_ROOT_TIE_RTOL * abs(best$ll)) return(end_best)
  c(best, list(boundary = NA_character_))
}

.ar1_design <- function(ts, period, n_harmonics) {
  omega <- 2 * pi / period
  X <- matrix(1, nrow = length(ts), ncol = 1)
  for (k in seq_len(n_harmonics)) X <- cbind(X, cos(k * omega * ts), sin(k * omega * ts))
  X
}

.ar1_edge_refusal <- function(boundary) {
  if (identical(boundary, "upper")) {
    return(paste0("The AR(1) fit did not converge: the residuals behave like a random walk ",
                  "(phi runs to 1). A trend or a much slower cycle is in the data, and no ",
                  "stationary AR(1) describes it. Remove the trend (Fit trend, then fit its ",
                  "residuals) or fit a shorter stretch, then try again."))
  }
  paste0("The AR(1) fit did not converge: the residuals alternate in sign from one sample to ",
         "the next (phi runs to -1), which no stationary AR(1) describes. Check the x column ",
         "for interleaved series.")
}

.ar1_persistence_refusal <- function(phi) {
  paste0("The AR(1) fit cannot be trusted on this record: phi is ", sprintf("%.4f", phi),
         " per step, so the residuals stay correlated across the whole record and behave like ",
         "a random walk. A trend or a much slower cycle is in the data. Remove the trend (Fit ",
         "trend, then fit its residuals) or use a longer record, then try again.")
}

# cosinorAR1.js fitCosinorAR1: the fit_cosinor_fixed result shape with pF the likelihood-ratio
# p of zero amplitude (pchisq here, the exact even-df closed form in JS), z-based limits, and
# `ar1` (phi, SE, logLik, AIC, ...). list(refusal = message) when it cannot be fitted.
fit_cosinor_ar1 <- function(t, y, period = 24, n_harmonics = 1, alpha = 0.05) {
  t <- suppressWarnings(as.numeric(unlist(t, use.names = FALSE)))
  y <- suppressWarnings(as.numeric(unlist(y, use.names = FALSE)))
  ok <- is.finite(t) & is.finite(y)
  tt <- t[ok]; yy <- y[ok]
  n <- length(tt); p <- 2 * n_harmonics + 1
  if (n < p + 3) {
    return(list(refusal = sprintf(
      "Only %d usable points: a cosinor with %d harmonic%s and AR(1) errors has %d parameters and needs at least %d.",
      n, n_harmonics, if (n_harmonics > 1) "s" else "", p + 2, p + 3)))
  }
  smp <- ar1_sampling(tt)
  if (!is.null(smp$refusal)) return(list(refusal = smp$refusal))
  ts <- tt[smp$order]; ys <- yy[smp$order]
  X <- .ar1_design(ts, period, n_harmonics)
  uneven <- identical(smp$sampling, "uneven")
  fit <- ar1_maximise_profile(X, ys, smp$k, uneven)
  if (is.null(fit)) return(list(refusal = "The AR(1) fit failed: the design matrix is singular at this period."))
  if (identical(fit$boundary, "upper") || (identical(fit$boundary, "lower") && !uneven))
    return(list(refusal = .ar1_edge_refusal(fit$boundary)))
  phi <- fit$phi
  phi_at_bound <- identical(fit$boundary, "lower")
  # Identifiability (cosinorAR1.js): |phi|^(span/step) above 1/e is refused.
  span <- ts[n] - ts[1]
  if (phi != 0 && (span / smp$step) * log(abs(phi)) > -1)
    return(list(refusal = .ar1_persistence_refusal(phi)))
  fit0 <- ar1_maximise_profile(matrix(1, nrow = n, ncol = 1), ys, smp$k, uneven)
  ll0 <- if (is.null(fit0)) NaN else fit0$ll

  z <- qnorm(1 - alpha / 2)
  coef <- fit$coef
  sigma2 <- fit$S / n
  inv <- matrix(0, p, p)
  for (col in seq_len(p)) {
    e <- numeric(p); e[col] <- 1
    s <- tryCatch(.solve_linear_js(fit$ZtZ, e), error = function(err) NULL)
    if (!is.null(s)) inv[, col] <- s
  }
  V <- sigma2 * inv
  # The joint covariance of (coefficients, phi) (cosinorAR1.js ar1Covariance); the GLS
  # covariance above is the fallback.
  se_phi <- NaN
  joint <- if (phi_at_bound) NULL else .ar1_covariance(coef, phi, diag(V), X, ys, smp$k)
  if (!is.null(joint)) {
    V <- joint[1:p, 1:p, drop = FALSE]
    se_phi <- sqrt(joint[p + 1, p + 1])
  }
  M <- coef[1]
  se_m <- sqrt(max(0, V[1, 1]))
  LR <- max(0, 2 * (fit$ll - ll0))
  p_lr <- if (is.finite(LR)) pchisq(LR, 2 * n_harmonics, lower.tail = FALSE) else NaN

  harmonics <- list()
  for (kh in seq_len(n_harmonics)) {
    ib <- 2 * kh; ig <- ib + 1
    b <- coef[ib]; g <- coef[ig]
    amp <- sqrt(b^2 + g^2)
    phr <- atan2(-g, b)
    acro <- (-phr * period) / (2 * pi * kh)
    if (acro < 0) acro <- acro + period / kh
    if (acro >= period / kh) acro <- acro - period / kh
    vb <- V[ib, ib]; vg <- V[ig, ig]; cbg <- V[ib, ig]
    var_a <- if (amp > 0) (b^2 * vb + g^2 * vg + 2 * b * g * cbg) / amp^2 else 0
    se_a <- sqrt(max(0, var_a))
    var_p <- if (amp > 0) (g^2 * vb + b^2 * vg - 2 * b * g * cbg) / amp^4 else 0
    se_acro <- sqrt(max(0, var_p)) * period / (2 * pi * kh)
    det <- vb * vg - cbg^2
    W <- if (det > 0) (b^2 * vg - 2 * b * g * cbg + g^2 * vb) / det else NaN
    p_k <- if (is.finite(W)) pchisq(W, 2, lower.tail = FALSE) else NaN
    ci_acro <- if (acrophase_ci_determined(p_lr, p_k, alpha, z, se_acro, period / kh))
      c(acro - z * se_acro, acro + z * se_acro) else c(NaN, NaN)
    harmonics[[kh]] <- list(k = kh, beta = b, gamma = g, amplitude = amp, acrophase_hrs = acro,
                            phi_rad = phr, SE_A = se_a, SE_acrophase_hrs = se_acro,
                            CI_A = c(max(0, amp - z * se_a), amp + z * se_a),
                            CI_acrophase = ci_acro, pF = p_k)
  }
  fitted <- as.vector(.ar1_design(tt, period, n_harmonics) %*% coef)
  rss <- sum((yy - fitted)^2)
  ss_tot <- sum((yy - mean(yy))^2)
  list(M = M, SE_M = se_m, CI_M = c(M - z * se_m, M + z * se_m), harmonics = harmonics,
       F_stat = NaN, df = c(2 * n_harmonics, n - p - 1), pF = p_lr,
       R2 = if (ss_tot > 0) 1 - rss / ss_tot else 0, RMSE = sqrt(rss / (n - p)),
       RMSE_n = sqrt(rss / n), fitted = fitted, n = n, period = period,
       nHarmonics = n_harmonics, alpha = alpha,
       ar1 = list(phi = phi, SE_phi = se_phi,
                  CI_phi = if (is.finite(se_phi)) c(max(-1, phi - z * se_phi), min(1, phi + z * se_phi))
                           else c(NaN, NaN),
                  phiAtBound = phi_at_bound, logLik = fit$ll, aic = -2 * fit$ll + 2 * (p + 2),
                  sigma2 = sigma2, logLik0 = ll0, LR = LR, LRdf = 2 * n_harmonics,
                  step = smp$step, sampling = smp$sampling))
}

evaluate_cosinor_at_points <- function(parameters, x_points) {
  xa <- suppressWarnings(as.numeric(unlist(x_points, use.names = FALSE)))
  if (!is.null(parameters$harmonics)) {
    omega <- 2 * pi / parameters$period
    y <- rep(parameters$M, length(xa))
    for (h in parameters$harmonics) {
      y <- y + h$beta * cos(h$k * omega * xa) + h$gamma * sin(h$k * omega * xa)
    }
    return(y)
  }
  y <- rep(if (is.null(parameters$O)) 0 else parameters$O, length(xa))
  for (cc in parameters$cosines) {
    y <- y + cc$amplitude * cos(2 * pi * cc$frequency * xa + cc$phase)
  }
  y
}

# --- Time zones (utils/time/zones.js), per-column time zone (STAT-18), matching the Python port
#
# A zone is "utc" (the default: zone-less text kept "as written"), a FIXED offset ("+05:30") or
# an IANA name ("Pacific/Auckland", which follows that zone's daylight saving). A zone-less
# text column with a zone other than "utc" stores the instants its wall clock names in that
# zone (col_data, resolve_wall_clocks). Plan: ClaudeNotes/AnCiR/2026-10-20-per-column-timezone-
# plan.md, sections 3.10, 5c and 5d.
#
# Ported line for line, NOT through as.POSIXct(tz = zone): R resolves a repeated or skipped
# hour by platform rules, while the app reads a repeated hour by the ORDER of the values and
# moves a skipped hour forward. Offsets come from as.POSIXlt(..)$gmtoff, vectorised.

.UTC_ZONE <- "utc"
.FIXED_ZONE_RE <- "^([+-])([0-9]{2}):?([0-9]{2})$"
.ZONE_BUCKET_MS <- 15 * 60 * 1000
.ZONE_DAY_MS <- 86400000
.ZONE_UNIQUE <- 0L; .ZONE_REPEATED <- 1L; .ZONE_SKIPPED <- 2L
.zone_state <- new.env(parent = emptyenv())

# JS Math.round, vectorised (halves toward +infinity).
.zone_round <- function(x) floor(x + 0.5)

is_fixed_offset <- function(z) {
  is.character(z) && length(z) == 1 && !is.na(z) && grepl(.FIXED_ZONE_RE, trimws(z), perl = TRUE)
}

# zones.js fixedOffsetMinutes: minutes east of UTC for "+05:30" (330), else NULL.
fixed_offset_minutes <- function(z) {
  if (!is_fixed_offset(z)) return(NULL)
  m <- regmatches(trimws(z), regexec(.FIXED_ZONE_RE, trimws(z), perl = TRUE))[[1]]
  hours <- as.integer(m[3]); mins <- as.integer(m[4])
  if (hours > 14 || mins > 59) return(NULL)
  total <- hours * 60 + mins
  if (identical(m[2], "-")) -total else total
}

format_fixed_offset <- function(minutes) {
  a <- abs(.zone_round(minutes))
  sprintf("%s%02d:%02d", if (minutes < 0) "-" else "+", a %/% 60, a %% 60)
}

.is_iana_zone <- function(name) {
  if (is.null(.zone_state$olson)) .zone_state$olson <- OlsonNames()
  name %in% .zone_state$olson
}

# zones.js normalizeZone: "utc" for UTC/Z/GMT/+00:00, "+05:30" for "+0530", an IANA name as
# written when known, else NULL.
normalize_zone <- function(z) {
  if (!is.character(z) || length(z) != 1 || is.na(z)) return(NULL)
  s <- trimws(z)
  if (!nzchar(s)) return(NULL)
  if (tolower(s) %in% c("utc", "z", "gmt", "etc/utc")) return(.UTC_ZONE)
  if (is_fixed_offset(s)) {
    mins <- fixed_offset_minutes(s)
    if (is.null(mins)) return(NULL)
    return(if (mins == 0) .UTC_ZONE else format_fixed_offset(mins))
  }
  if (.is_iana_zone(s)) s else NULL
}

# zones.js zoneLabel: "UTC", "UTC+13:00 (fixed)" ("UTC+13:00" when bare), or the IANA name.
zone_label <- function(zone, bare = FALSE) {
  z <- normalize_zone(zone)
  if (is.null(z) || identical(z, .UTC_ZONE)) return("UTC")
  if (is_fixed_offset(z)) return(if (bare) paste0("UTC", z) else paste0("UTC", z, " (fixed)"))
  z
}

# zones.js ianaOffsetMinutes, vectorised: the offset at the START of each value's 15-minute
# UTC bucket, rounded to whole minutes as the app's Intl reading is (NA for non-finite).
.iana_offsets <- function(zone, ms) {
  out <- rep(NA_real_, length(ms))
  ok <- is.finite(ms)
  if (!any(ok)) return(out)
  at <- floor(ms[ok] / .ZONE_BUCKET_MS) * .ZONE_BUCKET_MS
  u <- unique(at)
  lt <- as.POSIXlt(u / 1000, origin = "1970-01-01", tz = zone)
  g <- as.numeric(lt$gmtoff)
  if (anyNA(g)) {
    # A platform without tm_gmtoff: the offset is the wall clock read as UTC minus the instant.
    wall <- as.numeric(as.POSIXct(format(lt, "%Y-%m-%d %H:%M:%S"), tz = "UTC"))
    g <- wall - u / 1000
  }
  out[ok] <- .zone_round(g / 60)[match(at, u)]
  out
}

# zones.js zoneOffsetMinutes (vectorised over ms): minutes east of UTC at each instant.
zone_offset_minutes <- function(zone, ms) {
  z <- normalize_zone(zone)
  if (is.null(z) || identical(z, .UTC_ZONE)) return(rep(0, length(ms)))
  fixed <- fixed_offset_minutes(z)
  if (!is.null(fixed)) return(rep(fixed, length(ms)))
  out <- .iana_offsets(z, ms)
  out[!is.finite(ms)] <- 0
  out
}

.resolver_zone <- function(zone) {
  z <- normalize_zone(zone)
  if (is.null(z)) stop(sprintf("Unknown time zone: %s", format(zone)))
  z
}

# zones.js classifyWall, vectorised over finite wall clocks: list(kind, early, late).
.classify_walls <- function(z, w) {
  before <- .iana_offsets(z, w - .ZONE_DAY_MS)
  after <- .iana_offsets(z, w + .ZONE_DAY_MS)
  kind <- rep(.ZONE_UNIQUE, length(w)); early <- before; late <- before
  d <- which(before != after)
  if (length(d)) {
    ok_b <- .iana_offsets(z, w[d] - before[d] * 60000) == before[d]
    ok_a <- .iana_offsets(z, w[d] - after[d] * 60000) == after[d]
    both <- ok_b & ok_a
    # The larger offset gives the earlier instant.
    kind[d[both]] <- .ZONE_REPEATED
    early[d[both]] <- pmax(before[d[both]], after[d[both]])
    late[d[both]] <- pmin(before[d[both]], after[d[both]])
    only_a <- !ok_b & ok_a
    early[d[only_a]] <- after[d[only_a]]; late[d[only_a]] <- after[d[only_a]]
    neither <- !ok_b & !ok_a
    kind[d[neither]] <- .ZONE_SKIPPED
  }
  list(kind = kind, early = early, late = late)
}

# zones.js wallClassifier: classifyWall per 15-minute WALL bucket (at the bucket's start),
# except where the bucket's offsets are not whole quarter hours (then the value itself).
.classify_walls_memo <- function(z, w) {
  q <- 15 * 60000
  b <- floor(w / q)
  ub <- unique(b)
  c <- .classify_walls(z, ub * q)
  i <- match(b, ub)
  res <- list(kind = c$kind[i], early = c$early[i], late = c$late[i])
  odd <- which(res$early %% 15 != 0 | res$late %% 15 != 0)
  if (length(odd)) {
    e <- .classify_walls(z, w[odd])
    res$kind[odd] <- e$kind; res$early[odd] <- e$early; res$late[odd] <- e$late
  }
  res
}

# zones.js wallClockToInstant (one value): the instant a wall clock (ms read as UTC) names in
# `zone`; a repeated hour gives the earlier instant, a skipped one moves forward.
wall_clock_to_instant <- function(wall_ms, zone) {
  z <- .resolver_zone(zone)
  if (!is.numeric(wall_ms) || length(wall_ms) != 1 || !is.finite(wall_ms)) return(wall_ms)
  if (identical(z, .UTC_ZONE)) return(wall_ms)
  fixed <- fixed_offset_minutes(z)
  if (!is.null(fixed)) return(wall_ms - fixed * 60000)
  wall_ms - .classify_walls(z, wall_ms)$early * 60000
}

# zones.js resolveWallClocks: a column of wall clocks (row order; NA kept) to the instants they
# name in `zone`, with the repeated hour inferred from the order and the skipped hour moved
# forward. Repeated values form RUNS: consecutive finite values with the same two offsets, each
# within the repeated window's length of the one before; a run with exactly one step back
# (w <= the previous w) is a clean two-pass record (values from that step on read the later
# instant), otherwise every value reads the earlier one.
resolve_wall_clocks <- function(walls, zone) {
  z <- .resolver_zone(zone)
  walls <- as.numeric(walls)
  counts <- list(repeated = 0, secondPass = 0, unordered = 0, skipped = 0)
  if (identical(z, .UTC_ZONE)) return(c(list(instants = walls), counts))
  fixed <- fixed_offset_minutes(z)
  if (!is.null(fixed)) return(c(list(instants = walls - fixed * 60000), counts))
  inst <- walls
  fi <- which(is.finite(walls))
  if (!length(fi)) return(c(list(instants = inst), counts))
  cl <- .classify_walls_memo(z, walls[fi])
  inst[fi] <- walls[fi] - cl$early * 60000
  counts$skipped <- sum(cl$kind == .ZONE_SKIPPED)
  rp <- which(cl$kind == .ZONE_REPEATED)   # positions within fi
  end_run <- function(run_pos) {
    idx <- fi[run_pos]
    counts$repeated <<- counts$repeated + length(idx)
    steps <- if (length(idx) > 1) which(walls[idx[-1]] <= walls[idx[-length(idx)]]) + 1 else integer(0)
    if (length(steps) == 1) {
      late <- cl$late[run_pos[1]]
      sec <- idx[steps:length(idx)]
      inst[sec] <<- walls[sec] - late * 60000
      counts$secondPass <<- counts$secondPass + length(sec)
    } else {
      counts$unordered <<- counts$unordered + length(idx)
    }
  }
  run <- integer(0)
  for (p in rp) {
    same <- length(run) > 0 && run[length(run)] == p - 1 &&
      cl$early[run[1]] == cl$early[p] && cl$late[run[1]] == cl$late[p] &&
      abs(walls[fi[p]] - walls[fi[run[length(run)]]]) < (cl$early[p] - cl$late[p]) * 60000
    if (!same) {
      if (length(run)) end_run(run)
      run <- integer(0)
    }
    run <- c(run, p)
  }
  if (length(run)) end_run(run)
  c(list(instants = inst), counts)
}

# zones.js instantToWallClock (vectorised): the wall clock (ms read as UTC) `zone` shows.
instant_to_wall_clock <- function(ms, zone) {
  ms + zone_offset_minutes(zone, ms) * 60000
}

# zones.js zoneTransitions: the offset changes of `zone` between two instants, in order, each
# list(at, before, after), `at` the first instant of the new offset. Sampled daily and narrowed
# to the 15-minute bucket, exactly as the app does.
zone_transitions <- function(zone, from_ms, to_ms) {
  z <- normalize_zone(zone)
  if (is.null(z) || identical(z, .UTC_ZONE) || is_fixed_offset(z)) return(list())
  if (is.null(from_ms) || is.null(to_ms) || !is.finite(from_ms) || !is.finite(to_ms) ||
      to_ms <= from_ms) return(list())
  k <- 0:ceiling((to_ms - from_ms) / .ZONE_DAY_MS)
  ts <- unique(pmin(from_ms + k * .ZONE_DAY_MS, to_ms))
  offs <- zone_offset_minutes(z, ts)
  out <- list()
  for (i in which(offs[-1] != offs[-length(offs)])) {
    lo <- ts[i]; hi <- ts[i + 1]; o0 <- offs[i]
    while (hi - lo > .ZONE_BUCKET_MS) {
      mid <- lo + floor((hi - lo) / 2)
      if (zone_offset_minutes(z, mid) == o0) lo <- mid else hi <- mid
    }
    out[[length(out) + 1]] <- list(at = floor(hi / .ZONE_BUCKET_MS) * .ZONE_BUCKET_MS,
                                   before = o0, after = offs[i + 1])
  }
  out
}

# The wall-clock fields of an instant in `zone` (utc, fixed or IANA), as POSIXlt.
.zoned_lt <- function(ms, zone) {
  z <- normalize_zone(zone)
  if (is.null(z)) z <- .UTC_ZONE
  fixed <- fixed_offset_minutes(z)
  if (identical(z, .UTC_ZONE) || !is.null(fixed)) {
    shift <- if (is.null(fixed)) 0 else fixed * 60000
    return(as.POSIXlt((ms + shift) / 1000, origin = "1970-01-01", tz = "UTC"))
  }
  as.POSIXlt(ms / 1000, origin = "1970-01-01", tz = z)
}

# dayjs(ms) in `zone` .format() for the tokens the zone notes and row labels use.
.zone_format <- function(ms, fmt, zone) {
  lt <- .zoned_lt(ms, zone)
  tokens <- list(YYYY = sprintf("%04d", lt$year + 1900L), MMM = month.abb[lt$mon + 1L],
                 DD = sprintf("%02d", lt$mday), D = as.character(lt$mday),
                 HH = sprintf("%02d", lt$hour), mm = sprintf("%02d", lt$min))
  out <- ""; i <- 1; n <- nchar(fmt)
  while (i <= n) {
    hit <- FALSE
    for (t in names(tokens)) {
      if (identical(substr(fmt, i, i + nchar(t) - 1), t)) {
        out <- paste0(out, tokens[[t]]); i <- i + nchar(t); hit <- TRUE; break
      }
    }
    if (!hit) { out <- paste0(out, substr(fmt, i, i)); i <- i + 1 }
  }
  out
}

# zones.js zoneStartOfDay: local midnight of the day `ms` is in.
zone_start_of_day <- function(ms, zone) {
  z <- normalize_zone(zone)
  if (is.null(z) || identical(z, .UTC_ZONE)) return(floor(ms / 86400000) * 86400000)
  fixed <- fixed_offset_minutes(z)
  if (!is.null(fixed)) {
    return(floor((ms + fixed * 60000) / 86400000) * 86400000 - fixed * 60000)
  }
  lt <- as.POSIXlt(ms / 1000, origin = "1970-01-01", tz = z)
  midnight <- as.POSIXct(format(lt, "%Y-%m-%d"), tz = z)
  round(as.numeric(midnight) * 1000)
}

# --- A column's zone and clock (core/columnTimeZone.js), matching the Python port --------
#
# Only a SOURCE column owns its `time_zone`. A referencing column takes its target's; an
# analysis output takes the zone of its node's FIRST time input in argument order (Join Data:
# A's), which run_table_process records on the output columns (`zone_inputs`).

# TimeUtils.js formatHasOffset: the format (or any of a list) reads an offset (Z / ZZ).
format_has_offset <- function(fmt) {
  if (is.list(fmt) || length(fmt) > 1) return(any(vapply(fmt, format_has_offset, logical(1))))
  if (!is.character(fmt) || length(fmt) != 1 || is.na(fmt) || !nzchar(trimws(fmt))) return(FALSE)
  toks <- c("YYYY", "YY", "MMMM", "MMM", "MM", "M", "DD", "D", "HH", "H", "hh", "h",
            "mm", "m", "ss", "s", "SSS", "A", "a", "ZZ", "Z")
  # offsetFormat.js: a literal [Z] directly after a time of day is ISO 8601's UTC designator
  # ("...HH:mm:ss[Z]"), so the values are instants, as with a Z token.
  time_of_day <- c("H", "HH", "h", "hh", "m", "mm", "s", "ss", "SSS", "a", "A")
  i <- 1; n <- nchar(fmt); prev <- ""
  while (i <= n) {
    if (identical(substr(fmt, i, i), "[")) {
      end <- regexpr("]", substr(fmt, i, n), fixed = TRUE)
      if (end != -1) {
        if (identical(substr(fmt, i + 1, i + end - 2), "Z") && prev %in% time_of_day) return(TRUE)
        prev <- ""
        i <- i + end; next
      }
    }
    hit <- FALSE
    for (t in toks) {
      if (identical(substr(fmt, i, i + nchar(t) - 1), t)) {
        if (t %in% c("Z", "ZZ")) return(TRUE)
        i <- i + nchar(t); hit <- TRUE; prev <- t; break
      }
    }
    if (!hit) { i <- i + 1; prev <- "" }
  }
  FALSE
}

# columnTimeZone.js readsWallClockText: written with no zone (zone-less text, or AWD).
reads_wall_clock_text <- function(col, raw_data) {
  if (is.null(col) || !identical(col$type, "time")) return(TRUE)
  if (identical(col$compression, "awd")) return(TRUE)
  raw <- if (!is.null(col$data)) raw_data[[as.character(col$data)]] else NULL
  if (!is.null(raw) && !(is.list(raw) && !is.null(raw$start))) {
    for (v in as.list(raw)) {
      if (is.null(v) || length(v) != 1 || is.na(v) || identical(v, "")) next
      if (is.numeric(v)) return(FALSE)
      break
    }
  }
  !format_has_offset(col$time_format)
}

# columnTimeZone.js parseZoneOf: the zone a source column's zone-less wall clock is resolved
# in, or NULL (no zone, "utc", unknown zone, offsets, epoch ms, not a source).
parse_zone_of <- function(col, raw_data) {
  if (is.null(col) || !identical(col$type, "time") || col_is_ref(col)) return(NULL)
  z <- normalize_zone(col$time_zone)
  if (is.null(z) || identical(z, .UTC_ZONE)) return(NULL)
  if (reads_wall_clock_text(col, raw_data)) z else NULL
}

stores_wall_clock <- function(col, raw_data) {
  reads_wall_clock_text(col, raw_data) && is.null(parse_zone_of(col, raw_data))
}

# columnTimeZone.js timeZoneSource: the column whose own time_zone decides this one's.
time_zone_source <- function(col, cols) {
  seen <- character(0); cur <- col; depth <- 0
  while (!is.null(cur) && depth < 64) {
    depth <- depth + 1
    key <- as.character(cur$id)
    if (key %in% seen) return(NULL)
    seen <- c(seen, key)
    if (col_is_ref(cur)) {
      if (identical(as.numeric(cur$ref_id), -1)) return(NULL)
      cur <- cols[[as.character(cur$ref_id)]]
      next
    }
    if (!is.null(cur$zone_inputs)) {
      nxt <- NULL
      for (i in cur$zone_inputs) {
        cc <- cols[[as.character(i)]]
        if (!is.null(cc) && identical(cc$type, "time")) { nxt <- cc; break }
      }
      cur <- nxt
      next
    }
    return(cur)
  }
  NULL
}

# displayTime.js getLegacyZone: a legacy session's one zone (DISPLAY_TIMEZONE when not "utc").
legacy_zone <- function() {
  z <- DISPLAY_TIMEZONE
  if (!is.character(z) || length(z) != 1 || is.na(z) || !nzchar(z) || tolower(z) == .UTC_ZONE)
    return(NULL)
  z
}

# columnTimeZone.js columnClock: list(zone, named, wall, legacy).
column_clock <- function(col, cols, raw_data) {
  legacy <- legacy_zone()
  if (!is.null(legacy)) return(list(zone = legacy, named = legacy, wall = FALSE, legacy = TRUE))
  src <- if (is.null(col)) NULL else time_zone_source(col, cols)
  if (is.null(src)) return(list(zone = .UTC_ZONE, named = .UTC_ZONE, wall = TRUE, legacy = FALSE))
  named <- normalize_zone(src$time_zone)
  if (is.null(named)) named <- .UTC_ZONE
  wall <- stores_wall_clock(src, raw_data)
  list(zone = if (wall) .UTC_ZONE else named, named = named, wall = wall, legacy = FALSE)
}

clock_dst_changes <- function(clock, min_ms, max_ms) {
  if (is.null(clock) || is.null(min_ms) || is.null(max_ms) || !is.finite(min_ms) ||
      !is.finite(max_ms)) return(list())
  zone_transitions(clock$zone, min_ms, max_ms)
}

# Record on each output column of an analysis node the node's input column ids in argument
# order (its `...IN` args), so the output inherits the zone of its first TIME input
# (columnTimeZone.js owningTableProcess); the first node to claim a column keeps it.
note_output_zone_inputs <- function(args, env) {
  if (!is.list(args) || !is.list(args$out)) return(invisible(NULL))
  inputs <- numeric(0)
  for (k in names(args)) {
    if (!endsWith(k, "IN")) next
    for (v in as.list(args[[k]])) {
      if (is.numeric(v) && length(v) == 1 && !is.na(v) && v >= 0 && v == floor(v) &&
          !is.null(env$cols[[as.character(v)]])) inputs <- c(inputs, v)
    }
  }
  for (v in args$out) {
    if (is.list(v)) v <- v$val
    if (is.character(v) && length(v) == 1 && grepl("^[0-9]+$", v)) v <- as.numeric(v)
    if (!is.numeric(v) || length(v) != 1 || is.na(v) || v < 0) next
    key <- as.character(v)
    if (!is.null(env$cols[[key]]) && is.null(env$cols[[key]]$zone_inputs))
      env$cols[[key]]$zone_inputs <- inputs
  }
  invisible(NULL)
}

# --- Daylight-saving notes (utils/time/dstNotes.js) and Join Data's zone notes -----------

.js_num_str <- function(v) {
  if (is.finite(v) && v == round(v) && abs(v) < 1e15) sprintf("%.0f", v) else as.character(v)
}
.num_text <- function(x, digits) .js_num_str(as.numeric(sprintf(paste0("%.", digits, "f"), x)))
.offset_text <- function(m) if (m == 0) "UTC" else paste0("UTC", format_fixed_offset(m))
.dst_change_text <- function(ch, named) {
  paste0(if (ch$after < ch$before) "ended" else "began", " on ",
         .zone_format(ch$at, "D MMM YYYY", named))
}
.dst_changes_text <- function(changes, named) {
  parts <- vapply(changes[seq_len(min(2, length(changes)))], .dst_change_text, character(1),
                  named = named)
  extra <- length(changes) - 2
  more <- if (extra > 0) sprintf(" (and %d more change%s)", extra, if (extra == 1) "" else "s") else ""
  paste0(paste(parts, collapse = " and "), more)
}

# What the app shows on a node or a column (a warning, or a note such as a daylight-saving
# note or Join Data's zone summary), printed as a console warning the way the Sequence Column
# limit is: warning("<node>: <text>"). Nothing for no text.
node_warning <- function(node, text) {
  if (is.null(text) || !length(text) || is.na(text[[1]]) || !nzchar(text[[1]])) return(invisible(NULL))
  warning(paste0(node, ": ", text[[1]]), call. = FALSE)
  invisible(NULL)
}

# The chi-squared periodogram's short-record warning (utils/chiSquaredShortRecord.js; decision
# 2026-11-01: the test is kept, the user is told): below 7 cycles of the longest period tested
# the test is very conservative. Same text as the app and the Python port.
CHI_SQUARED_MIN_CYCLES <- 7
chi_squared_record_length <- function(times) {
  xs <- vapply(Filter(function(v) !.js_invalid(v), as.list(times)), .js_number, numeric(1))
  xs <- sort(xs[is.finite(xs)])
  gaps <- diff(xs); gaps <- sort(gaps[gaps > 0])
  if (length(xs) < 2 || !length(gaps)) return(NaN)
  m <- length(gaps) %/% 2
  dt <- if (length(gaps) %% 2) gaps[m + 1] else (gaps[m] + gaps[m + 1]) / 2
  max(xs) - min(xs) + dt
}
chi_squared_short_record_warning <- function(length, period_max, hours = TRUE, per_window = FALSE) {
  L <- if (is.null(length)) NaN else .js_number(length)
  P <- if (is.null(period_max)) NaN else .js_number(period_max)
  if (!(is.finite(L) && is.finite(P) && L > 0 && P > 0)) return("")
  cycles <- L / P
  if (cycles >= CHI_SQUARED_MIN_CYCLES) return("")
  c1 <- .num_text(cycles, 1)
  n_cycles <- paste(c1, if (c1 == "1") "cycle" else "cycles")
  tested <- paste0("the longest period tested, ", .num_text(P, 1), if (hours) " h" else "")
  who <- if (per_window) "With each window holding only" else "With only"
  lead <- if (hours) {
    days <- .num_text(L / 24, 1)
    paste0(who, " ", days, if (days == "1") " day" else " days", " of data (", n_cycles, " of ",
           tested, ")")
  } else paste0(who, " ", n_cycles, " of ", tested)
  paste0(lead, ", the chi-squared test is very conservative and can miss a rhythm that is ",
         "there; consider Lomb-Scargle or a longer ", if (per_window) "window" else "record",
         " (at least ", CHI_SQUARED_MIN_CYCLES, " cycles).")
}

# The binned periodograms' bin notices (periodogram.js fineBinNotice, periodStepNotice,
# periodogramDataNotices): a bin finer than the sampling interval, else a period step finer
# than the bin the method folds at (trial periods one fold bin apart are the same fold, so a
# finer step adds nothing; Analysis book Ch 7 review, 2026-12-16). Same text as the app and
# the Python port.
.pg_fmt_num <- function(v) .js_num_str(signif(as.numeric(v), 3))
fine_bin_notice <- function(bin_size, dt, length, period, method, hours = TRUE) {
  v <- vapply(list(bin_size, dt, length, period),
              function(x) if (is.null(x)) NaN else .js_number(x), numeric(1))
  if (!all(is.finite(v) & v > 0)) return("")
  b <- v[1]; step <- v[2]; L <- v[3]; P <- v[4]
  if (!(b < step * (1 - FINE_BIN_TOL))) return("")
  u <- if (hours) " h" else ""
  f <- .pg_fmt_num
  if (identical(method, "Chi-squared"))
    return(paste0("Bin size ", f(b), u, " is finer than the sampling interval (", f(step), u,
      "). Chi-squared can only test periods that are a whole number of samples (a fold ",
      "between them tests a different, longer period), so it folds at the sampling interval ",
      "and the spectrum is no finer than ", f(step), u, ". Set the bin size to the sampling ",
      "interval to say so, or use Lomb-Scargle for a finer estimate."))
  spacing <- step * P / L
  if (!(b < spacing)) return("")
  paste0("Bin size ", f(b), u, " is finer than the sampling interval (", f(step), u, "). ",
    method, " folds each trial period into columns one sampling interval wide, so no column ",
    "is empty, but periods closer together than about ", f(spacing), u, " (sampling interval ",
    "x period / record length, at ", f(P), u, ") fold the data identically, so the spectrum ",
    "is no finer than that. A larger bin size gives the same result with fewer points; for a ",
    "finer estimate use Lomb-Scargle or a longer record.")
}
period_step_notice <- function(period_step, bin_size, dt, method, hours = TRUE) {
  if (!(identical(method, "Chi-squared") || identical(method, "Enright"))) return("")
  num <- function(x) if (is.null(x)) NaN else .js_number(x)
  step <- num(period_step); b <- num(bin_size); s <- num(dt)
  if (!(is.finite(step) && step > 0 && is.finite(b) && b > 0)) return("")
  known <- is.finite(s) && s > 0
  chi_fine <- identical(method, "Chi-squared") && known && b < s * (1 - FINE_BIN_TOL)
  fold <- if (chi_fine) s else b
  if (!(step < fold * (1 - FINE_BIN_TOL))) return("")
  u <- if (hours) " h" else ""
  f <- .pg_fmt_num
  lead <- if (chi_fine)
    paste0("Period step ", f(step), u, " is finer than the bin Chi-squared folds at (", f(fold),
           u, ", the sampling interval, as the bin size ", f(b), u, " is finer).")
  else paste0("Period step ", f(step), u, " is finer than the bin size (", f(fold), u, ").")
  advice <- if (known && fold > s * (1 + FINE_BIN_TOL))
    paste0("use a smaller bin size (down to the sampling interval, ", f(s), u, ") or Lomb-Scargle")
  else "use Lomb-Scargle"
  paste0(lead, " ", method, " folds the data into a whole number of bins per cycle, so trial ",
    "periods that round to the same number of bins are the same fold: the periodogram has a ",
    "point only every ", f(fold), u, " (one bin), whatever the step. For a finer estimate ",
    advice, ".")
}
periodogram_bin_notice <- function(method, times, bin_size, length, period, period_step,
                                   hours = TRUE) {
  if (!(identical(method, "Chi-squared") || identical(method, "Enright"))) return("")
  dt <- sampling_step(times)
  fine <- fine_bin_notice(bin_size, dt, length, period, method, hours)
  if (nzchar(fine)) fine else period_step_notice(period_step, bin_size, dt, method, hours)
}

# Input sanity warnings (utils/inputSanityWarnings.js): the same texts the app shows on the
# Rhythmicity Analysis node (review 2026-11-30). A short record: under 3 cycles of the reported
# period the period is indicative, under 7 approximate (the thresholds and the simulation
# behind them are in the JS file). The wrong kind of column: a text column is refused, a time
# column on y is warned about. Printed with node_warning; nothing computed changes.
SHORT_RECORD_INDICATIVE_CYCLES <- 3
SHORT_RECORD_RELIABLE_CYCLES <- 7
cycles_in_record <- function(length, period) {
  L <- if (is.null(length)) NaN else .js_number(length)
  P <- if (is.null(period)) NaN else .js_number(period)
  if (!(is.finite(L) && is.finite(P) && L > 0 && P > 0)) return(NaN)
  L / P
}
short_record_level <- function(cycles) {
  if (!(is.numeric(cycles) && length(cycles) == 1 && is.finite(cycles) && cycles > 0)) return("")
  shown <- as.numeric(sprintf("%.1f", cycles))  # judged as printed (one decimal), as in the app
  if (shown < SHORT_RECORD_INDICATIVE_CYCLES) return("indicative")
  if (shown < SHORT_RECORD_RELIABLE_CYCLES) return("approximate")
  ""
}
short_record_warning <- function(length, period, hours = TRUE, period_label = "peak period",
                                 has_p = FALSE, no_peak = FALSE) {
  cycles <- cycles_in_record(length, period)
  level <- short_record_level(cycles)
  if (!nzchar(level) || (no_peak && level != "indicative")) return("")
  c1 <- .num_text(cycles, 1)
  n_cycles <- paste(c1, if (c1 == "1") "cycle" else "cycles")
  label <- if (no_peak) "longest period tested" else period_label
  at <- paste0("the ", label, " (", .num_text(.js_number(period), 1), if (hours) " h" else "", ")")
  have <- if (hours) {
    d <- .num_text(.js_number(length) / 24, 1)
    paste0(d, if (d == "1") " day" else " days", " of data")
  } else "this record"
  verb <- if (hours) "is" else "holds"
  need <- paste0("Record at least ", SHORT_RECORD_RELIABLE_CYCLES,
                 " cycles for a period you can report.")
  if (no_peak) {
    return(paste0("Short recording: ", have, " ", verb, " only ", n_cycles, " of ", at,
                  ". With fewer than ", SHORT_RECORD_INDICATIVE_CYCLES,
                  " cycles, finding no peak does not show there is no rhythm. ", need))
  }
  if (level == "indicative") {
    return(paste0("Short recording: ", have, " ", verb, " only ", n_cycles, " of ", at,
                  ". With fewer than ", SHORT_RECORD_INDICATIVE_CYCLES,
                  " cycles the period should be read as indicative, not quantitative",
                  if (has_p) ", and a small p-value does not make it accurate" else "", ". ",
                  need))
  }
  paste0("Short recording: ", have, " ", verb, " ", n_cycles, " of ", at,
         ". Treat the period as approximate: estimates settle at about ",
         SHORT_RECORD_RELIABLE_CYCLES, " cycles or more.")
}
# RhythmicityAnalysis.svelte periodogramShortRecordNote: Chi-squared has its own warning from
# 3 to 7 cycles, so only the under-3-cycles step is added to it.
periodogram_short_record_note <- function(length, peak_period, method, hours = TRUE,
                                          has_p = FALSE) {
  if (identical(method, "Chi-squared") &&
      short_record_level(cycles_in_record(length, peak_period)) != "indicative") return("")
  short_record_warning(length, peak_period, hours = hours, has_p = has_p)
}
# inputSanityWarnings.js periodRangeTested / peakAtRangeEdgeWarning: the note for a peak at the
# first or last period searched (the true peak may lie outside the range), or "".
period_range_tested <- function(periods) {
  v <- suppressWarnings(as.numeric(unlist(periods)))
  v <- v[is.finite(v)]
  if (!length(v)) return(c(NaN, NaN))
  c(min(v), max(v))
}
peak_at_range_edge_warning <- function(period, lo, hi, hours = TRUE) {
  for (v in list(period, lo, hi)) {
    if (!(is.numeric(v) && length(v) == 1 && is.finite(v))) return("")
  }
  if (!(hi > lo)) return("")
  tol <- 1e-9 * max(1, abs(hi))
  if (!(period <= lo + tol) && !(period >= hi - tol)) return("")
  u <- if (hours) " h" else ""
  paste0("The peak (", .num_text(period, 2), u, ") is at the edge of the period range searched (",
         .num_text(lo, 2), " to ", .num_text(hi, 2), u,
         "), so the true peak may lie outside it. Widen the range.")
}
column_kind <- function(col) {
  type <- if (is.null(col)) NULL else col$type
  if (identical(type, "time")) return("time")
  if (identical(type, "category")) return("text")
  if (identical(type, "number") || identical(type, "bin")) return("number")
  "none"
}
input_kind_problems <- function(x_col, y_col, x_port = "x", y_port = "y") {
  x_kind <- column_kind(x_col); y_kind <- column_kind(y_col)
  given <- function(col) if (is.null(col) || is.null(col$name)) "" else as.character(col$name)
  x_given <- given(x_col); y_given <- given(y_col)
  x_name <- if (nzchar(x_given)) x_given else "The x column"
  y_name <- if (nzchar(y_given)) y_given else "The y column"
  if (x_kind == "text" && y_kind == "text") {
    short <- if (nzchar(x_given) && identical(x_given, y_given))
      paste0(x_name, " is a text column, so there are no numbers to analyse.")
    else paste0(x_name, " and ", y_name, " are text columns, so there are no numbers to analyse.")
    return(list(refusal = paste0(short, " Connect a time column to ", x_port,
                                 " and a number column to ", y_port, "."),
                warnings = character(0), short = short))
  }
  if (y_kind == "text") {
    short <- paste0(y_name, " is a text column, so there are no numbers to analyse.")
    return(list(refusal = paste0(short, " Connect a number column to ", y_port, "."),
                warnings = character(0), short = short))
  }
  if (x_kind == "text") {
    short <- paste0(x_name, " is a text column, so it cannot be the time axis.")
    return(list(refusal = paste0(short, " Connect a time column (or a number column) to ",
                                 x_port, "."),
                warnings = character(0), short = short))
  }
  if (y_kind == "time") {
    short <- paste0(y_name, " is a time column. Did you mean to connect it to ", x_port, "?")
    tail <- paste0("As wired, the clock times are being analysed as if they were ",
                   "measurements, so the numbers here are not a result.")
    rest <- if (x_kind == "number")
      paste0(" ", x_name, " looks like the measurements: connect it to ", y_port, ". ", tail)
    else paste0(" ", y_port, " needs the measurements (a number column). ", tail)
    return(list(refusal = "", warnings = paste0(short, rest), short = short))
  }
  list(refusal = "", warnings = character(0), short = "")
}

# utils/time/dstCountWarnings.js: what a zoned column's repeated and skipped hours
# say (a clean in-order repeat says nothing: that is what a DST-following logger writes).
.FIXED_OFFSET_ADVICE <- "This logger may not follow daylight saving: try a fixed offset."
.times_fall <- function(n) if (n == 1) "1 time falls" else paste0(.thousands(n), " times fall")
dst_count_warnings <- function(counts) {
  if (is.null(counts)) return(character(0))
  zone <- zone_label(counts$zone, bare = TRUE)
  out <- character(0)
  skipped <- if (is.null(counts$skipped)) 0 else counts$skipped
  unordered <- if (is.null(counts$unordered)) 0 else counts$unordered
  if (skipped > 0) {
    one <- skipped == 1
    out <- c(out, paste0(.times_fall(skipped), " in the hour skipped when daylight saving ",
      "began in ", zone, ", so ", if (one) "it does" else "they do", " not exist there; ",
      if (one) "it is" else "they are", " moved forward by the change (02:30 reads 03:30 ",
      "after a 1 h change). ", .FIXED_OFFSET_ADVICE))
  }
  if (unordered > 0) {
    one <- unordered == 1
    out <- c(out, paste0(.times_fall(unordered), " in the hour repeated when daylight ",
      "saving ended in ", zone, ", and ", if (one) "does" else "do", " not step back through ",
      "it in order, so ", if (one) "it" else "each", " is read as the earlier ",
      "(daylight-saving) time. ", .FIXED_OFFSET_ADVICE))
  }
  out
}
# A column is read many times in a run; its DST warnings are printed once per column per
# load, as the app warns once per column each time a session is loaded and the Python port
# once per Column object. Each new_column() carries its own `dst_warned` environment (shared
# by reference by every copy of that column list), so building the columns again (loading the
# session again in the same R process) warns again. A column list built by hand without one
# falls back to this process-wide registry.
.dst_warned <- new.env(parent = emptyenv())

# dstNotes.js clockPhaseDstWarning, or NULL.
clock_phase_dst_warning <- function(clock, changes, per_window = FALSE) {
  if (is.null(clock) || !length(changes)) return(NULL)
  zone <- zone_label(clock$named)
  what <- .dst_changes_text(changes, clock$named)
  if (per_window) {
    return(paste0("Daylight saving ", what, " in ", zone,
                  "; each window's clock time uses the offset in force at its centre."))
  }
  first <- changes[[1]]
  diff <- first$before - first$after
  paste0("Clock time uses the first sample's offset (", .offset_text(first$before), ", ", zone,
         ") for the whole record. Daylight saving ", what, ", so phases after it read ",
         .num_text(abs(diff) / 60, 2), " h ", if (diff > 0) "later" else "earlier",
         " than the local clock.")
}

# dstNotes.js actogramDstNote, or NULL.
actogram_dst_note <- function(clock, changes, start_time, period_hrs) {
  if (is.null(clock) || !length(changes)) return(NULL)
  period <- suppressWarnings(as.numeric(period_hrs))
  if (length(period) != 1 || !is.finite(period) || period <= 0) period <- 24
  first <- changes[[1]]
  k <- max(0, ceiling((first$at - start_time) / (period * 3600000)))
  local <- .zone_format(start_time + k * period * 3600000, "HH:mm", clock$zone)
  paste0("Daylight saving ", .dst_changes_text(changes, clock$named), " in ",
         zone_label(clock$named), ". Rows are ", .num_text(period, 4),
         " h of elapsed time, so rows after it start at ", local, " local time.")
}

# dstNotes.js binDstNote, or NULL.
bin_dst_note <- function(clock, changes, first_edge, step_hrs, bin_hrs) {
  if (is.null(clock) || !length(changes)) return(NULL)
  if (is.null(first_edge) || !is.finite(first_edge) || !isTRUE(step_hrs > 0)) return(NULL)
  step_ms <- step_hrs * 3600000
  moving <- NULL
  for (ch in changes) {
    rem <- (abs(ch$after - ch$before) * 60000) %% step_ms
    if (rem > 1e-6 && step_ms - rem > 1e-6) { moving <- ch; break }
  }
  if (is.null(moving)) return(NULL)
  k <- max(0, ceiling((moving$at - first_edge) / step_ms))
  local <- .zone_format(first_edge + k * step_ms, "HH:mm", clock$zone)
  size <- if (!is.null(bin_hrs) && is.finite(bin_hrs) && bin_hrs > 0) bin_hrs else step_hrs
  paste0("Daylight saving ", .dst_changes_text(list(moving), clock$named), " in ",
         zone_label(clock$named), ". Bins are ", .num_text(size, 4),
         " h of elapsed time, so bins after it start at ", local, " local time.")
}

# joinData.js joinZoneNotes: list(summary, warning) for Join Data's two time clocks.
join_zone_notes <- function(a, b, shift_b = 0) {
  if (is.null(a) || is.null(b) || isTRUE(a$legacy)) return(list(summary = "", warning = NULL))
  if (identical(a$named, "utc") && identical(b$named, "utc"))
    return(list(summary = "", warning = NULL))
  summary <- sprintf("Joined times are in A's zone (%s).", zone_label(a$named))
  if (identical(a$named, b$named)) return(list(summary = summary, warning = NULL))
  zones <- sprintf("A's times are in %s and B's in %s", zone_label(a$named), zone_label(b$named))
  shift <- suppressWarnings(as.numeric(shift_b))
  if (length(shift) != 1 || !is.finite(shift)) shift <- 0
  if (shift != 0) {
    return(list(summary = summary, warning = paste0(zones, "; each is read in its own zone, so ",
      "they already line up and the zones account for the difference: check the ",
      .js_num_str(shift), " h shift.")))
  }
  as_written <- if (isTRUE(b$wall)) "B" else if (isTRUE(a$wall)) "A" else NULL
  if (is.null(as_written)) return(list(summary = summary, warning = NULL))
  other <- if (as_written == "B") a$named else b$named
  list(summary = summary, warning = paste0(as_written, "'s times have no zone, so they are ",
    "read as UTC. If they were recorded in ", zone_label(other), " time, set ", as_written,
    "'s zone (in its column's Properties) and the two line up."))
}

# --- Time origin and phase reference (utils/phaseReference.js), matching the Python port ---
# The session's display time zone (appState.displayTimezone); the exported script sets it.
DISPLAY_TIMEZONE <- "utc"
.CLOCK_FALLBACK_WARNING <- paste0('Phase reference "Clock time of day" needs a time column as ',
                                  "x; phases are reported as hours since the first sample instead.")

wrap_to_period <- function(h, p) {
  if (!is.numeric(h) || length(h) != 1 || !is.finite(h) || !isTRUE(p > 0)) return(NaN)
  .js_mod(.js_mod(h, p) + p, p)
}
bathyphase <- function(acro, p) {
  if (!is.numeric(acro) || length(acro) != 1 || !is.finite(acro) || !isTRUE(p > 0)) return(NaN)
  wrap_to_period(acro + p / 2, p)
}
phase_angle_of_entrainment <- function(acro, ref = 0, p = 24) {
  if (!is.numeric(acro) || length(acro) != 1 || !is.finite(acro) || !isTRUE(p > 0)) return(NaN)
  r <- if (is.numeric(ref) && length(ref) == 1 && is.finite(ref)) ref else 0
  d <- wrap_to_period(acro - r, p)
  if (d > p / 2) d - p else d
}

time_origin_ms <- function(col, cols, raw_data) {
  if (is.null(col) || !identical(col$type, "time")) return(NULL)
  v <- suppressWarnings(as.numeric(unlist(col_data(col, cols, raw_data), use.names = FALSE)))
  v <- v[is.finite(v)]
  # (for a column of bin centres, the start of its first bin: binColumn.js)
  if (length(v)) min(v) - time_bin_lead_hours(col, cols) * 3600000 else NULL
}

# phaseReference.js fitTimeFrame: list(origin, out) (see the Python port).
fit_time_frame <- function(t_col, out_col, cols, raw_data) {
  in_origin <- time_origin_ms(t_col, cols, raw_data)
  origin <- in_origin; out <- NULL
  if (!is.null(out_col)) {
    if (identical(out_col$type, "time")) {
      if (!is.null(in_origin)) {
        v <- suppressWarnings(as.numeric(unlist(col_data(out_col, cols, raw_data))))
        out <- (v[is.finite(v)] - in_origin) / 3600000
      } else {
        origin <- time_origin_ms(out_col, cols, raw_data)
        h <- col_hours(out_col, cols, raw_data)
        out <- h[is.finite(h)]
      }
    } else {
      v <- col_data(out_col, cols, raw_data)
      out <- vapply(Filter(function(e) !.js_invalid(e), as.list(v)), .js_number, numeric(1))
    }
  }
  list(origin = origin, out = out)
}

clock_hour_of_day <- function(ms, zone = "utc") {
  if (is.null(ms) || !is.finite(ms)) return(NaN)
  lt <- .zoned_lt(ms, if (is.null(zone)) "utc" else zone)
  msec <- floor(ms) %% 1000
  lt$hour + lt$min / 60 + floor(lt$sec) / 3600 + msec / 3600000
}

resolve_phase_reference <- function(reference, origin_ms, zone = DISPLAY_TIMEZONE) {
  if (!identical(reference, "clock")) return(list(clock = FALSE, offsetHours = 0, warning = NULL))
  off <- if (is.null(origin_ms)) NaN else clock_hour_of_day(origin_ms, zone)
  if (!is.finite(off))
    return(list(clock = FALSE, offsetHours = 0, warning = .CLOCK_FALLBACK_WARNING))
  list(clock = TRUE, offsetHours = off, warning = NULL)
}
# phaseReferenceSupport.js resolveNodePhaseReference: clock time is hours after local midnight
# in the x column's CLOCK zone (column_clock: its own zone, or a legacy session's one zone), one
# offset at the first sample; a record crossing a daylight-saving change carries the app's
# warning (`per_window`, MovingAnalysis: each window uses its own offset).
# Given the `node`'s name, the warning is also printed, as the app shows it on the node.
node_phase_reference <- function(args, x_col, cols, raw_data, per_window = FALSE, node = NULL) {
  ref <- .node_phase_reference(args, x_col, cols, raw_data, per_window)
  if (!is.null(node)) node_warning(node, ref$warning)
  ref
}

.node_phase_reference <- function(args, x_col, cols, raw_data, per_window) {
  if (!identical(args$phaseReference, "clock")) return(resolve_phase_reference(NULL, NULL))
  clock <- column_clock(x_col, cols, raw_data)
  origin <- time_origin_ms(x_col, cols, raw_data)
  ref <- resolve_phase_reference("clock", origin, clock$zone)
  if (!isTRUE(ref$clock)) return(ref)
  v <- suppressWarnings(as.numeric(unlist(col_data(x_col, cols, raw_data), use.names = FALSE)))
  v <- v[is.finite(v)]
  end <- if (length(v)) max(v) else NULL
  changes <- clock_dst_changes(clock, origin, end)
  shifts <- isTRUE(per_window) && !isTRUE(clock$legacy) && !isTRUE(clock$wall) &&
    length(changes) > 0
  ref$zone <- clock$zone
  ref$originMs <- origin
  ref$perWindowZone <- if (shifts) clock$zone else NULL
  ref$warning <- clock_phase_dst_warning(clock, changes, per_window = shifts)
  ref
}

# phaseReferenceSupport.js windowClockOffsets: each window's clock offset (h), the first
# sample's plus how far the zone's offset at the window's centre has moved; NULL when every
# window keeps the one offset.
window_clock_offsets <- function(ref, centres_hrs) {
  if (is.null(ref) || !isTRUE(ref$clock) || is.null(ref$perWindowZone)) return(NULL)
  if (is.null(ref$originMs) || !is.finite(ref$originMs)) return(NULL)
  at0 <- zone_offset_minutes(ref$perWindowZone, ref$originMs)
  ref$offsetHours +
    (zone_offset_minutes(ref$perWindowZone, ref$originMs + centres_hrs * 3600000) - at0) / 60
}
apply_phase_reference <- function(h, ref, p) {
  if (is.null(ref) || !isTRUE(ref$clock)) return(h)
  if (!is.numeric(h) || !is.finite(h)) return(NaN)
  wrap_to_period(h + ref$offsetHours, p)
}
relabel_folded_profile <- function(bin_times, series, ref, p) {
  if (is.null(ref) || !isTRUE(ref$clock) || is.null(bin_times)) return(list(bin_times, series))
  sh <- vapply(bin_times, function(c) apply_phase_reference(c, ref, p), numeric(1))
  o <- order(sh, method = "radix")
  list(sh[o], lapply(series, function(a) a[o]))
}
nearest_phase_instant <- function(phase, p, centre) {
  if (!is.numeric(phase) || !is.finite(phase) || !isTRUE(p > 0) || !is.finite(centre)) return(NaN)
  phase + p * floor((centre - phase) / p + 0.5)
}

# cosinorAddons.js multiComponentWaveform (see the Python port).
multi_component_waveform <- function(M, harmonics, p) {
  nan <- list(amplitude = NaN, orthophase = NaN, bathyphase = NaN, max = NaN, min = NaN)
  if (!is.finite(M) || !isTRUE(p > 0) || !length(harmonics)) return(nan)
  N <- 2880; dt <- p / N; om <- 2 * pi / p
  t <- (0:(N - 1)) * dt
  y <- rep(M, N)
  for (h in harmonics) y <- y + h$beta * cos(h$k * om * t) + h$gamma * sin(h$k * om * t)
  i_max <- which.max(y); i_min <- which.min(y)
  refine <- function(i) {
    a <- y[((i - 2) %% N) + 1]; b <- y[i]; c <- y[(i %% N) + 1]
    den <- a - 2 * b + c
    d <- if (den != 0) 0.5 * (a - c) / den else 0
    off <- max(-0.5, min(0.5, d))
    list(t = wrap_to_period((i - 1 + off) * dt, p), v = b - 0.25 * (a - c) * off)
  }
  hi <- refine(i_max); lo <- refine(i_min)
  list(amplitude = (hi$v - lo$v) / 2, orthophase = hi$t, bathyphase = lo$t, max = hi$v,
       min = lo$v)
}

COSINOR_METRIC_KEYS <- c("period", "mesor", "amplitude", "amplitude_ciLow", "amplitude_ciHigh",
                         "acrophase_ciLow", "acrophase_ciHigh", "acrophase", "rsquared",
                         "pvalue", "perm_pvalue", "bathyphase", "phase_angle", "amplitude_h1",
                         "acrophase_h1", "bathyphase_h1")

# Cosinor.svelte cosinorCurveOutKeys: `<metric>_c<c>` for curves 2..Ncurves of a free-period
# fit, curve by curve; none with a fixed period (curve 1 is on the main ports).
COSINOR_CURVE_METRICS <- c("period", "amplitude", "acrophase", "bathyphase")
cosinor_curve_out_keys <- function(args) {
  if (isTRUE(args$useFixedPeriod)) return(character(0))
  n <- suppressWarnings(trunc(as.numeric(if (is.null(args$Ncurves)) NA else args$Ncurves)))
  if (length(n) != 1 || is.na(n) || n < 2) return(character(0))
  as.vector(t(outer(2:n, COSINOR_CURVE_METRICS, function(c, m) paste0(m, "_c", c))))
}

# Cosinor.svelte cosinorCurveMetrics: curves 2..Ncurves' period, amplitude, time of peak and
# of trough (each phase on its own curve's period, in the phase reference), NaN where the
# fit has no such curve.
.cosinor_curve_metrics <- function(free_res, args, phase_ref) {
  cs <- if (isTRUE(args$useFixedPeriod) || is.null(free_res)) list() else
    free_res$parameters$cosines
  out <- list()
  for (key in cosinor_curve_out_keys(args)) {
    parts <- strsplit(key, "_c", fixed = TRUE)[[1]]
    c <- as.integer(parts[2])
    cd <- if (c <= length(cs)) cs[[c]] else NULL
    w <- if (is.null(cd)) 0 else cd$frequency  # cycles per unit in this port
    period <- if (w) 1 / w else NaN
    peak <- if (w) -cd$phase / (2 * pi * w) else NaN
    out[[key]] <- switch(parts[1],
      period = period,
      amplitude = if (is.null(cd)) NaN else cd$amplitude,
      acrophase = apply_phase_reference(wrap_to_period(peak, period), phase_ref, period),
      bathyphase = apply_phase_reference(bathyphase(peak, period), phase_ref, period))
  }
  out
}

# Cosinor.svelte cosinorAR1OutKeys / cosinorAR1Metrics: phi, its SE, log-likelihood and AIC
# of the AR(1) fit (fixed period, ar1Errors on); NaN without an AR(1) fit.
COSINOR_AR1_METRIC_KEYS <- c("ar1_phi", "ar1_phi_se", "loglik", "aic")
cosinor_ar1_out_keys <- function(args) {
  if (isTRUE(args$useFixedPeriod) && isTRUE(args$ar1Errors)) COSINOR_AR1_METRIC_KEYS
  else character(0)
}
.cosinor_ar1_metrics <- function(fixed_res, args) {
  a <- fixed_res$ar1
  src <- c(ar1_phi = "phi", ar1_phi_se = "SE_phi", loglik = "logLik", aic = "aic")
  out <- list()
  for (key in cosinor_ar1_out_keys(args)) out[[key]] <- if (is.null(a)) NaN else a[[src[[key]]]]
  out
}

# Cosinor.svelte cosinorMetrics (see the Python port cosinor_metrics).
cosinor_metrics <- function(fixed_res, free_res, args, phase_ref) {
  use_fixed <- isTRUE(args$useFixedPeriod)
  fp <- as.numeric(if (is.null(args$fixedPeriod)) 24 else args$fixedPeriod)
  ref_hrs <- if (is.null(args$referenceHrs)) 0 else args$referenceHrs
  period <- NaN; mesor <- NaN; amp <- NaN; rsq <- NaN; acro <- NaN; overall <- NULL; h1 <- NULL
  if (use_fixed && !is.null(fixed_res)) {
    period <- fp; mesor <- fixed_res$M
    h1 <- if (length(fixed_res$harmonics)) fixed_res$harmonics[[1]] else NULL
    amp <- if (is.null(h1)) NaN else h1$amplitude
    acro <- if (is.null(h1)) NaN else h1$acrophase_hrs
    rsq <- fixed_res$R2
    if (length(fixed_res$harmonics) > 1)
      overall <- multi_component_waveform(mesor, fixed_res$harmonics, period)
  } else if (!is.null(free_res)) {
    c1 <- if (length(free_res$parameters$cosines)) free_res$parameters$cosines[[1]] else NULL
    w <- if (is.null(c1)) 0 else c1$frequency
    period <- if (w) 1 / w else NaN
    mesor <- free_res$parameters$O
    amp <- if (is.null(c1)) NaN else c1$amplitude
    if (!is.null(c1) && w) acro <- -c1$phase / (2 * pi * w)
    rsq <- free_res$rSquared
  }
  rf <- function(h) apply_phase_reference(h, phase_ref, period)
  acro_h1 <- rf(wrap_to_period(acro, period))
  bathy_h1 <- rf(bathyphase(acro, period))
  peak <- if (!is.null(overall)) overall$orthophase else acro
  peak_ref <- if (isTRUE(phase_ref$clock)) peak + phase_ref$offsetHours else peak
  ci_a <- if (use_fixed && !is.null(h1)) h1$CI_A else NULL
  ci_p <- if (use_fixed && !is.null(h1)) h1$CI_acrophase else NULL
  c(list(period = period, mesor = mesor,
       amplitude = if (!is.null(overall)) overall$amplitude else amp,
       acrophase = if (!is.null(overall)) rf(overall$orthophase) else acro_h1,
       bathyphase = if (!is.null(overall)) rf(overall$bathyphase) else bathy_h1,
       phase_angle = phase_angle_of_entrainment(peak_ref, ref_hrs, period),
       amplitude_h1 = amp, acrophase_h1 = acro_h1, bathyphase_h1 = bathy_h1,
       amplitude_ciLow = if (is.null(ci_a)) NaN else ci_a[1],
       amplitude_ciHigh = if (is.null(ci_a)) NaN else ci_a[2],
       acrophase_ciLow = if (is.null(ci_p)) NaN else rf(wrap_to_period(ci_p[1], period)),
       acrophase_ciHigh = if (is.null(ci_p)) NaN else rf(wrap_to_period(ci_p[2], period)),
       rsquared = rsq,
       pvalue = if (use_fixed && !is.null(fixed_res)) fixed_res$pF else NaN,
       perm_pvalue = NaN),
    .cosinor_curve_metrics(free_res, args, phase_ref),
    .cosinor_ar1_metrics(fixed_res, args))
}

# Port of Cosinor.svelte (matching the Python port): output x from the input's minimum time
# (fit_time_frame, STAT-19), metrics from cosinor_metrics (FIT-9, FIT-13).
# Free-parameter count of a waveform fit under its options (utils/fitMinPoints.js
# fitModelParameters): cosinor fixed 1 + 2 per harmonic, free 1 + 3 per curve; rectangular
# 3 + steepness, period and duty cycle unless fixed; double logistic 4 + k1 and k2 unless
# fixed + the period when periodic and not fixed. NULL for another model.
.fit_param_count <- function(model, o) {
  pos_int <- function(v) {
    n <- suppressWarnings(trunc(as.numeric(if (is.null(v)) NA else v)))
    if (length(n) != 1 || is.na(n) || n == 0) n <- 1
    max(1, n)
  }
  if (identical(model, "cosinor")) {
    if (isTRUE(o$useFixedPeriod)) return(1 + 2 * pos_int(o$nHarmonics))
    return(1 + 3 * pos_int(o$Ncurves))
  }
  if (identical(model, "rectangular")) {
    # (!x) in parentheses: R's `!` binds LOWER than `+`, so `3 + !a + !b` is `3 + !(a + !b)`.
    return(3 + (!isTRUE(o$fixKappa)) + (!isTRUE(o$fixOmega)) + (!isTRUE(o$fixDutyCycle)))
  }
  if (identical(model, "doublelogistic")) {
    free_period <- !identical(o$periodic, FALSE) && !isTRUE(o$fixPeriod)
    return(4 + (!isTRUE(o$fixK1)) + (!isTRUE(o$fixK2)) + free_period)
  }
  NULL
}

# Fewest rows with both x and y a waveform fit can be fitted to: parameters + 1
# (utils/fitMinPoints.js fitMinPoints, the Cosinor and Fit waveform model rule).
.fit_min_points <- function(model, o) {
  n <- .fit_param_count(model, o)
  if (is.null(n)) 0 else n + 1
}

# Fewest rows with both x and y a cosinor can be fitted to: parameters + 1.
# Fixed period: 1 + 2 per harmonic; free period: 1 + 3 per curve.
.cosinor_min_points <- function(use_fixed, n_harmonics, n_curves) {
  .fit_min_points("cosinor", list(useFixedPeriod = isTRUE(use_fixed),
                                  nHarmonics = n_harmonics, Ncurves = n_curves))
}

tp_cosinor <- function(args, env) {
  x_in <- if (is.null(args$xIN)) -1 else args$xIN
  y_ins <- id_list(args$yIN)
  if (x_in == -1 || is.null(env$cols[[as.character(x_in)]]) || !length(y_ins)) return(FALSE)
  # A node saved without Ncurves gets the app's default, one curve (an explicit 0 fits nothing).
  n_curves <- as.integer(if (is.null(args$Ncurves)) 1 else args$Ncurves)
  use_fixed <- isTRUE(args$useFixedPeriod)
  # evaluateCosinor canRunBase: a free-period fit needs at least one curve (the app fits
  # nothing with Ncurves 0).
  if (!use_fixed && (length(n_curves) != 1 || is.na(n_curves) || n_curves < 1)) return(FALSE)
  fixed_period <- as.numeric(if (is.null(args$fixedPeriod)) 24 else args$fixedPeriod)
  n_h <- as.integer(if (is.null(args$nHarmonics)) 1 else args$nHarmonics)
  alpha <- as.numeric(if (is.null(args$alpha)) 0.05 else args$alpha)
  # AR(1) errors (fit_cosinor_ar1) apply to the fixed-period fit only.
  ar1 <- use_fixed && isTRUE(args$ar1Errors)
  x_col <- env$cols[[as.character(x_in)]]
  t <- t_for_col(x_col, env$cols, env$raw_data)
  # Column or sequence output x (resolve_output_x, outputXSequence.js).
  fr <- resolve_output_x(x_col, args, env$cols, env$raw_data)
  phase_ref <- node_phase_reference(args, x_col, env$cols, env$raw_data, node = "Cosinor")

  any_valid <- FALSE; curves <- list(); metrics <- list()
  failed <- character(0)  # fitted but the fit failed: the app writes an empty curve for these
  # Every curve on ONE x (Cosinor.svelte curveX): the output x when set, else the rows where
  # x is valid, shared by every series.
  curve_x <- if (!is.null(fr$out)) fr$out else
    vapply(Filter(function(v) !.js_invalid(v), as.list(t)), .js_number, numeric(1))
  for (y_id in y_ins) {
    yk <- as.character(y_id)
    if (is.null(env$cols[[yk]])) next
    pr <- .pgram_pairs(t, col_data(env$cols[[yk]], env$cols, env$raw_data))
    tt <- pr$t; yy <- pr$y
    # Too few rows with both x and y for the model (p parameters need p + 1 points):
    # no fit, as the JS node (cosinorTooFewPointsWarning in Cosinor.svelte).
    if (length(tt) < .cosinor_min_points(use_fixed, n_h, n_curves)) next
    fixed_res <- NULL; free_res <- NULL
    if (use_fixed) {
      fixed_res <- if (ar1) fit_cosinor_ar1(tt, yy, fixed_period, n_h, alpha) else
        fit_cosinor_fixed(tt, yy, fixed_period, n_h, alpha)
      # An AR(1) refusal (repeated x, phi running to 1) is no fit, as in the app.
      if (!is.null(fixed_res$refusal)) fixed_res <- NULL
      res <- fixed_res
    } else {
      free_res <- fit_cosine_curves(tt, yy, n_curves,
                        if (is.null(args$minPeriod)) FREE_PERIOD_DEFAULTS$minPeriod else args$minPeriod,
                        if (is.null(args$maxPeriod)) FREE_PERIOD_DEFAULTS$maxPeriod else args$maxPeriod)
      res <- free_res
    }
    if (is.null(res)) {
      failed <- c(failed, yk)
      next
    }
    params <- if (!is.null(res$harmonics)) res else res$parameters
    xs <- curve_x
    metrics[[yk]] <- cosinor_metrics(fixed_res, free_res, args, phase_ref)
    # The optional permutation test (Cosinor.svelte permOptions: this node's own fit), run
    # only when its port is written (wired, with the x output), since refits can be slow.
    if (.perm_truthy(args$permuteTest) && out_id(args, "perm_pvalue") != -1 &&
        out_id(args, "cosinorx") != -1) {
      perm_opts <- list(useFixedPeriod = use_fixed, fixedPeriod = fixed_period,
                        nHarmonics = n_h, Ncurves = if (is.na(n_curves) || n_curves == 0) 1
                                                    else n_curves,
                        alpha = alpha, minPeriod = args$minPeriod, maxPeriod = args$maxPeriod)
      metrics[[yk]]$perm_pvalue <- fit_permutation_pvalue(
        tt, yy, "cosinor", perm_opts, args, label = paste("Cosinor, column", yk))$pValue
    }
    # preProcesses on the fitted curve only (Cosinor.svelte, before writing).
    curves[[yk]] <- list(x = xs, y = apply_output_pre_processes(
      evaluate_cosinor_at_points(params, xs), args, env))
    # Residuals (Cosinor.svelte writeCosinorOutputs): only with the x output wired; the model
    # evaluated at every input x (fixed period: the full model, mesor included, v82.11).
    rid <- out_id(args, paste0("resid_", y_id))
    if (rid != -1 && out_id(args, "cosinorx") != -1) {
      set_col(env, env$cols, rid,
              .fit_residuals(function(p) evaluate_cosinor_at_points(params, p), t,
                             col_data(env$cols[[yk]], env$cols, env$raw_data)),
              type = "number")
    }
    any_valid <- TRUE
  }
  # writeCosinorOutputs writes nothing without the x output wired. The x is the FIRST y
  # result's by Object.keys order (the smallest column id), not the first y wired; each y's
  # curve is its own (its own valid x when no output x is set).
  if (any_valid && out_id(args, "cosinorx") != -1) {
    xs <- curves[[.js_first_key(names(curves))]]$x
    if (!is.null(fr$origin)) set_col(env, env$cols, out_id(args, "cosinorx"),
                                     fr$origin + xs * 3600000, type = "time")
    else set_col(env, env$cols, out_id(args, "cosinorx"), xs, type = "number")
    for (yk in names(curves)) {
      yo <- out_id(args, paste0("cosinory_", yk))
      if (yo == -1) yo <- out_id(args, "cosinory")
      set_col(env, env$cols, yo, curves[[yk]]$y, type = "number")
    }
    # A series whose fit failed has no curve: the app writes it empty (no stale curve), and
    # no pre-process runs on it.
    for (yk in failed) {
      yo <- out_id(args, paste0("cosinory_", yk))
      if (yo == -1) yo <- out_id(args, "cosinory")
      set_col(env, env$cols, yo, numeric(0), type = "number")
    }
    empty <- cosinor_metrics(NULL, NULL, args, phase_ref)
    for (key in c(COSINOR_METRIC_KEYS, cosinor_curve_out_keys(args), cosinor_ar1_out_keys(args))) {
      v <- vapply(y_ins, function(y) {
        m <- metrics[[as.character(y)]]
        x <- if (is.null(m)) empty[[key]] else m[[key]]
        if (is.null(x)) NaN else as.numeric(x)
      }, numeric(1))
      set_col(env, env$cols, out_id(args, key), v, type = "number")
    }
  }
  any_valid
}

# ---------------------------------------------------------------------------
# Non-parametric rest-activity variables and the average daily profile
# ---------------------------------------------------------------------------

# JS Math.round rounds half toward +Inf; R's round() is banker's rounding (half to even).
# The difference decides an epoch count at exactly .5 and shifts every bin after it.
js_round <- function(v) floor(v + 0.5)

# Fold a series onto one period and take the per-bin mean and SEM.
# Mirrors src/lib/utils/averageProfile.js::averageDailyProfile.
# `origin`: the fold origin (NULL = the earliest valid sample); the node passes the record's
# start, the first valid time of its x column (AverageProfile.svelte, study 47).
compute_average_profile <- function(t, y, period = 24, n_bins = 24, origin = NULL) {
  n_bins <- as.integer(n_bins)
  if (!(period > 0) || !(n_bins >= 1)) {
    return(list(bin_centres = numeric(0), profile = numeric(0),
                sem = numeric(0), n = integer(0)))
  }
  bin_width <- period / n_bins
  bin_centres <- (seq_len(n_bins) - 1) * bin_width + bin_width / 2
  len <- min(length(t), length(y))
  ti <- suppressWarnings(as.numeric(unlist(t, use.names = FALSE))[seq_len(len)])
  yi <- suppressWarnings(as.numeric(unlist(y, use.names = FALSE))[seq_len(len)])
  ok <- is.finite(ti) & is.finite(yi)
  ti <- ti[ok]; yi <- yi[ok]
  profile <- rep(NA_real_, n_bins); sem <- rep(NA_real_, n_bins); n <- integer(n_bins)
  if (!length(ti)) return(list(bin_centres = bin_centres, profile = profile,
                               sem = sem, n = n, t0 = NaN))
  t0 <- if (is.numeric(origin) && length(origin) == 1 && is.finite(origin)) origin else min(ti)
  # averageProfile.js: bin k on the grid from t0 is phase bin k mod n_bins of day
  # floor(k / n_bins); a sample within 0.25 of the sampling step (or bin) below an edge is
  # snapped into the bin that starts there (guard.rounded-times, 2026-12-03).
  step <- sampling_step(ti)
  snap <- 1e-9 + if (is.finite(step) && step > 0) 0.25 * min(step, bin_width) / bin_width else 0
  kk <- floor((ti - t0) / bin_width + snap)
  b <- (kk %% n_bins) + 1
  # FIT-12: the SEM is across DAYS. Each day's samples in a bin are averaged first (repeated
  # measures of one day, not replicates; Hurlbert 1984), then the profile is the mean of the
  # day means and the SEM their SD / sqrt(days); n = days.
  day <- floor(kk / n_bins)
  n_samples <- integer(n_bins)
  for (k in seq_len(n_bins)) {
    in_bin <- b == k
    n_samples[k] <- sum(in_bin)
    if (!n_samples[k]) next
    day_means <- vapply(split(yi[in_bin], factor(day[in_bin], levels = unique(day[in_bin]))),
                        mean, numeric(1))
    n[k] <- length(day_means)
    m <- mean(day_means)
    profile[k] <- m
    if (n[k] >= 2) sem[k] <- sqrt(sum((day_means - m)^2) / (n[k] - 1)) / sqrt(n[k])
  }
  list(bin_centres = bin_centres, profile = profile, sem = sem, n = n,
       nSamples = n_samples, t0 = t0)
}

# IS, IV, RA, M10/L5 and their onsets. Port of src/lib/utils/npcra.js
# (van Someren et al. 1999, Chronobiol Int 16(4):505-518). full_days keeps floor(epochs / p)
# whole periods of epochs from the first sample, as nparACT's fulldays = TRUE (Blume, Santhi &
# Schabus 2016, MethodsX 3:430-435; nparACT_base.R 0.9.1); a record shorter than one period
# is used whole (fullDaysKept 0).
# An empty epoch takes no part in any count: IS divides by the profile bins that hold data.
# With an epoch finer than the sampling step (npcra.js, EPOCH FINER THAN THE SAMPLING) IV's
# successive pairs are consecutive populated epochs no sample was skipped between, the grid
# runs one sampling step past the last sample, and an onset is its window's first populated
# bin, so a regular record scores as with an epoch equal to its sampling step.
# day_origin / min_valid_hours / min_valid_days (npcra.js, DAYS and VALID DAYS): with a day
# origin (hours of t) the epoch grid is laid on the day boundaries and full days run between
# boundaries; a day with fewer valid hours (valid samples x sampling step, at most the hours the
# record covers of it) than min_valid_hours is excluded (its epochs missing: no part in the
# profile, the variances or any IV pair); fewer than min_valid_days kept days refuse (every
# statistic NaN, refused TRUE). Onsets and bin centres are hours after phaseOrigin (t0 without
# a day origin).
compute_npcra <- function(t, y, epoch_hours = 1, period = 24,
                          m_window = 10, l_window = 5, full_days = FALSE,
                          day_origin = NULL, min_valid_hours = 0, min_valid_days = 0,
                          bin_lead = 0) {
  d_origin <- if (is.numeric(day_origin) && length(day_origin) == 1 && is.finite(day_origin))
    day_origin else NULL
  mvh <- if (is.numeric(min_valid_hours) && length(min_valid_hours) == 1 &&
             isTRUE(min_valid_hours > 0)) min_valid_hours else 0
  mvd <- if (is.numeric(min_valid_days) && length(min_valid_days) == 1 &&
             isTRUE(min_valid_days > 0)) floor(min_valid_days) else 0
  if (!(epoch_hours > 0) || !(period > 0)) return(NULL)
  len <- min(length(t), length(y))
  tf <- suppressWarnings(as.numeric(unlist(t, use.names = FALSE))[seq_len(len)])
  yf <- suppressWarnings(as.numeric(unlist(y, use.names = FALSE))[seq_len(len)])
  keep <- is.finite(tf)          # y may be NA and still contribute an epoch slot
  tf <- tf[keep]; yf <- yf[keep]
  if (!length(tf)) return(NULL)
  ord <- order(tf); tf <- tf[ord]; yf <- yf[ord]

  # A series of bin centres starts at the start of its first bin, `bin_lead` earlier.
  t0 <- tf[1] - (if (is.numeric(bin_lead) && length(bin_lead) == 1 && is.finite(bin_lead) &&
                     bin_lead > 0) bin_lead else 0)
  t_end <- tf[length(tf)]
  e <- epoch_hours
  # The 1e-9 slack matches the Python: without it a span that is an exact multiple of the
  # epoch gains a spurious final epoch through floating-point drift.
  dt <- sampling_step(tf)
  finer <- isTRUE(dt > 0) && e < dt * (1 - 0.01)
  p <- max(1, js_round(period / e))
  # The grid starts at the first sample, or on the day-boundary grid (npcra.js, DAYS).
  # Snap slack in epochs (npcra.js, ROUNDED TIMES): a sample less than 0.25 of the sampling
  # step (or of the epoch, if shorter) below an epoch edge belongs to the epoch starting there.
  snap <- 1e-9 + (if (isTRUE(dt > 0)) 0.25 * min(dt, e) / e else 0)
  grid_start <- t0; off <- 0
  if (!is.null(d_origin)) {
    j0 <- floor((t0 - d_origin) / e + snap)
    grid_start <- d_origin + j0 * e
    off <- ((j0 %% p) + p) %% p
  }
  n_grid <- max(1, floor((t_end - grid_start) / e + snap) + 1,
                if (finer) ceiling((t_end - grid_start + dt) / e - snap) else 0)
  ssum <- numeric(n_grid); cnt <- integer(n_grid)
  t_sum <- numeric(n_grid)       # sample times per epoch (hours after t0), for its mean time
  # Snap to the epoch grid before flooring: a non-integer epoch (1/24 for a
  # day-unit axis) makes (tf - t0) / e land at 11.999999... for an exact bin edge.
  # Rounded stored times use the same snap (npcra.js, ROUNDED TIMES).
  k <- pmin(pmax(floor((tf - grid_start) / e + snap), 0), n_grid - 1) + 1
  for (i in seq_along(tf)) {
    # Only a MISSING value is skipped; +-Inf is a value to the JS (isInvalidValue keeps it).
    if (is.na(yf[i])) next
    ssum[k[i]] <- ssum[k[i]] + yf[i]
    cnt[k[i]] <- cnt[k[i]] + 1
    t_sum[k[i]] <- t_sum[k[i]] + (tf[i] - t0)
  }
  # Full days: the whole days inside the grid (npcra.js, FULL DAYS and DAYS); without a day
  # origin off is 0 and these are floor(n_grid / p) whole periods from the first sample.
  first_full <- if (off == 0) 0 else 1
  last_full <- floor((n_grid + off) / p) - 1
  whole_days <- max(0, last_full - first_full + 1)
  full_days_kept <- if (isTRUE(full_days)) whole_days else NULL
  cut <- !is.null(full_days_kept) && full_days_kept >= 1
  k_lo <- if (cut) first_full * p - off else 0       # 0-based first epoch used
  n_slice <- if (cut) whole_days * p else n_grid

  # The days the grid touches, and which are kept (npcra.js, VALID DAYS). 0-based epochs.
  day_of <- function(k0) floor((k0 + off) / p)
  n_days <- day_of(n_grid - 1) + 1
  days <- vector("list", n_days)
  status_of <- character(n_days)
  for (d in seq_len(n_days) - 1) {
    a <- max(0, d * p - off); b <- min(n_grid, (d + 1) * p - off)
    idx <- seq_len(b - a) + a                       # 1-based epochs a..b-1
    samples <- sum(cnt[idx]); populated <- sum(cnt[idx] > 0)
    hours <- (b - a) * e
    valid_hours <- if (isTRUE(dt > 0)) min(hours, samples * dt) else populated * e
    in_slice <- a >= k_lo && b <= k_lo + n_slice
    status <- if (!in_slice) "partial"
              else if (mvh > 0 && valid_hours < mvh - 1e-9) "hours" else "kept"
    status_of[d + 1] <- status
    days[[d + 1]] <- list(start = grid_start + a * e, hours = hours, validHours = valid_hours,
                          status = status, a = a, b = b)
  }
  days_kept <- sum(status_of == "kept")
  g_idx <- k_lo + seq_len(n_slice)                  # 1-based grid epochs used
  keep_epoch <- status_of[day_of(g_idx - 1) + 1] == "kept"
  x <- ifelse(cnt[g_idx] > 0 & keep_epoch, ssum[g_idx] / cnt[g_idx], NA_real_)
  n_epochs <- sum(vapply(days, function(dd) if (dd$status == "kept") dd$b - dd$a else 0,
                         numeric(1)))
  phase_origin <- if (is.null(d_origin)) t0 else grid_start - off * e
  day_rows <- lapply(days, function(dd) dd[c("start", "hours", "validHours", "status")])
  bin_centres <- (seq_len(p) - 1) * e + e / 2
  if ((mvd > 0 && days_kept < mvd) || (any(status_of == "hours") && !any(is.finite(x)))) {
    return(list(IS = NaN, IV = NaN, RA = NaN, M10 = NaN, L5 = NaN,
                M10onset = NaN, L5onset = NaN, profile = rep(NaN, p), bin_centres = bin_centres,
                n = 0, p = p, n_epochs = n_epochs, missingEpochFraction = NaN, t0 = t0,
                fullDaysKept = full_days_kept, droppedEpochs = n_grid - n_slice,
                samplingInterval = dt, pValid = 0, refused = TRUE,
                days = day_rows, daysKept = days_kept, phaseOrigin = phase_origin))
  }

  valid <- x[is.finite(x)]
  nn <- length(valid)
  if (!nn) return(NULL)
  xbar <- mean(valid)
  overall_ss <- sum((valid - xbar)^2)

  p_sum <- numeric(p); p_cnt <- integer(p)
  phase0 <- k_lo + off
  for (kk in seq_len(n_slice)) {
    if (!is.finite(x[kk])) next
    # Epoch kk-1 sits at its day's bin (kk-1 + phase0) mod p of the folded profile; computing
    # it through (k*e) %% period / e reintroduces floating-point error for non-integer e.
    h <- (kk - 1 + phase0) %% p
    p_sum[h + 1] <- p_sum[h + 1] + x[kk]
    p_cnt[h + 1] <- p_cnt[h + 1] + 1
  }
  profile <- ifelse(p_cnt > 0, p_sum / p_cnt, NA_real_)

  # IS: between-bin sum of squares, each bin weighted by its epochs, over the total
  # (npcra.js, EMPTY EPOCHS); the published n/p weighting when every bin is full.
  ok <- is.finite(profile)
  prof_ss <- sum(p_cnt[ok] * (profile[ok] - xbar)^2)
  p_valid <- sum(ok)
  IS <- if (overall_ss > 0) prof_ss / overall_ss else NA_real_

  # IV: mean squared successive difference over the valid successive pairs, over the variance
  # (Witting et al. 1990); with no gaps the pairs are nn - 1, the textbook formula. Dividing by
  # nn - 1 regardless biased IV low with missing epochs (FIT-8, npcra.js). A pair is two
  # adjacent epochs; with an epoch finer than the sampling, also two populated epochs no
  # sample was skipped between.
  diff_ss <- 0; n_pairs <- 0; prev <- 0
  for (kk in seq_len(n_slice)) {
    if (!is.finite(x[kk])) next
    g <- k_lo + kk; gp <- k_lo + prev
    if (prev > 0 && (kk - prev == 1 ||
        (finer && t_sum[g] / cnt[g] - t_sum[gp] / cnt[gp] <= 1.5 * dt))) {
      diff_ss <- diff_ss + (x[kk] - x[prev])^2
      n_pairs <- n_pairs + 1
    }
    prev <- kk
  }
  IV <- if (overall_ss > 0 && n_pairs > 0) (diff_ss / n_pairs) / (overall_ss / nn) else NA_real_

  # Circular rolling window over the folded profile: M10 is the highest-mean 10 h block,
  # L5 the lowest 5 h, and the onset is where that block starts.
  roll <- function(width_hours, better) {
    w <- min(p, max(1, js_round(width_hours / e)))
    best_val <- NA_real_; best_start <- 0
    for (st in seq_len(p) - 1) {
      idx <- ((st + seq_len(w) - 1) %% p) + 1
      v <- profile[idx]
      v <- v[is.finite(v)]
      if (!length(v)) next
      m <- mean(v)
      if (is.na(best_val) || better(m, best_val)) { best_val <- m; best_start <- st }
    }
    # The onset is the window's first bin that holds data (npcra.js).
    first <- best_start
    if (!is.na(best_val)) {
      for (j in seq_len(w) - 1) {
        if (is.finite(profile[((best_start + j) %% p) + 1])) {
          first <- (best_start + j) %% p
          break
        }
      }
    }
    list(value = best_val, onset = first * e)
  }
  m10 <- roll(m_window, function(a, b) a > b)
  l5 <- roll(l_window, function(a, b) a < b)
  denom <- m10$value + l5$value
  RA <- if (is.finite(denom) && denom != 0) (m10$value - l5$value) / denom else NA_real_

  fillable <- if (finer) min(n_epochs, n_epochs * e / dt) else n_epochs
  list(IS = IS, IV = IV, RA = RA, M10 = m10$value, L5 = l5$value,
       M10onset = m10$onset, L5onset = l5$onset,
       profile = profile, bin_centres = bin_centres,
       n = nn, p = p, n_epochs = n_epochs,
       missingEpochFraction = max(0, (fillable - nn) / fillable), t0 = t0,
       fullDaysKept = full_days_kept, droppedEpochs = n_grid - n_slice,
       samplingInterval = dt, pValid = p_valid, refused = FALSE,
       days = day_rows, daysKept = days_kept, phaseOrigin = phase_origin)
}

tp_averageprofile <- function(args, env) {
  x_in <- if (is.null(args$xIN)) -1 else args$xIN
  y_ins <- id_list(args$yIN)
  if (x_in == -1 || is.null(env$cols[[as.character(x_in)]]) || !length(y_ins)) return(FALSE)
  period <- as.numeric(if (is.null(args$period)) 24 else args$period)
  n_bins <- as.integer(if (is.null(args$nBins)) 24 else args$nBins)
  x_data <- t_for_col(env$cols[[as.character(x_in)]], env$cols, env$raw_data)
  phase_ref <- node_phase_reference(args, env$cols[[as.character(x_in)]], env$cols, env$raw_data,
                                    node = "Average Profile")
  centres <- NULL; any_valid <- FALSE
  # One fold origin for every series: the record's start, the first valid time of the x
  # column (AverageProfile.svelte; study 47, guard.multi-input-independence).
  xv <- suppressWarnings(as.numeric(unlist(x_data, use.names = FALSE)))
  # (A series of bin centres starts at the start of its first bin: binColumn.js.)
  origin <- if (any(is.finite(xv)))
    min(xv[is.finite(xv)]) -
      bin_series_lead(env$cols[[as.character(x_in)]], env$cols, min(xv[is.finite(xv)]))
  else NULL
  for (y_id in y_ins) {
    yk <- as.character(y_id)
    if (is.null(env$cols[[yk]])) next
    res <- compute_average_profile(x_data, col_data(env$cols[[yk]], env$cols, env$raw_data),
                                   period, n_bins, origin)
    if (!length(res$bin_centres)) next
    if (isTRUE(phase_ref$clock) && is.finite(res$t0)) {
      # Clock time (FIT-9): bin times are hours after the fold origin (t0).
      rl <- relabel_folded_profile(res$bin_centres, list(res$profile, res$sem, res$n),
                                   list(clock = TRUE, offsetHours = phase_ref$offsetHours + res$t0),
                                   period)
      res$bin_centres <- rl[[1]]
      res$profile <- rl[[2]][[1]]; res$sem <- rl[[2]][[2]]; res$n <- rl[[2]][[3]]
    }
    if (is.null(centres)) {
      centres <- res$bin_centres
      set_col(env, env$cols, out_id(args, "avgprofx"), centres, type = "number")
    }
    y_out <- out_id(args, paste0("avgprof_", y_id))
    if (y_out == -1) y_out <- out_id(args, "avgprof")
    set_col(env, env$cols, y_out, res$profile, type = "number")
    sem_out <- out_id(args, paste0("avgprofsem_", y_id))
    if (sem_out == -1) sem_out <- out_id(args, "avgprofsem")
    set_col(env, env$cols, sem_out, res$sem, type = "number")
    if (any(res$n > 0)) any_valid <- TRUE
  }
  any_valid
}

# --- Day start and valid-day rule (utils/npcraDays.js, tableProcesses/npcraDaySupport.js) ---

# npcraDays.js parseDayStartTime: "06:30" (or "6:30", "06:30:00") as hours, else NaN.
parse_day_start_time <- function(text) {
  txt <- if (is.null(text) || length(text) != 1 || is.na(text)) "" else as.character(text)
  m <- regmatches(txt, regexec("^\\s*(\\d{1,2}):(\\d{2})(?::(\\d{2}))?\\s*$", txt, perl = TRUE))[[1]]
  if (!length(m)) return(NaN)
  h <- as.numeric(m[2]); mi <- as.numeric(m[3])
  sec <- if (length(m) >= 4 && nzchar(m[4])) as.numeric(m[4]) else 0
  if (h > 23 || mi > 59 || sec > 59) return(NaN)
  h + mi / 60 + sec / 3600
}

# npcraDays.js dayStartHour.
day_start_hour <- function(day_start, day_start_time) {
  if (identical(day_start, "midnight")) return(0)
  if (identical(day_start, "noon")) return(12)
  if (identical(day_start, "clock")) return(parse_day_start_time(day_start_time))
  NaN
}

# npcraDays.js resolveDayOrigin: list(origin, warning). `origin` is a day boundary in the hours
# of the x the node folds (hours since origin_ms for a time x, raw x otherwise), the last one at
# or before the first sample on the local wall clock of `zone`; NULL = the first sample.
resolve_day_origin <- function(day_start, day_start_time, is_time, origin_ms = NULL, zone = "utc") {
  if (is.null(day_start) || !(day_start %in% c("midnight", "noon", "clock")))
    return(list(origin = NULL, warning = NULL))
  h <- day_start_hour(day_start, day_start_time)
  if (!is.finite(h)) {
    shown <- if (is.null(day_start_time)) "" else as.character(day_start_time)
    return(list(origin = NULL, warning = paste0('The day start time "', shown,
      '" is not a time of day (hh:mm), so days start at the first sample.')))
  }
  if (!isTRUE(is_time)) return(list(origin = h, warning = NULL))
  if (is.null(origin_ms) || !is.finite(origin_ms)) return(list(origin = NULL, warning = NULL))
  wall0 <- instant_to_wall_clock(origin_ms, zone)
  wall <- floor(wall0 / .ZONE_DAY_MS) * .ZONE_DAY_MS + js_round(h * 3600000)
  if (wall > wall0) wall <- wall - .ZONE_DAY_MS
  list(origin = (wall_clock_to_instant(wall, zone) - origin_ms) / 3600000, warning = NULL)
}

# npcraDaySupport.js resolveNodeDayStart: the day origin for a node's x column (its clock zone
# for a time x); a setting that cannot be used is printed as the app shows it.
node_day_origin <- function(day_start, day_start_time, x_col, cols, raw_data, node = NULL) {
  if (is.null(day_start) || identical(day_start, "first")) return(NULL)
  is_time <- !is.null(x_col) && identical(x_col$type, "time")
  zone <- if (is_time) column_clock(x_col, cols, raw_data)$zone else "utc"
  r <- resolve_day_origin(day_start, day_start_time, is_time,
                          if (is_time) time_origin_ms(x_col, cols, raw_data) else NULL, zone)
  if (!is.null(node)) node_warning(node, r$warning)
  r$origin
}

# npcraDays.js NPCRA_MIN_DAYS: with one kept day the average day IS that day, so IS is 1
# whatever the data; fewer kept days than this leave every result blank.
NPCRA_MIN_DAYS <- 2

# npcraDays.js npcraRefuseBelowDays: the kept-day count compute_npcra refuses below for a
# Nonparametric RA or CFI node. minValidDays is a warning threshold (few_valid_days_warning);
# only fewer than NPCRA_MIN_DAYS are refused, and nothing with the rule off (both 0).
npcra_refuse_below_days <- function(min_valid_hours, min_valid_days) {
  if (isTRUE(min_valid_hours > 0) || isTRUE(min_valid_days > 0)) NPCRA_MIN_DAYS else 0
}

# npcraDays.js validDaysRefusal: the refusal text when too few days are kept, or NULL.
valid_days_refusal <- function(name, res, min_valid_hours = 0, min_valid_days = 0) {
  if (is.null(res) || !isTRUE(res$refused)) return(NULL)
  h <- if (isTRUE(min_valid_hours > 0)) min_valid_hours else 0
  ht <- paste0(.num_text(h, 2), " h")
  kept <- if (is.null(res$daysKept)) 0 else res$daysKept
  fix <- if (h > 0) 'Lower "Min valid hours per day", or use a longer recording.'
         else "Use a longer recording."
  if (kept == 0 && h > 0) {
    return(paste0('"', name, '": no day has at least ', ht,
                  " of data, so IS, IV, RA, M10 and L5 are left blank. ", fix))
  }
  which <- if (h > 0) paste0(" with at least ", ht, " of data") else ""
  paste0('"', name, '": ', kept, if (kept == 1) " valid day" else " valid days", which,
         ", so IS, IV, RA, M10 and L5 are left blank. At least ", NPCRA_MIN_DAYS,
         " are needed: with one day the average day is that day, so IS is 1 whatever the data. ",
         fix)
}

# npcraDays.js fewValidDaysWarning: fewer kept days than the "Warn below this many valid days"
# setting (results still computed), or NULL.
few_valid_days_warning <- function(name, res, min_valid_hours = 0, min_valid_days = 0) {
  if (is.null(res) || isTRUE(res$refused)) return(NULL)
  d <- if (isTRUE(min_valid_days > 0)) floor(min_valid_days) else 0
  kept <- if (is.null(res$daysKept)) 0 else res$daysKept
  if (d <= 0 || kept >= d) return(NULL)
  h <- if (isTRUE(min_valid_hours > 0)) min_valid_hours else 0
  which <- if (h > 0) paste0(" with at least ", .num_text(h, 2), " h of data") else ""
  paste0('"', name, '": ', kept, if (kept == 1) " valid day" else " valid days", which,
         ", fewer than the ", d, " recommended. Tonon et al. (2026, p.4) recommend at least 7 ",
         "consecutive full days, and IS and IV may need longer records. The results are ",
         "computed; report the number of days with them.")
}

# npcraDays.js daysDroppedNotice: days left out of a computed result (partial days under full
# days, days under the valid-hours rule), or NULL.
days_dropped_notice <- function(name, res, min_valid_hours = 0) {
  if (is.null(res) || isTRUE(res$refused) || !length(res$days)) return(NULL)
  st <- vapply(res$days, function(d) d$status, character(1))
  partial <- sum(st == "partial"); hours <- sum(st == "hours"); kept <- sum(st == "kept")
  out <- partial + hours
  if (out == 0) return(NULL)
  why <- character(0)
  if (partial > 0) why <- c(why, paste0(partial, " partial (full days only)"))
  if (hours > 0) {
    h <- if (isTRUE(min_valid_hours > 0)) min_valid_hours else 0
    why <- c(why, paste0(hours, " with less than ", .num_text(h, 2), " h of data"))
  }
  total <- length(st)
  paste0('"', name, '": ', out, " of ", total, if (total == 1) " day" else " days",
         " left out (", paste(why, collapse = "; "), "). IS, IV, RA, M10 and L5 rest on the ",
         kept, if (kept == 1) " kept day." else " kept days.")
}

# Number arg (NULL/NA/blank -> 0), as Number(x) || 0 in the app.
.num_or0 <- function(v) {
  n <- if (is.null(v)) NaN else suppressWarnings(.js_number(v))
  if (length(n) != 1 || !is.finite(n)) 0 else n
}

tp_nonparametricra <- function(args, env) {
  x_in <- if (is.null(args$xIN)) -1 else args$xIN
  y_ins <- id_list(args$yIN)
  if (x_in == -1 || is.null(env$cols[[as.character(x_in)]]) || !length(y_ins)) return(FALSE)
  epoch <- as.numeric(if (is.null(args$epochHours)) 1 else args$epochHours)
  period <- as.numeric(if (is.null(args$period)) 24 else args$period)
  m_window <- as.numeric(if (is.null(args$mWindow)) 10 else args$mWindow)
  l_window <- as.numeric(if (is.null(args$lWindow)) 5 else args$lWindow)
  # Absent (a session saved before the option) = off, as NonparametricRA.svelte.
  full_days <- isTRUE(args$fullDays)
  x_data <- t_for_col(env$cols[[as.character(x_in)]], env$cols, env$raw_data)
  phase_ref <- node_phase_reference(args, env$cols[[as.character(x_in)]], env$cols, env$raw_data,
                                    node = "Nonparametric RA")
  # Day start and valid-day rule (absent = first sample, every day: saved sessions).
  day_origin <- node_day_origin(args$dayStart, args$dayStartTime, env$cols[[as.character(x_in)]],
                                env$cols, env$raw_data, node = "Nonparametric RA")
  mvh <- .num_or0(args$minValidHours); mvd <- .num_or0(args$minValidDays)

  scalar_keys <- c("IS", "IV", "RA", "M10", "L5", "M10onset", "L5onset")
  per_y <- list(); centres <- NULL; any_valid <- FALSE
  for (y_id in y_ins) {
    yk <- as.character(y_id)
    if (is.null(env$cols[[yk]])) next
    res <- compute_npcra(x_data, col_data(env$cols[[yk]], env$cols, env$raw_data),
                         epoch, period, m_window, l_window, full_days = full_days,
                         day_origin = day_origin, min_valid_hours = mvh,
                         min_valid_days = npcra_refuse_below_days(mvh, mvd),
                         bin_lead = bin_series_lead_of(env$cols[[as.character(x_in)]], env$cols, x_data))
    if (is.null(res)) next
    node_warning("Nonparametric RA", valid_days_refusal(env$cols[[yk]]$name, res, mvh, mvd))
    node_warning("Nonparametric RA", few_valid_days_warning(env$cols[[yk]]$name, res, mvh, mvd))
    node_warning("Nonparametric RA", days_dropped_notice(env$cols[[yk]]$name, res, mvh))
    # Onsets and bin times are hours after phaseOrigin (t0, or a day start): clock time (FIT-9)
    # adds it plus the origin's clock hour; "since first sample" re-measures them from t0 when a
    # day start moved bin 0.
    shift <- res$phaseOrigin - res$t0
    rf <- if (isTRUE(phase_ref$clock))
      list(clock = TRUE, offsetHours = phase_ref$offsetHours + res$phaseOrigin)
      else if (shift != 0) list(clock = TRUE, offsetHours = shift) else NULL
    if (!is.null(rf)) {
      res$M10onset <- apply_phase_reference(res$M10onset, rf, period)
      res$L5onset <- apply_phase_reference(res$L5onset, rf, period)
      rl <- relabel_folded_profile(res$bin_centres, list(res$profile), rf, period)
      res$bin_centres <- rl[[1]]; res$profile <- rl[[2]][[1]]
    }
    per_y[[yk]] <- res
    if (is.null(centres)) {
      centres <- res$bin_centres
      set_col(env, env$cols, out_id(args, "npcrax"), centres, type = "number")
    }
    y_out <- out_id(args, paste0("npcray_", y_id))
    if (y_out == -1) y_out <- out_id(args, "npcray")
    set_col(env, env$cols, y_out, res$profile, type = "number")
    any_valid <- TRUE
  }
  if (!any_valid) return(FALSE)
  # One value per y input, in yIN order — the scalar-metric-port contract. A y that failed
  # contributes NA rather than being dropped, or the positions would no longer line up.
  for (key in scalar_keys) {
    oid <- out_id(args, key)
    if (oid == -1) next
    arr <- vapply(y_ins, function(y) {
      r <- per_y[[as.character(y)]]
      if (is.null(r)) NA_real_ else as.numeric(r[[key]])
    }, numeric(1))
    set_col(env, env$cols, oid, arr, type = "number")
  }
  any_valid
}

# ---------------------------------------------------------------------------
# Structural analyses (reshaping, ordering, combining)
# ---------------------------------------------------------------------------

# Mirror of sortRows.js::sortPermutation. Three rules that all matter:
#   - missing values (NULL, NA, NaN, blank or whitespace-only strings) sort LAST whatever the
#     direction (so "descending" does not surface gaps at the top),
#   - numbers and numeric strings (JS Number() syntax, .js_number) compare numerically and
#     text as strings, with every number before every text value in a mixed column
#     (ascending); review STAT-U5: the old rule compared a whole mixed column as strings
#     here, pairwise in the app, and the app's rule was not transitive,
#   - ties keep their original order.
# Text order is R's string comparison here, localeCompare in the app; they agree on
# same-case ASCII.
# R's order() cannot express the first rule directly, so the permutation is built by hand.
sort_permutation <- function(key_values, direction = "asc") {
  dir <- if (identical(direction, "desc")) -1 else 1
  n <- length(key_values)
  if (!n) return(integer(0))
  miss <- logical(n); num <- rep(NA_real_, n); str <- rep(NA_character_, n)
  for (i in seq_len(n)) {
    v <- key_values[[i]]
    if (is.null(v) || length(v) != 1 || (is.atomic(v) && is.na(v)) ||
        (is.character(v) && !nzchar(.js_trim(v)))) { miss[i] <- TRUE; next }
    nv <- .js_number(v)
    if (is.na(nv)) str[i] <- as.character(v) else num[i] <- nv
  }
  idx <- seq_len(n)
  cmp <- function(a, b) {
    if (miss[a] && miss[b]) return(a - b)
    if (miss[a]) return(1)
    if (miss[b]) return(-1)
    a_str <- !is.na(str[a]); b_str <- !is.na(str[b])
    c <- if (a_str != b_str) {
      if (a_str) 1 else -1  # numbers before text
    } else if (a_str) {
      if (str[a] > str[b]) 1 else if (str[a] < str[b]) -1 else 0
    } else {
      if (num[a] > num[b]) 1 else if (num[a] < num[b]) -1 else 0
    }
    if (c != 0) return(dir * c)
    a - b
  }
  # Insertion sort: n is a column length, and an explicit comparator keeps the three rules
  # above readable and provably stable.
  out <- integer(0)
  for (i in idx) {
    placed <- FALSE
    if (length(out)) {
      for (j in seq_along(out)) {
        if (cmp(i, out[j]) < 0) {
          out <- append(out, i, after = j - 1); placed <- TRUE; break
        }
      }
    }
    if (!placed) out <- c(out, i)
  }
  out
}

# Mark non-wear: utils/nonwear.js and MarkNonWear.svelte, line for line (see the Python port,
# mark_nonwear). A run of samples at or below the threshold lasting at least minRunMinutes is
# set to missing; spikes above it up to spikeMinutes are bridged when spikeWindowMinutes of low
# time lies on each side; a missing value, or a step not forward or longer than 1.5 epochs,
# breaks a run.
.NONWEAR_EPS <- 1e-9

nonwear_epoch_counts <- function(args, epoch) {
  num <- function(v) {
    x <- if (is.null(v)) NaN else .js_number(v)
    if (is.finite(x)) x else 0
  }
  list(min_epochs = max(1, ceiling(num(args$minRunMinutes) / epoch - .NONWEAR_EPS)),
       spike_epochs = max(0, floor(num(args$spikeMinutes) / epoch + .NONWEAR_EPS)),
       window_epochs = max(0, ceiling(num(args$spikeWindowMinutes) / epoch - .NONWEAR_EPS)))
}

# samplingInterval.js medianSamplingInterval: the median positive gap of the sorted times.

mark_nonwear <- function(t_minutes, y, args, epoch) {
  n <- length(y)
  threshold <- .js_number(args$threshold)
  cnt <- nonwear_epoch_counts(args, epoch)
  state <- integer(n)      # 0 missing, 1 low, 2 high
  brk_before <- logical(n)
  for (i in seq_len(n)) {
    t <- t_minutes[i]
    t_ok <- !is.na(t) && is.finite(t)
    v <- y[[i]]
    state[i] <- if (!t_ok || .js_invalid(v)) 0L else if (.js_number(v) <= threshold) 1L else 2L
    brk <- FALSE
    if (i > 1) {
      a <- t_minutes[i - 1]
      if (!t_ok || is.na(a) || !is.finite(a)) brk <- TRUE
      else {
        step <- t - a
        if (!(step > 0) || step > 1.5 * epoch) brk <- TRUE
      }
    }
    brk_before[i] <- brk
  }
  # Blocks of one state, split at gaps: columns state, start, end, broken.
  bs <- integer(0); bst <- integer(0); ben <- integer(0); bbr <- logical(0)
  for (i in seq_len(n)) {
    m <- length(bs)
    if (m == 0 || bs[m] != state[i] || brk_before[i]) {
      bs <- c(bs, state[i]); bst <- c(bst, i); ben <- c(ben, i); bbr <- c(bbr, brk_before[i])
    } else ben[m] <- i
  }
  blen <- function(b) ben[b] - bst[b] + 1
  nb <- length(bs)
  run_start <- integer(0); run_end <- integer(0)
  k <- 1
  while (k <= nb) {
    if (bs[k] != 1L) { k <- k + 1; next }
    start <- bst[k]; end <- ben[k]; j <- k
    while (cnt$spike_epochs > 0 && j + 2 <= nb) {
      sp <- j + 1; af <- j + 2
      if (bs[sp] == 2L && bs[af] == 1L && !bbr[sp] && !bbr[af] &&
          blen(sp) <= cnt$spike_epochs && blen(j) >= cnt$window_epochs &&
          blen(af) >= cnt$window_epochs) {
        end <- ben[af]; j <- j + 2
      } else break
    }
    if (end - start + 1 >= cnt$min_epochs) {
      run_start <- c(run_start, start); run_end <- c(run_end, end)
    }
    k <- j + 1
  }
  in_run <- logical(n)
  for (r in seq_along(run_start)) in_run[run_start[r]:run_end[r]] <- TRUE
  clean <- rep(NA_real_, n); wear <- rep(NA_real_, n)
  data_epochs <- 0; nonwear_epochs <- 0
  for (i in seq_len(n)) {
    v <- y[[i]]
    valid <- !.js_invalid(v)
    if (state[i] == 0L) {
      clean[i] <- if (valid) .js_number(v) else NA_real_
    } else if (in_run[i]) {
      wear[i] <- 0; data_epochs <- data_epochs + 1; nonwear_epochs <- nonwear_epochs + 1
    } else {
      clean[i] <- .js_number(v); wear[i] <- 1; data_epochs <- data_epochs + 1
    }
  }
  list(clean = clean, wear = wear, runs = cbind(run_start, run_end),
       data_epochs = data_epochs, nonwear_epochs = nonwear_epochs)
}

# nonwear.js dayIndexKeys: each row's day index, days of `period` h of elapsed time from the
# day origin (NULL = the first valid time), as Nonparametric RA counts days.
nonwear_day_keys <- function(t_hours, origin, period = 24) {
  o <- if (!is.null(origin) && is.finite(origin)) origin else NULL
  if (is.null(o)) {
    ok <- t_hours[!is.na(t_hours) & is.finite(t_hours)]
    if (length(ok)) o <- min(ok)
  }
  if (is.null(o)) return(list(keys = rep(NA_real_, length(t_hours)), origin = NULL))
  keys <- ifelse(is.na(t_hours) | !is.finite(t_hours), NA_real_,
                 floor((t_hours - o) / period + 1e-9))
  list(keys = keys, origin = o)
}

nonwear_day_range <- function(day_keys, next_day) {
  ks <- day_keys[!is.na(day_keys) & is.finite(day_keys)]
  if (!length(ks)) return(numeric(0))
  first <- min(ks); last <- max(ks)
  days <- numeric(0); d <- first
  while (d <= last && length(days) < 100000) {
    days <- c(days, d)
    nxt <- next_day(d)
    if (!(nxt > d)) break
    d <- nxt
  }
  days
}

nonwear_per_day <- function(days, day_keys, wear, epoch) {
  nd <- length(days)
  data_n <- numeric(nd); worn_n <- numeric(nd)
  for (i in seq_along(wear)) {
    w <- wear[i]
    if (is.na(w) || is.na(day_keys[i])) next
    di <- match(day_keys[i], days)
    if (is.na(di)) next
    data_n[di] <- data_n[di] + 1
    if (w == 1) worn_n[di] <- worn_n[di] + 1
  }
  h <- epoch / 60
  list(data_h = data_n * h, worn_h = worn_n * h, off_h = (data_n - worn_n) * h,
       pct = ifelse(data_n > 0, (worn_n / data_n) * 100, NA_real_))
}

tp_marknonwear <- function(args, env) {
  y_ins <- id_list(args$yIN)
  y_ins <- y_ins[y_ins >= 0]
  x_in <- if (is.null(args$xIN)) -1 else args$xIN
  x_col <- env$cols[[as.character(x_in)]]
  if (x_in == -1 || is.null(x_col) || !length(y_ins)) return(FALSE)
  x_is_time <- identical(x_col$type, "time")
  x_raw <- as.list(col_data(x_col, env$cols, env$raw_data))
  t_minutes <- vapply(x_raw, function(v) {
    if (.js_invalid(v)) return(NA_real_)
    f <- .js_number(v)
    if (!is.finite(f)) return(NA_real_)
    if (x_is_time) f / 60000 else f * 60
  }, numeric(1))
  # nonwear.js nonWearEpoch: the sampling step (gaps near the median, averaged), not the
  # median gap, which rounded times put 2 % off (guard.rounded-times, 2026-12-03).
  epoch <- sampling_step(t_minutes)
  if (!(is.finite(epoch) && epoch > 0)) return(FALSE)
  # Days: 24 h of elapsed time from the day start (default midnight), read on the x column's
  # clock, exactly as Nonparametric RA counts them (nonwear.js dayIndexKeys).
  day_origin <- node_day_origin(if (is.null(args$dayStart)) "midnight" else args$dayStart,
                                if (is.null(args$dayStartTime)) "00:00" else args$dayStartTime,
                                x_col, env$cols, env$raw_data, node = "Mark Non-wear")
  origin_ms <- if (x_is_time) time_origin_ms(x_col, env$cols, env$raw_data) else NULL
  t_hours <- vapply(seq_along(x_raw), function(i) {
    if (is.na(t_minutes[i])) return(NA_real_)
    v <- .js_number(x_raw[[i]])
    if (x_is_time) (v - origin_ms) / 3600000 else v
  }, numeric(1))
  dk <- nonwear_day_keys(t_hours, day_origin, 24)
  day_keys <- dk$keys
  days <- nonwear_day_range(day_keys, function(d) d + 1)
  day_out <- if (!length(days)) numeric(0) else if (x_is_time)
    floor(origin_ms + (dk$origin + days * 24) * 3600000 + 0.5) else dk$origin + days * 24
  results <- list()
  for (y_id in y_ins) {
    yc <- env$cols[[as.character(y_id)]]
    if (is.null(yc)) next
    y <- as.list(col_data(yc, env$cols, env$raw_data))
    if (length(y) != length(x_raw)) next
    r <- mark_nonwear(t_minutes, y, args, epoch)
    results[[as.character(y_id)]] <- list(r = r, d = nonwear_per_day(days, day_keys, r$wear, epoch))
  }
  if (!length(results)) return(FALSE)
  set_col(env, env$cols, out_id(args, "nwday"), day_out,
          type = if (x_is_time) "time" else "number")
  for (y_id in y_ins) {
    res <- results[[as.character(y_id)]]
    if (is.null(res)) next
    outs <- list(nwclean_ = res$r$clean, nwwear_ = res$r$wear, nwdata_ = res$d$data_h,
                 nwworn_ = res$d$worn_h, nwoff_ = res$d$off_h, nwpct_ = res$d$pct)
    for (prefix in names(outs))
      set_col(env, env$cols, out_id(args, paste0(prefix, y_id)), outs[[prefix]], type = "number")
  }
  TRUE
}

tp_sort <- function(args, env) {
  y_ins <- id_list(args$yIN)
  if (!length(y_ins)) return(FALSE)
  direction <- if (identical(args$direction, "desc")) "desc" else "asc"
  sort_on <- args$sortOnId
  if (is.null(sort_on) || sort_on == -1 || !(sort_on %in% y_ins)) sort_on <- y_ins[1]
  key_col <- env$cols[[as.character(sort_on)]]
  if (is.null(key_col)) return(FALSE)
  key_data <- col_data(key_col, env$cols, env$raw_data)
  n <- length(key_data)
  if (!n) return(FALSE)
  ord <- sort_permutation(key_data, direction)
  any_written <- FALSE
  for (y_id in y_ins) {
    yk <- as.character(y_id)
    if (is.null(env$cols[[yk]])) next
    oid <- out_id(args, paste0("sortedy_", y_id))
    if (oid == -1) next
    yd <- col_data(env$cols[[yk]], env$cols, env$raw_data)
    # Only columns row-aligned with the key are reordered; anything else passes through
    # untouched rather than being scrambled against a key it does not share rows with.
    reordered <- if (length(yd) == n) yd[ord] else yd
    set_col(env, env$cols, oid, reordered,
            type = env$cols[[yk]]$type, time_format = env$cols[[yk]]$time_format)
    any_written <- TRUE
  }
  any_written
}

# Port of CollectColumns.svelte (matching the Python port): each input (after the node's
# preProcesses) to its col_<id> output, then each row-wise aggregate (mean/min/max/sum over
# the included columns) to its outColId; house rule per cell, an all-missing row is NA.
tp_collectcolumns <- function(args, env) {
  ids <- if (!is.null(args$colIds)) unlist(args$colIds, use.names = FALSE) else id_list(args$yIN)
  if (!length(ids)) return(FALSE)
  if (any(vapply(ids, function(i) is.null(env$cols[[as.character(i)]]), logical(1))))
    return(FALSE)
  res <- lapply(ids, function(i) col_data(env$cols[[as.character(i)]], env$cols, env$raw_data))
  names(res) <- as.character(ids)
  for (pp in args$preProcesses) {
    nm <- pp$processName
    if (is.null(nm) || !nzchar(nm)) next  # the app skips an empty slot too
    for (k in names(res)) res[[k]] <- run_column_process(tolower(gsub(" ", "", nm)), res[[k]],
      if (is.null(pp$processArgs)) list() else pp$processArgs, env$cols, env$raw_data)
  }
  for (cid in ids) {
    ck <- as.character(cid)
    oid <- out_id(args, paste0("col_", cid))
    if (oid == -1) next
    set_col(env, env$cols, oid, res[[ck]], type = env$cols[[ck]]$type)
  }
  for (agg in args$aggregates) {
    oc <- agg$outColId
    if (is.null(oc) || .js_number(oc) < 0) next
    exc <- unlist(agg$excludedColIds)
    inc <- as.character(ids[!(ids %in% exc)])
    if (!length(inc)) next
    nr <- length(res[[inc[1]]])
    vals <- vapply(seq_len(nr), function(i) {
      row <- lapply(inc, function(k) { d <- as.list(res[[k]]); if (i <= length(d)) d[[i]] else NULL })
      row <- vapply(Filter(function(v) !.js_invalid(v), row), .js_number, numeric(1))
      if (!length(row)) return(NA_real_)
      switch(if (is.null(agg$method)) "" else agg$method,
             mean = sum(row) / length(row), min = min(row), max = max(row), sum = sum(row),
             NA_real_)
    }, numeric(1))
    set_col(env, env$cols, oc, vals, type = "number")
  }
  TRUE
}

tp_split <- function(args, env) {
  y_ins <- id_list(args$yIN)
  if (!length(y_ins)) return(FALSE)
  splits <- sort(suppressWarnings(as.numeric(unlist(args$splitTimes, use.names = FALSE))))
  splits <- splits[is.finite(splits)]
  x_in <- if (is.null(args$xIN)) -1 else args$xIN
  x_data <- if (!is.null(env$cols[[as.character(x_in)]]))
    t_for_col(env$cols[[as.character(x_in)]], env$cols, env$raw_data) else NULL
  any_valid <- FALSE
  for (y_id in y_ins) {
    yk <- as.character(y_id)
    if (is.null(env$cols[[yk]])) next
    y <- col_data(env$cols[[yk]], env$cols, env$raw_data)
    x <- if (!is.null(x_data)) x_data else seq_along(y) - 1
    # Segments are FULL LENGTH: each output keeps the array length and holds NA outside its
    # own time window, so every segment stays row-aligned with the original x.
    bounds <- c(-Inf, splits, Inf)
    # Split.svelte: a time within 1e-6 of a sampling step below a split time is at it.
    step_t <- sampling_step(x)
    tol <- if (is.finite(step_t) && step_t > 0) 1e-6 * step_t else 0
    for (k in seq_len(length(splits) + 1)) {
      lo <- bounds[k] - tol; hi <- bounds[k + 1] - tol
      xv <- suppressWarnings(as.numeric(x))
      seg <- ifelse(is.finite(xv) & xv >= lo & xv < hi,
                    suppressWarnings(as.numeric(y)), NA_real_)
      # Key is "<yId>_<segment>", matching Split.svelte:103 — NOT "segment<n>_<yId>".
      oid <- out_id(args, paste0(y_id, "_", k))
      if (oid == -1) next
      set_col(env, env$cols, oid, seg, type = "number")
      any_valid <- TRUE
    }
  }
  any_valid
}

# Element-wise combination of several columns. Mirrors ColumnFunctions.svelte.
#
# The param is `func` and the inputs are `xsIN` (NOT `operation`/`colIds`, which is what the
# Python port read until a fixture caught it). Every function reads the row's VALUES: a blank
# cell (.js_invalid) is left out of its row, and a row with no value is blank (NaN; NA for a
# text `add`). Blanks used to count as 0 or join as text (guard.blank-ends, 2026-12-03).
# `sd` is the SAMPLE sd of the row's values (n-1), 0 for one value; `add` joins the row's
# labels with a space when any column is categorical, and the output is then a category.
tp_columnfunctions <- function(args, env) {
  func <- if (!is.null(args$func)) args$func
          else if (!is.null(args$operation)) args$operation else "add"
  ids <- if (!is.null(args$xsIN)) id_list(args$xsIN)
         else if (!is.null(args$colIds)) id_list(args$colIds)
         else id_list(args$yIN)
  ids <- ids[vapply(ids, function(i) !is.null(env$cols[[as.character(i)]]), logical(1))]
  if (!length(ids)) return(FALSE)
  columns <- lapply(ids, function(i) col_data(env$cols[[as.character(i)]], env$cols, env$raw_data))
  types <- vapply(ids, function(i) env$cols[[as.character(i)]]$type, character(1))
  n <- length(columns[[1]])
  any_category <- any(types == "category")
  cell <- function(col, j) if (j <= length(col)) col[[j]] else NULL
  row_values <- function(j) {
    v <- lapply(columns, cell, j)
    v <- v[!vapply(v, .js_invalid, logical(1))]
    vapply(v, .js_number, numeric(1))
  }

  result <- if (identical(func, "add") && any_category) {
    lapply(seq_len(n), function(j) {
      v <- lapply(columns, cell, j)
      v <- v[!vapply(v, function(x) is.null(x) || length(x) != 1 || isTRUE(is_missing_category(x)),
                     logical(1))]
      if (length(v)) paste(vapply(v, js_string, character(1)), collapse = " ")
      else NA_character_
    })
  } else if (identical(func, "add")) {
    lapply(seq_len(n), function(j) { v <- row_values(j); if (length(v)) sum(v) else NaN })
  } else if (identical(func, "average")) {
    lapply(seq_len(n), function(j) { v <- row_values(j); if (length(v)) mean(v) else NaN })
  } else if (identical(func, "min")) {
    lapply(seq_len(n), function(j) { v <- row_values(j); if (length(v)) min(v) else NaN })
  } else if (identical(func, "max")) {
    lapply(seq_len(n), function(j) { v <- row_values(j); if (length(v)) max(v) else NaN })
  } else if (identical(func, "sd")) {
    lapply(seq_len(n), function(j) {
      v <- row_values(j)
      if (!length(v)) return(NaN)
      if (length(v) == 1) return(0)
      sqrt(sum((v - mean(v))^2) / (length(v) - 1))
    })
  } else if (identical(func, "percentile")) {
    # Row-wise type-7 percentile across the columns; R's quantile(type = 7) IS the reference.
    pct <- suppressWarnings(as.numeric(if (is.null(args$percentile)) 50 else args$percentile))
    if (!is.finite(pct)) pct <- 50
    pct <- min(100, max(0, pct))
    lapply(seq_len(n), function(j) {
      v <- row_values(j)
      if (!length(v)) return(NaN)
      as.numeric(quantile(v, pct / 100, type = 7, names = FALSE))
    })
  } else return(FALSE)

  set_col(env, env$cols, out_id(args, "result"), unlist(result, use.names = FALSE),
          type = if (identical(func, "add") && any_category) "category" else "number")
  length(result) > 0
}

# The missing-cell rule LongToWide and WideToLong apply to a column of this type: the house
# rule (.js_invalid) everywhere except a category column, whose cells are labels
# (is_missing_category: NA, blank or whitespace-only text, NaN). Python: _cell_missing_rule.
.cell_missing_rule <- function(type) {
  if (identical(type, "category")) {
    function(v) {
      if (is.null(v)) return(TRUE)
      if (is.list(v)) v <- if (length(v) == 1) v[[1]] else return(TRUE)
      length(v) != 1 || isTRUE(is_missing_category(v))
    }
  } else .js_invalid
}

# An exact key for one cell (JS Set / Map identity on the values a column holds).
.cell_key <- function(v) {
  if (is.list(v)) v <- v[[1]]
  if (is.numeric(v)) sprintf("n:%.17g", v) else paste0("s:", as.character(v))
}

# Port of WideToLong.svelte widetolong (Python: tp_widetolong). One block of rows per value
# column (selected order, duplicates and negative ids ignored), its rows to the shorter of the
# two lengths; a row is dropped when its time or its cell is missing by its column's rule. The
# category is the value column's display name (baked `_inputLabels`, input_label); the time
# output keeps the time column's type with no text format, the value output the FIRST value
# column's type.
tp_widetolong <- function(args, env) {
  x_in <- if (!is.null(args$timeIN)) args$timeIN else if (!is.null(args$xIN)) args$xIN else -1
  y_ins <- unique(id_list(if (!is.null(args$valueColIds)) args$valueColIds else args$yIN))
  y_ins <- y_ins[y_ins >= 0]
  if (is.null(x_in) || x_in == -1 || !length(y_ins)) return(FALSE)
  x_col <- env$cols[[as.character(x_in)]]
  if (is.null(x_col)) return(FALSE)
  xd <- as.list(col_data(x_col, env$cols, env$raw_data))
  time_missing <- .cell_missing_rule(x_col$type)
  times <- list(); cats <- character(0); vals <- list()
  for (y_id in y_ins) {
    y_col <- env$cols[[as.character(y_id)]]
    if (is.null(y_col)) return(FALSE)
    yd <- as.list(col_data(y_col, env$cols, env$raw_data))
    cell_missing <- .cell_missing_rule(y_col$type)
    # The app writes the value column's DISPLAY name and bakes it as `_inputLabels`
    # (WideToLong.svelte, bakeInputLabels); else the stored name.
    label <- input_label(args, env, y_id)
    for (i in seq_len(min(length(xd), length(yd)))) {
      if (time_missing(xd[[i]]) || cell_missing(yd[[i]])) next
      times[[length(times) + 1]] <- xd[[i]]
      cats <- c(cats, label)
      vals[[length(vals) + 1]] <- yd[[i]]
    }
  }
  # Each output is written when wired (the app's three are always wired together).
  t_id <- out_id(args, "time")
  set_col(env, env$cols, t_id, unlist(times, use.names = FALSE), type = x_col$type)
  if (!is.null(env$cols[[as.character(t_id)]])) env$cols[[as.character(t_id)]]$time_format <- NULL
  set_col(env, env$cols, out_id(args, "category"), cats, type = "category")
  v_type <- env$cols[[as.character(y_ins[1])]]$type
  set_col(env, env$cols, out_id(args, "value"), unlist(vals, use.names = FALSE),
          type = if (is.null(v_type)) "number" else v_type)
  length(times) > 0
}

# Port of LongToWide.svelte evaluateLongToWide + writeLongToWideOutputs (Python:
# tp_longtowide). Args are the app's own: categoryIN, timeIN, valueIN.
# - A row whose time is missing (the time column's rule) is dropped.
# - Categories in order of first appearance; a missing label (is_missing_category) is none.
# - The time column is the union of the kept times (exact values), sorted ascending.
# - value_<category> holds, per union time, the value of the LAST row with that category and
#   time (a repeated time is not averaged); NaN where there is no such row. A missing value is
#   kept, so it reads as a blank cell.
# - The pre-processes run on each category's values before writing, in order.
tp_longtowide <- function(args, env) {
  ids <- list(args$categoryIN, args$timeIN, args$valueIN)
  for (cid in ids) {
    if (is.null(cid) || cid == -1 || is.null(env$cols[[as.character(cid)]])) return(FALSE)
  }
  cat_col <- env$cols[[as.character(args$categoryIN)]]
  t_col <- env$cols[[as.character(args$timeIN)]]
  v_col <- env$cols[[as.character(args$valueIN)]]
  cd <- as.list(col_data(cat_col, env$cols, env$raw_data))
  td <- as.list(col_data(t_col, env$cols, env$raw_data))
  vd <- as.list(col_data(v_col, env$cols, env$raw_data))
  time_missing <- .cell_missing_rule(t_col$type)
  is_cat_missing <- .cell_missing_rule("category")

  union <- list(); union_keys <- character(0)
  for (t in td) {
    if (time_missing(t)) next
    k <- .cell_key(t)
    if (k %in% union_keys) next
    union_keys <- c(union_keys, k); union[[length(union) + 1]] <- t
  }
  if (!length(union)) return(FALSE)
  tnum <- vapply(union, .js_number, numeric(1))
  # JS sorts with (a, b) => a - b: numeric keys ascending (stable); a non-numeric key compares
  # as equal, so all-text times keep their first-appearance order.
  if (!anyNA(tnum)) {
    o <- order(tnum, method = "radix")
    union <- union[o]; union_keys <- union_keys[o]
  }

  categories <- list(); cat_keys <- character(0)
  for (c in cd) {
    if (is_cat_missing(c)) next
    k <- .cell_key(c)
    if (k %in% cat_keys) next
    cat_keys <- c(cat_keys, k); categories[[length(categories) + 1]] <- c
  }

  cells <- new.env(hash = TRUE)
  n <- min(length(cd), length(td))
  for (i in seq_len(n)) {
    if (time_missing(td[[i]]) || is_cat_missing(cd[[i]])) next
    key <- paste(.cell_key(cd[[i]]), .cell_key(td[[i]]), sep = "|")
    assign(key, if (i <= length(vd)) vd[[i]] else NA, envir = cells)
  }

  result <- lapply(cat_keys, function(ck) {
    unlist(lapply(union_keys, function(tk) {
      key <- paste(ck, tk, sep = "|")
      if (exists(key, envir = cells, inherits = FALSE)) {
        v <- get(key, envir = cells)
        if (is.null(v)) NA else v
      } else NaN
    }), use.names = FALSE)
  })
  for (pp in args$preProcesses) {
    nm <- pp$processName
    if (is.null(nm) || !nzchar(nm)) next
    result <- lapply(result, function(vals)
      run_column_process(tolower(gsub(" ", "", nm)), vals,
                         if (is.null(pp$processArgs)) list() else pp$processArgs,
                         env$cols, env$raw_data))
  }

  t_id <- out_id(args, "time")
  if (t_id == -1) return(TRUE)
  # The app stores the input's raw time text (with its format) when it can, else epoch ms with
  # the format cleared; both read back as the same epoch ms, which is what is stored here.
  set_col(env, env$cols, t_id, unlist(union, use.names = FALSE), type = t_col$type)
  if (!is.null(env$cols[[as.character(t_id)]])) env$cols[[as.character(t_id)]]$time_format <- NULL
  v_type <- if (is.null(v_col$type)) "number" else v_col$type
  for (j in seq_along(categories)) {
    set_col(env, env$cols, out_id(args, paste0("value_", js_string(categories[[j]]))),
            result[[j]], type = v_type)
  }
  TRUE
}

# ---------------------------------------------------------------------------
# Correlation CI, cross-correlation, chi-square, logistic regression, interpolation
# ---------------------------------------------------------------------------

# Fisher z interval for a correlation coefficient. `values` is c(r, n), matching the Python.
correlation_ci <- function(values, method = "pearson", confidence = 0.95) {
  r <- suppressWarnings(as.numeric(values[[1]]))
  n <- suppressWarnings(as.numeric(values[[2]]))
  if (!is.finite(r) || !is.finite(n) || n < 4) return(list(ciLow = NA_real_, ciHigh = NA_real_))
  if (abs(r) >= 1) return(list(ciLow = r, ciHigh = r))
  z <- atanh(r)
  # Spearman's z variance is the Bonett-Wright form, (1 + r^2/2)/(n-3) — NOT the Fieller
  # 1.06/(n-3) inflation, which is the other common choice and gives visibly different
  # bounds (0.160 vs 0.148 at r = 0.5, n = 30).
  se <- if (identical(method, "spearman")) sqrt((1 + r^2 / 2) / (n - 3)) else 1 / sqrt(n - 3)
  zc <- qnorm(1 - (1 - confidence) / 2)
  list(ciLow = tanh(z - zc * se), ciHigh = tanh(z + zc * se))
}

# crossCorrelation.js `finite`: not null, not "", and Number(v) finite. Looser than the house
# rule: a whitespace-only cell is Number(" ") = 0, a value.
.cc_finite <- function(v) {
  if (is.null(v) || length(v) != 1 || (is.atomic(v) && is.na(v) && !is.nan(v))) return(FALSE)
  if (is.character(v) && v == "") return(FALSE)
  is.finite(.js_number(v))
}

# crossCorrelation.js fitAR: Yule-Walker with the order chosen by AIC (Levinson-Durbin),
# exactly R's ar(x, method = "yule-walker") defaults (autocovariances / n present values,
# order.max = min(n - 1, floor(10 log10 n), length - 2)). Missing values are skipped in each
# lag's sum.
fit_ar <- function(x, max_order = Inf) {
  xl <- as.list(x)
  ok <- vapply(xl, .cc_finite, logical(1))
  vals <- vapply(xl[ok], .js_number, numeric(1))
  n_obs <- length(vals)
  none <- list(order = 0, coef = numeric(0), mean = NaN, variance = NaN)
  if (n_obs < 3) return(none)
  mu <- sum(vals) / n_obs
  n <- length(xl)
  dev <- rep(NaN, n)
  dev[ok] <- vals - mu
  m_max <- max(0, min(max_order, n_obs - 1, floor(10 * log10(n_obs)), n - 2))
  acov <- vapply(0:m_max, function(k) {
    if (k >= n) return(0)
    a <- dev[(k + 1):n]; b <- dev[1:(n - k)]
    use <- !is.na(a) & !is.na(b)
    sum(a[use] * b[use]) / n_obs
  }, numeric(1))
  if (!(acov[1] > 0)) return(list(order = 0, coef = numeric(0), mean = mu, variance = 0))
  phi <- numeric(0); v <- acov[1]
  best <- list(order = 0, coef = numeric(0), variance = v, aic = n_obs * log(v))
  if (m_max >= 1) for (m in 1:m_max) {
    num <- acov[m + 1]
    if (m > 1) for (j in 1:(m - 1)) num <- num - phi[j] * acov[m - j + 1]
    kappa <- num / v
    if (!is.finite(kappa) || abs(kappa) >= 1) break
    nxt <- numeric(m)
    if (m > 1) for (j in 1:(m - 1)) nxt[j] <- phi[j] - kappa * phi[m - j]
    nxt[m] <- kappa
    phi <- nxt
    v <- v * (1 - kappa * kappa)
    if (!(v > 0)) break
    aic <- n_obs * log(v) + 2 * m
    if (aic < best$aic) best <- list(order = m, coef = phi, variance = v, aic = aic)
  }
  list(order = best$order, coef = best$coef, mean = mu, variance = best$variance)
}

# crossCorrelation.js arFilter: e[t] = (z[t] - mean) - sum_i coef[i] (z[t-1-i] - mean); the
# first `order` values and any with a missing value in their history are NaN.
ar_filter <- function(z, ar, mu) {
  zl <- as.list(z); n <- length(zl); p <- length(ar$coef)
  out <- rep(NaN, n)
  if (n > p) for (t in (p + 1):n) {
    if (!.cc_finite(zl[[t]])) next
    e <- .js_number(zl[[t]]) - mu
    ok <- TRUE
    if (p > 0) for (i in 1:p) {
      prev <- zl[[t - i]]
      if (!.cc_finite(prev)) { ok <- FALSE; break }
      e <- e - ar$coef[i] * (.js_number(prev) - mu)
    }
    if (ok) out[t] <- e
  }
  out
}

.ccf_at_lags <- function(xa, ya, max_lag, method) {
  nx <- length(xa); ny <- length(ya)
  lags <- c(); rs <- c(); ps <- c(); ns <- c()
  for (k in (-max_lag):max_lag) {
    # Index arithmetic kept 0-based as in the JS and shifted by 1 only at the subscript.
    i0 <- max(0, -k); i1 <- min(nx - 1, ny - 1 - k)
    if (i1 < i0) {
      lags <- c(lags, k); rs <- c(rs, NA_real_); ps <- c(ps, NA_real_); ns <- c(ns, 0); next
    }
    idx <- i0:i1
    c1 <- correlate(xa[idx + 1], ya[idx + k + 1], method)
    lags <- c(lags, k); rs <- c(rs, c1$r); ps <- c(ps, c1$pvalue); ns <- c(ns, c1$n)
  }
  list(lags = lags, r = rs, pvalue = ps, n = ns)
}

# The most lags each side that the AUTOMATIC window (max_lag 0 or blank) may take
# (crossCorrelation.js AUTO_MAX_LAG_CAP). An explicit max_lag is not capped.
AUTO_MAX_LAG_CAP <- 500

# crossCorrelation.js resolveMaxLag: the lag window in samples each side. max_lag > 0: that
# number (floored), up to the shorter length - 1. Otherwise automatic: a quarter of the shorter
# series (floored, at least 1), at most AUTO_MAX_LAG_CAP; `capped` when the quarter is more
# than the cap.
resolve_max_lag <- function(nx, ny, max_lag = 0) {
  shorter <- min(nx, ny)
  if (!is.null(max_lag) && length(max_lag) == 1 && is.numeric(max_lag) && is.finite(max_lag) &&
      max_lag > 0) {
    return(list(maxLag = min(floor(max_lag), shorter - 1), auto = FALSE, capped = FALSE))
  }
  quarter <- max(1, shorter %/% 4)
  list(maxLag = min(quarter, AUTO_MAX_LAG_CAP), auto = TRUE, capped = quarter > AUTO_MAX_LAG_CAP)
}

# crossCorrelation.js lagCapNotice: what the node says when the automatic window was capped.
lag_cap_notice <- function(cap = AUTO_MAX_LAG_CAP) {
  paste0("Lags limited to \u00b1", cap, " samples for speed. Set Max lag to look further.")
}

# Port of utils/crossCorrelation.js crossCorrelation (see the Python port): raw r(k) =
# corr(x[t], y[t + k]); per-lag p of the PREWHITENED pair; minP, minPLag and the Sidak
# familywiseP over the lags with a finite p. `maxLag` is the window used (resolve_max_lag),
# `autoLag` / `lagCapped` whether it was automatic and cut short by AUTO_MAX_LAG_CAP.
cross_correlation <- function(x, y, max_lag = 0, method = "pearson", peak_rule = "positive") {
  method <- if (identical(method, "spearman")) "spearman" else "pearson"
  if (is.null(peak_rule) || !(peak_rule %in% c("positive", "nearest", "absolute")))
    peak_rule <- "positive"
  num <- function(v) vapply(as.list(v), function(e) if (.js_invalid(e)) NA_real_
                            else .js_number(e), numeric(1))
  xa <- num(x); ya <- num(y)
  nx <- length(xa); ny <- length(ya)
  window <- resolve_max_lag(nx, ny, max_lag)
  max_lag <- window$maxLag
  raw <- .ccf_at_lags(xa, ya, max_lag, method)
  ar <- fit_ar(x)
  pw <- raw
  if (ar$order > 0) {
    yl <- as.list(y); okv <- vapply(yl, .cc_finite, logical(1))
    ym <- if (any(okv)) mean(vapply(yl[okv], .js_number, numeric(1))) else NaN
    fx <- ar_filter(x, ar, ar$mean); fy <- ar_filter(y, ar, ym)
    pw <- .ccf_at_lags(ifelse(is.nan(fx), NA_real_, fx), ifelse(is.nan(fy), NA_real_, fy),
                       max_lag, method)
  }
  min_p <- Inf; min_lag <- NA_real_; min_i <- 0; n_lags <- 0
  for (i in seq_along(pw$pvalue)) {
    pv <- pw$pvalue[i]
    if (is.na(pv) || !is.finite(pv)) next
    n_lags <- n_lags + 1
    tie <- FALSE
    if (pv == min_p) {
      ri <- pw$r[i]; rm <- pw$r[min_i]
      tie <- abs(ri) > abs(rm) + CC_TIE ||
        .cc_beats_on_tie(pw$lags[i], ri, pw$lags[min_i], rm)
    }
    if (pv < min_p || tie) { min_p <- pv; min_lag <- pw$lags[i]; min_i <- i }
  }
  if (!n_lags) min_p <- NaN
  fw <- if (n_lags) -expm1(n_lags * log1p(-min(min_p, 1))) else NaN
  peak <- correlogram_peak(raw$lags, raw$r, peak_rule)
  pw_peak <- correlogram_peak(pw$lags, pw$r, peak_rule)
  trough <- .cc_trough(raw$lags, raw$r)
  list(lags = raw$lags, r = raw$r, pvalue = pw$pvalue, n = raw$n, peakRule = peak_rule,
       peakLag = peak$lag, peakR = peak$r, minRLag = trough$lag, minR = trough$r, pwR = pw$r, pwPeakLag = pw_peak$lag,
       pwPeakR = pw_peak$r, arOrder = ar$order, minP = min_p, minPLag = min_lag,
       familywiseP = fw, nLags = n_lags, maxLag = max_lag, autoLag = window$auto,
       lagCapped = window$capped)
}

# findPeak's rules 2-4 (crossCorrelation.js beatsOnTie): only on a tie in |r|.
.cc_beats_on_tie <- function(lag, r, best_lag, best_r) {
  if (!(abs(abs(r) - abs(best_r)) <= CC_TIE)) return(FALSE)
  if ((r >= 0) != (best_r >= 0)) return(r >= 0)
  if (abs(lag) != abs(best_lag)) return(abs(lag) < abs(best_lag))
  lag < best_lag
}

# Two lags whose |r| differ by less than this are a TIE, not a ranking.
CC_TIE <- 1e-12

# Mirror of findPeak in utils/crossCorrelation.js. Peak convention, in order: largest |r|;
# then the POSITIVE r (an exact +1 is never beaten by an exact -1 at the anti-phase lag);
# then the smallest |lag| (a periodic series repeats its own peak once per period); then
# the smaller lag, for determinism.
.cc_ok <- function(r) !is.na(r) && is.finite(r)
# Lag a nearer 0 than b; on |a| = |b| the negative one.
.cc_closer <- function(a, b) if (abs(a) != abs(b)) abs(a) < abs(b) else a < b

# Port of crossCorrelation.js findCorrelogramPeak (see the Python correlogram_peak):
# "positive" the largest r > 0; "nearest" the peak of the positive lobe nearest lag 0
# (Dowse); "absolute" the sign-blind cross_correlation_peak.
correlogram_peak <- function(lags, rs, rule = "positive") {
  if (identical(rule, "absolute")) return(cross_correlation_peak(lags, rs))
  best_lag <- NA_real_; best_r <- NA_real_
  n <- length(lags)
  if (identical(rule, "nearest")) {
    i <- 1
    while (i <= n) {
      if (!(.cc_ok(rs[i]) && rs[i] > 0)) { i <- i + 1; next }
      top <- i; j <- i
      while (j <= n && .cc_ok(rs[j]) && rs[j] > 0) {
        if (rs[j] > rs[top] + CC_TIE ||
            (abs(rs[j] - rs[top]) <= CC_TIE && .cc_closer(lags[j], lags[top]))) top <- j
        j <- j + 1
      }
      cl <- lags[top]; cr <- rs[top]
      if (is.na(best_lag) || abs(cl) < abs(best_lag) ||
          (abs(cl) == abs(best_lag) &&
           (cr > best_r + CC_TIE || (abs(cr - best_r) <= CC_TIE && cl < best_lag)))) {
        best_lag <- cl; best_r <- cr
      }
      i <- j
    }
    return(list(lag = best_lag, r = best_r))
  }
  for (i in seq_len(n)) {
    r <- rs[i]
    if (!(.cc_ok(r) && r > 0)) next
    if (is.na(best_r) || r > best_r + CC_TIE ||
        (abs(r - best_r) <= CC_TIE && .cc_closer(lags[i], best_lag))) {
      best_lag <- lags[i]; best_r <- r
    }
  }
  list(lag = best_lag, r = best_r)
}

# crossCorrelation.js findTrough: the most negative r (ties: nearer lag 0).
.cc_trough <- function(lags, rs) {
  best_lag <- NA_real_; best_r <- NA_real_
  for (i in seq_along(lags)) {
    r <- rs[i]
    if (!(.cc_ok(r) && r < 0)) next
    if (is.na(best_r) || r < best_r - CC_TIE ||
        (abs(r - best_r) <= CC_TIE && .cc_closer(lags[i], best_lag))) {
      best_lag <- lags[i]; best_r <- r
    }
  }
  list(lag = best_lag, r = best_r)
}

cross_correlation_peak <- function(lags, rs) {
  best_lag <- NA_real_; best_r <- NA_real_; best_mag <- -Inf
  for (i in seq_along(lags)) {
    r <- rs[i]
    if (is.na(r) || !is.finite(r)) next
    mag <- abs(r)
    take <- FALSE
    if (mag > best_mag + CC_TIE) {
      take <- TRUE
    } else if (abs(mag - best_mag) <= CC_TIE) {
      if ((r >= 0) != (best_r >= 0)) take <- (r >= 0)
      else if (abs(lags[i]) != abs(best_lag)) take <- abs(lags[i]) < abs(best_lag)
      else take <- lags[i] < best_lag
    }
    if (take) { best_lag <- lags[i]; best_r <- r; best_mag <- mag }
  }
  list(lag = best_lag, r = best_r)
}

chi_square_goodness_of_fit <- function(observed, expected = NULL, ddof = 0) {
  o <- suppressWarnings(as.numeric(unlist(observed, use.names = FALSE)))
  k <- length(o)
  if (k < 2) return(list(statistic = NA_real_, pvalue = NA_real_, df = NA_real_, k = k))
  e <- if (is.null(expected)) rep(sum(o) / k, k)
       else suppressWarnings(as.numeric(unlist(expected, use.names = FALSE)))
  stat <- sum((o - e)^2 / e)
  df <- k - 1 - ddof
  list(statistic = stat, pvalue = pchisq(stat, df, lower.tail = FALSE), df = df, k = k)
}

chi_square_independence <- function(table, correction = TRUE) {
  a <- as.matrix(table)
  n <- sum(a)
  expected <- outer(rowSums(a), colSums(a)) / n
  df <- (nrow(a) - 1) * (ncol(a) - 1)
  # Yates' correction applies only to the 2x2 case, matching scipy.
  use_yates <- correction && nrow(a) == 2 && ncol(a) == 2
  d <- abs(a - expected)
  if (use_yates) d <- pmax(0, d - 0.5)
  stat <- sum(d^2 / expected)
  list(statistic = stat, pvalue = pchisq(stat, df, lower.tail = FALSE), df = df, n = n)
}

chi_square_independence_effects <- function(table, correction = TRUE) {
  base <- chi_square_independence(table, correction)
  a <- as.matrix(table)
  n <- sum(a)
  # Cramer's V uses the UNCORRECTED statistic even when Yates is on: the correction is a
  # p-value device, not an effect-size one, and both the JS and scipy's association() do the
  # same. Using the corrected statistic would shrink V on every 2x2 table.
  uncorrected <- chi_square_independence(table, FALSE)$statistic
  k <- min(nrow(a), ncol(a))
  v <- if (n > 0 && k > 1) sqrt(uncorrected / (n * (k - 1))) else NA_real_
  phi <- NA_real_
  if (nrow(a) == 2 && ncol(a) == 2) {
    den <- sqrt(prod(rowSums(a)) * prod(colSums(a)))
    if (den > 0) phi <- (a[1, 1] * a[2, 2] - a[1, 2] * a[2, 1]) / den
  }
  c(base, list(cramersV = v, phi = phi, n = as.numeric(n)))
}

# Logistic regression via base R's glm(family = binomial): a genuine third implementation
# rather than a re-derivation of the JS IRLS, the same reasoning as using shapiro.test.
# logistic.js solve: Gauss-Jordan elimination with partial pivoting, NULL when a pivot is
# below 1e-12, in the app's operation order.
.logit_solve_js <- function(A, b) {
  n <- length(b)
  M <- cbind(A, b)
  for (col in seq_len(n)) {
    piv <- col
    if (col < n) for (r in (col + 1):n) if (abs(M[r, col]) > abs(M[piv, col])) piv <- r
    if (abs(M[piv, col]) < 1e-12) return(NULL)
    tmp <- M[col, ]; M[col, ] <- M[piv, ]; M[piv, ] <- tmp
    for (r in seq_len(n)) {
      if (r == col) next
      f <- M[r, col] / M[col, col]
      for (cc in col:(n + 1)) M[r, cc] <- M[r, cc] - f * M[col, cc]
    }
  }
  vapply(seq_len(n), function(i) M[i, n + 1] / M[i, i], numeric(1))
}
.logit_inverse_js <- function(A) {
  n <- nrow(A)
  inv <- matrix(0, n, n)
  for (col in seq_len(n)) {
    e <- numeric(n); e[col] <- 1
    x <- .logit_solve_js(A, e)
    if (is.null(x)) return(NULL)
    inv[, col] <- x
  }
  inv
}

# utils/logistic.js logisticRegression from the complete rows on, step for step (Python:
# _logistic_irls_js). Used where glm has no answer but the app still reports one: whenever
# this loop does not converge (an outcome left with ONE level after the incomplete rows are
# dropped, or perfect separation). The app does not refuse that
# case; its Newton steps walk the intercept out until the floored weight (1e-10) stops them
# (|coef| about 26, se about 1e5, p near 1, CI 0 to Inf), flags the fit as not converged and
# writes it.
.logistic_irls_js <- function(rows, ys, labels, kept, total, max_iter = 50, tol = 1e-8) {
  sigmoid <- function(x) if (x >= 0) 1 / (1 + exp(-x)) else exp(x) / (1 + exp(x))
  n <- length(rows); k <- length(labels)
  beta <- numeric(k); converged <- FALSE
  lin <- function(r) { eta <- 0; for (j in seq_len(k)) eta <- eta + r[j] * beta[j]; eta }
  for (it in seq_len(max_iter)) {
    XtWX <- matrix(0, k, k); grad <- numeric(k)
    for (i in seq_len(n)) {
      r_ <- rows[[i]]
      mu <- sigmoid(lin(r_))
      w <- max(mu * (1 - mu), 1e-10)
      res <- ys[i] - mu
      for (a in seq_len(k)) {
        grad[a] <- grad[a] + r_[a] * res
        for (b in seq_len(k)) XtWX[a, b] <- XtWX[a, b] + r_[a] * r_[b] * w
      }
    }
    step <- .logit_solve_js(XtWX, grad)
    if (is.null(step)) break
    beta <- beta + step
    if (max(abs(step)) < tol) { converged <- TRUE; break }
  }
  XtWX <- matrix(0, k, k)
  eta_a <- rep(NaN, total); fit_a <- rep(NaN, total); out_a <- rep(NaN, total)
  ll <- 0
  for (i in seq_len(n)) {
    r_ <- rows[[i]]
    eta <- lin(r_); mu <- sigmoid(eta)
    w <- max(mu * (1 - mu), 1e-10)
    ll <- ll + if (ys[i] == 1) log(max(mu, 1e-300)) else log(max(1 - mu, 1e-300))
    for (a in seq_len(k)) for (b in seq_len(k)) XtWX[a, b] <- XtWX[a, b] + r_[a] * r_[b] * w
    eta_a[kept[i]] <- eta; fit_a[kept[i]] <- mu; out_a[kept[i]] <- ys[i]
  }
  cov <- .logit_inverse_js(XtWX)
  se <- vapply(seq_len(k), function(j)
    if (!is.null(cov) && cov[j, j] >= 0) sqrt(cov[j, j]) else NaN, numeric(1))
  z <- ifelse(is.finite(se) & se != 0, beta / se, NaN)
  pv <- ifelse(is.finite(z), pchisq(z * z, 1, lower.tail = FALSE), NaN)
  list(term = labels, coef = beta, se = se, z = z, pvalue = pv, oddsRatio = exp(beta),
       n = n, logLik = ll, converged = converged,
       eta = eta_a, fitted = fit_a, outcome = out_a)
}

logistic_regression <- function(y, predictor_cols, names = NULL) {
  # Complete rows only, by the house rule BEFORE Number() (logistic.js): a missing outcome or
  # predictor drops the row, an outcome other than 0/1 drops it, and a predictor must be
  # finite. `kept` records each kept row's index so the per-observation outputs scatter
  # back to the full input length (NaN for dropped rows), as the JS does.
  yl <- as.list(y)
  pl <- lapply(predictor_cols, as.list)
  total <- length(yl)
  cell <- function(v) if (.js_invalid(v)) NaN else .js_number(v)
  rows <- list(); ys <- numeric(0); kept <- integer(0)
  for (i in seq_len(total)) {
    if (.js_invalid(yl[[i]])) next
    yi <- .js_number(yl[[i]])
    if (!(yi == 0 || yi == 1)) next
    xr <- vapply(pl, function(cc) if (i <= length(cc)) cell(cc[[i]]) else NaN, numeric(1))
    if (!all(is.finite(xr))) next
    rows[[length(rows) + 1]] <- xr; ys <- c(ys, yi); kept <- c(kept, i)
  }
  # logistic.js: more complete rows than terms (n >= k + 1, k = predictors + 1), else no fit.
  # This port used to need only 2 rows, so glm "fitted" a saturated model the app refuses.
  if (length(rows) < length(predictor_cols) + 2) return(NULL)
  df <- as.data.frame(do.call(rbind, rows))
  colnames(df) <- paste0("v", seq_along(predictor_cols))
  df$.y <- ys
  # Where the app's own Newton loop does not converge (an outcome left with ONE level after
  # the drops, or perfect separation) it still writes what the loop reached, flagged as not
  # converged; glm then has no answer or a different artefact, so that result is mirrored
  # step for step. A converged fit is checked against glm as before.
  js_fit <- .logistic_irls_js(lapply(rows, function(r) c(1, r)), ys,
                              c("(intercept)",
                                if (is.null(names)) paste0("x", seq_along(predictor_cols))
                                else unlist(names, use.names = FALSE)),
                              kept, total)
  if (!isTRUE(js_fit$converged)) return(js_fit)
  preds <- predictor_cols
  # epsilon = 1e-12, not glm's default 1e-8. The default stops one IRLS iteration early:
  # the coefficients are already converged by then, but the standard errors (built from the
  # final iteration's weights) are still off in the 5th significant figure, which shows up as
  # a visible disagreement in z and p. One extra iteration closes it to ~5e-9.
  fit <- tryCatch(
    suppressWarnings(glm(.y ~ ., data = df, family = binomial(),
                         control = glm.control(epsilon = 1e-12, maxit = 200))),
    error = function(e) NULL)
  if (is.null(fit)) return(NULL)
  sm <- summary(fit)$coefficients
  scatter <- function(v) { out <- rep(NaN, total); out[kept] <- v; out }
  labels <- c("(intercept)",
              if (is.null(names)) paste0("x", seq_along(preds))
              else unlist(names, use.names = FALSE))
  coefs <- unname(sm[, 1])
  list(term = labels, coef = coefs, se = unname(sm[, 2]), z = unname(sm[, 3]),
       pvalue = unname(sm[, 4]), oddsRatio = exp(coefs), n = nrow(df),
       logLik = as.numeric(logLik(fit)),
       eta = scatter(as.vector(predict(fit, type = "link"))),
       fitted = scatter(as.vector(predict(fit, type = "response"))),
       outcome = scatter(df$.y))
}

# --- the analyses ----------------------------------------------------------

# Port of GroupComparison.svelte jarqueBeraNormality: the app's assumption check (used by
# Correlation's legacy `auto` method). The textbook statistic on the population (n-divisor) moments,
# the same as the NormalityTest node's Jarque-Bera (utils/normality.js; Jarque and Bera 1987);
# it used to standardise by the n - 1 SD (STAT-25). Fewer than 8 values is not evaluable; zero
# variance is evaluable and non-normal; normal means p >= 0.05.
jarque_bera_normality <- function(values) {
  x <- .present_numbers(values)
  n <- length(x)
  if (n < 8) return(list(evaluable = FALSE, normal = NA))
  m <- mean(x)
  m2 <- sum((x - m)^2) / n
  if (!is.finite(m2) || m2 == 0) return(list(evaluable = TRUE, normal = FALSE))
  skew <- (sum((x - m)^3) / n) / m2^1.5
  kurt <- (sum((x - m)^4) / n) / m2^2
  jb <- (n / 6) * (skew^2 + (kurt - 3)^2 / 4)
  p <- if (is.finite(jb) && jb >= 0) pchisq(jb, 2, lower.tail = FALSE) else NA_real_
  list(evaluable = TRUE, normal = if (is.finite(p)) p >= 0.05 else FALSE)
}

# Port of Correlation.svelte `correlation`: the pairwise matrix, one row per pair, under ONE
# method for the whole matrix: "spearman" (what a NEW node in the app starts on, and stores) or
# "pearson".
# LEGACY "auto" (retired 2026-12-21, no longer offered in the app): Pearson unless ANY column is
# non-normal by the app's Jarque-Bera check, then Spearman for every pair. It is still computed,
# unchanged, so a session saved with it reproduces its numbers; args with NO method are a session
# saved before the field was stored, which the app reads as "auto" too.
tp_correlation <- function(args, env) {
  y_ins <- id_list(args$yIN)
  y_ins <- y_ins[vapply(y_ins, function(i) !is.null(env$cols[[as.character(i)]]), logical(1))]
  if (length(y_ins) < 2) return(FALSE)
  requested <- if (is.null(args$method)) "auto" else args$method
  alpha <- suppressWarnings(as.numeric(if (is.null(args$alpha)) 0.05 else args$alpha))
  if (!length(alpha) || !is.finite(alpha)) alpha <- 0.05
  columns <- lapply(y_ins, function(i) col_data(env$cols[[as.character(i)]], env$cols,
                                                 env$raw_data))
  names_ <- vapply(y_ins, function(i) input_label(args, env, i), character(1))
  use <- if (identical(requested, "spearman")) "spearman" else "pearson"
  if (identical(requested, "auto")) {
    for (cvals in columns) {
      jb <- jarque_bera_normality(cvals)
      if (isTRUE(jb$evaluable) && identical(jb$normal, FALSE)) { use <- "spearman"; break }
    }
  }
  rows <- list(var_i = c(), var_j = c(), r = c(), pvalue = c(), n = c(),
               ciLow = c(), ciHigh = c())
  for (a in seq_len(length(y_ins) - 1)) for (b in (a + 1):length(y_ins)) {
    res <- correlate(columns[[a]], columns[[b]], use)
    ci <- correlation_ci(c(res$r, res$n), use, 1 - alpha)
    rows$var_i <- c(rows$var_i, names_[a])
    rows$var_j <- c(rows$var_j, names_[b])
    rows$r <- c(rows$r, res$r)
    rows$pvalue <- c(rows$pvalue, res$pvalue)
    rows$n <- c(rows$n, res$n)
    rows$ciLow <- c(rows$ciLow, ci$ciLow)
    rows$ciHigh <- c(rows$ciHigh, ci$ciHigh)
  }
  # Holm (1979) across every pair (p.adjust(method = "holm") via p_adjust); NA p stays NA and is
  # excluded from the family. `significant` reads the ADJUSTED p.
  rows$padj <- p_adjust(as.list(rows$pvalue), "holm")$adjusted
  rows$significant <- ifelse(is.na(rows$padj), NA_real_, as.numeric(rows$padj < alpha))
  .write_result_rows(args, env, rows)
  TRUE
}

# ColumnSet.svelte `columnset`: a recognised NO-OP, valid, writing nothing. A Column Set emits
# no columns; the app materialises its selection into each consumer's saved inputs, so there is
# nothing to compute, but the node is still in the saved tableProcesses and the strict
# dispatcher used to abort the whole exported script on it.
tp_columnset <- function(args, env) TRUE

tp_crosscorrelation <- function(args, env) {
  x_in <- if (is.null(args$xIN)) -1 else args$xIN
  y_in <- args$yIN
  if (is.list(y_in)) y_in <- if (length(y_in)) y_in[[1]] else -1
  if (is.null(y_in)) y_in <- -1
  if (x_in == -1 || y_in == -1) return(FALSE)
  if (is.null(env$cols[[as.character(x_in)]]) || is.null(env$cols[[as.character(y_in)]])) {
    return(FALSE)
  }
  res <- cross_correlation(col_data(env$cols[[as.character(x_in)]], env$cols, env$raw_data),
                           col_data(env$cols[[as.character(y_in)]], env$cols, env$raw_data),
                           max(0, .js_number(if (is.null(args$maxLag)) 0 else args$maxLag),
                               na.rm = TRUE),
                           if (is.null(args$method)) "pearson" else args$method,
                           if (is.null(args$peakRule)) "positive" else args$peakRule)
  if (isTRUE(res$lagCapped)) node_warning("Cross-correlation", lag_cap_notice())
  .write_result_rows(args, env,
                     list(lag = res$lags, correlation = res$r, pvalue = res$pvalue,
                          peakLag = res$peakLag, peakR = res$peakR))
}

# Counts of (x, y) category pairs, with rows and columns ordered by FIRST APPEARANCE rather
# than sorted: chi-square's statistic is order-invariant, but phi's SIGN is not, so the row
# and column order has to match the JS.
# chisquare.js isMissingCategory: NULL/NA, "" and NaN (or the text "NaN") are absent. Values
# arrive as character (a category column) or numeric; an integral number prints without ".0",
# as JS String() does.
is_missing_category <- function(v) {
  # Whitespace-only text is missing too (JS trims, as isInvalidValue does for a blank cell).
  is.na(v) | (is.character(v) & (trimws(v, whitespace = "[\\h\\v]") == "" | v == "NaN")) |
    (is.numeric(v) & is.nan(v))
}
js_string <- function(v) if (is.numeric(v)) format(v, digits = 15, trim = TRUE) else as.character(v)

# chisquare.js contingencyTable: PAIRED columns cross-tabulated by index (to the shorter
# length), rows with a missing cell skipped, labels in order of first appearance.
contingency_table <- function(row_var, col_var) {
  rv <- unlist(row_var, use.names = FALSE); cv <- unlist(col_var, use.names = FALSE)
  n <- min(length(rv), length(cv))
  rv <- rv[seq_len(n)]; cv <- cv[seq_len(n)]
  keep <- !(is_missing_category(rv) | is_missing_category(cv))
  rk <- js_string(rv[keep]); ck <- js_string(cv[keep])
  rl <- unique(rk); cl <- unique(ck)
  m <- matrix(0, nrow = length(rl), ncol = length(cl))
  for (i in seq_along(rk)) {
    m[match(rk[i], rl), match(ck[i], cl)] <- m[match(rk[i], rl), match(ck[i], cl)] + 1
  }
  list(rowLabels = rl, colLabels = cl, table = m)
}

# chisquare.js groupsToTable: INDEPENDENT groups, one column per group holding that group's
# outcomes; rows are the groups, columns the outcomes by first appearance across groups.
groups_to_table <- function(columns, names_) {
  vals <- lapply(columns, function(v) {
    v <- unlist(v, use.names = FALSE)
    js_string(v[!is_missing_category(v)])
  })
  cl <- unique(unlist(vals, use.names = FALSE))
  m <- matrix(0, nrow = length(vals), ncol = length(cl))
  for (g in seq_along(vals)) for (k in vals[[g]]) m[g, match(k, cl)] <- m[g, match(k, cl)] + 1
  list(rowLabels = names_, colLabels = cl, table = m)
}

# Port of utils/fisherExact.js on a 2x2 table [[a, b], [c, d]]: the p-value for `alternative`
# (the two-sided one sums every table no more probable than the observed, with the 1e-7
# relative tolerance), the conditional-MLE odds ratio and its exact 95% interval for the SAME
# alternative ("less" is [0, upper], "greater" [lower, Inf], as fisher.test), both by 200-step
# bisection on log(psi) as in the app. R's fisher.test gives the same
# quantities, but its uniroot tolerance (~1e-4) is far looser than the app's bisection.
# An empty row or column margin gives p = 1 and NA estimates; NULL for an unusable table.
fisher_exact_full <- function(m, alternative = "two-sided") {
  if (!is.matrix(m) || any(dim(m) != 2)) return(NULL)
  if (!(alternative %in% c("two-sided", "less", "greater"))) return(NULL)
  a <- m[1, 1]; b <- m[1, 2]; c <- m[2, 1]; d <- m[2, 2]
  cells <- c(a, b, c, d)
  if (any(!is.finite(cells) | cells < 0 | cells != round(cells))) return(NULL)
  n <- sum(cells)
  if (n == 0) return(NULL)
  row_a <- a + b; row_b <- c + d; col_a <- a + c
  if (row_a == 0 || row_b == 0 || col_a == 0 || col_a == n) {
    return(list(pvalue = 1, conditionalOddsRatio = NA_real_, ciLow = NA_real_, ciHigh = NA_real_))
  }
  lo <- max(0, col_a - row_b); hi <- min(row_a, col_a)
  ks <- lo:hi
  logw <- lchoose(row_a, ks) + lchoose(row_b, col_a - ks)
  probs_at <- function(psi) {
    l <- logw + ks * log(psi)
    r <- exp(l - max(l))
    r / sum(r)
  }
  norm <- probs_at(1)
  idx <- a - lo + 1
  p <- if (identical(alternative, "less")) sum(norm[seq_len(idx)])
       else if (identical(alternative, "greater")) sum(norm[idx:length(norm)])
       else sum(norm[norm <= norm[idx] * (1 + 1e-7)])
  bisect <- function(go_up) {
    l <- -50; h <- 50
    for (i in 1:200) {
      mid <- (l + h) / 2
      if (go_up(exp(mid))) l <- mid else h <- mid
    }
    exp((l + h) / 2)
  }
  cor <- if (a <= lo) 0 else if (a >= hi) Inf
         else bisect(function(psi) sum(ks * probs_at(psi)) < a)
  # One-sided: the single bound sits at the full 1 - conf tail (fisher.test's conf.int).
  alpha <- if (alternative == "two-sided") (1 - 0.95) / 2 else 1 - 0.95
  ci_low <- if (a > lo && alternative != "less")
    bisect(function(psi) sum(probs_at(psi)[ks >= a]) < alpha) else 0
  ci_high <- if (a < hi && alternative != "greater")
    bisect(function(psi) sum(probs_at(psi)[ks <= a]) > alpha) else Inf
  list(pvalue = min(1, max(0, p)), conditionalOddsRatio = cor, ciLow = ci_low, ciHigh = ci_high)
}

cohens_w <- function(statistic, n) {
  if (!is.finite(statistic) || !is.finite(n) || n <= 0) return(NA_real_)
  sqrt(statistic / n)
}

# Port of ChiSquared.svelte `chisquared` (the "Categorical tests" node). testType
# "independence" (default), "goodness" or "fisher". For independence and Fisher the two
# wired columns are read per `dataFormat`: "groups" (the DEFAULT, also for sessions saved
# without it) treats each column as one independent group's outcomes; "paired"
# cross-tabulates them row by row. Like the app, a result it cannot compute (too few
# categories, counts that are not counts, a table Fisher's test cannot take, an NA p-value)
# is VALID and BLANKS the ports (one NaN each).
tp_chisquared <- function(args, env) {
  x_in <- if (is.null(args$xIN)) -1 else args$xIN
  y_in <- args$yIN
  if (is.list(y_in)) y_in <- if (length(y_in)) y_in[[1]] else -1
  if (is.null(y_in)) y_in <- -1
  test_type <- if (!is.null(args$testType) && args$testType %in% c("goodness", "fisher"))
                 args$testType else "independence"
  data_format <- if (is.null(args$dataFormat)) "groups" else args$dataFormat
  correction <- !identical(args$correction, FALSE)
  is_ref <- function(id) !is.null(id) && id != -1 && !is.null(env$cols[[as.character(id)]])
  # ChiSquared.svelte clearChiOutputs: every refusal blanks every port (one NaN each), so
  # none keeps a number from an earlier run.
  blank <- function() {
    .write_result_rows(args, env, list(statistic = NaN, pvalue = NaN, df = NaN,
                                       effectSize = NaN, ciLow = NaN, ciHigh = NaN))
    TRUE
  }
  write <- function(stat, p, df, effect, ci_low = NA_real_, ci_high = NA_real_) {
    if (is.null(p) || is.na(p)) return(blank())  # the app gates the write on the p-value
    .write_result_rows(args, env, list(statistic = stat, pvalue = p, df = df,
                                       effectSize = effect, ciLow = ci_low, ciHigh = ci_high))
    TRUE
  }

  if (test_type %in% c("fisher", "independence")) {
    if (!is_ref(x_in) || !is_ref(y_in)) return(FALSE)
    rc <- env$cols[[as.character(x_in)]]; cc <- env$cols[[as.character(y_in)]]
    a <- col_data(rc, env$cols, env$raw_data); b <- col_data(cc, env$cols, env$raw_data)
    # ChiSquared.svelte pairedLookingGroups (utils/chisquare.js disjointCategories): read as
    # one column per group, two columns that each hold at least two values and share none are
    # two VARIABLES of the same subjects; the groups table is block-diagonal and its
    # chi-squared (n x (k - 1)) means nothing. Refused, and the ports are blanked (one NaN
    # each) so they never carry that number.
    if (identical(data_format, "groups")) {
      vals <- function(v) {
        v <- unlist(v, use.names = FALSE)
        unique(js_string(v[!is_missing_category(v)]))
      }
      va <- vals(a); vb <- vals(b)
      if (length(va) >= 2 && length(vb) >= 2 && !length(intersect(va, vb))) {
        return(blank())
      }
    }
    built <- if (identical(data_format, "groups"))
      groups_to_table(list(a, b), c(if (is.null(rc$name)) "Group 1" else rc$name,
                                    if (is.null(cc$name)) "Group 2" else cc$name))
      else contingency_table(a, b)
    tab <- built$table
    if (identical(test_type, "fisher")) {
      if (!(nrow(tab) == 2 && ncol(tab) == 2)) return(blank())
      alt <- if (is.null(args$alternative)) "two-sided" else args$alternative
      fx <- fisher_exact_full(tab, alt)
      if (is.null(fx)) return(blank())
      return(write(NA_real_, fx$pvalue, NA_real_, fx$conditionalOddsRatio, fx$ciLow, fx$ciHigh))
    }
    if (length(built$rowLabels) < 2 || length(built$colLabels) < 2 || sum(tab) <= 0) {
      return(blank())
    }
    res <- chi_square_independence_effects(tab, correction)
    return(write(res$statistic, res$pvalue, res$df, res$cramersV))
  }

  # goodness of fit: `gofInput` "auto" (default) reads an all-numeric column as observed
  # counts and anything else as categories (tabulated by first appearance), tested against a
  # uniform expectation; "counts" / "categories" force one reading (STAT-13). Missing cells
  # (NULL/NA, blank, NaN) are dropped first, and counts must be non-negative whole numbers,
  # else the ports are blanked (ChiSquared.svelte countsProblem).
  if (!is_ref(x_in)) return(FALSE)
  raw <- unlist(col_data(env$cols[[as.character(x_in)]], env$cols, env$raw_data),
                use.names = FALSE)
  gof_input <- if (!is.null(args$gofInput) && args$gofInput %in% c("auto", "counts", "categories"))
                 args$gofInput else "auto"
  present <- raw[!is_missing_category(raw)]
  nums <- if (is.logical(present)) rep(NA_real_, length(present))
          else suppressWarnings(as.numeric(present))
  as_counts <- identical(gof_input, "counts") ||
    (identical(gof_input, "auto") && length(present) > 0 && all(is.finite(nums)))
  if (as_counts && (!all(is.finite(nums)) || any(nums < 0) || any(nums != floor(nums)))) {
    return(blank())
  }
  observed <- if (as_counts) nums else {
    keys <- js_string(present)
    as.numeric(table(factor(keys, levels = unique(keys))))
  }
  if (length(observed) < 2) return(blank())
  res <- chi_square_goodness_of_fit(observed)
  write(res$statistic, res$pvalue, res$df, cohens_w(res$statistic, sum(observed)))
}

# LogisticRegression.svelte coerceBinary: levels are the distinct String() values of the cells
# that are not missing (is_missing_category: NULL/NA, NaN, "NaN", blank or whitespace; review
# STAT-24); all "0"/"1" -> Number(); exactly two other levels -> the later in sort order is 1;
# anything else is not binary. A missing cell is NaN in y, so the fit drops that row.
.logit_coerce_binary <- function(raw) {
  rl <- as.list(raw)
  absent <- function(v) is.null(v) || length(v) != 1 || isTRUE(is_missing_category(v))
  strs <- vapply(rl, function(v) if (absent(v)) NA_character_ else
    if (is.logical(v)) (if (v) "true" else "false") else js_string(v), character(1))
  levels <- unique(strs[!is.na(strs)])
  if (all(levels %in% c("0", "1"))) {
    return(list(y = vapply(rl, function(v) if (absent(v)) NaN else .js_number(v), numeric(1)),
                positive = "1"))
  }
  if (length(levels) != 2) return(list(y = rep(NaN, length(rl)), positive = NULL))
  # JS default sort compares UTF-16 code units; for these labels that is code-point order.
  positive <- levels[order(vapply(levels, function(l) paste(sprintf("%06x", utf8ToInt(l)),
                                                             collapse = ""), character(1)))][2]
  list(y = ifelse(is.na(strs), NaN, ifelse(strs == positive, 1, 0)), positive = positive)
}

tp_logisticregression <- function(args, env) {
  y_in <- args$yIN
  if (is.list(y_in)) y_in <- if (length(y_in)) y_in[[1]] else -1
  if (is.null(y_in)) y_in <- -1
  x_ins <- id_list(args$xIN)
  x_ins <- x_ins[vapply(x_ins, function(i) !is.null(env$cols[[as.character(i)]]), logical(1))]
  if (y_in == -1 || is.null(env$cols[[as.character(y_in)]]) || !length(x_ins)) return(FALSE)
  cb <- .logit_coerce_binary(col_data(env$cols[[as.character(y_in)]], env$cols, env$raw_data))
  # Not a binary outcome: the app reports it and writes nothing (still "valid").
  if (is.null(cb$positive)) return(TRUE)
  y <- cb$y
  preds <- lapply(x_ins, function(i) col_data(env$cols[[as.character(i)]], env$cols, env$raw_data))
  nms <- vapply(x_ins, function(i) input_label(args, env, i), character(1))
  res <- logistic_regression(y, preds, nms)
  # Too few complete rows: the app warns and writes nothing, and the node stays valid
  # (LogisticRegression.svelte returns [result, true]); this port used to return FALSE.
  if (is.null(res) || !length(res$coef)) return(TRUE)
  # Wald CI on the ODDS RATIO, matching logistic.js:164 — exp(coef +/- 1.96*se), and NA
  # rather than a bogus interval when the standard error is not finite.
  z975 <- 1.959963984540054
  ci_low <- ifelse(is.finite(res$se), exp(res$coef - z975 * res$se), NA_real_)
  ci_high <- ifelse(is.finite(res$se), exp(res$coef + z975 * res$se), NA_real_)
  .write_result_rows(args, env, list(
    term = res$term, coef = res$coef, se = res$se, z = res$z,
    pvalue = res$pvalue, oddsRatio = res$oddsRatio, ciLow = ci_low, ciHigh = ci_high))
  # Per-observation columns have a DIFFERENT length from the coefficient rows, so they go out
  # separately rather than as extra columns of the same table.
  for (key in c("outcome", "eta", "fitted")) {
    oid <- out_id(args, key)
    if (oid != -1 && !is.null(res[[key]])) {
      set_col(env, env$cols, oid, res[[key]], type = "number")
    }
  }
  # A fitted model is a valid node whether or not any output is wired, as in the app.
  TRUE
}

# interpolate.js knownPoints: house rule on both, Number(), finite only, sorted by x (stable),
# duplicate x keeps the LATER value.
interp_known_points <- function(x_data, y_data) {
  xl <- as.list(x_data); yl <- as.list(y_data)
  n <- min(length(xl), length(yl))
  xs <- numeric(0); ys <- numeric(0)
  for (i in seq_len(n)) {
    if (.js_invalid(xl[[i]]) || .js_invalid(yl[[i]])) next
    x <- .js_number(xl[[i]]); y <- .js_number(yl[[i]])
    if (is.finite(x) && is.finite(y)) { xs <- c(xs, x); ys <- c(ys, y) }
  }
  o <- order(xs, method = "radix")
  xs <- xs[o]; ys <- ys[o]
  if (length(xs) > 1) {
    # Keep the LAST of each run of equal x (the later value wins).
    keep <- c(xs[-1] != xs[-length(xs)], TRUE)
    xs <- xs[keep]; ys <- ys[keep]
  }
  list(xs = xs, ys = ys)
}

# Largest i (1-based) with xs[i] <= q, clamped to [1, n-1] (interpolate.js bracket).
.interp_bracket <- function(xs, q) {
  n <- length(xs)
  if (q <= xs[1]) return(1)
  if (q >= xs[n]) return(n - 1)
  lo <- 1; hi <- n
  while (hi - lo > 1) {
    mid <- (lo + hi) %/% 2
    if (xs[mid] <= q) lo <- mid else hi <- mid
  }
  lo
}

# interpolate.js makeInterpolator: NO extrapolation; linear, nearest (tie to the lower
# point) or natural cubic spline.
make_interpolator <- function(xs, ys, method = "linear") {
  n <- length(xs)
  if (n == 0) return(function(q) NaN)
  inner <- if (n == 1) function(q) ys[1]
  else if (identical(method, "nearest")) function(q) {
    if (q <= xs[1]) return(ys[1])
    if (q >= xs[n]) return(ys[n])
    i <- .interp_bracket(xs, q)
    if (q - xs[i] <= xs[i + 1] - q) ys[i] else ys[i + 1]
  } else if (identical(method, "spline")) {
    y2 <- numeric(n); u <- numeric(n)
    if (n > 2) for (i in 2:(n - 1)) {
      sig <- (xs[i] - xs[i - 1]) / (xs[i + 1] - xs[i - 1])
      p <- sig * y2[i - 1] + 2
      y2[i] <- (sig - 1) / p
      ui <- (ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]) - (ys[i] - ys[i - 1]) / (xs[i] - xs[i - 1])
      u[i] <- (6 * ui) / (xs[i + 1] - xs[i - 1])
      u[i] <- (u[i] - sig * u[i - 1]) / p
    }
    for (k in (n - 1):1) y2[k] <- y2[k] * y2[k + 1] + u[k]
    function(q) {
      if (q <= xs[1]) return(ys[1])
      if (q >= xs[n]) return(ys[n])
      klo <- .interp_bracket(xs, q); khi <- klo + 1
      h <- xs[khi] - xs[klo]
      a <- (xs[khi] - q) / h; b <- (q - xs[klo]) / h
      a * ys[klo] + b * ys[khi] + ((a^3 - a) * y2[klo] + (b^3 - b) * y2[khi]) * (h * h) / 6
    }
  } else function(q) {
    if (q <= xs[1]) return(ys[1])
    if (q >= xs[n]) return(ys[n])
    i <- .interp_bracket(xs, q)
    t <- (q - xs[i]) / (xs[i + 1] - xs[i])
    ys[i] + t * (ys[i + 1] - ys[i])
  }
  function(q) if (is.finite(q) && q >= xs[1] && q <= xs[n]) inner(q) else NaN
}

# interpolate.js MAX_GRID_POINTS: the largest resample grid (a guard against a step in the
# wrong units). Past it nothing is resampled and the same warning as the app's is given.
MAX_GRID_POINTS <- 2e6

# interpolate.js gridPointCount: points in make_grid(start, end, step), 0 if invalid.
grid_point_count <- function(start, end, step) {
  if (!all(is.finite(c(start, end, step))) || step <= 0 || end < start) return(0)
  floor((end - start) / step + 1e-9) + 1
}

# interpolate.js readable: 6 significant figures, never in exponent form, thousands
# separated. signif rounds an exact binary tie (976.5625) half to even where JS toPrecision
# rounds it up; the 1e-15 nudge sends such a tie up too and moves nothing else.
readable_number <- function(v) {
  trimws(format(signif(v * (1 + 1e-15), 6), scientific = FALSE, big.mark = ",", digits = 15))
}

# A whole number with thousands separators, at any size (formatC "d" stops at 2^31).
.thousands <- function(n) trimws(format(n, big.mark = ",", scientific = FALSE))

# interpolate.js gridTooLargeWarning: the warning text, or NULL when the grid fits.
# `lead` says what was refused and `hint` is any other way out after the step.
grid_too_large_warning <- function(start, end, step, unit = "", max_points = MAX_GRID_POINTS,
                                   lead = "Nothing was resampled",
                                   hint = ", or a shorter start to end range") {
  count <- grid_point_count(start, end, step)
  if (count <= max_points) return(NULL)
  need <- (end - start) / (max_points - 1)
  mag <- 10^(floor(log10(need)) - 1)
  min_step <- ceiling(need / mag - 1e-9) * mag
  paste0(lead, ": a step of ", readable_number(step), unit, " over ",
         readable_number(end - start), unit, " gives ",
         .thousands(count), " grid points, more than the limit of ",
         .thousands(max_points), ". Use a step of at least ",
         readable_number(min_step), unit, hint, ".")
}

# Parity probe for the resample-grid limit: the grid size and the warning ("" if none).
interpolate_grid_limit <- function(unused, start, end, step, unit = "") {
  w <- grid_too_large_warning(start, end, step, unit)
  list(count = grid_point_count(start, end, step), warning = if (is.null(w)) "" else w)
}

# interpolate.js makeGrid: start + i * step (no accumulated drift), end inclusive.
make_grid <- function(start, end, step, max_points = MAX_GRID_POINTS) {
  count <- grid_point_count(start, end, step)
  if (count == 0 || count > max_points) return(numeric(0))
  start + (seq_len(count) - 1) * step
}

# outputXSequence.js: "Specify output x values" > Sequence on the fitting nodes (see the
# Python port output_x_sequence for the rules: min to max of the valid x in the fit's frame,
# every outputXStep (default span / 500 snapped to 1-2-5), max included when on the grid,
# refused past MAX_GRID_POINTS with the shared warning).
OUTPUT_X_DEFAULT_POINTS <- 500
OUTPUT_X_LIMIT_LEAD <- "No output x sequence was made (the fit is shown at the input x)"

.output_x_specified <- function(args) {
  v <- args$outputX
  !is.null(v) && length(v) == 1 && !is.na(v) && v != -1
}
.output_x_is_sequence <- function(args) {
  .output_x_specified(args) && identical(args$outputXMode, "sequence")
}

# outputXSequence.js niceStep: the nearest 1-2-5 number on a log scale, or NULL.
nice_step <- function(v) {
  if (!is.numeric(v) || length(v) != 1 || !is.finite(v) || v <= 0) return(NULL)
  e <- floor(log10(v))
  scale <- function(c, k) if (k >= 0) c * 10^k else c / 10^(-k)
  m <- v / scale(1, e)
  k <- if (m < sqrt(2)) 1 else if (m < sqrt(10)) 2 else if (m < sqrt(50)) 5 else 10
  if (k == 10) scale(1, e + 1) else scale(k, e)
}

.output_x_range <- function(values) {
  vals <- Filter(function(e) !.js_invalid(e), as.list(values))
  nums <- vapply(vals, .js_number, numeric(1))
  nums <- nums[is.finite(nums)]
  if (!length(nums)) return(NULL)
  lo <- min(nums); hi <- max(nums)
  if (hi > lo) c(lo, hi) else NULL
}

default_output_x_step <- function(values) {
  r <- .output_x_range(values)
  if (is.null(r)) NULL else nice_step((r[2] - r[1]) / OUTPUT_X_DEFAULT_POINTS)
}

# list(values, step, warning); values NULL when no sequence is made.
output_x_sequence <- function(values, step, unit = "") {
  r <- .output_x_range(values)
  if (is.null(r)) return(list(values = NULL, step = NULL, warning = NULL))
  s <- if (is.null(step) || identical(step, "")) NaN else suppressWarnings(as.numeric(step))
  if (length(s) != 1 || !is.finite(s) || s <= 0) s <- default_output_x_step(values)
  if (is.null(s) || !(s > 0)) return(list(values = NULL, step = NULL, warning = NULL))
  if (grid_point_count(r[1], r[2], s) > MAX_GRID_POINTS) {
    return(list(values = NULL, step = s,
                warning = grid_too_large_warning(r[1], r[2], s, unit, MAX_GRID_POINTS,
                                                 lead = OUTPUT_X_LIMIT_LEAD, hint = "")))
  }
  list(values = make_grid(r[1], r[2], s), step = s, warning = NULL)
}

# outputXSequence.js resolveOutputX: list(origin, out) like fit_time_frame.
resolve_output_x <- function(x_col, args, cols, raw_data) {
  if (!.output_x_is_sequence(args)) {
    out_col <- if (.output_x_specified(args)) cols[[as.character(args$outputX)]] else NULL
    return(fit_time_frame(x_col, out_col, cols, raw_data))
  }
  is_time <- identical(x_col$type, "time")
  xs <- t_for_col(x_col, cols, raw_data)
  sq <- output_x_sequence(xs, args$outputXStep, if (is_time) " h" else "")
  list(origin = time_origin_ms(x_col, cols, raw_data), out = sq$values)
}

# Parity probe for the output x sequence (see the Python port output_x_sequence_probe).
output_x_sequence_probe <- function(values, step, unit = "") {
  sq <- output_x_sequence(values, step, unit)
  v <- sq$values
  d <- default_output_x_step(values)
  list(defaultStep = if (is.null(d)) NaN else d,
       count = length(v),
       first = if (length(v)) v[1] else NaN,
       last = if (length(v)) v[length(v)] else NaN,
       step = if (is.null(sq$step)) NaN else sq$step,
       warning = if (is.null(sq$warning)) "" else sq$warning)
}

# Port of Interpolate.svelte interpolatedata, matching the Python port: 'fill' keeps every
# input row and reads its y off the interpolant at its own x (a row with a present y but a
# missing x keeps its own y); 'resample' builds make_grid(start, end, step) in x units (hours
# for a time x). A time x is written back as epoch ms from the earliest time.
tp_interpolate <- function(args, env) {
  x_in <- if (is.null(args$xIN)) -1 else args$xIN
  y_ins <- id_list(args$yIN)
  if (x_in == -1 || is.null(env$cols[[as.character(x_in)]]) || !length(y_ins)) return(FALSE)
  mode <- if (identical(args$mode, "resample")) "resample" else "fill"
  method <- if (!is.null(args$method) && args$method %in% c("linear", "nearest", "spline"))
    args$method else "linear"
  x_col <- env$cols[[as.character(x_in)]]
  is_time <- identical(x_col$type, "time")
  x_raw <- col_data(x_col, env$cols, env$raw_data)
  x_interp <- if (is_time) col_hours(x_col, env$cols, env$raw_data) else x_raw
  xr_num <- vapply(as.list(x_raw), function(v) if (.js_invalid(v)) NA_real_ else .js_number(v),
                   numeric(1))
  baseline <- if (is_time && any(!is.na(xr_num))) time_origin_ms(x_col, env$cols, env$raw_data) else 0
  is_num1 <- function(v) is.numeric(v) && length(v) == 1 && is.finite(v)

  if (identical(mode, "resample")) {
    xi <- unlist(lapply(as.list(x_interp), function(v) if (is_num1(v)) v else NULL))
    if (!length(xi)) return(FALSE)
    start <- if (is_num1(args$start)) args$start else min(xi)
    end <- if (is_num1(args$end)) args$end else max(xi)
    step <- .js_number(args$step)
    too_large <- grid_too_large_warning(start, end, step, if (is_time) " h" else "")
    if (!is.null(too_large)) {
      # The app shows this on the node and empties the outputs.
      warning(paste0("Interpolate: ", too_large), call. = FALSE)
      return(FALSE)
    }
    query <- make_grid(start, end, step)
    if (!length(query)) return(FALSE)
    out_x <- if (is_time) baseline + query * 3600000 else query
  } else {
    query <- x_interp
    out_x <- x_raw
  }
  ql <- as.list(query)
  y_res <- list()
  for (y_id in y_ins) {
    yk <- as.character(y_id)
    if (is.null(env$cols[[yk]])) next
    y_data <- col_data(env$cols[[yk]], env$cols, env$raw_data)
    kp <- interp_known_points(x_interp, y_data)
    if (!length(kp$xs)) next
    f <- make_interpolator(kp$xs, kp$ys, method)
    yl <- as.list(y_data)
    vals <- vapply(seq_along(ql), function(i) {
      q <- ql[[i]]
      if (.js_invalid(q)) {
        if (identical(mode, "fill") && i <= length(yl) && !.js_invalid(yl[[i]]))
          return(.js_number(yl[[i]]))
        return(NaN)
      }
      f(.js_number(q))
    }, numeric(1))
    y_res[[yk]] <- vals
  }
  if (!length(y_res)) return(FALSE)
  ox <- out_id(args, "interpx")
  if (ox != -1) {
    set_col(env, env$cols, ox, out_x, type = if (is_time) "time" else "number")
    for (yk in names(y_res))
      set_col(env, env$cols, out_id(args, paste0("interpy_", yk)), y_res[[yk]], type = "number")
  }
  TRUE
}

# ---------------------------------------------------------------------------
# Circular (directional) statistics
# ---------------------------------------------------------------------------

# Drop non-finite angles. Absent is not zero: a missing phase must not be counted as
# pointing at 0 rad, which would drag the mean direction toward it.
clean_angles <- function(angles_rad) {
  v <- suppressWarnings(as.numeric(unlist(angles_rad, use.names = FALSE)))
  v[is.finite(v)]
}

to_radians <- function(v, unit = "radians", period = 24) {
  vv <- suppressWarnings(as.numeric(v))
  if (length(vv) != 1 || !is.finite(vv)) return(NA_real_)
  if (identical(unit, "degrees")) return(vv * pi / 180)
  if (identical(unit, "hours")) {
    p <- if (is.finite(period) && period > 0) period else 24
    return((vv / p) * 2 * pi)
  }
  vv
}

angles_col_to_radians <- function(data, unit, period) {
  vapply(data, function(v) {
    if (is.null(v) || length(v) != 1) return(NA_real_)
    if (is.character(v) && !nzchar(trimws(v))) return(NA_real_)
    to_radians(v, unit, period)
  }, numeric(1), USE.NAMES = FALSE)
}

circular_mean <- function(angles_rad) {
  a <- clean_angles(angles_rad)
  n <- length(a)
  if (!n) return(list(meanAngle = NA_real_, R = NA_real_, n = 0, C = NA_real_, S = NA_real_))
  C <- mean(cos(a)); S <- mean(sin(a))
  ma <- atan2(S, C)
  # Wrapped into [0, 2pi) rather than left in atan2's (-pi, pi]: the acrophase is reported
  # as a time of day, and a negative one reads as the previous day.
  if (ma < 0) ma <- ma + 2 * pi
  list(meanAngle = ma, R = sqrt(C * C + S * S), n = n, C = C, S = S)
}

# Upper-tail p of Rayleigh's z (circular.js rayleighPValue): Zar (1999) eq. 27.4 (Greenwood and
# Durand 1955; as CircStat circ_rtest and pingouin circ_rayleigh),
# p = exp(sqrt(1 + 4n + 4(n^2 - Rn^2)) - (1 + 2n)) with Rn^2 = n z, in the equal form that does
# not cancel at large n. Always in (0, 1]; the second-order series used before (the one in
# circular::rayleigh.test) went negative for a tight small sample and was clamped to p = 0.
rayleigh_p_value <- function(n, z) {
  if (!is.finite(n) || !(n > 0) || !is.finite(z)) return(NA_real_)
  m <- 1 + 2 * n
  root <- sqrt(max(0, m * m - 4 * n * z))
  min(1, exp((-4 * n * z) / (root + m)))
}

# Rayleigh test of uniformity; p from rayleigh_p_value (Zar 1999, eq. 27.4).
rayleigh_test <- function(angles_rad) {
  cm <- circular_mean(angles_rad)
  n <- cm$n
  if (!n) return(list(n = 0, R = NA_real_, meanAngle = NA_real_, z = NA_real_, pValue = NA_real_))
  R <- cm$R
  z <- n * R * R
  p <- rayleigh_p_value(n, z)
  list(n = n, R = R, meanAngle = cm$meanAngle, z = z, pValue = p)
}

resultant <- function(angles_rad) {
  a <- clean_angles(angles_rad)
  n <- length(a)
  C <- sum(cos(a)); S <- sum(sin(a))
  r <- sqrt(C * C + S * S)
  list(n = n, C = C, S = S, r = r, rBar = if (n > 0) r / n else NA_real_)
}

# Concentration parameter from the mean resultant length (Fisher 1993, piecewise approx).
kappa_from_rbar <- function(r_bar) {
  if (!is.finite(r_bar) || r_bar <= 0) return(0)
  if (r_bar >= 1) return(Inf)
  if (r_bar < 0.53) return(2 * r_bar + r_bar^3 + (5 * r_bar^5) / 6)
  if (r_bar < 0.85) return(-0.4 + 1.39 * r_bar + 0.43 / (1 - r_bar))
  1 / (r_bar^3 - 4 * r_bar^2 + 3 * r_bar)
}

p_upper_from_f <- function(F, df1, df2) {
  if (!is.finite(F) || !is.finite(df1) || !is.finite(df2)) return(NA_real_)
  if (df1 <= 0 || df2 <= 0 || F < 0) return(NA_real_)
  pf(F, df1, df2, lower.tail = FALSE)
}

# Watson-Williams test for equal mean directions across groups.
watson_williams <- function(groups_of_angles) {
  groups <- Filter(function(g) g$n > 0, lapply(groups_of_angles, resultant))
  k <- length(groups)
  invalid <- list(k = k, N = 0, F = NA_real_, df1 = NA_real_, df2 = NA_real_,
                  kappa = NA_real_, beta = NA_real_, Rsum = NA_real_, r = NA_real_,
                  pValue = NA_real_, valid = FALSE)
  if (k < 2) return(invalid)
  N <- sum(vapply(groups, function(g) g$n, numeric(1)))
  if (N <= k) { invalid$N <- N; return(invalid) }
  Rsum <- sum(vapply(groups, function(g) g$r, numeric(1)))
  Cp <- sum(vapply(groups, function(g) g$C, numeric(1)))
  Sp <- sum(vapply(groups, function(g) g$S, numeric(1)))
  r <- sqrt(Cp * Cp + Sp * Sp)
  kappa <- kappa_from_rbar(Rsum / N)
  beta <- if (kappa == 0) Inf else 1 + 3 / (8 * kappa)
  denom <- (k - 1) * (N - Rsum)
  F <- if (denom == 0) {
    if ((Rsum - r) == 0) 0 else Inf
  } else beta * (N - k) * (Rsum - r) / denom
  df1 <- k - 1; df2 <- N - k
  p <- if (is.finite(F)) p_upper_from_f(F, df1, df2) else if (is.infinite(F)) 0 else NA_real_
  list(k = k, N = N, F = F, df1 = df1, df2 = df2, kappa = kappa, beta = beta,
       Rsum = Rsum, r = r, pValue = p, valid = TRUE)
}


# Weighted-mode helpers for RayleighTest, when a time column supplies the angle and the Y
# value supplies the weight.

# Hours for the weighted-mode time input. A 'time' column is epoch-ms -> ABSOLUTE hours with
# NO baseline subtraction, which is deliberately NOT col_hours(): the phase is a time of day,
# so shifting it by the recording start would rotate every point.
#
# `zone`: the clock the times are read on (circularPlot.js columnToPhaseHours: the Circular
# phase plot passes the time column's clock zone, a legacy session "utc"; the Rayleigh node
# passes none, as the app's does): each time is its wall clock there, with its own offset.
column_to_phase_hours <- function(data, col_type, zone = "utc") {
  shift <- identical(col_type, "time") && !is.null(zone) && !identical(zone, "utc")
  vapply(data, function(v) {
    if (is.null(v) || length(v) != 1) return(NA_real_)
    if (is.character(v) && !nzchar(trimws(v))) return(NA_real_)
    n <- suppressWarnings(as.numeric(v))
    if (length(n) != 1 || !is.finite(n)) return(NA_real_)
    if (!identical(col_type, "time")) return(n)
    (if (shift) instant_to_wall_clock(n, zone) else n) / 3600000
  }, numeric(1), USE.NAMES = FALSE)
}

# Fold hours modulo the period and map onto the circle. The double modulo keeps a negative
# hour (a phase before the origin) on the circle rather than off it.
time_to_angle_rad <- function(hours, period) {
  if (!is.finite(hours)) return(NA_real_)
  p <- if (is.finite(period) && period > 0) period else 24
  ((hours %% p + p) %% p) / p * (2 * pi)
}

weighted_circular_mean <- function(angles_rad, weights) {
  a <- suppressWarnings(as.numeric(unlist(angles_rad, use.names = FALSE)))
  w <- suppressWarnings(as.numeric(unlist(weights, use.names = FALSE)))
  m <- min(length(a), length(w))
  a <- a[seq_len(m)]; w <- w[seq_len(m)]
  ok <- is.finite(a) & is.finite(w)
  n <- sum(ok)
  if (!n) return(list(meanAngle = NA_real_, R = NA_real_, n = 0, W = NA_real_,
                      C = NA_real_, S = NA_real_))
  C <- sum(w[ok] * cos(a[ok])); S <- sum(w[ok] * sin(a[ok])); W <- sum(w[ok])
  if (W <= 0) return(list(meanAngle = NA_real_, R = NA_real_, n = n, W = W,
                          C = NA_real_, S = NA_real_))
  mean_a <- atan2(S, C)
  if (mean_a < 0) mean_a <- mean_a + 2 * pi
  list(meanAngle = mean_a, R = sqrt(C * C + S * S) / W, n = n, W = W, C = C, S = S)
}

# Rayleigh on weighted data. The EFFECTIVE n is W^2 / sum(w^2) (Kish), not the row count:
# a handful of large weights carries less evidence than the same number of equal ones, and
# using n would overstate significance.
weighted_rayleigh <- function(angles_rad, weights) {
  cm <- weighted_circular_mean(angles_rad, weights)
  a <- suppressWarnings(as.numeric(unlist(angles_rad, use.names = FALSE)))
  w <- suppressWarnings(as.numeric(unlist(weights, use.names = FALSE)))
  m <- min(length(a), length(w))
  ok <- is.finite(a[seq_len(m)]) & is.finite(w[seq_len(m)])
  sum_sq <- sum(w[seq_len(m)][ok]^2)
  n <- cm$n; R <- cm$R; W <- cm$W
  if (!n || !is.finite(W) || W <= 0 || sum_sq <= 0 || !is.finite(R)) {
    return(list(n = n, nEff = NA_real_, R = NA_real_, meanAngle = NA_real_,
                z = NA_real_, pValue = NA_real_,
                W = if (is.finite(W)) W else NA_real_))
  }
  n_eff <- (W * W) / sum_sq
  z <- n_eff * R * R
  p <- rayleigh_p_value(n_eff, z)
  list(n = n, nEff = n_eff, R = R, meanAngle = cm$meanAngle, z = z, pValue = p, W = W)
}

# ---------------------------------------------------------------------------
# Circadian Function Index
# ---------------------------------------------------------------------------

clamp01 <- function(v) {
  if (!is.finite(v)) return(NA_real_)
  min(1, max(0, v))
}

# CFI = mean of IS, the COMPLEMENT of IV (rescaled so higher is better), and RA.
# Ortiz-Tudela et al. IV runs 0..2 with LOW meaning consolidated, so (2 - IV) / 2 flips it
# into the same "higher is better" 0..1 sense as the other two before averaging.
circadian_function_index <- function(IS = NA_real_, IV = NA_real_, RA = NA_real_) {
  is_c <- clamp01(IS)
  iv_c <- if (is.finite(IV)) clamp01((2 - IV) / 2) else NA_real_
  ra_c <- clamp01(RA)
  comps <- list(IS = is_c, IVcomplement = iv_c, RA = ra_c)
  if (!is.finite(is_c) || !is.finite(iv_c) || !is.finite(ra_c)) {
    return(list(CFI = NA_real_, components = comps))
  }
  list(CFI = (is_c + iv_c + ra_c) / 3, components = comps)
}

# --- the analyses ----------------------------------------------------------

tp_fdrcorrection <- function(args, env) {
  x_in <- if (is.null(args$xIN)) -1 else args$xIN
  k <- as.character(x_in)
  if (x_in == -1 || is.null(env$cols[[k]])) return(FALSE)
  data <- col_data(env$cols[[k]], env$cols, env$raw_data)
  if (!length(data)) return(FALSE)
  # Legacy / R-style names are the method they name; an unknown name gives no result.
  method <- normalise_p_adjust_method(if (is.null(args$method)) "benjamini-hochberg" else args$method)
  if (!(method %in% c("none", "bonferroni", "holm",
                      "benjamini-hochberg", "benjamini-yekutieli"))) {
    return(FALSE)
  }
  alpha <- suppressWarnings(as.numeric(if (is.null(args$alpha)) 0.05 else args$alpha))
  if (length(alpha) != 1 || !is.finite(alpha)) alpha <- 0.05
  padj <- p_adjust(data, method)$adjusted
  # A test that could not run stays NA rather than becoming "not rejected": absence of a
  # p-value is not evidence against the hypothesis.
  reject <- ifelse(is.finite(padj), as.numeric(padj < alpha), NA_real_)
  set_col(env, env$cols, out_id(args, "padj"), padj, type = "number")
  set_col(env, env$cols, out_id(args, "reject"), reject, type = "number")
  sum(is.finite(padj)) > 0
}

tp_circadianfunctionindex <- function(args, env) {
  x_in <- if (is.null(args$xIN)) -1 else args$xIN
  y_ins <- id_list(args$yIN)
  if (x_in == -1 || is.null(env$cols[[as.character(x_in)]]) || !length(y_ins)) return(FALSE)
  epoch <- as.numeric(if (is.null(args$epochHours)) 1 else args$epochHours)
  period <- as.numeric(if (is.null(args$period)) 24 else args$period)
  m_window <- as.numeric(if (is.null(args$mWindow)) 10 else args$mWindow)
  l_window <- as.numeric(if (is.null(args$lWindow)) 5 else args$lWindow)
  # Absent (a session saved before the option) = off, as CircadianFunctionIndex.svelte;
  # the CFI folds the IS/IV/RA of the same whole days the Nonparametric RA node uses.
  full_days <- isTRUE(args$fullDays)
  t <- t_for_col(env$cols[[as.character(x_in)]], env$cols, env$raw_data)
  if (!length(t)) return(FALSE)
  # Day start and valid-day rule, as tp_nonparametricra (absent = first sample, every day).
  day_origin <- node_day_origin(args$dayStart, args$dayStartTime, env$cols[[as.character(x_in)]],
                                env$cols, env$raw_data, node = "Circadian Function Index")
  mvh <- .num_or0(args$minValidHours); mvd <- .num_or0(args$minValidDays)
  per_y <- list(); any_valid <- FALSE
  for (y_id in y_ins) {
    yk <- as.character(y_id)
    if (is.null(env$cols[[yk]])) next
    y <- col_data(env$cols[[yk]], env$cols, env$raw_data)
    if (!length(y)) next
    res <- compute_npcra(t, y, epoch, period, m_window, l_window, full_days = full_days,
                         day_origin = day_origin, min_valid_hours = mvh,
                         min_valid_days = npcra_refuse_below_days(mvh, mvd),
                         bin_lead = bin_series_lead_of(env$cols[[as.character(x_in)]], env$cols, t))
    if (is.null(res)) next
    node_warning("Circadian Function Index",
                 valid_days_refusal(env$cols[[yk]]$name, res, mvh, mvd))
    node_warning("Circadian Function Index",
                 few_valid_days_warning(env$cols[[yk]]$name, res, mvh, mvd))
    node_warning("Circadian Function Index",
                 days_dropped_notice(env$cols[[yk]]$name, res, mvh))
    per_y[[yk]] <- list(CFI = circadian_function_index(res$IS, res$IV, res$RA)$CFI,
                        IS = res$IS, IV = res$IV, RA = res$RA)
    any_valid <- TRUE
  }
  if (!any_valid) return(FALSE)
  for (key in c("CFI", "IS", "IV", "RA")) {
    arr <- vapply(y_ins, function(y) {
      r <- per_y[[as.character(y)]]
      if (is.null(r)) NA_real_ else as.numeric(r[[key]])
    }, numeric(1))
    set_col(env, env$cols, out_id(args, key), arr, type = "number")
  }
  TRUE
}

tp_rayleightest <- function(args, env) {
  y_ins <- id_list(args$yIN)
  if (!length(y_ins)) return(FALSE)
  unit <- if (is.null(args$unit)) "radians" else args$unit
  period <- suppressWarnings(as.numeric(if (is.null(args$period)) 24 else args$period))
  if (length(period) != 1 || !is.finite(period)) period <- 24

  # `timeIN`, when wired, switches the node to amplitude-weighted mode: the time column
  # supplies the angle, the Y value is the weight, and `unit` is ignored.
  time_in <- if (is.null(args$timeIN)) -1 else args$timeIN
  time_col <- if (time_in != -1) env$cols[[as.character(time_in)]] else NULL

  per_y <- list(); any_valid <- FALSE
  for (y_id in y_ins) {
    yk <- as.character(y_id)
    if (is.null(env$cols[[yk]])) next
    y_col <- env$cols[[yk]]
    if (!is.null(time_col)) {
      angles <- vapply(column_to_phase_hours(col_data(time_col, env$cols, env$raw_data),
                                             time_col$type),
                       time_to_angle_rad, numeric(1), period)
      st <- weighted_rayleigh(angles, col_data(y_col, env$cols, env$raw_data))
      if (st$n > 0) {
        # Scaled by the DISPLAY period, which falls back to 24 when period <= 0 — the same
        # fallback time_to_angle_rad already applies, so the angle and its label agree.
        dp <- if (is.finite(period) && period > 0) period else 24
        mv <- if (is.finite(st$meanAngle)) (st$meanAngle / (2 * pi)) * dp else NA_real_
        # No z or p in timed mode (FIT-11), as weightedSeriesStats: the weights are the
        # series' values, so the weighted Rayleigh p moves with a constant baseline.
        per_y[[yk]] <- list(R = st$R, z = NA_real_, pValue = NA_real_,
                            meanAngle = st$meanAngle, meanValue = mv)
        any_valid <- TRUE
      }
      next
    }
    angles <- angles_col_to_radians(col_data(y_col, env$cols, env$raw_data), unit, period)
    res <- rayleigh_test(angles)
    if (res$n > 0) {
      mean_value <- if (is.finite(res$meanAngle)) (res$meanAngle / (2 * pi)) * period else NA_real_
      per_y[[yk]] <- c(res, list(meanValue = mean_value))
      any_valid <- TRUE
    }
  }
  if (!any_valid) return(FALSE)
  fields <- c(R = "R", z = "z", pvalue = "pValue", acrophase = "meanValue")
  for (key in names(fields)) {
    arr <- vapply(y_ins, function(y) {
      r <- per_y[[as.character(y)]]
      if (is.null(r)) NA_real_ else as.numeric(r[[fields[[key]]]])
    }, numeric(1))
    set_col(env, env$cols, out_id(args, key), arr, type = "number")
  }
  # Watson-Williams is a SINGLE F/p across the groups, and is meaningless in timed mode
  # (yIN then holds amplitudes, not event angles). The ports are always written so they stay
  # numeric and present; NaN means "not run", not "no difference".
  ww_F <- NA_real_; ww_p <- NA_real_
  if (isTRUE(args$showWatsonWilliams) && is.null(time_col)) {
    groups <- lapply(y_ins, function(y) {
      yk <- as.character(y)
      if (is.null(env$cols[[yk]])) return(numeric(0))
      angles_col_to_radians(col_data(env$cols[[yk]], env$cols, env$raw_data), unit, period)
    })
    result <- watson_williams(groups)
    if (isTRUE(result$valid)) { ww_F <- result$F; ww_p <- result$pValue }
  }
  set_col(env, env$cols, out_id(args, "F"), ww_F, type = "number")
  set_col(env, env$cols, out_id(args, "ww_pvalue"), ww_p, type = "number")
  TRUE
}

# ---------------------------------------------------------------------------
# Population-mean cosinor (src/lib/utils/populationCosinor.js)
# ---------------------------------------------------------------------------
#
# One rhythm for a population from one cosinor per individual; no refit. Line-for-line port of
# populationCosinor.js (the derivation and the references are in that file's header):
# Bingham et al. 1982 (Chronobiologia 9:397-439); Cornelissen 2014 (Theor Biol Med Model 11:16),
# Eq. 20 to 24. The F quantile is qf (the JS uses the closed form for 2 numerator df), so the
# parity fixtures check one against the other. `limits` "separate" gives the one-at-a-time limits
# of R cosinor2 0.2.1 (attributed there to Bingham et al. 1982), with the three deliberate
# departures listed in the JS header (step 7).

POPULATION_COSINOR_MIN_K <- 3
PC_PERIOD_TOLERANCE <- 1e-3
PC_SINGULAR_TOLERANCE <- 1e-12
PC_GRID_STEPS <- 360
PC_GOLDEN_ITERATIONS <- 80
PC_INV_PHI <- (sqrt(5) - 1) / 2

# A column as numbers, one per row; NULL, blank and non-numeric cells are NA (a missing value).
pc_clean_numbers <- function(d) {
  if (is.null(d) || !length(d)) return(numeric(0))
  vapply(as.list(d), function(v) {
    if (is.null(v) || length(v) != 1 || is.logical(v)) return(NA_real_)
    if (is.character(v) && grepl("^\\s*$", v, perl = TRUE)) return(NA_real_)
    n <- suppressWarnings(as.numeric(v))
    if (is.finite(n)) n else NA_real_
  }, numeric(1))
}

pc_golden_min <- function(fn, lo, hi) {
  a <- lo; b <- hi
  c <- b - PC_INV_PHI * (b - a)
  d <- a + PC_INV_PHI * (b - a)
  fc <- fn(c); fd <- fn(d)
  for (i in seq_len(PC_GOLDEN_ITERATIONS)) {
    if (fc < fd) {
      b <- d
      d <- c
      fd <- fc
      c <- b - PC_INV_PHI * (b - a)
      fc <- fn(c)
    } else {
      a <- c
      c <- d
      fc <- fd
      d <- a + PC_INV_PHI * (b - a)
      fd <- fn(d)
    }
  }
  min(fc, fd)
}

# Nearest and farthest distance from the pole to the ellipse (x - m)' W^-1 (x - m) = 1.
ellipse_pole_distances <- function(m1, m2, w11, w12, w22) {
  l11 <- sqrt(w11)
  l21 <- w12 / l11
  l22 <- sqrt(max(0, w22 - l21 * l21))
  dist2 <- function(theta) {
    ct <- cos(theta); st <- sin(theta)
    x1 <- m1 + l11 * ct
    x2 <- m2 + l21 * ct + l22 * st
    x1 * x1 + x2 * x2
  }
  neg_dist2 <- function(theta) -dist2(theta)
  step <- 2 * pi / PC_GRID_STEPS
  i_min <- 0; i_max <- 0
  f_min <- Inf; f_max <- -Inf
  for (i in 0:(PC_GRID_STEPS - 1)) {
    f <- dist2(i * step)
    if (f < f_min) { f_min <- f; i_min <- i }
    if (f > f_max) { f_max <- f; i_max <- i }
  }
  min2 <- min(f_min, pc_golden_min(dist2, (i_min - 1) * step, (i_min + 1) * step))
  max2 <- max(f_max, -pc_golden_min(neg_dist2, (i_max - 1) * step, (i_max + 1) * step))
  list(min = sqrt(max(0, min2)), max = sqrt(max2))
}

# The two rays from the pole that touch the ellipse, as angles from the direction of m.
ellipse_pole_tangents <- function(m1, m2, w11, w12, w22) {
  amp <- sqrt(m1 * m1 + m2 * m2)
  u1 <- m1 / amp; u2 <- m2 / amp
  w_along <- u1 * u1 * w11 + 2 * u1 * u2 * w12 + u2 * u2 * w22
  w_across <- u2 * u2 * w11 - 2 * u1 * u2 * w12 + u1 * u1 * w22
  w_cross <- u1 * u2 * (w22 - w11) + (u1 * u1 - u2 * u2) * w12
  disc <- w_cross * w_cross + (amp * amp - w_along) * w_across
  q <- if (disc >= 0) sqrt(disc) else NaN
  list(low = atan2(-w_across, q - w_cross), high = atan2(w_across, w_cross + q))
}

pc_wrap_turn <- function(value, full, signed) {
  if (!is.finite(value) || !(full > 0)) return(NA_real_)
  w <- value - floor(value / full) * full
  # A mean a rounding error below zero would otherwise read as a full turn (24 h, not 0).
  if (w >= full || full - w < 1e-9 * full) w <- 0
  if (signed && w > full / 2) w <- w - full
  w
}

# populationCosinor.js populationCosinor. `mesor` and `period_col` may be NULL.
population_cosinor <- function(mesor, amplitude, acrophase, period_col = NULL,
                               unit = "hours", period = 24, alpha = 0.05,
                               limits = "joint") {
  unit <- if (identical(unit, "radians") || identical(unit, "degrees")) unit else "hours"
  limits <- if (identical(limits, "separate")) "separate" else "joint"
  alpha_in <- suppressWarnings(as.numeric(if (is.null(alpha)) NA else alpha))
  alpha <- if (length(alpha_in) == 1 && is.finite(alpha_in) && alpha_in > 0 && alpha_in < 1)
    alpha_in else 0.05
  period_arg <- suppressWarnings(as.numeric(if (is.null(period)) NA else period))
  period_arg <- if (length(period_arg) == 1 && is.finite(period_arg) && period_arg > 0)
    period_arg else 24

  amp_in <- pc_clean_numbers(amplitude)
  acr_in <- pc_clean_numbers(acrophase)
  has_mesor <- !is.null(mesor)
  has_period <- !is.null(period_col)
  mes_in <- if (has_mesor) pc_clean_numbers(mesor) else numeric(0)
  per_in <- if (has_period) pc_clean_numbers(period_col) else numeric(0)
  n_rows <- max(length(amp_in), length(acr_in), length(mes_in))

  cell <- function(arr, i) if (i <= length(arr)) arr[[i]] else NA_real_
  M <- numeric(0); A <- numeric(0); PHI <- numeric(0); P <- numeric(0)
  for (i in seq_len(n_rows)) {
    a <- cell(amp_in, i)
    ph <- cell(acr_in, i)
    mm <- if (has_mesor) cell(mes_in, i) else 0
    pp <- if (has_period) cell(per_in, i) else 0
    if (is.na(a) || is.na(ph) || is.na(mm) || is.na(pp)) next
    A <- c(A, a); PHI <- c(PHI, ph); M <- c(M, mm); P <- c(P, pp)
  }
  k <- length(A)

  out <- list(
    ok = FALSE, reason = NULL, k = k, nRows = n_rows, nDropped = n_rows - k,
    unit = unit, alpha = alpha, limits = limits, hasMesor = has_mesor,
    periodUsed = NA_real_, periodMin = NA_real_, periodMax = NA_real_, periodsDiffer = FALSE,
    mesor = NA_real_, mesorCI = c(NA_real_, NA_real_),
    amplitude = NA_real_, amplitudeCI = c(NA_real_, NA_real_),
    acrophase = NA_real_, acrophaseCI = c(NA_real_, NA_real_),
    beta = NA_real_, gamma = NA_real_, sBeta = NA_real_, sGamma = NA_real_, r = NA_real_,
    F = NA_real_, df1 = 2, df2 = k - 2, pValue = NA_real_, fCrit = NA_real_,
    singular = FALSE, coversPole = FALSE, amplitudeLowerTruncated = FALSE,
    amplitudeLowerZeroByTest = FALSE, signedPhase = FALSE
  )
  if (k < POPULATION_COSINOR_MIN_K) {
    out$reason <- "tooFew"
    return(out)
  }

  # The period: the period column's mean when one is given, else the setting.
  per <- period_arg
  if (has_period) {
    p_sum <- 0; p_min <- Inf; p_max <- -Inf
    for (i in seq_len(k)) {
      p_sum <- p_sum + P[i]
      if (P[i] < p_min) p_min <- P[i]
      if (P[i] > p_max) p_max <- P[i]
    }
    p_mean <- p_sum / k
    out$periodMin <- p_min
    out$periodMax <- p_max
    out$periodsDiffer <- (p_max - p_min) > PC_PERIOD_TOLERANCE * abs(p_mean)
    if (p_mean > 0) per <- p_mean
  }
  out$periodUsed <- per
  full <- if (unit == "degrees") 360 else if (unit == "hours") per else 2 * pi
  to_rad <- 2 * pi / full

  # 1-2. Vectors and their means.
  sum_m <- 0; sum_b <- 0; sum_g <- 0
  any_negative <- FALSE
  B <- numeric(k); G <- numeric(k)
  for (i in seq_len(k)) {
    ang <- PHI[i] * to_rad
    B[i] <- A[i] * cos(ang)
    G[i] <- A[i] * sin(ang)
    sum_m <- sum_m + M[i]
    sum_b <- sum_b + B[i]
    sum_g <- sum_g + G[i]
    if (PHI[i] < 0) any_negative <- TRUE
  }
  m_bar <- sum_m / k; b_bar <- sum_b / k; g_bar <- sum_g / k
  amp <- sqrt(b_bar * b_bar + g_bar * g_bar)
  phi <- atan2(g_bar, b_bar)

  # 3. Variances and covariance, divisor k - 1.
  ss_m <- 0; ss_b <- 0; ss_g <- 0; ss_bg <- 0
  for (i in seq_len(k)) {
    dm <- M[i] - m_bar; db <- B[i] - b_bar; dg <- G[i] - g_bar
    ss_m <- ss_m + dm * dm
    ss_b <- ss_b + db * db
    ss_g <- ss_g + dg * dg
    ss_bg <- ss_bg + db * dg
  }
  var_m <- ss_m / (k - 1); var_b <- ss_b / (k - 1); var_g <- ss_g / (k - 1)
  cov_bg <- ss_bg / (k - 1)

  out$ok <- TRUE
  out$signedPhase <- any_negative
  out$beta <- b_bar
  out$gamma <- g_bar
  out$amplitude <- amp
  out$acrophase <- if (amp > 0) pc_wrap_turn(phi / to_rad, full, any_negative) else NA_real_
  out$sBeta <- sqrt(var_b)
  out$sGamma <- sqrt(var_g)

  # 5. MESOR and its t interval.
  if (has_mesor) {
    half <- qt(1 - alpha / 2, k - 1) * sqrt(var_m / k)
    out$mesor <- m_bar
    out$mesorCI <- c(m_bar - half, m_bar + half)
  }

  # 4. Zero-amplitude F test.
  det <- var_b * var_g - cov_bg * cov_bg
  if (!(det > PC_SINGULAR_TOLERANCE * var_b * var_g)) {
    out$singular <- TRUE
    return(out)
  }
  s_b <- sqrt(var_b); s_g <- sqrt(var_g)
  r <- cov_bg / (s_b * s_g)
  quad <- (b_bar * b_bar) / var_b - (2 * r * b_bar * g_bar) / (s_b * s_g) + (g_bar * g_bar) / var_g
  F <- ((k * (k - 2)) / (2 * (k - 1))) * (1 / (1 - r * r)) * quad
  f_crit <- qf(1 - alpha, 2, k - 2)
  out$r <- r
  out$F <- F
  out$pValue <- p_upper_from_f(F, 2, k - 2)
  out$fCrit <- f_crit
  out$coversPole <- !(F > f_crit)

  # 7. Separate limits: the smaller ellipse W = (t^2 / k) S (cosinor2's limits, except the
  # departures in the JS header).
  if (limits == "separate") {
    tq <- qt(1 - alpha / 2, k - 1)
    s <- (tq * tq) / k
    w11 <- s * var_b; w12 <- s * cov_bg; w22 <- s * var_g
    u1 <- b_bar / amp; u2 <- g_bar / amp
    # t sqrt(u' S u / k): the ellipse's half-extent along the mean direction.
    half <- sqrt(u1 * u1 * w11 + 2 * u1 * u2 * w12 + u2 * u2 * w22)
    low <- amp - half
    if (low < 0) {
      low <- 0
      out$amplitudeLowerTruncated <- TRUE
    } else if (out$coversPole && low > 0) {
      # Departure (a): the test did not reject zero amplitude, so neither does the interval.
      low <- 0
      out$amplitudeLowerZeroByTest <- TRUE
    }
    out$amplitudeCI <- c(low, amp + half)
    if (out$coversPole) return(out)
    tan <- ellipse_pole_tangents(b_bar, g_bar, w11, w12, w22)
    out$acrophaseCI <- c(out$acrophase + tan$low / to_rad, out$acrophase + tan$high / to_rad)
    return(out)
  }

  # 6. Limits from the confidence ellipse (x - m)' W^-1 (x - m) = 1, W = c2 S.
  c2 <- (2 * (k - 1) * f_crit) / (k * (k - 2))
  w11 <- c2 * var_b; w12 <- c2 * cov_bg; w22 <- c2 * var_g
  dist <- ellipse_pole_distances(b_bar, g_bar, w11, w12, w22)
  if (out$coversPole) {
    out$amplitudeCI <- c(NA_real_, dist$max)
    return(out)
  }
  out$amplitudeCI <- c(dist$min, dist$max)
  tan <- ellipse_pole_tangents(b_bar, g_bar, w11, w12, w22)
  # Not wrapped, so low <= acrophase <= high even across the cycle's seam (as Cosinor's CI).
  out$acrophaseCI <- c(out$acrophase + tan$low / to_rad, out$acrophase + tan$high / to_rad)
  out
}

PC_OUT_KEYS <- c("k", "mesor", "mesor_ciLow", "mesor_ciHigh", "amplitude", "amplitude_ciLow",
                 "amplitude_ciHigh", "acrophase", "acrophase_ciLow", "acrophase_ciHigh",
                 "F", "df1", "df2", "pvalue")

# Mirrors PopulationCosinor.svelte populationcosinor: every port is one value; a refusal
# (fewer than 3 complete individuals) blanks them all.
tp_populationcosinor <- function(args, env) {
  wired <- function(key) {
    cid <- args[[key]]
    if (is.null(cid) || cid == -1) NULL else env$cols[[as.character(cid)]]
  }
  data_of <- function(col) col_data(col, env$cols, env$raw_data)
  amp_col <- wired("amplitudeIN"); acr_col <- wired("acrophaseIN")
  res <- NULL
  if (!is.null(amp_col) && !is.null(acr_col)) {
    mes_col <- wired("mesorIN"); per_col <- wired("periodIN")
    res <- population_cosinor(
      if (is.null(mes_col)) NULL else data_of(mes_col),
      data_of(amp_col),
      data_of(acr_col),
      if (is.null(per_col)) NULL else data_of(per_col),
      unit = if (is.null(args$unit)) "hours" else args$unit,
      period = if (is.null(args$period)) 24 else args$period,
      alpha = if (is.null(args$alpha)) 0.05 else args$alpha,
      limits = if (is.null(args$limits)) "joint" else args$limits
    )
  }
  ok <- !is.null(res) && isTRUE(res$ok)
  has_f <- ok && is.finite(res$F)
  value <- list(
    k = if (is.null(res)) NA_real_ else res$k,
    mesor = if (ok) res$mesor else NA_real_,
    mesor_ciLow = if (ok) res$mesorCI[1] else NA_real_,
    mesor_ciHigh = if (ok) res$mesorCI[2] else NA_real_,
    amplitude = if (ok) res$amplitude else NA_real_,
    amplitude_ciLow = if (ok) res$amplitudeCI[1] else NA_real_,
    amplitude_ciHigh = if (ok) res$amplitudeCI[2] else NA_real_,
    acrophase = if (ok) res$acrophase else NA_real_,
    acrophase_ciLow = if (ok) res$acrophaseCI[1] else NA_real_,
    acrophase_ciHigh = if (ok) res$acrophaseCI[2] else NA_real_,
    F = if (ok) res$F else NA_real_,
    df1 = if (has_f) res$df1 else NA_real_,
    df2 = if (has_f) res$df2 else NA_real_,
    pvalue = if (ok) res$pValue else NA_real_
  )
  for (key in PC_OUT_KEYS) {
    set_col(env, env$cols, out_id(args, key), as.numeric(value[[key]]), type = "number")
  }
  ok
}

# ---------------------------------------------------------------------------
# Rectangular-wave fit
# ---------------------------------------------------------------------------

# M + A*tanh(k*(sin(wt + phi) - cos(pi*d))). The tanh squares off the cosine: large k gives
# a near-rectangular wave, and d sets the duty cycle through the offset it subtracts.
rectwave_model <- function(p, t) {
  p[1] + p[2] * tanh(p[3] * (sin(p[4] * t + p[5]) - cos(pi * p[6])))
}

evaluate_rectwave_at_points <- function(parameters, x_points) {
  xa <- suppressWarnings(as.numeric(unlist(x_points, use.names = FALSE)))
  rectwave_model(c(parameters$M, parameters$A, parameters$kappa,
                   parameters$omega, parameters$phi, parameters$dutyCycle), xa)
}

# solveLinearSystem (rectwave.js / doublelogistic.js): Gaussian elimination with partial
# pivoting; an error on a pivot below 1e-12.
.solve_linear_js <- function(A, b) {
  n <- nrow(A); aug <- cbind(A, b)
  for (i in seq_len(n)) {
    mx <- i - 1 + which.max(abs(aug[i:n, i]))
    if (mx != i) { tmp <- aug[i, ]; aug[i, ] <- aug[mx, ]; aug[mx, ] <- tmp }
    if (abs(aug[i, i]) < 1e-12) stop("Singular matrix")
    if (i < n) for (k in (i + 1):n) {
      f <- aug[k, i] / aug[i, i]
      aug[k, i:(n + 1)] <- aug[k, i:(n + 1)] - f * aug[i, i:(n + 1)]
    }
  }
  sol <- numeric(n)
  for (i in n:1) {
    s <- aug[i, n + 1]
    if (i < n) s <- s - sum(aug[i, (i + 1):n] * sol[(i + 1):n])
    sol[i] <- s / aug[i, i]
  }
  sol
}

.rw_normal_eqs <- function(t, x, p, free) {
  A <- p[2]; k <- p[3]; w <- p[4]; phi <- p[5]; d <- p[6]
  arg <- w * t + phi
  ca <- cos(arg); s <- sin(arg) - cos(pi * d)
  th <- tanh(k * s); sech2 <- 1 - th * th
  r <- x - (p[1] + A * th)
  J <- cbind(-1, -th, -A * s * sech2, -A * k * t * ca * sech2, -A * k * ca * sech2,
             -A * k * pi * sin(pi * d) * sech2)[, free, drop = FALSE]
  list(JtJ = crossprod(J), JtR = as.vector(crossprod(J, r)), rss = sum(r * r))
}

# rectwave.js RECT_DEGENERATE_DIAG: a JtJ diagonal at or below this fraction of the largest
# counts as zero when damping.
.RECT_DEGENERATE_DIAG <- 1e-24

# rectwave.js fitWithLM, step for step (see the Python port).
.rw_fit_lm <- function(t, x, params, free, max_iter, tol, w_lo, w_hi) {
  p <- params
  p[4] <- min(w_hi, max(w_lo, p[4]))
  lam <- 0.01
  ne <- .rw_normal_eqs(t, x, p, free)
  converged <- FALSE; iterations <- 0
  w_pos <- match(4, free)
  for (it in seq_len(max_iter)) {
    iterations <- it
    frozen <- !is.na(w_pos) && ((p[4] <= w_lo && ne$JtR[w_pos] > 0) ||
                                (p[4] >= w_hi && ne$JtR[w_pos] < 0))
    JtJd <- ne$JtJ
    dg <- diag(ne$JtJ)
    # rectwave.js: a diagonal zero to rounding (a parameter with no effect, e.g. omega and phi
    # on a flat series at the 2-sample start) gets plain damping, lam * 1.
    diag(JtJd) <- dg + lam * ifelse(dg > .RECT_DEGENERATE_DIAG * max(dg), dg, 1)
    rhs <- ne$JtR
    if (frozen) {
      JtJd[w_pos, ] <- 0; JtJd[, w_pos] <- 0; JtJd[w_pos, w_pos] <- 1; rhs[w_pos] <- 0
    }
    delta <- tryCatch(.solve_linear_js(JtJd, rhs), error = function(e) NULL)
    if (is.null(delta)) {
      lam <- min(lam * 10, 1e12)
      if (lam >= 1e12) { converged <- TRUE; break }
      next
    }
    np_ <- p
    np_[free] <- p[free] - delta
    np_[3] <- max(0.01, np_[3])
    np_[4] <- max(w_lo, min(np_[4], w_hi))
    np_[6] <- max(0.01, min(np_[6], 0.99))
    nne <- .rw_normal_eqs(t, x, np_, free)
    if (is.finite(nne$rss) && nne$rss < ne$rss) {
      rel <- (ne$rss - nne$rss) / (ne$rss + 1e-10)
      p <- np_; ne <- nne
      lam <- max(lam / 3, 1e-10)
      if (rel < tol) { converged <- TRUE; break }
    } else {
      lam <- min(lam * 10, 1e12)
      if (lam >= 1e12) { converged <- TRUE; break }
    }
  }
  rss <- ne$rss; n <- length(t)
  fitted <- rectwave_model(p, t)
  xm <- mean(x); sst <- sum((x - xm)^2)
  r2 <- if (sst > 0) 1 - rss / sst else 0
  if (p[2] < 0) { p[2] <- -p[2]; p[5] <- p[5] + pi; p[6] <- 1 - p[6] }
  p[5] <- atan2(sin(p[5]), cos(p[5]))
  period <- 2 * pi / p[4]
  acro <- (pi / 2 - p[5]) / p[4]
  acro <- .js_mod(.js_mod(acro, period) + period, period)
  side <- NA_character_
  if (!is.na(w_pos)) {
    if (abs(p[4] - w_lo) <= .BOUND_RTOL * w_lo) side <- "max"
    else if (abs(p[4] - w_hi) <= .BOUND_RTOL * w_hi) side <- "min"
  }
  pars <- list(M = p[1], A = p[2], kappa = p[3], omega = p[4], phi = p[5], dutyCycle = p[6])
  list(parameters = pars, curve = rect_wave_curve(pars),
       period = period, acrophase = acro, fitted = fitted, rmse = sqrt(rss / n),
       rSquared = r2, rss = rss,
       diagnostics = list(converged = converged && all(is.finite(p)) && is.finite(rss),
                          iterations = iterations, atBound = side))
}

# Port of utils/rectwave.js fitRectangularWave (FIT-1), matching the Python port: the JS
# multi-start Levenberg-Marquardt, free period bounded to [minPeriod, maxPeriod] (default
# 1-48 h), start s seeded from the s-th least-squares periodogram peak, phi = pi/2 -
# atan2(S, C). Callers pass the valid (t, x) pairs.
.RW_KAPPA_MIN <- 0.01; .RW_DUTY_MIN <- 0.01; .RW_DUTY_MAX <- 0.99

# rectwave.js rectWaveCurve: the fitted curve's own extremes, in closed form. The model's A and
# M are its PLATEAU levels, which the curve only reaches when tanh saturates; on smooth data
# kappa runs to its lower bound and A is unbounded. plateauFraction is the curve's
# peak-to-trough range over 2A, the number plateau_warning tests.
rect_wave_curve <- function(parameters) {
  cc <- cos(pi * parameters$dutyCycle)
  ph <- tanh(parameters$kappa * (1 - cc)); pl <- tanh(parameters$kappa * (1 + cc))
  a <- parameters$M + parameters$A * ph; b <- parameters$M - parameters$A * pl
  hi <- max(a, b); lo <- min(a, b)
  list(max = hi, min = lo, amplitude = (hi - lo) / 2, midline = (hi + lo) / 2,
       plateauHigh = ph, plateauLow = pl, plateauReach = min(ph, pl),
       plateauFraction = (ph + pl) / 2)
}

# --- Plateau models on data without plateaus (utils/plateauFit.js, 2026-12-13) -----------
# The amplitude and level the nodes REPORT are the fitted curve's own, not A and M: the
# rectangular wave its half peak-to-trough range and midline, the double logistic its
# peak-to-trough height and lowest level. A fit whose curve covers less than
# PLATEAU_MIN_FRACTION of the distance between its plateaus warns.
PLATEAU_MIN_FRACTION <- 0.9
.PLATEAU_BOUND_WORDS <- c(
  kappa = "the sharpness \u03ba is at its lower bound",
  dutyCycle = "the duty cycle is at a bound",
  k1 = "the rise rate k1 is at its lower bound",
  k2 = "the fall rate k2 is at its lower bound")

rect_wave_plateau_fraction <- function(kappa, duty_cycle) {
  cc <- cos(pi * duty_cycle)
  (tanh(kappa * (1 - cc)) + tanh(kappa * (1 + cc))) / 2
}

# plateauFit.js plateauWarnings for one fit: the sentence, or NULL.
plateau_warning <- function(label, res, model) {
  f <- res$curve$plateauFraction
  if (is.null(f) || !is.finite(f) || f >= PLATEAU_MIN_FRACTION) return(NULL)
  at <- res$diagnostics$paramsAtBound
  why <- paste(c(sprintf("its peak-to-trough range is %d%% of the distance between them",
                         as.integer(max(0, floor(f * 100 + 0.5)))),
                 unname(.PLATEAU_BOUND_WORDS[at[at %in% names(.PLATEAU_BOUND_WORDS)]])),
               collapse = "; ")
  f3 <- function(v) if (is.finite(v)) sprintf("%.3f", v) else "n/a"
  tail <- if (identical(model, "rectangular"))
    paste0("so the data are not rectangular. The plateau parameters (A, M), the sharpness and ",
           "the duty cycle, and so the onset and offset, are not identifiable; read the ",
           "amplitude and midline of the fitted curve (", f3(res$curve$amplitude), " and ",
           f3(res$curve$midline), ").")
  else
    paste0("so the data are not plateau-shaped. The plateau parameters (A, M), the duty cycle ",
           "and the onset and offset are not identifiable; read the height and baseline of the ",
           "fitted curve (", f3(res$curve$height), " and ", f3(res$curve$min), ").")
  paste0(label, ": the fitted curve does not reach its plateaus (", why, "), ", tail)
}

# plateauFit.js rollingRectWavePlateauWarning: counts the Moving Analysis windows whose
# rectangular-wave curve does not reach its plateaus; NULL when there is none.
rolling_rect_wave_plateau_warning <- function(stats, label = "") {
  r2 <- as.numeric(stats$r2); k <- as.numeric(stats$kappa); d <- as.numeric(stats$duty_cycle)
  if (!length(r2) || length(k) != length(r2) || length(d) != length(r2)) return(NULL)
  ok <- is.finite(r2) & is.finite(k) & is.finite(d)
  missed <- sum(rect_wave_plateau_fraction(k[ok], d[ok]) < PLATEAU_MIN_FRACTION)
  if (!missed) return(NULL)
  paste0(if (nzchar(label)) paste0(label, ": ") else "", "in ", missed, " of ", sum(ok),
         " fitted windows the fitted curve does not reach its plateaus, so the data there are ",
         "not rectangular; the duty cycle and sharpness of those windows are not identifiable. ",
         "The amplitude and midline are those of the fitted curve in every window.")
}

fit_rectangular_wave <- function(t, x, options = list()) {
  t <- as.numeric(t); x <- as.numeric(x)
  o <- options
  g <- function(k, d) if (is.null(o[[k]])) d else o[[k]]
  fix_kappa <- isTRUE(o$fixKappa); fix_omega <- isTRUE(o$fixOmega)
  fix_d <- isTRUE(o$fixDutyCycle) || isTRUE(o$fixD)
  fixed_kappa <- g("fixedKappa", 5); fixed_omega <- o$fixedOmega
  fixed_d <- g("fixedDutyCycle", 0.5)
  max_iter <- g("maxIterations", 10000); tol <- g("tolerance", 1e-6)
  n_starts <- g("numStarts", 5)
  if (fix_omega && !(is.numeric(fixed_omega) && length(fixed_omega) == 1 &&
                     is.finite(fixed_omega) && fixed_omega > 0))
    stop("fit_rectangular_wave: fixOmega needs a positive finite fixedOmega")
  w_lo <- 0.001; w_hi <- 100; rng <- NULL; peaks <- NULL
  if (!fix_omega) {
    rng <- resolve_period_range(t, g("minPeriod", FREE_PERIOD_DEFAULTS$minPeriod),
                                g("maxPeriod", FREE_PERIOD_DEFAULTS$maxPeriod))
    if (is.null(rng)) return(NULL)
    w_lo <- 2 * pi / rng$maxPeriod; w_hi <- 2 * pi / rng$minPeriod
    peaks <- 2 * pi * scan_periodogram(t, x, rng$minPeriod, rng$maxPeriod, n_starts)
  }
  free <- sort(c(1, 2, 5, if (!fix_kappa) 3, if (!fix_omega) 4, if (!fix_d) 6))
  n <- length(x)
  if (!n) return(NULL)
  mu <- sum(x) / n
  half <- (max(x) - min(x)) / 2
  d_seeds <- c(0.5, 0.3, 0.7, 0.4, 0.6); k_seeds <- c(5, 2, 10, 3, 8)
  best <- NULL; best_rmse <- Inf
  for (st in 0:(n_starts - 1)) {
    w <- if (fix_omega && !is.null(fixed_omega)) fixed_omega else {
      ww <- if (length(peaks)) peaks[min(st, length(peaks) - 1) + 1] else 2 * pi / 24
      min(w_hi, max(w_lo, ww))
    }
    kap <- if (fix_kappa) fixed_kappa else k_seeds[st %% 5 + 1]
    d <- if (fix_d) fixed_d else d_seeds[st %% 5 + 1]
    cs <- sum((x - mu) * cos(w * t)); sn <- sum((x - mu) * sin(w * t))
    params <- c(mu, if (half > 0) half else 1, kap, w, pi / 2 - atan2(sn, cs), d)
    res <- tryCatch(.rw_fit_lm(t, x, params, free, max_iter, tol, w_lo, w_hi),
                    error = function(e) NULL)
    if (!is.null(res) && is.finite(res$rmse) && res$rmse < best_rmse) {
      best_rmse <- res$rmse; best <- res
    }
  }
  if (!is.null(best)) {
    best$diagnostics$periodRange <- if (is.null(rng)) NULL else c(rng$minPeriod, rng$maxPeriod)
    if (fix_omega) best$diagnostics$atBound <- NA_character_
    # rectwave.js paramsAtBound: free kappa on its bound, a free duty cycle on a bound.
    bp <- best$parameters
    best$diagnostics$paramsAtBound <- c(
      if (!fix_kappa && bp$kappa <= .RW_KAPPA_MIN * (1 + 1e-6)) "kappa",
      if (!fix_d && (bp$dutyCycle <= .RW_DUTY_MIN + 1e-9 || bp$dutyCycle >= .RW_DUTY_MAX - 1e-9))
        "dutyCycle")
  }
  best
}

tp_rectangularwave <- function(args, env) {
  x_in <- if (is.null(args$xIN)) -1 else args$xIN
  y_ins <- id_list(args$yIN)
  if (x_in == -1 || is.null(env$cols[[as.character(x_in)]]) || !length(y_ins)) return(FALSE)
  x_col <- env$cols[[as.character(x_in)]]
  t <- t_for_col(x_col, env$cols, env$raw_data)
  fix_omega <- isTRUE(args$fixOmega)
  fp <- if (is.null(args$fixedPeriod)) 24 else .js_number(args$fixedPeriod)
  opts <- list(fixKappa = args$fixKappa, fixedKappa = args$fixedKappa, fixOmega = fix_omega,
               fixedOmega = if (fix_omega) 2 * pi / fp else NULL,
               fixDutyCycle = args$fixDutyCycle, fixedDutyCycle = args$fixedDutyCycle,
               minPeriod = args$minPeriod, maxPeriod = args$maxPeriod)
  # Column or sequence output x (resolve_output_x, outputXSequence.js).
  frm <- resolve_output_x(x_col, args, env$cols, env$raw_data)
  output_x <- frm$out
  origin <- if (is.null(frm$origin)) NA_real_ else frm$origin
  # Every curve on ONE x (RectangularWave.svelte curveX): the output x when set, else the
  # rows where x is valid, shared by every series. The fit still uses its own rows.
  curve_x <- if (!is.null(output_x)) output_x else
    vapply(Filter(function(v) !.js_invalid(v), as.list(t)), .js_number, numeric(1))

  curves <- list(); any_valid <- FALSE; stats_by_y <- list(); perm_by_y <- list()
  for (y_id in y_ins) {
    yk <- as.character(y_id)
    if (is.null(env$cols[[yk]])) next
    y <- col_data(env$cols[[yk]], env$cols, env$raw_data)
    pr <- .pgram_pairs(t, y)
    if (length(pr$t) < 4) next
    res <- fit_rectangular_wave(pr$t, pr$y, opts)
    if (is.null(res)) next
    node_warning("Rectangular Wave",
                 plateau_warning(paste0('"', env$cols[[yk]]$name, '"'), res, "rectangular"))
    xs_out <- curve_x
    ys <- evaluate_rectwave_at_points(res$parameters, curve_x)
    # preProcesses on the fitted curve only (RectangularWave.svelte).
    curves[[yk]] <- list(x = xs_out, y = apply_output_pre_processes(ys, args, env))
    # Residuals (RectangularWave.svelte): only with the x output wired; the model evaluated
    # at every input x.
    rid <- out_id(args, paste0("resid_", y_id))
    if (rid != -1 && out_id(args, "rectwavex") != -1) {
      prm <- res$parameters
      set_col(env, env$cols, rid,
              .fit_residuals(function(p) evaluate_rectwave_at_points(prm, p), t, y),
              type = "number")
    }
    stats_by_y[[yk]] <- res
    # The optional permutation test (permOptions: fitCurveModel derives the pinned omega from
    # fixedPeriod), run only when its port is written, since refits can be slow.
    if (.perm_truthy(args$permuteTest) && out_id(args, "perm_pvalue") != -1 &&
        out_id(args, "rectwavex") != -1) {
      perm_by_y[[yk]] <- fit_permutation_pvalue(
        pr$t, pr$y, "rectangular", c(opts[setdiff(names(opts), "fixedOmega")],
                                     list(fixedPeriod = fp)),
        args, label = paste("Rectangular wave, column", yk))$pValue
    }
    any_valid <- TRUE
  }
  # RectangularWave.svelte writes the x, the curves and the metric ports only with the x
  # output wired; the x is the first y result's by Object.keys order (smallest column id).
  if (any_valid && out_id(args, "rectwavex") != -1) {
    first_xs <- curves[[.js_first_key(names(curves))]]$x
    if (is.finite(origin)) set_col(env, env$cols, out_id(args, "rectwavex"),
                                   origin + first_xs * 3600000, type = "time")
    else set_col(env, env$cols, out_id(args, "rectwavex"), first_xs, type = "number")
    for (yk in names(curves)) {
      y_out <- out_id(args, paste0("rectwavey_", yk))
      if (y_out == -1) y_out <- out_id(args, "rectwavey")
      set_col(env, env$cols, y_out, curves[[yk]]$y, type = "number")
    }
    # r2/rmse are declared ports that the Python port never wrote until 2026-07-28;
    # `perm_pvalue` (renamed from the bare `pvalue` in JS v72.25) is the permutation test's
    # p, the only p this node emits: NA ("not computed") when the test is off.
    for (key in c("r2", "rmse", "perm_pvalue")) {
      arr <- vapply(y_ins, function(y) {
        r <- stats_by_y[[as.character(y)]]
        if (is.null(r)) NA_real_
        else if (key == "r2") r$rSquared
        else if (key == "rmse") r$rmse
        else .nz(perm_by_y[[as.character(y)]])
      }, numeric(1))
      set_col(env, env$cols, out_id(args, key), arr, type = "number")
    }
  }
  any_valid
}

# ---------------------------------------------------------------------------
# Double-logistic fit
# ---------------------------------------------------------------------------

sigmoid <- function(z) 1 / (1 + exp(-z))

# Port of utils/doublelogistic.js (FIT-1, FIT-2), matching the Python port: the JS
# multi-start Levenberg-Marquardt; periodic mode works in [M, A, k1, t1, k2, u, T] with
# t2 = t1 + T sigmoid(u) (|u| <= 30) so tiles never overlap, a free T stays inside
# [minPeriod, maxPeriod] with periodogram-peak starts, and the result is the canonical A >= 0
# form. Tiles run over computeJRange.
.dl_jrange <- function(t, t1, t2, T)
  c(floor((min(t) - max(t1, t2)) / T) - 1, ceiling((max(t) - min(t1, t2)) / T) + 1)

# The tiles that matter at one x (doublelogistic.js, C27): the periodic sums run over every
# period of the record's SPAN, so one mistyped year in a day of data made 66,000 tiles for every
# sample and the fit did not come back. Left out here are the tiles whose terms are exactly 0:
# those left of x where both sigmoids are exactly 1 (DL_SATURATED) and those right of it where
# both are exactly 0 (.DL_ZERO: e^746 overflows). Only when more than DL_MAX_TILES tiles reach
# one x (a near-flat edge over a very long record) are they summed in DL_TILE_BLOCKS runs, each
# as its middle tile times its length.
DL_SATURATED <- 40
DL_MAX_TILES <- 5000
DL_TILE_BLOCKS <- 500
DL_FAR <- 50
.DL_ZERO <- 746

# Per x (rows): the middle index `j` and the number `w` of the tiles taken together (1 unless
# they go in runs, 0 past an x's last tile), in ascending order along the columns.
.dl_tiles <- function(t, k1, t1, k2, t2, T, jr) {
  # Rising edges and a period, which every fit has (a fixed rate may not), and more tiles than
  # looking for the ones to leave out costs (same sums either way).
  decays <- isTRUE(k1 > 0 && k2 > 0 && T > 0 && jr[2] - jr[1] >= 16)
  if (!decays && abs(jr[1]) < 2^52) {
    j <- jr[1]:jr[2]
    j <- matrix(as.numeric(j), nrow = length(t), ncol = length(j), byrow = TRUE)
    return(list(j = j, w = array(1, dim(j))))
  }
  first <- rep(jr[1], length(t)); last <- rep(jr[2], length(t))
  many <- rep(FALSE, length(t))
  if (decays) {
    lead <- pmin((t - t1 - DL_SATURATED / k1) / T, (t - t2 - DL_SATURATED / k2) / T)
    first <- ifelse(lead > jr[1], floor(lead), jr[1])
    reach <- function(e) pmin(jr[2], ceiling(pmax((t - t1 + e / k1) / T, (t - t2 + e / k2) / T)))
    near <- reach(DL_FAR)
    many <- last - first >= DL_MAX_TILES & near - first + 1 > DL_MAX_TILES
    last <- ifelse(many, near, pmax(first, pmin(last, reach(.DL_ZERO) + 1)))
  }
  run <- pmax(1, ceiling(abs(first) / 2^52))
  run <- ifelse(many, pmax(run, ceiling((last - first + 1) / DL_TILE_BLOCKS)), run)
  cols <- max(ceiling((last - first + 1) / run))
  from <- first + outer(run, seq_len(cols) - 1)
  w <- pmax(pmin(last - from + 1, run), 0)
  dim(w) <- dim(from)
  list(j = from + (pmax(w, 1) - 1) / 2, w = w)
}

.dl_eval <- function(t, m, periodic) {
  if (!periodic) return(m[1] + m[2] * (sigmoid(m[3] * (t - m[4])) - sigmoid(m[5] * (t - m[6]))))
  tl <- .dl_tiles(t, m[3], m[4], m[5], m[6], m[7], .dl_jrange(t, m[4], m[6], m[7]))
  m[1] + m[2] * rowSums(tl$w * (sigmoid(m[3] * (t - (m[4] + tl$j * m[7]))) -
                                  sigmoid(m[5] * (t - (m[6] + tl$j * m[7])))))
}

.DL_CURVE_GRID <- 2000
.DL_RATE_MIN <- 1e-4

# doublelogistic.js doubleLogisticCurve: the fitted curve's own extremes, by dense evaluation
# over one period centred on the fitted x range (periodic, range longer than T), else over the
# range. M and A are the PLATEAU levels, which the curve only reaches when the edges are
# steep. height = max - min; plateauFraction = height / |A|.
double_logistic_curve <- function(parameters, periodic, t_range) {
  pr <- parameters; M <- pr$M; A <- pr$A
  lo_t <- t_range[1]; hi_t <- t_range[2]
  if (periodic && !is.null(pr$T) && pr$T > 0 && t_range[2] - t_range[1] > pr$T) {
    lo_t <- (t_range[1] + t_range[2]) / 2 - pr$T / 2; hi_t <- lo_t + pr$T
  }
  ta <- lo_t + ((hi_t - lo_t) * (0:.DL_CURVE_GRID)) / .DL_CURVE_GRID
  v <- if (periodic) {
    jr <- .dl_jrange(t_range, pr$t1, pr$t2, pr$T)
    tl <- .dl_tiles(ta, pr$k1, pr$t1, pr$k2, pr$t2, pr$T, jr)
    acc <- rep(M, length(ta))
    for (i in seq_len(ncol(tl$j)))
      acc <- acc + tl$w[, i] * (A * (sigmoid(pr$k1 * (ta - pr$t1 - tl$j[, i] * pr$T)) -
                                       sigmoid(pr$k2 * (ta - pr$t2 - tl$j[, i] * pr$T))))
    acc
  } else M + A * (sigmoid(pr$k1 * (ta - pr$t1)) - sigmoid(pr$k2 * (ta - pr$t2)))
  hi <- max(v); lo <- min(v)
  p_max <- if (A != 0) ((if (A > 0) hi else lo) - M) / A else NaN
  p_min <- if (A != 0) ((if (A > 0) lo else hi) - M) / A else NaN
  list(max = hi, min = lo, height = hi - lo, amplitude = (hi - lo) / 2,
       midline = (hi + lo) / 2, plateauHigh = p_max, plateauLow = 1 - p_min,
       plateauReach = min(p_max, 1 - p_min), plateauFraction = p_max - p_min)
}

.dl_to_model <- function(q) c(q[1:5], q[4] + q[7] * sigmoid(q[6]), q[7])

canonical_periodic_params <- function(m) {
  if (!(m[2] < 0)) return(m)
  c(m[1] + m[2], -m[2], m[5], m[6], m[3], m[4] + m[7], m[7])
}

.dl_ne <- function(t, x, q, free, periodic) {
  if (!periodic) {
    A <- q[2]; k1 <- q[3]; t1 <- q[4]; k2 <- q[5]; t2 <- q[6]
    s1 <- sigmoid(k1 * (t - t1)); s2 <- sigmoid(k2 * (t - t2))
    s1p <- s1 * (1 - s1); s2p <- s2 * (1 - s2)
    r <- x - (q[1] + A * (s1 - s2))
    J <- cbind(-1, -(s1 - s2), -A * s1p * (t - t1), A * k1 * s1p, A * s2p * (t - t2),
               -A * k2 * s2p)
  } else {
    m <- .dl_to_model(q)
    A <- m[2]; k1 <- m[3]; t1 <- m[4]; k2 <- m[5]; t2 <- m[6]; T <- m[7]
    sg <- sigmoid(q[6])
    tl <- .dl_tiles(t, k1, t1, k2, t2, T, .dl_jrange(t, t1, t2, T))
    jm <- tl$j; w <- tl$w
    d1 <- t - (t1 + jm * T); d2 <- t - (t2 + jm * T)
    s1 <- sigmoid(k1 * d1); s2 <- sigmoid(k2 * d2)
    s1p <- s1 * (1 - s1); s2p <- s2 * (1 - s2)
    a1 <- rowSums(w * (s1 - s2)); b1 <- rowSums(w * (s1p * d1)); c1 <- rowSums(w * s1p)
    dd <- rowSums(w * (s2p * d2)); e1 <- rowSums(w * s2p)
    f1 <- rowSums(w * (jm * k1 * s1p)); g1 <- rowSums(w * (jm * k2 * s2p))
    r <- x - (m[1] + A * a1)
    dT1 <- A * k1 * c1; dT2 <- -A * k2 * e1; dT <- A * (f1 - g1)
    J <- cbind(-1, -a1, -A * b1, dT1 + dT2, A * dd, dT2 * T * sg * (1 - sg), dT + dT2 * sg)
  }
  J <- J[, free, drop = FALSE]
  list(JtJ = crossprod(J), JtR = as.vector(crossprod(J, r)), rss = sum(r * r))
}

.dl_fit_lm <- function(t, x, params, free, periodic, max_iter, tol, t_lo = 0.1, t_hi = Inf) {
  p <- params
  if (periodic) {
    p[7] <- min(t_hi, max(t_lo, p[7]))
    frac <- min(0.98, max(0.02, (params[6] - params[4]) / p[7]))
    p[6] <- log(frac / (1 - frac))
  }
  t_pos <- if (periodic) match(7, free) else NA
  lam <- 0.01
  ne <- .dl_ne(t, x, p, free, periodic)
  converged <- FALSE; iterations <- 0
  for (it in seq_len(max_iter)) {
    iterations <- it
    frozen <- !is.na(t_pos) && ((p[7] <= t_lo && ne$JtR[t_pos] > 0) ||
                                (p[7] >= t_hi && ne$JtR[t_pos] < 0))
    JtJd <- ne$JtJ; dg <- diag(ne$JtJ)
    diag(JtJd) <- dg + lam * ifelse(dg > 0, dg, 1)
    rhs <- ne$JtR
    if (frozen) { JtJd[t_pos, ] <- 0; JtJd[, t_pos] <- 0; JtJd[t_pos, t_pos] <- 1; rhs[t_pos] <- 0 }
    delta <- tryCatch(.solve_linear_js(JtJd, rhs), error = function(e) NULL)
    if (is.null(delta)) {
      lam <- min(lam * 10, 1e12)
      if (lam >= 1e12) { converged <- TRUE; break }
      next
    }
    np_ <- p; np_[free] <- p[free] - delta
    np_[3] <- max(1e-4, np_[3]); np_[5] <- max(1e-4, np_[5])
    if (periodic) {
      np_[7] <- min(t_hi, max(t_lo, np_[7])); np_[6] <- min(30, max(-30, np_[6]))
    } else if (np_[6] <= np_[4]) np_[6] <- np_[4] + 0.01
    nne <- .dl_ne(t, x, np_, free, periodic)
    if (is.finite(nne$rss) && nne$rss < ne$rss) {
      rel <- (ne$rss - nne$rss) / (ne$rss + 1e-10)
      p <- np_; ne <- nne
      lam <- max(lam / 3, 1e-10)
      if (rel < tol) { converged <- TRUE; break }
    } else {
      lam <- min(lam * 10, 1e12)
      if (lam >= 1e12) { converged <- TRUE; break }
    }
  }
  side <- NA_character_
  if (!is.na(t_pos)) {
    if (abs(p[7] - t_hi) <= .BOUND_RTOL * t_hi) side <- "max"
    else if (abs(p[7] - t_lo) <= .BOUND_RTOL * t_lo) side <- "min"
  }
  ok <- all(is.finite(p)) && is.finite(ne$rss)
  m <- if (periodic) canonical_periodic_params(.dl_to_model(p)) else p
  fitted <- .dl_eval(t, m, periodic)
  rss <- sum((x - fitted)^2); sst <- sum((x - mean(x))^2)
  T <- if (periodic) m[7] else NULL
  dur <- m[6] - m[4]
  pars <- list(M = m[1], A = m[2], k1 = m[3], t1 = m[4], k2 = m[5], t2 = m[6], T = T)
  list(parameters = pars, curve = double_logistic_curve(pars, periodic, range(t)),
       duration = dur,
       onsetPhase = if (periodic) .js_mod(.js_mod(m[4], T) + T, T) else NULL,
       offsetPhase = if (periodic) .js_mod(.js_mod(m[6], T) + T, T) else NULL,
       dutyCycle = if (periodic) dur / T else NULL,
       fitted = fitted, rmse = sqrt(rss / length(t)),
       rSquared = if (sst > 0) 1 - rss / sst else 0, rss = rss,
       diagnostics = list(converged = converged && ok, iterations = iterations,
                          atBound = side))
}

.dl_guess <- function(t, x, seed, periodic, o, peaks, t_lo, t_hi) {
  n <- length(x); mu <- sum(x) / n; xmin <- min(x)
  ks <- c(0.5, 0.2, 1.0, 0.3, 0.8)
  k1 <- if (o$fix_k1) o$fk1 else ks[seed %% 5 + 1]
  k2 <- if (o$fix_k2) o$fk2 else ks[seed %% 5 + 1]
  if (!periodic) {
    tmin <- min(t); tr <- max(t) - tmin
    A <- (max(x) - xmin) * (1 + 0.1 * seed)
    above <- t[x > mu]
    t1e <- tmin + tr * 0.25; t2e <- tmin + tr * 0.75
    if (length(above) > 2) { t1e <- above[1]; t2e <- above[length(above)] }
    shift <- tr * c(0, -0.15, 0.15, -0.3, 0.3)[seed %% 5 + 1]
    t1 <- t1e + shift
    return(c(xmin, A, k1, t1, k2, max(t1 + 0.01, t2e + shift)))
  }
  A <- max(x) - xmin
  T <- if (o$fix_p) o$fp else {
    tt <- if (length(peaks)) peaks[min(seed, length(peaks) - 1) + 1] else 24
    min(t_hi, max(t_lo, tt))
  }
  # doublelogistic.js generateInitialGuessP: slope seeds scaled up by 12 / T below 12 h.
  ks <- ks * max(1, 12 / T)
  k1 <- if (o$fix_k1) o$fk1 else ks[seed %% 5 + 1]
  k2 <- if (o$fix_k2) o$fk2 else ks[seed %% 5 + 1]
  tmin <- min(t)
  dc <- c(0.5, 0.3, 0.7, 0.4, 0.6)[seed %% 5 + 1]
  above <- sort(vapply(t[x > mu] - tmin, function(v) .js_mod(.js_mod(v, T) + T, T), numeric(1)))
  onset <- T * (0.5 - dc / 2); dur <- T * dc
  if (length(above) > 2) {
    gap <- above[1] + T - above[length(above)]; after <- 1
    for (i in 2:length(above)) {
      g <- above[i] - above[i - 1]
      if (g > gap) { gap <- g; after <- i }
    }
    onset <- above[after]
    dur <- min(0.98 * T, max(0.02 * T, T - gap))
  }
  t1 <- tmin + onset
  c(xmin, A, k1, t1, k2, t1 + dur, T)
}

fit_double_logistic <- function(t, x, options = list()) {
  t <- as.numeric(t); x <- as.numeric(x)
  if (!length(t)) return(NULL)
  g <- function(k, d) if (is.null(options[[k]])) d else options[[k]]
  periodic <- isTRUE(g("periodic", FALSE))
  o <- list(fix_k1 = isTRUE(options$fixK1), fix_k2 = isTRUE(options$fixK2),
            fix_p = isTRUE(options$fixPeriod) || isTRUE(options$fixT),
            fk1 = g("fixedK1", 0.5), fk2 = g("fixedK2", 0.5),
            fp = g("fixedPeriod", g("T", 24)))
  max_iter <- g("maxIterations", 10000); tol <- g("tolerance", 1e-6)
  n_starts <- g("numStarts", 5)
  rng <- NULL; peaks <- NULL; t_lo <- 0.1; t_hi <- Inf
  if (periodic && !o$fix_p) {
    rng <- resolve_period_range(t, g("minPeriod", FREE_PERIOD_DEFAULTS$minPeriod),
                                g("maxPeriod", FREE_PERIOD_DEFAULTS$maxPeriod))
    if (is.null(rng)) return(NULL)
    t_lo <- rng$minPeriod; t_hi <- rng$maxPeriod
    peaks <- 1 / scan_periodogram(t, x, t_lo, t_hi, n_starts)
  }
  free <- sort(c(1, 2, 4, 6, if (!o$fix_k1) 3, if (!o$fix_k2) 5,
                 if (periodic && !o$fix_p) 7))
  best <- NULL; best_rmse <- Inf
  for (st in 0:(n_starts - 1)) {
    params <- .dl_guess(t, x, st, periodic, o, peaks, t_lo, t_hi)
    if (o$fix_k1) params[3] <- o$fk1
    if (o$fix_k2) params[5] <- o$fk2
    if (periodic && o$fix_p) params[7] <- o$fp
    res <- tryCatch(.dl_fit_lm(t, x, params, free, periodic, max_iter, tol, t_lo, t_hi),
                    error = function(e) NULL)
    if (!is.null(res) && is.finite(res$rmse) && res$rmse < best_rmse) {
      best_rmse <- res$rmse; best <- res
    }
  }
  if (!is.null(best)) {
    best$diagnostics$periodRange <- if (is.null(rng)) NULL else c(rng$minPeriod, rng$maxPeriod)
    # doublelogistic.js paramsAtBound: free rates on their lower bound.
    best$diagnostics$paramsAtBound <- c(
      if (!o$fix_k1 && best$parameters$k1 <= .DL_RATE_MIN * (1 + 1e-6)) "k1",
      if (!o$fix_k2 && best$parameters$k2 <= .DL_RATE_MIN * (1 + 1e-6)) "k2")
  }
  best
}

evaluate_dl_at_points <- function(parameters, x_points, periodic = FALSE) {
  xa <- suppressWarnings(as.numeric(unlist(x_points, use.names = FALSE)))
  if (!length(xa)) return(numeric(0))
  pr <- parameters
  m <- c(pr$M, pr$A, pr$k1, pr$t1, pr$k2, pr$t2, if (periodic) pr$T)
  .dl_eval(xa, m, periodic)
}

tp_doublelogistic <- function(args, env) {
  x_in <- if (is.null(args$xIN)) -1 else args$xIN
  y_ins <- id_list(args$yIN)
  if (x_in == -1 || is.null(env$cols[[as.character(x_in)]]) || !length(y_ins)) return(FALSE)
  # The node always fits the PERIODIC model (DoubleLogistic.svelte passes periodic: true).
  periodic <- TRUE
  opts <- list(periodic = TRUE, fixK1 = args$fixK1, fixedK1 = args$fixedK1,
               fixK2 = args$fixK2, fixedK2 = args$fixedK2,
               fixPeriod = isTRUE(args$fixPeriod) || isTRUE(args$fixT),
               fixedPeriod = if (is.null(args$fixedPeriod)) args$T else args$fixedPeriod,
               minPeriod = args$minPeriod, maxPeriod = args$maxPeriod)
  x_col <- env$cols[[as.character(x_in)]]
  t <- t_for_col(x_col, env$cols, env$raw_data)
  # Column or sequence output x (resolve_output_x, outputXSequence.js).
  frm <- resolve_output_x(x_col, args, env$cols, env$raw_data)
  output_x <- frm$out
  origin <- if (is.null(frm$origin)) NA_real_ else frm$origin
  # Every curve on ONE x (DoubleLogistic.svelte curveX): the output x when set, else the rows
  # where x is valid, shared by every series. The fit still uses its own rows.
  curve_x <- if (!is.null(output_x)) output_x else
    vapply(Filter(function(v) !.js_invalid(v), as.list(t)), .js_number, numeric(1))

  any_valid <- FALSE; stray <- FALSE; stats_by_y <- list(); perm_by_y <- list()
  for (y_id in y_ins) {
    yk <- as.character(y_id)
    if (is.null(env$cols[[yk]])) next
    pr <- .pgram_pairs(t, col_data(env$cols[[yk]], env$cols, env$raw_data))
    if (length(pr$t) < 4) next
    res <- fit_double_logistic(pr$t, pr$y, opts)
    if (is.null(res)) next
    stray <- stray || has_stray_time(pr$t)
    node_warning("Double Logistic",
                 plateau_warning(paste0('"', env$cols[[yk]]$name, '"'), res, "doublelogistic"))
    ys <- evaluate_dl_at_points(res$parameters, curve_x, TRUE)
    y_out <- out_id(args, paste0("dlogy_", y_id))
    if (y_out == -1) y_out <- out_id(args, "dlogy")
    # preProcesses on the fitted curve only (DoubleLogistic.svelte); the curves are written
    # only with the x output wired (writeXOutput gates them in the app).
    if (out_id(args, "dlogx") != -1)
      set_col(env, env$cols, y_out, apply_output_pre_processes(ys, args, env), type = "number")
    # Residuals (DoubleLogistic.svelte): only with the x output wired; the periodic model
    # evaluated at every input x.
    rid <- out_id(args, paste0("resid_", y_id))
    if (rid != -1 && out_id(args, "dlogx") != -1) {
      prm <- res$parameters
      set_col(env, env$cols, rid,
              .fit_residuals(function(p) evaluate_dl_at_points(prm, p, TRUE), t,
                             col_data(env$cols[[yk]], env$cols, env$raw_data)),
              type = "number")
    }
    stats_by_y[[yk]] <- res
    # The optional permutation test, refitting with dlOpts (DoubleLogistic.svelte); run only
    # when its port is wired, since refits can be slow.
    if (.perm_truthy(args$permuteTest) && out_id(args, "perm_pvalue") != -1) {
      perm_by_y[[yk]] <- fit_permutation_pvalue(
        pr$t, pr$y, "doublelogistic", opts, args,
        label = paste("Double logistic, column", yk))$pValue
    }
    any_valid <- TRUE
  }
  # A time far from the rest: once for the node (DoubleLogistic.svelte, utils/strayTime.js).
  if (stray) node_warning("Double Logistic", STRAY_TIME_FIT_WARNING)
  if (any_valid) {
    if (is.finite(origin)) set_col(env, env$cols, out_id(args, "dlogx"),
                                   origin + curve_x * 3600000, type = "time")
    else set_col(env, env$cols, out_id(args, "dlogx"), curve_x, type = "number")
  }
  if (any_valid) {
    # r2/rmse were declared but unwritten in the Python port until 2026-07-28;
    # `perm_pvalue` (renamed from the bare `pvalue` in JS v72.25) is the permutation test's
    # p, the only p this node emits: NA when the test is off.
    for (key in c("r2", "rmse", "perm_pvalue")) {
      arr <- vapply(y_ins, function(y) {
        r <- stats_by_y[[as.character(y)]]
        if (is.null(r)) NA_real_
        else if (key == "r2") r$rSquared else if (key == "rmse") r$rmse
        else .nz(perm_by_y[[as.character(y)]])
      }, numeric(1))
      set_col(env, env$cols, out_id(args, key), arr, type = "number")
    }
  }
  any_valid
}

# ---------------------------------------------------------------------------
# FitFunction: one node, several models
# ---------------------------------------------------------------------------

# Dispatches to whichever curve family the user picked. Mirrors fitFunction.js
# fitCurveModel + the per-model option plumbing.
# FitFunction.svelte getModelOptions: the options its permutation test refits with.
.ff_model_options <- function(args) {
  g <- function(key, default) if (is.null(args[[key]])) default else args[[key]]
  model <- args$model
  if (identical(model, "cosinor"))
    return(list(useFixedPeriod = g("useFixedPeriod", TRUE), fixedPeriod = g("fixedPeriod", 24),
                nHarmonics = g("nHarmonics", 1), Ncurves = g("Ncurves", 1),
                alpha = g("alpha", 0.05),
                minPeriod = g("minPeriod", FREE_PERIOD_DEFAULTS$minPeriod),
                maxPeriod = g("maxPeriod", FREE_PERIOD_DEFAULTS$maxPeriod)))
  if (identical(model, "rectangular"))
    return(list(fixKappa = g("fixKappa", FALSE), fixedKappa = g("fixedKappa", 5),
                fixOmega = g("fixOmega", FALSE), fixedPeriod = g("fixedPeriod", 24),
                fixDutyCycle = g("fixDutyCycle", FALSE), fixedDutyCycle = g("fixedDutyCycle", 0.5),
                minPeriod = g("minPeriod", FREE_PERIOD_DEFAULTS$minPeriod),
                maxPeriod = g("maxPeriod", FREE_PERIOD_DEFAULTS$maxPeriod)))
  if (identical(model, "doublelogistic"))
    return(list(periodic = g("periodic", TRUE), fixK1 = g("fixK1", FALSE),
                fixedK1 = g("fixedK1", 0.5), fixK2 = g("fixK2", FALSE),
                fixedK2 = g("fixedK2", 0.5), fixPeriod = g("fixPeriod", FALSE),
                fixedPeriod = g("fixedPeriod", 24),
                minPeriod = g("minPeriod", FREE_PERIOD_DEFAULTS$minPeriod),
                maxPeriod = g("maxPeriod", FREE_PERIOD_DEFAULTS$maxPeriod)))
  list()
}

ff_fit_curve_model <- function(tt, yy, model, args) {
  if (identical(model, "cosinor")) {
    # FitFunction.svelte getModelOptions: useFixedPeriod ?? true.
    if (!identical(args$useFixedPeriod, FALSE)) {
      fp <- as.numeric(if (is.null(args$fixedPeriod)) 24 else args$fixedPeriod)
      nh <- max(1, as.integer(if (is.null(args$nHarmonics)) 1 else args$nHarmonics))
      alpha <- as.numeric(if (is.null(args$alpha)) 0.05 else args$alpha)
      res <- fit_cosinor_fixed(tt, yy, fp, nh, alpha)
      if (is.null(res)) return(NULL)
      return(list(model = "cosinor", mode = "fixed",
                  parameters = list(mode = "fixed", period = fp, M = res$M,
                                    harmonics = res$harmonics),
                  fixedStats = res, fitted = res$fitted, rSquared = res$R2, rmse = res$RMSE))
    }
    nc <- max(1, as.integer(if (is.null(args$Ncurves)) 1 else args$Ncurves))
    res <- fit_cosine_curves(tt, yy, nc,
                             if (is.null(args$minPeriod)) FREE_PERIOD_DEFAULTS$minPeriod else args$minPeriod,
                             if (is.null(args$maxPeriod)) FREE_PERIOD_DEFAULTS$maxPeriod else args$maxPeriod)
    if (is.null(res)) return(NULL)
    return(list(model = "cosinor", mode = "free",
                parameters = c(list(mode = "free"), res$parameters),
                fitted = res$fitted, rSquared = res$rSquared, rmse = res$rmse))
  }
  if (identical(model, "rectangular")) {
    # rectwave.js pins omega, not the period: fitFunction.js derives it from fixedPeriod.
    res <- fit_rectangular_wave(tt, yy, list(
      fixKappa = args$fixKappa, fixedKappa = args$fixedKappa, fixOmega = args$fixOmega,
      fixedOmega = if (isTRUE(args$fixOmega))
        2 * pi / .js_number(if (is.null(args$fixedPeriod)) 24 else args$fixedPeriod) else NULL,
      fixDutyCycle = args$fixDutyCycle, fixedDutyCycle = args$fixedDutyCycle,
      minPeriod = args$minPeriod, maxPeriod = args$maxPeriod))
    if (is.null(res)) return(NULL)
    return(list(model = "rectangular", parameters = res$parameters, curve = res$curve,
                diagnostics = res$diagnostics, fitted = res$fitted,
                rSquared = res$rSquared, rmse = res$rmse, period = res$period,
                acrophase = res$acrophase))
  }
  if (identical(model, "doublelogistic")) {
    periodic <- !identical(args$periodic, FALSE)
    res <- fit_double_logistic(tt, yy, list(
      periodic = periodic, fixK1 = args$fixK1, fixedK1 = args$fixedK1,
      fixK2 = args$fixK2, fixedK2 = args$fixedK2, fixPeriod = isTRUE(args$fixPeriod),
      fixedPeriod = args$fixedPeriod, minPeriod = args$minPeriod, maxPeriod = args$maxPeriod))
    if (is.null(res)) return(NULL)
    return(list(model = "doublelogistic", periodic = periodic,
                parameters = res$parameters, curve = res$curve,
                diagnostics = res$diagnostics, fitted = res$fitted, rSquared = res$rSquared,
                rmse = res$rmse, onsetPhase = res$onsetPhase, offsetPhase = res$offsetPhase,
                dutyCycle = res$dutyCycle))
  }
  NULL
}

ff_evaluate_at_points <- function(fit_result, model, t_points) {
  if (is.null(fit_result) || is.null(fit_result$parameters)) {
    return(rep(NA_real_, length(t_points)))
  }
  if (identical(model, "cosinor")) {
    if (identical(fit_result$mode, "fixed")) {
      p <- fit_result$parameters
      omega <- 2 * pi / p$period
      xa <- suppressWarnings(as.numeric(unlist(t_points, use.names = FALSE)))
      val <- rep(p$M, length(xa))
      hs <- p$harmonics
      for (i in seq_along(hs)) {
        h <- hs[[i]]
        ki <- if (is.null(h$k)) i else h$k
        val <- val + h$beta * cos(ki * omega * xa) + h$gamma * sin(ki * omega * xa)
      }
      return(val)
    }
    return(evaluate_cosinor_at_points(fit_result$parameters, t_points))
  }
  if (identical(model, "rectangular")) {
    return(evaluate_rectwave_at_points(fit_result$parameters, t_points))
  }
  if (identical(model, "doublelogistic")) {
    return(evaluate_dl_at_points(fit_result$parameters, t_points,
                                 !identical(fit_result$periodic, FALSE)))
  }
  rep(NA_real_, length(t_points))
}

# FitFunction.svelte getFitMetricKeys / rawFitMetricValue / fitMetricValue (see the Python
# port).
# FitFunction.svelte fitCurveOutKeys: `<metric>_c<c>` for curves 2..Ncurves of a free-period
# cosinor, curve by curve; none for a fixed period (the default) or another model.
FF_CURVE_METRICS <- c("period", "amplitude", "acrophase")
ff_curve_out_keys <- function(args) {
  model <- if (is.null(args$model)) "cosinor" else args$model
  if (!identical(model, "cosinor") || !identical(args$useFixedPeriod, FALSE)) return(character(0))
  n <- suppressWarnings(trunc(as.numeric(if (is.null(args$Ncurves)) NA else args$Ncurves)))
  if (length(n) != 1 || is.na(n) || n < 2) return(character(0))
  as.vector(t(outer(2:n, FF_CURVE_METRICS, function(c, m) paste0(m, "_c", c))))
}
# FitFunction.svelte fitCurveMetricValue: curve c's period, amplitude or time of peak (in the
# phase reference on its own period); NaN for a fixed fit or a curve the fit does not have.
.ff_curve_metric <- function(metric, c, fr, phase_ref) {
  cs <- if (is.null(fr) || identical(fr$mode, "fixed")) list() else fr$parameters$cosines
  cd <- if (c <= length(cs)) cs[[c]] else NULL
  w <- if (is.null(cd)) 0 else cd$frequency  # cycles per unit in this port
  period <- if (w) 1 / w else NaN
  if (metric == "period") return(period)
  if (metric == "amplitude") return(if (is.null(cd)) NaN else cd$amplitude)
  peak <- if (w) wrap_to_period(-cd$phase / (2 * pi * w), period) else NaN
  if (isTRUE(phase_ref$clock)) apply_phase_reference(peak, phase_ref, period) else peak
}
ff_metric_keys <- function(args) {
  shared <- c("r2", "rmse", "perm_pvalue")
  model <- if (is.null(args$model)) "cosinor" else args$model
  switch(model,
    # rmse_n (sqrt(SS/n)) beside the fixed-period fit's residual-SE rmse; fixed is the default.
    cosinor = c(shared, if (!identical(args$useFixedPeriod, FALSE)) "rmse_n",
                "period", "mesor", "amplitude", "acrophase", "amplitude_h1", "acrophase_h1",
                ff_curve_out_keys(args)),
    rectangular = c(shared, "period", "mesor", "amplitude", "acrophase", "duty_cycle", "kappa"),
    doublelogistic = c(shared, "period", "mesor", "amplitude", "onset", "offset", "k1", "k2",
                       "duty_cycle"),
    shared)
}
.nz <- function(...) { for (v in list(...)) if (!is.null(v)) return(as.numeric(v)); NaN }
ff_raw_metric <- function(key, model, fr) {
  if (is.null(fr)) return(NaN)
  if (key == "r2") return(.nz(fr$rSquared))
  if (key == "rmse") return(.nz(fr$rmse))
  if (key == "rmse_n") return(.nz(fr$fixedStats$RMSE_n))
  # Strictly the permutation p, gated on a null distribution existing.
  if (key == "perm_pvalue")
    return(if (length(fr$permutedStats) && is.finite(.nz(fr$permPValue))) .nz(fr$permPValue)
           else NaN)
  p <- fr$parameters
  if (identical(model, "cosinor")) {
    if (identical(fr$mode, "fixed")) {
      period <- .nz(p$period)
      if (key == "period") return(period)
      if (key == "mesor") return(.nz(fr$fixedStats$M, p$M))
      hs <- fr$fixedStats$harmonics
      if (length(hs) > 1 && key %in% c("amplitude", "acrophase")) {
        w <- multi_component_waveform(fr$fixedStats$M, hs, period)
        return(if (key == "amplitude") w$amplitude else w$orthophase)
      }
      if (key %in% c("amplitude", "amplitude_h1")) return(if (length(hs)) hs[[1]]$amplitude else NaN)
      if (key %in% c("acrophase", "acrophase_h1"))
        return(if (length(hs)) hs[[1]]$acrophase_hrs else NaN)
    } else {
      c1 <- if (length(p$cosines)) p$cosines[[1]] else NULL
      w <- if (is.null(c1)) 0 else c1$frequency
      period <- if (w) 1 / w else NaN
      if (key == "period") return(period)
      if (key == "mesor") return(.nz(p$O))
      if (key %in% c("amplitude", "amplitude_h1")) return(.nz(c1$amplitude))
      if (key %in% c("acrophase", "acrophase_h1"))
        return(if (w) wrap_to_period(-c1$phase / (2 * pi * w), period) else NaN)
    }
    return(NaN)
  }
  if (identical(model, "rectangular"))
    return(switch(key, period = .nz(fr$period), acrophase = .nz(fr$acrophase),
                  # The fitted curve's midline and half range, not the plateau parameters
                  # M and A (utils/plateauFit.js rectWaveReported).
                  mesor = .nz(fr$curve$midline, p$M), amplitude = .nz(fr$curve$amplitude, p$A),
                  duty_cycle = .nz(p$dutyCycle),
                  kappa = .nz(p$kappa), NaN))
  if (identical(model, "doublelogistic"))
    # The fitted curve's lowest level and peak-to-trough height, not M and A.
    return(switch(key, period = .nz(p$T), mesor = .nz(fr$curve$min, p$M),
                  amplitude = .nz(fr$curve$height, p$A),
                  onset = .nz(fr$onsetPhase, p$t1), offset = .nz(fr$offsetPhase, p$t2),
                  k1 = .nz(p$k1), k2 = .nz(p$k2), duty_cycle = .nz(fr$dutyCycle), NaN))
  NaN
}
ff_metric_value <- function(key, model, fr, phase_ref) {
  curve <- if (identical(model, "cosinor"))
    regmatches(key, regexec("^(period|amplitude|acrophase)_c([0-9]+)$", key))[[1]] else character(0)
  if (length(curve) == 3) return(.ff_curve_metric(curve[2], as.integer(curve[3]), fr, phase_ref))
  v <- ff_raw_metric(key, model, fr)
  if (!isTRUE(phase_ref$clock) || !(key %in% c("acrophase", "acrophase_h1", "onset", "offset")))
    return(v)
  per <- if (identical(model, "cosinor")) ff_raw_metric("period", model, fr)
         else if (identical(model, "rectangular")) .nz(fr$period)
         else if (identical(model, "doublelogistic")) (if (is.null(fr$parameters$T)) 24 else fr$parameters$T)
         else NaN
  apply_phase_reference(v, phase_ref, per)
}

tp_fitfunction <- function(args, env) {
  x_in <- if (is.null(args$xIN)) -1 else args$xIN
  y_ins <- id_list(args$yIN)
  model <- if (is.null(args$model)) "cosinor" else args$model
  x_out <- out_id(args, "fitx")
  if (x_in == -1 || is.null(env$cols[[as.character(x_in)]]) || !length(y_ins)) return(FALSE)
  t_col <- env$cols[[as.character(x_in)]]
  t <- t_for_col(t_col, env$cols, env$raw_data)
  # Column or sequence output x (resolve_output_x, outputXSequence.js).
  frm <- resolve_output_x(t_col, args, env$cols, env$raw_data)
  output_x <- frm$out
  phase_ref <- node_phase_reference(args, t_col, env$cols, env$raw_data,
                                    node = "Fit waveform model")
  # Every curve on ONE x (FitFunction.svelte buildYResult curveX): the output x when set,
  # else the rows where x is valid, shared by every series.
  curve_x <- if (!is.null(output_x)) output_x else
    vapply(Filter(function(v) !.js_invalid(v), as.list(t)), .js_number, numeric(1))

  y_results <- list(); any_valid <- FALSE; stray <- FALSE
  for (y_id in y_ins) {
    yk <- as.character(y_id)
    if (is.null(env$cols[[yk]])) next
    pr <- .pgram_pairs(t, col_data(env$cols[[yk]], env$cols, env$raw_data))
    tt <- pr$t; yy <- pr$y
    # Too few rows for the model (p parameters need p + 1 points): no fit, as the JS node
    # (tooFewPointsWarning in FitFunction.svelte; useFixedPeriod ?? true there).
    if (length(tt) < .fit_min_points(model, modifyList(args, list(
      useFixedPeriod = !identical(args$useFixedPeriod, FALSE))))) next
    fr <- ff_fit_curve_model(tt, yy, model, args)
    if (is.null(fr)) next
    stray <- stray || (identical(model, "doublelogistic") && has_stray_time(tt))
    if (model %in% c("rectangular", "doublelogistic"))
      node_warning("Fit Function", plateau_warning(
        paste0('"', env$cols[[as.character(y_id)]]$name, '"'), fr, model))
    # The optional permutation test (attachFitPermutation), run only when one of its ports
    # is written (the x output and perm_pvalue or this y's permstats), since refits can be slow.
    if (.perm_truthy(args$permuteTest) && x_out != -1 &&
        (out_id(args, "perm_pvalue") != -1 || out_id(args, paste0("permstats_", y_id)) != -1)) {
      perm <- fit_permutation_pvalue(tt, yy, model, .ff_model_options(args), args,
                                     label = paste("Fit waveform model, column", yk))
      fr$permPValue <- perm$pValue
      fr$permutedStats <- perm$permutedStats
    }
    y_out_data <- ff_evaluate_at_points(fr, model, curve_x)
    y_results[[yk]] <- list(fr = fr, xOutData = curve_x,
                            yOutData = y_out_data,
                            y = col_data(env$cols[[yk]], env$cols, env$raw_data))
    if (length(fr$fitted)) any_valid <- TRUE
  }

  if (stray) node_warning("Fit Function", STRAY_TIME_FIT_WARNING)

  if (any_valid && x_out != -1) {
    first <- y_results[[.js_first_key(names(y_results))]]
    if (!is.null(frm$origin)) set_col(env, env$cols, x_out,
                                      frm$origin + first$xOutData * 3600000, type = "time")
    else set_col(env, env$cols, x_out, first$xOutData, type = "number")
    for (y_id in y_ins) {
      yr <- y_results[[as.character(y_id)]]
      y_out <- out_id(args, paste0("fity_", y_id))
      if (y_out != -1 && !is.null(yr)) {
        # preProcesses on the fitted curve only (FitFunction.svelte).
        set_col(env, env$cols, y_out, apply_output_pre_processes(yr$yOutData, args, env),
                type = "number")
      }
      # Residuals (FitFunction.svelte residualColumn): the model evaluated at every input x.
      rid <- out_id(args, paste0("resid_", y_id))
      if (rid != -1 && !is.null(yr)) {
        fres <- yr$fr
        set_col(env, env$cols, rid,
                .fit_residuals(function(p) ff_evaluate_at_points(fres, model, p), t, yr$y),
                type = "number")
      }
      # The permuted statistics, one row per permutation (empty when the test is off).
      set_col(env, env$cols, out_id(args, paste0("permstats_", y_id)),
              if (is.null(yr$fr$permutedStats)) numeric(0) else yr$fr$permutedStats,
              type = "number")
    }
  }
  # writeFitMetricOutputs runs inside the same `anyValid && xOUT !== -1` block.
  if (any_valid && x_out != -1) {
    for (key in ff_metric_keys(args)) {
      v <- vapply(y_ins, function(y) ff_metric_value(key, model,
                                                     y_results[[as.character(y)]]$fr, phase_ref),
                  numeric(1))
      set_col(env, env$cols, out_id(args, key), v, type = "number")
    }
  }
  any_valid
}

# ---------------------------------------------------------------------------
# Spectrum
# ---------------------------------------------------------------------------

# Magnitude/phase spectrum. Mirrors src/lib/utils/fft.js computeFFT step for step:
# mean-detrend ONLY (no linear detrend), assume approximately uniform sampling (no
# resampling), zero-pad to the next power of two, and report the one-sided spectrum for bins
# 1..N/2-1 with magnitude = |X| * 2 / N. The DC bin is dropped, which is why the loop starts
# at 1 — including it would put the series mean in the spectrum as a spurious huge peak.
# fft.js FFT_GAP_RULE and regridUniform, matching the Python port: the step is the LOWER
# median of the positive intervals between consecutive valid samples; slot = round((t - t0) /
# dt); refused when a sample is more than a quarter step off its slot or two share one, when
# a run of missing slots is longer than 3, or when more than 10% are missing. Short runs are
# filled by linear interpolation.
FFT_MAX_GAP <- 3
FFT_MAX_MISSING <- 0.1
.MAX_FFT_N <- 2^24

.js_round <- function(x) { r <- floor(x); if (x - r >= 0.5) r + 1 else r }

# fft.js fmtH: hours for a message (whole hours from 10 h, else 3 significant figures).
.fmt_h <- function(h) if (abs(h) >= 10) sprintf("%.0f", h) else .js_num_str(signif(h, 3))

regrid_uniform <- function(times, values) {
  fail <- function(reason, dt = NaN, longestGap = 0, nObserved = 0)
    list(ok = FALSE, reason = reason, t0 = NaN, dt = dt, y = numeric(0), nObserved = nObserved,
         nFilled = 0, longestGap = longestGap)
  tl <- as.list(times); vl <- as.list(values)
  n <- min(length(tl), length(vl))
  idx <- which(vapply(seq_len(n), function(i) !.js_invalid(tl[[i]]) && !.js_invalid(vl[[i]]),
                      logical(1)))
  if (length(idx) < 2) return(fail("need at least 2 samples with both a time and a value"))
  t <- vapply(tl[idx], .js_number, numeric(1))
  y <- vapply(vl[idx], .js_number, numeric(1))
  d <- diff(t)
  if (any(!(d > 0) | !is.finite(d))) return(fail("the time axis is not increasing"))
  # fft.js regridUniform: the sampling step (gaps near the median, averaged), not the median
  # gap, which rounded times put off the grid (guard.rounded-times, 2026-12-03).
  dt <- sampling_step(t)
  t0 <- t[1]
  slots <- integer(length(t))
  for (i in seq_along(t)) {
    pos <- (t[i] - t0) / dt
    sl <- .js_round(pos)
    if (abs(pos - sl) > 0.25 || (i > 1 && sl == slots[i - 1]))
      return(fail(paste0("the samples do not sit on a regular grid (typical interval ",
                         .fmt_h(dt), " h). Bin the data to a fixed interval first, or use the ",
                         "Lomb-Scargle periodogram."), dt = dt))
    slots[i] <- sl
  }
  n_grid <- slots[length(slots)] + 1
  if (!(n_grid <= .MAX_FFT_N)) return(fail("the record is too long for the transform", dt = dt))
  longest <- if (length(slots) > 1) max(diff(slots) - 1) else 0
  n_missing <- n_grid - length(t)
  # The app's reasons word for word (fft.js regridUniform), as the node says them.
  if (longest > FFT_MAX_GAP)
    return(fail(paste0("the record has a gap of ", .fmt_h(longest * dt), " h (", longest,
                       " missing samples at the ", .fmt_h(dt), " h interval). The FFT needs ",
                       "evenly spaced samples and fills at most ", FFT_MAX_GAP, " in a row. ",
                       "Use the Lomb-Scargle periodogram, which handles gaps, or analyse the ",
                       "segments either side separately."), dt = dt,
                longestGap = longest, nObserved = length(t)))
  if (n_missing > FFT_MAX_MISSING * n_grid)
    return(fail(paste0(n_missing, " of ", n_grid, " samples (",
                       sprintf("%.0f", 100 * n_missing / n_grid), "%) are missing at the ",
                       .fmt_h(dt), " h interval, more than the ",
                       sprintf("%.0f", 100 * FFT_MAX_MISSING), "% the FFT will interpolate. ",
                       "Use the Lomb-Scargle periodogram, which handles missing samples."),
                dt = dt, longestGap = longest, nObserved = length(t)))
  out <- numeric(n_grid)
  for (i in seq_along(slots)) {
    out[slots[i] + 1] <- y[i]
    if (i > 1) {
      gap <- slots[i] - slots[i - 1]
      if (gap > 1) for (g in 1:(gap - 1))
        out[slots[i - 1] + g + 1] <- y[i - 1] + ((y[i] - y[i - 1]) * g) / gap
    }
  }
  list(ok = TRUE, reason = "", t0 = t0, dt = dt, y = out, nObserved = length(t),
       nFilled = n_missing, longestGap = longest)
}

.empty_spectrum <- function(reason = "") {
  list(frequencies = numeric(0), magnitudes = numeric(0), phases = numeric(0),
       nyquistIndex = -1, samplingRate = 0, nyquistFreq = 0, minPeriod = 0, resolution = 0, nSamples = 0,
       nTransform = 0, nFilled = 0, grid = NULL, flat = FALSE, warnings = character(0),
       reason = reason)
}

# Port of fft.js computeFFT (see the Python port): own grid, mean removed, DFT at the
# record's own length N (or M = ceil(rate / freq_step) zero-padded when finer), bins 1 ..
# below M/2 at k rate / M, magnitude 2|X_k| / N, phase atan2(Im, Re), then the Nyquist bin of
# an even M at |X| / N; flat data has magnitude 0 everywhere. R's fft() handles any length.
compute_fft <- function(times, values, freq_step = NULL) {
  if (is.null(times) || is.null(values) || length(times) < 2 || length(values) < 2 ||
      length(times) != length(values)) return(.empty_spectrum())
  g <- regrid_uniform(times, values)
  if (!g$ok) return(.empty_spectrum(g$reason))
  n <- length(g$y)
  if (n < 4) return(.empty_spectrum("need at least 4 samples"))
  dt <- g$dt; rate <- 1 / dt
  m <- n
  if (!is.null(freq_step) && is.finite(freq_step) && freq_step > 0) {
    want <- ceiling(rate / freq_step)
    if (is.finite(want) && want > n) m <- want
  }
  if (m > .MAX_FFT_N) return(.empty_spectrum("the requested frequency step is too fine"))
  yc <- g$y - mean(g$y)
  flat <- all(g$y == g$y[1])
  spec <- fft(c(yc, rep(0, m - n)))
  k <- seq_len(ceiling(m / 2) - 1)
  z <- spec[k + 1]
  mags <- if (flat) rep(0, length(k)) else 2 * Mod(z) / n
  freqs <- k * rate / m
  phs <- atan2(Im(z), Re(z))
  # The Nyquist bin of an even record on its own grid (m == n), last, at |X| / N (fft.js,
  # THE NYQUIST TERM); none on a padded grid. Its index is 0-based as in the JS (-1 otherwise).
  nyq <- -1
  if (m == n && n %% 2 == 0) {
    zn <- spec[m / 2 + 1]
    nyq <- length(freqs)
    freqs <- c(freqs, rate / 2)
    mags <- c(mags, if (flat) 0 else Mod(zn) / n)
    phs <- c(phs, atan2(Im(zn), Re(zn)))
  }
  # The interpolated samples, said as the app says them (computeFFT warnings).
  warnings <- if (g$nFilled > 0)
    paste0(g$nFilled, " missing sample", if (g$nFilled > 1) "s were" else " was",
           " filled by linear interpolation on the ", .fmt_h(dt), " h grid (longest run ",
           g$longestGap, ").") else character(0)
  list(frequencies = freqs, magnitudes = mags, phases = phs, nyquistIndex = nyq,
       samplingRate = rate, nyquistFreq = rate / 2,
       minPeriod = 2 * dt, resolution = rate / n, nSamples = n, nTransform = m,
       nFilled = g$nFilled, grid = list(t0 = g$t0, dt = dt, y = yc), flat = flat,
       warnings = warnings, reason = "")
}

# fft.js magnitudeAt: least-squares sinusoid at f with centred cos/sin regressors.
# The sums run left to right in plain doubles, as the JS does: R's sum() accumulates in long
# double, and the objective is flat enough at its maximum that the difference moves the
# refined frequency by ~1e-7.
.dsum <- function(v) { s <- 0; for (x in v) s <- s + x; s }
.fft_magnitude_at <- function(y, dt, f) {
  w <- 2 * pi * f * dt
  j <- seq_along(y) - 1
  cs <- cos(w * j); sn <- sin(w * j)
  cc <- cs - .dsum(cs) / length(y); ss <- sn - .dsum(sn) / length(y)
  scc <- .dsum(cc * cc); sss <- .dsum(ss * ss); scs <- .dsum(cc * ss)
  syc <- .dsum(y * cc); sys <- .dsum(y * ss)
  det <- scc * sss - scs * scs
  if (!(abs(det) > 1e-12 * scc * sss)) {
    mag <- 2 * sqrt(syc^2 + sys^2) / length(y)
    return(list(mag = mag, phase = atan2(-sys, syc), fit = mag * mag * length(y) / 2))
  }
  a <- (syc * sss - sys * scs) / det
  b <- (sys * scc - syc * scs) / det
  list(mag = sqrt(a * a + b * b), phase = atan2(-b, a), fit = a * syc + b * sys)
}

# Port of fft.js fftPeak: largest bin (optionally within a period range or among `indices`,
# 1-based), refined by golden-section search between its neighbouring bins on the explained
# variance; the bin is kept if the search finds nothing better. NULL when there is no peak.
fft_peak <- function(spec, period_min = NULL, period_max = NULL, indices = NULL) {
  f <- spec$frequencies; m <- spec$magnitudes
  if (!length(f) || isTRUE(spec$flat)) return(NULL)
  # Below Nyquist only (fft.js, THE NYQUIST TERM; nyquistIndex is 0-based).
  nf <- if (!is.null(spec$nyquistIndex) && spec$nyquistIndex >= 0) spec$nyquistIndex else length(f)
  cand <- if (is.null(indices)) NULL else indices[indices <= nf]
  if (is.null(cand)) {
    lo <- if (is.null(period_min)) 0 else period_min
    hi <- if (is.null(period_max)) Inf else period_max
    cand <- which(1 / f[seq_len(nf)] >= lo & 1 / f[seq_len(nf)] <= hi)
  }
  best <- 0
  for (i in cand) if (is.finite(m[i]) && (best == 0 || m[i] > m[best])) best <- i
  if (best == 0 || !(m[best] > 0)) return(NULL)
  freq <- f[best]; mag <- m[best]; phase <- spec$phases[best]
  gy <- spec$grid$y; gdt <- spec$grid$dt
  if (length(gy)) {
    a <- if (best > 1) f[best - 1] else f[best]
    b <- if (best < nf) f[best + 1] else f[best]
    if (!is.null(period_max) && is.finite(period_max)) a <- max(a, 1 / period_max)
    if (!is.null(period_min) && period_min > 0) b <- min(b, 1 / period_min)
    if (b > a) {
      gr <- (sqrt(5) - 1) / 2
      c1 <- b - gr * (b - a); d1 <- a + gr * (b - a)
      fc <- .fft_magnitude_at(gy, gdt, c1)$fit; fd <- .fft_magnitude_at(gy, gdt, d1)$fit
      it <- 0
      while (it < 60 && b - a > 1e-12 * f[best]) {
        if (fc > fd) {
          b <- d1; d1 <- c1; fd <- fc
          c1 <- b - gr * (b - a); fc <- .fft_magnitude_at(gy, gdt, c1)$fit
        } else {
          a <- c1; c1 <- d1; fc <- fd
          d1 <- a + gr * (b - a); fd <- .fft_magnitude_at(gy, gdt, d1)$fit
        }
        it <- it + 1
      }
      fr <- (a + b) / 2
      at <- .fft_magnitude_at(gy, gdt, fr)
      if (at$fit >= .fft_magnitude_at(gy, gdt, f[best])$fit) {
        freq <- fr; mag <- at$mag; phase <- at$phase
      }
    }
  }
  list(frequency = freq, period = 1 / freq, magnitude = mag, phase = phase, index = best)
}

# --- FFT significance (utils/fftSignificance.js, utils/redNoise.js; the Python port) ---
# Fisher's g on the record's own Fourier ordinates k = 1 .. floor((N - 1) / 2), and the AR(1)
# red-noise background (Torrence and Compo 1998, Eq. 16 and 17). A node that stored no
# background is read as "white" (saved before v84.2, computed so); the app stores "red" on NEW ones.
FFT_SIGNIF_DEFAULT_ALPHA <- 0.05
.FISHER_LAMBDA_APPROX <- 18
RED_NOISE_SHORT_SERIES_N <- 30

# P(G > g): the exact alternating sum in doubles below lambda = m (1-g)^(m-1) = 18, terms in
# log space with ln C(m, j) summed incrementally (as the JS), the approximation
# 1 - (1 - (1 - g)^(m-1))^m above. Loops, not sum(): R's sum() accumulates in long double.
fisher_g_pvalue <- function(g, m) {
  if (!is.numeric(g) || !is.finite(g) || !is.numeric(m) || m != floor(m) || m < 2) return(NaN)
  if (g <= 1 / m) return(1)
  if (g >= 1) return(0)
  if (log(m) + (m - 1) * log1p(-g) > log(.FISHER_LAMBDA_APPROX)) {
    q <- exp((m - 1) * log1p(-g))
    return(min(1, -expm1(m * log1p(-q))))
  }
  j_max <- min(m, floor(1 / g))
  s <- 0; prev <- Inf; ln_c <- 0
  for (j in seq_len(j_max)) {
    base <- -j * g
    if (!(base > -1)) break
    ln_c <- ln_c + log((m - j + 1) / j)
    term <- exp(ln_c + (m - 1) * log1p(base))
    s <- if (j %% 2 == 1) s + term else s - term
    if (term < prev && term <= 1e-17 * abs(s)) break
    prev <- term
  }
  min(1, max(0, s))
}

fisher_g_threshold <- function(alpha, m) {
  if (!(alpha > 0 && alpha < 1) || m != floor(m) || m < 2) return(NaN)
  lo <- 1 / m; hi <- 1
  for (it in 1:200) {
    if (!(hi - lo > 1e-15 * hi)) break
    mid <- (lo + hi) / 2
    if (fisher_g_pvalue(mid, m) > alpha) lo <- mid else hi <- mid
  }
  (lo + hi) / 2
}

# redNoise.js lag1Autocorrelation (mean removed; non-finite values break pairs).
red_noise_lag1 <- function(values) {
  y <- as.numeric(values)
  ok <- is.finite(y)
  if (sum(ok) < 3) return(NaN)
  mu <- 0
  for (v in y[ok]) mu <- mu + v
  mu <- mu / sum(ok)
  d <- ifelse(ok, y - mu, NA_real_)
  num <- 0; den <- 0
  for (i in seq_along(d)) {
    if (is.na(d[i])) next
    den <- den + d[i] * d[i]
    if (i > 1 && !is.na(d[i - 1])) num <- num + d[i] * d[i - 1]
  }
  if (den > 0) num / den else NaN
}

ar1_spectrum <- function(alpha, fdt) (1 - alpha^2) / (1 + alpha^2 - 2 * alpha * cos(2 * pi * fdt))

fft_significance <- function(spec, alpha = FFT_SIGNIF_DEFAULT_ALPHA, background = "white",
                             period_min = NULL, period_max = NULL) {
  alpha <- if (is.numeric(alpha) && length(alpha) == 1 && is.finite(alpha) && alpha > 0 &&
               alpha < 1) alpha else FFT_SIGNIF_DEFAULT_ALPHA
  background <- if (identical(background, "red")) "red" else "white"
  out <- list(ok = FALSE, reason = "", n = 0, m = 0, alpha = alpha, background = background,
              notes = character(0), fisher = NULL, red = NULL, line = numeric(0))
  y <- spec$grid$y; dt <- spec$grid$dt
  if (!length(y) || is.null(dt) || !(dt > 0)) {
    out$reason <- if (nzchar(spec$reason %||% "")) spec$reason else "no spectrum"
    return(out)
  }
  n <- length(y); m <- (n - 1) %/% 2
  out$n <- n; out$m <- m
  if (m < 2) { out$reason <- "too few samples for a significance test (need at least 5)"; return(out) }
  if (isTRUE(spec$flat)) {
    out$reason <- "the series does not vary, so there is no peak to test"; return(out)
  }
  X <- fft(y)
  amps <- 2 * Mod(X[2:(m + 1)]) / n
  sum_sq <- 0
  for (a in amps) sum_sq <- sum_sq + a * a
  k_max <- which.max(amps)
  g <- amps[k_max]^2 / sum_sq
  g_thr <- fisher_g_threshold(alpha, m)
  threshold <- sqrt(g_thr * sum_sq)
  lo <- if (is.null(period_min)) 0 else period_min
  hi <- if (is.null(period_max)) Inf else period_max
  in_range <- function(k) { p <- n * dt / k; p >= lo && p <= hi }
  fisher <- list(g = g, p = fisher_g_pvalue(g, m), gThreshold = g_thr, threshold = threshold,
                 k = k_max, frequency = k_max / (n * dt), period = n * dt / k_max,
                 magnitude = amps[k_max], inRange = in_range(k_max))
  # fftSignificance.js notes: interpolated samples counted as data, and why the red-noise
  # background is white or imprecise.
  notes <- character(0)
  nf <- spec$nFilled %||% 0
  if (nf > 0)
    notes <- c(notes, paste0(nf, " missing sample", if (nf > 1) "s were" else " was",
                             " filled by linear interpolation before the transform; the tests ",
                             "count them as data."))
  freqs <- spec$frequencies
  line <- rep(threshold, length(freqs))
  red <- NULL
  if (background == "red") {
    lag1 <- red_noise_lag1(y)
    a1 <- if (is.finite(lag1) && lag1 > 0) lag1 else 0
    if (!(is.finite(lag1) && lag1 > 0))
      notes <- c(notes, if (is.finite(lag1))
        paste0("The lag-1 autocorrelation is ", sprintf("%.2f", lag1), " (not positive), so ",
               "the red-noise background is white noise.") else
        "The lag-1 autocorrelation could not be estimated, so the red-noise background is white noise.")
    if (n < RED_NOISE_SHORT_SERIES_N)
      notes <- c(notes, paste0("Only ", n, " samples: the lag-1 autocorrelation is imprecise ",
                               "(standard error about ", sprintf("%.2f", 1 / sqrt(n)), ")."))
    variance <- 0
    for (v in y) variance <- variance + v * v
    variance <- variance / n
    factor <- -log(alpha); scale <- 4 * variance / n
    line <- sqrt(scale * ar1_spectrum(a1, freqs * dt) * factor)
    cand <- which(vapply(seq_len(m), in_range, logical(1)))
    kr <- if (length(cand)) cand[which.max(amps[cand])] else k_max
    P <- ar1_spectrum(a1, kr / n)
    conf <- sqrt(scale * P * factor)
    red <- list(lag1 = lag1, lag1Used = a1, fallback = !(is.finite(lag1) && lag1 > 0),
                variance = variance, k = kr, frequency = kr / (n * dt), period = n * dt / kr,
                magnitude = amps[kr], p = exp(-(amps[kr]^2 / scale) / P), confidence = conf,
                exceeds = amps[kr] > conf)
  }
  out$ok <- TRUE; out$notes <- notes; out$fisher <- fisher; out$red <- red; out$line <- line
  out
}

# movinganalysis.js FFT window stats: a window failing the grid check is skipped (NaN);
# otherwise computeFFT and the refined fftPeak.
.moving_fft_stats <- function(tw, yw, args) {
  if (!regrid_uniform(tw, yw)$ok) return(list())
  fs <- args$fftFreqStep
  r <- compute_fft(tw, yw, if (is.numeric(fs) && length(fs) == 1 && is.finite(fs) && fs > 0)
                   fs else NULL)
  if (!length(r$frequencies)) return(list())
  pk <- fft_peak(r)
  if (is.null(pk)) return(list())
  list(peak_frequency = pk$frequency,
       peak_period = if (pk$frequency != 0) pk$period else NaN,
       peak_magnitude = pk$magnitude)
}

# periodogram.js periodogramPeakIndex (SPEC-9), 1-based, 0 if none: for Chi-squared (any
# finite threshold) the period with the largest Qp - threshold, else the largest power; a
# non-positive or non-finite power is never a peak (ROB-13).
.periodogram_peak_index <- function(res, candidates = NULL) {
  y <- res$y
  thr <- res$threshold
  idxs <- if (is.null(candidates)) seq_along(y) else candidates
  use_excess <- !is.null(thr) && any(is.finite(thr[idxs]))
  best <- 0; best_score <- -Inf
  for (i in idxs) {
    v <- y[i]
    if (!(is.finite(v) && v > 0)) next
    score <- if (use_excess) v - thr[i] else v
    if (use_excess && !is.finite(score)) next
    # periodogramPeak.js PEAK_TIE: a tie within 1e-9 (relative) keeps the shorter period.
    if (best == 0 || score > best_score + 1e-9 * max(1, abs(best_score))) {
      best <- i; best_score <- score
    }
  }
  best
}

# periodogramPeak.js lombScargleFamilywiseP: Baluev's (2008, MNRAS 385:1279) alias-free
# false-alarm probability of the highest Lomb-Scargle peak in a band up to fmax (astropy
# fap_baluev, normalization 'standard', z = 2 P / (N - 1)).
.ls_familywise_p <- function(power, n, time_var, fmax) {
  if (!(n >= 5) || !(time_var > 0) || !(fmax > 0) || !is.finite(power)) return(NaN)
  z <- min(1, max(0, 2 * power / (n - 1)))
  nh <- n - 1; nk <- n - 3
  fap1 <- (1 - z)^(nk / 2)
  gam <- sqrt(2 / nh) * exp(lgamma(nh / 2) - lgamma((nh - 1) / 2))
  w <- fmax * sqrt(4 * pi * time_var)
  tau <- gam * w * (1 - z)^((nk - 1) / 2) * sqrt(nh * z / 2)
  min(1, -expm1(-tau) + fap1 * exp(-tau))
}

# periodogram.js peakFamilywiseP (SPEC-6): 1 - (1 - p)^M at the peak, M the number of folds
# with a statistic; for Lomb-Scargle (nObs, timeVar) Baluev's FAP over the whole band; NaN for
# Enright.
.peak_familywise_p <- function(res, i) {
  if (!is.null(res$nObs) && is.finite(res$nObs)) {
    pos <- res$x[res$x > 0]
    if (i < 1 || !length(pos)) return(NaN)
    return(.ls_familywise_p(res$y[i], res$nObs, res$timeVar, 1 / min(pos)))
  }
  pv <- res$pvalue
  if (is.null(pv) || i < 1) return(NaN)
  M <- sum(is.finite(pv))
  if (!M || !is.finite(pv[i])) return(NaN)
  df <- res$df[i]; q <- res$y[i]
  p <- if (is.finite(df) && is.finite(q)) pchisq(q, df, lower.tail = FALSE) else pv[i]
  -expm1(M * log1p(-min(1, max(0, p))))
}

# ---- Lomb-Scargle significance (lombScargleSignificance.js) --------------------------------
# White noise: the power whose Baluev (2008) false-alarm probability over the band is alpha.
# Red noise: REDFIT (Schulz and Mudelsee 2002, Computers & Geosciences 28:421), the persistence
# by Mudelsee's (2002) TAUEST least squares as dplR's translation of REDFIT 3.8e does it (here
# with stats::optimize, the minimiser dplR calls), and the background as the Lomb-Scargle power
# AR(1) noise is EXPECTED to give at the record's own times (REDFIT's Monte Carlo mean,
# computed exactly). See the JS module for every step.
LS_ALPHA_MAX <- 0.5
LS_AR1_MIN_POINTS <- 10

# baluevFalseAlarmLevel: bisection to adjacent doubles on .ls_familywise_p.
ls_false_alarm_level <- function(alpha, n, time_var, fmax) {
  if (!is.numeric(alpha) || !is.finite(alpha) || !(alpha > 0 && alpha <= LS_ALPHA_MAX)) return(NaN)
  if (is.null(n) || !(n >= 5) || !(time_var > 0) || !(fmax > 0)) return(NaN)
  lo <- 0; hi <- (n - 1) / 2
  for (k in seq_len(2000)) {
    mid <- lo + (hi - lo) / 2
    if (!(mid > lo && mid < hi)) break
    if (.ls_familywise_p(mid, n, time_var, fmax) < alpha) hi <- mid else lo <- mid
  }
  hi
}

# lsAr1Persistence: Mudelsee's (2002) least-squares persistence with REDFIT's detrending and
# bias correction. A list with status ("ok" | "white" | "failed" | "tooFew"), rho, rhoRaw, tau,
# avgdt, n, multipleMinima and note, as the JS.
ls_ar1_persistence <- function(times, values) {
  tv <- suppressWarnings(as.numeric(times)); yv <- suppressWarnings(as.numeric(values))
  m <- min(length(tv), length(yv))
  ok <- is.finite(tv[seq_len(m)]) & is.finite(yv[seq_len(m)])
  tp <- tv[seq_len(m)][ok]; yp <- yv[seq_len(m)][ok]
  n <- length(tp)
  none <- function(status, note, ...) {
    out <- list(status = status, rho = NaN, rhoRaw = NaN, tau = NaN, avgdt = NaN, n = n,
                multipleMinima = FALSE, note = note)
    modifyList(out, list(...))
  }
  if (n < LS_AR1_MIN_POINTS)
    return(none("tooFew", sprintf(
      "Red noise needs at least %d points to estimate the persistence; this record has %d.",
      LS_AR1_MIN_POINTS, n)))
  # AGE order: latest first (stable for equal times), as REDFIT's input.
  o <- order(-tp, seq_len(n))
  t <- -tp[o]; x0 <- yp[o]
  avgdt <- (t[n] - t[1]) / (n - 1)
  if (!(avgdt > 0))
    return(none("failed", "Red noise needs the record to span some time; every point has the same time."))
  tm <- 0; xm <- 0
  for (i in seq_len(n)) { tm <- tm + t[i]; xm <- xm + x0[i] }
  tm <- tm / n; xm <- xm / n
  stt <- 0; stx <- 0
  for (i in seq_len(n)) {
    stt <- stt + (t[i] - tm) * (t[i] - tm)
    stx <- stx + (t[i] - tm) * (x0[i] - xm)
  }
  slope <- stx / stt
  resid <- x0 - xm - slope * (t - tm)
  rm <- 0
  for (v in resid) rm <- rm + v
  rm <- rm / n
  ss <- 0
  for (v in resid) ss <- ss + (v - rm) * (v - rm)
  sd_ <- sqrt(ss / (n - 1))
  if (!is.finite(sd_) || !(sd_ > 0))
    return(none("failed", "Red noise needs values that vary about a straight line; these do not.",
                avgdt = avgdt))
  x <- resid / sd_
  num <- 0; den <- 0
  for (i in seq_len(n - 1)) { num <- num + x[i] * x[i + 1]; den <- den + x[i] * x[i] }
  rho0 <- num / den
  if (rho0 <= 0) rho0 <- 0.05 else if (rho0 > 1) rho0 <- 0.95
  scalt <- -log(rho0) / avgdt
  tscal <- t * scalt
  difft <- diff(tscal)
  x_later <- x[-n]; x_earlier <- x[-1]
  lsfun <- function(a) {
    r <- if (a > 0) x_later - x_earlier * a^difft
         else if (a < 0) x_later + x_earlier * (-a)^difft
         else x_later
    s <- 0
    for (v in r) s <- s + v * v
    s
  }
  a_ar1 <- exp(-1); tol <- 3e-8; tol2 <- 1e-6
  o1 <- optimize(lsfun, c(-2, 2), tol = tol)
  o2 <- optimize(lsfun, c(a_ar1, 2), tol = tol)
  o3 <- optimize(lsfun, c(-2, a_ar1), tol = tol)
  a1 <- o1$minimum; a2 <- o2$minimum; a3 <- o3$minimum
  s <- c(o1$objective, o2$objective, o3$objective)
  best <- 1
  for (k in 2:3) if (s[k] < s[best]) best <- k
  amin <- c(a1, a2, a3)[best]
  multiple <- (abs(a2 - a1) > tol2 && abs(a2 - a_ar1) > tol2) ||
              (abs(a3 - a1) > tol2 && abs(a3 - a_ar1) > tol2)
  several <- if (multiple) " The least-squares fit of the persistence had more than one minimum, so the estimate is uncertain." else ""
  if (amin <= 0)
    return(list(status = "white", rho = 0, rhoRaw = NaN, tau = NaN, avgdt = avgdt, n = n,
                multipleMinima = multiple,
                note = paste0("The record shows no positive persistence (its estimated lag-one autocorrelation is not above 0), so the red-noise background is white noise.", several)))
  if (amin >= 1)
    return(none("failed", paste0("The persistence could not be estimated (the fit ran to a value of 1, as for a record that drifts rather than fluctuates). No red-noise curve is drawn.", several),
                avgdt = avgdt, multipleMinima = multiple))
  tau_raw <- -1 / (scalt * log(amin))
  rho_raw <- exp(-avgdt / tau_raw)
  rho <- (rho_raw * (n - 1) + 1) / (n - 4)
  if (!(rho < 1))
    return(none("failed", paste0("The persistence is too strong to model as AR(1) noise (the bias-corrected lag-one autocorrelation is 1 or more). No red-noise curve is drawn.", several),
                avgdt = avgdt, multipleMinima = multiple, rhoRaw = rho_raw))
  list(status = "ok", rho = rho, rhoRaw = rho_raw, tau = -avgdt / log(rho), avgdt = avgdt,
       n = n, multipleMinima = multiple, note = trimws(several))
}

# lsRedNoiseMaxFrequency: 1 / nyquist_period (relative allowance 1e-9), Inf without a usable
# Nyquist period.
ls_red_noise_max_frequency <- function(nyquist_period) {
  if (is.numeric(nyquist_period) && length(nyquist_period) == 1 && is.finite(nyquist_period) &&
      nyquist_period > 0) (1 / nyquist_period) * (1 + 1e-9) else Inf
}

# lsRedNoiseExpected: the Lomb-Scargle power (the app's normalisation) expected at each
# frequency from AR(1) noise with persistence ar1$tau at `times`. NaN above 1 / nyquist_period
# (periods below the Nyquist period are aliases of longer ones). Vectorised over frequencies;
# the sums over the samples run in the JS's order.
ls_red_noise_expected <- function(times, frequencies, ar1, nyquist_period = 0) {
  freqs <- as.numeric(frequencies)
  ok <- !is.null(ar1) && ar1$status %in% c("ok", "white")
  t <- sort(as.numeric(times)[is.finite(as.numeric(times))])
  n <- length(t)
  if (!ok || n < 2) return(rep(NaN, length(freqs)))
  tau <- if (identical(ar1$status, "white")) 0 else ar1$tau
  e <- numeric(n)
  for (i in seq_len(n)[-1]) {
    d <- t[i] - t[i - 1]
    e[i] <- if (d > 0) (if (tau > 0) exp(-d / tau) else 0) else 1
  }
  quad <- function(a) {  # a: n x F matrix
    F <- ncol(a)
    sq <- numeric(F); cross <- numeric(F); S <- numeric(F)
    for (i in seq_len(n)) {
      if (i > 1) S <- e[i] * (S + a[i - 1, ])
      sq <- sq + a[i, ] * a[i, ]
      cross <- cross + a[i, ] * S
    }
    sq + 2 * cross
  }
  csum <- function(a) {  # column sums in sample order
    s <- numeric(ncol(a))
    for (i in seq_len(n)) s <- s + a[i, ]
    s
  }
  exp_var <- (n - quad(matrix(1, n, 1)) / n) / (n - 1)
  out <- rep(NaN, length(freqs))
  good <- which(freqs > 0 & freqs <= ls_red_noise_max_frequency(nyquist_period))
  if (!(exp_var > 0) || !length(good)) return(out)
  min_spread <- LS_DEGENERATE_BASIS * n
  block <- max(1L, as.integer(2e6 %/% n))
  for (k in seq(1, length(good), by = block)) {
    idx <- good[k:min(length(good), k + block - 1)]
    omega <- 2 * pi * freqs[idx]
    tw <- outer(t, 2 * omega)
    off <- atan2(csum(sin(tw)), csum(cos(tw))) / (2 * omega)
    arg <- matrix(omega, n, length(idx), byrow = TRUE) * outer(t, off, "-")
    cc <- cos(arg); sn <- sin(arg)
    c_sum <- csum(cc); s_sum <- csum(sn)
    c_den <- csum(cc * cc); s_den <- csum(sn * sn)
    c_var <- (c_den - c_sum * c_sum / n) > min_spread
    s_var <- (s_den - s_sum * s_sum / n) > min_spread
    qc <- quad(sweep(cc, 2, c_sum / n))
    qs <- quad(sweep(sn, 2, s_sum / n))
    term_c <- ifelse(c_var & c_den > 0, qc / c_den, 0)
    term_s <- ifelse(s_var & s_den > 0, qs / s_den, 0)
    out[idx] <- (term_c + term_s) / (2 * exp_var)
  }
  out
}

# lsRedNoiseLevel: B (-ln alpha), the chi-square(2) quantile over 2.
ls_red_noise_level <- function(background, alpha) {
  f <- if (is.numeric(alpha) && is.finite(alpha) && alpha > 0 && alpha <= LS_ALPHA_MAX) -log(alpha) else NaN
  b <- as.numeric(background)
  ifelse(is.finite(b) & b > 0, b * f, NaN)
}

# lsRedNoisePValue: exp(-P / B), the per-period p.
ls_red_noise_p_value <- function(power, background) {
  if (is.null(background) || !is.finite(background) || !(background > 0) ||
      is.null(power) || !is.finite(power)) return(NaN)
  exp(-max(0, power) / background)
}

# Parity surfaces (emitParity lsFalseAlarmLevels and lsRedNoise).
ls_false_alarm_levels <- function(alphas, ns, time_vars, fmaxs) {
  list(level = vapply(seq_along(alphas), function(i)
    ls_false_alarm_level(alphas[[i]], ns[[i]], time_vars[[i]], fmaxs[[i]]), numeric(1)))
}
ls_red_noise_probe <- function(t, y, freq) {
  ar1 <- ls_ar1_persistence(unlist(t), unlist(y))
  bg <- ls_red_noise_expected(unlist(t), unlist(freq), ar1)
  list(n = ar1$n, avgdt = ar1$avgdt, rhoRaw = ar1$rhoRaw, rho = ar1$rho, tau = ar1$tau,
       background = bg, level = ls_red_noise_level(bg, 0.01))
}

# ---------------------------------------------------------------------------
# Remaining column processes
# ---------------------------------------------------------------------------

cp_editvalue <- function(x, args, cols, raw_data) {
  out <- as.list(x)
  for (edit in args$edits) {
    # Positions are 1-based in the UI and stay 1-based in R, unlike the Python which
    # subtracts 1 for its 0-based lists.
    pos <- as.integer(edit$position)
    # A null value (a cleared cell, STAT-15) is MISSING: `out[[pos]] <- NULL` would delete
    # the element and shift every later row up.
    if (!is.na(pos) && pos >= 1 && pos <= length(out))
      out[pos] <- list(if (is.null(edit$value)) NA else edit$value)
  }
  out
}

# utils/robustScale.js: the scale estimators of the median-based outlier rules, with the
# large-sample constants and NO small-sample factor (robustbase's finite.corr = FALSE).
# Exact, without the n x n matrix of distances (20 000 points would need 3.2 GB).
mad_scale <- function(x) {
  if (!length(x)) return(NaN)
  1.4826 * stats::median(abs(x - stats::median(x)))
}

# Sn = 1.1926 * lomed_i himed_j |x_i - x_j| (j over all n, including i). On the sorted data
# row i is two ascending runs, left s[i] - s[i - m] (m = 0..i-1) and right s[i + m] - s[i]
# (m = 1..n-i); its high median (0-based rank n %/% 2) is found by a binary search on how
# many come from the left run, run for every row at once.
sn_scale <- function(x) {
  n <- length(x)
  if (!n) return(NaN)
  s <- sort(x)
  i <- seq_len(n)
  rank <- n %/% 2
  lo <- pmax(0, rank + 1 - (n - i))
  hi <- pmin(rank + 1, i)
  repeat {
    act <- which(lo < hi)
    if (!length(act)) break
    ca <- (lo[act] + hi[act]) %/% 2
    cb <- rank + 1 - ca
    ia <- i[act]
    more <- s[ia] - s[ia - ca] < s[ia + cb] - s[ia]
    lo[act] <- ifelse(more, ca + 1, lo[act])
    hi[act] <- ifelse(more, hi[act], ca)
  }
  ca <- lo
  cb <- rank + 1 - ca
  a <- rep(-Inf, n)
  b <- rep(-Inf, n)
  a[ca > 0] <- s[i[ca > 0]] - s[i[ca > 0] - ca[ca > 0] + 1]
  b[cb > 0] <- s[i[cb > 0] + cb[cb > 0]] - s[i[cb > 0]]
  inner <- sort(pmax(a, b))
  1.1926 * inner[(n + 1) %/% 2]
}

# Qn = 2.2219 * the k-th smallest of the n(n - 1)/2 distances, k = C(h, 2), h = n %/% 2 + 1.
# Exact selection over the implicit sorted matrix s[j] - s[i] (j > i): per-row candidate
# windows, a pivot drawn from them, the pairs below / at or below it counted per row, and the
# windows cut to the side holding rank k. The pivot only steers the speed; the answer is an
# actual distance. Per-row counts start from findInterval and are then corrected with the
# exact subtraction, so ties are counted exactly as the definition does.
qn_scale <- function(x) {
  n <- length(x)
  if (n < 2) return(NaN)
  s <- sort(x)
  h <- n %/% 2 + 1
  k <- h * (h - 1) / 2
  rows <- seq_len(n - 1)
  lo <- rows + 1
  hi <- rep(n, n - 1)
  first_beyond <- function(p, strict) {
    # first j > i with s[j] - s[i] >= p (strict = FALSE) or > p (strict = TRUE); n + 1 if none
    g <- findInterval(s[rows] + p, s, left.open = !strict) + 1
    g <- pmax(g, rows + 1)
    # TRUE where column j of row r is not yet beyond the pivot
    short <- function(j, r) if (strict) s[j] - s[r] <= p else s[j] - s[r] < p
    repeat { # step left while the previous column is beyond too
      idx <- which(g > rows + 1)
      idx <- idx[!short(g[idx] - 1, idx)]
      if (!length(idx)) break
      g[idx] <- g[idx] - 1
    }
    repeat { # step right while the column is not yet beyond
      idx <- which(g <= n)
      idx <- idx[short(g[idx], idx)]
      if (!length(idx)) break
      g[idx] <- g[idx] + 1
    }
    g
  }
  seed <- 1
  repeat {
    w <- pmax(0, hi - lo + 1)
    total <- sum(w)
    # A fixed-seed linear congruential draw (R's RNG state is left alone).
    seed <- (seed * 69069 + 1) %% 4294967296
    r <- floor(seed / 4294967296 * total)
    cw <- cumsum(w)
    row <- which(cw > r)[1]
    pivot <- s[lo[row] + (r - (cw[row] - w[row]))] - s[row]
    ge <- first_beyond(pivot, FALSE)
    gt <- first_beyond(pivot, TRUE)
    below <- sum(ge - (rows + 1))
    at_or_below <- sum(gt - (rows + 1))
    if (k <= below) {
      hi <- pmin(hi, ge - 1)
    } else if (k > at_or_below) {
      lo <- pmax(lo, gt)
    } else {
      return(2.2219 * pivot)
    }
  }
}

# OutlierRemoval.svelte (matching the Python port): present values by the house rule, fewer
# than 4 -> unchanged; "zscore" flags |z| > zThreshold (population SD, none when it is 0);
# "mad" / "sn" / "qn" flag |x - median| / S > robustThreshold (default 2.5), S the scaled MAD,
# Sn or Qn (none when S is 0); anything else the IQR rule on type-7 quartiles with
# k = iqrMultiplier. Flagged -> NA.
cp_outlierremoval <- function(x, args, cols, raw_data) {
  xl <- as.list(x)
  ok <- !vapply(xl, .js_invalid, logical(1))
  vals <- vapply(xl[ok], .js_number, numeric(1))
  if (length(vals) < 4) return(x)
  if (is.character(args$method) && args$method %in% c("mad", "sn", "qn")) {
    thr <- if (is.null(args$robustThreshold)) 2.5 else as.numeric(args$robustThreshold)
    scale <- switch(args$method, mad = mad_scale(vals), sn = sn_scale(vals),
                    qn = qn_scale(vals))
    flag <- if (scale > 0) abs(vals - stats::median(vals)) / scale > thr
            else rep(FALSE, length(vals))
  } else if (identical(args$method, "zscore")) {
    thr <- if (is.null(args$zThreshold)) 3 else as.numeric(args$zThreshold)
    mu <- mean(vals)
    sd0 <- sqrt(sum((vals - mu)^2) / length(vals))
    flag <- if (sd0 == 0) rep(FALSE, length(vals)) else abs((vals - mu) / sd0) > thr
  } else {
    k <- if (is.null(args$iqrMultiplier)) 1.5 else as.numeric(args$iqrMultiplier)
    q <- unname(quantile(vals, c(0.25, 0.75), type = 7))
    flag <- vals < q[1] - k * (q[2] - q[1]) | vals > q[2] + k * (q[2] - q[1])
  }
  out <- xl
  out[which(ok)[flag]] <- list(NA)
  if (all(vapply(out, function(v) is.null(v) || is.numeric(v) || is.logical(v), logical(1))))
    vapply(out, function(v) if (is.null(v) || length(v) != 1) NA_real_ else as.numeric(v),
           numeric(1))
  else out
}

# FilterByOtherCol (processes/FilterByOtherCol.svelte), as the Python port has it. The app's
# compareValues works on JS values, so the helpers below give JS's == and < on the primitives
# a cell or a condition value can hold: NULL / NA (JS null), logical, number and text.
.fbo_cell <- function(v) {
  if (is.list(v)) v <- if (length(v) == 1) v[[1]] else NULL
  if (is.null(v) || length(v) != 1) return(NULL)
  if (is.numeric(v) && is.nan(v)) return(v)
  if (is.na(v)) NULL else v
}
# JS String(v) for a condition value: "null", "true"/"false", a number's shortest form.
.js_text_of <- function(v) {
  if (is.null(v)) return("null")
  if (is.logical(v)) return(if (v) "true" else "false")
  if (is.character(v)) return(v)
  if (is.nan(v)) return("NaN")
  if (is.infinite(v)) return(if (v > 0) "Infinity" else "-Infinity")
  if (v == 0) return("0")
  # Shortest digits that read back as v, then ECMA-262 Number::toString's layout: positional
  # for exponents -7 < e < 21, exponential outside.
  for (d in 1:17) {
    s <- sprintf("%.*e", d - 1, abs(v))
    if (as.numeric(s) == abs(v)) break
  }
  mant <- gsub("\\.", "", sub("e.*$", "", s))
  mant <- sub("0+$", "", mant)
  if (!nzchar(mant)) mant <- "0"
  e <- as.integer(sub("^.*e", "", s)) + 1L
  k <- nchar(mant)
  out <- if (k <= e && e <= 21) paste0(mant, strrep("0", e - k))
         else if (0 < e && e <= 21) paste0(substr(mant, 1, e), ".", substr(mant, e + 1, k))
         else if (-6 < e && e <= 0) paste0("0.", strrep("0", -e), mant)
         else paste0(substr(mant, 1, 1), if (k > 1) paste0(".", substr(mant, 2, k)) else "",
                     "e", if (e - 1 >= 0) "+" else "-", abs(e - 1))
  if (v < 0) paste0("-", out) else out
}
# UTF-16 code units of a string (JS compares strings by code unit, not by R's locale collation).
.utf16_units <- function(s) {
  cp <- utf8ToInt(enc2utf8(s))
  hi <- cp > 0xFFFF
  if (!any(hi)) return(cp)
  unlist(lapply(cp, function(c) if (c > 0xFFFF)
    c(0xD800 + (c - 0x10000) %/% 1024, 0xDC00 + (c - 0x10000) %% 1024) else c))
}
.js_loose_equal <- function(a, b) {
  if (is.null(a) || is.null(b)) return(is.null(a) && is.null(b))
  if (is.character(a) && is.character(b)) return(identical(enc2utf8(a), enc2utf8(b)))
  na <- .js_number(a); nb <- .js_number(b)
  !is.nan(na) && !is.nan(nb) && na == nb
}
# JS a < b (IsLessThan): TRUE, FALSE, or NA for JS's undefined (a NaN side).
.js_less_than <- function(a, b) {
  if (is.character(a) && is.character(b)) {
    ua <- .utf16_units(a); ub <- .utf16_units(b)
    m <- min(length(ua), length(ub))
    d <- which(ua[seq_len(m)] != ub[seq_len(m)])
    return(if (length(d)) ua[d[1]] < ub[d[1]] else length(ua) < length(ub))
  }
  na <- .js_number(a); nb <- .js_number(b)
  if (is.nan(na) || is.nan(nb)) NA else na < nb
}
.filter_compare <- function(value, op, target) {
  has <- function() is.character(value) && grepl(.js_text_of(target), value, fixed = TRUE)
  switch(if (is.character(op) && length(op) == 1) op else "",
    "==" = .js_loose_equal(value, target),
    "!=" = !.js_loose_equal(value, target),
    "<" = isTRUE(.js_less_than(value, target)),
    ">" = isTRUE(.js_less_than(target, value)),
    "<=" = isFALSE(.js_less_than(target, value)),
    ">=" = isFALSE(.js_less_than(value, target)),
    "includes" = has(),
    "notincludes" = !has(),
    FALSE)
}
# The by-cell of a number (or time) column as the app compares it (FilterByOtherCol.svelte
# byCellValue): a missing cell (isInvalidValue: NULL/NA, a blank or whitespace-only string, or
# NaN after Number(), so non-numeric text too) is NaN, so every comparison is FALSE except "!="
# (TRUE), as in pandas, IEEE NaN and Excel AutoFilter; anything else is Number(cell). The app
# used to read a blank as 0, so "by < 5" kept a row with no by value; David decided on
# 2026-12-19 (C20) that a blank is missing, and the app now matches the ports. Pinned by the
# col-filterbyothercol-*blank* parity fixtures.
.filter_by_number <- function(v) if (.js_invalid(v)) NaN else .js_number(v)

# A running all-TRUE mask is AND-ed with each condition, then values are KEPT where the mask
# holds and blanked (NA) elsewhere, keeping row alignment and the input's own type. A
# condition is skipped when its column is unset (-1), unknown or empty. The column is looked up
# first even when it is the input itself (byColId == parentColId), whose cells are then x. A
# category column compares raw cells with the raw condition value; any other column
# .filter_by_number(cell) (a blank is missing) with Number(value). Rows past the end of a shorter by-column are kept.
cp_filterbyothercol <- function(x, args, cols, raw_data) {
  conditions <- args$conditions
  if (is.null(conditions) || !length(conditions)) return(x)
  n <- length(x)
  mask <- rep(TRUE, n)
  parent <- args$parentColId
  for (cond in conditions) {
    by_id <- if (is.null(cond$byColId)) -1 else cond$byColId
    if (identical(as.numeric(by_id), -1)) next
    bc <- cols[[as.character(by_id)]]
    if (is.null(bc)) next
    by <- if (!is.null(parent) && isTRUE(as.numeric(by_id) == as.numeric(parent))) x
          else col_data(bc, cols, raw_data)
    if (is.null(by) || !length(by)) next
    op <- cond$isOperator
    val <- .fbo_cell(cond$byColValue)
    m <- min(n, length(by))
    if (identical(bc$type, "category")) {
      for (i in seq_len(m)) if (mask[i]) mask[i] <- .filter_compare(.fbo_cell(by[[i]]), op, val)
    } else {
      target <- .js_number(val)
      for (i in seq_len(m)) {
        if (mask[i]) mask[i] <- .filter_compare(.filter_by_number(.fbo_cell(by[[i]])), op, target)
      }
    }
  }
  out <- x
  out[!mask] <- NA
  out
}

# ---------------------------------------------------------------------------
# SurrogateTest
# ---------------------------------------------------------------------------

# PARITY SCOPE, identical to the Python port's. `observed` (the peak FFT magnitude inside the
# period band) is deterministic. `pvalue` is a Monte Carlo quantity, and it is compared
# exactly too: the generator below reproduces the app's seeded draws bit for bit, so the
# surrogates (and the fit nodes' permutations, fit_permutation_pvalue) are the app's own.
# Seeded PRNG: @stdlib minstd-shuffle as permutationTest.js createSeededRNG (see the Python
# port). Exactly reproducible in doubles: 16807 * s < 2^46.
.normalize_seed <- function(seed) {
  v <- .js_number(seed)
  if (!is.finite(v)) return(1)
  v <- trunc(v); M <- 2147483646
  ((((v - 1) %% M) + M) %% M) + 1
}
seeded_rng <- function(seed) {
  st <- .normalize_seed(seed)
  minstd <- function() { st <<- (16807 * st) %% 2147483647; st }
  for (i in 1:8) minstd()
  tbl <- numeric(32)
  for (i in 32:1) tbl[i] <- minstd()
  sh <- tbl[1]
  function() {
    i <- floor(32 * (sh / 2147483647)) + 1
    s <- tbl[i]; sh <<- s; tbl[i] <<- minstd()
    (s - 1) / 2147483646
  }
}
seeded_sequence <- function(unused, n, seed) {
  rng <- seeded_rng(seed)
  list(values = vapply(seq_len(n), function(i) rng(), numeric(1)))
}

# --- @stdlib normal draws (C10), as the Python port (stdlib_normal_factory) ----------------
# The Random node's Gaussian branch: normal.factory(mu, sigma, { prng: minstd }) builds the
# improved ziggurat, which takes ONE minstd draw to seed an MT19937 (floor(1 + UINT32_MAX * u))
# and per normal draws its uniforms from minstd and its 7-bit block index from the MT19937. Its
# tables and wedge tests use @stdlib's own ln and exp (FreeBSD msun), ported here line for line
# so every step is the same IEEE double arithmetic as the app's. uint32 arithmetic is done on
# doubles in 16-bit halves (R's bitw* functions are signed 32-bit).
.f64_high_word <- function(x) {
  b <- as.integer(writeBin(as.double(x), raw(), endian = "big")[1:4])
  ((b[1] * 256 + b[2]) * 256 + b[3]) * 256 + b[4]
}
.f64_set_high_word <- function(x, hw) {
  b <- writeBin(as.double(x), raw(), endian = "big")
  b[1:4] <- as.raw(c(hw %/% 16777216, (hw %/% 65536) %% 256, (hw %/% 256) %% 256, hw %% 256))
  readBin(b, "double", n = 1, endian = "big")
}
.LN2_HI <- 6.93147180369123816490e-01
.LN2_LO <- 1.90821492927058770002e-10
stdlib_ln <- function(x) {
  if (x == 0) return(-Inf)
  if (is.nan(x) || x < 0) return(NaN)
  hx <- .f64_high_word(x)
  k <- 0
  if (hx < 0x00100000) {
    k <- k - 54
    x <- x * 1.80143985094819840000e+16
    hx <- .f64_high_word(x)
  }
  if (hx >= 0x7ff00000) return(x + x)
  k <- k + (hx %/% 1048576) - 1023
  hx <- bitwAnd(as.integer(hx), 0x000fffffL)
  i <- bitwAnd(hx + 0x95f64L, 0x100000L)
  x <- .f64_set_high_word(x, bitwOr(hx, bitwXor(i, 0x3ff00000L)))
  k <- k + i %/% 1048576
  f <- x - 1
  if (bitwAnd(0x000fffffL, 2L + hx) < 3) {
    if (f == 0) {
      if (k == 0) return(0)
      return((k * .LN2_HI) + (k * .LN2_LO))
    }
    R <- f * f * (0.5 - (0.33333333333333333 * f))
    if (k == 0) return(f - R)
    return((k * .LN2_HI) - ((R - (k * .LN2_LO)) - f))
  }
  s <- f / (2 + f)
  z <- s * s
  i <- hx - 0x6147aL
  w <- z * z
  j <- 0x6b851L - hx
  t1 <- w * (0.3999999999940942 + (w * (0.22222198432149784 + (w * 0.15313837699209373))))
  t2 <- z * (0.6666666666666735 + (w * (0.2857142874366239 + (w * (0.1818357216161805 +
        (w * 0.14798198605116586))))))
  i <- bitwOr(i, j)
  R <- t2 + t1
  if (i > 0) {
    hfsq <- 0.5 * f * f
    if (k == 0) return(f - (hfsq - (s * (hfsq + R))))
    return((k * .LN2_HI) - (hfsq - ((s * (hfsq + R)) + (k * .LN2_LO)) - f))
  }
  if (k == 0) return(f - (s * (f - R)))
  (k * .LN2_HI) - (((s * (f - R)) - (k * .LN2_LO)) - f)
}
stdlib_exp <- function(x) {
  if (is.nan(x) || x == Inf) return(x)
  if (x == -Inf) return(0)
  if (x > 7.09782712893383973096e+02) return(Inf)
  if (x < -7.45133219101941108420e+02) return(0)
  if (x > -3.725290298461914e-09 && x < 3.725290298461914e-09) return(1 + x)
  k <- if (x < 0) trunc((1.44269504088896338700e+00 * x) - 0.5)
       else trunc((1.44269504088896338700e+00 * x) + 0.5)
  hi <- x - (k * .LN2_HI)
  lo <- k * .LN2_LO
  r <- hi - lo
  t <- r * r
  c <- r - (t * (0.16666666666666602 + (t * (-0.0027777777777015593 + (t * (0.00006613756321437934 +
       (t * (-0.0000016533902205465252 + (t * 4.1381367970572385e-8)))))))))
  y <- 1 - (lo - ((r * c) / (2 - c)) - hi)
  y * 2^k  # ldexp: exact for the normal results the ziggurat asks for
}

# uint32 helpers on doubles (vectorised).
.u32_xor <- function(a, b) bitwXor(a %/% 65536, b %/% 65536) * 65536 + bitwXor(a %% 65536, b %% 65536)
.u32_and <- function(a, b) bitwAnd(a %/% 65536, b %/% 65536) * 65536 + bitwAnd(a %% 65536, b %% 65536)
.u32_mul <- function(a, m) {  # a * m mod 2^32, m < 2^31
  ((((a %/% 65536) * m) %% 65536) * 65536 + (a %% 65536) * m) %% 4294967296
}

# @stdlib/random-base-mt19937 seeded with one integer (init_genrand): returns the uint32 draw.
stdlib_mt19937 <- function(seed) {
  mt <- numeric(624)
  mt[1] <- seed %% 4294967296
  for (i in 2:624) {
    s <- .u32_xor(mt[i - 1], mt[i - 1] %/% 1073741824)
    mt[i] <- (.u32_mul(s, 1812433253) + (i - 1)) %% 4294967296
  }
  idx <- 624
  twist_block <- function(rows, src) {
    nxt <- ifelse(rows == 624, 1, rows + 1)
    w <- (mt[rows] %/% 2147483648) * 2147483648 + mt[nxt] %% 2147483648
    mag <- ifelse(w %% 2 == 1, 0x9908b0df, 0)
    .u32_xor(.u32_xor(mt[src], w %/% 2), mag)
  }
  twist <- function() {
    # The twist runs in place in order; each block below reads only values already final.
    r <- 1:227;   mt[r] <<- twist_block(r, r + 397)
    r <- 228:454; mt[r] <<- twist_block(r, r - 227)
    r <- 455:623; mt[r] <<- twist_block(r, r - 227)
    mt[624] <<- twist_block(624, 397)
  }
  function() {
    if (idx >= 624) { twist(); idx <<- 0 }
    idx <<- idx + 1
    r <- mt[idx]
    r <- .u32_xor(r, r %/% 2048)
    r <- .u32_xor(r, .u32_and((r * 128) %% 4294967296, 0x9d2c5680))
    r <- .u32_xor(r, .u32_and((r * 32768) %% 4294967296, 0xefc60000))
    .u32_xor(r, r %/% 262144)
  }
}

.ZIG_V <- 9.91256303526217e-3
.ZIG_R_TAIL <- 3.442619855899
.ziggurat_tables <- local({
  tables <- NULL
  function() {
    if (is.null(tables)) {
      f <- stdlib_exp(-0.5 * .ZIG_R_TAIL * .ZIG_R_TAIL)
      X <- c(.ZIG_V / f, .ZIG_R_TAIL)
      for (i in 3:128) {
        X[i] <- sqrt(-2 * stdlib_ln((.ZIG_V / X[i - 1]) + f))
        f <- stdlib_exp(-0.5 * X[i] * X[i])
      }
      X <- c(X, 0)
      tables <<- list(X = X, R = X[-1] / X[-length(X)])
    }
    tables
  }
})

# normal.factory(mu, sigma, { prng: randu }): the draw function (mu + sigma * z).
stdlib_normal_factory <- function(mu, sigma, randu) {
  randi <- stdlib_mt19937(floor(1 + (4294967295 * randu())))
  tb <- .ziggurat_tables(); X <- tb$X; R <- tb$R
  randn <- function() {
    repeat {
      u <- (2 * randu()) - 1
      i <- randi() %% 128 + 1  # 1-based block
      if (abs(u) < R[i]) return(u * X[i])
      if (i == 1) {
        negative <- u < 0
        repeat {
          x <- stdlib_ln(randu()) / .ZIG_R_TAIL
          y <- stdlib_ln(randu())
          if (!(-2 * y < x * x)) break
        }
        return(if (negative) x - .ZIG_R_TAIL else .ZIG_R_TAIL - x)
      }
      x <- u * X[i]
      x2 <- x * x
      f0 <- stdlib_exp(-0.5 * ((X[i] * X[i]) - x2))
      f1 <- stdlib_exp(-0.5 * ((X[i + 1] * X[i + 1]) - x2))
      if (f1 + (randu() * (f0 - f1)) < 1) return(x)
    }
  }
  function() mu + (sigma * randn())
}

# Parity surface: the first n draws of normal.factory(mu, sigma, { prng: createSeededRNG(seed) }).
stdlib_normal_sequence <- function(unused, n, seed, mu = 0, sigma = 1) {
  draw <- stdlib_normal_factory(as.numeric(mu), as.numeric(sigma), seeded_rng(seed))
  list(values = vapply(seq_len(n), function(i) draw(), numeric(1)))
}

# Permutation test (utils/permutationTest.js, fitFunction.js fitPermutationPValue), as the
# Python port fit_permutation_pvalue: the fit nodes' perm_pvalue (Cosinor, Rectangular wave,
# Double logistic, Fit waveform model) and Fit waveform model's permstats_<y>. The app draws
# every permutation from createSeededRNG(permutationSeed); this draws the same ones (shuffle:
# the same Fisher-Yates swaps; block: the same offset, rotations and block order), refits
# each with fitCurveModel's model and options, and p = (k + 1) / (m + 1) over the refits that
# succeeded. The fixed-period cosinor solves a chunk of permutations at once (one design
# matrix); the nonlinear fits are refitted one by one at the app's count, with a note and
# progress on stderr past PERMUTATION_NOTE_SECONDS; ANCIR_SKIP_PERMUTATIONS=1 skips them all
# (perm_pvalue NaN, "not computed").
PERMUTATION_NOTE_SECONDS <- 30
.PERM_CHUNK <- 128L
.perm_flags <- new.env()

recommend_permutations <- function(n) {
  if (n < 10) 199 else if (n < 20) 499 else if (n < 50) 999 else 9999
}

# fitFunction.js resolvePermutationCount; a non-numeric count runs no permutation (p = 1).
resolve_permutation_count <- function(args, n) {
  if (.perm_truthy(args$autoPermutations)) return(recommend_permutations(n))
  v <- .js_number(if (is.null(args$nPermutations)) 999 else args$nPermutations)
  if (!is.finite(v)) return(0)
  max(1, trunc(v))
}

# createSeededRNG's state in an environment, so the permutation loops can run it inline.
.perm_rng <- function(seed) {
  e <- new.env()
  st <- .normalize_seed(seed)
  for (i in 1:8) st <- (16807 * st) %% 2147483647
  tbl <- numeric(32)
  for (i in 32:1) { st <- (16807 * st) %% 2147483647; tbl[i] <- st }
  e$st <- st; e$tbl <- tbl; e$sh <- tbl[1]
  e
}
.perm_draw <- function(e) {
  i <- floor(32 * (e$sh / 2147483647)) + 1
  s <- e$tbl[i]; e$sh <- s
  e$st <- (16807 * e$st) %% 2147483647; e$tbl[i] <- e$st
  (s - 1) / 2147483646
}

# `count` permutations of 0..n-1 (rows), each shuffleArraySeeded: Fisher-Yates from the last
# index down, j = floor(rng() * (i + 1)). The generator is inlined (.perm_draw).
.perm_shuffle_rows <- function(n, count, e) {
  st <- e$st; tbl <- e$tbl; sh <- e$sh
  out <- matrix(0L, nrow = count, ncol = n)
  for (p in seq_len(count)) {
    a <- seq_len(n) - 1L
    if (n > 1) for (i in (n - 1):1) {
      k <- floor(32 * (sh / 2147483647)) + 1
      s <- tbl[k]; sh <- s
      st <- (16807 * st) %% 2147483647; tbl[k] <- st
      j <- floor((s - 1) / 2147483646 * (i + 1))
      tmp <- a[i + 1]; a[i + 1] <- a[j + 1]; a[j + 1] <- tmp
    }
    out[p, ] <- a
  }
  e$st <- st; e$tbl <- tbl; e$sh <- sh
  out
}

# blockPermuteSeeded: a random circular offset, blocks of L (the last may be shorter), each
# rotated by a random amount, the blocks in a random order.
.perm_block_rows <- function(n, block_length, count, e) {
  L <- max(1, min(n, js_round(block_length)))
  idx <- seq_len(n) - 1L
  out <- matrix(0L, nrow = count, ncol = n)
  starts <- seq(1, n, by = L)
  for (p in seq_len(count)) {
    off <- floor(.perm_draw(e) * L)
    rolled <- c(idx[seq_len(n - off) + off], idx[seq_len(off)])
    blocks <- vector("list", length(starts))
    for (b in seq_along(starts)) {
      blk <- rolled[starts[b]:min(n, starts[b] + L - 1)]
      r <- floor(.perm_draw(e) * length(blk))
      blocks[[b]] <- c(blk[seq_len(length(blk) - r) + r], blk[seq_len(r)])
    }
    if (length(blocks) > 1) for (i in (length(blocks) - 1):1) {
      j <- floor(.perm_draw(e) * (i + 1))
      tmp <- blocks[[i + 1]]; blocks[[i + 1]] <- blocks[[j + 1]]; blocks[[j + 1]] <- tmp
    }
    out[p, ] <- unlist(blocks, use.names = FALSE)
  }
  out
}

.perm_rows <- function(n, count, e, scheme, block_length) {
  if (identical(scheme, "block")) .perm_block_rows(n, block_length, count, e)
  else .perm_shuffle_rows(n, count, e)
}

# Parity surface: the first `count` permutations of 0..n-1, flattened row after row.
permutation_orders <- function(unused, n, count, seed, scheme = "shuffle", block_length = NULL) {
  rows <- .perm_rows(as.integer(n), as.integer(count), .perm_rng(seed), scheme, block_length)
  list(orders = as.numeric(t(rows)))
}

# fitFunction.js fitModelPeriod (frequencies are cycles per hour in this port).
.fit_model_period <- function(fit, model, options) {
  fixed <- function() .js_number(if (is.null(options$fixedPeriod)) 24 else options$fixedPeriod)
  if (identical(model, "cosinor")) {
    if (.perm_truthy(options$useFixedPeriod)) return(fixed())
    ws <- vapply(fit$parameters$cosines %||% list(),
                 function(c) .nz(c$frequency), numeric(1))
    ws <- ws[is.finite(ws) & ws > 0]
    return(if (length(ws)) 1 / min(ws) else NaN)
  }
  if (identical(model, "rectangular")) {
    if (.perm_truthy(options$fixOmega)) return(fixed())
    return(.nz(fit$period))
  }
  if (identical(model, "doublelogistic")) {
    if (identical(options$periodic, FALSE)) return(NaN)
    if (.perm_truthy(options$fixPeriod)) return(fixed())
    return(.nz(fit$parameters$T))
  }
  NaN
}

.perm_median_spacing <- function(tt) {
  d <- diff(tt)
  d <- sort(d[d > 0])
  if (!length(d)) return(NaN)
  m <- length(d) %/% 2
  if (length(d) %% 2) d[m + 1] else (d[m] + d[m + 1]) / 2
}

.perm_statistic <- function(fit, statistic) {
  if (identical(statistic, "rmse")) .nz(fit$rmse)
  else if (identical(statistic, "rSquared")) .nz(fit$rSquared)
  else NaN
}

# The fixed cosinor's R squared or RMSE (sqrt(SSres / (n - p))) for every permuted row at
# once; rows identical to the observed series get the observed statistic exactly.
.fixed_cosinor_perm_stats <- function(tt, yy, options, rows, statistic, observed_stat) {
  period <- .js_number(if (is.null(options$fixedPeriod)) 24 else options$fixedPeriod)
  nh <- max(1, trunc(.js_number(if (is.null(options$nHarmonics)) 1 else options$nHarmonics)))
  omega <- 2 * pi / period
  X <- matrix(1, nrow = length(tt), ncol = 1)
  for (k in seq_len(nh)) X <- cbind(X, cos(k * omega * tt), sin(k * omega * tt))
  Y <- matrix(yy[rows + 1L], nrow = nrow(rows))
  B <- solve(crossprod(X), crossprod(X, t(Y)))
  ss_res <- rowSums((Y - t(X %*% B))^2)
  stats <- if (identical(statistic, "rmse")) sqrt(ss_res / (length(tt) - ncol(X)))
  else if (identical(statistic, "rSquared")) {
    ss_tot <- rowSums((Y - rowMeans(Y))^2)
    ifelse(ss_tot > 0, 1 - ss_res / ifelse(ss_tot > 0, ss_tot, 1), 0)
  } else rep(NaN, nrow(rows))
  same <- rowSums(Y != matrix(yy, nrow = nrow(Y), ncol = ncol(Y), byrow = TRUE)) == 0
  stats[same] <- observed_stat
  stats
}

.perm_note <- function(text) message("NOTE: ", text)
# JS truthiness of a saved boolean-ish arg (true, a non-zero number, a non-empty string).
.perm_truthy <- function(v) {
  if (is.null(v) || length(v) != 1 || is.na(v)) return(FALSE)
  if (is.logical(v)) return(v)
  if (is.numeric(v)) return(v != 0)
  if (is.character(v)) return(nzchar(v))
  FALSE
}

fit_permutation_pvalue <- function(tt, yy, model, options, args, label = "") {
  statistic <- if (is.null(args$permutationStatistic)) "rSquared" else args$permutationStatistic
  scheme <- if (identical(args$permutationScheme, "block")) "block" else "shuffle"
  n <- length(tt)
  off <- function(block_length = NULL, unavailable = NULL)
    list(pValue = NaN, observedStat = NaN, permutedStats = numeric(0), statistic = statistic,
         scheme = scheme, blockLength = block_length, unavailable = unavailable)
  if (!.perm_truthy(args$permuteTest) || n < 4) return(off())
  if (!(Sys.getenv("ANCIR_SKIP_PERMUTATIONS") %in% c("", "0"))) {
    if (is.null(.perm_flags$noted)) {
      .perm_note(paste("ANCIR_SKIP_PERMUTATIONS is set: permutation tests skipped,",
                       "perm_pvalue is NaN (not computed)."))
      .perm_flags$noted <- TRUE
    }
    return(off())
  }
  started <- proc.time()[["elapsed"]]
  observed <- tryCatch(ff_fit_curve_model(tt, yy, model, options), error = function(e) NULL)
  fit_seconds <- proc.time()[["elapsed"]] - started
  block_length <- NULL
  if (scheme == "block") {
    period <- .fit_model_period(observed, model, options)
    dt <- .perm_median_spacing(tt)
    block_length <- if (is.finite(period) && isTRUE(dt > 0)) js_round(period / dt) else NULL
    if (is.null(block_length) || block_length < 2 || 2 * block_length > n) {
      why <- if (is.finite(period)) sprintf("the record holds fewer than two %.2f h blocks", period)
             else "the model has no period to set the block length"
      return(off(block_length, why))
    }
  }
  # The app's permutationTest reads the statistic of a null observed fit and throws: no p.
  if (is.null(observed)) return(off(block_length))
  observed_stat <- .perm_statistic(observed, statistic)
  # permutationTest.js (review STAT-U3): a non-finite observed statistic is no test (every
  # comparison with NaN is false, so p would be the smallest possible).
  if (!isTRUE(is.finite(observed_stat))) return(off(block_length))
  count <- resolve_permutation_count(args, n)
  e <- .perm_rng(if (is.null(args$permutationSeed)) 12345 else args$permutationSeed)
  fixed_cosinor <- identical(model, "cosinor") && !identical(options$useFixedPeriod, FALSE)
  estimate <- fit_seconds * count
  noisy <- !fixed_cosinor && estimate > PERMUTATION_NOTE_SECONDS
  who <- if (nzchar(label)) paste0(" ", label) else ""
  if (noisy) .perm_note(sprintf(
    "permutation test%s: %d refits of the %s fit, about %.0f s. Set ANCIR_SKIP_PERMUTATIONS=1 to skip permutation tests.",
    who, as.integer(count), model, estimate))
  stats <- numeric(0)
  done <- 0
  last_note <- proc.time()[["elapsed"]]
  while (done < count) {
    rows <- .perm_rows(n, as.integer(min(.PERM_CHUNK, count - done)), e, scheme, block_length)
    if (fixed_cosinor) {
      stats <- c(stats, .fixed_cosinor_perm_stats(tt, yy, options, rows, statistic,
                                                  observed_stat))
    } else {
      for (r in seq_len(nrow(rows))) {
        yp <- yy[rows[r, ] + 1L]
        if (identical(yp, yy)) { stats <- c(stats, observed_stat); next }
        fr <- tryCatch(ff_fit_curve_model(tt, yp, model, options), error = function(e) NULL)
        # A null refit throws in the app's getStatistic: skipped.
        if (!is.null(fr)) stats <- c(stats, .perm_statistic(fr, statistic))
      }
    }
    done <- done + nrow(rows)
    if (noisy && (proc.time()[["elapsed"]] - last_note > 15 || done == count)) {
      last_note <- proc.time()[["elapsed"]]
      .perm_note(sprintf("permutation test%s: %d/%d", who, as.integer(done), as.integer(count)))
    }
  }
  # A non-finite permuted statistic is a failed refit, skipped (permutationTest.js, review
  # STAT-U3): kept, it counted in the denominator and never as extreme, biasing p down.
  stats <- stats[is.finite(stats)]
  k <- if (identical(statistic, "rmse")) sum(stats <= observed_stat)
       else sum(stats >= observed_stat)
  list(pValue = (k + 1) / (length(stats) + 1), observedStat = observed_stat,
       permutedStats = stats, statistic = statistic, scheme = scheme,
       blockLength = block_length, unavailable = NULL)
}

# utils/surrogates.js, matching the Python port.
.sur_gaussian <- function(rng) {
  u <- 0
  while (u == 0) u <- rng()
  v <- rng()
  sqrt(-2 * log(u)) * cos(2 * pi * v)
}
.sur_clean <- function(values) {
  vl <- as.list(values)
  ok <- vapply(vl, function(v) !is.null(v) && length(v) == 1 && !identical(v, "") &&
                 !(is.atomic(v) && is.na(v) && !is.nan(v)) && is.finite(.js_number(v)),
               logical(1))
  vapply(vl[ok], .js_number, numeric(1))
}
phase_randomise <- function(values, rng) {
  y <- .sur_clean(values); n <- length(y)
  if (n < 4) return(y)
  mu <- mean(y)
  X <- fft(y - mu)
  k <- 1
  while (2 * k < n) {
    phi <- 2 * pi * rng(); mag <- Mod(X[k + 1])
    X[k + 1] <- complex(modulus = mag, argument = phi)
    X[n - k + 1] <- Conj(X[k + 1])
    k <- k + 1
  }
  X[1] <- complex(real = Re(X[1]), imaginary = 0)
  if (n %% 2 == 0) X[n / 2 + 1] <- complex(real = Re(X[n / 2 + 1]), imaginary = 0)
  Re(fft(X, inverse = TRUE)) / n + mu
}
aaft_surrogate <- function(values, rng) {
  y <- .sur_clean(values); n <- length(y)
  if (n < 4) return(y)
  gs <- sort(vapply(seq_len(n), function(i) .sur_gaussian(rng), numeric(1)))
  g <- numeric(n); g[order(y, method = "radix")] <- gs
  r <- phase_randomise(g, rng)
  out <- numeric(n); out[order(r, method = "radix")] <- sort(y)
  out
}
block_bootstrap <- function(values, rng, block_length) {
  y <- .sur_clean(values); n <- length(y)
  if (n < 4) return(y)
  bl <- if (is.finite(block_length)) floor(block_length) else 0
  L <- max(1, min(n, if (bl == 0) 1 else bl))
  ms <- n - L
  out <- numeric(0)
  while (length(out) < n) {
    st <- floor(rng() * (ms + 1))
    out <- c(out, y[st + seq_len(min(L, n - length(out)))])
  }
  out
}
ar1_surrogate <- function(values, rng) {
  y <- .sur_clean(values); n <- length(y)
  if (n < 4) return(y)
  mu <- mean(y); dev <- y - mu
  num <- sum(dev[-1] * dev[-n]); den <- sum(dev * dev)
  alpha <- if (den > 0) max(-0.999, min(0.999, num / den)) else 0
  v <- den / n; isd <- sqrt(max(0, v * (1 - alpha^2)))
  prev <- sqrt(v) * .sur_gaussian(rng)
  out <- numeric(n)
  for (i in seq_len(n)) { prev <- alpha * prev + isd * .sur_gaussian(rng); out[i] <- prev + mu }
  out
}
shuffle_surrogate <- function(values, rng) {
  out <- .sur_clean(values)
  if (length(out) > 1) for (i in length(out):2) {
    j <- floor(rng() * i) + 1
    tmp <- out[i]; out[i] <- out[j]; out[j] <- tmp
  }
  out
}
make_surrogate <- function(values, method, rng, block_length = 24) {
  switch(method, phase = phase_randomise(values, rng), aaft = aaft_surrogate(values, rng),
         block = block_bootstrap(values, rng, block_length), ar1 = ar1_surrogate(values, rng),
         shuffle = shuffle_surrogate(values, rng),
         stop(sprintf('make_surrogate: unknown method "%s"', method)))
}
surrogate_test <- function(values, stat_fn, method = "block", n_surrogates = 999,
                           seed = 12345, block_length = 24) {
  y <- .sur_clean(values)
  fail <- function(r) list(pValue = NaN, observed = NaN, nSurrogates = 0, valid = FALSE,
                           reason = r)
  if (length(y) < 8) return(fail("need at least 8 finite samples"))
  if (!(method %in% c("phase", "aaft", "block", "ar1", "shuffle"))) return(fail("unknown method"))
  obs <- tryCatch(as.numeric(stat_fn(y)), error = function(e) NaN)
  if (!is.finite(obs)) return(fail("the statistic is not finite on the observed series"))
  rng <- seeded_rng(seed)
  st <- numeric(0)
  for (i in seq_len(n_surrogates)) {
    v <- tryCatch(as.numeric(stat_fn(make_surrogate(y, method, rng, block_length))),
                  error = function(e) NaN)
    if (is.finite(v)) st <- c(st, v)
  }
  if (!length(st)) return(fail("every surrogate failed"))
  ext <- sum(st >= obs - 1e-9 * pmax(abs(obs), abs(st)))
  list(pValue = (ext + 1) / (length(st) + 1), observed = obs, nSurrogates = length(st),
       valid = TRUE, reason = "")
}

# SurrogateTest.svelte couplingTest (the coupling question; Ebisuzaki 1997): phase or AAFT
# surrogates of y against y2 kept as it is, |Pearson r| at lag 0. Both series regridded;
# refused when y2 is missing, has other rows, or the grids differ.
.surrogate_coupling <- function(args, env, times, values, method, refuse) {
  if (!(method %in% c("phase", "aaft"))) return(refuse())
  y2_in <- args$y2IN
  if (is.list(y2_in)) y2_in <- if (length(y2_in)) y2_in[[1]] else -1
  if (is.null(y2_in) || y2_in == -1 || is.null(env$cols[[as.character(y2_in)]]))
    return(refuse())
  values2 <- col_data(env$cols[[as.character(y2_in)]], env$cols, env$raw_data)
  if (length(values2) != length(values) || length(values) != length(times)) return(refuse())
  g1 <- regrid_uniform(times, values)
  g2 <- regrid_uniform(times, values2)
  if (!g1$ok || !g2$ok || length(g1$y) != length(g2$y) || g1$t0 != g2$t0 || g1$dt != g2$dt)
    return(refuse())
  b <- as.numeric(g2$y); n <- length(b)
  bc <- b - mean(b); sbb <- sum(bc * bc)
  stat <- function(a) {
    if (length(a) != n) return(NaN)
    ac <- a - mean(a)
    den <- sqrt(sum(ac * ac) * sbb)
    if (den > 0) abs(sum(ac * bc) / den) else NaN
  }
  num_or <- function(v, d) { x <- if (is.null(v)) NaN else .js_number(v)
    if (is.finite(x) && x != 0) x else d }
  res <- surrogate_test(g1$y, stat, method, max(9, floor(num_or(args$nSurrogates, 199))),
                        num_or(args$seed, 12345))
  if (!isTRUE(res$valid)) return(refuse())
  set_col(env, env$cols, out_id(args, "pvalue"), res$pValue, type = "number")
  set_col(env, env$cols, out_id(args, "observed"), res$observed, type = "number")
  TRUE
}

# Port of SurrogateTest.svelte (matching the Python port): regrid first (refused when off a
# regular grid or gapped), block length round(hours / step), band-limited largest FFT bin,
# phase/AAFT refused, and the p-value from the reproduced seeded draws.
tp_surrogatetest <- function(args, env) {
  x_in <- if (is.null(args$xIN)) -1 else args$xIN
  y_in <- args$yIN
  if (is.list(y_in)) y_in <- if (length(y_in)) y_in[[1]] else -1
  if (is.null(y_in)) y_in <- -1
  if (x_in == -1 || y_in == -1) return(FALSE)
  if (is.null(env$cols[[as.character(x_in)]]) || is.null(env$cols[[as.character(y_in)]]))
    return(FALSE)
  times <- t_for_col(env$cols[[as.character(x_in)]], env$cols, env$raw_data)
  values <- col_data(env$cols[[as.character(y_in)]], env$cols, env$raw_data)
  if (length(times) < 8 || length(values) < 8) return(FALSE)
  refuse <- function() {
    set_col(env, env$cols, out_id(args, "pvalue"), NaN, type = "number")
    set_col(env, env$cols, out_id(args, "observed"), NaN, type = "number")
    FALSE
  }
  method <- if (is.null(args$method)) "block" else args$method
  if (identical(args$question, "coupling"))
    return(.surrogate_coupling(args, env, times, values, method, refuse))
  if (!(method %in% c("block", "ar1", "shuffle"))) return(refuse())
  g <- regrid_uniform(times, values)
  if (!g$ok) return(refuse())
  vals <- g$y; dt <- g$dt
  grid_t <- g$t0 + (seq_along(vals) - 1) * dt
  num_or <- function(v, d) { x <- if (is.null(v)) NaN else .js_number(v)
    if (is.finite(x) && x != 0) x else d }
  block <- max(1, .js_round(num_or(args$blockLengthHours, 24) / dt))
  pmin_ <- num_or(args$periodMin, 20); pmax_ <- num_or(args$periodMax, 28)
  stat <- function(y) {
    f <- compute_fft(grid_t, y)
    # Below Nyquist, as the FFT peak (fft.js, THE NYQUIST TERM).
    nf <- if (f$nyquistIndex >= 0) f$nyquistIndex else length(f$frequencies)
    per <- 1 / f$frequencies[seq_len(nf)]
    m <- f$magnitudes[seq_len(nf)][per >= pmin_ & per <= pmax_]
    if (length(m)) max(0, m) else 0
  }
  res <- surrogate_test(vals, stat, method,
                        max(9, floor(num_or(args$nSurrogates, 199))),
                        num_or(args$seed, 12345), block)
  set_col(env, env$cols, out_id(args, "pvalue"), res$pValue, type = "number")
  set_col(env, env$cols, out_id(args, "observed"), res$observed, type = "number")
  isTRUE(res$valid)
}

# ---------------------------------------------------------------------------
# Periodograms and autocorrelation
# ---------------------------------------------------------------------------

make_seq_array <- function(start, end, step) {
  if (step <= 0 || end < start) return(numeric(0))
  # The 1e-9 slack keeps the final point when (end - start) is an exact multiple of the step
  # and floating-point division lands just under it.
  n <- floor((end - start) / step + 1e-9) + 1
  start + (seq_len(n) - 1) * step
}

median_dt <- function(t) {
  t <- suppressWarnings(as.numeric(unlist(t, use.names = FALSE)))
  if (length(t) < 2) return(1)
  d <- diff(t)
  d <- d[d > 0]
  if (!length(d)) 1 else median(d)
}

next_pow2 <- function(n) if (n <= 1) 1 else 2^ceiling(log2(n))

# periodogram.js isFlatSeries (ROB-13): every usable value (house rule) EXACTLY equal, or
# fewer than two. Flat data has no rhythm: zero power and no peak.
is_flat_series <- function(values) {
  vl <- as.list(values)
  ok <- !vapply(vl, .js_invalid, logical(1))
  v <- vapply(vl[ok], .js_number, numeric(1))
  length(v) < 2 || all(v == v[1])
}

# periodogram.js samplingStep: the mean of the gaps within 10% of the median positive gap
# (rounding errors of stored times cancel in the sum); NaN with fewer than two distinct times.
sampling_step <- function(times) {
  x <- suppressWarnings(as.numeric(unlist(times, use.names = FALSE)))
  x <- sort(x[is.finite(x)])
  gaps <- diff(x)
  pos <- sort(gaps[gaps > 0])
  if (!length(pos)) return(NaN)
  m <- length(pos) %/% 2
  med <- if (length(pos) %% 2) pos[m + 1] else (pos[m] + pos[m + 1]) / 2
  near <- gaps[abs(gaps - med) <= 0.1 * med]
  if (!length(near)) return(med)
  total <- 0
  for (gp in near) total <- total + gp
  total / length(near)
}

# periodogram.js approxGcd: Euclid with a remainder within 1% of the divisor counted as zero.
.approx_gcd <- function(a, b) {
  hi <- max(a, b); lo <- min(a, b)
  fl <- 0.01 * lo
  i <- 0
  while (i < 64 && lo >= fl) {
    r <- hi %% lo
    if (r < 0.01 * lo || lo - r < 0.01 * lo) return(lo)
    hi <- lo; lo <- r
    i <- i + 1
  }
  NaN
}

# periodogram.js binOrigin. Regular data (>= 90% of samples within 5% of a step of
# min + k * dt, dt = mean of the gaps within 10% of the median gap): min - g / 2 with
# g = approx gcd(dt, bin_size), so no bin edge sits on a sample (rounded stored times on edges
# used to double some bins and empty others). Irregular data keeps the bin_size grid:
# floor(min / bin_size) * bin_size, one bin_size lower when that rounds above min.
bin_origin <- function(xs, bin_size) {
  x <- suppressWarnings(as.numeric(unlist(xs, use.names = FALSE)))
  x <- x[is.finite(x)]
  if (!length(x) || !is.finite(bin_size) || !(bin_size > 0)) return(0)
  mn <- min(x)
  grid_origin <- function() {
    o <- floor(mn / bin_size) * bin_size
    if (o > mn) o <- o - bin_size
    o
  }
  x <- sort(x)
  dt <- sampling_step(x)
  if (!is.finite(dt) || !(dt > 0)) return(grid_origin())
  g <- .approx_gcd(dt, bin_size)
  if (!is.finite(g) || !(g > 0)) return(grid_origin())
  k <- (x - mn) / dt
  if (sum(abs(k - floor(k + 0.5)) <= 0.05) < 0.9 * length(x)) return(grid_origin())
  mn - g / 2
}

.pgram_pairs <- function(t, y) {
  tl <- as.list(t); yl <- as.list(y)
  n <- min(length(tl), length(yl))
  ok <- vapply(seq_len(n), function(i) !.js_invalid(tl[[i]]) && !.js_invalid(yl[[i]]),
               logical(1))
  list(t = vapply(tl[seq_len(n)][ok], .js_number, numeric(1)),
       y = vapply(yl[seq_len(n)][ok], .js_number, numeric(1)))
}

# Lomb-Scargle: the classical form with the tau time-offset that makes the sine and cosine
# terms orthogonal on UNEVENLY sampled data. Valid pairs only; flat data is 0 everywhere.
lomb_scargle <- function(t, y, periods) {
  if (length(t) < 2 || length(y) < 2 || length(t) != length(y))
    return(rep(NA_real_, length(periods)))
  pr <- .pgram_pairs(t, y); t <- pr$t; y <- pr$y
  if (!length(t) || is_flat_series(y)) return(rep(0, length(periods)))
  y <- y - mean(y)
  # SAMPLE variance (n-1), matching periodogram.js.
  vary <- var(y)
  if (!is.finite(vary) || vary == 0) vary <- 1
  vapply(periods, function(P) {
    w <- 2 * pi / P
    # tan(2 w tau) = sum(sin(2 w t)) / sum(cos(2 w t)) (Lomb 1976; Scargle 1982).
    two_w <- 2 * w
    tau <- if (w != 0) atan2(sum(sin(two_w * t)), sum(cos(two_w * t))) / two_w else 0
    cwt <- cos(w * (t - tau)); swt <- sin(w * (t - tau))
    den1 <- sum(cwt^2); den2 <- sum(swt^2)
    # periodogram.js: each term on its own guard; a basis that is constant over the samples
    # (spread about its mean at most LS_DEGENERATE_BASIS of n; a period equal to the sampling
    # interval) is left out, the other term still counts.
    n <- length(t)
    min_spread <- LS_DEGENERATE_BASIS * n
    c_var <- den1 - sum(cwt)^2 / n > min_spread
    s_var <- den2 - sum(swt)^2 / n > min_spread
    p <- ((if (c_var && den1 > 0) sum(y * cwt)^2 / den1 else 0) +
          (if (s_var && den2 > 0) sum(y * swt)^2 / den2 else 0)) / (2 * vary)
    if (is.finite(p)) p else 0
  }, numeric(1))
}

# periodogram.js LS_DEGENERATE_BASIS: a basis whose spread about its mean is at most this
# fraction of n is constant up to rounding.
LS_DEGENERATE_BASIS <- 1e-12

# Folding chi-squared (Sokolove-Bushell 1978), the periodogram.js pipeline step for step
# (matching the Python port): valid pairs, bin at dt from bin_origin, fold the BIN MEANS at
# colNum = round(P / dt) columns (bin i in column i %% colNum), occupancy-weighted over
# non-empty columns: Qp = N_eff sum_h K_h (M_h - M)^2 / sum_i (x_i - M)^2, df = occupied
# columns - 1. Flat data: Qp 0 with its real df. Per-fold p is the UPPER tail
# (pchisq lower.tail = FALSE, SPEC-14); threshold the Sidak-corrected upper quantile.
chi_squared_pgram <- function(t, y, periods, dt, alpha = 0.05) {
  pr <- .pgram_pairs(t, y)
  flat <- is_flat_series(pr$y)
  data <- as.numeric(bin_data(pr$t, pr$y, dt, bin_origin(pr$t, dt))$y_out)
  np <- length(periods)
  if (!length(data)) return(list(powers = rep(NA_real_, np), dfs = rep(NA_real_, np),
                                 threshold = rep(NA_real_, np), pvalue = rep(NA_real_, np)))
  ok <- !is.na(data)
  avg <- mean(data[ok])
  denom <- sum((data[ok] - avg)^2)
  powers <- rep(NA_real_, np); dfs <- rep(NA_real_, np); pv <- rep(NA_real_, np)
  for (k in seq_len(np)) {
    cn <- js_round(periods[k] / dt)
    if (!is.finite(cn) || cn < 1 || cn > length(data)) next
    col <- (seq_along(data) - 1) %% cn + 1
    sums <- numeric(cn); counts <- numeric(cn)
    for (i in which(ok)) { sums[col[i]] <- sums[col[i]] + data[i]; counts[col[i]] <- counts[col[i]] + 1 }
    occ <- counts > 0
    df <- sum(occ) - 1
    if (df < 1) next
    qp <- if (flat) 0 else
      sum(counts[occ] * (sums[occ] / counts[occ] - avg)^2) * sum(counts[occ]) / denom
    if (!is.finite(qp)) next
    powers[k] <- qp; dfs[k] <- df
    pv[k] <- pchisq(qp, df, lower.tail = FALSE)
  }
  m <- sum(!is.na(dfs) & dfs >= 1)
  corrected <- if (m > 0) (1 - alpha)^(1 / m) else NA_real_
  # An alpha outside [0, 1] puts the level outside [0, 1]: NaN, as in the app, without a
  # "NaNs produced" warning from qchisq for every period (the node already says it, 2026-12-07).
  if (!is.finite(corrected) || corrected < 0 || corrected > 1) corrected <- NaN
  thresholds <- vapply(dfs, function(df) {
    if (!is.na(df) && df >= 1) {
      if (is.nan(corrected)) NaN else qchisq(corrected, df)
    } else NA_real_
  }, numeric(1))
  list(powers = powers, dfs = dfs, threshold = thresholds, pvalue = pv)
}

# Port of periodogram.js enrightAmplitude: Enright's (1965) A_p for one fold of nb bins.
# The binned series is folded into a Buys-Ballot table of nb columns; each column mean uses
# only its occupied bins (an empty bin is missing, never 0), empty columns are left out, and
# A_p = sqrt(mean over occupied columns of (M_h - Mbar)^2) with Mbar the plain mean of the
# column means (Legendre & Legendre, Numerical Ecology, 1998, eq. 12.12-12.13). NA when the fold
# is longer than the binned record or fewer than two columns are occupied.
enright_amplitude <- function(data, nb, cols = NULL) {
  n <- length(data)
  if (!is.finite(nb) || nb < 1 || nb > n) return(NA_real_)
  ok <- !is.na(data)
  # `cols` (optional, fold_columns): each bin's 0-based column; else bin i in i %% nb.
  cols <- (if (is.null(cols)) (seq_len(n) - 1) %% nb else cols)[ok]
  sums <- vapply(split(data[ok], factor(cols, levels = 0:(nb - 1))),
                                 sum, numeric(1))
  counts <- tabulate(cols + 1, nbins = nb)
  occ <- counts > 0
  if (sum(occ) < 2) return(NA_real_)
  means <- sums[occ] / counts[occ]
  sqrt(sum((means - mean(means))^2) / length(means))
}

# Port of periodogram.js foldColumns: list(n_cols, cols) of one trial period's fold, or NULL
# when it has no columns or more columns than bins. phase_step NULL: the integer fold
# (cols NULL, bin i in column i %% n_cols). A number: the phase fold of a series binned at
# that step, round(P / phase_step) columns each P / n_cols wide, bin i (centred at
# (i + 0.5) * phase_step) in the column of its phase x - floor(x / P) * P (the same IEEE
# operations as periodogram.js), clamped to [0, n_cols - 1].
fold_columns <- function(n_data, period, bin_size, phase_step = NULL) {
  step <- if (is.null(phase_step)) bin_size else phase_step
  n_cols <- js_round(period / step)
  if (!is.finite(n_cols) || n_cols < 1 || n_cols > n_data) return(NULL)
  if (is.null(phase_step)) return(list(n_cols = n_cols, cols = NULL))
  width <- period / n_cols
  x <- ((seq_len(n_data) - 1) + 0.5) * phase_step
  phase <- x - floor(x / period) * period
  cols <- pmax(0, pmin(n_cols - 1, floor(phase / width)))
  list(n_cols = n_cols, cols = cols)
}

# periodogram.js FINE_BIN_TOL: a bin more than this fraction below the sampling step is
# finer than the data.
FINE_BIN_TOL <- 0.01

# Port of periodogram.js calculateEnrightPower (Enright 1965) on binnedSeries: valid pairs,
# bin at dt from bin_origin, then Enright's A_p (enright_amplitude) at each fold of
# nb = round(P / dt) bins. A dt finer than the sampling step (by more than FINE_BIN_TOL):
# bin at the sampling step instead and phase-fold each trial period (fold_columns), so no
# fold column is empty. Flat data: 0 at every fold that has a statistic.
enright_pgram <- function(t, y, periods, dt) {
  if (length(t) < 2 || length(y) < 2) return(rep(NA_real_, length(periods)))
  pr <- .pgram_pairs(t, y)
  flat <- is_flat_series(pr$y)
  step <- sampling_step(pr$t)
  fine <- dt > 0 && is.finite(step) && step > 0 && dt < step * (1 - FINE_BIN_TOL)
  bin_at <- if (fine) step else dt
  phase_step <- if (fine) step else NULL
  data <- as.numeric(bin_data(pr$t, pr$y, bin_at, bin_origin(pr$t, bin_at))$y_out)
  if (!length(data)) return(rep(NA_real_, length(periods)))
  vapply(periods, function(P) {
    fold <- fold_columns(length(data), P, dt, phase_step)
    ap <- if (is.null(fold)) NA_real_ else enright_amplitude(data, fold$n_cols, fold$cols)
    if (is.na(ap)) NA_real_ else if (flat) 0 else ap
  }, numeric(1))
}

# Distinct fold periods for the binned methods, matching periodogram.js foldGrid.
# Chi-squared and Enright depend on a trial period only through nbins = round(P / dt),
# so trial periods within one bin width are the same test; reporting them separately
# tied their power and argmax took the first (a -dt/2 bias on the peak). Each distinct
# fold is returned once, at the period it actually tests (nbins * dt); folds that round
# outside [p_min, p_max] are dropped. The grid ascends, so equal folds are adjacent.
# SKIPPED FOLDS (periodogram.js foldGrid): with the record's span, a gap between two tested
# folds wider in frequency than 1 / (LS_OVERSAMPLING * span) is filled with every fold between
# them, unless that takes the grid past max(length, min(LS_MAX_GRID, LS_MAX_WORK / n_obs))
# folds (guard.search-grids, 2026-12-03).
# periodogram.js chiSquaredBinSize: the bin Chi-squared folds at, the sampling step when dt is
# finer than it (by more than FINE_BIN_TOL). A fold of fine bins that is not a whole number of
# samples tests a different, longer period than its label.
chi_squared_bin <- function(tt, dt) {
  step <- sampling_step(tt)
  if (dt > 0 && is.finite(step) && step > 0 && dt < step * (1 - FINE_BIN_TOL)) step else dt
}

fold_grid <- function(periods, dt, p_min, p_max, span = 0, n_obs = 0) {
  if (!is.finite(dt) || dt <= 0) return(numeric(0))
  eps <- 1e-9 * max(1, abs(p_min), abs(p_max))
  n <- js_round(periods / dt)
  n <- n[n >= 1]
  n <- n[c(TRUE, diff(n) != 0)[seq_along(n)]]
  # periodogram.js foldGrid: rounded (237 * 0.1 is 23.700000000000003).
  dec <- grid_decimals(dt)
  fold <- round_grid(n * dt, dec)
  keep <- fold >= p_min - eps & fold <= p_max + eps
  n <- n[keep]
  fold <- fold[keep]
  if (!is.finite(span) || span <= 0 || length(n) < 2) return(fold)
  df <- 1 / (LS_OVERSAMPLING * span)
  a <- n[-length(n)]
  b <- n[-1]
  wide <- (b - a > 1) & (1 / (a * dt) - 1 / (b * dt) > df)
  extra <- sum((b - a - 1)[wide])
  budget <- if (n_obs > 0) floor(LS_MAX_WORK / n_obs) else LS_MAX_GRID
  if (extra == 0 || length(n) + extra > max(length(n), min(LS_MAX_GRID, budget))) return(fold)
  filled <- n[1]
  for (i in seq_along(a)) {
    if (wide[i]) filled <- c(filled, seq(a[i] + 1, b[i] - 1))
    filled <- c(filled, b[i])
  }
  round_grid(filled * dt, dec)
}

# periodogram.js gridDecimals: the largest, over the values, of the fewest decimals (0 to
# 12) that reproduce each value exactly; NULL when some value has no such form (1 / 6).
grid_decimals <- function(...) {
  most <- 0
  for (v in c(...)) {
    if (!is.finite(v)) return(NULL)
    d <- 0
    while (d <= 12 && as.numeric(sprintf(paste0("%.", d, "f"), v)) != v) d <- d + 1
    if (d > 12) return(NULL)
    most <- max(most, d)
  }
  most
}

# periodogram.js roundGridValue: grid values rounded to `decimals` places (NULL: as is).
round_grid <- function(v, decimals) {
  if (is.null(decimals) || !length(v)) return(v)
  ok <- is.finite(v)
  v[ok] <- as.numeric(sprintf(paste0("%.", decimals, "f"), v[ok]))
  v
}

# periodogram.js LS_OVERSAMPLING and LS_MAX_GRID.
LS_OVERSAMPLING <- 5
LS_MAX_GRID <- 20000
LS_MAX_WORK <- 2e7

# Port of periodogram.js lombScargleGrid: the requested periods plus, between neighbours
# further apart in frequency than 1 / (LS_OVERSAMPLING * span), periods evenly spaced in
# frequency (VanderPlas 2018), none below nyquist_period (twice the sampling interval: aliases
# there). Capped at max(length(periods), min(LS_MAX_GRID, LS_MAX_WORK / n_obs)) points. Returns
# list(periods, oversampling).
ls_grid <- function(periods, span, nyquist_period = 0, n_obs = 0) {
  np <- length(periods)
  if (!is.finite(span) || span <= 0 || np < 2) return(list(periods = periods, oversampling = NaN))
  floor_p <- if (is.finite(nyquist_period) && nyquist_period > 0) nyquist_period else 0
  a <- periods[-np]; b <- periods[-1]
  g <- ifelse(a > 0 & a >= floor_p & b > 0, 1 / a - 1 / b, 0)
  count <- function(df) 1 + sum(ifelse(g > df, ceiling(g / df), 1))
  budget <- if (n_obs > 0) floor(LS_MAX_WORK / n_obs) else LS_MAX_GRID
  cap <- max(np, min(LS_MAX_GRID, budget))
  df <- 1 / (LS_OVERSAMPLING * span)
  n <- count(df); k <- 0
  while (n > cap && k < 50) { df <- df * (n / cap) * 1.01; n <- count(df); k <- k + 1 }
  # Still over (a budget of no more than the requested periods): add nothing.
  if (n > cap) df <- max(df, g)
  out <- vector("list", np)
  out[[1]] <- periods[1]
  for (i in seq_len(np - 1)) {
    piece <- numeric(0)
    if (g[i] > df) {
      parts <- ceiling(g[i] / df)
      f0 <- 1 / periods[i]
      j <- seq_len(parts - 1)
      piece <- 1 / (f0 - (j * g[i]) / parts)
    }
    out[[i + 1]] <- c(piece, periods[i + 1])
  }
  list(periods = unlist(out), oversampling = 1 / (df * span))
}

run_periodogram_calculation <- function(params) {
  t <- params$t
  y <- params$y
  method <- if (is.null(params$method)) "Lomb-Scargle" else params$method
  p_min <- as.numeric(if (is.null(params$minPeriod)) 1 else params$minPeriod)
  p_max <- as.numeric(if (is.null(params$maxPeriod)) 48 else params$maxPeriod)
  step <- as.numeric(if (is.null(params$stepSize)) 0.1 else params$stepSize)
  # periodogram.js: the requested grid rounded to the decimals of periodMin and the step.
  periods <- round_grid(make_seq_array(p_min, p_max, step), grid_decimals(p_min, step))
  dt <- if (!is.null(params$dt) && is.finite(params$dt) && params$dt > 0) params$dt
        else median_dt(t)
  if (identical(method, "Chi-squared")) dt <- chi_squared_bin(as.numeric(.pgram_pairs(t, y)$t), dt)
  if (!identical(method, "Lomb-Scargle")) {
    tt_f <- as.numeric(.pgram_pairs(t, y)$t)
    periods <- fold_grid(periods, dt, p_min, p_max,
                         if (length(tt_f)) max(tt_f) - min(tt_f) else NaN, length(tt_f))
  }
  res <- if (identical(method, "Lomb-Scargle")) {
    # nObs and the population variance of the sample times, for the peak's family-wise p
    # (.ls_familywise_p), as periodogram.js returns them.
    pr <- .pgram_pairs(t, y); tt <- as.numeric(pr$t)
    # periodogram.js lombScargleGrid: refined where the step cannot resolve a peak.
    ls_nyquist <- 2 * sampling_step(tt)
    grid <- ls_grid(periods, if (length(tt)) max(tt) - min(tt) else NaN,
                    ls_nyquist, length(tt))
    periods <- grid$periods
    out <- list(x = periods, y = lomb_scargle(t, y, periods), threshold = NULL,
                nObs = length(tt), timeVar = if (length(tt)) mean((tt - mean(tt))^2) else NaN,
                lsOversampling = grid$oversampling)
    # Background "red" (periodogram.js): the AR(1) persistence and the expected power.
    if (identical(params$background, "red") && !is_flat_series(y)) {
      out$ar1 <- ls_ar1_persistence(tt, as.numeric(pr$y))
      # Not below the Nyquist period (aliases: lombScargleSignificance.js header).
      out$redNoise <- ls_red_noise_expected(tt, 1 / periods, out$ar1, ls_nyquist)
      out$redNoiseFromPeriod <- ls_nyquist
    }
    out
  } else if (identical(method, "Chi-squared")) {
    alpha <- as.numeric(if (!is.null(params$alpha)) params$alpha
                        else if (!is.null(params$chiSquaredAlpha)) params$chiSquaredAlpha
                        else 0.05)
    r <- chi_squared_pgram(t, y, periods, dt, alpha)
    list(x = periods, y = r$powers, threshold = r$threshold, df = r$dfs, pvalue = r$pvalue)
  } else {
    list(x = periods, y = enright_pgram(t, y, periods, dt), threshold = NULL)
  }
  # periodogram.js drops the periods whose power is NaN.
  keep <- !is.na(res$y) & !is.na(res$x)
  for (k in c("x", "y", "threshold", "df", "pvalue", "redNoise")) if (!is.null(res[[k]])) res[[k]] <- res[[k]][keep]
  res
}

# Two lags whose correlation differs by less than this are a TIE, not a ranking: a
# perfectly periodic series lands on its repeat value to within a few ulps, so a raw
# `>` lets floating-point noise decide which repeat is reported.
ACF_PEAK_TIE <- 1e-12

# The peak of an autocorrelogram: the DOMINANT PERIOD of the series.
#
# Deliberately NOT the cross-correlogram's convention (largest |r|, see
# cross_correlation). Lag 0 is exactly 1 by definition, so a sign-blind maximum always
# answers 0; a rhythm is anti-correlated with itself at half a period, so the largest
# |r| away from 0 is typically r = -1 at P/2, the same rhythm in antiphase rather than
# a second finding; and a rhythm repeats at every MULTIPLE of its period, with this
# estimator normalising each lag by its own overlap count, so the long lags are
# computed from fewer pairs and drift ABOVE the fundamental (values over 1 are routine
# at lag 3P). A plain maximum over non-zero lags therefore reports 2P, 3P or the last
# lag in the window.
#
# So (findAutocorrelationPeak's steps): drop lag 0 and non-finite values (an empty lag slot is
# skipped); find where the correlogram first goes negative. After that dip every contiguous
# run of non-negative correlations is a candidate lobe, whose peak is its largest correlation,
# ties within 1e-12 going to the smaller lag. With `bound` (the upper band at each lag, or one
# number) THE lobe is the first run whose peak lies above the band at its lag: a run inside
# the band (noise recrossing zero, a second harmonic touching zero at half the period) is
# passed over, and with no run above the band there is no peak. Without `bound` the first run
# is the lobe. If it dips and never comes back up (a trend) there is no peak. If it never
# dips, the lobe is everything after the first minimum (where the correlogram stops falling);
# one that only decays has none and so no peak, and with `bound` the peak must lie above the
# band and stand above that minimum by more than the band. The peak must be a genuine local
# maximum (some later lag falls below it). compute_autocorrelation passes
# autocorrelation_peak_bound, the family-wise white-noise band. Before 2026-12-07 a missing
# lobe fell back to the largest non-zero-lag correlation; until 2026-12-13 the lobe was the
# first non-negative run whatever its size, against a flat 1.96 / sqrt(N). This is the
# standard reading of a circadian autocorrelogram (Levine et al. 2002, BMC Neuroscience 3:1).
# Mirrors findAutocorrelationPeak in utils/correlogram.js.
# `prior`: the correlations at the positive lags before the first of `lags`
# (compute_autocorrelation's priorCorrelations under a min lag). The rise condition of the
# never-dips branch is measured from the lowest correlation at ANY earlier lag, these
# included; when they already went negative the window is read as runs, except that a run
# falling from the window's first lag with a higher correlation just before the window (the
# far side of a lobe that peaked before it) is passed over. As findAutocorrelationPeak.
find_autocorrelation_peak <- function(lags, correlations, bound = NULL, prior = NULL) {
  none <- list(lag = NA_real_, correlation = NA_real_)
  len <- min(length(lags), length(correlations))
  cand <- if (len < 1) integer(0)
          else Filter(function(i) lags[i] > 0 && is.finite(correlations[i]), seq_len(len))
  m <- length(cand)
  if (!m) return(none)
  r <- correlations[cand]
  bound_at <- function(k) {
    if (length(bound) == 1 && length(lags) != 1) bound else bound[cand[k]]
  }
  # A genuine local maximum: the correlogram comes down again after it.
  falls_after <- function(k) k < m && any(r[(k + 1):m] < r[k] - ACF_PEAK_TIE)
  found <- function(k) list(lag = lags[cand[k]], correlation = r[k])

  pv <- suppressWarnings(as.numeric(unlist(prior, use.names = FALSE)))
  pv <- pv[is.finite(pv)]
  prior_min <- if (length(pv)) min(pv) else Inf
  prior_last <- if (length(pv)) pv[length(pv)] else NA_real_

  k <- 1
  if (!(prior_min < 0)) while (k <= m && !(r[k] < 0)) k <- k + 1
  if (k > m) {
    # Never dips: the first minimum, where the correlogram stops falling.
    low <- 1
    while (low + 1 <= m && r[low + 1] <= r[low] + ACF_PEAK_TIE) low <- low + 1
    if (low >= m) return(none)
    best <- low + 1
    if (low + 2 <= m) for (j in (low + 2):m) if (r[j] > r[best] + ACF_PEAK_TIE) best <- j
    if (!falls_after(best)) return(none)
    if (!is.null(bound)) {
      b <- bound_at(best)
      lowest <- min(prior_min, r[seq_len(best - 1)])
      if (!isTRUE(r[best] > b) || !isTRUE(r[best] - lowest > b)) return(none)
    }
    return(found(best))
  }
  # The runs of non-negative r after the first dip, in order.
  while (k <= m) {
    if (r[k] < 0) { k <- k + 1; next }
    best <- k
    end <- k
    while (end <= m && r[end] >= 0) {
      if (r[end] > r[best] + ACF_PEAK_TIE) best <- end
      end <- end + 1
    }
    # The falling flank of a lobe that peaked before the window: not a peak.
    if (best == 1 && isTRUE(prior_last > r[1] + ACF_PEAK_TIE)) { k <- end; next }
    if (is.null(bound) || isTRUE(r[best] > bound_at(best))) {
      return(if (falls_after(best)) found(best) else none)
    }
    k <- end
  }
  none
}

# correlogram.js ACF_PEAK_BAND, acfPeakZ and autocorrelationPeakBound: the band an
# autocorrelation peak must clear, a family-wise, one-sided white-noise band at each lag:
# z_fw / sqrt(c_k) for the 'pairs' normalisation and z_fw * sqrt(c_k) / N for 'biased' (the
# same test), with c_k the pairs behind the lag, N the valid samples, and z_fw the upper
# normal quantile of the per-lag tail 1 - level^(1/m) (Sidak over m, the positive lags that
# have an estimate). NaN at a lag with no pairs. Not Bartlett's, whose null at lag k lets a
# strong rhythm's own first period widen the band at its period.
ACF_PEAK_LEVEL <- 0.95
acf_peak_z <- function(m, level = ACF_PEAK_LEVEL) {
  if (!isTRUE(m >= 1)) return(NaN)
  qnorm(-expm1(log(level) / m), lower.tail = FALSE)
}
autocorrelation_peak_bound <- function(acf) {
  n <- if (is.null(acf$n)) 0 else acf$n
  len <- length(acf$lags)
  if (!len) return(numeric(0))
  corrs <- acf$correlations
  m <- sum(acf$lags > 0 & is.finite(corrs[seq_len(len)]), na.rm = TRUE)
  z <- acf_peak_z(m)
  biased <- identical(acf$normalization, "biased")
  vapply(seq_len(len), function(i) {
    c_k <- if (i <= length(acf$counts)) acf$counts[i] else 0
    if (!isTRUE(c_k > 0) || !isTRUE(n > 0)) return(NaN)
    if (biased) z * sqrt(c_k) / n else z / sqrt(c_k)
  }, numeric(1))
}

# correlogram.js fmtLag and noAutocorrelationPeakNotice: what the app says when a correlogram
# has no genuine peak.
.fmt_lag <- function(h) if (abs(h) >= 10) sprintf("%.0f", js_round(h)) else .js_num_str(signif(h, 3))
no_autocorrelation_peak_notice <- function(lags) {
  pos <- lags[is.finite(lags) & lags > 0]
  rng <- if (length(pos)) sprintf(" (%s to %s h)", .fmt_lag(min(pos)), .fmt_lag(max(pos)))
         else ""
  paste0("No autocorrelation peak found: no rhythm detected in the searched lag range", rng, ".")
}

# The app's median spacing (utils/correlogram.js): the diffs sorted ascending and the element
# at floor(len / 2), i.e. the UPPER median for an even count, not the mean of the middle two
# (R's median). Every diff counts, including zero and negative ones.
js_upper_median <- function(d) sort(d)[length(d) %/% 2 + 1]

# Port of utils/correlogram.js computeAutocorrelation. `bin_size` NULL estimates the lag step
# as the upper median of the successive spacings of the valid times (in their given order);
# a non-finite or non-positive step, or times and values of different lengths, give no lags,
# as in the app. The uneven path is the slotted estimator (Edelson and Krolik 1988; Rehfeld
# et al. 2011, Nonlin. Processes Geophys. 18:389, Eqs. 10-11), with the app's rules: lag 0 is
# exactly 1 on both paths; slots are half-open, lag k takes (k - 1/2) dt <= d < (k + 1/2) dt,
# so a pair on a boundary counts once (in the upper lag); distinct pairs closer than half a
# step are not used at any lag; the default lag window is half the recording span in hours.
# normalization (correlogram.js ACF_NORMALIZATIONS): "pairs" (default) divides each lag's sum
# by its pair count, "biased" by N (the standard sample ACF, as acf() reports). With no bin
# size the median step is refined to sampling_step when they agree within 1%.
# Port of correlogram.js rhythmicityIndex: Dowse's RI, the largest r of the THIRD run of r > 0
# counting the run at lag 0 as the first (a non-finite r ends a run; ties to the smaller lag).
# NULL when the correlogram does not start at lag 0 or has no third run.
rhythmicity_index <- function(lags, corrs) {
  n <- min(length(lags), length(corrs))
  if (!n || !isTRUE(lags[1] == 0)) return(NULL)
  pos <- function(v) is.finite(v) && v > 0
  runs <- 0; i <- 1
  while (i <= n) {
    if (!pos(corrs[i])) { i <- i + 1; next }
    best <- i; j <- i
    while (j <= n && pos(corrs[j])) {
      if (corrs[j] > corrs[best]) best <- j
      j <- j + 1
    }
    runs <- runs + 1
    if (runs == 3) return(list(ri = corrs[best], lag = lags[best]))
    i <- j
  }
  NULL
}

# utils/correlogram.js ACF_MAX_LAGS_PER_SAMPLE: at most this many lags per valid sample (the
# reasons for the number are with the constant in the app). The lag count is (max lag or span)
# over the typical step and nothing else bounds it on uneven data, so one time far from the
# rest (a mistyped year in one row) asked for tens of millions of lags, and an overflowing
# span for infinitely many. When the cap is reached the lags stop at the furthest pair of
# samples inside it, and the result's `warnings` says so.
ACF_MAX_LAGS_PER_SAMPLE <- 1000

# utils/correlogram.js ACF_WARNINGS: what compute_autocorrelation says (its `warnings`, present
# only when there is one) when it could not use the times as given. The app's sentences.
ACF_WARNINGS <- list(
  lagsLimited = paste0("One or more times are far from the rest, so the lags were limited. ",
                       "Check the time column for a mistyped value."),
  sorted = "The times were not in order, so the rows were sorted by time first.",
  nonFinite = "Rows whose time is not a finite number were left out."
)

# As in the app (2026-12-21): rows whose time is not finite are left out, rows out of time
# order are sorted by time first (stably, each value kept with its time), and the lag count is
# capped at ACF_MAX_LAGS_PER_SAMPLE per sample; each is said in `warnings` (ACF_WARNINGS). The
# time-pair path visits each pair of samples once and adds its product to the pair's slot, so
# its work does not grow with the number of lags.
compute_autocorrelation <- function(times, values, bin_size = NULL,
                                    max_lag = NULL, min_lag = 0, normalization = "pairs") {
  biased <- identical(normalization, "biased")
  warn <- character(0)
  said <- function(result) { if (length(warn)) result$warnings <- warn; result }
  empty <- function(dt) said(list(lags = numeric(0), correlations = numeric(0),
                                  counts = numeric(0), n = 0, dt = dt, peakLag = NA_real_,
                                  peakCorrelation = NA_real_, rhythmicityIndex = NA_real_,
                                  rhythmicityIndexLag = NA_real_))
  t <- suppressWarnings(as.numeric(unlist(times, use.names = FALSE)))
  y <- suppressWarnings(as.numeric(unlist(values, use.names = FALSE)))
  if (length(t) < 2 || length(y) < 2 || length(t) != length(y)) return(empty(1))
  ok <- !is.na(t) & !is.na(y)
  t <- t[ok]; y <- y[ok]
  if (length(y) < 2) return(empty(1))
  # Finite times in non-decreasing order, as the app makes them (correlogram.js): an infinite
  # time is left out, rows out of order are sorted (order() keeps ties in their original
  # order). Times already finite and in order are not touched.
  if (any(!is.finite(t))) {
    warn <- c(warn, ACF_WARNINGS$nonFinite)
    keep <- is.finite(t); t <- t[keep]; y <- y[keep]
  }
  if (length(t) > 1 && any(diff(t) < 0)) {
    warn <- c(warn, ACF_WARNINGS$sorted)
    o <- order(t); t <- t[o]; y <- y[o]
  }
  n <- length(y)
  if (n < 2) return(empty(1))
  diffs <- diff(t)
  dt <- if (!is.null(bin_size)) as.numeric(bin_size) else js_upper_median(diffs)
  if (is.null(bin_size)) {
    st <- sampling_step(t)
    if (is.finite(st) && st > 0 && is.finite(dt) && abs(st - dt) <= 0.1 * dt) dt <- st
  }
  if (!is.finite(dt) || dt <= 0) return(empty(1))
  timespan <- t[length(t)] - t[1]
  # `maxLag ? maxLag : span / 2`: JS truthiness, so 0, null and NaN mean "auto".
  # The lag window is set by TIME, not by the sample count (correlogram.js rule 5): the
  # default is half the recording span in hours, since the spacing may be uneven (Chatfield,
  # The Analysis of Time Series: lags up to about N/4 to N/2). A user max lag wins, up to the
  # span; on the index-shift path also below n shifts.
  max_lag_t <- if (!is.null(max_lag) && !is.na(max_lag) && max_lag != 0) as.numeric(max_lag)
               else timespan / 2
  min_lag_t <- if (!is.null(min_lag) && is.finite(min_lag) && min_lag > 0) as.numeric(min_lag)
               else 0
  if (min_lag_t >= max_lag_t) return(empty(dt))
  # Snapped by 5% of a step, as correlogram.js (dt is measured from rounded times).
  n_lags <- min(floor(max_lag_t / dt + 0.05), floor(timespan / dt + 0.05))
  start_idx <- ceiling(min_lag_t / dt - 0.05)
  ymean <- mean(y)
  yvar <- sum((y - ymean)^2) / n
  if (yvar == 0) return(empty(dt))
  med <- js_upper_median(diffs)
  # "Uniform enough" within 10% of the median spacing takes the fast index-shift path; the
  # uneven path is O(n^2) and pairs samples by TIME difference instead, so a gappy record
  # still gets the right lags rather than lags that silently mean "index offset".
  # (isTRUE: an infinite median, from a span that overflows under a given bin size, compares NA.)
  is_uniform <- isTRUE(max(abs(diffs - med)) < med * 0.1)
  # A shift of n samples or more has no pairs.
  if (is_uniform) n_lags <- min(n_lags, n - 1)
  lags <- c(); corrs <- c(); counts <- c()
  ydem <- y - ymean
  # The app's `for (lag = start; lag <= nLags; lag++)` runs zero times when start > nLags
  # (a minLag beyond the lag window); seq(start, nLags) would count DOWN instead.
  # The positive lags below a min lag are computed too, for the peak rule only (`prior`).
  first_idx <- if (start_idx > 1) 1 else start_idx
  # The lag k with (k - 1/2) dt <= d < (k + 1/2) dt, by the app's two comparisons (the slots
  # are half-open and tile the separations, so there is exactly one).
  slot_of <- function(d) {
    k <- floor(d / dt + 0.5)
    while (d >= (k + 0.5) * dt) k <- k + 1
    while (d < (k - 0.5) * dt) k <- k - 1
    k
  }
  # The hard cap on the lag count (ACF_MAX_LAGS_PER_SAMPLE; an infinite count too). The
  # index-shift path never has more than n - 1 lags. When the cap is reached the lags stop at
  # the furthest pair of samples inside it: for each j, the earliest i still within the cap
  # (the times are in order).
  max_lags <- ACF_MAX_LAGS_PER_SAMPLE * n
  if (!is_uniform && !isTRUE(n_lags <= max_lags)) {
    warn <- c(warn, ACF_WARNINGS$lagsLimited)
    cap_hi <- (max_lags + 0.5) * dt
    furthest <- 0; i <- 1
    for (j in seq_len(n)[-1]) {
      while (i < j && !(t[j] - t[i] < cap_hi)) i <- i + 1
      if (i < j && t[j] - t[i] > furthest) furthest <- t[j] - t[i]
    }
    n_lags <- slot_of(furthest)
  }
  lag_idx <- if (start_idx <= n_lags) first_idx:n_lags else integer(0)
  prior <- c()
  if (is_uniform) {
    for (lag in lag_idx) {
      if (lag >= n) break
      # Lag 0 is 1 by definition, not sum / (n * var) with its rounding.
      if (lag == 0) { corrs <- c(corrs, 1); lags <- c(lags, 0); counts <- c(counts, n); next }
      a <- ydem[seq_len(n - lag)]; b <- ydem[(lag + 1):n]
      # A lag with no pairs is missing (NaN), not r = 0 (correlogram.js rule 4).
      c_lag <- if (length(a) > 0) sum(a * b) / ((if (biased) n else length(a)) * yvar) else NaN
      if (lag < start_idx) { prior <- c(prior, c_lag); next }
      counts <- c(counts, length(a))
      corrs <- c(corrs, c_lag)
      lags <- c(lags, lag * dt)
    }
  } else {
    # Each pair once, into its slot: for every slot the same pairs in the same order (i
    # rising, then j rising) as a scan lag by lag. Slot k is element k + 1.
    sums <- numeric(n_lags + 1); pair_counts <- numeric(n_lags + 1)
    last_hi <- (n_lags + 0.5) * dt
    for (i in seq_len(n - 1)) {
      for (j in (i + 1):n) {
        td <- t[j] - t[i]
        if (!(td < last_hi)) break
        k <- slot_of(td)
        # Distinct pairs closer than half a step are not used at any lag.
        if (k < 1) next
        sums[k + 1] <- sums[k + 1] + ydem[i] * ydem[j]
        pair_counts[k + 1] <- pair_counts[k + 1] + 1
      }
    }
    for (li in lag_idx) {
      target <- li * dt
      if (li == 0) {
        corrs <- c(corrs, 1); lags <- c(lags, target); counts <- c(counts, n); next
      }
      # The half-open slot [(k - 1/2) dt, (k + 1/2) dt), filled above.
      s <- sums[li + 1]; count <- pair_counts[li + 1]
      # An empty slot is missing (NaN), not r = 0: the slotted estimator is a ratio over the
      # slot's pairs (Rehfeld et al. 2011, NPG 18:389, Eq. 10), undefined with none.
      c_lag <- if (count > 0) s / ((if (biased) n else count) * yvar) else NaN
      if (li < start_idx) { prior <- c(prior, c_lag); next }
      corrs <- c(corrs, c_lag)
      lags <- c(lags, target)
      counts <- c(counts, count)
    }
  }
  acf <- list(lags = lags, correlations = corrs, counts = counts, n = n, dt = dt,
              normalization = if (biased) "biased" else "pairs")
  # The peak must clear the family-wise white-noise band at its lag (ACF_PEAK_BAND).
  bound <- autocorrelation_peak_bound(acf)
  pk <- find_autocorrelation_peak(lags, corrs, bound, prior)
  ri <- rhythmicity_index(acf$lags, acf$correlations)
  said(c(acf, list(priorCorrelations = prior, peakBound = bound, peakLag = pk$lag,
                   peakCorrelation = pk$correlation,
                   rhythmicityIndex = if (is.null(ri)) NA_real_ else ri$ri,
                   rhythmicityIndexLag = if (is.null(ri)) NA_real_ else ri$lag)))
}

# ---------------------------------------------------------------------------
# Frequency filter
# ---------------------------------------------------------------------------

dc_in_band <- function(type_, low, high) {
  if (identical(type_, "high")) return(0 >= low)
  if (identical(type_, "band")) return(0 >= low && 0 <= high)
  0 <= high
}

# Zero out spectral bins outside the band and transform back. Gaps are filled with the MEAN
# before the transform (so they do not ring) and restored as NA afterwards, and the mean is
# added back only when the band actually contains DC — otherwise a high-pass would
# reintroduce the offset it just removed.
# `len_rule` (filters.js TRANSFORM LENGTH, the node's `length` arg): "mirror" = the record then its mirror image, "exact" =
# the record's own length, "pad" = zero-padded to a power of two (the rule of a node saved
# without one, so it is the default here).
fft_filter <- function(y, type_ = "low", low = 0, high = 1, len_rule = "pad") {
  if (is.null(len_rule) || !(len_rule %in% c("mirror", "exact", "pad"))) len_rule <- "pad"
  raw <- suppressWarnings(as.numeric(unlist(y, use.names = FALSE)))
  n <- length(raw)
  if (!n) return(numeric(0))
  valid <- is.finite(raw)
  if (sum(valid) < 2) return(ifelse(valid, raw, NA_real_))
  m <- mean(raw[valid])
  # Only the span from the first to the last valid value is transformed: leading and trailing
  # blanks take no part (filters.js, LEADING AND TRAILING BLANKS).
  first <- min(which(valid)); last <- max(which(valid)); span <- last - first + 1
  M <- if (identical(len_rule, "mirror")) 2 * span else if (identical(len_rule, "exact")) span else next_pow2(span)
  re <- numeric(M)
  re[seq_len(span)] <- ifelse(valid[first:last], raw[first:last], m) - m
  if (identical(len_rule, "mirror")) re[(span + 1):M] <- rev(re[seq_len(span)])
  spec <- fft(re)
  for (k in seq_len(M)) {
    kk <- min(k - 1, M - (k - 1))
    norm_freq <- (2 * kk) / M
    keep <- if (identical(type_, "high")) norm_freq >= low
            else if (identical(type_, "band")) norm_freq >= low && norm_freq <= high
            else norm_freq <= high
    if (!keep) spec[k] <- 0
  }
  inv <- Re(fft(spec, inverse = TRUE)) / M
  add_back <- if (dc_in_band(type_, low, high)) m else 0
  out <- rep(NA_real_, n)
  out[first:last] <- ifelse(valid[first:last], inv[seq_len(span)] + add_back, NA_real_)
  out
}

cp_frequencyfilter <- function(x, args, cols, raw_data) {
  type_ <- if (is.null(args$type)) "low" else args$type
  low <- as.numeric(if (is.null(args$low)) 0 else args$low)
  high <- as.numeric(if (is.null(args$high)) 1 else args$high)
  fft_filter(x, type_, low, high, if (is.null(args$length)) "pad" else args$length)
}

# ---------------------------------------------------------------------------
# RhythmicityAnalysis
# ---------------------------------------------------------------------------

# One node, three spectra. `hideInputs` switches the output SHAPE: on, every y shares one
# x column (rhythmicityx) plus a per-y series; off, each y gets its own fully named set.
# RhythmicityAnalysis.svelte lsRedNoise: a Lomb-Scargle periodogram tested against red noise.
.rhythmicity_ls_red <- function(args) {
  identical(args$analysis %||% "periodogram", "periodogram") &&
    identical(args$pgMethod %||% "Lomb-Scargle", "Lomb-Scargle") &&
    identical(args$pgBackground, "red")
}

# RhythmicityAnalysis.svelte rhythmicityAlphaWarning: the node warning for a significance level
# outside what the analysis accepts ("" when in range or not set). FFT: (0, 1), outside it the
# tests use 0.05. Lomb-Scargle: (0, LS_ALPHA_MAX], outside it threshold_power (and red_level)
# is blank. Chi-squared: (0, 1), outside it `threshold` is no significance level and the peak
# is the largest power. Same text as the app and the Python port.
rhythmicity_alpha_warning <- function(args) {
  shown <- function(raw) {
    if (is.logical(raw)) return(if (isTRUE(raw)) "true" else "false")
    if (is.numeric(raw)) return(.js_num_str(raw))
    as.character(raw)
  }
  num <- function(raw) suppressWarnings(as.numeric(raw))
  analysis <- args$analysis %||% "periodogram"
  if (identical(analysis, "fft")) {
    raw <- args$fftAlpha
    if (is.null(raw)) return("")
    a <- num(raw)
    if (!is.na(a) && a > 0 && a < 1) return("")
    return(paste0("Alpha ", shown(raw), " is outside (0, 1), so the FFT significance tests ",
                  "(fisher_p, red_p) use 0.05."))
  }
  if (identical(analysis, "periodogram") &&
      identical(args$pgMethod %||% "Lomb-Scargle", "Lomb-Scargle")) {
    raw <- args$pgAlpha
    if (is.null(raw)) return("")
    a <- num(raw)
    if (!is.na(a) && a > 0 && a <= LS_ALPHA_MAX) return("")
    blank <- if (.rhythmicity_ls_red(args)) "threshold_power and red_level are" else
      "threshold_power is"
    return(paste0("Alpha ", shown(raw), " is outside (0, ", .js_num_str(LS_ALPHA_MAX),
                  "] for Lomb-Scargle, so ", blank, " blank."))
  }
  if (identical(analysis, "periodogram") && identical(args$pgMethod, "Chi-squared")) {
    raw <- args$pgAlpha
    if (is.null(raw)) return("")
    a <- num(raw)
    if (!is.na(a) && a > 0 && a < 1) return("")
    return(paste0("Alpha ", shown(raw), " is outside (0, 1) for Chi-squared, so threshold is ",
                  "not a significance level and peak_period is the period of largest power, ",
                  "not of largest power above threshold."))
  }
  ""
}

tp_rhythmicityanalysis <- function(args, env) {
  x_in <- if (is.null(args$xIN)) -1 else args$xIN
  y_ins <- id_list(args$yIN)
  if (x_in == -1 || is.null(env$cols[[as.character(x_in)]]) || !length(y_ins)) return(FALSE)
  # A significance level outside the analysis' range: the fallback is kept, and said.
  node_warning("Rhythmicity Analysis", rhythmicity_alpha_warning(args))
  analysis <- if (is.null(args$analysis)) "periodogram" else args$analysis
  t <- t_for_col(env$cols[[as.character(x_in)]], env$cols, env$raw_data)
  any_valid <- FALSE; stats_by_y <- list(); per_key_by_y <- list()
  pick <- function(a, b, d) if (!is.null(args[[a]])) args[[a]]
                            else if (!is.null(args[[b]])) args[[b]] else d

  for (y_id in y_ins) {
    yk <- as.character(y_id)
    if (is.null(env$cols[[yk]])) next
    # The wrong kind of column (inputSanityWarnings.js): a text column is refused (the app
    # computes and writes nothing for that y and says why on the node); a time column on y is
    # computed as before, with the app's warning.
    kind <- input_kind_problems(env$cols[[as.character(x_in)]], env$cols[[yk]])
    if (nzchar(kind$refusal)) {
      node_warning("Rhythmicity Analysis", paste0("No result: ", kind$refusal))
      next
    }
    for (text in kind$warnings) node_warning("Rhythmicity Analysis", text)
    y <- col_data(env$cols[[yk]], env$cols, env$raw_data)

    if (identical(analysis, "periodogram")) {
      pg <- run_periodogram_calculation(list(
        t = t, y = y,
        method = pick("pgMethod", "method", "Lomb-Scargle"),
        minPeriod = pick("periodMin", "minPeriod", 1),
        maxPeriod = pick("periodMax", "maxPeriod", 48),
        stepSize = pick("periodStep", "stepSize", 0.1),
        # JS RhythmicityAnalysis passes binSize = pgBinSize ?? 0.25 and
        # chiSquaredAlpha = pgAlpha ?? 0.05 (RhythmicityAnalysis.svelte:142).
        dt = if (is.null(args$pgBinSize)) 0.25 else as.numeric(args$pgBinSize),
        alpha = if (is.null(args$pgAlpha)) 0.05 else as.numeric(args$pgAlpha),
        # Lomb-Scargle only: "red" adds the AR(1) background (redNoise, ar1).
        background = if (.rhythmicity_ls_red(args)) "red" else "white"))
      per_key <- list(period = pg$x, power = pg$y)
      if (!is.null(pg$threshold)) per_key$threshold <- pg$threshold
      if (.rhythmicity_ls_red(args)) {
        per_key$red_background <- if (is.null(pg$redNoise)) numeric(0) else pg$redNoise
        per_key$red_level <- ls_red_noise_level(
          per_key$red_background, as.numeric(args$pgAlpha %||% 0.05))
        # Why the background is white or missing (lsAr1Persistence's note).
        node_warning("Rhythmicity Analysis", pg$ar1$note %||% "")
      }
      px <- pg$x; py <- pg$y
      # The app's notice under the series when the record is short (Chi-squared).
      if (identical(args$pgMethod, "Chi-squared")) {
        ok <- !vapply(as.list(t), .js_invalid, logical(1)) &
              !vapply(as.list(y), .js_invalid, logical(1))
        node_warning("Rhythmicity Analysis", chi_squared_short_record_warning(
          chi_squared_record_length(t[ok]), args$periodMax,
          hours = identical(env$cols[[as.character(x_in)]]$type, "time")))
      }
    } else if (identical(analysis, "fft")) {
      fs <- args$fftFreqStep
      f <- compute_fft(t, y, if (is.numeric(fs) && length(fs) == 1 && is.finite(fs) && fs > 0)
                       fs else NULL)
      periods <- ifelse(f$frequencies != 0, 1 / f$frequencies, NA_real_)
      per_key <- list(frequency = f$frequencies, period = periods, magnitude = f$magnitudes,
                      phase = f$phases)
      px <- periods; py <- f$magnitudes
    } else if (identical(analysis, "correlogram")) {
      ac <- compute_autocorrelation(
        t, y,
        min_lag = as.numeric(if (is.null(args$corrMinLag)) 0 else args$corrMinLag),
        max_lag = if (is.null(args$corrMaxLag)) NULL else args$corrMaxLag,
        normalization = if (isTRUE(args$corrBiased)) "biased" else "pairs")
      per_key <- list(lag = ac$lags, correlation = ac$correlations)
      px <- ac$lags; py <- ac$correlations
    } else {
      per_key <- NULL
    }
    if (!is.null(per_key)) per_key_by_y[[length(per_key_by_y) + 1]] <- list(y = y_id, k = per_key)
    # The scalar stats behind the stat_<key> metric ports, by the app's peak rules.
    st <- list()
    if (identical(analysis, "periodogram")) {
      i <- .periodogram_peak_index(pg)  # largest Qp - threshold for Chi-squared (SPEC-9)
      # A bin finer than the data, else a period step finer than the fold bin (the app's
      # periodogramDataNotices, judged at the peak, or the longest period tested).
      ok_pg <- !vapply(as.list(t), .js_invalid, logical(1)) &
               !vapply(as.list(y), .js_invalid, logical(1))
      node_warning("Rhythmicity Analysis", periodogram_bin_notice(
        args$pgMethod %||% "Lomb-Scargle", unlist(t[ok_pg]), args$pgBinSize %||% 0.25,
        chi_squared_record_length(t[ok_pg]), if (i > 0) pg$x[i] else args$periodMax,
        args$periodStep %||% 0.1,
        hours = identical(env$cols[[as.character(x_in)]]$type, "time")))
      if (i > 0) {
        st <- list(peak_period = pg$x[i], peak_power = pg$y[i])
        if (!identical(args$pgMethod, "Enright")) st$peak_pvalue <- .peak_familywise_p(pg, i)
        if (.rhythmicity_ls_red(args))
          st$red_p <- ls_red_noise_p_value(pg$y[i], if (length(pg$redNoise)) pg$redNoise[i] else NaN)
      }
      if (identical(args$pgMethod %||% "Lomb-Scargle", "Lomb-Scargle")) {
        # The white-noise threshold power over every period tested (the band of peak_pvalue),
        # and the persistence of the red-noise background.
        pos <- pg$x[pg$x > 0]
        st$threshold_power <- if (length(pos))
          ls_false_alarm_level(as.numeric(args$pgAlpha %||% 0.05), pg$nObs, pg$timeVar,
                               1 / min(pos)) else NaN
        if (.rhythmicity_ls_red(args) && !is.null(pg$ar1)) {
          st$red_tau <- pg$ar1$tau
          st$red_lag1 <- pg$ar1$rho
        }
      }
      # The app's short-record note under the series (not beside a time column on y, whose
      # peak means nothing; not for a flat y, which has its own note in the app).
      if (!length(kind$warnings)) {
        ok <- !vapply(as.list(t), .js_invalid, logical(1)) &
              !vapply(as.list(y), .js_invalid, logical(1))
        len <- chi_squared_record_length(t[ok])
        hours <- identical(env$cols[[as.character(x_in)]]$type, "time")
        if (i > 0) {
          node_warning("Rhythmicity Analysis", periodogram_short_record_note(
            len, st$peak_period, if (is.null(args$pgMethod)) "Lomb-Scargle" else args$pgMethod,
            hours = hours,
            has_p = !is.null(st$peak_pvalue) && is.finite(st$peak_pvalue)))
          rng <- period_range_tested(pg$x)
          node_warning("Rhythmicity Analysis", peak_at_range_edge_warning(
            st$peak_period, rng[1], rng[2], hours = hours))
        } else if (length(unique(unlist(y[ok]))) > 1) {
          node_warning("Rhythmicity Analysis", short_record_warning(
            len, args$periodMax, hours = hours, no_peak = TRUE))
        }
      }
    } else if (identical(analysis, "fft")) {
      pk <- if (length(f$frequencies)) fft_peak(f) else NULL
      extra <- character(0)
      if (!is.null(pk)) {
        st <- list(peak_frequency = pk$frequency,
                   peak_period = if (pk$frequency != 0) pk$period else NaN,
                   peak_magnitude = pk$magnitude)
        # The significance of the largest peak (fftSignificance.js), over all frequencies.
        fa <- suppressWarnings(as.numeric(args$fftAlpha %||% FFT_SIGNIF_DEFAULT_ALPHA))
        sig <- fft_significance(f, fa, args$fftBackground %||% "white")
        if (isTRUE(sig$ok)) {
          st$fisher_period <- sig$fisher$period; st$fisher_g <- sig$fisher$g
          st$fisher_m <- sig$m; st$fisher_p <- sig$fisher$p
          if (!is.null(sig$red)) { st$red_lag1 <- sig$red$lag1; st$red_p <- sig$red$p }
          # The red-noise notes (the interpolation note is already in the notice).
          extra <- sig$notes[!grepl("linear interpolation", sig$notes, fixed = TRUE)]
        }
      }
      # The app's notice under the series (RhythmicityAnalysis.svelte runAnalysis): a refused
      # gap, or the samples filled by interpolation, then the red-noise notes. Not for a y with
      # under 3 rows (the app says "No result" instead).
      nr <- min(length(t), length(y))
      ok <- vapply(seq_len(nr), function(i) !.js_invalid(t[[i]]) && !.js_invalid(y[[i]]),
                   logical(1))
      if (sum(ok) >= 3) {
        notice <- if (nzchar(f$reason %||% "")) paste0("No FFT: ", f$reason) else
          paste(f$warnings, collapse = " ")
        parts <- c(notice, extra)
        node_warning("Rhythmicity Analysis", paste(parts[nzchar(parts)], collapse = " "))
      }
    } else if (identical(analysis, "correlogram")) {
      # The app's notice under the series (RhythmicityAnalysis.svelte runAnalysis): what
      # compute_autocorrelation says about the times (ACF_WARNINGS: a stray time that limited
      # the lags, rows sorted, rows left out), then the no-peak notice. Not for a y with under
      # 3 rows (the app says "No result" instead).
      parts <- paste(ac$warnings, collapse = " ")
      if (length(ac$lags)) {
        # compute_autocorrelation's peak: a genuine one above the family-wise white band, or
        # none, which the app says under the series (and leaves the stats blank).
        # Dowse's RI, read whether or not the first peak clears the band.
        st <- list(rhythmicity_index = ac$rhythmicityIndex)
        if (!is.na(ac$peakLag)) {
          st$peak_lag <- ac$peakLag; st$peak_correlation <- ac$peakCorrelation
        } else {
          parts <- c(parts, no_autocorrelation_peak_notice(ac$lags))
        }
      }
      nr <- min(length(t), length(y))
      ok <- vapply(seq_len(nr), function(i) !.js_invalid(t[[i]]) && !.js_invalid(y[[i]]),
                   logical(1))
      parts <- parts[!is.na(parts) & nzchar(parts)]
      if (sum(ok) >= 3 && length(parts))
        node_warning("Rhythmicity Analysis", paste(parts, collapse = " "))
    }
    stats_by_y[[yk]] <- st
    any_valid <- TRUE
  }
  # The node's preProcesses (RhythmicityAnalysis.svelte, after every y is analysed): each
  # column process in order, on EVERY output array of every y (the x arrays such as period,
  # frequency and lag included), before anything is written. The stats above come from the
  # unprocessed arrays, as in the app.
  for (pp in args$preProcesses) {
    nm <- pp$processName
    if (is.null(nm) || !nzchar(nm)) next
    for (i in seq_along(per_key_by_y)) for (k in names(per_key_by_y[[i]]$k))
      per_key_by_y[[i]]$k[[k]] <- as.numeric(unlist(run_column_process(
        tolower(gsub(" ", "", nm)), per_key_by_y[[i]]$k[[k]],
        if (is.null(pp$processArgs)) list() else pp$processArgs, env$cols, env$raw_data)))
  }
  # RhythmicityAnalysis.svelte writes EVERY wired output: one column per (y, key) and the
  # shared primary pair (rhythmicityx from the first y with output, rhythmicityy_<y>;
  # getPrimaryKeys). The ports used to write one family or the other on an args$hideInputs
  # the app never saves (it is a component prop), so the pair was empty in every export.
  prim <- switch(analysis, periodogram = c("period", "power"), fft = c("period", "magnitude"),
                 correlogram = c("lag", "correlation"), c(NA, NA))
  shared_x <- NULL
  for (e in per_key_by_y) {
    for (k in names(e$k)) {
      set_col(env, env$cols, out_id(args, paste0(e$y, "_", k)), e$k[[k]], type = "number")
    }
    px <- e$k[[prim[1]]]; py <- e$k[[prim[2]]]
    if (is.null(shared_x) && length(px)) {
      shared_x <- px
      set_col(env, env$cols, out_id(args, "rhythmicityx"), px, type = "number")
    }
    set_col(env, env$cols, out_id(args, paste0("rhythmicityy_", e$y)), py, type = "number")
  }
  if (any_valid) {
    keys <- switch(analysis, periodogram = c("peak_period", "peak_power",
                                             if (!identical(args$pgMethod, "Enright")) "peak_pvalue",
                                             if (identical(args$pgMethod %||% "Lomb-Scargle", "Lomb-Scargle")) "threshold_power",
                                             if (.rhythmicity_ls_red(args)) c("red_tau", "red_lag1", "red_p")),
                   fft = c("peak_period", "peak_frequency", "peak_magnitude", "fisher_period",
                           "fisher_g", "fisher_m", "fisher_p", "red_lag1", "red_p"),
                   correlogram = c("peak_lag", "peak_correlation", "rhythmicity_index"),
                   character(0))
    for (k in keys) {
      v <- vapply(y_ins, function(y) {
        x <- stats_by_y[[as.character(y)]][[k]]
        if (is.null(x)) NaN else as.numeric(x)
      }, numeric(1))
      set_col(env, env$cols, out_id(args, paste0("stat_", k)), v, type = "number")
    }
  }
  any_valid
}

# ---------------------------------------------------------------------------
# StoredValueGroup
# ---------------------------------------------------------------------------

# Gathers named stored values into per-group columns. Only FINITE numbers are collected: a
# stored value that never resolved is skipped rather than entering the group as NA, because
# the group's length is what downstream comparisons treat as its n.
tp_storedvaluegroup <- function(args, env) {
  groups <- args$groups
  if (!is.list(groups)) groups <- list()
  any_valid <- FALSE
  sv <- if (is.null(env$stored_values)) list() else env$stored_values
  for (i in seq_along(groups)) {
    group <- groups[[i]]
    if (is.null(group)) group <- list()
    group_id <- if (!is.null(group$id)) group$id else paste0("idx_", i - 1)
    keys <- group$keys
    if (!is.list(keys) && !is.character(keys)) keys <- list()
    vals <- c()
    for (key in unlist(keys, use.names = FALSE)) {
      if (is.null(sv[[key]])) next
      v <- sv[[key]]
      # Stored values are held as {source, staticValue}; unwrap before testing.
      if (is.list(v)) v <- v$staticValue
      if (is.null(v) || is.logical(v)) next
      nv <- suppressWarnings(as.numeric(v))
      if (length(nv) == 1 && is.finite(nv)) vals <- c(vals, nv)
    }
    if (length(vals)) {
      set_col(env, env$cols, out_id(args, paste0("group_", group_id)), vals, type = "number")
      any_valid <- TRUE
    }
  }
  any_valid
}

# ---------------------------------------------------------------------------
# MovingAnalysis
# ---------------------------------------------------------------------------

# Slide a window along the record and run one of the rhythm analyses inside each, emitting a
# per-window series for every statistic that analysis produces. Everything here is plumbing
# over kernels already ported; the only real decisions are the window edges and the labels.
# movinganalysis.js getStatKeys (matching the Python port moving_stat_keys).
moving_stat_keys <- function(args) {
  an <- if (is.null(args$analysis)) "" else args$analysis
  g <- function(k, d) if (is.null(args[[k]])) d else args[[k]]
  switch(an,
    periodogram = c("peak_period", "peak_power",
                    if (!identical(args$pgMethod, "Enright")) "peak_pvalue"),
    summary = c("mean", "sd", "percentile"),
    npcra = c("IS", "IV", "RA", "L5", "M10", "M10onset"),
    cosinor = if (isTRUE(args$useFixedPeriod)) {
      H <- max(1, as.integer(g("nHarmonics", 1)))
      c("mesor", as.vector(rbind(paste0("H", 1:H, "_amplitude"), paste0("H", 1:H, "_acrophase"))),
        "rel_amplitude", "r2", "rmse", "rmse_n", "pvalue")
    } else {
      N <- max(1, as.integer(g("Ncurves", 1)))
      c(as.vector(rbind(paste0("C", 1:N, "_period"), paste0("C", 1:N, "_amplitude"),
                        paste0("C", 1:N, "_phase"), paste0("C", 1:N, "_acrophase"))),
        "r2", "rmse")
    },
    fft = c("peak_period", "peak_frequency", "peak_magnitude"),
    correlogram = c("peak_lag", "peak_correlation", "rhythmicity_index"),
    rectfit = c("mesor", "amplitude", "period", "acrophase", "duty_cycle", "kappa", "r2", "rmse"),
    doublelogistic = c("mesor", "amplitude", "onset", "offset", "k1", "k2",
                       if (isTRUE(args$dlPeriodic)) "period", "r2", "rmse"),
    trend = {
      model <- g("trendModel", "linear")
      if (model == "linear") c("slope", "intercept", "r2", "rmse")
      else if (model %in% c("exponential", "logarithmic")) c("a", "b", "r2", "rmse")
      else if (model == "polynomial") {
        deg <- max(0, floor(g("trendPolyDegree", 2)))
        c(paste0("c", 0:deg), "r2", "rmse")
      } else character(0)
    },
    character(0))
}

# movinganalysis.js computeStatsForWindow with the rolling phase frame (FIT-9).
.moving_window_stats <- function(tt, yy, args, phase = NULL, centre = NaN) {
  ref <- phase$ref
  rs <- if (is.null(phase$recordStart)) 0 else phase$recordStart
  g <- function(k, d) if (is.null(args[[k]])) d else args[[k]]
  keys <- moving_stat_keys(args)
  st <- setNames(as.list(rep(NaN, length(keys))), keys)
  if (length(tt) < 3) return(st)
  an <- g("analysis", "")
  if (an == "summary") {
    pct <- .js_number(g("summaryPercentile", 50))
    st$mean <- mean(yy); st$sd <- sd(yy)
    st$percentile <- as.numeric(quantile(yy, (if (is.finite(pct)) pct else 50) / 100,
                                         type = 7, names = FALSE))
  } else if (an == "periodogram") {
    res <- run_periodogram_calculation(list(t = tt, y = yy, method = g("pgMethod", "Lomb-Scargle"),
      minPeriod = args$periodMin, maxPeriod = args$periodMax, stepSize = args$periodStep,
      dt = g("pgBinSize", 0.25), alpha = g("pgAlpha", 0.05)))
    i <- .periodogram_peak_index(res)  # largest Qp - threshold for Chi-squared (SPEC-9)
    if (i > 0) {
      st$peak_period <- res$x[i]; st$peak_power <- res$y[i]
      if ("peak_pvalue" %in% keys) st$peak_pvalue <- .peak_familywise_p(res, i)
    }
  } else if (an == "npcra") {
    P <- g("npcraPeriod", 24)
    # Days on the record's day boundaries (phase$dayOrigin) and the valid-day rule per
    # window: too few valid days leave the window blank (movinganalysis.js).
    r <- compute_npcra(tt, yy, g("npcraEpochHours", 1), P, g("npcraMWindow", 10),
                       g("npcraLWindow", 5), full_days = isTRUE(args$npcraFullDays),
                       day_origin = phase$dayOrigin,
                       bin_lead = if (is.null(phase$binLead)) 0 else phase$binLead,
                       min_valid_hours = .num_or0(args$npcraMinValidHours),
                       min_valid_days = .num_or0(args$npcraMinValidDays))
    if (!is.null(r) && !isTRUE(r$refused)) {
      for (k in c("IS", "IV", "RA", "L5", "M10")) st[[k]] <- r[[k]]
      st$M10onset <- apply_phase_reference(wrap_to_period(r$M10onset + r$phaseOrigin - rs, P),
                                           ref, P)
    }
  } else if (an == "cosinor") {
    if (isTRUE(args$useFixedPeriod)) {
      per <- g("fixedPeriod", 24)
      r <- fit_cosinor_fixed(tt, yy, per, max(1, as.integer(g("nHarmonics", 1))), g("alpha", 0.05))
      if (!is.null(r)) {
        st$mesor <- r$M
        for (h in r$harmonics) {
          st[[paste0("H", h$k, "_amplitude")]] <- h$amplitude
          st[[paste0("H", h$k, "_acrophase")]] <- apply_phase_reference(
            wrap_to_period(h$acrophase_hrs, per / h$k), ref, per / h$k)
        }
        amp1 <- if (length(r$harmonics)) r$harmonics[[1]]$amplitude else NaN
        st$rel_amplitude <- if (is.finite(r$M) && abs(r$M) > 1e-12 && is.finite(amp1))
          amp1 / r$M else NaN
        st$r2 <- r$R2; st$rmse <- r$RMSE; st$rmse_n <- r$RMSE_n; st$pvalue <- r$pF
      }
    } else {
      r <- fit_cosine_curves(tt, yy, max(1, as.integer(g("Ncurves", 1))))
      if (!is.null(r) && length(r$parameters$cosines)) {
        for (ci in seq_along(r$parameters$cosines)) {
          cs <- r$parameters$cosines[[ci]]
          w <- cs$frequency; per <- if (w) 1 / w else NaN
          st[[paste0("C", ci, "_period")]] <- per
          st[[paste0("C", ci, "_amplitude")]] <- cs$amplitude
          st[[paste0("C", ci, "_phase")]] <- cs$phase
          pk <- if (isTRUE(per > 0)) wrap_to_period(-cs$phase / (2 * pi * w), per) else NaN
          st[[paste0("C", ci, "_acrophase")]] <- apply_phase_reference(
            wrap_to_period(nearest_phase_instant(pk, per, centre), 24), ref, 24)
        }
        st$r2 <- r$rSquared; st$rmse <- r$rmse
      }
    }
  } else if (an == "fft") {
    fs <- .moving_fft_stats(tt, yy, args)
    for (k in names(fs)) st[[k]] <- fs[[k]]
  } else if (an == "correlogram") {
    mn <- args$corrMinLag; mx <- args$corrMaxLag
    r <- compute_autocorrelation(tt, yy, NULL,
                                 max_lag = if (is.numeric(mx) && isTRUE(mx > 0)) mx else NULL,
                                 min_lag = if (is.numeric(mn) && isTRUE(mn > 0)) mn else 0,
                                 normalization = if (isTRUE(args$corrBiased)) "biased" else "pairs")
    # What compute_autocorrelation says about this window's times (ACF_WARNINGS), tallied by
    # compute_moving_windows for the node's warnings.
    if (ACF_WARNINGS$lagsLimited %in% r$warnings) st[["__lagsLimited"]] <- TRUE
    if (ACF_WARNINGS$sorted %in% r$warnings) st[["__rowsSorted"]] <- TRUE
    if (length(r$lags)) st$rhythmicity_index <- r$rhythmicityIndex
    # A genuine peak above the family-wise white band, or blank for a window with no rhythm.
    if (length(r$lags) && !is.na(r$peakLag)) {
      st$peak_lag <- r$peakLag; st$peak_correlation <- r$peakCorrelation
    }
  } else if (an == "rectfit") {
    fixed <- isTRUE(args$useFixedPeriod); fp <- g("fixedPeriod", 24)
    r <- tryCatch(fit_rectangular_wave(tt, yy, list(
      fixOmega = fixed, fixedOmega = if (fixed) 2 * pi / fp else NULL,
      fixKappa = isTRUE(args$rwFixKappa), fixedKappa = g("rwFixedKappa", 5),
      fixDutyCycle = isTRUE(args$rwFixDutyCycle), fixedDutyCycle = g("rwFixedDutyCycle", 0.5))),
      error = function(e) NULL)
    if (!is.null(r)) {
      pr <- r$parameters
      # The fitted curve's midline and half range, not the plateau parameters M and A.
      st$mesor <- r$curve$midline; st$amplitude <- r$curve$amplitude; st$period <- r$period
      fold <- if (fixed) fp else 24
      pk <- if (fixed) r$acrophase
            else wrap_to_period(nearest_phase_instant(r$acrophase, r$period, centre), fold)
      st$acrophase <- apply_phase_reference(pk, ref, fold)
      st$duty_cycle <- pr$dutyCycle; st$kappa <- pr$kappa
      st$r2 <- r$rSquared; st$rmse <- r$rmse
    }
  } else if (an == "doublelogistic") {
    periodic <- isTRUE(args$dlPeriodic)
    r <- fit_double_logistic(tt, yy, list(periodic = periodic, fixK1 = isTRUE(args$dlFixK1),
      fixedK1 = g("dlFixedK1", 0.5), fixK2 = isTRUE(args$dlFixK2), fixedK2 = g("dlFixedK2", 0.5),
      fixPeriod = periodic && isTRUE(args$useFixedPeriod), fixedPeriod = g("fixedPeriod", 24)))
    if (!is.null(r)) {
      pr <- r$parameters
      # The fitted curve's lowest level and peak-to-trough height, not M and A.
      st$mesor <- r$curve$min; st$amplitude <- r$curve$height
      T <- pr$T
      fold <- if (periodic && isTRUE(args$useFixedPeriod)) g("fixedPeriod", 24) else 24
      dlp <- function(tx) {
        inst <- if (periodic && !is.null(T) && isTRUE(T > 0)) nearest_phase_instant(tx, T, centre) else tx
        apply_phase_reference(wrap_to_period(inst, fold), ref, fold)
      }
      st$onset <- dlp(pr$t1); st$offset <- dlp(pr$t2)
      st$k1 <- pr$k1; st$k2 <- pr$k2
      if (periodic) st$period <- T
      st$r2 <- r$rSquared; st$rmse <- r$rmse
    }
  } else if (an == "trend") {
    model <- g("trendModel", "linear"); deg <- max(0, floor(g("trendPolyDegree", 2)))
    bad <- (model == "logarithmic" && any(!(tt > 0))) || (model == "exponential" && any(!(yy > 0))) ||
      (model == "polynomial" && length(tt) <= deg)
    r <- if (bad) NULL else tryCatch(fit_trend(tt, yy, model, deg), error = function(e) NULL)
    if (!is.null(r) && !is.null(r$parameters)) {
      pr <- r$parameters
      if (model == "linear") { st$slope <- pr$slope; st$intercept <- pr$intercept }
      else if (model %in% c("exponential", "logarithmic")) { st$a <- pr$a; st$b <- pr$b }
      else if (model == "polynomial") for (i in seq_along(pr$coeffs)) st[[paste0("c", i - 1)]] <- pr$coeffs[i]
      st$r2 <- r$rSquared; st$rmse <- r$rmse
    }
  }
  st
}

# movinganalysis.js computeMovingWindows (matching the Python port compute_moving_windows).
# The correlogram's own warnings (ACF_WARNINGS: lags limited by a stray time, rows sorted) are
# counted per y and said as the app's node warning does (windowSkipMessages):
# "<n> of <windows> windows[ for <label>]: <warning>", `labels` being the y names when the
# node has several.
compute_moving_windows <- function(t_all, ys, starts, window_size, stat_keys, args, phase = NULL,
                                   labels = NULL) {
  model <- if (identical(args$analysis, "trend")) (if (is.null(args$trendModel)) "linear" else args$trendModel) else NULL
  deg <- max(0, floor(if (is.null(args$trendPolyDegree)) 2 else args$trendPolyDegree))
  tl <- as.list(t_all)
  tn_all <- vapply(tl, function(v) if (.js_invalid(v)) NaN else .js_number(v), numeric(1))
  dt <- sampling_step(tn_all[!is.nan(tn_all)])
  step <- if (isTRUE(dt > 0)) dt else 0
  lapply(seq_along(ys), function(yi) {
    y_data <- ys[[yi]]
    yl <- as.list(y_data)
    yn_all <- vapply(yl, function(v) if (.js_invalid(v)) NaN else .js_number(v), numeric(1))
    n <- min(length(tn_all), length(yn_all))
    tn <- tn_all[seq_len(n)]; yn <- yn_all[seq_len(n)]
    ok <- !is.nan(tn) & !is.nan(yn)
    # A window is judged complete on the SERIES' own record (movinganalysis.js, 2026-12-03).
    y_first <- if (any(ok)) min(tn[ok]) else Inf
    record_end <- (if (any(ok)) max(tn[ok]) else -Inf) + step
    tol <- if (any(ok)) 0.5 * step + 1e-9 * max(1, abs(record_end)) else 0
    # In order, to count a window's samples without reading every row: most windows of a long
    # gap hold none.
    ts <- sort(tn[ok])
    held <- findInterval(starts + window_size, ts, left.open = TRUE) -
      findInterval(starts, ts, left.open = TRUE)
    per <- setNames(lapply(stat_keys, function(k) rep(NaN, length(starts))), stat_keys)
    total <- length(starts); limited <- 0; resorted <- 0
    for (w in seq_along(starts)) {
      ws <- starts[w]
      if (ws < y_first - tol || ws + window_size > record_end + tol) { total <- total - 1; next }
      if (held[w] < 3) next
      m <- ok & tn >= ws & tn < ws + window_size
      tt <- tn[m]; yy <- yn[m]
      if (identical(model, "logarithmic") && any(!(tt > 0))) next
      if (identical(model, "exponential") && any(!(yy > 0))) next
      if (identical(model, "polynomial") && length(tt) <= deg) next
      if (identical(args$analysis, "fft") && !regrid_uniform(tt, yy)$ok) next
      # Clock time across a daylight-saving change: this window's own offset (decision 6).
      own <- if (!is.null(phase$windowOffsetHours) && w <= length(phase$windowOffsetHours))
        phase$windowOffsetHours[w] else NA_real_
      wphase <- phase
      if (is.finite(own)) wphase$ref$offsetHours <- own
      s <- .moving_window_stats(tt, yy, args, wphase, ws + window_size / 2)
      if (isTRUE(s[["__lagsLimited"]])) limited <- limited + 1
      if (isTRUE(s[["__rowsSorted"]])) resorted <- resorted + 1
      for (k in stat_keys) {
        v <- s[[k]]
        if (!is.null(v) && length(v) == 1 && is.finite(v)) per[[k]][w] <- v
      }
    }
    label <- if (yi <= length(labels)) labels[[yi]] else ""
    of_total <- paste0(" of ", total, " window", if (total == 1) "" else "s",
                       if (nzchar(label)) paste0(" for ", label) else "", ": ")
    if (limited > 0)
      node_warning("Moving Analysis", paste0(limited, of_total, ACF_WARNINGS$lagsLimited))
    if (resorted > 0)
      node_warning("Moving Analysis", paste0(resorted, of_total, ACF_WARNINGS$sorted))
    per
  })
}

# movinganalysis.js alignedFirstStart: the first start on origin + k * step at or after the first
# sample, with half a sampling step of slack for rounded times.
aligned_first_start <- function(x_min, origin, step_size, dt = NaN) {
  slack <- if (isTRUE(dt > 0)) 0.5 * dt else 0
  origin + ceiling((x_min - origin - slack) / step_size - 1e-9) * step_size
}

# A gap too long to list window by window (movinganalysis.js, C28): when one gap between two
# consecutive times would hold more than this many windows with no data in them, and more than
# the record has samples, those windows (and only those) are left out, and the node says so.
MOVING_MAX_BLANK_WINDOWS <- 50000
.MAX_SAFE_INTEGER <- 2^53 - 1

# movinganalysis.js movingWindowPlan: list(starts, left_out). x_min + i * step while the window
# fits inside the sampled span (last sample + one sampling_step), with half a step of slack;
# never a partial window. With start_at (the rolling NPCRA's first day start) the windows are
# start_at + i * step. The windows of a gap past MOVING_MAX_BLANK_WINDOWS that hold no sample are
# counted in left_out, not listed.
moving_window_plan <- function(valid_x, window_size, step_size, start_at = NULL) {
  none <- list(starts = c(), left_out = 0)
  if (!isTRUE(window_size > 0) || !isTRUE(step_size > 0)) return(none)
  x <- valid_x[is.finite(valid_x)]
  if (!length(x)) return(none)
  x_min <- min(x); x_max <- max(x)
  dt <- sampling_step(x)
  st <- if (is.finite(dt) && dt > 0) dt else 0
  span_end <- x_max + st
  tol <- 0.5 * st + 1e-9 * max(1, abs(span_end))
  first <- if (is.numeric(start_at) && length(start_at) == 1 && is.finite(start_at)) start_at
           else x_min
  # A first start so far out that adding a step does not move it has no windows to tell apart.
  if (!(abs(first) / step_size < .MAX_SAFE_INTEGER)) return(none)
  limit <- max(MOVING_MAX_BLANK_WINDOWS, length(valid_x))
  g_left <- g_right <- c()
  if ((x_max - x_min - window_size) / step_size > limit) {
    xs <- sort(x)
    long <- which((diff(xs) - window_size) / step_size > limit)
    g_left <- xs[long]; g_right <- xs[long + 1]
  }
  # The starts first + i * step for i in from:to, as many as fit in the span.
  fits <- function(k) first + k * step_size + window_size <= span_end + tol
  runs <- list(); left_out <- 0; i <- 0; open_end <- TRUE
  for (g in seq_along(g_left)) {
    # Up to the gap: the windows holding its left end, then those with no sample in them, until
    # one reaches past its right end.
    end <- g_right[g]
    holds_none <- function(k) {
      s <- first + k * step_size
      s > g_left[g] && s + window_size <= end
    }
    a <- max(i, floor((g_left[g] - first) / step_size))
    while (a > i && holds_none(a - 1)) a <- a - 1
    while (first + a * step_size <= g_left[g]) a <- a + 1
    if (!holds_none(a)) next
    b <- floor((end - window_size - first) / step_size)
    if (a > i) runs[[length(runs) + 1]] <- i:(a - 1)
    i <- a
    if (!(b < .MAX_SAFE_INTEGER)) { left_out <- .MAX_SAFE_INTEGER; open_end <- FALSE; break }
    b <- max(a, b)
    while (b > a && !holds_none(b - 1)) b <- b - 1
    while (holds_none(b)) b <- b + 1
    left_out <- left_out + (b - a)
    i <- b
  }
  if (open_end && fits(i)) {
    n <- max(i, floor((span_end + tol - window_size - first) / step_size))
    while (n > i && !fits(n)) n <- n - 1
    while (fits(n + 1)) n <- n + 1
    runs[[length(runs) + 1]] <- i:n
  }
  if (!length(runs)) return(list(starts = c(), left_out = left_out))
  list(starts = first + unlist(runs) * step_size, left_out = left_out)
}

# movinganalysis.js movingWindowStarts: moving_window_plan's starts.
moving_window_starts <- function(valid_x, window_size, step_size, start_at = NULL)
  moving_window_plan(valid_x, window_size, step_size, start_at)$starts

# utils/strayTime.js: a few times (at most STRAY_TIME_MAX_SHARE of them, always one) far from all
# the others (the record at least STRAY_TIME_SPAN_RATIO times as long as the shortest stretch
# that holds the others), almost always a mistyped date.
STRAY_TIME_MAX_SHARE <- 0.05
STRAY_TIME_SPAN_RATIO <- 100
STRAY_TIME_FIT_WARNING <- paste0(
  "One or more times are far from the rest, so the fit covers a mostly empty record and may ",
  "mean little. Check the time column for a mistyped value.")
STRAY_TIME_WINDOWS_WARNING <- paste0(
  "One or more times are far from the rest, so many of the windows hold no data. Check the ",
  "time column for a mistyped value.")

has_stray_time <- function(times) {
  xs <- sort(times[is.finite(times)])
  n <- length(xs)
  if (n < 4) return(FALSE)
  others <- n - max(1, floor(STRAY_TIME_MAX_SHARE * n))
  i <- seq_len(n - others + 1)
  main <- min(xs[i + others - 1] - xs[i])
  main > 0 && xs[n] - xs[1] >= STRAY_TIME_SPAN_RATIO * main
}

# movinganalysis.js strayWindowWarnings: the windows left out, else that many hold no data; NULL
# for an ordinary record.
stray_window_warning <- function(valid_x, left_out) {
  if (left_out > 0) return(paste0(
    "One or more times are far from the rest, so ", format(left_out, scientific = FALSE),
    " windows that hold no data, in the empty stretch between them, were left out of the output. ",
    "Check the time column for a mistyped value."))
  if (has_stray_time(valid_x)) STRAY_TIME_WINDOWS_WARNING else NULL
}

# Port of MovingAnalysis.svelte movinganalysis over compute_moving_windows (see the Python
# port tp_movinganalysis).
tp_movinganalysis <- function(args, env) {
  x_in <- if (is.null(args$xIN)) -1 else args$xIN
  y_ins <- id_list(args$yIN)
  win <- if (is.null(args$windowSize)) NaN else .js_number(args$windowSize)
  step <- if (is.null(args$stepSize)) NaN else .js_number(args$stepSize)
  if (x_in == -1 || is.null(env$cols[[as.character(x_in)]]) || !length(y_ins) ||
      !isTRUE(win > 0) || !isTRUE(step > 0)) return(FALSE)
  x_col <- env$cols[[as.character(x_in)]]
  is_time <- identical(x_col$type, "time")
  t_all <- if (is_time) col_hours(x_col, env$cols, env$raw_data)
           else col_data(x_col, env$cols, env$raw_data)
  origin <- if (is_time) time_origin_ms(x_col, env$cols, env$raw_data) else NULL
  vx <- vapply(Filter(function(v) !.js_invalid(v), as.list(t_all)), .js_number, numeric(1))
  if (length(vx) < 3) return(FALSE)
  # A series of bin centres starts at the start of its first bin (binColumn.js), so its
  # windows sit where the raw series' do.
  bin_lead <- bin_series_lead(x_col, env$cols, min(vx))
  x_min <- min(vx) - bin_lead
  # Rolling NPCRA days on the clock (or a value of x): windows start on the first day boundary
  # at or after the first sample (MovingAnalysis.svelte, utils/npcraDays.js).
  npcra_period <- .num_or0(args$npcraPeriod)
  if (!(npcra_period > 0)) npcra_period <- 24
  day_origin <- if (identical(args$analysis, "npcra"))
    node_day_origin(args$npcraDayStart, args$npcraDayStartTime, x_col, env$cols, env$raw_data,
                    node = "Moving Analysis") else NULL
  first_start <- if (is.null(day_origin)) NULL else
    day_origin + ceiling((x_min - day_origin) / npcra_period - 1e-9) * npcra_period
  # Aligned windows: multiples of the step from x = 0 (number x) or local midnight (time x)
  # (movinganalysis.js WINDOW_START_ALIGNED); absent = "first" (saved sessions).
  if (is.null(first_start) && identical(args$windowStart, "aligned")) {
    align_origin <- node_day_origin("midnight", "00:00", x_col, env$cols, env$raw_data)
    if (!is.null(align_origin))
      first_start <- aligned_first_start(x_min, align_origin, step, sampling_step(vx))
  }
  if (is.null(first_start) && bin_lead > 0) first_start <- x_min
  plan <- moving_window_plan(vx, win, step, first_start)
  starts <- plan$starts
  if (!length(starts)) return(FALSE)
  node_warning("Moving Analysis", stray_window_warning(vx, plan$left_out))
  lab <- if (is.null(args$binLabel)) "center" else args$binLabel
  off <- if (lab == "start") 0 else if (lab == "end") win else win / 2
  bins <- starts + off
  keys <- moving_stat_keys(args)
  ids <- Filter(function(y) !is.null(env$cols[[as.character(y)]]), y_ins)
  if (!length(ids)) return(FALSE)
  # In clock time each window takes the offset in force at its centre when the record crosses
  # a daylight-saving change (decision 6).
  ref <- node_phase_reference(args, x_col, env$cols, env$raw_data, per_window = TRUE,
                              node = "Moving Analysis")
  phase <- list(recordStart = x_min, ref = ref,
                windowOffsetHours = if (is_time) window_clock_offsets(ref, starts + win / 2) else NULL,
                dayOrigin = day_origin, binLead = bin_lead)
  per_y <- compute_moving_windows(t_all, lapply(ids, function(y)
    col_data(env$cols[[as.character(y)]], env$cols, env$raw_data)), starts, win, keys, args, phase,
    labels = lapply(ids, function(y) if (length(ids) > 1) env$cols[[as.character(y)]]$name else ""))
  names(per_y) <- as.character(ids)
  # A bin finer than the data, else a period step finer than the fold bin: one notice for the
  # node, judged at the longest period tested (MovingAnalysis.svelte periodogramDataNotices).
  if (identical(args$analysis, "periodogram"))
    node_warning("Moving Analysis", periodogram_bin_notice(
      args$pgMethod %||% "Lomb-Scargle", vx, args$pgBinSize %||% 0.25, win, args$periodMax,
      args$periodStep %||% 0.1, hours = is_time))
  # Every window is windowSize long: one short-record warning for the node (Chi-squared).
  if (identical(args$analysis, "periodogram") && identical(args$pgMethod, "Chi-squared"))
    node_warning("Moving Analysis", chi_squared_short_record_warning(
      win, args$periodMax, hours = is_time, per_window = TRUE))
  # Rectangular-wave windows whose fitted curve does not reach its plateaus (plateauFit.js).
  if (identical(args$analysis, "rectfit"))
    for (y in ids)
      node_warning("Moving Analysis", rolling_rect_wave_plateau_warning(
        per_y[[as.character(y)]],
        if (length(ids) > 1) env$cols[[as.character(y)]]$name else ""))
  for (pp in args$preProcesses) {
    nm <- pp$processName
    if (is.null(nm) || !nzchar(nm)) next  # the app skips an empty slot too
    for (yk in names(per_y)) for (k in keys)
      per_y[[yk]][[k]] <- run_column_process(tolower(gsub(" ", "", nm)), per_y[[yk]][[k]],
        if (is.null(pp$processArgs)) list() else pp$processArgs, env$cols, env$raw_data)
  }
  mx <- out_id(args, "movex")
  if (mx != -1) {
    if (!is.null(origin)) set_col(env, env$cols, mx, origin + bins * 3600000, type = "time")
    else set_col(env, env$cols, mx, bins, type = "number")
    if (!is.null(env$cols[[as.character(mx)]])) env$cols[[as.character(mx)]]$bin_width <- win
    for (yk in names(per_y)) for (k in keys)
      set_col(env, env$cols, out_id(args, paste0(yk, "_", k)), per_y[[yk]][[k]], type = "number")
  }
  TRUE
}

# Parity surface mirroring the emitter's movingWindowsAdapter (see the Python port).
moving_windows <- function(times, values, opts = list()) {
  window <- .js_number(if (is.null(opts$windowSize)) 168 else opts$windowSize)
  step <- .js_number(if (is.null(opts$stepSize)) 24 else opts$stepSize)
  tt <- vapply(as.list(times), function(v) if (.js_invalid(v)) NaN else .js_number(v), numeric(1))
  yv <- vapply(as.list(values), function(v) if (.js_invalid(v)) NaN else .js_number(v), numeric(1))
  valid <- tt[is.finite(tt)]
  lo <- min(valid)
  starts <- moving_window_starts(valid, window, step)
  keys <- moving_stat_keys(opts)
  off <- opts$clockOffsetHours
  phase <- list(recordStart = lo,
                ref = if (!is.null(off)) list(clock = TRUE, offsetHours = off) else NULL)
  per <- compute_moving_windows(tt, list(yv), starts, window, keys, opts, phase)[[1]]
  c(list(starts = starts), per)
}

# ---------------------------------------------------------------------------
# GroupComparison
# ---------------------------------------------------------------------------
#
# Returns a RESULT OBJECT rather than writing output columns — the node feeds the UI, and
# nodeSpec.outputs is empty. The parity harness compares named fields instead of arrays,
# which is why its fixtures use the `tableProcessResult` kind.

gc_mean <- function(a) if (!length(a)) NA_real_ else mean(a)

# JS NON_FINITE_REASON: a NaN statistic is reported as not computable, never as p = 0.
GC_NON_FINITE_REASON <- paste0("The test statistic could not be computed: a group contains ",
                               "a non-finite value.")

gc_sample_variance <- function(a) {
  if (length(a) < 2) return(NA_real_)
  sum((a - mean(a))^2) / (length(a) - 1)
}

gc_sample_std <- function(a) {
  v <- gc_sample_variance(a)
  if (is.finite(v)) sqrt(v) else NA_real_
}

gc_p_upper_from_f <- function(f, df1, df2) {
  if (!is.finite(f) || !is.finite(df1) || !is.finite(df2)) return(NA_real_)
  if (df1 <= 0 || df2 <= 0 || f < 0) return(NA_real_)
  pf(f, df1, df2, lower.tail = FALSE)
}

# Bucket y by group label, keeping FIRST-APPEARANCE order (the JS builds a Map, which
# preserves insertion order). Sorting instead would silently relabel "group 1" and "group 2"
# in the reported difference, flipping its sign.
gc_build_groups <- function(group_data, y_data) {
  n <- length(y_data)
  order_ <- character(0); buckets <- list()
  for (i in seq_len(n)) {
    g_raw <- if (i <= length(group_data)) group_data[[i]] else NULL
    y_raw <- y_data[[i]]
    # A missing label (NA, "", NaN or "NaN") is not a group and a missing value (house rule)
    # is not a zero: both rows are dropped (JS isMissingCategory / isInvalidValue). +-Inf is
    # a value, as in the JS, and makes the test statistic non-computable below.
    if (is.null(g_raw) || length(g_raw) != 1 || isTRUE(is_missing_category(g_raw))) next
    if (.js_invalid(y_raw)) next
    yv <- .js_number(y_raw)
    g <- js_string(g_raw)
    if (!(g %in% order_)) { order_ <- c(order_, g); buckets[[g]] <- numeric(0) }
    buckets[[g]] <- c(buckets[[g]], yv)
  }
  lapply(order_, function(nm) {
    v <- buckets[[nm]]
    list(name = nm, values = v, n = length(v), mean = gc_mean(v), sd = gc_sample_std(v))
  })
}

# Welch's t-test: unequal variances assumed, with the Welch-Satterthwaite df. NOT Student's
# pooled test — using the pooled form here would report a different df and p on unequal ns,
# which is the common case for group comparisons.
gc_welch_t_test <- function(a, b, alpha = 0.05) {
  n1 <- a$n; n2 <- b$n
  if (n1 < 2 || n2 < 2) {
    return(list(valid = FALSE, reason = "Each group needs at least 2 valid values for a t-test."))
  }
  if (!is.finite(a$mean) || !is.finite(b$mean)) {
    return(list(valid = FALSE, t = NaN, pValue = NaN, reason = GC_NON_FINITE_REASON))
  }
  v1 <- gc_sample_variance(a$values); v2 <- gc_sample_variance(b$values)
  aa <- v1 / n1; bb <- v2 / n2
  se <- sqrt(aa + bb)
  diff <- a$mean - b$mean
  if (!is.finite(se) || se < 0) {
    return(list(valid = FALSE, reason = "Unable to compute standard error for t-test."))
  }
  t <- if (se == 0) { if (diff == 0) 0 else Inf } else diff / se
  df_den <- (aa * aa) / (n1 - 1) + (bb * bb) / (n2 - 1)
  df <- if (df_den == 0) (n1 + n2 - 2) else (aa + bb)^2 / df_den
  # p from t^2 on F(1, df): identical to the two-sided t p-value, and matches the JS, which
  # has an F CDF to hand but not a t one.
  p_value <- if (is.finite(t)) gc_p_upper_from_f(t * t, 1, df) else 0
  t_crit <- if (is.finite(df)) qt(1 - alpha / 2, df) else NA_real_
  ci_half <- if (is.finite(t_crit) && is.finite(se)) t_crit * se else NA_real_
  # Cohen's d on the pooled SD (GroupComparison.svelte welchTTest), the effect size the node's
  # effectSize port reports for the t-test. It was missing here, so that port read NaN in R.
  pooled_den <- n1 + n2 - 2
  pooled_var <- if (pooled_den > 0) ((n1 - 1) * v1 + (n2 - 1) * v2) / pooled_den else NaN
  cohen_d <- if (is.finite(pooled_var) && pooled_var > 0) diff / sqrt(pooled_var) else NaN
  list(valid = TRUE, difference = diff, t = t, df = df, pValue = p_value,
       se = se, ciLow = diff - ci_half, ciHigh = diff + ci_half, cohenD = cohen_d)
}

gc_one_way_anova <- function(groups) {
  usable <- Filter(function(g) g$n > 0, groups)
  k <- length(usable)
  if (k < 2) return(list(valid = FALSE, reason = "ANOVA needs at least 2 non-empty groups."))
  n_total <- sum(vapply(usable, function(g) g$n, numeric(1)))
  if (n_total <= k) {
    return(list(valid = FALSE,
                reason = "ANOVA needs at least one group with more than 1 value."))
  }
  grand_mean <- sum(vapply(usable, function(g) g$mean * g$n, numeric(1))) / n_total
  ss_between <- sum(vapply(usable, function(g) g$n * (g$mean - grand_mean)^2, numeric(1)))
  ss_within <- sum(vapply(usable, function(g) sum((g$values - g$mean)^2), numeric(1)))
  df_between <- k - 1
  df_within <- n_total - k
  ms_between <- ss_between / df_between
  ms_within <- ss_within / df_within
  f <- if (is.nan(ms_within)) NaN
       else if (ms_within == 0) { if (ms_between == 0) 0 else Inf } else ms_between / ms_within
  if (is.nan(f)) return(list(valid = FALSE, f = NaN, pValue = NaN, reason = GC_NON_FINITE_REASON))
  list(valid = TRUE, f = f, ssBetween = ss_between, ssWithin = ss_within,
       dfBetween = df_between, dfWithin = df_within,
       msBetween = ms_between, msWithin = ms_within,
       etaSquared = if ((ss_between + ss_within) > 0) ss_between / (ss_between + ss_within) else NA_real_,
       # f = Inf only when ms_within == 0 and the means differ: p = 0 is its limit.
       pValue = if (is.finite(f)) gc_p_upper_from_f(f, df_between, df_within) else 0)
}

# 'auto' picks by GROUP COUNT, not by a normality test: two groups get a t-test, more get
# ANOVA. An explicitly requested method that does not suit the group count returns NULL
# rather than silently falling back to one that does.
# ---- Paired tests (utils/pairedTests.js; Python paired_t_test, wilcoxon_signed_rank): the
# Compare groups node's "paired" design. Two columns of matched rows; the difference is first
# minus second; a pair with a missing value in either column is dropped. Written out rather
# than calling t.test / wilcox.test so the result carries the same fields as the app (d_z, the
# rank-biserial r, the counts); the JS tests pin the numbers to those two R functions.
WILCOXON_EXACT_MAX_N <- 50  # wilcox.test: exact p for fewer than 50 non-zero differences

paired_differences <- function(a, b) {
  a <- as.list(a); b <- as.list(b)
  rows <- max(length(a), length(b))
  xs <- numeric(0); ys <- numeric(0)
  for (i in seq_len(rows)) {
    av <- if (i <= length(a)) a[[i]] else NULL
    bv <- if (i <= length(b)) b[[i]] else NULL
    if (.js_invalid(av) || .js_invalid(bv)) next
    xs <- c(xs, .js_number(av)); ys <- c(ys, .js_number(bv))
  }
  list(x = xs, y = ys, diffs = xs - ys, nPairs = length(xs), nDropped = rows - length(xs))
}

paired_t_test <- function(a, b, alpha = 0.05) {
  pd <- paired_differences(a, b)
  d <- pd$diffs; n <- pd$nPairs
  if (n < 2) {
    return(list(valid = FALSE, nPairs = n, nDropped = pd$nDropped, reason = sprintf(
      "A paired t-test needs at least 2 complete pairs (found %d).", n)))
  }
  mean_diff <- sum(d) / n
  sd_diff <- sqrt(sum((d - mean_diff)^2) / (n - 1))
  se <- sd_diff / sqrt(n)
  if (!is.finite(mean_diff) || !is.finite(se)) {
    return(list(valid = FALSE, nPairs = n, nDropped = pd$nDropped, t = NaN, pValue = NaN,
                reason = paste0("The test statistic could not be computed: a column contains ",
                                "a non-finite value.")))
  }
  df <- n - 1
  t <- if (se == 0) { if (mean_diff == 0) 0 else sign(mean_diff) * Inf } else mean_diff / se
  p_value <- if (is.finite(t)) gc_p_upper_from_f(t * t, 1, df) else 0
  half <- qt(1 - alpha / 2, df) * se
  list(valid = TRUE, t = t, df = df, pValue = p_value, difference = mean_diff,
       sdDiff = sd_diff, seDiff = se, ciLow = mean_diff - half, ciHigh = mean_diff + half,
       dz = if (sd_diff > 0) mean_diff / sd_diff else NaN,
       nPairs = n, nDropped = pd$nDropped)
}

# 2 P(V <= min(V, M - V)), at most 1, from the count of subsets of 1..n with each sum (the same
# passes as the JS and Python; psignrank gives the same number).
wilcoxon_signed_rank_exact_p <- function(v, n) {
  if (n < 1 || n >= 53) return(NaN)
  total <- n * (n + 1) / 2
  if (!(v >= 0 && v <= total)) return(NaN)
  lo <- min(v, total - v)
  k <- round(lo)
  if (abs(lo - k) > 1e-7) return(NaN)
  counts <- numeric(k + 1); counts[1] <- 1
  for (i in seq_len(n)) {
    if (k >= i) for (j in k:i) counts[j + 1] <- counts[j + 1] + counts[j - i + 1]
  }
  min(1, 2 * sum(counts) / 2^n)
}

wilcoxon_signed_rank <- function(a, b) {
  pd <- paired_differences(a, b)
  d <- pd$diffs
  if (pd$nPairs < 1) {
    return(list(valid = FALSE, nPairs = pd$nPairs, nDropped = pd$nDropped, reason =
      "The Wilcoxon signed-rank test needs at least 1 complete pair (found 0)."))
  }
  if (any(!is.finite(d))) {
    return(list(valid = FALSE, nPairs = pd$nPairs, nDropped = pd$nDropped, v = NaN, pValue = NaN,
                reason = paste0("The test statistic could not be computed: a column contains ",
                                "a non-finite value.")))
  }
  nz <- d[d != 0]
  n_zeros <- length(d) - length(nz)
  n <- length(nz)
  if (n == 0) {
    return(list(valid = FALSE, nPairs = pd$nPairs, nDropped = pd$nDropped, nZeros = n_zeros,
                reason = "Every difference is zero, so there is nothing to rank."))
  }
  rt <- gc_rank_with_ties(abs(nz))
  v <- sum(rt$ranks[nz > 0])
  total <- n * (n + 1) / 2
  has_ties <- length(rt$tieCounts) > 0
  sigma <- sqrt(n * (n + 1) * (2 * n + 1) / 24 - sum(rt$tieCounts^3 - rt$tieCounts) / 48)
  centred <- v - total / 2
  z <- if (sigma > 0) (centred - sign(centred) * 0.5) / sigma else 0
  p_method <- if (n < WILCOXON_EXACT_MAX_N && !has_ties && n_zeros == 0) "exact" else "asymptotic"
  p <- if (p_method == "exact") wilcoxon_signed_rank_exact_p(v, n)
       else pchisq(z * z, 1, lower.tail = FALSE)
  list(valid = TRUE, v = v, vMinus = total - v, z = z, pValue = p, pMethod = p_method,
       rankBiserial = 2 * v / total - 1, medianDifference = stats::median(d),
       nPairs = pd$nPairs, nDropped = pd$nDropped, nUsed = n, nZeros = n_zeros,
       hasTies = has_ties)
}

# GroupComparison.svelte runPairedComparison: exactly two y columns of matched rows.
gc_run_paired <- function(y_ins, paired_method, alpha, env) {
  wired <- Filter(Negate(is.null), lapply(y_ins, function(y) {
    if (is.null(y) || y == -1) NULL else env$cols[[as.character(y)]]
  }))
  if (length(wired) != 2) {
    return(list(valid = FALSE, design = "paired", columnName = "Paired columns", reason = sprintf(
      "The paired design needs exactly 2 value columns, one row per subject (found %d).",
      length(wired))))
  }
  a <- col_data(wired[[1]], env$cols, env$raw_data)
  b <- col_data(wired[[2]], env$cols, env$raw_data)
  res <- if (identical(paired_method, "wilcoxon")) wilcoxon_signed_rank(a, b)
         else paired_t_test(a, b, alpha)
  pd <- paired_differences(a, b)
  nm <- function(c1, i) if (is.null(c1$name)) as.character(y_ins[[i]]) else c1$name
  grp <- function(name, v) list(name = name, values = v, n = length(v), mean = gc_mean(v),
                                sd = gc_sample_std(v))
  names <- gc_unique_group_names(c(nm(wired[[1]], 1), nm(wired[[2]], 2)))
  c(res, list(design = "paired",
              test = if (identical(paired_method, "wilcoxon")) "Wilcoxon signed-rank"
                     else "Paired t-test",
              columnName = paste(names[1], "-", names[2]),
              groupCount = 2, nTotal = res$nPairs,
              groups = list(grp(names[1], pd$x), grp(names[2], pd$y))))
}

# JS uniqueGroupNames: duplicate group labels get the app's "(n)" suffix ("phase", "phase (2)").
gc_unique_group_names <- function(names) {
  out <- character(length(names))
  for (i in seq_along(names)) {
    k <- sum(names[seq_len(i)] == names[i])
    out[i] <- if (k == 1) names[i] else sprintf("%s (%d)", names[i], k)
  }
  out
}

# --- Permutation test of group labels (utils/labelPermutation.js; Python label_permutation_test)
# Each subject keeps its value; only the labels move. Two groups: the difference in means (first
# minus second), two-sided on its absolute value; three or more: the one-way F, ranked by the
# between-group SS. Exact over every labelling when there are no more than nPermutations, else
# nPermutations seeded Fisher-Yates shuffles (the app's exact draws, seeded_rng) and
# p = (b + 1) / (m + 1) (Phipson and Smyth 2010). A tie within a relative 1e-9 counts.
DEFAULT_LABEL_PERMUTATIONS <- 9999
DEFAULT_LABEL_PERMUTATION_SEED <- 12345

# A permutation setting as the app reads it: missing (NULL, "") is NaN (the default).
.lp_num <- function(v) {
  if (is.null(v) || (is.list(v) && !length(v))) return(NaN)
  if (is.character(v) && length(v) == 1 && !nzchar(v)) return(NaN)
  .js_number(v)
}

# labelPermutation.js countLabellings: N! / (n1! n2! ...), rounded from logs as the app.
count_labellings <- function(sizes) {
  total <- 0; lc <- 0
  for (n in sizes) {
    if (n >= 1) for (i in seq_len(n)) lc <- lc + log(total + i) - log(i)
    total <- total + n
  }
  js_round(exp(lc))
}

# labelPermutation.js minAttainableP: the smallest p any data can give.
min_attainable_p <- function(sizes) {
  swaps <- prod(vapply(as.numeric(table(sizes)), factorial, numeric(1)))
  min(1, swaps / count_labellings(sizes))
}

label_permutation_test <- function(groups, n_permutations = DEFAULT_LABEL_PERMUTATIONS,
                                   seed = DEFAULT_LABEL_PERMUTATION_SEED) {
  fail <- function(reason) list(valid = FALSE, reason = reason, statistic = NaN,
                                statisticName = "", pValue = NaN, exact = FALSE,
                                nLabellings = NaN, nPermutations = 0, minP = NaN)
  n_perm <- .lp_num(n_permutations)
  n_perm <- if (is.finite(n_perm) && n_perm != 0) max(1, floor(n_perm))
            else DEFAULT_LABEL_PERMUTATIONS
  sd <- .lp_num(seed)
  if (!is.finite(sd)) sd <- DEFAULT_LABEL_PERMUTATION_SEED
  gs <- lapply(groups, function(g) vapply(as.list(g), .js_number, numeric(1)))
  if (length(gs) < 2 || any(vapply(gs, length, numeric(1)) == 0))
    return(fail("A permutation test needs at least 2 groups, each with at least one value."))
  if (any(!is.finite(unlist(gs))))
    return(fail("The permutation test cannot rank a non-finite value; a group contains one."))
  k <- length(gs)
  sizes <- vapply(gs, length, numeric(1))
  pooled <- unlist(gs)
  N <- length(pooled)
  seq_sum <- function(xs) { acc <- 0; for (x in xs) acc <- acc + x; acc }
  total <- seq_sum(pooled)
  two <- k == 2
  stat <- function(sums) {
    if (two) return(sums[1] / sizes[1] - (total - sums[1]) / sizes[2])
    ssb <- 0
    for (g in seq_len(k)) ssb <- ssb + sums[g] * sums[g] / sizes[g]
    ssb - total * total / N
  }
  ext <- function(v) if (two) abs(v) else v
  obs_sums <- vapply(gs, seq_sum, numeric(1))
  observed <- stat(obs_sums)
  obs_ext <- ext(observed)
  at_least <- function(v) {
    e <- ext(v)
    e >= obs_ext - 1e-9 * max(abs(obs_ext), abs(e), 1e-300)
  }
  reported <- observed
  if (!two) {
    ssw <- 0
    for (i in seq_len(k)) {
      m <- obs_sums[i] / sizes[i]
      for (v in gs[[i]]) ssw <- ssw + (v - m) * (v - m)
    }
    df_b <- k - 1; df_w <- N - k
    reported <- if (df_w > 0 && ssw == 0) (if (observed > 0) Inf else 0)
                else if (df_w > 0) observed / df_b / (ssw / df_w) else NaN
  }
  n_lab <- count_labellings(sizes)
  extreme <- 0; count <- 0
  exact <- n_lab <= n_perm
  if (exact) {
    sums <- numeric(k); used <- logical(N)
    recurse <- function(g) {
      if (g == k) {
        rest <- total
        if (g > 1) for (h in seq_len(g - 1)) rest <- rest - sums[h]
        sums[g] <<- rest
        count <<- count + 1
        if (at_least(stat(sums))) extreme <<- extreme + 1
        return(invisible(NULL))
      }
      pick <- function(start, left, acc) {
        if (left == 0) { sums[g] <<- acc; recurse(g + 1); return(invisible(NULL)) }
        if (start <= N - left + 1) for (i in start:(N - left + 1)) {
          if (used[i]) next
          used[i] <<- TRUE
          pick(i + 1, left - 1, acc + pooled[i])
          used[i] <<- FALSE
        }
      }
      pick(1, sizes[g], 0)
    }
    recurse(1)
  } else {
    rng <- seeded_rng(sd)
    arr <- pooled
    ends <- cumsum(sizes); starts <- ends - sizes + 1
    for (r in seq_len(n_perm)) {
      for (i in (N - 1):1) {
        j <- floor(rng() * (i + 1))
        tmp <- arr[i + 1]; arr[i + 1] <- arr[j + 1]; arr[j + 1] <- tmp
      }
      sums <- vapply(seq_len(k), function(g) seq_sum(arr[starts[g]:ends[g]]), numeric(1))
      if (at_least(stat(sums))) extreme <- extreme + 1
    }
    count <- n_perm
  }
  list(valid = TRUE, reason = "", statistic = reported,
       statisticName = if (two) "difference in means" else "F",
       pValue = if (exact) extreme / count else (extreme + 1) / (count + 1),
       exact = exact, nLabellings = n_lab, nPermutations = count,
       minP = if (exact) min_attainable_p(sizes) else 1 / (count + 1))
}

# GroupComparison.svelte permutationComparison (Python _gc_permutation_comparison).
gc_permutation_comparison <- function(groups, perm, alpha = 0.05, post_hoc_enabled = TRUE) {
  n_perm <- .lp_num(perm$nPermutations)
  if (!(is.finite(n_perm) && n_perm != 0)) n_perm <- DEFAULT_LABEL_PERMUTATIONS
  sd <- .lp_num(perm$seed)
  if (!is.finite(sd)) sd <- DEFAULT_LABEL_PERMUTATION_SEED
  r <- label_permutation_test(lapply(groups, function(g) g$values), n_perm, sd)
  if (!isTRUE(r$valid)) return(list(valid = FALSE, reason = r$reason))
  out <- list(valid = TRUE, permStatistic = r$statistic, pValue = r$pValue, pExact = r$exact,
              nLabellings = r$nLabellings, nPermutations = r$nPermutations, permSeed = sd,
              minP = r$minP)
  if (length(groups) == 2) {
    base <- gc_welch_t_test(groups[[1]], groups[[2]], alpha)
    out$difference <- r$statistic
    out$cohenD <- if (is.null(base$cohenD)) NaN else base$cohenD
  } else {
    base <- gc_one_way_anova(groups)
    out$etaSquared <- if (is.null(base$etaSquared)) NaN else base$etaSquared
    if (post_hoc_enabled) {
      pairs <- list()
      for (i in seq_len(length(groups) - 1)) for (j in (i + 1):length(groups)) {
        pr <- label_permutation_test(list(groups[[i]]$values, groups[[j]]$values), n_perm, sd)
        pairs[[length(pairs) + 1]] <- list(
          groupA = groups[[i]]$name, groupB = groups[[j]]$name, diff = pr$statistic,
          statistic = pr$statistic, pValue = pr$pValue,
          pMethod = if (isTRUE(pr$exact)) "permutation-exact" else "permutation-random")
      }
      out$postHoc <- lapply(gc_holm_adjust(pairs),
                            function(p) { p$significant <- isTRUE(p$pAdjusted < alpha); p })
    }
  }
  out
}

gc_resolve_method <- function(requested, groups_count) {
  if (identical(requested, "ttest")) return(if (groups_count == 2) "ttest" else NULL)
  if (identical(requested, "anova")) return(if (groups_count >= 2) "anova" else NULL)
  if (identical(requested, "mannwhitney")) return(if (groups_count == 2) "mannwhitney" else NULL)
  if (identical(requested, "kruskal")) return(if (groups_count >= 2) "kruskal" else NULL)
  if (identical(requested, "permutation")) return(if (groups_count >= 2) "permutation" else NULL)
  if (groups_count == 2) "ttest" else if (groups_count > 2) "anova" else NULL
}

gc_run_selected <- function(groups, chosen, alpha, post_hoc_enabled = TRUE, perm = list()) {
  if (is.null(chosen)) {
    return(list(valid = FALSE, groups = groups,
                reason = "Need at least 2 groups with data for comparison."))
  }
  if (identical(chosen, "permutation")) {
    r <- gc_permutation_comparison(groups, perm, alpha, post_hoc_enabled)
    return(c(list(test = "Permutation (labels)", groupCount = length(groups),
                  nTotal = sum(vapply(groups, function(g) g$n, numeric(1))),
                  groups = list(groups)), r))
  }
  if (identical(chosen, "ttest")) {
    r <- gc_welch_t_test(groups[[1]], groups[[2]], alpha)
    return(c(list(test = "Welch t-test", groupCount = length(groups),
                  nTotal = groups[[1]]$n + groups[[2]]$n, groups = list(groups)), r))
  }
  if (identical(chosen, "anova")) {
    r <- gc_one_way_anova(groups)
    # The post-hoc table only when the node's switch is on (GroupComparison.svelte
    # runSelectedComparison: `postHocEnabled && aRes.valid && groups.length > 2`).
    ph <- if (post_hoc_enabled && isTRUE(r$valid) && length(groups) > 2)
      gc_tukey_kramer_post_hoc(groups, r$msWithin, r$dfWithin, alpha) else list()
    r$postHoc <- ph
    return(c(list(test = "One-way ANOVA", groupCount = length(groups),
                  nTotal = sum(vapply(groups, function(g) g$n, numeric(1))),
                  groups = list(groups)), r))
  }
  if (identical(chosen, "mannwhitney")) {
    r <- gc_mann_whitney_two_groups(groups[[1]], groups[[2]])
    return(c(list(test = "Mann-Whitney U", groupCount = length(groups),
                  nTotal = groups[[1]]$n + groups[[2]]$n, groups = list(groups)), r))
  }
  r <- gc_kruskal_wallis(groups)
  r$postHoc <- if (post_hoc_enabled && isTRUE(r$valid) && length(groups) > 2)
    gc_pairwise_mann_whitney(groups, alpha) else list()
  c(list(test = "Kruskal-Wallis", groupCount = length(groups),
         nTotal = sum(vapply(groups, function(g) g$n, numeric(1))), groups = list(groups)), r)
}

# ---- Rank-based tests (GroupComparison.svelte mannWhitneyTwoGroups, kruskalWallis,
# pairwiseMannWhitney; Python _gc_*). Ported 2026-10-26 with the exact Mann-Whitney p (STAT-28).

# Average ranks and the sizes of the tied runs (runs of 1 left out), as JS rankWithTies.
gc_rank_with_ties <- function(values) {
  v <- as.numeric(values)
  tc <- table(v)
  list(ranks = rank(v, ties.method = "average"), tieCounts = as.numeric(tc[tc > 1]))
}

# mannWhitneyExact.js mannWhitneyUsesExact: wilcox.test's own default (exact = NULL), exact when
# both samples have fewer than 50 values and there are no ties.
MW_EXACT_BELOW_N <- 50
.mw_uses_exact <- function(n1, n2, has_ties) {
  if (!(n1 >= 1 && n2 >= 1)) return(FALSE)
  if (n1 >= MW_EXACT_BELOW_N || n2 >= MW_EXACT_BELOW_N) return(FALSE)
  !has_ties
}

# mannWhitneyExact.js mannWhitneyExactP: 2 P(U <= min(U1, U2)), capped at 1, from the Gaussian
# binomial generating function prod (1 - q^(n+i)) / (1 - q^i) (Mann and Whitney 1947; Andrews
# 1976 ch. 3), the same float passes as the JS. pwilcox() gives the same distribution.
.mw_exact_p <- function(u, n1, n2) {
  if (!(n1 >= 1 && n2 >= 1)) return(NaN)
  mn <- n1 * n2
  if (!(u >= 0 && u <= mn)) return(NaN)
  lo <- min(u, mn - u)
  k <- round(lo)
  if (abs(lo - k) > 1e-7) return(NaN)
  m <- min(n1, n2); n <- max(n1, n2)
  cc <- numeric(k + 1); cc[1] <- 1
  for (i in seq_len(m)) {
    shift <- n + i
    if (k >= shift) for (j in k:shift) cc[j + 1] <- cc[j + 1] - cc[j - shift + 1]
    if (k >= i) for (j in i:k) cc[j + 1] <- cc[j + 1] + cc[j - i + 1]
  }
  # Summed left to right in doubles, as the JS does (sum() accumulates in long double, which
  # would differ in the last bit).
  cdf <- 0
  for (v in cc) cdf <- cdf + v
  total <- 1
  for (i in seq_len(m)) total <- (total * (n + i)) / i
  min(1, 2 * cdf / total)
}

gc_mann_whitney_two_groups <- function(a, b) {
  n1 <- a$n; n2 <- b$n
  if (n1 < 1 || n2 < 1) return(list(valid = FALSE, reason = "Mann-Whitney needs data in both groups."))
  rt <- gc_rank_with_ties(c(a$values, b$values))
  u1 <- sum(rt$ranks[seq_len(n1)]) - n1 * (n1 + 1) / 2
  u <- min(u1, n1 * n2 - u1)
  n <- n1 + n2
  tie_term <- sum(rt$tieCounts^3 - rt$tieCounts)
  sigma <- sqrt(max(0, n1 * n2 * (n + 1 - tie_term / (n * (n - 1))) / 12))
  mean_u <- n1 * n2 / 2
  cc <- if (u > mean_u) 0.5 else -0.5
  z <- if (sigma > 0) (u - mean_u - cc) / sigma else 0
  p_method <- if (.mw_uses_exact(n1, n2, length(rt$tieCounts) > 0)) "exact" else "asymptotic"
  p <- if (p_method == "exact") .mw_exact_p(u, n1, n2) else pchisq(z * z, 1, lower.tail = FALSE)
  list(valid = TRUE, u = u, z = z, pValue = p, pMethod = p_method,
       rEffect = abs(z) / sqrt(n), n1 = n1, n2 = n2)
}

gc_kruskal_wallis <- function(groups) {
  usable <- Filter(function(g) g$n > 0, groups)
  if (length(usable) < 2) {
    return(list(valid = FALSE, reason = "Kruskal-Wallis needs at least 2 non-empty groups."))
  }
  vals <- unlist(lapply(usable, function(g) g$values))
  lab <- unlist(lapply(seq_along(usable), function(i) rep(i, usable[[i]]$n)))
  n <- length(vals)
  if (n <= length(usable)) {
    return(list(valid = FALSE,
                reason = "Kruskal-Wallis needs at least one group with more than one value."))
  }
  rt <- gc_rank_with_ties(vals)
  h <- 0
  for (i in seq_along(usable)) {
    rg <- sum(rt$ranks[lab == i])
    h <- h + rg * rg / usable[[i]]$n
  }
  h <- (12 / (n * (n + 1))) * h - 3 * (n + 1)
  tie_correction <- 1 - sum(rt$tieCounts^3 - rt$tieCounts) / (n^3 - n)
  if (tie_correction <= 0) tie_correction <- 1
  hc <- h / tie_correction
  df <- length(usable) - 1
  # Tomczak and Tomczak (2014) epsilon-squared, H / (n - 1), as rcompanion::epsilonSquared.
  list(valid = TRUE, h = hc, df = df, pValue = pchisq(hc, df, lower.tail = FALSE),
       epsilonSquared = hc / (n - 1), nTotal = n)
}

# JS holmAdjust: Holm via p_adjust (R p.adjust "holm"); a non-finite p is NA adjusted and left
# out of n (review STAT-U6: it used to be read as 1 and counted in n).
gc_holm_adjust <- function(pairs) {
  if (!length(pairs)) return(pairs)
  adj <- p_adjust(lapply(pairs, function(p) p$pValue), "holm")$adjusted
  for (i in seq_along(pairs)) pairs[[i]]$pAdjusted <- adj[i]
  pairs
}

gc_pairwise_mann_whitney <- function(groups, alpha = 0.05) {
  pairs <- list()
  k <- length(groups)
  if (k >= 2) for (i in seq_len(k - 1)) for (j in (i + 1):k) {
    m <- gc_mann_whitney_two_groups(groups[[i]], groups[[j]])
    if (!isTRUE(m$valid)) next
    pairs[[length(pairs) + 1]] <- list(groupA = groups[[i]]$name, groupB = groups[[j]]$name,
                                       statistic = m$u, pValue = m$pValue,
                                       pMethod = m$pMethod, effect = m$rEffect)
  }
  lapply(gc_holm_adjust(pairs), function(p) { p$significant <- isTRUE(p$pAdjusted < alpha); p })
}

compute_group_comparison <- function(args, env) {
  x_in <- args$xIN
  y_ins <- args$yIN
  if (!is.list(y_ins)) y_ins <- if (!is.null(y_ins) && y_ins != -1) list(y_ins) else list()
  y_ins <- unlist(y_ins, use.names = FALSE)
  group_col <- if (!is.null(x_in) && x_in != -1) env$cols[[as.character(x_in)]] else NULL
  mode <- if (is.null(args$method)) "auto" else args$method
  alpha <- suppressWarnings(as.numeric(if (is.null(args$alpha)) 0.05 else args$alpha))
  if (length(alpha) != 1 || !is.finite(alpha)) alpha <- 0.05
  # `argsIN.postHocEnabled !== false`: only an explicit false turns the post-hoc off.
  post_hoc <- !identical(args$postHocEnabled, FALSE)
  perm <- list(nPermutations = args$nPermutations, seed = args$permSeed)

  # Paired design: two y columns of matched rows (the group column is not used).
  if (identical(args$design, "paired")) {
    comp <- gc_run_paired(y_ins, if (identical(args$pairedMethod, "wilcoxon")) "wilcoxon"
                                 else "pairedt", alpha, env)
    return(list(result = list(multiY = comp), anyValid = isTRUE(comp$valid)))
  }

  # Boxplot-like fallback: several Y columns and NO group column means each column IS a group.
  if (is.null(group_col) && length(y_ins) > 1) {
    groups <- lapply(y_ins, function(y) {
      c1 <- env$cols[[as.character(y)]]
      v <- .present_numbers(col_data(c1, env$cols, env$raw_data))
      list(name = if (is.null(c1$name)) as.character(y) else c1$name,
           values = v, n = length(v), mean = gc_mean(v), sd = gc_sample_std(v))
    })
    unique_names <- gc_unique_group_names(vapply(groups, function(g) g$name, ""))
    for (i in seq_along(groups)) groups[[i]]$name <- unique_names[i]
    comp <- gc_run_selected(groups, gc_resolve_method(mode, length(groups)), alpha, post_hoc,
                            perm)
    return(list(result = list(multiY = comp), anyValid = isTRUE(comp$valid)))
  }
  if (is.null(group_col) || !length(y_ins)) {
    return(list(result = list(), anyValid = FALSE))
  }

  group_data <- col_data(group_col, env$cols, env$raw_data)
  out <- list(); any_valid <- FALSE
  for (y_id in y_ins) {
    yk <- as.character(y_id)
    if (is.null(env$cols[[yk]])) next
    groups <- gc_build_groups(group_data, col_data(env$cols[[yk]], env$cols, env$raw_data))
    groups <- Filter(function(g) g$n > 0, groups)
    comp <- gc_run_selected(groups, gc_resolve_method(mode, length(groups)), alpha, post_hoc,
                            perm)
    nm <- env$cols[[yk]]$name
    out[[yk]] <- c(list(columnName = if (is.null(nm)) yk else nm), comp)
    if (isTRUE(comp$valid)) any_valid <- TRUE
  }
  list(result = out, anyValid = any_valid)
}

# GroupComparison.svelte writeGroupComparisonMetrics (Python: _gc_write_metrics): the scalar
# metric ports, one value per y input in yIN order (one in the no-group multi-Y mode): the
# test's statistic (t / F / U / H / V), its p and the effect size that belongs with that test.
.gc_write_metrics <- function(args, env, result) {
  ids <- c(out_id(args, "statistic"), out_id(args, "pvalue"), out_id(args, "effectSize"))
  if (all(ids == -1)) return(invisible(NULL))
  num1 <- function(v) if (is.numeric(v) && length(v) == 1) as.numeric(v) else NULL
  statistic_of <- function(c) {
    for (k in c("t", "f", "u", "h", "v", "permStatistic")) if (!is.null(c[[k]])) return(as.numeric(c[[k]]))
    NaN
  }
  effect_of <- function(c) {
    for (k in c("cohenD", "etaSquared", "rEffect", "epsilonSquared", "dz", "rankBiserial")) {
      v <- num1(c[[k]])
      if (!is.null(v) && is.finite(v)) return(v)
    }
    NaN
  }
  p_of <- function(c) { v <- num1(c$pValue); if (is.null(v)) NaN else v }
  chosen <- if (!is.null(result$multiY)) list(result$multiY)
            else lapply(id_list(args$yIN), function(y) result[[as.character(y)]])
  set_col(env, env$cols, ids[1], vapply(chosen, statistic_of, numeric(1)), type = "number")
  set_col(env, env$cols, ids[2], vapply(chosen, p_of, numeric(1)), type = "number")
  set_col(env, env$cols, ids[3], vapply(chosen, effect_of, numeric(1)), type = "number")
}

# The validity flag, and the metric ports (statistic, pvalue, effectSize) as the app writes
# them. The app returns before writing them only when there is neither a group column nor a
# multi-Y comparison (or no y at all).
tp_groupcomparison <- function(args, env) {
  gc <- compute_group_comparison(args, env)
  x_in <- args$xIN
  has_group <- !is.null(x_in) && x_in != -1 && !is.null(env$cols[[as.character(x_in)]])
  if (!is.null(gc$result$multiY) || (has_group && length(id_list(args$yIN)))) {
    .gc_write_metrics(args, env, gc$result)
  }
  isTRUE(gc$anyValid)
}

# ---------------------------------------------------------------------------
# Deterministic source nodes
# ---------------------------------------------------------------------------
#
# SequenceColumn and BlankColumn look like "generator" nodes and are NOT: neither draws from
# a PRNG. A sequence is start + i*step and a blank column is a constant fill, so both
# reproduce exactly in any language. Random and SimulatedData do draw, from the app's seeded
# minstd stream (seeded_rng), and are ported below (C10).

# ---------------------------------------------------------------------------
# Random and SimulatedData (C10): the two nodes that draw from the app's seeded generator.
# ---------------------------------------------------------------------------
#
# Both draw from the minstd-shuffle stream (seeded_rng, the exact port of the app's), so the
# values are the app's. As in the Python port (tp_random, tp_simulateddata).

# JS Number(args[[key]]): a missing key is undefined, so NaN; a saved null is 0.
.js_arg_number <- function(args, key) if (key %in% names(args)) .js_number(args[[key]]) else NaN

# Number(x.toFixed(digits)) for any x (toFixed prints a non-finite or huge x as String(x)).
.js_round_fixed <- function(x, digits) {
  if (!is.finite(x) || abs(x) >= 1e21) x else .js_to_fixed_number(x, digits)
}

# Random.svelte makeDistributionGenerator: the chosen distribution behind one minstd stream
# (createSeededRNG's seed rule: a non-numeric seed is 1), drawn as the @stdlib factories draw.
.random_generator <- function(args) {
  rng <- seeded_rng(.js_arg_number(args, "seed"))
  dist <- if (is.null(args$distribution)) "uniform" else args$distribution
  offset <- .js_arg_number(args, "offset")
  if (identical(dist, "gaussian")) {
    sigma <- abs(.js_arg_number(args, "multiply"))
    if (!is.finite(sigma) || sigma == 0) return(function() offset)
    return(stdlib_normal_factory(offset, sigma, rng))
  }
  if (identical(dist, "exponential")) {
    mean <- abs(.js_arg_number(args, "multiply"))
    if (!is.finite(mean) || mean == 0) return(function() offset)
    lambda <- 1 / mean
    # @stdlib/random-base-exponential: -ln(1 - u) / lambda, with @stdlib's ln.
    return(function() offset + (-stdlib_ln(1 - rng()) / lambda))
  }
  if (identical(dist, "bernoulli")) {
    raw_p <- .js_arg_number(args, "probability")
    p <- if (is.finite(raw_p)) min(1, max(0, raw_p)) else 0.5
    return(function() if (rng() < p) 1 else 0)
  }
  # @stdlib/random-base-uniform(0, 1) returns the draw itself.
  scale <- .js_arg_number(args, "multiply")
  function() offset + rng() * scale
}

# Random.svelte random: N draws (Math.max(0, Math.trunc(Number(N) || 0))), each
# Number(draw.toFixed(2)). An empty result is a category column, as in the app.
tp_random <- function(args, env) {
  n_raw <- .js_arg_number(args, if ("N" %in% names(args) || !("rows" %in% names(args))) "N" else "rows")
  n <- if (is.finite(n_raw)) max(0, trunc(n_raw)) else 0
  draw <- .random_generator(args)
  vals <- vapply(seq_len(n), function(i) .js_round_fixed(draw(), 2L), numeric(1))
  set_col(env, env$cols, out_id(args, "result"), vals,
          type = if (length(vals)) "number" else "category")
  length(vals) > 0
}

# simulateSignal.js normalizeSeed: 0 or non-numeric is 12345 (createSeededRNG's rule differs).
.sim_normalize_seed <- function(seed) {
  n <- if (is.null(seed)) NaN else .js_number(seed)
  if (!is.finite(n) || trunc(n) == 0) return(12345)
  n <- trunc(n); M <- 2147483646
  ((((n - 1) %% M) + M) %% M) + 1
}
.sim_num <- function(v, fallback) {
  if (is.null(v) || (is.character(v) && !nzchar(v))) return(fallback)
  n <- .js_number(v)
  if (is.finite(n)) n else fallback
}
.sim_active_fraction <- function(a) {
  if (is.null(a) || (is.character(a) && !nzchar(a))) return(0.5)
  n <- .js_number(a)
  if (!is.finite(n)) return(0.5)
  min(0.99, max(0.01, n))
}
.SIM_NOISE_TYPES <- c("gaussian", "uniform", "ar1", "pink", "randomwalk", "trend", "poisson",
                      "spikes", "gaps")
.sim_noise_components <- function(sec) {
  if (is.list(sec$noise)) {
    return(Filter(function(c) is.list(c) && is.character(c$type) &&
                    c$type %in% .SIM_NOISE_TYPES, sec$noise))
  }
  enabled <- if (is.null(sec$noiseEnabled)) TRUE else isTRUE(sec$noiseEnabled)
  if (!enabled) return(list())
  mode <- if (is.null(sec$noiseMode) || identical(sec$noiseMode, "multiply")) "multiply" else "add"
  list(list(type = "uniform", mode = mode,
            amplitude = if (is.null(sec$noiseAmplitude)) 1 else sec$noiseAmplitude))
}
# One component's series for a section (simulateSignal.js drawComponent), in the app's order.
# Box-Muller uses log, cos and sqrt: sqrt is exact everywhere, log and cos come from the
# platform, so a Gaussian value can differ from the app's in the last bit (as between browsers).
.sim_draw_component <- function(c, n, dt, uniform, gaussian) {
  t <- c$type
  if (t == "uniform") {
    a <- .sim_num(c$amplitude, 1)
    return(vapply(seq_len(n), function(i) uniform() * a, numeric(1)))
  }
  if (t == "gaussian") {
    sd <- abs(.sim_num(c$sd, 0))
    return(vapply(seq_len(n), function(i) gaussian() * sd, numeric(1)))
  }
  ar1 <- function(phi) {
    innov <- sqrt(1 - phi * phi)
    out <- numeric(n); x <- 0
    for (i in seq_len(n)) {
      x <- if (i == 1) gaussian() else phi * x + innov * gaussian()
      out[i] <- x
    }
    out
  }
  if (t == "ar1") {
    sd <- abs(.sim_num(c$sd, 0))
    tau <- .sim_num(c$tau_hours, 0)
    return(ar1(if (tau > 0) exp(-dt / tau) else 0) * sd)
  }
  if (t == "pink") {
    sd <- abs(.sim_num(c$sd, 0))
    terms <- min(20, max(1, ceiling(log2(max(2, n)))))
    out <- numeric(n)
    for (k in seq_len(terms)) out <- out + ar1(exp(-1 / 2^k))
    return(out * (sd / sqrt(terms)))
  }
  if (t == "randomwalk") {
    step_sd <- abs(.sim_num(c$sd, 0)) * sqrt(dt)
    out <- numeric(n); x <- 0
    for (i in seq_len(n)) {
      if (i > 1) x <- x + gaussian() * step_sd
      out[i] <- x
    }
    return(out)
  }
  if (t == "spikes") {
    p <- min(1, (max(0, .sim_num(c$ratePerDay, 0)) * dt) / 24)
    a <- .sim_num(c$amplitude, 0)
    return(vapply(seq_len(n), function(i) if (uniform() < p) a else 0, numeric(1)))
  }
  if (t == "gaps") {
    p <- min(1, (max(0, .sim_num(c$ratePerDay, 0)) * dt) / 24)
    mean <- max(0, .sim_num(c$duration_hours, 0))
    out <- logical(n); remaining <- 0
    for (i in seq_len(n)) {
      if (remaining > 0) {
        out[i] <- TRUE; remaining <- remaining - 1
      } else if (uniform() < p) {
        hours <- -log(1 - uniform()) * mean
        remaining <- max(1, ceiling(hours / dt)) - 1
        out[i] <- TRUE
      }
    }
    return(out)
  }
  NULL  # trend and poisson draw nothing up front
}
# poissonDraw: Knuth's product method below 30, the rounded normal limit (Math.round) above.
.sim_poisson <- function(lambda, uniform, gaussian) {
  if (!isTRUE(lambda > 0)) return(0)
  if (lambda < 30) {
    limit <- exp(-lambda); k <- 0; prod <- uniform()
    while (prod > limit) { k <- k + 1; prod <- prod * uniform() }
    return(k)
  }
  x <- lambda + sqrt(lambda) * gaussian()
  r <- floor(x)
  max(0, if (x - r >= 0.5) r + 1 else r)
}
# JS x % y (C fmod): exact, with the dividend's sign. Binary long division: each step takes
# the largest y * 2^k not above the rest, and that subtraction is exact (Sterbenz).
.js_remainder <- function(x, y) {
  if (!is.finite(x) || !is.finite(y) || y == 0) return(if (is.finite(x) && is.infinite(y)) x else NaN)
  ax <- abs(x); ay <- abs(y)
  while (ax >= ay) {
    k <- ay
    while (k * 2 <= ax) k <- k * 2
    ax <- ax - k
  }
  if (x < 0) -ax else ax
}

# new Date(startTime).getTime() for epoch ms or ISO text (NaN when it does not parse).
.sim_start_ms <- function(v) {
  if (is.null(v)) return(NaN)
  if (is.numeric(v)) return(as.numeric(v))
  t <- sub("Z$", "", as.character(v))
  p <- as.POSIXct(t, format = "%Y-%m-%dT%H:%M:%OS", tz = "UTC")
  if (is.na(p)) p <- as.POSIXct(t, format = "%Y-%m-%d", tz = "UTC")
  if (is.na(p)) NaN else round(as.numeric(p) * 1000)
}

# SimulatedData (utils/simulateSignal.js): a square or sine wave per section with the
# section's noise components applied in list order, drawn from the app's stream in the app's
# order (one stream per simulation, sections in order, each component's whole series in list
# order, value-dependent draws during the apply pass). Times are epoch ms, cut to whole ms as
# the app's ISO text is. A start time that does not parse falls back to now, as in the app.
tp_simulateddata <- function(args, env) {
  start_ms <- .sim_start_ms(args$startTime)
  if (!is.finite(start_ms)) start_ms <- floor(as.numeric(Sys.time()) * 1000)
  sp <- .js_number(args$samplingPeriod_hours)
  step <- if (is.finite(sp) && sp > 0) sp else NULL
  uniform <- seeded_rng(.sim_normalize_seed(args$seed))
  gaussian <- function() {
    u1 <- uniform(); u2 <- uniform()
    sqrt(-2 * log(1 - u1)) * cos(2 * pi * u2)
  }
  times <- numeric(0); values <- list()
  current <- 0
  for (sec in if (!is.null(step) && is.list(args$sections)) args$sections else list()) {
    duration <- as.numeric(sec$duration_hours)
    period <- as.numeric(sec$rhythmPeriod_hours)
    phase <- if (is.null(sec$rhythmPhase_hours)) 0 else as.numeric(sec$rhythmPhase_hours)
    if (!length(phase) || is.na(phase) || phase == 0) phase <- 0
    amplitude <- as.numeric(sec$rhythmAmplitude)
    sine <- identical(sec$waveform, "sine")
    active_until <- period * .sim_active_fraction(sec$alphaFraction)
    offsets <- numeric(0); clean <- numeric(0)
    i <- 0
    while (i < duration) {
      offsets <- c(offsets, i)
      shifted <- i + phase
      clean <- c(clean, if (sine) 1 + (amplitude - 1) * (0.5 + 0.5 * sin((2 * pi * shifted) / period))
                        # JS %: the remainder keeps the dividend's sign (R's %% the divisor's).
                        else if (.js_remainder(shifted, period) < active_until) amplitude
                        else 1)
      i <- i + step
    }
    n <- length(clean)
    comps <- .sim_noise_components(sec)
    series <- lapply(comps, .sim_draw_component, n = n, dt = step, uniform = uniform,
                     gaussian = gaussian)
    for (s in seq_len(n)) {
      v <- clean[s]
      for (k in seq_along(comps)) {
        if (is.null(v)) break
        c <- comps[[k]]; d <- series[[k]]
        v <- switch(c$type,
          uniform = if (identical(c$mode, "multiply")) d[s] * v else v + d[s],
          gaussian = if (identical(c$mode, "multiply")) v * (1 + d[s]) else v + d[s],
          ar1 = , pink = , randomwalk = , spikes = v + d[s],
          trend = v + (.sim_num(c$slopePerDay, 0) * (current + offsets[s])) / 24,
          poisson = .sim_poisson(v, uniform, gaussian),
          gaps = if (d[s]) NULL else v)
      }
      times <- c(times, trunc(start_ms + (current + offsets[s]) * 3600000))
      values[[length(values) + 1]] <- if (is.null(v)) NA_real_ else v
    }
    current <- current + duration
  }
  set_col(env, env$cols, out_id(args, "time"), times, type = "time")
  set_col(env, env$cols, out_id(args, "values"), as.numeric(unlist(values)), type = "number")
  length(times) > 0
}


# SequenceColumn.svelte MAX_SEQUENCE_LENGTH: the longest sequence (a guard against a mistyped
# count). Past it nothing is made and the same warning as the app's is given.
MAX_SEQUENCE_LENGTH <- 2e6

# SequenceColumn.svelte sequenceLimitWarning: the warning text, or NULL when it fits.
sequence_limit_warning <- function(count) {
  if (!(count > MAX_SEQUENCE_LENGTH)) return(NULL)
  paste0("Nothing was made: ", .thousands(count),
         " values is more than the limit of ",
         .thousands(MAX_SEQUENCE_LENGTH),
         ". Lower the count, or use a larger step for the same start and end.")
}

# Parity probe for the sequence limit: allowed (1/0) and the warning ("" if none).
sequence_limit <- function(unused, count) {
  w <- sequence_limit_warning(count)
  list(allowed = if (is.null(w)) 1 else 0, warning = if (is.null(w)) "" else w)
}

# Number.prototype.toFixed(digits) read back as a number, for a finite x below 1e21: the
# exact binary value rounded half away from zero (sprintf rounds the exact value correctly, so
# only an exact tie needs care; a tie at `digits` places has at most digits + 1 fractional
# decimal digits, so x * 2^(digits + 1) is a whole number and printing digits + 1 is exact).
.js_to_fixed_number <- function(x, digits) {
  if (!is.finite(x) || abs(x) >= 1e21) return(x)
  scaled <- x * 2^(digits + 1)
  if (scaled == trunc(scaled)) {
    s <- sprintf("%.*f", digits + 1L, abs(x))
    if (endsWith(s, "5")) {
      r <- as.numeric(sprintf("%.*f", digits, abs(x) + 10^-(digits + 1)))
      return(if (x < 0) -r else r)
    }
  }
  as.numeric(sprintf("%.*f", digits, x))
}

# SequenceColumn.svelte sequencecolumn (as the Python port). The count is
# Math.max(1, Math.floor(Number(count))) (NaN, so nothing, when it is not a number). A count
# past MAX_SEQUENCE_LENGTH empties the output and is refused; a step of 0 (number or time) is
# refused and writes nothing, so the output keeps what it held. Number values are
# Number((start + i * step).toFixed(10)); time values the instants of new Date(start + i *
# stepMs), so a fractional millisecond is cut toward zero.
tp_sequencecolumn <- function(args, env) {
  kind <- if (!is.null(args$seqType)) args$seqType
          else if (!is.null(args$kind)) args$kind else "number"
  is_time <- identical(kind, "time")
  # A saved null count is present (Number(null) = 0, so one value), not absent.
  c0 <- .js_number(if ("count" %in% names(args)) args$count
                   else if (!is.null(args$rows)) args$rows else 100)
  n <- if (is.nan(c0)) NaN else max(1, floor(c0))
  oid <- out_id(args, "result")
  too_long <- if (is.nan(n)) NULL else sequence_limit_warning(n)
  if (!is.null(too_long)) {
    # The app shows this on the node and empties the output.
    warning(paste0("Sequence Column: ", too_long), call. = FALSE)
    set_col(env, env$cols, oid, numeric(0), type = if (is_time) "time" else "number")
    return(FALSE)
  }
  i <- if (is.nan(n)) numeric(0) else seq_len(n) - 1
  if (is_time) {
    base_ms <- .js_number(if (!is.null(args$startTime)) args$startTime
                          else if (!is.null(args$startMs)) args$startMs else 0)
    step_ms <- .js_number(if (!is.null(args$stepHours)) args$stepHours
                          else if (!is.null(args$step)) args$step else 1) * 3600000
    if (isTRUE(step_ms == 0)) return(FALSE)
    vals <- trunc(base_ms + i * step_ms)
    set_col(env, env$cols, oid, vals, type = "time")
  } else {
    start <- .js_number(if (is.null(args$start)) 0 else args$start)
    step <- .js_number(if (!is.null(args$step)) args$step
                       else if (!is.null(args$stepHours)) args$stepHours else 1)
    if (isTRUE(step == 0)) return(FALSE)
    vals <- vapply(start + i * step, .js_to_fixed_number, numeric(1), digits = 10L)
    set_col(env, env$cols, oid, vals, type = "number")
  }
  length(vals) > 0
}

tp_blankcolumn <- function(args, env) {
  n <- as.integer(if (!is.null(args$N)) args$N
                  else if (!is.null(args$rows)) args$rows
                  else if (!is.null(args$length)) args$length else 0)
  if (is.na(n) || n <= 0) return(FALSE)
  # An empty cell reads back as NULL in the JS engine (a category column maps "" -> null), so
  # the default fill is NA to match. An explicit fillValue is still honoured.
  fill <- if (is.null(args$fillValue)) NA else args$fillValue
  set_col(env, env$cols, out_id(args, "result"), rep(fill, n), type = "category")
  TRUE
}

# Pure-util parity surface for the chi-squared (Sokolove-Bushell) periodogram. `period`,
# `power`, `df` and `threshold` are all parity-compared: with binSize at or below the
# sampling interval every bin holds at most one point, so this mod-binning port and the JS
# binData-then-fold pipeline are the SAME fold and must agree exactly — including on grids
# where most bins are empty, the regime whose empty-bin handling this pins. (With several
# points per bin the two pipelines still differ — that regime stays unpinned.)
chi_squared_periodogram <- function(t, y, opts) {
  res <- run_periodogram_calculation(list(
    t = t, y = y, method = "Chi-squared",
    minPeriod = if (is.null(opts$periodMin)) 1 else as.numeric(opts$periodMin),
    maxPeriod = if (is.null(opts$periodMax)) 48 else as.numeric(opts$periodMax),
    stepSize = if (is.null(opts$periodStep)) 0.1 else as.numeric(opts$periodStep),
    dt = if (is.null(opts$binSize)) 0.25 else as.numeric(opts$binSize),
    alpha = if (is.null(opts$alpha)) 0.05 else as.numeric(opts$alpha)))
  list(period = res$x, power = res$y, df = res$df, threshold = res$threshold,
       pvalue = res$pvalue)
}

# Pure-util parity surface for the bins a binned periodogram (Chi-squared, Enright) folds:
# the valid pairs binned at binSize from bin_origin. `origin` is the first bin's start, `bins`
# every bin start, `means` the bin means (NaN when empty), `counts` the samples in each bin.
periodogram_bins <- function(t, y, opts) {
  pr <- .pgram_pairs(t, y)
  bs <- if (is.null(opts$binSize)) 0.25 else as.numeric(opts$binSize)
  origin <- bin_origin(pr$t, bs)
  m <- bin_data(pr$t, pr$y, bs, origin)
  k <- bin_data(pr$t, pr$y, bs, origin, agg_func = "count")
  list(origin = origin, bins = m$bins, means = as.numeric(m$y_out),
       counts = as.numeric(k$y_out))
}

# Pure-util parity surface for Lomb-Scargle through run_periodogram_calculation.
lomb_scargle_periodogram <- function(t, y, opts) {
  res <- run_periodogram_calculation(list(
    t = t, y = y, method = "Lomb-Scargle",
    minPeriod = if (is.null(opts$periodMin)) 1 else as.numeric(opts$periodMin),
    maxPeriod = if (is.null(opts$periodMax)) 48 else as.numeric(opts$periodMax),
    stepSize = if (is.null(opts$periodStep)) 0.1 else as.numeric(opts$periodStep)))
  list(period = res$x, power = res$y)
}

# Pure-util parity surface for the Enright periodogram: the distinct-fold period axis and
# the power at each fold, matching periodogram.js.
enright_periodogram <- function(t, y, opts) {
  res <- run_periodogram_calculation(list(
    t = t, y = y, method = "Enright",
    minPeriod = if (is.null(opts$periodMin)) 1 else as.numeric(opts$periodMin),
    maxPeriod = if (is.null(opts$periodMax)) 48 else as.numeric(opts$periodMax),
    stepSize = if (is.null(opts$periodStep)) 0.1 else as.numeric(opts$periodStep),
    dt = if (is.null(opts$binSize)) 0.25 else as.numeric(opts$binSize)))
  list(period = res$x, power = res$y)
}

# Pure kernels the parity harness can call by name, keyed by the fixture's `rFunc` (which
# sits beside the existing `pyFunc`, so both legs read one fixture file).
#
# Referenced directly rather than wrapped in adapters: the fixtures already describe how to
# build the call — `argRefs`/`valuesRef` name the inputs and `pyArgs`/`rArgs` supply the rest
# — so the harness assembles positional arguments the same way for every kernel. Per-kernel
# adapters would be a second, hand-maintained copy of that contract, and would drift.
# Studentized range (STAT-10). R's ptukey/qtukey, accurate to about 1e-11 ABSOLUTE in the
# upper tail (the JS and Python integrate the tail directly, so a p below ~1e-9 agrees only
# in absolute terms; fixtures carry rTolerance 1e-9).
studentized_range_sf <- function(q, k, df) {
  if (!is.finite(k) || k < 2 || !(df > 0) || is.na(q)) return(NaN)
  if (q <= 0) return(1)
  if (is.infinite(q)) return(0)
  ptukey(q, k, df, lower.tail = FALSE)
}
studentized_range <- function(v) {
  v <- as.numeric(unlist(v))
  list(sf = studentized_range_sf(v[1], v[2], v[3]), quantile = qtukey(v[4], v[2], v[3]))
}

# GroupComparison.svelte tukeyKramerPostHoc (matching the Python port): q against the
# studentized range at k non-empty groups and df = N - k, no Holm step.
gc_tukey_kramer_post_hoc <- function(groups, ms_within, df_within, alpha = 0.05) {
  if (!is.finite(ms_within) || !is.finite(df_within) || df_within <= 0) return(list())
  k <- sum(vapply(groups, function(g) g$n > 0, logical(1)))
  if (k < 2) return(list())
  qcrit <- qtukey(1 - alpha, k, df_within)
  out <- list()
  for (i in seq_along(groups)) for (j in seq_along(groups)) {
    if (j <= i) next
    a <- groups[[i]]; b <- groups[[j]]
    if (a$n == 0 || b$n == 0) next
    diff <- a$mean - b$mean
    se <- sqrt((ms_within / 2) * (1 / a$n + 1 / b$n))
    q <- if (!is.finite(diff)) NaN else if (se == 0) (if (diff == 0) 0 else Inf) else abs(diff) / se
    pv <- if (is.nan(q)) NaN else if (is.finite(q)) pf(q * q / 2, 1, df_within, lower.tail = FALSE) else 0
    pa <- if (is.nan(q)) NaN else studentized_range_sf(q, k, df_within)
    out[[length(out) + 1]] <- list(groupA = a$name, groupB = b$name, diff = diff,
                                   statistic = q, pValue = pv, pAdjusted = pa,
                                   ciLow = diff - qcrit * se, ciHigh = diff + qcrit * se,
                                   significant = isTRUE(pa < alpha))
  }
  out
}

# Parity surface: one-way ANOVA then Tukey-Kramer on groups given as value arrays (g1, g2,
# ...); the last argument is alpha. Returned column-wise (one vector per field).
tukey_kramer_of <- function(...) {
  args <- list(...)
  alpha <- as.numeric(args[[length(args)]])
  groups <- lapply(seq_len(length(args) - 1), function(i) {
    v <- .present_numbers(args[[i]])
    list(name = paste0("g", i), values = v, n = length(v), mean = gc_mean(v),
         sd = gc_sample_std(v))
  })
  an <- gc_one_way_anova(groups)
  rows <- if (isTRUE(an$valid)) gc_tukey_kramer_post_hoc(groups, an$msWithin, an$dfWithin, alpha)
          else list()
  fields <- c("groupA", "groupB", "diff", "statistic", "pValue", "pAdjusted", "ciLow",
              "ciHigh", "significant")
  setNames(lapply(fields, function(f) {
    v <- lapply(rows, function(r) r[[f]])
    if (f %in% c("groupA", "groupB")) as.list(unlist(v)) else unlist(v)
  }), fields)
}

# Parity surfaces: fft_peak over compute_fft as scalars (NaN for no peak), and the grid.
fft_peak_of <- function(times, values, freq_step = NULL, period_min = NULL, period_max = NULL) {
  pk <- fft_peak(compute_fft(times, values, freq_step), period_min, period_max)
  if (is.null(pk)) return(list(frequency = NaN, period = NaN, magnitude = NaN, phase = NaN))
  pk[c("frequency", "period", "magnitude", "phase")]
}
fft_significance_of <- function(times, values, freq_step = NULL,
                                alpha = FFT_SIGNIF_DEFAULT_ALPHA, background = "white",
                                period_min = NULL, period_max = NULL) {
  s <- fft_significance(compute_fft(times, values, freq_step), alpha, background,
                        period_min, period_max)
  f <- s$fisher; r <- s$red
  pick <- function(o, k) if (is.null(o)) NaN else as.numeric(o[[k]])
  list(ok = if (s$ok) 1 else 0, m = if (s$ok) s$m else NaN, g = pick(f, "g"), p = pick(f, "p"),
       period = pick(f, "period"), threshold = pick(f, "threshold"),
       gThreshold = pick(f, "gThreshold"), lag1 = pick(r, "lag1"), redP = pick(r, "p"),
       redPeriod = pick(r, "period"), redConfidence = pick(r, "confidence"), line = s$line)
}
# Parity surfaces: Fisher's g p-value and critical value, element by element.
fisher_g_pvalues <- function(gs, ms) list(p = mapply(fisher_g_pvalue, unlist(gs), unlist(ms)))
fisher_g_thresholds <- function(alphas, ms) {
  list(g = mapply(fisher_g_threshold, unlist(alphas), unlist(ms)))
}
regrid_uniform_summary <- function(times, values) {
  g <- regrid_uniform(times, values)
  list(ok = if (g$ok) 1 else 0, dt = g$dt, nFilled = g$nFilled, longestGap = g$longestGap,
       y = g$y)
}

PURE_UTIL_MAP <- list(
  studentized_range = studentized_range,
  interpolate_grid_limit = interpolate_grid_limit,
  output_x_sequence_probe = output_x_sequence_probe,
  sequence_limit = sequence_limit,
  tukey_kramer_of = tukey_kramer_of,
  seeded_sequence = seeded_sequence,
  stdlib_normal_sequence = stdlib_normal_sequence,
  permutation_orders = permutation_orders,
  lomb_scargle_periodogram = lomb_scargle_periodogram,
  ls_false_alarm_levels = ls_false_alarm_levels,
  ls_red_noise_probe = ls_red_noise_probe,
  fft_peak_of = fft_peak_of,
  fft_significance_of = fft_significance_of,
  fisher_g_pvalues = fisher_g_pvalues,
  fisher_g_thresholds = fisher_g_thresholds,
  regrid_uniform_summary = regrid_uniform_summary,
  circular_mean = circular_mean,
  weighted_circular_mean = weighted_circular_mean,
  weighted_rayleigh = weighted_rayleigh,
  correlation_ci = correlation_ci,
  cross_correlation = cross_correlation,
  describe_stats = describe_stats,
  jarque_bera    = jarque_bera,
  moving_windows = moving_windows,
  compute_autocorrelation = compute_autocorrelation,
  compute_fft    = compute_fft,
  chi_squared_periodogram = chi_squared_periodogram,
  enright_periodogram = enright_periodogram,
  periodogram_bins = periodogram_bins,
  d_agostino     = d_agostino,
  shapiro_wilk   = shapiro_wilk,
  qq_points      = qq_points,
  qq_correlation = qq_correlation,
  correlate      = correlate,
  p_adjust       = p_adjust,
  rayleigh_test  = rayleigh_test
)

# ---------------------------------------------------------------------------
# FormulaColumn
# ---------------------------------------------------------------------------
#
# Port of src/lib/utils/formulaExpression.js (grammar in its header comment) and the module
# `formulacolumn` in src/lib/tableProcesses/FormulaColumn.svelte, matching the Python port.
# The formula is lexed against a fixed grammar, parsed into a tree, flattened to a postfix
# program and run on a value stack. Nothing here calls eval/parse/str2lang or looks anything
# up by a name taken from the formula except as a key into the fixed .FORMULA_FUNCTIONS
# table: a session file is untrusted input, and string-built evaluation of its text is how
# the JS (SEC-1) and Python (SEC-2) versions of this node came to run arbitrary code.

.formula_error <- function(msg) {
  stop(structure(class = c("formula_error", "error", "condition"),
                 list(message = msg, call = NULL)))
}

# A rounding result of zero carries the sign of its argument, as in JS (Math.round(-0.4) and
# Math.ceil(-0.5) are -0). R's floor/ceiling/trunc already keep it; the half-up round does not.
.formula_zero_sign <- function(r, a) if (r == 0 && (a < 0 || 1 / a < 0)) -0 else r

# JS Math.round: halves go toward +infinity, exactly (0.49999999999999994 -> 0).
.formula_round <- function(a) {
  r <- floor(a)
  .formula_zero_sign(if (a - r >= 0.5) r + 1 else r, a)
}

# C fmod / JS %: the remainder has the sign of the DIVIDEND (R's %% takes the divisor's).
.formula_fmod <- function(a, b) {
  if (b == 0) return(NaN)
  r <- abs(a) %% abs(b)
  if (a < 0) -r else r
}

# JS Math.sign: -1, 1, or the zero itself (sign(-0) = -0).
.formula_sign <- function(a) if (a == 0) a else sign(a)

# JS Math.cbrt: the REAL cube root (negative for a negative); R has no cbrt and a^(1/3) is NaN
# for a < 0. A power estimate polished by one Newton step.
.formula_cbrt <- function(a) {
  if (a == 0) return(a)
  r <- sign(a) * abs(a)^(1 / 3)
  d <- 3 * r * r
  if (is.finite(d) && d != 0) r <- r - (r * r * r - a) / d
  r
}

# JS ToUint32 for a finite double: truncate, then wrap modulo 2^32. Exact in doubles: v / 2^32
# is exact, so is its floor and the product, and the difference is an integer below 2^32.
.formula_uint32 <- function(a) {
  v <- trunc(a)
  v - 4294967296 * floor(v / 4294967296)
}

# JS Math.clz32: leading zero bits of ToUint32(a); clz32(0) = 32, clz32(-1) = 0.
.formula_clz32 <- function(a) {
  v <- .formula_uint32(a)
  bits <- 0
  while (v >= 1) { v <- floor(v / 2); bits <- bits + 1 }
  32 - bits
}

# JS Math.imul: the low 32 bits of ToInt32(a) * ToInt32(b), as a signed int32. The full product
# of two 32-bit values is not exact in a double, so it is built from 16-bit halves: only the low
# 16 bits of the cross terms survive the wrap.
.formula_imul <- function(a, b) {
  x <- .formula_uint32(a); y <- .formula_uint32(b)
  xh <- floor(x / 65536); xl <- x - xh * 65536
  yh <- floor(y / 65536); yl <- y - yh * 65536
  mid <- (xh * yl + xl * yh) %% 65536
  r <- (xl * yl + mid * 65536) %% 4294967296
  if (r >= 2147483648) r - 4294967296 else r
}

# JS Math.fround: the nearest float32, ties to even. 24 significant bits; below 2^-126 the
# quantum is fixed at 2^-149 (subnormals). Past the largest float32 the tie rule can carry to
# 2^128, which is +-Infinity in JS (missing here). R's round() at 0 digits is ties-to-even.
.formula_fround <- function(a) {
  if (a == 0) return(a)
  m <- abs(a)
  e <- floor(log2(m))
  if (2^e > m) e <- e - 1
  if (2^(e + 1) <= m) e <- e + 1
  q <- 2^(max(e, -126) - 23)
  r <- round(m / q) * q
  if (r >= 2^128) r <- Inf
  if (r == 0) return(if (a < 0) -0 else 0)
  if (a < 0) -r else r
}

# JS Math.hypot: sqrt of the sum of squares without overflowing on the way (scaled by the
# largest magnitude); a true overflow is Inf, missing.
.formula_hypot <- function(...) {
  v <- abs(c(...))
  m <- max(v)
  if (m == 0) return(0)
  m * sqrt(sum((v / m)^2))
}

# name -> list(min args, max args (Inf = unbounded), function). JS FUNCTIONS table: every
# function of the JS Math object with its spec arity. `random` has no function: it draws from
# the seeded generator evaluate_formula is given.
.FORMULA_FUNCTIONS <- list(
  abs = list(1, 1, function(a) abs(a)),
  acos = list(1, 1, function(a) acos(a)),
  acosh = list(1, 1, function(a) acosh(a)),
  asin = list(1, 1, function(a) asin(a)),
  asinh = list(1, 1, function(a) asinh(a)),
  atan = list(1, 1, function(a) atan(a)),
  atan2 = list(2, 2, function(y, x) atan2(y, x)),
  atanh = list(1, 1, function(a) atanh(a)),
  cbrt = list(1, 1, .formula_cbrt),
  ceil = list(1, 1, function(a) ceiling(a)),
  clz32 = list(1, 1, .formula_clz32),
  cos = list(1, 1, function(a) cos(a)),
  cosh = list(1, 1, function(a) cosh(a)),
  exp = list(1, 1, function(a) exp(a)),
  expm1 = list(1, 1, function(a) expm1(a)),
  floor = list(1, 1, function(a) floor(a)),
  fround = list(1, 1, .formula_fround),
  hypot = list(1, Inf, .formula_hypot),
  imul = list(2, 2, .formula_imul),
  log = list(1, 1, function(a) log(a)),
  log10 = list(1, 1, function(a) log10(a)),
  log1p = list(1, 1, function(a) log1p(a)),
  log2 = list(1, 1, function(a) log2(a)),
  max = list(1, Inf, function(...) max(...)),
  min = list(1, Inf, function(...) min(...)),
  pow = list(2, 2, function(a, b) a^b),
  random = list(0, 0, NULL),
  round = list(1, 1, .formula_round),
  sign = list(1, 1, .formula_sign),
  sin = list(1, 1, function(a) sin(a)),
  sinh = list(1, 1, function(a) sinh(a)),
  sqrt = list(1, 1, function(a) sqrt(a)),
  tan = list(1, 1, function(a) tan(a)),
  tanh = list(1, 1, function(a) tanh(a)),
  trunc = list(1, 1, function(a) trunc(a))
)
# The JS Math constants as the exact doubles JS holds (bare and after `Math.`), plus the bare
# lower-case pi and e the grammar always had.
.FORMULA_MATH_CONSTANTS <- list(
  E = 2.718281828459045, LN10 = 2.302585092994046, LN2 = 0.6931471805599453,
  LOG10E = 0.4342944819032518, LOG2E = 1.4426950408889634, PI = 3.141592653589793,
  SQRT1_2 = 0.7071067811865476, SQRT2 = 1.4142135623730951
)
.FORMULA_CONSTANTS <- c(list(pi = pi, e = exp(1)), .FORMULA_MATH_CONSTANTS)
.FORMULA_DEFAULT_SEED <- 12345
.FORMULA_MAX_LEXEMES <- 2000
.FORMULA_MAX_DEPTH <- 200
# ASCII classes only, anchored at the start of the remaining text.
.FORMULA_NUMBER_RE <- "^(?:[0-9]+\\.?[0-9]*|\\.[0-9]+)(?:[eE][+-]?[0-9]+)?"
.FORMULA_NAME_RE <- "^[A-Za-z_][A-Za-z0-9_]*"

.formula_has <- function(tbl, name) !is.null(name) && name %in% names(tbl)

.formula_show <- function(s) {
  ch <- strsplit(as.character(s), "")[[1]]
  cp <- vapply(ch, function(c) utf8ToInt(c)[1], numeric(1))
  ch[cp < 32 | cp == 127] <- "?"
  t <- paste(ch, collapse = "")
  if (nchar(t) > 20) t <- paste0(substr(t, 1, 20), "...")
  if (grepl('"', t, fixed = TRUE) && !grepl("'", t, fixed = TRUE)) paste0("'", t, "'")
  else paste0('"', t, '"')
}

.formula_match <- function(re, s) {
  m <- regmatches(s, regexpr(re, s, perl = TRUE))
  if (length(m)) m else NULL
}

# JS lex(): token list -> list of lexemes (lists with a `t` field).
.formula_lex <- function(tokens) {
  out <- list()
  for (tok in tokens) {
    if (!is.list(tok)) .formula_error("Malformed formula token.")
    tt <- tok$type
    if (identical(tt, "col")) {
      out[[length(out) + 1]] <- list(t = "col", id = if (!is.null(tok$id)) tok$id else tok$colId)
      next
    }
    if (identical(tt, "stored")) {
      out[[length(out) + 1]] <- list(t = "stored",
                                     key = if (!is.null(tok$key)) tok$key else tok$name)
      next
    }
    if (!identical(tt, "text"))
      .formula_error(sprintf("Unknown formula token type %s.",
                             .formula_show(if (is.null(tt)) "undefined" else tt)))
    src <- tok$value
    if (is.null(src)) src <- ""
    if (!is.character(src) || length(src) != 1) .formula_error("Formula text must be a string.")
    n <- nchar(src)
    i <- 1
    while (i <= n) {
      ch <- substr(src, i, i)
      if (ch %in% c(" ", "\t", "\n", "\r")) { i <- i + 1; next }
      rest <- substr(src, i, n)
      m <- .formula_match(.FORMULA_NUMBER_RE, rest)
      if (!is.null(m)) {
        glued <- .formula_match(.FORMULA_NAME_RE, substr(rest, nchar(m) + 1, nchar(rest)))
        if (!is.null(glued))
          .formula_error(sprintf("Cannot read %s: put an operator between a number and a name.",
                                 .formula_show(paste0(m, glued))))
        out[[length(out) + 1]] <- list(t = "num", v = as.numeric(m))
        i <- i + nchar(m)
        next
      }
      m <- .formula_match(.FORMULA_NAME_RE, rest)
      if (!is.null(m)) {
        name <- m
        len <- nchar(m)
        is_math <- FALSE
        if (name == "Math" && substr(rest, len + 1, len + 1) == ".") {
          m2 <- .formula_match(.FORMULA_NAME_RE, substr(rest, len + 2, nchar(rest)))
          if (is.null(m2)) .formula_error('Expected a function name after "Math.".')
          name <- m2
          len <- len + 1 + nchar(m2)
          is_math <- TRUE
        }
        if (substr(rest, len + 1, len + 1) == ".")
          .formula_error(sprintf(
            '%s is not allowed: a formula cannot reach into names with ".".',
            .formula_show(substr(rest, 1, len + 1))))
        out[[length(out) + 1]] <- list(t = "name", name = name, math = is_math,
                                       text = substr(rest, 1, len))
        i <- i + len
        next
      }
      if (ch %in% c("+", "-", "*", "/", "%", "^", "(", ")", ",")) {
        out[[length(out) + 1]] <- list(t = "op", v = ch)
        i <- i + 1
        next
      }
      .formula_error(sprintf(paste0(
        "Unexpected character %s. A formula can use numbers, columns ($), stored values (#), ",
        "+ - * / %% ^ ( ) and the functions %s."),
        .formula_show(ch), paste(names(.FORMULA_FUNCTIONS), collapse = ", ")))
    }
  }
  out
}

.formula_describe <- function(lx) {
  if (is.null(lx)) return("the end of the formula")
  switch(lx$t,
         num = sprintf("the number %s", format(lx$v)),
         name = .formula_show(lx$text),
         col = "a column",
         stored = "a stored value",
         .formula_show(lx$v))
}

# JS parseFormula(): token list -> tree (nested lists with a `k` field). Errors are
# `formula_error` conditions.
parse_formula <- function(tokens) {
  lx <- .formula_lex(tokens)
  if (!length(lx)) .formula_error("The formula is empty.")
  if (length(lx) > .FORMULA_MAX_LEXEMES)
    .formula_error(sprintf("The formula is too long (over %d parts).", .FORMULA_MAX_LEXEMES))
  st <- new.env()
  st$pos <- 1
  st$depth <- 0
  peek <- function() if (st$pos <= length(lx)) lx[[st$pos]] else NULL
  is_op <- function(v) {
    t <- peek()
    !is.null(t) && t$t == "op" && t$v == v
  }
  expect_op <- function(v) {
    if (!is_op(v))
      .formula_error(sprintf("Expected %s but found %s.", .formula_show(v),
                             .formula_describe(peek())))
    st$pos <- st$pos + 1
  }
  enter <- function() {
    st$depth <- st$depth + 1
    if (st$depth > .FORMULA_MAX_DEPTH) .formula_error("The formula is nested too deeply.")
  }
  expr <- function() {
    enter()
    node <- term()
    while (is_op("+") || is_op("-")) {
      op <- peek()$v
      st$pos <- st$pos + 1
      node <- list(k = "bin", op = op, a = node, b = term())
    }
    st$depth <- st$depth - 1
    node
  }
  term <- function() {
    node <- unary()
    while (is_op("*") || is_op("/") || is_op("%")) {
      op <- peek()$v
      st$pos <- st$pos + 1
      node <- list(k = "bin", op = op, a = node, b = unary())
    }
    node
  }
  unary <- function() {
    if (is_op("-") || is_op("+")) {
      op <- peek()$v
      st$pos <- st$pos + 1
      enter()
      a <- unary()
      st$depth <- st$depth - 1
      return(if (op == "-") list(k = "neg", a = a) else a)
    }
    power()
  }
  power <- function() {
    base <- primary()
    if (is_op("^")) {
      st$pos <- st$pos + 1
      enter()
      b <- unary()
      st$depth <- st$depth - 1
      return(list(k = "bin", op = "^", a = base, b = b))
    }
    base
  }
  primary <- function() {
    tok <- peek()
    if (is.null(tok)) .formula_error("The formula ends where a value was expected.")
    if (tok$t == "num") { st$pos <- st$pos + 1; return(list(k = "num", v = tok$v)) }
    if (tok$t == "col") { st$pos <- st$pos + 1; return(list(k = "col", id = tok$id)) }
    if (tok$t == "stored") { st$pos <- st$pos + 1; return(list(k = "stored", key = tok$key)) }
    if (tok$t == "name") {
      st$pos <- st$pos + 1
      const_tbl <- if (tok$math) .FORMULA_MATH_CONSTANTS else .FORMULA_CONSTANTS
      if (is_op("(")) {
        if (!.formula_has(.FORMULA_FUNCTIONS, tok$name))
          .formula_error(sprintf("Unknown function %s. Allowed: %s.", .formula_show(tok$text),
                                 paste(names(.FORMULA_FUNCTIONS), collapse = ", ")))
        st$pos <- st$pos + 1
        args <- list()
        if (!is_op(")")) {
          args[[1]] <- expr()
          while (is_op(",")) {
            st$pos <- st$pos + 1
            args[[length(args) + 1]] <- expr()
          }
        }
        expect_op(")")
        spec <- .FORMULA_FUNCTIONS[[tok$name]]
        lo <- spec[[1]]; hi <- spec[[2]]
        if (length(args) < lo || length(args) > hi) {
          want <- if (lo == hi) as.character(lo) else if (is.infinite(hi))
            paste("at least", lo) else sprintf("%d to %d", lo, hi)
          .formula_error(sprintf("%s() takes %s argument%s, not %d.", tok$name, want,
                                 if (want %in% c("1", "at least 1")) "" else "s",
                                 length(args)))
        }
        return(list(k = "call", fn = tok$name, args = args))
      }
      if (.formula_has(const_tbl, tok$name)) return(list(k = "num", v = const_tbl[[tok$name]]))
      if (.formula_has(.FORMULA_FUNCTIONS, tok$name))
        .formula_error(sprintf("%s is a function: write %s(...).", .formula_show(tok$text),
                               tok$text))
      .formula_error(sprintf(
        "Unknown name %s. Use $ to insert a column and # for a stored value.",
        .formula_show(tok$text)))
    }
    if (is_op("(")) {
      st$pos <- st$pos + 1
      inner <- expr()
      expect_op(")")
      return(inner)
    }
    .formula_error(sprintf("Expected a value but found %s.", .formula_describe(tok)))
  }
  tree <- expr()
  if (st$pos <= length(lx)) {
    tok <- peek()
    if (tok$t == "op" && tok$v == ")") .formula_error('Unbalanced ")" in the formula.')
    .formula_error(sprintf("Unexpected %s: an operator is missing.", .formula_describe(tok)))
  }
  tree
}

# Flatten a tree to a postfix program iteratively (a 2000-lexeme left chain is ~1000 deep).
.formula_postfix <- function(tree) {
  prog <- list()
  stack <- list(list(node = tree, done = FALSE))
  while (length(stack)) {
    top <- stack[[length(stack)]]
    stack[[length(stack)]] <- NULL
    node <- top$node
    if (node$k %in% c("num", "col", "stored")) {
      prog[[length(prog) + 1]] <- node
    } else if (top$done) {
      prog[[length(prog) + 1]] <- switch(node$k,
        neg = list(k = "neg"),
        bin = list(k = "bin", op = node$op),
        call = list(k = "call", fn = node$fn, n = length(node$args)))
    } else {
      stack[[length(stack) + 1]] <- list(node = node, done = TRUE)
      children <- switch(node$k, neg = list(node$a), bin = list(node$a, node$b),
                         call = node$args)
      for (child in rev(children)) stack[[length(stack) + 1]] <- list(node = child, done = FALSE)
    }
  }
  prog
}

# JS String.prototype.trim whitespace (code points), trimmed by hand: a PCRE class with
# \x{...} escapes above 255 needs UTF mode, which R only enables for non-ASCII input.
.JS_WS_CODES <- c(0x09, 0x0A, 0x0B, 0x0C, 0x0D, 0x20, 0xA0, 0x1680, 0x2000:0x200A, 0x2028,
                  0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF)
.js_trim <- function(s) {
  cp <- utf8ToInt(enc2utf8(s))
  if (anyNA(cp)) return(s)
  keep <- which(!(cp %in% .JS_WS_CODES))
  if (!length(keep)) return("")
  intToUtf8(cp[min(keep):max(keep)])
}

# JS Number(string) for one string: a finite double, or NA when JS gives NaN or +-Infinity.
.js_number_from_string <- function(s) {
  t <- .js_trim(s)
  if (!nzchar(t)) return(NA_real_)
  if (grepl("^[+-]?(?:[0-9]+\\.?[0-9]*|\\.[0-9]+)(?:[eE][+-]?[0-9]+)?$", t, perl = TRUE)) {
    v <- as.numeric(t)
    return(if (is.finite(v)) v else NA_real_)
  }
  if (grepl("^0[xXoObB][0-9A-Za-z]+$", t, perl = TRUE)) {
    base <- switch(tolower(substr(t, 2, 2)), x = 16, o = 8, b = 2)
    digits <- strsplit(tolower(substr(t, 3, nchar(t))), "")[[1]]
    vals <- match(digits, c(as.character(0:9), letters)) - 1
    if (anyNA(vals) || any(vals >= base)) return(NA_real_)
    v <- 0
    for (d in vals) v <- v * base + d
    return(if (is.finite(v)) v else NA_real_)
  }
  NA_real_
}

# JS formulaCell(): a finite double, or NA when the cell is missing.
formula_cell <- function(v) {
  if (is.null(v) || length(v) != 1) return(NA_real_)
  if (is.list(v)) v <- v[[1]]
  if (is.null(v) || length(v) != 1 || is.na(v)) return(NA_real_)
  if (is.logical(v)) return(if (v) 1 else 0)
  if (is.numeric(v)) return(if (is.finite(v)) as.numeric(v) else NA_real_)
  if (is.character(v)) return(.js_number_from_string(v))
  NA_real_
}

.formula_finite <- function(v) if (length(v) == 1 && is.finite(v)) v else NA_real_

# JS formulaSeed(): a finite non-zero number (or numeric string) as given; anything else
# (NULL, NA, "", 0, +-Inf, a logical) is the default 12345.
formula_seed <- function(v) {
  n <- NA_real_
  if (is.list(v) && length(v) == 1) v <- v[[1]]
  if (length(v) == 1 && !is.logical(v)) {
    if (is.numeric(v)) n <- as.numeric(v)
    else if (is.character(v) && nzchar(.js_trim(v))) n <- .js_number_from_string(v)
  }
  if (!is.na(n) && is.finite(n) && n != 0) n else .FORMULA_DEFAULT_SEED
}

# JS evaluateFormula(): `column(id)` returns a column's cells, `stored(key)` a stored value.
# Returns a double vector, NA = missing. Every non-finite step is missing from there on.
# `rng` is the seeded generator random() draws from (seeded_rng(seed), the exact port of the
# app's createSeededRNG). Every instruction runs once per row, so each random() draws once per
# row, left to right, even in a row that ends up missing, as the JS tree walk does.
evaluate_formula <- function(tree, column, stored, n, rng = NULL) {
  prog <- .formula_postfix(tree)
  if (is.null(rng) && any(vapply(prog, function(ins)
    identical(ins$k, "call") && identical(ins$fn, "random"), logical(1))))
    .formula_error("random() needs a seeded generator.")
  col_cache <- list()
  stored_cache <- list()
  for (ins in prog) {
    if (ins$k == "col") {
      key <- as.character(ins$id)
      if (is.null(col_cache[[key]])) {
        d <- column(ins$id)
        col_cache[[key]] <- if (is.null(d)) list() else as.list(d)
      }
    } else if (ins$k == "stored" && is.null(stored_cache[[ins$key]])) {
      stored_cache[[ins$key]] <- formula_cell(stored(ins$key))
    }
  }
  out <- rep(NA_real_, n)
  for (i in seq_len(n)) {
    stack <- numeric(0)
    for (ins in prog) {
      k <- ins$k
      if (k == "num") {
        stack <- c(stack, .formula_finite(ins$v))
      } else if (k == "col") {
        d <- col_cache[[as.character(ins$id)]]
        stack <- c(stack, if (i <= length(d)) formula_cell(d[[i]]) else NA_real_)
      } else if (k == "stored") {
        stack <- c(stack, stored_cache[[ins$key]])
      } else if (k == "neg") {
        stack[length(stack)] <- -stack[length(stack)]
      } else if (k == "bin") {
        b <- stack[length(stack)]
        a <- stack[length(stack) - 1]
        stack <- stack[seq_len(length(stack) - 2)]
        r <- if (is.na(a) || is.na(b)) NA_real_ else suppressWarnings(switch(ins$op,
          "+" = a + b, "-" = a - b, "*" = a * b, "/" = a / b,
          "%" = .formula_fmod(a, b), "^" = a^b))
        stack <- c(stack, .formula_finite(r))
      } else if (ins$fn == "random") {  # a zero-argument call: one draw
        stack <- c(stack, rng())
      } else {  # call
        m <- ins$n
        vals <- stack[(length(stack) - m + 1):length(stack)]
        stack <- stack[seq_len(length(stack) - m)]
        r <- if (anyNA(vals)) NA_real_
             else suppressWarnings(do.call(.FORMULA_FUNCTIONS[[ins$fn]][[3]], as.list(vals)))
        stack <- c(stack, .formula_finite(r))
      }
    }
    out[i] <- stack[1]
  }
  out
}

# JS formulacolumn (FormulaColumn.svelte). Returns validity; a refused formula writes nothing.
tp_formulacolumn <- function(args, env) {
  tokens <- args$tokens
  if (is.null(tokens) || !is.list(tokens)) return(FALSE)
  tok_col <- function(t) if (!is.null(t$id)) t$id else t$colId
  is_col <- function(t) is.list(t) && identical(t$type, "col")
  col_tokens <- Filter(function(t) {
    id <- tok_col(t)
    is_col(t) && is.numeric(id) && length(id) == 1 && !is.na(id) && id >= 0
  }, tokens)
  if (!length(col_tokens)) return(FALSE)
  for (t in tokens) {
    if (is_col(t)) {
      id <- tok_col(t)
      if (is.null(id) || is.null(env$cols[[as.character(id)]])) return(FALSE)
    }
  }
  sv <- if (is.null(env$stored_values)) list() else env$stored_values
  for (t in tokens) {
    if (is.list(t) && identical(t$type, "stored")) {
      key <- if (!is.null(t$key)) t$key else t$name
      if (is.null(key) || !(key %in% names(sv))) return(FALSE)
    }
  }
  tree <- tryCatch(parse_formula(tokens), formula_error = function(e) NULL)
  if (is.null(tree)) return(FALSE)
  cell_list <- function(id) {
    col_data(env$cols[[as.character(id)]], env$cols, env$raw_data)
  }
  first <- cell_list(tok_col(col_tokens[[1]]))
  n <- length(first)
  if (n == 0) return(FALSE)
  stored_of <- function(key) {
    e <- sv[[key]]
    if (is.list(e)) e$staticValue else e
  }
  result <- evaluate_formula(tree, cell_list, stored_of, n,
                             rng = seeded_rng(formula_seed(args$seed)))
  set_col(env, env$cols, out_id(args, "result"), result, type = "number")
  length(result) > 0
}

# ---------------------------------------------------------------------------
# Join Data (Python: tp_joindata, join_pairing, join_outputs, join_data)
# ---------------------------------------------------------------------------
# Port of utils/joinPairing.js and utils/joinData.js as JoinData.svelte wires them: every row
# of A and B on one time column, sorted by time, A's rows first at equal times. No matching
# or merging. Same-named value columns (trimmed, inner whitespace as one space, case ignored)
# share one output column unless `pairing` says otherwise.

MAX_JOIN_ROWS <- MAX_GRID_POINTS

.join_norm_name <- function(name) {
  if (is.null(name) || (length(name) == 1 && is.na(name))) name <- ""
  tolower(gsub("\\s+", " ", trimws(as.character(name)), perl = TRUE))
}

.join_ids <- function(v) {
  out <- integer(0)
  for (raw in as.list(if (is.null(v)) list() else v)) {
    n <- .js_number(raw)
    if (is.finite(n) && n == floor(n) && n >= 0 && !(n %in% out)) out <- c(out, as.integer(n))
  }
  out
}

join_pairing <- function(a_ids, b_ids, name_of, pairing = NULL) {
  pair_of <- list(); taken <- integer(0); decided <- integer(0); conflicts <- list()
  overrides <- if (is.list(pairing)) pairing else list()
  for (b in b_ids) {
    ov <- overrides[[as.character(b)]]
    if (is.null(ov)) next
    want <- .js_number(ov)
    if (want == -1) { decided <- c(decided, b); next }
    if (!(want %in% a_ids)) next
    decided <- c(decided, b)
    if (want %in% taken) {
      conflicts[[length(conflicts) + 1]] <- list(bId = b, aId = want, why = "taken"); next
    }
    pair_of[[as.character(b)]] <- as.integer(want)
    taken <- c(taken, as.integer(want))
  }
  for (b in b_ids) {
    if (b %in% decided) next
    key <- .join_norm_name(name_of(b))
    if (!nzchar(key)) next
    matches <- a_ids[vapply(a_ids, function(a) .join_norm_name(name_of(a)) == key, logical(1))]
    free <- matches[!(matches %in% taken)]
    if (length(free)) {
      pair_of[[as.character(b)]] <- free[1]
      taken <- c(taken, free[1])
    } else if (length(matches)) {
      conflicts[[length(conflicts) + 1]] <- list(bId = b, aId = matches[1], why = "taken")
    }
  }
  list(pair_of = pair_of, conflicts = conflicts)
}

join_outputs <- function(a_ids, b_ids, pair_of, name_of) {
  partner <- list()
  for (b in names(pair_of)) partner[[as.character(pair_of[[b]])]] <- as.integer(b)
  outs <- list()
  for (a in a_ids) {
    p <- partner[[as.character(a)]]
    outs[[length(outs) + 1]] <- list(key = paste0("joined_", a), aId = a, bId = p,
                                     label = trimws(as.character(name_of(a))), side = "A")
  }
  for (b in b_ids) {
    if (!is.null(pair_of[[as.character(b)]])) next
    outs[[length(outs) + 1]] <- list(key = paste0("joined_", b), aId = NULL, bId = b,
                                     label = trimws(as.character(name_of(b))), side = "B")
  }
  keys <- vapply(outs, function(o) .join_norm_name(o$label), character(1))
  for (i in seq_along(outs)) {
    paired <- !is.null(outs[[i]]$aId) && !is.null(outs[[i]]$bId)
    if (!paired && sum(keys == keys[i]) > 1)
      outs[[i]]$label <- paste0(outs[[i]]$label, " (", outs[[i]]$side, ")")
  }
  seen <- list()
  for (i in seq_along(outs)) {
    k <- .join_norm_name(outs[[i]]$label)
    n <- (if (is.null(seen[[k]])) 0 else seen[[k]]) + 1
    seen[[k]] <- n
    if (n > 1) outs[[i]]$label <- paste0(outs[[i]]$label, " ", n)
  }
  outs
}

join_time_kind <- function(type) {
  if (identical(type, "time")) return("time")
  if (!is.null(type) && type %in% c("number", "bin")) return("number")
  NULL
}

join_too_large_warning <- function(rows, max_rows = MAX_JOIN_ROWS, stack = FALSE) {
  if (!(rows > max_rows)) return(NULL)
  paste0("Nothing was joined: A and B together have ", .thousands(rows),
         if (stack) " rows" else " rows with a time", ", more than the limit of ",
         .thousands(max_rows), ". Bin or filter one of them first.")
}

JOIN_ONE_TIME_ERROR <- "Wire a time for both datasets, or for neither."

.join_wired <- function(v) {
  if (is.null(v) || length(v) != 1 || is.logical(v)) return(FALSE)
  if (is.character(v) && !nzchar(v)) return(FALSE)
  n <- .js_number(v)
  is.finite(n) && n == floor(n) && n >= 0
}

# joinPairing.js joinMode: "time" (both times wired), "stack" (neither) or "one".
join_mode <- function(args) {
  a <- .join_wired(args$aTimeIN); b <- .join_wired(args$bTimeIN)
  if (a && b) return("time")
  if (a || b) "one" else "stack"
}

# joinPairing.js joinSourceOn: a stored TRUE/FALSE wins; else on when stacking.
join_source_on <- function(args) {
  v <- args$sourceColumn
  if (is.logical(v) && length(v) == 1 && !is.na(v)) return(v)
  identical(join_mode(args), "stack")
}

# joinData.js stackData: A's rows in their order, then B's (no time, no sort). A dataset has
# as many rows as its longest value column.
stack_data <- function(a_ids, b_ids, data_of, type_of, outputs, source_labels = c("A", "B"),
                       max_rows = MAX_JOIN_ROWS) {
  longest <- function(ids) {
    if (!length(ids)) return(0L)
    max(vapply(ids, function(id) length(data_of[[as.character(id)]]), integer(1)))
  }
  na <- longest(a_ids); nb <- longest(b_ids); rows <- na + nb
  counts <- list(rows = rows, fromA = na, fromB = nb, stacked = TRUE)
  too_large <- join_too_large_warning(rows, max_rows, stack = TRUE)
  if (!is.null(too_large)) return(list(ok = FALSE, error = too_large, counts = counts))
  cell <- function(id, row) {
    d <- data_of[[as.character(id)]]
    if (is.null(d) || row > length(d)) return(NULL)
    v <- d[[row]]
    if (.cell_missing_rule(type_of[[as.character(id)]])(v)) NULL else v
  }
  source <- c(rep(source_labels[1], na), rep(source_labels[2], nb))
  columns <- lapply(outputs, function(o) vector("list", rows))
  names(columns) <- vapply(outputs, function(o) o$key, character(1))
  for (r in seq_len(rows)) {
    from_a <- r <= na
    row <- if (from_a) r else r - na
    for (o in outputs) {
      id <- if (from_a) o$aId else o$bId
      v <- if (!is.null(id)) cell(id, row) else NULL
      if (!is.null(v)) columns[[o$key]][[r]] <- v
    }
  }
  list(ok = rows > 0, error = NULL, source = source, columns = columns, counts = counts,
       rareShared = FALSE)
}

.join_shift <- function(shift_b, kind) {
  s <- if (is.null(shift_b)) 0 else .js_number(shift_b)
  if (!is.finite(s) || s == 0) return(0)
  if (identical(kind, "time")) floor(s * 3600000 + 0.5) else s
}

.join_placed <- function(times, shift) {
  times <- as.list(times)
  n <- length(times)
  t <- rep(NA_real_, n)
  for (i in seq_len(n)) {
    if (.js_invalid(times[[i]])) next
    x <- .js_number(times[[i]]) + shift
    if (is.finite(x)) t[i] <- x
  }
  keep <- which(!is.na(t))
  idx <- keep[order(t[keep], keep)]
  list(idx = idx, t = t, dropped = n - length(keep))
}

join_data <- function(time_a, time_b, kind, data_of, type_of, outputs, shift_b = 0,
                      source_labels = c("A", "B"), max_rows = MAX_JOIN_ROWS) {
  A <- .join_placed(time_a, 0)
  B <- .join_placed(time_b, .join_shift(shift_b, kind))
  na <- length(A$idx); nb <- length(B$idx); rows <- na + nb
  counts <- list(rows = rows, fromA = na, fromB = nb, droppedA = A$dropped,
                 droppedB = B$dropped, sharedTimes = 0, sharedRows = 0)
  too_large <- join_too_large_warning(rows, max_rows)
  if (!is.null(too_large)) return(list(ok = FALSE, error = too_large, counts = counts))
  cell <- function(id, row) {
    d <- data_of[[as.character(id)]]
    if (is.null(d) || row > length(d)) return(NULL)
    v <- d[[row]]
    if (.cell_missing_rule(type_of[[as.character(id)]])(v)) NULL else v
  }
  time <- numeric(rows); source <- character(rows)
  columns <- lapply(outputs, function(o) vector("list", rows))
  names(columns) <- vapply(outputs, function(o) o$key, character(1))
  i <- 1; j <- 1
  for (r in seq_len(rows)) {
    take_a <- i <= na && (j > nb || A$t[A$idx[i]] <= B$t[B$idx[j]])
    if (take_a) {
      row <- A$idx[i]; i <- i + 1
      time[r] <- A$t[row]; source[r] <- source_labels[1]
      for (o in outputs) {
        v <- if (!is.null(o$aId)) cell(o$aId, row) else NULL
        if (!is.null(v)) columns[[o$key]][[r]] <- v
      }
    } else {
      row <- B$idx[j]; j <- j + 1
      time[r] <- B$t[row]; source[r] <- source_labels[2]
      for (o in outputs) {
        v <- if (!is.null(o$bId)) cell(o$bId, row) else NULL
        if (!is.null(v)) columns[[o$key]][[r]] <- v
      }
    }
  }
  ta <- table(A$t[A$idx]); tb <- table(B$t[B$idx])
  both <- intersect(names(ta), names(tb))
  counts$sharedTimes <- length(both)
  counts$sharedRows <- sum(as.integer(ta[both])) + sum(as.integer(tb[both]))
  rare <- na > 0 && nb > 0 && counts$sharedRows / rows < 0.1
  list(ok = rows > 0, error = NULL, time = time, source = source, columns = columns,
       counts = counts, rareShared = rare)
}

# A joined value column as R stores one: numbers with NA for blanks, else text with NA.
.join_as_column <- function(cells) {
  present <- !vapply(cells, is.null, logical(1))
  if (all(vapply(cells[present], is.numeric, logical(1)))) {
    out <- rep(NA_real_, length(cells))
    out[present] <- vapply(cells[present], as.numeric, numeric(1))
    return(out)
  }
  out <- rep(NA_character_, length(cells))
  out[present] <- vapply(cells[present], as.character, character(1))
  out
}

# Parity probe for the join row limit: allowed (1/0) and the warning ("" if none).
join_limit_probe <- function(unused, rows) {
  w <- join_too_large_warning(rows)
  list(allowed = if (is.null(w)) 1 else 0, warning = if (is.null(w)) "" else w)
}
# Registered here rather than in PURE_UTIL_MAP's literal, which is built before this section.
PURE_UTIL_MAP$join_limit_probe <- join_limit_probe

tp_joindata <- function(args, env) {
  clear <- function() {
    for (k in names(args$out)) {
      oid <- out_id(args, k)
      if (!is.null(oid) && oid != -1 && !is.null(env$cols[[as.character(oid)]]))
        set_col(env, env$cols, oid, numeric(0))
    }
    FALSE
  }
  mode <- join_mode(args)
  if (mode == "one") {
    message("WARNING: Join Data: ", JOIN_ONE_TIME_ERROR)
    return(clear())
  }
  if (mode == "time") {
    a_t <- as.integer(.js_number(args$aTimeIN)); b_t <- as.integer(.js_number(args$bTimeIN))
    col_a <- env$cols[[as.character(a_t)]]; col_b <- env$cols[[as.character(b_t)]]
    if (is.null(col_a) || is.null(col_b)) return(clear())
    ka <- join_time_kind(col_a$type); kb <- join_time_kind(col_b$type)
    if (is.null(ka) || is.null(kb) || ka != kb) {
      message("WARNING: Join Data: time A is ", col_a$type, " and time B is ", col_b$type,
              "; both must be times or both numbers.")
      return(clear())
    }
  }
  a_ids <- .join_ids(args$aValuesIN); b_ids <- .join_ids(args$bValuesIN)
  if (any(a_ids %in% b_ids)) return(clear())
  name_of <- function(id) {
    c <- env$cols[[as.character(id)]]
    if (is.null(c) || is.null(c$name)) as.character(id) else c$name
  }
  baked <- args[["_resolvedPairs"]]
  if (is.list(baked)) {
    pair_of <- list()
    for (b in names(baked)) {
      bi <- as.integer(.js_number(b)); ai <- as.integer(.js_number(baked[[b]]))
      if (bi %in% b_ids && ai %in% a_ids) pair_of[[as.character(bi)]] <- ai
    }
  } else pair_of <- join_pairing(a_ids, b_ids, name_of, args$pairing)$pair_of
  outputs <- join_outputs(a_ids, b_ids, pair_of, name_of)
  labels <- unlist(args[["_sourceLabels"]], use.names = FALSE)
  if (length(labels) != 2) labels <- c("A", "B")
  data_of <- list(); type_of <- list()
  for (id in c(a_ids, b_ids)) {
    c <- env$cols[[as.character(id)]]
    data_of[[as.character(id)]] <- if (is.null(c)) list() else as.list(col_data(c, env$cols, env$raw_data))
    type_of[[as.character(id)]] <- if (is.null(c) || is.null(c$type)) "number" else c$type
  }
  res <- if (mode == "stack") {
    stack_data(a_ids, b_ids, data_of, type_of, outputs, labels)
  } else {
    join_data(col_data(col_a, env$cols, env$raw_data), col_data(col_b, env$cols, env$raw_data),
              ka, data_of, type_of, outputs, args$shiftB, labels)
  }
  if (!is.null(res$error)) {
    message("WARNING: Join Data: ", res$error)
    return(clear())
  }
  if (mode == "time" && ka == "time") {
    # JoinData.svelte: the joined times take A's zone (the summary) and different zones are
    # warned about (joinZoneNotes).
    notes <- join_zone_notes(column_clock(col_a, env$cols, env$raw_data),
                             column_clock(col_b, env$cols, env$raw_data), args$shiftB)
    node_warning("Join Data", notes$summary)
    node_warning("Join Data", notes$warning)
  }
  if (mode == "time") {
    t_id <- out_id(args, "jointime")
    set_col(env, env$cols, t_id, res$time, type = if (ka == "time") "time" else "number")
    if (ka == "time" && !is.null(env$cols[[as.character(t_id)]]))
      env$cols[[as.character(t_id)]]$time_format <- NULL
  }
  for (o in outputs) {
    oid <- out_id(args, o$key)
    src <- env$cols[[as.character(if (!is.null(o$aId)) o$aId else o$bId)]]
    typ <- if (is.null(src) || is.null(src$type)) "number" else src$type
    set_col(env, env$cols, oid, .join_as_column(res$columns[[o$key]]), type = typ)
    if (typ == "time" && !is.null(env$cols[[as.character(oid)]]))
      env$cols[[as.character(oid)]]$time_format <- NULL
  }
  if (join_source_on(args) && (mode == "time" || length(outputs) > 0))
    set_col(env, env$cols, out_id(args, "source"), res$source, type = "category")
  isTRUE(res$ok)
}

# Analyses this runtime implements. Kept in step with R_IMPLEMENTED in
# src/lib/_parity/runtimeCoverage.js by a test, in BOTH directions, so the declared reach and
# the real reach cannot drift apart the way the Python port's did.
# --- Prewhitening (utils/prewhitening.js, tableProcesses/Prewhitening.svelte) ---------------
# Iterative Lomb-Scargle with sinusoid subtraction (Period04's prewhitening: Lenz and Breger
# 2005, IAU Symp. 224:786). Each step: Lomb-Scargle of the residuals on the app's grid, the
# highest peak and its Baluev false-alarm probability; stop when it is not below alpha;
# otherwise fit a sinusoid there with the period free (Levenberg-Marquardt, the same constants
# and steps as the JS) and, with refitAll, refit every component found so far jointly. The
# linear algebra is hand-written (not solve()) so the steps are the JS ones.
PREWHITEN_DEFAULTS <- list(periodMin = 20, periodMax = 28, periodStep = 0.1,
                           maxComponents = 3, alpha = 0.05, refitAll = TRUE)
PREWHITEN_MAX_COMPONENTS <- 10
.PW_FIT_MAX_ITER <- 200
.PW_LAMBDA0 <- 1e-3
.PW_LAMBDA_MIN <- 1e-12
.PW_LAMBDA_MAX <- 1e12
.PW_REL_TOL <- 1e-12
.PW_PIVOT_TOL <- 1e-14
.PW_COMPONENT_METRICS <- c("period", "amplitude", "acrophase", "power", "fap")

# prewhitening.js solveLinear: Gaussian elimination with partial pivoting; NULL if singular.
.pw_solve <- function(A, b) {
  n <- length(b)
  M <- cbind(A, b)
  scale <- max(abs(diag(A)))
  if (!(scale > 0) || !is.finite(scale)) return(NULL)
  for (k in seq_len(n)) {
    piv <- k
    if (k < n) for (i in (k + 1):n) if (abs(M[i, k]) > abs(M[piv, k])) piv <- i
    if (!(abs(M[piv, k]) > .PW_PIVOT_TOL * scale)) return(NULL)
    if (piv != k) { tmp <- M[k, ]; M[k, ] <- M[piv, ]; M[piv, ] <- tmp }
    if (k < n) for (i in (k + 1):n) {
      m <- M[i, k] / M[k, k]
      if (m == 0) next
      M[i, k:(n + 1)] <- M[i, k:(n + 1)] - m * M[k, k:(n + 1)]
    }
  }
  x <- numeric(n)
  for (i in n:1) {
    s <- M[i, n + 1]
    if (i < n) for (j in (i + 1):n) s <- s - M[i, j] * x[j]
    x[i] <- s / M[i, i]
  }
  if (all(is.finite(x))) x else NULL
}

# prewhitening.js sinusoidModelAt over a vector of times.
.pw_model <- function(theta, t) {
  v <- rep(theta[1], length(t))
  p <- length(theta)
  j <- 2
  while (j + 2 <= p) {
    w <- 2 * pi * theta[j + 2] * t
    v <- v + theta[j] * cos(w) + theta[j + 1] * sin(w)
    j <- j + 3
  }
  v
}

.pw_rss <- function(theta, t, y) sum((y - .pw_model(theta, t))^2)

# prewhitening.js linearSinusoidFit: c(c, a, b) at a fixed frequency.
.pw_linear_fit <- function(t, y, f) {
  w <- 2 * pi * f * t
  X <- cbind(1, cos(w), sin(w))
  .pw_solve(crossprod(X), as.numeric(crossprod(X, y)))
}

# prewhitening.js fitSinusoids: Levenberg-Marquardt on c(c, a1, b1, f1, ...).
.pw_fit <- function(t, y, start) {
  p <- length(start)
  theta <- start
  rss <- .pw_rss(theta, t, y)
  lam <- .PW_LAMBDA0
  for (iter in seq_len(.PW_FIT_MAX_ITER)) {
    J <- matrix(0, nrow = length(t), ncol = p)
    J[, 1] <- 1
    m <- rep(theta[1], length(t))
    j <- 2
    while (j + 2 <= p) {
      w <- 2 * pi * theta[j + 2] * t
      cw <- cos(w); sw <- sin(w)
      J[, j] <- cw; J[, j + 1] <- sw
      J[, j + 2] <- 2 * pi * t * (theta[j + 1] * cw - theta[j] * sw)
      m <- m + theta[j] * cw + theta[j + 1] * sw
      j <- j + 3
    }
    r <- y - m
    JtJ <- crossprod(J)
    Jtr <- as.numeric(crossprod(J, r))
    accepted <- FALSE
    gain <- 0
    while (lam <= .PW_LAMBDA_MAX) {
      A <- JtJ
      diag(A) <- diag(JtJ) * (1 + lam)
      delta <- .pw_solve(A, Jtr)
      if (!is.null(delta)) {
        cand <- theta + delta
        ok <- all(is.finite(cand))
        if (ok && p >= 4) ok <- all(cand[seq(4, p, by = 3)] > 0)
        if (ok) {
          rc <- .pw_rss(cand, t, y)
          if (rc < rss) {
            gain <- (rss - rc) / rss
            theta <- cand; rss <- rc
            lam <- max(lam / 10, .PW_LAMBDA_MIN)
            accepted <- TRUE
            break
          }
        }
      }
      lam <- lam * 10
    }
    if (!accepted || !isTRUE(gain >= .PW_REL_TOL)) break
  }
  theta
}

# prewhitening.js prewhiten: components (discovery order), steps, stop reason, theta.
prewhiten <- function(times, values, opts = list()) {
  o <- modifyList(PREWHITEN_DEFAULTS, opts)
  k_max <- suppressWarnings(trunc(as.numeric(o$maxComponents)))
  if (!is.finite(k_max)) k_max <- 0
  k_max <- max(0, min(PREWHITEN_MAX_COMPONENTS, k_max))
  alpha <- as.numeric(o$alpha)
  refit_all <- !identical(o$refitAll, FALSE)
  pr <- .pgram_pairs(times, values)
  t <- as.numeric(pr$t); y <- as.numeric(pr$y)
  n <- length(t)
  mean_y <- if (n) sum(y) / n else NaN
  theta <- mean_y
  resid <- y - mean_y
  meta <- list(); steps <- list()
  stop_reason <- "max"
  for (k in seq_len(k_max)) {
    if (n < max(5, 3 * k + 3)) { stop_reason <- "tooFewPoints"; break }
    res <- run_periodogram_calculation(list(
      t = t, y = resid, method = "Lomb-Scargle", minPeriod = o$periodMin,
      maxPeriod = o$periodMax, stepSize = o$periodStep, background = "white"))
    idx <- .periodogram_peak_index(res)
    if (idx < 1) { stop_reason <- "noPeak"; break }
    fap <- .peak_familywise_p(res, idx)
    step <- list(gridPeriod = res$x[idx], power = res$y[idx], fap = fap, accepted = FALSE)
    if (!isTRUE(fap < alpha)) {
      steps[[length(steps) + 1]] <- step
      stop_reason <- "alpha"; break
    }
    f0 <- 1 / res$x[idx]
    lin <- .pw_linear_fit(t, resid, f0)
    if (is.null(lin)) {
      steps[[length(steps) + 1]] <- step
      stop_reason <- "noPeak"; break
    }
    if (refit_all) {
      theta <- .pw_fit(t, y, c(theta[1] + lin[1], theta[-1], lin[2], lin[3], f0))
    } else {
      one <- .pw_fit(t, resid, c(lin[1], lin[2], lin[3], f0))
      theta <- c(theta[1] + one[1], theta[-1], one[2], one[3], one[4])
    }
    step$accepted <- TRUE
    steps[[length(steps) + 1]] <- step
    meta[[length(meta) + 1]] <- list(power = step$power, fap = fap, gridPeriod = step$gridPeriod)
    resid <- y - .pw_model(theta, t)
  }
  comps <- lapply(seq_along(meta), function(j) {
    a <- theta[2 + 3 * (j - 1)]; b <- theta[3 + 3 * (j - 1)]; f <- theta[4 + 3 * (j - 1)]
    per <- 1 / f
    c(list(period = per, frequency = f, amplitude = sqrt(a * a + b * b),
           acrophase = wrap_to_period(atan2(b, a) / (2 * pi) * per, per)), meta[[j]])
  })
  list(components = comps, steps = steps, stopReason = stop_reason, mesor = theta[1],
       theta = theta, nObs = n)
}

# Prewhitening.svelte prewhiteningComponentCount: maxComponents clamped to 1..10.
prewhitening_component_count <- function(args) {
  n <- suppressWarnings(trunc(as.numeric(if (is.null(args$maxComponents))
    PREWHITEN_DEFAULTS$maxComponents else args$maxComponents)))
  if (length(n) != 1 || !is.finite(n)) return(PREWHITEN_DEFAULTS$maxComponents)
  max(1, min(PREWHITEN_MAX_COMPONENTS, n))
}

tp_prewhitening <- function(args, env) {
  x_in <- if (is.null(args$xIN)) -1 else args$xIN
  y_ins <- id_list(args$yIN)
  x_col <- env$cols[[as.character(x_in)]]
  if (x_in == -1 || is.null(x_col) || !length(y_ins)) return(FALSE)
  num <- function(v, d) as.numeric(if (is.null(v)) d else v)
  a_raw <- args$alpha
  a <- if (is.null(a_raw)) PREWHITEN_DEFAULTS$alpha else .js_number(a_raw)
  bad_alpha <- !is.null(a_raw) && !(is.finite(a) && a > 0 && a <= LS_ALPHA_MAX)
  if (bad_alpha) node_warning("Prewhitening", paste0("Alpha ", a_raw, " is outside (0, ",
                                                     LS_ALPHA_MAX, "], so the search uses 0.05."))
  opts <- list(periodMin = num(args$periodMin, PREWHITEN_DEFAULTS$periodMin),
               periodMax = num(args$periodMax, PREWHITEN_DEFAULTS$periodMax),
               periodStep = num(args$periodStep, PREWHITEN_DEFAULTS$periodStep),
               maxComponents = prewhitening_component_count(args),
               alpha = if (bad_alpha) PREWHITEN_DEFAULTS$alpha else a,
               refitAll = !identical(args$refitAll, FALSE))
  if (!(opts$periodMin > 0 && opts$periodMax > opts$periodMin && opts$periodStep > 0 &&
        is.finite(opts$periodMax))) return(FALSE)
  t <- t_for_col(x_col, env$cols, env$raw_data)
  if (!length(t)) return(FALSE)
  phase_ref <- node_phase_reference(args, x_col, env$cols, env$raw_data, node = "Prewhitening")
  tl <- as.list(t)
  ok <- !vapply(tl, .js_invalid, logical(1))
  tv <- rep(0, length(tl))
  tv[ok] <- vapply(tl[ok], .js_number, numeric(1))
  per_y <- list()
  for (y_id in y_ins) {
    yk <- as.character(y_id)
    if (is.null(env$cols[[yk]])) next
    y <- col_data(env$cols[[yk]], env$cols, env$raw_data)
    if (!length(y)) next
    r <- prewhiten(t, y, opts)
    if (r$nObs < 5) next
    r$components <- lapply(r$components, function(cc) {
      cc$acrophase <- apply_phase_reference(cc$acrophase, phase_ref, cc$period)
      cc
    })
    fitted <- .pw_model(r$theta, tv)
    fitted[!ok] <- NaN
    # Blank before the first row with data and after the last, as the app.
    yl <- as.list(y)
    rows <- which(ok & !vapply(seq_along(tl), function(i) i > length(yl) || .js_invalid(yl[[i]]),
                               logical(1)))
    if (length(rows)) {
      span <- seq_along(fitted) >= min(rows) & seq_along(fitted) <= max(rows)
      fitted[!span] <- NaN
    } else fitted[] <- NaN
    r$fitted <- fitted
    r$y <- y
    per_y[[yk]] <- r
  }
  if (!length(per_y)) return(FALSE)
  val <- function(fn) vapply(y_ins, function(y) {
    r <- per_y[[as.character(y)]]
    if (is.null(r)) NaN else as.numeric(fn(r))
  }, numeric(1))
  set_col(env, env$cols, out_id(args, "n_components"),
          val(function(r) length(r$components)), type = "number")
  set_col(env, env$cols, out_id(args, "mesor"), val(function(r) r$mesor), type = "number")
  for (k in seq_len(prewhitening_component_count(args))) {
    for (m in .PW_COMPONENT_METRICS) {
      set_col(env, env$cols, out_id(args, paste0(m, "_c", k)),
              val(function(r) if (length(r$components) >= k) r$components[[k]][[m]] else NaN),
              type = "number")
    }
  }
  for (y_id in y_ins) {
    r <- per_y[[as.character(y_id)]]
    set_col(env, env$cols, out_id(args, paste0("prewhitenfit_", y_id)),
            if (is.null(r)) numeric(0) else r$fitted, type = "number")
    set_col(env, env$cols, out_id(args, paste0("resid_", y_id)),
            if (is.null(r)) numeric(0) else
              .fit_residuals(function(p) .pw_model(r$theta, p), t, r$y),
            type = "number")
  }
  TRUE
}


TABLE_PROCESS_MAP = list(
  averageprofile = tp_averageprofile,
  binneddata = tp_binneddata,
  blankcolumn = tp_blankcolumn,
  collectcolumns = tp_collectcolumns,
  columnfunctions = tp_columnfunctions,
  cosinor = tp_cosinor,
  describedata = tp_describedata,
  doublelogistic = tp_doublelogistic,
  fdrcorrection = tp_fdrcorrection,
  fitfunction = tp_fitfunction,
  formulacolumn = tp_formulacolumn,
  groupcomparison = tp_groupcomparison,
  chisquared = tp_chisquared,
  columnset = tp_columnset,
  circadianfunctionindex = tp_circadianfunctionindex,
  prewhitening = tp_prewhitening,
  correlation = tp_correlation,
  crosscorrelation = tp_crosscorrelation,
  interpolate = tp_interpolate,
  joindata = tp_joindata,
  logisticregression = tp_logisticregression,
  longtowide = tp_longtowide,
  marknonwear = tp_marknonwear,
  movinganalysis = tp_movinganalysis,
  nonparametricra = tp_nonparametricra,
  normalitytest = tp_normalitytest,
  populationcosinor = tp_populationcosinor,
  rayleightest = tp_rayleightest,
  random = tp_random,
  rhythmicityanalysis = tp_rhythmicityanalysis,
  rectangularwave = tp_rectangularwave,
  sequencecolumn = tp_sequencecolumn,
  simulateddata = tp_simulateddata,
  smootheddata = tp_smootheddata,
  storedvaluegroup = tp_storedvaluegroup,
  surrogatetest = tp_surrogatetest,
  sort = tp_sort,
  split = tp_split,
  threshold = tp_threshold,
  trendfit = tp_trendfit,
  widetolong = tp_widetolong
)

# Column processes. Strict for the same reason analyses are: a column silently missing its
# transform is WRONG data, not partial data.
COLUMN_PROCESS_MAP = list(
  add = cp_add,
  editvalue = cp_editvalue,
  filterbyothercol = cp_filterbyothercol,
  frequencyfilter = cp_frequencyfilter,
  multiply = cp_multiply,
  normalize = cp_normalize,
  outlierremoval = cp_outlierremoval,
  removetrend = cp_removetrend,
  sub = cp_substitute,
  substitute = cp_substitute
)

run_column_process <- function(key, data, args, cols, raw_data) {
  fn <- COLUMN_PROCESS_MAP[[key]]
  if (is.null(fn)) {
    stop(sprintf(paste0("ancir: column process '%s' is not implemented by the R runtime. ",
                        "Re-export from AnCiR without it, or use the Python export."), key))
  }
  fn(data, args, cols, raw_data)
}

# The `preProcesses` of BinnedData, Cosinor, FitFunction, DoubleLogistic, RectangularWave and
# TrendFit: after every series is fitted (or binned), each column process in order runs on
# that series' OUTPUT curve (the binned y; the fitted y at the output x), and nothing else.
# The x output, the residuals and every scalar metric are left as they were. An entry with no
# processName is skipped, as in the app. (Python: apply_output_pre_processes.)
apply_output_pre_processes <- function(values, args, env) {
  out <- values
  for (pp in args$preProcesses) {
    nm <- pp$processName
    if (is.null(nm) || !nzchar(nm)) next
    out <- as.numeric(unlist(run_column_process(
      tolower(gsub(" ", "", nm)), out,
      if (is.null(pp$processArgs)) list() else pp$processArgs, env$cols, env$raw_data)))
  }
  out
}

# Object.keys(obj)[0] in JS: integer-like keys come first in ASCENDING numeric order, so a
# node that takes "the first y result" this way takes the y with the smallest column id,
# not the first one wired. `keys` are the result list's names (column ids as text).
.js_first_key <- function(keys) {
  num <- suppressWarnings(as.numeric(keys))
  ints <- keys[!is.na(num) & num >= 0 & num == floor(num)]
  if (length(ints)) ints[which.min(as.numeric(ints))] else keys[1]
}

# STRICT by design. An analysis the R port does not implement ABORTS rather than being
# skipped: a script that quietly omits a step still writes a columns.csv, and a plausible
# file with a missing analysis is far more dangerous than no file. The export button refuses
# unsupported sessions up front, so reaching this error means the script was re-run after the
# runtime changed, or hand-edited.
run_table_process <- function(name, args, env) {
  key <- tolower(gsub(" ", "", name))
  fn <- TABLE_PROCESS_MAP[[key]]
  if (is.null(fn)) {
    stop(sprintf(paste0("ancir: analysis '%s' is not implemented by the R runtime.\n",
                        "  Implemented: %s\n",
                        "  Export this session as Python instead, which is complete."),
                 name, paste(sort(names(TABLE_PROCESS_MAP)), collapse = ", ")))
  }
  note_output_zone_inputs(args, env)
  fn(args, env)
}

# ---------------------------------------------------------------------------
# Session plumbing
# ---------------------------------------------------------------------------
#
# A Column is a list, not an R5/S4 class: the exported script is meant to be readable by
# someone who wants to see what their analysis did, and a plain list prints usefully.
#
# `raw_data` is shared by reference through an environment so that a table process writing an
# output column is visible to every later one, which is how the Python port behaves and what
# the dependency-ordered pipeline relies on.

# The bin-column rule (core/binColumn.js, owner decision 2026-12-13): a bin's value is its
# CENTRE, start + width / 2: not its start, not the mean of the sample times in it. A 'bin'
# column stores bin STARTS and reads as centres (col_data); a TIME column written by
# BinnedData stores the centres themselves and says so with bin_anchor.
BIN_ANCHOR_CENTRE <- "centre"

# binColumn.js binHalfWidth over a vector of starts: half of bin_width, or with custom edges
# half the distance from each start to the next edge; 0 with neither.
bin_half_width <- function(starts, bin_width = NULL, cuts_list = NULL) {
  if (!is.null(bin_width) && length(bin_width) == 1 && is.finite(bin_width))
    return(rep(bin_width / 2, length(starts)))
  if (is.null(cuts_list)) return(rep(0, length(starts)))
  cuts <- as.numeric(unlist(cuts_list, use.names = FALSE))
  vapply(starts, function(s) {
    nxt <- cuts[!is.na(s) & cuts > s]
    if (length(nxt)) (nxt[1] - s) / 2 else 0
  }, numeric(1))
}

# The column a reference column reads through to (itself when it is not one).
.col_base <- function(col, cols) {
  cur <- col
  for (i in seq_len(50)) {
    if (is.null(cur) || !col_is_ref(cur)) break
    cur <- cols[[as.character(cur$ref_id)]]
  }
  cur
}

# binColumn.js timeBinLeadHours: hours from a bin's start to the value a TIME column holds for
# it (half the width when it stores centres, else 0).
time_bin_lead_hours <- function(col, cols) {
  b <- .col_base(col, cols)
  if (is.null(b) || !identical(b$type, "time") || !identical(b$bin_anchor, BIN_ANCHOR_CENTRE))
    return(0)
  bw <- b$bin_width
  if (is.numeric(bw) && length(bw) == 1 && is.finite(bw)) bw / 2 else 0
}

# binColumn.js binSeriesLead: how far before its first value a binned series starts (half the
# first bin's width when the values are bin centres, else 0). Hours for a time column, x units
# for a 'bin' column; `first` (the smallest value as read) matters only for custom edges,
# where the first bin's lower edge is the largest edge below it.
bin_series_lead <- function(col, cols, first = NA_real_) {
  b <- .col_base(col, cols)
  if (is.null(b)) return(0)
  if (identical(b$type, "time")) return(time_bin_lead_hours(b, cols))
  if (!identical(b$type, "bin")) return(0)
  bw <- b$bin_width
  if (is.numeric(bw) && length(bw) == 1 && is.finite(bw)) return(bw / 2)
  if (!is.null(b$cuts_list) && length(first) == 1 && is.finite(first)) {
    cuts <- suppressWarnings(as.numeric(unlist(b$cuts_list, use.names = FALSE)))
    below <- cuts[is.finite(cuts) & cuts < first]
    if (length(below)) return(first - max(below))
  }
  0
}

# binColumn.js binSeriesLeadOf: bin_series_lead from the series' analysis values.
bin_series_lead_of <- function(col, cols, t) {
  v <- suppressWarnings(as.numeric(unlist(t, use.names = FALSE)))
  v <- v[is.finite(v)]
  bin_series_lead(col, cols, if (length(v)) min(v) else NA_real_)
}

new_column <- function(id, name, type = "number", data = NULL, time_format = NULL,
                       bin_width = 1, compression = NULL, ref_id = NULL,
                       group_label = NULL, processes = list(), time_zone = NULL,
                       cuts_list = NULL, bin_anchor = NULL) {
  # cuts_list: Column.cutsList, the edges of a custom-edges 'bin' column. bin_anchor:
  # Column.binAnchor, "centre" on a time column of bin centres.
  # time_zone: Column.timeZone (per-column time zone): NULL / "utc" (as written), a fixed
  # offset ("+05:30") or an IANA name. Only a source column's own zone counts (column_clock).
  # dst_warned: which of this column's daylight-saving warnings this load has printed
  # (col_data); a fresh one per new_column(), so each load of a session warns once.
  list(id = id, name = name, type = type, data = data, time_format = time_format,
       bin_width = bin_width, compression = compression, ref_id = ref_id,
       group_label = group_label, processes = processes, time_zone = time_zone,
       cuts_list = cuts_list, bin_anchor = bin_anchor,
       dst_warned = new.env(parent = emptyenv()))
}

col_is_ref <- function(col) !is.null(col$ref_id)

# Translate the session's stored dayjs format into an R strptime format.
#
# The app stores a dayjs format string and parses STRICTLY against it. This port used to
# ignore it and walk a short tryFormats list, which is fine for unambiguous ISO-8601 and
# wrong for anything else: the app's own guesser returns BOTH candidates for an ambiguous
# day/month pair and asks the user to choose, so a session can legitimately carry
# DD/MM/YYYY. Re-guessing here then disagrees with the app by two months, silently, on data
# the user already disambiguated.
#
# Returns NULL when there is no format (epoch-ms columns, older sessions), leaving the
# caller on the tryFormats path it used before.
.strptime_from_dayjs <- function(fmt) {
  if (is.null(fmt) || !is.character(fmt) || !nzchar(fmt)) return(NULL)
  # Longest token first: MMMM must not be eaten by MM. %OS takes the seconds AND any
  # fractional part, so SSS is folded into it below rather than mapped separately.
  toks <- list(
    c("YYYY", "%Y"), c("YY", "%y"),
    c("MMMM", "%B"), c("MMM", "%b"), c("MM", "%m"), c("M", "%m"),
    c("DD", "%d"), c("D", "%d"),
    c("HH", "%H"), c("H", "%H"),
    c("hh", "%I"), c("h", "%I"),
    c("mm", "%M"), c("m", "%M"),
    c("ss", "%S"), c("s", "%S"),
    c("SSS", "%OS"),
    c("A", "%p"), c("a", "%p"),
    c("ZZ", "%z"), c("Z", "%z")
  )
  out <- character(0)
  i <- 1
  n <- nchar(fmt)
  while (i <= n) {
    ch <- substr(fmt, i, i)
    if (identical(ch, "[")) {
      end <- regexpr("]", substr(fmt, i, n), fixed = TRUE)
      if (end == -1) { out <- c(out, ch); i <- i + 1; next }
      out <- c(out, substr(fmt, i + 1, i + end - 2))
      i <- i + end
      next
    }
    matched <- FALSE
    for (t in toks) {
      if (identical(substr(fmt, i, i + nchar(t[1]) - 1), t[1])) {
        out <- c(out, t[2]); i <- i + nchar(t[1]); matched <- TRUE; break
      }
    }
    if (!matched) { out <- c(out, ch); i <- i + 1 }
  }
  res <- paste(out, collapse = "")
  # "%S.%OS" would demand the seconds twice; R's %OS already consumes "30.500".
  res <- gsub("%S.%OS", "%OS", res, fixed = TRUE)
  res
}

# Digit width each numeric dayjs token accepts in the JS engine. strptime's %H, %M, %S,
# %d and %m read one OR two digits, but the app parses with dayjs strict mode, where a
# double-width token (HH mm ss DD MM hh) needs exactly two digits and a single-width one
# (H m s D M h) takes one or two (parseTimeStrict in TimeUtils.js). Without this gate the
# port reads "9:30:00" under HH:mm:ss, which the app leaves blank. Tokens not listed
# (month names, meridiem, offsets) are not width-checked. Mirrors dayjs_width_pattern().
.dayjs_width_pattern <- function(fmt) {
  if (is.null(fmt) || !is.character(fmt) || !nzchar(fmt)) return(NULL)
  widths <- list(
    YYYY = "[0-9]{4}", YY = "[0-9]{2}",
    MMMM = ".+?", MMM = ".+?", MM = "[0-9]{2}", M = "[0-9]{1,2}",
    DD = "[0-9]{2}", D = "[0-9]{1,2}",
    HH = "[0-9]{2}", H = "[0-9]{1,2}",
    hh = "[0-9]{2}", h = "[0-9]{1,2}",
    mm = "[0-9]{2}", m = "[0-9]{1,2}",
    ss = "[0-9]{2}", s = "[0-9]{1,2}",
    SSS = "[0-9]{3}",
    A = ".+?", a = ".+?", ZZ = ".+?", Z = ".+?"
  )
  esc <- function(x) gsub("([][{}()+*^$|\\\\?.])", "\\\\\\1", x, perl = TRUE)
  out <- character(0)
  i <- 1
  n <- nchar(fmt)
  while (i <= n) {
    ch <- substr(fmt, i, i)
    if (identical(ch, "[")) {
      end <- regexpr("]", substr(fmt, i, n), fixed = TRUE)
      if (end != -1) {
        out <- c(out, esc(substr(fmt, i + 1, i + end - 2)))
        i <- i + end
        next
      }
    }
    matched <- FALSE
    for (t in names(widths)) {
      if (identical(substr(fmt, i, i + nchar(t) - 1), t)) {
        out <- c(out, widths[[t]]); i <- i + nchar(t); matched <- TRUE; break
      }
    }
    if (!matched) { out <- c(out, esc(ch)); i <- i + 1 }
  }
  paste0("^", paste(out, collapse = ""), "$")
}

.decompress <- function(col, raw) {
  # AWD records store a regular grid as {start, step, length} rather than every value.
  if (identical(col$compression, "awd") && is.list(raw) && !is.null(raw$start)) {
    # The header's start is a wall clock with no zone: with a zone it is resolved there
    # (Column.getData, phase 3), and the samples follow it in elapsed time.
    start <- raw$start
    zone <- if (identical(col$type, "time")) parse_zone_of(col, list()) else NULL
    if (!is.null(zone)) start <- wall_clock_to_instant(start, zone)
    return(start + seq_len(as.integer(raw$length)) * raw$step - raw$step)
  }
  raw
}

# Numbers saved as TEXT in a number column (core/numericTextMigration.js). The importer's own
# number test (importColumnTypes.js numberFromText: PapaParse's FLOAT and its +/-2^53 bound).
.NUMERIC_TEXT <- "^\\s*-?([0-9]+\\.?|\\.[0-9]+|[0-9]+\\.[0-9]+)([eE][-+]?[0-9]+)?\\s*$"
.MISSING_MARKERS <- c("NaN", "NA", "null")

.is_text_cell <- function(v) is.character(v) && length(v) == 1 && !is.na(v)

# The number a text cell reads as under the import rule, or NULL.
.number_from_text <- function(v) {
  if (!.is_text_cell(v) || !grepl(.NUMERIC_TEXT, v, perl = TRUE)) return(NULL)
  n <- as.numeric(v)
  if (abs(n) < 2^53) n else NULL
}

# A number column's values with numeric text read as numbers and blank text as missing (NA);
# other values unchanged. Values that are then all numbers or missing come back as a numeric
# vector, as an export writes a number column.
.coerce_numeric_text <- function(d) {
  if (is.character(d)) d <- as.list(d)
  if (!is.list(d) || !length(d)) return(d)
  is_txt <- vapply(d, .is_text_cell, logical(1))
  if (!any(is_txt)) return(d)
  for (i in which(is_txt)) {
    v <- d[[i]]
    if (grepl("^\\s*$", v, perl = TRUE)) {
      d[i] <- list(NA_real_)
    } else {
      n <- .number_from_text(v)
      if (!is.null(n)) d[[i]] <- n
    }
  }
  num_or_missing <- vapply(d, function(v) is.null(v) || (length(v) == 1 &&
    (is.numeric(v) || (is.logical(v) && is.na(v)))), logical(1))
  if (all(num_or_missing)) {
    return(vapply(d, function(v) if (is.null(v)) NA_real_ else as.numeric(v), numeric(1)))
  }
  d
}

# columnWarnings.js nonNumericTextWarning: text in a number column that is not a number (nor
# blank, nor a missing marker), which every analysis reads as missing; or NULL.
.non_numeric_text_warning <- function(d) {
  if (!is.list(d)) return(NULL)
  bad <- Filter(function(v) .is_text_cell(v) && !grepl("^\\s*$", v, perl = TRUE) &&
    !(v %in% .MISSING_MARKERS) && is.null(.number_from_text(v)), d)
  if (!length(bad)) return(NULL)
  one <- length(bad) == 1
  sprintf('%d %s not a number (e.g. "%s"), so %s read as missing.', length(bad),
          if (one) "value is" else "values are", bad[[1]], if (one) "it is" else "they are")
}

# Values of a column, with referencing, decompression, time parsing, bin centring and any
# column processes applied — mirroring Column.get_data().
col_data <- function(col, cols, raw_data) {
  if (is.null(col)) return(list())
  if (col_is_ref(col)) {
    ref <- cols[[as.character(col$ref_id)]]
    return(if (is.null(ref)) list() else col_data(ref, cols, raw_data))
  }
  key <- as.character(col$data)
  raw <- if (!is.null(col$data) && !is.null(raw_data[[key]])) raw_data[[key]] else list()
  d <- .decompress(col, raw)
  if (identical(col$type, "number")) {
    # Numbers saved as text read as numbers, blank text as missing; other text stays and the
    # column warns once, as the app does on load (numericTextMigration.js, columnWarnings.js).
    d <- .coerce_numeric_text(d)
    w <- .non_numeric_text_warning(d)
    if (!is.null(w)) {
      warned <- if (is.environment(col$dst_warned)) col$dst_warned else .dst_warned
      node <- sprintf('Column "%s"', if (is.null(col$name)) "" else col$name)
      key <- paste(col$id, node, "text", sep = "\r")
      if (is.null(warned[[key]])) {
        assign(key, TRUE, envir = warned)
        node_warning(node, w)
      }
    }
  }
  if (identical(col$type, "time") && !identical(col$compression, "awd")) {
    v <- unlist(d, use.names = FALSE)
    # Already-numeric (UNIX ms, e.g. written by SimulatedData) is left alone; only strings
    # need parsing. as.POSIXct handles ISO 8601, which is what sessions store.
    if (length(v) && is.character(v)) {
      # Gaps must be excluded BEFORE parsing, not parsed and discarded after. An empty
      # string makes as.POSIXct ERROR ("character string is not in a standard unambiguous
      # format") rather than return NA — and an error is not a warning, so suppressWarnings
      # does not catch it and the whole generated script aborts. A blank cell is what a CSV
      # with a missing epoch looks like, i.e. the normal case for actigraphy, so this was an
      # abort on ordinary data. Plain NA parses fine; it is specifically "" that throws.
      # Gaps stay NA, matching the JS engine, which maps null/'' to null for the same reason.
      parsed <- rep(NA_real_, length(v))
      ok <- !is.na(v) & nzchar(v)
      # Values the app's strict parse rejects on digit width are gaps too.
      widths <- .dayjs_width_pattern(col$time_format)
      if (!is.null(widths)) ok <- ok & grepl(widths, v, perl = TRUE)
      if (any(ok)) {
        fmt <- .strptime_from_dayjs(col$time_format)
        p <- NULL
        if (!is.null(fmt)) {
          vv <- v[ok]
          # R's %z reads only "+0530": strip the colon from a "+05:30" offset and read a
          # trailing "Z" as "+0000" (STAT-16 zone-qualified imports).
          if (grepl("%z", fmt, fixed = TRUE)) {
            vv <- sub("([+-][0-9]{2}):([0-9]{2})$", "\\1\\2", vv, perl = TRUE)
            vv <- sub("Z$", "+0000", vv, perl = TRUE)
          }
          p <- suppressWarnings(as.POSIXct(vv, tz = "UTC", format = fmt))
          # All-NA means the translation was wrong, not that the data is bad; fall back
          # rather than return a column of NA.
          if (all(is.na(p))) p <- NULL
        }
        if (is.null(p)) {
          p <- suppressWarnings(as.POSIXct(v[ok], tz = "UTC",
                                           tryFormats = c("%Y-%m-%dT%H:%M:%OSZ",
                                                          "%Y-%m-%dT%H:%M:%OS",
                                                          "%Y-%m-%d %H:%M:%OS",
                                                          "%Y-%m-%d")))
        }
        parsed[ok] <- as.numeric(p) * 1000
      }
      # Zone-less text with a zone (phase 3): the parse above is the wall clock read as UTC;
      # resolve it to the instants it names in the zone, with the repeated and skipped hours
      # of a daylight-saving change, exactly as the app does (resolve_wall_clocks).
      zone <- parse_zone_of(col, raw_data)
      if (!is.null(zone)) {
        r <- resolve_wall_clocks(parsed, zone)
        parsed <- r$instants
        attr(parsed, "wall_clock_counts") <- list(zone = zone, repeated = r$repeated,
          secondPass = r$secondPass, unordered = r$unordered, skipped = r$skipped)
        # The app shows these on the column (columnWarnings.js), printed once per load.
        warned <- if (is.environment(col$dst_warned)) col$dst_warned else .dst_warned
        for (w in dst_count_warnings(attr(parsed, "wall_clock_counts"))) {
          node <- sprintf('Column "%s"', if (is.null(col$name)) "" else col$name)
          key <- paste(col$id, node, w, sep = "\r")
          if (is.null(warned[[key]])) {
            assign(key, TRUE, envir = warned)
            node_warning(node, w)
          }
        }
      }
      d <- parsed
    }
  }
  if (identical(col$type, "bin")) {
    # getData reports bin CENTRES (core/binColumn.js): start + binWidth / 2, or for a
    # BinnedData cuts column (binWidth null) the midpoint of each bin's two edges.
    d <- unlist(d, use.names = FALSE)
    d <- d + bin_half_width(d, if (is.null(col$cuts_list)) col$bin_width else NULL,
                            col$cuts_list)
  }
  for (entry in col$processes) {
    fname <- if (!is.null(entry$funcname)) entry$funcname else entry$name
    if (!is.null(fname)) {
      d <- run_column_process(tolower(gsub(" ", "", fname)), d, entry$args, cols, raw_data)
    }
  }
  d
}

# Hours since the column's own start. Time columns hold epoch ms; everything else is already
# in whatever unit the user chose, so only the offset is removed.
col_hours <- function(col, cols, raw_data) {
  d <- suppressWarnings(as.numeric(unlist(col_data(col, cols, raw_data), use.names = FALSE)))
  if (!length(d)) return(numeric(0))
  baseline <- min(d, na.rm = TRUE)
  # A time column of bin CENTRES counts from the START of its first bin (binColumn.js).
  if (identical(col$type, "time"))
    (d - (baseline - time_bin_lead_hours(col, cols) * 3600000)) / 3600000
  else d - baseline
}

# x-axis values for a column: hours-since-start for time columns, raw otherwise.
t_for_col <- function(col, cols, raw_data) {
  if (is.null(col)) return(numeric(0))
  if (identical(col$type, "time")) col_hours(col, cols, raw_data)
  else suppressWarnings(as.numeric(unlist(col_data(col, cols, raw_data), use.names = FALSE)))
}

# args$out[[key]], tolerating the legacy {val: id} form.
out_id <- function(args, key) {
  o <- args$out
  if (is.null(o) || is.null(o[[key]])) return(-1)
  v <- o[[key]]
  if (is.list(v) && !is.null(v$val)) v$val else v
}

# Normalise yIN: scalar -> list(scalar), NULL/-1 -> empty, list -> list.
id_list <- function(y) {
  if (is.null(y)) return(integer(0))
  v <- unlist(y, use.names = FALSE)
  v <- v[!is.na(v) & v != -1]
  as.integer(v)
}

# The name a node writes into an output column as DATA for input column `cid` (the `variable`
# of Describe data and Normality test, Correlation's var_i/var_j, Logistic regression's term).
# The app writes the column's DISPLAY name ("Residuals: y" for resid_191_15) and bakes it into
# the node's args as `_inputLabels` (id -> label), because working out a node output's label
# needs the app's label tables. Without a baked label (a session saved before the app baked
# them) this is the stored name, as the app wrote then.
input_label <- function(args, env, cid) {
  key <- as.character(cid)
  baked <- args[["_inputLabels"]]
  if (is.list(baked)) {
    lab <- baked[[key]]
    if (is.character(lab) && length(lab) == 1 && !is.na(lab) && nzchar(lab)) return(lab)
  }
  nm <- env$cols[[key]]$name
  if (is.null(nm) || !length(nm) || is.na(nm) || !nzchar(nm)) key else nm
}

# Write values into raw_data (an environment, so later processes see them) and update meta.
set_col <- function(env, cols, id, values, type = NULL, time_format = NULL) {
  if (is.null(id) || id == -1) return(invisible(FALSE))
  env$raw_data[[as.character(id)]] <- values
  key <- as.character(id)
  if (!is.null(env$cols[[key]])) {
    env$cols[[key]]$data <- id
    env$cols[[key]]$compression <- NULL
    if (!is.null(type)) env$cols[[key]]$type <- type
    if (!is.null(time_format)) env$cols[[key]]$time_format <- time_format
  }
  invisible(TRUE)
}

# ---------------------------------------------------------------------------
# Trend fitting
# ---------------------------------------------------------------------------

# Ordinary least squares via qr.solve, which is what np.polyfit and linear_regression reduce
# to. Returned coefficients are ASCENDING in power, matching the Python's `coeffs`.
linear_regression <- function(x, y) {
  ok <- is.finite(x) & is.finite(y)
  x <- x[ok]; y <- y[ok]
  n <- length(x)
  if (n < 2) return(list(slope = NA_real_, intercept = NA_real_,
                         rmse = NA_real_, rSquared = NA_real_))
  fit <- qr.solve(cbind(1, x), y)
  pred <- fit[1] + fit[2] * x
  rss <- sum((y - pred)^2)
  ss_tot <- sum((y - mean(y))^2)
  list(slope = fit[2], intercept = fit[1],
       rmse = sqrt(rss / n),
       rSquared = if (ss_tot > 0) 1 - rss / ss_tot else 0)
}

# trendfit.js _fitExponentialOffset: y = c + a*exp(b*x) by nonlinear least squares on the
# original scale; a is the distance from the asymptote c at x = 0, b the rate per x unit.
# Internally u = (x - x0) / span and s = b*span, the exponential anchored where it is largest
# (ua = 0 for s < 0, 1 for s > 0). Same profile grid as the app (|s| = 10^(k/10),
# k = -20..20, both signs, (A, c) solved linearly for each s), then R's own optimize()
# (Brent) on the profile and an nls(algorithm = "plinear") polish (Golub-Pereyra variable
# projection). Same no-curvature rule as the app: best grid point at the smallest |s|, a
# constant y, or a fit no better than the least-squares line, and the fit reduces to that
# line (a, b, c NaN, reducedToLine TRUE).
.expo_project <- function(u, y, s) {
  ua <- if (s > 0) 1 else 0
  g <- exp(s * (u - ua))
  dg <- g - mean(g)
  sgg <- sum(dg * dg)
  A <- if (sgg > 0) sum(dg * (y - mean(y))) / sgg else 0
  C <- mean(y) - A * mean(g)
  list(A = A, C = C, ua = ua, g = g, sse = sum((y - C - A * g)^2))
}
.fit_exponential_offset <- function(xa, ya) {
  line <- function() {
    reg <- linear_regression(xa, ya)
    list(parameters = list(a = NaN, b = NaN, c = NaN, slope = reg$slope,
                           intercept = reg$intercept, reducedToLine = TRUE),
         fitted = reg$slope * xa + reg$intercept)
  }
  if (length(xa) < 3) return(line())
  x0 <- min(xa); span <- max(xa) - x0
  if (!(span > 0) || !(max(ya) > min(ya))) return(line())
  u <- (xa - x0) / span
  K <- 20
  best <- NULL
  for (sg in c(-1, 1)) for (k in -K:K) {
    pr <- .expo_project(u, ya, sg * 10^(k / 10))
    if (is.finite(pr$sse) && (is.null(best) || pr$sse < best$sse))
      best <- list(sign = sg, k = k, sse = pr$sse)
  }
  if (is.null(best) || best$k == -K) return(line())
  prof <- function(L) .expo_project(u, ya, best$sign * 10^L)$sse
  opt <- optimize(prof, c((best$k - 1) / 10, min(best$k + 1, K) / 10), tol = 1e-12)
  L <- if (opt$objective <= best$sse) opt$minimum else best$k / 10
  if (L <= -K / 10) return(line())
  s0 <- best$sign * 10^L
  ua0 <- if (s0 > 0) 1 else 0
  # warnOnly: a polish that stalls (already at the optimum) keeps its last s, checked below.
  pol <- tryCatch(suppressWarnings(
    nls(ya ~ cbind(1, exp(s * (u - ua0))), start = list(s = s0), algorithm = "plinear",
        control = nls.control(maxiter = 200, tol = 1e-10, scaleOffset = 1,
                              warnOnly = TRUE))),
    error = function(e) NULL)
  s <- if (!is.null(pol) && is.finite(coef(pol)[["s"]])) coef(pol)[["s"]] else s0
  pr <- .expo_project(u, ya, s)
  if (!(pr$sse <= opt$objective)) { s <- s0; pr <- .expo_project(u, ya, s) }
  fitted <- pr$C + pr$A * pr$g
  ln <- line()
  if (!(pr$sse < sum((ya - ln$fitted)^2))) return(ln)
  b <- s / span
  list(parameters = list(a = pr$A * exp(-s * pr$ua - b * x0), b = b, c = pr$C),
       fitted = fitted)
}

fit_trend <- function(x, y, model = "linear", poly_degree = 2) {
  xa <- suppressWarnings(as.numeric(unlist(x, use.names = FALSE)))
  ya <- suppressWarnings(as.numeric(unlist(y, use.names = FALSE)))
  ok <- is.finite(xa) & is.finite(ya)
  xa <- xa[ok]; ya <- ya[ok]
  if (!length(xa)) return(NULL)
  fin <- function(pred) {
    rss <- sum((ya - pred)^2)
    ss_tot <- sum((ya - mean(ya))^2)
    list(rmse = sqrt(rss / length(xa)),
         rSquared = if (ss_tot > 0) 1 - rss / ss_tot else 0)
  }
  if (identical(model, "linear")) {
    reg <- linear_regression(xa, ya)
    pred <- reg$slope * xa + reg$intercept
    return(list(parameters = list(slope = reg$slope, intercept = reg$intercept),
                fitted = pred, rmse = reg$rmse, rSquared = reg$rSquared))
  }
  if (identical(model, "exponential")) {
    reg <- linear_regression(xa, log(ya))
    a <- exp(reg$intercept); b <- reg$slope
    pred <- a * exp(b * xa); m <- fin(pred)
    return(list(parameters = list(a = a, b = b), fitted = pred,
                rmse = m$rmse, rSquared = m$rSquared))
  }
  if (identical(model, "exponentialOffset")) {
    eo <- .fit_exponential_offset(xa, ya); m <- fin(eo$fitted)
    return(list(parameters = eo$parameters, fitted = eo$fitted,
                rmse = m$rmse, rSquared = m$rSquared))
  }
  if (identical(model, "logarithmic")) {
    reg <- linear_regression(log(xa), ya)
    a <- reg$intercept; b <- reg$slope
    pred <- a + b * log(xa); m <- fin(pred)
    return(list(parameters = list(a = a, b = b), fitted = pred,
                rmse = m$rmse, rSquared = m$rSquared))
  }
  if (identical(model, "polynomial")) {
    deg <- as.integer(poly_degree)
    des <- outer(xa, 0:deg, `^`)
    coeffs <- qr.solve(des, ya)          # ascending powers, as the Python stores them
    pred <- as.vector(des %*% coeffs); m <- fin(pred)
    return(list(parameters = list(coeffs = coeffs), fitted = pred,
                rmse = m$rmse, rSquared = m$rSquared))
  }
  NULL
}

evaluate_trend_at_points <- function(parameters, model, x_points) {
  xa <- suppressWarnings(as.numeric(unlist(x_points, use.names = FALSE)))
  if (identical(model, "linear")) return(parameters$slope * xa + parameters$intercept)
  if (identical(model, "exponential")) return(parameters$a * exp(parameters$b * xa))
  if (identical(model, "exponentialOffset")) {
    if (isTRUE(parameters$reducedToLine)) return(parameters$slope * xa + parameters$intercept)
    return(parameters$c + parameters$a * exp(parameters$b * xa))
  }
  if (identical(model, "logarithmic")) return(parameters$a + parameters$b * log(xa))
  if (identical(model, "polynomial")) {
    co <- unlist(parameters$coeffs, use.names = FALSE)
    return(as.vector(outer(xa, seq_along(co) - 1, `^`) %*% co))
  }
  rep(NA_real_, length(xa))
}

# ---------------------------------------------------------------------------
# Smoothing
# ---------------------------------------------------------------------------

# smoothing.js movingAverage, exactly: a centred window of `window` samples, (w - 1) / 2 each
# side for an odd w, w / 2 - 1 before and w / 2 after for an even w (stats::filter(sides = 2)),
# clipped at the ends; missing values (house rule) skipped. "weighted" weights a neighbour
# max(0, window - distance), "exponential" exp(-distance / (window / 3)). A window with
# nothing usable keeps the input value.
# `align` (smoothing.js ALIGN): "centred"; "trailing" = the sample and the w - 1 before it;
# "forward-reverse" = trailing forward, then trailing over the reversed result, a missing sample
# skipped by both passes.
moving_average <- function(y, window = 5, type = "simple", align = "centred") {
  if (identical(align, "forward-reverse")) {
    fwd <- moving_average(y, window, type, "trailing")
    miss <- vapply(as.list(y), .js_invalid, logical(1))
    fwd <- as.list(fwd)
    fwd[miss] <- list(NULL)
    return(rev(moving_average(rev(fwd), window, type, "trailing")))
  }
  y <- as.list(y)
  n <- length(y)
  out <- vapply(y, function(v) if (is.null(v) || length(v) != 1) NA_real_
                else suppressWarnings(as.numeric(v)), numeric(1))
  w_int <- if (isTRUE(window >= 1)) floor(window) else 0
  if (identical(align, "trailing")) {
    before <- if (w_int >= 1) w_int - 1 else 0
    after <- 0
  } else {
    before <- if (w_int >= 1) floor((w_int - 1) / 2) else 0
    after <- floor(w_int / 2)
  }
  res <- out
  for (i in seq_len(n)) {
    total <- 0; count <- 0; wsum <- 0
    for (j in max(1, i - before):min(n, i + after)) {
      if (.js_invalid(y[[j]])) next
      yj <- .js_number(y[[j]])
      d <- abs(i - j)
      if (identical(type, "simple")) { total <- total + yj; count <- count + 1 }
      else if (identical(type, "weighted")) {
        w <- max(0, window - d); total <- total + yj * w; wsum <- wsum + w
      } else if (identical(type, "exponential")) {
        w <- exp(-d / (window / 3)); total <- total + yj * w; wsum <- wsum + w
      }
    }
    res[i] <- if (identical(type, "simple")) { if (count > 0) total / count else out[i] }
              else if (wsum > 0) total / wsum else out[i]
  }
  res
}

# Whittaker-Eilers: minimise ||y - z||^2 + lambda * ||D_order z||^2, the system the JS solves
# by banded Cholesky, solved densely here. Fewer than 3 points, or no more than `order`,
# are returned unchanged (smoothing.js whittakerEilers).
whittaker_eilers <- function(y, lambda = 100, order = 2) {
  v <- suppressWarnings(as.numeric(unlist(y, use.names = FALSE)))
  n <- length(v)
  if (n < 3 || n <= order) return(v)
  d <- diag(n)
  for (k in seq_len(order)) d <- diff(d)
  as.vector(solve(diag(n) + lambda * crossprod(d), v))
}

# smoothing.js savitzkyGolay: the polynomial's centre weights on every FULL window; the first
# and last floor(window / 2) points stay as they are, and a window longer than the series
# leaves it untouched. An even window grows by one.
savitzky_golay <- function(y, window = 5, poly_order = 2) {
  v <- suppressWarnings(as.numeric(unlist(y, use.names = FALSE)))
  n <- length(v)
  if (window %% 2 == 0) window <- window + 1
  half <- window %/% 2
  if (n - half <= half) return(v)
  z <- -half:half
  des <- outer(z, 0:poly_order, `^`)
  wts <- tryCatch(solve(crossprod(des), t(des))[1, ], error = function(e) rep(NaN, window))
  out <- v
  for (i in (half + 1):(n - half)) out[i] <- sum(wts * v[(i - half):(i + half)])
  out
}

# smoothing.js loess, step for step: h = max(floor(bandwidth * n), 1) nearest points (ties in
# index order), tricube weights on distance / max distance, a weighted straight line, or the
# weighted mean when the line is degenerate.
loess_smooth <- function(x, y, bandwidth = 0.3) {
  xs <- as.numeric(x); ys <- as.numeric(y)
  n <- length(xs)
  h <- max(floor(bandwidth * n), 1)
  out <- numeric(n)
  for (i in seq_len(n)) {
    d <- abs(xs[i] - xs)
    nb <- order(d, method = "radix")[seq_len(h)]   # radix is stable: ties keep index order
    max_d <- d[nb[h]]
    u <- d[nb] / (if (max_d == 0) 1 else max_d)
    w <- ifelse(u >= 1, 0, (1 - u^3)^3)
    sw <- sum(w); swx <- sum(w * xs[nb]); swy <- sum(w * ys[nb])
    swxx <- sum(w * xs[nb] * xs[nb]); swxy <- sum(w * xs[nb] * ys[nb])
    den <- sw * swxx - swx * swx
    out[i] <- if (abs(den) < 1e-10) swy / sw else {
      slope <- (sw * swxy - swx * swy) / den
      slope * xs[i] + (swy - slope * swx) / sw
    }
  }
  out
}

# smoothing.js smoothArrays with the JS option names and `?? default` defaults; an unknown
# smoother type is the moving average.
smooth_arrays <- function(x_vals, y_vals, smoother_type, options = list()) {
  g <- function(k, d) if (!is.null(options[[k]])) options[[k]] else d
  st <- if (is.null(smoother_type)) "moving" else smoother_type
  y <- if (identical(st, "whittaker"))
         whittaker_eilers(y_vals, g("whittakerLambda", 100), g("whittakerOrder", 2))
       else if (identical(st, "savitzky"))
         savitzky_golay(y_vals, g("savitzkyWindowSize", 5), g("savitzkyPolyOrder", 2))
       else if (identical(st, "loess")) loess_smooth(x_vals, y_vals, g("loessBandwidth", 0.3))
       else moving_average(y_vals, g("movingAvgWindowSize", 5), g("movingAvgType", "simple"),
                           g("movingAvgAlign", "centred"))
  list(x = x_vals, y = y)
}

# ======================================================================================
# Actogram marker rules (plan docs/plans/2026-09-30-actogram-marker-rules-and-outputs.md,
# Phase B2). A one-for-one port of the pure JS modules the app computes a rule's eight output
# ports from, mirroring the Python port function for function:
#
#   plots/Actogram/onsetUnwrap.js      find_centile_value, find_best_match_index, active_test,
#                                      match_template_markers, on_bin_grid, match_run_markers,
#                                      detect_markers, marker_absolute_times,
#                                      unwrap_onsets, wrap_phase_to_row
#   plots/Actogram/detectionSettings.js detection_setting
#   plots/Actogram/markerSelection.js  fit_day_range, is_day_selected, selection_mask,
#                                      is_outside_fit_range
#   plots/Actogram/lineFit.js          fit_line (all four lock combinations, with the slope's
#                                      SE and 95% CI, .slope_interval)
#   plots/Actogram/harmonicCheck.js    harmonic_check (over this runtime's lomb_scargle)
#   plotbits/helpers/wrangleData.js    kahan_linear_regression (the app's linearRegression)
#   plots/plotMetricDefs.js            rule_output_values
#
# plus the row folding at the plot's startTime (Actogram.svelte), a rule's cfg adapter
# (markerRules.svelte.js ruleCfg) and a block's deriveds (PhaseMarker.svelte). The
# `actogramMarkers` parity fixtures compare every intermediate, not only the outputs.
#
# JS semantics reproduced on purpose: `%` is a remainder with the sign of the dividend
# (.js_mod, not R's %% which takes the divisor's sign), Math.round rounds half up
# (js_round), `x || d` treats 0 and NaN as missing, sorts are stable, and the sums JS
# compensates (KahanSum) are compensated here. R is 1-indexed; every row index below is
# kept 0-based, as in JS, and shifted only where a vector is subscripted.
# ======================================================================================

.js_mod <- function(a, b) {
  r <- a %% b
  if (is.finite(a) && a < 0 && r != 0) r - b else r
}

.is_fin <- function(v) is.numeric(v) && length(v) == 1 && !is.na(v) && is.finite(v)

# JS Number(v) for one cell: a double, NaN where JS gives NaN. Strings follow JS syntax, not
# R's: "0x10" is 16 and "Infinity" is Inf, while "inf", "1_000" and "TRUE" are NaN (R's
# as.numeric reads "inf" and "infinity" as Inf). NULL is 0 as in JS; callers apply the house
# rule (.js_invalid) first, which treats it as missing.
.js_number <- function(v) {
  if (is.null(v)) return(0)
  if (is.list(v)) v <- if (length(v) == 1) v[[1]] else return(NaN)
  if (length(v) != 1) return(NaN)
  if (is.logical(v)) return(if (is.na(v)) NaN else if (v) 1 else 0)
  if (is.numeric(v)) return(if (is.na(v)) NaN else as.numeric(v))
  if (!is.character(v) || is.na(v)) return(NaN)
  t <- .js_trim(v)
  if (!nzchar(t)) return(0)
  if (t %in% c("Infinity", "+Infinity")) return(Inf)
  if (t == "-Infinity") return(-Inf)
  if (grepl("^[+-]?(?:[0-9]+\\.?[0-9]*|\\.[0-9]+)(?:[eE][+-]?[0-9]+)?$", t, perl = TRUE))
    return(as.numeric(t))
  if (grepl("^0[xXoObB][0-9A-Za-z]+$", t, perl = TRUE)) {
    base <- switch(tolower(substr(t, 2, 2)), x = 16, o = 8, b = 2)
    vals <- match(strsplit(tolower(substr(t, 3, nchar(t))), "")[[1]],
                  c(as.character(0:9), letters)) - 1
    if (anyNA(vals) || any(vals >= base)) return(NaN)
    out <- 0
    for (d in vals) out <- out * base + d
    return(out)
  }
  NaN
}

# stats.js isInvalidValue (the house rule) on one value: NULL/NA, a blank or whitespace-only
# string, or NaN after JS Number() coercion. Logicals and +-Inf are NOT invalid.
.js_invalid <- function(v) {
  if (is.null(v)) return(TRUE)
  if (is.list(v)) v <- if (length(v) == 1) v[[1]] else return(TRUE)
  if (is.null(v) || length(v) != 1) return(TRUE)
  if (is.character(v) && !is.na(v) && !nzchar(.js_trim(v))) return(TRUE)
  is.nan(.js_number(v))
}

# The present values of a column as numbers (JS presentNumbers): house rule, then Number().
.present_numbers <- function(values) {
  vals <- as.list(values)
  keep <- !vapply(vals, .js_invalid, logical(1))
  vapply(vals[keep], .js_number, numeric(1))
}

# KahanSum as utils/numerics.js has it: a closure over (sum, c), no NaN skipping.
.kahan <- function() {
  s <- 0; cc <- 0
  list(add = function(v) { y <- v - cc; t <- s + y; cc <<- t - s - y; s <<- t },
       value = function() s)
}

# JS division: x / 0 is +-Inf and 0 / 0 is NaN. R already does this for doubles.
kahan_linear_regression <- function(x, y) {
  n <- length(x)
  if (n != length(y) || n == 0) stop("Input arrays must have the same non-zero length")
  kx <- .kahan(); ky <- .kahan(); kxy <- .kahan(); kxx <- .kahan()
  for (i in seq_len(n)) {
    kx$add(x[i]); ky$add(y[i]); kxy$add(x[i] * y[i]); kxx$add(x[i] * x[i])
  }
  sx <- kx$value(); sy <- ky$value(); sxy <- kxy$value(); sxx <- kxx$value()
  slope <- (n * sxy - sx * sy) / (n * sxx - sx * sx)
  intercept <- (sy - slope * sx) / n
  kt <- .kahan(); kr <- .kahan()
  mean_y <- sy / n
  for (i in seq_len(n)) {
    kt$add((y[i] - mean_y)^2)
    kr$add((y[i] - (slope * x[i] + intercept))^2)
  }
  list(slope = slope, intercept = intercept, rSquared = 1 - kr$value() / kt$value(),
       rmse = sqrt(kr$value() / n))
}

# --- onsetUnwrap.js: template matching ---------------------------------------------------

# The value at the centile of the non-zero, non-NaN values; NULL when there is none (JS
# `undefined`, against which every comparison is false).
find_centile_value <- function(data, centile) {
  f <- data[!is.na(data) & data != 0]
  s <- sort(f, method = "radix")
  idx <- ceiling((centile / 100) * length(s)) - 1
  if (idx >= 0 && idx < length(s)) s[idx + 1] else NULL
}

# 0-based start index of the best (strictly highest) cross-correlation, or -1.
find_best_match_index <- function(test, template) {
  best_idx <- -1; best <- -Inf
  last <- length(test) - length(template)
  if (last < 0) return(-1)
  for (i in 0:last) {
    corr <- 0
    for (j in seq_along(template)) corr <- corr + test[i + j] * template[j]
    if (corr > best) { best <- corr; best_idx <- i }
  }
  best_idx
}

# onsetUnwrap.js DETECTION_DEFAULTS: the onset rule and the bin scoring every rule uses.
DETECTION_DEFAULTS <- list(detection = "template", templateHrsBefore = 3, templateHrsAfter = 3,
                           centileThreshold = 50, thresholdMode = "centile", thresholdValue = 0,
                           minActiveBins = 4, windowBins = 6)
DETECTION_METHODS <- c("template", "threshold", "nofm")
THRESHOLD_MODES <- c("centile", "value")

# onsetUnwrap.js activeTest: a vectorised predicate for which bins of a window count as
# ACTIVE, or NULL when the window has no threshold. 'centile': above the centile of the
# window's non-zero values, at-or-above for a two-level window with nothing strictly above;
# 'value': strictly above the count threshold_value. NA/NaN is never active.
active_test <- function(window, centile = 50, threshold_mode = "centile", threshold_value = 0) {
  if (identical(threshold_mode, "value")) {
    thr <- if (.is_fin(threshold_value)) threshold_value else 0
    return(function(v) !is.na(v) & v > thr)
  }
  cv <- find_centile_value(window, centile)
  if (is.null(cv)) return(NULL)
  strict <- any(!is.na(window) & window > cv)
  at_or_above <- !strict && length(unique(window[!is.na(window)])) <= 2
  if (at_or_above) function(v) !is.na(v) & v >= cv else function(v) !is.na(v) & v > cv
}

# One detection per actogram row. x_by_period / y_by_period are lists keyed by the 0-based
# row as a string. Returns list(hours, times), NaN = none.
match_template_markers <- function(x_by_period, y_by_period, period_hrs, bin_size, hrs_before,
                                   hrs_after, centile, type, threshold_mode = "centile",
                                   threshold_value = 0) {
  N <- js_round(hrs_before / bin_size)
  M <- js_round(hrs_after / bin_size)
  template <- c(rep(if (identical(type, "onset")) -1 else 1, max(0, N)),
                rep(if (identical(type, "onset")) 1 else -1, max(0, M)))
  keys <- as.numeric(names(x_by_period))
  if (!length(keys)) return(list(hours = numeric(0), times = numeric(0)))
  max_period <- max(keys)
  hours <- numeric(0); times <- numeric(0)
  for (i in 0:max_period) {
    yi <- y_by_period[[as.character(i)]]
    if (is.null(yi) || !length(yi)) { hours <- c(hours, NaN); times <- c(times, NaN); next }
    yn <- y_by_period[[as.character(i + 1)]]
    has_next <- !is.null(yn) && length(yn)
    lead <- 0
    if (has_next) {
      data <- c(yi, yn)
      xs <- c(x_by_period[[as.character(i)]], x_by_period[[as.character(i + 1)]])
    } else {
      data <- yi
      xs <- x_by_period[[as.character(i)]]
    }
    # The threshold is this window's own (the borrowed bins below do not move it).
    # Active = strictly above the threshold. With no bin above it the match would be flat;
    # a TWO-LEVEL window (at most two distinct values: 0 / 1, 1 / 10) then counts
    # at-or-above as active instead, any other window (noisy data at a 100% centile) is
    # matched as before (onsetUnwrap.js activeTest); a count threshold instead when asked.
    # Still flat (nothing active, e.g. an all-zero window with no threshold; or one non-zero
    # level throughout): no marker, not a made-up one.
    is_active <- active_test(data, centile, threshold_mode, threshold_value)
    if (is.null(is_active)) {
      hours <- c(hours, NaN); times <- c(times, NaN); next
    }
    if (!any(is_active(data)) || all(is_active(data))) {
      hours <- c(hours, NaN); times <- c(times, NaN); next
    }
    # No next row to search into (onsetUnwrap.js): borrow up to N bins from the end of the
    # row before, so a transition fewer than N bins into this row still fits the template.
    yp <- y_by_period[[as.character(i - 1)]]
    if (!has_next && N > 0 && !is.null(yp) && length(yp)) {
      lead <- min(N, length(yp))
      xp <- x_by_period[[as.character(i - 1)]]
      data <- c(tail(yp, lead), data)
      xs <- c(tail(xp, lead), xs)
    }
    above_below <- ifelse(is_active(data), 1, -1)
    # The new state starts at template start + N (onsetUnwrap.js, FIT-6). A window shorter
    # than the template has no match (-1), and so no marker.
    start <- find_best_match_index(above_below, template)
    # onsetUnwrap.js: the best match must score above 0 (agree with more bins than it
    # disagrees with), or the window holds no transition of this kind and gets no marker.
    score <- if (start < 0) -Inf else sum(above_below[start + seq_along(template)] * template)
    best <- if (start < 0 || !(score > 0)) -1 else start + N
    if (best >= lead && best < length(xs)) {
      t <- xs[best + 1]
      raw <- t - i * period_hrs
      raw <- .js_mod(.js_mod(raw, period_hrs) + period_hrs, period_hrs)
      hours <- c(hours, raw); times <- c(times, t)
    } else {
      hours <- c(hours, NaN); times <- c(times, NaN)
    }
  }
  list(hours = hours, times = times)
}

# onsetUnwrap.js onBinGrid: the bins on their grid (slot k at x0 + k * bin_size, k 0-based),
# a slot no sample fell in a missing (NaN) bin, so a gap left by dropped blanks is not a
# neighbour. Without a usable bin_size the samples are taken as contiguous. `slot` is the
# 0-based grid index of each sample.
on_bin_grid <- function(x, y, bin_size) {
  if (!(.is_fin(bin_size) && bin_size > 0) || !length(x)) {
    return(list(x = x, y = y, slot = seq_along(x) - 1))
  }
  x0 <- x[1]
  slot <- vapply(x, function(v) js_round((v - x0) / bin_size), numeric(1))
  n <- max(slot) + 1
  gy <- rep(NaN, n)
  gx <- x0 + (seq_len(n) - 1) * bin_size
  taken <- rep(FALSE, n)
  for (k in seq_along(slot)) {
    g <- slot[k]
    if (g < 0 || taken[g + 1]) next # out of order or a duplicate: the first sample wins
    taken[g + 1] <- TRUE
    gy[g + 1] <- y[k]
    gx[g + 1] <- x[k]
  }
  list(x = gx, y = gy, slot = slot)
}

# onsetUnwrap.js matchRunMarkers: the threshold-crossing (N = M = 1) and N-of-M rules.
# Onset: the FIRST active bin of the row that follows a quiet bin and starts a run of M bins
# (on into the next row; cut short only by the record) holding at least N active. Offset:
# the LAST active bin followed by a quiet bin that ends such a run (back into the row
# before); the marker is the quiet bin after it. A missing value (or a bin dropped as blank,
# on_bin_grid) is neither active nor quiet. The threshold is this row's and the next's.
# Indices k below are 0-based, as in JS.
match_run_markers <- function(x_by_period, y_by_period, period_hrs, type, min_active_bins = 1,
                              window_bins = 1, centile = 50, threshold_mode = "centile",
                              threshold_value = 0, bin_size = NULL) {
  M <- max(1, js_round(if (.is_fin(window_bins)) window_bins else 1))
  N <- min(M, max(1, js_round(if (.is_fin(min_active_bins)) min_active_bins else 1)))
  keys <- as.numeric(names(x_by_period))
  if (!length(keys)) return(list(hours = numeric(0), times = numeric(0)))
  hours <- numeric(0); times <- numeric(0)
  row <- function(lst, i) { v <- lst[[as.character(i)]]; if (is.null(v)) numeric(0) else v }
  for (i in 0:max(keys)) {
    own <- row(y_by_period, i)
    if (!length(own)) { hours <- c(hours, NaN); times <- c(times, NaN); next }
    prev_y <- row(y_by_period, i - 1)
    prev_x <- if (length(prev_y)) row(x_by_period, i - 1) else numeric(0)
    next_y <- row(y_by_period, i + 1)
    next_x <- if (length(next_y)) row(x_by_period, i + 1) else numeric(0)
    is_active <- active_test(c(own, next_y), centile, threshold_mode, threshold_value)
    if (is.null(is_active)) { hours <- c(hours, NaN); times <- c(times, NaN); next }
    g <- on_bin_grid(c(prev_x, row(x_by_period, i), next_x), c(prev_y, own, next_y), bin_size)
    x <- g$x; y <- g$y
    lo <- g$slot[length(prev_y) + 1]
    hi <- g$slot[length(prev_y) + length(own)] + 1
    act <- is_active(y)
    quiet <- function(k) k >= 0 && k < length(y) && !is.na(y[k + 1]) && !act[k + 1]
    active_in <- function(a, b) {
      a <- max(0, a); b <- min(length(y), b)
      if (b <= a) 0 else sum(act[(a + 1):b])
    }
    found <- -1
    if (identical(type, "offset")) {
      for (k in seq(hi - 1, lo, by = -1)) {
        if (act[k + 1] && quiet(k + 1) && active_in(k - M + 1, k + 1) >= N) {
          found <- k + 1
          break
        }
      }
    } else {
      for (k in seq(lo, hi - 1)) {
        if (act[k + 1] && quiet(k - 1) && active_in(k, k + M) >= N) {
          found <- k
          break
        }
      }
    }
    if (found < 0) { hours <- c(hours, NaN); times <- c(times, NaN); next }
    t <- x[found + 1]
    raw <- t - i * period_hrs
    hours <- c(hours, .js_mod(.js_mod(raw, period_hrs) + period_hrs, period_hrs))
    times <- c(times, t)
  }
  list(hours = hours, times = times)
}

# onsetUnwrap.js detectMarkers: one detection per row by the block's rule.
detect_markers <- function(x_by_period, y_by_period, period_hrs, bin_size, type,
                           detection = "template", hrs_before = 3, hrs_after = 3, centile = 50,
                           threshold_mode = "centile", threshold_value = 0, min_active_bins = 4,
                           window_bins = 6) {
  if (identical(detection, "threshold")) {
    return(match_run_markers(x_by_period, y_by_period, period_hrs, type, 1, 1, centile,
                             threshold_mode, threshold_value, bin_size))
  }
  if (identical(detection, "nofm")) {
    return(match_run_markers(x_by_period, y_by_period, period_hrs, type, min_active_bins,
                             window_bins, centile, threshold_mode, threshold_value, bin_size))
  }
  match_template_markers(x_by_period, y_by_period, period_hrs, bin_size, hrs_before, hrs_after,
                         centile, type, threshold_mode, threshold_value)
}

# Absolute time of each row's marker: the detection's own time, else i * P + hour.
marker_absolute_times <- function(markers, period_hrs, times = NULL) {
  out <- numeric(length(markers))
  for (k in seq_along(markers)) {
    i <- k - 1
    t <- if (!is.null(times) && k <= length(times)) times[k] else NA
    h <- markers[k]
    out[k] <- if (!is.na(t) && is.finite(t)) t
              else if (!is.na(h) && is.finite(h)) i * period_hrs + h
              else NaN
  }
  out
}

# --- onsetUnwrap.js: unwrapping ----------------------------------------------------------

.wrap_half <- function(v, P) v - P * floor(v / P + 0.5)

.median_js <- function(a) {
  if (!length(a)) return(NaN)
  s <- sort(a, method = "radix")
  m <- length(s) %/% 2
  if (length(s) %% 2 == 1) s[m + 1] else (s[m] + s[m + 1]) / 2
}

.plain_mean <- function(v) {
  acc <- 0
  for (x in v) acc <- acc + x
  acc / length(v)
}

.seed_tau <- function(rows, ts, P) {
  o <- order(rows, method = "radix")
  r <- rows[o]; t <- ts[o]
  adjacent <- numeric(0); spaced <- numeric(0)
  if (length(r) >= 2) for (j in 2:length(r)) {
    g <- r[j] - r[j - 1]
    if (g < 1) next
    change <- .wrap_half(t[j] - t[j - 1] - g * P, P)
    if (g == 1) adjacent <- c(adjacent, change / g) else spaced <- c(spaced, change / g)
  }
  changes <- if (length(adjacent) >= 2) adjacent else c(adjacent, spaced)
  drift <- .median_js(changes)
  tau <- P + (if (is.finite(drift)) drift else 0)
  if (tau > 0) tau else P
}

.number_cycles <- function(sorted_t, sorted_rows, tau) {
  groups <- list(list(k = 0, ts = sorted_t[1], rows = sorted_rows[1]))
  ambiguous <- 0
  if (length(sorted_t) >= 2) for (j in 2:length(sorted_t)) {
    last <- groups[[length(groups)]]
    prev_t <- .plain_mean(last$ts)
    ratio <- (sorted_t[j] - prev_t) / tau
    n <- js_round(ratio)
    if (abs(ratio - n) > 0.25) ambiguous <- ambiguous + 1
    if (n <= 0) {
      last$ts <- c(last$ts, sorted_t[j]); last$rows <- c(last$rows, sorted_rows[j])
      groups[[length(groups)]] <- last
    } else {
      groups[[length(groups) + 1]] <- list(k = last$k + n, ts = sorted_t[j], rows = sorted_rows[j])
    }
  }
  list(groups = groups, ambiguous = ambiguous)
}

# Unwrap the selected per-row marker times into fit points whose slope is tau.
# xs = 1-indexed UNWRAPPED rows, ys = absolute time + P.
unwrap_onsets <- function(times, period_hrs, selected = NULL) {
  P <- period_hrs
  rows <- numeric(0); ts <- numeric(0)
  for (k in seq_along(times)) {
    sel <- if (!is.null(selected) && k <= length(selected)) selected[k] else NA
    if (!is.na(sel) && !isTRUE(as.logical(sel))) next
    t <- times[k]
    if (is.na(t) || !is.finite(t)) next
    rows <- c(rows, k - 1); ts <- c(ts, t)
  }
  if (!length(ts) || !(P > 0)) {
    return(list(xs = numeric(0), ys = numeric(0), n = 0, nDetections = length(ts),
                nMerged = 0, nAmbiguous = 0, seedTau = NaN))
  }
  o <- order(ts, method = "radix")
  st <- ts[o]; sr <- rows[o]
  tau <- .seed_tau(rows, ts, P)
  result <- NULL; prev_key <- ""
  for (pass in 1:5) {
    nc <- .number_cycles(st, sr, tau)
    groups <- nc$groups
    first_t <- .plain_mean(groups[[1]]$ts)
    x0 <- floor(first_t / P) + 1
    xs <- vapply(groups, function(g) x0 + g$k, numeric(1))
    ys <- vapply(groups, function(g) .plain_mean(g$ts) + P, numeric(1))
    result <- list(xs = xs, ys = ys, n = length(groups), nDetections = length(ts),
                   nMerged = length(ts) - length(groups), nAmbiguous = nc$ambiguous,
                   seedTau = tau)
    key <- paste(vapply(groups, function(g) format(g$k, scientific = FALSE), ""), collapse = ",")
    if (identical(key, prev_key) || length(xs) < 2) break
    prev_key <- key
    fitted <- kahan_linear_regression(xs, ys)$slope
    if (!is.finite(fitted) || fitted <= 0) break
    tau <- fitted
  }
  result
}

# The line's time of day in [0, P) in a row, from its unwrapped position there.
wrap_phase_to_row <- function(hour, tau, period_hrs) {
  if (is.null(hour) || is.na(hour) || !is.finite(hour)) return(NaN)
  period <- if (!is.null(tau) && !is.na(tau) && is.finite(tau) && tau > 0) tau else period_hrs
  v <- hour - period * floor(hour / period)
  if (v >= period_hrs) v <- v - period_hrs
  v
}

# --- markerSelection.js ------------------------------------------------------------------

fit_day_range <- function(line_min_day = NULL, line_max_day = NULL) {
  lo <- if (.is_fin(line_min_day)) max(1, line_min_day) else 1
  hi <- if (.is_fin(line_max_day)) line_max_day else Inf
  list(lo = lo, hi = hi)
}

# Whether 0-based row i enters the fit: ticked (missing = ticked) AND, when the range scopes
# the fit, inside lineMinDay..lineMaxDay.
is_day_selected <- function(i, selected_periods, range_scopes_fit = FALSE,
                            line_min_day = NULL, line_max_day = NULL) {
  v <- if (!is.null(selected_periods) && i + 1 <= length(selected_periods))
    selected_periods[[i + 1]] else NULL
  if (!is.null(v) && !is.na(v) && !isTRUE(as.logical(v))) return(FALSE)
  if (!isTRUE(range_scopes_fit)) return(TRUE)
  r <- fit_day_range(line_min_day, line_max_day)
  day <- i + 1
  day >= r$lo && day <= r$hi
}

selection_mask <- function(n, selected_periods, range_scopes_fit = FALSE,
                           line_min_day = NULL, line_max_day = NULL) {
  n <- max(0, as.integer(n))
  vapply(seq_len(n) - 1, function(i) is_day_selected(i, selected_periods, range_scopes_fit,
                                                     line_min_day, line_max_day), logical(1))
}

is_outside_fit_range <- function(i, range_scopes_fit = FALSE, line_min_day = NULL,
                                 line_max_day = NULL) {
  if (!isTRUE(range_scopes_fit)) return(FALSE)
  r <- fit_day_range(line_min_day, line_max_day)
  day <- i + 1
  day < r$lo || day > r$hi
}

# --- lineFit.js ---------------------------------------------------------------------------

# The marker line with tau (slope) and theta (time of day at ref_day) each fitted (NULL) or
# fixed. R2/RMSE are of the line as drawn against the markers, NA with no markers.
fit_line <- function(xs, ys, tau = NULL, theta = NULL, ref_day = 1, period_hrs = 24) {
  if (length(xs) != length(ys)) stop("fit_line: x and y must be arrays of the same length")
  n <- length(xs)
  tau_fixed <- .is_fin(tau)
  theta_fixed <- .is_fin(theta)
  x0 <- ref_day
  y0 <- (if (theta_fixed) theta else 0) + period_hrs * ref_day
  if (!tau_fixed && !theta_fixed) {
    if (n == 0) { slope <- NaN; intercept <- NaN }
    else { reg <- kahan_linear_regression(xs, ys); slope <- reg$slope; intercept <- reg$intercept }
  } else if (tau_fixed && !theta_fixed) {
    slope <- tau
    if (n == 0) intercept <- NaN
    else {
      k <- .kahan()
      for (i in seq_len(n)) k$add(ys[i] - slope * xs[i])
      intercept <- k$value() / n
    }
  } else if (!tau_fixed && theta_fixed) {
    num <- 0; den <- 0
    for (i in seq_len(n)) {
      dx <- xs[i] - x0
      num <- num + dx * (ys[i] - y0)
      den <- den + dx * dx
    }
    slope <- if (den == 0) NaN else num / den
    intercept <- y0 - slope * x0
  } else {
    slope <- tau
    intercept <- y0 - slope * x0
  }
  r2 <- NA_real_; rmse <- NA_real_
  if (n > 0 && is.finite(slope) && is.finite(intercept)) {
    # R2 in the TIME-OF-DAY frame (lineFit.js, FIT-4): SS_tot is the spread of
    # z = y - period_hrs * x about its mean; NA when z does not vary. RMSE unchanged.
    kz <- .kahan()
    for (i in seq_len(n)) kz$add(ys[i] - period_hrs * xs[i])
    mean_z <- kz$value() / n
    kt <- .kahan(); kr <- .kahan()
    for (i in seq_len(n)) {
      kt$add((ys[i] - period_hrs * xs[i] - mean_z)^2)
      kr$add((ys[i] - (slope * xs[i] + intercept))^2)
    }
    r2 <- if (kt$value() > 0) 1 - kr$value() / kt$value() else NA_real_
    rmse <- sqrt(kr$value() / n)
  }
  pivot <- if (tau_fixed) NULL else if (theta_fixed) x0 else "mean"
  c(list(slope = slope, intercept = intercept, rSquared = r2, rmse = rmse, n = n),
    .slope_interval(xs, ys, slope, intercept, pivot))
}

TAU_CI_LEVEL <- 0.95

# lineFit.js slopeInterval: the standard error and 95% CI of a FITTED slope. Both free:
# SE = s / sqrt(Sxx) about the mean day, s^2 = SS_res / (n - 2); theta fixed: about the
# anchor day x0, s^2 = SS_res / (n - 1); CI = slope +- t(0.975, df) SE. NA (JSON null) when
# tau is fixed (pivot NULL) or there are no residual degrees of freedom.
.slope_interval <- function(xs, ys, slope, intercept, pivot) {
  none <- list(tauSE = NA_real_, tauLo = NA_real_, tauHi = NA_real_, tauDf = NA_real_,
               pivotX = NA_real_)
  n <- length(xs)
  if (is.null(pivot) || !is.finite(slope) || !is.finite(intercept)) return(none)
  if (identical(pivot, "mean")) {
    kx <- .kahan()
    for (v in xs) kx$add(v)
    x0 <- kx$value() / n
  } else x0 <- pivot
  df <- n - (if (identical(pivot, "mean")) 2 else 1)
  if (!(df >= 1)) {
    none$pivotX <- if (.is_fin(x0)) x0 else NA_real_
    return(none)
  }
  ks <- .kahan(); kr <- .kahan()
  for (i in seq_len(n)) {
    ks$add((xs[i] - x0)^2)
    kr$add((ys[i] - (slope * xs[i] + intercept))^2)
  }
  if (!(ks$value() > 0)) { none$pivotX <- x0; return(none) }
  se <- sqrt(kr$value() / df / ks$value())
  half <- qt(1 - (1 - TAU_CI_LEVEL) / 2, df) * se
  list(tauSE = se, tauLo = slope - half, tauHi = slope + half, tauDf = df, pivotX = x0)
}

# --- harmonicCheck.js ---------------------------------------------------------------------

# One single-period Lomb-Scargle evaluation as runPeriodogramCalculation returns it for
# periodMin = periodMax = period: numeric(0) when the JS gives NaN (fewer than two raw
# samples, stripped), else the power. Pairs are filtered with the app's validPairs rule and a
# degenerate series (no pairs, zero or undefined variance) scores 0, as
# calculateLombScarglePower does, before this runtime's lomb_scargle is called.
.harmonic_power <- function(x_data, y_data, period) {
  if (length(x_data) < 2 || length(y_data) < 2 || length(x_data) != length(y_data)) {
    return(numeric(0))
  }
  ok <- !is.na(x_data) & !is.na(y_data)
  tt <- x_data[ok]; yy <- y_data[ok]
  if (length(tt) < 2) return(0)
  m <- .plain_mean(yy)
  v <- sum((yy - m)^2) / (length(yy) - 1)
  if (!(v > 0)) return(0)
  p <- lomb_scargle(tt, yy, period)[1]
  if (is.finite(p)) p else 0
}

# tau, tau/2 and 2 tau, each scored by one Lomb-Scargle evaluation of the series; the
# strongest wins, ties keeping the earlier candidate. Candidates must satisfy
# bin*2 < period < span/2 with span = last PRESENT sample minus first (sample order) and
# bin = bin_size or 0.25. NULL when there is no tau, no data or no candidate.
harmonic_check <- function(x_data, y_data, bin_size, tau) {
  if (is.null(tau) || is.na(tau) || tau == 0) return(NULL)
  if (!length(x_data) || !length(y_data)) return(NULL)
  bin <- if (!is.null(bin_size) && !is.na(bin_size) && bin_size != 0) bin_size else 0.25
  # First and last PRESENT samples. The app used to read a missing end as 0 (JS
  # `null - x0`), which made a missing LAST time a span of about 0 and dropped every
  # candidate; this port copied that. Both now skip a missing end (harmonicCheck.js).
  present <- which(!is.na(suppressWarnings(as.numeric(x_data))))
  span <- if (length(present)) {
    as.numeric(x_data[present[length(present)]]) - as.numeric(x_data[present[1]])
  } else NaN
  cands <- list(list(label = "τ", period = tau),
                list(label = "τ/2", period = tau / 2),
                list(label = "2τ", period = tau * 2))
  keep <- vapply(cands, function(c) isTRUE(c$period > bin * 2 && c$period < span / 2), logical(1))
  cands <- cands[keep]
  if (!length(cands)) return(NULL)
  results <- lapply(cands, function(c) {
    p <- .harmonic_power(x_data, y_data, c$period)
    list(label = c$label, period = c$period, peakPeriod = c$period,
         power = if (length(p)) p else 0)
  })
  # Eligibility (harmonicCheck.js, matching the Python port): tau always; tau/2 only when the
  # half-cycle F test at L = tau is NOT significant; 2 tau only when the test at 2 tau IS.
  for (i in seq_along(results)) {
    c <- results[[i]]
    if (identical(c$label, "τ")) { results[[i]]$eligible <- TRUE; next }
    L <- if (identical(c$label, "τ/2")) tau else 2 * tau
    tst <- half_cycle_test(x_data, y_data, L, bin)
    pv <- if (is.null(tst)) NA_real_ else tst$pValue
    results[[i]]$eligible <- is.finite(pv) &&
      (if (identical(c$label, "τ/2")) pv >= 0.05 else pv < 0.05)
    results[[i]]$testF <- if (is.null(tst)) NULL else tst$F
    results[[i]]$testP <- if (is.null(tst)) NULL else tst$pValue
  }
  pick <- function(lst) {
    b <- lst[[1]]
    if (length(lst) >= 2) for (r in lst[-1]) if (r$power > b$power) b <- r
    b
  }
  elig <- Filter(function(r) isTRUE(r$eligible), results)
  strongest <- if (length(elig)) pick(elig)
               else list(label = "τ", period = tau, peakPeriod = tau, power = NaN)
  list(candidates = results, strongest = strongest, powerStrongest = pick(results))
}

# harmonicCheck.js halfCycleTest (see the Python port): odd harmonics of a period-L rhythm.
half_cycle_test <- function(x_data, y_data, L, bin_size) {
  pr <- .pgram_pairs(x_data, y_data)
  H <- max(1, min(3, floor(L / (4 * (if (is.null(bin_size) || bin_size == 0) 0.25 else bin_size)))))
  n <- length(pr$t); df1 <- 2 * H; df2 <- n - 1 - 4 * H
  if (!(df2 > 0)) return(NULL)
  full <- fit_cosinor_fixed(pr$t, pr$y, L, 2 * H)
  red <- fit_cosinor_fixed(pr$t, pr$y, L / 2, H)
  if (is.null(full) || is.null(red)) return(NULL)
  rf <- full$RMSE^2 * df2; rr <- red$RMSE^2 * (n - 1 - 2 * H)
  if (!is.finite(rf) || !is.finite(rr)) return(NULL)
  F <- if (rf > 0) max(0, rr - rf) / df1 / (rf / df2) else if (rr > 0) Inf else 0
  p <- if (is.infinite(F)) 0 else pf(F, df1, df2, lower.tail = FALSE)
  list(period = L, harmonics = 2 * H, F = F, df1 = df1, df2 = df2, pValue = p)
}

# --- Actogram.svelte: the row folding -----------------------------------------------------

# The actogram's startTime as the app reads it, `startTimeIN ?? autoStartTime`: the user's
# chosen first-row start (epoch ms, saved on the plot since v82.23 and only when chosen; kept
# by fromJSON only when it is a finite number), else the automatic actogram_start_time.
actogram_plot_start_time <- function(inner, series_list, zone = "utc") {
  chosen <- inner$startTimeIN
  if (is.numeric(chosen) && length(chosen) == 1 && is.finite(chosen)) return(as.numeric(chosen))
  actogram_start_time(series_list, zone)
}

# The plot's startTime (epoch ms): the earliest sample over ALL time-typed series with valid
# x and y, snapped to the start of its day in the display zone ('utc' or an IANA zone).
actogram_start_time <- function(series_list, zone = "utc") {
  min_time <- Inf
  for (s in series_list) {
    if (!identical(s$xType, "time")) next
    xd <- s$x; yd <- s$y
    if (!length(xd) || !length(yd)) next
    n <- min(length(xd), length(yd))
    for (i in seq_len(n)) {
      if (is.na(xd[i]) || is.na(yd[i])) next
      if (xd[i] < min_time) min_time <- xd[i]
    }
  }
  if (!is.finite(min_time)) min_time <- 0
  # zones.js zoneStartOfDay(min, zone): fixed offsets as well as IANA zones.
  zone_start_of_day(min_time, if (is.null(zone)) "utc" else zone)
}

# Column.hoursSinceStart: minus the smallest valid value (/ 3.6e6 for time), NA kept.
actogram_hours_since_start <- function(x, x_type) {
  if (!length(x) || all(is.na(x))) return(numeric(0))
  base <- min(x, na.rm = TRUE)
  if (identical(x_type, "time")) (x - base) / 3600000 else x - base
}

# ActogramDataclass.binSize: (last - first) / (last_idx - first_idx) over valid hours.
actogram_bin_size <- function(hours) {
  if (length(hours) <= 1) return(0)
  ok <- which(!is.na(hours))
  if (!length(ok) || ok[length(ok)] == ok[1]) return(0)
  f <- ok[1]; l <- ok[length(ok)]
  (hours[l] - hours[f]) / (l - f)
}

# One series folded into rows as ActogramDataclass.dataByDays does it.
# `x` is the column's values (bin CENTRES for a 'bin' column); a 'bin' column also needs its
# raw first bin start and its originTime_ms, which place its rows:
# -rawBinStart0 + (startTime - (originTime_ms ?? startTime)) / 3.6e6.
actogram_series_frame <- function(x, y, x_type, start_time, period_hrs, raw_bin_start0 = NULL,
                                  origin_time_ms = NULL) {
  hss <- actogram_hours_since_start(x, x_type)
  xmin <- if (length(x) && !all(is.na(x))) min(x, na.rm = TRUE) else 0
  offset <- if (identical(x_type, "time")) {
    (start_time - xmin) / 3600000
  } else if (identical(x_type, "bin")) {
    origin <- if (is.null(origin_time_ms)) start_time else origin_time_ms
    -(if (is.null(raw_bin_start0)) 0 else raw_bin_start0) + (start_time - origin) / 3600000
  } else {
    -xmin
  }
  x_by <- list(); y_by <- list()
  for (i in seq_along(hss)) {
    tx <- hss[i]
    ty <- if (i <= length(y)) y[i] else NA
    if (is.na(tx) || is.na(ty)) next
    p <- floor((tx - offset) / period_hrs)
    if (p < 0) next
    key <- as.character(p)
    x_by[[key]] <- c(x_by[[key]], tx - offset)
    y_by[[key]] <- c(y_by[[key]], ty)
  }
  list(hoursSinceStart = hss, y = y, binSize = actogram_bin_size(hss), offset = offset,
       xByPeriod = x_by, yByPeriod = y_by)
}

actogram_ndays <- function(frames) {
  max_period <- -1
  for (f in frames) {
    k <- as.numeric(names(f$xByPeriod))
    if (length(k)) max_period <- max(max_period, k)
  }
  if (max_period < 0 || max_period + 1 > 20000) 0 else max_period + 1
}

# --- markerRules.svelte.js / PhaseMarker.svelte: a block's settings ----------------------

# JS `v || d`: NULL, FALSE, "", 0 and NaN fall back.
.js_or <- function(v, d) {
  if (is.null(v) || length(v) == 0) return(d)
  if (is.logical(v) && !isTRUE(v)) return(d)
  if (is.character(v) && !nzchar(v)) return(d)
  if (is.numeric(v) && (is.na(v) || v == 0)) return(d)
  v
}

.num_or_null <- function(v) if (.is_fin(v)) v else NULL

# detectionSettings.js: the onset-rule settings and the tau CI fan, written to JSON only when
# not the default, read back through these guards.
OPTIONAL_DETECTION_DEFAULTS <- list(
  detection = DETECTION_DEFAULTS$detection, thresholdMode = DETECTION_DEFAULTS$thresholdMode,
  thresholdValue = DETECTION_DEFAULTS$thresholdValue,
  minActiveBins = DETECTION_DEFAULTS$minActiveBins, windowBins = DETECTION_DEFAULTS$windowBins,
  showTauCI = FALSE)

# detectionSettings.js detectionSetting: a saved value, or the default when malformed.
detection_setting <- function(key, v) {
  d <- OPTIONAL_DETECTION_DEFAULTS[[key]]
  one_string <- is.character(v) && length(v) == 1 && !is.na(v)
  switch(key,
    detection = if (one_string && v %in% DETECTION_METHODS) v else d,
    thresholdMode = if (one_string && v %in% THRESHOLD_MODES) v else d,
    thresholdValue = if (.is_fin(v)) v else d,
    minActiveBins = , windowBins = if (.is_fin(v) && v >= 1) js_round(v) else d,
    showTauCI = isTRUE(v),
    v)
}

.detection_settings <- function(j) {
  out <- list()
  for (k in names(OPTIONAL_DETECTION_DEFAULTS)) out[[k]] <- detection_setting(k, j[[k]])
  out
}

# MarkerRule's constructor guards on a saved rule (markerRules.svelte.js).
marker_rule_from_json <- function(j) {
  finite_or <- function(v, d) if (.is_fin(v)) v else d
  positive_or <- function(v, d) if (.is_fin(v) && v > 0) v else d
  day_or_null <- function(v) if (.is_fin(v) && v >= 1) js_round(v) else NULL
  lock_or <- function(v, d) if (!is.null(v) && v %in% c("fit", "fixed")) v else d
  c(list(
    id = j$id,
    type = if (!is.null(j$type) && j$type %in% c("onset", "offset", "manual")) j$type else "onset",
    templateHrsBefore = finite_or(j$templateHrsBefore, 3),
    templateHrsAfter = finite_or(j$templateHrsAfter, 3),
    centileThreshold = finite_or(j$centileThreshold, 50),
    lockTau = lock_or(j$lockTau, "fit"),
    lockTheta = lock_or(j$lockTheta, "fit"),
    fixedTau = positive_or(j$fixedTau, NULL),
    fixedTheta = .num_or_null(j$fixedTheta),
    phaseRefDay = day_or_null(j$phaseRefDay),
    lineMinDay = day_or_null(j$lineMinDay),
    lineMaxDay = day_or_null(j$lineMaxDay)
  ), .detection_settings(j))
}

# PhaseMarkerClass's constructor defaults on a saved own block (its `||` defaults differ from
# a rule's on purpose: a block's centile 0 reads as 50).
marker_block_from_json <- function(j) {
  legacy <- identical(j$type, "fitline")
  lock_default <- if (legacy) "fixed" else "fit"
  c(list(
    type = if (legacy) "manual" else .js_or(j$type, "onset"),
    centileThreshold = .js_or(j$centileThreshold, 50),
    templateHrsBefore = .js_or(j$templateHrsBefore, 3),
    templateHrsAfter = .js_or(j$templateHrsAfter, 3),
    fitSlope = j$fitSlope, fitIntercept = j$fitIntercept,
    lockTau = if (!is.null(j$lockTau)) j$lockTau else lock_default,
    lockTheta = if (!is.null(j$lockTheta)) j$lockTheta else lock_default,
    lineMinDay = j$lineMinDay, lineMaxDay = j$lineMaxDay, phaseRefDay = j$phaseRefDay,
    fitWithinRange = isTRUE(j$fitWithinRange)
  ), .detection_settings(j))
}

# PhaseMarkerClass.fitRefDay: phaseRefDay ?? lineMinDay ?? 1, clamped to 1..Ndays.
.fit_ref_day <- function(cfg, n_days) {
  nd <- max(1, n_days)
  raw <- if (!is.null(cfg$phaseRefDay)) cfg$phaseRefDay
         else if (!is.null(cfg$lineMinDay)) cfg$lineMinDay else 1
  min(max(1, raw), nd)
}

# markerRules.svelte.js ruleCfg: a rule seen as a block's settings. The fixed pair is
# re-encoded as (fitSlope, fitIntercept) with intercept = theta - (tau - P) * refDay; tau
# defaults to P when only theta is fixed. The range always scopes the fit (Decision 1a).
marker_rule_cfg <- function(rule, period_hrs, n_days) {
  r <- marker_rule_from_json(rule)
  cfg <- r[c("type", "templateHrsBefore", "templateHrsAfter", "centileThreshold",
             "lockTau", "lockTheta", names(OPTIONAL_DETECTION_DEFAULTS))]
  cfg$phaseRefDay <- r$phaseRefDay
  cfg$lineMinDay <- r$lineMinDay
  cfg$lineMaxDay <- r$lineMaxDay
  cfg$fitWithinRange <- TRUE
  P <- period_hrs
  cfg$fitSlope <- if (!is.null(r$fixedTau)) r$fixedTau else if (!is.null(r$fixedTheta)) P else NULL
  if (!is.null(r$fixedTheta)) {
    slope <- if (!is.null(r$fixedTau)) r$fixedTau else P
    cfg$fitIntercept <- r$fixedTheta - (slope - P) * .fit_ref_day(cfg, n_days)
  }
  cfg
}

# A series' per-rule data as ruleDataFromJSON reads it (Actogram.svelte).
.rule_store <- function(series, rule_id) {
  e <- series$ruleData[[rule_id]]
  if (is.null(e) || !is.list(e)) return(list(selectedPeriods = list(), manualMarkers = numeric(0)))
  sp <- if (is.list(e$selectedPeriods) || is.logical(e$selectedPeriods))
    lapply(e$selectedPeriods, function(v) !identical(v, FALSE)) else list()
  mm <- as_numeric_list(e$manualMarkers)
  list(selectedPeriods = sp, manualMarkers = mm[is.finite(mm)])
}

as_numeric_list <- function(v) {
  if (is.null(v)) return(numeric(0))
  vapply(v, function(e) if (is.null(e) || !is.numeric(e)) NA_real_ else as.numeric(e), numeric(1))
}

# An own block's per-series data as its constructor reads it (PhaseMarker.svelte).
.block_store <- function(j, frame) {
  if (is.list(j$selectedPeriods) || is.logical(j$selectedPeriods)) {
    sp <- as.list(j$selectedPeriods)
  } else if (!is.null(j$periodRangeMin) && !is.null(j$periodRangeMax)) {
    k <- as.numeric(names(frame$xByPeriod))
    n <- if (length(k)) max(k) + 1 else 0
    if (n > 20000) n <- 0
    sp <- lapply(seq_len(n), function(d) d >= j$periodRangeMin && d <= j$periodRangeMax)
  } else sp <- list()
  mm <- if (identical(j$type, "fitline")) numeric(0) else as_numeric_list(j$manualMarkers)
  list(selectedPeriods = sp, manualMarkers = mm)
}

# PhaseMarkerClass.markers for a 'manual' block: hand-placed absolute times grouped by row
# (the LAST point in a row wins), hour = time % P with JS remainder semantics.
.manual_markers_by_row <- function(manual, period_hrs) {
  rows <- numeric(0); hrs <- numeric(0)
  for (t in manual) {
    row <- floor(t / period_hrs)
    k <- match(row, rows)
    if (is.na(k)) { rows <- c(rows, row); hrs <- c(hrs, .js_mod(t, period_hrs)) }
    else hrs[k] <- .js_mod(t, period_hrs)
  }
  max_row <- max(c(-1, rows))
  if (max_row < 0) return(numeric(0))
  vapply(0:max_row, function(i) { k <- match(i, rows); if (is.na(k)) NaN else hrs[k] },
         numeric(1))
}

# Everything PhaseMarkerClass derives for one block (own block or rule instance) on one
# series: detections, absolute times, the fit selection, the unwrap, the line, the phase and
# the harmonic check.
marker_block_compute <- function(cfg, store, frame, period_hrs, n_days) {
  P <- period_hrs
  if (identical(cfg$type, "manual")) {
    markers <- .manual_markers_by_row(store$manualMarkers, P)
    times <- NULL
  } else {
    or_default <- function(k) if (is.null(cfg[[k]])) DETECTION_DEFAULTS[[k]] else cfg[[k]]
    tm <- detect_markers(frame$xByPeriod, frame$yByPeriod, P, frame$binSize, cfg$type,
                         detection = or_default("detection"),
                         hrs_before = cfg$templateHrsBefore, hrs_after = cfg$templateHrsAfter,
                         centile = cfg$centileThreshold,
                         threshold_mode = or_default("thresholdMode"),
                         threshold_value = or_default("thresholdValue"),
                         min_active_bins = or_default("minActiveBins"),
                         window_bins = or_default("windowBins"))
    markers <- tm$hours
    times <- if (cfg$type %in% c("onset", "offset")) tm$times else NULL
  }
  marker_times <- marker_absolute_times(markers, P, times)
  rsf <- isTRUE(cfg$fitWithinRange)
  mask <- selection_mask(length(markers), store$selectedPeriods, rsf, cfg$lineMinDay,
                         cfg$lineMaxDay)
  unwrap <- unwrap_onsets(marker_times, P, mask)
  ref_day <- .fit_ref_day(cfg, n_days)
  fs <- cfg$fitSlope; fi <- cfg$fitIntercept
  theta_value <- if (is.null(fs) || is.null(fi)) NULL else (fs - P) * ref_day + fi
  res <- fit_line(unwrap$xs, unwrap$ys,
                  tau = if (identical(cfg$lockTau, "fixed")) fs else NULL,
                  theta = if (identical(cfg$lockTheta, "fixed")) theta_value else NULL,
                  ref_day = ref_day, period_hrs = P)
  reg <- if (is.finite(res$slope) && is.finite(res$intercept)) res else NULL
  phase <- NA_real_
  if (!is.null(reg) && reg$slope != 0) {
    phase <- wrap_phase_to_row(reg$slope * ref_day + reg$intercept - ref_day * P, reg$slope, P)
  }
  hc <- harmonic_check(frame$hoursSinceStart, frame$y, frame$binSize,
                       if (is.null(reg)) NULL else reg$slope)
  list(
    markerHours = markers,
    markerTimes = marker_times,
    selectedMask = mask,
    outsideRange = vapply(seq_along(markers) - 1, function(i)
      is_outside_fit_range(i, rsf, cfg$lineMinDay, cfg$lineMaxDay), logical(1)),
    unwrap = unwrap,
    refDay = ref_day,
    fitSlope = if (is.null(fs)) NA_real_ else fs,
    fitIntercept = if (is.null(fi)) NA_real_ else fi,
    regression = reg,
    phase = phase,
    harmonic = if (is.null(hc)) NULL else list(candidates = hc$candidates,
                                                strongest = hc$strongest$label,
                                                powerStrongest = hc$powerStrongest$label),
    .harmonicPick = if (is.null(hc)) NA_real_ else hc$strongest$peakPeriod
  )
}

RULE_OUTPUT_SUFFIXES <- c("tau", "tau_se", "tau_lo", "tau_hi", "phi", "r2", "rmse", "n")

# plotMetricDefs.js ruleOutputValues: a block's eight port values. tau is the harmonic pick;
# tau_se/tau_lo/tau_hi are the line slope's SE and 95% CI scaled by tau / slope (1, 1/2 or
# 2), NaN when tau is fixed; tau/phi/r2/rmse are NaN with no valid line (r2/rmse also with no
# markers to compare against); n is always the count of fitted markers; no block at all is
# eight NaNs.
rule_output_values <- function(block) {
  if (is.null(block)) {
    return(setNames(as.list(rep(NaN, length(RULE_OUTPUT_SUFFIXES))), RULE_OUTPUT_SUFFIXES))
  }
  reg <- block$regression
  ok <- !is.null(reg)
  tau <- if (ok) block$.harmonicPick else NaN
  k <- if (ok && is.finite(tau) && isTRUE(reg$slope != 0)) tau / reg$slope else NaN
  scaled <- function(v) if (ok && .is_fin(v)) v * k else NaN
  list(tau = tau,
       tau_se = scaled(reg$tauSE), tau_lo = scaled(reg$tauLo), tau_hi = scaled(reg$tauHi),
       phi = if (ok) block$phase else NaN,
       r2 = if (ok) reg$rSquared else NaN,
       rmse = if (ok) reg$rmse else NaN,
       n = length(block$unwrap$xs))
}

# The eight outputs one marker rule gives one series, exactly as the app's `r<id>_*` ports
# carry them. `rule` is MarkerRule.toJSON's shape; `series` the series' saved JSON (ruleData,
# detachedRules, phaseMarkers); `frame` that series folded at the plot's startTime
# (actogram_series_frame). A series detached from the rule reports its own block carrying
# `fromRule`; a detached series with no such block reports eight NaNs. details = TRUE adds
# every intermediate and where the block came from (`source`).
actogram_marker_rule_outputs <- function(rule, series, frame, period_hrs = 24, n_days = NULL,
                                         details = FALSE) {
  if (is.null(n_days)) n_days <- actogram_ndays(list(frame))
  rid <- rule$id
  detached <- rid %in% unlist(series$detachedRules)
  block <- NULL; source <- "none"
  if (!detached) {
    block <- marker_block_compute(marker_rule_cfg(rule, period_hrs, n_days),
                                  .rule_store(series, rid), frame, period_hrs, n_days)
    source <- "instance"
  } else {
    for (bj in series$phaseMarkers) {
      if (is.list(bj) && identical(bj$fromRule, rid)) {
        block <- marker_block_compute(marker_block_from_json(bj), .block_store(bj, frame),
                                      frame, period_hrs, n_days)
        source <- "detached"
        break
      }
    }
  }
  out <- rule_output_values(block)
  if (!details) return(out)
  d <- if (is.null(block)) list() else block[setdiff(names(block), ".harmonicPick")]
  c(list(source = source, outputs = out), d)
}

# Every marker rule's outputs for a whole actogram, as the app's metric columns carry them:
# list(startTime, Ndays, series = [list(binSize, rules = list(<id> = details))],
# columns = list(r1_tau = one value per series, ...)). `inner` is the actogram's saved inner
# JSON; `series_data[[i]]` is list(xType, x, y) with x the column's values (epoch ms for a
# time column, hours otherwise).
actogram_plot_rule_outputs <- function(inner, series_data, zone = "utc") {
  P <- if (!is.null(inner$periodHrs)) inner$periodHrs else 24
  sd <- lapply(series_data, function(s) list(xType = s$xType,
                                             x = as_numeric_list(s$x), y = as_numeric_list(s$y),
                                             rawBinStart0 = s$rawBinStart0,
                                             originTime_ms = s$originTime_ms))
  start <- actogram_plot_start_time(inner, sd, zone)
  frames <- lapply(sd, function(s) actogram_series_frame(s$x, s$y, s$xType, start, P,
                                                         s$rawBinStart0, s$originTime_ms))
  n_days <- actogram_ndays(frames)
  rules <- inner$markerRules
  datas <- inner$data
  columns <- list()
  for (r in rules) for (sfx in RULE_OUTPUT_SUFFIXES) {
    columns[[paste0(r$id, "_", sfx)]] <- numeric(0)
  }
  out_series <- list()
  for (i in seq_along(frames)) {
    sj <- if (i <= length(datas)) datas[[i]] else list()
    per <- list()
    for (r in rules) {
      det <- actogram_marker_rule_outputs(r, sj, frames[[i]], P, n_days, details = TRUE)
      per[[r$id]] <- det
      for (sfx in names(det$outputs)) {
        key <- paste0(r$id, "_", sfx)
        columns[[key]] <- c(columns[[key]], det$outputs[[sfx]])
      }
    }
    out_series[[i]] <- list(binSize = frames[[i]]$binSize, rules = per)
  }
  list(startTime = start, Ndays = n_days, series = out_series, columns = columns)
}
