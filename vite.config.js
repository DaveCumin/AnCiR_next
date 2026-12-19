import { existsSync } from 'node:fs';
import { availableParallelism } from 'node:os';

import { sveltekit } from '@sveltejs/kit/vite';
import { visualizer } from 'rollup-plugin-visualizer';
import { defineConfig, searchForWorkspaceRoot } from 'vite';
import { configDefaults } from 'vitest/config';
import { writeSidecar as writePythonSidecar } from './scripts/buildPythonExport.mjs';
import { writeSidecar as writeRSidecar } from './scripts/buildRExport.mjs';

// Whether this build (or dev server) serves the handbook at /handbook.html. `build` copies it
// into static/ before vite runs (scripts/syncHandbook.mjs), and `predev` copies one in when the
// handbook has been built; a plain `vite build` or dev server without one has none. The app
// reads it as import.meta.env.VITE_HANDBOOK_SHIPPED (utils/handbookLink.js) instead of asking
// the server, which logged a 404 in the console wherever the handbook was missing. Vite picks
// up VITE_* variables from process.env, and one already set (a CI job) wins. Unit tests start
// without it whatever this checkout holds (gitignored), and stub it where they need it.
process.env.VITE_HANDBOOK_SHIPPED ??=
	!process.env.VITEST && existsSync(new URL('./static/handbook.html', import.meta.url))
		? 'true'
		: '';

export default defineConfig({
	// Legal comments (`/** @license ... */`, `/*! ... */`) are gathered at the END of each
	// minified chunk, and identical ones are kept once, instead of staying in place once per
	// source module. The @stdlib packages repeat the same Apache-2.0 header in every file, so
	// in place that was 1,327 copies and about 900 KB of the single-file build; consolidated it
	// is about 90 distinct notices (about 100 KB). They are moved, not deleted: nothing else in
	// the repo or the deployed site reproduces the third-party notices, so this block is where
	// redistribution of those Apache-2.0 and MIT dependencies is honoured. Vite passes this
	// option to esbuild both for the module transform and for the production minify of each
	// chunk (resolveEsbuildTranspileOptions spreads `config.esbuild`).
	esbuild: { legalComments: 'eof' },

	build: {
		assetsInlineLimit: Infinity,
		// The declared browser floor. Vite's default target has changed between majors, so pin it
		// here rather than inherit it. This only lowers SYNTAX; it adds no polyfills, so source
		// code must not call APIs newer than these browsers either (e.g. Array.prototype.toReversed
		// needs Safari 16 / Chrome 110 / Firefox 115).
		target: ['es2022', 'chrome100', 'edge100', 'firefox100', 'safari15']
	},

	// Vitest's vite-node always transforms modules in SSR mode, so without this,
	// Svelte components compile to their server (SSR) output and
	// @testing-library/svelte's `render()`/`mount()` fails with
	// "mount(...) is not available on the server". Forcing the `browser`
	// resolve condition under Vitest makes component-render tests use the
	// client-compiled component instead. Scoped to VITEST so it never affects
	// the production build.
	resolve: process.env.VITEST ? { conditions: ['browser'] } : undefined,

	// Node components (plots / table-processes) are loaded LAZILY via
	// import.meta.glob(..., { eager: false }), so Vite's dep scanner never sees
	// THEIR dependencies at startup. The first time a node is loaded at runtime,
	// Vite discovers these (mostly CommonJS @stdlib) packages, re-optimises deps,
	// and invalidates the page's already-served chunks — which surfaces as
	// "The file does not exist at .../.vite/deps/chunk-*.js" and makes the node's
	// dynamic import fail, so it silently drops out of the palette (Cosinor,
	// Actogram, Periodogram, …). Pre-bundling them up front avoids the mid-session
	// re-optimisation entirely.
	optimizeDeps: {
		include: [
			'@stdlib/math-base-special-erfc',
			'@stdlib/random-base-minstd-shuffle',
			'@stdlib/random-base-exponential',
			'@stdlib/random-base-normal',
			'@stdlib/random-base-uniform',
			'@stdlib/stats-base-dists-chisquare-quantile',
			'@stdlib/stats-base-dists-t-quantile',
			'd3-scale',
			'd3-time-format',
			'dayjs',
			'dayjs/plugin/customParseFormat',
			'dayjs/plugin/timezone',
			'dayjs/plugin/utc',
			'fflate'
		]
	},

	// A dev server started with PORT set (the preview harness / an agent session) gets its
	// OWN dep cache.
	//
	// `server.port` is part of the config Vite hashes to name the optimised-dep URLs
	// (`?v=<hash>`), so a harness server on a different port re-optimises into the SHARED
	// node_modules/.vite and hands the deps a new hash. Any OTHER dev server already running
	// against this repo then keeps requesting the old hash and gets `504 (Outdated Optimize
	// Dep)` on dayjs, d3 and friends, which SvelteKit surfaces as a bare "500 Internal
	// Error" — the page's dynamic import of the route module fails and there is nothing
	// left to render.
	//
	// It cost two debugging sessions, and the tell is that the deps 504 while every source
	// module still serves 200. Isolating the cache means a second server can come and go
	// without touching the one a person is using.
	cacheDir: process.env.PORT ? `node_modules/.vite-port-${process.env.PORT}` : undefined,

	// Honour a PORT injected by the environment (e.g. the preview harness) so the
	// dev server listens where the proxy expects. Falls back to Vite's default.
	server: {
		// Allow the dev server to serve tools/ancir_runtime.py (which lives outside
		// src/) for the experimental "export session as Python" `?raw` import. This
		// restores serving from the workspace root and only affects dev — the
		// production build reads the file directly at build time.
		fs: { allow: [searchForWorkspaceRoot(process.cwd())] },
		...(process.env.PORT ? { port: Number(process.env.PORT), strictPort: true } : {})
	},

	plugins: [
		// Regenerate the export sidecars from their canonical sources before anything is served
		// or bundled. A plugin rather than a package.json step so dev and build agree: they are
		// gitignored (derived), so a fresh checkout running `pnpm dev` would otherwise have no
		// sidecars and two dead export buttons.
		{
			name: 'ancir-export-sidecars',
			buildStart() {
				for (const write of [writePythonSidecar, writeRSidecar]) {
					const { path, bytes, changed } = write();
					if (changed) console.log(`  ↳ ${path} (${(bytes / 1024).toFixed(0)} KB, regenerated)`);
				}
			}
		},
		sveltekit(),
		// Bundle visualiser, opt-in only (`pnpm analyze`). With emitFile it lands in build/stats.html,
		// which is the deployed folder, so a normal build must never produce it. The next normal
		// build wipes build/ first (adapter-static), so an analyse run's file does not ship with a
		// release; do not upload straight after `pnpm analyze`.
		...(process.env.ANALYZE
			? [
					visualizer({
						emitFile: true,
						filename: 'stats.html'
					})
				]
			: [])
	],

	test: {
		environment: 'happy-dom',
		// Second half of the `loadPlots()` hook-timeout fix (the first is the warm registry
		// modules in src/test/; see plotRegistry.js). Building a node registry means importing
		// every plot or analysis component from cold, and each test file gets its own module
		// registry, so that work is done 23 times a run, most of it served by the
		// SINGLE-THREADED vite-node transform server in this process. Vitest's default of one
		// worker per core minus one has seven workers queueing behind that one server at the
		// start of a run, and the default sequencer puts the biggest files first, which here
		// are the registry-heavy ones.
		//
		// Halving the worker count halves that simultaneous demand. It is also what Vitest
		// itself uses in watch mode (`cpus - 1` for `vitest run`, `cpus / 2` for `vitest`),
		// which is part of why only the one-shot command ever flaked. Measured on an 8-core
		// machine against four competing CPU-bound processes: `cpus - 1` failed 2 of 3 runs on
		// a registry hook, and `cpus / 2` plus the warm registries passed 3 of 3, at about 10%
		// more wall clock on an idle machine.
		maxWorkers: Math.max(1, Math.floor(availableParallelism() / 2)),
		setupFiles: ['./src/test/setup.js'],
		// Time limits guard against hangs, not speed (speed has its own tests: src/test/timing.js
		// and the operation-count bounds). The 5 s / 10 s defaults failed heavy tests when the
		// machine was busy (release gate 2026-12-19, several agents running: 4 timeouts in one
		// run, all passing alone), so they are generous here.
		testTimeout: 30_000,
		hookTimeout: 60_000,
		// scripts/ is included so the build tooling (e.g. the Python-export sidecar
		// generator) is covered by the same suite as the app. The MCP engine's registry-wide
		// guard tests (mcp/test/guard.*.test.js) run here too; the rest of mcp/test runs in the
		// mcp workspace's own suite (`cd mcp && npm test`), which the release gate also runs
		// (scripts/releaseGate.mjs MCP_TEST_STEPS, leaving out the guards already run here).
		include: [
			'src/**/*.{test,spec}.{js,svelte}',
			'scripts/**/*.{test,spec}.{js,mjs}',
			'mcp/test/guard.*.test.js'
		],
		// Except guard.engine-math (about 87 s, the slowest file by far): it runs in the MCP
		// workspace's suite instead (the release gate's MCP step names it), so the gate runs it
		// once and this suite stays quick. `cd mcp && npm test` runs it too.
		exclude: [...configDefaults.exclude, 'mcp/test/guard.engine-math.test.js'],
		coverage: {
			provider: 'v8',
			reporter: ['text', 'json', 'html'],
			include: ['src/lib/utils/**', 'src/lib/data/**'],
			thresholds: { lines: 100, functions: 100 }
		}
	}
});
