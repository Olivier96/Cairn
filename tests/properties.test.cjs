// Properties editor and editable tables in Live Preview.
const { playwright, openDemo, fileText, shot } = require('./helpers.cjs');

module.exports = async (t) => {
  const browser = await playwright().chromium.launch();
  const { page, errors } = await openDemo(browser);
  const active = () => page.locator('.view-markdown:not([hidden])');
  const save = () => page.waitForTimeout(900);
  const open = async (path) => {
    await page.evaluate((p) => window.cairn.workspace.openFile(p), path);
    await page.waitForTimeout(500);
    // Click away from the frontmatter so it shows as the properties editor.
    await page.evaluate(() => window.cairn.workspace.activeLeaf.view.editor.contentDOM.blur());
    await page.waitForTimeout(200);
  };
  const row = (key) => active().locator(`.cm-properties-editor .metadata-property[data-property-key="${key}"]`);
  const fm = async (path) => ((await fileText(page, path)) ?? '').split('\n---')[0];
  const P = 'Projects/Website relaunch.md';

  // ---------------------------------------------------------------- properties
  await open(P);
  t.check('properties editor shows one row per property', (await active().locator('.cm-properties-editor .metadata-property').count()) === 4);
  await shot(page, 'props-properties');

  // Text
  const status = row('status').locator('input.metadata-input');
  await status.click();
  await status.fill('paused');
  await page.keyboard.press('Enter');
  await save();
  t.check('editing a text property rewrites it', /\nstatus: paused\n/.test(await fm(P)), await fm(P));

  // List: add two chips (focus stays in the add box), then remove one
  await row('tags').locator('.multi-select-input').click();
  await page.keyboard.type('work');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(250);
  await page.keyboard.type('later');
  await page.keyboard.press('Enter');
  await save();
  t.check('adding list items keeps flow style and focus', /tags: \[project, work, later\]/.test(await fm(P)), await fm(P));
  await row('tags').locator('.multi-select-pill', { hasText: 'later' }).locator('.multi-select-pill-remove').click();
  await save();
  t.check('removing a list item', /tags: \[project, work\]/.test(await fm(P)), await fm(P));

  // Date
  const due = row('due').locator('input[type="date"]');
  await due.fill('2027-01-15');
  await due.press('Enter');
  await save();
  t.check('setting a date', /\ndue: 2027-01-15\n/.test(await fm(P)), await fm(P));

  // Add a property, change its type to checkbox, tick it
  await active().locator('.metadata-add-button').click();
  await page.keyboard.type('reviewed');
  await page.keyboard.press('Enter');
  await save();
  t.check('adding a property', /\nreviewed:\s*\n/.test(`${await fm(P)}\n`), await fm(P));
  await page.keyboard.press('Escape');
  await row('reviewed').locator('.metadata-property-icon').click();
  await page.locator('.menu-item', { hasText: 'Checkbox' }).click();
  await save();
  t.check('changing the type converts the value', /\nreviewed: false/.test(await fm(P)), await fm(P));
  await row('reviewed').locator('input[type="checkbox"]').click();
  await save();
  t.check('ticking a checkbox property', /\nreviewed: true/.test(await fm(P)), await fm(P));

  // Rename a key, keeping its value and position
  const ownerKey = row('owner').locator('input.metadata-property-key');
  await ownerKey.click();
  await ownerKey.fill('lead');
  await page.keyboard.press('Enter');
  await save();
  const afterRename = await fm(P);
  t.check('renaming a property keeps value and position', /\nlead: "\[\[Welcome\]\]"\ndue:/.test(afterRename) && !afterRename.includes('owner:'), afterRename);

  // Delete via right-click, then undo it in the editor
  await row('lead').click({ button: 'right', position: { x: 8, y: 8 } });
  await page.locator('.menu-item', { hasText: 'Remove property' }).click();
  await save();
  t.check('removing a property', !(await fm(P)).includes('lead:'));
  await page.evaluate(() => {
    const ed = window.cairn.workspace.activeLeaf.view.editor;
    ed.focus();
    ed.dispatch({ selection: { anchor: ed.state.doc.length } });
  });
  await page.keyboard.press('Control+z');
  await save();
  t.check('property edits are undoable', (await fm(P)).includes('lead: "[[Welcome]]"'));

  // "Add file property" on a note without frontmatter
  await open('Ideas/Graph view.md');
  await page.evaluate(() => window.cairn.commands.run('add-property'));
  await page.waitForTimeout(400);
  await page.keyboard.type('stage');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  await page.keyboard.type('draft');
  await page.keyboard.press('Enter');
  await save();
  const gv = (await fileText(page, 'Ideas/Graph view.md')) ?? '';
  t.check('"Add file property" creates frontmatter and focuses the value', gv.startsWith('---\nstage: draft\n---\n# Graph view'), gv.slice(0, 60));

  // ---------------------------------------------------------------- tables
  await open('Welcome.md');
  await page.evaluate(() => {
    const ed = window.cairn.workspace.activeLeaf.view.editor;
    const pos = ed.state.doc.toString().indexOf('| Shortcut');
    document.querySelector('.view-markdown:not([hidden]) .markdown-scroller').scrollTop = ed.lineBlockAt(pos).top;
  });
  await page.waitForTimeout(300);
  const table = active().locator('.cm-table-editor').first();
  await table.locator('td', { hasText: 'Quick switcher' }).click();
  await page.waitForTimeout(150);
  t.check('clicking a cell edits it in place', (await page.evaluate(() => document.activeElement?.classList.contains('cm-table-cell-input') && document.activeElement.value)) === 'Quick switcher');
  await page.keyboard.press('Control+a');
  await page.keyboard.type('Switch | files');
  await page.keyboard.press('Tab');
  await save();
  let w = (await fileText(page, 'Welcome.md')) ?? '';
  t.check('cell edit is saved, padded and pipe-escaped', /\| Ctrl\+O\s+\| Switch \\\| files\s+\|/.test(w), w.split('\n').filter((l) => l.startsWith('|')).join(' / '));
  t.check('Tab moves to the next cell after the redraw', (await page.evaluate(() => document.activeElement?.value)) === 'Ctrl+P');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);

  // Insert a column via the menu, name it, then delete it
  await table.locator('td', { hasText: 'Command palette' }).click({ button: 'right' });
  await page.locator('.menu-item', { hasText: 'Insert column right' }).click();
  await page.waitForTimeout(400);
  await page.keyboard.type('Notes');
  await page.keyboard.press('Enter');
  await save();
  w = (await fileText(page, 'Welcome.md')) ?? '';
  t.check('insert column (focus lands in its header)', /^\| Shortcut\s+\| Action\s+\| Notes\s+\|$/m.test(w), w.split('\n').find((l) => l.startsWith('| Shortcut')));
  await page.keyboard.press('Escape');
  await active().locator('.cm-table-editor th', { hasText: 'Notes' }).click({ button: 'right' });
  await page.locator('.menu-item', { hasText: 'Delete column' }).click();
  await save();
  w = (await fileText(page, 'Welcome.md')) ?? '';
  t.check('delete column', /^\| Shortcut\s+\| Action\s+\|$/m.test(w) && !w.includes('Notes'), w.split('\n').find((l) => l.startsWith('| Shortcut')));

  // Add a row with the + button, fill it with Tab
  const t2 = active().locator('.cm-table-editor').first();
  await t2.hover();
  await t2.locator('.cm-table-add-row').click();
  await page.waitForTimeout(400);
  await page.keyboard.type('Ctrl+N');
  await page.keyboard.press('Tab');
  await page.waitForTimeout(300);
  await page.keyboard.type('New note');
  await page.keyboard.press('Enter');
  await save();
  w = (await fileText(page, 'Welcome.md')) ?? '';
  t.check('add row with + and fill it using Tab', /\| Ctrl\+N\s+\| New note\s+\|/.test(w), w.split('\n').filter((l) => l.startsWith('|')).slice(-3).join(' / '));
  await page.keyboard.press('Escape');
  await shot(page, 'props-table');

  // Insert table command, then Tab past the last cell adds a row
  await page.evaluate(async () => {
    const f = await window.cairn.vault.create('Table test.md', 'Intro line\n');
    await window.cairn.workspace.openFile(f.path);
    const ed = window.cairn.workspace.activeLeaf.view.editor;
    ed.focus();
    ed.dispatch({ selection: { anchor: 3 } });
  });
  await page.waitForTimeout(300);
  await page.evaluate(() => window.cairn.commands.run('insert-table'));
  await page.waitForTimeout(500);
  await page.keyboard.type('Name');
  await page.keyboard.press('Tab');
  await save();
  let tt = (await fileText(page, 'Table test.md')) ?? '';
  t.check('"Insert table" adds a 3-column table and focuses the first header', /^Intro line\n\n\| Name\s+\| Column 2 \| Column 3 \|\n\| -+ \| -+ \| -+ \|\n/.test(tt), JSON.stringify(tt.slice(0, 120)));
  await page.keyboard.press('Escape');
  const last = active().locator('.cm-table-editor td[data-row="2"][data-col="2"]');
  await last.click();
  await page.keyboard.type('end');
  await page.keyboard.press('Tab');
  await save();
  tt = (await fileText(page, 'Table test.md')) ?? '';
  t.check('Tab past the last cell adds a row', tt.split('\n').filter((l) => l.startsWith('|')).length === 5 && /\| end\s+\|\n\|/.test(tt), tt);

  // Light theme look
  await page.evaluate(() => { document.body.classList.replace('theme-dark', 'theme-light'); });
  await open(P);
  await shot(page, 'props-light');

  t.check('no errors in the console', errors.length === 0, errors.join(' | '));
  await browser.close();
};
