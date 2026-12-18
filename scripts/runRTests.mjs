// Runs every R test script in tools/ (tools/test_*.R): the R leg of the parity harness
// (test_parity.R) and the R port's own checks. `parity:r` used to name two of the six by hand,
// so test_actogram_onset_rules.R, test_chisquared_refusals.R, test_input_sanity_warnings.R and
// test_period_step_notice.R ran only when someone remembered them. Exits non-zero if any fails.
import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const dir = join(process.cwd(), 'tools');
const files = readdirSync(dir)
	.filter((f) => /^test_.*\.R$/.test(f))
	.sort();
if (!files.length) {
	console.error('runRTests: no tools/test_*.R found (run from the repo root)');
	process.exit(1);
}
const failed = [];
for (const f of files) {
	console.log(`\n== Rscript tools/${f}`);
	const r = spawnSync('Rscript', [join('tools', f)], { stdio: 'inherit' });
	if (r.error) {
		console.error(`runRTests: could not run Rscript (${r.error.message})`);
		process.exit(1);
	}
	if (r.status !== 0) failed.push(f);
}
console.log(`\nR tests: ${files.length - failed.length} of ${files.length} scripts passed`);
if (failed.length) {
	console.error(`failed: ${failed.join(', ')}`);
	process.exit(1);
}
