# R port: the threshold-crossing and N-of-M onset rules (detect_markers / match_run_markers,
# ports of src/lib/plots/Actogram/onsetUnwrap.js detectMarkers / matchRunMarkers) and the
# standard error and 95% CI of the line's tau (fit_line, the port of lineFit.js
# slopeInterval), on the analysis book's Ch 5 worked examples
# (chapters/ch05-exploratory-visualisation.tex). The same cases are pinned in
# onsetRules.test.js, lineFit.test.js and tools/test_actogram_onset_rules.py.
#
#   Rscript tools/test_actogram_onset_rules.R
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
near <- function(a, b, tol = 1e-12) isTRUE(abs(a - b) <= tol)

BOOK_COUNTS <- c(0, 2, 0, 31, 1, 0, 3, 28, 35, 40, 22, 38)
BIN <- 1 / 6 # ten minutes, in hours
book_row <- function(counts = BOOK_COUNTS, keep = seq_along(counts)) {
  list(x = list("0" = (keep - 1) * BIN), y = list("0" = counts[keep]))
}
run <- function(detection, counts = BOOK_COUNTS, type = "onset", keep = seq_along(counts), ...) {
  r <- book_row(counts, keep)
  detect_markers(r$x, r$y, 24, BIN, type, detection = detection, threshold_mode = "value",
                 threshold_value = 10, ...)$times[1]
}

# The book: threshold at the start of bin 4, 4 of 6 at the start of bin 8, 40 min apart.
check("threshold rule: bin 4", near(run("threshold"), 3 * BIN))
check("4-of-6 rule: bin 8", near(run("nofm", min_active_bins = 4, window_bins = 6), 7 * BIN))
check("40 minutes apart", near((run("nofm", min_active_bins = 4, window_bins = 6) -
                                  run("threshold")) * 60, 40, 1e-9))
rev_counts <- rev(BOOK_COUNTS)
check("offset, threshold", near(run("threshold", rev_counts, "offset"), 9 * BIN))
check("offset, 4 of 6", near(run("nofm", rev_counts, "offset", min_active_bins = 4,
                                 window_bins = 6), 5 * BIN))
check("missing values are neither active nor quiet",
      near(run("threshold", c(0, NA, 30, 30, 0, 30)), 5 * BIN))

# Bins 2 and 3 (0-based) dropped as blank: the gap is not a quiet bin.
gap <- c(0, 0, NA, NA, 30, 30, 0, 30, 30, 30, 30, 0)
keep <- which(!is.na(gap))
check("a dropped-bin gap is not quiet (threshold)", near(run("threshold", gap, keep = keep), 7 * BIN))
check("a dropped-bin gap is not quiet (offset)",
      near(run("threshold", gap, "offset", keep = keep), 11 * BIN))
check("a dropped-bin gap is not quiet (3 of 4)",
      near(run("nofm", gap, keep = keep, min_active_bins = 3, window_bins = 4), 7 * BIN))

# tau with its SE and 95% CI: the book's eight onsets give 24.22 to 24.41 h.
onsets <- c(18.13, 17.85, 18.55, 19.12, 19.01, 19.51, 20.02, 19.92)
days <- seq_along(onsets)
fit <- fit_line(days, onsets + 24 * days)
check("slope", near(fit$slope, 24.311309523809523, 1e-9))
check("SE", near(fit$tauSE, 0.038391026780716236, 1e-9))
check("CI low", near(fit$tauLo, 24.217370065402164, 1e-9) && sprintf("%.2f", fit$tauLo) == "24.22")
check("CI high", near(fit$tauHi, 24.405248982216882, 1e-9) && sprintf("%.2f", fit$tauHi) == "24.41")
check("df n - 2, pivot at the mean day", fit$tauDf == 6 && near(fit$pivotX, 4.5))
fixed_theta <- fit_line(days, onsets + 24 * days, theta = 18, ref_day = 1)
check("theta fixed: df n - 1", fixed_theta$tauDf == 7 &&
        near(fixed_theta$tauSE, 0.019826212880960425, 1e-9))
check("tau fixed: no interval", is.na(fit_line(days, onsets + 24 * days, tau = 24.3)$tauSE))

if (n_fail > 0) {
  cat(sprintf("\n%d check(s) failed\n", n_fail))
  quit(status = 1)
}
cat("\nall checks passed\n")
