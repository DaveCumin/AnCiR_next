# R port: the binned periodograms' period-step notice (periodogram.js periodStepNotice; Analysis
# book Ch 7 review, 2026-12-16). The same text as the app and the Python port
# (tools/test_period_step_notice.py), printed by Rhythmicity Analysis and Moving Analysis
# through node_warning. Synthetic data only.
#
#   Rscript tools/test_period_step_notice.R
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

STEP_01_BIN_1 <- paste0(
  "Period step 0.1 h is finer than the bin size (1 h). Chi-squared folds the data into a whole ",
  "number of bins per cycle, so trial periods that round to the same number of bins are the ",
  "same fold: the periodogram has a point only every 1 h (one bin), whatever the step. For a ",
  "finer estimate use Lomb-Scargle.")
check("text", identical(period_step_notice(0.1, 1, 1, "Chi-squared"), STEP_01_BIN_1))
check("smaller-bin advice", identical(period_step_notice(0.1, 1, 0.25, "Enright"), paste0(
  "Period step 0.1 h is finer than the bin size (1 h). Enright folds the data into a whole ",
  "number of bins per cycle, so trial periods that round to the same number of bins are the ",
  "same fold: the periodogram has a point only every 1 h (one bin), whatever the step. For a ",
  "finer estimate use a smaller bin size (down to the sampling interval, 0.25 h) or ",
  "Lomb-Scargle.")))
check("chi-squared fine bin judged at the sampling interval", identical(
  period_step_notice(0.5, 0.1, 1, "Chi-squared"), paste0(
  "Period step 0.5 h is finer than the bin Chi-squared folds at (1 h, the sampling interval, ",
  "as the bin size 0.1 h is finer). Chi-squared folds the data into a whole number of bins ",
  "per cycle, so trial periods that round to the same number of bins are the same fold: the ",
  "periodogram has a point only every 1 h (one bin), whatever the step. For a finer estimate ",
  "use Lomb-Scargle.")))
check("silent at or above the bin, and for Lomb-Scargle",
  identical(period_step_notice(1, 1, 1, "Chi-squared"), "") &&
  identical(period_step_notice(0.999, 1, 1, "Enright"), "") &&
  identical(period_step_notice(0.1, 1, 1, "Lomb-Scargle"), "") &&
  identical(period_step_notice(NaN, 1, 1, "Enright"), "") &&
  identical(period_step_notice(0.1, NULL, 1, "Enright"), ""))
check("no unit for a numeric x", grepl("Period step 0.1 is finer than the bin size (1).",
  period_step_notice(0.1, 1, 1, "Chi-squared", hours = FALSE), fixed = TRUE))
check("fine-bin notice speaks first", startsWith(
  periodogram_bin_notice("Chi-squared", 0:239, 0.1, 240, 28, 0.05),
  "Bin size 0.1 h is finer than the sampling interval (1 h)."))

env_for <- function(days) {
  t <- seq(0, 24 * days - 1)
  y <- 10 + 3 * cos(2 * pi * t / 24) + sin(t * 1.3)
  env <- new.env()
  env$raw_data <- list("1" = as.list(t), "2" = as.list(y))
  env$cols <- list("1" = new_column(id = 1, name = "t", type = "number", data = 1),
                   "2" = new_column(id = 2, name = "y", type = "number", data = 2))
  env
}
args <- list(xIN = 1, yIN = list(2), analysis = "periodogram", pgMethod = "Enright",
             periodMin = 20, periodMax = 28, periodStep = 0.1, pgBinSize = 1, out = list())
w <- collect_warnings(tp_rhythmicityanalysis(args, env_for(10)))
check("Rhythmicity Analysis prints it", any(w == paste0(
  "Rhythmicity Analysis: ", period_step_notice(0.1, 1, 1, "Enright", hours = FALSE))))
args$periodStep <- 1
w <- collect_warnings(tp_rhythmicityanalysis(args, env_for(10)))
check("Rhythmicity Analysis, step = bin: silent", !any(grepl("Period step", w, fixed = TRUE)))
args$periodStep <- 0.1
w <- collect_warnings(tp_movinganalysis(c(args, list(windowSize = 120, stepSize = 24,
                                                     binLabel = "start")), env_for(10)))
check("Moving Analysis prints it once",
      sum(startsWith(w, "Moving Analysis: Period step 0.1")) == 1)

cat(sprintf("\n%d failed\n", n_fail))
quit(status = if (n_fail > 0) 1 else 0)
