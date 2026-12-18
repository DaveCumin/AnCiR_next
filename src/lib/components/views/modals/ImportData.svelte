<script module>
	// @ts-nocheck
	import Papa from 'papaparse';
	import { addNotification } from '$lib/core/notifications.svelte.js';
	import { isBlankEntry } from '$lib/utils/cellEntry.js';
	import { sniffFile, looksLikeSession, fileHoldsSession } from '$lib/utils/fileTypeSniff.js';
	import { isSessionFileName } from '$lib/core/sessionFiles.js';
	import {
		loadSessionFile as loadSessionFileViaRegistry,
		handleCanvasFileDrop,
		notifyFileDrop,
		planFileDrop
	} from '$lib/core/dataSourceActions.js';
	import { newGroupPosition } from '$lib/core/canvasPlacement.js';
	import { isTrustedSessionUrl } from '$lib/utils/nlSession.js';
	import * as XLSX from '$lib/utils/xlsxLite';
	import dayjs from '$lib/utils/time/dayjsSetup.js';

	import {
		appConsts,
		core,
		pushObj,
		appState,
		createGroup,
		absorbColumnIntoGroup
	} from '$lib/core/core.svelte';
	import { Column, getColumnById } from '$lib/core/Column.svelte';
	import {
		formatTimeFromUNIX,
		guessDateofArray,
		localeDayMonthOrder,
		normalizeTimeFormat,
		parseTimeStrict,
		settleDayMonthOrder
	} from '$lib/utils/time/TimeUtils';
	import { numToString } from '$lib/utils/GeneralUtils';
	import {
		countNonNumeric,
		countValues,
		decimalCommaColumns,
		detectColumnType,
		isNumericColumn,
		makeCellTyper,
		MIN_PREVIEW_VALUES,
		parseDecimalComma,
		resolveImportType,
		samplingIntervalMinutes,
		typeChoicesFor
	} from '$lib/utils/importColumnTypes.js';
	import { sortPermutation, applyPermutation } from '$lib/utils/sortRows.js';
	import { describeOverlapNote, findTimeOverlaps, timeRange } from '$lib/utils/importOverlap.js';
	import {
		AS_WRITTEN_LABEL,
		COLUMN_ZONE,
		getLegacyZone,
		getShowTimesIn,
		shownZoneLabel
	} from '$lib/utils/time/displayTime.js';
	import { formatHasOffset } from '$lib/utils/time/TimeUtils';
	import { suggestImportZone } from '$lib/utils/time/importZone.js';
	import {
		UTC_ZONE,
		normalizeZone,
		zoneLabel,
		localZone,
		isFixedOffset,
		formatFixedOffset,
		wallClockDayjs,
		resolveWallClocks
	} from '$lib/utils/time/zones.js';
	import { dstPatternHint } from '$lib/utils/time/dstHint.js';
	import { ownsTimeZone } from '$lib/core/columnTimeZone.js';
	import TimeZoneSelect from '$lib/components/inputs/TimeZoneSelect.svelte';
	import NumberWithUnits from '$lib/components/inputs/NumberWithUnits.svelte';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';

	import Modal from '$lib/components/reusables/Modal.svelte';
	import LoadingSpinner from '$lib/components/LoadingSpinner.svelte';
	import { importJson } from '$lib/components/iconActions/Setting.svelte';
	import { confirmReplaceSession } from '$lib/core/sessionLoad.svelte.js';
	import { tick } from 'svelte';
	import { base } from '$app/paths';

	/** Yield to the browser so it can repaint (keeps spinner alive). */
	function yieldToUI() {
		return new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
	}

	/**
	 * Data rows whose field count differs from the first row's (the header row,
	 * or the first data row when there is none), over the whole text. Read the
	 * way the import reads it: blank lines skipped, `skipLines` dropped first.
	 * Streams row by row so a large file is never held as one big array.
	 */
	export function countRaggedRows(text, { delimiter = '', skipLines = 0 } = {}) {
		return countTextRows(text, { delimiter, skipLines }).ragged;
	}

	/**
	 * The data rows of a whole text as the import reads it (blank lines skipped,
	 * `skipLines` dropped, the header row not counted), and how many are ragged
	 * (see countRaggedRows). Counting lines instead overcounted a file that ends in a
	 * newline, and every blank line.
	 */
	export function countTextRows(text, { delimiter = '', skipLines = 0, hasHeader = true } = {}) {
		let expected = null;
		let ragged = 0;
		let rows = 0;
		Papa.parse(text ?? '', {
			header: false,
			skipEmptyLines: 'greedy',
			skipFirstNLines: skipLines,
			delimiter,
			step: (row) => {
				rows++;
				const n = row.data.length;
				if (expected == null) expected = n;
				else if (n !== expected) ragged++;
			}
		});
		return { rows: Math.max(0, rows - (hasHeader ? 1 : 0)), ragged };
	}

	/**
	 * Ragged rows in one PapaParse result (the URL preview, where the whole text
	 * is not at hand). With a header row PapaParse reports a FieldMismatch error
	 * per such row; without one, rows are arrays compared with the first.
	 */
	export function raggedRowsInResults(results, withHeader) {
		if (withHeader) {
			const rows = new Set(
				(results?.errors ?? []).filter((e) => e.type === 'FieldMismatch').map((e) => e.row)
			);
			return rows.size;
		}
		const data = results?.data ?? [];
		if (data.length === 0) return 0;
		const expected = data[0].length;
		return data.slice(1).filter((r) => r.length !== expected).length;
	}

	/**
	 * A parse error that means the file was not read. Two PapaParse warnings are not: ragged
	 * rows are read fine (ROB-30), and "UndetectableDelimiter" is what a single-column file
	 * gets (there is no delimiter in it to detect), which is read as that one column. The
	 * preview shows the columns, so a file that really has an unusual delimiter shows as one
	 * wide column and the Delimiter setting fixes it.
	 */
	function isFatalParseError(e) {
		if (e?.type === 'FieldMismatch') return false;
		if (e?.code === 'UndetectableDelimiter') return false;
		return true;
	}

	/** Rows shown in the preview table when a parse ran without a row limit. */
	export const AWD_PREVIEW_ROWS = 50;

	/**
	 * Cap the rows shown in the preview table.
	 *
	 * A cap of 0 means "no cap". PapaParse uses `preview: 0` for "read every
	 * row", and the AWD path reuses that same variable; treating the sentinel as
	 * a slice length silently emptied the preview (slice(0, 0) === []).
	 */
	export function limitPreviewRows(rows, cap) {
		if (!Array.isArray(rows)) return rows;
		if (!Number.isFinite(cap) || cap <= 0) return rows;
		return rows.length > cap ? rows.slice(0, cap) : rows;
	}

	/**
	 * Split an AWD data field into its numeric value and event-marker flag.
	 *
	 * AWD rows carry a trailing "M" when the participant pressed the event
	 * button, e.g. "300 , 4.94 M". Left in place the field stays a string, so
	 * the reading is lost from an otherwise numeric column.
	 */
	/**
	 * Label for the time `hours` after `first` (binning passes each bin's centre).
	 *
	 * `first` is always a dayjs instance (dayjs.utc), so this must use dayjs's
	 * API — an earlier version called Luxon's .plus()/.toFormat() here and threw
	 * on every binned import that had a time column.
	 *
	 * Emits the app's wire format ("DD MMM YYYY HH:mm:ss" — the same string
	 * formatTimeFromISO produces and the table editor parses back), so a binned
	 * time column reads the same as every other time column instead of showing a
	 * bare ISO-ish string. It round-trips through guessDateofArray.
	 */
	export function binTimeLabel(first, hours) {
		return first.add(hours, 'hour').format('DD MMM YYYY HH:mm:ss');
	}

	/**
	 * Column names for an AWD file's generated columns.
	 *
	 * AWD data rows are "activity , light": the second channel is the light (lux)
	 * sensor on the Actiwatch / MotionWatch devices that write this format. It
	 * was previously called "Marker", which named it after the trailing "M"
	 * event-button flag carried by individual rows (see splitAwdMarker) rather
	 * than after its own contents — the flag is a per-row marker, not a channel.
	 */
	export function awdColumnNames(sampleCols) {
		const names = ['DateTime', 'Activity'];
		const n = Number(sampleCols);
		if (!Number.isFinite(n)) return names;
		if (n >= 2) names.push('Light');
		for (let c = 2; c < n; c++) names.push(`Extra${c}`);
		return names;
	}

	/**
	 * Start instant of an AWD recording, from its header date + time lines.
	 *
	 * The header time is wall clock as written by the device: 24-hour ("12:00" is midday,
	 * "16:22:05") or 12-hour with AM / PM ("09:38:00 AM"); see parseAwdStartTime. It is
	 * anchored in UTC (the app's default display zone) rather than the machine's local zone;
	 * building it locally stored a midday start as the previous midnight in UTC, so the column
	 * read 00:00 for anyone east of Greenwich.
	 *
	 * Returns a dayjs (UTC) instance, or null if the date line is unusable.
	 * An unusable TIME line degrades to midnight of that date; awdTocsv then warns in the
	 * preview (awdStartWarning), because a silent midnight shifts every time in the record.
	 */
	export function awdStartInstant(dateStr, timeStr) {
		const date = String(dateStr ?? '').trim();
		let day = dayjs.utc(date, 'DD-MMM-YYYY', 'en', true);
		if (!day.isValid()) day = dayjs.utc(date, 'DD-MMM-YY', 'en', true);
		if (!day.isValid()) return null;

		const time = parseAwdStartTime(timeStr);
		if (!time) return day.startOf('day');
		return day.hour(time.hour).minute(time.minute).second(time.second).millisecond(0);
	}

	export function splitAwdMarker(field) {
		if (typeof field !== 'string') return { value: field, marked: false };
		const marked = /^\s*-?[\d.]*\d\s*M\s*$/i.test(field);
		const numeric = marked ? field.replace(/\s*M\s*$/i, '') : field;
		const n = Number(numeric);
		if (numeric.trim() !== '' && Number.isFinite(n)) return { value: n, marked };
		return { value: field, marked: false };
	}
	import { binOnSharedGrid } from '$lib/components/plotbits/helpers/wrangleData.js';
	import { isInvalidValue } from '$lib/utils/stats.js';
	import { awdEpochSeconds, parseAwdStartTime, awdStartWarning } from '$lib/utils/awdInterval.js';
	import { fetchAppAsset, describeAssetError } from '$lib/start/offline.js';
	import {
		deriveLabelsFromNames,
		hasReplicatePattern,
		detectLabelRow,
		extractRowAsLabels,
		stripRowFromColumns,
		labelRowDiffers
	} from '$lib/utils/importLabels.js';

	let importReady = $state(false);
	let hasHeader = $state(true);
	let headers = $state([]);
	let delimiter = $state('');
	let targetFile = $state();
	// Effective import kind of targetFile: 'csv' | 'awd' | 'excel'. Decided in
	// doPreview() from the extension (firm for .csv/.awd/.xlsx/…) or by content
	// sniffing for unknown extensions — see utils/fileTypeSniff.js. Every later
	// branch (parseFile, countRows, loadData, checkAdditionalHeaders) reads this
	// instead of re-checking the file NAME, so a wrong-extension file parses by
	// what it IS. ('json' never reaches here: doPreview routes session JSON to
	// the session loader and rejects data JSON before parsing.)
	let targetKind = $state('csv');
	// True when the kind could not be determined and we are ATTEMPTING csv as a
	// fallback; drives the "check the columns look right" warning / garbage error.
	let unknownFallback = $state(false);
	let warnedFallbackFor = null; // File we already warned about (re-previews must not re-toast)
	let previewIN = $state(50);
	// Preview cap remembered across the AWD double-pass, because `previewIN`
	// itself becomes PapaParse's "unlimited" (0) sentinel for the second pass.
	let awdPreviewCap = AWD_PREVIEW_ROWS;
	let previewDisplayStart = $state(1);
	let previewRowCount = $derived(parsedData ? parsedData[headers[0]]?.length || 0 : 0);
	// Whether the preview rows are only the start of the data (every file's rows counted).
	// A URL preview reads only its first rows, so a full preview may be all of it or not.
	let previewTruncated = $derived(
		isUrlMode
			? previewIN > 0 && previewRowCount >= previewIN
			: previewRowCount <
					(overlapRows ? overlapRows.data[overlapRows.columns[0]].length : totalRowCount)
	);
	let enspirePlateInfoRows = $derived(enspireMultiplatePayload?.plateInfoRows ?? 0);
	let enspireBinnedRows = $derived(enspireMultiplatePayload?.binnedRows ?? 0);
	let skipLines = $state(0);
	let sortBy = $state('__time__'); // sentinel: '__none__' | '__time__' | <column name>
	// Write-only today: every parse/fetch failure path below records its reason here,
	// but nothing reads it back out. Kept (rather than deleted) because removing it would
	// silently drop the reason strings the failure UI is meant to surface.
	// eslint-disable-next-line no-unused-vars
	let error = $state({});
	let parsedData = $state(null);
	let errorInfile = $state(false);
	// Why the last preview has nothing to import (an empty or header-only file),
	// or ''. Blocks Confirm Import and shows in the dialog (ROB-30).
	let emptyFileReason = $state('');
	// Rows with more or fewer fields than the header: they import (missing cells
	// empty, extra fields dropped) and the dialog says how many (ROB-30). Counted
	// over the whole file for a file; over the previewed rows for a URL.
	let raggedRows = $state(0);
	// Several files imported together: each file's own count, [{ name, count }] in selection
	// order (raggedRows is then the first file's). Empty for a single file or a URL.
	let raggedByFile = $state([]);
	let specialRecognised = $state(false);
	let awaitingPreview = $state(false);
	let awaitingLoad = $state(false);
	let awdMeta = $state(null); // { startMs, stepMs, count } for AWD time compression
	let awdMarkerCount = 0; // event-marker ("M") epochs seen in the last AWD parse
	// Why the AWD start date or time could not be read ('' when both were): shown in the preview.
	let awdHeaderWarning = $state('');
	let enspireMultiplatePayload = $state(null);
	let dataUrl = $state('');
	let isUrlMode = $state(false);

	// Tabbed source picker (mirrors LoadSessionModal): 'file' | 'url' | 'example'.
	let sourceMode = $state('file');
	// Example datasets are the `kind: 'dataset'` entries from the demo manifest
	// (e.g. the bundled "Test data" CSV), lazily fetched the first time the
	// Examples tab is opened.
	let exampleDatasets = $state([]);

	// Nineteen workflow datasets plus the sample one is a long flat list, so group them the way the
	// start screen groups its examples. Unknown groups sort last rather than disappearing.
	const EXAMPLE_GROUP_ORDER = [
		'Sample data',
		'Rhythm & circadian',
		'General statistics',
		'Reading the output'
	];
	const groupedExampleDatasets = $derived.by(() => {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local grouping map built and consumed inside this $derived; only the returned array is read
		const groups = new Map();
		for (const ds of exampleDatasets) {
			const g = ds.group ?? 'Other data';
			if (!groups.has(g)) groups.set(g, []);
			groups.get(g).push(ds);
		}
		const rank = (g) => {
			const i = EXAMPLE_GROUP_ORDER.indexOf(g);
			return i === -1 ? EXAMPLE_GROUP_ORDER.length : i;
		};
		return [...groups.entries()].sort((a, b) => rank(a[0]) - rank(b[0]));
	});
	let examplesRequested = $state(false);
	let examplesLoading = $state(false);
	let examplesError = $state('');

	function resolveDatasetUrl(url) {
		return /^https?:\/\//.test(url) ? url : `${base}/${url.replace(/^\//, '')}`;
	}

	async function ensureExampleDatasets() {
		if (examplesRequested) return;
		examplesRequested = true;
		examplesError = '';
		examplesLoading = true;
		try {
			const res = await fetchAppAsset(`${base}/sessions/demos/index.json`);
			const idx = await res.json();
			const all = Array.isArray(idx?.sessions) ? idx.sessions : [];
			exampleDatasets = all.filter(
				(s) => s.kind === 'dataset' || /\.(csv|tsv|txt)$/i.test(s.url || '')
			);
		} catch (err) {
			examplesError = describeAssetError(err).replace('Example sessions', 'Example data');
			examplesRequested = false; // allow retry on next tab visit
		} finally {
			examplesLoading = false;
		}
	}

	// Import a raw CSV/text dataset URL straight away — no preview/confirm step.
	// Reuses the URL preview path to detect columns/time-format, then commits
	// immediately. If the data needs attention (parse error / nothing importable),
	// falls back to opening the modal so the user can resolve it rather than the
	// import silently doing nothing. Shared by the Examples tab here and by the
	// Load-Session modal's dataset examples (via dataSourceActions).
	export async function importDatasetUrl(url) {
		dataUrl = url;
		await doPreviewFromURL();
		// A file whose day/month order nothing settles waits for the user to choose.
		if (importReady && !errorInfile && unsettledDateColumns().length === 0) {
			await confirmImport();
		} else {
			sourceMode = 'url';
			showImportModal = true;
		}
	}

	function loadExampleDataset(session) {
		return importDatasetUrl(resolveDatasetUrl(session.url));
	}

	// Switch to the Examples tab and (lazily) fetch the dataset list. This is a
	// module-scoped component (<script module>), so we can't use $effect — the
	// fetch is kicked off from the tab click instead.
	function showExamplesTab() {
		sourceMode = 'example';
		ensureExampleDatasets();
	}

	// Binning for large files
	const ROW_THRESHOLD = 15000;
	let totalRowCount = $state(0);
	// What the user set in the binning panel (null until they touch it). Their choice
	// stands for the rest of this modal session: a re-detected interval (a type
	// override, another file) changes only the suggestion, never what they chose.
	let binUserEnabled = $state(null);
	let binUserInterval = $state(null);
	// Whether this preview suggests binning at all (a file preview, not EnSpire or a URL).
	let binSuggested = $state(false);
	// The file's sampling interval in minutes: an AWD header states it; otherwise it
	// is the median gap of the time column binning will use, read from the preview
	// rows. null when there is no time column to read it from.
	let dataIntervalMin = $derived.by(() => {
		if (awdMeta) return awdMeta.stepMs / 60_000;
		const col = previewTimeColumn;
		if (col == null) return null;
		const fmt =
			columnTypeOverrides[col]?.timeFormat?.trim() || previewColumnTypes[col]?.detected.timeFormat;
		const timeFormat = Array.isArray(fmt) ? fmt[0] : fmt;
		const ms = detectionValues(col).map((v) =>
			typeof v === 'string' ? (parseUTCStrict(v, timeFormat)?.valueOf() ?? null) : null
		);
		return samplingIntervalMinutes(ms);
	});
	// The rows the import holds (every row of every file) decide it.
	let binDefault = $derived(defaultImportBinning(importRowCount, dataIntervalMin));
	let binningEnabled = $derived(binUserEnabled ?? (binSuggested && binDefault.enabled));
	let binIntervalMin = $derived(binUserInterval ?? binDefault.intervalMin);
	let estimatedBinnedRows = $derived(
		dataIntervalMin == null ? null : Math.ceil((importRowCount * dataIntervalMin) / binIntervalMin)
	);

	// Progress feedback
	let loadProgress = $state({ stage: '', detail: '' });

	let showImportModal = $state(false);

	let fileInput = $state();

	let buttonText = $derived(targetFile ? 'Change file' : 'Choose File');

	let selectedColumns = $state(new Set());

	// ─── Per-column type (UI-1) ────────────────────────────────────────────────
	// The preview shows each column's detected type (and time format), with a
	// selector to override it. columnTypeOverrides: header -> { choice, timeFormat? }
	// where choice is 'number' | 'category' | 'time' | 'epoch-s' | 'epoch-ms'. A
	// column without an entry is detected again on the FULL data at import.
	let columnTypeOverrides = $state({});

	// ─── Cell reading (STAT-16) ────────────────────────────────────────────────
	// Cells are typed by makeCellTyper, not PapaParse's dynamicTyping, which made
	// zone-qualified ISO timestamps into Date objects and has no decimal-comma mode.
	// decimalComma reads "10,5" as 10.5. It is switched on for the user when a
	// column is written that way and the fields are not comma-separated, and says
	// so; once the user sets it, their choice stands for this file.
	let decimalComma = $state(false);
	let decimalCommaTouched = false;
	let decimalCommaSuggestion = $state(null); // { columns: string[], example: string } | null
	// The field delimiter PapaParse used for the last preview (auto-detected or chosen).
	let lastDelimiter = '';
	// The URL the last URL preview read, so a re-preview of it keeps the user's choices.
	let lastPreviewedUrl = '';
	// The whole first sheet of an Excel preview as CSV, kept for the day/month scan.
	let excelCsv = null;

	/** PapaParse options that type each cell (see makeCellTyper). */
	function cellTyping(opts = { decimalComma }) {
		return { dynamicTyping: false, transform: makeCellTyper(opts) };
	}

	// ─── Day/month order (STAT-17) ─────────────────────────────────────────────
	// When every day value in the preview is 12 or less, "03/04/2024" could be
	// either date. The rest of the file is scanned for a value that settles it
	// (dateOrderSettled); when nothing does, the preview says so and asks, with the
	// browser locale's order as the default (dateOrderChoice holds the user's pick).
	// Read when each file is opened (resetPerFileReading), not once at load.
	let localeDateOrder = $state(localeDayMonthOrder());
	let dateOrderChoice = $state({}); // col -> 'day' | 'month'
	let dateOrderSettled = $state({}); // col -> { order, row, value }

	/** The day/month order to read a column with: settled, else chosen, else the locale's. */
	function dateOrderFor(col) {
		if (dateOrderSettled[col]) return dateOrderSettled[col].order;
		if (dateOrderChoice[col]) return dateOrderChoice[col];
		// A combined date+time column reads in its date column's order.
		const pair = dateTimePairs.find((p) => `${p.dateCol} ${p.timeCol}` === col);
		if (pair) return dateOrderFor(pair.dateCol);
		return localeDateOrder;
	}

	function setDateOrder(col, order) {
		dateOrderChoice = { ...dateOrderChoice, [col]: order };
	}

	// Errors that stop a preview or an import, shown in the modal (ROB-23).
	let importError = $state('');
	// Per-column counts of cells the last import read as missing in a number column.
	let lastImportWarnings = [];

	// ─── Detection samples for sparse columns ──────────────────────────────────
	// A column with fewer than MIN_PREVIEW_VALUES values in the preview rows (a
	// sensor that starts logging late leaves its first rows blank) is detected from
	// a larger sample read from the start of the file, so the preview does not call
	// a number column "Category" on the strength of a few blanks. The sample is the
	// raw text of each data row (row 0 is the first data row, as in parsedData),
	// typed in sampleValues so the decimal-comma setting applies to it too.
	// col -> { raw: string[], rows: number, wholeFile: boolean }
	let detectionSamples = $state({});
	// Rows read at most for a detection sample, so a huge file stays responsive.
	const DETECTION_SAMPLE_ROWS = 10_000;

	const sampleValues = $derived.by(() => {
		const typeCell = makeCellTyper({ decimalComma });
		const out = {};
		for (const [col, sample] of Object.entries(detectionSamples)) {
			out[col] = sample.raw.map((v) => (v == null ? null : typeCell(v)));
		}
		return out;
	});

	/** The values a column's type is detected from: its sample when it has one, else its preview rows. The picked label row is left out. */
	function detectionValues(col) {
		const vals = sampleValues[col] ?? parsedData?.[col] ?? [];
		return labelRowIndex == null ? vals : vals.filter((_, i) => i !== labelRowIndex);
	}

	/**
	 * Read a detection sample for every column with too few values in the preview
	 * rows (see detectionSamples). Stops once each has a preview's worth of values,
	 * or after DETECTION_SAMPLE_ROWS rows.
	 */
	async function sampleSparseColumns() {
		detectionSamples = {};
		if (!parsedData || enspireMultiplatePayload || targetKind === 'awd') return;
		const rows = parsedData[headers[0]]?.length ?? 0;
		// A preview shorter than its cap already holds every row.
		if (!(previewIN > 0 && rows >= previewIN)) return;
		if (targetKind === 'excel' && excelCsv == null) return;
		const sparse = headers.filter((c) => countValues(parsedData[c]) < MIN_PREVIEW_VALUES);
		if (sparse.length === 0) return;
		const want = Math.max(previewIN, MIN_PREVIEW_VALUES);
		const raw = sparse.map(() => []);
		const found = sparse.map(() => 0);
		let read = 0;
		let stopped = false;
		loadProgress = { stage: 'Parsing', detail: 'Reading further to detect column types…' };
		await tick();
		await scanFullColumns(sparse, (values) => {
			read++;
			values.forEach((v, k) => {
				raw[k].push(v ?? null);
				if (v != null && String(v).trim() !== '') found[k]++;
			});
			stopped = read >= DETECTION_SAMPLE_ROWS || found.every((n) => n >= want);
			return stopped;
		});
		detectionSamples = Object.fromEntries(
			sparse.map((c, k) => [c, { raw: raw[k], rows: read, wholeFile: !stopped }])
		);
	}

	// Detection on the preview rows, or a column's detection sample (the picked
	// label row excluded). Not computed while the full file loads: parsedData then
	// holds every row.
	const previewColumnTypes = $derived.by(() => {
		if (awaitingLoad || !parsedData) return {};
		const out = {};
		for (const col of headers) {
			const vals = detectionValues(col);
			const order = dateOrderFor(col);
			// The header is a hint for the Unix-time suggestion (epochHint).
			const detected = detectColumnType(vals, { order, name: col });
			const numeric = isNumericColumn(vals);
			const sample = detectionSamples[col];
			let dayMonth = null;
			if (detected.dayMonth) {
				const settled = dateOrderSettled[col];
				const ambiguous = detected.dayMonth.ambiguous && !settled;
				dayMonth = { ...detected.dayMonth, ambiguous, order, settled: settled ?? null };
				if (settled) {
					detected.timeFormat =
						settled.order === 'day' ? detected.dayMonth.dayFirst : detected.dayMonth.monthFirst;
				}
			}
			let previewVals = parsedData[col] ?? [];
			if (labelRowIndex != null) previewVals = previewVals.filter((_, i) => i !== labelRowIndex);
			out[col] = {
				detected,
				numeric,
				choices: typeChoicesFor(detected, numeric),
				dayMonth,
				nonNumeric: countNonNumeric(previewVals),
				// Rows the type was detected from when they go past the preview rows.
				sampledRows: sample ? sample.rows : null,
				// Whether the detection read every row of the file.
				wholeFile: sample ? sample.wholeFile : !(previewIN > 0 && previewVals.length >= previewIN)
			};
		}
		return out;
	});

	// The time column binning will use: the first column read as time, as
	// binParsedData picks it (epoch columns are not binned by time).
	const previewTimeColumn = $derived(
		headers.find(
			(col) =>
				(columnTypeOverrides[col]?.choice ?? previewColumnTypes[col]?.detected.type) === 'time'
		) ?? null
	);

	/** The first preview value of a column read in the given order, as "3 Apr 2024". */
	function dayMonthReading(col, fmt) {
		const first = detectionValues(col).find((v) => typeof v === 'string' && v.trim() !== '');
		const dt = first == null ? null : parseUTCStrict(first, fmt);
		return dt ? { value: first, text: dt.format('D MMM YYYY') } : null;
	}

	function setDecimalComma(on) {
		decimalComma = on;
		decimalCommaTouched = true;
		decimalCommaSuggestion = null;
		return reParse();
	}

	/**
	 * Switch decimal commas on for the user when a column is written with them
	 * (see decimalCommaColumns) and the file's fields are not comma-separated, and
	 * re-read the preview values the way the full import will read them.
	 */
	function maybeSuggestDecimalComma() {
		if (decimalComma || decimalCommaTouched || !parsedData) return;
		if (targetKind !== 'excel' && lastDelimiter === ',') return;
		// A sparse column's detection sample counts too (it is typed with commas off here).
		const seen = { ...parsedData, ...sampleValues };
		const columns = decimalCommaColumns(seen);
		if (columns.length === 0) return;
		// Show a value with a fractional part where there is one: "10,00 is read as 10"
		// does not show what the comma did.
		const readable = seen[columns[0]].filter((v) => parseDecimalComma(v) !== null);
		const example = readable.find((v) => !Number.isInteger(parseDecimalComma(v))) ?? readable[0];
		decimalComma = true;
		decimalCommaSuggestion = { columns, example };
		const next = {};
		for (const [col, values] of Object.entries(parsedData)) {
			next[col] = values.map((v) => parseDecimalComma(v) ?? v);
		}
		parsedData = next;
	}

	/**
	 * Every value of the given columns, as text, from the whole source (file,
	 * workbook or URL), stopping early once `onRow` returns true. Only the CSV-like
	 * sources: AWD times are generated and EnSpire never gets here.
	 */
	function scanFullColumns(cols, onRow) {
		const source = isUrlMode ? dataUrl.trim() : targetKind === 'excel' ? excelCsv : targetFile;
		const idx = cols.map((c) => headers.indexOf(c));
		let row = 0;
		return new Promise((resolve, reject) => {
			Papa.parse(source, {
				download: isUrlMode,
				header: false,
				dynamicTyping: false,
				skipEmptyLines: 'greedy',
				skipFirstNLines: skipLines,
				delimiter: targetKind === 'excel' ? ',' : delimiter,
				step: (results, parser) => {
					row++;
					if (hasHeader && row === 1) return;
					const dataRow = hasHeader ? row - 1 : row;
					const values = idx.map((i) => results.data[i]);
					if (onRow(values, dataRow)) parser.abort();
				},
				complete: () => resolve(),
				error: (err) => reject(err)
			});
		});
	}

	/**
	 * For each column whose preview rows read either way round, scan the rest of
	 * the file for a value that settles the day/month order (a day of 13 or more).
	 */
	async function settleDateOrders() {
		dateOrderSettled = {};
		if (!parsedData || enspireMultiplatePayload || targetKind === 'awd') return;
		const pending = Object.entries(previewColumnTypes)
			.filter(([, info]) => info.dayMonth?.ambiguous)
			.map(([col, info]) => ({ col, dm: info.dayMonth }));
		if (pending.length === 0) return;
		// A preview shorter than its cap already holds every row.
		const rows = parsedData[headers[0]]?.length ?? 0;
		if (previewIN > 0 && rows < previewIN) return;
		if (targetKind === 'excel' && excelCsv == null) return;
		const found = {};
		loadProgress = { stage: 'Parsing', detail: 'Checking the day and month order…' };
		await tick();
		await scanFullColumns(
			pending.map((p) => p.col),
			(values, dataRow) => {
				pending.forEach((p, k) => {
					if (found[p.col]) return;
					const hit = settleDayMonthOrder([values[k]], p.dm.dayFirst, p.dm.monthFirst);
					if (hit) found[p.col] = { order: hit.order, row: dataRow, value: hit.value };
				});
				return pending.every((p) => found[p.col]);
			}
		);
		dateOrderSettled = found;
	}

	/** Columns whose day/month order nothing in the file settles. */
	function unsettledDateColumns() {
		return Object.entries(previewColumnTypes)
			.filter(([col, info]) => info.dayMonth?.ambiguous && !columnTypeOverrides[col]?.timeFormat)
			.map(([col]) => col);
	}

	/** An error a user can act on, with the message the modal shows. */
	function readError(message) {
		return Object.assign(new Error(message), { userMessage: message });
	}

	/** What the modal says when a preview or an import fails. */
	function describeImportError(err) {
		if (err?.userMessage) return err.userMessage;
		const name = isUrlMode ? dataUrl.trim() : (targetFile?.name ?? 'the file');
		const detail = err?.message ?? String(err);
		if (!isUrlMode && targetKind === 'excel') {
			return (
				`Could not read "${name}" as an Excel workbook. The file may be damaged or only ` +
				`partly copied, or saved in the older .xls format, which AnCiR cannot read. Open it ` +
				`in Excel, save it as .xlsx or CSV, and try again. (${detail})`
			);
		}
		return `Could not read "${name}". (${detail})`;
	}

	/**
	 * Refuse a file that is not text before PapaParse turns its bytes into a
	 * table of garbage: text files never contain a NUL byte in their first 8 KB.
	 * (UTF-16 text does; the message says what to do about it.)
	 */
	async function assertTextFile(file) {
		const head = new Uint8Array(await file.slice(0, 8192).arrayBuffer());
		if (!head.includes(0)) return;
		throw readError(
			`"${file.name}" is not a text file (it contains binary data), so it cannot be read as ` +
				`CSV. If it is a spreadsheet, give it its .xlsx extension or save it as CSV; if it ` +
				`is text saved as UTF-16 ("Unicode text"), save it as UTF-8 CSV.`
		);
	}

	/** The label of a column's detected type in its type selector. */
	/** The text a column's type picker shows for `value` (sizes the picker to fit it). */
	function typeChoiceLabel(info, value) {
		const c = (info?.choices ?? []).find((x) => x.value === value);
		if (!c) return '';
		return value === info?.detected.type ? detectedOptionLabel(c, info) : c.label;
	}

	function detectedOptionLabel(choice, info) {
		if (!info.detected.empty) return `${choice.label} (detected)`;
		return info.wholeFile ? `${choice.label} (empty column)` : 'Decide on import';
	}

	/** A sampling interval in minutes as text: "15 min", "30 s", "1.5 h". */
	function formatInterval(minutes) {
		const round = (x) => Number(x.toPrecision(3)).toLocaleString();
		if (minutes < 1) return `${round(minutes * 60)} s`;
		if (minutes >= 120) return `${round(minutes / 60)} h`;
		return `${round(minutes)} min`;
	}

	function formatText(fmt) {
		if (Array.isArray(fmt)) return fmt.join(' | ');
		return fmt ? String(fmt) : '';
	}

	function setColumnTypeChoice(col, choice) {
		const info = previewColumnTypes[col];
		if (info && choice === info.detected.type) {
			// Back to the detected type: drop the override so the full data decides.
			const rest = { ...columnTypeOverrides };
			delete rest[col];
			columnTypeOverrides = rest;
		} else {
			columnTypeOverrides = { ...columnTypeOverrides, [col]: { choice } };
		}
		void refreshSingleTimeValues();
	}

	/** The first preview value read as the chosen epoch unit, e.g. "starts 01 Mar 2026 00:00:00". */
	function epochPreview(col, choice) {
		const first = detectionValues(col).find((v) => typeof v === 'number' && Number.isFinite(v));
		if (first == null) return '';
		const text = formatTimeFromUNIX(choice === 'epoch-s' ? first * 1000 : first);
		return text ? `starts ${text}` : '';
	}

	function setColumnTimeFormat(col, text) {
		columnTypeOverrides = { ...columnTypeOverrides, [col]: { choice: 'time', timeFormat: text } };
		void refreshSingleTimeValues();
	}

	// ─── Per-column time zone (STAT-18) ────────────────────────────────────────
	// columnTimeZones: header (or combined "date time" name) -> the zone the user picked.
	// Without a pick, a column whose text carries offsets is proposed the zone they show
	// (zoneSuggestions, said beside the picker), and any other column is 'utc', shown "As
	// written". Never guessed silently. One choice per column serves every file of a
	// multi-file import. The zone is stored on the column; for zone-less text it decides the
	// instants the text names (phase 3), so the import's sort and binning read it too.
	let columnTimeZones = $state({});

	/** The format a time column will be read with: the typed one, else the detected one. */
	function effectiveTimeFormat(col) {
		return (
			columnTypeOverrides[col]?.timeFormat?.trim() || previewColumnTypes[col]?.detected.timeFormat
		);
	}

	// The offsets each text time column carries, and the zone they point to (null: none).
	const zoneSuggestions = $derived.by(() => {
		const out = {};
		for (const col of headers) {
			if ((columnTypeOverrides[col]?.choice ?? previewColumnTypes[col]?.detected.type) !== 'time')
				continue;
			const fmt = effectiveTimeFormat(col);
			if (!formatHasOffset(fmt)) continue;
			out[col] = suggestImportZone(detectionValues(col), fmt);
		}
		return out;
	});

	/** The zone a time column is imported with. */
	function importZoneFor(col) {
		return (
			normalizeZone(columnTimeZones[col]) ?? normalizeZone(zoneSuggestions[col]?.zone) ?? UTC_ZONE
		);
	}

	function setImportZone(col, zone) {
		columnTimeZones = { ...columnTimeZones, [col]: zone };
	}

	// The zones read when Confirm Import was pressed (see confirmImport), or null.
	let importZones = null;

	/** The `timeZone` a new time column stores: null for 'utc', so the default saves as before. */
	function storedZoneFor(col) {
		const z = importZones ? (importZones[col] ?? UTC_ZONE) : importZoneFor(col);
		return z === UTC_ZONE ? null : z;
	}

	/**
	 * A time column's values as instants for the import's own sort and binning: `ms` is the
	 * text parsed as UTC (the wall clock, for zone-less text), in file order. Zone-less text
	 * with a zone is resolved there, as the column will be once imported (Column.getData), so
	 * rows are sorted by the moments they name and a logger's repeated hour keeps its order.
	 * @param {string} col
	 * @param {unknown} fmt the column's format
	 * @param {number[]} ms NaN for an unreadable value
	 */
	function importInstants(col, fmt, ms) {
		const zone = storedZoneFor(col);
		if (!zone || formatHasOffset(fmt)) return ms;
		const walls = ms.map((v) => (Number.isFinite(v) ? v : null));
		return resolveWallClocks(walls, zone).instants.map((v) => (v == null ? NaN : v));
	}

	/** The imported name of a combined date + time pair, given its date column. */
	function combinedNameOf(dateCol) {
		const p = dateTimePairs.find((d, j) => combinePairs.has(j) && d.dateCol === dateCol);
		return p ? `${dateCol} ${p.timeCol}` : dateCol;
	}

	/** The time frame of a column as it will be imported, for the preview's summary times. */
	function importFrameFor(col, fmt) {
		return { zone: importZoneFor(col), wall: !formatHasOffset(fmt) };
	}

	// ─── Per-column group/replicate labels (BioDare2 trace labels) ─────────────
	// columnLabels: header-col-name -> label string. labelRowIndex: the preview
	// data-row index (relative to parsedData, 0 = first data row) the user picked
	// as the label row; that row is excluded from imported data at load time.
	let columnLabels = $state({});
	let labelRowIndex = $state(null);
	let pickingLabelRow = $state(false); // true while the user clicks a row to use as labels
	let labelBulkText = $state(''); // text for "apply label to selected columns"
	let labelRowSuggestion = $state(null); // { rowIndex } when a label row is auto-detected
	// Offer the "derive from names" chip only when names show a replicate pattern.
	let namesLookLabelled = $derived(headers.length > 1 && hasReplicatePattern(headers));
	let anyLabelsSet = $derived(
		Object.values(columnLabels).some((v) => v && String(v).trim() !== '')
	);

	// Date+Time column combination
	let dateTimePairs = $state([]); // [{ dateCol, timeCol, dateFormat, timeFormat }]
	let combinePairs = $state(new Set()); // indices into dateTimePairs that the user wants to merge

	function normalizeMeridiemText(value) {
		if (value == null) return value;
		if (typeof value !== 'string') return value;
		return value.replace(/(^|[^A-Za-z])([aApP])\.?m\.?([^A-Za-z]|$)/g, (_, pre, ap, post) => {
			const isUpper = ap === ap.toUpperCase();
			const meridiem = ap.toLowerCase() === 'a' ? (isUpper ? 'AM' : 'am') : isUpper ? 'PM' : 'pm';
			return `${pre}${meridiem}${post}`;
		});
	}

	function parseUTCStrict(value, fmt) {
		const text = normalizeMeridiemText(String(value ?? '').trim());
		if (!text) return null;
		const normalized = normalizeTimeFormat(fmt);
		if (normalized) {
			const strict = parseTimeStrict(text, normalized);
			if (strict.isValid()) return strict;
		}
		const fallback = dayjs.utc(text);
		return fallback.isValid() ? fallback : null;
	}

	function classifyFormatKind(fmt) {
		if (!fmt || fmt === -1) return 'none';
		const normalized = normalizeTimeFormat(String(fmt));
		const tokenString = normalized.replace(/\[[^\]]*\]/g, '');
		const hasDateTokens = /Y|M|D|Q|Do|DDD|DDDD/.test(tokenString);
		const hasTimeTokens = /H|h|m|s|S|A|a|k/.test(tokenString);
		if (hasDateTokens && hasTimeTokens) return 'datetime';
		if (hasDateTokens) return 'date';
		if (hasTimeTokens) return 'time';
		return 'none';
	}

	/**
	 * Scan preview columns for date-only / time-only pairs that could be combined.
	 * A "date-only" format contains day/month/year tokens but no hour/minute.
	 * A "time-only" format contains hour/minute tokens but no day/month/year.
	 */
	function detectDateTimePairs() {
		dateTimePairs = [];
		combinePairs = new Set();
		if (!parsedData || headers.length < 2) return;

		const dateCols = [];
		const timeCols = [];

		for (const col of headers) {
			const sample = detectionValues(col);
			const nonEmpty = sample.filter((v) => String(v ?? '').trim() !== '').slice(0, 25);
			if (nonEmpty.length < 3) continue;

			const fmt = guessDateofArray(nonEmpty, { order: dateOrderFor(col) });
			if (fmt === -1 || !fmt || fmt.length === 0) continue;
			const fmtStr = String(fmt);
			const kind = classifyFormatKind(fmtStr);

			if (kind === 'date') {
				const valid = nonEmpty.filter((v) => parseUTCStrict(v, fmtStr)?.isValid()).length;
				if (valid >= Math.ceil(nonEmpty.length * 0.8)) {
					dateCols.push({ col, fmt: fmtStr });
				}
			} else if (kind === 'time') {
				const valid = nonEmpty.filter((v) => parseUTCStrict(v, fmtStr)?.isValid()).length;
				if (valid >= Math.ceil(nonEmpty.length * 0.8)) {
					timeCols.push({ col, fmt: fmtStr });
				}
			}
		}

		// Pair them up: for now, match in order (first date col with first time col, etc.)
		const pairCount = Math.min(dateCols.length, timeCols.length);
		for (let i = 0; i < pairCount; i++) {
			dateTimePairs.push({
				dateCol: dateCols[i].col,
				timeCol: timeCols[i].col,
				dateFormat: dateCols[i].fmt,
				timeFormat: timeCols[i].fmt
			});
			// Enable combination by default
			combinePairs = new Set([...combinePairs, i]); // reassign: not proxied inside $state
		}
	}

	// Update a pair's date/time column choice. Re-guesses the format string so
	// downstream metadata stays in sync with the user's manual selection.
	function updatePair(idx, field, value) {
		if (idx < 0 || idx >= dateTimePairs.length) return;
		const pair = { ...dateTimePairs[idx], [field]: value };
		const fmtField = field === 'dateCol' ? 'dateFormat' : 'timeFormat';
		const sample = parsedData?.[value];
		if (sample && sample.length) {
			const fmt = guessDateofArray(sample, { order: dateOrderFor(value) });
			pair[fmtField] = fmt && fmt !== -1 ? String(fmt) : '';
		} else {
			pair[fmtField] = '';
		}
		dateTimePairs[idx] = pair;
		void refreshSingleTimeValues();
	}

	// Append a fresh pair, picking sensible defaults from unused headers.
	function addPair() {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local lookup set built and consumed inside this function; never read reactively
		const used = new Set();
		for (const p of dateTimePairs) {
			if (p.dateCol) used.add(p.dateCol);
			if (p.timeCol) used.add(p.timeCol);
		}
		const free = headers.filter((h) => !used.has(h));
		const dateCol = free[0] ?? headers[0] ?? '';
		const timeCol = free[1] ?? headers[1] ?? headers[0] ?? '';
		const newIdx = dateTimePairs.length;
		dateTimePairs = [...dateTimePairs, { dateCol, timeCol, dateFormat: '', timeFormat: '' }];
		// Re-guess formats based on actual sample data.
		updatePair(newIdx, 'dateCol', dateCol);
		updatePair(newIdx, 'timeCol', timeCol);
		// Enabled by default — adding a pair implies the user wants to merge it.
		combinePairs = new Set([...combinePairs, newIdx]);
	}

	// Remove a pair and shift any larger indices in the combine-set.
	function removePair(idx) {
		dateTimePairs = dateTimePairs.filter((_, i) => i !== idx);
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- assigned wholesale to the $state holder combinePairs; the reassignment is what drives reactivity (a Set inside $state is not proxied)
		const next = new Set();
		for (const i of combinePairs) {
			if (i < idx) next.add(i);
			else if (i > idx) next.add(i - 1);
		}
		combinePairs = next;
		void refreshSingleTimeValues();
	}

	/**
	 * Merge date+time column pairs in the given data object.
	 * Returns a new data object with combined columns replacing the originals.
	 */
	function applyDateTimeCombination(data) {
		if (combinePairs.size === 0) return data;

		const result = { ...data };
		for (const idx of combinePairs) {
			const pair = dateTimePairs[idx];
			if (!result[pair.dateCol] || !result[pair.timeCol]) continue;

			const combinedName = `${pair.dateCol} ${pair.timeCol}`;
			const combinedValues = result[pair.dateCol].map((d, i) => {
				const dateStr = String(d ?? '').trim();
				const timeStr = String(result[pair.timeCol]?.[i] ?? '').trim();
				if (!dateStr || !timeStr) return dateStr || timeStr || '';
				return `${dateStr} ${timeStr}`;
			});

			// Insert combined column at the position of the date column, remove both originals
			const newResult = {};
			for (const key of Object.keys(result)) {
				if (key === pair.dateCol) {
					newResult[combinedName] = combinedValues;
				} else if (key === pair.timeCol) {
					// skip - merged into combined
				} else {
					newResult[key] = result[key];
				}
			}
			// Update result for next iteration
			Object.keys(result).forEach((k) => delete result[k]);
			Object.assign(result, newResult);
		}
		return result;
	}

	// Replace existing columns mode
	let replaceMode = $state(false);
	let columnMappings = $state({}); // { importColName: existingColId | null }

	/**
	 * Build the list of existing columns for the replace dropdown.
	 * Labels prefer the owning Group's name when the column was absorbed; otherwise
	 * bare column name. Returns [{ label, id, name }].
	 */
	function getExistingColumnOptions() {
		const out = [];
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local lookup built and consumed inside this function; never read reactively
		const colToGroupName = new Map();
		for (const g of core.groups ?? []) {
			for (const cid of g.sourceColumnIds ?? []) {
				colToGroupName.set(cid, g.name);
			}
		}
		for (const col of core.data ?? []) {
			const groupName = colToGroupName.get(col.id);
			out.push({
				label: groupName ? `${groupName} : ${col.name}` : col.name,
				id: col.id,
				name: col.name
			});
		}
		return out;
	}

	/**
	 * Get the effective column names for mapping, considering date+time combine.
	 * Returns an array of { name, isOriginal } where combined columns use the merged name.
	 */
	function getEffectiveImportColumns() {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local lookup built and consumed inside this function; never read reactively
		const combinedDateCols = new Set();
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local lookup built and consumed inside this function; never read reactively
		const combinedTimeCols = new Set();
		for (const idx of combinePairs) {
			const pair = dateTimePairs[idx];
			combinedDateCols.add(pair.dateCol);
			combinedTimeCols.add(pair.timeCol);
		}

		const result = [];
		for (const col of headers) {
			if (!selectedColumns.has(col)) continue;
			if (combinedTimeCols.has(col)) continue; // skip; merged into date col
			if (combinedDateCols.has(col)) {
				// Find the pair and use combined name
				const pairIdx = [...combinePairs].find((i) => dateTimePairs[i].dateCol === col);
				if (pairIdx !== undefined) {
					const pair = dateTimePairs[pairIdx];
					result.push(`${pair.dateCol} ${pair.timeCol}`);
				} else {
					result.push(col);
				}
			} else {
				result.push(col);
			}
		}
		return result;
	}

	/**
	 * Auto-suggest mappings: match import column names to existing column names (case-insensitive).
	 */
	function autoSuggestMappings() {
		const existing = getExistingColumnOptions();
		const effectiveCols = getEffectiveImportColumns();
		const newMappings = {};
		for (const colName of effectiveCols) {
			const match = existing.find((e) => e.name.toLowerCase() === colName.toLowerCase());
			newMappings[colName] = match ? match.id : null;
		}
		columnMappings = newMappings;
	}

	// Derived sets for combined columns (used in preview table)
	let combinedTimeCols = $derived(new Set([...combinePairs].map((i) => dateTimePairs[i]?.timeCol)));
	let combinedDateCols = $derived(new Set([...combinePairs].map((i) => dateTimePairs[i]?.dateCol)));
	let existingColumnOptions = $derived(replaceMode ? getExistingColumnOptions() : []);

	// Multi-file concatenation support
	let targetFiles = $state([]); // All selected files
	let extraFileErrors = $state([]); // Fatal errors only (AWD mix, parse failure, no common cols)
	let checkingHeaders = $state(false); // True while validating additional file headers
	let commonColumns = $state([]); // Columns present in ALL files (intersection)
	let mismatchedColumns = $state([]); // [{ column, missingFrom: [filenames] }]

	// ─── Overlapping times across files, and the preview summary ───────────────
	// Daily exports often run past midnight into the next file's day, so the same
	// time appears in two files. The preview reads every file in full (their common
	// columns) to find those times and says so; the import keeps every row (David,
	// 2026-10-17: "import data simply imports the data (without merging)").
	// [{ name, data }] in file order, raw: never mutated, replaced wholesale.
	let overlapFiles = $state.raw([]);
	let addSourceColumn = $state(false);
	// One file: the raw text of its time column(s) over the whole file, read for the
	// summary's first and last time. { key, values: { col: string[] } } | null
	let singleTimeValues = $state.raw(null);
	let singleTimeScanKey = null; // the key being (or last) read, so a read is not repeated
	// The source-file column's name (or null), frozen when Confirm Import is pressed.
	let importSourceColumn = null;

	/** The column a row's time is read from: what the preview shows as time, as the import's sort reads it. */
	function isTimeChoice(col) {
		const choice = columnTypeOverrides[col]?.choice ?? previewColumnTypes[col]?.detected.type;
		return choice === 'time' || choice === 'epoch-s' || choice === 'epoch-ms';
	}

	// How each row's time is read: a combined date + time pair, else the first column
	// shown as time (or Unix time). Null when the files have no time column.
	const overlapTimeSpec = $derived.by(() => {
		const usable = (c) =>
			headers.includes(c) && (targetFiles.length < 2 || commonColumns.includes(c));
		for (const idx of combinePairs) {
			const p = dateTimePairs[idx];
			if (p && p.dateCol !== p.timeCol && usable(p.dateCol) && usable(p.timeCol)) {
				return {
					kind: 'pair',
					dateCol: p.dateCol,
					timeCol: p.timeCol,
					column: `${p.dateCol} ${p.timeCol}`
				};
			}
		}
		for (const col of headers) {
			if (!usable(col) || !isTimeChoice(col)) continue;
			const ov = columnTypeOverrides[col];
			if (ov?.choice === 'epoch-s' || ov?.choice === 'epoch-ms') {
				return { kind: ov.choice, col, column: col };
			}
			return { kind: 'time', col, column: col, format: ov?.timeFormat?.trim() || null };
		}
		return null;
	});

	/** The columns a time spec reads. */
	function specColumns(spec) {
		return spec.kind === 'pair' ? [spec.dateCol, spec.timeCol] : [spec.col];
	}

	/** The text a spec reads the time from, per row of `data` (a date + time pair joined as the import joins it). */
	function specValues(spec, data) {
		if (spec.kind !== 'pair') return data[spec.col] ?? [];
		const dates = data[spec.dateCol] ?? [];
		const times = data[spec.timeCol] ?? [];
		return dates.map((d, i) => {
			const ds = String(d ?? '').trim();
			const ts = String(times[i] ?? '').trim();
			return ds && ts ? `${ds} ${ts}` : ds || ts;
		});
	}

	/**
	 * One file's times as instants (epoch ms, NaN when unreadable). The format is
	 * guessed per file, so files written in different formats still match.
	 */
	function instantsOf(spec, values) {
		if (spec.kind === 'epoch-s' || spec.kind === 'epoch-ms') {
			const scale = spec.kind === 'epoch-s' ? 1000 : 1;
			return values.map((v) => {
				if (v == null || (typeof v === 'string' && v.trim() === '')) return NaN;
				const n = typeof v === 'number' ? v : Number(v);
				return Number.isFinite(n) ? n * scale : NaN;
			});
		}
		const guessed = spec.format || guessDateofArray(values, { order: dateOrderFor(spec.column) });
		const fmt = guessed && guessed !== -1 && guessed.length > 0 ? guessed : null;
		return values.map((v) => parseUTCStrict(v, fmt)?.valueOf() ?? NaN);
	}

	/** Every row's instant over files concatenated in `data`, with `lengths` rows per file. */
	function concatenatedInstants(spec, data, lengths) {
		const all = specValues(spec, data);
		const out = [];
		let start = 0;
		for (const n of lengths) {
			const part = instantsOf(spec, all.slice(start, start + n));
			for (const t of part) out.push(t);
			start += n;
		}
		return out;
	}

	/** Columns whose values are compared at a shared time: the selected, non-time ones. */
	function overlapCompareColumns(spec, columns) {
		const timeCols = new Set(spec ? specColumns(spec) : []);
		return columns.filter((c) => selectedColumns.has(c) && !timeCols.has(c) && !isTimeChoice(c));
	}

	// Multi-file: every file's rows (the picked label row removed from each),
	// concatenated, with each row's file and instant.
	const overlapRows = $derived.by(() => {
		if (awaitingLoad || overlapFiles.length < 2) return null;
		const files =
			labelRowIndex == null
				? overlapFiles
				: overlapFiles.map((f) => ({ ...f, data: stripRowFromColumns(f.data, labelRowIndex) }));
		const columns = Object.keys(files[0].data);
		const lengths = files.map((f) => f.data[columns[0]]?.length ?? 0);
		const data = {};
		for (const c of columns) data[c] = files.flatMap((f) => f.data[c] ?? []);
		const fileOf = lengths.flatMap((n, i) => Array(n).fill(i));
		const spec = overlapTimeSpec;
		const times = spec ? concatenatedInstants(spec, data, lengths) : null;
		return { names: files.map((f) => f.name), columns, lengths, data, fileOf, times, spec };
	});

	// What the preview reports about times shared between files (null when none are).
	const overlapReport = $derived.by(() => {
		const o = overlapRows;
		if (!o?.times) return null;
		const report = findTimeOverlaps({
			times: o.times,
			fileOf: o.fileOf,
			data: o.data,
			compareColumns: overlapCompareColumns(o.spec, o.columns)
		});
		return report.times > 0 ? { ...report, timeColumn: o.spec.column } : null;
	});

	// The preview's note about those times (information only), or null.
	const overlapNote = $derived(describeOverlapNote(overlapReport));

	// The rows the import will hold before binning: every row of every file.
	const importRowCount = $derived.by(() => {
		// A picked label row is not data (it is removed from each file on import).
		if (!overlapRows) return Math.max(0, totalRowCount - (labelRowIndex == null ? 0 : 1));
		return overlapRows.lengths.reduce((a, b) => a + b, 0);
	});

	// The first and last time of the whole import (every file, every row), or null.
	const previewTimeRange = $derived.by(() => {
		const spec = overlapTimeSpec;
		if (!spec) return null;
		if (overlapRows) {
			const r = overlapRows.times && timeRange(overlapRows.times);
			return r ? { column: spec.column, ...r } : null;
		}
		const key = JSON.stringify(specColumns(spec));
		if (!singleTimeValues || singleTimeValues.key !== key) return null;
		const values = specValues(spec, singleTimeValues.values);
		const r = timeRange(instantsOf(spec, values));
		return r ? { column: spec.column, ...r } : null;
	});

	/** The summary column's frame (zone chosen above; wall clock unless the text has offsets). */
	function summaryFrame() {
		const spec = overlapTimeSpec;
		if (!spec) return null;
		if (spec.kind === 'epoch-s' || spec.kind === 'epoch-ms') {
			return { zone: importZoneFor(spec.column), wall: false };
		}
		const fmt = spec.kind === 'time' ? (spec.format ?? effectiveTimeFormat(spec.col)) : '';
		return importFrameFor(spec.column, fmt);
	}
	/** A summary time as the app will show it (the column's zone, or "Show times in"). */
	function summaryTime(ms) {
		return formatTimeFromUNIX(ms, summaryFrame());
	}
	function displayZoneName() {
		const frame = summaryFrame();
		const asWritten = frame && frame.wall && !getLegacyZone() && getShowTimesIn() === COLUMN_ZONE;
		// Shown in parentheses, so a fixed offset reads "UTC+13:00", not "UTC+13:00 (fixed)".
		const bare = { bare: true };
		if (asWritten) {
			return frame.zone === UTC_ZONE ? 'as written' : `as written, ${zoneLabel(frame.zone, bare)}`;
		}
		return shownZoneLabel(frame, bare);
	}

	// ─── Daylight-saving hint and zone prompt (phase 3; plan 3.3 points 3 and 6) ────────
	// Hints only: each says what it saw and offers one button; nothing is set by itself.

	/** The summary time column's wall clocks (its zone-less text read as UTC), or null. */
	function summaryWalls() {
		const spec = overlapTimeSpec;
		if (!spec || spec.kind === 'epoch-s' || spec.kind === 'epoch-ms') return null;
		const fmt = spec.kind === 'time' ? (spec.format ?? effectiveTimeFormat(spec.col)) : '';
		if (spec.kind === 'time' && formatHasOffset(fmt)) return null;
		if (overlapRows) return overlapRows.times ?? null;
		const key = JSON.stringify(specColumns(spec));
		if (!singleTimeValues || singleTimeValues.key !== key) return null;
		return instantsOf(spec, specValues(spec, singleTimeValues.values));
	}

	function changeDate(change, zone) {
		return wallClockDayjs(change.at, zone).format('D MMM YYYY');
	}
	function changeLength(change) {
		const m = Math.abs(change.after - change.before);
		return m === 60 ? 'an hour' : `${m} minutes`;
	}

	// "These times look like they follow daylight saving in X": a zone-less column left as
	// written whose clock skips or repeats exactly at a change of this computer's zone. Or,
	// for a column set to a zone with daylight saving, "runs straight through the change":
	// a fixed offset (the zone's standard time) is offered instead.
	const dstHint = $derived.by(() => {
		const spec = overlapTimeSpec;
		const walls = spec ? summaryWalls() : null;
		if (!walls) return null;
		const column = spec.column;
		const zone = importZoneFor(column);
		if (zone === UTC_ZONE) {
			const mine = localZone();
			if (mine === UTC_ZONE || isFixedOffset(mine)) return null;
			const h = dstPatternHint(walls, mine);
			if (h?.kind !== 'follows') return null;
			const what =
				h.change.after > h.change.before
					? `the clock skips ${changeLength(h.change)}`
					: `the clock steps back ${changeLength(h.change)}`;
			return {
				column,
				zone: mine,
				text: `These times look like they follow daylight saving in ${mine}: ${what} at the change on ${changeDate(h.change, mine)}. Set the zone?`,
				button: `Use ${mine}`
			};
		}
		if (isFixedOffset(zone)) return null;
		const h = dstPatternHint(walls, zone);
		if (h?.kind !== 'fixed') return null;
		const standard = formatFixedOffset(Math.min(h.change.before, h.change.after));
		return {
			column,
			zone: standard,
			text: `These times run straight through the daylight-saving change in ${zone} on ${changeDate(h.change, zone)}, so the logger may not follow daylight saving. Try a fixed offset?`,
			button: `Use UTC${standard}`
		};
	});

	// "Other time columns are in X": the session already has time columns in a real zone and
	// this one is left as written. Gone once the user picks a zone for it (UTC included).
	const zonePrompt = $derived.by(() => {
		const spec = overlapTimeSpec;
		if (!spec || isUrlMode) return null;
		const column = spec.column;
		if (columnTimeZones[column] != null || importZoneFor(column) !== UTC_ZONE) return null;
		if (spec.kind === 'time' && formatHasOffset(spec.format ?? effectiveTimeFormat(spec.col))) {
			return null;
		}
		const zones = [];
		for (const c of core.data ?? []) {
			if (!ownsTimeZone(c)) continue;
			const z = normalizeZone(c.timeZone);
			if (z && z !== UTC_ZONE && !zones.includes(z)) zones.push(z);
		}
		if (zones.length === 0) return null;
		const label = zoneLabel(zones[0], { bare: true });
		return {
			column,
			zone: zones[0],
			text: `Other time columns in this session are in ${label}. Are the times in "${column}" in that zone too?`,
			button: `Use ${label}`
		};
	});

	/**
	 * Multi-file: read every file in full (their common columns) for the overlap
	 * check. Runs while the header check holds Confirm Import back.
	 */
	async function readFilesForOverlap() {
		overlapFiles = [];
		if (targetFiles.length < 2 || targetKind === 'awd' || enspireMultiplatePayload) return;
		if (extraFileErrors.length > 0 || commonColumns.length === 0) return;
		const out = [];
		try {
			for (const [i, file] of targetFiles.entries()) {
				loadProgress = {
					stage: 'Parsing',
					detail: `Checking times in file ${i + 1} of ${targetFiles.length}`
				};
				const data = await parseAdditionalFileData(file);
				const common = {};
				for (const c of commonColumns) common[c] = data[c] ?? [];
				out.push({ name: file.name, data: common });
			}
		} catch (err) {
			// The import reads the files again and reports a file it cannot read.
			console.warn('Overlap check could not read every file:', err);
			return;
		}
		overlapFiles = out;
	}

	/**
	 * One file: read its time column(s) over the whole file for the summary's first
	 * and last time. Called after the preview and whenever the time column changes.
	 */
	async function refreshSingleTimeValues() {
		const spec = overlapTimeSpec;
		if (!spec || targetFiles.length !== 1 || isUrlMode) return;
		if (targetKind !== 'csv' && !(targetKind === 'excel' && excelCsv != null)) return;
		const cols = specColumns(spec);
		const key = JSON.stringify(cols);
		if (singleTimeScanKey === key) return;
		singleTimeScanKey = key;
		const values = Object.fromEntries(cols.map((c) => [c, []]));
		try {
			await scanFullColumns(cols, (row) => {
				row.forEach((v, k) => values[cols[k]].push(v ?? null));
				return false;
			});
		} catch (err) {
			console.warn('Could not read the time column for the summary:', err);
			return;
		}
		if (singleTimeScanKey === key) singleTimeValues = { key, values };
	}

	/** A name for the source-file column that no imported column already has. */
	function sourceColumnName() {
		const taken = new Set(headers);
		let name = 'Source file';
		for (let n = 2; taken.has(name); n++) name = `Source file (${n})`;
		return name;
	}

	function resetValues() {
		sourceMode = 'file';
		parsedData = null;
		importReady = false;
		hasHeader = true;
		delimiter = '';
		targetFile = null;
		targetFiles = [];
		targetKind = 'csv';
		unknownFallback = false;
		warnedFallbackFor = null;
		previewIN = 50;
		previewDisplayStart = 1;
		skipLines = 0;
		sortBy = '__time__';
		errorInfile = false;
		emptyFileReason = '';
		raggedRows = 0;
		error = {};
		specialRecognised = false;
		loadProgress = { stage: '', detail: '' };
		awdMeta = null;
		awdHeaderWarning = '';
		enspireMultiplatePayload = null;
		totalRowCount = 0;
		binUserEnabled = null;
		binUserInterval = null;
		binSuggested = false;
		// Reassign, don't mutate: $state() does NOT deep-proxy a built-in Set, so `.clear()`
		// never notifies the template reads below (the column list + the disabled Import button).
		selectedColumns = new Set();
		columnLabels = {};
		columnTypeOverrides = {};
		columnTimeZones = {};
		labelRowIndex = null;
		pickingLabelRow = false;
		labelBulkText = '';
		labelRowSuggestion = null;
		dateTimePairs = [];
		combinePairs = new Set();
		replaceMode = false;
		columnMappings = {};
		extraFileErrors = [];
		checkingHeaders = false;
		commonColumns = [];
		mismatchedColumns = [];
		dataUrl = '';
		isUrlMode = false;
		lastPreviewedUrl = '';
		addSourceColumn = false;
		resetPerFileReading();
	}

	// ─── Label capture helpers ─────────────────────────────────────────────────

	/** Capture the given preview row as per-column labels and mark it for
	 * exclusion from the imported data. rowIdx is relative to parsedData. */
	function pickLabelRow(rowIdx) {
		if (!parsedData) return;
		columnLabels = extractRowAsLabels(parsedData, headers, rowIdx);
		labelRowIndex = rowIdx;
		pickingLabelRow = false;
		labelRowSuggestion = null;
	}

	/** Fill labels by stripping trailing replicate tokens from column names. */
	function applyDeriveLabelsFromNames() {
		columnLabels = deriveLabelsFromNames(headers);
		// Deriving from names does not consume a data row.
		labelRowIndex = null;
		labelRowSuggestion = null;
	}

	/** Apply one label to every currently-selected column. */
	function applyLabelToSelected() {
		const text = labelBulkText.trim();
		const next = { ...columnLabels };
		for (const col of selectedColumns) next[col] = text;
		columnLabels = next;
	}

	/** Clear all captured labels and any picked label row. */
	function clearLabels() {
		columnLabels = {};
		labelRowIndex = null;
		pickingLabelRow = false;
	}

	/** After a fresh preview, offer a label-row suggestion when the first data
	 * row looks like trace labels — but only if the user hasn't already set
	 * labels or picked a row. Never applies silently. */
	function maybeSuggestLabelRow() {
		labelRowSuggestion = null;
		if (labelRowIndex != null || anyLabelsSet) return;
		const hit = detectLabelRow(parsedData, headers);
		if (hit) labelRowSuggestion = { rowIndex: hit.rowIndex };
	}

	function stripCsvValue(v) {
		return String(v ?? '')
			.trim()
			.replace(/^="?/, '')
			.replace(/"?$/, '');
	}

	function parseMaybeNumber(v) {
		const s = stripCsvValue(v);
		if (!s) return null;
		const n = Number(s);
		return Number.isFinite(n) ? n : null;
	}

	function parseEnspireDateTimeMs(v) {
		const s = normalizeMeridiemText(stripCsvValue(v));
		if (!s) return null;
		const formats = [
			'D/M/YYYY h:mm:ss A',
			'DD/MM/YYYY h:mm:ss A',
			'D/M/YYYY H:mm:ss',
			'DD/MM/YYYY H:mm:ss',
			'M/D/YYYY h:mm:ss A',
			'MM/DD/YYYY h:mm:ss A',
			'M/D/YYYY H:mm:ss',
			'YYYY-MM-DD H:mm:ss',
			'YYYY-MM-DD h:mm:ss A',
			'YYYY-MM-DDTHH:mm:ss'
		];
		for (const f of formats) {
			const dt = parseTimeStrict(s, f);
			if (dt.isValid()) return dt.valueOf();
		}
		const fallback = dayjs.utc(s);
		return fallback.isValid() ? fallback.valueOf() : null;
	}

	function median(nums) {
		if (!nums || nums.length === 0) return null;
		const sorted = [...nums].sort((a, b) => a - b);
		const mid = Math.floor(sorted.length / 2);
		if (sorted.length % 2 === 0) {
			return (sorted[mid - 1] + sorted[mid]) / 2;
		}
		return sorted[mid];
	}

	function parseEnspireMultiplateRows(rows) {
		const cell = (r, i) => String(r?.[i] ?? '').trim();
		const isBlankRow = (r) => !r || r.every((c) => String(c ?? '').trim() === '');

		// Find the plate info header row; locate "Measurement date" column dynamically
		const plateHeaderIdx = rows.findIndex(
			(r) =>
				cell(r, 0) === 'Plate' &&
				cell(r, 1) === 'Repeat' &&
				r.some((c) =>
					String(c ?? '')
						.toLowerCase()
						.includes('measurement date')
				)
		);
		if (plateHeaderIdx < 0) return null;

		const plateHeaderRow = rows[plateHeaderIdx];
		const measurementDateColIdx = plateHeaderRow.findIndex((c) =>
			String(c ?? '')
				.toLowerCase()
				.includes('measurement date')
		);

		// Temperature columns follow the date column
		const insideStartIdx = measurementDateColIdx + 1;
		const insideEndIdx = measurementDateColIdx + 2;
		const ambientStartIdx = measurementDateColIdx + 3;
		const ambientEndIdx = measurementDateColIdx + 4;

		const plateRows = [];
		for (let i = plateHeaderIdx + 1; i < rows.length; i++) {
			const r = rows[i];
			if (isBlankRow(r)) break;
			const plate = Number(cell(r, 0));
			const repeat = Number(cell(r, 1));
			if (!Number.isFinite(plate) || !Number.isFinite(repeat)) break;

			plateRows.push({
				plate,
				repeat,
				time: stripCsvValue(cell(r, measurementDateColIdx)),
				insideStart: parseMaybeNumber(cell(r, insideStartIdx)),
				insideEnd: parseMaybeNumber(cell(r, insideEndIdx)),
				ambientStart: parseMaybeNumber(cell(r, ambientStartIdx)),
				ambientEnd: parseMaybeNumber(cell(r, ambientEndIdx))
			});
		}
		if (plateRows.length === 0) return null;

		const wellHeaderIndices = [];
		for (let i = 0; i < rows.length; i++) {
			if (cell(rows[i], 0) === 'Well' && cell(rows[i], 1) === 'Repeat') {
				wellHeaderIndices.push(i);
			}
		}
		if (wellHeaderIndices.length === 0) return null;

		const firstWellHeader = rows[wellHeaderIndices[0]];
		const repeatLabels = firstWellHeader
			.slice(2)
			.map((x) => Number(String(x ?? '').trim()))
			.filter((x) => Number.isFinite(x));
		if (repeatLabels.length === 0) return null;

		const plateSet = new Set(plateRows.map((r) => r.plate));
		const plateOrder = [...plateSet].sort((a, b) => a - b);

		// Auto-detect the date/time format from the plate info time strings
		const timeStrings = plateRows.map((r) => r.time).filter((s) => s && s.length > 0);
		const detectedTimeFmt = timeStrings.length > 0 ? guessDateofArray(timeStrings) : null;

		/** Parse a single time string → ms. Uses detected format first, then hardcoded fallbacks. */
		function parsePlateTimeMs(v) {
			const s = normalizeMeridiemText(stripCsvValue(v));

			if (!s) return null;
			if (detectedTimeFmt && detectedTimeFmt !== -1 && detectedTimeFmt.length > 0) {
				const normalized = normalizeTimeFormat(detectedTimeFmt);
				if (normalized) {
					const dt = parseTimeStrict(s, normalized);
					if (dt.isValid()) return dt.valueOf();
				}
				// Non-strict attempt with detected format
				const dt2 = dayjs.utc(s, normalizeTimeFormat(detectedTimeFmt));
				if (dt2.isValid()) return dt2.valueOf();
			}
			// Fall through to parseEnspireDateTimeMs hardcoded formats
			return parseEnspireDateTimeMs(v);
		}

		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local per-parse accumulator inside this plate-reader helper; never read reactively
		const repeatWindows = new Map();
		for (const r of plateRows) {
			const ms = parsePlateTimeMs(r.time);
			if (!Number.isFinite(ms)) continue;
			const existing = repeatWindows.get(r.repeat);
			if (!existing) {
				repeatWindows.set(r.repeat, { min: ms, max: ms });
			} else {
				existing.min = Math.min(existing.min, ms);
				existing.max = Math.max(existing.max, ms);
			}
		}

		const timeStartsMs = [];
		const widths = [];
		for (const rep of repeatLabels) {
			const w = repeatWindows.get(rep);
			if (!w) {
				timeStartsMs.push(null);
				continue;
			}
			timeStartsMs.push(w.min);
			if (Number.isFinite(w.min) && Number.isFinite(w.max) && w.max > w.min) {
				widths.push(w.max - w.min);
			}
		}
		const timeBinWidthMs = median(widths) ?? 60 * 60 * 1000;
		const validStarts = timeStartsMs.filter((x) => Number.isFinite(x));
		const timeOriginMs = validStarts.length > 0 ? Math.min(...validStarts) : null;
		const timeStartsHours = timeStartsMs.map((x) =>
			Number.isFinite(x) && Number.isFinite(timeOriginMs) ? (x - timeOriginMs) / 3600000 : null
		);

		const wellValueColumns = {};
		for (let chunkIdx = 0; chunkIdx < wellHeaderIndices.length; chunkIdx++) {
			const start = wellHeaderIndices[chunkIdx] + 1;
			const end =
				chunkIdx < wellHeaderIndices.length - 1 ? wellHeaderIndices[chunkIdx + 1] : rows.length;
			const plateId = plateOrder[chunkIdx] ?? chunkIdx + 1;

			for (let i = start; i < end; i++) {
				const r = rows[i];
				if (isBlankRow(r)) continue;
				const well = cell(r, 0).toUpperCase();
				const metric = cell(r, 1);
				if (!/^[A-H]\d{2}$/.test(well)) continue;
				if (!/result/i.test(metric)) continue;

				const colName = `P${plateId}_${well}`;
				const values = new Array(repeatLabels.length).fill(null);
				for (let j = 0; j < repeatLabels.length; j++) {
					values[j] = parseMaybeNumber(r[j + 2]);
				}
				wellValueColumns[colName] = values;
			}
		}

		if (Object.keys(wellValueColumns).length === 0) return null;

		const plateInfoData = {
			Plate: plateRows.map((r) => r.plate),
			Repeat: plateRows.map((r) => r.repeat),
			Time: plateRows.map((r) => r.time),
			InsideTempStart: plateRows.map((r) => r.insideStart),
			InsideTempEnd: plateRows.map((r) => r.insideEnd),
			AmbientTempStart: plateRows.map((r) => r.ambientStart),
			AmbientTempEnd: plateRows.map((r) => r.ambientEnd)
		};

		const binnedWideData = {
			Time: timeStartsHours,
			...wellValueColumns
		};

		return {
			plateInfoData,
			binnedWideData,
			detectedTimeFmt,
			timeOriginMs,
			timeBinWidthMs,
			timeBinWidthHours: timeBinWidthMs / 3600000,
			repeatsCount: repeatLabels.length,
			wellsCount: Object.keys(wellValueColumns).length,
			plateInfoRows: plateRows.length,
			binnedRows: repeatLabels.length
		};
	}

	async function tryParseEnspireMultiplate(file) {
		// Effective-kind gate (was a .csv/.txt name check): sniffed-as-CSV files
		// with other extensions get the same EnSpire detection.
		if (!file || targetKind !== 'csv') return null;

		const text = await new Promise((resolve, reject) => {
			const reader = new FileReader();
			reader.onload = (e) => resolve(String(e.target.result ?? ''));
			reader.onerror = () => reject(reader.error);
			reader.readAsText(file);
		});

		if (!text.includes('Plate information') || !text.includes('Well,Repeat')) {
			return null;
		}

		const parsed = Papa.parse(text, {
			delimiter: ',',
			skipEmptyLines: false,
			dynamicTyping: false
		});
		if (!parsed?.data?.length) return null;

		return parseEnspireMultiplateRows(parsed.data);
	}

	async function importColumnObjectAsTable(dataObj, tableName, schema = {}) {
		const keys = Object.keys(dataObj);
		if (keys.length === 0) return;

		// In the middle of the canvas view, stepped off any table already there (canvasPlacement.js).
		const groupId = createGroup({ name: tableName, ...newGroupPosition({ rows: keys.length }) });

		for (const key of keys) {
			const col = new Column({});
			col.name = key;
			let values = dataObj[key] ?? [];
			const spec = schema[key] ?? null;

			if (spec?.type === 'time') {
				col.type = 'time';
				col.timeFormat = spec.timeFormat ?? 'D/M/YYYY h:mm:ss A';
			} else if (spec?.type === 'bin') {
				col.type = 'bin';
				col.binWidth = spec.binWidth ?? 1;
				if (spec.binStep != null) col.binStep = spec.binStep;
				if (spec.originTime_ms != null) col.originTime_ms = spec.originTime_ms;
			} else if (spec?.type === 'number') {
				col.type = 'number';
			} else {
				// No schema entry: the importer's one rule (numbers before times).
				const resolved = resolveImportType(values, null);
				col.type = resolved.type;
				if (resolved.type === 'time') col.timeFormat = resolved.timeFormat;
				values = resolved.values;
			}

			core.rawData.set(col.id, values);
			col.data = col.id;
			pushObj(col);
			absorbColumnIntoGroup(col.id, groupId);
		}
	}

	async function importEnspireMultiplatePayload(payload) {
		const baseName = targetFile?.name?.replace(/\.[^.]+$/, '') ?? 'multiplate-import';

		loadProgress = { stage: 'Loading data', detail: 'Building plate info table…' };
		await tick();
		await yieldToUI();
		const plateTimeFormat =
			payload.detectedTimeFmt &&
			payload.detectedTimeFmt !== -1 &&
			payload.detectedTimeFmt.length > 0
				? payload.detectedTimeFmt
				: 'DD/MM/YYYY h:mm:ss A';
		await importColumnObjectAsTable(payload.plateInfoData, `${baseName} - plate info`, {
			Plate: { type: 'number' },
			Repeat: { type: 'number' },
			Time: { type: 'time', timeFormat: plateTimeFormat },
			InsideTempStart: { type: 'number' },
			InsideTempEnd: { type: 'number' },
			AmbientTempStart: { type: 'number' },
			AmbientTempEnd: { type: 'number' }
		});

		loadProgress = { stage: 'Loading data', detail: 'Building binned well table…' };
		await tick();
		await yieldToUI();
		const wellSchema = {
			Time: {
				type: 'bin',
				binWidth: payload.timeBinWidthHours,
				binStep: payload.timeBinWidthHours,
				originTime_ms: payload.timeOriginMs
			}
		};
		for (const key of Object.keys(payload.binnedWideData)) {
			if (key !== 'Time') wellSchema[key] = { type: 'number' };
		}
		await importColumnObjectAsTable(
			payload.binnedWideData,
			`${baseName} - binned wells`,
			wellSchema
		);
	}

	export async function openImportModal() {
		resetValues();
		showImportModal = true;
		// Don't auto-open the OS file picker — the "From file" tab's Choose File
		// button starts it, so the user can pick a tab (file / URL / example) first.
	}

	export async function openImportModalWithUrl(url) {
		resetValues();
		sourceMode = 'url';
		dataUrl = url;
		showImportModal = true;
		await tick();
		await doPreviewFromURL();
	}

	// Open the import modal pre-seeded with already-chosen File objects (e.g.
	// dropped onto the canvas), going straight to the preview without the OS file
	// picker.
	//
	// A file whose NAME did not say it is a session (session.txt, a file with no extension)
	// can still hold one. Its content is checked before the dialog opens, so a session goes
	// to the session loader (whose confirm and loading message say "session") and never
	// flashes up an "Import data" dialog first. Sessions found among data files follow the
	// same rules as a drop (planFileDrop): the data is imported, the sessions are named in a
	// toast and not opened.
	export async function openImportModalWithFiles(fileList) {
		let files = [...(fileList ?? [])].filter(Boolean);
		const holdsSession = await Promise.all(files.map((f) => fileHoldsSession(f)));
		if (holdsSession.some(Boolean)) {
			const plan = planFileDrop({
				sessions: files.filter((_, i) => holdsSession[i]),
				data: files.filter((_, i) => !holdsSession[i])
			});
			if (plan.notice) notifyFileDrop(plan.notice);
			if (plan.session) {
				resetValues();
				showImportModal = false;
				loadSessionFileViaRegistry(plan.session);
				return;
			}
			files = plan.importFiles;
		}
		resetValues();
		showImportModal = true;
		await tick();
		targetFiles = files;
		targetFile = files[0] ?? null;
		if (targetFile) {
			await doPreview();
		}
	}

	/** Files dropped on the open dialog: routed like any drop; a session-only drop closes it. */
	function handleDialogDrop(fileList) {
		if (awaitingLoad) return;
		const files = [...(fileList ?? [])].filter(Boolean);
		if (files.length > 0 && files.every((f) => isSessionFileName(f.name))) {
			resetValues();
			showImportModal = false;
		}
		handleCanvasFileDrop(files);
	}

	/**
	 * TEST SEAM: snapshot of the preview state after openImportModalWithFiles.
	 * Read-only; integration tests use it to assert which parser the sniffed
	 * kind routed a file to without reaching into component internals.
	 */
	export function _importPreviewState() {
		return {
			headers: [...headers],
			targetKind,
			unknownFallback,
			errorInfile,
			emptyFileReason,
			awdHeaderWarning: targetKind === 'awd' ? awdHeaderWarning : '',
			raggedRows,
			raggedByFile: raggedByFile.map((r) => ({ ...r })),
			importReady,
			showImportModal,
			rowCount: headers.length > 0 ? (parsedData?.[headers[0]]?.length ?? 0) : 0,
			awaitingPreview,
			awaitingLoad,
			importError,
			decimalComma,
			decimalCommaSuggestedFor: decimalCommaSuggestion?.columns ?? [],
			decimalCommaExample: decimalCommaSuggestion?.example ?? null,
			localeDateOrder,
			lastImportWarnings: [...lastImportWarnings],
			fileNames: targetFiles.map((f) => f.name),
			commonColumns: [...commonColumns],
			mismatchedColumns: $state.snapshot(mismatchedColumns),
			extraFileErrors: $state.snapshot(extraFileErrors),
			checkingHeaders,
			canConfirm: canConfirmImport(),
			totalRowCount,
			importRowCount,
			overlap: overlapReport && {
				timeColumn: overlapReport.timeColumn,
				times: overlapReport.times,
				conflicts: overlapReport.conflicts,
				conflictCells: overlapReport.conflictCells,
				pairs: overlapReport.pairs.map((p) => ({
					files: p.files.map((i) => overlapRows.names[i]),
					times: p.times,
					conflicts: p.conflicts
				}))
			},
			overlapNote,
			addSourceColumn,
			timeRange: previewTimeRange && { ...previewTimeRange },
			binningEnabled,
			binIntervalMin,
			dataIntervalMin,
			estimatedBinnedRows,
			parsedData: parsedData ? $state.snapshot(parsedData) : null,
			// The zone each time column will be imported with, and what its offsets proposed.
			timeZones: Object.fromEntries(
				headers
					.filter(
						(c) =>
							(columnTypeOverrides[c]?.choice ?? previewColumnTypes[c]?.detected.type) === 'time'
					)
					.map((c) => [c, importZoneFor(c)])
			),
			zoneSuggestions: $state.snapshot(zoneSuggestions),
			summaryZone: previewTimeRange ? displayZoneName() : null,
			summaryFirst: previewTimeRange ? summaryTime(previewTimeRange.first) : null,
			dstHint: dstHint && { ...dstHint },
			zonePrompt: zonePrompt && { ...zonePrompt },
			columnTypes: Object.fromEntries(
				Object.entries(previewColumnTypes).map(([col, info]) => [
					col,
					{
						type: info.detected.type,
						timeFormat: info.detected.timeFormat,
						epoch: info.detected.epoch,
						empty: info.detected.empty,
						sampledRows: info.sampledRows,
						wholeFile: info.wholeFile,
						nonNumeric: info.nonNumeric,
						dayMonth: info.dayMonth && {
							ambiguous: info.dayMonth.ambiguous,
							order: info.dayMonth.order,
							settledByRow: info.dayMonth.settled?.row ?? null
						}
					}
				])
			)
		};
	}

	/** Whether the preview offers Confirm Import: the button and the test seam read this. */
	function canConfirmImport() {
		return (
			importReady &&
			!emptyFileReason &&
			!awaitingPreview &&
			!awaitingLoad &&
			!checkingHeaders &&
			extraFileErrors.length === 0
		);
	}

	/** TEST SEAM: the user actions the preview offers, for integration tests. */
	export function _importTestActions() {
		return {
			confirmImport,
			setDecimalComma,
			setDateOrder,
			setColumnTypeChoice,
			setImportZone,
			setBinningEnabled,
			setBinInterval,
			setAddSourceColumn: (on) => {
				addSourceColumn = on;
			},
			// A column's tick in the preview table header.
			setColumnSelected: (col, on) => {
				selectedColumns = on
					? new Set([...selectedColumns, col])
					: new Set([...selectedColumns].filter((c) => c !== col));
			},
			// "Use a row as labels", then a click on preview row `rowIdx` (0-based).
			pickLabelRow,
			// The Skip lines field: set it and re-read the preview, as its input does.
			setSkipLines: async (n) => {
				skipLines = n;
				await reParse();
			}
		};
	}

	/** Forget what the previous file taught the preview: its cell reading and errors. */
	function resetPerFileReading() {
		decimalComma = false;
		decimalCommaTouched = false;
		decimalCommaSuggestion = null;
		lastDelimiter = '';
		excelCsv = null;
		dateOrderChoice = {};
		dateOrderSettled = {};
		detectionSamples = {};
		localeDateOrder = localeDayMonthOrder();
		importError = '';
		emptyFileReason = '';
		raggedRows = 0;
		raggedByFile = [];
		overlapFiles = [];
		singleTimeValues = null;
		singleTimeScanKey = null;
	}

	async function onFileChange(e) {
		const files = [...e.target.files];
		targetFiles = files;
		targetFile = files[0] ?? null;
		resetPerFileReading();

		if (targetFile) {
			await doPreview();
		}
	}

	// Every preview ends with the spinner gone: a file that cannot be read (a
	// damaged workbook, a binary file named .csv, a parser throwing) shows its
	// reason in the modal instead of spinning forever (ROB-23).
	async function doPreview() {
		importError = '';
		try {
			await doPreviewSteps();
		} catch (err) {
			console.error('Import preview failed:', err);
			importError = describeImportError(err);
			errorInfile = true;
			importReady = false;
			parsedData = null;
			headers = [];
		} finally {
			awaitingPreview = false;
			loadProgress = { stage: '', detail: '' };
		}
	}

	async function doPreviewSteps() {
		previewDisplayStart = 1;
		awaitingPreview = true;
		// What the last preview read of the whole files no longer matches these settings.
		overlapFiles = [];
		singleTimeValues = null;
		singleTimeScanKey = null;
		loadProgress = { stage: 'Reading file', detail: targetFile?.name ?? '' };
		await tick();
		await new Promise((resolve) => setTimeout(resolve, appConsts.timeoutRefresh_ms));

		loadProgress = { stage: 'Parsing', detail: 'Detecting format…' };
		await tick();

		// Decide WHAT this file is before deciding how to parse it. Firm
		// extensions (.csv/.awd/.xlsx/…) resolve instantly; anything else is
		// content-sniffed (cached per File, so re-previews cost nothing).
		if (targetFile) {
			const sniff = await sniffFile(targetFile);
			if (sniff.kind === 'json') {
				// "JSON" is two different things here. A SESSION file loads as a
				// session (same as dropping it on the canvas); arbitrary data
				// JSON has no importer, so say so instead of mangling it as CSV.
				let parsed = null;
				try {
					parsed = JSON.parse(await targetFile.text());
				} catch {
					parsed = null;
				}
				if (parsed && looksLikeSession(parsed)) {
					const sessionFile = targetFile;
					resetValues();
					showImportModal = false;
					awaitingPreview = false;
					loadProgress = { stage: '', detail: '' };
					loadSessionFileViaRegistry(sessionFile);
					return;
				}
				errorInfile = true;
				importReady = false;
				error = { reason: 'JSON file is not an AnCiR session' };
				addNotification(
					// A .ancir file is routed here by its name, so it may not be JSON at all.
					`"${targetFile.name}" is ${parsed == null ? 'not JSON, so it is ' : 'JSON but '}not an AnCiR session file. ` +
						`JSON data import is not supported; recognised formats are CSV/TSV text, ` +
						`Excel (.xlsx), AWD (Actiwatch), and AnCiR session files (.json or .ancir).`
				);
				awaitingPreview = false;
				loadProgress = { stage: '', detail: '' };
				return;
			}
			unknownFallback = sniff.kind === 'unknown';
			// Unknown content: attempt the CSV path anyway (PapaParse copes with
			// many delimited text files); doPreview warns or errors below once
			// it can see what came out.
			targetKind = unknownFallback ? 'csv' : sniff.kind;
			if (targetKind !== 'excel') await assertTextFile(targetFile);
		}

		await parseFile();
		await sampleSparseColumns();
		maybeSuggestDecimalComma();

		// Fallback verdict for unrecognised files: a plausible table imports
		// with a visible warning; garbage gets a clear error naming the
		// recognised formats. The verdict re-runs on every preview (delimiter /
		// skip tweaks can rescue a file) but each toast fires once per file.
		if (unknownFallback && targetFile) {
			const rowCount = headers.length > 0 ? (parsedData?.[headers[0]]?.length ?? 0) : 0;
			const firstCol = headers.length === 1 ? (parsedData?.[headers[0]] ?? []) : null;
			const singleColNumeric =
				firstCol &&
				firstCol.length > 0 &&
				firstCol.filter((v) => typeof v === 'number' && Number.isFinite(v)).length >=
					firstCol.length * 0.8;
			const plausible = rowCount >= 1 && (headers.length >= 2 || singleColNumeric);
			const firstVerdict = warnedFallbackFor !== targetFile;
			warnedFallbackFor = targetFile;
			if (plausible) {
				// Our plausibility check is the arbiter here: PapaParse flags e.g.
				// UndetectableDelimiter on a single-column file, which must not
				// block the fallback import the warning is telling the user about.
				errorInfile = false;
				error = {};
				if (firstVerdict) {
					addNotification(
						`Unrecognised file type ("${targetFile.name}"); imported as CSV. Check the columns look right.`,
						'warning',
						12000
					);
				}
			} else {
				errorInfile = true;
				importReady = false;
				error = { reason: 'Unrecognised file type' };
				if (firstVerdict) {
					addNotification(
						`Could not recognise "${targetFile.name}". AnCiR can import CSV/TSV text, ` +
							`Excel (.xlsx), AWD (Actiwatch), and AnCiR session files (.json or .ancir).`
					);
				}
			}
		}

		if (headers.length > 0 && selectedColumns.size === 0) {
			// Pre-select everything **only if nothing is selected yet**
			// (protects against re-preview with changed skip/delimiter)
			selectedColumns = new Set(headers); // reassign: a Set inside $state is not proxied
		}

		if (enspireMultiplatePayload) {
			totalRowCount = parsedData ? (parsedData[headers[0]]?.length ?? 0) : 0;
			binSuggested = false;
			dateTimePairs = [];
			combinePairs = new Set();
			if (targetFiles.length > 1) {
				extraFileErrors = [
					{
						filename: 'all files',
						error:
							'Multi-file concatenation is not supported for this EnSpire multi-plate format. Select one file at a time.'
					}
				];
			}
		} else {
			// Count total rows to decide whether to suggest binning (defaultImportBinning)
			await countRows();
			binSuggested = true;

			// Detect date-only + time-only column pairs
			detectDateTimePairs();
			// Suggest a label row if the first data row looks like trace labels
			maybeSuggestLabelRow();
			await settleDateOrders();
			await refreshSingleTimeValues();
		}

		loadProgress = { stage: '', detail: '' };
		awaitingPreview = false;

		// Re-validate additional file headers whenever preview settings change
		if (targetFiles.length > 1 && !enspireMultiplatePayload) {
			await checkAdditionalHeaders(targetFiles.slice(1));
		}

		// An unknown-type file whose CSV attempt produced garbage is NOT ready —
		// the error notification above told the user why.
		importReady = !errorInfile || !unknownFallback;
	}

	async function countRows() {
		if (!targetFile) return;

		const isExcel = targetKind === 'excel';
		const isAWD = targetKind === 'awd';

		raggedByFile = [];
		if (isExcel) {
			// A sheet has no ragged rows: every row spans the sheet's columns.
			raggedRows = 0;
			// For Excel, read the full workbook and count rows
			return new Promise((resolve) => {
				const reader = new FileReader();
				reader.onload = (e) => {
					try {
						const data = new Uint8Array(e.target.result);
						const workbook = XLSX.read(data, { type: 'array' });
						const sheet = workbook.Sheets[workbook.SheetNames[0]];
						const range = XLSX.utils.decode_range(sheet['!ref'] || 'A1');
						totalRowCount = range.e.r - range.s.r; // rows minus header
					} catch {
						totalRowCount = 0;
					}
					resolve();
				};
				reader.onerror = () => {
					totalRowCount = 0;
					resolve();
				};
				reader.readAsArrayBuffer(targetFile);
			});
		}

		// For CSV/text/AWD: count newlines in file text
		await new Promise((resolve) => {
			const reader = new FileReader();
			reader.onload = (e) => {
				const text = e.target.result;
				if (isAWD) {
					// AWD rows are read by position, not against a header row.
					raggedRows = 0;
					// The line break that ends the last row is not one more (empty) row: a file
					// of 300 readings said "301 rows to import".
					const lineCount = text.replace(/[\r\n]+$/, '').split(/\r\n|\r|\n/).length;
					totalRowCount = Math.max(0, lineCount - 7); // AWD has 7-line header
				} else {
					const counted = countTextRows(text, {
						delimiter: lastDelimiter || delimiter,
						skipLines,
						hasHeader
					});
					raggedRows = counted.ragged;
					totalRowCount = counted.rows;
				}
				resolve();
			};
			reader.onerror = () => {
				totalRowCount = 0;
				resolve();
			};
			reader.readAsText(targetFile);
		});

		// Several files (concatenated on their common columns): count each one, so a ragged
		// third file is reported as itself, not hidden behind a clean first file.
		// The row count (which decides the binning suggestion and its estimate) is the
		// total over every file: they are imported as one table.
		if (!isAWD && targetFiles.length > 1) {
			const options = { delimiter: lastDelimiter || delimiter, skipLines };
			const perFile = [{ name: targetFile.name, count: raggedRows }];
			let rowsInAll = totalRowCount;
			for (const file of targetFiles.slice(1)) {
				let count = 0;
				try {
					if ((await sniffFile(file)).kind === 'excel') {
						rowsInAll += await excelRowCount(file);
					} else {
						const counted = countTextRows(await readFileText(file), { ...options, hasHeader });
						count = counted.ragged;
						rowsInAll += counted.rows;
					}
				} catch {
					count = 0; // an unreadable file is reported by the header check
				}
				perFile.push({ name: file.name, count });
			}
			raggedByFile = perFile;
			totalRowCount = rowsInAll;
		}
	}

	/** Data rows in a workbook's first sheet (its used range less the header row). */
	async function excelRowCount(file) {
		const data = new Uint8Array(await file.arrayBuffer());
		const workbook = XLSX.read(data, { type: 'array' });
		const sheet = workbook.Sheets[workbook.SheetNames[0]];
		const range = XLSX.utils.decode_range(sheet['!ref'] || 'A1');
		return range.e.r - range.s.r;
	}

	function readFileText(file) {
		return new Promise((resolve, reject) => {
			const reader = new FileReader();
			reader.onload = (e) => resolve(String(e.target.result ?? ''));
			reader.onerror = () => reject(reader.error);
			reader.readAsText(file);
		});
	}

	async function doPreviewFromURL() {
		if (!dataUrl.trim()) return;
		importError = '';
		try {
			await doPreviewFromURLSteps();
		} catch (err) {
			console.error('URL import preview failed:', err);
			importError = describeImportError(err);
			errorInfile = true;
			importReady = false;
			parsedData = null;
			headers = [];
		} finally {
			awaitingPreview = false;
			loadProgress = { stage: '', detail: '' };
		}
	}

	async function doPreviewFromURLSteps() {
		// A different URL is a different file: forget the last one's cell reading.
		if (dataUrl.trim() !== lastPreviewedUrl) {
			resetPerFileReading();
			lastPreviewedUrl = dataUrl.trim();
		}
		// Reset relevant state without touching dataUrl
		parsedData = null;
		importReady = false;
		targetFile = null;
		targetFiles = [];
		isUrlMode = true;
		errorInfile = false;
		error = {};
		specialRecognised = false;
		selectedColumns = new Set(); // reassign: a Set inside $state is not proxied

		awaitingPreview = true;
		previewDisplayStart = 1;
		loadProgress = { stage: 'Fetching', detail: dataUrl };
		await tick();
		await new Promise((r) => setTimeout(r, appConsts.timeoutRefresh_ms));

		await new Promise((resolve, reject) => {
			Papa.parse(dataUrl.trim(), {
				download: true,
				preview: previewIN,
				header: hasHeader,
				...cellTyping(),
				skipEmptyLines: 'greedy',
				skipFirstNLines: skipLines,
				delimiter: delimiter,
				complete: (results) => {
					try {
						// Ragged rows import (ROB-30); only an unreadable file blocks the import.
						if (results.errors.some(isFatalParseError)) errorInfile = true;
						lastDelimiter = results.meta.delimiter ?? '';
						dealWithData(results.meta.fields, results.data);
						raggedRows = raggedRowsInResults(results, hasHeader);
						resolve();
					} catch (err) {
						reject(err);
					}
				},
				error: (err) => {
					error = { err, reason: 'Failed to fetch URL' };
					errorInfile = true;
					addNotification(`Failed to fetch data from URL.\n\n${err.message ?? err}`);
					resolve();
				}
			});
		});

		if (headers.length > 0 && selectedColumns.size === 0) {
			selectedColumns = new Set(headers); // reassign: a Set inside $state is not proxied
		}
		totalRowCount = parsedData ? (parsedData[headers[0]]?.length ?? 0) : 0;
		binSuggested = false;
		await sampleSparseColumns();
		maybeSuggestDecimalComma();

		// Detect date-only + time-only column pairs
		detectDateTimePairs();
		// Suggest a label row if the first data row looks like trace labels
		maybeSuggestLabelRow();
		await settleDateOrders();

		loadProgress = { stage: '', detail: '' };
		awaitingPreview = false;
		if (!errorInfile) importReady = true;
	}

	async function loadDataFromURL() {
		await new Promise((resolve, reject) => {
			Papa.parse(dataUrl.trim(), {
				download: true,
				header: hasHeader,
				...cellTyping(),
				skipEmptyLines: 'greedy',
				skipFirstNLines: skipLines,
				delimiter: delimiter,
				complete: (results) => loadUrlResults(results).then(resolve, reject),
				error: (err) => {
					error = { err, reason: 'Failed to fetch data from URL' };
					errorInfile = true;
					reject(err);
				}
			});
		});
	}

	async function loadUrlResults(results) {
		let allData = convertArrayToObject(results.data);
		// Exclude a picked label row before filtering/combining/sorting.
		if (labelRowIndex != null) {
			allData = stripRowFromColumns(allData, labelRowIndex);
		}
		let filteredData =
			selectedColumns.size < headers.length
				? Object.fromEntries(
						[...selectedColumns].filter((c) => allData[c]).map((c) => [c, allData[c]])
					)
				: allData;
		// Combine date+time column pairs if requested
		if (combinePairs.size > 0) {
			filteredData = applyDateTimeCombination(filteredData);
		}
		filteredData = sortDataByTimestamp(filteredData);
		const urlName = dataUrl.split('/').pop() || 'url-data';
		await doBasicFileImport(filteredData, urlName);
	}

	function reParse() {
		return isUrlMode ? doPreviewFromURL() : doPreview();
	}

	// Like the preview, an import that fails ends with the spinner gone and the
	// reason in the modal, which stays open (and opens, for the one-click example
	// and dataset imports that never showed it) so the user sees it (ROB-23).
	async function confirmImport() {
		importError = '';
		lastImportWarnings = [];
		const previewCap = previewIN;
		// The binning the user sees, read BEFORE loading starts. Its defaults derive from
		// the preview rows, which are gone while the full file loads (the sampling
		// interval reads as unknown), so reading them later binned at the 15 min
		// fallback while the panel said 5, and could bin when the panel was unticked.
		importBinning = { enabled: binningEnabled, intervalMin: binIntervalMin };
		// Likewise the source-file column, named against the preview's headers.
		importSourceColumn = addSourceColumn && targetFiles.length > 1 ? sourceColumnName() : null;
		// And each column's zone: a proposal from the text's offsets is read off the preview
		// rows too. Columns not named here (the full file found a time column the preview did
		// not) import as 'utc'.
		importZones = Object.fromEntries(
			[...headers, ...[...combinePairs].map((j) => combinedNameOf(dateTimePairs[j]?.dateCol))]
				.filter((c) => c != null)
				.map((c) => [c, importZoneFor(c)])
		);
		awaitingLoad = true;
		loadProgress = {
			stage: 'Loading data',
			detail: isUrlMode ? 'Fetching full data…' : 'Reading full file…'
		};
		try {
			await tick();
			await new Promise((resolve) => setTimeout(resolve, appConsts.timeoutRefresh_ms));
			if (isUrlMode) {
				await loadDataFromURL();
			} else {
				await loadData();
			}
			reportNonNumericCells(lastImportWarnings);
			resetValues();
			showImportModal = false;
		} catch (err) {
			console.error('Import failed:', err);
			importError = describeImportError(err);
			// The full parse replaced the preview rows; a retry starts from the preview again.
			previewIN = previewCap > 0 ? previewCap : 50;
			showImportModal = true;
		} finally {
			awaitingLoad = false;
			importBinning = null;
			importSourceColumn = null;
			importZones = null;
			loadProgress = { stage: '', detail: '' };
		}
	}

	/** One notification naming each number column that had cells read as missing. */
	function reportNonNumericCells(warnings) {
		if (warnings.length === 0) return;
		const parts = warnings.map(
			(w) =>
				`"${w.column}": ${w.count} cell${w.count === 1 ? '' : 's'} (for example "${w.example}")`
		);
		addNotification(
			`Some cells in number columns are not numbers and were imported as missing: ${parts.join('; ')}.`,
			'warning',
			15000
		);
	}

	async function parseXLSX(file) {
		return new Promise((resolve, reject) => {
			const reader = new FileReader();

			reader.onload = async (e) => {
				try {
					loadProgress = { stage: 'Parsing', detail: 'Reading Excel workbook…' };
					await tick();

					const data = new Uint8Array(e.target.result);
					const workbook = XLSX.read(data, { type: 'array' });

					const firstSheetName = workbook.SheetNames[0];
					const worksheet = workbook.Sheets[firstSheetName];

					loadProgress = { stage: 'Parsing', detail: `Converting sheet "${firstSheetName}"…` };
					await tick();

					const csv = XLSX.utils.sheet_to_csv(worksheet, {
						skipHidden: true,
						blankrows: false
					});
					excelCsv = csv;

					loadProgress = { stage: 'Parsing', detail: 'Parsing rows…' };
					await tick();

					Papa.parse(csv, {
						preview: previewIN,
						header: hasHeader,
						...cellTyping(),
						skipEmptyLines: 'greedy',
						skipFirstNLines: skipLines,
						complete: (results) => {
							lastDelimiter = ',';
							dealWithData(results.meta.fields, results.data);
							resolve();
						},
						error: (err) => {
							error = { err, reason: 'Failed to parse XLSX data' };
							errorInfile = true;
							reject(err);
						}
					});
				} catch (err) {
					error = { err, reason: 'Failed to read XLSX file' };
					errorInfile = true;
					reject(err);
				}
			};

			reader.onerror = () => {
				error = { err: reader.error, reason: 'Failed to read file' };
				errorInfile = true;
				reject(reader.error);
			};

			reader.readAsArrayBuffer(file);
		});
	}

	async function parseFile() {
		if (!targetFile) {
			errorInfile = true;
			return;
		}

		errorInfile = false;
		emptyFileReason = '';
		enspireMultiplatePayload = null;

		const isExcel = targetKind === 'excel';

		if (isExcel) {
			return await parseXLSX(targetFile);
		}

		const enspirePayload = await tryParseEnspireMultiplate(targetFile);
		if (enspirePayload) {
			specialRecognised = 'enspire-multiplate';
			hasHeader = true;
			skipLines = 0;
			delimiter = ',';
			enspireMultiplatePayload = enspirePayload;
			headers = Object.keys(enspirePayload.plateInfoData);
			parsedData = enspirePayload.plateInfoData;
			return;
		}

		return new Promise((resolve, reject) => {
			let parseAttempts = 0;

			function tryParse() {
				Papa.parse(targetFile, {
					preview: previewIN,
					header: hasHeader,
					// AWD readings are plain numbers; decimal commas are a CSV matter.
					...cellTyping({ decimalComma: decimalComma && targetKind !== 'awd' }),
					skipEmptyLines: 'greedy',
					skipFirstNLines: skipLines,
					delimiter: delimiter,
					error: function (err, file, inputElem, reason) {
						console.warn('PapaParse Error: ' + err + ' | ' + reason);
						parsedData = {};
						error = { err, reason };
						reject(err);
					},
					beforeFirstChunk: (chunk) => {
						const lines = chunk.split(/\r\n|\r|\n/);
						const firstLine = lines[0].split(/[,;\t]/);

						if (firstLine?.includes('Actiware Export File') && !specialRecognised) {
							specialRecognised = 'actiware';
							skipLines = 148;
						} else if (firstLine?.includes('UserID') && !specialRecognised) {
							specialRecognised = 'MW8';
							skipLines = 10;
							hasHeader = true;
						}

						return lines.join('\n');
					},
					complete: (results) => {
						try {
							completeParse(results);
						} catch (err) {
							reject(err);
						}
					}
				});
			}

			function completeParse(results) {
				if (targetKind === 'awd') {
					results.errors = [];
					if (parseAttempts === 0) {
						// Re-parse: no header (AWD has its own 7-line header),
						// no row limit, no skip. Remember the wanted preview size
						// FIRST: `previewIN` is about to become PapaParse's
						// "read everything" sentinel (0) and must not be reused
						// as a slice length further down.
						awdPreviewCap = previewIN > 0 ? previewIN : AWD_PREVIEW_ROWS;
						hasHeader = false;
						previewIN = 0;
						skipLines = 0;
						parseAttempts++;
						tryParse();
						return;
					} else {
						results.data = awdTocsv(results.data);
						results.meta.fields = headers;
						// Limit preview rows (like CSV)
						if (awaitingPreview) {
							results.data = limitPreviewRows(results.data, awdPreviewCap);
						}
					}
				}

				if (results.errors.some(isFatalParseError)) {
					errorInfile = true;
				}

				if (
					(specialRecognised === 'actiware' || specialRecognised === 'MW8') &&
					parseAttempts === 0
				) {
					parseAttempts++;
					tryParse();
					return;
				}

				lastDelimiter = results.meta.delimiter ?? '';
				dealWithData(results.meta.fields, results.data);
				resolve();
			}

			tryParse();
		});
	}

	function dealWithData(headersIN, dataIN) {
		// Empty / header-only file: nothing to import. Guard before indexing
		// dataIN[0], which would throw on an empty array.
		if (!Array.isArray(dataIN) || dataIN.length === 0) {
			const names = hasHeader ? (headersIN ?? []).filter((h) => String(h).trim() !== '') : [];
			const skipped = skipLines > 0 ? ` after skipping the first ${skipLines} lines` : '';
			emptyFileReason =
				names.length > 0
					? `This file has ${names.length} column name${names.length === 1 ? '' : 's'} but no data rows${skipped}, so there is nothing to import.`
					: `This file is empty${skipped}, so there is nothing to import.`;
			headers = [];
			parsedData = {};
			return;
		}
		emptyFileReason = '';

		if (hasHeader) {
			headers = headersIN;
		} else {
			const firstRow = dataIN[0];
			const colCount = Array.isArray(firstRow)
				? firstRow.length
				: Object.keys(firstRow ?? {}).length;
			headers = Array(colCount)
				.fill(1)
				.map((_, i) => numToString(i));
		}

		parsedData = convertArrayToObject(dataIN);
		// A selection made for a previous file's columns must not carry over: keep the
		// columns that still exist, or select them all when none do. (A stale selection
		// of the same SIZE as the new headers also made getFilteredData import every
		// column while the preview showed them all unticked.)
		const stillSelected = [...selectedColumns].filter((c) => headers.includes(c));
		if (stillSelected.length !== selectedColumns.size) {
			selectedColumns = new Set(stillSelected.length > 0 ? stillSelected : headers);
		}
		// Overrides belong to this file's columns; forget any for headers now gone.
		const kept = Object.fromEntries(
			Object.entries(columnTypeOverrides).filter(([k]) => headers.includes(k))
		);
		if (Object.keys(kept).length !== Object.keys(columnTypeOverrides).length) {
			columnTypeOverrides = kept;
		}
	}

	function getFilteredData() {
		if (selectedColumns.size === headers.length) {
			// all selected → return original
			return parsedData;
		}

		const result = {};
		for (const col of selectedColumns) {
			if (parsedData[col]) {
				result[col] = [...parsedData[col]]; // copy
			}
		}
		return result;
	}

	// ─── Multi-file helpers ────────────────────────────────────────────────────

	/** Parse just enough of a file to get its column headers. */
	async function getFileHeaders(file) {
		const kind = (await sniffFile(file)).kind;
		const isExcel = kind === 'excel';
		const isAWD = kind === 'awd';

		if (isAWD) {
			throw new Error('AWD format files cannot be combined with other files.');
		}

		if (isExcel) {
			return new Promise((resolve, reject) => {
				const reader = new FileReader();
				reader.onload = (e) => {
					try {
						const data = new Uint8Array(e.target.result);
						const workbook = XLSX.read(data, { type: 'array' });
						const sheet = workbook.Sheets[workbook.SheetNames[0]];
						const csv = XLSX.utils.sheet_to_csv(sheet, { skipHidden: true, blankrows: false });
						// Skip lines apply to every file, as in the CSV branch below.
						Papa.parse(csv, {
							preview: skipLines + (hasHeader ? 1 : 2),
							header: hasHeader,
							dynamicTyping: false,
							skipEmptyLines: true,
							skipFirstNLines: skipLines,
							complete: (results) => {
								resolve(
									hasHeader
										? (results.meta.fields ?? [])
										: (results.data[0]?.map((_, i) => numToString(i)) ?? [])
								);
							},
							error: reject
						});
					} catch (err) {
						reject(err);
					}
				};
				reader.onerror = () => reject(reader.error);
				reader.readAsArrayBuffer(file);
			});
		}

		// CSV / text
		return new Promise((resolve, reject) => {
			Papa.parse(file, {
				preview: skipLines + (hasHeader ? 1 : 2),
				header: hasHeader,
				dynamicTyping: false,
				skipEmptyLines: true,
				skipFirstNLines: skipLines,
				delimiter: delimiter,
				complete: (results) => {
					if (hasHeader) {
						resolve(results.meta.fields ?? []);
					} else {
						resolve(results.data[0]?.map((_, i) => numToString(i)) ?? []);
					}
				},
				error: reject
			});
		});
	}

	/**
	 * Compute the column intersection across the reference (first) file and all
	 * additional files. Mismatched columns are reported as a soft warning so
	 * the intersection can still be imported. Fatal conditions (AWD mix, parse
	 * failure, no common columns) are recorded in extraFileErrors to block import.
	 */
	async function checkAdditionalHeaders(additionalFiles) {
		checkingHeaders = true;
		extraFileErrors = [];
		mismatchedColumns = [];
		commonColumns = [];

		if (targetKind === 'awd') {
			extraFileErrors = additionalFiles.map((f) => ({
				filename: f.name,
				error: 'Multi-file concatenation is not supported for AWD files.'
			}));
			checkingHeaders = false;
			return;
		}

		const refHeaders = [...headers];
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local per-check map built and consumed inside this async function; never read reactively
		const fileHeadersMap = new Map();
		fileHeadersMap.set(targetFile.name, refHeaders);

		for (const file of additionalFiles) {
			try {
				const fileHdrs = await getFileHeaders(file);
				fileHeadersMap.set(file.name, fileHdrs);
			} catch (err) {
				extraFileErrors = [
					...extraFileErrors,
					{ filename: file.name, error: err.message ?? String(err) }
				];
			}
		}

		const parsedHeaderLists = [...fileHeadersMap.values()];
		// The intersection, in the reference file's column order. A file whose headers
		// could not be read is in extraFileErrors, not here, and blocks the import.
		commonColumns = refHeaders.filter((h) => parsedHeaderLists.every((hdrs) => hdrs.includes(h)));
		const commonSet = new Set(commonColumns);

		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local lookup built and consumed inside this async function; never read reactively
		const unionSet = new Set();
		for (const hdrs of parsedHeaderLists) hdrs.forEach((h) => unionSet.add(h));
		const mismatched = [];
		for (const col of unionSet) {
			if (commonSet.has(col)) continue;
			const missingFrom = [];
			for (const [fname, hdrs] of fileHeadersMap) {
				if (!hdrs.includes(col)) missingFrom.push(fname);
			}
			mismatched.push({ column: col, missingFrom });
		}
		mismatchedColumns = mismatched;

		if (commonColumns.length === 0 && extraFileErrors.length === 0) {
			extraFileErrors = [
				{
					filename: 'all files',
					error: 'No columns are common across all selected files.'
				}
			];
		}

		// Restrict selection and date+time pairs to the common columns so the
		// preview and import stay coherent.
		if (commonColumns.length > 0) {
			selectedColumns = new Set([...selectedColumns].filter((c) => commonSet.has(c)));

			const newPairs = [];
			// eslint-disable-next-line svelte/prefer-svelte-reactivity -- assigned wholesale to the $state holder combinePairs below; the reassignment is what drives reactivity
			const newCombine = new Set();
			dateTimePairs.forEach((pair, oldIdx) => {
				if (commonSet.has(pair.dateCol) && commonSet.has(pair.timeCol)) {
					const newIdx = newPairs.length;
					newPairs.push(pair);
					if (combinePairs.has(oldIdx)) newCombine.add(newIdx);
				}
			});
			dateTimePairs = newPairs;
			combinePairs = newCombine;
		}

		await readFilesForOverlap();
		loadProgress = { stage: '', detail: '' };
		checkingHeaders = false;
	}

	/**
	 * Convert Papa results.data into a column-oriented object keyed by each
	 * file's OWN headers. Works for hasHeader=true (rows are objects) and
	 * hasHeader=false (rows are arrays — mapped positionally to numToString keys
	 * to match the reference file's auto-generated headers).
	 */
	function rowsToOwnColumnObject(rows) {
		const result = {};
		if (!rows || rows.length === 0) return result;

		if (hasHeader) {
			const keys = Object.keys(rows[0]);
			for (const k of keys) result[k] = [];
			// A short row has no cell for its last columns: missing (null), as in the
			// first file, not undefined.
			for (const row of rows) {
				for (const k of keys) result[k].push(row[k] ?? null);
			}
		} else {
			const colCount = rows[0].length;
			const keys = Array.from({ length: colCount }, (_, i) => numToString(i));
			for (const k of keys) result[k] = [];
			for (const row of rows) {
				for (let i = 0; i < colCount; i++) {
					result[keys[i]].push(row[i] ?? null);
				}
			}
		}
		return result;
	}

	/** Fully parse an additional file and return column-oriented data. */
	async function parseAdditionalFileData(file) {
		const isExcel = (await sniffFile(file)).kind === 'excel';

		if (isExcel) {
			return new Promise((resolve, reject) => {
				const reader = new FileReader();
				reader.onload = (e) => {
					try {
						const data = new Uint8Array(e.target.result);
						const workbook = XLSX.read(data, { type: 'array' });
						const sheet = workbook.Sheets[workbook.SheetNames[0]];
						const csv = XLSX.utils.sheet_to_csv(sheet, { skipHidden: true, blankrows: false });
						Papa.parse(csv, {
							header: hasHeader,
							...cellTyping(),
							skipEmptyLines: 'greedy',
							skipFirstNLines: skipLines,
							complete: (results) => resolve(rowsToOwnColumnObject(results.data)),
							error: reject
						});
					} catch (err) {
						reject(err);
					}
				};
				reader.onerror = () => reject(reader.error);
				reader.readAsArrayBuffer(file);
			});
		}

		// CSV / text
		return new Promise((resolve, reject) => {
			Papa.parse(file, {
				header: hasHeader,
				...cellTyping(),
				skipEmptyLines: 'greedy',
				skipFirstNLines: skipLines,
				delimiter: delimiter,
				complete: (results) => {
					try {
						resolve(rowsToOwnColumnObject(results.data));
					} catch (err) {
						reject(err);
					}
				},
				error: reject
			});
		});
	}

	// ──────────────────────────────────────────────────────────────────────────

	function convertArrayToObject(inputArray) {
		try {
			let resultObject = {};
			headers.forEach((key) => {
				resultObject[key] = [];
			});

			// Map each cell to its column by header, not by the positional index of
			// the row's own keys. A ragged row (a missing/extra field, or keys in a
			// different order) would otherwise shift every later value into the wrong
			// column. header:false rows are plain arrays, so index positionally there.
			inputArray.forEach((row) => {
				headers.forEach((h, idx) => {
					const val = Array.isArray(row) ? row[idx] : row[h];
					resultObject[h].push(val ?? null);
				});
			});
			return resultObject;
		} catch (error) {
			console.warn('Error converting array to object:', error);
			return {};
		}
	}

	async function loadData() {
		if (enspireMultiplatePayload) {
			await importEnspireMultiplatePayload(enspireMultiplatePayload);
			awaitingLoad = false;
			return;
		}

		previewIN = 0;
		awaitingLoad = true;

		loadProgress = { stage: 'Loading data', detail: 'Parsing full file…' };
		await tick();
		await new Promise((resolve) => setTimeout(resolve, appConsts.timeoutRefresh_ms || 50));

		const isAWD = targetKind === 'awd';

		if (isAWD) {
			// For AWD: force clean full parse (double-pass) and ensure awdMeta is set
			//console.log('[AWD FULL] Starting dedicated full AWD parse');
			await parseFullAWD();
			//console.log('[AWD FULL] Parse complete, awdMeta now:', $state.snapshot(awdMeta));
		} else {
			// Normal files: re-use existing parseFile logic
			await parseFile();
		}

		// Exclude a picked label row from the data before any binning/sort so it
		// is never imported as a data value. Labels were captured at pick time.
		// File 1's row as read (not the edited labels) is kept to compare the other
		// files' label rows against.
		const firstFileLabelRow =
			labelRowIndex != null && parsedData
				? extractRowAsLabels(parsedData, Object.keys(parsedData), labelRowIndex)
				: null;
		if (labelRowIndex != null && parsedData) {
			parsedData = stripRowFromColumns(parsedData, labelRowIndex);
		}

		// ─────────────── Concatenate additional files (multi-file mode) ──────────
		// First, before binning and before the column filter, so every later step sees
		// the rows of ALL files exactly as it would see one file holding them. Binning
		// used to run first and binned file 1 only, appending the other files raw.
		// It also must come before applyDateTimeCombination so that the raw date/time
		// columns can be matched in extraData: after combination the combined key
		// (e.g. "Date Time") would not be present, leaving the time column at file-1
		// length and sortDataByTimestamp truncating all other columns to match.
		if (targetFiles.length > 1 && parsedData) {
			// Only columns present in every file are safe to concatenate. Drop
			// anything outside that set from parsedData so row counts stay aligned.
			const commonSet = new Set(commonColumns);
			for (const col of Object.keys(parsedData)) {
				if (!commonSet.has(col)) delete parsedData[col];
			}
			selectedColumns = new Set([...selectedColumns].filter((c) => commonSet.has(c)));

			// Files imported together share one layout, so a picked label row sits at the
			// same position in each and is removed from each (it used to be removed from
			// file 1 only, and the other files' label cells were imported as data).
			const differentLabelFiles = [];
			const fileRows = [parsedData[Object.keys(parsedData)[0]]?.length ?? 0];
			for (let i = 1; i < targetFiles.length; i++) {
				const extraFile = targetFiles[i];
				loadProgress = {
					stage: 'Loading data',
					detail: `Concatenating file ${i + 1} of ${targetFiles.length}: ${extraFile.name}`
				};
				await tick();
				await yieldToUI();

				let extraData = await parseAdditionalFileData(extraFile);
				if (labelRowIndex != null) {
					if (labelRowDiffers(firstFileLabelRow, extraData, labelRowIndex, commonColumns)) {
						differentLabelFiles.push(extraFile.name);
					}
					extraData = stripRowFromColumns(extraData, labelRowIndex);
				}

				for (const col of Object.keys(parsedData)) {
					if (extraData[col]) parsedData[col] = [...parsedData[col], ...extraData[col]];
				}
				fileRows.push(extraData[commonColumns[0]]?.length ?? 0);
			}
			if (importSourceColumn) {
				parsedData = withSourceColumn(parsedData, fileRows, importSourceColumn);
			}
			if (differentLabelFiles.length > 0) {
				addNotification(
					`The label row (row ${labelRowIndex + 1}) of ${differentLabelFiles.map((n) => `"${n}"`).join(', ')} ` +
						`differs from the one in "${targetFile.name}". The row was removed from every file; ` +
						`the labels come from "${targetFile.name}".`,
					'warning',
					15000
				);
			}
		}

		// Apply binning if enabled (as shown when Confirm Import was pressed).
		const bin = importBinning ?? { enabled: binningEnabled, intervalMin: binIntervalMin };
		if (bin.enabled && parsedData) {
			loadProgress = {
				stage: 'Loading data',
				detail: `Binning to ${bin.intervalMin} min intervals…`
			};
			await tick();
			await new Promise((resolve) => setTimeout(resolve, 10));
			parsedData = binParsedData(parsedData, bin.intervalMin);
			// Clear awdMeta since binned data no longer matches compressed time
			if (awdMeta) awdMeta = null;
		}
		// Binning rewrites its time column as labels in its own format, so a typed
		// format for that column no longer applies; detection reads the labels.
		const importOverrides = { ...columnTypeOverrides };
		if (bin.enabled && binnedTimeKey != null) delete importOverrides[binnedTimeKey];

		// ─────────────── Filter to selected columns ─────────────────
		loadProgress = { stage: 'Loading data', detail: 'Filtering selected columns…' };
		await tick();

		const sourceValues = importSourceColumn ? parsedData[importSourceColumn] : null;
		parsedData = getFilteredData();
		// The source-file column is not one of the file's columns, so the column filter
		// drops it; it goes back last.
		if (sourceValues && !parsedData[importSourceColumn]) {
			parsedData = { ...parsedData, [importSourceColumn]: sourceValues };
		}

		// Combine date+time column pairs if requested (after concat so the full
		// date and time arrays from all files are combined together)
		if (combinePairs.size > 0) {
			parsedData = applyDateTimeCombination(parsedData);
		}

		// If the chosen sort column was deselected for import, fall back to
		// time-auto-detect (the dropdown only offers selected columns, but a prior
		// named choice can linger if the user unticks it).
		const effectiveSortBy =
			sortBy !== '__none__' && sortBy !== '__time__' && !selectedColumns.has(sortBy)
				? '__time__'
				: sortBy;

		if (effectiveSortBy !== '__none__') {
			const sortLabel = effectiveSortBy === '__time__' ? 'timestamp' : effectiveSortBy;
			loadProgress = { stage: 'Loading data', detail: `Sorting by ${sortLabel}…` };
			await tick();
			parsedData =
				effectiveSortBy === '__time__'
					? sortDataByTimestamp(parsedData)
					: sortDataByColumn(parsedData, effectiveSortBy);
		}

		loadProgress = { stage: 'Loading data', detail: 'Building columns…' };
		await tick();
		await yieldToUI();

		const importName =
			targetFiles.length > 1
				? `${targetFile.name} (+${targetFiles.length - 1} more)`
				: targetFile.name;

		await doBasicFileImport(parsedData, importName, importOverrides);

		awaitingLoad = false;
	}

	/**
	 * Concatenated files (`fileRows` rows each): add the `name` column holding each
	 * row's file name. Before binning and sorting, so both carry it along.
	 */
	function withSourceColumn(data, fileRows, name) {
		const names = targetFiles.map((f) => f.name);
		return { ...data, [name]: fileRows.flatMap((n, i) => Array(n).fill(names[i])) };
	}

	/** How a session URL is named in the replace confirm: its file name, else its host. */
	function describeSessionUrl(url) {
		try {
			const u = new URL(url, window.location.href);
			const last = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() ?? '');
			return last ? `"${last}"` : `the session from ${u.host}`;
		} catch {
			return 'the linked session';
		}
	}

	/**
	 * Fetch a session from a URL and open it, REPLACING the open session. It asks first when
	 * there is work open (confirmReplaceSession passes straight through on an empty app, so a
	 * deep link on a fresh page load never asks). The file is fetched and parsed BEFORE asking,
	 * so a bad link reports its error without a pointless "replace?" question.
	 * @returns {Promise<boolean>} true when the session was loaded
	 */
	export async function loadFromURL(url) {
		try {
			const response = await fetch(url);
			if (!response.ok) {
				throw new Error('Network response was not ok');
			}
			const apiResults = await response.json();

			if (!(await confirmReplaceSession(describeSessionUrl(url)))) return false;

			awaitingLoad = true;
			appState.loadingState.isLoading = true;
			appState.loadingState.loadingMsg = `Loading data from ${url}…`;
			await tick();

			await importJson(apiResults, (detail) => {
				appState.loadingState.loadingMsg = detail;
			});

			appState.loadingState.isLoading = false;
			appState.loadingState.loadingMsg = '';
			awaitingLoad = false;

			// A session built by our AI Worker has no author-chosen layout, so tidy it. Only
			// for OUR host: a user's own session URL may carry a layout they arranged
			// deliberately, and re-tidying it would throw their work away.
			if (isTrustedSessionUrl(url)) {
				// WorkflowEditor watches this counter and re-runs the layered layout once the
				// nodes have rendered and been measured (it debounces, which matters here:
				// plots finish asynchronously after their workers return).
				appState.tidyLayoutRequest = (appState.tidyLayoutRequest ?? 0) + 1;
				addNotification(
					'This session was generated by AI. Check the analyses and parameters before relying on the results.',
					'warning',
					12000
				);
			}
			return true;
		} catch (error) {
			appState.loadingState.isLoading = false;
			appState.loadingState.loadingMsg = '';
			awaitingLoad = false;
			const msg = error?.message ?? String(error);
			addNotification(`Failed to load session from URL.\n\n${msg}`);
			console.error('loadFromURL error:', error);
			return false;
		}
	}

	/**
	 * Sort all columns in a column-oriented data object by the first time column found.
	 * Rows are kept together across all columns.
	 */
	function sortDataByTimestamp(data) {
		const allCols = Object.keys(data);
		if (allCols.length === 0) return data;

		// Only auto-detect the time column among columns selected for import.
		const detectCols = allCols.filter((c) => selectedColumns.size === 0 || selectedColumns.has(c));

		let timeCol = null;
		let timeFmt = null;
		let epoch = false;
		for (const col of detectCols) {
			// The preview's type choice wins: a column set to number/category is not
			// a time column, an epoch column sorts by its numbers, and a typed time
			// format replaces the guess.
			const ov = columnTypeOverrides[col];
			if (ov?.choice === 'epoch-s' || ov?.choice === 'epoch-ms') {
				timeCol = col;
				epoch = true;
				break;
			}
			if (ov && ov.choice !== 'time') continue;
			const fmt =
				ov?.timeFormat?.trim() || guessDateofArray(data[col], { order: dateOrderFor(col) });
			if (fmt !== -1 && fmt !== null && fmt !== undefined && fmt !== '' && fmt.length > 0) {
				timeCol = col;
				timeFmt = fmt;
				break;
			}
		}

		if (!timeCol) return data; // No time column found — leave unsorted

		// Parse timestamps to epoch-ms, then sort via the shared primitive (missing
		// values sort last). Every column is reordered to keep rows aligned.
		let msKeys = data[timeCol].map((v) => {
			if (epoch) return typeof v === 'number' ? v : NaN;
			const parsed = parseUTCStrict(v, timeFmt);
			return parsed ? parsed.valueOf() : NaN;
		});
		if (!epoch) msKeys = importInstants(timeCol, timeFmt, msKeys);
		const order = sortPermutation(msKeys, { direction: 'asc' });
		const sorted = {};
		for (const col of allCols) sorted[col] = applyPermutation(data[col], order);
		return sorted;
	}

	/**
	 * Sort all columns by the given column name. Time-formatted columns parse via
	 * guessDateofArray + parseUTCStrict; numeric columns sort numerically; otherwise
	 * lexicographically. Missing values (null / undefined / NaN / unparseable) go LAST.
	 */
	function sortDataByColumn(data, sortColName) {
		if (!sortColName) return data;
		const cols = Object.keys(data);
		if (!cols.includes(sortColName)) return data;
		const values = data[sortColName];

		const fmt = guessDateofArray(values, { order: dateOrderFor(sortColName) });
		const isTime = fmt !== -1 && fmt !== null && fmt !== undefined && fmt !== '' && fmt.length > 0;

		// For time columns, parse to epoch-ms; otherwise let the shared primitive
		// classify each value (numeric vs string) and treat null/NaN as missing-last.
		const keys = isTime
			? importInstants(
					sortColName,
					fmt,
					values.map((v) => {
						if (v == null) return NaN;
						const parsed = parseUTCStrict(v, fmt);
						return parsed ? parsed.valueOf() : NaN;
					})
				)
			: values;

		const order = sortPermutation(keys, { direction: 'asc' });
		const sorted = {};
		for (const col of cols) sorted[col] = applyPermutation(data[col], order);
		return sorted;
	}

	/** Record a number column's cells that will read as missing (reported after the import). */
	function noteNonNumericCells(column, resolved) {
		if (resolved.type !== 'number') return;
		const { count, example } = countNonNumeric(resolved.values);
		if (count > 0) lastImportWarnings.push({ column, count, example });
	}

	async function doBasicFileImport(result, fname, overrides = columnTypeOverrides) {
		const keys = Object.keys(result);

		// Separate columns into "replace existing" and "import as new"
		const replaceEntries = []; // [{ colName, targetId }]
		const newEntries = []; // [colName]
		for (const f of keys) {
			const targetId = replaceMode ? columnMappings[f] : null;
			if (targetId != null) {
				replaceEntries.push({ colName: f, targetId });
			} else {
				newEntries.push(f);
			}
		}

		// Handle replacements: overwrite existing column data
		for (let i = 0; i < replaceEntries.length; i++) {
			const { colName, targetId } = replaceEntries[i];

			loadProgress = {
				stage: 'Loading data',
				detail: `Replacing column ${i + 1} of ${replaceEntries.length}: "${colName}"`
			};
			if (i % 5 === 0) {
				await tick();
				await yieldToUI();
			}

			const existingCol = getColumnById(targetId);
			if (!existingCol) continue;

			// Type: the preview's override, else detection on the full column
			// (numbers first, so numeric data is never read as a time).
			const resolved = resolveImportType(result[colName], overrides[colName], {
				order: dateOrderFor(colName)
			});
			noteNonNumericCells(colName, resolved);

			// Update data
			core.rawData.set(targetId, resolved.values);
			existingCol.data = targetId;

			// Update type/format
			existingCol.type = resolved.type;
			if (resolved.type === 'time') {
				existingCol.timeFormat = resolved.timeFormat;
				existingCol.timeZone = storedZoneFor(colName);
			}

			// Trigger reactivity by bumping rawDataVersion (tableProcessGUId must stay '' for raw columns)
			existingCol.rawDataVersion++;
		}

		// Handle new columns: create a Group node + free-standing columns.
		let newGroupId = null;
		if (newEntries.length > 0) {
			const baseName = fname ? fname.replace(/\.[^.]+$/, '') : 'imported';
			// In the middle of the canvas view, stepped off any table already there (canvasPlacement.js).
			newGroupId = createGroup({
				name: baseName,
				...newGroupPosition({ rows: newEntries.length })
			});

			for (let i = 0; i < newEntries.length; i++) {
				const f = newEntries[i];

				loadProgress = {
					stage: 'Loading data',
					detail: `Processing column ${i + 1} of ${newEntries.length}: "${f}"`
				};
				if (i % 5 === 0) {
					await tick();
					await yieldToUI();
				}

				const df = new Column({});

				if (awdMeta && f === 'DateTime') {
					df.type = 'time';
					df.compression = 'awd';
					df.name = 'DateTime';
					// The AWD header has no zone: 'utc' ("As written") unless one is picked.
					df.timeZone = storedZoneFor(f);
					core.rawData.set(df.id, {
						start: awdMeta.startMs,
						step: awdMeta.stepMs,
						length: awdMeta.count
					});
					df.data = df.id;
				} else {
					// Type: the preview's override, else detection on the full column
					// (numbers first, so numeric data is never read as a time).
					const resolved = resolveImportType(result[f], overrides[f], {
						order: dateOrderFor(f)
					});
					noteNonNumericCells(f, resolved);
					df.type = resolved.type;
					if (resolved.type === 'time') {
						df.timeFormat = resolved.timeFormat;
						df.timeZone = storedZoneFor(f);
					}

					df.name = f;
					core.rawData.set(df.id, resolved.values);
					df.data = df.id;
				}

				// Attach the captured group/replicate label to data columns only
				// (time / bin columns are the x-axis, not a measured trace).
				const lbl = columnLabels[f];
				if (lbl && String(lbl).trim() !== '' && df.type !== 'time' && df.type !== 'bin') {
					df.groupLabel = String(lbl).trim();
				}

				pushObj(df);
				if (newGroupId != null) absorbColumnIntoGroup(df.id, newGroupId);
			}

			loadProgress = { stage: 'Loading data', detail: 'Finalising…' };
			await tick();
		} else {
			loadProgress = { stage: 'Loading data', detail: 'Finalising…' };
			await tick();
		}

		await new Promise((resolve) => setTimeout(resolve, appConsts.timeoutRefresh_ms || 10));
	}

	function awdTocsv(data) {
		// AWD format: fixed 7-line header, then comma-separated data rows.
		// Line 0: NAME (ignored)
		// Line 1: START DATE (dd-MMM-yyyy, e.g. "10-Nov-1996")
		// Line 2: START TIME (HH:mm, e.g. "16:22")
		// Line 3: INTERVAL (epoch-length code, 4 = 1 min; table in utils/awdInterval.js)
		// Line 4: AGE (ignored)
		// Line 5: ID (ignored)
		// Line 6: SEX (ignored)
		// Line 7+: Activity , Light  (comma-separated data), optionally with a
		//          trailing "M" marking a participant event-button press.
		awdHeaderWarning = '';
		if (data.length < 8) return data;

		awdMarkerCount = 0;

		// --- Header parsing ---
		const dateStr = String(data[1]?.[0] ?? '').trim();
		const timeStr = String(data[2]?.[0] ?? '').trim();
		// Epoch-length code (usually 4 = 1 minute); see utils/awdInterval.js for the table and
		// its source. An unlisted code is read as code x 15 s and the user is told it is a guess.
		const interval = awdEpochSeconds(data[3]?.[0]);
		const epochSeconds = interval.seconds;
		if (!interval.known && !awaitingPreview) {
			addNotification(
				`This AWD file's epoch code "${interval.code}" is not one AnCiR knows, so the epoch ` +
					`length was taken as ${epochSeconds} s. Check the time column against the recording.`,
				'warning'
			);
		}

		// Start instant from the header date + time, anchored in UTC (the app's display zone) so
		// "12:00" reads as midday everywhere. A line that cannot be read is never a silent
		// midnight: the preview shows awdHeaderWarning, and the import repeats it as a toast.
		let startDT = awdStartInstant(dateStr, timeStr);
		awdHeaderWarning = awdStartWarning({
			dateStr,
			timeStr,
			dateOk: startDT != null,
			timeOk: parseAwdStartTime(timeStr) != null
		});
		if (!startDT) startDT = dayjs.utc().startOf('day');
		if (awdHeaderWarning && !awaitingPreview) addNotification(awdHeaderWarning, 'warning');

		const dataRows = data.slice(7);
		if (dataRows.length === 0) return data;

		// Detect number of data columns
		const sampleCols = dataRows[0]?.length ?? 1;
		const colNames = awdColumnNames(sampleCols);

		// Metadata for time compression (used only for non-DateTime columns if you want later)
		awdMeta = {
			startMs: startDT.valueOf(),
			stepMs: epochSeconds * 1000,
			count: dataRows.length
		};

		// Build preview/full rows
		const output = dataRows.map((row, i) => {
			const obj = {};

			// Always generate proper ISO-like datetime for DateTime column (needed for type guessing)
			const dt = startDT.add(i * epochSeconds, 'second');
			obj.DateTime = dt.format('YYYY-MM-DD HH:mm:ss');

			// Other columns: numbers. A trailing "M" flags a participant event
			// marker on that epoch ("300 , 4.94 M"); strip it so the reading
			// stays numeric instead of becoming a string and dropping out.
			// A blank or unreadable activity is missing (null), not 0: a 0 reads as "no
			// movement" and pulls every rest/activity metric toward rest (STAT-29).
			obj.Activity = isInvalidValue(row[0]) ? null : Number(row[0]);
			for (let c = 1; c < row.length; c++) {
				const { value, marked } = splitAwdMarker(row[c]);
				if (marked) awdMarkerCount++;
				obj[colNames[c + 1]] = value != null && !isNaN(value) ? Number(value) : value;
			}

			return obj;
		});

		headers = colNames;
		hasHeader = true;

		// Don't discard the event markers silently — the reading is preserved,
		// but the flag itself has nowhere to go yet. Report once, on the real
		// import rather than on every preview re-parse.
		if (awdMarkerCount > 0 && !awaitingPreview) {
			addNotification(
				`${awdMarkerCount} event marker${awdMarkerCount === 1 ? '' : 's'} ("M") found in this ` +
					`AWD file. The Light reading on those epochs was kept; the marker flag itself is ` +
					`not imported as a column.`,
				'info'
			);
		}

		return output;
	}
	async function parseFullAWD() {
		return new Promise((resolve, reject) => {
			let attempts = 0;

			function innerParse() {
				Papa.parse(targetFile, {
					preview: 0,
					header: false,
					...cellTyping({ decimalComma: false }),
					skipEmptyLines: 'greedy',
					delimiter: ',',
					complete: (results) => {
						if (attempts === 0) {
							attempts++;
							innerParse();
							return;
						}

						try {
							// Second pass: this is the full one
							results.data = awdTocsv(results.data);
							results.meta.fields = headers;

							dealWithData(results.meta.fields, results.data);
							resolve();
						} catch (err) {
							reject(err);
						}
					},
					error: (err) => reject(err)
				});
			}

			innerParse();
		});
	}

	// The bin the import has always offered when nothing tells it the sampling interval.
	const FALLBACK_BIN_MIN = 15;
	const BIN_CHOICES_MIN = [5, 10, 15, 30, 60];

	/**
	 * The binning the preview suggests for a file of `rows` rows sampled every
	 * `intervalMin` minutes (null when unknown). Binning is ticked only for a file over
	 * the row threshold that is sampled finer than the 15-minute fallback bin; a file
	 * already at 15 minutes or coarser would keep its row count. The bin is the smallest
	 * of 5/10/15/30/60 min that is at least twice the interval and a whole multiple of
	 * it, else twice the interval (rounded up to a whole minute); with no interval it is
	 * the 15-minute fallback.
	 * @param {number} rows
	 * @param {number | null} intervalMin
	 * @returns {{ enabled: boolean, intervalMin: number }}
	 */
	export function defaultImportBinning(rows, intervalMin) {
		const known = Number.isFinite(intervalMin) && intervalMin > 0;
		const enabled = rows > ROW_THRESHOLD && (!known || intervalMin < FALLBACK_BIN_MIN);
		if (!known) return { enabled, intervalMin: FALLBACK_BIN_MIN };
		const isMultiple = (bin) => {
			const k = bin / intervalMin;
			return Math.abs(k - Math.round(k)) < 1e-9;
		};
		const bin =
			BIN_CHOICES_MIN.find((c) => c >= 2 * intervalMin - 1e-9 && isMultiple(c)) ??
			Math.max(1, Math.ceil(2 * intervalMin - 1e-9));
		return { enabled, intervalMin: bin };
	}

	/** The user ticks or unticks "Bin data to". */
	function setBinningEnabled(enabled) {
		binUserEnabled = !!enabled;
	}

	/**
	 * The user edits the bin interval. NumberWithUnits writes its value back on mount
	 * (clamping), so an unchanged value is not taken as a choice.
	 */
	function setBinInterval(minutes) {
		if (minutes !== binIntervalMin) binUserInterval = minutes;
	}

	// The time column the last binParsedData call rebuilt as labels (or null).
	let binnedTimeKey = null;
	// The binning settings frozen when Confirm Import is pressed (see confirmImport).
	let importBinning = null;

	// Exported as a test seam (ImportData.binning.test.js); reads the modal's bin interval.
	export function binParsedData(data, intervalMin = binIntervalMin) {
		binnedTimeKey = null;
		// data is { colName: [values...], ... } — column-oriented
		const keys = Object.keys(data);
		if (keys.length === 0) return data;

		const rowCount = data[keys[0]].length;
		if (rowCount === 0) return data;

		// Find the time column
		let timeKey = null;
		let timeFormat = null;
		for (const k of keys) {
			// The preview's type choice wins (epoch columns are not binned by time);
			// otherwise guess from values across the whole column, not its first rows,
			// so day/month order is settled by any day of 13 or more.
			const ov = columnTypeOverrides[k];
			if (ov && ov.choice !== 'time') continue;
			const fmt = ov?.timeFormat?.trim() || guessDateofArray(data[k], { order: dateOrderFor(k) });
			if (fmt !== -1 && fmt.length > 0) {
				timeKey = k;
				timeFormat = Array.isArray(fmt) ? fmt[0] : fmt;
				break;
			}
		}
		binnedTimeKey = timeKey;

		if (!timeKey) {
			console.warn('Binning: no time column found, skipping');
			return data;
		}

		// Convert time to hours (numeric) for binData compatibility
		let timeHours;
		let firstDt;
		// The zone the binned time column will carry (phase 3). With one, the bins are laid on
		// the instants the times name and labelled with the wall clock in that zone, which the
		// column reads back as those instants; without one, as before (labels in UTC).
		const binZone = storedZoneFor(timeKey);
		let firstInstant = null;

		if (awdMeta && timeKey === 'DateTime') {
			// AWD: compute hours directly from metadata — no string parsing needed.
			// Use UTC mode so the labels we emit below sit in the same frame as
			// the CSV branch (parseUTCStrict returns a dayjs.utc instance). A
			// local-mode dayjs here formatted local wall-clock that was then
			// re-read as UTC, shifting every binned timestamp by the machine's
			// UTC offset.
			const stepHours = awdMeta.stepMs / 3_600_000;
			firstDt = dayjs.utc(awdMeta.startMs);
			if (binZone) firstInstant = resolveWallClocks([awdMeta.startMs], binZone).instants[0];
			timeHours = new Array(rowCount);
			for (let i = 0; i < rowCount; i++) {
				timeHours[i] = i * stepHours;
			}
		} else {
			// General case: parse time strings. Try the guessed format first
			// (strict), then fall back to dayjs's permissive ISO parser which
			// also covers SQL-ish "YYYY-MM-DD HH:mm:ss".
			const timeStrings = data[timeKey];

			function parseDt(s) {
				return parseUTCStrict(s, timeFormat);
			}

			firstDt = parseDt(timeStrings[0]);
			if (!firstDt) {
				console.warn('Binning: could not parse first time value, skipping');
				return data;
			}

			if (binZone) {
				const ms = timeStrings.map((t) => parseDt(t)?.valueOf() ?? NaN);
				const instants = importInstants(timeKey, timeFormat, ms);
				firstInstant = instants[0];
				timeHours = instants.map((v) =>
					Number.isFinite(v) ? (v - firstInstant) / 3_600_000 : NaN
				);
			} else {
				timeHours = timeStrings.map((t) => {
					const dt = parseDt(t);
					return dt ? dt.diff(firstDt, 'hour', true) : NaN;
				});
			}
		}

		// Guard: check we have valid time data
		const validCount = timeHours.filter((h) => !isNaN(h)).length;
		if (validCount === 0) {
			console.warn('Binning: all time values are NaN, skipping');
			return data;
		}

		const binSizeHours = intervalMin / 60;

		// Classify columns
		const colTypes = {};
		for (const k of keys) {
			if (k === timeKey) {
				colTypes[k] = 'time';
				continue;
			}
			// The type the column will be imported with (the preview's choice, else
			// detection on the whole column), so binning averages exactly the number
			// columns and a column set to Category keeps its values.
			const { type } = resolveImportType(data[k], columnTypeOverrides[k], {
				order: dateOrderFor(k)
			});
			colTypes[k] = type === 'number' ? 'number' : 'other';
		}

		// Need at least one numeric column to bin
		const firstNumKey = keys.find((k) => colTypes[k] === 'number');
		if (!firstNumKey) {
			console.warn('Binning: no numeric columns found, skipping');
			return data;
		}

		// One grid for every column, taken from the valid times alone: binData drops a row with
		// a missing value, so a column's own bins stop at its last complete row, and taking the
		// grid from the first numeric column truncated the whole import when its tail was blank.
		const numKeys = keys.filter((k) => colTypes[k] === 'number');
		const shared = binOnSharedGrid(
			timeHours,
			numKeys.map((k) => data[k]),
			binSizeHours,
			0,
			binSizeHours,
			'mean'
		);
		const binnedByKey = Object.fromEntries(numKeys.map((k, i) => [k, shared.y_outs[i]]));
		const binPositions = shared.bins; // bin start positions in hours
		const numBins = binPositions.length;

		// Build result: the time column holds each bin's CENTRE, start + width / 2, as every
		// binned column does (core/binColumn.js); it used to hold the bin start. Written to
		// the second, so a bin narrower than 2 s is labelled up to half a second early.
		const half = binSizeHours / 2;
		const result = {};
		result[timeKey] =
			binZone && Number.isFinite(firstInstant)
				? binPositions.map((h) =>
						wallClockDayjs(firstInstant + (h + half) * 3_600_000, binZone).format(
							'DD MMM YYYY HH:mm:ss'
						)
					)
				: binPositions.map((h) => binTimeLabel(firstDt, h + half));

		// For each other column: the shared-grid numeric result, or map category by index
		for (const k of keys) {
			if (k === timeKey) continue;

			if (colTypes[k] === 'number') {
				result[k] = binnedByKey[k];
			} else {
				// Category: take first value per bin using the bin positions
				result[k] = new Array(numBins);
				let ptr = 0;
				for (let b = 0; b < numBins; b++) {
					const binStart = binPositions[b];
					const binEnd = binStart + binSizeHours;
					// Advance pointer to first row in this bin
					while (ptr < rowCount && (isNaN(timeHours[ptr]) || timeHours[ptr] < binStart)) ptr++;
					result[k][b] = ptr < rowCount && timeHours[ptr] < binEnd ? data[k][ptr] : null;
				}
			}
		}

		return result;
	}
</script>

<!-- `importModalOpen` mirrors this modal's local state onto the global appState. The component is
     a module singleton with no instance script, so nothing outside can see `showImportModal` — and
     the guided tours need a REACTIVE signal to advance on. A tour predicate that only queries the
     DOM never re-runs, because the overlay evaluates predicates inside a Svelte `$effect` and
     `document.querySelector` is not a reactive dependency. -->
<!-- Files dropped on the open dialog replace the ones it is previewing (or, for a session,
     close it and load the session), the same routing as a drop anywhere else. Not while an
     import is being committed. -->
<Modal
	bind:showModal={showImportModal}
	onopen={() => (appState.importModalOpen = true)}
	onclose={() => (appState.importModalOpen = false)}
	onFileDrop={handleDialogDrop}
>
	{#snippet header()}
		{#if awaitingPreview}
			<LoadingSpinner
				message={isUrlMode
					? `Fetching data from URL…`
					: targetFiles.length > 1
						? `Previewing ${targetFiles.length} files.`
						: `Importing data from ${targetFile?.name ?? 'file'}.`}
				detail={loadProgress.detail}
			/>
		{:else if awaitingLoad}
			<LoadingSpinner
				message={isUrlMode
					? `Loading data from URL…`
					: targetFiles.length > 1
						? `Importing ${targetFiles.length} files.`
						: `Loading data from ${targetFile?.name ?? 'file'}.`}
				detail={loadProgress.detail}
			/>
		{:else}
			<!-- Stable hook for the guided tours. It goes here, not on .import-container, because
			     the source tabs and the example list both live inside this heading block, and
			     .import-container (further down, and shared with LoadSessionModal) contains
			     neither. -->
			<div class="heading" data-tour="import-data">
				<h2>Import data</h2>
				<div class="source-tabs" role="tablist">
					<button
						type="button"
						class="tab-btn"
						class:active={sourceMode === 'file'}
						onclick={() => (sourceMode = 'file')}
						role="tab"
						aria-selected={sourceMode === 'file'}
					>
						From file
					</button>
					<button
						type="button"
						class="tab-btn"
						class:active={sourceMode === 'url'}
						onclick={() => (sourceMode = 'url')}
						role="tab"
						aria-selected={sourceMode === 'url'}
					>
						From URL
					</button>
					<button
						type="button"
						class="tab-btn"
						class:active={sourceMode === 'example'}
						onclick={showExamplesTab}
						role="tab"
						aria-selected={sourceMode === 'example'}
					>
						Examples
					</button>
				</div>

				{#if sourceMode === 'file'}
					<div
						class="control-input-horizontal"
						style="align-items: center; margin-top: var(--space-4);"
					>
						<button class="dialog-button" style="margin-top:0;" onclick={() => fileInput.click()}
							>{buttonText}</button
						>
						<p class="filename-preview">
							{#if targetFiles.length > 1}
								{targetFiles.length} files selected
							{:else if targetFile}
								{targetFile.name}
							{:else}
								No file selected
							{/if}
						</p>
					</div>
					<p class="tab-hint">
						Recognised formats: CSV / delimited text, Excel (.xlsx; save older .xls files as .xlsx),
						AWD (Actiwatch), and AnCiR session files (.json or .ancir). Other files are inspected
						and imported by content.
					</p>
				{:else if sourceMode === 'url'}
					<div
						class="control-input-horizontal url-input-row"
						style="align-items: center; margin-top: var(--space-4);"
					>
						<input
							class="url-input"
							type="text"
							bind:value={dataUrl}
							placeholder="Paste a URL to a CSV / text file"
							onkeydown={(e) => {
								if (e.key === 'Enter') doPreviewFromURL();
							}}
						/>
						<button
							class="dialog-button"
							style="margin-top:0;"
							onclick={doPreviewFromURL}
							disabled={!dataUrl.trim() || awaitingPreview}
						>
							Load from URL
						</button>
					</div>
				{:else}
					<div class="example-list" style="margin-top: var(--space-4);">
						{#if examplesLoading}
							<LoadingSpinner message="Loading examples…" />
						{:else if examplesError || exampleDatasets.length === 0}
							<p class="tab-hint" data-testid="examples-unavailable">
								{examplesError || "Can't find any example data."}
							</p>
						{:else}
							{#each groupedExampleDatasets as [group, datasets] (group)}
								<p class="example-group-label">{group}</p>
								{#each datasets as ds (ds.id ?? ds.url)}
									<button
										type="button"
										class="example-item"
										title={ds.description ?? ''}
										onclick={() => loadExampleDataset(ds)}
									>
										<span class="example-name">{ds.name}</span>
										{#if ds.description}
											<span class="example-description">{ds.description}</span>
										{/if}
									</button>
								{/each}
							{/each}
						{/if}
					</div>
				{/if}
			</div>
			<input
				bind:this={fileInput}
				id="fileInput"
				type="file"
				multiple
				onchange={onFileChange}
				style="display: none;"
			/>
		{/if}
	{/snippet}

	{#if !awaitingPreview && !awaitingLoad}
		<div class="import-container">
			<div class="preview-placeholder">
				{#if importError}
					<div class="import-error" role="alert" data-testid="import-error">
						<p class="import-error-title">This file could not be imported</p>
						<p class="import-error-detail">{importError}</p>
					</div>
				{/if}
				{#if parsedData && importReady}
					{#if enspireMultiplatePayload}
						<div class="section-row enspire-summary-panel">
							<p class="enspire-summary-title">EnSpire multi-plate format detected</p>
							<p class="enspire-summary-detail">
								This import will create two tables. No preview is shown for this format.
							</p>
							<p class="enspire-summary-detail">
								Plate info table rows: <strong>{enspirePlateInfoRows.toLocaleString()}</strong>
							</p>
							<p class="enspire-summary-detail">
								Binned wells table rows: <strong>{enspireBinnedRows.toLocaleString()}</strong>
							</p>
							<p class="enspire-summary-detail">
								Time axis will be imported as time bins with per-repeat windows.
							</p>
							<p class="enspire-summary-proceed">Proceed with import?</p>
						</div>
					{:else}
						<div class="section-row">
							<div class="control-input-horizontal">
								<!-- The two reading switches share one column, so the row keeps
								     room for the delimiter, skip and sort controls. -->
								<div class="import-checks">
									<label class="control-input-checkbox">
										<input type="checkbox" bind:checked={hasHeader} onchange={() => reParse()} />
										<span class="ci-label">Has header row</span>
									</label>
									{#if targetKind !== 'awd'}
										<label
											class="control-input-checkbox"
											title="Read numbers written with a decimal comma, such as 10,5, as 10.5"
										>
											<input
												type="checkbox"
												data-testid="import-decimal-comma"
												checked={decimalComma}
												onchange={(e) => setDecimalComma(e.currentTarget.checked)}
											/>
											<span class="ci-label">Decimal comma</span>
										</label>
									{/if}
								</div>
								<!-- Widths by content (import dialog truncations, 2026-10-16): Skip lines holds a
								     few digits, so Sort by gets the room for "None (keep file order)". -->
								<ControlInput label="Delimiter" style="flex: 1 1 0">
									<select bind:value={delimiter} onchange={() => reParse()}>
										<option value="">auto</option>
										<option value=",">, (comma)</option>
										<option value=";">; (semicolon)</option>
										<option value="\t">Tab</option>
										<option value="|">| (pipe)</option>
										<option value=" ">(space)</option>
									</select>
								</ControlInput>
								<ControlInput label="Skip lines" style="flex: 0 1 4.5rem">
									<NumberWithUnits bind:value={skipLines} min="0" onInput={() => reParse()} />
								</ControlInput>
								<ControlInput label="Sort by" style="flex: 1.7 1 0">
									<select bind:value={sortBy} disabled={awaitingLoad}>
										<option value="__none__">None (keep file order)</option>
										<option value="__time__">Time (auto-detect)</option>
										{#each headers.filter((h) => selectedColumns.has(h)) as h, hi (hi)}
											<option value={h}>{h}</option>
										{/each}
									</select>
								</ControlInput>
							</div>
						</div>

						{#if emptyFileReason}
							<div class="import-error" role="alert" data-testid="import-empty">
								<p class="import-error-title">Nothing to import</p>
								<p class="import-error-detail">{emptyFileReason}</p>
							</div>
						{:else}
							{#if awdHeaderWarning && targetKind === 'awd'}
								<!-- An AWD start date or time that could not be read is never a silent
								     midnight (review 2026-11-30): say what was assumed, before the import. -->
								<div class="import-warning" role="alert" data-testid="import-awd-start-warning">
									<p class="import-warning-title">Check the start of this recording</p>
									<p class="import-warning-detail">{awdHeaderWarning}</p>
								</div>
							{/if}
							{#if raggedByFile.some((r) => r.count > 0)}
								<!-- Several files: one line per file that has any, in the same note. -->
								<div class="import-note" data-testid="import-ragged-note">
									{#each raggedByFile.filter((r) => r.count > 0) as r, ri (ri)}
										<p class="import-note-line">
											{r.name}: {r.count.toLocaleString()}
											{r.count === 1 ? 'row has' : 'rows have'} a different number of fields than the
											{hasHeader ? 'header' : 'first row'}.
										</p>
									{/each}
									<p class="import-note-line">
										Missing cells are left empty and extra fields are ignored.
									</p>
								</div>
							{:else if raggedByFile.length === 0 && raggedRows > 0}
								<p class="import-note" data-testid="import-ragged-note">
									{isUrlMode ? 'In the preview, ' : ''}{raggedRows.toLocaleString()}
									{raggedRows === 1 ? 'row has' : 'rows have'} a different number of fields than the {hasHeader
										? 'header'
										: 'first row'}: missing cells are left empty and extra fields are ignored.
								</p>
							{/if}
							{#if decimalComma && decimalCommaSuggestion}
								<p class="import-note" data-testid="import-decimal-comma-note">
									{decimalCommaSuggestion.columns.length === 1 ? 'Column' : 'Columns'}
									{decimalCommaSuggestion.columns.map((c) => `"${c}"`).join(', ')}
									{decimalCommaSuggestion.columns.length === 1 ? 'is' : 'are'} written with decimal commas,
									so values such as "{decimalCommaSuggestion.example}" are read as {parseDecimalComma(
										decimalCommaSuggestion.example
									)}. Untick "Decimal comma" if the commas are not decimal points.
								</p>
							{/if}

							{#if overlapNote}
								<p class="section-row overlap-note" data-testid="import-overlap" role="note">
									{overlapNote}
								</p>
							{/if}

							{#if importRowCount > ROW_THRESHOLD}
								<div class="section-row binning-panel">
									<p class="binning-warning">
										{targetFiles.length > 1 ? 'These files have' : 'This file has'}
										{importRowCount.toLocaleString()}
										rows. Consider binning to reduce data size.
									</p>
									<div class="control-input-horizontal">
										<label class="control-input-checkbox">
											<input
												type="checkbox"
												bind:checked={() => binningEnabled, setBinningEnabled}
											/>
											<span class="ci-label">Bin data to</span>
										</label>
										<ControlInput label="Interval (mins)">
											<NumberWithUnits
												bind:value={() => binIntervalMin, setBinInterval}
												min={1}
												step={1}
											/>
										</ControlInput>
									</div>
									{#if binningEnabled}
										<p class="binning-estimate" data-testid="import-binning-estimate">
											{#if dataIntervalMin == null}
												No time column detected, so the sampling interval is unknown.
											{:else}
												~{estimatedBinnedRows.toLocaleString()} rows after binning, {formatInterval(
													dataIntervalMin
												)} intervals detected. Each bin's time is its centre.
											{/if}
										</p>
									{/if}
								</div>
							{/if}

							{#if dateTimePairs.length === 0}
								<!-- Nothing detected: one quiet line, which opens the panel with a pair. -->
								{#if headers.length >= 2}
									<div class="section-row combine-collapsed">
										<button
											type="button"
											class="link-button"
											data-testid="import-combine-open"
											title="Merge a date column and a time column into one date and time column"
											onclick={addPair}>+ Combine date and time columns</button
										>
									</div>
								{/if}
							{:else}
								<div class="section-row combine-panel" data-testid="import-combine-panel">
									<p class="combine-title">
										Combine separate Date and Time columns into a single DateTime column:
									</p>
									{#each dateTimePairs as pair, idx (idx)}
										<div class="combine-row">
											<input
												type="checkbox"
												title="Merge this pair on import"
												checked={combinePairs.has(idx)}
												onchange={(e) => {
													const checked = e.currentTarget.checked;
													combinePairs = checked
														? new Set([...combinePairs, idx])
														: new Set([...combinePairs].filter((i) => i !== idx));
													void refreshSingleTimeValues();
												}}
											/>
											<select
												class="combine-select"
												value={pair.dateCol}
												onchange={(e) => updatePair(idx, 'dateCol', e.currentTarget.value)}
											>
												{#each headers as h (h)}
													<option value={h}>{h}</option>
												{/each}
											</select>
											<span class="combine-plus">+</span>
											<select
												class="combine-select"
												value={pair.timeCol}
												onchange={(e) => updatePair(idx, 'timeCol', e.currentTarget.value)}
											>
												{#each headers as h (h)}
													<option value={h}>{h}</option>
												{/each}
											</select>
											<button
												type="button"
												class="combine-remove"
												title="Remove this pair"
												onclick={() => removePair(idx)}
											>
												×
											</button>
										</div>
									{/each}
									{#if headers.length >= 2}
										<button type="button" class="combine-add" onclick={addPair}>
											+ Add pair
										</button>
									{/if}
								</div>
							{/if}

							{#if (core.data ?? []).length > 0}
								<div class="section-row">
									<label class="control-input-checkbox">
										<input
											type="checkbox"
											bind:checked={replaceMode}
											onchange={() => {
												if (replaceMode) autoSuggestMappings();
												else columnMappings = {};
											}}
										/>
										<span class="ci-label">Replace existing columns</span>
									</label>
								</div>
							{/if}

							<div class="section-row">
								<div class="col-select-actions">
									<button
										class="dialog-button"
										style="margin-top:0;"
										onclick={() => {
											selectedColumns = new Set(headers);
										}}>All</button
									>
									<button
										class="dialog-button"
										style="margin-top:0;"
										onclick={() => {
											selectedColumns = new Set();
										}}>None</button
									>
								</div>
							</div>

							{#if !enspireMultiplatePayload}
								{#if labelRowSuggestion}
									<div class="label-suggest">
										<span
											>Row {labelRowSuggestion.rowIndex + 1} looks like trace labels (text above numeric
											data).</span
										>
										<button
											class="dialog-button label-suggest-yes"
											style="margin-top:0;"
											onclick={() => pickLabelRow(labelRowSuggestion.rowIndex)}
											>Use as labels</button
										>
										<button class="link-button" onclick={() => (labelRowSuggestion = null)}
											>Dismiss</button
										>
									</div>
								{/if}

								<div class="section-row label-actions">
									<span class="label-actions-title">Group labels:</span>
									<button
										class="dialog-button"
										class:active={pickingLabelRow}
										style="margin-top:0;"
										title="Then click a row below to use its cells as column labels"
										onclick={() => (pickingLabelRow = !pickingLabelRow)}
									>
										{pickingLabelRow ? 'Click a row below…' : 'Use a row as labels'}
									</button>
									{#if namesLookLabelled}
										<button
											class="dialog-button"
											style="margin-top:0;"
											title="Strip trailing replicate numbers from column names"
											onclick={applyDeriveLabelsFromNames}>Derive from names</button
										>
									{/if}
									<input
										class="label-bulk-input"
										type="text"
										placeholder="label…"
										bind:value={labelBulkText}
									/>
									<button
										class="dialog-button"
										style="margin-top:0;"
										disabled={selectedColumns.size === 0}
										title="Apply the label to all selected columns"
										onclick={applyLabelToSelected}>Apply to selected</button
									>
									{#if anyLabelsSet || labelRowIndex != null}
										<button class="link-button" onclick={clearLabels}>Clear labels</button>
									{/if}
								</div>
								{#if labelRowIndex != null}
									<p class="label-note">
										Row {labelRowIndex + 1}{targetFiles.length > 1 ? ' of each file' : ''} is used as
										labels and will be excluded from the imported data.
									</p>
								{/if}
							{/if}

							{#if !isUrlMode}
								<p class="import-summary" data-testid="import-summary">
									<span
										><strong>{importRowCount.toLocaleString()}</strong>
										{importRowCount === 1 ? 'row' : 'rows'} to import{targetFiles.length > 1
											? ` from ${targetFiles.length} files`
											: ''}.</span
									>
									{#if previewTimeRange}
										<span
											>"{previewTimeRange.column}" runs from
											<strong>{summaryTime(previewTimeRange.first)}</strong>
											to <strong>{summaryTime(previewTimeRange.last)}</strong>
											({displayZoneName()}).</span
										>
									{/if}
								</p>
							{/if}
							{#each [zonePrompt, dstHint].filter(Boolean) as hint (hint.text)}
								<p class="zone-hint" role="status" data-testid="import-zone-hint">
									<span>{hint.text}</span>
									<button
										type="button"
										class="link-button"
										data-testid="import-zone-hint-accept"
										onclick={() => setImportZone(hint.column, hint.zone)}>{hint.button}</button
									>
								</p>
							{/each}

							<div class="preview-table-wrapper" style="overflow-x: auto; max-width: 100%;">
								<table class="preview-table">
									<thead>
										<tr>
											{#each headers as col, i (`${i}-${selectedColumns.has(col)}-${combinedTimeCols.has(col)}`)}
												{#if combinedTimeCols.has(col)}
													<!-- skip: merged into date col -->
												{:else}
													{@const isCombinedDate = combinedDateCols.has(col)}
													{@const combinedName = isCombinedDate
														? (() => {
																const pIdx = [...combinePairs].find(
																	(j) => dateTimePairs[j].dateCol === col
																);
																return pIdx !== undefined
																	? `${col} ${dateTimePairs[pIdx].timeCol}`
																	: col;
															})()
														: col}
													<th
														class:selected={selectedColumns.has(col)}
														class:unselected={!selectedColumns.has(col)}
													>
														<label class="header-checkbox">
															<input
																type="checkbox"
																checked={selectedColumns.has(col)}
																onchange={(e) => {
																	const checked = e.currentTarget.checked;
																	if (isCombinedDate) {
																		const pIdx = [...combinePairs].find(
																			(j) => dateTimePairs[j].dateCol === col
																		);
																		const timeCol =
																			pIdx !== undefined ? dateTimePairs[pIdx].timeCol : null;
																		if (checked) {
																			selectedColumns = new Set([
																				...selectedColumns,
																				col,
																				...(timeCol ? [timeCol] : [])
																			]);
																		} else {
																			selectedColumns = new Set(
																				[...selectedColumns].filter(
																					(c) => c !== col && c !== timeCol
																				)
																			);
																		}
																	} else {
																		selectedColumns = checked
																			? new Set([...selectedColumns, col])
																			: new Set([...selectedColumns].filter((c) => c !== col));
																	}
																}}
															/>
															<span class="col-name">{combinedName}</span>
														</label>
														{#if replaceMode && selectedColumns.has(col)}
															<select
																class="mapping-select"
																value={columnMappings[combinedName] ?? ''}
																onchange={(e) => {
																	const val = e.currentTarget.value;
																	columnMappings[combinedName] = val === '' ? null : Number(val);
																	columnMappings = { ...columnMappings };
																}}
															>
																<option value="">New column</option>
																{#each existingColumnOptions as opt (opt.id)}
																	<option value={opt.id}>{opt.label}</option>
																{/each}
															</select>
														{/if}
													</th>
												{/if}
											{/each}
										</tr>
										{#if !enspireMultiplatePayload}
											<!-- Detected type (and time format) per column, with an override. -->
											<tr class="type-row" data-testid="import-type-row">
												{#each headers as col, i (`type-${i}-${combinedTimeCols.has(col)}`)}
													{#if combinedTimeCols.has(col)}
														<!-- skip: merged into date col -->
													{:else if combinedDateCols.has(col)}
														<th class="label-cell label-cell-muted" title="Combined date and time"
															>time{@render dayMonthControl(col)}{@render zoneControl(
																combinedNameOf(col),
																''
															)}</th
														>
													{:else}
														{@const info = previewColumnTypes[col]}
														{@const ov = columnTypeOverrides[col]}
														{@const choice = ov?.choice ?? info?.detected.type ?? 'category'}
														<th class="label-cell type-cell">
															<select
																class="type-select"
																style:--choice-chars={typeChoiceLabel(info, choice).length}
																aria-label={`Type of ${col}`}
																data-testid={`import-type-${col}`}
																value={choice}
																onchange={(e) => setColumnTypeChoice(col, e.currentTarget.value)}
															>
																{#each info?.choices ?? [] as c (c.value)}
																	<option value={c.value}
																		>{c.value === info?.detected.type
																			? detectedOptionLabel(c, info)
																			: c.label}</option
																	>
																{/each}
															</select>
															{#if choice === 'time'}
																<input
																	class="label-input type-format"
																	type="text"
																	aria-label={`Time format of ${col}`}
																	data-testid={`import-format-${col}`}
																	title="dayjs format, for example DD/MM/YYYY HH:mm"
																	placeholder="format, e.g. YYYY-MM-DD HH:mm"
																	style:--format-chars={String(
																		ov?.timeFormat ?? formatText(info?.detected.timeFormat) ?? ''
																	).length}
																	value={ov?.timeFormat ?? formatText(info?.detected.timeFormat)}
																	onchange={(e) => setColumnTimeFormat(col, e.currentTarget.value)}
																/>
															{:else if choice === 'epoch-s' || choice === 'epoch-ms'}
																<span class="type-hint" data-testid={`import-epoch-preview-${col}`}
																	>{epochPreview(col, choice)}</span
																>
															{:else if info?.numeric && info.detected.epoch && choice === 'number'}
																<!-- Suggest, never convert: the column stays a Number until the user accepts. -->
																<span
																	class="type-suggest"
																	data-testid={`import-epoch-suggest-${col}`}
																	>Looks like Unix time in {info.detected.epoch === 's'
																		? 'seconds'
																		: 'milliseconds'}.
																	<button
																		type="button"
																		class="link-button"
																		data-testid={`import-epoch-accept-${col}`}
																		onclick={() =>
																			setColumnTypeChoice(col, `epoch-${info.detected.epoch}`)}
																		>Import as time</button
																	></span
																>
															{/if}
															{#if choice === 'time' && !ov?.timeFormat}
																{@render dayMonthControl(col)}
															{/if}
															{#if choice === 'time'}
																{@render zoneControl(col, effectiveTimeFormat(col))}
															{/if}
															{#if !ov && info?.detected.empty}
																<span class="type-hint" data-testid={`import-empty-${col}`}
																	>{info.wholeFile
																		? 'No values in this column'
																		: `No values in the first ${(info.sampledRows ?? previewRowCount).toLocaleString()} rows; the type is decided from the full file on import`}</span
																>
															{:else if !ov && info?.sampledRows != null}
																<span class="type-hint" data-testid={`import-sampled-${col}`}
																	>Detected from the first {info.sampledRows.toLocaleString()} rows (the
																	preview rows are mostly blank)</span
																>
															{/if}
															{#if choice === 'number' && info?.nonNumeric.count > 0}
																<span
																	class="type-warn"
																	data-testid={`import-nonnumeric-${col}`}
																	title="These cells will be missing values in the imported column. The import also reports the count for the whole file."
																	>{info.nonNumeric.count} preview
																	{info.nonNumeric.count === 1 ? 'cell is' : 'cells are'} not a number
																	(e.g. "{info.nonNumeric.example}"): imported as missing</span
																>
															{/if}
														</th>
													{/if}
												{/each}
											</tr>
											<tr class="label-row">
												{#each headers as col, i (`lbl-${i}-${combinedTimeCols.has(col)}`)}
													{#if combinedTimeCols.has(col)}
														<!-- skip: merged into date col -->
													{:else if combinedDateCols.has(col)}
														<th class="label-cell label-cell-muted" title="Time column">time</th>
													{:else}
														<th class="label-cell">
															<input
																class="label-input"
																type="text"
																placeholder="label"
																value={columnLabels[col] ?? ''}
																oninput={(e) => {
																	columnLabels = { ...columnLabels, [col]: e.currentTarget.value };
																}}
															/>
														</th>
													{/if}
												{/each}
											</tr>
										{/if}
									</thead>
									<tbody>
										{#each Array(Math.min(6, Math.max(0, previewRowCount - (previewDisplayStart - 1)))), i (i)}
											{@const rowIdx = previewDisplayStart - 1 + i}
											<tr
												class:pickable={pickingLabelRow}
												class:is-label-row={rowIdx === labelRowIndex}
												onclick={pickingLabelRow ? () => pickLabelRow(rowIdx) : null}
												title={pickingLabelRow ? 'Use this row as column labels' : null}
											>
												{#each headers as col, ci (ci)}
													{#if combinedTimeCols.has(col)}
														<!-- skip: merged -->
													{:else if combinedDateCols.has(col)}
														{@const pIdx = [...combinePairs].find(
															(j) => dateTimePairs[j].dateCol === col
														)}
														{@const timeColName =
															pIdx !== undefined ? dateTimePairs[pIdx].timeCol : null}
														<td
															class:selected={selectedColumns.has(col)}
															class:unselected={!selectedColumns.has(col)}
														>
															{parsedData[col]?.[rowIdx] ?? ''}
															{timeColName ? (parsedData[timeColName]?.[rowIdx] ?? '') : ''}
														</td>
													{:else}
														<td
															class:selected={selectedColumns.has(col)}
															class:unselected={!selectedColumns.has(col)}
														>
															{#if isBlankEntry(parsedData[col]?.[rowIdx])}
																<!-- A blank cell says so, muted and italic so it never reads as a value. -->
																<span class="blank-cell">Blank</span>
															{:else}
																{parsedData[col][rowIdx]}
															{/if}
														</td>
													{/if}
												{/each}
											</tr>
										{/each}
									</tbody>
								</table>
							</div>
							<div
								class="control-input"
								style="flex-direction: row; align-items: center; gap: var(--space-2); flex-wrap: wrap;"
							>
								<p style="margin:0;">Row</p>
								<!-- Sized to its content: unwrapped, the number field stretched across
							     most of the modal for a one- to five-digit value. -->
								<span class="preview-row-start">
									<NumberWithUnits
										min={1}
										max={Math.max(1, previewRowCount - 5)}
										step={1}
										style="width: 100%;"
										bind:value={previewDisplayStart}
									/>
								</span>
								<p style="margin:0;">
									to {Math.min(previewDisplayStart + 5, previewRowCount)} of {previewTruncated
										? `the first ${previewRowCount.toLocaleString()} (preview)`
										: previewRowCount.toLocaleString()}
								</p>
							</div>

							{#if targetFiles.length > 1}
								<div class="multi-file-list">
									<p class="multi-file-title">Files to concatenate ({targetFiles.length}):</p>
									<ul>
										{#each targetFiles as file, i (i)}
											<li class="file-item">
												<span class="file-item-name">{file.name}</span>
												{#if i === 0}
													<span class="badge badge-reference">reference</span>
												{:else if checkingHeaders}
													<span class="badge badge-checking">checking…</span>
												{:else}
													{@const fatal = extraFileErrors.find((e) => e.filename === file.name)}
													{@const partial = mismatchedColumns.some((m) =>
														m.missingFrom.includes(file.name)
													)}
													{#if fatal}
														<span class="badge badge-error" title={fatal.error}>✗ error</span>
													{:else if partial}
														<span class="badge badge-warn">⚠ partial</span>
													{:else}
														<span class="badge badge-ok">✓ ok</span>
													{/if}
												{/if}
											</li>
										{/each}
									</ul>
									{#if extraFileErrors.length === 0}
										<label class="control-input-checkbox source-option">
											<input
												type="checkbox"
												data-testid="import-source-column"
												bind:checked={addSourceColumn}
											/>
											<span class="ci-label"
												>Add a "{sourceColumnName()}" column naming each row's file</span
											>
										</label>
									{/if}
									{#if extraFileErrors.length > 0}
										<div class="mismatch-warning">
											<p class="mismatch-warning-title">Cannot import these files:</p>
											{#each extraFileErrors as err, ei (ei)}
												<p class="mismatch-detail">
													<strong>{err.filename}:</strong>
													{err.error}
												</p>
											{/each}
										</div>
									{:else if mismatchedColumns.length > 0}
										<div class="mismatch-warning-soft">
											<p class="mismatch-warning-title">
												Some columns are not present in every file. Only the {commonColumns.length}
												common column{commonColumns.length === 1 ? '' : 's'} will be imported.
											</p>
											{#each mismatchedColumns as m (m.column)}
												<p class="mismatch-detail">
													<strong>{m.column}</strong>: missing from {m.missingFrom.join(', ')}
												</p>
											{/each}
										</div>
									{/if}
								</div>
							{/if}
						{/if}
					{/if}
				{:else if !awaitingPreview && !awaitingLoad && !importError}
					<p>Choose file to preview data</p>
				{/if}
			</div>
		</div>
	{/if}

	<!-- Day/month order for a date column whose values read either way round
	     (STAT-17): a choice when nothing in the file settles it, else the reason. -->
	{#snippet zoneControl(key, fmt)}
		{@const suggestion = zoneSuggestions[key]}
		{@const zone = importZoneFor(key)}
		{@const hasOffset = formatHasOffset(fmt)}
		{@const shown = zone === UTC_ZONE ? (hasOffset ? 'UTC' : AS_WRITTEN_LABEL) : zoneLabel(zone)}
		<span class="type-zone" style:--zone-chars={shown.length + (suggestion ? 11 : 0)}>
			<TimeZoneSelect
				value={zone}
				suggested={suggestion?.zone ?? null}
				utcLabel={hasOffset ? 'UTC' : AS_WRITTEN_LABEL}
				ariaLabel={`Time zone of ${key}`}
				testid={`import-zone-${key}`}
				title={hasOffset
					? 'The zone these times are shown in. Their offsets already fix each instant.'
					: 'Where these times were recorded. They are kept exactly as written.'}
				onChange={(z) => setImportZone(key, z)}
			/>
		</span>
		{#if suggestion}
			<span class="type-hint" data-testid={`import-zone-detected-${key}`}
				>Offsets in the text: {suggestion.offsets.join(', ')}.{suggestion.note
					? ` ${suggestion.note}`
					: ''}</span
			>
		{/if}
	{/snippet}

	{#snippet dayMonthControl(col)}
		{@const dm = previewColumnTypes[col]?.dayMonth}
		{#if dm?.ambiguous}
			{@const asDay = dayMonthReading(col, dm.dayFirst)}
			{@const asMonth = dayMonthReading(col, dm.monthFirst)}
			<span class="type-warn type-daymonth" data-testid={`import-daymonth-${col}`}>
				<span class="type-warn-title">Day or month first?</span>
				Every day value is 12 or less, so {asDay ? `"${asDay.value}"` : 'each date'} could be either.
				{dateOrderChoice[col]
					? ''
					: `Your browser's locale reads ${localeDateOrder === 'day' ? 'day' : 'month'} first.`}
				<select
					class="type-select"
					aria-label={`Date order of ${col}`}
					value={dm.order}
					onchange={(e) => setDateOrder(col, e.currentTarget.value)}
				>
					<option value="day">Day first{asDay ? `: ${asDay.text}` : ''}</option>
					<option value="month">Month first{asMonth ? `: ${asMonth.text}` : ''}</option>
				</select>
			</span>
		{:else if dm?.settled}
			<span class="type-hint" data-testid={`import-daymonth-${col}`}
				>{dm.settled.order === 'day' ? 'Day' : 'Month'} first: row {dm.settled.row} has "{dm.settled
					.value}"</span
			>
		{/if}
	{/snippet}

	{#snippet button()}
		<div class="dialog-button-container">
			{#if canConfirmImport()}
				<button id="confirmImport" class="dialog-button primary" onclick={confirmImport}
					>{enspireMultiplatePayload ? 'Proceed import' : 'Confirm import'}</button
				>
			{/if}
		</div>
	{/snippet}
</Modal>

<style>
	.heading {
		margin-bottom: var(--space-4);
	}

	.example-group-label {
		margin: var(--space-5) 0 var(--space-2);
		font-size: var(--font-xs);
		font-weight: 700;
		letter-spacing: 0.08em;
		text-transform: uppercase;
		color: var(--color-text-muted);
	}
	.example-group-label:first-child {
		margin-top: 0;
	}

	/* Tabbed source picker — mirrors LoadSessionModal. */
	.source-tabs {
		display: flex;
		gap: 4px;
		margin-top: var(--space-4);
		border-bottom: 1px solid var(--color-lightness-85);
	}

	.tab-btn {
		background: transparent;
		border: 0;
		border-bottom: 2px solid transparent;
		padding: 6px 10px;
		cursor: pointer;
		color: var(--color-lightness-35);
		font-size: var(--font-lg);
	}

	.tab-btn:hover:not(:disabled) {
		color: var(--color-lightness-10);
	}

	.tab-btn.active {
		color: var(--color-lightness-10);
		border-bottom-color: var(--color-accent);
		font-weight: 600;
	}

	.tab-hint {
		color: var(--color-lightness-35);
		font-size: var(--font-md);
		margin: 0;
	}

	.example-list {
		display: flex;
		flex-direction: column;
		gap: 6px;
		max-height: 40vh;
		overflow-y: auto;
	}

	.example-item {
		display: flex;
		flex-direction: column;
		gap: 2px;
		padding: 8px 10px;
		text-align: left;
		border: 1px solid var(--color-lightness-85);
		border-radius: var(--radius-sm, 4px);
		background: var(--surface-card);
		font: inherit;
		cursor: pointer;
		width: 100%;
	}

	.example-item:hover {
		background-color: var(--color-lightness-95);
		border-color: var(--color-hover);
	}

	.example-name {
		font-weight: 600;
		font-size: var(--font-lg);
	}

	.example-description {
		font-size: var(--font-sm);
		color: var(--color-lightness-35);
	}

	.filename-preview {
		font-size: var(--font-sm);
		color: var(--color-text-muted);
		margin: 0;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.url-input {
		flex: 1 1 auto;
		min-width: 0;
		padding: 0.3rem 0.5rem;
		font-size: var(--font-md);
		border: 1px solid var(--color-lightness-85);
		border-radius: var(--radius-1, 4px);
		background: var(--color-lightness-97);
		color: inherit;
		box-sizing: border-box;
	}
	.url-input:focus {
		outline: none;
		border-color: var(--color-accent);
	}

	.enspire-summary-panel {
		margin: var(--space-4) 0;
		padding: var(--space-5) 0.9rem;
		border: 1px solid var(--color-info);
		border-radius: var(--radius-sm);
		background: var(--color-info-bg);
	}

	.enspire-summary-title {
		margin: 0 0 0.35rem 0;
		font-weight: 700;
	}

	.enspire-summary-detail {
		margin: 0.2rem 0;
		font-size: 0.9em;
	}

	.enspire-summary-proceed {
		margin: 0.55rem 0 0 0;
		font-weight: 600;
	}

	.col-select-actions {
		display: flex;
		flex-direction: row;
		gap: var(--space-4);
	}

	/* ── Group-label capture UI ──────────────────────────────────────────────── */
	.label-actions {
		display: flex;
		flex-direction: row;
		align-items: center;
		flex-wrap: wrap;
		gap: var(--space-3);
		margin-top: var(--space-3);
	}
	.label-actions-title {
		font-size: var(--font-sm);
		font-weight: 600;
		color: var(--color-lightness-35);
	}
	.label-bulk-input {
		font-size: var(--font-sm);
		padding: 0.15rem var(--space-3);
		border: 1px solid var(--color-lightness-80);
		border-radius: var(--radius-1, 4px);
		max-width: 10rem;
	}
	.dialog-button.active {
		outline: 2px solid var(--color-accent);
		outline-offset: 1px;
	}
	.link-button {
		background: none;
		border: none;
		/* Accent as TEXT needs 4.5:1; --color-accent is 2.84:1 and stays for rings,
		   borders and glows only. */
		color: var(--color-accent-text);
		cursor: pointer;
		font-size: var(--font-sm);
		text-decoration: underline;
		padding: 0;
	}
	.label-suggest {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		flex-wrap: wrap;
		margin-top: var(--space-3);
		padding: var(--space-2) var(--space-3);
		background: var(--color-lightness-97);
		border: 1px solid var(--color-lightness-90);
		border-radius: var(--radius-1, 4px);
		font-size: var(--font-sm);
	}
	.label-note {
		margin: var(--space-2) 0 0;
		font-size: var(--font-sm);
		color: var(--color-lightness-35);
		font-style: italic;
	}

	/* ── Preview table ───────────────────────────────────────────────────────── */
	.preview-table-wrapper {
		margin-top: var(--space-4);
	}

	.preview-table {
		border-collapse: collapse;
		font-size: var(--font-sm);
	}

	.preview-table th,
	.preview-table td {
		padding: 0.2rem var(--space-4);
		border: 1px solid var(--color-lightness-90);
		white-space: nowrap;
	}

	.preview-table th.selected,
	.preview-table td.selected {
		background-color: var(--color-lightness-97);
	}

	.preview-table th.unselected,
	.preview-table td.unselected {
		/* Not a disabled control — leaving a column out is a user CHOICE, and the
		   cell text still has to be readable to make that choice. At 0.35 the
		   composite was 1.90:1, the worst text ratio in the app; 0.7 gives 4.95:1.
		   The state signal was never the background tint (which composites to
		   within a hair of .selected either way) — it is the text muting plus the
		   header checkbox, both of which survive and read better at 0.7. */
		opacity: 0.7;
		background-color: var(--color-lightness-95);
	}

	.header-checkbox {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		cursor: pointer;
		font-size: var(--font-sm);
		color: var(--color-lightness-35);
	}

	.preview-table th.label-cell {
		background: var(--color-lightness-97);
		padding: 0.1rem var(--space-3);
	}
	.preview-table th.label-cell-muted {
		color: var(--color-text-muted);
		font-style: italic;
		font-weight: 400;
		text-align: center;
	}
	.preview-row-start {
		display: inline-flex;
		width: 5rem;
	}
	.preview-row-start :global(.number-input-wrapper) {
		width: 100%;
		min-width: 0;
	}
	.type-cell {
		vertical-align: top;
	}
	/* The field look is app.css's (UI-11); a column-header picker uses the dense type size. */
	.type-select {
		display: block;
		width: 100%;
		/* The chosen label in full ("Number (detected)" was cut to "Number (det..."): the
		   label's length in ch (--choice-chars, set on the element) plus the field's insets. */
		min-width: calc(
			var(--choice-chars, 12) * 1ch + var(--field-padding-x) + var(--select-padding-right) + 2px
		);
		--field-font-size: var(--font-sm);
		--field-font-weight: 400;
		--field-bg: var(--surface-card);
	}
	/* Wide enough for the whole format string: the column grows to it rather than cutting
	   "YYYY-MM-DD HH:mm:ss" to "YYYY-MM-DD HH:mm:". Monospace, so 1ch is one character;
	   the extra 1ch and the padding and border keep the caret clear of the last one. */
	.type-format {
		display: block;
		margin-top: var(--space-1);
		font-family: var(--font-mono, ui-monospace, monospace);
	}
	/* Two classes so it outranks .label-input's 4rem minimum, which comes later. */
	.label-input.type-format {
		min-width: calc((max(var(--format-chars, 0), 12) + 1) * 1ch + 0.5rem + 2px);
	}
	/* The header cell is nowrap (so the type row lines up), and a hint used to inherit it: one
	   long line ("Detected from the first 111 rows (the preview rows are mostly blank)") that
	   stretched its column and ran past the preview's edge. A zero width with a full minimum
	   takes it out of the column's sizing: it wraps inside the width the type picker already
	   gives the column, and never widens it. */
	.type-hint {
		display: block;
		width: 0;
		min-width: 100%;
		margin-top: var(--space-1);
		font-size: var(--font-xs);
		font-weight: 400;
		color: var(--color-text-muted);
		text-align: left;
		white-space: normal;
	}
	/* A blank preview cell, in words rather than a dash (which reads as a value: a minus, or
	   "not applicable"), set apart from the file's own text. */
	.blank-cell {
		font-size: var(--font-xs);
		font-style: italic;
		color: var(--color-text-muted);
	}
	/* A one-click type suggestion (Unix time in a numeric column). Wraps like .type-warn. */
	.type-suggest {
		display: block;
		max-width: 16rem;
		margin-top: var(--space-1);
		font-size: var(--font-xs);
		font-weight: 400;
		color: var(--color-text-muted);
		text-align: left;
		white-space: normal;
	}
	.type-suggest .link-button {
		font-size: var(--font-xs);
		font-weight: 600;
	}
	/* A per-column problem the user should look at before importing. The cell is
	   nowrap (so the type row lines up); these wrap inside a readable width. */
	.type-warn {
		display: block;
		max-width: 16rem;
		margin-top: var(--space-1);
		padding: var(--space-1) var(--space-2);
		border: 1px solid var(--color-warning);
		border-radius: var(--radius-xs);
		background: var(--color-warning-bg);
		color: var(--color-warning-text);
		font-size: var(--font-xs);
		font-weight: 400;
		font-style: normal;
		text-align: left;
		white-space: normal;
	}
	.type-warn-title {
		display: block;
		font-weight: 600;
	}
	/* The zone picker sits under the time format, at the same dense size. Its width comes from
	   the CHOSEN label (--zone-chars), not the longest of ~400 zone names, so it never widens
	   the column more than the label it shows. */
	.type-zone {
		display: block;
		margin-top: var(--space-1);
	}
	.type-zone :global(.tz-select) {
		display: block;
		width: 100%;
		min-width: calc(
			var(--zone-chars, 12) * 1ch + var(--field-padding-x) + var(--select-padding-right) + 2px
		);
		--field-font-size: var(--font-sm);
		--field-font-weight: 400;
		--field-bg: var(--surface-card);
	}
	.label-cell-muted .type-zone {
		font-style: normal;
		text-align: left;
	}
	.type-daymonth .type-select {
		margin-top: var(--space-1);
		min-width: 0;
	}
	.import-checks {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: var(--space-1);
		flex: 0 0 auto;
	}
	.import-checks .control-input-checkbox {
		width: auto;
		white-space: nowrap;
	}
	.import-note {
		margin: var(--space-2) 0;
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--color-info);
		border-radius: var(--radius-sm);
		background: var(--color-info-bg);
		font-size: var(--font-sm);
	}
	.import-note-line {
		margin: 0;
	}
	.import-note-line + .import-note-line {
		margin-top: var(--space-1);
	}
	.import-error {
		margin: 0 0 var(--space-4);
		padding: var(--space-3) var(--space-4);
		border: 1px solid var(--color-error-border);
		border-radius: var(--radius-sm);
		background: var(--color-error-bg);
		color: var(--color-error);
	}
	.import-error-title {
		margin: 0 0 var(--space-1);
		font-weight: 600;
	}
	.import-error-detail {
		margin: 0;
		font-size: var(--font-sm);
		overflow-wrap: anywhere;
	}
	.label-input {
		width: 100%;
		min-width: 4rem;
		font-size: var(--font-sm);
		padding: 0.1rem 0.25rem;
		border: 1px solid var(--color-lightness-85);
		border-radius: var(--radius-xs);
		box-sizing: border-box;
	}
	.preview-table tr.pickable {
		cursor: pointer;
	}
	.preview-table tr.pickable:hover td {
		background: var(--color-lightness-90);
	}
	.preview-table tr.is-label-row td {
		background: var(--color-accent-soft, #dbeafe);
		font-style: italic;
	}

	/* ── Multi-file concatenation UI ─────────────────────────────────────────── */
	.multi-file-list {
		margin-top: 0.75em;
		padding: 0.5em 0.75em;
		border: 1px solid var(--color-border, var(--color-lightness-80));
		border-radius: var(--radius-sm);
		background: var(--color-surface-alt, #f8f8f8);
	}
	.multi-file-title {
		font-weight: 600;
		margin: 0 0 0.4em 0;
		font-size: 0.9em;
	}
	.multi-file-list ul {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 0.25em;
	}
	.file-item {
		display: flex;
		align-items: center;
		gap: 0.5em;
		font-size: 0.85em;
	}
	.file-item-name {
		flex: 1;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.badge {
		flex-shrink: 0;
		padding: 0.1em 0.45em;
		border-radius: var(--radius-xs);
		font-size: 0.8em;
		font-weight: 600;
	}
	.badge-reference {
		background: var(--color-neutral, #ddd);
		color: #555;
	}
	.badge-checking {
		background: var(--color-info-bg);
		color: var(--color-info-text);
	}
	.badge-ok {
		background: var(--color-success-bg);
		color: var(--color-success);
	}
	.badge-error {
		background: var(--color-error-bg);
		color: var(--color-error);
		cursor: help;
	}
	.badge-warn {
		background: var(--color-warning-bg);
		color: var(--color-warning-text);
	}
	.mismatch-warning-soft {
		margin-top: 0.5em;
		padding: 0.4em 0.6em;
		border: 1px solid var(--color-warning);
		border-radius: var(--radius-xs);
		background: var(--color-warning-bg);
		color: var(--color-warning-text);
		font-size: 0.82em;
	}
	.mismatch-warning {
		margin-top: 0.5em;
		padding: 0.4em 0.6em;
		border: 1px solid var(--color-error-border);
		border-radius: var(--radius-xs);
		background: var(--color-error-bg);
		color: var(--color-error);
		font-size: 0.82em;
	}
	.mismatch-warning-title {
		font-weight: 600;
		margin: 0 0 0.25em 0;
	}
	.mismatch-detail {
		margin: 0.2em 0 0 0;
		word-break: break-all;
	}
	/* ─────────────────────────────────────────────────────────────────────────── */

	/* A problem that does not stop the import but changes what it means (an AWD start time
	   that could not be read). Wraps inside the dialog. */
	.import-warning {
		margin: 0.5em 0;
		padding: 0.5em 0.75em;
		border: 1px solid var(--color-warning);
		border-radius: var(--radius-sm);
		background: var(--color-warning-bg);
		color: var(--color-warning-text);
		font-size: var(--font-sm);
		line-height: 1.4;
		overflow-wrap: anywhere;
	}
	.import-warning-title {
		margin: 0 0 0.25em 0;
		font-weight: 600;
	}
	.import-warning-detail {
		margin: 0;
	}
	.binning-panel {
		margin: 0.5em 0;
		padding: 0.5em 0.75em;
		border: 1px solid var(--color-warning);
		border-radius: var(--radius-sm);
		background: var(--color-warning-bg);
	}
	.binning-warning {
		font-weight: 600;
		margin: 0 0 0.25em 0;
	}
	.binning-estimate {
		opacity: 0.7;
		font-size: 0.9em;
	}

	/* ── Times shared between files (information only) ───────────────────── */
	.overlap-note {
		margin: 0.5em 0;
		padding: 0.5em 0.75em;
		border: 1px solid var(--color-warning);
		border-radius: var(--radius-sm);
		background: var(--color-warning-bg);
		font-size: var(--font-sm);
		line-height: 1.4;
	}
	.source-option {
		margin-top: 0.5em;
		font-size: 0.85em;
	}
	.import-summary {
		display: flex;
		flex-wrap: wrap;
		gap: 0 0.5em;
		margin: var(--space-3) 0 0;
		font-size: var(--font-sm);
	}
	/* A zone hint under the summary: information with one button, never applied by itself. */
	.zone-hint {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0 0.5em;
		margin: var(--space-2) 0 0;
		padding: var(--space-2) var(--space-3);
		font-size: var(--font-sm);
		color: var(--color-warning-text);
		background: var(--color-warning-bg);
		border-radius: var(--radius-sm);
	}
	.zone-hint .link-button {
		padding: 0;
	}
	.combine-collapsed {
		margin: 0.25em 0;
	}
	/* The row is a stretching flex column: keep the link its own width, at the left. */
	.combine-collapsed .link-button {
		align-self: flex-start;
	}

	/* ── Date+Time combine panel ────────────────────────────────────────────── */
	.combine-panel {
		margin: 0.5em 0;
		padding: 0.5em 0.75em;
		border: 1px solid var(--color-info);
		border-radius: var(--radius-sm);
		background: var(--color-info-bg);
	}
	.combine-title {
		font-weight: 600;
		margin: 0 0 0.25em 0;
		font-size: 0.9em;
	}
	.combine-row {
		display: flex;
		align-items: center;
		gap: 0.4em;
		font-size: 0.85em;
		margin: 0.25em 0;
	}
	.combine-select {
		flex: 1 1 auto;
		min-width: 6ch;
	}
	.combine-plus {
		font-weight: 700;
		color: var(--color-text-muted);
	}
	.combine-remove {
		font: inherit;
		font-size: 1.1em;
		line-height: 1;
		padding: 0 0.4em;
		border: 1px solid transparent;
		border-radius: 2px;
		background: transparent;
		color: var(--color-text-muted);
		cursor: pointer;
	}
	.combine-remove:hover {
		color: var(--color-error);
		border-color: currentColor;
	}
	.combine-add {
		font: inherit;
		font-size: 0.85em;
		margin-top: 0.4em;
		padding: 0.2em 0.6em;
		border: 1px dashed var(--color-info);
		border-radius: 2px;
		background: transparent;
		color: var(--color-info-text);
		cursor: pointer;
	}
	.combine-add:hover {
		background: var(--color-info-bg);
	}

	/* ── Mapping dropdown in replace mode ───────────────────────────────────── */
	.mapping-select {
		display: block;
		width: 100%;
		margin-top: 0.25em;
		--field-font-size: var(--font-xs);
	}
</style>
