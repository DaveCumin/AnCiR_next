// When a column in the Data panel shows its "Label" field (the group or replicate label that
// lets analyses pool traces sharing it).
//
// Every column used to carry the field, empty, with the placeholder "group / replicate": a
// row of clutter for a feature most sessions never use (UX review 2026-12-18, U41). Now the
// field is behind an "Add group label" button, which sits with the column's details (the
// row opened by its caret), and the field shows by itself only where it holds something: a
// column that has a label always shows it, so no label is ever hidden.

/** Whether a column has a group label (anything but nothing or blank). */
export function hasGroupLabel(groupLabel) {
	return typeof groupLabel === 'string' ? groupLabel.trim() !== '' : groupLabel != null;
}

/**
 * Whether the Label field is shown: the column has a label, or the user asked for the field
 * (`opened`, which stays on while they type, clear and retype).
 * @param {string|null|undefined} groupLabel
 * @param {boolean} opened
 */
export function showGroupLabelField(groupLabel, opened) {
	return !!opened || hasGroupLabel(groupLabel);
}

/**
 * What a column's row carries for its group label: the 'field' (it has a label, or the user
 * asked for one), the "Add group label" 'button' (no label, and the row is expanded to its
 * details), or 'none' (no label, row collapsed: nothing to clutter the list).
 * @param {string|null|undefined} groupLabel
 * @param {{ opened?: boolean, expanded?: boolean }} [state]
 * @returns {'field'|'button'|'none'}
 */
export function groupLabelAffordance(groupLabel, { opened = false, expanded = false } = {}) {
	if (showGroupLabelField(groupLabel, opened)) return 'field';
	return expanded ? 'button' : 'none';
}
