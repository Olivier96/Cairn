// Editing, linking, navigation, Live Preview widgets and math.
const { playwright, openDemo, fileText, activePath, shot } = require('./helpers.cjs');

module.exports = async (t) => {
  const browser = await playwright().chromium.launch();
  const { page, errors } = await openDemo(browser);
  const active = () => page.locator('.view-markdown:not([hidden])');
  const editor = (fn, arg) => page.evaluate(([src, a]) => new Function('ed', 'arg', src)(window.cairn.workspace.activeLeaf.view.editor, a), [fn, arg]);
  const toEnd = () => editor('ed.dispatch({ selection: { anchor: ed.state.doc.length } }); ed.contentDOM.blur();');

  // Link autocomplete
  await editor(`const pos = ed.state.doc.toString().indexOf('Nothing ever leaves this computer.') + 34; ed.focus(); ed.dispatch({ selection: { anchor: pos } });`);
  await page.keyboard.type(' See [[Gard');
  await page.waitForSelector('.cm-tooltip-autocomplete li', { timeout: 3000 }).catch(() => {});
  t.check('[[ autocomplete lists notes', (await page.locator('.cm-tooltip-autocomplete li').allInnerTexts()).some((x) => x.includes('Garden plan')));
  await page.keyboard.press('Enter');
  await page.waitForTimeout(900);
  t.check('link inserted and saved', (await fileText(page, 'Welcome.md')).includes('See [[Garden plan]]'));

  // Click a rendered link, go back
  await toEnd();
  await active().locator('.cm-wikilink', { hasText: 'Linking your thinking' }).first().click();
  await page.waitForTimeout(500);
  t.check('clicking a link opens the note', (await activePath(page)) === 'Ideas/Linking your thinking.md');
  await page.keyboard.press('Alt+ArrowLeft');
  await page.waitForTimeout(400);
  t.check('back navigation', (await activePath(page)) === 'Welcome.md');

  // Live Preview widgets
  t.check('properties render as a widget', (await active().locator('.cm-properties-widget, .cm-properties-editor').count()) >= 1);
  t.check('callout renders as a widget', (await active().locator('.cm-callout-widget').count()) >= 1);
  t.check('inline + block math render', (await active().locator('.cm-math-inline .katex').count()) >= 1 && (await active().locator('.cm-math-block .katex-display').count()) >= 1);

  // Ctrl-hover page preview
  await page.keyboard.down('Control');
  await active().locator('.cm-wikilink', { hasText: 'Linking your thinking' }).first().hover();
  await page.waitForTimeout(900);
  await page.keyboard.up('Control');
  t.check('Ctrl+hover shows a page preview', (await page.locator('.hover-popover').count()) === 1);
  await page.mouse.move(5, 5);

  // Quick switcher + checkbox
  await page.keyboard.press('Control+o');
  await page.waitForSelector('.prompt-input');
  await page.keyboard.type('garden');
  await page.waitForTimeout(150);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(500);
  t.check('quick switcher opens a note', (await activePath(page)) === 'Projects/Garden plan.md');
  await active().locator('.cm-content input.task-checkbox').first().click();
  await page.waitForTimeout(900);
  t.check('checkbox click toggles the task', (await fileText(page, 'Projects/Garden plan.md')).includes('- [x] Order seeds'));

  // Rename via inline title updates links everywhere
  await active().locator('.inline-title').click();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('Garden plans');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(1200);
  t.check('rename via inline title', (await activePath(page)) === 'Projects/Garden plans.md');
  t.check('links in other notes updated', (await fileText(page, 'Welcome.md')).includes('[[Garden plans]]'));
  t.check('links in frontmatter updated', (await fileText(page, 'TaskNotes/Tasks/Buy compost.md')).includes('[[Garden plans]]'));

  // Search
  await page.keyboard.press('Control+Shift+F');
  await page.fill('.search-input', 'tag:#idea');
  await page.waitForTimeout(500);
  t.check('tag search finds both notes', /2 results/.test(await page.textContent('.search-summary')));

  // New note, list continuation
  await page.keyboard.press('Control+n');
  await page.waitForTimeout(500);
  await page.keyboard.type('Meeting notes');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  await page.keyboard.type('# Agenda\n- first item\nsecond item');
  await page.waitForTimeout(1200);
  const note = (await fileText(page, 'Meeting notes.md')) ?? '';
  t.check('new note created and named from the title', note.includes('# Agenda'));
  t.check('Enter continues a list', note.includes('- second item'));

  // Reading view
  await page.evaluate(() => window.cairn.workspace.openFile('Welcome.md'));
  await page.waitForTimeout(400);
  await page.keyboard.press('Control+e');
  await page.waitForTimeout(800);
  const rv = active().locator('.markdown-reading-view');
  t.check('reading view renders callout, table, embed and math', (await rv.locator('.callout').count()) && (await rv.locator('table').count()) && (await rv.locator('.markdown-embed').count()) && (await rv.locator('.katex').count()));
  await shot(page, 'editor-reading');
  await page.keyboard.press('Control+e');

  // Table click edits source row
  await page.waitForTimeout(300);
  await editor(`const pos = ed.state.doc.toString().indexOf('| Shortcut'); ed.dispatch({ selection: { anchor: ed.state.doc.length } }); ed.contentDOM.blur(); document.querySelector('.view-markdown:not([hidden]) .markdown-scroller').scrollTop = ed.lineBlockAt(pos).top;`);
  await page.waitForTimeout(300);
  const cell = active().locator('.cm-table-widget td', { hasText: 'Command palette' });
  if (await cell.count()) {
    await cell.first().click();
    await page.waitForTimeout(300);
    t.check('clicking a table cell edits that row', (await editor('return ed.state.doc.lineAt(ed.state.selection.main.head).text;')).includes('Command palette') || (await page.evaluate(() => document.activeElement?.textContent ?? '')).includes('Command palette'));
  } else t.check('table widget present', false);

  // Image paste goes to the attachment folder
  const pasted = await page.evaluate(async () => {
    await window.cairn.workspace.openFile('Projects/Garden plans.md');
    const ed = window.cairn.workspace.activeLeaf.view.editor;
    ed.focus();
    ed.dispatch({ selection: { anchor: ed.state.doc.length } });
    const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([png], 'image.png', { type: 'image/png' }));
    ed.contentDOM.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 1000));
    return window.cairn.vault.allFiles().filter((f) => f.name.startsWith('Pasted image')).map((f) => f.path);
  });
  t.check('pasted image saved to the attachment folder', pasted.length === 1 && pasted[0].startsWith('Attachments/'), pasted);

  // Big note stays fast
  const perf = await page.evaluate(async () => {
    const parts = [];
    for (let i = 0; i < 600; i++) parts.push(`## Section ${i}\nText with [[Welcome]] #tag${i % 7} **bold** $x_${i}$.\n\n| a | b |\n| - | - |\n| ${i} | x |\n\n> [!note] Callout ${i}\n> body\n\n- [ ] task ${i}\n`);
    await window.cairn.vault.create('Big.md', parts.join('\n'));
    await window.cairn.workspace.openFile('Big.md');
    const ed = window.cairn.workspace.activeLeaf.view.editor;
    ed.focus();
    const t0 = performance.now();
    for (let i = 0; i < 40; i++) ed.dispatch({ selection: { anchor: Math.floor(ed.state.doc.length * (i / 40)) }, scrollIntoView: true });
    const t1 = performance.now();
    for (let i = 0; i < 30; i++) ed.dispatch({ changes: { from: ed.state.doc.length, insert: 'x' } });
    const t2 = performance.now();
    return { move: (t1 - t0) / 40, type: (t2 - t1) / 30 };
  });
  t.check('7,000-line note: cursor moves and typing under 50 ms', perf.move < 50 && perf.type < 50, JSON.stringify(perf));

  // Renaming a note updates canvases that point at it
  const canvas = await page.evaluate(async () => {
    await window.cairn.vault.rename('Projects/Website relaunch.md', 'Projects/Site relaunch.md');
    return window.cairn.vault.fs.read('Canvas/Project map.canvas');
  });
  t.check('rename updates canvas file paths', canvas.includes('Projects/Site relaunch.md') && !canvas.includes('Website relaunch.md'));

  t.check('no errors in the console', errors.length === 0, errors.join(' | '));
  await browser.close();
};
