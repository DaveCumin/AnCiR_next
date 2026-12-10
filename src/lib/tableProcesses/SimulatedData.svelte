<script module>
	import { tooltip } from '$lib/utils/tooltip.js';
	import dayjs from '$lib/utils/time/dayjsSetup.js';
	import { writeOutputColumn } from '$lib/tableProcesses/outputColumns.js';
	import {
		simulateSignal,
		ALPHA_FRACTION_MIN,
		ALPHA_FRACTION_MAX,
		WAVEFORMS,
		NOISE_TYPES,
		waveformOf,
		noiseComponentsOf,
		defaultNoiseComponent
	} from '$lib/utils/simulateSignal.js';

	import { core } from '$lib/core/core.svelte';

	const displayName = 'Simulate Data';

	// What a new section starts as: the square wave with multiplied uniform noise that the
	// node has always opened with.
	export function newSection(duration_hours) {
		return {
			duration_hours,
			waveform: 'square',
			rhythmPeriod_hours: 24,
			rhythmPhase_hours: 0,
			rhythmAmplitude: 100,
			alphaFraction: 0.5,
			noise: [{ type: 'uniform', mode: 'multiply', amplitude: 1 }]
		};
	}

	const defaults = new Map([
		['startTime', { val: dayjs.utc().valueOf() }],
		// Seed for the reproducible noise PRNG. Random default so a fresh node still
		// looks stochastic; exposed + persisted so a simulation can be reproduced.
		['seed', { val: Math.floor(Math.random() * 100000) }],
		[
			'sections',
			{
				val: [newSection(4 * 24)]
			}
		],
		['samplingPeriod_hours', { val: 0.25 }],

		['out', { time: { val: -1 }, values: { val: -1 } }],
		['valid', { val: false }]
	]);

	export function simulateddata(argsIN) {
		const timeOUT = argsIN.out.time;
		const valuesOUT = argsIN.out.values;

		// The generator itself (waveforms, noise classes, seeded stream) is the pure
		// simulateSignal.js, shared with the MCP emitter.
		const { time: simulatedTime, values: simulatedValues } = simulateSignal(argsIN, {
			nowMs: () => dayjs.utc().valueOf()
		});

		if (timeOUT == -1 || valuesOUT == -1) {
			//this is just for preview, when no column is made
		} else {
			// One hash across both outputs so a consumer reading time and values sees
			// a single coherent change rather than two.
			const processHash = crypto.randomUUID();
			writeOutputColumn(timeOUT, simulatedTime, {
				type: 'time',
				timeFormat: 'YYYY-MM-DD[T]HH:mm:ss.SSS[Z]',
				processHash
			});
			writeOutputColumn(valuesOUT, simulatedValues, { processHash });
		}

		return [simulatedTime, simulatedValues, simulatedValues.length > 0];
	}

	export const definition = {
		displayName,
		defaults,
		func: simulateddata,
		columnIdFields: {},
		nodeSpec: {
			id: 'tableprocess.simulateddata',
			inputs: [],
			outputs: [
				{ name: 'time', kind: 'column', cardinality: 'one' },
				{ name: 'values', kind: 'column', cardinality: 'one' }
			]
		}
	};
</script>

<script>
	// @ts-nocheck
	import ColumnComponent from '$lib/core/Column.svelte';
	import Table from '$lib/components/plotbits/Table.svelte';

	import { getColumnById } from '$lib/core/Column.svelte';
	import { formatTimeFromISO } from '$lib/utils/time/TimeUtils.js';
	import NumberWithUnits from '$lib/components/inputs/NumberWithUnits.svelte';
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import Icon from '$lib/icons/Icon.svelte';

	import { onMount } from 'svelte';
	import DateTimeHrs from '$lib/components/inputs/DateTimeHrs.svelte';

	let { p = $bindable() } = $props();

	let simulatedTime = $state();
	let simulatedValues = $state();
	let previewStart = $state(1);

	function doSimulated() {
		previewStart = 1;
		try {
			[simulatedTime, simulatedValues, p.args.valid] = simulateddata(p.args);
		} catch (e) {
			// Never let a bad node throw out of a reactive effect and freeze the load.
			console.error('SimulatedData failed to compute:', e);
			simulatedTime = [];
			simulatedValues = [];
			p.args.valid = false;
		}
	}

	function addSection() {
		p.args.sections = [...p.args.sections, newSection(7 * 24)];
		doSimulated();
	}

	function removeSection(index) {
		p.args.sections = p.args.sections.filter((_, i) => i !== index);
		doSimulated();
	}

	function addNoise(section) {
		section.noise = [...section.noise, defaultNoiseComponent('gaussian')];
		doSimulated();
	}

	function removeNoise(section, index) {
		section.noise = section.noise.filter((_, i) => i !== index);
		doSimulated();
	}

	// Changing the class swaps in that class's own parameters at their defaults.
	function setNoiseType(section, index, type) {
		section.noise = section.noise.map((c, i) => (i === index ? defaultNoiseComponent(type) : c));
		doSimulated();
	}

	const noiseSpec = (type) => NOISE_TYPES.find((t) => t.id === type);
	const HOUR_UNITS = { default: 'h', days: 24, h: 1, min: 1 / 60, s: 1 / (60 * 60) };

	onMount(() => {
		// Backfill the noise seed for old saved sessions (pre-seed nodes). A node
		// with baked output data keeps it (see below) so this only affects the
		// displayed value + any future regeneration.
		if (p.args.seed === undefined) p.args.seed = 12345;
		// Sessions saved before the waveform selector and the noise list: the square wave, and
		// the old noise switch / mode / amplitude as one uniform component (or none). The
		// generator reads the old fields the same way, so the series is unchanged.
		for (const section of p.args.sections) {
			if (section.waveform === undefined) section.waveform = waveformOf(section);
			if (!Array.isArray(section.noise)) {
				section.noise = noiseComponentsOf(section).map((c) => ({ ...c }));
				delete section.noiseEnabled;
				delete section.noiseMode;
				delete section.noiseAmplitude;
			}
			if (section.alphaFraction === undefined) section.alphaFraction = 0.5;
		}

		//If data already exists (e.g. imported from JSON), use it instead of regenerating
		const timeKey = p.args.out.time;
		const valKey = p.args.out.values;
		if (
			timeKey >= 0 &&
			valKey >= 0 &&
			core.rawData.has(timeKey) &&
			core.rawData.get(timeKey).length > 0
		) {
			simulatedTime = core.rawData.get(timeKey);
			simulatedValues = core.rawData.get(valKey);
			p.args.valid = simulatedValues.length > 0;
		} else {
			doSimulated();
		}
	});
</script>

<div class="section-row">
	<div class="tableProcess-label">
		<span>Simulation settings</span>
	</div>

	<ControlInput label="Start time" associate={false}>
		<DateTimeHrs bind:value={p.args.startTime} onChange={doSimulated} />
	</ControlInput>

	<ControlInput label="Sampling period">
		<div style="display:flex;">
			<NumberWithUnits
				bind:value={p.args.samplingPeriod_hours}
				min="0.00000000001"
				step="0.01"
				units={{
					default: 'h',
					days: 24,
					h: 1,
					min: 1 / 60,
					s: 1 / (60 * 60)
				}}
				onInput={doSimulated}
				selectedUnitStart="min"
			/>
		</div>
	</ControlInput>

	<ControlInput label="Noise seed">
		<NumberWithUnits bind:value={p.args.seed} min="0" step={1} onInput={doSimulated} />
	</ControlInput>
</div>

{#each p.args.sections as section, index (index)}
	<div
		class="section-row"
		style="border-left: 3px solid var(--color-lightness-80); padding-left: 10px; margin-bottom: 10px;"
	>
		<div style="display: flex; justify-content: space-between; align-items: center;">
			<strong>Section {index + 1}</strong>
			{#if p.args.sections.length > 1}
				<button
					type="button"
					{@attach tooltip('Remove this section')}
					class="icon"
					onclick={() => removeSection(index)}
				>
					<Icon name="trash" width={16} height={16} className="control-component-title-icon" />
				</button>
			{/if}
		</div>

		<ControlInput label="Duration">
			<div style="display:flex;">
				<NumberWithUnits
					bind:value={section.duration_hours}
					min="0.1"
					step="0.1"
					max={1000 * 24}
					units={{
						default: 'h',
						days: 24,
						h: 1,
						min: 1 / 60,
						s: 1 / (60 * 60)
					}}
					onInput={doSimulated}
					selectedUnitStart="days"
				/>
			</div>
		</ControlInput>

		<ControlInput label="Waveform">
			<select bind:value={section.waveform} onchange={doSimulated}>
				{#each WAVEFORMS as w (w.id)}
					<option value={w.id}>{w.label}</option>
				{/each}
			</select>
		</ControlInput>

		<ControlInput label="Rhythm period">
			<div style="display:flex;">
				<NumberWithUnits
					bind:value={section.rhythmPeriod_hours}
					min="0.1"
					step="0.1"
					max={50}
					units={{
						default: 'h',
						days: 24,
						h: 1,
						min: 1 / 60,
						s: 1 / (60 * 60)
					}}
					onInput={doSimulated}
				/>
			</div>
		</ControlInput>

		<ControlInput label="Rhythm phase shift">
			<div style="display:flex;">
				<NumberWithUnits
					bind:value={section.rhythmPhase_hours}
					min="-50"
					step="0.1"
					max={50}
					units={{
						default: 'h',
						days: 24,
						h: 1,
						min: 1 / 60,
						s: 1 / (60 * 60)
					}}
					onInput={doSimulated}
				/>
			</div>
		</ControlInput>

		{#if section.waveform !== 'sine'}
			<ControlInput label="Active fraction of the cycle">
				<div style="display:flex;">
					<NumberWithUnits
						bind:value={section.alphaFraction}
						min={ALPHA_FRACTION_MIN}
						max={ALPHA_FRACTION_MAX}
						step="0.05"
						onInput={doSimulated}
					/>
				</div>
			</ControlInput>
		{/if}

		<ControlInput
			label={section.waveform === 'sine' ? 'Peak value (trough is 1)' : 'Rhythm amplitude'}
		>
			<div style="display:flex;">
				<NumberWithUnits
					bind:value={section.rhythmAmplitude}
					min="10"
					max="1000"
					step="1"
					onInput={doSimulated}
				/>
			</div>
		</ControlInput>

		<div class="noise-heading">Noise and artefacts</div>
		{#if (section.noise ?? []).length === 0}
			<p class="noise-empty">None: the clean waveform.</p>
		{/if}
		{#each section.noise ?? [] as component, nIndex (nIndex)}
			{@const spec = noiseSpec(component.type)}
			<div class="noise-component">
				<div class="noise-row">
					<select
						value={component.type}
						aria-label="Noise class"
						{@attach tooltip(spec?.hint ?? '')}
						onchange={(e) => setNoiseType(section, nIndex, e.currentTarget.value)}
					>
						{#each NOISE_TYPES as t (t.id)}
							<option value={t.id}>{t.label}</option>
						{/each}
					</select>
					<button
						type="button"
						{@attach tooltip('Remove this noise')}
						class="icon"
						aria-label="Remove this noise"
						onclick={() => removeNoise(section, nIndex)}
					>
						<Icon name="trash" width={16} height={16} className="control-component-title-icon" />
					</button>
				</div>
				{#if spec?.modes}
					<ControlInput label="Combine">
						<select bind:value={component.mode} onchange={doSimulated}>
							<option value="add">Add</option>
							<option value="multiply">Multiply</option>
						</select>
					</ControlInput>
				{/if}
				{#each spec?.params ?? [] as param (param.key)}
					<ControlInput label={param.label}>
						<div style="display:flex;">
							{#if param.hours}
								<NumberWithUnits
									bind:value={component[param.key]}
									min={param.min}
									step={param.step}
									units={HOUR_UNITS}
									onInput={doSimulated}
								/>
							{:else}
								<NumberWithUnits
									bind:value={component[param.key]}
									min={param.min}
									step={param.step}
									onInput={doSimulated}
								/>
							{/if}
						</div>
					</ControlInput>
				{/each}
				{#if nIndex < section.noise.length - 1}
					<p class="noise-then">then</p>
				{/if}
			</div>
		{/each}
		<button type="button" class="btn-add" onclick={() => addNoise(section)}>+ Add noise</button>
	</div>
{/each}

<div class="section-row">
	<div class="tableProcess-label">
		<span>Data sections</span>
		<button type="button" {@attach tooltip('Add a data section')} class="icon" onclick={addSection}>
			<Icon name="add" width={16} height={16} className="control-component-title-icon" />
		</button>
	</div>
</div>

{#key simulatedValues}
	{#if p.args.valid && p.args.out.time != -1 && p.args.out.values != -1}
		{@const timeOut = getColumnById(p.args.out.time)}
		{@const yout = getColumnById(p.args.out.values)}
		<details open>
			<summary class="section-details-summary">Output</summary>
			<ColumnComponent col={timeOut} />
			<ColumnComponent col={yout} />
		</details>
	{:else if p.args.valid && simulatedTime}
		{@const totalRows = simulatedTime.length}
		<p>Preview:</p>
		<p>
			N = {totalRows} samples across {p.args.sections.length} section{p.args.sections.length > 1
				? 's'
				: ''}
		</p>
		<Table
			headers={['Time', 'Data']}
			data={[
				simulatedTime.slice(previewStart - 1, previewStart + 5).map((v) => ({
					isTime: true,
					raw: formatTimeFromISO(v),
					computed: ((new Date(v).getTime() - p.args.startTime) / 3600000).toFixed(2)
				})),
				simulatedValues
					.slice(previewStart - 1, previewStart + 5)
					.map((y) => (y == null ? '' : y.toFixed(2)))
			]}
		/>
		<p>
			Row <NumberWithUnits
				min={1}
				max={Math.max(1, totalRows - 5)}
				step={1}
				bind:value={previewStart}
			/> to {Math.min(previewStart + 5, totalRows)} of {totalRows}
		</p>
	{:else}
		<p>Need to have valid inputs to create columns.</p>
	{/if}
{/key}

<style>
	.noise-heading {
		font-size: var(--font-sm);
		font-weight: 600;
		margin-top: var(--space-2);
	}
	.noise-empty,
	.noise-then {
		font-size: var(--font-sm);
		color: var(--color-lightness-35);
		margin: var(--space-1) 0;
	}
	.noise-component {
		width: 100%;
		min-width: 0;
	}
	.noise-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.2rem;
		margin-bottom: var(--space-1);
	}
	.noise-row select {
		flex: 1 1 0;
		min-width: 0;
	}
</style>
