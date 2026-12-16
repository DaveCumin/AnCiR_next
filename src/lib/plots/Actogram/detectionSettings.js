// The onset-rule and tau-CI settings a marker block and a marker rule share (pure, no Svelte
// state), so PhaseMarker.svelte and markerRules.svelte.js both use them without the
// markerRules <-> PhaseMarker import cycle. The detection itself is onsetUnwrap.js
// detectMarkers; the interval is lineFit.js.
import { DETECTION_DEFAULTS, DETECTION_METHODS, THRESHOLD_MODES } from './onsetUnwrap.js';

// Settings written into a rule's (and an own block's) JSON only when they differ from these
// defaults, so a session that does not use the onset-rule choice or the tau CI fan saves
// byte-identically to the versions before they existed.
export const OPTIONAL_DETECTION_DEFAULTS = Object.freeze({
	detection: DETECTION_DEFAULTS.detection,
	thresholdMode: DETECTION_DEFAULTS.thresholdMode,
	thresholdValue: DETECTION_DEFAULTS.thresholdValue,
	minActiveBins: DETECTION_DEFAULTS.minActiveBins,
	windowBins: DETECTION_DEFAULTS.windowBins,
	showTauCI: false
});

/** A saved detection setting, guarded: unknown or malformed values fall back to the default. */
export function detectionSetting(key, v) {
	const d = OPTIONAL_DETECTION_DEFAULTS[key];
	switch (key) {
		case 'detection':
			return DETECTION_METHODS.includes(v) ? v : d;
		case 'thresholdMode':
			return THRESHOLD_MODES.includes(v) ? v : d;
		case 'thresholdValue':
			return Number.isFinite(v) ? v : d;
		case 'minActiveBins':
		case 'windowBins':
			return Number.isFinite(v) && v >= 1 ? Math.round(v) : d;
		case 'showTauCI':
			return v === true;
		default:
			return v;
	}
}

/** The optional settings of `src` that differ from their defaults (for toJSON). */
export function nonDefaultDetection(src) {
	const out = {};
	for (const [k, d] of Object.entries(OPTIONAL_DETECTION_DEFAULTS)) {
		if (src[k] !== d) out[k] = src[k];
	}
	return out;
}
