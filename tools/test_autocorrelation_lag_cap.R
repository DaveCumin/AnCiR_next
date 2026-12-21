# R port: the lag count of compute_autocorrelation is bounded, and its times are put in order
# (C25, 2026-12-21), as in the app (utils/correlogram.js ACF_MAX_LAGS_PER_SAMPLE, ACF_WARNINGS)
# and the Python port (tools/test_autocorrelation_lag_cap.py). At most 1000 lags per valid
# sample, the lags stopping at the furthest pair of samples inside the cap; rows with a
# non-finite time left out; rows sorted by time first; each said in the result's `warnings` and
# by the Rhythmicity Analysis and Moving Analysis nodes through node_warning. Before, one time
# far from the rest asked for tens of millions of lags and an overflowing span for infinitely
# many, and the call did not return. The numbers against the app are the parity fixtures
# plot-correlogram-lag-cap and plot-correlogram-unsorted. Synthetic data only.
#
#   Rscript tools/test_autocorrelation_lag_cap.R
#
# Exit status is 1 if any check fails.

root <- dirname(dirname(normalizePath(sub("^--file=", "",
  grep("^--file=", commandArgs(trailingOnly = FALSE), value = TRUE)[1]))))
if (is.na(root) || !nzchar(root)) root <- getwd()
source(file.path(root, "tools", "ancir_runtime.R"))

collect_warnings <- function(expr) {
  got <- character(0)
  withCallingHandlers(expr, warning = function(w) {
    got <<- c(got, conditionMessage(w))
    invokeRestart("muffleWarning")
  })
  got
}
n_fail <- 0
check <- function(label, ok) {
  cat(sprintf("%s  %s\n", if (isTRUE(ok)) "PASS" else "FAIL", label))
  if (!isTRUE(ok)) n_fail <<- n_fail + 1
}
# The call returned within `limit` seconds.
timed <- function(limit, expr) {
  t0 <- proc.time()[["elapsed"]]
  out <- expr
  attr(out, "in_time") <- (proc.time()[["elapsed"]] - t0) < limit
  out
}
same <- function(a, b) length(a) == length(b) && all((is.nan(a) & is.nan(b)) | (!is.nan(a) & !is.nan(b) & a == b))

LIMITED <- paste0("One or more times are far from the rest, so the lags were limited. ",
                  "Check the time column for a mistyped value.")
SORTED <- "The times were not in order, so the rows were sorted by time first."
NON_FINITE <- "Rows whose time is not a finite number were left out."
check("constants are the app's", identical(ACF_MAX_LAGS_PER_SAMPLE, 1000) &&
  identical(ACF_WARNINGS$lagsLimited, LIMITED) && identical(ACF_WARNINGS$sorted, SORTED) &&
  identical(ACF_WARNINGS$nonFinite, NON_FINITE))

# 2206-01-01 16:40 typed for 2024-01-01 16:40, in hours since the first sample.
STRAY <- 1595392 + 2 / 3
minute_series <- function(n) {
  i <- seq_len(n) - 1
  list(t = i / 60, y = 50 + 40 * sin(2 * pi * i / 120) + ((i * 7919) %% 13))
}
s <- minute_series(600); s$t[600] <- STRAY
r <- timed(30, compute_autocorrelation(s$t, s$y))
check("one stray time: returns in time", attr(r, "in_time"))
check("one stray time: limited, and says so", identical(r$warnings, LIMITED) &&
  length(r$lags) == 599 && abs(r$lags[599] - 598 / 60) < 1e-9 && abs(r$peakLag - 2) < 0.1)

y5 <- c(1, 5, 2, 7, 3)
inside <- compute_autocorrelation(c(0, 1, 2, 4, 5000), y5, 1, 5000)
check("5000 lags for 5 samples is inside the cap", is.null(inside$warnings) &&
  length(inside$lags) == 5001)
far <- compute_autocorrelation(c(0, 1, 2, 4, 6000), y5, 1, 6000)
check("past the cap the lags stop at the furthest pair inside it",
  identical(far$warnings, LIMITED) && identical(as.numeric(far$lags), c(0, 1, 2, 3, 4)) &&
  identical(as.numeric(far$counts), c(5, 2, 2, 1, 1)))

y5b <- c(1, 2, 4, 3, 7)
o <- timed(5, compute_autocorrelation(c(-1e308, 0, 1, 3, 1e308), y5b, 1))
check("a span that overflows returns", attr(o, "in_time") && identical(o$warnings, LIMITED) &&
  identical(as.numeric(o$lags), c(0, 1, 2, 3)))
tiny <- timed(5, compute_autocorrelation(c(0, 1e-300, 2e-300, 1), c(1, 2, 4, 3)))
check("a median step tiny against the span returns", attr(tiny, "in_time") &&
  identical(tiny$warnings, LIMITED) && identical(as.numeric(tiny$lags), c(0, 1e-300, 2e-300)))
all_return <- TRUE
for (bin in list(NULL, 1, 1e-200, 1e200)) for (mx in list(NULL, 100, 1e300, Inf))
  for (t in list(c(-1e308, 0, 1, 3, 1e308), c(0, 1, 3, 4, 1e15), c(0, 1, 3, 4, Inf),
                 c(-1e308, 1e308, 0, 1, 3))) {
    out <- timed(5, compute_autocorrelation(t, y5b, bin, mx))
    if (!isTRUE(attr(out, "in_time")) || length(out$lags) > ACF_MAX_LAGS_PER_SAMPLE * 5 + 1)
      all_return <- FALSE
  }
check("every bin size and max lag on those inputs returns", all_return)

clean <- compute_autocorrelation(c(0, 1, 3, 4, 9), y5b)
inf_ok <- TRUE
for (bad in c(Inf, -Inf)) {
  r <- compute_autocorrelation(c(0, 1, bad, 3, 4, 9), c(1, 2, 9, 4, 3, 7))
  if (!identical(r$warnings, NON_FINITE) || !same(r$correlations, clean$correlations) ||
      !identical(r$lags, clean$lags) || r$n != 5) inf_ok <- FALSE
}
none <- compute_autocorrelation(c(Inf, 1, -Inf), c(1, 2, 3))
check("infinite times are left out, with a warning", inf_ok && length(none$lags) == 0 &&
  identical(none$warnings, NON_FINITE))

t <- c(0, 1, 1.5, 3, 4, 6, 6.5, 8, 9.5, 10, 12, 13.5, 15)
y <- c(3, 1, 4, 1, 5, 9, 2, 6, 5, 3, 5, 8, 9)
in_order <- compute_autocorrelation(t, y, 1, NULL, 0)
ord <- c(8, 3, 12, 1, 10, 5, 13, 2, 7, 4, 11, 6, 9)
shuffled <- compute_autocorrelation(t[ord], y[ord], 1, NULL, 0)
check("times in order carry no warning", is.null(in_order$warnings))
check("shuffled rows give the result of the rows in time order", identical(shuffled$warnings, SORTED) &&
  identical(shuffled$lags, in_order$lags) && identical(shuffled$counts, in_order$counts) &&
  same(shuffled$correlations, in_order$correlations))

# The nodes say it.
s <- minute_series(300); s$t[300] <- STRAY
env <- new.env()
env$raw_data <- list("1" = as.list(s$t), "2" = as.list(s$y))
env$cols <- list("1" = new_column(id = 1, name = "t", type = "number", data = 1),
                 "2" = new_column(id = 2, name = "y", type = "number", data = 2))
said <- collect_warnings(tp_rhythmicityanalysis(list(xIN = 1, yIN = list(2),
  analysis = "correlogram", out = list()), env))
check("Rhythmicity Analysis says the lags were limited",
  identical(said, paste0("Rhythmicity Analysis: ", LIMITED)))

# One window of 12 samples in two bursts 2,000 h apart, the step 0.01 h: span / dt is
# 200,000, over 1000 per sample.
tb <- c((0:5) * 0.01, 2000 + (0:5) * 0.01)
yb <- c(3, 1, 4, 1, 5, 9, 2, 6, 5, 3, 5, 8)
said <- collect_warnings(compute_moving_windows(tb, list(yb), 0, 2000.06, "peak_lag",
  list(analysis = "correlogram")))
check("Moving Analysis counts the limited windows",
  identical(said, paste0("Moving Analysis: 1 of 1 window: ", LIMITED)))
ord <- c(6, 1, 4, 2, 5, 3)
said <- collect_warnings(compute_moving_windows(tb[ord], list(yb[ord]), 0, 0.06, "peak_lag",
  list(analysis = "correlogram"), labels = list("Activity")))
check("Moving Analysis counts the sorted windows, named by series",
  identical(said, paste0("Moving Analysis: 1 of 1 window for Activity: ", SORTED)))

cat(sprintf("\n%d failed\n", n_fail))
if (n_fail > 0) quit(status = 1)
