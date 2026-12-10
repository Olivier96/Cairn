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

  // ---------------------------------------------------------------- stretching, and phases that end at a milestone
  const phase = lane.locator('.tl-phase[data-path="TL/Design phase.md"]');
  const drag = async (fromX, y, toX) => {
    await page.mouse.move(fromX, y);
    await page.mouse.down();
    await page.mouse.move((fromX + toX) / 2, y, { steps: 4 });
    await page.mouse.move(toX, y, { steps: 4 });
    await page.mouse.up();
    await settle();
  };
  const sunday = (s) => new Date(`${s}T00:00:00Z`).getUTCDay() === 0;
  let pb = await phase.boundingBox();
  t.check('bars get a handle on each end', (await phase.locator('.tl-edge.is-start').count()) === 1 && (await phase.locator('.tl-edge.is-end').count()) === 1);
  await phase.hover();
  await drag(pb.x + pb.width - 2, pb.y + pb.height / 2, pb.x + pb.width + 70);
  let endDate = /end: (2031-\d\d-\d\d)/.exec(await fm('TL/Design phase.md'))?.[1] ?? '';
  t.check('dragging an exact end stretches the bar, snapped to a week in the year view', endDate > '2031-04-01' && sunday(endDate) && /start: 2031-01\n/.test(await fm('TL/Design phase.md')), await fm('TL/Design phase.md'));

  const diamond = await ms('Exact day').locator('.tl-diamond').boundingBox();
  pb = await phase.boundingBox();
  await phase.hover();
  await drag(pb.x + pb.width - 2, pb.y + pb.height / 2, diamond.x + diamond.width / 2);
  t.check('dropping a phase\'s end on a milestone makes it end there', /end: ["']\[\[Exact day\]\]["']/.test(await fm('TL/Design phase.md')) && (await phase.getAttribute('class')).includes('ends-at') && (await lane.locator('.tl-link-line').count()) === 1, await fm('TL/Design phase.md'));
  await shot(page, 'timeline-phase-ends-at');

  pb = await phase.boundingBox();
  await phase.hover();
  await drag(pb.x + pb.width - 2, pb.y + pb.height / 2, pb.x + pb.width + 40);
  const movedDay = /date: (2031-\d\d-\d\d)/.exec(await fm('TL/Exact day.md'))?.[1] ?? '';
  pb = await phase.boundingBox();
  const nd = await ms('Exact day').locator('.tl-diamond').boundingBox();
  t.check('dragging that end moves the milestone, and the phase follows', movedDay > '2031-03-19' && /end: ["']\[\[Exact day\]\]["']/.test(await fm('TL/Design phase.md')) && Math.abs(pb.x + pb.width - (nd.x + nd.width / 2)) < 6, `${movedDay} bar end ${pb.x + pb.width} diamond ${nd.x + nd.width / 2}`);

  await drag(pb.x + pb.width / 2, pb.y + pb.height / 2, pb.x + pb.width / 2 + 72);
  const afterMove = /date: (2031-\d\d-\d\d)/.exec(await fm('TL/Exact day.md'))?.[1] ?? '';
  t.check('moving the whole phase moves its milestone too', /start: 2031-02\n/.test(await fm('TL/Design phase.md')) && afterMove > movedDay, `${await fm('TL/Design phase.md')} / ${afterMove}`);

  await phase.locator('.tl-edge.is-start').dblclick();
  await settle();
  t.check('double-clicking a rough end makes it exact', /start: 2031-02-01\n/.test(await fm('TL/Design phase.md')), await fm('TL/Design phase.md'));
  await phase.locator('.tl-edge.is-start').dblclick();
  await settle();
  t.check('double-clicking again makes it rough', /start: 2031-02\n/.test(await fm('TL/Design phase.md')), await fm('TL/Design phase.md'));

  await phase.click();
  await settle();
  t.check('the panel shows what the phase ends at', (await panel.locator('.tl-ends-at').innerText()).includes('Exact day') && (await panel.locator('select[aria-label="Ends at"]').inputValue()) === 'TL/Exact day.md');
  await panel.locator('select[aria-label="Ends at"]').selectOption('');
  await settle();
  t.check('"Its own date" unlinks it on the milestone\'s date', new RegExp(`end: ${afterMove}\\n`).test(await fm('TL/Design phase.md')) && (await lane.locator('.tl-link-line').count()) === 0, await fm('TL/Design phase.md'));
  await panel.locator('select[aria-label="Ends at"]').selectOption('TL/Exact day.md');
  await settle();
  t.check('picking a milestone in the panel links it again', /end: ["']\[\[Exact day\]\]["']/.test(await fm('TL/Design phase.md')) && (await lane.locator('.tl-link-line').count()) === 1, await fm('TL/Design phase.md'));

  // ---------------------------------------------------------------- new milestone, agenda, embed
  await page.locator('.tl-toolbar button', { hasText: 'New' }).click();
  await page.locator('.menu-item', { hasText: 'New milestone' }).click();
  await page.locator('.tl-new-modal input[aria-label="Name"]').fill('Created one');
  await page.locator('.tl-new-modal input[aria-label="Project"]').fill('Apollo');
  await page.locator('.tl-new-modal input[aria-label="When"]').fill('2031-11');
  t.check('the form says how it read the date', (await page.locator('.tl-new-modal .tl-panel-note').innerText()).includes('November 2031'));
  await page.locator('.tl-new-modal button', { hasText: 'Create' }).click();
  await page.waitForFunction(() => window.cairn.vault.getFile('Milestones/Created one.md'), null, { timeout: 5000 }).catch(() => {});
  await settle();
  const created = (await fileText(page, 'Milestones/Created one.md')) ?? '';
  t.check('a new milestone becomes a note with tag, project and date', /tags: \[milestone\]/.test(created) && created.includes('project: "[[Apollo]]"') && /date: 2031-11/.test(created) && (await page.locator('.tl-ms[data-path="Milestones/Created one.md"]').count()) === 1, created);

  await page.locator('.tl-toolbar button', { hasText: 'New' }).click();
  await page.locator('.menu-item', { hasText: 'New phase' }).click();
  await page.locator('.tl-new-modal input[aria-label="Name"]').fill('Testing phase');
  await page.locator('.tl-new-modal input[aria-label="Project"]').fill('Apollo');
  await page.locator('.tl-new-modal input[aria-label="When"]').fill('2031-09');
  await page.locator('.tl-new-modal input[aria-label="To"]').fill('2031-10-15');
  t.check('a new phase asks for a start and an end', (await page.locator('.tl-new-modal .tl-panel-note').innerText()).includes('Oct 15'));
  await page.locator('.tl-new-modal button', { hasText: 'Create' }).click();
  await page.waitForFunction(() => window.cairn.vault.getFile('Milestones/Testing phase.md'), null, { timeout: 5000 }).catch(() => {});
  await settle();
  const newPhase = (await fileText(page, 'Milestones/Testing phase.md')) ?? '';
  t.check('…and saves them as start and end', /tags: \[phase\]/.test(newPhase) && /start: 2031-09\n/.test(newPhase) && /end: 2031-10-15\n/.test(newPhase), newPhase);

  await page.evaluate(() => window.cairn.vault.create('TL/Loose phase.md', '---\ntags: [phase]\nproject: "[[Apollo]]"\n---\n'));
  await settle();
  await lane.locator('.tl-chip', { hasText: 'Loose phase' }).click();
  await settle();
  t.check('a phase without dates offers a start and an end', (await panel.locator('.tl-period-row button', { hasText: 'Set a start' }).count()) === 1 && (await panel.locator('.tl-period-row button', { hasText: 'Set an end' }).count()) === 1);
  await panel.locator('.tl-period-row button', { hasText: 'Set a start' }).click();
  await settle();
  t.check('"Set a start" gives it a month', /date: 2031-\d\d\n/.test(await fm('TL/Loose phase.md')) && (await panel.locator('.tl-period-row[data-edge="end"] select').count()) === 1, await fm('TL/Loose phase.md'));
  await panel.locator('.tl-period-row[data-edge="end"] select[aria-label="How exact"]').selectOption('day');
  await settle();
  const loose = await fm('TL/Loose phase.md');
  const lastDay = (ym) => new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate();
  const startMonth = /start: (2031-\d\d)\n/.exec(loose)?.[1] ?? '';
  t.check('making the end exact puts it on the last day of that month', !!startMonth && new RegExp(`end: ${startMonth}-${lastDay(startMonth)}\\n`).test(loose) && !/date:/.test(loose), loose);
  await panel.locator('.tl-period-row[data-edge="start"] select[aria-label="How exact"]').selectOption('day');
  await settle();
  t.check('making the start exact puts it on the first day', new RegExp(`start: ${startMonth}-01\\n`).test(await fm('TL/Loose phase.md')), await fm('TL/Loose phase.md'));
  await shot(page, 'timeline-phase-from-to');

  await lane.locator('.tl-lane-add').click();
  const addItems = await page.locator('.menu-item').allInnerTexts();
  t.check('the lane\'s + asks: milestone or phase', addItems.some((x) => x.includes('New milestone in Apollo')) && addItems.some((x) => x.includes('New phase in Apollo')), addItems.join(', '));
  await page.locator('.menu-item', { hasText: 'New phase in Apollo' }).click();
  t.check('…and opens the phase form for that project', (await page.locator('.tl-new-modal .modal-title').innerText()) === 'New phase' && (await page.locator('.tl-new-modal input[aria-label="Project"]').inputValue()) === 'Apollo' && (await page.locator('.tl-new-modal input[aria-label="To"]').isVisible()));
  await page.locator('.tl-new-modal button', { hasText: 'Cancel' }).click();

  await page.locator('.tl-toolbar .tl-switch button', { hasText: 'Agenda' }).click();
  await settle();
  const agenda = page.locator('.view-timeline:not([hidden]) .tl-agenda');
  const quarters = await agenda.locator('.tl-agenda-quarter').allInnerTexts();
  t.check('agenda groups the year by quarter, with a "No date yet" section', quarters.includes('Q1 2031') && quarters.includes('No date yet') && (await agenda.locator('.tl-agenda-row', { hasText: 'Exact day' }).count()) >= 1, quarters.join(', '));
  t.check('agenda lists dated phase steps too', (await agenda.locator('.tl-agenda-row.is-step', { hasText: 'Review round' }).count()) === 1);
  await shot(page, 'timeline-agenda');

  const emptyMonth = agenda.locator('.tl-agenda-group.is-empty').first();
  t.check('empty months stay as faint slots to drop onto', (await agenda.locator('.tl-agenda-group').count()) === 12 && (await emptyMonth.isVisible()));
  const undatedRow = agenda.locator('.tl-agenda-row.is-draggable', { hasText: 'Bad date' });
  t.check('rows without a date can be dragged', (await undatedRow.count()) === 1 && (await undatedRow.getAttribute('draggable')) === 'true');
  const dragInAgenda = async (source, target) => {
    await source.dragTo(target, { targetPosition: { x: 60, y: 8 } });
    await settle();
  };
  await dragInAgenda(undatedRow, agenda.locator('.tl-agenda-group[data-month="2031-11"]'));
  t.check('dropping one on a month gives it that month', /date: 2031-11\n/.test(await fm('TL/Bad date.md')) && (await agenda.locator('.tl-agenda-group[data-month="2031-11"] .tl-agenda-row', { hasText: 'Bad date' }).count()) === 1, await fm('TL/Bad date.md'));
  await dragInAgenda(agenda.locator('.tl-agenda-row.is-draggable', { hasText: 'Retrospective' }), agenda.locator('.tl-agenda-quarter', { hasText: 'Q4 2031' }));
  t.check('dropping one on a quarter makes it "sometime that quarter"', /date: 2031-Q4\n/.test(await fm('Plan/Retrospective.md')), await fm('Plan/Retrospective.md'));

  // ---------------------------------------------------------------- around today: next up, phase states, waiting, undo
  const D = await page.evaluate(() => {
    const iso = (n) => {
      const d = new Date();
      d.setDate(d.getDate() + n);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    };
    const out = {};
    for (const n of [-60, -40, -30, -20, -12, -5, -3, -2, 5, 9, 20, 21, 30, 35, 36, 40, 50, 51, 60, 65, 66, 70, 85]) out[n] = iso(n);
    return out;
  });
  await page.evaluate(async (D) => {
    const v = window.cairn.vault;
    await v.create('TL/Zeus.md', '# Zeus\n');
    const note = (name, tag, body, text = '') => v.create(`TL/${name}.md`, `---\ntags: [${tag}]\nproject: "[[Zeus]]"\n${body}---\n${text}`);
    await note('Z late', 'milestone', `date: ${D[-12]}\n`);
    await note('Z next', 'milestone', `date: ${D[9]}\n`);
    await note('Z later', 'milestone', `date: ${D[40]}\n`);
    await note('Z done', 'milestone', `date: ${D[-30]}\nstatus: reached\n`);
    await note('Z finished', 'phase', `start: ${D[-60]}\nend: ${D[-20]}\n`, '\n- [x] All of it\n');
    await note('Z overrun', 'phase', `start: ${D[-40]}\nend: ${D[-3]}\n`, '\n- [x] Most of it\n- [ ] The last bit\n');
    await note('Z current', 'phase', `start: ${D[-5]}\nend: ${D[20]}\n`);
    await note('Z planned', 'phase', `start: ${D[30]}\nend: ${D[60]}\n`);
    await note('Z build', 'phase', `after: "[[Z current]]"\nstart: ${D[21]}\nend: ${D[50]}\n`);
    await note('Z launch', 'phase', `after: "[[Z build]]"\nend: ${D[70]}\n`);
    const t = new Date();
    await window.cairn.workspace.activeLeaf.view.setState({ type: 'timeline', state: { mode: 'lanes', year: t.getFullYear(), month: t.getMonth() - 3, months: 12 } });
  }, D);
  const busy = () => page.waitForTimeout(900);
  await busy();
  const zeus = page.locator('.view-timeline:not([hidden]) .tl-lane[data-lane="TL/Zeus.md"]');
  const zp = (name) => zeus.locator(`.tl-phase[data-path="TL/${name}.md"]`);
  const zm = (name) => zeus.locator(`.tl-ms[data-path="TL/${name}.md"]`);
  const states = {};
  for (const n of ['Z finished', 'Z overrun', 'Z current', 'Z planned']) states[n] = await zp(n).getAttribute('data-state');
  t.check('phases show whether they are finished, in progress, not started or running late', states['Z finished'] === 'done' && states['Z current'] === 'current' && states['Z planned'] === 'planned' && states['Z overrun'] === 'late' && (await zp('Z overrun').getAttribute('class')).includes('is-overdue'), JSON.stringify(states));
  t.check('the next milestone up in a project says how far off it is', (await zm('Z next').getAttribute('class')).includes('is-next') && (await zm('Z next').locator('.tl-ms-rel').innerText()) === 'in 9 days', await zm('Z next').innerText());
  t.check('a late milestone says how late it is; others just show their date', (await zm('Z late').locator('.tl-ms-rel').innerText()) === '12 days late' && (await zm('Z later').locator('.tl-ms-rel').count()) === 0 && (await zm('Z done').locator('.tl-ms-rel').count()) === 0);
  const chip = page.locator('.view-timeline:not([hidden]) .tl-next');
  t.check('the toolbar shows what is next up, and how many are late', (await chip.count()) === 1 && (await chip.innerText()).startsWith('Next up') && /\d+ late/.test(await page.locator('.view-timeline:not([hidden]) .tl-late').innerText()));
  const chipName = await chip.locator('b').innerText();
  await chip.click();
  await settle();
  t.check('clicking it selects that milestone', (await panel.locator('.tl-panel-title').innerText()) === chipName, chipName);
  await zm('Z next').click();
  await settle();
  t.check('the panel counts down to a milestone', (await panel.locator('.tl-when-text').innerText()).includes('in 9 days'), await panel.locator('.tl-when-text').innerText());
  await zp('Z current').click();
  await settle();
  const status = await panel.locator('.tl-phase-status').innerText();
  t.check('the panel says where a phase stands', status.startsWith('In progress') && status.includes('ends in 3 weeks'), status);

  const dep = (a, b) => page.locator(`.view-timeline:not([hidden]) .tl-deps path[data-from="TL/${a}.md"][data-to="TL/${b}.md"]`);
  t.check('a line runs from what a phase waits for to its start', (await dep('Z current', 'Z build').count()) === 1 && (await dep('Z build', 'Z launch').count()) === 1);
  const dayN = (s) => Math.round(Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 864e5);
  const launch = await page.evaluate(() => {
    const p = window.cairn.workspace.activeLeaf.view.data.byPath.get('TL/Z launch.md');
    return { derived: p.startDerived, from: p.span.from, to: p.span.to };
  });
  t.check('without a start of its own, a phase starts right after what it waits for', launch.derived && launch.from === dayN(D[51]) && launch.to === dayN(D[70]), JSON.stringify(launch));
  await shot(page, 'timeline-today');
  await zp('Z build').click();
  await settle();
  const afterSec = panel.locator('.tl-after');
  t.check('the panel lists what a phase waits for', (await afterSec.locator('.tl-after-row').innerText()).includes('Z current') && (await afterSec.locator('.tl-panel-note').innerText()).includes("can't start before Z current"), await afterSec.innerText());

  // Moving Z current later pushes Z build, and Z launch after it.
  await zp('Z current').click();
  await settle();
  const endInput = panel.locator('.tl-period-row[data-edge="end"] input[type="date"]');
  await endInput.fill(D[35]);
  await endInput.dispatchEvent('change');
  await busy();
  const build = await fm('TL/Z build.md');
  t.check('moving a phase later pushes what waits for it, keeping its length', build.includes(`start: ${D[36]}\n`) && build.includes(`end: ${D[65]}\n`), build);
  const launchFm = await fm('TL/Z launch.md');
  t.check('…and what waits for that, all the way down', launchFm.includes(`end: ${D[85]}\n`) && !/start:/.test(launchFm), launchFm);
  t.check('a note says what else moved', (await page.locator('.notice').allInnerTexts()).some((n) => n.includes('Also moved') && n.includes('Z build')), (await page.locator('.notice').allInnerTexts()).join(' | '));

  // Undo and redo.
  t.check('the undo button names the last change', ((await page.locator('.view-timeline:not([hidden]) .tl-undo').getAttribute('title')) ?? '').includes('Change the date of "Z current"'));
  await page.locator('.view-timeline:not([hidden]) .tl-range').click();
  await page.keyboard.press('Control+z');
  await busy();
  t.check('Ctrl+Z undoes the whole change in one step', (await fm('TL/Z current.md')).includes(`end: ${D[20]}\n`) && (await fm('TL/Z build.md')).includes(`start: ${D[21]}\n`) && (await fm('TL/Z launch.md')).includes(`end: ${D[70]}\n`), `${await fm('TL/Z build.md')} / ${await fm('TL/Z launch.md')}`);
  await page.keyboard.press('Control+Shift+z');
  await busy();
  t.check('Ctrl+Shift+Z redoes it', (await fm('TL/Z current.md')).includes(`end: ${D[35]}\n`) && (await fm('TL/Z build.md')).includes(`start: ${D[36]}\n`) && (await fm('TL/Z launch.md')).includes(`end: ${D[85]}\n`));
  await page.evaluate(async () => {
    const v = window.cairn.vault;
    await v.write('TL/Z build.md', `${await v.read('TL/Z build.md')}\nEdited by hand.\n`);
  });
  await page.locator('.view-timeline:not([hidden]) .tl-undo').click();
  await busy();
  t.check('undo leaves alone a note that was edited since', (await fm('TL/Z current.md')).includes(`end: ${D[35]}\n`) && (await fileText(page, 'TL/Z build.md')).includes('Edited by hand.') && (await page.locator('.notice').allInnerTexts()).some((n) => n.includes('changed since')), (await page.locator('.notice').allInnerTexts()).join(' | '));

  // A start that was typed too early by hand: marked, and fixable.
  await page.evaluate(async (D) => {
    const v = window.cairn.vault;
    await v.write('TL/Z build.md', (await v.read('TL/Z build.md')).replace(/start: .*\n/, `start: ${D[5]}\n`));
  }, D);
  await busy();
  t.check('a phase that starts too early is marked, with a red line', (await zp('Z build').getAttribute('class')).includes('has-conflict') && ((await dep('Z current', 'Z build').getAttribute('class')) ?? '').includes('is-conflict'));
  await zp('Z build').click();
  await settle();
  t.check('the panel says so and offers to fix it', (await panel.locator('.tl-after-conflict').count()) === 1 && (await panel.locator('.tl-after-fix').count()) === 1);
  await panel.locator('.tl-after-fix').click();
  await busy();
  t.check('…which moves it to start right after', (await fm('TL/Z build.md')).includes(`start: ${D[36]}\n`), await fm('TL/Z build.md'));

  // Picking what a phase waits for in the panel.
  await zp('Z planned').click();
  await settle();
  await panel.locator('select[aria-label="Starts after"]').selectOption('TL/Z later.md');
  await busy();
  const planned = await fm('TL/Z planned.md');
  t.check('picking what a phase waits for moves it after that if needed, keeping its length', /after: ["']\[\[Z later\]\]["']/.test(planned) && planned.includes(`start: ${D[40]}\n`) && planned.includes(`end: ${D[70]}\n`), planned);
  t.check('…and says why it moved', (await page.locator('.notice').allInnerTexts()).some((n) => n.includes("can't start before Z later")));
  await page.locator('.view-timeline:not([hidden]) .tl-after-remove').click();
  await busy();
  t.check('the × stops it waiting', !/after:/.test(await fm('TL/Z planned.md')) && (await dep('Z later', 'Z planned').count()) === 0, await fm('TL/Z planned.md'));

  // Dropping a phase's start on the end of another.
  const cur = await zp('Z current').boundingBox();
  const over = await zp('Z overrun').boundingBox();
  await drag(cur.x + 2, cur.y + cur.height / 2, over.x + over.width);
  await busy();
  const current = await fm('TL/Z current.md');
  t.check('dropping a phase\'s start on the end of another makes it wait for that', /after: ["']\[\[Z overrun\]\]["']/.test(current) && current.includes(`start: ${D[-2]}\n`), current);

  await page.locator('.view-timeline:not([hidden]) .tl-toolbar .tl-switch button', { hasText: 'Agenda' }).click();
  await settle();
  const zrow = (name) => page.locator(`.view-timeline:not([hidden]) .tl-agenda-row[data-path="TL/${name}.md"]`);
  t.check('the agenda marks the next one up and the late ones', (await zrow('Z next').locator('.tl-agenda-rel').innerText()) === 'Next up · in 9 days' && (await zrow('Z late').locator('.tl-agenda-rel').innerText()) === '12 days late');
  t.check('the agenda says what a phase waits for', (await zrow('Z build').locator('.tl-agenda-sub').innerText()).includes('after Z current'));
  await shot(page, 'timeline-today-agenda');

  // ---------------------------------------------------------------- project status and dates, slips, the feed
  await page.evaluate(async (D) => {
    const v = window.cairn.vault;
    await v.create('TL/Hera.md', '# Hera\n');
    const note = (name, body) => v.create(`TL/${name}.md`, `---\ntags: [milestone]\nproject: "[[Hera]]"\n${body}---\n`);
    await note('H kickoff', `date: ${D[-30]}\nstatus: reached\n`);
    await note('H beta', `date: ${D[9]}\n`);
    await note('H rough', `date: ${D[60].slice(0, 7)}\n`);
    await v.create('TaskNotes/Tasks/H task.md', `---\ntitle: H task\nstatus: open\npriority: normal\ndue: ${D[5]}\nprojects: ["[[H beta]]"]\ntags: [task]\n---\n`);
  }, D);
  await page.locator('.view-timeline:not([hidden]) .tl-toolbar .tl-switch button', { hasText: 'Lanes' }).click();
  await busy();
  const hera = page.locator('.view-timeline:not([hidden]) .tl-lane[data-lane="TL/Hera.md"]');
  const pill = hera.locator('.tl-lane-head .tl-status-pill');
  t.check('a project without a status gets one worked out from the plan (dashed)', (await pill.getAttribute('class')).includes('is-auto') && (await pill.getAttribute('class')).includes('is-at-risk') && (await pill.getAttribute('title')).includes('0 of 1 tasks done'), `${await pill.getAttribute('class')} ${await pill.getAttribute('title')}`);
  t.check('a project shows when it runs', /\w{3}/.test(await hera.locator('.tl-lane-range').innerText()) && !(await hera.locator('.tl-lane-range').getAttribute('class')).includes('is-own'));
  await hera.locator('.tl-lane-name').click();
  await settle();
  t.check('clicking a project\'s name shows the project', (await panel.locator('.tl-panel-kind').innerText()) === 'Project' && (await panel.locator('.tl-panel-title').innerText()) === 'Hera');
  await panel.locator('.tl-status-seg button', { hasText: 'Off track' }).click();
  await busy();
  t.check('picking a status saves it in the project note', /status: off track\n/.test(await fm('TL/Hera.md')) && (await pill.getAttribute('class')).includes('is-off-track') && !(await pill.getAttribute('class')).includes('is-auto'), await fm('TL/Hera.md'));
  t.check('…and the panel says what the plan says', (await panel.locator('.tl-panel-section').first().innerText()).includes('From the plan it looks at risk'));
  await panel.locator('.tl-period-row[data-edge="end"] button', { hasText: 'Set an end' }).click();
  await busy();
  t.check('a project gets an end date in its note', /\nend: \d{4}-\d\d\n/.test(await fm('TL/Hera.md')) && (await hera.locator('.tl-lane-range').getAttribute('class')).includes('is-own'), await fm('TL/Hera.md'));
  await page.keyboard.press('Control+z');
  await busy();
  t.check('undo takes the project\'s end away again', !/\nend:/.test(await fm('TL/Hera.md')) && /status: off track/.test(await fm('TL/Hera.md')), await fm('TL/Hera.md'));
  await panel.locator('.tl-status-auto').click();
  await busy();
  t.check('"Let Cairn work it out" clears the status', !/status:/.test(await fm('TL/Hera.md')) && (await pill.getAttribute('class')).includes('is-auto'), await fm('TL/Hera.md'));

  const hm = (name) => hera.locator(`.tl-ms[data-path="TL/${name}.md"]`);
  await hm('H beta').click();
  await settle();
  await panel.locator('.tl-raw').fill(D[40]);
  await panel.locator('.tl-raw').dispatchEvent('change');
  await busy();
  const beta = await fm('TL/H beta.md');
  t.check('the first time a date moves, the old one is kept as its baseline', beta.includes(`date: ${D[40]}\n`) && beta.includes(`baseline: ${D[9]}\n`), beta);
  t.check('a slipped milestone says where it was, and shows its first spot', /^was /.test(await hm('H beta').locator('.tl-was').innerText()) && (await hera.locator('.tl-ghost').count()) === 1);
  t.check('the panel says how far it slipped', (await panel.locator('.tl-slip .tl-slip-text').innerText()).includes('later'), await panel.locator('.tl-slip').innerText());
  t.check('a slip puts the project at risk', (await pill.getAttribute('title')).includes('1 item slipped'), await pill.getAttribute('title'));
  await page.keyboard.press('Control+z');
  await busy();
  const betaUndone = await fm('TL/H beta.md');
  t.check('undo puts the date back and forgets the baseline in one go', betaUndone.includes(`date: ${D[9]}\n`) && !betaUndone.includes('baseline'), betaUndone);
  await page.keyboard.press('Control+Shift+z');
  await busy();
  t.check('redo brings both back', (await fm('TL/H beta.md')).includes(`baseline: ${D[9]}\n`));
  await hm('H beta').click();
  await settle();
  await panel.locator('.tl-slip button').click();
  await busy();
  t.check('"Make … the plan" accepts the new date', (await fm('TL/H beta.md')).includes(`baseline: ${D[40]}\n`) && (await hm('H beta').locator('.tl-was').count()) === 0, await fm('TL/H beta.md'));
  await hm('H rough').click();
  await settle();
  await panel.locator('.tl-when > .tl-switch button', { hasText: 'Day' }).click();
  await busy();
  const rough = await fm('TL/H rough.md');
  t.check('sharpening a rough date inside its window isn\'t a slip', rough.includes(`baseline: ${D[60].slice(0, 7)}\n`) && (await hm('H rough').locator('.tl-was').count()) === 0 && (await panel.locator('.tl-slip').innerText()).includes('hasn\'t slipped'), rough);

  await page.locator('.view-timeline:not([hidden]) .tl-toolbar .tl-switch button', { hasText: 'Feed' }).click();
  await busy();
  const feed = page.locator('.view-timeline:not([hidden]) .tl-feed');
  const fi = (name) => feed.locator(`.tl-feed-item[data-path="TL/${name}.md"]`);
  t.check('the feed shows the project of what was selected', (await feed.locator('.tl-feed-name').innerText()) === 'Hera' && (await feed.locator('.tl-feed-progress').innerText()).includes('1 of 3 reached'));
  const order = await feed.locator('.tl-feed-item, .tl-feed-today').evaluateAll((els) => els.map((e) => (e.classList.contains('tl-feed-today') ? 'today' : e.dataset.path)));
  t.check('it runs top to bottom with today in between', JSON.stringify(order) === JSON.stringify(['TL/H kickoff.md', 'today', 'TL/H beta.md', 'TL/H rough.md']), JSON.stringify(order));
  t.check('months head the groups', (await feed.locator('.tl-feed-month').count()) >= 2);
  const openTask = fi('H beta').locator('.tl-feed-task');
  t.check('the next one up lists its open tasks with when they are due', (await fi('H beta').getAttribute('class')).includes('is-next') && (await openTask.count()) === 1 && (await openTask.innerText()).includes('H task') && (await openTask.innerText()).includes('due in 5 days'), await fi('H beta').innerText());
  await openTask.locator('.tl-feed-check').click();
  await busy();
  t.check('ticking a task there completes it', /status: (done|completed)/.test(await fileText(page, 'TaskNotes/Tasks/H task.md')) && /1 of 1 tasks? done/.test(await fi('H beta').locator('.tl-feed-tasks').innerText()), await fileText(page, 'TaskNotes/Tasks/H task.md'));
  await page.keyboard.press('Control+z');
  await busy();
  t.check('…and undo opens it again', /status: open/.test(await fileText(page, 'TaskNotes/Tasks/H task.md')), await fileText(page, 'TaskNotes/Tasks/H task.md'));
  await fi('H beta').locator('button.tl-feed-mark').click();
  await busy();
  t.check('the diamond marks a milestone reached', /status: reached/.test(await fm('TL/H beta.md')) && (await fi('H beta').getAttribute('class')).includes('is-reached') && (await feed.locator('.tl-feed-progress').innerText()).includes('2 of 3 reached'));
  await shot(page, 'timeline-feed');
  await page.locator('.view-timeline:not([hidden]) .tl-feed-pick').selectOption({ label: 'Zeus' });
  await busy();
  t.check('the feed can switch to another project', (await feed.locator('.tl-feed-name').innerText()) === 'Zeus' && (await feed.locator('.tl-feed-item').count()) === 10);

  // ---------------------------------------------------------------- keyboard
  await page.evaluate(async () => {
    const v = window.cairn.vault;
    await v.create('TL/Kbd.md', '# Kbd\n');
    const note = (name, tag, body) => v.create(`TL/${name}.md`, `---\ntags: [${tag}]\nproject: "[[Kbd]]"\n${body}---\n`);
    await note('K phase', 'phase', 'start: 2032-02\nend: 2032-03-15\n');
    await note('K day', 'milestone', 'date: 2032-05-10\n');
    await note('K month', 'milestone', 'date: 2032-07\n');
    await note('K none', 'milestone', '');
  });
  await page.locator('.view-timeline:not([hidden]) .tl-toolbar .tl-switch button', { hasText: 'Lanes' }).click();
  await page.evaluate(() => window.cairn.workspace.activeLeaf.view.setState({ type: 'timeline', state: { year: 2032, month: 0, months: 12 } }));
  await busy();
  const kbd = page.locator('.view-timeline:not([hidden]) .tl-lane[data-lane="TL/Kbd.md"]');
  const km = (name) => kbd.locator(`[data-path="TL/${name}.md"]`);
  const selected = () => page.evaluate(() => window.cairn.workspace.activeLeaf.view.selected);
  const focused = () => page.evaluate(() => document.activeElement?.dataset?.path ?? document.activeElement?.className ?? '');
  await km('K day').click();
  await settle();
  await page.keyboard.press('ArrowRight');
  await busy();
  t.check('→ moves the selected milestone a day later', (await fm('TL/K day.md')).includes('date: 2032-05-11\n'), await fm('TL/K day.md'));
  t.check('…and it keeps the selection and the keyboard focus', (await selected()) === 'TL/K day.md' && (await focused()) === 'TL/K day.md', `${await selected()} ${await focused()}`);
  await page.keyboard.press('Shift+ArrowRight');
  await busy();
  t.check('Shift+→ moves it a week', (await fm('TL/K day.md')).includes('date: 2032-05-18\n'), await fm('TL/K day.md'));
  await page.keyboard.press('ArrowLeft');
  await busy();
  t.check('← moves it back a day', (await fm('TL/K day.md')).includes('date: 2032-05-17\n'), await fm('TL/K day.md'));
  await page.keyboard.press('Control+z');
  await busy();
  t.check('a move made with the keyboard can be undone', (await fm('TL/K day.md')).includes('date: 2032-05-18\n'), await fm('TL/K day.md'));
  await km('K month').click();
  await settle();
  await page.keyboard.press('ArrowRight');
  await busy();
  t.check('→ on a rough month moves it to the next month', (await fm('TL/K month.md')).includes('date: 2032-08\n'), await fm('TL/K month.md'));
  await page.keyboard.press('Shift+ArrowLeft');
  await busy();
  t.check('Shift+← on a month moves it back a quarter', (await fm('TL/K month.md')).includes('date: 2032-05\n'), await fm('TL/K month.md'));
  await km('K phase').click();
  await settle();
  await page.keyboard.press('ArrowRight');
  await busy();
  t.check('→ moves a phase a month, start and end together', /start: 2032-03\n/.test(await fm('TL/K phase.md')) && /end: 2032-04-15\n/.test(await fm('TL/K phase.md')), await fm('TL/K phase.md'));
  await kbd.locator('.tl-lane-name').click();
  await settle();
  await page.keyboard.press('ArrowDown');
  await settle();
  t.check('↓ from a project picks its first item', (await selected()) === 'TL/K phase.md' && (await focused()) === 'TL/K phase.md', `${await selected()} ${await focused()}`);
  await page.keyboard.press('ArrowDown');
  await settle();
  t.check('↓ again picks the next one by date', (await selected()) === 'TL/K month.md', await selected());
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await settle();
  t.check('↑ goes back up to the project', (await selected()) === 'lane:TL/Kbd.md' && (await panel.locator('.tl-panel-kind').innerText()) === 'Project', await selected());
  await km('K none').click();
  await settle();
  await page.keyboard.press('ArrowRight');
  await busy();
  t.check('→ leaves something without a date alone, and says why', !/date:/.test(await fm('TL/K none.md')) && (await page.locator('.notice', { hasText: 'has no date yet' }).count()) >= 1);
  await km('K day').click();
  await settle();
  await panel.locator('.tl-raw').focus();
  await page.keyboard.press('ArrowRight');
  await busy();
  t.check('arrow keys in a field of the panel edit the field, not the date', (await fm('TL/K day.md')).includes('date: 2032-05-18\n'), await fm('TL/K day.md'));
  await km('K day').click();
  await settle();
  await page.keyboard.press(' ');
  await busy();
  t.check('Space marks the selected milestone reached', /status: reached/.test(await fm('TL/K day.md')), await fm('TL/K day.md'));
  await page.keyboard.press('Escape');
  await settle();
  t.check('Esc lets go of the selection', (await selected()) === null && (await panel.locator('.tl-panel-hint').count()) === 1);
  await km('K month').click();
  await settle();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(600);
  t.check('Enter opens the selected item\'s note', (await page.evaluate(() => window.cairn.workspace.activeLeaf.view.file?.path)) === 'TL/K month.md');
  await command(page, 'open-timeline');
  await settle();

  // ---------------------------------------------------------------- no jumps while working
  await page.evaluate(async () => {
    const v = window.cairn.vault;
    for (let p = 0; p < 8; p++) {
      await v.create(`TL/Tall ${p}.md`, `# Tall ${p}\n`);
      for (let m = 0; m < 3; m++) await v.create(`TL/Tall ${p} m${m}.md`, `---\ntags: [milestone]\nproject: "[[Tall ${p}]]"\ndate: 2032-0${m * 3 + 1}-1${m}\n---\n`);
    }
  });
  await busy();
  const tlMain = page.locator('.view-timeline:not([hidden]) .tl-main');
  await tlMain.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await settle();
  const scrolledTo = await tlMain.evaluate((el) => el.scrollTop);
  const tall = page.locator('.view-timeline:not([hidden]) .tl-ms[data-path="TL/Tall 7 m1.md"]');
  await tall.click();
  await settle();
  t.check('clicking something in a scrolled timeline keeps the scroll position', scrolledTo > 200 && (await tlMain.evaluate((el) => el.scrollTop)) === scrolledTo, `${scrolledTo} → ${await tlMain.evaluate((el) => el.scrollTop)}`);
  const tallBox = await tall.boundingBox();
  await page.evaluate(() => {
    const out = (window.__dropX = []);
    const t0 = performance.now();
    const f = () => {
      const e = document.querySelector('.view-timeline:not([hidden]) .tl-ms[data-path="TL/Tall 7 m1.md"]');
      out.push(e ? Math.round(e.getBoundingClientRect().left) : null);
      if (performance.now() - t0 < 1800) requestAnimationFrame(f);
    };
    requestAnimationFrame(f);
  });
  await page.mouse.move(tallBox.x + 7, tallBox.y + tallBox.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) {
    await page.mouse.move(tallBox.x + 7 + i * 12, tallBox.y + tallBox.height / 2);
    await page.waitForTimeout(25);
  }
  await page.mouse.up();
  await page.waitForTimeout(1900);
  const dropXs = await page.evaluate(() => window.__dropX.filter((x) => x != null));
  const dropFar = Math.max(...dropXs);
  const dropAfter = dropXs.slice(dropXs.indexOf(dropFar));
  t.check('a dropped milestone stays where it was dropped (no jump back while it saves)', dropFar - dropXs[0] > 60 && dropAfter.every((x) => x > dropFar - 15), `${dropXs[0]} … ${dropFar} then ${[...new Set(dropAfter)].join(',')}`);
  t.check('…and saving it keeps the scroll position too', (await tlMain.evaluate((el) => el.scrollTop)) === scrolledTo);

  // ---------------------------------------------------------------- export
  await page.evaluate(() => {
    window.__printed = null;
    window.print = () => {
      const root = document.querySelector('.print-root');
      const page = [...document.querySelectorAll('style')].map((s) => s.textContent).find((x) => x.includes('@page')) ?? '';
      window.__printed = root ? { html: root.innerHTML, printing: document.body.classList.contains('is-printing'), page, heights: [...root.querySelectorAll('.tl-print-page svg')].map((s) => Number(s.getAttribute('height'))) } : null;
    };
  });
  await page.locator('.view-timeline:not([hidden]) .tl-toolbar .tl-export').click();
  const modal = page.locator('.tl-export-modal');
  t.check('Export opens a dialog for what the timeline shows', (await modal.count()) === 1 && (await modal.locator('.tl-export-what').innerText()).includes('2032'));
  await modal.locator('input[type=text]').fill('Status review');
  await modal.locator('.tl-export-format').selectOption('pdf');
  await modal.locator('.mod-cta').click();
  await page.waitForFunction(() => window.__printed, null, { timeout: 5000 }).catch(() => null);
  const printed = await page.evaluate(() => window.__printed);
  t.check('PDF: the timeline is drawn for printing, in landscape', !!printed && printed.printing && printed.html.includes('<svg') && printed.html.includes('Status review') && printed.html.includes('K phase') && /size: A4 landscape/.test(printed.page), printed ? printed.page : 'nothing printed');
  t.check('PDF: a status table lists each project', !!printed && /<table class="tl-sum"/.test(printed.html) && printed.html.includes('Where each project stands') && />Kbd</.test(printed.html));
  t.check('PDF: the picture is split so every page fits', !!printed && printed.heights.length >= 1 && printed.heights.every((hh) => hh <= Math.floor((1400 * (210 - 28)) / (297 - 24)) + 40), printed && printed.heights.join(','));
  t.check('PDF: the print view is cleaned up afterwards', (await page.locator('.print-root').count()) === 0 && !(await page.evaluate(() => document.body.classList.contains('is-printing'))));
  await page.locator('.view-timeline:not([hidden]) .tl-toolbar .tl-export').click();
  t.check('the dialog remembers the title typed last time', (await modal.locator('input[type=text]').inputValue()) === 'Status review');
  await modal.locator('.tl-export-format').selectOption('png');
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), modal.locator('.mod-cta').click()]);
  const pngPath = require('path').join(require('os').tmpdir(), `cairn-export-${Date.now()}.png`);
  await download.saveAs(pngPath);
  const png = require('fs').readFileSync(pngPath);
  require('fs').unlinkSync(pngPath);
  t.check('PNG: downloads a real image, twice the drawing size', png.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) && png.readUInt32BE(16) === 2800 && png.readUInt32BE(20) > 600 && /^Status review \d{4}-\d\d-\d\d\.png$/.test(download.suggestedFilename()), `${download.suggestedFilename()} ${png.length} bytes ${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`);
  await command(page, 'timeline-export-png');
  t.check('the export command opens the dialog on that format', (await modal.locator('.tl-export-format').inputValue()) === 'png');
  await modal.locator('.tl-export-where').selectOption('vault');
  await modal.locator('.mod-cta').click();
  await page.waitForTimeout(1500);
  const saved = await page.evaluate(() => window.cairn.vault.allFiles().map((f) => f.path).find((p) => /Status review \d{4}-\d\d-\d\d\.png$/.test(p)) ?? null);
  t.check('PNG: can go straight into the vault, to embed in a meeting note', !!saved, saved);
  await shot(page, 'timeline-export');

  await page.evaluate(async () => {
    const f = await window.cairn.vault.create('TL/Embed.md', '# Embed\n\n```timeline\nproject: Apollo\nyear: 2031\n- [ ] 2031-Q4 Typed inline\n```\n\nAfter.\n');
    await window.cairn.workspace.openFile(f.path, { newTab: true });
    window.cairn.workspace.activeLeaf.view.setMode('reading');
  });
  await page.waitForTimeout(1200);
  const embed = page.locator('.view-markdown:not([hidden]) .markdown-reading-view .tl-embed');
  t.check('a timeline block in a note shows that project and typed-in milestones', (await embed.locator('.tl-lane').count()) === 2 && (await embed.locator('.tl-ms', { hasText: 'Typed inline' }).count()) === 1 && (await embed.locator('.tl-phase', { hasText: 'Design phase' }).count()) === 1);
  await shot(page, 'timeline-embed');
  await page.evaluate(async () => {
    const f = await window.cairn.vault.create('TL/Feed embed.md', '# Feed\n\n```timeline\nproject: Hera\nview: feed\n```\n');
    await window.cairn.workspace.openFile(f.path, { newTab: true });
    window.cairn.workspace.activeLeaf.view.setMode('reading');
  });
  await page.waitForTimeout(1200);
  const feedEmbed = page.locator('.view-markdown:not([hidden]) .markdown-reading-view .tl-embed .tl-feed');
  t.check('"view: feed" shows one project as a feed inside a note', (await feedEmbed.locator('.tl-feed-name').innerText()) === 'Hera' && (await feedEmbed.locator('.tl-feed-item').count()) === 3 && (await feedEmbed.locator('button.tl-feed-mark').count()) === 0);

  t.check('no errors in the console', errors.length === 0, errors.join(' | '));
  await browser.close();
};
