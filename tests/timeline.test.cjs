// Timeline: rough-to-exact dates, periods, phases with steps, the detail panel, agenda and embeds.
const { playwright, openDemo, fileText, command, shot } = require('./helpers.cjs');

module.exports = async (t) => {
  const browser = await playwright().chromium.launch();
  const { page, errors } = await openDemo(browser, { width: 1500, height: 950 });
  const fm = async (p) => ((await fileText(page, p)) ?? '').split('---')[1] ?? '';
  const ms = (name) => page.locator(`.view-timeline:not([hidden]) .tl-ms[data-path="TL/${name}.md"]`);
  const lane = page.locator('.view-timeline:not([hidden]) .tl-lane[data-lane="TL/Apollo.md"]');
  const panel = page.locator('.view-timeline:not([hidden]) .tl-panel');
  const settle = () => page.waitForTimeout(450);

  await page.evaluate(async () => {
    const v = window.cairn.vault;
    await v.create('TL/Apollo.md', '# Apollo\n');
    const ms = (name, body) => v.create(`TL/${name}.md`, `---\ntags: [milestone]\nproject: "[[Apollo]]"\n${body}---\n`);
    await ms('Exact day', 'date: 2031-03-19\n');
    await ms('Rough month', 'date: 2031-06\n');
    await ms('Rough quarter', 'date: 2031-Q3\n');
    await ms('Late period', 'start: 2031-08\nend: 2031-08-31\n');
    await ms('Week one', 'date: 2031-W02\n');
    await ms('Undated one', '');
    await ms('Bad date', 'date: next spring\n');
    await v.create('TL/Design phase.md', '---\ntags: [phase]\nproject: "[[Apollo]]"\nstart: 2031-01\nend: 2031-03-19\n---\nIntro text.\n\n## Track\n\n- [x] 2031-01 Moodboard\n- [ ] 2031-02 Wireframes\n- [ ] Visual round\n- [ ] [[Exact day]]\n\n## Notes\n\n- not a step\n');
    await v.create('TaskNotes/Tasks/TL task.md', '---\ntitle: TL task\nstatus: open\npriority: normal\nprojects: ["[[Rough month]]"]\ntags: [task]\n---\n');
    window.cairn.layout.right.setCollapsed(true);
  });
  await command(page, 'open-timeline');
  await page.waitForTimeout(500);
  t.check('the timeline opens on the year with upcoming items', (await page.evaluate(() => window.cairn.workspace.activeLeaf.view.type)) === 'timeline' && (await page.locator('.tl-lane').count()) >= 2);
  await page.evaluate(() => window.cairn.workspace.activeLeaf.view.setState({ type: 'timeline', state: { year: 2031, month: 0, months: 12 } }));
  await settle();

  // ---------------------------------------------------------------- how dates are drawn
  t.check('a project gets its own lane', (await lane.count()) === 1 && (await lane.locator('.tl-lane-name').innerText()) === 'Apollo');
  const cls = async (name) => (await ms(name).getAttribute('class')) ?? '';
  t.check('an exact day is a diamond', (await cls('Exact day')).includes('is-day'));
  t.check('a month and a quarter are rough bars', (await cls('Rough month')).includes('is-rough') && (await ms('Rough month').getAttribute('data-precision')) === 'month' && (await ms('Rough quarter').getAttribute('data-precision')) === 'quarter');
  t.check('ISO weeks are understood', (await ms('Week one').getAttribute('data-precision')) === 'week');
  t.check('a period with a rough start fades in and keeps a firm end', (await cls('Late period')).includes('is-period') && (await ms('Late period').locator('.tl-part-start').count()) === 1 && (await ms('Late period').locator('.tl-part-core').count()) === 1);
  const x = async (name) => (await ms(name).boundingBox()).x;
  t.check('items sit in date order along the year', (await x('Week one')) < (await x('Exact day')) && (await x('Exact day')) < (await x('Rough month')) && (await x('Rough month')) < (await x('Rough quarter')));
  t.check('no-date and unreadable dates wait in the "No date yet" tray', (await lane.locator('.tl-chip').count()) === 2 && (await lane.locator('.tl-chip', { hasText: 'Bad date' }).getAttribute('title')).includes('next spring'));
  t.check('a phase is a bar with a dot per step of its own', (await lane.locator('.tl-phase').count()) === 1 && (await lane.locator('.tl-step').count()) === 3 && (await lane.locator('.tl-step.is-done').count()) === 1);
  const model = await page.evaluate(() => {
    const d = window.cairn.workspace.activeLeaf.view.data;
    const phase = d.byPath.get('TL/Design phase.md');
    return { steps: phase.steps.length, linked: d.byPath.get('TL/Exact day.md').phasePath, tasks: d.byPath.get('TL/Rough month.md').tasksTotal };
  });
  t.check('only bullets under "Track" count as steps', model.steps === 4, model.steps);
  t.check('a bullet that links a milestone ties it to the phase', model.linked === 'TL/Design phase.md');
  t.check('tasks that link a milestone count toward it', model.tasks === 1);
  await shot(page, 'timeline-lanes');

  // ---------------------------------------------------------------- sharpening a date in the panel
  await ms('Rough month').click();
  await settle();
  t.check('clicking a milestone opens its details', (await panel.locator('.tl-panel-title').innerText()) === 'Rough month' && (await panel.locator('.tl-when-text').innerText()).includes('June 2031'));
  const how = (label) => panel.locator('.tl-when > .tl-switch button', { hasText: label });
  await how('Day').click();
  await settle();
  t.check('"Day" turns a rough month into an exact day', /date: 2031-06-\d\d/.test(await fm('TL/Rough month.md')), await fm('TL/Rough month.md'));
  const dateInput = panel.locator('.tl-when-editor input[type="date"]');
  await dateInput.fill('2031-06-20');
  await dateInput.dispatchEvent('change');
  await settle();
  t.check('picking a day saves it and draws a diamond', /date: 2031-06-20/.test(await fm('TL/Rough month.md')) && (await cls('Rough month')).includes('is-day'));
  await how('Quarter').click();
  await settle();
  t.check('"Quarter" makes it rough again', /date: 2031-Q2/.test(await fm('TL/Rough month.md')));
  await how('No date').click();
  await settle();
  t.check('"No date" removes the date and parks it in the tray', !/date:/.test(await fm('TL/Rough month.md')) && (await lane.locator('.tl-chip').count()) === 3);
  const raw = panel.locator('.tl-raw');
  await raw.fill('2031-05..2031-05-20');
  await raw.dispatchEvent('change');
  await settle();
  const typed = await fm('TL/Rough month.md');
  t.check('typing a period writes start and end', /start: 2031-05\n/.test(typed) && /end: 2031-05-20/.test(typed) && !/date:/.test(typed) && (await cls('Rough month')).includes('is-period'), typed);
  await ms('Rough quarter').click();
  await settle();
  await how('Period').click();
  await settle();
  const period = await fm('TL/Rough quarter.md');
  t.check('"Period" keeps the rough start and adds an exact end', /start: 2031-Q3/.test(period) && /end: 2031-09-30/.test(period), period);

  // ---------------------------------------------------------------- reached, phase steps
  await ms('Exact day').click();
  await settle();
  await panel.locator('button', { hasText: 'Mark reached' }).click();
  await settle();
  t.check('"Mark reached" is saved in the note and shown', /status: reached/.test(await fm('TL/Exact day.md')) && (await cls('Exact day')).includes('is-reached'));
  await lane.locator('.tl-phase').click();
  await settle();
  t.check('a phase shows its track of steps', (await panel.locator('.tl-list-row.is-step').count()) === 4 && (await panel.locator('.tl-panel-label', { hasText: 'Track' }).innerText()).toLowerCase().includes('2 of 4'));
  await panel.locator('.tl-list-row.is-step', { hasText: 'Wireframes' }).locator('input').click();
  await settle();
  t.check('ticking a step ticks the bullet in the phase note', (await fileText(page, 'TL/Design phase.md')).includes('- [x] 2031-02 Wireframes'));
  const add = panel.locator('input[aria-label="Add a step"]');
  await add.fill('2031-03 Review round');
  await add.press('Enter');
  await settle();
  const phaseText = await fileText(page, 'TL/Design phase.md');
  t.check('adding a step appends a bullet to the track', /- \[ \] \[\[Exact day\]\]\n- \[ \] 2031-03 Review round\n\n## Notes/.test(phaseText), phaseText.split('## Track')[1]);

  // ---------------------------------------------------------------- dragging
  const week = await ms('Week one').boundingBox();
  await page.mouse.move(week.x + 6, week.y + week.height / 2);
  await page.mouse.down();
  await page.mouse.move(week.x + 50, week.y + week.height / 2, { steps: 5 });
  await page.mouse.move(week.x + 96, week.y + week.height / 2, { steps: 5 });
  await page.mouse.up();
  await settle();
  t.check('dragging a milestone moves its date and keeps it a week', /date: 2031-W(0[4-9]|1\d)/.test(await fm('TL/Week one.md')), await fm('TL/Week one.md'));
  const track = lane.locator('.tl-track');
  const tb = await track.boundingBox();
  await lane.locator('.tl-chip', { hasText: 'Undated one' }).dragTo(track, { targetPosition: { x: tb.width * 0.8, y: 8 } });
  await settle();
  t.check('dropping a no-date chip on the lane gives it that month', /date: 2031-(10|11)\n/.test(await fm('TL/Undated one.md')), await fm('TL/Undated one.md'));

  // ---------------------------------------------------------------- new milestone, agenda, embed
  await page.locator('.tl-toolbar button', { hasText: 'New' }).click();
  await page.locator('.menu-item', { hasText: 'New milestone' }).click();
  await page.locator('.tl-new-modal input[aria-label="Name"]').fill('Created one');
  await page.locator('.tl-new-modal input[aria-label="Project"]').fill('Apollo');
  await page.locator('.tl-new-modal input[aria-label="When"]').fill('2031-11');
  t.check('the form says how it read the date', (await page.locator('.tl-new-modal .tl-panel-note').innerText()).includes('November 2031'));
  await page.locator('.tl-new-modal button', { hasText: 'Create' }).click();
  await settle();
  const created = (await fileText(page, 'Milestones/Created one.md')) ?? '';
  t.check('a new milestone becomes a note with tag, project and date', /tags: \[milestone\]/.test(created) && created.includes('project: "[[Apollo]]"') && /date: 2031-11/.test(created) && (await page.locator('.tl-ms[data-path="Milestones/Created one.md"]').count()) === 1, created);

  await page.locator('.tl-toolbar .tl-switch button', { hasText: 'Agenda' }).click();
  await settle();
  const agenda = page.locator('.view-timeline:not([hidden]) .tl-agenda');
  const quarters = await agenda.locator('.tl-agenda-quarter').allInnerTexts();
  t.check('agenda groups the year by quarter, with a "No date yet" section', quarters.includes('Q1 2031') && quarters.includes('No date yet') && (await agenda.locator('.tl-agenda-row', { hasText: 'Exact day' }).count()) >= 1, quarters.join(', '));
  t.check('agenda lists dated phase steps too', (await agenda.locator('.tl-agenda-row.is-step', { hasText: 'Review round' }).count()) === 1);
  await shot(page, 'timeline-agenda');

  await page.evaluate(async () => {
    const f = await window.cairn.vault.create('TL/Embed.md', '# Embed\n\n```timeline\nproject: Apollo\nyear: 2031\n- [ ] 2031-Q4 Typed inline\n```\n\nAfter.\n');
    await window.cairn.workspace.openFile(f.path, { newTab: true });
    window.cairn.workspace.activeLeaf.view.setMode('reading');
  });
  await page.waitForTimeout(1200);
  const embed = page.locator('.view-markdown:not([hidden]) .markdown-reading-view .tl-embed');
  t.check('a timeline block in a note shows that project and typed-in milestones', (await embed.locator('.tl-lane').count()) === 2 && (await embed.locator('.tl-ms', { hasText: 'Typed inline' }).count()) === 1 && (await embed.locator('.tl-phase').count()) === 1);
  await shot(page, 'timeline-embed');

  t.check('no errors in the console', errors.length === 0, errors.join(' | '));
  await browser.close();
};
