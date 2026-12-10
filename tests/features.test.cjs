// File recovery, PDF export (browser), CSS snippets + Obsidian CSS compatibility, Vim mode.
const { playwright, openDemo, fileText, activePath, command, shot } = require('./helpers.cjs');

module.exports = async (t) => {
  const browser = await playwright().chromium.launch();
  const { page, errors } = await openDemo(browser);
  const setSetting = (k, v) => page.evaluate(([k, v]) => { window.cairn.settings[k] = v; window.cairn.emit('settings-changed'); }, [k, v]);

  // ---------------------------------------------------------------- file recovery
  await setSetting('snapshotInterval', 0);
  const original = await fileText(page, 'Ideas/Graph view.md');
  await page.evaluate(async () => {
    await window.cairn.vault.write('Ideas/Graph view.md', '# Graph view\n\nCompletely rewritten.\n');
    await window.cairn.vault.write('Ideas/Graph view.md', '# Graph view\n\nRewritten twice.\n');
  });
  await page.waitForTimeout(600);
  const hist = await page.evaluate(async () => {
    const idx = JSON.parse(await window.cairn.vault.fs.read('.cairn/history/index.json'));
    return Object.values(idx).find((e) => e.path === 'Ideas/Graph view.md');
  });
  t.check('versions are saved before each change', hist && hist.count >= 2, JSON.stringify(hist));
  await page.evaluate(() => window.cairn.workspace.openFile('Ideas/Graph view.md'));
  await page.waitForTimeout(300);
  await command(page, 'file-history');
  await page.waitForSelector('.history-item');
  const items = await page.locator('.history-item').count();
  t.check('version history lists the saved versions', items >= 2, items);
  t.check('diff view shows what restoring would change', (await page.locator('.diff-restore').count()) > 0 && (await page.locator('.diff-remove').count()) > 0);
  await shot(page, 'features-history');
  // Restore the oldest version (the original text).
  await page.locator('.history-item').last().click();
  await page.locator('.history-actions button', { hasText: 'Restore' }).click();
  await page.locator('.confirm-modal button', { hasText: 'Restore' }).click();
  await page.waitForTimeout(800);
  t.check('restoring brings back the old text', (await fileText(page, 'Ideas/Graph view.md')) === original);
  // Deleted notes can be recovered too.
  await page.evaluate(async () => {
    window.cairn.settings.confirmDelete = false;
    await window.cairn.vault.delete('Ideas/Graph view.md');
  });
  await command(page, 'file-recovery');
  await page.waitForSelector('.prompt-input');
  t.check('file recovery lists deleted notes', (await page.locator('.suggestion-item', { hasText: '(deleted)' }).count()) >= 1);
  await page.keyboard.type('Graph view');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.history-item');
  await page.locator('.history-actions button', { hasText: 'Restore file' }).click();
  await page.locator('.confirm-modal button', { hasText: 'Restore' }).click();
  await page.waitForTimeout(800);
  t.check('a deleted note can be restored', !!(await fileText(page, 'Ideas/Graph view.md')));

  // ---------------------------------------------------------------- PDF export (browser path)
  await page.evaluate(() => window.cairn.workspace.openFile('Welcome.md'));
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    window.__printed = null;
    window.print = () => {
      const root = document.querySelector('.print-root');
      window.__printed = root ? { title: root.querySelector('.print-title')?.textContent, katex: root.querySelectorAll('.katex').length, callouts: root.querySelectorAll('.callout').length, printing: document.body.classList.contains('is-printing') } : null;
    };
  });
  await command(page, 'export-pdf');
  await page.locator('.export-modal button', { hasText: 'Export' }).click();
  await page.waitForTimeout(1200);
  const printed = await page.evaluate(() => window.__printed);
  t.check('export renders the note for printing (title, math, callouts)', printed && printed.printing && printed.title === 'Welcome' && printed.katex > 0 && printed.callouts > 0, JSON.stringify(printed));
  t.check('print view is cleaned up afterwards', (await page.locator('.print-root').count()) === 0);

  // ---------------------------------------------------------------- CSS snippets + Obsidian compatibility
  await page.keyboard.press('Control+,');
  await page.locator('.settings-nav-item', { hasText: 'Appearance' }).click();
  await page.waitForSelector('.snippet-settings .setting-item');
  const row = page.locator('.snippet-settings .setting-item', { hasText: 'Colorful headings' });
  t.check('snippets from .obsidian/snippets are listed', (await row.count()) === 1);
  await row.locator('.toggle').click();
  await page.waitForTimeout(500);
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.cairn.workspace.activeLeaf.view.setMode('reading'));
  await page.waitForTimeout(600);
  const h1 = await page.evaluate(() => getComputedStyle(document.querySelector('.view-markdown:not([hidden]) .markdown-reading-view h1')).color);
  const cyan = await page.evaluate(() => { const d = document.createElement('div'); d.style.color = 'var(--color-cyan)'; document.body.appendChild(d); const c = getComputedStyle(d).color; d.remove(); return c; });
  t.check('an Obsidian snippet setting --h1-color recolours headings', h1 === cyan, `${h1} vs ${cyan}`);
  await page.evaluate(() => {
    const s = document.createElement('style');
    s.textContent = '.theme-dark { --background-primary: rgb(10, 20, 30); }';
    s.id = 'compat-test';
    document.head.appendChild(s);
  });
  const bg = await page.evaluate(() => getComputedStyle(document.querySelector('.workspace')).backgroundColor);
  t.check('setting Obsidian\'s --background-primary recolours Cairn', bg === 'rgb(10, 20, 30)', bg);
  await page.evaluate(() => document.getElementById('compat-test').remove());
  const classes = await page.evaluate(() => ({
    leaf: !!document.querySelector('.workspace-leaf-content[data-type="markdown"]'),
    preview: !!document.querySelector('.markdown-reading-view.markdown-preview-view'),
    nav: !!document.querySelector('.nav-file-title .nav-file-title-content'),
  }));
  t.check('Obsidian class names are present for snippet selectors', classes.leaf && classes.preview && classes.nav, JSON.stringify(classes));
  // Coming back to the window re-reads the snippets, without taking them away in between (that flashed the app).
  const swap = await page.evaluate(async () => {
    const before = document.querySelector('style[data-cairn-snippet]');
    let removed = 0;
    const mo = new MutationObserver((ms) => ms.forEach((m) => m.removedNodes.forEach((n) => { if (n.nodeName === 'STYLE') removed++; })));
    mo.observe(document.head, { childList: true });
    window.dispatchEvent(new Event('focus'));
    await new Promise((r) => setTimeout(r, 400));
    mo.disconnect();
    return { same: document.querySelector('style[data-cairn-snippet]') === before, removed };
  });
  t.check('refocusing the window keeps the snippet styles in place (no flash)', swap.same && swap.removed === 0, JSON.stringify(swap));
  // A rescan must not mistake the app's own save of a canvas for an outside change (the canvas would reload).
  const echo = await page.evaluate(async () => {
    const v = window.cairn.vault;
    const seen = [];
    const off = v.on('modify', (f, origin) => seen.push(`${f.path}:${typeof origin === 'string' ? origin : 'app'}`));
    await v.write('Echo.canvas', '{"nodes":[{"id":"x","type":"text","text":"Thé","x":0,"y":0,"width":200,"height":80}],"edges":[]}');
    v.files.get('Echo.canvas').mtime = 1; // as if the disk's timestamp differed from ours
    await v.refresh();
    const own = seen.filter((s) => s.endsWith(':external')).length;
    await v.fs.write('Echo.canvas', '{"nodes":[],"edges":[]}'); // now someone else changes it
    v.files.get('Echo.canvas').mtime = 2;
    await v.refresh();
    off();
    return { own, external: seen.filter((s) => s.endsWith(':external')).length };
  });
  t.check('the app\'s own canvas save is not reported back as an outside change', echo.own === 0, JSON.stringify(echo));
  t.check('…but a real outside change still is', echo.external === 1, JSON.stringify(echo));
  await shot(page, 'features-snippet');
  await page.evaluate(() => window.cairn.workspace.activeLeaf.view.setMode('live'));
  await page.waitForTimeout(300);
  const header = await page.evaluate(() => !!document.querySelector('.view-markdown:not([hidden]) .cm-line.HyperMD-header-1, .view-markdown:not([hidden]) .cm-line.HyperMD-header-2'));
  t.check('editor heading lines carry HyperMD-header classes', header);

  // ---------------------------------------------------------------- Vim mode
  await page.evaluate(async () => {
    const f = await window.cairn.vault.create('Vim test.md', 'first line\nsecond line\nthird line\n');
    await window.cairn.workspace.openFile(f.path);
  });
  await setSetting('vimMode', true);
  await page.waitForTimeout(300);
  await page.evaluate(() => { const ed = window.cairn.workspace.activeLeaf.view.editor; ed.focus(); ed.dispatch({ selection: { anchor: 0 } }); });
  await page.keyboard.press('Escape');
  await page.keyboard.type('jdd');
  await page.waitForTimeout(150);
  await page.keyboard.type('ithe ');
  await page.keyboard.press('Escape');
  await page.keyboard.type(':w');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  t.check('Vim: dd deletes a line, i inserts, :w saves', (await fileText(page, 'Vim test.md')) === 'first line\nthe third line\n', JSON.stringify(await fileText(page, 'Vim test.md')));
  await setSetting('vimMode', false);
  await page.waitForTimeout(200);
  await page.evaluate(() => { const ed = window.cairn.workspace.activeLeaf.view.editor; ed.focus(); ed.dispatch({ selection: { anchor: 0 } }); });
  await page.keyboard.type('x');
  await page.waitForTimeout(800);
  t.check('turning Vim off restores normal typing', (await fileText(page, 'Vim test.md')).startsWith('xfirst line'));

  t.check('no errors in the console', errors.length === 0, errors.join(' | '));
  await browser.close();
};
