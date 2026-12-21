// The AI dialog's example prompts lead with questions (UX review 2026-12-18, U41): every
// "Start a new one" chip used to begin "Simulate...".
import { describe, it, expect } from 'vitest';
import { CREATE_SUGGESTIONS, EDIT_SUGGESTIONS, isQuestion } from './aiSuggestions.js';

describe('AI prompt suggestions', () => {
	it('each list leads with questions', () => {
		for (const list of [CREATE_SUGGESTIONS, EDIT_SUGGESTIONS]) {
			expect(isQuestion(list[0])).toBe(true);
			expect(isQuestion(list[1])).toBe(true);
			expect(list.filter(isQuestion).length).toBeGreaterThanOrEqual(2);
		}
	});
	it('"Start a new one" no longer reads as a list of things to simulate', () => {
		const simulateFirst = CREATE_SUGGESTIONS.filter((s) => /^simulate/i.test(s));
		expect(simulateFirst.length).toBeLessThan(CREATE_SUGGESTIONS.length / 2 + 1);
		expect(/^simulate/i.test(CREATE_SUGGESTIONS[0])).toBe(false);
		// A new session has no data: every prompt still says what record to build.
		for (const s of CREATE_SUGGESTIONS) expect(s).toMatch(/simulate/i);
	});
	it('"Add to this session" asks about the data that is open', () => {
		expect(EDIT_SUGGESTIONS).toContain('Is there a daily rhythm in my data?');
		for (const s of EDIT_SUGGESTIONS) expect(s).toMatch(/my data|the data/);
	});
	it('no chip is repeated, and none uses an em dash', () => {
		const all = [...CREATE_SUGGESTIONS, ...EDIT_SUGGESTIONS];
		expect(new Set(all).size).toBe(all.length);
		for (const s of all) expect(s).not.toMatch(/—/);
	});
});
