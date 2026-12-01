// Search syntax, find & replace, ```query blocks, note composer and block links.
const { playwright, openDemo, fileText, command, shot } = require('./helpers.cjs');

const FIXTURES = {
  'S/Alpha.md': '---\nstatus: active\ndue: 2026-12-10\ncount: 5\ntags: [proj]\n---\n# Alpha\n\nThe quick brown fox jumps.\nAnother line with apple and banana.\n\n## Second section\nCherry pie recipe here.\n- [ ] call Bob about apple\n- [x] buy milk\n\nOrder 2024-05-17 placed. #fruit/apple\n',
  'S/Beta.md': '---\nstatus: done\ndue: 2027-01-05\ncount: 12\n---\n# Beta\n\napple pie and\nbanana split\n\nZebra stripes.\n',
  'S/Gamma notes.md': 'Nothing about fruit here. Just zebra.\n',
  'S/Props only.md': '---\nkeyword: replaceme\n---\nBody text without it.\n',
  'S/Body.md': 'replaceme in body.\nalso replaceme twice replaceme\n',
};

module.exports = async (t) => {
  const browser = await playwright().chromium.launch();
  const { page, errors } = await openDemo(browser);
  await page.evaluate(async (files) => {
    for (const [p, c] of Object.entries(files)) await window.cairn.vault.create(p, c);
  }, FIXTURES);
  await page.keyboard.press('Control+Shift+F');
  await page.waitForTimeout(200);

  const search = async (q) => {
    await page.fill('.search-input', q);
    await page.waitForTimeout(350);
    return page.$$eval('.search-result', (els) => els.map((e) => e.dataset.path).filter((p) => p.startsWith('S/')).sort());
  };
  const expect = async (q, want) => {
    const got = await search(q);
    t.check(`search ${q}`, JSON.stringify(got) === JSON.stringify([...want].sort()), `got ${JSON.stringify(got)}`);
  };

  await expect('apple banana', ['S/Alpha.md', 'S/Beta.md']);
  await expect('apple OR zebra', ['S/Alpha.md', 'S/Beta.md', 'S/Gamma notes.md']);
  await expect('zebra -fruit', ['S/Beta.md']);
  await expect('(cherry OR zebra) -stripes', ['S/Alpha.md', 'S/Gamma notes.md']);
  await expect('"pie recipe"', ['S/Alpha.md']);
  await expect('gamma', ['S/Gamma notes.md']);
  await expect('file:gamma', ['S/Gamma notes.md']);
  await expect('path:S/B', ['S/Beta.md', 'S/Body.md']);
  await expect('tag:#fruit', ['S/Alpha.md']);
  await expect('tag:proj', ['S/Alpha.md']);
  await expect('line:(apple banana)', ['S/Alpha.md']);
  await expect('block:(apple banana)', ['S/Alpha.md', 'S/Beta.md']);
  await expect('section:(cherry milk)', ['S/Alpha.md']);
  await expect('section:(fox cherry)', []);
  await expect('task-todo:apple', ['S/Alpha.md']);
  await expect('task-done:apple', []);
  await expect('task-done:milk', ['S/Alpha.md']);
  await expect('[status:active]', ['S/Alpha.md']);
  await expect('[status] path:S', ['S/Alpha.md', 'S/Beta.md']);
  await expect('[due:<2027-01-01]', ['S/Alpha.md']);
  await expect('[count:>10]', ['S/Beta.md']);
  await expect('match-case:Zebra', ['S/Beta.md']);
  await expect('content:gamma', []);

  // Regex: right files, and the highlighted text is exactly the match.
  await expect('/\\d{4}-\\d{2}-\\d{2}/ path:S', ['S/Alpha.md', 'S/Beta.md']);
  const marks = await page.$$eval('.search-result[data-path="S/Alpha.md"] mark.search-match', (els) => els.map((e) => e.textContent));
  t.check('regex matches are highlighted at the right offsets', marks.includes('2024-05-17') && marks.includes('2026-12-10') && marks.every((m) => /^\d{4}-\d{2}-\d{2}$/.test(m)), JSON.stringify(marks));
  await search('/(/');
  t.check('invalid regex shows a clear error', (await page.$eval('.search-summary', (e) => e.classList.contains('is-error') && e.textContent))?.includes('Invalid regular expression'));
  await shot(page, 'search-results');

  // Find & replace: plain text, properties left alone by default.
  await page.click('.panel-header button[title="Find and replace"]');
  await search('replaceme');
  await page.fill('.search-replace .search-input', 'done');
  await page.click('.search-replace-all');
  await page.waitForSelector('.confirm-modal');
  const confirmText = await page.textContent('.confirm-modal p');
  t.check('replace confirmation shows counts and skipped properties', /3 matches in 1 file/.test(confirmText) && /1 match in properties/.test(confirmText), confirmText);
  await shot(page, 'search-replace-confirm');
  await page.click('.confirm-modal .btn.mod-warning');
  await page.waitForTimeout(500);
  t.check('replace all changed the note body', (await fileText(page, 'S/Body.md')) === 'done in body.\nalso done twice done\n');
  t.check('property-only matches untouched', (await fileText(page, 'S/Props only.md')).includes('keyword: replaceme'));

  // Regex replace with groups.
  await search('/(\\w+) pie/');
  await page.fill('.search-replace .search-input', '$1 tart');
  await page.click('.search-replace-all');
  await page.waitForSelector('.confirm-modal');
  await page.click('.confirm-modal .btn.mod-warning');
  await page.waitForTimeout(500);
  t.check('regex replace expands $1', (await fileText(page, 'S/Beta.md')).includes('apple tart and') && (await fileText(page, 'S/Alpha.md')).includes('Cherry tart recipe'));
  await page.click('.panel-header button[title="Find and replace"]');

  // ```query blocks (the query's own text doesn't count as a match).
  await page.evaluate(async () => {
    await window.cairn.vault.create('S/Query note.md', 'Before.\n\n```query\nzebra\n```\n\nAfter.\n');
    await window.cairn.workspace.openFile('S/Query note.md');
    const ed = window.cairn.workspace.activeLeaf.view.editor;
    ed.dispatch({ selection: { anchor: ed.state.doc.length } });
    ed.contentDOM.blur();
  });
  await page.waitForTimeout(800);
  const qResults = await page.$$eval('.view-markdown:not([hidden]) .query-result-title', (els) => els.map((e) => e.textContent));
  t.check('query block lists matching notes (Live Preview)', qResults.some((x) => x.includes('Beta')) && qResults.some((x) => x.includes('Gamma notes')) && !qResults.some((x) => x.includes('Query note')), JSON.stringify(qResults));
  await shot(page, 'search-query-block');
  await page.evaluate(() => window.cairn.workspace.activeLeaf.view.setMode('reading'));
  await page.waitForTimeout(600);
  t.check('query block renders in reading view', (await page.$$('.view-markdown:not([hidden]) .markdown-reading-view .query-result')).length >= 2);
  await page.evaluate(() => window.cairn.workspace.activeLeaf.view.setMode('live'));

  // Extract selection to a new note.
  await page.evaluate(async () => {
    await window.cairn.workspace.openFile('S/Body.md');
    const ed = window.cairn.workspace.activeLeaf.view.editor;
    ed.focus();
    ed.dispatch({ selection: { anchor: 0, head: 'done in body.'.length } });
  });
  await command(page, 'extract-selection');
  await page.waitForSelector('.prompt-modal input');
  await page.fill('.prompt-modal input', 'Extracted bit');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(1000);
  const extracted = await page.evaluate(() => window.cairn.vault.allFiles().find((f) => f.basename === 'Extracted bit')?.path);
  t.check('extract creates the new note with the selection', extracted && (await fileText(page, extracted)).startsWith('done in body.'), extracted);
  t.check('extract replaces the selection with a link', (await fileText(page, 'S/Body.md')).startsWith('[[Extracted bit]]'));

  // Merge a note into another; links follow.
  await page.evaluate(async () => {
    await window.cairn.vault.create('S/Merge src.md', '# Merge src\n\nUnique merged text. ^blk1\n');
    await window.cairn.vault.create('S/Linker.md', 'See [[Merge src]] and [[Merge src#^blk1|that bit]].\n');
    await window.cairn.workspace.openFile('S/Merge src.md');
  });
  await page.waitForTimeout(400);
  await command(page, 'merge-file');
  await page.waitForSelector('.prompt-input');
  await page.keyboard.type('Gamma notes');
  await page.waitForTimeout(200);
  await page.keyboard.press('Enter');
  await page.waitForSelector('.confirm-modal');
  await page.click('.confirm-modal .btn.mod-cta');
  await page.waitForTimeout(1200);
  const gamma = await fileText(page, 'S/Gamma notes.md');
  const linker = await fileText(page, 'S/Linker.md');
  t.check('merge appends the content to the target', gamma.includes('Unique merged text. ^blk1') && gamma.startsWith('Nothing about fruit'), gamma);
  t.check('merge rewrites links to the merged note', linker === 'See [[Gamma notes]] and [[Gamma notes#^blk1|that bit]].\n', linker);
  t.check('merged note moved out of the vault', (await page.evaluate(() => !window.cairn.vault.getFile('S/Merge src.md'))) && (await page.evaluate(() => window.cairn.workspace.getActiveFile()?.path)) === 'S/Gamma notes.md');
  await shot(page, 'composer-merged');

  // Copy link to block / heading.
  await page.evaluate(() => {
    window.__copied = [];
    navigator.clipboard.writeText = async (x) => { window.__copied.push(x); };
  });
  await page.evaluate(async () => {
    await window.cairn.workspace.openFile('S/Alpha.md');
    const ed = window.cairn.workspace.activeLeaf.view.editor;
    ed.focus();
    ed.dispatch({ selection: { anchor: ed.state.doc.toString().indexOf('quick brown') } });
  });
  await command(page, 'copy-block-link');
  await page.waitForTimeout(900);
  const copied = await page.evaluate(() => window.__copied.slice(-1)[0]);
  const alpha = await fileText(page, 'S/Alpha.md');
  const id = /\^([a-z0-9]{6})\]\]$/.exec(copied ?? '')?.[1];
  t.check('copy-block-link adds a ^id to the paragraph', !!id && alpha.includes(`Another line with apple and banana. ^${id}`), `${copied} | ${alpha.split('\n').slice(8, 10).join(' / ')}`);
  const resolves = await page.evaluate((id) => {
    const f = window.cairn.vault.resolveLink('Alpha', 'S/Linker.md');
    return !!f && window.cairn.vault.meta.get(f.path).blocks[id] != null;
  }, id);
  t.check('the copied block link resolves', copied === `[[Alpha#^${id}]]` && resolves, copied);
  await page.evaluate(() => {
    const ed = window.cairn.workspace.activeLeaf.view.editor;
    ed.dispatch({ selection: { anchor: ed.state.doc.toString().indexOf('## Second section') + 3 } });
  });
  await command(page, 'copy-block-embed');
  await page.waitForTimeout(300);
  t.check('on a heading it copies a heading embed', (await page.evaluate(() => window.__copied.slice(-1)[0])) === '![[Alpha#Second section]]');

  // Block autocomplete: [[Beta#^ lists blocks and adds an id to the chosen one.
  await page.evaluate(async () => {
    await window.cairn.workspace.openFile('S/Gamma notes.md');
    const ed = window.cairn.workspace.activeLeaf.view.editor;
    ed.focus();
    ed.dispatch({ selection: { anchor: ed.state.doc.length } });
  });
  await page.keyboard.type('\n[[Beta#^Zebra');
  await page.waitForSelector('.cm-tooltip-autocomplete li', { timeout: 3000 }).catch(() => {});
  const opts = await page.locator('.cm-tooltip-autocomplete li').allInnerTexts();
  t.check('[[Note#^ lists the note\'s blocks', opts.some((o) => o.includes('Zebra stripes.')), JSON.stringify(opts));
  await page.keyboard.press('Enter');
  await page.waitForTimeout(1200);
  const beta = await fileText(page, 'S/Beta.md');
  const gamma2 = await page.evaluate(() => window.cairn.workspace.activeLeaf.view.editor.state.doc.toString());
  const bid = /Zebra stripes\. \^([a-z0-9]{6})/.exec(beta)?.[1];
  t.check('choosing a block writes its ^id and inserts the link', !!bid && gamma2.includes(`[[Beta#^${bid}]]`), `${beta.split('\n').slice(-2).join(' / ')} | ${gamma2.split('\n').slice(-1)[0]}`);
  await shot(page, 'composer-block-link');

  t.check('no errors in the console', errors.length === 0, errors.join(' | '));
  await browser.close();
};
