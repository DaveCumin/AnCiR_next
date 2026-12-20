# R port: Cross-correlation's automatic lag window and its cap (decision of 2026-12-20). The
# same rule, constant and notice as the app's utils/crossCorrelation.js (resolveMaxLag,
# AUTO_MAX_LAG_CAP, lagCapNotice) and the Python port (tools/test_cross_correlation_lag_cap.py):
# auto (max lag 0 or blank) is a quarter of the shorter series, at least 1 and at most 500 lags
# each side; an explicit max lag is used as given. The node prints the notice through
# node_warning when the cap applied. Synthetic data only.
#
#   Rscript tools/test_cross_correlation_lag_cap.R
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
is_window <- function(w, max_lag, auto, capped) {
  isTRUE(w$maxLag == max_lag) && identical(w$auto, auto) && identical(w$capped, capped)
}

NOTICE <- "Lags limited to ±500 samples for speed. Set Max lag to look further."
check("cap is 500", identical(AUTO_MAX_LAG_CAP, 500))
check("notice text", identical(lag_cap_notice(), NOTICE))

check("quarter 499: not capped", is_window(resolve_max_lag(1999, 5000), 499, TRUE, FALSE))
check("quarter 500: not capped", is_window(resolve_max_lag(2000, 5000), 500, TRUE, FALSE) &&
  is_window(resolve_max_lag(2003, 5000), 500, TRUE, FALSE))
check("quarter 501: capped", is_window(resolve_max_lag(5000, 2004), 500, TRUE, TRUE))
check("20,000 rows: capped", is_window(resolve_max_lag(20000, 20000), 500, TRUE, TRUE))
check("0, NULL, NaN, NA, negative and Inf are automatic", all(vapply(
  list(0, NULL, NaN, NA_real_, -3, Inf),
  function(b) is_window(resolve_max_lag(4000, 4000, b), 500, TRUE, TRUE), logical(1))))
check("short series unchanged", is_window(resolve_max_lag(20, 20), 5, TRUE, FALSE) &&
  is_window(resolve_max_lag(20, 9), 2, TRUE, FALSE) &&
  is_window(resolve_max_lag(3, 3), 1, TRUE, FALSE) &&
  is_window(resolve_max_lag(0, 0), 1, TRUE, FALSE))
check("explicit max lag is not capped", is_window(resolve_max_lag(4000, 4000, 501), 501, FALSE, FALSE) &&
  is_window(resolve_max_lag(4000, 4000, 1000.9), 1000, FALSE, FALSE) &&
  is_window(resolve_max_lag(4000, 3000, 99999), 2999, FALSE, FALSE) &&
  is_window(resolve_max_lag(20, 20, 4), 4, FALSE, FALSE))

series <- function(n, shift) (((seq_len(n) - 1 - shift) * 7919) %% 1013) / 1013
res <- cross_correlation(series(2004, 0), series(2004, 3))
check("result reports the capped window", length(res$lags) == 1001 && res$lags[1] == -500 &&
  res$lags[1001] == 500 && res$maxLag == 500 && isTRUE(res$autoLag) && isTRUE(res$lagCapped))
short <- cross_correlation(series(20, 0), series(20, 3))
check("short result is not capped", short$maxLag == 5 && isTRUE(short$autoLag) &&
  identical(short$lagCapped, FALSE))

env_for <- function(n) {
  env <- new.env()
  env$raw_data <- list("1" = as.list(series(n, 0)), "2" = as.list(series(n, 3)))
  env$cols <- list("1" = new_column(id = 1, name = "a", type = "number", data = 1),
                   "2" = new_column(id = 2, name = "b", type = "number", data = 2))
  env
}
args <- list(xIN = 1, yIN = 2, maxLag = 0, method = "pearson", out = list())
w <- collect_warnings(tp_crosscorrelation(args, env_for(2004)))
check("the node prints the notice when capped",
      any(w == paste0("Cross-correlation: ", NOTICE)))
args$maxLag <- 520
w <- collect_warnings(tp_crosscorrelation(args, env_for(2004)))
check("explicit max lag past the cap: silent", !any(grepl("Lags limited", w, fixed = TRUE)))
args$maxLag <- 0
w <- collect_warnings(tp_crosscorrelation(args, env_for(2003)))
check("a quarter within the cap: silent", !any(grepl("Lags limited", w, fixed = TRUE)))

cat(sprintf("\n%d failed\n", n_fail))
quit(status = if (n_fail > 0) 1 else 0)
