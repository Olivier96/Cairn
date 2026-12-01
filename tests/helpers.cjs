// Shared helpers for Cairn's end-to-end tests (Playwright + Chromium).
const path = require('path');
const os = require('os');
const fs = require('fs');

const DIST = process.env.CAIRN_DIST || path.join(__dirname, '..', 'dist');
const SHOTS = process.env.CAIRN_SHOTS || path.join(os.tmpdir(), 'cairn-shots');
fs.mkdirSync(SHOTS, { recursive: true });

function playwright() {
  try {
    return require('playwright');
  } catch {
    console.error('These tests need Playwright: npm i -D playwright && npx playwright install chromium');
    process.exit(2);
  }
}

/** Collects pass/fail checks for one test file. */
class Checks {
  constructor(name) {
    this.name = name;
    this.results = [];
  }
  check(label, ok, extra = '') {
    this.results.push({ label, ok: !!ok, extra: extra == null ? '' : String(extra) });
  }
  get failed() {
    return this.results.filter((r) => !r.ok);
  }
}

/** Open the demo vault from the built single-file app. Returns page + error log. */
async function openDemo(browser, viewport = { width: 1400, height: 900 }) {
  const page = await browser.newPage({ viewport });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Content Security Policy|ERR_BLOCKED|Failed to load resource/.test(m.text())) errors.push(`[console] ${m.text()}`);
  });
  await page.goto(`file://${DIST}/index.html?demo`);
  await page.waitForSelector('.app-container');
  await page.waitForSelector('.view-markdown:not([hidden]) .cm-content', { timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(500);
  return { page, errors };
}

/** Text of a vault file (works with the in-memory demo vault). */
const fileText = (page, p) => page.evaluate((p) => window.cairn.vault.fs.read(p).catch(() => null), p);
const activePath = (page) => page.evaluate(() => window.cairn.workspace.getActiveFile()?.path ?? null);
const command = (page, id) => page.evaluate((id) => window.cairn.commands.run(id), id);
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `${name}.png`) });

module.exports = { DIST, SHOTS, playwright, Checks, openDemo, fileText, activePath, command, shot };
