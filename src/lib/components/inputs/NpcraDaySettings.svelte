<script>
	// @ts-nocheck
	/**
	 * The day start and valid-day rule of the nonparametric rest-activity nodes (Nonparametric
	 * RA, Circadian Function Index, Moving Analysis's rolling NPCRA). What each setting means is
	 * in src/lib/utils/npcraDays.js (DAY START) and src/lib/utils/npcra.js (DAYS, VALID DAYS).
	 *
	 * Props (bindable): dayStart ('first' | 'midnight' | 'noon' | 'clock'), dayStartTime
	 * ("hh:mm"), minValidHours, minValidDays (0 = off). xIsTime words the options: on a number
	 * x, which has no clock, they name values of x. On Nonparametric RA and CFI minValidDays is a
	 * recommendation threshold ("Warn below this many valid days": fewer kept days warn, the
	 * results are computed, only fewer than 2 are blank); with `rolling` (Moving Analysis) it is
	 * the per-window minimum ("Blank windows below this many valid days").
	 */
	import ControlInput from '$lib/components/inputs/ControlInput.svelte';
	import NumberWithUnits from '$lib/components/inputs/NumberWithUnits.svelte';
	import { dayStartOptions, DAY_START_CLOCK, DAY_START_FIRST } from '$lib/utils/npcraDays.js';

	let {
		dayStart = $bindable(),
		dayStartTime = $bindable(),
		minValidHours = $bindable(),
		minValidDays = $bindable(),
		xIsTime = false,
		rolling = false,
		// false: only the day start (Mark Non-wear's per-day table has no valid-day rule).
		validDayRule = true
	} = $props();

	let options = $derived(dayStartOptions(xIsTime));
</script>

<div class="control-input-horizontal">
	<ControlInput label="Day starts at">
		<select
			value={dayStart ?? DAY_START_FIRST}
			onchange={(e) => (dayStart = e.currentTarget.value)}
			title={!xIsTime
				? 'x has no clock time, so a day starts at the first sample or at a value of x'
				: validDayRule
					? 'Where each day starts: it sets the whole days, the valid-day rule and the days table'
					: 'Where each day of the per-day table starts (days are 24 h, as in Nonparametric RA)'}
		>
			{#each options as opt (opt.value)}
				<option value={opt.value}>{opt.label}</option>
			{/each}
		</select>
	</ControlInput>
	{#if dayStart === DAY_START_CLOCK}
		<ControlInput label={xIsTime ? 'Start time' : 'Start x (h:mm)'}>
			<input
				type="time"
				value={dayStartTime ?? '00:00'}
				onchange={(e) => {
					if (e.currentTarget.value) dayStartTime = e.currentTarget.value;
				}}
			/>
		</ControlInput>
	{/if}
</div>
{#if validDayRule}
	<!-- One field per row: side by side, the longer label wrapped and the inputs did not line up. -->
	<div class="control-input-horizontal">
		<ControlInput label="Min valid hours per day">
			<NumberWithUnits bind:value={minValidHours} min="0" max="24" step="1" />
		</ControlInput>
	</div>
	<div class="control-input-horizontal">
		<ControlInput
			label={rolling
				? 'Blank windows below this many valid days'
				: 'Warn below this many valid days'}
		>
			<NumberWithUnits bind:value={minValidDays} min="0" step="1" />
		</ControlInput>
	</div>
	<p class="day-hint">
		{#if rolling}
			0 turns a rule off. A day below the hours is left out of every statistic; a window with fewer
			valid days than the minimum is left blank.
		{:else}
			0 turns a rule off. A day below the hours is left out of every statistic. Fewer valid days
			than the warning level (7 recommended, Tonon et al. 2026) still give results, with a warning;
			fewer than 2 leave them blank.
		{/if}
	</p>
{/if}

<style>
	.day-hint {
		font-size: var(--font-xs);
		color: var(--color-text-muted);
		line-height: 1.35;
		margin: 0 0 var(--space-2);
	}
	input[type='time'] {
		min-width: 0;
		max-width: 100%;
	}
</style>
