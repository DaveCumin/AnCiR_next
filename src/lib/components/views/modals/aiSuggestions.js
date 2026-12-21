// The example prompts offered as chips in the AI dialog (AiPrompt.svelte).
//
// A newcomer thinks in questions about their recording, not in the names of analyses, and
// every "Start a new one" chip used to begin "Simulate...", which told them nothing about
// what the assistant can answer (UX review 2026-12-18, U41). So each list leads with
// questions. A new session has no data, so its questions say what record to make up first;
// the "Add to this session" ones are about the data that is open.

/** "Start a new one": the session is built from nothing, so each prompt names its data. */
export const CREATE_SUGGESTIONS = [
	'Is there a daily rhythm? Simulate a week of hourly temperature readings and test them for a 24 h cycle.',
	'What time of day does it peak? Simulate 4 days of a 24 h rhythm with noise, fit a cosinor, and plot the data with the fit.',
	'How long is one cycle? Simulate 7 days of activity and show a Lomb-Scargle periodogram to find the period.',
	'Simulate a rhythm and show its actogram.',
	'Simulate two days of data, bin it into 1 h bins, and plot the binned profile.'
];

/** "Add to this session": about the data already open. */
export const EDIT_SUGGESTIONS = [
	'Is there a daily rhythm in my data?',
	'What time of day does my data peak?',
	'Add a Lomb-Scargle periodogram of my data.',
	'Fit a cosinor and plot the fit over the data.',
	'Show an actogram of my data.',
	'Bin my data into 1 h bins and plot the profile.'
];

/** Whether a suggestion is phrased as a question (it has a question mark). */
export const isQuestion = (text) => /\?/.test(String(text ?? ''));
