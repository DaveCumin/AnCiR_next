# R port: one time far from the rest does not decide how long the double-logistic fit runs or how
# many windows Moving Analysis lists (C27 and C28, 2026-12-25), as in the app and the Python port
# (tools/test_stray_time_windows.py). The periodic sums visit the tiles near each sample, with
# the same result as summing them all; the windows without data in a gap of more than
# MOVING_MAX_BLANK_WINDOWS of them are left out and counted; the nodes say so. The numbers
# against the app are the parity fixtures tp-doublelogistic-stray-time (and -flat-edges),
# util-movingwindows-stray-time and tp-movinganalysis-stray-time. Synthetic data only.
#
#   Rscript tools/test_stray_time_windows.R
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
YEAR_2206 <- 1595424
day <- function(far = NULL) {
  i <- 0:1439; t <- i / 60
  x <- 50 + 40 * cos(2 * pi * (t - 8) / 24) + (i * 7919) %% 13
  if (!is.null(far)) t[1440] <- far
  list(t = t, x = x)
}

check("constants are the app's", DL_SATURATED == 40 && DL_MAX_TILES == 5000 &&
  DL_TILE_BLOCKS == 500 && DL_FAR == 50 && MOVING_MAX_BLANK_WINDOWS == 50000 &&
  STRAY_TIME_MAX_SHARE == 0.05 && STRAY_TIME_SPAN_RATIO == 100)
check("the fit warning is the app's", identical(STRAY_TIME_FIT_WARNING, paste0(
  "One or more times are far from the rest, so the fit covers a mostly empty record and may ",
  "mean little. Check the time column for a mistyped value.")))

d <- day(); clean <- fit_double_logistic(d$t, d$x, list(periodic = TRUE))
for (far in c(366 * 24, YEAR_2206, -YEAR_2206)) {
  d <- day(far)
  secs <- system.time(r <- fit_double_logistic(d$t, d$x, list(periodic = TRUE)))[["elapsed"]]
  check(sprintf("a stray time at %.0f h: the fit returns, and is the fit of the day", far),
        secs < 60 && r$rSquared > 0.98 && abs(r$parameters$T - clean$parameters$T) < 0.2)
}

# Against summing every tile of the range, over 300 cycles.
ta <- seq(0, 7200, by = 7.3)
for (k in list(c(0.05, 0.7), c(0.3, 0.03), c(2, 60), c(-0.2, 0.5))) {
  m <- c(-3, 7, k[1], 6, k[2], 17, 24)
  jr <- .dl_jrange(ta, m[4], m[6], m[7]); j <- jr[1]:jr[2]
  every <- m[1] + m[2] * rowSums(sigmoid(m[3] * outer(ta, m[4] + j * m[7], "-")) -
                                   sigmoid(m[5] * outer(ta, m[6] + j * m[7], "-")))
  check(sprintf("leaving tiles out changes no bit (rates %g, %g)", k[1], k[2]),
        identical(.dl_eval(ta, m, TRUE), every))
}

t <- day(YEAR_2206)$t
p <- moving_window_plan(t, 6, 1)
check("the windows without data in a huge gap are left out",
      length(p$starts) >= 24 && length(p$starts) < 40 && p$left_out > MOVING_MAX_BLANK_WINDOWS &&
        all(vapply(p$starts, function(s) any(t >= s & t < s + 6), logical(1))))
left_text <- paste0("One or more times are far from the rest, so ", sprintf("%.0f", p$left_out),
  " windows that hold no data, in the empty stretch between them, were left out of the output. ",
  "Check the time column for a mistyped value.")
check("and counted in words", identical(stray_window_warning(t, p$left_out), left_text))
check("however far the time is",
      length(moving_window_plan(day(YEAR_2206 * 1000)$t, 6, 1)$starts) < 40 &&
        length(moving_window_plan(day(1e300)$t, 6, 1)$starts) < 40)
two <- c((0:95) / 4, 5 * 8766 + (0:95) / 4)
p2 <- moving_window_plan(two, 6, 1)
check("an ordinary gap keeps every window", p2$left_out == 0 &&
  identical(as.numeric(p2$starts), as.numeric(0:(5 * 8766 + 18))) &&
  is.null(stray_window_warning(two, 0)))
near <- day(366 * 24)$t
check("a nearer stray time keeps every window and is still named",
      moving_window_plan(near, 6, 1)$left_out == 0 &&
        identical(stray_window_warning(near, 0), STRAY_TIME_WINDOWS_WARNING))

cat(sprintf("\n%s\n", if (n_fail) paste(n_fail, "checks failed") else "all checks passed"))
if (n_fail) quit(status = 1)
