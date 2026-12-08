// Bases (.base files, ```base blocks, embeds) and Mermaid diagrams.
const fs = require('fs');
const path = require('path');
const { playwright, openDemo, fileText, activePath, command, shot } = require('./helpers.cjs');

const LIBRARY = `filters:
  and:
    - file.hasTag("book")
    - 'file.inFolder("Books")'
formulas:
  ppr: price / rating
  label: 'if(rating >= 4, "great", "meh")'
properties:
  note.rating:
    displayName: Stars
views:
  - type: table
    name: All books
    order: [file.name, rating, price, formula.ppr, formula.label, status]
    sort:
      - property: rating
        direction: DESC
  - type: table
    name: Not done
    filters:
      or:
        - status == "reading"
        - status == "todo"
    groupBy:
      property: status
      direction: ASC
    order: [file.name, status]
  - type: cards
    name: Cards
    image: cover
    order: [file.name, rating]
  - type: list
    name: Cheap
    filters:
      not:
        - price > 15
    order: [file.name, price]
  - type: table
    name: Broken
    filters: 'foo(1)'
`;

module.exports = async (t) => {
  const browser = await playwright().chromium.launch();
  const { page, errors } = await openDemo(browser);
  const tbl = () => page.locator('.view-bases:not([hidden]) .bases-table');

  await page.evaluate(async (library) => {
    const v = window.cairn.vault;
    await v.create('Books/Dune.md', '---\ntags: [book, scifi]\nrating: 5\nprice: 10\nstatus: done\ncover: "[[cairn.svg]]"\n---\nLinks to [[Hub]].\n');
    await v.create('Books/Emma.md', '---\ntags: [book]\nrating: 4\nprice: 20\nstatus: reading\n---\n');
    await v.create('Books/Ulysses.md', '---\ntags: [book]\nrating: 2\nprice: 30\nstatus: todo\n---\n');
    await v.create('Elsewhere/Not a book.md', '---\ntags: [book]\nrating: 5\n---\n');
    await v.create('Books/Notes.md', '---\ntags: [note]\nrating: 5\n---\n');
    await v.create('Library.base', library);
    await v.create('Hub.md', '# Hub\n\n```base\nfilters: file.hasLink(this.file)\nviews:\n  - type: table\n    name: Linking here\n```\n\nEmbed:\n\n![[Library.base#Cheap]]\n\nScifi:\n\n```base\nfilters: file.hasTag("scifi")\nviews:\n  - type: list\n```\n');
  }, LIBRARY);

  // .base file view
  await page.evaluate(() => window.cairn.workspace.openFile('Library.base', { newTab: true }));
  await page.waitForTimeout(800);
  const names = () => page.locator('.view-bases:not([hidden]) .bases-table tbody tr:not(.bases-group-row) td:first-child').allInnerTexts();
  t.check('.base file opens in the bases view', (await page.evaluate(() => window.cairn.workspace.activeLeaf.view.type)) === 'bases');
  t.check('global filters: tag AND folder', JSON.stringify(await names()) === JSON.stringify(['Dune', 'Emma', 'Ulysses']), JSON.stringify(await names()));
  t.check('property displayName used as header', (await tbl().locator('th').allInnerTexts()).some((x) => x.startsWith('Stars')));
  const emma = await tbl().locator('tr[data-path="Books/Emma.md"] td').allInnerTexts();
  t.check('formula columns computed (price / rating, if())', emma[3] === '5' && emma[4] === 'great', JSON.stringify(emma));
  await shot(page, 'bases-table');

  // Header click sorts by price ascending
  await tbl().locator('th', { hasText: 'price' }).click();
  await page.waitForTimeout(200);
  t.check('clicking a header sorts by it', JSON.stringify(await names()) === JSON.stringify(['Dune', 'Emma', 'Ulysses']));
  await tbl().locator('th', { hasText: 'price' }).click();
  await page.waitForTimeout(200);
  t.check('clicking again reverses the sort', JSON.stringify(await names()) === JSON.stringify(['Ulysses', 'Emma', 'Dune']), JSON.stringify(await names()));

  // Grouped view with OR filter
  await page.locator('.view-bases:not([hidden]) .bases-tab', { hasText: 'Not done' }).click();
  await page.waitForTimeout(300);
  const groups = await page.locator('.view-bases:not([hidden]) .bases-group-label').allInnerTexts();
  t.check('OR filter + groupBy', JSON.stringify(groups) === JSON.stringify(['reading', 'todo']) && (await names()).length === 2, JSON.stringify(groups));

  // Cards
  await page.locator('.view-bases:not([hidden]) .bases-tab', { hasText: 'Cards' }).click();
  await page.waitForTimeout(500);
  t.check('cards view shows a card per note, with an image cover', (await page.locator('.view-bases:not([hidden]) .bases-card').count()) === 3 && (await page.locator('.view-bases:not([hidden]) .bases-card-cover img').count()) === 1);
  await shot(page, 'bases-cards');

  // List with NOT filter
  await page.locator('.view-bases:not([hidden]) .bases-tab', { hasText: 'Cheap' }).click();
  await page.waitForTimeout(300);
  t.check('NOT filter in a list view', JSON.stringify(await page.locator('.view-bases:not([hidden]) .bases-list li a.bases-file-link').allInnerTexts()) === JSON.stringify(['Dune']));

  // Unknown function
  await page.locator('.view-bases:not([hidden]) .bases-tab', { hasText: 'Broken' }).click();
  await page.waitForTimeout(300);
  t.check('unknown function shows an inline error', /Unknown function "foo\(\)"/.test(await page.locator('.view-bases:not([hidden]) .bases-error').innerText().catch(() => '')));

  // Edit a cell
  await page.locator('.view-bases:not([hidden]) .bases-tab', { hasText: 'All books' }).click();
  await page.waitForTimeout(300);
  await tbl().locator('tr[data-path="Books/Emma.md"] td[data-key="note.rating"]').dblclick();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('3');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(800);
  t.check('editing a cell updates the note property', /rating: 3/.test(await fileText(page, 'Books/Emma.md')));

  // Live update when a note changes
  await page.evaluate(() => window.cairn.vault.create('Books/Middlemarch.md', '---\ntags: [book]\nrating: 4\nprice: 12\nstatus: todo\n---\n'));
  await page.waitForTimeout(900);
  t.check('view refreshes when matching notes are added', (await names()).includes('Middlemarch'));

  // Code blocks with `this`, embeds
  await page.evaluate(() => window.cairn.workspace.openFile('Hub.md'));
  await page.waitForTimeout(1200);
  await page.evaluate(() => window.cairn.workspace.activeLeaf.view.setMode('reading'));
  await page.waitForTimeout(1200);
  const rv = page.locator('.view-markdown:not([hidden]) .markdown-reading-view');
  const containers = rv.locator('.bases-container');
  t.check('```base blocks and ![[x.base]] embed render in reading view', (await containers.count()) === 3, await containers.count());
  t.check('`this` refers to the embedding note', JSON.stringify(await containers.nth(0).locator('a.bases-file-link').allInnerTexts()) === JSON.stringify(['Dune']));
  const cheap = await rv.locator('.base-embed .bases-list li a.bases-file-link').allInnerTexts();
  t.check('embed picks the named view (#Cheap)', JSON.stringify(cheap) === JSON.stringify(['Dune', 'Middlemarch']), JSON.stringify(cheap));
  t.check('tag filter in a code block', JSON.stringify(await containers.nth(2).locator('a.bases-file-link').allInnerTexts()) === JSON.stringify(['Dune']));
  await shot(page, 'bases-embeds-reading');
  await page.evaluate(() => {
    const v = window.cairn.workspace.activeLeaf.view;
    v.setMode('live');
    v.editor.dispatch({ selection: { anchor: 0 } });
    v.editor.contentDOM.blur();
  });
  await page.waitForTimeout(1200);
  t.check('```base blocks render in Live Preview', (await page.locator('.view-markdown:not([hidden]) .markdown-source-view .bases-container').count()) >= 2);
  await shot(page, 'bases-livepreview');

  // New base command
  await command(page, 'new-base');
  await page.waitForTimeout(800);
  const newPath = await activePath(page);
  t.check('"Create new base" creates and opens Untitled.base', newPath === 'Untitled.base' && (await page.evaluate(() => window.cairn.workspace.activeLeaf.view.type)) === 'bases' && (await fileText(page, 'Untitled.base')).includes('views:'));

  // ---------------------------------------------------------------- mermaid
  await page.evaluate(async () => {
    await window.cairn.vault.create('Diagrams.md', '# Diagrams\n\n```mermaid\nflowchart LR\n  A[Start] --> B{Ok?}\n  B -->|yes| C[Done]\n  B -->|no| A\n```\n\n```mermaid\nsequenceDiagram\n  Alice->>Bob: Hi Bob\n  Bob-->>Alice: Hi Alice\n```\n\n```mermaid\nflowchart LR\n  A -->\n```\n\nEnd.\n');
    await window.cairn.workspace.openFile('Diagrams.md');
    const v = window.cairn.workspace.activeLeaf.view;
    v.editor.dispatch({ selection: { anchor: v.editor.state.doc.length } });
    v.editor.contentDOM.blur();
  });
  await page.waitForTimeout(2500);
  const lp = page.locator('.view-markdown:not([hidden]) .markdown-source-view');
  const rd = page.locator('.view-markdown:not([hidden]) .markdown-reading-view');
  if (!fs.existsSync(path.join(__dirname, '..', 'node_modules', 'mermaid', 'package.json'))) {
    // Built without the optional mermaid package (`npm run diagrams` adds it).
    console.log('    (mermaid not installed: checking the plain-code fallback instead)');
    t.check('without mermaid, diagrams stay plain code in Live Preview', (await lp.locator('.mermaid-block').count()) === 0 && (await lp.locator('.cm-line', { hasText: 'sequenceDiagram' }).count()) === 1);
    await page.evaluate(() => window.cairn.workspace.activeLeaf.view.setMode('reading'));
    await page.waitForTimeout(1000);
    t.check('without mermaid, diagrams stay plain code in reading view', (await rd.locator('.mermaid-block').count()) === 0 && (await rd.locator('pre code', { hasText: 'sequenceDiagram' }).count()) === 1);
    await shot(page, 'mermaid-missing-reading');
    t.check('no errors in the console', errors.length === 0, errors.join(' | '));
    await browser.close();
    return;
  }
  t.check('mermaid flowchart + sequence render as SVG in Live Preview', (await lp.locator('.mermaid-block svg').count()) === 2, await lp.locator('.mermaid-block svg').count());
  t.check('invalid diagram shows an inline error', (await lp.locator('.mermaid-error').count()) === 1);
  await shot(page, 'mermaid-livepreview');
  await page.evaluate(() => window.cairn.workspace.activeLeaf.view.setMode('reading'));
  await page.waitForTimeout(2500);
  t.check('mermaid renders in reading view', (await rd.locator('.mermaid-block svg').count()) === 2 && (await rd.locator('.mermaid-error').count()) === 1);
  const before = await rd.locator('.mermaid-block svg').first().innerHTML();
  await shot(page, 'mermaid-reading-dark');
  await page.evaluate(() => {
    window.cairn.settings.theme = 'light';
    document.body.classList.replace('theme-dark', 'theme-light');
    window.cairn.emit('settings-changed');
  });
  await page.waitForTimeout(2500);
  const after = await rd.locator('.mermaid-block svg').first().innerHTML().catch(() => '');
  t.check('theme change re-renders diagrams', after && after !== before);
  await shot(page, 'mermaid-reading-light');
  t.check('no stray mermaid elements left in the page', (await page.evaluate(() => document.querySelectorAll('body > [id^="dcairn-mermaid"], body > svg[id^="cairn-mermaid"]').length)) === 0);

  t.check('no errors in the console', errors.length === 0, errors.join(' | '));
  await browser.close();
};
