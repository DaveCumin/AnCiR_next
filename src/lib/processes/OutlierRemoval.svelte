<script module>
	import NumberWithUnits from '$lib/components/inputs/NumberWithUnits.svelte';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import AttributeSelect from '$lib/components/inputs/AttributeSelect.svelte';
	import { KahanSum, kahanMean } from '$lib/utils/numerics.js';
	import { dataEnteringProcess } from '$lib/core/processInput.js';
	import { quantileType7 } from '$lib/utils/sampleStats.js';
	import { isInvalidValue } from '$lib/utils/stats.js';
	import { madScale, medianValue, qnScale, snScale } from '$lib/utils/robustScale.js';

	// robustThreshold is the k shared by the three median-based rules (MAD, Sn, Qn); the
	// z and IQR rules keep their own arguments, so sessions saved before it existed load
	// unchanged. z-score stays the default for the same reason.
	const outlierremoval_defaults = new Map([
		['method', { val: 'zscore' }],
		['iqrMultiplier', { val: 1.5 }],
		['zThreshold', { val: 3 }],
		['robustThreshold', { val: 2.5 }]
	]);

	export const outlierRemovalMethodOptions = ['iqr', 'zscore', 'mad', 'sn', 'qn'];
	export const outlierRemovalMethodDisplay = ['IQR', 'Z-score', 'MAD', 'Sn', 'Qn'];

	/** The median-based rules and the scale each divides by. */
	const ROBUST_SCALES = {
		mad: { fn: madScale, name: 'scaled MAD' },
		sn: { fn: snScale, name: 'Sn' },
		qn: { fn: qnScale, name: 'Qn' }
	};

	// Outlier detection functions
	/**
	 * Tukey fences on type-7 quartiles (R's default, numpy.percentile's default, and what
	 * the Boxplot and DescribeData use), so a value is an outlier here exactly when the
	 * Boxplot draws it as one. sorted[floor(n/4)] used to disagree (review STAT-22).
	 */
	export function detectOutliersIQR(y, multiplier = 1.5) {
		const q1 = quantileType7(y, 0.25);
		const q3 = quantileType7(y, 0.75);
		const iqr = q3 - q1;
		const lowerBound = q1 - multiplier * iqr;
		const upperBound = q3 + multiplier * iqr;
		return y.map((val) => val < lowerBound || val > upperBound);
	}

	export function detectOutliersZScore(y, threshold = 3) {
		const mean = kahanMean(y);
		const sumSq = new KahanSum();
		for (let val of y) {
			const diff = val - mean;
			sumSq.add(diff * diff);
		}
		const variance = sumSq.value / y.length;
		const std = Math.sqrt(variance);
		// A flat column has std === 0; every z-score is 0/0 = NaN, which already
		// flags nothing, but return an explicit all-false mask so the intent is
		// clear and no future refactor can turn this into an all-outliers wipe.
		if (std === 0) return y.map(() => false);
		return y.map((val) => Math.abs((val - mean) / std) > threshold);
	}

	/**
	 * Median-based rule: flag |x_i - median| / S > k, S the scaled MAD (1.4826 MAD; Leys et
	 * al. 2013, J Exp Soc Psychol 49:764-766, recommend k = 2.5) or Rousseeuw and Croux's
	 * (1993, JASA 88:1273-1283) Sn or Qn with their large-sample constants (robustScale.js).
	 * S = 0 (more than half the values identical for the MAD and Sn; enough tied pairs for
	 * Qn) leaves every distance undefined, so nothing is flagged, as the z rule does for a
	 * zero SD; outlierRemovalWarnings says why.
	 * @param {number[]} y clean numeric values
	 * @param {'mad'|'sn'|'qn'} method
	 * @param {number} [threshold]
	 */
	export function detectOutliersRobust(y, method, threshold = 2.5) {
		const centre = medianValue(y);
		const scale = ROBUST_SCALES[method].fn(y);
		const mask =
			scale > 0 ? y.map((v) => Math.abs(v - centre) / scale > threshold) : y.map(() => false);
		return { mask, centre, scale };
	}

	/**
	 * The present values of x by the house rule ('' and ' ' are missing, since isNaN('') is
	 * false and they used to enter as zeros; a numeric string is a number), with their
	 * positions in x.
	 * @param {any[]} x
	 */
	export function outlierValidData(x) {
		const validIndices = [];
		const validData = [];
		for (let i = 0; i < x.length; i++) {
			if (!isInvalidValue(x[i])) {
				validIndices.push(i);
				validData.push(Number(x[i]));
			}
		}
		return { validIndices, validData };
	}

	/**
	 * The ONE outlier decision, used by outlierremoval() and by the node's "Removed values"
	 * list, so the two can never disagree. Any method other than zscore/mad/sn/qn is the IQR
	 * rule (as it always was). Returns the mask over validData and what the rule used:
	 * `centre`/`scale` (zscore: mean and SD; mad/sn/qn: median and the scale), or the IQR
	 * fences `lower`/`upper`.
	 * @param {number[]} validData clean numeric values
	 * @param {{method?: string, zThreshold?: number, iqrMultiplier?: number, robustThreshold?: number}} args
	 */
	export function detectOutliers(validData, args = {}) {
		const method = args.method;
		if (method === 'zscore') {
			const threshold = args.zThreshold ?? 3;
			const mean = kahanMean(validData);
			const sumSq = new KahanSum();
			for (const v of validData) sumSq.add((v - mean) * (v - mean));
			const scale = Math.sqrt(sumSq.value / validData.length);
			return {
				method,
				mask: detectOutliersZScore(validData, threshold),
				centre: mean,
				scale
			};
		}
		if (method === 'mad' || method === 'sn' || method === 'qn') {
			const res = detectOutliersRobust(validData, method, args.robustThreshold ?? 2.5);
			return { method, ...res };
		}
		const multiplier = args.iqrMultiplier ?? 1.5;
		const q1 = quantileType7(validData, 0.25);
		const q3 = quantileType7(validData, 0.75);
		return {
			method: 'iqr',
			mask: detectOutliersIQR(validData, multiplier),
			lower: q1 - multiplier * (q3 - q1),
			upper: q3 + multiplier * (q3 - q1)
		};
	}

	/** Three significant figures, without trailing zeros. */
	const sig3 = (v) => String(Number(v.toPrecision(3)));

	/**
	 * One line saying what the rule measured against, for the node panel:
	 * "median 14, scaled MAD 2.97", "mean 47.3, SD 82.8" or "fences -2.5 to 11.5".
	 * @param {ReturnType<typeof detectOutliers>} res
	 */
	export function outlierRuleSummary(res) {
		if (res.method === 'iqr') return `fences ${sig3(res.lower)} to ${sig3(res.upper)}`;
		if (res.method === 'zscore') return `mean ${sig3(res.centre)}, SD ${sig3(res.scale)}`;
		return `median ${sig3(res.centre)}, ${ROBUST_SCALES[res.method].name} ${sig3(res.scale)}`;
	}

	export function outlierremoval(x, args) {
		const { validIndices, validData } = outlierValidData(x);

		if (validData.length < 4) {
			return x; // Return original if not enough data
		}

		let outlierMask;
		try {
			outlierMask = detectOutliers(validData, args).mask;
		} catch (error) {
			console.warn('Outlier detection failed:', error);
			return x; // Return original on error
		}

		// Replace outliers with null, preserving original array length and indices
		const out = [...x];
		for (let i = 0; i < validIndices.length; i++) {
			if (outlierMask[i]) {
				out[validIndices[i]] = null;
			}
		}
		return out;
	}

	/**
	 * Too-few-points warning for the node's ⚠ badge (processWarnings.js). The
	 * compute above is UNCHANGED — under 4 valid points it still passes the data
	 * through with nothing removed — this message just says so. Pure, so it is
	 * unit-testable without a session. Also warns when the z rule cannot fire at this n.
	 * @param {any[]} x
	 * @param {{method?: string, zThreshold?: number}} [args]
	 */
	export function outlierRemovalWarnings(x, args = {}) {
		if (x.length === 0) return [];
		const validCount = x.reduce((n, v) => (isInvalidValue(v) ? n : n + 1), 0);
		if (validCount < 4) {
			return [
				`Outlier detection needs at least 4 valid points to estimate what is typical, and this ` +
					`input has ${validCount} (missing cells do not count), so the data passed through ` +
					`unchanged with nothing removed. Wire in a longer column, or remove this node.`
			];
		}
		// The z rule uses the population SD, which bounds every |z| at (n - 1)/sqrt(n)
		// (Shiffler 1988, The American Statistician 42:79-80). At or below the threshold the
		// rule cannot flag anything, however extreme a value is (review STAT-22).
		if (Object.hasOwn(ROBUST_SCALES, args?.method ?? '')) {
			const { validData } = outlierValidData(x);
			const scale = ROBUST_SCALES[args.method].fn(validData);
			if (scale === 0) return [robustZeroScaleWarning(validData, args.method)];
		}
		if (args?.method === 'zscore') {
			const threshold = Number(args.zThreshold ?? 3);
			const bound = (validCount - 1) / Math.sqrt(validCount);
			if (Number.isFinite(threshold) && bound <= threshold) {
				return [
					`With ${validCount} points no value can have |z| above ${bound.toFixed(2)} ` +
						`((n - 1)/sqrt(n)), so a z threshold of ${threshold} can never flag anything. ` +
						`Lower the threshold below ${bound.toFixed(2)}, use the IQR rule, or use more data.`
				];
			}
		}
		return [];
	}

	/**
	 * Why a median-based rule removed nothing: its scale is 0. For the MAD and Sn that
	 * happens exactly when more than half the values are identical (a mostly-zero activity
	 * record, say); Qn is 0 when at least C(h, 2) of the pairs are tied, h = floor(n/2) + 1.
	 * @param {number[]} validData
	 * @param {'mad'|'sn'|'qn'} method
	 */
	function robustZeroScaleWarning(validData, method) {
		const n = validData.length;
		// The most common value: the longest run of equal values in sorted order.
		const sorted = Float64Array.from(validData).sort();
		let mode = sorted[0];
		let modeCount = 0;
		for (let i = 0, j = 0; i < n; i = j) {
			while (j < n && sorted[j] === sorted[i]) j++;
			if (j - i > modeCount) {
				mode = sorted[i];
				modeCount = j - i;
			}
		}
		const name = method === 'mad' ? 'the MAD' : method === 'sn' ? 'Sn' : 'Qn';
		const undefinedNote =
			'Every distance from the median is then undefined, so nothing was removed.';
		if (2 * modeCount > n) {
			return (
				`${modeCount} of the ${n} values equal ${mode}, more than half, so ${name} is 0. ` +
				`${undefinedNote} If that value is a fill (zeros for no recording, say), mark it ` +
				`missing first; otherwise use the IQR rule.`
			);
		}
		return (
			`So many pairs of values are tied that ${name} is 0. ${undefinedNote} ` +
			`Use the MAD or Sn rule, or the IQR rule.`
		);
	}

	export const definition = {
		displayName: 'Remove Outliers',
		func: outlierremoval,
		defaults: outlierremoval_defaults,
		// Free-process warnings channel: derived at render time by the node
		// components (processWarnings.js), never stored, so it cannot go stale.
		getWarnings: (p) => {
			const inData = dataEnteringProcess(p);
			if (!inData) return [];
			return outlierRemovalWarnings(inData, p.args);
		},
		nodeSpec: {
			id: 'process.outlierremoval',
			// disallowTypes: a time column is refused: fences on epoch milliseconds would drop
			// the first or last samples, not outliers (core/processInputRules.js). sameType:
			// true: the fences are computed and compared in the inputs' units.
			inputs: [
				{
					name: 'input',
					kind: 'column',
					cardinality: 'one',
					disallowTypes: ['time'],
					sameType: true
				}
			],
			outputs: [{ name: 'output', kind: 'column', cardinality: 'one' }]
		}
	};
</script>

<script>
	import ProcessShell from '$lib/core/ProcessShell.svelte';
	import { core } from '$lib/core/core.svelte.js';
	import { getUNIXDate } from '$lib/utils/time/TimeUtils.js';
	import { binCentresFromStarts } from '$lib/core/binColumn.js';

	let { p = $bindable() } = $props();

	const detection = $derived.by(() => {
		const col = p.parentCol;
		let data;
		if (!col) {
			// Free dataflow node: the data entering this process is its input
			// column's data (the node reads that column directly).
			const inData = p.inputCol?.getData();
			if (!inData) return null;
			data = [...inData];
		} else {
			if (!col.processes) return null;
			const processIndex = col.processes.findIndex((proc) => proc.id === p.id);
			if (processIndex < 0) return null;

			// Reconstruct the data as it enters this process (legacy inline path)
			if (col.isReferencial()) {
				const refData = col.refColumn?.getData();
				if (!refData) return null;
				data = [...refData];
			} else {
				const rawData = core.rawData.get(col.data);
				if (!rawData) return null;

				if (col.compression === 'awd') {
					data = new Array(rawData.length);
					for (let i = 0; i < rawData.length; i++) {
						data[i] = rawData.start + i * rawData.step;
					}
				} else {
					data = [...rawData];
				}

				if (col.type === 'time' && col.compression !== 'awd') {
					try {
						data = data.map((x) => Number(getUNIXDate(x, col.timeFormat)));
					} catch {
						/* ignore */
					}
				}

				if (col.type === 'bin') {
					data = binCentresFromStarts(data, col);
				}
			}

			// Apply all processes before this one
			for (let i = 0; i < processIndex; i++) {
				data = col.processes[i].doProcess(data);
			}
		}

		// The same valid-value rule and the same detectOutliers() as outlierremoval(), so the
		// list is exactly what was removed.
		const { validData } = outlierValidData(data);
		if (validData.length < 4) return null;
		try {
			const res = detectOutliers(validData, p.args);
			return {
				summary: outlierRuleSummary(res),
				values: validData.filter((_, i) => res.mask[i])
			};
		} catch {
			return null;
		}
	});
	const removedValues = $derived(detection?.values ?? []);
</script>

<ProcessShell {p}>
	<ControlInput label="Method">
		<AttributeSelect
			bind:value={p.args.method}
			options={outlierRemovalMethodOptions}
			optionsDisplay={outlierRemovalMethodDisplay}
		/>
	</ControlInput>
	{#if p.args.method === 'iqr'}
		<ControlInput label="IQR multiplier">
			<NumberWithUnits bind:value={p.args.iqrMultiplier} step="0.1" min={0.1} max={5} />
		</ControlInput>
	{:else if p.args.method === 'zscore'}
		<ControlInput label="Z-score threshold">
			<NumberWithUnits bind:value={p.args.zThreshold} step="0.1" min={1} max={10} />
		</ControlInput>
	{:else if p.args.method === 'mad' || p.args.method === 'sn' || p.args.method === 'qn'}
		<ControlInput label="Threshold (k)">
			<NumberWithUnits bind:value={p.args.robustThreshold} step="0.1" min={1} max={10} />
		</ControlInput>
	{/if}
	{#if detection}
		<p class="info-text">{detection.summary}</p>
	{/if}
	{#if removedValues.length > 0}
		<div>
			<p>Removed values</p>
			<div class="removed-values-list">
				{#each removedValues as value, i (i)}
					<div class="removed-value-row">
						<span class="removed-value-number">{i + 1}:</span>
						<span class="removed-value">{parseFloat(value.toFixed(2))}</span>
					</div>
				{/each}
			</div>
		</div>
	{/if}
</ProcessShell>

<style>
	.info-text {
		font-size: var(--font-sm);
		color: var(--text-secondary, var(--color-text-muted));
		font-style: italic;
		margin: var(--space-2) 0 0;
		word-break: break-word;
	}

	.removed-values-list {
		display: flex;
		flex-direction: column;
		gap: 2px;
		max-height: 150px;
		overflow-y: auto;
		border: 1px solid #e1e9f6;
		border-radius: var(--radius-sm);
		padding: 4px;
	}

	.removed-value-row {
		display: flex;
		align-items: center;
		gap: 4px;
		font-size: var(--font-xs);
	}

	.removed-value-number {
		color: var(--color-lightness-35);
		min-width: 24px;
		flex-shrink: 0;
	}

	.removed-value {
		width: 70px;
		font-size: var(--font-xs);
		padding: 1px 4px;
	}
</style>
