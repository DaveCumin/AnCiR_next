// @ts-nocheck
// The settings a NEW analysis takes from the columns wired into it, resolved at creation.
//
// A new node carries "following" flags (`fixedPeriodAuto`, `phaseReferenceAuto`,
// `periodRangeAuto`, `pgBinSizeAuto`, `unitAuto`, `dataFormatAuto`; see core/tpDefaults.js
// FOLLOWING_FLAG_OF) from its definition's `newNodeArgs`. On the canvas each flag's hook
// writes the setting once the node is mounted and its x is known. A node that is MADE wired
// (the MCP engine, an auto-wired palette add, a "What do you want to know?" chain) resolves them
// here instead, before it is created: otherwise it starts computing on the defaults and then
// again on the resolved settings, and two mounted copies of the node (canvas and compute host)
// can leave the first result standing. The hooks then find nothing to change.
//
// One recipe for every creator (mcp/src/engine/session.js fillOmittedArgs uses it too).
import { applyAutoPeriodRange } from './periodRangeAuto.svelte.js';
import { applyAutoBinSize } from './binSizeAuto.svelte.js';
import { applyAutoUnit } from './unitAuto.svelte.js';
import { applyAutoDataFormat } from './dataFormatAuto.svelte.js';
import { applyAutoPhaseReference } from './phaseReferenceAuto.svelte.js';
import { applyAutoFixedPeriod } from './fixedPeriodAuto.svelte.js';

/**
 * Resolve the following settings of new-node `args` from its wired columns, in place.
 * Settings without a following flag (a creator set them) are left alone by each applier.
 * @param {object} args  the new node's args (defaults, newNodeArgs and its column inputs)
 * @param {(id: number) => object|null|undefined} getColumn
 * @returns {object} args
 */
export function applyFollowingArgs(args, getColumn) {
	const col = (id) => (Number.isInteger(id) && id >= 0 ? (getColumn(id) ?? null) : null);
	const xCol = col(args.xIN);
	if (xCol) {
		applyAutoPeriodRange(args, xCol);
		applyAutoBinSize(args, xCol);
		applyAutoPhaseReference(args, xCol);
		applyAutoFixedPeriod(args, xCol);
	}
	if (args.unitAuto) {
		const yCols = (Array.isArray(args.yIN) ? args.yIN : [args.yIN]).map(col).filter(Boolean);
		applyAutoUnit(args, yCols, !!col(args.timeIN));
	}
	// Categorical tests: the layout their two columns most likely have (dataFormatAuto.svelte.js).
	if (args.dataFormatAuto) applyAutoDataFormat(args, col(args.xIN), col(args.yIN));
	return args;
}
