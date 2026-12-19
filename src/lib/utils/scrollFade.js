// @ts-nocheck
// Scroll-edge fade attachment. Use as `{@attach scrollFade()}` on a scroll box.
//
// A capped scroll box cuts whatever sits on its edge in half, and with overlay
// scrollbars (macOS, most touch devices) nothing else says there is more to
// see. This sets `data-more-above` / `-below` / `-left` / `-right` on the box
// while content is hidden past that edge, so CSS can fade the edge out (see
// .process-editor-panel in WorkflowEditor, and .scroll-fade-x in app.css for
// wide result tables). The cut then reads as "more this way" rather than as
// clipped text.
//
// Re-evaluates on scroll, when the box resizes, and when its content changes
// size (a section expanding, a select switching to options with more fields). Except
// on scroll, the measuring is batched with the page's other layout reads (layoutReads.js).

import { countOp } from '$lib/core/opCounts.js';
import { readLayoutSoon, cancelLayoutRead } from './layoutReads.js';

/** Which edges of `el` have content hidden past them. */
export function scrollEdges(el) {
	countOp('layoutReads');
	const maxY = el.scrollHeight - el.clientHeight;
	const maxX = el.scrollWidth - el.clientWidth;
	// 1px slack: fractional layouts leave the scroll offset a hair short of max.
	return {
		above: el.scrollTop > 1,
		below: maxY - el.scrollTop > 1,
		left: el.scrollLeft > 1,
		right: maxX - el.scrollLeft > 1
	};
}

const FLAGS = {
	above: 'data-more-above',
	below: 'data-more-below',
	left: 'data-more-left',
	right: 'data-more-right'
};

function setFlag(el, name, on) {
	if (on) el.setAttribute(name, '');
	else el.removeAttribute(name);
}

/**
 * @param {{ label?: string }} [opts] label: the box's name. While its content overflows (it
 *   scrolls), the box is a keyboard tab stop, so someone without a mouse or trackpad can scroll
 *   it with the arrow keys (WCAG 2.1.1; axe scrollable-region-focusable), and with a label it is
 *   a named region ("Results table") rather than an unnamed stop. A box that fits is left alone,
 *   so it adds no tab stop.
 */
export function scrollFade({ label } = {}) {
	return (el) => {
		// Marks the box as fade-managed (the e2e bookkeeping oracle finds the boxes by it).
		el.setAttribute('data-scroll-fade', '');
		const ownTabindex = el.hasAttribute('tabindex');
		let focusable = false;
		const setFocusable = (on) => {
			if (on === focusable || ownTabindex) return;
			focusable = on;
			if (on) {
				el.setAttribute('tabindex', '0');
				if (label) {
					el.setAttribute('role', 'region');
					el.setAttribute('aria-label', label);
				}
			} else {
				el.removeAttribute('tabindex');
				if (label) {
					el.removeAttribute('role');
					el.removeAttribute('aria-label');
				}
			}
		};
		// Measure, then apply what was measured (reads before writes, see layoutReads.js).
		const measure = () => {
			if (!el.isConnected) return;
			const edges = scrollEdges(el);
			const overflows =
				el.scrollWidth - el.clientWidth > 1 || el.scrollHeight - el.clientHeight > 1;
			return () => {
				for (const edge in FLAGS) setFlag(el, FLAGS[edge], edges[edge]);
				setFocusable(overflows);
			};
		};
		// At once while the user scrolls (the layout is current then). Everything else (the
		// first look, a resize, content changing) queues one read for the next batched pass,
		// so a load mounting hundreds of boxes lays the page out once, not once per box per
		// change (P13).
		const update = () => measure()?.();
		const updateSoon = () => readLayoutSoon(el, measure);
		updateSoon();
		el.addEventListener('scroll', update, { passive: true });

		let ro = null;
		if (typeof ResizeObserver !== 'undefined') {
			ro = new ResizeObserver(updateSoon);
			ro.observe(el);
			for (const child of el.children) ro.observe(child);
		}
		// Children come and go (e.g. {#if} blocks inside the editor), so keep the
		// observed set current.
		let mo = null;
		if (typeof MutationObserver !== 'undefined') {
			mo = new MutationObserver(() => {
				if (ro) for (const child of el.children) ro.observe(child);
				updateSoon();
			});
			mo.observe(el, { childList: true, subtree: true });
		}

		return () => {
			cancelLayoutRead(el);
			el.removeAttribute('data-scroll-fade');
			el.removeEventListener('scroll', update);
			ro?.disconnect();
			mo?.disconnect();
		};
	};
}
