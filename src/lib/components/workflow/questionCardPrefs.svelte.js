// @ts-nocheck
// Whether the "What do you want to know?" card (QuestionCard.svelte) was closed in this
// browser. Closed once, it stays closed for every session in this browser; the Help menu can
// bring it back. Kept in localStorage, like the help coach mark's flags (utils/firstRun.js).

export const QUESTION_CARD_KEY = 'ancir.questionCard.dismissed';

function readDismissed() {
	try {
		return globalThis.localStorage?.getItem(QUESTION_CARD_KEY) === '1';
	} catch {
		return false; // storage blocked (private mode, a sandboxed frame): show the card
	}
}

export const questionCard = $state({ dismissed: readDismissed() });

/** Close the card for good in this browser. */
export function dismissQuestionCard() {
	questionCard.dismissed = true;
	try {
		globalThis.localStorage?.setItem(QUESTION_CARD_KEY, '1');
	} catch {
		/* storage blocked: closed for this page load only */
	}
}

/** Show the card again (Help menu). */
export function restoreQuestionCard() {
	questionCard.dismissed = false;
	try {
		globalThis.localStorage?.removeItem(QUESTION_CARD_KEY);
	} catch {
		/* storage blocked */
	}
}
