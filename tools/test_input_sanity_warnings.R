# R port: input sanity warnings (utils/inputSanityWarnings.js; review 2026-11-30). The same
# texts as the app and the Python port (tools/test_input_sanity_warnings.py), printed by
# Rhythmicity Analysis through node_warning. Synthetic data only.
#
#   Rscript tools/test_input_sanity_warnings.R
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

check("levels at 3 and 7 cycles", identical(
  vapply(c(1.5, 2.94, 2.96, 6.94, 6.97, 7, NaN), short_record_level, character(1)),
  c("indicative", "indicative", "approximate", "approximate", "", "", "")))
check("indicative text", identical(short_record_warning(36, 27.76, has_p = TRUE), paste0(
  "Short recording: 1.5 days of data is only 1.3 cycles of the peak period (27.8 h). With ",
  "fewer than 3 cycles the period should be read as indicative, not quantitative, and a ",
  "small p-value does not make it accurate. Record at least 7 cycles for a period you can ",
  "report.")))
check("approximate text", identical(short_record_warning(120, 24.5, has_p = TRUE), paste0(
  "Short recording: 5 days of data is 4.9 cycles of the peak period (24.5 h). Treat the ",
  "period as approximate: estimates settle at about 7 cycles or more.")))
check("number x text", identical(short_record_warning(50, 20, hours = FALSE), paste0(
  "Short recording: this record holds only 2.5 cycles of the peak period (20). With fewer ",
  "than 3 cycles the period should be read as indicative, not quantitative. Record at ",
  "least 7 cycles for a period you can report.")))
check("no-peak text", identical(short_record_warning(36, 30, no_peak = TRUE), paste0(
  "Short recording: 1.5 days of data is only 1.2 cycles of the longest period tested ",
  "(30 h). With fewer than 3 cycles, finding no peak does not show there is no rhythm. ",
  "Record at least 7 cycles for a period you can report.")))
check("silent from 7 cycles, and with no peak from 3",
      short_record_warning(168, 24) == "" && short_record_warning(120, 30, no_peak = TRUE) == "")
check("chi-squared adds only the under-3-cycles step",
      periodogram_short_record_note(120, 24, "Chi-squared") == "" &&
        startsWith(periodogram_short_record_note(48, 24, "Chi-squared"), "Short recording"))

check("range-edge text", identical(peak_at_range_edge_warning(28, 20, 28), paste0(
  "The peak (28 h) is at the edge of the period range searched (20 to 28 h), so the true ",
  "peak may lie outside it. Widen the range.")) &&
  identical(peak_at_range_edge_warning(1.25, 1.25, 30, hours = FALSE), paste0(
    "The peak (1.25) is at the edge of the period range searched (1.25 to 30), so the true ",
    "peak may lie outside it. Widen the range.")))
check("range-edge is silent inside the range and when nothing can be said",
      peak_at_range_edge_warning(24, 20, 28) == "" && peak_at_range_edge_warning(27.9, 20, 28) == "" &&
        peak_at_range_edge_warning(24, 24, 24) == "" && peak_at_range_edge_warning(NaN, 20, 28) == "" &&
        peak_at_range_edge_warning(28, NULL, 28) == "" &&
        identical(period_range_tested(c(20, 20.5, NaN, 28)), c(20, 28)) &&
        all(is.nan(period_range_tested(numeric(0)))))

col <- function(type, name) list(type = type, name = name)
swapped <- input_kind_problems(col("number", "Activity"), col("time", "Time"))
check("swapped x and y", swapped$refusal == "" && identical(swapped$warnings, paste0(
  "Time is a time column. Did you mean to connect it to x? Activity looks like the ",
  "measurements: connect it to y. As wired, the clock times are being analysed as if ",
  "they were measurements, so the numbers here are not a result.")))
check("two text columns", identical(
  input_kind_problems(col("category", "animal"), col("category", "group"))$refusal, paste0(
    "animal and group are text columns, so there are no numbers to analyse. Connect a ",
    "time column to x and a number column to y.")))
check("text on y, text on x", identical(
  input_kind_problems(col("time", "Time"), col("category", "group"))$refusal,
  "group is a text column, so there are no numbers to analyse. Connect a number column to y.") &&
  identical(input_kind_problems(col("category", "animal"), col("number", "Activity"))$refusal,
            paste0("animal is a text column, so it cannot be the time axis. Connect a time ",
                   "column (or a number column) to x.")))
check("good inputs are silent",
      input_kind_problems(col("time", "Time"), col("number", "Activity"))$refusal == "" &&
        !length(input_kind_problems(col("time", "Time"), col("number", "Activity"))$warnings))

run <- function(days, method = "Lomb-Scargle", x_type = "number", y_type = "number", y = NULL,
                period_min = 20, period_max = 28) {
  t <- seq(0, 24 * days - 1)
  if (is.null(y)) y <- 10 + 3 * cos(2 * pi * t / 24) + sin(t * 1.3)
  env <- new.env()
  env$raw_data <- list("1" = as.list(t), "2" = as.list(y))
  env$cols <- list("1" = new_column(id = 1, name = "t", type = x_type, data = 1),
                   "2" = new_column(id = 2, name = "y", type = y_type, data = 2))
  collect_warnings(tp_rhythmicityanalysis(list(
    xIN = 1, yIN = list(2), analysis = "periodogram", pgMethod = method, periodMin = period_min,
    periodMax = period_max, periodStep = 0.5, pgBinSize = 1, out = list()), env))
}
w <- run(2)
check("Rhythmicity Analysis, 2 days: indicative", length(w) == 1 && startsWith(
  w, "Rhythmicity Analysis: Short recording: this record holds only") &&
    grepl("indicative, not quantitative, and a small p-value", w, fixed = TRUE))
check("Rhythmicity Analysis, 5 days: approximate",
      any(grepl("Treat the period as approximate", run(5), fixed = TRUE)))
w <- run(5, "Chi-squared")
check("Rhythmicity Analysis, 5 days chi-squared: its own warning only",
      any(grepl("chi-squared test is very conservative", w, fixed = TRUE)) &&
        !any(grepl("Short recording", w, fixed = TRUE)))
check("Rhythmicity Analysis, 10 days: silent", !any(grepl("Short recording", run(10))))
w <- run(1, x_type = "category", y_type = "category", y = rep(c("a", "b"), 12))
check("Rhythmicity Analysis, text columns: refused", length(w) == 1 && startsWith(
  w, "Rhythmicity Analysis: No result: t and y are text columns, so there are no numbers"))

w <- run(10, period_min = 25, period_max = 30)
check("Rhythmicity Analysis, peak at the edge of the range", identical(w, paste0(
  "Rhythmicity Analysis: The peak (25) is at the edge of the period range searched ",
  "(25 to 30), so the true peak may lie outside it. Widen the range.")))
check("Rhythmicity Analysis, peak inside the range: silent",
      !any(grepl("edge of the period range", run(10), fixed = TRUE)))

# utils/npcraDays.js validDaysRefusal / fewValidDaysWarning (npcra.days.test.js pins the same
# strings): minValidDays is a warning level; only fewer than 2 kept days refuse.
check("NPCRA refuse below: 2 with a rule, 0 without",
      npcra_refuse_below_days(16, 7) == 2 && npcra_refuse_below_days(0, 7) == 2 &&
        npcra_refuse_below_days(0, 0) == 0)
check("NPCRA 1 valid day: refusal text", identical(
  valid_days_refusal("act", list(refused = TRUE, daysKept = 1), 13, 7), paste0(
    '"act": 1 valid day with at least 13 h of data, so IS, IV, RA, M10 and L5 are left ',
    "blank. At least 2 are needed: with one day the average day is that day, so IS is 1 ",
    'whatever the data. Lower "Min valid hours per day", or use a longer recording.')))
check("NPCRA 2 of 3 days: warning text", identical(
  few_valid_days_warning("act", list(refused = FALSE, daysKept = 2), 13, 3), paste0(
    '"act": 2 valid days with at least 13 h of data, fewer than the 3 recommended. Tonon et ',
    "al. (2026, p.4) recommend at least 7 consecutive full days, and IS and IV may need ",
    "longer records. The results are computed; report the number of days with them.")))
check("NPCRA enough days or refused: no warning",
      is.null(few_valid_days_warning("act", list(refused = FALSE, daysKept = 2), 13, 2)) &&
        is.null(few_valid_days_warning("act", list(refused = TRUE, daysKept = 1), 13, 7)))

cat(sprintf("\n%d failed\n", n_fail))
quit(status = if (n_fail > 0) 1 else 0)
