// Runs every tests/*.test.cjs and prints a summary. Exit code 1 if anything failed.
//   node tests/run.cjs            all browser tests
//   node tests/run.cjs desktop    also the Electron desktop test (needs a display; uses xvfb-run on Linux if present)
const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { Checks } = require('./helpers.cjs');

(async () => {
  const want = process.argv.slice(2);
  const files = fs.readdirSync(__dirname).filter((f) => f.endsWith('.test.cjs') && (f !== 'desktop.test.cjs' || want.includes('desktop')) && (!want.length || want.includes('desktop') || want.some((w) => f.startsWith(w))));
  let failed = 0;
  let passed = 0;
  for (const f of files) {
    const started = Date.now();
    if (f === 'desktop.test.cjs' && process.platform === 'linux' && !process.env.DISPLAY) {
      // Electron needs a display: re-run this one file under a virtual one.
      const r = spawnSync('xvfb-run', ['-a', process.execPath, path.join(__dirname, 'desktop.test.cjs')], { stdio: 'inherit' });
      if (r.status !== 0) failed++;
      continue;
    }
    const t = new Checks(f);
    try {
      await require(path.join(__dirname, f))(t);
    } catch (e) {
      t.check('test ran to completion', false, e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e);
    }
    console.log(`\n${f} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
    for (const r of t.results) console.log(`  ${r.ok ? 'PASS' : 'FAIL'} ${r.label}${r.extra && !r.ok ? ` — ${r.extra}` : ''}`);
    failed += t.failed.length;
    passed += t.results.length - t.failed.length;
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
void execFileSync;
