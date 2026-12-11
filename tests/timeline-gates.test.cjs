// Timeline redesign: timelines by folder, milestones as gates with tasks before and after, deliverables.
const { playwright, openDemo, fileText, command, shot } = require('./helpers.cjs');

module.exports = async (t) => {
  const browser = await playwright().chromium.launch();
  const { page, errors } = await openDemo(browser, { width: 1500, height: 950 });
  const fm = async (p) => ((await fileText(page, p)) ?? '').split('---')[1] ?? '';
  const view = '.view-timeline:not([hidden])';
  const lane = (p) => page.locator(`${view} .tl-lane[data-lane="${p}"]`);
  const panel = page.locator(`${view} .tl-panel`);
  const tabs = page.locator(`${view} .tl-tabs`);
  const settle = () => page.waitForTimeout(450);
  const busy = () => page.waitForTimeout(700);

  await page.evaluate(async () => {
    const v = window.cairn.vault;
    await v.create('G1/Orion.md', '# Orion\n');
    await v.create('G2/Vega.md', '# Vega\n');
    await v.create('G1/Gate A.md', '---\ntags: [milestone]\nproject: "[[Orion]]"\ndate: 2033-03-10\n---\nIntro.\n\n## Done when\n\n- Thing one\n');
    await v.create('G1/Build up.md', '---\ntags: [phase]\nproject: "[[Orion]]"\nstart: 2033-01\nend: "[[Gate A]]"\n---\n');
    await v.create('G1/Spec.md', '---\ntags: [deliverable]\nproject: "[[Orion]]"\ndue: 2033-04-20\nstatus: drafting\nfor: The board\nafter: "[[Gate A]]"\n---\n');
    await v.create('G2/Gate B.md', '---\ntags: [milestone]\nproject: "[[Vega]]"\ndate: 2033-05-01\n---\n');
    await v.create('Elsewhere/Loose.md', '---\ntags: [milestone]\nproject: "[[Vega]]"\ntimeline: G2\ndate: 2033-06-01\n---\n');
    await v.create('TaskNotes/Tasks/Need one.md', '---\ntitle: Need one\nstatus: open\npriority: normal\ndue: 2033-03-01\nbefore: "[[Gate A]]"\ntags: [task]\n---\n');
    await v.create('TaskNotes/Tasks/Wait one.md', '---\ntitle: Wait one\nstatus: open\npriority: normal\nafter: "[[Gate A]]"\ntags: [task]\n---\n');
    window.cairn.layout.right.setCollapsed(true);
  });
  await command(page, 'open-timeline');
  await page.waitForTimeout(500);
  await page.evaluate(() => window.cairn.workspace.activeLeaf.view.setState({ type: 'timeline', state: { year: 2033, month: 0, months: 12 } }));
  await settle();

  // ---------------------------------------------------------------- timelines from folders
  const model = await page.evaluate(() => {
    const d = window.cairn.workspace.activeLeaf.view.data;
    const tl = (k) => d.timelines.find((x) => x.key === k);
    return {
      keys: d.timelines.map((x) => x.key),
      colors: d.timelines.map((x) => x.color),
      loose: d.byPath.get('Elsewhere/Loose.md')?.timeline,
      g1Folder: tl('g1')?.folder,
      needed: d.byPath.get('G1/Gate A.md').needed.map((x) => x.title),
      waiting: d.byPath.get('G1/Gate A.md').waiting.map((x) => `${x.title}:${x.waiting}`),
      doneWhen: d.byPath.get('G1/Gate A.md').doneWhen,
      spec: (({ type, status, waiting, forWhom }) => ({ type, status, waiting, forWhom }))(d.byPath.get('G1/Spec.md')),
    };
  });
  t.check('each top-level folder is a timeline of its own', model.keys.includes('g1') && model.keys.includes('g2') && model.g1Folder === 'G1', JSON.stringify(model.keys));
  t.check('every timeline gets a colour, cycled from the palette', model.colors.length === model.keys.length && model.colors.every(Boolean) && new Set(model.colors.slice(0, 4)).size === Math.min(4, model.colors.length), JSON.stringify(model.colors));
  t.check('timeline: in a note moves it to another timeline', model.loose === 'g2', model.loose);
  t.check('before: and after: tie tasks to a milestone', JSON.stringify(model.needed) === '["Need one"]' && JSON.stringify(model.waiting) === '["Wait one:true"]', JSON.stringify(model));
  t.check('bullets under "Done when" are what passing means', JSON.stringify(model.doneWhen) === '["Thing one"]');
  t.check('a #deliverable note is a deliverable with a status and who it is for', model.spec.type === 'deliverable' && model.spec.status === 'drafting' && model.spec.waiting === true && model.spec.forWhom === 'The board', JSON.stringify(model.spec));

  t.check('tabs show All and one per timeline', (await tabs.locator('.tl-tl-tab').count()) === model.keys.length + 1 && (await tabs.locator('.tl-tl-tab', { hasText: 'G1' }).count()) === 1);
  t.check('the All view groups lanes by timeline', (await page.locator(`${view} .tl-group`).count()) === model.keys.length && (await page.locator(`${view} .tl-group-head`, { hasText: 'G1' }).count()) === 1);

  // ---------------------------------------------------------------- folded tasks
  const orion = lane('G1/Orion.md');
  const gate = orion.locator('.tl-ms[data-path="G1/Gate A.md"]');
  t.check('tasks start folded under their milestone', (await orion.locator('.tl-task').count()) === 0 && /2 tasks/.test(await gate.locator('.tl-ms-tasks').innerText()), await gate.innerText());
  await gate.locator('.tl-ms-tasks').click();
  await settle();
  t.check('clicking the count opens that milestone\'s tasks', (await orion.locator('.tl-task').count()) === 2 && (await orion.locator('.tl-task.is-waiting').count()) === 1, await orion.locator('.tl-task').count());
  await gate.locator('.tl-ms-tasks').click();
  await settle();
  t.check('…and clicking it again folds them', (await orion.locator('.tl-task').count()) === 0);
  const allTasks = tabs.locator('.tl-toggle', { hasText: 'All tasks' });
  await allTasks.click();
  await settle();
  t.check('"All tasks" opens every task', (await allTasks.getAttribute('aria-checked')) === 'true' && (await orion.locator('.tl-task').count()) === 2);
  await allTasks.click();
  await settle();
  t.check('the phase is a tint over its months', (await orion.locator('.tl-phase-tint').count()) === 1);
  t.check('a deliverable sits on its due day', (await orion.locator('.tl-out[data-path="G1/Spec.md"]').count()) === 1 && ((await orion.locator('.tl-out[data-path="G1/Spec.md"]').getAttribute('class')) ?? '').includes('is-waiting'));
  await shot(page, 'timeline-gates');

  // ---------------------------------------------------------------- fold timelines, pick one
  await tabs.locator('.tl-fold-all').click();
  await settle();
  t.check('"Fold timelines" folds every group to a strip of markers', (await page.locator(`${view} .tl-group-strip`).count()) === model.keys.length && (await page.locator(`${view} .tl-marker[data-path="G1/Gate A.md"]`).count()) === 1 && (await page.locator(`${view} .tl-lane`).count()) === 0);
  await tabs.locator('.tl-fold-all').click();
  await settle();
  await tabs.locator('.tl-tl-tab', { hasText: 'G2' }).click();
  await settle();
  t.check('a timeline tab shows only that timeline', (await lane('G2/Vega.md').count()) === 1 && (await orion.count()) === 0 && (await page.locator(`${view} .tl-group`).count()) === 0 && (await lane('G2/Vega.md').locator('.tl-ms').count()) === 2);
  await tabs.locator('.tl-tl-tab', { hasText: 'G1' }).click();
  await settle();
  t.check('it says what in this timeline is still waiting for a milestone', /1 task and 1 deliverable waiting/.test(await tabs.locator('.tl-waiting').innerText()), await tabs.locator('.tl-waiting').innerText().catch(() => ''));

  // ---------------------------------------------------------------- the gate's panel
  await gate.click();
  await settle();
  t.check('selecting a milestone opens its tasks too', (await orion.locator('.tl-task').count()) === 2);
  t.check('the panel lists what passing means', (await panel.locator('.tl-done-when li').allInnerTexts()).join('|') === 'Thing one');
  const crit = panel.locator('input[aria-label="Add to Done when"]');
  await crit.fill('Thing two');
  await crit.press('Enter');
  await busy();
  t.check('adding to "Done when" writes a bullet in the note', /## Done when\n\n- Thing one\n- Thing two\n/.test((await fileText(page, 'G1/Gate A.md')) ?? ''), await fileText(page, 'G1/Gate A.md'));
  t.check('"Needed to pass it" counts the tasks before it', (await panel.locator('.tl-panel-label', { hasText: 'Needed to pass it' }).innerText()).toLowerCase().includes('0 of 1 done'));
  await panel.locator('input[type="checkbox"][aria-label="Need one"]').click();
  await busy();
  t.check('ticking a needed task there completes it', /status: (done|completed)/.test(await fm('TaskNotes/Tasks/Need one.md')), await fm('TaskNotes/Tasks/Need one.md'));
  await panel.locator('button', { hasText: 'Mark as passed' }).click();
  await busy();
  t.check('"Mark as passed" opens the gate for what waits on it', /status: passed/.test(await fm('G1/Gate A.md')) && (await orion.locator('.tl-task.is-waiting').count()) === 0 && !((await orion.locator('.tl-out[data-path="G1/Spec.md"]').getAttribute('class')) ?? '').includes('is-waiting'));
  await panel.locator('button', { hasText: 'Not passed after all' }).click();
  await busy();

  // ---------------------------------------------------------------- a task's panel, and the soft block
  await orion.locator('.tl-task[data-path="TaskNotes/Tasks/Wait one.md"]').click();
  await settle();
  t.check('clicking a task opens it in the panel', (await panel.locator('.tl-panel-title').innerText()) === 'Wait one');
  await panel.locator('select[aria-label="Status"]').selectOption('in-progress');
  await settle();
  const dialog = page.locator('.modal', { hasText: 'Start it anyway?' });
  t.check('starting a task that waits asks first', (await dialog.count()) === 1);
  await dialog.locator('button', { hasText: 'Start anyway' }).click();
  await busy();
  t.check('…and starts it when you say so', /status: in-progress/.test(await fm('TaskNotes/Tasks/Wait one.md')), await fm('TaskNotes/Tasks/Wait one.md'));
  await panel.locator('.tl-switch button', { hasText: 'Needed for it' }).click();
  await busy();
  const moved = await fm('TaskNotes/Tasks/Wait one.md');
  t.check('a task can switch from waiting to needed', /before: ["']\[\[Gate A\]\]["']/.test(moved) && !/after:/.test(moved), moved);

  // ---------------------------------------------------------------- a deliverable's panel
  await orion.locator('.tl-out[data-path="G1/Spec.md"]').click();
  await settle();
  await panel.locator('.tl-out-steps button', { hasText: 'Submitted' }).click();
  await busy();
  t.check('a deliverable\'s status is set from the panel', /status: submitted/.test(await fm('G1/Spec.md')), await fm('G1/Spec.md'));
  await panel.locator('select[aria-label="Waits for"]').selectOption('');
  await busy();
  t.check('…and it can stop waiting for its milestone', !/after:/.test(await fm('G1/Spec.md')), await fm('G1/Spec.md'));

  // ---------------------------------------------------------------- agenda and feed show tasks
  await page.locator(`${view} .tl-views button`, { hasText: 'Agenda' }).click();
  await settle();
  const agenda = page.locator(`${view} .tl-agenda`);
  t.check('the agenda lists tasks with the milestones', (await agenda.locator('.tl-agenda-row.is-task').count()) === 2 && (await agenda.locator('.tl-agenda-row[data-path="G1/Spec.md"]').count()) === 1);
  await tabs.locator('.tl-kind', { hasText: 'Tasks' }).click();
  await settle();
  t.check('kind chips hide what you don\'t want', (await agenda.locator('.tl-agenda-row.is-task').count()) === 0 && (await agenda.locator('.tl-agenda-row[data-path="G1/Gate A.md"]').count()) === 1);
  await tabs.locator('.tl-kind', { hasText: 'Tasks' }).click();
  await settle();
  await page.locator(`${view} .tl-views button`, { hasText: 'Feed' }).click();
  await settle();
  const feed = page.locator(`${view} .tl-feed`);
  t.check('the feed shows the deliverable and the tasks', (await feed.locator('.tl-feed-item[data-path="G1/Spec.md"]').count()) === 1 && /Needed to pass it/.test(await feed.locator('.tl-feed-item[data-path="G1/Gate A.md"]').innerText()), await feed.innerText());

  // ---------------------------------------------------------------- new items land in the timeline's folder
  await page.locator(`${view} .tl-views button`, { hasText: 'Lanes' }).click();
  await settle();
  await page.locator(`${view} .tl-toolbar button`, { hasText: 'New' }).click();
  await page.locator('.menu-item', { hasText: 'New deliverable' }).click();
  await page.locator('.tl-new-modal input[aria-label="Name"]').fill('Paper');
  await page.locator('.tl-new-modal input[aria-label="Project"]').fill('Orion');
  await page.locator('.tl-new-modal input[aria-label="When"]').fill('2033-09');
  t.check('the form starts on the timeline you are looking at', (await page.locator('.tl-new-modal select[aria-label="Timeline"]').inputValue()) === 'g1');
  await page.locator('.tl-new-modal button', { hasText: 'Create' }).click();
  await page.waitForFunction(() => window.cairn.vault.getFile('G1/Paper.md'), null, { timeout: 5000 }).catch(() => {});
  await settle();
  const paper = await fm('G1/Paper.md');
  t.check('a new deliverable is a note in that timeline\'s folder', /tags: \[deliverable\]/.test(paper) && /due: 2033-09/.test(paper) && /status: planned/.test(paper), paper);

  // ---------------------------------------------------------------- colour of a timeline
  await page.evaluate(async () => {
    const app = window.cairn;
    app.settings.timeline = { ...(app.settings.timeline ?? {}), colors: { g1: '#1fa8c4' } };
    app.emit('settings-changed');
  });
  await settle();
  const hue = await page.locator(`${view} .tl-tl-tab`, { hasText: 'G1' }).evaluate((el) => el.style.getPropertyValue('--tl-hue'));
  t.check('a timeline\'s colour can be changed in the settings', hue === '#1fa8c4', hue);
  t.check('nothing was written to .obsidian', !(await page.evaluate(() => window.cairn.vault.getFiles?.().some((f) => f.path.startsWith('.obsidian/') && f.stat?.mtime > Date.now() - 600000)) ?? false));

  // ---------------------------------------------------------------- a new timeline, made from the timeline
  await page.locator(`${view} .tl-toolbar button`, { hasText: 'New' }).click();
  await page.locator('.menu-item', { hasText: 'New timeline' }).click();
  const tlModal = page.locator('.tl-new-timeline');
  const tlName = tlModal.locator('input[aria-label="Name"]');
  await tlName.fill('g1');
  t.check('a new timeline can\'t take the name of one that exists', (await tlModal.locator('.tl-panel-note').innerText()).includes('already a timeline called G1') && (await tlModal.locator('button', { hasText: 'Create' }).isDisabled()));
  await tlName.fill('Bad/Name');
  t.check('…or a name that can\'t be a folder', await tlModal.locator('button', { hasText: 'Create' }).isDisabled());
  const huesBefore = await page.evaluate(() => Object.fromEntries(window.cairn.workspace.activeLeaf.view.data.timelines.map((x) => [x.key, x.color])));
  await tlName.fill('Ga');
  await tlName.press('Enter');
  await busy();
  const huesAfter = await page.evaluate(() => Object.fromEntries(window.cairn.workspace.activeLeaf.view.data.timelines.map((x) => [x.key, x.color])));
  t.check('a new timeline leaves the colours of the others as they were', Object.keys(huesBefore).every((k) => huesAfter[k] === huesBefore[k]) && !!huesAfter.ga, JSON.stringify({ huesBefore, huesAfter }));
  await tabs.locator('.tl-tl-tab', { hasText: 'Ga' }).click({ button: 'right' });
  await page.locator('.menu-item', { hasText: 'Remove this timeline' }).click();
  await busy();
  await page.locator(`${view} .tl-toolbar button`, { hasText: 'New' }).click();
  await page.locator('.menu-item', { hasText: 'New timeline' }).click();
  await tlName.fill('G3');
  await tlName.press('Enter');
  await busy();
  const g3 = await page.evaluate(() => {
    const v = window.cairn.workspace.activeLeaf.view;
    return { folder: window.cairn.vault.isFolder('G3'), tab: v.timeline, saved: JSON.stringify(window.cairn.settings.timeline.timelines ?? []) };
  });
  t.check('"New timeline" makes a top-level folder and opens its tab', g3.folder && g3.tab === 'g3' && g3.saved.includes('G3'), JSON.stringify(g3));
  t.check('the empty timeline invites its first item', (await page.locator(`${view} .tl-empty-title`).innerText()).includes('Nothing on G3 yet') && (await tabs.locator('.tl-tl-tab.is-active').innerText()).includes('G3'));
  await page.locator(`${view} .tl-empty button`, { hasText: 'New milestone' }).click();
  await page.locator('.tl-new-modal input[aria-label="Name"]').fill('First gate');
  await page.locator('.tl-new-modal input[aria-label="When"]').fill('2033-02');
  t.check('the form starts on the new timeline', (await page.locator('.tl-new-modal select[aria-label="Timeline"]').inputValue()) === 'g3');
  await page.locator('.tl-new-modal button', { hasText: 'Create' }).click();
  await page.waitForFunction(() => window.cairn.vault.getFile('G3/First gate.md'), null, { timeout: 5000 }).catch(() => {});
  await busy();
  t.check('its first milestone is saved in its folder and shows on it', /tags: \[milestone\]/.test(await fm('G3/First gate.md')) && (await page.locator(`${view} .tl-ms[data-path="G3/First gate.md"]`).count()) === 1, await fm('G3/First gate.md'));
  await tabs.locator('.tl-tl-add').click();
  await page.locator('.tl-new-timeline input[aria-label="Name"]').fill('Spare');
  await page.locator('.tl-new-timeline button', { hasText: 'Create' }).click();
  await busy();
  await tabs.locator('.tl-tl-tab', { hasText: 'Spare' }).click({ button: 'right' });
  await page.locator('.menu-item', { hasText: 'Remove this timeline' }).click();
  await busy();
  const spare = await page.evaluate(() => ({ folder: window.cairn.vault.isFolder('Spare'), saved: JSON.stringify(window.cairn.settings.timeline.timelines ?? []) }));
  t.check('an empty timeline can be removed again, with its empty folder', !spare.folder && !spare.saved.includes('Spare') && (await tabs.locator('.tl-tl-tab', { hasText: 'Spare' }).count()) === 0, JSON.stringify(spare));
  await tabs.locator('.tl-tl-tab', { hasText: 'G3' }).click({ button: 'right' });
  t.check('…but not one with something on it', (await page.locator('.menu-item', { hasText: 'Remove this timeline' }).count()) === 0);
  await page.keyboard.press('Escape');
  await settle();

  // ---------------------------------------------------------------- the Tasks view knows about gates
  await page.evaluate(() => window.cairn.vault.create('TaskNotes/Tasks/Wait two.md', '---\ntitle: Wait two\nstatus: open\npriority: normal\nafter: "[[Gate B]]"\ntags: [task]\n---\n'));
  await command(page, 'open-tasks');
  await page.waitForTimeout(600);
  const tv = page.locator('.view-tasks:not([hidden])');
  const row = tv.locator('.task-row[data-path="TaskNotes/Tasks/Wait two.md"]');
  t.check('the Tasks view marks a task that waits for a milestone', (await row.locator('.task-waiting').innerText()).includes('Waiting for Gate B'), await row.innerText().catch(() => ''));
  await row.locator('.task-status-chip').click();
  await settle();
  const ask = page.locator('.modal', { hasText: 'Start it anyway?' });
  t.check('…and asks before starting it', (await ask.count()) === 1);
  await ask.locator('button', { hasText: 'Cancel' }).click();
  await busy();
  t.check('Cancel leaves it as it was', /status: open/.test(await fm('TaskNotes/Tasks/Wait two.md')), await fm('TaskNotes/Tasks/Wait two.md'));
  await tv.locator('.tasks-menu-btn[title="Group by"]').click();
  await page.locator('.menu-item', { hasText: 'Timeline' }).click();
  await settle();
  t.check('tasks can be grouped by timeline', (await tv.locator('.task-group-header', { hasText: 'G2' }).count()) === 1 && (await tv.locator('.task-group-header', { hasText: 'Not on a timeline' }).count()) === 1, (await tv.innerText()).slice(0, 300));

  t.check('no errors in the console', errors.length === 0, errors.join(' | '));
  await browser.close();
};
