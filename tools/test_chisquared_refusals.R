# R port: Categorical tests (tp_chisquared). Every refusal blanks every output port (one NaN
# each), as ChiSquared.svelte clearChiOutputs does, so no port keeps the number of an earlier
# run. Mirrors tools/test_chisquared_refusals.py. Synthetic data only.
#
#   Rscript tools/test_chisquared_refusals.R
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

out <- list(statistic = 901, pvalue = 902, df = 903, effectSize = 904, ciLow = 905, ciHigh = 906)
data <- list(
  "1" = c("A", "A", "B", "B", "A", "B", "A", "B", "A", "B"),
  "2" = c("win", "lose", "win", "lose", "win", "win", "lose", "lose", "win", "lose"),
  "80" = rep("A", 10),
  "81" = c("x", "y", "z", "x", "y", "z", "x", "y", "z", "x"),
  "82" = c(10, -3, 12),
  "83" = c("red", "red"),
  "84" = c(10, 2.5, 12))
session <- function() {
  env <- new.env()
  env$raw_data <- lapply(data, as.list)
  env$cols <- list()
  for (k in names(data)) {
    env$cols[[k]] <- new_column(id = as.numeric(k), name = paste0("c", k),
                                type = if (is.numeric(data[[k]])) "number" else "category",
                                data = as.numeric(k))
  }
  for (id in unlist(out)) {
    k <- as.character(id)
    env$raw_data[[k]] <- list(-1)
    env$cols[[k]] <- new_column(id = id, name = paste0("out", k), type = "number", data = id)
  }
  env
}
port <- function(env, key) unlist(env$raw_data[[as.character(out[[key]])]])
good <- list(testType = "independence", dataFormat = "paired", xIN = 1, yIN = 2, out = out)

refusals <- list(
  "too few categories" = list(testType = "independence", dataFormat = "paired", xIN = 80, yIN = 2),
  "input format" = list(testType = "independence", dataFormat = "groups", xIN = 1, yIN = 2),
  "Fisher, not 2x2" = list(testType = "fisher", dataFormat = "paired", xIN = 1, yIN = 81),
  "negative count" = list(testType = "goodness", xIN = 82, gofInput = "counts"),
  "fractional count" = list(testType = "goodness", xIN = 84),
  "text as counts" = list(testType = "goodness", xIN = 1, gofInput = "counts"),
  "goodness-of-fit, one category" = list(testType = "goodness", xIN = 83))
for (label in names(refusals)) {
  env <- session()
  first <- isTRUE(tp_chisquared(good, env)) && is.finite(port(env, "pvalue")) &&
    is.finite(port(env, "statistic"))
  valid <- tp_chisquared(c(refusals[[label]], list(out = out)), env)
  blank <- all(vapply(names(out), function(k) {
    v <- port(env, k)
    length(v) == 1 && is.nan(v)
  }, logical(1)))
  check(paste0(label, ": valid, every port blank"), first && isTRUE(valid) && blank)
}

env <- session()
invisible(tp_chisquared(modifyList(good, list(testType = "fisher")), env))
check("a computed test still writes its numbers",
      is.finite(port(env, "pvalue")) && is.finite(port(env, "effectSize")) &&
        is.finite(port(env, "ciLow")))

cat(sprintf("\n%d failed\n", n_fail))
quit(status = if (n_fail > 0) 1 else 0)
