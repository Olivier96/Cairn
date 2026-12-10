// The Electron desktop app against a real folder on disk, plus its network lock.
// Run with: node tests/run.cjs desktop   (on Linux without a display it uses xvfb-run)
const fs = require('fs');
const path = require('path');
const os = require('os');
const { playwright, Checks } = require('./helpers.cjs');
const summarize = require('./netlog.cjs');

function seedVault(dir) {
  const w = (p, c) => {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), c);
  };
  w('.obsidian/app.json', '{"attachmentFolderPath":"./"}');
  w('.obsidian/appearance.json', '{"theme":"moonstone","accentColor":"#7c5cff"}');
  w('.obsidian/daily-notes.json', '{"folder":"Journal","format":"YYYY-MM-DD","template":"Templates/Day"}');
  w('.obsidian/plugins/tasknotes/data.json', JSON.stringify({ tasksFolder: 'Work/Tasks', taskTag: 'todo', customStatuses: [{ value: 'doing', label: 'Doing', color: '#2266ee', isCompleted: false, order: 1 }, { value: 'shipped', label: 'Shipped', color: '#22aa55', isCompleted: true, order: 2 }] }));
  w('Work/Tasks/Write report.md', '---\ntitle: Write report\nstatus: doing\npriority: high\ntags: [todo]\n---\n');
  w('Templates/Day.md', '# {{date:dddd}}\n');
  w('Home.md', '# Home\n\nSee [[Notes/Plan]].\n');
  w('Notes/Plan.md', '# Plan\n\nBack to [[Home]].\n');
  w('Board.canvas', '{"nodes":[{"id":"a","type":"file","file":"Notes/Plan.md","x":0,"y":0,"width":300,"height":200}],"edges":[]}');
  w('Hostile.md', fs.readFileSync(path.join(__dirname, 'fixtures', 'hostile.md'), 'utf8'));
}

async function main(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-desktop-'));
  const vault = path.join(tmp, 'vault');
  const userData = path.join(tmp, 'userdata');
  const log = path.join(tmp, 'netlog.json');
  seedVault(vault);
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, 'cairn-config.json'), JSON.stringify({ recent: [vault] }));
  const obsidianBefore = fs.readdirSync(path.join(vault, '.obsidian')).map((f) => `${f}:${fs.statSync(path.join(vault, '.obsidian', f)).mtimeMs}`).join();

  const electronApp = await playwright()._electron.launch({
    executablePath: require(path.join(__dirname, '..', 'node_modules', 'electron')),
    args: ['--no-sandbox', `--log-net-log=${log}`, '--net-log-capture-mode=Everything', path.join(__dirname, '..')],
    env: { ...process.env, CAIRN_USER_DATA: userData },
  });
  await electronApp.evaluate(({ dialog, shell }) => {
    globalThis.__opened = [];
    dialog.showMessageBox = async () => ({ response: 0 }); // answer "Cancel" to the open-link dialog
    shell.openExternal = async (u) => { globalThis.__opened.push(u); };
  });
  const page = await electronApp.firstWindow();
  await page.waitForSelector('.app-container', { timeout: 20000 });
  await page.waitForTimeout(800);
  const read = (p) => fs.readFileSync(path.join(vault, p), 'utf8');

  t.check('opens the vault and imports the light theme', (await page.title()).startsWith('vault') && (await page.evaluate(() => document.body.classList.contains('theme-light'))));
  await page.evaluate(async () => {
    await window.cairn.workspace.openFile('Notes/Plan.md');
    const ed = window.cairn.workspace.activeLeaf.view.editor;
    ed.dispatch({ changes: { from: ed.state.doc.length, insert: '\nWritten from Cairn.\n' } });
  });
  await page.waitForTimeout(1200);
  t.check('edits are saved to disk', read('Notes/Plan.md').includes('Written from Cairn.'));
  fs.writeFileSync(path.join(vault, 'External.md'), '# External\n');
  await page.waitForTimeout(1500);
  t.check('files added outside the app appear', await page.evaluate(() => !!window.cairn.vault.getFile('External.md')));
  await page.evaluate(() => window.cairn.vault.rename('Notes/Plan.md', 'Notes/Master plan.md'));
  await page.waitForTimeout(500);
  t.check('rename moves the file and rewrites links + canvases on disk', fs.existsSync(path.join(vault, 'Notes/Master plan.md')) && read('Home.md').includes('[[Master plan]]') && read('Board.canvas').includes('Notes/Master plan.md'));
  t.check('reads outside the vault are refused', (await page.evaluate(() => window.cairnNative.read('../../etc/passwd').then(() => 'LEAK', () => 'refused'))) === 'refused');
  await page.evaluate(() => window.cairn.commands.run('open-tasks'));
  await page.waitForTimeout(1000);
  const tasksText = await page.locator('.view-tasks:not([hidden])').innerText();
  t.check('TaskNotes config (folder, tag, statuses) is honoured', tasksText.includes('Write report') && tasksText.includes('Doing'));
  await page.evaluate(() => window.cairn.commands.run('daily-note'));
  await page.waitForTimeout(1000);
  t.check('daily note created in the configured folder from the template', fs.existsSync(path.join(vault, 'Journal')) && fs.readdirSync(path.join(vault, 'Journal')).length === 1);

  // The app's own saves must not come back from the file watcher as outside changes (a canvas would reload mid-edit).
  await page.evaluate(() => {
    window.__ext = [];
    window.cairn.vault.on('modify', (f, origin) => origin === 'external' && window.__ext.push(f.path));
  });
  await page.evaluate(() => window.cairn.vault.write('Board.canvas', JSON.stringify({ nodes: [{ id: 'a', type: 'text', text: 'Café', x: 10, y: 0, width: 300, height: 200 }], edges: [] }, null, '\t')));
  await page.waitForTimeout(1800);
  t.check('the app\'s own canvas save is not reported back by the file watcher', (await page.evaluate(() => window.__ext.length)) === 0, await page.evaluate(() => window.__ext.join()));
  fs.writeFileSync(path.join(vault, 'Board.canvas'), '{"nodes":[],"edges":[]}');
  await page.waitForTimeout(1800);
  t.check('…while an edit made outside still is', (await page.evaluate(() => window.__ext.includes('Board.canvas'))));
  const colours = await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBackgroundColor());
  const bodyBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor.match(/\d+/g).slice(0, 3).map((v) => Number(v).toString(16).padStart(2, '0')).join(''));
  t.check('the window background matches the theme (no flash of another colour on resize)', colours.toLowerCase().replace('#', '').endsWith(bodyBg), `${colours} vs #${bodyBg}`);

  // Hardware acceleration (Settings → Appearance): kept for this computer, applied at the next start.
  await page.evaluate(() => window.cairn.commands.run('settings'));
  const hw = page.locator('.settings-modal [role="switch"][aria-label="Hardware acceleration"]');
  await hw.waitFor({ timeout: 3000 });
  t.check('Settings has a Hardware acceleration switch, on by default', (await hw.getAttribute('aria-checked')) === 'true' && !(await page.locator('.graphics-restart').isVisible()));
  await hw.click();
  await page.waitForTimeout(300);
  const cfgAfter = JSON.parse(fs.readFileSync(path.join(userData, 'cairn-config.json'), 'utf8'));
  t.check('turning it off is saved for this computer and offers a restart', cfgAfter.hardwareAcceleration === false && (await page.locator('.graphics-restart').isVisible()) && (await page.locator('.graphics-state').innerText()).includes('Restart'), JSON.stringify(cfgAfter));
  await hw.click();
  await page.waitForTimeout(300);
  t.check('…and turning it back on needs no restart', JSON.parse(fs.readFileSync(path.join(userData, 'cairn-config.json'), 'utf8')).hardwareAcceleration === true && !(await page.locator('.graphics-restart').isVisible()));
  await page.keyboard.press('Escape');

  // Export to PDF (stub the save dialog to a temp path)
  const pdfPath = path.join(tmp, 'Home.pdf');
  await electronApp.evaluate(({ dialog }, p) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: p }); }, pdfPath);
  await page.evaluate(() => window.cairn.workspace.openFile('Home.md'));
  await page.waitForTimeout(300);
  await page.evaluate(() => window.cairn.commands.run('export-pdf'));
  await page.locator('.export-modal button', { hasText: 'Export' }).click();
  for (let i = 0; i < 30 && !fs.existsSync(pdfPath); i++) await page.waitForTimeout(200);
  const pdf = fs.existsSync(pdfPath) ? fs.readFileSync(pdfPath) : Buffer.alloc(0);
  t.check('Export to PDF writes a real PDF', pdf.slice(0, 5).toString() === '%PDF-' && pdf.length > 5000, `${pdf.length} bytes`);

  // Timeline export: a PNG through the native save dialog, and a PDF of the plan.
  await page.evaluate(() => window.cairn.vault.create('Launch.md', '---\ntags: [milestone]\nproject: "[[Site]]"\ndate: 2031-05-14\n---\n'));
  const pngPath = path.join(tmp, 'Plan.png');
  await electronApp.evaluate(({ dialog }, p) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: p }); }, pngPath);
  await page.evaluate(() => window.cairn.commands.run('timeline-export-png'));
  await page.locator('.tl-export-modal .tl-export-where').selectOption('file');
  await page.locator('.tl-export-modal button', { hasText: 'Export' }).click();
  for (let i = 0; i < 30 && !fs.existsSync(pngPath); i++) await page.waitForTimeout(200);
  const png = fs.existsSync(pngPath) ? fs.readFileSync(pngPath) : Buffer.alloc(0);
  t.check('Timeline: Export as image saves a PNG where you choose', png.slice(1, 4).toString() === 'PNG' && png.length > 10000, `${png.length} bytes`);
  const tlPdfPath = path.join(tmp, 'Plan.pdf');
  await electronApp.evaluate(({ dialog }, p) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: p }); }, tlPdfPath);
  await page.evaluate(() => window.cairn.commands.run('timeline-export-pdf'));
  await page.locator('.tl-export-modal button', { hasText: 'Export' }).click();
  for (let i = 0; i < 30 && !fs.existsSync(tlPdfPath); i++) await page.waitForTimeout(200);
  const tlPdf = fs.existsSync(tlPdfPath) ? fs.readFileSync(tlPdfPath) : Buffer.alloc(0);
  t.check('Timeline: Export to PDF writes a real PDF', tlPdf.slice(0, 5).toString() === '%PDF-' && tlPdf.length > 5000, `${tlPdf.length} bytes`);

  // Network lock
  await page.evaluate(async () => {
    await window.cairn.workspace.openFile('Hostile.md');
    window.cairn.workspace.activeLeaf.view.setMode('reading');
  });
  await page.waitForTimeout(1500);
  await page.locator('.view-markdown:not([hidden]) .markdown-reading-view a', { hasText: 'md link' }).click();
  await page.waitForTimeout(500);
  t.check('web link does not open when the dialog is cancelled', (await electronApp.evaluate(() => globalThis.__opened.length)) === 0);
  const direct = await page.evaluate(async () => {
    const r = {};
    try { await fetch('https://example.com/a'); r.byName = 'reached'; } catch { r.byName = 'blocked'; }
    try { await fetch('http://93.184.215.14/b'); r.byIp = 'reached'; } catch { r.byIp = 'blocked'; }
    return r;
  });
  t.check('requests by hostname and by raw IP are blocked', direct.byName === 'blocked' && direct.byIp === 'blocked', JSON.stringify(direct));
  await page.evaluate(() => { location.href = 'https://example.com/nav'; }).catch(() => {});
  await page.waitForTimeout(1200);
  const url = await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getURL());
  t.check('the window cannot navigate to a website', url.startsWith('file://'), url);
  await electronApp.close();

  const s = summarize(log);
  const net = Object.entries(s.hits).filter(([k]) => /HOST_RESOLVER_MANAGER_REQUEST|TCP_CONNECT|SSL_CONNECT/.test(k));
  const remote = s.urls.filter((u) => /https?:\/\//.test(u));
  t.check('net-log: zero DNS lookups, connections or web requests', net.length === 0 && remote.length === 0, JSON.stringify(net) + ' ' + remote.join(', '));
  const obsidianAfter = fs.readdirSync(path.join(vault, '.obsidian')).map((f) => `${f}:${fs.statSync(path.join(vault, '.obsidian', f)).mtimeMs}`).join();
  t.check('.obsidian folder left untouched', obsidianBefore === obsidianAfter);

  // With hardware acceleration off, the app starts without the graphics card and says so.
  const cfg = JSON.parse(fs.readFileSync(path.join(userData, 'cairn-config.json'), 'utf8'));
  fs.writeFileSync(path.join(userData, 'cairn-config.json'), JSON.stringify({ ...cfg, hardwareAcceleration: false }));
  const soft = await playwright()._electron.launch({
    executablePath: require(path.join(__dirname, '..', 'node_modules', 'electron')),
    args: ['--no-sandbox', path.join(__dirname, '..')],
    env: { ...process.env, CAIRN_USER_DATA: userData },
  });
  const softPage = await soft.firstWindow();
  await softPage.waitForSelector('.app-container', { timeout: 20000 });
  const accel = await soft.evaluate(({ app }) => String(app.getGPUFeatureStatus().gpu_compositing).startsWith('enabled'));
  await softPage.evaluate(() => window.cairn.commands.run('settings'));
  await softPage.locator('.graphics-state').waitFor({ timeout: 3000 });
  const softState = await softPage.locator('.graphics-state').innerText();
  t.check('with it off, Cairn starts without the graphics card', accel === false && softState.includes('off') && (await softPage.locator('.settings-modal [role="switch"][aria-label="Hardware acceleration"]').getAttribute('aria-checked')) === 'false', `${accel} ${softState}`);
  await soft.close();
}

module.exports = main;

if (require.main === module) {
  // Run directly (e.g. under xvfb-run from run.cjs).
  const t = new Checks('desktop.test.cjs');
  main(t)
    .catch((e) => t.check('test ran to completion', false, e.stack))
    .finally(() => {
      console.log('\ndesktop.test.cjs');
      for (const r of t.results) console.log(`  ${r.ok ? 'PASS' : 'FAIL'} ${r.label}${r.extra && !r.ok ? ` — ${r.extra}` : ''}`);
      console.log(`${t.results.length - t.failed.length} passed, ${t.failed.length} failed`);
      process.exit(t.failed.length ? 1 : 0);
    });
}
