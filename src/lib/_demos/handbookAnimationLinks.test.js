// The handbook animations have stable addresses that the book prints:
//
//   https://ancir.pages.dev/animations/<slug>.html   (the standalone page, canonical)
//   handbook.html#anim-<slug>                         (the animation in its chapter)
//
// The slugs come from handbook/src/standalone/registry.js. A printed book cannot be
// corrected, so a slug must never be renamed or removed, and every embedded animation
// must carry its anchor. This pins both, from the root suite because the handbook package
// has no test runner of its own (like handbookDeepLinks.test.js).
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, relative, basename } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const HB = join(here, '..', '..', '..', 'handbook');
const SRC = join(HB, 'src');
const { ANIMATIONS, NOT_ANIMATIONS, BOOK_CHAPTERS } = await import(
	pathToFileURL(join(SRC, 'standalone', 'registry.js')).href
);
const PUBLISHED = JSON.parse(
	readFileSync(join(SRC, 'standalone', 'published-slugs.json'), 'utf8')
).slugs;

function svelteFiles(dir, out = []) {
	for (const name of readdirSync(dir)) {
		if (name.includes('[conflicted]')) continue;
		const full = join(dir, name);
		if (statSync(full).isDirectory()) svelteFiles(full, out);
		else if (name.endsWith('.svelte')) out.push(full);
	}
	return out;
}

const ANIM_DIR = join(SRC, 'lib', 'animations');
const animComponents = new Set(
	readdirSync(ANIM_DIR)
		.filter((f) => f.endsWith('.svelte'))
		.map((f) => basename(f, '.svelte'))
);

/** Every place a handbook page mounts an animation component, with its wrapper and props. */
const embeds = svelteFiles(SRC)
	.filter((f) => !f.startsWith(ANIM_DIR))
	.flatMap((file) => {
		const text = readFileSync(file, 'utf8');
		return [...text.matchAll(/<([A-Z]\w*)\b([^>]*?)\/>/g)]
			.filter((m) => animComponents.has(m[1]) && !(m[1] in NOT_ANIMATIONS))
			.map((m) => {
				const before = text.slice(0, m.index).trimEnd();
				const wrapper = before.match(/<div class="anim-anchor" id="anim-([a-z0-9-]+)">$/);
				const props = Object.fromEntries(
					[...m[2].matchAll(/(\w+)="([^"]*)"/g)].map((p) => [p[1], p[2]])
				);
				return {
					file: relative(HB, file),
					component: m[1],
					anchor: wrapper?.[1] ?? null,
					props,
					rest: m[2].replace(/(\w+)="([^"]*)"/g, '').trim()
				};
			});
	});

const bySlug = new Map(ANIMATIONS.map((a) => [a.slug, a]));

describe('handbook animation links (the URLs the book prints)', () => {
	it('keeps every published slug, and every slug is published', () => {
		const slugs = ANIMATIONS.map((a) => a.slug);
		// A failure here means a page the book links to would vanish: restore the entry.
		expect(PUBLISHED.filter((s) => !slugs.includes(s))).toEqual([]);
		// A new animation: add its slug to handbook/src/standalone/published-slugs.json.
		expect(slugs.filter((s) => !PUBLISHED.includes(s))).toEqual([]);
		expect(new Set(slugs).size).toBe(slugs.length);
		expect(new Set(PUBLISHED).size).toBe(PUBLISHED.length);
	});

	it('uses slugs that work as a file name and as an id', () => {
		for (const { slug } of ANIMATIONS) expect(slug).toMatch(/^[a-z][a-z0-9-]*$/);
	});

	it('names each entry by the book’s labels, not chapter numbers', () => {
		for (const a of ANIMATIONS) {
			expect(a.book.length, a.slug).toBeGreaterThan(0);
			for (const { chapter, places } of a.book) {
				expect(chapter, a.slug).toMatch(/^ch:[a-z0-9-]+$/);
				expect(BOOK_CHAPTERS[chapter], `${a.slug}: ${chapter}`).toBeTruthy();
				for (const p of places) expect(p, a.slug).toMatch(/^(sec|fig|tab|box|ex):[a-z0-9-]+$/);
			}
		}
	});

	it('wraps every embedded animation in its #anim-<slug> anchor', () => {
		expect(embeds.length).toBeGreaterThan(0);
		for (const e of embeds) {
			const where = `${e.component} in ${e.file}`;
			expect(e.anchor, `${where} has no <div class="anim-anchor" id="anim-...">`).not.toBeNull();
			const entry = bySlug.get(e.anchor);
			expect(entry, `${where}: #anim-${e.anchor} is not a registry slug`).toBeTruthy();
			expect(entry.component, where).toBe(e.component);
			// The standalone page mounts the same props the chapter passes.
			expect(e.rest, `${where} passes a prop the registry cannot mirror`).toBe('');
			expect(e.props, where).toEqual(entry.props);
		}
	});

	it('marks exactly the embedded animations as embedded, each embedded once', () => {
		const anchors = embeds.map((e) => e.anchor);
		expect(new Set(anchors).size).toBe(anchors.length);
		const embedded = ANIMATIONS.filter((a) => a.embedded).map((a) => a.slug);
		expect([...anchors].sort()).toEqual([...embedded].sort());
		for (const a of ANIMATIONS) expect(typeof a.embedded, a.slug).toBe('boolean');
	});
});
