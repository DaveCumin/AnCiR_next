<script>
	// @ts-nocheck
	/**
	 * What the nonparametric rest-activity nodes did with the days, under their results: which
	 * days were kept and why the others were left out (per series, from computeNPCRA's `days`),
	 * buttons to open the days as a Table or download them, and the ready-to-paste methods
	 * sentence with a Copy button (utils/npcraDays.js npcraMethodLine).
	 *
	 * Props:
	 *  - series: [{ yId, name, days }] (days may be absent: Moving Analysis shows only the line)
	 *  - minValidHours: the node's rule, for the reasons
	 *  - methodLine: the sentence
	 *  - onViewDays / onDownloadDays: open or save the days table (absent = no buttons)
	 */
	import { daysSummary, dayCounts } from '$lib/utils/npcraDays.js';
	import { announce } from '$lib/utils/announce.js';
	import { scrollFade } from '$lib/utils/scrollFade.js';

	let { series = [], minValidHours = 0, methodLine = '', onViewDays, onDownloadDays } = $props();

	let withDays = $derived(series.filter((s) => s.days?.length));
	// One summary when every series kept the same days; else one per series.
	let summaries = $derived.by(() => {
		const all = withDays.map((s) => ({ name: s.name, text: daysSummary(s.days, minValidHours) }));
		if (all.length <= 1 || all.every((a) => a.text === all[0].text)) {
			return all.length ? [{ name: '', text: all[0].text }] : [];
		}
		return all;
	});
	let anyDropped = $derived(
		withDays.some((s) => {
			const c = dayCounts(s.days);
			return c.partial + c.hours > 0;
		})
	);

	let copied = $state(false);
	let timer;
	async function copy() {
		let ok = false;
		try {
			await navigator.clipboard.writeText(methodLine);
			ok = true;
		} catch {
			// No clipboard permission (an http page, an old browser): copy through a selection.
			const ta = document.createElement('textarea');
			ta.value = methodLine;
			ta.setAttribute('readonly', '');
			ta.style.position = 'fixed';
			ta.style.opacity = '0';
			document.body.appendChild(ta);
			ta.select();
			try {
				ok = document.execCommand('copy');
			} catch {
				ok = false;
			}
			ta.remove();
		}
		copied = ok;
		announce(ok ? 'Method text copied.' : 'Could not copy; select the text and copy it.');
		clearTimeout(timer);
		timer = setTimeout(() => (copied = false), 2000);
	}

	const fmtH = (v) => (Number.isFinite(v) ? String(+v.toFixed(1)) : '—');
</script>

{#if summaries.length}
	<div class="npcra-days">
		{#each summaries as s (s.name + s.text)}
			<p class="days-summary">{s.name ? `${s.name}: ` : ''}{s.text}</p>
		{/each}
		<details>
			<summary>Days table</summary>
			{#each withDays as s (s.yId)}
				{#if withDays.length > 1}<p class="days-series">{s.name}</p>{/if}
				<div class="days-scroll scroll-fade-x" {@attach scrollFade({ label: 'Days' })}>
					<table class="days-table">
						<thead>
							<tr><th>Day</th><th>Hours</th><th>Valid h</th><th>Kept</th></tr>
						</thead>
						<tbody>
							{#each s.days as d, i (i)}
								<tr class:dropped={d.status !== 'kept'}>
									<td>{i + 1}</td>
									<td>{fmtH(d.hours)}</td>
									<td>{fmtH(d.validHours)}</td>
									<td
										>{d.status === 'kept'
											? 'yes'
											: d.status === 'partial'
												? 'partial'
												: 'too few h'}</td
									>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			{/each}
		</details>
		{#if onViewDays || onDownloadDays}
			<div class="days-actions">
				{#if onViewDays}<button class="days-btn" onclick={onViewDays}>View days</button>{/if}
				{#if onDownloadDays}
					<button class="days-btn" onclick={onDownloadDays}>Download days</button>
				{/if}
			</div>
		{/if}
		{#if anyDropped}
			<p class="days-note">Left-out days count as missing, never imputed.</p>
		{/if}
	</div>
{/if}
{#if methodLine}
	<div class="method">
		<div class="method-head">
			<span class="method-label">Method text</span>
			<button class="days-btn" onclick={copy} aria-label="Copy the method text"
				>{copied ? 'Copied' : 'Copy'}</button
			>
		</div>
		<p class="method-line">{methodLine}</p>
	</div>
{/if}

<style>
	.npcra-days {
		margin-top: var(--space-2);
		font-size: var(--font-sm);
		min-width: 0;
	}
	.days-summary,
	.days-series,
	.days-note {
		margin: var(--space-1) 0 0;
		line-height: 1.35;
	}
	.days-note {
		font-size: var(--font-xs);
		color: var(--color-text-muted);
	}
	.days-series {
		font-weight: 600;
	}
	/* Flush with the summary line above (the panel's details have a side margin), with a
	   disclosure arrow (the panel's summaries hide the native marker). */
	details {
		margin: var(--space-1) 0 0;
	}
	summary {
		cursor: pointer;
		font-size: var(--font-xs);
		justify-content: flex-start;
		gap: var(--space-1);
	}
	summary::before {
		content: '▸';
	}
	details[open] > summary::before {
		content: '▾';
	}
	.days-scroll {
		overflow-x: auto;
		max-width: 100%;
	}
	.days-table {
		border-collapse: collapse;
		font-size: 0.75rem;
		width: 100%;
		margin-top: var(--space-1);
	}
	.days-table th,
	.days-table td {
		border: 1px solid var(--color-lightness-90);
		padding: 0.1rem 0.3rem;
		text-align: right;
		white-space: nowrap;
	}
	.days-table tr.dropped td {
		color: var(--color-text-muted);
	}
	.days-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.4rem;
		margin-top: var(--space-2);
	}
	.days-btn {
		font-size: var(--font-xs);
		padding: var(--space-1) var(--space-3);
		border: 1px solid var(--color-lightness-75);
		border-radius: var(--radius-xs);
		background: none;
		cursor: pointer;
		color: var(--color-lightness-35);
	}
	.days-btn:hover {
		background: var(--color-lightness-95);
		border-color: var(--color-lightness-55);
	}
	.method {
		margin-top: var(--space-3);
		padding: var(--space-2);
		border: 1px solid var(--color-lightness-90);
		border-radius: var(--radius-sm);
		min-width: 0;
	}
	.method-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
	}
	.method-label {
		font-size: var(--font-xs);
		font-weight: 600;
	}
	.method-line {
		margin: var(--space-1) 0 0;
		font-size: var(--font-xs);
		line-height: 1.4;
		overflow-wrap: anywhere;
		user-select: text;
	}
</style>
