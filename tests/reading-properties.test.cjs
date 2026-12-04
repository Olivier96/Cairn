// Editing properties directly in reading view.
const { playwright, openDemo, fileText, shot } = require('./helpers.cjs');

module.exports = async (t) => {
  const browser = await playwright().chromium.launch();
  const { page, errors } = await openDemo(browser);
  const reading = () => page.locator('.view-markdown:not([hidden]) .markdown-reading-view');
  const row = (key) => reading().locator(`.reading-properties .metadata-property[data-property-key="${key}"]`);
  const mode = () => page.evaluate(() => window.cairn.workspace.activeLeaf.view.mode);
  const note = 'Projects/Website relaunch.md';
  const fm = async () => (await fileText(page, note)).split('---')[1];

  await page.evaluate(async (p) => {
    await window.cairn.workspace.openFile(p);
    window.cairn.workspace.activeLeaf.view.setMode('reading');
  }, note);
  await page.waitForTimeout(800);
  t.check('reading view shows the editable properties', (await reading().locator('.reading-properties .metadata-property').count()) === 4);
  t.check('the note body still renders below them', (await reading().locator('.callout').count()) === 1);

  // Text value
  const status = row('status').locator('input.metadata-input');
  await status.click();
  await status.fill('paused');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(900);
  t.check('editing a text property saves it', /status: paused/.test(await fm()));
  t.check('…and stays in reading view', (await mode()) === 'reading');
  t.check('…with the new value shown', (await row('status').locator('input.metadata-input').inputValue()) === 'paused');

  // List chips: add two, keep focus between them
  await row('tags').locator('.multi-select-input').click();
  await page.keyboard.type('work');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  await page.keyboard.type('later');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(900);
  const tags = await fm();
  t.check('adding tags keeps focus for the next one', /work/.test(tags) && /later/.test(tags), tags);
  await row('tags').locator('.multi-select-pill', { hasText: 'later' }).locator('.multi-select-pill-remove').click();
  await page.waitForTimeout(900);
  t.check('removing a tag chip saves', !/later/.test(await fm()));

  // Date
  const due = row('due').locator('input[type="date"]');
  await due.fill('2027-02-01');
  await due.press('Enter');
  await page.waitForTimeout(900);
  t.check('changing a date saves it', /due: 2027-02-01/.test(await fm()));

  // Scroll position survives an edit
  await page.evaluate(() => (document.querySelector('.view-markdown:not([hidden]) .markdown-scroller').scrollTop = 40));
  const before = await page.evaluate(() => document.querySelector('.view-markdown:not([hidden]) .markdown-scroller').scrollTop);
  await row('status').locator('input.metadata-input').fill('active');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(900);
  const after = await page.evaluate(() => document.querySelector('.view-markdown:not([hidden]) .markdown-scroller').scrollTop);
  t.check('editing does not jump the page', before === after, `${before} -> ${after}`);
  await shot(page, 'reading-properties');

  // Add a property, make it a checkbox, tick it
  await reading().locator('.metadata-add-button').click();
  await page.keyboard.type('reviewed');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  await row('reviewed').locator('.metadata-property-icon').click();
  await page.locator('.menu-item', { hasText: 'Checkbox' }).click();
  await page.waitForTimeout(600);
  await row('reviewed').locator('input[type="checkbox"]').click();
  await page.waitForTimeout(900);
  t.check('add property, change type, tick checkbox', /reviewed: true/.test(await fm()), await fm());

  // Edit as YAML jumps into the editor at that property
  await row('due').locator('.metadata-property-icon').click();
  await page.locator('.menu-item', { hasText: 'Edit as YAML' }).click();
  await page.waitForTimeout(500);
  const line = await page.evaluate(() => { const ed = window.cairn.workspace.activeLeaf.view.editor; return ed.state.doc.lineAt(ed.state.selection.main.head).text; });
  t.check('"Edit as YAML" opens the editor at that property', (await mode()) !== 'reading' && line.startsWith('due:'), `${await mode()} / ${line}`);

  // "Add file property" on a note without properties, from reading view
  await page.evaluate(async () => {
    const f = await window.cairn.vault.create('Plain note.md', '# Plain\n\nNo properties yet.\n');
    await window.cairn.workspace.openFile(f.path);
    window.cairn.workspace.activeLeaf.view.setMode('reading');
  });
  await page.waitForTimeout(500);
  await page.evaluate(() => window.cairn.commands.run('add-property'));
  await page.waitForTimeout(500);
  await page.keyboard.type('stage');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  await page.keyboard.type('draft');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(900);
  const plain = await fileText(page, 'Plain note.md');
  t.check('"Add file property" works in reading view', plain.startsWith('---\nstage: draft\n---\n# Plain') && (await mode()) === 'reading', JSON.stringify(plain));

  t.check('no errors in the console', errors.length === 0, errors.join(' | '));
  await browser.close();
};
