import dayjs from 'dayjs';

/** A small sample vault, created inside the browser for trying things out. */
export function demoFiles(): Record<string, string> {
  const d = (n: number) => dayjs().add(n, 'day').format('YYYY-MM-DD');
  const today = d(0);
  // The sample plan is for the year that's coming up (next year once autumn is over).
  const Y = dayjs().add(2, 'month').year();
  return {
    '.obsidian/app.json': JSON.stringify({ attachmentFolderPath: 'Attachments', newFileLocation: 'root', alwaysUpdateLinks: true }, null, 2),
    '.obsidian/daily-notes.json': JSON.stringify({ folder: 'Daily', format: 'YYYY-MM-DD', template: 'Templates/Daily' }, null, 2),
    '.obsidian/templates.json': JSON.stringify({ folder: 'Templates', dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm' }, null, 2),
    '.obsidian/snippets/Colorful headings.css': `/* A sample CSS snippet. Switch it on in Settings → Appearance. */
body {
  --h1-color: var(--color-cyan);
  --h2-color: var(--color-orange);
  --h3-color: var(--color-purple);
  --bold-color: var(--color-orange);
}
`,
    '.obsidian/graph.json': JSON.stringify({ colorGroups: [{ query: 'path:Projects', color: { a: 1, rgb: 14701138 } }, { query: 'tag:#idea', color: { a: 1, rgb: 5431473 } }] }, null, 2),
    'Welcome.md': `---
tags: [start]
aliases: [Home, Start here]
---
# Welcome to Cairn

Cairn is a **local, offline** notes app that works directly on a folder of Markdown files — the same files Obsidian uses. Nothing ever leaves this computer.

> [!tip] Try these
> - Press **Ctrl+O** to jump to any note, **Ctrl+P** for every command.
> - Type \`[[\` to link a note, and \`#\` for tags.
> - Open the [[Graph view]] or the [[Project map.canvas|project canvas]].
> - See [[Diagrams and databases]] for Mermaid and Bases.
> - Open the **Timeline** from the ribbon, or see [[Year plan]], for a plan that starts rough and gets sharper.

## Linking
Links work both ways: this note links to [[Linking your thinking]], and that note will show this one in its **backlinks** panel on the right. Links to notes that don't exist yet, like [[Someday list]], are created when you click them.

You can embed part of another note:

![[Linking your thinking#Why links beat folders]]

## Formatting
Text can be *italic*, **bold**, ~~struck~~, ==highlighted== or \`code\`. Hide notes to yourself with %%comments like this%%.

Math works too: $e^{i\\pi} + 1 = 0$, and display equations:

$$
\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}
$$

- [x] Open the demo vault
- [ ] Toggle reading view with **Ctrl+E**
- [ ] Check today's [[${today}|daily note]]

| Shortcut | Action |
| --- | --- |
| Ctrl+O | Quick switcher |
| Ctrl+P | Command palette |
| Ctrl+E | Reading / editing |
| Ctrl+G | Graph view |

\`\`\`js
// Code blocks are highlighted too
const cairn = stones.reduce((pile, stone) => [...pile, stone], []);
\`\`\`

![[cairn.svg|120]]
`,
    'Ideas/Linking your thinking.md': `---
tags: [idea]
---
# Linking your thinking

A note is more useful when it's connected. See [[Welcome]] and [[Graph view]].

## Why links beat folders
A note can live in **one** folder but link to **many** others. Folders are for storage; links are for thinking. ^why-links

> [!note]- A collapsed callout
> Click the title to expand it.

Related: #idea #pkm
`,
    'Diagrams and databases.md': `# Diagrams and databases

Mermaid diagrams are drawn from code blocks:

\`\`\`mermaid
flowchart LR
  Idea --> Draft --> Review
  Review -->|changes| Draft
  Review --> Published
\`\`\`

A **base** turns notes into a table. This one lists every task note:

\`\`\`base
filters:
  and:
    - file.hasTag("task")
views:
  - type: table
    name: Tasks
    order: [file.name, status, priority, due]
    sort:
      - property: due
        direction: ASC
\`\`\`

Bases can also live in their own file: [[Projects.base]]. Back to [[Welcome]].
`,
    'Projects.base': `filters:
  and:
    - file.inFolder("Projects")
formulas:
  days_left: 'if(due, (date(due) - today()) / 86400000, "")'
properties:
  formula.days_left:
    displayName: Days left
views:
  - type: table
    name: All projects
    order: [file.name, status, due, formula.days_left]
  - type: cards
    name: Cards
`,
    'Ideas/Graph view.md': `# Graph view

Open it with **Ctrl+G**. Every dot is a note, every line is a link. Projects are colored by the color groups imported from \`.obsidian/graph.json\`.

Back to [[Welcome]]. See also [[Linking your thinking#^why-links]]. #idea
`,
    'Projects/Website relaunch.md': `---
status: active
owner: "[[Welcome]]"
due: ${d(14)}
tags: [project]
---
# Website relaunch

> [!warning] Deadline
> Launch is planned for ${d(14)}.

## Tasks
Tracked as task notes — open **Tasks** from the ribbon on the left.

- [[Draft the launch email]]
- [[Review analytics setup]]

## Notes
Inspired by [[Linking your thinking]].
`,
    'Projects/Garden plan.md': `---
tags: [project, home]
status: on track
start: ${Y}-02
end: ${Y}-09-30
---
# Garden plan

- [ ] Order seeds
- [ ] Build raised bed
- [x] Measure the yard

#home
`,
    [`Daily/${today}.md`]: `# ${dayjs().format('dddd, MMMM D')}

## Notes
- Started using Cairn. Linked to [[Welcome]].

## Tasks
- [ ] Review [[Website relaunch]]
`,
    'Templates/Daily.md': `# {{date:dddd, MMMM D}}

## Notes
-

## Tasks
- [ ]
`,
    'Templates/Meeting.md': `---
date: {{date}}
tags: [meeting]
---
# {{title}}

**Attendees:**

## Agenda
1.

## Action items
- [ ]
`,
    'TaskNotes/Tasks/Draft the launch email.md': `---
title: Draft the launch email
status: in-progress
priority: high
due: ${d(2)}
scheduled: ${d(0)}
contexts: [writing]
projects: ["[[Website relaunch]]", "[[Beta launch]]"]
tags: [task]
dateCreated: ${d(-3)}T09:00:00
---
Keep it short. Mention the new search.
`,
    'TaskNotes/Tasks/Review analytics setup.md': `---
title: Review analytics setup
status: open
priority: normal
due: ${d(-1)}
contexts: [computer]
projects: ["[[Website relaunch]]", "[[Beta launch]]"]
tags: [task]
dateCreated: ${d(-5)}T10:00:00
---
`,
    'TaskNotes/Tasks/Buy compost.md': `---
title: Buy compost
status: open
priority: low
due: ${d(5)}
contexts: [errands]
projects: ["[[Garden plan]]"]
tags: [task]
dateCreated: ${d(-1)}T18:00:00
---
`,
    'TaskNotes/Tasks/Compare the methods.md': `---
title: Compare the methods
status: in-progress
priority: high
scheduled: ${Y}-02-01
due: ${Y}-04-20
before: "[[Method chosen]]"
tags: [task]
dateCreated: ${d(-4)}T09:00:00
---
Needed to pass Method chosen: \`before: "[[Method chosen]]"\`.
`,
    'TaskNotes/Tasks/Meet my supervisor.md': `---
title: Meet my supervisor
status: open
priority: normal
due: ${Y}-04-28
before: "[[Method chosen]]"
tags: [task]
dateCreated: ${d(-4)}T09:30:00
---
`,
    'TaskNotes/Tasks/Run the first experiment.md': `---
title: Run the first experiment
status: open
priority: normal
scheduled: ${Y}-05-05
due: ${Y}-06-10
after: "[[Method chosen]]"
tags: [task]
dateCreated: ${d(-4)}T10:00:00
---
Waits for Method chosen: \`after: "[[Method chosen]]"\`. You can still start it; Cairn asks first.
`,
    'TaskNotes/Tasks/Write the style guide.md': `---
title: Write the style guide
status: open
priority: normal
due: ${Y}-03-12
before: "[[Design freeze]]"
tags: [task]
dateCreated: ${d(-6)}T09:00:00
---
`,
    'TaskNotes/Tasks/Invite beta testers.md': `---
title: Invite beta testers
status: open
priority: normal
after: "[[Design freeze]]"
tags: [task]
dateCreated: ${d(-6)}T09:10:00
---
`,
    'TaskNotes/Tasks/Book dentist.md': `---
title: Book dentist
status: done
priority: normal
completedDate: ${d(-2)}
tags: [task]
dateCreated: ${d(-10)}T08:00:00
---
`,
    'Plan/Year plan.md': `# Plan for ${Y}

A hopeful plan. Dates start rough ("sometime in Q3") and get sharper as the year goes. Open the full **Timeline** from the ribbon to refine them.

\`\`\`timeline
project: Website relaunch
year: ${Y}
\`\`\`

## Loose ideas

Quick milestones can be typed straight into a block:

\`\`\`timeline
year: ${Y}
- [x] ${Y}-01-15 Budget approved
- [ ] ${Y}-Q2 Team offsite
- [ ] ${Y}-09 Conference talk
\`\`\`
`,
    'Work/Website design.md': `---
tags: [phase]
project: "[[Website relaunch]]"
start: ${Y}-01
end: "[[Design freeze]]"
---
A phase is a stretch of work. This one ends at the Design freeze milestone, so moving that milestone stretches the phase.

The bullets under Track are the steps of this phase. Start one with a date to place it.

## Track

- [x] ${Y}-01 Moodboard and references
- [ ] ${Y}-02 Wireframes for key pages
- [ ] Visual design round
- [ ] [[Design freeze]]
`,
    'Work/Website build.md': `---
tags: [phase]
project: "[[Website relaunch]]"
after: "[[Website design]]"
start: ${Y}-04
end: ${Y}-07
---
This phase waits for Website design: \`after: "[[Website design]]"\`. If the design runs late, the build is pushed along with it.

## Track

- [ ] ${Y}-04 Set up the new site
- [ ] ${Y}-05..${Y}-06 Move content over
- [ ] [[Beta launch]]
- [ ] Performance pass
`,
    'Work/Website launch.md': `---
tags: [phase]
project: "[[Website relaunch]]"
date: ${Y}-Q3
---
## Track

- [ ] Press list
- [ ] Launch campaign
- [ ] [[Public launch]]
`,
    'Work/Plan approved.md': `---
tags: [milestone]
project: "[[Website relaunch]]"
date: ${d(-5)}
status: passed
---
`,
    'Work/Launch report.md': `---
tags: [deliverable]
project: "[[Website relaunch]]"
due: ${Y}-10-15
status: planned
kind: report
for: Leadership team
after: "[[Public launch]]"
---
A deliverable is something you hand over on a date. It blocks nothing, but it can wait for a milestone: this one waits for the public launch.
`,
    'Work/Beta test plan.md': `---
tags: [deliverable]
project: "[[Website relaunch]]"
due: ${Y}-05-20
status: drafting
kind: plan
for: QA team
---
`,
    'Study/Read up.md': `---
tags: [phase]
project: "[[Thesis]]"
start: ${Y}-01
end: "[[Method chosen]]"
---
Every top-level folder is a timeline of its own, with its own colour. This one is Study.

## Track

- [x] Shortlist the key papers
- [ ] Compare the methods
`,
    'Study/Method chosen.md': `---
tags: [milestone]
project: "[[Thesis]]"
date: ${Y}-04-30
---
## Done when

- One method picked, with the reasons written down
- Agreed with my supervisor
`,
    'Study/Experiments.md': `---
tags: [phase]
project: "[[Thesis]]"
after: "[[Method chosen]]"
end: ${Y}-10
---
## Track

- [ ] First runs
- [ ] Full runs
`,
    'Study/Conference abstract.md': `---
tags: [deliverable]
project: "[[Thesis]]"
due: ${Y}-06-15
status: planned
kind: abstract
for: Summer conference
after: "[[Method chosen]]"
---
`,
    'Study/Progress report.md': `---
tags: [deliverable]
project: "[[Thesis]]"
due: ${Y}-09
status: planned
kind: report
for: Supervisory committee
---
`,
    'Study/Thesis.md': `---
status: on track
---
# Thesis
`,
    'Work/Design freeze.md': `---
tags: [milestone]
project: "[[Website relaunch]]"
date: ${Y}-03-19
---
No more layout changes after this day. A milestone is a gate: you mark it as passed yourself, once what's below is true.

## Done when

- Every key page has a signed-off design
- The style guide is in the repository
`,
    'Work/Beta launch.md': `---
tags: [milestone]
project: "[[Website relaunch]]"
date: ${Y}-06
baseline: ${Y}-04
---
Sometime in June. Pick the day once the build is on track.

## Done when

- Fifty testers have signed in
- No open bugs marked critical

It was first planned for April (\`baseline\`), so the timeline shows it slipped two months. Cairn writes the baseline itself the first time a date moves.
`,
    'Work/Launch campaign.md': `---
tags: [phase]
project: "[[Website relaunch]]"
start: ${Y}-08
end: ${Y}-08-31
---
Starts somewhere in August and runs to the end of the month.
`,
    'Work/Public launch.md': `---
tags: [milestone]
project: "[[Website relaunch]]"
date: ${Y}-Q3
---
`,
    'Work/Retrospective.md': `---
tags: [milestone]
project: "[[Website relaunch]]"
---
No date yet.
`,
    'Home/Raised beds.md': `---
tags: [phase]
project: "[[Garden plan]]"
start: ${Y}-03
end: ${Y}-04
---
## Track

- [ ] Order timber
- [ ] ${Y}-03-27 Build weekend
- [ ] Fill with soil
`,
    'Home/Planting season.md': `---
tags: [phase]
project: "[[Garden plan]]"
start: ${Y}-04-15
end: ${Y}-06
---
`,
    'Home/Seeds ordered.md': `---
tags: [milestone]
project: "[[Garden plan]]"
date: ${Y}-02-12
---
`,
    'Home/First harvest.md': `---
tags: [milestone]
project: "[[Garden plan]]"
date: ${Y}-Q3
---
`,
    'Home/Summer party.md': `---
tags: [milestone]
project: "[[Garden plan]]"
---
`,
    'Canvas/Project map.canvas': JSON.stringify(
      {
        nodes: [
          { id: 'g1', type: 'group', x: -420, y: -260, width: 860, height: 520, label: 'Website relaunch', color: '5' },
          { id: 'n1', type: 'text', x: -380, y: -200, width: 280, height: 140, text: '## Goal\nShip the new site by the deadline. Keep scope **small**.', color: '4' },
          { id: 'n2', type: 'file', x: 20, y: -200, width: 380, height: 260, file: 'Projects/Website relaunch.md' },
          { id: 'n3', type: 'text', x: -380, y: 20, width: 280, height: 120, text: '- [ ] Pick launch date\n- [x] Choose hosting' },
          { id: 'n4', type: 'file', x: 20, y: 100, width: 380, height: 120, file: 'TaskNotes/Tasks/Draft the launch email.md' },
          { id: 'n5', type: 'text', x: 520, y: -120, width: 240, height: 100, text: 'Ideas live in [[Linking your thinking]]', color: '6' },
        ],
        edges: [
          { id: 'e1', fromNode: 'n1', fromSide: 'right', toNode: 'n2', toSide: 'left' },
          { id: 'e2', fromNode: 'n2', fromSide: 'bottom', toNode: 'n4', toSide: 'top', label: 'next step' },
          { id: 'e3', fromNode: 'n2', fromSide: 'right', toNode: 'n5', toSide: 'left', color: '6' },
        ],
      },
      null,
      '\t',
    ),
    'Attachments/cairn.svg': `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><rect width="120" height="120" rx="18" fill="#1f2a2e"/><ellipse cx="60" cy="96" rx="38" ry="10" fill="#3fb8a8"/><ellipse cx="60" cy="76" rx="28" ry="10" fill="#5cc8b9"/><ellipse cx="60" cy="58" rx="20" ry="9" fill="#82d8cb"/><ellipse cx="60" cy="42" rx="12" ry="7" fill="#b3e9e0"/></svg>`,
  };
}

export async function createDemoVault(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle('Cairn demo', { create: true });
  let empty = true;
  for await (const _ of dir.keys()) {
    empty = false;
    break;
  }
  if (empty) {
    for (const [path, content] of Object.entries(demoFiles())) {
      const parts = path.split('/');
      let d = dir;
      for (const p of parts.slice(0, -1)) d = await d.getDirectoryHandle(p, { create: true });
      const fh = await d.getFileHandle(parts[parts.length - 1], { create: true });
      const w = await fh.createWritable();
      await w.write(content);
      await w.close();
    }
  }
  return dir;
}

export async function resetDemoVault(): Promise<void> {
  const root = await navigator.storage.getDirectory();
  await root.removeEntry('Cairn demo', { recursive: true }).catch(() => undefined);
}
