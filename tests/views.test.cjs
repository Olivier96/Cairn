// Graph, canvas, tasks, daily notes and templates.
const { playwright, openDemo, fileText, activePath, command, shot } = require('./helpers.cjs');

module.exports = async (t) => {
  const browser = await playwright().chromium.launch();
  const { page, errors } = await openDemo(browser);

  // Graph
  await page.keyboard.press('Control+g');
  await page.waitForTimeout(1500);
  const graph = await page.evaluate(() => {
    const v = window.cairn.workspace.activeLeaf.view;
    return { type: v.type, nodes: v.graph?.nodes.length ?? 0, links: v.graph?.links.length ?? 0, colored: v.graph?.nodes.filter((n) => n.color).length ?? 0 };
  });
  t.check('graph view shows notes and links', graph.type === 'graph' && graph.nodes >= 8 && graph.links >= 5, JSON.stringify(graph));
  t.check('graph color groups from .obsidian/graph.json applied', graph.colored >= 2, graph.colored);
  await shot(page, 'views-graph');

  // Canvas
  await page.evaluate(() => window.cairn.workspace.openFile('Canvas/Project map.canvas', { newTab: true }));
  await page.waitForTimeout(1200);
  const cv = page.locator('.view-canvas:not([hidden])');
  t.check('canvas renders cards and connections', (await cv.locator('.canvas-node').count()) === 6 && (await cv.locator('.canvas-edge').count()) >= 3);
  const before = JSON.parse(await fileText(page, 'Canvas/Project map.canvas')).nodes.find((n) => n.id === 'n5');
  const box = await cv.locator('.canvas-node[data-id="n5"]').boundingBox();
  await page.mouse.move(box.x + 30, box.y + 15);
  await page.mouse.down();
  await page.mouse.move(box.x + 130, box.y + 95, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(1200);
  const after = JSON.parse(await fileText(page, 'Canvas/Project map.canvas')).nodes.find((n) => n.id === 'n5');
  t.check('dragging a card saves its new position', after.x !== before.x || after.y !== before.y, `${before.x},${before.y} -> ${after.x},${after.y}`);
  await shot(page, 'views-canvas');

  // Tasks
  await command(page, 'open-tasks');
  await page.waitForTimeout(800);
  const tv = page.locator('.view-tasks:not([hidden])');
  t.check('tasks view lists open tasks', (await tv.innerText()).includes('Review analytics setup'));
  await tv.locator('.task-row, [data-path]', { hasText: 'Review analytics setup' }).first().locator('.task-checkbox').first().click();
  await page.waitForTimeout(1000);
  const task = await fileText(page, 'TaskNotes/Tasks/Review analytics setup.md');
  t.check('completing a task rewrites its frontmatter', /status: done/.test(task) && /completedDate:/.test(task), task.split('\n').slice(0, 8).join(' / '));
  await shot(page, 'views-tasks');

  // Daily notes + templates
  await command(page, 'daily-tomorrow');
  await page.waitForTimeout(800);
  const daily = await activePath(page);
  t.check("tomorrow's daily note created in Daily/ from the template", /^Daily\/\d{4}-\d{2}-\d{2}\.md$/.test(daily ?? '') && (await fileText(page, daily)).includes('## Tasks'), daily);
  await page.evaluate(async () => {
    const f = await window.cairn.vault.create('Template target.md', '');
    await window.cairn.workspace.openFile(f.path);
  });
  await page.waitForTimeout(400);
  await command(page, 'insert-template');
  await page.waitForSelector('.prompt-input');
  await page.keyboard.type('Meeting');
  await page.waitForTimeout(200);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(1000);
  const tpl = await fileText(page, 'Template target.md');
  t.check('insert template fills {{title}} and {{date}}', tpl.includes('# Template target') && /date: \d{4}-\d{2}-\d{2}/.test(tpl), tpl.slice(0, 80));

  t.check('no errors in the console', errors.length === 0, errors.join(' | '));
  await browser.close();
};
