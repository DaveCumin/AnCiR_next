# R leg of the JS <-> Python <-> R parity harness.
#
# Reads the SAME two files the Python leg reads:
#   tools/parity/fixtures.json    language-neutral cases (process + args + which outputs to compare)
#   tools/parity/js_results.json  what the real JS engine produced, INCLUDING its inputs
#
# That second point is what makes an R leg cheap. js_results.json stores {input, outputs} per
# fixture, so R consumes the exact seeded inputs the JS emitter used rather than regenerating
# them. There is no need to reimplement mulberry32 or the rhythm generator in R, and no risk
# of the three languages silently disagreeing about their *inputs* rather than their maths.
#
# Usage (after regenerating the JS side):
#   GEN_PARITY=1 npx vitest run src/lib/_parity/emitParity.svelte.test.js
#   Rscript tools/test_parity.R
#
# Exit status is 1 if any fixture fails, so it can be wired into a build.

suppressWarnings(suppressMessages(library(jsonlite)))

root <- dirname(dirname(normalizePath(sub("^--file=", "",
  grep("^--file=", commandArgs(trailingOnly = FALSE), value = TRUE)[1]))))
if (is.na(root) || !nzchar(root)) root <- getwd()

source(file.path(root, "tools", "ancir_runtime.R"))

fixtures_path <- file.path(root, "tools", "parity", "fixtures.json")
js_path <- file.path(root, "tools", "parity", "js_results.json")

if (!file.exists(js_path)) {
  cat("js_results.json missing. Regenerate the JS side first:\n")
  cat("  GEN_PARITY=1 npx vitest run src/lib/_parity/emitParity.svelte.test.js\n")
  quit(status = 1)
}

fixtures <- fromJSON(fixtures_path, simplifyVector = FALSE)
DEFAULT_TOL <- if (!is.null(fixtures$tolerance)) fixtures$tolerance else 1e-9
if (!is.null(fixtures$fixtures)) fixtures <- fixtures$fixtures
js <- fromJSON(js_path, simplifyVector = FALSE)

# The emitter writes +-Infinity as the strings "Infinity" / "-Infinity" (JSON has no infinity,
# and a bare null would read as NaN). Turn them back into numbers before anything compares.
decode_inf <- function(v) {
  if (is.character(v) && length(v) == 1 && v %in% c("Infinity", "-Infinity")) {
    return(if (v == "Infinity") Inf else -Inf)
  }
  if (is.list(v)) {
    nm <- names(v)
    v <- lapply(v, decode_inf)
    names(v) <- nm
  }
  v
}
js <- decode_inf(js)

# Default tolerance: fixtures.json's top-level `tolerance`, the same default the Python leg
# reads (it was a separate 1e-9 here while Python used 1e-6). A fixture may set its own.

# The emitter records each input as {type, values} rather than a bare array, so that a
# fixture can say how a column was built as well as what it held. Only the values matter
# here; the wrapper is metadata for the JS side.
unwrap_input <- function(v) {
  if (is.null(v)) return(NULL)
  if (is.list(v) && !is.null(v$values)) return(as_num_vec(v$values))
  as_num_vec(v)
}

# unlist() DROPS NULL elements, so a JSON array containing nulls comes back SHORTER than it
# was. A trailing empty bin (JS null) then made a 41-element result look like 40, and a null
# in the middle would have shifted every later index and compared the wrong pairs. Nulls are
# real results here — "this bin had no data" — so they must survive as NA.
as_num_vec <- function(v) {
  if (is.null(v)) return(numeric(0))
  if (!is.list(v)) return(v)
  vapply(v, function(e) {
    if (is.null(e) || length(e) != 1) return(NA_real_)
    n <- suppressWarnings(as.numeric(e))
    if (length(n) != 1) NA_real_ else n
  }, numeric(1), USE.NAMES = FALSE)
}

# Compare one scalar. Two NaNs agree — "this statistic is undefined here" is a real,
# intentional result in these kernels (n < 3, a constant column), not a missing answer.
cmp_scalar <- function(got, want, tol) {
  if (is.null(got)) got <- NA_real_
  if (is.null(want)) want <- NA_real_
  got <- suppressWarnings(as.numeric(got)); want <- suppressWarnings(as.numeric(want))
  if (length(got) != 1) got <- NA_real_
  if (length(want) != 1) want <- NA_real_
  if (is.na(got) && is.na(want)) return(TRUE)
  if (is.na(got) || is.na(want)) return(FALSE)
  if (is.infinite(got) || is.infinite(want)) return(identical(got, want))
  # Relative, plus a small absolute floor (ATOL, set per fixture), as in test_parity.py. It used
  # to be tol + tol * |want|, an ABSOLUTE 1e-9 for every p-value and correlation below 1.
  abs(got - want) <= tol * max(abs(got), abs(want)) + ATOL
}
# The absolute floor: 1e-12, a fixture's `absTolerance`, or 0 when its tolerance is 0.
ATOL_DEFAULT <- 1e-12
ATOL <- ATOL_DEFAULT

# Run a table-process fixture: build the columns its `inputs` describe, run the analysis
# through the real dispatcher, and read back the output columns. Mirrors what
# tools/test_parity.py does, so the two legs exercise the same path rather than R getting an
# easier one through a bespoke shortcut.
# Time values must reach the port as the TYPE the session stored, which is the one thing
# `unwrap_input` cannot do: it coerces everything through as_num_vec, so an ISO-8601 string
# arrives as NA and the parser under test is never reached. (That produced six confident
# "R cannot parse ISO-8601" failures that were entirely this harness's doing.) Strings stay
# strings, numbers stay numbers — a stored epoch-ms column must NOT become character, or
# col_data would try to date-parse "3600000".
unwrap_time_values <- function(vals) {
  if (is.null(vals)) return(character(0))
  if (!is.list(vals)) return(vals)
  numeric_like <- all(vapply(vals, function(e) is.null(e) || is.numeric(e), logical(1)))
  if (numeric_like) {
    return(vapply(vals, function(e) if (is.null(e)) NA_real_ else as.numeric(e), numeric(1)))
  }
  vapply(vals, function(e) {
    if (is.null(e) || length(e) != 1) return(NA_character_)
    as.character(e)
  }, character(1))
}

# Build one time column exactly as the JS emitter did and read it back, with no analysis in
# between. The time path is where the three languages genuinely differ: JS parses strictly
# against the stored `timeFormat`, Python ignores it and lets pandas auto-detect, and R
# ignores it too and walks a short `tryFormats` list. Three parsers agreeing was an
# assumption until this fixture kind existed.
run_time_column_fixture <- function(fx, rec) {
  spec <- rec$column
  raw_data <- list()
  # AWD columns store {start, step, length}; the expansion is under test, so the raw payload
  # goes in as-is rather than being pre-expanded here.
  raw_data[["1"]] <- if (!is.null(spec$awd)) spec$awd else unwrap_time_values(spec$values)
  col <- new_column(id = 1, name = fx$id,
                    type = if (!is.null(spec$type)) spec$type else "time",
                    data = 1,
                    time_format = spec$timeFormat,
                    compression = spec$compression)
  cols <- list("1" = col)
  out <- list()
  for (k in names(rec$outputs)) {
    out[[k]] <- if (identical(k, "hoursSinceStart")) col_hours(col, cols, raw_data)
                else col_data(col, cols, raw_data)
  }
  out
}

# Per-column time zone (the `clockZone` kind): rebuild the zoned column (and B) as the JS
# emitter did, with the session's legacy zone, and read back what every clock-time consumer of
# the R port reads from it. The record's `plots` part (actogram bars, colour values and titles,
# labels as shown) is the Python leg's alone: the R port draws no plots.
run_clock_zone_fixture <- function(fx, rec) {
  inp <- rec$inputs
  prev <- DISPLAY_TIMEZONE
  DISPLAY_TIMEZONE <<- if (is.null(inp$legacyZone)) "utc" else inp$legacyZone
  on.exit(DISPLAY_TIMEZONE <<- prev, add = TRUE)
  env <- new.env()
  env$raw_data <- list(); env$cols <- list()
  mk <- function(cid, spec, name) {
    env$raw_data[[as.character(cid)]] <- if (!is.null(spec$awd)) spec$awd
                                         else unwrap_time_values(spec$values)
    env$cols[[as.character(cid)]] <- new_column(id = cid, name = name,
      type = if (!is.null(spec$type)) spec$type else "time", data = cid,
      time_format = spec$timeFormat, compression = spec$compression, time_zone = spec$timeZone)
  }
  mk(1, inp$column, "a"); mk(2, inp$columnB, "b")
  env$raw_data[["3"]] <- as_num_vec(inp$y)
  env$cols[["3"]] <- new_column(id = 3, name = "y", data = 3)
  env$cols[["4"]] <- new_column(id = 4, name = "ref", type = "time", ref_id = 1)
  env$cols[["10"]] <- new_column(id = 10, name = "binnedx", data = 10)
  env$cols[["11"]] <- new_column(id = 11, name = "binnedy", data = 11)
  bin_args <- c(inp$bin, list(xIN = 1, yIN = list(3), out = list(binnedx = 10, binnedy_3 = 11)))
  run_table_process("BinnedData", bin_args, env)
  cols <- env$cols; raw <- env$raw_data
  a <- cols[["1"]]; b <- cols[["2"]]
  data <- col_data(a, cols, raw)
  counts <- attr(data, "wall_clock_counts")
  data <- as.numeric(unlist(data, use.names = FALSE))
  fin <- data[is.finite(data)]
  lo <- if (length(fin)) min(fin) else NaN; hi <- if (length(fin)) max(fin) else NaN
  clock <- column_clock(a, cols, raw)
  changes <- clock_dst_changes(clock, lo, hi)
  ref_p <- node_phase_reference(list(phaseReference = "clock"), a, cols, raw)
  ref_w <- node_phase_reference(list(phaseReference = "clock"), a, cols, raw, per_window = TRUE)
  centres <- as_num_vec(inp$centresHrs)
  yv <- as_num_vec(inp$y)
  # The actogram: its clock is the first (time) series', A; B is a second series when asked.
  series <- list(list(xType = "time", x = data, y = yv))
  clocks <- list(clock)
  if (isTRUE(inp$actogramWithB)) {
    xb <- as.numeric(unlist(col_data(b, cols, raw), use.names = FALSE))
    series[[2]] <- list(xType = "time", x = xb, y = rep(1, length(xb)))
    clocks[[2]] <- column_clock(b, cols, raw)
  }
  # The plot's start: the user's chosen first row (`startTimeIN`) when the fixture has one,
  # else the automatic one (midnight in the clock zone before the first sample).
  start <- actogram_plot_start_time(list(startTimeIN = inp$startTimeIN), series, clock$zone)
  frames <- lapply(series, function(sr) actogram_series_frame(sr$x, sr$y, "time", start, 24))
  ndays <- actogram_ndays(frames)
  xs <- unlist(lapply(series, function(sr) sr$x[!is.na(sr$x) & !is.na(sr$y)]))
  note <- if (length(xs)) actogram_dst_note(clock, clock_dst_changes(clock, min(xs), max(xs)),
                                            start, 24) else NULL
  labels <- vapply(seq_len(min(ndays, 20)) - 1,
                   function(d) .zone_format(start + d * 24 * 3600000, "DD MMM HH:mm", clock$zone),
                   character(1))
  differ <- !isTRUE(clock$legacy) &&
    any(vapply(clocks, function(cc) !identical(cc$named, clock$named), logical(1)))
  join <- join_zone_notes(column_clock(a, cols, raw), column_clock(b, cols, raw), 0)
  joined <- join_zone_notes(column_clock(a, cols, raw), column_clock(b, cols, raw), 13)
  or_empty <- function(v) if (is.null(v)) "" else v
  cnt <- function(k) if (is.null(counts[[k]])) 0 else counts[[k]]
  list(
    data = data,
    hoursSinceStart = col_hours(a, cols, raw),
    counts = list(repeated = cnt("repeated"), secondPass = cnt("secondPass"),
                  unordered = cnt("unordered"), skipped = cnt("skipped")),
    countWarnings = as.list(dst_count_warnings(counts)),
    clock = clock,
    changes = changes,
    phase = list(clock = ref_p$clock, offsetHours = ref_p$offsetHours,
                 warning = or_empty(ref_p$warning), zone = or_empty(ref_p$zone),
                 perWindowZone = or_empty(ref_p$perWindowZone), originMs = ref_p$originMs),
    phaseWindow = list(warning = or_empty(ref_w$warning),
                       perWindowZone = or_empty(ref_w$perWindowZone),
                       offsets = as.list(window_clock_offsets(ref_w, centres))),
    binNotes = list(daily = or_empty(bin_dst_note(clock, changes, start, 24, 24)),
                    hourly = or_empty(bin_dst_note(clock, changes, start, 1, 1))),
    circularHours = column_to_phase_hours(data, "time",
                                          if (isTRUE(clock$legacy)) "utc" else clock$zone),
    join = list(summary = join$summary, warning = or_empty(join$warning)),
    joinShifted = list(summary = joined$summary, warning = or_empty(joined$warning)),
    refClock = column_clock(cols[["4"]], cols, raw),
    binClock = column_clock(cols[["10"]], cols, raw),
    binX = as.numeric(unlist(col_data(cols[["10"]], cols, raw), use.names = FALSE)),
    actogram = list(clockZone = clock$zone, clockZonesDiffer = differ, startTime = start,
                    dstNote = or_empty(note), rowLabels = as.list(labels))
  )
}

# A column-process fixture's `columns` (other columns the process reads by id, such as
# Remove Trend's x column): the emitter records them as rec$inputs and the args name them
# as "@ref". Builds those columns and resolves the tokens, as run_column_process() in
# test_parity.py does.
build_cp_columns <- function(fx, rec) {
  cols <- list(); raw_data <- list(); ref_to_id <- list(); next_id <- 1
  for (nm in names(rec$inputs)) {
    spec <- rec$inputs[[nm]]
    id <- next_id; next_id <- next_id + 1
    ref_to_id[[nm]] <- id
    # A category column keeps its text (a JSON null becomes NA), as in run_tp_fixture:
    # unwrap_input would read every label as a number (NA), which hid that the R
    # FilterByOtherCol compared categories as numbers.
    raw_data[[as.character(id)]] <- if (identical(spec$type, "category"))
      vapply(spec$values, function(e) if (is.null(e)) NA_character_ else as.character(e),
             character(1), USE.NAMES = FALSE)
      else unwrap_input(spec)
    cols[[as.character(id)]] <- new_column(id = id, name = nm,
      type = if (!is.null(spec$type)) spec$type else "number", data = id)
  }
  resolve <- function(v) {
    if (is.character(v) && length(v) == 1 && startsWith(v, "@")) {
      r <- substring(v, 2)
      return(if (!is.null(ref_to_id[[r]])) ref_to_id[[r]] else -1)
    }
    if (is.list(v)) return(lapply(v, resolve))
    v
  }
  list(args = if (is.null(fx$args)) list() else lapply(fx$args, resolve),
       cols = cols, raw_data = raw_data)
}

run_tp_fixture <- function(fx, rec) {
  env <- new.env()
  env$raw_data <- list()
  env$cols <- list()
  ref_to_id <- list()
  next_id <- 1

  for (nm in names(rec$inputs)) {
    spec <- rec$inputs[[nm]]
    # A category column keeps its text (a JSON null becomes NA); unwrap_input would coerce
    # every label to NA and hand the port a column of nothing.
    # A `rawInputs` fixture hands the port the cells exactly as JSON gave them (text stays
    # text, booleans stay logical, null becomes NA), because what the port does with a raw
    # cell is the thing under test (FormulaColumn's missing-cell rules).
    vals <- if (isTRUE(fx$rawInputs))
      lapply(spec$values, function(e) if (is.null(e)) NA else e)
      else if (identical(spec$type, "category"))
      vapply(spec$values, function(e) if (is.null(e)) NA_character_ else as.character(e),
             character(1), USE.NAMES = FALSE)
      else unwrap_input(spec)
    id <- next_id; next_id <- next_id + 1
    ref_to_id[[nm]] <- id
    env$raw_data[[as.character(id)]] <- vals
    env$cols[[as.character(id)]] <- new_column(
      id = id, name = if (!is.null(spec$name)) spec$name else nm,
      type = if (!is.null(spec$type)) spec$type else "number",
      data = id, time_zone = spec$timeZone)
  }

  # Resolve "@ref" argument tokens to the column ids just created, and mint a real column
  # for every declared `out` key so the analysis has somewhere to write.
  resolve <- function(v) {
    if (is.character(v) && length(v) == 1 && startsWith(v, "@")) {
      r <- substring(v, 2)
      return(if (!is.null(ref_to_id[[r]])) ref_to_id[[r]] else -1)
    }
    if (is.list(v)) {
      out <- lapply(v, resolve)
      # A KEY may name an input too (Join Data's `pairing: {"@b": -1}`), as its column id.
      if (!is.null(names(out))) names(out) <- vapply(names(out), function(n) {
        r <- substring(n, 2)
        if (startsWith(n, "@") && !is.null(ref_to_id[[r]])) as.character(ref_to_id[[r]]) else n
      }, character(1), USE.NAMES = FALSE)
      return(out)
    }
    v
  }
  args <- lapply(fx$args, resolve)

  # The JS engine auto-allocates output columns; the runtimes read ids from args$out. So
  # register BOTH a static key (e.g. "cosinorx") and a per-y dynamic key (e.g.
  # "cosinory_<yid>") for every compared output, and read back whichever the analysis chose
  # to write. This mirrors run_table_process() in test_parity.py exactly — R must be put
  # through the same path as Python, not an easier one that happens to suit its port.
  y_ids <- args$yIN
  if (is.null(y_ids)) y_ids <- list()
  if (!is.list(y_ids)) y_ids <- as.list(y_ids)
  if (is.null(args$out)) args$out <- list()
  out_pairs <- list()
  for (k in unlist(fx$compareOutputs, use.names = FALSE)) {
    static_id <- 1000 + next_id
    dyn_id <- 2000 + next_id
    next_id <- next_id + 1
    # A key naming an input (`joined_@temp`) is that input's per-input out key.
    k_out <- k
    # `@{ref}` delimits a ref followed by more key text (`@{y}_period`).
    for (r in regmatches(k, gregexpr("@\\{\\w+\\}|@\\w+", k))[[1]])
      k_out <- sub(r, as.character(ref_to_id[[gsub("[@{}]", "", r)]]), k_out, fixed = TRUE)
    args$out[[k_out]] <- static_id
    for (yid in y_ids) {
      args$out[[paste0(k, "_", yid)]] <- dyn_id
      # Split names its outputs the other way round, "<yId>_<segment>"
      # (Split.svelte:103), so register that form too or it is untestable.
      args$out[[paste0(yid, "_", k)]] <- dyn_id
    }
    env$cols[[as.character(static_id)]] <- new_column(id = static_id, name = k, data = static_id)
    env$cols[[as.character(dyn_id)]] <- new_column(id = dyn_id, name = paste0(k, "_dyn"),
                                                   data = dyn_id)
    out_pairs[[k]] <- c(static_id, dyn_id)
  }
  # Every other out key the fixture lists as -1 gets a column too, as the JS TableProcess
  # allocates one for each (and as test_parity.py does): a node that writes only with its x
  # output wired must see it wired here as well.
  for (k in names(args$out)) {
    v <- args$out[[k]]
    if (is.numeric(v) && length(v) == 1 && v == -1) {
      oid <- 3000 + next_id
      next_id <- next_id + 1
      args$out[[k]] <- oid
      env$cols[[as.character(oid)]] <- new_column(id = oid, name = k, data = oid)
    }
  }

  # `storedValues` ({key: value}) arrive in the saved-session entry shape, as in test_parity.py.
  env$stored_values <- lapply(fx$storedValues, function(v) list(staticValue = v))
  ok <- run_table_process(fx$jsName, args, env)
  # A `recordValid` fixture pins the node's validity itself (a refusal, typically).
  if (!is.null(rec$valid) && !identical(isTRUE(ok), isTRUE(rec$valid))) {
    stop(sprintf("R valid=%s, JS valid=%s", isTRUE(ok), isTRUE(rec$valid)))
  }
  # Compare what the column READS (getData on the JS side), not what it stores: a 'bin'
  # column stores bin starts and reads bin centres. Mirrors test_parity.py.
  outs <- list()
  for (k in names(out_pairs)) {
    dyn <- env$raw_data[[as.character(out_pairs[[k]][2])]]
    oid <- as.character(if (!is.null(dyn) && length(dyn)) out_pairs[[k]][2]
                        else out_pairs[[k]][1])
    outs[[k]] <- if (is.null(env$raw_data[[oid]])) NULL
                 else unlist(col_data(env$cols[[oid]], env$cols, env$raw_data),
                             use.names = FALSE)
  }
  outs
}

# A `tableProcessResult` fixture checks a RESULT OBJECT rather than output columns: the node
# feeds the UI and writes no columns. The emitter records the JS result under `result`, and
# the fixture names the fields to compare.
run_tpr_fixture <- function(fx, rec) {
  env <- new.env(); env$raw_data <- list(); env$cols <- list()
  ref_to_id <- list(); next_id <- 1
  for (nm in names(rec$inputs)) {
    spec <- rec$inputs[[nm]]
    id <- next_id; next_id <- next_id + 1
    ref_to_id[[nm]] <- id
    # A JSON null label must survive as NA: unlist() would drop it and shift every later
    # label against its value.
    env$raw_data[[as.character(id)]] <- if (identical(spec$type, "category"))
      vapply(spec$values, function(e) if (is.null(e)) NA_character_ else as.character(e),
             character(1), USE.NAMES = FALSE)
      else unwrap_input(spec)
    env$cols[[as.character(id)]] <- new_column(
      id = id, name = nm,
      type = if (!is.null(spec$type)) spec$type else "number", data = id)
  }
  resolve <- function(v) {
    if (is.character(v) && length(v) == 1 && startsWith(v, "@")) {
      r <- substring(v, 2)
      return(if (!is.null(ref_to_id[[r]])) ref_to_id[[r]] else -1)
    }
    if (is.list(v)) return(lapply(v, resolve))
    v
  }
  args <- lapply(fx$args, resolve)
  res <- compute_group_comparison(args, env)$result
  # One Y column produces one comparison; take the first, as the Python leg does.
  if (!length(res)) return(list())
  res[[1]]
}

# First difference between the R port's nested result and the JS record, or NULL. Every key
# the JS recorded must be present and equal: numbers within tol (NA == JSON null), logicals
# and strings exactly. Used by the `actogramMarkers` kind, whose record is a tree (per series,
# per rule, every intermediate) rather than a flat set of arrays.
deep_diff <- function(got, want, tol, path = "$") {
  if (is.list(want) && !is.null(names(want)) && length(want)) {
    if (!is.list(got)) return(sprintf("%s: expected an object, got %s", path,
                                      paste(format(got), collapse = ",")))
    for (k in names(want)) {
      d <- deep_diff(got[[k]], want[[k]], tol, paste0(path, ".", k))
      if (!is.null(d)) return(d)
    }
    return(NULL)
  }
  if (is.list(want)) {
    # A JSON array. Scalars stay scalars on both sides, so compare element-wise.
    gl <- if (is.list(got)) got else as.list(got)
    if (length(gl) != length(want)) {
      return(sprintf("%s: length %d vs %d", path, length(gl), length(want)))
    }
    for (i in seq_along(want)) {
      d <- deep_diff(gl[[i]], want[[i]], tol, sprintf("%s[%d]", path, i - 1))
      if (!is.null(d)) return(d)
    }
    return(NULL)
  }
  # A JSON null wants a missing value: NULL, an empty vector, or one NA, NaN or blank text.
  # It used to reach cmp_scalar, which reads text and vectors longer than one as NA, so a port
  # that said something (a warning, a whole array) where the app says nothing passed.
  if (is.null(want)) {
    if (is.null(got) || !length(got)) return(NULL)
    if (!is.list(got) && length(got) == 1 &&
        (is.na(got) || (is.character(got) && !nzchar(trimws(got))))) return(NULL)
    return(sprintf("%s: %s vs null", path, paste(format(got), collapse = ",")))
  }
  if (is.logical(want) && !is.na(want) || is.character(want)) {
    if (length(got) == 1 && !is.na(got) && identical(as.vector(got), want)) return(NULL)
    return(sprintf("%s: %s vs %s", path, paste(format(got), collapse = ","), format(want)))
  }
  if (is.list(got) && length(got)) return(sprintf("%s: got an object, expected %s", path,
                                                  format(want)))
  if (cmp_scalar(got, want, tol)) NULL
  else sprintf("%s: %s vs %s", path,
               if (is.null(got) || !length(got)) "NULL" else paste(sprintf("%.17g", as.numeric(got)), collapse = ","),
               if (is.null(want)) "null" else sprintf("%.17g", as.numeric(want)))
}

results <- list()
n_pass <- 0; n_fail <- 0; n_skip <- 0

for (fx in fixtures) {
  rfunc <- fx$rFunc
  # No rFunc means this fixture is not claimed by the R port yet. Silence here is the
  # point: the R leg reports what it covers, and runtimeCoverage.test.js is what stops the
  # uncovered set from being forgotten.
  if (is.null(rfunc)) { n_skip <- n_skip + 1; next }

  is_tpr <- identical(fx$kind, "tableProcessResult")
  is_tp <- identical(fx$kind, "tableProcess")
  is_cp <- identical(fx$kind, "columnProcess")
  is_tc <- identical(fx$kind, "timeColumn")
  is_cz <- identical(fx$kind, "clockZone")
  # An actogramMarkers fixture names a top-level runtime function (the whole actogram's
  # rule outputs) rather than an entry in one of the dispatch maps.
  is_am <- identical(fx$kind, "actogramMarkers")
  # A timeColumn fixture exercises col_data/col_hours directly rather than any entry in the
  # analysis maps, so it needs no lookup — the parser IS the thing under test.
  fn <- if (is_tc || is_cz) TRUE
        else if (is_am) get0(rfunc, mode = "function")
        else if (is_tp || is_tpr) TABLE_PROCESS_MAP[[rfunc]]
        else if (is_cp) COLUMN_PROCESS_MAP[[rfunc]]
        else PURE_UTIL_MAP[[rfunc]]
  if (is.null(fn)) {
    n_fail <- n_fail + 1
    results[[length(results) + 1]] <- list(id = fx$id, ok = FALSE,
      msg = sprintf("fixture names rFunc '%s', which ancir_runtime.R does not define", rfunc))
    next
  }

  rec <- js[[fx$id]]
  if (is.null(rec)) {
    n_fail <- n_fail + 1
    results[[length(results) + 1]] <- list(id = fx$id, ok = FALSE,
      msg = "no JS result recorded for this fixture")
    next
  }

  # `rTolerance` lets a fixture be looser for R ALONE. Widening the shared `tolerance`
  # would quietly weaken the Python leg too, and the Python leg passes at the strict value —
  # a known R-vs-scipy tail difference is not a reason to stop checking Python closely.
  tol <- if (!is.null(fx$rTolerance)) fx$rTolerance
         else if (!is.null(fx$tolerance)) fx$tolerance
         else DEFAULT_TOL
  # PARITY_TOL_FORCE=<x> runs EVERY fixture at tolerance x, ignoring its own: a probe for how
  # tight each fixture can be, never for a normal run (as in test_parity.py).
  if (nzchar(Sys.getenv("PARITY_TOL_FORCE"))) tol <- as.numeric(Sys.getenv("PARITY_TOL_FORCE"))
  ATOL <<- if (!is.null(fx$absTolerance)) fx$absTolerance else if (tol == 0) 0 else ATOL_DEFAULT

  # Build the call the way the fixture describes it, exactly as the Python leg does:
  # `argRefs` (or the single `valuesRef`) name inputs to pass positionally, then `rArgs`
  # (falling back to `pyArgs`, since the two ports take the same arguments) supply the rest.
  # A `plotCompute` fixture names its two series with xRef/yRef instead of argRefs, because
  # the plot compute functions all take (times, values) rather than a single array.
  refs <- if (!is.null(fx$xRef) || !is.null(fx$yRef)) c(fx$xRef, fx$yRef)
          else if (!is.null(fx$argRefs)) unlist(fx$argRefs)
          else fx$valuesRef
  extra <- if (!is.null(fx$rArgs)) fx$rArgs
           else if (!is.null(fx$extraArgs)) fx$extraArgs
           else fx$pyArgs
  call_args <- c(lapply(refs, function(nm) unwrap_input(rec$inputs[[nm]])),
                 if (is.null(extra)) list() else extra)

  if (is_cz) {
    got <- tryCatch(run_clock_zone_fixture(fx, rec), error = function(e) e)
    want <- rec$outputs
    want$plots <- NULL
    diff <- if (inherits(got, "error")) sprintf("R threw: %s", conditionMessage(got))
            else deep_diff(got, want, tol)
    if (is.null(diff)) {
      n_pass <- n_pass + 1
      results[[length(results) + 1]] <- list(id = fx$id, ok = TRUE, msg = "")
    } else {
      n_fail <- n_fail + 1
      results[[length(results) + 1]] <- list(id = fx$id, ok = FALSE, msg = diff)
    }
    next
  }

  if (is_am) {
    got <- tryCatch(fn(rec$inputs$inner, rec$inputs$series,
                       if (is.null(rec$inputs$zone)) "utc" else rec$inputs$zone),
                    error = function(e) e)
    diff <- if (inherits(got, "error")) sprintf("R threw: %s", conditionMessage(got))
            else deep_diff(got, rec$outputs, tol)
    if (is.null(diff)) {
      n_pass <- n_pass + 1
      results[[length(results) + 1]] <- list(id = fx$id, ok = TRUE, msg = "")
    } else {
      n_fail <- n_fail + 1
      results[[length(results) + 1]] <- list(id = fx$id, ok = FALSE, msg = diff)
    }
    next
  }

  got <- if (is_tc) tryCatch(run_time_column_fixture(fx, rec), error = function(e) e)
         else if (is_tpr) tryCatch(run_tpr_fixture(fx, rec), error = function(e) e)
         else if (is_tp) tryCatch(run_tp_fixture(fx, rec), error = function(e) e)
         # A column process is a bare array -> array; the emitter records the input at the
         # TOP level (rec$input, not rec$inputs) and names the result "value".
         else if (is_cp) tryCatch({
           cp <- build_cp_columns(fx, rec)
           list(value = run_column_process(rfunc,
             # `rawInputs`: cells as JSON gave them (text stays text, null becomes NA), since
             # unlist() would drop a null and shift every later cell.
             if (isTRUE(fx$rawInputs)) lapply(rec$input, function(e) if (is.null(e)) NA else e)
             else unlist(lapply(rec$input, function(e) if (is.null(e)) NA else e),
                         use.names = FALSE),
             cp$args, cp$cols, cp$raw_data))
           },
           error = function(e) e)
         else tryCatch(do.call(fn, call_args), error = function(e) e)
  if (inherits(got, "error")) {
    n_fail <- n_fail + 1
    results[[length(results) + 1]] <- list(id = fx$id, ok = FALSE,
      msg = sprintf("R threw: %s", conditionMessage(got)))
    next
  }

  # A tableProcessResult record keeps its fields under `result`, not `outputs`. Reading
  # `outputs` there gave NULL and the loop below compared nothing, so every such fixture
  # passed in R whatever the port returned. Compare its named fields as a tree instead.
  if (is_tpr) {
    if (is.null(rec$result)) {
      bad <- "no `result` recorded for this tableProcessResult fixture"
    } else {
      bad <- character(0)
      for (f in unlist(fx$compareFields)) {
        d <- deep_diff(got[[f]], rec$result[[f]], tol, f)
        if (!is.null(d)) bad <- c(bad, d)
      }
    }
    if (length(bad)) {
      n_fail <- n_fail + 1
      results[[length(results) + 1]] <- list(id = fx$id, ok = FALSE,
        msg = paste(bad, collapse = "; "))
    } else {
      n_pass <- n_pass + 1
      results[[length(results) + 1]] <- list(id = fx$id, ok = TRUE, msg = "")
    }
    next
  }

  want <- rec$outputs
  bad <- character(0)
  for (k in names(want)) {
    w <- want[[k]]
    g <- got[[k]]
    # A text scalar (a pure util's `warning`, '' when there is none) compares as text. It
    # used to reach cmp_scalar, which reads both sides as numbers: any text is NA there, and
    # NA equals NA, so every warning passed whatever the port said.
    if (is.character(w) && length(w) == 1) {
      gs <- if (is.null(g) || !length(g)) NA_character_ else as.character(g)
      if (length(gs) != 1 || is.na(gs) || !identical(gs, w)) {
        bad <- c(bad, sprintf("%s: %s vs %s", k, paste(gs, collapse = ","), w))
      }
      next
    }
    # A category output (Correlation's var_i / var_j) compares as text, a JSON null as NA.
    # Every non-null element must be text; a category column with a blank cell (a null) once
    # fell through to the numeric branch below, where every label is NA and so equal.
    is_txt <- function(e) is.null(e) || is.character(e)
    if (is.list(w) && length(w) && all(vapply(w, is_txt, logical(1))) &&
        any(vapply(w, is.character, logical(1)))) {
      # Blank text and null are one missing value, as in test_parity.py (`_missing_cell`).
      txt <- function(e) if (is.null(e) || !length(e) || is.na(e) || !nzchar(trimws(e)))
        NA_character_ else as.character(e)
      wv <- vapply(w, txt, character(1), USE.NAMES = FALSE)
      gl <- if (is.list(g)) g else as.list(g)
      gv <- vapply(gl, txt, character(1), USE.NAMES = FALSE)
      if (!identical(wv, gv)) {
        bad <- c(bad, sprintf("%s: %s vs %s", k, paste(gv, collapse = ","),
                              paste(wv, collapse = ",")))
      }
      next
    }
    # A time output (epoch ms, listed by the emitter in `timeOutputs`) compares exactly: a
    # relative 1e-9 of 1.7e12 ms is 1.7 s, so a port that shifted every instant passed.
    is_time <- k %in% unlist(rec$timeOutputs)
    k_tol <- if (is_time) 0 else tol
    if (is_time) ATOL <<- 0
    if (is.list(w) || length(as_num_vec(w)) > 1) {
      wv <- as_num_vec(w); gv <- as_num_vec(g)
      if (length(gv) != length(wv)) {
        bad <- c(bad, sprintf("%s: length %d, expected %d", k, length(gv), length(wv)))
        next
      }
      for (i in seq_along(wv)) {
        if (!cmp_scalar(gv[i], wv[i], k_tol)) {
          bad <- c(bad, sprintf("%s[%d]: %s vs %s", k, i, format(gv[i], digits = 15),
                                format(wv[i], digits = 15)))
          break
        }
      }
    } else if (!cmp_scalar(g, w, k_tol)) {
      bad <- c(bad, sprintf("%s: %s vs %s", k, format(g), format(w)))
    }
    if (is_time) ATOL <<- if (!is.null(fx$absTolerance)) fx$absTolerance
                         else if (tol == 0) 0 else ATOL_DEFAULT
  }

  if (length(bad)) {
    n_fail <- n_fail + 1
    results[[length(results) + 1]] <- list(id = fx$id, ok = FALSE,
      msg = paste(bad, collapse = "; "))
  } else {
    n_pass <- n_pass + 1
    results[[length(results) + 1]] <- list(id = fx$id, ok = TRUE, msg = "")
  }
}

# `knownDivergence.r`: a reproduced R port bug, recorded rather than fixed here. Its failure is
# reported as KNOWN, not counted; a pass FAILS the run, so the entry goes once the port is fixed.
n_known <- 0
known_of <- setNames(lapply(fixtures, function(f) f$knownDivergence$r),
                     vapply(fixtures, function(f) f$id, character(1)))
for (i in seq_along(results)) {
  r <- results[[i]]
  why <- known_of[[r$id]]
  if (is.null(why)) next
  if (r$ok) {
    results[[i]] <- list(id = r$id, ok = FALSE,
                         msg = "passes now; remove its knownDivergence.r from fixtures.json")
    n_pass <- n_pass - 1; n_fail <- n_fail + 1
  } else {
    results[[i]]$known <- why
    n_fail <- n_fail - 1; n_known <- n_known + 1
  }
}
for (r in results) {
  if (!is.null(r$known)) cat(sprintf("KNOWN %s\n        %s\n        (%s)\n", r$id, r$known, r$msg))
  else if (r$ok) cat(sprintf("PASS  %s\n", r$id))
  else cat(sprintf("FAIL  %s\n        %s\n", r$id, r$msg))
}
cat(sprintf("\n%d passed, %d failed, %d known port divergences, %d not claimed by the R port\n",
            n_pass, n_fail, n_known, n_skip))
quit(status = if (n_fail > 0) 1 else 0)
