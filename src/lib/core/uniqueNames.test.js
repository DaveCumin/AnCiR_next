// @ts-nocheck
// Direct tests of uniqueNames, the rule that tells a node's same-named inputs apart (exemplar
// study 56). The duplicate-name guards exercise it through the nodes; these pin the rule.
import { describe, it, expect } from 'vitest';
import { uniqueNames } from './uniqueNames.js';

describe('uniqueNames', () => {
	it('returns distinct names unchanged, as a new array', () => {
		const names = ['a', 'b', 'c'];
		const out = uniqueNames(names);
		expect(out).toEqual(['a', 'b', 'c']);
		expect(out).not.toBe(names);
	});

	it('keeps the first and numbers later repeats from 2 in input order', () => {
		expect(uniqueNames(['a', 'a', 'b', 'a'])).toEqual(['a', 'a (2)', 'b', 'a (3)']);
	});

	it("never collides with another input's own name", () => {
		expect(uniqueNames(['a', 'a', 'a (2)'])).toEqual(['a', 'a (3)', 'a (2)']);
		expect(uniqueNames(['a (2)', 'a', 'a'])).toEqual(['a (2)', 'a', 'a (3)']);
	});

	it('gives every output a different name', () => {
		const names = ['x', 'x', 'x (2)', 'x (3)', 'x', 'y', 'y', 'x (2)'];
		const out = uniqueNames(names);
		expect(new Set(out).size).toBe(names.length);
	});

	it('does not mutate its input and handles an empty list', () => {
		const names = ['a', 'a'];
		uniqueNames(names);
		expect(names).toEqual(['a', 'a']);
		expect(uniqueNames([])).toEqual([]);
	});

	it('treats an empty name like any other name', () => {
		expect(uniqueNames(['', ''])).toEqual(['', ' (2)']);
	});
});
