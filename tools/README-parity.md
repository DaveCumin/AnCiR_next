# JS ↔ Python ↔ R parity harness

Cross-checks the AnCiR **JavaScript engine** against the **Python port**
(`ancir_runtime.py`) and the **R port** (`ancir_runtime.R`): the same analysis, run on the
same input in every language, must produce the same numbers. This guards against the "two sources of truth"
drift risk — if someone changes a JS analysis without matching the Python port
(or vice versa), a fixture starts failing.

Scope: **per-module** parity (one table/column process at a time). Session-level
parity through `ancir_to_python.py` is a separate, not-yet-built layer (see
_Limitations_ below).

## Pieces

| File                                        | Role                                                                                                                   |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `tools/parity/fixtures.json`                | Language-neutral cases: process + args + input data + which outputs to compare. The single source both sides read.     |
| `src/lib/_parity/emitParity.svelte.test.js` | JS side. Runs each fixture through the real JS engine, writes `tools/parity/js_results.json`. Gated by `GEN_PARITY=1`. |
| `tools/test_parity.py`                      | Python side. Runs each fixture through `ancir_runtime.py` and asserts it matches `js_results.json` within `tolerance`. |
| `tools/parity/js_results.json`              | Generated JS **inputs and outputs** (git-ignored; regenerate with the emitter).                                        |
| `tools/test_parity.R`                       | R side. Runs each fixture tagged with an `rFunc` through `ancir_runtime.R` and asserts it matches `js_results.json`.   |

Run all three legs with `npm run parity` (or `parity:emit` / `parity:py` / `parity:r`
individually).

### Why an R leg was cheap to add

`js_results.json` records each fixture's **inputs** as well as its outputs, so every language
consumes the exact seeded inputs the JS emitter used rather than regenerating them. R
therefore needs no port of mulberry32 or the rhythm generator, and the three languages cannot
silently disagree about their _inputs_ instead of their maths.

A fixture opts into the R leg by gaining an `rFunc` key beside its `pyFunc`. Untagged
fixtures are reported as "not claimed by the R port" rather than passing silently.

### The `timeColumn` fixture kind

Builds one time column and reads back its parsed epoch-ms (`data`) and
`hoursSinceStart`, with no analysis in between.

It exists because the time path was the least-verified part of both ports and the most
likely to be quietly wrong: a wrong timezone or unit shifts every downstream result
without ever throwing. Every other fixture generates plain numeric `t` (0, 1, 2, …), so
`type: 'time'` — ISO parsing, epoch-ms storage, hours-since-start, AWD `{start, step,
length}` — was exercised by nothing, in any language.

It is also the one place the three languages did not share an approach. JS parses
strictly against the session's stored dayjs `timeFormat`; both ports ignored it and
guessed. That is fine for unambiguous ISO-8601 and wrong for anything else — the app's
own guesser returns BOTH candidates for an ambiguous day/month pair and asks the user to
choose, so a session can legitimately carry `DD/MM/YYYY`, and a port that re-guesses
disagrees with the app **by two months**, silently, on data the user already
disambiguated. Both ports now translate the stored format
(`strptime_from_dayjs` / `.strptime_from_dayjs`) and fall back to auto-detection only
when there is no format, which is the epoch-ms and legacy-session case.

Two bugs this kind found immediately:

- **R aborted on any gap.** An empty string (a blank cell in a CSV — the normal shape of
  an actigraphy gap) makes `as.POSIXct` _error_ rather than return NA, and an error is
  not a warning, so `suppressWarnings` did not catch it and the whole generated script
  died. Plain `NA` was fine; it was specifically `""`.
- **Both ports ignored the stored format**, as above.

A later pair of fixtures (`time-unpadded-tokens-padded-values`,
`time-unpadded-day-month-padded-values`) pins the opposite failure, this time in JS. Older
sessions store formats such as `YYYY-MM-DD H:mm:s`, and dayjs's strict mode rejected a
zero-padded `09` under `H` (it formats the parsed date back and compares strings), so
every row from 00:00 to 09:59 came back empty. `strptime` (`%H`, `%d`, ...) always read
one or two digits, so the ports were right and JS was wrong. `parseTimeStrict` in
`TimeUtils.js` now lets the single-width tokens `H h m s D M` take a padded or unpadded
value while still rejecting out-of-range values.

The reverse (`time-double-width-strict`) pins the other half of the rule. A double-width
token (`HH mm ss DD MM hh`) needs exactly two digits in JS, so `9:30:00` under `HH:mm:ss` is
blank there, but `strptime` would read it. Both ports therefore gate each value on the
format's digit widths before parsing (`dayjs_width_pattern` / `.dayjs_width_pattern`), and a
value that fails the gate is a gap, as in JS.

### The `clockZone` fixture kind (per-column time zones, 2026-10-22)

Pins phase 4 of the per-column time-zone plan
(`ClaudeNotes/AnCiR/2026-10-20-per-column-timezone-plan.md`, sections 3.9 to 3.11, 5c, 5d and
7). Since phase 3 a zone-less text column with a zone other than `'utc'` stores the INSTANTS
its wall clock names in that zone, with the app's own rules for the hours a daylight-saving
change repeats or skips. Both ports resolve the column with a line-for-line port of
`utils/time/zones.js` (`resolve_wall_clocks`, `wall_clock_to_instant`), NOT with pandas
`tz_localize` or R `as.POSIXct(tz =)`: neither reads a repeated hour by the order of the values
(runs keyed by the two offsets and the repeated window, exactly one step back = in order) or
moves a skipped hour forward by the gap. Offsets come from `zoneinfo` (Python) and
`as.POSIXlt(..)$gmtoff` (R), looked up per 15-minute UTC bucket as the app's Intl reading is.

One fixture is one time column (`column`: a zone, a format, and text the emitter WRITES from
`write`: instants `stepMin` apart, each formatted as the wall clock of `writeZone`, then
optionally sorted, shuffled or blanked; or `values`, or `awd`) plus, for Join Data's notes and a
two-series actogram, an optional B column (`columnB`), a legacy zone (`legacyZone`, a session
saved before per-column zones) and "Show times in" (`showTimesIn`). The emitter builds real
Columns and records what every clock-time consumer reads:

| Output                                                                         | JS source                                                                                                                                                                                                                                                                                                                                                                                 | Python                                                                                                                                                                                        | R                                                          |
| ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `data`, `hoursSinceStart`, `counts` (repeated, secondPass, unordered, skipped) | `Column.getData`, `wallClockCountsOf`                                                                                                                                                                                                                                                                                                                                                     | `Column.get_data`, `wall_clock_counts`                                                                                                                                                        | `col_data` (counts in `attr(, "wall_clock_counts")`)       |
| `clock`, `refClock`, `binClock`, `binX`                                        | `columnClock` of the column, a referencing column and a real Bin Data output                                                                                                                                                                                                                                                                                                              | `column_clock` (outputs inherit through `zone_inputs`, recorded by `run_table_process`)                                                                                                       | `column_clock`                                             |
| `changes`                                                                      | `clockDstChanges` (`zoneTransitions`)                                                                                                                                                                                                                                                                                                                                                     | `clock_dst_changes`                                                                                                                                                                           | `clock_dst_changes`                                        |
| `phase`, `phaseWindow`                                                         | `resolveNodePhaseReference` (first sample's offset, DST warning), `windowClockOffsets`                                                                                                                                                                                                                                                                                                    | `node_phase_reference`, `window_clock_offsets`                                                                                                                                                | same names                                                 |
| `binNotes`                                                                     | `binDstNote` (daily and hourly bins)                                                                                                                                                                                                                                                                                                                                                      | `bin_dst_note`                                                                                                                                                                                | `bin_dst_note`                                             |
| `circularHours`                                                                | `columnToPhaseHours` in the Circular phase plot's clock zone (legacy: UTC)                                                                                                                                                                                                                                                                                                                | `column_to_phase_hours`                                                                                                                                                                       | `column_to_phase_hours`                                    |
| `join`, `joinShifted`                                                          | `joinZoneNotes` (shift 0 and 13 h)                                                                                                                                                                                                                                                                                                                                                        | `join_zone_notes`                                                                                                                                                                             | `join_zone_notes`                                          |
| `actogram`                                                                     | a real Actogram: `clockZone`, `clockZonesDiffer`, `startTime`, `dstNote`, row labels                                                                                                                                                                                                                                                                                                      | `actogram_dst_info`, `actogram_row_label_text`                                                                                                                                                | `actogram_start_time`, `actogram_dst_note`, `.zone_format` |
| `plots` (Python only)                                                          | the Actogram's download rows, `encodingValues` hour of day and day of year, `colourBarTitle` (`UTC+05:30` for a fixed offset), `formatDateTime` labels as shown, the Scatterplot time axis's `zoneAlignedTicks` and their `formatTimeAxisTick` labels; the mixed-zone notes (`actogramZoneNote`, and a real Scatterplot's `axisZonesDiffer` and `axisZoneNote`, as the panels write them) | `actogram_download_data`, `encoding_values`, `colour_bar_title`, `dayjs_format` in `shown_zone`, `zone_aligned_ticks`, `time_tick_label`, `actogram_dst_info` `zoneNote`, `scatter_zone_note` | (the R port draws no plots)                                |

The cases: no zone (today's values exactly); Pacific/Auckland across the end of NZDT in
order (half-hourly and hourly), with blanks inside the repeated hour, sorted, shuffled, a
standard-time logger (one pass, read as daylight time), across the start of NZDT (a following
logger, and a standard-time logger whose values fall in the gap and move forward), and a year
of hourly data with two autumn runs a year apart; Europe/London both ways; America/New_York
both ways (negative offsets); Asia/Kolkata (+05:30), Asia/Kathmandu (+05:45), Pacific/Chatham
(+13:45 / +12:45), Australia/Lord_Howe both ways (the 30-minute change: hourly bins get a
note); fixed offsets +05:30 and -04:00; text that carries its own offsets with a zone (no
re-parse); epoch ms with a zone; AWD with a zone (the header's start resolved); a legacy
session (every clock reading in its one zone, the circular plot in UTC); an unknown zone (read
as `'utc'`, never an error); Join Data A in Auckland against B in London, as a two-series
actogram whose zones differ; and "Show times in" Europe/London (labels change, clock readings
do not). Three more pin the mixed-zone plot notes (zoneNotes.js `actogramMixedZonesNote`,
`axisMixedZonesNote`; plan decision 7: the first series' zone, with a note):
`tz-mixed-zones-show-times-in` (A Auckland, B London, "Show times in" America/New_York: the
actogram's note names Auckland, the axis note names New York, the zone the axis shows),
`tz-mixed-zones-fixed-vs-as-written` (+05:30 against a zone-less column: `UTC+05:30 (fixed)`)
and `tz-mixed-zones-same-zone` (two Auckland columns, one with offsets: no note). With
`columnB`, B is a second series of both plots.

Strings the JS records as `null` (no warning, no note) are recorded as `''`, so a port that
says something where the app says nothing fails in R as well as Python (R's `deep_diff`
compares a `null` numerically, which any string passes).

**Each fixture is emitted as on a machine in `hostZone`** (`process.env.TZ`, default `'UTC'`,
restored after; `PARITY_KEEP_TZ=1` keeps the machine's own zone, which must give the same
results). Until plan 5f the app's results depended on where it ran: dayjs computed zoned times
through the MACHINE's local clock (`dayjs.utc(ms).utcOffset(fixed)` read an hour off inside the
machine's own daylight-saving change, and dayjs-tz `startOf('day')` on a DST day of the TARGET
zone kept the later offset on a machine elsewhere). Every clock reading now goes through
`zones.js` `wallClockDayjs` / `zoneStartOfDay` (offsets from Intl with an explicit zone, never
the local clock), and three fixtures pin the cases that used to differ:
`tz-nz-dst-day-actogram-start` (`hostZone` America/New_York: the actogram starts at 00:00 NZDT
on 7 Apr 2024, not 01:00), `tz-fixed-plus-1200-host-nz-spring` (`hostZone` Pacific/Auckland: a
+12:00 column reads 02:00 at 29 Sep 2024 02:00, not 01:00) and `tz-utc-designator-with-zone`
(text ending in a literal `[Z]` is UTC instants, so a zone on it names the clock and does not
move them). The ports compute all three the same way on any machine.

Every `clockZone` fixture also records `countWarnings` (utils/time/dstCountWarnings.js, which
core/columnWarnings.js re-exports: the skipped and out-of-order repeated hour warnings, singular
for a count of 1), ported as
`dst_count_warnings`. The ports PRINT what the app shows on a node or column as console
warnings (`WARNING: <node>: <text>` on stderr in Python, `warning("<node>: <text>")` in R, as
the Sequence Column limit is): the clock-phase DST warning (Cosinor, Fit waveform model,
Nonparametric RA, Average Profile, Moving Analysis), Bin Data's DST note, Join Data's zone
summary and warning, a zoned column's DST count warnings (once per column each time the
session is loaded, as the app warns: Python a flag on the Column object, R an environment that
every `new_column()` carries, so building the columns again warns again) and, in Python, the
plot notes: the actogram's mixed-zone and DST notes (`plot_actogram`) and the Scatterplot's
x-axis mixed-zone note (`plot_scatterplot`, printed on the first of the up to four drawing
passes `render_plot_figure` makes while the padding settles). The R port draws no plots, so it
prints no plot note. `tools/test_zone_warnings.py`, `tools/test_zone_warnings.R`
(`Rscript tools/test_zone_warnings.R`, run by `parity:r`: one load warns once per column, a second load in the
same R process warns again) and the parity-zoned-time block of
`src/lib/utils/exportScriptExecution.test.js` (both exported scripts) check they are printed.

**Session parity** gained a parity-only session, `tools/parity/sessions/parity-zoned-time.json`
(read by both session emitters alongside the demos): Auckland zone-less text across 7 Apr 2024
with a clock-phase Cosinor (one offset, 14.57 h) and a clock-phase MovingAnalysis (per-window
offsets, about 14.0 h in every window), Bin Data, Join Data against zone-less UTC weather
text, and an AWD column in Europe/London across 31 Mar 2024 with a clock-phase Cosinor. It is
hand-built (no demo carries a `timeZone`), so a demo regeneration does not touch it.

### The `actogramMarkers` fixture kind

Pins the actogram MARKER RULES (plan `docs/plans/2026-09-30-actogram-marker-rules-and-outputs.md`,
Phase B2): the five output ports a rule gives each series (`r<id>_tau`, `_phi`, `_r2`,
`_rmse`, `_n`), recomputed by `actogram_plot_rule_outputs` in both ports.

One fixture is one actogram: its series (seeded synthetic rest/activity data from a
`generate.series` list, or a shipped demo named by `source: {session, plotId}`), its
`periodHrs`, the display `zone` its rows snap to, its `markerRules` (the `MarkerRule.toJSON`
shape) and, per series, `ruleData`, `detachedRules` and own `phaseMarkers`. The emitter builds
it through `Plot.fromJSON` over real Columns, so the rule instances, the row folding at the
plot's `startTime` and the rule's cfg adapter are the app's own, and records the plain arrays
(`inputs.series[i] = {xType, x, y}`, x in epoch ms for a time column) plus, per series and per
rule, the five outputs AND every intermediate: the per-row detections and absolute times, the
day-selection mask, the outside-range flags, the unwrapped fit points and their counts, the
regression, the reference day, the re-encoded fixed slope/intercept, the phase and the
harmonic candidates. Both legs compare that whole tree (`_deep_diff` / `deep_diff`), so a
failure names the first intermediate that moved, not only the output it eventually changed.

Why one kind rather than a `pureUtil` fixture per function: the outputs are a CHAIN (fold,
detect, select, unwrap, fit, phase, harmonic check) whose joins come from the plot, not from
any one function (startTime and Ndays are computed over ALL series; a rule's fixed tau/theta
are re-encoded through the reference day). Per-function fixtures would pin each link and
leave the joins unchecked; recording the intermediates of the real chain pins both.

The ported functions, same names in both runtimes: `find_centile_value`,
`find_best_match_index`, `match_template_markers`, `marker_absolute_times`, `unwrap_onsets`,
`wrap_phase_to_row` (onsetUnwrap.js); `fit_day_range`, `is_day_selected`, `selection_mask`,
`is_outside_fit_range` (markerSelection.js); `fit_line` (lineFit.js); `harmonic_check`
(harmonicCheck.js, over each runtime's existing Lomb-Scargle); `kahan_linear_regression`
(wrangleData.js linearRegression, with its Kahan sums); `rule_output_values`
(plotMetricDefs.js); and the class-side pieces `actogram_start_time`,
`actogram_hours_since_start`, `actogram_bin_size`, `actogram_series_frame` (dataByDays),
`actogram_ndays`, `marker_rule_from_json`, `marker_block_from_json`, `marker_rule_cfg`
(ruleCfg), `marker_block_compute` (the PhaseMarkerClass deriveds) and
`actogram_marker_rule_outputs` (one rule on one series). `periodogramPeak` and
`assessOnsetFit` are NOT ported: they feed the UI's warnings only, never an output.

Cases (11): onset; offset on a number axis with 23.5 h rows; two series whose onsets drift
across the row boundary in opposite directions, the second starting a day later (the shared
startTime); a gap that empties one row plus a spike; the four lock combinations (fixed theta at
reference day 3, both fixed from day 2); a day range with one unticked day inside it; a
detached series with its own block (`fromRule`, `fitWithinRange`, centile 0 read as 50) and a
detached series with no block (all NaN); the rest-activity demo with fixed 12.3 h (2 tau wins),
47 h (tau/2 wins, 2 tau filtered out) and 24 h lines; the split-rhythm demo (tau 24.823 and
23.379 h against true 24.8 and 23.4 h); line-only rules (two points in one row, a single point
giving NaN with n = 1, no harmonic candidate inside a 2-day record giving NaN tau with a finite
phi, an empty rule giving NaN with n = 0); and the America/New_York display zone.

Tolerance 1e-9 (relative), the value the other pure-kernel fixtures use. Measured: every
detection, time, mask, count, fit, phase and output agrees BIT FOR BIT in both ports; the only
difference anywhere is the Lomb-Scargle power of a harmonic candidate (worst 9.8e-15 Python,
9.3e-15 R), because the JS sums are compensated and the ports' `_lomb_scargle` /
`lomb_scargle` are not. The pick is unaffected on every case.

Proof that the kind bites (each deliberately broken in the port, the leg run, then restored;
the same six in both languages, with the same first difference reported):

| Broken                                                                      | First failure                                                                                       |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `fit_line`: fixed-theta branch intercept sign flipped                       | `actogram-rule-locks` at `series[0].rules.r3.regression.intercept`: 166.19 vs 17.81                 |
| `harmonic_check`: candidate filter dropped                                  | `actogram-rule-harmonic-rest-activity` at `r3.harmonic.candidates`: length 3 vs 2 (and `line-only`) |
| `unwrap_onsets`: same-onset merge `n <= 0` weakened to `n < 0`              | 9 fixtures, e.g. `actogram-rule-split-rhythm` at `r1.unwrap.xs`: length 26 vs 19                    |
| `is_day_selected`: the range no longer scopes the fit                       | `locks`, `day-range`, `detached` at `selectedMask[0]`: true vs false                                |
| `marker_rule_cfg`: identity intercept = theta - (tau - P) \* refDay dropped | `locks` at `r4.fitIntercept`: 21 vs 19.8 (and `harmonic-rest-activity`, `line-only`)                |
| `actogram_start_time`: zone midnight taken in UTC                           | `actogram-rule-zone` at `startTime`: 1709424000000 vs 1709442000000                                 |

Exported scripts: the generated Python and R scripts embed the whole runtime, so these
functions ship in them, but the scripts do not compute plot metric outputs for ANY plot type
(`render_plots` draws; the saved metric columns reach `columns.csv` as rawData snapshots). The
actogram's rule columns follow the same precedent; no new export mechanism was added.

### Actogram plot data (`plotCompute`, jsFn `actogramDownloadData`)

Pins the actogram's "Show/Save data" rows (`Actogramclass.getDownloadData`), which
`ancir_to_python.py` scripts write as `<plot>_data.csv` through `export_plot_data`. The
emitter builds the actogram as the `actogramMarkers` kind does (Plot.fromJSON over real
Columns, in the fixture's display `zone`) and records the rows; the Python leg rebuilds
Columns from the recorded arrays and calls the export builder itself,
`actogram_download_data(plot, columns, zone=...)`, compared with `_deep_diff`.

The export used to fold each series on its OWN first day, always in UTC, while the app folds
every series at ONE startTime (the earliest valid sample over all series, at midnight in the
display zone). Nothing caught it because the only check was `test_plot_data_export.py`, which
asserts shape and invariants on a single-series demo with a number x axis. The builder now goes
through `actogram_start_time`, `actogram_series_frame` and `actogram_bins_by_period`, so the
runtime has one folding implementation. Cases (4): two series starting on different days
(leading gap, different steps); America/New_York across the 10 March DST change; a UTC series
starting 06:20 on a 0.3 h step, so every row's edge bars are split; a number axis with 23.5 h
rows. The first two failed on the old code (`rows[388][1]: 1 vs 2`, `rows[0][2]:
3.67 vs 22.67`); the last two passed on it and guard the paths that were already right.

Python only: neither the R runtime nor the exported R scripts write plot data for any plot
type, and the in-app Python export (`pythonExport.js`) draws plots but does not call
`export_plot_data`.

Binned x columns (4 more cases, plus `actogram-rule-bin-origin` for the marker kind and two
`tp-binneddata-*` table-process cases, all in both ports where the port computes them). With
`binned` (BinnedData args) the emitter runs a real BinnedData node and plots its outputs, and
the Python leg runs `tp_binneddata` itself, so the bars come from the metadata each port's
node writes. The app's rules (since 2026-12-13 a bin's value is its CENTRE for every x type,
`core/binColumn.js`): on a time input BinnedData's x output is a time column of epoch ms
holding the bin centres (origin + (start + binSize / 2) hours) with `binWidth` = binSize,
`binAnchor` = "centre" and `originTime_ms` = the input's earliest sample (it held the bin
STARTS, with no marker, before); otherwise a `bin` column that stores the starts and whose
getData is the centres. The actogram draws a column's bars `binWidth` wide when it has one,
from the bin's start (half a width before the value of a time column marked `binAnchor`), so
the bars did not move, and folds a `bin` column at
`-rawBinStart0 + (startTime - (originTime_ms ?? startTime)) / 3.6e6`. Both ports' BinnedData
wrote bin-centre HOURS into a column of the input's type (so a time input read back as
milliseconds after 1970), read `aggFunc` instead of the saved `aggFunction`, and always
stepped by `stepSize` (saved with a 0.25 default) where the app steps by binSize unless
`diffStep`; the Python Column gave every column `bin_width` 1.0 and had no `originTime_ms`;
and both ports' `actogram_series_frame` folded a `bin` column at `-min(centres)`. The frame now
takes `raw_bin_start0` and `origin_time_ms`, and the `tableProcess` legs compare what an output
column READS (getData), not what it stores.

| Broken (Python)                                   | First failure                                                    |
| ------------------------------------------------- | ---------------------------------------------------------------- |
| the whole binned fix reverted                     | 7 fixtures (R: the 3 it claims), e.g. `tp-binneddata-time-input` |
| `originTime_ms` ignored in the bin offset         | `actogram-data-bin-origin` at `rows[576][2]`: 0.0 vs 7.5         |
| bar width from the scanned step, not `binWidth`   | `actogram-data-bin-origin` at `rows`: length 864 vs 870          |
| bin offset from `min(centres)`, not the raw start | `binned-number`, `bin-origin`, `rule-bin-origin`                 |

### Correlogram plot data (`plotCompute`, jsFn `correlogramDownloadData`)

Pins the correlogram's "Show/Save data" rows (`Correlogramclass.getDownloadData`, the
series' `acfData`), which `ancir_to_python.py` scripts write as `<plot>_data.csv`. The emitter
builds a real Correlogram over real Columns (optionally over a real BinnedData node's
outputs, `binned`), records the rows, and the Python leg rebuilds the columns and calls
`correlogram_download_data`, compared with `_deep_diff`. The PNG renderer
(`plot_correlogram`) now goes through the same `correlogram_series_acf`, so a plot's CSV and
its picture agree.

Why the existing `plot-correlogram-rhythm-noisy` passed while the export was wrong: it calls
the pure `computeAutocorrelation` directly on an hourly grid from 0 with no bin size, so none
of the plot's own inputs were exercised. The app's plot (a) takes the lag step from the x
column's `binWidth` when it has one, else the MEAN spacing `(last - first) / (n - 1)`,
(b) feeds `hoursSinceStart` for every column type, and (c) keeps `maxLag` / `minLag` on each
SERIES. The export ignored `binWidth`, let the compute estimate the step from the median
spacing, read raw x for non-time columns (harmless: the autocorrelation is shift-invariant)
and read plot-level `corrMaxLag` / `corrMinLag` keys the app never writes. Separately, the
compute's own step estimate (used when no bin size is passed, as RhythmicityAnalysis and
MovingAnalysis do) is the UPPER median of the spacings in the app, where Python used
`np.median` over the positive spacings and R used `median`; both ports now match
(`plot-correlogram-upper-median`, both ports). Cases: a BinnedData output on a time input
with a 1 h binWidth on a 0.5 h step; an imported bin column (binWidth 0.75 on a 0.5 h step); a
number x from 5 h stepping 1, 1, 1.05 h; an alternating 0.25 / 0.75 h time x with per-series
maxLag 30 and minLag 2, plotted with a regular series.

| Broken (Python)                    | First failure                                                    |
| ---------------------------------- | ---------------------------------------------------------------- |
| the whole fix reverted             | all 5 fixtures, e.g. `binned-time` at `rows`: length 144 vs 72   |
| the column's binWidth ignored      | `binned-time`, `bin-column`                                      |
| mean spacing instead of the median | `gap` (SPEC-10), `number-offset`, `irregular`                    |
| per-series maxLag / minLag ignored | `irregular` at `rows` (row count)                                |
| `np.median` in the compute         | `plot-correlogram-upper-median` at `lags`: length 4 vs 3 (R too) |

Python only for the rows: neither the R runtime nor the exported R scripts write plot data
for any plot type (the R export's only CSV is the session's input data).

With no binWidth the lag step is the MEDIAN interval of the valid times (SPEC-10), as the
Rhythmicity node's correlogram uses; the mean spacing the plot used before was stretched by a
recording gap (24.456 h against 24.000 h). `correlogram-data-gap` pins it (hourly data with 12
rows dropped).

A missing FIRST or LAST x: the app's old mean spacing read it as 0 (JS `null` arithmetic),
which gave a wrong step or a blank plot. The median skips missing rows by construction.
`correlogram-data-missing-ends` pins it (a number x missing its last time, a time x missing its
first). It also caught a Python-only bug: `Column.get_data` judged "already epoch ms" on
`data[0]`, so a time column whose FIRST value is missing went through `pd.to_datetime`, which
reads integers as nanoseconds, and every time shrank a millionfold (lag 0 came out 0, not 1).
It now judges on the first present value.

| Broken                                | First failure                                            |
| ------------------------------------- | -------------------------------------------------------- |
| the app's old `(t[n-1] - t[0])/(n-1)` | `missing-ends` at `rows`: length 192 vs 120 (Python leg) |
| Python judges epoch ms on `data[0]`   | `missing-ends` at `rows[72][2]` (lag 0): 0.0 vs 1        |

### Plot overlays in the Python PNGs (v82.4)

Reference lines and shaded bands (the app's overlays, `components/plotbits/Overlay.svelte`)
are drawn by `_draw_overlays` in `ancir_runtime.py` on every plot the runtime renders:
scatterplot (every form, including legacy `nightBands`, which used to be dropped silently),
periodogram (lines V/H, bands V/H/ribbon), correlogram and FFT (lines and bands V/H) and
boxplot (horizontal only). Histogram, Q-Q plot, Mean +/- SEM and CWT carry overlays in the
app but have no Python renderer at all; the R runtime renders no plots.

`_overlay_geometry` is a port of `OverlayClass.geometry`: a line's `at` collapsed to uniques
and cut at 50, paired channels cut as raw lists and deduped per pair, a ribbon only when x,
lower and upper have equal lengths, repeating bands with NightBand's maths (anchored at the
data minimum, continued back to the axis, hours scaled to ms on a time axis), an hours column
wired to an x channel on a time axis counted from its origin (`overlayXValueFor`), and FFT
vertical positions stored as periods and drawn at 1/p in frequency mode
(`overlayXTransform`). A form a host does not allow is coerced to its first form. Bands sit
under the series, lines over them; only the axes in a host's `domain` widen (never a
periodogram's period range or a correlogram's lag range); labelled overlays join the legend.

This is not a `fixtures.json` kind: nothing numeric is exported (decision Q5: no overlay
columns in the calculating plots' CSVs, so `PLOT_DATA_BUILDERS` is unchanged). It is pinned by
`tools/test_plot_overlays.py` (geometry rules, host capabilities against the generated MCP
schema and the hosts' source, artists and positions per plot type, a merged session through
`render_plots`) and by `src/lib/utils/exportOverlays.test.js` (the export embeds the
overlays; the exported Python script renders every plot without error; the R export of the
same session runs).

Fixed on the way, because the overlays must land on the app's axes: a number x series with a
time origin on a time scatterplot now counts hours from it (it was plotted as raw hours
beside dates); manual x limits on a time scatterplot are converted from epoch ms; the
correlogram reads its saved `laglimsIN` (it read `xlimsIN`, which the app never writes); the
FFT's `logScale` is the magnitude axis (it was applied to x); a right-axis series reaches the
scatterplot legend.

### Legacy Enright bin sizes (`sessionMigration`, v81.0)

Before v81 the Periodogram plot hid its Bin Size control for Enright, so a saved Enright series
sat at a 0.25 h nobody chose. On load, a pre-v81 session's Enright series at 0.25 h (or with no
bin size), carrying no `binSizeAuto` field, is set to follow its x (the median sampling
interval), in the app (`core/enrightBinMigration.js`, run by importJson) and in the Python port
(`migrate_legacy_enright_bins`, which `ancir_to_python.py` scripts apply to `PLOTS`; a series
with `binSizeAuto` computes at `median_sampling_interval` of its whole x). The two
`session-migration-*` fixtures give each series a 24 h cosine at its `xStep`; JS migrates,
builds the plot with Plot.fromJSON and calls `followSamplingInterval` as the plot's effect does,
and both legs record per series `binSizeAuto`, the bin size computed with and the peak period.
Breaking any clause of the rule in the port (version bound, method, the `binSizeAuto` field,
the 0.25-or-absent test) or the median fails `session-migration-legacy-enright-bins`. R exports
no plots, so it does not claim them.

### Autocorrelation lag slots on uneven data (all three languages)

`computeAutocorrelation`'s time-pair path (uneven spacing; also what gapped, evenly spaced
data takes once its missing rows are dropped) is the slotted estimator: each product of two
mean-removed samples goes to the lag slot its separation falls in (Edelson and Krolik 1988;
the rectangular kernel of Rehfeld et al. 2011, Nonlin. Processes Geophys. 18:389, Eqs. 10-11).
All three languages used the window `|d - k dt| <= dt / 2` and left out each sample's pairing
with itself, so lag 0 was the correlation of the near-coincident pairs only (the upper-median
fixture read -0.142), and a pair exactly half a step off a lag was counted in two lags. Now,
in lockstep (`utils/correlogram.js`, `compute_autocorrelation` in both ports):

- lag 0 is exactly 1 on both paths (on the index-shift path `sum / (n * var)` was 1 up to
  rounding, 2 ulp off on two shipped MovingAnalysis windows);
- slots are half-open, lag k takes `(k - 1/2) dt <= d < (k + 1/2) dt`: a boundary pair counts
  once, in the upper lag;
- distinct pairs closer than half a step are not used at any lag.

On evenly spaced data every separation is a whole number of steps, so nothing else moves.
`src/lib/utils/correlogram.evenSpacing.svelte.test.js` replays, against a golden recorded
before the change, every call the app makes on the shipped sessions (the correlogram demo's
plot, every RhythmicityAnalysis and MovingAnalysis node re-run in correlogram mode), the
`util-autocorrelation-peak` and `plot-correlogram-rhythm-noisy` inputs, and three gapped even
series: byte-identical except lag 0 (the two 2-ulp windows, and the gapped series, whose lag 0
was 0).

Changed record: `plot-correlogram-upper-median` correlations `[-0.142, -0.140, -0.331]` ->
`[1, 0.0423, -0.0941]`. New: `plot-correlogram-boundary-pair` (separations exactly on the
slot boundaries, minLag 1) and `plot-correlogram-near-zero-pairs` (four near-coincident pairs).

| Broken (one language at a time) | First failure                                               |
| ------------------------------- | ----------------------------------------------------------- |
| JS keeps the old window         | the 3 fixtures in both ports (Python 3 failed, R 3 failed)  |
| Python keeps the old window     | `upper-median`, `boundary-pair`, `near-zero-pairs` (Python) |
| R keeps the old window          | `upper-median`, `boundary-pair`, `near-zero-pairs` (R)      |

### Autocorrelation lag window by time, not samples (all three languages)

The default maximum lag was `min(span / 2, n / 2 steps)`. The `n / 2` cap counts samples, not
hours: on 0.25 / 0.75 h alternating spacing (median step 0.25 h, so n / 2 steps is a quarter
of the span) three days stopped at 18.25 h and could not show a 24 h peak. The window is now
set by time (`utils/correlogram.js` rule 5, both ports): the default is
`floor((span / 2) / dt)` steps, with span = last valid time - first valid time, on both paths.
A user max lag wins over that default, up to `floor(span / dt)` (no pair is further apart),
and on the index-shift path below n shifts. On complete, evenly spaced data the span is
(n - 1) steps, so the default is `floor((n - 1) / 2)`, which the old `min` already gave there:
the even-spacing golden is unchanged except `hourly-gap` (rows missing, window 55 -> 59).

Changed records (the shared lags are identical; only the window grew):

- `plot-correlogram-empty-slots`: 6 days, 290 samples, 146 -> 289 lags (36.25 h -> 72 h);
- `correlogram-data-irregular`: series 0 saved maxLag 30 h but n / 2 steps stopped it at
  24 h; the user's 30 h now wins (rows 149 -> 173);
- `correlogram-data-gap`: 156 rows over 167 h, 78 -> 83 h;
- `correlogram-data-number-offset`: spacing 1, 1, 1.05 h (index-shift path), 236 rows over
  238.9 h, so half the span is 119 steps, one more than n / 2 (rows 119 -> 120).

New: `plot-correlogram-uneven-3day` and `util-autocorrelation-peak-uneven-3day` (three days of
a 24 h rhythm on 0.25 / 0.75 h spacing: 145 lags to 36 h, peak 24 h; it was 18.25 h at
r = 0.04 with the old window).

| Broken (one language at a time) | First failure                                                        |
| ------------------------------- | -------------------------------------------------------------------- |
| Python keeps the n / 2 cap      | the 4 changed records above and both new fixtures (6 failed)         |
| R keeps the n / 2 cap           | `empty-slots`, `uneven-3day`, `peak-uneven-3day` (R exports no plot) |

### A missing first or last x: SurrogateTest, NPCRA and the harmonic check

The same JS trap as the correlogram's step (`Number(null) === 0`, `null - x0 === -x0`) sat in
three more places that take a step or span from a series' ends. A seeded `rhythm` spec can now
null x rows with `missingX` (row indices, negative from the end), as the actogram series
generator already could.

- **SurrogateTest** coerced its times with `Number`, so a missing time went into the FFT behind
  the `observed` statistic at t = 0 (a missing LAST time gave the FFT a negative step, an empty
  spectrum and `observed` = 0), and the hours-to-samples block length read the end as 0 (a
  "24 h" block became 69 samples instead of 96 on a series from 100 h, or fell back to 24
  samples). The node now keeps the rows where x and y are both present, as both ports always
  did. At that release it took the step from the first and last present times (a `meanSpacing`
  helper, since removed once neither node used it). The ports do not build surrogates
  (the p-value stays a Monte Carlo boundary), so only `observed` is compared.
- **computeNPCRA** kept every row whose `Number(t)` is finite, so a missing time became a
  sample at hour 0 (epoch grid pulled back, its y averaged into the first epoch). It now drops
  it (`isInvalidValue`), which both ports already did.
- **harmonicCheck** took the record span as `xData[last] - xData[0]` over `hoursSinceStart`,
  which keeps a missing time as null: a missing LAST time made the span about 0, no candidate
  survived and tau went NaN. Both ports had copied that deliberately. All three now use the
  first and last PRESENT samples (`validEnds` in `utils/validPairs.js`).

| Broken                                 | First failure (Python; R the same fixtures)                                     |
| -------------------------------------- | ------------------------------------------------------------------------------- |
| SurrogateTest's old `Number` coercion  | `tp-surrogate-observed-missing-last-x` `observed`: 31.45 vs 0                   |
|                                        | `tp-surrogate-observed-missing-first-x` `observed`: 31.40 vs 31.50              |
| computeNPCRA reads a missing time as 0 | `tp-npcra-missing-x-ends` `npcray[0]`: 39.14 vs 31.80                           |
| the app's old span (JS)                | `actogram-rule-harmonic-missing-last-x` at `harmonic`: app None, port an object |
| the ports' old span (JS fixed)         | `actogram-rule-harmonic-missing-last-x` at `harmonic`: app an object, port None |

### BinnedData custom edges (`cuts`) and the aggregates

Neither port implemented BinnedData's `binMode: 'cuts'` (custom bin edges): both binned a cuts
session uniformly at its leftover `binSize`, so a 7-edge session came back as 49 bins. Both
ports now carry a line-by-line port of `wrangleData.js binData` in BOTH modes (`bin_data` /
`bin_data` with a `cuts` argument) and of the node's `binneddata(args)` checks. The rules they
pin, all from the app:

- the edges are the finite `cuts`, deduplicated and sorted at the node boundary; fewer than
  two distinct edges, or ANY time-typed x, makes the node invalid and it writes nothing;
- every bin is `[a, b)` except the last, which is `[a, b]`; values outside the edges are
  dropped; a value within 1e-10 BELOW an edge belongs to the next bin (the same tolerance the
  uniform bins use);
- the x output is a `bin` column that stores the bin STARTS with `binWidth` null and the
  edges in `cutsList` (`cuts_list` in the ports), and reads back each bin's CENTRE, the
  midpoint of its two edges (since 2026-12-13; it read back the starts before, and NaN after
  a session reload, because `binWidth` null was not restored);
- the aggregates are the app's: `stddev` is the SAMPLE deviation and NaN for fewer than two
  points (it was 0 until STAT-14), `count` counts pairs (0 when empty), `min`/`max` of an empty bin are null, `mean`
  and `median` of one are NaN. The ports had the POPULATION deviation and no `count` at all
  (it silently fell through to the mean), in uniform mode too.

Uniform bins now also step as the app does, `binStart + i * step` rather than by
accumulation, with the 1e-10 edge tolerance.

Missing values: a row whose x or y is missing (null, blank) is DROPPED, and a missing edge in
`cuts` is dropped too. The ports always did this; the app did not, because `binData` filtered
pairs with the global `isFinite`, and `isFinite(null)` is true, so a null y was averaged in as
0 (and became the bin `min`, reported as null) and a null x put its y in the bin at 0; a null
edge became an edge at 0. The app now uses the house rule (`validPairs` / `isInvalidValue`).
`tp-binneddata-missing-{uniform-mean,uniform-min,cuts-mean,cuts-count}` pin it in both ports
(x missing at two rows, y at two others; edges `[10,1,null,2.5,7]`). With the app fix reverted
all four fail in both ports; with only the edge fix reverted, the two cuts fixtures fail.

Fixtures (all in both ports): `tp-binneddata-cuts-{mean,median,min,max,stddev,count}` (one
irregular, unsorted number input; edges saved unsorted with a duplicate, uneven, one empty bin,
values on and 1e-11 below an edge, values outside both ends), `tp-binneddata-cuts-time-input`
and `tp-binneddata-cuts-one-edge` (refusals), `tp-binneddata-uniform-{stddev,count}`. The two
refusals set `recordValid`: the emitter then records the node's validity as `valid`, and both
legs compare the port's own validity to it (every other fixture's record is unchanged).

| Broken (Python)                       | First failure                                                       |
| ------------------------------------- | ------------------------------------------------------------------- |
| the whole cuts/aggregate fix reverted | the 10 new fixtures (R: the same 10), e.g. `binnedx` length 49 vs 6 |
| last bin `[a, b)` instead of `[a, b]` | 5 cuts fixtures, e.g. `cuts-count` at `binnedy[5]`: 2 vs 4          |
| no 1e-10 tolerance on the edges       | 6 cuts fixtures, e.g. `cuts-count` at `binnedy[0]`: 3 vs 2          |
| population stddev                     | `cuts-stddev` and `uniform-stddev`                                  |
| time x no longer refused              | `cuts-time-input`: valid True vs False                              |
| cuts column reads centres             | 6 cuts fixtures at `binnedx[0]`: 0.5 vs 0                           |

Not pinned, deliberately: the app's binData filters pairs with the GLOBAL `isFinite`, which
coerces, so a missing (null) x or y is binned as 0 rather than dropped (on the cuts fixture's
input a null y moved one bin's mean from 18.67 to 13.33 and made its min null). The ports drop
missing pairs, which is what that filter's own comment says it is for; see the item in the
parity report.

### Outputs the ports never wrote (2026-10-17)

Four node outputs were empty in every exported script, and nothing noticed, because a saved
session carries each output column's last data: a port that writes nothing leaves the snapshot
in place, so both the exported CSV and the whole-session check looked right. Blanking the
outputs before the port runs (now the default in `test_session_parity.py`) shows them at once:
14 of 88 sessions failed against the old runtimes, 0 now.

- **LongToWide** read `xIN` / `categoryColId` / `valueColId`; the node's args have always been
  `categoryIN` / `timeIN` / `valueIN` (git history of `LongToWide.svelte` back to its creation
  as `WideToLong` in 971f32a1), so both ports returned invalid and wrote nothing (R left the
  columns out of the CSV). Rewritten in both to the app's rules: a row whose time is missing is
  dropped (house rule; a category-typed time column uses `isMissingCategory`), categories in
  order of first appearance with missing labels left out, the union of the times sorted
  ascending, a repeated (category, time) keeps the LAST row (the ports averaged), a missing
  value stays a blank cell, NaN where a category has no row, `value_<String(category)>`.
  The app had two bugs of its own, fixed: a missing time became a row keyed null and sorted as
  0, and a whitespace-only label became a category. LongToWide left `HARNESS_BLIND`: its `func`
  writes every `value_<category>` key a fixture declares in `out`.
- **Fit residuals** `resid_<yId>` (Cosinor, RectangularWave, DoubleLogistic, FitFunction,
  TrendFit): the model evaluated at every input x in the fit's hour frame, observed minus
  fitted, full input length, NaN where y or x is missing or the prediction is not finite
  (`_fit_residuals` / `.fit_residuals`, beside `residualSupport.js`). As in the app, the node
  writes them only with its x output wired (FitFunction: inside its write block). Fixed-period
  Cosinor evaluates the full model, mesor included (v82.11).
- **RhythmicityAnalysis** `rhythmicityx` / `rhythmicityy_<yId>`: the app writes these AND the
  per-key `<yId>_<key>` columns whenever they are wired; the ports wrote one family or the
  other on `args.hideInputs`, a component prop the app never saves, so the primary pair was
  empty (9 shipped workflow demos). Both ports now write both.
- **GroupComparison** `statistic` / `pvalue` / `effectSize` (one value per y; the t / F / U / H
  statistic, its p, and the effect size that belongs with the test): never written by either
  port. The R Welch t-test also lacked Cohen's d.

Fixing the RhythmicityAnalysis pair exposed one more difference, at a single point of the
aliasing demo's periodogram: at a trial period equal to the sampling interval every sample
sits at one phase, so one Lomb-Scargle basis is zero up to rounding and the other is a
constant. The zero basis's term was (rounding)^2 / (rounding)^2 (JS drew a lone spike of 1.38
between neighbours of 0.034; Python read 0.23), and the constant basis's term is a rounding
residue of about 1e-31, which a log axis reads as the smallest value drawn (it broke
`test_plot_overlays.py` on the hourly periodogram demo, whose range starts at 1 h). All three
now leave out a term whose basis is constant over the samples (spread about its own mean,
sum c^2 - (sum c)^2 / n, at most `LS_DEGENERATE_BASIS` = 1e-12 times n), each term on its own
guard, so the power there is exactly 0. The ports used to drop BOTH terms when either
denominator was 0, which also dropped the Nyquist term (period twice the interval: the sine
basis vanishes but the cosine alternates +-1 and carries the signal).

WideToLong (app side): it wrote `core.rawData` itself, re-stamping every output on every run;
it now writes through `writeOutputColumn` (an unchanged re-run writes nothing). Its own
missing-cell check kept `'  '` and `'abc'` in a number column; it now uses `isInvalidValue`
(`isMissingCategory` for a category column, whose labels the numeric rule would drop). Output
creation is gated on the node being in the session (a free node has no parent) and deferred
out of the compute effect (`derived_inert`). Both ports mirror the rule; the R port also
returns invalid on a missing time column instead of indexing rows.

Fixtures (all in both ports): `tp-longtowide-{plain,repeated-times,missing,unsorted,time}`,
`tp-widetolong-{missing,time}`, `tp-cosinor-resid-{fixed-2h,free,time-x}`,
`tp-rectangularwave-resid`, `tp-doublelogistic-resid`,
`tp-fitfunction-resid-{cosinor,rectangular,doublelogistic}`,
`tp-trendfit-resid-{linear,polynomial}`, `tp-smoothed-resid`,
`tp-rhythmicity-primary-{periodogram,fft,correlogram}`,
`tp-groupcomparison-metrics-{ttest,anova}`, `tp-fitfunction-cosinor-free-period` (the free
optimiser path, closing that `PARAM_COVERAGE_GAPS` entry),
`pure-lombscargle-sampling-period` and `pure-lombscargle-nyquist`. The residual fixtures use `perInputOut: ['resid_']` and
compare the x output too, because the harness wires only compared keys and the app writes
residuals only with the x output wired.

| Broken                                                                    | First failure                                                      |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| L2W keeps the first row of a repeated time (Py, R)                        | `tp-longtowide-repeated-times` (R `value_A[2]`: 2 vs 9)            |
| L2W keeps missing-time rows (Py, R, JS)                                   | `tp-longtowide-missing` (R: time length 6 vs 5)                    |
| L2W union left unsorted (Py, R)                                           | `tp-longtowide-unsorted`, `tp-longtowide-time`                     |
| W2L old missing check (Py, R, JS)                                         | `tp-widetolong-missing`                                            |
| residual sign flipped (Py, R, JS)                                         | all 11 residual fixtures (R `resid[1]`: 0.633 vs -0.633)           |
| one node's residual write removed (each node, Py and R)                   | that node's residual fixtures only                                 |
| Cosinor residual on raw ms, not hours (Py)                                | `tp-cosinor-resid-time-x`                                          |
| fixed Cosinor residual without the mesor (Py; JS O: 0)                    | `tp-cosinor-resid-fixed-2h`, `tp-cosinor-resid-time-x`             |
| missing-x rows given a residual, x read as 0 (Py)                         | 9 residual fixtures with `missingX`                                |
| rhythmicity primary pair not written (Py, R)                              | 3 `primary` fixtures and the 3 `hideInputs` periodogram fixtures   |
| FFT primary x = frequency, not period (Py)                                | `tp-rhythmicity-primary-fft`                                       |
| GC metrics not written / effect-size order (Py, R)                        | both `tp-groupcomparison-metrics-*`                                |
| R Welch without Cohen's d                                                 | `tp-groupcomparison-metrics-ttest` (`effectSize[1]`: NaN vs -0.97) |
| FitFunction free period read as fixed (Py, R)                             | `tp-fitfunction-cosinor-free-period` (R period 24 vs 24.62)        |
| LS guard back to `> 0` (JS, Py, R, each alone)                            | `pure-lombscargle-sampling-period` (R power[11]: 0.48 vs 0)        |
| LS: both terms dropped when one basis is degenerate (Py, R; JS unit test) | `pure-lombscargle-nyquist` (R power[5]: 0 vs 22.26)                |
| LS: energy guard instead of the constant-basis guard (JS unit test; Py)   | `periodogram.degenerate.test.js`; `test_plot_overlays.py` log axis |

The missing-x mutation does not bite in R alone: R reads a missing x as NA, not 0, so the
prediction there is already NaN. Not a gap.

### `rTolerance`

A fixture may set `rTolerance` to loosen the comparison **for R alone**. Widening the shared
`tolerance` would quietly weaken the Python leg too. The one use so far is Shapiro-Wilk:
R's `shapiro.test` and the JS port both implement Royston AS R94 and agree on _W_ to 2.8e-11,
but the p-value's normalising transform differs by 5.4e-8 — a tail-approximation coefficient
difference, not a disagreement about the statistic.

### Runtime coverage guard

`src/lib/_parity/runtimeCoverage.test.js` runs in the normal vitest suite (no Python or R
toolchain needed) and checks each port against the JS analyses. It exists because
`tools/check_tp_coverage.py` had always exited non-zero on a missing Python implementation
but was wired into _nothing_ — no npm script, no test, no CI step — so nobody ran it and the
Python port silently fell eight analyses behind. Those eight are recorded in `PYTHON_GAPS`,
which may shrink but never grow.

## Running it

One-time Python env:

```bash
python3.12 -m venv tools/.venv
tools/.venv/bin/pip install -r tools/requirements.txt
```

Each run is two steps — regenerate the JS outputs, then compare in Python:

```bash
# 1. JS side -> tools/parity/js_results.json
GEN_PARITY=1 npx vitest run src/lib/_parity/emitParity.svelte.test.js

# 2. Python side: compare to the JS outputs
tools/.venv/bin/python -m pytest tools/test_parity.py -q
# (or: tools/.venv/bin/python tools/test_parity.py  for a plain PASS/FAIL list)
```

If `js_results.json` is missing, the Python test tells you to run step 1.

Non-finite numbers: JSON has neither NaN nor Infinity. The emitter writes NaN as `null` and
`+-Infinity` as the strings `"Infinity"` / `"-Infinity"`, which both legs decode on load, so an
infinite result (a one-sided odds-ratio interval's open end) is not mistaken for an undefined one.
Two infinities match only when they have the same sign.

## How compute runs headlessly

The JS emitter installs a `ThrowOnPost` fake worker via `setWorkerFactory`, which
triggers the worker pool's documented synchronous fallback (`workerPool.js`). So
worker-dispatched analyses (e.g. Cosinor's `cosinor.fitMany`) run on the main
thread and finish before outputs are read — deterministic, no hangs.

## Adding a fixture

Append to `tools/parity/fixtures.json`, then re-run both steps. No code changes.

**Column process** (pure array → array):

```json
{
	"id": "col-removetrend",
	"kind": "columnProcess",
	"jsName": "RemoveTrend", // JS registry key = the .svelte FILE name
	"pyFunc": "removetrend", // key in ancir_runtime COLUMN_PROCESS_MAP
	"input": [1, 2, 3, 4, 5],
	"args": {}
}
```

**Table process** (analysis with output columns):

```json
{
	"id": "tp-smootheddata",
	"kind": "tableProcess",
	"jsName": "SmoothedData", // JS registry key (file name)
	"pyFunc": "smootheddata", // Python runs tp_<pyFunc>
	"inputs": [
		{
			"ref": "t",
			"type": "number",
			"values": [
				/* ... */
			]
		},
		{
			"ref": "y",
			"type": "number",
			"values": [
				/* ... */
			]
		}
	],
	"args": { "xIN": "@t", "yIN": ["@y"], "out": {} },
	"compareOutputs": ["<canonical output key>"]
}
```

**Stats analysis** (result object, not output columns) — use `tableProcessResult`
and list the comparison fields to check:

```json
{
	"id": "tp-groupcomparison-ttest",
	"kind": "tableProcessResult",
	"jsName": "GroupComparison",
	"pyFunc": "groupcomparison",
	"generate": {
		"type": "groups",
		"seed": 7,
		"groups": [
			{ "label": "A", "mean": 50, "sd": 12, "n": 40 },
			{ "label": "B", "mean": 62, "sd": 12, "n": 40 }
		],
		"refs": { "g": "grp", "v": "val" }
	},
	"args": { "xIN": "@grp", "yIN": ["@val"], "method": "ttest", "alpha": 0.05, "out": {} },
	"compareFields": ["test", "difference", "t", "df", "pValue"]
}
```

A field may be a list or an object (GroupComparison's `postHoc` rows); both legs then compare
it element by element (`_deep_diff` / `deep_diff`), so an empty JS list fails against a port
that returns rows. Until 2026-10-08 the R leg read these records' `outputs` key, which a
`tableProcessResult` record does not have (its fields are under `result`), so it compared
nothing and every such fixture passed in R whatever the port returned. The fix showed the R
GroupComparison port ignoring `postHocEnabled: false`.

**Seeded input data.** Instead of hand-written arrays, a table-process fixture may
declare a `generate` spec; the JS emitter realises it (deterministically, from
`seed`) and writes the arrays into `js_results.json`, so Python analyses the
_identical_ numbers. Types: `rhythm` (mesor + amp·cos + Gaussian noise → `x`,`y`),
`linear` (slope·x + intercept + noise → `x`,`y`), `groups` (category + values →
`g`,`v`). This is how the complex functions (Cosinor, FitFunction, GroupComparison)
are exercised on realistic noisy data rather than toy arrays.

Notes:

- **Column refs use `@ref` tokens** (`"@t"`), resolved to real column ids in each
  language. With `generate`, the `refs` map names the columns; otherwise declare
  them in `inputs[]` with a `ref` name and explicit `values`.
- **`jsName` is the `.svelte` file name** of the process/table-process (the
  registry key), e.g. `Cosinor`, `FitFunction`, `Sub` (not "Substitute"),
  `normalize` (lower-case file).
- **`compareOutputs` lists canonical output keys.** Dynamic per-y keys are
  canonicalised by stripping a trailing `_<id>` (JS `cosinory_13` and Python
  `cosinory_<pyid>` both compare as `cosinory`). Static keys (`cosinorx`,
  `period`, …) pass through unchanged.
- Only outputs **both** implementations emit can be compared. (E.g. Python
  `tp_cosinor` emits `cosinorx` + `cosinory` but not the `period`/`amplitude`/
  `rsquared` scalars, so those are out of scope until the port adds them.)

## Current coverage

`npm run parity` lists every fixture. As of 2026-10-22 (per-column time zones, phase 4): 580
fixtures, Python 580/580, R 526 pass with 54 not claimed (the 28 `clockZone` fixtures are
claimed by both), whole-session 92 match, 2 skipped (91 demo and classroom sessions plus the
parity-only `parity-zoned-time`; outputs blanked before the port runs).

As of 2026-10-20 (second pass): 546 fixtures, Python
546/546, R 492 pass with 54 not claimed, whole-session 89 match, 1 mismatch, 2 skipped
(outputs blanked before the port runs). The mismatch is a display name, not a number: since
fcbd369f (v82.33) the app writes a column's DISPLAY name into name-bearing outputs
(NormalityTest `variable`, and the same change in DescribeData, Correlation, GroupComparison,
LogisticRegression `term` and others), so a residual column reads "Residuals: y" where the
ports still write its stored name `resid_191_15` (`demo-workflow-stats-regression`). See
"Remaining divergences".

## Fixture fields added 2026-10-04 (review wave 1 and 2 ports)

| Field           | Kind                            | Meaning                                                                                                                                                                                         |
| --------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `storedValues`  | `tableProcess`                  | `{key: value}` seeded into `core.storedValues` (and handed to the ports) in the saved-session entry shape `{staticValue}`. FormulaColumn `#key` tokens read it.                                 |
| `rawInputs`     | `tableProcess`, `columnProcess` | The R leg passes cells exactly as JSON gave them (text stays text, booleans stay logical, null becomes NA) instead of coercing to numbers; for fixtures whose subject IS the missing-cell rule. |
| `mustNotCreate` | `tableProcess`                  | A path the fixture's hostile payload would create if a port executed it. The Python leg asserts it does not exist after the run (SEC-2 proof).                                                  |
| `allowInvalid`  | `tableProcessResult`            | The comparison may be invalid (a non-computable statistic); its own `valid` field is compared instead of asserting validity.                                                                    |
| `recordValid`   | `tableProcess`                  | (existing) also used for every refused FormulaColumn payload.                                                                                                                                   |

The emitter also refuses to write results if `globalThis.__pwned` is set after the run (the
JS FormulaColumn injection payload sets it if it ever executes), and gained pure-util
adapters `fftPeakOf`, `regridUniform`, `lombScarglePeriodogram`, `seededSequence`, plus a
`pvalue` array on `chiSquaredPeriodogram`, and the harmonic check's `eligible`, `testF`,
`testP` and `powerStrongest` in actogram rule records.

## FormulaColumn and SEC-2

`tools/ancir_runtime.py` used to build a Python expression from the formula tokens and call
`eval(expr, {'math': math, '__builtins__': {}}, {})`. Empty builtins are not a sandbox:
`[c for c in ().__class__.__base__.__subclasses__() if c.__name__ == '_wrap_close'][0]
.__init__.__globals__['system']('touch ...')` reaches `os.system`, so a session file (or an
exported script built from one) could run any command. Both ports now implement
`src/lib/utils/formulaExpression.js` exactly: a tokeniser (`_formula_lex` /
`.formula_lex`), a recursive-descent parser with the JS precedence, nesting (200) and size
(2000 lexemes) limits (`parse_formula`), a flattening to a postfix program, and a stack
evaluator (`evaluate_formula`). A function name is only ever a key into a fixed table; there
is no `eval`, `exec`, `compile`, `parse`, `str2lang` or attribute access in the path. A
refused formula writes nothing and leaves the node invalid. The 19 `tp-formula-*` fixtures
pin the grammar and semantics (right-associative `^` binding tighter than a unary minus on
its left, fmod-style `%`, JS `Math.round`, variadic min/max, stored values, Number() syntax
for numeric text, per-step non-finite = missing, literal and arithmetic overflow) and eight
refusals, including the Python escape above (with `mustNotCreate`) and a JS
string-injection payload. Mutation tests of the Python parser (power operand parsed as a
primary, a left-associative power, Python `%` for `%`, an unknown name read as 0, banker's
`round`, no per-operator finiteness check) are each killed by a fixture; dropping the
finiteness check on FUNCTION results is an equivalent mutant in Python (its math functions
raise rather than return Inf or NaN). R gained FormulaColumn with the same parser
(`R_IMPLEMENTED` now lists `formulacolumn`).

### The full JS Math set (2026-10-05)

The formula allow-list is now every function and constant of the JS `Math` object (ES2024),
bare or `Math.`-prefixed, with the spec arity (header of `formulaExpression.js`), and both ports
mirror it. The 41 fixtures added for it: one per new function with its edge cases
(`tp-formula-<fn>`: domain edges, overflow, negative `cbrt`, `sign`, `trunc`, the 32-bit
`clz32`/`imul`/`fround` with wrapping, subnormals and the float32 tie-to-even overflow,
variadic `hypot` with missing arguments, `atan2` argument order and signed zeros), one per
constant (`tp-formula-const-<NAME>`, bare and `Math.`), `tp-formula-math-prefix-new`,
`tp-formula-round-sign-zero`, five `tp-formula-random-*` (seeded draws, default seed, seed 0,
string seed, negative fractional seed), and six refusals (`Math.constructor`, `constructor`,
`__proto__`, `Math["sin"]`, `this`, `globalThis`). The 32-bit, sign, trunc, constant and random
fixtures use tolerance 0 (bit-exact); transcendental ones 1e-12, since libm implementations may
differ in the last bit.

Port notes. Python: `math.floor`/`ceil`/`trunc` return ints and lose JS's `-0`
(`_formula_zero_sign`); `sign` and `clz32`/`imul` are written out (exact on Python ints);
`fround` is `numpy.float32`; `cbrt` uses `math.cbrt` (3.11+) or a Newton-polished power. R:
no `cbrt`, `clz32`, `imul` or `fround`, so each is built in doubles, `imul` from 16-bit halves
(a 32x32-bit product is not exact in a double); `hypot` is scaled by the largest magnitude.
`random()` draws from `SeededRNG` / `seeded_rng` (the existing exact ports of
`createSeededRNG`) seeded by the node's `seed` arg (`formula_seed`: absent, 0, blank or
non-finite means 12345), one draw per `random()` per row, left to right, missing rows
included.

## Round 2 ports (2026-10-05)

| Change                        | Python and R                                                                                                                                                                                                                                                                           | Fixtures                                                                                                                                                                                                                                                                                  |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FIT-6 template placement      | marker = template start + N (was the midpoint)                                                                                                                                                                                                                                         | `actogram-rule-asymmetric-template` (+ the two existing asymmetric rules)                                                                                                                                                                                                                 |
| STAT-10 Tukey-Kramer          | q against the studentized range at (k, N - k), no Holm step, simultaneous CI. Python integrates the upper tail directly (port of `studentizedRange.js`); R uses `ptukey`/`qtukey` (`rTolerance` 1e-6). R GroupComparison ANOVA now computes the post hoc too.                          | `util-tukey-kramer-*`, `util-studentized-range-*`                                                                                                                                                                                                                                         |
| STAT-16 zone offsets (R)      | `+05:30` and a trailing `Z` normalised to `+0530`/`+0000` before `%z`                                                                                                                                                                                                                  | `time-zone-offsets`                                                                                                                                                                                                                                                                       |
| STAT-15 cleared cells (R)     | an EditValue null edit is NA, not a deleted row                                                                                                                                                                                                                                        | `col-editvalue-null`                                                                                                                                                                                                                                                                      |
| STAT-19 output origin         | `fit_time_frame`: the minimum valid input time; a time output grid in the input's hour frame. Cosinor, FitFunction, TrendFit, RectangularWave, DoubleLogistic, SmoothedData                                                                                                            | `tp-cosinor-time-origin-min`, `*-output-grid-time`, `tp-trendfit-time-origin`, `tp-smoothed-time-origin`                                                                                                                                                                                  |
| FIT-9 phase reference         | `phaseReference` 'clock' (display zone from `set_display_timezone` / `DISPLAY_TIMEZONE`, which the exporters now set from `appState.displayTimezone`); numeric x falls back to 'start'. Cosinor, FitFunction metric ports, NPCRA (onsets and profile), AverageProfile (bins reordered) | `tp-cosinor-clock-*`, `tp-fitfunction-*-metrics-clock`, `tp-npcra-clock-reference`, `tp-averageprofile-clock-reference`; a NEW node on a time x stores 'clock' plus `phaseReferenceAuto` (2026-11-30), which the ports never read: `tp-cosinor-new-node-clock`, `tp-npcra-new-node-clock` |
| FIT-13 overall waveform       | `multi_component_waveform` (2880 points, parabolic refinement); Cosinor and FitFunction `amplitude`/`acrophase` (and Cosinor `bathyphase`, `phase_angle`) from it when nHarmonics > 1; new `*_h1` ports                                                                                | `tp-cosinor-multiharmonic*`, `tp-fitfunction-cosinor-metrics-*`                                                                                                                                                                                                                           |
| MovingAnalysis rolling phases | both ports' MovingAnalysis rebuilt on one `compute_moving_windows` (also the parity surface), with every JS analysis (summary, trend, rectfit and double logistic were missing) and the record-start phase frame                                                                       | `util-movingwindows-*`                                                                                                                                                                                                                                                                    |

Also fixed on the way: Python and R FitFunction now write their metric ports (they wrote
none), the cosinor model's `useFixedPeriod` default is true as in the app, TrendFit writes
its x output as time for a time input and refuses out-of-domain fits per y, R TrendFit writes
r2/rmse/coefficients, `ancir_to_python.py` documents `.ancir` sessions.

## Remaining divergences (recorded 2026-10-04, updated 2026-10-05)

- **Round 2, outputs the ports do not have**: the Cosinor/FitFunction stats-table CSV headers
  (`_clock_h`, `overall_amplitude`, `orthophase_*`), the RectangularWave/DoubleLogistic panel
  phases and stored values, the GroupComparison post-hoc table (`ci_low`, `ci_high`, label),
  the phase-reference and window-skip warning text. Nothing to port them into.
- **Studentized range in R**: `ptukey` is accurate to about 1e-11 absolute in the upper tail
  and `qtukey` to about 1e-8 relative, so the R Tukey fixtures carry `rTolerance` 1e-6.
- **Free cosinor in the ports** still uses scipy `least_squares` / R `optim`, not the JS
  Levenberg-Marquardt; MovingAnalysis free-cosinor windows agree to 1e-4 (fixture tolerance).
- **Permutation p-values** (`perm_pvalue` of Cosinor, RectangularWave, DoubleLogistic,
  FitFunction; the block scheme, `autoPermutations`, scheme and block-length fields, the
  permutation CSV `scheme` column): not run by either port, which write NaN ("not
  computed"). The seeded generator they need is now ported (`SeededRNG`), so this is the
  refit-per-permutation cost (999 Levenberg-Marquardt fits per series in an exported
  script), not a reproducibility limit.
- **Periodogram plot metric `peak_pvalue`** (family-wise over the folds,
  `-expm1(M log1p(-p))`): the ports compute no plot metric outputs for periodograms, so
  there is nothing to port it into. The per-fold chi-square p is the upper tail in all
  three (`chi2.sf`, `pchisq(lower.tail = FALSE)`) and the Python periodogram CSV now
  writes the per-fold threshold and p.
- **RhythmicityAnalysis `stat_*` metric ports**: now written by both ports (periodogram
  peak by spectralPeakIndex, FFT by fftPeak, correlogram by the first-positive-lobe rule);
  fixtures `tp-rhythmicity-*-stats`.
- **Residual outputs** (`resid_<yId>`): ported for every node that has them (2026-10-17,
  see "Outputs the ports never wrote" above); no longer a divergence.
- **Pre-processes**: ported to both for every node whose app code runs them (RhythmicityAnalysis,
  MovingAnalysis, SmoothedData, LongToWide, CollectColumns, and since 2026-10-20 BinnedData,
  Cosinor, FitFunction, DoubleLogistic, RectangularWave and TrendFit; see "Pre-processes on the
  fit nodes" below). No longer a divergence. Only CollectColumns has a panel to set them, so a
  session reaches the others only by hand or through the MCP tools.
- **Time-format import (UI-1)**: sessions saved before the fix may store numeric columns as
  `time` with a format such as `D.M`. JS now reads those values as missing; Python and R read
  numeric time cells as epoch ms.
- **FitFunction rectangular fixed period**: fixed in JS (fitFunction.js now passes
  `fixedOmega = 2 pi / fixedPeriod`, rectwave.js throws without a positive finite one);
  mirrored in both ports, fixture `tp-fitfunction-rect-fixed-period-12`. No longer a
  divergence.
- **Upper tails**: every F and chi-square p in both ports is the upper tail computed
  directly (`sf`, `lower.tail = FALSE`), the cosinor's at max(0, F), with F = Infinity giving
  0, matching `pUpperFromF` / `chisqSf`.
- **LogisticRegression outcome levels**: `coerceBinary` drops only null and '' before
  counting levels, so a whitespace-only outcome cell is a level and makes a 0/1 outcome
  "not binary". JS quirk, mirrored.
- **Cross-correlation AR filter cells**: `crossCorrelation.js` `finite()` treats a
  whitespace-only cell as Number(' ') = 0 (a value) in the AR fit and filter, while the
  per-lag correlation drops it (house rule). Mirrored in both ports.
- **Spline interpolation**: now ported (natural cubic, Numerical Recipes) in both ports;
  no longer a divergence.
- **Rounding-level**: the refined FFT peak (golden-section on a flat objective) differs by
  ~5e-9 relative because V8 `Math.cos` (fdlibm) and the C library differ by an ulp
  (`tolerance` 1e-7 on those fixtures); R's normal equations for the LM fits use BLAS
  `crossprod`, agreeing to 1e-6 rather than 1e-10; R's `glm` standard errors (`rTolerance`
  1e-5 on the logistic fixtures).
- **Box plot / tables**: the Python export renders box plots with matplotlib (type-7
  quartiles, 1.5 IQR whiskers) from house-rule values, but has no category grouping and no
  significance bars; R exports no plots.
- **Not mirrored because the ports have no such path**: the boxplot significance bars,
  MovingAnalysis skip warnings, the panel warnings and notices.
- **Display names in name-bearing outputs** (from fcbd369f): the app labels a node-output
  column by its display label (outputLabels.js, 776 lines of label tables) wherever it writes a
  column's name into a result (a category column of names, a term, a stored-value name); the
  ports write the stored name. Identical for a plain imported column, different for a column
  another node made. Cheapest fix: have the exporters bake each column's display name into the
  exported session, so the ports need no label tables.
- **FitFunction free-period cosinor on too few points** (app): fits 3 N + 1 parameters through
  as few as 2 points (R² 1, arbitrary period) where the Cosinor node refuses below p + 1; the
  ports refuse below 4 N. An app decision; not mirrored.
- **TrendFit's permutation path** (app, `runPermutationTest` in TrendFit.svelte) skips the
  node's `preProcesses`, which the plain path applies; FitFunction's permutation path applies
  them. Only matters with both set; the ports run no permutation test.
- **Cosinor with a fixed fit that fails** (app): the series keeps a result with no curve, so a
  pre-process is called on `null` (a column process then throws). The ports skip that series.
- **CollectColumns `aggregates`**: ported in both but not compared (the harness cannot allocate
  an output id nested inside the `aggregates` list).

## Pre-processes, the chosen actogram start, logistic intervals and node-level Moving Analysis (2026-10-20)

**Per-input out keys with more text after the ref.** A `compareOutputs` key may write a ref as
`@{ref}` when more key text follows it: `@{y}_period` is the out key `<id of y>_period`
(RhythmicityAnalysis and MovingAnalysis name their per-y outputs `<yId>_<key>`). The bare form
(`joined_@temp`) cannot express this, since `@y_period` reads the ref as `y_period`. All three
legs resolve both forms (`resolveOutKey`, `run_table_process`, `run_tp_fixture`).

**RhythmicityAnalysis `preProcesses`** (both ports). After every y is analysed, each column
process runs in order on EVERY output array of every y, the x arrays (period, frequency, lag)
included, before anything is written; the primary pair is read after the processes; the
`stat_*` ports come from the unprocessed arrays; an entry with no `processName` is skipped.
Fixtures `tp-rhythmicity-preprocess-{periodogram,chisq-order,fft,correlogram}` compare the
per-y keys, the primary pair and the stats. (The app has no panel for this node's
`preProcesses`; processing the x axis too is the app's own rule, mirrored, not endorsed.)

**Actogram `startTimeIN`** (v82.23, the user's chosen first-row start). The plot's startTime is
`startTimeIN ?? autoStartTime`, and `fromJSON` keeps `startTimeIN` only when it is a finite
number. Both ports now read it through `actogram_plot_start_time` (Python: the plot-data
export `actogram_download_data` and the marker rules `actogram_plot_rule_outputs`; R: the
marker rules). The Python PNG renderer `plot_actogram` used to fold every series at its own
first sample (neither midnight nor the chosen start) and drew only the first series; it now
draws the plot-data rows themselves, so the PNG and the CSV share one fold. The emitter takes a
fixture `startTimeIN` (ISO or epoch ms) for both actogram kinds. Fixtures
`actogram-data-start-time-{earlier,later,bin-origin}` (Python; a start before the automatic
midnight, a start after the first sample in a non-UTC zone with two series, and a bin column
shifted by `(startTime - originTime_ms)`) and `actogram-rule-start-time-in` (both);
`test_plot_data_export.py::test_actogram_export_reads_chosen_start_time` checks the written
CSV and the PNG's bars.

**LogisticRegression `term` / `ciLow` / `ciHigh`** were never compared:
`tp-logisticregression-terms-ci`, `tp-logisticregression-two-predictors-ci` (three terms,
listwise drops), and `tp-logisticregression-too-few-rows` (`recordValid`).

**MovingAnalysis node level** (it had only the `util-movingwindows-*` kernel fixtures):
`tp-movinganalysis-*`, 20 fixtures in both ports. They cover every analysis (summary on a time
x with gaps and start labels; Lomb-Scargle, chi-squared and Enright periodograms; fixed cosinor
with two harmonics, `rmse_n` and `phaseReference` 'clock' resolved from the node's x; free
cosinor at 1e-4; NPCRA; FFT; correlogram; rectangular wave with free and fixed kappa and duty
cycle; periodic double logistic with free and fixed slopes and fixed period, and the
non-periodic one; linear, polynomial, exponential and logarithmic trend, the last with a
skipped window), the three bin labels, `movex` as epoch ms, `preProcesses`, and the refusal of
a window longer than the record. MovingAnalysis is therefore now under the parameter-coverage
ratchet (`paramCoverage.test.js`), with no gaps.

Port bugs found:

| Bug                                                                                                                 | Fixture                                                           |
| ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| RhythmicityAnalysis `preProcesses` ignored (Py, R)                                                                  | the 4 `tp-rhythmicity-preprocess-*`                               |
| Actogram `startTimeIN` ignored by the plot-data export and marker rules (Py), and the marker rules (R)              | the 3 `actogram-data-start-time-*`, `actogram-rule-start-time-in` |
| Python PNG actogram folded at each series' first sample, ignoring the plot's startTime                              | `test_actogram_export_reads_chosen_start_time`                    |
| LogisticRegression too few complete rows: node invalid (Py, R; the app keeps it valid and writes nothing)           | `tp-logisticregression-too-few-rows`                              |
| R logistic fitted with 2 complete rows whatever the number of terms (glm's saturated fit); the app needs n >= k + 1 | `tp-logisticregression-too-few-rows` (R `term`: length 2 vs 0)    |
| LogisticRegression with nothing wired returned invalid (Py, R); the app returns valid                               | (no fixture: the harness always wires the compared outputs)       |

Mutations, each restored at once (the fixtures that failed):

| Broken                                                       | First failure                                                      |
| ------------------------------------------------------------ | ------------------------------------------------------------------ |
| RA preProcesses not applied (Py; R)                          | all 4 `tp-rhythmicity-preprocess-*` (R `rhythmicityx[1]`: 20 vs 0) |
| RA preProcesses on y arrays only (Py; app JS, re-emitted)    | all 4 `tp-rhythmicity-preprocess-*`                                |
| RA preProcesses in reverse order (Py)                        | `chisq-order`, `correlogram`                                       |
| startTimeIN ignored (Py; R; app JS, re-emitted)              | the 4 start-time fixtures (R: `$.startTime`)                       |
| PNG renderer drops startTimeIN (Py)                          | `test_actogram_export_reads_chosen_start_time`                     |
| logistic CI at 90% (Py; R), CI on the coefficient scale (Py) | `terms-ci`, `two-predictors-ci`                                    |
| intercept label `(Intercept)` (Py; R)                        | `terms-ci`, `two-predictors-ci` (`term`)                           |
| logistic too-few rows invalid again (Py); R 2-row guard back | `tp-logisticregression-too-few-rows`                               |
| Moving `binLabel` 'end' read as centre (Py; R)               | `tp-movinganalysis-periodogram-chisq` (`movex[1]`: 48 vs 96)       |
| Moving `movex` 1 h late (Py)                                 | `summary-time`, `cosinor-fixed-clock`                              |
| Moving preProcesses dropped (Py)                             | `tp-movinganalysis-preprocess`                                     |
| Moving phase reference not read from the node (Py)           | `tp-movinganalysis-cosinor-fixed-clock`                            |

Two survivors, both understood: `movex` 1 ms late is inside the relative tolerance on epoch
ms (1e-9 of 1.7e12 is 1.7 s; a relative tolerance is weak on absolute times, here as in every
time-output fixture); and removing the `x_max - x_min < windowSize` refusal is an equivalent
mutant, because no window start then satisfies `s <= x_max - windowSize` anyway.

## Pre-processes on the fit nodes, few-point fits and non-converged logistic fits (2026-10-20)

**Pre-processes on BinnedData, Cosinor, FitFunction, DoubleLogistic, RectangularWave and
TrendFit** (both ports, `apply_output_pre_processes` in each). The app runs each process in
order on each series' OUTPUT curve only, after every series is fitted (or binned) and before
anything is written: the binned y after its NaN padding, or the fitted y at the output x (a
sequence or column grid, or the series' own valid x). The x output is NOT processed (unlike
RhythmicityAnalysis, which processes its x arrays too), and the residuals and every scalar
metric come from the unprocessed fit. Any column process may be used; an entry with no
`processName` (the empty slot the panel's add button inserts) is skipped. Fixtures
`tp-binneddata-preprocess-{chain,frequencyfilter}`, `tp-cosinor-preprocess-{chain,sequence-minmax}`,
`tp-fitfunction-preprocess-{rect-zscore,cosinor-chain}`, `tp-doublelogistic-preprocess-chain`,
`tp-rectangularwave-preprocess-chain`, `tp-trendfit-preprocess-chain`: one non-trivial process
each, six with a chain of two (`(y * -1) + 100` against `(y + 100) * -1`, z-score then a scale),
one with an empty slot. The fixtures that have residuals or metrics compare them too, so a port
that processed them would fail.

**Few valid pairs.** Crossing every fit node with 1, 2, 3 and 4 valid pairs (one series, and a
short series beside a full one) found no case of a port writing outputs the app does not; the
real differences were all in TrendFit, plus one rule shared by four nodes:

- TrendFit linear with ONE pair: the app's raw-sum regression (`wrangleData.js linearRegression`)
  gives a 0 / 0 slope, so every output is NaN and the node stays valid. Python used a centred
  numpy fit (slope 0, R² 0, a flat line through the point); it now uses the app's regression for
  the linear, exponential and logarithmic models (`kahan_linear_regression`). R was right.
- TrendFit with every y refused (fitDomain.js, here a degree-2 polynomial on 2 pairs): the app
  CLEARS its ports (r2, rmse and every coefficient NaN, the x, curves and residuals empty); both
  ports wrote nothing.
- TrendFit with no output x: each curve is that y's OWN fitted values (one per valid pair). Both
  ports evaluated every y at the first y's x, so a second y with different gaps came out the
  wrong length.
- TrendFit's coefficient ports for the other models (`coef_a`, `coef_b`, `coef_c<i>`,
  getCoefKeys) were never written by either port.
- Cosinor, FitFunction, RectangularWave and TrendFit take "the first y result" with
  `Object.keys(result.y_results)[0]`, and JS orders integer keys ascending: the x output is the
  y with the SMALLEST column id, not the first one wired. Both ports took the first wired
  (`_js_first_key` / `.js_first_key`). Cosinor and RectangularWave also write their curves and
  metrics only with the x output wired, DoubleLogistic its curves, as the app does.

Fixtures `tp-trendfit-{linear-one-point,polynomial-refused-clears,per-y-curves,exponential-coefs,polynomial-coefs}`
and `tp-{cosinor,rectangularwave,fitfunction}-first-y-by-id` (two ys with different gaps, wired
z first).

Not mirrored, on purpose: FitFunction's FREE-period cosinor fits 3 N + 1 parameters through as
few as 2 points in the app (Levenberg-Marquardt interpolates them exactly, R² 1, an arbitrary
period); the Cosinor node refuses the same fit below p + 1 points and both ports refuse it below
4 N. The parameters of an underdetermined fit cannot be matched, so this is an app question (see
"Remaining divergences").

**Harness: every `-1` out key gets a column.** The JS TableProcess allocates a column for every
out key the args list as -1; the Python and R legs allocated only the compared ones. A node that
writes only with its x output wired would then write nothing in the ports, so both legs now
allocate the rest too, and three fixtures that never listed `fitx` gained it.

**LogisticRegression whose own Newton loop does not converge.** With an outcome left with ONE
level after the incomplete rows are dropped, the app does not refuse or write nothing: its loop
walks the intercept out until the 1e-10 weight floor stops it (coef about 26, se about 8e4, p near
1, CI 0 to Infinity), warns that the fit did not converge, and writes the result. Python raised
an OverflowError (statsmodels, then `math.exp` in the CI) and R wrote nothing (glm). Perfect
separation is the same story with the slope walking out, and there statsmodels and glm each
gave a different artefact (R slope 278 against the app's 197). Both ports now run the app's own
loop (`_logistic_irls_js` / `.logistic_irls_js`, its Gauss-Jordan solve and inverse step for
step) and use its result whenever it does not converge; a converged fit is still checked
against statsmodels / glm. Fixtures `tp-logisticregression-single-level-after-drops`,
`-single-level-zeros`, `-perfect-separation`.

**Sweep.** Nodes ported in both but with no fixture got one: Threshold (all four comparisons),
Split (times given out of order), CollectColumns (with pre-processes), StoredValueGroup. The
parameter-coverage gaps that were not permutation tests are closed (DoubleLogistic and
FitFunction fixed slopes, RectangularWave and FitFunction fixed kappa and duty cycle, FitFunction
non-periodic double logistic), as is LongToWide's pre-processes. One more port bug: R skipped
only a MISSING process name, so the empty slot made CollectColumns, SmoothedData and
MovingAnalysis abort the script (`tp-{collectcolumns,smoothed,movinganalysis}-preprocess-empty-slot`).

Port bugs found:

| Bug                                                                                | Fixture                                          |
| ---------------------------------------------------------------------------------- | ------------------------------------------------ |
| Six nodes' `preProcesses` ignored (Py, R)                                          | the 9 `*-preprocess-*` of those nodes            |
| TrendFit linear on one pair: slope 0, R² 0 (Py)                                    | `tp-trendfit-linear-one-point`                   |
| TrendFit refusal did not clear the ports (Py, R)                                   | `tp-trendfit-polynomial-refused-clears`          |
| TrendFit curves evaluated at the first y's x (Py, R)                               | `tp-trendfit-per-y-curves`                       |
| TrendFit `coef_a`, `coef_b`, `coef_c<i>` never written (Py, R)                     | `tp-trendfit-{exponential,polynomial}-coefs`     |
| x output from the first y wired, not the smallest id (Py, R; four nodes)           | `tp-*-first-y-by-id`, `tp-trendfit-per-y-curves` |
| Logistic, one outcome level after drops: OverflowError (Py), nothing written (R)   | `tp-logisticregression-single-level-*`           |
| Logistic, perfect separation: a different artefact from the app's (Py, R)          | `tp-logisticregression-perfect-separation`       |
| An empty pre-process slot aborted CollectColumns, SmoothedData, MovingAnalysis (R) | the 3 `*-preprocess-empty-slot`                  |

All 35 new fixtures were run against the ports as committed before this pass (a scratch copy,
with the new harness): 20 fail in Python and 22 in R, exactly the bugs in the table above (R
already had `linear-one-point` right; Python already skipped the empty slot). The other 15 (the
sweep and coverage fixtures) pass in both: the ports were right there, now it is checked.

Mutations, each restored at once (the fixtures that failed):

| Broken                                                                  | First failure                                                                      |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| pre-processes not applied (Py; R)                                       | all 9 `*-preprocess-*` of the six nodes                                            |
| pre-processes in reverse order (Py)                                     | the 6 chains                                                                       |
| Cosinor x processed too (Py)                                            | `tp-cosinor-preprocess-{chain,sequence-minmax}`                                    |
| TrendFit residuals processed too (Py)                                   | `tp-trendfit-preprocess-chain`                                                     |
| an empty slot not skipped (Py; R CollectColumns)                        | `tp-binneddata-preprocess-chain`; `tp-collectcolumns-preprocess-empty-slot`        |
| first y result = first wired (Py; R)                                    | `tp-trendfit-per-y-curves` and the 3 `*-first-y-by-id`                             |
| TrendFit curve at the first y's x (Py; R)                               | `tp-trendfit-per-y-curves`                                                         |
| TrendFit refusal clear removed (Py; R)                                  | `tp-trendfit-polynomial-refused-clears`                                            |
| TrendFit linear back to the centred numpy fit (Py)                      | `tp-trendfit-linear-one-point`                                                     |
| TrendFit coefficient keys for linear only (Py), none for polynomial (R) | `tp-trendfit-exponential-coefs`; `-polynomial-coefs`, `-polynomial-refused-clears` |
| logistic weight floor 1e-12 (Py; R)                                     | both `tp-logisticregression-single-level-*`                                        |
| logistic app loop only for one level, not non-convergence (Py; R)       | `tp-logisticregression-perfect-separation`                                         |

## Exponential + offset trend (2026-12-16)

RemoveTrend and TrendFit gained the `exponentialOffset` model, y = c + a·e^(b·x) fitted by
nonlinear least squares on the original scale (a is the distance from the asymptote c at x = 0).
The three runtimes share only the start: the same variable-projection grid (|b|·span = 10^(k/10),
k = -20..20, both signs, a and c solved linearly for each b) and the same no-curvature rule (best
grid point at the smallest |b|, a constant y, or a fit no better than the least-squares line
reduces the fit to that line, with a, b and c NaN). From there each optimises on its own: JS by
golden section on the profile and a Levenberg-Marquardt polish (fdlibm exp, so Node and the
browser agree to the bit); Python by `scipy.optimize.curve_fit`; R by `optimize` and
`nls(algorithm = "plinear")`. Parity therefore checks the app's bespoke solver against two
independent references. The column fixtures carry `tolerance: 1e-6` because three iterative
optimisers meet at the same optimum to about 1e-8 relative, not to R's default 1e-9.

Fixtures: `col-removetrend-expoffset` (a luciferase-like decay onto a floor with a 24 h rhythm,
wired hour column), `col-removetrend-expoffset-negative` (y crossing 0),
`col-removetrend-expoffset-refusal` (3 points: refused, passed through),
`col-removetrend-expoffset-line` (straight data: reduced to the line),
`tp-trendfit-exponential-offset` (x from 10, so `coef_a` is pinned at x = 0, not at the first x).

## Nodes and fixtures the R port does not claim

Analyses without an R implementation (`R_GAPS` in `runtimeCoverage.js`, guarded against
`R_IMPLEMENTED`): `Crossing`. `Random` and `SimulatedData` were ported on 2026-12-19 (C10) and
have R fixtures (exports still bake their output). The fixtures with no
`rFunc`: the correlogram and actogram plot-data rows (`correlogram-data-*` 6, `actogram-data-*` 11) and the Periodogram plot's `session-migration-*` 2 (R exports no plots), `util-kde-*` 2, `util-meansem-*` 2, `tp-cosinor-addons-fixed24`,
`util-chisquare-gof`, `util-chisquare-independence`, `util-logistic-*` 3 (pure-util call
shape; the R logistic kernel is covered by the `tp-logistic*` fixtures), `util-cwt-peak-scale`,
`util-fisher-exact-*` 6, `util-cramers-v-*` 4, `util-fisher-conditional-or-*` 6,
`tp-cosinor-fixed-ci-short-record`, `tp-groupcomparison-kruskal-epsilon` and the three
`tp-crossing-*`.

## End-to-end session parity

Whole-session JS↔Python check over every shipped session (one per node + the
classroom lessons), plus the parity-only sessions in `tools/parity/sessions/` (per-column
time zones: `parity-zoned-time`, see the `clockZone` kind). This is what catches port drift across the _entire_ analysis
graph, not just one module.

```bash
GEN_SESSION_PARITY=1 npx vitest run src/lib/_parity/emitSessionParity.svelte.test.js
tools/.venv/bin/python tools/test_session_parity.py        # summary + per-column diffs
```

- **JS side** `src/lib/_parity/emitSessionParity.svelte.test.js`: reconstructs each
  session, runs every table process to completion (sync), dumps all columns by id.
- **Python side** `tools/test_session_parity.py`: loads each session through
  `ancir_runtime.py`, EMPTIES every analysis output column (`blank_outputs`), runs the
  analyses, compares column-by-column by id. Without the blanking a port that writes nothing
  passes on the session's saved snapshot (see "Outputs the ports never wrote").

Current status (2026-09-30): **89 match, 2 skipped (non-deterministic), 0 mismatches, 0
errors.** The JS side RECOMPUTES every table process (`doProcess`), so the comparison is
against what the app computes now, not against the outputs stored in the session JSON; a
stale saved session cannot hide a port bug or cause a false one. (One caveat: the emitter
swallows a JS throw, which would leave that node's stored outputs in place.)

Four knobs in `test_session_parity.py` keep this honest rather than papering over
real differences:

- `NONDETERMINISTIC`: sessions a port cannot reproduce because of random draws. Empty since
  2026-12-19 (C10): Random and Simulate Data draw the app's seeded minstd stream in both
  ports, so `demo-tp-random` and `learn-hidden-rhythm` are compared like the rest.
- `SESSION_TOLERANCE` — relaxed **relative** tolerance for analyses where JS and
  Python use _different numerical implementations_. Each is investigated and
  explained, not hand-waved (see below).
- `SKIP_COLUMNS` — specific columns whose **JS baseline is itself degenerate** (a
  JS-engine headless limitation, not a Python bug): `widetolong` `time` (output
  typed `'time'` but holding raw ms → JS `get_data` returns all-None). The Python
  port is correct there.
- `MONTE_CARLO_COLUMNS`: columns whose JS value comes from a PRNG the runtime does not
  reproduce; the port must emit NaN there and each exclusion is printed. EMPTY since
  2026-10-04: the ports now reproduce the app's seeded @stdlib minstd-shuffle generator
  bit for bit (`SeededRNG` in Python, `seeded_rng` in R; fixtures `util-seeded-rng-*`),
  so `demo-tp-surrogatetest` `pvalue` is compared like any other column.

### The 2026-09-30 triage (82 match, 6 mismatch, 1 error before)

| Session                                 | What differed                                                                              | Class                 | Outcome                             |
| --------------------------------------- | ------------------------------------------------------------------------------------------ | --------------------- | ----------------------------------- |
| `demo-tp-correlation`                   | port `r` 0.9994, app 1; p 0.819 vs 0.758                                                   | port bug (both ports) | fixed; `tp-correlation-auto-*` (3)  |
| `demo-workflow-stats-correlation`       | port `r[3]` 0.9452, app 0.9377; p off by 0.029                                             | same bug              | fixed                               |
| `demo-workflow-stats-eda`               | port `r[1]` -0.0386, app -0.0367                                                           | same bug              | fixed                               |
| `demo-workflow-stats-fisher-exact`      | Fisher node: port statistic 5.625, app none; effect 0.67 (Cramer's V) vs 21.4 (odds ratio) | port bug (both ports) | fixed; `tp-chisquared-fisher-*` (3) |
| `demo-workflow-stats-two-groups-counts` | port chi-squared 0.0298, app 11.31; p 0.863 vs 0.00077                                     | port bug (both ports) | fixed; `tp-chisquared-groups-*` (2) |
| `demo-tp-surrogatetest`                 | app `pvalue` 0.05, port NaN                                                                | intentional boundary  | `MONTE_CARLO_COLUMNS`, NaN required |
| `demo-tp-columnset` (error)             | "unsupported table process 'ColumnSet'"                                                    | port bug (both ports) | fixed: dispatched as a no-op        |

- **Correlation `auto`** (retired 2026-12-21: a new node is Spearman and Auto is no longer
  offered; it is still computed for a session saved with it, or saved with no method, so these
  fixtures stay, joined by `tp-correlation-new-node-spearman` and
  `tp-correlation-saved-no-method`). The app picked ONE method for the whole matrix: Pearson unless ANY
  column is non-normal by GroupComparison's `jarqueBeraNormality` (n >= 8, the textbook
  population-moment statistic of `utils/normality.js` since STAT-25, before which it used the
  SAMPLE standard deviation; p >= 0.05 normal), then Spearman for every pair. Both ports ran
  Shapiro-Wilk per PAIR and chose per pair. Fixtures: the demo's own data (all normal, so
  Pearson, r = 1 on an exact linear map), a matrix with one skewed column (Spearman for every
  pair, including the two normal columns), and a column whose decision flips on the sample
  vs population SD. The skewed fixture also caught an R-only bug: R's `cor.test` gives the
  EXACT (AS 89) Spearman p for n < 1290, where the app and scipy use the t approximation
  (0.4350 vs 0.4367); R now passes `exact = FALSE`.
- **ChiSquared ("Categorical tests").** Both ports had only half the node: no Fisher mode
  (`testType: 'fisher'` ran the chi-squared test), no `dataFormat` (the app's DEFAULT
  `'groups'` reads each column as one independent group's outcomes; both ports always
  cross-tabulated row by row), the wrong goodness-of-fit key (`'goodnessoffit'`, where the app
  saves `'goodness'`, so it never ran), no categorical goodness of fit and no Cohen's w. Both
  now port the node whole: `contingency_table`, `groups_to_table`, the missing-category rule
  (null, '', NaN and the text 'NaN'), Fisher's p for each alternative with the conditional-MLE
  odds ratio and its 95% interval for the same alternative (one-sided `[0, upper]` or
  `[lower, Inf]` for "less"/"greater" since STAT-26, as `fisher.test`; Python via scipy; R ports the app's bisection
  because `fisher.test`'s `uniroot` is only good to ~1e-4), and the app's "valid but writes
  nothing" results. Fixtures: `tp-chisquared-{fisher-paired, fisher-greater, fisher-less,
groups-default, groups-fisher, goodness-categorical, goodness-counts, paired-no-yates}`.
- **ColumnSet.** The node emits no columns and its selection is already in the consumers'
  saved inputs, which is why `runtimeCoverage.js` listed it as not applicable. But the node
  itself is in the saved `tableProcesses`, so the strict dispatchers aborted every exported
  Python or R script of a session containing one (reproduced: `ancir_to_python.py` on
  `demo-tp-columnset` raised `UnsupportedProcessError`). Both runtimes now dispatch it as a
  no-op that is valid and writes nothing, as the app's `columnset` does.

| Broken                                       | First failure                                                            |
| -------------------------------------------- | ------------------------------------------------------------------------ |
| the Python item reverted                     | the 8 then-new fixtures, e.g. `groups-default` statistic 0.0298 vs 11.31 |
| Python `dataFormat` default `'paired'`       | `tp-chisquared-groups-default`                                           |
| Python per-pair method (auto never Spearman) | `tp-correlation-auto-one-skewed` r -0.1518 vs -0.1475                    |
| Python Fisher alternative ignored            | `tp-chisquared-fisher-greater` p 0.0152 vs 0.0076                        |
| JB with the sample SD (Python and R)         | `tp-correlation-auto-jb-sample-sd` (Pearson instead of Spearman)         |
| R `dataFormat` default `'paired'`            | `tp-chisquared-groups-default`                                           |
| R interval upper tail `<` instead of `<=`    | the 4 Fisher fixtures                                                    |
| R exact Spearman p                           | `tp-correlation-auto-one-skewed`                                         |
| `tp_columnset` removed                       | `demo-tp-columnset` back to an error                                     |

### Why the tolerances are justified (investigated, not assumed)

- **`demo-tp-doublelogistic` (1e-3)** — was a _real Python bug_: the free-period
  fit was seeded at 24h and the optimizer collapsed the period to a degenerate
  many-tile minimum (RMSE-vs-data 8.3 vs JS 2.8; 44% curve error). Fixed by
  seeding a free period from the data timespan (JS does the same), which lands on
  JS's exact minimum. Residual is now ~1e-5 (LM stopping-point precision).
- **`demo-tp-rectangularwave` (5%)** — benign optimizer convergence. Both fitted
  curves explain the data equally well (RMSE-vs-data 5.52 vs 5.54), so they're the
  same minimum to LM precision; max pointwise difference ≈0.9 on amplitude ~50.
- **`demo-tp-movinganalysis` (1%)`, `demo-tp-rhythmicityanalysis` (2%)** — these
  demos were lengthened to 14-day inputs (MovingAnalysis uses a 7-day / 168h
  window) so each window holds 7+ cycles of the 24h rhythm. That sharpens the
  Lomb–Scargle peak and the peak **period** now matches JS exactly (the earlier
  broad-peak argmax flip — 48h windows held only ~2 cycles, leaving the top grid
  periods tied within ~0.5% — is gone). The remaining ≤1% residual is purely a
  difference in how the JS and Python Lomb–Scargle implementations normalise the
  peak **power** magnitude; more data doesn't remove it. Tightening it to bit-exact
  would mean reconciling the two power normalisations (a separate, minor item).

### The 2026-12-13 changes (correlogram peak, plateau fits, bin centres)

Three app rules changed together, and both ports follow them:

- **Correlogram peak** (`correlogram.js findAutocorrelationPeak`, `autocorrelationPeakBound`):
  the peak is the highest value of the FIRST run of r >= 0, after r first dips below 0, that
  clears a family-wise (Sidak over the positive lags) one-sided white-noise band at its own
  lag, `acf_peak_z(m) / sqrt(pairs)`; a run that does not clear it is passed over instead of
  ending the search. `peakBound` is that band. Pinned by
  `util-autocorrelation-peak-{harmonic-touch,blip-15min,blip-15min-biased}` and
  `util-autocorrelation-no-peak-trend-wiggle` (tolerance 1e-8: the ports take the normal
  quantile from scipy and R, the app from Acklam's approximation). A correlogram that never
  dips below zero must also rise from the lowest correlation at any earlier lag by more than
  the band, and the lags below a min lag count: `compute_autocorrelation` returns them as
  `priorCorrelations` and `find_autocorrelation_peak` takes them as `prior` (pinned by
  `util-autocorrelation-peak-min-lag-prior`).
- **Rectangular wave and double logistic** (`rectwave.js rectWaveCurve`,
  `doublelogistic.js doubleLogisticCurve`, `plateauFit.js`): the `mesor` and `amplitude` that
  Fit Function and Moving Analysis write are the FITTED CURVE's (rectangular: midline and half
  peak-to-trough range; double logistic: lowest level and peak-to-trough height), not the
  plateau parameters M and A, and a fit whose curve covers less than 0.9 of the distance
  between its plateaus prints the app's warning (`plateau_warnings` / `plateau_warning`).
  Pinned by `tp-fitfunction-{rect,dl}-sine-curve` and `util-movingwindows-rectfit-sine-curve`.
  Of the fixtures that existed, two moved: `tp-movinganalysis-rectfit-fixed-kappa-duty`
  (amplitude by 9e-5, a fixed kappa that does not quite saturate) and
  `tp-movinganalysis-doublelogistic-fixed-k` (fixed shallow rates: the mesor of one window
  went from -1.36, below the data, to 1.13).
- **Bin centres** (`core/binColumn.js`): BinnedData's x output on a time x holds bin centres
  (`bin_anchor` "centre"), and a custom-edges `bin` column reads as edge midpoints. The
  `binnedx` of `tp-binneddata-time-input` and of the eight `tp-binneddata-*cuts*` fixtures,
  and the `binX` of all 39 `tz-*` fixtures, moved by half a bin; no actogram bar moved.
  A binned series starts at the START of its first bin (`bin_series_lead`): hours since start
  of a centre-anchored time column and `time_origin_ms` count from there, and Average
  Profile's fold origin, the first day and epoch of `compute_npcra` (`bin_lead`) and Moving
  Analysis's first window do the same for a time or a `bin` x.

### Session → standalone Python script

`tools/ancir_to_python.py` now reads `session["tableProcesses"]` (the `tables`
grouping removed 2026-06-15) and converts current sessions correctly:

```bash
tools/.venv/bin/python tools/ancir_to_python.py static/sessions/classroom/learn-sine-waves.json -o analysis.py
tools/.venv/bin/python analysis.py   # runs Cosinor, writes columns_*.csv + a plot
```

Note `tp_cosinor` emits only `cosinorx`/`cosinory`, not the `period`/`amplitude`/
`rsquared` scalar columns the JS engine exposes — add those to the port if a
session relies on them.
